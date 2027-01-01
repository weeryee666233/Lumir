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
} from '../types';

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const MAX_BLOCKS = 3000;

const MAX_DEPTH = 12;

const MAX_TEXT_LENGTH = 400_000;

const MAX_TABLE_ROWS = 300;

const MAX_TABLE_COLS = 30;

export const LIST_TYPES = new Set(['bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem']);

const SAFE_LINK_SCHEME = /^(https?:|mailto:|tel:)/i;

const SAFE_IMAGE_SCHEME = /^(https?:|blob:)/i;

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown, fallback = ''): string {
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
    if (block.type === 'ink' || block.type === 'toc') {
      // 手写块 / 目录块本身就是有效内容载体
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
