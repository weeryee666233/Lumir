import {
  DEFAULT_KANBAN_COLUMNS,
  isViewCardItem,
  sectionRect,
  viewColumns,
  viewEdges,
  type CrystalDb,
  type NoteCard,
  type PdfAnchorRect,
  type PdfViewConfig,
  type Prefs,
  type RichDoc,
  type ViewCardItem,
  type ViewConfig,
  type ViewNodeItem,
  type ViewType,
  type WorkspaceView,
} from '../types';
import {
  newId,
} from '../../lib/id';
import {
  orderBetween,
  sortByOrder,
} from '../order';
import {
  docHasContent,
  normalizeRichDoc,
} from '../richdoc';
import {
  DEFAULT_VIEW_TITLES,
  SECTION_CARD_INSET_X,
  SECTION_CARD_INSET_Y,
  SECTION_CARD_STEP_Y,
  VIEWPORT_MAX_ZOOM,
  VIEWPORT_MIN_ZOOM,
  appendSiblingOrder,
  clamp,
  isFiniteNonNegative,
  now,
  sectionCardItems,
  updateViewConfig,
  viewCardItems,
  viewNodes,
  viewSectionItems,
  withViewItems,
  withViews,
} from './helpers';
import { insertCard, makeNoteCard } from './cards';

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

/**
 * 造一条视图记录（v5）：白板 `config.edges = []`、看板 `config.columns = 默认三列`，
 * 导图不带额外字段。旧字段 `edges` / `columns` 不再写入——统一走 `config`。
 */
function buildViewRecord(input: {
  libraryId: string;
  folderId?: string | null;
  title: string;
  viewType: ViewType;
  sortOrder: string;
  timestamp: number;
  id?: string;
  pdf?: PdfViewConfig;
}): WorkspaceView {
  const base: WorkspaceView = {
    id: input.id ?? newId('view'),
    libraryId: input.libraryId,
    ...(input.folderId ? { folderId: input.folderId } : {}),
    title: input.title,
    viewType: input.viewType,
    sortOrder: input.sortOrder,
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
  };
  if (input.viewType === 'board') return { ...base, config: { edges: [] } };
  if (input.viewType === 'kanban') return { ...base, config: { columns: [...DEFAULT_KANBAN_COLUMNS] } };
  if (input.viewType === 'pdf' && input.pdf) {
    const rawCount =
      typeof input.pdf.pageCount === 'number' && Number.isFinite(input.pdf.pageCount)
        ? Math.floor(input.pdf.pageCount)
        : 1;
    const pageCount = Math.max(1, rawCount);
    const rawCurrent =
      typeof input.pdf.currentPage === 'number' && Number.isFinite(input.pdf.currentPage)
        ? Math.floor(input.pdf.currentPage)
        : 1;
    const currentPage = Math.min(pageCount, Math.max(1, rawCurrent));
    const fileName =
      typeof input.pdf.fileName === 'string' && input.pdf.fileName.trim()
        ? input.pdf.fileName.trim()
        : '文档.pdf';
    return {
      ...base,
      config: {
        pdf: {
          ...input.pdf,
          assetId: input.pdf.assetId.trim(),
          fileName,
          pageCount,
          currentPage,
        },
      },
    };
  }
  return base;
}

/**
 * 在主库里新建一个视图。
 * - 导图：自动建根节点（标题 = 主库标题），保证「每张导图恰好 1 个根」；
 * - 看板：默认三列（待梳理 / 推进中 / 已沉淀）；
 * - 白板：edges 初始为空数组，UI 不必处理 undefined。
 *
 * libraryId 必须存在（store 只会在当前主库下调用）；传错是编程错误，直接抛，
 * 避免造出一个"库不存在"的非法视图让不变量在下次落盘时炸出来。
 */
export function createView(
  db: CrystalDb,
  input: {
    libraryId: string;
    folderId?: string | null;
    title: string;
    viewType: ViewType;
    id?: string;
    pdf?: PdfViewConfig;
  },
): { db: CrystalDb; view: WorkspaceView } {
  const library = db.libraries.find((item) => item.id === input.libraryId);
  if (!library) throw new Error(`createView：主库不存在 ${input.libraryId}`);
  if (input.viewType === 'pdf' && (!input.pdf || !input.pdf.assetId.trim())) {
    throw new Error('createView：PDF 视图必须传入合法的 config.pdf');
  }
  const timestamp = now();
  const title = input.title.trim() || DEFAULT_VIEW_TITLES[input.viewType];
  const id = input.id && !db.views.some((view) => view.id === input.id) ? input.id : undefined;
  const resolvedFolderId =
    input.folderId && library.folders?.some((folder) => folder.id === input.folderId)
      ? input.folderId
      : null;

  const view = buildViewRecord({
    libraryId: library.id,
    folderId: resolvedFolderId,
    title,
    viewType: input.viewType,
    sortOrder: appendSiblingOrder(db.views.filter((item) => item.libraryId === library.id)),
    timestamp,
    id,
    pdf: input.pdf,
  });

  const root: ViewNodeItem | null =
    input.viewType === 'mindmap'
      ? {
          id: newId('vi'),
          viewId: view.id,
          itemKind: 'node',
          parentItemId: null,
          title: library.title,
          isCollapsed: false,
          sortOrder: orderBetween(null, null),
          createdAt: timestamp,
          updatedAt: timestamp,
        }
      : null;

  return {
    db: {
      ...db,
      views: [...db.views, view],
      viewItems: root ? [...db.viewItems, root] : db.viewItems,
    },
    view,
  };
}

export function renameView(db: CrystalDb, viewId: string, title: string): CrystalDb {
  const trimmed = title.trim();
  if (!trimmed) return db;
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.title === trimmed) return db;
  return withViews(
    db,
    db.views.map((item) => (item.id === viewId ? { ...item, title: trimmed, updatedAt: now() } : item)),
  );
}

/** 把视图移进 / 移出文件夹（folderId = null 表示挂在主库根目录；支持同时跨主库移动）。 */
export function moveViewToFolder(
  db: CrystalDb,
  viewId: string,
  folderId: string | null,
  targetLibraryId?: string,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view) return db;
  const nextLibraryId = targetLibraryId ?? view.libraryId;
  const nextLibrary = db.libraries.find((item) => item.id === nextLibraryId);
  if (!nextLibrary || nextLibrary.isSystem) return db;
  const normalizedFolderId = folderId || null;
  if (normalizedFolderId && !nextLibrary.folders?.some((folder) => folder.id === normalizedFolderId)) {
    return db;
  }
  if (view.libraryId === nextLibraryId && (view.folderId ?? null) === normalizedFolderId) {
    return db;
  }
  const nextSortOrder =
    nextLibraryId === view.libraryId
      ? view.sortOrder
      : appendSiblingOrder(db.views.filter((item) => item.libraryId === nextLibraryId));
  const timestamp = now();
  return withViews(
    db,
    db.views.map((item) => {
      if (item.id !== viewId) return item;
      const { folderId: _old, ...rest } = item;
      void _old;
      return {
        ...rest,
        libraryId: nextLibraryId,
        ...(normalizedFolderId ? { folderId: normalizedFolderId } : {}),
        sortOrder: nextSortOrder,
        updatedAt: timestamp,
      };
    }),
  );
}

/**
 * 删除视图：只删 views + 该 viewId 的 viewItems。
 * 卡片仍在主库里；其他视图对同一张卡的挂载也不受影响（投影之间彼此独立）。
 */
export function deleteView(db: CrystalDb, viewId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view) return db;
  const removedItemIds = new Set(
    db.viewItems.filter((item) => item.viewId === viewId).map((item) => item.id),
  );
  const prefs: Prefs = { ...db.prefs };
  if (prefs.activeViewId === viewId) prefs.activeViewId = null;
  if (prefs.selectedNodeId && removedItemIds.has(prefs.selectedNodeId)) prefs.selectedNodeId = null;
  return {
    ...db,
    views: db.views.filter((item) => item.id !== viewId),
    viewItems: db.viewItems.filter((item) => item.viewId !== viewId),
    prefs,
  };
}

// ---------------------------------------------------------------------------
// 视图配置（v5：连线 / 看板列 / 视口统一收进 views.config）
// ---------------------------------------------------------------------------

/**
 * 局部更新视图配置（供 store 用）。
 * 只覆盖显式传入的键；`edges` / `columns` 做浅拷贝，避免调用方数组后续被改动。
 */
export function patchViewConfig(db: CrystalDb, viewId: string, patch: Partial<ViewConfig>): CrystalDb {
  return updateViewConfig(db, viewId, (config) => {
    let changed = false;
    if (patch.edges !== undefined) {
      config.edges = patch.edges.map((edge) => ({ ...edge }));
      changed = true;
    }
    if (patch.columns !== undefined) {
      config.columns = [...patch.columns];
      changed = true;
    }
    if (patch.viewport !== undefined) {
      config.viewport = { ...patch.viewport };
      changed = true;
    }
    if (patch.pdf !== undefined) {
      config.pdf = { ...patch.pdf };
      changed = true;
    }
    return changed ? config : null;
  });
}

/** v3.3：更新 PDF 视图的当前阅读页码（1-based，自动钳到 1–pageCount）。 */
export function setPdfViewPage(db: CrystalDb, viewId: string, page: number): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'pdf' || !view.config?.pdf) return db;
  if (!Number.isFinite(page)) return db;
  const clamped = Math.min(view.config.pdf.pageCount, Math.max(1, Math.floor(page)));
  if (view.config.pdf.currentPage === clamped) return db;
  return updateViewConfig(db, viewId, (config) => ({
    ...config,
    pdf: { ...view.config!.pdf!, currentPage: clamped },
  }));
}

/**
 * 记录画布视口（白板 / 导图共用）。
 * 三项都必须是有限数；zoom 收敛到 0.2–3，剩余字段（edges / columns）原样保留。
 */
export function setViewViewport(
  db: CrystalDb,
  viewId: string,
  viewport: { x: number; y: number; zoom: number },
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view) return db;
  if (view.viewType !== 'board' && view.viewType !== 'mindmap') return db;
  if (!Number.isFinite(viewport.x) || !Number.isFinite(viewport.y) || !Number.isFinite(viewport.zoom)) {
    return db;
  }
  const x = viewport.x;
  const y = viewport.y;
  const zoom = clamp(viewport.zoom, VIEWPORT_MIN_ZOOM, VIEWPORT_MAX_ZOOM);
  const current = view.config?.viewport;
  if (current && current.x === x && current.y === y && current.zoom === zoom) return db;
  return updateViewConfig(db, viewId, (config) => ({ ...config, viewport: { x, y, zoom } }));
}

// ---------------------------------------------------------------------------
// 视图项：卡片挂载 / 移出
// ---------------------------------------------------------------------------

/**
 * 白板自动错位摆放：3 列网格，从左上开始找空位。
 * 不用随机坐标（不可复现、可能叠在一起）；也不总是从 (24,24) 起步（新卡会盖住旧卡）。
 */
export function autoBoardPosition(items: readonly ViewCardItem[]): { posX: number; posY: number } {
  const taken = new Set(items.map((item) => `${item.posX ?? 24}:${item.posY ?? 24}`));
  let index = items.length;
  for (let guard = 0; guard < items.length + 64; guard += 1) {
    const posX = 24 + (index % 3) * 272;
    const posY = 24 + Math.floor(index / 3) * 196;
    if (!taken.has(`${posX}:${posY}`)) return { posX, posY };
    index += 1;
  }
  return { posX: 24, posY: 24 };
}

/**
 * 把卡片挂进视图（一次投影，不复制内容）。
 *
 * 三种视图的缺省参数：
 * - 导图：parentItemId 缺省 → 第一个非根分支（没有分支则根）；根都没有 = 数据异常 → missing；
 * - 白板：自动错位摆放；给了 `sectionId` 且命中同视图 Section 时直接落入分区，
 *   位置按 Section 内边距 + 子卡数步进错开（显式 x / y / posX / posY 优先）；
 * - 看板：columnKey 缺省 / 不命中 → columns[0]。
 *
 * reason：
 * - `ok` 挂载成功；
 * - `duplicate` 该卡已在同一视图里（`(viewId, cardId)` 唯一），返回已存在的 item；
 * - `missing` 卡片不存在 / 导图没有可挂的父分支；
 * - `invalid_view` 视图不存在。
 */
export function mountCardToView(
  db: CrystalDb,
  viewId: string,
  cardId: string,
  options: {
    parentItemId?: string | null;
    columnKey?: string;
    /** v4 兼容坐标名（等价于 v5 的 x / y） */
    posX?: number;
    posY?: number;
    /** v5：白板分区归属（null / 缺省 = 自由卡片） */
    sectionId?: string | null;
    /** v5：显式落点（优先于自动错位） */
    x?: number;
    y?: number;
    /** v3.3：PDF 视图页码（1-based） */
    page?: number;
    /** v3.3：PDF 视图页内归一化锚点区域（0–1） */
    anchorRect?: PdfAnchorRect;
  } = {},
): { db: CrystalDb; item: ViewCardItem | null; reason: 'ok' | 'duplicate' | 'missing' | 'invalid_view' } {
  const view = db.views.find((item) => item.id === viewId);
  if (!view) return { db, item: null, reason: 'invalid_view' };
  const card = db.cards.find((item) => item.id === cardId && item.triageStatus !== 'trashed');
  if (!card) return { db, item: null, reason: 'missing' };

  const existing = db.viewItems.find(
    (item): item is ViewCardItem => item.viewId === viewId && isViewCardItem(item) && item.cardId === cardId,
  );
  if (existing) return { db, item: existing, reason: 'duplicate' };

  const timestamp = now();
  let parentItemId: string | null = null;
  let patchedParent: ViewNodeItem | null = null;
  let posX: number | undefined;
  let posY: number | undefined;
  let columnKey: string | undefined;
  let page: number | undefined;
  let anchorRect: PdfAnchorRect | undefined;
  let sortOrder: string;
  let configPatch: ViewConfig | null = null;

  if (view.viewType === 'mindmap') {
    const nodes = sortByOrder(viewNodes(db, viewId));
    let parent: ViewNodeItem | undefined;
    if (options.parentItemId) {
      parent = nodes.find((node) => node.id === options.parentItemId);
      // 指定的父分支不存在 / 不是本视图节点 → 无法完成（不悄悄挂到别处）
      if (!parent) return { db, item: null, reason: 'missing' };
    } else {
      parent = nodes.find((node) => node.parentItemId !== null) ?? nodes.find((node) => node.parentItemId === null);
      if (!parent) return { db, item: null, reason: 'missing' };
    }
    parentItemId = parent.id;
    if (parent.isCollapsed) {
      patchedParent = { ...parent, isCollapsed: false, updatedAt: timestamp };
    }
    sortOrder = appendSiblingOrder(
      db.viewItems.filter((item) => item.viewId === viewId && item.parentItemId === parent!.id),
    );
  } else if (view.viewType === 'board') {
    const auto = autoBoardPosition(viewCardItems(db, viewId));
    // 显式坐标优先（v8 的 x/y 与 v4 的 posX/posY 都认，后者是旧调用方）
    const explicitX = isFiniteNonNegative(options.x)
      ? options.x
      : isFiniteNonNegative(options.posX)
        ? options.posX
        : undefined;
    const explicitY = isFiniteNonNegative(options.y)
      ? options.y
      : isFiniteNonNegative(options.posY)
        ? options.posY
        : undefined;
    // v5：落入分区框（sectionId 必须命中同一视图的 section，否则当自由卡片处理）
    const section = options.sectionId
      ? viewSectionItems(db, viewId).find((entry) => entry.id === options.sectionId)
      : undefined;
    if (section) {
      const rect = sectionRect(section);
      const childCount = sectionCardItems(db, viewId, section.id).length;
      parentItemId = section.id;
      posX = explicitX ?? Math.max(0, rect.x + SECTION_CARD_INSET_X);
      posY = explicitY ?? Math.max(0, rect.y + SECTION_CARD_INSET_Y + childCount * SECTION_CARD_STEP_Y);
    } else {
      posX = explicitX ?? auto.posX;
      posY = explicitY ?? auto.posY;
    }
    // v5：clusterTag 已被 Section 取代，新挂载不再写该旧字段；
    // 历史数据里的 clusterTag 由 migrate 聚成 Section（见 migrateClusterTagsToSections）。
    sortOrder = appendSiblingOrder(db.viewItems.filter((item) => item.viewId === viewId));
  } else if (view.viewType === 'pdf') {
    const maxPage = view.config?.pdf?.pageCount ?? 1;
    const rawPage = options.page ?? view.config?.pdf?.currentPage ?? 1;
    page = Number.isFinite(rawPage) ? Math.min(maxPage, Math.max(1, Math.floor(rawPage))) : 1;
    if (options.anchorRect) {
      const { x, y, width, height } = options.anchorRect;
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(width) &&
        Number.isFinite(height) &&
        width > 0 &&
        height > 0
      ) {
        anchorRect = {
          x: clamp(x, 0, 1),
          y: clamp(y, 0, 1),
          width: clamp(width, 0.005, 1),
          height: clamp(height, 0.005, 1),
        };
      }
    }
    sortOrder = appendSiblingOrder(db.viewItems.filter((item) => item.viewId === viewId));
  } else {
    const columns = viewColumns(view);
    if (!(view.config?.columns && view.config.columns.length > 0)) {
      configPatch = { ...(view.config ?? {}), columns };
    }
    columnKey =
      options.columnKey && columns.includes(options.columnKey) ? options.columnKey : columns[0];
    sortOrder = appendSiblingOrder(
      db.viewItems.filter((item) => item.viewId === viewId && isViewCardItem(item) && item.columnKey === columnKey),
    );
  }

  const item: ViewCardItem = {
    id: newId('vi'),
    viewId,
    itemKind: 'card',
    cardId,
    ...(parentItemId ? { parentItemId } : {}),
    ...(posX !== undefined ? { posX } : {}),
    ...(posY !== undefined ? { posY } : {}),
    ...(columnKey ? { columnKey } : {}),
    ...(page !== undefined ? { page } : {}),
    ...(anchorRect ? { anchorRect } : {}),
    sortOrder,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const viewItems = patchedParent
    ? db.viewItems.map((entry) => (entry.id === patchedParent!.id ? patchedParent : entry))
    : [...db.viewItems];
  viewItems.push(item);

  const views = db.views.map((entry) => {
    if (entry.id !== viewId) return entry;
    if (configPatch) return { ...entry, config: configPatch, updatedAt: timestamp };
    return { ...entry, updatedAt: timestamp };
  });

  return { db: { ...db, viewItems, views }, item, reason: 'ok' };
}

/**
 * v3.3：在 PDF 视图当前页一步生成并挂载一张卡片（文字摘录 / 区域截图 / 手写便签卡）。
 * 卡片归属于 PDF 视图所在的主库，天然进入卡片流、支持搜索与跨视图复用。
 */
export function createPdfExcerptCard(
  db: CrystalDb,
  input: {
    viewId: string;
    page: number;
    anchorRect?: PdfAnchorRect;
    highlightColor?: 'amber' | 'jade' | 'accent' | 'rose';
    doc: RichDoc;
  },
): { db: CrystalDb; card: NoteCard; item: ViewCardItem } | null {
  const view = db.views.find((entry) => entry.id === input.viewId);
  if (!view || view.viewType !== 'pdf') return null;
  const normalized = normalizeRichDoc(input.doc);
  if (!normalized || !docHasContent(normalized)) return null;

  const card = makeNoteCard({
    libraryId: view.libraryId,
    doc: normalized,
  });
  const withCard = insertCard(db, card);
  const mounted = mountCardToView(withCard, view.id, card.id, {
    page: input.page,
    anchorRect: input.anchorRect,
  });
  if (!mounted.item) return null;
  if (input.highlightColor) {
    const nextItem: ViewCardItem = { ...mounted.item, highlightColor: input.highlightColor };
    const nextDb = withViewItems(
      mounted.db,
      mounted.db.viewItems.map((it) => (it.id === nextItem.id ? nextItem : it)),
    );
    return { db: nextDb, card, item: nextItem };
  }
  return { db: mounted.db, card, item: mounted.item };
}

/**
 * 从视图移出卡片：只删这条投影 + 白板里连着它的线。
 * 卡片本体与主库归属不变（"移出视图"不是删除）。
 * 传分支节点 id 时不动（删除分支是 `deleteViewNode` 的事）。
 */
export function unmountViewItem(db: CrystalDb, itemId: string): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const timestamp = now();
  const views = db.views.map((view) => {
    const edges = viewEdges(view);
    if (edges.length === 0) return view;
    const kept = edges.filter((edge) => edge.fromItemId !== itemId && edge.toItemId !== itemId);
    if (kept.length === edges.length) return view;
    return { ...view, config: { ...(view.config ?? {}), edges: kept }, updatedAt: timestamp };
  });
  return {
    ...db,
    views,
    viewItems: db.viewItems.filter((entry) => entry.id !== itemId),
  };
}
