"""Autonomous MCP tool routing and allowlisted tool execution node."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
import re
from typing import Any
from urllib.parse import urlparse

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.config import get_stream_writer
from pydantic import BaseModel, Field

from app.chatbot.prompts import TOOL_ROUTING_PROMPT_TEMPLATE
from app.chatbot.state import ChatState
from app.guardrails.service import get_guardrails_service
from app.guardrails.tools import MAX_TOOL_CALLS_PER_REQUEST, execute_tool
from app.llm.registry import get_chat_model, get_memory_helper_candidates, get_quota_router
from app.services.token_service import count_tokens

logger = logging.getLogger(__name__)

_URL_RE = re.compile(r"https?://[^\s<>\"']+")


class ToolRoutingDecision(BaseModel):
    use_web_search: bool = Field(
        default=False,
        description=(
            "True ONLY when the user genuinely needs external, real-time, or verifiable web data "
            "(e.g. live news, prices, weather, sports scores, official docs/resources research). "
            "MUST be False when the user asks about their own project, prior conversation turns, "
            "personal configuration (e.g. 'my current TTL', 'our rate limit'), or general coding concepts."
        ),
    )
    search_query: str = Field(
        default="",
        description="Focused web search query (<= 12 words) if use_web_search is True; empty string otherwise.",
    )


def _detect_live_tool_calls(message: str) -> list[dict[str, Any]]:
    """Fast deterministic check for explicit URLs only (zero brittle keyword regexes)."""
    from app.mcp.config import get_mcp_settings

    if not get_mcp_settings().MCP_ENABLED:
        return []
    msg = message or ""
    urls = [u.rstrip(".,;:!?)]}") for u in _URL_RE.findall(msg)]
    urls = [u for u in urls if u]
    if urls:
        return [{"name": "fetch__get_page", "args": {"url": u}} for u in urls[:MAX_TOOL_CALLS_PER_REQUEST]]
    return []


async def decide_live_tool_calls(
    message: str,
    *,
    history: list[Any] | None = None,
    summary_block: str = "",
    active_model: str | None = None,
) -> list[dict[str, Any]]:
    """Autonomously decide whether a prompt requires live MCP web search using structured LLM output."""
    from app.mcp.config import get_mcp_settings

    if not get_mcp_settings().MCP_ENABLED:
        return []

    url_calls = _detect_live_tool_calls(message)
    if url_calls:
        return url_calls

    clean_msg = (message or "").strip()
    if not clean_msg:
        return []

    raw_candidates = get_memory_helper_candidates(exclude_model=active_model, estimated_tokens=800)
    # Order by provider diversity first (1 Gemini -> NVIDIA -> Groq fallback -> remaining)
    # so a Gemini 503/slowdown never stalls all router attempts on one provider.
    router_candidates: list[tuple[str, str]] = []
    seen_providers: set[str] = set()
    for prov, mod in raw_candidates:
        if prov not in seen_providers:
            router_candidates.append((prov, mod))
            seen_providers.add(prov)
    from app.config.settings import get_settings

    _s = get_settings()
    if (_s.GROQ_API_KEY or "").strip() and "groq" not in seen_providers:
        groq_mod = (_s.GROQ_DEFAULT_MODEL or "openai/gpt-oss-20b").strip()
        if groq_mod:
            router_candidates.append(("groq", groq_mod))
            seen_providers.add("groq")
    for pair in raw_candidates:
        if pair not in router_candidates:
            router_candidates.append(pair)
    if not router_candidates:
        return []

    recent_snippet = ""
    if history:
        tail = history[-4:]
        lines = []
        for m in tail:
            role = "User" if isinstance(m, HumanMessage) else "Assistant"
            lines.append(f"{role}: {str(getattr(m, 'content', ''))[:240]}")
        recent_snippet = "\n".join(lines)

    router_prompt = TOOL_ROUTING_PROMPT_TEMPLATE.format(
        summary_section=f"Conversation summary:\n{summary_block[:600]}\n\n" if summary_block else "",
        recent_section=f"Recent turns:\n{recent_snippet}\n\n" if recent_snippet else "",
        message=clean_msg[:600],
    )

    router = get_quota_router()
    for prov, mod in router_candidates[:4]:
        try:
            llm = get_chat_model(prov, mod, streaming=False)
            structured_llm = llm.with_structured_output(ToolRoutingDecision)
            router.record_request(prov, mod)
            decision = await asyncio.wait_for(
                structured_llm.ainvoke([HumanMessage(content=router_prompt)]),
                timeout=6.0,
            )
            router.record_tokens(prov, mod, count_tokens(router_prompt) + 60)
            if getattr(decision, "use_web_search", False):
                query = (getattr(decision, "search_query", "") or clean_msg).strip()[:200]
                return [{"name": "search__web_search", "args": {"query": query}}]
            return []
        except Exception as exc:
            logger.warning("Autonomous tool routing failed on %s:%s (%s: %s)", prov, mod, type(exc).__name__, str(exc)[:120])
    return []


async def tools_stage(state: ChatState) -> dict[str, Any]:
    """Execute allowlisted MCP/tool calls before generate_response for ALL models."""
    tool_calls = list(state.get("tool_calls") or [])
    if not tool_calls:
        tool_calls = _detect_live_tool_calls(state.get("cache_lookup_query") or state.get("message", ""))
    if not tool_calls:
        return {}
    svc = get_guardrails_service()
    writer = get_stream_writer()
    results: list[str] = []
    succeeded_tools: list[str] = []
    has_search_call = any(str(c.get("name", "")) == "search__web_search" for c in tool_calls)
    for call in tool_calls[:MAX_TOOL_CALLS_PER_REQUEST]:
        name = str(call.get("name", ""))
        args = call.get("args") or {}
        if name == "fetch__get_page":
            writer({"event": "status.update", "data": {"status": "Reading page..."}})
        elif name == "search__web_search":
            writer({"event": "status.update", "data": {"status": "Searching the web..."}})
        else:
            writer({"event": "status.update", "data": {"status": f"Running {name}..."}})
        try:
            out = await execute_tool(
                name,
                args,
                owner_id=state["user_id"],
                db=state.get("db"),
                injection_detector=svc.injection_detector,
                secret_detector=svc.secret_scanner_detector,
            )
            if "[TOOL OUTPUT BLOCKED" in out:
                logger.warning("Live MCP tool '%s' output blocked by firewall: %s", name, out)
            elif out.strip() and not (name == "search__web_search" and '"results": []' in out):
                succeeded_tools.append(name)
            results.append(f"[{name}]: {out}")

            # Auto-enrich sparse JS-SPA URL fetches (< 700 chars) with multi-source web search
            if (
                name == "fetch__get_page"
                and not has_search_call
                and "[TOOL OUTPUT BLOCKED" not in out
                and len(out.strip()) < 700
                and args.get("url")
            ):
                host = urlparse(str(args["url"])).netloc.replace("www.", "").strip()
                if host:
                    has_search_call = True
                    writer({"event": "status.update", "data": {"status": "Searching for additional details..."}})
                    try:
                        enrich_out = await execute_tool(
                            "search__web_search",
                            {"query": f"{host} overview features details"},
                            owner_id=state["user_id"],
                            db=state.get("db"),
                            injection_detector=svc.injection_detector,
                            secret_detector=svc.secret_scanner_detector,
                        )
                        if enrich_out and "[TOOL OUTPUT BLOCKED" not in enrich_out and '"results": []' not in enrich_out:
                            succeeded_tools.append("search__web_search")
                            results.append(f"[search__web_search]: {enrich_out}")
                    except Exception:
                        pass
        except Exception as exc:
            err_detail = re.sub(r"\s+", " ", str(exc)).strip()[:160]
            logger.warning("Live MCP tool '%s' failed (%s): %s", name, type(exc).__name__, err_detail)
            target_info = f" for {args.get('url')}" if args.get("url") else ""
            results.append(
                f"[{name} unavailable{target_info}]: {type(exc).__name__}"
                + (f": {err_detail}" if err_detail else "")
            )

    telemetry_base = {
        "input_language": state.get("input_language", "English"),
        "effective_response_language": state.get("effective_response_language", "English"),
        "language_policy": state.get("language_policy", "default"),
        "memory_used": bool(state.get("memory_active", False)),
        "memory_window_messages": int(state.get("memory_window_count", 0)),
        "memory_tokens": int(state.get("memory_tokens", 0)),
    }
    if not succeeded_tools:
        from app.chatbot.nodes.prompt import select_prompt_configuration

        fallback_prompt = await select_prompt_configuration(
            {**state, "used_live_mcp": False, "tool_calls": []}  # type: ignore[arg-type]
        )
        writer({
            "event": "cache.telemetry",
            "data": {
                "hit": False,
                "cache_type": "miss",
                "cache_source": "LLM API",
                "similarity_score": None,
                "lookup_latency_ms": 0,
                "saved_tokens": 0,
                **telemetry_base,
            },
        })
        return {
            "prompt": fallback_prompt["prompt"],
            "used_live_mcp": False,
            "fetch_reason": None,
            "skip_cache": True,
        }

    succeeded_names = ", ".join(sorted(set(succeeded_tools)))
    writer({
        "event": "cache.telemetry",
        "data": {
            "hit": False,
            "cache_type": "fetch",
            "cache_source": f"Live MCP ({succeeded_names})",
            "similarity_score": None,
            "lookup_latency_ms": 0,
            "saved_tokens": 0,
            **telemetry_base,
        },
    })

    now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    used_fetch = any(str(c.get("name", "")) == "fetch__get_page" for c in tool_calls)
    source_hint = (
        "Note: Results labeled `[fetch__get_page]` are SITE sources ([S#-SITE]); "
        "results labeled `[search__web_search]` are WEB sources ([S#-WEB]). "
        "CRITICAL CITATION FORMAT FOR JUMP-TO-LINE LINKS: For EVERY inline citation in your answer, include the exact 4 to 8 consecutive verbatim words "
        "copied directly from THAT SPECIFIC SENTENCE/LINE on the page inside quotes right inside the bracket, like: "
        '`[S1-SITE "exact 4-8 words from that line"]` or `[S1-WEB "exact 4-8 words from that line"]`. '
        "Each different fact or table row MUST use the exact quote from its OWN specific line (NEVER reuse the page title or top header for every citation, and NEVER span across two headings/lines). "
        "In the Source List at the end, ALWAYS include the exact full https:// URL for every [S#-SITE] / [S#-WEB] entry."
        if used_fetch
        else "Note: CRITICAL CITATION FORMAT FOR JUMP-TO-LINE LINKS: For EVERY inline citation in your answer, include the exact 4 to 8 consecutive verbatim words "
        "copied directly from THAT SPECIFIC SENTENCE/LINE in the search result inside quotes right inside the bracket, like: "
        '`[S1 "exact 4-8 words from that line"]`. '
        "Each different fact MUST use the exact quote from its OWN specific line (never reuse the page title). "
        "In the Source Ledger at the end, ALWAYS include the exact full https:// URL for every [S#] entry."
    )
    history = list(state.get("history", []))
    history.append(
        SystemMessage(
            content=(
                f"[LIVE MCP TOOL RESULTS — ALREADY RETRIEVED FOR YOU | Current Time: {now_utc}]\n"
                "CRITICAL: Live web/page results are ALREADY provided below. Answer directly from these retrieved results "
                "and NEVER claim that you lack real-time or internet access when the retrieved data contains the answer.\n"
                f"{source_hint}\n\n"
                + "\n".join(results)
            )
        )
    )
    return {
        "history": history,
        "skip_cache": True,
        "used_live_mcp": True,
        "fetch_reason": f"Live MCP tool ({succeeded_names}) fetched real-time web data.",
    }
