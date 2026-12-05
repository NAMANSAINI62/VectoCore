"""Short-Term Memory preparation node (sliding window, Redis summary, contextual rewrite)."""

from __future__ import annotations

from typing import Any

from langgraph.config import get_stream_writer

from app.chatbot.state import ChatState
from app.services.memory_service import (
    format_memory_summary_block,
    get_cached_summary,
    is_stm_eligible,
    load_sliding_window,
    needs_contextual_rewrite,
    rewrite_followup_query,
)


async def prepare_memory(state: ChatState) -> dict[str, Any]:
    """Prepare Pragmatic Hybrid Short-Term Memory for eligible turns."""
    raw_message = state["message"]
    memory_enabled = bool(state.get("memory_enabled", True))
    base_off: dict[str, Any] = {
        "memory_enabled": memory_enabled,
        "memory_active": False,
        "memory_summary_block": "",
        "memory_tokens": 0,
        "memory_window_count": 0,
        "memory_note": None,
        "cache_lookup_query": raw_message,
        "rewritten_query": None,
        "cache_writable": True,
        "used_live_mcp": False,
        "history": [],
    }
    if not is_stm_eligible(state["provider"], memory_enabled):
        return base_off

    db = state.get("db")
    user_id = state.get("user_id")
    conversation_id = state.get("conversation_id")
    if db is None or user_id is None or conversation_id is None:
        return base_off

    try:
        window = await load_sliding_window(
            db,
            user_id,
            conversation_id,
            exclude_message_id=state.get("user_message_id"),
        )
        if window.total_completed_count == 0 or not window.messages:
            return base_off

        summary_payload = await get_cached_summary(conversation_id)
        summary_block, summary_tokens = format_memory_summary_block(summary_payload)
        total_mem_tokens = window.window_tokens + summary_tokens

        # Standalone fast-path: skip helper LLM call (0ms rewrite overhead), keep cache lookup clean,
        # and still preserve sliding-window history if cache misses.
        if not needs_contextual_rewrite(raw_message, window.total_completed_count):
            return {
                "memory_enabled": True,
                "memory_active": True,
                "memory_summary_block": summary_block,
                "memory_tokens": total_mem_tokens,
                "memory_window_count": len(window.messages),
                "memory_note": f"Short-term memory active ({len(window.messages)} msgs, {total_mem_tokens:,} tokens).",
                "cache_lookup_query": raw_message,
                "rewritten_query": None,
                "cache_writable": True,
                "used_live_mcp": False,
                "history": window.messages,
            }

        writer = get_stream_writer()
        writer({
            "event": "status.update",
            "data": {"stage": "memory", "message": "Loading conversation memory…"},
        })
        rewrite = await rewrite_followup_query(
            raw_message,
            summary_payload,
            window.messages,
            active_model=state.get("model"),
        )
        if not rewrite.needs_context:
            return {
                "memory_enabled": True,
                "memory_active": True,
                "memory_summary_block": summary_block,
                "memory_tokens": total_mem_tokens,
                "memory_window_count": len(window.messages),
                "memory_note": f"Short-term memory active ({len(window.messages)} msgs, {total_mem_tokens:,} tokens).",
                "cache_lookup_query": raw_message,
                "rewritten_query": None,
                "cache_writable": bool(rewrite.cacheable),
                "used_live_mcp": False,
                "history": window.messages,
            }

        note_parts = [f"Short-term memory active ({len(window.messages)} msgs, {total_mem_tokens:,} tokens)."]
        if rewrite.rewritten and rewrite.helper_model:
            note_parts.append(f"Contextual query condensed via {rewrite.helper_model}.")
        elif rewrite.timed_out:
            note_parts.append("Contextual rewrite timed out; continued with raw sliding window.")
        if not rewrite.cacheable:
            note_parts.append("Reply-specific follow-up excluded from global cache storage.")

        return {
            "memory_enabled": True,
            "memory_active": True,
            "memory_summary_block": summary_block,
            "memory_tokens": total_mem_tokens,
            "memory_window_count": len(window.messages),
            "memory_note": " ".join(note_parts),
            "cache_lookup_query": rewrite.standalone_query,
            "rewritten_query": rewrite.standalone_query if rewrite.rewritten else None,
            "cache_writable": rewrite.cacheable,
            "used_live_mcp": False,
            "history": window.messages,
        }
    except Exception:
        # STM must fail open and never break chat generation
        return base_off
