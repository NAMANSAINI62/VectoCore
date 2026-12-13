"""LLM generation node: intent-aware routing, quota failover, language validation, output guardrails."""

from __future__ import annotations

import asyncio
import re
from typing import Any

from langchain_core.callbacks import UsageMetadataCallbackHandler
from langchain_core.messages import SystemMessage
from langchain_core.output_parsers import StrOutputParser
from langgraph.config import get_stream_writer

from app.chatbot.postprocess import postprocess_research_response
from app.chatbot.prompts import TIER_RESPONSE_POLICIES
from app.chatbot.state import ChatState
from app.config.settings import get_settings
from app.guardrails.schemas import Decision
from app.guardrails.service import get_guardrails_service
from app.llm.registry import (
    build_fallback_candidates,
    get_chat_model,
    get_model_label,
    get_quota_router,
    resolve_effective_tier,
    select_best_model_candidate,
)
from app.services.language_service import detect_input_language
from app.services.token_service import count_tokens

settings = get_settings()


def validate_generated_response_language(text: str, effective_response_language: str) -> bool:
    """Validate response language compliance using lingua-py instead of manual Unicode script regexes."""
    content = (text or "").strip()
    if not content:
        return False

    eff = (effective_response_language or "English").strip()
    if "+" in eff:
        return True

    alpha_count = sum(1 for ch in content if ch.isalpha())
    if alpha_count < 20:
        return True

    detected = detect_input_language(content)
    if eff == "English":
        return detected in ("English", "Hinglish")
    if eff == "Hinglish":
        return detected in ("Hinglish", "English")
    if len(content) < 25:
        return True
    return detected.lower() == eff.lower()


def _is_failover_error(exc: Exception) -> tuple[bool, bool]:
    """Return (should_failover, is_daily_quota) for transient rate-limit, payload-size, or provider errors."""
    name = type(exc).__name__.lower()
    text = str(exc).lower()
    is_rate = (
        "ratelimit" in name
        or "toomanyrequests" in name
        or "resourceexhausted" in name
        or "429" in text
        or "rate limit" in text
        or "tokens per minute" in text
        or "quota" in text
    )
    is_unavailable = (
        is_rate
        or "apierror" in name
        or "internalservererror" in name
        or "serviceunavailable" in name
        or "deadlineexceeded" in name
        or "timeout" in name
        or "empty response" in text
        or "500" in text
        or "502" in text
        or "503" in text
        or "504" in text
        or "413" in text
        or "request too large" in text
    )
    is_daily = "per-day" in text or "per day" in text or "daily" in text or "rpd" in text
    return is_unavailable, is_daily


def _describe_prompt_activity(message: str, model_label: str, input_lang: str, eff_lang: str) -> str:
    """Build a concise, prompt-aware Claude-style status line from real request context."""
    low = (message or "").lower()
    if any(k in low for k in ("code", "python", "sql", "typescript", "debug", "error", "bug", "function", "example")):
        return f"Analyzing code patterns & examples with {model_label}…"
    if any(k in low for k in ("compare", "difference", "vs ", "architecture", "deep", "step by step", "detail", "research", "tradeoff")):
        return f"Deep-diving & structuring analysis with {model_label}…"
    if input_lang not in ("English", "") or eff_lang not in ("English", ""):
        return f"Translating {input_lang} nuance into {eff_lang} with {model_label}…"
    return f"Thinking & drafting response with {model_label}…"


_CITATION_ARTIFACT_RE = re.compile(
    r"\s*\[\[?\s*No citation available\s*\]?\]",
    re.IGNORECASE,
)
_UNTRUSTED_WRAPPER_BLOCK_RE = re.compile(
    r"<untrusted_[a-z0-9_]*[^>]*>.*?</untrusted_[a-z0-9_]*>\s*",
    re.IGNORECASE | re.DOTALL,
)
_ORPHAN_UNTRUSTED_TAG_RE = re.compile(
    r"</?untrusted_[a-z0-9_]*[^>]*>\s*",
    re.IGNORECASE,
)
_ECHOED_MCP_PROMPT_BLOCK_RE = re.compile(
    r"\[LIVE\s+(?:MCP\s+TOOL\s+RESULTS|WEB\s+SEARCH\s+UNAVAILABLE)[^\n]*\].*?"
    r"(?:</untrusted_[a-z0-9_]*>\s*)+",
    re.IGNORECASE | re.DOTALL,
)
_ECHOED_MCP_HEADER_LINES_RE = re.compile(
    r"(?:^|\n)\s*(?:\[LIVE\s+(?:MCP\s+TOOL\s+RESULTS|WEB\s+SEARCH\s+UNAVAILABLE)[^\n]*\]"
    r"|FRESHNESS_STATUS\s*:[^\n]*"
    r"|NEWEST_SOURCE_DATE\s*:[^\n]*"
    r"|CRITICAL\s*:\s*Live\s+web\s+results\s+are\s+ALREADY\s+provided[^\n]*)\s*",
    re.IGNORECASE,
)
_SIMULATED_TOOL_PREAMBLE_RE = re.compile(
    r"^\s*(?:I(?:'ll| will| am going to)\s+(?:search|look\s+up|check|research|fetch)[^\n]*\n+)?"
    r"(?:\s*(?:(?:\[S\d+\]\s*)?(?:web_search|web_fetch|fetch_url|search)\s*:[^\n]*\n+"
    r"|[a-z0-9-]+(?:\.[a-z0-9-]+)+\s*:[^\n]*\n+))+",
    re.IGNORECASE,
)
_SIMULATED_TRANSITION_RE = re.compile(
    r"^\s*Based\s+on\s+the\s+(?:retrieved|search)\s+(?:sources|results)[^.\n]*\.\s*",
    re.IGNORECASE,
)
_UNTRUSTED_HEADER_LINE_RE = re.compile(
    r"^\[UNTRUSTED DATA ONLY[^\n]*\]\s*(?:\{.*?\}\s*)?",
    re.IGNORECASE | re.DOTALL,
)
_COVERAGE_REPORT_RE = re.compile(
    r"\n*(?:#{1,4}\s*)?(?:\*\*)?Coverage Report(?:\*\*)?\s*\n.*?(?=\n*(?:#{1,4}\s*)?(?:\*\*)?(?:Sources|Source List)(?:\*\*)?\b|\Z)",
    re.IGNORECASE | re.DOTALL,
)


def _sanitize_model_artifacts(text: str, *, used_live_mcp: bool = False) -> str:
    """Strip echoed tool-wrapper blocks, simulated tool-call preambles, and leaked citation placeholders."""
    if not text:
        return text
    cleaned = _ECHOED_MCP_PROMPT_BLOCK_RE.sub("\n", text)
    cleaned = _UNTRUSTED_WRAPPER_BLOCK_RE.sub("", cleaned)
    cleaned = _ORPHAN_UNTRUSTED_TAG_RE.sub("", cleaned)
    cleaned = _ECHOED_MCP_HEADER_LINES_RE.sub("\n", cleaned)
    cleaned = _UNTRUSTED_HEADER_LINE_RE.sub("", cleaned).strip()
    cleaned = _SIMULATED_TOOL_PREAMBLE_RE.sub("", cleaned).strip()
    cleaned = _SIMULATED_TRANSITION_RE.sub("", cleaned).strip()
    cleaned = _COVERAGE_REPORT_RE.sub("\n\n", cleaned).strip()
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    if used_live_mcp:
        return cleaned
    cleaned = _CITATION_ARTIFACT_RE.sub("", cleaned)
    return re.sub(r"[ \t]+([.,;:!?])", r"\1", cleaned).strip()


def build_tier_response_policy(tier: str) -> str:
    """Return the system prompt depth policy for the active tier."""
    return TIER_RESPONSE_POLICIES.get(tier, TIER_RESPONSE_POLICIES["balanced"])


async def generate_response(state: ChatState) -> dict[str, Any]:
    """Buffer complete LLM generation with intent-aware dynamic routing and failover."""
    requested_provider = state["provider"]
    requested_model = state["model"]
    history_items = state.get("history", [])
    history_len = len(history_items)
    router = get_quota_router()
    tier, intent_label = resolve_effective_tier(
        requested_provider,
        requested_model,
        message=state["message"],
        history_len=history_len,
    )
    require_memory = bool(state.get("memory_active", False))
    estimated_tokens = int(state.get("memory_tokens", 0)) + count_tokens(state["message"]) + 400
    best_provider, best_model, proactive_reason = select_best_model_candidate(
        requested_provider,
        requested_model,
        message=state["message"],
        history_len=history_len,
        require_memory=require_memory,
        estimated_tokens=estimated_tokens,
    )

    raw_candidates = build_fallback_candidates(
        requested_provider,
        requested_model,
        message=state["message"],
        history_len=history_len,
        require_memory=require_memory,
    )
    ordered_candidates = [(best_provider, best_model)] + [
        (opt.provider, opt.id)
        for opt in raw_candidates
        if (opt.provider, opt.id) != (best_provider, best_model)
    ]
    if not ordered_candidates:
        ordered_candidates = [(requested_provider, requested_model)]

    usage_handler = UsageMetadataCallbackHandler()
    eff_lang = state.get("effective_response_language", "English")
    in_lang = state.get("input_language", "English")
    writer = get_stream_writer()

    active_provider = best_provider
    active_model = best_model
    switched_from: str | None = (
        get_model_label(requested_model)
        if (best_provider, best_model) != (requested_provider, requested_model)
        else None
    )
    switch_reason: str | None = proactive_reason

    if switched_from:
        reason_suffix = proactive_reason or f"{intent_label} ({tier} tier)"
        writer({
            "event": "status.update",
            "data": {
                "stage": "model_switch",
                "message": f"Switching to {get_model_label(best_model)} ({reason_suffix})…",
                "switched_from": switched_from,
                "active_model": get_model_label(best_model),
            },
        })

    raw_history = state.get("history", [])
    system_blocks = [str(m.content) for m in raw_history if isinstance(m, SystemMessage) and str(m.content).strip()]
    mem_summary_block = (state.get("memory_summary_block") or "").strip()
    if mem_summary_block:
        system_blocks.append(mem_summary_block)
    clean_history = [m for m in raw_history if not isinstance(m, SystemMessage)]
    if mem_summary_block or clean_history:
        system_blocks.append(
            "MEMORY RELEVANCE POLICY: Prior conversation memory and user project facts are provided strictly for "
            "questions that explicitly ask about or depend on earlier turns. If the user's current question is a "
            "standalone general, technical, or factual topic (such as explaining a technology or writing generic code), "
            "answer ONLY the current question cleanly without injecting unrelated prior project names, budgets, SLAs, "
            "or personal details from memory."
        )
    system_blocks.append(build_tier_response_policy(tier))
    extra_system_context = "\n\n" + "\n\n".join(system_blocks)

    full_text = ""
    last_exc: Exception | None = None
    attempts = 0
    for cand_provider, cand_model in ordered_candidates[:6]:
        attempts += 1
        model_label = get_model_label(cand_model)
        writer({
            "event": "status.update",
            "data": {
                "stage": "generating",
                "message": _describe_prompt_activity(state["message"], model_label, in_lang, eff_lang),
            },
        })
        try:
            router.record_request(cand_provider, cand_model)
            llm = get_chat_model(cand_provider, cand_model, streaming=True)
            chain = state["prompt"] | llm | StrOutputParser()
            chunks: list[str] = []
            async with asyncio.timeout(settings.OPENROUTER_TIMEOUT_SECONDS):
                async for chunk in chain.astream(
                    {
                        "history": clean_history,
                        "message": state["message"],
                        "effective_response_language": eff_lang,
                        "extra_system_context": extra_system_context,
                    },
                    config={"callbacks": [usage_handler]},
                ):
                    if chunk:
                        chunks.append(chunk)
            full_text = "".join(chunks)
            if not full_text.strip():
                raise RuntimeError(
                    f"Empty response from {cand_provider}:{cand_model} (token/reasoning exhaustion)"
                )
            active_provider = cand_provider
            active_model = cand_model
            last_exc = None
            break
        except Exception as exc:
            should_failover, is_daily = _is_failover_error(exc)
            if not should_failover or attempts >= min(6, len(ordered_candidates)):
                raise
            last_exc = exc
            err_low = str(exc).lower()
            is_overload = (
                "503" in err_low
                or "unavailable" in err_low
                or "high demand" in err_low
                or "overload" in err_low
                or "timeout" in type(exc).__name__.lower()
            )
            if is_daily:
                reason_label = "daily quota limit"
            elif is_overload:
                reason_label = "high demand — please use different models"
            else:
                reason_label = "rate limit"
            router.mark_rate_limited(cand_provider, cand_model, is_daily=is_daily, reason=reason_label)
            switched_from = switched_from or get_model_label(requested_model)
            switch_reason = reason_label
            if attempts < len(ordered_candidates):
                next_label = get_model_label(ordered_candidates[attempts][1])
                status_msg = (
                    f"{model_label} is currently experiencing high demand — switching to {next_label}…"
                    if is_overload
                    else f"{model_label} hit {reason_label} — switching to {next_label}…"
                )
                writer({
                    "event": "status.update",
                    "data": {
                        "stage": "model_switch",
                        "message": status_msg,
                    },
                })

    if last_exc is not None:
        raise last_exc

    used_live_mcp = bool(state.get("used_live_mcp", False))
    retrieved_sources = list(state.get("retrieved_sources") or [])
    research_stats = dict(state.get("research_stats") or {})
    full_text = _sanitize_model_artifacts(full_text, used_live_mcp=used_live_mcp)
    if used_live_mcp and retrieved_sources:
        full_text, research_stats = postprocess_research_response(
            full_text,
            sources=retrieved_sources,
            server_date=str(state.get("research_server_date") or ""),
            freshness_status=str(state.get("freshness_status") or "fresh"),
            newest_source_date=state.get("newest_source_date"),
            is_time_sensitive=bool(state.get("research_is_time_sensitive", False)),
            stats=research_stats,
        )
    is_valid = validate_generated_response_language(full_text, eff_lang)

    # Bounded 1-retry if LLM violated effective_response_language
    if not is_valid:
        retry_chunks: list[str] = []
        llm = get_chat_model(active_provider, active_model, streaming=True)
        chain = state["prompt"] | llm | StrOutputParser()
        correction_msg = (
            f"{state['message']}\n\n"
            f"[SYSTEM CORRECTION: Your previous response violated the required response language. "
            f"Write the complete answer strictly in {eff_lang}.]"
        )
        async for chunk in chain.astream(
            {
                "history": clean_history,
                "message": correction_msg,
                "effective_response_language": eff_lang,
                "extra_system_context": extra_system_context,
            },
            config={"callbacks": [usage_handler]},
        ):
            if chunk:
                retry_chunks.append(chunk)
        retry_text = "".join(retry_chunks)
        if retry_text.strip():
            full_text = _sanitize_model_artifacts(retry_text, used_live_mcp=used_live_mcp)
            if used_live_mcp and retrieved_sources:
                full_text, research_stats = postprocess_research_response(
                    full_text,
                    sources=retrieved_sources,
                    server_date=str(state.get("research_server_date") or ""),
                    freshness_status=str(state.get("freshness_status") or "fresh"),
                    newest_source_date=state.get("newest_source_date"),
                    is_time_sensitive=bool(state.get("research_is_time_sensitive", False)),
                    stats=research_stats,
                )
            is_valid = validate_generated_response_language(full_text, eff_lang)

    skip_cache = bool(state.get("skip_cache", False))
    output_blocked = False
    output_reason_category: str | None = None

    # Step 5: Output validation AFTER language-retry loop and BEFORE writer(content.delta) and engine.store()
    out_verdict = await get_guardrails_service().check_output(
        state["message"],
        full_text,
        user_id=state.get("user_id"),
        db=state.get("db"),
    )
    if out_verdict.effective_decision in (Decision.BLOCK, Decision.FALLBACK, Decision.REQUIRE_REVIEW):
        full_text = out_verdict.user_safe_message or "I cannot fulfill this request due to safety guidelines."
        skip_cache = True
        output_blocked = True
        output_reason_category = out_verdict.reason_category or "output_blocked"
    elif out_verdict.effective_decision == Decision.REDACT and out_verdict.redacted_content is not None:
        full_text = out_verdict.redacted_content

    defer_stream = bool(used_live_mcp and not output_blocked and settings.STRANDS_FACT_VERIFIER_ENABLED)
    if not defer_stream:
        writer({"event": "content.delta", "data": full_text})

    metadata = usage_handler.usage_metadata
    usage: dict[str, Any] = {}
    for value in metadata.values():
        if isinstance(value, dict):
            usage["input_tokens"] = value.get("input_tokens")
            usage["output_tokens"] = value.get("output_tokens")
    actual_in = usage.get("input_tokens")
    actual_out = usage.get("output_tokens")
    if isinstance(actual_in, int) or isinstance(actual_out, int):
        router.record_tokens(active_provider, active_model, int(actual_in or 0) + int(actual_out or 0))
    else:
        router.record_tokens(
            active_provider,
            active_model,
            int(state.get("memory_tokens", 0)) + count_tokens(state["message"]) + count_tokens(full_text),
        )
    return {
        "raw_answer": full_text,
        "usage": usage,
        "language_valid": is_valid,
        "skip_cache": skip_cache,
        "output_blocked": output_blocked,
        "output_reason_category": output_reason_category,
        "active_provider": active_provider,
        "active_model": active_model,
        "switched_from": switched_from,
        "switch_reason": switch_reason,
        "research_stats": research_stats,
        "pending_stream_content": defer_stream,
    }
