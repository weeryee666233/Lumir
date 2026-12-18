/**
 * 导图视图（完整 XMind 体验版）：
 *
 * 1. **XMind 样式二级菜单（`MindMapStylePanel`）**：
 *    - 「节点样式」Tab：节点颜色、节点形状（圆角/胶囊/矩形/下划线）、字号与粗斜删除线、
 *      轻量标记（★ / 1 / 2 / 3 / ! / ? / ✓）、应用于同级、重置样式；
 *    - 「画布样式」Tab：结构布局（思维导图/逻辑图/组织结构图）、5 套配色主题（含彩虹分支 / 极简线稿）、
 *      4 种连线形态（有机曲线/渐细树枝/直角折线/极简直线）、间距密度、画布背景。
 * 2. **卡片附件系统（第一性原理：地图与领土分离）**：
 *    - 节点内叠卡胶囊 `▤ N`；悬停即预览附件标题，点击或按 `Space` 打开锚定浮层；
 *    - 支持一键新建卡片并挂载、从卡片仓拖放/挂载、右侧 Side-Peek 精读、调序、取消挂载、拖出改挂。
 * 3. **完整 XMind 桌面功能**：
 *    - 专注下钻（只看某分支子树 + 左上角面包屑一键退回全图）；
 *    - 导图内搜索（`⌘/Ctrl+F`，按主题与附件卡名定位，自动展开被折叠的祖先节点）；
 *    - 复制/粘贴/克隆子树（`⌘/Ctrl+D` 复制分支，`⌘/Ctrl+C/V` 粘贴子树）；
 *    - 导出 / 复制为 Markdown 大纲；
 *    - 完整键盘漫游、双击/F2/打字原地编辑、滚轮平移、Ctrl+滚轮指针缩放、节点拖拽重组、右键菜单。
 */

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/app/store';
import { CARD_SHELF_DROP_EVENT, type CardShelfDropDetail } from '@/components/cards/CardShelf';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { Button, EmptyState, cn } from '@/components/ui';
import {
  buildChildrenIndex,
  edgePathForStyle,
  layoutMindmap,
  type LayoutNode,
  type LayoutResult,
} from '@/domain/layout';
import { cleanPreviewText } from '@/domain/richdoc';
import { selectRootViewNode, selectViewCards, selectViewNodes } from '@/domain/selectors';
import {
  cardLabel,
  mindmapLayoutOf,
  mindmapStyleOf,
  type Card,
  type MindmapBgPattern,
  type MindmapLayoutMode,
  type ViewCardItem,
  type ViewNodeItem,
  type WorkspaceView,
} from '@/domain/types';
import { writeClipboard } from '@/lib/clipboard';
import {
  MindMapStylePanel,
  NODE_SWATCH_DOT,
  renderNodeMarker,
  resolveCanvasSurface,
  resolveEdgeStroke,
  resolveEdgeStrokeWidth,
  resolveNodeFontClass,
  resolveNodeShape,
  resolveNodeSurfaceClass,
  resolveShapeRadiusClass,
  type CanvasSurfaceTheme,
  type StylePanelTab,
} from './MindMapStylePanel';
import { ViewIcon } from './ViewIcon';
import { usePinchZoom } from './usePinchZoom';

// ---------------------------------------------------------------------------
// 相机与交互参数
// ---------------------------------------------------------------------------

const MIN_SCALE = 0.35;
const MAX_SCALE = 2.0;
const SCALE_STEP = 0.2;
const PAN_THRESHOLD = 3;
const NODE_DRAG_THRESHOLD = 6;
const CARD_DRAG_THRESHOLD = 6;
const CENTER_MIN_GAP = 24;
const FIT_PADDING = 36;
const BOTTOM_CLEARANCE = 64;
const TOP_CLEARANCE = 60;
const CLICK_SUPPRESS_MS = 280;
const DROP_HIT_SLOP = 14;
const MIN_FOCUS_VISIBLE = 80;

type NodeCards = Array<{ item: ViewCardItem; card: Card }>;

interface Camera {
  x: number;
  y: number;
  scale: number;
}

interface PanSession {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  active: boolean;
}

type NodeDropZone = 'inside' | 'before' | 'after';

interface NodeDragSession {
  pointerId: number;
  nodeId: string;
  title: string;
  depth: number;
  subtreeIds: Set<string>;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  origWidth: number;
  origHeight: number;
  origSide: 'center' | 'left' | 'right' | undefined;
  active: boolean;
}

interface NodeDragVisual {
  nodeId: string;
  title: string;
  subtreeIds: Set<string>;
  clientX: number;
  clientY: number;
  worldDx: number;
  worldDy: number;
  isFreeMove: boolean;
  targetNodeId: string | null;
  zone: NodeDropZone | null;
}

interface CanvasContextMenuState {
  x: number;
  y: number;
}

interface CardAttachDragSession {
  pointerId: number;
  itemId: string;
  fromNodeId: string;
  cardTitle: string;
  startX: number;
  startY: number;
  active: boolean;
}

interface CardAttachDragVisual {
  itemId: string;
  cardTitle: string;
  clientX: number;
  clientY: number;
  targetNodeId: string | null;
}

interface ContextMenuState {
  nodeId: string;
  x: number;
  y: number;
}

interface HoverAttachPreview {
  nodeId: string;
  left: number;
  top: number;
}

const INITIAL_CAMERA: Camera = { x: 0, y: 0, scale: 1 };

// ---------------------------------------------------------------------------
// 辅助函数
// ---------------------------------------------------------------------------

function nodeBadgeClass(
  depth: number,
  isMinimalRoot: boolean,
  isOpen: boolean,
  isDarkCanvas: boolean,
): string {
  if (depth === 0 && !isMinimalRoot) {
    return isOpen ? 'bg-white text-ink-900' : 'bg-white/20 text-white hover:bg-white/30';
  }
  if (isOpen) return 'bg-accent-600 text-white';
  if (isDarkCanvas) {
    return 'bg-white/10 text-slate-200 hover:bg-indigo-500/30 hover:text-white';
  }
  return 'bg-black/[0.06] text-ink-600 hover:bg-accent-50 hover:text-accent-700';
}

function fitCamera(
  viewportWidth: number,
  viewportHeight: number,
  layoutWidth: number,
  layoutHeight: number,
): Camera {
  const availableWidth = Math.max(1, viewportWidth - FIT_PADDING * 2);
  const availableHeight = Math.max(
    1,
    viewportHeight - TOP_CLEARANCE - BOTTOM_CLEARANCE - FIT_PADDING,
  );
  const scale = Math.min(
    1,
    Math.max(
      MIN_SCALE,
      Math.min(
        availableWidth / Math.max(1, layoutWidth),
        availableHeight / Math.max(1, layoutHeight),
      ),
    ),
  );
  const rounded = Math.round(scale * 100) / 100;
  return {
    x: Math.max(CENTER_MIN_GAP, (viewportWidth - layoutWidth * rounded) / 2),
    y:
      TOP_CLEARANCE +
      Math.max(
        CENTER_MIN_GAP,
        (viewportHeight - TOP_CLEARANCE - BOTTOM_CLEARANCE - layoutHeight * rounded) / 2,
      ),
    scale: rounded,
  };
}

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(value * 100) / 100));
}

function cameraKey(x: number, y: number, scale: number): string {
  return `${Math.round(x)}:${Math.round(y)}:${Math.round(scale * 10) / 10}`;
}

function visibleCanvasSize(rect: DOMRect): { width: number; height: number } {
  let width = rect.width;
  let height = rect.height;
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
  for (const dialog of dialogs) {
    const box = dialog.getBoundingClientRect();
    if (box.width < 40 || box.height < 40) continue;
    const overlaps =
      box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top;
    if (!overlaps) continue;
    const fromRight = box.left - rect.left;
    const fromTop = box.top - rect.top;
    if (fromRight > rect.width * 0.15 && box.width >= rect.width * 0.25) {
      width = Math.min(width, Math.max(0, fromRight));
      continue;
    }
    if (fromTop > rect.height * 0.15 && box.height >= rect.height * 0.25) {
      height = Math.min(height, Math.max(0, fromTop));
      continue;
    }
    return { width: 0, height: 0 };
  }
  return { width, height };
}

function hitNodeAt(
  layout: LayoutResult,
  worldX: number,
  worldY: number,
  slop: number,
): string | null {
  for (const item of layout.nodes) {
    if (
      worldX >= item.x - slop &&
      worldX <= item.x + item.width + slop &&
      worldY >= item.y - slop &&
      worldY <= item.y + item.height + slop
    ) {
      return item.node.id;
    }
  }
  return null;
}

function collectSubtreeIds(
  nodes: readonly { id: string; parentItemId: string | null }[],
  rootId: string,
): Set<string> {
  const childrenMap = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parentItemId) continue;
    const list = childrenMap.get(node.parentItemId);
    if (list) list.push(node.id);
    else childrenMap.set(node.parentItemId, [node.id]);
  }
  const set = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (set.has(cur)) continue;
    set.add(cur);
    for (const childId of childrenMap.get(cur) ?? []) stack.push(childId);
  }
  return set;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.closest('[contenteditable="true"], .bn-editor, .ProseMirror')) return true;
  return false;
}

function cardBriefSummary(card: Card): string {
  if (card.cardType === 'interactive') {
    if (card.payload.widgetType === 'vram_calculator') return '显存与算力测算卡';
    if (card.payload.widgetType === 'flashcard_deck') return '主动回忆抽认卡组';
    if (card.payload.widgetType === 'weighted_matrix') return '多维评估矩阵卡';
    if (card.payload.widgetType === 'formula_calculator') return '公式计算器卡';
    return '方案对比交互卡';
  }
  const lines = card.payload.text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return cleanPreviewText(lines.slice(1).join('\n')).slice(0, 90);
}

/** 根据画布背景设置与深浅主题生成背景色与纹理内联样式。 */
function canvasBgStyle(
  pattern: MindmapBgPattern,
  surface: CanvasSurfaceTheme,
  camera: Camera,
): CSSProperties {
  const step = Math.max(10, 22 * camera.scale);
  const base: CSSProperties = { backgroundColor: surface.bgHex };
  if (pattern === 'plain') return base;
  if (pattern === 'grid') {
    return {
      ...base,
      backgroundImage: `linear-gradient(to right, ${surface.gridColor} 1px, transparent 1px), linear-gradient(to bottom, ${surface.gridColor} 1px, transparent 1px)`,
      backgroundPosition: `${camera.x}px ${camera.y}px`,
      backgroundSize: `${step}px ${step}px`,
    };
  }
  return {
    ...base,
    backgroundImage: `radial-gradient(${surface.dotColor} 1px, transparent 1px)`,
    backgroundPosition: `${camera.x}px ${camera.y}px`,
    backgroundSize: `${step}px ${step}px`,
  };
}

/** 把导图树转为清晰缩进的 Markdown 大纲（含挂载卡片标题）。 */
function mindmapToMarkdown(
  nodes: readonly ViewNodeItem[],
  cardsByNode: ReadonlyMap<string, NodeCards>,
  rootId: string | null,
): string {
  if (nodes.length === 0) return '';
  const childrenIndex = buildChildrenIndex(nodes);
  const startNode =
    (rootId ? nodes.find((n) => n.id === rootId) : undefined) ??
    nodes.find((n) => n.parentItemId === null) ??
    nodes[0];
  if (!startNode) return '';

  const lines: string[] = [];
  const visited = new Set<string>();

  const walk = (node: ViewNodeItem, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const attached = cardsByNode.get(node.id) ?? [];
    if (depth === 0) {
      lines.push(`# ${node.title}`);
    } else if (depth === 1) {
      lines.push(`\n## ${node.title}`);
    } else {
      const indent = '  '.repeat(depth - 2);
      lines.push(`${indent}- ${node.title}`);
    }
    if (attached.length > 0) {
      const cardIndent = depth <= 1 ? '  ' : '  '.repeat(depth - 1);
      for (const entry of attached) {
        lines.push(`${cardIndent}- 📎 ${cardLabel(entry.card)}`);
      }
    }
    for (const child of childrenIndex.get(node.id) ?? []) {
      walk(child, depth + 1);
    }
  };

  walk(startNode, 0);
  return lines.join('\n').trim() + '\n';
}

// ---------------------------------------------------------------------------
// MindMapView
// ---------------------------------------------------------------------------

export interface MindMapViewProps {
  activeView: WorkspaceView;
  viewActionsSlot?: ReactNode;
}

export function MindMapView({ activeView, viewActionsSlot }: MindMapViewProps) {
  const { state, actions, view } = useApp();
  const selectedNodeId = view.selectedNodeId;
  const selectedNode = view.selectedNode;
  const peekOpen = Boolean(state.ui.editorCardId && state.ui.editorMode === 'peek');
  const layoutMode: MindmapLayoutMode = mindmapLayoutOf(activeView);
  const styleConfig = useMemo(() => mindmapStyleOf(activeView), [activeView]);
  const appThemeMode = state.db.prefs.themeMode ?? 'light';
  const appIsDark = useMemo(() => {
    if (appThemeMode === 'dark') return true;
    if (appThemeMode === 'system' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  }, [appThemeMode]);
  const canvasSurface = useMemo(
    () => resolveCanvasSurface(styleConfig, appIsDark),
    [styleConfig, appIsDark],
  );

  const allNodes = useMemo(() => selectViewNodes(state.db, activeView.id), [state.db, activeView.id]);
  const realRootNode = useMemo(
    () => selectRootViewNode(state.db, activeView.id),
    [state.db, activeView.id],
  );
  const viewCards = useMemo(
    () => selectViewCards(state.db, activeView.id),
    [state.db, activeView.id],
  );

  // 专注下钻分支（Drill-Down）：null = 全图；设为某分支 id 时将其作为临时中心渲染
  const [focusBranchId, setFocusBranchId] = useState<string | null>(null);

  const effectiveFocusId = useMemo(() => {
    if (!focusBranchId) return null;
    const exists = allNodes.find((n) => n.id === focusBranchId && n.parentItemId !== null);
    return exists ? exists.id : null;
  }, [allNodes, focusBranchId]);

  // 专注面包屑路径
  const focusBreadcrumb = useMemo(() => {
    if (!effectiveFocusId) return [];
    const byId = new Map(allNodes.map((n) => [n.id, n]));
    const chain: ViewNodeItem[] = [];
    let cur: ViewNodeItem | undefined = byId.get(effectiveFocusId);
    const guard = new Set<string>();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentItemId ? byId.get(cur.parentItemId) : undefined;
    }
    return chain;
  }, [allNodes, effectiveFocusId]);

  // 传给布局引擎的节点集合（专注下钻时只排该子树，且把专注节点视为根）
  const visibleNodes = useMemo(() => {
    if (!effectiveFocusId) return allNodes;
    const subtree = collectSubtreeIds(allNodes, effectiveFocusId);
    return allNodes
      .filter((n) => subtree.has(n.id))
      .map((n) =>
        n.id === effectiveFocusId ? { ...n, parentItemId: null, isCollapsed: false } : n,
      );
  }, [allNodes, effectiveFocusId]);

  const activeRootNode = useMemo(
    () =>
      effectiveFocusId
        ? (allNodes.find((n) => n.id === effectiveFocusId) ?? realRootNode)
        : realRootNode,
    [allNodes, effectiveFocusId, realRootNode],
  );

  // 每个节点挂载的附件卡片 + 计数
  const cardsByNode = useMemo(() => {
    const grouped = new Map<string, NodeCards>();
    for (const entry of viewCards) {
      const parentId = entry.item.parentItemId;
      if (!parentId) continue;
      const bucket = grouped.get(parentId);
      if (bucket) bucket.push(entry);
      else grouped.set(parentId, [entry]);
    }
    return grouped;
  }, [viewCards]);

  const cardCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [nodeId, entries] of cardsByNode) counts.set(nodeId, entries.length);
    return counts;
  }, [cardsByNode]);

  // XMind 布局计算（支持六态结构 + 密度 + 全局字号 + 自由分支偏移 + 自动编号）
  const layout = useMemo(
    () =>
      layoutMindmap(visibleNodes, {
        cardCounts,
        mode: layoutMode,
        density: styleConfig.density,
        defaultFontSize: styleConfig.fontSize,
        freeBranchLayout: styleConfig.freeBranchLayout,
        autoNumbering: styleConfig.autoNumbering,
      }),
    [
      visibleNodes,
      cardCounts,
      layoutMode,
      styleConfig.density,
      styleConfig.fontSize,
      styleConfig.freeBranchLayout,
      styleConfig.autoNumbering,
    ],
  );

  const customStyledNodeCount = useMemo(
    () =>
      allNodes.filter(
        (n) =>
          n.color !== undefined ||
          n.shape !== undefined ||
          n.fontSize !== undefined ||
          n.bold !== undefined ||
          n.italic !== undefined ||
          n.strike !== undefined,
      ).length,
    [allNodes],
  );

  const freePositionedNodeCount = useMemo(
    () => allNodes.filter((n) => n.parentItemId !== null && (n.freeOffset || n.freeSide)).length,
    [allNodes],
  );

  const layoutNodeMap = useMemo(() => {
    const map = new Map<string, LayoutNode>();
    for (const item of layout.nodes) map.set(item.node.id, item);
    return map;
  }, [layout.nodes]);

  const childrenMap = useMemo(() => {
    const map = new Map<string, LayoutNode[]>();
    for (const item of layout.nodes) {
      const pid = item.node.parentItemId;
      if (!pid) continue;
      const list = map.get(pid);
      if (list) list.push(item);
      else map.set(pid, [item]);
    }
    return map;
  }, [layout.nodes]);

  const hasAnyCollapsible = useMemo(() => {
    const parentIds = new Set(allNodes.map((n) => n.parentItemId).filter(Boolean));
    return allNodes.some((n) => n.parentItemId !== null && parentIds.has(n.id));
  }, [allNodes]);
  const hasAnyCollapsed = useMemo(
    () => allNodes.some((n) => n.parentItemId !== null && Boolean(n.isCollapsed)),
    [allNodes],
  );

  // 相机状态
  const [camera, setCamera] = useState<Camera>(INITIAL_CAMERA);
  const [animateCamera, setAnimateCamera] = useState(false);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const panRef = useRef<PanSession | null>(null);
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const pinchCameraRef = useRef<{ x: number; y: number; scale: number; centerX: number; centerY: number } | null>(
    null,
  );
  const centeredViewRef = useRef<string | null>(null);
  const prevLayoutKeyRef = useRef(`${layoutMode}:${effectiveFocusId ?? ''}`);
  const savedCameraRef = useRef<string>('');

  // 原地编辑
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const editComposingRef = useRef(false);
  const editSkipBlurRef = useRef(false);
  const editSelectAllRef = useRef(true);

  // XMind 样式二级面板
  const [stylePanelOpen, setStylePanelOpen] = useState(false);
  const [stylePanelTab, setStylePanelTab] = useState<StylePanelTab>('canvas');

  // 导图内搜索（Ctrl/⌘ + F）
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // 节点内部剪贴板（支持 ⌘C / ⌘V 复制粘贴分支子树）
  const copiedNodeIdRef = useRef<string | null>(null);

  // 附件浮层 & 悬停轻预览
  const [attachmentNodeId, setAttachmentNodeId] = useState<string | null>(null);
  const attachmentPopoverRef = useRef<HTMLDivElement | null>(null);
  const [hoverAttach, setHoverAttach] = useState<HoverAttachPreview | null>(null);

  // 右键菜单（节点 / 画布空白）& 更多下拉 & 快捷键提示 & 小地图
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [canvasContextMenu, setCanvasContextMenu] = useState<CanvasContextMenuState | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [minimapOpen, setMinimapOpen] = useState(false);
  const pendingRootPinRef = useRef<{ rootId: string; prevX: number; prevY: number } | null>(null);

  // 拖放状态
  const [dropTargetNodeId, setDropTargetNodeId] = useState<string | null>(null);
  const nodeDragRef = useRef<NodeDragSession | null>(null);
  const [nodeDrag, setNodeDrag] = useState<NodeDragVisual | null>(null);
  const cardDragRef = useRef<CardAttachDragSession | null>(null);
  const [cardDrag, setCardDrag] = useState<CardAttachDragVisual | null>(null);

  // 搜索命中计算（同时匹配节点标题和挂载卡片标题）
  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const results: string[] = [];
    for (const node of allNodes) {
      if (node.title.toLowerCase().includes(q)) {
        results.push(node.id);
        continue;
      }
      const attached = cardsByNode.get(node.id);
      if (attached?.some((e) => cardLabel(e.card).toLowerCase().includes(q))) {
        results.push(node.id);
      }
    }
    return results;
  }, [allNodes, cardsByNode, searchQuery]);

  const searchMatchSet = useMemo(() => new Set(searchMatches), [searchMatches]);

  // 切换视图时重置局部浮层
  useEffect(() => {
    setEditingNodeId(null);
    setAttachmentNodeId(null);
    setHoverAttach(null);
    setContextMenu(null);
    setCanvasContextMenu(null);
    setMoreMenuOpen(false);
    setShortcutsOpen(false);
    setSearchOpen(false);
    setSearchQuery('');
    setFocusBranchId(null);
  }, [activeView.id]);

  // 自由分支落位引起包围盒平移时，补偿相机位移，保持中心主题在屏幕上纹丝不动
  useLayoutEffect(() => {
    const pin = pendingRootPinRef.current;
    if (!pin) return;
    pendingRootPinRef.current = null;
    const rootNow = layout.nodes.find((item) => item.node.id === pin.rootId);
    if (!rootNow) return;
    const dx = rootNow.x - pin.prevX;
    const dy = rootNow.y - pin.prevY;
    if (dx === 0 && dy === 0) return;
    setAnimateCamera(false);
    setCamera((prev) => ({
      ...prev,
      x: prev.x - dx * prev.scale,
      y: prev.y - dy * prev.scale,
    }));
  }, [layout]);

  useEffect(() => {
    if (attachmentNodeId && !allNodes.some((n) => n.id === attachmentNodeId)) {
      setAttachmentNodeId(null);
    }
    if (editingNodeId && !allNodes.some((n) => n.id === editingNodeId)) {
      setEditingNodeId(null);
    }
  }, [allNodes, attachmentNodeId, editingNodeId]);

  useEffect(() => {
    if (!editingNodeId) return;
    const input = editInputRef.current;
    if (!input) return;
    input.focus();
    if (editSelectAllRef.current) input.select();
    else {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    }
  }, [editingNodeId]);

  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 0);
    }
  }, [searchOpen]);

  // 测量画布可视尺寸
  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const measure = () =>
      setViewport((prev) =>
        prev.width === element.clientWidth && prev.height === element.clientHeight
          ? prev
          : { width: element.clientWidth, height: element.clientHeight },
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 初始进入恢复视口 / 适配全图
  useEffect(() => {
    if (layout.nodes.length === 0) {
      if (centeredViewRef.current !== activeView.id) {
        centeredViewRef.current = null;
        setAnimateCamera(false);
        setCamera(INITIAL_CAMERA);
      }
      return;
    }
    if (viewport.width === 0 || viewport.height === 0) return;
    if (centeredViewRef.current === activeView.id) return;
    centeredViewRef.current = activeView.id;
    const stored = activeView.config?.viewport;
    if (
      stored &&
      Number.isFinite(stored.x) &&
      Number.isFinite(stored.y) &&
      Number.isFinite(stored.zoom) &&
      stored.zoom > 0
    ) {
      savedCameraRef.current = cameraKey(stored.x, stored.y, clampScale(stored.zoom));
      setAnimateCamera(false);
      setCamera({
        x: stored.x,
        y: stored.y,
        scale: clampScale(stored.zoom),
      });
      return;
    }
    setAnimateCamera(false);
    setCamera(fitCamera(viewport.width, viewport.height, layout.width, layout.height));
  }, [activeView.id, activeView.config?.viewport, viewport.width, viewport.height, layout]);

  // 切换布局结构或进入/退出专注下钻时平滑居中
  useEffect(() => {
    const key = `${layoutMode}:${effectiveFocusId ?? ''}`;
    if (prevLayoutKeyRef.current === key) return;
    prevLayoutKeyRef.current = key;
    if (viewport.width === 0 || viewport.height === 0 || layout.nodes.length === 0) return;
    setAnimateCamera(true);
    setCamera(fitCamera(viewport.width, viewport.height, layout.width, layout.height));
  }, [layoutMode, effectiveFocusId, layout.width, layout.height, layout.nodes.length, viewport.width, viewport.height]);

  // 视口持久化
  useEffect(() => {
    if (viewport.width === 0 || viewport.height === 0 || effectiveFocusId) return;
    const next = cameraKey(camera.x, camera.y, camera.scale);
    if (savedCameraRef.current === next) return;
    const timer = window.setTimeout(() => {
      savedCameraRef.current = next;
      actions.saveViewport(activeView.id, {
        x: Math.round(camera.x),
        y: Math.round(camera.y),
        zoom: camera.scale,
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [actions, activeView.id, camera, effectiveFocusId, viewport.width, viewport.height]);

  // 把指定节点居中送入视野
  const centerOnNode = useCallback(
    (nodeId: string) => {
      const target = layoutRef.current.nodes.find((item) => item.node.id === nodeId);
      if (!target || viewport.width === 0 || viewport.height === 0) return;
      const canvas = canvasRef.current;
      const visible =
        peekOpen && canvas
          ? visibleCanvasSize(canvas.getBoundingClientRect())
          : { width: viewport.width, height: viewport.height };
      const w = visible.width >= MIN_FOCUS_VISIBLE ? visible.width : viewport.width;
      const h = visible.height >= MIN_FOCUS_VISIBLE ? visible.height : viewport.height;
      setAnimateCamera(true);
      setCamera((prev) => ({
        ...prev,
        x: w / 2 - (target.x + target.width / 2) * prev.scale,
        y: h / 2 - (target.y + target.height / 2) * prev.scale,
      }));
    },
    [peekOpen, viewport.height, viewport.width],
  );

  // 选中节点完全不可见时平移入视野
  useEffect(() => {
    if (!selectedNodeId || draggingRef.current) return;
    if (viewport.width === 0 || viewport.height === 0) return;
    const target = layout.nodes.find((item) => item.node.id === selectedNodeId);
    if (!target) return;
    const canvas = canvasRef.current;
    const visible =
      peekOpen && canvas
        ? visibleCanvasSize(canvas.getBoundingClientRect())
        : { width: viewport.width, height: viewport.height };
    if (visible.width < MIN_FOCUS_VISIBLE || visible.height < MIN_FOCUS_VISIBLE) return;
    setCamera((prev) => {
      const left = prev.x + target.x * prev.scale;
      const top = prev.y + target.y * prev.scale;
      const right = left + target.width * prev.scale;
      const bottom = top + target.height * prev.scale;
      const margin = 24;
      const outside =
        right <= margin ||
        left >= visible.width - margin ||
        bottom <= margin ||
        top >= visible.height - margin;
      if (!outside) return prev;
      setAnimateCamera(true);
      return {
        ...prev,
        x: visible.width / 2 - (target.x + target.width / 2) * prev.scale,
        y: visible.height / 2 - (target.y + target.height / 2) * prev.scale,
      };
    });
  }, [selectedNodeId, peekOpen, state.ui.editorCardId, layout, viewport.width, viewport.height]);

  // 搜索跳转：选中匹配节点、若在折叠分支中则自动展开祖先并退出不相关的专注态
  const jumpToSearchMatch = useCallback(
    (rawIndex: number) => {
      if (searchMatches.length === 0) return;
      const idx = ((rawIndex % searchMatches.length) + searchMatches.length) % searchMatches.length;
      setSearchIndex(idx);
      const targetId = searchMatches[idx]!;
      // 若命中节点不在当前专注子树中，退回全图
      if (effectiveFocusId && !collectSubtreeIds(allNodes, effectiveFocusId).has(targetId)) {
        setFocusBranchId(null);
      }
      // 展开路径上所有折叠的祖先节点
      const byId = new Map(allNodes.map((n) => [n.id, n]));
      let cursor = byId.get(targetId)?.parentItemId ?? null;
      const guard = new Set<string>();
      while (cursor && !guard.has(cursor)) {
        guard.add(cursor);
        const anc = byId.get(cursor);
        if (anc?.isCollapsed) actions.toggleViewNodeCollapse(anc.id);
        cursor = anc?.parentItemId ?? null;
      }
      actions.selectViewNode(targetId);
      window.setTimeout(() => centerOnNode(targetId), 30);
    },
    [actions, allNodes, centerOnNode, effectiveFocusId, searchMatches],
  );

  // -------------------------------------------------------------------------
  // 原地编辑 helpers
  // -------------------------------------------------------------------------

  const startInlineEdit = useCallback(
    (nodeId: string, initialText?: string) => {
      const node = allNodes.find((n) => n.id === nodeId);
      if (!node) return;
      editSkipBlurRef.current = false;
      editSelectAllRef.current = initialText === undefined;
      setAttachmentNodeId(null);
      setHoverAttach(null);
      setContextMenu(null);
      setEditingNodeId(nodeId);
      setEditingDraft(initialText ?? node.title);
    },
    [allNodes],
  );

  const commitInlineEdit = useCallback(() => {
    if (!editingNodeId) return;
    const targetId = editingNodeId;
    const trimmed = editingDraft.trim();
    setEditingNodeId(null);
    if (trimmed) {
      actions.renameViewNode(targetId, trimmed, { silent: true });
    }
  }, [actions, editingDraft, editingNodeId]);

  const cancelInlineEdit = useCallback(() => {
    editSkipBlurRef.current = true;
    setEditingNodeId(null);
  }, []);

  const createChildAndEdit = useCallback(
    (parentId: string) => {
      const createdId = actions.addViewNode(parentId, { openRenameSheet: false, title: '新主题' });
      if (!createdId) return;
      editSkipBlurRef.current = false;
      editSelectAllRef.current = true;
      setAttachmentNodeId(null);
      setHoverAttach(null);
      setContextMenu(null);
      setEditingNodeId(createdId);
      setEditingDraft('新主题');
    },
    [actions],
  );

  const createSiblingAndEdit = useCallback(
    (nodeId: string, position: 'after' | 'before' = 'after') => {
      const node = allNodes.find((n) => n.id === nodeId);
      if (!node) return;
      if (node.parentItemId === null || node.id === effectiveFocusId) {
        createChildAndEdit(node.id);
        return;
      }
      const createdId = actions.addSiblingViewNode(nodeId, {
        position,
        openRenameSheet: false,
        title: '新主题',
      });
      if (!createdId) return;
      editSkipBlurRef.current = false;
      editSelectAllRef.current = true;
      setAttachmentNodeId(null);
      setHoverAttach(null);
      setContextMenu(null);
      setEditingNodeId(createdId);
      setEditingDraft('新主题');
    },
    [actions, allNodes, createChildAndEdit, effectiveFocusId],
  );

  const openStylePanel = useCallback((tab: StylePanelTab) => {
    setContextMenu(null);
    setMoreMenuOpen(false);
    setAttachmentNodeId(null);
    setStylePanelTab(tab);
    setStylePanelOpen(true);
  }, []);

  const handleCopyMarkdownOutline = useCallback(async () => {
    setMoreMenuOpen(false);
    setContextMenu(null);
    const md = mindmapToMarkdown(allNodes, cardsByNode, effectiveFocusId ?? realRootNode?.id ?? null);
    if (!md) return;
    try {
      await writeClipboard(md);
      actions.issueToast('已复制导图 Markdown 大纲');
    } catch {
      actions.reportError('复制大纲失败，请检查剪贴板权限');
    }
  }, [actions, allNodes, cardsByNode, effectiveFocusId, realRootNode?.id]);

  // -------------------------------------------------------------------------
  // 滚轮平移 & Ctrl/⌘+滚轮指针锚点缩放
  // -------------------------------------------------------------------------

  const zoomAtPoint = useCallback((nextScaleRaw: number, clientX?: number, clientY?: number, animated = false) => {
    setAnimateCamera(animated);
    setCamera((prev) => {
      const scale = clampScale(nextScaleRaw);
      if (scale === prev.scale) return prev;
      const container = canvasRef.current;
      const rect = container?.getBoundingClientRect();
      const anchorScreenX =
        clientX !== undefined && rect ? clientX - rect.left : (rect?.width ?? 0) / 2;
      const anchorScreenY =
        clientY !== undefined && rect ? clientY - rect.top : (rect?.height ?? 0) / 2;
      const worldX = (anchorScreenX - prev.x) / prev.scale;
      const worldY = (anchorScreenY - prev.y) / prev.scale;
      return {
        scale,
        x: anchorScreenX - worldX * scale,
        y: anchorScreenY - worldY * scale,
      };
    });
  }, []);

  const resetView = useCallback(() => {
    centeredViewRef.current = activeView.id;
    setAnimateCamera(true);
    setCamera(fitCamera(viewport.width, viewport.height, layoutRef.current.width, layoutRef.current.height));
  }, [activeView.id, viewport.width, viewport.height]);

  const centerOnRootAt100 = useCallback(() => {
    const rootItem = layoutRef.current.nodes.find((item) => item.depth === 0);
    if (!rootItem || viewport.width === 0 || viewport.height === 0) return;
    setAnimateCamera(true);
    setCamera({
      scale: 1,
      x: viewport.width / 2 - (rootItem.x + rootItem.width / 2),
      y: viewport.height / 2 - (rootItem.y + rootItem.height / 2),
    });
  }, [viewport.height, viewport.width]);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-mindmap-popover-scroll]')) return;
      event.preventDefault();
      setContextMenu(null);
      setHoverAttach(null);
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * 0.0022);
        zoomAtPoint(cameraRef.current.scale * factor, event.clientX, event.clientY, false);
        return;
      }
      setAnimateCamera(false);
      setCamera((prev) => ({
        ...prev,
        x: prev.x - event.deltaX,
        y: prev.y - event.deltaY,
      }));
    };
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, [zoomAtPoint]);

  // -------------------------------------------------------------------------
  // XMind 全套键盘快捷键
  // -------------------------------------------------------------------------

  const navigateArrow = useCallback(
    (key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight') => {
      const currentId = selectedNodeId ?? activeRootNode?.id ?? null;
      if (!currentId) return;
      const current = layoutNodeMap.get(currentId);
      if (!current) return;

      const children = childrenMap.get(currentId) ?? [];
      const parentId = current.node.parentItemId;
      const siblings = parentId ? (childrenMap.get(parentId) ?? []) : [];
      const siblingIdx = siblings.findIndex((s) => s.node.id === currentId);

      if (layoutMode === 'tree') {
        if (key === 'ArrowRight') {
          if (children.length > 0) actions.selectViewNode(children[0]!.node.id);
          else if (current.hasChildren && current.node.isCollapsed) actions.toggleViewNodeCollapse(currentId);
          return;
        }
        if (key === 'ArrowLeft') {
          if (parentId) actions.selectViewNode(parentId);
          return;
        }
        const ordered = [...layout.nodes].sort((a, b) => a.y - b.y);
        const pos = ordered.findIndex((n) => n.node.id === currentId);
        const nextIdx = key === 'ArrowUp' ? pos - 1 : pos + 1;
        if (nextIdx >= 0 && nextIdx < ordered.length) {
          actions.selectViewNode(ordered[nextIdx]!.node.id);
        }
        return;
      }

      if (layoutMode === 'timeline' && current.depth <= 1) {
        if (current.depth === 0) {
          if ((key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') && children.length > 0) {
            actions.selectViewNode(children[0]!.node.id);
          }
          return;
        }
        if (key === 'ArrowLeft') {
          if (siblingIdx > 0) actions.selectViewNode(siblings[siblingIdx - 1]!.node.id);
          else if (parentId) actions.selectViewNode(parentId);
          return;
        }
        if (key === 'ArrowRight') {
          if (children.length > 0) actions.selectViewNode(children[0]!.node.id);
          else if (siblingIdx >= 0 && siblingIdx < siblings.length - 1) {
            actions.selectViewNode(siblings[siblingIdx + 1]!.node.id);
          }
          return;
        }
        if (key === 'ArrowUp' || key === 'ArrowDown') {
          if (parentId) actions.selectViewNode(parentId);
          return;
        }
      }

      if (layoutMode === 'org') {
        if (key === 'ArrowDown') {
          if (children.length > 0) actions.selectViewNode(children[Math.floor(children.length / 2)]!.node.id);
          return;
        }
        if (key === 'ArrowUp') {
          if (parentId) actions.selectViewNode(parentId);
          return;
        }
        if (key === 'ArrowLeft' && siblingIdx > 0) {
          actions.selectViewNode(siblings[siblingIdx - 1]!.node.id);
          return;
        }
        if (key === 'ArrowRight' && siblingIdx >= 0 && siblingIdx < siblings.length - 1) {
          actions.selectViewNode(siblings[siblingIdx + 1]!.node.id);
          return;
        }
        return;
      }

      if (current.depth === 0) {
        if (key === 'ArrowRight') {
          const rightOnes = children.filter((c) => c.side !== 'left');
          if (rightOnes.length > 0) actions.selectViewNode(rightOnes[Math.floor(rightOnes.length / 2)]!.node.id);
          return;
        }
        if (key === 'ArrowLeft') {
          const leftOnes = children.filter((c) => c.side === 'left');
          if (leftOnes.length > 0) actions.selectViewNode(leftOnes[Math.floor(leftOnes.length / 2)]!.node.id);
          return;
        }
        if (key === 'ArrowDown' && children.length > 0) {
          actions.selectViewNode(children[0]!.node.id);
        }
        return;
      }

      const isLeftSide = current.side === 'left';
      const towardChild = isLeftSide ? 'ArrowLeft' : 'ArrowRight';
      const towardParent = isLeftSide ? 'ArrowRight' : 'ArrowLeft';

      if (key === towardChild) {
        if (children.length > 0) {
          actions.selectViewNode(children[0]!.node.id);
        } else if (current.hasChildren && current.node.isCollapsed) {
          actions.toggleViewNodeCollapse(currentId);
        }
        return;
      }
      if (key === towardParent) {
        if (parentId) actions.selectViewNode(parentId);
        return;
      }

      if (key === 'ArrowUp' || key === 'ArrowDown') {
        const sameSideSiblings = siblings.filter((s) => s.side === current.side);
        const idx = sameSideSiblings.findIndex((s) => s.node.id === currentId);
        if (key === 'ArrowUp' && idx > 0) {
          actions.selectViewNode(sameSideSiblings[idx - 1]!.node.id);
          return;
        }
        if (key === 'ArrowDown' && idx >= 0 && idx < sameSideSiblings.length - 1) {
          actions.selectViewNode(sameSideSiblings[idx + 1]!.node.id);
          return;
        }
        const sameDepth = layout.nodes
          .filter((n) => n.depth === current.depth && n.side === current.side)
          .sort((a, b) => a.y - b.y);
        const pos = sameDepth.findIndex((n) => n.node.id === currentId);
        const nextIdx = key === 'ArrowUp' ? pos - 1 : pos + 1;
        if (nextIdx >= 0 && nextIdx < sameDepth.length) {
          actions.selectViewNode(sameDepth[nextIdx]!.node.id);
        }
      }
    },
    [actions, activeRootNode?.id, childrenMap, layout.nodes, layoutMode, layoutNodeMap, selectedNodeId],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (editingNodeId) return;
      if (
        state.ui.searchOpen ||
        state.ui.captureSheetOpen ||
        state.ui.settingsOpen ||
        state.ui.share ||
        state.ui.folderSheet ||
        state.ui.renamingItemId ||
        (state.ui.editorCardId && state.ui.editorMode === 'full')
      ) {
        return;
      }

      const meta = event.metaKey || event.ctrlKey;
      const lower = event.key.toLowerCase();

      // Ctrl/⌘ + F：打开导图内节点搜索（哪怕搜索框已开，也重新聚焦）
      if (meta && !event.shiftKey && lower === 'f') {
        event.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 0);
        return;
      }

      if (isEditableTarget(event.target)) return;

      const activeId = selectedNodeId ?? activeRootNode?.id ?? null;

      if (event.key === 'Escape') {
        if (contextMenu) {
          event.preventDefault();
          setContextMenu(null);
          return;
        }
        if (canvasContextMenu) {
          event.preventDefault();
          setCanvasContextMenu(null);
          return;
        }
        if (moreMenuOpen) {
          event.preventDefault();
          setMoreMenuOpen(false);
          return;
        }
        if (shortcutsOpen) {
          event.preventDefault();
          setShortcutsOpen(false);
          return;
        }
        if (attachmentNodeId) {
          event.preventDefault();
          setAttachmentNodeId(null);
          return;
        }
        if (searchOpen) {
          event.preventDefault();
          setSearchOpen(false);
          setSearchQuery('');
          return;
        }
        if (stylePanelOpen) {
          event.preventDefault();
          setStylePanelOpen(false);
          return;
        }
        if (effectiveFocusId) {
          event.preventDefault();
          setFocusBranchId(null);
          return;
        }
        return;
      }

      if (meta && event.key === '0') {
        event.preventDefault();
        resetView();
        return;
      }
      if (meta && event.key === '1') {
        event.preventDefault();
        centerOnRootAt100();
        return;
      }
      if (meta && (event.key === '=' || event.key === '+')) {
        event.preventDefault();
        zoomAtPoint(cameraRef.current.scale + SCALE_STEP, undefined, undefined, true);
        return;
      }
      if (meta && event.key === '-') {
        event.preventDefault();
        zoomAtPoint(cameraRef.current.scale - SCALE_STEP, undefined, undefined, true);
        return;
      }
      if (meta && lower === 'z' && !event.shiftKey) {
        event.preventDefault();
        actions.undo();
        return;
      }

      if (!activeId) return;

      // ⌘/Ctrl + D：复制分支（含子树）
      if (meta && !event.shiftKey && lower === 'd') {
        event.preventDefault();
        actions.duplicateViewNodeSubtree(activeId);
        return;
      }
      // ⌘/Ctrl + C：复制选中节点子树引用
      if (meta && !event.shiftKey && lower === 'c') {
        const node = allNodes.find((n) => n.id === activeId);
        if (node) {
          event.preventDefault();
          copiedNodeIdRef.current = node.id;
          actions.issueToast(`已复制分支「${node.title}」`);
        }
        return;
      }
      // ⌘/Ctrl + V：把剪贴板分支子树粘贴到当前选中节点下
      if (meta && !event.shiftKey && lower === 'v' && copiedNodeIdRef.current) {
        if (allNodes.some((n) => n.id === copiedNodeIdRef.current)) {
          event.preventDefault();
          actions.duplicateViewNodeSubtree(copiedNodeIdRef.current, activeId);
        }
        return;
      }

      if (event.key === 'Tab' && !meta && !event.altKey) {
        event.preventDefault();
        createChildAndEdit(activeId);
        return;
      }

      if (event.key === 'Enter' && !meta && !event.altKey) {
        event.preventDefault();
        createSiblingAndEdit(activeId, event.shiftKey ? 'before' : 'after');
        return;
      }

      if (event.key === 'F2' && !meta && !event.altKey) {
        event.preventDefault();
        startInlineEdit(activeId);
        return;
      }

      if (event.key === ' ' && !meta && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        setContextMenu(null);
        setHoverAttach(null);
        setAttachmentNodeId((prev) => (prev === activeId ? null : activeId));
        return;
      }

      if (event.key === '/' && !event.altKey) {
        const current = layoutNodeMap.get(activeId);
        if (current?.hasChildren && current.depth > 0) {
          event.preventDefault();
          actions.toggleViewNodeCollapse(activeId);
        }
        return;
      }

      if (event.altKey && !meta) {
        if (
          (layoutMode === 'org' && event.key === 'ArrowLeft') ||
          (layoutMode !== 'org' && event.key === 'ArrowUp')
        ) {
          event.preventDefault();
          actions.reorderViewNode(activeId, 'up');
          return;
        }
        if (
          (layoutMode === 'org' && event.key === 'ArrowRight') ||
          (layoutMode !== 'org' && event.key === 'ArrowDown')
        ) {
          event.preventDefault();
          actions.reorderViewNode(activeId, 'down');
          return;
        }
      }

      if (
        !meta &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === 'ArrowUp' ||
          event.key === 'ArrowDown' ||
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight')
      ) {
        event.preventDefault();
        setContextMenu(null);
        navigateArrow(event.key);
        return;
      }

      if ((event.key === 'Backspace' || event.key === 'Delete') && !meta && !event.altKey) {
        const node = allNodes.find((n) => n.id === activeId);
        if (node && node.parentItemId !== null) {
          event.preventDefault();
          if (effectiveFocusId === activeId) setFocusBranchId(null);
          setAttachmentNodeId(null);
          setContextMenu(null);
          actions.deleteViewNode(activeId);
        }
        return;
      }

      if (
        !meta &&
        !event.altKey &&
        event.key.length === 1 &&
        event.key !== ' ' &&
        !event.isComposing
      ) {
        event.preventDefault();
        startInlineEdit(activeId, event.key);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    actions,
    activeRootNode?.id,
    allNodes,
    attachmentNodeId,
    canvasContextMenu,
    centerOnRootAt100,
    contextMenu,
    createChildAndEdit,
    createSiblingAndEdit,
    editingNodeId,
    effectiveFocusId,
    layoutMode,
    layoutNodeMap,
    moreMenuOpen,
    navigateArrow,
    resetView,
    searchOpen,
    selectedNodeId,
    shortcutsOpen,
    startInlineEdit,
    state.ui.captureSheetOpen,
    state.ui.editorCardId,
    state.ui.editorMode,
    state.ui.folderSheet,
    state.ui.renamingItemId,
    state.ui.searchOpen,
    state.ui.settingsOpen,
    state.ui.share,
    stylePanelOpen,
    zoomAtPoint,
  ]);

  // 点击外部关闭右键菜单 / 更多菜单 / 附件浮层（样式面板常驻直到手动关或按 Esc，对照 XMind 格式栏！）
  useEffect(() => {
    if (!contextMenu && !canvasContextMenu && !moreMenuOpen && !attachmentNodeId && !shortcutsOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (contextMenu && !target?.closest('[data-mindmap-context-menu]')) {
        setContextMenu(null);
      }
      if (canvasContextMenu && !target?.closest('[data-mindmap-canvas-menu]')) {
        setCanvasContextMenu(null);
      }
      if (moreMenuOpen && moreMenuRef.current && target && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
      if (shortcutsOpen && !target?.closest('[data-mindmap-shortcuts-dialog]')) {
        setShortcutsOpen(false);
      }
      if (
        attachmentNodeId &&
        !cardDragRef.current &&
        attachmentPopoverRef.current &&
        target &&
        !attachmentPopoverRef.current.contains(target) &&
        !target.closest('[data-mindmap-attach-trigger]')
      ) {
        setAttachmentNodeId(null);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    return () => window.removeEventListener('pointerdown', handlePointerDown, true);
  }, [attachmentNodeId, canvasContextMenu, contextMenu, moreMenuOpen, shortcutsOpen]);

  // -------------------------------------------------------------------------
  // 卡片仓拖放
  // -------------------------------------------------------------------------

  useEffect(() => {
    const handleDrop = (event: Event) => {
      const detail = (event as CustomEvent<CardShelfDropDetail>).detail;
      if (!detail || detail.handled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (
        detail.clientX < rect.left ||
        detail.clientX > rect.right ||
        detail.clientY < rect.top ||
        detail.clientY > rect.bottom
      ) {
        return;
      }
      const element = document.elementFromPoint(detail.clientX, detail.clientY);
      if (element?.closest('[data-no-pan]')) return;
      if (!element || !canvas.contains(element)) return;

      let nodeId: string | null = null;
      const hit = element.closest('[data-mindmap-node-id]');
      if (hit instanceof HTMLElement) nodeId = hit.dataset.mindmapNodeId ?? null;

      if (!nodeId) {
        const { x, y, scale } = cameraRef.current;
        const worldX = (detail.clientX - rect.left - x) / scale;
        const worldY = (detail.clientY - rect.top - y) / scale;
        nodeId = hitNodeAt(layoutRef.current, worldX, worldY, DROP_HIT_SLOP);
      }
      if (!nodeId) return;
      if (!layoutRef.current.nodes.some((item) => item.node.id === nodeId)) return;

      actions.dropCardFromShelf(detail.cardId, { parentItemId: nodeId });
      detail.handled = true;
    };
    window.addEventListener(CARD_SHELF_DROP_EVENT, handleDrop as EventListener);
    return () => window.removeEventListener(CARD_SHELF_DROP_EVENT, handleDrop as EventListener);
  }, [actions]);

  useEffect(() => {
    if (!state.ui.cardShelf) {
      setDropTargetNodeId(null);
      return;
    }
    const handleMove = (event: globalThis.PointerEvent) => {
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const hit = element?.closest('[data-mindmap-node-id]');
      const nodeId = hit instanceof HTMLElement ? (hit.dataset.mindmapNodeId ?? null) : null;
      setDropTargetNodeId(nodeId);
    };
    window.addEventListener('pointermove', handleMove);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      setDropTargetNodeId(null);
    };
  }, [state.ui.cardShelf]);

  // -------------------------------------------------------------------------
  // 画布平移 & 双指缩放
  // -------------------------------------------------------------------------

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pinchingRef.current) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-no-pan]')) return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    if (event.button === 0 && target.closest('[data-mindmap-node-id]')) return;

    suppressClickRef.current = false;
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: cameraRef.current.x,
      originY: cameraRef.current.y,
      active: false,
    };
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pinchingRef.current) return;
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    if (!pan.active) {
      if (Math.hypot(dx, dy) < PAN_THRESHOLD) return;
      pan.active = true;
      draggingRef.current = true;
      suppressClickRef.current = true;
      setContextMenu(null);
      setHoverAttach(null);
      setAnimateCamera(false);
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setCamera((prev) => ({ ...prev, x: pan.originX + dx, y: pan.originY + dy }));
  };

  const handleCanvasPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    panRef.current = null;
    if (!pan.active) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, CLICK_SUPPRESS_MS);
  };

  const { pinchingRef } = usePinchZoom({
    elementRef: canvasRef,
    ignoreSelector: '[data-no-pan]',
    onStart: ({ centerX, centerY }) => {
      panRef.current = null;
      nodeDragRef.current = null;
      setNodeDrag(null);
      draggingRef.current = false;
      setDropTargetNodeId(null);
      setAnimateCamera(false);
      suppressClickRef.current = true;
      const current = cameraRef.current;
      pinchCameraRef.current = { x: current.x, y: current.y, scale: current.scale, centerX, centerY };
    },
    onMove: ({ scale, centerX, centerY }) => {
      const base = pinchCameraRef.current;
      if (!base) return;
      const nextScale = clampScale(base.scale * scale);
      const worldX = (base.centerX - base.x) / base.scale;
      const worldY = (base.centerY - base.y) / base.scale;
      setCamera({ x: centerX - worldX * nextScale, y: centerY - worldY * nextScale, scale: nextScale });
    },
    onEnd: () => {
      pinchCameraRef.current = null;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, CLICK_SUPPRESS_MS);
    },
  });

  // -------------------------------------------------------------------------
  // 节点拖拽重组
  // -------------------------------------------------------------------------

  const detectNodeDrop = useCallback(
    (clientX: number, clientY: number, subtreeIds: Set<string>): { targetNodeId: string | null; zone: NodeDropZone | null } => {
      const el = document.elementFromPoint(clientX, clientY);
      const nodeEl = el instanceof Element ? el.closest('[data-mindmap-node-id]') : null;
      if (!(nodeEl instanceof HTMLElement)) return { targetNodeId: null, zone: null };
      const targetId = nodeEl.dataset.mindmapNodeId ?? null;
      if (!targetId || subtreeIds.has(targetId)) return { targetNodeId: null, zone: null };

      const targetItem = layoutRef.current.nodes.find((n) => n.node.id === targetId);
      if (!targetItem) return { targetNodeId: null, zone: null };
      if (targetItem.depth === 0) {
        return { targetNodeId: targetId, zone: 'inside' };
      }
      const rect = nodeEl.getBoundingClientRect();
      if (layoutMode === 'org' || (layoutMode === 'timeline' && targetItem.depth === 1)) {
        const relX = (clientX - rect.left) / Math.max(1, rect.width);
        if (relX < 0.25) return { targetNodeId: targetId, zone: 'before' };
        if (relX > 0.75) return { targetNodeId: targetId, zone: 'after' };
        return { targetNodeId: targetId, zone: 'inside' };
      }
      const relY = (clientY - rect.top) / Math.max(1, rect.height);
      if (relY < 0.26) return { targetNodeId: targetId, zone: 'before' };
      if (relY > 0.74) return { targetNodeId: targetId, zone: 'after' };
      return { targetNodeId: targetId, zone: 'inside' };
    },
    [layoutMode],
  );

  const handleNodePointerDown = (event: ReactPointerEvent<HTMLDivElement>, item: LayoutNode) => {
    if (pinchingRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (editingNodeId === item.node.id) return;
    if (item.depth === 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-mindmap-attach-trigger], [data-no-pan]')) return;

    event.stopPropagation();
    nodeDragRef.current = {
      pointerId: event.pointerId,
      nodeId: item.node.id,
      title: item.node.title,
      depth: item.depth,
      subtreeIds: collectSubtreeIds(allNodes, item.node.id),
      startX: event.clientX,
      startY: event.clientY,
      origX: item.x,
      origY: item.y,
      origWidth: item.width,
      origHeight: item.height,
      origSide: item.side,
      active: false,
    };
  };

  const handleNodePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = nodeDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (pinchingRef.current) {
      nodeDragRef.current = null;
      setNodeDrag(null);
      return;
    }
    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;
    if (!session.active) {
      if (Math.hypot(dx, dy) < NODE_DRAG_THRESHOLD) return;
      session.active = true;
      draggingRef.current = true;
      suppressClickRef.current = true;
      setAttachmentNodeId(null);
      setHoverAttach(null);
      setContextMenu(null);
      setCanvasContextMenu(null);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
    }
    event.stopPropagation();
    const hit = detectNodeDrop(event.clientX, event.clientY, session.subtreeIds);
    const scale = Math.max(0.1, cameraRef.current.scale);
    const worldDx = dx / scale;
    const worldDy = dy / scale;
    setNodeDrag({
      nodeId: session.nodeId,
      title: session.title,
      subtreeIds: session.subtreeIds,
      clientX: event.clientX,
      clientY: event.clientY,
      worldDx,
      worldDy,
      isFreeMove: styleConfig.freeBranchLayout && !hit.targetNodeId,
      targetNodeId: hit.targetNodeId,
      zone: hit.zone,
    });
  };

  const handleNodePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = nodeDragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const wasActive = session.active;
    nodeDragRef.current = null;
    setNodeDrag(null);
    if (!wasActive) return;

    event.stopPropagation();
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
    }
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, CLICK_SUPPRESS_MS);

    if (event.type === 'pointercancel') return;
    const hit = detectNodeDrop(event.clientX, event.clientY, session.subtreeIds);

    // 1. 若落点在空白处且已开启「分支自由布局」：把分支及子树精确固定到落点（跨中心主题自动翻转左右侧）
    if ((!hit.targetNodeId || !hit.zone) && styleConfig.freeBranchLayout) {
      const scale = Math.max(0.1, cameraRef.current.scale);
      const worldDx = (event.clientX - session.startX) / scale;
      const worldDy = (event.clientY - session.startY) / scale;
      const rootBefore = layoutRef.current.nodes.find((n) => n.depth === 0);
      if (!rootBefore) return;

      const desiredX = session.origX + worldDx;
      const desiredY = session.origY + worldDy;
      const desiredRelX = desiredX - rootBefore.x;
      const desiredRelY = desiredY - rootBefore.y;

      let nextFreeSide: 'left' | 'right' | null | undefined = undefined;
      if (layoutMode === 'mindmap' && session.depth === 1) {
        const rootCenterX = rootBefore.x + rootBefore.width / 2;
        const desiredCenterX = desiredX + session.origWidth / 2;
        const targetSide: 'left' | 'right' = desiredCenterX < rootCenterX ? 'left' : 'right';
        if (targetSide !== session.origSide || allNodes.find((n) => n.id === session.nodeId)?.freeSide) {
          nextFreeSide = targetSide;
        }
      }

      // 反向算出无自身 freeOffset 时的基准位置，精确求出新 freeOffset 使节点严丝合缝落在松手处
      const probeNodes = visibleNodes.map((n) => {
        if (n.id !== session.nodeId) return n;
        const copy: ViewNodeItem = { ...n };
        delete copy.freeOffset;
        if (nextFreeSide !== undefined) {
          if (nextFreeSide) copy.freeSide = nextFreeSide;
          else delete copy.freeSide;
        }
        return copy;
      });
      const baseLayout = layoutMindmap(probeNodes, {
        cardCounts,
        mode: layoutMode,
        density: styleConfig.density,
        defaultFontSize: styleConfig.fontSize,
        freeBranchLayout: true,
        autoNumbering: styleConfig.autoNumbering,
      });
      const baseRoot = baseLayout.nodes.find((n) => n.depth === 0);
      const baseNode = baseLayout.nodes.find((n) => n.node.id === session.nodeId);
      if (!baseRoot || !baseNode) return;

      const baseRelX = baseNode.x - baseRoot.x;
      const baseRelY = baseNode.y - baseRoot.y;
      const nextOffset = {
        x: Math.round(desiredRelX - baseRelX),
        y: Math.round(desiredRelY - baseRelY),
      };

      pendingRootPinRef.current = {
        rootId: rootBefore.node.id,
        prevX: rootBefore.x,
        prevY: rootBefore.y,
      };
      actions.setViewNodeFreePosition(session.nodeId, nextOffset, nextFreeSide);
      return;
    }

    if (!hit.targetNodeId || !hit.zone) return;

    const targetNode = allNodes.find((n) => n.id === hit.targetNodeId);
    if (!targetNode) return;

    if (hit.zone === 'inside' || targetNode.parentItemId === null || targetNode.id === effectiveFocusId) {
      actions.moveViewNode(session.nodeId, targetNode.id, null);
      return;
    }

    const targetParentId = targetNode.parentItemId;
    const siblings = allNodes
      .filter((n) => n.parentItemId === targetParentId && n.id !== session.nodeId)
      .sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : 0));
    const idx = siblings.findIndex((n) => n.id === targetNode.id);
    if (hit.zone === 'before') {
      actions.moveViewNode(session.nodeId, targetParentId, targetNode.id);
    } else {
      const nextSibling = idx >= 0 ? siblings[idx + 1] : undefined;
      actions.moveViewNode(session.nodeId, targetParentId, nextSibling?.id ?? null);
    }
  };

  // -------------------------------------------------------------------------
  // 从附件浮层拖出卡片到画布节点改挂
  // -------------------------------------------------------------------------

  const handlePopoverCardPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    entry: { item: ViewCardItem; card: Card },
    fromNodeId: string,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button')) return;
    cardDragRef.current = {
      pointerId: event.pointerId,
      itemId: entry.item.id,
      fromNodeId,
      cardTitle: cardLabel(entry.card),
      startX: event.clientX,
      startY: event.clientY,
      active: false,
    };
  };

  useEffect(() => {
    const onMove = (event: globalThis.PointerEvent) => {
      const session = cardDragRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      if (!session.active) {
        if (Math.hypot(dx, dy) < CARD_DRAG_THRESHOLD) return;
        session.active = true;
      }
      const el = document.elementFromPoint(event.clientX, event.clientY);
      const hit = el instanceof Element ? el.closest('[data-mindmap-node-id]') : null;
      const targetNodeId =
        hit instanceof HTMLElement && hit.dataset.mindmapNodeId !== session.fromNodeId
          ? (hit.dataset.mindmapNodeId ?? null)
          : null;
      setCardDrag({
        itemId: session.itemId,
        cardTitle: session.cardTitle,
        clientX: event.clientX,
        clientY: event.clientY,
        targetNodeId,
      });
    };
    const onUp = (event: globalThis.PointerEvent) => {
      const session = cardDragRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      const wasActive = session.active;
      cardDragRef.current = null;
      setCardDrag(null);
      if (!wasActive || event.type === 'pointercancel') return;
      const el = document.elementFromPoint(event.clientX, event.clientY);
      const hit = el instanceof Element ? el.closest('[data-mindmap-node-id]') : null;
      const targetNodeId = hit instanceof HTMLElement ? (hit.dataset.mindmapNodeId ?? null) : null;
      if (targetNodeId && targetNodeId !== session.fromNodeId) {
        actions.moveViewCardToNode(session.itemId, targetNodeId);
        setAttachmentNodeId(targetNodeId);
        actions.selectViewNode(targetNodeId);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [actions]);

  // -------------------------------------------------------------------------
  // 锚定附件浮层坐标
  // -------------------------------------------------------------------------

  const attachmentAnchor = useMemo(() => {
    if (!attachmentNodeId) return null;
    const item = layoutNodeMap.get(attachmentNodeId);
    const canvas = canvasRef.current;
    if (!item || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const nodeLeft = rect.left + camera.x + item.x * camera.scale;
    const nodeTop = rect.top + camera.y + item.y * camera.scale;
    const nodeWidth = item.width * camera.scale;
    const nodeHeight = item.height * camera.scale;

    const popoverW = 312;
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 900;
    // 避让底部节点工具条（~64px）与状态栏（28px）以及顶部栏（96px），绝不遮挡操作条
    const safeTop = Math.max(rect.top + 8, 96);
    const safeBottom = Math.min(rect.bottom - 58, winH - 96);

    let left = nodeLeft + nodeWidth / 2 - popoverW / 2;
    left = Math.max(12, Math.min(winW - popoverW - 12, left));

    const spaceBelow = safeBottom - (nodeTop + nodeHeight + 10);
    const spaceAbove = nodeTop - 10 - safeTop;
    const placeAbove = spaceBelow < 310 && spaceAbove > spaceBelow;
    const availableH = Math.max(180, Math.min(360, Math.floor(placeAbove ? spaceAbove : spaceBelow)));
    const top = placeAbove
      ? Math.max(safeTop + 180, Math.min(safeBottom, nodeTop - 10))
      : Math.max(safeTop, Math.min(safeBottom - availableH, nodeTop + nodeHeight + 10));

    return { item, left, top, placeAbove, width: popoverW, maxHeight: availableH };
  }, [attachmentNodeId, camera.scale, camera.x, camera.y, layoutNodeMap]);

  const openShelf = (parentItemId: string | null) => {
    setAttachmentNodeId(null);
    setHoverAttach(null);
    setContextMenu(null);
    actions.openCardShelf({ viewId: activeView.id, parentItemId });
  };

  const shelfParentId = selectedNodeId ?? activeRootNode?.id ?? null;
  const isRootSelected =
    Boolean(selectedNode) &&
    (selectedNode!.parentItemId === null || selectedNode!.id === effectiveFocusId);
  const firstBranchParent = activeRootNode?.id ?? selectedNodeId ?? null;
  const selectedCardCount = selectedNode ? (cardCounts.get(selectedNode.id) ?? 0) : 0;
  const selectedLayoutNode = selectedNode ? layoutNodeMap.get(selectedNode.id) : undefined;
  const canFocusSelected = Boolean(
    selectedNode &&
      selectedNode.parentItemId !== null &&
      selectedNode.id !== effectiveFocusId &&
      selectedLayoutNode?.hasChildren,
  );

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: canvasSurface.bgHex }}
    >
      <div
        ref={canvasRef}
        aria-label="导图画布：滚轮平移，Ctrl+滚轮缩放，双击节点编辑，Tab 加子主题，Enter 加同级"
        className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing"
        style={canvasBgStyle(styleConfig.bgPattern, canvasSurface, camera)}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerEnd}
        onPointerCancel={handleCanvasPointerEnd}
        onDoubleClick={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest('[data-mindmap-node-id], [data-no-pan]')) return;
          resetView();
        }}
        onContextMenu={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest('[data-mindmap-node-id], [data-no-pan]')) return;
          event.preventDefault();
          setContextMenu(null);
          setAttachmentNodeId(null);
          setHoverAttach(null);
          setCanvasContextMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        {allNodes.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center p-4">
            <div className="w-full max-w-sm">
              <EmptyState
                icon={<ViewIcon viewType="mindmap" className="h-6 w-6" />}
                title="先建一个主题，再往下长出知识结构"
                description="导图负责结构与脉络，卡片作为附件挂在节点上，复杂知识也不凌乱。"
                action={
                  <Button
                    variant="accent"
                    size="md"
                    onClick={() => {
                      if (firstBranchParent) {
                        createChildAndEdit(firstBranchParent);
                        return;
                      }
                      actions.reportError('当前导图缺少根分支，请到设置里重建该视图');
                    }}
                  >
                    添加第一个分支
                  </Button>
                }
              />
            </div>
          </div>
        ) : (
          <>
            {/* 平移 + 缩放世界容器 */}
            <div
              className={cn(
                'absolute left-0 top-0 origin-top-left',
                animateCamera && 'transition-transform duration-200 ease-out',
              )}
              style={{
                width: layout.width,
                height: layout.height + BOTTOM_CLEARANCE,
                transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`,
                transformOrigin: '0 0',
              }}
            >
              {/* SVG 连线层：支持有机曲线 / 渐细树枝 / 直角折线 / 直线 + 主题/彩虹着色 + 线宽 */}
              <svg
                className="pointer-events-none absolute inset-0 overflow-visible"
                width={layout.width}
                height={layout.height}
                aria-hidden="true"
              >
                {layout.edges.map((edge) => {
                  const sep = edge.id.indexOf('->');
                  const fromId = sep >= 0 ? edge.id.slice(0, sep) : '';
                  const toId = sep >= 0 ? edge.id.slice(sep + 2) : '';
                  const liveDrag = nodeDrag?.isFreeMove ? nodeDrag : null;
                  const fromMoved = Boolean(liveDrag && liveDrag.subtreeIds.has(fromId));
                  const toMoved = Boolean(liveDrag && liveDrag.subtreeIds.has(toId));
                  const effectiveEdge =
                    liveDrag && (fromMoved || toMoved)
                      ? {
                          ...edge,
                          fromX: edge.fromX + (fromMoved ? liveDrag.worldDx : 0),
                          fromY: edge.fromY + (fromMoved ? liveDrag.worldDy : 0),
                          toX: edge.toX + (toMoved ? liveDrag.worldDx : 0),
                          toY: edge.toY + (toMoved ? liveDrag.worldDy : 0),
                          ...(edge.midX !== undefined
                            ? { midX: edge.midX + (toMoved ? liveDrag.worldDx : 0) }
                            : {}),
                          ...(edge.midY !== undefined
                            ? { midY: edge.midY + (fromMoved ? liveDrag.worldDy : 0) }
                            : {}),
                        }
                      : edge;
                  const isHighlighted = Boolean(
                    selectedNodeId &&
                      (edge.id.startsWith(`${selectedNodeId}->`) || edge.id.endsWith(`->${selectedNodeId}`)),
                  );
                  const strokeColor = resolveEdgeStroke(
                    styleConfig,
                    edge.depth,
                    edge.branchIndex,
                    isHighlighted || (!fromMoved && toMoved),
                    canvasSurface.isDark,
                  );
                  const { d, filled } = edgePathForStyle(
                    effectiveEdge,
                    styleConfig.lineStyle,
                    styleConfig.lineWidth,
                  );
                  const strokeWidth = resolveEdgeStrokeWidth(styleConfig.lineWidth, edge.depth);
                  return (
                    <path
                      key={edge.id}
                      d={d}
                      fill={filled ? strokeColor : 'none'}
                      stroke={filled ? 'none' : strokeColor}
                      strokeWidth={filled ? 0 : strokeWidth}
                      strokeDasharray={!fromMoved && toMoved ? '5 4' : undefined}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  );
                })}
              </svg>

              {/* 节点层 */}
              {layout.nodes.map((item) => {
                const isSelected = selectedNodeId === item.node.id;
                const isEditing = editingNodeId === item.node.id;
                const isRoot = item.depth === 0;
                const count = item.leafCount;
                const isShelfDrop = dropTargetNodeId === item.node.id;
                const isCardDragTarget = cardDrag?.targetNodeId === item.node.id;
                const isNodeDragSource = nodeDrag?.nodeId === item.node.id;
                const isLiveFreeMoved = Boolean(
                  nodeDrag?.isFreeMove && nodeDrag.subtreeIds.has(item.node.id),
                );
                const drawX = item.x + (isLiveFreeMoved && nodeDrag ? nodeDrag.worldDx : 0);
                const drawY = item.y + (isLiveFreeMoved && nodeDrag ? nodeDrag.worldDy : 0);
                const isNodeDropInside =
                  nodeDrag?.targetNodeId === item.node.id && nodeDrag.zone === 'inside';
                const isNodeDropBefore =
                  nodeDrag?.targetNodeId === item.node.id && nodeDrag.zone === 'before';
                const isNodeDropAfter =
                  nodeDrag?.targetNodeId === item.node.id && nodeDrag.zone === 'after';
                const isAttachOpen = attachmentNodeId === item.node.id;
                const isSearchHit = searchQuery.trim().length > 0 && searchMatchSet.has(item.node.id);
                const isCurrentSearchHit =
                  isSearchHit && searchMatches[searchIndex] === item.node.id;

                const shape = resolveNodeShape(item.node, item.depth, styleConfig);
                const isMinimalRoot = isRoot && styleConfig.theme === 'minimal' && !item.node.color;

                const outerHandlePos =
                  layoutMode === 'org'
                    ? { left: drawX + item.width / 2 - 10, top: drawY + item.height - 9 }
                    : item.side === 'left'
                      ? { left: drawX - 10, top: drawY + item.height / 2 - 10 }
                      : { left: drawX + item.width - 10, top: drawY + item.height / 2 - 10 };

                const quickAddPos =
                  layoutMode === 'org'
                    ? { left: drawX + item.width / 2 - 9, top: drawY + item.height + 2 }
                    : item.side === 'left'
                      ? { left: drawX - 20, top: drawY + item.height / 2 - 9 }
                      : { left: drawX + item.width + 2, top: drawY + item.height / 2 - 9 };

                return (
                  <Fragment key={item.node.id}>
                    {isNodeDropBefore ? (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute z-30 rounded-full bg-accent-500"
                        style={
                          layoutMode === 'org' || (layoutMode === 'timeline' && item.depth === 1)
                            ? { left: drawX - 8, top: drawY - 2, width: 3, height: item.height + 4 }
                            : { left: drawX - 4, top: drawY - 7, width: item.width + 8, height: 3 }
                        }
                      />
                    ) : null}
                    {isNodeDropAfter ? (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute z-30 rounded-full bg-accent-500"
                        style={
                          layoutMode === 'org' || (layoutMode === 'timeline' && item.depth === 1)
                            ? {
                                left: drawX + item.width + 5,
                                top: drawY - 2,
                                width: 3,
                                height: item.height + 4,
                              }
                            : {
                                left: drawX - 4,
                                top: drawY + item.height + 4,
                                width: item.width + 8,
                                height: 3,
                              }
                        }
                      />
                    ) : null}

                    {/* 节点主体 */}
                    <div
                      role="button"
                      tabIndex={-1}
                      data-mindmap-node-id={item.node.id}
                      aria-label={`${item.node.title}${count > 0 ? `，${count} 张附件卡片` : ''}`}
                      aria-current={isSelected ? 'true' : undefined}
                      title={item.node.title}
                      style={{
                        left: drawX,
                        top: drawY,
                        width: item.width,
                        height: item.height,
                        ['--tw-ring-offset-color' as string]: canvasSurface.ringOffsetHex,
                      }}
                      className={cn(
                        'group absolute flex items-center justify-between gap-1.5 border transition-shadow',
                        isRoot ? 'px-4' : item.depth === 1 ? 'px-3' : 'px-2.5',
                        resolveShapeRadiusClass(shape, item.depth),
                        resolveNodeFontClass(
                          item.depth,
                          item.node.fontSize,
                          styleConfig.fontSize,
                          styleConfig.fontFamily,
                          item.node.bold,
                          item.node.italic,
                          item.node.strike,
                        ),
                        resolveNodeSurfaceClass(
                          item.depth,
                          item.node.color,
                          shape,
                          styleConfig,
                          item.branchIndex,
                          canvasSurface.isDark,
                        ),
                        !isRoot && !isEditing && 'cursor-grab active:cursor-grabbing',
                        isSelected && 'z-10 ring-2 ring-accent-500 ring-offset-1',
                        (isShelfDrop || isCardDragTarget || isNodeDropInside) &&
                          'z-20 ring-2 ring-accent-500 ring-offset-2',
                        isSearchHit &&
                          !isSelected &&
                          'z-10 ring-2 ring-amber-400/90 ring-offset-1',
                        isCurrentSearchHit && 'z-20 ring-2 ring-amber-500 ring-offset-2',
                        isNodeDragSource && !isLiveFreeMoved && 'opacity-35',
                        isLiveFreeMoved && 'z-30 shadow-float',
                      )}
                      onPointerDown={(event) => handleNodePointerDown(event, item)}
                      onPointerMove={handleNodePointerMove}
                      onPointerUp={handleNodePointerEnd}
                      onPointerCancel={handleNodePointerEnd}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (suppressClickRef.current || isEditing) return;
                        setContextMenu(null);
                        setCanvasContextMenu(null);
                        actions.selectViewNode(item.node.id);
                      }}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        if (suppressClickRef.current) return;
                        actions.selectViewNode(item.node.id);
                        startInlineEdit(item.node.id);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        actions.selectViewNode(item.node.id);
                        setAttachmentNodeId(null);
                        setHoverAttach(null);
                        setCanvasContextMenu(null);
                        setContextMenu({
                          nodeId: item.node.id,
                          x: event.clientX,
                          y: event.clientY,
                        });
                      }}
                    >
                      {isEditing ? (
                        <input
                          ref={editInputRef}
                          type="text"
                          data-no-pan
                          value={editingDraft}
                          onChange={(event) => setEditingDraft(event.target.value)}
                          onCompositionStart={() => {
                            editComposingRef.current = true;
                          }}
                          onCompositionEnd={() => {
                            editComposingRef.current = false;
                          }}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (editComposingRef.current || event.nativeEvent.isComposing) return;
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              commitInlineEdit();
                            } else if (event.key === 'Tab') {
                              event.preventDefault();
                              const currentId = item.node.id;
                              commitInlineEdit();
                              createChildAndEdit(currentId);
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              cancelInlineEdit();
                            }
                          }}
                          onBlur={() => {
                            if (editSkipBlurRef.current) {
                              editSkipBlurRef.current = false;
                              return;
                            }
                            commitInlineEdit();
                          }}
                          aria-label="编辑主题名称"
                          className={cn(
                            'w-full min-w-0 bg-transparent outline-none',
                            isRoot && !isMinimalRoot
                              ? 'text-white placeholder:text-white/50'
                              : 'text-current',
                          )}
                        />
                      ) : (
                        <>
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            {item.node.marker ? renderNodeMarker(item.node.marker) : null}
                            {item.numbering ? (
                              <span className="shrink-0 font-mono text-[10.5px] font-medium opacity-60 tabular-nums">
                                {item.numbering}
                              </span>
                            ) : null}
                            <span className="min-w-0 flex-1 truncate">
                              {renderMathPlainText(item.node.title, `mm_${item.node.id}`)}
                            </span>
                          </div>
                          {count > 0 ? (
                            <button
                              type="button"
                              data-no-pan
                              data-mindmap-attach-trigger="true"
                              aria-label={`查看「${item.node.title}」的 ${count} 张附件卡片`}
                              onMouseEnter={(event) => {
                                if (attachmentNodeId === item.node.id || draggingRef.current) return;
                                const r = event.currentTarget.getBoundingClientRect();
                                setHoverAttach({
                                  nodeId: item.node.id,
                                  left: r.left + r.width / 2,
                                  top: r.bottom + 6,
                                });
                              }}
                              onMouseLeave={() => {
                                setHoverAttach((prev) => (prev?.nodeId === item.node.id ? null : prev));
                              }}
                              onClick={(event) => {
                                event.stopPropagation();
                                setContextMenu(null);
                                setCanvasContextMenu(null);
                                setHoverAttach(null);
                                actions.selectViewNode(item.node.id);
                                setAttachmentNodeId((prev) =>
                                  prev === item.node.id ? null : item.node.id,
                                );
                              }}
                              className={cn(
                                'press inline-flex h-5 shrink-0 items-center gap-0.5 rounded-md px-1.5 font-mono text-[11px] font-medium leading-none tabular-nums transition-colors',
                                nodeBadgeClass(
                                  item.depth,
                                  isMinimalRoot,
                                  isAttachOpen,
                                  canvasSurface.isDark,
                                ),
                              )}
                            >
                              <Icon name="cards" className="h-3 w-3 opacity-80" strokeWidth={1.8} />
                              <span>{count}</span>
                            </button>
                          ) : null}
                        </>
                      )}

                      {item.hasFreeOffset && styleConfig.freeBranchLayout ? (
                        <span
                          title="已自由定位（右键可恢复自动位置）"
                          aria-hidden="true"
                          className="pointer-events-none absolute -right-1 -top-1 h-2 w-2 rounded-full bg-accent-500 ring-2 ring-surface"
                        />
                      ) : null}

                      {isNodeDropInside ? (
                        <span className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md bg-accent-600 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-sm">
                          放入子主题
                        </span>
                      ) : null}
                    </div>

                    {/* XMind 外侧折叠/展开按钮 */}
                    {item.hasChildren && !isRoot ? (
                      <button
                        type="button"
                        data-no-pan
                        aria-label={
                          item.node.isCollapsed
                            ? `展开「${item.node.title}」的 ${item.hiddenDescendantCount ?? 0} 个子分支`
                            : `折叠「${item.node.title}」的子分支`
                        }
                        title={
                          item.node.isCollapsed
                            ? `展开 ${item.hiddenDescendantCount ?? 0} 个隐藏子主题`
                            : '折叠子主题（/）'
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          actions.toggleViewNodeCollapse(item.node.id);
                        }}
                        style={{
                          left: outerHandlePos.left,
                          top: outerHandlePos.top,
                        }}
                        className={cn(
                          'press absolute z-20 flex h-5 min-w-[20px] items-center justify-center rounded-full border px-1 font-mono text-[10px] font-semibold leading-none tabular-nums transition-opacity',
                          item.node.isCollapsed
                            ? 'border-accent-400 bg-accent-50 text-accent-700 opacity-100 shadow-xs'
                            : cn(
                                canvasSurface.isDark
                                  ? 'border-slate-500 bg-[#1E293B] text-slate-200 hover:border-indigo-400 hover:text-white'
                                  : 'border-line-strong bg-surface text-ink-500 hover:border-ink-400 hover:text-ink-800',
                                isSelected ? 'opacity-95' : 'opacity-0 hover:opacity-100',
                              ),
                        )}
                      >
                        {item.node.isCollapsed ? (item.hiddenDescendantCount || '+') : '−'}
                      </button>
                    ) : null}

                    {/* 选中态快速新增子主题「+」悬浮小圆点（仅叶节点或中心主题，避免与折叠钮冲突） */}
                    {isSelected && !isEditing && (!item.hasChildren || isRoot) && !nodeDrag ? (
                      <button
                        type="button"
                        data-no-pan
                        aria-label={`为「${item.node.title}」添加子主题`}
                        title="添加子主题（Tab）"
                        onClick={(event) => {
                          event.stopPropagation();
                          createChildAndEdit(item.node.id);
                        }}
                        style={{
                          left: quickAddPos.left,
                          top: quickAddPos.top,
                        }}
                        className="press absolute z-20 flex h-[18px] w-[18px] items-center justify-center rounded-full border border-accent-300 bg-accent-600 font-mono text-[11px] font-bold leading-none text-white shadow-xs transition-transform hover:scale-110"
                      >
                        +
                      </button>
                    ) : null}
                  </Fragment>
                );
              })}
            </div>

            {/* 左上角：专注下钻面包屑 + 自由布局状态胶囊 + 导图内搜索栏 */}
            <div data-no-pan className="pointer-events-none absolute left-2.5 top-2.5 z-20 flex flex-col items-start gap-1.5">
              {styleConfig.freeBranchLayout ? (
                <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-accent-200/80 bg-surface/95 px-2.5 py-1 text-[11.5px] shadow-card backdrop-blur">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent-500" />
                  <span className="font-medium text-ink-800">分支自由布局</span>
                  {freePositionedNodeCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => actions.resetMindmapFreePositions(activeView.id)}
                      className="press rounded-md bg-accent-50 px-1.5 py-0.5 text-[11px] font-medium text-accent-700 hover:bg-accent-100"
                    >
                      整理对齐 ({freePositionedNodeCount})
                    </button>
                  ) : (
                    <span className="text-[10.5px] text-ink-400">拖动分支到空白处即可定位</span>
                  )}
                  <button
                    type="button"
                    title="关闭分支自由布局"
                    aria-label="关闭分支自由布局"
                    onClick={() => actions.setMindmapStyle(activeView.id, { freeBranchLayout: false })}
                    className="press ml-0.5 flex h-5 w-5 items-center justify-center rounded-md text-ink-400 hover:bg-paper-deep hover:text-ink-700"
                  >
                    <Icon name="close" className="h-3 w-3" />
                  </button>
                </div>
              ) : null}
              {effectiveFocusId ? (
                <div className="pointer-events-auto flex items-center gap-1 rounded-xl border border-accent-200 bg-surface/95 px-2.5 py-1 text-[12px] shadow-card backdrop-blur">
                  <button
                    type="button"
                    onClick={() => setFocusBranchId(null)}
                    className="press rounded-md px-1.5 py-0.5 font-medium text-accent-600 hover:bg-accent-50"
                  >
                    全图
                  </button>
                  {focusBreadcrumb.slice(1).map((crumb, idx, arr) => {
                    const isLast = idx === arr.length - 1;
                    return (
                      <Fragment key={crumb.id}>
                        <span className="text-ink-300">/</span>
                        {isLast ? (
                          <span className="max-w-[160px] truncate font-semibold text-ink-900">
                            {crumb.title}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setFocusBranchId(crumb.id)}
                            className="press max-w-[120px] truncate rounded-md px-1 py-0.5 text-ink-600 hover:bg-paper-deep hover:text-ink-900"
                          >
                            {crumb.title}
                          </button>
                        )}
                      </Fragment>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setFocusBranchId(null)}
                    title="退出专注（Esc）"
                    className="press ml-1 rounded-md bg-paper-deep px-1.5 py-0.5 text-[11px] font-medium text-ink-600 hover:text-ink-900"
                  >
                    退出专注
                  </button>
                </div>
              ) : null}

              {searchOpen ? (
                <div
                  role="search"
                  className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-line bg-surface/98 px-2.5 py-1.5 shadow-float backdrop-blur"
                >
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    placeholder="搜索主题或附件卡片…"
                    onChange={(event) => {
                      setSearchQuery(event.target.value);
                      setSearchIndex(0);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        setSearchOpen(false);
                        setSearchQuery('');
                        return;
                      }
                      if (event.key === 'Enter' && searchMatches.length > 0) {
                        event.preventDefault();
                        jumpToSearchMatch(event.shiftKey ? searchIndex - 1 : searchIndex + 1);
                      }
                    }}
                    className="w-44 bg-transparent text-[12px] text-ink-900 outline-none placeholder:text-ink-400"
                  />
                  {searchQuery.trim() ? (
                    <span className="font-mono text-[11px] tabular-nums text-ink-400">
                      {searchMatches.length > 0 ? `${searchIndex + 1}/${searchMatches.length}` : '0/0'}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    disabled={searchMatches.length === 0}
                    title="上一个（Shift+Enter）"
                    onClick={() => jumpToSearchMatch(searchIndex - 1)}
                    className="press flex h-6 w-6 items-center justify-center rounded-md text-ink-500 hover:bg-paper-deep disabled:opacity-30"
                  >
                    <Icon name="chevronUp" className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={searchMatches.length === 0}
                    title="下一个（Enter）"
                    onClick={() => jumpToSearchMatch(searchIndex + 1)}
                    className="press flex h-6 w-6 items-center justify-center rounded-md text-ink-500 hover:bg-paper-deep disabled:opacity-30"
                  >
                    <Icon name="chevronDown" className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="关闭搜索"
                    onClick={() => {
                      setSearchOpen(false);
                      setSearchQuery('');
                    }}
                    className="press flex h-6 w-6 items-center justify-center rounded-md text-ink-400 hover:bg-paper-deep hover:text-ink-700"
                  >
                    <Icon name="close" className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}
            </div>

            {/* 右上角清爽工具栏（XMind 风格：样式二级菜单 + 搜索 + 收起/展开 + 放入卡片 + 缩放 + 更多） */}
            <div
              data-no-pan
              className="absolute right-2.5 top-2.5 z-20 flex items-center gap-1.5"
            >
              {/* XMind 样式二级菜单触发器 */}
              <button
                type="button"
                aria-label="打开导图样式面板"
                aria-expanded={stylePanelOpen}
                title="样式：切换结构布局、配色主题、线条与节点样式"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setStylePanelOpen((open) => !open);
                }}
                className={cn(
                  'press inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-[12px] font-medium shadow-card backdrop-blur transition-colors',
                  stylePanelOpen
                    ? 'border-accent-400 bg-accent-600 text-white'
                    : 'border-line bg-surface/95 text-ink-800 hover:bg-paper-deep',
                )}
              >
                <Icon name="highlight" className="h-3.5 w-3.5" />
                <span>样式</span>
              </button>

              {/* 导图内搜索 */}
              <button
                type="button"
                aria-label="在导图内搜索主题"
                title="搜索主题或附件（Ctrl/⌘ F）"
                onClick={() => setSearchOpen((open) => !open)}
                className={cn(
                  'press flex h-8 w-8 items-center justify-center rounded-xl border shadow-card backdrop-blur transition-colors',
                  searchOpen
                    ? 'border-accent-300 bg-accent-50 text-accent-700'
                    : 'border-line bg-surface/95 text-ink-600 hover:bg-paper-deep',
                )}
              >
                <Icon name="scan" className="h-3.5 w-3.5" />
              </button>

              {/* 一键展开 / 收起 */}
              {hasAnyCollapsible ? (
                <button
                  type="button"
                  title={hasAnyCollapsed ? '展开全部分支' : '收起二级及以下分支'}
                  aria-label={hasAnyCollapsed ? '展开全部分支' : '收起全部分支'}
                  onClick={() => actions.setAllViewNodesCollapsed(activeView.id, !hasAnyCollapsed)}
                  className="press inline-flex h-8 items-center gap-1 rounded-xl border border-line bg-surface/95 px-2 text-[11.5px] font-medium text-ink-700 shadow-card backdrop-blur hover:bg-paper-deep"
                >
                  <Icon
                    name={hasAnyCollapsed ? 'chevronDown' : 'chevronUp'}
                    className="h-3.5 w-3.5 text-ink-500"
                  />
                  <span className="hidden min-[900px]:inline">
                    {hasAnyCollapsed ? '展开' : '收起'}
                  </span>
                </button>
              ) : null}

              {/* + 放入卡片 */}
              <button
                type="button"
                aria-label="打开卡片仓，把卡片挂载到导图节点"
                title="放入卡片：拖到任一节点即挂为附件"
                onClick={() => openShelf(shelfParentId)}
                className="press inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-xl bg-accent-600 px-2.5 text-[12px] font-semibold text-white shadow-card transition-colors hover:bg-accent-700"
              >
                <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
                <span className="hidden min-[760px]:inline">放入卡片</span>
              </button>

              {/* 画布工具菜单（居中 / 适配全图 / 快捷键），与视图菜单图标区分 */}
              <div ref={moreMenuRef} className="relative">
                <button
                  type="button"
                  aria-label="导图画布工具"
                  title="画布工具（居中 / 适配全图 / 快捷键）"
                  aria-expanded={moreMenuOpen}
                  onClick={() => setMoreMenuOpen((open) => !open)}
                  className={cn(
                    'press flex h-8 w-8 items-center justify-center rounded-xl border shadow-card backdrop-blur transition-colors',
                    moreMenuOpen
                      ? 'border-accent-300 bg-accent-50 text-accent-700'
                      : 'border-line bg-surface/95 text-ink-600 hover:bg-paper-deep',
                  )}
                >
                  <Icon name="layers" className="h-3.5 w-3.5" />
                </button>
                {moreMenuOpen ? (
                  <div
                    role="menu"
                    className="absolute right-0 top-[calc(100%+8px)] z-30 w-52 rounded-xl border border-line bg-surface p-1.5 text-[12px] shadow-float"
                  >
                    <MenuButton
                      label="居中中心主题"
                      shortcut="Ctrl 1"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        centerOnRootAt100();
                      }}
                    />
                    <MenuButton
                      label="适配全图"
                      shortcut="Ctrl 0"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        resetView();
                      }}
                    />
                    <MenuButton
                      label={minimapOpen ? '隐藏小地图导航' : '显示小地图导航'}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setMinimapOpen((open) => !open);
                      }}
                    />
                    <div className="my-1 h-px bg-line-soft" />
                    <MenuButton
                      label={styleConfig.freeBranchLayout ? '关闭分支自由布局' : '开启分支自由布局'}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        actions.setMindmapStyle(activeView.id, {
                          freeBranchLayout: !styleConfig.freeBranchLayout,
                        });
                      }}
                    />
                    {freePositionedNodeCount > 0 ? (
                      <MenuButton
                        label={`重置分支位置 (${freePositionedNodeCount})`}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          actions.resetMindmapFreePositions(activeView.id);
                        }}
                      />
                    ) : null}
                    <MenuButton
                      label="复制 Markdown 大纲"
                      onClick={() => void handleCopyMarkdownOutline()}
                    />
                    <div className="my-1 h-px bg-line-soft" />
                    <MenuButton
                      label="快捷键说明"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setShortcutsOpen(true);
                      }}
                    />
                  </div>
                ) : null}
              </div>

              {viewActionsSlot ? (
                <div className="inline-flex h-8 items-center rounded-xl border border-line bg-surface/95 px-0.5 shadow-card backdrop-blur">
                  {viewActionsSlot}
                </div>
              ) : null}
            </div>

            {/* XMind 格式二级侧栏面板（节点样式 / 画布与全局样式） */}
            {stylePanelOpen ? (
              <MindMapStylePanel
                tab={stylePanelTab}
                onTabChange={setStylePanelTab}
                onClose={() => setStylePanelOpen(false)}
                selectedNode={selectedNode ?? null}
                layoutMode={layoutMode}
                styleConfig={styleConfig}
                customStyledNodeCount={customStyledNodeCount}
                freePositionedNodeCount={freePositionedNodeCount}
                onLayoutChange={(mode) => actions.setMindmapLayout(activeView.id, mode)}
                onStyleChange={(patch) => actions.setMindmapStyle(activeView.id, patch)}
                onNodeStyleChange={(nodeId, patch) => actions.updateViewNodeStyle(nodeId, patch)}
                onApplyToSiblings={(nodeId) => actions.applyNodeStyleToSiblings(nodeId)}
                onResetNodeStyle={(nodeId) => actions.resetViewNodeStyle(nodeId)}
                onResetAllNodeStyles={() => actions.resetAllViewNodeStyles(activeView.id)}
                onResetNodeFreePosition={(nodeId) => actions.setViewNodeFreePosition(nodeId, null, null)}
                onResetAllFreePositions={() => actions.resetMindmapFreePositions(activeView.id)}
              />
            ) : null}

            {/* 左下角：小地图导航 + 安静统计胶囊 */}
            <div
              data-no-pan
              className="absolute bottom-3 left-3 z-20 hidden flex-col items-start gap-2 min-[960px]:flex"
            >
              {minimapOpen && viewport.width > 0 && viewport.height > 0 ? (
                <MindMapMinimap
                  layout={layout}
                  camera={camera}
                  viewport={viewport}
                  selectedNodeId={selectedNodeId}
                  isDark={canvasSurface.isDark}
                  onNavigate={(nextX, nextY) => {
                    setAnimateCamera(false);
                    setCamera((prev) => ({ ...prev, x: nextX, y: nextY }));
                  }}
                />
              ) : null}
              <div className="flex items-center gap-1.5">
                <div className="pointer-events-none rounded-lg border border-line-soft bg-surface/85 px-2 py-1 font-mono text-[10.5px] tabular-nums text-ink-500 shadow-xs backdrop-blur">
                  {allNodes.length} 主题 · {viewCards.length} 附件
                </div>
                <button
                  type="button"
                  aria-label={minimapOpen ? '收起导图小地图' : '展开导图小地图'}
                  aria-pressed={minimapOpen}
                  title="导图缩略导航（小地图）"
                  onClick={() => setMinimapOpen((open) => !open)}
                  className={cn(
                    'press rounded-lg border px-2 py-1 text-[10.5px] font-medium shadow-xs backdrop-blur transition-colors',
                    minimapOpen
                      ? 'border-accent-400 bg-accent-600 text-white'
                      : 'border-line-soft bg-surface/85 text-ink-500 hover:bg-surface hover:text-ink-800',
                  )}
                >
                  小地图
                </button>
              </div>
            </div>

            {/* 右下角：统一缩放与适配全图控件（与白板 / 图谱位置一致） */}
            <div
              data-no-pan
              className={cn(
                'absolute right-3 z-20 flex items-center gap-0.5 whitespace-nowrap rounded-xl border border-line bg-surface/95 p-0.5 shadow-card backdrop-blur',
                selectedNode && !editingNodeId && !state.ui.cardShelf ? 'bottom-14 min-[960px]:bottom-3' : 'bottom-3',
              )}
              aria-label="导图缩放"
            >
              <button
                type="button"
                aria-label="缩小导图"
                title="缩小（Ctrl −）"
                disabled={camera.scale <= MIN_SCALE}
                onClick={() => zoomAtPoint(camera.scale - SCALE_STEP, undefined, undefined, true)}
                className="press flex h-7 w-7 items-center justify-center rounded-lg font-mono text-caption leading-none text-ink-700 hover:bg-paper-deep disabled:pointer-events-none disabled:opacity-30"
              >
                −
              </button>
              <button
                type="button"
                onClick={resetView}
                aria-label="重置导图视图并适配全图"
                title="适配全图（Ctrl 0 / 双击空白）"
                className="press min-w-[2.6rem] rounded-lg px-1 text-center font-mono text-micro tabular-nums text-ink-500 hover:bg-paper-deep hover:text-ink-800"
              >
                {Math.round(camera.scale * 100)}%
              </button>
              <button
                type="button"
                aria-label="放大导图"
                title="放大（Ctrl +）"
                disabled={camera.scale >= MAX_SCALE}
                onClick={() => zoomAtPoint(camera.scale + SCALE_STEP, undefined, undefined, true)}
                className="press flex h-7 w-7 items-center justify-center rounded-lg font-mono text-caption leading-none text-ink-700 hover:bg-paper-deep disabled:pointer-events-none disabled:opacity-30"
              >
                +
              </button>
              <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
              <button
                type="button"
                aria-label="适配全图"
                title="重置视角并适配全部主题 (Ctrl 0)"
                onClick={resetView}
                className="press flex h-7 w-7 items-center justify-center rounded-lg text-ink-600 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="expand" className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* 选中节点底部精简浮动条（色板已收敛进「样式 → 节点样式」，底部更清爽） */}
            {selectedNode && !editingNodeId && !state.ui.cardShelf ? (
              <div data-no-pan className="pointer-events-none absolute inset-x-0 bottom-2.5 z-20 px-2">
                <div className="no-scrollbar pointer-events-auto mx-auto flex max-w-full touch-pan-x items-center gap-1 overflow-x-auto rounded-2xl border border-line bg-surface/95 px-2 py-1 shadow-float backdrop-blur min-[760px]:w-fit">
                  <ActionPill
                    label="+ 子主题"
                    hint="Tab"
                    ariaLabel="添加子主题"
                    onClick={() => createChildAndEdit(selectedNode.id)}
                  />
                  <ActionPill
                    label="+ 同级"
                    hint="Enter"
                    ariaLabel="添加同级主题"
                    disabled={isRootSelected}
                    disabledHint="当前中心主题不能添加同级"
                    onClick={() => createSiblingAndEdit(selectedNode.id)}
                  />
                  <ActionPill
                    label={selectedCardCount > 0 ? `附件 ${selectedCardCount}` : '+ 附件'}
                    hint="Space"
                    ariaLabel="查看或添加节点附件卡片"
                    active={attachmentNodeId === selectedNode.id}
                    onClick={() =>
                      setAttachmentNodeId((prev) =>
                        prev === selectedNode.id ? null : selectedNode.id,
                      )
                    }
                  />
                  <span className="mx-0.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
                  <button
                    type="button"
                    aria-label="打开节点样式设置"
                    title="节点样式（颜色 / 形状 / 文字 / 标记）"
                    onClick={() => {
                      if (stylePanelOpen && stylePanelTab === 'node') {
                        setStylePanelOpen(false);
                      } else {
                        openStylePanel('node');
                      }
                    }}
                    className={cn(
                      'press inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium transition-colors',
                      stylePanelOpen && stylePanelTab === 'node'
                        ? 'bg-accent-600 text-white'
                        : 'text-ink-700 hover:bg-paper-deep hover:text-ink-900',
                    )}
                  >
                    <span
                      className={cn(
                        'h-2.5 w-2.5 rounded-full border border-black/15',
                        selectedNode.color ? NODE_SWATCH_DOT[selectedNode.color] : 'bg-paper',
                      )}
                    />
                    <span>节点样式</span>
                  </button>
                  {canFocusSelected ? (
                    <ActionPill
                      label="专注分支"
                      ariaLabel="专注查看当前分支"
                      onClick={() => {
                        setAttachmentNodeId(null);
                        setFocusBranchId(selectedNode.id);
                      }}
                    />
                  ) : null}
                  <ActionPill
                    label="编辑"
                    hint="F2"
                    ariaLabel="编辑主题名称"
                    onClick={() => startInlineEdit(selectedNode.id)}
                  />
                  <ActionPill
                    label="删除"
                    ariaLabel="删除当前分支"
                    tone="danger"
                    disabled={isRootSelected}
                    disabledHint="中心主题不能删除"
                    onClick={() => actions.deleteViewNode(selectedNode.id)}
                  />
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* 悬停附件胶囊轻预览（零点击扫读有哪些附件卡片） */}
      {hoverAttach && !attachmentNodeId && !cardDrag && !nodeDrag
        ? (() => {
            const entries = cardsByNode.get(hoverAttach.nodeId) ?? [];
            if (entries.length === 0) return null;
            const winW = typeof window !== 'undefined' ? window.innerWidth : 1440;
            const left = Math.max(12, Math.min(winW - 236, hoverAttach.left - 112));
            return createPortal(
              <div
                aria-hidden="true"
                style={{ left, top: hoverAttach.top }}
                className="pointer-events-none fixed z-40 w-56 rounded-xl border border-line bg-surface/98 p-2 text-[11.5px] shadow-float backdrop-blur"
              >
                <p className="mb-1 font-mono text-[10px] text-ink-400">
                  附件卡片 ({entries.length}) · 点按或 Space 展开
                </p>
                <ul className="space-y-1">
                  {entries.slice(0, 4).map((entry) => (
                    <li key={entry.item.id} className="flex items-center gap-1.5 text-ink-800">
                      <span className="h-1 w-1 shrink-0 rounded-full bg-accent-400" />
                      <span className="truncate">{cardLabel(entry.card)}</span>
                    </li>
                  ))}
                  {entries.length > 4 ? (
                    <li className="text-[10.5px] text-ink-400">+{entries.length - 4} 张更多…</li>
                  ) : null}
                </ul>
              </div>,
              document.body,
            );
          })()
        : null}

      {/* 锚定节点附件浮层 */}
      {attachmentAnchor
        ? createPortal(
            <div
              ref={attachmentPopoverRef}
              role="dialog"
              data-no-pan
              aria-label={`「${attachmentAnchor.item.node.title}」的附件卡片`}
              style={{
                left: attachmentAnchor.left,
                top: attachmentAnchor.top,
                width: attachmentAnchor.width,
                maxHeight: attachmentAnchor.maxHeight,
                transform: attachmentAnchor.placeAbove ? 'translateY(-100%)' : undefined,
              }}
              className="fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-float"
            >
              <div className="flex items-center justify-between gap-2 border-b border-line-soft bg-paper/70 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] font-semibold text-ink-900">
                    {attachmentAnchor.item.node.title}
                  </p>
                  <p className="font-mono text-[10.5px] text-ink-400">
                    {(cardsByNode.get(attachmentAnchor.item.node.id) ?? []).length} 张附件卡片
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="关闭附件浮层"
                  onClick={() => setAttachmentNodeId(null)}
                  className="press flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-ink-400 hover:bg-paper-deep hover:text-ink-700"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5 border-b border-line-soft px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    actions.createCardOnMindmapNode(activeView.id, attachmentAnchor.item.node.id);
                    setAttachmentNodeId(null);
                  }}
                  className="press inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-accent-600 px-2.5 py-1.5 text-[12px] font-medium text-white hover:bg-accent-700"
                >
                  <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
                  <span>新建卡片</span>
                </button>
                <button
                  type="button"
                  onClick={() => openShelf(attachmentAnchor.item.node.id)}
                  className="press inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-line bg-paper px-2.5 py-1.5 text-[12px] font-medium text-ink-700 hover:bg-paper-deep"
                >
                  <Icon name="cards" className="h-3.5 w-3.5 text-ink-500" />
                  <span>挂载已有</span>
                </button>
              </div>

              <div data-mindmap-popover-scroll className="min-h-0 flex-1 overflow-y-auto p-1.5">
                {(() => {
                  const entries = cardsByNode.get(attachmentAnchor.item.node.id) ?? [];
                  if (entries.length === 0) {
                    return (
                      <div className="px-3 py-6 text-center text-[12px] text-ink-400">
                        这个主题还没有挂载卡片。
                        <br />
                        点上方「新建卡片」，或从卡片仓拖卡到节点上。
                      </div>
                    );
                  }
                  return entries.map((entry, idx) => {
                    const isCross = Boolean(
                      view.currentVaultId && view.currentVaultId !== entry.card.libraryId,
                    );
                    const summary = cardBriefSummary(entry.card);
                    const isDraggingThis = cardDrag?.itemId === entry.item.id;
                    return (
                      <div
                        key={entry.item.id}
                        onPointerDown={(event) =>
                          handlePopoverCardPointerDown(event, entry, attachmentAnchor.item.node.id)
                        }
                        onClick={() => {
                          if (cardDragRef.current?.active) return;
                          actions.openEditor(entry.card.id, 'peek');
                        }}
                        className={cn(
                          'group flex cursor-pointer items-start gap-2 rounded-xl px-2.5 py-2 transition-colors hover:bg-paper-deep',
                          isDraggingThis && 'opacity-35',
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 shrink-0',
                            entry.card.cardType === 'interactive'
                              ? 'text-accent-500'
                              : isCross
                                ? 'text-indigo-500'
                                : 'text-ink-400',
                          )}
                        >
                          <Icon
                            name={
                              entry.card.cardType === 'interactive'
                                ? 'sparkle'
                                : isCross
                                  ? 'arrowUpRight'
                                  : 'stream'
                            }
                            className="h-3.5 w-3.5"
                          />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[12.5px] font-medium text-ink-900">
                            {cardLabel(entry.card)}
                          </p>
                          {summary ? (
                            <p className="mt-0.5 truncate text-[11px] text-ink-400">{summary}</p>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                          {entries.length > 1 && idx > 0 ? (
                            <button
                              type="button"
                              title="上移"
                              aria-label="上移卡片"
                              onClick={(event) => {
                                event.stopPropagation();
                                actions.moveViewCardToNode(
                                  entry.item.id,
                                  attachmentAnchor.item.node.id,
                                  entries[idx - 1]!.item.id,
                                );
                              }}
                              className="press flex h-6 w-6 items-center justify-center rounded-md text-ink-400 hover:bg-surface hover:text-ink-700"
                            >
                              <Icon name="chevronUp" className="h-3 w-3" />
                            </button>
                          ) : null}
                          {entries.length > 1 && idx < entries.length - 1 ? (
                            <button
                              type="button"
                              title="下移"
                              aria-label="下移卡片"
                              onClick={(event) => {
                                event.stopPropagation();
                                const afterNext = entries[idx + 2]?.item.id ?? null;
                                actions.moveViewCardToNode(
                                  entry.item.id,
                                  attachmentAnchor.item.node.id,
                                  afterNext,
                                );
                              }}
                              className="press flex h-6 w-6 items-center justify-center rounded-md text-ink-400 hover:bg-surface hover:text-ink-700"
                            >
                              <Icon name="chevronDown" className="h-3 w-3" />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            title="从此节点移出（主库原卡保留）"
                            aria-label="取消挂载卡片"
                            onClick={(event) => {
                              event.stopPropagation();
                              actions.unmountViewItem(entry.item.id);
                            }}
                            className="press flex h-6 w-6 items-center justify-center rounded-md text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Icon name="close" className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>

              {(cardsByNode.get(attachmentAnchor.item.node.id)?.length ?? 0) > 0 ? (
                <div className="border-t border-line-soft bg-paper/50 px-3 py-1.5 text-[10.5px] text-ink-400">
                  点卡片右侧精读 · 按住卡片可拖到画布其他节点
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}

      {/* 右键菜单 */}
      {contextMenu
        ? (() => {
            const node = allNodes.find((n) => n.id === contextMenu.nodeId);
            const item = layoutNodeMap.get(contextMenu.nodeId);
            if (!node || !item) return null;
            const isRoot = node.parentItemId === null || node.id === effectiveFocusId;
            const count = cardCounts.get(node.id) ?? 0;
            const winW = typeof window !== 'undefined' ? window.innerWidth : 1440;
            const winH = typeof window !== 'undefined' ? window.innerHeight : 900;
            const left = Math.min(contextMenu.x, winW - 224);
            const top = Math.min(contextMenu.y, winH - 380);
            return createPortal(
              <div
                data-mindmap-context-menu
                role="menu"
                style={{ left: Math.max(8, left), top: Math.max(8, top) }}
                className="fixed z-[60] w-52 rounded-xl border border-line bg-surface p-1.5 text-[12.5px] shadow-float"
              >
                <MenuButton
                  label="添加子主题"
                  shortcut="Tab"
                  onClick={() => createChildAndEdit(node.id)}
                />
                {!isRoot ? (
                  <>
                    <MenuButton
                      label="添加同级主题"
                      shortcut="Enter"
                      onClick={() => createSiblingAndEdit(node.id, 'after')}
                    />
                    <MenuButton
                      label="在上方插入同级"
                      shortcut="⇧Enter"
                      onClick={() => createSiblingAndEdit(node.id, 'before')}
                    />
                  </>
                ) : null}
                <MenuButton
                  label="编辑文字"
                  shortcut="F2"
                  onClick={() => startInlineEdit(node.id)}
                />
                <MenuButton
                  label="节点样式…"
                  onClick={() => openStylePanel('node')}
                />
                <div className="my-1 h-px bg-line-soft" />
                <MenuButton
                  label="新建附件卡片"
                  onClick={() => {
                    setContextMenu(null);
                    actions.createCardOnMindmapNode(activeView.id, node.id);
                  }}
                />
                <MenuButton
                  label="挂载已有卡片"
                  onClick={() => openShelf(node.id)}
                />
                {count > 0 ? (
                  <MenuButton
                    label={`查看附件卡片 (${count})`}
                    shortcut="Space"
                    onClick={() => {
                      setContextMenu(null);
                      setAttachmentNodeId(node.id);
                    }}
                  />
                ) : null}
                <div className="my-1 h-px bg-line-soft" />
                {!isRoot ? (
                  <MenuButton
                    label="复制分支"
                    shortcut="Ctrl D"
                    onClick={() => {
                      setContextMenu(null);
                      actions.duplicateViewNodeSubtree(node.id);
                    }}
                  />
                ) : null}
                {item.hasChildren && !isRoot ? (
                  <>
                    <MenuButton
                      label="专注查看此分支"
                      onClick={() => {
                        setContextMenu(null);
                        setFocusBranchId(node.id);
                      }}
                    />
                    <MenuButton
                      label={node.isCollapsed ? '展开子分支' : '折叠子分支'}
                      shortcut="/"
                      onClick={() => {
                        setContextMenu(null);
                        actions.toggleViewNodeCollapse(node.id);
                      }}
                    />
                  </>
                ) : null}
                {!isRoot && (node.freeOffset || node.freeSide) ? (
                  <MenuButton
                    label="恢复自动位置"
                    onClick={() => {
                      setContextMenu(null);
                      actions.setViewNodeFreePosition(node.id, null, null);
                    }}
                  />
                ) : null}
                {!isRoot ? (
                  <>
                    <div className="my-1 h-px bg-line-soft" />
                    <MenuButton
                      label="删除分支"
                      shortcut="Del"
                      danger
                      onClick={() => {
                        setContextMenu(null);
                        actions.deleteViewNode(node.id);
                      }}
                    />
                  </>
                ) : null}
              </div>,
              document.body,
            );
          })()
        : null}

      {/* 画布空白区右键菜单（对照 XMind 画布右键） */}
      {canvasContextMenu
        ? (() => {
            const winW = typeof window !== 'undefined' ? window.innerWidth : 1440;
            const winH = typeof window !== 'undefined' ? window.innerHeight : 900;
            const left = Math.min(canvasContextMenu.x, winW - 224);
            const top = Math.min(canvasContextMenu.y, winH - 320);
            return createPortal(
              <div
                data-mindmap-canvas-menu
                role="menu"
                style={{ left: Math.max(8, left), top: Math.max(8, top) }}
                className="fixed z-[60] w-52 rounded-xl border border-line bg-surface p-1.5 text-[12.5px] shadow-float"
              >
                <MenuButton
                  label="画布与全局样式…"
                  onClick={() => {
                    setCanvasContextMenu(null);
                    openStylePanel('canvas');
                  }}
                />
                <MenuButton
                  label="居中中心主题"
                  shortcut="Ctrl 1"
                  onClick={() => {
                    setCanvasContextMenu(null);
                    centerOnRootAt100();
                  }}
                />
                <MenuButton
                  label="适配全图"
                  shortcut="Ctrl 0"
                  onClick={() => {
                    setCanvasContextMenu(null);
                    resetView();
                  }}
                />
                {hasAnyCollapsible ? (
                  <MenuButton
                    label={hasAnyCollapsed ? '展开全部分支' : '收起二级及以下分支'}
                    onClick={() => {
                      setCanvasContextMenu(null);
                      actions.setAllViewNodesCollapsed(activeView.id, !hasAnyCollapsed);
                    }}
                  />
                ) : null}
                <div className="my-1 h-px bg-line-soft" />
                <MenuButton
                  label={styleConfig.freeBranchLayout ? '关闭分支自由布局' : '开启分支自由布局'}
                  onClick={() => {
                    setCanvasContextMenu(null);
                    actions.setMindmapStyle(activeView.id, {
                      freeBranchLayout: !styleConfig.freeBranchLayout,
                    });
                  }}
                />
                {freePositionedNodeCount > 0 ? (
                  <MenuButton
                    label={`重置分支位置 (${freePositionedNodeCount})`}
                    onClick={() => {
                      setCanvasContextMenu(null);
                      actions.resetMindmapFreePositions(activeView.id);
                    }}
                  />
                ) : null}
                <MenuButton
                  label={minimapOpen ? '隐藏小地图' : '显示小地图'}
                  onClick={() => {
                    setCanvasContextMenu(null);
                    setMinimapOpen((open) => !open);
                  }}
                />
                <div className="my-1 h-px bg-line-soft" />
                <MenuButton
                  label="复制 Markdown 大纲"
                  onClick={() => {
                    setCanvasContextMenu(null);
                    void handleCopyMarkdownOutline();
                  }}
                />
              </div>,
              document.body,
            );
          })()
        : null}

      {/* 快捷键小抄浮窗 */}
      {shortcutsOpen
        ? createPortal(
            <div
              data-mindmap-shortcuts-dialog
              role="dialog"
              aria-label="导图快捷键"
              className="fixed right-4 top-14 z-[60] w-72 rounded-2xl border border-line bg-surface p-3.5 text-caption shadow-float"
            >
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-ink-900">导图快捷操作</span>
                <button
                  type="button"
                  aria-label="关闭快捷键说明"
                  onClick={() => setShortcutsOpen(false)}
                  className="press flex h-6 w-6 items-center justify-center rounded-lg text-ink-400 hover:bg-paper-deep hover:text-ink-700"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              </div>
              <dl className="space-y-1.5 text-[11.5px]">
                <ShortcutRow kbd="Tab" desc="添加子主题" />
                <ShortcutRow kbd="Enter" desc="添加同级主题" />
                <ShortcutRow kbd="Shift+Enter" desc="在上方插入同级" />
                <ShortcutRow kbd="双击 / F2" desc="原地编辑文字" />
                <ShortcutRow kbd="↑ ↓ ← →" desc="节点漫游" />
                <ShortcutRow kbd="Alt + ↑↓" desc="同级上下调序" />
                <ShortcutRow kbd="Space" desc="查看 / 添加附件卡片" />
                <ShortcutRow kbd="Ctrl/⌘ F" desc="搜索主题或附件" />
                <ShortcutRow kbd="Ctrl/⌘ D" desc="复制分支（含子树）" />
                <ShortcutRow kbd="Ctrl/⌘ C / V" desc="复制 / 粘贴分支子树" />
                <ShortcutRow kbd="/" desc="折叠 / 展开分支" />
                <ShortcutRow kbd="Del" desc="删除选中节点" />
                <ShortcutRow kbd="Ctrl/⌘ 0 / 1" desc="适配全图 / 居中 100%" />
                <ShortcutRow kbd="滚轮 / Ctrl+滚轮" desc="平移 / 缩放画布" />
                <ShortcutRow kbd="拖动节点" desc="改父级 / 自由布局下任意定位" />
              </dl>
            </div>,
            document.body,
          )
        : null}

      {/* 节点拖拽幽灵（仅重组模式显示；自由布局下整棵子树实时跟随拖拽） */}
      {nodeDrag && !nodeDrag.isFreeMove
        ? createPortal(
            <div
              aria-hidden="true"
              style={{ left: nodeDrag.clientX + 12, top: nodeDrag.clientY + 12 }}
              className="pointer-events-none fixed z-[70] max-w-[220px] truncate rounded-xl border-2 border-accent-500 bg-surface/95 px-3 py-1.5 text-[12.5px] font-medium text-ink-900 shadow-float"
            >
              {nodeDrag.title}
            </div>,
            document.body,
          )
        : null}

      {/* 附件卡片拖拽改挂幽灵 */}
      {cardDrag
        ? createPortal(
            <div
              aria-hidden="true"
              style={{ left: cardDrag.clientX + 12, top: cardDrag.clientY + 12 }}
              className="pointer-events-none fixed z-[75] flex max-w-[240px] items-center gap-1.5 rounded-xl border-2 border-accent-500 bg-surface/95 px-3 py-1.5 text-[12px] font-medium text-ink-900 shadow-float"
            >
              <Icon name="cards" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
              <span className="truncate">{cardDrag.cardTitle}</span>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 子组件
// ---------------------------------------------------------------------------

interface ActionPillProps {
  label: string;
  hint?: string;
  ariaLabel: string;
  disabled?: boolean;
  disabledHint?: string;
  active?: boolean;
  tone?: 'default' | 'danger';
  onClick: () => void;
}

function ActionPill({
  label,
  hint,
  ariaLabel,
  disabled = false,
  disabledHint,
  active = false,
  tone = 'default',
  onClick,
}: ActionPillProps) {
  return (
    <button
      type="button"
      aria-label={disabled && disabledHint ? `${ariaLabel}（${disabledHint}）` : ariaLabel}
      title={disabled && disabledHint ? disabledHint : hint ? `${ariaLabel}（${hint}）` : ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'press inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-35',
        active
          ? 'bg-accent-600 text-white'
          : tone === 'danger'
            ? 'text-rose-600 hover:bg-rose-50'
            : 'text-ink-700 hover:bg-paper-deep hover:text-ink-900',
      )}
    >
      <span>{label}</span>
      {hint && !active ? (
        <span className="hidden font-mono text-[10px] text-ink-400 min-[900px]:inline">
          {hint}
        </span>
      ) : null}
    </button>
  );
}

function MenuButton({
  label,
  shortcut,
  danger = false,
  onClick,
}: {
  label: string;
  shortcut?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
        danger
          ? 'text-rose-600 hover:bg-rose-50'
          : 'text-ink-700 hover:bg-paper-deep hover:text-ink-900',
      )}
    >
      <span>{label}</span>
      {shortcut ? <span className="font-mono text-[10.5px] text-ink-400">{shortcut}</span> : null}
    </button>
  );
}

function ShortcutRow({ kbd, desc }: { kbd: string; desc: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-ink-600">{desc}</dt>
      <dd className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-700">
        {kbd}
      </dd>
    </div>
  );
}

/** XMind 风格可点击/拖拽导图缩略小地图。 */
function MindMapMinimap({
  layout,
  camera,
  viewport,
  selectedNodeId,
  isDark,
  onNavigate,
}: {
  layout: LayoutResult;
  camera: Camera;
  viewport: { width: number; height: number };
  selectedNodeId: string | null;
  isDark: boolean;
  onNavigate: (cameraX: number, cameraY: number) => void;
}) {
  const MAP_W = 168;
  const MAP_H = 104;
  const PAD = 8;
  const draggingRef = useRef(false);

  const worldW = Math.max(1, layout.width);
  const worldH = Math.max(1, layout.height);
  const fitScale = Math.min((MAP_W - PAD * 2) / worldW, (MAP_H - PAD * 2) / worldH);
  const offsetX = (MAP_W - worldW * fitScale) / 2;
  const offsetY = (MAP_H - worldH * fitScale) / 2;

  // 当前视口对应的世界矩形
  const visLeft = -camera.x / camera.scale;
  const visTop = -camera.y / camera.scale;
  const visW = viewport.width / camera.scale;
  const visH = viewport.height / camera.scale;

  const rectX = offsetX + visLeft * fitScale;
  const rectY = offsetY + visTop * fitScale;
  const rectW = Math.max(10, visW * fitScale);
  const rectH = Math.max(8, visH * fitScale);

  const jumpToPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const mx = event.clientX - box.left;
    const my = event.clientY - box.top;
    const targetWorldX = (mx - offsetX) / fitScale;
    const targetWorldY = (my - offsetY) / fitScale;
    onNavigate(
      viewport.width / 2 - targetWorldX * camera.scale,
      viewport.height / 2 - targetWorldY * camera.scale,
    );
  };

  return (
    <div
      className={cn(
        'overflow-hidden rounded-xl border shadow-float backdrop-blur',
        isDark
          ? 'border-slate-700 bg-[#0F172A]/90'
          : 'border-line bg-surface/95',
      )}
    >
      <svg
        width={MAP_W}
        height={MAP_H}
        viewBox={`0 0 ${MAP_W} ${MAP_H}`}
        className="block cursor-crosshair select-none"
        aria-label="导图缩略导航：点击或拖动平移视野"
        onPointerDown={(event) => {
          event.stopPropagation();
          draggingRef.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          jumpToPointer(event);
        }}
        onPointerMove={(event) => {
          if (!draggingRef.current) return;
          event.stopPropagation();
          jumpToPointer(event);
        }}
        onPointerUp={(event) => {
          draggingRef.current = false;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
      >
        {/* 微缩连线 */}
        {layout.edges.map((edge) => (
          <line
            key={edge.id}
            x1={offsetX + edge.fromX * fitScale}
            y1={offsetY + edge.fromY * fitScale}
            x2={offsetX + edge.toX * fitScale}
            y2={offsetY + edge.toY * fitScale}
            stroke={isDark ? 'rgba(148,163,184,0.35)' : 'rgba(100,116,139,0.35)'}
            strokeWidth={edge.depth === 0 ? 1.1 : 0.7}
          />
        ))}
        {/* 微缩节点 */}
        {layout.nodes.map((item) => {
          const isSel = item.node.id === selectedNodeId;
          const fill = isSel
            ? '#0284C7'
            : item.depth === 0
              ? isDark
                ? '#38BDF8'
                : '#1F2328'
              : isDark
                ? '#64748B'
                : '#94A3B8';
          return (
            <rect
              key={item.node.id}
              x={offsetX + item.x * fitScale}
              y={offsetY + item.y * fitScale}
              width={Math.max(3, item.width * fitScale)}
              height={Math.max(2, item.height * fitScale)}
              rx={1.5}
              fill={fill}
            />
          );
        })}
        {/* 当前视口高亮框 */}
        <rect
          x={rectX}
          y={rectY}
          width={rectW}
          height={rectH}
          rx={2}
          fill="rgba(2, 132, 199, 0.14)"
          stroke="#0284C7"
          strokeWidth={1.2}
        />
      </svg>
    </div>
  );
}
