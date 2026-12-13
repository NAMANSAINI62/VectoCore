"""Lightweight in-process OpenTelemetry span helper for AWS Strands agents ($0 external cost)."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import time
from typing import Iterator

from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider

_TRACER_NAME = "vectocore.strands.fact_verifier"
_TRACER_INITIALIZED = False


def _ensure_local_tracer() -> trace.Tracer:
    """Ensure an in-process SDK TracerProvider exists so real 128-bit trace IDs are generated locally."""
    global _TRACER_INITIALIZED
    if not _TRACER_INITIALIZED:
        current = trace.get_tracer_provider()
        if not isinstance(current, TracerProvider):
            trace.set_tracer_provider(TracerProvider())
        _TRACER_INITIALIZED = True
    return trace.get_tracer(_TRACER_NAME)


@dataclass
class VerificationSpanSummary:
    trace_id: str | None = None
    duration_ms: int = 0


@contextmanager
def start_verification_span(
    *,
    sources_count: int,
    provider: str = "",
    model: str = "",
) -> Iterator[VerificationSpanSummary]:
    """Record a local OpenTelemetry span around FactVerifierAgent execution and return trace_id + duration_ms."""
    tracer = _ensure_local_tracer()
    summary = VerificationSpanSummary()
    t0 = time.perf_counter()
    with tracer.start_as_current_span("strands.fact_verifier") as span:
        span.set_attribute("vectocore.agent", "FactVerifierAgent")
        span.set_attribute("vectocore.sources_count", int(sources_count))
        if provider:
            span.set_attribute("llm.provider", provider)
        if model:
            span.set_attribute("llm.model", model)
        ctx = span.get_span_context()
        if ctx and ctx.trace_id:
            summary.trace_id = f"{ctx.trace_id:032x}"
        try:
            yield summary
        finally:
            summary.duration_ms = max(1, int((time.perf_counter() - t0) * 1000))
            span.set_attribute("vectocore.duration_ms", summary.duration_ms)
