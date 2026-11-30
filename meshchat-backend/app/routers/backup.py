from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.config import settings
from app.services import backup, restore, second_copy

router = APIRouter(prefix="/backup", tags=["backup"])


class RestoreRequest(BaseModel):
    name: str
    location: Literal["server", "copy"] = "server"
    confirm: bool = False


class SecondCopyRequest(BaseModel):
    enabled: bool


@router.get("")
async def get_backups() -> dict:
    """The backups on the server (and any found only in the second copy), newest first."""
    try:
        backups, error = backup.list_backups(), backup.last_error
    except backup.BackupError as e:
        backups, error = [], str(e)
    copy = await second_copy.status()
    elsewhere = copy.pop("backups")
    copied = {b["name"] for b in elsewhere}
    copy["count"] = len(copied)
    on_server = {b["name"] for b in backups}
    listed = [{**b, "location": "server", "copied": b["name"] in copied} for b in backups]
    listed += [
        {**b, "location": "copy", "copied": True} for b in elsewhere if b["name"] not in on_server
    ]
    listed.sort(key=lambda b: b["name"], reverse=True)
    return {
        "directory": str(backup.backup_root()),
        "keep_days": settings.backup_keep_days,
        "hour": settings.backup_hour,
        "last_error": error,
        "backups": listed,
        "second_copy": copy,
        "last_restore": restore.last_result(),
        "restoring": restore.in_progress(),
    }


@router.post("")
async def create_backup() -> dict:
    """Back up the database (and its secret key) now."""
    try:
        made = await backup.make_backup()
    except backup.BackupError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
    backup.second_copy_soon()
    return made


@router.post("/restore")
async def restore_backup(body: RestoreRequest) -> dict:
    """Replace the current data with a backup. The server restarts to do it."""
    if not body.confirm:
        raise HTTPException(status_code=400, detail="A restore has to be confirmed")
    try:
        return await restore.request(body.name, body.location)
    except restore.RestoreError as e:
        raise HTTPException(status_code=e.status, detail=str(e)) from e


@router.put("/second-copy")
async def set_second_copy(body: SecondCopyRequest) -> dict:
    """Switch the second copy of the backups on or off."""
    try:
        await second_copy.switch(body.enabled)
    except second_copy.CopyError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return {"enabled": body.enabled}
