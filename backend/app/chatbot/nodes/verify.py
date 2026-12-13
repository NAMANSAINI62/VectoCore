"""LangGraph post-generation node: runs AWS Strands FactVerifierAgent on live MCP/web turns only."""

from __future__ import annotations

from typing import Any

from langgraph.config import get_stream_writer

from app.agents.strands import verify_live_answer
from app.chatbot.state import ChatState
from app.config.settings import get_settings
from app.guardrails.schemas import Decision
from app.guardrails.service import get_guardrails_service


async def verify_facts(state: ChatState) -> dict[str, Any]:
    """Verify live web/MCP answers with AWS Strands FactVerifierAgent; zero overhead on non-MCP turns."""
    writer = get_stream_writer()
    raw_answer = str(state.get("raw_answer") or "")
    pending_stream = bool(state.get("pending_stream_content", False))
    used_live_mcp = bool(state.get("used_live_mcp", False))
    output_blocked = bool(state.get("output_blocked", False))
    settings = get_settings()

    if not used_live_mcp or output_blocked or not settings.STRANDS_FACT_VERIFIER_ENABLED:
        if pending_stream and raw_answer:
            writer({"event": "content.delta", "data": raw_answer})
            return {"pending_stream_content": False}
        return {}

    # Run FactVerifierAgent silently before displaying the answer; full audit persists to /logs
    result = await verify_live_answer(
        user_query=str(state.get("cache_lookup_query") or state.get("message") or ""),
        draft_answer=raw_answer,
        retrieved_sources=list(state.get("retrieved_sources") or []),
        history=list(state.get("history") or []),
        server_date=str(state.get("research_server_date") or ""),
        timeout_sec=float(settings.STRANDS_FACT_VERIFIER_TIMEOUT_S),
    )

    final_answer = raw_answer
    if result.status == "corrected" and result.corrected_answer:
        # Never bypass output guardrails when adopting a verifier-corrected answer
        out_verdict = await get_guardrails_service().check_output(
            state["message"],
            result.corrected_answer,
            user_id=state.get("user_id"),
            db=state.get("db"),
        )
        if out_verdict.effective_decision == Decision.ALLOW:
            final_answer = result.corrected_answer
        elif out_verdict.effective_decision == Decision.REDACT and out_verdict.redacted_content is not None:
            final_answer = out_verdict.redacted_content
        else:
            result.status = "partial"
            result.corrected_answer = None

    telemetry_dict = result.to_telemetry_dict()
    writer({"event": "verification.result", "data": telemetry_dict})
    if pending_stream:
        writer({"event": "content.delta", "data": final_answer})

    return {
        "raw_answer": final_answer,
        "fact_verification": telemetry_dict,
        "pending_stream_content": False,
    }
