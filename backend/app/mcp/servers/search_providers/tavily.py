"""Tavily Search REST API provider."""

from __future__ import annotations

import os
from typing import Any

import httpx

from app.mcp.servers.base import (
    DEFAULT_MAX_CHARS,
    DEFAULT_MAX_RESULTS,
    ISO_DATE_RE,
    NEWS_QUERY_RE,
    TIMEOUT_SEC,
    VALID_SEARCH_DEPTHS,
    VALID_TIME_RANGES,
    VALID_TOPICS,
    ProviderExhaustedError,
    normalize_result_item,
    raise_if_provider_error,
)


class TavilySearchProvider:
    """Tavily Search REST API client reading TAVILY_API_KEY from its own process environment."""

    name = "tavily"

    def __init__(self, api_key: str | None = None, timeout_sec: float = TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("TAVILY_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = DEFAULT_MAX_CHARS,
        topic: str = "",
        time_range: str = "",
        start_date: str = "",
        end_date: str = "",
        search_depth: str = "basic",
        **_extra: Any,
    ) -> list[dict[str, Any]]:
        if not self._api_key:
            raise ProviderExhaustedError(self.name, "missing TAVILY_API_KEY")

        depth = search_depth if search_depth in VALID_SEARCH_DEPTHS else "basic"
        credits_per_call = 2 if depth == "advanced" else 1
        resolved_topic = topic.lower().strip() if topic else ("news" if NEWS_QUERY_RE.search(query) else "general")
        if resolved_topic not in VALID_TOPICS:
            resolved_topic = "general"

        resolved_time_range = time_range.lower().strip() if time_range else ""
        if resolved_time_range not in VALID_TIME_RANGES:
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
        if start_date and ISO_DATE_RE.match(start_date):
            payload["start_date"] = start_date
            base_payload["start_date"] = start_date
        if end_date and ISO_DATE_RE.match(end_date):
            payload["end_date"] = end_date
            base_payload["end_date"] = end_date

        credits_used = 0
        try:
            async with httpx.AsyncClient(timeout=self._timeout_sec) as client:
                resp = await client.post("https://api.tavily.com/search", json=payload)
                raise_if_provider_error(self.name, resp)
                credits_used += credits_per_call
                data = resp.json()
                raw_items = data.get("results") or []
                if resolved_topic == "news" and not raw_items:
                    fallback_payload = dict(base_payload)
                    if resolved_time_range:
                        fallback_payload["time_range"] = resolved_time_range
                    resp = await client.post("https://api.tavily.com/search", json=fallback_payload)
                    raise_if_provider_error(self.name, resp)
                    credits_used += credits_per_call
                    data = resp.json()
                    raw_items = data.get("results") or []
        except httpx.TimeoutException as exc:
            raise ProviderExhaustedError(self.name, "request timed out") from exc

        self.last_credits_used = credits_used
        return [normalize_result_item(item, max_chars=max_chars) for item in raw_items[:max_results]]
