"""Voice dictation (Groq Whisper STT), transcript polishing, and Microsoft Edge Neural TTS endpoints."""

from __future__ import annotations

import asyncio
import logging
import re

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
import httpx

from app.config.settings import get_settings
from app.dependencies.auth import get_current_user
from app.guardrails.rate_limiter import RedisRateLimiter
from app.models.user import User
from app.schemas.chatbot import (
    AudioTranscribeResponse,
    TextToSpeechRequest,
    VoicePolishRequest,
    VoicePolishResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter(tags=["Voice"])
settings = get_settings()
_groq_audio_client = httpx.AsyncClient(timeout=60.0)

_FIXED_EDGE_TTS_VOICE = "en-US-EmmaMultilingualNeural"
_FIXED_EDGE_TTS_RATE = "-4%"

_VOICE_POLISH_SYSTEM_PROMPT = (
    "You are a Wispr Flow-style voice-to-text editor for an AI assistant chat box (VectoCore). "
    "Rewrite the user's raw spoken transcript into clean, natural, ready-to-send text:\n"
    "1. Remove filler words and hesitations in English, Hindi, and Hinglish "
    "(e.g., um, uh, er, like, you know, actually, basically, matlab, haan, toh, arre, woh).\n"
    "2. Resolve self-corrections and mid-sentence restarts—keep only the speaker's final intended meaning "
    "(e.g., '3 pm no wait 5 pm' -> '5 PM'; 'kal nahi parso' -> 'parso').\n"
    "3. Fix punctuation, capitalization, and spacing so it reads clearly as a concise AI prompt.\n"
    "4. Preserve the speaker's original language, script, and exact meaning: English stays English, "
    "Hindi (Devanagari) stays Hindi, and Hinglish (Romanized Hindi+English) stays clean Hinglish. "
    "NEVER invent, substitute, or guess different words or topics. "
    "Do NOT translate, do NOT answer the prompt, and do NOT add quotes or explanations. "
    "Output ONLY the cleaned text."
)


async def close_audio_client() -> None:
    """Close shared audio HTTP client on application shutdown."""
    if not _groq_audio_client.is_closed:
        await _groq_audio_client.aclose()


def _clean_tts_text(raw: str) -> str:
    cleaned = re.sub(r"\[(\d+)\]\([^)]+\)", "", raw)
    cleaned = re.sub(r"https?://\S+", "", cleaned)
    cleaned = re.sub(r"[*_`#>~-]+", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


async def _polish_voice_transcript(raw_text: str) -> str:
    """Clean raw voice dictation (remove fillers, fix self-corrections, add punctuation) via fast Groq LLM."""
    cleaned = (raw_text or "").strip()
    api_key = (settings.GROQ_API_KEY or "").strip()
    if not cleaned or not api_key:
        return cleaned
    payload: dict[str, object] = {
        "model": settings.GROQ_DEFAULT_MODEL,
        "temperature": 0.0,
        "max_tokens": 2048,
        "messages": [
            {"role": "system", "content": _VOICE_POLISH_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    "Clean and punctuate ONLY the spoken text inside <transcript> tags. "
                    f"Do NOT answer, fulfill, or expand it.\n<transcript>\n{cleaned}\n</transcript>"
                ),
            },
        ],
    }
    if "gpt-oss" in settings.GROQ_DEFAULT_MODEL.lower():
        payload["reasoning_effort"] = "low"
    try:
        resp = await _groq_audio_client.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=payload,
            timeout=15.0,
        )
        if resp.status_code < 400:
            choices = (resp.json() or {}).get("choices") or []
            if choices:
                choice = choices[0]
                finish_reason = choice.get("finish_reason")
                polished = str(((choice.get("message") or {}).get("content") or "")).strip()
                if polished.startswith("<transcript>") and polished.endswith("</transcript>"):
                    polished = polished[len("<transcript>") : -len("</transcript>")].strip()
                max_len = max(int(len(cleaned) * 1.35), len(cleaned) + 60)
                min_len = int(len(cleaned) * 0.45) if len(cleaned) >= 200 else 1
                if polished and finish_reason != "length" and min_len <= len(polished) <= max_len:
                    return polished
    except Exception as exc:
        logger.warning("Voice polish skipped (%s); returning raw transcript.", exc)
    return cleaned


@router.post("/chat/voice-polish", response_model=VoicePolishResponse)
async def polish_voice_text(
    payload: VoicePolishRequest,
    user: User = Depends(get_current_user),
) -> VoicePolishResponse:
    await RedisRateLimiter().check_endpoint_limit("chat_transcribe", str(user.id), limit_per_min=15)
    polished = await _polish_voice_transcript(payload.text)
    return VoicePolishResponse(polished_text=polished, raw_text=payload.text)


@router.post("/chat/transcribe", response_model=AudioTranscribeResponse)
async def transcribe_audio(
    file: UploadFile = File(...),
    polish: bool = Query(default=True),
    language: str | None = Query(default=None),
    user: User = Depends(get_current_user),
) -> AudioTranscribeResponse:
    await RedisRateLimiter().check_endpoint_limit("chat_transcribe", str(user.id), limit_per_min=30)
    api_key = (settings.GROQ_API_KEY or "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Groq API key is not configured.")
    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio recording.")

    whisper_data: dict[str, str] = {
        "model": settings.GROQ_STT_MODEL,
        "temperature": "0",
        "response_format": "verbose_json",
    }
    clean_lang = (language or "").strip().lower()
    if clean_lang in {"en", "hi"}:
        whisper_data["language"] = clean_lang

    resp = await _groq_audio_client.post(
        "https://api.groq.com/openai/v1/audio/transcriptions",
        headers={"Authorization": f"Bearer {api_key}"},
        data=whisper_data,
        files={"file": (file.filename or "recording.webm", audio_bytes, file.content_type or "audio/webm")},
    )
    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail=f"Groq STT error: {resp.text[:300]}")
    body = resp.json()
    segments = body.get("segments")
    if isinstance(segments, list) and segments:
        kept = [
            str(seg.get("text") or "").strip()
            for seg in segments
            if isinstance(seg, dict)
            and str(seg.get("text") or "").strip()
            and not (float(seg.get("no_speech_prob") or 0.0) > 0.78 and float(seg.get("avg_logprob") or 0.0) < -1.0)
        ]
        raw_transcript = " ".join(kept).strip()
    else:
        raw_transcript = (body.get("text") or "").strip()

    final_transcript = await _polish_voice_transcript(raw_transcript) if (polish and raw_transcript) else raw_transcript
    return AudioTranscribeResponse(transcript=final_transcript, model=settings.GROQ_STT_MODEL)


async def _synthesize_edge_tts(text: str) -> bytes | None:
    try:
        import edge_tts  # type: ignore[import-untyped]
    except Exception as exc:
        logger.warning("edge-tts package unavailable: %s", exc)
        return None

    async def _collect() -> bytes:
        communicate = edge_tts.Communicate(text=text, voice=_FIXED_EDGE_TTS_VOICE, rate=_FIXED_EDGE_TTS_RATE)
        return b"".join(
            chunk["data"]
            async for chunk in communicate.stream()
            if chunk.get("type") == "audio" and chunk.get("data")
        )

    for attempt in range(3):
        try:
            audio_bytes = await asyncio.wait_for(_collect(), timeout=30.0)
            if len(audio_bytes) > 100:
                return audio_bytes
        except Exception as exc:
            logger.warning("Edge TTS attempt %d failed (%s: %s)", attempt + 1, type(exc).__name__, exc)
            if attempt < 2:
                await asyncio.sleep(0.4)
    return None


@router.post("/chat/tts")
async def synthesize_speech(
    payload: TextToSpeechRequest,
    user: User = Depends(get_current_user),
) -> Response:
    await RedisRateLimiter().check_endpoint_limit("chat_tts", str(user.id), limit_per_min=60)
    cleaned = _clean_tts_text(payload.text)[:5000]
    if not cleaned:
        raise HTTPException(status_code=400, detail="Nothing speakable in message.")
    if edge_mp3 := await _synthesize_edge_tts(cleaned):
        return Response(content=edge_mp3, media_type="audio/mpeg", headers={"X-TTS-Provider": "edge-tts"})
    raise HTTPException(
        status_code=503,
        detail="Edge Neural TTS is temporarily unavailable. Falling back to browser speech synthesis.",
    )
