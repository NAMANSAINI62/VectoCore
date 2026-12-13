const DEFAULT_MODEL_STORAGE_KEY = 'vectocore_default_model';
const VOICE_LANG_STORAGE_KEY = 'vectocore_voice_lang';
const VOICE_POLISH_STORAGE_KEY = 'vectocore_voice_polish';
const TTS_RATE_STORAGE_KEY = 'vectocore_tts_rate';
const PLAYGROUND_PRESET_STORAGE_KEY = 'vectocore_playground_preset';
const MSG_REACTIONS_STORAGE_KEY = 'vectocore_msg_reactions_v1';

export type DefaultModelPreference = {
  provider: string;
  modelId: string;
};

export type VoiceLanguage = 'auto' | 'en-IN' | 'hi-IN' | 'hinglish';
export type TtsPlaybackRate = '0.85' | '1.0' | '1.15' | '1.25';
export type MessageReactions = {
  likes: Record<string, 'up' | 'down'>;
  bookmarks: Record<string, boolean>;
};

const VALID_VOICE_LANGUAGES: ReadonlySet<string> = new Set<VoiceLanguage>([
  'auto',
  'en-IN',
  'hi-IN',
  'hinglish',
]);

const VALID_TTS_RATES: ReadonlySet<string> = new Set<TtsPlaybackRate>([
  '0.85',
  '1.0',
  '1.15',
  '1.25',
]);

export function getSavedDefaultModel(): DefaultModelPreference | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(DEFAULT_MODEL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { provider?: unknown; modelId?: unknown };
    if (typeof parsed.provider === 'string' && typeof parsed.modelId === 'string') {
      return { provider: parsed.provider, modelId: parsed.modelId };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveDefaultModel(provider: string, modelId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DEFAULT_MODEL_STORAGE_KEY, JSON.stringify({ provider, modelId }));
  } catch {
    // Ignore storage errors
  }
}

export function getVoiceLanguage(): VoiceLanguage {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(VOICE_LANG_STORAGE_KEY);
    if (raw && VALID_VOICE_LANGUAGES.has(raw)) {
      return raw as VoiceLanguage;
    }
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function saveVoiceLanguage(lang: VoiceLanguage): void {
  if (typeof window === 'undefined') return;
  try {
    const value: VoiceLanguage = VALID_VOICE_LANGUAGES.has(lang) ? lang : 'auto';
    window.localStorage.setItem(VOICE_LANG_STORAGE_KEY, value);
  } catch {
    // Ignore storage errors
  }
}

export function getVoicePolishEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(VOICE_POLISH_STORAGE_KEY);
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function saveVoicePolishEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_POLISH_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export function getTtsPlaybackRate(): TtsPlaybackRate {
  if (typeof window === 'undefined') return '1.0';
  try {
    const raw = window.localStorage.getItem(TTS_RATE_STORAGE_KEY);
    if (raw && VALID_TTS_RATES.has(raw)) {
      return raw as TtsPlaybackRate;
    }
    return '1.0';
  } catch {
    return '1.0';
  }
}

export function saveTtsPlaybackRate(rate: TtsPlaybackRate): void {
  if (typeof window === 'undefined') return;
  try {
    const value: TtsPlaybackRate = VALID_TTS_RATES.has(rate) ? rate : '1.0';
    window.localStorage.setItem(TTS_RATE_STORAGE_KEY, value);
  } catch {
    // Ignore storage errors
  }
}

export function setPlaygroundModelPreset(provider: string, modelId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PLAYGROUND_PRESET_STORAGE_KEY,
      JSON.stringify({ provider, modelId }),
    );
  } catch {
    // Ignore storage errors
  }
}

export function consumePlaygroundModelPreset(): DefaultModelPreference | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PLAYGROUND_PRESET_STORAGE_KEY);
    if (!raw) return null;
    window.localStorage.removeItem(PLAYGROUND_PRESET_STORAGE_KEY);
    const parsed = JSON.parse(raw) as { provider?: unknown; modelId?: unknown };
    if (
      typeof parsed.provider === 'string' &&
      parsed.provider.length > 0 &&
      typeof parsed.modelId === 'string' &&
      parsed.modelId.length > 0
    ) {
      return { provider: parsed.provider, modelId: parsed.modelId };
    }
    return null;
  } catch {
    return null;
  }
}

export function loadMessageReactions(): MessageReactions {
  if (typeof window === 'undefined') return { likes: {}, bookmarks: {} };
  try {
    const raw = window.localStorage.getItem(MSG_REACTIONS_STORAGE_KEY);
    if (!raw) return { likes: {}, bookmarks: {} };
    const parsed = JSON.parse(raw) as { likes?: unknown; bookmarks?: unknown };
    const likes: Record<string, 'up' | 'down'> = {};
    const bookmarks: Record<string, boolean> = {};

    if (parsed.likes && typeof parsed.likes === 'object') {
      for (const [key, val] of Object.entries(parsed.likes as Record<string, unknown>)) {
        if (val === 'up' || val === 'down') {
          likes[key] = val;
        }
      }
    }

    if (parsed.bookmarks && typeof parsed.bookmarks === 'object') {
      for (const [key, val] of Object.entries(parsed.bookmarks as Record<string, unknown>)) {
        if (val === true) {
          bookmarks[key] = true;
        }
      }
    }

    return { likes, bookmarks };
  } catch {
    return { likes: {}, bookmarks: {} };
  }
}

export function saveMessageReactions(
  likes: Record<string, 'up' | 'down'>,
  bookmarks: Record<string, boolean>,
): void {
  if (typeof window === 'undefined') return;
  try {
    const cleanLikes: Record<string, 'up' | 'down'> = {};
    for (const [key, val] of Object.entries(likes)) {
      if (val === 'up' || val === 'down') {
        cleanLikes[key] = val;
      }
    }
    const cleanBookmarks: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(bookmarks)) {
      if (val === true) {
        cleanBookmarks[key] = true;
      }
    }
    window.localStorage.setItem(
      MSG_REACTIONS_STORAGE_KEY,
      JSON.stringify({ likes: cleanLikes, bookmarks: cleanBookmarks }),
    );
  } catch {
    // Ignore storage errors
  }
}
