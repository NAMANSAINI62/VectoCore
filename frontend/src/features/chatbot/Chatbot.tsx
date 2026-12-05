'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  LoaderCircle,
  MessageSquarePlus,
  PanelLeft,
  Sparkles,
} from 'lucide-react';
import { useDispatch } from 'react-redux';
import { ApiClient } from '@/lib/apiClient';
import { getSavedDefaultModel } from '@/lib/preferences';
import { cacheApi, useGetCacheStatsQuery } from '@/store/cacheApi';
import {
  chatbotApi,
  useGetConversationsQuery,
  useGetModelsQuery,
  useGetProvidersQuery,
} from '@/store/chatbotApi';
import { AIChatInput } from './AIChatInput';
import { ChatHistorySidebar } from './ChatHistorySidebar';
import {
  API,
  consumeChatStream,
  type Conversation,
  type Message,
} from './chatStream';
import {
  flattenMarkdownSnippet,
  MessageTimelineScrubber,
  TimelineTurn,
} from './MessageTimelineScrubber';
import { MessageBubble } from './components/MessageBubble';
import { useTextToSpeech } from './hooks/useTextToSpeech';

export function Chatbot() {
  const {
    data: providers = [],
    isLoading: providersLoading,
    error: providersError,
  } = useGetProvidersQuery();
  const { data: models = [], isLoading: modelsLoading } = useGetModelsQuery();
  const { data: conversationsData = [], isLoading: conversationsLoading } = useGetConversationsQuery();

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [provider, setProvider] = useState('groq');
  const [model, setModel] = useState('openai/gpt-oss-20b');
  const loading = providersLoading || modelsLoading || conversationsLoading;
  const initializedModelRef = useRef(false);

  const dispatch = useDispatch();
  const [sending, setSending] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const { data: cacheStats } = useGetCacheStatsQuery({ days: 30 });
  const modelAvgLatencyMs = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of cacheStats?.model_usage ?? []) {
      if (m.avg_latency_ms > 0) map[m.model] = m.avg_latency_ms;
    }
    return map;
  }, [cacheStats]);

  useEffect(() => {
    if (!sending) {
      setElapsedMs(0);
      return;
    }
    const started = performance.now();
    setElapsedMs(0);
    const id = window.setInterval(() => {
      setElapsedMs(Math.round(performance.now() - started));
    }, 100);
    return () => window.clearInterval(id);
  }, [sending]);

  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [likedMap, setLikedMap] = useState<Record<string, 'up' | 'down'>>({});
  const [bookmarkedMap, setBookmarkedMap] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const SIDEBAR_DEFAULT_WIDTH = 280;
  const SIDEBAR_MIN_WIDTH = 210;
  const SIDEBAR_MAX_WIDTH = 420;
  const SIDEBAR_COLLAPSE_SNAP_PX = 130;
  const SIDEBAR_STORAGE_KEY = 'vectocore_sidebar_width';

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const sidebarContainerRef = useRef<HTMLDivElement>(null);
  const lastExpandedWidthRef = useRef<number>(SIDEBAR_DEFAULT_WIDTH);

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

  // Keyboard toggle shortcut (Ctrl+B / Cmd+B) matching desktop sidebar ergonomics
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setIsSidebarCollapsed((prev) => {
          if (prev) {
            setSidebarWidth(lastExpandedWidthRef.current);
          }
          return !prev;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleStartSidebarResize = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsResizingSidebar(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvt: MouseEvent) => {
      const containerLeft = sidebarContainerRef.current?.getBoundingClientRect().left ?? 0;
      const rawWidth = moveEvt.clientX - containerLeft;
      if (rawWidth < SIDEBAR_COLLAPSE_SNAP_PX) {
        setIsSidebarCollapsed(true);
        return;
      }
      const clamped = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(rawWidth)));
      setIsSidebarCollapsed(false);
      setSidebarWidth(clamped);
      lastExpandedWidthRef.current = clamped;
    };

    const onMouseUp = () => {
      setIsResizingSidebar(false);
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
  }, []);

  const handleResetSidebarWidth = useCallback(() => {
    setIsSidebarCollapsed(false);
    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    lastExpandedWidthRef.current = SIDEBAR_DEFAULT_WIDTH;
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(SIDEBAR_DEFAULT_WIDTH));
    } catch {
      // Ignore storage write restrictions
    }
  }, []);

  const [openingChat, setOpeningChat] = useState(false);
  const [activeTurnIndex, setActiveTurnIndex] = useState(0);
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(null);

  const { ttsLoadingId, playingId, toggleSpeech } = useTextToSpeech(setError);

  const abortRef = useRef<AbortController | null>(null);
  const openAbortRef = useRef<AbortController | null>(null);
  const openingIdRef = useRef<string | null>(null);
  const conversationCacheRef = useRef<Map<string, Conversation>>(new Map());
  const bottomRef = useRef<HTMLDivElement>(null);
  const streamScrollRef = useRef<HTMLDivElement>(null);
  const turnRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollRafRef = useRef<number | null>(null);

  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const editingIdRef = useRef(editingId);
  editingIdRef.current = editingId;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const syncInFlightRef = useRef(false);
  const lastSyncAtRef = useRef(0);

  const refreshConversations = useCallback(async () => {
    dispatch(chatbotApi.util.invalidateTags(['Conversations']));
  }, [dispatch]);

  useEffect(() => {
    setConversations((prev) => {
      if (
        prev.length === conversationsData.length &&
        prev.every(
          (c, i) =>
            c.id === conversationsData[i].id &&
            c.title === conversationsData[i].title &&
            c.updated_at === conversationsData[i].updated_at,
        )
      ) {
        return prev;
      }
      return conversationsData;
    });
  }, [conversationsData]);

  useEffect(() => {
    const handleGlobalSync = async () => {
      if (
        syncInFlightRef.current ||
        sendingRef.current ||
        editingIdRef.current !== null ||
        (typeof document !== 'undefined' && document.visibilityState !== 'visible')
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastSyncAtRef.current < 30_000) {
        return;
      }
      lastSyncAtRef.current = now;
      syncInFlightRef.current = true;
      try {
        await refreshConversations();
        const currentActiveId = activeIdRef.current;
        if (currentActiveId && !sendingRef.current) {
          const detail = await ApiClient.get<Conversation>(`${API}/conversations/${currentActiveId}`);
          if (sendingRef.current || activeIdRef.current !== currentActiveId) return;
          conversationCacheRef.current.set(currentActiveId, detail);
          const nextMsgs = detail.messages ?? [];
          const hasLocalBlocked = messagesRef.current.some(
            (m) => m.id.startsWith('blocked-') || m.id.startsWith('blocked-user-'),
          );
          if (!hasLocalBlocked && nextMsgs.length !== messagesRef.current.length) {
            setMessages(nextMsgs);
          }
        }
      } catch {
        // Silent background sync
      } finally {
        syncInFlightRef.current = false;
      }
    };

    window.addEventListener('vectocore:sync', handleGlobalSync);
    return () => window.removeEventListener('vectocore:sync', handleGlobalSync);
  }, [refreshConversations]);

  useEffect(() => {
    if (providersError) {
      setError('Could not connect to the chatbot service.');
    }
  }, [providersError]);

  useEffect(() => {
    if (initializedModelRef.current || providers.length === 0) return;
    initializedModelRef.current = true;

    const savedDefault = getSavedDefaultModel();
    const savedProvider = savedDefault
      ? providers.find(
          (item) => item.id === savedDefault.provider && item.configured && item.models.includes(savedDefault.modelId),
        )
      : undefined;

    if (savedProvider && savedDefault) {
      setProvider(savedProvider.id);
      setModel(savedDefault.modelId);
    } else {
      const defaultProvider =
        providers.find((item) => item.id === 'groq' && item.configured) ??
        providers.find((item) => item.configured) ??
        providers[0];

      if (defaultProvider) {
        setProvider(defaultProvider.id);
        const firstModel = defaultProvider.models[0];
        if (firstModel) setModel(firstModel);
      }
    }
  }, [providers]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (sending) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
    }
  }, [messages.length, sending]);

  useEffect(() => {
    if (!loading && !sending && activeId && messages.length > 0) {
      const raf = requestAnimationFrame(() => {
        if (streamScrollRef.current) {
          streamScrollRef.current.scrollTo({
            top: streamScrollRef.current.scrollHeight,
            behavior: 'smooth',
          });
        } else {
          bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
        }
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [activeId, loading, messages.length, sending]);

  const activeProvider = providers.find((item) => item.id === provider);
  const totalCount = conversations.length;
  const currentPositionIndex = activeId ? conversations.findIndex((c) => c.id === activeId) : -1;
  const currentCounterNumber = currentPositionIndex !== -1 ? currentPositionIndex + 1 : totalCount > 0 ? 1 : 0;

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    openAbortRef.current?.abort();
    openingIdRef.current = null;
    setOpeningChat(false);
    setActiveId(null);
    setMessages([]);
    setError(null);
    setSending(false);
  }, []);

  const openConversation = useCallback(async (id: string) => {
    abortRef.current?.abort();
    openAbortRef.current?.abort();
    const controller = new AbortController();
    openAbortRef.current = controller;
    openingIdRef.current = id;

    setActiveId(id);
    setError(null);
    setSending(false);

    const cached = conversationCacheRef.current.get(id);
    if (cached) {
      setMessages(cached.messages ?? []);
      setProvider(cached.selected_provider);
      setModel(cached.selected_model);
      setOpeningChat(false);
    } else {
      setMessages([]);
      setOpeningChat(true);
    }

    try {
      const conversation = await ApiClient.get<Conversation>(`${API}/conversations/${id}`, controller.signal);
      if (openingIdRef.current !== id) return;
      conversationCacheRef.current.set(id, conversation);
      setMessages(conversation.messages ?? []);
      setProvider(conversation.selected_provider);
      setModel(conversation.selected_model);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      if (openingIdRef.current === id && !cached) {
        setError(cause instanceof Error ? cause.message : 'Could not open conversation.');
      }
    } finally {
      if (openingIdRef.current === id) {
        setOpeningChat(false);
      }
    }
  }, []);

  const handleSendMessage = async (text: string) => {
    if (!text || sending || !activeProvider?.configured) return;

    const nowTs = Date.now();
    const userMsgId = `user-${nowTs}`;
    const assistantId = `pending-${nowTs}`;
    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort('timeout_3m'), 180_000);

    setMessages((current) => [
      ...current,
      { id: userMsgId, role: 'user', content: text },
      { id: assistantId, role: 'assistant', content: '', status_text: 'Analyzing prompt & preparing workflow…' },
    ]);
    setSending(true);
    setError(null);

    let latestConversationId = activeId;
    try {
      await consumeChatStream(
        { conversation_id: activeId, message: text, provider, model, memory_enabled: true },
        controller.signal,
        (evt) => {
          const { event: eventName, data } = evt;
          if (eventName === 'response.start' && typeof data.conversation_id === 'string' && data.conversation_id.length > 0) {
            latestConversationId = data.conversation_id;
            setActiveId(data.conversation_id);
          } else if (eventName === 'status.update' && typeof data.message === 'string') {
            const switchedFrom = typeof data.switched_from === 'string' ? data.switched_from : undefined;
            const activeModelLabel = typeof data.active_model === 'string' ? data.active_model : undefined;
            setMessages((current) =>
              current.map((item) =>
                item.id === assistantId
                  ? {
                      ...item,
                      status_text: data.message as string,
                      switched_note:
                        switchedFrom && activeModelLabel
                          ? `Auto-switched: ${switchedFrom} → ${activeModelLabel}`
                          : item.switched_note,
                    }
                  : item,
              ),
            );
          } else if (eventName === 'cache.telemetry') {
            setMessages((current) =>
              current.map((item) =>
                item.id === assistantId
                  ? {
                      ...item,
                      cache_telemetry: {
                        hit: Boolean(data.hit),
                        cache_type: String(data.cache_type ?? ''),
                        cache_source: typeof data.cache_source === 'string' ? data.cache_source : undefined,
                        effective_response_language:
                          typeof data.effective_response_language === 'string'
                            ? data.effective_response_language
                            : undefined,
                        similarity_score: typeof data.similarity_score === 'number' ? data.similarity_score : undefined,
                        lookup_latency_ms: typeof data.lookup_latency_ms === 'number' ? data.lookup_latency_ms : 0,
                        saved_tokens: typeof data.saved_tokens === 'number' ? data.saved_tokens : undefined,
                        memory_used: typeof data.memory_used === 'boolean' ? data.memory_used : undefined,
                        memory_window_messages:
                          typeof data.memory_window_messages === 'number' ? data.memory_window_messages : undefined,
                        memory_tokens: typeof data.memory_tokens === 'number' ? data.memory_tokens : undefined,
                      },
                    }
                  : item,
              ),
            );
          } else if (eventName === 'content.delta' && typeof data.content === 'string') {
            setMessages((current) =>
              current.map((item) => (item.id === assistantId ? { ...item, content: item.content + data.content } : item)),
            );
          } else if (eventName === 'response.complete') {
            if (typeof data.message_id === 'string') {
              const switchedFrom = typeof data.switched_from === 'string' ? data.switched_from : undefined;
              const switchReason = typeof data.switch_reason === 'string' ? data.switch_reason : undefined;
              const isBlocked = Boolean(data.blocked);
              setMessages((current) =>
                current.map((item) => {
                  if (isBlocked && item.id === userMsgId) {
                    return { ...item, id: `blocked-${userMsgId}` };
                  }
                  if (item.id === assistantId) {
                    return {
                      ...item,
                      id: data.message_id as string,
                      provider: (data.provider as string) ?? provider,
                      model_id: (data.model as string) ?? model,
                      created_at: new Date().toISOString(),
                      status_text: undefined,
                      switched_note: switchedFrom
                        ? `Auto-switched from ${switchedFrom}${switchReason ? ` (${switchReason})` : ''}`
                        : item.switched_note,
                    };
                  }
                  return item;
                }),
              );
            }
          } else if (eventName === 'response.error') {
            const detail =
              typeof data.detail === 'string' && data.detail.trim()
                ? data.detail
                : 'This model is currently experiencing high demand, so use different models.';
            setMessages((current) =>
              current.map((item) =>
                item.id === assistantId
                  ? {
                      ...item,
                      is_error: item.content ? item.is_error : true,
                      status_text: undefined,
                      content: item.content || detail,
                    }
                  : item,
              ),
            );
          }
        },
      );
      await refreshConversations();
    } catch (cause) {
      const isTimeout3m = controller.signal.aborted && controller.signal.reason === 'timeout_3m';
      if (!isTimeout3m && cause instanceof DOMException && cause.name === 'AbortError') return;
      const errMsg = isTimeout3m
        ? "We're sorry — the selected model took longer than 3 minutes to respond, so the request was stopped automatically. Please try again or switch to a faster model."
        : cause instanceof Error
          ? cause.message
          : 'Message generation failed.';
      setMessages((current) =>
        current.map((item) =>
          item.id === assistantId
            ? {
                ...item,
                is_error: item.content ? item.is_error : true,
                status_text: undefined,
                content: item.content || errMsg,
              }
            : item,
        ),
      );
    } finally {
      window.clearTimeout(timeoutId);
      setSending(false);
      abortRef.current = null;
      if (latestConversationId) {
        conversationCacheRef.current.delete(latestConversationId);
        setActiveId(latestConversationId);
      }
      dispatch(cacheApi.util.invalidateTags(['CacheEntries', 'CacheStats']));
    }
  };

  const stopGeneration = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSending(false);
  };

  const renameConversation = async (id: string, nextTitle?: string) => {
    const title = (nextTitle ?? editingTitle).trim();
    if (!title) return;
    try {
      const updated = await ApiClient.patch<Conversation>(`${API}/conversations/${id}`, { title });
      setConversations((current) => current.map((item) => (item.id === id ? { ...item, title: updated.title } : item)));
      setEditingId(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not rename conversation.');
    }
  };

  const deleteConversation = async (id: string) => {
    try {
      await ApiClient.delete(`${API}/conversations/${id}`);
      setConversations((current) => current.filter((item) => item.id !== id));
      if (activeId === id) newConversation();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete conversation.');
    }
  };

  const copyMessage = async (item: Message) => {
    try {
      await navigator.clipboard.writeText(item.content);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setError('Could not copy message to clipboard.');
    }
  };

  const handleModelChange = (newProvider: string, newModelId: string) => {
    setProvider(newProvider);
    setModel(newModelId);
  };

  const timelineTurns = useMemo<TimelineTurn[]>(() => {
    const turns: TimelineTurn[] = [];
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      if (msg.role !== 'user') continue;
      const next = messages[i + 1];
      const assistantMsg = next && next.role === 'assistant' ? next : null;
      const cacheLabel = assistantMsg?.cache_telemetry?.hit
        ? `${assistantMsg.cache_telemetry.cache_source ?? 'Hit'} · ${assistantMsg.cache_telemetry.lookup_latency_ms}ms`
        : assistantMsg?.cache_telemetry?.cache_type === 'fetch'
          ? assistantMsg.cache_telemetry.cache_source?.toLowerCase().includes('search')
            ? 'Search'
            : 'Fetch'
          : null;
      turns.push({
        id: msg.id,
        index: turns.length,
        prompt: msg.content,
        responsePreview: assistantMsg ? flattenMarkdownSnippet(assistantMsg.content || assistantMsg.status_text || '') : '',
        isStreaming: Boolean(sending && assistantMsg && !assistantMsg.content),
        modelId: assistantMsg?.model_id ?? msg.model_id ?? null,
        cacheLabel,
      });
    }
    return turns;
  }, [messages, sending]);

  useEffect(() => {
    if (timelineTurns.length > 0) {
      setActiveTurnIndex((prev) => Math.min(prev, timelineTurns.length - 1));
    } else {
      setActiveTurnIndex(0);
    }
  }, [timelineTurns.length]);

  const scrollToTurn = useCallback((turn: TimelineTurn) => {
    const target = turnRefs.current[turn.id];
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    setActiveTurnIndex(turn.index);
    setHighlightedTurnId(turn.id);
    window.setTimeout(() => {
      setHighlightedTurnId((curr) => (curr === turn.id ? null : curr));
    }, 900);
  }, []);

  const handleStreamScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = streamScrollRef.current;
      if (!container || timelineTurns.length === 0) return;
      const containerTop = container.getBoundingClientRect().top;
      let bestIdx = 0;
      let bestScore = Number.POSITIVE_INFINITY;
      for (let i = 0; i < timelineTurns.length; i += 1) {
        const el = turnRefs.current[timelineTurns[i].id];
        if (!el) continue;
        const offset = el.getBoundingClientRect().top - containerTop;
        const score = Math.abs(offset - 24);
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      setActiveTurnIndex(bestIdx);
    });
  }, [timelineTurns]);

  const handleCollapseSidebar = useCallback(() => setIsSidebarCollapsed(true), []);
  const handleOpenConversation = useCallback((id: string) => {
    void openConversation(id);
  }, [openConversation]);
  const handleStartEditing = useCallback((id: string, title: string) => {
    setEditingId(id);
    setEditingTitle(title);
  }, []);
  const handleCancelEditing = useCallback(() => setEditingId(null), []);
  const handleRenameConversation = useCallback(
    (id: string, nextTitle?: string) => {
      void renameConversation(id, nextTitle);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editingTitle],
  );
  const handleDeleteConversation = useCallback(
    (id: string) => {
      conversationCacheRef.current.delete(id);
      void deleteConversation(id);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeId],
  );

  const handleToggleLike = useCallback((id: string, dir: 'up' | 'down') => {
    setLikedMap((prev) => ({
      ...prev,
      [id]: prev[id] === dir ? undefined! : dir,
    }));
  }, []);

  const handleToggleBookmark = useCallback((id: string) => {
    setBookmarkedMap((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  return (
    <div
      ref={sidebarContainerRef}
      className="relative flex h-full w-full flex-1 overflow-hidden select-text bg-[var(--background)] text-[var(--foreground)] transition-colors duration-200"
    >
      <ChatHistorySidebar
        conversations={conversations}
        activeId={activeId}
        currentCounterNumber={currentCounterNumber}
        totalCount={totalCount}
        isCollapsed={isSidebarCollapsed}
        sidebarWidth={sidebarWidth}
        isResizing={isResizingSidebar}
        onStartResize={handleStartSidebarResize}
        onResetWidth={handleResetSidebarWidth}
        onCollapse={handleCollapseSidebar}
        onOpenConversation={handleOpenConversation}
        editingId={editingId}
        editingTitle={editingTitle}
        onStartEditing={handleStartEditing}
        onChangeEditingTitle={setEditingTitle}
        onCancelEditing={handleCancelEditing}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
      />

      <section className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Collapsed left-edge drag handle so dragging outward smoothly re-opens the sidebar */}
        {isSidebarCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Drag to open sidebar"
            title="Drag right to open sidebar"
            onMouseDown={handleStartSidebarResize}
            onDoubleClick={handleResetSidebarWidth}
            className="group/reopen absolute top-0 left-0 z-30 flex h-full w-2.5 cursor-col-resize items-center justify-start select-none"
          >
            <div
              className={`h-full w-[2px] transition-colors duration-150 ${
                isResizingSidebar
                  ? 'bg-[var(--accent)]'
                  : 'bg-transparent group-hover/reopen:bg-[var(--accent)]/60'
              }`}
            />
          </div>
        )}

        <header className="flex shrink-0 items-center justify-between h-12 border-b border-[var(--border)] bg-[var(--card)]/70 px-3 backdrop-blur-md sm:px-5">
          <div className="flex items-center gap-2">
            {isSidebarCollapsed && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSidebarWidth(lastExpandedWidthRef.current);
                    setIsSidebarCollapsed(false);
                  }}
                  title="Show sidebar (Ctrl+B)"
                  aria-label="Show sidebar"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)] active:scale-95"
                >
                  <PanelLeft className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
                  <span className="flex h-6 min-w-[24px] px-1.5 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--muted)] text-[11px] font-semibold text-[var(--foreground)] tabular-nums">
                    {currentCounterNumber}
                  </span>
                  <span className="font-medium">of {totalCount}</span>
                </div>
              </>
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={newConversation}
              className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] transition hover:bg-[var(--muted)] active:scale-95 shadow-xs"
            >
              <MessageSquarePlus className="h-4 w-4 text-[var(--accent)]" />
              <span>+ New chat</span>
            </button>
          </div>
        </header>

        {(error || (activeProvider && !activeProvider.configured)) && (
          <div
            role="alert"
            className="mx-4 mt-2 rounded-2xl border border-rose-500/30 bg-rose-950/40 p-3.5 text-xs text-rose-200 backdrop-blur-xl sm:mx-6"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div className="flex-1">
                {error ?? `The ${provider} provider is not configured. Ask an administrator to add its backend API key.`}
              </div>
              {error && (
                <button type="button" onClick={() => setError(null)} className="font-semibold underline hover:text-white">
                  Dismiss
                </button>
              )}
            </div>
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 flex-col">
          <MessageTimelineScrubber turns={timelineTurns} activeIndex={activeTurnIndex} onSelectTurn={scrollToTurn} />
          <div
            ref={streamScrollRef}
            onScroll={handleStreamScroll}
            className="custom-scrollbar flex-1 overflow-y-auto px-4 py-4 sm:px-6"
          >
            {(loading || (openingChat && !messages.length)) && (
              <div className="flex h-full items-center justify-center text-sm text-[var(--muted-foreground)]">
                <LoaderCircle className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
                {loading ? 'Connecting to workspace models…' : 'Opening conversation…'}
              </div>
            )}

            {!loading && !openingChat && !messages.length && (
              <div className="mx-auto flex h-full max-w-xl flex-col items-center justify-center text-center">
                <div className="relative flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--card)] text-[var(--accent)] shadow-sm">
                  <Sparkles className="h-5 w-5" />
                </div>
                <h2 className="mt-3 text-xl font-semibold tracking-tight text-[var(--foreground)] sm:text-2xl">
                  What is on your mind?
                </h2>
              </div>
            )}

            {messages.length > 0 && (
              <div className="mx-auto max-w-3xl w-full space-y-4 py-2">
                {messages.map((item) => (
                  <MessageBubble
                    key={item.id}
                    item={item}
                    highlighted={highlightedTurnId === item.id}
                    sending={sending}
                    elapsedMs={elapsedMs}
                    expectedMs={modelAvgLatencyMs[model]}
                    copied={copiedId === item.id}
                    liked={likedMap[item.id]}
                    bookmarked={Boolean(bookmarkedMap[item.id])}
                    ttsLoading={ttsLoadingId === item.id}
                    playing={playingId === item.id}
                    onCopy={(m) => void copyMessage(m)}
                    onToggleLike={handleToggleLike}
                    onToggleBookmark={handleToggleBookmark}
                    onToggleSpeech={(m) => void toggleSpeech(m)}
                    registerTurnRef={(el) => {
                      if (item.role === 'user') turnRefs.current[item.id] = el;
                    }}
                  />
                ))}
                <div ref={bottomRef} />
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 pt-1">
          <AIChatInput
            providers={providers}
            models={models}
            provider={provider}
            model={model}
            onModelChange={handleModelChange}
            onSendMessage={handleSendMessage}
            onStop={stopGeneration}
            sending={sending}
            loading={loading}
          />
        </div>
      </section>
    </div>
  );
}
