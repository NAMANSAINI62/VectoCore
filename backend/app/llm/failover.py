"""Tier-aware fallback candidate selection and cross-model STM helper resolution."""

from __future__ import annotations

from app.llm import catalog
from app.llm.catalog import (
    ModelOption,
    available_models,
    classify_query_intent_and_complexity,
    get_model_tier,
    is_valid_model_pair,
    provider_supports_memory,
    settings,
)
from app.llm.quota_router import _QUOTA_ROUTER

_GEMINI_TIER_RANKINGS: dict[str, tuple[str, ...]] = {
    "deep_research": (
        "gemini-3-flash-preview",
    ),
    "balanced": (
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
    ),
    "fast": (
        "gemini-3.1-flash-lite-preview",
        "gemini-flash-lite-latest",
    ),
}

_CROSS_TIER_BACKUPS: dict[str, tuple[tuple[str, str], ...]] = {
    "deep_research": (
        ("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"),
        ("groq", "openai/gpt-oss-120b"),
    ),
    "balanced": (
        ("groq", "openai/gpt-oss-20b"),
        ("cohere", "command-a-03-2025"),
    ),
    "fast": (
        ("nvidia", "nvidia/nemotron-3.5-bolt-e4b"),
        ("openrouter", "baidu/ernie-5.5-flash-preview:free"),
    ),
}


def _ordered_tier_backups(all_opts: list[ModelOption], tier: str) -> list[ModelOption]:
    """Order backup models strictly within the requested tier (free backups before paid Azure)."""
    same_tier_opts = [opt for opt in all_opts if opt.tier == tier]
    by_pair = {(opt.provider, opt.id): opt for opt in same_tier_opts}
    ordered: list[ModelOption] = []
    seen: set[tuple[str, str]] = set()

    def _add(opt: ModelOption | None) -> None:
        if opt is None:
            return
        sig = (opt.provider, opt.id)
        if sig not in seen:
            seen.add(sig)
            ordered.append(opt)

    for model_id in _GEMINI_TIER_RANKINGS.get(tier, ()):
        _add(by_pair.get(("gemini", model_id)))

    for opt in same_tier_opts:
        if opt.provider == "gemini":
            _add(opt)

    for backup_pair in _CROSS_TIER_BACKUPS.get(tier, ()):
        _add(by_pair.get(backup_pair))

    # Remaining non-Azure models in the same tier first, then Azure models in the same tier last
    for opt in same_tier_opts:
        if opt.provider != "azure":
            _add(opt)
    for opt in same_tier_opts:
        if opt.provider == "azure":
            _add(opt)
    return ordered


def build_fallback_candidates(
    provider: str,
    model: str,
    *,
    message: str = "",
    history_len: int = 0,
    require_memory: bool = False,
) -> list[ModelOption]:
    """Build strict same-tier candidate chain so failover never crosses Deep Research / Balanced / Fast tabs."""
    selected_tier = get_model_tier(provider, model)
    if not selected_tier:
        selected_tier, _ = classify_query_intent_and_complexity(message, history_len=history_len)

    all_opts = [
        opt for opt in available_models()
        if catalog._is_provider_configured(opt.provider)
        and (not require_memory or opt.supports_short_term_memory)
    ]
    tier_opts = [opt for opt in all_opts if opt.tier == selected_tier]
    scoped_opts = tier_opts if tier_opts else all_opts

    ordered: list[ModelOption] = []
    seen: set[tuple[str, str]] = set()

    def _add(opt: ModelOption) -> None:
        sig = (opt.provider, opt.id)
        if sig not in seen:
            seen.add(sig)
            ordered.append(opt)

    for opt in scoped_opts:
        if opt.provider == provider and opt.id == model:
            _add(opt)
    if provider != "gemini":
        for opt in scoped_opts:
            if opt.provider == provider and opt.id != model:
                _add(opt)

    for opt in _ordered_tier_backups(scoped_opts, selected_tier):
        _add(opt)
    return ordered


def select_best_model_candidate(
    provider: str,
    model: str,
    *,
    message: str = "",
    history_len: int = 0,
    require_memory: bool = False,
    estimated_tokens: int = 0,
) -> tuple[str, str, str | None]:
    """Select the healthiest concrete model dynamically using query intent/complexity + RPM/RPD/TPM quota state."""
    candidates = build_fallback_candidates(
        provider,
        model,
        message=message,
        history_len=history_len,
        require_memory=require_memory,
    )
    if not candidates:
        return provider, model, None
    first_reason: str | None = None
    for idx, opt in enumerate(candidates):
        healthy, reason = _QUOTA_ROUTER.check_availability(
            opt.provider,
            opt.id,
            estimated_tokens=estimated_tokens,
        )
        if healthy:
            if idx == 0:
                return opt.provider, opt.id, None
            return opt.provider, opt.id, first_reason or "proactive quota guard"
        if idx == 0:
            first_reason = reason
    return candidates[0].provider, candidates[0].id, None


def get_memory_helper_candidates(
    *,
    exclude_model: str | None = None,
    estimated_tokens: int = 0,
) -> list[tuple[str, str]]:
    """Return ordered (provider, model) candidates for STM rewriting, summarization, and tool routing."""
    raw = getattr(settings, "STM_HELPER_MODELS", "") or ""
    parsed: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for entry in raw.split(","):
        cleaned = entry.strip()
        if "::" not in cleaned:
            continue
        prov, mod = (part.strip() for part in cleaned.split("::", 1))
        prov_low = prov.lower()
        if not prov_low or not mod:
            continue
        if not provider_supports_memory(prov_low) or not catalog._is_provider_configured(prov_low):
            continue
        if not is_valid_model_pair(prov_low, mod):
            continue
        pair = (prov_low, mod)
        if pair not in seen:
            seen.add(pair)
            parsed.append(pair)

    if not parsed:
        return []

    healthy_other: list[tuple[str, str]] = []
    healthy_same: list[tuple[str, str]] = []
    fallback_other: list[tuple[str, str]] = []
    fallback_same: list[tuple[str, str]] = []
    for prov, mod in parsed:
        healthy, _ = _QUOTA_ROUTER.check_availability(prov, mod, estimated_tokens=estimated_tokens)
        is_same = bool(exclude_model and mod == exclude_model)
        if healthy and not is_same:
            healthy_other.append((prov, mod))
        elif healthy and is_same:
            healthy_same.append((prov, mod))
        elif not is_same:
            fallback_other.append((prov, mod))
        else:
            fallback_same.append((prov, mod))
    return healthy_other + healthy_same + fallback_other + fallback_same
