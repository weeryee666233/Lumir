import {
  BOARD_CARD_DEFAULT_WIDTH,
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  BOARD_EDGE_ARROWS,
  BOARD_EDGE_STYLES,
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  SECTION_COLORS,
  SECTION_HEADER_HEIGHT,
  SECTION_MAX_DEPTH,
  SECTION_PADDING,
  boardCardWidthOf,
  isViewCardItem,
  isViewSectionItem,
  viewEdges,
  type BoardAnchor,
  type BoardEdge,
  type BoardEdgeArrow,
  type BoardEdgeStyle,
  type BoardTextNode,
  type CrystalDb,
  type DisplayMode,
  type NoteCard,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type ViewSectionItem,
} from '../types';
import {
  newId,
} from '../../lib/id';
import {
  docFromPlainText,
} from '../richdoc';
import {
  DEFAULT_SECTION_TITLE,
  SECTION_CARD_INSET_X,
  SECTION_CARD_INSET_Y,
  appendSiblingOrder,
  clamp,
  clampPosition,
  clampSectionHeight,
  clampSectionWidth,
  isBoardAnchor,
  isFiniteNonNegative,
  newEdgeId,
  normalizeEdgeLabel,
  now,
  sectionCardItems,
  sectionColor,
  updateViewConfig,
  updateViewItem,
  viewCardItems,
  withViewItems,
} from './helpers';
import { insertCard, makeNoteCard } from './cards';
import { mountCardToView } from './views';

// ---------------------------------------------------------------------------
// 白板连线（v5：BoardEdge 存在 views.config.edges）
// ---------------------------------------------------------------------------

/** 同一对无序端点是否已有连线（画布上一条线只画一次）。 */
function hasBoardEdge(edges: readonly BoardEdge[], fromItemId: string, toItemId: string): boolean {
  return edges.some(
    (edge) =>
      (edge.fromItemId === fromItemId && edge.toItemId === toItemId) ||
      (edge.fromItemId === toItemId && edge.toItemId === fromItemId),
  );
}

/**
 * 白板连线：两端必须是同一视图里的卡片项，不能自环；
 * 同一对无序端点已存在则幂等返回原快照（store 用 `next === db` 判断 no-op）。
 * label 先 trim 再截断到 24 字；anchor 非白名单值会被丢弃。
 */
export function addBoardEdge(
  db: CrystalDb,
  viewId: string,
  fromItemId: string,
  toItemId: string,
  options: { fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor; label?: string } = {},
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  if (fromItemId === toItemId) return db;
  const itemIds = new Set(viewCardItems(db, viewId).map((item) => item.id));
  if (!itemIds.has(fromItemId) || !itemIds.has(toItemId)) return db;

  const fromAnchor = isBoardAnchor(options.fromAnchor) ? options.fromAnchor : undefined;
  const toAnchor = isBoardAnchor(options.toAnchor) ? options.toAnchor : undefined;
  const label = normalizeEdgeLabel(options.label);

  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    if (hasBoardEdge(edges, fromItemId, toItemId)) return null;
    const edge: BoardEdge = {
      id: newEdgeId(),
      fromItemId,
      toItemId,
      ...(fromAnchor ? { fromAnchor } : {}),
      ...(toAnchor ? { toAnchor } : {}),
      ...(label ? { label } : {}),
    };
    return { ...config, edges: [...edges, edge] };
  });
}

/**
 * 更新连线：`label` 传 null / 空串 = 清除关系词；锚点只接受白名单方位。
 * 没有任何实际变化时返回原快照。
 */
export function updateBoardEdge(
  db: CrystalDb,
  viewId: string,
  edgeId: string,
  patch: {
    label?: string | null;
    fromAnchor?: BoardAnchor;
    toAnchor?: BoardAnchor;
    style?: BoardEdgeStyle;
    dashed?: boolean;
    arrow?: BoardEdgeArrow;
    color?: SectionColor | null;
  },
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    const index = edges.findIndex((edge) => edge.id === edgeId);
    if (index < 0) return null;
    const current = edges[index];
    let next: BoardEdge = current;

    if ('label' in patch) {
      const label = normalizeEdgeLabel(patch.label);
      if (label !== current.label) {
        if (label === undefined) {
          const { label: _dropped, ...rest } = next;
          next = rest;
        } else {
          next = { ...next, label };
        }
      }
    }
    if (patch.fromAnchor !== undefined && isBoardAnchor(patch.fromAnchor) && patch.fromAnchor !== next.fromAnchor) {
      next = { ...next, fromAnchor: patch.fromAnchor };
    }
    if (patch.toAnchor !== undefined && isBoardAnchor(patch.toAnchor) && patch.toAnchor !== next.toAnchor) {
      next = { ...next, toAnchor: patch.toAnchor };
    }
    if (patch.style !== undefined && (BOARD_EDGE_STYLES as readonly string[]).includes(patch.style)) {
      const normalized = patch.style === 'curve' ? undefined : patch.style;
      if (normalized !== next.style) {
        if (normalized === undefined) {
          const { style: _s, ...rest } = next;
          next = rest;
        } else {
          next = { ...next, style: normalized };
        }
      }
    }
    if (patch.dashed !== undefined) {
      const nextDashed = patch.dashed === true ? true : undefined;
      if (nextDashed !== next.dashed) {
        if (nextDashed === undefined) {
          const { dashed: _d, ...rest } = next;
          next = rest;
        } else {
          next = { ...next, dashed: true };
        }
      }
    }
    if (patch.arrow !== undefined && (BOARD_EDGE_ARROWS as readonly string[]).includes(patch.arrow)) {
      const normalized = patch.arrow === 'end' ? undefined : patch.arrow;
      if (normalized !== next.arrow) {
        if (normalized === undefined) {
          const { arrow: _a, ...rest } = next;
          next = rest;
        } else {
          next = { ...next, arrow: normalized };
        }
      }
    }
    if ('color' in patch) {
      const nextColor =
        patch.color && SECTION_COLORS.includes(patch.color) ? patch.color : undefined;
      if (nextColor !== next.color) {
        if (nextColor === undefined) {
          const { color: _c, ...rest } = next;
          next = rest;
        } else {
          next = { ...next, color: nextColor };
        }
      }
    }
    if (next === current) return null;
    const nextEdges = [...edges];
    nextEdges[index] = next;
    return { ...config, edges: nextEdges };
  });
}

export function removeBoardEdge(db: CrystalDb, viewId: string, edgeId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    const kept = edges.filter((edge) => edge.id !== edgeId);
    if (kept.length === edges.length) return null;
    return { ...config, edges: kept };
  });
}

/** 反转连线方向：起点与终点互换，锚点同步互换，关系词原样保留。 */
export function reverseBoardEdge(db: CrystalDb, viewId: string, edgeId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    const index = edges.findIndex((edge) => edge.id === edgeId);
    if (index < 0) return null;
    const current = edges[index];
    const reversed: BoardEdge = {
      id: current.id,
      fromItemId: current.toItemId,
      toItemId: current.fromItemId,
      ...(current.toAnchor ? { fromAnchor: current.toAnchor } : {}),
      ...(current.fromAnchor ? { toAnchor: current.fromAnchor } : {}),
      ...(current.label ? { label: current.label } : {}),
      ...(current.style ? { style: current.style } : {}),
      ...(current.dashed ? { dashed: true } : {}),
      ...(current.arrow ? { arrow: current.arrow } : {}),
      ...(current.color ? { color: current.color } : {}),
    };
    const nextEdges = [...edges];
    nextEdges[index] = reversed;
    return { ...config, edges: nextEdges };
  });
}

/**
 * v4 兼容包装：旧签名（无 anchor / label）转调 addBoardEdge。
 * store / UI 还没切完时保留，内部已统一写 config.edges。
 */
export function addViewEdge(
  db: CrystalDb,
  viewId: string,
  fromItemId: string,
  toItemId: string,
): CrystalDb {
  return addBoardEdge(db, viewId, fromItemId, toItemId);
}

/** v4 兼容包装：按无序端点找到那条连线再删（旧 ViewEdge 没有 id）。 */
export function removeViewEdge(
  db: CrystalDb,
  viewId: string,
  fromItemId: string,
  toItemId: string,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  const edge = viewEdges(view).find(
    (entry) =>
      (entry.fromItemId === fromItemId && entry.toItemId === toItemId) ||
      (entry.fromItemId === toItemId && entry.toItemId === fromItemId),
  );
  if (!edge) return db;
  return removeBoardEdge(db, viewId, edge.id);
}

/**
 * 白板卡片拖拽落点：item 必须属于某个白板视图；坐标钳到非负（invariant 要求 >= 0），
 * 非有限数（NaN / Infinity，通常是手势计算坏了）原样返回，避免把坏坐标写进库。
 */
export function moveBoardItem(db: CrystalDb, itemId: string, x: number, y: number): CrystalDb {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return db;
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'board') return db;
  const posX = Math.max(0, x);
  const posY = Math.max(0, y);
  if (item.posX === posX && item.posY === posY) return db;
  return withViewItems(
    db,
    db.viewItems.map((entry) =>
      entry.id === itemId ? { ...item, posX, posY, updatedAt: now() } : entry,
    ),
  );
}

/**
 * 批量移动白板卡片（多选一起拖）：一次原子更新坐标与可选分区归属，撤销栈只记一步。
 */
export function moveBoardItemsBatch(
  db: CrystalDb,
  viewId: string,
  moves: readonly { itemId: string; x: number; y: number; sectionId?: string | null }[],
): CrystalDb {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board' || moves.length === 0) return db;
  const validSectionIds = new Set(
    db.viewItems
      .filter((entry) => isViewSectionItem(entry) && entry.viewId === viewId)
      .map((entry) => entry.id),
  );
  const moveMap = new Map(moves.map((m) => [m.itemId, m]));
  let changed = false;
  const timestamp = now();
  const nextItems = db.viewItems.map((entry) => {
    if (!isViewCardItem(entry) || entry.viewId !== viewId) return entry;
    const move = moveMap.get(entry.id);
    if (!move || !Number.isFinite(move.x) || !Number.isFinite(move.y)) return entry;
    const posX = Math.max(0, move.x);
    const posY = Math.max(0, move.y);
    let nextParent = entry.parentItemId ?? null;
    if (move.sectionId !== undefined) {
      if (move.sectionId === null) nextParent = null;
      else if (validSectionIds.has(move.sectionId)) nextParent = move.sectionId;
    }
    if (entry.posX === posX && entry.posY === posY && (entry.parentItemId ?? null) === nextParent) {
      return entry;
    }
    changed = true;
    return { ...entry, posX, posY, parentItemId: nextParent, updatedAt: timestamp };
  });
  return changed ? withViewItems(db, nextItems) : db;
}

// ---------------------------------------------------------------------------
// 白板 Section 分区（v5：itemKind='section' 的空间分区框）
// ---------------------------------------------------------------------------

/** 同视图 Section 的排序键追加（在所有视图项之后，避免和卡片撞键）。 */
function appendSectionOrder(db: CrystalDb, viewId: string): string {
  return appendSiblingOrder(db.viewItems.filter((item) => item.viewId === viewId));
}

/**
 * 在白板里新建一个 Section 分区框。
 *
 * - 只有白板支持（其它视图返回 `section: null`，store 据此提示）；
 * - 标题 trim 后为空 → 「新分区」（标题非空不变量）；
 * - 坐标 clamp 到 >= 0；宽高缺省 320×240，越界收敛到安全区间；
 * - 色板缺省 slate，不在 SECTION_COLORS 里的值回落默认色。
 */
/** 计算 Section 在同视图嵌套树中的深度（1 = 顶层，最多 SECTION_MAX_DEPTH）。 */
function sectionDepthOf(byId: ReadonlyMap<string, ViewSectionItem>, sectionId: string): number {
  let depth = 1;
  const visited = new Set<string>([sectionId]);
  let cursor = byId.get(sectionId)?.parentItemId ?? null;
  while (cursor && byId.has(cursor) && !visited.has(cursor)) {
    visited.add(cursor);
    depth += 1;
    cursor = byId.get(cursor)?.parentItemId ?? null;
  }
  return depth;
}

/** 收集某个 Section 的全部后代 Section id（不含自己，防成环）。 */
function sectionDescendantIds(sections: readonly ViewSectionItem[], rootId: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const section of sections) {
    if (!section.parentItemId) continue;
    const bucket = childrenOf.get(section.parentItemId);
    if (bucket) bucket.push(section.id);
    else childrenOf.set(section.parentItemId, [section.id]);
  }
  const result = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const childId of childrenOf.get(current) ?? []) {
      if (childId === rootId || result.has(childId)) continue;
      result.add(childId);
      stack.push(childId);
    }
  }
  return result;
}

/** 计算某个 Section 子树向下延伸的最大层数（叶分区 = 0，有一层子分区 = 1）。 */
function sectionSubtreeHeight(sections: readonly ViewSectionItem[], rootId: string): number {
  const childrenOf = new Map<string, string[]>();
  for (const section of sections) {
    if (!section.parentItemId) continue;
    const bucket = childrenOf.get(section.parentItemId);
    if (bucket) bucket.push(section.id);
    else childrenOf.set(section.parentItemId, [section.id]);
  }
  const visited = new Set<string>([rootId]);
  const walk = (id: string): number => {
    let maxChild = 0;
    for (const childId of childrenOf.get(id) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      maxChild = Math.max(maxChild, 1 + walk(childId));
    }
    return maxChild;
  };
  return walk(rootId);
}

/** 校验把 sectionId 嵌套进 parentSectionId 是否合法（同视图、不成环、不超过 SECTION_MAX_DEPTH）。 */
function canNestBoardSection(
  sections: readonly ViewSectionItem[],
  sectionId: string,
  parentSectionId: string | null,
): boolean {
  if (parentSectionId === null) return true;
  if (parentSectionId === sectionId) return false;
  const byId = new Map(sections.map((item) => [item.id, item]));
  if (!byId.has(parentSectionId)) return false;
  const descendants = sectionDescendantIds(sections, sectionId);
  if (descendants.has(parentSectionId)) return false;
  const parentDepth = sectionDepthOf(byId, parentSectionId);
  const subtreeH = byId.has(sectionId) ? sectionSubtreeHeight(sections, sectionId) : 0;
  return parentDepth + 1 + subtreeH <= SECTION_MAX_DEPTH;
}

export function createBoardSection(
  db: CrystalDb,
  input: {
    viewId: string;
    title: string;
    x: number;
    y: number;
    width?: number;
    height?: number;
    color?: SectionColor;
    parentItemId?: string | null;
  },
): { db: CrystalDb; section: ViewSectionItem | null } {
  const view = db.views.find((item) => item.id === input.viewId);
  if (!view || view.viewType !== 'board') return { db, section: null };
  let parentItemId: string | undefined;
  if (input.parentItemId) {
    const viewSections = db.viewItems.filter(
      (item): item is ViewSectionItem => item.viewId === view.id && isViewSectionItem(item),
    );
    if (canNestBoardSection(viewSections, '__new__', input.parentItemId)) {
      parentItemId = input.parentItemId;
    }
  }
  const timestamp = now();
  const section: ViewSectionItem = {
    id: newId('vi'),
    viewId: view.id,
    itemKind: 'section',
    title: input.title.trim() || DEFAULT_SECTION_TITLE,
    posX: clampPosition(input.x, 24),
    posY: clampPosition(input.y, 24),
    width: clampSectionWidth(input.width) ?? DEFAULT_SECTION_WIDTH,
    height: clampSectionHeight(input.height) ?? DEFAULT_SECTION_HEIGHT,
    color: sectionColor(input.color),
    ...(parentItemId ? { parentItemId } : {}),
    sortOrder: appendSectionOrder(db, view.id),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  return { db: { ...db, viewItems: [...db.viewItems, section] }, section };
}

/** 分区改名：空标题原样返回（不把标题改成空串）。 */
export function renameBoardSection(db: CrystalDb, sectionId: string, title: string): CrystalDb {
  const trimmed = title.trim();
  if (!trimmed) return db;
  return updateViewItem(db, sectionId, (item) => {
    if (!isViewSectionItem(item) || item.title === trimmed) return null;
    return { ...item, title: trimmed, updatedAt: now() };
  });
}

/** 分区局部更新：坐标 clamp >= 0，尺寸收敛，颜色必须命中色板，支持锁定态与折叠态。 */
export function updateBoardSection(
  db: CrystalDb,
  sectionId: string,
  patch: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    color?: SectionColor;
    locked?: boolean;
    collapsed?: boolean;
  },
): CrystalDb {
  return updateViewItem(db, sectionId, (item) => {
    if (!isViewSectionItem(item)) return null;
    let next = item;
    if (patch.x !== undefined && Number.isFinite(patch.x) && Math.max(0, patch.x) !== item.posX) {
      next = { ...next, posX: Math.max(0, patch.x) };
    }
    if (patch.y !== undefined && Number.isFinite(patch.y) && Math.max(0, patch.y) !== item.posY) {
      next = { ...next, posY: Math.max(0, patch.y) };
    }
    const width = clampSectionWidth(patch.width);
    if (width !== undefined && width !== item.width) next = { ...next, width };
    const height = clampSectionHeight(patch.height);
    if (height !== undefined && height !== item.height) next = { ...next, height };
    if (patch.color !== undefined && patch.color !== item.color && SECTION_COLORS.includes(patch.color)) {
      next = { ...next, color: patch.color };
    }
    if (patch.locked !== undefined) {
      const nextLocked = patch.locked === true;
      if (Boolean(next.locked) !== nextLocked) {
        if (nextLocked) {
          next = { ...next, locked: true };
        } else {
          const { locked: _unlocked, ...rest } = next;
          next = rest;
        }
      }
    }
    if (patch.collapsed !== undefined) {
      const nextCollapsed = patch.collapsed === true;
      if (Boolean(next.collapsed) !== nextCollapsed) {
        if (nextCollapsed) {
          next = { ...next, collapsed: true };
        } else {
          const { collapsed: _expanded, ...rest } = next;
          next = rest;
        }
      }
    }
    return next === item ? null : { ...next, updatedAt: now() };
  });
}

/**
 * 拖动分区框：Section 与所有后代子分区、所有归属卡片按**同一 delta** 平移，一次提交。
 * 目标坐标 clamp 到 >= 0；后代各自再 clamp 一次（贴边时允许相对位置轻微挤压，但不写负坐标）。
 */
export function moveBoardSectionTo(db: CrystalDb, sectionId: string, x: number, y: number): CrystalDb {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return db;
  const section = db.viewItems.find((item) => item.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const posX = Math.max(0, x);
  const posY = Math.max(0, y);
  const deltaX = posX - section.posX;
  const deltaY = posY - section.posY;
  if (deltaX === 0 && deltaY === 0) return db;

  const viewSections = db.viewItems.filter(
    (item): item is ViewSectionItem => item.viewId === section.viewId && isViewSectionItem(item),
  );
  const affectedSections = sectionDescendantIds(viewSections, sectionId);
  affectedSections.add(sectionId);

  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((item) => {
      if (item.viewId !== section.viewId) return item;
      if (isViewSectionItem(item) && affectedSections.has(item.id)) {
        if (item.id === sectionId) return { ...item, posX, posY, updatedAt: timestamp };
        return {
          ...item,
          posX: Math.max(0, item.posX + deltaX),
          posY: Math.max(0, item.posY + deltaY),
          updatedAt: timestamp,
        };
      }
      if (!isViewCardItem(item) || !item.parentItemId || !affectedSections.has(item.parentItemId)) {
        return item;
      }
      // 有坐标 → 按同一 delta 平移；坐标缺失（坏数据）→ 直接落到分区内边距处
      const cardX = isFiniteNonNegative(item.posX) ? item.posX + deltaX : posX + SECTION_CARD_INSET_X;
      const cardY = isFiniteNonNegative(item.posY) ? item.posY + deltaY : posY + SECTION_CARD_INSET_Y;
      return {
        ...item,
        posX: Math.max(0, cardX),
        posY: Math.max(0, cardY),
        updatedAt: timestamp,
      };
    }),
  );
}

/**
 * 分区嵌套 / 移出父分区（支持最多 4 层嵌套，自动防自指 / 防成环 / 防超深）。
 * 传入 x / y 时会同步平移本分区与所有后代子分区和卡片。
 */
export function setBoardSectionParent(
  db: CrystalDb,
  sectionId: string,
  parentSectionId: string | null,
  x?: number,
  y?: number,
): CrystalDb {
  const section = db.viewItems.find((item) => item.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const viewSections = db.viewItems.filter(
    (item): item is ViewSectionItem => item.viewId === section.viewId && isViewSectionItem(item),
  );
  if (!canNestBoardSection(viewSections, sectionId, parentSectionId)) return db;

  let nextDb = db;
  if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
    nextDb = moveBoardSectionTo(nextDb, sectionId, x, y);
  }
  const currentParent = section.parentItemId ?? null;
  if (currentParent === parentSectionId) return nextDb;

  const timestamp = now();
  return withViewItems(
    nextDb,
    nextDb.viewItems.map((item) => {
      if (item.id !== sectionId || !isViewSectionItem(item)) return item;
      if (parentSectionId === null) {
        return { ...item, parentItemId: null, updatedAt: timestamp };
      }
      return { ...item, parentItemId: parentSectionId, updatedAt: timestamp };
    }),
  );
}

/**
 * 删除分区框：直属子卡片与子分区自动提升到被删分区的父级（顶层则置空），坐标全部保留。
 * 连线只连卡片，不受影响。
 */
export function deleteBoardSection(db: CrystalDb, sectionId: string): CrystalDb {
  const section = db.viewItems.find((item) => item.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const promotedParent = section.parentItemId ?? null;
  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems
      .filter((item) => item.id !== sectionId)
      .map((item) => {
        if (item.viewId !== section.viewId) return item;
        if (isViewCardItem(item) && item.parentItemId === sectionId) {
          return { ...item, parentItemId: promotedParent, updatedAt: timestamp };
        }
        if (isViewSectionItem(item) && item.parentItemId === sectionId) {
          return { ...item, parentItemId: promotedParent, updatedAt: timestamp };
        }
        return item;
      }),
  );
}

/**
 * 卡片归入 / 移出分区（白板专用）。
 *
 * - `sectionId = null`：脱离分区（parentItemId 置空），坐标保留或按 x/y 更新；
 * - `sectionId` 必须是同视图的 Section，否则原样返回（不造悬空层级）；
 * - 显式 x / y 会 clamp 到 >= 0；缺省则保持卡片原坐标。
 *
 * 「整理即归库」（未归类卡放入真实主库的分区后自动改 libraryId）属于调用方语义，
 * 由 store 在同一事务里接着调 `moveCardToLibrary`，领域层不在这里做。
 */
export function moveBoardItemToSection(
  db: CrystalDb,
  itemId: string,
  sectionId: string | null,
  x?: number,
  y?: number,
): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'board') return db;

  let parentItemId: string | null = null;
  if (sectionId !== null) {
    const section = db.viewItems.find((entry) => entry.id === sectionId);
    if (!section || !isViewSectionItem(section) || section.viewId !== view.id) return db;
    parentItemId = section.id;
  }

  let posX = item.posX;
  let posY = item.posY;
  if (x !== undefined && Number.isFinite(x)) posX = Math.max(0, x);
  if (y !== undefined && Number.isFinite(y)) posY = Math.max(0, y);

  const currentParent = item.parentItemId ?? null;
  if (currentParent === parentItemId && posX === item.posX && posY === item.posY) return db;
  return withViewItems(
    db,
    db.viewItems.map((entry) =>
      entry.id === itemId ? { ...item, parentItemId, posX, posY, updatedAt: now() } : entry,
    ),
  );
}

/**
 * Heptabase 式一键成组：按选中卡片的当前包围盒创建 Section，并把这些卡片归入该分区。
 * 若卡片贴近画布左上角导致 Section 坐标需要留出标题栏空间，会自动轻推卡片保证不压住标题栏且坐标 >= 0。
 */
export function groupBoardItemsIntoSection(
  db: CrystalDb,
  viewId: string,
  itemIds: readonly string[],
  options: {
    title?: string;
    color?: SectionColor;
    cardHeights?: Readonly<Record<string, number>>;
  } = {},
): { db: CrystalDb; section: ViewSectionItem | null } {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return { db, section: null };
  const targetIdSet = new Set(itemIds);
  const targets = db.viewItems.filter(
    (entry): entry is ViewCardItem =>
      isViewCardItem(entry) && entry.viewId === viewId && targetIdSet.has(entry.id),
  );
  if (targets.length === 0) return { db, section: null };

  const defaultCardHeight = 148;
  const padX = SECTION_PADDING;
  const padTop = SECTION_HEADER_HEIGHT + SECTION_PADDING;
  const padBottom = SECTION_PADDING;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const item of targets) {
    const x = isFiniteNonNegative(item.posX) ? item.posX : 24;
    const y = isFiniteNonNegative(item.posY) ? item.posY : 24;
    const w = boardCardWidthOf(item);
    const rawH = options.cardHeights?.[item.id];
    const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : defaultCardHeight;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }

  // 若卡片太靠左上角，补一点正向偏移让标题栏与内边距放得下
  const shiftX = Math.max(0, padX - minX);
  const shiftY = Math.max(0, padTop - minY);
  const secX = Math.max(0, Math.round(minX + shiftX - padX));
  const secY = Math.max(0, Math.round(minY + shiftY - padTop));
  const secW = Math.round(maxX - minX + padX * 2);
  const secH = Math.round(maxY - minY + padTop + padBottom);

  const created = createBoardSection(db, {
    viewId,
    title: options.title ?? '新分区',
    x: secX,
    y: secY,
    width: secW,
    height: secH,
    color: options.color,
  });
  if (!created.section) return { db, section: null };

  const sectionId = created.section.id;
  const timestamp = now();
  const nextDb = withViewItems(
    created.db,
    created.db.viewItems.map((entry) => {
      if (!isViewCardItem(entry) || entry.viewId !== viewId || !targetIdSet.has(entry.id)) return entry;
      const baseX = isFiniteNonNegative(entry.posX) ? entry.posX : 24;
      const baseY = isFiniteNonNegative(entry.posY) ? entry.posY : 24;
      return {
        ...entry,
        parentItemId: sectionId,
        posX: Math.max(0, Math.round(baseX + shiftX)),
        posY: Math.max(0, Math.round(baseY + shiftY)),
        updatedAt: timestamp,
      };
    }),
  );
  return { db: nextDb, section: created.section };
}

/**
 * Heptabase 式分区自动整理（Tidy Grid）：把分区内卡片按干净网格整齐排列，并把分区框收合到贴合尺寸。
 */
export function tidyBoardSection(
  db: CrystalDb,
  sectionId: string,
  cardHeights: Readonly<Record<string, number>> = {},
): CrystalDb {
  const section = db.viewItems.find((entry) => entry.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const children = sectionCardItems(db, section.viewId, sectionId);
  if (children.length === 0) return db;

  // 按当前阅读顺序（先按 64px 行带自上而下，同行自左而右；严格弱序可传递）
  const ordered = [...children].sort((a, b) => {
    const ay = isFiniteNonNegative(a.posY) ? a.posY : 0;
    const by = isFiniteNonNegative(b.posY) ? b.posY : 0;
    const rowDiff = Math.floor(ay / 64) - Math.floor(by / 64);
    if (rowDiff !== 0) return rowDiff;
    const ax = isFiniteNonNegative(a.posX) ? a.posX : 0;
    const bx = isFiniteNonNegative(b.posX) ? b.posX : 0;
    return ax - bx || ay - by;
  });

  const defaultCardHeight = 148;
  const gapX = 18;
  const gapY = 18;
  const columns = ordered.length <= 2 ? ordered.length : ordered.length <= 4 ? 2 : 3;

  const startX = section.posX + SECTION_PADDING;
  const startY = section.posY + SECTION_HEADER_HEIGHT + SECTION_PADDING;
  const posById = new Map<string, { x: number; y: number }>();

  let cursorY = startY;
  let maxRight = startX + BOARD_CARD_DEFAULT_WIDTH;
  for (let rowStart = 0; rowStart < ordered.length; rowStart += columns) {
    const row = ordered.slice(rowStart, rowStart + columns);
    let rowHeight = 0;
    let cursorX = startX;
    row.forEach((item) => {
      const w = boardCardWidthOf(item);
      const x = Math.round(cursorX);
      const y = Math.round(cursorY);
      posById.set(item.id, { x: Math.max(0, x), y: Math.max(0, y) });
      const rawH = cardHeights[item.id];
      const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : defaultCardHeight;
      rowHeight = Math.max(rowHeight, h);
      cursorX += w + gapX;
      maxRight = Math.max(maxRight, x + w);
    });
    cursorY += rowHeight + gapY;
  }

  const totalWidth = clampSectionWidth(Math.round(maxRight - section.posX + SECTION_PADDING)) ?? section.width;
  const totalHeight =
    clampSectionHeight(Math.round(cursorY - gapY - section.posY + SECTION_PADDING)) ?? section.height;

  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((entry) => {
      if (entry.id === sectionId && isViewSectionItem(entry)) {
        return { ...entry, width: totalWidth, height: totalHeight, updatedAt: timestamp };
      }
      if (!isViewCardItem(entry)) return entry;
      const pos = posById.get(entry.id);
      if (!pos) return entry;
      return { ...entry, posX: Math.max(0, pos.x), posY: Math.max(0, pos.y), updatedAt: timestamp };
    }),
  );
}

/**
 * 更新白板卡片的展示属性：三态折叠/摘要/展开、单卡自定义宽度、单卡位置锁定。
 */
export function updateBoardCardItem(
  db: CrystalDb,
  itemId: string,
  patch: { displayMode?: DisplayMode; width?: number | null; locked?: boolean; cardColor?: SectionColor | null },
): CrystalDb {
  const target = db.viewItems.find((entry) => entry.id === itemId);
  if (!target || !isViewCardItem(target)) return db;
  const view = db.views.find((entry) => entry.id === target.viewId);
  if (!view || view.viewType !== 'board') return db;

  return updateViewItem(db, itemId, (item) => {
    if (!isViewCardItem(item)) return null;
    let next = item;
    if (
      patch.displayMode !== undefined &&
      (patch.displayMode === 'folded' || patch.displayMode === 'compact' || patch.displayMode === 'full') &&
      patch.displayMode !== next.displayMode
    ) {
      next = { ...next, displayMode: patch.displayMode };
    }
    if (patch.width === null) {
      if (next.width !== undefined) {
        const { width: _resetWidth, ...rest } = next;
        next = rest;
      }
    } else if (typeof patch.width === 'number' && Number.isFinite(patch.width)) {
      const clamped = Math.round(
        Math.min(BOARD_CARD_MAX_WIDTH, Math.max(BOARD_CARD_MIN_WIDTH, patch.width)),
      );
      if (clamped !== next.width) {
        next = { ...next, width: clamped };
      }
    }
    if (patch.locked !== undefined) {
      const nextLocked = patch.locked === true;
      if (Boolean(next.locked) !== nextLocked) {
        if (nextLocked) {
          next = { ...next, locked: true };
        } else {
          const { locked: _unlocked, ...rest } = next;
          next = rest;
        }
      }
    }
    if ('cardColor' in patch) {
      const nextColor =
        patch.cardColor && SECTION_COLORS.includes(patch.cardColor) ? patch.cardColor : undefined;
      if (nextColor !== next.cardColor) {
        if (nextColor === undefined) {
          const { cardColor: _cc, ...rest } = next;
          next = rest;
        } else {
          next = { ...next, cardColor: nextColor };
        }
      }
    }
    return next === item ? null : { ...next, updatedAt: now() };
  });
}

/** 整板布局锁定开关（写进 `views.config.boardLocked`）。 */
export function setBoardLocked(db: CrystalDb, viewId: string, locked: boolean): CrystalDb {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  const current = view.config?.boardLocked === true;
  if (current === locked) return db;
  const nextConfig: ViewConfig = { ...(view.config ?? {}) };
  if (locked) nextConfig.boardLocked = true;
  else delete nextConfig.boardLocked;
  const timestamp = now();
  return {
    ...db,
    views: db.views.map((entry) =>
      entry.id === viewId ? { ...entry, config: nextConfig, updatedAt: timestamp } : entry,
    ),
  };
}

/**
 * Heptabase 式多选卡片整理排列（Tidy Up）：把选中的未锁定卡片按网格 / 水平行 / 垂直列排齐。
 */
export function tidyBoardItems(
  db: CrystalDb,
  viewId: string,
  itemIds: readonly string[],
  mode: 'grid' | 'row' | 'column' = 'grid',
  cardHeights: Readonly<Record<string, number>> = {},
): CrystalDb {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  const idSet = new Set(itemIds);
  const targets = db.viewItems.filter(
    (entry): entry is ViewCardItem =>
      isViewCardItem(entry) && entry.viewId === viewId && idSet.has(entry.id) && !entry.locked,
  );
  if (targets.length < 2) return db;

  const ordered = [...targets].sort((a, b) => {
    const ay = isFiniteNonNegative(a.posY) ? a.posY : 0;
    const by = isFiniteNonNegative(b.posY) ? b.posY : 0;
    if (mode === 'row') {
      const ax = isFiniteNonNegative(a.posX) ? a.posX : 0;
      const bx = isFiniteNonNegative(b.posX) ? b.posX : 0;
      return ax - bx || ay - by;
    }
    if (mode === 'column') return ay - by;
    const rowDiff = Math.floor(ay / 64) - Math.floor(by / 64);
    if (rowDiff !== 0) return rowDiff;
    const ax = isFiniteNonNegative(a.posX) ? a.posX : 0;
    const bx = isFiniteNonNegative(b.posX) ? b.posX : 0;
    return ax - bx || ay - by;
  });

  const startX = Math.max(
    0,
    Math.round(Math.min(...ordered.map((item) => (isFiniteNonNegative(item.posX) ? item.posX : 24)))),
  );
  const startY = Math.max(
    0,
    Math.round(Math.min(...ordered.map((item) => (isFiniteNonNegative(item.posY) ? item.posY : 24)))),
  );
  const defaultCardHeight = 148;
  const gapX = 20;
  const gapY = 20;
  const columns =
    mode === 'row'
      ? ordered.length
      : mode === 'column'
        ? 1
        : ordered.length <= 2
          ? ordered.length
          : ordered.length <= 4
            ? 2
            : 3;

  const posById = new Map<string, { x: number; y: number }>();
  let cursorY = startY;
  for (let rowStart = 0; rowStart < ordered.length; rowStart += columns) {
    const row = ordered.slice(rowStart, rowStart + columns);
    let cursorX = startX;
    let rowHeight = 0;
    for (const item of row) {
      const w = boardCardWidthOf(item);
      const rawH = cardHeights[item.id];
      const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : defaultCardHeight;
      posById.set(item.id, { x: Math.max(0, Math.round(cursorX)), y: Math.max(0, Math.round(cursorY)) });
      cursorX += w + gapX;
      rowHeight = Math.max(rowHeight, h);
    }
    cursorY += rowHeight + gapY;
  }

  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((entry) => {
      if (!isViewCardItem(entry)) return entry;
      const pos = posById.get(entry.id);
      if (!pos) return entry;
      return { ...entry, posX: Math.max(0, pos.x), posY: Math.max(0, pos.y), updatedAt: timestamp };
    }),
  );
}

/**
 * Heptabase 式画布就地建卡：在白板指定世界坐标直接新建一张文档卡并挂载（归属当前白板主库）。
 */
export function createAndMountBoardCard(
  db: CrystalDb,
  viewId: string,
  input: { x: number; y: number; sectionId?: string | null; title?: string },
): { db: CrystalDb; card: NoteCard | null; item: ViewCardItem | null } {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return { db, card: null, item: null };
  const title = input.title?.trim() || '新卡片';
  const card = makeNoteCard({
    libraryId: view.libraryId,
    doc: docFromPlainText(title),
  });
  let nextDb = insertCard(db, card);
  const validSectionId =
    input.sectionId &&
    nextDb.viewItems.some(
      (entry) => entry.id === input.sectionId && entry.viewId === view.id && isViewSectionItem(entry),
    )
      ? input.sectionId
      : null;
  const mounted = mountCardToView(nextDb, view.id, card.id, {
    sectionId: validSectionId,
    posX: clampPosition(input.x, 24),
    posY: clampPosition(input.y, 24),
  });
  return { db: mounted.db, card, item: mounted.item };
}

/** Heptabase 级多选卡片精准对齐与等距分布（Align L/C/R/T/M/B & Distribute H/V）。 */
export type BoardAlignmentKind =
  | 'left'
  | 'center'
  | 'right'
  | 'top'
  | 'middle'
  | 'bottom'
  | 'distribute-h'
  | 'distribute-v';

export function alignBoardItems(
  db: CrystalDb,
  viewId: string,
  itemIds: readonly string[],
  alignment: BoardAlignmentKind,
  measuredHeights?: Readonly<Record<string, number>>,
): CrystalDb {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'board' || view.config?.boardLocked) return db;
  const wanted = new Set(itemIds);
  const targets = db.viewItems.filter(
    (item): item is ViewCardItem =>
      item.viewId === viewId && isViewCardItem(item) && wanted.has(item.id) && !item.locked,
  );
  if (targets.length < 2) return db;

  const rects = targets.map((item) => {
    const x = item.posX ?? 24;
    const y = item.posY ?? 24;
    const w = boardCardWidthOf(item);
    const h = measuredHeights?.[item.id] ?? (item.displayMode === 'folded' ? 46 : 148);
    return { item, x, y, w, h };
  });

  const updates = new Map<string, { posX: number; posY: number }>();
  if (alignment === 'left') {
    const minX = Math.min(...rects.map((r) => r.x));
    for (const r of rects) updates.set(r.item.id, { posX: minX, posY: r.y });
  } else if (alignment === 'right') {
    const maxR = Math.max(...rects.map((r) => r.x + r.w));
    for (const r of rects) updates.set(r.item.id, { posX: Math.max(0, maxR - r.w), posY: r.y });
  } else if (alignment === 'center') {
    const minX = Math.min(...rects.map((r) => r.x));
    const maxR = Math.max(...rects.map((r) => r.x + r.w));
    const mid = (minX + maxR) / 2;
    for (const r of rects) updates.set(r.item.id, { posX: Math.max(0, Math.round(mid - r.w / 2)), posY: r.y });
  } else if (alignment === 'top') {
    const minY = Math.min(...rects.map((r) => r.y));
    for (const r of rects) updates.set(r.item.id, { posX: r.x, posY: minY });
  } else if (alignment === 'bottom') {
    const maxB = Math.max(...rects.map((r) => r.y + r.h));
    for (const r of rects) updates.set(r.item.id, { posX: r.x, posY: Math.max(0, maxB - r.h) });
  } else if (alignment === 'middle') {
    const minY = Math.min(...rects.map((r) => r.y));
    const maxB = Math.max(...rects.map((r) => r.y + r.h));
    const mid = (minY + maxB) / 2;
    for (const r of rects) updates.set(r.item.id, { posX: r.x, posY: Math.max(0, Math.round(mid - r.h / 2)) });
  } else if (alignment === 'distribute-h' && rects.length >= 3) {
    const sorted = [...rects].sort((a, b) => a.x - b.x);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const totalW = sorted.reduce((acc, r) => acc + r.w, 0);
    const span = last.x + last.w - first.x;
    const gap = (span - totalW) / (sorted.length - 1);
    let cursor = first.x;
    for (const r of sorted) {
      updates.set(r.item.id, { posX: Math.max(0, Math.round(cursor)), posY: r.y });
      cursor += r.w + gap;
    }
  } else if (alignment === 'distribute-v' && rects.length >= 3) {
    const sorted = [...rects].sort((a, b) => a.y - b.y);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const totalH = sorted.reduce((acc, r) => acc + r.h, 0);
    const span = last.y + last.h - first.y;
    const gap = (span - totalH) / (sorted.length - 1);
    let cursor = first.y;
    for (const r of sorted) {
      updates.set(r.item.id, { posX: r.x, posY: Math.max(0, Math.round(cursor)) });
      cursor += r.h + gap;
    }
  } else {
    return db;
  }

  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((item) => {
      const next = updates.get(item.id);
      if (!next || !isViewCardItem(item)) return item;
      return { ...item, posX: Math.round(next.posX), posY: Math.round(next.posY), updatedAt: timestamp };
    }),
  );
}

/** Heptabase 白板轻量元素 CRUD（纯文本标注 / 彩色便签 / 嵌套视图传送门）。 */
export function addBoardTextNode(
  db: CrystalDb,
  viewId: string,
  input: Omit<BoardTextNode, 'id'>,
): { db: CrystalDb; node: BoardTextNode | null } {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'board') return { db, node: null };
  const node: BoardTextNode = {
    id: `btn_${newId('vi').slice(3)}`,
    kind: input.kind,
    text: input.text.slice(0, 2000),
    posX: Math.max(0, Math.round(Number.isFinite(input.posX) ? input.posX : 40)),
    posY: Math.max(0, Math.round(Number.isFinite(input.posY) ? input.posY : 40)),
    ...(input.width ? { width: Math.round(clamp(input.width, 100, 800)) } : {}),
    ...(input.height ? { height: Math.round(clamp(input.height, 40, 800)) } : {}),
    ...(input.color && SECTION_COLORS.includes(input.color) ? { color: input.color } : {}),
    ...(input.kind === 'portal' && input.targetViewId ? { targetViewId: input.targetViewId } : {}),
    ...(input.fontSize ? { fontSize: input.fontSize } : {}),
  };
  const nextDb = updateViewConfig(db, viewId, (config) => ({
    ...config,
    boardTextNodes: [...(config.boardTextNodes ?? []), node],
  }));
  return { db: nextDb, node };
}

export function updateBoardTextNode(
  db: CrystalDb,
  viewId: string,
  nodeId: string,
  patch: Partial<Omit<BoardTextNode, 'id' | 'kind'>>,
): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const list = config.boardTextNodes ?? [];
    const idx = list.findIndex((n) => n.id === nodeId);
    if (idx < 0) return null;
    const cur = list[idx];
    const next: BoardTextNode = {
      ...cur,
      ...(patch.text !== undefined ? { text: patch.text.slice(0, 2000) } : {}),
      ...(patch.posX !== undefined && Number.isFinite(patch.posX) ? { posX: Math.max(0, Math.round(patch.posX)) } : {}),
      ...(patch.posY !== undefined && Number.isFinite(patch.posY) ? { posY: Math.max(0, Math.round(patch.posY)) } : {}),
      ...(patch.width !== undefined && Number.isFinite(patch.width) ? { width: Math.round(clamp(patch.width, 100, 800)) } : {}),
      ...(patch.height !== undefined && Number.isFinite(patch.height) ? { height: Math.round(clamp(patch.height, 40, 800)) } : {}),
      ...(patch.color && SECTION_COLORS.includes(patch.color) ? { color: patch.color } : {}),
      ...(patch.fontSize ? { fontSize: patch.fontSize } : {}),
    };
    const copy = [...list];
    copy[idx] = next;
    return { ...config, boardTextNodes: copy };
  });
}

export function removeBoardTextNode(db: CrystalDb, viewId: string, nodeId: string): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    const list = config.boardTextNodes ?? [];
    const kept = list.filter((n) => n.id !== nodeId);
    if (kept.length === list.length) return null;
    const next: ViewConfig = { ...config };
    if (kept.length > 0) next.boardTextNodes = kept;
    else delete next.boardTextNodes;
    return next;
  });
}
