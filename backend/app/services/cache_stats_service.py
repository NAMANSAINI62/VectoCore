"""SQL telemetry aggregation, IST trend bucketing, and trace inspection helpers."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Optional
import uuid

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.cache import CacheEntry, CacheSettings, CacheTelemetry
from app.models.chat import ChatMessage
from app.models.user import User
from app.schemas.cache import (
    CacheStatsResponse,
    DailyTrendPoint,
    EmbeddingModelInfo,
    LatencyBucketStat,
    ModelUsageStat,
    SemanticMatchCandidateItem,
    SemanticMatchInsightsResponse,
    TelemetryItemResponse,
)
from app.services.cache_engine import (
    DEFAULT_BORDERLINE_RECALL_FLOOR,
    DEFAULT_SIMILARITY_THRESHOLD,
    cosine_similarity,
    query_similar_cache_entries,
)
from app.services.embedding_service import DEFAULT_EMBEDDING_DIM, DEFAULT_MODEL_NAME, EmbeddingService

_IST_TZ = timezone(timedelta(hours=5, minutes=30))
_LATENCY_BUCKETS = ("0-10ms", "10-50ms", "50-200ms", "200-1000ms", "1000-3000ms", "3000ms+")


async def get_effective_similarity_threshold(db: AsyncSession, user_id: uuid.UUID) -> float:
    user_settings = await db.scalar(select(CacheSettings).where(CacheSettings.owner_id == user_id))
    return float(user_settings.similarity_threshold) if user_settings is not None else DEFAULT_SIMILARITY_THRESHOLD


def build_telemetry_item(t: CacheTelemetry) -> tuple[TelemetryItemResponse, bool]:
    is_hit = t.cache_status in ("exact_hit", "semantic_hit")
    is_input_blocked = t.cache_status == "blocked" and (t.output_tokens or 0) == 0
    llm_ms = (
        0
        if (is_hit or is_input_blocked)
        else int(getattr(t, "llm_latency_ms", 0) or max(0, (t.total_latency_ms or 0) - (t.cache_lookup_latency_ms or 0)))
    )
    item_resp = TelemetryItemResponse.model_validate(t)
    item_resp.request_id = f"req-{str(t.id)[:8]}"
    item_resp.llm_latency_ms = llm_ms
    if t.cache_status == "blocked":
        item_resp.error_type = item_resp.error_type or "guardrails_blocked"
        item_resp.error_message = (
            getattr(t, "validation_explanation", None) or item_resp.error_message or item_resp.response_preview
        )
    elif t.cache_status == "fetch":
        item_resp.error_type = "live_mcp_tool"
        item_resp.error_message = getattr(t, "validation_explanation", None) or "Live MCP tool fetched real-time web data."
    if item_resp.response_preview and (
        "missinggreenlet" in item_resp.response_preview.lower()
        or "greenlet_spawn" in item_resp.response_preview.lower()
    ):
        item_resp.response_preview = (
            "We're sorry — this request encountered a temporary processing issue. Please try again."
        )
    return item_resp, is_hit


def build_semantic_match_insights(
    t: CacheTelemetry,
    item_resp: TelemetryItemResponse,
    *,
    similarity_threshold: float = DEFAULT_SIMILARITY_THRESHOLD,
) -> Optional[SemanticMatchInsightsResponse]:
    if t.cache_status not in ("semantic_hit", "miss"):
        return None
    matched_entry_id = item_resp.matched_entry_id or t.matched_entry_id
    matched_query = item_resp.matched_query or t.matched_query
    response_preview = item_resp.response_preview or t.response_preview

    raw_matched = getattr(t, "matched_queries_snapshot", None) or []
    if not raw_matched and t.cache_status == "semantic_hit" and matched_query:
        raw_matched = [{
            "rank": 1,
            "cache_entry_id": str(matched_entry_id) if matched_entry_id else None,
            "previous_query": matched_query,
            "similarity_score": round(float(t.similarity_score or 0.0), 4),
            "intent_compatible": True,
            "intent_status": "Compatible",
            "confidence": 1.0,
            "intent_summary": "Historical semantic cache hit",
            "reason": getattr(t, "validation_explanation", None) or "Matched cached query.",
            "detected_language": t.detected_language,
            "model": t.model,
            "selected": True,
        }]

    raw_rejected = getattr(t, "rejected_candidates_snapshot", None) or []
    return SemanticMatchInsightsResponse(
        current_query=getattr(t, "current_query", None) or t.query_preview,
        cache_decision="HIT" if t.cache_status == "semantic_hit" else "MISS",
        cache_status=t.cache_status,
        similarity_threshold=round(float(similarity_threshold), 4),
        stage2_recall_floor=round(float(min(similarity_threshold, DEFAULT_BORDERLINE_RECALL_FLOOR)), 4),
        matched_queries=[SemanticMatchCandidateItem.model_validate(m) for m in raw_matched[:1]],
        selected_cache_entry_id=str(matched_entry_id) if (t.cache_status == "semantic_hit" and matched_entry_id) else None,
        selected_previous_query=matched_query if t.cache_status == "semantic_hit" else None,
        returned_cached_response=(
            (getattr(t, "returned_response_snapshot", None) or response_preview)
            if t.cache_status == "semantic_hit"
            else None
        ),
        validation_explanation=getattr(t, "validation_explanation", None),
        rejected_candidates=[SemanticMatchCandidateItem.model_validate(r) for r in raw_rejected],
    )


def _round_opt(val: Any) -> float:
    return round(float(val), 1) if val is not None else 0.0


async def compute_cache_stats(
    db: AsyncSession,
    user: User,
    *,
    days: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    activity_limit: int = 10,
) -> CacheStatsResponse:
    """Aggregate telemetry KPIs, IST trends, model usage, and latency distributions in SQL."""
    now = datetime.now(timezone.utc)
    total_entries = (
        await db.scalar(
            select(func.count()).select_from(CacheEntry).where(
                CacheEntry.owner_id == user.id,
                CacheEntry.status == "active",
                CacheEntry.expires_at > now,
            )
        )
    ) or 0

    telemetry_where: list[Any] = [CacheTelemetry.owner_id == user.id]
    if start_date:
        try:
            start_dt = datetime.fromisoformat(start_date).replace(
                hour=0, minute=0, second=0, microsecond=0, tzinfo=_IST_TZ
            ).astimezone(timezone.utc)
            telemetry_where.append(CacheTelemetry.created_at >= start_dt)
        except ValueError:
            pass
    elif days is not None:
        telemetry_where.append(CacheTelemetry.created_at >= now - timedelta(days=days))

    if end_date:
        try:
            end_dt = datetime.fromisoformat(end_date).replace(
                hour=23, minute=59, second=59, microsecond=999999, tzinfo=_IST_TZ
            ).astimezone(timezone.utc)
            telemetry_where.append(CacheTelemetry.created_at <= end_dt)
        except ValueError:
            pass

    recent_activity_rows = list(
        (
            await db.scalars(
                select(CacheTelemetry)
                .where(*telemetry_where)
                .order_by(CacheTelemetry.created_at.desc())
                .limit(activity_limit)
            )
        ).all()
    )
    eff_threshold = await get_effective_similarity_threshold(db, user.id)

    is_hit_cond = CacheTelemetry.cache_status.in_(("exact_hit", "semantic_hit"))
    is_miss_cond = CacheTelemetry.cache_status == "miss"
    local_ts = CacheTelemetry.created_at.op("AT TIME ZONE")("Asia/Kolkata")
    hit_lat_expr = case((is_hit_cond, CacheTelemetry.cache_lookup_latency_ms), else_=None)
    miss_lat_expr = case((is_miss_cond, CacheTelemetry.total_latency_ms), else_=None)

    summary_row = (
        await db.execute(
            select(
                func.count().label("total_requests"),
                func.count().filter(CacheTelemetry.cache_status == "exact_hit").label("exact_hits"),
                func.count().filter(CacheTelemetry.cache_status == "semantic_hit").label("semantic_hits"),
                func.count().filter(is_miss_cond).label("miss_count"),
                func.count().filter(CacheTelemetry.cache_status == "blocked").label("blocked_count"),
                func.count().filter(CacheTelemetry.cache_status == "fetch").label("fetch_count"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.tokens_saved, 0)), 0).label("real_tokens_saved"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.input_tokens, 0)).filter(is_hit_cond), 0).label("input_tokens_saved"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.output_tokens, 0)).filter(is_hit_cond), 0).label("output_tokens_saved"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.input_tokens, 0)).filter(~is_hit_cond), 0).label("total_input_tokens"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.output_tokens, 0)).filter(~is_hit_cond), 0).label("total_output_tokens"),
                func.avg(hit_lat_expr).label("avg_hit_latency"),
                func.avg(case((CacheTelemetry.cache_status == "exact_hit", CacheTelemetry.cache_lookup_latency_ms), else_=None)).label("avg_exact_hit_latency"),
                func.avg(case((CacheTelemetry.cache_status == "semantic_hit", CacheTelemetry.cache_lookup_latency_ms), else_=None)).label("avg_semantic_hit_latency"),
                func.avg(miss_lat_expr).label("avg_miss_latency"),
                func.avg(CacheTelemetry.total_latency_ms).label("avg_overall_latency"),
                func.percentile_cont(0.5).within_group(CacheTelemetry.total_latency_ms).label("p50_all"),
                func.percentile_cont(0.95).within_group(CacheTelemetry.total_latency_ms).label("p95_all"),
                func.percentile_cont(0.99).within_group(CacheTelemetry.total_latency_ms).label("p99_all"),
                func.percentile_cont(0.5).within_group(hit_lat_expr).label("p50_hit"),
                func.percentile_cont(0.95).within_group(hit_lat_expr).label("p95_hit"),
                func.percentile_cont(0.99).within_group(hit_lat_expr).label("p99_hit"),
                func.percentile_cont(0.5).within_group(miss_lat_expr).label("p50_miss"),
                func.percentile_cont(0.95).within_group(miss_lat_expr).label("p95_miss"),
                func.percentile_cont(0.99).within_group(miss_lat_expr).label("p99_miss"),
                func.count(func.distinct(func.date_trunc("day", local_ts))).label("distinct_days_count"),
            ).where(*telemetry_where)
        )
    ).one()

    total_requests = int(summary_row.total_requests or 0)
    exact_hits = int(summary_row.exact_hits or 0)
    semantic_hits = int(summary_row.semantic_hits or 0)
    cache_hits = exact_hits + semantic_hits

    model_rows = (
        await db.execute(
            select(
                CacheTelemetry.provider.label("provider"),
                CacheTelemetry.model.label("model"),
                func.count().label("requests"),
                func.count().filter(is_hit_cond).label("hits"),
                func.count().filter(is_miss_cond).label("misses"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.input_tokens, 0)).filter(~is_hit_cond), 0).label("in_tok"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.output_tokens, 0)).filter(~is_hit_cond), 0).label("out_tok"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.tokens_saved, 0)), 0).label("saved"),
                func.avg(CacheTelemetry.total_latency_ms).label("avg_latency_ms"),
            )
            .where(*telemetry_where)
            .group_by(CacheTelemetry.provider, CacheTelemetry.model)
            .order_by(func.count().desc())
        )
    ).all()
    model_usage = [
        ModelUsageStat(
            provider=row.provider,
            model=row.model,
            requests=int(row.requests or 0),
            hits=int(row.hits or 0),
            misses=int(row.misses or 0),
            input_tokens=int(row.in_tok or 0),
            output_tokens=int(row.out_tok or 0),
            total_tokens=int(row.in_tok or 0) + int(row.out_tok or 0),
            tokens_saved=int(row.saved or 0),
            avg_latency_ms=_round_opt(row.avg_latency_ms),
        )
        for row in model_rows
    ]

    distinct_days_count = int(summary_row.distinct_days_count or 0)
    bucket_unit = "hour" if distinct_days_count <= 3 else "day"
    bucket_fmt = "%Y-%m-%d %H:00" if distinct_days_count <= 3 else "%Y-%m-%d"
    bucket_col = func.date_trunc(bucket_unit, local_ts).label("bucket_dt")

    trend_rows = (
        await db.execute(
            select(
                bucket_col,
                func.count().label("requests"),
                func.count().filter(is_hit_cond).label("hits"),
                func.count().filter(is_miss_cond).label("misses"),
                func.count().filter(CacheTelemetry.cache_status == "exact_hit").label("exact_hits"),
                func.count().filter(CacheTelemetry.cache_status == "semantic_hit").label("semantic_hits"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.tokens_saved, 0)), 0).label("tokens_saved"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.input_tokens, 0)).filter(is_hit_cond), 0).label("in_tokens_saved"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.output_tokens, 0)).filter(is_hit_cond), 0).label("out_tokens_saved"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.input_tokens, 0)).filter(~is_hit_cond), 0).label("total_in_tokens"),
                func.coalesce(func.sum(func.coalesce(CacheTelemetry.output_tokens, 0)).filter(~is_hit_cond), 0).label("total_out_tokens"),
                func.coalesce(func.sum(CacheTelemetry.total_latency_ms), 0).label("sum_latency"),
                func.count(CacheTelemetry.total_latency_ms).label("cnt_latency"),
            )
            .where(*telemetry_where)
            .group_by(bucket_col)
            .order_by(bucket_col.asc())
        )
    ).all()
    daily_trends = [
        DailyTrendPoint(
            date=row.bucket_dt.strftime(bucket_fmt),
            hits=int(row.hits or 0),
            misses=int(row.misses or 0),
            exact_hits=int(row.exact_hits or 0),
            semantic_hits=int(row.semantic_hits or 0),
            requests=int(row.requests or 0),
            hit_rate_pct=round((int(row.hits or 0) / int(row.requests) * 100.0), 1) if row.requests else 0.0,
            tokens_saved=int(row.tokens_saved or 0),
            input_tokens_saved=int(row.in_tokens_saved or 0),
            output_tokens_saved=int(row.out_tokens_saved or 0),
            total_input_tokens=int(row.total_in_tokens or 0),
            total_output_tokens=int(row.total_out_tokens or 0),
            avg_latency_ms=round(float(row.sum_latency or 0.0) / int(row.cnt_latency), 1) if row.cnt_latency else 0.0,
        )
        for row in trend_rows
    ]

    lat_floor = func.floor(CacheTelemetry.total_latency_ms)
    lat_bucket_expr = case(
        ((lat_floor >= 0) & (lat_floor < 10), "0-10ms"),
        ((lat_floor >= 10) & (lat_floor < 50), "10-50ms"),
        ((lat_floor >= 50) & (lat_floor < 200), "50-200ms"),
        ((lat_floor >= 200) & (lat_floor < 1000), "200-1000ms"),
        ((lat_floor >= 1000) & (lat_floor < 3000), "1000-3000ms"),
        (lat_floor >= 3000, "3000ms+"),
        else_=None,
    ).label("lat_bucket")
    lat_rows = (
        await db.execute(
            select(
                lat_bucket_expr,
                func.count().filter(CacheTelemetry.cache_status == "exact_hit").label("exact_hits"),
                func.count().filter(CacheTelemetry.cache_status == "semantic_hit").label("semantic_hits"),
                func.count().filter(is_miss_cond).label("misses"),
                func.count().label("count"),
            )
            .where(*telemetry_where, CacheTelemetry.total_latency_ms.is_not(None))
            .group_by(lat_bucket_expr)
        )
    ).all()
    lat_map = {r.lat_bucket: r for r in lat_rows if r.lat_bucket is not None}
    latency_buckets = [
        LatencyBucketStat(
            bucket=b,
            exact_hits=int(lat_map[b].exact_hits or 0) if b in lat_map else 0,
            semantic_hits=int(lat_map[b].semantic_hits or 0) if b in lat_map else 0,
            misses=int(lat_map[b].misses or 0) if b in lat_map else 0,
            count=int(lat_map[b].count or 0) if b in lat_map else 0,
        )
        for b in _LATENCY_BUCKETS
    ]

    recent_activity: list[TelemetryItemResponse] = []
    for t in recent_activity_rows:
        item_resp, is_hit = build_telemetry_item(t)
        if not is_hit:
            item_resp.matched_query = None
        item_resp.semantic_match_insights = build_semantic_match_insights(t, item_resp, similarity_threshold=eff_threshold)
        recent_activity.append(item_resp)

    earliest_dt = await db.scalar(select(func.min(CacheTelemetry.created_at)).where(CacheTelemetry.owner_id == user.id))
    fallback_dt = earliest_dt or getattr(user, "created_at", None)

    return CacheStatsResponse(
        total_requests=total_requests,
        cache_hits=cache_hits,
        cache_misses=int(summary_row.miss_count or 0),
        blocked_requests=int(summary_row.blocked_count or 0),
        fetch_requests=int(summary_row.fetch_count or 0),
        hit_rate_pct=round((cache_hits / total_requests * 100.0), 1) if total_requests > 0 else 0.0,
        exact_hits=exact_hits,
        semantic_hits=semantic_hits,
        exact_hit_rate_pct=round((exact_hits / total_requests * 100.0), 1) if total_requests > 0 else 0.0,
        semantic_hit_rate_pct=round((semantic_hits / total_requests * 100.0), 1) if total_requests > 0 else 0.0,
        llm_calls_avoided=cache_hits,
        real_tokens_saved=int(summary_row.real_tokens_saved or 0),
        input_tokens_saved=int(summary_row.input_tokens_saved or 0),
        output_tokens_saved=int(summary_row.output_tokens_saved or 0),
        total_input_tokens=int(summary_row.total_input_tokens or 0),
        total_output_tokens=int(summary_row.total_output_tokens or 0),
        avg_hit_latency_ms=_round_opt(summary_row.avg_hit_latency),
        avg_exact_hit_latency_ms=_round_opt(summary_row.avg_exact_hit_latency),
        avg_semantic_hit_latency_ms=_round_opt(summary_row.avg_semantic_hit_latency),
        avg_miss_latency_ms=_round_opt(summary_row.avg_miss_latency),
        avg_overall_latency_ms=_round_opt(summary_row.avg_overall_latency),
        p50_latency_ms=_round_opt(summary_row.p50_all),
        p95_latency_ms=_round_opt(summary_row.p95_all),
        p99_latency_ms=_round_opt(summary_row.p99_all),
        p50_hit_latency_ms=_round_opt(summary_row.p50_hit),
        p95_hit_latency_ms=_round_opt(summary_row.p95_hit),
        p99_hit_latency_ms=_round_opt(summary_row.p99_hit),
        p50_miss_latency_ms=_round_opt(summary_row.p50_miss),
        p95_miss_latency_ms=_round_opt(summary_row.p95_miss),
        p99_miss_latency_ms=_round_opt(summary_row.p99_miss),
        total_entries_count=total_entries,
        recent_activity=recent_activity,
        daily_trends=daily_trends,
        model_usage=model_usage,
        latency_buckets=latency_buckets,
        embedding_model_info=EmbeddingModelInfo(name=DEFAULT_MODEL_NAME, dimensions=DEFAULT_EMBEDDING_DIM, status="active"),
        first_request_date=fallback_dt.date().isoformat() if fallback_dt is not None else None,
    )


async def enrich_telemetry_inspection(
    db: AsyncSession,
    user: User,
    t: CacheTelemetry,
) -> TelemetryItemResponse:
    """Enrich a single telemetry row with historical cache entry or chat message fallback."""
    eff_threshold = await get_effective_similarity_threshold(db, user.id)
    item_resp, is_hit = build_telemetry_item(t)

    if is_hit and (not item_resp.response_preview or not item_resp.matched_query):
        matched_entry: Optional[CacheEntry] = None
        if t.matched_entry_id:
            matched_entry = await db.scalar(
                select(CacheEntry).where(CacheEntry.id == t.matched_entry_id, CacheEntry.owner_id == user.id)
            )
        if matched_entry is None and t.cache_status == "exact_hit":
            matched_entry = await db.scalar(
                select(CacheEntry)
                .where(CacheEntry.owner_id == user.id, func.lower(CacheEntry.query) == (t.query_preview or "").strip().lower())
                .order_by(CacheEntry.created_at.desc())
                .limit(1)
            )
        if matched_entry is None and t.query_preview:
            q_vec = await EmbeddingService.get_instance().aembed_query(t.query_preview)
            epoch_floor = datetime(1970, 1, 1, tzinfo=timezone.utc)
            target_lang = (t.detected_language or "").strip() or None
            scored = await query_similar_cache_entries(
                db, user.id, q_vec, now=epoch_floor, min_similarity=0.72, detected_language=target_lang, limit=5
            )
            if not scored and target_lang:
                scored = await query_similar_cache_entries(
                    db, user.id, q_vec, now=epoch_floor, min_similarity=0.72, detected_language=None, limit=5
                )
            if scored:
                q_lower = (t.query_preview or "").strip().lower()
                if t.cache_status == "semantic_hit" and (t.similarity_score or 1.0) < 0.995:
                    non_id = [(s, e) for s, e in scored if e.query.strip().lower() != q_lower]
                    matched_entry = non_id[0][1] if non_id else scored[0][1]
                else:
                    matched_entry = scored[0][1]

        if matched_entry is not None:
            item_resp.matched_entry_id = matched_entry.id
            item_resp.matched_query = item_resp.matched_query or matched_entry.query
            item_resp.response_preview = item_resp.response_preview or matched_entry.response
        elif q_clean := (t.query_preview or "").strip():
            user_msg_stmt = select(ChatMessage).where(
                ChatMessage.owner_id == user.id,
                ChatMessage.role == "user",
                func.lower(ChatMessage.content) == q_clean.lower(),
            )
            if t.conversation_id:
                user_msg_stmt = user_msg_stmt.where(ChatMessage.conversation_id == t.conversation_id)
            user_msg = await db.scalar(user_msg_stmt.order_by(ChatMessage.created_at.desc()).limit(1))
            if user_msg is not None and not item_resp.response_preview:
                assistant_msg = await db.scalar(
                    select(ChatMessage)
                    .where(
                        ChatMessage.conversation_id == user_msg.conversation_id,
                        ChatMessage.role == "assistant",
                        ChatMessage.created_at >= user_msg.created_at,
                    )
                    .order_by(ChatMessage.created_at.asc())
                    .limit(1)
                )
                if assistant_msg is not None:
                    item_resp.response_preview = assistant_msg.content
            if not item_resp.matched_query:
                prior_misses = list(
                    (
                        await db.scalars(
                            select(CacheTelemetry)
                            .where(
                                CacheTelemetry.owner_id == user.id,
                                CacheTelemetry.cache_status == "miss",
                                CacheTelemetry.created_at <= t.created_at,
                            )
                            .order_by(CacheTelemetry.created_at.desc())
                            .limit(50)
                        )
                    ).all()
                )
                q_vec = await EmbeddingService.get_instance().aembed_query(q_clean)
                best_q, best_sim = None, 0.0
                for pm in prior_misses:
                    pm_q = (pm.query_preview or "").strip()
                    if not pm_q or ((t.similarity_score or 1.0) < 0.995 and pm_q.lower() == q_clean.lower()):
                        continue
                    sim_val = cosine_similarity(q_vec, await EmbeddingService.get_instance().aembed_query(pm_q))
                    if sim_val > best_sim:
                        best_sim, best_q = sim_val, pm_q
                item_resp.matched_query = best_q if (best_q and best_sim >= 0.72) else q_clean
    elif not is_hit:
        item_resp.matched_query = None

    item_resp.semantic_match_insights = build_semantic_match_insights(t, item_resp, similarity_threshold=eff_threshold)
    return item_resp
