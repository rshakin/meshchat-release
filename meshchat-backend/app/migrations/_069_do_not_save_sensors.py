import json

import aiosqlite

SENSOR = 4


async def migrate(conn: aiosqlite.Connection) -> None:
    """Heard sensors are not saved as new contacts (people, rooms and repeaters are)."""
    cursor = await conn.execute("PRAGMA table_info(app_settings)")
    if "discovery_blocked_types" in {row[1] for row in await cursor.fetchall()}:
        cursor = await conn.execute("SELECT discovery_blocked_types FROM app_settings WHERE id = 1")
        row = await cursor.fetchone()
        if row is not None:
            try:
                blocked = set(json.loads(row[0] or "[]"))
            except (TypeError, ValueError):
                blocked = set()
            await conn.execute(
                "UPDATE app_settings SET discovery_blocked_types = ? WHERE id = 1",
                (json.dumps(sorted(blocked | {SENSOR})),),
            )
    await conn.commit()
