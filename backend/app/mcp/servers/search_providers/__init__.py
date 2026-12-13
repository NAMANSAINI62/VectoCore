"""Pluggable web search providers and cooldown tracking for the Search MCP server."""

from app.mcp.servers.search_providers.cooldown import (
    _EXHAUSTED_UNTIL,
    clear_exhausted_providers,
    cooldown_seconds,
    is_provider_exhausted,
    mark_provider_exhausted,
)
from app.mcp.servers.search_providers.ddg import DuckDuckGoSearchProvider
from app.mcp.servers.search_providers.exa import ExaSearchProvider
from app.mcp.servers.search_providers.jina import JinaSearchProvider
from app.mcp.servers.search_providers.serper import SerperSearchProvider
from app.mcp.servers.search_providers.tavily import TavilySearchProvider

__all__ = [
    "_EXHAUSTED_UNTIL",
    "DuckDuckGoSearchProvider",
    "ExaSearchProvider",
    "JinaSearchProvider",
    "SerperSearchProvider",
    "TavilySearchProvider",
    "clear_exhausted_providers",
    "cooldown_seconds",
    "is_provider_exhausted",
    "mark_provider_exhausted",
]
