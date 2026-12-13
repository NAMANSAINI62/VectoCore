'use client';

import React from 'react';
import { Check, Search, ShieldAlert } from 'lucide-react';
import { VerificationAuditPanel } from '@/components/execution/VerificationAuditPanel';
import { InlineWordDiff } from './InlineWordDiff';
import { TONE_HEX, type TracePreview, type TraceTone } from './traceTypes';

interface TracePreviewBoxProps {
  preview: TracePreview;
  tone: TraceTone;
  isLive: boolean;
}

export function TracePreviewBox({ preview, tone, isLive }: TracePreviewBoxProps) {
  const palette = TONE_HEX[tone];

  return (
    <div className="rounded-xl border border-[var(--border)]/80 bg-[var(--background)]/75 p-3">
      {preview.kind === 'search' && (
        <div className="space-y-2">
          <div
            className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
            style={{ borderColor: TONE_HEX.blue.border, backgroundColor: TONE_HEX.blue.soft }}
          >
            <Search className="h-3.5 w-3.5 shrink-0" style={{ color: TONE_HEX.blue.text }} />
            <span className="truncate font-medium text-[var(--foreground)]">{preview.query}</span>
            {isLive && (
              <span
                className="caret-blink inline-block h-3.5 w-[2px] shrink-0 rounded-full"
                style={{ backgroundColor: TONE_HEX.blue.main }}
              />
            )}
          </div>
          {preview.sources && preview.sources.length > 0 && (
            <div className="space-y-1 pt-0.5">
              {preview.sources.slice(0, 3).map((src, idx) => (
                <div key={idx} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="flex min-w-0 items-center gap-1.5 text-[var(--foreground)]">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: TONE_HEX.blue.main }}
                    />
                    <span className="truncate font-medium">{src.label}</span>
                  </span>
                  {src.domain && (
                    <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted-foreground)]">
                      {src.domain}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {preview.kind === 'thinking' && (
        <div className="space-y-1.5">
          {preview.lines.slice(-3).map((line, idx, arr) => {
            const isLatest = idx === arr.length - 1;
            return (
              <div
                key={idx}
                className="rounded-lg px-2.5 py-1.5 text-[11.5px] transition-all"
                style={
                  isLatest
                    ? { backgroundColor: palette.soft, color: 'var(--foreground)' }
                    : { backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)', opacity: 0.7 }
                }
              >
                {line}
              </div>
            );
          })}
        </div>
      )}

      {preview.kind === 'writing' && (
        <div className="space-y-1">
          {preview.title && (
            <div className="font-mono text-[10.5px] text-[var(--muted-foreground)]">{preview.title}</div>
          )}
          <p className="line-clamp-2 text-[12px] leading-relaxed text-[var(--foreground)]">
            {preview.snippet}
            {preview.streaming && (
              <span
                className="caret-blink ml-0.5 inline-block h-3.5 w-[2px] align-middle rounded-full"
                style={{ backgroundColor: palette.main }}
              />
            )}
          </p>
        </div>
      )}

      {preview.kind === 'diff' && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-[var(--muted-foreground)]">
            <span>{preview.title}</span>
            {preview.subtitle && <span>{preview.subtitle}</span>}
          </div>
          <InlineWordDiff before={preview.before} after={preview.after} />
        </div>
      )}

      {preview.kind === 'verification' && <VerificationAuditPanel verification={preview.verification} />}

      {preview.kind === 'summary' && (
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
            style={{
              backgroundColor: TONE_HEX[preview.tone ?? tone].soft,
              color: TONE_HEX[preview.tone ?? tone].text,
            }}
          >
            {(preview.tone ?? tone) === 'rose' ? (
              <ShieldAlert className="h-3.5 w-3.5" />
            ) : (
              <Check className="h-3.5 w-3.5 stroke-[2.5]" />
            )}
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-[var(--foreground)]">{preview.headline}</div>
            <div className="truncate text-[11px] text-[var(--muted-foreground)]">{preview.detail}</div>
          </div>
        </div>
      )}
    </div>
  );
}
