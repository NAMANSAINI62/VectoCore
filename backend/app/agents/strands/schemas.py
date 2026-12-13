"""Typed schemas for AWS Strands FactVerifierAgent inputs and outputs."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

VerificationStatus = Literal["verified", "corrected", "partial", "skipped"]


class EvidenceItem(BaseModel):
    """Compact source digest passed to FactVerifierAgent (<= 400 chars)."""

    source_id: str
    title: str = ""
    domain: str = ""
    url: str = ""
    display_date: str = "date not shown"
    digest: str = ""


class FactVerificationLLMOutput(BaseModel):
    """Structured verdict schema returned by AWS Strands FactVerifierAgent."""

    status: Literal["verified", "corrected", "partial"] = Field(
        default="verified",
        description=(
            "'verified' when all factual claims, dates, and numbers match the retrieved sources; "
            "'corrected' when one or more unsupported/contradicted claims were fixed in corrected_answer; "
            "'partial' when minor details could not be confirmed from the provided snippets."
        ),
    )
    claims_checked: int = Field(
        default=0,
        ge=0,
        le=50,
        description="Total distinct factual claims checked against the retrieved sources.",
    )
    claims_grounded: int = Field(
        default=0,
        ge=0,
        le=50,
        description="Number of checked claims directly supported by the retrieved sources.",
    )
    issues_found: list[str] = Field(
        default_factory=list,
        description="Concise list (max 4 items) of unsupported, stale, or contradicted claims detected. Empty when fully verified.",
    )
    corrected_answer: str = Field(
        default="",
        description=(
            "Full corrected answer ONLY when status is 'corrected' (preserving exact inline citations and Sources block). "
            "Must be an empty string '' when status is 'verified' or 'partial'."
        ),
    )


class FactVerificationResult(BaseModel):
    """Enriched verification telemetry persisted on CacheTelemetry and streamed via SSE."""

    status: VerificationStatus = "skipped"
    claims_checked: int = 0
    claims_grounded: int = 0
    issues_found: list[str] = Field(default_factory=list)
    corrected_answer: str | None = None
    verifier_model: str = ""
    verifier_provider: str = ""
    latency_ms: int = 0
    otel_trace_id: str | None = None
    sources_checked: int = 0
    reason: str | None = None

    def to_telemetry_dict(self) -> dict[str, Any]:
        """Serialize compact audit metadata for SSE and JSONB persistence (omits full corrected_answer text)."""
        return {
            "status": self.status,
            "claims_checked": self.claims_checked,
            "claims_grounded": self.claims_grounded,
            "issues_found": list(self.issues_found[:4]),
            "verifier_model": self.verifier_model,
            "verifier_provider": self.verifier_provider,
            "latency_ms": self.latency_ms,
            "otel_trace_id": self.otel_trace_id,
            "sources_checked": self.sources_checked,
            "reason": self.reason,
        }
