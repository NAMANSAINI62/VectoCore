"""Read-only multi-provider Web Search MCP server (`search__web_search`) with resilient fallback chain."""

from __future__ import annotations

from datetime import datetime, timezone
import html as html_lib
import inspect
import json
import logging
import os
import re
import time
from typing import Any, Protocol
from urllib.parse import parse_qs, unquote, urlparse

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

logger = logging.getLogger(__name__)
mcp = MCPServer("search")

_DEFAULT_MAX_RESULTS = 8
_HARD_MAX_RESULTS = 15
_DEFAULT_MAX_CHARS = 1500
_HARD_MAX_CHARS = 4000
_MAX_QUERY_CHARS = 300
_TIMEOUT_SEC = 10.0
_DEFAULT_COOLDOWN_SEC = 3600

_VALID_TOPICS = {"general", "news", "finance"}
_VALID_TIME_RANGES = {"", "day", "week", "month", "year", "d", "w", "m", "y"}
_VALID_SEARCH_DEPTHS = {"basic", "advanced"}
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_NEWS_QUERY_RE = re.compile(
    r"(?:\b(?:news|breaking|headline|headlines|latest|today|recent|samachar|khabar|taaza|taza|aaj|abhi|nifty|sensex|ipl|match|score|noticias|actualit[ée]s|nachrichten)\b|"
    r"समाचार|खबर|खबरें|ताज़ा|ताजा|नवीनतम|आज|अभी|मैच|स्कोर)",
    re.IGNORECASE,
)
_EXHAUSTION_STATUS_CODES = {401, 402, 403, 429, 432, 433}
_EXHAUSTION_TEXT_RE = re.compile(
    r"\b(?:quota|credit|credits|rate\s*limit|too\s+many\s+requests|exceeded|unauthorized|invalid\s+api\s+key|billing|exhausted|plan\s+limit)\b",
    re.IGNORECASE,
)
_SECRET_SCRUB_RE = re.compile(
    r"(?:tvly-[A-Za-z0-9_-]{8,}|jina_[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,64})",
    re.IGNORECASE,
)
_DDG_ANCHOR_RE = re.compile(
    r'<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>(.*?)</a>',
    re.IGNORECASE | re.DOTALL,
)
_DDG_SNIPPET_RE = re.compile(
    r'class="[^"]*result__snippet[^"]*"[^>]*>(.*?)</(?:a|div|span)>',
    re.IGNORECASE | re.DOTALL,
)
_DDG_BOT_CHALLENGE_RE = re.compile(r"(?:anomaly-modal|captcha|bots\s+use\s+duckduckgo)", re.IGNORECASE)

# Provider exhaustion state: provider_name -> UTC epoch seconds until retry
_EXHAUSTED_UNTIL: dict[str, float] = {}


class ProviderExhaustedError(RuntimeError):
    """Raised when a search provider hits quota, credit, auth, rate-limit, or timeout failure."""

    def __init__(self, provider: str, reason: str, *, retry_after_sec: float | None = None) -> None:
        self.provider = provider
        self.reason = _redact_secrets(reason)
        self.retry_after_sec = retry_after_sec
        super().__init__(f"{provider}: {self.reason}")


class AllProvidersUnavailableError(RuntimeError):
    """Raised when every enabled search provider is exhausted, skipped, or failed."""


def _redact_secrets(text: str) -> str:
    return _SECRET_SCRUB_RE.sub("[REDACTED]", str(text or ""))


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _cooldown_seconds() -> int:
    try:
        return max(60, int(os.environ.get("SEARCH_EXHAUSTED_COOLDOWN_S", str(_DEFAULT_COOLDOWN_SEC))))
    except ValueError:
        return _DEFAULT_COOLDOWN_SEC


def mark_provider_exhausted(provider: str, *, retry_after_sec: float | None = None, reason: str = "") -> float:
    """Mark provider exhausted until reset/Retry-After or +SEARCH_EXHAUSTED_COOLDOWN_S (+1h default)."""
    delay = float(retry_after_sec) if (retry_after_sec is not None and retry_after_sec > 0) else float(_cooldown_seconds())
    until_ts = time.time() + delay
    _EXHAUSTED_UNTIL[provider.lower()] = until_ts
    until_str = datetime.fromtimestamp(until_ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    logger.warning(
        "search_provider_exhausted provider=%s exhausted_until=%s reason=%s",
        provider.lower(),
        until_str,
        _redact_secrets(reason)[:160],
    )
    return until_ts


def is_provider_exhausted(provider: str, *, now: float | None = None) -> bool:
    ts = _EXHAUSTED_UNTIL.get(provider.lower())
    if ts is None:
        return False
    cur = time.time() if now is None else now
    if cur >= ts:
        _EXHAUSTED_UNTIL.pop(provider.lower(), None)
        return False
    return True


def clear_exhausted_providers() -> None:
    """Reset exhausted provider cooldowns (used by tests)."""
    _EXHAUSTED_UNTIL.clear()


def _parse_retry_after(headers: Any) -> float | None:
    if not headers:
        return None
    raw = headers.get("retry-after") or headers.get("Retry-After")
    if not raw:
        return None
    try:
        return max(60.0, float(str(raw).strip()))
    except ValueError:
        return None


def _raise_if_provider_error(provider: str, resp: httpx.Response) -> None:
    code = int(getattr(resp, "status_code", 200))
    if code < 400:
        return
    retry_after = _parse_retry_after(getattr(resp, "headers", None))
    body_excerpt = _redact_secrets((getattr(resp, "text", "") or "")[:200])
    if code in _EXHAUSTION_STATUS_CODES or _EXHAUSTION_TEXT_RE.search(body_excerpt):
        raise ProviderExhaustedError(
            provider,
            f"HTTP {code} ({body_excerpt or 'quota/auth/rate-limit'})",
            retry_after_sec=retry_after,
        )
    resp.raise_for_status()


def _extract_domain(url: str) -> str:
    try:
        host = (urlparse(url).hostname or "").lower().strip()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def _normalize_result_item(item: dict[str, Any], *, max_chars: int) -> dict[str, Any]:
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
    domain = str(item.get("domain") or "").strip().lower() or _extract_domain(url)
    return {
        "title": str(item.get("title") or "").strip()[:220],
        "url": url,
        "domain": domain,
        "published_date": published_date,
        "score": score,
        "content": content,
    }


class SearchProvider(Protocol):
    async def search(self, query: str, max_results: int = _DEFAULT_MAX_RESULTS, **kwargs: Any) -> list[dict[str, Any]]: ...


class TavilySearchProvider:
    """Tavily Search REST API client reading TAVILY_API_KEY from its own process environment."""

    name = "tavily"

    def __init__(self, api_key: str | None = None, timeout_sec: float = _TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("TAVILY_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = _DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = _DEFAULT_MAX_CHARS,
        topic: str = "",
        time_range: str = "",
        start_date: str = "",
        end_date: str = "",
        search_depth: str = "basic",
        **_extra: Any,
    ) -> list[dict[str, Any]]:
        if not self._api_key:
            raise ProviderExhaustedError(self.name, "missing TAVILY_API_KEY")

        depth = search_depth if search_depth in _VALID_SEARCH_DEPTHS else "basic"
        credits_per_call = 2 if depth == "advanced" else 1
        resolved_topic = topic.lower().strip() if topic else ("news" if _NEWS_QUERY_RE.search(query) else "general")
        if resolved_topic not in _VALID_TOPICS:
            resolved_topic = "general"

        resolved_time_range = time_range.lower().strip() if time_range else ""
        if resolved_time_range not in _VALID_TIME_RANGES:
            resolved_time_range = ""
        if not resolved_time_range and not start_date and resolved_topic == "news":
            resolved_time_range = "week"

        base_payload: dict[str, Any] = {
            "api_key": self._api_key,
            "query": query,
            "max_results": max_results,
            "search_depth": depth,
            "topic": "general",
            "include_answer": False,
            "include_raw_content": False,
        }
        payload: dict[str, Any] = {**base_payload, "topic": resolved_topic}
        if resolved_time_range:
            payload["time_range"] = resolved_time_range
        if start_date and _ISO_DATE_RE.match(start_date):
            payload["start_date"] = start_date
            base_payload["start_date"] = start_date
        if end_date and _ISO_DATE_RE.match(end_date):
            payload["end_date"] = end_date
            base_payload["end_date"] = end_date

        credits_used = 0
        try:
            async with httpx.AsyncClient(timeout=self._timeout_sec) as client:
                resp = await client.post("https://api.tavily.com/search", json=payload)
                _raise_if_provider_error(self.name, resp)
                credits_used += credits_per_call
                data = resp.json()
                raw_items = data.get("results") or []
                if resolved_topic == "news" and not raw_items:
                    fallback_payload = dict(base_payload)
                    if resolved_time_range:
                        fallback_payload["time_range"] = resolved_time_range
                    resp = await client.post("https://api.tavily.com/search", json=fallback_payload)
                    _raise_if_provider_error(self.name, resp)
                    credits_used += credits_per_call
                    data = resp.json()
                    raw_items = data.get("results") or []
        except httpx.TimeoutException as exc:
            raise ProviderExhaustedError(self.name, "request timed out") from exc

        self.last_credits_used = credits_used
        return [_normalize_result_item(item, max_chars=max_chars) for item in raw_items[:max_results]]


class ExaSearchProvider:
    """
    Exa Search REST API client following the canonical `build-with-exa` skill specification:
    - POST https://api.exa.ai/search with `x-api-key`
    - Recommended shape: `type: "auto"`, `contents: {"highlights": true}`
    - Passes `objective` for multi-step/tool search turns
    - Sets `startPublishedDate`/`endPublishedDate` ONLY when explicit bounded ISO dates are requested
    - Omits `category` and never stacks `text`/`highlights`/`summary`
    """

    name = "exa"

    def __init__(self, api_key: str | None = None, timeout_sec: float = _TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("EXA_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = _DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = _DEFAULT_MAX_CHARS,
        start_date: str = "",
        end_date: str = "",
        objective: str = "",
        prefer_official: bool = False,
        **_extra: Any,
    ) -> list[dict[str, Any]]:
        if not self._api_key:
            raise ProviderExhaustedError(self.name, "missing EXA_API_KEY")

        final_query = (
            f"Prefer a specific primary or official answer page. {query}"
            if prefer_official and not query.lower().startswith("prefer a specific primary")
            else query
        )
        payload: dict[str, Any] = {
            "query": final_query,
            "type": "auto",
            "contents": {"highlights": True},
        }
        if max_results != 10:
            payload["numResults"] = max_results
        if objective and objective.strip():
            payload["objective"] = objective.strip()[:4096]
        if start_date and _ISO_DATE_RE.match(start_date):
            payload["startPublishedDate"] = f"{start_date}T00:00:00.000Z"
        if end_date and _ISO_DATE_RE.match(end_date):
            payload["endPublishedDate"] = f"{end_date}T23:59:59.999Z"

        try:
            async with httpx.AsyncClient(timeout=self._timeout_sec) as client:
                resp = await client.post(
                    "https://api.exa.ai/search",
                    headers={"Content-Type": "application/json", "x-api-key": self._api_key},
                    json=payload,
                )
                _raise_if_provider_error(self.name, resp)
                data = resp.json()
        except httpx.TimeoutException as exc:
            raise ProviderExhaustedError(self.name, "request timed out") from exc

        self.last_credits_used = 1
        results: list[dict[str, Any]] = []
        for idx, item in enumerate((data.get("results") or [])[:max_results]):
            highlights = item.get("highlights")
            if isinstance(highlights, list) and highlights:
                body = " ".join(str(h).strip() for h in highlights if str(h).strip())
            else:
                body = str(item.get("text") or "")
            raw_score = item.get("score")
            score = float(raw_score) if raw_score is not None else max(0.1, round(1.0 - idx * 0.08, 4))
            results.append(
                _normalize_result_item(
                    {
                        "title": item.get("title") or "",
                        "url": item.get("url") or "",
                        "published_date": item.get("publishedDate") or item.get("published_date"),
                        "score": score,
                        "content": body,
                    },
                    max_chars=max_chars,
                )
            )
        return results


class SerperSearchProvider:
    """Serper.dev Google Search/News REST API client (`https://google.serper.dev/search`)."""

    name = "serper"

    def __init__(self, api_key: str | None = None, timeout_sec: float = _TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("SERPER_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = _DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = _DEFAULT_MAX_CHARS,
        topic: str = "",
        **_extra: Any,
    ) -> list[dict[str, Any]]:
        if not self._api_key:
            raise ProviderExhaustedError(self.name, "missing SERPER_API_KEY")

        is_news = topic.lower().strip() == "news"
        endpoint = "https://google.serper.dev/news" if is_news else "https://google.serper.dev/search"
        payload = {"q": query, "num": max_results}

        try:
            async with httpx.AsyncClient(timeout=self._timeout_sec) as client:
                resp = await client.post(
                    endpoint,
                    headers={"Content-Type": "application/json", "X-API-KEY": self._api_key},
                    json=payload,
                )
                _raise_if_provider_error(self.name, resp)
                data = resp.json()
        except httpx.TimeoutException as exc:
            raise ProviderExhaustedError(self.name, "request timed out") from exc

        self.last_credits_used = 1
        raw_items = (data.get("news") if is_news else data.get("organic")) or data.get("organic") or []
        results: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_items[:max_results]):
            pos = item.get("position")
            rank = int(pos) - 1 if isinstance(pos, int) and pos > 0 else idx
            score = max(0.1, round(1.0 - rank * 0.08, 4))
            results.append(
                _normalize_result_item(
                    {
                        "title": item.get("title") or "",
                        "url": item.get("link") or item.get("url") or "",
                        "published_date": item.get("date") or None,
                        "score": score,
                        "content": item.get("snippet") or "",
                    },
                    max_chars=max_chars,
                )
            )
        return results


class JinaSearchProvider:
    """Jina Search REST API client (`https://s.jina.ai/?q=...` with `Accept: application/json`)."""

    name = "jina"

    def __init__(self, api_key: str | None = None, timeout_sec: float = _TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("JINA_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = _DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = _DEFAULT_MAX_CHARS,
        **_extra: Any,
    ) -> list[dict[str, Any]]:
        if not self._api_key:
            raise ProviderExhaustedError(self.name, "missing JINA_API_KEY")

        headers = {
            "Accept": "application/json",
            "Authorization": f"Bearer {self._api_key}",
            "X-Respond-With": "no-content",
        }
        try:
            async with httpx.AsyncClient(timeout=self._timeout_sec) as client:
                resp = await client.get("https://s.jina.ai/", params={"q": query}, headers=headers)
                _raise_if_provider_error(self.name, resp)
                data = resp.json()
        except httpx.TimeoutException as exc:
            raise ProviderExhaustedError(self.name, "request timed out") from exc

        self.last_credits_used = 1
        raw_items = data.get("data") if isinstance(data, dict) else []
        results: list[dict[str, Any]] = []
        for idx, item in enumerate((raw_items or [])[:max_results]):
            if not isinstance(item, dict):
                continue
            body = str(item.get("content") or item.get("description") or "").strip()
            results.append(
                _normalize_result_item(
                    {
                        "title": item.get("title") or "",
                        "url": item.get("url") or "",
                        "published_date": item.get("publishedTime") or item.get("date") or None,
                        "score": max(0.1, round(1.0 - idx * 0.08, 4)),
                        "content": body,
                    },
                    max_chars=max_chars,
                )
            )
        return results


class DuckDuckGoSearchProvider:
    """Zero-key fallback via DuckDuckGo HTML endpoint (`https://html.duckduckgo.com/html/`)."""

    name = "duckduckgo"

    def __init__(self, timeout_sec: float = _TIMEOUT_SEC) -> None:
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    @staticmethod
    def _clean_ddg_href(raw_href: str) -> str:
        href = html_lib.unescape(raw_href or "").strip()
        if "uddg=" in href:
            parsed = urlparse(href)
            qs = parse_qs(parsed.query)
            if qs.get("uddg"):
                return unquote(qs["uddg"][0])
        if href.startswith("//"):
            return f"https:{href}"
        return href

    @staticmethod
    def _strip_tags(fragment: str) -> str:
        return re.sub(r"\s+", " ", html_lib.unescape(re.sub(r"<[^>]+>", " ", fragment or ""))).strip()

    async def search(
        self,
        query: str,
        max_results: int = _DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = _DEFAULT_MAX_CHARS,
        **_extra: Any,
    ) -> list[dict[str, Any]]:
        headers = {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
            ),
            "Accept-Language": "en-US,en;q=0.9",
        }
        try:
            async with httpx.AsyncClient(timeout=self._timeout_sec, follow_redirects=True) as client:
                resp = await client.post("https://html.duckduckgo.com/html/", data={"q": query}, headers=headers)
                if resp.status_code in (202, 403, 429):
                    raise ProviderExhaustedError(self.name, f"HTTP {resp.status_code} rate-limited")
                _raise_if_provider_error(self.name, resp)
                body = resp.text or ""
        except httpx.TimeoutException as exc:
            raise ProviderExhaustedError(self.name, "request timed out") from exc

        if _DDG_BOT_CHALLENGE_RE.search(body):
            raise ProviderExhaustedError(self.name, "bot challenge returned")

        anchors = _DDG_ANCHOR_RE.findall(body)
        snippets = _DDG_SNIPPET_RE.findall(body)
        results: list[dict[str, Any]] = []
        for idx, (raw_href, raw_title) in enumerate(anchors):
            url = self._clean_ddg_href(raw_href)
            if not url.startswith(("http://", "https://")):
                continue
            title = self._strip_tags(raw_title)
            snippet = self._strip_tags(snippets[idx]) if idx < len(snippets) else ""
            results.append(
                _normalize_result_item(
                    {
                        "title": title,
                        "url": url,
                        "published_date": None,
                        "score": max(0.1, round(1.0 - idx * 0.08, 4)),
                        "content": snippet,
                    },
                    max_chars=max_chars,
                )
            )
            if len(results) >= max_results:
                break

        self.last_credits_used = 0
        return results


def build_configured_providers(*, allowed_providers: str = "") -> list[SearchProvider]:
    """Build ordered list of enabled providers whose API keys are present (DDG needs no key)."""
    order_raw = os.environ.get("SEARCH_PROVIDER_ORDER", "tavily,exa,serper,jina,duckduckgo")
    order = [p.strip().lower() for p in order_raw.split(",") if p.strip()]
    allowed_set = {p.strip().lower() for p in allowed_providers.split(",") if p.strip()} if allowed_providers else None

    providers: list[SearchProvider] = []
    for name in order:
        if allowed_set is not None and name not in allowed_set:
            continue
        if name == "tavily" and os.environ.get("TAVILY_API_KEY", "").strip():
            providers.append(TavilySearchProvider())
        elif name == "exa" and _env_bool("SEARCH_EXA_ENABLED", False) and os.environ.get("EXA_API_KEY", "").strip():
            providers.append(ExaSearchProvider())
        elif name == "serper" and _env_bool("SEARCH_SERPER_ENABLED", False) and os.environ.get("SERPER_API_KEY", "").strip():
            providers.append(SerperSearchProvider())
        elif name == "jina" and _env_bool("SEARCH_JINA_ENABLED", False) and os.environ.get("JINA_API_KEY", "").strip():
            providers.append(JinaSearchProvider())
        elif name == "duckduckgo" and _env_bool("SEARCH_DDG_ENABLED", True):
            providers.append(DuckDuckGoSearchProvider())
    return providers


async def _invoke_provider(
    prov: SearchProvider,
    cleaned_query: str,
    *,
    max_results: int,
    max_chars: int,
    topic: str,
    time_range: str,
    start_date: str,
    end_date: str,
    search_depth: str,
    objective: str,
    prefer_official: bool,
) -> list[dict[str, Any]]:
    search_fn = prov.search
    sig = inspect.signature(search_fn)
    params = sig.parameters
    accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    extra_kwargs: dict[str, Any] = {
        "max_chars": max_chars,
        "topic": topic,
        "time_range": time_range,
        "start_date": start_date,
        "end_date": end_date,
        "search_depth": search_depth,
        "objective": objective,
        "prefer_official": prefer_official,
    }
    call_kwargs = {k: v for k, v in extra_kwargs.items() if accepts_var_kw or k in params}
    raw_results = await search_fn(cleaned_query, max_results=max_results, **call_kwargs)
    return [_normalize_result_item(item, max_chars=max_chars) for item in raw_results[:max_results]]


async def run_web_search(
    query: str,
    provider: SearchProvider | None = None,
    *,
    providers: list[SearchProvider] | None = None,
    max_results: int = _DEFAULT_MAX_RESULTS,
    max_chars: int = _DEFAULT_MAX_CHARS,
    topic: str = "",
    time_range: str = "",
    start_date: str = "",
    end_date: str = "",
    search_depth: str = "basic",
    objective: str = "",
    prefer_official: bool = False,
    allowed_providers: str = "",
) -> dict[str, Any]:
    cleaned = (query or "").strip()
    if not cleaned or len(cleaned) > _MAX_QUERY_CHARS:
        raise ValueError(f"Query must be 1..{_MAX_QUERY_CHARS} characters.")
    capped_results = max(1, min(int(max_results), _HARD_MAX_RESULTS))
    capped_chars = max(200, min(int(max_chars), _HARD_MAX_CHARS))
    depth = search_depth if search_depth in _VALID_SEARCH_DEPTHS else "basic"

    if provider is not None:
        chain: list[SearchProvider] = [provider]
    elif providers is not None:
        chain = list(providers)
    else:
        chain = build_configured_providers(allowed_providers=allowed_providers)

    if not chain:
        raise AllProvidersUnavailableError("All web search providers are unavailable or over budget.")

    attempted: set[str] = set()
    errors: list[str] = []
    for prov in chain:
        prov_name = str(getattr(prov, "name", type(prov).__name__)).lower()
        if prov_name in attempted:
            continue
        if provider is None and is_provider_exhausted(prov_name):
            errors.append(f"{prov_name}:exhausted_cooldown")
            continue
        attempted.add(prov_name)
        try:
            normalized = await _invoke_provider(
                prov,
                cleaned,
                max_results=capped_results,
                max_chars=capped_chars,
                topic=topic,
                time_range=time_range,
                start_date=start_date,
                end_date=end_date,
                search_depth=depth,
                objective=objective,
                prefer_official=prefer_official,
            )
            default_credits = (2 if depth == "advanced" else 1) if prov_name == "tavily" else (0 if prov_name == "duckduckgo" else 1)
            credits_used = int(getattr(prov, "last_credits_used", default_credits))
            logger.info(
                "search_provider_answered provider=%s results=%d credits=%d depth=%s",
                prov_name,
                len(normalized),
                credits_used,
                depth,
            )
            return {
                "query": cleaned,
                "provider": prov_name,
                "search_depth": depth,
                "topic": topic or ("news" if _NEWS_QUERY_RE.search(cleaned) else "general"),
                "credits_used": credits_used,
                "results": normalized,
            }
        except ProviderExhaustedError as exc:
            mark_provider_exhausted(prov_name, retry_after_sec=exc.retry_after_sec, reason=exc.reason)
            errors.append(f"{prov_name}:{exc.reason}")
            continue
        except httpx.TimeoutException:
            mark_provider_exhausted(prov_name, reason="timeout")
            errors.append(f"{prov_name}:timeout")
            continue
        except httpx.HTTPError as exc:
            msg = _redact_secrets(str(exc))[:140]
            mark_provider_exhausted(prov_name, reason=msg)
            errors.append(f"{prov_name}:{msg}")
            continue
        except RuntimeError as exc:
            msg = _redact_secrets(str(exc))[:140]
            if _EXHAUSTION_TEXT_RE.search(msg) or "UNAVAILABLE" in msg.upper():
                mark_provider_exhausted(prov_name, reason=msg)
                errors.append(f"{prov_name}:{msg}")
                continue
            raise

    raise AllProvidersUnavailableError(
        "All search providers unavailable (" + "; ".join(errors[:5]) + ")"
    )


@mcp.tool()
async def web_search(
    query: str,
    max_results: int = _DEFAULT_MAX_RESULTS,
    max_chars: int = _DEFAULT_MAX_CHARS,
    topic: str = "",
    time_range: str = "",
    start_date: str = "",
    end_date: str = "",
    search_depth: str = "basic",
    objective: str = "",
    prefer_official: bool = False,
    allowed_providers: str = "",
) -> str:
    """Search the public web via configured provider fallback chain (read-only, structured results)."""
    try:
        data = await run_web_search(
            query,
            max_results=max_results,
            max_chars=max_chars,
            topic=topic,
            time_range=time_range,
            start_date=start_date,
            end_date=end_date,
            search_depth=search_depth,
            objective=objective,
            prefer_official=prefer_official,
            allowed_providers=allowed_providers,
        )
        return json.dumps(data, ensure_ascii=False)
    except (ValueError, RuntimeError, httpx.HTTPError) as exc:
        raise ToolError(_redact_secrets(str(exc))) from exc


if __name__ == "__main__":
    mcp.run()
