"""Compact evidence extraction and verification prompt builder (keeps payload ~1.4K-2K tokens)."""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlparse

from app.agents.strands.schemas import EvidenceItem

MAX_VERIFIER_SOURCES = 5
MAX_CHARS_PER_SOURCE_DIGEST = 800
MAX_CHARS_SINGLE_FETCH_DIGEST = 3500
MAX_DRAFT_ANSWER_CHARS = 3500

_UNTRUSTED_BLOCK_RE = re.compile(
    r'<untrusted_tool_output[^>]*tool="([^"]+)"[^>]*>\s*(?:\[UNTRUSTED DATA ONLY[^\n]*\]\s*)?(.*?)\s*</untrusted_tool_output>',
    re.IGNORECASE | re.DOTALL,
)


def _extract_domain(url: str) -> str:
    try:
        host = (urlparse(url).hostname or "").lower().strip()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def _collapse_ws(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


def extract_compact_evidence(
    retrieved_sources: list[dict[str, Any]] | None = None,
    history: list[Any] | None = None,
    *,
    max_sources: int = MAX_VERIFIER_SOURCES,
    max_chars_per_source: int = MAX_CHARS_PER_SOURCE_DIGEST,
) -> list[EvidenceItem]:
    """Build up to `max_sources` compact evidence digests from structured sources or fetched tool blocks."""
    items: list[EvidenceItem] = []

    if retrieved_sources:
        for idx, src in enumerate(retrieved_sources[:max_sources], start=1):
            url = str(src.get("url") or "").strip()
            digest = _collapse_ws(str(src.get("content") or ""))[:max_chars_per_source]
            if not digest and not url:
                continue
            items.append(
                EvidenceItem(
                    source_id=f"S{idx}",
                    title=_collapse_ws(str(src.get("title") or "Untitled"))[:140],
                    domain=str(src.get("domain") or "").strip() or _extract_domain(url),
                    url=url,
                    display_date=str(src.get("display_date") or "date not shown"),
                    digest=digest,
                )
            )
        if items:
            return items

    # Fallback for direct URL fetch (`fetch__get_page`) where tool outputs live inside SystemMessages
    if not history:
        return []

    seq = 1
    for msg in reversed(history):
        raw_content = str(getattr(msg, "content", "") or "")
        if "<untrusted_tool_output" not in raw_content:
            continue
        for tool_name, body in _UNTRUSTED_BLOCK_RE.findall(raw_content):
            if len(items) >= max_sources:
                break
            try:
                parsed = json.loads(body.strip())
            except json.JSONDecodeError:
                continue
            if not isinstance(parsed, dict):
                continue

            if tool_name == "fetch__get_page":
                url = str(parsed.get("source_url") or parsed.get("url") or "").strip()
                fetch_cap = max(max_chars_per_source, MAX_CHARS_SINGLE_FETCH_DIGEST)
                digest = _collapse_ws(str(parsed.get("content") or ""))[:fetch_cap]
                if digest:
                    items.append(
                        EvidenceItem(
                            source_id=f"S{seq}",
                            title=_collapse_ws(str(parsed.get("title") or _extract_domain(url) or "Fetched page"))[:140],
                            domain=_extract_domain(url),
                            url=url,
                            display_date="fetched live",
                            digest=digest,
                        )
                    )
                    seq += 1
            elif tool_name == "search__web_search":
                for res in (parsed.get("results") or []):
                    if len(items) >= max_sources:
                        break
                    if not isinstance(res, dict):
                        continue
                    url = str(res.get("url") or "").strip()
                    digest = _collapse_ws(str(res.get("content") or res.get("snippet") or ""))[:max_chars_per_source]
                    if not digest:
                        continue
                    items.append(
                        EvidenceItem(
                            source_id=f"S{seq}",
                            title=_collapse_ws(str(res.get("title") or "Untitled"))[:140],
                            domain=str(res.get("domain") or "") or _extract_domain(url),
                            url=url,
                            display_date=str(res.get("published_date") or "date not shown"),
                            digest=digest,
                        )
                    )
                    seq += 1
        if items:
            break

    return items


def build_verification_prompt(
    *,
    user_query: str,
    draft_answer: str,
    evidence: list[EvidenceItem],
    server_date: str = "",
) -> str:
    """Format compact verification input strictly bounded to ~1,400-2,000 tokens."""
    trimmed_draft = (draft_answer or "").strip()[:MAX_DRAFT_ANSWER_CHARS]
    source_lines = []
    for ev in evidence[:MAX_VERIFIER_SOURCES]:
        source_lines.append(
            f"[{ev.source_id}] {ev.title} | {ev.domain} | {ev.display_date} | {ev.url}\n{ev.digest}"
        )
    sources_block = "\n\n".join(source_lines)
    date_line = f"Server Date: {server_date}\n" if server_date else ""
    return (
        f"{date_line}"
        f"User Question: {(user_query or '').strip()[:300]}\n\n"
        f"Retrieved Sources:\n{sources_block}\n\n"
        f"Draft Answer To Audit:\n{trimmed_draft}"
    )
