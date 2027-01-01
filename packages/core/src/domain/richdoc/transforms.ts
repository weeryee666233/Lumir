import {
  DEFAULT_SECTION_COLOR,
  SECTION_COLORS,
  type CardRefScope,
  type RichBlock,
  type RichDoc,
  type RichInline,
  type SectionColor,
} from '../types';
import {
  extractStandaloneDisplayMath,
  splitMathSegments,
} from '../../lib/math';
import { blockProp, docFromMarkdown, markdownFromBlocks } from './markdown';
import { blockPlainText, docHasContent, plainTextFromBlocks } from './normalize';

// ---------------------------------------------------------------------------
// 卡片载荷：一次性生成 text / md / doc 三个投影
// ---------------------------------------------------------------------------

export interface RichTextProjection {
  text: string;
  md: string;
  doc: RichDoc;
}

/** 统一入口：任何 Markdown 来源（快记 / 导入 / 种子）都从这里生成三件套。 */
export function richTextFromMarkdown(markdown: string): RichTextProjection {
  const normalized = markdown.replace(/\r\n?/g, '\n').trimEnd();
  const doc = docFromMarkdown(normalized);
  const text = plainTextFromBlocks(doc.blocks).trim() || normalized.trim();
  return { text, md: normalized, doc };
}

/** 已经是块结构时（编辑器保存），派生另外两个投影。 */
export function richTextFromBlocks(blocks: readonly RichBlock[], md?: string): RichTextProjection {
  const doc: RichDoc = { version: 1, blocks: blocks as RichBlock[] };
  const text = plainTextFromBlocks(doc.blocks).trim();
  return { text, md: md ?? markdownFromBlocks(doc.blocks), doc };
}

// ---------------------------------------------------------------------------
// 无损行内 #标签（支持多级嵌套 #父/子）与追加块操作（直接改写 RichDoc 块，保留原有加粗 / 链接 / 图片 / 表格）
// ---------------------------------------------------------------------------

const VALID_TAG_TOKEN = /^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+){0,3}$/u;

const TAG_ONLY_LINE = /^(?:#[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+){0,3}\s*)+$/u;

const INLINE_TAG_SCAN = /(^|[^\w#&/])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+){0,3})/gu;

const IGNORED_TAG_NAMES = new Set(['39', '34', 'x27', 'x22', 'top', 'bottom']);

/** 规整单个标签名（支持 `#父/子` 多级嵌套，去前导 `#`、去空白、过滤纯数字/保留实体与非法字符；非法返回空串）。 */
export function normalizeTagName(raw: string): string {
  const cleaned = raw.trim().replace(/^#+/, '').replace(/\s+/g, '').replace(/^\/+|\/+$/g, '');
  if (!cleaned || /^\d+$/.test(cleaned) || IGNORED_TAG_NAMES.has(cleaned)) return '';
  const sliced = cleaned.slice(0, 48);
  return VALID_TAG_TOKEN.test(sliced) ? sliced : '';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeExactTagRegex(tag: string): RegExp {
  return new RegExp(`(^|[^\\w#&/])#${escapeRegExp(tag)}(?![\\p{L}\\p{N}_/-])`, 'gu');
}

/**
 * Obsidian 级一键「未链接提及 → 双向链接」：
 * 无损替换文档中第一处未链接的纯文本 `matchedTerm` 为 `cardLink` 行内节点（跳过代码块、公式、链接与内嵌块）。
 */
export function linkUnlinkedMentionInDoc(
  doc: RichDoc,
  matchedTerm: string,
  targetCardId: string,
  targetLabel: string,
): { doc: RichDoc; changed: boolean } {
  const needle = matchedTerm.trim();
  if (!needle || !targetCardId) return { doc, changed: false };
  const needleLower = needle.toLowerCase();
  const isAsciiTerm = /^[a-z0-9 _-]+$/i.test(needle);
  let replaced = false;

  const findIndex = (text: string): number => {
    const lower = text.toLowerCase();
    let from = 0;
    while (from <= lower.length - needleLower.length) {
      const idx = lower.indexOf(needleLower, from);
      if (idx < 0) return -1;
      if (!isAsciiTerm) return idx;
      const before = idx > 0 ? lower[idx - 1] : '';
      const after = idx + needleLower.length < lower.length ? lower[idx + needleLower.length] : '';
      if (!/[a-z0-9_]/i.test(before) && !/[a-z0-9_]/i.test(after)) return idx;
      from = idx + 1;
    }
    return -1;
  };

  const rewriteInlines = (inlines: readonly RichInline[]): RichInline[] => {
    const out: RichInline[] = [];
    for (const item of inlines) {
      if (replaced || item.type === 'inlineMath' || item.type === 'cardLink' || item.type === 'link') {
        out.push(item);
        continue;
      }
      if (item.styles?.code) {
        out.push(item);
        continue;
      }
      if (typeof item.text === 'string') {
        const idx = findIndex(item.text);
        if (idx >= 0) {
          const before = item.text.slice(0, idx);
          const actual = item.text.slice(idx, idx + needle.length);
          const after = item.text.slice(idx + needle.length);
          if (before) out.push({ ...item, text: before });
          const useAlias = actual.toLowerCase() !== targetLabel.trim().toLowerCase();
          out.push({
            type: 'cardLink',
            props: {
              cardId: targetCardId,
              label: useAlias ? actual : targetLabel,
              ...(useAlias ? { alias: actual } : {}),
            },
          });
          if (after) out.push({ ...item, text: after });
          replaced = true;
          continue;
        }
      }
      out.push(item);
    }
    return out;
  };

  const walk = (blocks: readonly RichBlock[]): RichBlock[] =>
    blocks.map((block) => {
      if (replaced) return block;
      if (block.type === 'codeBlock' || block.type === 'math' || block.type === 'cardEmbed' || block.type === 'ink') {
        return block;
      }
      let nextBlock = block;
      if (Array.isArray(block.content)) {
        const nextContent = rewriteInlines(block.content);
        if (replaced) nextBlock = { ...nextBlock, content: nextContent };
      } else if (typeof block.content === 'string') {
        const idx = findIndex(block.content);
        if (idx >= 0) {
          const nextContent = rewriteInlines([{ type: 'text', text: block.content }]);
          if (replaced) nextBlock = { ...nextBlock, content: nextContent };
        }
      }
      if (!replaced && nextBlock.children && nextBlock.children.length > 0) {
        const nextChildren = walk(nextBlock.children);
        if (replaced) nextBlock = { ...nextBlock, children: nextChildren };
      }
      return nextBlock;
    });

  const nextBlocks = walk(doc.blocks);
  return replaced ? { doc: { ...doc, blocks: nextBlocks }, changed: true } : { doc, changed: false };
}

function collectEditableTextForTags(blocks: readonly RichBlock[]): string {
  const parts: string[] = [];
  const walkInlines = (inlines: readonly RichInline[]) => {
    for (const item of inlines) {
      if (item.type === 'inlineMath' || item.type === 'cardLink') continue;
      if (typeof item.text === 'string') parts.push(item.text);
      else if (Array.isArray(item.content)) walkInlines(item.content);
    }
  };
  const walk = (list: readonly RichBlock[]) => {
    for (const block of list) {
      if (block.type === 'codeBlock' || block.type === 'math' || block.type === 'cardEmbed') continue;
      if (typeof block.content === 'string') {
        parts.push(block.content);
      } else if (Array.isArray(block.content)) {
        walkInlines(block.content);
      } else if (block.content && block.content.type === 'tableContent') {
        for (const row of block.content.rows) {
          for (const cell of row.cells) {
            const listInlines = Array.isArray(cell) ? cell : cell.content;
            if (Array.isArray(listInlines)) walkInlines(listInlines);
          }
        }
      }
      if (block.children?.length) walk(block.children);
    }
  };
  walk(blocks);
  return parts.join('\n');
}

export function collectDocTags(doc: RichDoc): Set<string> {
  const text = collectEditableTextForTags(doc.blocks);
  const found = new Set<string>();
  for (const match of text.matchAll(INLINE_TAG_SCAN)) {
    const tag = match[2];
    if (tag && !/^\d+$/.test(tag) && !IGNORED_TAG_NAMES.has(tag)) found.add(tag);
  }
  return found;
}

function rewriteInlineTags(
  inlines: RichInline[],
  regex: RegExp,
  replacement: string | null,
): { inlines: RichInline[]; changed: boolean } {
  let changed = false;
  const next = inlines.map((item): RichInline => {
    if (item.type === 'inlineMath' || item.type === 'cardLink') {
      return item;
    }
    if (item.type === 'link') {
      if (Array.isArray(item.content)) {
        const inner = rewriteInlineTags(item.content, regex, replacement);
        if (inner.changed) {
          changed = true;
          return { ...item, content: inner.inlines };
        }
      }
      return item;
    }
    if (typeof item.text !== 'string') {
      if (Array.isArray(item.content)) {
        const inner = rewriteInlineTags(item.content, regex, replacement);
        if (inner.changed) {
          changed = true;
          return { ...item, content: inner.inlines };
        }
      }
      return item;
    }
    regex.lastIndex = 0;
    const replaced = item.text.replace(regex, (_whole, prefix: string) => {
      changed = true;
      if (replacement === null) return prefix;
      return `${prefix}#${replacement}`;
    });
    if (replaced === item.text) return item;
    const cleaned =
      replacement === null
        ? replaced.replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+|[ \t]+$/g, (m) => (m.length > 0 && replaced.trim() === '' ? '' : m))
        : replaced;
    return { ...item, text: cleaned };
  });
  return changed ? { inlines: next, changed: true } : { inlines, changed: false };
}

function rewriteBlocksTags(
  blocks: RichBlock[],
  regex: RegExp,
  replacement: string | null,
): { blocks: RichBlock[]; changed: boolean } {
  let changed = false;
  const out: RichBlock[] = [];
  for (const block of blocks) {
    if (block.type === 'codeBlock' || block.type === 'math') {
      out.push(block);
      continue;
    }
    let nextBlock = block;
    let blockChanged = false;
    if (Array.isArray(block.content)) {
      const res = rewriteInlineTags(block.content, regex, replacement);
      if (res.changed) {
        blockChanged = true;
        nextBlock = { ...nextBlock, content: res.inlines };
      }
    } else if (typeof block.content === 'string') {
      regex.lastIndex = 0;
      const replaced = block.content.replace(regex, (_whole, prefix: string) => {
        blockChanged = true;
        return replacement === null ? prefix : `${prefix}#${replacement}`;
      });
      if (blockChanged) {
        nextBlock = { ...nextBlock, content: replaced.replace(/[ \t]{2,}/g, ' ').trim() };
      }
    } else if (block.content && block.content.type === 'tableContent') {
      let tableChanged = false;
      const nextRows = block.content.rows.map((row) => ({
        cells: row.cells.map((cell) => {
          if (Array.isArray(cell)) {
            const res = rewriteInlineTags(cell, regex, replacement);
            if (res.changed) {
              tableChanged = true;
              return res.inlines;
            }
            return cell;
          }
          if (!Array.isArray(cell.content)) return cell;
          const res = rewriteInlineTags(cell.content, regex, replacement);
          if (res.changed) {
            tableChanged = true;
            return { ...cell, content: res.inlines };
          }
          return cell;
        }),
      }));
      if (tableChanged) {
        blockChanged = true;
        nextBlock = { ...nextBlock, content: { ...block.content, rows: nextRows } };
      }
    }
    if (block.children && block.children.length > 0) {
      const childRes = rewriteBlocksTags(block.children, regex, replacement);
      if (childRes.changed) {
        blockChanged = true;
        nextBlock = { ...nextBlock, children: childRes.blocks };
      }
    }
    if (blockChanged) changed = true;

    // 若删标签后整段变成空段落且没有子块，先暂标以便后续清理（至少保留 1 块）
    const becameEmptyParagraph =
      blockChanged &&
      replacement === null &&
      nextBlock.type === 'paragraph' &&
      (!nextBlock.children || nextBlock.children.length === 0) &&
      blockPlainText(nextBlock).trim() === '';
    if (!becameEmptyParagraph) out.push(nextBlock);
  }
  if (!changed) return { blocks, changed: false };
  return { blocks: out, changed: true };
}

/** 无损追加 `#标签` 到 RichDoc：已存在的跳过；若末尾本来就是纯标签行则并到同行，否则追加新段落。 */
export function addTagsToDoc(doc: RichDoc, rawTags: readonly string[]): { doc: RichDoc; added: string[] } {
  const existing = collectDocTags(doc);
  const toAdd: string[] = [];
  for (const raw of rawTags) {
    const tag = normalizeTagName(raw);
    if (!tag || existing.has(tag) || toAdd.includes(tag)) continue;
    toAdd.push(tag);
  }
  if (toAdd.length === 0) return { doc, added: [] };

  const suffix = toAdd.map((tag) => `#${tag}`).join(' ');
  const blocks = [...doc.blocks];
  const last = blocks[blocks.length - 1];
  if (
    last &&
    last.type === 'paragraph' &&
    (!last.children || last.children.length === 0) &&
    TAG_ONLY_LINE.test(blockPlainText(last).trim())
  ) {
    const existingText = blockPlainText(last).trim();
    blocks[blocks.length - 1] = {
      ...last,
      content: [{ type: 'text', text: `${existingText} ${suffix}` }],
    };
  } else {
    blocks.push({
      type: 'paragraph',
      content: [{ type: 'text', text: suffix }],
    });
  }
  return { doc: { ...doc, blocks }, added: toAdd };
}

/** 无损从 RichDoc 移除某个 `#标签`；若整篇文档只剩这一个标签则不把文档删空（保持内容不变量）。 */
export function removeTagFromDoc(doc: RichDoc, rawTag: string): { doc: RichDoc; changed: boolean } {
  const tag = normalizeTagName(rawTag);
  if (!tag) return { doc, changed: false };
  const res = rewriteBlocksTags(doc.blocks, makeExactTagRegex(tag), null);
  if (!res.changed) return { doc, changed: false };
  const nextDoc: RichDoc = {
    ...doc,
    blocks: res.blocks.length > 0 ? res.blocks : [{ type: 'paragraph', content: [] }],
  };
  if (!docHasContent(nextDoc)) return { doc, changed: false };
  return { doc: nextDoc, changed: true };
}

/** 无损把 RichDoc 中的 `#oldTag` 重命名（或合并）为 `#newTag`。 */
export function renameTagInDoc(
  doc: RichDoc,
  oldRawTag: string,
  newRawTag: string,
): { doc: RichDoc; changed: boolean } {
  const oldTag = normalizeTagName(oldRawTag);
  const newTag = normalizeTagName(newRawTag);
  if (!oldTag || !newTag || oldTag === newTag) return { doc, changed: false };
  const existing = collectDocTags(doc);
  if (!existing.has(oldTag)) return { doc, changed: false };
  // 如果卡片里已经有 #newTag，则把旧标签去掉即可（干净合并，不产生重复标签）
  if (existing.has(newTag)) {
    return removeTagFromDoc(doc, oldTag);
  }
  const res = rewriteBlocksTags(doc.blocks, makeExactTagRegex(oldTag), newTag);
  if (!res.changed) return { doc, changed: false };
  return { doc: { ...doc, blocks: res.blocks }, changed: true };
}

/** 无损把一段 Markdown 解析成块并追加到 RichDoc 末尾，不破坏原有富文本块。 */
export function appendMarkdownToDoc(doc: RichDoc, markdown: string): RichDoc {
  const trimmed = markdown.trim();
  if (!trimmed) return doc;
  const appended = docFromMarkdown(trimmed);
  if (appended.blocks.length === 0) return doc;
  return {
    ...doc,
    blocks: [...doc.blocks, ...appended.blocks],
  };
}

/** 卡片预览时剔除正文行内 #标签（卡片底部已以可点击标签胶囊单独呈现，避免视觉重复；保留 #v1.1 等带小数点版本号）。 */
export function stripInlineTagsForPreview(text: string): string {
  return text
    .replace(
      /(^|[\s\u3000])#[\p{L}\p{N}_-]+(?=$|[\s\u3000,，。!?！？;；:：、)\]}】]|\.(?![\p{L}\p{N}]))/gu,
      '$1',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * 清理卡片/搜索/导图摘要里的原始 Markdown 噪音（表格竖线 `|`、分隔线 `---`、标题 `# `、引用 `>` 等），
 * 让含表格或结构的笔记在卡片流和搜索预览中依然清爽易读；不影响底层文档数据，也保留行内 `#标签`。
 */
export function cleanPreviewText(raw: string): string {
  if (!raw) return '';
  const cleanedLines: string[] = [];
  for (const rawLine of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // 跳过 Lumir 元信息 HTML 注释
    if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;
    // 跳过 GFM 表格分隔行或纯分割线
    if (/^\|?[\s:|-]{3,}\|?$/.test(trimmed) && trimmed.includes('-')) continue;
    let line = trimmed;
    if (line.includes('|')) {
      const cells = line
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim())
        .filter((cell) => cell && !/^:?-{2,}:?$/.test(cell));
      if (cells.length > 0) {
        line = cells.join(' · ');
      } else {
        continue;
      }
    }
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^[-*•]\s+\[[ xX]\]\s+/, '')
      .replace(/^[-*•]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\$\$|\$\$$/g, '')
      .replace(/\$\$([^$]+)\$\$/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (line) cleanedLines.push(line);
  }
  return cleanedLines.join(' · ').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// 兼容旧文档：将纯文本段落中裸写的 `$$...$$` / `$...$` / `\(...\)` / `\[...\]` 升级为结构化公式节点
// ---------------------------------------------------------------------------

function upgradeRawMathInInlines(inlines: readonly RichInline[]): { inlines: RichInline[]; changed: boolean } {
  let changed = false;
  const out: RichInline[] = [];
  for (const item of inlines) {
    if (item.type !== 'text' || typeof item.text !== 'string' || item.styles?.code) {
      out.push(item);
      continue;
    }
    const segs = splitMathSegments(item.text, { skipInlineCode: false });
    if (segs.length === 0 || (segs.length === 1 && segs[0].kind === 'text')) {
      out.push(item);
      continue;
    }
    changed = true;
    for (const seg of segs) {
      if (seg.kind === 'text') {
        if (seg.content) {
          out.push({ ...item, text: seg.content });
        }
      } else {
        out.push({
          type: 'inlineMath',
          props: { latex: seg.content },
        });
      }
    }
  }
  return changed ? { inlines: out, changed: true } : { inlines: inlines as RichInline[], changed: false };
}

function isPlainTextParagraph(block: RichBlock): boolean {
  if (block.type !== 'paragraph') return false;
  if (block.children && block.children.length > 0) return false;
  if (typeof block.content === 'string') return true;
  if (!Array.isArray(block.content)) return false;
  return block.content.every((item) => item.type === 'text' && !item.styles?.code);
}

/**
 * 将块数组中裸写的 LaTeX 语法（包括跨多段拆开的 `$$` ... `$$` / `\[` ... `\]`）规范升级为
 * `math` 块与 `inlineMath` 行内节点；不会触碰代码块、行内代码或链接。
 */
export function upgradeRawMathInBlocks(blocks: readonly RichBlock[]): RichBlock[] {
  const out: RichBlock[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];

    if (block.type === 'codeBlock' || block.type === 'math' || block.type === 'ink' || block.type === 'cardEmbed') {
      out.push(block);
      continue;
    }

    // 1) 独立一段就是块级公式（`$$...$$` / `\[...\]` / `\begin{align}...\end{align}`）
    if (isPlainTextParagraph(block)) {
      const rawText = blockPlainText(block);
      const standalone = extractStandaloneDisplayMath(rawText);
      if (standalone) {
        out.push({
          ...(block.id ? { id: block.id } : {}),
          type: 'math',
          props: { latex: standalone },
        });
        continue;
      }

      // 2) 被回车拆成多个连续段落的 `$$` ... `$$` 或 `\[` ... `\]`
      const trimmed = rawText.trim();
      const openFence = trimmed.match(/^\$\$\s*(.*)$/)
        ? { closeRe: /^(.*?)\$\$\s*$/, firstRest: trimmed.slice(2).trim() }
        : trimmed.match(/^\\\[\s*(.*)$/)
          ? { closeRe: /^(.*?)\\\]\s*$/, firstRest: trimmed.slice(2).trim() }
          : null;
      if (openFence) {
        const bodyLines: string[] = [];
        if (openFence.firstRest) bodyLines.push(openFence.firstRest);
        let closedAt = -1;
        for (let j = i + 1; j < blocks.length && j <= i + 40; j += 1) {
          const candidate = blocks[j];
          if (!isPlainTextParagraph(candidate)) break;
          const lineText = blockPlainText(candidate);
          const closeMatch = lineText.match(openFence.closeRe);
          if (closeMatch) {
            if (closeMatch[1].trim()) bodyLines.push(closeMatch[1]);
            closedAt = j;
            break;
          }
          bodyLines.push(lineText);
        }
        if (closedAt !== -1) {
          const latex = bodyLines.join('\n').trim();
          if (latex) {
            out.push({
              ...(block.id ? { id: block.id } : {}),
              type: 'math',
              props: { latex },
            });
            i = closedAt;
            continue;
          }
        }
      }
    }

    // 3) 块内行内公式升级（含表格单元格）
    let nextBlock = block;
    if (typeof block.content === 'string') {
      const segs = splitMathSegments(block.content, { skipInlineCode: false });
      if (segs.some((s) => s.kind !== 'text')) {
        const content: RichInline[] = [];
        for (const seg of segs) {
          if (seg.kind === 'text') {
            if (seg.content) content.push({ type: 'text', text: seg.content });
          } else {
            content.push({ type: 'inlineMath', props: { latex: seg.content } });
          }
        }
        nextBlock = { ...nextBlock, content };
      }
    } else if (Array.isArray(block.content)) {
      const upgraded = upgradeRawMathInInlines(block.content);
      if (upgraded.changed) {
        nextBlock = { ...nextBlock, content: upgraded.inlines };
      }
    } else if (
      block.type === 'table' &&
      block.content &&
      typeof block.content === 'object' &&
      'rows' in block.content &&
      Array.isArray(block.content.rows)
    ) {
      let tableChanged = false;
      const nextRows = block.content.rows.map((row) => {
        let rowChanged = false;
        const nextCells = row.cells.map((cell) => {
          if (Array.isArray(cell)) {
            const up = upgradeRawMathInInlines(cell);
            if (up.changed) {
              rowChanged = true;
              return up.inlines;
            }
            return cell;
          }
          if (cell && Array.isArray(cell.content)) {
            const up = upgradeRawMathInInlines(cell.content);
            if (up.changed) {
              rowChanged = true;
              return { ...cell, content: up.inlines };
            }
          }
          return cell;
        });
        if (rowChanged) tableChanged = true;
        return rowChanged ? { ...row, cells: nextCells } : row;
      });
      if (tableChanged) {
        nextBlock = {
          ...nextBlock,
          content: { ...block.content, rows: nextRows },
        };
      }
    }

    if (block.children && block.children.length > 0) {
      const nextChildren = upgradeRawMathInBlocks(block.children);
      if (nextChildren !== block.children) {
        nextBlock = { ...nextBlock, children: nextChildren };
      }
    }

    out.push(nextBlock);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 卡片内 Section 容器与局部引用（Partial Reference）纯函数工具
// ---------------------------------------------------------------------------

/** 规整卡片内 Section 颜色（复用白板 5 色低饱和色板）。 */
export function sectionColorOf(value: unknown): SectionColor {
  return typeof value === 'string' && (SECTION_COLORS as readonly string[]).includes(value)
    ? (value as SectionColor)
    : DEFAULT_SECTION_COLOR;
}

export interface HeadingSectionRange {
  headingBlock: RichBlock;
  headingIndex: number;
  endIndex: number;
  level: number;
  title: string;
  /** 标题之后直至下一个同级或更高级标题之前的全部正文块 */
  bodyBlocks: RichBlock[];
  /** 属于本章节正文的所有块 id（用于编辑器按标题折叠章节） */
  bodyBlockIds: string[];
}

/**
 * 标题即区块：定位某个 `heading`（支持顶层及嵌套子列表）所管辖的完整章节范围
 * （从 `headingIndex + 1` 到下一个 `level <= targetLevel` 的同级标题之前）。
 */
export function getHeadingSectionRange(
  blocks: readonly RichBlock[],
  headingBlockId: string,
): HeadingSectionRange | null {
  const hit = findBlockById(blocks, headingBlockId);
  if (!hit || hit.block.type !== 'heading') return null;
  const { block: headingBlock, parentList: list, index: headingIndex } = hit;
  const level = Math.min(6, Math.max(1, Number(blockProp(headingBlock, 'level')) || 1));

  let endIndex = headingIndex;
  for (let i = headingIndex + 1; i < list.length; i += 1) {
    const candidate = list[i];
    if (candidate.type === 'heading') {
      const candidateLevel = Math.min(6, Math.max(1, Number(blockProp(candidate, 'level')) || 1));
      if (candidateLevel <= level) break;
    }
    endIndex = i;
  }

  const siblingBody = list.slice(headingIndex + 1, endIndex + 1);
  const bodyBlocks = headingBlock.children?.length
    ? [...headingBlock.children, ...siblingBody]
    : siblingBody;
  const bodyBlockIds = siblingBody
    .map((b) => b.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);

  return {
    headingBlock,
    headingIndex,
    endIndex,
    level,
    title: blockPlainText(headingBlock).trim() || '未命名章节',
    bodyBlocks,
    bodyBlockIds,
  };
}

export interface HeadingFoldTarget {
  id: string;
  level: number;
  title: string;
  bodyBlockIds: string[];
  /** 正文块数量（含同级后续正文块及该标题自身可能挂接的子块） */
  bodyCount: number;
}

/** 收集块树内所有子孙块 id（用于隐藏折叠标题下的嵌套块以及定位折叠祖先）。 */
function collectSubtreeBlockIds(blocks: readonly RichBlock[] | undefined, out: Set<string>): void {
  if (!blocks || blocks.length === 0) return;
  for (const block of blocks) {
    if (block.id) out.add(block.id);
    if (block.children?.length) collectSubtreeBlockIds(block.children, out);
  }
}

/** 递归建立整棵块树的 blockId → RichBlock 索引，支持顶层与嵌套标题折叠。 */
function indexAllBlocks(blocks: readonly RichBlock[], out: Map<string, RichBlock>): void {
  for (const block of blocks) {
    if (block.id) out.set(block.id, block);
    if (block.children?.length) indexAllBlocks(block.children, out);
  }
}

/**
 * 列出文档可折叠标题及其管辖正文块范围（按 H1–H6 层级计算，同时支持顶层与嵌套标题）。
 * - `skipFirstHeading`: 编辑器里首个顶层标题块由顶部卡片标题框代管，传 true 跳过它。
 */
export function listHeadingFoldTargets(
  blocks: readonly RichBlock[],
  options: { skipFirstHeading?: boolean } = {},
): HeadingFoldTarget[] {
  const targets: HeadingFoldTarget[] = [];

  const walk = (list: readonly RichBlock[], isRoot: boolean) => {
    const skipFirst = isRoot && options.skipFirstHeading === true && list[0]?.type === 'heading';
    for (let i = 0; i < list.length; i += 1) {
      const block = list[i];
      if (!(skipFirst && i === 0) && block.type === 'heading' && block.id) {
        const level = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
        const bodyBlockIds: string[] = [];
        if (block.children?.length) {
          for (const child of block.children) {
            if (child.id) bodyBlockIds.push(child.id);
          }
        }
        let bodyCount = block.children?.length ?? 0;
        for (let j = i + 1; j < list.length; j += 1) {
          const candidate = list[j];
          if (candidate.type === 'heading') {
            const candidateLevel = Math.min(6, Math.max(1, Number(blockProp(candidate, 'level')) || 1));
            if (candidateLevel <= level) break;
          }
          bodyCount += 1;
          if (candidate.id) bodyBlockIds.push(candidate.id);
        }
        targets.push({
          id: block.id,
          level,
          title: blockPlainText(block).trim() || '未命名章节',
          bodyBlockIds,
          bodyCount,
        });
      }
      if (block.children?.length) {
        walk(block.children, false);
      }
    }
  };

  walk(blocks, true);
  return targets;
}

/**
 * 计算所有被折叠标题隐藏的顶层/子孙块 id 以及各折叠标题的管辖块计数。
 */
export function computeFoldedBlocks(
  blocks: readonly RichBlock[],
  collapsedHeadingIds: ReadonlySet<string>,
  options: { skipFirstHeading?: boolean } = {},
): {
  targets: HeadingFoldTarget[];
  hiddenBlockIds: Set<string>;
  collapsedCounts: Map<string, number>;
} {
  const targets = listHeadingFoldTargets(blocks, options);
  const hiddenBlockIds = new Set<string>();
  const collapsedCounts = new Map<string, number>();
  if (collapsedHeadingIds.size === 0) {
    return { targets, hiddenBlockIds, collapsedCounts };
  }
  const blockById = new Map<string, RichBlock>();
  indexAllBlocks(blocks, blockById);
  for (const target of targets) {
    if (!collapsedHeadingIds.has(target.id)) continue;
    collapsedCounts.set(target.id, target.bodyCount);
    const headingBlock = blockById.get(target.id);
    if (headingBlock?.children?.length) {
      collectSubtreeBlockIds(headingBlock.children, hiddenBlockIds);
    }
    for (const bid of target.bodyBlockIds) {
      hiddenBlockIds.add(bid);
      const bodyBlock = blockById.get(bid);
      if (bodyBlock?.children?.length) {
        collectSubtreeBlockIds(bodyBlock.children, hiddenBlockIds);
      }
    }
  }
  return { targets, hiddenBlockIds, collapsedCounts };
}

/**
 * 找出正在隐藏目标块（含目标块嵌套在被折叠块子树里的情况）的所有折叠标题 id。
 * - `includeSelf`: true 时若目标块本身也是被折叠标题，一并包含（用于局部引用跳转）；
 *   false 时仅返回严格隐藏该块的祖先折叠标题（用于光标移动自动展开，不打断编辑已折叠标题本身）。
 */
export function findCollapsedHeadingsHidingBlock(
  blocks: readonly RichBlock[],
  collapsedHeadingIds: ReadonlySet<string>,
  targetBlockId: string,
  options: { skipFirstHeading?: boolean; includeSelf?: boolean } = {},
): string[] {
  if (!targetBlockId || collapsedHeadingIds.size === 0) return [];
  const targets = listHeadingFoldTargets(blocks, { skipFirstHeading: options.skipFirstHeading });
  const blockById = new Map<string, RichBlock>();
  indexAllBlocks(blocks, blockById);
  const toUnfold: string[] = [];
  for (const target of targets) {
    if (!collapsedHeadingIds.has(target.id)) continue;
    if (target.id === targetBlockId) {
      if (options.includeSelf) toUnfold.push(target.id);
      continue;
    }
    const subtree = new Set<string>();
    const headingBlock = blockById.get(target.id);
    if (headingBlock?.children?.length) {
      collectSubtreeBlockIds(headingBlock.children, subtree);
    }
    for (const bid of target.bodyBlockIds) {
      subtree.add(bid);
      const bodyBlock = blockById.get(bid);
      if (bodyBlock?.children?.length) {
        collectSubtreeBlockIds(bodyBlock.children, subtree);
      }
    }
    if (subtree.has(targetBlockId)) {
      toUnfold.push(target.id);
    }
  }
  return toUnfold;
}

/**
 * 查找包含指定块的最近一个可折叠标题 id（若块本身就是可折叠标题，返回它自己）。
 * 用于键盘快捷键（Mod + .）折叠光标所在章节。
 */
export function findEnclosingHeadingId(
  blocks: readonly RichBlock[],
  targetBlockId: string,
  options: { skipFirstHeading?: boolean } = {},
): string | null {
  if (!targetBlockId) return null;

  type Frame = { list: readonly RichBlock[]; index: number; isRoot: boolean };
  const findPath = (list: readonly RichBlock[], isRoot: boolean): Frame[] | null => {
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (b.id === targetBlockId) {
        return [{ list, index: i, isRoot }];
      }
      if (b.children?.length) {
        const sub = findPath(b.children, false);
        if (sub) return [{ list, index: i, isRoot }, ...sub];
      }
    }
    return null;
  };

  const path = findPath(blocks, true);
  if (!path) return null;

  for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const { list, index, isRoot } = path[depth];
    const skipFirst = isRoot && options.skipFirstHeading === true && list[0]?.type === 'heading';
    for (let i = index; i >= 0; i -= 1) {
      if (skipFirst && i === 0) break;
      const candidate = list[i];
      if (candidate.type === 'heading' && candidate.id) {
        return candidate.id;
      }
    }
  }
  return null;
}

/** 将块数组内所有 heading 标题级别统一降级 `delta` 级（上限 H6），用于把外卡内联吸收进当前章节时不打乱层级。 */
export function demoteHeadingsInBlocks(blocks: readonly RichBlock[], delta: number): RichBlock[] {
  if (delta <= 0) return blocks as RichBlock[];
  return blocks.map((block) => {
    let next = block;
    if (block.type === 'heading') {
      const currentLevel = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
      const nextLevel = Math.min(6, currentLevel + delta);
      if (nextLevel !== currentLevel) {
        next = { ...next, props: { ...(next.props ?? {}), level: nextLevel } };
      }
    }
    if (next.children?.length) {
      const nextChildren = demoteHeadingsInBlocks(next.children, delta);
      if (nextChildren !== next.children) {
        next = { ...next, children: nextChildren };
      }
    }
    return next;
  });
}

/** 判断文档中是否包含除首行主标题外的章节子标题（H2–H6）。 */
export function hasSectionBlocks(doc: RichDoc | undefined): boolean {
  if (!doc?.blocks?.length) return false;
  return doc.blocks.some((b, idx) => idx > 0 && b.type === 'heading');
}

/** 递归查找指定 id 的块（含所在父数组与索引）。 */
export function findBlockById(
  blocks: readonly RichBlock[],
  blockId: string,
): { block: RichBlock; parentList: readonly RichBlock[]; index: number; depth: number } | undefined {
  const walk = (
    list: readonly RichBlock[],
    depth: number,
  ): { block: RichBlock; parentList: readonly RichBlock[]; index: number; depth: number } | undefined => {
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (b.id === blockId) return { block: b, parentList: list, index: i, depth };
      if (b.children?.length) {
        const hit = walk(b.children, depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(blocks, 0);
}

/** 深拷贝块树并重新分配唯一 block id（避免内联 / 拆分后出现重复 id）。 */
export function cloneBlocksWithFreshIds(
  blocks: readonly RichBlock[],
  idFactory: () => string,
): RichBlock[] {
  return blocks.map((block) => {
    const cloned = structuredClone(block);
    cloned.id = idFactory();
    if (cloned.children && cloned.children.length > 0) {
      cloned.children = cloneBlocksWithFreshIds(cloned.children, idFactory);
    }
    return cloned;
  });
}

/** 在不可变块树中替换指定 id 的块（replacement 为数组，支持展开或删除）。 */
export function replaceBlockInTree(
  blocks: readonly RichBlock[],
  targetBlockId: string,
  replacement: readonly RichBlock[],
): { blocks: RichBlock[]; replaced: boolean } {
  let replaced = false;
  const walk = (list: readonly RichBlock[]): RichBlock[] => {
    const out: RichBlock[] = [];
    for (const block of list) {
      if (block.id === targetBlockId) {
        replaced = true;
        out.push(...replacement);
        continue;
      }
      if (block.children?.length) {
        const nextChildren = walk(block.children);
        out.push(nextChildren === block.children ? block : { ...block, children: nextChildren });
      } else {
        out.push(block);
      }
    }
    return out;
  };
  const next = walk(blocks);
  return replaced ? { blocks: next, replaced: true } : { blocks: blocks as RichBlock[], replaced: false };
}

export interface CardRefTarget {
  blockId: string;
  kind: 'section' | 'heading' | 'block';
  scope: CardRefScope;
  label: string;
  /** 仅 section 有值 */
  color?: SectionColor;
  /** 仅 heading 有值 */
  level?: number;
  /** 仅 block 有值（如 table / callout / math / codeBlock） */
  blockType?: string;
  depth: number;
}

const REFERENCEABLE_STANDALONE_BLOCKS = new Set(['table', 'callout', 'math', 'codeBlock']);

/**
 * 列出单张卡片中可被局部引用的全部锚点：
 * 1. `section` 区块（最稳定、边界最清晰）；
 * 2. 子标题（H2–H6，或非首块的 H1）；
 * 3. 高价值独立块（表格 / 高亮块 / 公式块 / 代码块）。
 */
export function listCardReferenceTargets(doc: RichDoc | undefined): CardRefTarget[] {
  if (!doc?.blocks?.length) return [];
  const targets: CardRefTarget[] = [];

  const walk = (blocks: readonly RichBlock[], depth: number, isRoot: boolean) => {
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      if (block.id) {
        if (block.type === 'section') {
          const label = blockPlainText(block).trim() || '未命名区块';
          targets.push({
            blockId: block.id,
            kind: 'section',
            scope: 'section',
            label,
            color: sectionColorOf(blockProp(block, 'color')),
            depth,
          });
        } else if (block.type === 'heading') {
          const level = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
          const isCardTitle = isRoot && i === 0;
          const label = blockPlainText(block).trim();
          if (label && !isCardTitle) {
            targets.push({
              blockId: block.id,
              kind: 'heading',
              scope: 'section',
              label,
              level,
              depth,
            });
          }
        } else if (REFERENCEABLE_STANDALONE_BLOCKS.has(block.type)) {
          const rawText = blockPlainText(block).replace(/\s+/g, ' ').trim();
          const typeLabel =
            block.type === 'table'
              ? '表格'
              : block.type === 'callout'
                ? '高亮块'
                : block.type === 'math'
                  ? '公式'
                  : '代码块';
          const label = rawText ? `${typeLabel}：${rawText.slice(0, 36)}` : typeLabel;
          targets.push({
            blockId: block.id,
            kind: 'block',
            scope: 'block',
            label,
            blockType: block.type,
            depth,
          });
        }
      }
      if (block.children?.length) {
        walk(block.children, depth + 1, false);
      }
    }
  };

  walk(doc.blocks, 0, true);
  return targets;
}

export interface PartialDocExtraction {
  doc: RichDoc;
  found: boolean;
  resolvedLabel?: string;
  resolvedBlockId?: string;
  targetType?: string;
}

/**
 * 从目标卡片文档中截取局部内容（用于局部 `cardEmbed` 与局部 `cardLink` 悬停预览）：
 * - 优先按 `blockId` 精确命中；
 * - 若原块 id 已变更，回退按 `anchorLabel` 匹配同名 `section` 或 `heading`；
 * - `section` 块截取其 `children`（避免与内嵌头部重复标题）；
 * - `heading` 块按 `scope !== 'block'` 截取至下一个同级或更高级标题之前；
 * - 其余单块（表格 / 高亮 / 公式 / 代码 / 段落）原样返回该块（含其子块）。
 */
export function extractPartialDoc(
  doc: RichDoc,
  options: {
    blockId?: string;
    anchorLabel?: string;
    scope?: CardRefScope;
  },
): PartialDocExtraction {
  const blockId = options.blockId?.trim() ?? '';
  const anchorLabel = options.anchorLabel?.trim() ?? '';
  const scope = options.scope ?? (blockId || anchorLabel ? 'section' : 'card');

  if ((!blockId && !anchorLabel) || scope === 'card') {
    return { doc, found: true };
  }

  let hit = blockId ? findBlockById(doc.blocks, blockId) : undefined;

  // 兜底：若 blockId 失效，尝试按标题/区块名文本自愈匹配
  if (!hit && anchorLabel) {
    const needle = anchorLabel.toLowerCase();
    const findByText = (
      list: readonly RichBlock[],
      depth: number,
    ): { block: RichBlock; parentList: readonly RichBlock[]; index: number; depth: number } | undefined => {
      for (let i = 0; i < list.length; i += 1) {
        const b = list[i];
        if (b.type === 'section' || b.type === 'heading') {
          if (blockPlainText(b).trim().toLowerCase() === needle) {
            return { block: b, parentList: list, index: i, depth };
          }
        }
        if (b.children?.length) {
          const childHit = findByText(b.children, depth + 1);
          if (childHit) return childHit;
        }
      }
      return undefined;
    };
    hit = findByText(doc.blocks, 0);
  }

  if (!hit) {
    return {
      doc: { version: 1, blocks: [] },
      found: false,
    };
  }

  const { block, parentList, index } = hit;
  const resolvedLabel = blockPlainText(block).trim() || anchorLabel || undefined;

  if (block.type === 'section') {
    const children = block.children ?? [];
    return {
      doc: { version: 1, blocks: children },
      found: true,
      resolvedLabel,
      resolvedBlockId: block.id,
      targetType: 'section',
    };
  }

  if (block.type === 'heading' && scope !== 'block') {
    const targetLevel = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
    const slice: RichBlock[] = [];
    if (block.children?.length) {
      slice.push(...block.children);
    }
    for (let i = index + 1; i < parentList.length; i += 1) {
      const sibling = parentList[i];
      if (sibling.type === 'heading') {
        const siblingLevel = Math.min(6, Math.max(1, Number(blockProp(sibling, 'level')) || 1));
        if (siblingLevel <= targetLevel) break;
      }
      slice.push(sibling);
    }
    return {
      doc: { version: 1, blocks: slice.length > 0 ? slice : [block] },
      found: true,
      resolvedLabel,
      resolvedBlockId: block.id,
      targetType: 'heading',
    };
  }

  return {
    doc: { version: 1, blocks: [block] },
    found: true,
    resolvedLabel,
    resolvedBlockId: block.id,
    targetType: block.type,
  };
}

export interface CardRefIdentity {
  cardId: string;
  blockId?: string;
  anchorLabel?: string;
  scope?: CardRefScope;
}

export function normalizeCardRefScope(raw: unknown, hasAnchor: boolean): CardRefScope {
  if (raw === 'section' || raw === 'block' || raw === 'card') return raw;
  return hasAnchor ? 'section' : 'card';
}

export function isSameCardRef(a: CardRefIdentity, b: CardRefIdentity): boolean {
  const aCardId = a.cardId.trim();
  const bCardId = b.cardId.trim();
  if (!aCardId || aCardId !== bCardId) return false;
  const aBlockId = (a.blockId ?? '').trim();
  const bBlockId = (b.blockId ?? '').trim();
  if (aBlockId !== bBlockId) return false;
  const aAnchor = (a.anchorLabel ?? '').trim();
  const bAnchor = (b.anchorLabel ?? '').trim();
  const aScope = normalizeCardRefScope(a.scope, Boolean(aBlockId || aAnchor));
  const bScope = normalizeCardRefScope(b.scope, Boolean(bBlockId || bAnchor));
  if (aScope !== bScope) return false;
  return aBlockId ? true : aAnchor === bAnchor;
}

function readInlineCardRef(item: RichInline): CardRefIdentity | null {
  if (item.type !== 'cardLink') return null;
  const cardId = typeof item.props?.cardId === 'string' ? item.props.cardId.trim() : '';
  if (!cardId) return null;
  const blockId = typeof item.props?.blockId === 'string' ? item.props.blockId.trim() : '';
  const anchorLabel =
    typeof item.props?.anchorLabel === 'string' ? item.props.anchorLabel.trim() : '';
  const scope = normalizeCardRefScope(item.props?.scope, Boolean(blockId || anchorLabel));
  return { cardId, blockId, anchorLabel, scope };
}

function isWhitespaceOnlyTextInline(item: RichInline): boolean {
  if (item.type !== 'text') return false;
  const text = typeof item.text === 'string' ? item.text : '';
  return text.replace(/[\s\u00A0\u200B\uFEFF]+/g, '') === '';
}

const STANDALONE_CARD_LINK_BLOCK_TYPES = new Set(['paragraph', 'bulletListItem']);

/**
 * 判断一个块是否「只包含这一枚行内引用胶囊」（允许周围存在空白字符）。
 * 命中时展开引用可以直接原地替换为 `cardEmbed`，避免上方残留重复胶囊。
 */
export function isStandaloneCardLinkBlock(
  block: RichBlock | undefined,
  ref: CardRefIdentity,
): boolean {
  if (!block || !STANDALONE_CARD_LINK_BLOCK_TYPES.has(block.type)) return false;
  if (!Array.isArray(block.content)) return false;
  let matchedCount = 0;
  for (const raw of block.content) {
    if (typeof raw === 'string') {
      if ((raw as string).replace(/[\s\u00A0\u200B\uFEFF]+/g, '') !== '') return false;
      continue;
    }
    if (!raw || typeof raw !== 'object') return false;
    if (raw.type === 'cardLink') {
      const itemRef = readInlineCardRef(raw);
      if (!itemRef || !isSameCardRef(itemRef, ref)) return false;
      matchedCount += 1;
      continue;
    }
    if (isWhitespaceOnlyTextInline(raw)) continue;
    return false;
  }
  return matchedCount === 1;
}

/** 判断指定块（含表格单元格）是否已包含目标 `cardLink` 行内引用。 */
export function blockContainsCardLink(
  block: RichBlock | undefined,
  ref: CardRefIdentity,
): boolean {
  if (!block) return false;
  const hasInInlineList = (items: unknown): boolean => {
    if (!Array.isArray(items)) return false;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as RichInline;
      if (item.type === 'cardLink') {
        const itemRef = readInlineCardRef(item);
        if (itemRef && isSameCardRef(itemRef, ref)) return true;
      } else if (item.type === 'link' && Array.isArray(item.content)) {
        if (hasInInlineList(item.content)) return true;
      }
    }
    return false;
  };

  if (Array.isArray(block.content)) {
    return hasInInlineList(block.content);
  }
  if (
    block.content &&
    typeof block.content === 'object' &&
    (block.content as { type?: string }).type === 'tableContent'
  ) {
    const rows = (block.content as { rows?: Array<{ cells?: unknown[] }> }).rows;
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (!Array.isArray(row?.cells)) continue;
        for (const cell of row.cells) {
          if (Array.isArray(cell)) {
            if (hasInInlineList(cell)) return true;
          } else if (cell && typeof cell === 'object' && Array.isArray((cell as { content?: unknown[] }).content)) {
            if (hasInInlineList((cell as { content?: unknown[] }).content)) return true;
          }
        }
      }
    }
  }
  return false;
}

const CHECKLIST_PATH_KEY_PREFIX = 'path:';

/** 不可变地切换指定 `checkListItem` 块的勾选态（支持真实 `block.id` 与 `path:0.1.2`）。 */
export function toggleCheckListItemInDoc(
  doc: RichDoc,
  blockKey: string,
  forceChecked?: boolean,
): { doc: RichDoc; nextChecked: boolean; changed: boolean } {
  let changed = false;
  let nextChecked = false;
  const isPathKey = blockKey.startsWith(CHECKLIST_PATH_KEY_PREFIX);
  const targetPath = isPathKey ? blockKey.slice(CHECKLIST_PATH_KEY_PREFIX.length) : null;

  const transform = (blocks: readonly RichBlock[], pathPrefix: string): RichBlock[] => {
    let listMutated = false;
    const out = blocks.map((block, i) => {
      const currentPath = pathPrefix ? `${pathPrefix}.${i}` : String(i);
      const matched = targetPath !== null ? currentPath === targetPath : block.id === blockKey;
      if (matched && block.type === 'checkListItem') {
        const current = block.props?.checked === true;
        const target = typeof forceChecked === 'boolean' ? forceChecked : !current;
        nextChecked = target;
        if (target !== current) {
          changed = true;
          listMutated = true;
          return {
            ...block,
            props: { ...(block.props ?? {}), checked: target },
          };
        }
        return block;
      }
      if (block.children?.length) {
        const nextChildren = transform(block.children, currentPath);
        if (nextChildren !== block.children) {
          listMutated = true;
          return { ...block, children: nextChildren };
        }
      }
      return block;
    });
    return listMutated ? out : (blocks as RichBlock[]);
  };

  const nextBlocks = transform(doc.blocks, '');
  if (!changed) return { doc, nextChecked, changed: false };
  return { doc: { ...doc, blocks: nextBlocks }, nextChecked, changed: true };
}
