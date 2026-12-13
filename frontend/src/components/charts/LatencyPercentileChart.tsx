'use client';

import React, { memo, useMemo } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity } from 'lucide-react';
import { ChartContainer } from '@/components/charts/ChartContainer';
import {
  AXIS_TICK_STYLE,
  CHART_COLORS,
  formatLatencyMs,
  getChartAnimationProps,
  GRID_PROPS,
} from '@/components/charts/chartTheme';
import { ChartLegend } from '@/components/analytics/ChartLegend';

export interface LatencyPercentileChartProps {
  p50All: number;
  p95All: number;
  p99All: number;
  p50Hit: number;
  p95Hit: number;
  p99Hit: number;
  p50Miss: number;
  p95Miss: number;
  p99Miss: number;
  isLoading?: boolean;
  isError?: boolean;
}

export const LatencyPercentileChart = memo(function LatencyPercentileChart({
  p50All,
  p95All,
  p99All,
  p50Hit,
  p95Hit,
  p99Hit,
  p50Miss,
  p95Miss,
  p99Miss,
  isLoading = false,
  isError = false,
}: LatencyPercentileChartProps) {
  const curveData = useMemo(() => {
    const raw = [
      { percentile: 'P50', label: 'Median', hit: p50Hit, all: p50All, miss: p50Miss },
      { percentile: 'P95', label: '95th pct', hit: p95Hit, all: p95All, miss: p95Miss },
      { percentile: 'P99', label: 'Tail (99th)', hit: p99Hit, all: p99All, miss: p99Miss },
    ];
    return raw.map((r) => ({
      ...r,
      speedup:
        r.hit > 0 && r.miss > 0 ? `${(r.miss / Math.max(1, r.hit)).toFixed(1)}x` : null,
    }));
  }, [p50All, p95All, p99All, p50Hit, p95Hit, p99Hit, p50Miss, p95Miss, p99Miss]);

  const hasData = curveData.some((d) => d.hit > 0 || d.all > 0 || d.miss > 0);

  return (
    <ChartContainer
      title="Latency Percentile Curves (P50 / P95 / P99)"
      description="Tail latency envelopes showing how flat Cache Hits stay compared to live LLM misses"
      icon={<Activity className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={!hasData}
      emptyTitle="No percentile samples yet"
      emptyMessage="Percentile curves appear once telemetry requests are logged."
      heightClass="h-64"
      legend={
        <ChartLegend
          items={[
            { label: 'Cache Miss (LLM)', color: CHART_COLORS.miss },
            { label: 'All Requests', color: CHART_COLORS.input },
            { label: 'Cache Hit', color: CHART_COLORS.exactHit },
          ]}
        />
      }
    >
      <div className="flex h-full flex-col gap-2">
        {/* Main: Layered Percentile Distribution Curves */}
        <div className="min-h-0 flex-1">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={curveData} margin={{ top: 8, right: 14, left: -4, bottom: 0 }}>
              <defs>
                <linearGradient id="pctMissGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS.miss} stopOpacity={0.32} />
                  <stop offset="100%" stopColor={CHART_COLORS.miss} stopOpacity={0.03} />
                </linearGradient>
                <linearGradient id="pctAllGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS.input} stopOpacity={0.24} />
                  <stop offset="100%" stopColor={CHART_COLORS.input} stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="pctHitGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS.exactHit} stopOpacity={0.4} />
                  <stop offset="100%" stopColor={CHART_COLORS.exactHit} stopOpacity={0.05} />
                </linearGradient>
              </defs>
              <CartesianGrid {...GRID_PROPS} />
              <XAxis
                dataKey="percentile"
                tick={AXIS_TICK_STYLE}
                axisLine={{ stroke: 'var(--border)' }}
                tickLine={false}
              />
              <YAxis
                tickFormatter={(v: number) => formatLatencyMs(v)}
                tick={AXIS_TICK_STYLE}
                axisLine={false}
                tickLine={false}
                width={52}
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const row = payload[0]?.payload as (typeof curveData)[number] | undefined;
                  if (!row) return null;
                  return (
                    <div
                      className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 text-xs shadow-lg space-y-1.5"
                      style={{ color: 'var(--foreground)' }}
                    >
                      <div className="flex items-center justify-between gap-4">
                        <span className="font-semibold">
                          {row.percentile} · {row.label}
                        </span>
                        {row.speedup && (
                          <span
                            className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold"
                            style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
                          >
                            {row.speedup} faster
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-[var(--border)] pt-1 font-mono text-[11px]">
                        <span style={{ color: CHART_COLORS.exactHit }}>Cache Hit:</span>
                        <span className="text-right font-semibold">{formatLatencyMs(row.hit)}</span>
                        <span style={{ color: CHART_COLORS.input }}>All Requests:</span>
                        <span className="text-right font-semibold">{formatLatencyMs(row.all)}</span>
                        <span style={{ color: CHART_COLORS.miss }}>Cache Miss:</span>
                        <span className="text-right font-semibold">{formatLatencyMs(row.miss)}</span>
                      </div>
                    </div>
                  );
                }}
              />
              <Area
                type="monotone"
                dataKey="miss"
                name="Cache Miss (LLM)"
                stroke={CHART_COLORS.miss}
                strokeWidth={2.2}
                fill="url(#pctMissGrad)"
                dot={{ r: 3.5, fill: CHART_COLORS.miss, stroke: 'var(--card)', strokeWidth: 1.5 }}
                {...getChartAnimationProps(0)}
              />
              <Area
                type="monotone"
                dataKey="all"
                name="All Requests"
                stroke={CHART_COLORS.input}
                strokeWidth={2}
                strokeDasharray="4 3"
                fill="url(#pctAllGrad)"
                dot={{ r: 3, fill: CHART_COLORS.input, stroke: 'var(--card)', strokeWidth: 1.5 }}
                {...getChartAnimationProps(60)}
              />
              <Area
                type="monotone"
                dataKey="hit"
                name="Cache Hit"
                stroke={CHART_COLORS.exactHit}
                strokeWidth={2.5}
                fill="url(#pctHitGrad)"
                dot={{ r: 4, fill: CHART_COLORS.exactHit, stroke: 'var(--card)', strokeWidth: 1.5 }}
                {...getChartAnimationProps(120)}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Bottom: Compact P50 / P95 / P99 Summary Strip */}
        <div className="grid grid-cols-3 gap-2 border-t border-[var(--border)]/70 pt-2">
          {curveData.map((row) => (
            <div
              key={row.percentile}
              className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-[10.5px] font-mono tabular-nums"
            >
              <span className="font-bold text-[var(--foreground)]">{row.percentile}</span>
              <div className="flex items-center gap-1.5">
                <span style={{ color: CHART_COLORS.exactHit }}>{formatLatencyMs(row.hit)}</span>
                <span className="text-[var(--muted-foreground)]">/</span>
                <span style={{ color: CHART_COLORS.miss }}>{formatLatencyMs(row.miss)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </ChartContainer>
  );
});
