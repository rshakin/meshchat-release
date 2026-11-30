"""One saved record each for the personal settings and the radio connection."""

import json
import time

from app.database import db

TABLES = ("personal_settings", "radio_connection")


async def _read(conn, table: str) -> dict | None:
    async with conn.execute(f"SELECT data FROM {table} WHERE id = 1") as cursor:
        row = await cursor.fetchone()
    return json.loads(row["data"]) if row else None


class SavedRecordRepository:
    @staticmethod
    async def get(table: str) -> dict | None:
        assert table in TABLES
        async with db.readonly() as conn:
            return await _read(conn, table)

    @staticmethod
    async def merge(table: str, changes: dict, *, only_if_empty: bool = False) -> dict:
        """Change only the given fields, in one transaction, so two open pages cannot undo each
        other. With ``only_if_empty`` an existing record is left as it is."""
        assert table in TABLES
        async with db.tx() as conn:
            current = await _read(conn, table)
            if current is not None and only_if_empty:
                return current
            merged = {**(current or {}), **changes}
            async with conn.execute(
                f"""
                INSERT INTO {table} (id, data, updated_at) VALUES (1, ?, ?)
                ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
                """,
                (json.dumps(merged), int(time.time())),
            ):
                pass
        return merged
