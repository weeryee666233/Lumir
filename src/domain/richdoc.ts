/**
 * 富文本文档：结构契约 + 纯函数工具（不依赖编辑器）。
 *
 * 为什么要这一层：
 * - **数据不等于 UI**：BlockNote 的块 JSON 是事实源，但领域层只认 `RichDoc` 这个最小结构。
 *   渲染（读态）、搜索（纯文本投影）、导出（Markdown 投影）、AI 上下文都从同一份 doc 派生，
 *   不会出现"编辑器里是 A、卡片上是 B"。
 * - **可测**：Markdown ↔ 块结构的解析/序列化全是纯函数，不需要 DOM，也不拖进 1MB 的编辑器。
 * - **可迁移**：以后换编辑器、或把 doc 导出成静态站点，都不必重写数据。
 *
 * 投影关系（写入时同步，读取时只读）：
 *   doc.blocks ──plainTextFromBlocks──▶ payload.text（搜索 / 标签 / 旧界面）
 *              └─markdownFromBlocks──▶ payload.md   （复制 / 导出 / AI）
 */

import {
  DEFAULT_SECTION_COLOR,
  SECTION_COLORS,
  type CardRefScope,
  type RichBlock,
  type RichDoc,
  type RichInline,
  type RichTableCell,
  type RichTableContent,
  type RichTextStyles,
  type SectionColor,
} from './types';
import {
  extractStandaloneDisplayMath,
  hasMathSyntax,
  matchDisplayEnvStart,
  matchMathAt,
  splitMathSegments,
} from '@/lib/math';

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const MAX_BLOCKS = 3000;
const MAX_DEPTH = 12;
const MAX_TEXT_LENGTH = 400_000;
const MAX_TABLE_ROWS = 300;
const MAX_TABLE_COLS = 30;

const LIST_TYPES = new Set(['bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem']);

const SAFE_LINK_SCHEME = /^(https?:|mailto:|tel:)/i;
const SAFE_IMAGE_SCHEME = /^(https?:|blob:)/i;

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function clampText(value: string): string {
  return value.length > MAX_TEXT_LENGTH ? value.slice(0, MAX_TEXT_LENGTH) : value;
}

/** 链接白名单：只放行有明确协议的 http(s)/mailto/tel，以及站内相对地址。 */
export function safeLinkHref(raw: string): string | undefined {
  const href = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!href) return undefined;
  if (href.startsWith('#') || href.startsWith('/') || href.startsWith('./') || href.startsWith('../')) {
    return href;
  }
  if (SAFE_LINK_SCHEME.test(href)) return href;
  // 没有协议头的相对地址（foo/bar、a.html）允许；`javascript:` 等一律拒绝
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return undefined;
  return href;
}

/** 图片地址白名单：http(s)、blob、data:image；拒绝 data:text/html / javascript。 */
export function safeImageSrc(raw: string): string | undefined {
  const src = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!src) return undefined;
  if (/^data:/i.test(src)) return /^data:image\//i.test(src) ? src : undefined;
  if (SAFE_IMAGE_SCHEME.test(src)) return src;
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return undefined;
  return src;
}

// ---------------------------------------------------------------------------
// 规范化：从任意（IndexedDB 旧数据 / BlockNote 输出 / JSON）收敛成 RichDoc
// ---------------------------------------------------------------------------

export function isRichDoc(value: unknown): value is RichDoc {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.blocks)) return false;
  if (value.blocks.length === 0 || value.blocks.length > MAX_BLOCKS) return false;
  return value.blocks.every((block) => isRecord(block) && typeof block.type === 'string' && block.type.length > 0);
}

function normalizeStyles(value: unknown): RichTextStyles | undefined {
  if (!isRecord(value)) return undefined;
  const styles: RichTextStyles = {};
  for (const key of ['bold', 'italic', 'underline', 'strike', 'code'] as const) {
    if (value[key] === true) styles[key] = true;
  }
  for (const key of ['textColor', 'backgroundColor'] as const) {
    const color = value[key];
    if (typeof color === 'string' && color && color !== 'default') styles[key] = color.slice(0, 40);
  }
  return Object.keys(styles).length > 0 ? styles : undefined;
}

function normalizeInline(value: unknown, depth: number): RichInline | undefined {
  if (typeof value === 'string') return { type: 'text', text: clampText(value) };
  if (!isRecord(value)) return undefined;
  if (depth > 8) return undefined;

  const type = asString(value.type) || 'text';
  if (type === 'inlineMath') {
    const props = isRecord(value.props) ? value.props : {};
    const latex = clampText(asString(props.latex)).trim();
    if (!latex) return undefined;
    return {
      type: 'inlineMath',
      props: { latex },
    };
  }
  if (type === 'cardLink') {
    const props = isRecord(value.props) ? value.props : {};
    const cardId = asString(props.cardId).trim();
    if (!cardId) return undefined;
    const label = asString(props.label).trim().slice(0, 120);
    const blockId = asString(props.blockId).trim().slice(0, 80);
    const anchorLabel = asString(props.anchorLabel).trim().slice(0, 120);
    const rawScope = asString(props.scope).trim();
    const scope: CardRefScope | undefined =
      rawScope === 'section' || rawScope === 'block' ? rawScope : undefined;
    return {
      type: 'cardLink',
      props: {
        cardId,
        label,
        ...(blockId ? { blockId } : {}),
        ...(anchorLabel ? { anchorLabel } : {}),
        ...(scope ? { scope } : {}),
      },
    };
  }
  if (type === 'link') {
    const href = typeof value.href === 'string' ? safeLinkHref(value.href) : undefined;
    if (!href) return undefined;
    const rawContent = Array.isArray(value.content) ? value.content : [];
    return {
      type: 'link',
      href,
      content: rawContent
        .map((item) => normalizeInline(item, depth + 1))
        .filter((item): item is RichInline => Boolean(item)),
    };
  }

  const text = typeof value.text === 'string' ? clampText(value.text) : undefined;
  const styles = normalizeStyles(value.styles);
  if (text === undefined && !Array.isArray(value.content)) return undefined;
  return {
    type,
    ...(text !== undefined ? { text } : {}),
    ...(styles ? { styles } : {}),
    ...(Array.isArray(value.content)
      ? {
          content: value.content
            .map((item) => normalizeInline(item, depth + 1))
            .filter((item): item is RichInline => Boolean(item)),
        }
      : {}),
  };
}

function normalizeCell(value: unknown, depth: number): RichTableCell | RichInline[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeInline(item, depth + 1))
      .filter((item): item is RichInline => Boolean(item));
  }
  if (isRecord(value) && Array.isArray(value.content)) {
    return {
      type: 'tableCell',
      props: isRecord(value.props) ? value.props : undefined,
      content: value.content
        .map((item) => normalizeInline(item, depth + 1))
        .filter((item): item is RichInline => Boolean(item)),
    };
  }
  return [];
}

function normalizeTable(value: Record<string, unknown>, depth: number): RichTableContent | undefined {
  const rowsRaw = Array.isArray(value.rows) ? value.rows.slice(0, MAX_TABLE_ROWS) : [];
  if (rowsRaw.length === 0) return undefined;
  const rows = rowsRaw.map((row) => {
    const cellsRaw = isRecord(row) && Array.isArray(row.cells) ? row.cells.slice(0, MAX_TABLE_COLS) : [];
    return { cells: cellsRaw.map((cell) => normalizeCell(cell, depth)) };
  });
  const clean = rows.filter((row) => row.cells.length > 0);
  if (clean.length === 0) return undefined;
  const columnWidths = Array.isArray(value.columnWidths)
    ? value.columnWidths.slice(0, MAX_TABLE_COLS).map((width) =>
        typeof width === 'number' && Number.isFinite(width) ? width : undefined,
      )
    : undefined;
  return {
    type: 'tableContent',
    ...(typeof value.headerRows === 'number' ? { headerRows: value.headerRows } : {}),
    ...(typeof value.headerCols === 'number' ? { headerCols: value.headerCols } : {}),
    ...(columnWidths ? { columnWidths } : {}),
    rows: clean,
  };
}

function normalizeContent(value: unknown, depth: number): RichBlock['content'] | undefined {
  if (typeof value === 'string') return clampText(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeInline(item, depth + 1))
      .filter((item): item is RichInline => Boolean(item));
  }
  if (isRecord(value) && value.type === 'tableContent') return normalizeTable(value, depth);
  return undefined;
}

function normalizeBlock(value: unknown, depth: number): RichBlock | undefined {
  if (!isRecord(value) || depth > MAX_DEPTH) return undefined;
  const type = asString(value.type).slice(0, 60);
  if (!type) return undefined;
  const childrenRaw = Array.isArray(value.children) ? value.children.slice(0, MAX_BLOCKS) : [];
  const children = childrenRaw
    .map((child) => normalizeBlock(child, depth + 1))
    .filter((child): child is RichBlock => Boolean(child));
  const content = normalizeContent(value.content, depth);
  let normalizedProps = isRecord(value.props) ? value.props : undefined;
  if (type === 'section') {
    const rawColor = asString(normalizedProps?.color);
    const color: SectionColor = (SECTION_COLORS as readonly string[]).includes(rawColor)
      ? (rawColor as SectionColor)
      : DEFAULT_SECTION_COLOR;
    const collapsed = normalizedProps?.collapsed === true;
    normalizedProps = { ...normalizedProps, color, collapsed };
  }
  return {
    ...(typeof value.id === 'string' && value.id ? { id: value.id.slice(0, 80) } : {}),
    type,
    ...(normalizedProps ? { props: normalizedProps } : {}),
    ...(content !== undefined ? { content } : {}),
    ...(children.length > 0 ? { children } : {}),
  };
}

/**
 * 把任意输入收敛成合法的 RichDoc。
 * - 空文档 / 结构不对 → undefined（调用方回落到纯文本）
 * - 块 id 保留（目录跳转、编辑器增量更新都要用）
 * - 超长文本、超多块、超深嵌套会被截断，避免坏数据把 UI 拖死
 */
export function normalizeRichDoc(value: unknown): RichDoc | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined;
  const rawBlocks = Array.isArray(value.blocks) ? value.blocks : [];
  if (rawBlocks.length === 0) return undefined;
  const blocks: RichBlock[] = [];
  // 兼容旧版显式 section 块：自动展平为对应层级的标准 heading + 同级子块（零列表缩进）
  const pushNormalized = (raw: unknown, sectionDepth: number) => {
    const block = normalizeBlock(raw, 0);
    if (!block) return;
    if (block.type === 'section') {
      const headingBlock: RichBlock = {
        ...(block.id ? { id: block.id } : {}),
        type: 'heading',
        props: {
          level: Math.min(6, 2 + sectionDepth),
        },
        ...(block.content !== undefined ? { content: block.content } : {}),
      };
      blocks.push(headingBlock);
      if (block.children?.length) {
        for (const child of block.children) {
          pushNormalized(child, sectionDepth + 1);
        }
      }
      return;
    }
    blocks.push(block);
  };
  for (const raw of rawBlocks.slice(0, MAX_BLOCKS)) {
    pushNormalized(raw, 0);
  }
  if (blocks.length === 0) return undefined;
  return { version: 1, blocks };
}

// ---------------------------------------------------------------------------
// 表格块工具（v3：表格是文档里的块，不再是独立卡片）
// ---------------------------------------------------------------------------

function inlineOfText(text: string): RichInline[] {
  return text ? [{ type: 'text', text }] : [];
}

function tableCellOfText(text: string): RichTableCell {
  return { type: 'tableCell', content: inlineOfText(text) };
}

/** 从「列名 + 行数组」造一份表格内容；缺格补 '—'，列数按 columns。 */
export function tableContentFromRows(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): RichTableContent {
  const width = Math.max(1, columns.length);
  const header = Array.from({ length: width }, (_, index) => columns[index] ?? '');
  return {
    type: 'tableContent',
    headerRows: 1,
    rows: [
      { cells: header.map((cell) => tableCellOfText(cell)) },
      ...rows.map((row) => ({
        cells: Array.from({ length: width }, (_, index) => tableCellOfText(row[index] ?? '—')),
      })),
    ],
  };
}

/** 造一个表格块（AI 对比表 / 种子 / 迁移共用）。 */
export function tableBlockFromRows(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  id?: string,
): RichBlock {
  return {
    ...(id ? { id } : {}),
    type: 'table',
    content: tableContentFromRows(columns, rows),
  };
}

/** 深度收集文档里的表格块（含子块）。 */
export function listTableBlocks(blocks: readonly RichBlock[]): RichBlock[] {
  const result: RichBlock[] = [];
  const walk = (list: readonly RichBlock[]) => {
    for (const block of list) {
      if (block.type === 'table') result.push(block);
      if (block.children && block.children.length > 0) walk(block.children);
    }
  };
  walk(blocks);
  return result;
}

function tableContentOf(block: RichBlock): RichTableContent | undefined {
  if (!block.content || Array.isArray(block.content) || typeof block.content === 'string') return undefined;
  return block.content.type === 'tableContent' ? block.content : undefined;
}

/** 表格块某一格的纯文本（编辑器外改表 / 读态展示用）。 */
export function tableCellText(block: RichBlock, row: number, col: number): string {
  const content = tableContentOf(block);
  const cell = content?.rows[row]?.cells[col];
  if (!cell) return '';
  return Array.isArray(cell) ? inlinePlainText(cell) : inlinePlainText(cell.content);
}

/** 把表格块转成纯文本二维数组（含表头行）。 */
export function tableBlockRows(block: RichBlock): string[][] {
  const content = tableContentOf(block);
  if (!content) return [];
  return content.rows.map((row) => row.cells.map((cell) => (Array.isArray(cell) ? inlinePlainText(cell) : inlinePlainText(cell.content))));
}

/** 改写文档里某个表格块的单元格；返回新 doc（找不到 / 行列出界时原样返回同名引用）。 */
export function setTableCellInDoc(
  doc: RichDoc,
  blockId: string,
  row: number,
  col: number,
  text: string,
): RichDoc {
  let changed = false;
  const walk = (blocks: RichBlock[]): RichBlock[] =>
    blocks.map((block) => {
      if (block.id !== blockId || block.type !== 'table') {
        if (!block.children || block.children.length === 0) return block;
        const children = walk(block.children);
        return children === block.children ? block : { ...block, children };
      }
      const content = tableContentOf(block);
      if (!content) return block;
      if (!content.rows[row] || !content.rows[row].cells[col]) return block;
      const rows = content.rows.map((item, rowIndex) => {
        if (rowIndex !== row) return item;
        const cells = item.cells.map((cell, colIndex) => {
          if (colIndex !== col) return cell;
          const props = Array.isArray(cell) ? undefined : cell.props;
          return {
            type: 'tableCell',
            ...(props ? { props } : {}),
            content: inlineOfText(text),
          } satisfies RichTableCell;
        });
        return { ...item, cells };
      });
      changed = true;
      return { ...block, content: { ...content, rows } };
    });

  const blocks = walk(doc.blocks);
  return changed ? { ...doc, blocks } : doc;
}

/**
 * 在文档里某个表格块末尾追加一行；缺省行按契约补「首列'新增项' + 其余'—'」，
 * 与「加一行」按钮的旧手感一致。没有可参照的列数时原样返回。
 */
export function appendTableRowInDoc(doc: RichDoc, blockId: string, row?: readonly string[]): RichDoc {
  let changed = false;
  const walk = (blocks: RichBlock[]): RichBlock[] =>
    blocks.map((block) => {
      if (block.id !== blockId || block.type !== 'table') {
        if (!block.children || block.children.length === 0) return block;
        const children = walk(block.children);
        return children === block.children ? block : { ...block, children };
      }
      const content = tableContentOf(block);
      if (!content || content.rows.length === 0) return block;
      const width = content.rows[0].cells.length;
      const cells = Array.from({ length: width }, (_, index) =>
        tableCellOfText(row?.[index] ?? (index === 0 ? '新增项' : '—')),
      );
      changed = true;
      return { ...block, content: { ...content, rows: [...content.rows, { cells }] } };
    });

  const blocks = walk(doc.blocks);
  return changed ? { ...doc, blocks } : doc;
}

// ---------------------------------------------------------------------------
// 纯文本投影
// ---------------------------------------------------------------------------

export function inlinePlainText(content: RichInline[] | string | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let result = '';
  for (const item of content) {
    if (item.type === 'inlineMath') {
      const latex = asString(item.props?.latex).trim();
      if (latex) result += latex;
      continue;
    }
    if (item.type === 'cardLink') {
      const label = asString(item.props?.label).trim() || asString(item.props?.cardId).trim();
      const anchor = asString(item.props?.anchorLabel).trim();
      if (label) result += anchor ? `${label} › ${anchor}` : label;
      continue;
    }
    if (typeof item.text === 'string') result += item.text;
    else if (typeof item.content === 'string') result += item.content;
    else if (Array.isArray(item.content)) result += inlinePlainText(item.content);
  }
  return result;
}

/** 保留 `$...$` 定界符的行内纯文本提取（用于标题与卡片预览的 KaTeX 渲染）。 */
export function inlineTextWithMath(content: RichInline[] | string | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let result = '';
  for (const item of content) {
    if (item.type === 'inlineMath') {
      const latex = asString(item.props?.latex).trim();
      if (latex) result += `$${latex}$`;
      continue;
    }
    if (item.type === 'cardLink') {
      const label = asString(item.props?.label).trim() || asString(item.props?.cardId).trim();
      const anchor = asString(item.props?.anchorLabel).trim();
      if (label) result += anchor ? `${label} › ${anchor}` : label;
      continue;
    }
    if (typeof item.text === 'string') result += item.text;
    else if (typeof item.content === 'string') result += item.content;
    else if (Array.isArray(item.content)) result += inlineTextWithMath(item.content);
  }
  return result;
}

function cellPlainText(cell: RichTableCell | RichInline[]): string {
  if (Array.isArray(cell)) return inlinePlainText(cell);
  return inlinePlainText(cell.content);
}

/** 块的正文（不含子块）——一行表格、一段代码、一个标题。 */
export function blockPlainText(block: RichBlock): string {
  // 图片 / 附件本身没有文字，但 caption / name 是它可被搜索的"正文"
  if (block.type === 'image' || block.type === 'video' || block.type === 'audio' || block.type === 'file') {
    const props = block.props ?? {};
    const label = asString(props.caption).trim() || asString(props.name).trim();
    if (label) return label;
  }
  if (block.type === 'cardEmbed') {
    const props = block.props ?? {};
    const label = asString(props.label).trim() || asString(props.cardId).trim();
    const anchor = asString(props.anchorLabel).trim();
    const display = anchor && label ? `${label} › ${anchor}` : label;
    return display ? `内嵌卡片：${display}` : '';
  }
  if (block.type === 'math') {
    const props = block.props ?? {};
    return asString(props.latex).trim();
  }
  if (block.type === 'ink') {
    const props = block.props ?? {};
    const caption = asString(props.caption).trim();
    if (caption) return caption;
    const strokesRaw = asString(props.strokes).trim();
    if (strokesRaw && strokesRaw !== '[]') return '手写笔记';
    return '';
  }
  if (typeof block.content === 'string') return block.content;
  if (Array.isArray(block.content)) return inlinePlainText(block.content);
  if (block.content && block.content.type === 'tableContent') {
    return block.content.rows
      .map((row) => row.cells.map((cell) => cellPlainText(cell).trim()).join(' | '))
      .join('\n');
  }
  return '';
}

/** 保留 `$...$` 公式定界符的块文本（用于标题和卡片列表/白板预览的 KaTeX 渲染）。 */
export function blockTextWithMath(block: RichBlock): string {
  if (block.type === 'math') {
    const props = block.props ?? {};
    const latex = asString(props.latex).trim();
    return latex ? `$${latex.replace(/\s*\n\s*/g, ' ')}$` : '';
  }
  if (typeof block.content === 'string') return block.content;
  if (Array.isArray(block.content)) return inlineTextWithMath(block.content);
  if (block.content && block.content.type === 'tableContent') {
    return block.content.rows
      .map((row) =>
        row.cells
          .map((cell) => inlineTextWithMath(Array.isArray(cell) ? cell : cell.content).trim())
          .join(' | '),
      )
      .join('\n');
  }
  return blockPlainText(block);
}

/** 整份文档保留 `$...$` 定界符的文本投影（用于卡片列表/白板预览渲染 KaTeX）。 */
export function plainTextWithMathFromDoc(doc: RichDoc | undefined): string {
  if (!doc || !Array.isArray(doc.blocks) || doc.blocks.length === 0) return '';
  const lines: string[] = [];
  const walk = (blocks: readonly RichBlock[]) => {
    for (const block of blocks) {
      const text = blockTextWithMath(block).trimEnd();
      if (text) lines.push(text);
      if (block.children && block.children.length > 0) walk(block.children);
    }
  };
  walk(doc.blocks);
  return lines.join('\n');
}

/** 整份文档的纯文本投影：按块换行（子块递归，缩进两格）。 */
export function plainTextFromBlocks(blocks: readonly RichBlock[], depth = 0): string {
  const lines: string[] = [];
  for (const block of blocks) {
    const text = blockPlainText(block).trimEnd();
    if (text) lines.push(text);
    if (block.children && block.children.length > 0) {
      const childText = plainTextFromBlocks(block.children, depth + 1);
      if (childText) lines.push(childText);
    }
  }
  return lines.join('\n');
}

export function plainTextFromDoc(doc: RichDoc | undefined): string {
  return doc ? plainTextFromBlocks(doc.blocks) : '';
}

/** 有没有"真正的正文"：空段落不算；图片、表格、代码里的文字算。 */
export function docHasContent(doc: RichDoc | undefined): boolean {
  if (!doc) return false;
  return blocksHaveContent(doc.blocks);
}

function blocksHaveContent(blocks: readonly RichBlock[]): boolean {
  for (const block of blocks) {
    if (block.type === 'image') {
      const url = isRecord(block.props) ? asString(block.props.url) : '';
      if (url.trim()) return true;
    }
    if (block.type === 'video' || block.type === 'audio' || block.type === 'file') {
      const url = isRecord(block.props) ? asString(block.props.url) : '';
      if (url.trim()) return true;
    }
    if (block.type === 'cardEmbed') {
      const cardId = isRecord(block.props) ? asString(block.props.cardId) : '';
      if (cardId.trim()) return true;
    }
    if (block.type === 'math') {
      const latex = isRecord(block.props) ? asString(block.props.latex) : '';
      if (latex.trim()) return true;
    }
    if (block.type === 'ink') {
      // 手写块本身就是有效内容载体（新建空画板卡片后立即可写）
      return true;
    }
    if (blockPlainText(block).trim()) return true;
    if (block.children && blocksHaveContent(block.children)) return true;
  }
  return false;
}

export function countBlocks(blocks: readonly RichBlock[]): number {
  let count = 0;
  for (const block of blocks) {
    count += 1;
    if (block.children) count += countBlocks(block.children);
  }
  return count;
}

// ---------------------------------------------------------------------------
// 纯文本 → 文档
// ---------------------------------------------------------------------------

export function paragraphBlock(text = ''): RichBlock {
  return {
    type: 'paragraph',
    content: text ? [{ type: 'text', text }] : [],
  };
}

/** 纯文本按行成段（空行压缩成一个空段落），保持"一行就是一条"的旧手感。 */
export function blocksFromPlainText(text: string): RichBlock[] {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '');
  const lines = normalized.split('\n');
  while (lines.length > 0 && lines[0].trim() === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  if (lines.length === 0) return [paragraphBlock()];

  const blocks: RichBlock[] = [];
  let previousBlank = false;
  for (const line of lines) {
    if (line.trim() === '') {
      if (previousBlank) continue;
      previousBlank = true;
      blocks.push(paragraphBlock());
      continue;
    }
    previousBlank = false;
    blocks.push(paragraphBlock(line));
  }
  return blocks;
}

export function docFromPlainText(text: string): RichDoc {
  return { version: 1, blocks: blocksFromPlainText(text) };
}

// ---------------------------------------------------------------------------
// Markdown 解析（轻量版：标题 / 列表 / 待办 / 引用 / 代码 / 表格 / 分割线 / 图片 / 行内样式）
// ---------------------------------------------------------------------------

export interface MarkdownParseOptions {
  /** 连续非空行是否合并成一段（导入 Markdown 为 true；快记保持一行一段） */
  mergeParagraphs?: boolean;
}

function appendInline(out: RichInline[], item: RichInline): void {
  if (item.type === 'text' && typeof item.text === 'string') {
    if (!item.text) return;
    const last = out[out.length - 1];
    if (last && last.type !== 'link' && typeof last.text === 'string' && sameStyles(last.styles, item.styles)) {
      last.text += item.text;
      return;
    }
  }
  out.push(item);
}

function sameStyles(a: RichTextStyles | undefined, b: RichTextStyles | undefined): boolean {
  const left = a ?? {};
  const right = b ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if ((left as Record<string, unknown>)[key] !== (right as Record<string, unknown>)[key]) return false;
  }
  return true;
}

function pushStyled(out: RichInline[], text: string, styles: RichTextStyles): void {
  if (!text) return;
  appendInline(out, { type: 'text', text, ...(Object.keys(styles).length > 0 ? { styles } : {}) });
}

const CARD_LINK_INLINE_RE =
  /\[\[(?:[^[\]]*?\|)?card:[A-Za-z0-9_-]+(?:#[A-Za-z0-9_-]+)?(?:~(section|block))?\]\]/;
const CARD_EMBED_LINE_RE =
  /^\s*!\[\[(?:(.*?)\|)?card:([A-Za-z0-9_-]+)(?:#([A-Za-z0-9_-]+))?(?:~(section|block))?\]\]\s*$/;

/** 判断文本中是否包含 Lumir 双链卡片 / 局部区块引用语法（`[[...|card:...]]`、`[[card:...]]` 或 `![[...|card:...]]`）。 */
export function hasCardRefSyntax(text: string): boolean {
  if (!text || !text.includes('card:')) return false;
  return CARD_LINK_INLINE_RE.test(text);
}

/** 判断单行文本是否为独立的卡片/局部区块内嵌语法 `![[...|card:...]]`。 */
export function isStandaloneCardEmbedLine(text: string): boolean {
  if (!text || !text.includes('card:')) return false;
  return CARD_EMBED_LINE_RE.test(text);
}

/**
 * 行内 Markdown：`**粗**`、`*斜*`、`~~删~~`、`` `代码` ``、`[文字](链接)`、反斜杠转义。
 * 刻意不做嵌套组合（`**x *y***`）：快记场景里收益远小于复杂度。
 */
export function parseInlineMarkdown(source: string): RichInline[] {
  const out: RichInline[] = [];
  let buffer = '';
  let index = 0;

  const flush = () => {
    if (buffer) {
      pushStyled(out, buffer, {});
      buffer = '';
    }
  };

  while (index < source.length) {
    const char = source[index];

    if (char === '`') {
      const end = source.indexOf('`', index + 1);
      if (end > index + 1) {
        flush();
        pushStyled(out, source.slice(index + 1, end), { code: true });
        index = end + 1;
        continue;
      }
    }

    // 行内数学公式：`$...$`、`\( ... \)`、`$$...$$`、`\[...\]`（必须在反斜杠转义和 `*`/`_` 斜体之前处理）
    if (char === '$' || (char === '\\' && (source[index + 1] === '(' || source[index + 1] === '['))) {
      const mathHit = matchMathAt(source, index);
      if (mathHit) {
        flush();
        out.push({
          type: 'inlineMath',
          props: { latex: mathHit.content },
        });
        index = mathHit.end;
        continue;
      }
    }

    if (char === '\\' && index + 1 < source.length) {
      const nextChar = source[index + 1];
      // 只把 Markdown 标点当作转义，避免误吞未包裹公式中的 LaTeX 反斜杠命令
      if (/[\\`*_{}[\]()#+\-.!|$~]/.test(nextChar)) {
        buffer += nextChar;
        index += 2;
        continue;
      }
    }

    if (source.startsWith('**', index) || source.startsWith('__', index)) {
      const marker = source.slice(index, index + 2);
      const isUnderscore = marker === '__';
      const prevIsWord = isUnderscore && index > 0 && /[A-Za-z0-9_]/.test(source[index - 1]!);
      if (!prevIsWord) {
        let end = source.indexOf(marker, index + 2);
        while (
          isUnderscore &&
          end > index + 2 &&
          end + 2 < source.length &&
          /[A-Za-z0-9_]/.test(source[end + 2]!)
        ) {
          end = source.indexOf(marker, end + 2);
        }
        if (end > index + 2) {
          flush();
          pushStyled(out, source.slice(index + 2, end), { bold: true });
          index = end + 2;
          continue;
        }
      }
    }

    if (source.startsWith('~~', index)) {
      const end = source.indexOf('~~', index + 2);
      if (end > index + 2) {
        flush();
        pushStyled(out, source.slice(index + 2, end), { strike: true });
        index = end + 2;
        continue;
      }
    }

    // P1-4：双链卡片引用 `[[标题|card:id]]`、局部锚点引用 `[[标题#区块|card:id#blockId]]` 及简写 `[[card:id]]`
    if (source.startsWith('[[', index)) {
      const close = source.indexOf(']]', index + 2);
      if (close > index + 2) {
        const inner = source.slice(index + 2, close);
        const match = inner.match(
          /^(?:(.*?)\|)?card:([A-Za-z0-9_-]+)(?:#([A-Za-z0-9_-]+))?(?:~(section|block))?$/,
        );
        if (match) {
          flush();
          const rawLabel = (match[1] ?? '').trim();
          const cardId = match[2].trim();
          const blockId = (match[3] ?? '').trim();
          const scope = (match[4] as CardRefScope | undefined) ?? (blockId ? 'section' : undefined);
          let label = rawLabel;
          let anchorLabel = '';
          if (blockId && rawLabel.includes('#')) {
            const hashIdx = rawLabel.lastIndexOf('#');
            label = rawLabel.slice(0, hashIdx).trim();
            anchorLabel = rawLabel.slice(hashIdx + 1).trim();
          }
          out.push({
            type: 'cardLink',
            props: {
              cardId,
              label,
              ...(blockId ? { blockId } : {}),
              ...(anchorLabel ? { anchorLabel } : {}),
              ...(scope ? { scope } : {}),
            },
          });
          index = close + 2;
          continue;
        }
      }
    }

    if (char === '[') {
      const close = source.indexOf(']', index + 1);
      if (close > index && source[close + 1] === '(') {
        const end = source.indexOf(')', close + 2);
        if (end > close + 1) {
          const label = source.slice(index + 1, close);
          const href = safeLinkHref(source.slice(close + 2, end));
          if (href) {
            flush();
            out.push({ type: 'link', href, content: parseInlineMarkdown(label) });
            index = end + 1;
            continue;
          }
        }
      }
    }

    if (char === '*' || char === '_') {
      const isUnderscore = char === '_';
      // 遵循 CommonMark：词内下划线（如 snake_case / #tag_with_underscore）不当作斜体
      const prevIsWord = isUnderscore && index > 0 && /[A-Za-z0-9_]/.test(source[index - 1]!);
      if (!prevIsWord) {
        let end = source.indexOf(char, index + 1);
        while (
          isUnderscore &&
          end > index + 1 &&
          end + 1 < source.length &&
          /[A-Za-z0-9_]/.test(source[end + 1]!)
        ) {
          end = source.indexOf(char, end + 1);
        }
        if (end > index + 1 && source[end + 1] !== char) {
          flush();
          pushStyled(out, source.slice(index + 1, end), { italic: true });
          index = end + 1;
          continue;
        }
      }
    }

    buffer += char;
    index += 1;
  }

  flush();
  return out;
}

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split('|').map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function markdownImageLine(line: string): { alt: string; url: string } | null {
  const match = line.match(/^\s*!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/);
  if (!match) return null;
  const url = safeImageSrc(match[2]);
  if (!url) return null;
  return { alt: match[1] ?? '', url };
}

/**
 * Markdown → 块结构。
 * 不是完整 CommonMark：目标是"用户手写 / 粘贴的笔记能变成真正的块"，
 * 覆盖标题、列表（含嵌套）、待办、引用、代码、表格、分割线、图片与常用行内样式。
 */
export function blocksFromMarkdown(markdown: string, options: MarkdownParseOptions = {}): RichBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: RichBlock[] = [];
  const sectionStack: RichBlock[] = [];
  const listStack: Array<{ level: number; type: string; block: RichBlock }> = [];
  let paragraphBuffer: string[] = [];

  const pushToCurrentContainer = (block: RichBlock) => {
    const activeSection = sectionStack[sectionStack.length - 1];
    if (activeSection) {
      activeSection.children = [...(activeSection.children ?? []), block];
    } else {
      blocks.push(block);
    }
  };

  const flushParagraph = () => {
    if (paragraphBuffer.length === 0) return;
    const text = paragraphBuffer.join(options.mergeParagraphs ? ' ' : '\n');
    paragraphBuffer = [];
    const content = parseInlineMarkdown(text);
    if (content.length > 0) pushToCurrentContainer({ type: 'paragraph', content });
  };

  const resetList = () => {
    listStack.length = 0;
  };

  const appendListBlock = (block: RichBlock, rawLevel: number) => {
    flushParagraph();
    const level = Math.max(0, Math.min(rawLevel, listStack.length));
    if (level > 0) {
      const parent = listStack[level - 1];
      parent.block.children = [...(parent.block.children ?? []), block];
    } else {
      pushToCurrentContainer(block);
    }
    listStack.length = level + 1;
    listStack[level] = { level, type: block.type, block };
  };

  const appendStandalone = (block: RichBlock) => {
    flushParagraph();
    resetList();
    pushToCurrentContainer(block);
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    // 代码围栏
    const fence = line.match(/^\s{0,3}```+\s*([\w#+.-]*)\s*$/);
    if (fence) {
      flushParagraph();
      resetList();
      const language = (fence[1] || 'text').slice(0, 40);
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s{0,3}```+\s*$/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      blocks.push({
        type: 'codeBlock',
        props: { language },
        content: codeLines.join('\n'),
      });
      continue;
    }

    // 块级数学公式：单行 `$$...$$` / `\[...\]` / `\begin{...}...\end{...}`
    const standaloneMath = extractStandaloneDisplayMath(line);
    if (standaloneMath) {
      appendStandalone({
        type: 'math',
        props: { latex: standaloneMath },
      });
      continue;
    }

    // 多行 `$$ ... $$` 块级公式
    const openDoubleDollar = line.match(/^\s*\$\$\s*(.*)$/);
    if (openDoubleDollar) {
      flushParagraph();
      resetList();
      const bodyLines: string[] = [];
      const firstRest = openDoubleDollar[1];
      if (firstRest) bodyLines.push(firstRest);
      let closed = false;
      let scan = index + 1;
      while (scan < lines.length) {
        const current = lines[scan];
        const closeMatch = current.match(/^(.*?)\$\$\s*$/);
        if (closeMatch) {
          if (closeMatch[1].trim()) bodyLines.push(closeMatch[1]);
          closed = true;
          break;
        }
        bodyLines.push(current);
        scan += 1;
      }
      if (closed) {
        const latex = bodyLines.join('\n').trim();
        if (latex) {
          blocks.push({ type: 'math', props: { latex } });
        }
        index = scan;
        continue;
      }
    }

    // 多行 `\[ ... \]` 块级公式
    const openBracketMath = line.match(/^\s*\\\[\s*(.*)$/);
    if (openBracketMath) {
      flushParagraph();
      resetList();
      const bodyLines: string[] = [];
      if (openBracketMath[1]) bodyLines.push(openBracketMath[1]);
      let closed = false;
      let scan = index + 1;
      while (scan < lines.length) {
        const current = lines[scan];
        const closeMatch = current.match(/^(.*?)\\\]\s*$/);
        if (closeMatch) {
          if (closeMatch[1].trim()) bodyLines.push(closeMatch[1]);
          closed = true;
          break;
        }
        bodyLines.push(current);
        scan += 1;
      }
      if (closed) {
        const latex = bodyLines.join('\n').trim();
        if (latex) {
          blocks.push({ type: 'math', props: { latex } });
        }
        index = scan;
        continue;
      }
    }

    // 多行 `\begin{align|equation|...} ... \end{...}` 块级公式
    const envName = matchDisplayEnvStart(line);
    if (envName) {
      const endNeedle = `\\end{${envName}}`;
      const envLines: string[] = [line.trimEnd()];
      let closed = line.includes(endNeedle);
      let scan = index;
      while (!closed && scan + 1 < lines.length) {
        scan += 1;
        envLines.push(lines[scan].trimEnd());
        if (lines[scan].includes(endNeedle)) {
          closed = true;
          break;
        }
      }
      if (closed) {
        appendStandalone({
          type: 'math',
          props: { latex: envLines.join('\n').trim() },
        });
        index = scan;
        continue;
      }
    }

    if (line.trim() === '') {
      flushParagraph();
      resetList();
      continue;
    }

    // 兼容旧版 section 注释：仅忽略注释行，标题行自然按原生 Markdown heading 解析
    if (/^\s*<!--\s*\/?lumir:section(?:\s+[^>]*)?\s*-->\s*$/.test(line)) {
      flushParagraph();
      resetList();
      continue;
    }

    // 分割线
    if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      appendStandalone({ type: 'divider' });
      continue;
    }

    // 标题
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      appendStandalone({
        type: 'heading',
        props: { level: heading[1].length },
        content: parseInlineMarkdown(heading[2]),
      });
      continue;
    }

    // GFM 表格：当前行 + 下一行是分隔行
    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      flushParagraph();
      resetList();
      const header = splitTableRow(line);
      const rows: RichTableContent['rows'] = [
        { cells: header.map((cell) => ({ type: 'tableCell', content: parseInlineMarkdown(cell) })) },
      ];
      index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim() !== '') {
        rows.push({
          cells: splitTableRow(lines[index]).map((cell) => ({
            type: 'tableCell',
            content: parseInlineMarkdown(cell),
          })),
        });
        index += 1;
      }
      index -= 1;
      pushToCurrentContainer({
        type: 'table',
        content: { type: 'tableContent', headerRows: 1, rows },
      });
      continue;
    }

    // P1-4：卡片全文/局部内嵌独占一行 `![[标题|card:id]]` 或 `![[标题#区块|card:id#blockId]]`
    const embedMatch = line.match(CARD_EMBED_LINE_RE);
    if (embedMatch) {
      const rawLabel = (embedMatch[1] ?? '').trim();
      const cardId = embedMatch[2].trim();
      const blockId = (embedMatch[3] ?? '').trim();
      const scope = (embedMatch[4] as CardRefScope | undefined) ?? (blockId ? 'section' : undefined);
      let label = rawLabel;
      let anchorLabel = '';
      if (blockId && rawLabel.includes('#')) {
        const hashIdx = rawLabel.lastIndexOf('#');
        label = rawLabel.slice(0, hashIdx).trim();
        anchorLabel = rawLabel.slice(hashIdx + 1).trim();
      }
      appendStandalone({
        type: 'cardEmbed',
        props: {
          cardId,
          label,
          collapsed: false,
          ...(blockId ? { blockId } : {}),
          ...(anchorLabel ? { anchorLabel } : {}),
          ...(scope ? { scope } : {}),
        },
      });
      continue;
    }

    // 图片独占一行
    const image = markdownImageLine(line);
    if (image) {
      appendStandalone({
        type: 'image',
        props: { url: image.url, name: image.alt, caption: image.alt },
      });
      continue;
    }

    // 引用
    const quote = line.match(/^\s{0,3}>\s?(.*)$/);
    if (quote) {
      appendStandalone({ type: 'quote', content: parseInlineMarkdown(quote[1]) });
      continue;
    }

    // 待办
    const todo = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (todo) {
      appendListBlock(
        {
          type: 'checkListItem',
          props: { checked: todo[2].toLowerCase() === 'x' },
          content: parseInlineMarkdown(todo[3]),
        },
        Math.floor(todo[1].length / 2),
      );
      continue;
    }

    // 无序列表
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      appendListBlock(
        { type: 'bulletListItem', content: parseInlineMarkdown(bullet[2]) },
        Math.floor(bullet[1].length / 2),
      );
      continue;
    }

    // 有序列表
    const numbered = line.match(/^(\s*)\d+[.)]\s+(.*)$/);
    if (numbered) {
      appendListBlock(
        { type: 'numberedListItem', content: parseInlineMarkdown(numbered[2]) },
        Math.floor(numbered[1].length / 2),
      );
      continue;
    }

    resetList();
    if (options.mergeParagraphs) {
      paragraphBuffer.push(line.trim());
    } else {
      // 快记：一行就是一块，保留"随手记多条"的原有手感
      appendStandalone({ type: 'paragraph', content: parseInlineMarkdown(line.trim()) });
    }
  }

  flushParagraph();
  return blocks.length > 0 ? blocks : [paragraphBlock()];
}

export function docFromMarkdown(markdown: string, options?: MarkdownParseOptions): RichDoc {
  return { version: 1, blocks: blocksFromMarkdown(markdown, options) };
}

/** 分隔文本识别：Tab / 竖线 / 列数一致的逗号行。只认明确的表格形状，不误伤普通中文。 */
export function detectDelimitedTable(
  text: string,
): { columns: string[]; rows: string[][] } | null {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) return null;

  const splitPipe = (line: string): string[] => {
    let body = line;
    if (body.startsWith('|')) body = body.slice(1);
    if (body.endsWith('|')) body = body.slice(0, -1);
    return body.split('|').map((cell) => cell.trim().replace(/\\\|/g, '|'));
  };

  let split: ((line: string) => string[]) | null = null;
  if (lines.every((line) => line.includes('|'))) {
    split = splitPipe;
  } else if (lines.every((line) => line.includes('\t'))) {
    split = (line) => line.split('\t').map((cell) => cell.trim());
  } else {
    // 逗号分列必须「每行列数一致 + 不是句子结尾」才认，避免把普通中文误判成表格
    const counts = new Set(lines.map((line) => line.split(/[,，]/).length));
    const sameWidth = counts.size === 1 && [...counts][0] >= 2 && [...counts][0] <= 6;
    const punctuated = lines.some((line) => /[。！？；：]$/.test(line));
    if (sameWidth && !punctuated) split = (line) => line.split(/[,，]/).map((cell) => cell.trim());
  }
  if (!split) return null;

  const all = lines
    .filter((line) => !/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(line))
    .map(split);
  const dataRows = all.filter((row) => row.some((cell) => cell.length > 0));
  if (dataRows.length < 2) return null;

  const width = Math.min(6, Math.max(1, dataRows[0].length));
  if (width < 2) return null;
  const columns = Array.from({ length: width }, (_, index) => dataRows[0][index] ?? '');
  const rows = dataRows.slice(1).map((row) =>
    Array.from({ length: width }, (_, index) => row[index] ?? '—'),
  );
  return { columns, rows };
}

/**
 * 智能识别（插入面板的「智能识别」）：粘贴的文本先看是不是分隔表格，
 * 不是就按 Markdown 解析成块。全部本地完成，不上传。
 */
export function smartBlocksFromText(text: string): RichBlock[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const table = detectDelimitedTable(trimmed);
  if (table) return [tableBlockFromRows(table.columns, table.rows)];
  return blocksFromMarkdown(trimmed, { mergeParagraphs: true });
}

/** 快记时判断"这段文本值得按 Markdown 解析"：宁可少转，不要误伤普通中文。 */
export function looksLikeMarkdown(text: string): boolean {
  if (!text.trim()) return false;
  if (/^\s{0,3}(#{1,6})\s+\S/m.test(text)) return true;
  if (/^\s{0,3}```/m.test(text)) return true;
  if (/^\s{0,3}([-*+])\s+\[[ xX]\]\s+/m.test(text)) return true;
  if (/^\s{0,3}([-*+])\s+\S/m.test(text)) return true;
  if (/^\s{0,3}\d+[.)]\s+\S/m.test(text)) return true;
  if (/^\s{0,3}>\s?\S/m.test(text)) return true;
  if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/m.test(text)) return true;
  if (/^\s*\|.+\|\s*$/m.test(text) && text.includes('---')) return true;
  if (/(\*\*|__)[^\s*][^*]*(\*\*|__)/.test(text)) return true;
  if (/`[^`\n]+`/.test(text)) return true;
  if (/\[[^\]\n]+\]\((https?:|mailto:|\/|#)[^)\s]+\)/i.test(text)) return true;
  if (hasMathSyntax(text)) return true;
  if (hasCardRefSyntax(text)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 块结构 → Markdown
// ---------------------------------------------------------------------------

function inlineToMarkdown(content: RichInline[] | RichTableContent | string | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((item) => {
      if (item.type === 'inlineMath') {
        const latex = asString(item.props?.latex).trim();
        return latex ? '$' + latex + '$' : '';
      }
      if (item.type === 'cardLink') {
        const cardId = asString(item.props?.cardId).trim();
        const label = asString(item.props?.label).trim() || cardId;
        const blockId = asString(item.props?.blockId).trim();
        const anchorLabel = asString(item.props?.anchorLabel).trim();
        const scope = asString(item.props?.scope).trim();
        if (!cardId) return '';
        if (blockId) {
          const displayLabel = anchorLabel ? `${label}#${anchorLabel}` : label;
          const scopeSuffix = scope === 'block' ? '~block' : '';
          return `[[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`;
        }
        return `[[${label}|card:${cardId}]]`;
      }
      if (item.type === 'link') {
        return `[${inlineToMarkdown(item.content)}](${item.href ?? ''})`;
      }
      let text = typeof item.text === 'string' ? item.text : inlineToMarkdown(item.content);
      if (!text) return '';
      const styles = item.styles ?? {};
      // 若普通文本节点内含会被二次解析误判为公式的 `$` 对，导出时转义为 `\$` 保持幂等往返
      if (!styles.code && text.includes('$') && hasMathSyntax(text)) {
        text = text.replace(/\$/g, '\\$');
      }
      if (styles.code) text = `\`${text}\``;
      if (styles.bold) text = `**${text}**`;
      if (styles.italic) text = `*${text}*`;
      if (styles.strike) text = `~~${text}~~`;
      if (styles.underline) text = `<u>${text}</u>`;
      return text;
    })
    .join('');
}

function blockProp(block: RichBlock, key: string): unknown {
  return isRecord(block.props) ? block.props[key] : undefined;
}

function blockToMarkdown(block: RichBlock, indent: string): string {
  const content = inlineToMarkdown(block.content);
  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
      return `${indent}${'#'.repeat(level)} ${content}`.trimEnd();
    }
    case 'bulletListItem':
    case 'toggleListItem':
      return `${indent}- ${content}`.trimEnd();
    case 'numberedListItem':
      return `${indent}1. ${content}`.trimEnd();
    case 'checkListItem': {
      const checked = blockProp(block, 'checked') === true;
      return `${indent}- [${checked ? 'x' : ' '}] ${content}`.trimEnd();
    }
    case 'quote':
      return `${indent}> ${content}`.trimEnd();
    case 'callout':
      return `${indent}> ${content}`.trimEnd();
    case 'status':
      return `${indent}● ${content}`.trimEnd();
    case 'codeBlock': {
      const language = typeof blockProp(block, 'language') === 'string' ? (blockProp(block, 'language') as string) : '';
      const code = typeof block.content === 'string' ? block.content : content;
      // 若代码内容自身包含三个及以上反引号，使用更长的围栏保证往返解析无损
      let maxTicks = 2;
      for (const m of code.matchAll(/`+/g)) {
        if (m[0].length > maxTicks) maxTicks = m[0].length;
      }
      const fence = '`'.repeat(maxTicks + 1);
      return `${indent}${fence}${language}\n${code}\n${indent}${fence}`;
    }
    case 'divider':
      return `${indent}---`;
    case 'pageBreak':
      return `${indent}---`;
    case 'image': {
      const url = safeImageSrc(typeof blockProp(block, 'url') === 'string' ? (blockProp(block, 'url') as string) : '');
      if (!url) return '';
      const caption = typeof blockProp(block, 'caption') === 'string' ? (blockProp(block, 'caption') as string) : '';
      return `${indent}![${caption}](${url})`;
    }
    case 'cardEmbed': {
      const cardId = typeof blockProp(block, 'cardId') === 'string' ? (blockProp(block, 'cardId') as string).trim() : '';
      const label = typeof blockProp(block, 'label') === 'string' ? (blockProp(block, 'label') as string).trim() : '';
      const blockId = typeof blockProp(block, 'blockId') === 'string' ? (blockProp(block, 'blockId') as string).trim() : '';
      const anchorLabel = typeof blockProp(block, 'anchorLabel') === 'string' ? (blockProp(block, 'anchorLabel') as string).trim() : '';
      const scope = typeof blockProp(block, 'scope') === 'string' ? (blockProp(block, 'scope') as string).trim() : '';
      if (!cardId) return '';
      if (blockId) {
        const displayLabel = anchorLabel ? `${label || cardId}#${anchorLabel}` : (label || cardId);
        const scopeSuffix = scope === 'block' ? '~block' : '';
        return `${indent}![[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`;
      }
      return `${indent}![[${label || cardId}|card:${cardId}]]`;
    }
    case 'math': {
      const latex = typeof blockProp(block, 'latex') === 'string' ? (blockProp(block, 'latex') as string).trim() : '';
      if (!latex) return '';
      return `${indent}$$\n${latex}\n${indent}$$`;
    }
    case 'ink': {
      const caption = typeof blockProp(block, 'caption') === 'string' ? (blockProp(block, 'caption') as string).trim() : '';
      return `${indent}> [手写笔记${caption ? ` · ${caption}` : ''}]`;
    }
    case 'file':
    case 'audio':
    case 'video': {
      const url = safeLinkHref(typeof blockProp(block, 'url') === 'string' ? (blockProp(block, 'url') as string) : '');
      const name = typeof blockProp(block, 'name') === 'string' ? (blockProp(block, 'name') as string) : '';
      if (!url) return name ? `${indent}${name}` : '';
      return `${indent}[${name || '附件'}](${url})`;
    }
    case 'table': {
      if (!block.content || Array.isArray(block.content) || typeof block.content === 'string') return '';
      const rows = block.content.rows;
      if (rows.length === 0) return '';
      const cellText = (cell: RichTableContent['rows'][number]['cells'][number]): string =>
        (Array.isArray(cell) ? inlineToMarkdown(cell) : inlineToMarkdown(cell.content)).replace(/\|/g, '\\|');
      const header = rows[0].cells.map(cellText);
      const lines = [
        `${indent}| ${header.join(' | ')} |`,
        `${indent}| ${header.map(() => '---').join(' | ')} |`,
      ];
      for (const row of rows.slice(1)) {
        lines.push(`${indent}| ${row.cells.map(cellText).join(' | ')} |`);
      }
      return lines.join('\n');
    }
    default:
      return `${indent}${content}`.trimEnd();
  }
}

function blocksToMarkdownLines(blocks: readonly RichBlock[], indent: string, sectionDepth = 0): string[] {
  const lines: string[] = [];
  let numberedIndex = 1;
  for (const block of blocks) {
    if (block.type === 'section') {
      numberedIndex = 1;
      const titleText = inlineToMarkdown(block.content).trim() || '未命名区块';
      const headingHashes = '#'.repeat(Math.min(6, 2 + sectionDepth));
      lines.push(`${indent}${headingHashes} ${titleText}`);
      if (block.children && block.children.length > 0) {
        lines.push(...blocksToMarkdownLines(block.children, indent, sectionDepth + 1));
      }
      continue;
    }
    let line = blockToMarkdown(block, indent);
    if (block.type === 'numberedListItem') {
      line = line.replace(/^(\s*)1\. /, `$1${numberedIndex}. `);
      numberedIndex += 1;
    } else {
      numberedIndex = 1;
    }
    if (line) lines.push(line);
    if (block.children && block.children.length > 0) {
      const childIndent = LIST_TYPES.has(block.type) ? `${indent}  ` : indent;
      lines.push(...blocksToMarkdownLines(block.children, childIndent, sectionDepth));
    }
  }
  return lines;
}

/**
 * 块结构 → Markdown。
 * 只用于"没有编辑器实例"的场景（复制卡片、导出、旧数据补 md）；
 * 编辑器打开时会用 BlockNote 自己的序列化，语义更完整。
 */
export function markdownFromBlocks(blocks: readonly RichBlock[]): string {
  const lines = blocksToMarkdownLines(blocks, '');
  // 相邻的列表行用单换行，其余块之间空一行
  let result = '';
  for (const line of lines) {
    if (!result) {
      result = line;
      continue;
    }
    const previousList = /^\s*(?:[-*+]|\d+\.)\s/.test(result.slice(result.lastIndexOf('\n') + 1));
    const currentList = /^\s*(?:[-*+]|\d+\.)\s/.test(line);
    result += previousList && currentList ? '\n' : '\n\n';
    result += line;
  }
  return result.trim();
}

export function markdownFromDoc(doc: RichDoc | undefined): string {
  return doc ? markdownFromBlocks(doc.blocks) : '';
}

// ---------------------------------------------------------------------------
// 统计与大纲
// ---------------------------------------------------------------------------

export interface DocOutlineItem {
  /** 编辑器块 id；没有 id 的旧数据不可跳转 */
  id?: string;
  level: number;
  text: string;
  /** 'section' = 卡片内 Section 容器块；缺省 / 'heading' = 普通标题块 */
  kind?: 'heading' | 'section';
  color?: SectionColor;
}

export interface DocStats {
  /** 非空白字符数（中文按字计） */
  chars: number;
  /** 中文按字 + 拉丁按词 */
  words: number;
  blocks: number;
  /** 预计阅读分钟数（按中文 400 字/分钟、英文 220 词/分钟估算，至少 1 分钟） */
  readingMinutes: number;
  outline: DocOutlineItem[];
}

const docStatsCache = new WeakMap<RichDoc, DocStats>();

export function docStats(doc: RichDoc | undefined): DocStats {
  if (doc) {
    const cached = docStatsCache.get(doc);
    if (cached) return cached;
  }
  const plain = plainTextFromDoc(doc).trim();
  const chars = [...plain.replace(/\s/g, '')].length;
  const latinWords = plain.match(/[A-Za-z0-9][A-Za-z0-9_'’-]*/g)?.length ?? 0;
  const cjkChars = plain.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g)?.length ?? 0;
  const outline: DocOutlineItem[] = [];

  const walk = (blocks: readonly RichBlock[]) => {
    for (const block of blocks) {
      if (block.type === 'heading') {
        const level = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
        const text = blockPlainText(block).trim();
        if (text) {
          outline.push({
            ...(block.id ? { id: block.id } : {}),
            level,
            text,
            kind: 'heading',
          });
        }
      }
      if (block.children) walk(block.children);
    }
  };
  if (doc) walk(doc.blocks);

  const words = latinWords + cjkChars;
  const rawMinutes = cjkChars / 400 + latinWords / 220;
  const stats: DocStats = {
    chars,
    words,
    blocks: doc ? countBlocks(doc.blocks) : 0,
    readingMinutes: words === 0 ? 0 : Math.max(1, Math.ceil(rawMinutes)),
    outline,
  };
  if (doc) docStatsCache.set(doc, stats);
  return stats;
}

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
// 无损行内 #标签 与追加块操作（直接改写 RichDoc 块，保留原有加粗 / 链接 / 图片 / 表格）
// ---------------------------------------------------------------------------

const VALID_TAG_TOKEN = /^[\p{L}\p{N}_-]{1,24}$/u;
const TAG_ONLY_LINE = /^(?:#[\p{L}\p{N}_-]{1,24}\s*)+$/u;
const INLINE_TAG_SCAN = /(^|[^\w#&/])#([\p{L}\p{N}_-]{1,24})/gu;
const IGNORED_TAG_NAMES = new Set(['39', '34', 'x27', 'x22', 'top', 'bottom']);

/** 规整单个标签名（去前导 `#`、去空白、过滤纯数字/保留实体与非法字符；非法返回空串）。 */
export function normalizeTagName(raw: string): string {
  const cleaned = raw.trim().replace(/^#+/, '').replace(/\s+/g, '');
  if (!cleaned || /^\d+$/.test(cleaned) || IGNORED_TAG_NAMES.has(cleaned)) return '';
  const sliced = cleaned.slice(0, 24);
  return VALID_TAG_TOKEN.test(sliced) ? sliced : '';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeExactTagRegex(tag: string): RegExp {
  return new RegExp(`(^|[^\\w#&/])#${escapeRegExp(tag)}(?![\\p{L}\\p{N}_-])`, 'gu');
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

    // 3) 块内行内公式升级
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
