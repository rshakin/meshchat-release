import logging

import aiosqlite

logger = logging.getLogger(__name__)


async def migrate(conn: aiosqlite.Connection) -> None:
    """Create repeater_credentials: the saved admin/guest password per repeater or room."""
    tables_cursor = await conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    tables = {row[0] for row in await tables_cursor.fetchall()}

    if "repeater_credentials" not in tables:
        await conn.execute(
            """
            CREATE TABLE repeater_credentials (
                public_key TEXT PRIMARY KEY,
                role TEXT NOT NULL CHECK (role IN ('admin', 'guest')),
                password TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (public_key) REFERENCES contacts(public_key) ON DELETE CASCADE
            )
            """
        )

    await conn.commit()
