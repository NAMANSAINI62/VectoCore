'use client';

import { memo, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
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
const INLINE_CITATION_RE = /[[\u3010](S\d+(?:-(?:SITE|WEB))?)(?:\s+["“]([^"”\n]{4,180})["”])?[\]\u3011](?!\()/gi;
const CITATION_LABEL_RE = /^[[\u3010]?S(\d+)(?:-(?:SITE|WEB))?[\]\u3011]?$/i;
const PLACEHOLDER_HOSTS = new Set(['exact-url', 'url', 'source', 'your-url', 'example-url', 'localhost']);
const URL_IN_LINE_RE = /(https?:\/\/[^\s|)\]>,'"`]+)/i;
const DATA_TAKEN_RE = /Data taken:\s*["“”']?([^"\n“”|]+)["“”']?/i;
const QUOTED_EXCERPT_RE = /["“]([^"”\n]{10,140})["”]/;
const SOURCES_SECTION_RE = /(?:^|\n)\s*(?:#{1,3}\s*|\*{0,2})(?:Sources|Source\s+List|References)(?:\*{0,2})\s*:?\s*\n([\s\S]+)$/i;

type ParsedSource = {
  key: string;
  number: string;
  domain: string;
  title: string;
  date: string | null;
  url: string;
};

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
  const encoded = encodeURIComponent(words)
    .replace(/-/g, '%2D')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
  return `${base}#:~:text=${encoded}`;
}

function splitSourcesSection(content: string): {
  body: string;
  sources: ParsedSource[];
  baseUrlMap: Map<string, string>;
  fallbackExcerptMap: Map<string, string>;
} {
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
    if (!isSafeExternalHttpUrl(rawUrl)) continue;
    if (!baseUrlMap.has(key)) {
      baseUrlMap.set(key, rawUrl);
    }
    const excerptMatch = DATA_TAKEN_RE.exec(rest) || QUOTED_EXCERPT_RE.exec(rest);
    if (excerptMatch?.[1] && !fallbackExcerptMap.has(key)) {
      fallbackExcerptMap.set(key, excerptMatch[1]);
    }
  }

  const sectionMatch = SOURCES_SECTION_RE.exec(content);
  if (!sectionMatch) {
    return { body: content, sources: [], baseUrlMap, fallbackExcerptMap };
  }

  const block = sectionMatch[1];
  const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
  const sources: ParsedSource[] = [];
  for (const line of lines) {
    const def = /^[*-]?\s*[[\u3010](S(\d+)(?:-(?:SITE|WEB))?)[\]\u3011]\s*(.+)$/i.exec(line);
    if (!def) continue;
    const key = def[1].toUpperCase();
    const num = def[2];
    const rest = def[3];
    const urlMatch = URL_IN_LINE_RE.exec(rest);
    if (!urlMatch) continue;
    const rawUrl = urlMatch[1].replace(/[.,;:!?]+$/, '');
    if (!isSafeExternalHttpUrl(rawUrl)) continue;
    const domain = shortSiteLabel(rawUrl) ?? rawUrl;

    // Extract clean title and optional "(date)" before the URL separator
    const beforeUrl = rest.slice(0, urlMatch.index).replace(/\s*[-–—|]\s*$/, '').trim();
    const dateMatch = /\(([^()]{3,35})\)\s*$/.exec(beforeUrl);
    const date = dateMatch ? dateMatch[1].trim() : null;
    const withoutDate = dateMatch ? beforeUrl.slice(0, dateMatch.index).trim() : beforeUrl;
    const colonIdx = withoutDate.indexOf(':');
    const title = (colonIdx !== -1 ? withoutDate.slice(colonIdx + 1) : withoutDate).trim() || domain;

    sources.push({ key, number: num, domain, title, date, url: rawUrl });
  }

  if (sources.length === 0) {
    return { body: content, sources: [], baseUrlMap, fallbackExcerptMap };
  }

  const body = content.slice(0, sectionMatch.index).trimEnd();
  return { body, sources, baseUrlMap, fallbackExcerptMap };
}

function linkifyCitations(
  body: string,
  baseUrlMap: Map<string, string>,
  fallbackExcerptMap: Map<string, string>,
): string {
  if (!body || (!body.includes('[S') && !body.includes('【S'))) return body;
  if (baseUrlMap.size === 0) return body;

  // Convert [S1 "exact line quote"] or [S1] into clickable numbered links (quote is hidden inside #:~:text=)
  return body.replace(INLINE_CITATION_RE, (full, tag: string, inlineQuote?: string) => {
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

const SourcesAccordion = memo(function SourcesAccordion({ sources }: { sources: ParsedSource[] }) {
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;

  return (
    <div className="mt-3 border-t border-[var(--border)] pt-2.5 font-sans">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <span>Sources ({sources.length})</span>
      </button>
      {open && (
        <ul className="mt-2 space-y-1.5 pl-1">
          {sources.map((src) => (
            <li
              key={`${src.key}-${src.url}`}
              className="flex flex-wrap items-baseline gap-1.5 text-[13.5px] leading-[1.5] text-[var(--foreground)] !ml-0 !list-none"
            >
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--muted)] px-1.5 text-[11px] font-semibold text-[var(--foreground)]">
                {src.number}
              </span>
              {isSafeExternalHttpUrl(src.url) ? (
                <a
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={src.url}
                  className="font-medium text-[var(--accent)] hover:underline"
                >
                  {src.domain}
                </a>
              ) : (
                <span className="font-medium">{src.domain}</span>
              )}
              <span className="text-[var(--muted-foreground)]">—</span>
              <span className="not-italic">{src.title}</span>
              {src.date && (
                <span className="text-[12.5px] text-[var(--muted-foreground)]">({src.date})</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

const MarkdownBody = memo(function MarkdownBody({ content }: { content: string }) {
  const { processed, sources } = useMemo(() => {
    const parsed = splitSourcesSection(content);
    return {
      processed: linkifyCitations(parsed.body, parsed.baseUrlMap, parsed.fallbackExcerptMap),
      sources: parsed.sources,
    };
  }, [content]);

  return (
    <>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children, ...props }) => {
            const text = typeof children === 'string' ? children.trim() : '';
            if (!isSafeExternalHttpUrl(href)) {
              return <span>{children}</span>;
            }
            const citeMatch = CITATION_LABEL_RE.exec(text);
            if (citeMatch) {
              const citeNum = citeMatch[1];
              return (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={pillTooltip(href)}
                  className="inline-flex h-[18px] min-w-[18px] items-center justify-center px-1 mx-0.5 rounded-full border border-[var(--border)] bg-[var(--muted)] text-[11px] font-semibold !no-underline text-[var(--foreground)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors align-baseline"
                  {...props}
                >
                  {citeNum}
                </a>
              );
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                title={href}
                className="font-medium underline decoration-dotted hover:opacity-80 transition-opacity"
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
      <SourcesAccordion sources={sources} />
    </>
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
          <div className="max-w-[82%] rounded-2xl bg-[var(--accent)] px-4 py-2.5 font-sans text-[15px] leading-[1.6] text-[var(--accent-foreground)] shadow-xs">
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

          <div className="w-full min-w-0 font-sans text-[15px] sm:text-[16px] leading-[1.6] text-[var(--foreground)] break-words [&_a]:text-[var(--accent)] [&_a]:underline [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--border)] [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-[var(--code-bg)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-[13px] [&_code]:text-[var(--code-text)] [&_em]:not-italic [&_h1]:my-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h1]:text-[var(--foreground)] [&_h2]:my-2.5 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-[var(--foreground)] [&_li]:ml-5 [&_li]:list-disc [&_li_pre]:-ml-5 [&_li_pre]:w-[calc(100%+1.25rem)] [&_ol_li]:list-decimal [&_p]:mb-2.5 [&_p:last-child]:mb-0 [&_pre]:my-3 [&_pre]:box-border [&_pre]:w-full [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-[var(--border)] [&_pre]:bg-[var(--code-bg)] [&_pre]:p-4 [&_pre]:text-xs [&_pre]:leading-relaxed [&_pre]:text-[var(--code-text)] [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-3 [&_table]:w-full [&_td]:border [&_td]:border-[var(--border)] [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-[var(--border)] [&_th]:bg-[var(--muted)] [&_th]:px-2.5 [&_th]:py-1.5 [&_ul]:my-2.5">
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
