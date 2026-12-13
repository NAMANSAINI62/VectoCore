'use client';

import React from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { Database, Globe, Layers, Zap } from 'lucide-react';
import { getLanguageLabel } from '@/lib/languages';

const LANGUAGE_PALETTE = [
  'var(--chart-exact)',
  'var(--chart-semantic)',
  'var(--chart-input)',
  'var(--chart-output)',
  'var(--chart-savings)',
] as const;

export type CacheSortBy = 'newest' | 'hits' | 'saved';

export interface CachePageMetrics {
  count: number;
  hits: number;
  saved: number;
  reusedCount: number;
  reusePct: number;
  maxRowSaved: number;
  languages: Array<{ code: string; label: string; count: number }>;
}

interface CacheAnalyticsStripProps {
  isLoading: boolean;
  totalEntries: number;
  currentPage: number;
  language: string;
  quickLanguageCount: number;
  pageMetrics: CachePageMetrics;
  sortBy: CacheSortBy;
  onSortChange: (sort: CacheSortBy) => void;
}

export function CacheAnalyticsStrip({
  isLoading,
  totalEntries,
  currentPage,
  language,
  quickLanguageCount,
  pageMetrics,
  sortBy,
  onSortChange,
}: CacheAnalyticsStripProps) {
  return (
    <>
      {/* 4-Column Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Stored Entries
            </span>
            <Database className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {isLoading ? '—' : totalEntries.toLocaleString()}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            Showing {pageMetrics.count} on page {currentPage}
          </div>
        </div>

        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Page Reuse Hits
            </span>
            <Zap className="w-4 h-4" style={{ color: 'var(--hit-text)' }} />
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {isLoading ? '—' : pageMetrics.hits.toLocaleString()}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            Cumulative hits on visible entries
          </div>
        </div>

        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Page Tokens Saved
            </span>
            <Layers className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          </div>
          <div
            className="text-2xl font-medium tracking-tight mt-2 tabular-nums"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {isLoading ? '—' : pageMetrics.saved.toLocaleString()}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            Input + output tokens avoided
          </div>
        </div>

        <div
          className="rounded-xl border p-4 flex flex-col justify-between"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
              Language Scope
            </span>
            <Globe className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          </div>
          <div
            className="text-xl font-medium mt-2 truncate"
            style={{ color: 'var(--stat-number, var(--foreground))' }}
          >
            {language ? getLanguageLabel(language) : 'All Languages'}
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted-foreground)' }}>
            {quickLanguageCount} quick filters available
          </div>
        </div>
      </div>

      {/* Reuse Gauge + Language Share Visual Strip */}
      {!isLoading && pageMetrics.count > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div
            className="lg:col-span-4 rounded-xl border p-4 flex items-center gap-4"
            style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
          >
            <div className="relative h-20 w-32 shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={[
                      { name: 'Reused', value: pageMetrics.reusePct, color: 'var(--chart-exact)' },
                      {
                        name: 'Fresh',
                        value: Math.max(0, 100 - pageMetrics.reusePct),
                        color: 'var(--muted)',
                      },
                    ]}
                    dataKey="value"
                    cx="50%"
                    cy="86%"
                    startAngle={180}
                    endAngle={0}
                    innerRadius="64%"
                    outerRadius="96%"
                    cornerRadius={5}
                    stroke="none"
                  >
                    <Cell fill="var(--chart-exact)" />
                    <Cell fill="var(--muted)" />
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-x-0 bottom-0 text-center">
                <span className="text-base font-extrabold tabular-nums text-[var(--foreground)]">
                  {pageMetrics.reusePct}%
                </span>
              </div>
            </div>
            <div className="min-w-0 space-y-1">
              <div className="text-xs font-semibold text-[var(--foreground)]">Page Reuse Ratio</div>
              <p className="text-[11px] leading-snug text-[var(--muted-foreground)]">
                <strong className="text-[var(--foreground)]">{pageMetrics.reusedCount}</strong> of{' '}
                {pageMetrics.count} cached prompts have served repeat hits.
              </p>
            </div>
          </div>

          <div
            className="lg:col-span-8 rounded-xl border p-4 flex flex-col justify-between gap-3"
            style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[var(--foreground)]">
                  Cached Language Distribution
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  Vector entries on this page grouped by detected query language
                </div>
              </div>
              <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] p-0.5 text-[11px]">
                {(
                  [
                    { id: 'newest', label: 'Newest' },
                    { id: 'hits', label: 'Most Reused' },
                    { id: 'saved', label: 'Most Saved' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onSortChange(opt.id)}
                    className={`rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                      sortBy === opt.id
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)] font-semibold'
                        : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--muted)]">
                {pageMetrics.languages.map((lang, idx) => (
                  <div
                    key={lang.code}
                    style={{
                      width: `${(lang.count / pageMetrics.count) * 100}%`,
                      backgroundColor: LANGUAGE_PALETTE[idx % LANGUAGE_PALETTE.length],
                    }}
                    title={`${lang.label}: ${lang.count} entries`}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--muted-foreground)]">
                {pageMetrics.languages.map((lang, idx) => (
                  <span key={lang.code} className="inline-flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: LANGUAGE_PALETTE[idx % LANGUAGE_PALETTE.length] }}
                    />
                    <span className="font-medium text-[var(--foreground)]">{lang.label}</span>
                    <span className="font-mono">
                      {lang.count} ({Math.round((lang.count / pageMetrics.count) * 100)}%)
                    </span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
