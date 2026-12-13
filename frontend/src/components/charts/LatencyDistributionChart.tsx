'use client';

import React, { memo, useMemo, useState } from 'react';
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import { Activity } from 'lucide-react';
import { LatencyBucketStat } from '@/store/cacheApi';
import { ChartContainer } from '@/components/charts/ChartContainer';
import {
  CHART_COLORS,
  formatLatencyBucketLabel,
  getChartAnimationProps,
} from '@/components/charts/chartTheme';

export interface LatencyDistributionChartProps {
  buckets: LatencyBucketStat[];
  isLoading?: boolean;
  isError?: boolean;
}

const BUCKET_COLORS = [
  CHART_COLORS.exactHit,
  CHART_COLORS.savings,
  CHART_COLORS.semanticHit,
  CHART_COLORS.input,
  CHART_COLORS.output,
  CHART_COLORS.miss,
];

export const LatencyDistributionChart = memo(function LatencyDistributionChart({
  buckets,
  isLoading = false,
  isError = false,
}: LatencyDistributionChartProps) {
  const [hoveredBucket, setHoveredBucket] = useState<string | null>(null);

  const { totalCount, rows, activeSlices, fastSharePct } = useMemo(() => {
    const total = buckets.reduce((acc, b) => acc + b.count, 0);
    const enriched = buckets.map((b, idx) => ({
      ...b,
      displayLabel: formatLatencyBucketLabel(b.bucket),
      pct: total > 0 ? Number(((b.count / total) * 100).toFixed(1)) : 0,
      color: BUCKET_COLORS[idx % BUCKET_COLORS.length],
    }));

    // Fast tier = first 3 sub-200ms buckets (0-10 ms, 10-50 ms, 50-200 ms)
    const fastSum = buckets.slice(0, 3).reduce((acc, b) => acc + b.count, 0);
    const fastPct = total > 0 ? Math.round((fastSum / total) * 100) : 0;

    return {
      totalCount: total,
      rows: enriched,
      activeSlices: enriched.filter((r) => r.count > 0),
      fastSharePct: fastPct,
    };
  }, [buckets]);

  const focusedRow = useMemo(
    () => (hoveredBucket ? rows.find((r) => r.bucket === hoveredBucket) ?? null : null),
    [hoveredBucket, rows],
  );

  return (
    <ChartContainer
      title="Latency Tier Distribution"
      description="Complete 360° latency tier breakdown in milliseconds and seconds"
      icon={<Activity className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={totalCount === 0}
      emptyTitle="No latency samples yet"
      emptyMessage="Latency tiers appear once telemetry requests are logged."
      heightClass="h-64"
      badge={
        totalCount > 0 ? (
          <span
            className="rounded-full px-2.5 py-1 text-[11px] font-bold tabular-nums"
            style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
          >
            {fastSharePct}% Fast (&lt;200 ms)
          </span>
        ) : undefined
      }
    >
      <div className="grid h-full grid-cols-1 items-center gap-4 sm:grid-cols-12">
        {/* Left: Complete 360° Segmented Latency Ring (center stays strictly z-0 below tooltip z-50) */}
        <div className="relative h-48 sm:h-full sm:col-span-5">
          {/* Center readout rendered BEFORE chart at z-0 so tooltips always float cleanly above it */}
          <div className="pointer-events-none absolute inset-0 z-0 flex flex-col items-center justify-center px-4 text-center">
            <span
              className="text-xl font-extrabold leading-tight tabular-nums"
              style={{ color: 'var(--stat-number)' }}
            >
              {(focusedRow ? focusedRow.count : totalCount).toLocaleString()}
            </span>
            <span className="mt-0.5 max-w-[100px] truncate text-[10.5px] font-medium text-[var(--muted-foreground)]">
              {focusedRow ? focusedRow.displayLabel : 'requests'}
            </span>
            {focusedRow && (
              <span className="font-mono text-[10px] font-semibold text-[var(--accent)] tabular-nums">
                {focusedRow.pct}%
              </span>
            )}
          </div>

          <div className="relative z-10 h-full w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={activeSlices}
                  dataKey="count"
                  nameKey="displayLabel"
                  cx="50%"
                  cy="50%"
                  innerRadius="62%"
                  outerRadius="90%"
                  paddingAngle={activeSlices.length > 1 ? 2.5 : 0}
                  cornerRadius={6}
                  stroke="var(--card)"
                  strokeWidth={2}
                  startAngle={90}
                  endAngle={-270}
                  onMouseEnter={(_, idx) => {
                    const target = activeSlices[idx];
                    if (target) setHoveredBucket(target.bucket);
                  }}
                  onMouseLeave={() => setHoveredBucket(null)}
                  {...getChartAnimationProps(0)}
                >
                  {activeSlices.map((slice) => {
                    const dimmed =
                      hoveredBucket !== null && hoveredBucket !== slice.bucket;
                    return (
                      <Cell
                        key={slice.bucket}
                        fill={slice.color}
                        fillOpacity={dimmed ? 0.28 : 1}
                        style={{ transition: 'fill-opacity 180ms ease', cursor: 'pointer' }}
                      />
                    );
                  })}
                </Pie>
                <Tooltip
                  wrapperStyle={{ zIndex: 50, pointerEvents: 'none' }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0]?.payload as (typeof rows)[number] | undefined;
                    if (!row) return null;
                    return (
                      <div
                        className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-2.5 text-xs shadow-lg space-y-1"
                        style={{ color: 'var(--foreground)' }}
                      >
                        <div className="font-semibold">{row.displayLabel}</div>
                        <div className="font-mono text-[11px]">
                          {row.count.toLocaleString()} reqs ({row.pct}%)
                        </div>
                        <div className="text-[10.5px] text-[var(--muted-foreground)]">
                          Exact: {row.exact_hits} · Semantic: {row.semantic_hits} · Miss: {row.misses}
                        </div>
                      </div>
                    );
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Right: Clean Tier Breakdown with Proportional Bars & Clear ms / sec Units */}
        <div className="flex flex-col justify-center space-y-1.5 sm:col-span-7">
          {rows.map((row) => {
            const isFocused = hoveredBucket === row.bucket;
            const dimmed = hoveredBucket !== null && !isFocused;
            return (
              <div
                key={row.bucket}
                onMouseEnter={() => setHoveredBucket(row.bucket)}
                onMouseLeave={() => setHoveredBucket(null)}
                className={`rounded-lg px-2 py-1 transition-all duration-150 ${
                  isFocused
                    ? 'bg-[var(--muted)]/80'
                    : dimmed
                      ? 'opacity-50'
                      : 'hover:bg-[var(--muted)]/45'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: row.color }}
                    />
                    <span className="truncate font-mono text-[11px] font-medium text-[var(--foreground)]">
                      {row.displayLabel}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="font-semibold text-[var(--foreground)]">
                      {row.count.toLocaleString()}
                    </span>
                    <span className="w-9 text-right text-[var(--muted-foreground)]">
                      {Math.round(row.pct)}%
                    </span>
                  </div>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${row.count > 0 ? Math.max(2, row.pct) : 0}%`,
                      backgroundColor: row.color,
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
