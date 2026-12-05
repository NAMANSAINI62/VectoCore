"""Deterministic Phase 2c post-processing for live web-research answers."""

from __future__ import annotations

import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

_INLINE_CITE_RE = re.compile(
    r"\[S(\d+)(?:\s+[\"“]([^\"”\n]{1,180})[\"”])?\]",
    re.IGNORECASE,
)
_SOURCES_HEADING_RE = re.compile(
    r"(?:\n|^)\s*(?:#{1,3}\s*|\*{0,2})(?:Sources|Source\s+List|References)(?:\*{0,2})\s*:?\s*(?:\n|$)",
    re.IGNORECASE,
)
_UNWANTED_SECTION_RE = re.compile(
    r"(?:\n|^)\s*(?:#{1,3}\s*|\*{0,2})(?:SEARCH\s+REPORT|CONFIDENCE|WHAT\s+WAS\s+NOT\s+FOUND)(?:\*{0,2})\s*:?.*?(?=(?:\n\s*(?:#{1,3}\s*|\*{0,2})(?:Sources|Latest|Earlier|Note:))|\Z)",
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
    r"^\s*As\s+of\s+[^\n.]+?(?:the\s+newest\s+source\s+is\s+dated\s+[^\n.]+)?\.\s*",
    re.IGNORECASE,
)
# Strip underscore italics (_Title_ or __Title__) outside URLs and snake_case identifiers
_UNDERSCORE_ITALICS_RE = re.compile(r"(?<![A-Za-z0-9/])_{1,2}([^_\n]{2,120}?)_{1,2}(?![A-Za-z0-9/])")


def _normalize_for_match(text: str) -> str:
    """Lowercase and collapse punctuation/whitespace for resilient verbatim quote checks."""
    cleaned = re.sub(r"[^\w\s]", " ", (text or "").lower(), flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def _is_valid_quote(quote: str, source: dict[str, Any]) -> bool:
    """Validate that quote has 4-8 words, exists (normalized) in source content, and is not the title."""
    raw = (quote or "").strip()
    if not raw:
        return False
    words = raw.split()
    if not (4 <= len(words) <= 8):
        return False
    norm_quote = _normalize_for_match(raw)
    if not norm_quote or len(norm_quote.split()) < 4:
        return False
    norm_title = _normalize_for_match(str(source.get("title") or ""))
    if norm_title and (norm_quote == norm_title or norm_title.startswith(norm_quote)):
        return False
    norm_content = _normalize_for_match(str(source.get("content") or ""))
    if not norm_content:
        return False
    return norm_quote in norm_content


def _strip_underscore_italics_preserving_urls(text: str) -> str:
    """Remove `_Title_` italics without breaking URLs containing underscores."""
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
    """
    Deterministically clean, validate, renumber, and source-ground a web-research response.

    Returns (final_text, updated_research_stats).
    """
    updated_stats: dict[str, Any] = dict(stats or {})
    if not text or not sources:
        return text, updated_stats

    # 1. Strip any model-generated Sources block (rebuilt deterministically below)
    sources_match = _SOURCES_HEADING_RE.search(text)
    body = text[: sources_match.start()].rstrip() if sources_match else text.rstrip()

    # 2. Strip leading redundant "As of ..." banner, forbidden report sections, labels, meta lines, and underscore italics
    if is_time_sensitive:
        body = _LEADING_AS_OF_RE.sub("", body).lstrip()
    body = _UNWANTED_SECTION_RE.sub("\n", body)
    body = _LABEL_PREFIX_RE.sub(r"\1\2", body)
    body = _MODEL_META_LINE_RE.sub("", body)
    body = _strip_underscore_italics_preserving_urls(body)
    body = re.sub(r"\n{3,}", "\n\n", body).strip()

    # 3. Validate every [S# "quote"] citation and renumber surviving sources from S1 in order of first use
    citation_total = 0
    citation_removed = 0
    old_to_new: dict[int, int] = {}
    ordered_used_indices: list[int] = []

    def _replace_citation(match: re.Match[str]) -> str:
        nonlocal citation_total, citation_removed
        citation_total += 1
        old_idx = int(match.group(1))
        quote = (match.group(2) or "").strip()

        if old_idx < 1 or old_idx > len(sources):
            citation_removed += 1
            return ""

        src = sources[old_idx - 1]
        if not quote or not _is_valid_quote(quote, src):
            citation_removed += 1
            return ""

        if old_idx not in old_to_new:
            ordered_used_indices.append(old_idx)
            old_to_new[old_idx] = len(ordered_used_indices)
        new_idx = old_to_new[old_idx]
        safe_quote = quote.replace('"', "").replace("“", "").replace("”", "").strip()
        return f'[S{new_idx} "{safe_quote}"]'

    body = _INLINE_CITE_RE.sub(_replace_citation, body)
    # Clean up extra spaces left behind by removed invalid citations
    body = re.sub(r"[ \t]{2,}", " ", body)
    body = re.sub(r"[ \t]+([.,;:!?])", r"\1", body).strip()

    # 4. Prepend deterministic first line in code for time-sensitive answers (never duplicated)
    if is_time_sensitive and server_date:
        body = _LEADING_AS_OF_RE.sub("", body).lstrip()
        newest_label = newest_source_date or "date not shown"
        banner = f"As of {server_date}, the newest source is dated {newest_label}."
        body = f"{banner}\n\n{body}" if body else banner

    # 5. Deterministically rebuild Sources list from real retrieved source metadata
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

    citation_valid = citation_total - citation_removed
    removal_rate = round(citation_removed / float(citation_total), 4) if citation_total > 0 else 0.0
    updated_stats.update({
        "freshness_status": freshness_status,
        "newest_source_date": newest_source_date,
        "sources_retrieved": len(sources),
        "sources_cited": len(ordered_used_indices),
        "citation_total": citation_total,
        "citation_valid": citation_valid,
        "citation_removed": citation_removed,
        "citation_removal_rate": removal_rate,
    })
    logger.info("research_postprocess %s", json.dumps(updated_stats, ensure_ascii=False))
    return final_text.strip(), updated_stats
