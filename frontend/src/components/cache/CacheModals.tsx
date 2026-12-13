'use client';

import React from 'react';
import { Dialog, DialogPanel } from '@headlessui/react';
import { Check, Copy, Trash2, X } from 'lucide-react';
import type { CacheEntry } from '@/store/cacheApi';
import { getLanguageLabel } from '@/lib/languages';

interface CacheModalsProps {
  selectedEntry: CacheEntry | null;
  confirmDelete: CacheEntry | null;
  confirmBulkDelete: boolean;
  selectedCount: number;
  copiedId: string | null;
  isDeleting: boolean;
  isBulkDeleting: boolean;
  bulkDeleteProgress: { done: number; total: number } | null;
  onCloseSelected: () => void;
  onCopyResponse: (entry: CacheEntry) => void;
  onRequestDelete: (entry: CacheEntry) => void;
  onCloseConfirmDelete: () => void;
  onConfirmDelete: () => void;
  onCloseConfirmBulkDelete: () => void;
  onConfirmBulkDelete: () => void;
}

export function CacheModals({
  selectedEntry,
  confirmDelete,
  confirmBulkDelete,
  selectedCount,
  copiedId,
  isDeleting,
  isBulkDeleting,
  bulkDeleteProgress,
  onCloseSelected,
  onCopyResponse,
  onRequestDelete,
  onCloseConfirmDelete,
  onConfirmDelete,
  onCloseConfirmBulkDelete,
  onConfirmBulkDelete,
}: CacheModalsProps) {
  return (
    <>
      {/* Entry Detail Modal */}
      <Dialog open={Boolean(selectedEntry)} onClose={onCloseSelected} className="relative z-50">
        <div className="fixed inset-0 flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs">
          {selectedEntry && (
            <DialogPanel
              className="border rounded-2xl shadow-2xl max-w-2xl w-full p-4 sm:p-6 space-y-4 max-h-[85vh] overflow-y-auto custom-scrollbar"
              style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-xs font-medium" style={{ color: 'var(--accent)' }}>
                    Cache Entry Detail
                  </span>
                  <h3 className="text-base font-medium mt-0.5" style={{ color: 'var(--foreground)' }}>
                    {selectedEntry.query}
                  </h3>
                  <p
                    className="text-[11px] font-mono mt-1 break-all"
                    style={{ color: 'var(--muted-foreground)' }}
                  >
                    Normalized: {selectedEntry.normalized_query}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onCloseSelected}
                  className="p-1.5 rounded-lg hover:bg-[var(--muted)] transition cursor-pointer"
                  style={{ color: 'var(--muted-foreground)' }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div
                className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-y text-xs"
                style={{ borderColor: 'var(--border)' }}
              >
                <div>
                  <span className="block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    Language
                  </span>
                  <span className="font-semibold" style={{ color: 'var(--foreground)' }}>
                    {getLanguageLabel(selectedEntry.detected_language)}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    Model
                  </span>
                  <span
                    className="font-mono font-semibold truncate block"
                    style={{ color: 'var(--foreground)' }}
                    title={selectedEntry.model}
                  >
                    {selectedEntry.model}
                  </span>
                </div>
                <div>
                  <span className="block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    Hit Count
                  </span>
                  <span
                    className="font-semibold tabular-nums"
                    style={{ color: 'var(--stat-number, var(--foreground))' }}
                  >
                    {selectedEntry.hit_count} hits
                  </span>
                </div>
                <div>
                  <span className="block text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    Tokens (In / Out)
                  </span>
                  <span
                    className="font-semibold tabular-nums"
                    style={{ color: 'var(--foreground)' }}
                  >
                    {selectedEntry.input_tokens} / {selectedEntry.output_tokens}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>
                    Cached LLM Response
                  </label>
                  <button
                    type="button"
                    onClick={() => onCopyResponse(selectedEntry)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium hover:bg-[var(--muted)] transition cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                  >
                    {copiedId === selectedEntry.id ? (
                      <>
                        <Check className="w-3 h-3" style={{ color: 'var(--hit-text)' }} />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <div
                  className="custom-scrollbar p-4 border rounded-xl text-xs sm:text-sm whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto"
                  style={{
                    backgroundColor: 'var(--code-bg)',
                    color: 'var(--code-text)',
                    borderColor: 'var(--border)',
                  }}
                >
                  {selectedEntry.response}
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => onRequestDelete(selectedEntry)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border text-rose-600 hover:bg-rose-500/10 transition cursor-pointer"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Invalidate Entry
                </button>
                <button
                  type="button"
                  onClick={onCloseSelected}
                  className="px-4 py-1.5 text-xs font-semibold rounded-lg hover:opacity-90 transition cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-foreground)',
                  }}
                >
                  Close
                </button>
              </div>
            </DialogPanel>
          )}
        </div>
      </Dialog>

      {/* Delete Confirmation Modal */}
      <Dialog open={Boolean(confirmDelete)} onClose={onCloseConfirmDelete} className="relative z-50">
        <div className="fixed inset-0 flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs">
          {confirmDelete && (
            <DialogPanel
              className="border rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-4"
              style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
            >
              <div>
                <h3 className="text-sm font-medium" style={{ color: 'var(--foreground)' }}>
                  Invalidate Cache Entry?
                </h3>
                <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
                  Future similar prompts will execute a fresh LLM call until re-cached.
                </p>
                <div
                  className="mt-3 p-2.5 rounded-lg border text-xs font-medium truncate"
                  style={{
                    backgroundColor: 'var(--background)',
                    borderColor: 'var(--border)',
                    color: 'var(--foreground)',
                  }}
                >
                  {confirmDelete.query}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onCloseConfirmDelete}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border hover:bg-[var(--muted)] transition cursor-pointer"
                  style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={onConfirmDelete}
                  disabled={isDeleting}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-60 transition cursor-pointer"
                >
                  {isDeleting ? 'Deleting...' : 'Delete Entry'}
                </button>
              </div>
            </DialogPanel>
          )}
        </div>
      </Dialog>

      {/* Bulk Delete Confirmation Modal */}
      <Dialog
        open={confirmBulkDelete}
        onClose={() => {
          if (!isBulkDeleting) onCloseConfirmBulkDelete();
        }}
        className="relative z-50"
      >
        <div className="fixed inset-0 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm">
          <DialogPanel
            className="border rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-4"
            style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
          >
            <div>
              <h3 className="text-sm font-medium" style={{ color: 'var(--foreground)' }}>
                Delete {selectedCount} Selected Cache {selectedCount === 1 ? 'Entry' : 'Entries'}?
              </h3>
              <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
                These entries will be invalidated sequentially. Future similar prompts will invoke a
                fresh LLM call until re-cached.
              </p>
              {bulkDeleteProgress && (
                <div
                  className="mt-3 p-2.5 rounded-lg border text-xs font-medium tabular-nums"
                  style={{
                    backgroundColor: 'var(--background)',
                    borderColor: 'var(--border)',
                    color: 'var(--foreground)',
                  }}
                >
                  Deleting {bulkDeleteProgress.done} of {bulkDeleteProgress.total}...
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onCloseConfirmBulkDelete}
                disabled={isBulkDeleting}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border hover:bg-[var(--muted)] disabled:opacity-50 transition cursor-pointer"
                style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirmBulkDelete}
                disabled={isBulkDeleting || selectedCount === 0}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-60 transition cursor-pointer"
              >
                {isBulkDeleting && bulkDeleteProgress
                  ? `Deleting (${bulkDeleteProgress.done}/${bulkDeleteProgress.total})...`
                  : `Delete ${selectedCount} Selected`}
              </button>
            </div>
          </DialogPanel>
        </div>
      </Dialog>
    </>
  );
}
