'use client';

import { RefObject, useEffect, useRef, useState } from 'react';

type UseVoiceDictationArgs = {
  draft: string;
  setDraft: (next: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
};

export function useVoiceDictation({ draft, setDraft, textareaRef }: UseVoiceDictationArgs) {
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const segmentTimerRef = useRef<number | null>(null);
  const recognitionRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const recordingRef = useRef(false);
  const recognitionFailedRef = useRef(false);
  const whisperUnavailableRef = useRef(false);
  const baseDraftRef = useRef('');
  const segmentsRef = useRef<string[]>([]);
  const carryoverLiveRef = useRef('');
  const liveFinalTextRef = useRef('');
  const liveInterimTextRef = useRef('');
  const liveStartIndexRef = useRef(0);
  const liveFinalCountRef = useRef(0);
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!recording) {
      setRecordingSeconds(0);
      return;
    }
    setRecordingSeconds(0);
    const id = window.setInterval(() => {
      setRecordingSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  const clearTimers = () => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (segmentTimerRef.current !== null) {
      window.clearInterval(segmentTimerRef.current);
      segmentTimerRef.current = null;
    }
  };

  const syncDraft = () => {
    const combined = [
      baseDraftRef.current,
      ...segmentsRef.current,
      carryoverLiveRef.current,
      liveFinalTextRef.current,
      liveInterimTextRef.current,
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 25000);
    setDraft(combined);
  };

  const polishFinalText = async (rawText: string) => {
    const cleanedRaw = rawText.trim();
    if (!cleanedRaw || cleanedRaw.length > 3500) return;
    setTranscribing(true);
    try {
      const polishRes = await fetch('/api/v1/chat/voice-polish', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: cleanedRaw }),
      });
      if (polishRes.ok) {
        const data = (await polishRes.json()) as { polished_text?: string };
        const cleaned = (data.polished_text ?? '').trim();
        if (cleaned) {
          segmentsRef.current = [cleaned];
          carryoverLiveRef.current = '';
          liveFinalTextRef.current = '';
          liveInterimTextRef.current = '';
          syncDraft();
        }
      }
    } catch {
      // Keep transcribed segments if polish fails
    } finally {
      setTranscribing(false);
      textareaRef.current?.focus();
    }
  };

  const cancelVoiceRecording = () => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    clearTimers();
    setRecording(false);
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
  };

  useEffect(() => {
    return () => {
      recordingRef.current = false;
      clearTimers();
      recognitionRef.current?.abort();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  const handleToggleRecording = async () => {
    setVoiceError(null);
    if (recording) {
      recordingRef.current = false;
      clearTimers();
      setRecording(false);
      recognitionRef.current?.stop();
      recognitionRef.current = null;

      const activeRecorder = mediaRecorderRef.current;
      if (activeRecorder && activeRecorder.state !== 'inactive') {
        activeRecorder.stop();
      } else {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        window.setTimeout(() => {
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
          const fullText = segmentsRef.current.filter(Boolean).join(' ').trim();
          if (fullText) {
            void polishFinalText(fullText);
          } else {
            setVoiceError('No speech detected. Try speaking closer to the microphone.');
          }
        }, 180);
      }
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setVoiceError('INSECURE_ORIGIN');
      return;
    }

    clearTimers();
    baseDraftRef.current = draft.trim();
    segmentsRef.current = [];
    carryoverLiveRef.current = '';
    liveFinalTextRef.current = '';
    liveInterimTextRef.current = '';
    liveStartIndexRef.current = 0;
    liveFinalCountRef.current = 0;
    recognitionFailedRef.current = false;
    whisperUnavailableRef.current = false;
    uploadQueueRef.current = Promise.resolve();

    const startLiveSpeechPreview = () => {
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
        recognition.lang = 'en-IN';
        liveStartIndexRef.current = 0;
        liveFinalCountRef.current = 0;

        recognition.onresult = (event) => {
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
          recognitionRef.current = null;
          if (!recordingRef.current) return;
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

          if (!recognitionFailedRef.current) {
            if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
            restartTimerRef.current = window.setTimeout(() => {
              restartTimerRef.current = null;
              if (!recordingRef.current || recognitionFailedRef.current) return;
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
    };

    const enqueueAudioSegment = (blob: Blob, segIndex: number, isFinal: boolean) => {
      uploadQueueRef.current = uploadQueueRef.current.then(async () => {
        if (isFinal) setTranscribing(true);
        try {
          if (!whisperUnavailableRef.current && blob.size >= 1200) {
            try {
              const formData = new FormData();
              formData.append('file', blob, 'segment.webm');
              const res = await fetch('/api/v1/chat/transcribe?polish=false', {
                method: 'POST',
                credentials: 'include',
                body: formData,
              });
              if (res.ok) {
                const data = (await res.json()) as { transcript?: string };
                const text = (data.transcript ?? '').trim();
                if (text) {
                  segmentsRef.current[segIndex] = text;
                  syncDraft();
                }
                return;
              }
              if (res.status === 429 || res.status >= 500 || res.status === 503) {
                whisperUnavailableRef.current = true;
                if (recordingRef.current && !recognitionRef.current) {
                  recognitionFailedRef.current = false;
                  startLiveSpeechPreview();
                }
              }
            } catch {
              whisperUnavailableRef.current = true;
              if (recordingRef.current && !recognitionRef.current) {
                recognitionFailedRef.current = false;
                startLiveSpeechPreview();
              }
            }
          }
        } finally {
          if (isFinal) {
            setTranscribing(false);
            const fullText = segmentsRef.current.filter(Boolean).join(' ').trim();
            if (fullText) {
              await polishFinalText(fullText);
            } else {
              setVoiceError('No speech detected. Try speaking closer to the microphone.');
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
          : '';

    const startRecorderSegment = (stream: MediaStream) => {
      const segChunks: BlobPart[] = [];
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) segChunks.push(ev.data);
      };

      recorder.onstop = () => {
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

        const blob = new Blob(segChunks, { type: recorder.mimeType || 'audio/webm' });
        if (!isFinal && streamRef.current) {
          startRecorderSegment(streamRef.current);
        } else {
          mediaRecorderRef.current = null;
          streamRef.current?.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
        }
        enqueueAudioSegment(blob, segIndex, isFinal);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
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

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      recordingRef.current = true;
      setRecording(true);
      startRecorderSegment(stream);
      startLiveSpeechPreview();

      segmentTimerRef.current = window.setInterval(() => {
        if (!recordingRef.current) return;
        const active = mediaRecorderRef.current;
        if (active && active.state === 'recording') active.stop();
      }, 15000);
    } catch (err: unknown) {
      recordingRef.current = false;
      setRecording(false);
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setVoiceError('Microphone permission denied. Allow microphone access for this site in browser settings.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setVoiceError('No microphone found. Please connect or enable a microphone and try again.');
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        setVoiceError('Microphone is busy in another app. Close other apps using the mic and try again.');
      } else if (startLiveSpeechPreview()) {
        recordingRef.current = true;
        setRecording(true);
      } else {
        setVoiceError('Microphone access failed. Check browser permissions and make sure you are on http://localhost:4317.');
      }
    }
  };

  return {
    recording,
    recordingSeconds,
    transcribing,
    voiceError,
    handleToggleRecording,
    cancelVoiceRecording,
  };
}
