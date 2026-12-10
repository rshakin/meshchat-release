"""Sends phone alerts for new incoming messages. Nothing is sent until a phone has switched them on."""

import asyncio
import json
import logging
import time
from collections import defaultdict, deque

from app.push import badge, rules
from app.push.send import Delivery, send_push
from app.push.vapid import ensure_vapid_keys
from app.repository.channels import ChannelRepository
from app.repository.contacts import ContactRepository
from app.repository.push_subscriptions import PushSubscriptionRepository
from app.repository.settings import AppSettingsRepository
from app.repository.ui_prefs import hidden_channel_keys
from app.services import personal
from app.signin import signin

logger = logging.getLogger(__name__)

MAX_PER_MINUTE = 20  # per phone: a burst of stored messages does not become a burst of alerts


def still_allowed(subs: list[dict]) -> list[dict]:
    """With sign-in on, only phones that are still signed in: signing one out stops its alerts too.
    A sign-in file that cannot be read raises, so nothing is sent."""
    if not subs or not signin.enabled():
        return subs
    devices = signin.signed_in_devices()
    return [s for s in subs if s["prefs"].get("device") in devices]


class PushManager:
    def __init__(self) -> None:
        self._sent: dict[str, deque[float]] = defaultdict(deque)
        self._tasks: set[asyncio.Task] = set()

    def schedule(self, data: dict) -> None:
        """Called for every new message; never holds up the caller."""
        if data.get("outgoing"):
            return
        task = asyncio.create_task(self.dispatch_message(dict(data)))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _allow(self, sub_id: str) -> bool:
        times, now = self._sent[sub_id], time.monotonic()
        while times and now - times[0] > 60:
            times.popleft()
        if len(times) >= MAX_PER_MINUTE:
            return False
        times.append(now)
        return True

    async def dispatch_message(self, data: dict) -> None:
        try:
            await self._dispatch(data)
        except Exception as e:
            # fail closed: if the mute or block lists cannot be read, nothing is sent
            logger.warning("Phone alert skipped: %s", type(e).__name__)

    async def _dispatch(self, data: dict) -> None:
        if data.get("outgoing") or data.get("txt_type") == rules.TXT_TYPE_COMMAND:
            return
        subs = still_allowed(await PushSubscriptionRepository.get_all())
        if not subs:
            return
        key = data.get("conversation_key") or ""
        channel_name = contact_name = None
        hidden = False
        if data.get("type") == "CHAN":
            channel = await ChannelRepository.get_by_key(key)
            if channel is None or channel.muted:
                return
            channel_name = channel.name
            hidden = key.upper() in await hidden_channel_keys()
        elif data.get("type") == "PRIV":
            contact = await ContactRepository.get_by_key(key)
            contact_name = contact.name if contact else None
        else:
            return
        app_settings = await AppSettingsRepository.get()
        if rules.is_blocked(
            data, app_settings.blocked_keys, app_settings.blocked_names, contact_name
        ):
            return

        mine = await personal.get()
        wanted = []
        for sub in subs:
            kind = rules.kind_for(
                data, sub["prefs"], hidden, mine.mention_terms, mine.mention_ignore
            )
            if kind and self._allow(sub["id"]):
                wanted.append((sub, rules.alert(data, kind, channel_name, contact_name)))
        if wanted:
            number = await badge.with_badge({}, app_settings)
            await asyncio.gather(
                *(self.deliver(sub, {**payload, **number}) for sub, payload in wanted)
            )

    async def deliver(self, sub: dict, payload: dict) -> Delivery:
        private, _ = await ensure_vapid_keys()
        result = await send_push(sub, json.dumps(payload), private)
        if result.gone:
            logger.info("Phone alert address %s no longer exists; removed", sub["id"])
            await PushSubscriptionRepository.delete(sub["id"])
        else:
            if not result.ok:
                logger.warning(
                    "Phone alert to %s failed: HTTP %d %s", sub["id"], result.status, result.reason
                )
            await PushSubscriptionRepository.record_outcome(sub["id"], result.ok)
        return result


push_manager = PushManager()
