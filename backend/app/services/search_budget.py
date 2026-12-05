"""Monthly provider credit budget tracker and per-user daily research cap (Redis + JSON fallback)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
from pathlib import Path
from typing import Any

from app.cache.redis_client import _run_redis_op, get_redis_client

logger = logging.getLogger(__name__)

_DEFAULT_USAGE_FILE = Path(__file__).resolve().parents[2] / ".cache" / "search_usage.json"
_MONTHLY_TTL_SECONDS = 35 * 86400
_DAILY_TTL_SECONDS = 86400
_WARN_THRESHOLD_RATIO = 0.80


def _month_key(now: datetime | None = None) -> str:
    dt = now or datetime.now(timezone.utc)
    return dt.strftime("%Y-%m")


def _day_key(now: datetime | None = None) -> str:
    dt = now or datetime.now(timezone.utc)
    return dt.strftime("%Y-%m-%d")


def _read_json_store(path: Path) -> dict[str, Any]:
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception as exc:
        logger.debug("Could not read local search usage file %s: %s", path, type(exc).__name__)
    return {"credits": {}, "user_daily": {}}


def _write_json_store(path: Path, data: dict[str, Any]) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, sort_keys=True), encoding="utf-8")
        tmp.replace(path)
    except Exception as exc:
        logger.debug("Could not write local search usage file %s: %s", path, type(exc).__name__)


async def _redis_get_int(key: str) -> int | None:
    try:
        client = get_redis_client()
        raw = await _run_redis_op(lambda: client.get(key), timeout=0.25)
        if raw is None:
            return 0
        return int(raw)
    except Exception:
        return None


async def _redis_incr_by(key: str, amount: int, ttl_seconds: int) -> int | None:
    try:
        client = get_redis_client()

        async def _op() -> int:
            new_val = int(await client.incrby(key, amount))
            if new_val == amount:
                await client.expire(key, ttl_seconds)
            return new_val

        return await _run_redis_op(_op, timeout=0.25)
    except Exception:
        return None


async def get_monthly_credits(
    provider: str,
    *,
    now: datetime | None = None,
    usage_file: Path = _DEFAULT_USAGE_FILE,
) -> int:
    """Return credits consumed by `provider` in the current UTC month."""
    prov = (provider or "").strip().lower()
    if not prov:
        return 0
    mkey = _month_key(now)
    redis_key = f"search:credits:{prov}:{mkey}"
    val = await _redis_get_int(redis_key)
    if val is not None:
        return val
    store = _read_json_store(usage_file)
    return int((store.get("credits") or {}).get(f"{prov}:{mkey}", 0))


async def record_provider_credits(
    provider: str,
    credits: int,
    *,
    monthly_budget: int = 900,
    now: datetime | None = None,
    usage_file: Path = _DEFAULT_USAGE_FILE,
) -> int:
    """Increment monthly credit counter for `provider` and warn at >=80% of monthly_budget."""
    prov = (provider or "").strip().lower()
    if not prov or credits <= 0:
        return await get_monthly_credits(prov, now=now, usage_file=usage_file)

    mkey = _month_key(now)
    redis_key = f"search:credits:{prov}:{mkey}"
    new_total = await _redis_incr_by(redis_key, int(credits), _MONTHLY_TTL_SECONDS)
    if new_total is None:
        store = _read_json_store(usage_file)
        bucket = store.setdefault("credits", {})
        slot = f"{prov}:{mkey}"
        new_total = int(bucket.get(slot, 0)) + int(credits)
        bucket[slot] = new_total
        _write_json_store(usage_file, store)

    if monthly_budget > 0 and prov == "tavily":
        ratio = new_total / float(monthly_budget)
        if ratio >= 1.0:
            logger.warning(
                "search_budget_exceeded provider=%s month=%s used=%d budget=%d",
                prov,
                mkey,
                new_total,
                monthly_budget,
            )
        elif ratio >= _WARN_THRESHOLD_RATIO:
            logger.warning(
                "search_budget_warning provider=%s month=%s used=%d budget=%d pct=%.1f%%",
                prov,
                mkey,
                new_total,
                monthly_budget,
                ratio * 100.0,
            )
    return new_total


async def is_provider_within_budget(
    provider: str,
    *,
    monthly_budget: int = 900,
    now: datetime | None = None,
    usage_file: Path = _DEFAULT_USAGE_FILE,
) -> bool:
    """Return False when a metered provider has reached or exceeded SEARCH_MONTHLY_BUDGET."""
    prov = (provider or "").strip().lower()
    if prov == "duckduckgo" or monthly_budget <= 0:
        return True
    used = await get_monthly_credits(prov, now=now, usage_file=usage_file)
    if used >= monthly_budget:
        logger.warning(
            "search_provider_skipped_over_budget provider=%s used=%d budget=%d",
            prov,
            used,
            monthly_budget,
        )
        return False
    return True


async def get_allowed_providers_csv(
    provider_order: str,
    *,
    monthly_budget: int = 900,
    now: datetime | None = None,
    usage_file: Path = _DEFAULT_USAGE_FILE,
) -> str:
    """Filter configured provider order to providers still within their monthly budget."""
    order = [p.strip().lower() for p in (provider_order or "").split(",") if p.strip()]
    allowed: list[str] = []
    for prov in order:
        if await is_provider_within_budget(prov, monthly_budget=monthly_budget, now=now, usage_file=usage_file):
            allowed.append(prov)
    return ",".join(allowed)


async def consume_user_daily_research_quota(
    user_id: Any,
    *,
    daily_cap: int = 20,
    now: datetime | None = None,
    usage_file: Path = _DEFAULT_USAGE_FILE,
) -> tuple[bool, int]:
    """
    Increment per-user daily research-loop counter.
    Returns (allow_full_research_loop, count_today). Once count > daily_cap, fall back to single search.
    """
    uid = str(user_id or "anonymous").strip()
    if daily_cap <= 0:
        return False, 0
    dkey = _day_key(now)
    redis_key = f"search:user_daily:{uid}:{dkey}"
    count = await _redis_incr_by(redis_key, 1, _DAILY_TTL_SECONDS)
    if count is None:
        store = _read_json_store(usage_file)
        bucket = store.setdefault("user_daily", {})
        slot = f"{uid}:{dkey}"
        count = int(bucket.get(slot, 0)) + 1
        bucket[slot] = count
        _write_json_store(usage_file, store)
    return (count <= daily_cap), count
