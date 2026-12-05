'use client';

import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bookmark,
  Check,
  Copy,
  Globe,
  LoaderCircle,
  Pause,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Volume2,
  Zap,
} from 'lucide-react';
import type { Message } from '../chatStream';
import { ResponseLoadingBar } from './ResponseLoadingBar';

const CITATION_DEF_RE = /[[\u3010](S\d+(?:-(?:SITE|WEB))?)[\]\u3011]([^\n]*)/gi;
const INLINE_CITATION_RE = /[[\u3010](S\d+(?:-(?:SITE|WEB))?)(?:\s+["“]([^"”\n]{6,140})["”])?[\]\u3011](?!\()/gi;
const CITATION_LABEL_RE = /^[[\u3010]?S\d+(?:-(?:SITE|WEB))?[\]\u3011]?$/i;
const HOLLOW_NUMERIC_CITATION_RE = /^[[\u3010]?(?:\d+|S\d+(?:-(?:SITE|WEB))?)[\]\u3011]?$/i;
const PLACEHOLDER_HOSTS = new Set(['exact-url', 'url', 'source', 'your-url', 'example-url', 'localhost']);
const URL_IN_LINE_RE = /(https?:\/\/[^\s|)\]>,'"`]+)/i;
const DATA_TAKEN_RE = /Data taken:\s*["“”']?([^"\n“”|]+)["“”']?/i;
const QUOTED_EXCERPT_RE = /["“]([^"”\n]{10,140})["”]/;

function isSafeExternalHttpUrl(href?: string): boolean {
  if (!href || !/^https?:\/\//i.test(href.trim())) return false;
  try {
    const parsed = new URL(href.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes('.') || PLACEHOLDER_HOSTS.has(host)) return false;
    return true;
  } catch {
    return false;
  }
}

function shortSiteLabel(href?: string): string | null {
  if (!href) return null;
  try {
    const host = new URL(href).hostname.replace(/^www\./i, '');
    return host || null;
  } catch {
    return null;
  }
}

function buildTextFragmentUrl(rawUrl: string, excerpt?: string): string {
  if (!excerpt || rawUrl.includes('#:~:text=')) return rawUrl;
  // Keep a single contiguous clause (never cross sentence/pipe/newline/ellipsis boundaries)
  const firstClause = excerpt
    .replace(/[`*_#>\r\n]+/g, ' ')
    .split(/[|•\n\u2026]|\.{2,}/)[0]
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”(\[]+|["'“”.,;:!?)\]]+$/g, '')
    .trim();
  const words = firstClause.split(' ').filter(Boolean).slice(0, 8).join(' ');
  if (words.length < 6) return rawUrl;
  const base = rawUrl.split('#')[0];
  // Encode per W3C Text Fragment spec (also escape dashes & parens safely)
  const encoded = encodeURIComponent(words)
    .replace(/-/g, '%2D')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
  return `${base}#:~:text=${encoded}`;
}

function linkifyCitations(content: string): string {
  if (!content || (!content.includes('[S') && !content.includes('【S'))) return content;
  const baseUrlMap = new Map<string, string>();
  const fallbackExcerptMap = new Map<string, string>();
  let match: RegExpExecArray | null;
  CITATION_DEF_RE.lastIndex = 0;
  while ((match = CITATION_DEF_RE.exec(content)) !== null) {
    const key = match[1].toUpperCase();
    const rest = match[2] || '';
    const urlMatch = URL_IN_LINE_RE.exec(rest);
    if (!urlMatch) continue;
    const rawUrl = urlMatch[1].replace(/[.,;:!?]+$/, '');
    if (!/^https?:\/\//i.test(rawUrl)) continue;
    if (!baseUrlMap.has(key)) {
      baseUrlMap.set(key, rawUrl);
    }
    const excerptMatch = DATA_TAKEN_RE.exec(rest) || QUOTED_EXCERPT_RE.exec(rest);
    if (excerptMatch?.[1] && !fallbackExcerptMap.has(key)) {
      fallbackExcerptMap.set(key, excerptMatch[1]);
    }
  }
  if (baseUrlMap.size === 0) return content;

  // Convert [S1-SITE "exact line quote"] or [S1-SITE] into clickable jump-to-line links
  return content.replace(INLINE_CITATION_RE, (full, tag: string, inlineQuote?: string) => {
    const key = tag.toUpperCase();
    const baseUrl = baseUrlMap.get(key);
    if (!baseUrl) return full;
    const quote = (inlineQuote || fallbackExcerptMap.get(key) || '').trim();
    const targetUrl = buildTextFragmentUrl(baseUrl, quote || undefined);
    return `[${tag}](${targetUrl})`;
  });
}

function pillTooltip(href?: string): string | undefined {
  if (!href) return undefined;
  const marker = '#:~:text=';
  const idx = href.indexOf(marker);
  if (idx === -1) return href;
  try {
    const snippet = decodeURIComponent(href.slice(idx + marker.length));
    return `Jump to: "${snippet}" (${href.slice(0, idx)})`;
  } catch {
    return href;
  }
}

const MarkdownBody = memo(function MarkdownBody({ content }: { content: string }) {
  const processed = linkifyCitations(content);
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children, ...props }) => {
          const text = typeof children === 'string' ? children.trim() : '';
          if (!isSafeExternalHttpUrl(href)) {
            if (HOLLOW_NUMERIC_CITATION_RE.test(text)) {
              return null;
            }
            return <span>{children}</span>;
          }
          const isCitationTag = CITATION_LABEL_RE.test(text);
          const siteLabel = isCitationTag ? shortSiteLabel(href) : null;
          if (siteLabel) {
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                title={pillTooltip(href)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded-full border border-[var(--border)] bg-[var(--muted)] text-[10.5px] font-medium !no-underline text-[var(--foreground)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors align-baseline"
                {...props}
              >
                <Globe className="h-2.5 w-2.5 shrink-0 opacity-70" />
                <span>{siteLabel}</span>
              </a>
            );
          }
          return (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={href}
              className="inline-flex items-center px-1 py-0.2 mx-0.5 rounded text-[11px] font-semibold underline decoration-dotted hover:opacity-80 transition-opacity"
              {...props}
            >
              {children}
            </a>
          );
        },
      }}
    >
      {processed}
    </ReactMarkdown>
  );
});

export type MessageBubbleProps = {
  item: Message;
  highlighted: boolean;
  sending: boolean;
  elapsedMs: number;
  expectedMs?: number;
  copied: boolean;
  liked?: 'up' | 'down';
  bookmarked: boolean;
  ttsLoading: boolean;
  playing: boolean;
  onCopy: (item: Message) => void;
  onToggleLike: (id: string, dir: 'up' | 'down') => void;
  onToggleBookmark: (id: string) => void;
  onToggleSpeech: (item: Message) => void;
  registerTurnRef?: (el: HTMLDivElement | null) => void;
};

export function MessageBubble({
  item,
  highlighted,
  sending,
  elapsedMs,
  expectedMs,
  copied,
  liked,
  bookmarked,
  ttsLoading,
  playing,
  onCopy,
  onToggleLike,
  onToggleBookmark,
  onToggleSpeech,
  registerTurnRef,
}: MessageBubbleProps) {
  return (
    <div
      ref={registerTurnRef}
      className={`w-full scroll-mt-4 rounded-2xl transition-shadow duration-300 ${
        highlighted ? 'ring-2 ring-[var(--accent)]/40 ring-offset-4 ring-offset-transparent' : ''
      }`}
    >
      {item.role === 'user' && (
        <div className="flex w-full items-center justify-end gap-2.5">
          <div className="max-w-[82%] rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-[13px] leading-relaxed text-[var(--accent-foreground)] shadow-xs">
            <p className="whitespace-pre-wrap break-words">{item.content}</p>
          </div>
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] border border-[var(--border)] text-[11px] font-semibold text-[var(--accent)]">
            U
          </div>
        </div>
      )}

      {item.role === 'assistant' && (
        <div className="flex w-full flex-col items-stretch gap-3 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 sm:p-5 shadow-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--muted)] px-3 py-1 text-[11px] font-medium text-[var(--foreground)]">
              <Sparkles className="h-3 w-3 text-[var(--accent)]" />
              <span>Assistant</span>
            </div>
            {item.switched_note && (
              <div className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[10.5px] font-medium text-sky-300">
                <span>{item.switched_note}</span>
              </div>
            )}
            {item.cache_telemetry && item.cache_telemetry.hit && (
              <div className="inline-flex items-center gap-1 rounded-full bg-[var(--hit-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--hit-text)]">
                <Zap className="h-3 w-3" />
                <span>
                  {item.cache_telemetry.cache_source ?? 'Hit'} · {item.cache_telemetry.lookup_latency_ms}ms
                </span>
              </div>
            )}
            {item.cache_telemetry && !item.cache_telemetry.hit && item.cache_telemetry.cache_type === 'fetch' && (
              <div
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{ backgroundColor: 'rgba(14, 165, 233, 0.14)', color: '#0284c7' }}
              >
                <Globe className="h-3 w-3" />
                <span>
                  {item.cache_telemetry.cache_source?.toLowerCase().includes('search') ? 'Search' : 'Fetch'}
                </span>
              </div>
            )}
            {item.cache_telemetry?.effective_response_language && (
              <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted-foreground)]">
                <span>{item.cache_telemetry.effective_response_language}</span>
              </div>
            )}
          </div>

          <div className="w-full min-w-0 text-[13px] sm:text-[13.5px] leading-relaxed text-[var(--foreground)] break-words [&_a]:text-[var(--accent)] [&_a]:underline [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--border)] [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-[var(--code-bg)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-xs [&_code]:text-[var(--code-text)] [&_h1]:my-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h1]:text-[var(--foreground)] [&_h2]:my-2.5 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-[var(--foreground)] [&_li]:ml-5 [&_li]:list-disc [&_li_pre]:-ml-5 [&_li_pre]:w-[calc(100%+1.25rem)] [&_ol_li]:list-decimal [&_p]:mb-2.5 [&_p:last-child]:mb-0 [&_pre]:my-3 [&_pre]:box-border [&_pre]:w-full [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-[var(--border)] [&_pre]:bg-[var(--code-bg)] [&_pre]:p-4 [&_pre]:text-xs [&_pre]:leading-relaxed [&_pre]:text-[var(--code-text)] [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-3 [&_table]:w-full [&_td]:border [&_td]:border-[var(--border)] [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-[var(--border)] [&_th]:bg-[var(--muted)] [&_th]:px-2.5 [&_th]:py-1.5 [&_ul]:my-2.5">
            {item.content ? (
              <MarkdownBody content={item.content} />
            ) : sending ? (
              <ResponseLoadingBar
                statusText={item.status_text}
                elapsedMs={elapsedMs}
                expectedMs={expectedMs}
              />
            ) : null}
          </div>

          {item.content && !item.is_error && (
            <div className="flex items-center gap-1 pt-1 text-[var(--muted-foreground)]">
              <button
                type="button"
                onClick={() => onCopy(item)}
                title="Copy text"
                className="rounded-lg p-1.5 transition hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => onToggleLike(item.id, 'up')}
                title="Good response"
                className={`rounded-lg p-1.5 transition hover:bg-[var(--muted)] ${
                  liked === 'up' ? 'text-[var(--accent)]' : 'hover:text-[var(--foreground)]'
                }`}
              >
                <ThumbsUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onToggleLike(item.id, 'down')}
                title="Bad response"
                className={`rounded-lg p-1.5 transition hover:bg-[var(--muted)] ${
                  liked === 'down' ? 'text-rose-500' : 'hover:text-[var(--foreground)]'
                }`}
              >
                <ThumbsDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onToggleBookmark(item.id)}
                title="Save response"
                className={`rounded-lg p-1.5 transition hover:bg-[var(--muted)] ${
                  bookmarked ? 'text-amber-500 fill-amber-500' : 'hover:text-[var(--foreground)]'
                }`}
              >
                <Bookmark className={`h-3.5 w-3.5 ${bookmarked ? 'fill-current' : ''}`} />
              </button>
              <button
                type="button"
                disabled={ttsLoading}
                onClick={() => onToggleSpeech(item)}
                title={playing ? 'Stop audio' : 'Read aloud'}
                className="rounded-lg p-1.5 transition hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-50"
              >
                {ttsLoading ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                ) : playing ? (
                  <Pause className="h-3.5 w-3.5 text-[var(--accent)]" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
