"""Read-only Web Search MCP server (`search__web_search`) backed by Tavily."""

from __future__ import annotations

import inspect
import json
import os
import re
from typing import Any, Protocol
from urllib.parse import urlparse

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

mcp = MCPServer("search")

_DEFAULT_MAX_RESULTS = 8
_HARD_MAX_RESULTS = 15
_DEFAULT_MAX_CHARS = 1500
_HARD_MAX_CHARS = 4000
_MAX_QUERY_CHARS = 300
_TIMEOUT_SEC = 10.0

_VALID_TOPICS = {"general", "news", "finance"}
_VALID_TIME_RANGES = {"", "day", "week", "month", "year", "d", "w", "m", "y"}
_VALID_SEARCH_DEPTHS = {"basic", "advanced"}
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_NEWS_QUERY_RE = re.compile(
    r"(?:\b(?:news|breaking|headline|headlines|latest|today|recent|samachar|khabar|taaza|taza|aaj|abhi|nifty|sensex|ipl|match|score|noticias|actualit[ée]s|nachrichten)\b|"
    r"समाचार|खबर|खबरें|ताज़ा|ताजा|नवीनतम|आज|अभी|मैच|स्कोर)",
    re.IGNORECASE,
)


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
    ) -> list[dict[str, Any]]:
        if not self._api_key:
            raise RuntimeError("Search provider UNAVAILABLE: missing TAVILY_API_KEY.")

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
        async with httpx.AsyncClient(timeout=self._timeout_sec) as client:
            resp = await client.post("https://api.tavily.com/search", json=payload)
            resp.raise_for_status()
            credits_used += credits_per_call
            data = resp.json()
            raw_items = data.get("results") or []
            if resolved_topic == "news" and not raw_items:
                fallback_payload = dict(base_payload)
                if resolved_time_range:
                    fallback_payload["time_range"] = resolved_time_range
                resp = await client.post("https://api.tavily.com/search", json=fallback_payload)
                resp.raise_for_status()
                credits_used += credits_per_call
                data = resp.json()
                raw_items = data.get("results") or []

        self.last_credits_used = credits_used
        return [_normalize_result_item(item, max_chars=max_chars) for item in raw_items[:max_results]]


async def run_web_search(
    query: str,
    provider: SearchProvider | None = None,
    *,
    max_results: int = _DEFAULT_MAX_RESULTS,
    max_chars: int = _DEFAULT_MAX_CHARS,
    topic: str = "",
    time_range: str = "",
    start_date: str = "",
    end_date: str = "",
    search_depth: str = "basic",
) -> dict[str, Any]:
    cleaned = (query or "").strip()
    if not cleaned or len(cleaned) > _MAX_QUERY_CHARS:
        raise ValueError(f"Query must be 1..{_MAX_QUERY_CHARS} characters.")
    capped_results = max(1, min(int(max_results), _HARD_MAX_RESULTS))
    capped_chars = max(200, min(int(max_chars), _HARD_MAX_CHARS))
    depth = search_depth if search_depth in _VALID_SEARCH_DEPTHS else "basic"
    prov = provider or TavilySearchProvider()

    search_fn = prov.search
    sig = inspect.signature(search_fn)
    params = sig.parameters
    accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    extra_kwargs: dict[str, Any] = {
        "max_chars": capped_chars,
        "topic": topic,
        "time_range": time_range,
        "start_date": start_date,
        "end_date": end_date,
        "search_depth": depth,
    }
    call_kwargs = {k: v for k, v in extra_kwargs.items() if accepts_var_kw or k in params}
    raw_results = await search_fn(cleaned, max_results=capped_results, **call_kwargs)
    normalized = [_normalize_result_item(item, max_chars=capped_chars) for item in raw_results[:capped_results]]
    credits_used = int(getattr(prov, "last_credits_used", 2 if depth == "advanced" else 1))
    return {
        "query": cleaned,
        "provider": "tavily" if isinstance(prov, TavilySearchProvider) else type(prov).__name__,
        "search_depth": depth,
        "topic": topic or ("news" if _NEWS_QUERY_RE.search(cleaned) else "general"),
        "credits_used": credits_used,
        "results": normalized,
    }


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
) -> str:
    """Search the public web for current information (read-only, structured results)."""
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
        )
        return json.dumps(data, ensure_ascii=False)
    except (ValueError, RuntimeError, httpx.HTTPError) as exc:
        raise ToolError(str(exc)) from exc


if __name__ == "__main__":
    mcp.run()
