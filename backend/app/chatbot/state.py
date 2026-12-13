"""Typed state for one chatbot generation workflow."""

import uuid
from typing import Any, TypedDict

from langchain_core.messages import BaseMessage
from sqlalchemy.ext.asyncio import AsyncSession


class ChatState(TypedDict, total=False):
    db: AsyncSession
    user_id: uuid.UUID
    conversation_id: uuid.UUID
    user_message_id: uuid.UUID
    message: str
    provider: str
    model: str
    active_provider: str
    active_model: str
    switched_from: str | None
    switch_reason: str | None
    history: list[BaseMessage]
    prompt: Any
    raw_answer: str
    answer: str
    started_at: float
    usage: dict[str, Any]
    assistant_message_id: uuid.UUID
    latency_ms: int
    is_cached: bool
    skip_cache: bool
    used_live_mcp: bool
    tool_calls: list[dict[str, Any]]
    retrieved_sources: list[dict[str, Any]]
    freshness_status: str
    newest_source_date: str | None
    research_is_time_sensitive: bool
    research_server_date: str
    research_stats: dict[str, Any]
    cache_writable: bool
    fetch_reason: str | None
    cache_lookup: Any
    memory_enabled: bool
    memory_active: bool
    memory_summary_block: str
    memory_tokens: int
    memory_window_count: int
    memory_note: str | None
    cache_lookup_query: str
    rewritten_query: str | None
    conversation_language_preference: str | None
    input_language: str
    effective_response_language: str
    language_policy: str
    language_valid: bool
    output_blocked: bool
    output_reason_category: str | None
    pending_stream_content: bool
    fact_verification: dict[str, Any] | None
