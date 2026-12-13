'use client';

import React from 'react';
import { Check, AlertTriangle, Minus } from 'lucide-react';
import { formatLatencyMs, formatModelShortName } from '@/components/charts/chartTheme';

export interface FactVerificationTelemetry {
  status: 'verified' | 'corrected' | 'partial' | 'skipped' | string;
  claims_checked: number;
  claims_grounded: number;
  issues_found: string[];
  verifier_model?: string;
  verifier_provider?: string;
  latency_ms?: number;
  otel_trace_id?: string | null;
  sources_checked?: number;
  reason?: string | null;
}

export function getVerificationBadge(v: FactVerificationTelemetry): string {
  switch (v.status) {
    case 'verified':
      return 'Verified';
    case 'corrected':
      return 'Corrected';
    case 'partial':
      return 'Partial';
    default:
      return 'Skipped';
  }
}

export function getVerificationDetail(v: FactVerificationTelemetry): string | undefined {
  if (v.status === 'skipped') {
    return v.reason ? v.reason.replace(/_/g, ' ') : 'Unavailable';
  }
  const parts: string[] = [];
  if (v.claims_checked > 0) {
    parts.push(`${v.claims_grounded}/${v.claims_checked} claims grounded`);
  }
  if (v.status === 'corrected' && v.issues_found.length > 0) {
    parts.push(`${v.issues_found.length} fixed`);
  }
  if (v.latency_ms && v.latency_ms > 0) {
    parts.push(formatLatencyMs(v.latency_ms));
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export function VerificationAuditPanel({
  verification,
}: {
  verification: FactVerificationTelemetry;
}) {
  const isVerified = verification.status === 'verified';
  const isCorrected = verification.status === 'corrected';
  const isSkipped = verification.status === 'skipped';

  const iconStyle = isVerified
    ? { backgroundColor: 'rgba(16, 185, 129, 0.12)', color: '#059669' }
    : isCorrected || verification.status === 'partial'
      ? { backgroundColor: 'rgba(245, 158, 11, 0.13)', color: '#d97706' }
      : { backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' };

  const headline = isVerified
    ? 'Claims grounded against retrieved sources'
    : isCorrected
      ? 'Unsupported claim corrected before display'
      : verification.status === 'partial'
        ? 'Mostly grounded — minor details unconfirmed'
        : 'Fact verification skipped (fail-open)';

  const metaParts: string[] = [];
  if (verification.claims_checked > 0) {
    metaParts.push(`${verification.claims_grounded}/${verification.claims_checked} claims grounded`);
  }
  if (verification.sources_checked && verification.sources_checked > 0) {
    metaParts.push(
      `${verification.sources_checked} ${verification.sources_checked === 1 ? 'source' : 'sources'}`,
    );
  }
  if (verification.verifier_model) {
    metaParts.push(formatModelShortName(verification.verifier_model));
  }
  if (verification.latency_ms && verification.latency_ms > 0) {
    metaParts.push(formatLatencyMs(verification.latency_ms));
  }
  if (verification.otel_trace_id) {
    metaParts.push(`OTEL ${verification.otel_trace_id.slice(0, 8)}`);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2.5">
        <span
          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
          style={iconStyle}
        >
          {isVerified ? (
            <Check className="h-3.5 w-3.5 stroke-[2.5]" />
          ) : isSkipped ? (
            <Minus className="h-3.5 w-3.5 stroke-[2.5]" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-[var(--foreground)]">{headline}</div>
          {metaParts.length > 0 && (
            <div className="mt-0.5 font-mono text-[11px] text-[var(--muted-foreground)] tabular-nums">
              {metaParts.join(' · ')}
            </div>
          )}
        </div>
      </div>

      {verification.issues_found && verification.issues_found.length > 0 && (
        <ul className="space-y-1 border-t border-[var(--border)]/70 pt-2 text-[11.5px] text-[var(--muted-foreground)]">
          {verification.issues_found.map((issue, idx) => (
            <li key={idx} className="leading-snug">
              • {issue}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
