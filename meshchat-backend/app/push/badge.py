"""The number on the Home Screen icon: what the open page would show on its Unread tab.

Unread messages of contacts and channels, without muted and hidden channels and blocked senders. When
there are none, the mentions not looked at yet. The page works out the same number for itself
(``waiting()`` in ``phone.js``); a change to one belongs in the other.
"""

import logging
import time

from app.models import AppSettings
from app.push import rules
from app.repository import ChannelRepository, MessageRepository
from app.repository.contacts import ContactRepository
from app.repository.ui_prefs import hidden_channel_keys, page_prefs
from app.services import personal

logger = logging.getLogger(__name__)


async def unread_total(app_settings: AppSettings) -> int:
    keys, names = app_settings.blocked_keys, app_settings.blocked_names
    data = await MessageRepository.get_unread_counts(blocked_keys=keys, blocked_names=names)
    hidden = await hidden_channel_keys()
    blocked = {k.lower() for k in keys}
    total = 0
    for state_key, count in data["counts"].items():
        kind, _, key = state_key.partition("-")
        if kind == "channel":
            if key.upper() in hidden:
                continue
        else:
            # the page lists contacts it knows, and leaves out blocked ones
            contact = await ContactRepository.get_by_key(key)
            if contact is None or key.lower() in blocked or contact.name in names:
                continue
        total += count
    return total or await _unseen_mentions(keys, names)


async def _unseen_mentions(keys: list[str], names: list[str]) -> int:
    mine = await personal.get()
    if not mine.mention_terms:
        return 0
    prefs = await page_prefs()
    done = set(prefs.get("mentions-read") or []) | set(prefs.get("mentions-dismissed") or [])
    seen = prefs.get("mentions-seen") or 0
    since = time.time() - mine.mention_days * 86400
    muted = {c.key.upper() for c in await ChannelRepository.get_all() if c.muted}
    found: set[int] = set()
    for term in mine.mention_terms:
        for message in await MessageRepository.get_all(
            q=term, limit=200, blocked_keys=keys or None, blocked_names=names or None
        ):
            if (
                not message.outgoing
                and message.received_at > seen
                and message.received_at >= since
                and message.id not in done
                and not (message.type == "CHAN" and message.conversation_key.upper() in muted)
                and rules.is_mention(message.model_dump(), mine.mention_terms, mine.mention_ignore)
            ):
                found.add(message.id)
    return len(found)


async def with_badge(payload: dict, app_settings: AppSettings) -> dict:
    """The alert with the number for the icon. An alert is never held back for want of the number."""
    try:
        return {**payload, "badge": await unread_total(app_settings)}
    except Exception as e:
        logger.warning("Phone alert sent without the icon number: %s", type(e).__name__)
        return payload
