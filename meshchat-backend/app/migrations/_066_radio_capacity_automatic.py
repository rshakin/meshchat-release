import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """max_radio_contacts 0 means "use the radio's own limit"; move the old default (200) to it."""
    cursor = await conn.execute("PRAGMA table_info(app_settings)")
    if "max_radio_contacts" in {row[1] for row in await cursor.fetchall()}:
        await conn.execute(
            "UPDATE app_settings SET max_radio_contacts = 0 WHERE max_radio_contacts = 200"
        )
    await conn.commit()
