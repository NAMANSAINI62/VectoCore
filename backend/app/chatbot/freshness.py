"""Pure freshness, recency-ladder, URL canonicalization, and domain ranking helpers."""

from __future__ import annotations

import calendar
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from email.utils import parsedate_to_datetime
import re
from typing import Any, Literal
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

SpeedClass = Literal["fast", "medium", "slow"]
TargetKind = Literal["explicit_date", "explicit_month", "explicit_year", "latest", "timeless"]
FreshnessStatus = Literal["fresh", "partial", "fallback", "stale", "none"]

_MONTH_MAP: dict[str, int] = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}
_MONTH_NAMES_RE = (
    r"january|february|march|april|may|june|july|august|september|october|november|december|"
    r"jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec"
)

_EXPLICIT_ISO_DATE_RE = re.compile(r"\b(20\d{2}|19\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b")
_EXPLICIT_MONTH_DAY_YEAR_RE = re.compile(
    rf"\b({_MONTH_NAMES_RE})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?,?\s+(20\d{{2}}|19\d{{2}})\b",
    re.IGNORECASE,
)
_EXPLICIT_DAY_MONTH_YEAR_RE = re.compile(
    rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH_NAMES_RE})\.?,?\s+(20\d{{2}}|19\d{{2}})\b",
    re.IGNORECASE,
)
_EXPLICIT_MONTH_YEAR_RE = re.compile(
    rf"\b({_MONTH_NAMES_RE})\.?\s+(20\d{{2}}|19\d{{2}})\b",
    re.IGNORECASE,
)
_EXPLICIT_MONTH_ONLY_RE = re.compile(
    rf"\b(?:in|for|of|during)\s+({_MONTH_NAMES_RE})\b",
    re.IGNORECASE,
)
_EXPLICIT_YEAR_RE = re.compile(r"\b(20\d{2}|19\d{2})\b")
_URL_FULL_DATE_RE = re.compile(r"/(20\d{2}|19\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])(?:/|$|\D)")
_URL_YEAR_MONTH_RE = re.compile(r"/(20\d{2}|19\d{2})[-/](0?[1-9]|1[0-2])(?:/|$|\D)")
_RELATIVE_AGE_RE = re.compile(r"\b(\d+)\s+(hour|hours|day|days|week|weeks|month|months)\s+ago\b", re.IGNORECASE)

# Multilingual (English + Hindi + Hinglish) recency & speed keywords
_LATEST_WORDS_RE = re.compile(
    r"(?:\b(?:latest|newest|current|currently|today|today's|now|recent|recently|this\s+week|this\s+month|"
    r"right\s+now|breaking|live|update|updates|upcoming|new\s+release|abhi|aaj|taaza|taza|naya|nayi|naye|hal\s+hi|haali)\b|"
    r"आज|ताज़ा|ताजा|नवीनतम|अभी|हाल\s*ही|ताजा\s*खबर|समाचार|खबर|खबरें)",
    re.IGNORECASE,
)
_FAST_TOPIC_RE = re.compile(
    r"(?:\b(?:news|breaking|headline|headlines|score|scores|match|ipl|world\s+cup|weather|forecast|temperature|"
    r"price|prices|stock|share\s+price|nifty|sensex|nasdaq|s&p|crypto|bitcoin|btc|eth|gold\s+rate|exchange\s+rate|"
    r"outage|down|status|live|today|aaj|abhi|taaza|taza|samachar|khabar|mausam|bhav|rate)\b|"
    r"समाचार|खबर|खबरें|ताज़ा|ताजा|मौसम|भाव|कीमत|मैच|स्कोर|आज)",
    re.IGNORECASE,
)
_MEDIUM_TOPIC_RE = re.compile(
    r"(?:\b(?:release|releases|released|launch|launched|launches|version|versions|update|updates|changelog|"
    r"announcement|announced|movie|movies|series|film|show|episode|season|schedule|roadmap|ranking|rankings|"
    r"ceo|president|prime\s+minister|governor|availability|available|pricing|plan|plans|model|models|"
    r"nayi|naya|release\s+date)\b|"
    r"रिलीज़|रिलीज|लॉन्च|अपडेट|संस्करण|नवीनतम)",
    re.IGNORECASE,
)
_SLOW_TOPIC_RE = re.compile(
    r"\b(?:law|laws|act|statute|regulation|regulations|policy|policies|constitutional|supreme\s+court|ruling|"
    r"standard|standards|rfc|iso\s+\d+|guideline|guidelines|compliance|treaty|research\s+paper|clinical\s+trial)\b",
    re.IGNORECASE,
)
_TIMELESS_RE = re.compile(
    r"\b(?:what\s+is|define|definition\s+of|explain|how\s+does|history\s+of|difference\s+between|tutorial|"
    r"concept\s+of|algorithm|formula\s+for|meaning\s+of)\b",
    re.IGNORECASE,
)

_LIVE_TICKER_RE = re.compile(
    r"\b(?:\d+\s+(?:min|mins|minute|minutes|hr|hrs|hour|hours)\s+ago|live\s+(?:updates|blog|ticker|feed|coverage)|breaking\s+live)\b",
    re.IGNORECASE,
)
_OFFICIAL_DOMAIN_HINTS = (".gov", ".edu", ".org", "docs.", "blog.", "developer.", "support.", "release", "github.com")
_TRACKING_PARAMS = {
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
    "fbclid", "gclid", "mc_cid", "mc_eid", "ref", "ref_src", "source", "spm",
}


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


@dataclass
class FreshnessSelection:
    selected: list[dict[str, Any]] = field(default_factory=list)
    freshness_status: FreshnessStatus = "none"
    best_rung: int | None = None
    newest_source_date: str | None = None
    dropped_count: int = 0
    total_considered: int = 0


def format_display_date(value: date | None) -> str:
    """Format a date as 'Dec 3, 2026' or 'date not shown'."""
    if value is None:
        return "date not shown"
    return f"{value.strftime('%b')} {value.day}, {value.year}"


def extract_domain(url: str) -> str:
    try:
        host = (urlparse(url).hostname or "").lower().strip()
        return host[4:] if host.startswith("www.") else host
    except Exception:
        return ""


def canonicalize_url(url: str) -> str:
    """Normalize a URL for deduplication (strip tracking params, fragments, trailing slash, www)."""
    raw = (url or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlparse(raw)
        scheme = (parsed.scheme or "https").lower()
        host = (parsed.hostname or "").lower()
        if host.startswith("www."):
            host = host[4:]
        port = f":{parsed.port}" if parsed.port and parsed.port not in (80, 443) else ""
        path = re.sub(r"/+", "/", parsed.path or "/").rstrip("/") or "/"
        kept_qs = [
            (k, v)
            for k, v in parse_qsl(parsed.query, keep_blank_values=False)
            if k.lower() not in _TRACKING_PARAMS and not k.lower().startswith("utm_")
        ]
        kept_qs.sort()
        return urlunparse((scheme, f"{host}{port}", path, "", urlencode(kept_qs), ""))
    except Exception:
        return raw.lower().rstrip("/")


def previous_calendar_month_bounds(ref: date) -> tuple[date, date]:
    """Return (first_day, last_day) of the calendar month strictly preceding `ref`."""
    first_of_ref = date(ref.year, ref.month, 1)
    last_of_prev = first_of_ref - timedelta(days=1)
    first_of_prev = date(last_of_prev.year, last_of_prev.month, 1)
    return first_of_prev, last_of_prev


def _safe_date(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _parse_llm_target_period(raw: str | None, today: date) -> TargetPeriod | None:
    text = (raw or "").strip()
    if not text:
        return None
    low = text.lower()
    if low == "latest":
        return TargetPeriod(kind="latest", label="latest")
    if low == "timeless":
        return TargetPeriod(kind="timeless", label="timeless")
    m_iso = re.fullmatch(r"(20\d{2}|19\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])", text)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        dt = _safe_date(y, mo, d)
        if dt:
            return TargetPeriod(kind="explicit_date", year=y, month=mo, day=d, label=format_display_date(dt))
    m_ym = re.fullmatch(r"(20\d{2}|19\d{2})-(0?[1-9]|1[0-2])", text)
    if m_ym:
        y, mo = int(m_ym.group(1)), int(m_ym.group(2))
        return TargetPeriod(kind="explicit_month", year=y, month=mo, label=f"{calendar.month_name[mo]} {y}")
    m_y = re.fullmatch(r"(20\d{2}|19\d{2})", text)
    if m_y:
        y = int(m_y.group(1))
        return TargetPeriod(kind="explicit_year", year=y, label=str(y))
    return _detect_explicit_period_regex(text, today)


def _detect_explicit_period_regex(text: str, today: date) -> TargetPeriod | None:
    m_iso = _EXPLICIT_ISO_DATE_RE.search(text)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        dt = _safe_date(y, mo, d)
        if dt:
            return TargetPeriod(kind="explicit_date", year=y, month=mo, day=d, label=format_display_date(dt))

    m_mdy = _EXPLICIT_MONTH_DAY_YEAR_RE.search(text)
    if m_mdy:
        mo = _MONTH_MAP[m_mdy.group(1).lower()]
        d, y = int(m_mdy.group(2)), int(m_mdy.group(3))
        dt = _safe_date(y, mo, d)
        if dt:
            return TargetPeriod(kind="explicit_date", year=y, month=mo, day=d, label=format_display_date(dt))

    m_dmy = _EXPLICIT_DAY_MONTH_YEAR_RE.search(text)
    if m_dmy:
        d = int(m_dmy.group(1))
        mo = _MONTH_MAP[m_dmy.group(2).lower()]
        y = int(m_dmy.group(3))
        dt = _safe_date(y, mo, d)
        if dt:
            return TargetPeriod(kind="explicit_date", year=y, month=mo, day=d, label=format_display_date(dt))

    m_my = _EXPLICIT_MONTH_YEAR_RE.search(text)
    if m_my:
        mo = _MONTH_MAP[m_my.group(1).lower()]
        y = int(m_my.group(2))
        return TargetPeriod(kind="explicit_month", year=y, month=mo, label=f"{calendar.month_name[mo]} {y}")

    m_mo = _EXPLICIT_MONTH_ONLY_RE.search(text)
    if m_mo:
        mo = _MONTH_MAP[m_mo.group(1).lower()]
        return TargetPeriod(kind="explicit_month", year=today.year, month=mo, label=f"{calendar.month_name[mo]} {today.year}")

    m_yr = _EXPLICIT_YEAR_RE.search(text)
    if m_yr:
        y = int(m_yr.group(1))
        return TargetPeriod(kind="explicit_year", year=y, label=str(y))

    return None


def detect_target_period(
    user_message: str,
    today: date,
    *,
    llm_time_sensitivity: str | None = None,
    llm_target_period: str | None = None,
) -> TargetPeriod:
    """Detect explicit year/month/date, 'latest', or 'timeless' (LLM hint first, multilingual regex fallback)."""
    msg = (user_message or "").strip()

    # 1. Explicit date/month/year in user text or LLM hint always takes precedence
    explicit = _detect_explicit_period_regex(msg, today)
    if explicit is not None:
        return explicit

    llm_parsed = _parse_llm_target_period(llm_target_period, today)
    if llm_parsed is not None and llm_parsed.kind != "timeless":
        return llm_parsed

    # 2. Structured LLM time_sensitivity hint (fast / medium / slow -> latest)
    sens = (llm_time_sensitivity or "").strip().lower()
    if sens in ("fast", "medium", "slow"):
        return TargetPeriod(kind="latest", label="latest")

    # 3. Multilingual regex fallback (English + Hindi + Hinglish)
    if _LATEST_WORDS_RE.search(msg):
        return TargetPeriod(kind="latest", label="latest")

    if _FAST_TOPIC_RE.search(msg) or _MEDIUM_TOPIC_RE.search(msg):
        return TargetPeriod(kind="latest", label="latest")

    if _SLOW_TOPIC_RE.search(msg) and not _TIMELESS_RE.search(msg):
        return TargetPeriod(kind="latest", label="latest")

    if sens == "timeless" or _TIMELESS_RE.search(msg):
        return TargetPeriod(kind="timeless", label="timeless")

    return TargetPeriod(kind="timeless", label="timeless")


def classify_speed(user_message: str, *, llm_speed: str | None = None) -> SpeedClass:
    """Classify topic speed into fast | medium | slow (LLM hint first, multilingual regex fallback)."""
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
    text = (raw or "").strip()
    if not text:
        return None
    # ISO 8601 (e.g. 2026-12-03 or 2026-12-03T14:20:00Z)
    m_iso = _EXPLICIT_ISO_DATE_RE.search(text)
    if m_iso:
        return _safe_date(int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3)))
    # RFC 2822 (e.g. "Tue, 11 Mar 2025 17:00:00 GMT" from Tavily news)
    try:
        parsed_dt = parsedate_to_datetime(text)
        if parsed_dt is not None:
            return parsed_dt.date()
    except (TypeError, ValueError, IndexError):
        pass
    # Month Day, Year or Day Month Year
    m_mdy = _EXPLICIT_MONTH_DAY_YEAR_RE.search(text)
    if m_mdy:
        return _safe_date(int(m_mdy.group(3)), _MONTH_MAP[m_mdy.group(1).lower()], int(m_mdy.group(2)))
    m_dmy = _EXPLICIT_DAY_MONTH_YEAR_RE.search(text)
    if m_dmy:
        return _safe_date(int(m_dmy.group(3)), _MONTH_MAP[m_dmy.group(2).lower()], int(m_dmy.group(1)))
    m_my = _EXPLICIT_MONTH_YEAR_RE.search(text)
    if m_my:
        return _safe_date(int(m_my.group(2)), _MONTH_MAP[m_my.group(1).lower()], 1)
    # Relative dates ("2 days ago")
    if today is not None:
        m_rel = _RELATIVE_AGE_RE.search(text)
        if m_rel:
            qty = int(m_rel.group(1))
            unit = m_rel.group(2).lower()
            if unit.startswith("hour"):
                return today
            if unit.startswith("day"):
                return today - timedelta(days=qty)
            if unit.startswith("week"):
                return today - timedelta(days=qty * 7)
            if unit.startswith("month"):
                return today - timedelta(days=qty * 30)
    return None


_TOPIC_STOPWORDS = {
    "what", "which", "who", "whom", "whose", "where", "when", "why", "how", "is", "are", "was",
    "were", "be", "been", "being", "am", "do", "does", "did", "can", "could", "should", "would",
    "will", "shall", "may", "might", "the", "a", "an", "and", "or", "but", "in", "on", "at", "to",
    "for", "of", "with", "by", "from", "about", "as", "into", "like", "through", "after", "over",
    "between", "out", "against", "during", "without", "before", "under", "around", "among", "its",
    "their", "his", "her", "my", "our", "your", "this", "that", "these", "those", "latest", "newest",
    "new", "current", "currently", "today", "now", "recent", "recently", "right", "week", "month",
    "year", "day", "news", "update", "updates", "version", "versions", "release", "releases",
    "released", "releasing", "stable", "major", "key", "feature", "features", "change", "changes",
    "announcement", "announcements", "officially", "announced", "so", "far", "please", "search",
    "tell", "me", "give", "show", "find", "aaj", "abhi", "kya", "hai", "hain", "mein", "ka", "ki",
    "ke", "aur", "taaza", "taza", "rate", "rates", "price", "prices", "results", "standings",
    "january", "february", "march", "april", "may", "june", "july", "august", "september",
    "october", "november", "december", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep",
    "oct", "nov", "dec",
}


def extract_topic_keywords(query: str) -> list[str]:
    """Extract high-signal topical keywords from a user query (excluding time/filler words)."""
    tokens = re.findall(r"[a-zA-Z0-9\u0900-\u097F]{2,}", (query or "").lower())
    keywords: list[str] = []
    seen: set[str] = set()
    for tok in tokens:
        if tok in _TOPIC_STOPWORDS or tok.isdigit():
            continue
        if tok not in seen:
            seen.add(tok)
            keywords.append(tok)
    return keywords


def _matches_topic_keywords(item: dict[str, Any], keywords: list[str]) -> bool:
    if not keywords:
        return True
    haystack = " ".join(
        [
            str(item.get("title") or ""),
            str(item.get("url") or ""),
            str(item.get("content") or "")[:1200],
        ]
    ).lower()
    for kw in keywords:
        if kw in haystack:
            return True
        # Handle common stem/abbreviation variants (e.g. postgresql -> postgres)
        if kw == "postgresql" and "postgres" in haystack:
            return True
        if len(kw) >= 6 and kw[:5] in haystack:
            return True
    return False


def parse_result_date(result: dict[str, Any], *, today: date | None = None) -> date | None:
    """Extract publication date: published_date -> URL date -> title date/year -> None (rejecting future pub dates)."""
    max_allowed = (today + timedelta(days=1)) if today is not None else None

    def _valid_pub(dt: date | None) -> date | None:
        if dt is None:
            return None
        if max_allowed is not None and dt > max_allowed:
            return None
        return dt

    pub = result.get("published_date") or result.get("publishedDate") or result.get("date")
    if isinstance(pub, date) and not isinstance(pub, datetime):
        return _valid_pub(pub)
    if isinstance(pub, datetime):
        return _valid_pub(pub.date())
    if isinstance(pub, str) and pub.strip():
        dt = _valid_pub(_parse_date_string(pub, today=today))
        if dt is not None:
            return dt

    url = str(result.get("url") or "")
    if url:
        m_u = _URL_FULL_DATE_RE.search(url)
        if m_u:
            dt = _valid_pub(_safe_date(int(m_u.group(1)), int(m_u.group(2)), int(m_u.group(3))))
            if dt is not None:
                return dt
        m_um = _URL_YEAR_MONTH_RE.search(url)
        if m_um:
            dt = _valid_pub(_safe_date(int(m_um.group(1)), int(m_um.group(2)), 1))
            if dt is not None:
                return dt

    title = str(result.get("title") or "")
    if title:
        dt = _valid_pub(_parse_date_string(title, today=today))
        if dt is not None:
            return dt
        m_yr = _EXPLICIT_YEAR_RE.search(title)
        if m_yr:
            return _valid_pub(_safe_date(int(m_yr.group(1)), 1, 1))

    return None


def assign_rung(
    result_date: date | None,
    target: TargetPeriod,
    today: date,
    *,
    speed: SpeedClass = "medium",
) -> int:
    """Assign a source date to the 5-rung recency ladder (1 = best, 5 = oldest/undated)."""
    if target.kind == "timeless":
        return 1

    if result_date is None:
        return 5

    # Explicit historical or future period checks
    if target.kind == "explicit_date" and target.year and target.month and target.day:
        target_dt = date(target.year, target.month, target.day)
        diff_days = abs((target_dt - result_date).days)
        if diff_days <= 2:
            return 1
        ref_date = min(target_dt, today)
    elif target.kind == "explicit_month" and target.year and target.month:
        if result_date.year == target.year and result_date.month == target.month:
            return 1
        # If target month is in the future relative to today, compare ladder against today
        target_end = date(target.year, target.month, calendar.monthrange(target.year, target.month)[1])
        ref_date = min(target_end, today)
    elif target.kind == "explicit_year" and target.year:
        if result_date.year == target.year:
            return 1
        target_end = date(target.year, 12, 31)
        ref_date = min(target_end, today)
    else:
        # target.kind == "latest"
        ref_date = today
        age_days = (today - result_date).days
        if age_days < -2:
            # Slightly future-dated timezone edge case -> treat as Rung 1; far future -> Rung 1 if within 30d
            return 1 if age_days >= -30 else 5
        if speed == "fast" and age_days <= 7:
            return 1
        if speed == "medium" and age_days <= 30:
            return 1
        if speed == "slow" and age_days <= 365:
            return 1

    # For explicit target dates in the past, sources AFTER the target period belong to Rung 5
    if target.kind in ("explicit_date", "explicit_month", "explicit_year") and target.year:
        if result_date.year > target.year:
            return 5
        if target.month and result_date.year == target.year and result_date.month > target.month:
            return 5

    prev_start, prev_end = previous_calendar_month_bounds(ref_date)
    if prev_start <= result_date <= ref_date:
        return 2

    age_from_ref = (ref_date - result_date).days
    if 0 <= age_from_ref <= 92:
        return 3
    if 0 <= age_from_ref <= 366:
        return 4
    return 5


def _parse_domain_set(csv_or_set: str | set[str] | tuple[str, ...] | None) -> set[str]:
    if not csv_or_set:
        return set()
    if isinstance(csv_or_set, str):
        return {d.strip().lower().lstrip(".") for d in csv_or_set.split(",") if d.strip()}
    return {str(d).strip().lower().lstrip(".") for d in csv_or_set if str(d).strip()}


def _domain_matches(domain: str, domain_set: set[str]) -> bool:
    if not domain or not domain_set:
        return False
    d = domain.lower().strip()
    return any(d == blocked or d.endswith(f".{blocked}") for blocked in domain_set)


def is_low_priority_source(
    result: dict[str, Any],
    *,
    low_priority_domains: set[str],
) -> bool:
    domain = str(result.get("domain") or "") or extract_domain(str(result.get("url") or ""))
    if _domain_matches(domain, low_priority_domains):
        return True
    title = str(result.get("title") or "")
    content = str(result.get("content") or "")[:300]
    if _LIVE_TICKER_RE.search(title) or _LIVE_TICKER_RE.search(content):
        return True
    return False


def is_official_domain(domain: str) -> bool:
    d = (domain or "").lower()
    if not d:
        return False
    return any(hint in d for hint in _OFFICIAL_DOMAIN_HINTS)


def deduplicate_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate search results by canonical URL, keeping the richer/higher-scored copy."""
    by_canonical: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for item in results:
        url = str(item.get("url") or "").strip()
        if not url:
            continue
        key = canonicalize_url(url)
        if not key:
            continue
        existing = by_canonical.get(key)
        if existing is None:
            by_canonical[key] = dict(item)
            order.append(key)
        else:
            # Prefer copy with longer content, published_date, or higher score
            new_score = (
                bool(item.get("published_date")),
                len(str(item.get("content") or "")),
                float(item.get("score") or 0.0),
            )
            old_score = (
                bool(existing.get("published_date")),
                len(str(existing.get("content") or "")),
                float(existing.get("score") or 0.0),
            )
            if new_score > old_score:
                by_canonical[key] = dict(item)
    return [by_canonical[k] for k in order]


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
    """
    Pick the first non-empty rung on the recency ladder (never skipping, never mixing lower rungs).

    Status & retention policy:
      - Rung 1: keep ALL results in Rung 1 (up to max_items); status = 'fresh' (>=3) or 'partial' (1-2)
      - Rung 2: keep ALL results in Rung 2 (up to max_items); status = 'fallback'
      - Rung 3: keep newest few (up to 3) from Rung 3; status = 'fallback'
      - Rung 4 or 5: keep ONLY the single newest source (1); status = 'stale'
      - No usable results: empty list; status = 'none'
    """
    deny_set = _parse_domain_set(deny_domains)
    low_set = _parse_domain_set(low_priority_domains)

    deduped = deduplicate_results(results)

    # Topical relevance guard: prevent off-topic recent pages (e.g. iOS 27 for PostgreSQL) from hijacking Rung 1
    topic_keywords = extract_topic_keywords(topic_query)
    if topic_keywords:
        relevant = [item for item in deduped if _matches_topic_keywords(item, topic_keywords)]
        if relevant:
            deduped = relevant

    buckets: dict[int, list[dict[str, Any]]] = {1: [], 2: [], 3: [], 4: [], 5: []}
    total_considered = 0

    for item in deduped:
        url = str(item.get("url") or "").strip()
        domain = str(item.get("domain") or "").strip().lower() or extract_domain(url)
        if _domain_matches(domain, deny_set):
            continue
        total_considered += 1
        parsed_dt = parse_result_date(item, today=today)
        rung = assign_rung(parsed_dt, target, today, speed=speed)
        low_prio = is_low_priority_source({**item, "domain": domain}, low_priority_domains=low_set)
        enriched = {
            **item,
            "domain": domain,
            "parsed_date": parsed_dt,
            "display_date": format_display_date(parsed_dt),
            "rung": rung,
            "low_priority": low_prio,
            "is_official": is_official_domain(domain),
        }
        buckets[rung].append(enriched)

    best_rung: int | None = None
    for r in (1, 2, 3, 4, 5):
        if buckets[r]:
            best_rung = r
            break

    if best_rung is None:
        return FreshnessSelection(
            selected=[],
            freshness_status="none",
            best_rung=None,
            newest_source_date=None,
            dropped_count=total_considered,
            total_considered=total_considered,
        )

    rung_items = buckets[best_rung]
    # Sort within rung: high-priority > official > newest date > relevance score
    rung_items.sort(
        key=lambda x: (
            0 if x["low_priority"] else 1,
            1 if x["is_official"] else 0,
            x["parsed_date"] or date.min,
            float(x.get("score") or 0.0),
        ),
        reverse=True,
    )

    if best_rung == 1:
        selected = rung_items[:max_items]
        status: FreshnessStatus = "fresh" if len(rung_items) >= 3 else "partial"
    elif best_rung == 2:
        selected = rung_items[:max_items]
        status = "fallback"
    elif best_rung == 3:
        selected = rung_items[: min(3, max_items)]
        status = "fallback"
    else:
        # Rung 4 or 5: strictly the single newest source only
        rung_items_by_date = sorted(
            rung_items,
            key=lambda x: (
                x["parsed_date"] or date.min,
                0 if x["low_priority"] else 1,
                1 if x["is_official"] else 0,
                float(x.get("score") or 0.0),
            ),
            reverse=True,
        )
        selected = rung_items_by_date[:1]
        status = "stale"

    dated = [item["parsed_date"] for item in selected if item.get("parsed_date") is not None]
    newest_dt = max(dated) if dated else None
    newest_label = format_display_date(newest_dt) if newest_dt is not None else "date not shown"

    return FreshnessSelection(
        selected=selected,
        freshness_status=status,
        best_rung=best_rung,
        newest_source_date=newest_label,
        dropped_count=max(0, total_considered - len(selected)),
        total_considered=total_considered,
    )
