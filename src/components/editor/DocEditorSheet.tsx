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

import { useApp } from '@/app/store';
import { EDITOR_INSERT_MARKDOWN_EVENT, type EditorInsertMarkdownDetail } from '@/app/events';
import { DEFAULT_AI_PREFS } from '@/domain/migrate';
import { Icon, type IconName } from '@/components/Icon';
import { Button, IconButton, cn } from '@/components/ui';
import { blockPlainText, docHasContent, docStats, markdownFromBlocks, smartBlocksFromText } from '@/domain/richdoc';
import type { DocStats } from '@/domain/richdoc';
import { selectCardLocations, selectLibrary, selectTagCounts } from '@/domain/selectors';
import { cardLabel, type NoteCard, type RichBlock } from '@/domain/types';
import { dayKeyOfTimestamp, formatMonthDay, timeOfTimestamp, toTimestamp } from '@/lib/date';
import type { Block } from '@blocknote/core';
import { writeClipboard } from '@/lib/clipboard';
import {
  IMAGE_FILE_ACCEPT,
  IMAGE_PREVIEW_WIDTH_MAX,
  IMAGE_PREVIEW_WIDTH_MIN,
  clampImagePreviewWidth,
  formatImageDisplaySize,
  imageDisplaySizeOf,
  imageFileToDataUrl,
  isImageFileLike,
} from '@/lib/image';
import { BacklinksPanel } from './BacklinksPanel';
import { createHashtagHighlightExtension } from './hashtagExtension';
import { ImageActionSheet, ImageLightbox, type ImageActionTarget } from './ImageActionSheet';
import { InlineAiBar } from './InlineAiBar';
import { InsertPanel, type InsertAction } from './InsertPanel';
import { schema, type EditorPartialBlock } from './schema';
import { modShiftShortcut, modShortcut } from '@/lib/platform';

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
  const initialBlocks = useMemo<EditorPartialBlock[]>(() => {
    const blocks = (card?.payload.doc?.blocks ?? []) as unknown as EditorPartialBlock[];
    if (blocks.length > 0) return blocks;
    return [{ type: 'paragraph', content: [] } as unknown as EditorPartialBlock];
    // 组件由 host 用 key={cardId} 挂载，cardId 变化会重建编辑器
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inlineTagClickRef = useRef<(tag: string) => void>(() => {});
  const hashtagExtension = useMemo(
    () => createHashtagHighlightExtension((tag) => inlineTagClickRef.current(tag)),
    [],
  );

  const editor = useCreateBlockNote(
    {
      schema,
      initialContent: initialBlocks,
      dictionary: DICTIONARY,
      uploadFile: (file) => imageFileToDataUrl(file),
      extensions: [hashtagExtension],
    },
    [cardId],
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
    return blockPlainText(first as unknown as RichBlock);
  });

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
    return 'saved';
  }, [actions, cardId, getBlocks]);

  const saveRef = useRef(commitSave);
  saveRef.current = commitSave;
  inlineTagClickRef.current = (tag: string) => {
    saveRef.current();
    actions.setTagFilter(tag);
    if (!peek) actions.closeEditor();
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
    [actions, editor, finishInsert, insertBlocks, parseMarkdownToEditorBlocks, scheduleSave],
  );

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
        default:
          break;
      }
      finishInsert();
    },
    [finishInsert, insertBlocks],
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

  const toggleListType = useCallback(
    (target: 'bulletListItem' | 'checkListItem') => {
      try {
        const block = editor.getTextCursorPosition().block;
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
    [actions, editor, syncHistory, syncToolbar],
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
      setMenu(null);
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
      setMenu(null);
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

  // ⌘S 保存；⌘⇧J 文档内联 AI；Esc 逐层关闭（大图 → 图片菜单 → 菜单 → 内联 AI → 智能识别 → 插入面板 → 编辑器）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
      // BlockNote 自己的浮层（拖拽菜单 / 表格菜单）优先
      if (hasVisibleBlockNoteFloatingUI()) return;
      // 桌面伴随栏（peek）下：裸 Esc 不主动关掉右栏编辑器，留给外壳清除多选/浮层；全屏模式才关闭编辑器
      if (peek) return;
      // 编辑器是最内层模态：吃掉这次 Esc，避免白板 / 外壳再响应一次（一次 Esc 关两层）
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [actions, companionOverlayOpen, handleClose, imageAction, inlineAiOpen, insertOpen, lightbox, menu, openInlineAi, peek, scanOpen]);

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

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal={peek ? undefined : true}
      aria-label={peek ? '伴随式文档编辑器' : '文档编辑器'}
      data-doc-editor="true"
      onFocusCapture={() => setEditorFocused(true)}
      onBlurCapture={(event) => {
        if (!overlayRef.current?.contains(event.relatedTarget as Node | null)) {
          setEditorFocused(false);
        }
      }}
      className={cn(
        'absolute inset-0 flex flex-col overflow-hidden bg-surface',
      )}
    >
      {/* Notion 桌面端风格页头（仅中央卡片整页模式显示：返回 + 面包屑 + 侧栏预览 + 目录 + 导出 + 更多） */}
      {!peek ? (
        <header className="relative z-30 shrink-0 border-b border-line-soft bg-surface">
          <div className="flex h-11 items-center gap-1.5 px-4">
            <button
              type="button"
              onClick={handleClose}
              aria-label="返回上一页 (Esc)"
              title="返回列表 (Esc)"
              className="press inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="chevronLeft" className="h-3.5 w-3.5" />
              <span>返回</span>
            </button>

            <span className="h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />

            {/* Notion 式可点击面包屑：主库 › 当前卡片标题 */}
            <nav aria-label="页面路径" className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px]">
              <button
                type="button"
                onClick={() => {
                  saveRef.current();
                  actions.openVaultCards(card.libraryId);
                }}
                className="press inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
              >
                <span aria-hidden="true" className="text-[12.5px] leading-none">
                  {homeLibrary?.isSystem ? '📥' : (homeLibrary?.icon ?? '📥')}
                </span>
                <span className="max-w-[130px] truncate">{homeLibrary?.title ?? '未归类'}</span>
              </button>
              <Icon name="chevronRight" className="h-3 w-3 shrink-0 text-ink-300" />
              <span className="min-w-0 truncate font-medium text-ink-900">
                {title.trim() || '无标题卡片'}
              </span>
              <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-[11px] text-ink-400">
                <span
                  className={cn('h-1.5 w-1.5 rounded-full transition-colors', saveTone)}
                  aria-hidden="true"
                />
                <span aria-live="polite" className={saveState === 'error' ? 'font-medium text-rose-600' : undefined}>
                  {saveLabel}
                </span>
              </span>
            </nav>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  saveRef.current();
                  actions.setEditorMode('peek');
                }}
                title="切换为右侧侧栏预览（同时查看左侧笔记流或画布）"
                className="press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] font-medium text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
              >
                <Icon name="columns" className="h-3.5 w-3.5" />
                <span>侧栏预览</span>
              </button>

              <button
                type="button"
                aria-label={state.ui.desktopRightDock === 'ai' ? '关闭 Lumir AI' : '打开 Lumir AI'}
                aria-pressed={state.ui.desktopRightDock === 'ai'}
                title={`Lumir AI 对照当前卡片 (${modShortcut('J')})`}
                data-fullscreen-ai-toggle="true"
                onClick={() => {
                  saveRef.current();
                  if (state.ui.desktopRightDock === 'ai') actions.closeAiSheet();
                  else actions.openAiSheet({ scope: 'current' });
                }}
                className={cn(
                  'press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[12px] font-medium transition-colors',
                  state.ui.desktopRightDock === 'ai'
                    ? 'border-accent-200 bg-accent-50 text-accent-700'
                    : 'border-line bg-surface text-ink-600 hover:border-line-strong hover:text-ink-900',
                )}
              >
                <Icon
                  name="sparkles"
                  className={cn(
                    'h-3.5 w-3.5',
                    state.ui.desktopRightDock === 'ai' ? 'text-accent-600' : 'text-ink-400',
                  )}
                />
                <span>问 AI</span>
              </button>

              <IconButton
                size="xs"
                label="分享 / 导出"
                onClick={() => {
                  saveRef.current();
                  actions.openShare({ cardId });
                }}
              >
                <Icon name="share" className="h-[15px] w-[15px]" />
              </IconButton>
              <IconButton
                size="xs"
                label="文档目录"
                aria-expanded={menu === 'outline'}
                aria-haspopup="menu"
                onClick={() => toggleMenu('outline')}
                className={menu === 'outline' ? 'bg-accent-50 text-accent-700' : undefined}
              >
                <Icon name="list" className="h-[15px] w-[15px]" />
              </IconButton>
            </div>
          </div>

          {menu === 'outline' ? (
            <div
              role="menu"
              aria-label="文档目录"
              className="absolute right-4 top-full z-40 mt-1 flex max-h-[58vh] w-[280px] animate-pop-in flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-popover"
            >
              <div className="flex items-center justify-between border-b border-line-soft px-3 py-2">
                <span className="text-[12px] font-semibold text-ink-700">文档目录</span>
                <button
                  type="button"
                  aria-label="关闭目录"
                  onClick={() => setMenu(null)}
                  className="press rounded p-0.5 text-ink-400 hover:bg-black/[0.05] hover:text-ink-700"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="overflow-y-auto p-1">
                {stats.outline.length === 0 ? (
                  <p className="px-2 py-3 text-[12px] leading-5 text-ink-400">
                    还没有标题。在工具栏选择 H1 / H2 / H3 即可自动生成目录。
                  </p>
                ) : (
                  stats.outline.map((item, index) => (
                    <button
                      key={item.id ?? index}
                      type="button"
                      role="menuitem"
                      disabled={!item.id}
                      onClick={() => jumpToHeading(item.id)}
                      style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
                      className="flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-[12px] text-ink-600 hover:bg-paper-deep hover:text-ink-900 disabled:opacity-50"
                    >
                      <span className="font-mono text-[10.5px] text-ink-400">H{item.level}</span>
                      <span className="truncate">{item.text}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </header>
      ) : null}

      {/* 桌面端常驻顶部格式工具栏（替代手机端底部键盘附着条） */}
      <div
        ref={dockRef}
        className="relative z-30 shrink-0 border-b border-line-soft bg-paper/55"
      >
        <div className="flex h-9 items-center gap-0.5 px-2.5">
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
              <span>插入</span>
            </button>

            {insertOpen ? (
              <div className="absolute left-0 top-full z-40 mt-1.5">
                <InsertPanel onPick={runInsertAction} busy={busy} />
              </div>
            ) : null}
          </div>

          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />

          {/* 桌面直达行内样式（伴随窄栏保留高频 B/I/Code，全屏展开 U/S，绝不换行或溢出） */}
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
                  'press grid h-6 w-6 shrink-0 place-items-center rounded-md text-[12px] underline underline-offset-2 transition-colors',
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
                  'press grid h-6 w-6 shrink-0 place-items-center rounded-md text-[12px] line-through transition-colors',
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

          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />

          {/* 列表与待办 */}
          <button
            type="button"
            aria-label="无序列表"
            title="无序列表"
            aria-pressed={blockType === 'bulletListItem'}
            onMouseDown={keepEditorSelection}
            onClick={() => toggleListType('bulletListItem')}
            className={cn(
              'press grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors',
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
              'press grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors',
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
                <div className="border-t border-line-soft p-1">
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

          {/* 右侧：文档内联 AI */}
          <div className="ml-auto flex shrink-0 items-center">
            <button
              type="button"
              aria-label={hasTextSelection ? 'AI 改写选中文本' : '文档内联 AI 写作'}
              aria-expanded={inlineAiOpen}
              title={`${hasTextSelection ? 'AI 改写选中文本' : '文档内联 AI 写作'} (${modShiftShortcut('J')})`}
              data-doc-inline-ai-btn="true"
              onMouseDown={keepEditorSelection}
              onClick={openInlineAi}
              className={cn(
                'press inline-flex h-6 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors',
                inlineAiOpen
                  ? 'bg-ink-900 text-white hover:bg-ink-800'
                  : hasTextSelection
                    ? 'bg-accent-50 font-semibold text-accent-700 ring-1 ring-accent-200 hover:bg-accent-100'
                    : 'text-ink-600 hover:bg-black/[0.06] hover:text-accent-700',
              )}
            >
              <Icon name="sparkles" className="h-3.5 w-3.5 shrink-0" />
              <span>{hasTextSelection ? '改写' : peek ? 'AI' : 'AI 写作'}</span>
            </button>
          </div>
        </div>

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

      {/* 白纸滚动区：max-w 720，桌面流畅滚动 */}
      <div
        className="min-h-0 flex-1 overflow-y-auto pb-16"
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
            peek ? 'max-w-[720px] px-6 pt-5' : 'max-w-[780px] px-10 pt-8',
          )}
        >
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
            className={cn(
              'w-full border-0 bg-transparent p-0 font-bold tracking-[-0.022em] text-ink-950 placeholder:text-ink-300 focus:outline-none',
              peek ? 'mb-1.5 text-[21px] leading-[1.35]' : 'mb-3 text-[28px] leading-[1.28]',
            )}
          />

          {/* 元信息行：创建 / 修改时间 · 字数 · 主库 · 挂载数（完整时间在 title 里）。
              创建与修改相差 <60s 时只显示「创建于 …」，别让新卡片两行同一个时间。 */}
          <div className="mb-4 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-micro text-ink-400 animate-fade-slide">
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
            <span aria-hidden="true" className="text-ink-200">
              ·
            </span>
            <button
              type="button"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                actions.openLibraryPopover(cardId, rect.left, rect.bottom + 6);
              }}
              aria-label={`切换主库，当前主库：${homeLibrary?.title ?? '未归类'}`}
              title="点击切换这张卡的主库归属"
              className="press inline-flex h-6 min-w-0 max-w-[160px] items-center gap-1 rounded-md px-1 text-micro font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
            >
              <span aria-hidden="true" className="shrink-0">
                {homeLibrary?.isSystem ? '📥' : (homeLibrary?.icon ?? '📥')}
              </span>
              <span className="truncate">{homeLibrary?.title ?? '未归类'}</span>
              <Icon name="chevronDown" className="h-3 w-3 shrink-0 opacity-60" />
            </button>
            {mountedLocations.length > 0 ? (
              <>
                <span aria-hidden="true" className="text-ink-200">
                  ·
                </span>
                <span
                  className="min-w-0 truncate"
                  title={mountedLocations
                    .map((location) => `${location.libraryTitle} · ${location.viewTitle}`)
                    .join('\n')}
                >
                  在 {mountedLocations.length} 个视图里
                </span>
              </>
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
                <button
                  type="button"
                  aria-label="分享 / 导出"
                  title="分享 / 导出"
                  onClick={() => {
                    saveRef.current();
                    actions.openShare({ cardId });
                  }}
                  className="press grid h-6 w-6 place-items-center rounded-md text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800"
                >
                  <Icon name="share" className="h-3.5 w-3.5" />
                </button>
                {menu === 'outline' ? (
                  <div
                    role="menu"
                    aria-label="文档目录"
                    className="absolute right-0 top-full z-40 mt-1.5 flex max-h-[52vh] w-[260px] animate-pop-in flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-float"
                  >
                    <div className="flex items-center justify-between border-b border-line-soft px-3 py-2">
                      <span className="text-caption font-semibold text-ink-700">文档目录</span>
                      <button
                        type="button"
                        aria-label="关闭目录"
                        onClick={() => setMenu(null)}
                        className="press rounded-md p-0.5 text-ink-400 hover:bg-black/[0.05] hover:text-ink-700"
                      >
                        <Icon name="close" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="no-scrollbar overflow-y-auto p-1">
                      {stats.outline.map((item, index) => (
                        <button
                          key={item.id ?? index}
                          type="button"
                          role="menuitem"
                          disabled={!item.id}
                          onClick={() => jumpToHeading(item.id)}
                          style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
                          className="flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-caption text-ink-600 hover:bg-paper-deep hover:text-ink-900 disabled:opacity-50"
                        >
                          <span className="font-mono text-micro text-ink-300">H{item.level}</span>
                          <span className="truncate">{item.text}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 挂载视图入口 + 细分隔线：文档不再在顶部重复展示 #标签，直接在正文以轻样式书写与高亮 */}
          {!peek && mountedLocations.length > 0 ? (
            <div className="mb-6 flex flex-wrap items-center gap-1.5 border-b border-line-soft pb-4">
              {mountedLocations.map((loc) => (
                <button
                  key={loc.viewId}
                  type="button"
                  onClick={() => {
                    saveRef.current();
                    actions.openView(loc.viewId);
                    if (loc.nodeItemId) actions.selectViewNode(loc.nodeItemId);
                  }}
                  title={`前往「${loc.libraryTitle} › ${loc.viewTitle}」`}
                  className="press inline-flex h-6 items-center gap-1 rounded-md border border-line bg-paper px-2 text-[11px] font-medium text-ink-600 hover:border-accent-200 hover:bg-accent-50 hover:text-accent-700"
                >
                  <Icon name="pinView" className="h-3 w-3 opacity-65" />
                  <span className="max-w-[140px] truncate">{loc.viewTitle}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className={cn(peek ? 'mb-3' : 'mb-5 border-b border-line-soft')} />
          )}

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
                            props: { cardId: entry.card.id, label: entry.title },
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
                              props: { cardId: newCardId, label: nextTitle },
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

          {/* P1-4：反向链接与空间视图出现位置折叠面板 */}
          <BacklinksPanel cardId={card.id} onBeforeNavigate={() => saveRef.current()} />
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
    </div>
  );
}

export default DocEditorSheet;