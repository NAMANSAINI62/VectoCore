"""Citation parsing, verbatim quote validation, and spaCy-backed anchor recovery."""

from __future__ import annotations

import re
from typing import Any

from spacy.lang.en.stop_words import STOP_WORDS as _ANCHOR_STOPWORDS

# Match both ASCII [S1 "..."] and full-width lenticular 【S1 "..."】 brackets
INLINE_CITE_RE = re.compile(
    r"[[\u3010]\s*S(\d+)(?:\s+(?:[\"“]([^\"”\n]{1,180})[\"”]|'([^'\n]{1,180})'))?\s*[\]\u3011]",
    re.IGNORECASE,
)
_MULTI_CITE_BRACKET_RE = re.compile(
    r"[[\u3010]\s*(S\d+(?:\s+(?:[\"“][^\"”\n]{1,180}[\"”]|'[^'\n]{1,180}'))?"
    r"(?:\s*[,;]\s*S\d+(?:\s+(?:[\"“][^\"”\n]{1,180}[\"”]|'[^'\n]{1,180}'))?)+)\s*[\]\u3011]",
    re.IGNORECASE,
)
_SINGLE_ITEM_IN_MULTI_RE = re.compile(
    r"S(\d+)(?:\s+(?:[\"“]([^\"”\n]{1,180})[\"”]|'([^'\n]{1,180})'))?",
    re.IGNORECASE,
)


def split_multi_citations(text: str) -> str:
    """Expand comma/semicolon-separated multi-citations like `[S1, S2]` into separate brackets."""
    def _expand(match: re.Match[str]) -> str:
        parts = [
            f'[S{m[1]} "{q}"]' if (q := (m[2] or m[3] or "").strip()) else f"[S{m[1]}]"
            for m in _SINGLE_ITEM_IN_MULTI_RE.finditer(match.group(1))
        ]
        return " ".join(parts) if parts else match.group(0)

    return _MULTI_CITE_BRACKET_RE.sub(_expand, text)


def normalize_for_match(text: str) -> str:
    """Lowercase and collapse punctuation/whitespace for resilient verbatim quote checks."""
    cleaned = re.sub(r"[^\w\s]", " ", (text or "").lower(), flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def is_valid_quote(quote: str, source: dict[str, Any]) -> bool:
    """Validate that quote has 4-8 words, exists in source content, and is not the title."""
    raw = (quote or "").strip()
    if not raw or "|" in raw or not (4 <= len(raw.split()) <= 8):
        return False
    norm_quote = normalize_for_match(raw)
    if not norm_quote or len(norm_quote.split()) < 4:
        return False
    norm_title = normalize_for_match(str(source.get("title") or ""))
    if norm_title and (norm_quote == norm_title or norm_title.startswith(norm_quote)):
        return False
    norm_content = normalize_for_match(str(source.get("content") or ""))
    return bool(norm_content) and norm_quote in norm_content


def content_tokens(text: str) -> set[str]:
    return {t for t in normalize_for_match(text).split() if len(t) >= 2 and t not in _ANCHOR_STOPWORDS}


def recover_grounded_anchor(hint_text: str, source: dict[str, Any]) -> str | None:
    """Find a grounded 5-7 word verbatim phrase from source content matching `hint_text`."""
    content = str(source.get("content") or "").strip()
    hint_tokens = content_tokens(hint_text)
    if not content or not hint_tokens:
        return None

    best_phrase: str | None = None
    best_score = 0
    for clause in re.split(r"(?:\n+|(?<=[.!?])\s+)", content):
        clean_clause = re.sub(r"\s+", " ", re.sub(r"[`*_#>\[\]|]+", " ", clause)).strip()
        words = clean_clause.split()
        if len(words) < 4:
            continue
        overlap = len(hint_tokens & content_tokens(clean_clause))
        if overlap < 2 and not (len(hint_tokens) == 1 and overlap == 1):
            continue
        win = min(6, len(words))
        for start in range(0, max(1, len(words) - win + 1)):
            cand = " ".join(words[start : start + win]).strip(" .,;:!?\"'“”()")
            if not (4 <= len(cand.split()) <= 8):
                continue
            cand_score = len(hint_tokens & content_tokens(cand))
            if cand_score > best_score and is_valid_quote(cand, source):
                best_score, best_phrase = cand_score, cand
    return best_phrase if best_score >= 2 else None


def match_best_source_for_line(line: str, sources: list[dict[str, Any]]) -> tuple[int, str | None] | None:
    """Match an uncited factual sentence/bullet against retrieved sources by token overlap."""
    line_tokens = content_tokens(line)
    if len(line_tokens) < 2:
        return None
    best_idx, best_overlap = None, 0
    for idx, src in enumerate(sources, start=1):
        overlap = len(line_tokens & content_tokens(str(src.get("content") or "")))
        if overlap > best_overlap:
            best_idx, best_overlap = idx, overlap
    if best_idx is None or best_overlap < 2:
        return None
    return best_idx, recover_grounded_anchor(line, sources[best_idx - 1])
