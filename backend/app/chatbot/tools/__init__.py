"""Modular MCP tool routing, query planning, normalization, and execution package."""

from app.chatbot.tools.executor import run_research_pipeline, run_tools_stage
from app.chatbot.tools.normalizer import (
    build_bounded_research_context,
    build_telemetry_base,
    clean_core_topic,
    emit_status,
    should_fetch_pages,
    unwrap_tool_json,
)
from app.chatbot.tools.query_planner import (
    RESEARCH_HINT_RE,
    build_followup_query,
    build_research_queries,
    pick_angle_keyword,
)
from app.chatbot.tools.router import (
    ToolRoutingDecision,
    decide_live_tool_calls,
    detect_live_tool_calls,
    is_personal_or_project_query,
)

__all__ = [
    "RESEARCH_HINT_RE",
    "ToolRoutingDecision",
    "build_bounded_research_context",
    "build_followup_query",
    "build_research_queries",
    "build_telemetry_base",
    "clean_core_topic",
    "decide_live_tool_calls",
    "detect_live_tool_calls",
    "emit_status",
    "is_personal_or_project_query",
    "pick_angle_keyword",
    "run_research_pipeline",
    "run_tools_stage",
    "should_fetch_pages",
    "unwrap_tool_json",
]
