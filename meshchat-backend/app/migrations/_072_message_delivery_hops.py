import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """How many hops a direct message you sent took to reach the contact, once it confirmed it."""
    tables = await conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    if "messages" in {row[0] for row in await tables.fetchall()}:
        columns = await conn.execute("PRAGMA table_info(messages)")
        if "delivery_hops" not in {row[1] for row in await columns.fetchall()}:
            await conn.execute("ALTER TABLE messages ADD COLUMN delivery_hops INTEGER")
    await conn.commit()
