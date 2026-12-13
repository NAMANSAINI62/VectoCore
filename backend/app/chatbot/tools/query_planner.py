"""Deterministic multi-angle research query planner and entity follow-up builder."""

from __future__ import annotations

import calendar
from datetime import date
import re
from typing import Any

from app.chatbot.freshness import TargetPeriod
from app.chatbot.tools.normalizer import clean_core_topic

RESEARCH_HINT_RE = re.compile(
    r"\b(?:compare|comparison|vs\.?|versus|list|all|top\s+\d+|best|upcoming|releases|updates|schedule|"
    r"timeline|roadmap|deep\s+dive|analysis|research|overview|summary|changes|what\s+happened|latest\s+news)\b",
    re.IGNORECASE,
)
_ENTITY_PHRASE_RE = re.compile(r"\b([A-Z][a-zA-Z0-9]+(?:\s+[A-Z][a-zA-Z0-9]+){0,2})\b")
_STOP_ENTITIES = {
    "The", "This", "That", "With", "From", "About", "Latest", "News", "Update", "Updates",
    "Today", "New", "More", "How", "Why", "What", "When", "Where", "Here", "After", "Before",
    "January", "February", "March", "April", "May", "June", "July", "August",
    "September", "October", "November", "December", "Monday", "Tuesday", "Wednesday",
    "Thursday", "Friday", "Saturday", "Sunday", "Reuters", "Bloomberg", "TechCrunch",
    "Check", "Releases", "Release", "Price", "Prices", "Rate", "Rates", "Live", "Gold",
}


def pick_angle_keyword(user_message: str, speed: str) -> str:
    low = (user_message or "").lower()
    if any(k in low for k in ("price", "cost", "stock", "nifty", "sensex", "gold", "crypto", "btc", "bhav")):
        return "price today"
    if any(k in low for k in ("score", "match", "ipl", "tournament", "vs")):
        return "score result"
    if any(k in low for k in ("movie", "series", "film", "show", "netflix", "prime", "disney")):
        return "release date schedule"
    if any(k in low for k in ("law", "act", "policy", "regulation", "ruling", "court", "compliance")):
        return "official ruling update"
    if any(k in low for k in ("version", "release", "changelog", "download", "update", "launch", "feature")):
        return "release notes update"
    if speed == "fast":
        return "breaking updates"
    return "announcement update"


def build_research_queries(
    user_message: str,
    base_query: str,
    target: TargetPeriod,
    speed: str,
    today: date,
    *,
    is_research_query: bool,
    max_queries: int,
) -> list[dict[str, str]]:
    """
    Build 1-2 queries for simple factual questions, or 3-5 distinct angle queries for
    time-sensitive / research questions using pure rules (zero extra LLM calls).
    """
    core = clean_core_topic(base_query or user_message)
    if not core:
        return []

    needs_full_loop = target.is_time_sensitive or is_research_query or bool(RESEARCH_HINT_RE.search(user_message or ""))
    month_year = f"{calendar.month_name[today.month]} {today.year}"
    period_suffix = (
        target.label
        if target.kind in ("explicit_date", "explicit_month", "explicit_year")
        else month_year
    )

    candidates: list[dict[str, str]] = []
    if not needs_full_loop:
        candidates.append({"query": core, "angle": "core", "topic": "general", "time_range": ""})
        if len(core.split()) >= 2 and max_queries >= 2:
            candidates.append({"query": f"{core} official overview", "angle": "official", "topic": "general", "time_range": ""})
    else:
        default_topic = "news" if (target.kind == "latest" and speed == "fast") else "general"
        default_range = (
            "week"
            if (target.kind == "latest" and speed == "fast")
            else ("month" if target.kind == "latest" and speed == "medium" else "")
        )

        # 1. Core topic + target period / server year+month
        q1 = core if period_suffix.lower() in core.lower() else f"{core} {period_suffix}"
        candidates.append({"query": q1, "angle": "period", "topic": default_topic, "time_range": default_range})

        # 2. Core topic + latest / news
        q2_suffix = "latest news" if speed == "fast" else "latest"
        q2 = core if q2_suffix in core.lower() else f"{core} {q2_suffix}"
        candidates.append({
            "query": q2,
            "angle": "latest",
            "topic": "news" if target.kind == "latest" else "general",
            "time_range": default_range,
        })

        # 3. Official-source query
        q3 = f"{core} official announcement" if target.is_time_sensitive else f"{core} official documentation"
        candidates.append({"query": q3, "angle": "official", "topic": "general", "time_range": ""})

        # 4. Intent-specific angle query
        angle_kw = pick_angle_keyword(user_message, speed)
        q4 = f"{core} {angle_kw}"
        if period_suffix.lower() not in q4.lower() and target.is_time_sensitive:
            q4 = f"{q4} {today.year if target.kind == 'latest' else target.label}"
        candidates.append({"query": q4, "angle": "angle", "topic": default_topic, "time_range": default_range})

    # Deduplicate case-insensitively while preserving order
    deduped: list[dict[str, str]] = []
    seen: set[str] = set()
    cap = max(1, max_queries)
    for item in candidates:
        q_clean = re.sub(r"\s+", " ", item["query"]).strip()[:200]
        key = q_clean.lower()
        if q_clean and key not in seen:
            seen.add(key)
            deduped.append({**item, "query": q_clean})
        if len(deduped) >= cap:
            break
    return deduped


def build_followup_query(
    core: str,
    results: list[dict[str, Any]],
    target: TargetPeriod,
    today: date,
    seen_queries: set[str],
) -> dict[str, str] | None:
    """Derive one follow-up query using top entity phrases discovered in Round-1 titles."""
    core_tokens = {tok.lower() for tok in re.findall(r"[a-zA-Z0-9]+", core)}
    counts: dict[str, int] = {}
    for item in results[:10]:
        title = str(item.get("title") or "")
        for match in _ENTITY_PHRASE_RE.findall(title):
            phrase = match.strip()
            if phrase in _STOP_ENTITIES or len(phrase) < 3:
                continue
            words = phrase.split()
            if all(w.lower() in core_tokens or w in _STOP_ENTITIES for w in words):
                continue
            counts[phrase] = counts.get(phrase, 0) + 1
    if not counts:
        return None
    top_entity = max(counts.items(), key=lambda kv: (kv[1], len(kv[0])))[0]
    suffix = target.label if target.kind in ("explicit_month", "explicit_year") else str(today.year)
    q = f"{core} {top_entity} {suffix}" if target.is_time_sensitive else f"{core} {top_entity}"
    q = re.sub(r"\s+", " ", q).strip()[:200]
    if q.lower() in seen_queries:
        return None
    return {"query": q, "angle": "entity_followup", "topic": "general", "time_range": ""}
