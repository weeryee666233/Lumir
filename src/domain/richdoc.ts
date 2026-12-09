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

import type {
  RichBlock,
  RichDoc,
  RichInline,
  RichTableCell,
  RichTableContent,
  RichTextStyles,
} from './types';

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
  if (type === 'cardLink') {
    const props = isRecord(value.props) ? value.props : {};
    const cardId = asString(props.cardId).trim();
    if (!cardId) return undefined;
    const label = asString(props.label).trim().slice(0, 120);
    return {
      type: 'cardLink',
      props: { cardId, label },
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
  return {
    ...(typeof value.id === 'string' && value.id ? { id: value.id.slice(0, 80) } : {}),
    type,
    ...(isRecord(value.props) ? { props: value.props } : {}),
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
  for (const raw of rawBlocks.slice(0, MAX_BLOCKS)) {
    const block = normalizeBlock(raw, 0);
    if (block) blocks.push(block);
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
    if (item.type === 'cardLink') {
      const label = asString(item.props?.label).trim() || asString(item.props?.cardId).trim();
      if (label) result += label;
      continue;
    }
    if (typeof item.text === 'string') result += item.text;
    else if (typeof item.content === 'string') result += item.content;
    else if (Array.isArray(item.content)) result += inlinePlainText(item.content);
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
    return label ? `内嵌卡片：${label}` : '';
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

    if (char === '\\' && index + 1 < source.length) {
      buffer += source[index + 1];
      index += 2;
      continue;
    }

    if (char === '`') {
      const end = source.indexOf('`', index + 1);
      if (end > index + 1) {
        flush();
        pushStyled(out, source.slice(index + 1, end), { code: true });
        index = end + 1;
        continue;
      }
    }

    if (source.startsWith('**', index) || source.startsWith('__', index)) {
      const marker = source.slice(index, index + 2);
      const end = source.indexOf(marker, index + 2);
      if (end > index + 2) {
        flush();
        pushStyled(out, source.slice(index + 2, end), { bold: true });
        index = end + 2;
        continue;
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

    // P1-4：双链卡片引用 `[[标题|card:id]]`
    if (source.startsWith('[[', index)) {
      const close = source.indexOf(']]', index + 2);
      if (close > index + 2) {
        const inner = source.slice(index + 2, close);
        const match = inner.match(/^(.*?)\|card:([A-Za-z0-9_-]+)$/);
        if (match) {
          flush();
          out.push({
            type: 'cardLink',
            props: {
              cardId: match[2].trim(),
              label: match[1].trim(),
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
      const end = source.indexOf(char, index + 1);
      if (end > index + 1 && source[end + 1] !== char) {
        flush();
        pushStyled(out, source.slice(index + 1, end), { italic: true });
        index = end + 1;
        continue;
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
  const listStack: Array<{ level: number; type: string; block: RichBlock }> = [];
  let paragraphBuffer: string[] = [];

  const flushParagraph = () => {
    if (paragraphBuffer.length === 0) return;
    const text = paragraphBuffer.join(options.mergeParagraphs ? ' ' : '\n');
    paragraphBuffer = [];
    const content = parseInlineMarkdown(text);
    if (content.length > 0) blocks.push({ type: 'paragraph', content });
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
      blocks.push(block);
    }
    listStack.length = level + 1;
    listStack[level] = { level, type: block.type, block };
  };

  const appendStandalone = (block: RichBlock) => {
    flushParagraph();
    resetList();
    blocks.push(block);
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

    if (line.trim() === '') {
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
      blocks.push({
        type: 'table',
        content: { type: 'tableContent', headerRows: 1, rows },
      });
      continue;
    }

    // P1-4：卡片全文内嵌独占一行 `![[标题|card:id]]`
    const embedMatch = line.match(/^\s*!\[\[(.*?)\|card:([A-Za-z0-9_-]+)\]\]\s*$/);
    if (embedMatch) {
      appendStandalone({
        type: 'cardEmbed',
        props: {
          cardId: embedMatch[2].trim(),
          label: embedMatch[1].trim(),
          collapsed: false,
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
      if (item.type === 'cardLink') {
        const cardId = asString(item.props?.cardId).trim();
        const label = asString(item.props?.label).trim() || cardId;
        return cardId ? `[[${label}|card:${cardId}]]` : '';
      }
      if (item.type === 'link') {
        return `[${inlineToMarkdown(item.content)}](${item.href ?? ''})`;
      }
      let text = typeof item.text === 'string' ? item.text : inlineToMarkdown(item.content);
      if (!text) return '';
      const styles = item.styles ?? {};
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
      const fence = '```';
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
      return cardId ? `${indent}![[${label || cardId}|card:${cardId}]]` : '';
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

function blocksToMarkdownLines(blocks: readonly RichBlock[], indent: string): string[] {
  const lines: string[] = [];
  let numberedIndex = 1;
  for (const block of blocks) {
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
      lines.push(...blocksToMarkdownLines(block.children, childIndent));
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
}

export interface DocStats {
  /** 非空白字符数（中文按字计） */
  chars: number;
  /** 中文按字 + 拉丁按词 */
  words: number;
  blocks: number;
  outline: DocOutlineItem[];
}

export function docStats(doc: RichDoc | undefined): DocStats {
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
        if (text) outline.push({ ...(block.id ? { id: block.id } : {}), level, text });
      }
      if (block.children) walk(block.children);
    }
  };
  if (doc) walk(doc.blocks);

  return {
    chars,
    words: latinWords + cjkChars,
    blocks: doc ? countBlocks(doc.blocks) : 0,
    outline,
  };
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

/** 规整单个标签名（去前导 `#`、去空白、过滤纯数字与非法字符；非法返回空串）。 */
export function normalizeTagName(raw: string): string {
  const cleaned = raw.trim().replace(/^#+/, '').replace(/\s+/g, '');
  if (!cleaned || /^\d+$/.test(cleaned)) return '';
  const sliced = cleaned.slice(0, 24);
  return VALID_TAG_TOKEN.test(sliced) ? sliced : '';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeExactTagRegex(tag: string): RegExp {
  return new RegExp(`(^|[^\\w#&/])#${escapeRegExp(tag)}(?![\\p{L}\\p{N}_-])`, 'gu');
}

function collectDocTags(doc: RichDoc): Set<string> {
  const text = plainTextFromDoc(doc);
  const found = new Set<string>();
  for (const match of text.matchAll(INLINE_TAG_SCAN)) {
    const tag = match[2];
    if (tag && !/^\d+$/.test(tag)) found.add(tag);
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
    if (item.styles?.code) return item;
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
    if (block.type === 'codeBlock') {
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