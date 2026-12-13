'use client';

import React, { memo, useMemo, useState } from 'react';
import { Cpu } from 'lucide-react';
import { ModelUsageStat } from '@/store/cacheApi';
import { ChartContainer } from '@/components/charts/ChartContainer';
import {
  CHART_COLORS,
  formatCompactNumber,
  formatModelShortName,
} from '@/components/charts/chartTheme';
import { ChartLegend } from '@/components/analytics/ChartLegend';

export interface TokenConsumptionChartProps {
  modelUsage: ModelUsageStat[];
  isLoading?: boolean;
  isError?: boolean;
}

export const TokenConsumptionChart = memo(function TokenConsumptionChart({
  modelUsage,
  isLoading = false,
  isError = false,
}: TokenConsumptionChartProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const rows = useMemo(() => {
    const mapped = modelUsage
      .map((m) => {
        const input = m.input_tokens ?? 0;
        const output = m.output_tokens ?? 0;
        const saved = m.tokens_saved ?? 0;
        const footprint = input + output + saved;
        return {
          ...m,
          key: `${m.provider}:${m.model}`,
          shortModel: formatModelShortName(m.model),
          input,
          output,
          saved,
          footprint,
        };
      })
      .sort((a, b) => b.footprint - a.footprint)
      .slice(0, 7);

    const maxFootprint = Math.max(1, ...mapped.map((r) => r.footprint));
    return mapped.map((r) => ({
      ...r,
      scalePct: Math.max(14, Math.round((r.footprint / maxFootprint) * 100)),
      inPct: r.footprint > 0 ? (r.input / r.footprint) * 100 : 0,
      outPct: r.footprint > 0 ? (r.output / r.footprint) * 100 : 0,
      savPct: r.footprint > 0 ? (r.saved / r.footprint) * 100 : 0,
    }));
  }, [modelUsage]);

  return (
    <ChartContainer
      title="Per-Model Token Footprint"
      description="Proportional Input, Output, and Cache-Saved token ribbons per active model"
      icon={<Cpu className="h-4 w-4" />}
      isLoading={isLoading}
      isError={isError}
      isEmpty={rows.length === 0}
      emptyTitle="No model token usage recorded"
      emptyMessage="Send chat prompts using any configured LLM provider to inspect per-model token footprints."
      heightClass="h-64"
      legend={
        <ChartLegend
          items={[
            { label: 'Input', color: CHART_COLORS.input },
            { label: 'Output', color: CHART_COLORS.output },
            { label: 'Saved by Cache', color: CHART_COLORS.exactHit },
          ]}
        />
      }
    >
      <div className="custom-scrollbar flex h-full flex-col justify-start gap-3 overflow-y-auto pr-1">
        {rows.map((row) => {
          const dimmed = hoveredKey !== null && hoveredKey !== row.key;
          return (
            <div
              key={row.key}
              onMouseEnter={() => setHoveredKey(row.key)}
              onMouseLeave={() => setHoveredKey(null)}
              className={`space-y-1 transition-opacity duration-150 ${
                dimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-semibold text-[var(--foreground)]">
                    {row.shortModel}
                  </span>
                  <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--muted)]/60 px-1.5 py-0.5 text-[10px] font-medium uppercase text-[var(--muted-foreground)]">
                    {row.provider}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="text-[var(--muted-foreground)]">
                    {formatCompactNumber(row.input + row.output)} used
                  </span>
                  {row.saved > 0 && (
                    <span className="font-semibold" style={{ color: 'var(--hit-text)' }}>
                      +{formatCompactNumber(row.saved)} saved
                    </span>
                  )}
                </div>
              </div>

              <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--muted)]/70">
                <div
                  className="flex h-full overflow-hidden rounded-full transition-[width] duration-700 ease-out"
                  style={{ width: `${row.scalePct}%` }}
                >
                  {row.input > 0 && (
                    <div
                      style={{ width: `${row.inPct}%`, backgroundColor: CHART_COLORS.input }}
                      title={`Input: ${row.input.toLocaleString()} tokens`}
                    />
                  )}
                  {row.output > 0 && (
                    <div
                      style={{ width: `${row.outPct}%`, backgroundColor: CHART_COLORS.output }}
                      title={`Output: ${row.output.toLocaleString()} tokens`}
                    />
                  )}
                  {row.saved > 0 && (
                    <div
                      style={{ width: `${row.savPct}%`, backgroundColor: CHART_COLORS.exactHit }}
                      title={`Saved by Cache: ${row.saved.toLocaleString()} tokens`}
                    />
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </ChartContainer>
  );
});
