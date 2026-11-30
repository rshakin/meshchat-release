import time

import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """Remember deleted contacts, date every contact row, and add the cleanup switch."""
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS deleted_contacts (
            public_key TEXT PRIMARY KEY,
            name TEXT,
            type INTEGER DEFAULT 0,
            deleted_at INTEGER NOT NULL
        )
        """
    )
    cursor = await conn.execute("PRAGMA table_info(contacts)")
    columns = {row[1] for row in await cursor.fetchall()}
    if columns and "added_at" not in columns:
        await conn.execute("ALTER TABLE contacts ADD COLUMN added_at INTEGER")
        # existing rows start counting now unless we know when they were first heard
        first_seen = "first_seen" if "first_seen" in columns else "NULL"
        await conn.execute(
            f"UPDATE contacts SET added_at = COALESCE({first_seen}, ?)", (int(time.time()),)
        )
    cursor = await conn.execute("PRAGMA table_info(app_settings)")
    columns = {row[1] for row in await cursor.fetchall()}
    if columns and "contact_cleanup_auto" not in columns:
        await conn.execute(
            "ALTER TABLE app_settings ADD COLUMN contact_cleanup_auto INTEGER DEFAULT 0"
        )
    await conn.commit()
