"""Phone alerts (Web Push): one phone switches itself on or off, and can ask for a test alert.

A phone's push address works like a password for sending to it, so it only travels in request
bodies and no route lists the stored ones.
"""

import base64
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.config import settings
from app.push.badge import with_badge
from app.push.manager import push_manager
from app.push.rules import clean_kinds
from app.push.vapid import ensure_vapid_keys
from app.repository.push_subscriptions import PushSubscriptionRepository
from app.repository.settings import AppSettingsRepository
from app.signin import session_token, signin

router = APIRouter(prefix="/push", tags=["push"])

MAX_PHONES = 20
# the server posts to the address it is given, so only the browsers' own push services are accepted
PUSH_SERVICES = (
    "push.apple.com",
    "fcm.googleapis.com",
    "push.services.mozilla.com",
    "notify.windows.com",
)


class PushAddress(BaseModel):
    endpoint: str = Field(min_length=1, max_length=2048)


class PushKinds(BaseModel):
    direct: bool = True
    mentions: bool = True
    channels: bool = False


class PushSubscribeRequest(PushAddress):
    p256dh: str = Field(min_length=1, max_length=200)
    auth: str = Field(min_length=1, max_length=100)
    label: str = Field(default="", max_length=60)
    kinds: PushKinds = Field(default_factory=PushKinds)


class PushKeyResponse(BaseModel):
    public_key: str


class PushStateResponse(BaseModel):
    subscribed: bool
    kinds: PushKinds
    phones: int = Field(description="How many phones or browsers have alerts switched on")


def endpoint_allowed(endpoint: str) -> bool:
    try:
        url = urlsplit(endpoint)
        port = url.port
    except ValueError:
        return False
    if url.username or url.password or not url.hostname:
        return False
    # test setups name their stand-in push service here (host:port)
    extra = {h.strip().lower() for h in settings.push_extra_hosts.split(",") if h.strip()}
    if url.scheme in ("http", "https") and url.netloc.lower() in extra:
        return True
    host = url.hostname.lower()
    return (
        url.scheme == "https"
        and port in (None, 443)
        and any(host == s or host.endswith(f".{s}") for s in PUSH_SERVICES)
    )


def _decoded_length(value: str) -> tuple[int, bytes]:
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, TypeError):
        return 0, b""
    return len(raw), raw


async def _state(endpoint: str) -> PushStateResponse:
    sub = await PushSubscriptionRepository.get_by_endpoint(endpoint)
    return PushStateResponse(
        subscribed=sub is not None,
        kinds=PushKinds(**clean_kinds(sub["prefs"].get("kinds") if sub else None)),
        phones=await PushSubscriptionRepository.count(),
    )


@router.get("/key", response_model=PushKeyResponse)
async def push_key() -> PushKeyResponse:
    """The public half of the server's key, which a phone needs to sign up."""
    _, public = await ensure_vapid_keys()
    return PushKeyResponse(public_key=public)


@router.post("/subscribe", response_model=PushStateResponse)
async def subscribe(body: PushSubscribeRequest, request: Request) -> PushStateResponse:
    """Switch alerts on for one phone, or change what it is alerted about."""
    if not endpoint_allowed(body.endpoint):
        raise HTTPException(status_code=422, detail="That is not a known browser push service")
    length, raw = _decoded_length(body.p256dh)
    if length != 65 or raw[:1] != b"\x04" or _decoded_length(body.auth)[0] != 16:
        raise HTTPException(status_code=422, detail="The phone's keys are not in the expected form")
    if (
        await PushSubscriptionRepository.get_by_endpoint(body.endpoint) is None
        and await PushSubscriptionRepository.count() >= MAX_PHONES
    ):
        raise HTTPException(
            status_code=409, detail=f"Alerts are already on for {MAX_PHONES} devices"
        )
    await PushSubscriptionRepository.save(
        body.endpoint,
        body.p256dh,
        body.auth,
        body.label,
        {
            "kinds": body.kinds.model_dump(),
            "device": signin.device_id(session_token(request.headers)),
        },
    )
    return await _state(body.endpoint)


@router.post("/state", response_model=PushStateResponse)
async def state(body: PushAddress) -> PushStateResponse:
    """Whether alerts are on for this phone."""
    return await _state(body.endpoint)


@router.post("/unsubscribe", response_model=PushStateResponse)
async def unsubscribe(body: PushAddress) -> PushStateResponse:
    """Switch alerts off for this phone."""
    await PushSubscriptionRepository.delete_by_endpoint(body.endpoint)
    return await _state(body.endpoint)


@router.post("/test")
async def test_alert(body: PushAddress) -> dict:
    """Send a test alert to this phone."""
    sub = await PushSubscriptionRepository.get_by_endpoint(body.endpoint)
    if sub is None:
        raise HTTPException(status_code=404, detail="Alerts are not on for this phone")
    payload = {
        "title": "MeshChat",
        "body": "Alerts work on this phone.",
        "hash": "",
        "tag": "meshchat-test",
    }
    result = await push_manager.deliver(
        sub, await with_badge(payload, await AppSettingsRepository.get())
    )
    if not result.ok:
        what = f"HTTP {result.status} {result.reason}".strip() if result.status else result.reason
        raise HTTPException(status_code=502, detail=f"The push service did not take it ({what})")
    return {"sent": True}
