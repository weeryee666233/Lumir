/**
 * 富文本读态渲染器（不挂编辑器）。
 *
 * 为什么不用 BlockNoteView 的只读模式：时间流里可能有几十张卡，每张都实例化
 * 一个 ProseMirror 编辑器，内存和首屏都会崩。这里直接把块结构渲染成 DOM：
 * - 零编辑器开销，滚动/折叠都便宜；
 * - 样式完全受设计 token 控制（字号、行高、颜色与卡片流一致）；
 * - 链接/图片地址走白名单，坏数据最多降级成纯文本，不会注入脚本。
 *
 * 编辑时才懒加载 BlockNote（DocEditorSheet）。
 *
 * 表格读态支持可选的**就地编辑**（editable）：note 卡在时间流里直接改表格单元格 /
 * 加一行，不必打开全屏编辑器。没有传 editable 时保持纯只读（导图抽屉、AI 上下文等）。
 */

import { memo, useCallback, useState, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { MathFormula } from '@/components/MathFormula';
import { InkPreview } from '@/components/ink/InkCanvas';
import { cn } from '@/components/ui';
import { DEFAULT_INK_HEIGHT, DEFAULT_INK_WIDTH, parseStrokes } from '@/lib/ink';
import { extractStandaloneDisplayMath, splitMathSegments } from '@/lib/math';
import { blockPlainText, inlinePlainText, safeImageSrc, safeLinkHref, sectionColorOf } from '@/domain/richdoc';
import { findHashtagMatches } from '@/domain/selectors';
import type { RichBlock, RichDoc, RichInline, RichTableContent, RichTextStyles, SectionColor } from '@/domain/types';

// 颜色名来自 BlockNote 的默认色板；只映射到本项目 token，不引入它的整包样式。
const TEXT_COLORS: Record<string, string> = {
  gray: 'rt-text-gray',
  brown: 'rt-text-brown',
  red: 'rt-text-red',
  orange: 'rt-text-orange',
  yellow: 'rt-text-yellow',
  green: 'rt-text-green',
  blue: 'rt-text-blue',
  purple: 'rt-text-purple',
  pink: 'rt-text-pink',
};

const BG_COLORS: Record<string, string> = {
  gray: 'rt-bg-gray',
  brown: 'rt-bg-brown',
  red: 'rt-bg-red',
  orange: 'rt-bg-orange',
  yellow: 'rt-bg-yellow',
  green: 'rt-bg-green',
  blue: 'rt-bg-blue',
  purple: 'rt-bg-purple',
  pink: 'rt-bg-pink',
};

const ALIGN: Record<string, string> = {
  center: 'text-center',
  right: 'text-right',
  justify: 'text-justify',
};

/** 高亮块 / 状态胶囊的色调（见 spec §7.1；未知值一律回落到 amber）。 */
type Tone = 'amber' | 'jade' | 'accent' | 'rose' | 'neutral';

function toneOf(value: unknown, fallback: Tone = 'amber'): Tone {
  return value === 'amber' || value === 'jade' || value === 'accent' || value === 'rose' || value === 'neutral'
    ? value
    : fallback;
}

/** 高亮块：浅色底 + 左侧 3px 色条。 */
const CALLOUT_TONES: Record<Exclude<Tone, 'neutral'>, string> = {
  amber: 'bg-amber-50/75 border-l-amber-400',
  jade: 'bg-jade-50 border-l-jade-500',
  accent: 'bg-accent-50 border-l-accent-500',
  rose: 'bg-rose-50 border-l-rose-400',
};

/** 卡片内 Section 区块读态色板（与白板 5 色低饱和色板对齐）。 */
const SECTION_READ_THEMES: Record<SectionColor, { frame: string; dot: string; nested: string }> = {
  slate: {
    frame: 'border-line border-l-ink-400 bg-paper/65',
    dot: 'bg-ink-400',
    nested: 'border-l-ink-300',
  },
  indigo: {
    frame: 'border-accent-200/80 border-l-accent-500 bg-accent-50/35',
    dot: 'bg-accent-500',
    nested: 'border-l-accent-400',
  },
  emerald: {
    frame: 'border-jade-200/80 border-l-jade-500 bg-jade-50/40',
    dot: 'bg-jade-500',
    nested: 'border-l-jade-400',
  },
  amber: {
    frame: 'border-amber-200/85 border-l-amber-500 bg-amber-50/40',
    dot: 'bg-amber-500',
    nested: 'border-l-amber-400',
  },
  rose: {
    frame: 'border-rose-200/80 border-l-rose-400 bg-rose-50/45',
    dot: 'bg-rose-500',
    nested: 'border-l-rose-400',
  },
};

/** 状态胶囊：圆点 + 文案，tone 同时作用于边框/底色/文字/圆点。 */
const STATUS_TONES: Record<Tone, { capsule: string; dot: string }> = {
  amber: { capsule: 'border-amber-200 bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
  jade: { capsule: 'border-jade-200 bg-jade-50 text-jade-700', dot: 'bg-jade-500' },
  accent: { capsule: 'border-accent-200 bg-accent-50 text-accent-700', dot: 'bg-accent-500' },
  rose: { capsule: 'border-rose-100 bg-rose-50 text-rose-600', dot: 'bg-rose-500' },
  neutral: { capsule: 'border-line bg-paper-deep text-ink-600', dot: 'bg-ink-400' },
};

function stylesOf(value: unknown): RichTextStyles {
  return value && typeof value === 'object' ? (value as RichTextStyles) : {};
}

// ---------------------------------------------------------------------------
// 行内
// ---------------------------------------------------------------------------

function renderTextWithHashtags(text: string, onTagClick?: (tag: string) => void): ReactNode {
  const matches = findHashtagMatches(text);
  if (matches.length === 0) return text;
  const parts: ReactNode[] = [];
  let cursor = 0;
  matches.forEach((match, idx) => {
    if (match.start > cursor) {
      parts.push(text.slice(cursor, match.start));
    }
    if (onTagClick) {
      parts.push(
        <button
          key={`tag-${idx}-${match.start}`}
          type="button"
          data-card-no-open
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onTagClick(match.tag);
          }}
          title={`只看 #${match.tag}`}
          className="lumir-inline-tag"
        >
          <span className="lumir-inline-tag-hash">#</span>
          {match.tag}
        </button>,
      );
    } else {
      parts.push(
        <span key={`tag-${idx}-${match.start}`} className="lumir-inline-tag">
          <span className="lumir-inline-tag-hash">#</span>
          {match.tag}
        </span>,
      );
    }
    cursor = match.end;
  });
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

/** 先拆分行内/块级数学公式（避免公式内 `#` 被误解析为标签），其余纯文本段再高亮 `#标签`。 */
function renderTextWithMathAndHashtags(text: string, onTagClick?: (tag: string) => void): ReactNode {
  const segments = splitMathSegments(text, { skipInlineCode: false });
  if (segments.length === 0) return text;
  if (segments.length === 1 && segments[0].kind === 'text') {
    return renderTextWithHashtags(text, onTagClick);
  }
  return segments.map((seg, idx) => {
    if (seg.kind === 'inline') {
      return <MathFormula key={`m-i-${idx}-${seg.start}`} latex={seg.content} />;
    }
    if (seg.kind === 'display') {
      return <MathFormula key={`m-d-${idx}-${seg.start}`} latex={seg.content} display />;
    }
    return <span key={`m-t-${idx}-${seg.start}`}>{renderTextWithHashtags(seg.content, onTagClick)}</span>;
  });
}

function Inline({
  content,
  onTagClick,
  insideLink = false,
}: {
  content: RichInline[] | string | undefined;
  onTagClick?: (tag: string) => void;
  insideLink?: boolean;
}) {
  if (typeof content === 'string') {
    return <>{insideLink ? content : renderTextWithMathAndHashtags(content, onTagClick)}</>;
  }
  if (!Array.isArray(content)) return null;
  return (
    <>
      {content.map((item, index) => (
        <InlineNode key={index} item={item} onTagClick={onTagClick} insideLink={insideLink} />
      ))}
    </>
  );
}

function InlineNode({
  item,
  onTagClick,
  insideLink = false,
}: {
  item: RichInline;
  onTagClick?: (tag: string) => void;
  insideLink?: boolean;
}) {
  if (item.type === 'inlineMath') {
    const latex = typeof item.props?.latex === 'string' ? item.props.latex : '';
    if (!latex.trim()) return null;
    return <MathFormula latex={latex} />;
  }
  if (item.type === 'cardLink') {
    const label =
      (typeof item.props?.label === 'string' && item.props.label.trim()) ||
      (typeof item.props?.cardId === 'string' && item.props.cardId.trim()) ||
      '引用卡片';
    const anchor = typeof item.props?.anchorLabel === 'string' ? item.props.anchorLabel.trim() : '';
    return (
      <span className="mx-0.5 inline-flex max-w-[280px] items-center gap-1 rounded-md border border-accent-200/80 bg-accent-50/80 px-1.5 py-[1px] align-baseline text-[0.92em] font-medium text-accent-700">
        <Icon name={anchor ? 'layers' : 'link'} className="h-3 w-3 shrink-0 opacity-75" />
        <span className="truncate">{label}</span>
        {anchor ? (
          <>
            <span className="shrink-0 opacity-50">›</span>
            <span className="max-w-[110px] truncate text-accent-800">{anchor}</span>
          </>
        ) : null}
      </span>
    );
  }
  if (item.type === 'link') {
    const href = safeLinkHref(item.href ?? '');
    const text = inlinePlainText(item.content);
    if (!href) return <>{text}</>;
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        className="text-accent-600 underline decoration-accent-300 underline-offset-2 hover:text-accent-700"
      >
        <Inline content={item.content} insideLink />
      </a>
    );
  }

  const styles = stylesOf(item.styles);
  const rawText = item.text ?? inlinePlainText(item.content);
  if (rawText === undefined || rawText === null) return null;
  let node: ReactNode =
    !styles.code && !insideLink && typeof rawText === 'string'
      ? renderTextWithMathAndHashtags(rawText, onTagClick)
      : rawText;

  const colorClass = styles.textColor ? TEXT_COLORS[styles.textColor] : undefined;
  const bgClass = styles.backgroundColor ? BG_COLORS[styles.backgroundColor] : undefined;

  if (styles.code) node = <code className="rt-inline-code">{node}</code>;
  if (styles.bold) node = <strong className="font-semibold">{node}</strong>;
  if (styles.italic) node = <em>{node}</em>;
  if (styles.underline) node = <u>{node}</u>;
  if (styles.strike) node = <s className="text-ink-400">{node}</s>;

  if (colorClass || bgClass) {
    node = <span className={cn(colorClass, bgClass && `rounded-[3px] px-0.5 ${bgClass}`)}>{node}</span>;
  }
  return <>{node}</>;
}

// ---------------------------------------------------------------------------
// 块
// ---------------------------------------------------------------------------

function blockClasses(block: RichBlock): { color?: string; background?: string; align?: string } {
  const props = (block.props ?? {}) as { textColor?: string; backgroundColor?: string; textAlignment?: string };
  return {
    color: props.textColor ? TEXT_COLORS[props.textColor] : undefined,
    background: props.backgroundColor ? BG_COLORS[props.backgroundColor] : undefined,
    align: props.textAlignment ? ALIGN[props.textAlignment] : undefined,
  };
}

function BlockContent({ block, onTagClick }: { block: RichBlock; onTagClick?: (tag: string) => void }) {
  const content = block.content;
  if (typeof content === 'string' || Array.isArray(content)) {
    return <Inline content={content} onTagClick={onTagClick} />;
  }
  return null; // 表格 / 媒体块由各自的渲染器处理
}

function headingClass(level: number): string {
  if (level <= 1) return 'mt-3 text-headline font-semibold text-ink-900 first:mt-0';
  if (level === 2) return 'mt-3 text-title font-semibold text-ink-900 first:mt-0';
  return 'mt-2.5 text-body-lg font-semibold text-ink-900 first:mt-0';
}

function CodeBlock({ block }: { block: RichBlock }) {
  const language =
    typeof block.props?.language === 'string' && block.props.language !== 'text'
      ? block.props.language
      : '';
  const code =
    typeof block.content === 'string'
      ? block.content
      : Array.isArray(block.content)
        ? inlinePlainText(block.content)
        : '';
  if (!code.trim()) return null;
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-ink-800/60 bg-ink-950">
      {language ? (
        <div className="flex items-center justify-between border-b border-white/10 px-3 py-1">
          <span className="font-mono text-micro uppercase tracking-wide text-white/45">{language}</span>
        </div>
      ) : null}
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-5 text-white/90">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** 允许通过 data URL 下载/预览的安全不可执行 MIME 白名单（严格拒绝 HTML / SVG / XML / JS 等）。 */
const SAFE_FILE_DATA_URL_RE =
  /^data:(?:application\/(?:pdf|json|zip|x-zip-compressed|gzip|octet-stream|msword|vnd\.ms-(?:excel|powerpoint)|vnd\.openxmlformats-officedocument\.[a-z0-9.+-]+)|text\/(?:plain|csv|markdown|tab-separated-values)|image\/(?:png|jpeg|jpg|gif|webp|bmp|avif)|audio\/(?:mpeg|mp3|ogg|wav|webm|aac|flac|mp4)|video\/(?:mp4|webm|ogg))(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*(?:;base64)?,/i;

/** 附件地址白名单：除了常规链接，还放行编辑器内嵌的不可执行安全 MIME data URL（附件 ≤1.5MB 会转 data URL）。 */
export function safeFileHref(raw: string): string | undefined {
  const href = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!href) return undefined;
  if (/^data:/i.test(href)) {
    return SAFE_FILE_DATA_URL_RE.test(href) ? href : undefined;
  }
  return safeLinkHref(href);
}

function AttachmentCard({ block }: { block: RichBlock }) {
  const rawUrl = typeof block.props?.url === 'string' ? block.props.url : '';
  const url = safeFileHref(rawUrl);
  const name = (typeof block.props?.name === 'string' && block.props.name.trim()) || '附件';
  const caption = typeof block.props?.caption === 'string' ? block.props.caption.trim() : '';

  const body = (
    <>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
        <Icon name="attachment" className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-ink-800">{name}</span>
        <span className="block truncate text-micro text-ink-400">
          {caption && caption !== name ? caption : url ? '点击打开或下载' : '附件不可用'}
        </span>
      </span>
      {url ? <Icon name="download" className="h-4 w-4 shrink-0 text-ink-300" /> : null}
    </>
  );

  if (!url) {
    return (
      <div className="my-1 flex max-w-full items-center gap-2.5 rounded-xl border border-line bg-surface px-2.5 py-2">
        {body}
      </div>
    );
  }

  const downloadAttr = /^data:/i.test(url) ? name : undefined;
  return (
    <a
      href={url}
      download={downloadAttr}
      target="_blank"
      rel="noreferrer noopener"
      title={`打开附件 ${name}`}
      aria-label={`打开附件 ${name}`}
      className="my-1 flex max-w-full items-center gap-2.5 rounded-xl border border-line bg-surface px-2.5 py-2 text-ink-700 transition-colors hover:border-accent-200 hover:bg-accent-50/60"
    >
      {body}
    </a>
  );
}

// ---------------------------------------------------------------------------
// 表格（只读 / 就地编辑）
// ---------------------------------------------------------------------------

export interface RichTextEditable {
  onUpdateTableCell?: (blockId: string, row: number, col: number, value: string) => void;
  onAddTableRow?: (blockId: string) => void;
}

function TableBlock({ block, editable }: { block: RichBlock; editable?: RichTextEditable }) {
  const content = block.content;
  if (!content || typeof content === 'string' || Array.isArray(content)) return null;
  if (content.rows.length === 0) return null;

  const table = content;
  const headerRows = typeof table.headerRows === 'number' ? table.headerRows : 1;
  const headerCols = typeof table.headerCols === 'number' ? table.headerCols : 0;
  const blockId = block.id;
  const canEditCells = Boolean(editable?.onUpdateTableCell && blockId);
  const canAddRow = Boolean(editable?.onAddTableRow && blockId);
  const interactive = canEditCells || canAddRow;

  const cellNode = (
    cell: RichTableContent['rows'][number]['cells'][number],
    rowIndex: number,
    colIndex: number,
  ) => {
    const isArray = Array.isArray(cell);
    const inline = isArray ? cell : cell.content;
    const props = isArray ? undefined : (cell.props ?? {});
    const colSpan = props && typeof props.colspan === 'number' && props.colspan > 1 ? props.colspan : undefined;
    const rowSpan = props && typeof props.rowspan === 'number' && props.rowspan > 1 ? props.rowspan : undefined;
    const tag = rowIndex < Math.max(0, headerRows) ? 'th' : 'td';
    const className = cn(
      'border border-line align-top text-body',
      canEditCells ? 'p-0' : 'px-2 py-1.5',
      tag === 'th' ? 'bg-paper-deep font-medium text-ink-700' : 'text-ink-700',
      colIndex < headerCols && tag === 'td' ? 'bg-paper-deep font-medium' : undefined,
    );

    const inner = canEditCells ? (
      <input
        value={inlinePlainText(inline)}
        onChange={(event) => {
          event.stopPropagation();
          editable?.onUpdateTableCell?.(blockId!, rowIndex, colIndex, event.target.value);
        }}
        onClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        aria-label={`表格第 ${rowIndex + 1} 行第 ${colIndex + 1} 列`}
        className="block w-full min-w-[64px] bg-transparent px-2 py-1.5 text-body text-ink-700 focus:bg-paper-deep focus:outline-none"
      />
    ) : (
      <Inline content={inline} />
    );

    if (tag === 'th') {
      return (
        <th
          key={colIndex}
          scope={rowIndex === 0 ? 'col' : undefined}
          colSpan={colSpan}
          rowSpan={rowSpan}
          className={className}
        >
          {inner}
        </th>
      );
    }
    return (
      <td key={colIndex} colSpan={colSpan} rowSpan={rowSpan} className={className}>
        {inner}
      </td>
    );
  };

  return (
    <div
      className="my-2 overflow-hidden rounded-xl border border-line"
      onClick={interactive ? (event) => event.stopPropagation() : undefined}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[280px] border-collapse text-left">
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.cells.map((cell, colIndex) => cellNode(cell, rowIndex, colIndex))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canAddRow ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            editable?.onAddTableRow?.(blockId!);
          }}
          onMouseDown={(event) => event.stopPropagation()}
          aria-label="为表格加一行"
          className="press flex w-full items-center justify-center gap-1 border-t border-line-soft bg-paper-deep/60 px-2 py-1.5 text-caption font-medium text-accent-600 hover:bg-accent-50"
        >
          <Icon name="plus" className="h-3 w-3" />
          加一行
        </button>
      ) : null}
    </div>
  );
}

function CheckMarker({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'mt-[4px] grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[4px] border',
        checked ? 'border-jade-600 bg-jade-600 text-white' : 'border-line-strong bg-surface text-transparent',
      )}
    >
      <Icon name="check" className="h-2.5 w-2.5" strokeWidth={2.6} />
    </span>
  );
}

function ListItem({
  block,
  kind,
  editable,
  onTagClick,
}: {
  block: RichBlock;
  kind: 'ul' | 'ol' | 'check';
  editable?: RichTextEditable;
  onTagClick?: (tag: string) => void;
}) {
  const checked = block.props?.checked === true;
  return (
    <li className={cn('pl-0.5', kind === 'check' && 'flex list-none items-start gap-1.5')}>
      {kind === 'check' ? <CheckMarker checked={checked} /> : null}
      <div className={cn('min-w-0 flex-1', kind === 'check' && checked && 'text-ink-400 line-through')}>
        <BlockContent block={block} onTagClick={onTagClick} />
        {block.children && block.children.length > 0 ? (
          <RichBlocks blocks={block.children} nested editable={editable} onTagClick={onTagClick} />
        ) : null}
      </div>
    </li>
  );
}

function groupKind(type: string): 'ul' | 'ol' | 'check' | null {
  if (type === 'bulletListItem' || type === 'toggleListItem') return 'ul';
  if (type === 'numberedListItem') return 'ol';
  if (type === 'checkListItem') return 'check';
  return null;
}

function SingleBlock({
  block,
  nested = false,
  editable,
  onTagClick,
}: {
  block: RichBlock;
  nested?: boolean;
  editable?: RichTextEditable;
  onTagClick?: (tag: string) => void;
}) {
  const classes = blockClasses(block);
  const colorProps = classes.color;
  const bg = classes.background;
  const align = classes.align;

  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(block.props?.level) || 1));
      const className = cn(headingClass(level), colorProps, bg, align);
      const content = <BlockContent block={block} onTagClick={onTagClick} />;
      const heading =
        level === 1 ? (
          <h3 data-rt-heading={level} className={className}>{content}</h3>
        ) : level === 2 ? (
          <h4 data-rt-heading={level} className={className}>{content}</h4>
        ) : (
          <h5 data-rt-heading={level} className={className}>{content}</h5>
        );
      if (!block.children || block.children.length === 0) return heading;
      return (
        <>
          {heading}
          <RichBlocks blocks={block.children} nested editable={editable} onTagClick={onTagClick} />
        </>
      );
    }
    case 'section': {
      const color = sectionColorOf(block.props?.color);
      const collapsed = block.props?.collapsed === true;
      const theme = SECTION_READ_THEMES[color];
      const titleText = blockPlainText(block).trim();
      const childCount = block.children?.length ?? 0;
      return (
        <div
          className={cn(
            nested
              ? cn('my-1.5 border-l-2 py-0.5 pl-3', theme.nested)
              : cn('my-2 rounded-xl border border-l-[3px] px-3 py-2', theme.frame),
          )}
        >
          <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-900">
            <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-[3px]', theme.dot)} />
            <span className="min-w-0 flex-1 break-words">
              {titleText ? <BlockContent block={block} onTagClick={onTagClick} /> : '未命名区块'}
            </span>
            {collapsed && childCount > 0 ? (
              <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-normal text-ink-500">
                已折叠 · {childCount} 块
              </span>
            ) : null}
          </div>
          {!collapsed && block.children && block.children.length > 0 ? (
            <div className="mt-1">
              <RichBlocks blocks={block.children} nested editable={editable} onTagClick={onTagClick} />
            </div>
          ) : null}
        </div>
      );
    }
    case 'callout': {
      // 高亮块没有 neutral 变体：坏数据 / 缺省一律按 amber 渲染。
      const rawTone = toneOf(block.props?.tone, 'amber');
      const tone = rawTone === 'neutral' ? 'amber' : rawTone;
      const hasText =
        (typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? inlinePlainText(block.content) : '').trim()
          .length > 0;
      if (!hasText && (!block.children || block.children.length === 0)) return null;
      return (
        <div className={cn('my-1.5 rounded-xl border-l-[3px] px-3 py-2 text-ink-800', CALLOUT_TONES[tone])}>
          <div className="min-w-0 break-words">
            <BlockContent block={block} onTagClick={onTagClick} />
          </div>
          {block.children && block.children.length > 0 ? (
            <RichBlocks blocks={block.children} nested editable={editable} onTagClick={onTagClick} />
          ) : null}
        </div>
      );
    }
    case 'status': {
      const tone = toneOf(block.props?.tone, 'neutral');
      const styles = STATUS_TONES[tone];
      return (
        <div className="my-1">
          <span
            className={cn(
              'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-caption font-medium',
              styles.capsule,
            )}
          >
            <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', styles.dot)} />
            <span className="min-w-0 break-words">
              <BlockContent block={block} onTagClick={onTagClick} />
            </span>
          </span>
          {block.children && block.children.length > 0 ? (
            <RichBlocks blocks={block.children} nested editable={editable} onTagClick={onTagClick} />
          ) : null}
        </div>
      );
    }
    case 'quote':
      return (
        <blockquote
          className={cn(
            // 引用＝截图里的「会议讨论」：一条浅灰竖线 + 淡墨文字，不加底色、不加圆角。
            'my-2 border-l-2 border-line-strong py-0.5 pl-3 pr-2 text-ink-600',
            colorProps,
            align,
          )}
        >
          <BlockContent block={block} onTagClick={onTagClick} />
          {block.children && block.children.length > 0 ? (
            <RichBlocks blocks={block.children} nested editable={editable} onTagClick={onTagClick} />
          ) : null}
        </blockquote>
      );
    case 'codeBlock':
      return <CodeBlock block={block} />;
    case 'divider':
      return <hr className="my-3 border-line" />;
    case 'pageBreak':
      return <div className="my-3 border-t border-dashed border-line-strong" />;
    case 'image': {
      const src = safeImageSrc(typeof block.props?.url === 'string' ? block.props.url : '');
      const caption = typeof block.props?.caption === 'string' ? block.props.caption : '';
      const alt = caption || (typeof block.props?.name === 'string' ? block.props.name : '') || '图片';
      if (!src) return null;
      // v3.2：读态尊重编辑器里调的显示宽度（旧图没有 previewWidth 就按原样自适应）
      const rawWidth = block.props?.previewWidth;
      const previewWidth =
        typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0
          ? Math.min(720, Math.max(120, Math.round(rawWidth)))
          : undefined;
      return (
        <figure className="my-2">
          <img
            src={src}
            alt={alt}
            loading="lazy"
            referrerPolicy="no-referrer"
            style={previewWidth ? { maxWidth: `${previewWidth}px` } : undefined}
            className="mx-auto max-h-[360px] w-auto max-w-full rounded-xl border border-line bg-paper-deep object-contain"
          />
          {caption ? <figcaption className="mt-1 text-center text-caption text-ink-400">{caption}</figcaption> : null}
        </figure>
      );
    }
    case 'table':
      return <TableBlock block={block} editable={editable} />;
    case 'file':
      return <AttachmentCard block={block} />;
    case 'cardEmbed': {
      const label =
        (typeof block.props?.label === 'string' && block.props.label.trim()) ||
        (typeof block.props?.cardId === 'string' && block.props.cardId.trim()) ||
        '引用卡片';
      const anchor = typeof block.props?.anchorLabel === 'string' ? block.props.anchorLabel.trim() : '';
      return (
        <div className="my-2 flex items-center gap-2 rounded-xl border border-dashed border-accent-300/80 bg-accent-50/35 px-3 py-2 text-caption font-medium text-accent-800">
          <Icon name={anchor ? 'layers' : 'link'} className="h-3.5 w-3.5 shrink-0 text-accent-600" />
          <span className="truncate">
            {anchor ? `局部内嵌：${label} › ${anchor}` : `内嵌卡片：${label}`}
          </span>
        </div>
      );
    }
    case 'math': {
      const latex = typeof block.props?.latex === 'string' ? block.props.latex.trim() : '';
      if (!latex) return null;
      return <MathFormula latex={latex} display />;
    }
    case 'ink': {
      const strokes = parseStrokes(block.props?.strokes);
      const rawW = block.props?.width;
      const rawH = block.props?.height;
      const w = typeof rawW === 'number' && Number.isFinite(rawW) && rawW >= 240 ? rawW : DEFAULT_INK_WIDTH;
      const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH >= 160 ? rawH : DEFAULT_INK_HEIGHT;
      const caption = typeof block.props?.caption === 'string' ? block.props.caption.trim() : '';
      return (
        <figure className="my-1.5 overflow-hidden rounded-xl border border-line bg-paper/55 dot-grid">
          {strokes.length > 0 ? (
            <InkPreview strokes={strokes} width={w} height={h} />
          ) : (
            <div className="flex items-center gap-1.5 px-3 py-3 text-caption text-ink-400">
              <Icon name="pen" className="h-3.5 w-3.5 text-accent-500" />
              <span>空白手写画布（点击卡片即可书写）</span>
            </div>
          )}
          {caption ? (
            <figcaption className="border-t border-line-soft bg-surface/90 px-2.5 py-1 text-micro text-ink-500">
              {caption}
            </figcaption>
          ) : null}
        </figure>
      );
    }
    case 'audio':
    case 'video': {
      const url = safeLinkHref(typeof block.props?.url === 'string' ? block.props.url : '');
      const name = typeof block.props?.name === 'string' ? block.props.name : '媒体';
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-paper-deep px-2 py-1 text-caption text-ink-600 hover:text-accent-700"
        >
          <Icon name="link" className="h-3 w-3 shrink-0" />
          <span className="truncate">{name}</span>
        </a>
      );
    }
    default: {
      if (
        block.type === 'paragraph' &&
        (!block.children || block.children.length === 0)
      ) {
        const plain = blockPlainText(block);
        const standaloneMath = extractStandaloneDisplayMath(plain);
        if (standaloneMath) {
          return <MathFormula latex={standaloneMath} display />;
        }
      }
      const className = cn('my-1 min-w-0 break-words', colorProps, bg, align);
      const content = <BlockContent block={block} onTagClick={onTagClick} />;
      if (block.children && block.children.length > 0) {
        return (
          <div className={className}>
            {content}
            <RichBlocks blocks={block.children} nested editable={editable} onTagClick={onTagClick} />
          </div>
        );
      }
      return <p className={className}>{content}</p>;
    }
  }
}

function isRawMathFenceParagraph(block: RichBlock): boolean {
  if (block.type !== 'paragraph') return false;
  if (block.children && block.children.length > 0) return false;
  if (typeof block.content === 'string') return true;
  if (!Array.isArray(block.content)) return false;
  return block.content.every((item) => item.type === 'text' && !item.styles?.code);
}

function headingLevelOf(block: RichBlock): number {
  return Math.min(6, Math.max(1, Number(block.props?.level) || 1));
}

function headingEndIndexInList(blocks: readonly RichBlock[], headingIndex: number): number {
  const level = headingLevelOf(blocks[headingIndex]);
  let endIndex = headingIndex;
  for (let i = headingIndex + 1; i < blocks.length; i += 1) {
    const candidate = blocks[i];
    if (candidate.type === 'heading' && headingLevelOf(candidate) <= level) break;
    endIndex = i;
  }
  return endIndex;
}

export function RichBlocks({
  blocks,
  nested = false,
  editable,
  onTagClick,
  collapsibleHeadings = false,
}: {
  blocks: readonly RichBlock[];
  nested?: boolean;
  editable?: RichTextEditable;
  onTagClick?: (tag: string) => void;
  collapsibleHeadings?: boolean;
}) {
  const [collapsedHeadings, setCollapsedHeadings] = useState<ReadonlySet<string>>(() => new Set());
  const toggleHeading = useCallback((key: string) => {
    setCollapsedHeadings((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const nodes: ReactNode[] = [];
  let index = 0;

  while (index < blocks.length) {
    const block = blocks[index];

    // 读态可折叠标题：按标题层级折叠直至下一个同级或更高级标题
    if (collapsibleHeadings && !nested && block.type === 'heading') {
      const endIndex = headingEndIndexInList(blocks, index);
      const bodyCount = endIndex - index + (block.children?.length ?? 0);
      if (bodyCount > 0) {
        const headingKey = block.id ?? `heading-${index}`;
        const collapsed = collapsedHeadings.has(headingKey);
        const level = headingLevelOf(block);
        const classes = blockClasses(block);
        const className = cn(
          headingClass(level),
          'flex items-start gap-1',
          classes.color,
          classes.background,
          classes.align,
        );
        const toggleButton = (
          <button
            type="button"
            data-card-no-open
            data-no-drag
            data-rt-heading-toggle={headingKey}
            aria-label={collapsed ? '展开章节' : '折叠章节'}
            aria-expanded={!collapsed}
            title={collapsed ? `展开章节（已折叠 ${bodyCount} 块）` : `折叠章节（${bodyCount} 块）`}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              toggleHeading(headingKey);
            }}
            className={cn(
              'press mt-[0.18em] grid h-4 w-4 shrink-0 place-items-center rounded transition-colors',
              collapsed
                ? 'bg-accent-50 text-accent-600 hover:bg-accent-100'
                : 'text-ink-400 hover:bg-black/[0.06] hover:text-ink-800',
            )}
          >
            <Icon
              name="chevronDown"
              className={cn('h-3 w-3 transition-transform duration-150', collapsed && '-rotate-90')}
            />
          </button>
        );
        const inner = (
          <>
            {toggleButton}
            <span className="min-w-0 flex-1 break-words">
              <BlockContent block={block} onTagClick={onTagClick} />
            </span>
            {collapsed ? (
              <button
                type="button"
                data-card-no-open
                data-no-drag
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleHeading(headingKey);
                }}
                className="press mt-[0.18em] inline-flex shrink-0 items-center gap-0.5 rounded-full border border-accent-200 bg-accent-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-700 hover:bg-accent-100"
              >
                <span>已折叠 {bodyCount} 块</span>
              </button>
            ) : null}
          </>
        );
        const headingNode =
          level === 1 ? (
            <h3 key={headingKey} className={className}>
              {inner}
            </h3>
          ) : level === 2 ? (
            <h4 key={headingKey} className={className}>
              {inner}
            </h4>
          ) : (
            <h5 key={headingKey} className={className}>
              {inner}
            </h5>
          );
        nodes.push(headingNode);
        if (!collapsed && block.children && block.children.length > 0) {
          nodes.push(
            <RichBlocks
              key={`${headingKey}-children`}
              blocks={block.children}
              nested
              editable={editable}
              onTagClick={onTagClick}
            />,
          );
        }
        index = collapsed ? endIndex + 1 : index + 1;
        continue;
      }
    }

    // 兼容旧文档中被回车拆成连续多个段落的 `$$` ... `$$` / `\[` ... `\]`
    if (isRawMathFenceParagraph(block)) {
      const trimmed = blockPlainText(block).trim();
      const fence =
        trimmed.startsWith('$$') && !extractStandaloneDisplayMath(trimmed)
          ? { closeRe: /^(.*?)\$\$\s*$/, firstRest: trimmed.slice(2).trim() }
          : trimmed.startsWith('\\[') && !extractStandaloneDisplayMath(trimmed)
            ? { closeRe: /^(.*?)\\\]\s*$/, firstRest: trimmed.slice(2).trim() }
            : null;
      if (fence) {
        const bodyLines: string[] = [];
        if (fence.firstRest) bodyLines.push(fence.firstRest);
        let closedAt = -1;
        for (let scan = index + 1; scan < blocks.length && scan <= index + 40; scan += 1) {
          const candidate = blocks[scan];
          if (!isRawMathFenceParagraph(candidate)) break;
          const lineText = blockPlainText(candidate);
          const closeMatch = lineText.match(fence.closeRe);
          if (closeMatch) {
            if (closeMatch[1].trim()) bodyLines.push(closeMatch[1]);
            closedAt = scan;
            break;
          }
          bodyLines.push(lineText);
        }
        if (closedAt !== -1) {
          const latex = bodyLines.join('\n').trim();
          if (latex) {
            nodes.push(<MathFormula key={block.id ?? `math-fence-${index}`} latex={latex} display />);
            index = closedAt + 1;
            continue;
          }
        }
      }
    }

    const kind = groupKind(block.type);

    if (kind) {
      const group: RichBlock[] = [];
      while (index < blocks.length && groupKind(blocks[index].type) === kind) {
        group.push(blocks[index]);
        index += 1;
      }
      const listClass = cn(
        'my-1 space-y-0.5 pl-4',
        kind === 'ul' && 'list-disc marker:text-ink-300',
        kind === 'ol' && 'list-decimal marker:text-ink-400',
        kind === 'check' && 'list-none pl-0',
        nested && 'pl-3',
      );
      nodes.push(
        kind === 'ol' ? (
          <ol key={`list-${index}`} className={listClass}>
            {group.map((item, itemIndex) => (
              <ListItem key={item.id ?? itemIndex} block={item} kind={kind} editable={editable} onTagClick={onTagClick} />
            ))}
          </ol>
        ) : (
          <ul key={`list-${index}`} className={listClass}>
            {group.map((item, itemIndex) => (
              <ListItem key={item.id ?? itemIndex} block={item} kind={kind} editable={editable} onTagClick={onTagClick} />
            ))}
          </ul>
        ),
      );
      continue;
    }

    nodes.push(
      <SingleBlock
        key={block.id ?? `block-${index}`}
        block={block}
        nested={nested}
        editable={editable}
        onTagClick={onTagClick}
      />,
    );
    index += 1;
  }

  return <>{nodes}</>;
}

export interface RichTextProps {
  doc: RichDoc;
  className?: string;
  /** 切到可编辑态时传入：表格单元格变成 controlled input，并显示「加一行」。 */
  editable?: RichTextEditable;
  /** 点击正文中的 `#标签` 时触发（不传则仅做静态浅色渲染）。 */
  onTagClick?: (tag: string) => void;
  /** 是否允许在读态点击标题左侧箭头折叠章节（默认 true；打印/分享导出传 false）。 */
  collapsibleHeadings?: boolean;
}

/** 读态根节点：`.rich-text` 负责全局排版（见 app.css），这里只负责结构。 */
export const RichText = memo(function RichText({
  doc,
  className,
  editable,
  onTagClick,
  collapsibleHeadings = true,
}: RichTextProps) {
  return (
    <div className={cn('rich-text break-words text-body-lg leading-relaxed text-ink-800', className)}>
      <RichBlocks
        blocks={doc.blocks}
        editable={editable}
        onTagClick={onTagClick}
        collapsibleHeadings={collapsibleHeadings}
      />
    </div>
  );
});