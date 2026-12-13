"""Per-model rolling RPM/TPM/RPD quota policies and cooldown router."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import threading
import time

from cachetools import TTLCache

from app.llm.catalog import MAX_SAFE_RPM


@dataclass(frozen=True)
class ModelQuotaPolicy:
    rpm_limit: int
    rpd_limit: int
    tpm_limit: int = 0
    rpm_soft_ratio: float = 0.85
    rpd_soft_ratio: float = 0.96
    tpm_soft_ratio: float = 0.80

    @property
    def rpm_soft_cap(self) -> int:
        return min(MAX_SAFE_RPM, max(1, int(self.rpm_limit * self.rpm_soft_ratio)))

    @property
    def rpd_soft_cap(self) -> int:
        if self.rpd_limit <= 1:
            return 1
        return max(1, min(self.rpd_limit - 1, int(self.rpd_limit * self.rpd_soft_ratio)))

    @property
    def tpm_soft_cap(self) -> int:
        if self.tpm_limit <= 0:
            return 0
        return max(1, int(self.tpm_limit * self.tpm_soft_ratio))


_MODEL_QUOTA_POLICIES: dict[str, ModelQuotaPolicy] = {
    "gemini-3-flash-preview": ModelQuotaPolicy(rpm_limit=5, rpd_limit=20, tpm_limit=250_000),
    "gemini-3.5-flash-lite": ModelQuotaPolicy(rpm_limit=15, rpd_limit=500, tpm_limit=250_000),
    "gemini-flash-lite-latest": ModelQuotaPolicy(rpm_limit=10, rpd_limit=20, tpm_limit=250_000),
    "gemini-3.1-flash-lite": ModelQuotaPolicy(rpm_limit=15, rpd_limit=500, tpm_limit=250_000),
    "gemini-3.1-flash-lite-preview": ModelQuotaPolicy(rpm_limit=15, rpd_limit=500, tpm_limit=250_000),
    "openai/gpt-oss-20b": ModelQuotaPolicy(rpm_limit=30, rpd_limit=1000, tpm_limit=8_000),
    "openai/gpt-oss-120b": ModelQuotaPolicy(rpm_limit=30, rpd_limit=1000, tpm_limit=8_000),
    "command-a-03-2025": ModelQuotaPolicy(rpm_limit=5, rpd_limit=1000),
    "baidu/ernie-5.5-flash-preview:free": ModelQuotaPolicy(rpm_limit=20, rpd_limit=50),
    "gpt-4.1-mini": ModelQuotaPolicy(rpm_limit=60, rpd_limit=2000, tpm_limit=200_000),
    "o4-mini": ModelQuotaPolicy(rpm_limit=30, rpd_limit=1000, tpm_limit=100_000),
    "DeepSeek-V3.2-Speciale": ModelQuotaPolicy(rpm_limit=30, rpd_limit=1000, tpm_limit=150_000),
}


class ModelQuotaRouter:
    """Tracks per-model rolling RPM/TPM/RPD budgets and cooldowns for proactive & reactive failover."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._minute_hits: dict[str, deque[float]] = {}
        self._daily_hits: dict[str, deque[float]] = {}
        self._minute_tokens: dict[str, deque[tuple[float, int]]] = {}
        self._rpm_cooldown: TTLCache[str, str] = TTLCache(maxsize=128, ttl=65)
        self._rpd_cooldown: TTLCache[str, str] = TTLCache(maxsize=128, ttl=21600)

    @staticmethod
    def _key(provider: str, model: str) -> str:
        return f"{provider.strip().lower()}:{model.strip()}"

    def _prune(self, key: str, now: float) -> tuple[int, int, int]:
        m_q = self._minute_hits.setdefault(key, deque())
        while m_q and (now - m_q[0]) >= 60.0:
            m_q.popleft()
        d_q = self._daily_hits.setdefault(key, deque())
        while d_q and (now - d_q[0]) >= 86400.0:
            d_q.popleft()
        t_q = self._minute_tokens.setdefault(key, deque())
        while t_q and (now - t_q[0][0]) >= 60.0:
            t_q.popleft()
        return len(m_q), len(d_q), sum(tok for _, tok in t_q)

    def check_availability(
        self,
        provider: str,
        model: str,
        now: float | None = None,
        *,
        estimated_tokens: int = 0,
    ) -> tuple[bool, str | None]:
        """Return (is_healthy, skip_reason) before making an upstream call."""
        ts = time.monotonic() if now is None else now
        key = self._key(provider, model)
        with self._lock:
            if key in self._rpd_cooldown:
                return False, self._rpd_cooldown[key]
            if key in self._rpm_cooldown:
                return False, self._rpm_cooldown[key]
            policy = _MODEL_QUOTA_POLICIES.get(model)
            if policy is not None:
                m_count, d_count, m_tokens = self._prune(key, ts)
                if d_count >= policy.rpd_soft_cap:
                    return False, f"proactive RPD guard ({d_count}/{policy.rpd_limit} daily)"
                if m_count >= policy.rpm_soft_cap:
                    return False, f"proactive RPM guard ({m_count}/{policy.rpm_limit}/min, cap {policy.rpm_soft_cap})"
                if policy.tpm_soft_cap > 0 and (m_tokens + max(0, estimated_tokens)) >= policy.tpm_soft_cap:
                    return False, (
                        f"proactive TPM guard ({m_tokens + max(0, estimated_tokens)}/{policy.tpm_limit}/min, "
                        f"cap {policy.tpm_soft_cap})"
                    )
        return True, None

    def record_request(self, provider: str, model: str, now: float | None = None) -> None:
        ts = time.monotonic() if now is None else now
        key = self._key(provider, model)
        with self._lock:
            self._prune(key, ts)
            self._minute_hits[key].append(ts)
            self._daily_hits[key].append(ts)

    def record_tokens(self, provider: str, model: str, total_tokens: int, now: float | None = None) -> None:
        """Record actual input+output tokens consumed against the model's rolling 60s TPM window."""
        if total_tokens <= 0:
            return
        ts = time.monotonic() if now is None else now
        key = self._key(provider, model)
        with self._lock:
            self._prune(key, ts)
            self._minute_tokens[key].append((ts, int(total_tokens)))

    def mark_rate_limited(self, provider: str, model: str, *, is_daily: bool = False, reason: str = "rate limit") -> None:
        key = self._key(provider, model)
        with self._lock:
            if is_daily:
                self._rpd_cooldown[key] = reason
            else:
                self._rpm_cooldown[key] = reason

    def reset(self) -> None:
        with self._lock:
            self._minute_hits.clear()
            self._daily_hits.clear()
            self._minute_tokens.clear()
            self._rpm_cooldown.clear()
            self._rpd_cooldown.clear()


_QUOTA_ROUTER = ModelQuotaRouter()


def get_quota_router() -> ModelQuotaRouter:
    return _QUOTA_ROUTER
