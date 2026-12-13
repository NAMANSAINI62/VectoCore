'use client';

import React from 'react';
import { Check, Minus, ShieldAlert, SkipForward } from 'lucide-react';
import { TONE_HEX, type TraceStep } from './traceTypes';

interface TraceStepListProps {
  steps: TraceStep[];
  resolvedCount: number;
  skippedCount: number;
}

export function TraceStepList({ steps, resolvedCount, skippedCount }: TraceStepListProps) {
  return (
    <div className="rounded-xl border border-[var(--border)]/80 bg-[var(--background)]/75 px-3.5 py-3">
      <div className="mb-2 flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-[var(--foreground)]">Execution Plan</span>
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
          <span>
            {resolvedCount}/{steps.length}
          </span>
          {skippedCount > 0 && (
            <span className="rounded-full bg-[var(--muted)] px-1.5 py-0.5 text-[10px]">
              {skippedCount} skipped
            </span>
          )}
        </div>
      </div>

      <ul className="space-y-1.5">
        {steps.map((step) => {
          const stepTone = TONE_HEX[step.tone];
          const isStepActive = step.status === 'active';
          const isStepDone = step.status === 'done';
          const isStepMiss = step.status === 'miss';
          const isStepSkipped = step.status === 'skipped';
          const isStepBlocked = step.status === 'blocked';

          return (
            <li
              key={step.id}
              className={`flex items-center justify-between gap-2 text-[12px] transition-opacity duration-200 ${
                step.status === 'pending'
                  ? 'opacity-55'
                  : isStepSkipped
                    ? 'opacity-70'
                    : isStepMiss
                      ? 'opacity-85'
                      : 'opacity-100'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                {isStepDone ? (
                  <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                    style={{ backgroundColor: stepTone.soft, color: stepTone.text }}
                  >
                    <Check className="h-2.5 w-2.5 stroke-[3]" />
                  </span>
                ) : isStepActive ? (
                  <span
                    className="h-4 w-4 shrink-0 rounded-full border-2 border-t-transparent animate-spin"
                    style={{ borderColor: `${stepTone.main} transparent ${stepTone.main} ${stepTone.main}` }}
                  />
                ) : isStepBlocked ? (
                  <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                    style={{ backgroundColor: 'rgba(225, 29, 72, 0.14)', color: '#e11d48' }}
                  >
                    <ShieldAlert className="h-2.5 w-2.5" />
                  </span>
                ) : isStepMiss ? (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)]">
                    <Minus className="h-2.5 w-2.5 stroke-[2.5]" />
                  </span>
                ) : isStepSkipped ? (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-dashed border-[var(--border)] text-[var(--muted-foreground)]">
                    <SkipForward className="h-2.5 w-2.5" />
                  </span>
                ) : (
                  <span className="h-4 w-4 shrink-0 rounded-full border border-[var(--border)]" />
                )}

                <span
                  className={`truncate ${
                    isStepActive
                      ? 'font-semibold text-[var(--foreground)]'
                      : isStepSkipped
                        ? 'text-[var(--muted-foreground)] line-through decoration-[var(--border)]'
                        : isStepMiss
                          ? 'text-[var(--muted-foreground)]'
                          : 'text-[var(--foreground)]'
                  }`}
                >
                  {step.label}
                </span>

                {step.detail && (
                  <span className="hidden truncate text-[11px] text-[var(--muted-foreground)] sm:inline">
                    · {step.detail}
                  </span>
                )}
              </div>

              <div className="shrink-0">
                {isStepSkipped ? (
                  <span className="rounded-full border border-[var(--border)] bg-[var(--muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                    {step.badge || 'Skipped'}
                  </span>
                ) : isStepMiss ? (
                  <span className="rounded-full border border-[var(--border)] bg-[var(--muted)]/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--muted-foreground)]">
                    {step.badge || 'Miss'}
                  </span>
                ) : isStepBlocked ? (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                    style={{ backgroundColor: 'rgba(225, 29, 72, 0.14)', color: '#e11d48' }}
                  >
                    {step.badge || 'Blocked'}
                  </span>
                ) : step.badge ? (
                  <span
                    className="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
                    style={{
                      backgroundColor: isStepDone || isStepActive ? stepTone.soft : 'var(--muted)',
                      color: isStepDone || isStepActive ? stepTone.text : 'var(--muted-foreground)',
                    }}
                  >
                    {step.badge}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
