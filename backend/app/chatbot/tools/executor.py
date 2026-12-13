"""Slim MCP tool execution coordinator dispatching to search_runner or fetch_runner."""

from __future__ import annotations

from typing import Any, Callable

from langgraph.config import get_stream_writer

from app.chatbot.state import ChatState
from app.chatbot.tools.fetch_runner import run_direct_tool_path
from app.chatbot.tools.router import detect_live_tool_calls
from app.chatbot.tools.search_runner import run_research_pipeline
from app.config.settings import get_settings
from app.guardrails.service import get_guardrails_service
from app.guardrails.tools import execute_tool, find_newest_cached_search
from app.services.search_budget import (
    consume_user_daily_research_quota,
    get_allowed_providers_csv,
    record_provider_credits,
)


async def run_tools_stage(
    state: ChatState,
    *,
    get_guardrails_service_fn: Callable[[], Any] = get_guardrails_service,
    get_stream_writer_fn: Callable[[], Any] = get_stream_writer,
    get_settings_fn: Callable[[], Any] = get_settings,
    execute_tool_fn: Callable[..., Any] = execute_tool,
    consume_quota_fn: Callable[..., Any] = consume_user_daily_research_quota,
    get_allowed_providers_fn: Callable[..., Any] = get_allowed_providers_csv,
    record_credits_fn: Callable[..., Any] = record_provider_credits,
    find_newest_cached_search_fn: Callable[[str], Any] = find_newest_cached_search,
) -> dict[str, Any]:
    """Execute allowlisted MCP/tool calls before generate_response for ALL models."""
    tool_calls = list(state.get("tool_calls") or [])
    if not tool_calls:
        tool_calls = detect_live_tool_calls(state.get("cache_lookup_query") or state.get("message", ""))
    if not tool_calls:
        return {}

    svc = get_guardrails_service_fn()
    writer = get_stream_writer_fn()
    settings = get_settings_fn()

    has_fetch_call = any(str(c.get("name", "")) == "fetch__get_page" for c in tool_calls)
    has_search_call = any(str(c.get("name", "")) == "search__web_search" for c in tool_calls)

    if settings.RESEARCH_MODE_ENABLED and has_search_call and not has_fetch_call:
        return await run_research_pipeline(
            state,
            tool_calls,
            svc,
            writer,
            get_settings_fn=get_settings_fn,
            execute_tool_fn=execute_tool_fn,
            consume_quota_fn=consume_quota_fn,
            get_allowed_providers_fn=get_allowed_providers_fn,
            record_credits_fn=record_credits_fn,
            find_newest_cached_search_fn=find_newest_cached_search_fn,
        )

    return await run_direct_tool_path(
        state,
        tool_calls,
        svc,
        writer,
        settings,
        execute_tool_fn=execute_tool_fn,
        has_search_call=has_search_call,
    )


__all__ = ["run_research_pipeline", "run_tools_stage"]
