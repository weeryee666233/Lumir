/**
 * 纯 TS 网页剪藏正文提取器（零 DOM 依赖，兼容浏览器、Tauri 与 Vitest）+ AI 摘要提炼。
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
