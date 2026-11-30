import aiosqlite


async def migrate(conn: aiosqlite.Connection) -> None:
    """Create ui_prefs: one row holding the page's own preferences (hidden channels, folds, ...)."""
    cursor = await conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    tables = {row[0] for row in await cursor.fetchall()}
    if "ui_prefs" not in tables:
        await conn.execute(
            """
            CREATE TABLE ui_prefs (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                data TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
            """
        )
    await conn.commit()
