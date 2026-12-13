"""Model catalog, labels, UI tiers, intent classification, and provider configuration checks."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import re

from app.config.settings import get_settings

settings = get_settings()

MAX_SAFE_RPM = 10


@dataclass(frozen=True)
class ModelOption:
    id: str
    name: str
    provider: str
    tier: str | None = None
    supports_short_term_memory: bool = False


def _stm_supported_providers() -> frozenset[str]:
    raw = getattr(settings, "STM_SUPPORTED_PROVIDERS", "gemini,nvidia") or ""
    return frozenset(p.strip().lower() for p in raw.split(",") if p.strip())


def provider_supports_memory(provider: str) -> bool:
    """Return True when global STM is enabled and the provider is eligible."""
    if not getattr(settings, "STM_ENABLED", True):
        return False
    return (provider or "").strip().lower() in _stm_supported_providers()


_MODEL_UI_TIERS: dict[str, str] = {
    "gemini-3-flash-preview": "deep_research",
    "gpt-4.1-mini": "deep_research",
    "gemini-3.5-flash-lite": "balanced",
    "gemini-3.1-flash-lite": "balanced",
    "gemini-3.1-flash-lite-preview": "fast",
    "gemini-flash-lite-latest": "fast",
    "o4-mini": "balanced",
    "DeepSeek-V3.2-Speciale": "deep_research",
    "DeepSeek-V3.2": "deep_research",
    "DeepSeek-V4-Flash": "fast",
    "DeepSeek-V4-Pro": "deep_research",
}

_MODEL_LABELS: dict[str, str] = {
    "openai/gpt-oss-20b": "GPT-OSS 20B",
    "openai/gpt-oss-120b": "GPT-OSS 120B",
    "baidu/ernie-5.5-flash-preview:free": "ERNIE 5.5 Flash",
    "gemini-3-flash-preview": "3 Flash",
    "gemini-3.5-flash-lite": "3.5 Flash-Lite",
    "gemini-flash-lite-latest": "Flash-Lite",
    "gemini-3.1-flash-lite": "3.1 Flash-Lite",
    "gemini-3.1-flash-lite-preview": "3.1 Lite Prev",
    "command-a-03-2025": "Command A",
    "nvidia/nemotron-3.5-super-vl-120b-a12b": "Nemotron 120B",
    "nvidia/nemotron-3.5-bolt-e4b": "Nemotron Bolt",
    "gpt-4.1-mini": "GPT-4.1 Mini",
    "o4-mini": "o4-mini",
    "DeepSeek-V3.2-Speciale": "DeepSeek V3.2 Speciale",
    "DeepSeek-V3.2": "DeepSeek V3.2",
    "DeepSeek-V4-Flash": "DeepSeek V4 Flash",
    "DeepSeek-V4-Pro": "DeepSeek V4 Pro",
}

_DEEP_RESEARCH_INTENT_RE = re.compile(
    r"(?:"
    r"\b(?:"
    r"deep\s+research|deep\s+dive|in[- ]depth|"
    r"detailed\s+(?:answer|explanation|analysis|breakdown|guide|overview|comparison|walkthrough|report)|"
    r"in\s+detail|explain\s+(?:\w+\s+){0,3}(?:in\s+detail|thoroughly|comprehensively|exhaustively|deeply)|"
    r"research\s+report|literature\s+review|thorough\s+(?:investigation|analysis|breakdown|explanation)|"
    r"exhaustive(?:\s+analysis|\s+breakdown|\s+guide)?|comprehensive(?:\s+research|\s+analysis|\s+guide|\s+breakdown|\s+explanation)?|"
    r"multi[- ]source\s+analysis|state\s+of\s+the\s+art|full\s+breakdown|complete\s+(?:guide|breakdown|analysis)|"
    r"under\s+the\s+hood|internal\s+(?:working|workings|architecture|mechanics)|internals\s+of|from\s+first\s+principles|"
    r"detail(?:s)?\s+(?:mein|me|mai)|deep\s+(?:mein|me|mai)|depth\s+(?:mein|me|mai)|"
    r"vistaa?r\s+se|gehrai\s+se|poori\s+(?:detail|jaankari|jankari|tarah)|puri\s+(?:detail|jaankari|jankari|tarah)|"
    r"achh?e\s+se\s+(?:samjha|bata)|andar\s+se\s+kaise|shuru\s+se\s+(?:ant|aakhir|end)\s+tak"
    r")\b"
    r"|(?:"
    r"विस्तार\s*से|विस्तृत|विस्तारपूर्वक|गहराई\s*से|डिटेल\s*में|डीप\s*रिसर्च|"
    r"संपूर्ण\s*(?:विवरण|विश्लेषण|जानकारी)|पूरी\s*(?:जानकारी|डिटेल)|आर्किटेक्चर|चरण[- ]दर[- ]चरण"
    r"))",
    re.IGNORECASE,
)

_COMPLEX_INTENT_RE = re.compile(
    r"\b("
    r"architecture|system\s+design|trade[- ]?offs?|root\s+cause|"
    r"step[- ]by[- ]step|prove|mathematical|algorithm|optimi[sz]e|"
    r"refactor|debug|security\s+audit|distributed|concurrency|benchmark|"
    r"end[- ]to[- ]end|production[- ]grade|analyze\s+in\s+detail|compare\s+in\s+detail|"
    r"design\s+a|build\s+a\s+full|migrate"
    r")\b",
    re.IGNORECASE,
)

_BALANCED_INTENT_RE = re.compile(
    r"\b("
    r"explain|compare|difference|versus|vs\b|how does|why does|implement|"
    r"code|python|sql|typescript|javascript|react|fastapi|postgres|redis|"
    r"write a|example|pros and cons|summari[sz]e|tutorial|guide"
    r")\b",
    re.IGNORECASE,
)


def get_model_label(model_id: str) -> str:
    return _MODEL_LABELS.get(model_id, model_id)


def get_model_tier(provider: str, model_id: str) -> str | None:
    """Return the UI/response tier ('deep_research'|'balanced'|'fast') for a concrete model."""
    _ = provider
    clean_id = (model_id or "").strip()
    if not clean_id:
        return None
    if clean_id in _MODEL_UI_TIERS:
        return _MODEL_UI_TIERS[clean_id]
    low = clean_id.lower()
    if "120b" in low or "340b" in low or "ultra" in low or "super-vl" in low:
        return "deep_research"
    if "20b" in low:
        return "balanced"
    if "flash" in low or "bolt" in low:
        return "fast"
    return "balanced"


def classify_query_intent_and_complexity(message: str, history_len: int = 0) -> tuple[str, str]:
    """Classify prompt into ('deep_research'|'balanced'|'fast', intent_label) for dynamic routing."""
    clean = (message or "").strip()
    words = len(clean.split())
    lines = clean.count("\n") + (1 if clean else 0)

    if _DEEP_RESEARCH_INTENT_RE.search(clean):
        return "deep_research", "deep research & multi-step synthesis"
    if _COMPLEX_INTENT_RE.search(clean) or len(clean) >= 220 or words >= 38 or lines >= 5 or (history_len >= 8 and words >= 18):
        return "deep_research", "deep research & complex analysis"
    if _BALANCED_INTENT_RE.search(clean) or len(clean) >= 75 or words >= 14:
        return "balanced", "balanced code & structured explanation"
    return "fast", "fast lookup & concise response"


def resolve_effective_tier(
    provider: str,
    model_id: str,
    *,
    message: str,
    history_len: int = 0,
) -> tuple[str, str]:
    """Resolve the response depth tier: explicit selected model tier first, else query-intent tier."""
    intent_tier, intent_label = classify_query_intent_and_complexity(message, history_len=history_len)
    explicit_tier = get_model_tier(provider, model_id)
    return (explicit_tier or intent_tier), intent_label


def _split_models(raw: str) -> list[str]:
    return [item.strip() for item in raw.split(",") if item.strip()]


def _is_provider_configured(provider: str) -> bool:
    checks: dict[str, Callable[[], bool]] = {
        "groq": lambda: bool(settings.GROQ_API_KEY.strip()),
        "openrouter": lambda: bool(settings.OPENROUTER_API_KEY.strip()),
        "gemini": lambda: bool(settings.GEMINI_API_KEY.strip()),
        "cohere": lambda: bool(settings.COHERE_API_KEY.strip()),
        "nvidia": lambda: bool(settings.NVIDIA_API_KEY.strip()),
        "azure": lambda: bool(
            settings.AZURE_FOUNDRY_API_KEY.strip() and settings.AZURE_FOUNDRY_BASE_URL.strip()
        ),
    }
    return checks.get(provider, lambda: False)()


def available_models() -> list[ModelOption]:
    provider_lists: tuple[tuple[str, str], ...] = (
        ("groq", settings.GROQ_AVAILABLE_MODELS),
        ("openrouter", settings.CHAT_AVAILABLE_MODELS),
        ("gemini", settings.GEMINI_AVAILABLE_MODELS),
        ("cohere", settings.COHERE_AVAILABLE_MODELS),
        ("nvidia", settings.NVIDIA_AVAILABLE_MODELS),
        ("azure", settings.AZURE_FOUNDRY_AVAILABLE_MODELS),
    )
    return [
        ModelOption(
            model_id,
            _MODEL_LABELS.get(model_id, model_id),
            provider,
            tier=get_model_tier(provider, model_id),
            supports_short_term_memory=provider_supports_memory(provider),
        )
        for provider, raw in provider_lists
        for model_id in _split_models(raw)
    ]


def provider_options() -> list[dict[str, object]]:
    providers: list[dict[str, object]] = []
    all_models = available_models()
    for provider in ("groq", "openrouter", "gemini", "cohere", "nvidia", "azure"):
        entries = [item for item in all_models if item.provider == provider]
        if entries:
            providers.append(
                {
                    "id": provider,
                    "configured": _is_provider_configured(provider),
                    "models": [item.id for item in entries],
                }
            )
    return providers


def is_valid_model_pair(provider: str, model: str) -> bool:
    return any(item.provider == provider and item.id == model for item in available_models())
