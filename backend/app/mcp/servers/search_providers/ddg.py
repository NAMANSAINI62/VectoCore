"""Zero-key DuckDuckGo HTML fallback search provider (BeautifulSoup-backed)."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from bs4 import BeautifulSoup
import httpx

from app.mcp.servers.base import (
    DEFAULT_MAX_CHARS,
    DEFAULT_MAX_RESULTS,
    TIMEOUT_SEC,
    ProviderExhaustedError,
    normalize_result_item,
    raise_if_provider_error,
)

_DDG_BOT_CHALLENGE_RE = re.compile(r"(?:anomaly-modal|captcha|bots\s+use\s+duckduckgo)", re.IGNORECASE)


class DuckDuckGoSearchProvider:
    """Zero-key fallback via DuckDuckGo HTML endpoint (`https://html.duckduckgo.com/html/`)."""

    name = "duckduckgo"

    def __init__(self, timeout_sec: float = TIMEOUT_SEC) -> None:
        self._timeout_sec = float(timeout_sec)
        self.last_credits_used: int = 0

    @staticmethod
    def _clean_ddg_href(raw_href: str) -> str:
        href = (raw_href or "").strip()
        if "uddg=" in href:
            qs = parse_qs(urlparse(href).query)
            if qs.get("uddg"):
                return unquote(qs["uddg"][0])
        return f"https:{href}" if href.startswith("//") else href

    async def search(
        self,
        query: str,
        max_results: int = DEFAULT_MAX_RESULTS,
        *,
        max_chars: int = DEFAULT_MAX_CHARS,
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
                raise_if_provider_error(self.name, resp)
                body = resp.text or ""
        except httpx.TimeoutException as exc:
            raise ProviderExhaustedError(self.name, "request timed out") from exc

        if _DDG_BOT_CHALLENGE_RE.search(body):
            raise ProviderExhaustedError(self.name, "bot challenge returned")

        soup = BeautifulSoup(body, "html.parser")
        anchors = soup.select("a.result__a")
        snippets = soup.select(".result__snippet")
        results: list[dict[str, Any]] = []
        for idx, anchor in enumerate(anchors):
            url = self._clean_ddg_href(str(anchor.get("href") or ""))
            if not url.startswith(("http://", "https://")):
                continue
            title = re.sub(r"\s+", " ", anchor.get_text(" ", strip=True))
            snippet = re.sub(r"\s+", " ", snippets[idx].get_text(" ", strip=True)) if idx < len(snippets) else ""
            results.append(
                normalize_result_item(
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
