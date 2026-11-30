"""Bringing a contact reported by the radio into the host database.

The host is the main store. What the radio holds can be older than what the host already knows
(an old advert, a route from before the last path discovery), so a radio value replaces a host
value only when the host has none or the radio's is newer.
"""

import time
from collections.abc import Mapping
from typing import Any

from app.models import Contact, ContactUpsert
from app.repository import ContactRepository

CLOCK_SLACK = 86400  # a radio timestamp further in the future than this is a bad clock


def _trusted(timestamp: object, now: int) -> int:
    """The timestamp, or 0 when it is missing or impossibly far ahead."""
    if isinstance(timestamp, int) and 0 < timestamp <= now + CLOCK_SLACK:
        return timestamp
    return 0


def merge_radio_over_host(
    host: Contact, radio: ContactUpsert, radio_changed_at: object = None, now: int | None = None
) -> ContactUpsert:
    """What to write for a contact the host already has. None (or type 0) keeps the host value.

    ``radio.last_advert`` dates the radio's name, position, type and flags;
    ``radio_changed_at`` (the radio's `lastmod`) dates its route.
    """
    now = int(time.time()) if now is None else now
    advert = _trusted(radio.last_advert, now)
    changed = _trusted(radio_changed_at, now)
    newer = advert > (host.last_advert or 0)
    update = radio.model_copy()

    if host.name and not (newer and radio.name):
        update.name = None
    if host.type and not newer:
        update.type = 0
    if (radio.lat, radio.lon) == (0, 0) or (host.lat is not None and not newer):
        update.lat = update.lon = None
    if not newer:
        update.last_advert = None
        update.flags = host.flags

    # a route: only a real one, and only if the host has none or the radio's is newer;
    # "flood" on the radio never erases a route the host knows
    host_has_route = host.direct_path_len >= 0
    route_newer = changed > host.direct_path_updated_at if host.direct_path_updated_at else newer
    if (radio.direct_path_len or 0) >= 0 and (not host_has_route or route_newer):
        update.direct_path_updated_at = changed or None
    else:
        update.direct_path = update.direct_path_len = update.direct_path_hash_mode = None
    return update


async def upsert_from_radio(public_key: str, radio_data: Mapping[str, Any]) -> None:
    """Store a contact as the radio reports it, never replacing newer host data with older."""
    incoming = ContactUpsert.from_radio_dict(public_key.lower(), dict(radio_data), on_radio=False)
    existing = await ContactRepository.get_by_key(public_key)
    if existing is not None:
        incoming = merge_radio_over_host(existing, incoming, radio_data.get("lastmod"))
    await ContactRepository.upsert(incoming)
