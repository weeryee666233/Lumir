import type {
  Card,
  CrystalDb,
  Library,
  LibraryFolder,
} from '../types';
import {
  orderAppend,
  sortByOrder,
} from '../order';
import {
  newId,
} from '../../lib/id';
import { now, withCards } from './helpers';

// ---------------------------------------------------------------------------
// 库内树状文件夹（v10+）：支持多层嵌套，可同时收纳卡片与空间视图
// ---------------------------------------------------------------------------

/** 读一个主库的文件夹（按 sortOrder；坏数据静默跳过）。 */
export function libraryFoldersOf(library: Library | undefined): LibraryFolder[] {
  return sortByOrder((library?.folders ?? []).filter((folder) => Boolean(folder.id)));
}

/**
 * 新建文件夹：追加到该库末尾，可选挂在某个父文件夹下实现多层嵌套。
 * 标题为空兜底「新文件夹」；id 冲突时重新生成（导入 / 并发恢复时可能撞上）。
 */
export function createLibraryFolder(
  db: CrystalDb,
  libraryId: string,
  title: string,
  parentId?: string | null,
): { db: CrystalDb; folder: LibraryFolder | null } {
  const library = db.libraries.find((item) => item.id === libraryId);
  if (!library) return { db, folder: null };
  const trimmed = title.trim().slice(0, 40) || '新文件夹';
  const existing = library.folders ?? [];
  const resolvedParentId =
    parentId && existing.some((folder) => folder.id === parentId) ? parentId : null;
  let id = newId('fold');
  while (existing.some((folder) => folder.id === id)) id = newId('fold');
  const timestamp = now();
  const folder: LibraryFolder = {
    id,
    title: trimmed,
    ...(resolvedParentId ? { parentId: resolvedParentId } : {}),
    sortOrder: orderAppend(sortByOrder(existing).at(-1)),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const next: CrystalDb = {
    ...db,
    libraries: db.libraries.map((item) =>
      item.id === libraryId ? { ...item, folders: [...existing, folder] } : item,
    ),
  };
  return { db: next, folder };
}

/** 移动文件夹到另一个父文件夹下（targetParentId = null 表示移回主库顶层）；自动防成环。 */
export function moveLibraryFolder(
  db: CrystalDb,
  libraryId: string,
  folderId: string,
  targetParentId: string | null,
): CrystalDb {
  const library = db.libraries.find((item) => item.id === libraryId);
  const existing = library?.folders ?? [];
  const folder = existing.find((item) => item.id === folderId);
  if (!library || !folder) return db;
  const normalizedTarget = targetParentId || null;
  if ((folder.parentId ?? null) === normalizedTarget) return db;

  if (normalizedTarget) {
    if (normalizedTarget === folderId) return db;
    const byId = new Map(existing.map((entry) => [entry.id, entry]));
    if (!byId.has(normalizedTarget)) return db;
    // 防成环：目标不能是当前文件夹的子孙
    const visited = new Set<string>([folderId]);
    let cur: string | null = normalizedTarget;
    while (cur) {
      if (visited.has(cur)) return db;
      visited.add(cur);
      cur = byId.get(cur)?.parentId ?? null;
    }
  }

  const timestamp = now();
  return {
    ...db,
    libraries: db.libraries.map((item) =>
      item.id === libraryId
        ? {
            ...item,
            folders: (item.folders ?? []).map((entry) => {
              if (entry.id !== folderId) return entry;
              const { parentId: _old, ...rest } = entry;
              void _old;
              return normalizedTarget
                ? { ...rest, parentId: normalizedTarget, updatedAt: timestamp }
                : { ...rest, updatedAt: timestamp };
            }),
          }
        : item,
    ),
  };
}

export function renameLibraryFolder(
  db: CrystalDb,
  libraryId: string,
  folderId: string,
  title: string,
): CrystalDb {
  const trimmed = title.trim().slice(0, 40);
  if (!trimmed) return db;
  const library = db.libraries.find((item) => item.id === libraryId);
  const folder = library?.folders?.find((item) => item.id === folderId);
  if (!library || !folder || folder.title === trimmed) return db;
  const timestamp = now();
  return {
    ...db,
    libraries: db.libraries.map((item) =>
      item.id === libraryId
        ? {
            ...item,
            folders: (item.folders ?? []).map((entry) =>
              entry.id === folderId ? { ...entry, title: trimmed, updatedAt: timestamp } : entry,
            ),
          }
        : item,
    ),
  };
}

/** 删除文件夹：子文件夹、卡片与视图均不丢失，安全上移到被删文件夹的父级（根文件夹则回到主库根）。 */
export function deleteLibraryFolder(db: CrystalDb, libraryId: string, folderId: string): CrystalDb {
  const library = db.libraries.find((item) => item.id === libraryId);
  const target = library?.folders?.find((folder) => folder.id === folderId);
  if (!library || !target) return db;
  const promotedParentId = target.parentId ?? null;
  const timestamp = now();
  const folders = (library.folders ?? [])
    .filter((folder) => folder.id !== folderId)
    .map((folder) => {
      if (folder.parentId !== folderId) return folder;
      const { parentId: _old, ...rest } = folder;
      void _old;
      return promotedParentId
        ? { ...rest, parentId: promotedParentId, updatedAt: timestamp }
        : { ...rest, updatedAt: timestamp };
    });
  return {
    ...db,
    libraries: db.libraries.map((item) =>
      item.id === libraryId ? { ...item, folders } : item,
    ),
    views: db.views.map((view) => {
      if (view.libraryId !== libraryId || view.folderId !== folderId) return view;
      const { folderId: _cleared, ...rest } = view;
      void _cleared;
      return promotedParentId
        ? { ...rest, folderId: promotedParentId, updatedAt: timestamp }
        : { ...rest, updatedAt: timestamp };
    }),
    cards: db.cards.map((card) => {
      if (card.libraryId !== libraryId || card.folderId !== folderId) return card;
      const { folderId: _cleared, ...rest } = card;
      void _cleared;
      return promotedParentId ? ({ ...rest, folderId: promotedParentId } as Card) : (rest as Card);
    }),
    prefs: {
      ...db.prefs,
      ...(db.prefs.activeFolderId === folderId ? { activeFolderId: promotedParentId } : {}),
    },
  };
}

/** 把一张卡放进 / 移出文件夹（null = 未分组）。文件夹必须属于该卡的主库。 */
export function moveCardToFolder(db: CrystalDb, cardId: string, folderId: string | null): CrystalDb {
  const card = db.cards.find((item) => item.id === cardId);
  if (!card) return db;
  if (folderId) {
    const library = db.libraries.find((item) => item.id === card.libraryId);
    if (!library?.folders?.some((folder) => folder.id === folderId)) return db;
  }
  if ((card.folderId ?? null) === folderId) return db;
  return withCards(
    db,
    db.cards.map((item) => {
      if (item.id !== cardId) return item;
      const { folderId: _old, ...rest } = item;
      void _old;
      return folderId ? { ...rest, folderId } : (rest as Card);
    }),
  );
}

/** 批量放进同一个文件夹（调用方保证这些卡属于同一个库）。 */
export function moveCardsToFolder(
  db: CrystalDb,
  cardIds: readonly string[],
  folderId: string | null,
): CrystalDb {
  let next = db;
  for (const cardId of cardIds) next = moveCardToFolder(next, cardId, folderId);
  return next;
}
