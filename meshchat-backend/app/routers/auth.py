"""Optional sign-in: switch it on and off, sign in and out, recover, and list signed-in devices."""

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, SecretStr
from starlette.responses import JSONResponse

from app.config import settings
from app.signin import (
    MAX_PASSWORD,
    MIN_PASSWORD,
    STAY_SECONDS,
    AlreadyOn,
    cookie_name,
    device_label,
    hash_secret,
    new_recovery_code,
    normal_code,
    secret_matches,
    session_token,
    signin,
    throttle,
)

router = APIRouter(prefix="/auth", tags=["sign-in"])


class SignInStatus(BaseModel):
    enabled: bool
    signed_in: bool
    managed_by_server: bool = False  # the server's own sign-in setting is in use


class NewPassword(BaseModel):
    password: SecretStr


class Login(BaseModel):
    password: SecretStr
    stay: bool = True


class Recover(BaseModel):
    recovery_code: SecretStr
    password: SecretStr


class CurrentPassword(BaseModel):
    current_password: SecretStr


class ChangePassword(CurrentPassword):
    password: SecretStr


class RecoveryCode(BaseModel):
    recovery_code: str  # shown this once; only its hash is kept


def _acceptable(password: SecretStr) -> str:
    value = password.get_secret_value()
    if not MIN_PASSWORD <= len(value) <= MAX_PASSWORD:
        raise HTTPException(422, f"Use {MIN_PASSWORD} to {MAX_PASSWORD} characters")
    return value


def _hashes() -> tuple[str, str]:
    hashes = signin.hashes()
    if hashes is None:
        raise HTTPException(409, "Sign-in is off")
    return hashes


async def _check(request: Request, stored: str, given: str, wrong: str) -> None:
    """One slowed-down guess. 403 when wrong (401 is kept for "not signed in")."""
    who = request.client.host if request.client else "?"
    wait = throttle.attempt(who)
    if not wait:
        if len(given) <= MAX_PASSWORD and await secret_matches(stored, given):
            throttle.succeeded(who)
            return
        wait = throttle.locked_for(who)
        if not wait:
            raise HTTPException(403, wrong)
        status, why = 403, f"{wrong}. Wait {wait} seconds before trying again."
    else:
        status, why = 429, f"Too many tries. Wait {wait} seconds before trying again."
    raise HTTPException(status, why, headers={"Retry-After": str(wait)})


def _https(request: Request) -> bool:
    forwarded = request.headers.get("x-forwarded-proto", "").split(",")[0].strip()
    return request.url.scheme == "https" or forwarded == "https"


def _sign_in(request: Request, response: Response, stay: bool = True) -> None:
    token = signin.new_session(stay, device_label(request.headers.get("user-agent", "")))
    response.set_cookie(
        cookie_name(request.headers),
        token,
        max_age=STAY_SECONDS if stay else None,
        path="/",
        secure=_https(request),
        httponly=True,
        samesite="strict",
    )


def _forget_cookie(request: Request, response: Response) -> None:
    response.delete_cookie(cookie_name(request.headers), path="/")


@router.get("/status", response_model=SignInStatus)
async def status(request: Request) -> SignInStatus:
    enabled = signin.enabled()
    signed_in = enabled and signin.signed_in(session_token(request.headers))
    return SignInStatus(
        enabled=enabled, signed_in=signed_in, managed_by_server=settings.basic_auth_enabled
    )


@router.post("/enable", response_model=RecoveryCode)
async def enable(body: NewPassword, request: Request, response: Response) -> RecoveryCode:
    if settings.basic_auth_enabled:
        raise HTTPException(409, "Sign-in is managed by the server")
    password = _acceptable(body.password)
    if signin.enabled():
        raise HTTPException(409, "Sign-in is already on")
    code = new_recovery_code()
    try:
        signin.turn_on(await hash_secret(password), await hash_secret(code))
    except AlreadyOn as error:
        raise HTTPException(409, "Sign-in is already on") from error
    _sign_in(request, response)
    return RecoveryCode(recovery_code=code)


@router.post("/login")
async def login(body: Login, request: Request, response: Response) -> dict:
    password_hash, _ = _hashes()
    await _check(request, password_hash, body.password.get_secret_value(), "Wrong password")
    _sign_in(request, response, body.stay)
    return {"status": "ok"}


@router.post("/logout")
async def logout(request: Request) -> Response:
    signin.end_session(session_token(request.headers))
    response = JSONResponse({"status": "ok"})
    _forget_cookie(request, response)
    return response


@router.post("/recover", response_model=RecoveryCode)
async def recover(body: Recover, request: Request, response: Response) -> RecoveryCode:
    password = _acceptable(body.password)
    _, recovery_hash = _hashes()
    code = normal_code(body.recovery_code.get_secret_value())
    await _check(request, recovery_hash, code, "Wrong recovery code")
    fresh = new_recovery_code()
    password_hash, fresh_hash = await hash_secret(password), await hash_secret(fresh)
    if _hashes()[1] != recovery_hash:  # the code works once
        raise HTTPException(403, "Wrong recovery code")
    signin.set_hashes(password_hash, fresh_hash)
    signin.end_sessions()
    _sign_in(request, response)
    return RecoveryCode(recovery_code=fresh)


@router.post("/password")
async def change_password(body: ChangePassword, request: Request) -> dict:
    password = _acceptable(body.password)
    password_hash, _ = _hashes()
    await _check(request, password_hash, body.current_password.get_secret_value(), "Wrong password")
    signin.set_hashes(password_hash=await hash_secret(password))
    signin.end_sessions(keep=session_token(request.headers))
    return {"status": "ok"}


@router.post("/recovery-code", response_model=RecoveryCode)
async def replace_recovery_code(body: CurrentPassword, request: Request) -> RecoveryCode:
    password_hash, _ = _hashes()
    await _check(request, password_hash, body.current_password.get_secret_value(), "Wrong password")
    code = new_recovery_code()
    signin.set_hashes(recovery_hash=await hash_secret(code))
    return RecoveryCode(recovery_code=code)


@router.post("/disable")
async def disable(body: CurrentPassword, request: Request) -> Response:
    password_hash, _ = _hashes()
    await _check(request, password_hash, body.current_password.get_secret_value(), "Wrong password")
    signin.turn_off()
    response = JSONResponse({"status": "ok"})
    _forget_cookie(request, response)
    return response


@router.get("/sessions")
async def sessions(request: Request) -> list[dict]:
    return signin.sessions(session_token(request.headers))


@router.post("/sessions/sign-out-others")
async def sign_out_others(request: Request) -> dict:
    mine = session_token(request.headers)
    if not mine or not signin.signed_in(mine):
        raise HTTPException(409, "Sign-in is off")
    return {"signed_out": signin.end_sessions(keep=mine)}
