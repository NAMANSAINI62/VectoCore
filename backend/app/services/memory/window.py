"""Sliding-window token trimmer and PostgreSQL clean-history loader for Short-Term Memory."""

from __future__ import annotations

import uuid

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.settings import get_settings
from app.models.chat import ChatMessage
from app.services.memory.schemas import SlidingWindowResult
from app.services.token_service import count_tokens


def truncate_to_token_budget(text: str, max_tokens: int) -> str:
    """Deterministically middle-truncate text to fit within `max_tokens`."""
    cleaned = (text or "").strip()
    if not cleaned or max_tokens <= 0:
        return ""
    current = count_tokens(cleaned)
    if current <= max_tokens:
        return cleaned

    marker = "\n... [truncated for memory budget] ...\n"
    marker_tokens = count_tokens(marker)
    usable = max(20, max_tokens - marker_tokens)
    words = cleaned.split()
    if len(words) <= 8:
        char_limit = max(40, max_tokens * 3)
        return cleaned[:char_limit].rstrip() + "..."

    ratio = usable / max(current, 1)
    keep_words = max(8, int(len(words) * ratio * 0.92))
    head_n = max(4, int(keep_words * 0.65))
    tail_n = max(2, keep_words - head_n)
    candidate = " ".join(words[:head_n]) + marker + " ".join(words[-tail_n:])
    while count_tokens(candidate) > max_tokens and (head_n > 4 or tail_n > 2):
        head_n = max(4, int(head_n * 0.85))
        tail_n = max(2, int(tail_n * 0.85))
        candidate = " ".join(words[:head_n]) + marker + " ".join(words[-tail_n:])
    return candidate


def _filter_clean_completed_messages(
    rows: list[ChatMessage],
    *,
    exclude_message_id: uuid.UUID | None = None,
) -> list[ChatMessage]:
    """Return chronological completed messages, excluding blocked replies and the user prompts that triggered them."""
    filtered: list[ChatMessage] = []
    for row in rows:
        if exclude_message_id is not None and row.id == exclude_message_id:
            continue
        if row.status == "blocked":
            if row.role == "assistant" and filtered and filtered[-1].role == "user":
                filtered.pop()
            continue
        if row.status != "completed":
            continue
        if row.role not in ("user", "assistant"):
            continue
        if not (row.content or "").strip():
            continue
        filtered.append(row)
    return filtered


async def load_sliding_window(
    db: AsyncSession,
    user_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    exclude_message_id: uuid.UUID | None = None,
) -> SlidingWindowResult:
    """Load recent completed turns from PostgreSQL `chat_messages` under strict Option B token ceilings."""
    settings = get_settings()
    result = await db.scalars(
        select(ChatMessage)
        .where(
            ChatMessage.conversation_id == conversation_id,
            ChatMessage.owner_id == user_id,
        )
        .order_by(ChatMessage.created_at.asc(), ChatMessage.id.asc())
    )
    clean_rows = _filter_clean_completed_messages(list(result.all()), exclude_message_id=exclude_message_id)
    total_completed = len(clean_rows)
    if not clean_rows:
        return SlidingWindowResult(messages=[], total_completed_count=0, window_tokens=0, dropped_for_budget=0)

    max_msgs = max(2, int(getattr(settings, "STM_WINDOW_MESSAGES", 24)))
    window_budget = max(500, int(getattr(settings, "STM_WINDOW_MAX_TOKENS", 26000)))
    latest_assistant_cap = max(200, int(getattr(settings, "STM_MAX_TOKENS_PER_LATEST_TURN", 6000)))
    older_assistant_cap = max(200, int(getattr(settings, "STM_MAX_TOKENS_PER_OLDER_ASSISTANT_MSG", 2500)))
    user_cap = max(150, int(getattr(settings, "STM_MAX_TOKENS_PER_USER_MSG", 1200)))

    recent_rows = clean_rows[-max_msgs:]
    latest_assistant_idx = next(
        (idx for idx in range(len(recent_rows) - 1, -1, -1) if recent_rows[idx].role == "assistant"),
        -1,
    )

    selected_rev: list[BaseMessage] = []
    used_tokens = 0
    dropped = 0
    for idx in range(len(recent_rows) - 1, -1, -1):
        row = recent_rows[idx]
        if row.role == "user":
            per_cap = user_cap
        elif idx == latest_assistant_idx:
            per_cap = latest_assistant_cap
        else:
            per_cap = older_assistant_cap

        remaining = window_budget - used_tokens
        if remaining < 60:
            dropped += 1
            continue

        content = truncate_to_token_budget(row.content, min(per_cap, remaining))
        tok = count_tokens(content)
        if not content or tok == 0:
            continue
        if used_tokens + tok > window_budget:
            dropped += 1
            continue

        msg: BaseMessage = HumanMessage(content=content) if row.role == "user" else AIMessage(content=content)
        selected_rev.append(msg)
        used_tokens += tok

    selected_rev.reverse()
    return SlidingWindowResult(
        messages=selected_rev,
        total_completed_count=total_completed,
        window_tokens=used_tokens,
        dropped_for_budget=dropped,
    )
