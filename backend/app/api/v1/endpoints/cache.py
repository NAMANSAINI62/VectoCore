"""Slim FastAPI endpoints for cache entries, telemetry analytics, and settings."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.cache.redis_client import exact_cache_clear_owner
from app.database.session import get_db_session
from app.dependencies.auth import get_current_user
from app.models.cache import CacheEntry, CacheSettings, CacheTelemetry
from app.models.user import User
from app.schemas.cache import (
    CacheEntriesPaginatedResponse,
    CacheEntryResponse,
    CacheSettingsPayload,
    CacheSettingsResponse,
    CacheStatsResponse,
    DailyTrendPoint,
    EmbeddingModelInfo,
    LatencyBucketStat,
    ModelUsageStat,
    SemanticMatchCandidateItem,
    SemanticMatchInsightsResponse,
    TelemetryItemResponse,
)
from app.services.cache_engine import DEFAULT_CACHE_TTL_HOURS, DEFAULT_SIMILARITY_THRESHOLD
from app.services.cache_stats_service import compute_cache_stats, enrich_telemetry_inspection

router = APIRouter(prefix="/cache", tags=["Semantic Cache"])

_LANG_ALIASES: dict[str, list[str]] = {
    "en": ["en", "english"],
    "english": ["en", "english"],
    "hi": ["hi", "hindi"],
    "hindi": ["hi", "hindi"],
    "hinglish": ["hinglish"],
    "es": ["es", "spanish"],
    "spanish": ["es", "spanish"],
    "fr": ["fr", "french"],
    "french": ["fr", "french"],
}


@router.get("/entries", response_model=CacheEntriesPaginatedResponse)
async def list_cache_entries(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None),
    language: Optional[str] = Query(None),
    intent: Optional[str] = Query(None),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> CacheEntriesPaginatedResponse:
    """List active semantic cache entries with search and filters."""
    now = datetime.now(timezone.utc)
    query = select(CacheEntry).where(
        CacheEntry.owner_id == user.id,
        CacheEntry.status == "active",
        CacheEntry.expires_at > now,
    )
    if search:
        sf = f"%{search.strip().lower()}%"
        query = query.where(CacheEntry.normalized_query.ilike(sf) | CacheEntry.response.ilike(sf))
    if language:
        lang_val = language.strip().lower()
        query = query.where(func.lower(CacheEntry.detected_language).in_(_LANG_ALIASES.get(lang_val, [lang_val])))
    if intent:
        query = query.where(CacheEntry.intent == intent.strip().lower())

    total = (await db.scalar(select(func.count()).select_from(query.subquery()))) or 0
    entries = list(
        (
            await db.scalars(
                query.order_by(CacheEntry.last_hit_at.desc().nullslast(), CacheEntry.created_at.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        ).all()
    )

    if entries:
        hit_rows = list(
            (
                await db.scalars(
                    select(CacheTelemetry).where(
                        CacheTelemetry.owner_id == user.id,
                        CacheTelemetry.cache_status.in_(["exact_hit", "semantic_hit"]),
                    )
                )
            ).all()
        )
        dirty = False
        for e in entries:
            e_q = (e.query or "").strip().lower()
            matched_hits = sum(
                1
                for t in hit_rows
                if t.matched_entry_id == e.id
                or (
                    t.matched_entry_id is None
                    and (t_q := (t.matched_query or t.query_preview or "").strip().lower())
                    and (t_q == e_q or e_q.startswith(t_q[:80]))
                )
            )
            if matched_hits > int(e.hit_count or 0):
                e.hit_count = matched_hits
                dirty = True
        if dirty:
            await db.commit()

    return CacheEntriesPaginatedResponse(
        items=[CacheEntryResponse.model_validate(e) for e in entries],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=max(1, (total + page_size - 1) // page_size),
    )


@router.delete("/entries/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_cache_entry(
    entry_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> None:
    """Invalidate or delete a single cache entry."""
    entry = await db.scalar(select(CacheEntry).where(CacheEntry.id == entry_id, CacheEntry.owner_id == user.id))
    if not entry:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cache entry not found")
    await db.delete(entry)
    await db.commit()


@router.delete("/entries", status_code=status.HTTP_200_OK)
async def clear_cache_entries(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, int]:
    """Delete all cached entries owned by the authenticated user."""
    result = await db.execute(delete(CacheEntry).where(CacheEntry.owner_id == user.id))
    await db.commit()
    await exact_cache_clear_owner(str(user.id))
    return {"deleted": int(getattr(result, "rowcount", 0) or 0)}


@router.get("/stats", response_model=CacheStatsResponse)
async def get_cache_stats(
    days: Optional[int] = Query(default=None, ge=1, le=365),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    activity_limit: int = Query(default=10, ge=1, le=5000),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> CacheStatsResponse:
    """Get live cache telemetry, latency percentiles, and input/output token usage."""
    return await compute_cache_stats(
        db,
        user,
        days=days,
        start_date=start_date,
        end_date=end_date,
        activity_limit=activity_limit,
    )


@router.get("/settings", response_model=CacheSettingsResponse)
async def get_cache_settings(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> CacheSettingsResponse:
    """Get persisted cache settings for user."""
    row = await db.scalar(select(CacheSettings).where(CacheSettings.owner_id == user.id))
    if row is None:
        return CacheSettingsResponse(
            similarity_threshold=DEFAULT_SIMILARITY_THRESHOLD,
            default_ttl_hours=DEFAULT_CACHE_TTL_HOURS,
        )
    return CacheSettingsResponse(
        similarity_threshold=row.similarity_threshold,
        default_ttl_hours=row.default_ttl_hours,
    )


@router.patch("/settings", response_model=CacheSettingsResponse)
async def update_cache_settings(
    payload: CacheSettingsPayload,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> CacheSettingsResponse:
    """Persist cache settings (similarity threshold, TTL) in PostgreSQL."""
    row = await db.scalar(select(CacheSettings).where(CacheSettings.owner_id == user.id))
    if row is None:
        row = CacheSettings(
            owner_id=user.id,
            similarity_threshold=payload.similarity_threshold,
            default_ttl_hours=payload.default_ttl_hours,
        )
        db.add(row)
    else:
        row.similarity_threshold = payload.similarity_threshold
        row.default_ttl_hours = payload.default_ttl_hours
    await db.commit()
    await db.refresh(row)
    return CacheSettingsResponse(
        similarity_threshold=row.similarity_threshold,
        default_ttl_hours=row.default_ttl_hours,
    )


@router.get("/telemetry/{telemetry_id}/inspect", response_model=TelemetryItemResponse)
async def inspect_telemetry_item(
    telemetry_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> TelemetryItemResponse:
    """Return enriched inspection payload for Exact Hit, Semantic Hit, or Cache Miss."""
    t = await db.scalar(
        select(CacheTelemetry).where(CacheTelemetry.id == telemetry_id, CacheTelemetry.owner_id == user.id)
    )
    if t is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Telemetry record not found")
    return await enrich_telemetry_inspection(db, user, t)


__all__ = [
    "CacheEntriesPaginatedResponse",
    "CacheEntryResponse",
    "CacheSettingsPayload",
    "CacheSettingsResponse",
    "CacheStatsResponse",
    "DailyTrendPoint",
    "EmbeddingModelInfo",
    "LatencyBucketStat",
    "ModelUsageStat",
    "SemanticMatchCandidateItem",
    "SemanticMatchInsightsResponse",
    "TelemetryItemResponse",
    "get_cache_stats",
    "router",
]
