"""Safe copies of the database and its secret key: nightly, and on demand.

Each backup is a folder `backup-YYYYMMDD-HHMMSS` holding the database (copied with SQLite's backup
API, so it is consistent while the app is running), the `secret.key` file when one is used, and a
small `backup.json`. A folder only gets its final name after the copy passed an integrity check.
Restore from the page (`services/restore.py`), or with `tools/restore_backup.py` while the back end
is stopped. `services/second_copy.py` keeps another copy in a folder on another machine.
"""

import asyncio
import json
import logging
import os
import re
import shutil
import sqlite3
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path

from app.config import settings

logger = logging.getLogger(__name__)

PREFIX = "backup-"
MANIFEST = "backup.json"
NAME = re.compile(r"backup-\d{8}-\d{6}(-\d+)?")
KEEP_PER_DAY = 3  # extra "back up now" copies must not push older days out
SAFETY_REASONS = (
    "before-upgrade",
    "before-restore",
    "before-radio-change",
)  # counted apart from the other copies
CHECK_INTERVAL = 900
FIRST_CHECK_DELAY = 60

_lock = asyncio.Lock()
_task: asyncio.Task | None = None
last_error: str | None = None


class BackupError(RuntimeError):
    pass


def data_dir() -> Path:
    """The folder holding the database and the files that belong next to it."""
    return Path(settings.database_path).resolve().parent


def backup_root() -> Path:
    if settings.backup_dir:
        return Path(settings.backup_dir)
    return data_dir() / "backups"


def list_backups() -> list[dict]:
    """Finished backups, newest first. Raises BackupError when the folder cannot be read."""
    try:
        return read_backups(backup_root())
    except OSError as e:
        raise BackupError(f"The backup folder cannot be read: {e}") from e


def read_backups(root: Path) -> list[dict]:
    """The finished backups in a folder, newest first."""
    found = []
    if not root.is_dir():
        return found
    for folder in root.iterdir():
        # only names MeshChat gives: anything else is never listed and so never tidied away
        if not NAME.fullmatch(folder.name) or not (folder / MANIFEST).is_file():
            continue
        try:
            manifest = json.loads((folder / MANIFEST).read_text())
        except (OSError, ValueError):
            continue
        if not isinstance(manifest, dict) or not isinstance(manifest.get("created_at"), int):
            continue  # damaged: it does not count as a backup
        size = sum(f.stat().st_size for f in folder.iterdir() if f.is_file())
        found.append({**manifest, "name": folder.name, "size_bytes": size})
    return sorted(found, key=lambda b: b["name"], reverse=True)


def expired(backups: list[dict]) -> set[str]:
    """Names to tidy away from a newest-first list.

    Kept: the newest `backup_keep_days` days, a few per day, and always the newest copy made
    before an upgrade.
    """
    days: set[str] = set()
    per_group: dict[tuple[str, bool], int] = {}
    upgrade = next((b["name"] for b in backups if b.get("reason") == "before-upgrade"), None)
    old = set()
    for backup in backups:
        day = backup["name"][len(PREFIX) :][:8]
        days.add(day)
        group = (day, backup.get("reason") in SAFETY_REASONS)
        per_group[group] = per_group.get(group, 0) + 1
        too_old = len(days) > settings.backup_keep_days or per_group[group] > KEEP_PER_DAY
        if too_old and backup["name"] != upgrade:
            old.add(backup["name"])
    return old


def _prune() -> None:
    for name in expired(list_backups()):
        shutil.rmtree(backup_root() / name, ignore_errors=True)


def copy_private(source: Path, target: Path) -> None:
    """Copy a file into a new one that only the owner can read."""
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as out, open(source, "rb") as src:
        shutil.copyfileobj(src, out)


def _make_backup(reason: str) -> dict:
    """Write one backup; any file or database problem comes out as BackupError."""
    try:
        made = _write_backup(reason)
    except (OSError, sqlite3.Error) as e:
        raise BackupError(f"Backup failed: {e}") from e
    try:
        _prune()
    except (OSError, BackupError) as e:
        logger.warning("Backed up, but old backups could not be tidied away: %s", e)
    return made


def _write_backup(reason: str) -> dict:
    db_path = Path(settings.database_path).resolve()
    if not db_path.is_file():
        raise BackupError("There is no database file to back up")
    root = backup_root()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    name, n = f"{PREFIX}{stamp}", 1
    while (root / name).exists():
        n += 1
        name = f"{PREFIX}{stamp}-{n}"
    partial = root / f".{name}.partial"
    shutil.rmtree(partial, ignore_errors=True)
    partial.mkdir(mode=0o700)
    try:
        copy = partial / db_path.name
        os.close(os.open(copy, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        with (
            closing(sqlite3.connect(db_path, timeout=30)) as source,
            closing(sqlite3.connect(copy)) as target,
        ):
            source.backup(target)
            if target.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise BackupError("The copied database failed its integrity check")
            contacts = target.execute("SELECT COUNT(*) FROM contacts").fetchone()[0]
            schema = target.execute("PRAGMA user_version").fetchone()[0]
        key_file = db_path.parent / "secret.key"
        has_key = not settings.secret_key and key_file.is_file()
        if has_key:
            copy_private(key_file, partial / "secret.key")
        manifest = {
            "created_at": int(time.time()),
            "database": db_path.name,
            "contacts": contacts,
            "has_secret_key": has_key,
            "reason": reason,
            "schema": schema,
        }
        (partial / MANIFEST).write_text(json.dumps(manifest))
        partial.rename(root / name)
    finally:
        shutil.rmtree(partial, ignore_errors=True)
    return {**manifest, "name": name}


def lock() -> asyncio.Lock:
    """Held while a backup is written and old ones are tidied away."""
    return _lock


async def make_backup(reason: str = "manual") -> dict:
    """Make one backup now. Raises BackupError; the reason is also kept in `last_error`."""
    global last_error
    async with _lock:
        try:
            result = await asyncio.to_thread(_make_backup, reason)
        except BackupError as e:
            last_error = str(e)
            raise
        last_error = None
    logger.info("Backed up %d contacts to %s", result["contacts"], result["name"])
    return result


def nightly_due(now: datetime) -> bool:
    backups = list_backups()
    if not backups:
        return True
    newest = datetime.fromtimestamp(backups[0]["created_at"])
    return newest.date() < now.date() and now.hour >= settings.backup_hour


async def run_nightly_if_due() -> dict | None:
    if not nightly_due(datetime.now()):
        return None
    return await make_backup("nightly")


async def ensure_recent_backup() -> bool:
    """True when a backup from the last day exists, making one if needed.

    Never raises: whatever goes wrong, the answer is False and the reason is kept in
    `last_error`, so radio setup carries on and leaves the radio's contacts alone.
    """
    global last_error
    try:
        backups = list_backups()
        if backups and time.time() - backups[0]["created_at"] < 86400:
            return True
        await make_backup("automatic")
    except Exception as e:
        last_error = str(e)
        logger.warning(
            "Could not back up before changing the radio: %s",
            e,
            exc_info=not isinstance(e, BackupError),
        )
        return False
    return True


async def _loop() -> None:
    await asyncio.sleep(FIRST_CHECK_DELAY)
    while True:
        try:
            if await run_nightly_if_due():
                from app.services.contact_cleanup import run_after_nightly_backup

                await run_after_nightly_backup()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Nightly backup failed")
        second_copy_soon()
        await asyncio.sleep(CHECK_INTERVAL)


def second_copy_soon() -> None:
    """Bring the second copy up to date in the background, if it is switched on."""
    from app.services import second_copy

    second_copy.sync_soon()


def start_backup_schedule() -> None:
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_loop())


async def stop_backup_schedule() -> None:
    global _task
    if _task and not _task.done():
        _task.cancel()
        try:
            await _task
        except asyncio.CancelledError:
            pass
    _task = None
