'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Database, Layers, Zap } from 'lucide-react';
import { CacheStatsResponse } from '@/store/cacheApi';

export interface DashboardKpiGridProps {
  stats?: CacheStatsResponse;
  isLoading: boolean;
}

function useAnimatedNumber(target: number, isLoading: boolean, durationMs = 420): number {
  const [display, setDisplay] = useState<number>(target);
  const prevRef = useRef<number>(target);

  useEffect(() => {
    if (isLoading) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      prevRef.current = target;
      setDisplay(target);
      return;
    }

    const from = prevRef.current;
    const delta = target - from;
    if (delta === 0) {
      prevRef.current = target;
      setDisplay(target);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = t < 1 ? from + delta * eased : target;
      prevRef.current = next;
      setDisplay(next);
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [target, isLoading, durationMs]);

  return display;
}

function MiniSparkline({
  values,
  color,
  id,
}: {
  values: number[];
  color: string;
  id: string;
}) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = Math.max(1, max - min);
  const w = 100;
  const h = 24;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - 3 - ((v - min) / span) * (h - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const linePoints = pts.join(' ');
  const areaPath = `M 0,${h} L ${pts.join(' L ')} L ${w},${h} Z`;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="h-6 w-full overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${id})`} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={linePoints}
      />
    </svg>
  );
}

export function DashboardKpiGrid({ stats, isLoading }: DashboardKpiGridProps) {
  const exactHits = stats?.exact_hits ?? 0;
  const semanticHits = stats?.semantic_hits ?? 0;
  const totalHits = exactHits + semanticHits;
  const exactShare = totalHits > 0 ? Math.round((exactHits / totalHits) * 100) : 0;

  const totalInput = stats?.total_input_tokens ?? 0;
  const totalOutput = stats?.total_output_tokens ?? 0;
  const totalConsumed = totalInput + totalOutput;
  const inputShare = totalConsumed > 0 ? Math.round((totalInput / totalConsumed) * 100) : 0;

  const animSaved = Math.round(useAnimatedNumber(stats?.real_tokens_saved ?? 0, isLoading));
  const animHitRate = Number(useAnimatedNumber(stats?.hit_rate_pct ?? 0, isLoading).toFixed(1));
  const animEntries = Math.round(useAnimatedNumber(stats?.total_entries_count ?? 0, isLoading));
  const animConsumed = Math.round(useAnimatedNumber(totalConsumed, isLoading));

  const sparkData = useMemo(() => {
    const recent = (stats?.daily_trends ?? []).slice(-10);
    return {
      saved: recent.map((d) => d.tokens_saved ?? 0),
      hitRate: recent.map((d) =>
        d.hit_rate_pct !== undefined
          ? d.hit_rate_pct
          : d.requests > 0
            ? (d.hits / d.requests) * 100
            : 0,
      ),
      requests: recent.map((d) => d.requests ?? 0),
    };
  }, [stats?.daily_trends]);

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <div
        className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-2.5 transition-transform duration-200 hover:-translate-y-0.5"
        style={{ borderTopWidth: '2px', borderTopColor: 'var(--accent)' }}
      >
        <div className="flex items-center justify-between text-[var(--muted-foreground)]">
          <span className="text-xs font-medium">Tokens saved</span>
          <Zap className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.5} />
        </div>
        <div className="text-3xl font-medium tracking-tight tabular-nums text-[var(--foreground)]">
          {isLoading ? '—' : animSaved.toLocaleString()}
        </div>
        {!isLoading && <MiniSparkline values={sparkData.saved} color="var(--chart-savings)" id="kpiSparkSaved" />}
        <p className="text-xs tabular-nums text-[var(--muted-foreground)]">
          In {(stats?.input_tokens_saved ?? 0).toLocaleString()} · Out {(stats?.output_tokens_saved ?? 0).toLocaleString()}
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-2.5 transition-transform duration-200 hover:-translate-y-0.5">
        <div className="flex items-center justify-between text-[var(--muted-foreground)]">
          <span className="text-xs font-medium">Cache hit rate</span>
          <Layers className="h-4 w-4" strokeWidth={1.5} />
        </div>
        <div className="text-3xl font-medium tracking-tight tabular-nums text-[var(--foreground)]">
          {isLoading ? '—' : `${animHitRate}%`}
        </div>
        <div className="space-y-1.5">
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
            <div className="transition-[width] duration-700 ease-out" style={{ width: `${exactShare}%`, backgroundColor: 'var(--chart-exact)' }} />
            <div className="transition-[width] duration-700 ease-out" style={{ width: `${totalHits > 0 ? 100 - exactShare : 0}%`, backgroundColor: 'var(--chart-semantic)' }} />
          </div>
          <p className="text-xs tabular-nums text-[var(--muted-foreground)]">
            {exactHits} exact · {semanticHits} semantic
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-2.5 transition-transform duration-200 hover:-translate-y-0.5">
        <div className="flex items-center justify-between text-[var(--muted-foreground)]">
          <span className="text-xs font-medium">Active cache entries</span>
          <Database className="h-4 w-4" strokeWidth={1.5} />
        </div>
        <div className="text-3xl font-medium tracking-tight tabular-nums text-[var(--foreground)]">
          {isLoading ? '—' : animEntries.toLocaleString()}
        </div>
        {!isLoading && <MiniSparkline values={sparkData.hitRate} color="var(--chart-exact)" id="kpiSparkEntries" />}
        <p className="text-xs text-[var(--muted-foreground)]">
          Indexed in pgvector &amp; Redis (48h TTL)
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-2.5 transition-transform duration-200 hover:-translate-y-0.5">
        <div className="flex items-center justify-between text-[var(--muted-foreground)]">
          <span className="text-xs font-medium">Tokens consumed</span>
          <div className="flex items-center gap-0.5">
            <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            <ArrowDownLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
          </div>
        </div>
        <div className="text-3xl font-medium tracking-tight tabular-nums text-[var(--foreground)]">
          {isLoading ? '—' : animConsumed.toLocaleString()}
        </div>
        <div className="space-y-1.5">
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
            <div className="transition-[width] duration-700 ease-out" style={{ width: `${inputShare}%`, backgroundColor: 'var(--chart-input)' }} />
            <div className="transition-[width] duration-700 ease-out" style={{ width: `${totalConsumed > 0 ? 100 - inputShare : 0}%`, backgroundColor: 'var(--chart-output)' }} />
          </div>
          <p className="text-xs tabular-nums text-[var(--muted-foreground)]">
            In {totalInput.toLocaleString()} · Out {totalOutput.toLocaleString()}
          </p>
        </div>
      </div>
    </div>
  );
}
