import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse

from app.api_docs import API_DESCRIPTION, API_TAGS_METADATA, install_custom_openapi
from app.config import settings as server_settings
from app.config import setup_logging
from app.database import db
from app.origin_guard import OriginGuardMiddleware, parse_origins
from app.radio import RadioDisconnectedError
from app.radio_sync import (
    stop_background_contact_reconciliation,
    stop_message_polling,
    stop_periodic_advert,
    stop_periodic_sync,
    stop_telemetry_collect,
)
from app.routers import (
    auth,
    backup,
    channels,
    contacts,
    health,
    messages,
    personal,
    prefs,
    push,
    radio,
    read_state,
    repeaters,
    settings,
    statistics,
    status,
    ws,
)
from app.routers import (
    connection as connection_routes,
)
from app.security import add_optional_basic_auth_middleware
from app.services import connection, restore, upgrade
from app.services import personal as personal_settings
from app.services.backup import start_backup_schedule, stop_backup_schedule
from app.services.radio_runtime import radio_runtime as radio_manager
from app.services.radio_stats import start_radio_stats_sampling, stop_radio_stats_sampling
from app.signin import SignInMiddleware, SignInUnavailable, session_token, signin
from app.version_info import get_app_build_info
from app.web import register_web_page

setup_logging()
logger = logging.getLogger(__name__)


async def _startup_radio_connect_and_setup() -> None:
    """Connect/setup the radio in the background so HTTP serving can start immediately."""
    try:
        connected = await radio_manager.reconnect_and_prepare(broadcast_on_success=True)
        if connected:
            logger.info("Connected to radio")
        elif connection.is_configured():
            logger.warning("Failed to connect to radio on startup")
    except Exception:
        logger.exception("Failed to connect to radio on startup")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage database and radio connection lifecycle."""
    # both before the database is opened: a waiting restore, then the backup before an upgrade
    restored = await asyncio.to_thread(restore.apply_pending)
    restored_ok = bool(restored and restored["ok"])  # that data is a copy of a backup already
    noted = restored_ok or await upgrade.back_up_before_upgrade()
    await db.connect()
    if noted:
        upgrade.remember_build()
    from app.repository.repeater_credentials import RepeaterCredentialsRepository

    encrypted = await RepeaterCredentialsRepository.encrypt_plaintext()
    if encrypted:
        logger.info("Encrypted %d saved repeater password(s)", encrypted)
    logger.info("Database connected")
    await personal_settings.load()
    await connection.load()

    # Ensure default channels exist in the database even before the radio
    # connects. Without this, a fresh or disconnected instance would return
    # zero channels from GET /channels until the first successful radio sync.
    from app.radio_sync import ensure_default_channels

    await ensure_default_channels()
    await start_radio_stats_sampling()
    start_backup_schedule()

    # Always start connection monitor (even if initial connection failed)
    await radio_manager.start_connection_monitor()

    startup_radio_task = asyncio.create_task(_startup_radio_connect_and_setup())
    app.state.startup_radio_task = startup_radio_task

    yield

    logger.info("Shutting down")
    if startup_radio_task and not startup_radio_task.done():
        startup_radio_task.cancel()
        try:
            await startup_radio_task
        except asyncio.CancelledError:
            pass
    await connection.stop()
    await radio_manager.stop_connection_monitor()
    await stop_background_contact_reconciliation()
    await stop_message_polling()
    await stop_radio_stats_sampling()
    await stop_backup_schedule()
    await stop_periodic_advert()
    await stop_periodic_sync()
    await stop_telemetry_collect()
    if radio_manager.meshcore:
        await radio_manager.meshcore.stop_auto_message_fetching()
    await radio_manager.disconnect()
    await db.disconnect()
    restore.restart_if_requested()


app = FastAPI(
    title="MeshChat backend API",
    description=API_DESCRIPTION,
    version=get_app_build_info().version,
    openapi_tags=API_TAGS_METADATA,
    docs_url=None,
    lifespan=lifespan,
)

install_custom_openapi(app)
# added from the inside out: a request meets the website check first and the sign-in check last
app.add_middleware(SignInMiddleware, web_dir=server_settings.web_dir)
add_optional_basic_auth_middleware(app, server_settings)
app.add_middleware(GZipMiddleware, minimum_size=500)
allowed_origins = parse_origins(server_settings.allowed_origins)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(OriginGuardMiddleware, allowed=allowed_origins)


@app.exception_handler(RadioDisconnectedError)
async def radio_disconnected_handler(request: Request, exc: RadioDisconnectedError):
    """Return 423 when a radio disconnect race occurs during an operation."""
    return JSONResponse(status_code=423, content={"detail": "Radio not connected"})


@app.exception_handler(SignInUnavailable)
async def signin_unavailable_handler(request: Request, exc: SignInUnavailable):
    return JSONResponse(status_code=503, content={"detail": "Sign-in is not available"})


@app.middleware("http")
async def log_server_errors(request: Request, call_next):
    """Capture 5xx errors and unhandled exceptions into the log ring buffer.

    Starlette writes unhandled-exception tracebacks to stderr, bypassing
    Python logging, so they never reach the debug dump.  This middleware
    catches them and logs via ``logger.exception()`` so the full traceback
    is preserved in the ring buffer for the ``GET /api/debug`` snapshot.
    """
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
        raise
    if response.status_code >= 500:
        logger.error("HTTP %d on %s %s", response.status_code, request.method, request.url.path)
    return response


# API routes - all prefixed with /api for production compatibility
app.include_router(auth.router, prefix="/api")
app.include_router(health.router, prefix="/api")
app.include_router(radio.router, prefix="/api")
app.include_router(connection_routes.router, prefix="/api")
app.include_router(contacts.router, prefix="/api")
app.include_router(repeaters.router, prefix="/api")
app.include_router(repeaters.credentials_router, prefix="/api")
app.include_router(channels.router, prefix="/api")
app.include_router(messages.router, prefix="/api")
app.include_router(read_state.router, prefix="/api")
app.include_router(settings.router, prefix="/api")
app.include_router(prefs.router, prefix="/api")
app.include_router(personal.router, prefix="/api")
app.include_router(push.router, prefix="/api")
app.include_router(backup.router, prefix="/api")
app.include_router(status.router, prefix="/api")
app.include_router(statistics.router, prefix="/api")
app.include_router(ws.router, prefix="/api")

# the page itself, in the one-container install; last, so every route above comes first


def _hide_page_settings(request: Request) -> bool:
    """Page settings (repeater name, mention words) are for signed-in devices."""
    try:
        return signin.enabled() and not signin.signed_in(session_token(request.headers))
    except SignInUnavailable:
        return True


register_web_page(app, server_settings.web_dir, hide_config=_hide_page_settings)
