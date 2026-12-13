'use client';

import React, { useMemo } from 'react';
import { ChevronDown, ChevronUp, RotateCcw, Square } from 'lucide-react';
import { formatLatencyMs, formatModelShortName } from '@/components/charts/chartTheme';
import { TracePreviewBox } from './TracePreviewBox';
import { TraceStepList } from './TraceStepList';
import {
  SUBSYSTEM_META,
  TONE_HEX,
  type ExecutionTraceCardProps,
  type TracePreview,
  type TraceStep,
  type TraceStepStatus,
  type TraceSubsystemId,
  type TraceTone,
} from './traceTypes';

// Preserve public exports for existing callers across Playground and Logs
export { useTraceReplay } from './useTraceReplay';
export { computeWordDiff, InlineWordDiff, type WordDiffToken } from './InlineWordDiff';
export type {
  ExecutionTraceCardProps,
  TracePreview,
  TraceStep,
  TraceStepStatus,
  TraceSubsystemId,
  TraceTone,
};

export function EqualizerIcon({
  active,
  color,
  size = 'md',
}: {
  active?: boolean;
  color: string;
  size?: 'sm' | 'md';
}) {
  const heights = size === 'sm' ? [6, 11, 8, 10] : [8, 14, 10, 13];
  const delays = ['0ms', '140ms', '280ms', '90ms'];
  return (
    <span
      className="inline-flex items-center gap-[2px] shrink-0"
      style={{ height: size === 'sm' ? '12px' : '16px' }}
      aria-hidden="true"
    >
      {heights.map((h, idx) => (
        <span
          key={idx}
          className={`w-[2.5px] rounded-full ${active ? 'eq-bar' : ''}`}
          style={{
            height: `${h}px`,
            backgroundColor: color,
            opacity: active ? 1 : 0.72,
            animationDelay: active ? delays[idx] : undefined,
          }}
        />
      ))}
    </span>
  );
}

export function ExecutionTraceCard({
  title,
  subtitle,
  statusLabel,
  tone,
  isLive = false,
  steps,
  preview,
  activeSubsystems,
  modelLabel,
  tokensLabel,
  elapsedMs,
  progressPct,
  onStop,
  onReplay,
  replaying = false,
  collapsible = false,
  collapsed = false,
  onToggleCollapse,
}: ExecutionTraceCardProps) {
  const palette = TONE_HEX[tone];
  const resolvedCount = steps.filter(
    (s) =>
      s.status === 'done' ||
      s.status === 'miss' ||
      s.status === 'skipped' ||
      s.status === 'blocked',
  ).length;
  const skippedCount = steps.filter((s) => s.status === 'skipped').length;
  const computedPct =
    progressPct !== undefined
      ? progressPct
      : steps.length > 0
        ? Math.round((resolvedCount / steps.length) * 100)
        : 0;

  const activeSubSet = useMemo(() => new Set(activeSubsystems), [activeSubsystems]);
  const displayModel = modelLabel ? formatModelShortName(modelLabel) : null;

  // Compact collapsed 1-line bar (for completed Playground messages)
  if (collapsible && collapsed) {
    return (
      <button
        type="button"
        onClick={onToggleCollapse}
        className="group flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--muted)]/45 px-3 py-2 text-left text-xs transition-colors hover:border-[var(--accent)]/40 hover:bg-[var(--muted)]/75 cursor-pointer"
      >
        <div className="flex min-w-0 items-center gap-2">
          <EqualizerIcon active={false} color={palette.main} size="sm" />
          <span className="font-semibold text-[var(--foreground)]">{statusLabel}</span>
          <span className="text-[11px] font-mono text-[var(--muted-foreground)] tabular-nums">
            {resolvedCount}/{steps.length} steps
            {skippedCount > 0 ? ` (${skippedCount} skipped)` : ''}
          </span>
          {tokensLabel && (
            <span
              className="hidden sm:inline-flex rounded-full px-2 py-0.5 text-[10.5px] font-semibold tabular-nums"
              style={{ backgroundColor: palette.soft, color: palette.text }}
            >
              {tokensLabel}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-[var(--muted-foreground)] tabular-nums">
          {elapsedMs !== undefined && elapsedMs !== null && elapsedMs > 0 && (
            <span>{formatLatencyMs(elapsedMs)}</span>
          )}
          <span className="inline-flex items-center gap-0.5 font-sans text-[11px] font-medium text-[var(--accent)]">
            Trace
            <ChevronDown className="h-3.5 w-3.5" />
          </span>
        </div>
      </button>
    );
  }

  const headerContent = (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <EqualizerIcon active={isLive || replaying} color={palette.main} />
        <div className="min-w-0">
          <span className="truncate text-[13px] font-semibold text-[var(--foreground)] block">{title}</span>
          {subtitle && (
            <span className="truncate text-[11px] text-[var(--muted-foreground)] block">{subtitle}</span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors"
          style={{ backgroundColor: palette.soft, color: palette.text }}
        >
          <span>{statusLabel}</span>
          <span
            className={`h-1.5 w-1.5 rounded-full ${isLive || replaying ? 'animate-pulse' : ''}`}
            style={{ backgroundColor: palette.main }}
          />
        </span>
        {collapsible && onToggleCollapse && (
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] transition-colors group-hover:border-[var(--accent)]/40 group-hover:text-[var(--foreground)]">
            <ChevronUp className="h-4 w-4" />
          </span>
        )}
      </div>
    </>
  );

  return (
    <div
      className="relative w-full overflow-hidden rounded-2xl border bg-[var(--card)] transition-all duration-300"
      style={{
        borderColor: isLive || replaying ? palette.border : 'var(--border)',
        boxShadow:
          isLive || replaying
            ? `0 0 0 1px ${palette.soft}, 0 -8px 28px -12px ${palette.border}, 0 8px 24px -16px rgba(0,0,0,0.16)`
            : '0 4px 16px -10px rgba(0,0,0,0.10)',
      }}
    >
      {/* Dynamic Stage Ambient Glow */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-16 transition-opacity duration-300"
        style={{
          background: `radial-gradient(ellipse 80% 100% at 50% -20%, ${palette.soft}, transparent 75%)`,
          opacity: isLive || replaying ? 1 : 0.45,
        }}
        aria-hidden="true"
      />

      {/* Hairline Stage Progress Bar */}
      <div className="relative h-[2.5px] w-full bg-[var(--muted)] overflow-hidden">
        <div
          className="h-full transition-all duration-500 ease-out"
          style={{
            width: `${Math.max(isLive ? 10 : 0, Math.min(100, computedPct))}%`,
            backgroundColor: palette.main,
          }}
        />
      </div>

      {/* Header Row */}
      {collapsible && onToggleCollapse ? (
        <button
          type="button"
          onClick={onToggleCollapse}
          title="Collapse trace"
          aria-label="Collapse trace"
          className="group relative flex w-full items-center justify-between gap-3 border-b border-[var(--border)]/70 px-4 py-2.5 text-left transition-colors hover:bg-[var(--muted)]/40 cursor-pointer"
        >
          {headerContent}
        </button>
      ) : (
        <div className="relative flex items-center justify-between gap-3 border-b border-[var(--border)]/70 px-4 py-2.5">
          {headerContent}
        </div>
      )}

      {/* Body: Dynamic Checklist + Morphing Middle Preview Box */}
      <div className="relative space-y-3 p-3.5 sm:p-4">
        <TraceStepList steps={steps} resolvedCount={resolvedCount} skippedCount={skippedCount} />
        {preview && <TracePreviewBox preview={preview} tone={tone} isLive={isLive} />}

        {/* Active Subsystems Strip + Active Model */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-1">
            {SUBSYSTEM_META.map((sub) => {
              const lit = activeSubSet.has(sub.id);
              return (
                <span
                  key={sub.id}
                  className="rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors"
                  style={
                    lit
                      ? { backgroundColor: palette.soft, color: palette.text, fontWeight: 600 }
                      : { color: 'var(--muted-foreground)', opacity: 0.65 }
                  }
                >
                  {sub.label}
                </span>
              );
            })}
          </div>
          {displayModel && (
            <span className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--foreground)]">
              {displayModel}
            </span>
          )}
        </div>
      </div>

      {/* Telemetry Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]/70 bg-[var(--muted)]/35 px-4 py-2 text-[11px] font-mono text-[var(--muted-foreground)] tabular-nums">
        <div className="flex flex-wrap items-center gap-3">
          {tokensLabel && <span className="text-[var(--foreground)] font-medium">{tokensLabel}</span>}
          {elapsedMs !== undefined && elapsedMs !== null && elapsedMs > 0 && (
            <span>{formatLatencyMs(elapsedMs)}</span>
          )}
        </div>

        <div className="flex items-center gap-2 font-sans">
          {isLive && onStop && (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-medium text-[var(--foreground)] transition hover:border-rose-500/50 hover:text-rose-600 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              <span>Stop</span>
            </button>
          )}
          {!isLive && onReplay && (
            <button
              type="button"
              onClick={onReplay}
              disabled={replaying}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--foreground)] px-2.5 py-1 text-[11px] font-semibold text-[var(--card)] transition hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className={`h-3 w-3 ${replaying ? 'animate-spin' : ''}`} />
              <span>{replaying ? 'Replaying…' : 'Replay trace'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
