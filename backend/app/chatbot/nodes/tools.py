"""Thin LangGraph node entrypoint for autonomous MCP tool routing and execution."""

from __future__ import annotations

from typing import Any

from langgraph.config import get_stream_writer

from app.chatbot.state import ChatState
from app.chatbot.tools import (
    ToolRoutingDecision,
    build_bounded_research_context as _build_bounded_research_context,
    build_followup_query as _build_followup_query,
    build_research_queries as _build_research_queries,
    clean_core_topic as _clean_core_topic,
    decide_live_tool_calls as _decide_live_tool_calls_impl,
    detect_live_tool_calls as _detect_live_tool_calls,
    emit_status as _emit_status,
    is_personal_or_project_query,
    pick_angle_keyword as _pick_angle_keyword,
    run_research_pipeline as _run_research_pipeline_impl,
    run_tools_stage as _run_tools_stage_impl,
    should_fetch_pages as _should_fetch_pages,
    unwrap_tool_json as _unwrap_tool_json,
)
from app.config.settings import get_settings
from app.guardrails.service import get_guardrails_service
from app.guardrails.tools import (
    MAX_TOOL_CALLS_PER_REQUEST,
    execute_tool,
    find_newest_cached_search,
)
from app.llm.registry import get_chat_model, get_memory_helper_candidates, get_quota_router
from app.services.search_budget import (
    consume_user_daily_research_quota,
    get_allowed_providers_csv,
    record_provider_credits,
)


async def decide_live_tool_calls(
    message: str,
    *,
    history: list[Any] | None = None,
    summary_block: str = "",
    active_model: str | None = None,
) -> list[dict[str, Any]]:
    """Route a user prompt to explicit URL fetch or structured LLM web search."""
    return await _decide_live_tool_calls_impl(
        message,
        history=history,
        summary_block=summary_block,
        active_model=active_model,
        get_settings_fn=get_settings,
        get_memory_helper_candidates_fn=get_memory_helper_candidates,
        get_chat_model_fn=get_chat_model,
        get_quota_router_fn=get_quota_router,
    )


async def _run_research_pipeline(
    state: ChatState,
    tool_calls: list[dict[str, Any]],
    svc: Any,
    writer: Any,
) -> dict[str, Any]:
    """Run the multi-query research pipeline with module-level dependencies."""
    return await _run_research_pipeline_impl(
        state,
        tool_calls,
        svc,
        writer,
        get_settings_fn=get_settings,
        execute_tool_fn=execute_tool,
        consume_quota_fn=consume_user_daily_research_quota,
        get_allowed_providers_fn=get_allowed_providers_csv,
        record_credits_fn=record_provider_credits,
        find_newest_cached_search_fn=find_newest_cached_search,
    )


async def tools_stage(state: ChatState) -> dict[str, Any]:
    """LangGraph node: execute allowlisted MCP/tool calls before generate_response."""
    return await _run_tools_stage_impl(
        state,
        get_guardrails_service_fn=get_guardrails_service,
        get_stream_writer_fn=get_stream_writer,
        get_settings_fn=get_settings,
        execute_tool_fn=execute_tool,
        consume_quota_fn=consume_user_daily_research_quota,
        get_allowed_providers_fn=get_allowed_providers_csv,
        record_credits_fn=record_provider_credits,
        find_newest_cached_search_fn=find_newest_cached_search,
    )


__all__ = [
    "MAX_TOOL_CALLS_PER_REQUEST",
    "ToolRoutingDecision",
    "_build_bounded_research_context",
    "_build_followup_query",
    "_build_research_queries",
    "_clean_core_topic",
    "_detect_live_tool_calls",
    "_emit_status",
    "_pick_angle_keyword",
    "_run_research_pipeline",
    "_should_fetch_pages",
    "_unwrap_tool_json",
    "decide_live_tool_calls",
    "is_personal_or_project_query",
    "tools_stage",
]
