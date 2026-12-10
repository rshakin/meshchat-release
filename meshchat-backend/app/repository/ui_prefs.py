"""What the page saved about itself that the server needs to know."""

import json

from app.database import db


async def hidden_channel_keys() -> set[str]:
    """Channels hidden in the page's sidebar (upper-case keys)."""
    async with db.readonly() as conn:
        async with conn.execute("SELECT data FROM ui_prefs WHERE id = 1") as cursor:
            row = await cursor.fetchone()
    if not row:
        return set()
    try:
        hidden = json.loads(row["data"]).get("hidden-channels", [])
        return {str(k).upper() for k in hidden}
    except (ValueError, TypeError, AttributeError):
        return set()
