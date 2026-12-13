"""Deterministic Phase 2c post-processing for live web-research answers."""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from app.chatbot.citations import (
    INLINE_CITE_RE,
    is_valid_quote as _is_valid_quote,
    match_best_source_for_line,
    recover_grounded_anchor,
    split_multi_citations as _split_multi_citations,
)

logger = logging.getLogger(__name__)

_SOURCES_HEADING_RE = re.compile(
    r"(?:\n|^)\s*(?:#{1,3}\s*|\*{0,2})(?:Sources|Source\s+List|References)(?:\*{0,2})\s*:?\s*(?:\n|$)",
    re.IGNORECASE,
)
_UNWANTED_SECTION_RE = re.compile(
    r"(?:\n|^)\s*(?:#{1,3}\s*|\*{0,2})(?:SEARCH\s+REPORT|CONFIDENCE|WHAT\s+WAS\s+NOT\s+FOUND)(?:\*{0,2})\s*:?.*?"
    r"(?=(?:\n\s*(?:#{1,3}\s*|\*{0,2})(?:Sources|Latest|Earlier|Note:))|\Z)",
    re.IGNORECASE | re.DOTALL,
)
_LABEL_PREFIX_RE = re.compile(
    r"(^|\n|[.!?]\s+)(\s*(?:[-*•]\s*)?)\*{0,2}(?:FACT|INFERENCE|RECOMMENDATION)\*{0,2}\s*:\s*",
    re.IGNORECASE,
)
_MODEL_META_LINE_RE = re.compile(
    r"(?:^|\n)\s*(?:Found\s+via\s+query|Data\s+taken|Searches\s+performed|Search\s+queries)\s*:[^\n]*",
    re.IGNORECASE,
)
_LEADING_AS_OF_RE = re.compile(
    r"^\s*As\s+of\s+[^\n.]+?,\s*the\s+newest\s+source\s+is\s+dated\s+[^\n.]+\.\s*",
    re.IGNORECASE,
)
_UNDERSCORE_ITALICS_RE = re.compile(r"(?<![A-Za-z0-9/])_{1,2}([^_\n]{2,120}?)_{1,2}(?![A-Za-z0-9/])")
_SKIP_HEADINGS = frozenset({"latest", "earlier", "already out", "coming up", "key features", "details"})


def _strip_underscore_italics_preserving_urls(text: str) -> str:
    tokens = re.split(r"(https?://\S+)", text)
    for i in range(0, len(tokens), 2):
        tokens[i] = _UNDERSCORE_ITALICS_RE.sub(r"\1", tokens[i])
    return "".join(tokens)


def postprocess_research_response(
    text: str,
    *,
    sources: list[dict[str, Any]],
    server_date: str,
    freshness_status: str = "fresh",
    newest_source_date: str | None = None,
    is_time_sensitive: bool = False,
    stats: dict[str, Any] | None = None,
) -> tuple[str, dict[str, Any]]:
    """Deterministically clean, validate, renumber, and source-ground a web-research response."""
    updated_stats: dict[str, Any] = dict(stats or {})
    if not text or not sources:
        return text, updated_stats

    sources_match = _SOURCES_HEADING_RE.search(text)
    body = text[: sources_match.start()].rstrip() if sources_match else text.rstrip()
    original_body = body

    if is_time_sensitive:
        body = _LEADING_AS_OF_RE.sub("", body).lstrip()
    body = _UNWANTED_SECTION_RE.sub("\n", body)
    body = _LABEL_PREFIX_RE.sub(r"\1\2", body)
    body = _MODEL_META_LINE_RE.sub("", body)
    body = _strip_underscore_italics_preserving_urls(body)
    body = _split_multi_citations(body)
    body = re.sub(r"\n{3,}", "\n\n", body).strip()
    if not body and original_body.strip():
        body = _split_multi_citations(original_body.strip())

    citation_total = citation_removed = citation_quote_dropped = citation_quote_recovered = 0
    old_to_new: dict[int, int] = {}
    ordered_used_indices: list[int] = []

    def _register_source(old_idx: int) -> int:
        if old_idx not in old_to_new:
            ordered_used_indices.append(old_idx)
            old_to_new[old_idx] = len(ordered_used_indices)
        return old_to_new[old_idx]

    def _replace_citation(match: re.Match[str]) -> str:
        nonlocal citation_total, citation_removed, citation_quote_dropped, citation_quote_recovered
        citation_total += 1
        old_idx = int(match.group(1))
        quote = (match.group(2) or match.group(3) or "").strip()
        if old_idx < 1 or old_idx > len(sources):
            citation_removed += 1
            return ""
        src = sources[old_idx - 1]
        new_idx = _register_source(old_idx)
        if quote and _is_valid_quote(quote, src):
            safe_quote = quote.replace('"', "").replace("“", "").replace("”", "").strip()
            return f'[S{new_idx} "{safe_quote}"]'
        citation_quote_dropped += 1
        context_hint = f"{body[max(0, match.start() - 180):match.start()]} {quote}".strip()
        if recovered := recover_grounded_anchor(context_hint, src):
            citation_quote_recovered += 1
            safe_rec = recovered.replace('"', "").replace("“", "").replace("”", "").strip()
            return f'[S{new_idx} "{safe_rec}"]'
        return f"[S{new_idx}]"

    body = INLINE_CITE_RE.sub(_replace_citation, body)

    if not ordered_used_indices and sources:
        grounded_lines: list[str] = []
        for ln in body.splitlines():
            stripped = ln.strip()
            is_heading = (
                not stripped or stripped.lower() in _SKIP_HEADINGS
                or stripped.startswith("#") or stripped.lower().startswith("note:") or len(stripped) < 28
            )
            if not is_heading and (matched := match_best_source_for_line(stripped, sources)):
                new_idx = _register_source(matched[0])
                tag = f'[S{new_idx} "{matched[1]}"]' if matched[1] else f"[S{new_idx}]"
                ln = f"{ln.rstrip()} {tag}"
            grounded_lines.append(ln)
        body = "\n".join(grounded_lines)
        if not ordered_used_indices:
            _register_source(1)

    body = re.sub(r"[ \t]{2,}", " ", body)
    body = re.sub(r"[ \t]+([.,;:!?])", r"\1", body).strip()

    if is_time_sensitive and server_date:
        body = _LEADING_AS_OF_RE.sub("", body).lstrip()
        banner = f"As of {server_date}, the newest source is dated {newest_source_date or 'date not shown'}."
        body = f"{banner}\n\n{body}" if body else banner

    if ordered_used_indices:
        source_lines = ["Sources"]
        for new_idx, old_idx in enumerate(ordered_used_indices, start=1):
            src = sources[old_idx - 1]
            publisher = str(src.get("domain") or "Source").strip()
            title = str(src.get("title") or "Untitled").replace("\n", " ").strip()
            disp_date = str(src.get("display_date") or "date not shown").strip()
            url = str(src.get("url") or "").strip()
            source_lines.append(f"[S{new_idx}] {publisher}: {title} ({disp_date}) - {url}")
        final_text = f"{body}\n\n" + "\n".join(source_lines)
    else:
        final_text = body

    invalid_total = citation_removed + citation_quote_dropped
    updated_stats.update({
        "freshness_status": freshness_status,
        "newest_source_date": newest_source_date,
        "sources_retrieved": len(sources),
        "sources_cited": len(ordered_used_indices),
        "citation_total": citation_total,
        "citation_valid": citation_total - invalid_total,
        "citation_removed": citation_removed,
        "citation_quote_dropped": citation_quote_dropped,
        "citation_quote_recovered": citation_quote_recovered,
        "citation_removal_rate": round(invalid_total / float(citation_total), 4) if citation_total > 0 else 0.0,
    })
    logger.info("research_postprocess %s", json.dumps(updated_stats, ensure_ascii=False))
    return final_text.strip(), updated_stats
