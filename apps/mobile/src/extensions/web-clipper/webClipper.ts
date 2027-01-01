/**
 * 纯 TS 网页剪藏正文提取器（零 DOM / Tauri 依赖，兼容浏览器、Capacitor 与 Vitest）+ SSRF 安全 URL 抓取 + AI 摘要提炼。
 */

import { countWordsAndChars } from '@lumir/core/domain/richdoc';
import type { AiPrefs } from '@lumir/core/domain/types';
import { callProviderChat, isRemoteAiConfigured } from '@lumir/core/ai/providers';

export interface ClippedWebArticle {
  title: string;
  url: string;
  excerpt: string;
  coverImage?: string;
  siteName?: string;
  markdown: string;
  wordCount: number;
}

export interface WebClipFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  html: string;
}

const MAX_CLIP_BYTES = 2 * 1024 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------------------
// SSRF 防护与客户端安全抓取（拦截回环、RFC1918 内网、链路本地与云元数据地址）
// ---------------------------------------------------------------------------

function isBlockedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  // 0.0.0.0/8 (unspecified)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (RFC1918 private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4+ (multicast / reserved / broadcast)
  if (a >= 224) return true;
  return false;
}

function parseIpv4Dotted(host: string): [number, number, number, number] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (nums.some((n) => n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isBlockedIpv6(host: string): boolean {
  const clean = host.toLowerCase();
  // Unspecified & loopback
  if (clean === '::' || clean === '::1') return true;
  if (/^(?:0+:){7}0*1?$/.test(clean)) return true;

  // IPv4-mapped dotted-quad `::ffff:127.0.0.1`
  const v4Dotted = clean.match(/^(?:0*:)*:ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4Dotted) {
    const octets = parseIpv4Dotted(v4Dotted[1]);
    return octets ? isBlockedIpv4Octets(...octets) : true;
  }

  // IPv4-mapped normalized hex `::ffff:7f00:1` (WHATWG URL normalization)
  const v4Hex = clean.match(/^(?:0*:)*:ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4Hex) {
    const hi = parseInt(v4Hex[1], 16);
    const lo = parseInt(v4Hex[2], 16);
    return isBlockedIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
  }

  const firstSeg = clean.split(':')[0] || '0';
  const firstVal = parseInt(firstSeg, 16);
  if (!Number.isFinite(firstVal)) return true;
  // Unique local fc00::/7
  if ((firstVal & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((firstVal & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((firstVal & 0xff00) === 0xff00) return true;

  return false;
}

function isBlockedClipHostname(rawHost: string): boolean {
  const clean = rawHost
    .trim()
    .replace(/\.+$/, '')
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .toLowerCase();

  if (
    !clean ||
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal') ||
    clean === 'metadata.google.internal' ||
    clean === 'metadata.goog'
  ) {
    return true;
  }

  const v4 = parseIpv4Dotted(clean);
  if (v4) return isBlockedIpv4Octets(...v4);

  if (clean.includes(':')) return isBlockedIpv6(clean);

  return false;
}

/** 校验待抓取的网页 URL：仅放行公网 http/https，拒绝本机回环、RFC1918 内网与元数据地址。 */
export function validateClipUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入有效的网页 URL' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL 格式无效，请填写完整的 http:// 或 https:// 网址' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `不支持的协议：${parsed.protocol}（仅支持 http / https）` };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'URL 缺少主机名' };
  }
  if (isBlockedClipHostname(parsed.hostname)) {
    return {
      ok: false,
      error: `出于安全策略，已拦截本机回环或内网地址：${parsed.hostname}`,
    };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * 移动端 / 浏览器安全网页抓取：
 * - 先经 `validateClipUrl` 拦截回环 / RFC1918 私有地址，并复检重定向后的最终 URL；
 * - 遇到浏览器 / WebView 跨域（CORS）限制时返回清晰提示，引导用户切换至「粘贴 HTML / 正文」模式。
 */
export async function fetchWebClipUrl(
  rawUrl: string,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<WebClipFetchResult> {
  const checked = validateClipUrl(rawUrl);
  if (!checked.ok) {
    throw new Error(checked.error);
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetchFn(checked.url, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'omit',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      },
    });
  } catch (error) {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
    if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError') {
      throw new Error(
        timedOut
          ? '抓取网页超时，请检查网络或切换至「粘贴 HTML / 正文」模式。'
          : '已取消网页抓取',
      );
    }
    throw new Error(
      '目标网页受移动端浏览器跨域策略（CORS）或网络限制无法直接抓取，请切换至「粘贴 HTML / 正文」模式（Paste HTML/Text）粘贴网页内容。',
    );
  }

  try {
    const finalUrl = response.url || checked.url;
    const finalChecked = validateClipUrl(finalUrl);
    if (!finalChecked.ok) {
      throw new Error(finalChecked.error);
    }
    if (!response.ok) {
      throw new Error(
        `网页请求返回 HTTP ${response.status}，请尝试切换至「粘贴 HTML / 正文」模式。`,
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (
      contentType &&
      !contentType.includes('text/') &&
      !contentType.includes('html') &&
      !contentType.includes('xml') &&
      !contentType.includes('json')
    ) {
      throw new Error(`目标内容不是可剪藏的文本网页（${contentType}）`);
    }

    let html: string;
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;
          if (total + value.byteLength > MAX_CLIP_BYTES) {
            const remain = MAX_CLIP_BYTES - total;
            if (remain > 0) chunks.push(value.subarray(0, remain));
            break;
          }
          chunks.push(value);
          total += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      const merged = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      html = new TextDecoder('utf-8').decode(merged);
    } else {
      html = (await response.text()).slice(0, MAX_CLIP_BYTES);
    }

    return {
      url: checked.url,
      finalUrl: finalChecked.url,
      status: response.status,
      contentType,
      html,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}

// ---------------------------------------------------------------------------
// HTML -> Markdown 正文提取（零 DOM 依赖）
// ---------------------------------------------------------------------------

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function resolveSafeUrl(raw: string, baseUrl: string, allowDataImage = false): string | null {
  const cleaned = decodeHtmlEntities(raw).trim();
  if (!cleaned) return null;
  if (/^(?:javascript|vbscript):/i.test(cleaned)) return null;
  if (/^data:/i.test(cleaned)) {
    if (allowDataImage && /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(cleaned)) {
      return cleaned;
    }
    return null;
  }
  try {
    const resolved = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function extractMetaContent(html: string, names: readonly string[]): string {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`,
      'i',
    );
    const m1 = html.match(re1);
    if (m1?.[1]?.trim()) return decodeHtmlEntities(m1[1].trim());
    const re2 = new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`,
      'i',
    );
    const m2 = html.match(re2);
    if (m2?.[1]?.trim()) return decodeHtmlEntities(m2[1].trim());
  }
  return '';
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function htmlInlineToMarkdown(html: string, baseUrl: string): string {
  let out = html;

  // Code tags first so inner characters stay intact
  out = out.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => {
    const text = stripTags(inner).replace(/`/g, "'");
    return text ? `\`${text}\`` : '';
  });

  // Images
  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const srcMatch = tag.match(/\bsrc=["']([^"']+)["']/i);
    const altMatch = tag.match(/\balt=["']([^"']*)["']/i);
    if (!srcMatch?.[1]) return '';
    const safe = resolveSafeUrl(srcMatch[1], baseUrl, false);
    if (!safe) return '';
    const alt = altMatch?.[1] ? decodeHtmlEntities(altMatch[1]).replace(/[\[\]]/g, '') : '';
    return `![${alt}](${safe})`;
  });

  // Links
  out = out.replace(/<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
    const label = htmlInlineToMarkdown(inner, baseUrl).trim();
    const safe = resolveSafeUrl(href, baseUrl, false);
    if (!safe) return label;
    if (!label) return safe;
    return `[${label.replace(/[\[\]]/g, '')}](${safe})`;
  });

  // Bold & italic
  out = out.replace(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, inner) => {
    const t = inner.trim();
    return t ? `**${t}**` : '';
  });
  out = out.replace(/<(?:em|i)[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, inner) => {
    const t = inner.trim();
    return t ? `*${t}*` : '';
  });
  out = out.replace(/<br\s*\/?>/gi, '\n');

  // Remove remaining tags & decode entities
  out = decodeHtmlEntities(out.replace(/<[^>]+>/g, ''));
  return out.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

function htmlToMarkdown(fragment: string, baseUrl: string): string {
  let s = fragment;

  // Preserve fenced code blocks using placeholders
  const codeBlocks: string[] = [];
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
    const langMatch = inner.match(/class=["'][^"']*(?:language|lang)-([a-z0-9_+-]+)/i);
    const lang = langMatch?.[1] ?? '';
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
    const idx = codeBlocks.length;
    codeBlocks.push(`\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`);
    return `__LUMIR_CODE_BLOCK_${idx}__`;
  });

  // Headings
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
    const text = stripTags(inner);
    if (!text) return '';
    return `\n\n${'#'.repeat(Math.min(6, Number(lvl)))} ${text}\n\n`;
  });

  // Blockquotes
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => {
    const body = htmlInlineToMarkdown(inner, baseUrl);
    if (!body) return '';
    const quoted = body
      .split('\n')
      .map((line) => `> ${line.trim()}`)
      .join('\n');
    return `\n\n${quoted}\n\n`;
  });

  // Lists
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner) => {
    let i = 0;
    const items = inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_lm: string, liBody: string) => {
      const txt = htmlInlineToMarkdown(liBody, baseUrl);
      if (!txt) return '';
      i += 1;
      return `${i}. ${txt}\n`;
    });
    return `\n\n${items.replace(/<[^>]+>/g, '')}\n`;
  });
  s = s.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner) => {
    const items = inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_lm: string, liBody: string) => {
      const txt = htmlInlineToMarkdown(liBody, baseUrl);
      return txt ? `- ${txt}\n` : '';
    });
    return `\n\n${items.replace(/<[^>]+>/g, '')}\n`;
  });

  // Paragraphs / sections / divs
  s = s.replace(/<\/?(?:p|div|section|article|main|header|figure|figcaption|tr)[^>]*>/gi, '\n\n');
  s = s.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');

  s = htmlInlineToMarkdown(s, baseUrl);

  // Restore code blocks
  s = s.replace(/__LUMIR_CODE_BLOCK_(\d+)__/g, (_m, idxStr) => codeBlocks[Number(idxStr)] ?? '');

  // Normalize blank lines
  return s
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractArticleFromHtml(
  html: string,
  sourceUrl = '',
): ClippedWebArticle {
  const safeBaseUrl = resolveSafeUrl(sourceUrl, '') ?? '';

  const ogTitle = extractMetaContent(html, ['og:title', 'twitter:title']);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  const rawTitle = ogTitle || stripTags(titleTag) || safeBaseUrl || '网页剪藏';
  const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 140);

  const excerptMeta = extractMetaContent(html, ['og:description', 'description', 'twitter:description']);
  const siteName = extractMetaContent(html, ['og:site_name']) || undefined;
  const rawCover = extractMetaContent(html, ['og:image', 'twitter:image']);
  const coverImage = rawCover ? (resolveSafeUrl(rawCover, safeBaseUrl, false) ?? undefined) : undefined;

  // Strip noisy non-article blocks
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|nav|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, '');

  // Prefer <article> or <main>
  const articleMatch = cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  const mainMatch = cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  const bodyMatch = cleaned.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1];

  const candidate =
    articleMatch && stripTags(articleMatch).length >= 120
      ? articleMatch
      : mainMatch && stripTags(mainMatch).length >= 120
        ? mainMatch
        : bodyMatch ?? cleaned;

  const markdown = htmlToMarkdown(candidate, safeBaseUrl);
  const wordCount = countWordsAndChars(markdown).words;
  const excerpt = excerptMeta || markdown.replace(/[#>*`\[\]()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);

  return {
    title,
    url: safeBaseUrl,
    excerpt,
    ...(coverImage ? { coverImage } : {}),
    ...(siteName ? { siteName } : {}),
    markdown,
    wordCount,
  };
}

/** 解析用户直接粘贴的网页 HTML 或纯文本 / Markdown，自动分流。 */
export function parsePastedClipContent(rawText: string, sourceUrl = ''): ClippedWebArticle {
  const trimmed = rawText.trim();
  const safeBaseUrl = resolveSafeUrl(sourceUrl, '') ?? '';
  const looksLikeHtml = /<(?:html|body|article|main|p|div|h[1-6]|a|section|ul|ol|pre|blockquote)\b/i.test(
    trimmed,
  );
  if (looksLikeHtml) {
    return extractArticleFromHtml(trimmed, safeBaseUrl);
  }
  const firstLine = trimmed.split('\n').find((l) => l.trim().length > 0) ?? '';
  const title = firstLine.replace(/^#+\s*/, '').trim().slice(0, 80) || '网页剪藏';
  return {
    title,
    url: safeBaseUrl,
    excerpt: trimmed.replace(/\s+/g, ' ').slice(0, 160),
    markdown: trimmed,
    wordCount: countWordsAndChars(trimmed).words,
  };
}

export function buildClippedNoteMarkdown(
  article: ClippedWebArticle,
  opts: { aiSummary?: string; tags?: readonly string[]; includeCover?: boolean } = {},
): string {
  const parts: string[] = [`# ${article.title}`];
  const metaLine: string[] = [];
  if (article.url) metaLine.push(`来源：[${article.siteName || article.url}](${article.url})`);
  const today = new Date();
  const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  metaLine.push(`剪藏于：${dateStr}`);
  parts.push(`> ${metaLine.join(' ｜ ')}`);

  if (opts.includeCover && article.coverImage) {
    parts.push(`![封面](${article.coverImage})`);
  }

  if (opts.aiSummary?.trim()) {
    parts.push(`## 核心摘要\n${opts.aiSummary.trim()}`);
  }

  parts.push(`## 正文\n${article.markdown || article.excerpt || '（未能提取正文内容）'}`);

  const cleanTags = (opts.tags ?? [])
    .map((t) => t.replace(/^#+/, '').trim())
    .filter(Boolean);
  const allTags = cleanTags.includes('网页剪藏') ? cleanTags : ['网页剪藏', ...cleanTags];
  parts.push(allTags.map((t) => `#${t}`).join(' '));

  return parts.join('\n\n');
}

export async function summarizeClippedArticle(
  article: ClippedWebArticle,
  settings: AiPrefs,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ summary: string; tags: string[]; usedRemote: boolean; warning?: string }> {
  const localLines = article.markdown
    .split('\n')
    .map((l) => l.replace(/^[-*#>\s]+/, '').trim())
    .filter((l) => l.length >= 12)
    .slice(0, 3);
  const localSummary =
    localLines.length > 0
      ? localLines.map((l) => `- ${l.slice(0, 100)}`).join('\n')
      : `- ${article.excerpt || article.title}`;
  const localTags = article.siteName ? [article.siteName.replace(/\s+/g, '')] : [];

  if (!isRemoteAiConfigured(settings)) {
    return { summary: localSummary, tags: localTags, usedRemote: false };
  }

  try {
    const res = await callProviderChat({
      settings,
      messages: [
        {
          role: 'system',
          content:
            '你是阅读助手，请为剪藏的网页文章生成精炼摘要与标签。' +
            '只输出合法 JSON：{"summary": "3 条以内 Markdown 要点（用 - 开头）", "tags": ["标签1", "标签2"]}。',
        },
        {
          role: 'user',
          content: `标题：${article.title}\n\n正文节选：\n${article.markdown.slice(0, 3600)}`,
        },
      ],
      temperature: 0.3,
      maxTokens: 500,
      stream: false,
      signal: opts.signal,
      fetchImpl: opts.fetchImpl,
    });
    const fenced = res.content.trim().match(/```(?:json)?\s*([\s\S]*?)```/i);
    const parsed = JSON.parse(fenced?.[1]?.trim() || res.content.trim()) as {
      summary?: unknown;
      tags?: unknown;
    };
    const summary = typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : localSummary;
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 5)
      : localTags;
    return { summary, tags, usedRemote: true };
  } catch (err) {
    return {
      summary: localSummary,
      tags: localTags,
      usedRemote: false,
      warning: err instanceof Error ? err.message : String(err),
    };
  }
}
