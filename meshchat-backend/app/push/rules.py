"""Which messages alert which phone, and what the alert says. No input or output here."""

import re

DEFAULT_KINDS = {"direct": True, "mentions": True, "channels": False}
TXT_TYPE_COMMAND = 1  # a repeater's answer to a console command


def clean_kinds(kinds: dict | None) -> dict:
    return {k: bool((kinds or {}).get(k, v)) for k, v in DEFAULT_KINDS.items()}


def is_blocked(
    data: dict, blocked_keys: list[str], blocked_names: list[str], contact_name: str | None
) -> bool:
    """The same senders the message lists hide: by public key, or by name."""
    keys = {k.lower() for k in blocked_keys}
    sender = data.get("conversation_key") if data.get("type") == "PRIV" else data.get("sender_key")
    if sender and sender.lower() in keys:
        return True
    names = set(blocked_names)
    return data.get("sender_name") in names or (contact_name is not None and contact_name in names)


def body_text(data: dict) -> str:
    """The message without the "Name: " that channel messages carry in front."""
    text = data.get("text") or ""
    name = data.get("sender_name")
    if name and text.startswith(f"{name}: "):
        return text[len(name) + 2 :]
    return text


def is_mention(data: dict, terms: list[str], ignore: list[str]) -> bool:
    """The page's rule: any term in the text, after taking out phrases that are not about you."""
    text = body_text(data)
    for phrase in ignore:
        if phrase:
            text = re.sub(re.escape(phrase), " ", text, flags=re.IGNORECASE)
    low = text.lower()
    return any(term and term.lower() in low for term in terms)


def kind_for(
    data: dict, prefs: dict, hidden: bool, terms: list[str], ignore: list[str]
) -> str | None:
    """'direct', 'mention' or 'channel' when this phone wants an alert for the message."""
    kinds = clean_kinds(prefs.get("kinds"))
    if data.get("type") == "PRIV" and kinds["direct"]:
        return "direct"
    if kinds["mentions"] and is_mention(data, terms, ignore):
        return "mention"
    if data.get("type") == "CHAN" and kinds["channels"] and not hidden:
        return "channel"
    return None


def alert(data: dict, kind: str, channel_name: str | None, contact_name: str | None) -> dict:
    key = data.get("conversation_key") or ""
    direct = data.get("type") == "PRIV"
    sender = data.get("sender_name") or contact_name or (key[:8] if direct else "Someone")
    where = channel_name or data.get("channel_name") or "a channel"
    if direct:
        title = sender
    elif kind == "mention":
        title = f"{sender} mentioned you in {where}"
    else:
        title = f"{sender} in {where}"
    text = body_text(data)
    return {
        "title": title[:120],
        "body": text if len(text) <= 240 else f"{text[:239]}…",
        "hash": f"#/{'dm' if direct else 'channel'}/{key}",
        "tag": f"meshchat-{data.get('id')}",
    }
