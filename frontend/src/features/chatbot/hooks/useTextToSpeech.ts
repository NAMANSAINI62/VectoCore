'use client';

import { useEffect, useRef, useState } from 'react';
import { getTtsPlaybackRate } from '@/lib/preferences';
import { API, type Message } from '../chatStream';

function splitSpeechChunks(text: string, firstChunkMax = 450, nextChunkMax = 1800): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.length <= firstChunkMax) return [cleaned];
  const sentences = cleaned.split(/(?<=[.!?।])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const activeLimit = () => (chunks.length === 0 ? firstChunkMax : nextChunkMax);
  for (const s of sentences) {
    const maxLen = activeLimit();
    if (s.length > maxLen) {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      const words = s.split(/\s+/);
      let part = '';
      for (const w of words) {
        const limit = activeLimit();
        const candidate = part ? `${part} ${w}` : w;
        if (candidate.length > limit) {
          if (part) chunks.push(part.trim());
          part = w.slice(0, limit);
        } else {
          part = candidate;
        }
      }
      if (part) current = part;
    } else if (current && current.length + 1 + s.length > maxLen) {
      chunks.push(current.trim());
      current = s;
    } else {
      current = current ? `${current} ${s}` : s;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.length > 0 ? chunks : [cleaned.slice(0, firstChunkMax)];
}

export function useTextToSpeech(onError: (msg: string) => void) {
  const [ttsLoadingId, setTtsLoadingId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);

  const ttsCacheRef = useRef<Map<string, string[]>>(new Map());
  const ttsObjectUrlsRef = useRef<Set<string>>(new Set());
  const ttsSessionRef = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const objectUrls = ttsObjectUrlsRef.current;
    const cacheMap = ttsCacheRef.current;
    return () => {
      ttsSessionRef.current += 1;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
      objectUrls.clear();
      cacheMap.clear();
    };
  }, []);

  const stopSpeech = () => {
    ttsSessionRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setPlayingId(null);
  };

  const fetchTtsUrl = async (chunk: string): Promise<string> => {
    const res = await fetch(`${API}/chat/tts`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: chunk }),
    });
    if (!res.ok) throw new Error(`TTS failed (${res.status})`);
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 44) {
      throw new Error('Empty audio payload from TTS endpoint');
    }
    const mime = res.headers.get('content-type') || 'audio/mpeg';
    const blob = new Blob([buf], { type: mime });
    const url = URL.createObjectURL(blob);
    ttsObjectUrlsRef.current.add(url);
    return url;
  };

  const speakWithBrowserFallback = (messageId: string, speakText: string, sessionId: number) => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const voices = window.speechSynthesis.getVoices();
      const naturalVoice =
        voices.find((v) => /aria/i.test(v.name) && /^en/i.test(v.lang)) ||
        voices.find((v) => /neerja|jenny|female|zira|samantha|victoria|karen|moira|tessa/i.test(v.name) && /natural|online|google/i.test(v.name) && /^en/i.test(v.lang)) ||
        voices.find((v) => /natural|online|google/i.test(v.name) && /^en/i.test(v.lang)) ||
        voices.find((v) => /^en/i.test(v.lang));
      const segments = splitSpeechChunks(speakText, 220, 220);
      const speakSegment = (idx: number) => {
        if (ttsSessionRef.current !== sessionId || idx >= segments.length) {
          if (ttsSessionRef.current === sessionId) setPlayingId(null);
          return;
        }
        const utterance = new SpeechSynthesisUtterance(segments[idx]);
        if (naturalVoice) utterance.voice = naturalVoice;
        utterance.volume = 1.0;
        const savedRate = Number(getTtsPlaybackRate()) || 1.0;
        utterance.rate = Math.min(1.5, Math.max(0.75, savedRate));
        utterance.pitch = 1.0;
        utterance.onend = () => speakSegment(idx + 1);
        utterance.onerror = () => {
          if (ttsSessionRef.current === sessionId) setPlayingId(null);
        };
        setPlayingId(messageId);
        window.speechSynthesis.speak(utterance);
      };
      speakSegment(0);
    } else {
      onError('Text-to-speech is not supported in this browser.');
    }
  };

  const toggleSpeech = async (item: Message) => {
    if (playingId === item.id) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      stopSpeech();
      return;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    stopSpeech();

    const cleanSpeechText = item.content
      .replace(/\[(\d+)\]\([^)]+\)/g, '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[*_`#>~-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const speakText = cleanSpeechText || item.content.trim();
    if (!speakText) return;

    const sessionId = ++ttsSessionRef.current;
    const sharedAudio = audioRef.current ?? new Audio();
    sharedAudio.volume = 1.0;
    sharedAudio.muted = false;
    sharedAudio.playbackRate = Number(getTtsPlaybackRate()) || 1.0;
    audioRef.current = sharedAudio;

    const playUrlsSequentially = (urls: string[], index: number) => {
      if (ttsSessionRef.current !== sessionId || index >= urls.length) {
        if (ttsSessionRef.current === sessionId) setPlayingId(null);
        return;
      }
      sharedAudio.onended = () => playUrlsSequentially(urls, index + 1);
      sharedAudio.onerror = () => {
        if (ttsSessionRef.current === sessionId) {
          speakWithBrowserFallback(item.id, speakText, sessionId);
        }
      };
      sharedAudio.src = urls[index];
      sharedAudio.load();
      sharedAudio.playbackRate = Number(getTtsPlaybackRate()) || 1.0;
      setPlayingId(item.id);
      void sharedAudio.play().catch(() => {
        if (ttsSessionRef.current === sessionId) {
          speakWithBrowserFallback(item.id, speakText, sessionId);
        }
      });
    };

    const cachedUrls = ttsCacheRef.current.get(item.id);
    if (cachedUrls && cachedUrls.length > 0) {
      playUrlsSequentially(cachedUrls, 0);
      return;
    }

    setTtsLoadingId(item.id);
    try {
      const chunks = splitSpeechChunks(speakText);
      const firstUrl = await fetchTtsUrl(chunks[0]);
      if (ttsSessionRef.current !== sessionId) {
        URL.revokeObjectURL(firstUrl);
        ttsObjectUrlsRef.current.delete(firstUrl);
        return;
      }
      setTtsLoadingId(null);

      const urls: string[] = [firstUrl];
      const inflight = new Map<number, Promise<string>>();

      const ensureChunk = (idx: number): Promise<string> => {
        if (urls[idx]) return Promise.resolve(urls[idx]);
        const existing = inflight.get(idx);
        if (existing) return existing;
        const p = fetchTtsUrl(chunks[idx]).then((u) => {
          urls[idx] = u;
          inflight.delete(idx);
          return u;
        });
        inflight.set(idx, p);
        return p;
      };

      const playWithPrefetch = async (idx: number) => {
        if (ttsSessionRef.current !== sessionId) return;
        if (idx + 1 < chunks.length) {
          void ensureChunk(idx + 1).catch(() => {});
        }
        sharedAudio.onended = async () => {
          if (ttsSessionRef.current !== sessionId) return;
          const nextIdx = idx + 1;
          if (nextIdx >= chunks.length) {
            ttsCacheRef.current.set(item.id, urls);
            setPlayingId(null);
            return;
          }
          try {
            await ensureChunk(nextIdx);
          } catch {
            if (ttsSessionRef.current === sessionId) {
              speakWithBrowserFallback(item.id, chunks.slice(nextIdx).join(' '), sessionId);
            }
            return;
          }
          void playWithPrefetch(nextIdx);
        };
        sharedAudio.onerror = () => {
          if (ttsSessionRef.current === sessionId) {
            speakWithBrowserFallback(item.id, chunks.slice(idx).join(' '), sessionId);
          }
        };
        sharedAudio.src = urls[idx];
        sharedAudio.load();
        sharedAudio.playbackRate = Number(getTtsPlaybackRate()) || 1.0;
        setPlayingId(item.id);
        await sharedAudio.play();
      };

      await playWithPrefetch(0);
      return;
    } catch {
      // Fallback to browser speech below
    } finally {
      setTtsLoadingId(null);
    }

    if (ttsSessionRef.current === sessionId) {
      speakWithBrowserFallback(item.id, speakText, sessionId);
    }
  };

  return { ttsLoadingId, playingId, toggleSpeech, stopSpeech };
}
