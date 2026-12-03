"""Background rolling summary generation, secret/PII scrubbing, and eligibility checks."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import uuid

from sqlalchemy import select

from app.chatbot.prompts import STM_SUMMARY_PROMPT_TEMPLATE
from app.config.settings import get_settings
from app.database.session import async_session_factory
from app.llm.registry import (
    get_chat_model,
    get_memory_helper_candidates,
    get_quota_router,
    provider_supports_memory,
)
from app.models.chat import ChatMessage
from app.services.memory.redis_store import (
    _acquire_summary_lock,
    get_cached_summary,
    save_cached_summary,
)
from app.services.memory.schemas import (
    MemorySummaryPayload,
    _MemorySummaryOutputSchema,
    _invoke_structured_or_json,
)
from app.services.memory.window import _filter_clean_completed_messages, truncate_to_token_budget
from app.services.token_service import count_tokens

logger = logging.getLogger(__name__)


async def scrub_summary_text(text: str) -> str:
    """Scrub secrets, canaries, and structured PII before persisting STM summaries to Redis."""
    if not text or not text.strip():
        return text
    cleaned = text
    try:
        from app.guardrails.service import get_guardrails_service

        svc = get_guardrails_service()
        sec = getattr(svc, "secret_scanner_detector", None)
        if sec is not None:
            cleaned = sec.redact_secrets(cleaned)
        priv = getattr(svc, "privacy_detector", None)
        if priv is not None and getattr(priv, "available", False):
            res = await priv.check(cleaned, layer="output", require_available=False)
            if res.redacted_text:
                cleaned = res.redacted_text
    except Exception as exc:
        logger.warning("STM summary scrubbing fallback triggered: %s", type(exc).__name__)
    return cleaned


async def refresh_rolling_summary_background(
    conversation_id: uuid.UUID,
    user_id: uuid.UUID,
    *,
    active_model: str | None = None,
) -> bool:
    """Asynchronously refresh Pragmatic Hybrid structured_state + rolling_summary in Redis."""
    settings = get_settings()
    if not getattr(settings, "STM_ENABLED", True):
        return False

    if not await _acquire_summary_lock(conversation_id):
        return False

    try:
        async with async_session_factory() as db:
            result = await db.scalars(
                select(ChatMessage)
                .where(
                    ChatMessage.conversation_id == conversation_id,
                    ChatMessage.owner_id == user_id,
                )
                .order_by(ChatMessage.created_at.asc(), ChatMessage.id.asc())
            )
            clean_rows = _filter_clean_completed_messages(list(result.all()))

        trigger_msgs = max(4, int(getattr(settings, "STM_SUMMARY_TRIGGER_MESSAGES", 26)))
        window_msgs = max(2, int(getattr(settings, "STM_WINDOW_MESSAGES", 24)))
        update_step = max(2, int(getattr(settings, "STM_SUMMARY_UPDATE_STEP", 4)))
        max_summary_tokens = max(500, int(getattr(settings, "STM_SUMMARY_MAX_TOKENS", 6000)))

        if len(clean_rows) < trigger_msgs:
            return False

        older_rows = clean_rows[:-window_msgs] if len(clean_rows) > window_msgs else []
        if not older_rows:
            return False

        existing = await get_cached_summary(conversation_id)
        already_count = existing.summarized_message_count if existing else 0
        if len(older_rows) - already_count < update_step and existing is not None:
            return False

        delta_rows = older_rows[already_count:]
        if not delta_rows:
            return False

        delta_lines = [
            f"{'User' if r.role == 'user' else 'Assistant'}: {truncate_to_token_budget(r.content, 600)}"
            for r in delta_rows
        ]
        delta_text = truncate_to_token_budget("\n".join(delta_lines), 6000)
        prev_json = json.dumps(
            {
                "structured_state": existing.structured_state if existing else {},
                "rolling_summary": existing.rolling_summary if existing else "",
            },
            ensure_ascii=False,
        )

        prompt = STM_SUMMARY_PROMPT_TEMPLATE.format(
            prev_memory=truncate_to_token_budget(prev_json, 2500),
            delta_text=delta_text,
        )

        candidates = get_memory_helper_candidates(
            exclude_model=active_model,
            estimated_tokens=count_tokens(prompt) + 1200,
        )
        if not candidates:
            return False

        router = get_quota_router()
        in_est = count_tokens(prompt)
        for prov, mod in candidates[:3]:
            try:
                llm = get_chat_model(prov, mod, streaming=False)
                router.record_request(prov, mod)
                parsed, out_tok = await _invoke_structured_or_json(llm, prompt, _MemorySummaryOutputSchema, 15.0)
                router.record_tokens(prov, mod, in_est + out_tok)

                if not parsed:
                    continue
                raw_state = parsed.get("structured_state")
                structured_state = raw_state if isinstance(raw_state, dict) else (existing.structured_state if existing else {})
                rolling = str(parsed.get("rolling_summary") or "").strip()

                scrubbed_rolling = await scrub_summary_text(truncate_to_token_budget(rolling, max_summary_tokens - 1000))
                scrubbed_state_str = await scrub_summary_text(json.dumps(structured_state, ensure_ascii=False))
                try:
                    scrubbed_state = json.loads(scrubbed_state_str)
                    if not isinstance(scrubbed_state, dict):
                        scrubbed_state = {}
                except Exception:
                    scrubbed_state = {}

                payload = MemorySummaryPayload(
                    structured_state=scrubbed_state,
                    rolling_summary=scrubbed_rolling,
                    summary_upto_message_id=str(older_rows[-1].id),
                    summarized_message_count=len(older_rows),
                    token_count=count_tokens(scrubbed_rolling) + count_tokens(json.dumps(scrubbed_state)),
                    helper_model=mod,
                    updated_at=datetime.now(timezone.utc).isoformat(),
                )
                return await save_cached_summary(conversation_id, payload)
            except Exception as exc:
                logger.warning("STM background summary failed on %s:%s (%s)", prov, mod, type(exc).__name__)
        return False
    except Exception as exc:
        logger.warning("STM background summary refresh skipped for %s: %s", conversation_id, exc)
        return False


def is_stm_eligible(provider: str, memory_enabled: bool = True) -> bool:
    """Return True when request-level toggle, global STM flag, and provider eligibility are all satisfied."""
    return bool(memory_enabled) and provider_supports_memory(provider)
