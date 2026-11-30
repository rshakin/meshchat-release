from fastapi import APIRouter

from app.repository import ContactRepository
from app.routers.health import build_health_data
from app.routers.read_state import get_unreads
from app.services.radio_runtime import radio_runtime as radio_manager

router = APIRouter(tags=["status"])


@router.get("/status")
async def get_status() -> dict:
    """One flat, small summary for a dashboard tile: every value is a plain string or number."""
    health = await build_health_data(radio_manager.is_connected, radio_manager.connection_info)
    stats = health.get("radio_stats") or {}
    unreads = await get_unreads()
    contacts = await ContactRepository.get_all(limit=100000)
    mc = radio_manager.meshcore
    name = (mc.self_info or {}).get("name") if mc and mc.self_info else None
    battery_mv = stats.get("battery_mv")
    uptime = stats.get("uptime_secs")
    last = max(unreads.last_message_times.values(), default=0)
    return {
        "status": health["status"],
        "radio": health["radio_state"],
        "radio_name": name or "",
        "battery_v": round(battery_mv / 1000, 2) if battery_mv else None,
        "uptime_hours": round(uptime / 3600, 1) if uptime else None,
        "noise_floor": stats.get("noise_floor"),
        "contacts": len(contacts),
        "repeaters": sum(1 for c in contacts if c.type == 2),
        "unread": sum(unreads.counts.values()),
        "mentions": sum(1 for v in unreads.mentions.values() if v),
        "last_message_at": last or None,
        "version": (health.get("app_info") or {}).get("version"),
    }
