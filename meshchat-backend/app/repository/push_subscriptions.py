"""The phones that switched alerts on (table push_subscriptions)."""

import json
import time
import uuid
from typing import Any

from app.database import db

# dropped after this many failures in a row
MAX_CONSECUTIVE_FAILURES = 15


def _row_to_dict(row: Any) -> dict[str, Any]:
    try:
        prefs = json.loads(row["prefs"] or "{}")
    except (ValueError, TypeError):
        prefs = {}
    return {
        "id": row["id"],
        "endpoint": row["endpoint"],
        "p256dh": row["p256dh"],
        "auth": row["auth"],
        "prefs": prefs if isinstance(prefs, dict) else {},
        "last_success_at": row["last_success_at"],
        "failure_count": row["failure_count"] or 0,
    }


class PushSubscriptionRepository:
    @staticmethod
    async def save(endpoint: str, p256dh: str, auth: str, label: str, prefs: dict) -> None:
        """Add a phone, or update the one with the same address."""
        async with db.tx() as conn:
            async with conn.execute(
                """
                INSERT INTO push_subscriptions
                    (id, endpoint, p256dh, auth, label, created_at, failure_count, prefs)
                VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                ON CONFLICT(endpoint) DO UPDATE SET
                    p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label,
                    prefs = excluded.prefs, failure_count = 0
                """,
                (
                    str(uuid.uuid4()),
                    endpoint,
                    p256dh,
                    auth,
                    label,
                    int(time.time()),
                    json.dumps(prefs),
                ),
            ):
                pass

    @staticmethod
    async def get_by_endpoint(endpoint: str) -> dict[str, Any] | None:
        async with db.readonly() as conn:
            async with conn.execute(
                "SELECT * FROM push_subscriptions WHERE endpoint = ?", (endpoint,)
            ) as cursor:
                row = await cursor.fetchone()
        return _row_to_dict(row) if row else None

    @staticmethod
    async def get_all() -> list[dict[str, Any]]:
        async with db.readonly() as conn:
            async with conn.execute(
                "SELECT * FROM push_subscriptions ORDER BY created_at"
            ) as cursor:
                rows = await cursor.fetchall()
        return [_row_to_dict(row) for row in rows]

    @staticmethod
    async def count() -> int:
        async with db.readonly() as conn:
            async with conn.execute("SELECT COUNT(*) FROM push_subscriptions") as cursor:
                row = await cursor.fetchone()
        return row[0] if row else 0

    @staticmethod
    async def delete(subscription_id: str) -> None:
        async with db.tx() as conn:
            async with conn.execute(
                "DELETE FROM push_subscriptions WHERE id = ?", (subscription_id,)
            ):
                pass

    @staticmethod
    async def delete_by_endpoint(endpoint: str) -> bool:
        async with db.tx() as conn:
            async with conn.execute(
                "DELETE FROM push_subscriptions WHERE endpoint = ?", (endpoint,)
            ) as cursor:
                return cursor.rowcount > 0

    @staticmethod
    async def record_outcome(subscription_id: str, ok: bool) -> None:
        async with db.tx() as conn:
            if ok:
                async with conn.execute(
                    "UPDATE push_subscriptions SET last_success_at = ?, failure_count = 0 WHERE id = ?",
                    (int(time.time()), subscription_id),
                ):
                    pass
                return
            async with conn.execute(
                "UPDATE push_subscriptions SET failure_count = failure_count + 1 WHERE id = ?",
                (subscription_id,),
            ):
                pass
            async with conn.execute(
                "DELETE FROM push_subscriptions WHERE failure_count >= ?",
                (MAX_CONSECUTIVE_FAILURES,),
            ):
                pass
