import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """contacts.favorite_set_at: when the user chose the favorite state, so the radio cannot undo it."""
    cursor = await conn.execute("PRAGMA table_info(contacts)")
    columns = {row[1] for row in await cursor.fetchall()}
    if columns and "favorite_set_at" not in columns:
        await conn.execute("ALTER TABLE contacts ADD COLUMN favorite_set_at INTEGER")
    await conn.commit()
