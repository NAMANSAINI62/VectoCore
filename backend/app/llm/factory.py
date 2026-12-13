"""LangChain chat model instantiation and provider/model validation factory."""

from __future__ import annotations

from collections.abc import Callable

from fastapi import HTTPException
from langchain_cohere import ChatCohere
from langchain_core.language_models import BaseChatModel
from langchain_google_genai import ChatGoogleGenerativeAI
from langchain_groq import ChatGroq
from langchain_nvidia_ai_endpoints import ChatNVIDIA
from langchain_openai import ChatOpenAI

from app.llm import catalog
from app.llm.catalog import is_valid_model_pair, settings


def validate_provider_model(provider: str, model: str) -> None:
    if not is_valid_model_pair(provider, model):
        raise HTTPException(status_code=422, detail="The selected model is not available for this provider.")
    if not catalog._is_provider_configured(provider):
        raise HTTPException(status_code=503, detail=f"The {provider} provider is not configured on the backend.")


def get_chat_model(provider: str, model: str, *, streaming: bool = True) -> BaseChatModel:
    validate_provider_model(provider, model)
    builders: dict[str, Callable[[], BaseChatModel]] = {
        "groq": lambda: ChatGroq(
            model=model,
            api_key=settings.GROQ_API_KEY,
            timeout=settings.OPENROUTER_TIMEOUT_SECONDS,
            max_retries=1,
            streaming=streaming,
            **({"reasoning_effort": "low"} if "gpt-oss-20b" in model.lower() else {}),
        ),
        "openrouter": lambda: ChatOpenAI(
            model=model,
            api_key=settings.OPENROUTER_API_KEY,
            base_url=settings.OPENROUTER_BASE_URL,
            timeout=settings.OPENROUTER_TIMEOUT_SECONDS,
            max_retries=1,
            streaming=streaming,
            extra_body={"provider": {"allow_fallbacks": False}},
        ),
        "gemini": lambda: ChatGoogleGenerativeAI(
            model=model,
            google_api_key=settings.GEMINI_API_KEY,
            timeout=settings.OPENROUTER_TIMEOUT_SECONDS,
            max_retries=1,
        ),
        "cohere": lambda: ChatCohere(
            model=model,
            cohere_api_key=settings.COHERE_API_KEY,
            timeout=settings.OPENROUTER_TIMEOUT_SECONDS,
        ),
        "nvidia": lambda: (
            ChatNVIDIA(
                base_url="https://integrate.api.nvidia.com/v1",
                model=model,
                api_key=settings.NVIDIA_API_KEY,
                temperature=1,
                top_p=0.95,
                max_completion_tokens=16384,
                model_kwargs={"chat_template_kwargs": {"enable_thinking": True}},
            )
            if "super-vl" in model or "ultra" in model
            else ChatNVIDIA(
                base_url="https://integrate.api.nvidia.com/v1",
                model=model,
                api_key=settings.NVIDIA_API_KEY,
                temperature=0.5,
                top_p=0.95,
                max_completion_tokens=4096,
            )
        ),
        "azure": lambda: ChatOpenAI(
            model=model,
            api_key=settings.AZURE_FOUNDRY_API_KEY,
            base_url=settings.AZURE_FOUNDRY_BASE_URL.rstrip("/"),
            timeout=settings.OPENROUTER_TIMEOUT_SECONDS,
            max_retries=1,
            streaming=streaming,
            stream_usage=True,
        ),
    }
    return builders[provider]()
