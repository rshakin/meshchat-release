"""Optional sign-in password: what is stored, the sessions, and the check on every request.

Everything is in ``signin.db`` next to the database, in its own file, so that restoring a database
backup does not bring back an old password. Nothing in it can be read back: the password and the
recovery code are Argon2id hashes, session tokens are SHA-256 hashes. No file or no password in it
means sign-in is off. A file that cannot be read keeps everyone out (see ``app.reset_sign_in``).
"""

import asyncio
import hashlib
import logging
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from starlette.datastructures import Headers
from starlette.requests import cookie_parser
from starlette.responses import JSONResponse

from app.config import settings

logger = logging.getLogger(__name__)

SIGNIN_FILE = "signin.db"
STAY_SECONDS = 90 * 86400  # "stay signed in on this device"
SHORT_SECONDS = 86400  # otherwise the browser forgets it when it closes, the server after a day
MIN_PASSWORD, MAX_PASSWORD = 8, 256
MAX_SESSIONS = 50
SEEN_EVERY = 300  # how often "last used" is written
CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O or 1/I

# what a device that has not signed in may still ask for (besides the page files themselves)
OPEN_ROUTES = {
    ("GET", "/api/auth/status"),
    ("POST", "/api/auth/login"),
    ("POST", "/api/auth/recover"),
    ("GET", "/api/status"),  # the dashboard summary: counts only
    ("HEAD", "/api/status"),
}

_hasher = PasswordHasher()  # Argon2id
_hash_lock = threading.Lock()  # one at a time: each hash takes 64 MB


class SignInUnavailable(Exception):
    """The sign-in file is there but cannot be used."""


class AlreadyOn(Exception):
    """Sign-in was switched on by someone else meanwhile."""


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _locked(fn, *args):
    with _hash_lock:
        return fn(*args)


async def hash_secret(secret: str) -> str:
    return await asyncio.to_thread(_locked, _hasher.hash, secret)


async def secret_matches(stored: str, secret: str) -> bool:
    try:
        return await asyncio.to_thread(_locked, _hasher.verify, stored, secret)
    except VerifyMismatchError:
        return False
    except Exception as error:
        raise SignInUnavailable("The stored password cannot be checked") from error


def new_recovery_code() -> str:
    letters = "".join(secrets.choice(CODE_LETTERS) for _ in range(16))
    return "-".join(letters[i : i + 4] for i in range(0, 16, 4))


def normal_code(code: str) -> str:
    """As typed by a person: any case, with or without dashes and spaces."""
    letters = "".join(c for c in code.upper() if c.isalnum())
    return "-".join(letters[i : i + 4] for i in range(0, len(letters), 4))


def device_label(user_agent: str) -> str:
    def first(pairs):
        return next((name for mark, name in pairs if mark in user_agent), None)

    system = first(
        [
            ("iPhone", "iPhone"),
            ("iPad", "iPad"),
            ("Android", "Android"),
            ("Mac OS", "Mac"),
            ("Windows", "Windows"),
            ("Linux", "Linux"),
        ]
    )
    browser = first(
        [
            ("Edg/", "Edge"),
            ("Firefox/", "Firefox"),
            ("Chrome/", "Chrome"),
            ("CriOS/", "Chrome"),
            ("Safari/", "Safari"),
        ]
    )
    if system and browser:
        return f"{browser} on {system}"
    return system or browser or "Unknown device"


class SignInStore:
    """The file is opened for each call, so a reset made on the server counts at once."""

    @property
    def path(self) -> Path:
        return Path(settings.database_path).resolve().parent / SIGNIN_FILE

    @contextmanager
    def _open(self, create: bool = False):
        """The open file inside one transaction, or None when there is none and ``create`` is off."""
        path = self.path
        try:
            if create:
                path.parent.mkdir(parents=True, exist_ok=True)
                os.close(os.open(path, os.O_CREAT | os.O_WRONLY, 0o600))
            elif not path.exists():
                yield None
                return
            conn = sqlite3.connect(path, timeout=5)
        except (OSError, sqlite3.Error) as error:
            raise SignInUnavailable("The sign-in file cannot be opened") from error
        try:
            with conn:
                if create:
                    conn.execute(
                        "CREATE TABLE IF NOT EXISTS password (id INTEGER PRIMARY KEY CHECK (id = 1),"
                        " password_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL,"
                        " changed_at INTEGER NOT NULL)"
                    )
                    conn.execute(
                        "CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY,"
                        " created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,"
                        " expires_at INTEGER NOT NULL, device TEXT NOT NULL)"
                    )
                elif not conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'password'"
                ).fetchone():
                    yield None
                    return
                yield conn
        except sqlite3.IntegrityError:
            raise
        except sqlite3.Error as error:
            raise SignInUnavailable("The sign-in file cannot be read") from error
        finally:
            conn.close()

    def hashes(self) -> tuple[str, str] | None:
        """(password hash, recovery code hash), or None when sign-in is off."""
        with self._open() as conn:
            if conn is None:
                return None
            return conn.execute(
                "SELECT password_hash, recovery_hash FROM password WHERE id = 1"
            ).fetchone()

    def enabled(self) -> bool:
        return self.hashes() is not None

    def turn_on(self, password_hash: str, recovery_hash: str) -> None:
        try:
            with self._open(create=True) as conn:
                conn.execute(
                    "INSERT INTO password VALUES (1, ?, ?, ?)",
                    (password_hash, recovery_hash, int(time.time())),
                )
                conn.execute("DELETE FROM sessions")
        except sqlite3.IntegrityError as error:
            raise AlreadyOn from error

    def turn_off(self) -> None:
        with self._open() as conn:
            if conn is not None:
                conn.execute("DELETE FROM password")
                conn.execute("DELETE FROM sessions")

    def set_hashes(self, password_hash: str | None = None, recovery_hash: str | None = None):
        with self._open() as conn:
            if conn is None:
                return
            if password_hash:
                conn.execute(
                    "UPDATE password SET password_hash = ?, changed_at = ?",
                    (password_hash, int(time.time())),
                )
            if recovery_hash:
                conn.execute("UPDATE password SET recovery_hash = ?", (recovery_hash,))

    def new_session(self, stay: bool, device: str) -> str:
        token, now = secrets.token_urlsafe(32), int(time.time())
        with self._open() as conn:
            if conn is None:
                raise SignInUnavailable("Sign-in is off")
            conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            conn.execute(
                "DELETE FROM sessions WHERE token_hash NOT IN"
                " (SELECT token_hash FROM sessions ORDER BY last_seen DESC LIMIT ?)",
                (MAX_SESSIONS - 1,),
            )
            expires = now + (STAY_SECONDS if stay else SHORT_SECONDS)
            conn.execute(
                "INSERT INTO sessions VALUES (?, ?, ?, ?, ?)",
                (_digest(token), now, now, expires, device),
            )
        return token

    def signed_in(self, token: str | None) -> bool:
        if not token:
            return False
        now = int(time.time())
        with self._open() as conn:
            if conn is None:
                return False
            row = conn.execute(
                "SELECT last_seen FROM sessions WHERE token_hash = ? AND expires_at > ?",
                (_digest(token), now),
            ).fetchone()
            if row and now - row[0] >= SEEN_EVERY:
                conn.execute(
                    "UPDATE sessions SET last_seen = ? WHERE token_hash = ?", (now, _digest(token))
                )
        return row is not None

    def device_id(self, token: str | None) -> str:
        """What may be kept elsewhere to recognise this signed-in device again."""
        return _digest(token) if token else ""

    def signed_in_devices(self) -> set[str]:
        """The ids of the devices that are signed in now. Asking does not count as use."""
        with self._open() as conn:
            if conn is None:
                return set()
            rows = conn.execute(
                "SELECT token_hash FROM sessions WHERE expires_at > ?", (int(time.time()),)
            ).fetchall()
        return {row[0] for row in rows}

    def end_session(self, token: str | None) -> None:
        with self._open() as conn:
            if conn is not None and token:
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_digest(token),))

    def end_sessions(self, keep: str | None = None) -> int:
        with self._open() as conn:
            if conn is None:
                return 0
            return conn.execute(
                "DELETE FROM sessions WHERE token_hash != ?", (_digest(keep) if keep else "",)
            ).rowcount

    def sessions(self, current: str | None) -> list[dict]:
        mine = _digest(current) if current else ""
        with self._open() as conn:
            if conn is None:
                return []
            rows = conn.execute(
                "SELECT token_hash, device, created_at, last_seen FROM sessions"
                " WHERE expires_at > ? ORDER BY last_seen DESC",
                (int(time.time()),),
            ).fetchall()
        found = [
            {"device": d, "created_at": c, "last_seen": s, "current": t == mine}
            for t, d, c, s in rows
        ]
        return sorted(found, key=lambda s: not s["current"])


signin = SignInStore()


class Throttle:
    """Slows down password guessing, for each address that tries."""

    FREE, BASE, LONGEST, FORGET = 5, 30, 900, 3600

    def __init__(self) -> None:
        self._tries: dict[str, tuple[int, float, float]] = {}  # tries, locked until, last try

    def attempt(self, who: str) -> int:
        """0 when a try may be made now (it is counted at once, so parallel guesses count too),
        otherwise the seconds still to wait."""
        now = time.monotonic()
        tries, until, last = self._tries.get(who, (0, 0.0, 0.0))
        if until > now:
            return int(until - now) + 1
        if now - last > self.FORGET:
            tries = 0
        tries += 1
        if tries >= self.FREE:
            until = now + min(self.BASE * 2 ** min(tries - self.FREE, 10), self.LONGEST)
        if len(self._tries) >= 1000 and who not in self._tries:
            del self._tries[min(self._tries, key=lambda k: self._tries[k][2])]
        self._tries[who] = (tries, until, now)
        return 0

    def locked_for(self, who: str) -> int:
        left = self._tries.get(who, (0, 0.0, 0.0))[1] - time.monotonic()
        return int(left) + 1 if left > 0 else 0

    def succeeded(self, who: str) -> None:
        self._tries.pop(who, None)

    def clear(self) -> None:
        self._tries.clear()


throttle = Throttle()


def cookie_name(headers: Headers) -> str:
    """With the port, so two copies on one machine do not overwrite each other's cookie."""
    port = headers.get("host", "").rpartition(":")[2]
    return f"meshchat_session_{port}" if port.isdigit() else "meshchat_session"


def session_token(headers: Headers) -> str | None:
    return cookie_parser(headers.get("cookie", "")).get(cookie_name(headers))


class SignInMiddleware:
    """With sign-in on, everything but the page files and a few routes needs a session: requests
    and the live update stream alike. Anything added later is covered without being listed."""

    def __init__(self, app, *, web_dir: str = "") -> None:
        self.app = app
        self.web_dir = Path(web_dir) if web_dir else None

    def _is_open(self, method: str, path: str) -> bool:
        if (method, path) in OPEN_ROUTES:
            return True
        if method not in ("GET", "HEAD") or self.web_dir is None or path.count("/") != 1:
            return False
        name = path[1:]
        if not name:
            return True
        return not name.startswith(".") and (name == "config.js" or (self.web_dir / name).is_file())

    async def __call__(self, scope, receive, send) -> None:
        kind = scope["type"]
        if kind not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        token = session_token(Headers(scope=scope))
        try:
            allowed = (
                (kind == "http" and self._is_open(scope["method"], scope["path"]))
                or not signin.enabled()
                or signin.signed_in(token)
            )
        except SignInUnavailable:
            logger.error("The sign-in file cannot be used, so requests are refused")
            await self._refuse(scope, receive, send, 503, "Sign-in is not available")
            return
        if not allowed:
            await self._refuse(scope, receive, send, 401, "Sign in first")
            return
        if kind == "websocket":
            send = self._while_signed_in(token, send)
        await self.app(scope, receive, send)

    @staticmethod
    def _while_signed_in(token, send):
        """Checks again before every live update: switching sign-in on, signing a device out,
        or a session running out stops its updates too."""

        async def guarded(message) -> None:
            if message["type"] == "websocket.send":
                try:
                    allowed = not signin.enabled() or signin.signed_in(token)
                except SignInUnavailable:
                    allowed = False
                if not allowed:
                    await send({"type": "websocket.close", "code": 4401})
                    raise RuntimeError("Live updates stopped: not signed in")
            await send(message)

        return guarded

    @staticmethod
    async def _refuse(scope, receive, send, status: int, why: str) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 4401})
            return
        response = JSONResponse({"detail": why}, status, headers={"Cache-Control": "no-store"})
        await response(scope, receive, send)
