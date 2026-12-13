'use client';

import React, { useDeferredValue, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  ModelUsageStat,
  useGetCacheStatsQuery,
  useGetModelsQuery,
} from '@/store/cacheApi';
import { useAppSelector } from '@/store';
import { buildDateRangeQueryParams } from '@/store/dateRangeSlice';
import {
  Activity,
  ArrowUpRight,
  Cpu,
  Link2,
  PieChart as PieChartIcon,
  Search,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import {
  CHART_COLORS,
  formatLatencyMs,
  getChartAnimationProps,
} from '@/components/charts/chartTheme';
import { setPlaygroundModelPreset } from '@/lib/preferences';

const MODEL_RING_PALETTE = [
  CHART_COLORS.exactHit,
  CHART_COLORS.input,
  CHART_COLORS.output,
  CHART_COLORS.savings,
  CHART_COLORS.semanticHit,
  CHART_COLORS.miss,
  '#06B6D4',
  '#8B5CF6',
  '#F59E0B',
  '#EC4899',
  '#10B981',
];

function MiniHitRing({ pct }: { pct: number }) {
  const clamped = Math.min(100, Math.max(0, pct));
  const r = 7.5;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" className="shrink-0 -rotate-90" aria-hidden="true">
      <circle cx="9" cy="9" r={r} fill="none" stroke="var(--border)" strokeWidth="2.2" />
      <circle
        cx="9"
        cy="9"
        r={r}
        fill="none"
        stroke={clamped >= 40 ? 'var(--chart-exact)' : 'var(--chart-semantic)'}
        strokeWidth="2.2"
        strokeDasharray={c}
        strokeDashoffset={offset}
        strokeLinecap="round"
      />
    </svg>
  );
}

type ModelSortKey =
  | 'requests'
  | 'total_tokens'
  | 'hitRate'
  | 'tokens_saved'
  | 'avg_latency_ms';

export default function ModelsPage() {
  const router = useRouter();
  const { selectedDays, appliedCustom } = useAppSelector((state) => state.dateRange);
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<ModelSortKey>('requests');
  const [hoveredModelKey, setHoveredModelKey] = useState<string | null>(null);
  const deferredSearch = useDeferredValue(search);
  const [, startTransition] = useTransition();

  const {
    data: models = [],
    isLoading: modelsLoading,
  } = useGetModelsQuery();

  const queryParams = useMemo(
    () => buildDateRangeQueryParams(selectedDays, appliedCustom),
    [selectedDays, appliedCustom],
  );

  const {
    data: stats,
    isLoading: statsLoading,
  } = useGetCacheStatsQuery(queryParams, {
    pollingInterval: 30000,
    skipPollingIfUnfocused: true,
    refetchOnMountOrArgChange: 15,
  });

  const usageByModel = useMemo(() => {
    const map: Record<string, ModelUsageStat> = {};
    for (const item of stats?.model_usage ?? []) {
      map[`${item.provider}:${item.model}`] = item;
    }
    return map;
  }, [stats?.model_usage]);

  const mergedModels = useMemo(() => {
    return models.map((m) => {
      const usage = usageByModel[`${m.provider}:${m.id}`];
      const requests = usage?.requests ?? 0;
      const hits = usage?.hits ?? 0;
      const hitRate = requests > 0 ? Math.round((hits / requests) * 100) : 0;
      const input_tokens = usage?.input_tokens ?? 0;
      const output_tokens = usage?.output_tokens ?? 0;
      return {
        ...m,
        requests,
        hits,
        misses: usage?.misses ?? 0,
        hitRate,
        input_tokens,
        output_tokens,
        total_tokens: input_tokens + output_tokens,
        tokens_saved: usage?.tokens_saved ?? 0,
        avg_latency_ms: usage?.avg_latency_ms ?? 0,
      };
    });
  }, [models, usageByModel]);

  const activeUsedModels = useMemo(
    () => mergedModels.filter((m) => m.requests > 0),
    [mergedModels]
  );

  const mostUsedModel = useMemo(() => {
    if (!activeUsedModels.length) return '—';
    const sorted = [...activeUsedModels].sort((a, b) => b.requests - a.requests);
    return sorted[0].name;
  }, [activeUsedModels]);

  const totalTokensConsumed =
    (stats?.total_input_tokens ?? 0) + (stats?.total_output_tokens ?? 0);

  const providersList = useMemo(
    () => ['all', ...Array.from(new Set(models.map((m) => m.provider)))],
    [models]
  );

  const filteredModels = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const filtered = mergedModels.filter((m) => {
      if (providerFilter !== 'all' && m.provider !== providerFilter) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q)
      );
    });

    return [...filtered].sort((a, b) => {
      const diff = b[sortKey] - a[sortKey];
      if (diff !== 0) return diff;
      return b.total_tokens - a.total_tokens || a.name.localeCompare(b.name);
    });
  }, [mergedModels, providerFilter, deferredSearch, sortKey]);

  const handleTryInPlayground = (provider: string, modelId: string) => {
    setPlaygroundModelPreset(provider, modelId);
    router.push('/playground');
  };

  const loading = modelsLoading || statsLoading;

  const modelTokenRing = useMemo(() => {
    // Assign stable bright colors by token volume rank so slice colors don't jump when sorting
    const tokenOrder = [...filteredModels].sort(
      (a, b) => b.total_tokens - a.total_tokens || b.requests - a.requests,
    );
    const colorByKey = new Map<string, string>();
    tokenOrder.forEach((m, idx) => {
      const key = `${m.provider}:${m.id}`;
      colorByKey.set(
        key,
        m.total_tokens > 0
          ? MODEL_RING_PALETTE[idx % MODEL_RING_PALETTE.length]
          : 'var(--border)',
      );
    });

    const grandTotal = filteredModels.reduce((acc, m) => acc + m.total_tokens, 0);
    const totalRequests = filteredModels.reduce((acc, m) => acc + m.requests, 0);
    const totalSaved = filteredModels.reduce((acc, m) => acc + m.tokens_saved, 0);

    const allRows = filteredModels.map((m) => {
      const key = `${m.provider}:${m.id}`;
      return {
        ...m,
        key,
        tokens: m.total_tokens,
        color: colorByKey.get(key) ?? 'var(--border)',
        sharePct: grandTotal > 0 ? Number(((m.total_tokens / grandTotal) * 100).toFixed(1)) : 0,
      };
    });

    const slices = [...allRows]
      .filter((item) => item.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens);

    return {
      allRows,
      slices,
      grandTotal,
      totalRequests,
      totalSaved,
    };
  }, [filteredModels]);

  const focusedRingSlice = useMemo(() => {
    if (!hoveredModelKey) return null;
    return modelTokenRing.allRows.find((r) => r.key === hoveredModelKey) ?? null;
  }, [hoveredModelKey, modelTokenRing.allRows]);

  const sortOptions: Array<{ key: ModelSortKey; label: string }> = [
    { key: 'requests', label: 'Requests' },
    { key: 'total_tokens', label: 'Tokens' },
    { key: 'hitRate', label: 'Hit Rate' },
    { key: 'tokens_saved', label: 'Saved' },
    { key: 'avg_latency_ms', label: 'Latency' },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1
            className="text-2xl font-medium tracking-tight flex items-center gap-2"
            style={{ color: 'var(--foreground)' }}
          >
            <Cpu className="w-5 h-5" style={{ color: 'var(--accent)' }} />
            Model Management
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
            Unified configured model roster with 360° total token share, request counts, hit rates, and latency.
          </p>
        </div>
      </div>

      {/* Balanced 4-Column KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Configured Models
            </span>
            <Cpu className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {loading ? '—' : models.length}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            {activeUsedModels.length} with recorded requests
          </div>
        </div>

        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Total Requests
            </span>
            <Activity className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {loading ? '—' : (stats?.total_requests ?? 0).toLocaleString()}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            {stats?.cache_hits ?? 0} hits · {stats?.cache_misses ?? 0} misses
            {(stats?.fetch_requests ?? 0) > 0 ? ` · ${stats?.fetch_requests} fetch` : ''}
            {(stats?.blocked_requests ?? 0) > 0 ? ` · ${stats?.blocked_requests} blocked` : ''}
            {(() => {
              const accounted =
                (stats?.cache_hits ?? 0) +
                (stats?.cache_misses ?? 0) +
                (stats?.fetch_requests ?? 0) +
                (stats?.blocked_requests ?? 0);
              const errCount = Math.max(0, (stats?.total_requests ?? 0) - accounted);
              return errCount > 0 ? ` · ${errCount} error` : '';
            })()}
          </div>
        </div>

        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Most Used Model
            </span>
            <Zap className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          </div>
          <div
            className="text-lg font-medium mt-2 truncate"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
            title={mostUsedModel}
          >
            {loading ? '—' : mostUsedModel}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            By total request volume
          </div>
        </div>

        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Tokens Consumed
            </span>
            <Link2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {loading ? '—' : totalTokensConsumed.toLocaleString()}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            In: {(stats?.total_input_tokens ?? 0).toLocaleString()} · Out:{' '}
            {(stats?.total_output_tokens ?? 0).toLocaleString()}
          </div>
        </div>
      </div>

      {/* Unified Configured Models Section: Search + Filter + 360° Combined Circle + Per-Model Roster (No Duplicate Table) */}
      <div className="space-y-3">
        <div
          className="rounded-xl border p-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-3 flex-1">
            <h2
              className="text-sm font-medium flex items-center gap-2 shrink-0"
              style={{ color: 'var(--foreground)' }}
            >
              <Sparkles className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              Configured Models ({filteredModels.length})
            </h2>
            <div className="relative flex-1 max-w-xs">
              <Search
                className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5"
                style={{ color: 'var(--muted-foreground)' }}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter models..."
                className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                style={{
                  backgroundColor: 'var(--background)',
                  borderColor: 'var(--border)',
                  color: 'var(--foreground)',
                }}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--muted)]"
                  style={{ color: 'var(--muted-foreground)' }}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Provider Filter Pills */}
            <div
              className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg border"
              style={{ backgroundColor: 'var(--background)', borderColor: 'var(--border)' }}
            >
              {providersList.map((prov) => (
                <button
                  key={prov}
                  type="button"
                  onClick={() => startTransition(() => setProviderFilter(prov))}
                  className="px-2.5 py-1 rounded-md text-[11px] font-medium capitalize transition cursor-pointer"
                  style={
                    providerFilter === prov
                      ? { backgroundColor: 'var(--accent)', color: 'var(--accent-foreground)' }
                      : { color: 'var(--muted-foreground)' }
                  }
                >
                  {prov}
                </button>
              ))}
            </div>

            {/* Sort Switcher */}
            <div
              className="inline-flex items-center gap-1 p-1 rounded-lg border"
              style={{ backgroundColor: 'var(--background)', borderColor: 'var(--border)' }}
            >
              {sortOptions.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setSortKey(opt.key)}
                  className="px-2 py-1 rounded-md text-[10.5px] font-medium transition cursor-pointer"
                  style={
                    sortKey === opt.key
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { color: 'var(--muted-foreground)' }
                  }
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Complete 360° Circle Combining All Configured Models + Rich Per-Model Breakdown with Requests */}
        <div
          className="rounded-xl border p-4 sm:p-5"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-[var(--border)]">
            <div className="flex items-center gap-2">
              <PieChartIcon className="h-4 w-4 text-[var(--accent)]" />
              <div>
                <h3 className="text-sm font-semibold text-[var(--foreground)]">
                  Combined Model Tokens &amp; Request Breakdown
                </h3>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Across {filteredModels.length} configured models — hover any slice or model to inspect requests, hit rate, and latency
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
              <span
                className="rounded-full px-2.5 py-0.5 font-semibold"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {modelTokenRing.totalRequests.toLocaleString()} Reqs
              </span>
              <span
                className="rounded-full px-2.5 py-0.5 font-semibold"
                style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}
              >
                {modelTokenRing.slices.length}/{filteredModels.length} Active
              </span>
              {modelTokenRing.totalSaved > 0 && (
                <span
                  className="rounded-full px-2.5 py-0.5 font-semibold"
                  style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
                >
                  +{modelTokenRing.totalSaved.toLocaleString()} saved
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 items-center gap-5 lg:grid-cols-12">
            {/* Left: Complete 360° Circle (center stays strictly z-0 below tooltip z-50) */}
            <div className="relative h-64 lg:col-span-4">
              {modelTokenRing.grandTotal > 0 ? (
                <>
                  <div className="pointer-events-none absolute inset-0 z-0 flex flex-col items-center justify-center px-6 text-center">
                    <span
                      className="text-xl font-extrabold tracking-tight tabular-nums"
                      style={{ color: 'var(--stat-number, var(--foreground))' }}
                    >
                      {(focusedRingSlice ? focusedRingSlice.tokens : modelTokenRing.grandTotal).toLocaleString()}
                    </span>
                    <span className="mt-0.5 max-w-[140px] truncate text-[11px] font-semibold text-[var(--foreground)]">
                      {focusedRingSlice ? focusedRingSlice.name : 'Total Tokens'}
                    </span>
                    <span className="text-[10.5px] font-mono text-[var(--muted-foreground)] tabular-nums">
                      {focusedRingSlice
                        ? `${focusedRingSlice.requests.toLocaleString()} reqs · ${focusedRingSlice.sharePct}%`
                        : `${modelTokenRing.totalRequests.toLocaleString()} reqs total`}
                    </span>
                  </div>
                  <div className="relative z-10 h-full w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={modelTokenRing.slices}
                          dataKey="tokens"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius="60%"
                          outerRadius="88%"
                          paddingAngle={modelTokenRing.slices.length > 1 ? 2.5 : 0}
                          cornerRadius={6}
                          stroke="var(--card)"
                          strokeWidth={2}
                          startAngle={90}
                          endAngle={-270}
                          onMouseEnter={(_, idx) => {
                            const target = modelTokenRing.slices[idx];
                            if (target) setHoveredModelKey(target.key);
                          }}
                          onMouseLeave={() => setHoveredModelKey(null)}
                          {...getChartAnimationProps(0)}
                        >
                          {modelTokenRing.slices.map((slice) => {
                            const dimmed =
                              hoveredModelKey !== null && hoveredModelKey !== slice.key;
                            return (
                              <Cell
                                key={slice.key}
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
                            const row = payload[0]?.payload as (typeof modelTokenRing.slices)[number] | undefined;
                            if (!row) return null;
                            return (
                              <div
                                className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 text-xs shadow-lg space-y-1.5"
                                style={{ color: 'var(--foreground)' }}
                              >
                                <div className="flex items-center justify-between gap-3">
                                  <span className="font-semibold">{row.name}</span>
                                  <span className="rounded bg-[var(--muted)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--muted-foreground)]">
                                    {row.provider}
                                  </span>
                                </div>
                                <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-[var(--border)] pt-1 font-mono text-[11px]">
                                  <span className="text-[var(--muted-foreground)]">Requests:</span>
                                  <span className="text-right font-semibold">{row.requests.toLocaleString()}</span>
                                  <span className="text-[var(--muted-foreground)]">Hit Rate:</span>
                                  <span className="text-right font-semibold" style={{ color: 'var(--hit-text)' }}>
                                    {row.hitRate}%
                                  </span>
                                  <span className="text-[var(--muted-foreground)]">Total Tokens:</span>
                                  <span className="text-right font-semibold">
                                    {row.tokens.toLocaleString()} ({row.sharePct}%)
                                  </span>
                                  <span className="text-[var(--muted-foreground)]">Cache Saved:</span>
                                  <span className="text-right font-semibold" style={{ color: 'var(--hit-text)' }}>
                                    +{row.tokens_saved.toLocaleString()}
                                  </span>
                                  <span className="text-[var(--muted-foreground)]">Avg Latency:</span>
                                  <span className="text-right">
                                    {row.avg_latency_ms > 0 ? formatLatencyMs(row.avg_latency_ms) : '—'}
                                  </span>
                                </div>
                              </div>
                            );
                          }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </>
              ) : (
                <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] text-center">
                  <span className="text-xs font-medium text-[var(--muted-foreground)]">
                    No token usage recorded for this filter yet
                  </span>
                </div>
              )}
            </div>

            {/* Right: Unified Per-Model Cards (Requests, Hit Rate, Tokens, Saved, Latency & Try ↗) */}
            <div className="custom-scrollbar max-h-[340px] space-y-2 overflow-y-auto pr-1 lg:col-span-8">
              {modelTokenRing.allRows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border)] py-10 text-center text-xs text-[var(--muted-foreground)]">
                  No configured models match your current filter.
                </div>
              ) : (
                modelTokenRing.allRows.map((item) => {
                  const isFocused = hoveredModelKey === item.key;
                  const speedTone =
                    item.avg_latency_ms === 0
                      ? { bg: 'var(--muted)', text: 'var(--muted-foreground)' }
                      : item.avg_latency_ms < 1200
                        ? { bg: 'var(--hit-bg)', text: 'var(--hit-text)' }
                        : item.avg_latency_ms < 3500
                          ? { bg: 'var(--accent-soft)', text: 'var(--accent)' }
                          : { bg: 'var(--miss-bg)', text: 'var(--miss-text)' };

                  return (
                    <div
                      key={`ring-row-${item.key}`}
                      onMouseEnter={() => setHoveredModelKey(item.key)}
                      onMouseLeave={() => setHoveredModelKey(null)}
                      className={`rounded-xl border px-3.5 py-2.5 transition-colors ${
                        isFocused
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/45'
                          : 'border-[var(--border)] bg-[var(--background)]/75 hover:bg-[var(--muted)]/45'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        {/* Model identity */}
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: item.color }}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-semibold text-[var(--foreground)]">
                                {item.name}
                              </span>
                              <span className="rounded bg-[var(--muted)] px-1.5 py-0.5 text-[9.5px] font-semibold uppercase text-[var(--muted-foreground)]">
                                {item.provider}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Requests + Hit Rate + Latency + Action */}
                        <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] tabular-nums">
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold"
                            style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}
                            title="Actual requests handled by this model"
                          >
                            <span>{item.requests.toLocaleString()}</span>
                            <span className="font-sans text-[10px] font-normal text-[var(--muted-foreground)]">
                              reqs
                            </span>
                          </span>

                          {item.requests > 0 ? (
                            <span className="inline-flex items-center gap-1">
                              <MiniHitRing pct={item.hitRate} />
                              <span
                                className="rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold"
                                style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
                              >
                                {item.hitRate}%
                              </span>
                            </span>
                          ) : (
                            <span className="text-[10.5px] text-[var(--muted-foreground)]">0% hit</span>
                          )}

                          <span
                            className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                            style={{ backgroundColor: speedTone.bg, color: speedTone.text }}
                          >
                            {item.avg_latency_ms > 0 ? formatLatencyMs(item.avg_latency_ms) : '—'}
                          </span>

                          <button
                            type="button"
                            onClick={() => handleTryInPlayground(item.provider, item.id)}
                            aria-label={`Try ${item.name} in Playground`}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--accent-soft)] px-2 py-0.5 font-sans text-[10.5px] font-medium text-[var(--accent)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-foreground)] cursor-pointer"
                          >
                            <span>Try</span>
                            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {/* Proportional Token Share Bar + Detailed Token Counts */}
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                        <div className="h-1.5 min-w-[100px] flex-1 overflow-hidden rounded-full bg-[var(--muted)]">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${item.tokens > 0 ? Math.max(2, item.sharePct) : 0}%`,
                              backgroundColor: item.color,
                            }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums">
                          <span className="font-semibold text-[var(--foreground)]">
                            {item.tokens.toLocaleString()} tok ({item.sharePct}%)
                          </span>
                          <span className="text-[var(--muted-foreground)]">
                            In {item.input_tokens.toLocaleString()} · Out{' '}
                            {item.output_tokens.toLocaleString()}
                          </span>
                          {item.tokens_saved > 0 && (
                            <span className="font-semibold" style={{ color: 'var(--hit-text)' }}>
                              +{item.tokens_saved.toLocaleString()} saved
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
