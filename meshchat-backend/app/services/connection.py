"""Which radio MeshChat connects to: saved on the server, set from the page.

At start the saved connection wins. A connection from the server's settings (environment) is
copied in once, and after that the page controls it. ``MESHCORE_RADIO_LOCKED=true`` keeps the
server's own settings and refuses changes, for a setup that must never reach another radio. With
neither, nothing is set up and MeshChat connects to nothing (it never goes looking for a radio).

A change is tried on the new radio first: if it does not answer, MeshChat goes back to the old
one. The radio's identity is remembered; another radio at the same place is not used until
someone says so, and a backup is made first.
"""

import asyncio
import ipaddress
import logging
import re
import time
import uuid
from pathlib import Path
from typing import Literal

from meshcore import EventType, MeshCore
from pydantic import BaseModel, Field

from app.config import settings
from app.radio import detect_serial_devices
from app.repository.setup import SavedRecordRepository
from app.services import backup
from app.services.radio_runtime import radio_runtime
from app.signin import signin
from app.websocket import broadcast_error, broadcast_event, broadcast_health

logger = logging.getLogger(__name__)

TABLE = "radio_connection"
TEST_TIMEOUT = 10
CONNECT_TIMEOUT = 30
SETUP_TIMEOUT = 180
TESTS_PER_MINUTE = 10
NO_ANSWER = "No radio answered. Check the address, the power and that no other program uses it"
_HOST = re.compile(r"[A-Za-z0-9._:\-]{1,253}")
_SHARED = ipaddress.ip_network("100.64.0.0/10")  # carrier-grade NAT, used by private networks

_record: dict = {}  # what is saved; loaded at start
_configured = True  # False: nothing is set up, connect to nothing
_different: dict | None = None  # another radio answered where ours should be
_change: dict | None = None  # the change being made, or the last one
_task: asyncio.Task | None = None
_tests: list[float] = []
_watched = None  # the library session whose own reconnects are checked
_server_serial = ""  # the USB device named in the server settings, whatever it is called
_leaving: asyncio.Task | None = None  # disconnecting from a radio that is not ours


class SetupError(RuntimeError):
    """Why a request about the radio connection cannot be done, with the HTTP status."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class Target(BaseModel):
    kind: Literal["tcp", "serial"]
    host: str = ""
    port: int = Field(default=5000, ge=1, le=65535)
    serial_port: str = ""


class Radio(BaseModel):
    name: str
    public_key: str


class TestResult(BaseModel):
    ok: bool
    message: str = ""
    radio: Radio | None = None
    different: bool = False  # not the radio MeshChat used until now
    in_use: bool = False  # this is the connection already running; not connected twice


# ---------- what is set ----------
def is_configured() -> bool:
    return _configured


def is_switching() -> bool:
    return _task is not None and not _task.done()


def different_radio() -> dict | None:
    return _different


def holding() -> bool:
    """True while the usual reconnecting must keep away."""
    return not _configured or _different is not None or is_switching()


def _apply(record: dict) -> None:
    """Point the radio code at a saved connection."""
    kind = record.get("kind")
    settings.tcp_host = record.get("host", "") if kind == "tcp" else ""
    settings.tcp_port = record.get("port", 5000) if kind == "tcp" else settings.tcp_port
    settings.serial_port = record.get("serial_port", "") if kind == "serial" else ""
    settings.ble_address = ""


def _from_server() -> dict | None:
    """The connection in the server's settings, if there is one the page can show."""
    if settings.tcp_host:
        return {"kind": "tcp", "host": settings.tcp_host, "port": settings.tcp_port}
    if settings.serial_port:
        return {"kind": "serial", "serial_port": settings.serial_port}
    return None


async def load() -> None:
    """At start, once the database is open and before connecting."""
    global _record, _configured, _different, _change, _task, _server_serial
    _different, _change, _task = None, None, None
    _record = await SavedRecordRepository.get(TABLE) or {}
    server = _from_server()
    _server_serial = settings.serial_port  # before a saved connection replaces it
    if settings.radio_locked:
        _configured = bool(server or settings.ble_address)
        return
    if _record.get("kind"):
        _apply(_record)
        _configured = True
    elif server:
        _record = await SavedRecordRepository.merge(
            TABLE, {**server, "source": "server", "setup_done": True}
        )
        _configured = True
        logger.info("Copied the radio connection from the server settings")
    else:
        _configured = bool(settings.ble_address)
        if not _configured:
            logger.info("No radio is set up; set one up in the page")


def setup_done() -> bool:
    return bool(_record.get("setup_done")) or settings.radio_locked


def current() -> dict:
    """The connection in use (or locked in), as the page shows it."""
    if not _configured:
        return {"kind": "none"}
    if settings.ble_address:
        return {"kind": "ble", "host": settings.ble_address}
    return _from_server() or {"kind": "none"}


def _protected() -> bool:
    return settings.basic_auth_enabled or signin.enabled()


def blocked_reason(*, accepting: bool = False) -> str | None:
    """Why the radio may not be changed from the page now, or None when it may."""
    if settings.radio_locked and not accepting:
        return "The server fixes this connection, so it cannot be changed here."
    if setup_done() and not _protected():
        return "To change the radio, switch sign-in on under Settings, Security."
    return None


def _require_allowed(*, accepting: bool = False) -> None:
    reason = blocked_reason(accepting=accepting)
    if reason:
        raise SetupError(reason, 403)


def overview() -> dict:
    if settings.radio_locked:
        source = "locked"
    elif _record.get("kind"):
        source = _record.get("source", "page")
    else:
        source = "none"
    saved = (
        Radio(name=_record.get("radio_name", ""), public_key=_record["radio_key"])
        if _record.get("radio_key")
        else None
    )
    return {
        "configured": _configured,
        "locked": settings.radio_locked,
        "source": source,
        "host": "",
        "port": settings.tcp_port,
        "serial_port": "",
        **current(),
        "can_change": blocked_reason() is None,
        "blocked_reason": blocked_reason(),
        "needs_setup": not _configured and not setup_done(),
        "setup_done": setup_done(),
        "switching": is_switching(),
        "radio": saved.model_dump() if saved else None,
        "different": _different,
        "change": _change,
    }


def _announce() -> None:
    broadcast_event("radio_connection", overview())


# ---------- which radio it is ----------
def _identity(mc) -> tuple[str, str] | None:
    info = getattr(mc, "self_info", None)
    if not isinstance(info, dict):
        return None
    key = info.get("public_key")
    if not isinstance(key, str) or not key:
        return None
    return key.lower(), str(info.get("name") or "")


def _set_different(found: tuple[str, str]) -> None:
    global _different
    _different = {"public_key": found[0], "name": found[1]}
    logger.warning("A different radio answered; it is not used until someone accepts it")
    broadcast_error(
        "A different radio answered",
        "MeshChat has not touched it. See Settings, Connection.",
    )
    _announce()


async def check_identity(manager) -> bool:
    """False when another radio than the remembered one answers; it is then left alone."""
    saved = _record.get("radio_key")
    if not saved or manager.meshcore is None:
        return True
    # asked afresh: the library may have reconnected the same session to another radio
    async with manager.radio_operation("radio_identity") as mc:
        await mc.commands.send_appstart()
        found = _identity(mc)
    if found is None or found[0] == saved:
        return True
    _set_different(found)
    return False


def watch(mc) -> None:
    """The library reopens a lost connection by itself, with no setup and no monitor noticing:
    check then too which radio answered."""
    global _watched
    if mc is not None and mc is not _watched:
        _watched = mc
        mc.subscribe(EventType.CONNECTED, _after_reconnect)


async def _after_reconnect(event) -> None:
    """Runs inside the library's own event handling, so it must not wait for the radio: the
    library has already asked the radio who it is."""
    global _leaving
    payload = event.payload if isinstance(event.payload, dict) else {}
    manager = radio_runtime.manager
    if not payload.get("reconnected") or manager.meshcore is not _watched:
        return
    saved = _record.get("radio_key")
    found = _identity(manager.meshcore)
    if not saved or found is None or found[0] == saved:
        return
    _set_different(found)  # from here on no radio operation starts
    # separately: disconnecting waits for the library's callbacks, this one among them, to end
    _leaving = asyncio.create_task(_leave_alone(manager))


async def _leave_alone(manager) -> None:
    await _drop_radio()
    broadcast_health(False, manager.connection_info)


async def remember_identity(mc) -> None:
    """After a successful setup: this is our radio."""
    global _record
    found = _identity(mc)
    if found is None:
        return
    changes = {"radio_key": found[0], "radio_name": found[1]}
    if any(_record.get(k) != v for k, v in changes.items()):
        try:
            _record = await SavedRecordRepository.merge(TABLE, changes)
        except Exception:
            logger.warning("Could not note which radio this is", exc_info=True)
            return
        _announce()


# ---------- finding and testing ----------
def devices() -> list[dict]:
    """The USB serial devices the server can see (in Docker: only those passed in).

    A device passed in under a name of its own, such as /dev/meshcore-radio, is not found by
    looking, so the ones named in the server settings or saved are listed too when present.
    """
    found = detect_serial_devices()
    for named in (_server_serial, _record.get("serial_port")):
        if named and named not in found and Path(named).exists():
            found.append(named)
    return [{"path": p, "name": p.rsplit("/", 1)[-1]} for p in found]


async def _private_address(host: str, port: int) -> str:
    """The address to connect to, only when it is on a home network. Stops the page being used
    to probe the internet or the server itself."""
    refuse = SetupError("Use the radio's address on your own network", 422)
    if not _HOST.fullmatch(host):
        raise refuse
    try:
        found = await asyncio.wait_for(
            asyncio.get_running_loop().getaddrinfo(host, port, proto=6), TEST_TIMEOUT
        )
    except (OSError, TimeoutError, UnicodeError):
        raise SetupError(NO_ANSWER, 422) from None
    addresses = []
    for entry in found:
        address = ipaddress.ip_address(entry[4][0].split("%")[0])
        address = getattr(address, "ipv4_mapped", None) or address
        outside = (
            address.is_loopback
            or address.is_link_local
            or address.is_unspecified
            or address.is_multicast
        )
        if outside or not (address.is_private or address in _SHARED):
            raise refuse
        addresses.append(str(address))
    if not addresses:
        raise refuse
    return addresses[0]


async def checked(target: Target) -> tuple[Target, str]:
    """The target with its values checked, and the address or device to open."""
    if target.kind == "tcp":
        host = target.host.strip().strip("[]")
        address = await _private_address(host, target.port)
        return Target(kind="tcp", host=host, port=target.port), address
    if target.serial_port not in {d["path"] for d in devices()}:
        raise SetupError("Choose one of the devices the server can see", 422)
    return Target(kind="serial", serial_port=target.serial_port), target.serial_port


def _in_use(target: Target) -> bool:
    now = current()
    if now["kind"] != target.kind:
        return False
    if target.kind == "tcp":
        return now["host"] == target.host.strip() and now["port"] == target.port
    return now["serial_port"] == target.serial_port


async def _ask(target: Target, address: str) -> tuple[str, str] | None:
    """Connect, read who the radio is, disconnect. Changes nothing on the radio."""
    mc = None
    try:
        if target.kind == "tcp":
            opening = MeshCore.create_tcp(host=address, port=target.port, auto_reconnect=False)
        else:
            opening = MeshCore.create_serial(
                port=address, baudrate=settings.serial_baudrate, auto_reconnect=False
            )
        mc = await asyncio.wait_for(opening, TEST_TIMEOUT)
        return _identity(mc) if mc is not None else None
    except Exception as e:
        logger.debug("Radio test failed: %s", e)
        return None
    finally:
        if mc is not None:
            try:
                await mc.disconnect()
            except Exception:
                logger.debug("Radio test: disconnect failed", exc_info=True)


async def test(target: Target) -> TestResult:
    _require_allowed()
    if is_switching():
        raise SetupError("A change is under way", 409)
    saved = _record.get("radio_key")
    if _in_use(target) and radio_runtime.is_connected:
        found = _identity(radio_runtime.meshcore)
        if found:
            return TestResult(
                ok=True,
                in_use=True,
                radio=Radio(public_key=found[0], name=found[1]),
                different=bool(saved and saved != found[0]),
            )
    now = time.monotonic()
    _tests[:] = [t for t in _tests if now - t < 60]
    if len(_tests) >= TESTS_PER_MINUTE:
        raise SetupError("Too many tests. Wait a minute", 429)
    _tests.append(now)
    target, address = await checked(target)
    found = await _ask(target, address)
    if found is None:
        return TestResult(ok=False, message=NO_ANSWER)
    return TestResult(
        ok=True,
        radio=Radio(public_key=found[0], name=found[1]),
        different=bool(saved and saved != found[0]),
    )


# ---------- changing ----------
async def _stop_radio_jobs() -> None:
    from app import radio_sync

    await radio_sync.stop_background_contact_reconciliation()
    await radio_sync.stop_message_polling()
    await radio_sync.stop_periodic_advert()
    await radio_sync.stop_periodic_sync()
    await radio_sync.stop_telemetry_collect()


async def _drop_radio() -> None:
    await _stop_radio_jobs()
    # also forgets the old radio's keys and channel slots
    await radio_runtime.disconnect()


class _Failed(RuntimeError):
    pass


async def _switch(job: dict, target: Target, confirmed: bool) -> None:
    global _record, _configured, _different, _change
    old_record, old_configured, old_different = dict(_record), _configured, _different
    old_fields = (settings.tcp_host, settings.tcp_port, settings.serial_port, settings.ble_address)
    new = target.model_dump()
    try:
        # a reconnect already under way finishes first; later ones keep away while we switch
        async with radio_runtime.manager.reconnect_lock():
            await _drop_radio()
            _apply(new)
            _configured, _different = True, None
            radio_runtime.resume_connection()
            try:
                await asyncio.wait_for(radio_runtime.manager.connect(), CONNECT_TIMEOUT)
            except Exception as e:
                logger.info("The new radio did not connect: %s", e)
                raise _Failed(NO_ANSWER) from e
        found = _identity(radio_runtime.meshcore) if radio_runtime.is_connected else None
        if found is None:
            raise _Failed(NO_ANSWER)
        saved = old_record.get("radio_key")
        if saved and saved != found[0]:
            if not confirmed:
                raise _Failed(
                    "This is a different radio. Tick that you understand, then save again"
                )
            try:
                await backup.make_backup("before-radio-change")
            except backup.BackupError as e:
                raise _Failed(f"No backup could be made, so the radio was not changed. {e}") from e
            backup.second_copy_soon()
        # remembered before the setup runs, which checks it; undone below if the setup fails
        _record = {**old_record, **new, "radio_key": found[0], "radio_name": found[1]}
        try:
            ready = await asyncio.wait_for(
                radio_runtime.prepare_connected(broadcast_on_success=True), SETUP_TIMEOUT
            )
        except Exception as e:
            logger.warning("Setting up the new radio failed", exc_info=True)
            raise _Failed("The radio answered but could not be set up") from e
        if not ready:
            raise _Failed("The radio answered but could not be set up")
        _record = await SavedRecordRepository.merge(
            TABLE,
            {
                **new,
                "radio_key": found[0],
                "radio_name": found[1],
                "source": "page",
                "setup_done": True,
            },
        )
        job.update(status="ok", message=f"Connected to {found[1] or 'the radio'}")
    except BaseException as e:
        message = str(e) if isinstance(e, _Failed) else "The change failed"
        if not isinstance(e, _Failed):
            logger.exception("Changing the radio failed")
        _record, _configured, _different = old_record, old_configured, old_different
        try:
            await _drop_radio()
        finally:
            (
                settings.tcp_host,
                settings.tcp_port,
                settings.serial_port,
                settings.ble_address,
            ) = old_fields
        if old_configured:
            message += ". MeshChat went back to the previous radio."
        else:
            message += ". Nothing was changed."
        job.update(status="failed", message=message)
        if isinstance(e, asyncio.CancelledError):
            raise
    finally:
        job["finished_at"] = int(time.time())


async def _run_switch(job: dict, target: Target, confirmed: bool) -> None:
    global _task
    await _switch(job, target, confirmed)
    _task = None  # the usual reconnecting takes over again
    broadcast_health(radio_runtime.is_connected, radio_runtime.connection_info)
    _announce()
    if job["status"] == "failed" and _configured and _different is None:
        try:
            await radio_runtime.reconnect_and_prepare(broadcast_on_success=True)
        except Exception:
            logger.warning("Going back to the previous radio: will keep trying", exc_info=True)


async def change(target: Target, *, confirm_different: bool = False) -> dict:
    """Start changing to another connection. The result is in ``overview()["change"]``."""
    global _change, _task
    _require_allowed()
    if is_switching():
        raise SetupError("A change is already under way", 409)
    if radio_runtime.is_setup_in_progress:
        raise SetupError("The radio is still starting. Try again in a moment", 409)
    target, _ = await checked(target)
    _change = {"id": uuid.uuid4().hex, "status": "running", "message": "Connecting"}
    _task = asyncio.create_task(_run_switch(_change, target, confirm_different))
    return _change


async def accept(public_key: str) -> None:
    """Use the different radio that answered, after a backup."""
    global _record, _different
    _require_allowed(accepting=True)
    if _different is None or _different["public_key"] != public_key.lower():
        raise SetupError("That radio is not waiting to be accepted", 409)
    try:
        await backup.make_backup("before-radio-change")
    except backup.BackupError as e:
        raise SetupError(f"No backup could be made, so nothing changed. {e}", 500) from e
    backup.second_copy_soon()
    _record = await SavedRecordRepository.merge(
        TABLE, {"radio_key": _different["public_key"], "radio_name": _different["name"]}
    )
    _different = None
    radio_runtime.resume_connection()
    _announce()


async def stop() -> None:
    """At shutdown: end a change under way and forget what was loaded."""
    global _record, _configured, _different, _change, _task, _server_serial
    if _task and not _task.done():
        _task.cancel()
        try:
            await _task
        except asyncio.CancelledError:
            pass
    if _leaving and not _leaving.done():
        await _leaving
    _record, _configured, _different, _change, _task = {}, True, None, None, None
    _server_serial = ""
