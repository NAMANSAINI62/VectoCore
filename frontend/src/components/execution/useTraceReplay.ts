'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TracePreview, TraceStep, TraceSubsystemId } from './traceTypes';

/** Shared step-by-step replay hook used by both Playground messages and TelemetryTraceModal. */
export function useTraceReplay(
  steps: TraceStep[] | null,
  options?: { resetKey?: string | null; stepIntervalMs?: number; disabled?: boolean },
) {
  const stepIntervalMs = options?.stepIntervalMs ?? 500;
  const disabled = Boolean(options?.disabled);
  const resetKey = options?.resetKey ?? null;

  const [replayIndex, setReplayIndex] = useState<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const stopReplay = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setReplayIndex(null);
  }, []);

  useEffect(() => {
    stopReplay();
    return () => stopReplay();
  }, [resetKey, stopReplay]);

  const startReplay = useCallback(() => {
    if (!steps || steps.length === 0 || disabled) return;
    stopReplay();
    setReplayIndex(0);
    let idx = 0;
    timerRef.current = window.setInterval(() => {
      idx += 1;
      if (idx >= steps.length) {
        stopReplay();
      } else {
        setReplayIndex(idx);
      }
    }, stepIntervalMs);
  }, [steps, disabled, stopReplay, stepIntervalMs]);

  const replayOverlay = useMemo(() => {
    if (replayIndex === null || disabled || !steps || !steps[replayIndex]) return null;
    const activeStep = steps[replayIndex];
    const replayedSteps: TraceStep[] = steps.map((s, idx) => {
      if (idx < replayIndex) return s;
      if (idx === replayIndex) {
        return { ...s, status: s.status === 'skipped' ? 'skipped' : 'active' };
      }
      return { ...s, status: 'pending', badge: undefined };
    });
    const preview: TracePreview =
      activeStep.status === 'skipped'
        ? {
            kind: 'thinking',
            lines: [`Skipping ${activeStep.label}${activeStep.detail ? ` — ${activeStep.detail}` : ''}`],
          }
        : {
            kind: 'thinking',
            lines: [`Replaying: ${activeStep.label}${activeStep.badge ? ` (${activeStep.badge})` : ''}`],
          };
    return {
      tone: activeStep.tone,
      statusLabel: `Replaying ${replayIndex + 1}/${steps.length}`,
      steps: replayedSteps,
      preview,
      activeSubsystems: [activeStep.subsystem] as TraceSubsystemId[],
      progressPct: Math.round(((replayIndex + 1) / steps.length) * 100),
    };
  }, [replayIndex, disabled, steps]);

  return {
    replaying: replayIndex !== null && !disabled,
    startReplay,
    stopReplay,
    replayOverlay,
  };
}
