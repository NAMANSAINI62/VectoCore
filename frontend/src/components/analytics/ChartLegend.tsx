'use client';

import React from 'react';

export interface ChartLegendItem {
  key?: string;
  label: string;
  color: string;
  value?: string | number;
  active?: boolean;
}

export function ChartLegend({
  items,
  onToggle,
}: {
  items: ChartLegendItem[];
  onToggle?: (key: string) => void;
}) {
  if (!items.length) return null;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] font-medium text-[var(--muted-foreground)]">
      {items.map((item) => {
        const itemKey = item.key ?? item.label;
        const isActive = item.active !== false;
        const interactive = Boolean(onToggle && item.key);

        if (interactive && onToggle && item.key) {
          const toggleKey = item.key;
          return (
            <button
              key={itemKey}
              type="button"
              onClick={() => onToggle(toggleKey)}
              aria-pressed={isActive}
              title={isActive ? `Click to hide ${item.label}` : `Click to show ${item.label}`}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 transition-all cursor-pointer ${
                isActive
                  ? 'border-[var(--border)] bg-[var(--background)]/75 text-[var(--foreground)] hover:border-[var(--accent)]/45'
                  : 'border-transparent bg-[var(--muted)]/50 text-[var(--muted-foreground)] opacity-50 line-through hover:opacity-80'
              }`}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/10"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
              <span>{item.label}</span>
              {item.value !== undefined && (
                <span className="font-mono font-semibold text-[var(--muted-foreground)]">
                  ({item.value})
                </span>
              )}
            </button>
          );
        }

        return (
          <span key={itemKey} className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/10"
              style={{ backgroundColor: item.color }}
              aria-hidden="true"
            />
            <span className="text-[var(--foreground)]">{item.label}</span>
            {item.value !== undefined && (
              <span className="font-mono font-semibold text-[var(--muted-foreground)]">
                ({item.value})
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}
