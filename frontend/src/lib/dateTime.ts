/** Shared Indian Standard Time (IST / Asia/Kolkata) formatting helpers for VectoCore UI. */

export const IST_TIMEZONE = 'Asia/Kolkata';

function parseDateSafe(iso?: string | null): Date | null {
  if (!iso) return null;
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** Format ISO timestamp as IST Date only, e.g. "08 Dec 2026". */
export function formatIstDate(iso?: string | null): string {
  const dt = parseDateSafe(iso);
  if (!dt) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(dt);
}

/** Format ISO timestamp as IST Time only, e.g. "01:05:12 AM". */
export function formatIstTime(iso?: string | null): string {
  const dt = parseDateSafe(iso);
  if (!dt) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  })
    .format(dt)
    .toUpperCase();
}

/** Format ISO timestamp as combined IST Date & Time, e.g. "08 Dec 2026 · 01:05:12 AM IST". */
export function formatIstDateTime(iso?: string | null): string {
  const dt = parseDateSafe(iso);
  if (!dt) return '—';
  return `${formatIstDate(iso)} · ${formatIstTime(iso)} IST`;
}
