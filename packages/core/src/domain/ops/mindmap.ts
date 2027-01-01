import {
  MINDMAP_BG_COLORS,
  MINDMAP_BG_PATTERNS,
  MINDMAP_CARD_SCALE_MAX,
  MINDMAP_CARD_SCALE_MIN,
  MINDMAP_DENSITIES,
  MINDMAP_FONT_FAMILIES,
  MINDMAP_GLOBAL_NODE_SHAPES,
  MINDMAP_LAYOUT_MODES,
  MINDMAP_LINE_STYLES,
  MINDMAP_LINE_WIDTHS,
  MINDMAP_THEMES,
  NODE_COLORS,
  NODE_FONT_SIZES,
  NODE_MARKERS,
  NODE_SHAPES,
  SECTION_COLORS,
  isViewCardItem,
  isViewNodeItem,
  mindmapCardScaleOf,
  mindmapLayoutOf,
  mindmapStyleOf,
  type CrystalDb,
  type MindmapBoundary,
  type MindmapLayoutMode,
  type MindmapRelation,
  type MindmapStyleConfig,
  type MindmapSummary,
  type NodeColor,
  type NodeFontSize,
  type NodeMarker,
  type NodeShape,
  type Prefs,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type ViewNodeItem,
} from '../types';
import {
  newId,
} from '../../lib/id';
import {
  OrderExhausted,
  orderBetween,
  orderSequence,
  sortByOrder,
} from '../order';
import {
  appendSiblingOrder,
  clamp,
  now,
  updateViewConfig,
  updateViewItem,
  viewNodes,
  withViewItems,
  withViews,
} from './helpers';

// ---------------------------------------------------------------------------
// 视图项：导图分支节点
// ---------------------------------------------------------------------------

/**
 * 新增导图分支。
 * - `parentItemId` 为 null 时只允许"视图还没有根"的抢救场景（正常根由 createView 建）；
 * - 新分支默认标题「新分支」；根节点缺省标题 = 主库名；
 * - 父节点自动展开（isCollapsed = false）——刚加的子分支必须看得见。
 */
export function addViewNode(
  db: CrystalDb,
  input: { viewId: string; parentItemId: string | null; title?: string; id?: string },
): { db: CrystalDb; node: ViewNodeItem | null } {
  const view = db.views.find((item) => item.id === input.viewId);
  if (!view || view.viewType !== 'mindmap') return { db, node: null };

  const nodes = viewNodes(db, view.id);
  const parent = input.parentItemId
    ? nodes.find((node) => node.id === input.parentItemId)
    : undefined;
  if (input.parentItemId && !parent) return { db, node: null };
  if (!parent && nodes.some((node) => node.parentItemId === null)) {
    // 已经有根了，不允许再造第二个根（"恰好 1 个根"）。
    return { db, node: null };
  }

  const library = db.libraries.find((item) => item.id === view.libraryId);
  const fallbackTitle = parent ? '新分支' : (library?.title ?? view.title);
  const title = (input.title ?? fallbackTitle).trim() || fallbackTitle;
  const parentItemId = parent ? parent.id : null;
  const timestamp = now();
  const id =
    input.id && !db.viewItems.some((item) => item.id === input.id) ? input.id : newId('vi');

  const node: ViewNodeItem = {
    id,
    viewId: view.id,
    itemKind: 'node',
    parentItemId,
    title,
    isCollapsed: false,
    sortOrder: appendSiblingOrder(
      db.viewItems.filter((item) => item.viewId === view.id && item.parentItemId === parentItemId),
    ),
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const viewItems = parent
    ? db.viewItems
        .map((item) =>
          item.id === parent.id && isViewNodeItem(item)
            ? { ...item, isCollapsed: false, updatedAt: timestamp }
            : item,
        )
        .concat(node)
    : [...db.viewItems, node];

  return { db: { ...db, viewItems }, node };
}

/**
 * 新增同级分支：根节点没有同级（"中心节点"是唯一根），返回 null。
 * 对照 XMind 语义：默认插在当前选中节点正下方（after），传 before 则插在正上方。
 */
export function addSiblingViewNode(
  db: CrystalDb,
  itemId: string,
  title?: string,
  position: 'after' | 'before' = 'after',
): { db: CrystalDb; node: ViewNodeItem | null } {
  const target = db.viewItems.find((item) => item.id === itemId);
  if (!target || !isViewNodeItem(target) || target.parentItemId === null) return { db, node: null };
  const view = db.views.find((item) => item.id === target.viewId);
  if (!view || view.viewType !== 'mindmap') return { db, node: null };

  const siblings = sortByOrder(
    viewNodes(db, view.id).filter((item) => item.parentItemId === target.parentItemId),
  );
  const index = siblings.findIndex((item) => item.id === target.id);
  const fallbackTitle = '新分支';
  const resolvedTitle = (title ?? fallbackTitle).trim() || fallbackTitle;
  const timestamp = now();
  const id = newId('vi');

  let prevOrder: string | null = null;
  let nextOrder: string | null = null;
  let insertAt = siblings.length;
  if (index >= 0) {
    if (position === 'before') {
      insertAt = index;
      prevOrder = index > 0 ? siblings[index - 1]!.sortOrder : null;
      nextOrder = siblings[index]!.sortOrder;
    } else {
      insertAt = index + 1;
      prevOrder = siblings[index]!.sortOrder;
      nextOrder = index < siblings.length - 1 ? siblings[index + 1]!.sortOrder : null;
    }
  } else {
    prevOrder = siblings.at(-1)?.sortOrder ?? null;
  }

  let sortOrder: string;
  let reindexed: Map<string, string> | null = null;
  try {
    sortOrder = orderBetween(prevOrder, nextOrder);
  } catch (error) {
    if (!(error instanceof OrderExhausted)) throw error;
    const keys = orderSequence(siblings.length + 1);
    sortOrder = keys[insertAt]!;
    reindexed = new Map<string, string>();
    siblings.forEach((sib, idx) => {
      reindexed!.set(sib.id, keys[idx < insertAt ? idx : idx + 1]!);
    });
  }

  const node: ViewNodeItem = {
    id,
    viewId: view.id,
    itemKind: 'node',
    parentItemId: target.parentItemId,
    title: resolvedTitle,
    isCollapsed: false,
    sortOrder,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const viewItems = db.viewItems
    .map((item) => {
      let next = item;
      if (next.id === target.parentItemId && isViewNodeItem(next) && next.isCollapsed) {
        next = { ...next, isCollapsed: false, updatedAt: timestamp };
      }
      const reindexedKey = reindexed?.get(next.id);
      if (reindexedKey) {
        next = { ...next, sortOrder: reindexedKey };
      }
      return next;
    })
    .concat(node);

  return { db: { ...db, viewItems }, node };
}

/** 导图节点样式局部补丁（传 null 表示清除该自定义覆盖、回落画布主题）。 */
export interface ViewNodeStylePatch {
  color?: NodeColor | null;
  shape?: NodeShape | null;
  fontSize?: NodeFontSize | null;
  bold?: boolean | null;
  italic?: boolean | null;
  strike?: boolean | null;
  marker?: NodeMarker | null;
}

/** 更新导图节点样式（颜色 / 形状 / 字号 / 粗斜删除线 / 轻量标记）。 */
export function updateViewNodeStyle(
  db: CrystalDb,
  itemId: string,
  patch: ViewNodeStylePatch,
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node)) return db;

  if (patch.color !== undefined && patch.color !== null && !NODE_COLORS.includes(patch.color)) return db;
  if (patch.shape !== undefined && patch.shape !== null && !NODE_SHAPES.includes(patch.shape)) return db;
  if (patch.fontSize !== undefined && patch.fontSize !== null && !NODE_FONT_SIZES.includes(patch.fontSize)) {
    return db;
  }
  if (patch.marker !== undefined && patch.marker !== null && !NODE_MARKERS.includes(patch.marker)) {
    return db;
  }

  const next: ViewNodeItem = { ...node };
  let changed = false;

  const setOpt = <K extends 'color' | 'shape' | 'fontSize' | 'marker'>(
    key: K,
    val: ViewNodeItem[K] | null | undefined,
  ) => {
    if (val === undefined) return;
    const resolved = val === null ? undefined : val;
    if (next[key] === resolved) return;
    changed = true;
    if (resolved === undefined) delete next[key];
    else next[key] = resolved;
  };
  const setBool = <K extends 'bold' | 'italic' | 'strike'>(
    key: K,
    val: boolean | null | undefined,
  ) => {
    if (val === undefined) return;
    const resolved = val ? true : undefined;
    if (next[key] === resolved) return;
    changed = true;
    if (resolved === undefined) delete next[key];
    else next[key] = true;
  };

  setOpt('color', patch.color);
  setOpt('shape', patch.shape);
  setOpt('fontSize', patch.fontSize);
  setOpt('marker', patch.marker);
  setBool('bold', patch.bold);
  setBool('italic', patch.italic);
  setBool('strike', patch.strike);

  if (!changed) return db;
  next.updatedAt = now();
  return withViewItems(
    db,
    db.viewItems.map((item) => (item.id === itemId ? next : item)),
  );
}

/** 清除节点上的全部自定义样式覆盖，回落画布主题默认样式。 */
export function resetViewNodeStyle(db: CrystalDb, itemId: string): CrystalDb {
  return updateViewNodeStyle(db, itemId, {
    color: null,
    shape: null,
    fontSize: null,
    bold: null,
    italic: null,
    strike: null,
    marker: null,
  });
}

/** 把选中节点的视觉样式（颜色/形状/字号/文字样式）一键同步到全部同级兄弟节点。 */
export function applyNodeStyleToSiblings(db: CrystalDb, itemId: string): CrystalDb {
  const source = db.viewItems.find((item) => item.id === itemId);
  if (!source || !isViewNodeItem(source) || source.parentItemId === null) return db;
  const timestamp = now();
  let changed = false;
  const viewItems = db.viewItems.map((item) => {
    if (
      !isViewNodeItem(item) ||
      item.viewId !== source.viewId ||
      item.parentItemId !== source.parentItemId ||
      item.id === source.id
    ) {
      return item;
    }
    const next: ViewNodeItem = { ...item };
    let localChanged = false;
    for (const key of ['color', 'shape', 'fontSize', 'bold', 'italic', 'strike'] as const) {
      if (next[key] !== source[key]) {
        localChanged = true;
        if (source[key] === undefined) delete next[key];
        else (next as unknown as Record<string, unknown>)[key] = source[key];
      }
    }
    if (!localChanged) return item;
    changed = true;
    next.updatedAt = timestamp;
    return next;
  });
  return changed ? withViewItems(db, viewItems) : db;
}

/** 设置或清除导图节点的强调色（对照 XMind 节点换色突出重点；null = 恢复默认）。 */
export function setViewNodeColor(
  db: CrystalDb,
  itemId: string,
  color: NodeColor | null,
): CrystalDb {
  return updateViewNodeStyle(db, itemId, { color });
}

/** 更新导图画布全局样式（主题 / 全局节点形状字号字体 / 彩虹分支 / 自由布局 / 编号 / 连线 / 背景 / 密度）。 */
export function setMindmapStyle(
  db: CrystalDb,
  viewId: string,
  patch: Partial<MindmapStyleConfig>,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const current = mindmapStyleOf(view);
  const next: Required<MindmapStyleConfig> = {
    theme:
      patch.theme && MINDMAP_THEMES.includes(patch.theme) ? patch.theme : current.theme,
    lineStyle:
      patch.lineStyle && MINDMAP_LINE_STYLES.includes(patch.lineStyle)
        ? patch.lineStyle
        : current.lineStyle,
    lineWidth:
      patch.lineWidth && MINDMAP_LINE_WIDTHS.includes(patch.lineWidth)
        ? patch.lineWidth
        : current.lineWidth,
    bgPattern:
      patch.bgPattern && MINDMAP_BG_PATTERNS.includes(patch.bgPattern)
        ? patch.bgPattern
        : current.bgPattern,
    bgColor:
      patch.bgColor && MINDMAP_BG_COLORS.includes(patch.bgColor)
        ? patch.bgColor
        : current.bgColor,
    density:
      patch.density && MINDMAP_DENSITIES.includes(patch.density)
        ? patch.density
        : current.density,
    nodeShape:
      patch.nodeShape && MINDMAP_GLOBAL_NODE_SHAPES.includes(patch.nodeShape)
        ? patch.nodeShape
        : current.nodeShape,
    fontSize:
      patch.fontSize && NODE_FONT_SIZES.includes(patch.fontSize)
        ? patch.fontSize
        : current.fontSize,
    fontFamily:
      patch.fontFamily && MINDMAP_FONT_FAMILIES.includes(patch.fontFamily)
        ? patch.fontFamily
        : current.fontFamily,
    rainbowBranches:
      typeof patch.rainbowBranches === 'boolean'
        ? patch.rainbowBranches
        : current.rainbowBranches,
    freeBranchLayout:
      typeof patch.freeBranchLayout === 'boolean'
        ? patch.freeBranchLayout
        : current.freeBranchLayout,
    autoNumbering:
      typeof patch.autoNumbering === 'boolean'
        ? patch.autoNumbering
        : current.autoNumbering,
  };
  const existing = view.config?.mindmapStyle;
  if (
    existing &&
    existing.theme === next.theme &&
    existing.lineStyle === next.lineStyle &&
    existing.lineWidth === next.lineWidth &&
    existing.bgPattern === next.bgPattern &&
    existing.bgColor === next.bgColor &&
    existing.density === next.density &&
    existing.nodeShape === next.nodeShape &&
    existing.fontSize === next.fontSize &&
    existing.fontFamily === next.fontFamily &&
    existing.rainbowBranches === next.rainbowBranches &&
    existing.freeBranchLayout === next.freeBranchLayout &&
    existing.autoNumbering === next.autoNumbering
  ) {
    return db;
  }
  return updateViewConfig(db, viewId, (config) => ({ ...config, mindmapStyle: next }));
}

/** 清除导图内全部节点的个体视觉覆盖（保留语义 marker），统一回归画布全局样式。 */
export function resetAllViewNodeStyles(db: CrystalDb, viewId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const timestamp = now();
  let changed = false;
  const viewItems = db.viewItems.map((item) => {
    if (!isViewNodeItem(item) || item.viewId !== viewId) return item;
    if (
      item.color === undefined &&
      item.shape === undefined &&
      item.fontSize === undefined &&
      item.bold === undefined &&
      item.italic === undefined &&
      item.strike === undefined
    ) {
      return item;
    }
    changed = true;
    const next: ViewNodeItem = { ...item, updatedAt: timestamp };
    delete next.color;
    delete next.shape;
    delete next.fontSize;
    delete next.bold;
    delete next.italic;
    delete next.strike;
    return next;
  });
  return changed ? withViewItems(db, viewItems) : db;
}

const FREE_OFFSET_LIMIT = 4000;

function sanitizeFreeOffset(
  offset: { x: number; y: number } | null,
): { x: number; y: number } | undefined {
  if (!offset) return undefined;
  if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y)) return undefined;
  const x = Math.round(Math.max(-FREE_OFFSET_LIMIT, Math.min(FREE_OFFSET_LIMIT, offset.x)));
  const y = Math.round(Math.max(-FREE_OFFSET_LIMIT, Math.min(FREE_OFFSET_LIMIT, offset.y)));
  if (x === 0 && y === 0) return undefined;
  return { x, y };
}

/** 设置或清除单个非根分支在「分支自由布局」下的相对偏移量与侧向。 */
export function setViewNodeFreePosition(
  db: CrystalDb,
  itemId: string,
  offset: { x: number; y: number } | null,
  freeSide?: 'left' | 'right' | null,
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node) || node.parentItemId === null) return db;
  const view = db.views.find((item) => item.id === node.viewId);
  if (!view || view.viewType !== 'mindmap') return db;

  const resolvedOffset = sanitizeFreeOffset(offset);
  const resolvedSide =
    freeSide === undefined
      ? node.freeSide
      : freeSide === 'left' || freeSide === 'right'
        ? freeSide
        : undefined;

  const sameOffset =
    (!node.freeOffset && !resolvedOffset) ||
    Boolean(
      node.freeOffset &&
        resolvedOffset &&
        node.freeOffset.x === resolvedOffset.x &&
        node.freeOffset.y === resolvedOffset.y,
    );
  const sameSide = node.freeSide === resolvedSide;
  if (sameOffset && sameSide) return db;

  const next: ViewNodeItem = { ...node, updatedAt: now() };
  if (resolvedOffset) next.freeOffset = resolvedOffset;
  else delete next.freeOffset;
  if (resolvedSide) next.freeSide = resolvedSide;
  else delete next.freeSide;

  return withViewItems(
    db,
    db.viewItems.map((item) => (item.id === itemId ? next : item)),
  );
}

/** 一键清空导图全部节点的自由偏移与锁定侧向，恢复自动布局整齐排布。 */
export function resetMindmapFreePositions(db: CrystalDb, viewId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const timestamp = now();
  let changed = false;
  const viewItems = db.viewItems.map((item) => {
    if (!isViewNodeItem(item) || item.viewId !== viewId) return item;
    if (item.freeOffset === undefined && item.freeSide === undefined) return item;
    changed = true;
    const next: ViewNodeItem = { ...item, updatedAt: timestamp };
    delete next.freeOffset;
    delete next.freeSide;
    return next;
  });
  return changed ? withViewItems(db, viewItems) : db;
}

/**
 * 复制导图分支及其整棵子树（对照 XMind ⌘D 复制 / ⌘C+⌘V 粘贴分支）：
 * - 若未指定 targetParentId：作为源节点的紧邻下一个同级节点插入（根节点不可原地复制）；
 * - 若指定 targetParentId：作为目标父节点的子分支追加到末尾（支持跨父级粘贴，目标折叠时自动展开）。
 */
export function duplicateViewNodeSubtree(
  db: CrystalDb,
  sourceNodeId: string,
  targetParentId?: string | null,
): { db: CrystalDb; rootNode: ViewNodeItem | null } {
  const source = db.viewItems.find((item) => item.id === sourceNodeId);
  if (!source || !isViewNodeItem(source)) return { db, rootNode: null };
  const view = db.views.find((item) => item.id === source.viewId);
  if (!view || view.viewType !== 'mindmap') return { db, rootNode: null };

  const allNodes = viewNodes(db, view.id);
  const destParentId = targetParentId !== undefined ? targetParentId : source.parentItemId;
  if (!destParentId) return { db, rootNode: null };
  const destParent = allNodes.find((n) => n.id === destParentId);
  if (!destParent) return { db, rootNode: null };

  const childrenMap = new Map<string, ViewNodeItem[]>();
  for (const n of allNodes) {
    if (!n.parentItemId) continue;
    const bucket = childrenMap.get(n.parentItemId);
    if (bucket) bucket.push(n);
    else childrenMap.set(n.parentItemId, [n]);
  }
  for (const [key, list] of childrenMap) childrenMap.set(key, sortByOrder(list));

  const siblings = sortByOrder(allNodes.filter((n) => n.parentItemId === destParentId));
  let rootOrder: string;
  let reindexedSiblings: Map<string, string> | null = null;
  if (targetParentId === undefined) {
    const idx = siblings.findIndex((n) => n.id === source.id);
    const insertAt = idx >= 0 ? idx + 1 : siblings.length;
    const prevOrder = idx >= 0 ? siblings[idx]!.sortOrder : (siblings.at(-1)?.sortOrder ?? null);
    const nextOrder = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1]!.sortOrder : null;
    try {
      rootOrder = orderBetween(prevOrder, nextOrder);
    } catch (error) {
      if (!(error instanceof OrderExhausted)) throw error;
      const keys = orderSequence(siblings.length + 1);
      rootOrder = keys[insertAt]!;
      reindexedSiblings = new Map<string, string>();
      siblings.forEach((sib, sIdx) => {
        reindexedSiblings!.set(sib.id, keys[sIdx < insertAt ? sIdx : sIdx + 1]!);
      });
    }
  } else {
    rootOrder = appendSiblingOrder(siblings);
  }

  const timestamp = now();
  const cloned: ViewNodeItem[] = [];
  const visited = new Set<string>();

  const cloneRec = (orig: ViewNodeItem, parentId: string, sortOrder: string): ViewNodeItem => {
    visited.add(orig.id);
    const copy: ViewNodeItem = {
      ...orig,
      id: newId('vi'),
      parentItemId: parentId,
      sortOrder,
      isCollapsed: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    delete copy.freeOffset;
    delete copy.freeSide;
    cloned.push(copy);
    const kids = (childrenMap.get(orig.id) ?? []).filter((c) => !visited.has(c.id));
    if (kids.length > 0) {
      const orders = orderSequence(kids.length);
      kids.forEach((kid, idx) => cloneRec(kid, copy.id, orders[idx]!));
    }
    return copy;
  };

  const clonedRoot = cloneRec(source, destParentId, rootOrder);

  const viewItems = db.viewItems
    .map((item) => {
      let next = item;
      if (next.id === destParentId && isViewNodeItem(next) && next.isCollapsed) {
        next = { ...next, isCollapsed: false, updatedAt: timestamp };
      }
      const reindexedKey = reindexedSiblings?.get(next.id);
      if (reindexedKey) {
        next = { ...next, sortOrder: reindexedKey };
      }
      return next;
    })
    .concat(cloned);

  return { db: { ...db, viewItems }, rootNode: clonedRoot };
}

/**
 * 移动导图分支到新父节点 / 调整兄弟顺序（对照 XMind 拖拽节点重组）。
 * - 不可移动根节点；
 * - 不可移到自身或自身的任意后代（防成环）；
 * - beforeNodeId 命中目标父节点下的兄弟节点时插在它前面，否则追加到末尾；
 * - 目标父节点处于折叠态时自动展开。
 */
export function moveViewNode(
  db: CrystalDb,
  nodeId: string,
  targetParentId: string,
  beforeNodeId?: string | null,
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === nodeId);
  if (!node || !isViewNodeItem(node) || node.parentItemId === null) return db;
  const targetParent = db.viewItems.find((item) => item.id === targetParentId);
  if (!targetParent || !isViewNodeItem(targetParent) || targetParent.viewId !== node.viewId) {
    return db;
  }
  const view = db.views.find((item) => item.id === node.viewId);
  if (!view || view.viewType !== 'mindmap') return db;

  const nodes = viewNodes(db, node.viewId);
  const subtree = collectNodeSubtree(nodes, node.id);
  if (subtree.has(targetParentId)) return db;

  const siblings = sortByOrder(
    nodes.filter((item) => item.parentItemId === targetParentId && item.id !== node.id),
  );
  const beforeIndex = beforeNodeId
    ? siblings.findIndex((item) => item.id === beforeNodeId)
    : -1;
  const insertIndex = beforeIndex >= 0 ? beforeIndex : siblings.length;
  const previous = insertIndex > 0 ? siblings[insertIndex - 1] : undefined;
  const next = siblings[insertIndex];

  // 同父且相对位置没变 → no-op
  if (node.parentItemId === targetParentId) {
    const currentSiblings = sortByOrder(
      nodes.filter((item) => item.parentItemId === targetParentId),
    );
    const currentIndex = currentSiblings.findIndex((item) => item.id === node.id);
    if (currentIndex === insertIndex) return db;
  }

  let sortOrder: string;
  let reindexed: Map<string, string> | null = null;
  try {
    sortOrder = orderBetween(previous?.sortOrder ?? null, next?.sortOrder ?? null);
  } catch (err) {
    if (err instanceof OrderExhausted) {
      const desired = [...siblings];
      desired.splice(insertIndex, 0, node);
      const keys = orderSequence(desired.length);
      reindexed = new Map(desired.map((item, i) => [item.id, keys[i]!]));
      sortOrder = reindexed.get(node.id)!;
    } else {
      throw err;
    }
  }

  const timestamp = now();
  const viewItems = db.viewItems.map((entry) => {
    if (!isViewNodeItem(entry)) return entry;
    if (entry.id === node.id) {
      const moved: ViewNodeItem = { ...entry, parentItemId: targetParentId, sortOrder, updatedAt: timestamp };
      delete moved.freeOffset;
      delete moved.freeSide;
      return moved;
    }
    if (entry.id === targetParentId && entry.isCollapsed) {
      return { ...entry, isCollapsed: false, updatedAt: timestamp };
    }
    if (reindexed && reindexed.has(entry.id)) {
      return { ...entry, sortOrder: reindexed.get(entry.id)!, updatedAt: timestamp };
    }
    return entry;
  });
  return withViewItems(db, viewItems);
}

/** 同级上移 / 下移一个位置（对照 XMind Alt+↑ / Alt+↓）。 */
export function reorderViewNode(
  db: CrystalDb,
  nodeId: string,
  direction: 'up' | 'down',
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === nodeId);
  if (!node || !isViewNodeItem(node) || node.parentItemId === null) return db;
  const siblings = sortByOrder(
    viewNodes(db, node.viewId).filter((item) => item.parentItemId === node.parentItemId),
  );
  const index = siblings.findIndex((item) => item.id === node.id);
  if (index < 0) return db;
  if (direction === 'up') {
    if (index === 0) return db;
    return moveViewNode(db, node.id, node.parentItemId, siblings[index - 1]!.id);
  }
  if (index >= siblings.length - 1) return db;
  const afterNext = siblings[index + 2]?.id ?? null;
  return moveViewNode(db, node.id, node.parentItemId, afterNext);
}

/** 切换导图布局结构（mindmap 左右平衡 / logic 向右逻辑图 / org 向下组织图）。 */
export function setMindmapLayout(
  db: CrystalDb,
  viewId: string,
  layout: MindmapLayoutMode,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  if (!(MINDMAP_LAYOUT_MODES as readonly string[]).includes(layout)) return db;
  if (mindmapLayoutOf(view) === layout && view.config?.mindmapLayout === layout) return db;
  return updateViewConfig(db, viewId, (config) => ({ ...config, mindmapLayout: layout }));
}

/** 一键折叠 / 展开导图所有非根分支（对照 XMind 全部收起 / 全部展开）。 */
export function setAllViewNodesCollapsed(
  db: CrystalDb,
  viewId: string,
  collapsed: boolean,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const nodes = viewNodes(db, viewId);
  const parentIds = new Set(nodes.map((node) => node.parentItemId).filter(Boolean));
  let changed = false;
  const timestamp = now();
  const viewItems = db.viewItems.map((item) => {
    if (!isViewNodeItem(item) || item.viewId !== viewId) return item;
    // 根节点不折叠（否则整张图只剩一个孤根）
    if (item.parentItemId === null) {
      if (item.isCollapsed) {
        changed = true;
        return { ...item, isCollapsed: false, updatedAt: timestamp };
      }
      return item;
    }
    if (!parentIds.has(item.id)) return item;
    if (Boolean(item.isCollapsed) === collapsed) return item;
    changed = true;
    return { ...item, isCollapsed: collapsed, updatedAt: timestamp };
  });
  return changed ? withViewItems(db, viewItems) : db;
}

// ---------------------------------------------------------------------------
// 导图卡片叶子：跨分支拖动 + 显示比例（v3.2）
// ---------------------------------------------------------------------------

/**
 * 把挂在一张导图分支上的卡片移到另一个分支 / 同一分支的某个位置。
 * - 只处理导图；item 必须是同视图卡片项，targetNode 必须是同视图分支；
 * - beforeItemId 命中目标分支下的卡片就插到它前面，否则追加到末尾；
 * - 重新计算 sortOrder（一次写入），parentItemId 改到目标分支；无变化时原样返回。
 */
export function moveViewCardToNode(
  db: CrystalDb,
  itemId: string,
  targetNodeId: string,
  beforeItemId?: string | null,
): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const target = db.viewItems.find((entry) => entry.id === targetNodeId);
  if (!target || !isViewNodeItem(target) || target.viewId !== item.viewId) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'mindmap') return db;

  const siblings = sortByOrder(
    db.viewItems.filter(
      (entry): entry is ViewCardItem =>
        entry.viewId === item.viewId &&
        isViewCardItem(entry) &&
        entry.parentItemId === targetNodeId &&
        entry.id !== itemId,
    ),
  );
  const beforeIndex = beforeItemId
    ? siblings.findIndex((entry) => entry.id === beforeItemId)
    : -1;
  const insertIndex = beforeIndex >= 0 ? beforeIndex : siblings.length;
  const previous = insertIndex > 0 ? siblings[insertIndex - 1] : undefined;
  const next = siblings[insertIndex];
  let sortOrder: string;
  let reindexed: Map<string, string> | null = null;
  try {
    sortOrder = orderBetween(previous?.sortOrder ?? null, next?.sortOrder ?? null);
  } catch (error) {
    if (!(error instanceof OrderExhausted)) throw error;
    const keys = orderSequence(siblings.length + 1);
    sortOrder = keys[insertIndex]!;
    reindexed = new Map<string, string>();
    siblings.forEach((sib, sIdx) => {
      reindexed!.set(sib.id, keys[sIdx < insertIndex ? sIdx : sIdx + 1]!);
    });
  }

  if (
    !reindexed &&
    item.parentItemId === targetNodeId &&
    item.sortOrder === sortOrder &&
    (beforeIndex < 0 || insertIndex === siblings.length)
  ) {
    return db;
  }

  const timestamp = now();
  const viewItems = db.viewItems.map((entry) => {
    if (entry.id === itemId && isViewCardItem(entry)) {
      return { ...entry, parentItemId: targetNodeId, sortOrder, updatedAt: timestamp };
    }
    const nextKey = reindexed?.get(entry.id);
    if (nextKey) return { ...entry, sortOrder: nextKey };
    return entry;
  });
  // 目标分支折叠时卡片拖进去会“消失”，顺手展开（与 mountCardToView 一致）
  const expanded = target.isCollapsed
    ? viewItems.map((entry) =>
        entry.id === targetNodeId && isViewNodeItem(entry)
          ? { ...entry, isCollapsed: false, updatedAt: timestamp }
          : entry,
      )
    : viewItems;
  return { ...db, viewItems: expanded };
}

/** 导图叶片卡片显示比例：0.7–1.4，未变化时原样返回。 */
export function setMindmapCardScale(db: CrystalDb, viewId: string, scale: number): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  if (!Number.isFinite(scale)) return db;
  const clamped = Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, scale));
  // 保留两位小数：滑条 5% 步进，避免 0.7000000001 这类噪声触发重复落盘
  const next = Math.round(clamped * 100) / 100;
  if (Math.abs(mindmapCardScaleOf(view) - next) < 0.001) return db;
  return updateViewConfig(db, viewId, (config) => ({ ...config, mindmapCardScale: next }));
}

export function renameViewNode(db: CrystalDb, itemId: string, title: string): CrystalDb {
  const trimmed = title.trim();
  if (!trimmed) return db;
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node) || node.title === trimmed) return db;
  return withViewItems(
    db,
    db.viewItems.map((item) =>
      item.id === itemId && isViewNodeItem(item)
        ? { ...item, title: trimmed, updatedAt: now() }
        : item,
    ),
  );
}

/** 折叠 / 展开分支。`collapsed` 省略 = 切换；显式传值便于"全部展开"这类批量动作。 */
export function toggleViewNodeCollapsed(db: CrystalDb, itemId: string, collapsed?: boolean): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node)) return db;
  const next = collapsed === undefined ? !node.isCollapsed : collapsed;
  if (Boolean(node.isCollapsed) === next) return db;
  return withViewItems(
    db,
    db.viewItems.map((item) =>
      item.id === itemId && isViewNodeItem(item)
        ? { ...item, isCollapsed: next, updatedAt: now() }
        : item,
    ),
  );
}

/** 收集某分支节点及其全部后代节点 id（成环保护）。 */
function collectNodeSubtree(nodes: readonly ViewNodeItem[], rootId: string): Set<string> {
  const childrenOf = new Map<string, ViewNodeItem[]>();
  for (const node of nodes) {
    if (!node.parentItemId) continue;
    const bucket = childrenOf.get(node.parentItemId);
    if (bucket) bucket.push(node);
    else childrenOf.set(node.parentItemId, [node]);
  }
  const result = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (result.has(current)) continue; // 成环保护
    result.add(current);
    for (const child of childrenOf.get(current) ?? []) stack.push(child.id);
  }
  return result;
}

/**
 * 删除导图分支：见 spec §1.1 删除语义。
 * 1. 该节点及其所有后代节点删除；
 * 2. 直属子 node **上提**到被删节点的父级（保持原来的相对顺序，并插回被删节点原来的位置）；
 * 3. 子树里的 card item 一并移出视图（卡片保留在主库，由 UI Toast 说明）；
 * 4. 根节点不可删（删整张导图请用 deleteView）。
 */
export function deleteViewNode(
  db: CrystalDb,
  itemId: string,
  mode: 'legacy' | 'subtree' | 'promote-keep' = 'legacy',
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node)) return db;
  // 中心根不可删，但自由主题根（isFloating）可删整个自由子树
  if (node.parentItemId === null && !node.isFloating) return db;

  const nodes = viewNodes(db, node.viewId);
  const subtreeIds = collectNodeSubtree(nodes, node.id);
  const parentId = node.parentItemId;
  const effectiveMode = node.isFloating ? 'subtree' : mode;

  const pruneMindmapExtras = (targetDb: CrystalDb, removedIds: ReadonlySet<string>): CrystalDb => {
    const view = targetDb.views.find((v) => v.id === node.viewId);
    if (!view || !view.config) return targetDb;
    const cfg = view.config;
    const nextRels = cfg.mindmapRelations?.filter(
      (r) => !removedIds.has(r.fromNodeId) && !removedIds.has(r.toNodeId),
    );
    const nextSums = cfg.mindmapSummaries
      ?.filter((s) => !removedIds.has(s.parentNodeId))
      .map((s) => ({ ...s, nodeIds: s.nodeIds.filter((nid) => !removedIds.has(nid)) }))
      .filter((s) => s.nodeIds.length > 0);
    const nextBounds = cfg.mindmapBoundaries
      ?.map((b) => ({ ...b, nodeIds: b.nodeIds.filter((nid) => !removedIds.has(nid)) }))
      .filter((b) => b.nodeIds.length > 0);
    const changed =
      (cfg.mindmapRelations?.length ?? 0) !== (nextRels?.length ?? 0) ||
      JSON.stringify(cfg.mindmapSummaries ?? []) !== JSON.stringify(nextSums ?? []) ||
      JSON.stringify(cfg.mindmapBoundaries ?? []) !== JSON.stringify(nextBounds ?? []);
    if (!changed) return targetDb;
    const nextConfig: ViewConfig = { ...cfg };
    if (nextRels && nextRels.length > 0) nextConfig.mindmapRelations = nextRels;
    else delete nextConfig.mindmapRelations;
    if (nextSums && nextSums.length > 0) nextConfig.mindmapSummaries = nextSums;
    else delete nextConfig.mindmapSummaries;
    if (nextBounds && nextBounds.length > 0) nextConfig.mindmapBoundaries = nextBounds;
    else delete nextConfig.mindmapBoundaries;
    return withViews(
      targetDb,
      targetDb.views.map((v) => (v.id === view.id ? { ...v, config: nextConfig, updatedAt: now() } : v)),
    );
  };

  if (effectiveMode === 'subtree') {
    const nextItems = db.viewItems.filter((item) => {
      if (isViewNodeItem(item)) return !subtreeIds.has(item.id);
      return !(item.parentItemId && subtreeIds.has(item.parentItemId));
    });
    const prefs: Prefs = { ...db.prefs };
    if (prefs.selectedNodeId && subtreeIds.has(prefs.selectedNodeId)) prefs.selectedNodeId = parentId;
    return pruneMindmapExtras({ ...db, viewItems: nextItems, prefs }, subtreeIds);
  }

  if (effectiveMode === 'promote-keep') {
    const directChildren = sortByOrder(nodes.filter((child) => child.parentItemId === node.id));
    const originalSiblings = sortByOrder(nodes.filter((sibling) => sibling.parentItemId === parentId));
    const deletedIndex = Math.max(
      0,
      originalSiblings.findIndex((sibling) => sibling.id === node.id),
    );
    const remainingItems = db.viewItems.filter((item) => {
      if (item.id === node.id) return false;
      if (isViewCardItem(item) && item.parentItemId === node.id) return false;
      return true;
    });
    const remainingSiblings = sortByOrder(
      remainingItems.filter(
        (item): item is ViewNodeItem =>
          isViewNodeItem(item) && item.viewId === node.viewId && item.parentItemId === parentId,
      ),
    );
    const desiredOrder: ViewNodeItem[] = [...remainingSiblings];
    desiredOrder.splice(Math.min(deletedIndex, desiredOrder.length), 0, ...directChildren);
    const sequences = orderSequence(desiredOrder.length);
    const keyed = new Map(desiredOrder.map((item, index) => [item.id, sequences[index]]));
    const directChildIds = new Set(directChildren.map((c) => c.id));
    const nextItems = remainingItems.map((item) => {
      if (!isViewNodeItem(item)) return item;
      if (directChildIds.has(item.id)) {
        return { ...item, parentItemId: parentId, sortOrder: keyed.get(item.id) ?? item.sortOrder };
      }
      if (keyed.has(item.id)) return { ...item, sortOrder: keyed.get(item.id)! };
      return item;
    });
    const prefs: Prefs = { ...db.prefs };
    if (prefs.selectedNodeId === node.id) prefs.selectedNodeId = directChildren[0]?.id ?? parentId;
    return pruneMindmapExtras({ ...db, viewItems: nextItems, prefs }, new Set([node.id]));
  }

  // legacy 模式（保持既有测试断言 100% 兼容）
  const directChildren = sortByOrder(nodes.filter((child) => child.parentItemId === node.id));
  const originalSiblings = sortByOrder(nodes.filter((sibling) => sibling.parentItemId === parentId));
  const deletedIndex = Math.max(
    0,
    originalSiblings.findIndex((sibling) => sibling.id === node.id),
  );

  // 保留：不在子树里的节点；以及没挂在子树节点上的卡片（白板/看板卡片 parentItemId 为空，永远保留）
  const remainingItems = db.viewItems.filter((item) => {
    if (isViewNodeItem(item)) return !subtreeIds.has(item.id);
    return !(item.parentItemId && subtreeIds.has(item.parentItemId));
  });

  // 重新排号：先保住现有兄弟的相对顺序，再把上提的直属子节点插回被删节点原来的位置。
  const remainingSiblings = sortByOrder(
    remainingItems.filter(
      (item): item is ViewNodeItem =>
        isViewNodeItem(item) && item.viewId === node.viewId && item.parentItemId === parentId,
    ),
  );
  const desiredOrder: ViewNodeItem[] = [...remainingSiblings];
  desiredOrder.splice(Math.min(deletedIndex, desiredOrder.length), 0, ...directChildren);
  const sequences = orderSequence(desiredOrder.length);
  const keyed = new Map(desiredOrder.map((item, index) => [item.id, sequences[index]]));

  const promoted = directChildren.map((child) => ({
    ...child,
    parentItemId: parentId,
    sortOrder: keyed.get(child.id) ?? child.sortOrder,
  }));

  const nextItems = remainingItems
    .map((item) =>
      isViewNodeItem(item) && keyed.has(item.id) ? { ...item, sortOrder: keyed.get(item.id)! } : item,
    )
    .concat(promoted);

  const prefs: Prefs = { ...db.prefs };
  if (prefs.selectedNodeId && subtreeIds.has(prefs.selectedNodeId)) prefs.selectedNodeId = null;

  const removedIds = new Set([...subtreeIds].filter((id) => !directChildren.some((c) => c.id === id)));
  return pruneMindmapExtras({ ...db, viewItems: nextItems, prefs }, removedIds);
}

/** XMind 自由主题：在画布任意世界坐标创建独立自由主题根。 */
export function addFloatingViewNode(
  db: CrystalDb,
  viewId: string,
  title: string,
  pos: { x: number; y: number },
): { db: CrystalDb; node: ViewNodeItem | null } {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'mindmap') return { db, node: null };
  const nodes = viewNodes(db, viewId);
  const rootSiblings = sortByOrder(nodes.filter((n) => n.parentItemId === null));
  const last = rootSiblings[rootSiblings.length - 1];
  const sortOrder = orderBetween(last?.sortOrder ?? null, null);
  const timestamp = now();
  const node: ViewNodeItem = {
    id: newId('vi'),
    viewId,
    itemKind: 'node',
    parentItemId: null,
    title: title.trim() || '自由主题',
    isFloating: true,
    floatingPos: {
      x: Math.round(clamp(Number.isFinite(pos.x) ? pos.x : 0, -8000, 8000)),
      y: Math.round(clamp(Number.isFinite(pos.y) ? pos.y : 0, -8000, 8000)),
    },
    sortOrder,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  return {
    db: { ...db, viewItems: [...db.viewItems, node], prefs: { ...db.prefs, selectedNodeId: node.id } },
    node,
  };
}

/** XMind 插入父主题（Alt+Enter）：在选中节点与其当前父节点之间插入一个新父主题。 */
export function insertParentViewNode(
  db: CrystalDb,
  itemId: string,
  title = '新父主题',
): { db: CrystalDb; node: ViewNodeItem | null } {
  const target = db.viewItems.find((i) => i.id === itemId);
  if (!target || !isViewNodeItem(target) || target.parentItemId === null) return { db, node: null };
  const timestamp = now();
  const newParent: ViewNodeItem = {
    id: newId('vi'),
    viewId: target.viewId,
    itemKind: 'node',
    parentItemId: target.parentItemId,
    title: title.trim() || '新父主题',
    sortOrder: target.sortOrder,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const nextItems = db.viewItems
    .map((item) =>
      item.id === target.id && isViewNodeItem(item)
        ? { ...item, parentItemId: newParent.id, sortOrder: orderBetween(null, null), updatedAt: timestamp }
        : item,
    )
    .concat(newParent);
  return {
    db: { ...db, viewItems: nextItems, prefs: { ...db.prefs, selectedNodeId: newParent.id } },
    node: newParent,
  };
}

/** XMind 分支升级（Shift+Tab）：将节点提升为当前父节点的紧邻下一个兄弟。 */
export function outdentViewNode(db: CrystalDb, itemId: string): CrystalDb {
  const target = db.viewItems.find((i) => i.id === itemId);
  if (!target || !isViewNodeItem(target) || !target.parentItemId) return db;
  const parent = db.viewItems.find((i) => i.id === target.parentItemId);
  if (!parent || !isViewNodeItem(parent) || parent.parentItemId === null) return db;
  return moveViewNode(db, target.id, parent.id, 'after');
}

/** XMind 节点扩展属性更新（备注 / 标签胶囊 / 多标记 / 任务态 / 气泡附注 / 外链 / 混合结构 / 自由坐标）。 */
export function updateViewNodeExtras(
  db: CrystalDb,
  itemId: string,
  patch: {
    note?: string | null;
    labels?: string[] | null;
    markers?: NodeMarker[] | null;
    task?: 'todo' | 'done' | null;
    callout?: string | null;
    hyperlink?: string | null;
    structure?: MindmapLayoutMode | null;
    floatingPos?: { x: number; y: number } | null;
  },
): CrystalDb {
  return updateViewItem(db, itemId, (item) => {
    if (!isViewNodeItem(item)) return null;
    let next: ViewNodeItem = item;
    if ('note' in patch) {
      const v = typeof patch.note === 'string' ? patch.note.trim().slice(0, 2000) : '';
      if (v) next = { ...next, note: v };
      else {
        const { note: _n, ...rest } = next;
        next = rest;
      }
    }
    if ('labels' in patch) {
      const arr = Array.isArray(patch.labels)
        ? Array.from(new Set(patch.labels.map((l) => l.trim().slice(0, 24)).filter(Boolean))).slice(0, 8)
        : [];
      if (arr.length > 0) next = { ...next, labels: arr };
      else {
        const { labels: _l, ...rest } = next;
        next = rest;
      }
    }
    if ('markers' in patch) {
      const arr = Array.isArray(patch.markers)
        ? Array.from(new Set(patch.markers.filter((m) => NODE_MARKERS.includes(m)))).slice(0, 6)
        : [];
      if (arr.length > 0) next = { ...next, markers: arr, marker: arr[0] };
      else {
        const { markers: _ms, marker: _m, ...rest } = next;
        next = rest;
      }
    }
    if ('task' in patch) {
      if (patch.task === 'todo' || patch.task === 'done') next = { ...next, task: patch.task };
      else {
        const { task: _t, ...rest } = next;
        next = rest;
      }
    }
    if ('callout' in patch) {
      const v = typeof patch.callout === 'string' ? patch.callout.trim().slice(0, 120) : '';
      if (v) next = { ...next, callout: v };
      else {
        const { callout: _co, ...rest } = next;
        next = rest;
      }
    }
    if ('hyperlink' in patch) {
      const v = typeof patch.hyperlink === 'string' ? patch.hyperlink.trim().slice(0, 500) : '';
      if (v && /^https?:\/\//i.test(v)) next = { ...next, hyperlink: v };
      else {
        const { hyperlink: _hl, ...rest } = next;
        next = rest;
      }
    }
    if ('structure' in patch) {
      if (patch.structure && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(patch.structure)) {
        next = { ...next, structure: patch.structure };
      } else {
        const { structure: _st, ...rest } = next;
        next = rest;
      }
    }
    if ('floatingPos' in patch && next.isFloating && patch.floatingPos) {
      next = {
        ...next,
        floatingPos: {
          x: Math.round(clamp(patch.floatingPos.x, -8000, 8000)),
          y: Math.round(clamp(patch.floatingPos.y, -8000, 8000)),
        },
      };
    }
    return next === item ? null : { ...next, updatedAt: now() };
  });
}

/** XMind 跨分支关联连线 CRUD。 */
export function addMindmapRelation(
  db: CrystalDb,
  viewId: string,
  fromNodeId: string,
  toNodeId: string,
  label?: string,
  color?: NodeColor,
): CrystalDb {
  if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) return db;
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const nodeIds = new Set(viewNodes(db, viewId).map((n) => n.id));
  if (!nodeIds.has(fromNodeId) || !nodeIds.has(toNodeId)) return db;
  return updateViewConfig(db, viewId, (config) => {
    const rels = config.mindmapRelations ?? [];
    if (rels.some((r) => r.fromNodeId === fromNodeId && r.toNodeId === toNodeId)) return null;
    const rel: MindmapRelation = {
      id: `rel_${newId('vi').slice(3)}`,
      fromNodeId,
      toNodeId,
      ...(label?.trim() ? { label: label.trim().slice(0, 40) } : {}),
      ...(color && NODE_COLORS.includes(color) ? { color } : {}),
      dashed: true,
    };
    return { ...config, mindmapRelations: [...rels, rel] };
  });
}

export function updateMindmapRelation(
  db: CrystalDb,
  viewId: string,
  relationId: string,
  patch: { label?: string | null; color?: NodeColor | null; dashed?: boolean },
): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const rels = config.mindmapRelations ?? [];
    const idx = rels.findIndex((r) => r.id === relationId);
    if (idx < 0) return null;
    const cur = rels[idx];
    let next: MindmapRelation = { ...cur };
    if ('label' in patch) {
      const v = typeof patch.label === 'string' ? patch.label.trim().slice(0, 40) : '';
      if (v) next.label = v;
      else delete next.label;
    }
    if ('color' in patch) {
      if (patch.color && NODE_COLORS.includes(patch.color)) next.color = patch.color;
      else delete next.color;
    }
    if (typeof patch.dashed === 'boolean') next.dashed = patch.dashed;
    const copy = [...rels];
    copy[idx] = next;
    return { ...config, mindmapRelations: copy };
  });
}

export function removeMindmapRelation(db: CrystalDb, viewId: string, relationId: string): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const rels = config.mindmapRelations ?? [];
    const kept = rels.filter((r) => r.id !== relationId);
    if (kept.length === rels.length) return null;
    const next: ViewConfig = { ...config };
    if (kept.length > 0) next.mindmapRelations = kept;
    else delete next.mindmapRelations;
    return next;
  });
}

/** XMind 概要括号（Summary）CRUD。 */
export function addMindmapSummary(
  db: CrystalDb,
  viewId: string,
  nodeIds: readonly string[],
  title = '概要',
  color?: NodeColor,
): CrystalDb {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'mindmap' || nodeIds.length === 0) return db;
  const nodes = viewNodes(db, viewId);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const valid = nodeIds.map((id) => byId.get(id)).filter((n): n is ViewNodeItem => Boolean(n && n.parentItemId));
  if (valid.length === 0) return db;
  const parentNodeId = valid[0].parentItemId!;
  const sameParentIds = Array.from(new Set(valid.filter((n) => n.parentItemId === parentNodeId).map((n) => n.id)));
  if (sameParentIds.length === 0) return db;
  return updateViewConfig(db, viewId, (config) => {
    const sums = config.mindmapSummaries ?? [];
    const summary: MindmapSummary = {
      id: `sum_${newId('vi').slice(3)}`,
      parentNodeId,
      nodeIds: sameParentIds,
      title: title.trim().slice(0, 80) || '概要',
      ...(color && NODE_COLORS.includes(color) ? { color } : {}),
    };
    return { ...config, mindmapSummaries: [...sums, summary] };
  });
}

export function updateMindmapSummary(
  db: CrystalDb,
  viewId: string,
  summaryId: string,
  patch: { title?: string; color?: NodeColor | null },
): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const sums = config.mindmapSummaries ?? [];
    const idx = sums.findIndex((s) => s.id === summaryId);
    if (idx < 0) return null;
    const next = { ...sums[idx] };
    if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim().slice(0, 80);
    if ('color' in patch) {
      if (patch.color && NODE_COLORS.includes(patch.color)) next.color = patch.color;
      else delete next.color;
    }
    const copy = [...sums];
    copy[idx] = next;
    return { ...config, mindmapSummaries: copy };
  });
}

export function removeMindmapSummary(db: CrystalDb, viewId: string, summaryId: string): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const sums = config.mindmapSummaries ?? [];
    const kept = sums.filter((s) => s.id !== summaryId);
    if (kept.length === sums.length) return null;
    const next: ViewConfig = { ...config };
    if (kept.length > 0) next.mindmapSummaries = kept;
    else delete next.mindmapSummaries;
    return next;
  });
}

/** XMind 外框（Boundary）CRUD。 */
export function addMindmapBoundary(
  db: CrystalDb,
  viewId: string,
  nodeIds: readonly string[],
  title?: string,
  color: SectionColor = 'indigo',
): CrystalDb {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'mindmap' || nodeIds.length === 0) return db;
  const allIds = new Set(viewNodes(db, viewId).map((n) => n.id));
  const validIds = Array.from(new Set(nodeIds.filter((id) => allIds.has(id))));
  if (validIds.length === 0) return db;
  return updateViewConfig(db, viewId, (config) => {
    const bounds = config.mindmapBoundaries ?? [];
    const boundary: MindmapBoundary = {
      id: `bnd_${newId('vi').slice(3)}`,
      nodeIds: validIds,
      ...(title?.trim() ? { title: title.trim().slice(0, 60) } : {}),
      color: SECTION_COLORS.includes(color) ? color : 'indigo',
    };
    return { ...config, mindmapBoundaries: [...bounds, boundary] };
  });
}

export function updateMindmapBoundary(
  db: CrystalDb,
  viewId: string,
  boundaryId: string,
  patch: { title?: string | null; color?: SectionColor },
): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const bounds = config.mindmapBoundaries ?? [];
    const idx = bounds.findIndex((b) => b.id === boundaryId);
    if (idx < 0) return null;
    const next = { ...bounds[idx] };
    if ('title' in patch) {
      const v = typeof patch.title === 'string' ? patch.title.trim().slice(0, 60) : '';
      if (v) next.title = v;
      else delete next.title;
    }
    if (patch.color && SECTION_COLORS.includes(patch.color)) next.color = patch.color;
    const copy = [...bounds];
    copy[idx] = next;
    return { ...config, mindmapBoundaries: copy };
  });
}

export function removeMindmapBoundary(db: CrystalDb, viewId: string, boundaryId: string): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const bounds = config.mindmapBoundaries ?? [];
    const kept = bounds.filter((b) => b.id !== boundaryId);
    if (kept.length === bounds.length) return null;
    const next: ViewConfig = { ...config };
    if (kept.length > 0) next.mindmapBoundaries = kept;
    else delete next.mindmapBoundaries;
    return next;
  });
}

/** XMind 智能粘贴大纲（缩进文本 / Markdown 标题与列表 → 自动生成多级导图子树）。 */
export function importMindmapOutline(
  db: CrystalDb,
  viewId: string,
  parentNodeId: string,
  rawText: string,
): { db: CrystalDb; createdNodeIds: string[] } {
  const lines = rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { db, createdNodeIds: [] };

  interface ParsedEntry {
    depth: number;
    title: string;
    task?: 'todo' | 'done';
  }
  const entries: ParsedEntry[] = [];
  for (const line of lines) {
    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      entries.push({ depth: headingMatch[1].length - 1, title: headingMatch[2].trim() });
      continue;
    }
    const expanded = line.replace(/\t/g, '  ');
    const leadingSpaces = expanded.match(/^(\s*)/)?.[1].length ?? 0;
    let body = expanded.trim();
    let task: 'todo' | 'done' | undefined;
    const todoMatch = body.match(/^[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (todoMatch) {
      task = todoMatch[1].toLowerCase() === 'x' ? 'done' : 'todo';
      body = todoMatch[2].trim();
    } else {
      body = body.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim();
    }
    if (!body) continue;
    entries.push({ depth: Math.floor(leadingSpaces / 2), title: body, ...(task ? { task } : {}) });
  }
  if (entries.length === 0) return { db, createdNodeIds: [] };

  const minDepth = Math.min(...entries.map((e) => e.depth));
  let curDb = db;
  const createdNodeIds: string[] = [];
  const stack: Array<{ depth: number; nodeId: string }> = [{ depth: -1, nodeId: parentNodeId }];

  for (const entry of entries) {
    const relDepth = entry.depth - minDepth;
    while (stack.length > 1 && stack[stack.length - 1].depth >= relDepth) {
      stack.pop();
    }
    const targetParent = stack[stack.length - 1].nodeId;
    const res = addViewNode(curDb, { viewId, parentItemId: targetParent, title: entry.title });
    if (!res.node) continue;
    curDb = res.db;
    if (entry.task) {
      curDb = updateViewNodeExtras(curDb, res.node.id, { task: entry.task });
    }
    createdNodeIds.push(res.node.id);
    stack.push({ depth: relDepth, nodeId: res.node.id });
  }
  return { db: curDb, createdNodeIds };
}
