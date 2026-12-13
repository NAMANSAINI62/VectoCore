"""Five-rung recency ladder and source selection without mixing stale tiers."""

from __future__ import annotations

import calendar
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

from app.chatbot.freshness.dates import (
    SpeedClass,
    TargetPeriod,
    format_display_date,
    parse_result_date,
    previous_calendar_month_bounds,
)
from app.chatbot.freshness.ranking import (
    deduplicate_results,
    domain_matches,
    extract_domain,
    extract_topic_keywords,
    is_low_priority_source,
    is_official_domain,
    matches_topic_keywords,
    parse_domain_set,
)

FreshnessStatus = Literal["fresh", "partial", "fallback", "stale", "none"]
_SPEED_MAX_DAYS: dict[SpeedClass, int] = {"fast": 7, "medium": 30, "slow": 365}


@dataclass
class FreshnessSelection:
    selected: list[dict[str, Any]] = field(default_factory=list)
    freshness_status: FreshnessStatus = "none"
    best_rung: int | None = None
    newest_source_date: str | None = None
    dropped_count: int = 0
    total_considered: int = 0


def assign_rung(
    result_date: date | None,
    target: TargetPeriod,
    today: date,
    *,
    speed: SpeedClass = "medium",
) -> int:
    """Assign a source date to the 5-rung recency ladder (1 = freshest, 5 = oldest/undated)."""
    if target.kind == "timeless":
        return 1
    if result_date is None:
        return 5

    if target.kind == "explicit_date" and target.year and target.month and target.day:
        target_dt = date(target.year, target.month, target.day)
        if abs((target_dt - result_date).days) <= 2:
            return 1
        ref_date = min(target_dt, today)
    elif target.kind == "explicit_month" and target.year and target.month:
        if result_date.year == target.year and result_date.month == target.month:
            return 1
        last_day = calendar.monthrange(target.year, target.month)[1]
        ref_date = min(date(target.year, target.month, last_day), today)
    elif target.kind == "explicit_year" and target.year:
        if result_date.year == target.year:
            return 1
        ref_date = min(date(target.year, 12, 31), today)
    else:
        ref_date = today
        age_days = (today - result_date).days
        if age_days < -2:
            return 1 if age_days >= -30 else 5
        if age_days <= _SPEED_MAX_DAYS[speed]:
            return 1

    if target.kind in ("explicit_date", "explicit_month", "explicit_year") and target.year:
        if result_date.year > target.year or (
            target.month and result_date.year == target.year and result_date.month > target.month
        ):
            return 5

    prev_start, _ = previous_calendar_month_bounds(ref_date)
    if prev_start <= result_date <= ref_date:
        return 2
    age_from_ref = (ref_date - result_date).days
    if 0 <= age_from_ref <= 92:
        return 3
    if 0 <= age_from_ref <= 366:
        return 4
    return 5


def _rank_key(item: dict[str, Any], *, date_first: bool = False) -> tuple[Any, ...]:
    prio = 0 if item["low_priority"] else 1
    official = 1 if item["is_official"] else 0
    dt = item["parsed_date"] or date.min
    score = float(item.get("score") or 0.0)
    return (dt, prio, official, score) if date_first else (prio, official, dt, score)


def pick_best_rung(
    results: list[dict[str, Any]],
    target: TargetPeriod,
    today: date,
    *,
    speed: SpeedClass = "medium",
    max_items: int = 8,
    low_priority_domains: str | set[str] | None = None,
    deny_domains: str | set[str] | None = None,
    topic_query: str = "",
) -> FreshnessSelection:
    """Pick the first non-empty rung on the 5-rung ladder without skipping or mixing rungs."""
    deny_set = parse_domain_set(deny_domains)
    low_set = parse_domain_set(low_priority_domains)

    deduped = deduplicate_results(results)
    if topic_keywords := extract_topic_keywords(topic_query):
        relevant = [item for item in deduped if matches_topic_keywords(item, topic_keywords)]
        if relevant:
            deduped = relevant

    buckets: dict[int, list[dict[str, Any]]] = {r: [] for r in range(1, 6)}
    total_considered = 0
    for item in deduped:
        domain = str(item.get("domain") or "").strip().lower() or extract_domain(str(item.get("url") or ""))
        if domain_matches(domain, deny_set):
            continue
        total_considered += 1
        parsed_dt = parse_result_date(item, today=today)
        rung = assign_rung(parsed_dt, target, today, speed=speed)
        buckets[rung].append({
            **item,
            "domain": domain,
            "parsed_date": parsed_dt,
            "display_date": format_display_date(parsed_dt),
            "rung": rung,
            "low_priority": is_low_priority_source({**item, "domain": domain}, low_priority_domains=low_set),
            "is_official": is_official_domain(domain),
        })

    best_rung = next((r for r in range(1, 6) if buckets[r]), None)
    if best_rung is None:
        return FreshnessSelection(dropped_count=total_considered, total_considered=total_considered)

    rung_items = sorted(buckets[best_rung], key=lambda x: _rank_key(x, date_first=best_rung >= 4), reverse=True)
    if best_rung == 1:
        selected, status = rung_items[:max_items], ("fresh" if len(rung_items) >= 3 else "partial")
    elif best_rung == 2:
        selected, status = rung_items[:max_items], "fallback"
    elif best_rung == 3:
        selected, status = rung_items[: min(3, max_items)], "fallback"
    else:
        selected, status = rung_items[:1], "stale"

    dated = [item["parsed_date"] for item in selected if item.get("parsed_date") is not None]
    newest_label = format_display_date(max(dated) if dated else None)
    return FreshnessSelection(
        selected=selected,
        freshness_status=status,
        best_rung=best_rung,
        newest_source_date=newest_label,
        dropped_count=max(0, total_considered - len(selected)),
        total_considered=total_considered,
    )
