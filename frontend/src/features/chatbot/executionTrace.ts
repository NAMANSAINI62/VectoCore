import type {
  TracePreview,
  TraceStep,
  TraceSubsystemId,
  TraceTone,
} from '@/components/execution/ExecutionTraceCard';
import { formatLatencyMs } from '@/components/charts/chartTheme';
import type { Message } from './chatStream';

export type LiveTraceEvent = {
  stage: string;
  message: string;
  atMs: number;
};

export type MessageExecutionTrace = {
  prompt: string;
  startedAt: number;
  finishedAt?: number;
  model?: string;
  events: LiveTraceEvent[];
  switchedFrom?: string;
  switchReason?: string;
  blocked?: boolean;
  errorMessage?: string;
  memoryTriggered?: boolean;
  webSearchTriggered?: boolean;
  searchQuery?: string;
  webSources?: Array<{ label: string; domain?: string }>;
};

export type BuiltExecutionView = {
  title: string;
  statusLabel: string;
  tone: TraceTone;
  steps: TraceStep[];
  preview: TracePreview | null;
  activeSubsystems: TraceSubsystemId[];
  tokensLabel: string | null;
  elapsedMs: number | null;
  progressPct: number;
};

function inferStageFromMessage(stage: string, message: string): string {
  const st = (stage || '').toLowerCase();
  const msg = (message || '').toLowerCase();
  if (st === 'memory' || msg.includes('memory') || msg.includes('history') || msg.includes('context')) {
    return 'memory';
  }
  if (
    st === 'tools' ||
    st.includes('search') ||
    st.includes('fetch') ||
    st.includes('research') ||
    msg.includes('search') ||
    msg.includes('fetch') ||
    msg.includes('web') ||
    msg.includes('source') ||
    msg.includes('reading ')
  ) {
    return 'web_research';
  }
  if (st === 'model_switch' || msg.includes('switching to')) {
    return 'model_switch';
  }
  if (st === 'cache_lookup' || msg.includes('cache') || msg.includes('vector') || msg.includes('redis')) {
    return 'cache_lookup';
  }
  if (st === 'verify' || msg.includes('verifying claims') || msg.includes('fact verif')) {
    return 'verify';
  }
  if (st === 'generating' || msg.includes('generat') || msg.includes('writing') || msg.includes('drafting') || msg.includes('answering')) {
    return 'generating';
  }
  return st || 'guardrails';
}

export function appendLiveTraceEvent(
  prev: MessageExecutionTrace,
  stage: string,
  message: string,
  extra?: { switchedFrom?: string; activeModel?: string },
): MessageExecutionTrace {
  const normalized = inferStageFromMessage(stage, message);
  const events = [...prev.events, { stage: normalized, message, atMs: Date.now() - prev.startedAt }];
  return {
    ...prev,
    model: extra?.activeModel || prev.model,
    switchedFrom: extra?.switchedFrom || prev.switchedFrom,
    memoryTriggered: prev.memoryTriggered || normalized === 'memory',
    webSearchTriggered: prev.webSearchTriggered || normalized === 'web_research',
    searchQuery:
      normalized === 'web_research'
        ? prev.searchQuery || prev.prompt.slice(0, 96)
        : prev.searchQuery,
    events,
  };
}

/**
 * Dynamically constructs 3 to 6+ pipeline steps based on what actually happened
 * for this specific prompt — explicitly marking Skipped, Done, Active, or Blocked.
 */
export function buildMessageExecutionView(
  item: Message,
  isLive: boolean,
  liveElapsedMs: number,
  fallbackModel?: string,
): BuiltExecutionView | null {
  const trace = item.execution_trace;
  const tel = item.cache_telemetry;

  // Always build a pipeline view for every assistant message (live, cached, or loaded from history)
  if (!trace && !tel && !isLive && !item.content) {
    return null;
  }

  const cacheType = (tel?.cache_type || '').toLowerCase();
  const isExactHit = Boolean(tel?.hit && (cacheType === 'exact' || (tel?.cache_source ?? '').toLowerCase().includes('exact')));
  const isSemanticHit = Boolean(tel?.hit && !isExactHit);
  const isFetch = cacheType === 'fetch' || Boolean(trace?.webSearchTriggered);
  const isBlocked = Boolean(trace?.blocked || cacheType === 'blocked' || item.status === 'blocked');
  const isError = Boolean(item.is_error || trace?.errorMessage || cacheType === 'error');
  const usedMemory = Boolean(trace?.memoryTriggered || tel?.memory_used);
  const didSwitch = Boolean(trace?.switchedFrom || item.switched_note);

  const elapsedMs = isLive
    ? liveElapsedMs
    : trace?.finishedAt
      ? Math.max(1, trace.finishedAt - trace.startedAt)
      : tel?.total_latency_ms ?? item.latency_ms ?? tel?.lookup_latency_ms ?? null;

  const lastEvent = trace?.events[trace.events.length - 1];
  const latestStage = lastEvent?.stage ?? 'guardrails';
  const isStreamingText = isLive && item.content.trim().length > 0;

  // Build dynamic stage list — stages expand/shrink cleanly depending on what the request triggers
  const steps: TraceStep[] = [];

  // 1. Guardrails & Policy (always runs first)
  steps.push({
    id: 'guardrails',
    label: 'Guardrails & safety policy',
    subsystem: 'guardrails',
    tone: isBlocked ? 'rose' : 'violet',
    status: isBlocked
      ? 'blocked'
      : isLive && !trace?.events.length
        ? 'active'
        : 'done',
    badge: isBlocked ? 'Blocked' : !isLive || (trace?.events.length ?? 0) > 0 ? 'Safe' : undefined,
  });

  // 2. Short-Term Memory (dynamic: included when memory actually ran)
  if (usedMemory) {
    const memMsgs = tel?.memory_window_messages;
    steps.push({
      id: 'memory',
      label: 'Short-term conversation memory',
      subsystem: 'memory',
      tone: 'violet',
      status: isLive && latestStage === 'memory' && !isStreamingText ? 'active' : 'done',
      badge: memMsgs ? `${memMsgs} msgs` : 'Loaded',
    });
  }

  // 3. Exact Cache
  const exactActive = isLive && latestStage === 'cache_lookup' && !tel && !isStreamingText;
  steps.push({
    id: 'exact_cache',
    label: 'Exact cache lookup',
    subsystem: 'redis',
    tone: 'emerald',
    status: isBlocked
      ? 'skipped'
      : isExactHit
        ? 'done'
        : isFetch
          ? 'skipped'
          : exactActive
            ? 'active'
            : tel || !isLive || isStreamingText || latestStage === 'generating' || latestStage === 'web_research'
              ? 'miss'
              : 'pending',
    detail: isBlocked
      ? 'Stopped by guardrails'
      : isFetch
        ? 'Live web query'
        : isSemanticHit
          ? 'No exact key'
          : undefined,
    badge: isBlocked
      ? 'Skipped'
      : isExactHit
        ? formatLatencyMs(tel?.lookup_latency_ms ?? 1)
        : isFetch
          ? 'Skipped'
          : tel || !isLive || isStreamingText || latestStage === 'generating'
            ? 'Miss'
            : undefined,
  });

  // 4. Semantic Vector Match
  const semActive =
    isLive &&
    latestStage === 'cache_lookup' &&
    !tel &&
    !isStreamingText &&
    liveElapsedMs > 450;
  steps.push({
    id: 'semantic_cache',
    label: 'Semantic vector match',
    subsystem: 'pgvector',
    tone: 'blue',
    status: isBlocked
      ? 'skipped'
      : isExactHit
        ? 'skipped'
        : isFetch
          ? 'skipped'
          : isSemanticHit
            ? 'done'
            : semActive
              ? 'active'
              : tel || !isLive || isStreamingText || latestStage === 'generating' || latestStage === 'web_research'
                ? 'miss'
                : 'pending',
    detail: isExactHit
      ? 'Resolved by Redis'
      : isBlocked
        ? 'Stopped by guardrails'
        : isFetch
          ? 'Live web query'
          : undefined,
    badge: isBlocked || isExactHit || isFetch
      ? 'Skipped'
      : isSemanticHit
        ? tel?.similarity_score !== undefined
          ? `${(tel.similarity_score * 100).toFixed(1)}% · ${formatLatencyMs(tel.lookup_latency_ms)}`
          : formatLatencyMs(tel?.lookup_latency_ms ?? 0)
        : tel || !isLive || isStreamingText || latestStage === 'generating'
          ? 'Miss'
          : undefined,
  });

  // 5. Live Web Research — dynamic: only added when search/fetch actually runs
  if (isFetch) {
    const webActive = isLive && latestStage === 'web_research' && !isStreamingText;
    steps.push({
      id: 'web_research',
      label: 'Live web research',
      subsystem: 'mcp',
      tone: 'blue',
      status: isBlocked
        ? 'skipped'
        : webActive
          ? 'active'
          : isStreamingText || !isLive || latestStage === 'generating' || latestStage === 'verify'
            ? 'done'
            : 'pending',
      badge: isBlocked
        ? 'Skipped'
        : webActive
          ? 'Searching'
          : 'Sources ready',
    });
  }

  // 6. Smart Model Failover — dynamic: only added when auto-switch occurred
  if (didSwitch) {
    const swActive = isLive && latestStage === 'model_switch' && !isStreamingText;
    steps.push({
      id: 'model_switch',
      label: 'Adaptive model failover',
      subsystem: 'llm',
      tone: 'amber',
      status: swActive ? 'active' : 'done',
      detail: trace?.switchedFrom ? `from ${trace.switchedFrom}` : undefined,
      badge: 'Switched',
    });
  }

  // 7. LLM Generation & Cache Store
  const llmSkipped = isBlocked || isExactHit || isSemanticHit;
  const llmActive = isLive && !llmSkipped && (isStreamingText || latestStage === 'generating');
  const llmDone = !llmSkipped && !isError && (!isLive || latestStage === 'verify');
  steps.push({
    id: 'llm',
    label: isExactHit || isSemanticHit ? 'LLM generation' : 'Generate answer & store cache',
    subsystem: 'llm',
    tone: 'emerald',
    status: llmSkipped
      ? 'skipped'
      : isError
        ? 'blocked'
        : llmActive
          ? 'active'
          : llmDone
            ? 'done'
            : 'pending',
    detail: isExactHit
      ? 'Answered from Redis'
      : isSemanticHit
        ? 'Answered from pgvector'
        : isBlocked
          ? 'Stopped by guardrails'
          : undefined,
    badge: llmSkipped
      ? 'Skipped'
      : isError
        ? 'Failed'
        : llmActive
          ? 'Streaming'
          : llmDone
            ? tel?.llm_latency_ms && tel.llm_latency_ms > 0
              ? formatLatencyMs(tel.llm_latency_ms)
              : 'Done'
            : undefined,
  });

  // Note: Fact verification runs silently in the background before display and is audited in /logs.

  // Determine active tone, status label, and middle preview box
  let tone: TraceTone = 'emerald';
  let statusLabel = 'Complete';
  let preview: TracePreview | null = null;

  if (isLive) {
    if (isStreamingText) {
      tone = 'emerald';
      statusLabel = 'Writing answer';
      preview = {
        kind: 'writing',
        title: trace?.model || item.model_id || fallbackModel || 'Assistant',
        snippet: item.content.slice(-220),
        streaming: true,
      };
    } else if (latestStage === 'web_research') {
      tone = 'blue';
      statusLabel = 'Searching web';
      preview = {
        kind: 'search',
        query: trace?.searchQuery || trace?.prompt || 'Live web research',
        sources: trace?.events
          .filter((e) => e.stage === 'web_research')
          .slice(-3)
          .map((e) => ({ label: e.message })),
      };
    } else if (latestStage === 'model_switch') {
      tone = 'amber';
      statusLabel = 'Switching model';
      preview = {
        kind: 'thinking',
        lines: trace?.events.map((e) => e.message) ?? [item.status_text || 'Switching model…'],
      };
    } else if (latestStage === 'cache_lookup') {
      tone = 'blue';
      statusLabel = 'Checking cache';
      preview = {
        kind: 'thinking',
        lines: trace?.events.map((e) => e.message) ?? ['Checking Redis & pgvector semantic cache…'],
      };
    } else if (latestStage === 'memory') {
      tone = 'violet';
      statusLabel = 'Loading memory';
      preview = {
        kind: 'thinking',
        lines: trace?.events.map((e) => e.message) ?? ['Loading conversation context…'],
      };
    } else if (latestStage === 'generating' || latestStage === 'verify') {
      tone = 'amber';
      statusLabel = 'Thinking';
      preview = {
        kind: 'thinking',
        lines: trace?.events.map((e) => e.message) ?? [item.status_text || 'Generating response…'],
      };
    } else {
      tone = 'violet';
      statusLabel = 'Checking safety';
      preview = {
        kind: 'thinking',
        lines: [item.status_text || 'Running guardrails & cache policy…'],
      };
    }
  } else if (isBlocked) {
    tone = 'rose';
    statusLabel = 'Blocked by Guardrails';
    preview = {
      kind: 'summary',
      headline: 'Request blocked by AI Guardrails',
      detail: 'Downstream cache and LLM stages were skipped.',
      tone: 'rose',
    };
  } else if (isError) {
    tone = 'rose';
    statusLabel = 'Request failed';
    preview = {
      kind: 'summary',
      headline: 'Execution interrupted',
      detail: trace?.errorMessage || 'Upstream model did not return a response.',
      tone: 'rose',
    };
  } else if (isExactHit) {
    tone = 'emerald';
    statusLabel = 'Exact Redis Hit';
    preview = {
      kind: 'summary',
      headline: 'Answered directly from Redis exact cache',
      detail: `Semantic lookup & LLM skipped${tel?.saved_tokens ? ` · +${tel.saved_tokens.toLocaleString()} tokens saved` : ''}`,
      tone: 'emerald',
    };
  } else if (isSemanticHit) {
    tone = 'emerald';
    statusLabel = 'Semantic Vector Hit';
    const matchedQ = tel?.matched_query?.trim();
    const currentQ = (tel?.current_query || trace?.prompt || '').trim();
    if (matchedQ && currentQ && matchedQ !== currentQ) {
      preview = {
        kind: 'diff',
        title: 'Matched Cached Query → Current Query',
        subtitle:
          tel?.similarity_score !== undefined
            ? `${(tel.similarity_score * 100).toFixed(1)}% match`
            : undefined,
        before: matchedQ,
        after: currentQ,
      };
    } else {
      preview = {
        kind: 'summary',
        headline: `Matched cached intent in pgvector${tel?.similarity_score !== undefined ? ` (${(tel.similarity_score * 100).toFixed(1)}%)` : ''}`,
        detail: `LLM call avoided${tel?.saved_tokens ? ` · +${tel.saved_tokens.toLocaleString()} tokens saved` : ''}`,
        tone: 'emerald',
      };
    }
  } else if (isFetch) {
    tone = 'blue';
    statusLabel = 'Live Web + LLM';
    preview = {
      kind: 'summary',
      headline: 'Answered with live web research',
      detail: 'Cache skipped for fresh web query · synthesized by LLM',
      tone: 'blue',
    };
  } else {
    tone = 'emerald';
    statusLabel = 'Live LLM Answer';
    preview = {
      kind: 'summary',
      headline: 'Fresh answer generated & cached',
      detail: 'No prior cache match · saved for future instant hits',
      tone: 'emerald',
    };
  }

  const activeSubsystems: TraceSubsystemId[] = isLive
    ? steps.filter((s) => s.status === 'active').map((s) => s.subsystem)
    : steps.filter((s) => s.status === 'done' || s.status === 'blocked').map((s) => s.subsystem);

  const inTok = tel?.input_tokens ?? item.input_tokens ?? 0;
  const outTok = tel?.output_tokens ?? item.output_tokens ?? 0;
  const tokensLabel =
    tel?.saved_tokens && tel.saved_tokens > 0
      ? `+${tel.saved_tokens.toLocaleString()} tok saved`
      : inTok > 0 || outTok > 0
        ? `In ${inTok.toLocaleString()} · Out ${outTok.toLocaleString()}`
        : tel?.memory_tokens && tel.memory_tokens > 0
          ? `${tel.memory_tokens.toLocaleString()} mem tok`
          : null;

  const doneOrSkipped = steps.filter(
    (s) =>
      s.status === 'done' ||
      s.status === 'miss' ||
      s.status === 'skipped' ||
      s.status === 'blocked',
  ).length;
  const progressPct = isLive
    ? Math.min(92, Math.max(14, Math.round((doneOrSkipped / Math.max(1, steps.length)) * 100)))
    : 100;

  return {
    title: 'VectoCore Pipeline',
    statusLabel,
    tone,
    steps,
    preview,
    activeSubsystems,
    tokensLabel,
    elapsedMs,
    progressPct,
  };
}
