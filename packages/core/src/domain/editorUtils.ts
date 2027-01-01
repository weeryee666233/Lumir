/**
 * 编辑器底层纯函数工具集（@lumir/core 单一事实来源，零 React / BlockNote / DOM 依赖）。
 *
 * 对照 Milkdown 的模块化分层，将桌面端与移动端共用的编辑器判定、粘贴识别、
 * 行内 Markdown 输入规则匹配、规范化序列化等逻辑全部沉淀在此，消除双端分叉与数据丢失隐患。
 */

import type { RichBlock, RichInline, RichTableContent } from './types';
import { normalizeRichDoc, safeLinkHref } from './richdoc';

/** 复制多行文本时用于判断“剪贴板里是否真的有块级 HTML”。 */
const BLOCK_HTML_TAG =
  /<(p|div|h[1-6]|ul|ol|li|table|tr|td|th|blockquote|pre|figure|section|article|dl|dt|dd)\b/i;

/** 位于文档末尾时容易让用户无法在下方落光标的结构块类型（对照 Milkdown @milkdown/plugin-trailing）。 */
export const TRAILING_GUARD_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'codeBlock',
  'table',
  'math',
  'ink',
  'divider',
  'image',
  'video',
  'audio',
  'file',
  'cardEmbed',
  'toc',
]);

/**
 * 判断一个块是否是真正可安全覆盖的“空白段落”。
 * - 严格保留含 `inlineMath`、`cardLink`、`link` 等任何非 text 行内节点的段落，
 *   避免插入/粘贴时把公式或双链胶囊当成空段覆盖删除。
 */
export function isBlankParagraphBlock(block: { type: string; content?: unknown } | null | undefined): boolean {
  if (!block || block.type !== 'paragraph') return false;
  if (block.content === undefined || block.content === null) return true;
  if (typeof block.content === 'string') return block.content.trim() === '';
  if (!Array.isArray(block.content)) return false;
  return block.content.every((item) => {
    if (typeof item === 'string') return item.trim() === '';
    if (typeof item !== 'object' || item === null) return true;
    const typed = item as { type?: unknown; text?: unknown };
    if (typed.type !== undefined && typed.type !== 'text') return false;
    return typeof typed.text !== 'string' || typed.text.trim() === '';
  });
}

/**
 * 把任意块数组规整成与 `updateCardDoc` 落盘完全一致的规范化 JSON，
 * 避免因 `children: []` / `styles: {}` 等默认字段差异误触发外部同步 `replaceBlocks` 或脏状态抖动。
 */
export function serializeNormalizedBlocks(blocks: readonly RichBlock[]): string {
  const normalized = normalizeRichDoc({ version: 1, blocks: [...blocks] });
  return JSON.stringify(normalized?.blocks ?? blocks);
}

/**
 * 剪贴板 HTML 是否含真正的块级标签。
 * - 有 → 交给编辑器原生 HTML 粘贴（保留加粗 / 链接 / 表格 / 列表结构）；
 * - 没有（空串 / 只有 `<meta>` / 只有行内 span）→ 走纯文本 Markdown 解析，防止内容被吞。
 */
export function clipboardHtmlHasBlocks(html: string): boolean {
  const trimmed = (html ?? '').trim();
  if (!trimmed) return false;
  const stripped = trimmed.replace(/<(script|style|template)[\s\S]*?<\/\1>/gi, '');
  return BLOCK_HTML_TAG.test(stripped);
}

/**
 * 剥离块数组中的 `id` 字段，生成可安全插入的局部块，避免与当前文档已有块 id 冲突。
 */
export function stripBlockIdsForInsert<T = Record<string, unknown>>(blocks: readonly unknown[]): T[] {
  return blocks.map((raw) => {
    const block = raw as {
      type: string;
      props?: unknown;
      content?: unknown;
      children?: readonly unknown[];
    };
    const children = Array.isArray(block.children) ? stripBlockIdsForInsert(block.children) : [];
    return {
      type: block.type,
      ...(block.props !== undefined ? { props: block.props } : {}),
      ...(block.content !== undefined ? { content: block.content } : {}),
      ...(children.length > 0 ? { children } : {}),
    } as T;
  });
}

/** 转义 CSS 属性选择器双引号内的值（`[attr="..."]`）。 */
export function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** 构造标准表头 1 行的空表格块内容。 */
export function createEmptyTableBlockContent(rows = 3, columns = 3): RichTableContent {
  return {
    type: 'tableContent',
    headerRows: 1,
    rows: Array.from({ length: Math.max(1, rows) }, () => ({
      cells: Array.from({ length: Math.max(1, columns) }, () => ({
        type: 'tableCell' as const,
        content: [],
      })),
    })),
  };
}

/** 将 `parseInlineMarkdown` 产出的 `RichInline[]` 规整为 BlockNote `insertInlineContent` 可接受的结构。 */
export function toBlockNoteInlineContent(
  items: readonly RichInline[],
  resolveCardLabel?: (cardId: string) => string,
): unknown[] {
  const out: unknown[] = [];
  for (const item of items) {
    if (item.type === 'cardLink') {
      const cardId = typeof item.props?.cardId === 'string' ? item.props.cardId.trim() : '';
      if (!cardId) continue;
      const blockId = typeof item.props?.blockId === 'string' ? item.props.blockId.trim() : '';
      const anchorLabel =
        typeof item.props?.anchorLabel === 'string' ? item.props.anchorLabel.trim() : '';
      const rawScope = typeof item.props?.scope === 'string' ? item.props.scope.trim() : '';
      const scope =
        rawScope === 'section' || rawScope === 'block' || rawScope === 'card'
          ? rawScope
          : blockId || anchorLabel
            ? 'section'
            : 'card';
      const rawLabel = typeof item.props?.label === 'string' ? item.props.label.trim() : '';
      const label = rawLabel || resolveCardLabel?.(cardId) || '';
      out.push({
        type: 'cardLink',
        props: {
          cardId,
          label,
          blockId,
          anchorLabel,
          scope,
        },
      });
      continue;
    }
    if (item.type === 'inlineMath') {
      const latex = typeof item.props?.latex === 'string' ? item.props.latex : '';
      if (!latex.trim()) continue;
      out.push({
        type: 'inlineMath',
        props: { latex },
      });
      continue;
    }
    if (item.type === 'link' && item.href) {
      out.push({
        type: 'link',
        href: item.href,
        content: Array.isArray(item.content)
          ? toBlockNoteInlineContent(item.content, resolveCardLabel)
          : [],
      });
      continue;
    }
    if (typeof item.text === 'string' && item.text.length > 0) {
      out.push({
        type: 'text',
        text: item.text,
        styles: item.styles ?? {},
      });
    }
  }
  return out;
}

/**
 * 判断粘贴文本是否是一个独立的合法 URL（http/https/mailto）。
 * 用于 Milkdown / Notion 经典的“选中文本后直接粘贴 URL 自动创建超链接”体验。
 */
export function parseStandalonePasteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (!/^(https?:\/\/[^\s]+|mailto:[^\s@]+@[^\s@]+)$/i.test(trimmed)) return null;
  return safeLinkHref(trimmed) ?? null;
}

export type InlineMarkKind = 'bold' | 'italic' | 'strike' | 'code';

export interface InlineMarkdownRuleMatch {
  mark: InlineMarkKind;
  /** 相对于传入文本缓冲（`beforeText + typedChar`）的起始字符下标 */
  start: number;
  /** 相对于传入文本缓冲的结束字符下标（恒等于 `candidate.length`） */
  end: number;
  /** 去掉定界符后的纯文本内容 */
  content: string;
}

function isEscapedAt(source: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && source[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/**
 * 对照 Milkdown `markRule` 的行内 Markdown 即时格式化匹配器。
 * 仅在键入闭合定界符（`*` / `~` / `` ` ``）时触发，严格避开：
 * - 反斜杠转义（`\*`、`` \` ``）
 * - 空内容或全空白包裹（`** **`）
 * - `***` 未闭合前缀
 * - 含未闭合 `$` 的公式输入态（防止在 `$a*b*$` 输入中途误将 `*b*` 转为斜体！）
 */
export function matchInlineMarkdownTrigger(
  beforeText: string,
  typedChar: string,
): InlineMarkdownRuleMatch | null {
  if (typedChar !== '*' && typedChar !== '~' && typedChar !== '`') return null;
  const candidate = beforeText + typedChar;
  const end = candidate.length;

  // 若当前行光标前存在奇数个未转义单 `$`（大概率正在键入 `$a*b*$` 行内公式），暂停行内标记转换
  let unescapedDollars = 0;
  for (let i = 0; i < beforeText.length; i += 1) {
    if (beforeText[i] === '$' && !isEscapedAt(beforeText, i)) {
      unescapedDollars += 1;
    }
  }
  if (unescapedDollars % 2 === 1) return null;

  // 1) 行内代码：`` `code` ``（排除代码围栏 ``` 开头）
  if (typedChar === '`') {
    if (beforeText.endsWith('`') || isEscapedAt(candidate, end - 1)) return null;
    for (let i = end - 2; i >= 0; i -= 1) {
      if (candidate[i] !== '`') continue;
      if (isEscapedAt(candidate, i)) continue;
      if (i > 0 && candidate[i - 1] === '`') return null;
      const content = candidate.slice(i + 1, end - 1);
      if (!content || content.includes('\uFFFC')) return null;
      return { mark: 'code', start: i, end, content };
    }
    return null;
  }

  // 2) 删除线：`~~strike~~`
  if (typedChar === '~') {
    if (!beforeText.endsWith('~') || beforeText.endsWith('~~')) return null;
    if (isEscapedAt(candidate, end - 2)) return null;
    for (let i = end - 4; i >= 0; i -= 1) {
      if (candidate[i] === '~' && candidate[i + 1] === '~' && !isEscapedAt(candidate, i)) {
        if (i > 0 && candidate[i - 1] === '~') continue;
        const content = candidate.slice(i + 2, end - 2);
        if (!content.trim() || content.startsWith(' ') || content.endsWith(' ') || content.includes('\uFFFC')) {
          return null;
        }
        return { mark: 'strike', start: i, end, content };
      }
    }
    return null;
  }

  // 3) 粗体 `**bold**` 与斜体 `*italic*`
  if (typedChar === '*') {
    if (isEscapedAt(candidate, end - 1)) return null;
    // 正在输入 `**` 闭合符
    if (beforeText.endsWith('*') && !beforeText.endsWith('**')) {
      for (let i = end - 4; i >= 0; i -= 1) {
        if (candidate[i] === '*' && candidate[i + 1] === '*' && !isEscapedAt(candidate, i)) {
          if (i > 0 && candidate[i - 1] === '*') continue;
          const content = candidate.slice(i + 2, end - 2);
          if (
            !content.trim() ||
            content.startsWith(' ') ||
            content.endsWith(' ') ||
            content.includes('\uFFFC') ||
            content.includes('*')
          ) {
            return null;
          }
          return { mark: 'bold', start: i, end, content };
        }
      }
      return null;
    }

    // 单个 `*` 闭合斜体（确保不是 `**` 开头）
    if (!beforeText.endsWith('*')) {
      for (let i = end - 2; i >= 0; i -= 1) {
        if (candidate[i] !== '*' || isEscapedAt(candidate, i)) continue;
        // 若左端是 `**`，说明用户在输入 `**bold*` 尚未打完第二个 `*`，绝对不要提前误转斜体！
        if (i > 0 && candidate[i - 1] === '*') return null;
        if (candidate[i + 1] === '*') return null;
        const content = candidate.slice(i + 1, end - 1);
        if (
          !content.trim() ||
          content.startsWith(' ') ||
          content.endsWith(' ') ||
          content.includes('\uFFFC')
        ) {
          return null;
        }
        return { mark: 'italic', start: i, end, content };
      }
    }
  }

  return null;
}

export interface GfmCalloutMatch {
  tone: 'amber' | 'jade' | 'accent' | 'rose';
  icon: 'info' | 'tip' | 'check' | 'warning' | 'danger' | 'important';
  rest: string;
}

/**
 * 匹配 GFM / Obsidian 风格高亮块实时触发语法：`> [!NOTE]`、`> [!TIP]`、`> [!WARNING]`、`> [!CAUTION]` 等。
 */
export function matchGfmCalloutTrigger(line: string): GfmCalloutMatch | null {
  const m = line.match(/^\s*>\s*\[!(NOTE|INFO|TIP|SUCCESS|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$/i);
  if (!m) return null;
  const kind = m[1].toUpperCase();
  const rest = (m[2] ?? '').trim();
  const tone: GfmCalloutMatch['tone'] =
    kind === 'TIP' || kind === 'SUCCESS'
      ? 'jade'
      : kind === 'WARNING'
        ? 'amber'
        : kind === 'CAUTION'
          ? 'rose'
          : 'accent';
  const icon: GfmCalloutMatch['icon'] =
    kind === 'TIP'
      ? 'tip'
      : kind === 'SUCCESS'
        ? 'check'
        : kind === 'WARNING'
          ? 'warning'
          : kind === 'CAUTION'
            ? 'danger'
            : kind === 'IMPORTANT'
              ? 'important'
              : 'info';
  return { tone, icon, rest };
}

/** 匹配块级水平分割线实时触发：`---` / `***` / `___`（不含行内其他字符）。 */
export function isDividerTriggerLine(line: string): boolean {
  return /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line);
}
