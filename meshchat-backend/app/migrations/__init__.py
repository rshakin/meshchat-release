"""
Database migrations, recorded one by one.

Migrations run automatically on startup. Every applied number is recorded in the
``schema_migrations`` table, and any migration whose number is not recorded runs,
even when a higher one ran earlier (a branch merged late must not be skipped).
``PRAGMA user_version`` stays at the highest applied number.

Each migration lives in its own file: ``_NNN_description.py``, exposing an
``async def migrate(conn)`` entry point.  The runner auto-discovers files by
numeric prefix and executes them in order.

Databases from before the table have only ``user_version``: everything up to it
counts as applied, because those back ends ran migrations strictly in order.
New databases have user_version=0, so all migrations run.
"""

import importlib
import logging
import pkgutil
import re
import time

import aiosqlite

logger = logging.getLogger(__name__)


async def get_version(conn: aiosqlite.Connection) -> int:
    """Get current schema version from SQLite user_version pragma."""
    cursor = await conn.execute("PRAGMA user_version")
    row = await cursor.fetchone()
    return row[0] if row else 0


async def set_version(conn: aiosqlite.Connection, version: int) -> None:
    """Set schema version using SQLite user_version pragma."""
    await conn.execute(f"PRAGMA user_version = {version}")


def known_migrations() -> dict[int, str]:
    """The migrations this back end has, as number -> module name."""
    found: dict[int, str] = {}
    for module_info in pkgutil.iter_modules(__path__):
        match = re.match(r"_(\d+)_", module_info.name)
        if not match:
            continue
        num = int(match.group(1))
        if num in found:
            raise RuntimeError(
                f"Two database migrations are numbered {num}: {found[num]} and {module_info.name}"
            )
        found[num] = module_info.name
    return found


def applied_before_records(user_version: int, recorded: set[int]) -> set[int]:
    """Numbers that ran without being recorded: before the table, or by an older back end."""
    highest = max(recorded, default=0)
    return {n for n in known_migrations() if highest < n <= user_version}


def pending_migrations(user_version: int, recorded: set[int]) -> list[int]:
    """The migrations that would run on a database in this state, in order."""
    done = recorded | applied_before_records(user_version, recorded)
    return sorted(set(known_migrations()) - done)


async def _record(conn: aiosqlite.Connection, num: int, name: str) -> None:
    await conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (num, name, applied_at) VALUES (?, ?, ?)",
        (num, name, int(time.time())),
    )


async def run_migrations(conn: aiosqlite.Connection) -> int:
    """
    Run all pending migrations.

    Returns the number of migrations applied.
    """
    await conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations "
        "(num INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)"
    )
    version = await get_version(conn)
    async with conn.execute("SELECT num FROM schema_migrations") as cursor:
        recorded = {row[0] for row in await cursor.fetchall()}
    known = known_migrations()
    pending = pending_migrations(version, recorded)
    for num in sorted(applied_before_records(version, recorded)):
        await _record(conn, num, known[num])
    await conn.commit()

    for num in pending:
        logger.info("Applying migration %d: %s", num, known[num])
        mod = importlib.import_module(f"{__name__}.{known[num]}")
        await mod.migrate(conn)
        await _record(conn, num, known[num])
        version = max(version, num)
        await set_version(conn, version)
        await conn.commit()

    if pending:
        logger.info("Applied %d migration(s), schema now at version %d", len(pending), version)
    else:
        logger.debug("Schema up to date at version %d", version)

    return len(pending)
