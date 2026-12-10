import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """Each phone with alerts on keeps what it wants to be alerted about."""
    cursor = await conn.execute("PRAGMA table_info(push_subscriptions)")
    columns = {row[1] for row in await cursor.fetchall()}
    if columns and "prefs" not in columns:
        await conn.execute(
            "ALTER TABLE push_subscriptions ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}'"
        )
    await conn.commit()
