import json
import time

from fastapi import APIRouter, HTTPException, Request

from app.database import db

router = APIRouter(prefix="/prefs", tags=["prefs"])

MAX_BYTES = 256 * 1024


@router.get("")
async def get_prefs() -> dict:
    """The page's saved preferences; an empty object until the page has saved any."""
    async with db.conn.execute("SELECT data FROM ui_prefs WHERE id = 1") as cursor:
        row = await cursor.fetchone()
    return json.loads(row["data"]) if row else {}


@router.put("")
async def put_prefs(request: Request) -> dict:
    """Replace the saved preferences with the JSON object sent."""
    body = await request.body()
    if len(body) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Preferences are too large")
    try:
        data = json.loads(body)
    except ValueError:
        raise HTTPException(status_code=400, detail="Body must be JSON") from None
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Body must be a JSON object")
    async with db.tx() as conn:
        async with conn.execute(
            """
            INSERT INTO ui_prefs (id, data, updated_at) VALUES (1, ?, ?)
            ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
            """,
            (json.dumps(data), int(time.time())),
        ):
            pass
    return {"status": "ok"}
