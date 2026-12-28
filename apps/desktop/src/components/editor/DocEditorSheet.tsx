/**
 * 全屏文档编辑器（BlockNote 0.57）。
 *
 * 设计取舍（见 .tmp/refactor-spec.md §6）：
 * - **v6 无缝白纸**：编辑器只负责"内容 + 光标"，工具栏 / 插入面板 / Aa / 更多 / 目录
 *   全部自己画，BlockNote 自带的 formattingToolbar / linkToolbar / slashMenu / filePanel 全关。
 * - **一个编辑器两种投影**：编辑时只维护 BlockNote 文档；保存时把 editor.document 交给
 *   `actions.updateCardDoc(cardId, blocks)`，由 store/domain 统一派生 text / md。
 * - **自动保存**：650ms 防抖；返回 / ⌘S / 切后台立即 flush；空文档关闭时明确告知不保存。
 * - **打开即阅读态**：已有文档打开时不自动聚焦正文（点卡片 ≠ 直接编辑），点内容才出现光标；
 *   只有「放大写」草稿（composerCardId）自动聚焦，因为用户是从捕获条继续写。
 * - **移动端手感**：底部 dock 跟随 visualViewport 上移，面板打开时主动收键盘，
 *   键盘按钮负责开合键盘；内容区按 dock 实际高度留出底部空间。
 */

import { isModuleEnabled } from '@lumir/core/domain/modules';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { en, zh } from '@blocknote/core/locales';
import { BlockNoteView, type Theme } from '@blocknote/mantine';
import {
  SuggestionMenuController,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from '@blocknote/react';
import '@blocknote/mantine/style.css';
import './editor.css';

import { useApp } from '@/app/store';
import {
  EDITOR_INSERT_MARKDOWN_EVENT,
  EDITOR_JUMP_BLOCK_EVENT,
  OPEN_NOTE_TEMPLATES_EVENT,
  type EditorInsertMarkdownDetail,
  type EditorJumpBlockDetail,
  type OpenNoteTemplatesDetail,
} from '@/app/events';
import { findMatchesInBlocks, replaceInBlocks } from '@lumir/core/domain/docFindReplace';
import { recordCardSnapshot, type CardSnapshot } from '@lumir/core/data/cardHistory';
import { generateFlashcardsFromCard } from '@lumir/core/ai/flashcardGen';
import { CardHistoryModal } from './CardHistoryModal';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { Icon, type IconName } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { Button, cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import {
  blockPlainText,
  blockTextWithMath,
  blocksFromMarkdown,
  cloneBlocksWithFreshIds,
  computeFoldedBlocks,
  demoteHeadingsInBlocks,
  docHasContent,
  docStats,
  extractPartialDoc,
  findBlockById,
  findCollapsedHeadingsHidingBlock,
  findEnclosingHeadingId,
  getHeadingSectionRange,
  hasCardRefSyntax,
  hasSectionBlocks,
  isStandaloneCardEmbedLine,
  listCardReferenceTargets,
  markdownFromBlocks,
  normalizeRichDoc,
  paragraphBlock,
  parseInlineMarkdown,
  smartBlocksFromText,
  upgradeRawMathInBlocks,
} from '@lumir/core/domain/richdoc';
import { getSavedCollapsedHeadings, saveCollapsedHeadings } from '@/app/headingFoldMemory';
import { extractStandaloneDisplayMath, hasMathSyntax } from '@lumir/core/lib/math';
import type { DocStats } from '@lumir/core/domain/richdoc';
import { selectCard, selectCardBacklinks, selectCardLocations, selectLibrary, selectTagCounts } from '@lumir/core/domain/selectors';
import { DocPageCover, DocPageMetaActions, DocPropertiesPanel } from './DocPageMetaHeader';
import { searchIndexedCards } from '@lumir/core/domain/searchIndex';
import {
  cardLabel,
  isNoteCard,
  type CustomCardTemplate,
  type DocTitleColor,
  type FontMode,
  type NoteCard,
  type ReadingWidth,
  type RichBlock,
  type RichInline,
} from '@lumir/core/domain/types';
import type { InteractivePresetId } from '@/modules/registry';
import { dayKeyOfTimestamp, formatMonthDay, timeOfTimestamp, toTimestamp, todayKey } from '@lumir/core/lib/date';
import { newId } from '@lumir/core/lib/id';
import type { Block } from '@blocknote/core';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import {
  IMAGE_FILE_ACCEPT,
  IMAGE_PREVIEW_WIDTH_MAX,
  IMAGE_PREVIEW_WIDTH_MIN,
  clampImagePreviewWidth,
  formatImageDisplaySize,
  imageDisplaySizeOf,
  imageFileToDataUrl,
  isImageFileLike,
} from '@lumir/core/lib/image';
import { createHashtagHighlightExtension } from './hashtagExtension';
import { createMathInputExtension } from './mathExtension';
import { ImageActionSheet, ImageLightbox, type ImageActionTarget } from './ImageActionSheet';
import { InlineAiBar } from './InlineAiBar';
import { InsertPanel, type InsertAction } from './InsertPanel';
import {
  HeadingSectionRail,
  SectionEditorContext,
  type SectionEditorActions,
} from './SectionSpecs';
import { schema, type EditorPartialBlock } from './schema';
import { modShiftShortcut, modShortcut } from '@lumir/core/lib/platform';

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const SAVE_DEBOUNCE_MS = 650;
/** 附件一次全量快照写库，超过 1.5MB 的 data URL 会把每次自动保存都拖慢。 */
const MAX_ATTACHMENT_BYTES = 1.5 * 1024 * 1024;
/** 图片块长按：450ms 像原生，太短会误触、太长像卡住。 */
const IMAGE_LONG_PRESS_MS = 450;
/** 手指/鼠标移动超过这个距离就当成滚动或拖拽，取消长按。 */
const IMAGE_LONG_PRESS_TOLERANCE = 10;
/** 长按触发后抑制随后那一次 click 的窗口（iOS / Android 都会补一个 click）。 */
const IMAGE_CLICK_SUPPRESS_MS = 1200;
/** 图片宽度拖拽手柄：拖动中实时预览，松手才写一次库（一条撤销记录）。 */
const IMAGE_RESIZE_MIN_PX = 120;
/** 复制多行文本时用于判断"剪贴板里是否真的有块级 HTML"。 */
const BLOCK_HTML_TAG = /<(p|div|h[1-6]|ul|ol|li|table|tr|td|th|blockquote|pre|figure|section|article|dl|dt|dd)\b/i;

/** BlockNote 主题：全部映射到设计 token，不写死色值。 */
const THEME: Theme = {
  colors: {
    editor: { text: 'var(--color-ink-800)', background: 'transparent' },
    menu: { text: 'var(--color-ink-800)', background: 'var(--color-surface)' },
    tooltip: { text: 'var(--color-surface)', background: 'var(--color-ink-900)' },
    hovered: { text: 'var(--color-ink-900)', background: 'var(--color-paper-deep)' },
    selected: { text: 'var(--color-ink-900)', background: 'var(--color-accent-50)' },
    disabled: { text: 'var(--color-ink-300)', background: 'var(--color-paper-deep)' },
    border: 'var(--color-line)',
    sideMenu: 'var(--color-ink-300)',
    shadow: 'var(--shadow-float)',
  },
  borderRadius: 8,
  fontFamily: 'var(--font-sans)',
};

/** 浮层联想菜单（/ · [[）：固定引用避免重渲染重启渐隐，始终 100% 不透明且压过代码块。 */
const SUGGESTION_FLOATING_OPTIONS = {
  useTransitionStylesProps: {
    duration: 0,
    initial: { opacity: 1 },
    open: { opacity: 1 },
    close: { opacity: 0 },
  },
  elementProps: {
    style: { zIndex: 120 },
  },
} as const;

type StyleKey = 'bold' | 'italic' | 'underline' | 'strike' | 'code';
type ActiveStyles = Record<StyleKey, boolean>;

const NO_STYLES: ActiveStyles = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
};

const STYLE_CHIPS: ReadonlyArray<{ key: StyleKey; label: string; className?: string }> = [
  { key: 'bold', label: '加粗', className: 'font-semibold' },
  { key: 'italic', label: '斜体', className: 'italic' },
  { key: 'underline', label: '下划线', className: 'underline underline-offset-2' },
  { key: 'strike', label: '删除线', className: 'line-through' },
  { key: 'code', label: '行内代码', className: 'font-mono' },
];

interface MoreItem {
  key: string;
  label: string;
  icon: IconName;
  /** 目标块类型；undefined = 纯插入（分割线 / 表格 / 复制） */
  blockType?: string;
  props?: Record<string, unknown>;
}

/** 「⋮」更多菜单：先"转为"、再"插入"，最后是复制 Markdown（spec §6.3）。 */
const MORE_ITEMS: readonly MoreItem[] = [
  { key: 'paragraph', label: '正文', icon: 'stream', blockType: 'paragraph' },
  { key: 'h1', label: 'H1', icon: 'heading', blockType: 'heading', props: { level: 1 } },
  { key: 'h2', label: 'H2', icon: 'heading', blockType: 'heading', props: { level: 2 } },
  { key: 'h3', label: 'H3', icon: 'heading', blockType: 'heading', props: { level: 3 } },
  { key: 'bullet', label: '无序列表', icon: 'list', blockType: 'bulletListItem' },
  { key: 'numbered', label: '有序列表', icon: 'list', blockType: 'numberedListItem' },
  { key: 'todo', label: '待办', icon: 'todo', blockType: 'checkListItem' },
  { key: 'quote', label: '引用', icon: 'quote', blockType: 'quote' },
  { key: 'callout', label: '高亮块', icon: 'highlight', blockType: 'callout', props: { tone: 'amber' } },
  { key: 'code', label: '代码块', icon: 'code', blockType: 'codeBlock', props: { language: 'text' } },
  { key: 'divider', label: '分割线', icon: 'divider' },
  { key: 'table', label: '表格', icon: 'table' },
];

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function blurActiveElement(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
}

function keepEditorSelection(event: MouseEvent<HTMLElement>): void {
  // 点工具栏 / 菜单时不抢编辑器焦点，否则行内样式会作用到空选区上
  event.preventDefault();
}

function isBlankParagraph(block: { type: string; content?: unknown }): boolean {
  if (block.type !== 'paragraph') return false;
  if (!Array.isArray(block.content)) return true;
  return block.content.every((item) => {
    if (typeof item === 'string') return item.trim() === '';
    if (typeof item !== 'object' || item === null) return true;
    const typed = item as { type?: unknown; text?: unknown };
    if (typed.type !== undefined && typed.type !== 'text') return false;
    return typeof typed.text !== 'string' || typed.text.trim() === '';
  });
}

/**
 * 从事件目标找图片块 id：
 * - 命中 <img>、图片块容器（含 padding）都算；
 * - 拖拽把手的 pointerdown 不弹菜单；
 * - 列表 / 表格里嵌套时取最近的 [data-id]。
 * 只读与可编辑两种 BlockNote DOM 都用同一套 data 属性，所以两种情况都覆盖。
 */
function imageBlockIdFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  if (target.closest('.bn-resize-handle')) return null;
  const content = target.closest('[data-content-type="image"]');
  if (!content) return null;
  const host = content.closest('[data-id]');
  const id = host?.getAttribute('data-id');
  return id && id.trim() ? id : null;
}

/**
 * BlockNote 只在创建节点时把 previewWidth 写进 wrapper 的 inline width；
 * 运行中 updateBlock 之后需要自己同步一次，否则「小图/大图」点了没反应。
 */
function applyPreviewWidthToDom(
  editor: { domElement?: HTMLDivElement },
  blockId: string,
  width: number,
): void {
  const root = editor.domElement;
  if (!root) return;
  const hosts = root.querySelectorAll<HTMLElement>('[data-id]');
  for (const host of hosts) {
    if (host.getAttribute('data-id') !== blockId) continue;
    const wrapper = host.querySelector<HTMLElement>('.bn-visual-media-wrapper');
    const image = host.querySelector<HTMLImageElement>('img.bn-visual-media');
    if (wrapper) {
      wrapper.style.width = `${width}px`;
      wrapper.style.maxWidth = '100%';
    }
    if (image) {
      image.width = width;
      image.style.maxWidth = '100%';
    }
    return;
  }
}

/** 找到图片块实际渲染的媒体节点（wrapper 或 img），拖拽手柄定位 / 量宽用。 */
function findImageMedia(root: HTMLElement | undefined, blockId: string): HTMLElement | null {
  if (!root) return null;
  for (const host of root.querySelectorAll<HTMLElement>('[data-id]')) {
    if (host.getAttribute('data-id') !== blockId) continue;
    return (
      host.querySelector<HTMLElement>('.bn-visual-media-wrapper') ??
      host.querySelector<HTMLElement>('img.bn-visual-media')
    );
  }
  return null;
}

/** 3 × 3 表格块（headerRows: 1）——插入面板与更多菜单共用。 */
function tableBlock(rows = 3, columns = 3): EditorPartialBlock {
  const content = {
    type: 'tableContent' as const,
    headerRows: 1,
    rows: Array.from({ length: rows }, () => ({
      cells: Array.from({ length: columns }, () => ({ type: 'tableCell' as const, content: [] })),
    })),
  };
  return { type: 'table', content } as unknown as EditorPartialBlock;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`读取「${file.name}」失败`));
    reader.readAsDataURL(file);
  });
}

/**
 * 剪贴板 HTML 是否含真正的块级标签。
 * - 有 → 交给 BlockNote 原生 HTML 粘贴（保留加粗 / 链接 / 表格 / 列表结构）；
 * - 没有（空串 / 只有 <meta> / 只有行内 span）→ 用 text/plain 自己按 Markdown 排成块。
 *   这正是 Android 剪贴板常见的「text/html 空壳把内容吞掉」场景。
 */
function clipboardHtmlHasBlocks(html: string): boolean {
  const trimmed = (html ?? '').trim();
  if (!trimmed) return false;
  const stripped = trimmed.replace(/<(script|style|template)[\s\S]*?<\/\1>/gi, '');
  return BLOCK_HTML_TAG.test(stripped);
}

/** 把任意块数组规整成与 `updateCardDoc` 落盘完全一致的规范化 JSON，避免因 `children: []` / `styles: {}` 等默认字段差异误触发 `replaceBlocks`。 */
function serializeNormalizedBlocks(blocks: readonly RichBlock[]): string {
  const normalized = normalizeRichDoc({ version: 1, blocks: [...blocks] });
  return JSON.stringify(normalized?.blocks ?? blocks);
}

/** 转义 CSS 属性选择器双引号内的值（`[attr="..."]`）。 */
function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/** 将 `parseInlineMarkdown` 产出的 RichInline 规整为 BlockNote `insertInlineContent` 可接受的结构。 */
function toBlockNoteInlineContent(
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
 * `editor.tryParseMarkdownToBlocks` 返回的是带 id 的完整 Block；
 * 插入时换成 PartialBlock（去掉 id），避免和现有文档里的块 id 冲突。
 */
function blocksToPartialBlocks(blocks: readonly unknown[]): EditorPartialBlock[] {
  return blocks.map((raw) => {
    const block = raw as {
      type: string;
      props?: unknown;
      content?: unknown;
      children?: readonly unknown[];
    };
    const children = Array.isArray(block.children) ? blocksToPartialBlocks(block.children) : [];
    return {
      type: block.type,
      props: block.props,
      content: block.content,
      ...(children.length > 0 ? { children } : {}),
    } as unknown as EditorPartialBlock;
  });
}

/** 当前编辑器是否有非空文本选区（粘贴多行块之前要先删掉选中内容）。 */
function editorSelectionIsEmpty(editor: {
  _tiptapEditor?: { state?: { selection?: { empty?: boolean } } };
}): boolean {
  try {
    return editor._tiptapEditor?.state?.selection?.empty !== false;
  } catch {
    return true;
  }
}

/**
 * BlockNote 的浮动菜单关闭后节点仍留在 DOM（只是隐藏）。
 * 判断"真的有一层菜单开着"必须看可见性，否则 Esc 永远被吞掉。
 */
function hasVisibleBlockNoteFloatingUI(): boolean {
  const selectors = [
    '.bn-suggestion-menu',
    '.bn-formatting-toolbar',
    '.bn-link-toolbar',
    '.bn-panel',
    '.bn-drag-handle-menu',
    '.bn-table-handle-menu',
    '.mantine-Menu-dropdown',
    '.mantine-Popover-dropdown',
  ];
  for (const selector of selectors) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        continue;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
  }
  return false;
}

/** 可撤销 / 可重做：`_tiptapEditor.can()` 在极少数初始化窗口会抛错，失败就保持可用。 */
function historyAvailability(editor: {
  _tiptapEditor?: { can: () => unknown };
}): { undo: boolean; redo: boolean } {
  try {
    const can = editor._tiptapEditor?.can() as
      | { undo?: () => boolean; redo?: () => boolean }
      | undefined;
    return { undo: can?.undo?.() ?? true, redo: can?.redo?.() ?? true };
  } catch {
    return { undo: true, redo: true };
  }
}

// ---------------------------------------------------------------------------
// 智能识别小面板
// ---------------------------------------------------------------------------

interface ScanPanelProps {
  value: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onInsert: () => void;
}

function ScanPanel({ value, onChange, onCancel, onInsert }: ScanPanelProps) {
  return (
    <div className="border-t border-line-soft bg-surface px-3 pt-2.5 animate-sheet-up">
      <div className="rounded-xl border border-line bg-paper-deep/60 p-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-caption font-semibold text-ink-700">
            <Icon name="scan" className="h-3.5 w-3.5 text-ink-500" />
            智能识别
          </span>
          <button
            type="button"
            aria-label="关闭智能识别"
            onClick={onCancel}
            className="press rounded-md p-0.5 text-ink-400 hover:bg-black/[0.05] hover:text-ink-700"
          >
            <Icon name="close" className="h-3.5 w-3.5" />
          </button>
        </div>
        <textarea
          autoFocus
          rows={4}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="把识别到的文字粘贴到这里：Tab / | / 逗号分隔的多行会排成表格，其余按 Markdown 排成标题、列表、引用…"
          className="w-full resize-none rounded-lg bg-transparent px-1 py-1 text-body leading-5 text-ink-800 placeholder:text-ink-400 focus:outline-none"
        />
        <p className="mt-1 text-micro leading-4 text-ink-400">不上传，只在本机把识别文本排成标题 / 列表 / 表格。</p>
        <div className="mt-2 flex items-center justify-end gap-2 pb-0.5">
          <Button size="xs" variant="soft" onMouseDown={keepEditorSelection} onClick={onCancel}>
            取消
          </Button>
          <Button
            size="xs"
            variant="solid"
            disabled={!value.trim()}
            onMouseDown={keepEditorSelection}
            onClick={onInsert}
          >
            插入文本
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

export interface DocEditorSheetProps {
  cardId: string;
  /** v8：true = Side-Peek 伴随编辑器（不再自带全屏遮罩与 z-index，由宿主定位） */
  peek?: boolean;
}

const DOC_TITLE_COLOR_META: ReadonlyArray<{
  id: DocTitleColor;
  label: string;
  swatch: string;
  className: string;
}> = [
  { id: 'default', label: '墨黑', swatch: '#282d35', className: 'text-ink-950' },
  { id: 'blue', label: '冰川蓝', swatch: '#0284c7', className: 'text-accent-600' },
  { id: 'jade', label: '玉石绿', swatch: '#059669', className: 'text-jade-700' },
  { id: 'amber', label: '暖琥珀', swatch: '#d97706', className: 'text-amber-700' },
  { id: 'rose', label: '赤陶玫瑰', swatch: '#e11d48', className: 'text-rose-600' },
  { id: 'violet', label: '暮山紫', swatch: '#7c3aed', className: 'text-violet-600 dark:text-violet-400' },
];

export function DocEditorSheet({ cardId, peek = false }: DocEditorSheetProps) {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const card = state.db.cards.find(
    (item): item is NoteCard => item.id === cardId && item.cardType === 'note',
  );
  const [stylePopoverOpen, setStylePopoverOpen] = useState(false);
  const [docMoreOpen, setDocMoreOpen] = useState(false);
  const [showFormatBar, setShowFormatBar] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('lumir_doc_format_bar_v1') === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('lumir_doc_format_bar_v1', showFormatBar ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [showFormatBar]);
  const stylePopoverRef = useRef<HTMLDivElement | null>(null);
  const docMoreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!stylePopoverOpen && !docMoreOpen) return;
    const onDocClick = (event: globalThis.MouseEvent) => {
      const target = event.target as Node;
      if (stylePopoverOpen && stylePopoverRef.current && !stylePopoverRef.current.contains(target)) {
        setStylePopoverOpen(false);
      }
      if (docMoreOpen && docMoreRef.current && !docMoreRef.current.contains(target)) {
        setDocMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [stylePopoverOpen, docMoreOpen]);

  const globalHeadingAlign = state.db.prefs.headingAlign ?? 'left';
  const headingFontSize = state.db.prefs.headingFontSize ?? 'md';
  const globalColorfulHeadings = state.db.prefs.colorfulHeadings === true;
  const titleColorId: DocTitleColor = card?.titleColor ?? 'default';
  const titleColorObj =
    DOC_TITLE_COLOR_META.find((item) => item.id === titleColorId) ?? DOC_TITLE_COLOR_META[0];
  const effectiveTitleAlign = card?.titleAlign ?? globalHeadingAlign;
  const isTitleCentered = effectiveTitleAlign === 'center';
  const isPinned = Boolean(card?.pinnedAt);

  // 初始块只取一次：之后由 BlockNote 自己管理，外部 db 更新不反向灌入编辑器。
  // 同时经 normalizeRichDoc 自动展平任何历史 section 块为原生 H2/H3 标题。
  const initialBlocks = useMemo<EditorPartialBlock[]>(() => {
    const rawBlocks = card?.payload.doc?.blocks ?? [];
    const normalized =
      rawBlocks.length > 0
        ? (normalizeRichDoc({ version: 1, blocks: rawBlocks })?.blocks ?? rawBlocks)
        : [];
    const upgraded = normalized.length > 0 ? upgradeRawMathInBlocks(normalized) : [];
    const blocks = upgraded as unknown as EditorPartialBlock[];
    if (blocks.length > 0) return blocks;
    return [{ type: 'paragraph', content: [] } as unknown as EditorPartialBlock];
    // 组件由 host 用 key={cardId} 挂载，cardId 变化会重建编辑器
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inlineTagClickRef = useRef<(tag: string) => void>(() => {});
  const convertBlockToMathRef = useRef<(initialLatex: string) => void>(() => {});
  const hashtagExtension = useMemo(
    () => createHashtagHighlightExtension((tag) => inlineTagClickRef.current(tag)),
    [],
  );
  const mathInputExtension = useMemo(
    () => createMathInputExtension((initialLatex) => convertBlockToMathRef.current(initialLatex)),
    [],
  );

  const editor = useCreateBlockNote(
    {
      schema,
      initialContent: initialBlocks,
      dictionary: lang === 'en' ? en : zh,
      uploadFile: (file) => imageFileToDataUrl(file),
      extensions: [hashtagExtension, mathInputExtension],
    },
    [cardId, lang],
  );

  const [stats, setStats] = useState<DocStats>(() =>
    docStats({ version: 1, blocks: editor.document as unknown as RichBlock[] }),
  );
  const [dirty, setDirty] = useState(false);
  /**
   * 标题行 = 文档的**第一个标题块**（H1–H6 都算；数据层不新增字段）。
   * v3：以前只认 H1，所以「## 小标题」开头的卡片打开后标题是空的、正文里又重复出现同一句；
   * 现在任何一级标题都能当标题行（保留它自己的级别，不偷偷改成 H1）。
   */
  const [title, setTitle] = useState(() => {
    const first = editor.document[0] as Block | undefined;
    if (!first || first.type !== 'heading') return '';
    return blockTextWithMath(first as unknown as RichBlock);
  });
  const [titleEditing, setTitleEditing] = useState(false);

  // 标题下方元信息：创建 / 修改时间 · 字数 · 主库下拉 · 挂载数
  const homeLibrary = card ? selectLibrary(state.db, card.libraryId) : undefined;
  const mountedLocations = useMemo(
    () => (card ? selectCardLocations(state.db, card.id) : []),
    [state.db, card],
  );
  const companionOverlayOpen = Boolean(
    state.ui.aiSheetOpen ||
      state.ui.share ||
      state.ui.libraryPopover ||
      state.ui.captureSheetOpen ||
      state.ui.searchOpen ||
      state.ui.settingsOpen ||
      state.ui.folderSheet ||
      state.ui.isVaultSheetOpen ||
      state.ui.newLibraryOpen ||
      state.ui.newViewOpen ||
      state.ui.movingCardId ||
      state.ui.movingBulk ||
      state.ui.mountingCardId ||
      state.ui.mountSheetOpen ||
      state.ui.renamingItemId ||
      state.ui.cardShelf,
  );
  /** 「11月18日 09:20」这种短格式：星期几在写作场景里没有信息量，还会把元信息行挤到换行。 */
  const shortTimeOf = useCallback((value: string | number | undefined): string => {
    const timestamp = toTimestamp(new Date(value ?? Date.now()));
    const monthDay = formatMonthDay(dayKeyOfTimestamp(timestamp)).split(' ')[0] ?? '';
    return `${monthDay} ${timeOfTimestamp(timestamp)}`;
  }, []);
  const createdLabel = useMemo(() => (card ? shortTimeOf(card.createdAt) : ''), [card, shortTimeOf]);
  const editedLabel = useMemo(() => (card ? shortTimeOf(card.updatedAt) : ''), [card, shortTimeOf]);
  /** 创建与修改相差 <60s：只显示一个「创建于 …」，避免新卡片两行同时间。 */
  const createdIsEdited = useMemo(() => {
    if (!card) return false;
    const created = new Date(toTimestamp(new Date(card.createdAt))).getTime();
    const updated = new Date(toTimestamp(new Date(card.updatedAt))).getTime();
    return Math.abs(updated - created) < 60_000;
  }, [card]);
  /** 完整时间放 title：短格式只到分钟，悬停能看全。 */
  const fullTimeLabel = useMemo(() => {
    if (!card) return '';
    const format = (value: string | number) => {
      const date = new Date(toTimestamp(new Date(value)));
      const pad = (input: number) => String(input).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    if (createdIsEdited) return `创建于 ${format(card.createdAt)}`;
    return `创建 ${format(card.createdAt)} · 修改 ${format(card.updatedAt)}`;
  }, [card, createdIsEdited]);
  const [historyState, setHistoryState] = useState({ undo: false, redo: false });
  const [blockType, setBlockType] = useState('paragraph');
  const [activeStyles, setActiveStyles] = useState<ActiveStyles>(NO_STYLES);
  const [menu, setMenu] = useState<'styles' | 'more' | 'outline' | null>(null);
  const [editorFocused, setEditorFocused] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanText, setScanText] = useState('');
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [inlineAiSelectedText, setInlineAiSelectedText] = useState('');
  const [hasTextSelection, setHasTextSelection] = useState(false);
  const inlineAiRangeRef = useRef<{ from: number; to: number } | null>(null);
  // 文档内查找与替换（Ctrl/⌘+F、Ctrl/⌘+H）
  const [docFindOpen, setDocFindOpen] = useState(false);
  const [docReplaceOpen, setDocReplaceOpen] = useState(false);
  const [docFindQuery, setDocFindQuery] = useState('');
  const [docReplaceValue, setDocReplaceValue] = useState('');
  const [docFindCaseSensitive, setDocFindCaseSensitive] = useState(false);
  const [docFindRegex, setDocFindRegex] = useState(false);
  const [docFindIdx, setDocFindIdx] = useState(0);
  const docFindInputRef = useRef<HTMLInputElement | null>(null);
  // Markdown 源码模式（Ctrl/⌘+/）
  const [sourceMode, setSourceMode] = useState(false);
  const [sourceDraft, setSourceDraft] = useState('');
  // 打字机滚动模式（Alt+Shift+T，持久化在本机）
  const [typewriterMode, setTypewriterMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('lumir_editor_typewriter_v1') === '1';
    } catch {
      return false;
    }
  });
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  // 版本历史弹窗
  const [historyOpen, setHistoryOpen] = useState(false);
  // 划词浮动格式条（粗体 / 斜体 / 代码 / 高亮 / 外链 / AI 改写）
  const [selectionBubble, setSelectionBubble] = useState<{ left: number; top: number } | null>(null);
  const [linkInputOpen, setLinkInputOpen] = useState(false);
  const [linkUrlDraft, setLinkUrlDraft] = useState('');
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [showPropsPanel, setShowPropsPanel] = useState(() =>
    Boolean(
      (card?.properties && Object.keys(card.properties).length > 0) ||
      (card?.aliases && card.aliases.length > 0),
    ),
  );
  // 专注写作模式（全屏编辑时隐藏冗余元信息与侧栏干扰）
  const [focusMode, setFocusMode] = useState(false);
  const backlinkCount = useMemo(() => selectCardBacklinks(state.db, cardId).totalCount, [state.db, cardId]);
  const [busy, setBusy] = useState(false);
  const [imageAction, setImageAction] = useState<ImageActionTarget | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [dockHeight, setDockHeight] = useState(48);
  /** 选中的图片：右下角显示拖拽手柄（改 previewWidth）。 */
  const [imageHandle, setImageHandle] = useState<{ left: number; top: number } | null>(null);
  const [imageResizing, setImageResizing] = useState(false);
  /** 手柄当前对应的显示宽度（a11y 的 aria-valuenow + 拖动提示）。 */
  const [handleWidth, setHandleWidth] = useState(720);
  const [resizeLabel, setResizeLabel] = useState<string | null>(null);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const mountedRef = useRef(true);
  const activeCardIdRef = useRef(cardId);
  activeCardIdRef.current = cardId;
  const highlightTimersRef = useRef<number[]>([]);
  /** 图片插入串行队列：来多少进多少，不再"上一批还在处理就拒绝"。 */
  const imageQueueRef = useRef<Promise<void>>(Promise.resolve());
  const imagePendingRef = useRef(0);
  /** 当前显示拖拽手柄的图片块 id（不触发 React 重渲染，滚动手动 sync 位置）。 */
  const activeImageIdRef = useRef<string | null>(null);
  const imageResizeDragRef = useRef<{
    blockId: string;
    pointerId: number;
    startX: number;
    startWidth: number;
    naturalWidth: number;
    naturalHeight: number;
    lastWidth: number;
  } | null>(null);
  /** 正在等待 450ms 的图片长按（松手 / 移动 / 滚动都要清）。 */
  const imagePressRef = useRef<{
    timer: number;
    blockId: string;
    x: number;
    y: number;
    pointerId: number;
  } | null>(null);
  /** 长按触发后的 click 抑制截止时间（performance.now 时间轴）。 */
  const suppressImageClickUntilRef = useRef(0);
  /** 上一次成功落盘 / 打开时的规范化文档 JSON：内容没变就不写库（撤销回原样也算没改） */
  const lastSavedBlocksRef = useRef<string | null>(null);
  /** 上一次已同步到编辑器的 `card.payload.doc` 引用，避免非正文元信息变动或自身自动保存误触发 `replaceBlocks` */
  const lastSyncedCardDocRef = useRef<NoteCard['payload']['doc'] | undefined>(card?.payload.doc);
  /** 外部文档回流同步期间屏蔽 `handleChange` 二次标脏 */
  const isApplyingExternalSyncRef = useRef(false);
  /** 顶部标题输入框回写隐藏 H1 块期间屏蔽自动展开折叠章节 */
  const isUpdatingTitleRef = useRef(false);
  /** 同步记录最新标题，防止正文区全选删除误清空隐藏 H1 标题块 */
  const latestTitleRef = useRef(title);
  latestTitleRef.current = title;

  const getBlocks = useCallback(
    (): RichBlock[] => editor.document as unknown as RichBlock[],
    [editor],
  );

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // 自动撑高多行标题文本框（长论文标题自然换行，绝不水平截断）
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const resize = () => {
      el.style.height = 'auto';
      el.style.height = `${Math.max(el.scrollHeight, peek ? 28 : 36)}px`;
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [title, peek, headingFontSize]);

  /** 取文档第一个块（如果它是标题块，就当标题行；H1–H6 都认）。 */
  const getTitleBlock = useCallback((): Block | undefined => {
    const first = editor.document[0] as Block | undefined;
    if (!first || first.type !== 'heading') return undefined;
    return first;
  }, [editor]);

  // -------------------------------------------------------------------------
  // 保存
  // -------------------------------------------------------------------------

  const commitSave = useCallback((): 'saved' | 'empty' | 'unchanged' => {
    const blocks = getBlocks();
    if (!docHasContent({ version: 1, blocks })) {
      dirtyRef.current = false;
      setDirty(false);
      return 'empty';
    }
    // 没改过就不写库：避免"打开又关掉"把 updatedAt 顶掉、把 AI 卡误标成人工改过
    if (!dirtyRef.current) return 'unchanged';
    const serialized = serializeNormalizedBlocks(blocks);
    if (lastSavedBlocksRef.current === serialized) {
      dirtyRef.current = false;
      setDirty(false);
      return 'unchanged';
    }
    actions.updateCardDoc(cardId, blocks);
    lastSavedBlocksRef.current = serialized;
    dirtyRef.current = false;
    setDirty(false);
    // 自动留存本地版本快照（内部自带 2 分钟 / 40 字变化节流与去重）
    recordCardSnapshot(cardId, latestTitleRef.current, markdownFromBlocks(blocks), 'auto');
    return 'saved';
  }, [actions, cardId, getBlocks]);

  const saveRef = useRef(commitSave);
  saveRef.current = commitSave;
  inlineTagClickRef.current = (tag: string) => {
    saveRef.current();
    actions.setTagFilter(tag);
    if (!peek) actions.closeEditor();
  };
  convertBlockToMathRef.current = (initialLatex: string) => {
    try {
      const pos = editor.getTextCursorPosition();
      if (!pos?.block) return;
      editor.updateBlock(pos.block, {
        type: 'math',
        props: { latex: initialLatex },
      } as unknown as EditorPartialBlock);
      dirtyRef.current = true;
      setDirty(true);
    } catch {
      /* ignore */
    }
  };

  const scheduleSave = useCallback(() => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      saveRef.current();
    }, SAVE_DEBOUNCE_MS);
  }, [clearTimer]);

  /** 标题输入 → 写回文档里的 H1 块（没有就插一个），走 BlockNote 的 onChange 自动保存。 */
  const handleTitleChange = useCallback(
    (value: string) => {
      setTitle(value);
      const first = editor.document[0] as Block | undefined;
      const titleBlock = getTitleBlock();
      isUpdatingTitleRef.current = true;
      try {
        const headingContent = hasMathSyntax(value)
          ? (parseInlineMarkdown(value) as unknown as Block['content'])
          : value;
        if (titleBlock) {
          editor.updateBlock(titleBlock, { content: headingContent });
        } else if (value.trim() && first) {
          editor.insertBlocks(
            [{ type: 'heading', props: { level: 1 }, content: headingContent as never }],
            first,
            'before',
          );
        }
      } finally {
        isUpdatingTitleRef.current = false;
      }
      dirtyRef.current = true;
      setDirty(true);
      scheduleSave();
    },
    [editor, getTitleBlock, scheduleSave],
  );

  /** 标题行回车：把光标送进正文（没有正文就先建一个空段落）。 */
  const focusBodyFromTitle = useCallback(() => {
    const blocks = editor.document as Block[];
    const titleBlock = getTitleBlock();
    const bodyIndex = titleBlock ? 1 : 0;
    const next = blocks[bodyIndex];
    if (next) {
      editor.setTextCursorPosition(next, 'start');
    } else if (titleBlock) {
      const inserted = editor.insertBlocks([{ type: 'paragraph' }], titleBlock, 'after');
      if (inserted[0]) editor.setTextCursorPosition(inserted[0], 'start');
    }
    editor.focus();
  }, [editor, getTitleBlock]);

  // -------------------------------------------------------------------------
  // 工具栏 / 历史 / 统计同步
  // -------------------------------------------------------------------------

  const syncStats = useCallback(() => {
    setStats(docStats({ version: 1, blocks: getBlocks() }));
  }, [getBlocks]);

  const syncToolbar = useCallback(() => {
    try {
      const block = editor.getTextCursorPosition().block;
      setBlockType((prev) => (prev === block.type ? prev : block.type));

      const styles = editor.getActiveStyles() as Record<string, unknown>;
      const next: ActiveStyles = {
        bold: styles.bold === true,
        italic: styles.italic === true,
        underline: styles.underline === true,
        strike: styles.strike === true,
        code: styles.code === true,
      };
      setActiveStyles((prev) =>
        prev.bold === next.bold &&
        prev.italic === next.italic &&
        prev.underline === next.underline &&
        prev.strike === next.strike &&
        prev.code === next.code
          ? prev
          : next,
      );
    } catch {
      // 编辑器尚未挂载 / 选区在表格里时 getTextCursorPosition 可能抛错——忽略即可
    }
  }, [editor]);

  const syncHistory = useCallback(() => {
    const next = historyAvailability(editor);
    setHistoryState((prev) =>
      prev.undo === next.undo && prev.redo === next.redo ? prev : next,
    );
  }, [editor]);

  const revealBlockIfFoldedRef = useRef<(blockId: string, includeSelf?: boolean) => boolean>(() => false);
  const toggleEnclosingHeadingFoldRef = useRef<() => boolean>(() => false);

  const handleChange = useCallback(() => {
    setStats(docStats({ version: 1, blocks: getBlocks() }));
    if (isApplyingExternalSyncRef.current) {
      syncToolbar();
      syncHistory();
      return;
    }
    // 标题行 = 首个 H1；若正文全选删除误删/误清了隐藏 H1，自动恢复标题块，避免卡片变成「无标题」
    const titleBlock = getTitleBlock();
    const preservedTitle = latestTitleRef.current.trim();
    if (!isUpdatingTitleRef.current && preservedTitle) {
      if (!titleBlock) {
        const first = editor.document[0] as Block | undefined;
        if (first) {
          isUpdatingTitleRef.current = true;
          try {
            editor.insertBlocks(
              [{ type: 'heading', props: { level: 1 }, content: latestTitleRef.current }],
              first,
              'before',
            );
            editor.setTextCursorPosition(first.id, 'start');
          } catch {
            /* ignore */
          } finally {
            isUpdatingTitleRef.current = false;
          }
          setStats(docStats({ version: 1, blocks: getBlocks() }));
          dirtyRef.current = true;
          setDirty(true);
          scheduleSave();
          syncToolbar();
          syncHistory();
          return;
        }
      } else {
        const currentH1Text = blockPlainText(titleBlock as unknown as RichBlock);
        const focusInProseMirror = Boolean(
          document.activeElement instanceof Element &&
            document.activeElement.closest('.ProseMirror'),
        );
        if (!currentH1Text.trim() && focusInProseMirror) {
          isUpdatingTitleRef.current = true;
          try {
            editor.updateBlock(titleBlock, { content: latestTitleRef.current });
            const bodyFirst = editor.document[1] as Block | undefined;
            if (bodyFirst) editor.setTextCursorPosition(bodyFirst.id, 'start');
          } catch {
            /* ignore */
          } finally {
            isUpdatingTitleRef.current = false;
          }
          setStats(docStats({ version: 1, blocks: getBlocks() }));
          dirtyRef.current = true;
          setDirty(true);
          scheduleSave();
          syncToolbar();
          syncHistory();
          return;
        }
      }
    }
    const nextTitle = titleBlock ? blockTextWithMath(titleBlock as unknown as RichBlock) : '';
    setTitle((previous) => (previous === nextTitle ? previous : nextTitle));
    // 若回车 / 粘贴 / 撤销让光标落入被折叠的章节内部，自动展开所在章节，避免盲打
    if (!isUpdatingTitleRef.current) {
      try {
        const cursorBlock = editor.getTextCursorPosition().block;
        if (cursorBlock?.id) revealBlockIfFoldedRef.current(cursorBlock.id, false);
      } catch {
        /* ignore */
      }
    }
    dirtyRef.current = true;
    setDirty(true);
    scheduleSave();
    syncToolbar();
    syncHistory();
  }, [editor, getBlocks, getTitleBlock, scheduleSave, syncHistory, syncToolbar]);

  const handleSelectionChange = useCallback(() => {
    syncToolbar();
    syncHistory();
    centerActiveBlockForTypewriter();
    try {
      const cursorBlock = editor.getTextCursorPosition().block;
      if (cursorBlock?.id) revealBlockIfFoldedRef.current(cursorBlock.id, false);
    } catch {
      /* ignore */
    }
    try {
      const sel = editor._tiptapEditor?.state?.selection;
      const isNodeSelection = Boolean(sel && 'node' in sel && (sel as { node?: unknown }).node);
      const selectedText =
        !isNodeSelection && sel && !sel.empty ? (editor.getSelectedText?.() ?? '').trim() : '';
      const nonEmpty = Boolean(
        sel && !sel.empty && !isNodeSelection && sel.to > sel.from && selectedText.length > 0,
      );
      setHasTextSelection((prev) => (prev === nonEmpty ? prev : nonEmpty));
      if (nonEmpty) {
        const domSel = window.getSelection();
        const range = domSel && domSel.rangeCount > 0 ? domSel.getRangeAt(0) : null;
        const rect = range?.getBoundingClientRect();
        if (rect && (rect.width > 1 || rect.height > 1)) {
          const left = Math.min(window.innerWidth - 210, Math.max(210, rect.left + rect.width / 2));
          const top = Math.max(54, rect.top - 10);
          setSelectionBubble({ left, top });
        } else {
          setSelectionBubble(null);
        }
      } else {
        setSelectionBubble(null);
        setLinkInputOpen(false);
      }
    } catch {
      setHasTextSelection(false);
      setSelectionBubble(null);
    }
  }, [editor, syncHistory, syncToolbar]);

  // 文档内查找与替换（Ctrl/⌘+F、Ctrl/⌘+H）
  const docFindResult = useMemo(() => {
    if (!docFindOpen || !docFindQuery) return { matches: [], error: undefined };
    return findMatchesInBlocks(getBlocks(), docFindQuery, {
      caseSensitive: docFindCaseSensitive,
      useRegex: docFindRegex,
    });
  }, [docFindOpen, docFindQuery, docFindCaseSensitive, docFindRegex, getBlocks, stats]);
  const docFindMatches = docFindResult.matches;

  const jumpToDocFindMatch = useCallback(
    (nextIndex: number) => {
      if (docFindMatches.length === 0) return;
      const wrapped = ((nextIndex % docFindMatches.length) + docFindMatches.length) % docFindMatches.length;
      setDocFindIdx(wrapped);
      const blockId = docFindMatches[wrapped].blockId;
      const unfolded = revealBlockIfFoldedRef.current(blockId, false);
      const scrollToTarget = () => {
        const root = editor.domElement;
        if (!root) return;
        const target = root.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"]`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          target.classList.add('ring-2', 'ring-accent-500/70', 'rounded-md');
          window.setTimeout(() => target.classList.remove('ring-2', 'ring-accent-500/70', 'rounded-md'), 1400);
        }
      };
      if (unfolded) window.setTimeout(scrollToTarget, 60);
      else scrollToTarget();
    },
    [docFindMatches, editor],
  );

  const handleDocReplace = useCallback(
    (replaceAll: boolean) => {
      if (!docFindQuery || docFindMatches.length === 0) return;
      const safeIdx = Math.min(docFindIdx, docFindMatches.length - 1);
      const targetMatch = replaceAll
        ? undefined
        : {
            blockId: docFindMatches[safeIdx].blockId,
            occurrenceIndex: docFindMatches[safeIdx].occurrenceIndex,
          };
      const res = replaceInBlocks(getBlocks(), docFindQuery, docReplaceValue, {
        caseSensitive: docFindCaseSensitive,
        useRegex: docFindRegex,
        targetMatch,
      });
      if (res.error) {
        actions.reportError(res.error);
        return;
      }
      if (res.replacedCount === 0) return;
      try {
        editor.replaceBlocks(editor.document, res.blocks as unknown as EditorPartialBlock[]);
        dirtyRef.current = true;
        setDirty(true);
        syncStats();
        scheduleSave();
        actions.issueToast(
          replaceAll ? `已替换全部 ${res.replacedCount} 处匹配` : '已替换 1 处匹配',
          true,
        );
      } catch (err) {
        actions.reportError(`替换失败：${errorMessage(err)}`);
      }
    },
    [
      actions,
      docFindCaseSensitive,
      docFindIdx,
      docFindMatches,
      docFindQuery,
      docFindRegex,
      docReplaceValue,
      editor,
      getBlocks,
      scheduleSave,
      syncStats,
    ],
  );

  const applySelectionLink = useCallback(() => {
    const raw = linkUrlDraft.trim();
    setLinkInputOpen(false);
    setLinkUrlDraft('');
    if (!raw) return;
    const normalized = /^https?:\/\//i.test(raw) || raw.startsWith('mailto:') ? raw : `https://${raw}`;
    try {
      editor.createLink(normalized);
      editor.focus();
      scheduleSave();
    } catch {
      /* ignore */
    }
  }, [editor, linkUrlDraft, scheduleSave]);

  // -------------------------------------------------------------------------
  // 插入与文档内联 AI（Notion AI 风格）
  // -------------------------------------------------------------------------

  const closeOverlays = useCallback(() => {
    setMenu(null);
    setInsertOpen(false);
    setScanOpen(false);
    setInlineAiOpen(false);
  }, []);

  const finishInsert = useCallback(() => {
    setInsertOpen(false);
    setScanOpen(false);
    setInlineAiOpen(false);
    setMenu(null);
    window.requestAnimationFrame(() => editor.focus());
  }, [editor]);

  const parseMarkdownToEditorBlocks = useCallback(
    (markdown: string): EditorPartialBlock[] => {
      const trimmed = markdown.trim();
      if (!trimmed) return [];
      // 含 LaTeX 公式或 Lumir 双链/内嵌引用时走项目自有解析器，避免 BlockNote 内置 Markdown 解析丢反斜杠或吞掉自定义节点
      if (hasMathSyntax(trimmed) || hasCardRefSyntax(trimmed)) {
        const customBlocks = blocksFromMarkdown(trimmed, { mergeParagraphs: true });
        if (customBlocks.length > 0) return customBlocks as unknown as EditorPartialBlock[];
      }
      try {
        const parsed = blocksToPartialBlocks(editor.tryParseMarkdownToBlocks(trimmed));
        if (parsed.length > 0) return parsed;
      } catch {
        // 解析失败时走智能文本分块兜底
      }
      return smartBlocksFromText(trimmed) as unknown as EditorPartialBlock[];
    },
    [editor],
  );

  const appendBlocksToDocEnd = useCallback(
    (blocks: EditorPartialBlock[], alreadySaved = false): boolean => {
      if (blocks.length === 0) return false;
      try {
        const currentDocs = editor.document as Block[];
        const lastBlock = currentDocs[currentDocs.length - 1];
        const placed: Array<{ id: string }> =
          lastBlock && isBlankParagraph(lastBlock)
            ? editor.replaceBlocks([lastBlock], blocks).insertedBlocks
            : lastBlock
              ? editor.insertBlocks(blocks, lastBlock, 'after')
              : [];
        const tail = placed[placed.length - 1];
        if (tail) editor.setTextCursorPosition(tail.id, 'end');
      } catch (error) {
        actions.reportError(errorMessage(error));
        return false;
      }
      syncStats();
      syncHistory();
      if (alreadySaved) {
        // 仅同步外部已落盘的提案内容，不重复触发写库与撤销栈
        lastSavedBlocksRef.current = serializeNormalizedBlocks(getBlocks());
        dirtyRef.current = false;
        setDirty(false);
      } else {
        dirtyRef.current = true;
        setDirty(true);
        scheduleSave();
      }
      return true;
    },
    [actions, editor, getBlocks, scheduleSave, syncHistory, syncStats],
  );

  const openInlineAi = useCallback(() => {
    if (inlineAiOpen) {
      setInlineAiOpen(false);
      window.requestAnimationFrame(() => editor.focus());
      return;
    }
    let selected = '';
    let range: { from: number; to: number } | null = null;
    try {
      const state = editor._tiptapEditor?.state;
      const sel = state?.selection;
      if (sel && !sel.empty && sel.to > sel.from) {
        selected = state.doc.textBetween(sel.from, sel.to, '\n').trim();
        range = { from: sel.from, to: sel.to };
      }
    } catch {
      selected = '';
      range = null;
    }
    if (!selected) {
      try {
        selected = (editor.getSelectedText?.() ?? '').trim();
      } catch {
        selected = '';
      }
    }
    inlineAiRangeRef.current = range;
    setInlineAiSelectedText(selected);
    setMenu(null);
    setInsertOpen(false);
    setScanOpen(false);
    setInlineAiOpen(true);
  }, [editor, inlineAiOpen]);

  const insertBlocks = useCallback(
    (blocks: EditorPartialBlock[]): boolean => {
      if (blocks.length === 0) return false;
      try {
        const current = editor.getTextCursorPosition().block;
        // 当前块是空段落 → 直接替换；否则插到当前块后面（spec §6.4）
        const placed: Array<{ id: string }> = isBlankParagraph(current)
          ? editor.replaceBlocks([current], blocks).insertedBlocks
          : editor.insertBlocks(blocks, current, 'after');
        const last = placed[placed.length - 1];
        if (last) editor.setTextCursorPosition(last.id, 'end');
      } catch (error) {
        actions.reportError(errorMessage(error));
        return false;
      }
      syncStats();
      syncHistory();
      return true;
    },
    [actions, editor, syncHistory, syncStats],
  );

  const handleInlineAiReplace = useCallback(
    (markdown: string) => {
      const blocks = parseMarkdownToEditorBlocks(markdown);
      if (blocks.length === 0) return;
      // AI 改写前强制保存一份版本快照，随时可在版本历史 Diff 找回原稿
      recordCardSnapshot(cardId, latestTitleRef.current, markdownFromBlocks(getBlocks()), 'before_ai');
      const range = inlineAiRangeRef.current;
      if (range && range.to > range.from) {
        try {
          editor._tiptapEditor.commands.setTextSelection(range);
          editor._tiptapEditor.commands.deleteSelection();
        } catch {
          // 跨块/表格选区删除失败则退化为在光标后插入
        }
      }
      const ok = insertBlocks(blocks);
      if (ok) {
        dirtyRef.current = true;
        setDirty(true);
        scheduleSave();
        actions.issueToast('已替换选中内容，可用撤销还原');
      }
      finishInsert();
    },
    [actions, cardId, editor, finishInsert, getBlocks, insertBlocks, parseMarkdownToEditorBlocks, scheduleSave],
  );

  // Markdown 源码模式切换（Ctrl/⌘+/）
  const flushSourceDraftToEditor = useCallback(
    (draft: string) => {
      const parsed = parseMarkdownToEditorBlocks(draft);
      if (parsed.length > 0) {
        editor.replaceBlocks(editor.document, parsed as unknown as EditorPartialBlock[]);
      } else {
        editor.replaceBlocks(editor.document, [paragraphBlock('') as unknown as EditorPartialBlock]);
      }
      const titleBlock = getTitleBlock();
      setTitle(titleBlock ? blockTextWithMath(titleBlock as unknown as RichBlock) : '');
      syncStats();
      dirtyRef.current = true;
      setDirty(true);
      saveRef.current();
    },
    [editor, getTitleBlock, parseMarkdownToEditorBlocks, syncStats],
  );

  const toggleSourceMode = useCallback(() => {
    if (!sourceMode) {
      setSourceDraft(markdownFromBlocks(getBlocks()));
      setSourceMode(true);
    } else {
      flushSourceDraftToEditor(sourceDraft);
      setSourceMode(false);
      window.requestAnimationFrame(() => editor.focus());
    }
  }, [editor, flushSourceDraftToEditor, getBlocks, sourceDraft, sourceMode]);

  const toggleTypewriterMode = useCallback(() => {
    setTypewriterMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('lumir_editor_typewriter_v1', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const restoreCardFromSnapshot = useCallback(
    (snapshot: CardSnapshot) => {
      // 恢复前留一份当前备份
      recordCardSnapshot(
        cardId,
        latestTitleRef.current,
        sourceMode ? sourceDraft : markdownFromBlocks(getBlocks()),
        'before_restore',
      );
      if (sourceMode) {
        setSourceDraft(snapshot.markdown);
      }
      const parsed = parseMarkdownToEditorBlocks(snapshot.markdown);
      if (parsed.length > 0) {
        editor.replaceBlocks(editor.document, parsed as unknown as EditorPartialBlock[]);
      }
      const titleBlock = getTitleBlock();
      setTitle(titleBlock ? blockTextWithMath(titleBlock as unknown as RichBlock) : snapshot.title);
      dirtyRef.current = true;
      setDirty(true);
      syncStats();
      saveRef.current();
      actions.issueToast('已恢复到所选版本', true);
    },
    [actions, cardId, editor, getBlocks, getTitleBlock, parseMarkdownToEditorBlocks, sourceDraft, sourceMode, syncStats],
  );

  // 打字机模式：每次选区或输入变更时，平滑将当前块居中在视口约 42% 高度处
  const centerActiveBlockForTypewriter = useCallback(() => {
    if (!typewriterMode || sourceMode) return;
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    try {
      const block = editor.getTextCursorPosition().block;
      const root = editor.domElement;
      if (!block?.id || !root) return;
      const el = root.querySelector<HTMLElement>(`[data-id="${CSS.escape(block.id)}"]`);
      if (!el) return;
      const elRect = el.getBoundingClientRect();
      const scRect = scroller.getBoundingClientRect();
      const targetOffset = scRect.top + scRect.height * 0.42;
      const delta = elRect.top + elRect.height / 2 - targetOffset;
      if (Math.abs(delta) > 28) {
        scroller.scrollBy({ top: delta, behavior: 'smooth' });
      }
    } catch {
      /* ignore */
    }
  }, [editor, sourceMode, typewriterMode]);

  const handleInlineAiInsertCursor = useCallback(
    (markdown: string) => {
      const blocks = parseMarkdownToEditorBlocks(markdown);
      if (blocks.length === 0) return;
      const ok = insertBlocks(blocks);
      if (ok) {
        dirtyRef.current = true;
        setDirty(true);
        scheduleSave();
        actions.issueToast('已插入正文，可用撤销还原');
      }
      finishInsert();
    },
    [actions, finishInsert, insertBlocks, parseMarkdownToEditorBlocks, scheduleSave],
  );

  const handleInlineAiAppendEnd = useCallback(
    (markdown: string) => {
      const blocks = parseMarkdownToEditorBlocks(markdown);
      if (blocks.length === 0) return;
      const ok = appendBlocksToDocEnd(blocks, false);
      if (ok) {
        actions.issueToast('已追加到文末，可用撤销还原');
      }
      finishInsert();
    },
    [actions, appendBlocksToDocEnd, finishInsert, parseMarkdownToEditorBlocks],
  );

  // 监听来自「晶体对话」的一键插入 / 提案实时同步事件
  useEffect(() => {
    const onInsertMarkdown = (event: Event) => {
      const detail = (event as CustomEvent<EditorInsertMarkdownDetail>).detail;
      if (!detail || detail.cardId !== cardId || !detail.markdown.trim()) return;
      const blocks = parseMarkdownToEditorBlocks(detail.markdown);
      if (blocks.length === 0) return;
      if (detail.position === 'end') {
        appendBlocksToDocEnd(blocks, Boolean(detail.alreadySaved));
      } else {
        const ok = insertBlocks(blocks);
        if (ok && !detail.alreadySaved) {
          dirtyRef.current = true;
          setDirty(true);
          scheduleSave();
        }
      }
    };
    window.addEventListener(EDITOR_INSERT_MARKDOWN_EVENT, onInsertMarkdown);
    return () => window.removeEventListener(EDITOR_INSERT_MARKDOWN_EVENT, onInsertMarkdown);
  }, [appendBlocksToDocEnd, cardId, insertBlocks, parseMarkdownToEditorBlocks, scheduleSave]);

  // -------------------------------------------------------------------------
  // 标题即区块（Heading-as-Section）：左侧常驻折叠箭头 + 折叠态记忆 + 悬停动作条 + 拆卡 / 内联
  // -------------------------------------------------------------------------
  const editorPaperRef = useRef<HTMLDivElement | null>(null);
  const foldStyleRef = useRef<HTMLStyleElement | null>(null);
  const foldSheetRef = useRef<CSSStyleSheet | null>(null);
  const paperScopeId = useId();
  const [collapsedHeadingIds, setCollapsedHeadingIds] = useState<ReadonlySet<string>>(() =>
    getSavedCollapsedHeadings(cardId),
  );
  const collapsedHeadingIdsRef = useRef(collapsedHeadingIds);
  collapsedHeadingIdsRef.current = collapsedHeadingIds;
  const [hoveredHeading, setHoveredHeading] = useState<{ blockId: string; top: number } | null>(null);
  const hoverHideTimerRef = useRef<number | null>(null);

  // 持久化当前卡片的标题折叠状态（视图状态，不触发脏标记与写库）
  useEffect(() => {
    saveCollapsedHeadings(cardId, collapsedHeadingIds);
  }, [cardId, collapsedHeadingIds]);

  /** 折叠章节前若光标正停留在即将隐藏的正文块内，先将光标移到所属折叠标题上，避免后续选区/编辑事件立刻触发自动展开。 */
  const moveCursorOutOfCollapsedBlocks = useCallback(
    (nextCollapsed: ReadonlySet<string>, preferredHeadingId?: string) => {
      if (nextCollapsed.size === 0) return;
      try {
        const cursorBlock = editor.getTextCursorPosition().block;
        if (!cursorBlock?.id) return;
        const hiding = findCollapsedHeadingsHidingBlock(
          getBlocks(),
          nextCollapsed,
          cursorBlock.id,
          { skipFirstHeading: true, includeSelf: false },
        );
        if (hiding.length === 0) return;
        const targetHeadingId =
          (preferredHeadingId && nextCollapsed.has(preferredHeadingId) ? preferredHeadingId : null) ??
          hiding[hiding.length - 1];
        if (targetHeadingId) {
          editor.setTextCursorPosition(targetHeadingId, 'end');
        }
      } catch {
        /* ignore */
      }
    },
    [editor, getBlocks],
  );

  const toggleHeadingCollapsed = useCallback(
    (headingBlockId: string) => {
      const next = new Set(collapsedHeadingIdsRef.current);
      const willCollapse = !next.has(headingBlockId);
      if (willCollapse) {
        next.add(headingBlockId);
        moveCursorOutOfCollapsedBlocks(next, headingBlockId);
      } else {
        next.delete(headingBlockId);
      }
      collapsedHeadingIdsRef.current = next;
      setCollapsedHeadingIds(next);
    },
    [moveCursorOutOfCollapsedBlocks],
  );

  /** 计算文档可折叠标题、被折叠隐藏的块 id 与折叠计数（纯派生，绝不直接改 ProseMirror DOM 属性）。 */
  const {
    targets: headingTargets,
    hiddenBlockIds,
    collapsedCounts: collapsedHeadingCounts,
  } = useMemo(
    () => computeFoldedBlocks(getBlocks(), collapsedHeadingIds, { skipFirstHeading: true }),
    [collapsedHeadingIds, getBlocks, stats],
  );

  const foldedBlockIds = useMemo(() => Array.from(hiddenBlockIds), [hiddenBlockIds]);

  const collapseAllHeadings = useCallback(() => {
    if (headingTargets.length === 0) return;
    const next = new Set(headingTargets.map((item) => item.id));
    moveCursorOutOfCollapsedBlocks(next);
    collapsedHeadingIdsRef.current = next;
    setCollapsedHeadingIds(next);
  }, [headingTargets, moveCursorOutOfCollapsedBlocks]);

  const expandAllHeadings = useCallback(() => {
    const next = new Set<string>();
    collapsedHeadingIdsRef.current = next;
    setCollapsedHeadingIds(next);
  }, []);

  const toggleHeadingOrAll = useCallback(
    (headingBlockId: string, altKey: boolean) => {
      if (altKey) {
        if (collapsedHeadingIdsRef.current.has(headingBlockId)) {
          expandAllHeadings();
        } else {
          collapseAllHeadings();
        }
        return;
      }
      toggleHeadingCollapsed(headingBlockId);
    },
    [collapseAllHeadings, expandAllHeadings, toggleHeadingCollapsed],
  );

  const revealBlockIfFolded = useCallback(
    (targetBlockId: string, includeSelf = false): boolean => {
      const toUnfold = findCollapsedHeadingsHidingBlock(
        getBlocks(),
        collapsedHeadingIdsRef.current,
        targetBlockId,
        { skipFirstHeading: true, includeSelf },
      );
      if (toUnfold.length === 0) return false;
      setCollapsedHeadingIds((prev) => {
        const next = new Set(prev);
        for (const hid of toUnfold) next.delete(hid);
        collapsedHeadingIdsRef.current = next;
        return next;
      });
      return true;
    },
    [getBlocks],
  );
  revealBlockIfFoldedRef.current = revealBlockIfFolded;

  toggleEnclosingHeadingFoldRef.current = () => {
    try {
      const cursorBlock = editor.getTextCursorPosition().block;
      if (!cursorBlock?.id) return false;
      const headingId = findEnclosingHeadingId(getBlocks(), cursorBlock.id, { skipFirstHeading: true });
      if (!headingId) return false;
      toggleHeadingCollapsed(headingId);
      return true;
    } catch {
      return false;
    }
  };

  /** 用作用域 CSS 隐藏被折叠章节的块，完全绕开 ProseMirror DOMObserver 回写。 */
  const foldedBlockCss = useMemo(() => {
    if (foldedBlockIds.length === 0 && collapsedHeadingCounts.size === 0) return '';
    const scope = `[data-editor-paper-scope="${escapeCssAttrValue(paperScopeId)}"]`;
    const rules: string[] = [];
    if (foldedBlockIds.length > 0) {
      const selectors = foldedBlockIds
        .map((bid) => {
          const escapedId = escapeCssAttrValue(bid);
          return `${scope} .bn-block-outer[data-id="${escapedId}"], ${scope} .bn-block[data-id="${escapedId}"]`;
        })
        .join(', ');
      rules.push(`${selectors} { display: none !important; }`);
    }
    if (collapsedHeadingCounts.size > 0) {
      const collapsedIds = Array.from(collapsedHeadingCounts.keys());
      const childSelectors = collapsedIds
        .map((hid) => {
          const escapedId = escapeCssAttrValue(hid);
          return `${scope} .bn-block-outer[data-id="${escapedId}"] > .bn-block > .bn-block-group, ${scope} .bn-block[data-id="${escapedId}"] > .bn-block-group`;
        })
        .join(', ');
      rules.push(`${childSelectors} { display: none !important; }`);
      const padSelectors = collapsedIds
        .map((hid) => {
          const escapedId = escapeCssAttrValue(hid);
          return `${scope} .bn-block-outer[data-id="${escapedId}"] > .bn-block > .bn-block-content[data-content-type="heading"]`;
        })
        .join(', ');
      rules.push(`${padSelectors} { padding-right: 96px; }`);
    }
    return rules.join('\n');
  }, [collapsedHeadingCounts, foldedBlockIds, paperScopeId]);

  // 优先通过 Constructable Stylesheet（CSSOM adoptedStyleSheets）注入折叠隐藏规则：
  // 绕开 Tauri 生产 CSP 对动态 <style> 标签的 nonce/unsafe-inline 拦截，且不触碰 ProseMirror DOM；
  // 仅在不支持 adoptedStyleSheets 的环境（如 jsdom）回退到常驻 <style> 节点。
  useLayoutEffect(() => {
    const canAdoptSheet =
      typeof CSSStyleSheet !== 'undefined' &&
      typeof document !== 'undefined' &&
      'adoptedStyleSheets' in document &&
      typeof CSSStyleSheet.prototype.replaceSync === 'function';
    if (canAdoptSheet) {
      let sheet = foldSheetRef.current;
      if (!sheet) {
        try {
          sheet = new CSSStyleSheet();
          foldSheetRef.current = sheet;
        } catch {
          sheet = null;
        }
      }
      if (sheet) {
        if (!document.adoptedStyleSheets.includes(sheet)) {
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        }
        sheet.replaceSync(foldedBlockCss);
        if (foldStyleRef.current && foldStyleRef.current.textContent) {
          foldStyleRef.current.textContent = '';
        }
        return;
      }
    }
    if (foldStyleRef.current) {
      const existingNonce = document.querySelector<HTMLStyleElement>('style[nonce]')?.nonce;
      if (existingNonce && !foldStyleRef.current.nonce) {
        foldStyleRef.current.nonce = existingNonce;
      }
      foldStyleRef.current.textContent = foldedBlockCss;
    }
  }, [foldedBlockCss]);

  useEffect(() => {
    return () => {
      const sheet = foldSheetRef.current;
      foldSheetRef.current = null;
      if (sheet && typeof document !== 'undefined' && 'adoptedStyleSheets' in document) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
      }
    };
  }, []);

  const [headingAnchors, setHeadingAnchors] = useState<
    Array<{
      blockId: string;
      level: number;
      left: number;
      top: number;
      collapsed: boolean;
      bodyCount: number;
    }>
  >([]);

  const measureHeadingAnchors = useCallback(() => {
    const paperEl = editorPaperRef.current;
    if (!paperEl || headingTargets.length === 0) {
      setHeadingAnchors((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const paperRect = paperEl.getBoundingClientRect();
    const nextAnchors: Array<{
      blockId: string;
      level: number;
      left: number;
      top: number;
      collapsed: boolean;
      bodyCount: number;
    }> = [];
    for (const target of headingTargets) {
      if (hiddenBlockIds.has(target.id)) continue;
      const escapedId = escapeCssAttrValue(target.id);
      const el =
        paperEl.querySelector<HTMLElement>(`.bn-block[data-id="${escapedId}"]`) ??
        paperEl.querySelector<HTMLElement>(`[data-id="${escapedId}"]`);
      const contentEl =
        el?.querySelector<HTMLElement>(':scope > .bn-block-content[data-content-type="heading"]') ??
        el?.querySelector<HTMLElement>('.bn-block-content[data-content-type="heading"]') ??
        el;
      if (!contentEl) continue;
      const contentRect = contentEl.getBoundingClientRect();
      if (contentRect.width === 0 && contentRect.height === 0) continue;
      const headingEl =
        contentEl.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6') ?? contentEl;
      const headingRect = headingEl.getBoundingClientRect();
      const computedLineHeight = parseFloat(window.getComputedStyle(headingEl).lineHeight);
      const firstLineHeight =
        Number.isFinite(computedLineHeight) && computedLineHeight > 0
          ? Math.min(headingRect.height || computedLineHeight, computedLineHeight)
          : headingRect.height;
      nextAnchors.push({
        blockId: target.id,
        level: target.level,
        left: Math.round(contentRect.left - paperRect.left),
        top: Math.round(headingRect.top - paperRect.top + firstLineHeight / 2),
        collapsed: collapsedHeadingIds.has(target.id),
        bodyCount: target.bodyCount,
      });
    }
    setHeadingAnchors((prev) => {
      if (
        prev.length === nextAnchors.length &&
        prev.every((item, idx) => {
          const other = nextAnchors[idx];
          return (
            item.blockId === other.blockId &&
            item.level === other.level &&
            item.left === other.left &&
            item.top === other.top &&
            item.collapsed === other.collapsed &&
            item.bodyCount === other.bodyCount
          );
        })
      ) {
        return prev;
      }
      return nextAnchors;
    });
  }, [collapsedHeadingIds, headingTargets, hiddenBlockIds]);

  // 标题折叠箭头与折叠计数胶囊随文档变动、容器尺寸变化和排版换行实时贴齐
  useEffect(() => {
    let rafId: number | null = null;
    let attachRetryId: number | null = null;
    let mo: MutationObserver | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measureHeadingAnchors();
      });
    };
    scheduleMeasure();
    const paperEl = editorPaperRef.current;
    const ro =
      paperEl && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(scheduleMeasure)
        : null;
    if (ro && paperEl) ro.observe(paperEl);

    const attachMutationObserver = (attemptsLeft: number) => {
      if (typeof MutationObserver === 'undefined') return;
      const editorRoot =
        editor.domElement ?? paperEl?.querySelector<HTMLElement>('.bn-editor') ?? null;
      if (!editorRoot) {
        if (attemptsLeft > 0) {
          attachRetryId = window.requestAnimationFrame(() =>
            attachMutationObserver(attemptsLeft - 1),
          );
        }
        return;
      }
      mo = new MutationObserver(scheduleMeasure);
      mo.observe(editorRoot, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['data-content-type', 'data-level', 'data-id'],
      });
      scheduleMeasure();
    };
    attachMutationObserver(10);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (attachRetryId !== null) window.cancelAnimationFrame(attachRetryId);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [editor, focusMode, measureHeadingAnchors, peek, stats]);

  const cancelHoverHide = useCallback(() => {
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  }, []);

  const scheduleHoverHide = useCallback(() => {
    cancelHoverHide();
    hoverHideTimerRef.current = window.setTimeout(() => {
      hoverHideTimerRef.current = null;
      setHoveredHeading(null);
    }, 160);
  }, [cancelHoverHide]);

  useEffect(() => () => cancelHoverHide(), [cancelHoverHide]);

  const handlePaperMouseMove = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('[data-heading-section-rail]') ||
        target.closest('[data-heading-collapsed-badge]') ||
        target.closest('.bn-side-menu')
      ) {
        cancelHoverHide();
        return;
      }

      const paperEl = editorPaperRef.current;
      if (!paperEl) return;

      let bid: string | null = null;
      let headingContent: HTMLElement | null = null;

      const foldToggle = target.closest<HTMLElement>('[data-heading-fold-toggle]');
      if (foldToggle) {
        bid = foldToggle.getAttribute('data-heading-fold-toggle');
        if (bid) {
          const escapedId = escapeCssAttrValue(bid);
          const blockHost =
            paperEl.querySelector<HTMLElement>(`.bn-block[data-id="${escapedId}"]`) ??
            paperEl.querySelector<HTMLElement>(`[data-id="${escapedId}"]`);
          headingContent =
            blockHost?.querySelector<HTMLElement>(':scope > .bn-block-content[data-content-type="heading"]') ??
            blockHost?.querySelector<HTMLElement>('.bn-block-content[data-content-type="heading"]') ??
            null;
        }
      } else {
        headingContent = target.closest<HTMLElement>('.bn-block-content[data-content-type="heading"]');
        if (headingContent) {
          const idHost = headingContent.closest<HTMLElement>('[data-id]');
          bid = idHost?.getAttribute('data-id') ?? null;
        }
      }

      if (!headingContent || !bid) {
        if (hoveredHeading) scheduleHoverHide();
        return;
      }
      const titleBlock = getTitleBlock();
      if (titleBlock && titleBlock.id === bid) return;

      cancelHoverHide();
      const paperRect = paperEl.getBoundingClientRect();
      const headingEl =
        headingContent.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6') ?? headingContent;
      const headingTextRect = headingEl.getBoundingClientRect();
      // 右对齐于当前标题行垂直居中，绝不遮挡上方紧邻的已折叠标题或左侧折叠箭头
      const top = Math.round(headingTextRect.top - paperRect.top + headingTextRect.height / 2);
      setHoveredHeading((prev) =>
        prev && prev.blockId === bid && Math.abs(prev.top - top) < 2
          ? prev
          : { blockId: bid, top },
      );
    },
    [cancelHoverHide, getTitleBlock, hoveredHeading, scheduleHoverHide],
  );

  /** 展开所有折叠的祖先标题章节，滚动并短暂高亮目标块（用于局部引用跳转与目录跳转）。 */
  const focusAndHighlightBlock = useCallback(
    (targetBlockId: string) => {
      const id = targetBlockId.trim();
      if (!id) return;
      revealBlockIfFolded(id, true);
      const t1 = window.setTimeout(() => {
        if (!mountedRef.current) return;
        const root = editor.domElement;
        if (!root) return;
        const el = root.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('ring-2', 'ring-accent-500/75', 'rounded-xl');
          const t2 = window.setTimeout(() => {
            el.classList.remove('ring-2', 'ring-accent-500/75', 'rounded-xl');
          }, 1600);
          highlightTimersRef.current.push(t2);
        }
      }, 60);
      highlightTimersRef.current.push(t1);
    },
    [editor, revealBlockIfFolded],
  );

  // 局部引用跳转：沉浸文档页内侧栏对照卡消费 peekFocusBlockId，其余模式消费 editorFocusBlockId，互不串扰
  const isDocSidePeek = peek && state.ui.route.kind === 'doc';
  const pendingFocusBlockId = isDocSidePeek
    ? state.ui.peekFocusBlockId
    : state.ui.editorFocusBlockId;
  useEffect(() => {
    if (!pendingFocusBlockId) return;
    focusAndHighlightBlock(pendingFocusBlockId);
    if (isDocSidePeek) actions.clearPeekFocusBlock();
    else actions.clearEditorFocusBlock();
  }, [actions, focusAndHighlightBlock, isDocSidePeek, pendingFocusBlockId]);

  useEffect(() => {
    const onJump = (event: Event) => {
      const detail = (event as CustomEvent<EditorJumpBlockDetail>).detail;
      if (!detail || detail.cardId !== cardId || !detail.blockId) return;
      focusAndHighlightBlock(detail.blockId);
    };
    window.addEventListener(EDITOR_JUMP_BLOCK_EVENT, onJump);
    return () => window.removeEventListener(EDITOR_JUMP_BLOCK_EVENT, onJump);
  }, [cardId, focusAndHighlightBlock]);

  // -------------------------------------------------------------------------
  // 标题章节操作：拆为独立卡片 / 复制局部引用 / 内联吸收为标题章节 / 批量拆卡
  // -------------------------------------------------------------------------

  const extractSectionFromEditor = useCallback(
    (blockId: string, mode: 'embed' | 'link' | 'remove') => {
      const blocks = getBlocks();
      const range = getHeadingSectionRange(blocks, blockId);
      if (!range) return;
      const secTitle = range.title || '拆分卡片';
      const bodyBlocks =
        range.bodyBlocks.length > 0 ? range.bodyBlocks : [paragraphBlock(secTitle)];

      const newCardId = actions.extractBlocksToNewCard(cardId, {
        title: secTitle,
        blocks: bodyBlocks,
        replaceMode: 'none',
      });
      if (!newCardId) return;

      const idsToReplace = [blockId, ...range.bodyBlockIds];
      setHoveredHeading(null);
      setCollapsedHeadingIds((prev) => {
        if (!prev.has(blockId)) return prev;
        const next = new Set(prev);
        next.delete(blockId);
        return next;
      });

      try {
        if (mode === 'embed') {
          editor.replaceBlocks(idsToReplace, [
            {
              type: 'cardEmbed',
              props: { cardId: newCardId, label: secTitle, collapsed: false },
            } as unknown as EditorPartialBlock,
          ]);
        } else if (mode === 'link') {
          editor.replaceBlocks(idsToReplace, [
            {
              type: 'paragraph',
              content: [{ type: 'cardLink', props: { cardId: newCardId, label: secTitle } }],
            } as unknown as EditorPartialBlock,
          ]);
        } else {
          const docBlocks = editor.document as Block[];
          if (docBlocks.length <= idsToReplace.length) {
            editor.replaceBlocks(idsToReplace, [
              {
                type: 'paragraph',
                content: [{ type: 'cardLink', props: { cardId: newCardId, label: secTitle } }],
              } as unknown as EditorPartialBlock,
            ]);
          } else {
            editor.removeBlocks(idsToReplace);
          }
        }
        dirtyRef.current = true;
        setDirty(true);
        saveRef.current();
      } catch {
        /* ignore */
      }
    },
    [actions, cardId, editor, getBlocks],
  );

  const copySectionRef = useCallback(
    async (blockId: string, sectionTitle: string) => {
      // 复制前先落盘最新块 id 与标题内容，确保即刻粘贴/悬停预览/跳转都能命中目标块
      if (dirtyRef.current) saveRef.current();
      const cardTitleText = (title.trim() || (card ? cardLabel(card) : '卡片')).replace(/\|/g, '｜');
      const cleanSectionTitle = sectionTitle.trim().replace(/\|/g, '｜') || '未命名章节';
      const refText = `[[${cardTitleText}#${cleanSectionTitle}|card:${cardId}#${blockId}]]`;
      try {
        await writeClipboard(refText);
        actions.issueToast(`已复制「${cleanSectionTitle}」局部引用，粘贴即可生成可点击引用胶囊`);
      } catch (error) {
        actions.reportError(`复制失败：${errorMessage(error)}`);
      }
    },
    [actions, card, cardId, title],
  );

  const inlineCardEmbedInEditor = useCallback(
    (embedBlockId: string) => {
      const blocks = getBlocks();
      const hit = findBlockById(blocks, embedBlockId);
      if (!hit || hit.block.type !== 'cardEmbed') return;
      const targetCardId = typeof hit.block.props?.cardId === 'string' ? hit.block.props.cardId.trim() : '';
      const target = selectCard(state.db, targetCardId);
      if (!target || !isNoteCard(target) || target.triageStatus === 'trashed') return;

      const refBlockId = typeof hit.block.props?.blockId === 'string' ? hit.block.props.blockId.trim() : '';
      const anchorLabel = typeof hit.block.props?.anchorLabel === 'string' ? hit.block.props.anchorLabel.trim() : '';
      const rawScope = hit.block.props?.scope;
      const scope = rawScope === 'section' || rawScope === 'block' ? rawScope : 'card';

      let secTitle = cardLabel(target);
      let bodyBlocks: RichBlock[];
      if (refBlockId || anchorLabel) {
        const partial = extractPartialDoc(target.payload.doc, {
          blockId: refBlockId,
          anchorLabel,
          scope,
        });
        if (!partial.found) {
          actions.issueToast('原局部章节已不存在，无法内联');
          return;
        }
        secTitle = partial.resolvedLabel || anchorLabel || secTitle;
        bodyBlocks = cloneBlocksWithFreshIds(partial.doc.blocks, () => newId('blk'));
      } else {
        const srcBlocks = target.payload.doc.blocks;
        const first = srcBlocks[0];
        if (first && first.type === 'heading') {
          secTitle = blockPlainText(first).trim() || secTitle;
          bodyBlocks = cloneBlocksWithFreshIds(srcBlocks.slice(1), () => newId('blk'));
        } else {
          bodyBlocks = cloneBlocksWithFreshIds(srcBlocks, () => newId('blk'));
        }
      }

      // 自动推算所处标题层级（前方是 H2 → 吸收为 H3；否则为 H2，零列表缩进）
      let parentLevel = 1;
      const topIdx = blocks.findIndex((b) => b.id === embedBlockId);
      if (topIdx > 0) {
        for (let i = topIdx - 1; i >= 0; i -= 1) {
          if (blocks[i].type === 'heading') {
            parentLevel = Math.min(5, Math.max(1, Number(blocks[i].props?.level ?? 1)));
            break;
          }
        }
      }
      const nextLevel = Math.min(6, Math.max(2, parentLevel + 1));
      const demoted = demoteHeadingsInBlocks(bodyBlocks, Math.max(0, nextLevel - 1));

      const headingPartial: EditorPartialBlock = {
        type: 'heading',
        props: { level: nextLevel },
        content: [{ type: 'text', text: secTitle, styles: {} }],
      } as unknown as EditorPartialBlock;
      const bodyPartials =
        demoted.length > 0 ? blocksToPartialBlocks(demoted) : [];

      try {
        editor.replaceBlocks([embedBlockId], [headingPartial, ...bodyPartials]);
        dirtyRef.current = true;
        setDirty(true);
        saveRef.current();
        actions.issueToast(`已将「${secTitle}」内联吸收为 H${nextLevel} 章节（原卡保持不变）`);
      } catch {
        /* ignore */
      }
    },
    [actions, editor, getBlocks, state.db],
  );

  const sectionEditorActions = useMemo<SectionEditorActions>(
    () => ({
      cardId,
      onExtractSection: extractSectionFromEditor,
      onCopySectionRef: (blockId, secTitle) => {
        void copySectionRef(blockId, secTitle);
      },
      onInlineCardEmbed: inlineCardEmbedInEditor,
    }),
    [cardId, copySectionRef, extractSectionFromEditor, inlineCardEmbedInEditor],
  );

  /** 为当前选中块上方插入一个 H2 章节标题（零列表缩进，标题即区块）。 */
  const wrapSelectionAsSection = useCallback(() => {
    try {
      const sel = editor.getSelection();
      const selectedBlocks =
        sel && sel.blocks.length > 0 ? sel.blocks : [editor.getTextCursorPosition().block];
      const titleBlock = getTitleBlock();
      const filtered = selectedBlocks.filter((b) => !titleBlock || b.id !== titleBlock.id);
      if (filtered.length === 0) {
        actions.issueToast('请先选中正文段落再加标题成节');
        return;
      }
      const firstBlock = filtered[0];
      const inserted = editor.insertBlocks(
        [
          {
            type: 'heading',
            props: { level: 2 },
            content: [],
          } as unknown as EditorPartialBlock,
        ],
        firstBlock.id,
        'before',
      );
      setSelectionBubble(null);
      window.requestAnimationFrame(() => {
        try {
          if (inserted[0]) editor.setTextCursorPosition(inserted[0].id, 'start');
          editor.focus();
        } catch {
          /* ignore */
        }
      });
      dirtyRef.current = true;
      setDirty(true);
      scheduleSave();
    } catch {
      actions.reportError('当前位置暂不支持插入章节标题');
    }
  }, [actions, editor, getTitleBlock, scheduleSave]);

  /** 将当前划词选区或选中块拆出为独立新卡片，并在原地替换为双链或内嵌。 */
  const extractSelectionToCard = useCallback(() => {
    try {
      const sel = editor.getSelection();
      const pmState = editor._tiptapEditor?.state;
      const pmSel = pmState?.selection;
      const selectedText =
        pmSel && !pmSel.empty
          ? pmState.doc.textBetween(pmSel.from, pmSel.to, '\n').trim()
          : '';
      const selectedBlocks = sel && sel.blocks.length > 0 ? sel.blocks : [];
      const titleBlock = getTitleBlock();
      const validBlocks = selectedBlocks.filter((b) => !titleBlock || b.id !== titleBlock.id);

      // 情况 1：跨多块选区 → 整块拆出并原地替换为 cardEmbed
      if (validBlocks.length > 1) {
        const rawBlocks = validBlocks as unknown as RichBlock[];
        const firstLine = blockPlainText(rawBlocks[0]).trim();
        const inferredTitle = firstLine.slice(0, 48) || '拆分卡片';
        const newCardId = actions.extractBlocksToNewCard(cardId, {
          title: inferredTitle,
          blocks: rawBlocks,
          replaceMode: 'none',
        });
        if (!newCardId) return;
        editor.replaceBlocks(
          validBlocks.map((b) => b.id),
          [
            {
              type: 'cardEmbed',
              props: { cardId: newCardId, label: inferredTitle, collapsed: false },
            } as unknown as EditorPartialBlock,
          ],
        );
        setSelectionBubble(null);
        dirtyRef.current = true;
        setDirty(true);
        saveRef.current();
        return;
      }

      // 情况 2：单块内划词选区 → 拆出文字为新卡，并在原文光标处替换为 [[新卡]] 胶囊
      if (selectedText) {
        const firstLine = selectedText.split('\n')[0]?.trim() || '拆分卡片';
        const inferredTitle = firstLine.slice(0, 48);
        const parsedBlocks = blocksFromMarkdown(selectedText);
        const newCardId = actions.extractBlocksToNewCard(cardId, {
          title: inferredTitle,
          blocks: parsedBlocks.length > 0 ? parsedBlocks : [paragraphBlock(selectedText)],
          replaceMode: 'none',
        });
        if (!newCardId) return;
        editor._tiptapEditor.commands.deleteSelection();
        editor.insertInlineContent([
          {
            type: 'cardLink',
            props: { cardId: newCardId, label: inferredTitle },
          } as never,
        ]);
        setSelectionBubble(null);
        dirtyRef.current = true;
        setDirty(true);
        saveRef.current();
      }
    } catch {
      actions.reportError('拆出选区为卡片失败');
    }
  }, [actions, cardId, editor, getTitleBlock]);

  const latestDbRef = useRef(state.db);
  latestDbRef.current = state.db;

  /** 批量拆卡：先落盘，再按二级标题（H2）拆出多张独立卡片，并同步回当前编辑器。 */
  const handleBatchSplitCard = useCallback(
    (replaceMode: 'embed' | 'link') => {
      saveRef.current();
      const created = actions.splitCardIntoCards(cardId, { replaceMode });
      if (created.length === 0) return;
      window.setTimeout(() => {
        try {
          const currentBlocks = editor.document as Block[];
          const refreshed = selectCard(latestDbRef.current, cardId);
          if (refreshed && isNoteCard(refreshed)) {
            const partials = blocksToPartialBlocks(refreshed.payload.doc.blocks);
            if (partials.length > 0 && currentBlocks.length > 0) {
              isApplyingExternalSyncRef.current = true;
              try {
                editor.replaceBlocks(
                  currentBlocks.map((b) => b.id),
                  partials,
                );
              } finally {
                isApplyingExternalSyncRef.current = false;
              }
              lastSavedBlocksRef.current = serializeNormalizedBlocks(getBlocks());
              lastSyncedCardDocRef.current = refreshed.payload.doc;
              dirtyRef.current = false;
              setDirty(false);
              syncStats();
            }
          }
        } catch {
          /* ignore */
        }
      }, 50);
    },
    [actions, cardId, editor, getBlocks, syncStats],
  );

  /** 粘贴多行纯文本：把解析出的块插到当前选区（空段落替换，否则插到当前块后）。 */
  const insertPastedBlocks = useCallback(
    (blocks: EditorPartialBlock[]) => {
      if (blocks.length === 0) return;
      // 有选中文字时先删掉，避免"粘完原文还在"（与原生粘贴的替换语义一致）
      if (!editorSelectionIsEmpty(editor)) {
        try {
          editor._tiptapEditor.commands.deleteSelection();
        } catch {
          // 表格 / 非文本选区里删不掉就不删，后续插到当前块后面
        }
      }
      insertBlocks(blocks);
      syncToolbar();
      syncHistory();
    },
    [editor, insertBlocks, syncHistory, syncToolbar],
  );

  /**
   * 一次选多张：逐张压缩 / 插入，单张失败不阻断其余。
   *
   * v3.2 起是**串行队列**：上一批还在处理时再选 / 再粘贴的图片会排队，
   * 不再弹「上一批还在处理」把任务静默丢掉；busy 状态跟随队列里剩余张数。
   */
  const insertImageFiles = useCallback(
    (files: File[]) => {
      const list = files.filter((file): file is File => Boolean(file));
      if (list.length === 0) return;
      const targetCardId = activeCardIdRef.current;
      setInsertOpen(false);
      setScanOpen(false);
      setBusy(true);
      imagePendingRef.current += list.length;

      imageQueueRef.current = imageQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          let inserted = 0;
          const failures: string[] = [];
          try {
            for (const file of list) {
              if (!mountedRef.current || activeCardIdRef.current !== targetCardId) {
                imagePendingRef.current = Math.max(0, imagePendingRef.current - 1);
                continue;
              }
              const name = file.name || '图片';
              try {
                const url = await imageFileToDataUrl(file);
                if (!mountedRef.current || activeCardIdRef.current !== targetCardId) {
                  continue;
                }
                const ok = insertBlocks([
                  { type: 'image', props: { url, name: file.name || '图片', caption: '' } },
                ]);
                if (!ok) {
                  const failure = `「${name}」插入失败：编辑器没有接受这个图片块`;
                  failures.push(failure);
                  actions.reportError(failure);
                } else {
                  inserted += 1;
                }
              } catch (error) {
                if (!mountedRef.current || activeCardIdRef.current !== targetCardId) {
                  continue;
                }
                const message = errorMessage(error);
                const failure = message.includes(name) ? message : `「${name}」插入失败：${message}`;
                failures.push(failure);
                // 逐张失败提示：一张出错不影响后面的图片继续插入
                actions.reportError(failure);
              } finally {
                imagePendingRef.current = Math.max(0, imagePendingRef.current - 1);
                if (mountedRef.current && imagePendingRef.current === 0) setBusy(false);
              }
              // 让出一帧：多张照片时 busy 状态与界面不会看起来"卡死"
              await new Promise<void>((resolve) => {
                window.setTimeout(resolve, 0);
              });
            }
          } finally {
            if (mountedRef.current && imagePendingRef.current === 0) setBusy(false);
            if (imageInputRef.current) imageInputRef.current.value = '';
            if (cameraInputRef.current) cameraInputRef.current.value = '';
          }

          if (!mountedRef.current || activeCardIdRef.current !== targetCardId) return;

          if (inserted > 0 && failures.length === 0) {
            finishInsert();
            actions.issueToast(
              list.length === 1
                ? '图片已压缩并插入（只存在本机）'
                : `已插入 ${inserted} 张图片（只存在本机）`,
            );
          }
          if (failures.length > 0) {
            // 失败提示放最后：逐张失败在循环里已经提示过，这里再汇总一次保证是最后可见的那条
            if (inserted > 0) finishInsert();
            const detail = failures.slice(0, 3).join('；');
            const more = failures.length > 3 ? `；另有 ${failures.length - 3} 张同样失败` : '';
            const prefix =
              failures.length === 1 && inserted === 0
                ? failures[0]!
                : `${failures.length} 张图片没有插入${inserted > 0 ? `（已插入 ${inserted} 张）` : ''}：${detail}${more}`;
            actions.reportError(prefix);
          }
        });
    },
    [actions, finishInsert, insertBlocks],
  );

  /**
   * 粘贴捕获（v3.2）：修复「粘贴多行文字只保留第一段」。
   *
   * BlockNote 的原生粘贴会按剪贴板 MIME 优先级选类型：只要 text/html 存在（哪怕只有
   * 一个 <meta> 空壳），就走 HTML 分支，多行纯文本因此可能只剩第一段。
   * 这里在编辑器容器**捕获阶段**先判断：
   * - 有图片文件 → 自己走串行队列（原生失败会留一个空文件块，静默丢图）；
   * - 多行纯文本且没有真正的块级 HTML → 按 Markdown 解析成块插入（段落 / 列表 / 待办）；
   * - 单行纯文本 / 富文本 HTML / 代码块 / 表格 → 一律放行给原生，不破坏原有手感。
   */
  useEffect(() => {
    const root = overlayRef.current;
    if (!root) return;

    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData) return;
      // ClipboardEvent 的 TS 类型里没有 isComposing（IME 组合期粘贴偶尔会带），运行时判断
      if ((event as unknown as { isComposing?: boolean }).isComposing === true) return;
      if (!editor.isEditable) return;
      const dom = editor.domElement;
      const target = event.target;
      if (!dom || !(target instanceof Node) || !dom.contains(target)) return;
      const clipboard = event.clipboardData;

      // 1) 图片文件优先：自己处理才能排队 + 逐张报真实原因
      const files = Array.from(clipboard.files ?? []);
      if (files.length > 0) {
        const images = files.filter((file) => isImageFileLike(file));
        if (images.length === 0) return; // 非图片附件交给原生文件块
        event.preventDefault();
        event.stopPropagation();
        insertImageFiles(images);
        return;
      }

      const text = clipboard.getData('text/plain');
      const containsMath = hasMathSyntax(text);
      const containsCardRef = hasCardRefSyntax(text);
      if (!text || (!/[\r\n]/.test(text) && !containsMath && !containsCardRef)) return; // 普通单行纯文本：保留原生插入手感

      const inTable = target instanceof Element && Boolean(target.closest('[data-content-type="table"]'));
      if (target instanceof Element) {
        if (target.closest('[data-content-type="codeBlock"]')) return; // 代码块里保留换行原文
        if (target.closest('[data-math-block="true"]')) return; // 公式编辑框内保留原文
        if (inTable && (/[\r\n]/.test(text) || isStandaloneCardEmbedLine(text))) return; // 表格里块级粘贴交给原生
      }

      // 2) 真正的富文本：块级 HTML 存在时交给原生（除非包含裸公式或卡片引用链接需要转换）
      if (!containsMath && !containsCardRef && clipboardHtmlHasBlocks(clipboard.getData('text/html'))) return;

      const resolveCardLabel = (targetCardId: string) => {
        const hit = selectCard(latestDbRef.current, targetCardId);
        return hit && hit.triageStatus !== 'trashed' ? cardLabel(hit) : '';
      };

      // 2.5) 单行独立卡片内嵌 `![[...|card:...]]` → 插入 cardEmbed 块
      if (containsCardRef && !/[\r\n]/.test(text) && isStandaloneCardEmbedLine(text)) {
        const embedBlocks = blocksFromMarkdown(text, { mergeParagraphs: true }) as unknown as EditorPartialBlock[];
        if (embedBlocks.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          insertPastedBlocks(embedBlocks);
          return;
        }
      }

      // 2.6) 单行含卡片/局部引用链接或行内公式（非独立块级公式）：直接行内插入为结构化节点，不强行另起一段
      if (
        (containsCardRef || containsMath) &&
        !/[\r\n]/.test(text) &&
        !extractStandaloneDisplayMath(text)
      ) {
        const inlineNodes = parseInlineMarkdown(text);
        const hasRichInline = inlineNodes.some(
          (item) => item.type === 'inlineMath' || item.type === 'cardLink',
        );
        if (hasRichInline) {
          const normalizedInline = toBlockNoteInlineContent(inlineNodes, resolveCardLabel);
          if (normalizedInline.length > 0) {
            const lastNode = inlineNodes[inlineNodes.length - 1];
            if (lastNode?.type === 'cardLink') normalizedInline.push(' ');
            event.preventDefault();
            event.stopPropagation();
            editor.insertInlineContent(normalizedInline as never);
            dirtyRef.current = true;
            setDirty(true);
            scheduleSave();
            syncToolbar();
            syncHistory();
            return;
          }
        }
      }

      if (inTable) return;

      // 3) 多行纯文本、含卡片引用或块级公式：解析成块插到当前选区
      let parsed: EditorPartialBlock[] = [];
      if (containsMath || containsCardRef) {
        parsed = blocksFromMarkdown(text, { mergeParagraphs: true }) as unknown as EditorPartialBlock[];
      } else {
        try {
          parsed = blocksToPartialBlocks(editor.tryParseMarkdownToBlocks(text));
        } catch {
          parsed = [];
        }
      }
      if (parsed.length === 0) return; // 解析不出块就退回原生，至少不丢内容
      event.preventDefault();
      event.stopPropagation();
      insertPastedBlocks(parsed);
    };

    root.addEventListener('paste', onPaste, true);
    return () => root.removeEventListener('paste', onPaste, true);
  }, [editor, insertImageFiles, insertPastedBlocks, scheduleSave, syncHistory, syncToolbar]);

  const insertAttachmentFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      if (file.size > MAX_ATTACHMENT_BYTES) {
        actions.reportError('附件超过 1.5MB，暂不支持插入（本地库一次全量快照，请先压缩）');
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
      setInsertOpen(false);
      setBusy(true);
      try {
        const url = await readFileAsDataUrl(file);
        insertBlocks([
          { type: 'file', props: { url, name: file.name || '附件', caption: '' } },
        ]);
        actions.issueToast('附件已插入（只存在本机，≤1.5MB）');
        finishInsert();
      } catch (error) {
        actions.reportError(errorMessage(error));
      } finally {
        setBusy(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [actions, finishInsert, insertBlocks],
  );

  const runInsertAction = useCallback(
    (key: InsertAction) => {
      switch (key) {
        case 'image':
          imageInputRef.current?.click();
          return;
        case 'camera':
          cameraInputRef.current?.click();
          return;
        case 'file':
          fileInputRef.current?.click();
          return;
        case 'scan':
          setInsertOpen(false);
          setScanText('');
          blurActiveElement();
          setScanOpen(true);
          return;
        case 'table':
          insertBlocks([tableBlock(3, 3)]);
          break;
        case 'callout':
          insertBlocks([{ type: 'callout', props: { tone: 'amber' } }]);
          break;
        case 'ink':
          insertBlocks([
            {
              type: 'ink',
              props: { strokes: '[]', width: 640, height: 280, caption: '' },
            },
          ]);
          break;
        case 'status':
          insertBlocks([
            {
              type: 'status',
              props: { tone: 'amber' },
              content: [{ type: 'text', text: '进行中', styles: {} }],
            },
          ]);
          break;
        case 'quote':
          insertBlocks([{ type: 'quote' }]);
          break;
        case 'divider':
          insertBlocks([{ type: 'divider' }]);
          break;
        case 'code':
          insertBlocks([{ type: 'codeBlock', props: { language: 'text' } }]);
          break;
        case 'math':
          insertBlocks([{ type: 'math', props: { latex: '' } }]);
          break;
        case 'inlineMath':
          editor.insertInlineContent([{ type: 'inlineMath', props: { latex: '' } } as never]);
          dirtyRef.current = true;
          setDirty(true);
          scheduleSave();
          break;
        default:
          break;
      }
      finishInsert();
    },
    [editor, finishInsert, insertBlocks, scheduleSave],
  );

  const insertInteractiveWidget = useCallback(
    (preset: InteractivePresetId, label: string) => {
      if (!card) return;
      const newCardId = actions.createInteractiveCard(preset, {
        libraryId: card.libraryId,
        folderId: card.folderId ?? null,
        openEditor: false,
      });
      if (!newCardId) return;
      insertBlocks([
        {
          type: 'cardEmbed',
          props: { cardId: newCardId, label, collapsed: false },
        } as unknown as EditorPartialBlock,
      ]);
      finishInsert();
    },
    [actions, card, finishInsert, insertBlocks],
  );

  const insertCustomWidgetTemplate = useCallback(
    (tpl: CustomCardTemplate) => {
      if (!card) return;
      const newCardId = actions.createCustomCardFromTemplate(tpl, {
        libraryId: card.libraryId,
        folderId: card.folderId ?? null,
        openEditor: false,
      });
      if (!newCardId) return;
      insertBlocks([
        {
          type: 'cardEmbed',
          props: { cardId: newCardId, label: tpl.title, collapsed: false },
        } as unknown as EditorPartialBlock,
      ]);
      finishInsert();
    },
    [actions, card, finishInsert, insertBlocks],
  );

  const insertSmartText = useCallback(() => {
    const text = scanText.trim();
    if (!text) return;
    const blocks = smartBlocksFromText(text) as unknown as EditorPartialBlock[];
    setScanOpen(false);
    setScanText('');
    insertBlocks(blocks);
    finishInsert();
  }, [finishInsert, insertBlocks, scanText]);

  // -------------------------------------------------------------------------
  // 图片块：长按 / 右键菜单 + 全屏大图
  // -------------------------------------------------------------------------

  const clearImagePress = useCallback(() => {
    const press = imagePressRef.current;
    if (!press) return;
    window.clearTimeout(press.timer);
    imagePressRef.current = null;
  }, []);

  const openImageAction = useCallback(
    (blockId: string) => {
      const block = editor.getBlock(blockId);
      if (!block || block.type !== 'image') return;
      const props = block.props as { url?: unknown; name?: unknown; previewWidth?: unknown };
      const url = typeof props.url === 'string' ? props.url : '';
      if (!url) return;
      setImageAction({
        blockId,
        url,
        name: typeof props.name === 'string' && props.name.trim() ? props.name : '图片',
        previewWidth: typeof props.previewWidth === 'number' ? props.previewWidth : undefined,
      });
      // 打开图片菜单时先收起其它浮层、收键盘；文档与插入面板状态不动
      setInsertOpen(false);
      setScanOpen(false);
      setMenu(null);
      blurActiveElement();
    },
    [editor],
  );

  // -------------------------------------------------------------------------
  // 图片宽度拖拽手柄：选中图片后右下角出现，拖动改 previewWidth（高度等比）
  // -------------------------------------------------------------------------

  /** 同步手柄位置（滚动 / 窗口 resize / 拖拽中都要跟手）。 */
  const syncImageHandle = useCallback(() => {
    const blockId = activeImageIdRef.current;
    if (!blockId) {
      setImageHandle(null);
      return;
    }
    const root = editor.domElement;
    const media = findImageMedia(root, blockId);
    if (!root || !media) {
      setImageHandle(null);
      return;
    }
    const rect = media.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 24) {
      setImageHandle(null);
      return;
    }
    // 图片滚出可视区就把手柄藏起来，别浮在任意位置
    if (rect.bottom < rootRect.top + 8 || rect.top > rootRect.bottom - 8) {
      setImageHandle(null);
      return;
    }
    setImageHandle({ left: rect.right, top: rect.bottom });
  }, [editor]);

  const clearImageHandle = useCallback(() => {
    activeImageIdRef.current = null;
    setImageHandle(null);
    setResizeLabel(null);
  }, []);

  const activateImageHandle = useCallback(
    (blockId: string) => {
      activeImageIdRef.current = blockId;
      setResizeLabel(null);
      // 读一次当前 previewWidth，滑条语义 / 拖动起点都用它
      const block = editor.getBlock(blockId);
      const props = block?.props as { previewWidth?: unknown } | undefined;
      setHandleWidth(clampImagePreviewWidth(typeof props?.previewWidth === 'number' ? props.previewWidth : undefined));
      window.requestAnimationFrame(syncImageHandle);
    },
    [editor, syncImageHandle],
  );

  /** 只改 DOM 预览（拖动中调用，不写编辑器 / 不压历史）。 */
  const previewImageWidth = useCallback(
    (blockId: string, width: number) => {
      applyPreviewWidthToDom(editor, blockId, clampImagePreviewWidth(width));
    },
    [editor],
  );

  /** 落库一次：updateBlock + 自动保存 + 一条撤销记录。 */
  const commitImageWidth = useCallback(
    (blockId: string, width: number) => {
      const clamped = clampImagePreviewWidth(width);
      try {
        const block = editor.getBlock(blockId);
        if (!block || block.type !== 'image') {
          actions.reportError('这张图片已经不在文档里了');
          return;
        }
        editor.updateBlock(block, { props: { previewWidth: clamped } } as unknown as EditorPartialBlock);
        applyPreviewWidthToDom(editor, blockId, clamped);
        dirtyRef.current = true;
        setDirty(true);
        scheduleSave();
        syncHistory();
        if (activeImageIdRef.current === blockId) {
          setHandleWidth(clamped);
          window.requestAnimationFrame(syncImageHandle);
        }
        setImageAction((current) =>
          current && current.blockId === blockId ? { ...current, previewWidth: clamped } : current,
        );
      } catch (error) {
        actions.reportError(`调整图片宽度失败：${errorMessage(error)}`);
      }
    },
    [actions, editor, scheduleSave, syncHistory, syncImageHandle],
  );

  /** 图片操作面板里的滑条 / 档位落库（面板不关闭，方便连续调）。 */
  const applyImagePreviewWidth = useCallback(
    (width: number) => {
      const blockId = imageAction?.blockId;
      if (!blockId) return;
      commitImageWidth(blockId, width);
    },
    [commitImageWidth, imageAction],
  );

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const blockId = activeImageIdRef.current;
      if (!blockId) return;
      event.preventDefault();
      event.stopPropagation();
      const media = findImageMedia(editor.domElement, blockId);
      if (!media) return;
      const host = media.closest('[data-id]');
      const image = host?.querySelector<HTMLImageElement>('img.bn-visual-media') ?? null;
      const naturalWidth = image?.naturalWidth ?? 0;
      const naturalHeight = image?.naturalHeight ?? 0;
      const rect = media.getBoundingClientRect();
      const baseWidth = rect.width > 0 ? rect.width : clampImagePreviewWidth(undefined);
      imageResizeDragRef.current = {
        blockId,
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: baseWidth,
        naturalWidth,
        naturalHeight,
        lastWidth: clampImagePreviewWidth(baseWidth),
      };
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 某些 WebView 对 pointer capture 支持不稳定，没有也能靠 pointermove 兜底
      }
      setImageResizing(true);
      setResizeLabel(
        formatImageDisplaySize(
          imageDisplaySizeOf(clampImagePreviewWidth(baseWidth), naturalWidth, naturalHeight),
          clampImagePreviewWidth(baseWidth),
        ),
      );
    },
    [editor],
  );

  const handleResizePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const session = imageResizeDragRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      event.preventDefault();
      const next = clampImagePreviewWidth(session.startWidth + (event.clientX - session.startX));
      session.lastWidth = next;
      setHandleWidth(next);
      previewImageWidth(session.blockId, next);
      setResizeLabel(
        formatImageDisplaySize(
          imageDisplaySizeOf(next, session.naturalWidth, session.naturalHeight),
          next,
        ),
      );
      syncImageHandle();
    },
    [previewImageWidth, syncImageHandle],
  );

  const handleResizePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const session = imageResizeDragRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      imageResizeDragRef.current = null;
      setImageResizing(false);
      setResizeLabel(null);
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // 忽略
      }
      commitImageWidth(session.blockId, session.lastWidth);
      window.requestAnimationFrame(syncImageHandle);
    },
    [commitImageWidth, syncImageHandle],
  );

  const handleEditorPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      clearImagePress();
      // 鼠标右键交给 contextmenu；左键 / 触屏才等长按
      if (event.button > 0) return;
      const blockId = imageBlockIdFromTarget(event.target);
      if (!blockId) {
        clearImageHandle();
        return;
      }
      // 轻点图片：右下角出现拖拽手柄（长按仍然打开操作面板）
      activateImageHandle(blockId);
      const timer = window.setTimeout(() => {
        imagePressRef.current = null;
        // 长按已经消费了这次手势：抑制随后补发的 click，普通轻点仍走 BlockNote 原行为
        suppressImageClickUntilRef.current = performance.now() + IMAGE_CLICK_SUPPRESS_MS;
        openImageAction(blockId);
      }, IMAGE_LONG_PRESS_MS);
      imagePressRef.current = {
        timer,
        blockId,
        x: event.clientX,
        y: event.clientY,
        pointerId: event.pointerId,
      };
    },
    [activateImageHandle, clearImageHandle, clearImagePress, openImageAction],
  );

  const handleEditorDoubleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const blockId = imageBlockIdFromTarget(event.target);
      if (!blockId) return;
      // 双击图片 = 打开图片面板（不进入浏览器默认的选词 / 选块）
      event.preventDefault();
      event.stopPropagation();
      clearImagePress();
      suppressImageClickUntilRef.current = performance.now() + IMAGE_CLICK_SUPPRESS_MS;
      openImageAction(blockId);
    },
    [clearImagePress, openImageAction],
  );

  const handleEditorPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const press = imagePressRef.current;
      if (!press || press.pointerId !== event.pointerId) return;
      const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
      if (distance > IMAGE_LONG_PRESS_TOLERANCE) clearImagePress();
    },
    [clearImagePress],
  );

  const handleEditorPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const press = imagePressRef.current;
      if (press && press.pointerId === event.pointerId) clearImagePress();
    },
    [clearImagePress],
  );

  const handleEditorContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const blockId = imageBlockIdFromTarget(event.target);
      if (!blockId) return;
      // 触屏长按与鼠标右键都走这里：吃掉系统「保存图片 / 分享图片」菜单
      event.preventDefault();
      event.stopPropagation();
      clearImagePress();
      suppressImageClickUntilRef.current = performance.now() + IMAGE_CLICK_SUPPRESS_MS;
      openImageAction(blockId);
    },
    [clearImagePress, openImageAction],
  );

  const handleEditorClickCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (performance.now() > suppressImageClickUntilRef.current) return;
      if (!imageBlockIdFromTarget(event.target)) return;
      suppressImageClickUntilRef.current = 0;
      // 捕获阶段截住，BlockNote 的块选中 / 图片默认点击不会执行
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );

  const removeImageBlock = useCallback(
    (message?: string) => {
      const current = imageAction;
      if (!current) return;
      setImageAction(null);
      if (activeImageIdRef.current === current.blockId) clearImageHandle();
      try {
        editor.removeBlocks([current.blockId]);
        dirtyRef.current = true;
        setDirty(true);
        scheduleSave();
        syncStats();
        syncHistory();
        if (message) actions.issueToast(message);
      } catch (error) {
        actions.reportError(`删除图片失败：${errorMessage(error)}`);
      }
    },
    [actions, clearImageHandle, editor, imageAction, scheduleSave, syncHistory, syncStats],
  );

  const viewImage = useCallback(() => {
    const current = imageAction;
    if (!current) return;
    setLightbox({ url: current.url, name: current.name });
    setImageAction(null);
  }, [imageAction]);

  // -------------------------------------------------------------------------
  // 工具栏动作
  // -------------------------------------------------------------------------

  const toggleStyle = useCallback(
    (key: StyleKey) => {
      switch (key) {
        case 'bold':
          editor.toggleStyles({ bold: true });
          break;
        case 'italic':
          editor.toggleStyles({ italic: true });
          break;
        case 'underline':
          editor.toggleStyles({ underline: true });
          break;
        case 'strike':
          editor.toggleStyles({ strike: true });
          break;
        case 'code':
          editor.toggleStyles({ code: true });
          break;
        default:
          break;
      }
      syncToolbar();
    },
    [editor, syncToolbar],
  );

  const clearStyles = useCallback(() => {
    editor.removeStyles({ bold: true, italic: true, underline: true, strike: true, code: true });
    syncToolbar();
  }, [editor, syncToolbar]);

  const resolveEditableBodyBlock = useCallback(() => {
    const current = editor.getTextCursorPosition().block;
    const titleBlock = getTitleBlock();
    if (titleBlock && current.id === titleBlock.id) {
      const second = editor.document[1];
      if (second) return second;
      const inserted = editor.insertBlocks([{ type: 'paragraph' }], titleBlock, 'after')[0];
      if (inserted) return inserted;
    }
    return current;
  }, [editor, getTitleBlock]);

  const toggleListType = useCallback(
    (target: 'bulletListItem' | 'checkListItem') => {
      try {
        const block = resolveEditableBodyBlock();
        const nextType = block.type === target ? 'paragraph' : target;
        editor.updateBlock(block, { type: nextType } as unknown as EditorPartialBlock);
        editor.setTextCursorPosition(block.id, 'end');
        editor.focus();
        syncToolbar();
        syncHistory();
      } catch {
        actions.reportError('当前行不支持这种列表切换');
      }
    },
    [actions, editor, resolveEditableBodyBlock, syncHistory, syncToolbar],
  );

  const convertCurrentBlock = useCallback(
    (item: MoreItem) => {
      try {
        const block = resolveEditableBodyBlock();
        editor.updateBlock(block, {
          type: item.blockType,
          ...(item.props ? { props: item.props } : {}),
        } as unknown as EditorPartialBlock);
        editor.setTextCursorPosition(block.id, 'end');
        editor.focus();
        syncToolbar();
        syncHistory();
      } catch {
        actions.reportError('当前行不支持这种转换');
      }
    },
    [actions, editor, resolveEditableBodyBlock, syncHistory, syncToolbar],
  );

  const copyMarkdown = useCallback(async () => {
    const markdown = markdownFromBlocks(getBlocks()).trim();
    if (!markdown) {
      actions.issueToast('正文为空，没有可复制的 Markdown');
      return;
    }
    try {
      await writeClipboard(markdown);
      actions.issueToast('已复制为 Markdown');
    } catch (error) {
      actions.reportError(`复制失败：${errorMessage(error)}`);
    }
  }, [actions, getBlocks]);

  const handleMoreAction = useCallback(
    (key: string) => {
      setMenu(null);
      if (key === 'copy-markdown') {
        void copyMarkdown();
        return;
      }
      if (key === 'split-card-embed') {
        handleBatchSplitCard('embed');
        return;
      }
      if (key === 'split-card-link') {
        handleBatchSplitCard('link');
        return;
      }
      if (key === 'divider') {
        insertBlocks([{ type: 'divider' }]);
        finishInsert();
        return;
      }
      if (key === 'table') {
        insertBlocks([tableBlock(3, 3)]);
        finishInsert();
        return;
      }
      const item = MORE_ITEMS.find((entry) => entry.key === key);
      if (item) convertCurrentBlock(item);
    },
    [
      convertCurrentBlock,
      copyMarkdown,
      finishInsert,
      handleBatchSplitCard,
      insertBlocks,
    ],
  );

  const jumpToHeading = useCallback(
    (id: string | undefined) => {
      if (!id) return;
      setMenu(null);
      focusAndHighlightBlock(id);
      try {
        editor.setTextCursorPosition(id, 'start');
        editor.focus();
      } catch {
        // 目录里的旧 blockId 可能已经不存在，跳转失败不阻塞关闭目录
      }
    },
    [editor, focusAndHighlightBlock],
  );

  const handleUndo = useCallback(() => {
    try {
      editor.undo();
    } catch {
      // 没有可撤销内容时 BlockNote 会返回 false，不抛错；这里只是兜底
    }
    editor.focus();
    syncToolbar();
    syncHistory();
  }, [editor, syncHistory, syncToolbar]);

  const handleRedo = useCallback(() => {
    try {
      editor.redo();
    } catch {
      // 同上
    }
    editor.focus();
    syncToolbar();
    syncHistory();
  }, [editor, syncHistory, syncToolbar]);

  // -------------------------------------------------------------------------
  // 关闭 / 键盘
  // -------------------------------------------------------------------------

  const handleClose = useCallback(() => {
    clearTimer();
    if (sourceMode) {
      flushSourceDraftToEditor(sourceDraft);
      setSourceMode(false);
    }
    const closeSelf = isDocSidePeek ? actions.closePeekEditor : actions.closeEditor;
    const blocks = getBlocks();
    if (!docHasContent({ version: 1, blocks })) {
      closeSelf();
      actions.issueToast('正文为空，改动未保存');
      return;
    }
    commitSave();
    closeSelf();
  }, [actions, clearTimer, commitSave, getBlocks, isDocSidePeek]);

  const toggleInsertPanel = useCallback(() => {
    setMenu(null);
    setScanOpen(false);
    if (insertOpen) {
      setInsertOpen(false);
      return;
    }
    blurActiveElement();
    setInsertOpen(true);
  }, [insertOpen]);

  const toggleMenu = useCallback(
    (kind: 'styles' | 'more' | 'outline') => {
      if (kind !== 'outline') {
        setInsertOpen(false);
        setScanOpen(false);
      }
      setMenu((prev) => (prev === kind ? null : kind));
      syncToolbar();
    },
    [syncToolbar],
  );

  const handleKeyboard = useCallback(() => {
    if (insertOpen || scanOpen || menu) {
      closeOverlays();
      editor.focus();
      return;
    }
    if (editor.isFocused()) {
      blurActiveElement();
      return;
    }
    editor.focus();
  }, [closeOverlays, editor, insertOpen, menu, scanOpen]);

  // -------------------------------------------------------------------------
  // 副作用
  // -------------------------------------------------------------------------

  // 关闭 / 切后台时补一次落盘（移动端切后台很常见）
  useEffect(() => {
    mountedRef.current = true;
    const flush = () => {
      if (document.visibilityState === 'hidden' && dirtyRef.current) saveRef.current();
    };
    document.addEventListener('visibilitychange', flush);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', flush);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (hoverHideTimerRef.current !== null) {
        window.clearTimeout(hoverHideTimerRef.current);
        hoverHideTimerRef.current = null;
      }
      for (const t of highlightTimersRef.current) window.clearTimeout(t);
      highlightTimersRef.current = [];
      if (dirtyRef.current) saveRef.current();
    };
  }, []);

  // 图片长按：开始滚动就取消（触屏滚动时浏览器不保证还会补 pointerup）；卸载时清 timer。
  useEffect(() => {
    window.addEventListener('scroll', clearImagePress, true);
    return () => {
      window.removeEventListener('scroll', clearImagePress, true);
      clearImagePress();
    };
  }, [clearImagePress]);

  // 图片宽度手柄：窗口尺寸变化 / 滚动时重新贴合图片右下角；卸载时清空
  useEffect(() => {
    const onSync = () => syncImageHandle();
    window.addEventListener('resize', onSync);
    window.addEventListener('scroll', onSync, true);
    return () => {
      window.removeEventListener('resize', onSync);
      window.removeEventListener('scroll', onSync, true);
    };
  }, [syncImageHandle]);

  // 任何浮层打开时收起手柄，避免和图片长按面板 / 大图叠在一起
  useEffect(() => {
    if (imageAction || lightbox || menu || insertOpen || scanOpen) {
      activeImageIdRef.current = null;
      setImageHandle(null);
      setResizeLabel(null);
    }
  }, [imageAction, insertOpen, lightbox, menu, scanOpen]);

  // 桌面端卡片页并非模态遮罩，保留侧边栏与顶栏完全可点击；不再设置 sibling inert。

  useEffect(() => {
    return () => {
      restoreFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, []);

  // 外部更新同步（晶体 AI 追加要点 / 标签弹层增删标签）：仅在文档确有外部变更且无未保存手打内容时回流到编辑器，
  // 严格按规范化块对比，绝不因自身自动保存或卡片元信息变动误触发 replaceBlocks 导致光标乱跳。
  const incomingDoc = card?.payload.doc;
  useEffect(() => {
    if (!incomingDoc) return;
    if (incomingDoc === lastSyncedCardDocRef.current) return;
    if (dirtyRef.current) return;
    const incoming = incomingDoc.blocks;
    if (!incoming || incoming.length === 0) return;
    const incomingSerialized = serializeNormalizedBlocks(incoming);
    if (
      lastSavedBlocksRef.current === incomingSerialized ||
      serializeNormalizedBlocks(getBlocks()) === incomingSerialized
    ) {
      lastSyncedCardDocRef.current = incomingDoc;
      lastSavedBlocksRef.current = incomingSerialized;
      return;
    }

    // 记下当前光标所在块，真正发生外部同步后尽力恢复光标，避免跳回文末
    let prevCursorBlockId: string | null = null;
    const wasFocused = editor.isFocused();
    try {
      prevCursorBlockId = editor.getTextCursorPosition().block?.id ?? null;
    } catch {
      prevCursorBlockId = null;
    }

    isApplyingExternalSyncRef.current = true;
    try {
      editor.replaceBlocks(editor.document, incoming as unknown as EditorPartialBlock[]);
      lastSyncedCardDocRef.current = incomingDoc;
      lastSavedBlocksRef.current = serializeNormalizedBlocks(getBlocks());
      setStats(docStats({ version: 1, blocks: getBlocks() }));
      const first = editor.document[0] as Block | undefined;
      if (first && first.type === 'heading') {
        setTitle(blockTextWithMath(first as unknown as RichBlock));
      }
      if (wasFocused && prevCursorBlockId) {
        try {
          if (editor.getBlock(prevCursorBlockId)) {
            editor.setTextCursorPosition(prevCursorBlockId, 'end');
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      // 忽略罕见同步异常，不打断编辑
    } finally {
      isApplyingExternalSyncRef.current = false;
    }
  }, [editor, getBlocks, incomingDoc]);

  // 打开已有文档先停在**阅读态**：不主动聚焦正文，所以一进来没有光标、手机也不弹键盘；
  // 轻点正文内容才聚焦出现光标（BlockNote 原生行为），这就是"点卡片打开 → 点内容才编辑"。
  // 唯一例外是「放大写」的草稿（composerCardId）：用户是从捕获条接着写，必须直接落光标。
  useEffect(() => {
    if (state.ui.composerCardId !== cardId) return;
    const raf = window.requestAnimationFrame(() => editor.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [cardId, editor, state.ui.composerCardId]);

  // 首帧后同步一次工具栏 / 撤销状态，并记下"打开时"的规范化文档快照
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      syncToolbar();
      syncHistory();
      if (!dirtyRef.current && lastSavedBlocksRef.current === null) {
        lastSavedBlocksRef.current = serializeNormalizedBlocks(getBlocks());
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editor, getBlocks, syncHistory, syncToolbar]);

  // 软键盘适配：desktop 恒为 0；移动端把 dock 抬到键盘上方
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const inset = window.innerHeight - (viewport.height + viewport.offsetTop);
      setKeyboardInset(inset > 80 ? Math.round(inset) : 0);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);

  // 内容区底部留白 = dock 实际高度 + 24px（面板展开 / 收起自动跟随）
  useEffect(() => {
    const node = dockRef.current;
    if (!node) return;
    const update = () => setDockHeight(node.getBoundingClientRect().height);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // ⌘S 保存；⌘⇧J 文档内联 AI；Esc 逐层关闭（大图 → 图片菜单 → 菜单 → 内联 AI → 智能识别 → 插入面板 → 编辑器）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // 双编辑器同屏（中央文档 + 右侧对照编辑）时，快捷键仅由当前聚焦的编辑器消费
      const activeEl = document.activeElement;
      const activeEditorRoot =
        activeEl instanceof Element ? activeEl.closest('[data-doc-editor="true"]') : null;
      if (activeEditorRoot && overlayRef.current && activeEditorRoot !== overlayRef.current) {
        return;
      }
      if (isDocSidePeek && (!activeEditorRoot || activeEditorRoot !== overlayRef.current)) {
        return;
      }

      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        setDocFindOpen(true);
        window.setTimeout(() => docFindInputRef.current?.focus(), 20);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'h') {
        event.preventDefault();
        event.stopPropagation();
        setDocFindOpen(true);
        setDocReplaceOpen(true);
        window.setTimeout(() => docFindInputRef.current?.focus(), 20);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key === '/') {
        event.preventDefault();
        event.stopPropagation();
        toggleSourceMode();
        return;
      }
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === 't') {
        event.preventDefault();
        event.stopPropagation();
        toggleTypewriterMode();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        event.stopPropagation();
        openInlineAi();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key === '.') {
        if (toggleEnclosingHeadingFoldRef.current()) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (sourceMode) {
          flushSourceDraftToEditor(sourceDraft);
          actions.issueToast('已从源码保存');
          return;
        }
        const result = saveRef.current();
        if (result === 'empty') actions.reportError('正文为空，没有可保存的内容');
        else actions.issueToast('已保存到本地');
        return;
      }
      if (event.key !== 'Escape') return;
      // 上方有设置 / 搜索 / AI / 标签管理 / 分享等模态浮层时，把 Esc 让给它们
      if (
        companionOverlayOpen ||
        document.querySelector('[aria-modal="true"]:not([data-doc-editor="true"])')
      ) {
        return;
      }
      if (docFindOpen) {
        event.preventDefault();
        setDocFindOpen(false);
        return;
      }
      if (focusMode) {
        event.preventDefault();
        setFocusMode(false);
        return;
      }
      // 图片大图 / 图片菜单是编辑器内部最上层，一次 Esc 只关一层
      if (lightbox) {
        event.preventDefault();
        event.stopPropagation();
        setLightbox(null);
        return;
      }
      if (imageAction) {
        event.preventDefault();
        event.stopPropagation();
        setImageAction(null);
        return;
      }
      // 自绘浮层优先：在**捕获阶段**处理，避免 Escape 先被 BlockNote 内核消费。
      if (menu || scanOpen || insertOpen || inlineAiOpen) {
        event.preventDefault();
        event.stopPropagation();
        setMenu(null);
        setScanOpen(false);
        setInsertOpen(false);
        setInlineAiOpen(false);
        return;
      }
      // BlockNote 自己的浮层（拖拽菜单 / 表格菜单）或行内/块级公式编辑器激活时，Esc 仅交由其自身处理
      if (hasVisibleBlockNoteFloatingUI()) return;
      const evtTarget = event.target instanceof Element ? event.target : null;
      if (
        document.querySelector('[data-inline-math-popover="true"]') ||
        evtTarget?.closest('[data-math-block="true"] textarea') ||
        document.querySelector('[data-math-block="true"] textarea')
      ) {
        return;
      }
      // 桌面伴随栏（peek）下：裸 Esc 不主动关掉右栏编辑器，留给外壳清除多选/浮层；全屏模式才关闭编辑器
      if (peek) return;
      // 编辑器是最内层模态：吃掉这次 Esc，避免白板 / 外壳再响应一次（一次 Esc 关两层）
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [actions, companionOverlayOpen, docFindOpen, flushSourceDraftToEditor, focusMode, handleClose, imageAction, inlineAiOpen, insertOpen, isDocSidePeek, lightbox, menu, openInlineAi, peek, scanOpen, sourceDraft, sourceMode, toggleSourceMode, toggleTypewriterMode]);

  const pdfLocation = useMemo(
    () => mountedLocations.find((loc) => loc.viewType === 'pdf' && loc.page !== null) ?? null,
    [mountedLocations],
  );

  if (!card) return null;

  const saveState: 'saved' | 'editing' | 'saving' | 'error' =
    state.ui.saving === 'error'
      ? 'error'
      : dirty
        ? 'editing'
        : state.ui.saving === 'saving'
          ? 'saving'
          : 'saved';
  const saveLabel = {
    saved: '已保存',
    editing: '编辑中',
    saving: '保存中',
    error: '保存失败',
  }[saveState];
  const saveTone =
    saveState === 'error'
      ? 'bg-rose-500'
      : saveState === 'saved'
        ? 'bg-jade-500'
        : 'bg-amber-400';
  const overlayOpen = insertOpen || scanOpen || inlineAiOpen || menu !== null;
  const showBottomDock =
    !peek ||
    editorFocused ||
    insertOpen ||
    scanOpen ||
    inlineAiOpen ||
    menu === 'styles' ||
    menu === 'more' ||
    state.ui.composerCardId === cardId;
  const contentPaddingBottom = (showBottomDock ? dockHeight : 16) + keyboardInset + 24;
  const compactToolbarHidden = !peek && (!showFormatBar || focusMode);

  const renderDocMoreMenu = () => (
    <div ref={docMoreRef} className="relative shrink-0">
      <button
        type="button"
        onMouseDown={keepEditorSelection}
        onClick={() => {
          setDocMoreOpen((prev) => !prev);
          setStylePopoverOpen(false);
          setMenu(null);
          setInsertOpen(false);
        }}
        aria-label="文档更多操作"
        aria-expanded={docMoreOpen}
        title="页面显示、大纲反链与文档操作"
        className={cn(
          'press grid h-6 w-6 place-items-center rounded-md transition-colors',
          docMoreOpen
            ? 'bg-accent-50 text-accent-700'
            : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-950',
        )}
      >
        <Icon name="more" className="h-3.5 w-3.5" />
      </button>

      {docMoreOpen ? (
        <div
          role="menu"
          className="animate-pop-in absolute right-0 top-full z-50 mt-1.5 w-60 overflow-hidden rounded-xl border border-line bg-surface p-1.5 shadow-popover"
        >
          {/* 1. 页面显示（全局排版移至设置，此处保留专注开关） */}
          <div className="space-y-1.5 rounded-lg bg-paper/65 p-2">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setDocMoreOpen(false);
                actions.openSettingsSection('general');
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
            >
              <Icon name="settings" className="h-3.5 w-3.5 text-ink-400" />
              <span>{t('阅读排版设置…', 'Typography Settings…')}</span>
            </button>

            {!peek ? (
              <div className="flex items-center justify-between px-2 pt-0.5">
                <span className="text-[11.5px] text-ink-700">{t('专注写作模式', 'Focus Mode')}</span>
                <button
                  type="button"
                  onClick={() => {
                    setFocusMode((v) => !v);
                    setDocMoreOpen(false);
                  }}
                  className={cn(
                    'press h-5 rounded-md px-2 text-[11px] font-medium transition-colors',
                    focusMode ? 'bg-accent-50 text-accent-700' : 'bg-paper-deep text-ink-500 hover:text-ink-800',
                  )}
                >
                  {focusMode ? t('已开启', 'On') : t('开启', 'Off')}
                </button>
              </div>
            ) : null}

            <div className="flex items-center justify-between">
              <span className="text-[11.5px] text-ink-700">{t('打字机居中滚动', 'Typewriter Scroll')}</span>
              <button
                type="button"
                onClick={() => {
                  toggleTypewriterMode();
                  setDocMoreOpen(false);
                }}
                className={cn(
                  'press h-5 rounded-md px-2 text-[11px] font-medium transition-colors',
                  typewriterMode ? 'bg-accent-50 text-accent-700' : 'bg-paper-deep text-ink-500 hover:text-ink-800',
                )}
              >
                {typewriterMode ? t('已开启', 'On') : t('开启', 'Off')}
              </button>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[11.5px] text-ink-700">{t('Markdown 源码模式', 'Markdown Source')}</span>
              <button
                type="button"
                onClick={() => {
                  toggleSourceMode();
                  setDocMoreOpen(false);
                }}
                className={cn(
                  'press h-5 rounded-md px-2 text-[11px] font-medium transition-colors',
                  sourceMode ? 'bg-accent-50 text-accent-700' : 'bg-paper-deep text-ink-500 hover:text-ink-800',
                )}
              >
                {sourceMode ? t('退出源码', 'Exit') : t('切换', 'Toggle')}
              </button>
            </div>

            {!peek ? (
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] text-ink-700">{t('顶部格式工具栏', 'Format Toolbar')}</span>
                <button
                  type="button"
                  onClick={() => setShowFormatBar((v) => !v)}
                  className={cn(
                    'press h-5 rounded-md px-2 text-[11px] font-medium transition-colors',
                    showFormatBar ? 'bg-accent-50 text-accent-700' : 'bg-paper-deep text-ink-500 hover:text-ink-800',
                  )}
                >
                  {showFormatBar ? t('显示中', 'Shown') : t('已隐藏', 'Hidden')}
                </button>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => {
                setDocMoreOpen(false);
                actions.openSettingsSection('general');
              }}
              className="flex w-full items-center justify-between rounded-md pt-1 text-[11px] font-medium text-accent-700 hover:underline"
            >
              <span>更多外观与标题默认样式…</span>
              <Icon name="chevronRight" className="h-3 w-3" />
            </button>
          </div>

          <div className="my-1.5 h-px bg-line-soft" />

          {/* 2. 阅读与伴随 */}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              actions.openInfoDock(cardId);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="list" className="h-3.5 w-3.5 text-ink-400" />
            <span>{t('目录与反向链接', 'Outline & Backlinks')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              saveRef.current();
              actions.setEditorMode(peek ? 'full' : 'peek');
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name={peek ? 'expand' : 'columns'} className="h-3.5 w-3.5 text-ink-400" />
            <span>{peek ? '整页展开编辑' : '转为右侧伴随预览'}</span>
          </button>

          <div className="my-1 h-px bg-line-soft" />

          {/* 3. 整理与流转 */}
          {state.db.prefs.enableFlashcardsReview === true ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setDocMoreOpen(false);
                saveRef.current();
                void (async () => {
                  const latestCard = selectCard(state.db, cardId);
                  if (!latestCard || !isNoteCard(latestCard)) return;
                  actions.issueToast('正在从当前笔记提炼记忆卡…');
                  const res = await generateFlashcardsFromCard(
                    latestCard,
                    state.db.prefs.ai ?? DEFAULT_AI_PREFS,
                    { maxCards: 6 },
                  );
                  actions.createFlashcardDeckFromDrafts({
                    title: `${cardLabel(latestCard).slice(0, 20)} · 记忆卡`,
                    cards: res.cards,
                    libraryId: latestCard.libraryId,
                    sourceCardId: latestCard.id,
                    model: res.usedRemote ? (state.db.prefs.ai?.model || 'remote') : 'local-flashcard',
                    openReview: true,
                  });
                })();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-accent-700"
            >
              <Icon name="flip" className="h-3.5 w-3.5 text-jade-600" />
              <span>AI 生成复习抽认卡</span>
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              setHistoryOpen(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="clock" className="h-3.5 w-3.5 text-ink-400" />
            <span>版本历史与对比…</span>
          </button>
          {isModuleEnabled(state.db.prefs, 'note_templates') ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setDocMoreOpen(false);
                  window.dispatchEvent(
                    new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                      detail: { mode: 'insert', targetCardId: cardId, libraryId: card.libraryId, folderId: card.folderId ?? null },
                    }),
                  );
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="layers" className="h-3.5 w-3.5 text-ink-400" />
                <span>插入笔记模板…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setDocMoreOpen(false);
                  saveRef.current();
                  window.dispatchEvent(
                    new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                      detail: { saveFromCardId: cardId },
                    }),
                  );
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="file" className="h-3.5 w-3.5 text-ink-400" />
                <span>存为自定义模板…</span>
              </button>
            </>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              saveRef.current();
              actions.openShare({ cardId });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="share" className="h-3.5 w-3.5 text-ink-400" />
            <span>导出 / 分享 / 打印…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              actions.togglePinCard(cardId);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="pin" className="h-3.5 w-3.5 text-ink-400" />
            <span>{isPinned ? '取消置顶' : '置顶此笔记'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              saveRef.current();
              actions.openMoveLibrary(cardId);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="folderMove" className="h-3.5 w-3.5 text-ink-400" />
            <span>移动主库 / 文件夹…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              saveRef.current();
              actions.openMountView(cardId);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="pinView" className="h-3.5 w-3.5 text-ink-400" />
            <span>挂载到空间视图…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              handleBatchSplitCard('embed');
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="arrowUpRight" className="h-3.5 w-3.5 text-accent-600" />
            <span>按标题拆卡（留内嵌）</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              handleBatchSplitCard('link');
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="link" className="h-3.5 w-3.5 text-ink-400" />
            <span>按标题拆卡（留双链）</span>
          </button>

          <div className="my-1 h-px bg-line-soft" />

          {/* 4. 危险操作 */}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setDocMoreOpen(false);
              if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
                timerRef.current = null;
              }
              dirtyRef.current = false;
              actions.deleteCard(cardId);
              if (isDocSidePeek) actions.closePeekEditor();
              else actions.closeEditor();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
          >
            <Icon name="trash" className="h-3.5 w-3.5" />
            <span>移入回收站</span>
          </button>
        </div>
      ) : null}
    </div>
  );

  return (
    <section
      ref={overlayRef}
      aria-label={peek ? t('伴随式文档编辑器', 'Side-peek Document Editor') : t('文档编辑器', 'Document Editor')}
      data-doc-editor="true"
      onFocusCapture={() => setEditorFocused(true)}
      onBlurCapture={(event) => {
        if (!overlayRef.current?.contains(event.relatedTarget as Node | null)) {
          setEditorFocused(false);
        }
      }}
      className={cn(
        '@container absolute inset-0 flex flex-col overflow-hidden bg-surface',
      )}
    >
      {/* 轻量顶部浮标（默认隐藏重型格式工具栏，保留高频查找 / AI 写作 / 导出 / •••） */}
      {compactToolbarHidden ? (
        <div className="absolute right-4 top-3 z-30 flex items-center gap-0.5 rounded-lg border border-line bg-surface/92 p-0.5 shadow-card backdrop-blur">
          {focusMode ? (
            <button
              type="button"
              onClick={() => setFocusMode(false)}
              title="退出专注写作 (Esc)"
              className="press inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-accent-700 hover:bg-accent-50"
            >
              <Icon name="bookOpen" className="h-3.5 w-3.5" />
              <span>退出专注</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                aria-label="文档内查找与替换 (Ctrl+F / Ctrl+H)"
                title={`文档内查找与替换 (${modShortcut('F')} / ${modShortcut('H')})`}
                onMouseDown={keepEditorSelection}
                onClick={() => {
                  setDocFindOpen((v) => !v);
                  window.setTimeout(() => docFindInputRef.current?.focus(), 20);
                }}
                className={cn(
                  'press grid h-6 w-6 place-items-center rounded-md transition-colors',
                  docFindOpen
                    ? 'bg-accent-50 text-accent-700'
                    : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-950',
                )}
              >
                <Icon name="search" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label={hasTextSelection ? 'AI 改写选中文本' : '文档内联 AI 写作'}
                aria-expanded={inlineAiOpen}
                title={`${hasTextSelection ? 'AI 改写选中文本' : '文档内联 AI 写作'} (${modShiftShortcut('J')})`}
                data-doc-inline-ai-btn="true"
                onMouseDown={keepEditorSelection}
                onClick={openInlineAi}
                className={cn(
                  'press inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors',
                  inlineAiOpen
                    ? 'bg-ink-900 text-white'
                    : 'text-ink-600 hover:bg-black/[0.06] hover:text-accent-700',
                )}
              >
                <Icon name="sparkles" className="h-3.5 w-3.5 shrink-0" />
                <span>{hasTextSelection ? t('改写', 'Rewrite') : t('AI 写作', 'AI Write')}</span>
              </button>
            </>
          )}
          {renderDocMoreMenu()}
        </div>
      ) : null}

      {/* 桌面端页内格式工具栏（默认轻量化隐藏，可在 ••• 内随时展开；查找/AI 激活时自动呈出浮条） */}
      <div
        ref={dockRef}
        className={cn(
          'relative z-30 shrink-0 border-b border-line-soft bg-paper/55',
          compactToolbarHidden && !docFindOpen && !inlineAiOpen && 'hidden',
        )}
      >
        <div className={cn('flex h-9 items-center gap-0.5 px-2 @[420px]:px-2.5', compactToolbarHidden && 'hidden')}>
          {/* 撤销 / 重做 */}
          <button
            type="button"
            aria-label="撤销"
            title={`撤销 (${modShortcut('Z')})`}
            disabled={!historyState.undo}
            onMouseDown={keepEditorSelection}
            onClick={handleUndo}
            className="press grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900 disabled:opacity-30"
          >
            <Icon name="undo" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="重做"
            title={`重做 (${modShiftShortcut('Z')})`}
            disabled={!historyState.redo}
            onMouseDown={keepEditorSelection}
            onClick={handleRedo}
            className="press grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900 disabled:opacity-30"
          >
            <Icon name="redo" className="h-3.5 w-3.5" />
          </button>

          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />

          {/* 插入块菜单 */}
          <div className="relative shrink-0">
            <button
              type="button"
              aria-label="插入内容块"
              title="插入内容块（图片 / 手写 / 表格 / 附件）"
              aria-expanded={insertOpen}
              onMouseDown={keepEditorSelection}
              onClick={toggleInsertPanel}
              className={cn(
                'press inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11.5px] font-medium transition-colors',
                insertOpen
                  ? 'bg-ink-900 text-white'
                  : 'text-ink-600 hover:bg-black/[0.06] hover:text-ink-950',
              )}
            >
              <Icon name="plus" className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[410px]:inline">插入</span>
            </button>

            {insertOpen ? (
              <div className="absolute left-0 top-full z-40 mt-1.5">
                <InsertPanel
                  onPick={runInsertAction}
                  busy={busy}
                  prefs={state.db.prefs}
                  onPickWidget={insertInteractiveWidget}
                  onPickTemplate={insertCustomWidgetTemplate}
                  onOpenStudio={() => {
                    setInsertOpen(false);
                    saveRef.current();
                    actions.openModuleView('custom_card_studio');
                  }}
                />
              </div>
            ) : null}
          </div>

          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />

          {/* 桌面直达行内样式（按容器实际宽度自适应折叠，窄伴随栏与 AI 并排永不溢出裁剪） */}
          <button
            type="button"
            aria-label="加粗"
            title={`加粗 (${modShortcut('B')})`}
            aria-pressed={activeStyles.bold}
            onMouseDown={keepEditorSelection}
            onClick={() => toggleStyle('bold')}
            className={cn(
              'press grid h-6 w-6 shrink-0 place-items-center rounded-md text-[12px] font-bold transition-colors',
              activeStyles.bold
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-600 hover:bg-black/[0.06] hover:text-ink-950',
            )}
          >
            B
          </button>
          <button
            type="button"
            aria-label="斜体"
            title={`斜体 (${modShortcut('I')})`}
            aria-pressed={activeStyles.italic}
            onMouseDown={keepEditorSelection}
            onClick={() => toggleStyle('italic')}
            className={cn(
              'press grid h-6 w-6 shrink-0 place-items-center rounded-md font-serif text-[12.5px] italic transition-colors',
              activeStyles.italic
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-600 hover:bg-black/[0.06] hover:text-ink-950',
            )}
          >
            I
          </button>
          {!peek ? (
            <>
              <button
                type="button"
                aria-label="下划线"
                title={`下划线 (${modShortcut('U')})`}
                aria-pressed={activeStyles.underline}
                onMouseDown={keepEditorSelection}
                onClick={() => toggleStyle('underline')}
                className={cn(
                  'press hidden h-6 w-6 shrink-0 place-items-center rounded-md text-[12px] underline underline-offset-2 transition-colors @[540px]:grid',
                  activeStyles.underline
                    ? 'bg-accent-50 text-accent-700'
                    : 'text-ink-600 hover:bg-black/[0.06] hover:text-ink-950',
                )}
              >
                U
              </button>
              <button
                type="button"
                aria-label="删除线"
                title="删除线"
                aria-pressed={activeStyles.strike}
                onMouseDown={keepEditorSelection}
                onClick={() => toggleStyle('strike')}
                className={cn(
                  'press hidden h-6 w-6 shrink-0 place-items-center rounded-md text-[12px] line-through transition-colors @[540px]:grid',
                  activeStyles.strike
                    ? 'bg-accent-50 text-accent-700'
                    : 'text-ink-600 hover:bg-black/[0.06] hover:text-ink-950',
                )}
              >
                S
              </button>
            </>
          ) : null}
          <button
            type="button"
            aria-label="行内代码"
            title="行内代码"
            aria-pressed={activeStyles.code}
            onMouseDown={keepEditorSelection}
            onClick={() => toggleStyle('code')}
            className={cn(
              'press grid h-6 w-6 shrink-0 place-items-center rounded-md font-mono text-[10.5px] transition-colors',
              activeStyles.code
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-600 hover:bg-black/[0.06] hover:text-ink-950',
            )}
          >
            {'</>'}
          </button>

          <span className="mx-0.5 hidden h-3.5 w-px shrink-0 bg-line @[420px]:block" aria-hidden="true" />

          {/* 列表与待办（极窄伴随栏收进「格式」下拉，避免挤掉右侧工具） */}
          <button
            type="button"
            aria-label="无序列表"
            title="无序列表"
            aria-pressed={blockType === 'bulletListItem'}
            onMouseDown={keepEditorSelection}
            onClick={() => toggleListType('bulletListItem')}
            className={cn(
              'press hidden h-6 w-6 shrink-0 place-items-center rounded-md transition-colors @[420px]:grid',
              blockType === 'bulletListItem'
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
            )}
          >
            <Icon name="list" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="待办清单"
            title="待办清单"
            aria-pressed={blockType === 'checkListItem'}
            onMouseDown={keepEditorSelection}
            onClick={() => toggleListType('checkListItem')}
            className={cn(
              'press hidden h-6 w-6 shrink-0 place-items-center rounded-md transition-colors @[420px]:grid',
              blockType === 'checkListItem'
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
            )}
          >
            <Icon name="todo" className="h-3.5 w-3.5" />
          </button>

          {/* 块格式下拉（含样式补充 + H1/H2/H3 / 引用 / 代码块 / 复制 Markdown） */}
          <div className="relative shrink-0">
            <button
              type="button"
              aria-label="块级格式与更多"
              title="标题 / 段落 / 下划线 / 删除线 / 块级格式"
              aria-expanded={menu === 'more'}
              aria-haspopup="menu"
              onMouseDown={keepEditorSelection}
              onClick={() => toggleMenu('more')}
              className={cn(
                'press inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md px-1.5 text-[11.5px] font-medium transition-colors',
                menu === 'more'
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
              )}
            >
              <span>格式</span>
              <Icon name="chevronDown" className="h-3 w-3 shrink-0 opacity-70" />
            </button>

            {menu === 'more' ? (
              <div
                role="menu"
                aria-label="块级格式"
                className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-[268px] overflow-hidden rounded-xl border border-line bg-surface shadow-popover"
              >
                <div className="flex items-center gap-1 border-b border-line-soft px-2 py-1.5">
                  {STYLE_CHIPS.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={activeStyles[chip.key]}
                      onMouseDown={keepEditorSelection}
                      onClick={() => toggleStyle(chip.key)}
                      className={cn(
                        'press flex h-6 flex-1 items-center justify-center rounded px-1 text-[11.5px]',
                        chip.className,
                        activeStyles[chip.key]
                          ? 'bg-accent-50 text-accent-700'
                          : 'text-ink-600 hover:bg-paper-deep',
                      )}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-0.5 p-1.5">
                  {MORE_ITEMS.map((item) => {
                    const active = Boolean(item.blockType) && blockType === item.blockType;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="menuitem"
                        onMouseDown={keepEditorSelection}
                        onClick={() => handleMoreAction(item.key)}
                        className={cn(
                          'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px]',
                          active
                            ? 'bg-accent-50 font-medium text-accent-700'
                            : 'text-ink-700 hover:bg-paper-deep hover:text-ink-950',
                        )}
                      >
                        <Icon name={item.icon} className="h-3.5 w-3.5 shrink-0 text-ink-400" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="space-y-0.5 border-t border-line-soft p-1">
                  <button
                    type="button"
                    role="menuitem"
                    onMouseDown={keepEditorSelection}
                    onClick={() => handleMoreAction('copy-markdown')}
                    className="press flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="copy" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
                    <span>复制为 Markdown</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* 右侧：文档内查找 + AI 写作 + 文档更多菜单（方案 A） */}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {saveState !== 'saved' ? (
              <span
                title={saveLabel}
                className="mr-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] text-ink-400"
              >
                <span className={cn('h-1.5 w-1.5 rounded-full transition-colors', saveTone)} aria-hidden="true" />
                <span className={cn('hidden @[620px]:inline', saveState === 'error' && 'font-medium text-rose-600')}>
                  {saveLabel}
                </span>
              </span>
            ) : null}
            <button
              type="button"
              aria-label="文档内查找与替换 (Ctrl+F / Ctrl+H)"
              title={`文档内查找与替换 (${modShortcut('F')} / ${modShortcut('H')})`}
              onMouseDown={keepEditorSelection}
              onClick={() => {
                setDocFindOpen((v) => !v);
                window.setTimeout(() => docFindInputRef.current?.focus(), 20);
              }}
              className={cn(
                'press grid h-6 w-6 place-items-center rounded-md transition-colors',
                docFindOpen
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-ink-400 hover:bg-black/[0.06] hover:text-ink-800',
              )}
            >
              <Icon name="search" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={hasTextSelection ? 'AI 改写选中文本' : '文档内联 AI 写作'}
              aria-expanded={inlineAiOpen}
              title={`${hasTextSelection ? 'AI 改写选中文本' : '文档内联 AI 写作'} (${modShiftShortcut('J')})`}
              data-doc-inline-ai-btn="true"
              onMouseDown={keepEditorSelection}
              onClick={openInlineAi}
              className={cn(
                'press inline-flex h-6 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 @[460px]:px-2 text-[11.5px] font-medium transition-colors',
                inlineAiOpen
                  ? 'bg-ink-900 text-white hover:bg-ink-800'
                  : hasTextSelection
                    ? 'bg-accent-50 font-semibold text-accent-700 ring-1 ring-accent-200 hover:bg-accent-100'
                    : 'text-ink-600 hover:bg-black/[0.06] hover:text-accent-700',
              )}
            >
              <Icon name="sparkles" className="h-3.5 w-3.5 shrink-0" />
              <span>{hasTextSelection ? t('改写', 'Rewrite') : peek ? 'AI' : <><span className="@[500px]:hidden">AI</span><span className="hidden @[500px]:inline">{t('AI 写作', 'AI Write')}</span></>}</span>
            </button>
            {!compactToolbarHidden ? renderDocMoreMenu() : null}
          </div>
        </div>

        {/* 文档内查找与替换浮条（Ctrl/⌘+F、Ctrl/⌘+H） */}
        {docFindOpen ? (
          <div className="border-t border-line-soft bg-paper/95 px-4 py-1.5 text-[12px]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDocReplaceOpen((v) => !v)}
                aria-label="展开替换"
                title="展开 / 收起替换栏"
                className="press grid h-6 w-5 shrink-0 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
              >
                <Icon name={docReplaceOpen ? 'chevronDown' : 'chevronRight'} className="h-3.5 w-3.5" />
              </button>
              <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
              <input
                ref={docFindInputRef}
                value={docFindQuery}
                onChange={(e) => {
                  setDocFindQuery(e.target.value);
                  setDocFindIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    jumpToDocFindMatch(e.shiftKey ? docFindIdx - 1 : docFindIdx + 1);
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setDocFindOpen(false);
                  }
                }}
                placeholder="在当前卡片中查找（Enter 跳下一处）…"
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink-900 outline-none placeholder:text-ink-400"
              />
              <button
                type="button"
                title="区分大小写"
                onClick={() => {
                  setDocFindCaseSensitive((v) => !v);
                  setDocFindIdx(0);
                }}
                className={cn(
                  'press h-5 rounded px-1.5 font-mono text-[10.5px] font-semibold transition-colors',
                  docFindCaseSensitive
                    ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-200'
                    : 'text-ink-400 hover:bg-black/[0.06] hover:text-ink-800',
                )}
              >
                Aa
              </button>
              <button
                type="button"
                title="使用正则表达式"
                onClick={() => {
                  setDocFindRegex((v) => !v);
                  setDocFindIdx(0);
                }}
                className={cn(
                  'press h-5 rounded px-1.5 font-mono text-[10.5px] font-semibold transition-colors',
                  docFindRegex
                    ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-200'
                    : 'text-ink-400 hover:bg-black/[0.06] hover:text-ink-800',
                )}
              >
                .*
              </button>
              {docFindQuery ? (
                <span className={cn('shrink-0 font-mono text-[11px] tabular-nums', docFindResult.error ? 'text-rose-600' : 'text-ink-400')}>
                  {docFindResult.error
                    ? '正则有误'
                    : docFindMatches.length > 0
                      ? `${Math.min(docFindIdx + 1, docFindMatches.length)}/${docFindMatches.length}`
                      : '0 匹配'}
                </span>
              ) : null}
              <button
                type="button"
                disabled={docFindMatches.length === 0}
                onClick={() => jumpToDocFindMatch(docFindIdx - 1)}
                aria-label="上一处匹配"
                className="press grid h-6 w-6 place-items-center rounded text-ink-600 hover:bg-black/[0.06] disabled:opacity-30"
              >
                <Icon name="chevronLeft" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={docFindMatches.length === 0}
                onClick={() => jumpToDocFindMatch(docFindIdx + 1)}
                aria-label="下一处匹配"
                className="press grid h-6 w-6 place-items-center rounded text-ink-600 hover:bg-black/[0.06] disabled:opacity-30"
              >
                <Icon name="chevronRight" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setDocFindOpen(false)}
                aria-label="关闭文档内查找"
                className="press grid h-6 w-6 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            </div>
            {docReplaceOpen ? (
              <div className="mt-1.5 flex items-center gap-1.5 pl-6">
                <Icon name="swap" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
                <input
                  value={docReplaceValue}
                  onChange={(e) => setDocReplaceValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleDocReplace(e.shiftKey);
                    } else if (e.key === 'Escape') {
                      e.stopPropagation();
                      setDocFindOpen(false);
                    }
                  }}
                  placeholder="替换为…（Enter 替换当前，Shift+Enter 全部替换）"
                  className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-0.5 text-[12px] text-ink-900 outline-none focus:border-accent-500"
                />
                <button
                  type="button"
                  disabled={docFindMatches.length === 0 || Boolean(docFindResult.error)}
                  onClick={() => handleDocReplace(false)}
                  className="press h-6 shrink-0 rounded-md border border-line bg-surface px-2 text-[11px] font-medium text-ink-700 hover:border-accent-400 hover:text-accent-700 disabled:opacity-40"
                >
                  替换
                </button>
                <button
                  type="button"
                  disabled={docFindMatches.length === 0 || Boolean(docFindResult.error)}
                  onClick={() => handleDocReplace(true)}
                  className="press h-6 shrink-0 rounded-md bg-ink-900 px-2 text-[11px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                >
                  全部替换
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 文档内联 AI 写作条（紧贴顶部工具栏下方展开） */}
        {inlineAiOpen ? (
          <InlineAiBar
            mode={inlineAiSelectedText.trim() ? 'selection' : 'document'}
            docTitle={title}
            docMarkdown={markdownFromBlocks(getBlocks())}
            selectedText={inlineAiSelectedText}
            settings={state.db.prefs.ai ?? DEFAULT_AI_PREFS}
            onReplaceSelection={handleInlineAiReplace}
            onInsertAtCursor={handleInlineAiInsertCursor}
            onAppendToEnd={handleInlineAiAppendEnd}
            onOpenFullChat={() => {
              setInlineAiOpen(false);
              saveRef.current();
              actions.openAiSheet({ scope: 'current' });
            }}
            onOpenSettings={() => {
              setInlineAiOpen(false);
              saveRef.current();
              actions.openSettings();
            }}
            onClose={() => {
              setInlineAiOpen(false);
              window.requestAnimationFrame(() => editor.focus());
            }}
          />
        ) : null}

        {scanOpen ? (
          <ScanPanel
            value={scanText}
            onChange={setScanText}
            onCancel={() => {
              setScanOpen(false);
              window.requestAnimationFrame(() => editor.focus());
            }}
            onInsert={insertSmartText}
          />
        ) : null}
      </div>

      {overlayOpen ? (
        <button
          type="button"
          aria-label="关闭面板"
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={closeOverlays}
          className="absolute inset-0 z-20 cursor-default"
        />
      ) : null}

      {/* 白纸滚动区：max-w 720，桌面流畅滚动；支持 Markdown 源码模式与打字机居中模式 */}
      <div
        ref={scrollContainerRef}
        className={cn(
          'min-h-0 flex-1 overflow-y-auto',
          typewriterMode && !sourceMode ? 'pb-[42vh]' : 'pb-16',
          focusMode && typewriterMode && !sourceMode && 'lumir-typewriter-focus',
        )}
        onScroll={syncImageHandle}
        onPointerDown={handleEditorPointerDown}
        onPointerMove={handleEditorPointerMove}
        onPointerUp={handleEditorPointerEnd}
        onPointerCancel={handleEditorPointerEnd}
        onPointerLeave={handleEditorPointerEnd}
        onContextMenu={handleEditorContextMenu}
        onClickCapture={handleEditorClickCapture}
        onDoubleClick={handleEditorDoubleClick}
      >
        {sourceMode ? (
          <div
            style={peek ? undefined : { maxWidth: 'var(--lumir-reading-max-w, 780px)' }}
            className={cn('mx-auto flex h-full w-full flex-col gap-2.5', peek ? 'px-5 pt-4' : 'px-10 pt-14')}
          >
            <div className="flex items-center justify-between rounded-lg border border-accent-200 bg-accent-50/60 px-3 py-1.5 text-[11.5px] text-accent-800">
              <span>{t(`Markdown 源码模式 · 按 ${modShortcut('/')} 或点击右侧按钮返回所见即所得`, `Markdown Source · Press ${modShortcut('/')} or click Apply to return`)}</span>
              <button
                type="button"
                onClick={toggleSourceMode}
                className="press rounded-md bg-accent-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-accent-700"
              >
                {t('应用并返回', 'Apply & Return')}
              </button>
            </div>
            <textarea
              value={sourceDraft}
              onChange={(e) => setSourceDraft(e.target.value)}
              spellCheck={false}
              aria-label="Markdown 源码编辑器"
              className="min-h-[60vh] flex-1 resize-none rounded-xl border border-line bg-surface p-4 font-mono text-[13.5px] leading-7 text-ink-900 outline-none focus:border-accent-500"
            />
          </div>
        ) : (
        <div
          style={peek ? undefined : { maxWidth: 'var(--lumir-reading-max-w, 740px)' }}
          className={cn(
            'mx-auto w-full transition-[max-width] duration-200',
            peek ? 'max-w-[720px] px-6 pt-5' : 'px-10 pt-8',
          )}
        >
          {/* Notion 风格页面封面（已设置时展示） */}
          <DocPageCover card={card} compact={peek} />

          {/* Notion 风格自适应多行大标题（含图标/封面/属性悬停条与公式非编辑态 KaTeX 渲染） */}
          <div className="group/title relative">
            <DocPageMetaActions
              card={card}
              library={homeLibrary}
              showProps={showPropsPanel}
              onToggleProps={() => setShowPropsPanel((v) => !v)}
              extraActions={
                !peek ? (
                  <div ref={stylePopoverRef} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setStylePopoverOpen((prev) => !prev);
                        setDocMoreOpen(false);
                      }}
                      aria-expanded={stylePopoverOpen}
                      title="就地调整本篇标题对齐与墨色"
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition hover:bg-paper-deep hover:text-ink-800',
                        stylePopoverOpen ? 'bg-accent-50 text-accent-700' : 'text-ink-400',
                      )}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: titleColorObj.swatch }}
                      />
                      <span>样式</span>
                    </button>

                    {stylePopoverOpen ? (
                      <div className="animate-pop-in absolute left-0 top-full z-50 mt-1.5 w-56 space-y-3 rounded-xl border border-line bg-surface p-3 text-[12px] shadow-popover">
                        <div>
                          <p className="mb-1.5 text-[11px] font-medium text-ink-400">本篇标题对齐</p>
                          <div className="grid grid-cols-2 gap-1 rounded-lg bg-paper-deep p-0.5">
                            {(
                              [
                                { id: 'left', label: '左对齐' },
                                { id: 'center', label: '居中' },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => actions.setCardTitleStyle(cardId, { titleAlign: opt.id })}
                                className={cn(
                                  'h-[26px] rounded-md transition-colors',
                                  effectiveTitleAlign === opt.id
                                    ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                                    : 'text-ink-500 hover:text-ink-800',
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div>
                          <p className="mb-1.5 text-[11px] font-medium text-ink-400">本篇标题墨色</p>
                          <div className="flex items-center justify-between gap-1.5 px-0.5">
                            {DOC_TITLE_COLOR_META.map((col) => (
                              <button
                                key={col.id}
                                type="button"
                                title={col.label}
                                aria-label={`标题颜色：${col.label}`}
                                onClick={() => actions.setCardTitleStyle(cardId, { titleColor: col.id })}
                                style={{ backgroundColor: col.swatch }}
                                className={cn(
                                  'h-6 w-6 rounded-full transition-transform hover:scale-110',
                                  titleColorId === col.id && 'ring-2 ring-accent-500 ring-offset-2 ring-offset-surface',
                                )}
                              />
                            ))}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setStylePopoverOpen(false);
                            actions.openSettingsSection('general');
                          }}
                          className="flex w-full items-center justify-between border-t border-line-soft pt-2 text-[11px] font-medium text-ink-500 hover:text-accent-700"
                        >
                          <span>全局默认标题样式</span>
                          <Icon name="chevronRight" className="h-3 w-3" />
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null
              }
            />
            {!titleEditing && hasMathSyntax(title) ? (
              <div
                role="button"
                tabIndex={0}
                title="点击编辑标题（含数学公式）"
                data-doc-title="true"
                data-title-color={titleColorId}
                onClick={() => {
                  setTitleEditing(true);
                  window.requestAnimationFrame(() => titleRef.current?.focus());
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setTitleEditing(true);
                    window.requestAnimationFrame(() => titleRef.current?.focus());
                  }
                }}
                style={
                  titleColorId === 'default' && globalColorfulHeadings
                    ? { color: 'var(--lumir-heading-c1)' }
                    : undefined
                }
                className={cn(
                  'block w-full cursor-text break-words font-bold tracking-[-0.022em]',
                  titleColorId === 'default' && globalColorfulHeadings ? '' : titleColorObj.className,
                  !peek && isTitleCentered && 'text-center',
                  peek
                    ? 'mb-1.5 text-[length:var(--lumir-doc-title-peek-size,20px)] leading-[1.35]'
                    : 'mb-2.5 text-[length:var(--lumir-doc-title-size,28px)] leading-[1.3]',
                )}
              >
                {renderMathPlainText(title, `doc_title_${cardId}`)}
              </div>
            ) : (
              <textarea
                ref={titleRef}
                rows={1}
                value={title}
                onFocus={() => setTitleEditing(true)}
                onBlur={() => setTitleEditing(false)}
                onChange={(event) => handleTitleChange(event.target.value.replace(/\r?\n/g, ' '))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    setTitleEditing(false);
                    focusBodyFromTitle();
                  }
                }}
                placeholder="无标题"
                aria-label="卡片标题（文档一级标题）"
                autoComplete="off"
                data-doc-title="true"
                data-title-color={titleColorId}
                style={
                  titleColorId === 'default' && globalColorfulHeadings
                    ? { color: 'var(--lumir-heading-c1)' }
                    : undefined
                }
                className={cn(
                  'block w-full resize-none overflow-hidden border-0 bg-transparent p-0 font-bold tracking-[-0.022em] placeholder:text-ink-300 focus:outline-none',
                  titleColorId === 'default' && globalColorfulHeadings ? '' : titleColorObj.className,
                  !peek && isTitleCentered && 'text-center',
                  peek
                    ? 'mb-1.5 text-[length:var(--lumir-doc-title-peek-size,20px)] leading-[1.35]'
                    : 'mb-2.5 text-[length:var(--lumir-doc-title-size,28px)] leading-[1.3]',
                )}
              />
            )}
          </div>

          {/* Notion 级结构化页面属性与 Obsidian 别名面板 */}
          {(!focusMode || peek) && showPropsPanel ? (
            <DocPropertiesPanel card={card} library={homeLibrary} />
          ) : null}

          {/* 极淡单行微元信息（专注写作模式自动隐藏；点击视图/反链统一在右侧伴随栏查看） */}
          {!focusMode || peek ? (
          <div
            className={cn(
              'mb-4 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-micro text-ink-400 animate-fade-slide',
              !peek && isTitleCentered && 'justify-center',
            )}
          >
            {!peek ? (
              <>
                <button
                  type="button"
                  onClick={(event) => {
                    saveRef.current();
                    const rect = event.currentTarget.getBoundingClientRect();
                    actions.openLibraryPopover(cardId, rect.left, rect.bottom + 6);
                  }}
                  title="点击切换主库或文件夹归属"
                  className="press inline-flex h-5 max-w-[160px] items-center gap-1 rounded px-1 text-micro font-medium text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
                >
                  <span aria-hidden="true" className="shrink-0">
                    {homeLibrary?.isSystem ? '📥' : (homeLibrary?.icon ?? '📥')}
                  </span>
                  <span className="truncate">
                    {homeLibrary?.isSystem ? '收集箱' : (homeLibrary?.title ?? '收集箱')}
                  </span>
                  <Icon name="chevronDown" className="h-2.5 w-2.5 shrink-0 opacity-55" />
                </button>
                <span aria-hidden="true" className="text-ink-200">
                  ·
                </span>
              </>
            ) : null}
            <span
              className="shrink-0 font-mono tabular-nums"
              title={fullTimeLabel}
              data-doc-created="true"
            >
              {createdIsEdited ? `创建于 ${createdLabel}` : `创建 ${createdLabel}`}
            </span>
            {createdIsEdited ? null : (
              <>
                <span aria-hidden="true" className="text-ink-200">
                  ·
                </span>
                <span
                  className="shrink-0 font-mono tabular-nums"
                  title={fullTimeLabel}
                  data-doc-updated="true"
                >
                  修改 {editedLabel}
                </span>
              </>
            )}
            <span aria-hidden="true" className="text-ink-200">
              ·
            </span>
            <span className="shrink-0 font-mono tabular-nums">
              {stats.chars} 字
              {stats.readingMinutes > 0 ? ` · 约 ${stats.readingMinutes} 分钟` : ''}
            </span>
            {peek ? (
              <>
                <span aria-hidden="true" className="text-ink-200">
                  ·
                </span>
                <button
                  type="button"
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    actions.openLibraryPopover(cardId, rect.left, rect.bottom + 6);
                  }}
                  aria-label={`切换主库，当前主库：${homeLibrary?.isSystem ? '收集箱' : (homeLibrary?.title ?? '收集箱')}`}
                  title="点击切换这张卡的主库或文件夹归属"
                  className="press inline-flex h-6 min-w-0 max-w-[160px] items-center gap-1 rounded-md px-1 text-micro font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
                >
                  <span aria-hidden="true" className="shrink-0">
                    {homeLibrary?.isSystem ? '📥' : (homeLibrary?.icon ?? '📥')}
                  </span>
                  <span className="truncate">
                    {homeLibrary?.isSystem ? '收集箱' : (homeLibrary?.title ?? '收集箱')}
                  </span>
                  <Icon name="chevronDown" className="h-3 w-3 shrink-0 opacity-60" />
                </button>
              </>
            ) : null}
            {mountedLocations.length > 0 ? (
              <>
                <span aria-hidden="true" className="text-ink-200">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => actions.openInfoDock(cardId)}
                  title={mountedLocations
                    .map((location) =>
                      `${location.libraryTitle} · ${location.viewTitle}${location.page ? ` (P.${location.page})` : ''}`,
                    )
                    .join('\n')}
                  className="press min-w-0 truncate rounded px-1 py-0.5 text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-accent-700"
                >
                  在 {mountedLocations.length} 个视图里
                </button>
              </>
            ) : null}
            <span aria-hidden="true" className="text-ink-200">
              ·
            </span>
            <button
              type="button"
              onClick={() => actions.openInfoDock(cardId)}
              aria-pressed={!peek && state.ui.desktopRightDock === 'info'}
              title="在右侧伴随栏查看反向链接与目录"
              className={cn(
                'press inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 transition-colors',
                !peek && state.ui.desktopRightDock === 'info'
                  ? 'bg-accent-50 font-medium text-accent-700'
                  : 'text-ink-400 hover:bg-black/[0.05] hover:text-ink-800',
              )}
            >
              <Icon name="link" className="h-3 w-3 shrink-0 opacity-80" />
              <span>{t('反向链接', 'Backlinks')}</span>
              {backlinkCount > 0 ? (
                <span className="font-mono text-[10px] tabular-nums opacity-80">{backlinkCount}</span>
              ) : null}
            </button>
            {pdfLocation ? (
              <button
                type="button"
                onClick={() => {
                  saveRef.current();
                  actions.openView(pdfLocation.viewId, {
                    pdfPage: pdfLocation.page,
                    highlightCardId: cardId,
                  });
                }}
                title={`跳回「${pdfLocation.viewTitle}」第 ${pdfLocation.page} 页原文位置`}
                className="press inline-flex h-5 shrink-0 items-center gap-1 rounded-md border border-rose-200/90 bg-rose-50/85 px-1.5 font-mono text-[10.5px] font-semibold text-rose-700 hover:bg-rose-100"
              >
                <Icon name="pdf" className="h-3 w-3 shrink-0" />
                <span className="max-w-[120px] truncate font-sans font-medium">{pdfLocation.viewTitle}</span>
                <span>P.{pdfLocation.page}</span>
              </button>
            ) : null}
            {peek ? (
              <div className="relative ml-auto flex items-center gap-0.5">
                {saveState === 'error' || saveState === 'saving' ? (
                  <span
                    className={cn(
                      'mr-1 inline-flex items-center gap-1 text-[11px]',
                      saveState === 'error' ? 'font-medium text-rose-600' : 'text-ink-400',
                    )}
                  >
                    <span className={cn('h-1.5 w-1.5 rounded-full', saveTone)} />
                    <span>{saveLabel}</span>
                  </span>
                ) : null}
                {stats.outline.length > 0 ? (
                  <button
                    type="button"
                    aria-label="文档目录"
                    aria-expanded={menu === 'outline'}
                    onClick={() => toggleMenu('outline')}
                    title="文档目录"
                    className={cn(
                      'press grid h-6 w-6 place-items-center rounded-md text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800',
                      menu === 'outline' && 'bg-accent-50 text-accent-700',
                    )}
                  >
                    <Icon name="list" className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {menu === 'outline' ? (
                  <div
                    role="menu"
                    aria-label="文档目录"
                    className="absolute right-0 top-full z-40 mt-1.5 flex max-h-[52vh] w-[260px] animate-pop-in flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-float"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-line-soft px-3 py-2">
                      <span className="text-caption font-semibold text-ink-700">文档目录</span>
                      <div className="flex items-center gap-1">
                        {headingTargets.length > 0 ? (
                          <>
                            {collapsedHeadingCounts.size < headingTargets.length ? (
                              <button
                                type="button"
                                onMouseDown={keepEditorSelection}
                                onClick={collapseAllHeadings}
                                className="press rounded px-1.5 py-0.5 text-[11px] font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
                              >
                                全部折叠
                              </button>
                            ) : null}
                            {collapsedHeadingCounts.size > 0 ? (
                              <button
                                type="button"
                                onMouseDown={keepEditorSelection}
                                onClick={expandAllHeadings}
                                className="press rounded px-1.5 py-0.5 text-[11px] font-medium text-accent-600 hover:bg-accent-50"
                              >
                                全部展开
                              </button>
                            ) : null}
                          </>
                        ) : null}
                        <button
                          type="button"
                          aria-label="关闭目录"
                          onClick={() => setMenu(null)}
                          className="press rounded-md p-0.5 text-ink-400 hover:bg-black/[0.05] hover:text-ink-700"
                        >
                          <Icon name="close" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="no-scrollbar overflow-y-auto p-1">
                      {stats.outline.map((item, index) => {
                        const isFolded = Boolean(item.id && collapsedHeadingIds.has(item.id));
                        return (
                          <button
                            key={item.id ?? index}
                            type="button"
                            role="menuitem"
                            disabled={!item.id}
                            onClick={() => jumpToHeading(item.id)}
                            style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
                            className="flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-caption text-ink-600 hover:bg-paper-deep hover:text-ink-900 disabled:opacity-50"
                          >
                            {item.kind === 'section' ? (
                              <Icon name="layers" className="h-3 w-3 shrink-0 text-accent-500" />
                            ) : (
                              <span className="font-mono text-micro text-ink-300">H{item.level}</span>
                            )}
                            <span className="min-w-0 flex-1 truncate">{item.text}</span>
                            {isFolded ? (
                              <span className="shrink-0 rounded bg-accent-50 px-1 py-0.5 font-mono text-[9.5px] text-accent-600">
                                已折
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          ) : null}

          {/* 顶部克制分隔线：居中标题时呈现精致短线对称，左对齐时呈现全宽细线 */}
          {!peek && isTitleCentered ? (
            <div className="mx-auto mb-6 h-px w-12 bg-line-strong" />
          ) : (
            <div className={cn(peek ? 'mb-3' : 'mb-5 border-b border-line-soft')} />
          )}

          <div
            ref={editorPaperRef}
            data-editor-paper={cardId}
            data-editor-paper-scope={paperScopeId}
            onMouseMove={handlePaperMouseMove}
            onMouseLeave={scheduleHoverHide}
            className="relative"
          >
            <style ref={foldStyleRef} data-heading-fold-style="true" />
            {headingAnchors.map((anchor) => (
              <button
                key={`fold-${anchor.blockId}`}
                type="button"
                data-heading-fold-toggle={anchor.blockId}
                aria-label={anchor.collapsed ? '展开章节' : '折叠章节'}
                aria-expanded={!anchor.collapsed}
                title={
                  anchor.collapsed
                    ? `点击展开章节（已折叠 ${anchor.bodyCount} 块；Alt+点击全部展开；${modShortcut('.')}）`
                    : anchor.bodyCount > 0
                      ? `点击折叠章节（${anchor.bodyCount} 块；Alt+点击全部折叠；${modShortcut('.')}）`
                      : '点击折叠此标题（当前下方暂无正文）'
                }
                style={{ left: anchor.left, top: anchor.top }}
                onMouseDown={keepEditorSelection}
                onClick={(event) => toggleHeadingOrAll(anchor.blockId, event.altKey)}
                className={cn(
                  'press absolute z-20 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-md transition-all',
                  anchor.collapsed
                    ? 'bg-accent-50 text-accent-600 opacity-100 hover:bg-accent-100 hover:text-accent-700'
                    : anchor.bodyCount > 0
                      ? 'text-ink-400 opacity-75 hover:bg-black/[0.06] hover:text-ink-900 hover:opacity-100'
                      : 'text-ink-300 opacity-35 hover:bg-black/[0.05] hover:text-ink-600 hover:opacity-85',
                )}
              >
                <Icon
                  name="chevronDown"
                  className={cn(
                    'h-3.5 w-3.5 shrink-0 transition-transform duration-150',
                    anchor.collapsed && '-rotate-90',
                  )}
                />
              </button>
            ))}
            {headingAnchors
              .filter((anchor) => anchor.collapsed && anchor.blockId !== hoveredHeading?.blockId)
              .map((anchor) => (
                <button
                  key={`badge-${anchor.blockId}`}
                  type="button"
                  data-heading-collapsed-badge={anchor.blockId}
                  style={{ top: anchor.top }}
                  onMouseDown={keepEditorSelection}
                  onClick={() => toggleHeadingCollapsed(anchor.blockId)}
                  title="点击展开已折叠的章节内容"
                  className="press absolute right-0 z-20 inline-flex -translate-y-1/2 items-center gap-1 rounded-full border border-accent-200 bg-accent-50/95 px-2 py-0.5 font-mono text-[10.5px] font-medium text-accent-700 shadow-hairline hover:bg-accent-100"
                >
                  <Icon name="chevronRight" className="h-3 w-3 shrink-0" />
                  <span>{anchor.bodyCount > 0 ? `已折叠 ${anchor.bodyCount} 块` : '已折叠'}</span>
                </button>
              ))}
            {(() => {
              if (!hoveredHeading) return null;
              const range = getHeadingSectionRange(getBlocks(), hoveredHeading.blockId);
              if (!range) return null;
              return (
                <HeadingSectionRail
                  blockId={hoveredHeading.blockId}
                  level={range.level}
                  collapsed={collapsedHeadingIds.has(hoveredHeading.blockId)}
                  bodyCount={range.bodyBlockIds.length}
                  top={hoveredHeading.top}
                  onMouseEnter={cancelHoverHide}
                  onMouseLeave={scheduleHoverHide}
                  onToggleCollapse={() => toggleHeadingCollapsed(hoveredHeading.blockId)}
                  onCopyRef={() => {
                    void copySectionRef(hoveredHeading.blockId, range.title);
                  }}
                  onExtract={(mode) => extractSectionFromEditor(hoveredHeading.blockId, mode)}
                />
              );
            })()}
          <SectionEditorContext.Provider value={sectionEditorActions}>
          <BlockNoteView
            editor={editor}
            theme={THEME}
            formattingToolbar={false}
            linkToolbar={false}
            slashMenu={false}
            filePanel={false}
            sideMenu
            tableHandles
            onChange={handleChange}
            onSelectionChange={handleSelectionChange}
            className="crystal-editor"
            data-testid="doc-editor"
          >
            {/* Notion 级 `/` 斜杠命令菜单：一键插入常用块、智能模板与内联 AI */}
            <SuggestionMenuController
              triggerCharacter="/"
              floatingUIOptions={SUGGESTION_FLOATING_OPTIONS}
              getItems={async (query): Promise<DefaultReactSuggestionItem[]> => {
                const q = query.trim().toLowerCase();
                const insertAfter = (blocks: EditorPartialBlock[]) => {
                  const pos = editor.getTextCursorPosition();
                  if (isBlankParagraph(pos.block) && blocks.length > 0) {
                    editor.replaceBlocks([pos.block], blocks as never);
                  } else {
                    editor.insertBlocks(blocks as never, pos.block, 'after');
                  }
                  scheduleSave();
                };
                const replaceCurrent = (type: string, props?: Record<string, unknown>, content?: string) => {
                  const pos = editor.getTextCursorPosition();
                  editor.updateBlock(pos.block, {
                    type,
                    ...(props ? { props } : {}),
                    ...(content !== undefined ? { content } : {}),
                  } as never);
                  scheduleSave();
                };
                const today = todayKey();
                const allItems: Array<DefaultReactSuggestionItem & { kw: string }> = [
                  {
                    title: '一级标题 H1',
                    subtext: '大节标题 · 左侧点击可折叠整节内容',
                    group: '常用块',
                    kw: 'h1 标题 heading title 折叠',
                    onItemClick: () => replaceCurrent('heading', { level: 1 }),
                  },
                  {
                    title: '二级标题 H2',
                    subtext: '可折叠章节标题 · 支持局部引用或拆出卡片',
                    group: '常用块',
                    kw: 'h2 标题 章节 section heading subtitle 折叠',
                    onItemClick: () => replaceCurrent('heading', { level: 2 }),
                  },
                  {
                    title: '三级标题 H3',
                    subtext: '可折叠子章节标题 · 支持局部引用或拆出卡片',
                    group: '常用块',
                    kw: 'h3 标题 子章节 section heading 折叠',
                    onItemClick: () => replaceCurrent('heading', { level: 3 }),
                  },
                  {
                    title: '折叠列表 Toggle',
                    subtext: 'Notion 风格可折叠嵌套块（子内容收起隐藏）',
                    group: '常用块',
                    kw: 'toggle collapse fold 折叠 展开 抽屉',
                    onItemClick: () => replaceCurrent('toggleListItem'),
                  },
                  {
                    title: '待办清单 To-do',
                    subtext: '可勾选任务项',
                    group: '常用块',
                    kw: 'todo task check 待办 清单 任务',
                    onItemClick: () => replaceCurrent('checkListItem'),
                  },
                  {
                    title: '无序列表 Bullet List',
                    subtext: '项目符号列表',
                    group: '常用块',
                    kw: 'bullet list ul 列表 无序',
                    onItemClick: () => replaceCurrent('bulletListItem'),
                  },
                  {
                    title: '有序列表 Numbered List',
                    subtext: '自动递增编号列表',
                    group: '常用块',
                    kw: 'numbered list ol 有序 编号',
                    onItemClick: () => replaceCurrent('numberedListItem'),
                  },
                  {
                    title: '高亮块 Callout · 信息',
                    subtext: 'ℹ️ 信息与要点框（点击左侧图标切换 6 种 GFM 预设）',
                    group: '常用块',
                    kw: 'callout info note highlight 高亮 提示 信息 摘要',
                    onItemClick: () => replaceCurrent('callout', { tone: 'accent', icon: 'info' }),
                  },
                  {
                    title: '高亮块 Callout · 提示 Tip',
                    subtext: '💡 最佳实践与技巧',
                    group: '常用块',
                    kw: 'callout tip jade 提示 技巧',
                    onItemClick: () => replaceCurrent('callout', { tone: 'jade', icon: 'tip' }),
                  },
                  {
                    title: '高亮块 Callout · 警告 Warning',
                    subtext: '⚠️ 风险边界与注意事项',
                    group: '常用块',
                    kw: 'callout warning amber 警告 风险 注意',
                    onItemClick: () => replaceCurrent('callout', { tone: 'amber', icon: 'warning' }),
                  },
                  {
                    title: '状态胶囊 Status',
                    subtext: '标记推进中 / 已验证 / 阻塞',
                    group: '常用块',
                    kw: 'status badge 状态 胶囊',
                    onItemClick: () => replaceCurrent('status', { tone: 'jade' }, '推进中'),
                  },
                  {
                    title: 'Mermaid 流程图 / 时序图',
                    subtext: '离线实时渲染 flowchart / sequence / pie / state / mindmap',
                    group: '常用块',
                    kw: 'mermaid diagram chart flowchart sequence 图表 流程图 时序图 饼图',
                    onItemClick: () =>
                      insertAfter([
                        {
                          type: 'codeBlock',
                          props: { language: 'mermaid' },
                          content: 'flowchart LR\n  A[问题定义] --> B[核心方案]\n  B --> C[验证结论]',
                        } as never,
                      ]),
                  },
                  {
                    title: '页面目录 Table of Contents',
                    subtext: '动态生成本文全部标题的可点击目录',
                    group: '常用块',
                    kw: 'toc outline contents 目录 大纲',
                    onItemClick: () => insertAfter([{ type: 'toc' } as never]),
                  },
                  {
                    title: '代码块 Code',
                    subtext: '等宽代码片段（支持一键复制与换行）',
                    group: '常用块',
                    kw: 'code block 代码',
                    onItemClick: () => replaceCurrent('codeBlock', { language: 'typescript' }),
                  },
                  {
                    title: '表格 Table',
                    subtext: '插入 3×3 结构化对照表',
                    group: '常用块',
                    kw: 'table grid 表格 对照',
                    onItemClick: () =>
                      insertAfter([
                        {
                          type: 'table',
                          content: {
                            type: 'tableContent',
                            rows: [
                              { cells: [['维度'], ['方案 A'], ['方案 B']] },
                              { cells: [['收益'], [''], ['']] },
                              { cells: [['成本'], [''], ['']] },
                            ],
                          } as never,
                        },
                      ]),
                  },
                  {
                    title: '引用 Quote',
                    subtext: '摘录原文或金句',
                    group: '常用块',
                    kw: 'quote blockquote 引用',
                    onItemClick: () => replaceCurrent('quote'),
                  },
                  {
                    title: '分割线 Divider',
                    subtext: '插入水平视觉分隔线',
                    group: '常用块',
                    kw: 'divider hr line 分割线 分隔',
                    onItemClick: () => insertAfter([{ type: 'divider' } as never]),
                  },
                  {
                    title: '数学公式 Math ($$)',
                    subtext: 'LaTeX 块级公式，支持实时预览',
                    group: '常用块',
                    kw: 'math latex katex formula equation 公式 数学',
                    onItemClick: () => insertAfter([{ type: 'math', props: { latex: '' } }]),
                  },
                  {
                    title: '行内公式 Inline Math ($)',
                    subtext: '在段落中插入行内 LaTeX 公式',
                    group: '常用块',
                    kw: 'inline math latex formula 行内 公式',
                    onItemClick: () => {
                      editor.insertInlineContent([
                        { type: 'inlineMath', props: { latex: '' } } as never,
                      ]);
                    },
                  },
                  {
                    title: '手写画布 Ink',
                    subtext: '嵌入矢量钢笔/草图板',
                    group: '常用块',
                    kw: 'ink draw sketch 手写 画布 草图',
                    onItemClick: () => insertAfter([{ type: 'ink' }]),
                  },
                  {
                    title: '会议纪要模板',
                    subtext: `带 ${today} 日期、议题与行动项`,
                    group: '快捷模板',
                    kw: 'template meeting 会议 纪要 模板',
                    onItemClick: () =>
                      insertAfter([
                        { type: 'heading', props: { level: 2 }, content: `会议纪要 · ${today}` },
                        { type: 'callout', props: { tone: 'accent' }, content: '核心结论：' },
                        { type: 'heading', props: { level: 3 }, content: '讨论要点' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 3 }, content: '行动项（Action Items）' },
                        { type: 'checkListItem', content: '' },
                      ]),
                  },
                  {
                    title: '论文精读笔记模板',
                    subtext: '核心问题 · 方法创新 · 实验消融 · 局限与我的创新点',
                    group: '快捷模板',
                    kw: 'template paper arxiv 论文 精读 创新点 ai 模板',
                    onItemClick: () =>
                      insertAfter([
                        { type: 'callout', props: { tone: 'accent' }, content: '一句话贡献：这篇论文解决了什么痛点？核心机制是什么？' },
                        { type: 'heading', props: { level: 2 }, content: '1. 研究背景与核心问题' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '2. 核心方法与公式直觉' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '3. 关键实验与消融结论' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '4. 局限性与我的创新切入点' },
                        { type: 'callout', props: { tone: 'amber' }, content: '假设漏洞 / 可迁移场景 / 改进方向：' },
                        { type: 'heading', props: { level: 2 }, content: '5. 延伸阅读与复现待办' },
                        { type: 'checkListItem', content: '' },
                      ]),
                  },
                  {
                    title: 'AI 学习大纲模板',
                    subtext: '学习目标 · 核心概念链路 · 必读论文 · 实践项目',
                    group: '快捷模板',
                    kw: 'template outline study syllabus ai 学习 大纲 路线 模板',
                    onItemClick: () =>
                      insertAfter([
                        { type: 'callout', props: { tone: 'jade' }, content: '阶段目标与验收标准：' },
                        { type: 'heading', props: { level: 2 }, content: '前置基础与数学直觉' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '核心概念与架构脉络（用 [[ 关联卡片）' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '必读论文与关键资料' },
                        { type: 'checkListItem', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '动手复现 / 思考题' },
                        { type: 'checkListItem', content: '' },
                      ]),
                  },
                  {
                    title: '深度调研模板',
                    subtext: '问题定义 · 关键证据 · 反例与结论',
                    group: '快捷模板',
                    kw: 'template research 调研 研究 论文 模板',
                    onItemClick: () =>
                      insertAfter([
                        { type: 'heading', props: { level: 2 }, content: '核心问题' },
                        { type: 'paragraph', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '关键证据与数据' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 2 }, content: '反例 / 风险边界' },
                        { type: 'callout', props: { tone: 'amber' }, content: '' },
                        { type: 'heading', props: { level: 2 }, content: '最终结论' },
                        { type: 'paragraph', content: '' },
                      ]),
                  },
                  {
                    title: '每日复盘模板',
                    subtext: `${today} 今日完成 · 卡点 · 明日三件事`,
                    group: '快捷模板',
                    kw: 'template daily review 复盘 日记 模板',
                    onItemClick: () =>
                      insertAfter([
                        { type: 'heading', props: { level: 2 }, content: `每日复盘 · ${today}` },
                        { type: 'heading', props: { level: 3 }, content: '今日高光与收获' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 3 }, content: '卡点与改进' },
                        { type: 'bulletListItem', content: '' },
                        { type: 'heading', props: { level: 3 }, content: '明日最重要的 3 件事' },
                        { type: 'checkListItem', content: '' },
                      ]),
                  },
                  {
                    title: '召唤内联 AI 写作',
                    subtext: '续写、扩写、提炼或润色当前文档',
                    group: 'Lumir AI',
                    kw: 'ai lumir 写作 续写 润色 sparkle',
                    onItemClick: () => openInlineAi(),
                  },
                ];
                if (!q) return allItems;
                return allItems.filter(
                  (item) =>
                    item.title.toLowerCase().includes(q) ||
                    (item.subtext?.toLowerCase().includes(q) ?? false) ||
                    item.kw.toLowerCase().includes(q),
                );
              }}
            />

            {/* P1-4：键盘流 [[ 与中文 【【 双链卡片搜索（走倒排索引，万级卡片毫秒级联想） */}
            {(['[[', '【【'] as const).map((trigger) => (
              <SuggestionMenuController
                key={trigger}
                triggerCharacter={trigger}
                floatingUIOptions={SUGGESTION_FLOATING_OPTIONS}
                getItems={async (query): Promise<DefaultReactSuggestionItem[]> => {
                  const stripResidualTrigger = () => {
                    try {
                      const pmView = editor._tiptapEditor?.view;
                      if (!pmView) return;
                      const { from } = pmView.state.selection;
                      if (from < trigger.length) return;
                      const before = pmView.state.doc.textBetween(from - trigger.length, from, '');
                      if (before === trigger) {
                        editor._tiptapEditor
                          .chain()
                          .focus()
                          .deleteRange({ from: from - trigger.length, to: from })
                          .run();
                      }
                    } catch {
                      /* ignore */
                    }
                  };
                  const q = query.trim();
                  const libTitleMap = new Map(state.db.libraries.map((l) => [l.id, `${l.icon} ${l.title}`]));

                  // 局部引用模式：输入 `[[卡片名#区块` 或 `[[#本卡区块` 时，精准列出目标卡内的 Section / 标题 / 表格 / 公式块
                  const hashIdx = q.indexOf('#');
                  if (hashIdx !== -1) {
                    const cardPart = q.slice(0, hashIdx).trim();
                    const anchorPart = q.slice(hashIdx + 1).trim().toLowerCase();
                    const hostCandidates: NoteCard[] = cardPart
                      ? searchIndexedCards(state.db, cardPart, { limit: 4 })
                          .map((h) => h.record.card)
                          .filter((c): c is NoteCard => isNoteCard(c) && c.triageStatus !== 'trashed')
                      : [card];

                    const partialItems: DefaultReactSuggestionItem[] = [];
                    for (const host of hostCandidates) {
                      const hostTitle = cardLabel(host);
                      const hostDoc = host.id === card.id ? { version: 1 as const, blocks: getBlocks() } : host.payload.doc;
                      const targets = listCardReferenceTargets(hostDoc).filter((t) =>
                        anchorPart ? t.label.toLowerCase().includes(anchorPart) : true,
                      );
                      for (const t of targets.slice(0, 6)) {
                        const kindBadge =
                          t.kind === 'section' ? '区块' : t.kind === 'heading' ? `H${t.level ?? 2}` : '单块';
                        partialItems.push({
                          title: `${hostTitle} › ${t.label}`,
                          subtext: `局部行内引用 · ${kindBadge}`,
                          group: '局部引用（行内胶囊）',
                          onItemClick: () => {
                            stripResidualTrigger();
                            editor.insertInlineContent([
                              {
                                type: 'cardLink',
                                props: {
                                  cardId: host.id,
                                  label: hostTitle,
                                  blockId: t.blockId,
                                  anchorLabel: t.label,
                                  scope: t.scope,
                                },
                              } as never,
                              ' ',
                            ]);
                          },
                        });
                      }
                      for (const t of targets.slice(0, 4)) {
                        const kindBadge =
                          t.kind === 'section' ? '区块' : t.kind === 'heading' ? `H${t.level ?? 2}` : '单块';
                        partialItems.push({
                          title: `嵌入：${hostTitle} › ${t.label}`,
                          subtext: `局部活体内嵌预览 · ${kindBadge}`,
                          group: '局部内嵌预览',
                          onItemClick: () => {
                            stripResidualTrigger();
                            const pos = editor.getTextCursorPosition();
                            const embedBlock = {
                              type: 'cardEmbed',
                              props: {
                                cardId: host.id,
                                label: hostTitle,
                                collapsed: false,
                                blockId: t.blockId,
                                anchorLabel: t.label,
                                scope: t.scope,
                              },
                            } as never;
                            if (isBlankParagraph(pos.block)) {
                              editor.replaceBlocks([pos.block], [embedBlock]);
                            } else {
                              editor.insertBlocks([embedBlock], pos.block, 'after');
                            }
                          },
                        });
                      }
                    }
                    return partialItems;
                  }

                  const candidates = q
                    ? searchIndexedCards(state.db, q, { limit: 12 })
                        .filter((h) => h.record.card.id !== card.id)
                        .map((h) => ({
                          card: h.record.card,
                          title: h.record.title,
                          lib: libTitleMap.get(h.record.card.libraryId) ?? '未归类',
                        }))
                    : state.db.cards
                        .filter((c) => c.triageStatus !== 'trashed' && c.id !== card.id)
                        .sort((a, b) => b.updatedAt - a.updatedAt)
                        .slice(0, 10)
                        .map((c) => ({
                          card: c,
                          title: cardLabel(c),
                          lib: libTitleMap.get(c.libraryId) ?? '未归类',
                        }));

                  const items: DefaultReactSuggestionItem[] = [];

                  for (const entry of candidates.slice(0, 7)) {
                    const hasSec = isNoteCard(entry.card) && hasSectionBlocks(entry.card.payload.doc);
                    items.push({
                      title: entry.title,
                      subtext: hasSec
                        ? `行内引用 · ${entry.lib} · 输入 # 可精确引用区块`
                        : `行内引用 · ${entry.lib}`,
                      group: '引用卡片（胶囊）',
                      onItemClick: () => {
                        stripResidualTrigger();
                        editor.insertInlineContent([
                          {
                            type: 'cardLink',
                            props: {
                              cardId: entry.card.id,
                              label: entry.title,
                              blockId: '',
                              anchorLabel: '',
                              scope: 'card',
                            },
                          },
                          ' ',
                        ]);
                      },
                    });
                  }

                  for (const entry of candidates.slice(0, 3)) {
                    items.push({
                      title: `嵌入：${entry.title}`,
                      subtext: `全文内嵌预览（Transclusion） · ${entry.lib}`,
                      group: '全文内嵌预览',
                      onItemClick: () => {
                        stripResidualTrigger();
                        const pos = editor.getTextCursorPosition();
                        const embedBlock = {
                          type: 'cardEmbed',
                          props: {
                            cardId: entry.card.id,
                            label: entry.title,
                            collapsed: false,
                          },
                        } as never;
                        if (isBlankParagraph(pos.block)) {
                          editor.replaceBlocks([pos.block], [embedBlock]);
                        } else {
                          editor.insertBlocks([embedBlock], pos.block, 'after');
                        }
                      },
                    });
                  }

                  const qLower = q.toLowerCase();
                  const exactExists =
                    qLower.length > 0 && candidates.some((e) => e.title.trim().toLowerCase() === qLower);
                  if (query.trim().length > 0 && !exactExists) {
                    const nextTitle = query.trim();
                    items.push({
                      title: `新建卡片「${nextTitle}」并引用`,
                      subtext: '立即在当前主库建卡并插入双链胶囊',
                      group: '快速新建',
                      onItemClick: () => {
                        stripResidualTrigger();
                        const newCardId = actions.createQuickNoteCard(nextTitle);
                        if (newCardId) {
                          editor.insertInlineContent([
                            {
                              type: 'cardLink',
                              props: {
                                cardId: newCardId,
                                label: nextTitle,
                                blockId: '',
                                anchorLabel: '',
                                scope: 'card',
                              },
                            },
                            ' ',
                          ]);
                        }
                      },
                    });
                  }

                  return items;
                }}
              />
            ))}

            {/* Obsidian 风格行内 #标签 实时联想（遇 # 空格或 ## 自动让路给标题） */}
            <SuggestionMenuController
              triggerCharacter="#"
              floatingUIOptions={SUGGESTION_FLOATING_OPTIONS}
              getItems={async (query): Promise<DefaultReactSuggestionItem[]> => {
                if (query.startsWith('#') || query.startsWith(' ') || /\s/.test(query)) return [];
                const q = query.trim().toLowerCase();
                const allTags = selectTagCounts(state.db);
                const matched = allTags
                  .filter((entry) => (!q ? true : entry.tag.toLowerCase().includes(q)))
                  .slice(0, 10);
                const items: DefaultReactSuggestionItem[] = matched.map((entry) => ({
                  title: `#${entry.tag}`,
                  subtext: `${entry.count} 张卡片`,
                  group: '已有标签（支持 #父/子 嵌套）',
                  onItemClick: () => {
                    editor.insertInlineContent([`#${entry.tag} `]);
                    scheduleSave();
                  },
                }));
                if (q && !matched.some((e) => e.tag.toLowerCase() === q) && /^[\p{L}\p{N}_/-]{1,48}$/u.test(query.trim())) {
                  items.push({
                    title: `新建标签 #${query.trim()}`,
                    subtext: '插入行内标签',
                    group: '新建标签',
                    onItemClick: () => {
                      editor.insertInlineContent([`#${query.trim()} `]);
                      scheduleSave();
                    },
                  });
                }
                return items;
              }}
            />
          </BlockNoteView>
          </SectionEditorContext.Provider>
          </div>
        </div>
        )}

        {/* Notion 级右侧悬浮极简目录标尺（宽屏整页文档且有 >=2 个二级以上标题时浮现） */}
        {!peek && !focusMode && stats.outline.length >= 2 ? (
          <aside
            aria-label="页面快速目录"
            className="group/toc fixed right-5 top-1/2 z-20 hidden -translate-y-1/2 xl:block"
          >
            <div className="flex flex-col items-end gap-1.5 rounded-xl py-2 pl-3 pr-1 transition-all">
              {stats.outline.slice(1, 18).map((item, idx) => (
                <button
                  key={`${item.id ?? idx}`}
                  type="button"
                  title={item.text}
                  onClick={() => {
                    if (item.id) {
                      const el = document.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
                      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                  }}
                  className="flex items-center gap-2 py-0.5 text-right"
                >
                  <span
                    className={cn(
                      'max-w-[168px] truncate rounded-md bg-surface/95 px-2 py-0.5 text-[11.5px] text-ink-700 opacity-0 shadow-xs ring-1 ring-line transition-opacity group-hover/toc:opacity-100 hover:text-accent-700',
                    )}
                  >
                    {item.text}
                  </span>
                  <span
                    className={cn(
                      'block h-[2px] rounded-full bg-ink-300 transition-all group-hover/toc:bg-accent-500',
                      item.level <= 2 ? 'w-4' : 'w-2.5',
                    )}
                  />
                </button>
              ))}
            </div>
          </aside>
        ) : null}
      </div>

      {/* 划词浮动格式工具条（加粗 / 斜体 / 下划线 / 删除线 / 代码 / 高亮 / 外部超链接 / AI 改写） */}
      {selectionBubble && !inlineAiOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="toolbar"
              aria-label="选中文本格式工具条"
              style={{ left: selectionBubble.left, top: selectionBubble.top }}
              onMouseDown={keepEditorSelection}
              className="animate-pop-in fixed z-[110] flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-xl border border-line bg-surface/98 p-1 shadow-float backdrop-blur-md"
            >
              {linkInputOpen ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    applySelectionLink();
                  }}
                  className="flex items-center gap-1 px-1"
                >
                  <input
                    autoFocus
                    value={linkUrlDraft}
                    onMouseDown={(e) => e.stopPropagation()}
                    onChange={(e) => setLinkUrlDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setLinkInputOpen(false);
                      }
                    }}
                    placeholder="输入或粘贴链接 https://…"
                    className="h-6 w-52 rounded-md border border-line bg-paper px-2 text-[12px] text-ink-900 outline-none focus:border-accent-500"
                  />
                  <button
                    type="submit"
                    className="press h-6 rounded-md bg-accent-600 px-2 text-[11.5px] font-medium text-white hover:bg-accent-700"
                  >
                    确定
                  </button>
                </form>
              ) : (
                <>
                  {(
                    [
                      { key: 'bold', label: 'B', title: '加粗', cls: 'font-bold' },
                      { key: 'italic', label: 'I', title: '斜体', cls: 'italic' },
                      { key: 'underline', label: 'U', title: '下划线', cls: 'underline' },
                      { key: 'strike', label: 'S', title: '删除线', cls: 'line-through' },
                      { key: 'code', label: '</>', title: '行内代码', cls: 'font-mono text-[11px]' },
                    ] as const
                  ).map((btn) => (
                    <button
                      key={btn.key}
                      type="button"
                      title={btn.title}
                      onClick={() => {
                        editor.toggleStyles({ [btn.key]: true });
                        syncToolbar();
                        scheduleSave();
                      }}
                      className={cn(
                        'press grid h-7 min-w-[26px] place-items-center rounded-md px-1.5 text-[12px] transition-colors',
                        activeStyles[btn.key]
                          ? 'bg-accent-50 text-accent-700'
                          : 'text-ink-700 hover:bg-paper-deep hover:text-ink-950',
                        btn.cls,
                      )}
                    >
                      {btn.label}
                    </button>
                  ))}
                  <span className="mx-0.5 h-4 w-px bg-line-soft" aria-hidden="true" />
                  <div className="relative">
                    <button
                      type="button"
                      title="文字颜色与背景高亮（Notion 色板）"
                      onClick={() => setColorPickerOpen((v) => !v)}
                      className={cn(
                        'press grid h-7 w-7 place-items-center rounded-md text-amber-600 hover:bg-amber-50',
                        colorPickerOpen && 'bg-amber-50 ring-1 ring-amber-400/50',
                      )}
                      aria-label="文字与背景高亮颜色"
                    >
                      <Icon name="highlight" className="h-3.5 w-3.5" />
                    </button>
                    {colorPickerOpen ? (
                      <div
                        onMouseDown={keepEditorSelection}
                        className="absolute left-1/2 top-full z-[120] mt-1.5 w-52 -translate-x-1/2 rounded-xl border border-line bg-surface p-2 shadow-popover"
                      >
                        <p className="mb-1 text-[10.5px] font-medium text-ink-400">文字颜色</p>
                        <div className="mb-2 grid grid-cols-5 gap-1">
                          {(
                            [
                              { id: 'default', label: '默认', bg: '#14171b' },
                              { id: 'gray', label: '石板灰', bg: '#64748b' },
                              { id: 'red', label: '玫瑰红', bg: '#e11d48' },
                              { id: 'orange', label: '暖橙', bg: '#ea580c' },
                              { id: 'yellow', label: '琥珀', bg: '#ca8a04' },
                              { id: 'green', label: '玉绿', bg: '#059669' },
                              { id: 'blue', label: '冰川蓝', bg: '#0284c7' },
                              { id: 'purple', label: '暮紫', bg: '#7c3aed' },
                              { id: 'pink', label: '粉红', bg: '#db2777' },
                              { id: 'brown', label: '焦糖棕', bg: '#92400e' },
                            ] as const
                          ).map((c) => (
                            <button
                              key={`tc-${c.id}`}
                              type="button"
                              title={c.label}
                              onClick={() => {
                                if (c.id === 'default') editor.removeStyles({ textColor: 'gray' } as never);
                                else editor.addStyles({ textColor: c.id });
                                scheduleSave();
                                setColorPickerOpen(false);
                              }}
                              className="grid h-6 w-full place-items-center rounded border border-line text-[11px] font-bold hover:bg-paper-deep"
                              style={{ color: c.bg }}
                            >
                              A
                            </button>
                          ))}
                        </div>
                        <p className="mb-1 text-[10.5px] font-medium text-ink-400">背景高亮</p>
                        <div className="grid grid-cols-5 gap-1">
                          {(
                            [
                              { id: 'default', label: '清除高亮', bg: 'transparent' },
                              { id: 'yellow', label: '荧光黄', bg: '#fef08a' },
                              { id: 'green', label: '玉绿底', bg: '#bbf7d0' },
                              { id: 'blue', label: '冰蓝底', bg: '#bae6fd' },
                              { id: 'red', label: '玫瑰底', bg: '#fecdd3' },
                              { id: 'purple', label: '暮紫底', bg: '#e9d5ff' },
                              { id: 'orange', label: '暖橙底', bg: '#fed7aa' },
                              { id: 'pink', label: '樱粉底', bg: '#fbcfe8' },
                              { id: 'gray', label: '浅灰底', bg: '#e2e8f0' },
                              { id: 'brown', label: '暖米底', bg: '#fde68a' },
                            ] as const
                          ).map((c) => (
                            <button
                              key={`bg-${c.id}`}
                              type="button"
                              title={c.label}
                              onClick={() => {
                                if (c.id === 'default') editor.removeStyles({ backgroundColor: 'yellow' } as never);
                                else editor.addStyles({ backgroundColor: c.id });
                                scheduleSave();
                                setColorPickerOpen(false);
                              }}
                              className="grid h-6 w-full place-items-center rounded border border-line text-[10px] text-ink-700 hover:scale-105"
                              style={{ backgroundColor: c.bg }}
                            >
                              {c.id === 'default' ? '×' : ''}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    title="添加外部超链接"
                    onClick={() => {
                      setLinkUrlDraft(editor.getSelectedLinkUrl?.() ?? '');
                      setLinkInputOpen(true);
                    }}
                    className="press grid h-7 w-7 place-items-center rounded-md text-ink-600 hover:bg-paper-deep hover:text-ink-950"
                    aria-label="添加外部链接"
                  >
                    <Icon name="link" className="h-3.5 w-3.5" />
                  </button>
                  <span className="mx-0.5 h-4 w-px bg-line-soft" aria-hidden="true" />
                  <button
                    type="button"
                    title="在选中段落上方插入 H2 章节标题（标题即区块）"
                    onClick={wrapSelectionAsSection}
                    className="press inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-ink-600 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="heading" className="h-3 w-3" />
                    <span>加标题成节</span>
                  </button>
                  <button
                    type="button"
                    title="将选中内容拆出为独立新卡片，原地自动留双链或内嵌"
                    onClick={extractSelectionToCard}
                    className="press inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-ink-600 hover:bg-paper-deep hover:text-accent-700"
                  >
                    <Icon name="arrowUpRight" className="h-3 w-3" />
                    <span>拆为卡片</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionBubble(null);
                      openInlineAi();
                    }}
                    className="press inline-flex h-7 items-center gap-1 rounded-md bg-accent-50 px-2 text-[11.5px] font-medium text-accent-700 hover:bg-accent-100"
                  >
                    <Icon name="sparkles" className="h-3 w-3" />
                    <span>AI 改写</span>
                  </button>
                </>
              )}
            </div>,
            document.body,
          )
        : null}

      {/* 图片宽度拖拽手柄：选中图片后出现在右下角，拖动改 previewWidth（高度等比、实时宽×高） */}
      {imageHandle ? (
        <div
          role="slider"
          tabIndex={-1}
          aria-label="调整图片显示宽度"
          aria-valuemin={IMAGE_PREVIEW_WIDTH_MIN}
          aria-valuemax={IMAGE_PREVIEW_WIDTH_MAX}
          aria-valuenow={handleWidth}
          aria-valuetext={`${handleWidth} 像素宽`}
          data-image-resize-handle="true"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
          style={{ left: imageHandle.left, top: imageHandle.top }}
          className={cn('crystal-image-resize-handle', imageResizing && 'is-resizing')}
        >
          {resizeLabel ? <span className="crystal-image-resize-label">{resizeLabel}</span> : null}
          <Icon name="expand" className="h-3 w-3" strokeWidth={2.4} />
        </div>
      ) : null}

      {/* 隐藏的本地图片 / 附件文件选择器 */}
      <input
        ref={imageInputRef}
        type="file"
        accept={IMAGE_FILE_ACCEPT}
        multiple
        aria-label="选择要插入的图片"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.currentTarget.value = '';
          void insertImageFiles(files);
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        aria-label="选择图片"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.currentTarget.value = '';
          void insertImageFiles(files);
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        aria-label="选择要插入的附件"
        className="hidden"
        onChange={(event) => void insertAttachmentFile(event.target.files?.[0])}
      />

      {/* 图片长按菜单 / 全屏大图：渲染在 dock 之外，避免被底栏的定位祖先裁掉 */}
      <ImageActionSheet
        target={imageAction}
        onClose={() => setImageAction(null)}
        onView={viewImage}
        onPreviewWidthChange={applyImagePreviewWidth}
        onCut={() => removeImageBlock()}
        onDelete={() => removeImageBlock('已删除图片，可用编辑器撤销')}
      />
      {lightbox ? (
        <ImageLightbox
          open
          url={lightbox.url}
          name={lightbox.name}
          onClose={() => setLightbox(null)}
        />
      ) : null}
      {historyOpen ? (
        <CardHistoryModal
          cardId={cardId}
          currentTitle={title}
          currentMarkdown={sourceMode ? sourceDraft : markdownFromBlocks(getBlocks())}
          onRestore={restoreCardFromSnapshot}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </section>
  );
}

export default DocEditorSheet;