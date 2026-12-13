"""LangChain prompt pipeline orchestrated as an explicit modular LangGraph workflow."""

from __future__ import annotations

from langgraph.graph import END, START, StateGraph

from app.chatbot.nodes import (
    SYSTEM_PROMPT,
    TIER_RESPONSE_POLICIES,
    _detect_live_tool_calls,
    build_tier_response_policy,
    check_cache,
    decide_live_tool_calls,
    generate_response,
    persist_response,
    prepare_memory,
    process_response,
    route_after_cache,
    select_prompt_configuration,
    tools_stage,
    validate_generated_response_language,
    validate_request,
    verify_facts,
)
from app.chatbot.state import ChatState


def build_chat_graph():
    """Wire all single-responsibility chatbot nodes into the compiled LangGraph workflow."""
    graph = StateGraph(ChatState)
    graph.add_node("validate_request", validate_request)
    graph.add_node("prepare_memory", prepare_memory)
    graph.add_node("check_cache", check_cache)
    graph.add_node("select_prompt_configuration", select_prompt_configuration)
    graph.add_node("tools_stage", tools_stage)
    graph.add_node("generate_response", generate_response)
    graph.add_node("verify_facts", verify_facts)
    graph.add_node("process_response", process_response)
    graph.add_node("persist_response", persist_response)

    graph.add_edge(START, "validate_request")
    graph.add_edge("validate_request", "prepare_memory")
    graph.add_edge("prepare_memory", "check_cache")
    graph.add_conditional_edges(
        "check_cache",
        route_after_cache,
        {
            "process_response": "process_response",
            "select_prompt_configuration": "select_prompt_configuration",
        },
    )
    graph.add_edge("select_prompt_configuration", "tools_stage")
    graph.add_edge("tools_stage", "generate_response")
    graph.add_edge("generate_response", "verify_facts")
    graph.add_edge("verify_facts", "process_response")
    graph.add_edge("process_response", "persist_response")
    graph.add_edge("persist_response", END)
    return graph.compile()


chat_graph = build_chat_graph()

__all__ = [
    "SYSTEM_PROMPT",
    "TIER_RESPONSE_POLICIES",
    "_detect_live_tool_calls",
    "build_chat_graph",
    "build_tier_response_policy",
    "check_cache",
    "chat_graph",
    "decide_live_tool_calls",
    "generate_response",
    "persist_response",
    "prepare_memory",
    "process_response",
    "route_after_cache",
    "select_prompt_configuration",
    "tools_stage",
    "validate_generated_response_language",
    "validate_request",
    "verify_facts",
]
