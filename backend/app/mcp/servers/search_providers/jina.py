"""Jina Search REST API provider."""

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


class JinaSearchProvider:
    """Jina Search REST API client (`https://s.jina.ai/?q=...` with `Accept: application/json`)."""

    name = "jina"

    def __init__(self, api_key: str | None = None, timeout_sec: float = TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("JINA_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = DEFAULT_MAX_CHARS,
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
                raise_if_provider_error(self.name, resp)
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
                normalize_result_item(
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
