import asyncio
import logging
import time

from fastapi import APIRouter, HTTPException

from app.models import (
    CONTACT_TYPE_REPEATER,
    CommandRequest,
    CommandResponse,
    Contact,
    NeighborInfo,
    RepeaterCredentialsRequest,
    RepeaterCredentialsStatus,
    RepeaterLoginRequest,
    RepeaterLoginResponse,
    RepeaterNeighborsResponse,
    RepeaterRegionEntry,
    RepeaterStatusResponse,
    TelemetryHistoryEntry,
)
from app.radio_sync import ensure_contact_on_radio
from app.repository import (
    ContactRepository,
    RepeaterCredentialsRepository,
    RepeaterTelemetryRepository,
)
from app.routers.contacts import _ensure_on_radio, _resolve_contact_or_404
from app.routers.server_control import (
    prepare_authenticated_contact_connection,
    require_server_capable_contact,
    resolve_login_password,
    send_contact_cli_command,
)
from app.services.radio_contacts import add_contact_to_radio, remember_contact_in_library_cache
from app.services.radio_runtime import radio_runtime as radio_manager

logger = logging.getLogger(__name__)

# ACL permission level names
router = APIRouter(prefix="/contacts", tags=["repeaters"])
# Which repeaters have a saved login (roles only, never passwords)
credentials_router = APIRouter(prefix="/repeater-credentials", tags=["repeaters"])
REPEATER_LOGIN_RESPONSE_TIMEOUT_SECONDS = 5.0


async def prepare_repeater_connection(mc, contact: Contact, password: str) -> RepeaterLoginResponse:
    return await prepare_authenticated_contact_connection(
        mc,
        contact,
        password,
        label="repeater",
        response_timeout=REPEATER_LOGIN_RESPONSE_TIMEOUT_SECONDS,
    )


def _require_repeater(contact: Contact) -> None:
    """Raise 400 if contact is not a repeater."""
    if contact.type != CONTACT_TYPE_REPEATER:
        raise HTTPException(
            status_code=400,
            detail=f"Contact is not a repeater (type={contact.type}, expected {CONTACT_TYPE_REPEATER})",
        )


# ---------------------------------------------------------------------------
# Granular repeater endpoints — one attempt, no server-side retries.
# Frontend manages retry logic for better UX control.
# ---------------------------------------------------------------------------


@router.post("/{public_key}/repeater/login", response_model=RepeaterLoginResponse)
async def repeater_login(public_key: str, request: RepeaterLoginRequest) -> RepeaterLoginResponse:
    """Attempt repeater login and report whether auth was confirmed."""
    radio_manager.require_connected()
    contact = await _resolve_contact_or_404(public_key)
    _require_repeater(contact)
    password = await resolve_login_password(contact, request)

    async with radio_manager.radio_operation(
        "repeater_login",
        pause_polling=True,
        suspend_auto_fetch=True,
    ) as mc:
        return await prepare_repeater_connection(mc, contact, password)


# ---------------------------------------------------------------------------
# Saved logins. The password is write-only: no route ever returns it.
# ---------------------------------------------------------------------------


async def _credentials_status(public_key: str) -> RepeaterCredentialsStatus:
    role = await RepeaterCredentialsRepository.get_role(public_key)
    return RepeaterCredentialsStatus(saved=role is not None, role=role or "none")


@router.get("/{public_key}/repeater/credentials", response_model=RepeaterCredentialsStatus)
async def get_repeater_credentials(public_key: str) -> RepeaterCredentialsStatus:
    """Report whether a login is saved for this repeater or room (role only)."""
    contact = await _resolve_contact_or_404(public_key)
    require_server_capable_contact(contact)
    return await _credentials_status(contact.public_key)


@router.put("/{public_key}/repeater/credentials", response_model=RepeaterCredentialsStatus)
async def put_repeater_credentials(
    public_key: str, request: RepeaterCredentialsRequest
) -> RepeaterCredentialsStatus:
    """Save or replace the login for this repeater or room."""
    contact = await _resolve_contact_or_404(public_key)
    require_server_capable_contact(contact)
    if request.role == "admin" and not request.password:
        raise HTTPException(status_code=400, detail="An admin login needs a password")
    await RepeaterCredentialsRepository.upsert(contact.public_key, request.role, request.password)
    logger.info("Saved %s login for %s", request.role, contact.public_key[:12])
    # contacts with a saved login are kept on the radio, so load this one now
    asyncio.create_task(ensure_contact_on_radio(contact.public_key, force=True, wait=True))
    return await _credentials_status(contact.public_key)


@router.delete("/{public_key}/repeater/credentials")
async def delete_repeater_credentials(public_key: str) -> dict:
    """Forget the saved login for this repeater or room."""
    contact = await _resolve_contact_or_404(public_key)
    require_server_capable_contact(contact)
    await RepeaterCredentialsRepository.delete(contact.public_key)
    logger.info("Forgot saved login for %s", contact.public_key[:12])
    return {"status": "ok"}


@credentials_router.get("", response_model=dict[str, str])
async def list_repeater_credentials() -> dict[str, str]:
    """Return {public_key: role} for every saved login, so the UI can show lock badges."""
    return await RepeaterCredentialsRepository.list_roles()


@router.post("/{public_key}/repeater/status", response_model=RepeaterStatusResponse)
async def repeater_status(public_key: str) -> RepeaterStatusResponse:
    """Fetch status telemetry from a repeater (single attempt, 10s timeout)."""
    radio_manager.require_connected()
    contact = await _resolve_contact_or_404(public_key)
    _require_repeater(contact)

    lpp_raw = None
    async with radio_manager.radio_operation(
        "repeater_status", pause_polling=True, suspend_auto_fetch=True
    ) as mc:
        # Ensure contact is on radio for routing
        await _ensure_on_radio(mc, contact)

        status = await mc.commands.req_status_sync(contact.public_key, timeout=10, min_timeout=5)

        # Best-effort LPP sensor fetch while we still hold the lock
        if status is not None:
            try:
                lpp_raw = await mc.commands.req_telemetry_sync(
                    contact.public_key, timeout=10, min_timeout=5
                )
            except Exception as e:
                logger.debug("LPP sensor fetch failed for %s (non-fatal): %s", public_key[:12], e)

    if status is None:
        raise HTTPException(status_code=408, detail="No status response from repeater")

    response = RepeaterStatusResponse(
        battery_volts=status.get("bat", 0) / 1000.0,
        tx_queue_len=status.get("tx_queue_len", 0),
        noise_floor_dbm=status.get("noise_floor", 0),
        last_rssi_dbm=status.get("last_rssi", 0),
        last_snr_db=status.get("last_snr", 0.0),
        packets_received=status.get("nb_recv", 0),
        packets_sent=status.get("nb_sent", 0),
        airtime_seconds=status.get("airtime", 0),
        rx_airtime_seconds=status.get("rx_airtime", 0),
        uptime_seconds=status.get("uptime", 0),
        sent_flood=status.get("sent_flood", 0),
        sent_direct=status.get("sent_direct", 0),
        recv_flood=status.get("recv_flood", 0),
        recv_direct=status.get("recv_direct", 0),
        flood_dups=status.get("flood_dups", 0),
        direct_dups=status.get("direct_dups", 0),
        full_events=status.get("full_evts", 0),
        recv_errors=status.get("recv_errors"),
    )

    # Record to telemetry history as a JSON blob (best-effort)
    now = int(time.time())
    status_dict = response.model_dump(exclude={"telemetry_history"})

    # Attach scalar LPP sensors to the stored snapshot (same logic as auto-collect)
    if lpp_raw:
        lpp_sensors = []
        for entry in lpp_raw:
            value = entry.get("value", 0)
            if isinstance(value, dict):
                continue
            lpp_sensors.append(
                {
                    "channel": entry.get("channel", 0),
                    "type_name": str(entry.get("type", "unknown")),
                    "value": value,
                }
            )
        if lpp_sensors:
            status_dict["lpp_sensors"] = lpp_sensors

    try:
        await RepeaterTelemetryRepository.record(
            public_key=contact.public_key,
            timestamp=now,
            data=status_dict,
        )

    except Exception as e:
        logger.warning("Failed to record telemetry history: %s", e)

    # Fetch recent history and embed in response
    try:
        since = now - 30 * 86400  # last 30 days
        rows = await RepeaterTelemetryRepository.get_history(contact.public_key, since)
        response.telemetry_history = [TelemetryHistoryEntry(**row) for row in rows]
    except Exception as e:
        logger.warning("Failed to fetch telemetry history: %s", e)

    return response


@router.get(
    "/{public_key}/repeater/telemetry-history",
    response_model=list[TelemetryHistoryEntry],
)
async def repeater_telemetry_history(public_key: str) -> list[TelemetryHistoryEntry]:
    """Return stored telemetry history for a repeater (read-only, no radio access)."""
    contact = await _resolve_contact_or_404(public_key)
    _require_repeater(contact)

    since = int(time.time()) - 30 * 86400
    rows = await RepeaterTelemetryRepository.get_history(contact.public_key, since)
    return [TelemetryHistoryEntry(**row) for row in rows]


@router.post("/{public_key}/repeater/neighbors", response_model=RepeaterNeighborsResponse)
async def repeater_neighbors(public_key: str) -> RepeaterNeighborsResponse:
    """Fetch neighbors from a repeater (single attempt, 10s timeout)."""
    radio_manager.require_connected()
    contact = await _resolve_contact_or_404(public_key)
    _require_repeater(contact)

    async with radio_manager.radio_operation(
        "repeater_neighbors", pause_polling=True, suspend_auto_fetch=True
    ) as mc:
        # Ensure contact is on radio for routing
        await _ensure_on_radio(mc, contact)

        neighbors_data = await mc.commands.fetch_all_neighbours(
            contact.public_key, timeout=10, min_timeout=5
        )

    neighbors: list[NeighborInfo] = []
    if neighbors_data and "neighbours" in neighbors_data:
        for n in neighbors_data["neighbours"]:
            pubkey_prefix = n.get("pubkey", "")
            resolved_contact = await ContactRepository.get_by_key_prefix(pubkey_prefix)
            neighbors.append(
                NeighborInfo(
                    pubkey_prefix=pubkey_prefix,
                    name=resolved_contact.name if resolved_contact else None,
                    snr=n.get("snr", 0.0),
                    last_heard_seconds=n.get("secs_ago", 0),
                )
            )

    reported_count = neighbors_data.get("neighbours_count") if neighbors_data else None
    return RepeaterNeighborsResponse(neighbors=neighbors, reported_count=reported_count)


# The firmware's `region` dump is written into a fixed ~160-char buffer
# (CommonCLI::handleRegionCmd -> RegionMap::exportTo(reply, 160)), so large
# region sets get truncated. Flag when the reply lands close to that ceiling.
def _parse_anon_region_names(names: str) -> list[RepeaterRegionEntry]:
    """Parse the anon regions request's comma-separated flood-allowed names.

    ``req_regions_sync`` returns the firmware's ``exportNamesTo(REGION_DENY_FLOOD)``
    output: a flat, comma-separated list of the region names where flood is
    *allowed* (``*`` is the wildcard). There is no hierarchy or blocked-region
    information in this guest-accessible view, so every entry is depth 0 and
    flood-allowed.
    """
    entries: list[RepeaterRegionEntry] = []
    for raw_name in names.split(","):
        name = raw_name.strip().strip("\x00")
        if not name:
            continue
        entries.append(RepeaterRegionEntry(name=name, depth=0, flood_allowed=True, is_home=False))
    return entries


async def request_anon_region_names(
    mc, contact: Contact, *, heard_directly: bool = False
) -> list[str] | None:
    """Send the guest anon regions request over an already-open radio session.

    Ensures the contact is on the radio, settles, then requests its
    flood-allowed region names. Returns the parsed names (wildcard ``*``
    included; empty if it lets no region through), or ``None`` if the repeater
    did not answer (older firmware, out of range, add failure). With
    ``heard_directly`` the request goes straight to it, unless the contact has a
    route set by hand. The caller must already hold ``radio_operation``.
    """
    payload = contact.to_radio_dict()
    if heard_directly and not contact.has_route_override():
        # No route: the library then asks with no repeater in between. A learned longer
        # route is no use here (and the library cannot encode every such return path).
        payload.update(out_path="", out_path_len=-1, out_path_hash_mode=-1)
    try:
        await add_contact_to_radio(mc, payload=payload)
        remember_contact_in_library_cache(mc, payload)
        await asyncio.sleep(1.0)  # settle after add_contact
        names = await mc.commands.req_regions_sync(contact.public_key, timeout=10, min_timeout=5)
    except Exception as exc:
        logger.debug("anon regions request failed for %s: %s", contact.public_key[:12], exc)
        return None
    if names is None:
        return None
    return [entry.name for entry in _parse_anon_region_names(names)]


@router.post("/{public_key}/command", response_model=CommandResponse)
async def send_repeater_command(public_key: str, request: CommandRequest) -> CommandResponse:
    """Send a CLI command to a repeater or room server."""
    radio_manager.require_connected()

    contact = await _resolve_contact_or_404(public_key)
    require_server_capable_contact(contact)
    return await send_contact_cli_command(
        contact,
        request.command,
        operation_name="send_repeater_command",
    )
