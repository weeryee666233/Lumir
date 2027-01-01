import {
  CARD_PROPERTY_TYPES,
  LIBRARY_ICONS,
  UNCATEGORIZED_LIB_ID,
  type CardPropertyDef,
  type CrystalDb,
  type Library,
  type Prefs,
  type WorkspaceView,
} from '../types';
import {
  newId,
} from '../../lib/id';
import {
  orderAppend,
  sortByOrder,
} from '../order';
import { clamp, now, withCards } from './helpers';
import { recomputeTriage } from './base';

/**
 * 新建主库：返回 { db, library, views }。
 *
 * 新库默认完全空白（不预建白板或思维导图视图），由用户按需创建笔记、文件夹或各类空间视图。
 * 标题为空（UI 已拦，这里兜底）用「新主库」，保证标题非空不变量。
 */
export function createLibrary(
  db: CrystalDb,
  input: { title: string; icon?: string; id?: string },
): { db: CrystalDb; library: Library; views: WorkspaceView[] } {
  const timestamp = now();
  const title = input.title.trim() || '新主库';
  const id =
    input.id && !db.libraries.some((library) => library.id === input.id)
      ? input.id
      : newId('lib');
  const userLibraryCount = db.libraries.filter((library) => !library.isSystem).length;
  const icon = input.icon ?? LIBRARY_ICONS[userLibraryCount % LIBRARY_ICONS.length];

  const library: Library = {
    id,
    title,
    icon,
    sortOrder: orderAppend(sortByOrder(db.libraries).at(-1)),
    createdAt: timestamp,
  };

  return {
    db: {
      ...db,
      libraries: [...db.libraries, library],
    },
    library,
    views: [],
  };
}

/**
 * 改名主库。「未归类」是系统库：不可改名（它的名字是语义的一部分，
 * 选库抽屉 / 捕获提示 / 文案都直接引用它）。
 */
export function renameLibrary(db: CrystalDb, libraryId: string, title: string): CrystalDb {
  const trimmed = title.trim();
  if (!trimmed) return db;
  const library = db.libraries.find((item) => item.id === libraryId);
  if (!library || library.isSystem || library.title === trimmed) return db;
  return {
    ...db,
    libraries: db.libraries.map((item) => (item.id === libraryId ? { ...item, title: trimmed } : item)),
  };
}

/** 更换主库图标 emoji（系统库不可改）。 */
export function setLibraryIcon(db: CrystalDb, libraryId: string, icon: string): CrystalDb {
  const trimmed = icon.trim();
  if (!trimmed) return db;
  const library = db.libraries.find((item) => item.id === libraryId);
  if (!library || library.isSystem || library.icon === trimmed) return db;
  return {
    ...db,
    libraries: db.libraries.map((item) => (item.id === libraryId ? { ...item, icon: trimmed } : item)),
  };
}

/**
 * 删除主库：卡片回「未归类」（不删卡片）、该库的视图与视图项删除、系统库不可删。
 * prefs 里指向这个库 / 这些视图的导航状态一并清掉，避免下次启动落到不存在的目标。
 */
export function deleteLibrary(db: CrystalDb, libraryId: string): CrystalDb {
  const library = db.libraries.find((item) => item.id === libraryId);
  if (!library || library.isSystem) return db;

  const removedViewIds = new Set(
    db.views.filter((view) => view.libraryId === libraryId).map((view) => view.id),
  );
  const removedItemIds = new Set(
    db.viewItems.filter((item) => removedViewIds.has(item.viewId)).map((item) => item.id),
  );

  const next: CrystalDb = {
    ...db,
    libraries: db.libraries.filter((item) => item.id !== libraryId),
    views: db.views.filter((view) => !removedViewIds.has(view.id)),
    viewItems: db.viewItems.filter((item) => !removedViewIds.has(item.viewId)),
    cards: db.cards.map((card) => {
      if (card.libraryId !== libraryId) return card;
      // 文件夹随主库一起删除：卡片回「未归类」时不能带着旧库的 folderId
      const { folderId: _cleared, ...rest } = card;
      void _cleared;
      return { ...rest, libraryId: UNCATEGORIZED_LIB_ID };
    }),
  };

  const prefs: Prefs = { ...next.prefs };
  if (prefs.activeLibraryId === libraryId) {
    prefs.activeLibraryId = UNCATEGORIZED_LIB_ID;
    prefs.activeViewId = null;
    if (prefs.activeFolderId) prefs.activeFolderId = null;
  }
  if (prefs.activeViewId && removedViewIds.has(prefs.activeViewId)) prefs.activeViewId = null;
  if (prefs.selectedNodeId && removedItemIds.has(prefs.selectedNodeId)) prefs.selectedNodeId = null;

  return recomputeTriage({ ...next, prefs });
}

/**
 * 移动卡片的主库归属：只改 `libraryId`（并从主库推导整理态）。
 * 视图里的挂载**保持不变**——这正是跨库软引用：卡搬家了，别的库视图里的引用还在，
 * 只是相对新视图变成了"跨库引用"。
 */
export function moveCardToLibrary(db: CrystalDb, cardId: string, libraryId: string): CrystalDb {
  const card = db.cards.find((item) => item.id === cardId);
  if (!card) return db;
  if (!db.libraries.some((library) => library.id === libraryId)) return db;
  if (card.libraryId === libraryId) return db;
  return recomputeTriage(
    withCards(
      db,
      db.cards.map((item) => {
        if (item.id !== cardId) return item;
        // 文件夹属于原主库：换库时一并清空，不把卡片留在一个不存在于新库的文件夹里
        const { folderId: _cleared, ...rest } = item;
        void _cleared;
        return { ...rest, libraryId, updatedAt: now() };
      }),
    ),
  );
}

/** Notion 级主库数据库属性列结构更新。 */
export function updateLibraryPropertySchema(
  db: CrystalDb,
  libraryId: string,
  schema: readonly CardPropertyDef[],
): CrystalDb {
  const lib = db.libraries.find((l) => l.id === libraryId);
  if (!lib) return db;
  const cleaned: CardPropertyDef[] = [];
  const seen = new Set<string>();
  for (const item of schema) {
    const key = item.key.trim().slice(0, 48);
    const label = item.label.trim().slice(0, 48);
    if (!key || !label || seen.has(key) || !CARD_PROPERTY_TYPES.includes(item.type)) continue;
    seen.add(key);
    cleaned.push({
      key,
      label,
      type: item.type,
      ...(item.options && item.options.length > 0
        ? { options: Array.from(new Set(item.options.map((o) => o.trim().slice(0, 48)).filter(Boolean))).slice(0, 32) }
        : {}),
      ...(typeof item.visible === 'boolean' ? { visible: item.visible } : {}),
      ...(typeof item.width === 'number' && Number.isFinite(item.width)
        ? { width: Math.round(clamp(item.width, 64, 480)) }
        : {}),
    });
  }
  return {
    ...db,
    libraries: db.libraries.map((l) => {
      if (l.id !== libraryId) return l;
      if (cleaned.length > 0) return { ...l, propertySchema: cleaned };
      const { propertySchema: _ps, ...rest } = l;
      return rest;
    }),
  };
}
