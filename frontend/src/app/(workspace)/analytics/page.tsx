'use client';

import React, { useMemo, useState, useTransition } from 'react';
import {
  useGetCacheStatsQuery,
  useInspectTelemetryItemQuery,
  TelemetryItem,
} from '@/store/cacheApi';
import { useAppSelector } from '@/store';
import { buildDateRangeQueryParams } from '@/store/dateRangeSlice';
import { PipelineFlowDiagram } from '@/components/dashboard/PipelineFlowDiagram';
import {
  CacheDistributionChart,
  CacheHitRateChart,
  CacheTrendChart,
  LatencyComparisonChart,
  LatencyPercentileChart,
  TokenConsumptionChart,
  TokenSavingsChart,
} from '@/components/charts';
import {
  TelemetryTraceModal,
  getBadgeLabel,
  getBadgeStyle,
} from '@/components/logs/TelemetryTraceModal';
import {
  Activity,
  BarChart3,
  Cpu,
  Database,
  Gauge,
  Layers,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { getLanguageLabel } from '@/lib/languages';
import { formatIstDate, formatIstTime } from '@/lib/dateTime';
import { formatLatencyMs } from '@/components/charts/chartTheme';

type AnalyticsTab = 'overview' | 'models' | 'activity' | 'all';

function formatCompact(n: number): string {
  return n.toLocaleString();
}

export default function AnalyticsPage() {
  const { selectedDays, appliedCustom } = useAppSelector((state) => state.dateRange);
  const [activeTab, setActiveTab] = useState<AnalyticsTab>('overview');
  const [activityFilter, setActivityFilter] = useState<'all' | 'hits' | 'miss' | 'fetch' | 'blocked'>('all');
  const [selectedActivity, setSelectedActivity] = useState<TelemetryItem | null>(null);
  const [isTabPending, startTabTransition] = useTransition();

  const { data: inspectedActivity, isFetching: inspectingActivity } = useInspectTelemetryItemQuery(
    selectedActivity?.id ?? '',
    { skip: !selectedActivity?.id },
  );
  const activeTrace = selectedActivity
    ? inspectedActivity && inspectedActivity.id === selectedActivity.id
      ? inspectedActivity
      : selectedActivity
    : null;

  const queryParams = useMemo(
    () => buildDateRangeQueryParams(selectedDays, appliedCustom),
    [selectedDays, appliedCustom],
  );

  const {
    data: stats,
    isLoading,
    isError,
  } = useGetCacheStatsQuery(queryParams, {
    pollingInterval: 30000,
    skipPollingIfUnfocused: true,
    refetchOnMountOrArgChange: 15,
  });

  const filteredModelUsage = useMemo(() => {
    // Include every model with recorded telemetry so token/request totals equal Overview & Logs exactly
    return (stats?.model_usage ?? []).filter((m) => (m.requests ?? 0) > 0);
  }, [stats?.model_usage]);

  const recentActivity: TelemetryItem[] = useMemo(
    () => stats?.recent_activity ?? [],
    [stats?.recent_activity],
  );
  const filteredActivity = useMemo(() => {
    if (activityFilter === 'all') return recentActivity;
    if (activityFilter === 'hits') {
      return recentActivity.filter(
        (item) => item.cache_status === 'exact_hit' || item.cache_status === 'semantic_hit',
      );
    }
    return recentActivity.filter((item) => item.cache_status === activityFilter);
  }, [recentActivity, activityFilter]);
  const maxActivityLatency = useMemo(
    () => Math.max(100, ...filteredActivity.map((item) => item.total_latency_ms ?? 0)),
    [filteredActivity],
  );
  const trends = useMemo(() => stats?.daily_trends ?? [], [stats?.daily_trends]);

  const tabs: Array<{ id: AnalyticsTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview & Trends', icon: <BarChart3 className="w-3.5 h-3.5" /> },
    { id: 'models', label: 'Models & Tokens', icon: <Cpu className="w-3.5 h-3.5" /> },
    { id: 'activity', label: 'Recent Activity', icon: <Database className="w-3.5 h-3.5" /> },
    { id: 'all', label: 'All Charts', icon: <Layers className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1
            className="text-2xl font-medium tracking-tight flex items-center gap-2"
            style={{ color: 'var(--foreground)' }}
          >
            <Activity className="w-5 h-5" style={{ color: 'var(--accent)' }} />
            Analytics &amp; Cache Performance
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
            Real-time cache efficiency, latency percentiles, token savings, and active model telemetry.
          </p>
        </div>
      </div>

      {/* 4-Column Balanced KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* KPI 1: Real Tokens Saved */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between transition-colors"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: 'var(--muted-foreground)' }}
            >
              Real Tokens Saved
            </span>
            <span
              className="w-7 h-7 rounded-lg flex items-center justify-center"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Zap className="w-3.5 h-3.5" />
            </span>
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {isLoading ? '—' : formatCompact(stats?.real_tokens_saved ?? 0)}
          </div>
          <div className="text-[11px] mt-1.5" style={{ color: 'var(--muted-foreground)' }}>
            In: {formatCompact(stats?.input_tokens_saved ?? 0)} · Out:{' '}
            {formatCompact(stats?.output_tokens_saved ?? 0)}
          </div>
        </div>

        {/* KPI 2: Cache Hit Rate */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between transition-colors"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: 'var(--muted-foreground)' }}
            >
              Cache Hit Rate
            </span>
            <span
              className="w-7 h-7 rounded-lg flex items-center justify-center"
              style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
            >
              <Database className="w-3.5 h-3.5" />
            </span>
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {isLoading ? '—' : `${(stats?.hit_rate_pct ?? 0).toFixed(1)}%`}
          </div>
          <div className="text-[11px] mt-1.5" style={{ color: 'var(--muted-foreground)' }}>
            {stats?.exact_hits ?? 0} exact · {stats?.semantic_hits ?? 0} semantic ·{' '}
            {stats?.cache_misses ?? 0} misses
          </div>
        </div>

        {/* KPI 3: Avg Hit Latency */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between transition-colors"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: 'var(--muted-foreground)' }}
            >
              Avg Hit Latency
            </span>
            <span
              className="w-7 h-7 rounded-lg flex items-center justify-center"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Gauge className="w-3.5 h-3.5" />
            </span>
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {isLoading ? '—' : formatLatencyMs(stats?.avg_hit_latency_ms ?? 0)}
          </div>
          <div className="text-[11px] mt-1.5" style={{ color: 'var(--muted-foreground)' }}>
            Exact: {formatLatencyMs(stats?.avg_exact_hit_latency_ms ?? 0)} · Miss:{' '}
            {formatLatencyMs(stats?.avg_miss_latency_ms ?? 0)}
          </div>
        </div>

        {/* KPI 4: LLM Calls Avoided */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between transition-colors"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-medium"
              style={{ color: 'var(--muted-foreground)' }}
            >
              LLM Calls Avoided
            </span>
            <span
              className="w-7 h-7 rounded-lg flex items-center justify-center"
              style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
            </span>
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {isLoading ? '—' : formatCompact(stats?.llm_calls_avoided ?? stats?.cache_hits ?? 0)}
          </div>
          <div className="text-[11px] mt-1.5" style={{ color: 'var(--muted-foreground)' }}>
            {formatCompact(stats?.total_requests ?? 0)} requests ·{' '}
            {formatCompact(stats?.total_entries_count ?? 0)} cached
          </div>
        </div>
      </div>

      {/* Segmented View Tabs */}
      <div
        className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl border"
        style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => startTabTransition(() => setActiveTab(tab.id))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer"
              style={
                active
                  ? { backgroundColor: 'var(--accent)', color: '#ffffff' }
                  : { color: 'var(--muted-foreground)' }
              }
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className={`space-y-4 transition-opacity duration-150 ${isTabPending ? 'opacity-75' : 'opacity-100'}`}>
      {/* Overview & Trends */}
      {(activeTab === 'overview' || activeTab === 'all') && (
        <div className="space-y-4">
          <PipelineFlowDiagram stats={stats} isLoading={isLoading} />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <CacheHitRateChart
              trends={trends}
              overallHitRatePct={stats?.hit_rate_pct}
              isLoading={isLoading}
              isError={isError}
            />
            <CacheTrendChart
              trends={trends}
              isLoading={isLoading}
              isError={isError}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7">
              <LatencyComparisonChart
                avgExactHitLatencyMs={stats?.avg_exact_hit_latency_ms ?? 0}
                avgSemanticHitLatencyMs={stats?.avg_semantic_hit_latency_ms}
                avgHitLatencyMs={stats?.avg_hit_latency_ms ?? 0}
                avgMissLatencyMs={stats?.avg_miss_latency_ms ?? 0}
                avgOverallLatencyMs={stats?.avg_overall_latency_ms}
                p50LatencyMs={stats?.p50_latency_ms}
                isLoading={isLoading}
                isError={isError}
              />
            </div>
            <div className="lg:col-span-5">
              <CacheDistributionChart
                exactHits={stats?.exact_hits ?? 0}
                semanticHits={stats?.semantic_hits ?? 0}
                misses={stats?.cache_misses ?? 0}
                blocked={stats?.blocked_requests ?? 0}
                fetchCount={stats?.fetch_requests ?? 0}
                totalRequests={stats?.total_requests ?? 0}
                hitRatePct={stats?.hit_rate_pct}
                isLoading={isLoading}
                isError={isError}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <LatencyPercentileChart
              p50All={stats?.p50_latency_ms ?? 0}
              p95All={stats?.p95_latency_ms ?? 0}
              p99All={stats?.p99_latency_ms ?? 0}
              p50Hit={stats?.p50_hit_latency_ms ?? 0}
              p95Hit={stats?.p95_hit_latency_ms ?? 0}
              p99Hit={stats?.p99_hit_latency_ms ?? 0}
              p50Miss={stats?.p50_miss_latency_ms ?? 0}
              p95Miss={stats?.p95_miss_latency_ms ?? 0}
              p99Miss={stats?.p99_miss_latency_ms ?? 0}
              isLoading={isLoading}
              isError={isError}
            />
            <TokenSavingsChart
              trends={trends}
              inputTokensSavedTotal={stats?.input_tokens_saved}
              outputTokensSavedTotal={stats?.output_tokens_saved}
              isLoading={isLoading}
              isError={isError}
            />
          </div>
        </div>
      )}

      {/* Models & Tokens (Full-width Token Split by Model) */}
      {(activeTab === 'models' || activeTab === 'all') && (
        <TokenConsumptionChart
          modelUsage={filteredModelUsage}
          isLoading={isLoading}
          isError={isError}
        />
      )}

      {/* Recent Activity */}
      {(activeTab === 'activity' || activeTab === 'all') && (
        <div
          className="rounded-xl border p-4"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3">
            <div>
              <h2
                className="text-sm font-semibold flex items-center gap-2"
                style={{ color: 'var(--foreground)' }}
              >
                <Database className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                Cache Telemetry &amp; Activity
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
                Click any execution record to inspect full semantic match &amp; latency trace
              </p>
            </div>
            <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 text-[11px]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'hits', label: 'Hits' },
                  { id: 'miss', label: 'Miss' },
                  { id: 'fetch', label: 'Fetch' },
                  { id: 'blocked', label: 'Blocked' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setActivityFilter(opt.id)}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                    activityFilter === opt.id
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {filteredActivity.length === 0 ? (
            <div
              className="py-8 text-center text-xs rounded-lg border border-dashed"
              style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
            >
              {isLoading ? 'Loading recent cache telemetry...' : 'No telemetry records match this filter.'}
            </div>
          ) : (
            <div className="custom-scrollbar max-h-[420px] overflow-y-auto space-y-2 pr-1">
              {filteredActivity.map((item) => {
                const badgeLabel = getBadgeLabel(item.cache_status);
                const badgeStyle = getBadgeStyle(item.cache_status);
                const isHit =
                  item.cache_status === 'exact_hit' || item.cache_status === 'semantic_hit';
                const latPct = Math.min(
                  100,
                  Math.max(4, Math.round(((item.total_latency_ms ?? 0) / maxActivityLatency) * 100)),
                );
                const dateLabel = item.created_at ? formatIstDate(item.created_at) : '';
                const timeLabel = item.created_at ? formatIstTime(item.created_at) : '';

                const reqKey = item.request_id ?? item.id;
                return (
                  <button
                    type="button"
                    key={reqKey}
                    onClick={() => setSelectedActivity(item)}
                    className="w-full text-left rounded-xl border px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 transition-colors hover:border-[var(--accent)]/45 hover:bg-[var(--muted)]/40 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--background)',
                      borderColor: 'var(--border)',
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full uppercase tracking-wide shrink-0"
                          style={badgeStyle}
                        >
                          {badgeLabel}
                        </span>
                        <span
                          className="text-[11px] font-mono shrink-0"
                          style={{ color: 'var(--muted-foreground)' }}
                        >
                          {reqKey.slice(0, 8)}
                        </span>
                        <span
                          className="text-xs font-medium truncate"
                          style={{ color: 'var(--foreground)' }}
                          title={item.query_preview}
                        >
                          {item.query_preview}
                        </span>
                      </div>
                      <div
                        className="text-[11px] mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5"
                        style={{ color: 'var(--muted-foreground)' }}
                      >
                        <span>Lang: {getLanguageLabel(item.detected_language || 'en')}</span>
                        <span className="font-mono">{item.model}</span>
                        <span>
                          {isHit
                            ? `0 used · +${formatCompact(item.tokens_saved)} saved`
                            : `${item.input_tokens} in · ${item.output_tokens} out`}
                        </span>
                        {dateLabel && <span>{dateLabel}</span>}
                        {timeLabel && <span>{timeLabel} IST</span>}
                      </div>
                    </div>

                    <div className="w-full sm:w-44 text-left sm:text-right shrink-0 space-y-1">
                      <div
                        className="text-xs font-mono font-semibold tabular-nums"
                        style={{ color: 'var(--foreground)' }}
                      >
                        {isHit
                          ? `${formatLatencyMs(item.cache_lookup_latency_ms)} hit`
                          : formatLatencyMs(item.total_latency_ms)}
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${latPct}%`,
                            backgroundColor: isHit ? 'var(--chart-exact)' : 'var(--chart-miss)',
                          }}
                        />
                      </div>
                      <div
                        className="text-[10.5px] font-mono tabular-nums"
                        style={{
                          color: item.tokens_saved > 0 ? 'var(--hit-text)' : 'var(--muted-foreground)',
                        }}
                      >
                        {item.tokens_saved > 0
                          ? `+${formatCompact(item.tokens_saved)} tok saved`
                          : 'Click to inspect trace'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      </div>

      <TelemetryTraceModal
        activeLog={activeTrace}
        inspecting={inspectingActivity}
        onClose={() => setSelectedActivity(null)}
      />
    </div>
  );
}
