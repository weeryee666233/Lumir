/**
 * 思维导图自动布局（纯函数，无 DOM）。
 *
 * 兼容两套模式：
 * 1. **传统模式（未传 `mode`）**：自左向右固定网格 + 可选 v8 内联叶子槽位，与旧调用 / 旧测试逐像素一致。
 * 2. **XMind 模式（传入 `mode: 'mindmap' | 'logic' | 'org'`）**：
 *    - 卡片作为节点附件（`leafCount` 驱动节点内叠卡胶囊），不再占树枝槽位，彻底避免复杂知识撑散骨架；
 *    - 按层级与文字长度动态测量节点宽高（中心主题 48px / 一级主干 40px / 子主题 34px），
 *      父子节点按实际宽度衔接（无僵硬全局列宽）；
 *    - 支持三种经典 XMind 结构：
 *      - `mindmap`：左右平衡思维导图（中心主题居中，一级分支顺时针左右平衡展开）；
 *      - `logic`：右向逻辑图（从左向右有机展开）；
 *      - `org`：向下组织结构图（自顶向下横向展开）；
 *    - 折叠节点输出 `hiddenDescendantCount`，供画布外侧渲染 XMind 风格 `+N` 折叠计数胶囊。
 */

import {
  MINDMAP_CARD_SCALE_MAX,
  MINDMAP_CARD_SCALE_MIN,
  type MindmapDensity,
  type MindmapLayoutMode,
  type MindmapLineStyle,
  type MindmapLineWidth,
  type NodeFontSize,
  type ViewNodeItem,
} from './types';
import { sortByOrder } from './order';

/** v8 内联叶子卡默认尺寸（px）：宽 196，高 96 刚好放下「来源徽章 + 两行标题 + 一行摘要」。 */
export const LEAF_WIDTH = 196;
export const LEAF_HEIGHT = 96;
/** 叶子卡之间的纵向间距（不同节点错开、比子分支间距略紧凑）。 */
export const LEAF_GAP = 10;

/** 卡片数来源：`Map<nodeId, count>` 或普通对象都收（UI 用 Map，测试可以传字面量）。 */
export type LeafCountSource = ReadonlyMap<string, number> | Readonly<Record<string, number>>;

export type LayoutSide = 'center' | 'right' | 'left';

export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  /** 同级水平间距（层间距） */
  hGap: number;
  /** 兄弟节点垂直间距 */
  vGap: number;
  /** 画布内边距 */
  paddingX: number;
  paddingY: number;
  /** 不同根之间的额外间距 */
  rootGap: number;
  /** v8：每个分支节点下挂载的卡片数；传统模式下排叶子槽位，XMind 模式下只作附件计数。 */
  cardCounts?: LeafCountSource;
  /** v8：内联叶子卡宽度 */
  leafWidth: number;
  /** v8：内联叶子卡高度 */
  leafHeight: number;
  /** v8：叶子卡纵向间距 */
  leafGap: number;
  /**
   * v3.2：叶片卡显示比例（1 = 标准 196×96，0.7–1.4）。只缩放叶子槽位宽高与叶子间距，
   * 不影响节点尺寸 / 层间距；缺省 = 1。
   */
  cardScale?: number;
  /**
   * XMind 布局结构：不传时走传统 v8 固定网格（兼容旧单测）；
   * 传入 'mindmap' | 'logic' | 'logic_left' | 'org' | 'tree' | 'timeline' 时启用动态节点尺寸 + 纯附件模式。
   */
  mode?: MindmapLayoutMode;
  /** XMind 布局间距密度（compact 紧凑 / standard 标准 / relaxed 舒展）。 */
  density?: MindmapDensity;
  /** 画布全局默认字号（节点未覆写 fontSize 时生效，用于准确测量宽高）。 */
  defaultFontSize?: NodeFontSize;
  /** 是否启用分支自由布局（为 true 时生效各节点的 freeOffset / freeSide）。 */
  freeBranchLayout?: boolean;
  /** 是否启用自动层级编号（1 / 1.1 / 1.2…）。 */
  autoNumbering?: boolean;
}

export const DEFAULT_LAYOUT: LayoutOptions = {
  nodeWidth: 148,
  nodeHeight: 38,
  hGap: 42,
  vGap: 14,
  paddingX: 20,
  paddingY: 24,
  rootGap: 20,
  leafWidth: LEAF_WIDTH,
  leafHeight: LEAF_HEIGHT,
  leafGap: LEAF_GAP,
  cardScale: 1,
};

export interface LayoutNode {
  node: ViewNodeItem;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 是否有可折叠的内容：传统模式含子分支与卡片；XMind 附件模式下仅表示有子分支。 */
  hasChildren: boolean;
  /** 该分支直属挂载的卡片数（折叠时依然有值，用于附件叠卡徽标）。 */
  leafCount: number;
  /** XMind 模式下该节点所在象限：根 = 'center'，右子树 = 'right'，左子树 = 'left'。 */
  side?: LayoutSide;
  /** 折叠时隐藏的后代分支节点总数（XMind 外侧折叠数字胶囊）。 */
  hiddenDescendantCount?: number;
  /** 所属一级主干序号（0-based，根为 -1），用于连线视觉分层。 */
  branchIndex?: number;
  /** 开启自动编号时的层级序号（例如 '1'、'1.2'；根节点无编号）。 */
  numbering?: string;
  /** 当前是否生效了分支自由位置偏移。 */
  hasFreeOffset?: boolean;
}

export interface LayoutEdge {
  id: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  depth: number;
  /** 连线方向：horizontal 水平 / vertical 垂直 / tree 树状缩进 / timeline 时间轴脊线。 */
  orientation?: 'horizontal' | 'vertical' | 'tree' | 'timeline';
  /** 所属一级主干序号（0-based），用于主干着色或微调线宽。 */
  branchIndex?: number;
  /** 所在象限（便于箭头/高亮定位）。 */
  side?: LayoutSide;
  /** 时间轴中转点坐标（仅 timeline 脊线分支使用）。 */
  midX?: number;
  midY?: number;
}

/** v8：内联卡片叶子卡的槽位矩形（世界坐标，叶子卡按此绝对定位）。 */
export interface LeafSlot {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutResult {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
  /**
   * v8：按分支节点分组的叶子卡槽位，顺序与 `selectViewNodeCards` / 卡片 sortOrder 一致。
   * 可选是为了让 `EMPTY_LAYOUT` 保持 v7 的精确形状（空视图不需要叶子）。
   */
  leafSlots?: Map<string, LeafSlot[]>;
}

export const EMPTY_LAYOUT: LayoutResult = { nodes: [], edges: [], width: 0, height: 0 };

/** 把一个视图里的分支节点按 parentItemId 分组（null = 根层）。 */
export function buildChildrenIndex(nodes: readonly ViewNodeItem[]): Map<string | null, ViewNodeItem[]> {
  const index = new Map<string | null, ViewNodeItem[]>();
  for (const node of nodes) {
    const key = node.parentItemId;
    const bucket = index.get(key);
    if (bucket) bucket.push(node);
    else index.set(key, [node]);
  }
  for (const [key, bucket] of index) index.set(key, sortByOrder(bucket));
  return index;
}

function isCountMap(source: LeafCountSource): source is ReadonlyMap<string, number> {
  return typeof (source as ReadonlyMap<string, number>).get === 'function';
}

/** 从 Map / 普通对象里取某个分支的卡片数（容错：负数 / NaN / 小数一律收敛成安全整数）。 */
function readCardCount(source: LeafCountSource | undefined, nodeId: string): number {
  if (!source) return 0;
  const raw = isCountMap(source)
    ? source.get(nodeId)
    : (source as Readonly<Record<string, number>>)[nodeId];
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

/** 叶片比例容错：缺省 / 非法值回落 1，越界 clamp 到 0.7–1.4（与 `ViewConfig.mindmapCardScale` 同口径）。 */
function normalizeCardScale(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1;
  return Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, raw));
}

// ---------------------------------------------------------------------------
// XMind 动态尺寸测量与三态布局引擎（纯函数，无 DOM 依赖）
// ---------------------------------------------------------------------------

/** 估算字符串在给定字号下的渲染像素宽（CJK 约 1.0em，拉丁/数字约 0.58em）。 */
function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0x2e7f) {
      units += 1.02;
    } else if (char === ' ' || char === 'i' || char === 'l' || char === 'I' || char === '.' || char === ',') {
      units += 0.36;
    } else if (code >= 65 && code <= 90) {
      units += 0.68;
    } else {
      units += 0.56;
    }
  }
  return Math.ceil(units * fontSize);
}

/** 按层级、字号档位、标记、编号与文字长度计算 XMind 节点尺寸（含附件徽标预留宽）。 */
export function measureXmindNode(
  title: string,
  depth: number,
  leafCount: number,
  options?: { fontSize?: NodeFontSize; hasMarker?: boolean; bold?: boolean; numbering?: string },
): { width: number; height: number } {
  const safeTitle = title.trim() || '未命名';
  const badgeReserve = leafCount > 0 ? (leafCount >= 10 ? 48 : 42) : 0;
  const markerReserve = options?.hasMarker ? 22 : 0;
  const numberReserve = options?.numbering ? Math.ceil(options.numbering.length * 7 + 12) : 0;
  const sizeDelta = options?.fontSize === 'lg' ? 2.5 : options?.fontSize === 'sm' ? -1.5 : 0;
  const heightDelta = options?.fontSize === 'lg' ? 6 : options?.fontSize === 'sm' ? -4 : 0;
  const boldFactor = options?.bold ? 1.05 : 1;

  if (depth === 0) {
    const font = Math.max(13, 15 + sizeDelta);
    const textW = Math.ceil(estimateTextWidth(safeTitle, font) * boldFactor);
    const width = Math.max(136, Math.min(340, textW + 44 + badgeReserve + markerReserve));
    return { width, height: Math.max(42, 48 + heightDelta) };
  }
  if (depth === 1) {
    const font = Math.max(12, 13.5 + sizeDelta);
    const textW = Math.ceil(estimateTextWidth(safeTitle, font) * boldFactor);
    const width = Math.max(102, Math.min(312, textW + 32 + badgeReserve + markerReserve + numberReserve));
    return { width, height: Math.max(34, 40 + heightDelta) };
  }
  const font = Math.max(11, 12.5 + sizeDelta);
  const textW = Math.ceil(estimateTextWidth(safeTitle, font) * boldFactor);
  const width = Math.max(88, Math.min(296, textW + 26 + badgeReserve + markerReserve + numberReserve));
  return { width, height: Math.max(30, 34 + heightDelta) };
}

/** 预先为整棵树计算层级编号（1 / 1.1 / 1.2…，根节点无编号）。 */
function computeNumberingMap(
  childrenIndex: Map<string | null, ViewNodeItem[]>,
  startNodes: readonly ViewNodeItem[],
): Map<string, string> {
  const map = new Map<string, string>();
  const visited = new Set<string>();
  const walk = (node: ViewNodeItem, prefix: string) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const kids = childrenIndex.get(node.id) ?? [];
    kids.forEach((child, idx) => {
      const code = prefix ? `${prefix}.${idx + 1}` : `${idx + 1}`;
      map.set(child.id, code);
      walk(child, code);
    });
  };
  for (const root of startNodes) walk(root, '');
  return map;
}

function densityFactor(density: MindmapDensity | undefined): number {
  if (density === 'compact') return 0.76;
  if (density === 'relaxed') return 1.3;
  return 1;
}

/** 统计某个节点所有后代分支节点数量（成环保护）。 */
function countDescendants(
  nodeId: string,
  childrenIndex: Map<string | null, ViewNodeItem[]>,
  guard = new Set<string>(),
): number {
  if (guard.has(nodeId)) return 0;
  guard.add(nodeId);
  const children = childrenIndex.get(nodeId) ?? [];
  let total = 0;
  for (const child of children) {
    if (guard.has(child.id)) continue;
    total += 1 + countDescendants(child.id, childrenIndex, guard);
  }
  return total;
}

const XMIND_PADDING_X = 64;
const XMIND_PADDING_Y = 56;
const XMIND_ROOT_HGAP = 60;
const XMIND_BRANCH_HGAP = 42;
const XMIND_MAIN_VGAP = 22;
const XMIND_SUB_VGAP = 12;
const XMIND_ORG_ROOT_VGAP = 58;
const XMIND_ORG_LEVEL_VGAP = 44;
const XMIND_ORG_MAIN_HGAP = 22;
const XMIND_ORG_SUB_HGAP = 14;

interface XmindLayoutConfig {
  cardCounts?: LeafCountSource;
  density?: MindmapDensity;
  defaultFontSize?: NodeFontSize;
  freeBranchLayout?: boolean;
  autoNumbering?: boolean;
}

const XMIND_TREE_INDENT = 34;
const XMIND_TREE_VGAP = 12;
const XMIND_TIMELINE_SPINE_GAP = 42;
const XMIND_TIMELINE_MILESTONE_GAP = 32;

/** 计算水平方向子树（左右平衡 / 右逻辑图 / 左逻辑图），原点可后续整体平移。 */
function layoutHorizontalXmind(
  nodes: readonly ViewNodeItem[],
  mode: 'mindmap' | 'logic' | 'logic_left',
  cfg: XmindLayoutConfig,
): LayoutResult {
  const { cardCounts, density, defaultFontSize, freeBranchLayout, autoNumbering } = cfg;
  const scale = densityFactor(density);
  const rootHGap = Math.round(XMIND_ROOT_HGAP * scale);
  const branchHGap = Math.round(XMIND_BRANCH_HGAP * scale);
  const mainVGap = Math.round(XMIND_MAIN_VGAP * scale);
  const subVGap = Math.round(XMIND_SUB_VGAP * scale);

  const childrenIndex = buildChildrenIndex(nodes);
  const nodeIds = new Set(nodes.map((node) => node.id));
  const roots = childrenIndex.get(null) ?? [];
  const orphans = nodes.filter((node) => node.parentItemId !== null && !nodeIds.has(node.parentItemId));
  const startNodes = [...roots, ...sortByOrder(orphans)];
  const numberingMap = autoNumbering ? computeNumberingMap(childrenIndex, startNodes) : null;

  const reachable = new Set<string>();
  const walkAll = (node: ViewNodeItem) => {
    if (reachable.has(node.id)) return;
    reachable.add(node.id);
    for (const child of childrenIndex.get(node.id) ?? []) walkAll(child);
  };
  for (const node of startNodes) walkAll(node);

  const layoutNodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  const visited = new Set<string>();

  const sizeOf = (node: ViewNodeItem, depth: number) =>
    measureXmindNode(node.title, depth, readCardCount(cardCounts, node.id), {
      fontSize: node.fontSize ?? defaultFontSize,
      hasMarker: Boolean(node.marker),
      bold: node.bold,
      numbering: depth > 0 ? numberingMap?.get(node.id) : undefined,
    });

  /** 先测量子树总高度，便于左右两侧对称居中。 */
  const measureSubtreeHeight = (
    node: ViewNodeItem,
    depth: number,
    seen: Set<string>,
  ): number => {
    if (seen.has(node.id)) return 0;
    seen.add(node.id);
    const { height } = sizeOf(node, depth);
    const allChildren = childrenIndex.get(node.id) ?? [];
    if (node.isCollapsed || allChildren.length === 0) return height;
    const gap = depth === 0 ? mainVGap : subVGap;
    let total = 0;
    let count = 0;
    for (const child of allChildren) {
      if (seen.has(child.id)) continue;
      if (count > 0) total += gap;
      total += measureSubtreeHeight(child, depth + 1, seen);
      count += 1;
    }
    return Math.max(height, total);
  };

  /**
   * 在指定方向（right / left）放置一棵子树：
   * - direction = 'right'：anchorX 为该节点左缘 x；
   * - direction = 'left'：anchorX 为该节点右缘 x（节点向左生长，x = anchorX - width）。
   */
  const placeBranch = (
    node: ViewNodeItem,
    depth: number,
    anchorX: number,
    topY: number,
    direction: 'right' | 'left',
    branchIndex: number,
  ): { height: number; centerY: number } => {
    visited.add(node.id);
    const leafCount = readCardCount(cardCounts, node.id);
    const { width, height } = sizeOf(node, depth);
    const x = direction === 'right' ? anchorX : anchorX - width;
    const allChildren = childrenIndex.get(node.id) ?? [];
    const visibleChildren = node.isCollapsed
      ? []
      : allChildren.filter((child) => !visited.has(child.id));

    const vGap = depth <= 0 ? mainVGap : subVGap;
    const hGap = depth <= 0 ? rootHGap : branchHGap;
    const childAnchorX = direction === 'right' ? x + width + hGap : x - hGap;

    let cursorY = topY;
    const childCenters: number[] = [];
    for (let i = 0; i < visibleChildren.length; i += 1) {
      const child = visibleChildren[i]!;
      const childTop = cursorY;
      const laidOut = placeBranch(child, depth + 1, childAnchorX, childTop, direction, branchIndex);
      childCenters.push(laidOut.centerY);
      cursorY = childTop + laidOut.height + (i < visibleChildren.length - 1 ? vGap : 0);
    }

    const subtreeHeight = visibleChildren.length > 0 ? Math.max(height, cursorY - topY) : height;
    const centerY =
      childCenters.length > 0
        ? (childCenters[0]! + childCenters[childCenters.length - 1]!) / 2
        : topY + subtreeHeight / 2;
    const y = centerY - height / 2;

    layoutNodes.push({
      node,
      depth,
      x,
      y,
      width,
      height,
      hasChildren: allChildren.length > 0,
      leafCount,
      side: direction,
      hiddenDescendantCount: node.isCollapsed && allChildren.length > 0 ? countDescendants(node.id, childrenIndex) : 0,
      branchIndex,
      ...(numberingMap?.get(node.id) ? { numbering: numberingMap.get(node.id) } : {}),
    });

    const fromX = direction === 'right' ? x + width : x;
    visibleChildren.forEach((child, idx) => {
      edges.push({
        id: `${node.id}->${child.id}`,
        fromX,
        fromY: centerY,
        toX: childAnchorX,
        toY: childCenters[idx]!,
        depth,
        orientation: 'horizontal',
        branchIndex,
        side: direction,
      });
    });

    return { height: subtreeHeight, centerY };
  };

  /** 排一棵根树：mindmap 模式左右平衡分布，logic 模式全向右展开。 */
  const placeRoot = (root: ViewNodeItem, topY: number): number => {
    visited.add(root.id);
    const leafCount = readCardCount(cardCounts, root.id);
    const { width: rootW, height: rootH } = sizeOf(root, 0);
    const allChildren = childrenIndex.get(root.id) ?? [];
    const visibleChildren = root.isCollapsed
      ? []
      : allChildren.filter((child) => !visited.has(child.id));

    if (mode === 'logic' || mode === 'logic_left' || (visibleChildren.length <= 1 && !(freeBranchLayout && visibleChildren[0]?.freeSide))) {
      const dir: 'right' | 'left' = mode === 'logic_left' ? 'left' : 'right';
      const childAnchorX = dir === 'right' ? rootW + rootHGap : -rootHGap;
      let cursorY = topY;
      const childCenters: number[] = [];
      visibleChildren.forEach((child, index) => {
        const laidOut = placeBranch(child, 1, childAnchorX, cursorY, dir, index);
        childCenters.push(laidOut.centerY);
        cursorY += laidOut.height + (index < visibleChildren.length - 1 ? mainVGap : 0);
      });
      const totalH = visibleChildren.length > 0 ? Math.max(rootH, cursorY - topY) : rootH;
      const rootCenterY =
        childCenters.length > 0
          ? (childCenters[0]! + childCenters[childCenters.length - 1]!) / 2
          : topY + totalH / 2;
      const rootY = rootCenterY - rootH / 2;

      layoutNodes.push({
        node: root,
        depth: 0,
        x: 0,
        y: rootY,
        width: rootW,
        height: rootH,
        hasChildren: allChildren.length > 0,
        leafCount,
        side: 'center',
        hiddenDescendantCount: root.isCollapsed && allChildren.length > 0 ? countDescendants(root.id, childrenIndex) : 0,
        branchIndex: -1,
      });

      const fromX = dir === 'right' ? rootW : 0;
      visibleChildren.forEach((child, index) => {
        edges.push({
          id: `${root.id}->${child.id}`,
          fromX,
          fromY: rootCenterY,
          toX: childAnchorX,
          toY: childCenters[index]!,
          depth: 0,
          orientation: 'horizontal',
          branchIndex: index,
          side: dir,
        });
      });

      return totalH;
    }

    // XMind 经典左右平衡：开启自由布局时优先尊重节点的 freeSide，否则前 ceil(n/2) 个在右、其余在左
    const splitIndex = Math.ceil(visibleChildren.length / 2);
    const rightEntries: Array<{ child: ViewNodeItem; branchIdx: number }> = [];
    const leftEntries: Array<{ child: ViewNodeItem; branchIdx: number }> = [];
    visibleChildren.forEach((child, idx) => {
      const side = freeBranchLayout && child.freeSide ? child.freeSide : idx < splitIndex ? 'right' : 'left';
      if (side === 'left') leftEntries.push({ child, branchIdx: idx });
      else rightEntries.push({ child, branchIdx: idx });
    });

    const measureSideHeight = (items: Array<{ child: ViewNodeItem; branchIdx: number }>): number => {
      let total = 0;
      items.forEach(({ child }, idx) => {
        if (idx > 0) total += mainVGap;
        total += measureSubtreeHeight(child, 1, new Set([root.id]));
      });
      return total;
    };

    const rightHeight = measureSideHeight(rightEntries);
    const leftHeight = measureSideHeight(leftEntries);
    const totalHeight = Math.max(rootH, rightHeight, leftHeight);
    const centerY = topY + totalHeight / 2;
    const rootY = centerY - rootH / 2;

    layoutNodes.push({
      node: root,
      depth: 0,
      x: 0,
      y: rootY,
      width: rootW,
      height: rootH,
      hasChildren: allChildren.length > 0,
      leafCount,
      side: 'center',
      hiddenDescendantCount: root.isCollapsed && allChildren.length > 0 ? countDescendants(root.id, childrenIndex) : 0,
      branchIndex: -1,
    });

    // 右侧子树
    let rightCursorY = centerY - rightHeight / 2;
    const rightAnchorX = rootW + rootHGap;
    rightEntries.forEach(({ child, branchIdx }) => {
      const laidOut = placeBranch(child, 1, rightAnchorX, rightCursorY, 'right', branchIdx);
      edges.push({
        id: `${root.id}->${child.id}`,
        fromX: rootW,
        fromY: centerY,
        toX: rightAnchorX,
        toY: laidOut.centerY,
        depth: 0,
        orientation: 'horizontal',
        branchIndex: branchIdx,
        side: 'right',
      });
      rightCursorY += laidOut.height + mainVGap;
    });

    // 左侧子树
    let leftCursorY = centerY - leftHeight / 2;
    const leftAnchorX = -rootHGap;
    leftEntries.forEach(({ child, branchIdx }) => {
      const laidOut = placeBranch(child, 1, leftAnchorX, leftCursorY, 'left', branchIdx);
      edges.push({
        id: `${root.id}->${child.id}`,
        fromX: 0,
        fromY: centerY,
        toX: leftAnchorX,
        toY: laidOut.centerY,
        depth: 0,
        orientation: 'horizontal',
        branchIndex: branchIdx,
        side: 'left',
      });
      leftCursorY += laidOut.height + mainVGap;
    });

    return totalHeight;
  };

  let cursorY = 0;
  for (const root of startNodes) {
    if (visited.has(root.id)) continue;
    const h = placeRoot(root, cursorY);
    cursorY += h + 48;
  }

  // 成环兜底
  for (const node of sortByOrder(nodes)) {
    if (visited.has(node.id) || reachable.has(node.id)) continue;
    const h = placeRoot({ ...node, parentItemId: null }, cursorY);
    cursorY += h + 32;
  }

  return finalizeXmindLayout(layoutNodes, edges, Boolean(freeBranchLayout));
}

/** 组织结构图（自顶向下展开）。 */
function layoutOrgXmind(
  nodes: readonly ViewNodeItem[],
  cfg: XmindLayoutConfig,
): LayoutResult {
  const { cardCounts, density, defaultFontSize, freeBranchLayout, autoNumbering } = cfg;
  const scale = densityFactor(density);
  const rootVGap = Math.round(XMIND_ORG_ROOT_VGAP * scale);
  const levelVGap = Math.round(XMIND_ORG_LEVEL_VGAP * scale);
  const mainHGap = Math.round(XMIND_ORG_MAIN_HGAP * scale);
  const subHGap = Math.round(XMIND_ORG_SUB_HGAP * scale);

  const childrenIndex = buildChildrenIndex(nodes);
  const nodeIds = new Set(nodes.map((node) => node.id));
  const roots = childrenIndex.get(null) ?? [];
  const orphans = nodes.filter((node) => node.parentItemId !== null && !nodeIds.has(node.parentItemId));
  const startNodes = [...roots, ...sortByOrder(orphans)];
  const numberingMap = autoNumbering ? computeNumberingMap(childrenIndex, startNodes) : null;

  const reachable = new Set<string>();
  const walkAll = (node: ViewNodeItem) => {
    if (reachable.has(node.id)) return;
    reachable.add(node.id);
    for (const child of childrenIndex.get(node.id) ?? []) walkAll(child);
  };
  for (const node of startNodes) walkAll(node);

  const layoutNodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  const visited = new Set<string>();

  const sizeOf = (node: ViewNodeItem, depth: number) =>
    measureXmindNode(node.title, depth, readCardCount(cardCounts, node.id), {
      fontSize: node.fontSize ?? defaultFontSize,
      hasMarker: Boolean(node.marker),
      bold: node.bold,
      numbering: depth > 0 ? numberingMap?.get(node.id) : undefined,
    });

  const measureSubtreeSpan = (node: ViewNodeItem, depth: number, seen: Set<string>): number => {
    if (seen.has(node.id)) return 0;
    seen.add(node.id);
    const { width } = sizeOf(node, depth);
    if (node.isCollapsed) return width;
    const kids = (childrenIndex.get(node.id) ?? []).filter((c) => !seen.has(c.id));
    if (kids.length === 0) return width;
    const hGap = depth === 0 ? mainHGap : subHGap;
    let totalKids = 0;
    kids.forEach((child, idx) => {
      totalKids += measureSubtreeSpan(child, depth + 1, seen);
      if (idx < kids.length - 1) totalKids += hGap;
    });
    return Math.max(width, totalKids);
  };

  const placeDown = (
    node: ViewNodeItem,
    depth: number,
    leftX: number,
    topY: number,
    branchIndex: number,
  ): { width: number; centerX: number } => {
    visited.add(node.id);
    const leafCount = readCardCount(cardCounts, node.id);
    const { width, height } = sizeOf(node, depth);
    const allChildren = childrenIndex.get(node.id) ?? [];
    const visibleChildren = node.isCollapsed
      ? []
      : allChildren.filter((child) => !visited.has(child.id));

    const vGap = depth === 0 ? rootVGap : levelVGap;
    const hGap = depth === 0 ? mainHGap : subHGap;
    const childTopY = topY + height + vGap;

    // 预估子层总跨度：若父节点比子树更宽，将子树居中对齐到父节点下方，避免父节点向左侵占前一个兄弟节点
    const estimatedChildSpans = visibleChildren.map((child) =>
      measureSubtreeSpan(child, depth + 1, new Set(visited)),
    );
    const totalChildSpan =
      estimatedChildSpans.reduce((acc, w) => acc + w, 0) +
      Math.max(0, visibleChildren.length - 1) * hGap;
    const childStartOffset = totalChildSpan < width ? (width - totalChildSpan) / 2 : 0;

    let cursorX = leftX + childStartOffset;
    const childCenters: number[] = [];
    visibleChildren.forEach((child, idx) => {
      const bIdx = depth === 0 ? idx : branchIndex;
      const laidOut = placeDown(child, depth + 1, cursorX, childTopY, bIdx);
      childCenters.push(laidOut.centerX);
      cursorX += laidOut.width + (idx < visibleChildren.length - 1 ? hGap : 0);
    });

    const actualChildSpan = visibleChildren.length > 0 ? cursorX - (leftX + childStartOffset) : 0;
    const subtreeWidth = Math.max(width, actualChildSpan);
    const rawCenterX =
      childCenters.length > 0
        ? (childCenters[0]! + childCenters[childCenters.length - 1]!) / 2
        : leftX + subtreeWidth / 2;
    const centerX = Math.max(leftX + width / 2, Math.min(leftX + subtreeWidth - width / 2, rawCenterX));
    const x = centerX - width / 2;

    layoutNodes.push({
      node,
      depth,
      x,
      y: topY,
      width,
      height,
      hasChildren: allChildren.length > 0,
      leafCount,
      side: 'center',
      hiddenDescendantCount: node.isCollapsed && allChildren.length > 0 ? countDescendants(node.id, childrenIndex) : 0,
      branchIndex: depth === 0 ? -1 : branchIndex,
      ...(depth > 0 && numberingMap?.get(node.id) ? { numbering: numberingMap.get(node.id) } : {}),
    });

    visibleChildren.forEach((child, idx) => {
      edges.push({
        id: `${node.id}->${child.id}`,
        fromX: centerX,
        fromY: topY + height,
        toX: childCenters[idx]!,
        toY: childTopY,
        depth,
        orientation: 'vertical',
        branchIndex: depth === 0 ? idx : branchIndex,
        side: 'center',
      });
    });

    return { width: subtreeWidth, centerX };
  };

  let cursorX = 0;
  for (const root of startNodes) {
    if (visited.has(root.id)) continue;
    const placed = placeDown(root, 0, cursorX, 0, -1);
    cursorX += placed.width + 64;
  }

  for (const node of sortByOrder(nodes)) {
    if (visited.has(node.id) || reachable.has(node.id)) continue;
    const placed = placeDown({ ...node, parentItemId: null }, 0, cursorX, 0, -1);
    cursorX += placed.width + 48;
  }

  return finalizeXmindLayout(layoutNodes, edges, Boolean(freeBranchLayout));
}

/** 树状图（对照 XMind Tree Chart：节点自上而下逐级缩进展开，清晰紧凑适合大纲阅读）。 */
function layoutTreeXmind(
  nodes: readonly ViewNodeItem[],
  cfg: XmindLayoutConfig,
): LayoutResult {
  const { cardCounts, density, defaultFontSize, freeBranchLayout, autoNumbering } = cfg;
  const scale = densityFactor(density);
  const indentStep = Math.round(XMIND_TREE_INDENT * scale);
  const rowGap = Math.round(XMIND_TREE_VGAP * scale);

  const childrenIndex = buildChildrenIndex(nodes);
  const nodeIds = new Set(nodes.map((node) => node.id));
  const roots = childrenIndex.get(null) ?? [];
  const orphans = nodes.filter((node) => node.parentItemId !== null && !nodeIds.has(node.parentItemId));
  const startNodes = [...roots, ...sortByOrder(orphans)];
  const numberingMap = autoNumbering ? computeNumberingMap(childrenIndex, startNodes) : null;

  const reachable = new Set<string>();
  const walkAll = (node: ViewNodeItem) => {
    if (reachable.has(node.id)) return;
    reachable.add(node.id);
    for (const child of childrenIndex.get(node.id) ?? []) walkAll(child);
  };
  for (const node of startNodes) walkAll(node);

  const layoutNodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  const visited = new Set<string>();

  const sizeOf = (node: ViewNodeItem, depth: number) =>
    measureXmindNode(node.title, depth, readCardCount(cardCounts, node.id), {
      fontSize: node.fontSize ?? defaultFontSize,
      hasMarker: Boolean(node.marker),
      bold: node.bold,
      numbering: depth > 0 ? numberingMap?.get(node.id) : undefined,
    });

  let cursorY = 0;

  const placeTree = (node: ViewNodeItem, depth: number, leftX: number, branchIndex: number) => {
    visited.add(node.id);
    const leafCount = readCardCount(cardCounts, node.id);
    const { width, height } = sizeOf(node, depth);
    const allChildren = childrenIndex.get(node.id) ?? [];
    const visibleChildren = node.isCollapsed
      ? []
      : allChildren.filter((child) => !visited.has(child.id));

    const y = cursorY;
    cursorY += height + rowGap;

    layoutNodes.push({
      node,
      depth,
      x: leftX,
      y,
      width,
      height,
      hasChildren: allChildren.length > 0,
      leafCount,
      side: depth === 0 ? 'center' : 'right',
      hiddenDescendantCount: node.isCollapsed && allChildren.length > 0 ? countDescendants(node.id, childrenIndex) : 0,
      branchIndex: depth === 0 ? -1 : branchIndex,
      ...(depth > 0 && numberingMap?.get(node.id) ? { numbering: numberingMap.get(node.id) } : {}),
    });

    const stemX = leftX + Math.min(20, Math.round(width * 0.25));
    const childX = stemX + indentStep;
    visibleChildren.forEach((child, idx) => {
      const bIdx = depth === 0 ? idx : branchIndex;
      const childTopY = cursorY;
      const childSize = sizeOf(child, depth + 1);
      edges.push({
        id: `${node.id}->${child.id}`,
        fromX: stemX,
        fromY: y + height,
        toX: childX,
        toY: childTopY + childSize.height / 2,
        depth,
        orientation: 'tree',
        branchIndex: bIdx,
        side: 'right',
      });
      placeTree(child, depth + 1, childX, bIdx);
    });
  };

  for (const root of startNodes) {
    if (visited.has(root.id)) continue;
    placeTree(root, 0, 0, -1);
    cursorY += 28;
  }

  for (const node of sortByOrder(nodes)) {
    if (visited.has(node.id) || reachable.has(node.id)) continue;
    placeTree({ ...node, parentItemId: null }, 0, 0, -1);
    cursorY += 24;
  }

  return finalizeXmindLayout(layoutNodes, edges, Boolean(freeBranchLayout));
}

/** 水平时间轴（对照 XMind Timeline：中心主题在左，一级里程碑沿中轴上下交替，子分支向外展开）。 */
function layoutTimelineXmind(
  nodes: readonly ViewNodeItem[],
  cfg: XmindLayoutConfig,
): LayoutResult {
  const { cardCounts, density, defaultFontSize, freeBranchLayout, autoNumbering } = cfg;
  const scale = densityFactor(density);
  const rootHGap = Math.round(XMIND_ROOT_HGAP * scale);
  const branchHGap = Math.round(XMIND_BRANCH_HGAP * 0.85 * scale);
  const subVGap = Math.round(XMIND_SUB_VGAP * scale);
  const spineGap = Math.round(XMIND_TIMELINE_SPINE_GAP * scale);
  const milestoneGap = Math.round(XMIND_TIMELINE_MILESTONE_GAP * scale);

  const childrenIndex = buildChildrenIndex(nodes);
  const nodeIds = new Set(nodes.map((node) => node.id));
  const roots = childrenIndex.get(null) ?? [];
  const orphans = nodes.filter((node) => node.parentItemId !== null && !nodeIds.has(node.parentItemId));
  const startNodes = [...roots, ...sortByOrder(orphans)];
  const numberingMap = autoNumbering ? computeNumberingMap(childrenIndex, startNodes) : null;

  const reachable = new Set<string>();
  const walkAll = (node: ViewNodeItem) => {
    if (reachable.has(node.id)) return;
    reachable.add(node.id);
    for (const child of childrenIndex.get(node.id) ?? []) walkAll(child);
  };
  for (const node of startNodes) walkAll(node);

  const layoutNodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  const visited = new Set<string>();

  const sizeOf = (node: ViewNodeItem, depth: number) =>
    measureXmindNode(node.title, depth, readCardCount(cardCounts, node.id), {
      fontSize: node.fontSize ?? defaultFontSize,
      hasMarker: Boolean(node.marker),
      bold: node.bold,
      numbering: depth > 0 ? numberingMap?.get(node.id) : undefined,
    });

  /** 测量一个里程碑及其向右展开的子树的总宽高（保证相邻里程碑零重叠）。 */
  const measureSubtree = (
    node: ViewNodeItem,
    depth: number,
    seen: Set<string>,
  ): { width: number; height: number } => {
    if (seen.has(node.id)) return { width: 0, height: 0 };
    seen.add(node.id);
    const { width, height } = sizeOf(node, depth);
    const allChildren = childrenIndex.get(node.id) ?? [];
    if (node.isCollapsed || allChildren.length === 0) return { width, height };
    let maxChildW = 0;
    let totalChildH = 0;
    let count = 0;
    for (const child of allChildren) {
      if (seen.has(child.id)) continue;
      const sub = measureSubtree(child, depth + 1, seen);
      maxChildW = Math.max(maxChildW, sub.width);
      if (count > 0) totalChildH += subVGap;
      totalChildH += sub.height;
      count += 1;
    }
    if (count === 0) return { width, height };
    return {
      width: width + branchHGap + maxChildW,
      height: Math.max(height, totalChildH),
    };
  };

  /** 把里程碑及其子分支向右排在给定的 [leftX, topY] 盒内。 */
  const placeRightSubtree = (
    node: ViewNodeItem,
    depth: number,
    leftX: number,
    topY: number,
    branchIndex: number,
  ): { height: number; centerY: number; x: number; y: number; width: number; nodeHeight: number } => {
    visited.add(node.id);
    const leafCount = readCardCount(cardCounts, node.id);
    const { width, height } = sizeOf(node, depth);
    const allChildren = childrenIndex.get(node.id) ?? [];
    const visibleChildren = node.isCollapsed
      ? []
      : allChildren.filter((child) => !visited.has(child.id));

    const childX = leftX + width + branchHGap;
    let cursorY = topY;
    const childCenters: number[] = [];
    visibleChildren.forEach((child, idx) => {
      const laid = placeRightSubtree(child, depth + 1, childX, cursorY, branchIndex);
      childCenters.push(laid.centerY);
      cursorY += laid.height + (idx < visibleChildren.length - 1 ? subVGap : 0);
    });

    const subtreeHeight = visibleChildren.length > 0 ? Math.max(height, cursorY - topY) : height;
    const centerY =
      childCenters.length > 0
        ? (childCenters[0]! + childCenters[childCenters.length - 1]!) / 2
        : topY + subtreeHeight / 2;
    const y = centerY - height / 2;

    layoutNodes.push({
      node,
      depth,
      x: leftX,
      y,
      width,
      height,
      hasChildren: allChildren.length > 0,
      leafCount,
      side: 'right',
      hiddenDescendantCount: node.isCollapsed && allChildren.length > 0 ? countDescendants(node.id, childrenIndex) : 0,
      branchIndex,
      ...(numberingMap?.get(node.id) ? { numbering: numberingMap.get(node.id) } : {}),
    });

    visibleChildren.forEach((child, idx) => {
      edges.push({
        id: `${node.id}->${child.id}`,
        fromX: leftX + width,
        fromY: centerY,
        toX: childX,
        toY: childCenters[idx]!,
        depth,
        orientation: 'horizontal',
        branchIndex,
        side: 'right',
      });
    });

    return { height: subtreeHeight, centerY, x: leftX, y, width, nodeHeight: height };
  };

  let rootCursorY = 0;

  const placeTimelineRoot = (root: ViewNodeItem) => {
    visited.add(root.id);
    const leafCount = readCardCount(cardCounts, root.id);
    const { width: rootW, height: rootH } = sizeOf(root, 0);
    const allChildren = childrenIndex.get(root.id) ?? [];
    const visibleChildren = root.isCollapsed
      ? []
      : allChildren.filter((child) => !visited.has(child.id));

    const measured = visibleChildren.map((child) => measureSubtree(child, 1, new Set([root.id])));
    let maxTopH = 0;
    let maxBottomH = 0;
    measured.forEach((m, idx) => {
      if (idx % 2 === 0) maxTopH = Math.max(maxTopH, m.height);
      else maxBottomH = Math.max(maxBottomH, m.height);
    });

    const topClearance = Math.max(rootH / 2, maxTopH > 0 ? maxTopH + spineGap : rootH / 2);
    const bottomClearance = Math.max(rootH / 2, maxBottomH > 0 ? maxBottomH + spineGap : rootH / 2);
    const spineY = rootCursorY + topClearance;
    const rootY = spineY - rootH / 2;

    layoutNodes.push({
      node: root,
      depth: 0,
      x: 0,
      y: rootY,
      width: rootW,
      height: rootH,
      hasChildren: allChildren.length > 0,
      leafCount,
      side: 'center',
      hiddenDescendantCount: root.isCollapsed && allChildren.length > 0 ? countDescendants(root.id, childrenIndex) : 0,
      branchIndex: -1,
    });

    let cursorX = rootW + rootHGap;
    visibleChildren.forEach((child, idx) => {
      const m = measured[idx]!;
      const isTop = idx % 2 === 0;
      const boxTopY = isTop ? spineY - spineGap - m.height : spineY + spineGap;
      const placed = placeRightSubtree(child, 1, cursorX, boxTopY, idx);
      const anchorX = placed.x + Math.min(26, placed.width / 2);
      const anchorY = isTop ? placed.y + placed.nodeHeight : placed.y;
      edges.push({
        id: `${root.id}->${child.id}`,
        fromX: rootW,
        fromY: spineY,
        toX: anchorX,
        toY: anchorY,
        depth: 0,
        orientation: 'timeline',
        branchIndex: idx,
        side: 'right',
        midX: anchorX,
        midY: spineY,
      });
      cursorX += m.width + milestoneGap;
    });

    rootCursorY = spineY + bottomClearance + 48;
  };

  for (const root of startNodes) {
    if (visited.has(root.id)) continue;
    placeTimelineRoot(root);
  }

  for (const node of sortByOrder(nodes)) {
    if (visited.has(node.id) || reachable.has(node.id)) continue;
    placeTimelineRoot({ ...node, parentItemId: null });
  }

  return finalizeXmindLayout(layoutNodes, edges, Boolean(freeBranchLayout));
}

/**
 * 分支自由布局后处理：
 * - 当 `freeBranchLayout` 开启时，把各节点 `freeOffset` 累加并传递给其整棵子树；
 * - 按移动后的真实矩形重算父子连线锚点（跨侧拖拽自动切换左右连线端口）；
 * - 最后统一 `normalizeBounds` 平移到正坐标包围盒。
 */
function finalizeXmindLayout(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  freeBranchLayout: boolean,
): LayoutResult {
  if (nodes.length === 0) return EMPTY_LAYOUT;
  if (!freeBranchLayout) return normalizeBounds(nodes, edges);

  const byId = new Map(nodes.map((item) => [item.node.id, item]));
  const hasAnyOffset = nodes.some(
    (item) => item.depth > 0 && Boolean(item.node.freeOffset && (item.node.freeOffset.x !== 0 || item.node.freeOffset.y !== 0)),
  );
  if (!hasAnyOffset) return normalizeBounds(nodes, edges);

  const accOffsetMemo = new Map<string, { x: number; y: number }>();
  const resolveAccOffset = (id: string, guard = new Set<string>()): { x: number; y: number } => {
    const cached = accOffsetMemo.get(id);
    if (cached) return cached;
    if (guard.has(id)) return { x: 0, y: 0 };
    guard.add(id);
    const item = byId.get(id);
    if (!item || item.depth === 0) {
      const zero = { x: 0, y: 0 };
      accOffsetMemo.set(id, zero);
      return zero;
    }
    const parentAcc = item.node.parentItemId
      ? resolveAccOffset(item.node.parentItemId, guard)
      : { x: 0, y: 0 };
    const own = item.node.freeOffset ?? { x: 0, y: 0 };
    const total = { x: parentAcc.x + own.x, y: parentAcc.y + own.y };
    accOffsetMemo.set(id, total);
    return total;
  };

  const shiftedNodes: LayoutNode[] = nodes.map((item) => {
    const acc = resolveAccOffset(item.node.id);
    const hasOwn = Boolean(
      item.depth > 0 && item.node.freeOffset && (item.node.freeOffset.x !== 0 || item.node.freeOffset.y !== 0),
    );
    return {
      ...item,
      x: item.x + acc.x,
      y: item.y + acc.y,
      ...(hasOwn ? { hasFreeOffset: true } : {}),
    };
  });

  const shiftedById = new Map(shiftedNodes.map((item) => [item.node.id, item]));
  const updatedEdges: LayoutEdge[] = edges.map((edge) => {
    const sep = edge.id.indexOf('->');
    if (sep < 0) return edge;
    const parentId = edge.id.slice(0, sep);
    const childId = edge.id.slice(sep + 2);
    const p = shiftedById.get(parentId);
    const c = shiftedById.get(childId);
    if (!p || !c) return edge;

    const pCenterX = p.x + p.width / 2;
    const pCenterY = p.y + p.height / 2;
    const cCenterX = c.x + c.width / 2;
    const cCenterY = c.y + c.height / 2;

    if (edge.orientation === 'vertical') {
      if (cCenterY < pCenterY) {
        return { ...edge, fromX: pCenterX, fromY: p.y, toX: cCenterX, toY: c.y + c.height };
      }
      return { ...edge, fromX: pCenterX, fromY: p.y + p.height, toX: cCenterX, toY: c.y };
    }

    if (edge.orientation === 'tree') {
      if (c.x + c.width < p.x) {
        return {
          ...edge,
          orientation: 'horizontal',
          fromX: p.x,
          fromY: pCenterY,
          toX: c.x + c.width,
          toY: cCenterY,
        };
      }
      const stemX = p.x + Math.min(20, Math.round(p.width * 0.25));
      return { ...edge, fromX: stemX, fromY: p.y + p.height, toX: c.x, toY: cCenterY };
    }

    if (edge.orientation === 'timeline') {
      const anchorX = c.x + Math.min(26, c.width / 2);
      const isTop = cCenterY < pCenterY;
      return {
        ...edge,
        fromX: p.x + p.width,
        fromY: pCenterY,
        toX: anchorX,
        toY: isTop ? c.y + c.height : c.y,
        midX: anchorX,
        midY: pCenterY,
      };
    }

    // 水平方向：若子节点自由拖到父节点左侧则从左缘出线，否则从右缘出线
    if (cCenterX < pCenterX) {
      return { ...edge, fromX: p.x, fromY: pCenterY, toX: c.x + c.width, toY: cCenterY, side: 'left' };
    }
    return { ...edge, fromX: p.x + p.width, fromY: pCenterY, toX: c.x, toY: cCenterY, side: 'right' };
  });

  return normalizeBounds(shiftedNodes, updatedEdges);
}

/** 统一把负坐标平移到 paddingX / paddingY 起点，并计算画布总宽高。 */
function normalizeBounds(nodes: LayoutNode[], edges: LayoutEdge[]): LayoutResult {
  if (nodes.length === 0) return EMPTY_LAYOUT;
  let minX = Infinity;
  let minY = Infinity;
  for (const item of nodes) {
    minX = Math.min(minX, item.x);
    minY = Math.min(minY, item.y);
  }
  const shiftX = XMIND_PADDING_X - minX;
  const shiftY = XMIND_PADDING_Y - minY;

  let maxX = 0;
  let maxY = 0;
  const shiftedNodes = nodes.map((item) => {
    const x = item.x + shiftX;
    const y = item.y + shiftY;
    maxX = Math.max(maxX, x + item.width);
    maxY = Math.max(maxY, y + item.height);
    return { ...item, x, y };
  });
  const shiftedEdges = edges.map((edge) => ({
    ...edge,
    fromX: edge.fromX + shiftX,
    fromY: edge.fromY + shiftY,
    toX: edge.toX + shiftX,
    toY: edge.toY + shiftY,
    ...(edge.midX !== undefined ? { midX: edge.midX + shiftX } : {}),
    ...(edge.midY !== undefined ? { midY: edge.midY + shiftY } : {}),
  }));

  return {
    nodes: shiftedNodes,
    edges: shiftedEdges,
    width: Math.ceil(maxX + XMIND_PADDING_X),
    height: Math.ceil(maxY + XMIND_PADDING_Y),
  };
}

// ---------------------------------------------------------------------------
// 主入口（兼容传统模式 + XMind 六态模式）
// ---------------------------------------------------------------------------

export function layoutMindmap(
  nodes: readonly ViewNodeItem[],
  options: Partial<LayoutOptions> = {},
): LayoutResult {
  if (nodes.length === 0) return EMPTY_LAYOUT;

  if (options.mode) {
    const cfg: XmindLayoutConfig = {
      cardCounts: options.cardCounts,
      density: options.density,
      defaultFontSize: options.defaultFontSize,
      freeBranchLayout: options.freeBranchLayout,
      autoNumbering: options.autoNumbering,
    };
    if (options.mode === 'org') return layoutOrgXmind(nodes, cfg);
    if (options.mode === 'tree') return layoutTreeXmind(nodes, cfg);
    if (options.mode === 'timeline') return layoutTimelineXmind(nodes, cfg);
    return layoutHorizontalXmind(nodes, options.mode, cfg);
  }

  const opt: LayoutOptions = { ...DEFAULT_LAYOUT, ...options };

  // v3.2：叶片比例只作用在叶子区域 —— slot 宽高与叶子间距一起缩，节点网格保持原尺寸。
  const cardScale = normalizeCardScale(opt.cardScale);
  const leafWidth = opt.leafWidth * cardScale;
  const leafHeight = opt.leafHeight * cardScale;
  const leafGap = opt.leafGap * cardScale;

  const childrenIndex = buildChildrenIndex(nodes);
  const nodeIds = new Set(nodes.map((node) => node.id));
  const roots = childrenIndex.get(null) ?? [];
  // 父节点不存在的孤儿（数据异常）当根排出来，不让它们从画布上消失
  const orphans = nodes.filter((node) => node.parentItemId !== null && !nodeIds.has(node.parentItemId));
  const startNodes = [...roots, ...sortByOrder(orphans)];

  /**
   * 先按"忽略折叠"走一遍，算出所有可达节点。
   * 这样后面能区分两件事：被折叠藏起来的（正常）与因为成环而完全走不到的（异常，要兜底）。
   */
  const reachable = new Set<string>();
  const walkAll = (node: ViewNodeItem) => {
    if (reachable.has(node.id)) return; // 成环保护
    reachable.add(node.id);
    for (const child of childrenIndex.get(node.id) ?? []) walkAll(child);
  };
  for (const node of startNodes) walkAll(node);

  const layoutNodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];
  const leafSlots = new Map<string, LeafSlot[]>();
  const visited = new Set<string>();

  const columnX = (depth: number) => opt.paddingX + depth * (opt.nodeWidth + opt.hGap);

  interface SubtreeLayout {
    height: number;
    /** 该节点自身（不是子树）的中心 y，父节点用它算"首末子节点中点"。 */
    centerY: number;
  }

  const place = (node: ViewNodeItem, depth: number, top: number): SubtreeLayout => {
    visited.add(node.id);
    const x = columnX(depth);
    const childX = x + opt.nodeWidth + opt.hGap;

    const totalCards = readCardCount(opt.cardCounts, node.id);
    const hiddenChildren = childrenIndex.get(node.id) ?? [];
    const branchChildren = node.isCollapsed
      ? []
      : hiddenChildren.filter((child) => !visited.has(child.id));
    const visibleCards = node.isCollapsed ? 0 : totalCards;

    const ownLeafSlots: LeafSlot[] = [];
    const rowCenters: number[] = [];
    let cursor = top;

    for (let index = 0; index < visibleCards; index += 1) {
      ownLeafSlots.push({
        x: childX,
        y: cursor,
        width: leafWidth,
        height: leafHeight,
      });
      rowCenters.push(cursor + leafHeight / 2);
      cursor += leafHeight + (index < visibleCards - 1 ? leafGap : 0);
    }
    if (visibleCards > 0 && branchChildren.length > 0) cursor += opt.vGap;

    const childCenters: number[] = [];
    for (const child of branchChildren) {
      const childTop = cursor;
      const laidOut = place(child, depth + 1, childTop);
      childCenters.push(laidOut.centerY);
      rowCenters.push(laidOut.centerY);
      cursor = childTop + laidOut.height + opt.vGap;
    }
    const rowsBottom = branchChildren.length > 0 ? cursor - opt.vGap : cursor;
    const safeRowsBottom = rowCenters.length > 0 ? rowsBottom : top;

    const centerY =
      rowCenters.length > 0
        ? (rowCenters[0] + rowCenters[rowCenters.length - 1]) / 2
        : top + opt.nodeHeight / 2;
    const y = centerY - opt.nodeHeight / 2;
    const height = rowCenters.length > 0 ? safeRowsBottom - top : opt.nodeHeight;

    layoutNodes.push({
      node,
      depth,
      x,
      y,
      width: opt.nodeWidth,
      height: opt.nodeHeight,
      hasChildren: hiddenChildren.length > 0 || totalCards > 0,
      leafCount: totalCards,
    });

    const fromX = x + opt.nodeWidth;
    branchChildren.forEach((child, index) => {
      edges.push({
        id: `${node.id}->${child.id}`,
        fromX,
        fromY: centerY,
        toX: childX,
        toY: childCenters[index],
        depth,
      });
    });
    if (ownLeafSlots.length > 0) {
      leafSlots.set(node.id, ownLeafSlots);
      ownLeafSlots.forEach((slot, index) => {
        edges.push({
          id: `${node.id}->leaf:${index}`,
          fromX,
          fromY: centerY,
          toX: slot.x,
          toY: slot.y + slot.height / 2,
          depth,
        });
      });
    }

    return { height, centerY };
  };

  let cursorY = opt.paddingY;
  for (const root of startNodes) {
    if (visited.has(root.id)) continue;
    const laidOut = place(root, 0, cursorY);
    cursorY += laidOut.height + opt.vGap + opt.rootGap;
  }

  for (const node of sortByOrder(nodes)) {
    if (visited.has(node.id) || reachable.has(node.id)) continue;
    const laidOut = place({ ...node, parentItemId: null }, 0, cursorY);
    cursorY += laidOut.height + opt.vGap;
  }

  let width = opt.nodeWidth + opt.paddingX * 2;
  let height = opt.nodeHeight + opt.paddingY * 2;
  for (const item of layoutNodes) {
    width = Math.max(width, item.x + item.width + opt.paddingX);
    height = Math.max(height, item.y + item.height + opt.paddingY);
  }
  for (const slots of leafSlots.values()) {
    for (const slot of slots) {
      width = Math.max(width, slot.x + slot.width + opt.paddingX);
      height = Math.max(height, slot.y + slot.height + opt.paddingY);
    }
  }

  return { nodes: layoutNodes, edges, width, height, leafSlots };
}

/** 三次贝塞尔连线路径：水平（左右平衡/逻辑图）、垂直（组织结构图）、树状与时间轴共用。 */
export function edgePath(edge: LayoutEdge): string {
  if (edge.orientation === 'tree') {
    const dy = edge.toY - edge.fromY;
    const dx = edge.toX - edge.fromX;
    const r = Math.min(10, Math.abs(dx) * 0.5, Math.abs(dy) * 0.5);
    if (r < 1) return `M ${edge.fromX} ${edge.fromY} L ${edge.fromX} ${edge.toY} L ${edge.toX} ${edge.toY}`;
    const sy = Math.sign(dy) || 1;
    const sx = Math.sign(dx) || 1;
    return `M ${edge.fromX} ${edge.fromY} L ${edge.fromX} ${edge.toY - sy * r} Q ${edge.fromX} ${edge.toY} ${edge.fromX + sx * r} ${edge.toY} L ${edge.toX} ${edge.toY}`;
  }
  if (edge.orientation === 'timeline') {
    const turnX = edge.midX ?? edge.toX;
    const turnY = edge.midY ?? edge.fromY;
    const r = Math.min(8, Math.abs(turnX - edge.fromX) * 0.4, Math.abs(edge.toY - turnY) * 0.4);
    if (r < 1) return `M ${edge.fromX} ${edge.fromY} L ${turnX} ${turnY} L ${edge.toX} ${edge.toY}`;
    const sx = Math.sign(turnX - edge.fromX) || 1;
    const sy = Math.sign(edge.toY - turnY) || 1;
    return `M ${edge.fromX} ${edge.fromY} L ${turnX - sx * r} ${turnY} Q ${turnX} ${turnY} ${turnX} ${turnY + sy * r} L ${edge.toX} ${edge.toY}`;
  }
  if (edge.orientation === 'vertical') {
    const midY = (edge.fromY + edge.toY) / 2;
    return `M ${edge.fromX} ${edge.fromY} C ${edge.fromX} ${midY}, ${edge.toX} ${midY}, ${edge.toX} ${edge.toY}`;
  }
  const midX = (edge.fromX + edge.toX) / 2;
  return `M ${edge.fromX} ${edge.fromY} C ${midX} ${edge.fromY}, ${midX} ${edge.toY}, ${edge.toX} ${edge.toY}`;
}

/**
 * 按 XMind 连线风格与线条粗细生成 SVG 路径：
 * - `curve`：有机三次贝塞尔；
 * - `elbow`：带微圆角的正交折线；
 * - `straight`：极简直线；
 * - `tapered`：闭合渐细有机树枝（由调用方以 fill 填充渲染）。
 */
export function edgePathForStyle(
  edge: LayoutEdge,
  lineStyle: MindmapLineStyle,
  lineWidth: MindmapLineWidth = 'normal',
): { d: string; filled: boolean } {
  const { fromX, fromY, toX, toY, orientation, depth } = edge;

  // 树状图和时间轴干线使用专属几何路径（确保脊线与缩进干线整齐利落）
  if (orientation === 'tree' || orientation === 'timeline') {
    if (lineStyle === 'straight') {
      return { d: `M ${fromX} ${fromY} L ${toX} ${toY}`, filled: false };
    }
    return { d: edgePath(edge), filled: false };
  }

  if (lineStyle === 'straight') {
    return { d: `M ${fromX} ${fromY} L ${toX} ${toY}`, filled: false };
  }

  if (lineStyle === 'elbow') {
    if (orientation === 'vertical') {
      const midY = (fromY + toY) / 2;
      const dx = toX - fromX;
      const r = Math.min(8, Math.abs(dx) / 2, Math.abs(midY - fromY));
      if (r < 1) return { d: `M ${fromX} ${fromY} L ${toX} ${toY}`, filled: false };
      const sx = Math.sign(dx);
      const sy = Math.sign(toY - fromY) || 1;
      return {
        d: `M ${fromX} ${fromY} L ${fromX} ${midY - sy * r} Q ${fromX} ${midY} ${fromX + sx * r} ${midY} L ${toX - sx * r} ${midY} Q ${toX} ${midY} ${toX} ${midY + sy * r} L ${toX} ${toY}`,
        filled: false,
      };
    }
    const midX = fromX + (toX - fromX) * 0.45;
    const dy = toY - fromY;
    const r = Math.min(8, Math.abs(dy) / 2, Math.abs(midX - fromX), Math.abs(toX - midX));
    if (r < 1) return { d: `M ${fromX} ${fromY} L ${toX} ${toY}`, filled: false };
    const sx = Math.sign(toX - fromX) || 1;
    const sy = Math.sign(dy);
    return {
      d: `M ${fromX} ${fromY} L ${midX - sx * r} ${fromY} Q ${midX} ${fromY} ${midX} ${fromY + sy * r} L ${midX} ${toY - sy * r} Q ${midX} ${toY} ${midX + sx * r} ${toY} L ${toX} ${toY}`,
      filled: false,
    };
  }

  if (lineStyle === 'tapered') {
    const widthScale = lineWidth === 'thin' ? 0.72 : lineWidth === 'bold' ? 1.38 : 1;
    const startHalf = (depth === 0 ? 4.4 : 2.3) * widthScale;
    const endHalf = (depth === 0 ? 1.15 : 0.75) * widthScale;
    if (orientation === 'vertical') {
      const midY = (fromY + toY) / 2;
      return {
        d: `M ${fromX - startHalf} ${fromY} C ${fromX - startHalf} ${midY}, ${toX - endHalf} ${midY}, ${toX - endHalf} ${toY} L ${toX + endHalf} ${toY} C ${toX + endHalf} ${midY}, ${fromX + startHalf} ${midY}, ${fromX + startHalf} ${fromY} Z`,
        filled: true,
      };
    }
    const midX = (fromX + toX) / 2;
    return {
      d: `M ${fromX} ${fromY - startHalf} C ${midX} ${fromY - startHalf}, ${midX} ${toY - endHalf}, ${toX} ${toY - endHalf} L ${toX} ${toY + endHalf} C ${midX} ${toY + endHalf}, ${midX} ${fromY + startHalf}, ${fromX} ${fromY + startHalf} Z`,
      filled: true,
    };
  }

  return { d: edgePath(edge), filled: false };
}

/**
 * 节点是否处于"折叠且有内容"的状态（折叠箭头的高亮态）。
 * 兼容 v7 的两参调用：只传 nodes 时按"有子分支"判断；
 * 传了 cardCounts 后，只挂了卡片、没有子分支的节点也算可折叠（传统模式）。
 */
export function isCollapsedWithChildren(
  node: LayoutNode,
  all: readonly ViewNodeItem[],
  cardCounts?: LeafCountSource,
): boolean {
  if (!node.node.isCollapsed) return false;
  if (all.some((item) => item.parentItemId === node.node.id)) return true;
  return readCardCount(cardCounts, node.node.id) > 0;
}
