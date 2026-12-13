import type { FactVerificationTelemetry } from '@/components/execution/VerificationAuditPanel';

export type TraceTone = 'violet' | 'blue' | 'amber' | 'emerald' | 'rose';

export type TraceStepStatus = 'pending' | 'active' | 'done' | 'miss' | 'skipped' | 'blocked';

export type TraceSubsystemId = 'guardrails' | 'memory' | 'redis' | 'pgvector' | 'mcp' | 'llm';

export interface TraceStep {
  id: string;
  label: string;
  status: TraceStepStatus;
  tone: TraceTone;
  subsystem: TraceSubsystemId;
  detail?: string;
  badge?: string;
}

export type TracePreview =
  | {
      kind: 'search';
      query: string;
      sources?: Array<{ label: string; domain?: string }>;
    }
  | {
      kind: 'thinking';
      lines: string[];
    }
  | {
      kind: 'writing';
      title?: string;
      snippet: string;
      streaming?: boolean;
    }
  | {
      kind: 'diff';
      title: string;
      before: string;
      after: string;
      subtitle?: string;
    }
  | {
      kind: 'summary';
      headline: string;
      detail: string;
      tone?: TraceTone;
    }
  | {
      kind: 'verification';
      verification: FactVerificationTelemetry;
    };

export interface ExecutionTraceCardProps {
  title: string;
  subtitle?: string;
  statusLabel: string;
  tone: TraceTone;
  isLive?: boolean;
  steps: TraceStep[];
  preview?: TracePreview | null;
  activeSubsystems: TraceSubsystemId[];
  modelLabel?: string | null;
  tokensLabel?: string | null;
  elapsedMs?: number | null;
  progressPct?: number;
  onStop?: () => void;
  onReplay?: () => void;
  replaying?: boolean;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

export const TONE_HEX: Record<TraceTone, { main: string; soft: string; border: string; text: string }> = {
  violet: {
    main: '#8b5cf6',
    soft: 'rgba(139, 92, 246, 0.12)',
    border: 'rgba(139, 92, 246, 0.34)',
    text: '#7c3aed',
  },
  blue: {
    main: '#3b82f6',
    soft: 'rgba(59, 130, 246, 0.12)',
    border: 'rgba(59, 130, 246, 0.34)',
    text: '#2563eb',
  },
  amber: {
    main: '#f59e0b',
    soft: 'rgba(245, 158, 11, 0.13)',
    border: 'rgba(245, 158, 11, 0.35)',
    text: '#d97706',
  },
  emerald: {
    main: '#10b981',
    soft: 'rgba(16, 185, 129, 0.12)',
    border: 'rgba(16, 185, 129, 0.35)',
    text: '#059669',
  },
  rose: {
    main: '#ec4899',
    soft: 'rgba(236, 72, 153, 0.12)',
    border: 'rgba(236, 72, 153, 0.35)',
    text: '#db2777',
  },
};

export const SUBSYSTEM_META: Array<{ id: TraceSubsystemId; label: string }> = [
  { id: 'guardrails', label: 'Guardrails' },
  { id: 'memory', label: 'Memory' },
  { id: 'redis', label: 'Redis' },
  { id: 'pgvector', label: 'pgvector' },
  { id: 'mcp', label: 'MCP Web' },
  { id: 'llm', label: 'LLM' },
];
