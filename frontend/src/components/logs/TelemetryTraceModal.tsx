'use client';

import React, { useMemo } from 'react';
import { Dialog, DialogPanel } from '@headlessui/react';
import { SemanticMatchCandidateItem, TelemetryItem } from '@/store/cacheApi';
import { X } from 'lucide-react';
import { getLanguageLabel } from '@/lib/languages';
import { formatIstDateTime } from '@/lib/dateTime';
import { formatLatencyMs } from '@/components/charts/chartTheme';
import {
  ExecutionTraceCard,
  useTraceReplay,
  type TracePreview,
  type TraceStep,
  type TraceTone,
} from '@/components/execution/ExecutionTraceCard';
import {
  getVerificationBadge,
  getVerificationDetail,
} from '@/components/execution/VerificationAuditPanel';

export function getBadgeLabel(status: string): string {
  const labels: Record<string, string> = {
    exact_hit: 'EXACT HIT',
    semantic_hit: 'SEMANTIC HIT',
    blocked: 'BLOCKED',
    error: 'ERROR',
    fetch: 'FETCH',
  };
  return labels[status] ?? 'MISS';
}

export function getBadgeStyle(status: string): React.CSSProperties {
  if (status === 'exact_hit' || status === 'semantic_hit') {
    return { backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' };
  }
  if (status === 'blocked') {
    return { backgroundColor: 'rgba(245, 158, 11, 0.14)', color: '#d97706' };
  }
  if (status === 'error') {
    return { backgroundColor: 'rgba(239, 68, 68, 0.14)', color: '#dc2626' };
  }
  if (status === 'fetch') {
    return { backgroundColor: 'rgba(14, 165, 233, 0.14)', color: '#0284c7' };
  }
  return { backgroundColor: 'var(--miss-bg)', color: 'var(--miss-text)' };
}

function CodeBox({ children, maxH = 'max-h-40' }: { children: React.ReactNode; maxH?: string }) {
  return (
    <div
      className={`custom-scrollbar p-3 rounded-lg border border-[var(--border)] text-xs leading-relaxed ${maxH} overflow-y-auto whitespace-pre-wrap`}
      style={{ backgroundColor: 'var(--code-bg)', color: 'var(--code-text)' }}
    >
      {children}
    </div>
  );
}

function RejectedCandidatesList({ candidates }: { candidates: SemanticMatchCandidateItem[] }) {
  if (candidates.length === 0) return null;
  return (
    <details className="rounded-xl border border-[var(--border)] bg-[var(--background)]/70 p-3">
      <summary className="cursor-pointer text-[11px] font-semibold text-[var(--muted-foreground)] hover:text-[var(--foreground)] select-none">
        Rejected Semantic Candidates ({candidates.length})
      </summary>
      <div className="mt-2.5 space-y-2">
        {candidates.map((rej, idx) => (
          <div
            key={`${rej.cache_entry_id || idx}-rej-${idx}`}
            className="p-2.5 rounded-lg border border-[var(--border)] bg-[var(--card)] space-y-1"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                style={{ backgroundColor: 'var(--miss-bg)', color: 'var(--miss-text)' }}
              >
                {rej.intent_status || 'Incompatible'}
              </span>
              <span className="text-[11px] font-mono text-[var(--muted-foreground)]">
                Similarity: {rej.similarity_score.toFixed(4)} ({(rej.similarity_score * 100).toFixed(1)}%)
              </span>
            </div>
            <p className="text-xs text-[var(--foreground)] whitespace-pre-wrap">{rej.previous_query}</p>
            {rej.reason && <p className="text-[11px] text-[var(--muted-foreground)]">{rej.reason}</p>}
          </div>
        ))}
      </div>
    </details>
  );
}

function buildAuditTrace(activeLog: TelemetryItem): {
  steps: TraceStep[];
  tone: TraceTone;
  statusLabel: string;
  preview: TracePreview;
  tokensLabel: string;
} {
  const status = activeLog.cache_status;
  const insights = activeLog.semantic_match_insights ?? null;
  const matched = insights?.matched_queries?.[0];
  const simScore = matched?.similarity_score ?? activeLog.similarity_score ?? null;
  const matchedQueryText =
    matched?.previous_query || insights?.selected_previous_query || activeLog.matched_query || null;
  const currentQuery = insights?.current_query || activeLog.query_preview;

  const cacheLatency = formatLatencyMs(activeLog.cache_lookup_latency_ms ?? 0);
  const llmLatencyMs =
    activeLog.llm_latency_ms ??
    Math.max(0, (activeLog.total_latency_ms ?? 0) - (activeLog.cache_lookup_latency_ms ?? 0));
  const llmLatency = formatLatencyMs(llmLatencyMs);

  const steps: TraceStep[] = [];

  if (status === 'exact_hit') {
    steps.push(
      { id: 'guardrails', label: 'Guardrails & safety policy', subsystem: 'guardrails', tone: 'violet', status: 'done', badge: 'Safe' },
      { id: 'redis', label: 'Exact cache lookup', subsystem: 'redis', tone: 'emerald', status: 'done', detail: 'SHA-256 match', badge: cacheLatency },
      { id: 'pgvector', label: 'Semantic vector match', subsystem: 'pgvector', tone: 'blue', status: 'skipped', detail: 'Resolved by Redis', badge: 'Skipped' },
      { id: 'llm', label: 'LLM generation', subsystem: 'llm', tone: 'emerald', status: 'skipped', detail: 'Served from exact cache', badge: 'Skipped' },
    );
  } else if (status === 'semantic_hit') {
    steps.push(
      { id: 'guardrails', label: 'Guardrails & safety policy', subsystem: 'guardrails', tone: 'violet', status: 'done', badge: 'Safe' },
      { id: 'redis', label: 'Exact cache lookup', subsystem: 'redis', tone: 'emerald', status: 'miss', detail: 'Escalated to pgvector', badge: 'Miss' },
      {
        id: 'pgvector',
        label: 'Semantic vector match & intent check',
        subsystem: 'pgvector',
        tone: 'blue',
        status: 'done',
        detail: matched?.intent_status || 'Intent compatible',
        badge: simScore !== null ? `${(simScore * 100).toFixed(1)}% · ${cacheLatency}` : cacheLatency,
      },
      { id: 'llm', label: 'LLM generation', subsystem: 'llm', tone: 'emerald', status: 'skipped', detail: 'Served from pgvector', badge: 'Skipped' },
    );
  } else if (status === 'fetch') {
    steps.push(
      { id: 'guardrails', label: 'Guardrails & safety policy', subsystem: 'guardrails', tone: 'violet', status: 'done', badge: 'Safe' },
      { id: 'redis', label: 'Exact cache lookup', subsystem: 'redis', tone: 'emerald', status: 'skipped', detail: 'Live web query', badge: 'Skipped' },
      { id: 'pgvector', label: 'Semantic vector match', subsystem: 'pgvector', tone: 'blue', status: 'skipped', detail: 'Live web query', badge: 'Skipped' },
      { id: 'mcp', label: 'Live web research', subsystem: 'mcp', tone: 'blue', status: 'done', detail: 'Real-time sources fetched', badge: 'Fetched' },
      { id: 'llm', label: 'Synthesize answer with LLM', subsystem: 'llm', tone: 'emerald', status: 'done', badge: llmLatency },
    );
    const fv = activeLog.fact_verification;
    if (fv) {
      const fvTone: TraceTone =
        fv.status === 'verified'
          ? 'emerald'
          : fv.status === 'corrected' || fv.status === 'partial'
            ? 'amber'
            : 'blue';
      steps.push({
        id: 'fact_verify',
        label: 'Fact verification',
        subsystem: 'guardrails',
        tone: fvTone,
        status: fv.status === 'skipped' ? 'skipped' : 'done',
        detail: getVerificationDetail(fv),
        badge: getVerificationBadge(fv),
      });
    }
  } else if (status === 'blocked') {
    steps.push(
      { id: 'guardrails', label: 'Guardrails & safety policy', subsystem: 'guardrails', tone: 'rose', status: 'blocked', detail: activeLog.error_type || 'Policy triggered', badge: 'Blocked' },
      { id: 'redis', label: 'Exact cache lookup', subsystem: 'redis', tone: 'emerald', status: 'skipped', detail: 'Stopped by guardrails', badge: 'Skipped' },
      { id: 'pgvector', label: 'Semantic vector match', subsystem: 'pgvector', tone: 'blue', status: 'skipped', detail: 'Stopped by guardrails', badge: 'Skipped' },
      { id: 'llm', label: 'LLM generation', subsystem: 'llm', tone: 'emerald', status: 'skipped', detail: 'Stopped by guardrails', badge: 'Skipped' },
    );
  } else if (status === 'error') {
    steps.push(
      { id: 'guardrails', label: 'Guardrails & safety policy', subsystem: 'guardrails', tone: 'violet', status: 'done', badge: 'Safe' },
      { id: 'redis', label: 'Exact cache lookup', subsystem: 'redis', tone: 'emerald', status: 'miss', badge: 'Miss' },
      { id: 'pgvector', label: 'Semantic vector match', subsystem: 'pgvector', tone: 'blue', status: 'miss', badge: 'Miss' },
      { id: 'llm', label: 'LLM generation', subsystem: 'llm', tone: 'rose', status: 'blocked', detail: activeLog.error_type || 'Upstream error', badge: 'Error' },
    );
  } else {
    steps.push(
      { id: 'guardrails', label: 'Guardrails & safety policy', subsystem: 'guardrails', tone: 'violet', status: 'done', badge: 'Safe' },
      { id: 'redis', label: 'Exact cache lookup', subsystem: 'redis', tone: 'emerald', status: 'miss', detail: 'No exact key', badge: 'Miss' },
      { id: 'pgvector', label: 'Semantic vector match', subsystem: 'pgvector', tone: 'blue', status: 'miss', detail: 'Below threshold', badge: cacheLatency },
      { id: 'llm', label: 'Fresh LLM generation & cache store', subsystem: 'llm', tone: 'emerald', status: 'done', badge: llmLatency },
    );
  }

  let tone: TraceTone = 'emerald';
  let statusLabel = 'Complete';
  let preview: TracePreview;

  if (status === 'semantic_hit' && matchedQueryText && matchedQueryText.trim() !== currentQuery.trim()) {
    tone = 'emerald';
    statusLabel = 'Semantic Hit';
    preview = {
      kind: 'diff',
      title: 'Matched Cached Query → Current Query',
      subtitle: simScore !== null ? `${(simScore * 100).toFixed(1)}% match` : undefined,
      before: matchedQueryText,
      after: currentQuery,
    };
  } else if (status === 'exact_hit') {
    tone = 'emerald';
    statusLabel = 'Exact Redis Hit';
    preview = {
      kind: 'summary',
      headline: '100% SHA-256 Exact Key Match',
      detail: `Returned in ${cacheLatency} · +${activeLog.tokens_saved.toLocaleString()} tokens saved`,
      tone: 'emerald',
    };
  } else if (status === 'semantic_hit') {
    tone = 'emerald';
    statusLabel = 'Semantic Hit';
    preview = {
      kind: 'summary',
      headline: 'Matched cached intent in pgvector',
      detail: `${simScore !== null ? `${(simScore * 100).toFixed(1)}% similarity · ` : ''}+${activeLog.tokens_saved.toLocaleString()} tokens saved`,
      tone: 'emerald',
    };
  } else if (status === 'fetch') {
    tone = 'blue';
    statusLabel = 'Live Web + LLM';
    preview = activeLog.fact_verification
      ? {
          kind: 'verification',
          verification: activeLog.fact_verification,
        }
      : {
          kind: 'search',
          query: currentQuery,
          sources: [{ label: 'MCP Live Web Tool', domain: `LLM ${llmLatency}` }],
        };
  } else if (status === 'blocked') {
    tone = 'rose';
    statusLabel = 'Blocked';
    preview = {
      kind: 'summary',
      headline: 'Blocked by AI Guardrails',
      detail: activeLog.error_message || 'Request stopped before reaching cache or LLM.',
      tone: 'rose',
    };
  } else if (status === 'error') {
    tone = 'rose';
    statusLabel = 'Failed';
    preview = {
      kind: 'summary',
      headline: activeLog.error_type || 'Execution failed',
      detail: activeLog.error_message || 'Execution failed before a response could be cached.',
      tone: 'rose',
    };
  } else {
    tone = 'amber';
    statusLabel = 'Cache Miss · LLM';
    preview = {
      kind: 'summary',
      headline: 'Fresh LLM response generated & cached',
      detail: `Cache lookup ${cacheLatency} · LLM generation ${llmLatency}`,
      tone: 'amber',
    };
  }

  const tokensLabel =
    activeLog.tokens_saved > 0
      ? `+${activeLog.tokens_saved.toLocaleString()} tok saved`
      : `In ${activeLog.input_tokens.toLocaleString()} · Out ${activeLog.output_tokens.toLocaleString()}`;

  return { steps, tone, statusLabel, preview, tokensLabel };
}

export function TelemetryTraceModal({
  activeLog,
  inspecting,
  onClose,
}: {
  activeLog: TelemetryItem | null;
  inspecting: boolean;
  onClose: () => void;
}) {
  const audit = useMemo(() => (activeLog ? buildAuditTrace(activeLog) : null), [activeLog]);

  const { replaying, startReplay, replayOverlay } = useTraceReplay(audit?.steps ?? null, {
    resetKey: activeLog?.id ?? null,
    stepIntervalMs: 520,
  });

  const displayedTrace = useMemo(() => {
    if (!audit) return null;
    if (replayOverlay) return replayOverlay;
    return {
      steps: audit.steps,
      tone: audit.tone,
      statusLabel: audit.statusLabel,
      preview: audit.preview,
      activeSubsystems: audit.steps
        .filter((s) => s.status === 'done' || s.status === 'blocked')
        .map((s) => s.subsystem),
      progressPct: 100,
    };
  }, [audit, replayOverlay]);

  const insights = activeLog?.semantic_match_insights ?? null;
  const isHit = activeLog?.cache_status === 'exact_hit' || activeLog?.cache_status === 'semantic_hit';
  const matched = insights?.matched_queries?.[0];
  const threshold = insights?.similarity_threshold ?? 0.82;
  const simScore = matched?.similarity_score ?? activeLog?.similarity_score ?? null;

  return (
    <Dialog open={Boolean(activeLog)} onClose={onClose} className="relative z-50">
      <div className="fixed inset-0 flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs">
        {activeLog && audit && displayedTrace && (
          <DialogPanel className="bg-[var(--card)] border border-[var(--border)] rounded-2xl shadow-2xl max-w-2xl w-full p-5 sm:p-6 space-y-4 max-h-[88vh] overflow-y-auto custom-scrollbar animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] uppercase tracking-wider font-bold text-[var(--accent)]">
                  Request Execution Trace
                </span>
                <p className="font-mono text-xs text-[var(--muted-foreground)] mt-0.5">
                  {activeLog.request_id || `req-${activeLog.id.slice(0, 8)}`} ·{' '}
                  {getLanguageLabel(activeLog.detected_language)} ·{' '}
                  {formatIstDateTime(activeLog.created_at)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={onClose}
                className="p-1.5 rounded-lg hover:bg-[var(--muted)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Unified State-Reactive Audit & Replay Trace Card */}
            <ExecutionTraceCard
              title="Pipeline Replay & Audit"
              statusLabel={displayedTrace.statusLabel}
              tone={displayedTrace.tone}
              steps={displayedTrace.steps}
              preview={displayedTrace.preview}
              activeSubsystems={displayedTrace.activeSubsystems}
              modelLabel={activeLog.model}
              tokensLabel={audit.tokensLabel}
              elapsedMs={activeLog.total_latency_ms}
              progressPct={displayedTrace.progressPct}
              onReplay={startReplay}
              replaying={replaying}
            />

            {/* Query & Response Details */}
            <div className="space-y-3">
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  User&apos;s Query
                </p>
                <CodeBox maxH="max-h-24">{insights?.current_query || activeLog.query_preview}</CodeBox>
              </div>

              {(isHit || activeLog.response_preview) && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                    {isHit ? 'Cached Response Returned' : 'Response Output'}
                  </p>
                  <CodeBox>
                    {inspecting && !insights?.returned_cached_response && !activeLog.response_preview
                      ? 'Loading response...'
                      : insights?.returned_cached_response || activeLog.response_preview || 'Cached response served.'}
                  </CodeBox>
                </div>
              )}

              {activeLog.cache_status === 'semantic_hit' && insights?.validation_explanation && (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--background)]/70 p-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--muted-foreground)]">
                    <span className="font-sans font-semibold uppercase tracking-wider text-[var(--foreground)]">
                      Intent Validation
                    </span>
                    {simScore !== null && (
                      <span>
                        Similarity {simScore.toFixed(4)} vs threshold {threshold.toFixed(2)}
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-[var(--muted-foreground)]">
                    {insights.validation_explanation}
                  </p>
                </div>
              )}

              {insights && <RejectedCandidatesList candidates={insights.rejected_candidates} />}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted-foreground)] pt-1 border-t border-[var(--border)]">
              <span className="font-mono text-[11px] tabular-nums">
                {isHit ? (
                  <>
                    Consumed: <strong className="text-[var(--foreground)]">0</strong> · Saved:{' '}
                    <strong style={{ color: 'var(--hit-text)' }}>
                      +{(activeLog.tokens_saved ?? 0).toLocaleString()}
                    </strong>{' '}
                    (In {activeLog.input_tokens.toLocaleString()} · Out {activeLog.output_tokens.toLocaleString()})
                  </>
                ) : (
                  <>
                    In: <strong className="text-[var(--foreground)]">{activeLog.input_tokens.toLocaleString()}</strong> · Out:{' '}
                    <strong className="text-[var(--foreground)]">{activeLog.output_tokens.toLocaleString()}</strong>
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 text-xs font-semibold bg-[var(--accent)] text-[var(--accent-foreground)] rounded-lg hover:opacity-90 transition cursor-pointer"
              >
                Close Trace
              </button>
            </div>
          </DialogPanel>
        )}
      </div>
    </Dialog>
  );
}
