"""Provider/model listing and authenticated conversation CRUD endpoints."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.session import get_db_session
from app.dependencies.auth import get_current_user
from app.llm.registry import available_models, is_valid_model_pair, provider_options
from app.models.cache import CacheTelemetry
from app.models.chat import ChatConversation, ChatMessage
from app.models.user import User
from app.schemas.chatbot import (
    ChatMessageResponse,
    ConversationCreate,
    ConversationResponse,
    ConversationUpdate,
    ModelResponse,
    ProviderResponse,
)
from app.services.memory_service import delete_cached_summary

router = APIRouter(tags=["Conversations"])


async def owned_conversation(db: AsyncSession, user: User, conversation_id: uuid.UUID) -> ChatConversation:
    conversation = await db.scalar(
        select(ChatConversation).where(
            ChatConversation.id == conversation_id,
            ChatConversation.owner_id == user.id,
        )
    )
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return conversation


@router.get("/providers", response_model=list[ProviderResponse])
async def get_providers(_: User = Depends(get_current_user)) -> list[ProviderResponse]:
    return [ProviderResponse.model_validate(item) for item in provider_options()]


@router.get("/models", response_model=list[ModelResponse])
async def get_models(_: User = Depends(get_current_user)) -> list[ModelResponse]:
    return [
        ModelResponse(
            id=item.id,
            name=item.name,
            provider=item.provider,
            tier=item.tier,
            supports_memory=item.supports_short_term_memory,
        )
        for item in available_models()
    ]


@router.post("/conversations", response_model=ConversationResponse, status_code=status.HTTP_201_CREATED)
async def create_conversation(
    payload: ConversationCreate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> ConversationResponse:
    if not is_valid_model_pair(payload.provider, payload.model):
        raise HTTPException(status_code=422, detail="The selected model is not available for this provider.")
    conversation = ChatConversation(
        owner_id=user.id,
        title=payload.title.strip(),
        selected_provider=payload.provider,
        selected_model=payload.model,
    )
    db.add(conversation)
    await db.commit()
    await db.refresh(conversation)
    return ConversationResponse.model_validate({**conversation.__dict__, "messages": []})


@router.get("/conversations", response_model=list[ConversationResponse])
async def list_conversations(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> list[ConversationResponse]:
    rows = await db.scalars(
        select(ChatConversation)
        .where(ChatConversation.owner_id == user.id)
        .order_by(ChatConversation.updated_at.desc())
        .limit(100)
    )
    return [ConversationResponse.model_validate({**row.__dict__, "messages": []}) for row in rows.all()]


@router.get("/conversations/{conversation_id}", response_model=ConversationResponse)
async def get_conversation(
    conversation_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> ConversationResponse:
    conversation = await owned_conversation(db, user, conversation_id)
    rows = list(
        (
            await db.scalars(
                select(ChatMessage)
                .where(
                    ChatMessage.conversation_id == conversation.id,
                    ChatMessage.owner_id == user.id,
                    ChatMessage.status.in_(("completed", "blocked")),
                )
                .order_by(ChatMessage.created_at.asc(), ChatMessage.id.asc())
            )
        ).all()
    )
    tel_rows = list(
        (
            await db.scalars(
                select(CacheTelemetry)
                .where(
                    CacheTelemetry.conversation_id == conversation.id,
                    CacheTelemetry.owner_id == user.id,
                )
                .order_by(CacheTelemetry.created_at.asc(), CacheTelemetry.id.asc())
            )
        ).all()
    )

    used_tel_ids: set[uuid.UUID] = set()
    messages: list[ChatMessageResponse] = []
    last_user_text = ""

    for row in rows:
        if row.role == "user":
            last_user_text = (row.content or "").strip()
            messages.append(ChatMessageResponse.model_validate(row))
            continue

        matched_tel: CacheTelemetry | None = None
        if tel_rows:
            best_score: tuple[int, float] | None = None
            prompt_prefix = last_user_text[:120].lower()
            for t in tel_rows:
                if t.id in used_tel_ids:
                    continue
                delta = abs((t.created_at - row.created_at).total_seconds())
                if delta > 180:
                    continue
                q_prev = (t.current_query or t.query_preview or "").strip()[:120].lower()
                query_match = (
                    0
                    if (prompt_prefix and q_prev and (q_prev.startswith(prompt_prefix[:40]) or prompt_prefix.startswith(q_prev[:40])))
                    else 1
                )
                score = (query_match, delta)
                if best_score is None or score < best_score:
                    best_score, matched_tel = score, t

        telemetry_payload: dict[str, object] | None = None
        if matched_tel is not None:
            used_tel_ids.add(matched_tel.id)
            st = matched_tel.cache_status
            is_hit = st in ("exact_hit", "semantic_hit")
            cache_type = "exact" if st == "exact_hit" else ("semantic" if st == "semantic_hit" else st)
            cache_source = (
                "Exact Cache (Redis)"
                if st == "exact_hit"
                else ("Semantic Cache (pgvector)" if st == "semantic_hit" else st)
            )
            telemetry_payload = {
                "hit": is_hit,
                "cache_type": cache_type,
                "cache_source": cache_source,
                "detected_language": matched_tel.detected_language,
                "effective_response_language": matched_tel.detected_language,
                "similarity_score": matched_tel.similarity_score,
                "lookup_latency_ms": matched_tel.cache_lookup_latency_ms or 0,
                "total_latency_ms": matched_tel.total_latency_ms or row.latency_ms or 0,
                "llm_latency_ms": matched_tel.llm_latency_ms,
                "saved_tokens": matched_tel.tokens_saved or 0,
                "matched_query": matched_tel.matched_query,
                "current_query": matched_tel.current_query or matched_tel.query_preview,
                "input_tokens": matched_tel.input_tokens or row.input_tokens or 0,
                "output_tokens": matched_tel.output_tokens or row.output_tokens or 0,
                "fact_verification": getattr(matched_tel, "fact_verification", None),
            }

        messages.append(
            ChatMessageResponse.model_validate({
                "id": row.id,
                "role": row.role,
                "content": row.content,
                "provider": row.provider,
                "model_id": row.model_id,
                "input_tokens": row.input_tokens,
                "output_tokens": row.output_tokens,
                "latency_ms": row.latency_ms,
                "status": row.status,
                "created_at": row.created_at,
                "cache_telemetry": telemetry_payload,
            })
        )

    return ConversationResponse.model_validate({**conversation.__dict__, "messages": messages})


@router.patch("/conversations/{conversation_id}", response_model=ConversationResponse)
async def update_conversation(
    conversation_id: uuid.UUID,
    payload: ConversationUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> ConversationResponse:
    conversation = await owned_conversation(db, user, conversation_id)
    changes = payload.model_dump(exclude_unset=True)
    provider = changes.get("provider", conversation.selected_provider)
    model = changes.get("model", conversation.selected_model)
    if not is_valid_model_pair(provider, model):
        raise HTTPException(status_code=422, detail="The selected model is not available for this provider.")
    if "title" in changes:
        conversation.title = changes["title"].strip()
    conversation.selected_provider = provider
    conversation.selected_model = model
    await db.commit()
    await db.refresh(conversation)
    return ConversationResponse.model_validate({**conversation.__dict__, "messages": []})


@router.delete("/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    conversation = await owned_conversation(db, user, conversation_id)
    await db.delete(conversation)
    await db.commit()
    await delete_cached_summary(conversation.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
