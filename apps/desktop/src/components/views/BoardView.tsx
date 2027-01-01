/**
 * 白板视图 v8（Crystal PKM v8 UI · 规范 §4.1）：
 * 相机画布 + Section 空间磁吸分区 + Section 瞬移胶囊 + Handle-to-Handle 贝塞尔连线。
 *
 * 布局取舍：
 * - **相机画布**（不是 v7 的 scroll 容器）：`translate(x,y) scale(zoom)` 一层 transform。
 *   卡片 / Section 的 `posX/posY` 是画布世界坐标，屏幕坐标 = 世界坐标 × zoom + 相机位移；
 *   `views.config.viewport` 记住视口，用户停止平移 / 缩放 500ms 后 `actions.saveViewport` 落盘。
 *   打开一个没有记忆视口的白板时自动 fit 全部内容（全图先给轮廓，再放大读细节）。
 * - **分层**：分区框（底层）→ 连线 SVG（屏幕坐标层，线宽不随缩放变粗）→ 卡片 → 连线关系词胶囊 → 工具条。
 *   连线在 SVG 里按屏幕坐标画：线宽 / 终点圆 / 标签在任何缩放下都清晰可点。
 * - **拖拽只在 pointerup 提交一次**：每个 pointermove 都写库会把撤销栈塞满、也会反复整库落盘。
 *   移动过程用本地 preview 跟随（分区拖动时子卡跟着预览平移）；指针位移 <3px 视为轻点。
 * - **Section 磁吸**：松手时用**世界坐标**命中分区矩形（不依赖 DOM 层级，卡片压在分区上也命中）：
 *   命中 → `moveBoardItemToSection(itemId, sectionId, x, y)`；原本有分区且落空 → 移出分区；
 *   否则 → `moveBoardItem`。「整理即归库」副作用由 store 统一处理。
 * - **Handle-to-Handle 连线**：不再有「↔ 连线」模式按钮。点卡片 → 选中 + 开 Side-Peek；
 *   选中卡片四边中点出现 10px 锚点，从锚点拉出虚线，松手在另一张卡上 → `addBoardEdge`。
 *   连线中点常驻关系词胶囊 → `openEdgeLabelEdit`，Enter 保存 / Esc 取消 / 删除连线。
 *   旧 v4 的 `view.edges` 不再读写，统一走 `viewEdges(view)`（`config.edges`）。
 * - **Section 顶部瞬移胶囊**：横向滚动，点分区 320ms ease-out 动画把相机送到「分区居中完整显示」；
 *   全局概览 fit 所有分区 + 游离卡；新建分区落在视口中心的世界坐标并直接进入 inline 重命名。
 * - **卡片仓**：右上角「+ 放入卡片」→ `openCardShelf({ viewId, sectionId })`（激活分区 =
 *   当前选中卡片所属分区，否则相机中心命中的分区）。卡片仓拖上板通过 `crystal:shelf-drop`
 *   自定义事件交回本视图：把 client 坐标换算成世界坐标，命中分区 / 空白后 `dropCardFromShelf`。
 * - `touch-action: none` 只加在画布与卡片上：胶囊条的横向滚动仍是原生手势，
 *   手机上不会出现「想滑胶囊条却在拖画布」的错位。
 * - **双指手势（手机）**：捏合缩放 + 双指平移由 `usePinchZoom` 在画布捕获阶段接管，
 *   第二根手指落下时立即取消进行中的拖卡 / 框选 / 平移会话；缩放以双指中点为锚点，
 *   与滚轮 / 按钮共用 0.3–2.0 的缩放范围。手机端顶部工具条收成图标，把宽度让给胶囊条。
 * - **Heptabase 式交互增强（v8.1，纯增量）**：
 *   1. 拖拽对齐：拖卡片 / 拖 Section 标题栏时，与其它卡片 / Section 的左中右、上中下在
 *      6 屏幕 px 内吸附，并画 1px 靛蓝贯穿参考线（屏幕坐标层，松手 / 取消即消失；
 *      吸附只改本地 preview，pointerup 仍只提交一次）。
 *   2. 框选多选：桌面 Shift + 空白拖动，或右上角「框选」toggle（触屏）后在空白处拖动；
 *      矩形与卡片相交即实时高亮，松手一次 `setSelectedCards`（0 张则 `clearSelection`）。
 *      普通空白拖动仍是平移，互不冲突。
 *   3. Section 右下角 resize 手柄：悬停 / 选中 / 触屏时出现（视觉 14px、热区 28px），
 *      拖动只改本地预览宽高（最小 220 × 140），松手一次 `resizeBoardSection`。
 *   4. 双击空白画布 → `openCardShelf({ viewId, sectionId: 命中分区 ?? null })`；
 *      双击 Section 标题栏仍是重命名（它自己 stopPropagation）。
 *
 * 卡片内容统一交给 `<CardView variant="board" compact />`（跨库横幅 / 标题 / 摘要 /
 * 编辑 / 分离 / 移出都在里面）；长按 350ms 进入多选由卡片外层计时（CardView 的 disableLongPress）。
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { getStorageServices } from '@lumir/storage';
import { useApp } from '@/app/store';
import { CardView } from '@/components/cards/CardView';
import { CARD_SHELF_DROP_EVENT, type CardShelfDropDetail } from '@/components/cards/CardShelf';
import { Icon } from '@/components/Icon';
import { Button, EmptyState, cn } from '@/components/ui';
import { BoardInkLayer, type BoardInkMode } from './BoardInkLayer';
import { BoardMinimap } from './BoardMinimap';
import { BoardTextNodesLayer } from './BoardTextNodesLayer';
import {
  selectBoardItems,
  selectBoardSections,
  selectUngroupedBoardItems,
  type BoardSectionGroup,
} from '@lumir/core/domain/selectors';
import {
  BOARD_CARD_DEFAULT_WIDTH,
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  DEFAULT_SECTION_COLOR,
  SECTION_COLORS,
  SECTION_COLOR_LABELS,
  SECTION_HEADER_HEIGHT,
  SECTION_MAX_DEPTH,
  SECTION_PADDING,
  boardCardDisplayModeOf,
  boardCardWidthOf,
  isBoardLocked,
  sectionRect,
  viewEdges,
  type BoardAnchor,
  type BoardEdge,
  type BoardEdgeArrow,
  type BoardEdgeStyle,
  type Card,
  type DisplayMode,
  type SectionColor,
  type ViewCardItem,
  type ViewSectionItem,
  type WorkspaceView,
} from '@lumir/core/domain/types';
import { ViewIcon } from './ViewIcon';
import { usePinchZoom } from './usePinchZoom';
import { useI18n } from '@/i18n';
import {
  BOARD_TIER_SNAP_ZOOMS,
  BOARD_ZOOM_MAX,
  BOARD_ZOOM_MIN,
  computeAdaptiveDotGridSpacing,
  computeBezierHandleDistance,
  computeEdgeEndPullback,
  computeEdgeLabelMaxWidth,
  computeEdgeLabelScale,
  computeSectionMacroCoverLayout,
  computeSectionTitleScale,
  computeWheelZoomFactor,
  rectIntersectsBoardViewport,
  resolveBoardCardLod,
  resolveBoardZoomTier,
  shouldHideCrampedEdgeLabel,
  shouldHideSubSectionInMacro,
  shouldShowEdgeLabelAtZoom,
  shouldShowSectionMacroCover,
  type BoardZoomTier,
} from '@lumir/core/domain/boardSemanticZoom';
import {
  BOARD_ORGANIZE_MODES,
  type BoardOrganizeMode,
} from '@lumir/core/domain/boardAutoOrganize';

// ---------------------------------------------------------------------------
// 几何 / 手势常量
// ---------------------------------------------------------------------------

/** 白板卡片默认宽度（px）：单卡未自定义宽度时回落此值（248）。 */
const CARD_WIDTH = BOARD_CARD_DEFAULT_WIDTH;
/** 卡片实测高度之前的估算值（px）：连线端点 / 包围盒估算都先按它兜底。 */
const DEFAULT_CARD_HEIGHT = 148;
/** 卡片默认坐标（px）：与 ops.mountCardToView 的自动错位起点一致。 */
const DEFAULT_POSITION = 24;

/** 相机缩放范围：0.22 是「全板分区鸟瞰」下限，2.20 是「L4 全文精读」上限。 */
const MIN_ZOOM = BOARD_ZOOM_MIN;
const MAX_ZOOM = BOARD_ZOOM_MAX;
const BOARD_SEMANTIC_ZOOM_STORAGE_KEY = 'lumir_board_semantic_zoom_v1';
const BOARD_ORGANIZE_MODE_STORAGE_KEY = 'lumir_board_organize_mode_v1';

function loadBoardOrganizeMode(): BoardOrganizeMode {
  try {
    const raw = getStorageServices().kv.getItem(BOARD_ORGANIZE_MODE_STORAGE_KEY);
    if (raw === 'gentle' || raw === 'flow' || raw === 'grid' || raw === 'cluster') return raw;
  } catch {
    /* ignore */
  }
  return 'gentle';
}

const BOARD_TIER_LABELS: Record<
  BoardZoomTier,
  { shortZh: string; shortEn: string; titleZh: string; titleEn: string }
> = {
  1: { shortZh: '鸟瞰', shortEn: 'Macro', titleZh: 'L1 分区鸟瞰：点击分区直接进入', titleEn: 'L1 Macro: click a section to dive in' },
  2: { shortZh: '纲要', shortEn: 'Outline', titleZh: 'L2 标题纲要：聚焦所有卡片标题与结构', titleEn: 'L2 Outline: readable titles across the board' },
  3: { shortZh: '摘要', shortEn: 'Cards', titleZh: 'L3 标准摘要：日常编排与连线', titleEn: 'L3 Summary: standard working view' },
  4: { shortZh: '全文', shortEn: 'Read', titleZh: 'L4 全文精读：自动展开视口内卡片全文', titleEn: 'L4 Reading: auto-expand visible cards' },
};

function loadBoardSemanticZoomEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return getStorageServices().kv.getItem(BOARD_SEMANTIC_ZOOM_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}
/** 缩放按钮步长 */
const ZOOM_STEP = 0.2;
/** 轻点判定：指针位移小于这个值不算拖拽 */
const DRAG_THRESHOLD = 3;
/** 长按进入多选（与 CardView 的 350ms 一致，但计时改由卡片外层接管） */
const LONG_PRESS_MS = 350;
/** 长按期间允许的手指抖动（px），超过即视为拖拽而不是长按 */
const LONG_PRESS_MOVE_TOLERANCE = 8;
/** 拖拽 / 长按结束后，这段时间内的 click 视为手势副作用丢掉 */
const CLICK_SUPPRESS_MS = 350;
/** 相机变化后延迟落盘（400–600ms 区间内，太短会频繁写库，太长会丢掉最后一次浏览位置） */
/**
 * 视口保存防抖：视口属于浏览状态、不进撤销栈，但整库快照落盘成本不低
 * （IndexedDB replaceAll 会重写六个仓库），所以 1.5s 停顿才写一次，
 * 而不是 500ms 级的"每挪一下就全库重写"。
 */
const VIEWPORT_SAVE_DEBOUNCE_MS = 1500;
/** Section 瞬移动画时长（规范 4.1B：320ms ease-out） */
const SECTION_FOCUS_MS = 320;
/** 瞬移聚焦分区时允许的最大缩放（分区通常 320×240，没必要放到 2 倍） */
const SECTION_FOCUS_MAX_ZOOM = 1.25;
/** 全局概览允许的最大缩放：全图优先，不把两张卡的小白板放成巨幅 */
const OVERVIEW_MAX_ZOOM = 1;
/** 画布四周适配留白（px） */
const FIT_PADDING_X = 20;
/** 顶部浮动胶囊条高度：fit 时把它扣掉，避免顶部胶囊与放入卡片按钮盖住首行卡片 */
const TOP_CHROME_HEIGHT = 76;
/** 底部工具坞 / 缩放控件高度：fit 时同样扣掉 */
const BOTTOM_CHROME_HEIGHT = 76;
/** 锚点视觉直径（px）：规范要求 10px 蓝紫锚点 */
const HANDLE_DOT_SIZE = 10;
/** 锚点点击热区（px）：视觉 10px，热区 20px，手机上也点得中 */
const HANDLE_HIT_SIZE = 20;
/** 关系词最大长度（与 ops 的 24 字截断一致） */
const EDGE_LABEL_MAX_LENGTH = 24;
/** 关系词编辑浮层宽度（px） */
const EDGE_EDITOR_WIDTH = 232;
/** 分区菜单宽度（px） */
const SECTION_MENU_WIDTH = 176;
/** 分区菜单估算高度（px）：用于把它钳在画布内 */
const SECTION_MENU_ESTIMATED_HEIGHT = 208;
/** Section 标题最大长度 */
const SECTION_TITLE_MAX_LENGTH = 40;
/** 拖拽对齐参考线的吸附阈值（屏幕 px）：除以 zoom 换算成世界坐标，任何缩放下手感一致 */
const ALIGN_SNAP_PX = 6;
/** Section 右下角 resize 手柄：视觉 14px，热区 28px（手指也点得中） */
const SECTION_RESIZE_VISUAL_SIZE = 14;
const SECTION_RESIZE_HIT_SIZE = 28;
/** Section resize 的 UI 尺寸下限（世界坐标）：比领域下限更严，保证 248px 卡与标题都放得下 */
const SECTION_RESIZE_MIN_WIDTH = 220;
const SECTION_RESIZE_MIN_HEIGHT = 140;
/** Section resize 的 UI 尺寸上限：与领域 ops 的 clamp 保持一致（2400 × 2000） */
const SECTION_RESIZE_MAX_WIDTH = 2400;
const SECTION_RESIZE_MAX_HEIGHT = 2000;
/** resize 手柄显隐的过渡时长（ms）：克制，只做透明度过渡 */
const GESTURE_TRANSITION_MS = 150;

const BOARD_ANCHORS: readonly BoardAnchor[] = ['top', 'right', 'bottom', 'left'];

const ANCHOR_LABELS: Record<BoardAnchor, string> = {
  top: '上边',
  right: '右边',
  bottom: '下边',
  left: '左边',
};

// ---------------------------------------------------------------------------
// 基础类型
// ---------------------------------------------------------------------------

interface Point {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Camera {
  x: number;
  y: number;
  zoom: number;
}

interface FitPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

type BoardCardEntry = { item: ViewCardItem; card: Card };

interface CardDragState {
  /** 主拖动卡片的 itemId */
  primaryItemId: string;
  /** itemId → 本地预览世界坐标（支持单卡与多选批量同移） */
  positions: Record<string, Point>;
}

interface CardDragMember {
  itemId: string;
  cardId: string;
  originX: number;
  originY: number;
  originSectionId: string | null;
}

interface CardDragSession {
  itemId: string;
  cardId: string;
  pointerId: number;
  element: HTMLDivElement;
  startClientX: number;
  startClientY: number;
  /** 指针相对主卡片左上角的世界坐标偏移：拖动中保持不变，避免卡片跟手时「跳一下」 */
  offsetX: number;
  offsetY: number;
  /** 主卡初始坐标（批量拖动时按 delta 平移其余选中卡） */
  originX: number;
  originY: number;
  /** 最新主卡本地坐标：pointerup 才提交 */
  lastX: number;
  lastY: number;
  /** 最新指针世界坐标：松手时辅助做 Section 命中 */
  lastPointerWorld: Point;
  /** 拖动开始前主卡片所属分区：松手落空时用来判断「移出分区」 */
  originSectionId: string | null;
  /** 参与本次拖动的全部卡片（单卡时长度为 1，多选同移时为全部已选白板卡） */
  members: CardDragMember[];
  moved: boolean;
  longPressFired: boolean;
}

interface SectionDragState {
  sectionId: string;
  /** 随父分区同步平移的全部后代分区 id（含自身） */
  affectedSectionIds: ReadonlySet<string>;
  deltaX: number;
  deltaY: number;
}

interface SectionDragSession {
  sectionId: string;
  pointerId: number;
  element: HTMLDivElement;
  startClientX: number;
  startClientY: number;
  /** 分区自身 posX / posY：提交时用 origin + delta（不要用包围盒，包围盒含留白） */
  originX: number;
  originY: number;
  /** 拖动前所属父分区 id（松手时判定是否变更嵌套关系） */
  originParentId: string | null;
  /** 本分区及所有后代分区 id（不能嵌套进自己或后代；拖动时整棵子树同步平移） */
  affectedSectionIds: ReadonlySet<string>;
  /** 本分区子树向下延伸高度（用于校验嵌套后不超过 SECTION_MAX_DEPTH） */
  subtreeHeight: number;
  deltaX: number;
  deltaY: number;
  moved: boolean;
}

interface CardResizeSession {
  itemId: string;
  pointerId: number;
  element: HTMLButtonElement;
  startClientX: number;
  originWidth: number;
  width: number;
  moved: boolean;
}

interface CardResizePreview {
  itemId: string;
  width: number;
}

interface CanvasContextMenuState {
  /** 画布内屏幕坐标 */
  screenX: number;
  screenY: number;
  /** 对应的世界坐标 */
  worldX: number;
  worldY: number;
  /** 右键命中的分区（可为空） */
  sectionId: string | null;
  sectionTitle: string | null;
  canNestChildSection: boolean;
}

interface ConnectSession {
  fromItemId: string;
  fromAnchor: BoardAnchor;
  pointerId: number;
  /** 实时磁吸命中的目标卡与最近锚点 */
  targetItemId: string | null;
  targetAnchor: BoardAnchor | null;
}

interface ConnectPreviewState {
  fromItemId: string;
  fromAnchor: BoardAnchor;
  /** 指针的画布内坐标（px，已扣掉 canvas 左上角），与 SVG 层同一坐标系 */
  pointerX: number;
  pointerY: number;
  /** 磁吸目标卡片与锚点（存在时连线终点自动贴合目标锚点） */
  targetItemId: string | null;
  targetAnchor: BoardAnchor | null;
}

interface PanSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  /** 是否由鼠标右键发起（右键拖动平移画布后要吞掉紧随其后的 contextmenu） */
  isRightButton?: boolean;
  active: boolean;
}

/** 拖拽对齐参考线：世界坐标上贯穿画布的 1px 线（x = 竖线，y = 横线） */
interface AlignGuides {
  x: number | null;
  y: number | null;
}

interface AlignmentSnap {
  /** 需要施加到移动矩形上的世界坐标偏移 */
  dx: number;
  dy: number;
  guides: AlignGuides | null;
}

/** 框选会话：client 坐标记起点（世界命中用），画布内坐标记矩形起点（渲染用） */
interface MarqueeSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  /** 画布内屏幕坐标（已扣掉 canvas 左上角） */
  startX: number;
  startY: number;
  active: boolean;
}

interface SectionResizeSession {
  sectionId: string;
  pointerId: number;
  element: HTMLButtonElement;
  startClientX: number;
  startClientY: number;
  /** 声明的 Section 矩形（posX / posY / width / height）：resizeBoardSection 的基准 */
  rectX: number;
  rectY: number;
  /** 手势开始时视觉包围盒：把指针位移映射成帧宽高，用户看到的就是跟手的 */
  boundsX: number;
  boundsY: number;
  frameWidth: number;
  frameHeight: number;
  /** 内容右下边界（实测卡高）：内容比声明矩形大时，视觉帧不能缩到内容以内 */
  contentRight: number | null;
  contentBottom: number | null;
  /** 内容底边（按 selector 的默认卡高 148 估算）：还原「声明矩形撑开帧」的规则 */
  contentBottomDefault: number | null;
  width: number;
  height: number;
  moved: boolean;
}

/** resize 的本地预览（不写库）：帧尺寸 + 将要提交的声明尺寸 */
interface SectionResizePreview {
  sectionId: string;
  width: number;
  height: number;
  frameWidth: number;
  frameHeight: number;
}

interface EdgeGeometry {
  edge: BoardEdge;
  path: string;
  end: Point;
  mid: Point;
  dx: number;
  dy: number;
  span: number;
  arrowOverride?: BoardEdgeArrow;
}

interface SectionTheme {
  frame: string;
  header: string;
  dot: string;
  badge: string;
  swatch: string;
}

// ---------------------------------------------------------------------------
// Section 低饱和 5 色板（只映射 Tailwind 默认低饱和色，不硬编码品牌色）
// ---------------------------------------------------------------------------

const SECTION_THEMES: Record<SectionColor, SectionTheme> = {
  slate: {
    frame: 'border-slate-300/70 bg-slate-400/[0.05] dark:border-slate-500/45 dark:bg-slate-400/[0.07]',
    header: 'border-slate-300/60 bg-slate-500/[0.08] text-slate-700 dark:border-slate-500/40 dark:bg-slate-500/[0.16] dark:text-slate-200',
    dot: 'bg-slate-400',
    badge: 'border-slate-300 bg-white/70 text-slate-600 dark:border-slate-600/60 dark:bg-slate-800/80 dark:text-slate-200',
    swatch: 'bg-slate-400',
  },
  indigo: {
    frame: 'border-indigo-300/70 bg-indigo-400/[0.05] dark:border-indigo-400/45 dark:bg-indigo-500/[0.08]',
    header: 'border-indigo-300/60 bg-indigo-500/[0.09] text-indigo-800 dark:border-indigo-400/40 dark:bg-indigo-500/[0.18] dark:text-indigo-200',
    dot: 'bg-indigo-400',
    badge: 'border-indigo-200 bg-white/75 text-indigo-700 dark:border-indigo-500/50 dark:bg-indigo-950/75 dark:text-indigo-200',
    swatch: 'bg-indigo-400',
  },
  emerald: {
    frame: 'border-emerald-300/70 bg-emerald-400/[0.05] dark:border-emerald-400/45 dark:bg-emerald-500/[0.08]',
    header: 'border-emerald-300/60 bg-emerald-500/[0.09] text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-500/[0.18] dark:text-emerald-200',
    dot: 'bg-emerald-400',
    badge: 'border-emerald-200 bg-white/75 text-emerald-700 dark:border-emerald-500/50 dark:bg-emerald-950/75 dark:text-emerald-200',
    swatch: 'bg-emerald-400',
  },
  amber: {
    frame: 'border-amber-300/70 bg-amber-400/[0.06] dark:border-[#FBBF24]/45 dark:bg-[#F59E0B]/[0.08]',
    header: 'border-amber-300/70 bg-amber-500/[0.1] text-amber-900 dark:border-[#FBBF24]/40 dark:bg-[#F59E0B]/[0.18] dark:text-[#FDE68A]',
    dot: 'bg-amber-400',
    badge: 'border-amber-200 bg-white/75 text-amber-800 dark:border-[#F59E0B]/50 dark:bg-[#451A03]/80 dark:text-[#FEF3C7]',
    swatch: 'bg-amber-400',
  },
  rose: {
    frame: 'border-rose-300/70 bg-rose-400/[0.05] dark:border-[#FB7185]/45 dark:bg-[#F43F5E]/[0.08]',
    header: 'border-rose-300/60 bg-rose-500/[0.08] text-rose-800 dark:border-[#FB7185]/40 dark:bg-[#F43F5E]/[0.18] dark:text-[#FECDD3]',
    dot: 'bg-rose-400',
    badge: 'border-rose-200 bg-white/75 text-rose-700 dark:border-[#F43F5E]/50 dark:bg-[#4C0519]/80 dark:text-[#FFE4E6]',
    swatch: 'bg-rose-400',
  },
};

// ---------------------------------------------------------------------------
// 纯几何工具
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(clamp(value, MIN_ZOOM, MAX_ZOOM) * 100) / 100;
}

function roundCamera(camera: Camera): Camera {
  return {
    x: Math.round(camera.x * 10) / 10,
    y: Math.round(camera.y * 10) / 10,
    zoom: clampZoom(camera.zoom),
  };
}

function readStoredCamera(view: WorkspaceView): Camera | null {
  const stored = view.config?.viewport;
  if (!stored) return null;
  if (!Number.isFinite(stored.x) || !Number.isFinite(stored.y) || !Number.isFinite(stored.zoom)) {
    return null;
  }
  return { x: stored.x, y: stored.y, zoom: clampZoom(stored.zoom) };
}

function chromePadding(hasCapsuleStrip: boolean): FitPadding {
  return {
    top: hasCapsuleStrip ? TOP_CHROME_HEIGHT : 16,
    right: FIT_PADDING_X,
    bottom: BOTTOM_CHROME_HEIGHT,
    left: FIT_PADDING_X,
  };
}

/**
 * 把一个世界坐标矩形「完整放进」画布：先算等比缩放，再把矩形居中。
 * 空内容（null）回落到原点 1:1，避免空白板打开时相机跑到奇怪的坐标。
 */
function fitCamera(rect: Rect | null, canvas: Size, padding: FitPadding, maxZoom: number): Camera {
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return { x: padding.left, y: padding.top, zoom: 1 };
  }
  if (canvas.width <= 0 || canvas.height <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }
  const availableWidth = Math.max(1, canvas.width - padding.left - padding.right);
  const availableHeight = Math.max(1, canvas.height - padding.top - padding.bottom);
  const rawZoom = Math.min(availableWidth / rect.width, availableHeight / rect.height);
  const zoom = clampZoom(Math.min(maxZoom, rawZoom));
  return {
    x: Math.round(padding.left + (availableWidth - rect.width * zoom) / 2 - rect.x * zoom),
    y: Math.round(padding.top + (availableHeight - rect.height * zoom) / 2 - rect.y * zoom),
    zoom,
  };
}

function unionRect(current: Rect | null, next: Rect): Rect {
  if (!current) return { ...next };
  const minX = Math.min(current.x, next.x);
  const minY = Math.min(current.y, next.y);
  const maxX = Math.max(current.x + current.width, next.x + next.width);
  const maxY = Math.max(current.y + current.height, next.y + next.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function anchorDirection(anchor: BoardAnchor): Point {
  switch (anchor) {
    case 'top':
      return { x: 0, y: -1 };
    case 'bottom':
      return { x: 0, y: 1 };
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
    default:
      return { x: 1, y: 0 };
  }
}

/** 卡片边界锚点（世界坐标）：四边中点（支持每张卡独立宽度）。 */
function cardAnchorPoint(position: Point, width: number, height: number, anchor: BoardAnchor): Point {
  switch (anchor) {
    case 'top':
      return { x: position.x + width / 2, y: position.y };
    case 'bottom':
      return { x: position.x + width / 2, y: position.y + height };
    case 'left':
      return { x: position.x, y: position.y + height / 2 };
    case 'right':
    default:
      return { x: position.x + width, y: position.y + height / 2 };
  }
}

/** 根据世界坐标点选出目标卡片四边最近的锚点（用于磁吸连线）。 */
function nearestCardAnchor(position: Point, width: number, height: number, point: Point): BoardAnchor {
  let best: BoardAnchor = 'left';
  let bestDist = Number.POSITIVE_INFINITY;
  for (const anchor of BOARD_ANCHORS) {
    const pt = cardAnchorPoint(position, width, height, anchor);
    const dist = Math.hypot(pt.x - point.x, pt.y - point.y);
    if (dist < bestDist) {
      bestDist = dist;
      best = anchor;
    }
  }
  return best;
}

/** 未显式指定锚点时，按两张卡的相对方位自动挑选最顺眼的出口与入口。 */
function inferDefaultAnchors(
  fromPos: Point,
  fromWidth: number,
  fromHeight: number,
  toPos: Point,
  toWidth: number,
  toHeight: number,
): { from: BoardAnchor; to: BoardAnchor } {
  const dx = toPos.x + toWidth / 2 - (fromPos.x + fromWidth / 2);
  const dy = toPos.y + toHeight / 2 - (fromPos.y + fromHeight / 2);
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { from: 'right', to: 'left' } : { from: 'left', to: 'right' };
  }
  return dy >= 0 ? { from: 'bottom', to: 'top' } : { from: 'top', to: 'bottom' };
}

/** 锚点按钮的绝对定位（相对卡片左上角）：视觉 10px，热区 20px（触屏加到 28px），圆心正好落在边界中点。 */
function handleOffsetStyle(anchor: BoardAnchor, width: number, height: number, hitSize: number): CSSProperties {
  const half = hitSize / 2;
  switch (anchor) {
    case 'top':
      return { left: width / 2 - half, top: -half };
    case 'bottom':
      return { left: width / 2 - half, top: height - half };
    case 'left':
      return { left: -half, top: height / 2 - half };
    case 'right':
    default:
      return { left: width - half, top: height / 2 - half };
  }
}

const EDGE_COLOR_HEX: Record<SectionColor, string> = {
  slate: '#64748b',
  indigo: '#0284c7',
  emerald: '#059669',
  amber: '#d97706',
  rose: '#e11d48',
};

const CARD_COLOR_ACCENT: Record<SectionColor, string> = {
  slate: 'border-t-[3px] border-t-slate-400 bg-slate-50/35 dark:bg-slate-900/20',
  indigo: 'border-t-[3px] border-t-sky-500 bg-sky-50/35 dark:bg-sky-950/25',
  emerald: 'border-t-[3px] border-t-emerald-500 bg-emerald-50/35 dark:bg-emerald-950/25',
  amber: 'border-t-[3px] border-t-amber-500 bg-amber-50/40 dark:bg-amber-950/25',
  rose: 'border-t-[3px] border-t-rose-500 bg-rose-50/35 dark:bg-rose-950/25',
};

function buildStyledEdge(
  start: Point,
  startAnchor: BoardAnchor,
  end: Point,
  endAnchor: BoardAnchor,
  style: BoardEdgeStyle | undefined,
): { path: string; mid: Point } {
  if (style === 'straight') {
    return {
      path: `M ${start.x} ${start.y} L ${end.x} ${end.y}`,
      mid: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
    };
  }
  if (style === 'elbow') {
    const horizontal = startAnchor === 'left' || startAnchor === 'right';
    if (horizontal) {
      const mx = (start.x + end.x) / 2;
      return {
        path: `M ${start.x} ${start.y} L ${mx} ${start.y} L ${mx} ${end.y} L ${end.x} ${end.y}`,
        mid: { x: mx, y: (start.y + end.y) / 2 },
      };
    }
    const my = (start.y + end.y) / 2;
    return {
      path: `M ${start.x} ${start.y} L ${start.x} ${my} L ${end.x} ${my} L ${end.x} ${end.y}`,
      mid: { x: (start.x + end.x) / 2, y: my },
    };
  }
  const { path, control1, control2 } = buildBezier(start, startAnchor, end, endAnchor);
  return { path, mid: cubicPointAt(start, control1, control2, end, 0.5) };
}

/**
 * 三次贝塞尔：控制点沿锚点法线方向外推，让线「垂直离开卡片」而不是斜着穿过去。
 * 距离随两端距离增长（36–180），近的两张卡不会甩出大回环，远的也不会贴成直线。
 */
function buildBezier(
  start: Point,
  startAnchor: BoardAnchor,
  end: Point,
  endAnchor: BoardAnchor,
): { path: string; control1: Point; control2: Point } {
  const startDirection = anchorDirection(startAnchor);
  const endDirection = anchorDirection(endAnchor);
  const distance = computeBezierHandleDistance(start, end, startDirection, endDirection);
  const control1 = {
    x: start.x + startDirection.x * distance,
    y: start.y + startDirection.y * distance,
  };
  const control2 = {
    x: end.x + endDirection.x * distance,
    y: end.y + endDirection.y * distance,
  };
  return {
    path: `M ${start.x} ${start.y} C ${control1.x} ${control1.y}, ${control2.x} ${control2.y}, ${end.x} ${end.y}`,
    control1,
    control2,
  };
}

function cubicPointAt(start: Point, control1: Point, control2: Point, end: Point, t: number): Point {
  const inverse = 1 - t;
  const a = inverse * inverse * inverse;
  const b = 3 * inverse * inverse * t;
  const c = 3 * inverse * t * t;
  const d = t * t * t;
  return {
    x: a * start.x + b * control1.x + c * control2.x + d * end.x,
    y: a * start.y + b * control1.y + c * control2.y + d * end.y,
  };
}

/** 落点命中分区：优先命中嵌套更深的内层分区（同层按后渲染优先），可排除自身及后代。 */
function hitSectionAt(
  groups: BoardSectionGroup[],
  point: Point,
  excludeIds?: ReadonlySet<string>,
): BoardSectionGroup | null {
  let best: BoardSectionGroup | null = null;
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (excludeIds?.has(group.section.id)) continue;
    const bounds = group.bounds;
    if (
      point.x >= bounds.x &&
      point.x <= bounds.x + bounds.width &&
      point.y >= bounds.y &&
      point.y <= bounds.y + bounds.height
    ) {
      if (!best || group.depth > best.depth) {
        best = group;
      }
    }
  }
  return best;
}

/** 计算指定分区的后代分区 id 集合（含自身）与子树深度（用于嵌套拖拽校验）。 */
function sectionTreeMeta(
  groups: readonly BoardSectionGroup[],
  rootId: string,
): { affectedIds: Set<string>; subtreeHeight: number } {
  const childrenOf = new Map<string, string[]>();
  for (const group of groups) {
    if (!group.parentSectionId) continue;
    const bucket = childrenOf.get(group.parentSectionId);
    if (bucket) bucket.push(group.section.id);
    else childrenOf.set(group.parentSectionId, [group.section.id]);
  }
  const affectedIds = new Set<string>([rootId]);
  const walk = (id: string): number => {
    let maxChild = 0;
    for (const childId of childrenOf.get(id) ?? []) {
      if (affectedIds.has(childId)) continue;
      affectedIds.add(childId);
      maxChild = Math.max(maxChild, 1 + walk(childId));
    }
    return maxChild;
  };
  return { affectedIds, subtreeHeight: walk(rootId) };
}

/** 白板卡片三态循环：compact（摘要）→ full（展开全文）→ folded（仅标题）→ compact。 */
function nextBoardDisplayMode(mode: DisplayMode): DisplayMode {
  if (mode === 'compact') return 'full';
  if (mode === 'full') return 'folded';
  return 'compact';
}

/** 两个矩形是否相交（框选选中判定：相交即选中，不要求完整包含）。 */
function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/** 两个点 → 规范化正矩形（框选 / 拖动方向任意都能得到正宽高）。 */
function rectFromPoints(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/**
 * 在移动矩形与候选矩形之间找最近的「左 / 中 / 右」「上 / 中 / 下」对齐：
 * 返回把移动矩形吸附过去所需的世界坐标偏移 + 命中的参考线坐标。
 * 复杂度是「候选数 × 9」，白板几十个元素的量级足够便宜。
 */
function findAlignmentSnap(moving: Rect, targets: readonly Rect[], tolerance: number): AlignmentSnap {
  const movingX = [moving.x, moving.x + moving.width / 2, moving.x + moving.width];
  const movingY = [moving.y, moving.y + moving.height / 2, moving.y + moving.height];
  let bestDx = 0;
  let bestGuideX: number | null = null;
  let bestDistanceX = tolerance + Number.EPSILON;
  let bestDy = 0;
  let bestGuideY: number | null = null;
  let bestDistanceY = tolerance + Number.EPSILON;
  for (const target of targets) {
    const targetX = [target.x, target.x + target.width / 2, target.x + target.width];
    const targetY = [target.y, target.y + target.height / 2, target.y + target.height];
    for (const from of movingX) {
      for (const to of targetX) {
        const diff = to - from;
        const distance = Math.abs(diff);
        if (distance <= tolerance && distance < bestDistanceX) {
          bestDistanceX = distance;
          bestDx = diff;
          bestGuideX = to;
        }
      }
    }
    for (const from of movingY) {
      for (const to of targetY) {
        const diff = to - from;
        const distance = Math.abs(diff);
        if (distance <= tolerance && distance < bestDistanceY) {
          bestDistanceY = distance;
          bestDy = diff;
          bestGuideY = to;
        }
      }
    }
  }
  if (bestGuideX === null && bestGuideY === null) return { dx: 0, dy: 0, guides: null };
  return {
    dx: bestGuideX === null ? 0 : bestDx,
    dy: bestGuideY === null ? 0 : bestDy,
    guides: { x: bestGuideX, y: bestGuideY },
  };
}

// ---------------------------------------------------------------------------
// 样式常量（只走项目 token / 低饱和默认色）
// ---------------------------------------------------------------------------

/** 顶部瞬移胶囊条的公共外观：颜色 / 边框色由各按钮自己的状态决定，避免 class 覆盖顺序打架。 */
const CAPSULE_BUTTON =
  'press inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-caption font-medium shadow-card backdrop-blur transition-colors';

/** 普通胶囊态（全局概览 / 未聚焦分区）：纸白底 + 墨字 */
const CAPSULE_BUTTON_IDLE =
  'border-line-strong bg-surface/95 text-ink-700 hover:bg-paper-deep hover:text-ink-900';

const ZOOM_BUTTON =
  'press flex h-8 w-8 items-center justify-center rounded-lg font-mono text-caption leading-none text-ink-700 hover:bg-paper-deep disabled:pointer-events-none disabled:opacity-30';

const SECTION_MENU_ITEM =
  'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-caption font-medium text-ink-700 transition-colors hover:bg-paper-deep hover:text-ink-900';

const SECTION_MENU_ITEM_DANGER =
  'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-caption font-medium text-rose-600 transition-colors hover:bg-rose-50';

// ---------------------------------------------------------------------------
// BoardView
// ---------------------------------------------------------------------------

export interface BoardViewProps {
  activeView: WorkspaceView;
  viewActionsSlot?: ReactNode;
}

export function BoardView({ activeView, viewActionsSlot }: BoardViewProps) {
  const { state, actions, view } = useApp();
  const { t } = useI18n();

  // -------------------------------------------------------------------------
  // 领域数据（Section 分组 / 全部卡片 / 游离卡片都来自领域层，组件不自己推）
  // -------------------------------------------------------------------------
  const rawSections = useMemo(() => selectBoardSections(state.db, activeView.id), [state.db, activeView.id]);
  const boardItems = useMemo(() => selectBoardItems(state.db, activeView.id), [state.db, activeView.id]);
  const ungroupedItems = useMemo(
    () => selectUngroupedBoardItems(state.db, activeView.id),
    [state.db, activeView.id],
  );
  const edges = useMemo(() => viewEdges(activeView), [activeView]);
  const boardLocked = isBoardLocked(activeView);
  const boardLockedRef = useRef(boardLocked);
  boardLockedRef.current = boardLocked;

  // 原生事件监听（wheel / 卡片仓拖放 / keydown）里要读最新值，用 ref 镜像避免反复重绑
  const boardItemsRef = useRef(boardItems);
  boardItemsRef.current = boardItems;

  // -------------------------------------------------------------------------
  // 相机 / 画布尺寸
  // -------------------------------------------------------------------------
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [canvasSize, setCanvasSize] = useState<Size>({ width: 0, height: 0 });
  const canvasSizeRef = useRef(canvasSize);
  canvasSizeRef.current = canvasSize;

  const [camera, setCamera] = useState<Camera>(() => readStoredCamera(activeView) ?? { x: 0, y: 0, zoom: 1 });
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  /** 当前被瞬移胶囊 / 概览按钮聚焦的分区（只影响胶囊高亮，不写库） */
  const [focusedSectionId, setFocusedSectionId] = useState<string | null>(null);
  /** 每个视图只自动恢复 / fit 一次 */
  const restoredViewRef = useRef<string | null>(null);
  const animationFrameRef = useRef<number | null>(null);

  // -------------------------------------------------------------------------
  // 卡片实测高度：连线端点 / 锚点落在卡片垂直中心，不能靠固定值猜
  // -------------------------------------------------------------------------
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});
  const cardHeightsRef = useRef(cardHeights);
  cardHeightsRef.current = cardHeights;
  const cardElementsRef = useRef(new Map<string, HTMLDivElement>());
  const cardRefCallbacksRef = useRef(new Map<string, (element: HTMLDivElement | null) => void>());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const cardResizeRef = useRef<CardResizeSession | null>(null);
  /** 单卡拖拽调宽的本地预览：拖动中只改这里，pointerup 才提交一次 */
  const [cardResize, setCardResize] = useState<CardResizePreview | null>(null);

  /**
   * Section 视觉 / 命中包围盒（自底向上支持多层嵌套）：selector 用固定卡高估算，
   * 这里用 ResizeObserver 测到的真实高度与实时宽度重算，并让父分区自动包住内层子分区。
   */
  const sections = useMemo<BoardSectionGroup[]>(() => {
    const measuredById = new Map<string, BoardSectionGroup>();
    const childrenById = new Map<string, string[]>();
    for (const group of rawSections) {
      if (!group.parentSectionId) continue;
      const list = childrenById.get(group.parentSectionId);
      if (list) list.push(group.section.id);
      else childrenById.set(group.parentSectionId, [group.section.id]);
    }
    for (let index = rawSections.length - 1; index >= 0; index -= 1) {
      const group = rawSections[index];
      if (group.section.collapsed) {
        measuredById.set(group.section.id, group);
        continue;
      }
      let minX = group.bounds.x;
      let minY = group.bounds.y;
      let maxX = group.bounds.x + group.bounds.width;
      let maxY = group.bounds.y + group.bounds.height;
      for (const { item } of group.items) {
        if (typeof item.posX !== 'number' || typeof item.posY !== 'number') continue;
        const height = cardHeights[item.id] ?? DEFAULT_CARD_HEIGHT;
        const width = cardResize?.itemId === item.id ? cardResize.width : boardCardWidthOf(item);
        minX = Math.min(minX, item.posX - 8);
        minY = Math.min(minY, item.posY - 8);
        maxX = Math.max(maxX, item.posX + width + 8);
        maxY = Math.max(maxY, item.posY + height + 8);
      }
      for (const childId of childrenById.get(group.section.id) ?? []) {
        const child = measuredById.get(childId);
        if (!child) continue;
        minX = Math.min(minX, child.bounds.x - SECTION_PADDING);
        minY = Math.min(minY, child.bounds.y - SECTION_HEADER_HEIGHT - SECTION_PADDING);
        maxX = Math.max(maxX, child.bounds.x + child.bounds.width + SECTION_PADDING);
        maxY = Math.max(maxY, child.bounds.y + child.bounds.height + SECTION_PADDING);
      }
      if (
        minX === group.bounds.x &&
        minY === group.bounds.y &&
        maxX === group.bounds.x + group.bounds.width &&
        maxY === group.bounds.y + group.bounds.height
      ) {
        measuredById.set(group.section.id, group);
      } else {
        measuredById.set(group.section.id, {
          ...group,
          bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        });
      }
    }
    return rawSections.map((group) => measuredById.get(group.section.id) ?? group);
  }, [rawSections, cardHeights, cardResize]);

  /** 折叠分区隐藏集合：隐藏被折叠父分区内的所有后代分区与卡片。 */
  const { hiddenSectionIds, collapsedContainerSectionIds } = useMemo(() => {
    const hiddenSec = new Set<string>();
    const collapsedContainers = new Set<string>();
    const byId = new Map(sections.map((g) => [g.section.id, g]));
    for (const g of sections) {
      if (g.section.collapsed) collapsedContainers.add(g.section.id);
      let parentId = g.parentSectionId;
      while (parentId) {
        const parent = byId.get(parentId);
        if (!parent) break;
        if (parent.section.collapsed) {
          hiddenSec.add(g.section.id);
          collapsedContainers.add(g.section.id);
          break;
        }
        parentId = parent.parentSectionId;
      }
    }
    return { hiddenSectionIds: hiddenSec, collapsedContainerSectionIds: collapsedContainers };
  }, [sections]);

  const hiddenBoardCardItemIds = useMemo(() => {
    const set = new Set<string>();
    if (collapsedContainerSectionIds.size === 0) return set;
    for (const entry of boardItems) {
      if (entry.item.parentItemId && collapsedContainerSectionIds.has(entry.item.parentItemId)) {
        set.add(entry.item.id);
      }
    }
    return set;
  }, [boardItems, collapsedContainerSectionIds]);

  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;

  // -------------------------------------------------------------------------
  // 交互态
  // -------------------------------------------------------------------------
  const [cardDrag, setCardDrag] = useState<CardDragState | null>(null);
  const cardDragRef = useRef<CardDragSession | null>(null);
  const [dropTargetSectionId, setDropTargetSectionId] = useState<string | null>(null);

  const [sectionDrag, setSectionDrag] = useState<SectionDragState | null>(null);
  const sectionDragRef = useRef<SectionDragSession | null>(null);

  const [connectPreview, setConnectPreview] = useState<ConnectPreviewState | null>(null);
  const connectSessionRef = useRef<ConnectSession | null>(null);
  const connectCleanupRef = useRef<(() => void) | null>(null);

  const panRef = useRef<PanSession | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  /** 双指手势开始时的相机快照 + 双指中点（画布内坐标）：捏合期间所有 camera 都从它推导 */
  const pinchCameraRef = useRef<{ x: number; y: number; zoom: number; centerX: number; centerY: number } | null>(
    null,
  );
  /** 到这个时间戳之前的 click 都视为手势副作用（拖拽 / 长按 / 连线 / 框选） */
  const clickSuppressUntilRef = useRef(0);

  // v8.1 拖拽对齐参考线 / 框选多选 / Section resize 的临时手势态
  /** 拖拽对齐参考线（世界坐标，渲染时换成屏幕坐标）；null = 没有吸附 */
  const [alignGuides, setAlignGuides] = useState<AlignGuides | null>(null);
  const marqueeRef = useRef<MarqueeSession | null>(null);
  /** 框选矩形（画布内屏幕坐标）；null = 没在框选 */
  const [marqueeRect, setMarqueeRect] = useState<Rect | null>(null);
  /** 框选模式：触屏 / 显式开启后空白拖动 = 框选而不是平移画布 */
  const [marqueeMode, setMarqueeMode] = useState(false);
  /** v3.3：白板自由墨迹模式（钢笔 / 荧光笔 / 橡皮；持久化到旁路 annotations 仓） */
  const [inkMode, setInkMode] = useState<BoardInkMode>('off');
  /** Heptabase Pro：交互小地图与嵌套视图传送门选择器 */
  const [minimapOpen, setMinimapOpen] = useState(true);
  const [portalPickerOpen, setPortalPickerOpen] = useState(false);
  /** 白板四级语义缩放开关（默认开启，非破坏性视图层，可一键切回纯几何缩放） */
  const [semanticZoomEnabled, setSemanticZoomEnabled] = useState<boolean>(loadBoardSemanticZoomEnabled);
  const semanticZoomEnabledRef = useRef(semanticZoomEnabled);
  semanticZoomEnabledRef.current = semanticZoomEnabled;
  const toggleSemanticZoom = () => {
    setSemanticZoomEnabled((prev) => {
      const next = !prev;
      try {
        getStorageServices().kv.setItem(BOARD_SEMANTIC_ZOOM_STORAGE_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  /** 白板一键整理模式与平滑过渡态 */
  const [organizeMode, setOrganizeMode] = useState<BoardOrganizeMode>(loadBoardOrganizeMode);
  const [organizeMenuOpen, setOrganizeMenuOpen] = useState(false);
  const [isOrganizingTransition, setIsOrganizingTransition] = useState(false);
  const [organizeFitSeq, setOrganizeFitSeq] = useState(0);
  const organizeTimerRef = useRef<number | null>(null);
  const runBoardOrganize = useCallback(
    (targetMode?: BoardOrganizeMode) => {
      if (boardLockedRef.current) return;
      const mode = targetMode ?? organizeMode;
      setOrganizeMode(mode);
      setOrganizeMenuOpen(false);
      setCanvasMenu(null);
      try {
        getStorageServices().kv.setItem(BOARD_ORGANIZE_MODE_STORAGE_KEY, mode);
      } catch {
        /* ignore */
      }
      const summary = actions.organizeBoard(activeView.id, mode, cardHeightsRef.current);
      if (summary.changed) {
        if (organizeTimerRef.current !== null) window.clearTimeout(organizeTimerRef.current);
        setIsOrganizingTransition(true);
        organizeTimerRef.current = window.setTimeout(() => {
          setIsOrganizingTransition(false);
          organizeTimerRef.current = null;
        }, 360);
        setOrganizeFitSeq((n) => n + 1);
      }
    },
    [actions, activeView.id, organizeMode],
  );
  useEffect(
    () => () => {
      if (organizeTimerRef.current !== null) window.clearTimeout(organizeTimerRef.current);
    },
    [],
  );
  const sectionResizeRef = useRef<SectionResizeSession | null>(null);
  /** Section resize 的本地预览：拖动中只改这里，pointerup 才提交一次 */
  const [sectionResize, setSectionResize] = useState<SectionResizePreview | null>(null);
  /** 鼠标悬停的分区（显示 resize 手柄；触屏没有 hover，靠选中/聚焦） */
  const [hoveredSectionId, setHoveredSectionId] = useState<string | null>(null);
  /** Heptabase 式交互态：当前选中的分区（弹浮动快捷栏）/ 悬停卡片（显示连线锚点）/ 悬停连线 / 空格临时抓手 */
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const spacePressedRef = useRef(false);
  spacePressedRef.current = spacePressed;
  /** 空格键是否已经用于拖拽平移：松开 Space 若没拖过且当前选中了卡片，则触发 Heptabase Quick Look */
  const spaceUsedForPanRef = useRef(false);
  /** 右键拖动平移结束后抑制紧随其后的 contextmenu 事件 */
  const suppressContextMenuUntilRef = useRef(0);
  /** 画布空白处右键上下文菜单 */
  const [canvasMenu, setCanvasMenu] = useState<CanvasContextMenuState | null>(null);
  /** 拖拽分区嵌套时的目标父分区高亮 */
  const [sectionNestTargetId, setSectionNestTargetId] = useState<string | null>(null);
  /** 触屏 / 笔等粗指针设备：没有 hover，resize 手柄常驻低透明度，保证可发现 */
  const [coarsePointer, setCoarsePointer] = useState(false);

  const [menuSectionId, setMenuSectionId] = useState<string | null>(null);
  const [renamingSectionId, setRenamingSectionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  /** Esc 取消重命名时置位：防止 input 卸载触发的 blur 又把草稿提交上去 */
  const renameCancelledRef = useRef(false);
  /** 新建分区后的动画 + inline 重命名（等 selector 看到新区间后再执行） */
  const [pendingFocusSectionId, setPendingFocusSectionId] = useState<string | null>(null);

  // -------------------------------------------------------------------------
  // 派生索引
  // -------------------------------------------------------------------------
  const itemById = useMemo(() => new Map(boardItems.map((entry) => [entry.item.id, entry])), [boardItems]);

  // 画布主从联动：当右侧伴随栏已打开时，切换选中卡片（单击 / 键盘 / 反链跳转）自动同步右侧关联笔记
  useEffect(() => {
    if (state.ui.route.kind !== 'view' || state.ui.route.viewId !== activeView.id) return;
    const dock = state.ui.desktopRightDock;
    if (dock !== 'editor' && dock !== 'info' && dock !== 'split') return;
    const activeId = state.ui.activeBoardItemId;
    if (!activeId) return;
    const entry = itemById.get(activeId);
    if (!entry) return;
    actions.syncDockCard(entry.card.id);
  }, [
    actions,
    activeView.id,
    itemById,
    state.ui.activeBoardItemId,
    state.ui.desktopRightDock,
    state.ui.route,
  ]);

  /**
   * 全部内容的世界坐标包围盒：
   * 分区用 selector 给的 bounds（已经把子卡包进去并扩了 SECTION_PADDING），
   * 游离卡再各自并进来（含实测高度，避免 fit 时切掉卡底）。
   */
  const contentRect = useMemo(() => {
    let rect: Rect | null = null;
    for (const group of sections) rect = unionRect(rect, group.bounds);
    for (const { item } of ungroupedItems) {
      const x = typeof item.posX === 'number' && Number.isFinite(item.posX) ? item.posX : DEFAULT_POSITION;
      const y = typeof item.posY === 'number' && Number.isFinite(item.posY) ? item.posY : DEFAULT_POSITION;
      const height = cardHeights[item.id] ?? DEFAULT_CARD_HEIGHT;
      const width = cardResize?.itemId === item.id ? cardResize.width : boardCardWidthOf(item);
      rect = unionRect(rect, { x, y, width, height });
    }
    return rect;
  }, [sections, ungroupedItems, cardHeights, cardResize]);
  const contentRectRef = useRef<Rect | null>(contentRect);
  contentRectRef.current = contentRect;
  const focusSelectionRef = useRef<() => void>(() => {});

  // -------------------------------------------------------------------------
  // 相机动作（动画 / 缩放）
  // -------------------------------------------------------------------------
  const cancelCameraAnimation = useCallback(() => {
    if (animationFrameRef.current !== null) {
      window.cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
  }, []);

  /** 320ms ease-out 把相机送到目标位置（Section 瞬移 / 全局概览 / 新建分区后聚焦）。 */
  const animateCameraTo = useCallback(
    (target: Camera) => {
      cancelCameraAnimation();
      const from = cameraRef.current;
      const reducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const almostSame =
        Math.abs(from.x - target.x) < 0.5 &&
        Math.abs(from.y - target.y) < 0.5 &&
        Math.abs(from.zoom - target.zoom) < 0.001;
      if (reducedMotion || almostSame) {
        setCamera(target);
        return;
      }
      const startedAt = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, (now - startedAt) / SECTION_FOCUS_MS);
        // ease-out cubic：开头快、结尾稳，和项目 --ease-out-soft 的手感一致
        const eased = 1 - Math.pow(1 - progress, 3);
        setCamera({
          x: from.x + (target.x - from.x) * eased,
          y: from.y + (target.y - from.y) * eased,
          zoom: from.zoom + (target.zoom - from.zoom) * eased,
        });
        if (progress < 1) {
          animationFrameRef.current = window.requestAnimationFrame(step);
        } else {
          animationFrameRef.current = null;
          setCamera(target);
        }
      };
      animationFrameRef.current = window.requestAnimationFrame(step);
    },
    [cancelCameraAnimation],
  );

  /** 以某个屏幕点为锚点缩放（按钮 = 画布中心，滚轮 = 指针位置）。 */
  const zoomAt = useCallback(
    (nextZoom: number, clientX: number, clientY: number) => {
      cancelCameraAnimation();
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const pointerX = clientX - rect.left;
      const pointerY = clientY - rect.top;
      const current = cameraRef.current;
      const zoom = clampZoom(nextZoom);
      if (Math.abs(zoom - current.zoom) < 0.001) return;
      const worldX = (pointerX - current.x) / current.zoom;
      const worldY = (pointerY - current.y) / current.zoom;
      setFocusedSectionId(null);
      setCamera({ x: pointerX - worldX * zoom, y: pointerY - worldY * zoom, zoom });
    },
    [cancelCameraAnimation],
  );

  // -------------------------------------------------------------------------
  // 事件副作用（ResizeObserver / 视口恢复 / 视口落盘 / 滚轮 / 卡片仓拖放 / 键盘）
  // -------------------------------------------------------------------------

  // 量画布可视区：初始 fit、适配全图、缩放锚点都依赖它
  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const measure = () =>
      setCanvasSize((previous) =>
        previous.width === element.clientWidth && previous.height === element.clientHeight
          ? previous
          : { width: element.clientWidth, height: element.clientHeight },
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 粗指针设备（触屏 / 手写笔）：没有 hover 也要能看到 Section resize 手柄
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(pointer: coarse)');
    const update = () => setCoarsePointer(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // 卡片高度测量：ResizeObserver 回调只更新变化的高度，避免每帧 setState；
  // 开启语义缩放且处于 L1/L2 低缩放态时冻结高度测量，保证分区包围盒与连线零抖动
  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      if (semanticZoomEnabledRef.current && resolveBoardZoomTier(cameraRef.current.zoom) <= 2) {
        return;
      }
      setCardHeights((previous) => {
        let changed = false;
        const next = { ...previous };
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          const itemId = element.dataset.viewItemId;
          if (!itemId) continue;
          const height = Math.round(entry.contentRect.height);
          if (height > 0 && next[itemId] !== height) {
            next[itemId] = height;
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    });
    resizeObserverRef.current = observer;
    // StrictMode 会 setup → cleanup → setup：cleanup 只断开 observer，不清空元素表，
    // 否则第二次 setup 时已经没有可 observe 的节点了。
    for (const element of cardElementsRef.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      if (resizeObserverRef.current === observer) resizeObserverRef.current = null;
    };
  }, []);

  /** 每个卡片外框一个稳定 ref 回调：React 每次渲染都会调 ref，身份不稳定会反复 observe。 */
  const cardRef = (itemId: string) => {
    let callback = cardRefCallbacksRef.current.get(itemId);
    if (!callback) {
      callback = (element) => {
        const previous = cardElementsRef.current.get(itemId);
        if (previous && previous !== element) {
          resizeObserverRef.current?.unobserve(previous);
          cardElementsRef.current.delete(itemId);
        }
        if (!element) return;
        cardElementsRef.current.set(itemId, element);
        resizeObserverRef.current?.observe(element);
      };
      cardRefCallbacksRef.current.set(itemId, callback);
    }
    return callback;
  };

  // 打开 / 切换视图：有记忆视口就恢复，没有就 fit 全部内容（只做一次，用户平移后不再抢相机）
  useLayoutEffect(() => {
    if (canvasSize.width === 0 || canvasSize.height === 0) return;
    if (restoredViewRef.current === activeView.id) return;
    restoredViewRef.current = activeView.id;
    cancelCameraAnimation();
    setFocusedSectionId(null);
    const stored = readStoredCamera(activeView);
    setCamera(
      stored ?? fitCamera(contentRect, canvasSize, chromePadding(sections.length > 0), OVERVIEW_MAX_ZOOM),
    );
  }, [activeView, canvasSize, contentRect, sections.length, cancelCameraAnimation]);

  // 相机变化后 debounce 落盘：拖拽过程中不写、停下 500ms 才写。
  useEffect(() => {
    if (canvasSize.width === 0 || canvasSize.height === 0) return;
    const timer = window.setTimeout(() => {
      actions.saveViewport(activeView.id, roundCamera(cameraRef.current));
    }, VIEWPORT_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [actions, activeView.id, canvasSize.width, camera.x, camera.y, camera.zoom]);

  // 滚轮：ctrl/cmd + 滚轮（触控板捏合）与普通滚轮都做缩放，锚点是指针位置。
  // React 的 onWheel 是 passive 的，必须用原生监听才能 preventDefault。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      const chrome = target?.closest('[data-board-chrome]');
      if (chrome) {
        // 顶部瞬移胶囊条：把纵向滚轮转成横向滚动，别让画布把滚动吃掉
        const scroller = target?.closest('[data-board-scroll-x]') as HTMLElement | null;
        if (scroller && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
          event.preventDefault();
          scroller.scrollLeft += event.deltaY;
        }
        return;
      }
      // 展开全文态的卡片或正在编辑的便签/文本框内部可滚动：非 ⌘/Ctrl 滚轮时优先滚内容，不抢画布缩放
      if (!(event.ctrlKey || event.metaKey)) {
        if (target?.closest('textarea, input, select')) {
          return;
        }
        const cardScroller = target?.closest('[data-board-card-scroll]') as HTMLElement | null;
        if (cardScroller && cardScroller.scrollHeight > cardScroller.clientHeight + 2) {
          return;
        }
      }
      if (event.deltaY === 0) return;
      event.preventDefault();
      const factor = computeWheelZoomFactor(
        event.deltaY,
        event.deltaMode,
        event.ctrlKey || event.metaKey,
      );
      zoomAt(cameraRef.current.zoom * factor, event.clientX, event.clientY);
    };
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, [zoomAt]);

  // 卡片仓拖上板：只有落点在画布本身（不是卡片仓面板 / 顶栏 / 底栏）才接管，
  // 这样「拖回卡片仓松手」仍然走 CardShelf 自己的默认落点。
  useEffect(() => {
    const handleDrop = (event: Event) => {
      const detail = (event as CustomEvent<CardShelfDropDetail>).detail;
      if (!detail || detail.handled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const under = document.elementFromPoint(detail.clientX, detail.clientY);
      if (!under || !canvas.contains(under)) return;
      const rect = canvas.getBoundingClientRect();
      const current = cameraRef.current;
      const world = {
        x: (detail.clientX - rect.left - current.x) / current.zoom,
        y: (detail.clientY - rect.top - current.y) / current.zoom,
      };
      const targetGroup = hitSectionAt(sectionsRef.current, world);
      detail.handled = true;
      actions.dropCardFromShelf(detail.cardId, {
        sectionId: targetGroup?.section.id ?? null,
        x: Math.max(0, Math.round(world.x)),
        y: Math.max(0, Math.round(world.y)),
      });
    };
    window.addEventListener(CARD_SHELF_DROP_EVENT, handleDrop as EventListener);
    return () => window.removeEventListener(CARD_SHELF_DROP_EVENT, handleDrop as EventListener);
  }, [actions]);

  // 切换视图时清掉所有临时手势态，避免把上个白板的拖拽 / 连线带过来
  useEffect(() => {
    cardDragRef.current = null;
    cardResizeRef.current = null;
    sectionDragRef.current = null;
    panRef.current = null;
    marqueeRef.current = null;
    sectionResizeRef.current = null;
    setCardDrag(null);
    setCardResize(null);
    setSectionDrag(null);
    setDropTargetSectionId(null);
    setSectionNestTargetId(null);
    setCanvasMenu(null);
    setOrganizeMenuOpen(false);
    setMenuSectionId(null);
    setRenamingSectionId(null);
    setPendingFocusSectionId(null);
    setFocusedSectionId(null);
    setMarqueeRect(null);
    setMarqueeMode(false);
    setInkMode('off');
    setSectionResize(null);
    setAlignGuides(null);
    setHoveredSectionId(null);
    setActiveSectionId(null);
    setHoveredItemId(null);
    setHoveredEdgeId(null);
    setSpacePressed(false);
    connectCleanupRef.current?.();
    // store 里的白板选中态 / 关系词浮层也属于"这个视图"，一并清掉，避免切回来时旧浮层自动重现
    actions.setActiveBoardItem(null);
    actions.closeEdgeLabelEdit();
    // actions 是 useCallback 稳定引用；只依赖视图 id，避免每次渲染重复清理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView.id]);

  // Heptabase 桌面键盘流：
  // - Esc：逐层取消（框选 / 墨迹 / 连线 / 关系词编辑 / 分区选中 / 卡片选中 / 多选）
  // - ⌘/Ctrl + G：把当前选中卡片一键成组为新分区
  // - Enter：打开当前选中的卡片
  // - Delete / Backspace：删除选中连线，或把选中卡片从白板移出（保留主库原卡）
  // - V / H：快速切换「框选模式」与「抓手平移」；按住 Space 临时抓手平移
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      const element = target as HTMLElement | null;
      return Boolean(element?.closest('input, textarea, select, [contenteditable="true"]'));
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      // 全屏编辑器或浮层激活时让路
      if (state.ui.editorCardId && state.ui.editorMode === 'full') return;
      if (state.ui.searchOpen || state.ui.captureSheetOpen || state.ui.settingsOpen) return;

      const meta = event.metaKey || event.ctrlKey;
      const lower = event.key.toLowerCase();

      // ⌘/Ctrl + G：选中卡片成组为新分区
      if (meta && !event.shiftKey && lower === 'g') {
        if (isTypingTarget(event.target) || boardLockedRef.current) return;
        const selectedSet = new Set(state.ui.selectedCardIds);
        const targetItemIds =
          selectedSet.size > 0
            ? boardItemsRef.current
                .filter((entry) => selectedSet.has(entry.card.id))
                .map((entry) => entry.item.id)
            : state.ui.activeBoardItemId
              ? [state.ui.activeBoardItemId]
              : [];
        if (targetItemIds.length === 0) return;
        event.preventDefault();
        const sectionId = actions.groupBoardItemsIntoSection(activeView.id, targetItemIds, {
          cardHeights: cardHeightsRef.current,
        });
        if (sectionId) {
          actions.setActiveBoardItem(null);
          setActiveSectionId(sectionId);
          setPendingFocusSectionId(sectionId);
        }
        return;
      }

      // ⌘/Ctrl + Shift + L：锁定 / 解锁当前选中的卡片或分区
      if (meta && event.shiftKey && lower === 'l') {
        if (isTypingTarget(event.target)) return;
        if (state.ui.activeBoardItemId) {
          const entry = boardItemsRef.current.find((item) => item.item.id === state.ui.activeBoardItemId);
          if (entry) {
            event.preventDefault();
            actions.setBoardCardLocked(entry.item.id, !entry.item.locked);
            return;
          }
        }
        if (activeSectionId) {
          const group = sectionsRef.current.find((g) => g.section.id === activeSectionId);
          if (group) {
            event.preventDefault();
            actions.setBoardSectionLocked(group.section.id, !group.section.locked);
            return;
          }
        }
        return;
      }

      // ⌘/Ctrl + Alt/Option + Enter：Heptabase 卡片折叠 / 展开三态切换
      if (meta && event.altKey && event.key === 'Enter') {
        if (isTypingTarget(event.target)) return;
        if (state.ui.activeBoardItemId) {
          const entry = boardItemsRef.current.find((item) => item.item.id === state.ui.activeBoardItemId);
          if (entry) {
            event.preventDefault();
            actions.updateBoardCardDisplayMode(
              entry.item.id,
              nextBoardDisplayMode(boardCardDisplayModeOf(entry.item)),
            );
          }
        }
        return;
      }

      if (isTypingTarget(event.target)) return;

      // Space 按住：临时抓手平移；轻点不拖 + 有选中卡片 → 松开触发 Heptabase Quick Look
      if (event.code === 'Space' && !event.repeat && !meta) {
        event.preventDefault();
        spaceUsedForPanRef.current = false;
        setSpacePressed(true);
        return;
      }

      // Shift + 1（全图适配）/ Shift + 2（聚焦当前选中卡片或分区）
      if (!meta && !event.altKey && event.shiftKey) {
        if (event.code === 'Digit1' || event.key === '!') {
          event.preventDefault();
          setFocusedSectionId(null);
          animateCameraTo(
            fitCamera(
              contentRectRef.current,
              canvasSizeRef.current,
              chromePadding(sectionsRef.current.length > 0),
              OVERVIEW_MAX_ZOOM,
            ),
          );
          return;
        }
        if (event.code === 'Digit2' || event.key === '@') {
          event.preventDefault();
          focusSelectionRef.current();
          return;
        }
      }

      // V / H / L：快捷切换框选、抓手平移与整板布局锁定
      if (!meta && !event.altKey && !event.shiftKey) {
        if (lower === 'v') {
          setInkMode('off');
          setMarqueeMode(true);
          return;
        }
        if (lower === 'h') {
          setInkMode('off');
          setMarqueeMode(false);
          return;
        }
        if (lower === 'l') {
          event.preventDefault();
          actions.setBoardLocked(activeView.id, !boardLockedRef.current);
          return;
        }
      }

      // Enter：双击的键盘等价动作——打开当前选中的卡片
      if (event.key === 'Enter' && !meta && state.ui.activeBoardItemId && !state.ui.edgeLabelEdit) {
        const entry = boardItemsRef.current.find((item) => item.item.id === state.ui.activeBoardItemId);
        if (entry) {
          event.preventDefault();
          actions.openEditor(entry.card.id, 'peek');
        }
        return;
      }

      // Delete / Backspace：删除选中连线或把选中卡片移出白板（锁定时拦截）
      if ((event.key === 'Delete' || event.key === 'Backspace') && !meta) {
        if (boardLockedRef.current) return;
        if (state.ui.edgeLabelEdit?.viewId === activeView.id) {
          event.preventDefault();
          actions.removeBoardEdge(activeView.id, state.ui.edgeLabelEdit.edgeId);
          return;
        }
        if (state.ui.selectedCardIds.length > 0) {
          const selectedSet = new Set(state.ui.selectedCardIds);
          const itemIds = boardItemsRef.current
            .filter((entry) => selectedSet.has(entry.card.id) && !entry.item.locked)
            .map((entry) => entry.item.id);
          if (itemIds.length > 0) {
            event.preventDefault();
            actions.unmountViewItems(itemIds);
            return;
          }
        }
        if (state.ui.activeBoardItemId) {
          const activeEntry = boardItemsRef.current.find((entry) => entry.item.id === state.ui.activeBoardItemId);
          if (activeEntry && !activeEntry.item.locked) {
            event.preventDefault();
            actions.unmountViewItems([state.ui.activeBoardItemId]);
          }
          return;
        }
      }

      if (event.key !== 'Escape') return;
      if (canvasMenu) {
        setCanvasMenu(null);
        return;
      }
      // 分区 ••• 菜单有自己的 Esc 监听（先关菜单），这里不重复处理
      if (menuSectionId) return;
      const marquee = marqueeRef.current;
      if (marquee) {
        marqueeRef.current = null;
        setMarqueeRect(null);
        const canvas = canvasRef.current;
        if (canvas?.hasPointerCapture(marquee.pointerId)) {
          canvas.releasePointerCapture(marquee.pointerId);
        }
        return;
      }
      if (inkMode !== 'off') {
        setInkMode('off');
        return;
      }
      if (connectCleanupRef.current) {
        connectCleanupRef.current();
        return;
      }
      if (state.ui.edgeLabelEdit) {
        actions.closeEdgeLabelEdit();
        return;
      }
      if (activeSectionId) {
        setActiveSectionId(null);
        return;
      }
      if (organizeMenuOpen) {
        setOrganizeMenuOpen(false);
        return;
      }
      if (state.ui.activeBoardItemId) {
        actions.setActiveBoardItem(null);
        return;
      }
      if (state.ui.selectedCardIds.length > 0) {
        actions.clearSelection();
        return;
      }
      if (marqueeMode) {
        setMarqueeMode(false);
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      const usedForPan = spaceUsedForPanRef.current;
      setSpacePressed(false);
      spaceUsedForPanRef.current = false;
      // Heptabase Quick Look：选中一张卡片时轻点空格（未用于拖动画布）→ 切换右侧伴随预览
      if (
        !usedForPan &&
        state.ui.activeBoardItemId &&
        !state.ui.edgeLabelEdit &&
        !isTypingTarget(event.target)
      ) {
        const entry = boardItemsRef.current.find((item) => item.item.id === state.ui.activeBoardItemId);
        if (entry) {
          if (state.ui.editorCardId === entry.card.id && state.ui.editorMode === 'peek') {
            actions.closeEditor();
          } else {
            actions.openEditor(entry.card.id, 'peek');
          }
        }
      }
    };
    const handleBlur = () => {
      setSpacePressed(false);
      spaceUsedForPanRef.current = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [
    actions,
    activeView.id,
    activeSectionId,
    animateCameraTo,
    canvasMenu,
    state.ui.activeBoardItemId,
    state.ui.edgeLabelEdit,
    state.ui.editorCardId,
    state.ui.editorMode,
    state.ui.searchOpen,
    state.ui.captureSheetOpen,
    state.ui.settingsOpen,
    state.ui.selectedCardIds,
    menuSectionId,
    organizeMenuOpen,
    marqueeMode,
    inkMode,
  ]);

  // 画布右键菜单：点外部关闭
  useEffect(() => {
    if (!canvasMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-canvas-menu]')) return;
      setCanvasMenu(null);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [canvasMenu]);

  // 分区 ••• 菜单：点外部 / Esc 关闭
  useEffect(() => {
    if (!menuSectionId) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-section-menu], [data-section-menu-trigger]')) return;
      setMenuSectionId(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuSectionId(null);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuSectionId]);

  // 关系词浮层：点画布 / 卡片 / 别处就收起；输入框与胶囊自身不触发
  useEffect(() => {
    if (!state.ui.edgeLabelEdit) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-board-edge-editor], [data-board-edge-id]')) return;
      actions.closeEdgeLabelEdit();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [actions, state.ui.edgeLabelEdit]);

  // 新建分区 → 等 selector 看到它 → 瞬移聚焦 + 进入 inline 重命名
  useEffect(() => {
    if (!pendingFocusSectionId) return;
    const group = sections.find((entry) => entry.section.id === pendingFocusSectionId);
    if (!group) return;
    if (canvasSizeRef.current.width === 0) return;
    setPendingFocusSectionId(null);
    setFocusedSectionId(group.section.id);
    renameCancelledRef.current = false;
    setRenamingSectionId(group.section.id);
    setRenameDraft(group.section.title);
    animateCameraTo(
      fitCamera(group.bounds, canvasSizeRef.current, chromePadding(true), SECTION_FOCUS_MAX_ZOOM),
    );
  }, [pendingFocusSectionId, sections, animateCameraTo]);

  // 一键整理后自动将视野平滑适配到整理后的整板范围，让卡片与分区移动轨迹清晰可见
  useEffect(() => {
    if (organizeFitSeq === 0) return;
    const raf = window.requestAnimationFrame(() => {
      setFocusedSectionId(null);
      animateCameraTo(
        fitCamera(
          contentRectRef.current,
          canvasSizeRef.current,
          chromePadding(sectionsRef.current.length > 0),
          OVERVIEW_MAX_ZOOM,
        ),
      );
    });
    return () => window.cancelAnimationFrame(raf);
  }, [organizeFitSeq, animateCameraTo]);

  // inline 重命名：focus 用 preventScroll，避免浏览器把 transform 容器滚歪；顺带清一次滚动偏移
  useEffect(() => {
    if (!renamingSectionId) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.scrollLeft = 0;
      canvas.scrollTop = 0;
    }
  }, [renamingSectionId]);

  // 卸载：停掉动画 / 长按计时 / 连线监听，并清掉未完成的手势会话
  useEffect(() => {
    return () => {
      if (animationFrameRef.current !== null) window.cancelAnimationFrame(animationFrameRef.current);
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
      connectCleanupRef.current?.();
      marqueeRef.current = null;
      sectionResizeRef.current = null;
    };
  }, []);

  // -------------------------------------------------------------------------
  // 坐标换算 / 位置 / 命中（渲染与手势共用）
  // -------------------------------------------------------------------------

  const worldToScreen = (x: number, y: number): Point => ({
    x: x * camera.zoom + camera.x,
    y: y * camera.zoom + camera.y,
  });

  const basePositionOf = (item: ViewCardItem): Point => ({
    x: typeof item.posX === 'number' && Number.isFinite(item.posX) ? item.posX : DEFAULT_POSITION,
    y: typeof item.posY === 'number' && Number.isFinite(item.posY) ? item.posY : DEFAULT_POSITION,
  });

  /** 渲染位置 = 已提交坐标 + 本地拖动预览（单卡 / 多选批量拖动 / 父分区拖动时所有后代子卡一起走）。 */
  const displayPosition = (item: ViewCardItem): Point => {
    const dragged = cardDrag?.positions[item.id];
    if (dragged) return dragged;
    const base = basePositionOf(item);
    if (sectionDrag && item.parentItemId && sectionDrag.affectedSectionIds.has(item.parentItemId)) {
      return {
        x: Math.max(0, base.x + sectionDrag.deltaX),
        y: Math.max(0, base.y + sectionDrag.deltaY),
      };
    }
    return base;
  };

  const widthOf = (item: ViewCardItem): number =>
    cardResize?.itemId === item.id ? cardResize.width : boardCardWidthOf(item);

  const heightOf = (itemId: string): number => cardHeights[itemId] ?? DEFAULT_CARD_HEIGHT;

  /** 卡片的世界坐标矩形（用当前渲染位置与实时宽度：拖动预览 / 调宽期间也能算对齐）。 */
  const cardRectOf = (entry: BoardCardEntry): Rect => {
    const position = displayPosition(entry.item);
    return { x: position.x, y: position.y, width: widthOf(entry.item), height: heightOf(entry.item.id) };
  };

  /** 分区内卡片的实际占用矩形（不含 Section 自身）：resize 时作为内容下限。 */
  const sectionContentRect = (group: BoardSectionGroup): Rect | null => {
    let rect: Rect | null = null;
    for (const entry of group.items) {
      const position = basePositionOf(entry.item);
      rect = unionRect(rect, {
        x: position.x,
        y: position.y,
        width: widthOf(entry.item),
        height: heightOf(entry.item.id),
      });
    }
    return rect;
  };

  /**
   * 卡片拖动的对齐吸附：与其它卡片 + 所有 Section 的左/中/右、上/中/下对齐。
   * 阈值按屏幕 6px 换算成世界坐标（ALIGN_SNAP_PX / zoom），任何缩放下手感一致。
   */
  const snapCardPosition = (
    itemId: string,
    x: number,
    y: number,
    excludeItemIds?: ReadonlySet<string>,
  ): { x: number; y: number; guides: AlignGuides | null } => {
    const movingEntry = itemById.get(itemId);
    const movingWidth = movingEntry ? widthOf(movingEntry.item) : CARD_WIDTH;
    const targets: Rect[] = [];
    for (const entry of boardItems) {
      if (entry.item.id === itemId || excludeItemIds?.has(entry.item.id)) continue;
      const position = basePositionOf(entry.item);
      targets.push({
        x: position.x,
        y: position.y,
        width: widthOf(entry.item),
        height: heightOf(entry.item.id),
      });
    }
    for (const group of sections) targets.push(group.bounds);
    const moving: Rect = { x, y, width: movingWidth, height: heightOf(itemId) };
    const snap = findAlignmentSnap(moving, targets, ALIGN_SNAP_PX / cameraRef.current.zoom);
    return { x: Math.round(x + snap.dx), y: Math.round(y + snap.dy), guides: snap.guides };
  };

  /**
   * Section 标题栏拖动的对齐吸附：移动的是视觉包围盒，所以吸附偏移直接加到 delta 上；
   * 被拖动分区及后代分区与其中的子卡跟着一起走，不作为对齐目标。
   */
  const snapSectionDelta = (
    sectionId: string,
    affectedSectionIds: ReadonlySet<string>,
    deltaX: number,
    deltaY: number,
  ): { deltaX: number; deltaY: number; guides: AlignGuides | null } => {
    const group = sections.find((entry) => entry.section.id === sectionId);
    if (!group) return { deltaX, deltaY, guides: null };
    const targets: Rect[] = [];
    for (const entry of boardItems) {
      if (entry.item.parentItemId && affectedSectionIds.has(entry.item.parentItemId)) continue;
      const position = basePositionOf(entry.item);
      targets.push({
        x: position.x,
        y: position.y,
        width: widthOf(entry.item),
        height: heightOf(entry.item.id),
      });
    }
    for (const other of sections) {
      if (affectedSectionIds.has(other.section.id)) continue;
      targets.push(other.bounds);
    }
    const moving: Rect = {
      x: group.bounds.x + deltaX,
      y: group.bounds.y + deltaY,
      width: group.bounds.width,
      height: group.bounds.height,
    };
    const snap = findAlignmentSnap(moving, targets, ALIGN_SNAP_PX / cameraRef.current.zoom);
    return { deltaX: deltaX + snap.dx, deltaY: deltaY + snap.dy, guides: snap.guides };
  };

  const clientToWorld = (clientX: number, clientY: number): Point => {
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const current = cameraRef.current;
    return {
      x: (clientX - (rect?.left ?? 0) - current.x) / current.zoom,
      y: (clientY - (rect?.top ?? 0) - current.y) / current.zoom,
    };
  };

  const isClickSuppressed = (): boolean => Date.now() < clickSuppressUntilRef.current;
  const suppressClicks = (duration = CLICK_SUPPRESS_MS) => {
    clickSuppressUntilRef.current = Date.now() + duration;
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  // -------------------------------------------------------------------------
  // 双指手势：捏合缩放 + 双指平移（手机主入口；桌面仍走滚轮 / 按钮）
  // -------------------------------------------------------------------------

  /**
   * 第二根手指落下 = 用户想缩放 / 双指平移：把所有进行中的单指会话就地取消。
   * 不提交未完成的拖动（手指还按着，提交半截位置会让卡片"跳一下"）；
   * 松手后的 click 也一并抑制，避免缩放结束时误开编辑器 / 误选中。
   */
  const { pinchingRef } = usePinchZoom({
    elementRef: canvasRef,
    // 顶部胶囊条 / 框选 / 放入卡片 / 缩放控件 / 分区菜单都是浮层：落在上面的手指不参与画布手势
    ignoreSelector: '[data-board-chrome]',
    onStart: ({ centerX, centerY }) => {
      cancelCameraAnimation();
      clearLongPressTimer();
      cardDragRef.current = null;
      setCardDrag(null);
      setDropTargetSectionId(null);
      sectionDragRef.current = null;
      setSectionDrag(null);
      panRef.current = null;
      marqueeRef.current = null;
      setMarqueeRect(null);
      sectionResizeRef.current = null;
      setSectionResize(null);
      setAlignGuides(null);
      setFocusedSectionId(null);
      connectCleanupRef.current?.();
      const current = cameraRef.current;
      pinchCameraRef.current = {
        x: current.x,
        y: current.y,
        zoom: current.zoom,
        centerX,
        centerY,
      };
    },
    onMove: ({ scale, centerX, centerY }) => {
      const base = pinchCameraRef.current;
      if (!base) return;
      const zoom = clampZoom(base.zoom * scale);
      // 以手势开始时双指中点下的世界坐标为锚点：手指中间的图钉不动，内容向四周长出去
      const worldX = (base.centerX - base.x) / base.zoom;
      const worldY = (base.centerY - base.y) / base.zoom;
      setCamera({ x: centerX - worldX * zoom, y: centerY - worldY * zoom, zoom });
    },
    onEnd: () => {
      pinchCameraRef.current = null;
      suppressClicks();
    },
  });

  // -------------------------------------------------------------------------
  // 相机按钮 / 胶囊条动作
  // -------------------------------------------------------------------------

  const zoomBy = (delta: number) => {
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const centerX = rect ? rect.left + rect.width / 2 : 0;
    const centerY = rect ? rect.top + rect.height / 2 : 0;
    zoomAt(cameraRef.current.zoom + delta, centerX, centerY);
  };

  const resetZoom100 = () => {
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const centerX = rect ? rect.left + rect.width / 2 : 0;
    const centerY = rect ? rect.top + rect.height / 2 : 0;
    zoomAt(1, centerX, centerY);
  };

  /** 平滑切换至指定的白板语义缩放档位（1=鸟瞰 / 2=纲要 / 3=摘要 / 4=全文），保持画布中心稳定。 */
  const snapToZoomTier = (tier: BoardZoomTier) => {
    if (!semanticZoomEnabled) {
      setSemanticZoomEnabled(true);
      try {
        getStorageServices().kv.setItem(BOARD_SEMANTIC_ZOOM_STORAGE_KEY, '1');
      } catch {
        /* ignore */
      }
    }
    const size = canvasSizeRef.current;
    const cur = cameraRef.current;
    const targetZoom = BOARD_TIER_SNAP_ZOOMS[tier];

    // 切到 L1 鸟瞰且有内容时，直接把整块白板温柔居中到鸟瞰视角
    if (tier === 1 && contentRect && size.width > 0 && size.height > 0) {
      setFocusedSectionId(null);
      animateCameraTo(
        fitCamera(contentRect, size, chromePadding(sections.length > 0), targetZoom),
      );
      return;
    }

    // 切到 L4 全文精读且有选中卡片时，顺便把选中卡片温柔带入中心
    if (tier === 4 && state.ui.activeBoardItemId && size.width > 0 && size.height > 0) {
      const activeCard = itemById.get(state.ui.activeBoardItemId);
      if (activeCard) {
        const pos = displayPosition(activeCard.item);
        const cx = pos.x + widthOf(activeCard.item) / 2;
        const cy = pos.y + heightOf(activeCard.item.id) / 2;
        animateCameraTo({
          x: Math.round(size.width / 2 - cx * targetZoom),
          y: Math.round(size.height / 2 - cy * targetZoom),
          zoom: targetZoom,
        });
        return;
      }
    }

    const cx = size.width / 2;
    const cy = size.height / 2;
    const worldCenterX = (cx - cur.x) / cur.zoom;
    const worldCenterY = (cy - cur.y) / cur.zoom;
    setFocusedSectionId(null);
    animateCameraTo({
      x: Math.round(cx - worldCenterX * targetZoom),
      y: Math.round(cy - worldCenterY * targetZoom),
      zoom: targetZoom,
    });
  };

  const focusSection = (group: BoardSectionGroup) => {
    setFocusedSectionId(group.section.id);
    animateCameraTo(
      fitCamera(group.bounds, canvasSizeRef.current, chromePadding(true), SECTION_FOCUS_MAX_ZOOM),
    );
  };

  /** 全局概览：fit 所有分区 + 游离卡包围盒。 */
  const showOverview = () => {
    setFocusedSectionId(null);
    animateCameraTo(
      fitCamera(
        contentRect,
        canvasSizeRef.current,
        chromePadding(sections.length > 0),
        OVERVIEW_MAX_ZOOM,
      ),
    );
  };

  /** Shift + 2：聚焦当前选中的卡片（单选/多选）或分区；若均未选中则适配全图。 */
  const focusSelection = () => {
    let targetRect: Rect | null = null;
    if (state.ui.selectedCardIds.length > 0) {
      const selectedSet = new Set(state.ui.selectedCardIds);
      for (const entry of boardItems) {
        if (!selectedSet.has(entry.card.id)) continue;
        targetRect = unionRect(targetRect, cardRectOf(entry));
      }
    } else if (state.ui.activeBoardItemId) {
      const entry = itemById.get(state.ui.activeBoardItemId);
      if (entry) targetRect = cardRectOf(entry);
    } else if (activeSectionId) {
      const group = sections.find((g) => g.section.id === activeSectionId);
      if (group) {
        focusSection(group);
        return;
      }
    }
    if (!targetRect) {
      showOverview();
      return;
    }
    setFocusedSectionId(null);
    const padded: Rect = {
      x: targetRect.x - 40,
      y: targetRect.y - 40,
      width: targetRect.width + 80,
      height: targetRect.height + 80,
    };
    animateCameraTo(
      fitCamera(padded, canvasSizeRef.current, chromePadding(sections.length > 0), SECTION_FOCUS_MAX_ZOOM),
    );
  };
  focusSelectionRef.current = focusSelection;

  /** 新建分区：坐标取指定点或当前视口中心，支持指定父分区直接创建嵌套子分区。 */
  const createSectionAt = (worldX: number, worldY: number, parentItemId: string | null = null) => {
    if (boardLocked) return;
    const sectionId = actions.addBoardSection(
      activeView.id,
      parentItemId ? '子分区' : '新分区',
      Math.max(0, Math.round(worldX)),
      Math.max(0, Math.round(worldY)),
      parentItemId,
    );
    setMenuSectionId(null);
    setCanvasMenu(null);
    if (sectionId) setPendingFocusSectionId(sectionId);
  };

  const createSection = () => {
    if (boardLocked) return;
    const current = cameraRef.current;
    const { width, height } = canvasSizeRef.current;
    const worldX = Math.round((width / 2 - current.x) / current.zoom);
    const worldY = Math.round((height / 2 - current.y) / current.zoom);
    createSectionAt(worldX, worldY, null);
  };

  // -------------------------------------------------------------------------
  // 卡片仓入口 / 当前激活分区
  // -------------------------------------------------------------------------

  /** activeSectionId：当前选中卡片所属分区，否则相机中心命中的分区。 */
  const resolveActiveSectionId = (): string | null => {
    if (state.ui.activeBoardItemId) {
      const active = itemById.get(state.ui.activeBoardItemId);
      const parentId = active?.item.parentItemId ?? null;
      if (parentId && sections.some((group) => group.section.id === parentId)) return parentId;
    }
    const current = cameraRef.current;
    const { width, height } = canvasSizeRef.current;
    if (width > 0 && height > 0) {
      const centerWorld = { x: (width / 2 - current.x) / current.zoom, y: (height / 2 - current.y) / current.zoom };
      return hitSectionAt(sections, centerWorld)?.section.id ?? null;
    }
    return null;
  };

  const openShelf = () => {
    actions.openCardShelf({ viewId: activeView.id, sectionId: resolveActiveSectionId() });
  };

  // -------------------------------------------------------------------------
  // Section：重命名 / 改色 / 删除 / 拖动
  // -------------------------------------------------------------------------

  const startSectionRename = (section: ViewSectionItem) => {
    renameCancelledRef.current = false;
    setMenuSectionId(null);
    setRenamingSectionId(section.id);
    setRenameDraft(section.title);
  };

  const commitSectionRename = () => {
    const sectionId = renamingSectionId;
    if (!sectionId) return;
    if (renameCancelledRef.current) {
      renameCancelledRef.current = false;
      setRenamingSectionId(null);
      return;
    }
    const trimmed = renameDraft.trim();
    if (trimmed) actions.renameBoardSection(sectionId, trimmed.slice(0, SECTION_TITLE_MAX_LENGTH));
    setRenamingSectionId(null);
  };

  const handleSectionHeaderPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    group: BoardSectionGroup,
  ) => {
    if (pinchingRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement;
    // 标题里的按钮 / input 自己处理交互，不进入分区拖拽
    if (target.closest('button, a, input, textarea, select, label, [data-no-drag]')) return;
    if (boardLocked || group.section.locked) return;
    if (state.ui.edgeLabelEdit) actions.closeEdgeLabelEdit();
    setCanvasMenu(null);
    clickSuppressUntilRef.current = 0;
    setAlignGuides(null);
    const section = group.section;
    const meta = sectionTreeMeta(sections, section.id);
    sectionDragRef.current = {
      sectionId: section.id,
      pointerId: event.pointerId,
      element: event.currentTarget,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: section.posX,
      originY: section.posY,
      originParentId: group.parentSectionId,
      affectedSectionIds: meta.affectedIds,
      subtreeHeight: meta.subtreeHeight,
      deltaX: 0,
      deltaY: 0,
      moved: false,
    };
    // 标题栏只有 32px 高：立即捕获指针，否则快速竖拖时第一个 pointermove 已落在画布上
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略非活动指针 */
    }
  };

  const handleSectionHeaderPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = sectionDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    if (!session.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      session.moved = true;
    }
    const zoom = cameraRef.current.zoom;
    // 分区不能拖出世界负坐标：delta 先按「自身 posX/posY 不小于 0」夹一次
    const rawDeltaX = Math.max(Math.round(-session.originX), Math.round(dx / zoom));
    const rawDeltaY = Math.max(Math.round(-session.originY), Math.round(dy / zoom));
    const snapped = snapSectionDelta(session.sectionId, session.affectedSectionIds, rawDeltaX, rawDeltaY);
    const deltaX = Math.max(Math.round(-session.originX), Math.round(snapped.deltaX));
    const deltaY = Math.max(Math.round(-session.originY), Math.round(snapped.deltaY));
    // 被负坐标钳制后吸附关系已不成立：参考线一起撤掉，避免画出「贴了但其实没贴」的线
    const guides =
      deltaX === Math.round(snapped.deltaX) && deltaY === Math.round(snapped.deltaY)
        ? snapped.guides
        : null;
    // 嵌套命中探测：用指针当前世界坐标找允许承接嵌套的最近父分区（不能超过 SECTION_MAX_DEPTH）
    const pointerWorld = clientToWorld(event.clientX, event.clientY);
    const candidateParent = hitSectionAt(sections, pointerWorld, session.affectedSectionIds);
    const canNest =
      candidateParent &&
      candidateParent.depth + 2 + session.subtreeHeight <= SECTION_MAX_DEPTH;
    const nextNestId = canNest ? candidateParent.section.id : null;
    setSectionNestTargetId((prev) => (prev === nextNestId ? prev : nextNestId));

    if (deltaX === session.deltaX && deltaY === session.deltaY) {
      setAlignGuides(guides);
      return;
    }
    session.deltaX = deltaX;
    session.deltaY = deltaY;
    setSectionDrag({
      sectionId: session.sectionId,
      affectedSectionIds: session.affectedSectionIds,
      deltaX,
      deltaY,
    });
    setAlignGuides(guides);
  };

  const finishSectionDrag = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const session = sectionDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    sectionDragRef.current = null;
    setAlignGuides(null);
    setSectionNestTargetId(null);
    if (session.element.hasPointerCapture(event.pointerId)) {
      session.element.releasePointerCapture(event.pointerId);
    }
    if (!session.moved) return;
    setSectionDrag(null);
    if (!commit) return;
    suppressClicks();
    const nextX = Math.max(0, session.originX + session.deltaX);
    const nextY = Math.max(0, session.originY + session.deltaY);
    const pointerWorld = clientToWorld(event.clientX, event.clientY);
    const candidateParent = hitSectionAt(sections, pointerWorld, session.affectedSectionIds);
    const validParentId =
      candidateParent && candidateParent.depth + 2 + session.subtreeHeight <= SECTION_MAX_DEPTH
        ? candidateParent.section.id
        : null;
    if (validParentId !== session.originParentId) {
      actions.setBoardSectionParent(session.sectionId, validParentId, nextX, nextY);
      return;
    }
    actions.moveBoardSection(session.sectionId, nextX, nextY);
  };

  const handleSectionHeaderDoubleClick = (
    event: ReactMouseEvent<HTMLDivElement>,
    group: BoardSectionGroup,
  ) => {
    const target = event.target as HTMLElement;
    if (target.closest('button, input, textarea, select, [data-no-drag]')) return;
    event.stopPropagation();
    startSectionRename(group.section);
  };

  // -------------------------------------------------------------------------
  // Section 右下角 resize 手柄（本地预览，pointerup 一次提交）
  // -------------------------------------------------------------------------

  const beginSectionResize = (event: ReactPointerEvent<HTMLButtonElement>, group: BoardSectionGroup) => {
    if (pinchingRef.current) return;
    if (boardLocked || group.section.locked) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // 手柄独立成手势：不冒泡给标题栏拖动 / 画布平移
    event.preventDefault();
    event.stopPropagation();
    clickSuppressUntilRef.current = 0;
    const section = group.section;
    const rect = sectionRect(section);
    const content = sectionContentRect(group);
    let contentBottomDefault: number | null = null;
    for (const entry of group.items) {
      const posY =
        typeof entry.item.posY === 'number' && Number.isFinite(entry.item.posY)
          ? entry.item.posY
          : rect.y;
      contentBottomDefault = Math.max(
        contentBottomDefault ?? Number.NEGATIVE_INFINITY,
        posY + DEFAULT_CARD_HEIGHT,
      );
    }
    const session: SectionResizeSession = {
      sectionId: section.id,
      pointerId: event.pointerId,
      element: event.currentTarget,
      startClientX: event.clientX,
      startClientY: event.clientY,
      rectX: rect.x,
      rectY: rect.y,
      boundsX: group.bounds.x,
      boundsY: group.bounds.y,
      frameWidth: group.bounds.width,
      frameHeight: group.bounds.height,
      contentRight: content ? content.x + content.width : null,
      contentBottom: content ? content.y + content.height : null,
      contentBottomDefault,
      width: rect.width,
      height: rect.height,
      moved: false,
    };
    sectionResizeRef.current = session;
    setHoveredSectionId(section.id);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略非活动指针 */
    }
  };

  const handleSectionResizeMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const session = sectionResizeRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    if (!session.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      session.moved = true;
    }
    const moveX = dx / cameraRef.current.zoom;
    const moveY = dy / cameraRef.current.zoom;
    // 视觉帧的右边缘跟手：声明右边缘 = 帧右边缘 - 右侧留白（selector 恒为 SECTION_PADDING）
    const requestedWidth = clamp(
      Math.round(session.boundsX + session.frameWidth + moveX - SECTION_PADDING - session.rectX),
      SECTION_RESIZE_MIN_WIDTH,
      SECTION_RESIZE_MAX_WIDTH,
    );
    const frameRight =
      Math.max(session.rectX + requestedWidth, session.contentRight ?? Number.NEGATIVE_INFINITY) +
      SECTION_PADDING;
    const frameWidth = frameRight - session.boundsX;
    // 提交值以「用户看到的帧」为准：内容撑大时声明尺寸跟着帧走（所见即所得）
    const width = clamp(
      Math.round(frameRight - SECTION_PADDING - session.rectX),
      SECTION_RESIZE_MIN_WIDTH,
      SECTION_RESIZE_MAX_WIDTH,
    );

    // 下边缘的规则多一层：selector 按默认卡高 148 + 16 留白撑帧，
    // 实测更高（>156）的卡由渲染层按「底边 + 8」再扩一次 —— 两种情况都精确还原，避免松手跳一下。
    const requestedHeight = clamp(
      Math.round(session.boundsY + session.frameHeight + moveY - SECTION_PADDING - session.rectY),
      SECTION_RESIZE_MIN_HEIGHT,
      SECTION_RESIZE_MAX_HEIGHT,
    );
    const selectorBottom =
      Math.max(
        session.rectY + requestedHeight,
        session.contentBottomDefault ?? Number.NEGATIVE_INFINITY,
      ) + SECTION_PADDING;
    const frameBottom = Math.max(
      selectorBottom,
      (session.contentBottom ?? Number.NEGATIVE_INFINITY) + 8,
    );
    const frameHeight = frameBottom - session.boundsY;
    const height = clamp(
      Math.round(frameBottom - SECTION_PADDING - session.rectY),
      SECTION_RESIZE_MIN_HEIGHT,
      SECTION_RESIZE_MAX_HEIGHT,
    );
    if (
      width === session.width &&
      height === session.height &&
      frameWidth === session.frameWidth &&
      frameHeight === session.frameHeight
    ) {
      return;
    }
    session.width = width;
    session.height = height;
    session.frameWidth = frameWidth;
    session.frameHeight = frameHeight;
    setSectionResize({ sectionId: session.sectionId, width, height, frameWidth, frameHeight });
  };

  const finishSectionResize = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const session = sectionResizeRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    sectionResizeRef.current = null;
    if (session.element.hasPointerCapture(event.pointerId)) {
      session.element.releasePointerCapture(event.pointerId);
    }
    setSectionResize(null);
    if (!session.moved || !commit) return;
    suppressClicks();
    actions.resizeBoardSection(session.sectionId, session.width, session.height);
  };

  // -------------------------------------------------------------------------
  // 单卡右边缘拖拽调宽（Heptabase 自由卡宽，200–520px；双击边缘恢复 248px）
  // -------------------------------------------------------------------------

  const beginCardResize = (event: ReactPointerEvent<HTMLButtonElement>, entry: BoardCardEntry) => {
    if (pinchingRef.current) return;
    if (boardLocked || entry.item.locked) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    clickSuppressUntilRef.current = 0;
    const originWidth = boardCardWidthOf(entry.item);
    cardResizeRef.current = {
      itemId: entry.item.id,
      pointerId: event.pointerId,
      element: event.currentTarget,
      startClientX: event.clientX,
      originWidth,
      width: originWidth,
      moved: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
  };

  const handleCardResizeMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const session = cardResizeRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startClientX;
    if (!session.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      session.moved = true;
    }
    const nextWidth = clamp(
      Math.round(session.originWidth + dx / cameraRef.current.zoom),
      BOARD_CARD_MIN_WIDTH,
      BOARD_CARD_MAX_WIDTH,
    );
    if (nextWidth === session.width) return;
    session.width = nextWidth;
    setCardResize({ itemId: session.itemId, width: nextWidth });
  };

  const finishCardResize = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const session = cardResizeRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    cardResizeRef.current = null;
    if (session.element.hasPointerCapture(event.pointerId)) {
      session.element.releasePointerCapture(event.pointerId);
    }
    setCardResize(null);
    if (!session.moved || !commit) return;
    suppressClicks();
    actions.resizeBoardCard(session.itemId, session.width);
  };

  // -------------------------------------------------------------------------
  // 卡片：拖动 / 长按多选 / 点击
  // -------------------------------------------------------------------------

  const handleCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>, entry: BoardCardEntry) => {
    if (pinchingRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // 按住空格临时抓手平移时，卡片让路给画布平移
    if (spacePressedRef.current) return;
    // 整板锁定或单卡锁定时禁止拖动（单击选中与双击打开仍正常生效）
    if (boardLocked || entry.item.locked) return;
    const target = event.target as HTMLElement;
    // 卡片内部按钮 / 输入 / 菜单自己处理交互；锚点有独立的 pointerdown
    if (target.closest('button, a, input, textarea, select, label, [data-no-drag]')) return;
    setCanvasMenu(null);
    // 新手势开始：清掉上一次手势残留的 click 抑制，避免这次正常轻点被吞
    clickSuppressUntilRef.current = 0;
    setAlignGuides(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pointerWorld = clientToWorld(event.clientX, event.clientY);
    const origin = basePositionOf(entry.item);
    const sectionIdSet = new Set(sections.map((group) => group.section.id));
    const originSectionId =
      entry.item.parentItemId && sectionIdSet.has(entry.item.parentItemId)
        ? entry.item.parentItemId
        : null;

    // Heptabase 多选同移：若拖动的卡在多选集中，把所有已选未锁定白板卡一起编入本次拖动
    const selectedSet = new Set(state.ui.selectedCardIds);
    const isMultiDrag = selectedSet.size > 1 && selectedSet.has(entry.card.id);
    const members: CardDragMember[] = isMultiDrag
      ? boardItems
          .filter((b) => selectedSet.has(b.card.id) && !b.item.locked)
          .map((b) => {
            const pos = basePositionOf(b.item);
            return {
              itemId: b.item.id,
              cardId: b.card.id,
              originX: pos.x,
              originY: pos.y,
              originSectionId:
                b.item.parentItemId && sectionIdSet.has(b.item.parentItemId)
                  ? b.item.parentItemId
                  : null,
            };
          })
      : [
          {
            itemId: entry.item.id,
            cardId: entry.card.id,
            originX: origin.x,
            originY: origin.y,
            originSectionId,
          },
        ];

    const session: CardDragSession = {
      itemId: entry.item.id,
      cardId: entry.card.id,
      pointerId: event.pointerId,
      element: event.currentTarget,
      startClientX: event.clientX,
      startClientY: event.clientY,
      offsetX: pointerWorld.x - origin.x,
      offsetY: pointerWorld.y - origin.y,
      originX: origin.x,
      originY: origin.y,
      lastX: origin.x,
      lastY: origin.y,
      lastPointerWorld: pointerWorld,
      originSectionId,
      members,
      moved: false,
      longPressFired: false,
    };
    cardDragRef.current = session;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 某些合成事件没有活动指针，忽略即可 */
    }
    clearLongPressTimer();

    // 触屏长按 350ms 进入多选；桌面可直接 Shift/Cmd 点选或框选
    if (event.pointerType !== 'mouse') {
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const active = cardDragRef.current;
        if (!active || active.itemId !== entry.item.id || active.moved) return;
        active.longPressFired = true;
        suppressClicks(CLICK_SUPPRESS_MS + 100);
        actions.startSelection(entry.card.id);
      }, LONG_PRESS_MS);
    }
  };

  const handleCardPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pinchingRef.current) return;
    const session = cardDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (session.longPressFired) return;
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    if (!session.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      session.moved = true;
      clearLongPressTimer();
      setActiveSectionId(null);
    }
    const pointerWorld = clientToWorld(event.clientX, event.clientY);
    session.lastPointerWorld = pointerWorld;
    const excludeIds =
      session.members.length > 1 ? new Set(session.members.map((m) => m.itemId)) : undefined;
    const snapped = snapCardPosition(
      session.itemId,
      pointerWorld.x - session.offsetX,
      pointerWorld.y - session.offsetY,
      excludeIds,
    );
    const nextX = Math.max(0, snapped.x);
    const nextY = Math.max(0, snapped.y);
    const guides = nextX === snapped.x && nextY === snapped.y ? snapped.guides : null;
    // 用卡片中心点做 Section 磁吸命中（比纯鼠标尖端更符合直觉）
    const primaryItem = itemById.get(session.itemId)?.item;
    const primaryWidth = primaryItem ? widthOf(primaryItem) : CARD_WIDTH;
    const primaryCenter: Point = {
      x: nextX + primaryWidth / 2,
      y: nextY + heightOf(session.itemId) / 2,
    };
    const hitGroup = hitSectionAt(sections, primaryCenter) ?? hitSectionAt(sections, pointerWorld);
    const hit = hitGroup?.section.id ?? null;

    if (nextX === session.lastX && nextY === session.lastY) {
      setDropTargetSectionId((previous) => (previous === hit ? previous : hit));
      setAlignGuides(guides);
      return;
    }
    session.lastX = nextX;
    session.lastY = nextY;
    const deltaX = nextX - session.originX;
    const deltaY = nextY - session.originY;
    const positions: Record<string, Point> = {};
    for (const member of session.members) {
      positions[member.itemId] = {
        x: Math.max(0, Math.round(member.originX + deltaX)),
        y: Math.max(0, Math.round(member.originY + deltaY)),
      };
    }
    setCardDrag({ primaryItemId: session.itemId, positions });
    setAlignGuides(guides);
    setDropTargetSectionId((previous) => (previous === hit ? previous : hit));
  };

  const finishCardDrag = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const session = cardDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    cardDragRef.current = null;
    clearLongPressTimer();
    setAlignGuides(null);
    if (session.element.hasPointerCapture(event.pointerId)) {
      session.element.releasePointerCapture(event.pointerId);
    }
    setDropTargetSectionId(null);
    if (!session.moved) {
      if (session.longPressFired) suppressClicks();
      return;
    }
    setCardDrag(null);
    if (!commit) return;
    suppressClicks();

    const primaryItem = itemById.get(session.itemId)?.item;
    const primaryWidth = primaryItem ? widthOf(primaryItem) : CARD_WIDTH;
    const primaryCenter: Point = {
      x: session.lastX + primaryWidth / 2,
      y: session.lastY + heightOf(session.itemId) / 2,
    };
    const targetGroup =
      hitSectionAt(sections, primaryCenter) ?? hitSectionAt(sections, session.lastPointerWorld);

    // 多选批量移动：一次原子提交
    if (session.members.length > 1) {
      const deltaX = session.lastX - session.originX;
      const deltaY = session.lastY - session.originY;
      const moves = session.members.map((member) => {
        const x = Math.max(0, Math.round(member.originX + deltaX));
        const y = Math.max(0, Math.round(member.originY + deltaY));
        const mItem = itemById.get(member.itemId)?.item;
        const mWidth = mItem ? widthOf(mItem) : CARD_WIDTH;
        const memberCenter: Point = { x: x + mWidth / 2, y: y + heightOf(member.itemId) / 2 };
        const memberHit = hitSectionAt(sections, memberCenter) ?? targetGroup;
        const sectionId = memberHit ? memberHit.section.id : member.originSectionId ? null : undefined;
        return { itemId: member.itemId, x, y, sectionId };
      });
      actions.moveBoardItemsBatch(activeView.id, moves);
      return;
    }

    // 单卡落点：优先「归入分区」，其次「移出分区」，最后普通移动
    if (targetGroup) {
      actions.moveBoardItemToSection(
        session.itemId,
        targetGroup.section.id,
        session.lastX,
        session.lastY,
      );
      return;
    }
    if (session.originSectionId) {
      actions.moveBoardItemToSection(session.itemId, null, session.lastX, session.lastY);
      return;
    }
    actions.moveBoardItem(session.itemId, session.lastX, session.lastY);
  };

  /** 双击卡片（或按 Enter）：打开卡片到右侧伴随编辑器（Heptabase 语义：单击只选中、双击才打开）。 */
  const handleCardOpen = (entry: BoardCardEntry) => {
    if (isClickSuppressed()) return;
    actions.setActiveBoardItem(entry.item.id);
    actions.openEditor(entry.card.id, 'peek');
  };

  /**
   * 卡片单击（Heptabase 语义）：
   * - Shift / ⌘ / Ctrl + 单击：多选切换（便于框选微调后按 ⌘G 一键成组）；
   * - 普通单击：仅选中这张卡片（高亮边框 + 露出四边锚点，**绝不弹出卡片编辑器**）。
   */
  const handleCardClick = (event: ReactMouseEvent<HTMLDivElement>, entry: BoardCardEntry) => {
    if (isClickSuppressed()) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, textarea, select, label, [data-no-drag]')) return;
    event.stopPropagation();
    setActiveSectionId(null);
    if (state.ui.edgeLabelEdit) actions.closeEdgeLabelEdit();

    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      if (state.ui.selectedCardIds.length === 0 && state.ui.activeBoardItemId) {
        const prevEntry = itemById.get(state.ui.activeBoardItemId);
        if (prevEntry && prevEntry.card.id !== entry.card.id) {
          actions.setSelectedCards([prevEntry.card.id, entry.card.id]);
          actions.setActiveBoardItem(null);
          return;
        }
      }
      actions.toggleSelectCard(entry.card.id);
      actions.setActiveBoardItem(null);
      return;
    }

    if (state.ui.selectedCardIds.length > 0) {
      actions.clearSelection();
    }
    actions.setActiveBoardItem(entry.item.id);
    if (
      state.ui.desktopRightDock === 'editor' ||
      state.ui.desktopRightDock === 'info' ||
      state.ui.desktopRightDock === 'split'
    ) {
      actions.syncDockCard(entry.card.id);
    }
  };

  /** 卡片双击：在右侧伴随栏打开卡片阅读与编辑（不冒泡到画布双击加卡）。 */
  const handleCardDoubleClick = (event: ReactMouseEvent<HTMLDivElement>, entry: BoardCardEntry) => {
    if (isClickSuppressed()) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, textarea, select, label, [data-no-drag]')) return;
    event.stopPropagation();
    setActiveSectionId(null);
    handleCardOpen(entry);
  };

  /** 拖拽 / 长按结束后浏览器会补发 click：吞掉，避免误开编辑器 / 误勾选。 */
  const handleCardClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!isClickSuppressed()) return;
    event.preventDefault();
    event.stopPropagation();
  };

  // -------------------------------------------------------------------------
  // Handle-to-Handle 磁吸连线（Heptabase 风格：自动贴合目标卡最近锚点）
  // -------------------------------------------------------------------------

  const findMagneticConnectTarget = (
    fromItemId: string,
    pointerWorld: Point,
  ): { itemId: string; anchor: BoardAnchor } | null => {
    const snapPadding = 22 / Math.max(0.5, cameraRef.current.zoom);
    let best: { itemId: string; anchor: BoardAnchor; dist: number } | null = null;
    for (const candidate of boardItemsRef.current) {
      if (candidate.item.id === fromItemId) continue;
      const pos = basePositionOf(candidate.item);
      const w = boardCardWidthOf(candidate.item);
      const h = cardHeightsRef.current[candidate.item.id] ?? DEFAULT_CARD_HEIGHT;
      if (
        pointerWorld.x < pos.x - snapPadding ||
        pointerWorld.x > pos.x + w + snapPadding ||
        pointerWorld.y < pos.y - snapPadding ||
        pointerWorld.y > pos.y + h + snapPadding
      ) {
        continue;
      }
      const anchor = nearestCardAnchor(pos, w, h, pointerWorld);
      const anchorPt = cardAnchorPoint(pos, w, h, anchor);
      const dist = Math.hypot(anchorPt.x - pointerWorld.x, anchorPt.y - pointerWorld.y);
      if (!best || dist < best.dist) {
        best = { itemId: candidate.item.id, anchor, dist };
      }
    }
    return best ? { itemId: best.itemId, anchor: best.anchor } : null;
  };

  const beginConnect = (
    event: ReactPointerEvent<HTMLButtonElement>,
    entry: BoardCardEntry,
    anchor: BoardAnchor,
  ) => {
    if (pinchingRef.current || boardLocked) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    clickSuppressUntilRef.current = 0;
    const canvas = canvasRef.current;
    if (!canvas) return;
    connectCleanupRef.current?.();
    const rect = canvas.getBoundingClientRect();
    const session: ConnectSession = {
      fromItemId: entry.item.id,
      fromAnchor: anchor,
      pointerId: event.pointerId,
      targetItemId: null,
      targetAnchor: null,
    };
    connectSessionRef.current = session;
    setConnectPreview({
      fromItemId: entry.item.id,
      fromAnchor: anchor,
      pointerX: event.clientX - rect.left,
      pointerY: event.clientY - rect.top,
      targetItemId: null,
      targetAnchor: null,
    });

    const handleMove = (nativeEvent: PointerEvent) => {
      if (nativeEvent.pointerId !== session.pointerId) return;
      const currentRect = canvas.getBoundingClientRect();
      const pointerX = nativeEvent.clientX - currentRect.left;
      const pointerY = nativeEvent.clientY - currentRect.top;
      const pointerWorld = clientToWorld(nativeEvent.clientX, nativeEvent.clientY);
      const hit = findMagneticConnectTarget(session.fromItemId, pointerWorld);
      session.targetItemId = hit?.itemId ?? null;
      session.targetAnchor = hit?.anchor ?? null;
      setConnectPreview((previous) =>
        previous
          ? {
              ...previous,
              pointerX,
              pointerY,
              targetItemId: session.targetItemId,
              targetAnchor: session.targetAnchor,
            }
          : previous,
      );
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
      if (connectCleanupRef.current === cleanup) connectCleanupRef.current = null;
      connectSessionRef.current = null;
      setConnectPreview(null);
    };

    const handleEnd = (nativeEvent: PointerEvent) => {
      if (nativeEvent.pointerId !== session.pointerId) return;
      const snappedTargetId = session.targetItemId;
      const snappedTargetAnchor = session.targetAnchor;
      cleanup();
      if (nativeEvent.type === 'pointercancel') return;
      suppressClicks();

      // 优先使用磁吸命中的目标卡与最近锚点，兜底再用 DOM 命中
      let targetItemId = snappedTargetId;
      let toAnchor: BoardAnchor | undefined = snappedTargetAnchor ?? undefined;
      if (!targetItemId) {
        const under = document.elementFromPoint(nativeEvent.clientX, nativeEvent.clientY);
        const targetCardId = under?.closest('[data-card-id]')?.getAttribute('data-card-id') ?? null;
        if (targetCardId) {
          const targetEntry = boardItemsRef.current.find((item) => item.card.id === targetCardId);
          if (targetEntry && targetEntry.item.id !== session.fromItemId) {
            targetItemId = targetEntry.item.id;
            const pos = basePositionOf(targetEntry.item);
            const w = boardCardWidthOf(targetEntry.item);
            const h = cardHeightsRef.current[targetEntry.item.id] ?? DEFAULT_CARD_HEIGHT;
            toAnchor = nearestCardAnchor(pos, w, h, clientToWorld(nativeEvent.clientX, nativeEvent.clientY));
          }
        }
      }
      if (!targetItemId || targetItemId === session.fromItemId) return;
      actions.addBoardEdge(activeView.id, session.fromItemId, targetItemId, {
        fromAnchor: session.fromAnchor,
        ...(toAnchor ? { toAnchor } : {}),
      });
    };

    connectCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
  };

  // -------------------------------------------------------------------------
  // 画布：平移 / 框选 / 轻点空白 / 双击加卡
  // -------------------------------------------------------------------------

  /**
   * 画布手势的「非空白」判定：卡片 / 工具条 / 锚点 / Section 标题栏 / 按钮输入都算交互目标。
   * Section 框体本身不在排除列表里：它接住指针事件只是为了让右下角 resize 手柄能 hover 出来，
   * 在分区空白处拖动仍然应该平移画布 / 拉框多选。
   */
  const isCanvasChromeTarget = (target: EventTarget | null): boolean => {
    const element = target as HTMLElement | null;
    if (!element || typeof element.closest !== 'function') return false;
    return Boolean(
      element.closest(
        '[data-board-item], [data-board-text-node], [data-board-chrome], [data-board-handle], [data-board-section-header], [data-board-edge-hit], button, a, input, textarea, select, label',
      ),
    );
  };

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 双指手势进行中 / 刚刚由第二根手指接管：单指不再开始平移或框选
    if (pinchingRef.current) return;
    // 支持左键、中键、以及 Heptabase 经典右键拖动平移画布
    const isMiddleMouse = event.pointerType === 'mouse' && event.button === 1;
    const isRightMouse = event.pointerType === 'mouse' && event.button === 2;
    if (event.pointerType === 'mouse' && event.button !== 0 && !isMiddleMouse && !isRightMouse) return;
    const target = event.target as HTMLElement;
    // 工具条 / 卡片 / 分区标题 / 锚点 / 连线 / 任何按钮输入都不算「空白」（但按住空格或中键允许直接平移）
    if (!isMiddleMouse && !spacePressedRef.current && isCanvasChromeTarget(target)) return;
    if (isMiddleMouse) event.preventDefault();
    cancelCameraAnimation();
    clickSuppressUntilRef.current = 0;
    setCanvasMenu(null);

    // 按住空格、鼠标中键或右键空白拖动：进入抓手平移
    if (spacePressedRef.current || isMiddleMouse || isRightMouse) {
      if (spacePressedRef.current) spaceUsedForPanRef.current = true;
      panRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        originX: cameraRef.current.x,
        originY: cameraRef.current.y,
        isRightButton: isRightMouse,
        active: false,
      };
      return;
    }

    // 桌面 Shift + 空白拖动 / 「框选」模式：拉框多选，不平移
    if (event.shiftKey || marqueeMode) {
      const canvas = canvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      marqueeRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX: event.clientX - (rect?.left ?? 0),
        startY: event.clientY - (rect?.top ?? 0),
        active: false,
      };
      setAlignGuides(null);
      setMarqueeRect(null);
      try {
        // 立即捕获：快速拉框时第一个 pointermove 可能已经落在画布外
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* 某些合成事件没有活动指针，忽略即可 */
      }
      return;
    }

    panRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: cameraRef.current.x,
      originY: cameraRef.current.y,
      active: false,
    };
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pinchingRef.current) return;
    const marquee = marqueeRef.current;
    if (marquee && marquee.pointerId === event.pointerId) {
      const canvas = canvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      const currentX = event.clientX - (rect?.left ?? 0);
      const currentY = event.clientY - (rect?.top ?? 0);
      if (!marquee.active) {
        if (Math.hypot(event.clientX - marquee.startClientX, event.clientY - marquee.startClientY) < DRAG_THRESHOLD) {
          return;
        }
        marquee.active = true;
        setFocusedSectionId(null);
      }
      setMarqueeRect(
        rectFromPoints({ x: marquee.startX, y: marquee.startY }, { x: currentX, y: currentY }),
      );
      return;
    }

    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    if (!session.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      session.active = true;
      setFocusedSectionId(null);
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setCamera({ x: session.originX + dx, y: session.originY + dy, zoom: cameraRef.current.zoom });
  };

  const finishCanvasPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    panRef.current = null;
    if (!session.active) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (session.isRightButton) {
      suppressContextMenuUntilRef.current = Date.now() + 300;
    }
    suppressClicks();
  };

  /**
   * 结束框选：与矩形相交的卡片一次 `setSelectedCards`（0 张则清空）。
   * 没超过 DRAG_THRESHOLD 的 Shift 轻点不算框选，交给 click 处理（等价点空白）。
   */
  const finishMarquee = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const session = marqueeRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    marqueeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setMarqueeRect(null);
    if (!session.active) return;
    suppressClicks();
    if (!commit) return;
    const worldRect = rectFromPoints(
      clientToWorld(session.startClientX, session.startClientY),
      clientToWorld(event.clientX, event.clientY),
    );
    const cardIds: string[] = [];
    for (const entry of boardItems) {
      if (!rectsIntersect(worldRect, cardRectOf(entry))) continue;
      cardIds.push(entry.card.id);
    }
    if (cardIds.length > 0) actions.setSelectedCards(cardIds);
    else actions.clearSelection();
  };

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (marqueeRef.current?.pointerId === event.pointerId) {
      finishMarquee(event, true);
      return;
    }
    finishCanvasPan(event);
  };

  const handleCanvasPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (marqueeRef.current?.pointerId === event.pointerId) {
      finishMarquee(event, false);
      return;
    }
    finishCanvasPan(event);
  };

  /** 点画布空白：取消选中卡片、取消选中分区、关闭连线编辑与右键菜单、清多选。 */
  const handleCanvasClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isClickSuppressed()) return;
    if (isCanvasChromeTarget(event.target)) return;
    setCanvasMenu(null);
    setOrganizeMenuOpen(false);
    setFocusedSectionId(null);
    setActiveSectionId(null);
    if (state.ui.edgeLabelEdit) actions.closeEdgeLabelEdit();
    if (state.ui.activeBoardItemId) actions.setActiveBoardItem(null);
    if (state.ui.selectedCardIds.length > 0) actions.clearSelection();
  };

  /**
   * 双击空白画布：
   * - ⌘/Ctrl + 双击：Heptabase 式就地新建一张新卡片并打开侧栏编辑；
   * - 普通双击：打开卡片仓（命中分区则默认落入该分区）。
   */
  const handleCanvasDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isClickSuppressed() || boardLocked) return;
    if (isCanvasChromeTarget(event.target)) return;
    const world = clientToWorld(event.clientX, event.clientY);
    const targetGroup = hitSectionAt(sectionsRef.current, world);
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      actions.createBoardCardAt(
        activeView.id,
        Math.max(0, Math.round(world.x - CARD_WIDTH / 2)),
        Math.max(0, Math.round(world.y - 40)),
        targetGroup?.section.id ?? null,
      );
      return;
    }
    actions.openCardShelf({ viewId: activeView.id, sectionId: targetGroup?.section.id ?? null });
  };

  /** 画布空白处右键：弹出 Heptabase 风格上下文菜单（右键拖动平移结束后自动抑制）。 */
  const handleCanvasContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isCanvasChromeTarget(event.target)) return;
    event.preventDefault();
    if (Date.now() < suppressContextMenuUntilRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const screenX = clamp(event.clientX - rect.left, 8, Math.max(8, canvasSize.width - 210));
    const screenY = clamp(event.clientY - rect.top, 8, Math.max(8, canvasSize.height - 230));
    const world = clientToWorld(event.clientX, event.clientY);
    const hitGroup = hitSectionAt(sectionsRef.current, world);
    setMenuSectionId(null);
    setCanvasMenu({
      screenX,
      screenY,
      worldX: Math.max(0, Math.round(world.x)),
      worldY: Math.max(0, Math.round(world.y)),
      sectionId: hitGroup?.section.id ?? null,
      sectionTitle: hitGroup?.section.title ?? null,
      canNestChildSection: Boolean(hitGroup && hitGroup.depth + 1 < SECTION_MAX_DEPTH),
    });
  };

  // 键盘：画布聚焦时 +/- 缩放、0 适配全图（键盘用户不必只能拖鼠标）
  const handleCanvasKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const centerX = rect ? rect.left + rect.width / 2 : 0;
    const centerY = rect ? rect.top + rect.height / 2 : 0;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomAt(cameraRef.current.zoom + ZOOM_STEP, centerX, centerY);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomAt(cameraRef.current.zoom - ZOOM_STEP, centerX, centerY);
    } else if (event.key === '0') {
      event.preventDefault();
      showOverview();
    } else if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === '1' || event.key === '2' || event.key === '3' || event.key === '4')
    ) {
      event.preventDefault();
      snapToZoomTier(Number(event.key) as BoardZoomTier);
    }
  };

  // -------------------------------------------------------------------------
  // 渲染派生：分区 / 分区拖拽偏移 / 连线几何 / 锚点
  // -------------------------------------------------------------------------

  const activeEntry = state.ui.activeBoardItemId ? itemById.get(state.ui.activeBoardItemId) : undefined;
  const activeCardParentSectionId =
    activeEntry?.item.parentItemId &&
    sections.some((group) => group.section.id === activeEntry.item.parentItemId)
      ? activeEntry.item.parentItemId
      : null;

  const menuSection = menuSectionId
    ? sections.find((group) => group.section.id === menuSectionId) ?? null
    : null;
  const menuPosition = menuSection
    ? (() => {
        const anchor = worldToScreen(
          menuSection.bounds.x + menuSection.bounds.width,
          menuSection.bounds.y + SECTION_HEADER_HEIGHT,
        );
        const left = clamp(
          anchor.x - SECTION_MENU_WIDTH + 4,
          8,
          Math.max(8, canvasSize.width - SECTION_MENU_WIDTH - 8),
        );
        const top = clamp(
          anchor.y + 4,
          8,
          Math.max(8, canvasSize.height - SECTION_MENU_ESTIMATED_HEIGHT - 8),
        );
        return { left, top };
      })()
    : null;

  const boardZoomTier = resolveBoardZoomTier(camera.zoom);

  // 为 L1 宏观分区海报预索引每个顶层分区的子分区标题、后代卡片标题，以及各分区所属顶层根分区与包围盒
  const { sectionIdsSet, rootSectionById, rootSectionGroupById, sectionMacroDigest } = useMemo(() => {
    const idSet = new Set<string>();
    const parentById = new Map<string, string | null>();
    const childrenByParent = new Map<string, BoardSectionGroup[]>();
    const rootGroupById = new Map<string, BoardSectionGroup>();
    for (const g of sections) {
      idSet.add(g.section.id);
      parentById.set(g.section.id, g.parentSectionId);
      if (g.depth === 0) rootGroupById.set(g.section.id, g);
      if (g.parentSectionId) {
        const list = childrenByParent.get(g.parentSectionId);
        if (list) list.push(g);
        else childrenByParent.set(g.parentSectionId, [g]);
      }
    }
    const rootById = new Map<string, string>();
    for (const g of sections) {
      let cur = g.section.id;
      let guard = 0;
      while (guard < SECTION_MAX_DEPTH + 2) {
        const p = parentById.get(cur);
        if (!p) break;
        cur = p;
        guard += 1;
      }
      rootById.set(g.section.id, cur);
    }
    const digest = new Map<string, { subTitles: string[]; cardTitles: string[] }>();
    for (const g of sections) {
      if (g.depth !== 0) continue;
      const subTitles: string[] = [];
      const cardTitles: string[] = [];
      const walk = (grp: BoardSectionGroup) => {
        for (const entry of grp.items) {
          if (cardTitles.length < 4) {
            const title =
              entry.card.cardType === 'note'
                ? (entry.card.payload.text.trim().split('\n')[0] || '富文本文档')
                : entry.card.payload.title || '交互卡';
            cardTitles.push(title.replace(/^#+\s*/, '').slice(0, 32));
          }
        }
        for (const child of childrenByParent.get(grp.section.id) ?? []) {
          if (subTitles.length < 4) subTitles.push(child.section.title);
          walk(child);
        }
      };
      walk(g);
      digest.set(g.section.id, { subTitles, cardTitles });
    }
    return {
      sectionIdsSet: idSet,
      rootSectionById: rootById,
      rootSectionGroupById: rootGroupById,
      sectionMacroDigest: digest,
    };
  }, [sections]);

  const edgeGeometry: EdgeGeometry[] = [];
  const l1MacroMode = semanticZoomEnabled && boardZoomTier === 1;
  const macroEdgeIndexByPair = new Map<string, number>();
  for (const edge of edges) {
    const fromEntry = itemById.get(edge.fromItemId);
    const toEntry = itemById.get(edge.toItemId);
    if (!fromEntry || !toEntry) continue; // 坏数据（卡片已移出视图）静默跳过，不把整块画布画崩

    // L1 分区鸟瞰：跨分区连线自动吸附到宏观分区海报外边框并去重，双向互连合并为单条双向箭头
    let fromPos = displayPosition(fromEntry.item);
    let toPos = displayPosition(toEntry.item);
    let fromW = widthOf(fromEntry.item);
    let toW = widthOf(toEntry.item);
    let fromH = heightOf(fromEntry.item.id);
    let toH = heightOf(toEntry.item.id);
    let useInferredAnchors = false;
    let macroPairKey: string | null = null;

    if (l1MacroMode) {
      const fromRootId = fromEntry.item.parentItemId
        ? rootSectionById.get(fromEntry.item.parentItemId)
        : undefined;
      const toRootId = toEntry.item.parentItemId
        ? rootSectionById.get(toEntry.item.parentItemId)
        : undefined;
      const fromRoot = fromRootId ? rootSectionGroupById.get(fromRootId) : undefined;
      const toRoot = toRootId ? rootSectionGroupById.get(toRootId) : undefined;
      if (fromRoot && toRoot && fromRoot.section.id === toRoot.section.id && !fromRoot.section.collapsed) {
        continue;
      }
      const fromKey = fromRoot && !fromRoot.section.collapsed ? `sec:${fromRoot.section.id}` : `card:${fromEntry.item.id}`;
      const toKey = toRoot && !toRoot.section.collapsed ? `sec:${toRoot.section.id}` : `card:${toEntry.item.id}`;
      const pairKey = `${fromKey}->${toKey}`;
      if (macroEdgeIndexByPair.has(pairKey)) continue;
      const reverseIdx = macroEdgeIndexByPair.get(`${toKey}->${fromKey}`);
      if (reverseIdx !== undefined) {
        edgeGeometry[reverseIdx] = { ...edgeGeometry[reverseIdx], arrowOverride: 'both' };
        macroEdgeIndexByPair.set(pairKey, reverseIdx);
        continue;
      }
      macroPairKey = pairKey;

      if (fromRoot && !fromRoot.section.collapsed) {
        const delta = sectionDrag?.affectedSectionIds.has(fromRoot.section.id) ? sectionDrag : null;
        fromPos = { x: fromRoot.bounds.x + (delta?.deltaX ?? 0), y: fromRoot.bounds.y + (delta?.deltaY ?? 0) };
        fromW = fromRoot.bounds.width;
        fromH = fromRoot.bounds.height;
        useInferredAnchors = true;
      }
      if (toRoot && !toRoot.section.collapsed) {
        const delta = sectionDrag?.affectedSectionIds.has(toRoot.section.id) ? sectionDrag : null;
        toPos = { x: toRoot.bounds.x + (delta?.deltaX ?? 0), y: toRoot.bounds.y + (delta?.deltaY ?? 0) };
        toW = toRoot.bounds.width;
        toH = toRoot.bounds.height;
        useInferredAnchors = true;
      }
    }

    const inferred = inferDefaultAnchors(fromPos, fromW, fromH, toPos, toW, toH);
    const fromAnchor = useInferredAnchors ? inferred.from : (edge.fromAnchor ?? inferred.from);
    const toAnchor = useInferredAnchors ? inferred.to : (edge.toAnchor ?? inferred.to);
    const startWorld = cardAnchorPoint(fromPos, fromW, fromH, fromAnchor);
    const endWorld = cardAnchorPoint(toPos, toW, toH, toAnchor);
    const start = worldToScreen(startWorld.x, startWorld.y);
    const rawEnd = worldToScreen(endWorld.x, endWorld.y);
    // 终点稍微往外退（至多 4px，超短间距按跨度 25% 限幅），让箭头轻吻边缘且永不反向交叉
    const endDir = anchorDirection(toAnchor);
    const pullback = computeEdgeEndPullback(start, rawEnd, 4);
    const end = { x: rawEnd.x + endDir.x * pullback, y: rawEnd.y + endDir.y * pullback };
    const { path, mid } = buildStyledEdge(start, fromAnchor, end, toAnchor, edge.style);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const span = Math.hypot(dx, dy);
    if (macroPairKey) {
      macroEdgeIndexByPair.set(macroPairKey, edgeGeometry.length);
    }
    edgeGeometry.push({
      edge,
      path,
      end,
      mid,
      dx,
      dy,
      span,
    });
  }

  const editingEdgeId =
    state.ui.edgeLabelEdit?.viewId === activeView.id ? state.ui.edgeLabelEdit.edgeId : null;
  const editingEdge = editingEdgeId ? edges.find((edge) => edge.id === editingEdgeId) ?? null : null;
  const editingGeometry = editingEdge
    ? edgeGeometry.find((item) => item.edge.id === editingEdge.id) ?? null
    : null;

  let connectPath: string | null = null;
  if (connectPreview) {
    const fromEntry = itemById.get(connectPreview.fromItemId);
    if (fromEntry) {
      const startWorld = cardAnchorPoint(
        displayPosition(fromEntry.item),
        widthOf(fromEntry.item),
        heightOf(fromEntry.item.id),
        connectPreview.fromAnchor,
      );
      const start = worldToScreen(startWorld.x, startWorld.y);
      const snappedTarget =
        connectPreview.targetItemId && connectPreview.targetAnchor
          ? itemById.get(connectPreview.targetItemId)
          : undefined;
      if (snappedTarget && connectPreview.targetAnchor) {
        const targetWorld = cardAnchorPoint(
          displayPosition(snappedTarget.item),
          widthOf(snappedTarget.item),
          heightOf(snappedTarget.item.id),
          connectPreview.targetAnchor,
        );
        const targetScreen = worldToScreen(targetWorld.x, targetWorld.y);
        connectPath = buildBezier(
          start,
          connectPreview.fromAnchor,
          targetScreen,
          connectPreview.targetAnchor,
        ).path;
      } else {
        const pointer = { x: connectPreview.pointerX, y: connectPreview.pointerY };
        const relativeX = pointer.x - start.x;
        const relativeY = pointer.y - start.y;
        const endAnchor: BoardAnchor =
          Math.abs(relativeX) >= Math.abs(relativeY)
            ? relativeX >= 0
              ? 'left'
              : 'right'
            : relativeY >= 0
              ? 'top'
              : 'bottom';
        connectPath = buildBezier(start, connectPreview.fromAnchor, pointer, endAnchor).path;
      }
    }
  }

  // 当前选中的分区（Heptabase 式顶部浮动工具条：屏幕坐标定位，不随缩放变小）
  const selectedSectionGroup =
    activeSectionId && !sectionDrag && !sectionResize && !cardDrag && !cardResize
      ? sections.find((group) => group.section.id === activeSectionId) ?? null
      : null;
  const selectedSectionToolbarPos = selectedSectionGroup
    ? (() => {
        const topCenter = worldToScreen(
          selectedSectionGroup.bounds.x + selectedSectionGroup.bounds.width / 2,
          selectedSectionGroup.bounds.y,
        );
        return {
          left: clamp(topCenter.x, 240, Math.max(240, canvasSize.width - 240)),
          top: clamp(topCenter.y - 12, 94, Math.max(94, canvasSize.height - 72)),
        };
      })()
    : null;

  // 当前单选的卡片（Heptabase 式顶部浮动微工具栏：三态折叠/展开、锁定、恢复宽度、聚焦、移出）
  const selectedCardEntry =
    activeEntry &&
    state.ui.selectedCardIds.length === 0 &&
    !cardDrag &&
    !cardResize &&
    !sectionDrag &&
    !sectionResize &&
    !marqueeRect &&
    !connectPreview &&
    !canvasMenu &&
    !menuSection
      ? activeEntry
      : null;
  const selectedCardToolbarPos = selectedCardEntry
    ? (() => {
        const pos = displayPosition(selectedCardEntry.item);
        const w = widthOf(selectedCardEntry.item);
        const topCenter = worldToScreen(pos.x + w / 2, pos.y);
        return {
          left: clamp(topCenter.x, 176, Math.max(176, canvasSize.width - 176)),
          top: clamp(topCenter.y - 12, 56, Math.max(56, canvasSize.height - 72)),
        };
      })()
    : null;

  // 框选：屏幕矩形 → 世界矩形 → 命中的卡片（实时高亮与松手选中共用同一套判定）
  const marqueeWorldRect = marqueeRect
    ? {
        x: (marqueeRect.x - camera.x) / camera.zoom,
        y: (marqueeRect.y - camera.y) / camera.zoom,
        width: marqueeRect.width / camera.zoom,
        height: marqueeRect.height / camera.zoom,
      }
    : null;
  const marqueeHitItemIds = new Set<string>();
  if (marqueeWorldRect) {
    for (const entry of boardItems) {
      if (rectsIntersect(marqueeWorldRect, cardRectOf(entry))) marqueeHitItemIds.add(entry.item.id);
    }
  }
  // 对齐参考线：世界坐标 → 屏幕坐标（1px 线不随缩放变粗）
  const alignGuideScreenX =
    alignGuides && alignGuides.x !== null ? alignGuides.x * camera.zoom + camera.x : null;
  const alignGuideScreenY =
    alignGuides && alignGuides.y !== null ? alignGuides.y * camera.zoom + camera.y : null;

  const hasCapsuleStrip = sections.length > 0;
  const isEmptyBoard = boardItems.length === 0;
  const zoomPercent = Math.round(camera.zoom * 100);
  const cameraTransform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
  /** 触屏没有 hover，锚点热区放大到 28px，单手也能从卡片四边拉出关系线 */
  const anchorHitSize = coarsePointer ? 28 : HANDLE_HIT_SIZE;
  const anchorVisualSize = coarsePointer ? 12 : HANDLE_DOT_SIZE;

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------

  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col overflow-hidden bg-paper">
      {/* 点阵画布：唯一相机容器。touch-none 只加在这里与卡片上，胶囊条保留原生横向滚动。 */}
      <div
        ref={canvasRef}
        role="region"
        aria-label="白板画布：拖动空白处平移，双指捏合缩放 / 双指拖动平移，Shift + 拖动或开启框选后拉框多选，双击空白快速加卡，滚轮缩放，拖拽卡片移动或归入分区"
        tabIndex={0}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerCancel}
        onLostPointerCapture={handleCanvasPointerCancel}
        onClick={handleCanvasClick}
        onDoubleClick={handleCanvasDoubleClick}
        onContextMenu={handleCanvasContextMenu}
        onKeyDown={handleCanvasKeyDown}
        className={cn(
          'dot-grid relative min-h-0 flex-1 touch-none select-none overflow-hidden focus-visible:outline-none',
          spacePressed
            ? 'cursor-grab active:cursor-grabbing'
            : connectPreview || marqueeMode || marqueeRect
              ? 'cursor-crosshair'
              : 'cursor-grab active:cursor-grabbing',
        )}
        style={{
          // 点阵随相机一起平移缩放；低倍缩小时按 2 的幂次自适应拉大网格步长，避免 4px 密集摩尔纹噪点
          backgroundPosition: `${camera.x}px ${camera.y}px`,
          backgroundSize: `${computeAdaptiveDotGridSpacing(camera.zoom)}px ${computeAdaptiveDotGridSpacing(camera.zoom)}px`,
        }}
      >
        {/* 分区框层（世界坐标，在卡片下面）：框体接指针事件以 hover 出 resize 手柄，
            但分区空白处的手势会冒泡给画布（平移 / 框选），不会吃掉画布交互 */}
        <div
          className="pointer-events-none absolute left-0 top-0 z-0 origin-top-left"
          style={{ transform: cameraTransform, transformOrigin: '0 0' }}
        >
          {sections.map((group) => {
            if (hiddenSectionIds.has(group.section.id)) return null;
            if (shouldHideSubSectionInMacro(group.depth, boardZoomTier, semanticZoomEnabled)) {
              return null;
            }
            const { section, bounds } = group;
            const isCollapsed = Boolean(section.collapsed);
            const showMacroCover = shouldShowSectionMacroCover(
              group.depth,
              isCollapsed,
              boardZoomTier,
              semanticZoomEnabled,
            );
            const theme = SECTION_THEMES[section.color ?? DEFAULT_SECTION_COLOR];
            const dragDelta = sectionDrag?.affectedSectionIds.has(section.id) ? sectionDrag : null;
            const frameX = bounds.x + (dragDelta?.deltaX ?? 0);
            const frameY = bounds.y + (dragDelta?.deltaY ?? 0);
            const isCardDropTarget = dropTargetSectionId === section.id;
            const isSectionNestTarget = sectionNestTargetId === section.id;
            const isDropTarget = isCardDropTarget || isSectionNestTarget;
            const isSelectedSection = activeSectionId === section.id;
            const isActiveParent = activeCardParentSectionId === section.id;
            const isRenaming = renamingSectionId === section.id;
            const isLocked = boardLocked || Boolean(section.locked);
            // Heptabase 宏观缩放自适应标题：缩小时轻轻放大字号，鸟瞰也能一眼辨认分区
            const titleZoomBoost = computeSectionTitleScale(camera.zoom, semanticZoomEnabled);
            const macroDigest = showMacroCover ? sectionMacroDigest.get(section.id) : undefined;
            // resize 拖动中：帧尺寸用本地预览，松手才写库
            const resizePreview = sectionResize?.sectionId === section.id ? sectionResize : null;
            const frameWidth = resizePreview?.frameWidth ?? bounds.width;
            const frameHeight = resizePreview?.frameHeight ?? bounds.height;
            const macroLayout = computeSectionMacroCoverLayout(
              camera.zoom,
              frameHeight,
              macroDigest?.subTitles.length ?? 0,
            );
            const macroTitlePx = macroLayout.titlePx;
            const macroMetaPx = macroLayout.metaPx;
            const macroBulletPx = macroLayout.bulletPx;
            const showResizeHandle =
              !isLocked &&
              !isCollapsed &&
              !dragDelta &&
              !cardDrag &&
              !marqueeRect &&
              Boolean(
                resizePreview ||
                  coarsePointer ||
                  isSelectedSection ||
                  isActiveParent ||
                  focusedSectionId === section.id ||
                  hoveredSectionId === section.id,
              );
            return (
              <div
                key={section.id}
                data-board-section={section.id}
                data-section-id={section.id}
                data-section-depth={group.depth}
                aria-label={`分区「${section.title}」，${group.totalCardCount} 张卡片`}
                onPointerEnter={(event) => {
                  if (event.pointerType !== 'touch') setHoveredSectionId(section.id);
                }}
                onPointerLeave={() => {
                  setHoveredSectionId((previous) => (previous === section.id ? null : previous));
                }}
                className={cn(
                  'pointer-events-auto absolute rounded-2xl border',
                  isOrganizingTransition && !sectionDrag && !sectionResize
                    ? 'transition-[left,top,width,height,box-shadow,background-color,border-color] duration-300 ease-out'
                    : 'transition-all duration-150',
                  theme.frame,
                  group.depth > 0 && 'shadow-hairline',
                  isDropTarget && 'border-dashed border-accent-400 bg-accent-500/[0.06] ring-2 ring-accent-500/55',
                  isSelectedSection && !isDropTarget && 'ring-2 ring-accent-500/60',
                  isActiveParent && !isDropTarget && !isSelectedSection && 'ring-1 ring-accent-300/70',
                )}
                style={{
                  left: frameX,
                  top: frameY,
                  width: frameWidth,
                  height: frameHeight,
                  zIndex: group.depth * 2 + (isSelectedSection || isDropTarget ? 1 : 0),
                }}
              >
                {/* L1 分区鸟瞰宏观海报封面：替代缩成米粒的细字，点一下丝滑飞入分区内部 */}
                {showMacroCover ? (
                  <button
                    type="button"
                    data-board-section-macro={section.id}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      focusSection(group);
                    }}
                    title={t(`点击飞入分区「${section.title}」`, `Click to zoom into "${section.title}"`)}
                    className={cn(
                      'group/macro absolute inset-0 z-30 flex cursor-zoom-in flex-col justify-between overflow-hidden rounded-2xl p-6 text-left transition-colors',
                      'bg-surface/82 backdrop-blur-[3px] hover:bg-surface/92 hover:ring-2 hover:ring-accent-500/65',
                    )}
                  >
                    <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className={cn('shrink-0 rounded-md', theme.dot)}
                            style={{
                              width: Math.round(macroTitlePx * 0.44),
                              height: Math.round(macroTitlePx * 0.44),
                            }}
                            aria-hidden="true"
                          />
                          <h3
                            className="min-w-0 truncate font-bold leading-tight tracking-[-0.02em] text-ink-950"
                            style={{ fontSize: `${macroTitlePx}px` }}
                          >
                            {section.title}
                          </h3>
                        </div>
                        <span
                          className={cn(
                            'shrink-0 rounded-full border font-mono font-semibold tabular-nums',
                            theme.badge,
                          )}
                          style={{
                            fontSize: `${macroMetaPx}px`,
                            padding: `${Math.round(macroMetaPx * 0.18)}px ${Math.round(macroMetaPx * 0.55)}px`,
                          }}
                        >
                          {group.totalCardCount}
                        </span>
                      </div>

                      {macroDigest && macroDigest.subTitles.length > 0 ? (
                        <div className="mt-4 flex flex-wrap gap-2">
                          {macroDigest.subTitles.map((sub, idx) => (
                            <span
                              key={idx}
                              className="max-w-full truncate rounded-lg border border-line bg-paper/90 font-medium text-ink-700"
                              style={{
                                fontSize: `${macroMetaPx}px`,
                                padding: `${Math.round(macroMetaPx * 0.16)}px ${Math.round(macroMetaPx * 0.45)}px`,
                              }}
                            >
                              ↳ {sub}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {macroDigest && macroDigest.cardTitles.length > 0 && macroLayout.maxBullets > 0 ? (
                        <ul className="mt-4 space-y-2">
                          {macroDigest.cardTitles.slice(0, macroLayout.maxBullets).map((ct, idx) => (
                            <li
                              key={idx}
                              className="flex items-center gap-2.5 truncate text-ink-600"
                              style={{ fontSize: `${macroBulletPx}px`, lineHeight: 1.35 }}
                            >
                              <span
                                className={cn('shrink-0 rounded-full opacity-75', theme.dot)}
                                style={{
                                  width: Math.max(6, Math.round(macroBulletPx * 0.28)),
                                  height: Math.max(6, Math.round(macroBulletPx * 0.28)),
                                }}
                              />
                              <span className="truncate">{ct}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>

                    {macroLayout.showFooter ? (
                      <div
                        className="mt-3 flex shrink-0 items-center justify-between border-t border-line-soft/80 pt-3 font-medium text-accent-700 opacity-75 transition-opacity group-hover/macro:opacity-100"
                        style={{ fontSize: `${macroMetaPx}px` }}
                      >
                        <span>{t('点击进入分区查看细节', 'Click to dive into section')}</span>
                        <span aria-hidden="true">→</span>
                      </div>
                    ) : null}
                  </button>
                ) : null}

                {/* 32px 标题栏：单击选中分区（弹 Heptabase 快捷栏），拖动整体平移/嵌套，双击 inline 重命名 */}
                <div
                  data-board-section-header={section.id}
                  onPointerDown={(event) => handleSectionHeaderPointerDown(event, group)}
                  onPointerMove={handleSectionHeaderPointerMove}
                  onPointerUp={(event) => finishSectionDrag(event, true)}
                  onPointerCancel={(event) => finishSectionDrag(event, false)}
                  onClick={(event) => {
                    if (isClickSuppressed()) return;
                    const target = event.target as HTMLElement;
                    if (target.closest('button, input, textarea, select, [data-no-drag]')) return;
                    event.stopPropagation();
                    setCanvasMenu(null);
                    setActiveSectionId(section.id);
                    if (state.ui.activeBoardItemId) actions.setActiveBoardItem(null);
                    if (state.ui.selectedCardIds.length > 0) actions.clearSelection();
                    if (state.ui.edgeLabelEdit) actions.closeEdgeLabelEdit();
                  }}
                  onDoubleClick={(event) => handleSectionHeaderDoubleClick(event, group)}
                  className={cn(
                    'pointer-events-auto absolute inset-x-0 top-0 flex h-8 items-center gap-1.5 px-2',
                    isCollapsed ? 'h-full rounded-2xl' : 'rounded-t-2xl border-b',
                    theme.header,
                    isDropTarget && 'bg-accent-50/90',
                    showMacroCover && 'invisible',
                  )}
                  style={{
                    height: isCollapsed ? frameHeight : SECTION_HEADER_HEIGHT,
                    touchAction: 'none',
                    cursor: isLocked ? 'default' : dragDelta ? 'grabbing' : 'grab',
                  }}
                >
                  <button
                    type="button"
                    data-no-drag
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      actions.setBoardSectionCollapsed(section.id, !isCollapsed);
                    }}
                    title={isCollapsed ? '展开分区' : '折叠分区'}
                    aria-label={isCollapsed ? `展开分区「${section.title}」` : `折叠分区「${section.title}」`}
                    className="press grid h-5 w-5 shrink-0 place-items-center rounded text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
                  >
                    <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} className="h-3.5 w-3.5" />
                  </button>
                  <span className={cn('h-2 w-2 shrink-0 rounded-[3px]', theme.dot)} aria-hidden="true" />
                  {section.locked ? (
                    <span title="此分区已锁定" className="shrink-0 text-amber-600/90">
                      <Icon name="lock" className="h-3 w-3" />
                    </span>
                  ) : null}
                  {isRenaming ? (
                    <input
                      ref={renameInputRef}
                      data-no-drag
                      value={renameDraft}
                      maxLength={SECTION_TITLE_MAX_LENGTH}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onBlur={commitSectionRename}
                      onPointerDown={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          event.stopPropagation();
                          commitSectionRename();
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          renameCancelledRef.current = true;
                          setRenamingSectionId(null);
                        }
                      }}
                      aria-label="分区标题"
                      className="h-6 min-w-0 flex-1 rounded-md border border-accent-300 bg-surface px-1.5 text-caption font-semibold text-ink-900 focus:outline-none"
                    />
                  ) : (
                    <span
                      className="min-w-0 flex-1 truncate font-semibold"
                      style={{
                        fontSize: titleZoomBoost > 1 ? `${Math.round(12 * titleZoomBoost)}px` : undefined,
                      }}
                      title={`${section.title}${group.depth > 0 ? `（第 ${group.depth + 1} 层嵌套）` : ''}（单击选中 · 双击重命名）`}
                    >
                      {section.title}
                    </span>
                  )}
                  {isDropTarget ? (
                    <span className="shrink-0 rounded-full bg-accent-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
                      {isSectionNestTarget ? '松手嵌套' : '松手归入'}
                    </span>
                  ) : (
                    <span
                      className={cn(
                        'shrink-0 rounded-full border px-1.5 font-mono text-[10px] leading-4 tabular-nums',
                        theme.badge,
                      )}
                      title={`${group.totalCardCount} 张卡片`}
                    >
                      {group.totalCardCount}
                    </span>
                  )}
                  <button
                    type="button"
                    data-no-drag
                    data-section-menu-trigger
                    aria-label={`分区「${section.title}」操作`}
                    title="分区操作：重命名 / 改色 / 删除"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      setMenuSectionId((previous) => (previous === section.id ? null : section.id));
                    }}
                    className="press grid h-7 w-7 shrink-0 place-items-center rounded-md text-current opacity-70 hover:bg-white/50 hover:opacity-100 min-[760px]:h-6 min-[760px]:w-6"
                  >
                    <Icon name="more" className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* resize 中的尺寸提示：跟着右下角预览走，不做高频动画 */}
                {resizePreview ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-6 right-0 rounded-md border border-accent-200 bg-surface/95 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-accent-700 shadow-hairline"
                  >
                    {resizePreview.width} × {resizePreview.height}
                  </div>
                ) : null}

                {/* 右下角 resize 手柄：悬停 / 选中 / 聚焦时出现，视觉 14px、热区 28px */}
                <button
                  type="button"
                  data-no-drag
                  data-board-handle
                  data-section-resize-handle={section.id}
                  aria-label={`拖动调整分区「${section.title}」尺寸，最小 ${SECTION_RESIZE_MIN_WIDTH} × ${SECTION_RESIZE_MIN_HEIGHT}`}
                  title="拖动调整分区尺寸"
                  onPointerDown={(event) => beginSectionResize(event, group)}
                  onPointerMove={handleSectionResizeMove}
                  onPointerUp={(event) => finishSectionResize(event, true)}
                  onPointerCancel={(event) => finishSectionResize(event, false)}
                  onLostPointerCapture={(event) => finishSectionResize(event, false)}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  style={{
                    width: SECTION_RESIZE_HIT_SIZE,
                    height: SECTION_RESIZE_HIT_SIZE,
                    transitionDuration: `${GESTURE_TRANSITION_MS}ms`,
                  }}
                  className={cn(
                    'absolute bottom-0 right-0 z-10 grid cursor-nwse-resize touch-none place-items-end p-[3px]',
                    'transition-opacity focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none',
                    showResizeHandle ? 'opacity-100' : 'pointer-events-none opacity-0',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="block rounded-[4px] border-2 border-accent-500 bg-surface/95 shadow-hairline"
                    style={{ width: SECTION_RESIZE_VISUAL_SIZE, height: SECTION_RESIZE_VISUAL_SIZE }}
                  />
                </button>
              </div>
            );
          })}
        </div>

        {/* 连线层（屏幕坐标，Heptabase 风格：平滑实线 + 方向箭头 + 14px 透明点击热区） */}
        <svg
          className="pointer-events-none absolute inset-0 z-[1]"
          width={Math.max(1, canvasSize.width)}
          height={Math.max(1, canvasSize.height)}
          aria-hidden="true"
        >
          <defs>
            <marker
              id={`board-arrow-idle-${activeView.id}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--color-ink-400)" />
            </marker>
            <marker
              id={`board-arrow-active-${activeView.id}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--color-accent-600)" />
            </marker>
            {SECTION_COLORS.map((c) => (
              <marker
                key={c}
                id={`board-arrow-${c}-${activeView.id}`}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill={EDGE_COLOR_HEX[c]} />
              </marker>
            ))}
          </defs>
          {edgeGeometry.map((geometry) => {
            if (
              hiddenBoardCardItemIds.has(geometry.edge.fromItemId) ||
              hiddenBoardCardItemIds.has(geometry.edge.toItemId)
            ) {
              return null;
            }
            // L1 分区鸟瞰：隐藏同一顶层分区内部的细碎连线，只保留跨分区主干流向，让宏观海报保持清爽
            if (semanticZoomEnabled && boardZoomTier === 1) {
              const fromParent = itemById.get(geometry.edge.fromItemId)?.item.parentItemId;
              const toParent = itemById.get(geometry.edge.toItemId)?.item.parentItemId;
              const fromRoot = fromParent ? rootSectionById.get(fromParent) : null;
              const toRoot = toParent ? rootSectionById.get(toParent) : null;
              if (fromRoot && toRoot && fromRoot === toRoot) return null;
            }
            const isEditing = editingEdgeId === geometry.edge.id;
            const isHovered = hoveredEdgeId === geometry.edge.id;
            const highlighted = isEditing || isHovered;
            const edgeColor = geometry.edge.color;
            const strokeColor = highlighted
              ? 'var(--color-accent-600)'
              : edgeColor
                ? EDGE_COLOR_HEX[edgeColor]
                : 'var(--color-ink-400)';
            const markerId = highlighted
              ? `board-arrow-active-${activeView.id}`
              : edgeColor
                ? `board-arrow-${edgeColor}-${activeView.id}`
                : `board-arrow-idle-${activeView.id}`;
            const arrowMode: BoardEdgeArrow = geometry.arrowOverride ?? geometry.edge.arrow ?? 'end';
            return (
              <g key={geometry.edge.id}>
                {/* 14px 宽透明点击热区：直接点线条任意位置即可选中编辑/反转/删除 */}
                <path
                  d={geometry.path}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  data-board-edge-hit={geometry.edge.id}
                  data-board-edge-id={geometry.edge.id}
                  style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                  onPointerEnter={() => setHoveredEdgeId(geometry.edge.id)}
                  onPointerLeave={() =>
                    setHoveredEdgeId((prev) => (prev === geometry.edge.id ? null : prev))
                  }
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    setActiveSectionId(null);
                    actions.openEdgeLabelEdit(activeView.id, geometry.edge.id);
                  }}
                />
                <path
                  d={geometry.path}
                  fill="none"
                  stroke={strokeColor}
                  strokeOpacity={highlighted ? 1 : edgeColor ? 0.88 : 0.72}
                  strokeWidth={highlighted ? 2.4 : 1.75}
                  strokeDasharray={geometry.edge.dashed ? '6 4' : undefined}
                  strokeLinecap="round"
                  markerStart={arrowMode === 'both' ? `url(#${markerId})` : undefined}
                  markerEnd={arrowMode !== 'none' ? `url(#${markerId})` : undefined}
                />
              </g>
            );
          })}
          {connectPath ? (
            <path
              d={connectPath}
              fill="none"
              stroke="var(--color-accent-500)"
              strokeWidth={2.2}
              strokeDasharray={connectPreview?.targetItemId ? undefined : '6 4'}
              strokeLinecap="round"
              markerEnd={`url(#board-arrow-active-${activeView.id})`}
              opacity={0.95}
            />
          ) : null}
        </svg>

        {/* 卡片层（世界坐标，按 left/top 绝对定位） */}
        <div
          className="pointer-events-none absolute left-0 top-0 z-[2] origin-top-left"
          style={{ transform: cameraTransform, transformOrigin: '0 0' }}
        >
          <BoardTextNodesLayer
            viewId={activeView.id}
            nodes={activeView.config?.boardTextNodes ?? []}
            zoom={camera.zoom}
            locked={boardLocked}
          />
          {boardItems.map((entry) => {
            const { item, card } = entry;
            if (hiddenBoardCardItemIds.has(item.id)) return null;
            const position = displayPosition(item);
            const cardWidth = widthOf(item);
            const cardMode = boardCardDisplayModeOf(item);
            const isCardLocked = boardLocked || Boolean(item.locked);
            const isDragging = Boolean(cardDrag?.positions[item.id]);
            const isResizingWidth = cardResize?.itemId === item.id;
            const isActive = state.ui.activeBoardItemId === item.id;
            const isHovered = hoveredItemId === item.id;
            const isConnectTarget = connectPreview?.targetItemId === item.id;
            const isConnectSource = connectPreview?.fromItemId === item.id;
            const cardHeight = heightOf(item.id);
            const inSection = Boolean(item.parentItemId && sectionIdsSet.has(item.parentItemId));
            const inViewport = rectIntersectsBoardViewport(
              { x: position.x, y: position.y, width: cardWidth, height: cardHeight },
              camera,
              canvasSize,
            );
            const resolvedLod = resolveBoardCardLod({
              zoom: camera.zoom,
              enabled: semanticZoomEnabled,
              itemDisplayMode: cardMode,
              inSection,
              isActive: isActive || isHovered || isDragging || isResizingWidth || isConnectTarget || isConnectSource,
              inViewport,
            });
            const isMacroGhostCard = resolvedLod.lod === 'macro_ghost';
            const lockFootprintHeight =
              semanticZoomEnabled && boardZoomTier <= 2 ? (cardHeights[item.id] ?? DEFAULT_CARD_HEIGHT) : undefined;
            const showHandles =
              !boardLocked &&
              !isMacroGhostCard &&
              !isDragging &&
              !isResizingWidth &&
              !marqueeRect &&
              (isActive || isHovered || isConnectTarget || isConnectSource);
            const showWidthHandle =
              !isCardLocked &&
              !isMacroGhostCard &&
              !isDragging &&
              !marqueeRect &&
              !connectPreview &&
              (isResizingWidth || isActive || isHovered);
            const isMarqueeHit = marqueeHitItemIds.has(item.id);
            return (
              <div
                key={item.id}
                ref={cardRef(item.id)}
                data-board-item
                data-view-item-id={item.id}
                data-card-item-id={item.id}
                data-card-id={card.id}
                data-board-lod={resolvedLod.lod}
                title={
                  isCardLocked
                    ? '单击选中 · 双击打开卡片（已锁定位置）'
                    : '单击选中 · 双击打开 · 拖右边缘调宽 · 拖四边圆点连线'
                }
                style={{
                  left: position.x,
                  top: position.y,
                  width: cardWidth,
                  ...(lockFootprintHeight ? { minHeight: lockFootprintHeight } : {}),
                  zIndex:
                    isDragging || isResizingWidth
                      ? 60
                      : isActive || isConnectTarget
                        ? 40
                        : isHovered
                          ? 25
                          : 10,
                }}
                onPointerEnter={(event) => {
                  if (event.pointerType !== 'touch') setHoveredItemId(item.id);
                }}
                onPointerLeave={() => {
                  setHoveredItemId((prev) => (prev === item.id ? null : prev));
                }}
                onPointerDown={(event) => handleCardPointerDown(event, entry)}
                onPointerMove={handleCardPointerMove}
                onPointerUp={(event) => finishCardDrag(event, true)}
                onPointerCancel={(event) => finishCardDrag(event, false)}
                onClickCapture={handleCardClickCapture}
                onClick={(event) => handleCardClick(event, entry)}
                onDoubleClick={(event) => handleCardDoubleClick(event, entry)}
                className={cn(
                  'absolute touch-none select-none rounded-2xl',
                  isOrganizingTransition && !isDragging && !isResizingWidth && 'transition-[left,top] duration-300 ease-out',
                  isMacroGhostCard ? 'pointer-events-none opacity-0' : 'pointer-events-auto',
                  Boolean(lockFootprintHeight) && 'flex flex-col',
                  isCardLocked ? 'cursor-default' : isDragging ? 'cursor-grabbing' : 'cursor-grab',
                )}
              >
                <CardView
                  card={card}
                  variant="board"
                  compact
                  boardDisplayMode={resolvedLod.effectiveDisplayMode}
                  boardZoomLod={resolvedLod.lod}
                  boardZoom={camera.zoom}
                  boardLocked={Boolean(item.locked)}
                  onCycleBoardDisplayMode={() =>
                    actions.updateBoardCardDisplayMode(item.id, nextBoardDisplayMode(cardMode))
                  }
                  contextLibraryId={view.currentVaultId}
                  showDate={false}
                  disableClickOpen
                  onUnmount={() => actions.unmountViewItem(item.id)}
                  disableLongPress
                  dragging={isDragging}
                  onMenuOpenChange={(open) => {
                    if (open) actions.setActiveBoardItem(entry.item.id);
                  }}
                  className={cn(
                    Boolean(lockFootprintHeight) && 'flex-1',
                    item.cardColor && CARD_COLOR_ACCENT[item.cardColor],
                    isActive && !isDragging && 'ring-2 ring-accent-500/65 shadow-card',
                    isConnectTarget && 'ring-2 ring-accent-500 shadow-card',
                    isMarqueeHit && !isDragging && 'ring-2 ring-accent-500/80',
                  )}
                />

                {/* 调宽中的像素提示 */}
                {isResizingWidth ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-6 right-0 rounded-md border border-accent-200 bg-surface/95 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-accent-700 shadow-hairline"
                  >
                    {cardWidth}px
                  </div>
                ) : null}

                {/* Heptabase 单卡右边缘拖拽调宽手柄（双击恢复默认 248px） */}
                {showWidthHandle ? (
                  <button
                    type="button"
                    data-no-drag
                    data-board-handle
                    data-card-resize-handle={item.id}
                    aria-label="拖动调整卡片宽度（双击恢复默认宽度）"
                    title="拖动调宽 · 双击恢复默认宽度"
                    onPointerDown={(event) => beginCardResize(event, entry)}
                    onPointerMove={handleCardResizeMove}
                    onPointerUp={(event) => finishCardResize(event, true)}
                    onPointerCancel={(event) => finishCardResize(event, false)}
                    onLostPointerCapture={(event) => finishCardResize(event, false)}
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      actions.resizeBoardCard(item.id, null);
                    }}
                    className="group/wresize absolute -right-1.5 bottom-3 top-3 z-20 flex w-3 cursor-ew-resize touch-none items-center justify-center focus-visible:outline-none"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'h-7 w-1 rounded-full transition-colors',
                        isResizingWidth
                          ? 'bg-accent-600'
                          : 'bg-accent-400/45 group-hover/wresize:bg-accent-500',
                      )}
                    />
                  </button>
                ) : null}

                {/* 卡片四边中点的 Handle：悬停 / 选中 / 磁吸目标时显现，从这里直接拉出关系线 */}
                {showHandles
                  ? BOARD_ANCHORS.map((anchor) => {
                      const isSnappedHandle =
                        isConnectTarget && connectPreview?.targetAnchor === anchor;
                      return (
                        <button
                          key={anchor}
                          type="button"
                          data-no-drag
                          data-board-handle
                          aria-label={`从「${ANCHOR_LABELS[anchor]}」锚点拉出关系线`}
                          title={`从${ANCHOR_LABELS[anchor]}拖出关系线`}
                          onPointerDown={(event) => beginConnect(event, entry, anchor)}
                          style={handleOffsetStyle(anchor, cardWidth, cardHeight, anchorHitSize)}
                          className={cn(
                            'group/handle absolute z-30 grid touch-none cursor-crosshair place-items-center transition-opacity duration-150',
                            coarsePointer ? 'h-7 w-7' : 'h-5 w-5',
                            isActive || isConnectTarget || isConnectSource
                              ? 'opacity-100'
                              : 'opacity-70 hover:opacity-100',
                          )}
                        >
                          <span
                            className={cn(
                              'pointer-events-none block rounded-full border-2 border-white shadow-hairline transition-transform duration-150',
                              isSnappedHandle
                                ? 'scale-150 bg-accent-600 ring-4 ring-accent-500/25'
                                : 'bg-accent-500 group-hover/handle:scale-125 group-hover/handle:bg-accent-600',
                            )}
                            style={{ width: anchorVisualSize, height: anchorVisualSize }}
                          />
                        </button>
                      );
                    })
                  : null}
              </div>
            );
          })}
        </div>

        {/* 拖拽对齐参考线（屏幕坐标层，在卡片之上）：1px 靛蓝贯穿画布，松手 / 取消即消失 */}
        {alignGuideScreenX !== null || alignGuideScreenY !== null ? (
          <svg
            className="pointer-events-none absolute inset-0 z-[3]"
            width={Math.max(1, canvasSize.width)}
            height={Math.max(1, canvasSize.height)}
            aria-hidden="true"
            data-board-align-guides
          >
            {alignGuideScreenX !== null ? (
              <line
                x1={alignGuideScreenX}
                x2={alignGuideScreenX}
                y1={0}
                y2={Math.max(1, canvasSize.height)}
                stroke="var(--color-accent-500)"
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
            ) : null}
            {alignGuideScreenY !== null ? (
              <line
                x1={0}
                x2={Math.max(1, canvasSize.width)}
                y1={alignGuideScreenY}
                y2={alignGuideScreenY}
                stroke="var(--color-accent-500)"
                strokeWidth={1}
                shapeRendering="crispEdges"
              />
            ) : null}
          </svg>
        ) : null}

        {/* 框选矩形（屏幕坐标层）：实时高亮与矩形相交的卡片，右上角显示命中数 */}
        {marqueeRect ? (
          <div
            aria-hidden="true"
            data-board-marquee
            className="pointer-events-none absolute z-[3] border border-accent-500/80 bg-accent-500/10"
            style={{
              left: marqueeRect.x,
              top: marqueeRect.y,
              width: marqueeRect.width,
              height: marqueeRect.height,
            }}
          >
            {marqueeHitItemIds.size > 0 ? (
              <span className="absolute -top-5 right-0 rounded-full bg-accent-600 px-1.5 py-0.5 font-mono text-[10px] leading-3 text-white shadow-hairline">
                {marqueeHitItemIds.size}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* 关系词胶囊层：有关系词才常驻显示；无关系词仅在悬停线条时安静浮现，保持画布干净 */}
        <div className="pointer-events-none absolute inset-0 z-[3]">
          {edgeGeometry.map((geometry) => {
            if (
              hiddenBoardCardItemIds.has(geometry.edge.fromItemId) ||
              hiddenBoardCardItemIds.has(geometry.edge.toItemId)
            ) {
              return null;
            }
            // L1 分区鸟瞰：隐藏同一顶层分区内部的细碎连线，只保留跨分区主干流向，让宏观海报保持清爽
            if (semanticZoomEnabled && boardZoomTier === 1) {
              const fromParent = itemById.get(geometry.edge.fromItemId)?.item.parentItemId;
              const toParent = itemById.get(geometry.edge.toItemId)?.item.parentItemId;
              const fromRoot = fromParent ? rootSectionById.get(fromParent) : null;
              const toRoot = toParent ? rootSectionById.get(toParent) : null;
              if (fromRoot && toRoot && fromRoot === toRoot) return null;
            }
            const isEditing = editingEdgeId === geometry.edge.id;
            const isHovered = hoveredEdgeId === geometry.edge.id;
            const isActiveEdge = isHovered || isEditing;
            const label = geometry.edge.label;
            if (!label && !isHovered) return null;
            if (!shouldShowEdgeLabelAtZoom(boardZoomTier, semanticZoomEnabled, isHovered, isEditing)) {
              return null;
            }
            if (shouldHideCrampedEdgeLabel(geometry.span, isActiveEdge)) {
              return null;
            }
            const labelScale = computeEdgeLabelScale(camera.zoom, isActiveEdge);
            const labelMaxWidth = computeEdgeLabelMaxWidth(
              geometry.dx,
              geometry.dy,
              camera.zoom,
              isActiveEdge,
            );
            return (
              <button
                key={geometry.edge.id}
                type="button"
                data-board-chrome
                data-board-edge-id={geometry.edge.id}
                aria-label={label ? `编辑关系词「${label}」` : '为这条关系线添加关系词'}
                title={label ? `${label}（点击编辑或反转）` : '点击添加关系词或删除连线'}
                style={{
                  left: geometry.mid.x,
                  top: geometry.mid.y,
                  maxWidth: `${labelMaxWidth}px`,
                  transform:
                    labelScale < 1
                      ? `translate(-50%, -50%) scale(${labelScale})`
                      : 'translate(-50%, -50%)',
                }}
                onPointerEnter={() => setHoveredEdgeId(geometry.edge.id)}
                onPointerLeave={() =>
                  setHoveredEdgeId((prev) => (prev === geometry.edge.id ? null : prev))
                }
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  setActiveSectionId(null);
                  actions.openEdgeLabelEdit(activeView.id, geometry.edge.id);
                }}
                className={cn(
                  'press pointer-events-auto absolute inline-flex h-[22px] items-center gap-0.5 rounded-full border px-2 text-micro font-medium shadow-hairline backdrop-blur transition-colors',
                  isHovered && 'z-20',
                  label
                    ? isHovered
                      ? 'border-accent-300 bg-accent-50 text-accent-700'
                      : 'border-line-strong/80 bg-surface/95 text-ink-700 hover:border-accent-300 hover:text-accent-700'
                    : 'border-accent-200 bg-surface/95 text-accent-600 hover:bg-accent-50',
                  isEditing && 'invisible',
                )}
              >
                {label ? (
                  <span className="truncate">{label}</span>
                ) : (
                  <>
                    <Icon name="plus" className="h-2.5 w-2.5" />
                    关系
                  </>
                )}
              </button>
            );
          })}
        </div>

        {/* 极简轻提示：新建空白白板直接呈现干净画布，不弹出选框遮挡视线 */}
        {isEmptyBoard && sections.length === 0 ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-16 z-[2] flex justify-center px-4">
            <p className="rounded-full bg-paper/80 px-3 py-1 text-[11.5px] text-ink-400 backdrop-blur-sm">
              {t('双击空白放入卡片 · 右键新建卡片或分区', 'Double-click to place cards · Right-click to add card or section')}
            </p>
          </div>
        ) : null}

        {/* 顶部浮动胶囊条：全局概览 + 各分区瞬移 + 新建分区；右侧常驻「+ 放入卡片」 */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-[4] flex items-start gap-1.5 p-2">
          {hasCapsuleStrip ? (
            <div
              data-board-chrome
              data-board-scroll-x
              className="no-scrollbar pointer-events-auto flex min-w-0 flex-1 touch-pan-x items-center gap-1 overflow-x-auto pb-0.5 pr-4 [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)]"
              aria-label="分区瞬移"
            >
              <button
                type="button"
                onClick={showOverview}
                aria-label="全局概览：缩放适配全部分区与游离卡片"
                title="全局概览"
                className={cn(CAPSULE_BUTTON, CAPSULE_BUTTON_IDLE)}
              >
                <Icon name="layers" className="h-3.5 w-3.5 shrink-0 text-ink-500" />
                <span className="@[520px]:hidden">{t('概览', 'Fit')}</span>
                <span className="hidden @[520px]:inline">{t('全局概览', 'Overview')}</span>
              </button>
              {sections.map((group) => {
                const theme = SECTION_THEMES[group.section.color ?? DEFAULT_SECTION_COLOR];
                const active = focusedSectionId === group.section.id;
                return (
                  <button
                    key={group.section.id}
                    type="button"
                    aria-pressed={active}
                    aria-label={`瞬移到分区「${group.section.title}」，${group.totalCardCount} 张卡片`}
                    title={
                      group.depth > 0
                        ? `${group.section.title}（第 ${group.depth + 1} 层嵌套）`
                        : group.section.title
                    }
                    onClick={() => focusSection(group)}
                    className={cn(
                      CAPSULE_BUTTON,
                      active
                        ? 'border-accent-300 bg-accent-50 text-accent-800 hover:bg-accent-100'
                        : CAPSULE_BUTTON_IDLE,
                    )}
                  >
                    {group.depth > 0 ? (
                      <span className="font-mono text-[10px] text-ink-400" aria-hidden="true">
                        {'↳'.repeat(Math.min(group.depth, 2))}
                      </span>
                    ) : null}
                    <span className={cn('h-2 w-2 shrink-0 rounded-[3px]', theme.dot)} aria-hidden="true" />
                    <span className="max-w-[9rem] truncate">{group.section.title}</span>
                    <span
                      className={cn(
                        'rounded-full border px-1 font-mono text-[9px] leading-4 tabular-nums',
                        theme.badge,
                      )}
                    >
                      {group.totalCardCount}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <button
              type="button"
              data-board-chrome
              onClick={createSection}
              aria-label={t('在当前视口中心新建分区', 'Create section at viewport center')}
              className={cn(
                'pointer-events-auto',
                CAPSULE_BUTTON,
                'border-dashed border-line-strong bg-surface/95 text-ink-500',
              )}
            >
              <Icon name="plus" className="h-3 w-3" />
              {t('新建分区', 'New Section')}
            </button>
          )}

          {/* 顶部右侧：「一键整理」分裂按钮 + 「＋ 放入卡片」与页内视图操作（导出 / ••• 菜单） */}
          <div data-board-chrome className="pointer-events-auto ml-auto flex shrink-0 items-center gap-1.5">
            {!isEmptyBoard ? (
              <div className="relative">
                <div
                  className={cn(
                    'inline-flex h-8 shrink-0 items-center overflow-hidden rounded-full border border-line-strong bg-surface/95 shadow-card backdrop-blur',
                    boardLocked && 'opacity-55',
                  )}
                >
                  <button
                    type="button"
                    data-board-organize-btn="true"
                    disabled={boardLocked}
                    onClick={() => runBoardOrganize()}
                    aria-label={t('一键整理白板', 'Auto-organize whiteboard')}
                    title={
                      boardLocked
                        ? t('白板已锁定，解锁后可一键整理', 'Unlock board to organize')
                        : t(
                            `一键整理白板（当前模式：${BOARD_ORGANIZE_MODES.find((m) => m.id === organizeMode)?.labelZh ?? '轻度规整'}，支持 Ctrl+Z 撤回）`,
                            `Auto-organize (${BOARD_ORGANIZE_MODES.find((m) => m.id === organizeMode)?.labelEn ?? 'Gentle Tidy'})`,
                          )
                    }
                    className="press inline-flex h-full items-center gap-1.5 whitespace-nowrap pl-2.5 pr-2 text-caption font-medium text-ink-800 transition-colors hover:bg-paper-deep hover:text-ink-950 disabled:cursor-not-allowed"
                  >
                    <Icon name="sparkle" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
                    <span className="hidden @[440px]:inline">{t('一键整理', 'Organize')}</span>
                  </button>
                  <span className="h-4 w-px bg-line" aria-hidden="true" />
                  <button
                    type="button"
                    data-board-organize-menu-btn="true"
                    disabled={boardLocked}
                    aria-expanded={organizeMenuOpen}
                    aria-haspopup="menu"
                    aria-label={t('选择整理模式', 'Choose organize mode')}
                    title={t('切换整理模式', 'Choose organize mode')}
                    onClick={() => setOrganizeMenuOpen((prev) => !prev)}
                    className={cn(
                      'press inline-flex h-full items-center justify-center px-2 text-ink-500 transition-colors hover:bg-paper-deep hover:text-ink-900 disabled:cursor-not-allowed',
                      organizeMenuOpen && 'bg-accent-50 text-accent-700',
                    )}
                  >
                    <Icon name="chevronDown" className="h-3 w-3" />
                  </button>
                </div>

                {organizeMenuOpen && !boardLocked ? (
                  <div
                    role="menu"
                    data-board-chrome
                    data-board-organize-menu="true"
                    aria-label={t('选择白板整理模式', 'Board auto-organize modes')}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                    className="absolute right-0 top-10 z-20 w-64 animate-pop-in rounded-2xl border border-line-strong bg-surface/96 p-1.5 shadow-float backdrop-blur-md"
                  >
                    <div className="px-2.5 pb-1 pt-1 text-[10.5px] font-semibold tracking-wide text-ink-400">
                      {t('选择整理方式（点击立即执行）', 'Organize mode (click to apply)')}
                    </div>
                    {BOARD_ORGANIZE_MODES.map((m) => {
                      const active = organizeMode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          data-board-organize-mode={m.id}
                          onClick={() => runBoardOrganize(m.id)}
                          className={cn(
                            'press flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition-colors',
                            active
                              ? 'bg-accent-50/90 text-accent-900'
                              : 'text-ink-700 hover:bg-paper-deep hover:text-ink-950',
                          )}
                        >
                          <span
                            className={cn(
                              'mt-1 h-1.5 w-1.5 shrink-0 rounded-full',
                              active ? 'bg-accent-600' : 'bg-ink-300',
                            )}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-1 text-[12px] font-semibold leading-tight">
                              <span>{t(m.labelZh, m.labelEn)}</span>
                              {active ? (
                                <span className="rounded bg-accent-100 px-1 py-0.5 text-[9.5px] font-medium text-accent-700">
                                  {t('默认', 'Active')}
                                </span>
                              ) : null}
                            </span>
                            <span className="mt-0.5 block text-[10.5px] leading-snug text-ink-500">
                              {t(m.descZh, m.descEn)}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                    <div className="mt-1 border-t border-line-soft px-2.5 pt-1.5 pb-0.5 text-[10px] text-ink-400">
                      {t('支持 Ctrl+Z 撤回 · 已锁定卡片/分区保持不动', 'Undo with Ctrl+Z · Locked items stay put')}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            <button
              type="button"
              onClick={openShelf}
              aria-label={t('打开卡片仓，放入卡片到白板', 'Open card shelf to add cards')}
              title={t('放入卡片（或双击画布空白处）', 'Add Card (or double-click canvas)')}
              className="press hidden h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full bg-ink-900 px-3 text-caption font-medium text-white shadow-card transition-colors hover:bg-ink-800 @[520px]:inline-flex"
            >
              <Icon name="plus" className="h-3.5 w-3.5" />
              <span>{t('放入卡片', 'Add Card')}</span>
            </button>
            {viewActionsSlot ? (
              <div className="inline-flex h-8 items-center rounded-xl border border-line bg-surface/95 px-0.5 shadow-card backdrop-blur">
                {viewActionsSlot}
              </div>
            ) : null}
          </div>
        </div>

        {/* Heptabase 风格底部工具坞（桌面）：窄容器自动收敛为紧凑图标并左让，永不折行且绝不与右下角缩放控件重叠 */}
        {state.ui.selectedCardIds.length === 0 ? (
          <div
            data-board-chrome
            data-board-dock="true"
            className="pointer-events-auto absolute bottom-3 left-3 z-[4] hidden items-center gap-0.5 rounded-2xl border border-line bg-surface/95 p-1 shadow-float backdrop-blur-md @[520px]:flex @[1140px]:left-1/2 @[1140px]:-translate-x-1/2"
            aria-label="白板工具栏"
          >
            <button
              type="button"
              aria-pressed={!marqueeMode && inkMode === 'off'}
              title="抓手平移画布 (H · 或按住 Space 拖动)"
              onClick={() => {
                setInkMode('off');
                setMarqueeMode(false);
              }}
              className={cn(
                'press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium transition-colors',
                !marqueeMode && inkMode === 'off'
                  ? 'bg-ink-900 text-white shadow-hairline'
                  : 'text-ink-600 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <Icon name="hand" className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[740px]:inline">{t('平移', 'Pan')}</span>
            </button>
            <button
              type="button"
              aria-pressed={marqueeMode && inkMode === 'off'}
              aria-label={t('框选多选：开启后在空白画布拖出矩形选择卡片', 'Box select cards')}
              title={t('框选多选 (V · 或 Shift + 拖动，选完按 ⌘G 一键成组)', 'Box Select (V or Shift+Drag)')}
              onClick={() => {
                setInkMode('off');
                setMarqueeMode(true);
              }}
              className={cn(
                'press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium transition-colors',
                marqueeMode && inkMode === 'off'
                  ? 'bg-ink-900 text-white shadow-hairline'
                  : 'text-ink-600 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <Icon name="target" className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[740px]:inline">{t('框选', 'Select')}</span>
            </button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
            <button
              type="button"
              onClick={createSection}
              disabled={boardLocked}
              title={boardLocked ? t('画布已锁定，解锁后可新建分区', 'Unlock board to add section') : t('在视口中心新建分区', 'New section at center')}
              className="press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium text-ink-600 transition-colors hover:bg-paper-deep hover:text-ink-900 disabled:pointer-events-none disabled:opacity-40"
            >
              <Icon name="layers" className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[740px]:inline">{t('分区', 'Section')}</span>
            </button>
            <button
              type="button"
              disabled={boardLocked}
              onClick={() => {
                const centerX = Math.max(0, Math.round((canvasSize.width / 2 - camera.x) / camera.zoom - 96));
                const centerY = Math.max(0, Math.round((canvasSize.height / 2 - camera.y) / camera.zoom - 64));
                actions.addBoardTextNode(activeView.id, {
                  kind: 'sticky',
                  text: '',
                  posX: centerX,
                  posY: centerY,
                  width: 204,
                  height: 128,
                  color: 'amber',
                });
              }}
              title={t('在画布中心添加便签纸（不污染主库卡片流）', 'Add Sticky Note')}
              className="press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium text-ink-600 transition-colors hover:bg-paper-deep hover:text-ink-900 disabled:pointer-events-none disabled:opacity-40"
            >
              <Icon name="cards" className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[1140px]:inline">{t('便签', 'Sticky')}</span>
            </button>
            <button
              type="button"
              disabled={boardLocked}
              onClick={() => {
                const centerX = Math.max(0, Math.round((canvasSize.width / 2 - camera.x) / camera.zoom - 100));
                const centerY = Math.max(0, Math.round((canvasSize.height / 2 - camera.y) / camera.zoom - 24));
                actions.addBoardTextNode(activeView.id, {
                  kind: 'text',
                  text: t('画布标题 / 注释', 'Canvas Heading'),
                  posX: centerX,
                  posY: centerY,
                  width: 220,
                  fontSize: 'lg',
                });
              }}
              title={t('在画布中心添加纯文本标注', 'Add Canvas Text')}
              className="press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium text-ink-600 transition-colors hover:bg-paper-deep hover:text-ink-900 disabled:pointer-events-none disabled:opacity-40"
            >
              <Icon name="edit" className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[1140px]:inline">{t('文本', 'Text')}</span>
            </button>
            <div className="relative">
              <button
                type="button"
                disabled={boardLocked}
                aria-expanded={portalPickerOpen}
                onClick={() => setPortalPickerOpen((v) => !v)}
                title={t('插入嵌套视图传送门（Heptabase Nested Whiteboard）', 'Insert Nested View Portal')}
                className={cn(
                  'press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40',
                  portalPickerOpen
                    ? 'bg-accent-600 text-white'
                    : 'text-ink-600 hover:bg-paper-deep hover:text-ink-900',
                )}
              >
                <Icon name="arrowUpRight" className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden @[1140px]:inline">{t('传送门', 'Portal')}</span>
              </button>
              {portalPickerOpen ? (
                <div
                  data-board-chrome
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute bottom-11 left-1/2 z-30 max-h-60 w-56 -translate-x-1/2 overflow-y-auto rounded-xl border border-line-strong bg-surface/98 p-1.5 shadow-float backdrop-blur"
                >
                  <p className="px-2 py-1 text-[10.5px] font-semibold text-ink-400">
                    {t('选择要嵌套的视图', 'Embed View Portal')}
                  </p>
                  {state.db.views
                    .filter((v) => v.id !== activeView.id)
                    .map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          const centerX = Math.max(0, Math.round((canvasSize.width / 2 - camera.x) / camera.zoom - 116));
                          const centerY = Math.max(0, Math.round((canvasSize.height / 2 - camera.y) / camera.zoom - 48));
                          actions.addBoardTextNode(activeView.id, {
                            kind: 'portal',
                            text: v.title,
                            targetViewId: v.id,
                            posX: centerX,
                            posY: centerY,
                            width: 232,
                          });
                          setPortalPickerOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-800 hover:bg-paper-deep"
                      >
                        <ViewIcon viewType={v.viewType} className="h-3.5 w-3.5 shrink-0 text-accent-600" />
                        <span className="min-w-0 flex-1 truncate">{v.title}</span>
                      </button>
                    ))}
                  {state.db.views.filter((v) => v.id !== activeView.id).length === 0 ? (
                    <p className="px-2 py-3 text-center text-[11px] text-ink-400">
                      {t('暂无其它视图可嵌套', 'No other views yet')}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              aria-pressed={inkMode !== 'off'}
              aria-label={t('自由手写画笔：在白板画布上直接手绘标注', 'Freehand ink pen')}
              title={t('自由手写标注（Esc 退出）', 'Freehand Ink (Esc to exit)')}
              onClick={() => {
                setMarqueeMode(false);
                setInkMode((prev) => (prev === 'off' ? 'pen' : 'off'));
              }}
              className={cn(
                'press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium transition-colors',
                inkMode !== 'off'
                  ? 'bg-accent-600 text-white shadow-hairline'
                  : 'text-ink-600 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <Icon name="pen" className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[740px]:inline">{t('画笔', 'Ink')}</span>
            </button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
            <button
              type="button"
              aria-pressed={boardLocked}
              aria-label={boardLocked ? t('解锁白板布局', 'Unlock board') : t('锁定白板布局（防误拖）', 'Lock board layout')}
              title={boardLocked ? t('点击解锁白板布局 (L)', 'Unlock board (L)') : t('锁定白板布局，防止误拖卡片与分区 (L)', 'Lock board layout (L)')}
              onClick={() => actions.setBoardLocked(activeView.id, !boardLocked)}
              className={cn(
                'press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 @[740px]:px-2.5 text-[12px] font-medium transition-colors',
                boardLocked
                  ? 'bg-amber-600 text-white shadow-hairline hover:bg-amber-700'
                  : 'text-ink-600 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <Icon name={boardLocked ? 'lock' : 'unlock'} className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[740px]:inline">{boardLocked ? t('已锁定', 'Locked') : t('锁定', 'Lock')}</span>
            </button>
          </div>
        ) : null}

        {/* Heptabase Pro：多选对齐 / 等距分布 / 批量改色浮动栏（选中 ≥ 2 张白板卡片时出现） */}
        {(() => {
          if (boardLocked || state.ui.selectedCardIds.length < 2) return null;
          const selectedSet = new Set(state.ui.selectedCardIds);
          const selectedBoardItemIds = boardItems
            .filter((entry) => selectedSet.has(entry.card.id))
            .map((entry) => entry.item.id);
          if (selectedBoardItemIds.length < 2) return null;
          return (
            <div
              data-board-chrome
              data-board-align-toolbar
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-auto absolute bottom-16 left-1/2 z-[5] flex -translate-x-1/2 animate-pop-in flex-wrap items-center gap-0.5 rounded-2xl border border-line-strong bg-surface/96 px-2 py-1 shadow-float backdrop-blur-md"
            >
              <span className="px-1.5 text-[11px] font-semibold text-ink-500">
                已选 {selectedBoardItemIds.length} 张
              </span>
              <span className="mx-0.5 h-4 w-px bg-line" />
              {(
                [
                  { id: 'left', label: '左对齐' },
                  { id: 'center', label: '水平居中' },
                  { id: 'right', label: '右对齐' },
                  { id: 'top', label: '顶对齐' },
                  { id: 'middle', label: '垂直居中' },
                  { id: 'bottom', label: '底对齐' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() =>
                    actions.alignBoardItems(activeView.id, selectedBoardItemIds, btn.id, cardHeightsRef.current)
                  }
                  className="press rounded-lg px-1.5 py-1 text-[11px] font-medium text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                >
                  {btn.label}
                </button>
              ))}
              {selectedBoardItemIds.length >= 3 ? (
                <>
                  <span className="mx-0.5 h-4 w-px bg-line" />
                  <button
                    type="button"
                    onClick={() =>
                      actions.alignBoardItems(
                        activeView.id,
                        selectedBoardItemIds,
                        'distribute-h',
                        cardHeightsRef.current,
                      )
                    }
                    className="press rounded-lg px-1.5 py-1 text-[11px] font-medium text-accent-700 hover:bg-accent-50"
                  >
                    水平均分
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      actions.alignBoardItems(
                        activeView.id,
                        selectedBoardItemIds,
                        'distribute-v',
                        cardHeightsRef.current,
                      )
                    }
                    className="press rounded-lg px-1.5 py-1 text-[11px] font-medium text-accent-700 hover:bg-accent-50"
                  >
                    垂直均分
                  </button>
                </>
              ) : null}
              <span className="mx-0.5 h-4 w-px bg-line" />
              <button
                type="button"
                onClick={() =>
                  actions.tidyBoardItems(activeView.id, selectedBoardItemIds, 'grid', cardHeightsRef.current)
                }
                className="press rounded-lg px-1.5 py-1 text-[11px] font-medium text-ink-700 hover:bg-paper-deep"
              >
                网格整理
              </button>
              <span className="mx-0.5 h-4 w-px bg-line" />
              <div className="flex items-center gap-1 px-1">
                {SECTION_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    title={`批量设为${SECTION_COLOR_LABELS[c]}色卡`}
                    onClick={() => {
                      for (const itemId of selectedBoardItemIds) {
                        actions.setBoardCardColor(itemId, c);
                      }
                    }}
                    className={cn('h-3.5 w-3.5 rounded-full transition-transform hover:scale-115', SECTION_THEMES[c].swatch)}
                  />
                ))}
              </div>
            </div>
          );
        })()}

        {/* Heptabase 风格：选中分区时在分区顶边上方浮现轻快捷栏（一键改色 / 整齐排列 / 重命名 / 加卡 / 解组） */}
        {selectedSectionGroup && selectedSectionToolbarPos && !menuSection ? (
          <div
            data-board-chrome
            data-board-section-toolbar={selectedSectionGroup.section.id}
            style={{ left: selectedSectionToolbarPos.left, top: selectedSectionToolbarPos.top }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            className="pointer-events-auto absolute z-[5] flex -translate-x-1/2 -translate-y-full animate-pop-in items-center gap-1 whitespace-nowrap rounded-xl border border-line-strong bg-surface/95 px-2 py-1 shadow-float backdrop-blur-md"
          >
            <div className="flex shrink-0 items-center gap-1 pr-0.5">
              {SECTION_COLORS.map((color) => {
                const current = (selectedSectionGroup.section.color ?? DEFAULT_SECTION_COLOR) === color;
                return (
                  <button
                    key={color}
                    type="button"
                    aria-label={`分区改为${SECTION_COLOR_LABELS[color]}色`}
                    title={SECTION_COLOR_LABELS[color]}
                    onClick={() => actions.setBoardSectionColor(selectedSectionGroup.section.id, color)}
                    className={cn(
                      'press grid h-4 w-4 place-items-center rounded-full transition-transform hover:scale-110',
                      SECTION_THEMES[color].swatch,
                      current && 'ring-2 ring-ink-900/75 ring-offset-1',
                    )}
                  />
                );
              })}
            </div>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            {selectedSectionGroup.items.length > 0 && !boardLocked && !selectedSectionGroup.section.locked ? (
              <button
                type="button"
                onClick={() => actions.tidyBoardSection(selectedSectionGroup.section.id, cardHeights)}
                title="把分区内卡片按整齐网格自动排好"
                className="press inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="board" className="h-3 w-3 shrink-0" />
                <span>整齐排列</span>
              </button>
            ) : null}
            {!boardLocked ? (
              <button
                type="button"
                onClick={() =>
                  actions.openCardShelf({
                    viewId: activeView.id,
                    sectionId: selectedSectionGroup.section.id,
                  })
                }
                title="往此分区放入卡片"
                className="press inline-flex h-6 items-center gap-1 rounded-lg px-1.5 text-[11.5px] font-medium text-ink-600 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="plus" className="h-3 w-3" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                setMenuSectionId((previous) =>
                  previous === selectedSectionGroup.section.id ? null : selectedSectionGroup.section.id,
                )
              }
              title="更多分区操作（重命名 / 折叠 / 锁定 / 子分区 / 移出 / 删除）"
              aria-label="更多分区操作"
              aria-expanded={menuSectionId === selectedSectionGroup.section.id}
              className={cn(
                'press grid h-6 w-6 place-items-center rounded-lg transition-colors',
                menuSectionId === selectedSectionGroup.section.id
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-ink-600 hover:bg-paper-deep hover:text-ink-950',
              )}
            >
              <Icon name="more" className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* Heptabase 风格：单选卡片时在卡片上方浮现微工具栏（折叠 / 摘要 / 展开全文 / 锁定 / 恢复默认宽 / 聚焦 / 移出） */}
        {selectedCardEntry && selectedCardToolbarPos ? (
          <div
            data-board-chrome
            data-board-card-toolbar={selectedCardEntry.item.id}
            style={{ left: selectedCardToolbarPos.left, top: selectedCardToolbarPos.top }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            className="pointer-events-auto absolute z-[5] flex -translate-x-1/2 -translate-y-full animate-pop-in items-center gap-0.5 whitespace-nowrap rounded-xl border border-line-strong bg-surface/95 px-1.5 py-1 shadow-float backdrop-blur-md"
          >
            {(['folded', 'compact', 'full'] as const).map((mode) => {
              const current = boardCardDisplayModeOf(selectedCardEntry.item) === mode;
              const label = mode === 'folded' ? '折叠' : mode === 'compact' ? '摘要' : '展开';
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={current}
                  onClick={() => actions.updateBoardCardDisplayMode(selectedCardEntry.item.id, mode)}
                  title={`${label}形态 (⌘⌥Enter 循环切换)`}
                  className={cn(
                    'press inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium transition-colors',
                    current
                      ? 'bg-ink-900 text-white'
                      : 'text-ink-600 hover:bg-paper-deep hover:text-ink-950',
                  )}
                >
                  {label}
                </button>
              );
            })}
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <div className="flex shrink-0 items-center gap-1 px-0.5" title="卡片色标">
              {SECTION_COLORS.map((color) => {
                const current = selectedCardEntry.item.cardColor === color;
                return (
                  <button
                    key={color}
                    type="button"
                    aria-label={`卡片色标：${SECTION_COLOR_LABELS[color]}`}
                    title={`${SECTION_COLOR_LABELS[color]}色卡标（再点清除）`}
                    onClick={() =>
                      actions.setBoardCardColor(selectedCardEntry.item.id, current ? null : color)
                    }
                    className={cn(
                      'press h-3.5 w-3.5 rounded-full transition-transform hover:scale-115',
                      SECTION_THEMES[color].swatch,
                      current && 'ring-2 ring-ink-900/75 ring-offset-1',
                    )}
                  />
                );
              })}
            </div>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <button
              type="button"
              onClick={() =>
                actions.setBoardCardLocked(selectedCardEntry.item.id, !selectedCardEntry.item.locked)
              }
              title={selectedCardEntry.item.locked ? '解锁卡片位置 (⌘⇧L)' : '锁定卡片位置 (⌘⇧L)'}
              className={cn(
                'press inline-flex h-6 items-center gap-1 rounded-lg px-1.5 text-[11.5px] font-medium',
                selectedCardEntry.item.locked
                  ? 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                  : 'text-ink-600 hover:bg-paper-deep hover:text-ink-950',
              )}
            >
              <Icon name={selectedCardEntry.item.locked ? 'lock' : 'unlock'} className="h-3 w-3" />
            </button>
            {selectedCardEntry.item.width !== undefined &&
            !boardLocked &&
            !selectedCardEntry.item.locked ? (
              <button
                type="button"
                onClick={() => actions.resizeBoardCard(selectedCardEntry.item.id, null)}
                title="恢复卡片默认宽度（248px）"
                className="press inline-flex h-6 items-center rounded-lg px-1.5 font-mono text-[10.5px] text-ink-500 hover:bg-paper-deep hover:text-ink-900"
              >
                1:1
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => actions.openEditor(selectedCardEntry.card.id, 'peek')}
              title="在右侧伴随栏打开编辑 (Enter / Space)"
              className="press inline-flex h-6 items-center rounded-lg px-1.5 text-ink-600 hover:bg-paper-deep hover:text-ink-950"
            >
              <Icon name="columns" className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={focusSelection}
              title="居中聚焦这张卡片 (Shift+2)"
              className="press inline-flex h-6 items-center rounded-lg px-1.5 text-ink-600 hover:bg-paper-deep hover:text-ink-950"
            >
              <Icon name="target" className="h-3 w-3" />
            </button>
            {!boardLocked && !selectedCardEntry.item.locked ? (
              <button
                type="button"
                onClick={() => {
                  actions.unmountViewItem(selectedCardEntry.item.id);
                  actions.setActiveBoardItem(null);
                }}
                title="移出白板，保留主库原卡 (Delete)"
                className="press inline-flex h-6 items-center rounded-lg px-1.5 text-rose-600 hover:bg-rose-50"
              >
                <Icon name="close" className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        ) : null}

        {/* 右下角垂直叠层：小地图 + 白板四级语义缩放粒度条 + 标准缩放控件（零与中央工具坞碰撞） */}
        <div
          data-board-chrome
          className="pointer-events-none absolute bottom-2 left-2 z-[4] flex flex-col items-start gap-1.5 @[520px]:left-auto @[520px]:right-2 @[520px]:items-end"
        >
          {minimapOpen && canvasSize.width >= 520 ? (
            <div className="pointer-events-auto hidden @[520px]:block">
              <BoardMinimap
                sections={sections.map((g) => ({
                  id: g.section.id,
                  bounds: g.bounds,
                  color: g.section.color,
                }))}
                cards={boardItems
                  .filter((e) => !hiddenBoardCardItemIds.has(e.item.id))
                  .map((e) => {
                    const pos = displayPosition(e.item);
                    return {
                      id: e.item.id,
                      x: pos.x,
                      y: pos.y,
                      width: widthOf(e.item),
                      height: heightOf(e.item.id),
                      color: e.item.cardColor,
                      selected:
                        state.ui.activeBoardItemId === e.item.id ||
                        state.ui.selectedCardIds.includes(e.card.id),
                    };
                  })}
                textNodes={activeView.config?.boardTextNodes ?? []}
                camera={camera}
                viewport={canvasSize}
                onNavigate={(nextX, nextY) => {
                  cancelCameraAnimation();
                  setCamera((prev) => ({ ...prev, x: nextX, y: nextY }));
                }}
              />
            </div>
          ) : null}

          {/* 白板语义缩放四级粒度条（鸟瞰 / 纲要 / 摘要 / 全文 + 一键开关） */}
          <div
            data-board-semantic-zoom-bar="true"
            data-board-zoom-tier={boardZoomTier}
            className="pointer-events-auto hidden items-center gap-0.5 rounded-xl border border-line bg-surface/95 p-0.5 shadow-card backdrop-blur @[520px]:flex"
            aria-label={t('白板语义缩放层级', 'Board Semantic Zoom Granularity')}
          >
            <button
              type="button"
              onClick={toggleSemanticZoom}
              aria-pressed={semanticZoomEnabled}
              title={
                semanticZoomEnabled
                  ? t('语义缩放已开启（点击切回普通几何缩放）', 'Semantic Zoom ON (click for geometric zoom)')
                  : t('语义缩放已关闭（点击开启按缩放切换层级）', 'Semantic Zoom OFF (click to enable)')
              }
              className={cn(
                'press inline-flex h-6 items-center gap-1 rounded-lg px-1.5 text-[10.5px] font-medium transition-colors',
                semanticZoomEnabled
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-ink-400 hover:bg-paper-deep hover:text-ink-700',
              )}
            >
              <Icon name="layers" className="h-3 w-3" />
              <span className="hidden @[740px]:inline">{t('分层', 'LOD')}</span>
            </button>
            {semanticZoomEnabled ? (
              <>
                <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
                {([1, 2, 3, 4] as const).map((tier) => {
                  const active = boardZoomTier === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      data-board-tier-btn={tier}
                      aria-pressed={active}
                      onClick={() => snapToZoomTier(tier)}
                      title={t(BOARD_TIER_LABELS[tier].titleZh, BOARD_TIER_LABELS[tier].titleEn)}
                      className={cn(
                        'press h-6 rounded-lg px-2 text-[10.5px] font-medium transition-colors',
                        active
                          ? 'bg-ink-900 text-surface shadow-hairline'
                          : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
                      )}
                    >
                      {t(BOARD_TIER_LABELS[tier].shortZh, BOARD_TIER_LABELS[tier].shortEn)}
                    </button>
                  );
                })}
              </>
            ) : null}
          </div>

          {/* 缩放控件：− / 百分比 / + / 适配全图 / 小地图 */}
          <div
            className="pointer-events-auto flex items-center gap-0.5 rounded-xl border border-line bg-surface/95 p-0.5 shadow-card backdrop-blur"
            aria-label={t('画布缩放', 'Canvas Zoom')}
          >
            <button
              type="button"
              aria-label={t('缩小画布', 'Zoom out')}
              title={t('缩小', 'Zoom out')}
              disabled={camera.zoom <= MIN_ZOOM}
              onClick={() => zoomBy(-ZOOM_STEP)}
              className={ZOOM_BUTTON}
            >
              −
            </button>
            <button
              type="button"
              onClick={resetZoom100}
              aria-label={t('重置缩放至 100%', 'Reset zoom to 100%')}
              title={t('重置缩放至 100%', 'Reset zoom to 100%')}
              className="press min-w-[3rem] rounded-lg px-1 py-0.5 text-center font-mono text-micro tabular-nums text-ink-500 hover:bg-paper-deep hover:text-ink-900"
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              aria-label={t('放大画布', 'Zoom in')}
              title={t('放大', 'Zoom in')}
              disabled={camera.zoom >= MAX_ZOOM}
              onClick={() => zoomBy(ZOOM_STEP)}
              className={ZOOM_BUTTON}
            >
              +
            </button>
            <span className="mx-0.5 h-5 w-px bg-line" aria-hidden="true" />
            <button
              type="button"
              aria-label={t('重置并适配全图', 'Reset & Fit Overview')}
              title={t('重置 / 适配全图', 'Reset / Fit Overview')}
              onClick={showOverview}
              className={ZOOM_BUTTON}
            >
              <Icon name="expand" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-pressed={minimapOpen}
              aria-label={t('显示或隐藏画布小地图', 'Toggle Minimap')}
              title={minimapOpen ? t('隐藏小地图', 'Hide Minimap') : t('显示小地图', 'Show Minimap')}
              onClick={() => setMinimapOpen((v) => !v)}
              className={cn(
                ZOOM_BUTTON,
                'hidden @[520px]:grid',
                minimapOpen && 'bg-accent-50 text-accent-700',
              )}
            >
              <Icon name="board" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* v3.3：白板自由墨迹层（世界坐标矢量笔画 + 底部浮动工具条） */}
        <BoardInkLayer
          viewId={activeView.id}
          camera={camera}
          viewport={canvasSize}
          mode={inkMode}
          onModeChange={setInkMode}
        />

        {/* 手机拇指区：右下角一颗「＋ 放入卡片」主 FAB，上方「画笔」与「框选」。
            主动作在拇指能到的高度，而不是画布右上角。 */}
        <div
          data-board-chrome
          className="pointer-events-none absolute bottom-2 right-2 z-[4] flex flex-col items-end gap-2 @[520px]:hidden"
        >
          <button
            type="button"
            aria-pressed={inkMode !== 'off'}
            aria-label="自由手写画笔：在白板画布上直接手绘标注"
            onClick={() => {
              setMarqueeMode(false);
              setInkMode((prev) => (prev === 'off' ? 'pen' : 'off'));
            }}
            className={cn(
              'press pointer-events-auto grid h-9 w-9 place-items-center rounded-full border shadow-card backdrop-blur transition-colors',
              inkMode !== 'off'
                ? 'border-accent-300 bg-accent-50 text-accent-700'
                : 'border-line bg-surface/95 text-ink-500',
            )}
          >
            <Icon name="pen" className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-pressed={marqueeMode}
            aria-label="框选多选：开启后在空白画布拖出矩形选择卡片"
            onClick={() => {
              setInkMode('off');
              setMarqueeMode((previous) => !previous);
            }}
            className={cn(
              'press pointer-events-auto grid h-9 w-9 place-items-center rounded-full border shadow-card backdrop-blur transition-colors',
              marqueeMode
                ? 'border-accent-300 bg-accent-50 text-accent-700'
                : 'border-line bg-surface/95 text-ink-500',
            )}
          >
            <Icon name="target" className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={openShelf}
            aria-label="打开卡片仓，放入卡片到白板"
            className="press pointer-events-auto grid place-items-center rounded-full bg-accent-600 text-white shadow-float transition-colors hover:bg-accent-700"
            style={{ height: 52, width: 52 }}
          >
            <Icon name="plus" className="h-6 w-6" strokeWidth={2} />
          </button>
        </div>

        {/* 分区 ••• 菜单（屏幕坐标，浮在卡片之上）：重命名 / 改色 / 删除 */}
        {menuSection && menuPosition ? (
          <div
            data-board-chrome
            data-section-menu
            className="pointer-events-auto absolute z-[5] w-44 rounded-xl border border-line-strong bg-surface/95 p-1.5 shadow-float backdrop-blur"
            style={{ left: menuPosition.left, top: menuPosition.top }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            role="menu"
            aria-label={`分区「${menuSection.section.title}」操作菜单`}
          >
            <button
              type="button"
              role="menuitem"
              className={SECTION_MENU_ITEM}
              onClick={() => startSectionRename(menuSection.section)}
            >
              <Icon name="edit" className="h-3.5 w-3.5 opacity-70" />
              重命名
            </button>
            <div className="px-2 pb-1 pt-1.5 text-micro font-medium text-ink-400">分区颜色</div>
            <div className="flex items-center gap-1.5 px-2 pb-1">
              {SECTION_COLORS.map((color) => {
                const selected = (menuSection.section.color ?? DEFAULT_SECTION_COLOR) === color;
                return (
                  <button
                    key={color}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    aria-label={`改为${SECTION_COLOR_LABELS[color]}色`}
                    title={SECTION_COLOR_LABELS[color]}
                    onClick={() => {
                      actions.setBoardSectionColor(menuSection.section.id, color);
                      setMenuSectionId(null);
                    }}
                    className={cn(
                      'press grid h-6 w-6 place-items-center rounded-full ring-offset-1',
                      SECTION_THEMES[color].swatch,
                      selected && 'ring-2 ring-ink-900/70',
                    )}
                  >
                    {selected ? <Icon name="check" className="h-3 w-3 text-white" strokeWidth={3} /> : null}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              role="menuitem"
              className={SECTION_MENU_ITEM}
              onClick={() => {
                actions.setBoardSectionCollapsed(menuSection.section.id, !menuSection.section.collapsed);
                setMenuSectionId(null);
              }}
            >
              <Icon
                name={menuSection.section.collapsed ? 'chevronRight' : 'chevronDown'}
                className="h-3.5 w-3.5 opacity-70"
              />
              {menuSection.section.collapsed ? '展开分区' : '折叠分区'}
            </button>
            <button
              type="button"
              role="menuitem"
              className={SECTION_MENU_ITEM}
              onClick={() => {
                actions.setBoardSectionLocked(menuSection.section.id, !menuSection.section.locked);
                setMenuSectionId(null);
              }}
            >
              <Icon name={menuSection.section.locked ? 'unlock' : 'lock'} className="h-3.5 w-3.5 opacity-70" />
              {menuSection.section.locked ? '解锁分区' : '锁定分区'}
            </button>
            {!boardLocked && menuSection.depth + 1 < SECTION_MAX_DEPTH ? (
              <button
                type="button"
                role="menuitem"
                className={SECTION_MENU_ITEM}
                onClick={() =>
                  createSectionAt(
                    menuSection.bounds.x + SECTION_PADDING + 12,
                    menuSection.bounds.y + SECTION_HEADER_HEIGHT + SECTION_PADDING + 8,
                    menuSection.section.id,
                  )
                }
              >
                <Icon name="layers" className="h-3.5 w-3.5 opacity-70" />
                新建嵌套子分区
              </button>
            ) : null}
            {!boardLocked && !menuSection.section.locked && menuSection.depth > 0 ? (
              <button
                type="button"
                role="menuitem"
                className={SECTION_MENU_ITEM}
                onClick={() => {
                  actions.setBoardSectionParent(menuSection.section.id, null);
                  setMenuSectionId(null);
                }}
              >
                <Icon name="arrowUpRight" className="h-3.5 w-3.5 opacity-70" />
                移出父分区
              </button>
            ) : null}
            <div className="my-1 h-px bg-line-soft" />
            <button
              type="button"
              role="menuitem"
              disabled={boardLocked || Boolean(menuSection.section.locked)}
              className={cn(SECTION_MENU_ITEM_DANGER, 'disabled:pointer-events-none disabled:opacity-40')}
              onClick={() => {
                actions.deleteBoardSection(menuSection.section.id);
                setMenuSectionId(null);
                if (focusedSectionId === menuSection.section.id) setFocusedSectionId(null);
              }}
            >
              <Icon name="trash" className="h-3.5 w-3.5 opacity-80" />
              删除分区（卡片保留）
            </button>
          </div>
        ) : null}

        {/* Heptabase 风格：画布空白处右键上下文菜单（就地建卡 / 放入卡片 / 新建分区或嵌套子分区 / 适配全图 / 锁定） */}
        {canvasMenu ? (
          <div
            data-board-chrome
            data-canvas-menu
            role="menu"
            aria-label="白板画布菜单"
            style={{ left: canvasMenu.screenX, top: canvasMenu.screenY }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            className="pointer-events-auto absolute z-[6] w-52 animate-pop-in rounded-xl border border-line-strong bg-surface/95 p-1.5 shadow-float backdrop-blur"
          >
            {!boardLocked ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className={SECTION_MENU_ITEM}
                  onClick={() => {
                    actions.createBoardCardAt(
                      activeView.id,
                      Math.max(0, Math.round(canvasMenu.worldX - CARD_WIDTH / 2)),
                      Math.max(0, Math.round(canvasMenu.worldY - 36)),
                      canvasMenu.sectionId,
                    );
                    setCanvasMenu(null);
                  }}
                >
                  <Icon name="edit" className="h-3.5 w-3.5 opacity-70" />
                  <span className="flex-1">在此新建卡片</span>
                  <span className="font-mono text-[10px] text-ink-400">⌘双击</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={SECTION_MENU_ITEM}
                  onClick={() => {
                    actions.openCardShelf({ viewId: activeView.id, sectionId: canvasMenu.sectionId });
                    setCanvasMenu(null);
                  }}
                >
                  <Icon name="plus" className="h-3.5 w-3.5 opacity-70" />
                  <span className="flex-1">放入已有卡片…</span>
                  <span className="font-mono text-[10px] text-ink-400">双击</span>
                </button>
                {canvasMenu.sectionId && canvasMenu.canNestChildSection ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={SECTION_MENU_ITEM}
                    onClick={() =>
                      createSectionAt(canvasMenu.worldX, canvasMenu.worldY, canvasMenu.sectionId)
                    }
                  >
                    <Icon name="layers" className="h-3.5 w-3.5 opacity-70" />
                    <span className="flex-1 truncate">在「{canvasMenu.sectionTitle}」内建子分区</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    className={SECTION_MENU_ITEM}
                    onClick={() => createSectionAt(canvasMenu.worldX, canvasMenu.worldY, null)}
                  >
                    <Icon name="layers" className="h-3.5 w-3.5 opacity-70" />
                    <span className="flex-1">在此新建分区</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className={SECTION_MENU_ITEM}
                  onClick={() => {
                    actions.addBoardTextNode(activeView.id, {
                      kind: 'sticky',
                      text: '',
                      posX: canvasMenu.worldX,
                      posY: canvasMenu.worldY,
                      width: 204,
                      height: 128,
                      color: 'amber',
                    });
                    setCanvasMenu(null);
                  }}
                >
                  <Icon name="cards" className="h-3.5 w-3.5 opacity-70" />
                  <span className="flex-1">在此添加便签纸</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={SECTION_MENU_ITEM}
                  onClick={() => {
                    actions.addBoardTextNode(activeView.id, {
                      kind: 'text',
                      text: '画布标题 / 注释',
                      posX: canvasMenu.worldX,
                      posY: canvasMenu.worldY,
                      width: 220,
                      fontSize: 'lg',
                    });
                    setCanvasMenu(null);
                  }}
                >
                  <Icon name="edit" className="h-3.5 w-3.5 opacity-70" />
                  <span className="flex-1">在此添加文本标注</span>
                </button>
                <div className="my-1 h-px bg-line-soft" />
              </>
            ) : null}
            {!boardLocked && !isEmptyBoard ? (
              <button
                type="button"
                role="menuitem"
                className={SECTION_MENU_ITEM}
                onClick={() => runBoardOrganize()}
              >
                <Icon name="sparkle" className="h-3.5 w-3.5 text-accent-600" />
                <span className="flex-1">
                  一键整理（{BOARD_ORGANIZE_MODES.find((m) => m.id === organizeMode)?.labelZh ?? '轻度规整'}）
                </span>
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className={SECTION_MENU_ITEM}
              onClick={() => {
                showOverview();
                setCanvasMenu(null);
              }}
            >
              <Icon name="expand" className="h-3.5 w-3.5 opacity-70" />
              <span className="flex-1">适配全图</span>
              <span className="font-mono text-[10px] text-ink-400">⇧1</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={SECTION_MENU_ITEM}
              onClick={() => {
                actions.setBoardLocked(activeView.id, !boardLocked);
                setCanvasMenu(null);
              }}
            >
              <Icon name={boardLocked ? 'unlock' : 'lock'} className="h-3.5 w-3.5 opacity-70" />
              <span className="flex-1">{boardLocked ? '解锁白板布局' : '锁定白板布局'}</span>
              <span className="font-mono text-[10px] text-ink-400">L</span>
            </button>
          </div>
        ) : null}

        {/* 关系词编辑浮层：定位在连线中点附近，Enter 保存 / Esc 取消 / 样式配色箭头 / 删除连线 */}
        {editingEdge && editingGeometry ? (
          <EdgeLabelEditor
            key={editingEdge.id}
            edge={editingEdge}
            left={clamp(
              editingGeometry.mid.x,
              EDGE_EDITOR_WIDTH / 2 + 24,
              Math.max(EDGE_EDITOR_WIDTH / 2 + 24, canvasSize.width - EDGE_EDITOR_WIDTH / 2 - 24),
            )}
            top={clamp(editingGeometry.mid.y, 110, Math.max(110, canvasSize.height - 110))}
            onSubmit={(value) => actions.updateEdgeLabel(activeView.id, editingEdge.id, value)}
            onUpdateStyle={(patch) => actions.updateBoardEdgeStyle(activeView.id, editingEdge.id, patch)}
            onReverse={() => actions.reverseBoardEdge(activeView.id, editingEdge.id)}
            onCancel={actions.closeEdgeLabelEdit}
            onDelete={() => actions.removeBoardEdge(activeView.id, editingEdge.id)}
          />
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 关系词编辑浮层
// ---------------------------------------------------------------------------

interface EdgeLabelEditorProps {
  edge: BoardEdge;
  left: number;
  top: number;
  onSubmit: (value: string) => void;
  onUpdateStyle: (patch: {
    style?: BoardEdgeStyle;
    dashed?: boolean;
    arrow?: BoardEdgeArrow;
    color?: SectionColor | null;
  }) => void;
  onReverse: () => void;
  onCancel: () => void;
  onDelete: () => void;
}

/**
 * 连线关系词与样式浮层：支持曲线/直线/折线、实线/虚线、单向/双向/无箭头、5 色配色与关系词。
 */
function EdgeLabelEditor({
  edge,
  left,
  top,
  onSubmit,
  onUpdateStyle,
  onReverse,
  onCancel,
  onDelete,
}: EdgeLabelEditorProps) {
  const [value, setValue] = useState(edge.label ?? '');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, []);

  const currentStyle: BoardEdgeStyle = edge.style ?? 'curve';
  const currentArrow: BoardEdgeArrow = edge.arrow ?? 'end';

  return (
    <div
      data-board-chrome
      data-board-edge-editor
      className="pointer-events-auto absolute z-[5] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-surface/96 p-2.5 shadow-float backdrop-blur"
      style={{ left, top, width: EDGE_EDITOR_WIDTH + 60 }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <p className="px-1 pb-1 text-micro font-semibold text-ink-400">关系连线</p>
      <div className="flex items-center gap-1">
        <input
          ref={inputRef}
          value={value}
          maxLength={EDGE_LABEL_MAX_LENGTH}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              onSubmit(value);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
            }
          }}
          aria-label="连线关系词"
          placeholder="关系词，如「导致」「依赖」"
          className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-paper-deep px-2 text-caption text-ink-800 placeholder:text-ink-400 focus:border-accent-400 focus:bg-surface focus:outline-none"
        />
        <button
          type="button"
          onClick={onReverse}
          aria-label="反转连线方向"
          title="反转箭头方向"
          className="press grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-paper text-ink-600 hover:bg-paper-deep hover:text-ink-900"
        >
          <Icon name="refresh" className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          aria-label="删除这条关系线"
          title="删除关系线 (Delete)"
          className="press grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-rose-100 bg-rose-50 text-rose-600 hover:bg-rose-100"
        >
          <Icon name="trash" className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 线型 / 虚线 / 箭头 / 颜色 */}
      <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-line-soft pt-2">
        {(
          [
            { id: 'curve', label: '曲线' },
            { id: 'straight', label: '直线' },
            { id: 'elbow', label: '折线' },
          ] as const
        ).map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => onUpdateStyle({ style: s.id })}
            className={cn(
              'press rounded-md px-1.5 py-0.5 text-[11px] font-medium',
              currentStyle === s.id
                ? 'bg-ink-900 text-white'
                : 'bg-paper text-ink-600 hover:bg-paper-deep',
            )}
          >
            {s.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onUpdateStyle({ dashed: !edge.dashed })}
          className={cn(
            'press rounded-md px-1.5 py-0.5 text-[11px] font-medium',
            edge.dashed
              ? 'bg-accent-600 text-white'
              : 'bg-paper text-ink-600 hover:bg-paper-deep',
          )}
        >
          虚线
        </button>
        <span className="mx-0.5 h-3.5 w-px bg-line" />
        {(
          [
            { id: 'end', label: '→' },
            { id: 'both', label: '↔' },
            { id: 'none', label: '—' },
          ] as const
        ).map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => onUpdateStyle({ arrow: a.id })}
            className={cn(
              'press rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium',
              currentArrow === a.id
                ? 'bg-ink-900 text-white'
                : 'bg-paper text-ink-600 hover:bg-paper-deep',
            )}
          >
            {a.label}
          </button>
        ))}
      </div>

      <div className="mt-1.5 flex items-center justify-between px-0.5">
        <div className="flex items-center gap-1.5">
          {SECTION_COLORS.map((c) => {
            const active = edge.color === c;
            return (
              <button
                key={c}
                type="button"
                title={`${SECTION_COLOR_LABELS[c]}色连线（再点恢复默认）`}
                onClick={() => onUpdateStyle({ color: active ? null : c })}
                className={cn(
                  'h-4 w-4 rounded-full transition-transform hover:scale-110',
                  SECTION_THEMES[c].swatch,
                  active && 'ring-2 ring-ink-900/75 ring-offset-1',
                )}
              />
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => onSubmit(value)}
          className="press rounded-md px-2 py-0.5 text-micro font-semibold text-accent-700 hover:bg-accent-50"
        >
          保存
        </button>
      </div>
    </div>
  );
}