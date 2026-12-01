import logging
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.models import (
    CONTACT_TYPE_REPEATER,
    Contact,
    RadioRegionDiscoveryRepeater,
    RadioRegionDiscoveryRequest,
    RadioRegionDiscoveryResponse,
)
from app.radio_sync import send_advertisement as do_send_advertisement
from app.radio_sync import sync_radio_time
from app.repository import ContactAdvertPathRepository, ContactRepository
from app.routers.repeaters import request_anon_region_names
from app.services import connection
from app.services.radio_commands import (
    PathHashModeUnsupportedError,
    RadioCommandRejectedError,
    apply_radio_config_update,
)
from app.services.radio_runtime import radio_runtime as radio_manager

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/radio", tags=["radio"])

AdvertLocationSource = Literal["off", "current"]
RadioAdvertMode = Literal["flood", "zero_hop"]
REGION_DISCOVERY_HEARD_DAYS = 30  # as the "repeaters your radio hears" list


async def _prepare_connected(*, broadcast_on_success: bool) -> bool:
    return await radio_manager.prepare_connected(broadcast_on_success=broadcast_on_success)


async def _reconnect_and_prepare(*, broadcast_on_success: bool) -> bool:
    return await radio_manager.reconnect_and_prepare(
        broadcast_on_success=broadcast_on_success,
    )


class RadioSettings(BaseModel):
    freq: float = Field(description="Frequency in MHz")
    bw: float = Field(description="Bandwidth in kHz")
    sf: int = Field(description="Spreading factor (7-12)")
    cr: int = Field(description="Coding rate (1-4)")


class RadioConfigResponse(BaseModel):
    public_key: str = Field(description="Public key (64-char hex)")
    name: str
    lat: float
    lon: float
    tx_power: int = Field(description="Transmit power in dBm")
    max_tx_power: int = Field(description="Maximum transmit power in dBm")
    radio: RadioSettings
    path_hash_mode: int = Field(
        default=0, description="Path hash mode (0=1-byte, 1=2-byte, 2=3-byte)"
    )
    path_hash_mode_supported: bool = Field(
        default=False, description="Whether firmware supports path hash mode setting"
    )
    advert_location_source: AdvertLocationSource = Field(
        default="current",
        description="Whether adverts include the node's current location state",
    )
    multi_acks_enabled: bool = Field(
        default=False,
        description="Whether the radio sends an extra direct ACK transmission",
    )
    telemetry_mode_base: int = Field(
        default=0,
        description="Base telemetry sharing mode (0=deny, 1=per-contact, 2=allow-all)",
    )
    telemetry_mode_loc: int = Field(
        default=0,
        description="Location telemetry sharing mode (0=deny, 1=per-contact, 2=allow-all)",
    )
    telemetry_mode_env: int = Field(
        default=0,
        description="Environment sensor sharing mode (0=deny, 1=per-contact, 2=allow-all)",
    )


class RadioConfigUpdate(BaseModel):
    name: str | None = None
    lat: float | None = None
    lon: float | None = None
    tx_power: int | None = Field(default=None, description="Transmit power in dBm")
    radio: RadioSettings | None = None
    path_hash_mode: int | None = Field(
        default=None,
        ge=0,
        le=2,
        description="Path hash mode (0=1-byte, 1=2-byte, 2=3-byte)",
    )
    advert_location_source: AdvertLocationSource | None = Field(
        default=None,
        description="Whether adverts include the node's current location state",
    )
    multi_acks_enabled: bool | None = Field(
        default=None,
        description="Whether the radio sends an extra direct ACK transmission",
    )
    telemetry_mode_base: int | None = Field(
        default=None, ge=0, le=2, description="Base telemetry sharing mode"
    )
    telemetry_mode_loc: int | None = Field(
        default=None, ge=0, le=2, description="Location telemetry sharing mode"
    )
    telemetry_mode_env: int | None = Field(
        default=None, ge=0, le=2, description="Environment sensor sharing mode"
    )


class RadioAdvertiseRequest(BaseModel):
    mode: RadioAdvertMode = Field(
        default="flood",
        description="Advertisement mode: flood through repeaters or zero-hop local only",
    )


@router.get("/config", response_model=RadioConfigResponse)
async def get_radio_config() -> RadioConfigResponse:
    """Get the current radio configuration."""
    mc = radio_manager.require_connected()

    info = mc.self_info
    if not info:
        raise HTTPException(status_code=423, detail="Radio info not available")

    adv_loc_policy = info.get("adv_loc_policy", 1)
    advert_location_source: AdvertLocationSource = "off" if adv_loc_policy == 0 else "current"

    return RadioConfigResponse(
        public_key=info.get("public_key", ""),
        name=info.get("name", ""),
        lat=info.get("adv_lat", 0.0),
        lon=info.get("adv_lon", 0.0),
        tx_power=info.get("tx_power", 0),
        max_tx_power=info.get("max_tx_power", 0),
        radio=RadioSettings(
            freq=info.get("radio_freq", 0.0),
            bw=info.get("radio_bw", 0.0),
            sf=info.get("radio_sf", 0),
            cr=info.get("radio_cr", 0),
        ),
        path_hash_mode=radio_manager.path_hash_mode,
        path_hash_mode_supported=radio_manager.path_hash_mode_supported,
        advert_location_source=advert_location_source,
        multi_acks_enabled=bool(info.get("multi_acks", 0)),
        telemetry_mode_base=info.get("telemetry_mode_base", 0),
        telemetry_mode_loc=info.get("telemetry_mode_loc", 0),
        telemetry_mode_env=info.get("telemetry_mode_env", 0),
    )


@router.patch("/config", response_model=RadioConfigResponse)
async def update_radio_config(update: RadioConfigUpdate) -> RadioConfigResponse:
    """Update radio configuration. Only provided fields will be updated."""
    radio_manager.require_connected()

    async with radio_manager.radio_operation("update_radio_config") as mc:
        try:
            await apply_radio_config_update(
                mc,
                update,
                path_hash_mode_supported=radio_manager.path_hash_mode_supported,
                set_path_hash_mode=lambda mode: setattr(radio_manager, "path_hash_mode", mode),
                sync_radio_time_fn=sync_radio_time,
            )
        except PathHashModeUnsupportedError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RadioCommandRejectedError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    return await get_radio_config()


@router.post("/advertise")
async def send_advertisement(request: RadioAdvertiseRequest | None = None) -> dict:
    """Send an advertisement to announce presence on the mesh.

    Manual advertisement requests always send immediately. Flood adverts update
    the shared flood-advert timing state used by periodic/startup advertising;
    zero-hop adverts currently do not.

    Returns:
        status: "ok" if sent successfully
    """
    radio_manager.require_connected()
    mode: RadioAdvertMode = request.mode if request is not None else "flood"

    logger.info("Sending %s advertisement", mode.replace("_", "-"))
    async with radio_manager.radio_operation("manual_advertisement") as mc:
        success = await do_send_advertisement(mc, force=True, mode=mode)

    if not success:
        raise HTTPException(status_code=422, detail=f"Failed to send {mode} advertisement")

    return {"status": "ok"}


def _dedupe_region_names(names: list[str]) -> list[str]:
    """Dedupe region names case-insensitively, preserving first-seen order.

    Drops a leading ``#`` (``known_regions`` is stored without it), the wildcard
    ``*`` (means "allows unscoped flood", not a nameable region) and blanks, so
    the result is safe to merge into ``known_regions``.
    """
    out: list[str] = []
    seen: set[str] = set()
    for raw in names:
        name = (raw or "").strip().removeprefix("#")
        if not name or name == "*" or name.lower() in seen:
            continue
        seen.add(name.lower())
        out.append(name)
    return out


async def _resolve_region_discovery_targets(request: RadioRegionDiscoveryRequest) -> list[Contact]:
    """Resolve the repeater contacts to sweep for regions.

    Explicit ``public_keys`` win (filtered to known repeaters); otherwise the
    repeaters heard directly, latest first. A repeater answers this question
    only when the request reaches it with nobody in between being flooded, so
    asking ones that were merely heard recently gets no answer. Capped at
    ``max_repeaters`` either way.
    """
    if request.public_keys:
        targets: list[Contact] = []
        seen: set[str] = set()
        for raw in request.public_keys:
            key = (raw or "").strip().lower()
            if not key or key in seen:
                continue
            seen.add(key)
            contact = await ContactRepository.get_by_key(key)
            if contact is None or contact.type != CONTACT_TYPE_REPEATER:
                continue
            targets.append(contact)
            if len(targets) >= request.max_repeaters:
                break
        return targets
    nearby = await ContactAdvertPathRepository.get_nearby_repeaters(
        max_hops=0, days=REGION_DISCOVERY_HEARD_DAYS
    )
    found = [await ContactRepository.get_by_key(r.public_key) for r in nearby]
    return [contact for contact in found if contact is not None][: request.max_repeaters]


@router.post("/discover-regions", response_model=RadioRegionDiscoveryResponse)
async def discover_regions(
    request: RadioRegionDiscoveryRequest,
) -> RadioRegionDiscoveryResponse:
    """Sweep nearby repeaters for their flood-allowed region names.

    Sends the guest-accessible anon regions request to each target repeater and
    aggregates the flood-allowed names into a deduplicated union that the
    operator can merge into ``known_regions``. The request is direct-routed, so
    only repeaters in range answer; unreachable ones are reported as
    ``answered=false``. This is the radio-wide companion to the per-repeater
    admin regions pane (issue #309).
    """
    radio_manager.require_connected()

    targets = await _resolve_region_discovery_targets(request)
    if not targets:
        return RadioRegionDiscoveryResponse(
            repeaters_queried=0, repeaters_answered=0, regions=[], results=[]
        )

    results: list[RadioRegionDiscoveryRepeater] = []
    # One radio_operation for the whole sweep: keeps polling paused once and
    # runs the per-repeater anon requests serially behind the single radio lock.
    async with radio_manager.radio_operation(
        "discover_regions", pause_polling=True, suspend_auto_fetch=True
    ) as mc:
        for contact in targets:
            names = await request_anon_region_names(
                mc, contact, heard_directly=not request.public_keys
            )
            results.append(
                RadioRegionDiscoveryRepeater(
                    public_key=contact.public_key,
                    name=contact.name,
                    answered=names is not None,
                    regions=_dedupe_region_names(names or []),
                )
            )

    union = _dedupe_region_names([name for result in results for name in result.regions])
    return RadioRegionDiscoveryResponse(
        repeaters_queried=len(targets),
        repeaters_answered=sum(1 for result in results if result.answered),
        regions=union,
        results=results,
    )


async def _attempt_reconnect() -> dict:
    """Shared reconnection logic for reboot and reconnect endpoints."""
    radio_manager.resume_connection()

    if radio_manager.is_reconnecting:
        return {
            "status": "pending",
            "message": "Reconnection already in progress",
            "connected": False,
        }

    try:
        success = await _reconnect_and_prepare(broadcast_on_success=True)
    except Exception as e:
        logger.exception("Post-connect setup failed after reconnect")
        raise HTTPException(
            status_code=423,
            detail=f"Radio connected but setup failed: {e}",
        ) from e

    if not success:
        raise HTTPException(
            status_code=423, detail="Failed to reconnect. Check radio connection and power."
        )

    return {"status": "ok", "message": "Reconnected successfully", "connected": True}


@router.post("/reconnect")
async def reconnect_radio() -> dict:
    """Attempt to reconnect to the radio.

    This will try to re-establish connection to the radio, with auto-detection
    if no specific port is configured. Useful when the radio has been disconnected
    or power-cycled.
    """
    if not connection.is_configured():
        raise HTTPException(status_code=423, detail="No radio is set up (Settings, Connection)")
    if connection.is_switching():
        raise HTTPException(status_code=409, detail="The radio is being changed")
    if connection.different_radio():
        raise HTTPException(
            status_code=423, detail="A different radio answered (Settings, Connection)"
        )

    if radio_manager.is_connected:
        if radio_manager.is_setup_complete:
            return {"status": "ok", "message": "Already connected", "connected": True}

        logger.info("Radio connected but setup incomplete, retrying setup")
        try:
            if not await _prepare_connected(broadcast_on_success=True):
                raise HTTPException(status_code=423, detail="Radio connection is paused")
            return {"status": "ok", "message": "Setup completed", "connected": True}
        except HTTPException:
            raise
        except Exception as e:
            logger.exception("Post-connect setup failed")
            raise HTTPException(
                status_code=423,
                detail=f"Radio connected but setup failed: {e}",
            ) from e

    logger.info("Manual reconnect requested")
    return await _attempt_reconnect()
