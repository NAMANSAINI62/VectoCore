"""Modular freshness, recency-ladder, URL canonicalization, and domain ranking package."""

from app.chatbot.freshness.dates import (
    SpeedClass,
    TargetKind,
    TargetPeriod,
    classify_speed,
    detect_target_period,
    format_display_date,
    parse_result_date,
    previous_calendar_month_bounds,
)
from app.chatbot.freshness.ladder import (
    FreshnessSelection,
    FreshnessStatus,
    assign_rung,
    pick_best_rung,
)
from app.chatbot.freshness.ranking import (
    canonicalize_url,
    deduplicate_results,
    extract_domain,
    extract_topic_keywords,
    is_low_priority_source,
    is_official_domain,
)

__all__ = [
    "FreshnessSelection",
    "FreshnessStatus",
    "SpeedClass",
    "TargetKind",
    "TargetPeriod",
    "assign_rung",
    "canonicalize_url",
    "classify_speed",
    "deduplicate_results",
    "detect_target_period",
    "extract_domain",
    "extract_topic_keywords",
    "format_display_date",
    "is_low_priority_source",
    "is_official_domain",
    "parse_result_date",
    "pick_best_rung",
    "previous_calendar_month_bounds",
]
