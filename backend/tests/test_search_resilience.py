"""Offline unit tests for multi-provider search fallback, budget tracker, speed TTL cache, and stale-cache guard."""

from __future__ import annotations

import asyncio
from datetime import date
import json
import logging
from pathlib import Path
from types import SimpleNamespace
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.chatbot.freshness import detect_target_period, pick_best_rung
from app.chatbot.nodes.cache import check_cache
from app.chatbot.nodes.tools import tools_stage
from app.config.settings import Settings
from app.guardrails.tools import (
    _SEARCH_CACHE_ARCHIVE,
    _TOOL_TTL_CACHE,
    execute_tool,
    find_newest_cached_search,
)
from app.mcp.registry import MCPToolRegistry
from app.mcp.servers.web_search_server import (
    AllProvidersUnavailableError,
    DuckDuckGoSearchProvider,
    ExaSearchProvider,
    JinaSearchProvider,
    ProviderExhaustedError,
    SerperSearchProvider,
    TavilySearchProvider,
    clear_exhausted_providers,
    is_provider_exhausted,
    run_web_search,
)
from app.services.search_budget import (
    consume_user_daily_research_quota,
    get_allowed_providers_csv,
    get_monthly_credits,
    is_provider_within_budget,
    record_provider_credits,
)


def test_tavily_quota_error_falls_back_to_exa_and_never_retries_exhausted() -> None:
    clear_exhausted_providers()
    tavily_calls = 0
    exa_calls = 0

    class QuotaTavily:
        name = "tavily"

        async def search(self, query: str, max_results: int = 8, **kwargs):
            nonlocal tavily_calls
            tavily_calls += 1
            raise ProviderExhaustedError("tavily", "HTTP 429 quota exceeded")

    class HealthyExa:
        name = "exa"
        last_credits_used = 1

        async def search(self, query: str, max_results: int = 8, **kwargs):
            nonlocal exa_calls
            exa_calls += 1
            return [
                {
                    "title": "Exa Live Story",
                    "url": "https://reuters.com/2026/12/04/story",
                    "published_date": "2026-12-04T10:00:00Z",
                    "score": 0.91,
                    "content": "Verified Exa highlight content.",
                }
            ]

    async def _run() -> None:
        res1 = await run_web_search("latest news", providers=[QuotaTavily(), HealthyExa()])
        assert res1["provider"] == "exa"
        assert len(res1["results"]) == 1
        assert tavily_calls == 1
        assert exa_calls == 1
        assert is_provider_exhausted("tavily") is True

        # Second call skips exhausted Tavily without calling it again
        res2 = await run_web_search("another query", providers=[QuotaTavily(), HealthyExa()])
        assert res2["provider"] == "exa"
        assert tavily_calls == 1
        assert exa_calls == 2

    try:
        asyncio.run(_run())
    finally:
        clear_exhausted_providers()


def test_exa_serper_jina_duckduckgo_request_shapes_and_normalization() -> None:
    captured: list[dict] = []

    class FakeResp:
        def __init__(self, status_code: int = 200, json_data=None, text_data: str = "") -> None:
            self.status_code = status_code
            self._json = json_data
            self.text = text_data
            self.headers: dict[str, str] = {}

        def raise_for_status(self) -> None:
            if self.status_code >= 400:
                raise RuntimeError(f"HTTP {self.status_code}")

        def json(self):
            return self._json

    class FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args) -> None:
            return None

        async def post(self, url: str, headers=None, json=None, data=None):
            captured.append({"method": "POST", "url": url, "headers": headers or {}, "json": json, "data": data})
            if "api.exa.ai" in url:
                return FakeResp(
                    json_data={
                        "results": [
                            {
                                "title": "Official Exa Result",
                                "url": "https://telegram.org/blog/update",
                                "publishedDate": "2026-12-03T00:00:00.000Z",
                                "score": 0.88,
                                "highlights": ["Telegram launched a new feature."],
                            }
                        ]
                    }
                )
            if "google.serper.dev" in url:
                return FakeResp(
                    json_data={
                        "news": [
                            {
                                "title": "Serper News Headline",
                                "link": "https://techcrunch.com/2026/12/04/news",
                                "snippet": "Breaking update reported today.",
                                "date": "2 days ago",
                                "position": 1,
                            }
                        ]
                    }
                )
            if "html.duckduckgo.com" in url:
                html_doc = (
                    '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.python.org%2F3%2F">Python 3 Docs</a>'
                    '<a class="result__snippet">Official Python documentation and release notes.</a>'
                )
                return FakeResp(text_data=html_doc)
            raise AssertionError(f"Unexpected POST url: {url}")

        async def get(self, url: str, params=None, headers=None):
            captured.append({"method": "GET", "url": url, "params": params, "headers": headers or {}})
            return FakeResp(
                json_data={
                    "code": 200,
                    "data": [
                        {
                            "title": "Jina Search Result",
                            "url": "https://jina.ai/news/2026-12-02",
                            "description": "Structured JSON snippet from Jina.",
                            "publishedTime": "2026-12-02T00:00:00Z",
                        }
                    ],
                }
            )

    async def _run() -> None:
        with patch("app.mcp.servers.web_search_server.httpx.AsyncClient", FakeClient):
            # 1. Exa (canonical build-with-exa shape)
            exa = ExaSearchProvider(api_key="exa-test-uuid-0000-0000-0000-000000000000")
            exa_res = await exa.search(
                "telegram December 2026",
                max_results=8,
                objective="Find official announcements first.",
                prefer_official=True,
                start_date="2026-12-01",
                end_date="2026-12-05",
            )
            assert exa_res[0]["domain"] == "telegram.org"
            assert "new feature" in exa_res[0]["content"]
            exa_req = captured[0]["json"]
            assert exa_req["type"] == "auto"
            assert exa_req["contents"] == {"highlights": True}
            assert "category" not in exa_req
            assert exa_req["query"].startswith("Prefer a specific primary or official answer page.")
            assert exa_req["objective"] == "Find official announcements first."
            assert exa_req["startPublishedDate"] == "2026-12-01T00:00:00.000Z"

            # 2. Serper (/news for news topic)
            serper = SerperSearchProvider(api_key="serper-secret-key-12345")
            serper_res = await serper.search("telegram news", max_results=5, topic="news")
            assert captured[1]["url"] == "https://google.serper.dev/news"
            assert serper_res[0]["domain"] == "techcrunch.com"
            assert serper_res[0]["published_date"] == "2 days ago"

            # 3. Jina (GET https://s.jina.ai/?q=... with Accept: application/json)
            jina = JinaSearchProvider(api_key="jina_secret_key_12345")
            jina_res = await jina.search("jina search api", max_results=5)
            assert captured[2]["url"] == "https://s.jina.ai/"
            assert captured[2]["params"] == {"q": "jina search api"}
            assert captured[2]["headers"]["Accept"] == "application/json"
            assert jina_res[0]["domain"] == "jina.ai"

            # 4. DuckDuckGo (no key, unwraps uddg redirect, published_date=None)
            ddg = DuckDuckGoSearchProvider()
            ddg_res = await ddg.search("python docs", max_results=5)
            assert ddg_res[0]["url"] == "https://docs.python.org/3/"
            assert ddg_res[0]["domain"] == "docs.python.org"
            assert ddg_res[0]["published_date"] is None

    asyncio.run(_run())


def test_monthly_budget_warns_at_80_pct_and_skips_over_budget_provider(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    usage_file = tmp_path / "search_usage.json"

    async def _run() -> None:
        with patch("app.services.search_budget._redis_get_int", new=AsyncMock(return_value=None)), patch(
            "app.services.search_budget._redis_incr_by", new=AsyncMock(return_value=None)
        ):
            with caplog.at_level(logging.WARNING):
                await record_provider_credits("tavily", 720, monthly_budget=900, usage_file=usage_file)
                assert any("search_budget_warning" in rec.message for rec in caplog.records)
                assert await is_provider_within_budget("tavily", monthly_budget=900, usage_file=usage_file) is True

                await record_provider_credits("tavily", 180, monthly_budget=900, usage_file=usage_file)
                assert await get_monthly_credits("tavily", usage_file=usage_file) == 900
                assert await is_provider_within_budget("tavily", monthly_budget=900, usage_file=usage_file) is False

                allowed = await get_allowed_providers_csv(
                    "tavily,exa,serper,jina,duckduckgo",
                    monthly_budget=900,
                    usage_file=usage_file,
                )
                assert "tavily" not in allowed.split(",")
                assert "exa" in allowed.split(",")
                assert "duckduckgo" in allowed.split(",")

    asyncio.run(_run())


def test_normalized_ttl_cache_hit_skips_provider_call_and_archives_fallback() -> None:
    _TOOL_TTL_CACHE.clear()
    _SEARCH_CACHE_ARCHIVE.clear()
    reg = MCPToolRegistry()
    reg.register_server_tools(
        "search",
        [
            {
                "name": "web_search",
                "description": "Search",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string"},
                        "search_depth": {"type": "string"},
                        "allowed_providers": {"type": "string"},
                    },
                    "required": ["query"],
                },
            }
        ],
        allowlisted_tools=["web_search"],
    )
    fake_mgr = MagicMock()
    fake_mgr.registry = reg
    fake_mgr.call_tool = AsyncMock(
        return_value=json.dumps({"provider": "tavily", "credits_used": 1, "results": [{"title": "T", "url": "https://a.org", "content": "ok"}]})
    )

    async def _run() -> None:
        with (
            patch("app.mcp.config.get_mcp_settings") as mock_cfg,
            patch("app.mcp.client_manager.get_mcp_client_manager", return_value=fake_mgr),
        ):
            mock_cfg.return_value.MCP_ENABLED = True
            r1 = await execute_tool(
                "search__web_search",
                {"query": "Latest Telegram News!", "search_depth": "basic", "allowed_providers": "tavily,exa"},
                owner_id=uuid.uuid4(),
                ttl_override_sec=1200,
            )
            r2 = await execute_tool(
                "search__web_search",
                {"query": "  latest   telegram news  ", "search_depth": "basic", "allowed_providers": "exa"},
                owner_id=uuid.uuid4(),
                ttl_override_sec=1200,
            )
            assert r1 == r2
            assert fake_mgr.call_tool.await_count == 1
            archived = find_newest_cached_search("latest telegram news")
            assert archived is not None
            assert "https://a.org" in archived[1]

    try:
        asyncio.run(_run())
    finally:
        _TOOL_TTL_CACHE.clear()
        _SEARCH_CACHE_ARCHIVE.clear()


def test_all_providers_fail_emits_error_status_and_injects_no_memory_message(tmp_path: Path) -> None:
    emitted: list[dict] = []
    fake_svc = SimpleNamespace(injection_detector=MagicMock(), secret_scanner_detector=MagicMock())
    test_settings = Settings(RESEARCH_MODE_ENABLED=True, MAX_SEARCHES=3, MAX_ROUNDS=1)

    state = {
        "user_id": uuid.uuid4(),
        "message": "What is the latest news in Telegram?",
        "cache_lookup_query": "What is the latest news in Telegram?",
        "history": [],
        "tool_calls": [{"name": "search__web_search", "args": {"query": "telegram latest news"}}],
    }

    async def _run() -> None:
        _SEARCH_CACHE_ARCHIVE.clear()
        with (
            patch("app.chatbot.nodes.tools.get_guardrails_service", return_value=fake_svc),
            patch("app.chatbot.nodes.tools.get_stream_writer", return_value=emitted.append),
            patch("app.chatbot.nodes.tools.get_settings", return_value=test_settings),
            patch("app.chatbot.nodes.tools.consume_user_daily_research_quota", new=AsyncMock(return_value=(True, 1))),
            patch("app.chatbot.nodes.tools.get_allowed_providers_csv", new=AsyncMock(return_value="tavily,exa")),
            patch("app.chatbot.nodes.tools.execute_tool", new=AsyncMock(side_effect=AllProvidersUnavailableError("all exhausted"))),
            patch("app.chatbot.nodes.prompt.select_prompt_configuration", new=AsyncMock(return_value={"prompt": "fallback"})),
        ):
            out = await tools_stage(state)  # type: ignore[arg-type]

        assert out["used_live_mcp"] is False
        # No Search badge emitted (cache_type must be miss)
        telem = [e["data"] for e in emitted if e.get("event") == "cache.telemetry"]
        assert telem and telem[-1]["cache_type"] == "miss"
        # Visible status error emitted via `message`
        err_statuses = [e["data"]["message"] for e in emitted if e.get("event") == "status.update" and e["data"].get("stage") == "search_error"]
        assert len(err_statuses) == 1
        # Model explicitly told not to answer from memory
        sys_msg = out["history"][-1].content
        assert "LIVE WEB SEARCH UNAVAILABLE" in sys_msg
        assert "Do NOT guess or answer from memory" in sys_msg

    asyncio.run(_run())


def test_daily_user_research_cap_falls_back_to_single_search(tmp_path: Path) -> None:
    usage_file = tmp_path / "daily.json"
    uid = uuid.uuid4()

    async def _run() -> None:
        with patch("app.services.search_budget._redis_incr_by", new=AsyncMock(return_value=None)):
            for i in range(1, 4):
                ok, cnt = await consume_user_daily_research_quota(uid, daily_cap=2, usage_file=usage_file)
                assert cnt == i
                assert ok is (i <= 2)

    asyncio.run(_run())


def test_missing_dates_from_fallback_providers_marked_date_not_shown() -> None:
    today = date(2026, 12, 5)
    target = detect_target_period("latest Python news", today)
    items = [
        {"title": "Python release post", "url": "https://blog.python.org/2026/12/04/release", "domain": "blog.python.org", "published_date": None, "score": 0.8, "content": "URL-dated"},
        {"title": "Undated DuckDuckGo page", "url": "https://docs.python.org/3/", "domain": "docs.python.org", "published_date": None, "score": 0.9, "content": "Undated"},
    ]
    sel = pick_best_rung(items, target, today, speed="fast")
    assert sel.best_rung == 1
    assert sel.selected[0]["display_date"] == "Dec 4, 2026"

    # When ONLY undated items exist, display_date is "date not shown"
    sel_undated = pick_best_rung([items[1]], target, today, speed="fast")
    assert sel_undated.selected[0]["display_date"] == "date not shown"
    assert sel_undated.newest_source_date == "date not shown"


def test_api_keys_never_appear_in_logs_or_errors(caplog: pytest.LogCaptureFixture) -> None:
    clear_exhausted_providers()
    secret_tavily = "tvly-FAKETESTSECRETKEY1234567890"
    secret_exa = "11112222-3333-4444-5555-666677778888"
    secret_jina = "jina_00001111222233334444555566667777FAKEKEYTEST"

    class ErrResp:
        def __init__(self, body: str) -> None:
            self.status_code = 401
            self.text = body
            self.headers: dict[str, str] = {}

    class FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args) -> None:
            return None

        async def post(self, url: str, **kwargs):
            return ErrResp(f"Invalid api key {secret_tavily} / {secret_exa}")

        async def get(self, url: str, **kwargs):
            return ErrResp(f"Unauthorized Bearer {secret_jina}")

    async def _run() -> None:
        with patch("app.mcp.servers.web_search_server.httpx.AsyncClient", FakeClient):
            with caplog.at_level(logging.DEBUG):
                with pytest.raises(AllProvidersUnavailableError) as exc_info:
                    await run_web_search(
                        "test query",
                        providers=[
                            TavilySearchProvider(api_key=secret_tavily),
                            ExaSearchProvider(api_key=secret_exa),
                            JinaSearchProvider(api_key=secret_jina),
                        ],
                    )
                err_str = str(exc_info.value)
                combined_logs = "\n".join(r.getMessage() for r in caplog.records) + "\n" + err_str
                assert secret_tavily not in combined_logs
                assert secret_exa not in combined_logs
                assert secret_jina not in combined_logs

    try:
        asyncio.run(_run())
    finally:
        clear_exhausted_providers()


def test_condition3_time_sensitive_query_bypasses_48h_semantic_cache() -> None:
    emitted: list[dict] = []
    lookup_called = False

    class FakeEngine:
        def __init__(self, db, user_id) -> None:
            pass

        async def lookup(self, **kwargs):
            nonlocal lookup_called
            lookup_called = True
            raise AssertionError("SemanticCacheEngine.lookup must NOT be called for time-sensitive queries!")

    fake_db = MagicMock()
    fake_db.bind = SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))
    state = {
        "db": fake_db,
        "user_id": uuid.uuid4(),
        "conversation_id": uuid.uuid4(),
        "message": "आज भारत का ताज़ा समाचार क्या है?",
        "cache_lookup_query": "आज भारत का ताज़ा समाचार क्या है?",
        "provider": "groq",
        "model": "openai/gpt-oss-20b",
        "history": [],
    }

    async def _run() -> None:
        with (
            patch("app.chatbot.nodes.cache.get_stream_writer", return_value=emitted.append),
            patch("app.chatbot.nodes.cache.decide_live_tool_calls", new=AsyncMock(return_value=[])),
            patch("app.chatbot.nodes.cache.SemanticCacheEngine", FakeEngine),
        ):
            out = await check_cache(state)  # type: ignore[arg-type]
        assert lookup_called is False
        assert out["is_cached"] is False
        assert out["skip_cache"] is True
        assert out["cache_writable"] is False

    asyncio.run(_run())
