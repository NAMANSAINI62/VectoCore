# VectoCore: AI Semantic Cache and Guardrails Gateway

A full-stack gateway that sits between users and LLM providers. It answers repeated and similar questions from a two-tier cache (no LLM call, no cost), and protects every request with layered security guardrails: authentication, rate limiting, prompt-injection and PII checks, output scanning and a tool-call firewall. Everything is visible in a live telemetry dashboard.

[![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-async-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Next.js](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-pgvector-4169E1?logo=postgresql&logoColor=white)](https://github.com/pgvector/pgvector)
[![Redis](https://img.shields.io/badge/Redis-cache%20%2B%20rate%20limit-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![LangGraph](https://img.shields.io/badge/LangGraph-orchestration-1C3C3C)](https://www.langchain.com/langgraph)

## Table of contents

1. [The problem](#1-the-problem)
2. [What VectoCore does](#2-what-vectocore-does)
3. [System architecture](#3-system-architecture)
4. [Request lifecycle, step by step](#4-request-lifecycle-step-by-step)
5. [Guardrails in depth](#5-guardrails-in-depth)
6. [Semantic cache in depth](#6-semantic-cache-in-depth)
7. [MCP & tool-call firewall](#7-mcp--tool-call-firewall)
8. [Rate limiting and abuse protection](#8-rate-limiting-and-abuse-protection)
9. [Observability dashboard](#9-observability-dashboard)
10. [Tech stack](#10-tech-stack)
11. [Data model](#11-data-model)
12. [Project structure](#12-project-structure)
13. [Getting started](#13-getting-started)
14. [Configuration reference](#14-configuration-reference)
15. [API reference](#15-api-reference)
16. [Testing](#16-testing)
17. [Design decisions and trade-offs](#17-design-decisions-and-trade-offs)
18. [Performance notes](#18-performance-notes)
19. [Known limitations and roadmap](#19-known-limitations-and-roadmap)
20. [Troubleshooting](#20-troubleshooting)
21. [Contributing and license](#21-contributing-and-license)

---

## 1. The problem

When people build real products with AI chatbots, they quickly run into everyday friction across cost, safety, and visibility:

| Problem | Why it happens in real products |
|---|---|
| **Paying repeatedly for the same answers (Cost & Latency)** | Users constantly ask the same questions using slightly different wording — or even in different languages like Hinglish and English. Without smart caching, every single question hits the LLM API from scratch, burning tokens and making users wait 2 to 15+ seconds for answers the system has already generated before. |
| **Trust, privacy, and stale answers (Safety & Reliability)** | People naturally paste phone numbers, Aadhaar IDs, emails, or even accidental API secrets into chat boxes, while adversarial users test prompt-injection tricks to pull out hidden instructions. At the same time, standard models rely on static training knowledge and guess outdated numbers when asked about live prices, weather, or today's news. |
| **Flying blind in production (Observability)** | Most AI integrations are black boxes — teams cannot easily tell which questions were served from cache, how many tokens or milliseconds were saved, why a response was blocked, or which provider handled traffic when a model hit its rate limit across custom date windows. |

---

## 2. What VectoCore does

VectoCore is a single gateway that solves all three.

| Capability | How it works |
|---|---|
| **Two-tier semantic cache** | Tier 1 is an exact-match cache in Redis (about 50 ms), plus in-conversation exact caching for repeated follow-ups. Tier 2 is a vector-similarity search in PostgreSQL with `pgvector` (cosine similarity of `0.82` or higher, 48-hour default TTL with hourly expired-entry cleanup). Only a real miss reaches the LLM. |
| **Authentication** | Passwordless **Google OAuth 2.0**, **6-digit Email OTP** (HMAC-hashed, 5-minute TTL, delivered via **Brevo HTTPS API** or **SMTP STARTTLS**), **OTP Password Reset**, and email/password login with `HttpOnly` JWT + rotating refresh-token sessions. |
| **Cross-language cache hits** | A question asked in French or Spanish can hit an English cached answer when the user wants English. An explicit request for another language bypasses the cache on purpose. |
| **Input guardrails** | Unicode normalization, URL masking, an LLM prompt-injection judge, a hosted safety classifier, PII detection (Aadhaar, phone) and secret scanning. Unsafe requests are blocked before the LLM or cache is touched. |
| **Output guardrails** | Canary-token, secret, content-safety and PII scan of the model's reply before it is streamed or cached. |
| **Rate limiting** | Redis sliding windows per user and per IP, a concurrent-stream cap and automatic abuse throttling. |
| **MCP & autonomous tool routing** | Deny-by-default tool firewall supporting live URL page fetch (`fetch__get_page`) and resilient multi-provider web search (`search__web_search` with automatic `Tavily → Exa → Serper → Jina → DuckDuckGo` failover, cooldowns, and credit budgets) across all models. A structured LLM router (`decide_live_tool_calls` with Pydantic `ToolRoutingDecision`) plus a modular 5-rung recency ladder (`app/chatbot/freshness/`) routes live queries cleanly, sparse JS-SPA fetches (`< 700` chars) auto-enrich via web search, and live web answers pass silent background **Fact Verification** (AWS Strands `FactVerifierAgent`, audited in `/logs`) before display. |
| **Multi-provider LLM routing & voice** | Gemini, **Azure OpenAI / AI Foundry (`GPT-4.1 Mini`)**, Groq, NVIDIA NIM, Cohere and OpenRouter (**12 active models** — 4 each across **Deep Research**, **Balanced**, and **Fast**) through LangGraph with **strict same-tier failover isolation** (never crossing between tiers). Voice input uses **Groq Whisper** (`whisper-large-v3-turbo`, `temperature=0`, `verbose_json` silence-hallucination filter) with a compact toolbar waveform pill (`Pause / Resume / Discard`, `Alt+M` shortcut) and Wispr Flow-style auto-correction (`openai/gpt-oss-20b`) featuring an inline word-level diff with **Accept / Reject** controls. Read-aloud speech uses **Microsoft Edge Neural TTS** (`en-US-EmmaMultilingualNeural`, configurable `0.85x–1.25x` playback speed) with automatic browser **Web Speech API** fallback. |
| **Strict Language Intent Routing** | Automatic language detection (`English`, `Hindi`, `Hinglish`, and multilingual scripts) with strict enforcement and `Inter` + `Noto Sans Devanagari` typography. When a user requests an answer in a specific language (e.g. *"Answer should be in Hindi language"*), Redis exact match and pgvector semantic cache only return hits if the cached response is in that exact requested language; otherwise it queries the LLM with strict pure-script prompts. |
| **Short-Term Memory & conversation history** | **Pragmatic Hybrid Short-Term Memory (32K budget)** works across all 6 providers (**12 models**) using a `<= 24`-message / `26K`-token sliding window plus a `6K`-token Redis rolling summary & structured state (`config_history`, `user_preferences`, `24h` TTL) with a strict **Memory Relevance Policy** so prior project facts do not bleed into unrelated standalone questions. Conversations, messages, and per-turn cache telemetry are persisted in PostgreSQL (`chat_conversations`, `chat_messages`, `cache_telemetry`) per owner, with per-chat scroll position memory on the client. |
| **Live Execution Trace & full observability** | Every Playground request and Request Log entry renders a shared state-reactive **`ExecutionTraceCard`** (dynamic 4–6+ steps with distinct `Done`, `Miss`, `Skipped`, and `Blocked` states, live **Inline Word Diff** on semantic hits, active subsystem highlights, and step-by-step **`Replay trace`**). Global **Date Range Filter**, redesigned non-repetitive Recharts visualizations with standardized `ms` / `sec` latency units (`>= 1000 ms` auto-converted to `sec`), RTK Query (`cacheApi`, `chatbotApi`) with throttled auto-sync, Next.js proxy cold-start auto-retry (`502/503/504`), and optional **LangSmith** tracing. |
| **Privacy-safe audit trail** | Security events store only keyed HMAC hashes and lengths. Raw user text is never written to the audit table. |

---

## 3. System architecture

```mermaid
flowchart TD
    U["Browser (Next.js 15 :4317)"] --> P["Next.js /api/* Proxy (Cold-Start Retry)"]
    P --> A["FastAPI Gateway (:9417)"]
    A --> AUTH["1. Auth (JWT Cookie / Google OAuth / Email OTP)"]
    AUTH --> RL["2. Redis Rate Limiter & Stream Cap"]
    RL --> IG["3. Input Guardrails (NeMo, Safety, Presidio, Secrets)"]
    IG -->|"blocked"| BLK["SSE Blocked Reply + Hash-Only Audit"]
    IG -->|"safe"| MEM["4. Short-Term Memory (32K Window + Redis Summary + Rewrite)"]
    MEM --> ROUTE["5. Language, Follow-up & Autonomous Tool Router"]
    ROUTE -->|"live URL / search"| MCP["MCP Tools (fetch__get_page / Tavily web_search)"]
    ROUTE -->|"cacheable"| L1["6. Redis Exact Cache (~50ms)"]
    L1 -->|"miss"| L2["7. pgvector HNSW Semantic Cache (2048-dim)"]
    L1 -->|"hit"| SSE["SSE Response + Telemetry"]
    L2 -->|"hit"| SSE
    L2 -->|"miss"| CTX["8. Prompt + Multi-Turn Context + Canary"]
    MCP --> CTX
    CTX --> LLM["9. LangGraph Multi-Provider LLM + Failover"]
    LLM --> OG["10. Output Guardrails + Refusal/Cache Gate"]
    OG --> SSE
```

**How to read it:**

- **Steps 1–3 (Entry & Input Safety):** Every request is authenticated (JWT cookie / Google OAuth / Email OTP), rate-limited in Redis, normalized, and checked by input guardrails. Blocked inputs exit early via SSE (`blocked: true`), are never saved to `chat_messages` or the cache, and write a `blocked` row to `cache_telemetry` plus a hash-only row to `guardrail_events`.
- **Steps 4–5 (Memory, Fast-Path Exact Pre-Check & Autonomous Routing):** `prepare_memory` loads the `32K` Short-Term Memory window + Redis rolling summary/structured state and contextually rewrites ambiguous follow-ups when needed. For cache-eligible non-URL, non-time-sensitive queries, `check_cache` runs an L1 Redis exact pre-check (`lookup_exact`) **before** invoking the tool-router LLM (`< 50 ms`). Otherwise `decide_live_tool_calls` (structured Pydantic LLM router) routes live web/URL requests to **MCP tools** (`fetch__get_page` / multi-provider `web_search`) cleanly separated from the cache.
- **Steps 6–7 (Two-Tier Cache):** Cacheable queries check the Redis exact cache first (`~50 ms`), then the `pgvector` HNSW semantic cache (`2048`-dim). Hits return immediately with `0 ms` LLM time.
- **Steps 8–10 (Prompt Selection, Generation, Silent Fact Verification & Output Safety):** Misses and tool-augmented requests assemble the multi-turn prompt + runtime canary (`select_prompt_configuration`), apply dedicated Website Research or Web Research prompts when MCP tools ran, stream through LangGraph multi-provider routing with **strict same-tier failover**, run silent background **Fact Verification** (`verify_facts` on live web turns, audited in `/logs`), and pass output guardrails + the refusal/anti-pollution cache gate before caching and persisting to PostgreSQL (with background Redis summary updates).

---

## 4. Request lifecycle, step by step

Every request to `POST /api/v1/chat/completions` goes through these steps in order.

| # | Step | What happens | Possible exit |
|---|---|---|---|
| **1** | **Authentication** | The JWT access token (HS256) is read from an `HttpOnly` cookie. Refresh tokens rotate and are tracked by family in `user_sessions`. | `401 Unauthorized` |
| **2** | **Rate limiter** | Redis checks the abuse throttle, the per-IP window, the per-user window and the concurrent-stream cap. | `429` with `Retry-After` |
| **3** | **Clean the input** | Unicode NFKC normalization, removal of zero-width and control characters, 25,000-character cap (`GUARDRAILS_MAX_INPUT_CHARS`). URLs are masked with `<URL>` before injection checks so legitimate links do not trigger false alarms. | none |
| **4** | **Input guardrails** | Injection judge, content safety, PII and secret detectors run. A decision engine combines their results. | Blocked reply (`blocked: true`) |
| **5** | **Short-Term Memory, L1 exact fast-path & tool routing** | `prepare_memory` loads the `32K` sliding window + Redis rolling summary/structured state and rewrites context-dependent follow-ups. `check_cache` runs an L1 Redis exact pre-check (`lookup_exact`) before the LLM router for cacheable non-URL, non-time-sensitive queries; otherwise `decide_live_tool_calls` detects live URL/web-search requests. | Exact hit or bypass to step 8 |
| **6** | **Redis exact cache** | Normalized query lookup, local in-process cache first, then Redis. About 30 to 50 ms. | Exact hit |
| **7** | **pgvector semantic cache** | The query is embedded and searched by cosine similarity. A hit must also pass intent, depth, entity and policy-version checks. | Semantic hit |
| **8** | **Prompt, MCP tools & LangGraph LLM** | `select_prompt_configuration` builds the multi-turn prompt (sliding window + Redis summary) with the runtime canary marker. `tools_stage` runs allowlisted MCP tools (`fetch__get_page` with sparse SPA auto-enrichment, resilient multi-provider `search__web_search` + 5-rung freshness ladder) and applies the dedicated Website Research or Web Research prompt from `prompts.py`, then `generate_response` streams through LangGraph with strict same-tier failover. | none |
| **9** | **Silent fact verification & output guardrails** | Live web answers are silently checked against retrieved sources by the AWS Strands `FactVerifierAgent` (`verify_facts`, audited in `/logs`), and the final reply is scanned for the canary token, secrets, unsafe content and PII before streaming or caching. | Reply corrected or replaced (`enforce` mode) |
| **10** | **Save, stream & refresh memory** | Cacheable safe answers are stored in Redis and `pgvector` (reply-specific memory turns skip cache writes), the reply streams over SSE, telemetry is written, and the Redis rolling summary refreshes in the background when the turn threshold is crossed. | none |

> **Concurrent cache-write locking:** A short-lived Redis distributed lock (`acquire_cache_lock`, 10 s TTL with an in-memory fallback) coordinates concurrent writes for the same cache key in `store_cache_entry()`.

---

## 5. Guardrails in depth

### 5.1 Detectors

| Detector | Purpose | Mechanism |
|---|---|---|
| `InjectionJailbreakDetector` | Catches instruction overrides, system-prompt extraction and role-play jailbreaks | NeMo Guardrails `self check input` LLM judge on Groq, behind a circuit breaker (no attack-phrase regexes). URLs are replaced with `<URL>` before classification, and normal questions about a user's own project or settings are explicitly allowed. |
| `ContentSafetyDetector` | Violence, illegal activity, self-harm and similar categories | Hosted NVIDIA safety model called directly through `ChatNVIDIA` (no attack regexes). Self-harm gets a supportive message with crisis helplines instead of a cold block. |
| `PrivacyDetector` | Blocks Aadhaar and phone numbers; redacts PAN and credit cards | Uses fast regex checks first for Indian phone and Aadhaar numbers (so they still work even if spaCy is unavailable), then Presidio with custom regex + checksum recognizers (Verhoeff for Aadhaar, Luhn for cards). On input, Aadhaar and phone numbers are **blocked**, PAN and credit cards are **redacted**, emails are not redacted, and names/locations (`PERSON`, `LOCATION`, `NRP`) are never checked or redacted. |
| `SecretScannerDetector` | Catches API keys, private keys, app secrets and the runtime canary | Checks HMAC fingerprints of the app's own `.env` secrets and runtime canary, plus regex checks for provider API key prefixes (`nvapi-`, `gsk_`, `sk-`, `AIza`, `AKIA`, etc.) and PEM private keys. `detect-secrets` heuristic scanning runs on the **input layer only** so coding tutorials in LLM replies are not falsely blocked. Plaintext secrets are never stored. |
| `DecisionEngine` | Combines all results into one outcome | Severity order: `ALLOW < REDACT < REQUIRE_REVIEW < FALLBACK < BLOCK`. A Presidio PII `BLOCK` (Aadhaar/phone) is never downgraded. |

### 5.2 Modes

Every layer runs in one of three modes, set in `backend/.env`.

| Mode | Detects | Writes audit event | Blocks the request |
|---|---|---|---|
| `off` | No | No | No |
| `shadow` | Yes | Yes | No (log only) |
| `enforce` | Yes | Yes | Yes |

- **Why shadow mode exists:** it lets you run a new detector on real traffic, count false positives and tune it before it can block a real user.
- **Code defaults vs sample config:** All layers default to `shadow` in `GuardrailsSettings`, while `backend/.env.example` configures `input`, `pii`, `output`, `cache`, and `tool` to `enforce`.

### 5.3 Fail-closed design

- If a detector times out, returns an error or an empty answer, the result is never treated as "safe". It becomes a `FALLBACK`.
- Every detector runs a startup self-test (one harmful probe must be flagged, one benign probe must pass). A failing detector is marked `UNAVAILABLE` and logged loudly at startup.
- If one input detector is down, the other keeps running. If both are down, requests are refused in `enforce` mode.
- Local **Presidio PII** and **SecretScanner** detections run first (~20 ms) and their specific categories take precedence over remote input degradation (`guardrails_degraded`), ensuring secret/PII blocks always log their exact reason category.
- Detector calls run under timeouts and circuit breakers (`pybreaker`).
- Only the rate limiter fails open (configurable via `RATE_LIMIT_FAIL_OPEN`), so a Redis outage does not take chat down.

### 5.4 What happens to a blocked request

A blocked request:

- Returns a normal SSE sequence (`response.start`, one `content.delta` with a safe message, `response.complete` with `"blocked": true` and a `reason_category`).
- Is not saved as a chat message and does not create a conversation.
- Never reaches the cache, so it cannot poison it.
- Writes a `blocked` row to `cache_telemetry` (0 tokens) and a row to `guardrail_events`.

### 5.5 Zero raw text in the audit trail

The `guardrail_events` table stores the layer, decision, detector, latency, policy version, mode, a keyed HMAC-SHA256 hash of the user and of the message, and the message length. It has **no column for raw text**. Failure to write an event is logged and never breaks a chat request.

---

## 6. Semantic cache in depth

```mermaid
flowchart TD
    Q["Incoming query"] --> N["Normalize: case, spaces, punctuation"]
    N --> F{"Follow-up or other-language request?"}
    F -->|"yes"| BYP["Bypass cache, call LLM"]
    F -->|"no"| L1{"Redis exact match?"}
    L1 -->|"hit"| H1["EXACT HIT, about 50 ms, 0 ms LLM"]
    L1 -->|"miss"| E["Embed query, 2048 dimensions"]
    E --> S["pgvector cosine search"]
    S --> V{"Similarity 0.82 or higher<br/>and intent, depth, entities,<br/>config and policy match?"}
    V -->|"yes"| H2["SEMANTIC HIT, 0 ms LLM, tokens saved"]
    V -->|"no"| M["MISS: call LLM, then cache the answer"]
```

| Concept | Behavior |
|---|---|
| **Tier 1 exact cache** | In-process `TTLCache` first, then Redis (0.25 s timeout, circuit breaker with retries). |
| **Tier 2 semantic cache** | Embeddings (`Vector(2048)`) in PostgreSQL. Default threshold `0.82`, borderline recall floor `0.58`, default TTL `48` hours (hourly background cleanup deletes expired `cache_entries` while keeping `cache_telemetry` and chat history intact). Threshold and TTL are configurable per user in `/cache`. |
| **Compatibility checks** | A similar-looking entry is rejected if its intent, depth scope, critical entities (numbers, names), config hash or policy version differ. Rejected candidates are shown in the trace drawer. |
| **English by default** | Questions in other languages get English answers unless the user explicitly asks otherwise. This is what makes cross-language hits possible. |
| **Explicit override** | `"Answer in German"` bypasses the cache and calls the LLM, because the cached English answer would be wrong. |
| **Follow-ups & memory gating** | Context-dependent follow-ups are rewritten into standalone queries when possible; reply-specific or memory-dependent turns (`"elaborate"`, `"my current TTL"`) set `cache_writable=False` and bypass the global cache (logged as `miss`) so personal conversation context never pollutes shared cache entries. |
| **Policy version** | Cache entries carry the guardrails policy version. Entries written under older rules are never served. |
| **Cache write-gating** | Only answers that passed input and output checks are stored. |

> **Important:** embedding models produce different vector spaces. `nvidia/nemotron-3.5-embed-1b` and `nvidia/nemotron-3-embed-1b` share a dimension but are not interchangeable. If you change the model, clear `cache_entries` and the Redis keys.

---

## 7. MCP & tool-call firewall

Defined in [`backend/app/guardrails/tools.py`](backend/app/guardrails/tools.py), [`backend/app/chatbot/tools/`](backend/app/chatbot/tools/), [`backend/app/chatbot/freshness/`](backend/app/chatbot/freshness/), [`backend/app/chatbot/prompts.py`](backend/app/chatbot/prompts.py), and [`backend/app/mcp/`](backend/app/mcp/client_manager.py) (see [`docs/MCP.md`](docs/MCP.md)). All configured models access strictly separated read-only MCP servers under the rule: **the model proposes, the backend decides.**

- **Autonomous structured routing:** `decide_live_tool_calls()` uses Pydantic `ToolRoutingDecision` (`llm.with_structured_output`) with conversation context, preventing false-positive web searches on personal/config follow-ups while accurately routing live facts and URLs.
- **Modular 5-rung freshness & multi-provider search:** `backend/app/mcp/servers/search_providers/` orchestrates `Tavily → Exa → Serper → Jina → DuckDuckGo` with automatic cooldowns, credit budgets, and speed-based TTL caching, while `backend/app/chatbot/freshness/` deduplicates URLs, ranks official sources, and enforces the 5-rung recency ladder without mixing stale tiers.
- **Dual research prompts & silent verification:** Normal chat uses `SYSTEM_PROMPT`. Live URL fetches switch to `WEBSITE_RESEARCH_AGENT_PROMPT` and live web searches switch to `WEB_RESEARCH_AGENT_PROMPT` (all centralized in `backend/app/chatbot/prompts.py`), followed by silent background verification via `backend/app/agents/strands/fact_verifier.py` before display.

| Tool | Type | Protection |
|---|---|---|
| `fetch__get_page(url)` | MCP (`stdio`) | Only `http` and `https`, DNS + private/loopback/link-local/IPv6 SSRF blocklist on every redirect (max 5), 10 s timeout, clean 2 MB stream cap, main-content HTML extraction (`<main>/<article>` + meta description, `html.unescape`, up to `4,000` chars/page), UTF-8 JSON, injection & secret scanned, `300` s TTL cache. Sparse JS-SPA pages (`< 700` extracted chars) automatically trigger supplemental `search__web_search` enrichment. |
| `search__web_search(query)` | MCP (`stdio`) | Resilient multi-provider web search (`Tavily → Exa → Serper → Jina → DuckDuckGo`) with minimal child env, per-provider exhaustion cooldowns, up to `10` results/search (`2,000` chars/result, `18,000`-char combined research context budget), UTF-8 JSON, injection & secret scanned, and speed-tiered TTL caching (`20 min / 6 h / 24 h`). |

**Global rules:** deny by default, strict Pydantic schemas rejecting unknown fields (`extra="forbid"`), bounded tool budgets per request, untrusted outputs wrapped in `<untrusted_tool_output>` (including TTL cache hits), and live MCP queries log with **`FETCH`** telemetry status (never served from or written to semantic cache).

---

## 8. Rate limiting and abuse protection

Implemented in [`backend/app/guardrails/rate_limiter.py`](backend/app/guardrails/rate_limiter.py) on top of Redis.

| Control | Default | Setting |
|---|---|---|
| **Requests per minute per user** | `10` | `RATE_LIMIT_USER_RPM` |
| **Requests per minute per IP** | `60` | `RATE_LIMIT_IP_RPM` |
| **Concurrent streams per user** | `2` | `RATE_LIMIT_USER_CONCURRENT_STREAMS` |
| **Auth endpoints** (`/login`, `/register`, `/otp/*`, `/password-otp/*`) | `5` req / min per IP | `RedisRateLimiter.check_endpoint_limit` |
| **Edge Neural TTS** (`/chat/tts`) | `60` req / min per user | `RedisRateLimiter.check_endpoint_limit` |
| **Groq Whisper STT & Voice Polish** (`/chat/transcribe`, `/chat/voice-polish`) | `15–30` req / min per user | `RedisRateLimiter.check_endpoint_limit` |
| **Abuse throttle** | Repeated limit hits trigger a temporary block | automatic |
| **Redis outage behavior** | Fail open with a logged warning | `RATE_LIMIT_FAIL_OPEN` |

The concurrent-stream slot is always released in a `finally` block, so a crashed stream cannot lock a user out. Limits return `429` with a `Retry-After` header.

> The limits are low on purpose: the free Groq tier shares one quota between the guardrail judge and the chat model.

---

## 9. Observability dashboard

| Page | Purpose |
|---|---|
| `/` | Overview with animated KPI cards & mini sparklines (`DashboardKpiGrid`), interactive 4-stage **`PipelineFlowDiagram`**, smooth gradient **`CacheTrendChart`**, 360° **`CacheDistributionChart`**, stage race-track **`LatencyComparisonChart`**, cumulative **`TokenSavingsChart`**, workspace shortcuts, and the **global Date Range Filter**. |
| `/playground` | Chat with frosted-glass **Model Selector** (**12 active models** — 4 each across `Deep Research`, `Balanced`, and `Fast` including Azure OpenAI `GPT-4.1 Mini`, with interactive hover states), resizable collapsible sidebar with embedded bottom dock, right-side hover-preview **`MessageTimelineScrubber`**, centered **`Scroll to bottom`** control, per-chat **scroll position memory** (zero forced auto-scroll), clean **`ExecutionTraceCard`** (auto-expanded on freshly sent turns, collapsed by default on history/reload, full-header collapse, live Semantic Inline Word Diff, and **`Replay trace`**; fact verification runs silently in the background), compact toolbar **Groq Whisper voice pill** + **Accept / Reject** auto-correction diff, and **Edge Neural TTS** with browser fallback. |
| `/logs` | Live telemetry table (up to **5,000** records via `activity_limit=5000`, incrementally rendered in 50-row batches) with **IST (`Asia/Kolkata`) `Date` and `IST Time`** columns beside `Req ID`, fixed desktop layout (zero horizontal/diagonal scroll), exact **Matching Logs / Cache Hits / LLM Calls** summary strip, **CSV / JSON export**, status filters (`All`, `Exact Hit`, `Semantic Hit`, `Miss`, `Fetch`, `Blocked`, `Error`), deferred search, **`RequestVolumeChart`**, 360° **`LatencyDistributionChart`** (`ms` / `sec` buckets), and **`TelemetryTraceModal`** with **`ExecutionTraceCard`**, **`VerificationAuditPanel`**, **`Replay trace`**, and Semantic Query Diff. |
| `/cache` | Paginated cache entries with `250 ms` debounced search, normalized language filters, **Cache Reuse & Language Breakdown strip**, `Newest / Most Reused / Most Saved` sorting, opt-in **`Delete Entries`** bulk-selection mode (checkboxes hidden until toggled), Inspect modal, and threshold / TTL controls. |
| `/analytics` | 4 segmented tabs (*Overview & Trends*, *Models & Tokens*, *Recent Activity*, *All Charts*) with `PipelineFlowDiagram`, 360° Hit Rate ring + spline wave (`CacheHitRateChart`), smooth `CacheTrendChart`, stage `LatencyComparisonChart`, layered `P50 / P95 / P99` `LatencyPercentileChart`, cumulative `TokenSavingsChart`, full-width `TokenConsumptionChart` split-capsules, and filterable Recent Activity opening `TelemetryTraceModal`. |
| `/models` | Unified **360° Combined Model Tokens & Request Breakdown** circle hover-synced with all **12 active configured model** cards (`reqs`, mini hit-rate ring, exact unrounded `In / Out / Saved` tokens, `ms` / `sec` Avg Latency badge, provider/search filters, sort pills, and **`Try ↗`** Playground preset). |
| `/settings` | Workspace & Account Settings: profile name & read-only email, security (change password, email OTP password reset, sign out of all sessions), semantic cache controls (similarity threshold `0.70–0.99`, default TTL `1–48 hours`, clear my cache), themed Headless UI **`Listbox`** Startup Model picker, **Voice Dictation Language** (`Auto / English / Hindi / Hinglish`), **Auto-Polish Voice Transcript** toggle, **Read-Aloud TTS Speed** (`0.85x–1.25x`), and 5 light themes. |

All workspace pages share a single **15-second** `GlobalAutoSync` loop (pausing on tab blur and on `/login` / `/register`), standardize latency formatting app-wide (`< 1000 ms` in `ms`, `>= 1000 ms` in `sec`), support 5 distinct 60-30-10 light themes (**Botanical Ink** default, **Sage Paper**, **Mocha Cream**, **Lavender Cloud**, and **Glacier Sky**) with theme-synchronized chart palettes, and use a mobile-first responsive layout (horizontally scrollable bottom navigation dock with sliding active pill, `2×2` KPI grids, and an auto-collapsing chat sidebar on `< 768px`).

---

## 10. Tech stack

| Layer | Technologies |
|---|---|
| **Frontend** | Next.js 15 (Turbopack, cold-start proxy retry, `next/font/google` `Inter` + `Noto Sans Devanagari`), React 19, TypeScript, Headless UI, Redux Toolkit (RTK Query `cacheApi` & `chatbotApi` + throttled `GlobalAutoSync`), `@microsoft/fetch-event-source`, Tailwind CSS, Recharts, `react-markdown`, Lucide icons |
| **Backend** | Python 3.12, FastAPI (with `BackgroundTasks`), Uvicorn, Pydantic v2, async SQLAlchemy (`asyncpg`), Alembic |
| **Auth & Email** | JWT (HS256 `HttpOnly` cookies + rotating refresh-token sessions), Google OAuth 2.0 (stateless HMAC-signed `state` + `tokeninfo`), **Brevo HTTPS API** + **SMTP STARTTLS** fallback for 6-digit HMAC-hashed Email OTP & OTP Password Reset |
| **Cache & Data** | Redis (exact cache, Short-Term Memory rolling summary & structured state, rate limits, distributed locks), PostgreSQL with `pgvector` HNSW (semantic cache, telemetry, chat history, `auth_otps`), `tiktoken` token counting |
| **AI, Audio, MCP & Tracing** | LangChain, LangGraph, **LangSmith** (optional tracing), Gemini, Groq (`whisper-large-v3-turbo` STT), Edge TTS (`edge-tts` neural multilingual TTS), NVIDIA NIM, Cohere, OpenRouter, NVIDIA embeddings (2048-dim), Model Context Protocol (`mcp` Python SDK over `stdio`), Tavily Search API, `httpx` |
| **Guardrails** | NeMo Guardrails (`self check input`), Microsoft Presidio, spaCy `en_core_web_sm`, `detect-secrets`, `pybreaker`, `lingua` for language detection |

---

## 11. Data model

<p align="center">
  <img src="docs/images/data-model.jpg" alt="VectoCore data model" width="680" />
</p>

`cache_status` is one of `exact_hit`, `semantic_hit`, `miss`, `fetch`, `error`, `blocked`. Cache entries and conversations are always scoped by `owner_id`, so users never see each other's data.

---

## 12. Project structure

**Repository scale:** `41,500+` core LOC across backend app, backend tests (`19` test modules), and frontend source (`72` files), excluding `package-lock.json` and docs/assets.

The main folders at a glance:

```text
VectoCore/
├── README.md
├── docs/           # architecture diagram and screenshots
├── backend/        # FastAPI app, guardrails, cache engine, migrations, tests
└── frontend/       # Next.js 15 dashboard and chat UI
```

<details>
<summary><strong>Click to expand the complete project structure</strong></summary>

```text
VectoCore/
├── README.md
├── docs/
│   ├── MCP.md
│   ├── architecture/
│   │   ├── README.md
│   │   └── authentication.md
│   └── images/
│       ├── data-model.jpg
│       └── system-architecture.png
├── backend/
│   ├── .env                                  # secrets and config (never committed)
│   ├── .env.example                          # placeholder config
│   ├── Dockerfile
│   ├── mcp_servers.json                      # MCP stdio server definitions (fetch, search)
│   ├── run.py                                # Uvicorn entry point (http://127.0.0.1:9417)
│   ├── requirements.txt                      # pinned dependencies
│   ├── pytest.ini
│   ├── alembic.ini
│   ├── alembic/
│   │   ├── env.py
│   │   └── versions/                         # 16 migrations: create_auth_tables, create_chat_tables,
│   │                                         # create_chatbot_and_cache, drop_legacy_rag_storage,
│   │                                         # add_response_variants, widen_language_columns,
│   │                                         # add_match_insights, add_pgvector_hnsw_index,
│   │                                         # set_nemotron_embedding_dim, drop_retired_columns,
│   │                                         # drop_obsolete_columns, add_guardrail_events,
│   │                                         # add_cache_policy_version, add_memory_summary,
│   │                                         # add_oauth_and_otp, sync_fetch_status_schema
│   ├── tests/
│   │   ├── test_cache_api.py
│   │   ├── test_chatbot_contracts.py
│   │   ├── test_language_and_redis.py
│   │   ├── test_redis_exact.py
│   │   ├── test_match_insights.py
│   │   ├── test_mcp_and_web_tools.py        # MCP fetch/search, SSRF, tool firewall
│   │   ├── test_research_phase1.py          # freshness ladder, parallel search loop
│   │   ├── test_research_phase2.py          # citations, post-processing, grounding
│   │   ├── test_search_resilience.py        # multi-provider search fallback & budgets
│   │   ├── test_strands_fact_verifier.py    # AWS Strands FactVerifierAgent & exact fast-path
│   │   ├── test_short_term_memory_v2.py     # STM sliding window, Redis summary, rewrite, cache gate
│   │   ├── test_guardrails_core.py
│   │   ├── test_guardrails_detectors.py
│   │   ├── test_guardrails_input.py
│   │   ├── test_guardrails_output.py
│   │   ├── test_guardrails_rate_limiting.py
│   │   ├── test_guardrails_tools.py
│   │   ├── test_chatbot_cache.py            # live NVIDIA embeddings
│   │   └── test_semantic_cache_engine.py    # live NVIDIA embeddings
│   └── app/
│       ├── main.py                           # FastAPI app, lifespan, hourly expired-cache cleanup, CORS
│       ├── agents/
│       │   └── strands/                      # AWS Strands FactVerifierAgent (evidence, model_factory, schemas, telemetry)
│       ├── api/v1/
│       │   ├── router.py                     # aggregates the endpoint routers
│       │   └── endpoints/
│       │       ├── auth.py                   # register, login, Google OAuth, Email OTP, OTP password reset
│       │       ├── users.py                  # profile
│       │       ├── chatbot.py                # /chat/completions (SSE) + sub-router aggregation
│       │       ├── conversations.py          # /providers, /models, /conversations CRUD (with telemetry)
│       │       ├── voice.py                  # /chat/transcribe, /chat/voice-polish, /chat/tts
│       │       ├── cache.py                  # /cache/entries, /cache/stats, /cache/settings, /cache/telemetry/{id}/inspect
│       │       └── health.py                 # health and readiness
│       ├── cache/
│       │   └── redis_client.py               # Redis client, circuit breaker, locks
│       ├── chatbot/
│       │   ├── graph.py                      # LangGraph graph assembly (modularized)
│       │   ├── prompts.py                    # centralized system, tier, STM, tool & research prompts
│       │   ├── citations.py                  # inline citation anchor rewriting (spaCy stopwords)
│       │   ├── postprocess.py                # deterministic grounding & response post-processing
│       │   ├── state.py                      # graph state
│       │   ├── freshness/                    # dates, ranking (spaCy stopwords), 5-rung recency ladder
│       │   ├── tools/                        # router, query_planner, normalizer, executor, fetch_runner, search_runner
│       │   └── nodes/                        # validate, memory, cache, prompt, tools, generate, verify, persist
│       ├── config/
│       │   └── settings.py                   # Pydantic settings (DB, Redis, providers, limits)
│       ├── core/                             # security helpers and exceptions
│       ├── database/                         # async engine and session
│       ├── dependencies/
│       │   └── auth.py                       # get_current_user
│       ├── guardrails/
│       │   ├── config/settings.py            # per-layer modes, timeouts, model IDs
│       │   ├── schemas.py                    # Decision, LayerResult, ScoreBand, events
│       │   ├── decision_engine.py            # combines detector results into one outcome
│       │   ├── injection_jailbreak.py        # NeMo self-check judge, URL masking
│       │   ├── content_safety.py             # hosted safety classifier, self-harm handling
│       │   ├── privacy.py                    # Aadhaar, phone, PAN, email, card detection
│       │   ├── secret_scanner.py             # API keys, tokens, canary token
│       │   ├── rate_limiter.py               # Redis sliding windows, concurrency, abuse throttle
│       │   ├── tools.py                      # tool-call firewall and per-tool TTL cache
│       │   ├── service.py                    # GuardrailsService: the single entry point
│       │   ├── lifecycle.py                  # startup self-tests, health state, circuit breakers
│       │   └── events.py                     # structured logs and hash-only audit events
│       ├── llm/
│       │   ├── registry.py                   # public facade for providers, models & failover
│       │   ├── catalog.py                    # provider & model catalog definitions
│       │   ├── quota_router.py               # tier & quota-aware selection
│       │   ├── failover.py                   # automatic cross-provider failover
│       │   └── factory.py                    # LangChain chat model instantiation
│       ├── mcp/
│       │   ├── client_manager.py             # persistent stdio MCP sessions (fetch, search)
│       │   ├── config.py, registry.py
│       │   └── servers/                      # base, web_fetch_server, web_search_server, search_providers/ (tavily, exa, serper, jina, ddg, cooldown)
│       ├── models/                           # SQLAlchemy models
│       │   ├── user.py, auth_otp.py, user_session.py
│       │   ├── chat.py                       # conversations and messages
│       │   └── cache.py                      # cache entries, telemetry, settings
│       ├── repositories/                     # user_repository, session_repository
│       ├── schemas/                          # Pydantic schemas (auth, cache, chatbot, user)
│       └── services/
│           ├── auth_service.py, email_service.py, user_service.py
│           ├── cache_engine.py               # two-tier cache, Redis write lock
│           ├── cache_stats_service.py        # cache telemetry aggregation, percentiles & match insights
│           ├── embedding_service.py          # embedding model client
│           ├── intent_service.py             # semantic-hit compatibility checks
│           ├── language_service.py           # language policy and overrides
│           ├── memory_service.py             # Short-Term Memory facade
│           ├── memory/                       # schemas, window, redis_store, rewriter, summarizer
│           ├── token_service.py
│           └── health_service.py
└── frontend/
    ├── Dockerfile, .env.example
    ├── package.json                          # Next.js 15, React 19, Tailwind, Recharts
    ├── next.config.js, tailwind.config.js, tsconfig.json
    └── src/
        ├── app/
        │   ├── login/page.tsx, register/page.tsx
        │   ├── api/[...path]/route.ts        # proxy to the backend (with cold-start auto-retry)
        │   └── (workspace)/
        │       ├── page.tsx                  # / (overview dashboard and KPI cards)
        │       ├── playground/page.tsx       # chat
        │       ├── logs/page.tsx             # live request log and TelemetryTraceModal
        │       ├── cache/page.tsx            # cache entries and settings
        │       ├── analytics/page.tsx        # charts
        │       ├── models/page.tsx           # providers and models
        │       └── settings/page.tsx         # profile, security, cache controls, model, themes
        ├── components/
        │   ├── WorkspaceShell.tsx, ThemeProvider.tsx, PageSkeleton.tsx
        │   ├── analytics/                    # ChartHeader, ChartLegend, ChartTooltip, DateRangeFilter
        │   ├── cache/                        # CacheAnalyticsStrip, CacheEntriesTable, CacheModals
        │   ├── execution/                    # ExecutionTraceCard, TraceStepList, TracePreviewBox, InlineWordDiff, useTraceReplay, traceTypes, VerificationAuditPanel
        │   ├── logs/                         # TelemetryTraceModal (audit, diff, verification & step-by-step Replay trace)
        │   ├── dashboard/                    # DashboardKpiGrid, OverviewHero, PipelineFlowDiagram, QuickNavCards
        │   ├── charts/                       # 9 memoized animated Recharts + ChartContainer + chartTheme (ms/sec formatters)
        │   └── ui/                           # Button, FloatingLabelInput, PasswordStrengthMeter, PinCodeInput
        ├── features/
        │   ├── auth/                         # login, register, provider, service, AuthFormParts
        │   └── chatbot/
        │       ├── Chatbot.tsx               # chat orchestrator, per-chat scroll memory, timeline scrubber
        │       ├── AIChatInput.tsx           # composer, model selector, toolbar voice pill & Accept/Reject diff
        │       ├── ChatHistorySidebar.tsx    # resizable conversation drawer
        │       ├── MessageTimelineScrubber.tsx
        │       ├── ModelSelector.tsx         # two-pane tier selector (Deep Research, Balanced, Fast)
        │       ├── chatStream.ts             # SSE parsing
        │       ├── executionTrace.ts         # dynamic 4–6+ step live & persisted pipeline builder
        │       ├── components/               # MessageBubble.tsx, EmptyChatState.tsx
        │       └── hooks/                    # useChatStreamHandler, useResizableSidebar, useTextToSpeech, useVoiceDictation
        ├── lib/                              # apiClient.ts, dateTime.ts (IST), languages.ts, preferences.ts, utils.ts
        └── store/                            # Redux store, dateRangeSlice, cacheApi, chatbotApi
```

</details>

---

## 13. Getting started

### Prerequisites

- **Python 3.12 or newer**
- **Node.js 20 or newer** and `npm`
- **PostgreSQL** with the `pgvector` extension enabled
- **Redis**
- **API keys:** at least one chat provider (Gemini or Groq), and NVIDIA for embeddings and the safety model

### Step 1: Clone

```bash
git clone https://github.com/NAMANSAINI62/VectoCore.git
cd VectoCore
```

### Step 2: Database

Create a PostgreSQL database and enable `pgvector`:

```sql
CREATE DATABASE semantic_cache_db;
\c semantic_cache_db
CREATE EXTENSION IF NOT EXISTS vector;
```

Make sure Redis is running on `localhost:6379`.

### Step 3: Backend

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate
# Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
```

Create `backend/.env` (see [Configuration reference](#14-configuration-reference); never commit this file), then:

```bash
alembic upgrade head
python run.py
```

The API runs at `http://127.0.0.1:9417`. Watch the startup log: you should see one line per detector:

```text
Guardrails detector [self_check_input]: READY
Guardrails detector [content_safety_input]: READY
Guardrails detector [content_safety_output]: READY
Guardrails detector [presidio_pii]: READY
Guardrails detector [secret_scanner]: READY
```

If a detector says `UNAVAILABLE`, check its API key and see [Troubleshooting](#20-troubleshooting).

### Step 4: Frontend

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:4317`, register an account, log in and go to `/playground`.

### Fixed ports

| Service | URL |
|---|---|
| Backend | `http://127.0.0.1:9417` |
| Frontend | `http://localhost:4317` |

---

## 14. Configuration reference

All secrets live in `backend/.env` (see [`backend/.env.example`](backend/.env.example)). Values below are non-secret configuration defaults; use `APP_ENV=production` and `COOKIE_SECURE=true` for HTTPS production deployments (set `APP_ENV=development` and `COOKIE_SECURE=false` when testing locally over `http://localhost`).

```env
# App and security
APP_ENV=production
SECRET_KEY=change-this-secret-key-in-production-min-32-chars
PORT=9417
PYTHONDONTWRITEBYTECODE=1

# Data stores (postgres:// and ?sslmode=require auto-convert for asyncpg)
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/semantic_cache_db
REDIS_URL=redis://127.0.0.1:6379/0
REDIS_SOCKET_TIMEOUT=2.0
REDIS_CONNECT_TIMEOUT=2.0

# LLM and embedding providers (add keys for providers you enable)
GROQ_API_KEY=
GROQ_DEFAULT_MODEL=openai/gpt-oss-20b
GROQ_AVAILABLE_MODELS=openai/gpt-oss-20b,openai/gpt-oss-120b
GROQ_STT_MODEL=whisper-large-v3-turbo

GEMINI_API_KEY=
GEMINI_AVAILABLE_MODELS=gemini-3-flash-preview,gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.1-flash-lite-preview,gemini-flash-lite-latest

COHERE_API_KEY=
COHERE_AVAILABLE_MODELS=command-a-03-2025

NVIDIA_API_KEY=
NVIDIA_AVAILABLE_MODELS=nvidia/nemotron-3.5-super-vl-120b-a12b,nvidia/nemotron-3.5-bolt-e4b
NVIDIA_EMBED_API_KEY=
EMBEDDING_MODEL_NAME=nvidia/nemotron-3.5-embed-1b

# Azure AI Foundry / Azure OpenAI (OpenAI v1 compatible endpoint)
AZURE_FOUNDRY_API_KEY=
AZURE_FOUNDRY_BASE_URL=https://your-foundry-resource.services.ai.azure.com/openai/v1
AZURE_FOUNDRY_AVAILABLE_MODELS=gpt-4.1-mini

OPENROUTER_API_KEY=
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
CHAT_AVAILABLE_MODELS=baidu/ernie-5.5-flash-preview:free
OPENROUTER_TIMEOUT_SECONDS=180

CHAT_DEFAULT_PROVIDER=groq

# JWT & Session Security (set COOKIE_SECURE=false only for local http://localhost)
JWT_SECRET_KEY=your-super-secret-jwt-key-minimum-32-characters-long
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=10080
REFRESH_TOKEN_EXPIRE_DAYS=7
COOKIE_SECURE=true
COOKIE_SAMESITE=lax

# Domain & CORS
FRONTEND_URL=http://localhost:4317
CORS_ORIGINS=http://localhost:4317,http://127.0.0.1:4317

# Google OAuth 2.0
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://localhost:4317/api/v1/auth/google/callback

# Brevo HTTPS API / SMTP (Passwordless Email OTP & Password Reset)
BREVO_API_KEY=
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=
SMTP_PASSWORD=
SMTP_FROM_EMAIL=
SMTP_USE_TLS=true
EMAIL_OTP_EXPIRE_MINUTES=5
EMAIL_OTP_MAX_ATTEMPTS=5

# AI Guardrails & Rate Limiting
GUARDRAILS_ENABLED=true
GUARDRAILS_POLICY_VERSION=v1.0
GUARDRAILS_HASH_KEY=change-this-guardrails-hmac-key-min-16-chars
GUARDRAILS_INPUT_MODE=enforce          # off | shadow | enforce
GUARDRAILS_PII_MODE=enforce
GUARDRAILS_OUTPUT_MODE=enforce
GUARDRAILS_CACHE_MODE=enforce
GUARDRAILS_TOOL_MODE=enforce
GUARDRAILS_SELF_CHECK_MODEL_ID=openai/gpt-oss-20b
GUARDRAILS_CONTENT_SAFETY_MODEL_ID=nvidia/llama-3.1-nemotron-safety-guard-8b-v3
GUARDRAILS_SPACY_MODEL_NAME=en_core_web_sm
GUARDRAILS_SELF_CHECK_TIMEOUT_SEC=4.0
GUARDRAILS_CONTENT_SAFETY_TIMEOUT_SEC=10.0
GUARDRAILS_MAX_INPUT_CHARS=25000
RATE_LIMIT_USER_RPM=10
RATE_LIMIT_USER_CONCURRENT_STREAMS=2
RATE_LIMIT_IP_RPM=60

# MCP Web Tools & Multi-Provider Search Resilience
MCP_ENABLED=true
MCP_SERVERS_CONFIG_PATH=mcp_servers.json
TAVILY_API_KEY=
SEARCH_PROVIDER_ORDER=tavily,exa,serper,jina,duckduckgo
SEARCH_EXA_ENABLED=false
SEARCH_SERPER_ENABLED=false
SEARCH_JINA_ENABLED=false
SEARCH_DDG_ENABLED=true
EXA_API_KEY=
SERPER_API_KEY=
JINA_API_KEY=

# Short-Term Memory (Option B: Pragmatic Hybrid — 32K ceiling across all providers)
STM_ENABLED=true
STM_SUPPORTED_PROVIDERS=gemini,nvidia,groq,cohere,openrouter,azure
STM_HELPER_MODELS=gemini::gemini-3.5-flash-lite,gemini::gemini-3.1-flash-lite,gemini::gemini-3.1-flash-lite-preview,nvidia::nvidia/nemotron-3.5-bolt-e4b
STM_WINDOW_MESSAGES=24
STM_WINDOW_MAX_TOKENS=26000
STM_MAX_TOKENS_PER_LATEST_TURN=6000
STM_MAX_TOKENS_PER_OLDER_ASSISTANT_MSG=2500
STM_MAX_TOKENS_PER_USER_MSG=1200
STM_SUMMARY_TRIGGER_MESSAGES=26
STM_SUMMARY_UPDATE_STEP=4
STM_SUMMARY_MAX_TOKENS=6000
STM_REWRITE_MAX_INPUT_TOKENS=5000
STM_REWRITE_MAX_OUTPUT_TOKENS=200
STM_REWRITE_TIMEOUT_SEC=4.0
STM_REDIS_TTL_SECONDS=86400

# LangSmith Observability & Tracing (optional)
LANGSMITH_TRACING=false
LANGSMITH_API_KEY=
LANGSMITH_PROJECT=vectocore-prod
LANGSMITH_ENDPOINT=https://api.smith.langchain.com
```

| Variable | Purpose |
|---|---|
| `GUARDRAILS_*_MODE` | Per-layer mode: `off`, `shadow` or `enforce` |
| `GUARDRAILS_POLICY_VERSION` | Version tag stored with cache entries and audit events |
| `GUARDRAILS_SELF_CHECK_MODEL_ID` | Model used as the injection judge (Groq) |
| `GUARDRAILS_CONTENT_SAFETY_MODEL_ID` | Hosted safety model (NVIDIA) |
| `RATE_LIMIT_USER_CONCURRENT_STREAMS` | Max parallel streams per user |
| `RATE_LIMIT_FAIL_OPEN` | Whether a Redis outage disables rate limiting (`true`) or blocks (`false`) |
| `STM_ENABLED` / `STM_SUPPORTED_PROVIDERS` | Enables 32K Pragmatic Hybrid Short-Term Memory across configured chat providers |
| `STM_HELPER_MODELS` | Background helper chain for query rewriting and Redis rolling summaries (Gemini Flash-Lite + NVIDIA Bolt) |
| `LANGSMITH_TRACING` | Optional LangSmith trace export for LangGraph runs (`false` locally to save free-tier quota) |

> Hosted model IDs are retired by providers from time to time, so they are configuration values and not hardcoded.

---

## 15. API reference

Base path: `/api/v1`. Interactive docs are at `http://127.0.0.1:9417/docs`.

| Area | Endpoint | Purpose |
|---|---|---|
| **Auth** | `POST /auth/register`, `/login`, `/refresh`, `/logout`, `/logout-all`, `/change-password`, `/otp/request`, `/otp/verify`, `/password-otp/request`, `/password-otp/reset`; `GET /auth/google/login`, `/google/callback`, `/methods`, `/me` | Account, Google OAuth, Email OTP sign-in & password reset, and single/all-session management |
| **Users** | `PATCH /users/me` | Update authenticated user profile |
| **Chat** | `POST /chat/completions`, `POST /chat/transcribe`, `POST /chat/voice-polish`, `POST /chat/tts` | Streaming SSE chat, Groq Whisper speech-to-text, Hinglish voice polish, and Microsoft Edge Neural TTS (`en-US-EmmaMultilingualNeural`, client falls back to browser Web Speech API) |
| **Conversations** | `GET/POST /conversations`, `GET/PATCH/DELETE /conversations/{id}` | History with ownership enforcement; `GET /conversations/{id}` enriches each assistant turn with its persisted `cache_telemetry` |
| **Models** | `GET /providers`, `GET /models` | Configured providers and models |
| **Cache** | `GET /cache/entries`, `DELETE /cache/entries`, `DELETE /cache/entries/{id}` | Browse, clear all user entries, or remove a single cache entry |
| **Cache** | `GET /cache/stats?activity_limit=5000` | Totals, breakdowns and up to `5,000` recent telemetry rows |
| **Cache** | `GET /cache/telemetry/{id}/inspect` | Per-request trace with semantic match & rejected candidate snapshots |
| **Cache** | `GET/PATCH /cache/settings` | Similarity threshold (`0.70–0.99`) and default TTL (`1–48` hours) |
| **Health** | `GET /health` | API and database health |

### SSE events from `/chat/completions`

| Event | Meaning |
|---|---|
| `response.start` | Stream opened (`conversation_id` is `null` for a blocked new chat) |
| `status.update` | Live stage progress (`memory`, `cache_lookup`, `tools`, `model_switch`, `generating`) |
| `cache.telemetry` | Cache status, similarity score, `detected_language`, `matched_query` / `current_query` (for live Word Diff), and Short-Term Memory counts (`memory_used`, `memory_window_messages`, `memory_tokens`) |
| `content.delta` | The reply text |
| `usage` | Token usage |
| `response.complete` | Finished. For blocked requests it carries `"blocked": true` and a `reason_category` |

---

## 16. Testing

```bash
cd backend
pytest --ignore=tests/test_chatbot_cache.py --ignore=tests/test_semantic_cache_engine.py
```

The two ignored files call the live NVIDIA embedding API, so they can fail when that service is overloaded. The offline test suite covers cache API, Short-Term Memory (`test_short_term_memory_v2.py`), language/Redis, match insights, MCP/web tools, rate limiter, and tool firewall; when `backend/.env` enables `GUARDRAILS_PII_MODE=enforce` (and Aadhaar blocking), legacy shadow/redaction assertions fail as expected.

**Frontend:**

```bash
cd frontend
npm run typecheck
npm run lint
```

**What the tests cover:**

- Guardrail config validation (a bad config fails at startup)
- Decision engine outcomes per mode
- Circuit breaker transitions
- Detectors failing closed on `404`, timeout and empty output
- PII checksums, and that names and locations are never redacted
- Blocked messages never stored in the database or cache
- Shadow mode logging without blocking
- Output scanning: planted secrets, canary hits, blocked output never cached
- Cache isolation between users and policy-version filtering
- Rate limiter windows, concurrency cap and Redis-down behavior
- Tool firewall & autonomous routing: unknown tool denied, extra arguments rejected, call cap enforced, sparse SPA fetch enrichment
- Short-Term Memory: 32K sliding window, Redis rolling summary & structured state (`config_history`, `user_preferences`), contextual rewriting, and reply-specific cache write-gating

---

## 17. Design decisions and trade-offs

| Decision | Why |
|---|---|
| **Check input before saving anything** | An earlier version saved the user message before running any check, so blocked attacks stayed in history and were replayed into later prompts. Now the check runs first. |
| **Shadow mode before enforce** | Measures false positives on real traffic before any user can be blocked. |
| **Fail closed for detectors, fail open for rate limiting** | A broken detector must never silently allow traffic. A Redis hiccup should not take the whole chat down. |
| **Startup self-tests** | A spike found that a misconfigured detector can silently allow everything. Self-tests make a broken detector loud. |
| **Redact or block locally first** | Fast local checks catch Aadhaar and phone numbers before any text is sent to a third-party API. |
| **NeMo used for one rail only** | NeMo Guardrails' hosted jailbreak classifier caught 0 of 15 test attacks in a small spike, and it failed open when misconfigured. The working jailbreak detection is the `self check input` rail with an LLM judge. Content safety calls the hosted model directly because NeMo's check API discards the category information. |
| **Names and locations are never redacted** | `en_core_web_sm` flagged ordinary Hindi and Hinglish words as `PERSON` in 7 of 15 benign test prompts. Only structured identifiers drive blocking. |
| **Audit events store hashes only** | Privacy by design: the audit trail cannot leak user text. |
| **Cache write-gating and policy version** | Unsafe or old-policy answers can never be served from the cache. |
| **Models are configuration** | Hosted model IDs get retired. A dead ID should be a config change, not a code change. |
| **Edge Neural TTS Primary with Web Speech Fallback** | Read-aloud TTS uses Microsoft Edge Neural TTS (`en-US-EmmaMultilingualNeural` at `-4%` rate, up to `5,000` characters per call, `60` req/min limit) for natural punctuation pauses across English, Hindi, and Hinglish without paid TTS API quotas. If Edge TTS is unavailable (`503`), the frontend automatically falls back to browser `window.speechSynthesis` in `~220`-character chunks to avoid Chrome cutoff limits. |
| **Strict Language Intent Cache Isolation** | Explicit directives such as *"Answer should be in Hindi language"* are parsed by `language_service.py` to set `effective_response_language='Hindi'`. Both Redis and pgvector keys are strictly scoped by language, preventing English or Hinglish cached answers from falsely serving as hits for a Hindi prompt. |
| **Pragmatic Hybrid Short-Term Memory (32K, zero DB migrations)** | Combines a `24`-message / `26K`-token sliding window with a `6K`-token Redis rolling summary & structured state (`24h` TTL) across all 11 models, while offloading rewrite/summarization to a lightweight Gemini Flash-Lite + NVIDIA Bolt helper chain so chat latency stays low and no schema migration is required. |
| **Autonomous Structured Tool Routing & Centralized Prompts** | Replaced brittle keyword regexes with a Pydantic `ToolRoutingDecision` router (`decide_live_tool_calls`) so personal/config follow-ups never trigger accidental web searches. All system, tier, STM, tool-routing, and Website/Web Research prompts are centralized in `backend/app/chatbot/prompts.py`. |

---

## 18. Performance notes

Measured on a developer laptop (Windows, 7.7 GB RAM, single Uvicorn process). Treat these as indicative, not as a benchmark.

| Item | Result |
|---|---|
| **Exact cache hit** | about 30 to 50 ms, 0 ms LLM |
| **Guardrail process memory** | about 200 MB extra (NeMo, Presidio, spaCy small model) |
| **Parallel input detectors (judge and safety model)** | about 0.5 s median on normal prompts, with a tail of about 2.5 s |
| **Output safety check** | about 1 s median per uncached reply |
| **Local PII and secret checks** | tens of milliseconds |
| **Dashboard UI & chart rendering** | `React.memo` on all 10 charts, `useTransition` tab switching, `useDeferredValue` search, `50`-row incremental `/logs` batches, `250 ms` debounced `/cache` search, and GPU-composited route/chart animations |

The guardrail latency comes from hosted model calls. Cache hits skip the LLM and the output safety call, which is where most of the saving comes from. Detector accuracy figures from early spikes used very small test sets and are not published here.

---

## 19. Known limitations and roadmap

### Known limitations

- Hinglish and Hindi accuracy of the detectors is weaker than English. The test sets for these languages are small.
- Phone numbers and Aadhaar are **blocked** (not redacted). Email addresses are logged but not redacted.
- Output guardrails default to `shadow` in code (`GuardrailsSettings`) unless set to `enforce` in `.env`.
- Free-tier provider quotas (for example Groq) limit throughput. The guardrail judge and the chat model may share one quota.
- Short-Term Memory provides in-conversation multi-turn context (`32K` token budget, `24h` Redis rolling summary TTL), while cross-conversation long-term user profile memory is planned on the roadmap.
- Embedding model changes require clearing the cache (different vector spaces).
- Standalone Evals (`DeepEval`/`pytest` dataset) and RAG-as-a-tool are not implemented in the app yet.
- Docker Compose files exist but are not yet verified for the current stack.

### Roadmap

- Long-term user memory (facts across conversations) with a write gate, read-as-data rules, and a page where users can view and delete memories
- Cache of judge verdicts (keyed by a hash of the redacted text and policy version) to save quota
- Offline `DeepEval` / `pytest` golden-dataset evaluation harness (cache precision/recall, guardrail false-positive rate, MCP grounding)
- RAG-as-a-tool document upload & vector retrieval
- Verified Docker Compose setup and CI (tests on every push)

---

## 20. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| **A detector shows `UNAVAILABLE` at startup** | The provider key is missing or wrong, the provider is rate-limited, or the model ID was retired. Read the reason in the startup log. Do not switch a layer to `enforce` until all detectors are `READY`. |
| **`/logs` shows `MISS` for a jailbreak prompt** | The input layer is in `shadow` mode, or the detectors were unavailable. Check `GUARDRAILS_INPUT_MODE` and the startup log. |
| **`503 Service is overloaded` from embeddings** | The hosted embedding model is busy. Retry later. Do not switch embedding models without clearing the cache. |
| **Port already in use** | An old server is still running. Stop it, or use the fixed ports `9417` and `4317`. |
| **Every message gets the fallback reply** | Detectors are unavailable in `enforce` mode. Fix the detectors, or set the layer to `shadow` temporarily. |
| **`429` too early** | The sample config uses 5 requests per minute. Raise `RATE_LIMIT_USER_RPM` and `RATE_LIMIT_IP_RPM`. |
| **Changes to `.env` are not applied** | Restart the backend. |

---

## 21. Contributing and license

Issues and pull requests are welcome. Before opening a pull request:

1. Run the backend tests and `npm run typecheck`.
2. Never commit `.env`, keys or credentials.
3. Keep guardrail changes in `shadow` mode until their false-positive rate is measured.

**License:** add a `LICENSE` file (for example MIT) before publishing.

Built as a learning and portfolio project on AI gateway design: semantic caching, defense-in-depth guardrails and observability.
