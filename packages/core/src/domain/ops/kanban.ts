import {
  DEFAULT_KANBAN_COLUMNS,
  KANBAN_TODO_KIND,
  SECTION_COLORS,
  isTodoColumn,
  isViewCardItem,
  viewColumns,
  type CrystalDb,
  type KanbanColumnMeta,
  type NoteCard,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type WorkspaceView,
} from '../types';
import {
  OrderExhausted,
  orderBetween,
  orderSequence,
  sortByOrder,
} from '../order';
import {
  toTimestamp,
} from '../../lib/date';
import { now, updateViewConfig, withViewItems } from './helpers';
import { insertCard, makeRichNoteCard } from './cards';
import { mountCardToView } from './views';

/**
 * 给看板加一列。只有看板有列；空标题 / 重名返回原快照。
 * v5 写进 `view.config.columns`（旧 `view.columns` 只读兼容，不再写入）。
 */
export function addViewColumn(db: CrystalDb, viewId: string, title: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const trimmed = title.trim();
  if (!trimmed) return db;
  const columns = viewColumns(view);
  if (columns.includes(trimmed)) return db;
  return updateViewConfig(db, viewId, (config) => ({ ...config, columns: [...columns, trimmed] }));
}

/**
 * 删除看板列：该列卡片并入「第一列」（删除后的第一列），至少保留 1 列。
 * 为什么不跟着删卡片：列只是投影参数，卡在主库里好好的，删列不该误伤内容。
 */
export function removeViewColumn(db: CrystalDb, viewId: string, columnKey: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const columns = viewColumns(view);
  if (columns.length <= 1) return db;
  if (!columns.includes(columnKey)) return db;

  const nextColumns = columns.filter((column) => column !== columnKey);
  const fallbackColumn = nextColumns[0];
  const timestamp = now();
  const nextColumnMeta = (() => {
    const meta = view.config?.columnMeta;
    if (!meta || !(columnKey in meta)) return meta;
    const { [columnKey]: _removed, ...rest } = meta;
    void _removed;
    return Object.keys(rest).length > 0 ? rest : undefined;
  })();
  const nextConfig: ViewConfig = { ...(view.config ?? {}), columns: nextColumns };
  if (nextColumnMeta) nextConfig.columnMeta = nextColumnMeta;
  else delete nextConfig.columnMeta;
  const nextView: WorkspaceView = { ...view, config: nextConfig, updatedAt: timestamp };
  const fallbackIsTodo = isTodoColumn(nextView, fallbackColumn);

  return {
    ...db,
    views: db.views.map((item) => (item.id === viewId ? nextView : item)),
    viewItems: db.viewItems.map((item) => {
      if (item.viewId !== viewId || !isViewCardItem(item) || item.columnKey !== columnKey) {
        return item;
      }
      if (fallbackIsTodo || item.doneAt === undefined) {
        return { ...item, columnKey: fallbackColumn, updatedAt: timestamp };
      }
      const { doneAt: _clearedDone, ...rest } = item;
      void _clearedDone;
      return { ...rest, columnKey: fallbackColumn, updatedAt: timestamp };
    }),
  };
}

/**
 * 看板卡片换列：columnKey 必须命中列定义（v5 读 config.columns，缺省回落默认三列），
 * 否则原样返回（不造非法列键）。
 * v3.2：目标列不是待办列时清掉 doneAt —— 完成态属于「待办列」，不能跟着卡漂到别的列。
 */
export function moveKanbanCard(db: CrystalDb, itemId: string, columnKey: string): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const columns = viewColumns(view);
  if (!columns.includes(columnKey)) return db;
  const targetTodo = isTodoColumn(view, columnKey);
  if (item.columnKey === columnKey && view.config?.columns && view.config.columns.length > 0) return db;
  const timestamp = now();
  const nextViews =
    view.config?.columns && view.config.columns.length > 0
      ? db.views
      : db.views.map((entry) =>
          entry.id === view.id
            ? { ...entry, config: { ...(entry.config ?? {}), columns }, updatedAt: timestamp }
            : entry,
        );
  return {
    ...db,
    views: nextViews,
    viewItems: db.viewItems.map((entry) => {
      if (entry.id !== itemId || !isViewCardItem(entry)) return entry;
      if (targetTodo || entry.doneAt === undefined) return { ...entry, columnKey, updatedAt: timestamp };
      const { doneAt: _cleared, ...rest } = entry;
      return { ...rest, columnKey, updatedAt: timestamp };
    }),
  };
}

/**
 * v10：看板拖动落位（支持同列排序 / 多选一起拖）。
 *
 * - `itemIds` 可以来自不同列：全部移到 `columnKey`，按它们当前 sortOrder 的相对顺序插入；
 * - `beforeItemId` = 目标列里"插在它前面"的卡片（null = 追加到列尾）；
 * - 一次重算 sortOrder（分数索引），避免多张卡各写一次导致顺序反转；
 * - 目标列不是待办列时清掉 doneAt（完成态属于待办列）；
 * - 区间用尽（连续插入到同一点）时对目标列做一次等距重排，保证拖动永远能落位。
 */
export function moveKanbanItems(
  db: CrystalDb,
  viewId: string,
  itemIds: readonly string[],
  columnKey: string,
  beforeItemId?: string | null,
): CrystalDb {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const columns = viewColumns(view);
  if (!columns.includes(columnKey)) return db;
  const movingIds = new Set(itemIds);
  const moving = sortByOrder(
    db.viewItems.filter(
      (item): item is ViewCardItem =>
        isViewCardItem(item) && item.viewId === viewId && movingIds.has(item.id),
    ),
  );
  if (moving.length === 0) return db;

  const columnOf = (item: ViewCardItem): string =>
    item.columnKey && columns.includes(item.columnKey) ? item.columnKey : (columns[0] as string);
  const movingIdSet = new Set(moving.map((item) => item.id));
  const target = sortByOrder(
    db.viewItems.filter(
      (item): item is ViewCardItem =>
        isViewCardItem(item) &&
        item.viewId === viewId &&
        columnOf(item) === columnKey &&
        !movingIdSet.has(item.id),
    ),
  );
  const foundIndex = beforeItemId ? target.findIndex((item) => item.id === beforeItemId) : -1;
  const insertIndex = foundIndex >= 0 ? foundIndex : target.length;

  const timestamp = now();
  const targetTodo = isTodoColumn(view, columnKey);
  const nextViews =
    view.config?.columns && view.config.columns.length > 0
      ? db.views
      : db.views.map((entry) =>
          entry.id === view.id
            ? { ...entry, config: { ...(entry.config ?? {}), columns }, updatedAt: timestamp }
            : entry,
        );

  const apply = (item: ViewCardItem, order: string): ViewCardItem => {
    const columnChanged = item.columnKey !== columnKey;
    if (!columnChanged && item.sortOrder === order && (targetTodo || item.doneAt === undefined)) {
      return item;
    }
    if (targetTodo) return { ...item, columnKey, sortOrder: order, updatedAt: timestamp };
    if (item.doneAt === undefined) return { ...item, columnKey, sortOrder: order, updatedAt: timestamp };
    const { doneAt: _cleared, ...rest } = item;
    void _cleared;
    return { ...rest, columnKey, sortOrder: order, updatedAt: timestamp };
  };

  try {
    let cursor: string | null = insertIndex > 0 ? target[insertIndex - 1].sortOrder : null;
    const next: string | null = target[insertIndex]?.sortOrder ?? null;
    const orderById = new Map<string, string>();
    for (const item of moving) {
      const order = orderBetween(cursor, next);
      orderById.set(item.id, order);
      cursor = order;
    }
    return {
      ...db,
      views: nextViews,
      viewItems: db.viewItems.map((item) => {
        const order = orderById.get(item.id);
        return order && isViewCardItem(item) ? apply(item, order) : item;
      }),
    };
  } catch (error) {
    if (!(error instanceof OrderExhausted)) throw error;
    // 目标位置的分数区间用尽：把这一列（含新移入的卡）按最终顺序等距重排一次
    const finalOrder = [
      ...target.slice(0, insertIndex),
      ...moving,
      ...target.slice(insertIndex),
    ];
    const orders = orderSequence(finalOrder.length);
    const orderById = new Map(finalOrder.map((item, index) => [item.id, orders[index]]));
    return {
      ...db,
      views: nextViews,
      viewItems: db.viewItems.map((item) => {
        const order = orderById.get(item.id);
        return order && isViewCardItem(item) ? apply(item, order) : item;
      }),
    };
  }
}

// ---------------------------------------------------------------------------
// 看板待办列（v3.2）
// ---------------------------------------------------------------------------

/** 卡片在当前列定义里的实际列键：columnKey 缺失 / 不命中时并到第一列（与 selectors 同口径）。 */
function effectiveKanbanColumn(view: WorkspaceView, columnKey: string | undefined): string {
  const columns = viewColumns(view);
  return columnKey && columns.includes(columnKey) ? columnKey : (columns[0] ?? DEFAULT_KANBAN_COLUMNS[0]);
}

/** 去掉 doneAt 且不留下 `doneAt: undefined` 的空键（落盘时更干净）。 */
function withoutDoneAt(item: ViewCardItem, timestamp: number): ViewCardItem {
  const { doneAt: _removed, ...rest } = item;
  return { ...rest, updatedAt: timestamp };
}

/**
 * 设置 / 取消某列的「待办列」类型。
 * - kind = 'todo'：列内卡片出现勾选框、列头显示进度；
 * - kind = null：取消后清空该列所有 doneAt（否则完成态没有归属）。
 */
export function setKanbanColumnKind(
  db: CrystalDb,
  viewId: string,
  columnKey: string,
  kind: 'todo' | null,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const columns = viewColumns(view);
  if (!columns.includes(columnKey)) return db;
  const meta = view.config?.columnMeta ?? {};
  const current = meta[columnKey]?.kind;
  const nextKind = kind === KANBAN_TODO_KIND ? KANBAN_TODO_KIND : undefined;
  if (current === nextKind) return db;

  const timestamp = now();
  const nextMeta: Record<string, KanbanColumnMeta> = { ...meta };
  if (nextKind) {
    nextMeta[columnKey] = { ...(nextMeta[columnKey] ?? {}), kind: nextKind };
  } else {
    const { kind: _removed, ...rest } = nextMeta[columnKey] ?? {};
    if (Object.keys(rest).length > 0) nextMeta[columnKey] = rest;
    else delete nextMeta[columnKey];
  }
  const config: ViewConfig = { ...(view.config ?? {}) };
  if (Object.keys(nextMeta).length > 0) config.columnMeta = nextMeta;
  else delete config.columnMeta;

  const viewItems = nextKind
    ? db.viewItems
    : db.viewItems.map((item) =>
        item.viewId === viewId &&
        isViewCardItem(item) &&
        effectiveKanbanColumn(view, item.columnKey) === columnKey &&
        item.doneAt !== undefined
          ? withoutDoneAt(item, timestamp)
          : item,
      );

  return {
    ...db,
    views: db.views.map((item) => (item.id === viewId ? { ...item, config, updatedAt: timestamp } : item)),
    viewItems,
  };
}

/** 勾选 / 取消勾选一条待办：只在待办列生效；不推动卡片、不改内容。 */
export function toggleKanbanTodo(db: CrystalDb, itemId: string): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const columnKey = effectiveKanbanColumn(view, item.columnKey);
  if (!isTodoColumn(view, columnKey)) return db;
  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((entry) => {
      if (entry.id !== itemId || !isViewCardItem(entry)) return entry;
      if (entry.doneAt === undefined) return { ...entry, doneAt: timestamp, updatedAt: timestamp };
      return withoutDoneAt(entry, timestamp);
    }),
  );
}

/**
 * 在待办列底部快速加一条待办：造一张 note 卡（归属该视图的主库）+ 挂进这一列，
 * 并且放在**列首**（"刚记的待办在最上面"，和随手记的时间流一致）。
 */
export function addKanbanTodo(
  db: CrystalDb,
  viewId: string,
  columnKey: string,
  title: string,
): { db: CrystalDb; card: NoteCard | null; itemId: string | null } {
  const view = db.views.find((item) => item.id === viewId);
  const trimmed = title.trim();
  if (!view || view.viewType !== 'kanban' || !trimmed) return { db, card: null, itemId: null };
  if (!viewColumns(view).includes(columnKey) || !isTodoColumn(view, columnKey)) {
    return { db, card: null, itemId: null };
  }

  const card = makeRichNoteCard({
    markdown: trimmed,
    capturedDate: toTimestamp(new Date()),
    libraryId: view.libraryId,
  });
  const inserted = insertCard(db, card);
  const mounted = mountCardToView(inserted, viewId, card.id, { columnKey });
  if (!mounted.item) return { db, card: null, itemId: null };

  const timestamp = now();
  // 新待办排在该列最前：取整张视图最小的排序键再往前插一格——
  // 排序键是视图级命名空间，比"只比本列"更能避免与其它列撞键（撞键会破坏稳定排序）。
  const existingInView = sortByOrder(
    mounted.db.viewItems.filter(
      (item): item is ViewCardItem =>
        item.viewId === viewId && isViewCardItem(item) && item.id !== mounted.item!.id,
    ),
  );
  const firstInView = existingInView[0];
  let sortOrder: string;
  let reindexed: Map<string, string> | null = null;
  try {
    sortOrder = orderBetween(null, firstInView?.sortOrder ?? null);
  } catch (error) {
    if (!(error instanceof OrderExhausted)) throw error;
    const keys = orderSequence(existingInView.length + 1);
    sortOrder = keys[0]!;
    reindexed = new Map(existingInView.map((entry, idx) => [entry.id, keys[idx + 1]!]));
  }
  const nextDb = withViewItems(
    mounted.db,
    mounted.db.viewItems.map((item) => {
      if (item.id === mounted.item!.id && isViewCardItem(item)) {
        return { ...item, sortOrder, updatedAt: timestamp };
      }
      const nextKey = reindexed?.get(item.id);
      if (nextKey) return { ...item, sortOrder: nextKey };
      return item;
    }),
  );
  return { db: nextDb, card, itemId: mounted.item.id };
}

/**
 * 重命名看板列：列键、列元信息、该列卡片的 columnKey 一起改。
 * 空标题 / 与其它列重名 → 原样返回（列名是唯一键，不能重复）。
 */
export function renameViewColumn(
  db: CrystalDb,
  viewId: string,
  columnKey: string,
  title: string,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const columns = viewColumns(view);
  const trimmed = title.trim();
  if (!trimmed || trimmed === columnKey || columns.includes(trimmed)) return db;
  if (!columns.includes(columnKey)) return db;

  const timestamp = now();
  const nextColumns = columns.map((column) => (column === columnKey ? trimmed : column));
  const config: ViewConfig = { ...(view.config ?? {}), columns: nextColumns };
  const meta = view.config?.columnMeta ?? {};
  if (meta[columnKey]) {
    const nextMeta = { ...meta, [trimmed]: { ...meta[columnKey] } };
    delete nextMeta[columnKey];
    config.columnMeta = nextMeta;
  }

  return {
    ...db,
    views: db.views.map((item) => (item.id === viewId ? { ...item, config, updatedAt: timestamp } : item)),
    viewItems: db.viewItems.map((item) =>
      item.viewId === viewId && isViewCardItem(item) && item.columnKey === columnKey
        ? { ...item, columnKey: trimmed, updatedAt: timestamp }
        : item,
    ),
  };
}

/** 看板列元信息更新（列色 / WIP 限额 / 折叠态）。 */
export function updateKanbanColumnMeta(
  db: CrystalDb,
  viewId: string,
  columnKey: string,
  patch: { color?: SectionColor | null; wipLimit?: number | null; collapsed?: boolean },
): CrystalDb {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  if (!viewColumns(view).includes(columnKey)) return db;
  return updateViewConfig(db, viewId, (config) => {
    const meta = { ...(config.columnMeta ?? {}) };
    const current = { ...(meta[columnKey] ?? {}) };
    if ('color' in patch) {
      if (patch.color && SECTION_COLORS.includes(patch.color)) current.color = patch.color;
      else delete current.color;
    }
    if ('wipLimit' in patch) {
      if (typeof patch.wipLimit === 'number' && Number.isFinite(patch.wipLimit) && patch.wipLimit >= 1) {
        current.wipLimit = Math.min(99, Math.floor(patch.wipLimit));
      } else {
        delete current.wipLimit;
      }
    }
    if ('collapsed' in patch) {
      if (patch.collapsed === true) current.collapsed = true;
      else delete current.collapsed;
    }
    if (Object.keys(current).length > 0) meta[columnKey] = current;
    else delete meta[columnKey];
    const nextConfig: ViewConfig = { ...config };
    if (Object.keys(meta).length > 0) nextConfig.columnMeta = meta;
    else delete nextConfig.columnMeta;
    return nextConfig;
  });
}

/** 看板列重排顺序。 */
export function reorderViewColumns(db: CrystalDb, viewId: string, orderedColumns: readonly string[]): CrystalDb {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  const current = viewColumns(view);
  if (orderedColumns.length !== current.length) return db;
  const currentSet = new Set(current);
  if (new Set(orderedColumns).size !== current.length || orderedColumns.some((c) => !currentSet.has(c))) return db;
  return updateViewConfig(db, viewId, (config) => ({ ...config, columns: [...orderedColumns] }));
}

/** 任意看板列快速新建卡片（不仅限于待办列）。 */
export function addKanbanCard(
  db: CrystalDb,
  viewId: string,
  columnKey: string,
  title: string,
): { db: CrystalDb; card: NoteCard | null; itemId: string | null } {
  const view = db.views.find((item) => item.id === viewId);
  const trimmed = title.trim();
  if (!view || view.viewType !== 'kanban' || !trimmed) return { db, card: null, itemId: null };
  if (!viewColumns(view).includes(columnKey)) return { db, card: null, itemId: null };

  const card = makeRichNoteCard({
    markdown: trimmed,
    capturedDate: toTimestamp(new Date()),
    libraryId: view.libraryId,
  });
  const inserted = insertCard(db, card);
  const mounted = mountCardToView(inserted, viewId, card.id, { columnKey });
  if (!mounted.item) return { db, card: null, itemId: null };
  return { db: mounted.db, card, itemId: mounted.item.id };
}

/** 看板视图显示配置（显示封面 / 展示属性列）。 */
export function updateKanbanViewConfig(
  db: CrystalDb,
  viewId: string,
  patch: { kanbanShowCover?: boolean; kanbanVisibleProps?: string[] },
): CrystalDb {
  const view = db.views.find((v) => v.id === viewId);
  if (!view || view.viewType !== 'kanban') return db;
  return updateViewConfig(db, viewId, (config) => {
    const next: ViewConfig = { ...config };
    if (typeof patch.kanbanShowCover === 'boolean') next.kanbanShowCover = patch.kanbanShowCover;
    if (Array.isArray(patch.kanbanVisibleProps)) {
      const cleaned = Array.from(new Set(patch.kanbanVisibleProps.map((k) => k.trim()).filter(Boolean))).slice(0, 12);
      if (cleaned.length > 0) next.kanbanVisibleProps = cleaned;
      else delete next.kanbanVisibleProps;
    }
    return next;
  });
}
