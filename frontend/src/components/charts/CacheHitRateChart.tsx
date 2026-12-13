'use client';

import React, { memo, useMemo } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { TrendingUp } from 'lucide-react';
import { DailyTrendPoint } from '@/store/cacheApi';
import { ChartContainer } from '@/components/charts/ChartContainer';
import {
  AXIS_TICK_STYLE,
  CHART_COLORS,
  formatShortDate,
  getChartAnimationProps,
  GRID_PROPS,
} from '@/components/charts/chartTheme';
import { ChartTooltip } from '@/components/analytics/ChartTooltip';

export interface CacheHitRateChartProps {
  trends: DailyTrendPoint[];
  overallHitRatePct?: number;
  isLoading?: boolean;
  isError?: boolean;
}

export const CacheHitRateChart = memo(function CacheHitRateChart({
  trends,
  overallHitRatePct,
  isLoading = false,
  isError = false,
}: CacheHitRateChartProps) {
  const chartData = useMemo(
    () =>
      trends.map((d) => ({
        ...d,
        computedHitRate:
          d.hit_rate_pct !== undefined
            ? d.hit_rate_pct
            : d.requests > 0
              ? Number(((d.hits / d.requests) * 100).toFixed(1))
              : 0,
      })),
    [trends],
  );

  const { effectiveRate, totalHits, totalReqs, bestDay } = useMemo(() => {
    const reqs = trends.reduce((a, b) => a + b.requests, 0);
    const hits = trends.reduce((a, b) => a + b.hits, 0);
    const rate =
      overallHitRatePct !== undefined
        ? Math.min(100, Math.max(0, overallHitRatePct))
        : reqs > 0
          ? Number(((hits / reqs) * 100).toFixed(1))
          : 0;
    const peak = chartData.length
      ? chartData.reduce((best, cur) =>
          cur.computedHitRate > best.computedHitRate ? cur : best,
        )
      : null;
    return { effectiveRate: rate, totalHits: hits, totalReqs: reqs, bestDay: peak };
  }, [overallHitRatePct, trends, chartData]);

  // Full 360° circular ring geometry
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (effectiveRate / 100) * circumference;

  return (
    <ChartContainer
      title="Hit Rate Ring & Daily Momentum"
      description="Complete 360° hit-rate ring paired with daily spline momentum vs 50% target"
      icon={<TrendingUp className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={chartData.length === 0}
      emptyTitle="No hit-rate trend data"
      emptyMessage="Hit rate ring & momentum appear when requests span one or more dates."
      heightClass="h-64"
      badge={
        bestDay ? (
          <span
            className="rounded-full px-2.5 py-1 text-[11px] font-bold tabular-nums"
            style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
          >
            Peak {bestDay.computedHitRate}%
          </span>
        ) : undefined
      }
    >
      <div className="grid h-full grid-cols-1 items-center gap-4 sm:grid-cols-12">
        {/* Left: Complete 360° Closed Progress Ring (No 180° Semicircle) */}
        <div className="flex flex-col items-center justify-center sm:col-span-4">
          <div className="relative h-32 w-32">
            <svg viewBox="0 0 110 110" className="h-full w-full -rotate-90" aria-hidden="true">
              <circle
                cx="55"
                cy="55"
                r={radius}
                fill="none"
                stroke="var(--muted)"
                strokeWidth="10"
              />
              <circle
                cx="55"
                cy="55"
                r={radius}
                fill="none"
                stroke={CHART_COLORS.exactHit}
                strokeWidth="10"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                style={{ transition: 'stroke-dashoffset 700ms ease-out' }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span
                className="text-2xl font-extrabold leading-none tabular-nums"
                style={{ color: 'var(--stat-number)' }}
              >
                {effectiveRate}%
              </span>
              <span className="mt-1 text-[10px] font-medium text-[var(--muted-foreground)]">
                Hit Rate
              </span>
            </div>
          </div>
          <div className="mt-2 text-center font-mono text-[10.5px] text-[var(--muted-foreground)] tabular-nums">
            {totalHits.toLocaleString()} / {totalReqs.toLocaleString()} hits
          </div>
        </div>

        {/* Right: Smooth Daily Hit-Rate Momentum Spline Wave */}
        <div className="h-44 sm:h-full sm:col-span-8">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -16, bottom: 0 }}>
              <defs>
                <linearGradient id="hitMomentumWave" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS.exactHit} stopOpacity={0.38} />
                  <stop offset="100%" stopColor={CHART_COLORS.exactHit} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid {...GRID_PROPS} />
              <XAxis
                dataKey="date"
                tickFormatter={formatShortDate}
                minTickGap={22}
                tickMargin={6}
                tick={AXIS_TICK_STYLE}
                axisLine={{ stroke: 'var(--border)' }}
                tickLine={false}
              />
              <YAxis
                domain={[0, 100]}
                tickFormatter={(v: number) => `${v}%`}
                tick={AXIS_TICK_STYLE}
                axisLine={false}
                tickLine={false}
              />
              <ReferenceLine
                y={50}
                stroke="var(--border)"
                strokeDasharray="4 4"
                label={{
                  value: '50% target',
                  position: 'insideTopRight',
                  fill: 'var(--muted-foreground)',
                  fontSize: 10,
                }}
              />
              <Tooltip
                content={({ active, payload, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={payload}
                    label={label}
                    valueFormatter={(val) => `${val.toFixed(1)}%`}
                    footerRenderer={(items) => {
                      const row = items[0]?.payload as (DailyTrendPoint & { computedHitRate: number }) | undefined;
                      if (!row) return null;
                      return (
                        <div className="flex items-center justify-between">
                          <span>{row.hits} hits / {row.requests} reqs</span>
                          <span className="font-mono">{row.misses} misses</span>
                        </div>
                      );
                    }}
                  />
                )}
              />
              <Area
                type="monotone"
                dataKey="computedHitRate"
                name="Daily Hit Rate"
                stroke={CHART_COLORS.exactHit}
                strokeWidth={2.5}
                fill="url(#hitMomentumWave)"
                dot={{ r: 3, fill: CHART_COLORS.exactHit, stroke: 'var(--card)', strokeWidth: 1.5 }}
                activeDot={{ r: 5, fill: CHART_COLORS.exactHit, stroke: 'var(--card)', strokeWidth: 2 }}
                {...getChartAnimationProps(60)}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </ChartContainer>
  );
});
