"""Restore a backup chosen on the page.

The database cannot be swapped under a running server, so the chosen backup is first checked and
set ready in `restore-pending/`, then the server restarts itself and swaps the files before it
opens the database. Nothing is thrown away: a backup of the current data is made first, and the
replaced files are kept as `*.before-restore-<time>`. Sign-in data lives in its own file and is
not touched.
"""

import asyncio
import json
import logging
import os
import shutil
import signal
import sqlite3
import sys
import time
import uuid
from contextlib import closing
from pathlib import Path

from app.config import settings
from app.migrations import known_migrations
from app.services import backup, second_copy

logger = logging.getLogger(__name__)

PENDING = "restore-pending"
MARKER = "restore.json"
RESULT = "last-restore.json"
KEY = "secret.key"
RESTART_DELAY = 1.0  # long enough for the answer to reach the page
COPY_TIMEOUT = 600  # fetching a backup from the second copy

_lock = asyncio.Lock()
_restarting = False


class RestoreError(RuntimeError):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _pending_dir() -> Path:
    return backup.data_dir() / PENDING


def in_progress() -> bool:
    return _restarting or (_pending_dir() / MARKER).is_file()


def last_result() -> dict | None:
    try:
        data = json.loads((backup.data_dir() / RESULT).read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _check_database(path: Path) -> int:
    """Raise unless this is a sound MeshChat database this version can open. Returns contacts."""
    try:
        with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as db:
            if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise RestoreError("This backup is damaged; nothing was changed")
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"contacts", "messages"} <= tables:
                raise RestoreError("This backup holds no MeshChat data; nothing was changed")
            newest = db.execute("PRAGMA user_version").fetchone()[0]
            if "schema_migrations" in tables:
                row = db.execute("SELECT MAX(num) FROM schema_migrations").fetchone()
                newest = max(newest, row[0] or 0)
            if newest > max(known_migrations()):
                raise RestoreError(
                    "This backup was made by a newer MeshChat; update MeshChat first, "
                    "then restore it. Nothing was changed"
                )
            return db.execute("SELECT COUNT(*) FROM contacts").fetchone()[0]
    except sqlite3.Error as e:
        raise RestoreError(f"This backup cannot be read: {e}. Nothing was changed") from e


def _stage(source_root: Path, name: str) -> dict:
    """Copy the chosen backup next to the database and check the copy."""
    source = source_root / name
    chosen = next((b for b in backup.read_backups(source_root) if b["name"] == name), None)
    if chosen is None:
        raise RestoreError("That backup is not there any more", 404)
    db_name = Path(settings.database_path).name
    database = source / db_name
    if not database.is_file():
        found = sorted(source.glob("*.db"))
        if len(found) != 1:
            raise RestoreError("This backup holds no database; nothing was changed")
        database = found[0]

    pending = _pending_dir()
    shutil.rmtree(pending, ignore_errors=True)
    pending.mkdir(mode=0o700)
    backup.copy_private(database, pending / db_name)
    contacts = _check_database(pending / db_name)
    # with MESHCORE_SECRET_KEY set, that key is used and a key file would be ignored
    if (source / KEY).is_file() and not settings.secret_key:
        backup.copy_private(source / KEY, pending / KEY)
    return {"contacts": contacts, "backup_created_at": chosen["created_at"]}


async def request(name: str, location: str) -> dict:
    """Set a backup ready and restart the server to put it in place."""
    if not backup.NAME.fullmatch(name):
        raise RestoreError("That is not the name of a backup", 404)
    if _lock.locked() or in_progress():
        raise RestoreError("A restore is already under way", 409)
    async with _lock:
        try:
            order = await _set_ready(name, location)
        except BaseException:
            shutil.rmtree(_pending_dir(), ignore_errors=True)  # it holds a copy of the data
            raise
        logger.info("Restoring %s: restarting to put it in place", name)
        request_restart()
    return order


async def _set_ready(name: str, location: str) -> dict:
    """Stage the chosen backup, back up the current data, and leave the order for the next start."""
    try:
        # while the lock is held, no new backup can tidy the chosen one away
        async with backup.lock():
            if location == "copy":
                staged = await second_copy.in_thread(
                    lambda: _stage(second_copy.marked_folder(), name), timeout=COPY_TIMEOUT
                )
            else:
                staged = await asyncio.to_thread(_stage, backup.backup_root(), name)
    except second_copy.CopyError as e:
        raise RestoreError(str(e)) from e
    except OSError as e:
        raise RestoreError(f"The backup could not be set ready: {e}", 500) from e

    safety = None
    try:
        safety = (await backup.make_backup("before-restore"))["name"]
    except backup.BackupError as e:
        # the current files are still kept aside, and a damaged database must stay restorable
        logger.warning("No backup of the current data before restoring: %s", e)

    order = {
        "id": uuid.uuid4().hex,
        "backup": name,
        "location": location,
        "requested_at": int(time.time()),
        "safety_backup": safety,
        **staged,
    }
    try:
        partial = _pending_dir() / f".{MARKER}.partial"
        partial.write_text(json.dumps(order))
        os.replace(partial, _pending_dir() / MARKER)
    except OSError as e:
        raise RestoreError(f"The backup could not be set ready: {e}", 500) from e
    return order


def apply_pending() -> dict | None:
    """At start, before the database is opened: put a waiting restore in place.

    Returns what happened, or None when nothing was waiting. Safe to run again if it was cut off.
    """
    pending = _pending_dir()
    marker = pending / MARKER
    if not marker.is_file():
        shutil.rmtree(pending, ignore_errors=True)  # cut off while being set ready
        return None
    stamp = time.strftime("%Y%m%d-%H%M%S")
    moved: list[tuple[Path, Path]] = []
    placed: list[Path] = []
    order: dict = {}
    error = None
    try:
        order = json.loads(marker.read_text())
        db_path = Path(settings.database_path).resolve()
        staged_db, staged_key = pending / db_path.name, pending / KEY
        _check_database(staged_db)
        # the -wal and -shm files belong to the old database; they keep matching names beside it
        aside = f"{db_path}.before-restore-{stamp}"
        targets = [(Path(f"{db_path}{x}"), Path(f"{aside}{x}")) for x in ("", "-wal", "-shm")]
        if staged_key.is_file():
            key = db_path.parent / KEY
            targets.append((key, Path(f"{key}.before-restore-{stamp}")))
        for current, kept in targets:
            if current.exists():
                os.rename(current, kept)
                moved.append((current, kept))
        sources = [(staged_db, db_path)]
        if staged_key.is_file():
            sources.append((staged_key, db_path.parent / KEY))
        for source, target in sources:
            partial = target.with_name(f".{target.name}.restoring")
            partial.unlink(missing_ok=True)
            backup.copy_private(source, partial)
            os.replace(partial, target)
            placed.append(target)
    except Exception as e:
        error = str(e)
        logger.error("The restore failed, keeping the current data: %s", e)
        for target in placed:
            target.unlink(missing_ok=True)
        for current, kept in reversed(moved):
            os.rename(kept, current)
        for leftover in backup.data_dir().glob(".*.restoring"):
            leftover.unlink(missing_ok=True)
    result = {
        **order,
        "applied_at": int(time.time()),
        "ok": error is None,
        "error": error,
        "kept_aside": f"before-restore-{stamp}" if error is None and moved else None,
    }
    try:
        (backup.data_dir() / RESULT).write_text(json.dumps(result))
    except OSError as e:
        logger.warning("Could not note the result of the restore: %s", e)
    shutil.rmtree(pending, ignore_errors=True)
    if error is None:
        logger.info("Restored the backup %s", order.get("backup"))
    return result


def request_restart() -> None:
    """Stop cleanly in a moment; `restart_if_requested` then starts the server again."""
    global _restarting
    _restarting = True
    asyncio.get_running_loop().call_later(RESTART_DELAY, os.kill, os.getpid(), signal.SIGTERM)


def restart_if_requested() -> None:
    """The last step of a clean stop: run the same command again in this process.

    Works with or without a container restart policy.
    """
    if _restarting:
        logger.info("Starting again")
        logging.shutdown()
        os.execv(sys.executable, [sys.executable, *sys.orig_argv[1:]])
