"""What the page saved about itself that the server needs to know."""

import json

from app.database import db


async def page_prefs() -> dict:
    """The page's own choices (hidden channels, which mentions were looked at)."""
    async with db.readonly() as conn:
        async with conn.execute("SELECT data FROM ui_prefs WHERE id = 1") as cursor:
            row = await cursor.fetchone()
    if not row:
        return {}
    try:
        data = json.loads(row["data"])
    except (ValueError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


async def hidden_channel_keys() -> set[str]:
    """Channels hidden in the page's sidebar (upper-case keys)."""
    try:
        return {str(k).upper() for k in (await page_prefs()).get("hidden-channels", [])}
    except TypeError:
        return set()
