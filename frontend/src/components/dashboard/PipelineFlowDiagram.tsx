'use client';

import React, { memo, useState } from 'react';
import {
  Database,
  Globe,
  Layers,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { CacheStatsResponse } from '@/store/cacheApi';
import { formatLatencyMs } from '@/components/charts/chartTheme';

type StageKey = 'query' | 'guardrails' | 'exact' | 'semantic' | 'llm';

export interface PipelineFlowDiagramProps {
  stats?: CacheStatsResponse;
  isLoading?: boolean;
}

function pctOf(part: number, total: number): string {
  if (!total || total <= 0) return '0%';
  const raw = (part / total) * 100;
  return raw > 0 && raw < 1 ? '<1%' : `${Math.round(raw)}%`;
}

export const PipelineFlowDiagram = memo(function PipelineFlowDiagram({
  stats,
  isLoading = false,
}: PipelineFlowDiagramProps) {
  const [activeStage, setActiveStage] = useState<StageKey | null>(null);

  const total = stats?.total_requests ?? 0;
  const blocked = stats?.blocked_requests ?? 0;
  const passedGuardrails = Math.max(0, total - blocked);
  const exactHits = stats?.exact_hits ?? 0;
  const semanticHits = stats?.semantic_hits ?? 0;
  const fetchCount = stats?.fetch_requests ?? 0;
  const misses = stats?.cache_misses ?? 0;
  const liveTotal = misses + fetchCount;

  const exactLatency = stats?.avg_exact_hit_latency_ms ?? 0;
  const semanticLatency = stats?.avg_semantic_hit_latency_ms ?? stats?.avg_hit_latency_ms ?? 0;
  const missLatency = stats?.avg_miss_latency_ms ?? 0;

  const stages: Array<{
    key: StageKey;
    title: string;
    subtitle: string;
    count: number;
    share: string;
    latency?: string;
    color: string;
    bgTint: string;
    icon: React.ComponentType<{ className?: string }>;
    detail: string;
  }> = [
    {
      key: 'query',
      title: 'Incoming Query',
      subtitle: 'User prompt',
      count: total,
      share: '100%',
      color: 'var(--accent)',
      bgTint: 'var(--accent-soft)',
      icon: MessageSquare,
      detail: 'Every prompt enters the pipeline with short-term memory context and language detection.',
    },
    {
      key: 'guardrails',
      title: 'AI Guardrails',
      subtitle: blocked > 0 ? `${blocked} blocked` : 'All safe',
      count: passedGuardrails,
      share: pctOf(passedGuardrails, total),
      color: 'var(--chart-input)',
      bgTint: 'color-mix(in srgb, var(--chart-input) 14%, transparent)',
      icon: ShieldCheck,
      detail: 'Screens for prompt injection, PII, secrets, and unsafe content before touching cache or LLMs.',
    },
    {
      key: 'exact',
      title: 'Exact Redis Hit',
      subtitle: 'SHA-256 key match',
      count: exactHits,
      share: pctOf(exactHits, total),
      latency: exactLatency > 0 ? formatLatencyMs(exactLatency) : undefined,
      color: 'var(--chart-exact)',
      bgTint: 'var(--hit-bg)',
      icon: Zap,
      detail: 'Sub-millisecond Redis exact match returns verified answers with zero LLM token cost.',
    },
    {
      key: 'semantic',
      title: 'Semantic pgvector',
      subtitle: 'Cosine + intent match',
      count: semanticHits,
      share: pctOf(semanticHits, total),
      latency: semanticLatency > 0 ? formatLatencyMs(semanticLatency) : undefined,
      color: 'var(--chart-semantic)',
      bgTint: 'color-mix(in srgb, var(--chart-semantic) 16%, transparent)',
      icon: Database,
      detail: 'Multilingual vector recall + Stage-2 intent validation matches paraphrased EN/HI/Hinglish prompts.',
    },
    {
      key: 'llm',
      title: 'Web Research / LLM',
      subtitle: fetchCount > 0 ? `${fetchCount} web · ${misses} LLM` : 'Fresh generation',
      count: liveTotal,
      share: pctOf(liveTotal, total),
      latency: missLatency > 0 ? formatLatencyMs(missLatency) : undefined,
      color: 'var(--chart-miss)',
      bgTint: 'var(--miss-bg)',
      icon: fetchCount > 0 ? Globe : Sparkles,
      detail: 'Runs multi-provider web research or fresh LLM generation, then caches eligible results for reuse.',
    },
  ];

  const activeInfo = stages.find((s) => s.key === activeStage) ?? null;

  const isStageDimmed = (key: StageKey) => {
    if (!activeStage) return false;
    if (activeStage === key) return false;
    if (key === 'query') return false;
    if (activeStage !== 'query' && key === 'guardrails') return false;
    return true;
  };

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--muted)]/60 text-[var(--accent)]">
            <Layers className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-[var(--foreground)]">
              Live Request Pipeline Flow
            </h2>
            <p className="text-[11px] text-[var(--muted-foreground)]">
              How prompts route across Guardrails, Exact Redis, Semantic pgvector, and Live LLM execution
            </p>
          </div>
        </div>
        {!isLoading && total > 0 && (
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold tabular-nums"
            style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
          >
            <Zap className="h-3 w-3" />
            {pctOf(exactHits + semanticHits, total)} Served from Cache
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="h-32 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--muted)]/50" />
      ) : (
        <>
          {/* Horizontal Animated Flow Grid */}
          <div className="relative grid grid-cols-1 gap-3 md:grid-cols-5 md:gap-2">
            {stages.map((stage, idx) => {
              const Icon = stage.icon;
              const dimmed = isStageDimmed(stage.key);
              const isSelected = activeStage === stage.key;
              const hasTraffic = stage.count > 0;
              return (
                <div key={stage.key} className="relative flex items-center">
                  <button
                    type="button"
                    onMouseEnter={() => setActiveStage(stage.key)}
                    onMouseLeave={() => setActiveStage(null)}
                    onFocus={() => setActiveStage(stage.key)}
                    onBlur={() => setActiveStage(null)}
                    className={`group relative z-10 flex w-full flex-col justify-between rounded-xl border p-3.5 text-left transition-all duration-200 cursor-pointer ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--background)] shadow-sm -translate-y-0.5'
                        : 'border-[var(--border)] bg-[var(--background)]/65 hover:border-[var(--accent)]/50 hover:bg-[var(--background)]'
                    } ${dimmed ? 'opacity-45' : 'opacity-100'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                        style={{ backgroundColor: stage.bgTint, color: stage.color }}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <span
                        className="rounded-full px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums"
                        style={{
                          backgroundColor: hasTraffic ? stage.bgTint : 'var(--muted)',
                          color: hasTraffic ? stage.color : 'var(--muted-foreground)',
                        }}
                      >
                        {stage.share}
                      </span>
                    </div>

                    <div className="mt-2.5 space-y-0.5">
                      <div className="text-xs font-semibold text-[var(--foreground)] leading-snug">
                        {stage.title}
                      </div>
                      <div className="text-[11px] text-[var(--muted-foreground)] leading-snug truncate">
                        {stage.subtitle}
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-baseline justify-between gap-2 border-t border-[var(--border)]/70 pt-2">
                      <span className="text-base font-semibold tabular-nums text-[var(--foreground)]">
                        {stage.count.toLocaleString()}
                      </span>
                      {stage.latency && (
                        <span className="font-mono text-[10.5px] font-medium text-[var(--muted-foreground)] tabular-nums">
                          ~{stage.latency}
                        </span>
                      )}
                    </div>
                  </button>

                  {/* Animated SVG Connector Arrow between nodes on desktop */}
                  {idx < stages.length - 1 && (
                    <div
                      className="hidden md:flex w-4 shrink-0 items-center justify-center -mx-1 z-0"
                      aria-hidden="true"
                    >
                      <svg width="24" height="16" viewBox="0 0 24 16" fill="none" className="overflow-visible">
                        <path
                          d="M0 8 H20"
                          stroke={hasTraffic ? stage.color : 'var(--border)'}
                          strokeWidth="2"
                          strokeDasharray={hasTraffic ? '4 4' : undefined}
                          className={hasTraffic ? 'pipeline-flow-line' : ''}
                          opacity={dimmed ? 0.25 : 0.85}
                        />
                        <path
                          d="M16 4 L21 8 L16 12"
                          stroke={hasTraffic ? stage.color : 'var(--border)'}
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          opacity={dimmed ? 0.25 : 0.9}
                        />
                      </svg>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Proportional Outcome Distribution Strip */}
          {total > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                {exactHits > 0 && (
                  <div
                    className="h-full transition-[width] duration-700 ease-out"
                    style={{
                      width: `${(exactHits / total) * 100}%`,
                      backgroundColor: 'var(--chart-exact)',
                    }}
                    title={`Exact Redis Hits: ${exactHits}`}
                  />
                )}
                {semanticHits > 0 && (
                  <div
                    className="h-full transition-[width] duration-700 ease-out"
                    style={{
                      width: `${(semanticHits / total) * 100}%`,
                      backgroundColor: 'var(--chart-semantic)',
                    }}
                    title={`Semantic pgvector Hits: ${semanticHits}`}
                  />
                )}
                {liveTotal > 0 && (
                  <div
                    className="h-full transition-[width] duration-700 ease-out"
                    style={{
                      width: `${(liveTotal / total) * 100}%`,
                      backgroundColor: 'var(--chart-miss)',
                    }}
                    title={`Live Web / LLM Execution: ${liveTotal}`}
                  />
                )}
                {blocked > 0 && (
                  <div
                    className="h-full transition-[width] duration-700 ease-out"
                    style={{
                      width: `${(blocked / total) * 100}%`,
                      backgroundColor: 'var(--chart-input)',
                    }}
                    title={`Blocked by Guardrails: ${blocked}`}
                  />
                )}
              </div>
              <p className="text-[11px] text-[var(--muted-foreground)] leading-snug min-h-[16px]">
                {activeInfo
                  ? `${activeInfo.title}: ${activeInfo.detail}`
                  : 'Hover or focus any pipeline stage above to inspect its role in the request lifecycle.'}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
});
