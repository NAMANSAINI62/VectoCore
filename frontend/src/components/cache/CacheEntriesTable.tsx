'use client';

import React, { useEffect, useRef } from 'react';
import { Calendar, Database, Eye, Trash2, Zap } from 'lucide-react';
import type { CacheEntry } from '@/store/cacheApi';
import { getLanguageLabel } from '@/lib/languages';

interface CacheEntriesTableProps {
  isLoading: boolean;
  items: CacheEntry[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  pageItemCount: number;
  hiddenByDateCount: number;
  isDateFilteredOnPage: boolean;
  maxRowSaved: number;
  isSelectMode: boolean;
  selectedIds: string[];
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
  isDeleting: boolean;
  isBulkDeleting: boolean;
  onShowAllDates: () => void;
  onToggleSelectAll: () => void;
  onToggleSelectEntry: (id: string) => void;
  onExitSelectMode: () => void;
  onOpenBulkDelete: () => void;
  onSelectEntry: (entry: CacheEntry) => void;
  onRequestDeleteEntry: (entry: CacheEntry) => void;
  onPageChange: (nextPage: number) => void;
}

export function CacheEntriesTable({
  isLoading,
  items,
  page,
  pageSize,
  total,
  totalPages,
  pageItemCount,
  hiddenByDateCount,
  isDateFilteredOnPage,
  maxRowSaved,
  isSelectMode,
  selectedIds,
  allVisibleSelected,
  someVisibleSelected,
  isDeleting,
  isBulkDeleting,
  onShowAllDates,
  onToggleSelectAll,
  onToggleSelectEntry,
  onExitSelectMode,
  onOpenBulkDelete,
  onSelectEntry,
  onRequestDeleteEntry,
  onPageChange,
}: CacheEntriesTableProps) {
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  return (
    <div
      className="rounded-xl border overflow-hidden"
      style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
    >
      {!isLoading && isDateFilteredOnPage && items.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b text-xs"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--border)',
            color: 'var(--foreground)',
          }}
        >
          <div className="flex items-center gap-2">
            <Calendar className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <span>
              Date filter is applied to page {page} results: showing{' '}
              <strong className="font-semibold tabular-nums">{items.length}</strong> of{' '}
              <strong className="font-semibold tabular-nums">{pageItemCount}</strong> entries on this
              page ({hiddenByDateCount} hidden).
            </span>
          </div>
          <button
            type="button"
            onClick={onShowAllDates}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition hover:opacity-90 cursor-pointer shrink-0"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-foreground)',
            }}
          >
            Show all dates (All time)
          </button>
        </div>
      )}

      {!isLoading && isSelectMode && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b text-xs"
          style={{
            backgroundColor: 'var(--muted)',
            borderColor: 'var(--border)',
            color: 'var(--foreground)',
          }}
        >
          <span className="font-medium tabular-nums">
            {selectedIds.length === 0
              ? 'Select entries below to delete'
              : `${selectedIds.length} ${selectedIds.length === 1 ? 'entry' : 'entries'} selected on this page`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleSelectAll}
              disabled={isBulkDeleting || items.length === 0}
              className="px-2.5 py-1 rounded-md border text-xs font-medium hover:bg-[var(--card)] disabled:opacity-50 transition cursor-pointer"
              style={{
                backgroundColor: 'var(--background)',
                borderColor: 'var(--border)',
                color: 'var(--foreground)',
              }}
            >
              {allVisibleSelected ? 'Deselect all' : 'Select all on page'}
            </button>
            <button
              type="button"
              onClick={onExitSelectMode}
              disabled={isBulkDeleting}
              className="px-2.5 py-1 rounded-md border text-xs font-medium hover:bg-[var(--card)] disabled:opacity-50 transition cursor-pointer"
              style={{
                backgroundColor: 'var(--background)',
                borderColor: 'var(--border)',
                color: 'var(--muted-foreground)',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onOpenBulkDelete}
              disabled={selectedIds.length === 0 || isBulkDeleting || isDeleting}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete selected ({selectedIds.length})
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="p-12 text-center text-xs" style={{ color: 'var(--muted-foreground)' }}>
          Loading cache entries...
        </div>
      ) : items.length === 0 ? (
        <div className="p-12 text-center space-y-2.5">
          {isDateFilteredOnPage ? (
            <>
              <Calendar className="w-8 h-8 mx-auto" style={{ color: 'var(--accent)' }} />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
                Entries Hidden by Active Date Filter
              </h3>
              <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--muted-foreground)' }}>
                Page {page} has {pageItemCount} cached{' '}
                {pageItemCount === 1 ? 'entry' : 'entries'}, but none fall within the currently
                selected date range. Date filtering applies client-side to each page.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={onShowAllDates}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition hover:opacity-90 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-foreground)',
                  }}
                >
                  <Calendar className="w-3.5 h-3.5" />
                  Show all dates (All time)
                </button>
              </div>
            </>
          ) : (
            <>
              <Database className="w-8 h-8 mx-auto" style={{ color: 'var(--muted-foreground)' }} />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
                No Cache Entries Found
              </h3>
              <p className="text-xs max-w-sm mx-auto" style={{ color: 'var(--muted-foreground)' }}>
                Ask questions in the AI Playground or adjust your search/language filter to inspect cached entries.
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="custom-scrollbar max-h-[calc(100vh-370px)] min-h-[260px] overflow-y-auto overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead
              className="sticky top-0 z-10 text-xs font-medium border-b"
              style={{
                backgroundColor: 'var(--muted)',
                color: 'var(--muted-foreground)',
                borderColor: 'var(--border)',
              }}
            >
              <tr>
                {isSelectMode && (
                  <th className="w-10 pl-4 pr-2 py-3">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={onToggleSelectAll}
                      aria-label="Select all entries on this page"
                      className="h-3.5 w-3.5 rounded accent-[var(--accent)] cursor-pointer align-middle"
                    />
                  </th>
                )}
                <th className={`${isSelectMode ? 'px-3' : 'px-4'} py-3`}>Cached Query</th>
                <th className="px-3 py-3">Model</th>
                <th className="px-3 py-3">Language</th>
                <th className="px-3 py-3">Hits</th>
                <th className="px-3 py-3">Tokens Saved</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
              {items.map((entry) => {
                const totalSaved = entry.hit_count * (entry.input_tokens + entry.output_tokens);
                const tokensPerHit = entry.input_tokens + entry.output_tokens;
                const isSelected = selectedIds.includes(entry.id);
                return (
                  <tr
                    key={entry.id}
                    onClick={() => {
                      if (isSelectMode) {
                        onToggleSelectEntry(entry.id);
                      } else {
                        onSelectEntry(entry);
                      }
                    }}
                    className="cursor-pointer transition-colors hover:bg-[var(--muted)]/45"
                    style={isSelectMode && isSelected ? { backgroundColor: 'var(--accent-soft)' } : undefined}
                  >
                    {isSelectMode && (
                      <td
                        className="w-10 pl-4 pr-2 py-3.5 align-top"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => onToggleSelectEntry(entry.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Select cached query: ${entry.query.slice(0, 60)}`}
                          className="h-3.5 w-3.5 mt-0.5 rounded accent-[var(--accent)] cursor-pointer align-middle"
                        />
                      </td>
                    )}
                    <td className={`${isSelectMode ? 'px-3' : 'px-4'} py-3.5 max-w-md space-y-1`}>
                      <div
                        className="font-medium leading-snug truncate"
                        style={{ color: 'var(--foreground)' }}
                        title={entry.query}
                      >
                        {entry.query}
                      </div>
                      <div
                        className="text-[11.5px] leading-snug truncate"
                        style={{ color: 'var(--muted-foreground)' }}
                        title={entry.response.slice(0, 240)}
                      >
                        {entry.response.slice(0, 110)}
                        {entry.response.length > 110 ? '…' : ''}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className="inline-flex items-center px-2 py-0.5 rounded-md font-mono text-[11px] border"
                        style={{
                          backgroundColor: 'var(--background)',
                          borderColor: 'var(--border)',
                          color: 'var(--foreground)',
                        }}
                      >
                        {entry.model}
                      </span>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium border"
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent)',
                          borderColor: 'var(--border)',
                        }}
                      >
                        {getLanguageLabel(entry.detected_language)}
                      </span>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      {entry.hit_count > 0 ? (
                        <span
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium tabular-nums"
                          style={{ backgroundColor: 'var(--hit-bg)', color: 'var(--hit-text)' }}
                        >
                          <Zap className="w-3 h-3" />
                          {entry.hit_count}
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium tabular-nums border"
                          style={{
                            backgroundColor: 'var(--muted)',
                            color: 'var(--muted-foreground)',
                            borderColor: 'var(--border)',
                          }}
                        >
                          0 · Stored
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 tabular-nums whitespace-nowrap">
                      {entry.hit_count > 0 ? (
                        <div className="space-y-1">
                          <span className="font-semibold" style={{ color: 'var(--hit-text)' }}>
                            +{totalSaved.toLocaleString()}
                          </span>
                          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--muted)]">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.max(12, Math.round((totalSaved / maxRowSaved) * 100))}%`,
                                backgroundColor: 'var(--chart-savings)',
                              }}
                            />
                          </div>
                        </div>
                      ) : (
                        <span style={{ color: 'var(--muted-foreground)' }}>
                          0 ({tokensPerHit.toLocaleString()}/hit)
                        </span>
                      )}
                    </td>
                    <td
                      className="px-4 py-3 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectEntry(entry)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border hover:bg-[var(--muted)] transition cursor-pointer"
                          style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                        >
                          <Eye className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                          Inspect
                        </button>
                        <button
                          type="button"
                          onClick={() => onRequestDeleteEntry(entry)}
                          disabled={isDeleting}
                          className="p-1.5 rounded-md text-[var(--muted-foreground)] hover:text-rose-600 hover:bg-rose-500/10 transition cursor-pointer"
                          aria-label="Delete entry"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div
          className="flex items-center justify-between px-4 py-2.5 border-t text-xs"
          style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
        >
          <span>
            Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
          </span>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => onPageChange(Math.max(1, page - 1))}
              disabled={page <= 1}
              className="px-2.5 py-1 border rounded-md hover:bg-[var(--muted)] disabled:opacity-50 transition cursor-pointer"
              style={{
                backgroundColor: 'var(--card)',
                borderColor: 'var(--border)',
                color: 'var(--foreground)',
              }}
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              disabled={page >= totalPages}
              className="px-2.5 py-1 border rounded-md hover:bg-[var(--muted)] disabled:opacity-50 transition cursor-pointer"
              style={{
                backgroundColor: 'var(--card)',
                borderColor: 'var(--border)',
                color: 'var(--foreground)',
              }}
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
