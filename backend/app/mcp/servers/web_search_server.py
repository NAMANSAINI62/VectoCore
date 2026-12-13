"""Read-only multi-provider Web Search MCP server (`search__web_search`) coordinator."""

from __future__ import annotations

import inspect
import json
import logging
import os
from typing import Any

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from app.mcp.servers.base import (
    DEFAULT_MAX_CHARS as _DEFAULT_MAX_CHARS,
    DEFAULT_MAX_RESULTS as _DEFAULT_MAX_RESULTS,
    EXHAUSTION_TEXT_RE as _EXHAUSTION_TEXT_RE,
    HARD_MAX_CHARS as _HARD_MAX_CHARS,
    HARD_MAX_RESULTS as _HARD_MAX_RESULTS,
    MAX_QUERY_CHARS as _MAX_QUERY_CHARS,
    NEWS_QUERY_RE as _NEWS_QUERY_RE,
    VALID_SEARCH_DEPTHS as _VALID_SEARCH_DEPTHS,
    AllProvidersUnavailableError,
    ProviderExhaustedError,
    SearchProvider,
    env_bool as _env_bool,
    extract_domain as _extract_domain,
    normalize_result_item as _normalize_result_item,
    redact_secrets as _redact_secrets,
)
from app.mcp.servers.search_providers import (
    _EXHAUSTED_UNTIL,
    DuckDuckGoSearchProvider,
    ExaSearchProvider,
    JinaSearchProvider,
    SerperSearchProvider,
    TavilySearchProvider,
    clear_exhausted_providers,
    is_provider_exhausted,
    mark_provider_exhausted,
)

logger = logging.getLogger(__name__)
mcp = MCPServer("search")


def build_configured_providers(*, allowed_providers: str = "") -> list[SearchProvider]:
    """Build ordered list of enabled providers whose API keys are present (DDG needs no key)."""
    order_raw = os.environ.get("SEARCH_PROVIDER_ORDER", "tavily,exa,serper,jina,duckduckgo")
    order = [p.strip().lower() for p in order_raw.split(",") if p.strip()]
    allowed_set = {p.strip().lower() for p in allowed_providers.split(",") if p.strip()} if allowed_providers else None

    providers: list[SearchProvider] = []
    for name in order:
        if allowed_set is not None and name not in allowed_set:
            continue
        if name == "tavily" and os.environ.get("TAVILY_API_KEY", "").strip():
            providers.append(TavilySearchProvider())
        elif name == "exa" and _env_bool("SEARCH_EXA_ENABLED", False) and os.environ.get("EXA_API_KEY", "").strip():
            providers.append(ExaSearchProvider())
        elif name == "serper" and _env_bool("SEARCH_SERPER_ENABLED", False) and os.environ.get("SERPER_API_KEY", "").strip():
            providers.append(SerperSearchProvider())
        elif name == "jina" and _env_bool("SEARCH_JINA_ENABLED", False) and os.environ.get("JINA_API_KEY", "").strip():
            providers.append(JinaSearchProvider())
        elif name == "duckduckgo" and _env_bool("SEARCH_DDG_ENABLED", True):
            providers.append(DuckDuckGoSearchProvider())
    return providers


async def _invoke_provider(
    prov: SearchProvider,
    cleaned_query: str,
    *,
    max_results: int,
    max_chars: int,
    topic: str,
    time_range: str,
    start_date: str,
    end_date: str,
    search_depth: str,
    objective: str,
    prefer_official: bool,
) -> list[dict[str, Any]]:
    search_fn = prov.search
    sig = inspect.signature(search_fn)
    params = sig.parameters
    accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    extra_kwargs: dict[str, Any] = {
        "max_chars": max_chars,
        "topic": topic,
        "time_range": time_range,
        "start_date": start_date,
        "end_date": end_date,
        "search_depth": search_depth,
        "objective": objective,
        "prefer_official": prefer_official,
    }
    call_kwargs = {k: v for k, v in extra_kwargs.items() if accepts_var_kw or k in params}
    raw_results = await search_fn(cleaned_query, max_results=max_results, **call_kwargs)
    return [_normalize_result_item(item, max_chars=max_chars) for item in raw_results[:max_results]]


async def run_web_search(
    query: str,
    provider: SearchProvider | None = None,
    *,
    providers: list[SearchProvider] | None = None,
    max_results: int = _DEFAULT_MAX_RESULTS,
    max_chars: int = _DEFAULT_MAX_CHARS,
    topic: str = "",
    time_range: str = "",
    start_date: str = "",
    end_date: str = "",
    search_depth: str = "basic",
    objective: str = "",
    prefer_official: bool = False,
    allowed_providers: str = "",
) -> dict[str, Any]:
    cleaned = (query or "").strip()
    if not cleaned or len(cleaned) > _MAX_QUERY_CHARS:
        raise ValueError(f"Query must be 1..{_MAX_QUERY_CHARS} characters.")
    capped_results = max(1, min(int(max_results), _HARD_MAX_RESULTS))
    capped_chars = max(200, min(int(max_chars), _HARD_MAX_CHARS))
    depth = search_depth if search_depth in _VALID_SEARCH_DEPTHS else "basic"

    if provider is not None:
        chain: list[SearchProvider] = [provider]
    elif providers is not None:
        chain = list(providers)
    else:
        chain = build_configured_providers(allowed_providers=allowed_providers)

    if not chain:
        raise AllProvidersUnavailableError("All web search providers are unavailable or over budget.")

    attempted: set[str] = set()
    errors: list[str] = []
    for prov in chain:
        prov_name = str(getattr(prov, "name", type(prov).__name__)).lower()
        if prov_name in attempted:
            continue
        if provider is None and is_provider_exhausted(prov_name):
            errors.append(f"{prov_name}:exhausted_cooldown")
            continue
        attempted.add(prov_name)
        try:
            normalized = await _invoke_provider(
                prov,
                cleaned,
                max_results=capped_results,
                max_chars=capped_chars,
                topic=topic,
                time_range=time_range,
                start_date=start_date,
                end_date=end_date,
                search_depth=depth,
                objective=objective,
                prefer_official=prefer_official,
            )
            default_credits = (2 if depth == "advanced" else 1) if prov_name == "tavily" else (0 if prov_name == "duckduckgo" else 1)
            credits_used = int(getattr(prov, "last_credits_used", default_credits))
            logger.info(
                "search_provider_answered provider=%s results=%d credits=%d depth=%s",
                prov_name,
                len(normalized),
                credits_used,
                depth,
            )
            return {
                "query": cleaned,
                "provider": prov_name,
                "search_depth": depth,
                "topic": topic or ("news" if _NEWS_QUERY_RE.search(cleaned) else "general"),
                "credits_used": credits_used,
                "results": normalized,
            }
        except ProviderExhaustedError as exc:
            mark_provider_exhausted(prov_name, retry_after_sec=exc.retry_after_sec, reason=exc.reason)
            errors.append(f"{prov_name}:{exc.reason}")
            continue
        except httpx.TimeoutException:
            mark_provider_exhausted(prov_name, reason="timeout")
            errors.append(f"{prov_name}:timeout")
            continue
        except httpx.HTTPError as exc:
            msg = _redact_secrets(str(exc))[:140]
            mark_provider_exhausted(prov_name, reason=msg)
            errors.append(f"{prov_name}:{msg}")
            continue
        except RuntimeError as exc:
            msg = _redact_secrets(str(exc))[:140]
            if _EXHAUSTION_TEXT_RE.search(msg) or "UNAVAILABLE" in msg.upper():
                mark_provider_exhausted(prov_name, reason=msg)
                errors.append(f"{prov_name}:{msg}")
                continue
            raise

    raise AllProvidersUnavailableError(
        "All search providers unavailable (" + "; ".join(errors[:5]) + ")"
    )


@mcp.tool()
async def web_search(
    query: str,
    max_results: int = _DEFAULT_MAX_RESULTS,
    max_chars: int = _DEFAULT_MAX_CHARS,
    topic: str = "",
    time_range: str = "",
    start_date: str = "",
    end_date: str = "",
    search_depth: str = "basic",
    objective: str = "",
    prefer_official: bool = False,
    allowed_providers: str = "",
) -> str:
    """Search the public web via configured provider fallback chain (read-only, structured results)."""
    try:
        data = await run_web_search(
            query,
            max_results=max_results,
            max_chars=max_chars,
            topic=topic,
            time_range=time_range,
            start_date=start_date,
            end_date=end_date,
            search_depth=search_depth,
            objective=objective,
            prefer_official=prefer_official,
            allowed_providers=allowed_providers,
        )
        return json.dumps(data, ensure_ascii=False)
    except (ValueError, RuntimeError, httpx.HTTPError) as exc:
        raise ToolError(_redact_secrets(str(exc))) from exc


__all__ = [
    "_EXHAUSTED_UNTIL",
    "_extract_domain",
    "_normalize_result_item",
    "_redact_secrets",
    "AllProvidersUnavailableError",
    "DuckDuckGoSearchProvider",
    "ExaSearchProvider",
    "JinaSearchProvider",
    "ProviderExhaustedError",
    "SearchProvider",
    "SerperSearchProvider",
    "TavilySearchProvider",
    "build_configured_providers",
    "clear_exhausted_providers",
    "httpx",
    "is_provider_exhausted",
    "mark_provider_exhausted",
    "mcp",
    "run_web_search",
    "web_search",
]


if __name__ == "__main__":
    mcp.run()
