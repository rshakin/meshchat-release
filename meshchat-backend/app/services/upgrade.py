"""A backup before every upgrade, taken before the new version touches the database.

An upgrade is a database with migrations still to run, or back end code that differs from what ran
last time. Database changes are one-way, so they do not run without a backup.
"""

import hashlib
import json
import logging
import sqlite3
from contextlib import closing
from pathlib import Path

from app.config import settings
from app.migrations import pending_migrations
from app.services import backup
from app.version_info import get_app_build_info

logger = logging.getLogger(__name__)

LAST_RUN = "last-run.json"
CODE = Path(__file__).resolve().parents[1]


class UpgradeBlocked(RuntimeError):
    pass


def current_build() -> str:
    """The version and a fingerprint of the code, so a rebuild without a new number counts too."""
    digest = hashlib.sha256()
    for path in sorted(CODE.rglob("*.py")):
        digest.update(path.relative_to(CODE).as_posix().encode())
        digest.update(path.read_bytes())
    return f"{get_app_build_info().version} {digest.hexdigest()[:16]}"


def _last_build() -> str | None:
    try:
        return json.loads((backup.data_dir() / LAST_RUN).read_text()).get("build")
    except (OSError, ValueError, AttributeError):
        return None


def remember_build() -> None:
    try:
        (backup.data_dir() / LAST_RUN).write_text(json.dumps({"build": current_build()}))
    except OSError as e:
        logger.warning("Could not note which version ran: %s", e)


def _waiting_migrations(path: Path) -> list[int] | None:
    """Migrations this database still needs; None when it holds no MeshChat data yet."""
    with closing(sqlite3.connect(path, timeout=30)) as db:
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "contacts" not in tables:
            return None
        version = db.execute("PRAGMA user_version").fetchone()[0]
        recorded = set()
        if "schema_migrations" in tables:
            recorded = {r[0] for r in db.execute("SELECT num FROM schema_migrations")}
    return pending_migrations(version, recorded)


async def back_up_before_upgrade() -> bool:
    """Call before the database is opened. True when this version may be noted as having run.

    Raises UpgradeBlocked when database changes are waiting and no backup can be made.
    """
    path = Path(settings.database_path).resolve()
    if not path.is_file() or path.stat().st_size == 0:
        return True
    try:
        waiting = _waiting_migrations(path)
    except sqlite3.Error as e:
        raise UpgradeBlocked(f"The database cannot be read: {e}") from e
    if waiting is None or (not waiting and _last_build() == current_build()):
        return True
    try:
        made = await backup.make_backup("before-upgrade")
    except backup.BackupError as e:
        if waiting and not settings.upgrade_without_backup:
            raise UpgradeBlocked(
                f"Not starting: this version changes the database and no backup could be made. {e}. "
                "Fix the backup folder and start again (MESHCORE_UPGRADE_WITHOUT_BACKUP=true "
                "starts without one)."
            ) from e
        logger.warning("Upgrading without a backup: %s", e)
        return False
    logger.info("Backed up before the upgrade: %s", made["name"])
    return True
