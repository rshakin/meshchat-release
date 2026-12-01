"""Putting one contact on the radio: the single add function, which makes room when the table is full.

The radio's contact table is a small cache of the host's contact list. Everything that needs a
contact on the radio goes through `add_contact_to_radio`. When the radio answers "table full", the
least important contact that is not protected is removed and the add is tried once more. Favorites
and repeaters or rooms with a saved login are protected. A contact the host does not know yet is
copied to the host before it is removed, and nothing is removed if the radio's list cannot be read.
"""

import asyncio
import logging
import time

from meshcore import EventType, MeshCore

from app.models import CONTACT_TYPE_REPEATER, Contact, ContactUpsert
from app.repository import AppSettingsRepository, ContactRepository, RepeaterCredentialsRepository
from app.services.radio_runtime import radio_runtime as radio_manager

logger = logging.getLogger(__name__)

ERROR_NOT_FOUND = 2
ERROR_TABLE_FULL = 3
_GET_CONTACTS_TIMEOUT = 10
_RADIO_FAVORITE = 0x01
ARRIVAL_THROTTLE_SECONDS = 60  # one check per sender per minute is enough for their retries

_arrival_seen: dict[str, float] = {}
_arrival_tasks: set[asyncio.Task] = set()


class RadioContactError(RuntimeError):
    """The contact could not be put on the radio; the message says why."""


def evict_removed_contact_from_library_cache(mc: MeshCore, public_key: str) -> None:
    """Keep the library's contact cache consistent after a successful removal."""
    # LIBRARY INTERNAL FIXUP: The MeshCore library's remove_contact() sends the
    # remove command over the wire but does NOT update the library's in-memory
    # contact cache (mc._contacts). This is a gap in the library — there's no
    # public API to clear a single contact from the cache, and the library only
    # refreshes it on a full get_contacts() call.
    #
    # Why this matters: contact sync and targeted ensure/load paths use
    # mc.get_contact_by_key_prefix() to check whether a contact is already
    # loaded on the radio. That method searches mc._contacts. If we don't evict
    # the removed contact from the cache here, later syncs will still find it
    # and skip add_contact() calls, leaving the radio without the contact even
    # though the app thinks it is resident.
    mc._contacts.pop(public_key, None)


def remember_contact_in_library_cache(mc: MeshCore, payload: dict) -> None:
    """List a contact just put on the radio in the library's contact cache."""
    # LIBRARY INTERNAL FIXUP: add_contact() does not add to mc._contacts, which is only filled
    # when the whole contact list is read. send_anon_req() looks the contact up there and gives
    # up with "No contact found", without sending anything, when it is missing. The route in
    # the cache also has to be the one on the radio. The library changes this dict, so copy it.
    key = payload["public_key"]
    mc._contacts[key] = {**mc._contacts.get(key, {}), **payload}


def _error_code(result) -> int | None:
    if result is None or result.type != EventType.ERROR or not isinstance(result.payload, dict):
        return None
    return result.payload.get("error_code")


async def _protected_keys() -> set[str]:
    favorites = {c.public_key.lower() for c in await ContactRepository.get_favorites()}
    return favorites | set(await RepeaterCredentialsRepository.list_roles())


async def _pick_victim(on_radio: dict[str, dict], keep: str) -> str | None:
    """The least important unprotected contact on the radio.

    People without direct-message history go first (longest unheard first), then people with it
    (longest silent conversation first).
    """
    protected = await _protected_keys()
    recent_dm = await ContactRepository.get_recently_dm_active_non_repeaters(limit=100_000)
    dm_rank = {c.public_key.lower(): rank for rank, c in enumerate(recent_dm)}  # 0 = newest

    candidates = []
    for key, data in on_radio.items():
        if key == keep or key in protected:
            continue
        contact = await ContactRepository.get_by_key(key)
        if contact is None:
            if int(data.get("flags", 0)) & _RADIO_FAVORITE:
                continue  # a favorite set on the radio that the host has not imported yet
            heard = data.get("last_advert") or 0
        else:
            heard = max(contact.last_seen or 0, contact.last_advert or 0)
        if key in dm_rank:
            candidates.append(((1, -dm_rank[key]), key))
        else:
            candidates.append(((0, heard), key))
    return min(candidates)[1] if candidates else None


async def _free_one_slot(mc: MeshCore, keep: str) -> None:
    result = await mc.commands.get_contacts(timeout=_GET_CONTACTS_TIMEOUT)
    if result is None or result.type == EventType.ERROR:
        raise RadioContactError(
            "The radio's contact table is full and its list could not be read, so nothing was removed"
        )
    on_radio = {str(k).lower(): v for k, v in (result.payload or {}).items()}
    victim = await _pick_victim(on_radio, keep)
    if victim is None:
        raise RadioContactError(
            "The radio's contact table is full of favorites and saved logins. "
            "Remove a favorite or a saved login to make room"
        )
    if await ContactRepository.get_by_key(victim) is None:
        await ContactRepository.upsert(
            ContactUpsert.from_radio_dict(victim, on_radio[victim], on_radio=False)
        )
    payload = (
        mc.get_contact_by_key_prefix(victim[:12]) or on_radio[victim] or {"public_key": victim}
    )
    removed = await mc.commands.remove_contact(payload)
    if removed is None or (
        removed.type == EventType.ERROR and _error_code(removed) != ERROR_NOT_FOUND
    ):
        raise RadioContactError(
            "The radio's contact table is full and a contact could not be removed from it"
        )
    evict_removed_contact_from_library_cache(mc, victim)
    logger.info("Radio contact table full: removed %s to make room", victim[:12])


async def add_contact_to_radio(
    mc: MeshCore, contact: Contact | None = None, *, payload: dict | None = None
):
    """Add or update one contact on the radio, making room once if its table is full.

    The caller holds the radio operation lock. Returns the radio's reply (None when it did not
    answer). Raises RadioContactError when the radio refuses the contact.
    """
    if payload is None:
        assert contact is not None
        payload = contact.to_radio_dict()
    result = await mc.commands.add_contact(payload)
    if _error_code(result) == ERROR_TABLE_FULL:
        await _free_one_slot(mc, keep=str(payload.get("public_key", "")).lower())
        result = await mc.commands.add_contact(payload)
        if _error_code(result) == ERROR_TABLE_FULL:
            raise RadioContactError(
                "The radio's contact table is still full after removing a contact"
            )
    if result is not None and result.type == EventType.ERROR:
        raise RadioContactError(str(result.payload))
    return result


async def remove_contacts_from_radio(contacts: list[Contact], *, manager=None) -> None:
    """Best effort: take contacts off the radio (one it does not have is not an error)."""
    manager = manager or radio_manager
    if not manager.is_connected or not contacts:
        return
    try:
        async with manager.radio_operation("remove_contacts_from_radio") as mc:
            for contact in contacts:
                key = contact.public_key.lower()
                # ask by key even if the library's cache does not list it: the cache misses
                # contacts added since the radio's list was last read
                payload = mc.get_contact_by_key_prefix(key[:12]) or {"public_key": key}
                result = await mc.commands.remove_contact(payload)
                if result is None or (
                    result.type == EventType.ERROR and _error_code(result) != ERROR_NOT_FOUND
                ):
                    logger.warning("Radio did not remove contact %s", key[:12])
                else:
                    evict_removed_contact_from_library_cache(mc, key)
    except Exception as e:
        logger.warning("Removing contacts from the radio failed: %s", e)


async def add_sender_on_arrival(public_key: str) -> None:
    """Put the sender of an incoming direct message on the radio, so a retry is acknowledged.

    The radio only acknowledges messages from contacts in its table. A contact already there is
    left alone (its route on the radio may be newer than ours).
    """
    key = public_key.lower()
    if len(key) != 64 or not radio_manager.is_connected:
        return
    now = time.monotonic()
    if now - _arrival_seen.get(key, -ARRIVAL_THROTTLE_SECONDS) < ARRIVAL_THROTTLE_SECONDS:
        return
    _arrival_seen[key] = now
    try:
        contact = await ContactRepository.get_by_key(key)
        if contact is None or contact.type == CONTACT_TYPE_REPEATER:
            return
        app_settings = await AppSettingsRepository.get()
        if key in app_settings.blocked_keys or contact.name in app_settings.blocked_names:
            return
        async with radio_manager.radio_operation("add_sender_on_arrival") as mc:
            found = await mc.commands.get_contact_by_key(bytes.fromhex(key))
            if found is not None and found.type == EventType.NEXT_CONTACT:
                return
            await add_contact_to_radio(mc, contact)
        logger.info("Added %s to the radio after their message arrived", key[:12])
    except Exception as e:
        _arrival_seen.pop(key, None)  # try again with their next retry
        logger.warning("Could not add sender %s to the radio: %s", key[:12], e)


def schedule_add_on_arrival(public_key: str) -> None:
    """`add_sender_on_arrival` in the background: message ingest must not wait for the radio."""
    if not radio_manager.is_connected:
        return
    task = asyncio.create_task(add_sender_on_arrival(public_key))
    _arrival_tasks.add(task)
    task.add_done_callback(_arrival_tasks.discard)
