'use client';

import { Sparkles } from 'lucide-react';

export function ResponseLoadingBar({
  statusText,
  elapsedMs,
  expectedMs,
}: {
  statusText?: string;
  elapsedMs: number;
  expectedMs?: number;
}) {
  const hasBaseline = typeof expectedMs === 'number' && expectedMs > 0;
  const elapsedSec = (elapsedMs / 1000).toFixed(1);
  const expectedSec = hasBaseline ? (expectedMs / 1000).toFixed(1) : null;
  const remainingSec = hasBaseline ? Math.max(0, (expectedMs - elapsedMs) / 1000).toFixed(1) : null;
  const overBaseline = hasBaseline && elapsedMs > expectedMs;
  const pct = hasBaseline
    ? overBaseline
      ? 95
      : Math.min(94, Math.max(4, Math.round((elapsedMs / expectedMs) * 94)))
    : Math.min(90, Math.max(8, Math.round((elapsedMs / 5000) * 80)));

  return (
    <div className="w-full max-w-md space-y-2 rounded-xl border border-[var(--border)] bg-[var(--muted)]/50 px-3.5 py-2.5 text-[12px] text-[var(--muted-foreground)]">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
            <span className="absolute inset-0 rounded-full border-2 border-[var(--accent)]/30 border-t-[var(--accent)] animate-spin" />
            <Sparkles className="h-2.5 w-2.5 text-[var(--accent)] animate-pulse" />
          </span>
          <span className="truncate font-medium tracking-tight text-[var(--foreground)]">
            {statusText || 'Thinking & exploring…'}
          </span>
        </div>
        <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[var(--foreground)]">
          {elapsedSec}s
          {hasBaseline && (
            <span className="font-normal text-[var(--muted-foreground)]">
              {overBaseline ? ` / ~${expectedSec}s avg` : ` · ~${remainingSec}s left`}
            </span>
          )}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
        <div
          className={`h-full rounded-full bg-[var(--accent)] transition-all duration-150 ${overBaseline ? 'animate-pulse' : ''}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {hasBaseline && (
        <p className="text-[10.5px] text-[var(--muted-foreground)]">
          {overBaseline
            ? `Taking longer than this model's ${expectedSec}s historical average…`
            : `Estimated from this model's real ${expectedSec}s average latency`}
        </p>
      )}
    </div>
  );
}
