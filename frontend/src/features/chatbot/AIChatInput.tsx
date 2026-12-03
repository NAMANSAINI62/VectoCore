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
  ChevronDown,
  LoaderCircle,
  Mic,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import {
  formatProviderLabel,
  Model,
  ModelSelector,
  Provider,
} from './ModelSelector';
import { useVoiceDictation } from './hooks/useVoiceDictation';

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
}: AIChatInputProps) {
  const [draft, setDraft] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const {
    recording,
    recordingSeconds,
    transcribing,
    voiceError,
    handleToggleRecording,
    cancelVoiceRecording,
  } = useVoiceDictation({ draft, setDraft, textareaRef });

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
          <div className="px-2 py-1">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              onKeyDown={handleKeyDown}
              disabled={sending || loading}
              maxLength={25000}
              rows={1}
              placeholder={
                recording
                  ? 'Listening... speak now (click ■ to finish)'
                  : transcribing
                    ? 'Transcribing your voice...'
                    : 'Ask anything...'
              }
              className="h-6 w-full resize-none border-0 bg-transparent p-0 text-[14px] leading-6 text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none focus:ring-0 custom-scrollbar"
              style={{ minHeight: '24px', maxHeight: '180px' }}
            />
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

          <div className="flex items-center justify-between pt-2 gap-2 border-t border-[var(--border)]">
            <Popover className="relative">
              {({ open, close }) => (
                <>
                  <PopoverButton className="group flex h-8 items-center gap-2 rounded-xl px-3 text-xs font-medium text-[var(--foreground)] border border-[var(--border)] bg-[var(--muted)]/60 transition-all duration-150 hover:bg-[var(--muted)] active:scale-95 shadow-sm focus:outline-none">
                    {provider === 'groq' ? (
                      <Zap className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                    )}
                    <span className="font-semibold text-[var(--foreground)] max-w-[150px] sm:max-w-[240px] truncate">
                      {currentModel?.name ?? model}
                    </span>
                    <span className="text-[10px] text-[var(--muted-foreground)] px-1.5 py-0.5 rounded-md bg-[var(--card)] border border-[var(--border)]">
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

            <div className="flex items-center gap-2">
              {recording ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-600 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-rose-600 animate-pulse" />
                  {Math.floor(recordingSeconds / 60)}:{String(recordingSeconds % 60).padStart(2, '0')}
                </span>
              ) : transcribing ? (
                <span className="text-[11px] font-medium text-[var(--muted-foreground)]">Refining...</span>
              ) : (
                <span className="hidden text-[10px] text-neutral-400 sm:inline-block">
                  {draft.length > 0 ? `${draft.length}/25000` : ''}
                </span>
              )}

              <button
                type="button"
                onClick={() => void handleToggleRecording()}
                disabled={sending || loading || transcribing}
                title={recording ? 'Stop recording' : transcribing ? 'Transcribing audio...' : 'Voice input (Speech-to-Text)'}
                aria-label={recording ? 'Stop recording' : 'Voice input'}
                className={`flex h-8 w-8 items-center justify-center rounded-full border transition-all active:scale-95 cursor-pointer ${
                  recording
                    ? 'border-rose-500 bg-rose-600 text-white animate-pulse'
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
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-white shadow-md hover:bg-rose-500 transition-all active:scale-95"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!hasContent || loading || !activeProvider?.configured}
                  title={!activeProvider?.configured ? 'Provider not configured' : 'Send prompt (Enter)'}
                  className={`flex h-8 w-8 items-center justify-center rounded-full transition-all active:scale-95 shadow-md ${
                    hasContent && activeProvider?.configured
                      ? 'bg-blue-600 text-white hover:bg-blue-500 shadow-blue-500/30'
                      : 'bg-white/10 text-neutral-400 cursor-not-allowed'
                  }`}
                >
                  {loading ? (
                    <LoaderCircle className="h-4 w-4 animate-spin text-white" />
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
        <span>Shift + Enter for new line · Enter to send</span>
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
