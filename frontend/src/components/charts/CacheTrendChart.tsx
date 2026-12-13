'use client';

import React, { memo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Layers } from 'lucide-react';
import { DailyTrendPoint } from '@/store/cacheApi';
import { ChartContainer } from '@/components/charts/ChartContainer';
import {
  ACTIVE_DOT_STYLE,
  AXIS_TICK_STYLE,
  CHART_COLORS,
  formatShortDate,
  getChartAnimationProps,
  GRID_PROPS,
} from '@/components/charts/chartTheme';
import { ChartLegend } from '@/components/analytics/ChartLegend';
import { ChartTooltip } from '@/components/analytics/ChartTooltip';

type SeriesKey = 'exact_hits' | 'semantic_hits' | 'misses';

export interface CacheTrendChartProps {
  trends: DailyTrendPoint[];
  isLoading?: boolean;
  isError?: boolean;
}

export const CacheTrendChart = memo(function CacheTrendChart({
  trends,
  isLoading = false,
  isError = false,
}: CacheTrendChartProps) {
  const [visibleSeries, setVisibleSeries] = useState<Record<SeriesKey, boolean>>({
    exact_hits: true,
    semantic_hits: true,
    misses: true,
  });

  const handleToggleSeries = (key: string) => {
    const typedKey = key as SeriesKey;
    setVisibleSeries((prev) => {
      const activeCount = Object.values(prev).filter(Boolean).length;
      if (prev[typedKey] && activeCount <= 1) return prev;
      return { ...prev, [typedKey]: !prev[typedKey] };
    });
  };

  return (
    <ChartContainer
      title="Exact vs Semantic vs Miss Stream"
      description="Layered daily flow of Exact hits, Semantic vector hits, and LLM misses"
      icon={<Layers className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={trends.length === 0}
      emptyTitle="No daily trend data"
      emptyMessage="Daily request streams appear once telemetry is logged in this period."
      heightClass="h-64"
      legend={
        <ChartLegend
          onToggle={handleToggleSeries}
          items={[
            { key: 'exact_hits', label: 'Exact Hit', color: CHART_COLORS.exactHit, active: visibleSeries.exact_hits },
            { key: 'semantic_hits', label: 'Semantic Hit', color: CHART_COLORS.semanticHit, active: visibleSeries.semantic_hits },
            { key: 'misses', label: 'Cache Miss (LLM)', color: CHART_COLORS.miss, active: visibleSeries.misses },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={trends} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
          <defs>
            <linearGradient id="streamExactGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART_COLORS.exactHit} stopOpacity={0.45} />
              <stop offset="95%" stopColor={CHART_COLORS.exactHit} stopOpacity={0.04} />
            </linearGradient>
            <linearGradient id="streamSemanticGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART_COLORS.semanticHit} stopOpacity={0.42} />
              <stop offset="95%" stopColor={CHART_COLORS.semanticHit} stopOpacity={0.04} />
            </linearGradient>
            <linearGradient id="streamMissGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART_COLORS.miss} stopOpacity={0.36} />
              <stop offset="95%" stopColor={CHART_COLORS.miss} stopOpacity={0.03} />
            </linearGradient>
          </defs>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis
            dataKey="date"
            tickFormatter={formatShortDate}
            minTickGap={28}
            tickMargin={8}
            tick={AXIS_TICK_STYLE}
            axisLine={{ stroke: 'var(--border)' }}
            tickLine={false}
          />
          <YAxis
            allowDecimals={false}
            tick={AXIS_TICK_STYLE}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            content={({ active, payload, label }) => (
              <ChartTooltip
                active={active}
                payload={payload}
                label={label}
                footerRenderer={(items) => {
                  const row = items[0]?.payload as DailyTrendPoint | undefined;
                  if (!row) return null;
                  const rate =
                    row.hit_rate_pct !== undefined
                      ? row.hit_rate_pct
                      : row.requests > 0
                        ? Number(((row.hits / row.requests) * 100).toFixed(1))
                        : 0;
                  return (
                    <div className="flex items-center justify-between font-medium">
                      <span>Total: {row.requests} reqs</span>
                      <span className="font-mono">{rate}% hit rate</span>
                    </div>
                  );
                }}
              />
            )}
          />
          {visibleSeries.exact_hits && (
            <Area
              type="monotone"
              dataKey="exact_hits"
              name="Exact Hit"
              stackId="stream"
              stroke={CHART_COLORS.exactHit}
              strokeWidth={2}
              fill="url(#streamExactGrad)"
              activeDot={ACTIVE_DOT_STYLE}
              {...getChartAnimationProps(0)}
            />
          )}
          {visibleSeries.semantic_hits && (
            <Area
              type="monotone"
              dataKey="semantic_hits"
              name="Semantic Hit"
              stackId="stream"
              stroke={CHART_COLORS.semanticHit}
              strokeWidth={2}
              fill="url(#streamSemanticGrad)"
              activeDot={ACTIVE_DOT_STYLE}
              {...getChartAnimationProps(90)}
            />
          )}
          {visibleSeries.misses && (
            <Area
              type="monotone"
              dataKey="misses"
              name="Cache Miss"
              stackId="stream"
              stroke={CHART_COLORS.miss}
              strokeWidth={2}
              fill="url(#streamMissGrad)"
              activeDot={ACTIVE_DOT_STYLE}
              {...getChartAnimationProps(180)}
            />
          )}
        </AreaChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
});
