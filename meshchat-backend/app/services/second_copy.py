"""A second copy of the backups, in a folder that belongs to another machine.

The folder (`MESHCORE_BACKUP_COPY_DIR`, `/backup-copy` unless set) is mounted into the server,
for example a share on a storage box. The page only switches the copy on and off; it cannot choose
a path, so nobody on the network can send the database and its key somewhere else.

Switching it on leaves a marker file in the folder. Without the marker nothing is written, so a
share that is no longer mounted is reported instead of quietly filling the local disk. The copies
hold the secret key: keep the folder private.
"""

import asyncio
import hashlib
import json
import logging
import os
import shutil
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from app.config import settings
from app.services import backup

logger = logging.getLogger(__name__)

MARKER = ".meshchat-backup-copy"
STATE = "backup-settings.json"  # next to the database, so a restore does not change it
ANSWER_TIMEOUT = 10  # a share that hangs must not hang the page

# its own threads: a hung share must not use up the ones the rest of the server shares
_threads = ThreadPoolExecutor(max_workers=2, thread_name_prefix="backup-copy")
_lock = asyncio.Lock()
_task: asyncio.Task | None = None
last_error: str | None = None


class CopyError(RuntimeError):
    pass


def folder() -> Path | None:
    return Path(settings.backup_copy_dir) if settings.backup_copy_dir else None


def enabled() -> bool:
    try:
        data = json.loads((backup.data_dir() / STATE).read_text())
    except (OSError, ValueError):
        return False
    return isinstance(data, dict) and data.get("second_copy") is True


def _save_enabled(value: bool) -> None:
    path = backup.data_dir() / STATE
    partial = path.with_name(f".{STATE}.partial")
    partial.write_text(json.dumps({"second_copy": value}))
    os.replace(partial, path)


def _usable_folder() -> Path:
    """The folder, checked: it must exist and be apart from MeshChat's own folders."""
    target = folder()
    if target is None:
        raise CopyError("No folder for the second copy is set on the server")
    if not target.is_dir():
        raise CopyError(
            f"There is no folder {target} on the server. Mount the share there, then try again"
        )
    resolved = target.resolve()
    own = [backup.data_dir(), backup.backup_root().resolve(), Path(__file__).resolve().parents[2]]
    for mine in own:
        if resolved == mine or resolved.is_relative_to(mine) or mine.is_relative_to(resolved):
            raise CopyError(
                f"{target} is one of MeshChat's own folders; use a folder apart from it"
            )
    return resolved


def marked_folder() -> Path:
    """The folder, when it still holds the marker left by switching the copy on."""
    target = _usable_folder()
    if not (target / MARKER).is_file():
        raise CopyError(
            f"The second copy folder {folder()} has lost its marker file. Is the share still "
            "mounted? Switch the second copy off and on again once it is"
        )
    return target


def _warning(target: Path) -> str | None:
    try:
        same = target.stat().st_dev == backup.data_dir().stat().st_dev
    except OSError:
        return None
    if not same:
        return None
    return (
        "This folder is on the same disk as MeshChat's data, so it would be lost together with it."
    )


def _switch_on() -> None:
    target = _usable_folder()
    marker = target / MARKER
    if not marker.is_file():
        marker.write_text(
            f"MeshChat keeps a second copy of its backups here ({int(time.time())})\n"
        )
    probe = target / ".meshchat-write-test"
    probe.write_text("ok")
    probe.unlink()
    _save_enabled(True)


def _status() -> dict:
    """What the page shows, and the backups found in the folder (also after switching off)."""
    found: list[dict] = []
    error = warning = None
    try:
        target = _usable_folder()
        warning = _warning(target)
        if (target / MARKER).is_file():
            found = backup.read_backups(target)
        elif enabled():
            marked_folder()
    except (CopyError, OSError) as e:
        error = str(e)
    return {"error": error, "warning": warning, "backups": found}


async def in_thread(fn, *args, timeout: float | None = None):
    """Run file work on the folder apart from the rest of the server, giving up after `timeout`."""
    future = asyncio.get_running_loop().run_in_executor(_threads, fn, *args)
    try:
        return await asyncio.wait_for(future, timeout)
    except TimeoutError:
        raise CopyError(f"The second copy folder {folder()} is not answering") from None


async def status() -> dict:
    try:
        found = await in_thread(_status, timeout=ANSWER_TIMEOUT)
    except CopyError as e:
        found = {"error": str(e), "warning": None, "backups": []}
    on = enabled()
    return {
        "enabled": on,
        "directory": settings.backup_copy_dir,
        # a folder that is simply not set up is only a problem once the copy is switched on
        "error": (found["error"] or last_error) if on else None,
        "unavailable": None if on else found["error"],
        "warning": found["warning"],
        "backups": found["backups"],
    }


async def switch(on: bool) -> None:
    """Switch the second copy on or off. Raises CopyError when the folder cannot be used."""
    global last_error
    try:
        if on:
            await in_thread(_switch_on, timeout=ANSWER_TIMEOUT)
        else:
            _save_enabled(False)
    except OSError as e:
        raise CopyError(f"The second copy cannot be switched {'on' if on else 'off'}: {e}") from e
    last_error = None
    if on:
        sync_soon()


def _digest(path: Path) -> str:
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _copy_one(source: Path, target: Path) -> None:
    partial = target.with_name(f".{target.name}.partial")
    shutil.rmtree(partial, ignore_errors=True)
    partial.mkdir(mode=0o700)
    try:
        for item in source.iterdir():
            if item.is_file():
                backup.copy_private(item, partial / item.name)
                if _digest(partial / item.name) != _digest(item):
                    raise CopyError(f"The copy of {source.name} does not match; will try again")
        partial.rename(target)
    finally:
        shutil.rmtree(partial, ignore_errors=True)


def _sync() -> int:
    """Copy what the folder lacks and tidy it by the same rule as the server. Returns copies made."""
    target = marked_folder()
    here = {b["name"]: b for b in backup.list_backups()}
    there = {b["name"]: b for b in backup.read_backups(target)}
    both = sorted({**here, **there}.values(), key=lambda b: b["name"], reverse=True)
    old = backup.expired(both)
    made = 0
    for name in sorted(set(here) - set(there) - old):
        if (target / name).exists():
            continue  # something else already has this name; never overwrite
        _copy_one(backup.backup_root() / name, target / name)
        made += 1
    for name in set(there) & old:
        shutil.rmtree(target / name, ignore_errors=True)
    return made


async def sync() -> int:
    """Bring the folder up to date now. Never raises; the reason is kept in `last_error`."""
    global last_error
    if not enabled() or _lock.locked():
        return 0
    async with _lock:
        try:
            made = await in_thread(_sync)
        except Exception as e:
            last_error = f"The second copy failed: {e}"
            logger.warning("%s", last_error)
            return 0
        last_error = None
    if made:
        logger.info("Copied %d backup(s) to the second folder", made)
    return made


def sync_soon() -> None:
    global _task
    if enabled() and (_task is None or _task.done()):
        _task = asyncio.create_task(sync())
