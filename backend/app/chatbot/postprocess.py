"""Deterministic Phase 2c post-processing for live web-research answers."""

from __future__ import annotations

import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

# Match both ASCII [S1 "..."] and full-width lenticular 【S1 "..."】 brackets (allowing apostrophes like NASA's inside double quotes)
_INLINE_CITE_RE = re.compile(
    r"[[\u3010]\s*S(\d+)(?:\s+(?:[\"“]([^\"”\n]{1,180})[\"”]|'([^'\n]{1,180})'))?\s*[\]\u3011]",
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
    r"^\s*As\s+of\s+[^\n.]+?,\s*the\s+newest\s+source\s+is\s+dated\s+[^\n.]+\.\s*",
    re.IGNORECASE,
)
_MULTI_CITE_BRACKET_RE = re.compile(
    r"[[\u3010]\s*(S\d+(?:\s+(?:[\"“][^\"”\n]{1,180}[\"”]|'[^'\n]{1,180}'))?(?:\s*[,;]\s*S\d+(?:\s+(?:[\"“][^\"”\n]{1,180}[\"”]|'[^'\n]{1,180}'))?)+)\s*[\]\u3011]",
    re.IGNORECASE,
)
_SINGLE_ITEM_IN_MULTI_RE = re.compile(
    r"S(\d+)(?:\s+(?:[\"“]([^\"”\n]{1,180})[\"”]|'([^'\n]{1,180})'))?",
    re.IGNORECASE,
)


def _split_multi_citations(text: str) -> str:
    """Expand comma/semicolon-separated multi-citations like `[S1, S2]` or `[S1 "a", S2 "b"]` into separate brackets."""
    def _expand(match: re.Match[str]) -> str:
        inner = match.group(1)
        parts: list[str] = []
        for item in _SINGLE_ITEM_IN_MULTI_RE.finditer(inner):
            idx = item.group(1)
            q = (item.group(2) or item.group(3) or "").strip()
            parts.append(f'[S{idx} "{q}"]' if q else f"[S{idx}]")
        return " ".join(parts) if parts else match.group(0)

    return _MULTI_CITE_BRACKET_RE.sub(_expand, text)
# Strip underscore italics (_Title_ or __Title__) outside URLs and snake_case identifiers
_UNDERSCORE_ITALICS_RE = re.compile(r"(?<![A-Za-z0-9/])_{1,2}([^_\n]{2,120}?)_{1,2}(?![A-Za-z0-9/])")

_ANCHOR_STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has",
    "had", "will", "would", "could", "should", "into", "over", "about", "after", "before",
    "between", "under", "their", "there", "these", "those", "which", "while", "where", "when",
    "what", "also", "more", "most", "some", "such", "than", "then", "they", "been", "being",
}


def _normalize_for_match(text: str) -> str:
    """Lowercase and collapse punctuation/whitespace for resilient verbatim quote checks."""
    cleaned = re.sub(r"[^\w\s]", " ", (text or "").lower(), flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def _is_valid_quote(quote: str, source: dict[str, Any]) -> bool:
    """Validate that quote has 4-8 words, exists (normalized) in source content, and is not the title."""
    raw = (quote or "").strip()
    if not raw or "|" in raw:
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


def _content_tokens(text: str) -> set[str]:
    norm = _normalize_for_match(text)
    return {t for t in norm.split() if len(t) >= 2 and t not in _ANCHOR_STOPWORDS}


def _recover_grounded_anchor(hint_text: str, source: dict[str, Any]) -> str | None:
    """Find a grounded 5-7 word verbatim phrase from source content matching `hint_text` (never title)."""
    content = str(source.get("content") or "").strip()
    if not content:
        return None
    hint_tokens = _content_tokens(hint_text)
    if not hint_tokens:
        return None

    # Split content into clean single-clause segments (avoiding markdown tables/pipes/headings)
    raw_clauses = re.split(r"(?:\n+|(?<=[.!?])\s+)", content)
    best_phrase: str | None = None
    best_score = 0

    for clause in raw_clauses:
        clean_clause = re.sub(r"[`*_#>\[\]|]+", " ", clause)
        clean_clause = re.sub(r"\s+", " ", clean_clause).strip()
        words = clean_clause.split()
        if len(words) < 4:
            continue
        clause_tokens = _content_tokens(clean_clause)
        overlap = len(hint_tokens & clause_tokens)
        if overlap < 2 and not (len(hint_tokens) == 1 and overlap == 1):
            continue

        # Slide a 5-6 word window across the matching clause to pick the sharpest verbatim span
        win = min(6, len(words))
        for start in range(0, max(1, len(words) - win + 1)):
            cand = " ".join(words[start : start + win]).strip(" .,;:!?\"'“”()")
            cand_words = cand.split()
            if not (4 <= len(cand_words) <= 8):
                continue
            cand_score = len(hint_tokens & _content_tokens(cand))
            if cand_score > best_score and _is_valid_quote(cand, source):
                best_score = cand_score
                best_phrase = cand
    return best_phrase if best_score >= 2 else None


def _match_best_source_for_line(line: str, sources: list[dict[str, Any]]) -> tuple[int, str | None] | None:
    """Match an uncited factual sentence/bullet against retrieved sources by content token overlap."""
    line_tokens = _content_tokens(line)
    if len(line_tokens) < 2:
        return None
    best_idx: int | None = None
    best_overlap = 0
    for idx, src in enumerate(sources, start=1):
        src_tokens = _content_tokens(str(src.get("content") or ""))
        overlap = len(line_tokens & src_tokens)
        if overlap > best_overlap:
            best_overlap = overlap
            best_idx = idx
    if best_idx is None or best_overlap < 2:
        return None
    anchor = _recover_grounded_anchor(line, sources[best_idx - 1])
    return best_idx, anchor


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

    Citation retention policy:
      - Nonexistent source IDs (e.g. [S99 ...]) are always removed.
      - Existing source IDs with valid 4-8 word grounded verbatim quotes keep jump-to-line anchors.
      - Existing source IDs whose quote failed strict verbatim validation recover a grounded
        verbatim anchor from that source if available, or downgrade cleanly to source-level [S#]
        so real retrieved source links are NEVER silently lost.
      - If a model emitted zero citations at all, match factual lines back to retrieved sources
        so every live web-search reply carries real clickable citations and a Sources list.
    """
    updated_stats: dict[str, Any] = dict(stats or {})
    if not text or not sources:
        return text, updated_stats

    # 1. Strip any model-generated Sources block (rebuilt deterministically below)
    sources_match = _SOURCES_HEADING_RE.search(text)
    body = text[: sources_match.start()].rstrip() if sources_match else text.rstrip()

    # 2. Strip leading redundant "As of ..., the newest source is dated ..." banner, forbidden sections, labels, meta lines, italics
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

    # 3. Validate every [S# "quote"] / 【S# "quote"】 citation and renumber surviving sources from S1
    citation_total = 0
    citation_removed = 0
    citation_quote_dropped = 0
    citation_quote_recovered = 0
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

        # Nonexistent source index -> remove completely (hallucinated citation)
        if old_idx < 1 or old_idx > len(sources):
            citation_removed += 1
            return ""

        src = sources[old_idx - 1]
        new_idx = _register_source(old_idx)

        if quote and _is_valid_quote(quote, src):
            safe_quote = quote.replace('"', "").replace("“", "").replace("”", "").strip()
            return f'[S{new_idx} "{safe_quote}"]'

        # Valid source ID, but quote was missing, title-only, too short/long, or slightly paraphrased:
        # Attempt grounded verbatim anchor recovery from surrounding text / quote; otherwise keep source-level [S#]
        citation_quote_dropped += 1
        start_ctx = max(0, match.start() - 180)
        context_hint = f"{body[start_ctx:match.start()]} {quote}".strip()
        recovered = _recover_grounded_anchor(context_hint, src)
        if recovered:
            citation_quote_recovered += 1
            safe_rec = recovered.replace('"', "").replace("“", "").replace("”", "").strip()
            return f'[S{new_idx} "{safe_rec}"]'
        return f"[S{new_idx}]"

    body = _INLINE_CITE_RE.sub(_replace_citation, body)

    # 4. Safety net: if model emitted ZERO valid citations across the entire answer, ground factual lines automatically
    if not ordered_used_indices and sources:
        grounded_lines: list[str] = []
        for ln in body.splitlines():
            stripped = ln.strip()
            is_heading = (
                not stripped
                or stripped.lower() in ("latest", "earlier", "already out", "coming up", "key features", "details")
                or stripped.startswith("#")
                or stripped.lower().startswith("note:")
                or len(stripped) < 28
            )
            if not is_heading:
                matched = _match_best_source_for_line(stripped, sources)
                if matched is not None:
                    src_idx, anchor = matched
                    new_idx = _register_source(src_idx)
                    tag = f'[S{new_idx} "{anchor}"]' if anchor else f"[S{new_idx}]"
                    ln = f"{ln.rstrip()} {tag}"
            grounded_lines.append(ln)
        body = "\n".join(grounded_lines)
        # If even token matching found nothing (e.g., translated response), still expose top source so Sources is never empty
        if not ordered_used_indices:
            _register_source(1)

    # Clean up extra spaces left behind by removed invalid citations
    body = re.sub(r"[ \t]{2,}", " ", body)
    body = re.sub(r"[ \t]+([.,;:!?])", r"\1", body).strip()

    # 5. Prepend deterministic first line in code for time-sensitive answers (never duplicated)
    if is_time_sensitive and server_date:
        body = _LEADING_AS_OF_RE.sub("", body).lstrip()
        newest_label = newest_source_date or "date not shown"
        banner = f"As of {server_date}, the newest source is dated {newest_label}."
        body = f"{banner}\n\n{body}" if body else banner

    # 6. Deterministically rebuild Sources list from real retrieved source metadata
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

    citation_valid = citation_total - citation_removed - citation_quote_dropped
    invalid_total = citation_removed + citation_quote_dropped
    removal_rate = round(invalid_total / float(citation_total), 4) if citation_total > 0 else 0.0
    updated_stats.update({
        "freshness_status": freshness_status,
        "newest_source_date": newest_source_date,
        "sources_retrieved": len(sources),
        "sources_cited": len(ordered_used_indices),
        "citation_total": citation_total,
        "citation_valid": citation_valid,
        "citation_removed": citation_removed,
        "citation_quote_dropped": citation_quote_dropped,
        "citation_quote_recovered": citation_quote_recovered,
        "citation_removal_rate": removal_rate,
    })
    logger.info("research_postprocess %s", json.dumps(updated_stats, ensure_ascii=False))
    return final_text.strip(), updated_stats
