import {
  BOARD_EDGE_ARROWS,
  BOARD_EDGE_STYLES,
  DEFAULT_KANBAN_COLUMNS,
  DEFAULT_SECTION_COLOR,
  KANBAN_TODO_KIND,
  MINDMAP_CARD_SCALE_MAX,
  MINDMAP_CARD_SCALE_MIN,
  NODE_COLORS,
  NODE_FONT_SIZES,
  NODE_MARKERS,
  NODE_SHAPES,
  SECTION_COLORS,
  SECTION_MAX_DEPTH,
  isTodoColumn,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  viewColumns,
  type BoardEdge,
  type CrystalDb,
  type KanbanColumnMeta,
  type Library,
  type ViewCardItem,
  type ViewConfig,
  type ViewEdge,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type ViewType,
  type WorkspaceView,
} from '../types';
import {
  isValidOrder,
  orderBetween,
  orderSequence,
  sortByOrder,
} from '../order';
import {
  newId,
} from '../../lib/id';
import {
  DEFAULT_SECTION_TITLE,
  VIEWPORT_MAX_ZOOM,
  VIEWPORT_MIN_ZOOM,
  clamp,
  clampPosition,
  clampSectionHeight,
  clampSectionWidth,
  isBoardAnchor,
  isFiniteNonNegative,
  newEdgeId,
  normalizeEdgeLabel,
  now,
} from './helpers';
import { autoBoardPosition } from './views';

/**
 * 视图项宽松收敛（供 migrate / 载入兜底复用）。
 *
 * 目标：**尽量保留可用数据**，把结构修到合法，而不是整条丢弃：
 * - 丢弃不存在视图 / 不存在卡片 / itemKind 与 viewType 不匹配 / id 重复的项；
 * - 同视图内 `(viewId, cardId)` 去重（保留先出现的一条）；
 * - 分数索引非法或兄弟组内撞键 → 重排成合法递增序列；
 * - 导图：恰好 1 个根（没有就补一个标题=主库名的根；多了就把多余根挂到第一个根下）、
 *   父子指向修复（悬空 / 成环 → 挂到根）、卡片 parentItemId 必填；
 * - 白板：保留并修复 section 项（标题 / 坐标 / 尺寸 / 色板 / parentItemId 恒空），
 *   卡片 parentItemId 悬空或指到非 Section 项 → 置空；卡片坐标修成非负有限数（缺省网格摆放）；
 *   连线（config.edges）过滤成同视图卡片、去重、补 id、清掉非法锚点、关系词 trim + 截断；
 * - 看板：列定义（config.columns）修复为非空不重复（缺省默认三列）、columnKey 不命中 → 第一列；
 * - 视口（config.viewport）必须是有限数且 zoom 收敛；非白板清 edges、非看板清 columns；
 * - 旧字段 `view.edges` / `view.columns` 收进 config 后从视图记录里移除。
 *
 * 返回新 db；没有任何改动时原样返回入参（引用相等）。
 */
export function normalizeViewItems(db: CrystalDb): CrystalDb {
  const timestamp = now();
  const viewById = new Map(db.views.map((view) => [view.id, view]));
  const cardIds = new Set(db.cards.map((card) => card.id));
  let changed = false;

  // --- 1. 基础过滤：视图存在 / 类型匹配 / 卡片存在 / id 唯一 ---
  const seenIds = new Set<string>();
  const seenCardPairs = new Set<string>();
  const kept: ViewItem[] = [];
  for (const item of db.viewItems) {
    if (seenIds.has(item.id)) {
      changed = true;
      continue;
    }
    seenIds.add(item.id);
    const view = viewById.get(item.viewId);
    if (!view) {
      changed = true;
      continue;
    }
    if (isViewNodeItem(item)) {
      if (view.viewType !== 'mindmap') {
        changed = true;
        continue;
      }
      kept.push(item);
      continue;
    }
    if (isViewSectionItem(item)) {
      // v5：Section 只属于白板，别的视图里的 section 当坏数据丢弃
      if (view.viewType !== 'board') {
        changed = true;
        continue;
      }
      kept.push(item);
      continue;
    }
    if (!cardIds.has(item.cardId)) {
      changed = true;
      continue;
    }
    const pair = `${item.viewId}::${item.cardId}`;
    if (seenCardPairs.has(pair)) {
      changed = true;
      continue;
    }
    seenCardPairs.add(pair);
    kept.push(item);
  }

  // --- 2. 逐视图修复 ---
  const nextViews: WorkspaceView[] = [];
  const nextItems: ViewItem[] = [];
  for (const view of db.views) {
    const items = kept.filter((item) => item.viewId === view.id);

    if (view.viewType === 'mindmap') {
      const { items: fixed, viewChanged } = normalizeMindmap(view, items, db.libraries, timestamp);
      if (viewChanged) changed = true;
      const configResult = normalizeViewConfig(view, 'mindmap', new Set(), timestamp);
      if (configResult.changed) changed = true;
      nextViews.push(configResult.view);
      nextItems.push(...fixed);
      continue;
    }

    if (view.viewType === 'board') {
      // 1) Section 先修，卡片再按修好的 section id 校层级
      const sectionsResult = normalizeBoardSections(items.filter(isViewSectionItem));
      if (sectionsResult.changed) changed = true;
      const sectionIds = new Set(sectionsResult.sections.map((section) => section.id));

      // 2) 分数索引：白板/看板不要求"兄弟组"，但整视图唯一才能稳定排序
      const resequenced = resequence(items.filter(isViewCardItem));
      if (resequenced.changed) changed = true;
      const placed: ViewCardItem[] = resequenced.items.map((item, index) => {
        let next = item;
        if (!(isFiniteNonNegative(item.posX) && isFiniteNonNegative(item.posY))) {
          const auto = autoBoardPosition(resequenced.items.slice(0, index));
          changed = true;
          next = {
            ...next,
            posX: isFiniteNonNegative(item.posX) ? item.posX : auto.posX,
            posY: isFiniteNonNegative(item.posY) ? item.posY : auto.posY,
          };
        }
        // v5：卡片 parentItemId 必须命中同视图 Section；悬空 / 指到卡片 → 置空（自由卡片）
        if (next.parentItemId && !sectionIds.has(next.parentItemId)) {
          changed = true;
          next = { ...next, parentItemId: null };
        }
        return next;
      });

      // 3) 视图配置：edges 过滤成同视图卡片 + 去重；viewport 收敛
      const cardItemIds = new Set(placed.map((item) => item.id));
      const configResult = normalizeViewConfig(view, 'board', cardItemIds, timestamp);
      if (configResult.changed) changed = true;

      nextViews.push(configResult.view);
      nextItems.push(...sectionsResult.sections, ...placed);
      continue;
    }

    if (view.viewType === 'pdf') {
      const resequenced = resequence(items.filter(isViewCardItem));
      if (resequenced.changed) changed = true;
      const configResult = normalizeViewConfig(view, 'pdf', new Set(), timestamp);
      if (configResult.changed) changed = true;
      const maxPage = configResult.view.config?.pdf?.pageCount ?? 1;
      const fixedItems: ViewCardItem[] = resequenced.items.map((item) => {
        let next = item;
        if (next.page !== undefined) {
          const clampedPage = Number.isFinite(next.page)
            ? Math.min(maxPage, Math.max(1, Math.floor(next.page)))
            : 1;
          if (clampedPage !== next.page) {
            changed = true;
            next = { ...next, page: clampedPage };
          }
        }
        if (next.parentItemId !== undefined || next.columnKey !== undefined || next.doneAt !== undefined) {
          changed = true;
          const {
            parentItemId: _droppedParent,
            columnKey: _droppedColumn,
            doneAt: _droppedDone,
            ...rest
          } = next;
          next = rest;
        }
        return next;
      });
      nextViews.push(configResult.view);
      nextItems.push(...fixedItems);
      continue;
    }

    // kanban
    const resequenced = resequence(items.filter(isViewCardItem));
    if (resequenced.changed) changed = true;
    const configResult = normalizeViewConfig(view, 'kanban', new Set(), timestamp);
    if (configResult.changed) changed = true;
    const columns = viewColumns(configResult.view);
    const fixedItems: ViewCardItem[] = resequenced.items.map((item) => {
      const columnKey =
        item.columnKey && columns.includes(item.columnKey) ? item.columnKey : columns[0];
      let next = item;
      if (columnKey !== item.columnKey) {
        changed = true;
        next = { ...next, columnKey };
      }
      // v3.2：doneAt 只在待办列里合法且必须为正有限数；非待办列 / 非法时间戳一律清掉
      if (
        next.doneAt !== undefined &&
        (!isTodoColumn(configResult.view, columnKey) || !Number.isFinite(next.doneAt) || next.doneAt <= 0)
      ) {
        changed = true;
        const { doneAt: _droppedDone, ...rest } = next;
        next = rest;
      }
      return next;
    });
    nextViews.push(configResult.view);
    nextItems.push(...fixedItems);
  }

  if (!changed) return db;
  return { ...db, views: nextViews, viewItems: nextItems };
}

/** 白板 Section 修复：标题非空、坐标 clamp、尺寸收敛、色板命中、合法嵌套层级、排序键去重。 */
function normalizeBoardSections(sections: readonly ViewSectionItem[]): {
  sections: ViewSectionItem[];
  changed: boolean;
} {
  let changed = false;
  const sectionById = new Map(sections.map((section) => [section.id, section]));
  const fixed = sections.map((section) => {
    let next = section;
    const title = typeof section.title === 'string' ? section.title.trim() : '';
    if (!title) {
      next = { ...next, title: DEFAULT_SECTION_TITLE };
      changed = true;
    } else if (title !== section.title) {
      next = { ...next, title };
      changed = true;
    }
    const posX = clampPosition(section.posX, 24);
    const posY = clampPosition(section.posY, 24);
    if (posX !== section.posX || posY !== section.posY) {
      next = { ...next, posX, posY };
      changed = true;
    }
    if (section.width !== undefined) {
      const width = clampSectionWidth(section.width);
      if (width === undefined) {
        const { width: _droppedWidth, ...rest } = next;
        next = rest;
        changed = true;
      } else if (width !== section.width) {
        next = { ...next, width };
        changed = true;
      }
    }
    if (section.height !== undefined) {
      const height = clampSectionHeight(section.height);
      if (height === undefined) {
        const { height: _droppedHeight, ...rest } = next;
        next = rest;
        changed = true;
      } else if (height !== section.height) {
        next = { ...next, height };
        changed = true;
      }
    }
    if (section.color !== undefined && !SECTION_COLORS.includes(section.color)) {
      next = { ...next, color: DEFAULT_SECTION_COLOR };
      changed = true;
    }
    if (section.parentItemId) {
      let valid = section.parentItemId !== section.id && sectionById.has(section.parentItemId);
      if (valid) {
        const visited = new Set<string>([section.id]);
        let cursor: string | null | undefined = section.parentItemId;
        let depth = 1;
        while (cursor) {
          if (visited.has(cursor)) {
            valid = false;
            break;
          }
          visited.add(cursor);
          depth += 1;
          if (depth > SECTION_MAX_DEPTH) {
            valid = false;
            break;
          }
          cursor = sectionById.get(cursor)?.parentItemId;
        }
      }
      if (!valid) {
        const { parentItemId: _droppedParent, ...rest } = next;
        next = rest;
        changed = true;
      }
    }
    return next;
  });
  const resequenced = resequence(fixed);
  if (resequenced.changed) changed = true;
  return { sections: resequenced.items, changed };
}

/** 白板连线修复：端点必须命中同视图卡片、无自环、无重复无序对、id 唯一、锚点 / 关系词合法。 */
function normalizeBoardEdges(
  rawEdges: readonly BoardEdge[],
  cardItemIds: ReadonlySet<string>,
): { edges: BoardEdge[]; changed: boolean } {
  const edges: BoardEdge[] = [];
  const seenPairs = new Set<string>();
  const seenIds = new Set<string>();
  let changed = false;
  for (const raw of rawEdges) {
    if (!raw || typeof raw !== 'object') {
      changed = true;
      continue;
    }
    const fromItemId = raw.fromItemId;
    const toItemId = raw.toItemId;
    if (
      typeof fromItemId !== 'string' ||
      typeof toItemId !== 'string' ||
      !cardItemIds.has(fromItemId) ||
      !cardItemIds.has(toItemId) ||
      fromItemId === toItemId
    ) {
      changed = true;
      continue;
    }
    const pair = [fromItemId, toItemId].sort().join('::');
    if (seenPairs.has(pair)) {
      changed = true;
      continue;
    }
    seenPairs.add(pair);
    let id = typeof raw.id === 'string' && raw.id ? raw.id : '';
    if (!id || seenIds.has(id)) {
      id = newEdgeId();
      changed = true;
    }
    seenIds.add(id);
    const fromAnchor = isBoardAnchor(raw.fromAnchor) ? raw.fromAnchor : undefined;
    const toAnchor = isBoardAnchor(raw.toAnchor) ? raw.toAnchor : undefined;
    const label = normalizeEdgeLabel(raw.label);
    const style =
      raw.style && (BOARD_EDGE_STYLES as readonly string[]).includes(raw.style) && raw.style !== 'curve'
        ? raw.style
        : undefined;
    const dashed = raw.dashed === true ? true : undefined;
    const arrow =
      raw.arrow && (BOARD_EDGE_ARROWS as readonly string[]).includes(raw.arrow) && raw.arrow !== 'end'
        ? raw.arrow
        : undefined;
    const color = raw.color && SECTION_COLORS.includes(raw.color) ? raw.color : undefined;
    if (
      fromAnchor !== raw.fromAnchor ||
      toAnchor !== raw.toAnchor ||
      label !== raw.label ||
      style !== raw.style ||
      dashed !== raw.dashed ||
      arrow !== raw.arrow ||
      color !== raw.color
    ) {
      changed = true;
    }
    const edge: BoardEdge = { id, fromItemId, toItemId };
    if (fromAnchor) edge.fromAnchor = fromAnchor;
    if (toAnchor) edge.toAnchor = toAnchor;
    if (label) edge.label = label;
    if (style) edge.style = style;
    if (dashed) edge.dashed = true;
    if (arrow) edge.arrow = arrow;
    if (color) edge.color = color;
    edges.push(edge);
  }
  if (edges.length !== rawEdges.length) changed = true;
  return { edges, changed };
}

/** 看板列修复：非空、trim、去重；全坏则回落默认三列。 */
function normalizeKanbanColumns(rawColumns: readonly unknown[]): { columns: string[]; changed: boolean } {
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
    return { columns: [...DEFAULT_KANBAN_COLUMNS], changed: true };
  }
  const columns: string[] = [];
  const seen = new Set<string>();
  let changed = false;
  for (const value of rawColumns) {
    const column = typeof value === 'string' ? value.trim() : '';
    if (!column || seen.has(column)) {
      changed = true;
      continue;
    }
    seen.add(column);
    columns.push(column);
  }
  if (columns.length === 0) return { columns: [...DEFAULT_KANBAN_COLUMNS], changed: true };
  if (columns.length !== rawColumns.length) changed = true;
  return { columns, changed };
}

/**
 * v5 视图配置修复：
 * - board：config.edges = 合法连线数组（旧 `view.edges` 先兼容收编）；清掉 columns；
 * - kanban：config.columns = 合法列定义（旧 `view.columns` 先兼容收编）；清掉 edges；
 * - mindmap：edges / columns 都清掉；
 * - viewport：只允许白板 / 导图，坐标有限、zoom 收敛；
 * - 旧字段 `view.edges` / `view.columns` 从视图记录里移除（新代码只读 config）。
 */
function normalizeViewConfig(
  view: WorkspaceView,
  viewType: ViewType,
  cardItemIds: ReadonlySet<string>,
  timestamp: number,
): { view: WorkspaceView; changed: boolean } {
  let changed = view.edges !== undefined || view.columns !== undefined;
  const config: ViewConfig = { ...(view.config ?? {}) };
  const legacyEdges: ViewEdge[] = Array.isArray(view.edges) ? view.edges : [];
  const legacyColumns: unknown[] = Array.isArray(view.columns) ? view.columns : [];

  if (viewType === 'board') {
    const sourceEdges: BoardEdge[] = Array.isArray(config.edges)
      ? config.edges
      : legacyEdges.map((edge) => ({ id: '', fromItemId: edge.from, toItemId: edge.to }));
    if (!Array.isArray(config.edges)) changed = true; // 补齐 edges 数组
    const edgesResult = normalizeBoardEdges(sourceEdges, cardItemIds);
    if (edgesResult.changed) changed = true;
    config.edges = edgesResult.edges;
    if (config.boardLocked !== undefined && config.boardLocked !== true) {
      delete config.boardLocked;
      changed = true;
    }
  } else {
    if (config.edges !== undefined) {
      delete config.edges;
      changed = true;
    }
    if (config.boardLocked !== undefined) {
      delete config.boardLocked;
      changed = true;
    }
  }

  if (viewType === 'kanban') {
    if (!Array.isArray(config.columns)) changed = true;
    const columnsResult = normalizeKanbanColumns(
      Array.isArray(config.columns) ? config.columns : legacyColumns,
    );
    if (columnsResult.changed) changed = true;
    config.columns = columnsResult.columns;

    // v3.2+ 看板列元信息：保留命中列的 kind / color / wipLimit / collapsed
    if (config.columnMeta !== undefined) {
      const source = config.columnMeta;
      if (typeof source !== 'object' || source === null || Array.isArray(source)) {
        delete config.columnMeta;
        changed = true;
      } else {
        const nextMeta: Record<string, KanbanColumnMeta> = {};
        for (const column of config.columns) {
          const meta = (source as Record<string, KanbanColumnMeta | undefined>)[column];
          if (!meta || typeof meta !== 'object') continue;
          const clean: KanbanColumnMeta = {};
          if (meta.kind === KANBAN_TODO_KIND) clean.kind = KANBAN_TODO_KIND;
          if (meta.color && SECTION_COLORS.includes(meta.color)) clean.color = meta.color;
          if (typeof meta.wipLimit === 'number' && Number.isInteger(meta.wipLimit) && meta.wipLimit >= 1 && meta.wipLimit <= 99) {
            clean.wipLimit = meta.wipLimit;
          }
          if (meta.collapsed === true) clean.collapsed = true;
          if (Object.keys(clean).length > 0) nextMeta[column] = clean;
        }
        if (Object.keys(nextMeta).length === 0) {
          delete config.columnMeta;
          changed = true;
        } else if (JSON.stringify(nextMeta) !== JSON.stringify(source)) {
          config.columnMeta = nextMeta;
          changed = true;
        }
      }
    }
  } else {
    if (config.columns !== undefined) {
      delete config.columns;
      changed = true;
    }
    if (config.columnMeta !== undefined) {
      delete config.columnMeta;
      changed = true;
    }
  }

  // v3.2 导图叶片比例：只在导图上保留，越界收敛到 0.7–1.4。
  if (viewType === 'mindmap') {
    if (config.mindmapCardScale !== undefined) {
      const raw = config.mindmapCardScale;
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        delete config.mindmapCardScale;
        changed = true;
      } else {
        const clamped = Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, raw));
        const rounded = Math.round(clamped * 100) / 100;
        if (rounded !== raw) {
          config.mindmapCardScale = rounded;
          changed = true;
        }
      }
    }
  } else if (config.mindmapCardScale !== undefined) {
    delete config.mindmapCardScale;
    changed = true;
  }

  // v3.3 PDF 视图配置：只属于 pdf 视图
  if (viewType === 'pdf') {
    if (config.pdf) {
      const pageCount = Math.max(1, Math.floor(Number.isFinite(config.pdf.pageCount) ? config.pdf.pageCount : 1));
      const currentPage =
        config.pdf.currentPage !== undefined && Number.isFinite(config.pdf.currentPage)
          ? Math.min(pageCount, Math.max(1, Math.floor(config.pdf.currentPage)))
          : 1;
      if (pageCount !== config.pdf.pageCount || currentPage !== config.pdf.currentPage) {
        config.pdf = { ...config.pdf, pageCount, currentPage };
        changed = true;
      }
    }
  } else if (config.pdf !== undefined) {
    delete config.pdf;
    changed = true;
  }

  if (config.viewport !== undefined) {
    if (viewType === 'kanban' || typeof config.viewport !== 'object' || config.viewport === null) {
      delete config.viewport;
      changed = true;
    } else {
      const { x, y, zoom } = config.viewport;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom)) {
        delete config.viewport;
        changed = true;
      } else {
        const clampedZoom = clamp(zoom, VIEWPORT_MIN_ZOOM, VIEWPORT_MAX_ZOOM);
        if (clampedZoom !== zoom) {
          config.viewport = { x, y, zoom: clampedZoom };
          changed = true;
        }
      }
    }
  }

  if (!changed) return { view, changed: false };
  const { edges: _legacyEdges, columns: _legacyColumns, ...baseView } = view;
  const hasConfig = Object.keys(config).length > 0;
  return {
    view: { ...baseView, ...(hasConfig ? { config } : {}), updatedAt: timestamp },
    changed: true,
  };
}

/** 整组重排分数索引：只要有一项非法 / 撞键就整套换成递增序列。 */
function resequence<T extends ViewItem>(items: readonly T[]): { items: T[]; changed: boolean } {
  const sorted = sortByOrder(items);
  const keys = sorted.map((item) => item.sortOrder);
  const needFix =
    new Set(keys).size !== keys.length || sorted.some((item) => !isValidOrder(item.sortOrder));
  if (!needFix) return { items: [...items], changed: false };
  const sequences = orderSequence(sorted.length);
  const keyed = new Map(sorted.map((item, index) => [item.id, sequences[index]]));
  const next = items.map((item) => ({ ...item, sortOrder: keyed.get(item.id) ?? item.sortOrder }));
  return { items: next, changed: true };
}

/** 导图专项修复：恰好 1 根、父子合法、成环兜底、卡片挂到有效分支、兄弟键唯一。 */
function normalizeMindmap(
  view: WorkspaceView,
  items: readonly ViewItem[],
  libraries: readonly Library[],
  timestamp: number,
): { items: ViewItem[]; viewChanged: boolean } {
  let changed = false;
  const nodes = items.filter(isViewNodeItem);
  const cardItems = items.filter(isViewCardItem);

  // 1) 找中心根（排除 isFloating 自由主题）；没有中心根就补一个，有多个就把多余非自由根挂到第一个中心根下
  const roots = sortByOrder(nodes.filter((node) => node.parentItemId === null && !node.isFloating));
  let root = roots[0];
  if (!root) {
    if (nodes.length > 0) {
      const candidate = sortByOrder(nodes)[0];
      const { freeOffset: _droppedOffset, freeSide: _droppedSide, isFloating: _droppedFloat, floatingPos: _droppedPos, ...restRoot } = candidate;
      void _droppedOffset;
      void _droppedSide;
      void _droppedFloat;
      void _droppedPos;
      root = { ...restRoot, parentItemId: null };
      changed = true;
    } else {
      const library = libraries.find((item) => item.id === view.libraryId);
      root = {
        id: newId('vi'),
        viewId: view.id,
        itemKind: 'node',
        parentItemId: null,
        title: library?.title ?? view.title,
        isCollapsed: false,
        sortOrder: orderBetween(null, null),
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      changed = true;
    }
  } else if (roots.length > 1) {
    changed = true;
  }

  const nodeById = new Map<string, ViewNodeItem>();
  for (const node of nodes) nodeById.set(node.id, node);
  nodeById.set(root.id, root);

  // 2) 父子修复：悬空 / 指向卡片 / 成环 → 挂到根（根自身保持 null）
  /** 沿父链向上走，判断 candidateId 是否落在 node 的祖先链上（成环检测）。 */
  const isAncestorOrSelf = (candidateId: string, nodeId: string): boolean => {
    const visited = new Set<string>();
    let cursor: ViewNodeItem | undefined = nodeById.get(candidateId);
    while (cursor) {
      if (cursor.id === nodeId) return true;
      if (visited.has(cursor.id)) return false; // 上游另有环：不是本节点的环，交给上游自己修
      visited.add(cursor.id);
      cursor = cursor.parentItemId ? nodeById.get(cursor.parentItemId) : undefined;
    }
    return false;
  };

  const resolved = new Map<string, ViewNodeItem>();
  for (const node of nodeById.values()) {
    const sanitizeNodeFields = (base: ViewNodeItem): ViewNodeItem => {
      let next = base;
      const trimmedTitle = typeof next.title === 'string' ? next.title.trim() : '';
      if (!trimmedTitle) {
        next = { ...next, title: '未命名分支' };
        changed = true;
      }
      if (next.color !== undefined && !NODE_COLORS.includes(next.color)) {
        const { color: _c, ...rest } = next;
        void _c;
        next = rest;
        changed = true;
      }
      if (next.shape !== undefined && !NODE_SHAPES.includes(next.shape)) {
        const { shape: _s, ...rest } = next;
        void _s;
        next = rest;
        changed = true;
      }
      if (next.fontSize !== undefined && !NODE_FONT_SIZES.includes(next.fontSize)) {
        const { fontSize: _f, ...rest } = next;
        void _f;
        next = rest;
        changed = true;
      }
      if (next.marker !== undefined && !NODE_MARKERS.includes(next.marker)) {
        const { marker: _m, ...rest } = next;
        void _m;
        next = rest;
        changed = true;
      }
      if (
        next.freeOffset !== undefined &&
        (next.parentItemId === null ||
          !next.freeOffset ||
          typeof next.freeOffset !== 'object' ||
          !Number.isFinite(next.freeOffset.x) ||
          !Number.isFinite(next.freeOffset.y))
      ) {
        const { freeOffset: _o, ...rest } = next;
        void _o;
        next = rest;
        changed = true;
      }
      if (
        next.freeSide !== undefined &&
        (next.parentItemId === null || (next.freeSide !== 'left' && next.freeSide !== 'right'))
      ) {
        const { freeSide: _fs, ...rest } = next;
        void _fs;
        next = rest;
        changed = true;
      }
      return next;
    };
    if (node.id === root.id) {
      if (node.parentItemId !== null) changed = true;
      resolved.set(node.id, sanitizeNodeFields({ ...node, parentItemId: null }));
      continue;
    }
    const parentId = node.parentItemId;
    const fixedParentId =
      parentId && nodeById.has(parentId) && !isAncestorOrSelf(parentId, node.id)
        ? parentId
        : root.id;
    if (fixedParentId !== node.parentItemId) changed = true;
    resolved.set(node.id, sanitizeNodeFields({ ...node, parentItemId: fixedParentId }));
  }

  // 3) 兄弟组排序键：非法 / 撞键整组重排
  const nodeGroups = new Map<string | null, ViewNodeItem[]>();
  for (const node of resolved.values()) {
    const key = node.parentItemId;
    const bucket = nodeGroups.get(key);
    if (bucket) bucket.push(node);
    else nodeGroups.set(key, [node]);
  }
  const finalNodes: ViewNodeItem[] = [];
  for (const bucket of nodeGroups.values()) {
    const sorted = sortByOrder(bucket);
    const keys = sorted.map((node) => node.sortOrder);
    if (new Set(keys).size === keys.length && keys.every((key) => isValidOrder(key))) {
      finalNodes.push(...sorted);
      continue;
    }
    changed = true;
    const sequences = orderSequence(sorted.length);
    sorted.forEach((node, index) => finalNodes.push({ ...node, sortOrder: sequences[index] }));
  }

  // 4) 卡片：parentItemId 必须命中同视图节点；排序键非法重排
  const nodeKeys = new Set(finalNodes.map((node) => node.id));
  const cardGroups = new Map<string, ViewCardItem[]>();
  const fixedCards: ViewCardItem[] = cardItems.map((item) => {
    const parentItemId =
      item.parentItemId && nodeKeys.has(item.parentItemId) ? item.parentItemId : root.id;
    if (parentItemId !== item.parentItemId) changed = true;
    const card = { ...item, parentItemId };
    const bucket = cardGroups.get(parentItemId);
    if (bucket) bucket.push(card);
    else cardGroups.set(parentItemId, [card]);
    return card;
  });
  for (const bucket of cardGroups.values()) {
    const keys = bucket.map((item) => item.sortOrder);
    if (new Set(keys).size === keys.length && keys.every((key) => isValidOrder(key))) continue;
    changed = true;
    const sequences = orderSequence(bucket.length);
    bucket.forEach((item, index) => {
      item.sortOrder = sequences[index];
    });
  }

  return { items: [...finalNodes, ...fixedCards], viewChanged: changed };
}
