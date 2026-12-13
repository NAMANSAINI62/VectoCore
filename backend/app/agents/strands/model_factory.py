"""Zero-cost Strands model factory wired to VectoCore's existing ModelQuotaRouter and free API keys."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.config.settings import get_settings
from app.llm.catalog import _is_provider_configured, available_models
from app.llm.quota_router import get_quota_router

MAX_VERIFIER_CANDIDATES = 3

# Ordered high-TPM / strong-JSON candidates using existing free keys only (zero Bedrock/paid creds)
_PREFERRED_VERIFIER_PAIRS: tuple[tuple[str, str], ...] = (
    ("gemini", "gemini-flash-lite-latest"),
    ("gemini", "gemini-3.5-flash-lite"),
    ("gemini", "gemini-3.1-flash-lite"),
    ("gemini", "gemini-3.1-flash-lite-preview"),
    ("gemini", "gemini-3-flash-preview"),
    ("groq", "openai/gpt-oss-120b"),
    ("groq", "openai/gpt-oss-20b"),
    ("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"),
)

_GROQ_OPENAI_BASE_URL = "https://api.groq.com/openai/v1"
_NVIDIA_OPENAI_BASE_URL = "https://integrate.api.nvidia.com/v1"


@dataclass(frozen=True)
class VerifierModelCandidate:
    provider: str
    model_id: str


def select_verifier_candidates(
    *,
    estimated_tokens: int = 1800,
    max_candidates: int = MAX_VERIFIER_CANDIDATES,
) -> list[VerifierModelCandidate]:
    """Return up to `max_candidates` healthy Strands verifier models using ModelQuotaRouter."""
    router = get_quota_router()
    configured_pairs = {
        (opt.provider, opt.id)
        for opt in available_models()
        if _is_provider_configured(opt.provider)
    }

    ordered_pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for pair in _PREFERRED_VERIFIER_PAIRS:
        if pair in configured_pairs and pair not in seen:
            ordered_pairs.append(pair)
            seen.add(pair)

    # Also allow configured Gemini/Groq/NVIDIA models not in the static preferred tuple
    for prov, mod in sorted(configured_pairs):
        if prov in ("gemini", "groq", "nvidia") and (prov, mod) not in seen:
            ordered_pairs.append((prov, mod))
            seen.add((prov, mod))

    healthy: list[VerifierModelCandidate] = []
    fallback: list[VerifierModelCandidate] = []
    for prov, mod in ordered_pairs:
        is_ok, _ = router.check_availability(prov, mod, estimated_tokens=estimated_tokens)
        cand = VerifierModelCandidate(provider=prov, model_id=mod)
        if is_ok:
            healthy.append(cand)
        else:
            fallback.append(cand)

    # Pick diverse providers first so a single provider 429 fails over cleanly across providers
    prioritized: list[VerifierModelCandidate] = []
    seen_provs: set[str] = set()
    for cand in healthy:
        if cand.provider not in seen_provs:
            prioritized.append(cand)
            seen_provs.add(cand.provider)
    for cand in healthy:
        if cand not in prioritized:
            prioritized.append(cand)
    for cand in fallback:
        if cand not in prioritized:
            prioritized.append(cand)

    return prioritized[: max(1, max_candidates)]


def build_strands_model(provider: str, model_id: str) -> Any:
    """Instantiate a native Strands GeminiModel or OpenAIModel backed by existing .env keys."""
    settings = get_settings()
    prov = provider.strip().lower()

    if prov == "gemini":
        api_key = (settings.GEMINI_API_KEY or "").strip()
        if not api_key:
            raise ValueError("GEMINI_API_KEY is not configured for Strands GeminiModel.")
        from strands.models.gemini import GeminiModel

        return GeminiModel(
            client_args={"api_key": api_key, "http_options": {"api_version": "v1beta"}},
            model_id=model_id,
            params={"temperature": 0.0, "max_output_tokens": 1400},
        )

    if prov == "groq":
        api_key = (settings.GROQ_API_KEY or "").strip()
        if not api_key:
            raise ValueError("GROQ_API_KEY is not configured for Strands OpenAIModel.")
        from strands.models.openai import OpenAIModel

        return OpenAIModel(
            client_args={"api_key": api_key, "base_url": _GROQ_OPENAI_BASE_URL},
            model_id=model_id,
            params={"temperature": 0.0, "max_tokens": 1400},
        )

    if prov == "nvidia":
        api_key = (settings.NVIDIA_API_KEY or "").strip()
        if not api_key:
            raise ValueError("NVIDIA_API_KEY is not configured for Strands OpenAIModel.")
        from strands.models.openai import OpenAIModel

        return OpenAIModel(
            client_args={"api_key": api_key, "base_url": _NVIDIA_OPENAI_BASE_URL},
            model_id=model_id,
            params={"temperature": 0.0, "max_tokens": 1400},
        )

    raise ValueError(f"Unsupported Strands verifier provider: {provider}")


def classify_verifier_error(exc: Exception) -> tuple[bool, bool, bool]:
    """Return (should_failover, should_cooldown, is_daily_quota) for Strands model exceptions."""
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
        or "timeout" in name
        or "timeout" in text
        or "unavailable" in text
        or "503" in text
        or "502" in text
        or "500" in text
        or "504" in text
    )
    is_schema_err = (
        "badrequest" in name
        or "clienterror" in name
        or "notfound" in name
        or "404" in text
        or "structuredoutput" in name
        or "validationerror" in name
        or "failed to generate json" in text
        or "failed to validate json" in text
    )
    is_daily = "per-day" in text or "per day" in text or "daily" in text or "rpd" in text
    return (is_unavailable or is_schema_err), is_unavailable, is_daily
