"""Removing old contacts: neither used nor heard for 180 days, and only after a backup.

These are not remembered as deleted, so one that is heard again comes back.
"""

import logging
import time

from app.repository import AppSettingsRepository, ContactRepository
from app.services import backup
from app.services.radio_contacts import remove_contacts_from_radio
from app.websocket import broadcast_event

logger = logging.getLogger(__name__)

UNUSED_DAYS = 180


async def removable_contacts() -> list:
    app_settings = await AppSettingsRepository.get()
    tracked = {
        k.lower()
        for k in app_settings.tracked_telemetry_repeaters + app_settings.tracked_telemetry_contacts
    }
    cutoff = int(time.time()) - UNUSED_DAYS * 86400
    return await ContactRepository.get_unused_since(cutoff, keep=tracked)


async def remove_old_contacts(only: set[str] | None = None) -> dict:
    """Back up, then remove the old contacts (``only``: just those of them the user was shown).

    Raises BackupError, having removed nothing, when the backup fails.
    """
    made = await backup.make_backup("before-cleanup")
    # judged after the backup, so anything heard or used meanwhile is kept
    contacts = [c for c in await removable_contacts() if only is None or c.public_key in only]
    await remove_contacts_from_radio(contacts)
    for contact in contacts:
        await ContactRepository.delete(contact.public_key)
        broadcast_event("contact_deleted", {"public_key": contact.public_key})
    if contacts:
        logger.info("Removed %d old contacts (backup %s)", len(contacts), made["name"])
    return {"removed": len(contacts), "backup": made["name"]}


async def run_after_nightly_backup() -> None:
    if await ContactRepository.get_cleanup_automatic() and await removable_contacts():
        await remove_old_contacts()
