import time

from app import secret_box
from app.database import db


class RepeaterCredentialsRepository:
    """Saved repeater/room logins. The password is only ever read by the login path, never returned by the API."""

    @staticmethod
    async def get(public_key: str) -> tuple[str, str] | None:
        """Return (role, password) for a contact, or None when nothing is saved."""
        async with db.conn.execute(
            "SELECT role, password FROM repeater_credentials WHERE public_key = ?",
            (public_key.lower(),),
        ) as cursor:
            row = await cursor.fetchone()
        return (row["role"], secret_box.decrypt(row["password"])) if row else None

    @staticmethod
    async def get_role(public_key: str) -> str | None:
        async with db.conn.execute(
            "SELECT role FROM repeater_credentials WHERE public_key = ?",
            (public_key.lower(),),
        ) as cursor:
            row = await cursor.fetchone()
        return row["role"] if row else None

    @staticmethod
    async def upsert(public_key: str, role: str, password: str) -> None:
        async with db.tx() as conn:
            async with conn.execute(
                """
                INSERT INTO repeater_credentials (public_key, role, password, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(public_key) DO UPDATE SET
                    role = excluded.role,
                    password = excluded.password,
                    updated_at = excluded.updated_at
                """,
                (public_key.lower(), role, secret_box.encrypt(password), int(time.time())),
            ):
                pass

    @staticmethod
    async def delete(public_key: str) -> None:
        async with db.tx() as conn:
            async with conn.execute(
                "DELETE FROM repeater_credentials WHERE public_key = ?",
                (public_key.lower(),),
            ):
                pass

    @staticmethod
    async def list_roles() -> dict[str, str]:
        """Return {public_key: role} for every saved login (no passwords)."""
        async with db.conn.execute(
            "SELECT public_key, role FROM repeater_credentials ORDER BY public_key"
        ) as cursor:
            rows = await cursor.fetchall()
        return {row["public_key"]: row["role"] for row in rows}

    @staticmethod
    async def encrypt_plaintext() -> int:
        """Encrypt any password still stored as plain text (saved before encryption existed). Returns how many."""
        async with db.conn.execute(
            "SELECT public_key, password FROM repeater_credentials WHERE password != ''"
        ) as cursor:
            rows = [
                r for r in await cursor.fetchall() if not secret_box.is_encrypted(r["password"])
            ]
        if rows:
            async with db.tx() as conn:
                for r in rows:
                    async with conn.execute(
                        "UPDATE repeater_credentials SET password = ? WHERE public_key = ?",
                        (secret_box.encrypt(r["password"]), r["public_key"]),
                    ):
                        pass
        return len(rows)
