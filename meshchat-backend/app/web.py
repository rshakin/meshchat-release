"""Serves the MeshChat page from the back end, so one container with one port is enough."""

from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response

# Page and back end share one address here, so this is added after whatever config.js says.
SAME_ADDRESS = (
    "\nwindow.MESHCHAT = Object.assign({}, window.MESHCHAT, "
    "{ api: new URL('.', location.href).href.replace(/\\/$/, '') });\n"
)
HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}


def register_web_page(
    app: FastAPI, web_dir: str, hide_config: Callable[[Request], bool] | None = None
) -> None:
    """Add the page routes. Call after the API routes: ``/{name}`` takes whatever they leave.
    ``hide_config`` says when this request gets no page settings, only the server address."""
    if not web_dir:
        return
    root = Path(web_dir)
    if not (root / "index.html").is_file():
        raise RuntimeError(f"MESHCORE_WEB_DIR is {web_dir!r} but there is no index.html in it")

    async def index() -> Response:
        return FileResponse(root / "index.html", headers=HEADERS)

    # the page is a flat folder: a name never contains a slash, so nothing outside it can be asked for
    async def page_file(name: str, request: Request) -> Response:
        path = root / name
        if name == "config.js":
            hidden = hide_config is not None and hide_config(request)
            own = path.read_text(encoding="utf-8") if path.is_file() and not hidden else ""
            return Response(own + SAME_ADDRESS, media_type="text/javascript", headers=HEADERS)
        if name.startswith(".") or not path.is_file():
            raise HTTPException(status_code=404, detail="Not Found")
        return FileResponse(path, headers=HEADERS)

    app.add_api_route("/", index, methods=["GET", "HEAD"], include_in_schema=False)
    app.add_api_route("/{name}", page_file, methods=["GET", "HEAD"], include_in_schema=False)
