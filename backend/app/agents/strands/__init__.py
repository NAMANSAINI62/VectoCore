"""AWS Strands FactVerifierAgent package exports."""

from app.agents.strands.evidence import (
    MAX_CHARS_PER_SOURCE_DIGEST,
    MAX_DRAFT_ANSWER_CHARS,
    MAX_VERIFIER_SOURCES,
    build_verification_prompt,
    extract_compact_evidence,
)
from app.agents.strands.fact_verifier import verify_live_answer
from app.agents.strands.model_factory import (
    MAX_VERIFIER_CANDIDATES,
    VerifierModelCandidate,
    build_strands_model,
    select_verifier_candidates,
)
from app.agents.strands.schemas import (
    EvidenceItem,
    FactVerificationLLMOutput,
    FactVerificationResult,
    VerificationStatus,
)

__all__ = [
    "EvidenceItem",
    "FactVerificationLLMOutput",
    "FactVerificationResult",
    "MAX_CHARS_PER_SOURCE_DIGEST",
    "MAX_DRAFT_ANSWER_CHARS",
    "MAX_VERIFIER_CANDIDATES",
    "MAX_VERIFIER_SOURCES",
    "VerificationStatus",
    "VerifierModelCandidate",
    "build_strands_model",
    "build_verification_prompt",
    "extract_compact_evidence",
    "select_verifier_candidates",
    "verify_live_answer",
]
