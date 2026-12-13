'use client';

import {
  FormEvent,
  KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  LoaderCircle,
  Mic,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import {
  formatProviderLabel,
  Model,
  ModelSelector,
  Provider,
} from './ModelSelector';
import { useVoiceDictation } from './hooks/useVoiceDictation';
import { VOICE_PHASE_META, VoiceWaveformPill } from './components/VoiceWaveformPill';
import { EqualizerIcon, InlineWordDiff } from '@/components/execution/ExecutionTraceCard';

export type AIChatInputProps = {
  providers: Provider[];
  models: Model[];
  provider: string;
  model: string;
  onModelChange: (provider: string, modelId: string) => void;
  onSendMessage: (message: string) => void;
  onStop: () => void;
  sending: boolean;
  loading: boolean;
  disabled?: boolean;
  prefillDraft?: { key: number; text: string } | null;
};

export function AIChatInput({
  providers,
  models,
  provider,
  model,
  onModelChange,
  onSendMessage,
  onStop,
  sending,
  loading,
  disabled,
  prefillDraft,
}: AIChatInputProps) {
  const [draft, setDraft] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const {
    recording,
    paused,
    recordingSeconds,
    transcribing,
    voicePhase,
    rawBeforePolish,
    polishedAfterText,
    voiceError,
    audioLevels,
    canUndoPolish,
    undoPolish,
    dismissUndoPolish,
    handleToggleRecording,
    cancelVoiceRecording,
  } = useVoiceDictation({
    draft,
    setDraft,
    textareaRef,
    disabled: Boolean(sending || loading || disabled),
  });

  useEffect(() => {
    if (!prefillDraft) return;
    setDraft(prefillDraft.text);
    dismissUndoPolish();
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(prefillDraft.text.length, prefillDraft.text.length);
      }
    });
  }, [prefillDraft, dismissUndoPolish]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!draft) {
      el.style.height = '24px';
      return;
    }
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, 180);
    el.style.height = `${Math.max(nextHeight, 24)}px`;
    if (recording) {
      el.scrollTop = el.scrollHeight;
    }
  }, [draft, recording]);

  const activeProvider = providers.find((p) => p.id === provider);
  const currentModel =
    models.find((m) => m.id === model && m.provider === provider) ??
    models.find((m) => m.id === model);

  const handleSubmit = (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || sending || loading || disabled || !activeProvider?.configured) return;
    cancelVoiceRecording();
    dismissUndoPolish();
    onSendMessage(text);
    setDraft('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const hasContent = draft.trim().length > 0;

  return (
    <div className="w-full relative px-4 pb-2 sm:px-6">
      <div
        className={`mx-auto max-w-3xl relative rounded-2xl border transition-all duration-200 ease-out ${
          isFocused || hasContent
            ? 'border-[var(--accent)]/50 shadow-lg ring-1 ring-[var(--accent)]/20'
            : 'border-[var(--border)] shadow-md hover:border-[var(--accent)]/30'
        }`}
        style={{
          backgroundColor: 'var(--card)',
          color: 'var(--foreground)',
        }}
      >
        <form onSubmit={handleSubmit} className="flex flex-col p-2.5 sm:p-3">
          <div className="px-2.5 py-1.5">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (canUndoPolish) dismissUndoPolish();
              }}
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              onKeyDown={handleKeyDown}
              disabled={sending || loading}
              maxLength={25000}
              rows={1}
              placeholder={
                recording
                  ? paused
                    ? 'Recording paused'
                    : 'Listening...'
                  : transcribing
                    ? 'Refining your voice transcript...'
                    : 'Ask anything...'
              }
              className="h-6 w-full resize-none border-0 bg-transparent p-0 text-[14.5px] leading-6 text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none focus:ring-0 custom-scrollbar"
              style={{ minHeight: '24px', maxHeight: '180px' }}
            />

            {voicePhase === 'refined' && rawBeforePolish && polishedAfterText && (
              <div
                className="mt-2 overflow-hidden rounded-xl border transition-all duration-200"
                style={{
                  borderColor: VOICE_PHASE_META.refined.border,
                  backgroundColor: VOICE_PHASE_META.refined.soft,
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <EqualizerIcon active={false} color={VOICE_PHASE_META.refined.color} size="sm" />
                    <span className="font-semibold" style={{ color: VOICE_PHASE_META.refined.color }}>
                      Auto-corrected transcript
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={dismissUndoPolish}
                      className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white transition hover:opacity-90 cursor-pointer"
                      style={{ backgroundColor: VOICE_PHASE_META.refined.color }}
                    >
                      <Check className="h-3 w-3 stroke-[2.5]" />
                      <span>Accept</span>
                    </button>
                    <button
                      type="button"
                      onClick={undoPolish}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-semibold text-rose-600 transition hover:bg-rose-500/10 cursor-pointer"
                    >
                      <X className="h-3 w-3 stroke-[2.5]" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
                <div className="custom-scrollbar max-h-28 overflow-y-auto border-t border-[var(--border)]/60 bg-[var(--card)]/92 px-3 py-2">
                  <InlineWordDiff before={rawBeforePolish} after={polishedAfterText} />
                </div>
              </div>
            )}

            {voiceError && (
              <p className="mt-1 text-[11px] font-medium text-rose-600">
                {voiceError === 'INSECURE_ORIGIN' ? (
                  <>
                    Microphone is blocked on LAN HTTP URLs.{' '}
                    <a
                      href={`http://localhost:${typeof window !== 'undefined' && window.location.port ? window.location.port : '4317'}${typeof window !== 'undefined' ? window.location.pathname : '/playground'}`}
                      className="underline font-semibold hover:opacity-80"
                    >
                      Open on http://localhost:4317
                    </a>{' '}
                    to use voice input.
                  </>
                ) : (
                  voiceError
                )}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between pt-2.5 gap-2 border-t border-[var(--border)]">
            <div className="flex flex-1 items-center gap-2 min-w-0">
              <Popover className="relative">
                {({ open, close }) => (
                  <>
                    <PopoverButton className="group flex h-8 items-center gap-2 rounded-xl px-3 text-xs font-medium text-[var(--foreground)] border border-[var(--border)] bg-[var(--muted)]/60 transition-all duration-150 hover:bg-[var(--muted)] active:scale-95 shadow-sm focus:outline-none cursor-pointer">
                      {provider === 'groq' ? (
                        <Zap className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                      )}
                      <span className="font-semibold text-[var(--foreground)] max-w-[130px] sm:max-w-[210px] truncate">
                        {currentModel?.name ?? model}
                      </span>
                      <span className="text-[10.5px] text-[var(--muted-foreground)] px-1.5 py-0.5 rounded-md bg-[var(--card)] border border-[var(--border)]">
                        {formatProviderLabel(provider)}
                      </span>
                      <ChevronDown
                        className={`h-3 w-3 text-[var(--muted-foreground)] transition-transform duration-200 ${
                          open ? 'rotate-180' : ''
                        }`}
                      />
                    </PopoverButton>

                    <PopoverPanel className="absolute bottom-full left-0 pb-2 z-50 focus:outline-none">
                      <ModelSelector
                        isOpen={open}
                        onClose={close}
                        models={models}
                        providers={providers}
                        currentProvider={provider}
                        currentModelId={model}
                        onSelectModel={(newProvider, newModelId) => {
                          onModelChange(newProvider, newModelId);
                          close();
                        }}
                      />
                    </PopoverPanel>
                  </>
                )}
              </Popover>

              {/* Inline Live Voice Waveform Pill stretching from Model Selector to Stop button */}
              {(voicePhase === 'listening' ||
                voicePhase === 'paused' ||
                voicePhase === 'transcribing' ||
                voicePhase === 'refining') && (
                <VoiceWaveformPill
                  voicePhase={voicePhase}
                  recording={recording}
                  paused={paused}
                  recordingSeconds={recordingSeconds}
                  audioLevels={audioLevels}
                />
              )}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => void handleToggleRecording()}
                disabled={sending || loading || transcribing}
                title={
                  recording
                    ? 'Finish recording (Alt+M)'
                    : transcribing
                      ? 'Transcribing audio...'
                      : 'Voice input (Alt+M)'
                }
                aria-label={recording ? 'Stop recording' : 'Voice input'}
                className={`flex h-8 w-8 items-center justify-center rounded-full border transition-all active:scale-95 cursor-pointer ${
                  recording
                    ? 'border-rose-500 bg-rose-600 text-white'
                    : 'border-[var(--border)] bg-[var(--muted)]/70 text-[var(--foreground)] hover:bg-[var(--muted)]'
                } disabled:opacity-45 disabled:cursor-not-allowed`}
              >
                {transcribing ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : recording ? (
                  <Square className="h-3 w-3 fill-current" />
                ) : (
                  <Mic className="h-3.5 w-3.5" />
                )}
              </button>

              {sending ? (
                <button
                  type="button"
                  onClick={onStop}
                  title="Stop generation"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-white shadow-md hover:bg-rose-500 transition-all active:scale-95 cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!hasContent || loading || !activeProvider?.configured}
                  title={!activeProvider?.configured ? 'Provider not configured' : 'Send prompt (Enter)'}
                  className={`flex h-8 w-8 items-center justify-center rounded-full transition-all active:scale-95 shadow-sm ${
                    hasContent && activeProvider?.configured
                      ? 'bg-[var(--accent)] text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer'
                      : 'bg-[var(--muted)] text-[var(--muted-foreground)] opacity-60 cursor-not-allowed'
                  }`}
                >
                  {loading ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowUp className="h-4 w-4 stroke-[2.5]" />
                  )}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>

      <div className="mx-auto mt-1.5 flex max-w-3xl flex-wrap items-center justify-between gap-2 px-3 text-[11px] text-[var(--muted-foreground)]">
        <span>Shift + Enter for new line · Enter to send · Alt + M for voice</span>
        <span className="truncate">
          <span className="font-medium text-[var(--foreground)]">
            {formatProviderLabel(provider)}
          </span>{' '}
          / <span className="font-semibold text-[var(--foreground)]">{currentModel?.name ?? model}</span>
        </span>
      </div>
    </div>
  );
}
