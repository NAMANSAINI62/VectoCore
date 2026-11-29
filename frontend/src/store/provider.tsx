'use client';

import React, { useEffect } from 'react';
import { Provider } from 'react-redux';
import { store } from './index';
import { cacheApi } from './cacheApi';

const GLOBAL_SYNC_INTERVAL_MS = 30_000;
const IDLE_PAUSE_MS = 180_000; // Pause background polling after 3 min idle so Render Free Tier can sleep

function GlobalAutoSync() {
  useEffect(() => {
    let lastActivityAt = Date.now();
    let wasPausedForIdle = false;

    const triggerSync = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (Date.now() - lastActivityAt > IDLE_PAUSE_MS) {
        wasPausedForIdle = true;
        return;
      }
      if (
        typeof window !== 'undefined' &&
        (window.location.pathname === '/login' || window.location.pathname === '/register')
      ) {
        return;
      }
      store.dispatch(
        cacheApi.util.invalidateTags(['CacheEntries', 'CacheStats', 'Models'])
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('vectocore:sync'));
      }
    };

    const markActive = () => {
      const shouldResumeSync = wasPausedForIdle;
      lastActivityAt = Date.now();
      if (shouldResumeSync) {
        wasPausedForIdle = false;
        triggerSync();
      }
    };

    const intervalId = window.setInterval(triggerSync, GLOBAL_SYNC_INTERVAL_MS);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        lastActivityAt = Date.now();
        wasPausedForIdle = false;
        triggerSync();
      }
    };
    const handleFocus = () => {
      lastActivityAt = Date.now();
      wasPausedForIdle = false;
      triggerSync();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('pointerdown', markActive, { passive: true });
    window.addEventListener('keydown', markActive, { passive: true });
    window.addEventListener('scroll', markActive, { passive: true });

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('pointerdown', markActive);
      window.removeEventListener('keydown', markActive);
      window.removeEventListener('scroll', markActive);
    };
  }, []);

  return null;
}

export function ReduxProvider({ children }: { children: React.ReactNode }) {
  return (
    <Provider store={store}>
      <GlobalAutoSync />
      {children}
    </Provider>
  );
}
