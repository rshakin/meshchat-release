"""The contact file: what Export writes (and Import reads)."""

import re
import time

from app.models import Contact
from app.repository import ContactRepository

FORMAT = "meshchat-contacts"
VERSION = 1
ALL = 1_000_000
MAX_IMPORT = 20_000


async def build_contact_export() -> dict:
    contacts = []
    for c in await ContactRepository.get_all(limit=ALL):
        if len(c.public_key) != 64:  # a sender known only by a key prefix is not a contact yet
            continue
        entry: dict = {"public_key": c.public_key, "name": c.name, "type": c.type}
        entry["favorite"] = c.favorite
        if c.route_override_len is not None:
            entry["route_override"] = {
                "path": c.route_override_path or "",
                "path_len": c.route_override_len,
                "path_hash_mode": c.route_override_hash_mode,
            }
        if c.lat is not None and c.lon is not None:
            entry["lat"], entry["lon"] = c.lat, c.lon
        contacts.append(entry)
    return {
        "format": FORMAT,
        "version": VERSION,
        "exported_at": int(time.time()),
        "contacts": contacts,
    }


class ContactFileError(ValueError):
    """The file as a whole cannot be imported."""


def _read_entry(raw: object) -> dict:
    """One contact from the file, checked. Raises ValueError with a plain reason."""
    if not isinstance(raw, dict):
        raise ValueError("not a contact")
    key = str(raw.get("public_key") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", key):
        raise ValueError("the public key must be 64 hex characters")
    name = raw.get("name")
    if name is not None and (not isinstance(name, str) or len(name) > 64):
        raise ValueError("the name must be text of at most 64 characters")
    kind = raw.get("type", 0)
    if type(kind) is not int or kind not in (0, 1, 2, 3, 4):
        raise ValueError("unknown contact type")
    favorite = raw.get("favorite", False)
    if not isinstance(favorite, bool):
        raise ValueError("favorite must be true or false")
    entry = {"public_key": key, "name": (name or "").strip() or None, "type": kind}
    entry.update(favorite=favorite, position=None, route=None)
    lat, lon = raw.get("lat"), raw.get("lon")
    if lat is not None or lon is not None:
        numbers = all(isinstance(v, int | float) and not isinstance(v, bool) for v in (lat, lon))
        if not numbers or not (abs(lat) <= 90 and abs(lon) <= 180):
            raise ValueError("the position is not valid")
        if (lat, lon) != (0, 0):
            entry["position"] = (float(lat), float(lon))
    route = raw.get("route_override")
    if route is not None:
        try:
            path, length = str(route["path"]).lower(), int(route["path_len"])
            mode = -1 if length == -1 else int(route.get("path_hash_mode") or 0)
        except (KeyError, TypeError, ValueError) as e:
            raise ValueError("the route override is not valid") from e
        hop_chars = length * (mode + 1) * 2 if length > 0 else 0
        if not (-1 <= length <= 63 and -1 <= mode <= 2) or len(path) != hop_chars:
            raise ValueError("the route override is not valid")
        if not re.fullmatch(r"[0-9a-f]*", path):
            raise ValueError("the route override is not valid")
        entry["route"] = (path, length, mode)
    return entry


def _compare(host: Contact, entry: dict) -> tuple[list[str], list[str]]:
    """(what the file would fill in, where the host keeps its own different value)."""
    fills, kept = [], []

    def field(label: str, mine: object, theirs: object) -> None:
        if theirs is None:
            return
        if mine is None:
            fills.append(label)
        elif mine != theirs:
            kept.append(label)

    field("name", host.name or None, entry["name"])
    field("type", host.type or None, entry["type"] or None)
    position = None if host.lat is None or host.lon is None else (host.lat, host.lon)
    field("position", position, entry["position"])
    override = None
    if host.route_override_len is not None:
        override = (
            host.route_override_path or "",
            host.route_override_len,
            host.route_override_hash_mode,
        )
    field("route override", override, entry["route"])
    if entry["favorite"] and not host.favorite:
        fills.append("favorite")
    return fills, kept


async def _write(entry: dict, fills: list[str] | None) -> None:
    """Create the contact (``fills`` None) or fill in the listed gaps. Nothing else changes."""
    key = entry["public_key"]
    wanted = (lambda _f: True) if fills is None else fills.__contains__
    host = await ContactRepository.get_by_key(key)
    row: dict = {"public_key": key, "flags": host.flags if host else 0}
    if wanted("name"):
        row["name"] = entry["name"]
    if wanted("type"):
        row["type"] = entry["type"]
    if wanted("position") and entry["position"]:
        row["lat"], row["lon"] = entry["position"]
    await ContactRepository.upsert(row)
    if wanted("route override") and entry["route"]:
        await ContactRepository.set_routing_override(key, *entry["route"])
    if wanted("favorite") and entry["favorite"]:
        await ContactRepository.set_favorite(key, True)


async def import_contacts(data: object, *, apply: bool, restore_deleted: bool = False) -> dict:
    """Merge a contact file into the host list by public key. Previews unless ``apply``.

    New contacts are added; for known ones only missing details are filled in (and a favorite
    added), so a file can never overwrite or delete anything. Deleted contacts are left out unless
    ``restore_deleted``.
    """
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise ContactFileError("This is not a MeshChat contact file")
    if data.get("version") != VERSION:
        raise ContactFileError("This contact file was made by a different version")
    entries = data.get("contacts")
    if not isinstance(entries, list) or len(entries) > MAX_IMPORT:
        raise ContactFileError(f"The file must hold a list of at most {MAX_IMPORT} contacts")

    report: dict = {"new": [], "changed": [], "kept": [], "deleted": [], "invalid": []}
    unchanged, seen, writes = 0, set(), []
    for index, raw in enumerate(entries, start=1):
        try:
            entry = _read_entry(raw)
            if entry["public_key"] in seen:
                raise ValueError("the same key appears twice")
        except ValueError as e:
            report["invalid"].append({"index": index, "reason": str(e)})
            continue
        key = entry["public_key"]
        seen.add(key)
        brief = {"public_key": key, "name": entry["name"], "type": entry["type"]}
        host = await ContactRepository.get_by_key(key)
        if host is None:
            if await ContactRepository.is_deleted(key):
                report["deleted"].append(brief)
                if not restore_deleted:
                    continue
            report["new"].append(brief)
            writes.append((entry, None))
            continue
        fills, kept = _compare(host, entry)
        brief["name"] = host.name or entry["name"]
        if kept:
            report["kept"].append({**brief, "fields": kept})
        if fills:
            report["changed"].append({**brief, "fields": fills})
            writes.append((entry, fills))
        else:
            unchanged += 1

    if apply:
        for entry, fills in writes:
            if fills is None:
                await ContactRepository.forget_deleted(entry["public_key"])
            await _write(entry, fills)
    return {**report, "unchanged": unchanged, "applied": apply}
