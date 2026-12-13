'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useDispatch } from 'react-redux';
import { cacheApi } from '@/store/cacheApi';
import {
  consumeChatStream,
  type Conversation,
  type Message,
} from '../chatStream';
import { appendLiveTraceEvent } from '../executionTrace';

interface UseChatStreamHandlerArgs {
  activeId: string | null;
  provider: string;
  model: string;
  activeProviderConfigured: boolean;
  messagesRef: React.RefObject<Message[]>;
  conversationCacheRef: React.RefObject<Map<string, Conversation>>;
  isNearBottomRef: React.MutableRefObject<boolean>;
  setActiveId: React.Dispatch<React.SetStateAction<string | null>>;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setShowScrollToBottom: React.Dispatch<React.SetStateAction<boolean>>;
  refreshConversations: () => Promise<void>;
}

/** Pure SSE event transformer for updating in-flight assistant messages cleanly. */
function applyChatStreamEvent(
  current: Message[],
  eventName: string,
  data: Record<string, unknown>,
  ctx: { assistantId: string; userMsgId: string; provider: string; model: string },
): Message[] {
  const { assistantId, userMsgId, provider, model } = ctx;

  if (eventName === 'status.update' && typeof data.message === 'string') {
    const switchedFrom = typeof data.switched_from === 'string' ? data.switched_from : undefined;
    const activeModelLabel = typeof data.active_model === 'string' ? data.active_model : undefined;
    const stage = typeof data.stage === 'string' ? data.stage : '';
    return current.map((item) =>
      item.id === assistantId
        ? {
            ...item,
            status_text: data.message as string,
            execution_trace: item.execution_trace
              ? appendLiveTraceEvent(item.execution_trace, stage, data.message as string, {
                  switchedFrom,
                  activeModel: activeModelLabel,
                })
              : undefined,
            switched_note:
              switchedFrom && activeModelLabel
                ? `Auto-switched: ${switchedFrom} → ${activeModelLabel}`
                : item.switched_note,
          }
        : item,
    );
  }

  if (eventName === 'cache.telemetry') {
    return current.map((item) =>
      item.id === assistantId
        ? {
            ...item,
            cache_telemetry: {
              hit: Boolean(data.hit),
              cache_type: String(data.cache_type ?? ''),
              cache_source: typeof data.cache_source === 'string' ? data.cache_source : undefined,
              detected_language:
                typeof data.detected_language === 'string'
                  ? data.detected_language
                  : typeof data.input_language === 'string'
                    ? data.input_language
                    : undefined,
              effective_response_language:
                typeof data.effective_response_language === 'string'
                  ? data.effective_response_language
                  : undefined,
              similarity_score: typeof data.similarity_score === 'number' ? data.similarity_score : undefined,
              lookup_latency_ms: typeof data.lookup_latency_ms === 'number' ? data.lookup_latency_ms : 0,
              saved_tokens: typeof data.saved_tokens === 'number' ? data.saved_tokens : undefined,
              matched_query: typeof data.matched_query === 'string' ? data.matched_query : undefined,
              current_query: typeof data.current_query === 'string' ? data.current_query : undefined,
              memory_used: typeof data.memory_used === 'boolean' ? data.memory_used : undefined,
              memory_window_messages:
                typeof data.memory_window_messages === 'number' ? data.memory_window_messages : undefined,
              memory_tokens: typeof data.memory_tokens === 'number' ? data.memory_tokens : undefined,
              fact_verification: item.cache_telemetry?.fact_verification ?? null,
            },
          }
        : item,
    );
  }

  if (eventName === 'verification.result') {
    return current.map((item) =>
      item.id === assistantId
        ? {
            ...item,
            cache_telemetry: {
              hit: item.cache_telemetry?.hit ?? false,
              cache_type: item.cache_telemetry?.cache_type ?? 'fetch',
              lookup_latency_ms: item.cache_telemetry?.lookup_latency_ms ?? 0,
              ...item.cache_telemetry,
              fact_verification: {
                status: String(data.status ?? 'skipped'),
                claims_checked: typeof data.claims_checked === 'number' ? data.claims_checked : 0,
                claims_grounded: typeof data.claims_grounded === 'number' ? data.claims_grounded : 0,
                issues_found: Array.isArray(data.issues_found)
                  ? data.issues_found.map((x) => String(x))
                  : [],
                verifier_model: typeof data.verifier_model === 'string' ? data.verifier_model : undefined,
                verifier_provider:
                  typeof data.verifier_provider === 'string' ? data.verifier_provider : undefined,
                latency_ms: typeof data.latency_ms === 'number' ? data.latency_ms : undefined,
                otel_trace_id: typeof data.otel_trace_id === 'string' ? data.otel_trace_id : null,
                sources_checked: typeof data.sources_checked === 'number' ? data.sources_checked : undefined,
                reason: typeof data.reason === 'string' ? data.reason : null,
              },
            },
          }
        : item,
    );
  }

  if (eventName === 'content.delta' && typeof data.content === 'string') {
    return current.map((item) =>
      item.id === assistantId ? { ...item, content: item.content + data.content } : item,
    );
  }

  if (eventName === 'response.complete' && typeof data.message_id === 'string') {
    const switchedFrom = typeof data.switched_from === 'string' ? data.switched_from : undefined;
    const switchReason = typeof data.switch_reason === 'string' ? data.switch_reason : undefined;
    const isBlocked = Boolean(data.blocked);
    return current.map((item) => {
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
          execution_trace: item.execution_trace
            ? {
                ...item.execution_trace,
                finishedAt: Date.now(),
                model: (data.model as string) ?? item.execution_trace.model ?? model,
                switchedFrom: switchedFrom ?? item.execution_trace.switchedFrom,
                switchReason: switchReason ?? item.execution_trace.switchReason,
                blocked: isBlocked,
              }
            : undefined,
          switched_note: switchedFrom
            ? `Auto-switched from ${switchedFrom}${switchReason ? ` (${switchReason})` : ''}`
            : item.switched_note,
        };
      }
      return item;
    });
  }

  if (eventName === 'response.error') {
    const detail =
      typeof data.detail === 'string' && data.detail.trim()
        ? data.detail
        : 'This model is currently experiencing high demand, so use different models.';
    return current.map((item) =>
      item.id === assistantId
        ? {
            ...item,
            is_error: item.content ? item.is_error : true,
            status_text: undefined,
            execution_trace: item.execution_trace
              ? {
                  ...item.execution_trace,
                  finishedAt: Date.now(),
                  errorMessage: detail,
                }
              : undefined,
            content: item.content || detail,
          }
        : item,
    );
  }

  return current;
}

export function useChatStreamHandler({
  activeId,
  provider,
  model,
  activeProviderConfigured,
  messagesRef,
  conversationCacheRef,
  isNearBottomRef,
  setActiveId,
  setMessages,
  setError,
  setShowScrollToBottom,
  refreshConversations,
}: UseChatStreamHandlerArgs) {
  const dispatch = useDispatch();
  const [sending, setSending] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const seqRef = useRef(0);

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

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      sendingRef.current = false;
    };
  }, []);

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    sendingRef.current = false;
    setSending(false);
  }, []);

  const handleSendMessage = useCallback(
    async (text: string) => {
      if (!text || sendingRef.current || !activeProviderConfigured) return;

      // Immediately claim ownership synchronously before React commits so duplicate calls cannot race
      sendingRef.current = true;
      seqRef.current += 1;
      const nowTs = Date.now();
      const userMsgId = `user-${nowTs}-${seqRef.current}`;
      const assistantId = `pending-${nowTs}-${seqRef.current}`;
      const controller = new AbortController();
      abortRef.current = controller;
      const isCurrentStream = () => abortRef.current === controller;
      const timeoutId = window.setTimeout(() => controller.abort('timeout_3m'), 180_000);

      isNearBottomRef.current = true;
      setShowScrollToBottom(false);
      setMessages((current) => [
        ...current,
        { id: userMsgId, role: 'user', content: text },
        {
          id: assistantId,
          role: 'assistant',
          content: '',
          model_id: model,
          status_text: 'Analyzing prompt & preparing workflow…',
          execution_trace: {
            prompt: text,
            startedAt: nowTs,
            model,
            events: [],
          },
        },
      ]);
      setSending(true);
      setError(null);

      let latestConversationId = activeId;
      let sawTerminalEvent = false;
      try {
        await consumeChatStream(
          { conversation_id: activeId, message: text, provider, model, memory_enabled: true },
          controller.signal,
          (evt) => {
            if (!isCurrentStream()) return;
            if (evt.event === 'response.complete' || evt.event === 'response.error') {
              sawTerminalEvent = true;
            }
            if (
              evt.event === 'response.start' &&
              typeof evt.data.conversation_id === 'string' &&
              evt.data.conversation_id.length > 0
            ) {
              latestConversationId = evt.data.conversation_id;
              setActiveId(evt.data.conversation_id);
              return;
            }
            setMessages((current) =>
              applyChatStreamEvent(current, evt.event, evt.data, {
                assistantId,
                userMsgId,
                provider,
                model,
              }),
            );
          },
        );
        if (isCurrentStream() && !sawTerminalEvent && !controller.signal.aborted) {
          const eofDetail = 'Connection ended before the response finished.';
          setMessages((current) =>
            current.map((item) =>
              item.id === assistantId
                ? {
                    ...item,
                    is_error: item.content ? item.is_error : true,
                    status_text: undefined,
                    execution_trace: item.execution_trace
                      ? { ...item.execution_trace, finishedAt: Date.now(), errorMessage: eofDetail }
                      : undefined,
                    content: item.content || eofDetail,
                  }
                : item,
            ),
          );
        }
        if (isCurrentStream()) {
          await refreshConversations();
        }
      } catch (cause) {
        const isTimeout3m = controller.signal.aborted && controller.signal.reason === 'timeout_3m';
        if (!isTimeout3m && ((cause instanceof DOMException && cause.name === 'AbortError') || !isCurrentStream())) {
          return;
        }
        const errMsg = isTimeout3m
          ? "We're sorry — the selected model took longer than 3 minutes to respond, so the request was stopped automatically. Please try again or switch to a faster model."
          : cause instanceof Error
            ? cause.message
            : 'Message generation failed.';
        if (isCurrentStream()) {
          setMessages((current) =>
            current.map((item) =>
              item.id === assistantId
                ? {
                    ...item,
                    is_error: item.content ? item.is_error : true,
                    status_text: undefined,
                    execution_trace: item.execution_trace
                      ? { ...item.execution_trace, finishedAt: Date.now(), errorMessage: errMsg }
                      : undefined,
                    content: item.content || errMsg,
                  }
                : item,
            ),
          );
        }
      } finally {
        window.clearTimeout(timeoutId);
        if (latestConversationId) {
          conversationCacheRef.current?.delete(latestConversationId);
        }
        if (isCurrentStream()) {
          abortRef.current = null;
          sendingRef.current = false;
          setSending(false);
          if (latestConversationId) {
            setActiveId(latestConversationId);
          }
        }
        dispatch(cacheApi.util.invalidateTags(['CacheEntries', 'CacheStats']));
      }
    },
    [
      activeId,
      activeProviderConfigured,
      conversationCacheRef,
      dispatch,
      isNearBottomRef,
      model,
      provider,
      refreshConversations,
      setActiveId,
      setError,
      setMessages,
      setShowScrollToBottom,
    ],
  );

  const handleRegenerate = useCallback(
    (assistantMsg: Message) => {
      if (sendingRef.current) return;
      const currentMsgs = messagesRef.current ?? [];
      const idx = currentMsgs.findIndex((m) => m.id === assistantMsg.id);
      if (idx <= 0) return;
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (currentMsgs[i].role === 'user') {
          const promptText = currentMsgs[i].content.trim();
          if (promptText) {
            void handleSendMessage(promptText);
          }
          return;
        }
      }
    },
    [handleSendMessage, messagesRef],
  );

  return {
    sending,
    sendingRef,
    elapsedMs,
    handleSendMessage,
    stopGeneration,
    handleRegenerate,
  };
}
