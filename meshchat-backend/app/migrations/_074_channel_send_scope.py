import aiosqlite

_COLUMNS = {
    "send_scope": "TEXT",  # NULL = follow the channel setting; '' = no scope; '#name' = that region
    "send_scope_source": "TEXT",  # 'manual' (picked by the owner) or 'auto' (from a received message)
    "send_scope_from": "TEXT",  # for 'auto': the sender of the message it came from
    "send_scope_at": "INTEGER",  # when it was picked, or when that message was received
}


async def migrate(conn: aiosqlite.Connection) -> None:
    """The scope each channel sends with until it is changed or a newer received message sets it."""
    tables = await conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    if "channels" in {row[0] for row in await tables.fetchall()}:
        columns = await conn.execute("PRAGMA table_info(channels)")
        have = {row[1] for row in await columns.fetchall()}
        for name, kind in _COLUMNS.items():
            if name not in have:
                await conn.execute(f"ALTER TABLE channels ADD COLUMN {name} {kind}")
    await conn.commit()
