"""Personal settings, kept on the server: your repeater, the words that mention you, how long
things stay listed, and whether sending is allowed.

They used to live in the page's ``config.js``; a page copies those values here once. "Sending
off" is enforced here, so nothing that sends a message can go round it.
"""

import logging

from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator

from app.models import CONTACT_TYPE_REPEATER
from app.repository import ContactRepository
from app.repository.setup import SavedRecordRepository
from app.websocket import broadcast_event

logger = logging.getLogger(__name__)

TABLE = "personal_settings"
MAX_WORDS, MAX_WORD = 20, 64
SENDING_OFF = "Sending is switched off (Settings, Personal)"

# read on every send, so kept in memory; loaded at start and updated with every change
_send_enabled = True


def _words(values: list[str]) -> list[str]:
    found: list[str] = []
    for value in values:
        word = value.strip()[:MAX_WORD]
        if word and word.lower() not in {w.lower() for w in found}:
            found.append(word)
    return found[:MAX_WORDS]


class PersonalFields(BaseModel):
    repeater_key: str = Field(default="", pattern=r"^([0-9a-f]{64})?$")
    mention_terms: list[str] = Field(default_factory=list)
    mention_ignore: list[str] = Field(default_factory=list)
    mention_days: int = Field(default=7, ge=1, le=365)
    dm_hide_days: int = Field(default=3, ge=1, le=365)
    send_enabled: bool = True

    @field_validator("mention_terms", "mention_ignore")
    @classmethod
    def tidy(cls, value: list[str]) -> list[str]:
        return _words(value)


class PersonalSettings(PersonalFields):
    saved: bool = False  # False: nothing saved yet, these are the defaults


class PageFileValues(BaseModel):
    """What the page's config file held. Read leniently: it was edited by hand."""

    repeater_name: str = ""
    mention_terms: list[str] = Field(default_factory=list)
    mention_ignore: list[str] = Field(default_factory=list)
    mention_days: float = 7
    dm_hide_days: float = 3
    send_enabled: bool = True


async def get() -> PersonalSettings:
    data = await SavedRecordRepository.get(TABLE)
    if data is None:
        return PersonalSettings()
    return PersonalSettings(**data, saved=True)


async def load() -> None:
    """At start, once the database is open."""
    global _send_enabled
    _send_enabled = (await get()).send_enabled


async def _store(changes: dict, *, only_if_empty: bool = False) -> PersonalSettings:
    global _send_enabled
    data = await SavedRecordRepository.merge(TABLE, changes, only_if_empty=only_if_empty)
    result = PersonalSettings(**data, saved=True)
    _send_enabled = result.send_enabled
    broadcast_event("personal_settings", result.model_dump())
    return result


async def update(changes: dict) -> PersonalSettings:
    """Change the given fields only. The values must already be checked."""
    current = await SavedRecordRepository.get(TABLE)
    base = {} if current else PersonalFields().model_dump()
    return await _store({**base, **changes})


async def import_page_file(values: PageFileValues) -> PersonalSettings:
    """Copy the page file's values in, once: anything already saved stays."""
    if await SavedRecordRepository.get(TABLE) is not None:
        return await get()
    repeater = ""
    name = values.repeater_name.strip()
    if name:
        contacts = await ContactRepository.get_all(limit=100000)
        matches = [c for c in contacts if c.name == name and c.type == CONTACT_TYPE_REPEATER]
        if matches:
            repeater = max(matches, key=lambda c: c.last_seen or 0).public_key
    fields = PersonalFields(
        repeater_key=repeater,
        mention_terms=values.mention_terms,
        mention_ignore=values.mention_ignore,
        mention_days=min(365, max(1, round(values.mention_days))),
        dm_hide_days=min(365, max(1, round(values.dm_hide_days))),
        send_enabled=values.send_enabled,
    )
    logger.info("Copied the page file's personal settings to the server")
    return await _store(fields.model_dump(), only_if_empty=True)


def sending_enabled() -> bool:
    return _send_enabled


def require_sending() -> None:
    """Call before anything that sends a message."""
    if not _send_enabled:
        raise HTTPException(status_code=403, detail=SENDING_OFF)
