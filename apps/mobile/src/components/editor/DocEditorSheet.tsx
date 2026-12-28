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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { zh } from '@blocknote/core/locales';
import { BlockNoteView, type Theme } from '@blocknote/mantine';
import {
  SuggestionMenuController,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from '@blocknote/react';
import '@blocknote/mantine/style.css';
import './editor.css';

import { createPortal } from 'react-dom';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import {
  EDITOR_FOCUS_BLOCK_EVENT,
  EDITOR_INSERT_MARKDOWN_EVENT,
  EDITOR_JUMP_BLOCK_EVENT,
  OPEN_NOTE_TEMPLATES_EVENT,
  type EditorFocusBlockDetail,
  type EditorInsertMarkdownDetail,
  type EditorJumpBlockDetail,
  type OpenNoteTemplatesDetail,
} from '@/app/events';
import { getSavedCollapsedHeadings, saveCollapsedHeadings } from '@/app/headingFoldMemory';
import { generateFlashcardsFromCard } from '@lumir/core/ai/flashcardGen';
import { recordCardSnapshot, type CardSnapshot } from '@lumir/core/data/cardHistory';
import { findMatchesInBlocks, replaceInBlocks } from '@lumir/core/domain/docFindReplace';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { Icon, type IconName } from '@/components/Icon';
import { Button, IconButton, cn } from '@/components/ui';
import {
  blockPlainText,
  blockTextWithMath,
  computeFoldedBlocks,
  docHasContent,
  docStats,
  findCollapsedHeadingsHidingBlock,
  findEnclosingHeadingId,
  listCardReferenceTargets,
  listHeadingFoldTargets,
  markdownFromBlocks,
  normalizeRichDoc,
  smartBlocksFromText,
  upgradeRawMathInBlocks,
  type DocStats,
  type HeadingFoldTarget,
} from '@lumir/core/domain/richdoc';
import { selectCardBacklinks, selectLibrary, selectTagCounts } from '@lumir/core/domain/selectors';
import {
  cardLabel,
  isNoteCard,
  type DocTitleAlign,
  type DocTitleColor,
  type NoteCard,
  type RichBlock,
} from '@lumir/core/domain/types';
import { dayKeyOfTimestamp, formatMonthDay, timeOfTimestamp, toTimestamp } from '@lumir/core/lib/date';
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
import { AmbientRelatedPane } from './AmbientRelatedPane';
import { BacklinksPanel } from './BacklinksPanel';
import { CardHistoryModal } from './CardHistoryModal';
import { DocPageCover, DocPageMetaActions, DocPropertiesPanel } from './DocPageMetaHeader';
import { createHashtagHighlightExtension } from './hashtagExtension';
import { createMathInputExtension } from './mathExtension';
import { ImageActionSheet, ImageLightbox, type ImageActionTarget } from './ImageActionSheet';
import { InlineAiBar } from './InlineAiBar';
import { InsertPanel, type InsertAction } from './InsertPanel';
import {
  SectionActionsSheet,
  SectionEditorContext,
  type SectionEditorActions,
} from './SectionSpecs';
import { schema, type EditorPartialBlock } from './schema';
import { modShiftShortcut, modShortcut } from '@lumir/core/lib/platform';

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
  { id: 'violet', label: '暮山紫', swatch: '#7c3aed', className: 'text-violet-600' },
];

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

/** 中文词典（自定义块的占位提示在 editor.css 里用 data-placeholder 单独处理）。 */
const DICTIONARY = zh;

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
    if (typeof item !== 'object' || item === null) return true;
    const text = (item as { text?: unknown }).text;
    return typeof text !== 'string' || text.trim() === '';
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

export function DocEditorSheet({ cardId, peek = false }: DocEditorSheetProps) {
  const { state, actions } = useApp();
  const card = state.db.cards.find(
    (item): item is NoteCard => item.id === cardId && item.cardType === 'note',
  );

  // 初始块只取一次：之后由 BlockNote 自己管理，外部 db 更新不反向灌入编辑器。
  // 同时经 normalizeRichDoc 与 upgradeRawMathInBlocks 无损升级历史公式段落。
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
      dictionary: DICTIONARY,
      uploadFile: (file) => imageFileToDataUrl(file),
      extensions: [hashtagExtension, mathInputExtension],
    },
    [cardId],
  );

  const [editorSheet, setEditorSheet] = useState<'insert' | 'style' | 'context' | null>(null);
  const [contextTab, setContextTab] = useState<'backlinks' | 'outline' | 'actions'>('backlinks');
  const [sectionSheetTarget, setSectionSheetTarget] = useState<HeadingFoldTarget | null>(null);
  const [showPropsPanel, setShowPropsPanel] = useState<boolean>(() => {
    if (!card) return false;
    return Boolean(
      (card.aliases && card.aliases.length > 0) ||
        (card.properties && Object.keys(card.properties).length > 0),
    );
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [flashcardBusy, setFlashcardBusy] = useState(false);
  const [docFindOpen, setDocFindOpen] = useState(false);
  const [docFindQuery, setDocFindQuery] = useState('');
  const [docFindReplace, setDocFindReplace] = useState('');
  const [docFindCaseSensitive, setDocFindCaseSensitive] = useState(false);
  const [docFindRegex, setDocFindRegex] = useState(false);
  const [docFindIdx, setDocFindIdx] = useState(0);
  const [typewriterMode, setTypewriterMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('lumir_editor_typewriter_v1') === '1';
    } catch {
      return false;
    }
  });
  const docFindInputRef = useRef<HTMLInputElement | null>(null);
  const backlinksSummary = useMemo(
    () => (card ? selectCardBacklinks(state.db, card.id) : null),
    [state.db, card],
  );
  const backlinksCount = backlinksSummary?.totalCount ?? 0;
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [collapsedHeadings, setCollapsedHeadings] = useState<ReadonlySet<string>>(() =>
    getSavedCollapsedHeadings(cardId),
  );
  const [headingOverlayItems, setHeadingOverlayItems] = useState<
    Array<{ target: HeadingFoldTarget; top: number; collapsed: boolean }>
  >([]);
  const editorStageRef = useRef<HTMLDivElement | null>(null);
  const titleColorId: DocTitleColor = card?.titleColor ?? 'default';
  const titleColorObj =
    DOC_TITLE_COLOR_META.find((item) => item.id === titleColorId) ?? DOC_TITLE_COLOR_META[0];
  const titleAlign: DocTitleAlign = card?.titleAlign ?? state.db.prefs.headingAlign ?? 'left';

  convertBlockToMathRef.current = (initialLatex: string) => {
    try {
      const cursor = editor.getTextCursorPosition();
      editor.replaceBlocks([cursor.block], [
        { type: 'math' as never, props: { latex: initialLatex } as never } as never,
      ]);
    } catch {
      /* ignore */
    }
  };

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

  // 标题下方元信息：创建 / 修改时间 · 字数 · 主库下拉 · 挂载数
  const homeLibrary = card ? selectLibrary(state.db, card.libraryId) : undefined;
  const companionOverlayOpen = Boolean(
    state.ui.aiSheetOpen ||
      state.ui.tagSheet ||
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
  const [headingLevel, setHeadingLevel] = useState<number | null>(null);
  const [activeStyles, setActiveStyles] = useState<ActiveStyles>(NO_STYLES);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanText, setScanText] = useState('');
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [inlineAiSelectedText, setInlineAiSelectedText] = useState('');
  const [hasTextSelection, setHasTextSelection] = useState(false);
  const inlineAiRangeRef = useRef<{ from: number; to: number } | null>(null);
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
  const dockRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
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
  /** 上一次成功落盘 / 打开时的文档 JSON：内容没变就不写库（撤销回原样也算没改） */
  const lastSavedBlocksRef = useRef<string | null>(null);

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
    const serialized = JSON.stringify(blocks);
    if (lastSavedBlocksRef.current === serialized) {
      dirtyRef.current = false;
      setDirty(false);
      return 'unchanged';
    }
    actions.updateCardDoc(cardId, blocks);
    lastSavedBlocksRef.current = serialized;
    dirtyRef.current = false;
    setDirty(false);
    recordCardSnapshot(cardId, title, markdownFromBlocks(blocks), 'auto');
    return 'saved';
  }, [actions, cardId, getBlocks, title]);

  const saveRef = useRef(commitSave);
  saveRef.current = commitSave;
  inlineTagClickRef.current = (tag: string) => {
    saveRef.current();
    actions.setTagFilter(tag);
    actions.closeEditor();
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
      if (titleBlock) {
        editor.updateBlock(titleBlock, { content: value });
      } else if (value.trim() && first) {
        editor.insertBlocks([{ type: 'heading', props: { level: 1 }, content: value }], first, 'before');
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
      const nextLevel =
        block.type === 'heading'
          ? Number((block.props as { level?: unknown } | undefined)?.level ?? 1)
          : null;
      setHeadingLevel((prev) => (prev === nextLevel ? prev : nextLevel));
      const enclosing = block.id ? findEnclosingHeadingId(getBlocks(), block.id) : null;
      setActiveHeadingId((prev) => (prev === enclosing ? prev : enclosing));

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

  const handleChange = useCallback(() => {
    setStats(docStats({ version: 1, blocks: getBlocks() }));
    // 标题行 = 首个 H1；在正文里直接改这个 H1 时把标题输入框同步过去
    const titleBlock = getTitleBlock();
    const nextTitle = titleBlock ? blockPlainText(titleBlock as unknown as RichBlock) : '';
    setTitle((previous) => (previous === nextTitle ? previous : nextTitle));
    dirtyRef.current = true;
    setDirty(true);
    scheduleSave();
    syncToolbar();
    syncHistory();
  }, [getBlocks, getTitleBlock, scheduleSave, syncHistory, syncToolbar]);

  const handleSelectionChange = useCallback(() => {
    syncToolbar();
    syncHistory();
    try {
      const sel = editor._tiptapEditor?.state?.selection;
      const nonEmpty = Boolean(sel && !sel.empty && sel.to > sel.from);
      setHasTextSelection((prev) => (prev === nonEmpty ? prev : nonEmpty));
    } catch {
      setHasTextSelection(false);
    }
  }, [editor, syncHistory, syncToolbar]);

  // -------------------------------------------------------------------------
  // 插入与文档内联 AI（Notion AI 风格）
  // -------------------------------------------------------------------------

  const closeOverlays = useCallback(() => {
    setEditorSheet(null);
    setScanOpen(false);
    setInlineAiOpen(false);
  }, []);

  const finishInsert = useCallback(() => {
    setEditorSheet(null);
    setScanOpen(false);
    setInlineAiOpen(false);
    window.requestAnimationFrame(() => editor.focus());
  }, [editor]);

  const parseMarkdownToEditorBlocks = useCallback(
    (markdown: string): EditorPartialBlock[] => {
      const trimmed = markdown.trim();
      if (!trimmed) return [];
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
        lastSavedBlocksRef.current = JSON.stringify(getBlocks());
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
    setEditorSheet(null);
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
      recordCardSnapshot(cardId, title, markdownFromBlocks(getBlocks()), 'before_ai');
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
        actions.issueToast('已替换选中内容，可用撤销或版本历史还原');
      }
      finishInsert();
    },
    [actions, cardId, editor, finishInsert, getBlocks, insertBlocks, parseMarkdownToEditorBlocks, scheduleSave, title],
  );

  const handleInlineAiInsertCursor = useCallback(
    (markdown: string) => {
      const blocks = parseMarkdownToEditorBlocks(markdown);
      if (blocks.length === 0) return;
      recordCardSnapshot(cardId, title, markdownFromBlocks(getBlocks()), 'before_ai');
      const ok = insertBlocks(blocks);
      if (ok) {
        dirtyRef.current = true;
        setDirty(true);
        scheduleSave();
        actions.issueToast('已插入正文，可用撤销或版本历史还原');
      }
      finishInsert();
    },
    [actions, cardId, finishInsert, getBlocks, insertBlocks, parseMarkdownToEditorBlocks, scheduleSave, title],
  );

  const handleInlineAiAppendEnd = useCallback(
    (markdown: string) => {
      const blocks = parseMarkdownToEditorBlocks(markdown);
      if (blocks.length === 0) return;
      recordCardSnapshot(cardId, title, markdownFromBlocks(getBlocks()), 'before_ai');
      const ok = appendBlocksToDocEnd(blocks, false);
      if (ok) {
        actions.issueToast('已追加到文末，可用撤销或版本历史还原');
      }
      finishInsert();
    },
    [actions, appendBlocksToDocEnd, cardId, finishInsert, getBlocks, parseMarkdownToEditorBlocks, title],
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
      setEditorSheet(null);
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
              const name = file.name || '图片';
              try {
                const url = await imageFileToDataUrl(file);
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
                const message = errorMessage(error);
                const failure = message.includes(name) ? message : `「${name}」插入失败：${message}`;
                failures.push(failure);
                // 逐张失败提示：一张出错不影响后面的图片继续插入
                actions.reportError(failure);
              } finally {
                imagePendingRef.current = Math.max(0, imagePendingRef.current - 1);
                if (imagePendingRef.current === 0) setBusy(false);
              }
              // 让出一帧：多张照片时 busy 状态与界面不会看起来"卡死"
              await new Promise<void>((resolve) => {
                window.setTimeout(resolve, 0);
              });
            }
          } finally {
            if (imagePendingRef.current === 0) setBusy(false);
            if (imageInputRef.current) imageInputRef.current.value = '';
            if (cameraInputRef.current) cameraInputRef.current.value = '';
          }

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
      if (!text || !/[\r\n]/.test(text)) return; // 单行纯文本：保留原生插入手感

      if (target instanceof Element) {
        if (target.closest('[data-content-type="codeBlock"]')) return; // 代码块里保留换行原文
        if (target.closest('[data-content-type="table"]')) return; // 表格里交给原生
      }

      // 2) 真正的富文本：块级 HTML 存在时交给原生（加粗 / 链接 / 列表结构都保留）
      if (clipboardHtmlHasBlocks(clipboard.getData('text/html'))) return;

      // 3) 多行纯文本：解析成块插到当前选区
      let parsed: EditorPartialBlock[] = [];
      try {
        parsed = blocksToPartialBlocks(editor.tryParseMarkdownToBlocks(text));
      } catch {
        parsed = [];
      }
      if (parsed.length === 0) return; // 解析不出块就退回原生，至少不丢内容
      event.preventDefault();
      event.stopPropagation();
      insertPastedBlocks(parsed);
    };

    root.addEventListener('paste', onPaste, true);
    return () => root.removeEventListener('paste', onPaste, true);
  }, [editor, insertImageFiles, insertPastedBlocks]);

  const insertAttachmentFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      if (file.size > MAX_ATTACHMENT_BYTES) {
        actions.reportError('附件超过 1.5MB，暂不支持插入（本地库一次全量快照，请先压缩）');
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
      setEditorSheet(null);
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
          setEditorSheet(null);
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
          insertBlocks([{ type: 'math' as never, props: { latex: '' } as never } as never]);
          break;
        case 'toc':
          insertBlocks([{ type: 'toc' as never } as never]);
          break;
        case 'inlineMath':
          try {
            editor.insertInlineContent([
              { type: 'inlineMath' as never, props: { latex: '' } as never } as never,
            ]);
          } catch {
            insertBlocks([{ type: 'math' as never, props: { latex: '' } as never } as never]);
          }
          break;
        default:
          break;
      }
      finishInsert();
    },
    [editor, finishInsert, insertBlocks],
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
      setEditorSheet(null);
      setScanOpen(false);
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

  const convertCurrentBlock = useCallback(
    (item: MoreItem) => {
      try {
        const block = editor.getTextCursorPosition().block;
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
    [actions, editor, syncHistory, syncToolbar],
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
      setEditorSheet(null);
      if (key === 'copy-markdown') {
        void copyMarkdown();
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
    [convertCurrentBlock, copyMarkdown, finishInsert, insertBlocks],
  );

  const jumpToHeading = useCallback(
    (id: string | undefined) => {
      if (!id) return;
      setEditorSheet(null);
      try {
        editor.setTextCursorPosition(id, 'start');
        editor.focus();
      } catch {
        // 目录里的旧 blockId 可能已经不存在，跳转失败不阻塞关闭目录
      }
      const element = editor.domElement?.querySelector(`[data-id="${id}"]`);
      element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    [editor],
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
    const blocks = getBlocks();
    if (!docHasContent({ version: 1, blocks })) {
      actions.closeEditor();
      actions.issueToast('正文为空，改动未保存');
      return;
    }
    commitSave();
    actions.closeEditor();
  }, [actions, clearTimer, commitSave, getBlocks]);

  const toggleEditorSheet = useCallback(
    (kind: 'insert' | 'style' | 'context', initialContextTab?: 'backlinks' | 'outline' | 'actions') => {
      setScanOpen(false);
      setInlineAiOpen(false);
      if (editorSheet === kind) {
        setEditorSheet(null);
        return;
      }
      if (kind === 'context' && initialContextTab) {
        setContextTab(initialContextTab);
      }
      if (kind === 'insert' || kind === 'context') {
        blurActiveElement();
      }
      setEditorSheet(kind);
      if (kind === 'style') {
        syncToolbar();
      }
    },
    [editorSheet, syncToolbar],
  );

  // -------------------------------------------------------------------------
  // 副作用
  // -------------------------------------------------------------------------

  // 关闭 / 切后台时补一次落盘（移动端切后台很常见）
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === 'hidden' && dirtyRef.current) saveRef.current();
    };
    document.addEventListener('visibilitychange', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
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
    if (imageAction || lightbox || editorSheet || scanOpen) {
      activeImageIdRef.current = null;
      setImageHandle(null);
      setResizeLabel(null);
    }
  }, [editorSheet, imageAction, lightbox, scanOpen]);

  // 桌面端卡片页并非模态遮罩，保留侧边栏与顶栏完全可点击；不再设置 sibling inert。

  useEffect(() => {
    return () => {
      restoreFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, []);

  // 外部更新同步（晶体 AI 追加要点 / 标签弹层增删标签）：在没有未保存手打内容时，实时回流到编辑器
  useEffect(() => {
    if (!card || dirtyRef.current) return;
    const incoming = card.payload.doc?.blocks;
    if (!incoming || incoming.length === 0) return;
    const serialized = JSON.stringify(incoming);
    if (lastSavedBlocksRef.current === null || lastSavedBlocksRef.current === serialized) return;
    try {
      editor.replaceBlocks(editor.document, incoming as unknown as EditorPartialBlock[]);
      lastSavedBlocksRef.current = JSON.stringify(editor.document as unknown as RichBlock[]);
      setStats(docStats({ version: 1, blocks: editor.document as unknown as RichBlock[] }));
      const first = editor.document[0] as Block | undefined;
      if (first && first.type === 'heading') {
        setTitle(blockPlainText(first as unknown as RichBlock));
      }
    } catch {
      // 忽略罕见同步异常，不打断编辑
    }
  }, [card, editor]);

  // 打开已有文档先停在**阅读态**：不主动聚焦正文，所以一进来没有光标、手机也不弹键盘；
  // 轻点正文内容才聚焦出现光标（BlockNote 原生行为），这就是"点卡片打开 → 点内容才编辑"。
  // 唯一例外是「放大写」的草稿（composerCardId）：用户是从捕获条接着写，必须直接落光标。
  useEffect(() => {
    if (state.ui.composerCardId !== cardId) return;
    const raf = window.requestAnimationFrame(() => editor.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [cardId, editor, state.ui.composerCardId]);

  // 首帧后同步一次工具栏 / 撤销状态，并记下"打开时"的文档快照
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      syncToolbar();
      syncHistory();
      if (!dirtyRef.current && lastSavedBlocksRef.current === null) {
        lastSavedBlocksRef.current = JSON.stringify(editor.document as unknown as RichBlock[]);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editor, syncHistory, syncToolbar]);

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

  // 全屏编辑器左缘右滑返回（仅无内部/上方弹层时生效）
  useEdgeSwipeBack({
    enabled:
      !peek &&
      !editorSheet &&
      !lightbox &&
      !imageAction &&
      !sectionSheetTarget &&
      !companionOverlayOpen,
    onBack: handleClose,
  });

  // ⌘S 保存；⌘⇧J 文档内联 AI；Esc 逐层关闭（大图 → 图片菜单 → 章节菜单 → 菜单 → 内联 AI → 智能识别 → 编辑器）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        setDocFindOpen(true);
        window.requestAnimationFrame(() => docFindInputRef.current?.focus());
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        event.stopPropagation();
        openInlineAi();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        const result = saveRef.current();
        if (result === 'empty') actions.reportError('正文为空，没有可保存的内容');
        else actions.issueToast('已保存到本地');
        return;
      }
      if (event.key !== 'Escape') return;
      // 上方有晶体 AI / 标签管理 / 分享等伴随浮层时，把 Esc 让给它们
      if (companionOverlayOpen) return;
      // 版本历史弹层优先关闭
      if (historyOpen) {
        event.preventDefault();
        event.stopPropagation();
        setHistoryOpen(false);
        return;
      }
      if (docFindOpen) {
        event.preventDefault();
        event.stopPropagation();
        setDocFindOpen(false);
        return;
      }
      // 图片大图 / 图片菜单 / 章节菜单是编辑器内部最上层，一次 Esc 只关一层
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
      if (sectionSheetTarget) {
        event.preventDefault();
        event.stopPropagation();
        setSectionSheetTarget(null);
        return;
      }
      // 自绘浮层优先：在**捕获阶段**处理，避免 Escape 先被 BlockNote 内核消费。
      if (editorSheet || scanOpen || inlineAiOpen) {
        event.preventDefault();
        event.stopPropagation();
        setEditorSheet(null);
        setScanOpen(false);
        setInlineAiOpen(false);
        return;
      }
      // BlockNote 自己的浮层（拖拽菜单 / 表格菜单）优先
      if (hasVisibleBlockNoteFloatingUI()) return;
      // 编辑器（含全屏与 Side-Peek 预览）吃掉这次 Esc，保存并关闭自己，绝不穿透到导图 / 白板 / 外壳
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [actions, companionOverlayOpen, docFindOpen, editorSheet, handleClose, historyOpen, imageAction, inlineAiOpen, lightbox, openInlineAi, sectionSheetTarget, scanOpen]);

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
  const overlayOpen = scanOpen || inlineAiOpen;
  const hasActiveStyle =
    Object.values(activeStyles).some(Boolean) || blockType !== 'paragraph';
  const headingFoldTargets = useMemo(
    () => listHeadingFoldTargets(getBlocks()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stats],
  );

  const toggleHeadingFold = useCallback(
    (headingBlockId: string) => {
      setCollapsedHeadings((prev) => {
        const next = new Set(prev);
        if (next.has(headingBlockId)) next.delete(headingBlockId);
        else next.add(headingBlockId);
        saveCollapsedHeadings(cardId, next);
        return next;
      });
    },
    [cardId],
  );

  const syncEditorFromStore = useCallback(
    (nextBlocks: readonly RichBlock[]) => {
      try {
        const safeBlocks =
          nextBlocks.length > 0
            ? (nextBlocks as unknown as EditorPartialBlock[])
            : ([{ type: 'paragraph', content: [] }] as unknown as EditorPartialBlock[]);
        editor.replaceBlocks(editor.document, safeBlocks);
        const first = editor.document[0] as Block | undefined;
        setTitle(first?.type === 'heading' ? blockTextWithMath(first as unknown as RichBlock) : '');
        syncStats();
        syncHistory();
      } catch {
        /* ignore */
      }
    },
    [editor, syncHistory, syncStats],
  );

  // 应用章节折叠到 DOM 并测量 H2–H6 触控控件位置
  useEffect(() => {
    const stage = editorStageRef.current;
    if (!stage) return;
    const raf = window.requestAnimationFrame(() => {
      const blocks = getBlocks();
      const { targets, hiddenBlockIds } = computeFoldedBlocks(blocks, collapsedHeadings, {
        skipFirstHeading: true,
      });
      const outers = stage.querySelectorAll<HTMLElement>('.bn-block-outer[data-id]');
      for (const el of outers) {
        const id = el.getAttribute('data-id');
        if (id && hiddenBlockIds.has(id)) {
          el.setAttribute('data-heading-folded', 'true');
        } else {
          el.removeAttribute('data-heading-folded');
        }
      }
      const stageRect = stage.getBoundingClientRect();
      const measured: Array<{ target: HeadingFoldTarget; top: number; collapsed: boolean }> = [];
      for (const target of targets) {
        if (!target.id || hiddenBlockIds.has(target.id)) continue;
        const el = stage.querySelector<HTMLElement>(`.bn-block-outer[data-id="${target.id}"]`);
        if (!el) continue;
        const contentEl = el.querySelector<HTMLElement>('[data-content-type="heading"]') ?? el;
        const rect = contentEl.getBoundingClientRect();
        measured.push({
          target,
          top: rect.top - stageRect.top + rect.height / 2,
          collapsed: collapsedHeadings.has(target.id),
        });
      }
      setHeadingOverlayItems(measured);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [collapsedHeadings, getBlocks, stats]);

  // 局部引用跳转：展开祖先折叠标题 → 滚动居中 → 高亮闪烁
  const focusBlockInEditor = useCallback(
    (targetBlockId: string) => {
      const cleanId = targetBlockId.trim();
      if (!cleanId) return;
      const blocks = getBlocks();
      const toExpand = findCollapsedHeadingsHidingBlock(blocks, collapsedHeadings, cleanId);
      if (toExpand.length > 0) {
        setCollapsedHeadings((prev) => {
          const next = new Set(prev);
          for (const id of toExpand) next.delete(id);
          saveCollapsedHeadings(cardId, next);
          return next;
        });
      }
      window.setTimeout(() => {
        const el = editorStageRef.current?.querySelector<HTMLElement>(
          `.bn-block-outer[data-id="${cleanId}"]`,
        );
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('lumir-block-flash');
        void el.offsetWidth;
        el.classList.add('lumir-block-flash');
        window.setTimeout(() => el.classList.remove('lumir-block-flash'), 1700);
      }, toExpand.length > 0 ? 120 : 60);
    },
    [cardId, collapsedHeadings, getBlocks],
  );

  useEffect(() => {
    const pendingId = state.ui.editorFocusBlockId;
    if (!pendingId) return;
    focusBlockInEditor(pendingId);
    actions.clearEditorFocusBlock();
  }, [actions, focusBlockInEditor, state.ui.editorFocusBlockId]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<EditorFocusBlockDetail | EditorJumpBlockDetail>).detail;
      if (detail?.cardId === cardId && detail.blockId) {
        focusBlockInEditor(detail.blockId);
      }
    };
    window.addEventListener(EDITOR_FOCUS_BLOCK_EVENT, handler);
    window.addEventListener(EDITOR_JUMP_BLOCK_EVENT, handler);
    return () => {
      window.removeEventListener(EDITOR_FOCUS_BLOCK_EVENT, handler);
      window.removeEventListener(EDITOR_JUMP_BLOCK_EVENT, handler);
    };
  }, [cardId, focusBlockInEditor]);

  // 文档内查找与替换
  const docFindResult = useMemo(() => {
    if (!docFindOpen || !docFindQuery) return { matches: [], error: undefined as string | undefined };
    return findMatchesInBlocks(getBlocks(), docFindQuery, {
      caseSensitive: docFindCaseSensitive,
      useRegex: docFindRegex,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docFindOpen, docFindQuery, docFindCaseSensitive, docFindRegex, getBlocks, stats]);
  const docFindMatches = docFindResult.matches;

  const jumpDocFindMatch = useCallback(
    (nextIndex: number) => {
      if (docFindMatches.length === 0) return;
      const wrapped = ((nextIndex % docFindMatches.length) + docFindMatches.length) % docFindMatches.length;
      setDocFindIdx(wrapped);
      const hit = docFindMatches[wrapped];
      if (hit?.blockId) focusBlockInEditor(hit.blockId);
    },
    [docFindMatches, focusBlockInEditor],
  );

  const handleDocReplace = useCallback(
    (all: boolean) => {
      if (!docFindQuery || docFindMatches.length === 0 || docFindResult.error) return;
      const currentBlocks = getBlocks();
      const hit = all ? undefined : docFindMatches[Math.min(docFindIdx, docFindMatches.length - 1)];
      const res = replaceInBlocks(currentBlocks, docFindQuery, docFindReplace, {
        caseSensitive: docFindCaseSensitive,
        useRegex: docFindRegex,
        ...(hit ? { targetMatch: { blockId: hit.blockId, occurrenceIndex: hit.occurrenceIndex } } : {}),
      });
      if (res.replacedCount > 0) {
        recordCardSnapshot(cardId, title, markdownFromBlocks(currentBlocks), 'auto');
        try {
          editor.replaceBlocks(editor.document, res.blocks as unknown as EditorPartialBlock[]);
          dirtyRef.current = true;
          setDirty(true);
          syncStats();
          syncHistory();
          scheduleSave();
          actions.issueToast(all ? `已全部替换 ${res.replacedCount} 处` : '已替换 1 处', true);
        } catch {
          actions.reportError('替换失败，请重试');
        }
      }
    },
    [
      actions,
      cardId,
      docFindCaseSensitive,
      docFindIdx,
      docFindMatches,
      docFindQuery,
      docFindRegex,
      docFindReplace,
      docFindResult.error,
      editor,
      getBlocks,
      scheduleSave,
      syncHistory,
      syncStats,
      title,
    ],
  );

  const toggleTypewriterMode = useCallback(() => {
    setTypewriterMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('lumir_editor_typewriter_v1', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      actions.issueToast(next ? '已开启专注打字机模式' : '已关闭专注打字机模式', true);
      return next;
    });
  }, [actions]);

  const handleRestoreSnapshot = useCallback(
    (snapshot: CardSnapshot) => {
      recordCardSnapshot(cardId, title, markdownFromBlocks(getBlocks()), 'before_restore');
      const blocks = parseMarkdownToEditorBlocks(snapshot.markdown);
      if (blocks.length === 0) {
        actions.reportError('快照内容为空，无法恢复');
        return;
      }
      try {
        editor.replaceBlocks(editor.document, blocks);
        dirtyRef.current = true;
        setDirty(true);
        const first = editor.document[0] as Block | undefined;
        if (first && first.type === 'heading') {
          setTitle(blockTextWithMath(first as unknown as RichBlock));
        }
        syncStats();
        syncHistory();
        commitSave();
        actions.issueToast('已恢复所选历史版本（恢复前已自动备份）', true);
      } catch {
        actions.reportError('恢复版本失败');
      }
    },
    [actions, cardId, commitSave, editor, getBlocks, parseMarkdownToEditorBlocks, syncHistory, syncStats, title],
  );

  const handleGenerateFlashcards = useCallback(async () => {
    if (flashcardBusy || !card) return;
    setFlashcardBusy(true);
    setEditorSheet(null);
    try {
      commitSave();
      const res = await generateFlashcardsFromCard(
        card,
        state.db.prefs.ai ?? DEFAULT_AI_PREFS,
        { maxCards: 10 },
      );
      if (!res.cards || res.cards.length === 0) {
        actions.issueToast('未能从当前卡片提取出有效的闪卡，请先补充要点内容');
        return;
      }
      actions.createFlashcardDeckFromDrafts({
        title: `${title || cardLabel(card)} · 闪卡`,
        cards: res.cards,
        libraryId: card.libraryId,
        sourceCardId: card.id,
        openReview: false,
      });
    } catch (error) {
      actions.reportError(`生成闪卡失败：${errorMessage(error)}`);
    } finally {
      setFlashcardBusy(false);
    }
  }, [actions, card, commitSave, flashcardBusy, state.db.prefs.ai, title]);

  const sectionEditorActions = useMemo<SectionEditorActions>(
    () => ({
      cardId,
      onExtractSection: (blockId, mode) => {
        saveRef.current();
        actions.extractBlocksToNewCard(cardId, {
          sourceBlockId: blockId,
          replaceMode: mode,
        });
      },
      onCopySectionRef: (blockId, secTitle) => {
        const cardTitle = title.trim() || '无标题';
        const snippet = `[[${cardTitle}#${secTitle || '章节'}|card:${cardId}#${blockId}]]`;
        void writeClipboard(snippet)
          .then(() => actions.issueToast('已复制章节局部引用'))
          .catch(() => actions.issueToast('复制失败，请手动复制'));
      },
      onInlineCardEmbed: (embedBlockId) => {
        saveRef.current();
        actions.inlineCardEmbedToSection(cardId, embedBlockId);
      },
    }),
    [actions, cardId, title],
  );

  // 当 store 中的文档被拆卡 / 内联章节更新时（非本地自动保存触发），同步回 BlockNote
  const lastExternalDocRef = useRef(card?.payload.doc);
  useEffect(() => {
    const nextDoc = card?.payload.doc;
    if (!nextDoc || nextDoc === lastExternalDocRef.current) return;
    lastExternalDocRef.current = nextDoc;
    // 若本地是刚保存完导致的引用更新，无需重建编辑器
    if (dirty) return;
    const localJson = JSON.stringify(getBlocks().map((b) => ({ t: b.type, id: b.id })));
    const nextJson = JSON.stringify(nextDoc.blocks.map((b) => ({ t: b.type, id: b.id })));
    if (localJson !== nextJson) {
      syncEditorFromStore(nextDoc.blocks);
    }
  }, [card?.payload.doc, dirty, getBlocks, syncEditorFromStore]);

  const contentPaddingBottom = Math.max(dockHeight + keyboardInset + 28, 96);

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal={peek ? undefined : true}
      aria-label={peek ? '伴随式文档编辑器' : '文档编辑器'}
      data-doc-editor="true"
      className={cn(
        'absolute inset-0 flex flex-col overflow-hidden bg-surface',
        peek ? 'z-10' : 'z-[70]',
      )}
    >
      {/* 页头：全屏与 Side-Peek 均提供明确的关闭/返回、全屏展开、问 AI 与分享 */}
      <header className="relative z-30 shrink-0 border-b border-line-soft/80 bg-surface/92 backdrop-blur-xl">
        <div
          className={cn(
            'flex items-center gap-1 px-2',
            peek ? 'min-h-[44px] pb-1 pt-1' : 'min-h-[48px] gap-1.5 px-2.5 pb-1.5 pt-safe',
          )}
        >
          {peek ? (
            <button
              type="button"
              onClick={handleClose}
              aria-label="关闭预览 (Esc)"
              title="关闭预览 (Esc)"
              data-peek-close="true"
              className="press grid h-9 w-9 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="chevronDown" className="h-5 w-5 min-[760px]:hidden" />
              <Icon name="close" className="hidden h-4 w-4 min-[760px]:block" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleClose}
              aria-label="返回上一页 (Esc)"
              title="返回列表 (Esc)"
              data-editor-close="true"
              className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="chevronLeft" className="h-5 w-5" />
            </button>
          )}

          {state.ui.editorHistory.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                saveRef.current();
                actions.goBackEditor();
              }}
              aria-label="返回上一张卡片"
              title="返回上一张卡片"
              data-editor-back-card="true"
              className={cn(
                'press inline-flex shrink-0 items-center gap-0.5 rounded-xl px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.06] hover:text-ink-950',
                peek ? 'h-8' : 'h-9',
              )}
            >
              <Icon name="chevronLeft" className="h-3.5 w-3.5" />
              {!peek ? <span className="hidden min-[420px]:inline">上一张</span> : null}
            </button>
          ) : null}

          <button
            type="button"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              actions.openLibraryPopover(cardId, rect.left, rect.bottom + 6);
            }}
            aria-label={`切换主库，当前主库：${homeLibrary?.title ?? '未归类'}`}
            title="点击切换主库归属"
            className={cn(
              'press flex min-w-0 items-center gap-1.5 rounded-xl px-2 text-left text-[13px] font-medium text-ink-700 transition-colors hover:bg-black/[0.05] hover:text-ink-950',
              peek ? 'h-8 max-w-[46%]' : 'h-9 max-w-[55%]',
            )}
          >
            <span aria-hidden="true" className="shrink-0 text-[13px] leading-none">
              {homeLibrary?.isSystem ? '📥' : (homeLibrary?.icon ?? '📥')}
            </span>
            <span className="truncate">{homeLibrary?.title ?? '未归类'}</span>
            <Icon name="chevronDown" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
          </button>

          {saveState === 'error' || saveState === 'saving' ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-ink-400">
              <span
                className={cn('h-1.5 w-1.5 rounded-full transition-colors', saveTone)}
                aria-hidden="true"
              />
              <span aria-live="polite" className={saveState === 'error' ? 'font-medium text-rose-600' : undefined}>
                {saveLabel}
              </span>
            </span>
          ) : (
            <span
              className={cn('h-1.5 w-1.5 shrink-0 rounded-full opacity-75 transition-colors', saveTone)}
              title={saveLabel}
              aria-label={saveLabel}
            />
          )}

          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {peek ? (
              <IconButton
                label="全屏编辑"
                title="全屏编辑"
                data-peek-expand="true"
                onClick={() => {
                  saveRef.current();
                  actions.setEditorMode('full');
                }}
                className="h-8 w-8 rounded-xl"
              >
                <Icon name="expand" className="h-4 w-4" />
              </IconButton>
            ) : null}

            <IconButton
              label="分享 / 导出"
              onClick={() => {
                saveRef.current();
                actions.openShare({ cardId });
              }}
              className={cn('rounded-xl', peek ? 'h-8 w-8' : 'h-9 w-9')}
            >
              <Icon name="share" className={peek ? 'h-[16px] w-[16px]' : 'h-[18px] w-[18px]'} />
            </IconButton>
          </div>
        </div>
      </header>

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

      {/* 文档内查找与替换浮条 */}
      {docFindOpen ? (
        <div
          data-doc-find-bar="true"
          className="shrink-0 border-b border-line bg-surface/95 px-3 py-2 backdrop-blur-md"
        >
          <div className="mx-auto flex max-w-[740px] flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              <div className="relative flex min-w-0 flex-1 items-center">
                <input
                  ref={docFindInputRef}
                  type="text"
                  value={docFindQuery}
                  onChange={(e) => {
                    setDocFindQuery(e.target.value);
                    setDocFindIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      jumpDocFindMatch(e.shiftKey ? docFindIdx - 1 : docFindIdx + 1);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setDocFindOpen(false);
                    }
                  }}
                  placeholder="查找内容…"
                  className="h-9 w-full rounded-xl border border-line bg-paper px-3 pr-16 text-[13px] text-ink-900 outline-none focus:border-accent-500"
                />
                <span className="pointer-events-none absolute right-2.5 font-mono text-[11px] tabular-nums text-ink-400">
                  {docFindResult.error
                    ? '正则错'
                    : docFindMatches.length > 0
                      ? `${Math.min(docFindIdx + 1, docFindMatches.length)}/${docFindMatches.length}`
                      : docFindQuery
                        ? '0/0'
                        : ''}
                </span>
              </div>
              <button
                type="button"
                aria-pressed={docFindCaseSensitive}
                onClick={() => setDocFindCaseSensitive((v) => !v)}
                className={cn(
                  'press h-9 shrink-0 rounded-lg border px-2 font-mono text-[11.5px] font-medium',
                  docFindCaseSensitive
                    ? 'border-accent-400 bg-accent-50 text-accent-700'
                    : 'border-line bg-paper text-ink-500',
                )}
              >
                Aa
              </button>
              <button
                type="button"
                aria-pressed={docFindRegex}
                onClick={() => setDocFindRegex((v) => !v)}
                className={cn(
                  'press h-9 shrink-0 rounded-lg border px-2 font-mono text-[11.5px] font-medium',
                  docFindRegex
                    ? 'border-accent-400 bg-accent-50 text-accent-700'
                    : 'border-line bg-paper text-ink-500',
                )}
              >
                .*
              </button>
              <button
                type="button"
                aria-label="上一个匹配"
                disabled={docFindMatches.length === 0}
                onClick={() => jumpDocFindMatch(docFindIdx - 1)}
                className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-paper text-ink-600 disabled:opacity-40"
              >
                <Icon name="chevronUp" className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="下一个匹配"
                disabled={docFindMatches.length === 0}
                onClick={() => jumpDocFindMatch(docFindIdx + 1)}
                className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-paper text-ink-600 disabled:opacity-40"
              >
                <Icon name="chevronDown" className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="关闭查找替换"
                onClick={() => setDocFindOpen(false)}
                className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink-400 active:bg-black/[0.06]"
              >
                <Icon name="close" className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={docFindReplace}
                onChange={(e) => setDocFindReplace(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleDocReplace(false);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setDocFindOpen(false);
                  }
                }}
                placeholder="替换为…"
                className="h-9 min-w-0 flex-1 rounded-xl border border-line bg-paper px-3 text-[13px] text-ink-900 outline-none focus:border-accent-500"
              />
              <button
                type="button"
                disabled={docFindMatches.length === 0 || Boolean(docFindResult.error)}
                onClick={() => handleDocReplace(false)}
                className="press h-9 shrink-0 rounded-xl border border-line bg-paper px-3 text-[12px] font-medium text-ink-800 disabled:opacity-40"
              >
                替换
              </button>
              <button
                type="button"
                disabled={docFindMatches.length === 0 || Boolean(docFindResult.error)}
                onClick={() => handleDocReplace(true)}
                className="press h-9 shrink-0 rounded-xl bg-ink-950 px-3 text-[12px] font-medium text-white disabled:opacity-40"
              >
                全部
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* 纯粹白纸滚动区：不含反链面板与冗余胶囊，全部操作收归底部 */}
      <div
        className={cn(
          'min-h-0 flex-1 overflow-y-auto',
          typewriterMode && 'lumir-typewriter-focus',
        )}
        style={{ paddingBottom: `${typewriterMode ? Math.max(contentPaddingBottom, 260) : contentPaddingBottom}px` }}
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
        <div
          className={cn(
            'mx-auto w-full',
            peek ? 'max-w-[720px] px-5 pt-4' : 'max-w-[740px] px-5 pt-5 min-[760px]:px-10 min-[760px]:pt-8',
          )}
        >
          {/* 页面封面 & 图标/属性/别名触发行（触控常驻，无 hover 依赖） */}
          <DocPageCover card={card} compact={peek} />
          <DocPageMetaActions
            card={card}
            library={homeLibrary}
            showProps={showPropsPanel}
            onToggleProps={() => setShowPropsPanel((v) => !v)}
          />

          {/* Notion 风格大标题（数据上即文档一级标题 H1） */}
          <input
            value={title}
            onChange={(event) => handleTitleChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                focusBodyFromTitle();
              }
            }}
            placeholder="无标题"
            aria-label="卡片标题（文档一级标题）"
            autoComplete="off"
            data-doc-title="true"
            data-title-color={titleColorId}
            className={cn(
              'w-full border-0 bg-transparent p-0 font-bold tracking-[-0.022em] placeholder:text-ink-300 focus:outline-none',
              titleColorObj.className,
              titleAlign === 'center' ? 'text-center' : 'text-left',
              peek ? 'mb-1.5 text-[21px] leading-[1.35]' : 'mb-2 text-[26px] leading-[1.28] min-[760px]:text-[28px]',
            )}
          />

          {/* 轻量元信息行：只保留时间与字数，不再堆叠主库/视图徽章 */}
          <div className="mb-4 flex min-w-0 items-center gap-x-1.5 border-b border-line-soft/80 pb-3 text-micro text-ink-400 animate-fade-slide">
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
            <span className="shrink-0 font-mono tabular-nums">{stats.chars} 字</span>
            {peek ? (
              <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px]">
                <span className={cn('h-1.5 w-1.5 rounded-full', saveTone)} />
                {saveState === 'error' || saveState === 'saving' ? (
                  <span className={saveState === 'error' ? 'font-medium text-rose-600' : 'text-ink-400'}>
                    {saveLabel}
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>

          {showPropsPanel ? (
            <DocPropertiesPanel card={card} library={homeLibrary} />
          ) : null}

          <div ref={editorStageRef} className="relative pl-4 pr-5 min-[760px]:pl-5 min-[760px]:pr-7">
            {/* 移动端触控友好 H2–H6 标题折叠三角 + 折叠胶囊 + 右侧 ••• 章节菜单（无 hover 依赖） */}
            {headingOverlayItems.map(({ target, top, collapsed }) => (
              <div key={target.id} className="pointer-events-none">
                <button
                  type="button"
                  style={{ top, left: -4 }}
                  aria-label={collapsed ? `展开章节 ${target.title}` : `折叠章节 ${target.title}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleHeadingFold(target.id);
                  }}
                  className={cn(
                    'press pointer-events-auto absolute z-20 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md transition-colors',
                    collapsed
                      ? 'bg-accent-50 text-accent-700'
                      : 'text-ink-400 active:bg-black/[0.06] active:text-ink-800',
                  )}
                >
                  <Icon
                    name={collapsed ? 'chevronRight' : 'chevronDown'}
                    className="h-3.5 w-3.5"
                  />
                </button>
                {collapsed && target.bodyCount > 0 ? (
                  <button
                    type="button"
                    style={{ top, right: 30 }}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleHeadingFold(target.id);
                    }}
                    className="press pointer-events-auto absolute z-20 -translate-y-1/2 rounded-full bg-accent-50 px-2 py-0.5 text-[10.5px] font-medium text-accent-700 shadow-hairline"
                  >
                    展开 {target.bodyCount} 块
                  </button>
                ) : null}
                <button
                  type="button"
                  style={{ top, right: -4 }}
                  aria-label={`章节操作：${target.title}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSectionSheetTarget(target);
                  }}
                  className="press pointer-events-auto absolute z-20 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-ink-300 active:bg-black/[0.06] active:text-ink-800"
                >
                  <Icon name="more" className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}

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
            {/* 行内 #标签 轻量补全：仅联想已有高频标签，不拦截 Markdown 标题（# + 空格 / ##） */}
            <SuggestionMenuController
              triggerCharacter="#"
              getItems={async (query): Promise<DefaultReactSuggestionItem[]> => {
                if (query.startsWith('#') || /\s/.test(query)) return [];
                const q = query.trim().toLowerCase();
                const allTags = selectTagCounts(state.db);
                if (allTags.length === 0) return [];
                const matched = (
                  q ? allTags.filter((entry) => entry.tag.toLowerCase().includes(q)) : allTags
                ).slice(0, 8);
                return matched.map((entry) => ({
                  title: `#${entry.tag}`,
                  subtext: `${entry.count} 张卡片`,
                  group: '已有 #标签',
                  onItemClick: () => {
                    editor.insertInlineContent([`#${entry.tag} `]);
                  },
                }));
              }}
            />

            {/* P1-4：键盘流 [[ 与中文 【【 双链卡片搜索 / 引用胶囊 / 全文内嵌 / 一键新建 */}
            {(['[[', '【【'] as const).map((trigger) => (
              <SuggestionMenuController
                key={trigger}
                triggerCharacter={trigger}
                getItems={async (query): Promise<DefaultReactSuggestionItem[]> => {
                  const q = query.trim().toLowerCase();
                  const libTitleMap = new Map(state.db.libraries.map((l) => [l.id, `${l.icon} ${l.title}`]));
                  const candidates = state.db.cards
                    .filter((c) => c.triageStatus !== 'trashed' && c.id !== card.id)
                    .map((c) => ({
                      card: c,
                      title: cardLabel(c),
                      lib: libTitleMap.get(c.libraryId) ?? '未归类',
                    }))
                    .filter((entry) => {
                      if (!q) return true;
                      const body = entry.card.cardType === 'note' ? entry.card.payload.text.toLowerCase() : '';
                      return entry.title.toLowerCase().includes(q) || body.includes(q);
                    })
                    .sort((a, b) => b.card.updatedAt - a.card.updatedAt);

                  const items: DefaultReactSuggestionItem[] = [];

                  for (const entry of candidates.slice(0, 7)) {
                    items.push({
                      title: entry.title,
                      subtext: `行内引用 · ${entry.lib}`,
                      group: '引用卡片（胶囊）',
                      onItemClick: () => {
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
                        const pos = editor.getTextCursorPosition();
                        editor.insertBlocks(
                          [
                            {
                              type: 'cardEmbed',
                              props: {
                                cardId: entry.card.id,
                                label: entry.title,
                                collapsed: false,
                              },
                            },
                          ],
                          pos.block,
                          'after',
                        );
                      },
                    });
                  }

                  // 当输入含 `#`（例如 `卡片名#章节`）时，提供局部标题/区块引用补全
                  const hashIdx = query.indexOf('#');
                  if (hashIdx >= 0) {
                    const cardPart = query.slice(0, hashIdx).trim().toLowerCase();
                    const anchorPart = query.slice(hashIdx + 1).trim().toLowerCase();
                    const matchingHosts = state.db.cards
                      .filter((c): c is NoteCard => c.cardType === 'note' && c.triageStatus !== 'trashed')
                      .filter((c) => !cardPart || cardLabel(c).toLowerCase().includes(cardPart))
                      .slice(0, 3);
                    for (const host of matchingHosts) {
                      const hostTitle = cardLabel(host);
                      const hostDoc = host.id === card.id ? { version: 1 as const, blocks: getBlocks() } : host.payload.doc;
                      const targets = listCardReferenceTargets(hostDoc).filter((t) =>
                        anchorPart ? t.label.toLowerCase().includes(anchorPart) : true,
                      );
                      for (const t of targets.slice(0, 5)) {
                        items.push({
                          title: `${hostTitle} › ${t.label}`,
                          subtext: `局部引用 · ${t.kind === 'heading' ? `H${t.level ?? 2}` : t.kind === 'section' ? '节' : '块'}`,
                          group: '局部章节/块引用',
                          onItemClick: () => {
                            editor.insertInlineContent([
                              {
                                type: 'cardLink',
                                props: {
                                  cardId: host.id,
                                  label: hostTitle,
                                  blockId: t.blockId,
                                  anchorLabel: t.label,
                                  scope: t.kind === 'heading' || t.kind === 'section' ? 'section' : 'block',
                                },
                              } as never,
                              ' ',
                            ]);
                          },
                        });
                      }
                    }
                  }

                  const exactExists =
                    q.length > 0 && candidates.some((e) => e.title.trim().toLowerCase() === q);
                  if (query.trim().length > 0 && !exactExists) {
                    const nextTitle = query.trim();
                    items.push({
                      title: `新建卡片「${nextTitle}」并引用`,
                      subtext: '立即在当前主库建卡并插入双链胶囊',
                      group: '快速新建',
                      onItemClick: () => {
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
          </BlockNoteView>
          </SectionEditorContext.Provider>
          </div>
        </div>
      </div>

      {/* 底部拇指热区工具坞（Dock）：所有格式 / 插入 / 反链 / 目录 / 文档选项全部收归于此 */}
      <div
        ref={dockRef}
        data-editor-dock="true"
        style={keyboardInset > 0 ? { marginBottom: `${keyboardInset}px` } : undefined}
        className={cn(
          'relative z-30 shrink-0 border-t border-line-soft bg-surface/96 backdrop-blur-xl',
          keyboardInset === 0 && 'pb-safe',
        )}
      >
        {inlineAiOpen ? (
          <div className="border-b border-line-soft/70 bg-paper/60 pt-2">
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
          </div>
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

        <div className="no-scrollbar mx-auto flex h-12 max-w-[740px] items-center gap-0.5 overflow-x-auto px-1.5">
          <button
            type="button"
            aria-label="撤销"
            title={`撤销 (${modShortcut('Z')})`}
            disabled={!historyState.undo}
            onMouseDown={keepEditorSelection}
            onClick={handleUndo}
            className="press grid h-10 w-8 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-950 disabled:opacity-30"
          >
            <Icon name="undo" className="h-[17px] w-[17px]" />
          </button>
          <button
            type="button"
            aria-label="重做"
            title={`重做 (${modShiftShortcut('Z')})`}
            disabled={!historyState.redo}
            onMouseDown={keepEditorSelection}
            onClick={handleRedo}
            className="press grid h-10 w-8 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-950 disabled:opacity-30"
          >
            <Icon name="redo" className="h-[17px] w-[17px]" />
          </button>

          <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />

          <button
            type="button"
            aria-label="插入内容块"
            aria-expanded={editorSheet === 'insert'}
            data-dock-insert="true"
            onMouseDown={keepEditorSelection}
            onClick={() => toggleEditorSheet('insert')}
            className={cn(
              'press inline-flex h-10 shrink-0 items-center gap-1 rounded-xl px-2 text-[12px] font-medium transition-colors',
              editorSheet === 'insert'
                ? 'bg-ink-900 text-white'
                : 'text-ink-700 hover:bg-black/[0.05]',
            )}
          >
            <Icon name="plus" className="h-[17px] w-[17px]" />
            <span>插入</span>
          </button>

          <button
            type="button"
            aria-label="文字与标题样式"
            aria-expanded={editorSheet === 'style'}
            data-dock-style="true"
            onMouseDown={keepEditorSelection}
            onClick={() => toggleEditorSheet('style')}
            className={cn(
              'press relative inline-flex h-10 shrink-0 items-center gap-1 rounded-xl px-2 text-[12px] font-medium transition-colors',
              editorSheet === 'style'
                ? 'bg-ink-900 text-white'
                : 'text-ink-700 hover:bg-black/[0.05]',
            )}
          >
            <span className="font-serif text-[15px] font-semibold leading-none tracking-tight">Aa</span>
            <span className="hidden min-[380px]:inline">样式</span>
            {hasActiveStyle && editorSheet !== 'style' ? (
              <span className="absolute right-1 top-2 h-1.5 w-1.5 rounded-full bg-accent-500" />
            ) : null}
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
              'press inline-flex h-10 shrink-0 items-center justify-center gap-1 rounded-xl px-2 text-[12px] font-medium transition-colors',
              inlineAiOpen
                ? 'bg-accent-600 text-white'
                : hasTextSelection
                  ? 'bg-accent-50 font-semibold text-accent-700 ring-1 ring-accent-200'
                  : 'text-accent-600 hover:bg-accent-50',
            )}
          >
            <Icon name="sparkles" className="h-[16px] w-[16px]" />
            <span>{hasTextSelection ? '改写' : 'AI'}</span>
          </button>

          {activeHeadingId ? (
            <button
              type="button"
              aria-label="当前章节操作"
              title="章节操作"
              onMouseDown={keepEditorSelection}
              onClick={() => {
                const target = headingFoldTargets.find((item) => item.id === activeHeadingId);
                if (target) setSectionSheetTarget(target);
              }}
              className="press inline-flex h-10 w-9 shrink-0 items-center justify-center gap-1 rounded-xl bg-accent-50/75 text-[12px] font-medium text-accent-700 min-[430px]:w-auto min-[430px]:px-2.5"
            >
              <Icon name="heading" className="h-3.5 w-3.5" />
              <span className="hidden min-[430px]:inline">章节</span>
            </button>
          ) : null}

          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label="关联、目录与文档选项"
              aria-expanded={editorSheet === 'context'}
              data-dock-context="true"
              onMouseDown={keepEditorSelection}
              onClick={() => toggleEditorSheet('context', 'backlinks')}
              className={cn(
                'press relative inline-flex h-10 shrink-0 items-center gap-1 rounded-xl px-2 text-[12px] font-medium transition-colors',
                editorSheet === 'context'
                  ? 'bg-ink-900 text-white'
                  : 'text-ink-700 hover:bg-black/[0.05]',
              )}
            >
              <Icon name="link" className="h-[16px] w-[16px]" />
              <span className="hidden min-[380px]:inline">关联</span>
              {backlinksCount > 0 ? (
                <span
                  className={cn(
                    'rounded-full px-1.5 font-mono text-[10px] font-semibold tabular-nums leading-4',
                    editorSheet === 'context'
                      ? 'bg-white/20 text-white'
                      : 'bg-accent-50 text-accent-700',
                  )}
                >
                  {backlinksCount}
                </span>
              ) : null}
            </button>

            {keyboardInset > 0 ? (
              <button
                type="button"
                aria-label="收起键盘"
                onMouseDown={(event) => event.preventDefault()}
                onClick={blurActiveElement}
                className="press grid h-10 w-9 shrink-0 place-items-center rounded-xl text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
              >
                <Icon name="keyboard" className="h-[18px] w-[18px]" />
              </button>
            ) : null}
          </div>
        </div>
      </div>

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

      {/* 移动端章节操作 Bottom Sheet */}
      {sectionSheetTarget ? (
        <SectionActionsSheet
          open
          blockId={sectionSheetTarget.id}
          level={sectionSheetTarget.level}
          title={sectionSheetTarget.title}
          bodyCount={sectionSheetTarget.bodyCount}
          collapsed={collapsedHeadings.has(sectionSheetTarget.id)}
          onToggleCollapse={() => toggleHeadingFold(sectionSheetTarget.id)}
          onCopyRef={() =>
            sectionEditorActions.onCopySectionRef(
              sectionSheetTarget.id,
              sectionSheetTarget.title,
            )
          }
          onExtract={(mode) =>
            sectionEditorActions.onExtractSection(sectionSheetTarget.id, mode)
          }
          onClose={() => setSectionSheetTarget(null)}
        />
      ) : null}

      {/* 单卡本地版本快照历史弹窗 */}
      {historyOpen ? (
        <CardHistoryModal
          cardId={cardId}
          currentTitle={title}
          currentMarkdown={markdownFromBlocks(getBlocks())}
          onRestore={handleRestoreSnapshot}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}

      {/* 统一底部弹出框（插入 / 样式 / 关联与文档）：全部操作落在手机拇指热区 */}
      {editorSheet && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[135] flex flex-col justify-end"
              data-editor-sheet={editorSheet}
            >
              <button
                type="button"
                aria-label="关闭弹出框"
                onClick={() => setEditorSheet(null)}
                className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[1.5px]"
              />
              <div
                role="dialog"
                aria-modal="true"
                aria-label={
                  editorSheet === 'insert'
                    ? '插入内容块'
                    : editorSheet === 'style'
                      ? '样式与格式'
                      : '关联与文档'
                }
                className="animate-sheet-up relative z-10 flex max-h-[78dvh] w-full flex-col overflow-hidden rounded-t-[24px] border-t border-line bg-surface pb-safe shadow-sheet sm:mx-auto sm:max-w-[540px]"
              >
                <div className="flex h-5 shrink-0 items-center justify-center">
                  <span className="h-1 w-9 rounded-full bg-ink-200" />
                </div>

                {/* 标题行 / Context 分段切换 */}
                {editorSheet === 'context' ? (
                  <div className="shrink-0 border-b border-line-soft px-4 pb-2.5 pt-0.5">
                    <div className="grid grid-cols-3 gap-1 rounded-xl bg-paper-deep/90 p-1">
                      {(
                        [
                          { id: 'backlinks', label: '反链与关联', count: backlinksCount },
                          { id: 'outline', label: '目录', count: stats.outline.length },
                          { id: 'actions', label: '文档操作', count: 0 },
                        ] as const
                      ).map((item) => {
                        const active = contextTab === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setContextTab(item.id)}
                            className={cn(
                              'press flex h-9 items-center justify-center gap-1 rounded-lg text-[12.5px] font-medium transition-colors',
                              active
                                ? 'bg-surface text-ink-950 shadow-hairline'
                                : 'text-ink-500 hover:text-ink-800',
                            )}
                          >
                            <span>{item.label}</span>
                            {item.count > 0 ? (
                              <span
                                className={cn(
                                  'font-mono text-[10.5px] tabular-nums',
                                  active ? 'text-accent-600' : 'text-ink-400',
                                )}
                              >
                                {item.count}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center justify-between border-b border-line-soft px-4 pb-2.5">
                    <h2 className="text-[15px] font-semibold tracking-tight text-ink-900">
                      {editorSheet === 'insert' ? '插入内容块' : '样式与格式'}
                    </h2>
                    <button
                      type="button"
                      aria-label="关闭"
                      onClick={() => setEditorSheet(null)}
                      className="press grid h-8 w-8 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05] hover:text-ink-800"
                    >
                      <Icon name="close" className="h-4 w-4" />
                    </button>
                  </div>
                )}

                <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-4">
                  {editorSheet === 'insert' ? (
                    <InsertPanel
                      onPick={runInsertAction}
                      busy={busy}
                      prefs={state.db.prefs}
                      onPickWidget={(preset) => {
                        setEditorSheet(null);
                        saveRef.current();
                        actions.createInteractiveCard(preset, {
                          libraryId: card.libraryId,
                          folderId: card.folderId ?? null,
                        });
                      }}
                      onPickTemplate={(tpl) => {
                        setEditorSheet(null);
                        saveRef.current();
                        actions.createCustomCardFromTemplate(tpl, {
                          libraryId: card.libraryId,
                          folderId: card.folderId ?? null,
                        });
                      }}
                      onOpenStudio={() => {
                        setEditorSheet(null);
                        saveRef.current();
                        actions.openCustomStudio();
                      }}
                    />
                  ) : null}

                  {editorSheet === 'style' ? (
                    <div className="space-y-5">
                      <div>
                        <p className="mb-2 text-[11.5px] font-semibold tracking-wide text-ink-400">
                          文字样式
                        </p>
                        <div className="grid grid-cols-5 gap-1.5">
                          {STYLE_CHIPS.map((chip) => (
                            <button
                              key={chip.key}
                              type="button"
                              aria-pressed={activeStyles[chip.key]}
                              onMouseDown={keepEditorSelection}
                              onClick={() => toggleStyle(chip.key)}
                              className={cn(
                                'press flex min-h-[44px] items-center justify-center rounded-xl border px-1 text-[12px] transition-colors',
                                chip.className,
                                activeStyles[chip.key]
                                  ? 'border-accent-400 bg-accent-50 text-accent-700'
                                  : 'border-line-soft bg-paper/75 text-ink-700 hover:bg-paper-deep',
                              )}
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <p className="mb-2 text-[11.5px] font-semibold tracking-wide text-ink-400">
                          段落与块
                        </p>
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                          {MORE_ITEMS.filter((item) => Boolean(item.blockType)).map((item) => {
                            const active =
                              Boolean(item.blockType) &&
                              blockType === item.blockType &&
                              (item.blockType !== 'heading' || item.props?.level === headingLevel);
                            return (
                              <button
                                key={item.key}
                                type="button"
                                onMouseDown={keepEditorSelection}
                                onClick={() => handleMoreAction(item.key)}
                                className={cn(
                                  'press flex min-h-[44px] items-center gap-2 rounded-xl border px-3 text-left text-[13px] transition-colors',
                                  active
                                    ? 'border-accent-400 bg-accent-50 font-medium text-accent-700'
                                    : 'border-line-soft bg-paper/75 text-ink-700 hover:bg-paper-deep',
                                )}
                              >
                                <Icon name={item.icon} className="h-4 w-4 shrink-0 text-ink-400" />
                                <span className="truncate">{item.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-3 border-t border-line-soft pt-4">
                        <div>
                          <p className="mb-2 text-[11.5px] font-semibold tracking-wide text-ink-400">
                            标题颜色
                          </p>
                          <div className="flex flex-wrap items-center gap-2.5">
                            {DOC_TITLE_COLOR_META.map((col) => (
                              <button
                                key={col.id}
                                type="button"
                                aria-label={`标题颜色：${col.label}`}
                                onClick={() => actions.setCardTitleStyle(cardId, { titleColor: col.id })}
                                style={{ backgroundColor: col.swatch }}
                                className={cn(
                                  'press h-9 w-9 rounded-full transition-transform',
                                  titleColorId === col.id &&
                                    'ring-2 ring-accent-500 ring-offset-2 ring-offset-surface',
                                )}
                              />
                            ))}
                          </div>
                        </div>

                        <div>
                          <p className="mb-2 text-[11.5px] font-semibold tracking-wide text-ink-400">
                            标题对齐
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            {(['left', 'center'] as const).map((align) => (
                              <button
                                key={align}
                                type="button"
                                onClick={() => actions.setCardTitleStyle(cardId, { titleAlign: align })}
                                className={cn(
                                  'press flex min-h-[44px] items-center justify-center rounded-xl border text-[13.5px] font-medium',
                                  titleAlign === align
                                    ? 'border-accent-300 bg-accent-50 text-accent-700'
                                    : 'border-line-soft bg-paper/75 text-ink-700',
                                )}
                              >
                                {align === 'left' ? '左对齐' : '居中对齐'}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {editorSheet === 'context' && contextTab === 'backlinks' ? (
                    <div className="space-y-4">
                      <BacklinksPanel
                        cardId={card.id}
                        variant="sheet"
                        onBeforeNavigate={() => {
                          setEditorSheet(null);
                          saveRef.current();
                        }}
                      />
                      <AmbientRelatedPane
                        cardId={card.id}
                        onBeforeNavigate={() => {
                          setEditorSheet(null);
                          saveRef.current();
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setEditorSheet(null);
                          saveRef.current();
                          actions.openMountView(cardId);
                        }}
                        className="press flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-line bg-paper text-[13px] font-medium text-ink-700 hover:bg-paper-deep"
                      >
                        <Icon name="pinView" className="h-4 w-4 text-ink-500" />
                        <span>挂载到空间视图</span>
                      </button>
                    </div>
                  ) : null}

                  {editorSheet === 'context' && contextTab === 'outline' ? (
                    stats.outline.length === 0 ? (
                      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong/80 bg-paper/40 px-5 py-7 text-center">
                        <p className="text-caption font-medium text-ink-600">还没有标题目录</p>
                        <p className="mt-1 text-micro text-ink-400">
                          在底部「Aa 样式」里选择 H1 / H2 / H3 即可自动生成目录。
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {stats.outline.map((item, index) => (
                          <button
                            key={item.id ?? index}
                            type="button"
                            disabled={!item.id}
                            onClick={() => jumpToHeading(item.id)}
                            style={{ paddingLeft: `${12 + (item.level - 1) * 14}px` }}
                            className="press flex min-h-[44px] w-full items-center gap-2 rounded-xl pr-3 text-left text-[13.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950 disabled:opacity-45"
                          >
                            <span className="font-mono text-[11px] text-ink-400">H{item.level}</span>
                            <span className="truncate">{item.text}</span>
                          </button>
                        ))}
                      </div>
                    )
                  ) : null}

                  {editorSheet === 'context' && contextTab === 'actions' ? (
                    <div className="space-y-3">
                      <div className="overflow-hidden rounded-2xl border border-line-soft bg-paper/55 divide-y divide-line-soft">
                        <button
                          type="button"
                          onClick={() => {
                            setEditorSheet(null);
                            setDocFindOpen(true);
                            window.requestAnimationFrame(() => docFindInputRef.current?.focus());
                          }}
                          className="press flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80"
                        >
                          <Icon name="search" className="h-4 w-4 text-ink-500" />
                          <span className="min-w-0 flex-1">查找与替换</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditorSheet(null);
                            toggleTypewriterMode();
                          }}
                          className="press flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80"
                        >
                          <Icon name="sparkles" className="h-4 w-4 text-accent-600" />
                          <span className="min-w-0 flex-1">专注打字机模式</span>
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[11px] font-medium',
                              typewriterMode ? 'bg-accent-50 text-accent-700' : 'bg-paper-deep text-ink-400',
                            )}
                          >
                            {typewriterMode ? '已开启' : '关闭'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditorSheet(null);
                            saveRef.current();
                            setHistoryOpen(true);
                          }}
                          className="press flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80"
                        >
                          <Icon name="clock" className="h-4 w-4 text-ink-500" />
                          <span className="min-w-0 flex-1">版本历史与差异恢复</span>
                        </button>
                        {isModuleEnabled(state.db.prefs, 'note_templates') ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditorSheet(null);
                                saveRef.current();
                                window.dispatchEvent(
                                  new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                                    detail: {
                                      mode: 'insert',
                                      targetCardId: cardId,
                                      libraryId: card.libraryId,
                                      folderId: card.folderId ?? null,
                                    },
                                  }),
                                );
                              }}
                              className="press flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80"
                            >
                              <Icon name="layers" className="h-4 w-4 text-ink-500" />
                              <span className="min-w-0 flex-1">插入笔记模板</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditorSheet(null);
                                saveRef.current();
                                window.dispatchEvent(
                                  new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                                    detail: {
                                      mode: 'create',
                                      saveFromCardId: cardId,
                                      libraryId: card.libraryId,
                                      folderId: card.folderId ?? null,
                                    },
                                  }),
                                );
                              }}
                              className="press flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80"
                            >
                              <Icon name="plus" className="h-4 w-4 text-ink-500" />
                              <span className="min-w-0 flex-1">将此卡片存为模板</span>
                            </button>
                          </>
                        ) : null}
                        {state.db.prefs.enableFlashcardsReview === true ? (
                          <button
                            type="button"
                            disabled={flashcardBusy}
                            onClick={() => void handleGenerateFlashcards()}
                            className="press flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80 disabled:opacity-50"
                          >
                            <Icon name="sparkles" className="h-4 w-4 text-accent-600" />
                            <span className="min-w-0 flex-1">
                              {flashcardBusy ? '正在生成闪卡…' : 'AI 生成 FSRS 闪卡'}
                            </span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            setEditorSheet(null);
                            handleMoreAction('copy-markdown');
                          }}
                          className="press flex min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80"
                        >
                          <Icon name="copy" className="h-4 w-4 text-ink-500" />
                          <span className="min-w-0 flex-1">复制为 Markdown</span>
                        </button>
                        {!peek ? (
                          <button
                            type="button"
                            onClick={() => {
                              setEditorSheet(null);
                              saveRef.current();
                              actions.setEditorMode('peek');
                            }}
                            className="press hidden min-h-[48px] w-full items-center gap-3 px-3.5 text-left text-[13.5px] font-medium text-ink-800 hover:bg-paper-deep/80 min-[760px]:flex"
                          >
                            <Icon name="columns" className="h-4 w-4 text-ink-500" />
                            <span className="min-w-0 flex-1">切换为侧栏伴随预览</span>
                          </button>
                        ) : null}
                      </div>

                      {headingFoldTargets.length >= 2 ? (
                        <div>
                          <p className="mb-2 px-0.5 text-[11.5px] font-semibold tracking-wide text-ink-400">
                            按章节拆分（检测到 {headingFoldTargets.length} 个章节）
                          </p>
                          <div className="space-y-1.5">
                            {(
                              [
                                { mode: 'embed', label: '拆分并原地留内嵌预览' },
                                { mode: 'link', label: '拆分并原地留双链胶囊' },
                                { mode: 'keep', label: '拆分（保留原文内容）' },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.mode}
                                type="button"
                                onClick={() => {
                                  setEditorSheet(null);
                                  saveRef.current();
                                  actions.splitCardIntoCards(cardId, { replaceMode: opt.mode });
                                }}
                                className="press flex min-h-[44px] w-full items-center gap-2.5 rounded-xl bg-paper px-3.5 text-left text-[13px] font-medium text-ink-800 hover:bg-paper-deep"
                              >
                                <Icon name="arrowUpRight" className="h-4 w-4 text-accent-600" />
                                <span>{opt.label}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export default DocEditorSheet;