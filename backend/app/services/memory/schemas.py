"""Schemas and structured-output helpers for Pragmatic Hybrid Short-Term Memory."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import re
from typing import Any

from langchain_core.messages import BaseMessage, HumanMessage
from pydantic import BaseModel, Field

from app.services.token_service import count_tokens


@dataclass
class MemorySummaryPayload:
    structured_state: dict[str, Any] = field(default_factory=dict)
    rolling_summary: str = ""
    summary_upto_message_id: str | None = None
    summarized_message_count: int = 0
    token_count: int = 0
    helper_model: str | None = None
    updated_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "structured_state": self.structured_state,
            "rolling_summary": self.rolling_summary,
            "summary_upto_message_id": self.summary_upto_message_id,
            "summarized_message_count": self.summarized_message_count,
            "token_count": self.token_count,
            "helper_model": self.helper_model,
            "updated_at": self.updated_at,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MemorySummaryPayload":
        raw_state = data.get("structured_state")
        return cls(
            structured_state=raw_state if isinstance(raw_state, dict) else {},
            rolling_summary=str(data.get("rolling_summary") or "").strip(),
            summary_upto_message_id=str(data["summary_upto_message_id"]) if data.get("summary_upto_message_id") else None,
            summarized_message_count=int(data.get("summarized_message_count") or 0),
            token_count=int(data.get("token_count") or 0),
            helper_model=str(data["helper_model"]) if data.get("helper_model") else None,
            updated_at=str(data.get("updated_at") or ""),
        )


@dataclass
class SlidingWindowResult:
    messages: list[BaseMessage] = field(default_factory=list)
    total_completed_count: int = 0
    window_tokens: int = 0
    dropped_for_budget: int = 0


@dataclass
class RewriteResult:
    needs_context: bool
    standalone_query: str
    cacheable: bool
    rewritten: bool = False
    helper_model: str | None = None
    timed_out: bool = False
    reason: str = ""


class _RewriteOutputSchema(BaseModel):
    needs_context: bool = Field(default=True, description="True if the latest message depends on prior turns.")
    standalone_query: str = Field(default="", description="Concise self-contained rewritten query.")
    cacheable: bool = Field(default=True, description="False if tightly bound to editing/continuing a specific prior reply.")


class _StructuredStateSchema(BaseModel):
    active_topic: str = Field(default="")
    user_goal: str = Field(default="")
    tech_stack: list[str] = Field(default_factory=list)
    config_history: list[str] = Field(
        default_factory=list,
        description="Exact numeric/config settings and original->updated changes (e.g. 'Cache TTL: 15 min -> 60 min').",
    )
    user_preferences: list[str] = Field(
        default_factory=list,
        description="Stated personal preferences (favorite language, UI theme, learning goals).",
    )
    decisions: list[str] = Field(default_factory=list)
    corrections: list[str] = Field(default_factory=list)
    open_tasks: list[str] = Field(default_factory=list)


class _MemorySummaryOutputSchema(BaseModel):
    structured_state: _StructuredStateSchema = Field(default_factory=_StructuredStateSchema)
    rolling_summary: str = Field(default="")


def _extract_json_object(raw: str) -> dict[str, Any] | None:
    cleaned = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.DOTALL).strip()
    match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
    if not match:
        return None
    try:
        parsed = json.loads(match.group(0))
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


async def _invoke_structured_or_json(
    llm: Any,
    prompt: str,
    schema_cls: type[BaseModel],
    timeout_sec: float,
) -> tuple[dict[str, Any] | None, int]:
    """Prefer native Pydantic `with_structured_output`; fall back to JSON extraction if unsupported."""
    if hasattr(llm, "with_structured_output"):
        try:
            structured_llm = llm.with_structured_output(schema_cls)
            if hasattr(structured_llm, "ainvoke"):
                result = await asyncio.wait_for(
                    structured_llm.ainvoke([HumanMessage(content=prompt)]),
                    timeout=timeout_sec,
                )
                if isinstance(result, BaseModel):
                    dumped = result.model_dump()
                    return dumped, count_tokens(json.dumps(dumped, ensure_ascii=False))
                if isinstance(result, dict):
                    return result, count_tokens(json.dumps(result, ensure_ascii=False))
        except asyncio.TimeoutError:
            raise
        except Exception:
            pass

    resp = await asyncio.wait_for(llm.ainvoke([HumanMessage(content=prompt)]), timeout=timeout_sec)
    raw_text = str(getattr(resp, "content", "") or "")
    return _extract_json_object(raw_text), count_tokens(raw_text)
