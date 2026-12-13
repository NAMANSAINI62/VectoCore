"""URL canonicalization, result deduplication, domain priority, and spaCy-backed topic filtering."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from spacy.lang.en.stop_words import STOP_WORDS as _SPACY_EN_STOPWORDS

from app.chatbot.freshness.dates import _MONTH_MAP

_LIVE_TICKER_RE = re.compile(
    r"\b(?:\d+\s+(?:mins?|minutes?|hrs?|hours?)\s+ago|live\s+(?:updates|blog|ticker|feed|coverage)|breaking\s+live)\b",
    re.IGNORECASE,
)
_OFFICIAL_DOMAIN_HINTS = (
    ".gov", ".edu", ".org", "docs.", "blog.", "developer.", "support.", "release", "github.com",
)
_TRACKING_PARAMS = frozenset({
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
    "fbclid", "gclid", "mc_cid", "mc_eid", "ref", "ref_src", "source", "spm",
})
_EXTRA_TOPIC_STOPWORDS = frozenset({
    "latest", "newest", "new", "current", "currently", "today", "recent", "recently",
    "week", "month", "year", "day", "news", "update", "updates", "version", "versions",
    "release", "releases", "released", "releasing", "stable", "major", "key", "feature",
    "features", "change", "changes", "announcement", "announcements", "officially",
    "announced", "search", "tell", "find", "aaj", "abhi", "kya", "hai", "hain", "mein",
    "ka", "ki", "ke", "aur", "taaza", "taza", "rate", "rates", "price", "prices",
    "results", "standings",
})
_TOPIC_STOPWORDS = _SPACY_EN_STOPWORDS | _EXTRA_TOPIC_STOPWORDS | frozenset(_MONTH_MAP)


def extract_domain(url: str) -> str:
    try:
        host = (urlparse(url).hostname or "").lower().strip()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def canonicalize_url(url: str) -> str:
    """Normalize a URL for deduplication (strip tracking params, fragments, trailing slash, www)."""
    raw = (url or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlparse(raw)
        scheme = (parsed.scheme or "https").lower()
        host = (parsed.hostname or "").lower()
        if host.startswith("www."):
            host = host[4:]
        port = f":{parsed.port}" if parsed.port and parsed.port not in (80, 443) else ""
        path = re.sub(r"/+", "/", parsed.path or "/").rstrip("/") or "/"
        kept_qs = sorted(
            (k, v)
            for k, v in parse_qsl(parsed.query, keep_blank_values=False)
            if k.lower() not in _TRACKING_PARAMS and not k.lower().startswith("utm_")
        )
        return urlunparse((scheme, f"{host}{port}", path, "", urlencode(kept_qs), ""))
    except Exception:
        return raw.lower().rstrip("/")


def parse_domain_set(csv_or_set: str | set[str] | tuple[str, ...] | None) -> set[str]:
    if not csv_or_set:
        return set()
    items = csv_or_set.split(",") if isinstance(csv_or_set, str) else csv_or_set
    return {str(d).strip().lower().lstrip(".") for d in items if str(d).strip()}


def domain_matches(domain: str, domain_set: set[str]) -> bool:
    d = (domain or "").lower().strip()
    return bool(d and domain_set) and any(d == b or d.endswith(f".{b}") for b in domain_set)


def is_low_priority_source(result: dict[str, Any], *, low_priority_domains: set[str]) -> bool:
    domain = str(result.get("domain") or "") or extract_domain(str(result.get("url") or ""))
    if domain_matches(domain, low_priority_domains):
        return True
    title = str(result.get("title") or "")
    content = str(result.get("content") or "")[:300]
    return bool(_LIVE_TICKER_RE.search(title) or _LIVE_TICKER_RE.search(content))


def is_official_domain(domain: str) -> bool:
    d = (domain or "").lower()
    return bool(d) and any(hint in d for hint in _OFFICIAL_DOMAIN_HINTS)


def extract_topic_keywords(query: str) -> list[str]:
    """Extract high-signal topical keywords excluding spaCy English stopwords and time fillers."""
    tokens = re.findall(r"[a-zA-Z0-9\u0900-\u097F]{2,}", (query or "").lower())
    return list(dict.fromkeys(tok for tok in tokens if tok not in _TOPIC_STOPWORDS and not tok.isdigit()))


def matches_topic_keywords(item: dict[str, Any], keywords: list[str]) -> bool:
    if not keywords:
        return True
    haystack = " ".join(
        (str(item.get("title") or ""), str(item.get("url") or ""), str(item.get("content") or "")[:1200])
    ).lower()
    return any(
        kw in haystack or (kw == "postgresql" and "postgres" in haystack) or (len(kw) >= 6 and kw[:5] in haystack)
        for kw in keywords
    )


def deduplicate_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate search results by canonical URL, keeping the richer/higher-scored copy."""
    by_canonical: dict[str, dict[str, Any]] = {}
    for item in results:
        key = canonicalize_url(str(item.get("url") or "").strip())
        if not key:
            continue
        existing = by_canonical.get(key)
        if existing is None or _copy_quality(item) > _copy_quality(existing):
            by_canonical[key] = dict(item)
    return list(by_canonical.values())


def _copy_quality(item: dict[str, Any]) -> tuple[bool, int, float]:
    return (
        bool(item.get("published_date")),
        len(str(item.get("content") or "")),
        float(item.get("score") or 0.0),
    )
