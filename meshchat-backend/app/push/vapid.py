"""The server's Web Push key pair (VAPID).

Made on first use and kept in the database (``app_settings``). Only the public key ever leaves the
server; the private key is never logged, returned by any route, or put in a file of the repository.
"""

import asyncio
import base64
import logging

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.repository.settings import AppSettingsRepository

logger = logging.getLogger(__name__)

_lock = asyncio.Lock()


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


async def ensure_vapid_keys() -> tuple[str, str]:
    """Return (private, public), creating and storing the pair the first time.

    Private: the raw 32-byte P-256 scalar, the form pywebpush takes. Public: the uncompressed point,
    the form a browser takes as ``applicationServerKey``. Both base64url without padding.
    """
    async with _lock:
        private, public = await AppSettingsRepository.get_vapid_keys()
        if private and public:
            return private, public
        key = ec.generate_private_key(ec.SECP256R1())
        private = _b64(key.private_numbers().private_value.to_bytes(32, "big"))
        public = _b64(key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))
        await AppSettingsRepository.set_vapid_keys(private, public)
        logger.info("Made the key pair for phone alerts")
        return private, public
