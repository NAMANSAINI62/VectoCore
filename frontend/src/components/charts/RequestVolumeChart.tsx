'use client';

import React, { memo, useMemo } from 'react';
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { TrendingUp } from 'lucide-react';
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

export interface RequestVolumeChartProps {
  trends: DailyTrendPoint[];
  isLoading?: boolean;
  isError?: boolean;
}

export const RequestVolumeChart = memo(function RequestVolumeChart({
  trends,
  isLoading = false,
  isError = false,
}: RequestVolumeChartProps) {
  const peakDay = useMemo(() => {
    if (!trends.length) return null;
    return trends.reduce((best, cur) => (cur.requests > best.requests ? cur : best));
  }, [trends]);

  return (
    <ChartContainer
      title="Traffic Volume & Cache Capture"
      description="Total volume silhouette overlaid with Cache Hit capsules and Miss curve"
      icon={<TrendingUp className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={trends.length === 0}
      emptyTitle="No request volume timeline"
      emptyMessage="Daily requests render once telemetry rows exist."
      heightClass="h-64"
      badge={
        peakDay ? (
          <span className="rounded-full border border-[var(--border)] bg-[var(--muted)] px-2.5 py-1 text-[11px] font-semibold tabular-nums text-[var(--foreground)]">
            Peak: {peakDay.requests} ({formatShortDate(peakDay.date)})
          </span>
        ) : undefined
      }
      legend={
        <ChartLegend
          items={[
            { label: 'Total Volume', color: CHART_COLORS.input },
            { label: 'Cache Hits', color: CHART_COLORS.exactHit },
            { label: 'Cache Misses', color: CHART_COLORS.miss },
          ]}
        />
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={trends} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
          <defs>
            <linearGradient id="reqVolTotalArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART_COLORS.input} stopOpacity={0.22} />
              <stop offset="95%" stopColor={CHART_COLORS.input} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis
            dataKey="date"
            tickFormatter={formatShortDate}
            minTickGap={26}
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
                valueFormatter={(val) => `${val.toLocaleString()} reqs`}
              />
            )}
          />
          <Area
            type="monotone"
            dataKey="requests"
            name="Total Requests"
            stroke={CHART_COLORS.input}
            strokeWidth={2}
            fill="url(#reqVolTotalArea)"
            activeDot={ACTIVE_DOT_STYLE}
            {...getChartAnimationProps(0)}
          />
          <Bar
            dataKey="hits"
            name="Cache Hits"
            fill={CHART_COLORS.exactHit}
            radius={[6, 6, 2, 2]}
            maxBarSize={20}
            fillOpacity={0.85}
            {...getChartAnimationProps(80)}
          />
          <Line
            type="monotone"
            dataKey="misses"
            name="Cache Misses"
            stroke={CHART_COLORS.miss}
            strokeWidth={2.25}
            strokeDasharray="4 3"
            dot={{ r: 3, fill: CHART_COLORS.miss }}
            activeDot={ACTIVE_DOT_STYLE}
            {...getChartAnimationProps(160)}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
});
