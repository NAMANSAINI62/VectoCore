'use client';

import React, { memo, useMemo, useState } from 'react';
import { ArrowRight, Zap } from 'lucide-react';
import { ChartContainer } from '@/components/charts/ChartContainer';
import { CHART_COLORS, formatLatencyMs } from '@/components/charts/chartTheme';

export interface LatencyComparisonChartProps {
  avgExactHitLatencyMs: number;
  avgSemanticHitLatencyMs?: number;
  avgHitLatencyMs: number;
  avgMissLatencyMs: number;
  avgOverallLatencyMs?: number;
  p50LatencyMs?: number;
  isLoading?: boolean;
  isError?: boolean;
}

export const LatencyComparisonChart = memo(function LatencyComparisonChart({
  avgExactHitLatencyMs,
  avgSemanticHitLatencyMs,
  avgHitLatencyMs,
  avgMissLatencyMs,
  avgOverallLatencyMs,
  p50LatencyMs,
  isLoading = false,
  isError = false,
}: LatencyComparisonChartProps) {
  const [hoveredStage, setHoveredStage] = useState<string | null>(null);

  const stages = useMemo(() => {
    const items = [
      {
        stage: 'Exact Redis Hit',
        latencyMs: avgExactHitLatencyMs,
        color: CHART_COLORS.exactHit,
        hint: 'SHA-256 lookup',
      },
      {
        stage: avgSemanticHitLatencyMs !== undefined ? 'Semantic Vector Hit' : 'Combined Hit',
        latencyMs: avgSemanticHitLatencyMs ?? avgHitLatencyMs,
        color: CHART_COLORS.semanticHit,
        hint: 'pgvector + intent',
      },
      {
        stage: avgOverallLatencyMs !== undefined ? 'Overall Average' : 'Overall P50',
        latencyMs: avgOverallLatencyMs ?? p50LatencyMs ?? 0,
        color: CHART_COLORS.input,
        hint: 'Blended latency',
      },
      {
        stage: 'Cache Miss (Live LLM)',
        latencyMs: avgMissLatencyMs,
        color: CHART_COLORS.miss,
        hint: 'Upstream generation',
      },
    ];
    const maxLog = Math.max(
      1,
      ...items.map((i) => Math.log10(Math.max(1, i.latencyMs) + 1)),
    );
    return items.map((item) => {
      const logPct =
        item.latencyMs > 0
          ? Math.min(100, Math.max(8, Math.round((Math.log10(item.latencyMs + 1) / maxLog) * 100)))
          : 0;
      const fasterPct =
        avgMissLatencyMs > 0 && item.latencyMs > 0 && item.latencyMs < avgMissLatencyMs
          ? Math.round(((avgMissLatencyMs - item.latencyMs) / avgMissLatencyMs) * 100)
          : null;
      return { ...item, fillPct: logPct, fasterPct };
    });
  }, [
    avgExactHitLatencyMs,
    avgSemanticHitLatencyMs,
    avgHitLatencyMs,
    avgMissLatencyMs,
    avgOverallLatencyMs,
    p50LatencyMs,
  ]);

  const hasData = stages.some((d) => d.latencyMs > 0);
  const speedupNum =
    avgHitLatencyMs > 0 && avgMissLatencyMs > 0
      ? avgMissLatencyMs / Math.max(1, avgHitLatencyMs)
      : 0;
  const speedupLabel = speedupNum > 0 ? `${speedupNum.toFixed(1)}x` : '—';
  const latencySavedMs = Math.max(0, avgMissLatencyMs - avgHitLatencyMs);
  const cutPct =
    avgMissLatencyMs > 0 && latencySavedMs > 0
      ? Math.round((latencySavedMs / avgMissLatencyMs) * 100)
      : 0;

  return (
    <ChartContainer
      title="Latency Speedup Comparison"
      description="Stage-by-stage latency race tracks comparing sub-second cache hits against live LLM calls"
      icon={<Zap className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={!hasData}
      emptyTitle="No latency measurements yet"
      emptyMessage="Complete requests to compare sub-millisecond cache hits against live LLM calls."
      heightClass="h-64"
      badge={
        speedupNum > 0 ? (
          <span
            className="rounded-full px-2.5 py-1 text-[11px] font-bold tabular-nums"
            style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
          >
            {speedupLabel} Faster Hits
          </span>
        ) : undefined
      }
    >
      <div className="flex h-full flex-col justify-between gap-3">
        {/* Top Highlight Banner: Cache Hit vs Live LLM Speedup Pill (No 180° Gauge) */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2"
          style={{
            backgroundColor: 'var(--background)',
            borderColor: 'var(--border)',
          }}
        >
          <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
            <span className="font-bold" style={{ color: CHART_COLORS.exactHit }}>
              Hit {formatLatencyMs(avgHitLatencyMs)}
            </span>
            <ArrowRight className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span className="font-bold" style={{ color: CHART_COLORS.miss }}>
              LLM {formatLatencyMs(avgMissLatencyMs)}
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
            {latencySavedMs > 0 && (
              <span className="text-[var(--muted-foreground)]">
                -{formatLatencyMs(latencySavedMs)} / hit
              </span>
            )}
            {cutPct > 0 && (
              <span
                className="rounded-full px-2 py-0.5 font-bold"
                style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
              >
                -{cutPct}% latency
              </span>
            )}
          </div>
        </div>

        {/* Race-Track Stage Lanes */}
        <div className="flex flex-1 flex-col justify-around gap-2">
          {stages.map((item) => {
            const dimmed = hoveredStage !== null && hoveredStage !== item.stage;
            return (
              <div
                key={item.stage}
                onMouseEnter={() => setHoveredStage(item.stage)}
                onMouseLeave={() => setHoveredStage(null)}
                className={`space-y-1 transition-opacity duration-150 ${
                  dimmed ? 'opacity-40' : 'opacity-100'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                    <span className="truncate font-medium text-[var(--foreground)]">
                      {item.stage}
                    </span>
                    <span className="hidden text-[10.5px] text-[var(--muted-foreground)] sm:inline">
                      · {item.hint}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
                    {item.fasterPct !== null && (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
                      >
                        {item.fasterPct}% faster
                      </span>
                    )}
                    <span className="w-16 text-right font-semibold text-[var(--foreground)]">
                      {item.latencyMs > 0 ? formatLatencyMs(item.latencyMs) : '0 ms'}
                    </span>
                  </div>
                </div>
                <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                  <div
                    className="h-full rounded-full transition-[width] duration-700 ease-out"
                    style={{
                      width: `${item.fillPct}%`,
                      backgroundColor: item.color,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </ChartContainer>
  );
});
