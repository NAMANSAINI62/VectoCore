"""Autonomous MCP tool routing (explicit URL detection + structured LLM web-search decision)."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
import re
from typing import Any, Callable, Literal

from langchain_core.messages import HumanMessage
from pydantic import BaseModel, Field

from app.chatbot.freshness import detect_target_period
from app.chatbot.prompts import TOOL_ROUTING_PROMPT_TEMPLATE
from app.config.settings import get_settings
from app.guardrails.tools import MAX_TOOL_CALLS_PER_REQUEST
from app.llm.registry import get_chat_model, get_memory_helper_candidates, get_quota_router
from app.services.token_service import count_tokens

logger = logging.getLogger(__name__)

_URL_RE = re.compile(r"https?://[^\s<>\"']+")
_PERSONAL_PROJECT_RE = re.compile(
    r"\b(?:my|our|this\s+(?:app|project|repo|codebase|chat|conversation)|"
    r"ttl|rate\s+limit|cache\s+ttl|config|configuration|earlier\s+message|previous\s+reply|"
    r"above\s+code|my\s+code|our\s+service|my\s+preference)\b",
    re.IGNORECASE,
)


def is_personal_or_project_query(message: str) -> bool:
    """Return True when the prompt refers to the user's own project, config, or prior chat turns."""
    return bool(_PERSONAL_PROJECT_RE.search(message or ""))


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
    time_sensitivity: Literal["fast", "medium", "slow", "timeless"] = Field(
        default="timeless",
        description=(
            "fast (news, scores, prices, weather, outages, live events), "
            "medium (releases, launches, movies, versions, company/policy updates), "
            "slow (laws, regulations, standards, research papers), or "
            "timeless (definitions, concepts, history)."
        ),
    )
    target_period: str = Field(
        default="",
        description="Explicit period if named (e.g. '2026-12', '2026', '2027', '2019'), 'latest' for current info, or '' if timeless.",
    )
    is_research_query: bool = Field(
        default=False,
        description="True for multi-part research, comparisons, lists, or time-sensitive news/updates; False for simple single-fact queries.",
    )


def detect_live_tool_calls(message: str) -> list[dict[str, Any]]:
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
    get_settings_fn: Callable[[], Any] = get_settings,
    get_memory_helper_candidates_fn: Callable[..., list[tuple[str, str]]] = get_memory_helper_candidates,
    get_chat_model_fn: Callable[..., Any] = get_chat_model,
    get_quota_router_fn: Callable[[], Any] = get_quota_router,
) -> list[dict[str, Any]]:
    """Autonomously decide whether a prompt requires live MCP web search using structured LLM output."""
    from app.mcp.config import get_mcp_settings

    if not get_mcp_settings().MCP_ENABLED:
        return []

    url_calls = detect_live_tool_calls(message)
    if url_calls:
        return url_calls

    clean_msg = (message or "").strip()
    if not clean_msg:
        return []

    raw_candidates = get_memory_helper_candidates_fn(exclude_model=active_model, estimated_tokens=800)
    router_candidates: list[tuple[str, str]] = []
    seen_providers: set[str] = set()
    for prov, mod in raw_candidates:
        if prov not in seen_providers:
            router_candidates.append((prov, mod))
            seen_providers.add(prov)

    _s = get_settings_fn()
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

    router = get_quota_router_fn()
    any_llm_succeeded = False
    for prov, mod in router_candidates[:4]:
        try:
            llm = get_chat_model_fn(prov, mod, streaming=False)
            structured_llm = llm.with_structured_output(ToolRoutingDecision)
            router.record_request(prov, mod)
            decision = await asyncio.wait_for(
                structured_llm.ainvoke([HumanMessage(content=router_prompt)]),
                timeout=6.0,
            )
            router.record_tokens(prov, mod, count_tokens(router_prompt) + 60)
            any_llm_succeeded = True
            if getattr(decision, "use_web_search", False):
                query = (getattr(decision, "search_query", "") or clean_msg).strip()[:200]
                meta = {
                    "time_sensitivity": str(getattr(decision, "time_sensitivity", "") or ""),
                    "target_period": str(getattr(decision, "target_period", "") or ""),
                    "is_research_query": bool(getattr(decision, "is_research_query", False)),
                }
                return [{"name": "search__web_search", "args": {"query": query}, "meta": meta}]
            # Condition 3 guard: if LLM returned False on an obvious time-sensitive external query, recover via freshness detector
            if (
                not is_personal_or_project_query(clean_msg)
                and detect_target_period(clean_msg, datetime.now(timezone.utc).date()).kind == "latest"
            ):
                return [{"name": "search__web_search", "args": {"query": clean_msg[:200]}}]
            return []
        except Exception as exc:
            logger.warning("Autonomous tool routing failed on %s:%s (%s: %s)", prov, mod, type(exc).__name__, str(exc)[:120])

    # Fallback when all router helper models timed out / errored
    if (
        not any_llm_succeeded
        and not is_personal_or_project_query(clean_msg)
        and detect_target_period(clean_msg, datetime.now(timezone.utc).date()).is_time_sensitive
    ):
        return [{"name": "search__web_search", "args": {"query": clean_msg[:200]}}]
    return []
