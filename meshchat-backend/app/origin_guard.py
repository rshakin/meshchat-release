"""Refuses what another website makes a visitor's browser send here, live updates included.

Browsers name the website in the ``Origin`` header. It has to be the address MeshChat itself was
reached at, or one listed in ``MESHCORE_ALLOWED_ORIGINS`` (a page served from a second address).
Programs that are not browsers send no ``Origin`` and are not affected.
"""

import logging
from urllib.parse import urlsplit

from starlette.datastructures import Headers
from starlette.responses import JSONResponse

logger = logging.getLogger(__name__)

DEFAULT_PORTS = {"http": 80, "https": 443}


def parse_origins(text: str) -> list[str]:
    return [o.strip().rstrip("/").lower() for o in text.split(",") if o.strip()]


def _same_place(origin: str, host: str) -> bool:
    try:
        page, here = urlsplit(origin), urlsplit(f"//{host}")
        page_port = page.port or DEFAULT_PORTS.get(page.scheme)
        if page.scheme not in DEFAULT_PORTS or not page.hostname:
            return False
        # a Host without a port means the usual one for the address the browser used
        return page.hostname == here.hostname and page_port == (
            here.port or DEFAULT_PORTS[page.scheme]
        )
    except ValueError:
        return False


class OriginGuardMiddleware:
    def __init__(self, app, *, allowed: list[str]) -> None:
        self.app = app
        self.allowed = set(allowed)

    def _from_here(self, headers: Headers, path: str) -> bool:
        origin = headers.get("origin")
        if origin is None:
            # newer browsers also say when another site asks for something without naming itself
            return headers.get("sec-fetch-site") != "cross-site" or not path.startswith("/api")
        if origin.lower() in self.allowed:
            return True
        # a proxy in front may pass the address the browser used in X-Forwarded-Host
        hosts = [headers.get("host"), headers.get("x-forwarded-host", "").split(",")[0].strip()]
        return any(host and _same_place(origin, host) for host in hosts)

    async def __call__(self, scope, receive, send) -> None:
        kind = scope["type"]
        if kind not in ("http", "websocket") or self._from_here(
            Headers(scope=scope), scope["path"]
        ):
            await self.app(scope, receive, send)
            return
        logger.warning("Refused a request from another website to %s", scope["path"])
        if kind == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        response = JSONResponse({"detail": "Requests from other websites are not allowed"}, 403)
        await response(scope, receive, send)
