"""Serper.dev Google Search/News REST API provider."""

from __future__ import annotations

import os
from typing import Any

import httpx

from app.mcp.servers.base import (
    DEFAULT_MAX_CHARS,
    DEFAULT_MAX_RESULTS,
    TIMEOUT_SEC,
    ProviderExhaustedError,
    normalize_result_item,
    raise_if_provider_error,
)


class SerperSearchProvider:
    """Serper.dev Google Search/News REST API client (`https://google.serper.dev/search`)."""

    name = "serper"

    def __init__(self, api_key: str | None = None, timeout_sec: float = TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("SERPER_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = DEFAULT_MAX_CHARS,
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
                raise_if_provider_error(self.name, resp)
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
                normalize_result_item(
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
