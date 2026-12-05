"""Contextual follow-up query rewriting for cache-compatible Short-Term Memory."""

from __future__ import annotations

import asyncio
import logging
import re

from langchain_core.messages import BaseMessage, HumanMessage

from app.chatbot.prompts import STM_REWRITE_PROMPT_TEMPLATE
from app.config.settings import get_settings
from app.llm.registry import get_chat_model, get_memory_helper_candidates, get_quota_router
from app.services.memory.redis_store import format_memory_summary_block
from app.services.memory.schemas import (
    MemorySummaryPayload,
    RewriteResult,
    _RewriteOutputSchema,
    _invoke_structured_or_json,
)
from app.services.memory.window import truncate_to_token_budget
from app.services.token_service import count_tokens

logger = logging.getLogger(__name__)

_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_CONTEXTUAL_CUE_RE = re.compile(
    r"(?:"
    r"\b(?:it|its|that|this|these|those|them|they|he|she|above|previous|earlier|last|"
    r"second|third|first|next|step\s*\d+|point\s*\d+|bullet\s*\d+|option\s*[a-z0-9]|"
    r"continue|elaborate|expand|shorten|shorter|simplify|rewrite|rephrase|summarize|"
    r"in\s+detail|in\s+details|more\s+detail|more\s+details|give\s+(?:an\s+)?example|"
    r"in\s+hinglish|in\s+hindi|in\s+english|translate|compare\s+(?:it|that|this)|"
    r"what\s+about|how\s+about|why\s+did|do\s+the\s+same|fix\s+(?:it|that|this)|"
    r"update\s+(?:it|that|this)|change\s+(?:it|that|this)|fetch\s+(?:it|that)|again|"
    r"iska|uska|isme|usme|yeh|ye|woh|wo|isko|usko|isey|usey|upar|pichla|pichle|aage|batao)\b"
    r"|(?:इसके|उसके|इसमें|उसमें|यह|वह|इसे|उसे|ऊपर|पिछले|आगे|विस्तार)"
    r")",
    re.IGNORECASE,
)

_REPLY_SPECIFIC_RE = re.compile(
    r"\b(?:make\s+(?:it|that|this|point\s*\d+|step\s*\d+|the\s+(?:first|second|third|last)\s+\w+)\s+(?:shorter|longer|simpler|clearer|more\s+\w+)|"
    r"shorten|rewrite\s+(?:the\s+)?(?:above|previous|last)|remove\s+the\s+last|"
    r"continue\s+(?:the\s+code|from\s+where)|do\s+the\s+same|"
    r"what\s+(?:is|are|was|were)\s+(?:my|our)\b|"
    r"(?:my|our)\s+current\b|"
    r"what\s+did\s+i\s+(?:say|tell|set|mention)|remind\s+me\s+(?:what|of\s+my)|"
    r"mera\s+current|meri\s+current)\b",
    re.IGNORECASE,
)


def needs_contextual_rewrite(message: str, prior_count: int) -> bool:
    """Fast <1ms deterministic pre-filter to decide whether a prompt needs contextual rewriting."""
    if prior_count <= 0:
        return False
    clean = (message or "").strip()
    if not clean:
        return False
    if _REPLY_SPECIFIC_RE.search(clean):
        return True
    if _URL_RE.search(clean) and not _CONTEXTUAL_CUE_RE.search(clean):
        return False
    words = clean.split()
    if len(words) < 12:
        return True
    if _REPLY_SPECIFIC_RE.search(clean):
        return True
    return bool(_CONTEXTUAL_CUE_RE.search(clean))


async def rewrite_followup_query(
    message: str,
    summary: MemorySummaryPayload | None,
    recent_messages: list[BaseMessage],
    *,
    active_model: str | None = None,
) -> RewriteResult:
    """Condense a context-dependent follow-up into a standalone query using the 250K TPM helper chain."""
    settings = get_settings()
    is_reply_specific = bool(_REPLY_SPECIFIC_RE.search(message or ""))
    if is_reply_specific:
        return RewriteResult(
            needs_context=True,
            standalone_query=message,
            cacheable=False,
            rewritten=False,
            reason="reply_specific",
        )
    candidates = get_memory_helper_candidates(
        exclude_model=active_model,
        estimated_tokens=int(getattr(settings, "STM_REWRITE_MAX_INPUT_TOKENS", 5000)),
    )
    if not candidates:
        return RewriteResult(
            needs_context=True,
            standalone_query=message,
            cacheable=not is_reply_specific,
            rewritten=False,
            reason="no_helper_available",
        )

    max_in = max(500, int(getattr(settings, "STM_REWRITE_MAX_INPUT_TOKENS", 5000)))
    timeout_sec = max(1.0, float(getattr(settings, "STM_REWRITE_TIMEOUT_SEC", 4.0)))

    summary_text, _ = format_memory_summary_block(summary)
    summary_excerpt = truncate_to_token_budget(summary_text, min(2000, max_in // 2)) if summary_text else ""
    recent_slice = recent_messages[-8:]
    transcript_lines: list[str] = []
    for msg in recent_slice:
        role = "User" if isinstance(msg, HumanMessage) else "Assistant"
        transcript_lines.append(f"{role}: {truncate_to_token_budget(str(msg.content), 450)}")
    transcript = truncate_to_token_budget("\n".join(transcript_lines), max(400, max_in - count_tokens(summary_excerpt) - 350))

    prompt = STM_REWRITE_PROMPT_TEMPLATE.format(
        summary_excerpt=summary_excerpt,
        transcript=transcript,
        message=message,
    )

    router = get_quota_router()
    in_est = count_tokens(prompt)
    last_timed_out = False

    for prov, mod in candidates[:3]:
        try:
            llm = get_chat_model(prov, mod, streaming=False)
            router.record_request(prov, mod)
            parsed, out_tok = await _invoke_structured_or_json(llm, prompt, _RewriteOutputSchema, timeout_sec)
            router.record_tokens(prov, mod, in_est + out_tok)

            if not parsed:
                continue
            needs_ctx = bool(parsed.get("needs_context", True))
            standalone = str(parsed.get("standalone_query") or message).strip() or message
            max_out = max(40, int(getattr(settings, "STM_REWRITE_MAX_OUTPUT_TOKENS", 200)))
            standalone = truncate_to_token_budget(standalone, max_out)
            cacheable = bool(parsed.get("cacheable", True)) and not is_reply_specific
            return RewriteResult(
                needs_context=needs_ctx,
                standalone_query=standalone if needs_ctx else message,
                cacheable=cacheable,
                rewritten=needs_ctx and standalone.lower() != message.strip().lower(),
                helper_model=mod,
                timed_out=False,
                reason="condensed" if needs_ctx else "standalone",
            )
        except asyncio.TimeoutError:
            last_timed_out = True
            logger.warning("STM contextual rewrite timed out after %.1fs on %s:%s", timeout_sec, prov, mod)
        except Exception as exc:
            logger.warning("STM contextual rewrite failed on %s:%s (%s)", prov, mod, type(exc).__name__)

    return RewriteResult(
        needs_context=True,
        standalone_query=message,
        cacheable=False,
        rewritten=False,
        timed_out=last_timed_out,
        reason="rewrite_timeout" if last_timed_out else "rewrite_fallback",
    )
