'use client';

import { RefObject, useCallback, useEffect, useRef, useState } from 'react';
import {
  getVoiceLanguage,
  getVoicePolishEnabled,
  saveVoiceLanguage,
  type VoiceLanguage,
} from '@/lib/preferences';

type UseVoiceDictationArgs = {
  draft: string;
  setDraft: (next: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
};

const WAVEFORM_BAR_COUNT = 48;
const IDLE_LEVELS: number[] = Array.from({ length: WAVEFORM_BAR_COUNT }, () => 0);
const WAVEFORM_SILENCE_RMS = 0.011;
const VAD_MIN_SEGMENT_MS = 25000;
const VAD_MAX_SEGMENT_MS = 40000;
const VAD_SILENCE_MS = 1200;
const VAD_SILENCE_RMS_THRESHOLD = 0.015;

function resolveSpeechLang(lang: VoiceLanguage): string {
  if (lang === 'hi-IN') return 'hi-IN';
  return 'en-IN';
}

function resolveWhisperLangParam(lang: VoiceLanguage): string | null {
  if (lang === 'en-IN') return 'en';
  if (lang === 'hi-IN') return 'hi';
  return null;
}

export type VoicePhase = 'idle' | 'listening' | 'paused' | 'transcribing' | 'refining' | 'refined';

export function useVoiceDictation({
  draft,
  setDraft,
  textareaRef,
  disabled = false,
}: UseVoiceDictationArgs) {
  const [recording, setRecording] = useState(false);
  const [paused, setPaused] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceLang, setVoiceLangState] = useState<VoiceLanguage>('auto');
  const [audioLevels, setAudioLevels] = useState<number[]>(IDLE_LEVELS);
  const [rawBeforePolish, setRawBeforePolish] = useState<string | null>(null);
  const [polishedAfterText, setPolishedAfterText] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const vadTimerRef = useRef<number | null>(null);
  const recognitionRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const recordingRef = useRef(false);
  const pausedRef = useRef(false);
  const discardedRef = useRef(false);
  const sessionIdRef = useRef(0);
  const finalizedSessionIdRef = useRef(0);
  const pendingMicRef = useRef(false);
  const unmountedRef = useRef(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const deferredRecorderRolloverRef = useRef(false);
  const startRecorderSegmentRef = useRef<((stream: MediaStream, sessionId: number) => void) | null>(null);
  const recognitionFailedRef = useRef(false);
  const whisperUnavailableRef = useRef(false);
  const voiceLangRef = useRef<VoiceLanguage>('auto');
  const baseDraftRef = useRef('');
  const segmentsRef = useRef<string[]>([]);
  const carryoverLiveRef = useRef('');
  const liveFinalTextRef = useRef('');
  const liveInterimTextRef = useRef('');
  const liveStartIndexRef = useRef(0);
  const liveFinalCountRef = useRef(0);
  const segmentStartedAtRef = useRef(0);
  const silenceStartedAtRef = useRef<number | null>(null);
  const hadSpeechInSegmentRef = useRef(false);
  const lastTranscribeErrorRef = useRef<string | null>(null);
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    const saved = getVoiceLanguage();
    setVoiceLangState(saved);
    voiceLangRef.current = saved;
  }, []);

  const setVoiceLang = useCallback((next: VoiceLanguage) => {
    setVoiceLangState(next);
    voiceLangRef.current = next;
    saveVoiceLanguage(next);
  }, []);

  useEffect(() => {
    if (!recording) {
      setRecordingSeconds(0);
      return;
    }
    const id = window.setInterval(() => {
      if (!pausedRef.current) {
        setRecordingSeconds((prev) => prev + 1);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  const stopAudioMeter = useCallback(() => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    analyserRef.current = null;
    if (audioContextRef.current) {
      void audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    setAudioLevels(IDLE_LEVELS);
  }, []);

  const clearTimers = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    stopAudioMeter();
  }, [stopAudioMeter]);

  const composeDraft = useCallback((segments: string[], tailParts: string[]) => {
    return [baseDraftRef.current, ...segments, ...tailParts]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 25000);
  }, []);

  const syncDraft = useCallback(() => {
    const combined = composeDraft(segmentsRef.current, [
      carryoverLiveRef.current,
      liveFinalTextRef.current,
      liveInterimTextRef.current,
    ]);
    setDraft(combined);
  }, [composeDraft, setDraft]);

  const polishFinalText = useCallback(
    async (rawText: string, sid: number) => {
      const cleanedRaw = rawText.trim();
      if (unmountedRef.current || sessionIdRef.current !== sid) return;
      if (!cleanedRaw || cleanedRaw.length > 3500 || !getVoicePolishEnabled()) {
        setRawBeforePolish(null);
        textareaRef.current?.focus();
        return;
      }
      const rawCombinedSnapshot = composeDraft([cleanedRaw], []);
      setPolishing(true);
      setTranscribing(true);
      try {
        const polishRes = await fetch('/api/v1/chat/voice-polish', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleanedRaw }),
        });
        if (unmountedRef.current || sessionIdRef.current !== sid) return;
        if (polishRes.ok) {
          const data = (await polishRes.json()) as { polished_text?: string };
          if (unmountedRef.current || sessionIdRef.current !== sid) return;
          const cleaned = (data.polished_text ?? '').trim();
          if (cleaned) {
            segmentsRef.current = [cleaned];
            carryoverLiveRef.current = '';
            liveFinalTextRef.current = '';
            liveInterimTextRef.current = '';
            syncDraft();
            const polishedCombined = composeDraft([cleaned], []);
            if (polishedCombined !== rawCombinedSnapshot) {
              setRawBeforePolish(rawCombinedSnapshot);
              setPolishedAfterText(polishedCombined);
            }
          }
        }
      } catch {
        // Keep transcribed segments if polish fails
      } finally {
        if (!unmountedRef.current && sessionIdRef.current === sid) {
          setPolishing(false);
          setTranscribing(false);
          textareaRef.current?.focus();
        }
      }
    },
    [composeDraft, syncDraft, textareaRef],
  );

  const undoPolish = useCallback(() => {
    if (!rawBeforePolish) return;
    // Preserve any edits the user made after polishing instead of overwriting them
    if (!polishedAfterText || draftRef.current.trim() === polishedAfterText.trim()) {
      setDraft(rawBeforePolish);
    }
    setRawBeforePolish(null);
    setPolishedAfterText(null);
    textareaRef.current?.focus();
  }, [polishedAfterText, rawBeforePolish, setDraft, textareaRef]);

  const dismissUndoPolish = useCallback(() => {
    setRawBeforePolish(null);
    setPolishedAfterText(null);
  }, []);

  const cancelVoiceRecording = useCallback(() => {
    if (!recordingRef.current && !pendingMicRef.current) return;
    sessionIdRef.current += 1;
    pendingMicRef.current = false;
    deferredRecorderRolloverRef.current = false;
    discardedRef.current = true;
    recordingRef.current = false;
    pausedRef.current = false;
    clearTimers();
    setRecording(false);
    setPaused(false);
    setTranscribing(false);
    setPolishing(false);
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    const activeRecorder = mediaRecorderRef.current;
    if (activeRecorder && activeRecorder.state !== 'inactive') {
      activeRecorder.onstop = null;
      activeRecorder.stop();
    }
    mediaRecorderRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    baseDraftRef.current = '';
    segmentsRef.current = [];
    carryoverLiveRef.current = '';
    liveFinalTextRef.current = '';
    liveInterimTextRef.current = '';
  }, [clearTimers]);

  const discardVoiceRecording = useCallback(() => {
    const previousDraft = baseDraftRef.current;
    cancelVoiceRecording();
    setDraft(previousDraft);
    setVoiceError(null);
    setRawBeforePolish(null);
    setPolishedAfterText(null);
    textareaRef.current?.focus();
  }, [cancelVoiceRecording, setDraft, textareaRef]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      sessionIdRef.current += 1;
      pendingMicRef.current = false;
      deferredRecorderRolloverRef.current = false;
      recordingRef.current = false;
      pausedRef.current = false;
      discardedRef.current = true;
      clearTimers();
      recognitionRef.current?.abort();
      recognitionRef.current = null;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [clearTimers]);

  const startLiveSpeechPreview = useCallback(() => {
    const SpeechRecognitionCtor =
      typeof window !== 'undefined'
        ? ((window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
            .SpeechRecognition ??
            (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition)
        : undefined;
    if (!SpeechRecognitionCtor) return false;
    try {
      const recognition = new SpeechRecognitionCtor() as {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
        abort: () => void;
      };
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = resolveSpeechLang(voiceLangRef.current);
      liveStartIndexRef.current = 0;
      liveFinalCountRef.current = 0;

      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition || pausedRef.current || discardedRef.current) return;
        const finalParts: string[] = [];
        const interimParts: string[] = [];
        let contiguousFinalEnd = liveStartIndexRef.current;
        let stillFinal = true;
        for (let i = liveStartIndexRef.current; i < event.results.length; i += 1) {
          const res = event.results[i];
          const piece = (res?.[0]?.transcript ?? '').trim();
          if (res?.isFinal) {
            if (piece) finalParts.push(piece);
            if (stillFinal) contiguousFinalEnd = i + 1;
          } else {
            stillFinal = false;
            if (piece) interimParts.push(piece);
          }
        }
        liveFinalCountRef.current = contiguousFinalEnd;
        liveFinalTextRef.current = finalParts.join(' ');
        liveInterimTextRef.current = interimParts.join(' ');
        syncDraft();
      };

      recognition.onerror = (ev) => {
        if (recognitionRef.current !== recognition) return;
        const code = ev.error ?? 'unknown';
        if (code === 'no-speech' || code === 'aborted') return;
        recognitionFailedRef.current = true;
        if (streamRef.current) return;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setVoiceError('Microphone permission denied. Please allow microphone access in browser settings.');
        } else if (code === 'audio-capture') {
          setVoiceError('No microphone detected. Check your system microphone and try again.');
        } else if (code === 'network') {
          setVoiceError('Browser speech service unreachable. Try again or allow microphone access for Whisper.');
        } else {
          setVoiceError(`Voice recognition error (${code}). Please try again.`);
        }
      };

      recognition.onend = () => {
        // Ignore stale callbacks from a retiring recognizer so it cannot clobber a replacement
        if (recognitionRef.current !== recognition) return;
        recognitionRef.current = null;
        if (!recordingRef.current || discardedRef.current) return;
        const snapshot = [carryoverLiveRef.current, liveFinalTextRef.current, liveInterimTextRef.current]
          .filter(Boolean)
          .join(' ')
          .trim();
        if (whisperUnavailableRef.current) {
          if (snapshot) segmentsRef.current.push(snapshot);
          carryoverLiveRef.current = '';
        } else {
          carryoverLiveRef.current = snapshot;
        }
        liveFinalTextRef.current = '';
        liveInterimTextRef.current = '';
        syncDraft();

        if (pausedRef.current) return;

        if (!recognitionFailedRef.current) {
          if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
          restartTimerRef.current = window.setTimeout(() => {
            restartTimerRef.current = null;
            if (!recordingRef.current || pausedRef.current || recognitionFailedRef.current) return;
            if (!startLiveSpeechPreview()) recognitionFailedRef.current = true;
          }, 150);
          return;
        }
        if (!streamRef.current) {
          recordingRef.current = false;
          setRecording(false);
        }
      };

      recognition.start();
      recognitionRef.current = recognition;
      return true;
    } catch {
      return false;
    }
  }, [syncDraft]);

  const handleTogglePause = useCallback(() => {
    if (!recordingRef.current) return;
    const nextPaused = !pausedRef.current;
    pausedRef.current = nextPaused;
    setPaused(nextPaused);

    const activeRecorder = mediaRecorderRef.current;
    if (nextPaused) {
      if (activeRecorder && activeRecorder.state === 'recording' && typeof activeRecorder.pause === 'function') {
        try {
          activeRecorder.pause();
        } catch {
          // Ignore pause errors on unsupported browsers
        }
      }
      // Preserve any live speech preview before retiring the recognizer on pause
      const pauseSnapshot = [carryoverLiveRef.current, liveFinalTextRef.current, liveInterimTextRef.current]
        .filter(Boolean)
        .join(' ')
        .trim();
      if (pauseSnapshot) {
        if (whisperUnavailableRef.current) {
          segmentsRef.current.push(pauseSnapshot);
          carryoverLiveRef.current = '';
        } else {
          carryoverLiveRef.current = pauseSnapshot;
        }
        liveFinalTextRef.current = '';
        liveInterimTextRef.current = '';
        syncDraft();
      }
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      setAudioLevels(IDLE_LEVELS);
    } else {
      silenceStartedAtRef.current = null;
      if (deferredRecorderRolloverRef.current && streamRef.current && startRecorderSegmentRef.current) {
        deferredRecorderRolloverRef.current = false;
        try {
          startRecorderSegmentRef.current(streamRef.current, sessionIdRef.current);
        } catch {
          // Ignore resume rollover errors
        }
      } else if (activeRecorder && activeRecorder.state === 'paused' && typeof activeRecorder.resume === 'function') {
        try {
          activeRecorder.resume();
        } catch {
          // Ignore resume errors
        }
      }
      if (!recognitionFailedRef.current && !recognitionRef.current) {
        startLiveSpeechPreview();
      }
    }
  }, [startLiveSpeechPreview, syncDraft]);

  const handleToggleRecording = useCallback(async () => {
    setVoiceError(null);
    if (recordingRef.current) {
      recordingRef.current = false;
      pausedRef.current = false;
      clearTimers();
      setRecording(false);
      setPaused(false);
      recognitionRef.current?.stop();
      recognitionRef.current = null;

      const activeRecorder = mediaRecorderRef.current;
      if (activeRecorder && activeRecorder.state !== 'inactive') {
        setTranscribing(true);
        activeRecorder.stop();
      } else {
        const stopSessionId = sessionIdRef.current;
        deferredRecorderRolloverRef.current = false;
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setTranscribing(true);
        // Drain any in-flight segment uploads before finalizing once for this session
        uploadQueueRef.current = uploadQueueRef.current.then(async () => {
          if (
            unmountedRef.current ||
            discardedRef.current ||
            sessionIdRef.current !== stopSessionId ||
            finalizedSessionIdRef.current === stopSessionId
          ) {
            return;
          }
          finalizedSessionIdRef.current = stopSessionId;
          const tail = [carryoverLiveRef.current, liveFinalTextRef.current, liveInterimTextRef.current]
            .filter(Boolean)
            .join(' ')
            .trim();
          if (tail) {
            segmentsRef.current.push(tail);
            carryoverLiveRef.current = '';
            liveFinalTextRef.current = '';
            liveInterimTextRef.current = '';
            syncDraft();
          }
          setTranscribing(false);
          const fullText = segmentsRef.current.filter(Boolean).join(' ').trim();
          if (fullText) {
            await polishFinalText(fullText, stopSessionId);
          } else {
            setVoiceError(
              lastTranscribeErrorRef.current ||
                'No speech detected. Try speaking closer to the microphone.',
            );
          }
        });
      }
      return;
    }

    if (disabled || transcribing || pendingMicRef.current) return;

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setVoiceError('INSECURE_ORIGIN');
      return;
    }

    clearTimers();
    sessionIdRef.current += 1;
    const activeSessionId = sessionIdRef.current;
    deferredRecorderRolloverRef.current = false;
    voiceLangRef.current = getVoiceLanguage();
    discardedRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    setRawBeforePolish(null);
    baseDraftRef.current = draftRef.current.trim();
    segmentsRef.current = [];
    carryoverLiveRef.current = '';
    liveFinalTextRef.current = '';
    liveInterimTextRef.current = '';
    liveStartIndexRef.current = 0;
    liveFinalCountRef.current = 0;
    recognitionFailedRef.current = false;
    whisperUnavailableRef.current = false;
    lastTranscribeErrorRef.current = null;
    uploadQueueRef.current = Promise.resolve();

    const isActiveSession = (sid: number) =>
      !unmountedRef.current && !discardedRef.current && sessionIdRef.current === sid;

    const enqueueAudioSegment = (blob: Blob, segIndex: number, isFinal: boolean, sid: number) => {
      uploadQueueRef.current = uploadQueueRef.current.then(async () => {
        if (!isActiveSession(sid)) return;
        if (isFinal) setTranscribing(true);
        try {
          if (!whisperUnavailableRef.current && blob.size >= 256) {
            try {
              const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
              const formData = new FormData();
              formData.append('file', blob, `segment.${ext}`);
              const langParam = resolveWhisperLangParam(voiceLangRef.current);
              const queryStr = langParam
                ? `/api/v1/chat/transcribe?polish=false&language=${encodeURIComponent(langParam)}`
                : '/api/v1/chat/transcribe?polish=false';
              const res = await fetch(queryStr, {
                method: 'POST',
                credentials: 'include',
                body: formData,
              });
              if (!isActiveSession(sid)) return;
              if (res.ok) {
                const data = (await res.json()) as { transcript?: string };
                if (!isActiveSession(sid)) return;
                const text = (data.transcript ?? '').trim();
                if (text) {
                  segmentsRef.current[segIndex] = text;
                  syncDraft();
                }
                return;
              }
              if (res.status === 401) {
                lastTranscribeErrorRef.current = 'Session expired. Please sign in again to use voice transcription.';
              } else if (res.status === 429) {
                lastTranscribeErrorRef.current = 'Voice transcription rate limit reached. Wait a few seconds and try again.';
                whisperUnavailableRef.current = true;
              } else if (res.status >= 500 || res.status === 503) {
                let detail = '';
                try {
                  const body = (await res.json()) as { detail?: string };
                  detail = body.detail ? `: ${body.detail}` : '';
                } catch {
                  // Ignore JSON parse errors
                }
                if (!isActiveSession(sid)) return;
                lastTranscribeErrorRef.current = `Voice transcription service error (${res.status}${detail}).`;
                whisperUnavailableRef.current = true;
              } else {
                lastTranscribeErrorRef.current = `Voice transcription failed (${res.status}).`;
              }
              if (whisperUnavailableRef.current && recordingRef.current && !pausedRef.current && !recognitionRef.current) {
                recognitionFailedRef.current = false;
                startLiveSpeechPreview();
              }
            } catch {
              if (!isActiveSession(sid)) return;
              lastTranscribeErrorRef.current = 'Could not reach the transcription server. Make sure the backend is running.';
              whisperUnavailableRef.current = true;
              if (recordingRef.current && !pausedRef.current && !recognitionRef.current) {
                recognitionFailedRef.current = false;
                startLiveSpeechPreview();
              }
            }
          }
        } finally {
          if (isFinal && isActiveSession(sid) && finalizedSessionIdRef.current !== sid) {
            finalizedSessionIdRef.current = sid;
            setTranscribing(false);
            const fullText = segmentsRef.current.filter(Boolean).join(' ').trim();
            if (fullText) {
              await polishFinalText(fullText, sid);
            } else {
              setVoiceError(
                lastTranscribeErrorRef.current ||
                  'No speech detected. Check your microphone input device and try speaking clearly.',
              );
            }
          }
        }
      });
    };

    const preferredMime =
      typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : '';

    const startRecorderSegment = (stream: MediaStream, sid: number) => {
      const segChunks: BlobPart[] = [];
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      segmentStartedAtRef.current = performance.now();
      silenceStartedAtRef.current = null;
      hadSpeechInSegmentRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) segChunks.push(ev.data);
      };

      recorder.onstop = () => {
        if (!isActiveSession(sid)) return;
        const isFinal = !recordingRef.current;
        const placeholderText = isFinal
          ? [carryoverLiveRef.current, liveFinalTextRef.current, liveInterimTextRef.current]
              .filter(Boolean)
              .join(' ')
              .trim()
          : [carryoverLiveRef.current, liveFinalTextRef.current].filter(Boolean).join(' ').trim();

        const segIndex = segmentsRef.current.length;
        segmentsRef.current.push(placeholderText);
        carryoverLiveRef.current = '';
        liveFinalTextRef.current = '';
        liveStartIndexRef.current = liveFinalCountRef.current;
        if (isFinal) liveInterimTextRef.current = '';
        syncDraft();

        const blob = new Blob(segChunks, { type: recorder.mimeType || preferredMime || 'audio/webm' });
        if (!isFinal && streamRef.current) {
          // Defer starting a replacement recorder while paused so audio is never captured while UI says Paused
          if (pausedRef.current) {
            deferredRecorderRolloverRef.current = true;
            mediaRecorderRef.current = null;
          } else {
            startRecorderSegment(streamRef.current, sid);
          }
        } else {
          mediaRecorderRef.current = null;
          streamRef.current?.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        }
        enqueueAudioSegment(blob, segIndex, isFinal, sid);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
    };
    startRecorderSegmentRef.current = startRecorderSegment;

    const installFallbackRotation = () => {
      vadTimerRef.current = window.setInterval(() => {
        if (!recordingRef.current || pausedRef.current) return;
        const active = mediaRecorderRef.current;
        if (active && active.state === 'recording' && performance.now() - segmentStartedAtRef.current >= 18000) {
          active.stop();
        }
      }, 1000);
    };

    const startAudioAnalyserAndVad = (stream: MediaStream) => {
      try {
        const AudioCtx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          installFallbackRotation();
          return;
        }
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.45;
        source.connect(analyser);
        audioContextRef.current = ctx;
        analyserRef.current = analyser;

        const timeData = new Uint8Array(analyser.fftSize);
        const freqData = new Uint8Array(analyser.frequencyBinCount);

        vadTimerRef.current = window.setInterval(() => {
          if (!recordingRef.current || !analyserRef.current) return;
          if (pausedRef.current) {
            setAudioLevels(IDLE_LEVELS);
            return;
          }
          analyserRef.current.getByteTimeDomainData(timeData);
          analyserRef.current.getByteFrequencyData(freqData);

          let sumSq = 0;
          for (let i = 0; i < timeData.length; i += 1) {
            const norm = (timeData[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / timeData.length);

          // Scrolling time-series RMS buffer: new speech enters from the right and scrolls left
          const hasVoiceEnergy = rms >= WAVEFORM_SILENCE_RMS;
          const nextSample = hasVoiceEnergy
            ? Number(Math.min(1, Math.max(0.14, Math.pow(rms * 5.8, 0.72))).toFixed(2))
            : 0;
          setAudioLevels((prev) => [...prev.slice(1), nextSample]);

          // Silence-aware Voice Activity Detection (VAD) chunking
          const now = performance.now();
          const elapsed = now - segmentStartedAtRef.current;
          if (rms >= VAD_SILENCE_RMS_THRESHOLD) {
            hadSpeechInSegmentRef.current = true;
            silenceStartedAtRef.current = null;
          } else if (hadSpeechInSegmentRef.current) {
            if (silenceStartedAtRef.current === null) {
              silenceStartedAtRef.current = now;
            }
          }

          const silenceElapsed =
            silenceStartedAtRef.current !== null ? now - silenceStartedAtRef.current : 0;
          const active = mediaRecorderRef.current;
          if (active && active.state === 'recording') {
            const shouldCutOnPause =
              elapsed >= VAD_MIN_SEGMENT_MS &&
              hadSpeechInSegmentRef.current &&
              silenceElapsed >= VAD_SILENCE_MS;
            const hitMaxCap = elapsed >= VAD_MAX_SEGMENT_MS;
            if (shouldCutOnPause || hitMaxCap) {
              active.stop();
            }
          }
        }, 95);
      } catch {
        installFallbackRotation();
      }
    };

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      if (startLiveSpeechPreview()) {
        whisperUnavailableRef.current = true;
        recordingRef.current = true;
        setRecording(true);
      } else {
        setVoiceError('Voice input is not supported in this browser.');
      }
      return;
    }

    pendingMicRef.current = true;
    let acquiredStream: MediaStream | null = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (!isActiveSession(activeSessionId) || disabledRef.current) {
        if (sessionIdRef.current === activeSessionId) {
          pendingMicRef.current = false;
        }
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      pendingMicRef.current = false;
      acquiredStream = stream;
      startRecorderSegment(stream, activeSessionId);
      streamRef.current = stream;
      recordingRef.current = true;
      setRecording(true);
      startLiveSpeechPreview();
      startAudioAnalyserAndVad(stream);
    } catch (err: unknown) {
      if (acquiredStream) {
        acquiredStream.getTracks().forEach((t) => t.stop());
        acquiredStream = null;
      }
      // Never mutate shared pending/recorder/stream state if a newer session has taken ownership
      if (!isActiveSession(activeSessionId)) return;
      pendingMicRef.current = false;
      mediaRecorderRef.current = null;
      streamRef.current = null;
      recordingRef.current = false;
      setRecording(false);
      if (disabledRef.current) return;
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setVoiceError('Microphone permission denied. Allow microphone access for this site in browser settings.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setVoiceError('No microphone found. Please connect or enable a microphone and try again.');
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        setVoiceError('Microphone is busy in another app. Close other apps using the mic and try again.');
      } else if (startLiveSpeechPreview()) {
        whisperUnavailableRef.current = true;
        recordingRef.current = true;
        setRecording(true);
      } else {
        setVoiceError('Microphone access failed. Check browser permissions and make sure you are on http://localhost:4317.');
      }
    }
  }, [clearTimers, disabled, polishFinalText, startLiveSpeechPreview, syncDraft, transcribing]);

  // Hands-free shortcut: Alt + M toggles voice dictation
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'm') {
        event.preventDefault();
        void handleToggleRecording();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleRecording]);

  const voicePhase: VoicePhase = recording
    ? paused
      ? 'paused'
      : 'listening'
    : polishing
      ? 'refining'
      : transcribing
        ? 'transcribing'
        : rawBeforePolish !== null
          ? 'refined'
          : 'idle';

  return {
    recording,
    paused,
    recordingSeconds,
    transcribing,
    voicePhase,
    rawBeforePolish,
    polishedAfterText,
    voiceError,
    voiceLang,
    setVoiceLang,
    audioLevels,
    canUndoPolish: rawBeforePolish !== null,
    undoPolish,
    dismissUndoPolish,
    handleToggleRecording,
    handleTogglePause,
    cancelVoiceRecording,
    discardVoiceRecording,
  };
}
