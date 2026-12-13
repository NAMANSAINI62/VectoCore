"""Exa Search REST API provider."""

from __future__ import annotations

import os
from typing import Any

import httpx

from app.mcp.servers.base import (
    DEFAULT_MAX_CHARS,
    DEFAULT_MAX_RESULTS,
    ISO_DATE_RE,
    TIMEOUT_SEC,
    ProviderExhaustedError,
    normalize_result_item,
    raise_if_provider_error,
)


class ExaSearchProvider:
    """
    Exa Search REST API client following the canonical `build-with-exa` specification:
    - POST https://api.exa.ai/search with `x-api-key`
    - Recommended shape: `type: "auto"`, `contents: {"highlights": true}`
    - Passes `objective` for multi-step/tool search turns
    - Sets `startPublishedDate`/`endPublishedDate` ONLY when explicit bounded ISO dates are requested
    - Omits `category` and never stacks `text`/`highlights`/`summary`
    """

    name = "exa"

    def __init__(self, api_key: str | None = None, timeout_sec: float = TIMEOUT_SEC) -> None:
        self._api_key = (api_key if api_key is not None else os.environ.get("EXA_API_KEY", "")).strip()
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    async def search(
        self,
        query: str,
        max_results: int = DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = DEFAULT_MAX_CHARS,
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
        if start_date and ISO_DATE_RE.match(start_date):
            payload["startPublishedDate"] = f"{start_date}T00:00:00.000Z"
        if end_date and ISO_DATE_RE.match(end_date):
            payload["endPublishedDate"] = f"{end_date}T23:59:59.999Z"

        try:
            async with httpx.AsyncClient(timeout=self._timeout_sec) as client:
                resp = await client.post(
                    "https://api.exa.ai/search",
                    headers={"Content-Type": "application/json", "x-api-key": self._api_key},
                    json=payload,
                )
                raise_if_provider_error(self.name, resp)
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
                normalize_result_item(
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
