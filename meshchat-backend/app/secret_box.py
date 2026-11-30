"""Encrypt small secrets (saved repeater passwords) before they go into the database.

AES-256-GCM with a random nonce per value. The key comes from MESHCORE_SECRET_KEY (64 hex characters)
or, when that is empty, from a `secret.key` file next to the database, created on first use with mode 0600.
Back up that file together with the database: without it the saved passwords cannot be read.
"""

import base64
import os
import secrets
from pathlib import Path

from Crypto.Cipher import AES

from app.config import settings

PREFIX = "enc1:"
_key: bytes | None = None


def _load_key() -> bytes:
    global _key
    if _key is not None:
        return _key
    if settings.secret_key:
        key = bytes.fromhex(settings.secret_key)
        if len(key) != 32:
            raise ValueError("MESHCORE_SECRET_KEY must be 64 hex characters")
    else:
        path = Path(settings.database_path).resolve().parent / "secret.key"
        if path.exists():
            key = bytes.fromhex(path.read_text().strip())
        else:
            key = secrets.token_bytes(32)
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as f:
                f.write(key.hex())
    _key = key
    return key


def reset_key_cache() -> None:
    global _key
    _key = None


def is_encrypted(value: str) -> bool:
    return value.startswith(PREFIX)


def encrypt(plain: str) -> str:
    if not plain:
        return ""
    nonce = secrets.token_bytes(12)
    cipher = AES.new(_load_key(), AES.MODE_GCM, nonce=nonce)
    ct, tag = cipher.encrypt_and_digest(plain.encode("utf-8"))
    return PREFIX + base64.b64encode(nonce + tag + ct).decode("ascii")


def decrypt(stored: str) -> str:
    """Return the plain text; a value saved before encryption existed (no prefix) is returned as is."""
    if not stored or not is_encrypted(stored):
        return stored
    raw = base64.b64decode(stored[len(PREFIX) :])
    nonce, tag, ct = raw[:12], raw[12:28], raw[28:]
    cipher = AES.new(_load_key(), AES.MODE_GCM, nonce=nonce)
    return cipher.decrypt_and_verify(ct, tag).decode("utf-8")
