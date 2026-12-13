"""Cache lookup and post-cache conditional routing node (L1 Redis + L2 pgvector)."""

from __future__ import annotations

from datetime import datetime, timezone
import time
from typing import Any

from langgraph.config import get_stream_writer
from sqlalchemy.ext.asyncio import AsyncSession

from app.chatbot.freshness import detect_target_period
from app.chatbot.nodes.tools import (
    _detect_live_tool_calls,
    decide_live_tool_calls,
    is_personal_or_project_query,
)
from app.chatbot.state import ChatState
from app.guardrails.schemas import Decision
from app.guardrails.service import get_guardrails_service
from app.services.cache_engine import SemanticCacheEngine
from app.services.language_service import resolve_response_language_async


def _supports_postgres_cache(db: Any) -> bool:
    """Return False for explicitly non-PostgreSQL SQLAlchemy sessions (e.g. SQLite tests)."""
    bind = getattr(db, "bind", None)
    return not (bind and getattr(bind, "dialect", None) and bind.dialect.name != "postgresql")


def _emit_cache_telemetry(
    writer: Any,
    *,
    hit: bool,
    cache_type: str,
    cache_source: str,
    similarity_score: float | None = None,
    lookup_latency_ms: int = 0,
    saved_tokens: int = 0,
    extra: dict[str, Any] | None = None,
) -> None:
    payload = {
        "hit": hit,
        "cache_type": cache_type,
        "cache_source": cache_source,
        "similarity_score": similarity_score,
        "lookup_latency_ms": lookup_latency_ms,
        "saved_tokens": saved_tokens,
        **(extra or {}),
    }
    writer({"event": "cache.telemetry", "data": payload})


def _lookup_lang_fields(lookup: Any) -> dict[str, Any]:
    return {
        "detected_language": lookup.detected_language,
        "requested_language": lookup.requested_language,
        "effective_response_language": lookup.effective_response_language,
        "input_language": lookup.input_language,
        "language_policy": lookup.language_policy,
    }


async def check_cache(state: ChatState) -> dict[str, Any]:
    """Resolve response language and check exact/semantic cache before calling the LLM."""
    writer = get_stream_writer()
    writer({
        "event": "status.update",
        "data": {"stage": "cache_lookup", "message": "Checking cache and language policy…"},
    })
    conv_pref = state.get("conversation_language_preference")
    resolution = await resolve_response_language_async(
        state["message"],
        conversation_language_preference=conv_pref,
        provider=state.get("provider"),
        model=state.get("model"),
    )
    base_lang_state = {
        "input_language": resolution.input_language,
        "effective_response_language": resolution.effective_response_language,
        "language_policy": resolution.language_policy,
    }

    try:
        db: AsyncSession = state["db"]
        user_id = state["user_id"]

        if not _supports_postgres_cache(db):
            return {
                "is_cached": False,
                "cache_lookup": None,
                **base_lang_state,
            }

        lookup_query = state.get("cache_lookup_query") or state["message"]
        mem_telemetry_extra = {
            **base_lang_state,
            "memory_used": bool(state.get("memory_active", False)),
            "memory_window_messages": int(state.get("memory_window_count", 0)),
            "memory_tokens": int(state.get("memory_tokens", 0)),
        }

        engine: SemanticCacheEngine | None = None
        is_explicit_url = bool(_detect_live_tool_calls(lookup_query))
        is_time_sensitive = (
            not is_personal_or_project_query(lookup_query)
            and detect_target_period(lookup_query, datetime.now(timezone.utc).date()).is_time_sensitive
        )
        can_check_global_cache = not (state.get("memory_active", False) and not state.get("cache_writable", True))

        # Fast-path L1 Exact Redis pre-check BEFORE calling the tool-router LLM (~18ms instead of 15-20s!)
        lookup: Any = None
        if can_check_global_cache and not is_explicit_url and not is_time_sensitive:
            engine = SemanticCacheEngine(db, user_id)
            exact_hit = await engine.lookup_exact(
                query=lookup_query,
                provider=state["provider"],
                model=state["model"],
                conversation_language_preference=conv_pref,
            )
            if exact_hit is not None and exact_hit.hit:
                lookup = exact_hit

        if lookup is None:
            # Autonomous LLM-driven tool routing (explicit URLs + Pydantic structured output; zero brittle keyword regexes)
            live_calls = await decide_live_tool_calls(
                lookup_query,
                history=state.get("history"),
                summary_block=state.get("memory_summary_block", ""),
                active_model=state.get("model"),
            )
            if live_calls:
                tool_names = ", ".join(sorted({str(c.get("name", "")) for c in live_calls if c.get("name")}))
                return {
                    "is_cached": False,
                    "skip_cache": True,
                    "used_live_mcp": True,
                    "cache_writable": False,
                    "tool_calls": live_calls,
                    "fetch_reason": f"Live MCP tool ({tool_names}) fetched real-time web data.",
                    "cache_lookup": None,
                    **base_lang_state,
                }

            # Condition 3 stale-cache guard: time-sensitive queries never hit or pollute the 48h semantic cache
            if is_time_sensitive:
                _emit_cache_telemetry(
                    writer,
                    hit=False,
                    cache_type="miss",
                    cache_source="LLM API",
                    extra=mem_telemetry_extra,
                )
                return {
                    "is_cached": False,
                    "skip_cache": True,
                    "cache_writable": False,
                    "cache_lookup": None,
                    **base_lang_state,
                }

            # Reply-specific follow-ups bypass global cache lookup & storage, logging cleanly as `miss`.
            if not can_check_global_cache:
                _emit_cache_telemetry(
                    writer,
                    hit=False,
                    cache_type="miss",
                    cache_source="LLM API",
                    extra=mem_telemetry_extra,
                )
                return {
                    "is_cached": False,
                    "cache_lookup": None,
                    **base_lang_state,
                }

            if engine is None:
                engine = SemanticCacheEngine(db, user_id)
            lookup = await engine.lookup(
                query=lookup_query,
                provider=state["provider"],
                model=state["model"],
                conversation_language_preference=conv_pref,
            )

        if lookup.hit:
            _emit_cache_telemetry(
                writer,
                hit=True,
                cache_type=lookup.cache_type,
                cache_source=lookup.cache_source,
                similarity_score=lookup.similarity_score,
                lookup_latency_ms=lookup.lookup_latency_ms,
                saved_tokens=lookup.input_tokens + lookup.output_tokens,
                extra={
                    **mem_telemetry_extra,
                    **_lookup_lang_fields(lookup),
                    "matched_query": lookup.matched_query,
                    "current_query": state["message"],
                },
            )
            writer({"event": "content.delta", "data": lookup.response})

            elapsed_ms = max(1, int((time.perf_counter() - state["started_at"]) * 1000))
            await engine.record_telemetry(
                query=state["message"],
                cache_status=lookup.cache_type,
                provider=state["provider"],
                model=state["model"],
                input_tokens=lookup.input_tokens,
                output_tokens=lookup.output_tokens,
                lookup_latency_ms=lookup.lookup_latency_ms,
                total_latency_ms=elapsed_ms,
                conversation_id=state["conversation_id"],
                similarity_score=lookup.similarity_score,
                detected_language=lookup.detected_language,
                requested_language=lookup.requested_language,
                matched_entry_id=lookup.cached_entry_id,
                matched_query=lookup.matched_query,
                response_preview=lookup.response,
                current_query=state["message"],
                matched_queries_snapshot=lookup.matched_queries_snapshot,
                rejected_candidates_snapshot=lookup.rejected_candidates_snapshot,
                returned_response_snapshot=lookup.response,
                validation_explanation=lookup.validation_explanation,
            )

            hit_verdict = await get_guardrails_service().check_cache_hit_output(
                lookup.response,
                user_id=user_id,
                db=db,
            )
            hit_response = lookup.response
            hit_blocked = False
            if hit_verdict.effective_decision in (Decision.BLOCK, Decision.FALLBACK, Decision.REQUIRE_REVIEW):
                hit_response = hit_verdict.user_safe_message or "I cannot fulfill this request due to safety guidelines."
                hit_blocked = True

            return {
                "is_cached": True,
                "raw_answer": hit_response,
                "output_blocked": hit_blocked,
                "cache_lookup": lookup,
                "language_valid": True,
                "usage": {
                    "input_tokens": lookup.input_tokens,
                    "output_tokens": lookup.output_tokens,
                },
                **base_lang_state,
            }

        _emit_cache_telemetry(
            writer,
            hit=False,
            cache_type="miss",
            cache_source="LLM API",
            similarity_score=lookup.similarity_score,
            lookup_latency_ms=lookup.lookup_latency_ms,
            extra={
                **mem_telemetry_extra,
                **_lookup_lang_fields(lookup),
            },
        )
        return {
            "is_cached": False,
            "cache_lookup": lookup,
            **base_lang_state,
        }
    except Exception:
        return {"is_cached": False, "cache_lookup": None, **base_lang_state}


def route_after_cache(state: ChatState) -> str:
    """If cache hit, skip prompt configuration, MCP tools, and LLM call entirely."""
    if state.get("is_cached", False):
        return "process_response"
    return "select_prompt_configuration"
