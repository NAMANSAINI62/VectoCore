'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Database, Search, Trash2, X } from 'lucide-react';
import {
  useGetCacheEntriesQuery,
  useDeleteCacheEntryMutation,
  type CacheEntry,
} from '@/store/cacheApi';
import { useAppDispatch, useAppSelector } from '@/store';
import { isIsoDateInRange, setDatePreset } from '@/store/dateRangeSlice';
import {
  getLanguageLabel,
  QUICK_LANGUAGE_CODES,
  SUPPORTED_LANGUAGES,
} from '@/lib/languages';
import {
  CacheAnalyticsStrip,
  type CachePageMetrics,
  type CacheSortBy,
} from '@/components/cache/CacheAnalyticsStrip';
import { CacheEntriesTable } from '@/components/cache/CacheEntriesTable';
import { CacheModals } from '@/components/cache/CacheModals';

export default function CachePage() {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [language, setLanguage] = useState('');
  const [page, setPage] = useState(1);
  const [selectedEntry, setSelectedEntry] = useState<CacheEntry | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CacheEntry | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<CacheSortBy>('newest');
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [bulkDeleteProgress, setBulkDeleteProgress] = useState<{ done: number; total: number } | null>(null);

  const dispatch = useAppDispatch();
  const { selectedDays, appliedCustom } = useAppSelector((state) => state.dateRange);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const quickLanguages = useMemo(
    () => SUPPORTED_LANGUAGES.filter((item) => QUICK_LANGUAGE_CODES.includes(item.code)),
    [],
  );

  const selectLanguage = (code: string) => {
    setLanguage(code);
    setPage(1);
  };

  const { data, isLoading } = useGetCacheEntriesQuery(
    {
      page,
      pageSize: 15,
      search: debouncedSearch || undefined,
      language: language || undefined,
    },
    {
      pollingInterval: 30000,
      skipPollingIfUnfocused: true,
      refetchOnMountOrArgChange: 15,
    },
  );

  const [deleteEntry, { isLoading: isDeleting }] = useDeleteCacheEntryMutation();

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    await deleteEntry(confirmDelete.id);
    if (selectedEntry?.id === confirmDelete.id) {
      setSelectedEntry(null);
    }
    setSelectedIds((prev) => prev.filter((id) => id !== confirmDelete.id));
    setConfirmDelete(null);
  };

  const handleConfirmBulkDelete = async () => {
    if (selectedIds.length === 0 || isBulkDeleting) return;
    const idsToDelete = [...selectedIds];
    setIsBulkDeleting(true);
    setBulkDeleteProgress({ done: 0, total: idsToDelete.length });
    let hadError = false;
    try {
      for (let i = 0; i < idsToDelete.length; i += 1) {
        const id = idsToDelete[i];
        await deleteEntry(id).unwrap();
        if (selectedEntry?.id === id) {
          setSelectedEntry(null);
        }
        setSelectedIds((prev) => prev.filter((item) => item !== id));
        setBulkDeleteProgress({ done: i + 1, total: idsToDelete.length });
      }
    } catch {
      hadError = true;
    } finally {
      setIsBulkDeleting(false);
      setBulkDeleteProgress(null);
      if (!hadError) {
        setConfirmBulkDelete(false);
        setIsSelectMode(false);
      }
    }
  };

  const handleCopyResponse = async (entry: CacheEntry) => {
    try {
      await navigator.clipboard.writeText(entry.response);
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId((prev) => (prev === entry.id ? null : prev)), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  const pageItemCount = data?.items?.length ?? 0;

  const filteredItems = useMemo(() => {
    const base = (data?.items ?? []).filter((item) =>
      isIsoDateInRange(item.created_at, selectedDays, appliedCustom),
    );
    if (sortBy === 'hits') {
      return [...base].sort((a, b) => b.hit_count - a.hit_count);
    }
    if (sortBy === 'saved') {
      return [...base].sort(
        (a, b) =>
          b.hit_count * (b.input_tokens + b.output_tokens) -
          a.hit_count * (a.input_tokens + a.output_tokens),
      );
    }
    return base;
  }, [data?.items, selectedDays, appliedCustom, sortBy]);

  const hiddenByDateCount = Math.max(0, pageItemCount - filteredItems.length);
  const isDateFilteredOnPage = pageItemCount > 0 && filteredItems.length < pageItemCount;

  useEffect(() => {
    const visibleIdSet = new Set(filteredItems.map((item) => item.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => visibleIdSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [filteredItems]);

  const allVisibleSelected =
    filteredItems.length > 0 && selectedIds.length === filteredItems.length;
  const someVisibleSelected =
    selectedIds.length > 0 && selectedIds.length < filteredItems.length;

  const toggleSelectAll = () => {
    setSelectedIds(allVisibleSelected ? [] : filteredItems.map((item) => item.id));
  };

  const toggleSelectEntry = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const exitSelectMode = () => {
    setIsSelectMode(false);
    setSelectedIds([]);
  };

  const pageMetrics = useMemo<CachePageMetrics>(() => {
    let hits = 0;
    let saved = 0;
    let reusedCount = 0;
    let maxRowSaved = 1;
    const langCounts = new Map<string, number>();
    for (const item of filteredItems) {
      hits += item.hit_count;
      const rowSaved = item.hit_count * (item.input_tokens + item.output_tokens);
      saved += rowSaved;
      if (rowSaved > maxRowSaved) maxRowSaved = rowSaved;
      if (item.hit_count > 0) reusedCount += 1;
      const label = getLanguageLabel(item.detected_language || 'en');
      langCounts.set(label, (langCounts.get(label) ?? 0) + 1);
    }
    const languages = Array.from(langCounts.entries())
      .map(([label, count]) => ({ code: label, label, count }))
      .sort((a, b) => b.count - a.count);
    const reusePct = filteredItems.length > 0 ? Math.round((reusedCount / filteredItems.length) * 100) : 0;
    return { count: filteredItems.length, hits, saved, reusedCount, reusePct, maxRowSaved, languages };
  }, [filteredItems]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1
            className="text-2xl font-medium tracking-tight flex items-center gap-2"
            style={{ color: 'var(--foreground)' }}
          >
            <Database className="w-5 h-5" style={{ color: 'var(--accent)' }} />
            Semantic Cache Explorer
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--muted-foreground)' }}>
            Inspect, filter, and invalidate stored prompt-response vectors across languages and models.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!isSelectMode ? (
            <button
              type="button"
              onClick={() => {
                setSelectedIds([]);
                setIsSelectMode(true);
              }}
              disabled={filteredItems.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:bg-[var(--muted)] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              style={{
                backgroundColor: 'var(--card)',
                borderColor: 'var(--border)',
                color: 'var(--foreground)',
              }}
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-500" />
              Delete Entries
            </button>
          ) : (
            <button
              type="button"
              onClick={exitSelectMode}
              disabled={isBulkDeleting}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:bg-[var(--muted)] disabled:opacity-50 cursor-pointer"
              style={{
                backgroundColor: 'var(--card)',
                borderColor: 'var(--border)',
                color: 'var(--muted-foreground)',
              }}
            >
              <X className="w-3.5 h-3.5" />
              Cancel
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip + Reuse Gauge + Language Distribution */}
      <CacheAnalyticsStrip
        isLoading={isLoading}
        totalEntries={data?.total ?? 0}
        currentPage={data?.page ?? 1}
        language={language}
        quickLanguageCount={quickLanguages.length}
        pageMetrics={pageMetrics}
        sortBy={sortBy}
        onSortChange={setSortBy}
      />

      {/* Search & Language Filter Toolbar */}
      <div
        className="rounded-xl border p-3 flex flex-col xl:flex-row xl:items-center gap-3"
        style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
      >
        <div className="relative flex-1">
          <Search
            className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4"
            style={{ color: 'var(--muted-foreground)' }}
          />
          <input
            type="text"
            placeholder="Search cached queries or responses..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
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
              onClick={() => {
                setSearch('');
                setPage(1);
              }}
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
          aria-label="Quick language filter"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg border"
          style={{ backgroundColor: 'var(--background)', borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => selectLanguage('')}
            aria-pressed={language === ''}
            className="px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer"
            style={
              language === ''
                ? { backgroundColor: 'var(--accent)', color: 'var(--accent-foreground)' }
                : { color: 'var(--muted-foreground)' }
            }
          >
            All
          </button>
          {quickLanguages.map((opt) => {
            const active = language === opt.code;
            return (
              <button
                key={opt.code}
                type="button"
                onClick={() => selectLanguage(opt.code)}
                aria-pressed={active}
                className="px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer"
                style={
                  active
                    ? { backgroundColor: 'var(--accent)', color: 'var(--accent-foreground)' }
                    : { color: 'var(--muted-foreground)' }
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Entries Table & Pagination */}
      <CacheEntriesTable
        isLoading={isLoading}
        items={filteredItems}
        page={data?.page ?? page}
        pageSize={data?.page_size ?? 15}
        total={data?.total ?? 0}
        totalPages={data?.total_pages ?? 1}
        pageItemCount={pageItemCount}
        hiddenByDateCount={hiddenByDateCount}
        isDateFilteredOnPage={isDateFilteredOnPage}
        maxRowSaved={pageMetrics.maxRowSaved}
        isSelectMode={isSelectMode}
        selectedIds={selectedIds}
        allVisibleSelected={allVisibleSelected}
        someVisibleSelected={someVisibleSelected}
        isDeleting={isDeleting}
        isBulkDeleting={isBulkDeleting}
        onShowAllDates={() => dispatch(setDatePreset(undefined))}
        onToggleSelectAll={toggleSelectAll}
        onToggleSelectEntry={toggleSelectEntry}
        onExitSelectMode={exitSelectMode}
        onOpenBulkDelete={() => setConfirmBulkDelete(true)}
        onSelectEntry={setSelectedEntry}
        onRequestDeleteEntry={setConfirmDelete}
        onPageChange={setPage}
      />

      {/* Detail & Delete Modals */}
      <CacheModals
        selectedEntry={selectedEntry}
        confirmDelete={confirmDelete}
        confirmBulkDelete={confirmBulkDelete}
        selectedCount={selectedIds.length}
        copiedId={copiedId}
        isDeleting={isDeleting}
        isBulkDeleting={isBulkDeleting}
        bulkDeleteProgress={bulkDeleteProgress}
        onCloseSelected={() => setSelectedEntry(null)}
        onCopyResponse={(entry) => void handleCopyResponse(entry)}
        onRequestDelete={setConfirmDelete}
        onCloseConfirmDelete={() => setConfirmDelete(null)}
        onConfirmDelete={() => void handleConfirmDelete()}
        onCloseConfirmBulkDelete={() => setConfirmBulkDelete(false)}
        onConfirmBulkDelete={() => void handleConfirmBulkDelete()}
      />
    </div>
  );
}
