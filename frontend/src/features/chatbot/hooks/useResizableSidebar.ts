'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

const SIDEBAR_DEFAULT_WIDTH = 280;
const SIDEBAR_MIN_WIDTH = 210;
const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_COLLAPSE_SNAP_PX = 115;
const SIDEBAR_REOPEN_SNAP_PX = 170;
const SIDEBAR_STORAGE_KEY = 'vectocore_sidebar_width';

export function useResizableSidebar() {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [isAboutToCollapse, setIsAboutToCollapse] = useState(false);
  const sidebarContainerRef = useRef<HTMLDivElement>(null);
  const lastExpandedWidthRef = useRef<number>(SIDEBAR_DEFAULT_WIDTH);
  const collapsedDuringDragRef = useRef<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.innerWidth < 768) {
      setIsSidebarCollapsed(true);
    }
    try {
      const saved = Number(window.localStorage.getItem(SIDEBAR_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= SIDEBAR_MIN_WIDTH && saved <= SIDEBAR_MAX_WIDTH) {
        setSidebarWidth(saved);
        lastExpandedWidthRef.current = saved;
      }
    } catch {
      // Ignore storage access restrictions
    }
  }, []);

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarCollapsed((prev) => {
      if (prev) {
        setSidebarWidth(lastExpandedWidthRef.current);
      }
      return !prev;
    });
  }, []);

  // Keyboard toggle shortcut (Ctrl+B / Cmd+B) matching desktop sidebar ergonomics
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        handleToggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleSidebar]);

  const handleStartSidebarResize = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsResizingSidebar(true);
      collapsedDuringDragRef.current = isSidebarCollapsed;
      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';

      const onMouseMove = (moveEvt: MouseEvent) => {
        const containerLeft = sidebarContainerRef.current?.getBoundingClientRect().left ?? 0;
        const rawWidth = moveEvt.clientX - containerLeft;
        const dynamicMaxWidth = Math.min(
          SIDEBAR_MAX_WIDTH,
          Math.max(SIDEBAR_MIN_WIDTH, Math.floor(window.innerWidth * 0.4)),
        );

        // Hysteresis prevents rapid open/close jitter around the collapse threshold
        if (!collapsedDuringDragRef.current) {
          if (rawWidth < SIDEBAR_COLLAPSE_SNAP_PX) {
            collapsedDuringDragRef.current = true;
            setIsAboutToCollapse(false);
            setIsSidebarCollapsed(true);
            return;
          }
          setIsAboutToCollapse(rawWidth < SIDEBAR_REOPEN_SNAP_PX);
          const clamped = Math.min(dynamicMaxWidth, Math.max(SIDEBAR_MIN_WIDTH, Math.round(rawWidth)));
          setSidebarWidth(clamped);
          lastExpandedWidthRef.current = clamped;
        } else if (rawWidth > SIDEBAR_REOPEN_SNAP_PX) {
          collapsedDuringDragRef.current = false;
          setIsAboutToCollapse(false);
          const clamped = Math.min(dynamicMaxWidth, Math.max(SIDEBAR_MIN_WIDTH, Math.round(rawWidth)));
          setIsSidebarCollapsed(false);
          setSidebarWidth(clamped);
          lastExpandedWidthRef.current = clamped;
        }
      };

      const onMouseUp = () => {
        setIsResizingSidebar(false);
        setIsAboutToCollapse(false);
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        try {
          window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(lastExpandedWidthRef.current));
        } catch {
          // Ignore storage write restrictions
        }
      };

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    },
    [isSidebarCollapsed],
  );

  const handleResetSidebarWidth = useCallback(() => {
    setIsSidebarCollapsed(false);
    setIsAboutToCollapse(false);
    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    lastExpandedWidthRef.current = SIDEBAR_DEFAULT_WIDTH;
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(SIDEBAR_DEFAULT_WIDTH));
    } catch {
      // Ignore storage write restrictions
    }
  }, []);

  return {
    sidebarContainerRef,
    isSidebarCollapsed,
    sidebarWidth,
    isResizingSidebar,
    isAboutToCollapse,
    handleToggleSidebar,
    handleStartSidebarResize,
    handleResetSidebarWidth,
  };
}
