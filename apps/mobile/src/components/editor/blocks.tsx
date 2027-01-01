/**
 * 文档编辑器的两个自定义块：`callout`（高亮块）与 `status`（状态胶囊）。
 *
 * 约定（见 .tmp/refactor-spec.md §1 / §6.5，读态 RichText 依赖同一套 props）：
 * - callout：props.tone ∈ amber | jade | accent | rose，content 为内联内容；
 * - status：props.tone ∈ amber | jade | accent | rose | neutral，content 为内联内容。
 *
 * 左侧的小按钮只做一件事：循环色调。颜色全部由 editor.css 通过 data-tone 映射到
 * 设计 token，块本身不写死任何色值。
 */

import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { createReactBlockSpec } from '@blocknote/react';
import { Icon } from '@/components/Icon';
import { InkCanvas, InkPreview, type InkMode } from '@/components/ink/InkCanvas';
import {
  DEFAULT_INK_HEIGHT,
  DEFAULT_INK_WIDTH,
  HIGHLIGHTER_PALETTE,
  HIGHLIGHTER_SIZES,
  PEN_PALETTE,
  PEN_SIZES,
  parseStrokes,
  serializeStrokes,
} from '@lumir/core/lib/ink';
import type { InkStroke } from '@lumir/core/domain/types';
import { cn } from '@/components/ui';

const CALLOUT_TONES = ['amber', 'jade', 'accent', 'rose'] as const;
const CALLOUT_ICONS = ['highlight', 'info', 'tip', 'check', 'warning', 'danger', 'important'] as const;
const STATUS_TONES = ['amber', 'jade', 'accent', 'rose', 'neutral'] as const;

type CalloutTone = (typeof CALLOUT_TONES)[number];
type CalloutIcon = (typeof CALLOUT_ICONS)[number];
type StatusTone = (typeof STATUS_TONES)[number];

const CALLOUT_PRESETS: ReadonlyArray<{ icon: CalloutIcon; tone: CalloutTone; emoji: string; label: string }> = [
  { icon: 'info', tone: 'accent', emoji: 'ℹ️', label: 'Note' },
  { icon: 'tip', tone: 'jade', emoji: '💡', label: 'Tip' },
  { icon: 'check', tone: 'jade', emoji: '✅', label: 'Success' },
  { icon: 'important', tone: 'accent', emoji: '📌', label: 'Important' },
  { icon: 'warning', tone: 'amber', emoji: '⚠️', label: 'Warning' },
  { icon: 'danger', tone: 'rose', emoji: '🚨', label: 'Caution' },
];

function calloutEmojiOf(icon: string, tone: string): string {
  const hit = CALLOUT_PRESETS.find((p) => p.icon === icon);
  if (hit) return hit.emoji;
  if (tone === 'jade') return '💡';
  if (tone === 'accent') return 'ℹ️';
  if (tone === 'rose') return '🚨';
  return '✨';
}

/** 循环顺序：amber → jade → accent → rose →（neutral，仅 status）→ amber。 */
function nextTone<T extends string>(tones: readonly T[], current: string): T {
  const index = tones.indexOf(current as T);
  return tones[(index + 1) % tones.length] as T;
}

/** 工具栏 / 块内按钮都在 mousedown 上 preventDefault，避免把编辑器选区抢走。 */
function keepEditorSelection(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

export const CalloutBlock = createReactBlockSpec(
  {
    type: 'callout',
    propSchema: {
      tone: { default: 'amber', values: CALLOUT_TONES },
      icon: { default: 'highlight', values: CALLOUT_ICONS },
    },
    content: 'inline',
  },
  {
    render: ({ block, editor, contentRef }) => {
      const [pickerOpen, setPickerOpen] = useState(false);
      const iconVal = block.props.icon || 'highlight';
      return (
        <div className="crystal-callout relative" data-tone={block.props.tone}>
          <div className="relative shrink-0">
            <button
              type="button"
              className="crystal-callout-icon"
              aria-label={`高亮块预设：${iconVal}，点击切换`}
              title="点击切换高亮块类型"
              onMouseDown={keepEditorSelection}
              onClick={() => setPickerOpen((v) => !v)}
            >
              {iconVal === 'highlight' ? (
                <Icon name="highlight" className="h-3.5 w-3.5" strokeWidth={2} />
              ) : (
                <span className="text-[13px] leading-none">{calloutEmojiOf(iconVal, block.props.tone)}</span>
              )}
            </button>
            {pickerOpen ? (
              <div
                contentEditable={false}
                className="absolute left-0 top-full z-40 mt-1 flex items-center gap-1 rounded-xl border border-line bg-surface p-1.5 shadow-popover"
              >
                {CALLOUT_PRESETS.map((preset) => (
                  <button
                    key={preset.icon}
                    type="button"
                    title={preset.label}
                    aria-label={preset.label}
                    onMouseDown={keepEditorSelection}
                    onClick={() => {
                      editor.updateBlock(block.id, {
                        props: { tone: preset.tone, icon: preset.icon },
                      });
                      setPickerOpen(false);
                    }}
                    className={cn(
                      'press grid h-9 w-9 place-items-center rounded-lg text-[15px] transition active:bg-paper-deep',
                      iconVal === preset.icon && 'bg-accent-50 ring-1 ring-accent-500/40',
                    )}
                  >
                    {preset.emoji}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div
            ref={contentRef}
            className="crystal-callout-content"
            data-placeholder="输入高亮内容…"
          />
        </div>
      );
    },
  },
);

/** 文档内动态目录块：订阅文档变更自动刷新全部标题并支持一键平滑跳转。 */
function TocBlockSurface({ editor }: { editor: { document: unknown; onChange?: (cb: () => void) => (() => void) | void } }) {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (typeof editor.onChange !== 'function') return;
    const unsubscribe = editor.onChange(() => {
      setTick((prev) => prev + 1);
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [editor]);

  const bodyHeadings = useMemo(() => {
    void tick;
    const headings: Array<{ id: string; level: number; text: string }> = [];
    const walk = (blocks: readonly unknown[]) => {
      for (const raw of blocks) {
        const b = raw as {
          id?: string;
          type?: string;
          props?: { level?: number };
          content?: unknown;
          children?: unknown[];
        };
        if (b.type === 'heading' && b.id) {
          const level = Math.min(6, Math.max(1, Number(b.props?.level) || 1));
          const parts = Array.isArray(b.content)
            ? (b.content as Array<{ text?: string; props?: { latex?: string } }>)
                .map((c) => c.text ?? (c.props?.latex ? `$${c.props.latex}$` : ''))
                .join('')
            : typeof b.content === 'string'
              ? b.content
              : '';
          const text = parts.trim();
          if (text) headings.push({ id: b.id, level, text });
        }
        if (Array.isArray(b.children) && b.children.length > 0) walk(b.children);
      }
    };
    walk(editor.document as readonly unknown[]);
    // 跳过作为文档主标题的首个 H1
    return headings.slice(1);
  }, [editor, tick]);

  return (
    <div
      contentEditable={false}
      className="my-2 rounded-xl border border-line bg-paper/75 px-3.5 py-2.5 select-none"
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
        <Icon name="layers" className="h-3 w-3" />
        <span>目录 · Table of Contents</span>
      </div>
      {bodyHeadings.length === 0 ? (
        <p className="text-[12px] text-ink-400">添加 H2 / H3 标题后，目录会自动生成</p>
      ) : (
        <ul className="space-y-1">
          {bodyHeadings.map((h) => (
            <li key={h.id} style={{ paddingLeft: `${Math.max(0, h.level - 2) * 14}px` }}>
              <button
                type="button"
                onClick={() => {
                  const el = document.querySelector(`[data-id="${CSS.escape(h.id)}"]`);
                  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }}
                className="press min-h-[32px] w-full truncate rounded-lg px-1 text-left text-[13px] text-ink-700 transition active:bg-paper-deep hover:text-accent-700"
              >
                {h.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const TocBlock = createReactBlockSpec(
  {
    type: 'toc',
    propSchema: {},
    content: 'none',
  },
  {
    render: ({ editor }) => <TocBlockSurface editor={editor as never} />,
  },
);

export const StatusBlock = createReactBlockSpec(
  {
    type: 'status',
    propSchema: {
      tone: { default: 'amber', values: STATUS_TONES },
    },
    content: 'inline',
  },
  {
    render: ({ block, editor, contentRef }) => (
      <div className="crystal-status" data-tone={block.props.tone}>
        <button
          type="button"
          className="crystal-status-dot"
          aria-label={`状态色调：${block.props.tone}，点击切换`}
          title="点击切换状态色调"
          onMouseDown={keepEditorSelection}
          onClick={() => {
            editor.updateBlock(block.id, {
              props: { tone: nextTone(STATUS_TONES, block.props.tone) },
            });
          }}
        >
          <span aria-hidden="true" />
        </button>
        <div ref={contentRef} className="crystal-status-content" data-placeholder="状态" />
      </div>
    ),
  },
);

export type { CalloutTone, StatusTone };

// ---------------------------------------------------------------------------
// 手写块（v3.3）：支持压感、荧光笔、对象橡皮擦、仅手写笔防误触与备注检索
// ---------------------------------------------------------------------------

interface InkBlockSurfaceProps {
  strokesJson: string;
  width: number;
  height: number;
  caption: string;
  onUpdate: (patch: { strokes?: string; height?: number; caption?: string }) => void;
}

function InkBlockSurface({ strokesJson, width, height, caption, onUpdate }: InkBlockSurfaceProps) {
  const strokes = useMemo(() => parseStrokes(strokesJson), [strokesJson]);
  const [editing, setEditing] = useState(() => strokes.length === 0);
  const [mode, setMode] = useState<InkMode>('pen');
  const [penColor, setPenColor] = useState(PEN_PALETTE[0].color);
  const [highlighterColor, setHighlighterColor] = useState(HIGHLIGHTER_PALETTE[0].color);
  const [penSize, setPenSize] = useState<number>(PEN_SIZES[1]);
  const [highlighterSize, setHighlighterSize] = useState<number>(HIGHLIGHTER_SIZES[1]);
  const [penOnly, setPenOnly] = useState(false);

  const logicalW = Number.isFinite(width) && width >= 240 ? width : DEFAULT_INK_WIDTH;
  const logicalH = Number.isFinite(height) && height >= 160 ? height : DEFAULT_INK_HEIGHT;
  const activeColor = mode === 'highlighter' ? highlighterColor : penColor;
  const activeSize = mode === 'highlighter' ? highlighterSize : penSize;
  const palette = mode === 'highlighter' ? HIGHLIGHTER_PALETTE : PEN_PALETTE;

  const commitStrokes = (next: InkStroke[]) => {
    onUpdate({ strokes: serializeStrokes(next) });
  };

  return (
    <div
      contentEditable={false}
      data-ink-block="true"
      className={cn(
        'my-2 overflow-hidden rounded-2xl border bg-surface transition-colors',
        editing ? 'border-accent-300 shadow-card' : 'border-line shadow-hairline',
      )}
    >
      {/* 顶栏：非编辑态极简，编辑态展开笔刷工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-line-soft bg-paper/75 px-2.5 py-1.5">
        {editing ? (
          <>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'pen', icon: 'pen', label: '钢笔' },
                  { id: 'highlighter', icon: 'highlighter', label: '荧光笔' },
                  { id: 'eraser', icon: 'eraser', label: '橡皮' },
                ] as const
              ).map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  onMouseDown={keepEditorSelection}
                  onClick={() => setMode(tool.id)}
                  aria-label={tool.label}
                  title={tool.label}
                  className={cn(
                    'press grid h-7 w-7 place-items-center rounded-lg transition-colors',
                    mode === tool.id
                      ? 'bg-ink-900 text-white'
                      : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-800',
                  )}
                >
                  <Icon name={tool.icon} className="h-3.5 w-3.5" />
                </button>
              ))}
              <span className="mx-0.5 h-4 w-px bg-line" />
              {mode !== 'eraser' ? (
                <div className="flex items-center gap-1">
                  {palette.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onMouseDown={keepEditorSelection}
                      onClick={() =>
                        mode === 'highlighter'
                          ? setHighlighterColor(item.color)
                          : setPenColor(item.color)
                      }
                      aria-label={item.label}
                      title={item.label}
                      className={cn(
                        'h-4 w-4 rounded-full border transition-transform',
                        activeColor === item.color
                          ? 'scale-115 border-ink-900 ring-2 ring-accent-200'
                          : 'border-black/15',
                      )}
                      style={{ backgroundColor: item.color }}
                    />
                  ))}
                  <span className="mx-0.5 h-4 w-px bg-line" />
                  {(mode === 'highlighter' ? HIGHLIGHTER_SIZES : PEN_SIZES).map((sz, idx) => (
                    <button
                      key={sz}
                      type="button"
                      onMouseDown={keepEditorSelection}
                      onClick={() => (mode === 'highlighter' ? setHighlighterSize(sz) : setPenSize(sz))}
                      aria-label={`笔宽 ${idx + 1}`}
                      className={cn(
                        'grid h-6 w-6 place-items-center rounded-md',
                        activeSize === sz ? 'bg-accent-100 text-accent-700' : 'text-ink-400 hover:bg-black/[0.05]',
                      )}
                    >
                      <span
                        className="rounded-full bg-current"
                        style={{ width: `${4 + idx * 3}px`, height: `${4 + idx * 3}px` }}
                      />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onMouseDown={keepEditorSelection}
                onClick={() => setPenOnly((v) => !v)}
                title={penOnly ? '已开启仅手写笔防误触（手指可滚动）' : '点击开启仅手写笔防误触'}
                className={cn(
                  'press rounded-lg px-2 py-1 text-micro font-medium transition-colors',
                  penOnly ? 'bg-accent-600 text-white' : 'bg-black/[0.05] text-ink-600 hover:bg-black/[0.08]',
                )}
              >
                {penOnly ? '仅笔' : '笔+触'}
              </button>
              <button
                type="button"
                onMouseDown={keepEditorSelection}
                disabled={strokes.length === 0}
                onClick={() => commitStrokes(strokes.slice(0, -1))}
                aria-label="撤销一笔"
                title="撤销一笔"
                className="press grid h-7 w-7 place-items-center rounded-lg text-ink-500 hover:bg-black/[0.06] disabled:opacity-35"
              >
                <Icon name="undo" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={keepEditorSelection}
                onClick={() => onUpdate({ height: Math.min(720, logicalH + 120) })}
                aria-label="加高画布"
                title="加高画布"
                className="press rounded-lg px-1.5 py-1 text-micro text-ink-500 hover:bg-black/[0.06]"
              >
                +高
              </button>
              {strokes.length > 0 ? (
                <button
                  type="button"
                  onMouseDown={keepEditorSelection}
                  onClick={() => commitStrokes([])}
                  aria-label="清空手写"
                  title="清空手写"
                  className="press grid h-7 w-7 place-items-center rounded-lg text-rose-500 hover:bg-rose-50"
                >
                  <Icon name="trash" className="h-3.5 w-3.5" />
                </button>
              ) : null}
              <button
                type="button"
                onMouseDown={keepEditorSelection}
                onClick={() => setEditing(false)}
                className="press rounded-lg bg-ink-900 px-2.5 py-1 text-micro font-medium text-white"
              >
                完成
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="inline-flex items-center gap-1.5 text-micro font-medium text-ink-500">
              <Icon name="pen" className="h-3.5 w-3.5 text-accent-600" />
              {caption.trim() || `手写画布 · ${strokes.length} 笔`}
            </span>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={() => setEditing(true)}
              className="press inline-flex items-center gap-1 rounded-lg bg-accent-50 px-2.5 py-1 text-micro font-medium text-accent-700 hover:bg-accent-100"
            >
              <Icon name="pen" className="h-3 w-3" />
              继续书写
            </button>
          </>
        )}
      </div>

      {/* 画布区域：非编辑态用轻 SVG，触控笔落下自动激活编辑 */}
      <div
        className="relative w-full dot-grid bg-paper/40"
        style={{ aspectRatio: `${logicalW} / ${logicalH}` }}
        onPointerDown={(event) => {
          if (!editing && event.pointerType === 'pen') {
            setEditing(true);
          }
        }}
      >
        {editing ? (
          <InkCanvas
            logicalWidth={logicalW}
            logicalHeight={logicalH}
            strokes={strokes}
            onChange={commitStrokes}
            mode={mode}
            color={activeColor}
            size={activeSize}
            penOnly={penOnly}
            interactive
          />
        ) : strokes.length > 0 ? (
          <InkPreview strokes={strokes} width={logicalW} height={logicalH} className="h-full w-full" />
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="grid h-full w-full place-items-center text-caption text-ink-400"
          >
            点击或使用手写笔开始书写…
          </button>
        )}
      </div>

      {/* 可选备注行：方便给手写块加检索关键词 */}
      {editing ? (
        <div className="border-t border-line-soft bg-surface px-3 py-1.5">
          <input
            type="text"
            value={caption}
            onChange={(event) => onUpdate({ caption: event.target.value })}
            placeholder="添加手写标题或关键词（便于全文搜索）…"
            aria-label="手写备注"
            className="w-full bg-transparent text-caption text-ink-700 placeholder:text-ink-300 focus:outline-none"
          />
        </div>
      ) : null}
    </div>
  );
}

export const InkBlock = createReactBlockSpec(
  {
    type: 'ink',
    propSchema: {
      strokes: { default: '[]' },
      width: { default: DEFAULT_INK_WIDTH },
      height: { default: DEFAULT_INK_HEIGHT },
      caption: { default: '' },
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => (
      <InkBlockSurface
        strokesJson={block.props.strokes}
        width={block.props.width}
        height={block.props.height}
        caption={block.props.caption}
        onUpdate={(patch) => {
          editor.updateBlock(block.id, {
            props: {
              ...(patch.strokes !== undefined ? { strokes: patch.strokes } : {}),
              ...(patch.height !== undefined ? { height: patch.height } : {}),
              ...(patch.caption !== undefined ? { caption: patch.caption } : {}),
            },
          });
        }}
      />
    ),
  },
);