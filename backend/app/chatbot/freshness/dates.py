"""Date extraction, target-period detection, and topic-speed classification."""

from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import date, datetime, timedelta
import re
from typing import Any, Literal

from dateutil import parser as dateutil_parser

SpeedClass = Literal["fast", "medium", "slow"]
TargetKind = Literal["explicit_date", "explicit_month", "explicit_year", "latest", "timeless"]

_MONTHS = (
    "january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december",
)
_MONTH_MAP: dict[str, int] = {
    **{m: i + 1 for i, m in enumerate(_MONTHS)},
    **{m[:3]: i + 1 for i, m in enumerate(_MONTHS)},
    "sept": 9,
}
_MONTH_PAT = "|".join(sorted(_MONTH_MAP, key=len, reverse=True))

_ISO_DATE_RE = re.compile(r"\b(20\d{2}|19\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b")
_ISO_YM_RE = re.compile(r"\b(20\d{2}|19\d{2})-(0?[1-9]|1[0-2])\b")
_MDY_OR_DMY_RE = re.compile(
    rf"\b(?:({_MONTH_PAT})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?,?\s+(20\d{{2}}|19\d{{2}})|"
    rf"(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH_PAT})\.?,?\s+(20\d{{2}}|19\d{{2}}))\b",
    re.IGNORECASE,
)
_MONTH_YEAR_RE = re.compile(rf"\b({_MONTH_PAT})\.?\s+(20\d{{2}}|19\d{{2}})\b", re.IGNORECASE)
_MONTH_ONLY_RE = re.compile(rf"\b(?:in|for|of|during)\s+({_MONTH_PAT})\b", re.IGNORECASE)
_YEAR_RE = re.compile(r"\b(20\d{2}|19\d{2})\b")
_URL_DATE_RE = re.compile(r"/(20\d{2}|19\d{2})[-/](0?[1-9]|1[0-2])(?:[-/](0?[1-9]|[12]\d|3[01]))?(?:/|$|\D)")
_RELATIVE_AGE_RE = re.compile(r"\b(\d+)\s+(hour|day|week|month)s?\s+ago\b", re.IGNORECASE)
_UNIT_DAYS = {"hour": 0, "day": 1, "week": 7, "month": 30}

# Multilingual (English + Hindi + Hinglish) recency & speed fallbacks when LLM hints are absent
_LATEST_WORDS_RE = re.compile(
    r"(?:\b(?:latest|newest|current|currently|today|today's|now|recent|recently|this\s+(?:week|month)|"
    r"right\s+now|breaking|live|updates?|upcoming|new\s+release|abhi|aaj|taaza|taza|naya|nayi|naye|hal\s+hi|haali)\b|"
    r"आज|ताज़ा|ताजा|नवीनतम|अभी|हाल\s*ही|ताजा\s*खबर|समाचार|खबरें?)",
    re.IGNORECASE,
)
_FAST_TOPIC_RE = re.compile(
    r"(?:\b(?:news|breaking|headlines?|scores?|match|ipl|world\s+cup|weather|forecast|temperature|"
    r"prices?|stock|share\s+price|nifty|sensex|nasdaq|s&p|crypto|bitcoin|btc|eth|gold\s+rate|exchange\s+rate|"
    r"outage|down|status|live|today|aaj|abhi|taaza|taza|samachar|khabar|mausam|bhav|rate)\b|"
    r"समाचार|खबरें?|ताज़ा|ताजा|मौसम|भाव|कीमत|मैच|स्कोर|आज)",
    re.IGNORECASE,
)
_MEDIUM_TOPIC_RE = re.compile(
    r"(?:\b(?:releases?|released|launch(?:ed|es)?|versions?|updates?|changelog|announcements?|announced|"
    r"movies?|series|film|show|episode|season|schedule|roadmap|rankings?|ceo|president|prime\s+minister|"
    r"governor|availability|available|pricing|plans?|models?|nayi|naya|release\s+date)\b|"
    r"रिलीज़|रिलीज|लॉन्च|अपडेट|संस्करण|नवीनतम)",
    re.IGNORECASE,
)
_SLOW_TOPIC_RE = re.compile(
    r"\b(?:laws?|act|statute|regulations?|polic(?:y|ies)|constitutional|supreme\s+court|ruling|"
    r"standards?|rfc|iso\s+\d+|guidelines?|compliance|treaty|research\s+paper|clinical\s+trial)\b",
    re.IGNORECASE,
)
_TIMELESS_RE = re.compile(
    r"\b(?:what\s+is|define|definition\s+of|explain|how\s+does|history\s+of|difference\s+between|"
    r"tutorial|concept\s+of|algorithm|formula\s+for|meaning\s+of)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class TargetPeriod:
    kind: TargetKind
    year: int | None = None
    month: int | None = None
    day: int | None = None
    label: str = "latest"

    @property
    def is_time_sensitive(self) -> bool:
        return self.kind != "timeless"


def format_display_date(value: date | None) -> str:
    """Format a date as 'Dec 3, 2026' or 'date not shown'."""
    return "date not shown" if value is None else f"{value.strftime('%b')} {value.day}, {value.year}"


def previous_calendar_month_bounds(ref: date) -> tuple[date, date]:
    """Return (first_day, last_day) of the calendar month strictly preceding `ref`."""
    last_of_prev = date(ref.year, ref.month, 1) - timedelta(days=1)
    return date(last_of_prev.year, last_of_prev.month, 1), last_of_prev


def _safe_date(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _parse_explicit_period(text: str, today: date) -> TargetPeriod | None:
    """Extract an explicit date, month, or year from user text or structured LLM period hint."""
    clean = (text or "").strip()
    if not clean:
        return None
    low = clean.lower()
    if low in ("latest", "timeless"):
        return TargetPeriod(kind=low, label=low)  # type: ignore[arg-type]

    if m := _ISO_DATE_RE.search(clean):
        if dt := _safe_date(int(m[1]), int(m[2]), int(m[3])):
            return TargetPeriod("explicit_date", dt.year, dt.month, dt.day, format_display_date(dt))
    if m := _MDY_OR_DMY_RE.search(clean):
        mo = _MONTH_MAP[(m[1] or m[5]).lower()]
        d, y = int(m[2] or m[4]), int(m[3] or m[6])
        if dt := _safe_date(y, mo, d):
            return TargetPeriod("explicit_date", y, mo, d, format_display_date(dt))
    if m := _ISO_YM_RE.fullmatch(clean):
        y, mo = int(m[1]), int(m[2])
        return TargetPeriod("explicit_month", y, mo, label=f"{calendar.month_name[mo]} {y}")
    if m := _MONTH_YEAR_RE.search(clean):
        mo, y = _MONTH_MAP[m[1].lower()], int(m[2])
        return TargetPeriod("explicit_month", y, mo, label=f"{calendar.month_name[mo]} {y}")
    if m := _MONTH_ONLY_RE.search(clean):
        mo = _MONTH_MAP[m[1].lower()]
        return TargetPeriod("explicit_month", today.year, mo, label=f"{calendar.month_name[mo]} {today.year}")
    if m := _YEAR_RE.search(clean):
        y = int(m[1])
        return TargetPeriod("explicit_year", y, label=str(y))
    return None


def detect_target_period(
    user_message: str,
    today: date,
    *,
    llm_time_sensitivity: str | None = None,
    llm_target_period: str | None = None,
) -> TargetPeriod:
    """Detect explicit year/month/date, 'latest', or 'timeless' (LLM hint first, regex fallback)."""
    msg = (user_message or "").strip()
    if explicit := _parse_explicit_period(msg, today):
        if explicit.kind not in ("latest", "timeless"):
            return explicit
    if llm_parsed := _parse_explicit_period(llm_target_period or "", today):
        if llm_parsed.kind != "timeless":
            return llm_parsed

    sens = (llm_time_sensitivity or "").strip().lower()
    if sens in ("fast", "medium", "slow"):
        return TargetPeriod(kind="latest", label="latest")
    if _LATEST_WORDS_RE.search(msg) or _FAST_TOPIC_RE.search(msg) or _MEDIUM_TOPIC_RE.search(msg):
        return TargetPeriod(kind="latest", label="latest")
    if _SLOW_TOPIC_RE.search(msg) and not _TIMELESS_RE.search(msg):
        return TargetPeriod(kind="latest", label="latest")
    return TargetPeriod(kind="timeless", label="timeless")


def classify_speed(user_message: str, *, llm_speed: str | None = None) -> SpeedClass:
    """Classify topic speed into fast | medium | slow (LLM hint first, regex fallback)."""
    hint = (llm_speed or "").strip().lower()
    if hint in ("fast", "medium", "slow"):
        return hint  # type: ignore[return-value]
    msg = (user_message or "").strip()
    if _FAST_TOPIC_RE.search(msg):
        return "fast"
    if _SLOW_TOPIC_RE.search(msg):
        return "slow"
    return "medium"


def _parse_date_string(raw: str, *, today: date | None = None) -> date | None:
    """Parse ISO, RFC 2822, natural-language, or relative date strings using python-dateutil."""
    text = (raw or "").strip()
    if not text:
        return None
    if today is not None and (m_rel := _RELATIVE_AGE_RE.search(text)):
        return today - timedelta(days=int(m_rel[1]) * _UNIT_DAYS[m_rel[2].lower()])
    # Fast exact parse via python-dateutil (handles ISO 8601, RFC 2822, 'Dec 3, 2026', etc.)
    try:
        return dateutil_parser.parse(text, default=datetime(2000, 1, 1)).date()
    except (ValueError, OverflowError, TypeError):
        pass
    # Safe extraction inside longer titles (only when explicit ISO or Month+Year exists)
    if m := _ISO_DATE_RE.search(text):
        return _safe_date(int(m[1]), int(m[2]), int(m[3]))
    if m := _MDY_OR_DMY_RE.search(text):
        return _safe_date(int(m[3] or m[6]), _MONTH_MAP[(m[1] or m[5]).lower()], int(m[2] or m[4]))
    if m := _MONTH_YEAR_RE.search(text):
        return _safe_date(int(m[2]), _MONTH_MAP[m[1].lower()], 1)
    return None


def _extract_explicit_full_date(text: str) -> date | None:
    """Extract only an explicit full date (YYYY-MM-DD or Month D, YYYY) from prose."""
    if not text:
        return None
    if m := _ISO_DATE_RE.search(text):
        return _safe_date(int(m[1]), int(m[2]), int(m[3]))
    if m := _MDY_OR_DMY_RE.search(text):
        return _safe_date(int(m[3] or m[6]), _MONTH_MAP[(m[1] or m[5]).lower()], int(m[2] or m[4]))
    return None


def parse_result_date(result: dict[str, Any], *, today: date | None = None) -> date | None:
    """Extract publication date (published_date -> URL -> title -> snippet full date), rejecting future pub dates."""
    max_allowed = (today + timedelta(days=1)) if today is not None else None

    def _valid(dt: date | None) -> date | None:
        return None if (dt is None or (max_allowed is not None and dt > max_allowed)) else dt

    pub = result.get("published_date") or result.get("publishedDate") or result.get("date")
    if isinstance(pub, datetime):
        return _valid(pub.date())
    if isinstance(pub, date):
        return _valid(pub)
    if isinstance(pub, str) and (dt := _valid(_parse_date_string(pub, today=today))):
        return dt

    if m_u := _URL_DATE_RE.search(str(result.get("url") or "")):
        if dt := _valid(_safe_date(int(m_u[1]), int(m_u[2]), int(m_u[3] or 1))):
            return dt

    title = str(result.get("title") or "")
    if title and (dt := _valid(_parse_date_string(title, today=today))):
        return dt

    # Check leading snippet/content for explicit full date (e.g. "December 1, 2026") before bare year-in-title fallback
    snippet = str(result.get("content") or result.get("snippet") or "")[:700]
    if snippet and (dt := _valid(_extract_explicit_full_date(snippet))):
        return dt

    if title and (m_yr := _YEAR_RE.search(title)):
        return _valid(_safe_date(int(m_yr[1]), 1, 1))
    return None
