"""Shared constants, exceptions, normalization, and error handling for MCP servers."""

from __future__ import annotations

import os
import re
from typing import Any, Protocol
from urllib.parse import urlparse

import httpx

DEFAULT_MAX_RESULTS = 8
HARD_MAX_RESULTS = 15
DEFAULT_MAX_CHARS = 1500
HARD_MAX_CHARS = 4000
MAX_QUERY_CHARS = 300
TIMEOUT_SEC = 10.0
DEFAULT_COOLDOWN_SEC = 3600

VALID_TOPICS = {"general", "news", "finance"}
VALID_TIME_RANGES = {"", "day", "week", "month", "year", "d", "w", "m", "y"}
VALID_SEARCH_DEPTHS = {"basic", "advanced"}
ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

NEWS_QUERY_RE = re.compile(
    r"(?:\b(?:news|breaking|headline|headlines|latest|today|recent|samachar|khabar|taaza|taza|aaj|abhi|nifty|sensex|ipl|match|score|noticias|actualit[ée]s|nachrichten)\b|"
    r"समाचार|खबर|खबरें|ताज़ा|ताजा|नवीनतम|आज|अभी|मैच|स्कोर)",
    re.IGNORECASE,
)
EXHAUSTION_STATUS_CODES = {401, 402, 403, 429, 432, 433}
EXHAUSTION_TEXT_RE = re.compile(
    r"\b(?:quota|credit|credits|rate\s*limit|too\s+many\s+requests|exceeded|unauthorized|invalid\s+api\s+key|billing|exhausted|plan\s+limit)\b",
    re.IGNORECASE,
)
SECRET_SCRUB_RE = re.compile(
    r"(?:tvly-[A-Za-z0-9_-]{8,}|jina_[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,64})",
    re.IGNORECASE,
)


def redact_secrets(text: str) -> str:
    """Scrub API keys, bearer tokens, and UUID-like credentials from error strings."""
    return SECRET_SCRUB_RE.sub("[REDACTED]", str(text or ""))


def env_bool(name: str, default: bool) -> bool:
    """Read a boolean environment variable with a safe default."""
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


class ProviderExhaustedError(RuntimeError):
    """Raised when a search provider hits quota, credit, auth, rate-limit, or timeout failure."""

    def __init__(self, provider: str, reason: str, *, retry_after_sec: float | None = None) -> None:
        self.provider = provider
        self.reason = redact_secrets(reason)
        self.retry_after_sec = retry_after_sec
        super().__init__(f"{provider}: {self.reason}")


class AllProvidersUnavailableError(RuntimeError):
    """Raised when every enabled search provider is exhausted, skipped, or failed."""


def parse_retry_after(headers: Any) -> float | None:
    """Parse numeric Retry-After header (clamped to >= 60s)."""
    if not headers:
        return None
    raw = headers.get("retry-after") or headers.get("Retry-After")
    if not raw:
        return None
    try:
        return max(60.0, float(str(raw).strip()))
    except ValueError:
        return None


def raise_if_provider_error(provider: str, resp: httpx.Response) -> None:
    """Raise ProviderExhaustedError on quota/auth/rate-limit errors, or standard httpx error otherwise."""
    code = int(getattr(resp, "status_code", 200))
    if code < 400:
        return
    retry_after = parse_retry_after(getattr(resp, "headers", None))
    body_excerpt = redact_secrets((getattr(resp, "text", "") or "")[:200])
    if code in EXHAUSTION_STATUS_CODES or EXHAUSTION_TEXT_RE.search(body_excerpt):
        raise ProviderExhaustedError(
            provider,
            f"HTTP {code} ({body_excerpt or 'quota/auth/rate-limit'})",
            retry_after_sec=retry_after,
        )
    resp.raise_for_status()


def extract_domain(url: str) -> str:
    """Return normalized lowercase domain without leading 'www.'."""
    try:
        host = (urlparse(url).hostname or "").lower().strip()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def normalize_result_item(item: dict[str, Any], *, max_chars: int) -> dict[str, Any]:
    """Normalize a provider search result into VectoCore's canonical schema."""
    url = str(item.get("url") or "").strip()
    raw_content = item.get("content")
    if raw_content is None:
        raw_content = item.get("snippet", "")
    content = str(raw_content or "").strip()[:max_chars]
    pub = item.get("published_date")
    published_date = str(pub).strip() if pub else None
    raw_score = item.get("score")
    try:
        score = round(float(raw_score), 4) if raw_score is not None else 0.0
    except (TypeError, ValueError):
        score = 0.0
    domain = str(item.get("domain") or "").strip().lower() or extract_domain(url)
    return {
        "title": str(item.get("title") or "").strip()[:220],
        "url": url,
        "domain": domain,
        "published_date": published_date,
        "score": score,
        "content": content,
    }


class SearchProvider(Protocol):
    async def search(self, query: str, max_results: int = DEFAULT_MAX_RESULTS, **kwargs: Any) -> list[dict[str, Any]]: ...
