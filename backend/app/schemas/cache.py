"""Pydantic request and response schemas for semantic cache entries, telemetry, and analytics."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional
import uuid

from pydantic import BaseModel, Field

from app.services.cache_engine import (
    DEFAULT_BORDERLINE_RECALL_FLOOR,
    DEFAULT_CACHE_TTL_HOURS,
    DEFAULT_SIMILARITY_THRESHOLD,
)


class CacheEntryResponse(BaseModel):
    id: uuid.UUID
    query: str
    normalized_query: str
    response: str
    detected_language: str
    intent: str
    depth_scope: str
    critical_entities: list[str]
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    hit_count: int
    status: str
    created_at: datetime
    expires_at: datetime
    last_hit_at: Optional[datetime] = None
    model_config = {"from_attributes": True}


class CacheEntriesPaginatedResponse(BaseModel):
    items: list[CacheEntryResponse]
    total: int
    page: int
    page_size: int
    total_pages: int


class SemanticMatchCandidateItem(BaseModel):
    rank: Optional[int] = None
    cache_entry_id: Optional[str] = None
    previous_query: str
    similarity_score: float
    intent_compatible: bool
    intent_status: str
    confidence: float = 0.0
    intent_summary: str = ""
    reason: str = ""
    detected_language: str = "English"
    model: str = ""
    selected: bool = False


class SemanticMatchInsightsResponse(BaseModel):
    current_query: str
    cache_decision: str
    cache_status: str
    similarity_threshold: float = DEFAULT_SIMILARITY_THRESHOLD
    stage2_recall_floor: float = DEFAULT_BORDERLINE_RECALL_FLOOR
    matched_queries: list[SemanticMatchCandidateItem] = []
    selected_cache_entry_id: Optional[str] = None
    selected_previous_query: Optional[str] = None
    returned_cached_response: Optional[str] = None
    validation_explanation: Optional[str] = None
    rejected_candidates: list[SemanticMatchCandidateItem] = []


class TelemetryItemResponse(BaseModel):
    id: uuid.UUID
    request_id: str = ""
    query_preview: str
    cache_status: str
    provider: str
    model: str
    detected_language: str
    requested_language: str = "en"
    input_tokens: int
    output_tokens: int
    tokens_saved: int
    cache_lookup_latency_ms: int
    llm_latency_ms: int = 0
    total_latency_ms: int
    similarity_score: Optional[float] = None
    matched_entry_id: Optional[uuid.UUID] = None
    matched_query: Optional[str] = None
    response_preview: Optional[str] = None
    error_type: Optional[str] = None
    error_message: Optional[str] = None
    fact_verification: Optional[dict[str, Any]] = None
    semantic_match_insights: Optional[SemanticMatchInsightsResponse] = None
    created_at: datetime
    model_config = {"from_attributes": True}


class DailyTrendPoint(BaseModel):
    date: str
    hits: int
    misses: int
    exact_hits: int = 0
    semantic_hits: int = 0
    requests: int
    hit_rate_pct: float = 0.0
    tokens_saved: int
    input_tokens_saved: int = 0
    output_tokens_saved: int = 0
    total_input_tokens: int = 0
    total_output_tokens: int = 0
    avg_latency_ms: float


class LatencyBucketStat(BaseModel):
    bucket: str
    exact_hits: int = 0
    semantic_hits: int = 0
    misses: int = 0
    count: int = 0


class ModelUsageStat(BaseModel):
    provider: str
    model: str
    requests: int
    hits: int
    misses: int
    input_tokens: int
    output_tokens: int
    total_tokens: int
    tokens_saved: int
    avg_latency_ms: float


class EmbeddingModelInfo(BaseModel):
    name: str
    dimensions: int
    status: str = "active"


class CacheStatsResponse(BaseModel):
    total_requests: int
    cache_hits: int
    cache_misses: int
    blocked_requests: int = 0
    fetch_requests: int = 0
    hit_rate_pct: float
    exact_hits: int
    semantic_hits: int
    exact_hit_rate_pct: float = 0.0
    semantic_hit_rate_pct: float = 0.0
    llm_calls_avoided: int = 0
    real_tokens_saved: int
    input_tokens_saved: int = 0
    output_tokens_saved: int = 0
    total_input_tokens: int = 0
    total_output_tokens: int = 0
    avg_hit_latency_ms: float
    avg_exact_hit_latency_ms: float = 0.0
    avg_semantic_hit_latency_ms: float = 0.0
    avg_miss_latency_ms: float
    avg_overall_latency_ms: float = 0.0
    p50_latency_ms: float = 0.0
    p95_latency_ms: float = 0.0
    p99_latency_ms: float = 0.0
    p50_hit_latency_ms: float = 0.0
    p95_hit_latency_ms: float = 0.0
    p99_hit_latency_ms: float = 0.0
    p50_miss_latency_ms: float = 0.0
    p95_miss_latency_ms: float = 0.0
    p99_miss_latency_ms: float = 0.0
    total_entries_count: int
    recent_activity: list[TelemetryItemResponse]
    daily_trends: list[DailyTrendPoint] = []
    model_usage: list[ModelUsageStat] = []
    latency_buckets: list[LatencyBucketStat] = []
    embedding_model_info: Optional[EmbeddingModelInfo] = None
    first_request_date: Optional[str] = None


class CacheSettingsPayload(BaseModel):
    similarity_threshold: float = Field(ge=0.70, le=0.99, default=DEFAULT_SIMILARITY_THRESHOLD)
    default_ttl_hours: int = Field(ge=1, le=48, default=DEFAULT_CACHE_TTL_HOURS)


class CacheSettingsResponse(BaseModel):
    similarity_threshold: float
    default_ttl_hours: int
