'use client';

import React, { useMemo } from 'react';

export type WordDiffToken = {
  kind: 'same' | 'removed' | 'added';
  text: string;
};

/** Compact word-level LCS diff for short queries & voice transcripts. */
export function computeWordDiff(before: string, after: string): WordDiffToken[] {
  const a = before.trim().split(/\s+/).filter(Boolean);
  const b = after.trim().split(/\s+/).filter(Boolean);
  if (a.length === 0 && b.length === 0) return [];
  if (a.length > 220 || b.length > 220) {
    return [
      { kind: 'removed', text: before.trim() },
      { kind: 'added', text: after.trim() },
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] =
        a[i].toLowerCase() === b[j].toLowerCase()
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const raw: WordDiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i].toLowerCase() === b[j].toLowerCase()) {
      raw.push({ kind: 'same', text: b[j] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ kind: 'removed', text: a[i] });
      i += 1;
    } else {
      raw.push({ kind: 'added', text: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    raw.push({ kind: 'removed', text: a[i] });
    i += 1;
  }
  while (j < n) {
    raw.push({ kind: 'added', text: b[j] });
    j += 1;
  }

  // Merge consecutive tokens of same kind for crisp pill rendering
  const merged: WordDiffToken[] = [];
  for (const tok of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === tok.kind) {
      prev.text = `${prev.text} ${tok.text}`;
    } else {
      merged.push({ ...tok });
    }
  }
  return merged;
}

export function InlineWordDiff({ before, after }: { before: string; after: string }) {
  const tokens = useMemo(() => computeWordDiff(before, after), [before, after]);
  return (
    <p className="text-[12px] leading-relaxed text-[var(--foreground)] break-words">
      {tokens.map((tok, idx) => {
        if (tok.kind === 'same') {
          return (
            <span key={idx}>
              {idx > 0 ? ' ' : ''}
              {tok.text}
            </span>
          );
        }
        if (tok.kind === 'removed') {
          return (
            <span
              key={idx}
              className="mx-0.5 inline rounded px-1 py-0.5 text-[11.5px] line-through"
              style={{ backgroundColor: 'rgba(236, 72, 153, 0.14)', color: '#be185d' }}
            >
              {tok.text}
            </span>
          );
        }
        return (
          <span
            key={idx}
            className="mx-0.5 inline rounded px-1 py-0.5 text-[11.5px] font-medium"
            style={{ backgroundColor: 'rgba(16, 185, 129, 0.16)', color: '#047857' }}
          >
            {tok.text}
          </span>
        );
      })}
    </p>
  );
}
