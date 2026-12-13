"""Authenticated SSE streaming chat completion API (with modular conversation & voice sub-routers)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
import logging
import time
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.conversations import (
    owned_conversation as _owned_conversation,
    router as conversations_router,
)
from app.api.v1.endpoints.voice import close_audio_client, router as voice_router
from app.chatbot.graph import chat_graph
from app.database.session import async_session_factory, get_db_session
from app.dependencies.auth import get_current_user
from app.guardrails.rate_limiter import RedisRateLimiter
from app.guardrails.schemas import Decision
from app.guardrails.service import get_guardrails_service
from app.llm.registry import validate_provider_model
from app.models.chat import ChatConversation, ChatMessage
from app.models.user import User
from app.schemas.chatbot import ChatCompletionRequest
from app.services.cache_engine import SemanticCacheEngine
from app.services.memory_service import is_stm_eligible, refresh_rolling_summary_background

logger = logging.getLogger(__name__)
router = APIRouter(tags=["Chatbot"])
router.include_router(conversations_router)
router.include_router(voice_router)


def _sse(event: str, data: dict[str, object]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


def _provider_status_code(exc: BaseException) -> int | None:
    """Extract an HTTP status from common SDK/HTTP-client exception shapes."""
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        for candidate in (
            getattr(current, "status_code", None),
            getattr(getattr(current, "response", None), "status_code", None),
        ):
            try:
                status_code = int(candidate)
            except (TypeError, ValueError):
                continue
            if 100 <= status_code <= 599:
                return status_code
        current = current.__cause__ or current.__context__
    return None


def _provider_error(exc: Exception) -> tuple[int, str]:
    error_name = type(exc).__name__.lower()
    error_text = str(exc).lower()
    upstream_status = _provider_status_code(exc)
    if (
        upstream_status == 503
        or "serviceunavailable" in error_name
        or "503" in error_text
        or "high demand" in error_text
        or "unavailable" in error_text
        or "overload" in error_text
    ):
        return 503, "This model is currently experiencing high demand, so use different models."
    if (
        upstream_status == 429
        or "ratelimit" in error_name
        or "toomanyrequests" in error_name
        or "resourceexhausted" in error_name
        or "429" in error_text
    ):
        return 429, "The selected provider is rate-limited. Retry later or choose another configured model."
    if upstream_status in (408, 504) or "timeout" in error_name or "deadlineexceeded" in error_name:
        return (
            504,
            "We're sorry — the selected model took longer than 3 minutes to respond, so the request was stopped automatically. Please try again or switch to a faster model.",
        )
    if "authentication" in error_name or "permission" in error_name:
        return 502, "The selected provider rejected its backend credentials or model access."
    if "notfound" in error_name:
        return 502, "The selected provider does not currently expose this model to the configured account."
    return 502, "The selected model could not complete this response."


async def _record_failed_cache_lookup(
    final_state: dict[str, object],
    *,
    user_id: uuid.UUID,
    conversation_id: uuid.UUID,
    query: str,
    provider: str,
    model: str,
    total_latency_ms: int,
    error_type: str | None = None,
    error_message: str | None = None,
) -> None:
    if final_state.get("is_cached") is True:
        return
    lookup = final_state.get("cache_lookup")
    cache_status = "error" if (error_type or error_message) else ("fetch" if final_state.get("skip_cache") else "miss")
    try:
        async with async_session_factory() as telemetry_db:
            await SemanticCacheEngine(telemetry_db, user_id).record_telemetry(
                query=query,
                cache_status=cache_status,
                provider=provider,
                model=model,
                input_tokens=0,
                output_tokens=0,
                lookup_latency_ms=getattr(lookup, "lookup_latency_ms", 0),
                total_latency_ms=total_latency_ms,
                conversation_id=conversation_id,
                similarity_score=getattr(lookup, "similarity_score", None),
                detected_language=final_state.get("input_language"),
                requested_language=final_state.get("effective_response_language"),
                current_query=query,
                rejected_candidates_snapshot=getattr(lookup, "rejected_candidates_snapshot", None),
                validation_explanation=getattr(lookup, "validation_explanation", None),
                error_type=error_type,
                error_message=error_message,
            )
    except Exception as telemetry_exc:
        logger.warning("Failed to persist failed chat cache telemetry (type=%s)", type(telemetry_exc).__name__)


@router.post("/chat/completions")
async def chat_completion(
    payload: ChatCompletionRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> StreamingResponse:
    validate_provider_model(payload.provider, payload.model)
    client_ip = request.client.host if (request is not None and request.client is not None) else "unknown"
    rate_limiter = RedisRateLimiter()
    await rate_limiter.check_and_acquire_stream(user.id, client_ip)
    try:
        existing_conversation: ChatConversation | None = None
        if payload.conversation_id:
            existing_conversation = await _owned_conversation(db, user, payload.conversation_id)

        verdict = await get_guardrails_service().check_input(payload.message, user_id=user.id, db=db)

        if verdict.effective_decision in (Decision.BLOCK, Decision.FALLBACK, Decision.REQUIRE_REVIEW):
            reason_cat = verdict.reason_category or "policy_violation"
            safe_message = verdict.user_safe_message or (
                f"I can't help with that request. If you think this is a mistake, reference ID: {verdict.request_id}."
            )
            blocked_conv_id = existing_conversation.id if existing_conversation is not None else None
            blocked_latency_ms = max(1, int(round(verdict.latency_ms)))
            blocked_query = f"[Guardrails blocked: {reason_cat}]"
            await SemanticCacheEngine(db, user.id).record_telemetry(
                query=blocked_query[:250],
                cache_status="blocked",
                provider=payload.provider,
                model=payload.model,
                input_tokens=0,
                output_tokens=0,
                lookup_latency_ms=0,
                total_latency_ms=blocked_latency_ms,
                conversation_id=blocked_conv_id,
                response_preview=safe_message,
                current_query=blocked_query,
                validation_explanation=f"Blocked by AI Guardrails ({reason_cat}).",
            )
            await db.close()

            async def blocked_event_stream() -> AsyncIterator[str]:
                try:
                    conv_val = str(blocked_conv_id) if blocked_conv_id is not None else None
                    yield _sse("response.start", {"conversation_id": conv_val, "provider": payload.provider, "model": payload.model})
                    yield _sse("content.delta", {"content": safe_message})
                    yield _sse(
                        "response.complete",
                        {
                            "conversation_id": conv_val,
                            "message_id": f"blocked-{uuid.uuid4()}",
                            "provider": payload.provider,
                            "model": payload.model,
                            "switched_from": None,
                            "switch_reason": None,
                            "latency_ms": blocked_latency_ms,
                            "is_cached": False,
                            "effective_response_language": "English",
                            "input_language": "English",
                            "language_policy": "default",
                            "blocked": True,
                            "reason_category": reason_cat,
                        },
                    )
                finally:
                    await rate_limiter.release_stream(user.id)

            return StreamingResponse(
                blocked_event_stream(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
            )

        effective_message = verdict.redacted_content or payload.message
        if existing_conversation is not None:
            conversation = existing_conversation
        else:
            conversation = ChatConversation(
                owner_id=user.id,
                title=effective_message.replace("\n", " ")[:72],
                selected_provider=payload.provider,
                selected_model=payload.model,
            )
            db.add(conversation)
            await db.flush()

        conversation.selected_provider = payload.provider
        conversation.selected_model = payload.model
        if conversation.title == "New chat":
            conversation.title = effective_message.replace("\n", " ")[:72]
        user_message = ChatMessage(
            owner_id=user.id,
            conversation_id=conversation.id,
            role="user",
            content=effective_message,
            provider=payload.provider,
            model_id=payload.model,
            status="completed",
        )
        db.add(user_message)
        await db.commit()
        await db.refresh(user_message)
        conversation_id, user_message_id, user_id = conversation.id, user_message.id, user.id
        await db.close()
    except BaseException:
        await rate_limiter.release_stream(user.id)
        raise

    async def event_stream() -> AsyncIterator[str]:
        yield _sse("response.start", {"conversation_id": str(conversation_id), "provider": payload.provider, "model": payload.model})
        final_state: dict[str, object] = {}
        stream_started_at = time.perf_counter()
        try:
            async with async_session_factory() as stream_db:
                try:
                    async for mode, item in chat_graph.astream(
                        {
                            "db": stream_db,
                            "user_id": user_id,
                            "conversation_id": conversation_id,
                            "user_message_id": user_message_id,
                            "message": effective_message,
                            "provider": payload.provider,
                            "model": payload.model,
                            "memory_enabled": payload.memory_enabled,
                        },
                        stream_mode=["custom", "values"],
                    ):
                        if mode == "custom" and isinstance(item, dict):
                            evt = item.get("event")
                            if evt == "content.delta":
                                yield _sse("content.delta", {"content": item.get("data", "")})
                            elif evt in ("status.update", "cache.telemetry", "verification.result"):
                                yield _sse(str(evt), item.get("data", {}))
                        elif mode == "values" and isinstance(item, dict):
                            final_state = item
                except BaseException:
                    await stream_db.rollback()
                    raise
                finally:
                    await stream_db.close()

            usage = final_state.get("usage", {})
            if isinstance(usage, dict):
                yield _sse("usage", usage)
            active_prov = str(final_state.get("active_provider") or payload.provider)
            active_mod = str(final_state.get("active_model") or payload.model)
            if not bool(final_state.get("output_blocked", False)) and is_stm_eligible(active_prov, payload.memory_enabled):
                asyncio.create_task(refresh_rolling_summary_background(conversation_id, user_id, active_model=active_mod))
            yield _sse(
                "response.complete",
                {
                    "conversation_id": str(conversation_id),
                    "message_id": str(final_state.get("assistant_message_id", "")),
                    "provider": final_state.get("active_provider", payload.provider),
                    "model": final_state.get("active_model", payload.model),
                    "switched_from": final_state.get("switched_from"),
                    "switch_reason": final_state.get("switch_reason"),
                    "latency_ms": final_state.get("latency_ms"),
                    "is_cached": final_state.get("is_cached", False),
                    "effective_response_language": final_state.get("effective_response_language", "English"),
                    "input_language": final_state.get("input_language", "English"),
                    "language_policy": final_state.get("language_policy", "default"),
                },
            )
        except HTTPException as exc:
            yield _sse("response.error", {"status": exc.status_code, "detail": exc.detail})
        except Exception as exc:
            error_status, detail = _provider_error(exc)
            logger.warning(
                "Chat generation failed (type=%s provider=%s model=%s upstream_status=%s response_status=%s)",
                type(exc).__name__,
                payload.provider,
                payload.model,
                _provider_status_code(exc),
                error_status,
            )
            await _record_failed_cache_lookup(
                final_state,
                user_id=user_id,
                conversation_id=conversation_id,
                query=effective_message,
                provider=payload.provider,
                model=payload.model,
                total_latency_ms=max(0, int((time.perf_counter() - stream_started_at) * 1000)),
                error_type=type(exc).__name__,
                error_message=detail,
            )
            yield _sse("response.error", {"status": error_status, "detail": detail})
        finally:
            await rate_limiter.release_stream(user.id)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


__all__ = [
    "_owned_conversation",
    "_provider_error",
    "_provider_status_code",
    "close_audio_client",
    "router",
]
