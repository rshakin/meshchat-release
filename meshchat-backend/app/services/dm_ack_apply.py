"""Shared direct-message ACK application logic."""

from app.services import dm_ack_tracker
from app.services.messages import (
    BroadcastFn,
    increment_ack_and_broadcast,
    record_delivery_hops,
)


async def apply_dm_ack_code(
    ack_code: str, *, broadcast_fn: BroadcastFn, hops: int | None = None
) -> bool:
    """Apply a DM ACK code using the shared pending/buffered state machine.

    ``hops`` is the length of the route the contact sent back with this ACK, when it sent one.

    Returns True when the ACK matched a message, False when it was buffered.
    """
    dm_ack_tracker.cleanup_expired_acks()
    if hops is not None:
        dm_ack_tracker.note_reply_hops(ack_code, hops)

    message_id = dm_ack_tracker.pop_pending_ack(ack_code)
    if message_id is None:
        # The radio may report an ACK before its raw packet, with the route, is read here.
        applied_to = dm_ack_tracker.matched_message(ack_code)
        if applied_to is not None:
            if hops is not None:
                await record_delivery_hops(
                    message_id=applied_to, delivery_hops=hops, broadcast_fn=broadcast_fn
                )
            return True
        dm_ack_tracker.buffer_unmatched_ack(ack_code)
        return False

    dm_ack_tracker.clear_pending_acks_for_message(message_id)
    dm_ack_tracker.note_matched(ack_code, message_id)
    await increment_ack_and_broadcast(
        message_id=message_id,
        broadcast_fn=broadcast_fn,
        delivery_hops=dm_ack_tracker.hops_for(ack_code),
    )
    return True
