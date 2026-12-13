'use client';

import React, { useDeferredValue, useEffect, useMemo, useState, useTransition } from 'react';
import {
  TelemetryItem,
  useGetCacheStatsQuery,
  useInspectTelemetryItemQuery,
} from '@/store/cacheApi';
import { useAppSelector } from '@/store';
import { buildDateRangeQueryParams } from '@/store/dateRangeSlice';
import {
  Activity,
  BarChart3,
  Clock,
  Download,
  ScrollText,
  Search,
  X,
  Zap,
} from 'lucide-react';
import {
  LatencyDistributionChart,
  RequestVolumeChart,
} from '@/components/charts';
import { formatLatencyMs, formatModelShortName } from '@/components/charts/chartTheme';
import { formatIstDate, formatIstTime } from '@/lib/dateTime';
import {
  TelemetryTraceModal,
  getBadgeLabel,
  getBadgeStyle,
} from '@/components/logs/TelemetryTraceModal';

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'exact_hit', label: 'Exact Hit' },
  { id: 'semantic_hit', label: 'Semantic Hit' },
  { id: 'miss', label: 'Miss' },
  { id: 'fetch', label: 'Fetch' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'error', label: 'Error' },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]['id'];

function formatCompactLatency(ms: number): string {
  if (!Number.isFinite(ms)) return '0ms';
  const abs = Math.abs(ms);
  if (abs >= 60_000) {
    const mins = Math.floor(ms / 60_000);
    const secs = ((ms % 60_000) / 1000).toFixed(1);
    return `${mins}m ${secs}s`;
  }
  if (abs >= 1000) {
    return `${(ms / 1000).toFixed(2)}s`;
  }
  return `${Math.round(ms)}ms`;
}

export default function LogsPage() {
  const { selectedDays, appliedCustom } = useAppSelector((state) => state.dateRange);
  const queryParams = useMemo(
    () => ({
      activity_limit: 5000,
      ...(buildDateRangeQueryParams(selectedDays, appliedCustom) ?? {}),
    }),
    [selectedDays, appliedCustom],
  );
  const { data: stats, isLoading, isError } = useGetCacheStatsQuery(
    queryParams,
    { pollingInterval: 30000, skipPollingIfUnfocused: true, refetchOnMountOrArgChange: 15 }
  );
  const [showCharts, setShowCharts] = useState(true);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [visibleCount, setVisibleCount] = useState(50);
  const [, startTransition] = useTransition();
  const [selectedLog, setSelectedLog] = useState<TelemetryItem | null>(null);

  const { data: inspectedLog, isFetching: inspecting } = useInspectTelemetryItemQuery(
    selectedLog?.id ?? '',
    { skip: !selectedLog?.id }
  );
  const activeLog = selectedLog
    ? inspectedLog && inspectedLog.id === selectedLog.id
      ? inspectedLog
      : selectedLog
    : null;

  const rawActivity = useMemo(
    () => stats?.recent_activity ?? [],
    [stats?.recent_activity]
  );
  const trends = useMemo(() => stats?.daily_trends ?? [], [stats?.daily_trends]);
  const latencyBuckets = useMemo(() => stats?.latency_buckets ?? [], [stats?.latency_buckets]);

  useEffect(() => {
    setVisibleCount(50);
  }, [deferredSearch, statusFilter]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: rawActivity.length };
    for (const item of rawActivity) {
      counts[item.cache_status] = (counts[item.cache_status] ?? 0) + 1;
    }
    return counts;
  }, [rawActivity]);

  const logs = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return rawActivity.filter((item) => {
      if (statusFilter !== 'all' && item.cache_status !== statusFilter) return false;
      if (!q) return true;
      const reqId = (item.request_id || `req-${item.id.slice(0, 8)}`).toLowerCase();
      return (
        item.query_preview.toLowerCase().includes(q) ||
        reqId.includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.matched_query ?? '').toLowerCase().includes(q) ||
        item.model.toLowerCase().includes(q)
      );
    });
  }, [rawActivity, deferredSearch, statusFilter]);

  const visibleLogs = useMemo(() => logs.slice(0, visibleCount), [logs, visibleCount]);

  const summary = useMemo(() => {
    const isUnfiltered = statusFilter === 'all' && deferredSearch.trim().length === 0;
    const total = isUnfiltered && stats ? stats.total_requests : logs.length;
    const hits =
      isUnfiltered && stats
        ? stats.cache_hits
        : logs.filter((i) => i.cache_status === 'exact_hit' || i.cache_status === 'semantic_hit').length;
    const misses =
      isUnfiltered && stats
        ? stats.cache_misses
        : logs.filter((i) => i.cache_status === 'miss').length;
    const fetches =
      isUnfiltered && stats
        ? stats.fetch_requests ?? 0
        : logs.filter((i) => i.cache_status === 'fetch').length;
    const blocked =
      isUnfiltered && stats
        ? stats.blocked_requests ?? 0
        : logs.filter((i) => i.cache_status === 'blocked').length;
    const errors = Math.max(0, total - hits - misses - fetches - blocked);
    const llmCalls = misses + fetches;
    const tokensConsumed =
      isUnfiltered && stats
        ? (stats.total_input_tokens ?? 0) + (stats.total_output_tokens ?? 0)
        : logs.reduce((acc, i) => {
            const hit = i.cache_status === 'exact_hit' || i.cache_status === 'semantic_hit';
            return hit ? acc : acc + (i.input_tokens ?? 0) + (i.output_tokens ?? 0);
          }, 0);
    const tokensSaved =
      isUnfiltered && stats
        ? stats.real_tokens_saved ?? 0
        : logs.reduce((acc, i) => acc + (i.tokens_saved ?? 0), 0);
    const avgLatency =
      isUnfiltered && stats
        ? Math.round(stats.avg_overall_latency_ms ?? 0)
        : logs.length > 0
          ? Math.round(logs.reduce((acc, i) => acc + (i.total_latency_ms ?? 0), 0) / logs.length)
          : 0;
    return {
      total,
      hits,
      misses,
      fetches,
      blocked,
      errors,
      llmCalls,
      avgLatency,
      tokensConsumed,
      tokensSaved,
    };
  }, [logs, statusFilter, deferredSearch, stats]);

  const handleExportJson = () => {
    if (!logs.length) return;
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vectocore-logs-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportCsv = () => {
    if (!logs.length) return;
    const escapeCell = (val: unknown) => {
      const s = String(val ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };
    const headers = [
      'request_id',
      'cache_status',
      'query_preview',
      'model',
      'detected_language',
      'cache_lookup_latency_ms',
      'llm_latency_ms',
      'total_latency_ms',
      'input_tokens_consumed',
      'output_tokens_consumed',
      'tokens_saved',
      'date_ist',
      'time_ist',
      'created_at',
    ];
    const rows = logs.map((item) => {
      const hit = item.cache_status === 'exact_hit' || item.cache_status === 'semantic_hit';
      return [
        item.request_id || `req-${item.id.slice(0, 8)}`,
        item.cache_status,
        item.query_preview,
        item.model,
        item.detected_language ?? '',
        item.cache_lookup_latency_ms ?? 0,
        item.llm_latency_ms ?? 0,
        item.total_latency_ms ?? 0,
        hit ? 0 : item.input_tokens ?? 0,
        hit ? 0 : item.output_tokens ?? 0,
        item.tokens_saved ?? 0,
        formatIstDate(item.created_at),
        formatIstTime(item.created_at),
        item.created_at ?? '',
      ]
        .map(escapeCell)
        .join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vectocore-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1
            className="text-2xl font-medium tracking-tight flex items-center gap-2"
            style={{ color: 'var(--foreground)' }}
          >
            <ScrollText className="w-5 h-5" style={{ color: 'var(--accent)' }} />
            Request Logs &amp; Execution History
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
            Inspect individual request traces, cache lookup vs LLM latency, and token accounting.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!logs.length}
            title="Export filtered logs as CSV"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition cursor-pointer hover:bg-[var(--muted)] disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--card)',
              borderColor: 'var(--border)',
              color: 'var(--foreground)',
            }}
          >
            <Download className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            Export CSV
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={!logs.length}
            title="Export filtered logs as JSON"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition cursor-pointer hover:bg-[var(--muted)] disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--card)',
              borderColor: 'var(--border)',
              color: 'var(--foreground)',
            }}
          >
            <Download className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => startTransition(() => setShowCharts((v) => !v))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition cursor-pointer hover:bg-[var(--muted)]"
            style={{
              backgroundColor: 'var(--card)',
              borderColor: 'var(--border)',
              color: 'var(--foreground)',
            }}
          >
            <BarChart3 className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            {showCharts ? 'Hide Charts' : 'Show Charts'}
          </button>
        </div>
      </div>

      {/* 4-Column Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div
          className="rounded-xl border p-3.5"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
            <span>Matching Logs</span>
            <ScrollText className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          </div>
          <div className="text-2xl font-medium tracking-tight mt-1.5 tabular-nums" style={{ color: 'var(--stat-number, var(--foreground))' }}>
            {isLoading ? '—' : summary.total.toLocaleString()}
          </div>
          <div className="text-[11px] mt-1 tabular-nums truncate" style={{ color: 'var(--muted-foreground)' }}>
            {summary.hits} hits · {summary.misses} miss · {summary.fetches} fetch
            {summary.blocked > 0 ? ` · ${summary.blocked} blocked` : ''}
            {summary.errors > 0 ? ` · ${summary.errors} err` : ''}
          </div>
        </div>

        <div
          className="rounded-xl border p-3.5"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
            <span>Cache Hits</span>
            <Zap className="w-3.5 h-3.5" style={{ color: 'var(--hit-text)' }} />
          </div>
          <div className="text-2xl font-medium tracking-tight mt-1.5 tabular-nums" style={{ color: 'var(--hit-text)' }}>
            {isLoading ? '—' : summary.hits.toLocaleString()}
          </div>
          <div className="text-[11px] mt-1 tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
            +{summary.tokensSaved.toLocaleString()} tok saved
          </div>
        </div>

        <div
          className="rounded-xl border p-3.5"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
            <span>LLM Calls</span>
            <Activity className="w-3.5 h-3.5" style={{ color: 'var(--miss-text)' }} />
          </div>
          <div className="text-2xl font-medium tracking-tight mt-1.5 tabular-nums" style={{ color: 'var(--miss-text)' }}>
            {isLoading ? '—' : summary.llmCalls.toLocaleString()}
          </div>
          <div className="text-[11px] mt-1 tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
            {summary.tokensConsumed.toLocaleString()} tok consumed
          </div>
        </div>

        <div
          className="rounded-xl border p-3.5"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
            <span>Avg Latency</span>
            <Clock className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          </div>
          <div className="text-2xl font-medium tracking-tight mt-1.5 tabular-nums" style={{ color: 'var(--stat-number, var(--foreground))' }}>
            {isLoading ? '—' : formatLatencyMs(summary.avgLatency)}
          </div>
        </div>
      </div>

      {/* Collapsible Charts */}
      {showCharts && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <RequestVolumeChart trends={trends} isLoading={isLoading} isError={isError} />
          <LatencyDistributionChart buckets={latencyBuckets} isLoading={isLoading} isError={isError} />
        </div>
      )}

      {/* Search & Status Filter Toolbar */}
      <div
        className="rounded-xl border p-3 flex flex-col lg:flex-row lg:items-center gap-3"
        style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
      >
        <div className="relative flex-1">
          <Search
            className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4"
            style={{ color: 'var(--muted-foreground)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by Request ID, model, or query text..."
            className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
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
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--muted)]"
              style={{ color: 'var(--muted-foreground)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Filter cache status"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg border"
          style={{ backgroundColor: 'var(--background)', borderColor: 'var(--border)' }}
        >
          {STATUS_FILTERS.map((opt) => {
            const active = statusFilter === opt.id;
            const count = statusCounts[opt.id] ?? 0;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => startTransition(() => setStatusFilter(opt.id))}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer"
                style={
                  active
                    ? { backgroundColor: 'var(--accent)', color: 'var(--accent-foreground)' }
                    : { color: 'var(--muted-foreground)' }
                }
              >
                <span>{opt.label}</span>
                <span className="text-[10px] opacity-80 tabular-nums">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Logs Table */}
      <div
        className="rounded-xl border overflow-hidden"
        style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
      >
        {isLoading ? (
          <div className="p-12 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
            Loading request logs...
          </div>
        ) : logs.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Activity className="w-8 h-8 mx-auto" style={{ color: 'var(--muted-foreground)' }} />
            <h3 className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
              No Matching Requests
            </h3>
            <p className="text-xs max-w-sm mx-auto" style={{ color: 'var(--muted-foreground)' }}>
              Send prompts in the AI Playground or adjust your search/filter to inspect Exact Hit, Semantic Hit, or Miss outcomes.
            </p>
          </div>
        ) : (
          <div className="custom-scrollbar max-h-[calc(100vh-340px)] min-h-[260px] overflow-y-auto overflow-x-auto lg:overflow-x-hidden overscroll-x-none">
            <table className="w-full lg:table-fixed text-left text-xs">
              <thead
                className="sticky top-0 z-10 text-[11px] font-medium border-b"
                style={{
                  backgroundColor: 'var(--muted)',
                  color: 'var(--muted-foreground)',
                  borderColor: 'var(--border)',
                }}
              >
                <tr>
                  <th className="w-[88px] px-2 py-2.5">Req ID</th>
                  <th className="w-[86px] px-2 py-2.5">Date</th>
                  <th className="w-[84px] px-2 py-2.5">IST Time</th>
                  <th className="w-[92px] px-2 py-2.5">Status</th>
                  <th className="px-2 py-2.5">Query</th>
                  <th className="w-[112px] px-2 py-2.5">Model</th>
                  <th className="w-[108px] px-2 py-2.5">Cache / LLM</th>
                  <th className="w-[132px] px-2 py-2.5">Tokens</th>
                  <th className="w-[66px] px-2 py-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                {visibleLogs.map((item) => {
                  const isHit = item.cache_status === 'exact_hit' || item.cache_status === 'semantic_hit';
                  const reqId = item.request_id || `req-${item.id.slice(0, 8)}`;
                  const cacheMs = item.cache_lookup_latency_ms ?? 1;
                  const llmMs =
                    item.llm_latency_ms ??
                    (isHit ? 0 : Math.max(0, (item.total_latency_ms ?? 0) - cacheMs));

                  return (
                    <tr
                      key={item.id}
                      onClick={() => setSelectedLog(item)}
                      className="cursor-pointer transition-colors hover:bg-[var(--muted)]/45"
                    >
                      <td
                        className="px-2 py-2.5 font-mono text-[11px] whitespace-nowrap truncate"
                        style={{ color: 'var(--muted-foreground)' }}
                        title={reqId}
                      >
                        {reqId.slice(0, 12)}
                      </td>
                      <td
                        className="px-2 py-2.5 text-[11px] whitespace-nowrap tabular-nums"
                        style={{ color: 'var(--muted-foreground)' }}
                      >
                        {formatIstDate(item.created_at)}
                      </td>
                      <td
                        className="px-2 py-2.5 font-mono text-[11px] whitespace-nowrap tabular-nums"
                        style={{ color: 'var(--muted-foreground)' }}
                      >
                        {formatIstTime(item.created_at)}
                      </td>
                      <td className="px-2 py-2.5 whitespace-nowrap">
                        <span
                          className="inline-flex items-center px-2 py-0.5 rounded-full font-semibold text-[10px] uppercase"
                          style={getBadgeStyle(item.cache_status)}
                        >
                          {getBadgeLabel(item.cache_status)}
                        </span>
                      </td>
                      <td className="px-2 py-2.5 min-w-0" title={item.query_preview}>
                        <div
                          className="truncate font-medium leading-snug"
                          style={{ color: 'var(--foreground)' }}
                        >
                          {item.query_preview}
                        </div>
                      </td>
                      <td className="px-2 py-2.5 whitespace-nowrap truncate" title={item.model}>
                        <span
                          className="font-mono text-[11px]"
                          style={{ color: 'var(--muted-foreground)' }}
                        >
                          {formatModelShortName(item.model)}
                        </span>
                      </td>
                      <td className="px-2 py-2.5 font-mono text-[11px] whitespace-nowrap tabular-nums truncate">
                        <span style={{ color: 'var(--foreground)' }}>{formatCompactLatency(cacheMs)}</span>
                        <span className="mx-0.5" style={{ color: 'var(--muted-foreground)' }}>
                          /
                        </span>
                        <span style={{ color: 'var(--muted-foreground)' }}>{formatCompactLatency(llmMs)}</span>
                      </td>
                      <td
                        className="px-2 py-2.5 text-[11px] whitespace-nowrap tabular-nums truncate"
                        style={{ color: 'var(--foreground)' }}
                        title={
                          isHit
                            ? `0 LLM tokens consumed · Saved ${item.input_tokens.toLocaleString()} in + ${item.output_tokens.toLocaleString()} out`
                            : `Consumed ${item.input_tokens.toLocaleString()} in + ${item.output_tokens.toLocaleString()} out`
                        }
                      >
                        {isHit ? (
                          <>
                            <span style={{ color: 'var(--muted-foreground)' }}>0</span>
                            {item.tokens_saved > 0 && (
                              <span className="ml-1 font-semibold" style={{ color: 'var(--hit-text)' }}>
                                +{item.tokens_saved.toLocaleString()} saved
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            <span className="font-semibold">{item.input_tokens.toLocaleString()}</span> in ·{' '}
                            <span className="font-semibold">{item.output_tokens.toLocaleString()}</span> out
                          </>
                        )}
                      </td>
                      <td
                        className="px-2 py-2.5 font-mono text-[11px] font-semibold whitespace-nowrap text-right tabular-nums"
                        style={{ color: 'var(--foreground)' }}
                      >
                        {formatCompactLatency(item.total_latency_ms)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visibleCount < logs.length && (
              <div
                className="flex items-center justify-between border-t px-4 py-2.5 text-xs"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--card)' }}
              >
                <span style={{ color: 'var(--muted-foreground)' }}>
                  Showing {visibleLogs.length.toLocaleString()} of {logs.length.toLocaleString()} logs
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + 50)}
                    className="rounded-lg border px-2.5 py-1 font-medium transition hover:bg-[var(--muted)] cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                  >
                    Load 50 more
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleCount(logs.length)}
                    className="rounded-lg border px-2.5 py-1 font-medium transition hover:bg-[var(--muted)] cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--accent)' }}
                  >
                    Show all {logs.length.toLocaleString()}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <TelemetryTraceModal
        activeLog={activeLog}
        inspecting={inspecting}
        onClose={() => setSelectedLog(null)}
      />
    </div>
  );
}
