# MCP (Model Context Protocol) Architecture & Integration Guide

VectoCore uses the official Python `mcp` SDK (`MCPServer` stdio servers + `MCPClientManager`) behind the deny-by-default **Tool-Call Firewall** in `backend/app/guardrails/tools.py`.

## Clean Modular Architecture

### 1. MCP Servers (`backend/app/mcp/servers/`)
- **`base.py`** — Shared constants, secret redaction (`redact_secrets`), result normalization, retry/exhaustion error classes (`ProviderExhaustedError`, `AllProvidersUnavailableError`), and the `SearchProvider` protocol.
- **`web_fetch_server.py`** (`category: "fetch"`, tool `fetch__get_page(url)`)
  - Triggered ONLY when the user prompt includes an `http://` or `https://` URL (never falls back to web search unless a JS-SPA fetch returns sparse text `< 700` chars).
  - Strict SSRF & DNS-rebinding protection: resolves hostnames and blocks loopback, private (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`), multicast, unspecified, and IPv6 equivalents (`::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped).
  - Connects to the validated IP with SNI pinning and re-validates on every redirect (max 5), 10s timeout, 2 MB stream cap, strips `<script>/<style>/<svg>/<nav>/<header>/<footer>/<aside>`, preferring `<main>/<article>` + meta description.
- **`web_search_server.py`** (`category: "search"`, tool `search__web_search(query, ...)`)
  - Thin coordinator over pluggable providers in **`search_providers/`**:
    - `tavily.py` (`TavilySearchProvider`)
    - `exa.py` (`ExaSearchProvider`)
    - `serper.py` (`SerperSearchProvider`)
    - `jina.py` (`JinaSearchProvider`)
    - `ddg.py` (`DuckDuckGoSearchProvider` — zero-key HTML fallback)
    - `cooldown.py` — per-provider exhaustion/cooldown tracker (`SEARCH_EXHAUSTED_COOLDOWN_S`)
  - Configurable provider fallback chain via `SEARCH_PROVIDER_ORDER` (default `tavily,exa,serper,jina,duckduckgo`) with per-provider monthly credit budgets and speed-aware TTL caching.

### 2. Chatbot Tool Orchestration (`backend/app/chatbot/tools/` + `nodes/tools.py`)
- **`tools/router.py`** — Deterministic explicit-URL detection + structured-output LLM autonomous routing (`ToolRoutingDecision`) with personal/project query protection.
- **`tools/query_planner.py`** — Zero-LLM-cost multi-angle research query planner (`build_research_queries`) and Round-2 entity follow-up generator (`build_followup_query`).
- **`tools/normalizer.py`** — `<untrusted_tool_output>` JSON unwrapping, SSE `status.update` emission, selective page-fetch heuristics, and bounded research context formatting.
- **`tools/executor.py`** — Parallel multi-round research pipeline (`run_research_pipeline`) + direct URL-fetch executor (`run_tools_stage`) with recency ladder (`pick_best_rung`) and cached search fallback.
- **`nodes/tools.py`** — Slim LangGraph node entrypoint bridging graph state to `app.chatbot.tools`.

## Adding a New MCP Server Safely
1. Keep the server **read-only** and never expose internal application tables, user records, or telemetry without explicit tenant scoping.
2. Place shared helpers in `backend/app/mcp/servers/base.py` and keep each server focused on one domain/category.
3. Add the server entry to `backend/mcp_servers.json` (`MCP_SERVERS_CONFIG_PATH`) with explicit `category`, `allowlisted_tools`, and `allowed_env_vars` (never pass `JWT_SECRET_KEY`, `DATABASE_URL`, or LLM keys).
4. Set `MCP_ENABLED=true` in `backend/.env` and restart the backend; verify `MCP server [<name>]: READY` in startup logs.
