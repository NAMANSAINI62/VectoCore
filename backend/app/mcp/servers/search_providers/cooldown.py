"""In-process provider exhaustion / cooldown tracker for the web search fallback chain."""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import os
import time

from app.mcp.servers.base import DEFAULT_COOLDOWN_SEC, redact_secrets

logger = logging.getLogger("app.mcp.servers.web_search_server")

# Provider exhaustion state: provider_name -> UTC epoch seconds until retry
_EXHAUSTED_UNTIL: dict[str, float] = {}


def cooldown_seconds() -> int:
    try:
        return max(60, int(os.environ.get("SEARCH_EXHAUSTED_COOLDOWN_S", str(DEFAULT_COOLDOWN_SEC))))
    except ValueError:
        return DEFAULT_COOLDOWN_SEC


def mark_provider_exhausted(provider: str, *, retry_after_sec: float | None = None, reason: str = "") -> float:
    """Mark provider exhausted until reset/Retry-After or +SEARCH_EXHAUSTED_COOLDOWN_S (+1h default)."""
    delay = float(retry_after_sec) if (retry_after_sec is not None and retry_after_sec > 0) else float(cooldown_seconds())
    until_ts = time.time() + delay
    _EXHAUSTED_UNTIL[provider.lower()] = until_ts
    until_str = datetime.fromtimestamp(until_ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    logger.warning(
        "search_provider_exhausted provider=%s exhausted_until=%s reason=%s",
        provider.lower(),
        until_str,
        redact_secrets(reason)[:160],
    )
    return until_ts


def is_provider_exhausted(provider: str, *, now: float | None = None) -> bool:
    ts = _EXHAUSTED_UNTIL.get(provider.lower())
    if ts is None:
        return False
    cur = time.time() if now is None else now
    if cur >= ts:
        _EXHAUSTED_UNTIL.pop(provider.lower(), None)
        return False
    return True


def clear_exhausted_providers() -> None:
    """Reset exhausted provider cooldowns (used by tests)."""
    _EXHAUSTED_UNTIL.clear()
