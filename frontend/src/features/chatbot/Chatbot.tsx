'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  LoaderCircle,
  MessageSquarePlus,
  PanelLeft,
} from 'lucide-react';
import { useDispatch } from 'react-redux';
import { WorkspaceBottomDock } from '@/components/WorkspaceShell';
import { formatLatencyMs } from '@/components/charts/chartTheme';
import { ApiClient } from '@/lib/apiClient';
import {
  consumePlaygroundModelPreset,
  getSavedDefaultModel,
  loadMessageReactions,
  saveMessageReactions,
} from '@/lib/preferences';
import {
  chatbotApi,
  useGetConversationsQuery,
  useGetModelsQuery,
  useGetProvidersQuery,
} from '@/store/chatbotApi';
import { AIChatInput } from './AIChatInput';
import { ChatHistorySidebar } from './ChatHistorySidebar';
import { API, type Conversation, type Message } from './chatStream';
import {
  flattenMarkdownSnippet,
  MessageTimelineScrubber,
  TimelineTurn,
} from './MessageTimelineScrubber';
import { EmptyChatState } from './components/EmptyChatState';
import { MessageBubble } from './components/MessageBubble';
import { useChatStreamHandler } from './hooks/useChatStreamHandler';
import { useResizableSidebar } from './hooks/useResizableSidebar';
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
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [likedMap, setLikedMap] = useState<Record<string, 'up' | 'down'>>({});
  const [bookmarkedMap, setBookmarkedMap] = useState<Record<string, boolean>>({});
  const [prefillDraft, setPrefillDraft] = useState<{ key: number; text: string } | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [openingChat, setOpeningChat] = useState(false);
  const [activeTurnIndex, setActiveTurnIndex] = useState(0);
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(null);

  const likedMapRef = useRef(likedMap);
  likedMapRef.current = likedMap;
  const bookmarkedMapRef = useRef(bookmarkedMap);
  bookmarkedMapRef.current = bookmarkedMap;

  useEffect(() => {
    const savedReactions = loadMessageReactions();
    setLikedMap(savedReactions.likes);
    setBookmarkedMap(savedReactions.bookmarks);
  }, []);

  useEffect(() => {
    return () => {
      openAbortRef.current?.abort();
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const {
    sidebarContainerRef,
    isSidebarCollapsed,
    sidebarWidth,
    isResizingSidebar,
    isAboutToCollapse,
    handleToggleSidebar,
    handleStartSidebarResize,
    handleResetSidebarWidth,
  } = useResizableSidebar();

  const { ttsLoadingId, playingId, toggleSpeech } = useTextToSpeech(setError);

  const openAbortRef = useRef<AbortController | null>(null);
  const openingIdRef = useRef<string | null>(null);
  const conversationCacheRef = useRef<Map<string, Conversation>>(new Map());
  const bottomRef = useRef<HTMLDivElement>(null);
  const streamScrollRef = useRef<HTMLDivElement>(null);
  const turnRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollRafRef = useRef<number | null>(null);
  const isNearBottomRef = useRef(true);
  const openingChatRef = useRef(false);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const pendingScrollRestoreRef = useRef<string | null>(null);

  const editingIdRef = useRef(editingId);
  editingIdRef.current = editingId;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  openingChatRef.current = openingChat;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const syncInFlightRef = useRef(false);
  const lastSyncAtRef = useRef(0);

  const refreshConversations = useCallback(async () => {
    dispatch(chatbotApi.util.invalidateTags(['Conversations']));
  }, [dispatch]);

  const activeProvider = providers.find((item) => item.id === provider);

  const {
    sending,
    sendingRef,
    elapsedMs,
    handleSendMessage,
    stopGeneration,
    handleRegenerate,
  } = useChatStreamHandler({
    activeId,
    provider,
    model,
    activeProviderConfigured: Boolean(activeProvider?.configured),
    messagesRef,
    conversationCacheRef,
    isNearBottomRef,
    setActiveId,
    setMessages,
    setError,
    setShowScrollToBottom,
    refreshConversations,
  });

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem('vectocore_chat_scroll_positions');
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, number>;
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
            scrollPositionsRef.current.set(k, v);
          }
        }
      }
    } catch {
      // Ignore storage access restrictions
    }
  }, []);

  const persistScrollPosition = useCallback((chatId: string | null, scrollTop: number) => {
    if (!chatId || !Number.isFinite(scrollTop) || scrollTop < 0) return;
    scrollPositionsRef.current.set(chatId, scrollTop);
    try {
      const obj = Object.fromEntries(scrollPositionsRef.current.entries());
      window.sessionStorage.setItem('vectocore_chat_scroll_positions', JSON.stringify(obj));
    } catch {
      // Ignore storage quota / access errors
    }
  }, []);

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
  }, [refreshConversations, sendingRef]);

  useEffect(() => {
    if (providersError) {
      setError('Could not connect to the chatbot service.');
    }
  }, [providersError]);

  useEffect(() => {
    if (initializedModelRef.current || providers.length === 0) return;
    initializedModelRef.current = true;

    const playgroundPreset = consumePlaygroundModelPreset();
    const presetProvider = playgroundPreset
      ? providers.find(
          (item) =>
            item.id === playgroundPreset.provider &&
            item.configured &&
            item.models.includes(playgroundPreset.modelId),
        )
      : undefined;

    if (presetProvider && playgroundPreset) {
      setProvider(presetProvider.id);
      setModel(playgroundPreset.modelId);
      return;
    }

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

  // Restore exact saved scroll position when returning to a conversation
  useEffect(() => {
    if (loading || openingChat || !activeId || messages.length === 0) return;
    if (pendingScrollRestoreRef.current !== activeId) return;

    const savedTop = scrollPositionsRef.current.get(activeId);
    const raf = window.requestAnimationFrame(() => {
      const container = streamScrollRef.current;
      if (container) {
        if (savedTop !== undefined) {
          const clamped = Math.min(savedTop, Math.max(0, container.scrollHeight - container.clientHeight));
          container.scrollTop = clamped;
        }
        const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
        const nearBottom = distanceFromBottom < 120;
        isNearBottomRef.current = nearBottom;
        setShowScrollToBottom(!nearBottom && container.scrollHeight > container.clientHeight + 120);
      }
      pendingScrollRestoreRef.current = null;
    });

    return () => window.cancelAnimationFrame(raf);
  }, [activeId, loading, openingChat, messages.length]);

  const totalCount = conversations.length;
  const currentPositionIndex = activeId ? conversations.findIndex((c) => c.id === activeId) : -1;
  const currentCounterNumber = currentPositionIndex !== -1 ? currentPositionIndex + 1 : totalCount > 0 ? 1 : 0;

  const newConversation = useCallback(() => {
    if (activeIdRef.current && streamScrollRef.current) {
      persistScrollPosition(activeIdRef.current, streamScrollRef.current.scrollTop);
    }
    stopGeneration();
    openAbortRef.current?.abort();
    openingIdRef.current = null;
    pendingScrollRestoreRef.current = null;
    setShowScrollToBottom(false);
    setOpeningChat(false);
    setActiveId(null);
    setMessages([]);
    setError(null);
  }, [persistScrollPosition, stopGeneration]);

  const openConversation = useCallback(
    async (id: string) => {
      if (activeIdRef.current && activeIdRef.current !== id && streamScrollRef.current) {
        persistScrollPosition(activeIdRef.current, streamScrollRef.current.scrollTop);
      }
      stopGeneration();
      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      openingIdRef.current = id;
      pendingScrollRestoreRef.current = id;
      setShowScrollToBottom(false);

      setActiveId(id);
      setError(null);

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
        if (openingIdRef.current !== id || sendingRef.current) return;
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
    },
    [persistScrollPosition, sendingRef, stopGeneration],
  );

  const handleEditPrompt = useCallback((userMsg: Message) => {
    setPrefillDraft({ key: Date.now(), text: userMsg.content });
  }, []);

  const scrollToBottom = useCallback(() => {
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    const container = streamScrollRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    } else {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, []);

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

  const lastAssistantIdx = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return i;
    }
    return -1;
  }, [messages]);

  const timelineTurns = useMemo<TimelineTurn[]>(() => {
    const turns: TimelineTurn[] = [];
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      if (msg.role !== 'user') continue;
      const next = messages[i + 1];
      const assistantMsg = next && next.role === 'assistant' ? next : null;
      const cacheLabel = assistantMsg?.cache_telemetry?.hit
        ? `${assistantMsg.cache_telemetry.cache_source ?? 'Hit'} · ${formatLatencyMs(assistantMsg.cache_telemetry.lookup_latency_ms)}`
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
      if (!container) return;

      const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      const nearBottom = distanceFromBottom < 120;
      isNearBottomRef.current = nearBottom;
      setShowScrollToBottom(!nearBottom && container.scrollHeight > container.clientHeight + 120);

      if (activeIdRef.current && !openingChatRef.current && pendingScrollRestoreRef.current === null) {
        persistScrollPosition(activeIdRef.current, container.scrollTop);
      }

      if (timelineTurns.length === 0) return;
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
  }, [timelineTurns, persistScrollPosition]);

  const handleOpenConversation = useCallback(
    (id: string) => {
      void openConversation(id);
    },
    [openConversation],
  );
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
    setLikedMap((prev) => {
      const next = { ...prev };
      if (next[id] === dir) {
        delete next[id];
      } else {
        next[id] = dir;
      }
      saveMessageReactions(next, bookmarkedMapRef.current);
      return next;
    });
  }, []);

  const handleToggleBookmark = useCallback((id: string) => {
    setBookmarkedMap((prev) => {
      const next = { ...prev };
      if (next[id]) {
        delete next[id];
      } else {
        next[id] = true;
      }
      saveMessageReactions(likedMapRef.current, next);
      return next;
    });
  }, []);

  return (
    <div
      ref={sidebarContainerRef}
      className="relative flex h-full w-full flex-1 overflow-hidden select-text bg-[var(--background)] text-[var(--foreground)] transition-colors duration-200"
    >
      {/* Single stationary top-left Sidebar Toggle (+ quick New Chat when collapsed) */}
      <div className="pointer-events-auto absolute top-2 left-3 z-30 flex items-center gap-1.5">
        <button
          type="button"
          onClick={handleToggleSidebar}
          title={isSidebarCollapsed ? 'Show sidebar (Ctrl+B)' : 'Hide sidebar (Ctrl+B)'}
          aria-label={isSidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)] active:scale-95 cursor-pointer"
        >
          <PanelLeft className="h-4 w-4" />
        </button>
        {isSidebarCollapsed && (
          <>
            <button
              type="button"
              onClick={newConversation}
              title="New chat"
              aria-label="New chat"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)]/90 px-2.5 text-xs font-medium text-[var(--foreground)] shadow-2xs transition hover:bg-[var(--muted)] active:scale-95 cursor-pointer"
            >
              <MessageSquarePlus className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>New chat</span>
            </button>
            <div className="hidden sm:flex items-center gap-1.5 pl-1 text-xs text-[var(--muted-foreground)]">
              <span className="flex h-6 min-w-[24px] px-1.5 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--muted)] text-[11px] font-semibold text-[var(--foreground)] tabular-nums">
                {currentCounterNumber}
              </span>
              <span className="font-medium">of {totalCount}</span>
            </div>
          </>
        )}
      </div>

      <ChatHistorySidebar
        conversations={conversations}
        activeId={activeId}
        currentCounterNumber={currentCounterNumber}
        totalCount={totalCount}
        isCollapsed={isSidebarCollapsed}
        sidebarWidth={sidebarWidth}
        isResizing={isResizingSidebar}
        isAboutToCollapse={isAboutToCollapse}
        onStartResize={handleStartSidebarResize}
        onResetWidth={handleResetSidebarWidth}
        onNewConversation={newConversation}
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
        {isSidebarCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Drag to open sidebar"
            title="Drag right to open sidebar"
            onMouseDown={handleStartSidebarResize}
            onDoubleClick={handleResetSidebarWidth}
            className="group/reopen absolute top-0 left-0 z-20 flex h-full w-2.5 cursor-col-resize items-center justify-start select-none"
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

        <div className="h-12 shrink-0" />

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
            className="custom-scrollbar flex-1 overflow-y-auto px-4 py-4 sm:px-6 lg:pr-12"
          >
            {(loading || (openingChat && !messages.length)) && (
              <div className="flex h-full items-center justify-center text-sm text-[var(--muted-foreground)]">
                <LoaderCircle className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
                {loading ? 'Connecting to workspace models…' : 'Opening conversation…'}
              </div>
            )}

            {!loading && !openingChat && !messages.length && (
              <EmptyChatState
                onSelectPrompt={(prompt) => setPrefillDraft({ key: Date.now(), text: prompt })}
              />
            )}

            {messages.length > 0 && (
              <div className="mx-auto max-w-3xl w-full space-y-4 py-2">
                {messages.map((item, idx) => (
                  <MessageBubble
                    key={item.id}
                    item={item}
                    highlighted={highlightedTurnId === item.id}
                    sending={sending}
                    elapsedMs={elapsedMs}
                    fallbackModel={model}
                    copied={copiedId === item.id}
                    liked={likedMap[item.id]}
                    bookmarked={Boolean(bookmarkedMap[item.id])}
                    ttsLoading={ttsLoadingId === item.id}
                    playing={playingId === item.id}
                    isLastAssistant={idx === lastAssistantIdx}
                    onStop={stopGeneration}
                    onCopy={(m) => void copyMessage(m)}
                    onToggleLike={handleToggleLike}
                    onToggleBookmark={handleToggleBookmark}
                    onToggleSpeech={(m) => void toggleSpeech(m)}
                    onRegenerate={handleRegenerate}
                    onEditPrompt={handleEditPrompt}
                    registerTurnRef={(el) => {
                      if (item.role === 'user') turnRefs.current[item.id] = el;
                    }}
                  />
                ))}
                <div ref={bottomRef} />
              </div>
            )}
          </div>

          {showScrollToBottom && messages.length > 0 && (
            <button
              type="button"
              onClick={scrollToBottom}
              aria-label="Scroll to bottom"
              className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)]/95 px-3 py-1.5 text-xs font-medium text-[var(--foreground)] shadow-md backdrop-blur-md transition-all hover:border-[var(--accent)]/50 hover:bg-[var(--muted)] active:scale-95 cursor-pointer"
            >
              <ArrowDown className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Scroll to bottom</span>
            </button>
          )}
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
            prefillDraft={prefillDraft}
          />
        </div>

        <WorkspaceBottomDock embedded />
      </section>
    </div>
  );
}
