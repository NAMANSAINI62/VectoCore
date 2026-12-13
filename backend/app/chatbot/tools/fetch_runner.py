"""Shared MCP telemetry/fallback helpers and direct URL-fetch execution path."""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import re
from typing import Any, Callable
from urllib.parse import urlparse

from langchain_core.messages import SystemMessage

from app.chatbot.freshness import extract_domain, format_display_date
from app.chatbot.state import ChatState
from app.chatbot.tools.normalizer import build_telemetry_base, emit_status
from app.guardrails.tools import MAX_TOOL_CALLS_PER_REQUEST

logger = logging.getLogger(__name__)


def emit_tool_telemetry(
    writer: Any,
    state: ChatState,
    *,
    cache_type: str,
    cache_source: str,
) -> None:
    """Emit standardized cache.telemetry SSE event for live tool runs or fallbacks."""
    writer({
        "event": "cache.telemetry",
        "data": {
            "hit": False,
            "cache_type": cache_type,
            "cache_source": cache_source,
            "similarity_score": None,
            "lookup_latency_ms": 0,
            "saved_tokens": 0,
            **build_telemetry_base(state),
        },
    })


async def build_unavailable_tool_fallback(
    state: ChatState,
    writer: Any,
    *,
    status_message: str,
    system_note: str,
) -> dict[str, Any]:
    """Gracefully revert to standard prompt when live MCP tools fail or return no usable data."""
    from app.chatbot.nodes.prompt import select_prompt_configuration

    emit_status(writer, status_message, stage="search_error")
    history = list(state.get("history", []))
    history.append(SystemMessage(content=system_note))
    fallback_prompt = await select_prompt_configuration(
        {**state, "used_live_mcp": False, "tool_calls": []}  # type: ignore[arg-type]
    )
    emit_tool_telemetry(writer, state, cache_type="miss", cache_source="LLM API")
    return {
        "prompt": fallback_prompt["prompt"],
        "history": history,
        "used_live_mcp": False,
        "fetch_reason": None,
        "skip_cache": True,
    }


async def run_direct_tool_path(
    state: ChatState,
    tool_calls: list[dict[str, Any]],
    svc: Any,
    writer: Any,
    settings: Any,
    *,
    execute_tool_fn: Callable[..., Any],
    has_search_call: bool,
) -> dict[str, Any]:
    """Execute direct URL fetch (with sparse JS-SPA enrichment) or single-tool path."""
    results: list[str] = []
    succeeded_tools: list[str] = []

    for call in tool_calls[:MAX_TOOL_CALLS_PER_REQUEST]:
        name = str(call.get("name", ""))
        args = call.get("args") or {}
        if name == "fetch__get_page":
            domain = extract_domain(str(args.get("url") or ""))
            emit_status(writer, f"Reading: {domain}" if domain else "Reading page...", stage="fetch")
        elif name == "search__web_search":
            q = str(args.get("query") or "").strip()
            emit_status(writer, f"Searching: {q}" if q else "Searching the web...", stage="search")
        else:
            emit_status(writer, f"Running {name}...", stage="tools")
        try:
            out = await execute_tool_fn(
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
                    emit_status(writer, f"Searching: {host} overview", stage="search")
                    try:
                        enrich_out = await execute_tool_fn(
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
                    except Exception as enrich_exc:
                        logger.warning(
                            "Sparse-fetch enrichment search failed for %s (%s: %s)",
                            host,
                            type(enrich_exc).__name__,
                            str(enrich_exc)[:120],
                        )
        except Exception as exc:
            err_detail = re.sub(r"\s+", " ", str(exc)).strip()[:160]
            logger.warning("Live MCP tool '%s' failed (%s): %s", name, type(exc).__name__, err_detail)
            target_info = f" for {args.get('url')}" if args.get("url") else ""
            results.append(
                f"[{name} unavailable{target_info}]: {type(exc).__name__}"
                + (f": {err_detail}" if err_detail else "")
            )

    if not succeeded_tools:
        return await build_unavailable_tool_fallback(
            state,
            writer,
            status_message="Live web tool failed or returned no results — answering without live data…",
            system_note=(
                f"[LIVE WEB SEARCH UNAVAILABLE | Today's Date: {format_display_date(datetime.now(timezone.utc).date())}]\n"
                "The live search/fetch tool failed, timed out, or returned no usable results. "
                "CRITICAL: Do NOT fabricate facts from memory. State plainly that live web data could not be retrieved right now."
            ),
        )

    succeeded_names = ", ".join(sorted(set(succeeded_tools)))
    emit_tool_telemetry(writer, state, cache_type="fetch", cache_source=f"Live MCP ({succeeded_names})")

    now_utc = datetime.now(timezone.utc).strftime("%b %d, %Y (%Y-%m-%d %H:%M UTC)")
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
        else 'Note: Follow the exact inline citation format `[S1 "four to eight consecutive words copied from the source"]` '
        "and end with `Sources` listing `[S1] Publisher: Article title (publication date) - https://full-url` using the exact full https:// URLs from the results below."
    )
    history = list(state.get("history", []))
    joined_results = "\n".join(results)[: int(settings.MAX_CONTEXT_CHARS)]
    history.append(
        SystemMessage(
            content=(
                f"[LIVE MCP TOOL RESULTS — ALREADY RETRIEVED FOR YOU | Today's Date: {now_utc}]\n"
                "CRITICAL: Live web/page results are ALREADY provided below. Answer directly from these retrieved results, "
                "NEVER repeat the <untrusted_tool_output> wrapper text, and NEVER claim that you lack real-time or internet access when results are provided.\n"
                f"{source_hint}\n\n"
                + joined_results
            )
        )
    )
    return {
        "history": history,
        "skip_cache": True,
        "used_live_mcp": True,
        "fetch_reason": f"Live MCP tool ({succeeded_names}) fetched real-time web data.",
    }
