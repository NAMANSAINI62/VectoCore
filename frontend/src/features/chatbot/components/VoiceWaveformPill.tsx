'use client';

import { EqualizerIcon } from '@/components/execution/ExecutionTraceCard';
import type { VoicePhase } from '../hooks/useVoiceDictation';

export const VOICE_PHASE_META: Record<
  Exclude<VoicePhase, 'idle'>,
  { label: string; color: string; soft: string; border: string }
> = {
  listening: {
    label: 'Listening',
    color: '#e11d48',
    soft: 'rgba(225, 29, 72, 0.10)',
    border: 'rgba(225, 29, 72, 0.32)',
  },
  paused: {
    label: 'Paused',
    color: '#d97706',
    soft: 'rgba(245, 158, 11, 0.11)',
    border: 'rgba(245, 158, 11, 0.34)',
  },
  transcribing: {
    label: 'Transcribing audio',
    color: '#2563eb',
    soft: 'rgba(59, 130, 246, 0.12)',
    border: 'rgba(59, 130, 246, 0.34)',
  },
  refining: {
    label: 'Refining transcript',
    color: '#d97706',
    soft: 'rgba(245, 158, 11, 0.12)',
    border: 'rgba(245, 158, 11, 0.34)',
  },
  refined: {
    label: 'Refined',
    color: '#059669',
    soft: 'rgba(16, 185, 129, 0.12)',
    border: 'rgba(16, 185, 129, 0.34)',
  },
};

interface VoiceWaveformPillProps {
  voicePhase: Exclude<VoicePhase, 'idle' | 'refined'>;
  recording: boolean;
  paused: boolean;
  recordingSeconds: number;
  audioLevels: number[];
}

export function VoiceWaveformPill({
  voicePhase,
  recording,
  paused,
  recordingSeconds,
  audioLevels,
}: VoiceWaveformPillProps) {
  const phaseStyle = VOICE_PHASE_META[voicePhase];
  const isWaveformMode = voicePhase === 'listening' || voicePhase === 'paused';
  const isSpeaking = voicePhase === 'listening' && audioLevels.some((lvl) => lvl >= 0.08);

  return (
    <div
      className="flex h-8 flex-1 min-w-0 items-center justify-between gap-3 rounded-xl border px-3 text-[11px] font-medium transition-colors duration-150"
      style={{
        borderColor: isSpeaking ? phaseStyle.color : phaseStyle.border,
        backgroundColor: phaseStyle.soft,
      }}
    >
      {isWaveformMode ? (
        <span
          className="flex h-5 flex-1 min-w-0 items-center justify-between gap-[2px]"
          style={{
            maskImage: 'linear-gradient(to right, transparent 0%, black 8%, black 92%, transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 8%, black 92%, transparent 100%)',
          }}
          role="meter"
          aria-label={paused ? 'Microphone paused' : isSpeaking ? 'Voice detected' : 'Listening silently'}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(Math.max(0, ...audioLevels) * 100)}
        >
          {audioLevels.map((lvl, idx) => {
            const active = !paused && lvl >= 0.05;
            const barHeight = active ? Math.round(3 + lvl * 17) : 3;
            return (
              <span
                key={idx}
                className="w-[2.5px] shrink-0 rounded-full transition-[height,opacity] duration-75 ease-out"
                style={{
                  height: `${barHeight}px`,
                  backgroundColor: phaseStyle.color,
                  opacity: active ? Math.min(1, 0.55 + lvl * 0.45) : 0.34,
                }}
              />
            );
          })}
        </span>
      ) : (
        <div className="flex items-center gap-2 min-w-0">
          <EqualizerIcon
            active={voicePhase === 'transcribing' || voicePhase === 'refining'}
            color={phaseStyle.color}
            size="sm"
          />
          <span className="font-semibold truncate" style={{ color: phaseStyle.color }}>
            {phaseStyle.label}
          </span>
        </div>
      )}

      {recording && (
        <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[var(--foreground)]">
          {Math.floor(recordingSeconds / 60)}:{String(recordingSeconds % 60).padStart(2, '0')}
        </span>
      )}
    </div>
  );
}
