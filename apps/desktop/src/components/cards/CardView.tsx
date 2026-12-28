/**
 * 卡片视图 v3（v8 信息减负版）：卡片上只留「内容 + 日期」，其余全部收进右上角 `•••`。
 *
 * 参考极简笔记列表（图一）：标题 / 摘要 / 日期，一眼扫完；卡片不展示主库、挂载视图、
 * 字数、AI 血统这些低频信息——它们属于 `•••` 二级菜单和编辑器里的元信息行。
 *
 * 保留的语义锚点只有三个、且都很轻：
 * - AI 卡：正文前一个小 ✨ + 左侧细竖条（血统不可洗白，但不喧宾夺主）；
 * - 跨库引用：底部一枚 `↗ 引用自` 靛蓝小标（避免误以为卡片属于当前库）；
 * - 选中态：多选复选框 / ring。
 *
 * 交互（v2.2 微调）：**点卡片任意处**都打开编辑器（空间视图 Side-Peek / 日志流全屏），
 * 打开后先停在阅读态——正文里点内容才出现光标；长按 350ms 多选、
 * `•••` 二级菜单承接所有低频动作（主库、挂载、移出、位置、血统、复制、删除）。
 *
 * v3.2：
 * - 卡面时间改**最后编辑时间**（`updatedAt`；与创建差 < 60s 等价显示创建时间，跨天时带日期），
 *   创建时间收进 `title` 与菜单底部；
 * - 正文里的 `#标签` 最多露 2 个（accent，可点 → 标签筛选）；
 * - 看板待办列通过 `todo` / `onToggleTodo` props 渲染勾选框，不传则完全无变化。
 */

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { CARD_SWIPE_OPEN_EVENT, type CardSwipeOpenDetail } from '@/app/events';
import { useApp } from '@/app/store';
import { RichText } from '@/components/editor/RichText';
import { Icon, type IconName } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { Chip, cn } from '@/components/ui';
import { stripInlineTagsForPreview, cleanPreviewText, docStats, plainTextWithMathFromDoc, safeImageSrc } from '@lumir/core/domain/richdoc';
import { truncatePreservingMath } from '@lumir/core/lib/math';
import { selectCardLocations, selectCardTags, selectLibrary, selectViewCardItem } from '@lumir/core/domain/selectors';
import {
  UNCATEGORIZED_LIB_ID,
  VIEW_TYPE_LABELS,
  cardLabel,
  isAiCard,
  type Card,
  type DisplayMode,
  type InteractiveCard,
  type NoteCard,
  type RichBlock,
  type ViewType,
} from '@lumir/core/domain/types';
import { dayKeyOfTimestamp, formatMonthDay, timeOfTimestamp, toTimestamp } from '@lumir/core/lib/date';
import type { BoardCardZoomLod } from '@lumir/core/domain/boardSemanticZoom';
import { InteractiveWidget } from './widgets';

export type CardVariant = 'stream' | 'node' | 'board' | 'kanban';

export interface CardViewProps {
  card: Card;
  /** stream = 日志流；node = 导图；board = 白板；kanban = 看板。默认 stream。 */
  variant?: CardVariant;
  /** 当前所在库（渲染环境）。null = 全局流；与卡片主库不同 = 跨库软引用。 */
  contextLibraryId?: string | null;
  /** 紧凑布局：看板列 / 白板卡用，标题 + 摘要优先。 */
  compact?: boolean;
  /** 从当前视图移出这张卡（只删挂载，卡片与主库归属不变）。 */
  onUnmount?: () => void;
  /** 覆盖默认的"点卡片打开编辑器"行为（白板需要先选中再看情况打开）。 */
  onOpen?: () => void;
  /** 关闭单击打开卡片（白板走「单击选中、双击打开」Heptabase 语义）。 */
  disableClickOpen?: boolean;
  /** 由外层接管长按（白板拖拽容器）：关闭卡片内部的长按计时。 */
  disableLongPress?: boolean;
  /** 外层拖拽进行中：压低内部点击/选择反馈。 */
  dragging?: boolean;
  /** `•••` 菜单开关回调（白板用它把菜单所属卡提到最高层，避免被后续卡片盖住）。 */
  onMenuOpenChange?: (open: boolean) => void;
  /** 底部日期：看板 / 导图叶子这类"结构视图"不显示时间，把行高还给内容。默认 true。 */
  showDate?: boolean;
  /** 日志流时间：日期组里只显示时刻；置顶组跨天，显示“11月18日 09:20”。 */
  dateMode?: 'time' | 'datetime';
  /** 列表入场 stagger 的序号（只给首屏前几张，越靠后越晚 24ms，最多 8 项）。 */
  index?: number;
  className?: string;
  /**
   * v3.2 看板待办列（契约 §3.5）：`{ done }` = 显示 20px 圆形勾选框；
   * 不传 = 普通卡片，行为与以前完全一致（日志流 / 白板 / 导图都不传）。
   */
  todo?: { done: boolean };
  /** 待办列里点勾选框（不会触发打开卡片） */
  onToggleTodo?: () => void;
  /** 白板卡片三态展示：folded（仅标题）/ compact（默认摘要）/ full（画布内展开全文） */
  boardDisplayMode?: DisplayMode;
  /** 白板语义缩放视觉粒度（非破坏性渲染层：macro_ghost / macro_landmark / outline / normal / reading） */
  boardZoomLod?: BoardCardZoomLod;
  /** 白板当前缩放倍率（供语义缩放反缩放字号补偿） */
  boardZoom?: number;
  /** 白板卡片是否锁定位置 */
  boardLocked?: boolean;
  /** 白板卡片快捷切换展开/折叠 */
  onCycleBoardDisplayMode?: () => void;
  /** Lumir 2.0：紧凑单行密度态（仅日志流生效） */
  compactRow?: boolean;
  /** Lumir 2.0：收集箱分诊态（突出「归入主库 ▾」直达按钮） */
  inboxMode?: boolean;
  /** Lumir 2.0：键盘流逐条整理当前聚焦卡片 */
  triageFocused?: boolean;
}

/** 紧凑态标题 + 摘要：标题取一句话标签，摘要清理 Markdown 表格竖线与语法噪音（保留 `$...$` 以便 KaTeX 渲染）。 */
function compactPreview(card: NoteCard): { title: string; summary: string } {
  const source = plainTextWithMathFromDoc(card.payload.doc) || card.payload.text;
  const lines = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const rawTitle = truncatePreservingMath((lines[0] || cardLabel(card) || '富文本文档').trim(), 120);
  const title = stripInlineTagsForPreview(rawTitle) || rawTitle;
  const summary = truncatePreservingMath(
    stripInlineTagsForPreview(cleanPreviewText(lines.slice(1).join('\n'))),
    160,
  );
  return { title, summary };
}

/** 文档里第一张图（含嵌套块）：日志流卡片右侧的一枚小缩略图。 */
function firstImageUrl(blocks: readonly RichBlock[]): string | null {
  for (const block of blocks) {
    if (block.type === 'image') {
      const raw = block.props?.url;
      const safe = typeof raw === 'string' ? safeImageSrc(raw) : null;
      if (safe) return safe;
    }
    if (block.children && block.children.length > 0) {
      const nested = firstImageUrl(block.children);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * 日志流的“一行标题 + 一行淡摘要”。
 *
 * 长文不适合铺在时间流里：标题取第一句（或前 28 字），其余压成一行淡摘要。
 * 这样每张卡的高度稳定，扫读时先看到“是什么”，想读再点开。
 */
function streamPreview(card: Card): { title: string; summary: string; imageUrl: string | null } {
  if (card.cardType === 'interactive') {
    return { title: card.payload.title || '交互卡', summary: interactiveSummary(card), imageUrl: null };
  }
  const source = plainTextWithMathFromDoc(card.payload.doc) || card.payload.text;
  const lines = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const firstBlock = card.payload.doc.blocks[0];
  const startsWithHeading = firstBlock?.type === 'heading';
  const first = lines[0] ?? '';
  let title = first;
  let rest = lines.slice(1);

  // 仅当单行超长且非显式标题时，按句末标点（不含冒号，防止切碎「论文精读：...」「风险 2：...」）拆开标题与摘要
  if (!startsWithHeading && rest.length === 0 && first.length > 42) {
    const sentence = first.match(/^(.{6,36}?)[。！？；;!?]\s*/);
    if (sentence?.[1] && sentence[0].length < first.length) {
      title = sentence[1];
      rest = [first.slice(sentence[0].length)];
    }
  }

  const cleanTitle = stripInlineTagsForPreview(title) || title;
  const summary = truncatePreservingMath(
    stripInlineTagsForPreview(cleanPreviewText(rest.join('\n'))),
    180,
  );
  const imageUrl = firstImageUrl(card.payload.doc.blocks);
  return {
    title: cleanTitle || (imageUrl ? '图片' : '无标题'),
    summary,
    imageUrl,
  };
}

/**
 * 紧凑态交互卡摘要：白板 / 看板只放一行关键参数，不把整块滑条塞进卡片。
 */
function interactiveSummary(card: InteractiveCard): string {
  const state = card.payload.state ?? {};
  if (card.payload.widgetType === 'vram_calculator') {
    const paramsB = state.paramsB ?? 70;
    const contextK = state.contextK ?? 32;
    const batchSize = state.batchSize ?? 16;
    const quant = state.quant ?? 'FP8';
    return `参数 ${paramsB}B · 上下文 ${contextK}K · 并发 ${batchSize} · ${quant}`;
  }
  if (card.payload.widgetType === 'decision_simulator') {
    const weightA = typeof state.weightA === 'number' ? state.weightA : 60;
    const items = card.payload.customConfig?.items?.length ?? 0;
    return `收益权重 ${weightA}% · 成本权重 ${100 - weightA}%${items > 0 ? ` · ${items} 个方案` : ''}`;
  }
  if (card.payload.widgetType === 'flashcard_deck') {
    const cards = card.payload.customConfig?.deck?.cards ?? [];
    const known = cards.filter((item) => state[`fc_${item.id}`] === 'known').length;
    return cards.length > 0 ? `主动回忆抽认卡 · 已掌握 ${known}/${cards.length} 题` : '主动回忆抽认卡组';
  }
  if (card.payload.widgetType === 'weighted_matrix') {
    const m = card.payload.customConfig?.matrix;
    if (m) return `多维评估矩阵 · ${m.dimensions.length} 维度 × ${m.options.length} 方案`;
    return '多维加权决策矩阵';
  }
  if (card.payload.widgetType === 'formula_calculator') {
    const f = card.payload.customConfig?.formula;
    if (f) return `公式计算器 · ${f.inputs.length} 参数 → ${f.outputs.length} 输出`;
    return '自定义公式计算器';
  }
  return '活体交互卡';
}

// ---------------------------------------------------------------------------
// v3.2 卡片时间：卡面显示**最后编辑时间**（item 5）
// - 编辑与创建相差 < 60s 视作同一时刻（刚记下的卡不会显示两个不同的时间）；
// - 编辑跨天时带上日期：日志流按创建日分组，卡面只写 "14:22" 会让组头骗人；
// - 创建时间没有丢：`title` 与 `•••` 菜单底部都写明「创建 … · 修改 …」。
// ---------------------------------------------------------------------------

/** 编辑与创建差 < 60s = 等价，不展示"修改过"的信息。 */
const EDIT_EQUIVALENT_MS = 60_000;

interface CardTimes {
  /** 创建时刻（YYYY-MM-DD HH:mm，本地时区） */
  createdStamp: string;
  /** 最后编辑时刻 */
  updatedStamp: string;
  /** 真的改过（与创建差 ≥ 60s） */
  edited: boolean;
  /** 编辑落在另一个自然日 */
  crossDay: boolean;
}

function cardTimes(card: Card): CardTimes {
  const createdMs = Number.isFinite(card.createdAt) ? card.createdAt : Date.now();
  const updatedMs = Number.isFinite(card.updatedAt) ? Math.max(card.updatedAt, createdMs) : createdMs;
  const createdStamp = toTimestamp(new Date(createdMs));
  const updatedStamp = toTimestamp(new Date(updatedMs));
  return {
    createdStamp,
    updatedStamp,
    edited: updatedMs - createdMs >= EDIT_EQUIVALENT_MS,
    crossDay: dayKeyOfTimestamp(createdStamp) !== dayKeyOfTimestamp(updatedStamp),
  };
}

/** '11月19日 14:22'（tooltip / 菜单用）。 */
function stampLabel(stamp: string): string {
  const monthDay = formatMonthDay(dayKeyOfTimestamp(stamp)).split(' ')[0] ?? '';
  const time = timeOfTimestamp(stamp);
  return time ? `${monthDay} ${time}` : monthDay;
}

/** '11-19 14:22'（菜单底部紧凑写法）。 */
function compactStamp(stamp: string): string {
  // dayKey = 'YYYY-MM-DD'：只留 'MM-DD'，年份在卡片生命周期里没有信息量
  return `${dayKeyOfTimestamp(stamp).slice(5)} ${timeOfTimestamp(stamp)}`;
}

/** 日期标签：日期组只留时刻；编辑跨天 / 置顶组（跨天）显示“11月18日 09:20”。 */
function dateLabel(card: Card, mode: 'time' | 'datetime' = 'time'): string {
  const times = cardTimes(card);
  const stamp = times.edited ? times.updatedStamp : times.createdStamp;
  const time = timeOfTimestamp(stamp);
  const monthDay = formatMonthDay(dayKeyOfTimestamp(stamp)).split(' ')[0] ?? '';
  if (mode === 'datetime' || times.crossDay) return time ? `${monthDay} ${time}` : monthDay;
  if (time) return time;
  return monthDay;
}

/** 卡面时间的 title：创建时间保留在这里（不占卡片表面）。 */
function timeTitle(card: Card): string {
  const times = cardTimes(card);
  return `最后编辑 ${stampLabel(times.updatedStamp)} · 创建 ${stampLabel(times.createdStamp)}`;
}

const LONG_PRESS_MS = 350;
const LONG_PRESS_CHARGE_MS = 120;
const PRESS_MOVE_TOLERANCE = 8;
/** 左滑露出的操作栏宽度：三个 44px 圆角胶囊 + 间距。 */
const SWIPE_ACTION_WIDTH = 148;
/** 列表入场 stagger：每项 24ms、最多 8 项（延迟 ≤ 168ms，不像"排队加载"） */
const STAGGER_MS = 24;
const STAGGER_MAX_ITEMS = 8;

export const CardView = memo(function CardView({
  card,
  variant = 'stream',
  contextLibraryId = null,
  compact,
  onUnmount,
  onOpen,
  disableClickOpen = false,
  disableLongPress = false,
  dragging = false,
  onMenuOpenChange,
  showDate = true,
  dateMode = 'time',
  index,
  className,
  todo,
  onToggleTodo,
  boardDisplayMode,
  boardZoomLod = 'normal',
  boardZoom = 1,
  boardLocked = false,
  onCycleBoardDisplayMode,
  compactRow = false,
  inboxMode = false,
  triageFocused = false,
}: CardViewProps) {
  const { state, actions, view } = useApp();
  const selectionActive = state.ui.selectedCardIds.length > 0;
  const selected = state.ui.selectedCardIds.includes(card.id);
  const isAI = isAiCard(card);
  const noteCard = card.cardType === 'note' ? card : null;
  const interactiveCard = card.cardType === 'interactive' ? card : null;
  const [lineageOpen, setLineageOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** 菜单用 fixed 定位挂到 body：卡片靠近屏幕底部时自动向上展开，不会被滚动容器裁掉。 */
  const [menuPosition, setMenuPosition] = useState<CSSProperties | null>(null);
  /** 交互卡在日志流里默认收起，点卡片才展开滑条，避免时间流被一块控件撑高。 */
  const [widgetExpanded, setWidgetExpanded] = useState(false);
  /** 左滑操作栏（v10）：0 = 收起，-SWIPE_ACTION_WIDTH = 打开（卡片向左让出右侧操作区）。 */
  const [swipeX, setSwipeX] = useState(0);
  const [swipeOpen, setSwipeOpen] = useState(false);
  const [swipeDragging, setSwipeDragging] = useState(false);
  /** v10.1 长按蓄力反馈：按住 120ms–350ms 期间轻微微缩，告诉手指正在进入多选 */
  const [pressCharging, setPressCharging] = useState(false);

  const articleRef = useRef<HTMLElement | null>(null);
  const swipeShellRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const pressTimerRef = useRef<number | null>(null);
  const chargeTimerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);
  const suppressClickRef = useRef(false);
  const swipeSessionRef = useRef<{
    x: number;
    y: number;
    base: number;
    active: boolean;
    pointerId: number;
  } | null>(null);
  const swipeXRef = useRef(0);

  const isCompact = compact ?? (variant === 'board' || variant === 'kanban');
  const isBoardMacroGhost = variant === 'board' && boardZoomLod === 'macro_ghost';
  const isBoardMacroLandmark = variant === 'board' && boardZoomLod === 'macro_landmark';
  const isBoardOutlineLod = variant === 'board' && boardZoomLod === 'outline';
  const isBoardFolded = variant === 'board' && boardDisplayMode === 'folded';
  const isBoardFull = variant === 'board' && boardDisplayMode === 'full';
  const hideBoardChromeForZoom = isBoardMacroGhost || isBoardMacroLandmark || isBoardOutlineLod;
  const isStreamRow = variant === 'stream';
  const isInView = variant !== 'stream';
  const isSpatial = variant === 'board' || variant === 'kanban' || variant === 'node';

  const homeLibrary = selectLibrary(state.db, card.libraryId);
  const homeIcon = homeLibrary?.isSystem ? '📥' : (homeLibrary?.icon ?? '📥');
  const homeTitle = homeLibrary?.isSystem ? '收集箱' : (homeLibrary?.title ?? '收集箱');
  const cardFolder = homeLibrary?.folders?.find((folder) => folder.id === card.folderId) ?? null;
  const isUncategorized = card.libraryId === UNCATEGORIZED_LIB_ID;
  const isCrossLib = Boolean(contextLibraryId && contextLibraryId !== card.libraryId);

  // 位置 / 反链与字数统计仅在 `•••` 菜单打开时惰性计算，平时渲染零开销
  const locations = useMemo(
    () => (menuOpen && !isInView ? selectCardLocations(state.db, card.id) : []),
    [menuOpen, isInView, state.db, card.id],
  );
  const currentViewId = view.currentViewId;
  const currentViewItem = useMemo(
    () =>
      isInView && !onUnmount && currentViewId
        ? selectViewCardItem(state.db, currentViewId, card.id)
        : undefined,
    [currentViewId, card.id, isInView, onUnmount, state.db],
  );
  const unmount = onUnmount ?? (currentViewItem ? () => actions.unmountViewItem(currentViewItem.id) : undefined);

  const stats = useMemo(
    () => (menuOpen && noteCard ? docStats(noteCard.payload.doc) : null),
    [menuOpen, noteCard],
  );
  const preview = useMemo(() => (noteCard ? compactPreview(noteCard) : null), [noteCard]);
  const rowPreview = useMemo(() => (isStreamRow ? streamPreview(card) : null), [isStreamRow, card]);
  /** v3.2：行内 #标签 是分类依据（flomo 做法）；卡面最多露 2 个，其余留给筛选。 */
  const cardTags = useMemo(() => selectCardTags(card), [card]);
  const visibleTags = cardTags.slice(0, 2);
  /** 菜单底部保留创建时间：卡面只显示"最后编辑"。 */
  const times = cardTimes(card);

  // `•••` 菜单：点外部 / Esc 关闭
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      // 只有点在菜单内部（或菜单按钮本身，交给 click 做 toggle）才保留；
      // 点卡片本体也先收起菜单，避免菜单挂在 fixed 层、下面已经打开了编辑器。
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      if (target instanceof Element && target.closest('[data-card-menu-trigger]')) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    // 菜单是 fixed 定位：页面 / 列表一滚就失去锚点，直接收起（菜单内部滚动不触发）
    const onViewportMove = (event: Event) => {
      const target = event.target;
      if (menuRef.current && target instanceof Node && menuRef.current.contains(target)) return;
      setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onViewportMove, true);
    window.addEventListener('wheel', onViewportMove, { capture: true, passive: true });
    window.addEventListener('resize', onViewportMove);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onViewportMove, true);
      window.removeEventListener('wheel', onViewportMove, { capture: true });
      window.removeEventListener('resize', onViewportMove);
    };
  }, [menuOpen]);

  // 进入多选后收起左滑栏：两种手势不叠加，避免点选框时误触
  useEffect(() => {
    if (!selectionActive) return;
    if (!swipeOpen && swipeX === 0) return;
    setSwipeOpen(false);
    setSwipeX(0);
    swipeXRef.current = 0;
  }, [selectionActive, swipeOpen, swipeX]);

  // 左滑栏打开时，点卡片外面任何位置都收起
  useEffect(() => {
    if (!swipeOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      if (swipeShellRef.current && target && swipeShellRef.current.contains(target)) return;
      setSwipeOpen(false);
      setSwipeX(0);
      swipeXRef.current = 0;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [swipeOpen]);

  // v10.1 左滑互斥：其它卡片左滑展开时，当前展开的卡片自动顺滑收起
  useEffect(() => {
    if (!isStreamRow) return;
    const onOtherSwipe = (event: Event) => {
      const detail = (event as CustomEvent<CardSwipeOpenDetail>).detail;
      if (!detail || detail.cardId === card.id) return;
      if (swipeXRef.current !== 0) {
        swipeXRef.current = 0;
        setSwipeX(0);
        setSwipeOpen(false);
      }
    };
    window.addEventListener(CARD_SWIPE_OPEN_EVENT, onOtherSwipe);
    return () => window.removeEventListener(CARD_SWIPE_OPEN_EVENT, onOtherSwipe);
  }, [isStreamRow, card.id]);

  useEffect(() => {
    return () => {
      if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
      if (chargeTimerRef.current) window.clearTimeout(chargeTimerRef.current);
    };
  }, []);

  const clearPressTimer = () => {
    if (pressTimerRef.current) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    if (chargeTimerRef.current) {
      window.clearTimeout(chargeTimerRef.current);
      chargeTimerRef.current = null;
    }
    setPressCharging(false);
  };

  const settleSwipe = (open: boolean) => {
    const next = open ? -SWIPE_ACTION_WIDTH : 0;
    swipeXRef.current = next;
    setSwipeX(next);
    setSwipeOpen(open);
    if (open) {
      window.dispatchEvent(
        new CustomEvent<CardSwipeOpenDetail>(CARD_SWIPE_OPEN_EVENT, { detail: { cardId: card.id } }),
      );
    }
  };

  const handlePressStart = (event: PointerEvent<HTMLElement>) => {
    // 桌面鼠标走右键菜单与 Ctrl/⌘+点击多选，不触发手机长按与左滑
    if (event.pointerType === 'mouse') return;
    if (disableLongPress || dragging) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, textarea, select, label, [data-card-no-open], [data-no-drag]')) return;
    longPressFiredRef.current = false;
    pressOriginRef.current = { x: event.clientX, y: event.clientY };
    swipeSessionRef.current = null;
    clearPressTimer();
    chargeTimerRef.current = window.setTimeout(() => {
      chargeTimerRef.current = null;
      setPressCharging(true);
    }, LONG_PRESS_CHARGE_MS);
    pressTimerRef.current = window.setTimeout(() => {
      longPressFiredRef.current = true;
      pressTimerRef.current = null;
      setPressCharging(false);
      swipeSessionRef.current = null;
      actions.startSelection(card.id);
    }, LONG_PRESS_MS);
  };

  const handlePressMove = (event: PointerEvent<HTMLElement>) => {
    const origin = pressOriginRef.current;
    const session = swipeSessionRef.current;

    // 先判断手指方向：v10.1 收紧为向左 > 14px 且横向 > 纵向 1.45 倍，大幅降低快速斜滑列表时的误触
    if (session && !session.active) {
      const dx = event.clientX - session.x;
      const dy = event.clientY - session.y;
      if (dx < -14 && Math.abs(dx) > Math.abs(dy) * 1.45) {
        session.active = true;
        setSwipeDragging(true);
        suppressClickRef.current = true;
        clearPressTimer();
        pressOriginRef.current = null;
        window.dispatchEvent(
          new CustomEvent<CardSwipeOpenDetail>(CARD_SWIPE_OPEN_EVENT, { detail: { cardId: card.id } }),
        );
        try {
          event.currentTarget.setPointerCapture(session.pointerId);
        } catch {
          // 某些 WebView 不支持 pointer capture：继续用 pointermove 也能跟手
        }
      } else if (Math.hypot(dx, dy) > PRESS_MOVE_TOLERANCE) {
        clearPressTimer();
      }
    }

    if (!session?.active) {
      if (origin && pressTimerRef.current && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > PRESS_MOVE_TOLERANCE) {
        clearPressTimer();
      }
      return;
    }

    const next = Math.min(0, Math.max(-SWIPE_ACTION_WIDTH, session.base + (event.clientX - session.x)));
    swipeXRef.current = next;
    setSwipeX(next);
  };

  const handlePressEnd = (event: PointerEvent<HTMLElement>) => {
    clearPressTimer();
    pressOriginRef.current = null;
    const session = swipeSessionRef.current;
    swipeSessionRef.current = null;
    if (!session) return;

    if (session.active) {
      setSwipeDragging(false);
      settleSwipe(Math.abs(swipeXRef.current) >= SWIPE_ACTION_WIDTH * 0.42);
      if (event.currentTarget.hasPointerCapture(session.pointerId)) {
        event.currentTarget.releasePointerCapture(session.pointerId);
      }
      // click 在 pointerup 之后派发：留一段时间让 openFromCard 吃掉它
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 320);
    } else {
      setSwipeDragging(false);
    }
  };

  const openMenuAtPoint = (clientX: number, clientY: number) => {
    const width = 248;
    const margin = 14;
    const statusbarReserve = 36;
    const left = Math.min(Math.max(margin, clientX), window.innerWidth - width - margin);
    const spaceBelow = window.innerHeight - clientY - statusbarReserve;
    const spaceAbove = clientY - margin;
    if (spaceBelow < 420 && spaceAbove > spaceBelow) {
      setMenuPosition({
        position: 'fixed',
        left,
        bottom: Math.max(statusbarReserve, window.innerHeight - clientY + 4),
        width,
        maxHeight: Math.max(200, Math.min(520, spaceAbove - 6)),
        overflowY: 'auto',
      });
    } else {
      setMenuPosition({
        position: 'fixed',
        left,
        top: Math.max(margin, clientY + 4),
        width,
        maxHeight: Math.max(200, Math.min(520, spaceBelow - 6)),
        overflowY: 'auto',
      });
    }
    setMenuOpen(true);
    onMenuOpenChange?.(true);
  };

  const handleContextMenu = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    openMenuAtPoint(event.clientX, event.clientY);
  };

  const toggleMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (menuOpen) {
      setMenuOpen(false);
      onMenuOpenChange?.(false);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 248;
    const right = Math.max(12, window.innerWidth - rect.right);
    const maxAllowed = Math.min(540, window.innerHeight - 64);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    if (spaceBelow < 400 && rect.top > 280) {
      setMenuPosition({
        position: 'fixed',
        right,
        bottom: window.innerHeight - rect.top + 6,
        width,
        maxHeight: Math.max(220, Math.min(maxAllowed, rect.top - 36)),
        overflowY: 'auto',
      });
    } else {
      setMenuPosition({
        position: 'fixed',
        right,
        top: Math.max(56, rect.bottom + 6),
        width,
        maxHeight: Math.max(220, Math.min(maxAllowed, spaceBelow)),
        overflowY: 'auto',
      });
    }
    setMenuOpen(true);
    onMenuOpenChange?.(true);
  };

  const openFromCard = (event: MouseEvent<HTMLElement>) => {
    if (disableClickOpen) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (swipeOpen) {
      settleSwipe(false);
      return;
    }
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest('a,button,input,textarea,select,label,[data-card-no-open]')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    // 桌面端 Ctrl/⌘ + 点击卡片：快捷进入或切换多选
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      if (selectionActive) actions.toggleSelectCard(card.id);
      else actions.startSelection(card.id);
      return;
    }
    if (selectionActive) {
      actions.toggleSelectCard(card.id);
      return;
    }
    // Alt + 点击：强制在右侧 Side Peek 侧栏预览
    if (event.altKey) {
      event.preventDefault();
      actions.openEditor(card.id, 'peek');
      return;
    }
    if (onOpen) {
      onOpen();
      return;
    }
    // Notion 桌面端模型：
    // - 笔记流 / 复盘列表点击卡片 → 直接进入中央卡片整页 ('full')；
    // - 白板 / 导图 / 看板空间视图点击卡片 → 右侧 Side Peek 伴随预览 ('peek')，可一键「整页打开」。
    actions.openEditor(card.id, isSpatial ? 'peek' : 'full');
  };

  const openLocation = (location: (typeof locations)[number]) => {
    actions.openView(location.viewId, {
      pdfPage: location.page,
      highlightCardId: location.viewType === 'pdf' ? card.id : undefined,
      boardItemId: location.viewType === 'board' ? location.itemId : undefined,
      nodeItemId: location.nodeItemId ?? undefined,
    });
  };

  const closeMenu = () => setMenuOpen(false);
  const runMenu = (run: () => void) => () => {
    closeMenu();
    run();
  };

  const menuItem = (
    label: string,
    icon: IconName,
    onClick: () => void,
    options?: { tone?: 'default' | 'danger'; hint?: string },
  ) => (
    <button
      key={label}
      type="button"
      role="menuitem"
      onClick={runMenu(onClick)}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-body font-medium transition-colors',
        options?.tone === 'danger'
          ? 'text-rose-600 hover:bg-rose-50'
          : 'text-ink-700 hover:bg-paper-deep hover:text-ink-900',
      )}
    >
      <Icon name={icon} className="h-4 w-4 shrink-0 opacity-70" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {options?.hint ? <span className="shrink-0 font-mono text-micro text-ink-300">{options.hint}</span> : null}
    </button>
  );

  const date = dateLabel(card, dateMode);
  const isPinned = typeof card.pinnedAt === 'number' && card.pinnedAt > 0;
  const title = preview?.title ?? interactiveCard?.payload.title ?? '';
  const summary = preview?.summary ?? (interactiveCard ? interactiveSummary(interactiveCard) : '');

  const cardNode = (
    <article
      ref={articleRef}
      data-variant={variant}
      data-card-id={card.id}
      data-todo-done={todo ? (todo.done ? 'true' : 'false') : undefined}
      style={
        isStreamRow
          ? ({
              transform: `translate3d(${swipeX}px, 0, 0)${pressCharging ? ' scale(0.985)' : ''}`,
              transition: swipeDragging
                ? 'none'
                : 'transform 220ms cubic-bezier(0.16, 1, 0.3, 1), padding-left 200ms cubic-bezier(0.16, 1, 0.3, 1)',
              zIndex: menuOpen ? 30 : 1,
              ...(index !== undefined
                ? { '--stagger-ms': `${Math.min(index, STAGGER_MAX_ITEMS - 1) * STAGGER_MS}ms` }
                : {}),
            } as CSSProperties)
          : menuOpen
            ? { zIndex: 30 }
            : index !== undefined
              ? ({ '--stagger-ms': `${Math.min(index, STAGGER_MAX_ITEMS - 1) * STAGGER_MS}ms` } as CSSProperties)
              : undefined
      }
      onPointerDown={handlePressStart}
      onPointerMove={handlePressMove}
      onPointerUp={handlePressEnd}
      onPointerCancel={handlePressEnd}
      onContextMenu={handleContextMenu}
      onClick={openFromCard}
      className={cn(
        'group relative',
        isStreamRow ? 'animate-fade-in' : 'animate-list-item',
        (noteCard || interactiveCard || onOpen) && variant !== 'board' && 'cursor-pointer',
        isStreamRow
          ? cn(
              // 桌面日志流卡片：支持舒适 / 紧凑两种密度与收集箱分诊聚焦框
              compactRow
                ? 'rounded-lg border px-3 py-1.5'
                : 'rounded-xl border bg-surface px-4 py-3 shadow-hairline',
              'transition-[border-color,background-color,box-shadow,padding-left] duration-150',
              selected
                ? 'border-accent-300 bg-accent-50/55 ring-1 ring-accent-400'
                : triageFocused
                  ? 'border-amber-500 bg-surface ring-2 ring-amber-400/30 shadow-card'
                  : compactRow
                    ? 'border-transparent hover:border-line hover:bg-surface'
                    : 'border-line-soft/95 hover:border-line-strong hover:shadow-card',
              selectionActive && 'pl-10',
            )
          : cn(
              'rounded-xl border bg-surface shadow-hairline transition-shadow',
              isBoardMacroGhost
                ? 'h-full px-3 py-2 opacity-25 shadow-none'
                : isBoardMacroLandmark || isBoardOutlineLod
                  ? 'flex h-full flex-col justify-between p-3.5'
                  : isBoardFolded
                    ? 'px-3 py-2'
                    : isCompact
                      ? 'p-3'
                      : 'p-3.5',
              isCrossLib && !selected ? 'border-indigo-100' : 'border-line',
              selected && 'border-accent-300 ring-2 ring-accent-500',
              isAI && 'border-l-2 border-l-accent-500',
              pressCharging && 'scale-[0.985] transition-transform',
            ),
        dragging && 'cursor-grabbing',
        // 待办列完成态：整卡压一档透明，配合标题划线，"做完了"一眼可扫
        todo?.done && 'opacity-70',
        // 桌面伴随编辑高亮：正在右栏打开的卡片给一层安静的靛蓝底与细描边
        state.ui.editorCardId === card.id &&
          !selected &&
          'border-accent-200 bg-accent-50/45 shadow-[0_0_0_2px_rgba(99,102,241,0.12)]',
        className,
      )}
    >
      {/* 多选态复选框：从左上滑出 */}
      {selectionActive ? (
        <button
          type="button"
          aria-label={selected ? `取消选择：${cardLabel(card)}` : `选择卡片：${cardLabel(card)}`}
          aria-pressed={selected}
          onClick={(event) => {
            event.stopPropagation();
            actions.toggleSelectCard(card.id);
          }}
          className={cn(
            'absolute z-20 grid h-[22px] w-[22px] place-items-center rounded-full border-2 shadow-hairline transition-colors',
            // 日志流：复选框占用卡片左侧留白，标题不跟着跳
            isStreamRow ? 'left-2.5 top-1/2 -translate-y-1/2' : '-left-2 -top-2',
            selected
              ? 'border-accent-600 bg-accent-600 text-white'
              : 'border-line-strong/70 bg-surface/80 text-transparent hover:border-accent-400',
          )}
        >
          <Icon name="check" className="h-3 w-3" strokeWidth={3} />
        </button>
      ) : null}

      {/* 空间视图：右上角常驻 ••• 菜单（白板增加快捷展开/折叠与锁定微标；低缩放语义层级下自动隐藏免喧宾夺主）。
          日志流的菜单按钮已并进元信息行，避免压住缩略图。 */}
      {!isStreamRow && (!hideBoardChromeForZoom || menuOpen) ? (
        <div
          className={cn(
            'absolute right-1 z-20 flex items-center gap-0.5',
            isBoardFolded ? 'top-1.5' : 'top-2',
          )}
        >
          {variant === 'board' && boardLocked ? (
            <span
              title="此卡片已锁定位置"
              aria-label="已锁定"
              className="grid h-6 w-6 place-items-center rounded-full text-amber-600/85"
            >
              <Icon name="lock" className="h-3 w-3" />
            </span>
          ) : null}
          {variant === 'board' && onCycleBoardDisplayMode ? (
            <button
              type="button"
              data-no-drag
              data-card-no-open
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onCycleBoardDisplayMode();
              }}
              aria-label={isBoardFolded ? '展开卡片摘要' : isBoardFull ? '折叠为标题' : '展开卡片全文'}
              title={
                isBoardFolded
                  ? '展开卡片（⌘⌥Enter）'
                  : isBoardFull
                    ? '折叠为标题（⌘⌥Enter）'
                    : '展开全文（⌘⌥Enter）'
              }
              className={cn(
                'press grid h-7 w-7 place-items-center rounded-full text-ink-400 transition-colors',
                'hover:bg-black/[0.06] hover:text-ink-700 min-[760px]:opacity-0 min-[760px]:group-hover:opacity-100',
                (isBoardFolded || isBoardFull) && 'min-[760px]:opacity-80',
              )}
            >
              <Icon
                name={isBoardFull ? 'shrink' : isBoardFolded ? 'chevronDown' : 'expand'}
                className="h-3.5 w-3.5"
              />
            </button>
          ) : null}
          <button
            type="button"
            onClick={toggleMenu}
            data-card-menu-trigger
            aria-label="更多操作"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className={cn(
              'press grid h-7 w-7 place-items-center rounded-full text-ink-400 transition-colors',
              'hover:bg-black/[0.06] hover:text-ink-700 min-[760px]:opacity-0 min-[760px]:group-hover:opacity-100',
              menuOpen && 'bg-black/[0.06] text-ink-700 opacity-100',
            )}
          >
            <Icon name="more" className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {isStreamRow && rowPreview && compactRow ? (
        /* Lumir 2.0 紧凑态：单行标题 + 主库微标 + 时刻，适合百条以上极速扫读 */
        <div className="flex min-w-0 items-center gap-2.5">
          {isPinned ? (
            <Icon name="pin" className="h-3 w-3 shrink-0 text-amber-600" />
          ) : interactiveCard ? (
            <Icon name="calculator" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
          ) : (
            <Icon name="file" className="h-3.5 w-3.5 shrink-0 text-ink-300" />
          )}
          <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink-950">
            {renderMathPlainText(rowPreview.title, `c_rt_${card.id}`)}
          </h3>
          {contextLibraryId === null && homeLibrary ? (
            <span className="hidden shrink-0 items-center gap-1 text-[11px] text-ink-400 sm:inline-flex">
              <span aria-hidden="true">{homeLibrary.isSystem ? '📥' : homeLibrary.icon}</span>
              <span className="max-w-[96px] truncate">
                {homeLibrary.isSystem ? '收集箱' : homeLibrary.title}
              </span>
            </span>
          ) : null}
          <span
            data-card-time
            title={timeTitle(card)}
            className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-400"
          >
            {date}
          </span>
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              data-card-no-open
              onClick={(event) => {
                event.stopPropagation();
                actions.openEditor(card.id, 'peek');
              }}
              aria-label="在侧栏预览"
              title="侧栏预览（Alt + 点击）"
              className="press grid h-6 w-6 place-items-center rounded-md text-ink-500 hover:bg-black/[0.07] hover:text-ink-950"
            >
              <Icon name="columns" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-card-no-open
              onClick={toggleMenu}
              data-card-menu-trigger
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className="press grid h-6 w-6 place-items-center rounded-md text-ink-500 hover:bg-black/[0.07] hover:text-ink-950"
            >
              <Icon name="more" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : isStreamRow && rowPreview ? (
        /* 日志流：一行标题 + 一行淡摘要。高度稳定，长文先收起来，点开再读。 */
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              {isAI ? (
                <span className="shrink-0 text-accent-500" title="AI 匠造" aria-label="AI 匠造">
                  <Icon name="sparkle" className="h-3.5 w-3.5" />
                </span>
              ) : null}
              <h3 className="min-w-0 truncate text-[15px] font-semibold leading-6 tracking-[-0.01em] text-ink-900">
                {renderMathPlainText(rowPreview.title, `c_st_${card.id}`)}
              </h3>
            </div>

            {rowPreview.summary ? (
              <p className="mt-0.5 truncate text-[12.5px] leading-[19px] text-ink-400">
                {renderMathPlainText(rowPreview.summary, `c_ss_${card.id}`)}
              </p>
            ) : null}

            <div className="mt-1.5 flex min-w-0 items-center gap-2 text-[11px] leading-4">
              {isCrossLib ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.openLibrary(card.libraryId);
                  }}
                  title={`引用自「${homeTitle}」，点击进入该主库`}
                  className="press inline-flex min-w-0 max-w-[45%] items-center gap-0.5 font-medium text-indigo-600 hover:text-indigo-700"
                >
                  <Icon name="arrowUpRight" className="h-3 w-3 shrink-0" />
                  <span className="truncate">引用自 {homeTitle}</span>
                </button>
              ) : !contextLibraryId ? (
                isUncategorized ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-medium text-amber-700">
                    <span className="h-1 w-1 rounded-full bg-amber-500" />
                    收集箱
                  </span>
                ) : (
                  <span className="inline-flex min-w-0 max-w-[48%] items-center gap-1 text-ink-400">
                    <span className="shrink-0 text-[10px] leading-none" aria-hidden="true">
                      {homeIcon}
                    </span>
                    <span className="truncate">{homeTitle}</span>
                  </span>
                )
              ) : null}

              {/* v3.2 行内标签：最多 2 个，点一下只看这个标签；多余标签以 +N 轻收起 */}
              {visibleTags.length > 0 ? (
                <span className="flex min-w-0 items-center gap-1 overflow-hidden" data-card-tags>
                  {visibleTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      data-card-no-open
                      onClick={(event) => {
                        event.stopPropagation();
                        actions.setTagFilter(tag);
                      }}
                      aria-label={`只看标签 #${tag}`}
                      title={`只看 #${tag}`}
                      className="press inline-flex min-w-0 max-w-[7.5rem] shrink items-center rounded-md bg-accent-50/75 px-1.5 py-0.5 text-[11px] font-medium text-accent-700 hover:bg-accent-100"
                    >
                      <span className="truncate">#{tag}</span>
                    </button>
                  ))}
                  {cardTags.length > 2 ? (
                    <span
                      title={cardTags
                        .slice(2)
                        .map((tag) => `#${tag}`)
                        .join(' ')}
                      className="shrink-0 rounded-md bg-paper-deep px-1.5 py-0.5 font-mono text-[10px] text-ink-400"
                    >
                      +{cardTags.length - 2}
                    </span>
                  ) : null}
                </span>
              ) : null}

              {interactiveCard ? (
                <button
                  type="button"
                  data-card-no-open
                  aria-expanded={widgetExpanded}
                  aria-label={widgetExpanded ? '收起交互卡' : '展开交互卡'}
                  onClick={(event) => {
                    event.stopPropagation();
                    setWidgetExpanded((expanded) => !expanded);
                  }}
                  className={cn(
                    'press inline-flex shrink-0 items-center gap-0.5 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors',
                    widgetExpanded
                      ? 'border-accent-200 bg-accent-50 text-accent-700'
                      : 'border-line-soft bg-paper-deep text-ink-500 hover:border-line-strong hover:text-ink-700',
                  )}
                >
                  {widgetExpanded ? '收起交互卡' : '展开交互卡'}
                  <Icon
                    name="chevronDown"
                    className={cn('h-2.5 w-2.5 transition-transform', widgetExpanded && 'rotate-180')}
                  />
                </button>
              ) : null}

              {/* 卡面时间 = 最后编辑时间；创建时间在 title 与 ••• 菜单里 */}
              <span
                data-card-time
                title={timeTitle(card)}
                className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-ink-400"
              >
                {date}
              </span>

              {/* 桌面悬停快捷动作条（归属 + 更多）；保持克制避免噪音 */}
              <div
                className={cn(
                  'ml-1 shrink-0 items-center gap-0.5 rounded-lg border border-transparent transition-opacity',
                  menuOpen || triageFocused || isUncategorized || inboxMode
                    ? 'flex opacity-100'
                    : 'hidden group-hover:flex group-focus-within:flex',
                )}
              >
                {isUncategorized || inboxMode ? (
                  <button
                    type="button"
                    data-card-no-open
                    onClick={(event) => {
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      actions.openLibraryPopover(card.id, rect.left, rect.bottom + 6);
                    }}
                    aria-label="归入主库或文件夹"
                    title="一键归入主库或文件夹 (M)"
                    className={cn(
                      'press inline-flex items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors',
                      inboxMode
                        ? 'h-6 bg-ink-950 text-surface hover:opacity-90'
                        : 'h-6 bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 hover:bg-amber-100',
                    )}
                  >
                    <Icon name="folderMove" className="h-3 w-3" />
                    <span>{inboxMode ? '归入主库' : '归库'}</span>
                    {inboxMode ? <Icon name="chevronDown" className="h-2.5 w-2.5 opacity-75" /> : null}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-card-no-open
                    onClick={(event) => {
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      actions.openLibraryPopover(card.id, rect.left, rect.bottom + 6);
                    }}
                    aria-label="移动到主库或文件夹"
                    title="移动到主库或文件夹"
                    className="press grid h-6 w-6 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.07] hover:text-ink-950"
                  >
                    <Icon name="folderMove" className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleMenu}
                  data-card-menu-trigger
                  aria-label="更多操作"
                  title="更多操作（右键卡片也可打开）"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  className={cn(
                    'press grid h-6 w-6 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.07] hover:text-ink-950',
                    menuOpen && 'bg-black/[0.07] text-ink-950',
                  )}
                >
                  <Icon name="more" className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {rowPreview.imageUrl ? (
            <img
              src={rowPreview.imageUrl}
              alt={`${rowPreview.title} 的图片`}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="h-14 w-14 shrink-0 rounded-[12px] border border-line-soft bg-paper-deep object-cover"
            />
          ) : null}
        </div>
      ) : isBoardMacroGhost ? (
        /* 白板 L1 鸟瞰（分区内卡片）：静默几何占位，让位于顶层分区的宏观海报封面 */
        <div className="min-w-0 select-none" data-board-card-mode="macro-ghost" aria-hidden="true">
          <div className="h-2.5 w-3/4 rounded-full bg-ink-300/45" />
          <div className="mt-2 h-2 w-1/2 rounded-full bg-ink-200/40" />
        </div>
      ) : isBoardMacroLandmark ? (
        /* 白板 L1 鸟瞰（游离卡 / 当前聚焦卡）：反缩放高可读标题牌，远景仍一眼辨认 */
        <div
          className="flex min-w-0 flex-1 flex-col justify-center gap-1.5"
          data-board-card-mode="macro-landmark"
        >
          <p
            className="line-clamp-2 font-bold leading-tight tracking-[-0.015em] text-ink-950"
            style={{
              fontSize: `${Math.round(Math.min(34, Math.max(18, 12.5 / Math.max(0.24, boardZoom))))}px`,
            }}
          >
            {title || '富文本文档'}
          </p>
          {visibleTags.length > 0 ? (
            <span
              className="truncate font-medium text-accent-700"
              style={{
                fontSize: `${Math.round(Math.min(22, Math.max(13, 8.5 / Math.max(0.24, boardZoom))))}px`,
              }}
            >
              #{visibleTags[0]}
            </span>
          ) : null}
        </div>
      ) : isBoardOutlineLod ? (
        /* 白板 L2 标题纲要态：隐藏难以辨认的细小正文，放大标题为清晰纲要卡（保持原始占位零跳动） */
        <div
          className="flex min-w-0 flex-1 flex-col justify-between gap-2"
          data-board-card-mode="outline"
        >
          <div className="flex items-start gap-1.5">
            {isAI ? (
              <span className="mt-1 shrink-0 text-accent-500" title="AI 匠造" aria-label="AI 匠造">
                <Icon name="sparkle" className="h-4 w-4" />
              </span>
            ) : isCrossLib ? (
              <span className="mt-1 shrink-0 text-indigo-500" title={`引用自 ${homeTitle}`}>
                <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
              </span>
            ) : interactiveCard ? (
              <span className="mt-1 shrink-0 text-accent-600">
                <Icon name="calculator" className="h-4 w-4" />
              </span>
            ) : null}
            <h3 className="min-w-0 flex-1 line-clamp-3 text-[16.5px] font-semibold leading-[1.38] tracking-[-0.015em] text-ink-950">
              {renderMathPlainText(title || '富文本文档', `c_bo_${card.id}`)}
            </h3>
          </div>
          {visibleTags.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {visibleTags.map((tag) => (
                <span
                  key={tag}
                  className="max-w-[8.5rem] truncate rounded-md bg-accent-50 px-1.5 py-0.5 text-[12px] font-medium text-accent-700"
                >
                  #{tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : isBoardFolded ? (
        /* 白板折叠态：仅留单行标题，高密度浏览不遮画布 */
        <div className="min-w-0 pr-14" data-board-card-mode="folded">
          <p className="flex items-center gap-1.5 text-body text-ink-900">
            {isAI ? (
              <span className="shrink-0 text-accent-500" title="AI 匠造" aria-label="AI 匠造">
                <Icon name="sparkle" className="h-3.5 w-3.5" />
              </span>
            ) : isCrossLib ? (
              <span className="shrink-0 text-indigo-500" title={`引用自 ${homeTitle}`}>
                <Icon name="arrowUpRight" className="h-3 w-3" />
              </span>
            ) : null}
            <span className="min-w-0 truncate font-medium leading-6 tracking-[-0.01em]">
              {title || '富文本文档'}
            </span>
          </p>
        </div>
      ) : isBoardFull ? (
        /* 白板展开全文态：画布内直接阅读完整富文本或活体交互卡，内容超出时卡片内独立滚动 */
        <div className="min-w-0" data-board-card-mode="full">
          <div className="flex items-center gap-1.5 pr-14">
            {isAI ? (
              <span className="shrink-0 text-accent-500" title="AI 匠造" aria-label="AI 匠造">
                <Icon name="sparkle" className="h-3.5 w-3.5" />
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-body font-semibold leading-6 tracking-[-0.01em] text-ink-900">
              {title || '富文本文档'}
            </span>
          </div>
          {noteCard ? (
            <div
              data-board-card-scroll
              onWheel={(event) => {
                const el = event.currentTarget;
                if (el.scrollHeight > el.clientHeight + 2) {
                  event.stopPropagation();
                }
              }}
              className="mt-2 max-h-[420px] select-text overflow-y-auto overscroll-contain border-t border-line-soft pt-2 pr-1"
            >
              <RichText
                doc={noteCard.payload.doc}
                className="text-[12.5px] leading-[1.65] text-ink-700"
                onTagClick={(tag) => actions.setTagFilter(tag)}
              />
            </div>
          ) : interactiveCard ? (
            <div
              data-card-no-open
              data-no-drag
              onPointerDown={(event) => event.stopPropagation()}
              onWheel={(event) => {
                const el = event.currentTarget;
                if (el.scrollHeight > el.clientHeight + 2) {
                  event.stopPropagation();
                }
              }}
              className="mt-2 max-h-[420px] overflow-y-auto overscroll-contain border-t border-line-soft pt-2.5"
            >
              <InteractiveWidget card={interactiveCard} compact={false} />
            </div>
          ) : null}
        </div>
      ) : (
        <>
          {/* 空间视图：标题 + 摘要（白板默认紧凑态 / 看板 / 导图叶子的阅读密度） */}
          <div className={cn('min-w-0', variant === 'board' ? 'pr-14' : 'pr-8')}>
            <p className={cn('flex items-start gap-1.5 text-ink-900', isCompact ? 'text-body' : 'text-title')}>
              {/* v3.2 待办列勾选框（契约 §3.5）：只由 kanban 传 todo 时出现，日志流 / 白板 / 导图无变化 */}
              {todo ? (
                <button
                  type="button"
                  data-card-no-open
                  data-card-todo
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleTodo?.();
                  }}
                  aria-label={todo.done ? '标记未完成' : '标记完成'}
                  aria-pressed={todo.done}
                  title={todo.done ? '取消完成' : '标记完成'}
                  className={cn(
                    'mt-[2px] grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 transition-colors',
                    todo.done
                      ? 'border-jade-600 bg-jade-600 text-white'
                      : 'border-line-strong/80 bg-surface text-transparent hover:border-jade-500',
                  )}
                >
                  <Icon name="check" className="h-3 w-3" strokeWidth={3} />
                </button>
              ) : null}
              {isAI ? (
                <span className="mt-1 shrink-0 text-accent-500" title="AI 匠造" aria-label="AI 匠造">
                  <Icon name="sparkle" className="h-3.5 w-3.5" />
                </span>
              ) : null}
              <span
                className={cn(
                  'min-w-0 break-words font-medium leading-[1.5] tracking-[-0.01em]',
                  isCompact ? 'line-clamp-2' : 'line-clamp-3',
                  todo?.done && 'text-ink-400 line-through',
                )}
              >
                {renderMathPlainText(title || '富文本文档', `c_bt_${card.id}`)}
              </span>
            </p>
            {summary ? (
              <p
                className={cn(
                  'mt-1 break-words',
                  isCompact
                    ? 'line-clamp-2 text-caption leading-[1.6] text-ink-400'
                    : 'line-clamp-2 text-body leading-[1.62] text-ink-500',
                )}
              >
                {renderMathPlainText(summary, `c_bs_${card.id}`)}
              </p>
            ) : null}
          </div>

          {interactiveCard && !isCompact ? (
            <div className="mt-3">
              <InteractiveWidget card={interactiveCard} compact={false} />
            </div>
          ) : null}
        </>
      )}

      {/* 交互卡展开：日志流默认收起，需要操作时再展开，不把列表撑高 */}
      {isStreamRow && interactiveCard && widgetExpanded ? (
        <div
          className="mt-3 animate-fade-slide border-t border-line-soft pt-3"
          data-card-no-open
          data-interactive-card-expanded
        >
          <InteractiveWidget card={interactiveCard} compact={false} />
        </div>
      ) : null}

      {/* 空间视图底部一行：时刻、跨库来源、待归库、行内标签。折叠态隐藏底部行保持极简。 */}
      {!isStreamRow && !isBoardFolded && (showDate || isCrossLib || visibleTags.length > 0 || (isUncategorized && !isCompact)) ? (
        <footer className="mt-2 flex min-w-0 items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2.5">
            {isCrossLib ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  actions.openLibrary(card.libraryId);
                }}
                title={`引用自「${homeTitle}」，点击进入该主库`}
                className="press inline-flex min-w-0 items-center gap-0.5 text-micro font-medium text-indigo-600 hover:text-indigo-700"
              >
                <Icon name="arrowUpRight" className="h-3 w-3 shrink-0" />
                <span className="truncate">引用自 {homeTitle}</span>
              </button>
            ) : null}
            {isUncategorized && !isCompact ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-micro font-medium text-amber-700">
                <span className="h-1 w-1 rounded-full bg-amber-500" />
                收集箱
              </span>
            ) : null}
            {visibleTags.length > 0 ? (
              <span className="flex min-w-0 items-center gap-1 overflow-hidden" data-card-tags>
                {visibleTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    data-card-no-open
                    onClick={(event) => {
                      event.stopPropagation();
                      actions.setTagFilter(tag);
                    }}
                    aria-label={`只看标签 #${tag}`}
                    title={`只看 #${tag}`}
                    className="press inline-flex min-w-0 max-w-[7.5rem] shrink items-center rounded px-1 text-micro font-medium text-accent-600 hover:bg-accent-50"
                  >
                    <span className="truncate">#{tag}</span>
                  </button>
                ))}
              </span>
            ) : null}
          </span>
          {showDate ? (
            <span
              className="shrink-0 font-mono text-micro tabular-nums text-ink-500"
              data-card-time
              title={timeTitle(card)}
            >
              {date}
            </span>
          ) : null}
        </footer>
      ) : null}

      {/* `•••` 菜单：卡片信息 + 低频动作全部在这里。
          卡片任意处都能打开编辑器了，所以菜单自己标 data-card-no-open：
          点菜单留白（分组标题 / 底部信息行）不能顺手把编辑器开出来。 */}
      {menuOpen
        ? createPortal(
            <div
              ref={menuRef}
              data-card-no-open
              role="menu"
              aria-label="卡片操作"
              style={menuPosition ?? undefined}
              className="z-[80] animate-pop-in overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1 shadow-float"
            >
          {/* 第一组：置顶 / 编辑 / 多选 */}
          {menuItem(isPinned ? '取消置顶' : '置顶到卡片流', 'pin', () => actions.togglePinCard(card.id), {
            hint: isPinned ? '已置顶' : undefined,
          })}
          {noteCard
            ? menuItem('编辑文档', 'edit', () => {
                if (onOpen) onOpen();
                else actions.openEditor(card.id, isSpatial || (typeof window !== 'undefined' && window.innerWidth >= 960) ? 'peek' : 'full');
              })
            : interactiveCard && isInView
              ? menuItem('打开交互卡', 'sparkle', () => {
                  if (onOpen) onOpen();
                  else actions.openEditor(card.id, 'peek');
                })
              : null}
          {!selectionActive ? menuItem('多选整理', 'check', () => actions.startSelection(card.id)) : null}
          {menuItem('问 Lumir AI', 'sparkles', () => {
            actions.setSelectedCards([card.id]);
            actions.openAiSheet({ scope: 'selected', cardId: card.id });
          })}
          {noteCard ? menuItem('复制 Markdown', 'copy', () => void actions.copyCardMarkdown(card.id)) : null}
          {menuItem('分享 / 导出', 'share', () => actions.openShare({ cardId: card.id }))}

          <div className="my-1 h-px bg-line-soft" />
          <p className="px-2.5 pb-0.5 pt-1 text-micro font-semibold text-ink-400">归属与位置</p>
          {menuItem(`移动到…（${homeIcon} ${cardFolder ? `${homeTitle} / ${cardFolder.title}` : homeTitle}）`, 'folderMove', () => actions.openMoveLibrary(card.id))}
          {!isInView ? menuItem('挂载到视图', 'pinView', () => actions.openMountView(card.id)) : null}
          {unmount ? menuItem('移出当前视图', 'close', () => unmount()) : null}
          {interactiveCard ? menuItem('分离为悬浮小窗', 'detach', () => actions.detachCard(card.id)) : null}

          {isAI ? (
            <>
              <div className="my-1 h-px bg-line-soft" />
              {menuItem(lineageOpen ? '收起 AI 血统' : '查看 AI 血统', 'sparkle', () => setLineageOpen((open) => !open))}
            </>
          ) : null}

          <div className="my-1 h-px bg-line-soft" />
          {menuItem('删除卡片', 'trash', () => actions.deleteCard(card.id), { tone: 'danger' })}

          {/* 位置放最后：删除 / 编辑这些主路径先露出；位置列表再长也只影响菜单内部滚动 */}
          {!isInView && locations.length > 0 ? (
            <>
              <div className="my-1 h-px bg-line-soft" />
              <p className="px-2.5 pb-0.5 pt-1 text-micro font-semibold text-ink-400">
                位于 · {locations.length} 个视图
              </p>
              {locations.slice(0, 4).map((location) => (
                <button
                  key={location.viewId}
                  type="button"
                  role="menuitem"
                  onClick={runMenu(() => openLocation(location))}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-caption text-ink-600 hover:bg-paper-deep hover:text-ink-900"
                >
                  <Icon
                    name={viewIcon(location.viewType)}
                    className={cn('h-3.5 w-3.5 shrink-0 opacity-70', location.isCrossLibrary && 'text-indigo-600')}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {location.libraryTitle} · {location.viewTitle}
                    {location.page ? ` · P.${location.page}` : ''}
                  </span>
                </button>
              ))}
            </>
          ) : null}

          {/* 菜单底部：创建 / 修改 / 字数（卡面只显示"最后编辑"，创建时间在这里保留） */}
          <div className="mt-1 border-t border-line-soft px-2.5 pb-1 pt-1.5 font-mono text-micro tabular-nums text-ink-400">
            {`创建 ${compactStamp(times.createdStamp)} · 修改 ${compactStamp(times.updatedStamp)}`}
            {noteCard ? ` · ${stats?.chars ?? 0} 字` : ''}
          </div>
        </div>,
            document.body,
          )
        : null}

      {/* AI 血统：只有主动从菜单展开时才出现 */}
      {isAI && lineageOpen ? (
        <div
          data-card-no-open
          className="mt-2 rounded-xl border border-accent-100 bg-accent-50/60 p-2.5 text-caption"
        >
          {card.aiMeta ? (
            <>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-accent-700">AI 血统</span>
                <span className="text-ink-500">
                  源卡片 <span className="font-mono tabular-nums text-ink-700">{card.aiMeta.sourceCardIds.length}</span> 张
                </span>
                <span className="text-ink-500">
                  模型 <span className="font-mono text-ink-700">{card.aiMeta.model}</span>
                </span>
                {card.aiMeta.editedByHuman ? (
                  <Chip tone="amber" className="ml-auto">
                    人工改过
                  </Chip>
                ) : null}
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-ink-700">
                指令：{card.aiMeta.prompt || '（未记录）'}
              </p>
            </>
          ) : (
            <p className="text-ink-500">这张卡标记为 AI 生成，但缺少血统记录。</p>
          )}
        </div>
      ) : null}
    </article>
  );

  return cardNode;
});

/** 视图类型 → 图标名。 */
function viewIcon(type: ViewType): IconName {
  if (type === 'board') return 'board';
  if (type === 'kanban') return 'kanban';
  if (type === 'pdf') return 'pdf';
  return 'mindmap';
}

/** 供空间视图复用的小型叶子卡片（导图内联叶子 / 卡片仓条目）。 */
export function CardLeaf({
  card,
  contextLibraryId,
  onClick,
  footer,
  showDate = true,
}: {
  card: Card;
  contextLibraryId?: string | null;
  onClick?: () => void;
  footer?: ReactNode;
  /** 导图内联叶子传 false：结构视图里时间不参与阅读。 */
  showDate?: boolean;
}) {
  const { state } = useApp();
  const homeLibrary = selectLibrary(state.db, card.libraryId);
  const isCrossLib = Boolean(contextLibraryId && contextLibraryId !== card.libraryId);
  const isUncategorized = card.libraryId === UNCATEGORIZED_LIB_ID;
  const preview = card.cardType === 'note' ? compactPreview(card) : null;
  const title = preview?.title ?? (card.cardType === 'interactive' ? card.payload.title : '富文本文档');
  const summary = preview?.summary ?? (card.cardType === 'interactive' ? interactiveSummary(card) : '');
  const date = dateLabel(card);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick?.();
        }
      }}
      aria-label={`打开卡片：${cardLabel(card)}`}
      className={cn(
        'press w-full min-w-0 cursor-pointer rounded-xl border bg-surface p-2.5 text-left shadow-hairline transition-colors hover:border-line-strong',
        isCrossLib ? 'border-indigo-100' : 'border-line',
      )}
    >
      <p className="flex items-start gap-1.5 text-caption font-medium leading-[1.5] text-ink-900">
        {card.cardType === 'interactive' ? (
          <span className="mt-0.5 shrink-0 text-accent-500" title="活体交互卡">
            <Icon name="sparkle" className="h-3 w-3" />
          </span>
        ) : isCrossLib ? (
          <span className="mt-0.5 shrink-0 text-indigo-500" title={`引用自 ${homeLibrary?.title ?? '其他主库'}`}>
            <Icon name="arrowUpRight" className="h-3 w-3" />
          </span>
        ) : isUncategorized ? (
          <span className="mt-0.5 shrink-0 text-amber-500" title="收集箱">
            <Icon name="inbox" className="h-3 w-3" />
          </span>
        ) : null}
        <span className="line-clamp-2 min-w-0 break-words">
          {renderMathPlainText(title, `c_pt_${card.id}`)}
        </span>
      </p>
      {summary ? (
        <p className="mt-1 line-clamp-1 break-words text-micro leading-relaxed text-ink-400">
          {renderMathPlainText(summary, `c_ps_${card.id}`)}
        </p>
      ) : null}
      {showDate || footer ? (
        <div className="mt-1.5 flex items-center justify-between gap-1">
          {showDate ? (
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-300">{date}</span>
          ) : (
            <span />
          )}
          {footer ? <span className="min-w-0">{footer}</span> : null}
        </div>
      ) : null}
    </div>
  );
}