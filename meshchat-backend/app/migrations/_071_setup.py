import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """Setup from the page: the personal settings and the radio connection, one row each.

    Number 70 is reserved for phone notifications; the runner applies it whenever it arrives.
    """
    for table in ("personal_settings", "radio_connection"):
        await conn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS {table} (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                data TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """
        )
    await conn.commit()
