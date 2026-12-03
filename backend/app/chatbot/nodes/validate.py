"""Request validation node (input length bounds and provider/model validation)."""

from __future__ import annotations

import time
from typing import Any

from app.chatbot.state import ChatState
from app.guardrails.config.settings import get_guardrails_settings
from app.llm.registry import validate_provider_model


async def validate_request(state: ChatState) -> dict[str, Any]:
    """Validate prompt length bounds and selected provider/model availability."""
    message = state.get("message", "").strip()
    max_chars = get_guardrails_settings().GUARDRAILS_MAX_INPUT_CHARS
    if not message or len(message) > max_chars:
        raise ValueError(f"Message must contain 1-{max_chars} non-whitespace characters.")
    validate_provider_model(state["provider"], state["model"])
    return {"message": message, "started_at": time.perf_counter()}
