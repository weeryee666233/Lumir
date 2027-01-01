import {
  UNCATEGORIZED_LIB_ID,
  isViewCardItem,
  viewEdges,
  type Card,
  type CrystalDb,
} from '../types';
import {
  addTagsToDoc,
  normalizeTagName,
  removeTagFromDoc,
  renameTagInDoc,
} from '../richdoc';
import { markHumanEdited, now, withCards } from './helpers';
import { notePayloadFromBlocks } from './cards';
import { setPrefs } from './base';

// ---------------------------------------------------------------------------
// 行内 #标签 批量管理（纯函数，无损编辑 RichDoc 块结构）
// ---------------------------------------------------------------------------

/** 为一张或多张文档卡批量追加 `#标签`（跳过已存在的标签；保留富文本格式）。 */
export function addTagsToCards(
  db: CrystalDb,
  cardIds: readonly string[],
  rawTags: readonly string[],
): { db: CrystalDb; updatedCount: number; normalizedTags: string[] } {
  const normalizedTags = Array.from(
    new Set(rawTags.map((t) => normalizeTagName(t)).filter(Boolean)),
  );
  if (cardIds.length === 0 || normalizedTags.length === 0) {
    return { db, updatedCount: 0, normalizedTags };
  }
  const targetSet = new Set(cardIds);
  const timestamp = now();
  let updatedCount = 0;

  const cards = db.cards.map((card) => {
    if (!targetSet.has(card.id) || card.triageStatus === 'trashed' || card.cardType !== 'note') {
      return card;
    }
    const res = addTagsToDoc(card.payload.doc, normalizedTags);
    if (res.added.length === 0) return card;
    updatedCount += 1;
    return markHumanEdited({
      ...card,
      payload: notePayloadFromBlocks(res.doc.blocks),
      updatedAt: timestamp,
    });
  });

  return {
    db: updatedCount > 0 ? withCards(db, cards) : db,
    updatedCount,
    normalizedTags,
  };
}

/** 从指定卡片移除单个 `#标签`（无损保留其余正文与富文本格式）。 */
export function removeTagFromCards(
  db: CrystalDb,
  cardIds: readonly string[],
  rawTag: string,
): { db: CrystalDb; updatedCount: number } {
  const tag = normalizeTagName(rawTag);
  if (!tag || cardIds.length === 0) return { db, updatedCount: 0 };
  const targetSet = new Set(cardIds);
  const timestamp = now();
  let updatedCount = 0;

  const cards = db.cards.map((card) => {
    if (!targetSet.has(card.id) || card.triageStatus === 'trashed' || card.cardType !== 'note') {
      return card;
    }
    const res = removeTagFromDoc(card.payload.doc, tag);
    if (!res.changed) return card;
    updatedCount += 1;
    return markHumanEdited({
      ...card,
      payload: notePayloadFromBlocks(res.doc.blocks),
      updatedAt: timestamp,
    });
  });

  return {
    db: updatedCount > 0 ? withCards(db, cards) : db,
    updatedCount,
  };
}

/** 全局重命名或合并标签：把所有可见文档卡里的 `#oldTag` 改为 `#newTag`（若卡片已含 `#newTag` 则自动去重合并）。 */
export function renameTag(
  db: CrystalDb,
  oldRawTag: string,
  newRawTag: string,
): { db: CrystalDb; updatedCount: number; merged: boolean; oldTag: string; newTag: string } {
  const oldTag = normalizeTagName(oldRawTag);
  const newTag = normalizeTagName(newRawTag);
  if (!oldTag || !newTag || oldTag === newTag) {
    return { db, updatedCount: 0, merged: false, oldTag, newTag };
  }

  const newTagRegex = new RegExp(
    `(^|[^\\w#&/])#${newTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`,
    'u',
  );
  const targetAlreadyExists = db.cards.some(
    (card) =>
      card.triageStatus !== 'trashed' &&
      card.cardType === 'note' &&
      newTagRegex.test(card.payload.text),
  );
  const timestamp = now();
  let updatedCount = 0;

  const cards = db.cards.map((card) => {
    if (card.triageStatus === 'trashed' || card.cardType !== 'note') return card;
    const res = renameTagInDoc(card.payload.doc, oldTag, newTag);
    if (!res.changed) return card;
    updatedCount += 1;
    return markHumanEdited({
      ...card,
      payload: notePayloadFromBlocks(res.doc.blocks),
      updatedAt: timestamp,
    });
  });

  if (updatedCount === 0) {
    return { db, updatedCount: 0, merged: targetAlreadyExists, oldTag, newTag };
  }

  let nextDb = withCards(db, cards);
  if (nextDb.prefs.tagFilter === oldTag) {
    nextDb = setPrefs(nextDb, { tagFilter: newTag });
  }
  return { db: nextDb, updatedCount, merged: targetAlreadyExists, oldTag, newTag };
}

/** 全局删除标签：从所有可见文档卡中移除 `#tag`（保留正文内容）；同步清理当前标签筛选。 */
export function deleteTag(
  db: CrystalDb,
  rawTag: string,
): { db: CrystalDb; updatedCount: number; tag: string } {
  const tag = normalizeTagName(rawTag);
  if (!tag) return { db, updatedCount: 0, tag };

  const visibleNoteIds = db.cards
    .filter((card) => card.triageStatus !== 'trashed' && card.cardType === 'note')
    .map((card) => card.id);
  const res = removeTagFromCards(db, visibleNoteIds, tag);
  let nextDb = res.db;
  if (nextDb.prefs.tagFilter === tag) {
    nextDb = setPrefs(nextDb, { tagFilter: null });
  }
  return { db: nextDb, updatedCount: res.updatedCount, tag };
}

// ---------------------------------------------------------------------------
// O(N) 批量操作与回收站（避免循环调用单条 op 产生 O(K×N) 全库拷贝）
// ---------------------------------------------------------------------------

/** 批量插入卡片（O(N + K)，供 Markdown 批量导入 / 外部同步使用）。 */
export function insertCardsBatch(db: CrystalDb, incoming: readonly Card[]): CrystalDb {
  if (incoming.length === 0) return db;
  const existingIds = new Set(db.cards.map((c) => c.id));
  const libraryMap = new Map(db.libraries.map((l) => [l.id, l]));
  const toPrepend: Card[] = [];

  for (const card of incoming) {
    if (existingIds.has(card.id)) continue;
    existingIds.add(card.id);
    const lib = libraryMap.get(card.libraryId);
    const libraryId = lib ? card.libraryId : UNCATEGORIZED_LIB_ID;
    const triageStatus: Card['triageStatus'] =
      card.triageStatus === 'trashed'
        ? 'trashed'
        : libraryId === UNCATEGORIZED_LIB_ID
          ? 'inbox'
          : 'curated';
    const resolvedLib = libraryMap.get(libraryId);
    const folderId =
      card.folderId && resolvedLib?.folders?.some((f) => f.id === card.folderId)
        ? card.folderId
        : undefined;
    const { folderId: _ignored, ...rest } = card;
    void _ignored;
    toPrepend.push(
      folderId
        ? { ...rest, libraryId, triageStatus, folderId }
        : { ...rest, libraryId, triageStatus },
    );
  }

  if (toPrepend.length === 0) return db;
  return withCards(db, [...toPrepend.reverse(), ...db.cards]);
}

/** 批量移动卡片归属主库（单次 O(N) 遍历）。 */
export function moveCardsToLibraryBatch(
  db: CrystalDb,
  cardIds: readonly string[],
  libraryId: string,
): CrystalDb {
  if (cardIds.length === 0) return db;
  if (!db.libraries.some((library) => library.id === libraryId)) return db;
  const idSet = new Set(cardIds);
  const timestamp = now();
  let changed = false;
  const cards = db.cards.map((item) => {
    if (!idSet.has(item.id) || item.libraryId === libraryId) return item;
    changed = true;
    const { folderId: _cleared, ...rest } = item;
    void _cleared;
    const triageStatus: Card['triageStatus'] =
      item.triageStatus === 'trashed'
        ? 'trashed'
        : libraryId === UNCATEGORIZED_LIB_ID
          ? 'inbox'
          : 'curated';
    return { ...rest, libraryId, triageStatus, updatedAt: timestamp };
  });
  return changed ? withCards(db, cards) : db;
}

/** 批量移入回收站（软删除：保留正文与原归属库，卸载空间投影避免残影）。 */
export function trashCardsBatch(db: CrystalDb, cardIds: readonly string[]): CrystalDb {
  if (cardIds.length === 0) return db;
  const idSet = new Set(cardIds);
  const timestamp = now();
  let changed = false;

  const cards = db.cards.map((card) => {
    if (!idSet.has(card.id) || card.triageStatus === 'trashed') return card;
    changed = true;
    const { pinnedAt: _unpinned, ...rest } = card;
    void _unpinned;
    return { ...rest, triageStatus: 'trashed' as const, updatedAt: timestamp };
  });
  if (!changed) return db;

  const removedItemIds = new Set(
    db.viewItems
      .filter((item) => isViewCardItem(item) && idSet.has(item.cardId))
      .map((item) => item.id),
  );
  if (removedItemIds.size === 0) {
    return withCards(db, cards);
  }
  const viewItems = db.viewItems.filter((item) => !removedItemIds.has(item.id));
  const views = db.views.map((view) => {
    const edges = viewEdges(view);
    if (edges.length === 0) return view;
    const kept = edges.filter(
      (edge) => !removedItemIds.has(edge.fromItemId) && !removedItemIds.has(edge.toItemId),
    );
    if (kept.length === edges.length) return view;
    return { ...view, config: { ...(view.config ?? {}), edges: kept }, updatedAt: timestamp };
  });
  return { ...db, cards, viewItems, views };
}

/** 从回收站批量恢复卡片（若原主库已删，自动回落至未归类收集箱）。 */
export function restoreCardsBatch(db: CrystalDb, cardIds: readonly string[]): CrystalDb {
  if (cardIds.length === 0) return db;
  const idSet = new Set(cardIds);
  const libMap = new Map(db.libraries.map((l) => [l.id, l]));
  const timestamp = now();
  let changed = false;

  const cards = db.cards.map((card) => {
    if (!idSet.has(card.id) || card.triageStatus !== 'trashed') return card;
    changed = true;
    const lib = libMap.get(card.libraryId);
    const libraryId = lib ? card.libraryId : UNCATEGORIZED_LIB_ID;
    const validFolder =
      card.folderId && lib?.folders?.some((f) => f.id === card.folderId) ? card.folderId : undefined;
    const triageStatus: Card['triageStatus'] =
      libraryId === UNCATEGORIZED_LIB_ID ? 'inbox' : 'curated';
    const { folderId: _oldFolder, ...rest } = card;
    void _oldFolder;
    return validFolder
      ? { ...rest, libraryId, folderId: validFolder, triageStatus, updatedAt: timestamp }
      : { ...rest, libraryId, triageStatus, updatedAt: timestamp };
  });

  return changed ? withCards(db, cards) : db;
}

/** 批量彻底删除卡片（单次 O(N) 级联清理投影、连线与交互绑定）。 */
export function removeCardsBatch(db: CrystalDb, cardIds: readonly string[]): CrystalDb {
  if (cardIds.length === 0) return db;
  const idSet = new Set(cardIds);
  const keptCards = db.cards.filter((card) => !idSet.has(card.id));
  if (keptCards.length === db.cards.length) return db;

  const removedItemIds = new Set(
    db.viewItems
      .filter((item) => isViewCardItem(item) && idSet.has(item.cardId))
      .map((item) => item.id),
  );
  const viewItems =
    removedItemIds.size > 0
      ? db.viewItems.filter((item) => !removedItemIds.has(item.id))
      : db.viewItems;

  const timestamp = now();
  const views =
    removedItemIds.size > 0
      ? db.views.map((view) => {
          const edges = viewEdges(view);
          if (edges.length === 0) return view;
          const kept = edges.filter(
            (edge) => !removedItemIds.has(edge.fromItemId) && !removedItemIds.has(edge.toItemId),
          );
          if (kept.length === edges.length) return view;
          return { ...view, config: { ...(view.config ?? {}), edges: kept }, updatedAt: timestamp };
        })
      : db.views;

  const bindings = db.bindings.filter(
    (b) => !idSet.has(b.interactiveCardId) && !idSet.has(b.targetCardId),
  );

  return { ...db, cards: keptCards, viewItems, views, bindings };
}

/** 清空回收站中全部已软删除卡片。 */
export function purgeTrashedCards(db: CrystalDb): CrystalDb {
  const trashedIds = db.cards.filter((c) => c.triageStatus === 'trashed').map((c) => c.id);
  return removeCardsBatch(db, trashedIds);
}

/** 批量从视图卸载多个视图项（单次 O(N) 同步清理关联白板连线）。 */
export function unmountViewItemsBatch(db: CrystalDb, itemIds: readonly string[]): CrystalDb {
  if (itemIds.length === 0) return db;
  const idSet = new Set(itemIds);
  const removedCardItemIds = new Set<string>();
  const keptViewItems = db.viewItems.filter((item) => {
    if (isViewCardItem(item) && idSet.has(item.id)) {
      removedCardItemIds.add(item.id);
      return false;
    }
    return true;
  });
  if (removedCardItemIds.size === 0) return db;

  const timestamp = now();
  const views = db.views.map((view) => {
    const edges = viewEdges(view);
    if (edges.length === 0) return view;
    const kept = edges.filter(
      (edge) => !removedCardItemIds.has(edge.fromItemId) && !removedCardItemIds.has(edge.toItemId),
    );
    if (kept.length === edges.length) return view;
    return { ...view, config: { ...(view.config ?? {}), edges: kept }, updatedAt: timestamp };
  });

  return { ...db, viewItems: keptViewItems, views };
}
