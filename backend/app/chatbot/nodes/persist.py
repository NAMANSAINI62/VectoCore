"""Response processing and persistence node (PostgreSQL message, cache write, telemetry)."""

from __future__ import annotations

import re
import time
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.chatbot.nodes.cache import _supports_postgres_cache
from app.chatbot.state import ChatState
from app.models.chat import ChatConversation, ChatMessage
from app.services.cache_engine import SemanticCacheEngine
from app.services.token_service import count_tokens


_REFUSAL_RE = re.compile(
    r"\b(?:i\s+(?:cannot|can't|can not|am unable to|am not able to|don't have the ability to)\s+"
    r"(?:browse|access|fetch|visit|open|retrieve|search)|unable to (?:fetch|browse|access))\b",
    re.IGNORECASE,
)


async def process_response(state: ChatState) -> dict[str, Any]:
    answer = state.get("raw_answer", "").strip()
    if not answer:
        raise RuntimeError("The selected model returned an empty response.")
    return {"answer": answer}


async def persist_response(state: ChatState) -> dict[str, Any]:
    db: AsyncSession = state["db"]
    elapsed_ms = max(0, int((time.perf_counter() - state["started_at"]) * 1000))
    used_provider = state.get("active_provider", state["provider"])
    used_model = state.get("active_model", state["model"])
    is_output_blocked = bool(state.get("output_blocked", False))
    assistant_message = ChatMessage(
        owner_id=state["user_id"],
        conversation_id=state["conversation_id"],
        role="assistant",
        content=state["answer"],
        provider=used_provider,
        model_id=used_model,
        input_tokens=state.get("usage", {}).get("input_tokens"),
        output_tokens=state.get("usage", {}).get("output_tokens"),
        latency_ms=elapsed_ms,
        status="blocked" if is_output_blocked else "completed",
    )
    conversation = await db.scalar(
        select(ChatConversation).where(
            ChatConversation.id == state["conversation_id"],
            ChatConversation.owner_id == state["user_id"],
        )
    )
    if conversation is None:
        raise RuntimeError("Conversation was not found while saving the response.")
    conversation.updated_at = func.now()
    db.add(assistant_message)
    await db.commit()
    await db.refresh(assistant_message)
    assistant_msg_id = assistant_message.id

    # If this was a cache miss, store into cache engine only when response language validation passed.
    if not state.get("is_cached", False):
        if not _supports_postgres_cache(db):
            return {"assistant_message_id": assistant_msg_id, "latency_ms": elapsed_ms}

        try:
            engine = SemanticCacheEngine(db, state["user_id"])
            in_tok = state.get("usage", {}).get("input_tokens") or count_tokens(state["message"])
            out_tok = state.get("usage", {}).get("output_tokens") or count_tokens(state["answer"])
            lookup = state.get("cache_lookup")
            lookup_latency = lookup.lookup_latency_ms if lookup else 0
            eff_lang = state.get("effective_response_language", "English")
            input_lang = state.get("input_language", "English")
            lang_policy = state.get("language_policy", "default")
            used_live_mcp = bool(state.get("used_live_mcp", False))
            cache_writable = bool(state.get("cache_writable", True))
            allow_global_cache_write = (
                not is_output_blocked
                and state.get("language_valid", True)
                and cache_writable
                and not used_live_mcp
                and not state.get("skip_cache", False)
                and not _REFUSAL_RE.search(state.get("answer", "") or "")
            )

            if allow_global_cache_write:
                try:
                    await engine.store(
                        query=state.get("cache_lookup_query") or state["message"],
                        response=state["answer"],
                        provider=used_provider,
                        model=used_model,
                        input_tokens=in_tok,
                        output_tokens=out_tok,
                        conversation_language_preference=state.get("conversation_language_preference"),
                        effective_response_language=eff_lang,
                        language_policy=lang_policy,
                    )
                except Exception:
                    try:
                        await db.rollback()
                    except Exception:
                        pass

            base_explanation = (
                f"Output blocked by AI Guardrails ({state.get('output_reason_category') or 'policy'})."
                if is_output_blocked
                else (
                    state.get("fetch_reason")
                    if used_live_mcp
                    else (lookup.validation_explanation if lookup else None)
                )
            )
            mem_note = state.get("memory_note")
            telemetry_explanation = (
                f"{base_explanation} {mem_note}".strip()
                if base_explanation and mem_note
                else (base_explanation or mem_note)
            )
            await engine.record_telemetry(
                query=state["message"],
                cache_status="blocked" if is_output_blocked else ("fetch" if used_live_mcp else "miss"),
                provider=used_provider,
                model=used_model,
                input_tokens=in_tok,
                output_tokens=out_tok,
                lookup_latency_ms=lookup_latency,
                total_latency_ms=elapsed_ms,
                conversation_id=state["conversation_id"],
                similarity_score=lookup.similarity_score if lookup else None,
                detected_language=input_lang,
                requested_language=eff_lang,
                response_preview=state["answer"],
                current_query=state["message"],
                rejected_candidates_snapshot=lookup.rejected_candidates_snapshot if lookup else None,
                validation_explanation=telemetry_explanation,
                fact_verification=state.get("fact_verification"),
            )
        except Exception:
            try:
                await db.rollback()
            except Exception:
                pass

    return {"assistant_message_id": assistant_msg_id, "latency_ms": elapsed_ms}
