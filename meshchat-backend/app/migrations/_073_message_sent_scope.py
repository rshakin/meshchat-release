import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """The region scope each channel message you sent went out with ('' = no scope)."""
    tables = await conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    if "messages" in {row[0] for row in await tables.fetchall()}:
        columns = await conn.execute("PRAGMA table_info(messages)")
        if "sent_scope" not in {row[1] for row in await columns.fetchall()}:
            await conn.execute("ALTER TABLE messages ADD COLUMN sent_scope TEXT")
    await conn.commit()
