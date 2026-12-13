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
import { Zap } from 'lucide-react';
import { DailyTrendPoint } from '@/store/cacheApi';
import { ChartContainer } from '@/components/charts/ChartContainer';
import {
  AXIS_TICK_STYLE,
  CHART_COLORS,
  formatCompactNumber,
  formatShortDate,
  getChartAnimationProps,
  GRID_PROPS,
} from '@/components/charts/chartTheme';
import { ChartLegend } from '@/components/analytics/ChartLegend';
import { ChartTooltip } from '@/components/analytics/ChartTooltip';

export interface TokenSavingsChartProps {
  trends: DailyTrendPoint[];
  inputTokensSavedTotal?: number;
  outputTokensSavedTotal?: number;
  isLoading?: boolean;
  isError?: boolean;
}

export const TokenSavingsChart = memo(function TokenSavingsChart({
  trends,
  inputTokensSavedTotal,
  outputTokensSavedTotal,
  isLoading = false,
  isError = false,
}: TokenSavingsChartProps) {
  const { series, totalInput, totalOutput, totalSaved } = useMemo(() => {
    let runningTotal = 0;
    const rows = trends.map((row) => {
      const inp = row.input_tokens_saved ?? 0;
      const out = row.output_tokens_saved ?? 0;
      const dayTotal = row.tokens_saved ?? inp + out;
      runningTotal += dayTotal;
      return {
        ...row,
        inputSaved: inp,
        outputSaved: out,
        cumulativeSaved: runningTotal,
      };
    });

    const inSum =
      inputTokensSavedTotal ??
      rows.reduce((acc, row) => acc + row.inputSaved, 0);
    const outSum =
      outputTokensSavedTotal ??
      rows.reduce((acc, row) => acc + row.outputSaved, 0);

    return {
      series: rows,
      totalInput: inSum,
      totalOutput: outSum,
      totalSaved: inSum + outSum,
    };
  }, [trends, inputTokensSavedTotal, outputTokensSavedTotal]);

  const inputPct = totalSaved > 0 ? Math.round((totalInput / totalSaved) * 100) : 0;
  const outputPct = totalSaved > 0 ? 100 - inputPct : 0;

  return (
    <ChartContainer
      title="Token Savings Cumulative Wave"
      description="Cumulative token savings growth paired with daily Input vs Output split ribbon"
      icon={<Zap className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={series.length === 0}
      emptyTitle="No token savings history"
      emptyMessage="Token savings waves appear once cached hits are recorded."
      heightClass="h-64"
      badge={
        totalSaved > 0 ? (
          <span
            className="rounded-full px-2.5 py-1 text-[11px] font-bold tabular-nums"
            style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
          >
            {formatCompactNumber(totalSaved)} Total Saved
          </span>
        ) : undefined
      }
      legend={
        <ChartLegend
          items={[
            {
              label: 'Cumulative Total',
              color: CHART_COLORS.savings,
              value: formatCompactNumber(totalSaved),
            },
            {
              label: 'Daily Input Saved',
              color: CHART_COLORS.input,
              value: `${inputPct}%`,
            },
            {
              label: 'Daily Output Saved',
              color: CHART_COLORS.output,
              value: `${outputPct}%`,
            },
          ]}
        />
      }
    >
      <div className="flex h-full flex-col gap-3">
        {/* Top: Dual-Tone Input vs Output Split Meter (No 180° Arc) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
            <span style={{ color: CHART_COLORS.input }}>
              Input {formatCompactNumber(totalInput)} ({inputPct}%)
            </span>
            <span style={{ color: CHART_COLORS.output }}>
              Output {formatCompactNumber(totalOutput)} ({outputPct}%)
            </span>
          </div>
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--muted)]">
            <div
              className="h-full transition-all duration-500"
              style={{ width: `${inputPct}%`, backgroundColor: CHART_COLORS.input }}
            />
            <div
              className="h-full transition-all duration-500"
              style={{ width: `${outputPct}%`, backgroundColor: CHART_COLORS.output }}
            />
          </div>
        </div>

        {/* Main: Cumulative Growth Wave + Daily Input/Output Waves */}
        <div className="min-h-0 flex-1">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series} margin={{ top: 6, right: 8, left: -10, bottom: 0 }}>
              <defs>
                <linearGradient id="cumSavGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS.savings} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={CHART_COLORS.savings} stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="dayInGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS.input} stopOpacity={0.42} />
                  <stop offset="100%" stopColor={CHART_COLORS.input} stopOpacity={0.04} />
                </linearGradient>
                <linearGradient id="dayOutGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS.output} stopOpacity={0.42} />
                  <stop offset="100%" stopColor={CHART_COLORS.output} stopOpacity={0.04} />
                </linearGradient>
              </defs>
              <CartesianGrid {...GRID_PROPS} />
              <XAxis
                dataKey="date"
                tickFormatter={formatShortDate}
                minTickGap={24}
                tickMargin={6}
                tick={AXIS_TICK_STYLE}
                axisLine={{ stroke: 'var(--border)' }}
                tickLine={false}
              />
              <YAxis
                tick={AXIS_TICK_STYLE}
                tickFormatter={formatCompactNumber}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                content={({ active, payload, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={payload}
                    label={label}
                    valueFormatter={(val) => `${val.toLocaleString()} tokens`}
                    footerRenderer={(items) => {
                      const row = items[0]?.payload as (typeof series)[number] | undefined;
                      if (!row) return null;
                      return (
                        <div className="flex items-center justify-between font-medium">
                          <span>Day Total</span>
                          <span className="font-mono">{row.tokens_saved.toLocaleString()} tokens</span>
                        </div>
                      );
                    }}
                  />
                )}
              />
              <Area
                type="monotone"
                dataKey="cumulativeSaved"
                name="Cumulative Saved"
                stroke={CHART_COLORS.savings}
                strokeWidth={2.2}
                strokeDasharray="4 3"
                fill="url(#cumSavGrad)"
                {...getChartAnimationProps(0)}
              />
              <Area
                type="monotone"
                dataKey="inputSaved"
                name="Daily Input Saved"
                stroke={CHART_COLORS.input}
                strokeWidth={2}
                fill="url(#dayInGrad)"
                {...getChartAnimationProps(80)}
              />
              <Area
                type="monotone"
                dataKey="outputSaved"
                name="Daily Output Saved"
                stroke={CHART_COLORS.output}
                strokeWidth={2}
                fill="url(#dayOutGrad)"
                {...getChartAnimationProps(140)}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </ChartContainer>
  );
});
