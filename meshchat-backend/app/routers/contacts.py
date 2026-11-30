import asyncio
import logging
import random
import time
from contextlib import suppress

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query
from fastapi.responses import JSONResponse
from meshcore import EventType
from pydantic import BaseModel, Field

from app.models import (
    Contact,
    ContactRoutingOverrideRequest,
    ContactUpsert,
    CreateContactRequest,
    NearbyRepeater,
    PathDiscoveryResponse,
    PathDiscoveryRoute,
    TraceResponse,
)
from app.packet_processor import start_historical_dm_decryption
from app.path_utils import parse_explicit_hop_route
from app.radio_sync import ensure_contact_on_radio, read_radio_usage
from app.repository import (
    AmbiguousPublicKeyPrefixError,
    ContactAdvertPathRepository,
    ContactRepository,
)
from app.services.backup import BackupError
from app.services.contact_cleanup import UNUSED_DAYS, removable_contacts, remove_old_contacts
from app.services.contact_files import ContactFileError, build_contact_export, import_contacts
from app.services.contact_reconciliation import (
    promote_prefix_contacts_for_contact,
    record_contact_name_and_reconcile,
)
from app.services.radio_contacts import (
    RadioContactError,
    add_contact_to_radio,
    remove_contacts_from_radio,
)
from app.services.radio_runtime import radio_runtime as radio_manager

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/contacts", tags=["contacts"])


TRACE_HASH_BYTES = 4
TRACE_FLAGS_4BYTE = 2


def _ambiguous_contact_detail(err: AmbiguousPublicKeyPrefixError) -> str:
    sample = ", ".join(key[:12] for key in err.matches[:2])
    return (
        f"Ambiguous contact key prefix '{err.prefix}'. "
        f"Use a full 64-character public key. Matching contacts: {sample}"
    )


async def _resolve_contact_or_404(
    public_key: str, not_found_detail: str = "Contact not found"
) -> Contact:
    try:
        contact = await ContactRepository.get_by_key_or_prefix(public_key)
    except AmbiguousPublicKeyPrefixError as err:
        raise HTTPException(status_code=409, detail=_ambiguous_contact_detail(err)) from err
    if not contact:
        raise HTTPException(status_code=404, detail=not_found_detail)
    return contact


async def _ensure_on_radio(mc, contact: Contact) -> None:
    """Add a contact to the radio for routing (making room if needed), raising 422 on failure."""
    try:
        await add_contact_to_radio(mc, contact)
    except RadioContactError as err:
        raise HTTPException(
            status_code=422, detail=f"Failed to add contact to radio: {err}"
        ) from err


async def _best_effort_push_contact_to_radio(contact: Contact, operation_name: str) -> None:
    """Best-effort push the current effective route to the radio when connected."""
    if not radio_manager.is_connected:
        return

    try:
        async with radio_manager.radio_operation(operation_name) as mc:
            await add_contact_to_radio(mc, contact)
    except Exception:
        logger.warning(
            "Failed to push updated routing to radio for %s",
            contact.public_key[:12],
            exc_info=True,
        )


async def _broadcast_contact_update(contact: Contact) -> None:
    from app.websocket import broadcast_event

    broadcast_event("contact", contact.model_dump())


async def _broadcast_contact_resolution(previous_public_keys: list[str], contact: Contact) -> None:
    from app.websocket import broadcast_event

    for old_key in previous_public_keys:
        broadcast_event(
            "contact_resolved",
            {
                "previous_public_key": old_key,
                "contact": contact.model_dump(),
            },
        )


def _path_hash_mode_from_hop_width(hop_width: object) -> int:
    if not isinstance(hop_width, int):
        return 0
    return max(0, min(hop_width - 1, 2))


@router.get("", response_model=list[Contact])
async def list_contacts(
    limit: int = Query(default=100, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
) -> list[Contact]:
    """List contacts from the database."""
    return await ContactRepository.get_all(limit=limit, offset=offset)


class BulkDeleteRequest(BaseModel):
    public_keys: list[str] = Field(description="Public keys to delete")


class ImportContactsRequest(BaseModel):
    file: dict = Field(description="The parsed contact file, as written by export")
    apply: bool = Field(default=False, description="False only previews the changes")
    restore_deleted: bool = Field(default=False, description="Also bring back deleted contacts")


async def _after_import(report: dict) -> None:
    """Tie old messages to the new names, tell the pages, and load new favorites on the radio."""
    for item in report["new"] + report["changed"]:
        contact = await ContactRepository.get_by_key(item["public_key"])
        if contact is None:
            continue
        await promote_prefix_contacts_for_contact(public_key=contact.public_key, log=logger)
        await record_contact_name_and_reconcile(
            public_key=contact.public_key,
            contact_name=contact.name,
            timestamp=int(time.time()),
            log=logger,
        )
        await _broadcast_contact_update(contact)
        if contact.favorite:
            await ensure_contact_on_radio(contact.public_key, force=True, wait=True)


class CleanupAutomaticRequest(BaseModel):
    enabled: bool


@router.get("/radio-usage")
async def radio_usage() -> dict:
    """How full the radio's contact table is, and which contacts are on it."""
    return await read_radio_usage()


@router.get("/deleted")
async def list_deleted_contacts() -> list[dict]:
    """Contacts the user deleted; they stay deleted until added again."""
    return await ContactRepository.list_deleted()


@router.get("/cleanup")
async def preview_cleanup() -> dict:
    """The old contacts a cleanup would remove now."""
    contacts = await removable_contacts()
    return {
        "days": UNUSED_DAYS,
        "automatic": await ContactRepository.get_cleanup_automatic(),
        "contacts": [
            {
                "public_key": c.public_key,
                "name": c.name,
                "type": c.type,
                "last_heard": max(c.last_seen or 0, c.last_advert or 0) or None,
            }
            for c in contacts
        ],
    }


@router.post("/cleanup")
async def run_cleanup(request: BulkDeleteRequest) -> dict:
    """Back up, then remove those of the listed contacts that are still old and unused."""
    try:
        return await remove_old_contacts({k.lower() for k in request.public_keys})
    except BackupError as e:
        raise HTTPException(status_code=500, detail=f"Nothing was removed. {e}") from e


@router.put("/cleanup/automatic")
async def set_cleanup_automatic(request: CleanupAutomaticRequest) -> dict:
    """Remove old contacts by itself after each nightly backup (off unless switched on)."""
    await ContactRepository.set_cleanup_automatic(request.enabled)
    return {"automatic": request.enabled}


@router.post("/import")
async def import_contact_file(
    request: ImportContactsRequest, background_tasks: BackgroundTasks
) -> dict:
    """Preview (default) or apply a contact file. Merges by key and never deletes."""
    try:
        report = await import_contacts(
            request.file, apply=request.apply, restore_deleted=request.restore_deleted
        )
    except ContactFileError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if request.apply:
        background_tasks.add_task(_after_import, report)
    return report


@router.get("/export")
async def export_contacts() -> JSONResponse:
    """All contacts as one file. No passwords and no private key."""
    stamp = time.strftime("%Y%m%d")
    return JSONResponse(
        await build_contact_export(),
        headers={"Content-Disposition": f'attachment; filename="meshchat-contacts-{stamp}.json"'},
    )


@router.get("/nearby-repeaters", response_model=list[NearbyRepeater])
async def list_nearby_repeaters(
    max_hops: int = Query(default=1, ge=0, le=8),
    days: int = Query(default=30, ge=1, le=365),
) -> list[NearbyRepeater]:
    """Repeaters heard within max_hops hops (0 = directly), nearest first. Reads stored adverts only."""
    return await ContactAdvertPathRepository.get_nearby_repeaters(max_hops=max_hops, days=days)


@router.post("", response_model=Contact)
async def create_contact(
    request: CreateContactRequest, background_tasks: BackgroundTasks
) -> Contact:
    """Create a new contact in the database.

    If the contact already exists, updates the name (if provided).
    If try_historical is True, attempts to decrypt historical DM packets.
    """
    # Validate hex format
    try:
        bytes.fromhex(request.public_key)
    except ValueError as e:
        raise HTTPException(status_code=400, detail="Invalid public key: must be valid hex") from e

    # adding a contact by hand undoes an earlier delete
    await ContactRepository.forget_deleted(request.public_key)

    # Check if contact already exists
    existing = await ContactRepository.get_by_key(request.public_key)
    if existing:
        # Update name if provided and record name history
        if request.name:
            await ContactRepository.upsert(existing.to_upsert(name=request.name))
            refreshed = await ContactRepository.get_by_key(request.public_key)
            if refreshed is not None:
                existing = refreshed
            await record_contact_name_and_reconcile(
                public_key=request.public_key,
                contact_name=request.name,
                timestamp=int(time.time()),
                log=logger,
            )

        promoted_keys = await promote_prefix_contacts_for_contact(
            public_key=request.public_key,
            log=logger,
        )
        if promoted_keys:
            refreshed = await ContactRepository.get_by_key(request.public_key)
            if refreshed is not None:
                existing = refreshed
                await _broadcast_contact_resolution(promoted_keys, existing)

        # Trigger historical decryption if requested (even for existing contacts)
        if request.try_historical:
            await start_historical_dm_decryption(
                background_tasks, request.public_key, request.name or existing.name
            )

        await _broadcast_contact_update(existing)
        return existing

    # Create new contact
    lower_key = request.public_key.lower()
    contact_upsert = ContactUpsert(
        public_key=lower_key,
        name=request.name,
        type=request.type,
        on_radio=False,
    )
    await ContactRepository.upsert(contact_upsert)
    logger.info("Created contact %s", lower_key[:12])
    promoted_keys = await promote_prefix_contacts_for_contact(
        public_key=lower_key,
        log=logger,
    )

    await record_contact_name_and_reconcile(
        public_key=lower_key,
        contact_name=request.name,
        timestamp=int(time.time()),
        log=logger,
    )

    # Trigger historical decryption if requested
    if request.try_historical:
        await start_historical_dm_decryption(background_tasks, lower_key, request.name)

    stored = await ContactRepository.get_by_key(lower_key)
    if stored is None:
        raise HTTPException(status_code=500, detail="Contact was created but could not be reloaded")
    await _broadcast_contact_update(stored)
    await _broadcast_contact_resolution(promoted_keys, stored)
    return stored


@router.post("/{public_key}/mark-read")
async def mark_contact_read(public_key: str) -> dict:
    """Mark a contact conversation as read (update last_read_at timestamp)."""
    contact = await _resolve_contact_or_404(public_key)

    updated = await ContactRepository.update_last_read_at(contact.public_key)
    if not updated:
        raise HTTPException(status_code=500, detail="Failed to update read state")

    return {"status": "ok", "public_key": contact.public_key}


@router.post("/bulk-delete")
async def bulk_delete_contacts(request: BulkDeleteRequest) -> dict:
    """Delete multiple contacts from the database (and radio if present)."""
    from app.websocket import broadcast_event

    # Resolve all contacts first
    contacts_to_delete: list[Contact] = []
    for key in request.public_keys:
        contact = await ContactRepository.get_by_key(key.lower())
        if contact:
            contacts_to_delete.append(contact)

    await remove_contacts_from_radio(contacts_to_delete, manager=radio_manager)

    # Delete from database and broadcast events
    deleted = 0
    for contact in contacts_to_delete:
        await ContactRepository.remember_deleted(contact)
        await ContactRepository.delete(contact.public_key)
        broadcast_event("contact_deleted", {"public_key": contact.public_key})
        deleted += 1

    logger.info("Bulk deleted %d/%d contacts", deleted, len(request.public_keys))
    return {"deleted": deleted}


@router.delete("/{public_key}")
async def delete_contact(public_key: str) -> dict:
    """Delete a contact from the database (and radio if present)."""
    contact = await _resolve_contact_or_404(public_key)

    await remove_contacts_from_radio([contact], manager=radio_manager)

    # Delete from database, and remember it so it does not come back by itself
    await ContactRepository.remember_deleted(contact)
    await ContactRepository.delete(contact.public_key)
    logger.info("Deleted contact %s", contact.public_key[:12])

    from app.websocket import broadcast_event

    broadcast_event("contact_deleted", {"public_key": contact.public_key})

    return {"status": "ok"}


@router.post("/{public_key}/trace", response_model=TraceResponse)
async def request_trace(public_key: str) -> TraceResponse:
    """Send a single-hop trace to a contact and wait for the result.

    The trace path contains the contact's 4-byte pubkey hash as the sole hop
    (no intermediate repeaters). This uses TRACE's dedicated width flags rather
    than the radio's normal path_hash_mode setting.
    """
    radio_manager.require_connected()

    contact = await _resolve_contact_or_404(public_key)

    tag = random.randint(1, 0xFFFFFFFF)
    # Use a 4-byte contact hash for low-collision direct trace targeting.
    contact_hash = contact.public_key[: TRACE_HASH_BYTES * 2]

    # Trace does not need auto-fetch suspension: response arrives as TRACE_DATA
    # from the reader loop, not via get_msg().
    async with radio_manager.radio_operation("request_trace", pause_polling=True) as mc:
        # Ensure contact is on radio so the trace can reach them
        await _ensure_on_radio(mc, contact)

        logger.info(
            "Sending trace to %s (tag=%d, hash=%s)", contact.public_key[:12], tag, contact_hash
        )
        result = await mc.commands.send_trace(
            path=contact_hash,
            tag=tag,
            flags=TRACE_FLAGS_4BYTE,
        )

        if result.type == EventType.ERROR:
            raise HTTPException(status_code=422, detail=f"Failed to send trace: {result.payload}")

        # Wait for the matching TRACE_DATA event
        event = await mc.wait_for_event(
            EventType.TRACE_DATA,
            attribute_filters={"tag": tag},
            timeout=15,
        )

    if event is None:
        raise HTTPException(status_code=408, detail="No trace response heard")

    trace = event.payload
    path = trace.get("path", [])
    path_len = trace.get("path_len", 0)

    # remote_snr: first entry in path (what the target heard us at)
    remote_snr = path[0]["snr"] if path else None
    # local_snr: last entry in path (what we heard them at on the bounce-back)
    local_snr = path[-1]["snr"] if path else None

    logger.info(
        "Trace result for %s: path_len=%d, remote_snr=%s, local_snr=%s",
        contact.public_key[:12],
        path_len,
        remote_snr,
        local_snr,
    )

    return TraceResponse(remote_snr=remote_snr, local_snr=local_snr, path_len=path_len)


@router.post("/{public_key}/path-discovery", response_model=PathDiscoveryResponse)
async def request_path_discovery(public_key: str) -> PathDiscoveryResponse:
    """Discover the current forward and return paths to a known contact."""
    radio_manager.require_connected()

    contact = await _resolve_contact_or_404(public_key)
    pubkey_prefix = contact.public_key[:12]

    async with radio_manager.radio_operation("request_path_discovery", pause_polling=True) as mc:
        await _ensure_on_radio(mc, contact)

        response_task = asyncio.create_task(
            mc.wait_for_event(
                EventType.PATH_RESPONSE,
                attribute_filters={"pubkey_pre": pubkey_prefix},
                timeout=15,
            )
        )
        try:
            result = await mc.commands.send_path_discovery(contact.public_key)
            if result.type == EventType.ERROR:
                raise HTTPException(
                    status_code=422,
                    detail=f"Failed to send path discovery: {result.payload}",
                )

            event = await response_task
        finally:
            if not response_task.done():
                response_task.cancel()
            with suppress(asyncio.CancelledError):
                await response_task

        if event is None:
            raise HTTPException(status_code=408, detail="No path discovery response heard")

        payload = event.payload
        forward_path = str(payload.get("out_path") or "")
        forward_len = int(payload.get("out_path_len") or 0)
        forward_mode = _path_hash_mode_from_hop_width(payload.get("out_path_hash_len"))
        return_path = str(payload.get("in_path") or "")
        return_len = int(payload.get("in_path_len") or 0)
        return_mode = _path_hash_mode_from_hop_width(payload.get("in_path_hash_len"))

        await ContactRepository.update_direct_path(
            contact.public_key,
            forward_path,
            forward_len,
            forward_mode,
        )
        refreshed_contact = await _resolve_contact_or_404(contact.public_key)

        try:
            await add_contact_to_radio(mc, refreshed_contact)
        except Exception:
            logger.warning(
                "Failed to sync discovered path back to radio for %s",
                refreshed_contact.public_key[:12],
                exc_info=True,
            )

    await _broadcast_contact_update(refreshed_contact)

    return PathDiscoveryResponse(
        contact=refreshed_contact,
        forward_path=PathDiscoveryRoute(
            path=forward_path,
            path_len=forward_len,
            path_hash_mode=forward_mode,
        ),
        return_path=PathDiscoveryRoute(
            path=return_path,
            path_len=return_len,
            path_hash_mode=return_mode,
        ),
    )


@router.post("/{public_key}/routing-override")
async def set_contact_routing_override(
    public_key: str, request: ContactRoutingOverrideRequest
) -> dict:
    """Set, force, or clear an explicit routing override for a contact."""
    contact = await _resolve_contact_or_404(public_key)

    route_text = request.route.strip()
    if route_text == "":
        await ContactRepository.clear_routing_override(contact.public_key)
        logger.info(
            "Cleared routing override for %s",
            contact.public_key[:12],
        )
    elif route_text == "-1":
        await ContactRepository.set_routing_override(contact.public_key, "", -1, -1)
        logger.info("Set forced flood routing override for %s", contact.public_key[:12])
    elif route_text == "0":
        await ContactRepository.set_routing_override(contact.public_key, "", 0, 0)
        logger.info("Set forced direct routing override for %s", contact.public_key[:12])
    else:
        try:
            path_hex, path_len, hash_mode = parse_explicit_hop_route(route_text)
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err)) from err

        await ContactRepository.set_routing_override(
            contact.public_key,
            path_hex,
            path_len,
            hash_mode,
        )
        logger.info(
            "Set explicit routing override for %s: %d hop(s), %d-byte IDs",
            contact.public_key[:12],
            path_len,
            hash_mode + 1,
        )

    updated_contact = await ContactRepository.get_by_key(contact.public_key)
    if updated_contact:
        await _best_effort_push_contact_to_radio(updated_contact, "set_routing_override_on_radio")
        await _broadcast_contact_update(updated_contact)

    return {"status": "ok", "public_key": contact.public_key}


# ---------------------------------------------------------------------------
# On-demand contact telemetry (CayenneLPP)
# ---------------------------------------------------------------------------
