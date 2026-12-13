"""AWS Strands FactVerifierAgent: groundedness & citation auditor with quota failover and fail-open."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any, Callable

from strands import Agent

from app.agents.strands.evidence import build_verification_prompt, extract_compact_evidence
from app.agents.strands.model_factory import (
    MAX_VERIFIER_CANDIDATES,
    VerifierModelCandidate,
    build_strands_model,
    classify_verifier_error,
    select_verifier_candidates,
)
from app.agents.strands.schemas import FactVerificationLLMOutput, FactVerificationResult
from app.agents.strands.telemetry import start_verification_span
from app.config.settings import get_settings
from app.llm.quota_router import get_quota_router
from app.services.token_service import count_tokens

logger = logging.getLogger(__name__)

_VERIFIER_SYSTEM_PROMPT = (
    "You are VectoCore's strict FactVerifierAgent. Audit the Draft Answer strictly against the Retrieved Sources.\n"
    "Rules:\n"
    "1. Count distinct factual claims (dates, versions, prices, stats, named entities, page sections) in the draft answer.\n"
    "2. Check each claim against the Retrieved Sources ONLY.\n"
    "3. Return status='verified' if all claims are supported by the sources (set corrected_answer='', issues_found=[]).\n"
    "4. Return status='corrected' ONLY when a claim DIRECTLY CONTRADICTS a fact in the Retrieved Sources (e.g., wrong release date, wrong version number, wrong number/price, fabricated entity or URL). "
    "In that case, list the exact contradiction(s) in issues_found (max 4 short strings) and provide a clean corrected_answer that fixes ONLY those errors while keeping the original markdown structure, inline citations `[S1 \"...\"]` / `[S1-SITE \"...\"]`, and Sources section intact.\n"
    "5. NEVER use status='corrected' or delete content merely because a detail is outside a truncated snippet or phrased slightly differently — return status='partial' with corrected_answer='' instead so accurate details are never removed.\n"
    "6. Treat `[S1-SITE ...]` and `[S1-WEB ...]` as valid aliases for `[S1]` — NEVER flag `-SITE` or `-WEB` citation suffixes as an error.\n"
    "7. NEVER add a Coverage Report or meta-diagnostics, NEVER invent facts not in Retrieved Sources, and keep issues_found concise and factual."
)


_JSON_OBJECT_RE = re.compile(r"\{.*\}", re.DOTALL)


async def _invoke_strands_verifier(
    model_obj: Any,
    prompt: str,
) -> FactVerificationLLMOutput:
    """Run one zero-tool AWS Strands Agent verification call (structured output with plain-JSON fallback)."""
    agent = Agent(
        model=model_obj,
        tools=[],
        system_prompt=_VERIFIER_SYSTEM_PROMPT,
        callback_handler=None,
        name="FactVerifierAgent",
    )
    try:
        return await agent.structured_output_async(FactVerificationLLMOutput, prompt)
    except Exception as exc:
        err_low = f"{type(exc).__name__} {exc}".lower()
        if not any(k in err_low for k in ("badrequest", "json", "structuredoutput", "response_format")):
            raise
        # Fallback for OpenAI-compatible endpoints (e.g. Groq reasoning models) that reject strict json_schema mode
        json_prompt = (
            f"{prompt}\n\n"
            "Respond ONLY with a single raw JSON object matching these keys: "
            '{"status": "verified"|"corrected"|"partial", "claims_checked": int, '
            '"claims_grounded": int, "issues_found": [str], "corrected_answer": str}. '
            "No markdown fences, no commentary."
        )
        plain_agent = Agent(
            model=model_obj,
            tools=[],
            system_prompt=_VERIFIER_SYSTEM_PROMPT,
            callback_handler=None,
            name="FactVerifierAgent",
        )
        raw_result = await plain_agent.invoke_async(json_prompt)
        raw_text = str(raw_result or "").strip()
        match = _JSON_OBJECT_RE.search(raw_text)
        if not match:
            raise exc
        parsed = json.loads(match.group(0))
        return FactVerificationLLMOutput.model_validate(parsed)


async def verify_live_answer(
    *,
    user_query: str,
    draft_answer: str,
    retrieved_sources: list[dict[str, Any]] | None = None,
    history: list[Any] | None = None,
    server_date: str = "",
    timeout_sec: float | None = None,
    select_candidates_fn: Callable[..., list[VerifierModelCandidate]] = select_verifier_candidates,
    build_model_fn: Callable[[str, str], Any] = build_strands_model,
    invoke_agent_fn: Callable[[Any, str], Any] = _invoke_strands_verifier,
) -> FactVerificationResult:
    """
    Verify a live MCP / web-research answer with AWS Strands FactVerifierAgent.
    Always fails open with status='skipped' on timeout or provider exhaustion.
    """
    settings = get_settings()
    budget_sec = float(timeout_sec if timeout_sec is not None else settings.STRANDS_FACT_VERIFIER_TIMEOUT_S)
    t0 = time.perf_counter()

    if not (draft_answer or "").strip():
        return FactVerificationResult(status="skipped", reason="empty_draft")

    evidence = extract_compact_evidence(retrieved_sources, history)
    if not evidence:
        return FactVerificationResult(status="skipped", reason="no_sources_available")

    prompt = build_verification_prompt(
        user_query=user_query,
        draft_answer=draft_answer,
        evidence=evidence,
        server_date=server_date,
    )
    est_tokens = count_tokens(_VERIFIER_SYSTEM_PROMPT) + count_tokens(prompt) + 300
    candidates = select_candidates_fn(
        estimated_tokens=est_tokens,
        max_candidates=MAX_VERIFIER_CANDIDATES,
    )
    if not candidates:
        return FactVerificationResult(
            status="skipped",
            sources_checked=len(evidence),
            reason="no_verifier_models_configured",
        )

    router = get_quota_router()
    deadline = t0 + max(2.0, budget_sec)
    last_error = ""

    with start_verification_span(sources_count=len(evidence)) as span_summary:
        for cand in candidates:
            remaining = deadline - time.perf_counter()
            if remaining <= 0.75:
                last_error = "timeout_budget_exhausted"
                break
            try:
                router.record_request(cand.provider, cand.model_id)
                model_obj = build_model_fn(cand.provider, cand.model_id)
                verdict: FactVerificationLLMOutput = await asyncio.wait_for(
                    invoke_agent_fn(model_obj, prompt),
                    timeout=remaining,
                )
                router.record_tokens(cand.provider, cand.model_id, est_tokens)

                claims_checked = max(0, int(verdict.claims_checked))
                claims_grounded = max(0, min(claims_checked, int(verdict.claims_grounded))) if claims_checked > 0 else 0
                cleaned_issues = [str(i).strip()[:220] for i in (verdict.issues_found or []) if str(i).strip()][:4]
                corrected_text = (verdict.corrected_answer or "").strip() or None
                final_status = verdict.status
                if final_status == "corrected" and not corrected_text:
                    final_status = "partial" if cleaned_issues else "verified"

                latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
                return FactVerificationResult(
                    status=final_status,
                    claims_checked=claims_checked,
                    claims_grounded=claims_grounded,
                    issues_found=cleaned_issues,
                    corrected_answer=corrected_text if final_status == "corrected" else None,
                    verifier_model=cand.model_id,
                    verifier_provider=cand.provider,
                    latency_ms=latency_ms,
                    otel_trace_id=span_summary.trace_id,
                    sources_checked=len(evidence),
                )
            except Exception as exc:
                should_failover, should_cooldown, is_daily = classify_verifier_error(exc)
                last_error = f"{cand.provider}:{cand.model_id}:{type(exc).__name__}"
                logger.warning(
                    "Strands FactVerifier failed on %s:%s (%s: %s)",
                    cand.provider,
                    cand.model_id,
                    type(exc).__name__,
                    str(exc)[:140],
                )
                if should_failover:
                    if should_cooldown:
                        router.mark_rate_limited(
                            cand.provider,
                            cand.model_id,
                            is_daily=is_daily,
                            reason=f"strands_verifier:{type(exc).__name__}",
                        )
                    continue
                break

    return FactVerificationResult(
        status="skipped",
        latency_ms=max(1, int((time.perf_counter() - t0) * 1000)),
        sources_checked=len(evidence),
        reason=last_error or "verifier_unavailable",
    )
