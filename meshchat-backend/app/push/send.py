"""One Web Push delivery. pywebpush does the encryption (RFC 8291) and signs the request (VAPID)."""

import asyncio
import json
import logging
from dataclasses import dataclass

from pywebpush import WebPushException, webpush

from app.config import settings

# at debug level these would write each device's private push address, or signing details, into the log
for _name in ("urllib3", "pywebpush", "py_vapid"):
    logging.getLogger(_name).setLevel(logging.WARNING)

SEND_TIMEOUT_SECONDS = 10
TTL_SECONDS = 12 * 3600  # a phone that is off gets the alert when it returns within this time


@dataclass
class Delivery:
    ok: bool
    status: int = 0  # the push service's HTTP status, 0 when it was not reached
    reason: str = ""  # its short reason word, or the kind of local error; never keys or addresses

    @property
    def gone(self) -> bool:
        """The subscription will never work again."""
        return self.status in (404, 410) or "VapidPkHashMismatch" in self.reason


def _reason(response) -> str:
    try:
        word = str(json.loads(response.text).get("reason", ""))
    except Exception:
        return ""
    return word[:60] if word.isalnum() else ""


def _deliver(subscription: dict, payload: str, private_key: str) -> Delivery:
    try:
        response = webpush(
            subscription_info={
                "endpoint": subscription["endpoint"],
                "keys": {"p256dh": subscription["p256dh"], "auth": subscription["auth"]},
            },
            data=payload,
            vapid_private_key=private_key,
            vapid_claims={"sub": settings.vapid_subject},  # a new dict: pywebpush adds to it
            content_encoding="aes128gcm",
            ttl=TTL_SECONDS,
            headers={"Urgency": "high"},
            timeout=SEND_TIMEOUT_SECONDS,
        )
        return Delivery(True, getattr(response, "status_code", 201))
    except WebPushException as e:
        response = e.response
        if response is None:
            return Delivery(False, 0, type(e).__name__)
        return Delivery(False, response.status_code, _reason(response))
    except Exception as e:  # only the kind: a message could quote an address or a key
        return Delivery(False, 0, type(e).__name__)


async def send_push(subscription: dict, payload: str, private_key: str) -> Delivery:
    return await asyncio.to_thread(_deliver, subscription, payload, private_key)
