"""Parallel multi-query web research pipeline with recency ladder and selective page fetches."""

from __future__ import annotations

import asyncio
import calendar
from datetime import datetime, timedelta, timezone
import json
import logging
import re
import time
from typing import Any, Callable

from langchain_core.messages import SystemMessage

from app.chatbot.freshness import (
    classify_speed,
    detect_target_period,
    extract_domain,
    format_display_date,
    pick_best_rung,
    previous_calendar_month_bounds,
)
from app.chatbot.state import ChatState
from app.chatbot.tools.fetch_runner import (
    build_unavailable_tool_fallback,
    emit_tool_telemetry,
)
from app.chatbot.tools.normalizer import (
    build_bounded_research_context,
    clean_core_topic,
    emit_status,
    should_fetch_pages,
    unwrap_tool_json,
)
from app.chatbot.tools.query_planner import (
    RESEARCH_HINT_RE,
    build_followup_query,
    build_research_queries,
)
from app.config.settings import get_settings
from app.guardrails.tools import execute_tool, find_newest_cached_search
from app.services.search_budget import (
    consume_user_daily_research_quota,
    get_allowed_providers_csv,
    record_provider_credits,
)

logger = logging.getLogger(__name__)


async def run_research_pipeline(
    state: ChatState,
    tool_calls: list[dict[str, Any]],
    svc: Any,
    writer: Any,
    *,
    get_settings_fn: Callable[[], Any] = get_settings,
    execute_tool_fn: Callable[..., Any] = execute_tool,
    consume_quota_fn: Callable[..., Any] = consume_user_daily_research_quota,
    get_allowed_providers_fn: Callable[..., Any] = get_allowed_providers_csv,
    record_credits_fn: Callable[..., Any] = record_provider_credits,
    find_newest_cached_search_fn: Callable[[str], Any] = find_newest_cached_search,
) -> dict[str, Any]:
    """Execute parallel multi-query retrieval, 5-rung recency ladder, and selective page fetches."""
    settings = get_settings_fn()
    t0 = time.perf_counter()
    deadline = t0 + max(5.0, float(settings.TOTAL_BUDGET_S))
    now_dt = datetime.now(timezone.utc)
    today = now_dt.date()

    user_message = str(state.get("cache_lookup_query") or state.get("message") or "")
    first_call = tool_calls[0]
    base_query = str((first_call.get("args") or {}).get("query") or user_message).strip()
    meta = first_call.get("meta") if isinstance(first_call.get("meta"), dict) else {}

    target = detect_target_period(
        user_message,
        today,
        llm_time_sensitivity=meta.get("time_sensitivity"),
        llm_target_period=meta.get("target_period"),
    )
    speed = classify_speed(user_message, llm_speed=meta.get("time_sensitivity"))
    is_research_query = bool(meta.get("is_research_query", False))

    max_searches = max(1, int(settings.MAX_SEARCHES))
    max_fetches = max(0, int(settings.MAX_FETCHES))
    max_rounds = max(1, int(settings.MAX_ROUNDS))
    max_results_per_search = max(1, int(settings.MAX_RESULTS_PER_SEARCH))
    max_chars_per_result = max(200, int(settings.MAX_CHARS_PER_RESULT))
    search_timeout = max(2.0, float(settings.SEARCH_TIMEOUT_S))
    fetch_timeout = max(2.0, float(settings.FETCH_TIMEOUT_S))
    search_output_cap = max(16000, max_results_per_search * (max_chars_per_result + 400))

    allow_full_loop, daily_count = await consume_quota_fn(
        state.get("user_id"),
        daily_cap=int(settings.RESEARCH_DAILY_CAP_PER_USER),
    )
    if not allow_full_loop:
        logger.info(
            "research_daily_cap_reached user=%s count=%d cap=%d — falling back to single search",
            state.get("user_id"),
            daily_count,
            int(settings.RESEARCH_DAILY_CAP_PER_USER),
        )
        max_searches, max_rounds = 1, 1

    ttl_map = {
        "fast": int(settings.SEARCH_CACHE_TTL_FAST_S),
        "slow": int(settings.SEARCH_CACHE_TTL_SLOW_S),
    }
    search_ttl_sec = ttl_map.get(speed, int(settings.SEARCH_CACHE_TTL_MEDIUM_S))

    allowed_providers_csv = await get_allowed_providers_fn(
        settings.SEARCH_PROVIDER_ORDER,
        monthly_budget=int(settings.SEARCH_MONTHLY_BUDGET),
    )
    search_objective = (
        f"Answer the user question accurately using the newest authoritative sources: {user_message[:300]}. "
        "Rank primary/official and reputable news pages first; exclude forums, social posts, and stale tickers."
    )

    needs_full_loop = target.is_time_sensitive or is_research_query or bool(RESEARCH_HINT_RE.search(user_message))
    round1_budget = max(1, max_searches - 1) if (needs_full_loop and max_rounds >= 2 and max_searches >= 3) else max_searches
    round1_queries = build_research_queries(
        user_message,
        base_query,
        target,
        speed,
        today,
        is_research_query=is_research_query,
        max_queries=min(4, round1_budget),
    )

    all_raw_results: list[dict[str, Any]] = []
    query_logs: list[dict[str, Any]] = []
    failures: list[str] = []
    succeeded_tools: list[str] = []
    fetched_urls: list[str] = []
    total_credits = searches_used = 0
    seen_queries: set[str] = set()

    def _select(raw_items: list[dict[str, Any]]) -> Any:
        return pick_best_rung(
            raw_items,
            target,
            today,
            speed=speed,
            max_items=max_results_per_search,
            low_priority_domains=settings.RESEARCH_LOW_PRIORITY_DOMAINS,
            deny_domains=settings.RESEARCH_DENY_DOMAINS,
            topic_query=user_message,
        )

    async def _exec_one_search(
        q_spec: dict[str, str],
        *,
        search_depth: str,
        start_date: str = "",
        end_date: str = "",
    ) -> list[dict[str, Any]]:
        nonlocal total_credits
        q_text = q_spec["query"]
        remaining = deadline - time.perf_counter()
        if remaining <= 0.5:
            failures.append(f"budget_exceeded:{q_text}")
            return []
        emit_status(writer, f"Searching: {q_text}", stage="search")
        call_args: dict[str, Any] = {
            "query": q_text,
            "max_results": max_results_per_search,
            "max_chars": max_chars_per_result,
            "topic": q_spec.get("topic", ""),
            "time_range": q_spec.get("time_range", ""),
            "search_depth": search_depth,
            "objective": search_objective,
            "prefer_official": q_spec.get("angle") == "official",
            "allowed_providers": allowed_providers_csv,
            **({"start_date": start_date} if start_date else {}),
            **({"end_date": end_date} if end_date else {}),
        }
        q_t0 = time.perf_counter()
        try:
            raw_out = await asyncio.wait_for(
                execute_tool_fn(
                    "search__web_search",
                    call_args,
                    owner_id=state["user_id"],
                    db=state.get("db"),
                    injection_detector=svc.injection_detector,
                    secret_detector=svc.secret_scanner_detector,
                    max_output_chars=search_output_cap,
                    ttl_override_sec=search_ttl_sec,
                ),
                timeout=min(search_timeout, remaining),
            )
            q_ms = int((time.perf_counter() - q_t0) * 1000)
            if "[TOOL OUTPUT BLOCKED" in raw_out:
                failures.append(f"firewall_blocked:{q_text}")
                query_logs.append({"query": q_text, "depth": search_depth, "count": 0, "latency_ms": q_ms, "credits": 0, "error": "blocked"})
                return []
            parsed = unwrap_tool_json(raw_out)
            items = list(parsed.get("results") or []) if parsed else []
            provider = str(parsed.get("provider") or "tavily").lower() if parsed else "unknown"
            credits = int(parsed.get("credits_used", 2 if search_depth == "advanced" else 1)) if parsed else 0
            total_credits += credits
            if credits > 0:
                await record_credits_fn(provider, credits, monthly_budget=int(settings.SEARCH_MONTHLY_BUDGET))
            if items:
                succeeded_tools.append("search__web_search")
            query_logs.append({
                "query": q_text,
                "angle": q_spec.get("angle", ""),
                "provider": provider,
                "depth": search_depth,
                "topic": call_args["topic"],
                "time_range": call_args["time_range"],
                "start_date": start_date,
                "end_date": end_date,
                "count": len(items),
                "latency_ms": q_ms,
                "credits": credits,
            })
            return items
        except Exception as exc:
            q_ms = int((time.perf_counter() - q_t0) * 1000)
            err = f"{type(exc).__name__}: {re.sub(r'\\s+', ' ', str(exc)).strip()[:120]}"
            logger.warning("Research search failed for %r (%s)", q_text, err)
            failures.append(f"search_error:{q_text}:{type(exc).__name__}")
            query_logs.append({"query": q_text, "depth": search_depth, "count": 0, "latency_ms": q_ms, "credits": 0, "error": err})
            return []

    # Round 1: parallel basic searches
    for q in round1_queries:
        seen_queries.add(q["query"].lower())
    searches_used += len(round1_queries)
    for batch in await asyncio.gather(
        *[_exec_one_search(q, search_depth=settings.RESEARCH_DEFAULT_SEARCH_DEPTH) for q in round1_queries]
    ):
        all_raw_results.extend(batch)
    selection = _select(all_raw_results)

    # Round 2A: recency ladder retry if time-sensitive and Rung 1 is empty
    if (
        target.is_time_sensitive
        and (selection.best_rung is None or selection.best_rung > 1)
        and max_rounds >= 2
        and searches_used < max_searches
        and (deadline - time.perf_counter()) > 2.5
    ):
        core = clean_core_topic(base_query or user_message)
        prev_start, prev_end = previous_calendar_month_bounds(today)
        retry_windows = (
            (f"{core} {calendar.month_name[prev_start.month]} {prev_start.year}", "", prev_start.isoformat(), prev_end.isoformat()),
            (f"{core} recent {today.year}", "", (today - timedelta(days=92)).isoformat(), today.isoformat()),
            (f"{core} {today.year}", "year", "", ""),
        )
        for retry_q, retry_range, s_dt, e_dt in retry_windows:
            if searches_used >= max_searches or (deadline - time.perf_counter()) <= 2.0:
                break
            searches_used += 1
            retry_items = await _exec_one_search(
                {"query": retry_q, "angle": "ladder_retry", "topic": "general", "time_range": retry_range},
                search_depth=settings.RESEARCH_RETRY_SEARCH_DEPTH,
                start_date=s_dt,
                end_date=e_dt,
            )
            if retry_items:
                all_raw_results.extend(retry_items)
                selection = _select(all_raw_results)
                if selection.best_rung is not None and selection.best_rung <= 2:
                    break

    # Round 2B: entity follow-up when Rung 1 succeeded and budget allows
    elif (
        needs_full_loop
        and max_rounds >= 2
        and searches_used < max_searches
        and selection.selected
        and (deadline - time.perf_counter()) > 3.0
    ):
        core = clean_core_topic(base_query or user_message)
        if followup := build_followup_query(core, selection.selected, target, today, seen_queries):
            searches_used += 1
            seen_queries.add(followup["query"].lower())
            if fu_items := await _exec_one_search(followup, search_depth=settings.RESEARCH_DEFAULT_SEARCH_DEPTH):
                all_raw_results.extend(fu_items)
                selection = _select(all_raw_results)

    for item in selection.selected:
        item.setdefault("basis", "snippet")

    # Selective page reads (top 2-4 official/high-score URLs)
    if (
        max_fetches > 0
        and selection.selected
        and should_fetch_pages(user_message, selection.selected)
        and (deadline - time.perf_counter()) > 2.5
    ):
        fetch_candidates = sorted(
            [s for s in selection.selected if str(s.get("url") or "").startswith(("http://", "https://")) and not s.get("low_priority")],
            key=lambda x: (1 if x.get("is_official") else 0, float(x.get("score") or 0.0)),
            reverse=True,
        )[: min(max_fetches, 4)]

        async def _fetch_one(src: dict[str, Any]) -> None:
            url = str(src["url"])
            domain = str(src.get("domain") or "") or extract_domain(url)
            remaining = deadline - time.perf_counter()
            if remaining <= 1.0:
                return
            emit_status(writer, f"Reading: {domain or url}", stage="fetch")
            try:
                raw_page = await asyncio.wait_for(
                    execute_tool_fn(
                        "fetch__get_page",
                        {"url": url},
                        owner_id=state["user_id"],
                        db=state.get("db"),
                        injection_detector=svc.injection_detector,
                        secret_detector=svc.secret_scanner_detector,
                        max_output_chars=int(settings.MAX_CHARS_PER_FETCHED_PAGE) + 600,
                    ),
                    timeout=min(fetch_timeout, remaining),
                )
                if "[TOOL OUTPUT BLOCKED" in raw_page:
                    failures.append(f"fetch_blocked:{domain}")
                    return
                page_text = str((unwrap_tool_json(raw_page) or {}).get("content") or "").strip()
                if len(page_text) >= 200:
                    src["content"] = page_text[: int(settings.MAX_CHARS_PER_FETCHED_PAGE)]
                    src["basis"] = "fetched page"
                    fetched_urls.append(url)
                    succeeded_tools.append("fetch__get_page")
            except Exception as exc:
                logger.warning("Research page fetch failed for %s (%s: %s)", url, type(exc).__name__, str(exc)[:120])
                failures.append(f"fetch_error:{domain}:{type(exc).__name__}")

        if fetch_candidates:
            await asyncio.gather(*[_fetch_one(src) for src in fetch_candidates])

    total_latency_ms = int((time.perf_counter() - t0) * 1000)
    logger.info(
        "research_pipeline %s",
        json.dumps(
            {
                "target_period": target.label,
                "target_kind": target.kind,
                "speed": speed,
                "queries": query_logs,
                "searches_used": searches_used,
                "total_credits_used": total_credits,
                "selected_rung": selection.best_rung,
                "freshness_status": selection.freshness_status,
                "newest_source_date": selection.newest_source_date,
                "selected_count": len(selection.selected),
                "dropped_count": selection.dropped_count,
                "fetched_urls": fetched_urls,
                "failures": failures,
                "total_latency_ms": total_latency_ms,
            },
            ensure_ascii=False,
        ),
    )

    if not succeeded_tools or not selection.selected:
        reason_label = (
            "Live web search is temporarily unavailable or timed out."
            if failures
            else "Live web search returned no matching results."
        )
        cached_fallback = find_newest_cached_search_fn(base_query)
        if cached_fallback is not None:
            cached_date, cached_wrapped = cached_fallback
            system_note = (
                f"[LIVE WEB SEARCH UNAVAILABLE | Today's Date: {format_display_date(today)}]\n"
                f"Live search failed or all providers are currently unavailable ({'; '.join(failures[:3]) or 'no results'}). "
                "Do NOT answer from memory. State plainly that live web search is currently unavailable, "
                f"and you may summarize ONLY the cached search result below clearly labeled with its date ({cached_date}):\n\n"
                + cached_wrapped[:4000]
            )
        else:
            system_note = (
                f"[LIVE WEB SEARCH UNAVAILABLE | Today's Date: {format_display_date(today)}]\n"
                f"{reason_label} ({'; '.join(failures[:3]) or '0 results'}). "
                "CRITICAL: Do NOT guess or answer from memory. State plainly in 1-2 short sentences that live web search "
                "is unavailable or returned no results right now, and suggest where to check directly."
            )
        return await build_unavailable_tool_fallback(
            state,
            writer,
            status_message=f"{reason_label} Answering without live results…",
            system_note=system_note,
        )

    succeeded_names = ", ".join(sorted(set(succeeded_tools)))
    emit_tool_telemetry(writer, state, cache_type="fetch", cache_source=f"Live MCP ({succeeded_names})")

    context_block = build_bounded_research_context(
        selection,
        now_dt,
        max_context_chars=int(settings.MAX_CONTEXT_CHARS),
    )
    history = list(state.get("history", []))
    history.append(SystemMessage(content=context_block))
    return {
        "history": history,
        "skip_cache": True,
        "used_live_mcp": True,
        "fetch_reason": f"Live MCP tool ({succeeded_names}) fetched real-time web data.",
        "retrieved_sources": [
            {
                "title": str(s.get("title") or ""),
                "url": str(s.get("url") or ""),
                "domain": str(s.get("domain") or ""),
                "display_date": str(s.get("display_date") or "date not shown"),
                "basis": str(s.get("basis") or "snippet"),
                "content": str(s.get("content") or ""),
            }
            for s in selection.selected
        ],
        "freshness_status": selection.freshness_status,
        "newest_source_date": selection.newest_source_date,
        "research_is_time_sensitive": target.is_time_sensitive,
        "research_server_date": format_display_date(today),
        "research_stats": {
            "searches_used": searches_used,
            "total_credits_used": total_credits,
            "selected_rung": selection.best_rung,
            "fetched_count": len(fetched_urls),
            "failures_count": len(failures),
            "total_latency_ms": total_latency_ms,
        },
    }
