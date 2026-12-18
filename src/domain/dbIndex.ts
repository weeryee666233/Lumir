/**
 * 不可变 CrystalDb 的惰性 O(1) 索引层（WeakMap 自动回收，零内存泄漏，不破坏纯函数契约）。
 *
 * 设计要点：
 * - 单实体级缓存（WeakMap<Card, ...> / WeakMap<RichDoc, ...>）跨快照持久化：
 *   10,000 张卡片的库里修改 1 张卡，仅重新解析这 1 张卡的标签 / 块引用 / 统计，其余 9,999 张 O(1) 复用；
 * - 库级缓存（WeakMap<CrystalDb, DbIndex>）按需惰性构建，并带轻量长度/引用指纹校验，
 *   即使在单元测试中出现就地 push 也能安全自愈，绝不返回陈旧结果。
 */

import { collectDocTags } from './richdoc';
import { sortByOrder } from './order';
import {
  isNoteCard,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  type Card,
  type CardBinding,
  type CrystalDb,
  type Library,
  type NoteCard,
  type RichDoc,
  type ViewCardItem,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type WorkspaceView,
} from './types';

// ---------------------------------------------------------------------------
// 单实体级 WeakMap 缓存（跨 CrystalDb 快照复用）
// ---------------------------------------------------------------------------

export interface ExtractedCardRef {
  cardId: string;
  kind: 'inline' | 'embed';
  context: string;
  blockId?: string;
  anchorLabel?: string;
  scope?: 'card' | 'section' | 'block';
}

const docCardRefsCache = new WeakMap<RichDoc, ExtractedCardRef[]>();

/** 检查一段 inline 数组是否真的包含 cardLink，避免无引用段落反复拼接摘要字符串。 */
function inlinesContainCardLink(inlines: readonly unknown[]): boolean {
  for (const item of inlines) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { type?: string; content?: unknown };
    if (rec.type === 'cardLink') return true;
    if (Array.isArray(rec.content) && inlinesContainCardLink(rec.content)) return true;
  }
  return false;
}

/** 从单份富文本文档提取全部卡片引用（带 WeakMap<RichDoc> 缓存 + 无引用快速跳过）。 */
export function extractDocCardRefsCached(doc: NoteCard['payload']['doc']): ExtractedCardRef[] {
  const cached = docCardRefsCache.get(doc);
  if (cached) return cached;

  const refs: ExtractedCardRef[] = [];
  const walkInlines = (inlines: unknown, blockText: string) => {
    if (!Array.isArray(inlines)) return;
    for (const item of inlines) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { type?: string; props?: Record<string, unknown>; content?: unknown };
      if (rec.type === 'cardLink') {
        const targetId = typeof rec.props?.cardId === 'string' ? rec.props.cardId.trim() : '';
        const blockId = typeof rec.props?.blockId === 'string' ? rec.props.blockId.trim() : '';
        const anchorLabel = typeof rec.props?.anchorLabel === 'string' ? rec.props.anchorLabel.trim() : '';
        const rawScope = rec.props?.scope;
        const scope = rawScope === 'section' || rawScope === 'block' ? rawScope : undefined;
        if (targetId) {
          refs.push({
            cardId: targetId,
            kind: 'inline',
            context: blockText,
            ...(blockId ? { blockId } : {}),
            ...(anchorLabel ? { anchorLabel } : {}),
            ...(scope ? { scope } : {}),
          });
        }
      } else if (Array.isArray(rec.content)) {
        walkInlines(rec.content, blockText);
      }
    }
  };

  const walkBlocks = (
    blocks: readonly { type: string; props?: Record<string, unknown>; content?: unknown; children?: readonly unknown[] }[],
  ) => {
    for (const block of blocks) {
      if (block.type === 'cardEmbed') {
        const targetId = typeof block.props?.cardId === 'string' ? block.props.cardId.trim() : '';
        const label = typeof block.props?.label === 'string' ? block.props.label.trim() : '';
        const blockId = typeof block.props?.blockId === 'string' ? block.props.blockId.trim() : '';
        const anchorLabel = typeof block.props?.anchorLabel === 'string' ? block.props.anchorLabel.trim() : '';
        const rawScope = block.props?.scope;
        const scope = rawScope === 'section' || rawScope === 'block' ? rawScope : undefined;
        if (targetId) {
          const displayLabel = anchorLabel ? `${label || targetId} › ${anchorLabel}` : label;
          refs.push({
            cardId: targetId,
            kind: 'embed',
            context: blockId || anchorLabel
              ? (displayLabel ? `局部内嵌「${displayLabel}」` : '局部内嵌引用')
              : (label ? `全文内嵌「${label}」` : '全文内嵌引用'),
            ...(blockId ? { blockId } : {}),
            ...(anchorLabel ? { anchorLabel } : {}),
            ...(scope ? { scope } : {}),
          });
        }
      } else if (Array.isArray(block.content) && inlinesContainCardLink(block.content)) {
        const snippet = block.content
          .map((item) => {
            if (!item || typeof item !== 'object') return '';
            const rec = item as { type?: string; text?: string; props?: Record<string, unknown> };
            if (rec.type === 'cardLink') {
              const lbl = String(rec.props?.label || '');
              const anc = typeof rec.props?.anchorLabel === 'string' && rec.props.anchorLabel.trim()
                ? `#${rec.props.anchorLabel.trim()}`
                : '';
              return `[[${lbl}${anc}]]`;
            }
            return typeof rec.text === 'string' ? rec.text : '';
          })
          .join('')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        walkInlines(block.content, snippet);
      }
      if (Array.isArray(block.children) && block.children.length > 0) {
        walkBlocks(block.children as typeof blocks);
      }
    }
  };

  if (doc?.blocks?.length) {
    walkBlocks(doc.blocks);
  }
  docCardRefsCache.set(doc, refs);
  return refs;
}

const cardTagsCache = new WeakMap<Card, { doc: unknown; text: string; tags: string[] }>();

export function getCachedCardTags(card: Card, extractor: (text: string) => string[]): string[] {
  const doc = isNoteCard(card) ? card.payload.doc : undefined;
  const text = isNoteCard(card) ? (card.payload.text ?? '') : (card.payload.title ?? '');
  const cached = cardTagsCache.get(card);
  if (cached && cached.doc === doc && cached.text === text) return cached.tags;
  const tags = doc && Array.isArray(doc.blocks) ? Array.from(collectDocTags(doc)) : extractor(text);
  cardTagsCache.set(card, { doc, text, tags });
  return tags;
}

// ---------------------------------------------------------------------------
// 数据库快照级惰性索引
// ---------------------------------------------------------------------------

export interface IndexedBacklinkEntry {
  sourceCard: Card;
  sourceLibraryTitle: string;
  kind: 'inline' | 'embed';
  context: string;
}

export interface DbIndex {
  // 指纹，防止测试代码原地 mutate 数组导致命中旧索引
  readonly _fp: {
    libraries: readonly Library[];
    librariesLen: number;
    views: readonly WorkspaceView[];
    viewsLen: number;
    viewItems: readonly ViewItem[];
    viewItemsLen: number;
    cards: readonly Card[];
    cardsLen: number;
    bindings: readonly CardBinding[];
    bindingsLen: number;
  };

  readonly librariesById: Map<string, Library>;
  readonly sortedLibraries: Library[];
  readonly userLibraries: Library[];
  readonly viewsById: Map<string, WorkspaceView>;
  readonly sortedViews: WorkspaceView[];
  readonly viewsByLibrary: Map<string, WorkspaceView[]>;
  readonly viewsByFolderKey: Map<string, WorkspaceView[]>;
  readonly rootViewsByLibrary: Map<string, WorkspaceView[]>;
  readonly viewItemsById: Map<string, ViewItem>;
  readonly viewItemsByView: Map<string, ViewItem[]>;
  readonly viewCardsByView: Map<string, ViewCardItem[]>;
  readonly viewNodesByView: Map<string, ViewNodeItem[]>;
  readonly viewSectionsByView: Map<string, ViewSectionItem[]>;
  readonly viewCardsByCardId: Map<string, ViewCardItem[]>;
  readonly viewCardByViewAndCard: Map<string, ViewCardItem>;
  readonly nodesById: Map<string, ViewNodeItem>;
  readonly sectionsById: Map<string, ViewSectionItem>;
  readonly cardsById: Map<string, Card>;
  readonly visibleCards: Card[];
  readonly trashedCards: Card[];
  readonly cardsByLibrary: Map<string, Card[]>;
  readonly cardsByFolderKey: Map<string, Card[]>;
  readonly unfiledCardsByLibrary: Map<string, Card[]>;
  readonly bindingsByInteractiveId: Map<string, CardBinding>;
  readonly bindingsByCardId: Map<string, CardBinding[]>;

  getBacklinksMap(): Map<string, IndexedBacklinkEntry[]>;
  getTagCountsAll(extractor: (text: string) => string[]): Array<{ tag: string; count: number }>;
  getUntaggedCountAll(extractor: (text: string) => string[]): number;
}

const dbIndexCache = new WeakMap<CrystalDb, DbIndex>();

function matchesFingerprint(db: CrystalDb, idx: DbIndex): boolean {
  const fp = idx._fp;
  return (
    fp.libraries === db.libraries &&
    fp.librariesLen === db.libraries.length &&
    fp.views === db.views &&
    fp.viewsLen === db.views.length &&
    fp.viewItems === db.viewItems &&
    fp.viewItemsLen === db.viewItems.length &&
    fp.cards === db.cards &&
    fp.cardsLen === db.cards.length &&
    fp.bindings === db.bindings &&
    fp.bindingsLen === db.bindings.length
  );
}

export function getDbIndex(db: CrystalDb): DbIndex {
  const cached = dbIndexCache.get(db);
  if (cached && matchesFingerprint(db, cached)) {
    return cached;
  }

  const librariesById = new Map<string, Library>();
  for (const lib of db.libraries) {
    librariesById.set(lib.id, lib);
  }
  const sortedLibraries = sortByOrder(db.libraries);
  const userLibraries = sortedLibraries.filter((lib) => !lib.isSystem);

  const viewsById = new Map<string, WorkspaceView>();
  const sortedViews = sortByOrder(db.views);
  const viewsByLibrary = new Map<string, WorkspaceView[]>();
  const viewsByFolderKey = new Map<string, WorkspaceView[]>();
  const rootViewsByLibrary = new Map<string, WorkspaceView[]>();
  for (const view of sortedViews) {
    viewsById.set(view.id, view);
    const bucket = viewsByLibrary.get(view.libraryId);
    if (bucket) bucket.push(view);
    else viewsByLibrary.set(view.libraryId, [view]);

    if (view.folderId) {
      const fKey = `${view.libraryId}\0${view.folderId}`;
      const fBucket = viewsByFolderKey.get(fKey);
      if (fBucket) fBucket.push(view);
      else viewsByFolderKey.set(fKey, [view]);
    } else {
      const rBucket = rootViewsByLibrary.get(view.libraryId);
      if (rBucket) rBucket.push(view);
      else rootViewsByLibrary.set(view.libraryId, [view]);
    }
  }

  const cardsById = new Map<string, Card>();
  const visibleCards: Card[] = [];
  const trashedCards: Card[] = [];
  const cardsByLibrary = new Map<string, Card[]>();
  const cardsByFolderKey = new Map<string, Card[]>();
  const unfiledCardsByLibrary = new Map<string, Card[]>();

  for (const card of db.cards) {
    cardsById.set(card.id, card);
    if (card.triageStatus === 'trashed') {
      trashedCards.push(card);
      continue;
    }
    visibleCards.push(card);
    const libBucket = cardsByLibrary.get(card.libraryId);
    if (libBucket) libBucket.push(card);
    else cardsByLibrary.set(card.libraryId, [card]);

    if (card.folderId) {
      const fKey = `${card.libraryId}\0${card.folderId}`;
      const fBucket = cardsByFolderKey.get(fKey);
      if (fBucket) fBucket.push(card);
      else cardsByFolderKey.set(fKey, [card]);
    } else {
      const uBucket = unfiledCardsByLibrary.get(card.libraryId);
      if (uBucket) uBucket.push(card);
      else unfiledCardsByLibrary.set(card.libraryId, [card]);
    }
  }

  const viewItemsById = new Map<string, ViewItem>();
  const rawItemsByView = new Map<string, ViewItem[]>();
  const viewCardsByCardId = new Map<string, ViewCardItem[]>();
  const viewCardByViewAndCard = new Map<string, ViewCardItem>();
  const nodesById = new Map<string, ViewNodeItem>();
  const sectionsById = new Map<string, ViewSectionItem>();

  for (const item of db.viewItems) {
    viewItemsById.set(item.id, item);
    const vBucket = rawItemsByView.get(item.viewId);
    if (vBucket) vBucket.push(item);
    else rawItemsByView.set(item.viewId, [item]);

    if (isViewCardItem(item)) {
      const cBucket = viewCardsByCardId.get(item.cardId);
      if (cBucket) cBucket.push(item);
      else viewCardsByCardId.set(item.cardId, [item]);
      const vcKey = `${item.viewId}\0${item.cardId}`;
      if (!viewCardByViewAndCard.has(vcKey)) {
        viewCardByViewAndCard.set(vcKey, item);
      }
    } else if (isViewNodeItem(item)) {
      nodesById.set(item.id, item);
    } else if (isViewSectionItem(item)) {
      sectionsById.set(item.id, item);
    }
  }

  const viewItemsByView = new Map<string, ViewItem[]>();
  const viewCardsByView = new Map<string, ViewCardItem[]>();
  const viewNodesByView = new Map<string, ViewNodeItem[]>();
  const viewSectionsByView = new Map<string, ViewSectionItem[]>();

  for (const [viewId, items] of rawItemsByView) {
    const sorted = sortByOrder(items);
    viewItemsByView.set(viewId, sorted);
    const cards: ViewCardItem[] = [];
    const nodes: ViewNodeItem[] = [];
    const sections: ViewSectionItem[] = [];
    for (const item of sorted) {
      if (isViewCardItem(item)) cards.push(item);
      else if (isViewNodeItem(item)) nodes.push(item);
      else if (isViewSectionItem(item)) sections.push(item);
    }
    if (cards.length > 0) viewCardsByView.set(viewId, cards);
    if (nodes.length > 0) viewNodesByView.set(viewId, nodes);
    if (sections.length > 0) viewSectionsByView.set(viewId, sections);
  }

  const bindingsByInteractiveId = new Map<string, CardBinding>();
  const bindingsByCardId = new Map<string, CardBinding[]>();
  for (const binding of db.bindings) {
    if (!bindingsByInteractiveId.has(binding.interactiveCardId)) {
      bindingsByInteractiveId.set(binding.interactiveCardId, binding);
    }
    const tBucket = bindingsByCardId.get(binding.targetCardId);
    if (tBucket) tBucket.push(binding);
    else bindingsByCardId.set(binding.targetCardId, [binding]);

    if (binding.interactiveCardId !== binding.targetCardId) {
      const iBucket = bindingsByCardId.get(binding.interactiveCardId);
      if (iBucket) iBucket.push(binding);
      else bindingsByCardId.set(binding.interactiveCardId, [binding]);
    }
  }

  // 惰性反链索引：仅在第一次查询反链时构建，且每张卡复用 WeakMap<RichDoc>
  let backlinksMap: Map<string, IndexedBacklinkEntry[]> | null = null;
  const getBacklinksMap = (): Map<string, IndexedBacklinkEntry[]> => {
    if (backlinksMap) return backlinksMap;
    backlinksMap = new Map();
    for (const card of visibleCards) {
      if (!isNoteCard(card)) continue;
      const refs = extractDocCardRefsCached(card.payload.doc);
      if (refs.length === 0) continue;

      // 按目标 cardId 合并同源卡的多次引用（优先保留 embed）
      const perTarget = new Map<string, ExtractedCardRef>();
      for (const ref of refs) {
        if (ref.cardId === card.id) continue;
        const existing = perTarget.get(ref.cardId);
        if (!existing || (existing.kind !== 'embed' && ref.kind === 'embed')) {
          perTarget.set(ref.cardId, ref);
        }
      }
      const libTitle = librariesById.get(card.libraryId)?.title ?? '未归类';
      for (const [targetId, preferred] of perTarget) {
        const bucket = backlinksMap.get(targetId);
        const entry: IndexedBacklinkEntry = {
          sourceCard: card,
          sourceLibraryTitle: libTitle,
          kind: preferred.kind,
          context: preferred.context,
        };
        if (bucket) bucket.push(entry);
        else backlinksMap.set(targetId, [entry]);
      }
    }
    for (const bucket of backlinksMap.values()) {
      bucket.sort((a, b) => b.sourceCard.updatedAt - a.sourceCard.updatedAt);
    }
    return backlinksMap;
  };

  let tagCountsAllCache: Array<{ tag: string; count: number }> | null = null;
  let untaggedCountAllCache: number | null = null;

  const ensureTagStats = (extractor: (text: string) => string[]) => {
    if (tagCountsAllCache !== null && untaggedCountAllCache !== null) return;
    const counts = new Map<string, number>();
    let untagged = 0;
    for (const card of visibleCards) {
      const tags = getCachedCardTags(card, extractor);
      if (tags.length === 0) {
        untagged += 1;
        continue;
      }
      for (const tag of tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    tagCountsAllCache = [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));
    untaggedCountAllCache = untagged;
  };

  const index: DbIndex = {
    _fp: {
      libraries: db.libraries,
      librariesLen: db.libraries.length,
      views: db.views,
      viewsLen: db.views.length,
      viewItems: db.viewItems,
      viewItemsLen: db.viewItems.length,
      cards: db.cards,
      cardsLen: db.cards.length,
      bindings: db.bindings,
      bindingsLen: db.bindings.length,
    },
    librariesById,
    sortedLibraries,
    userLibraries,
    viewsById,
    sortedViews,
    viewsByLibrary,
    viewsByFolderKey,
    rootViewsByLibrary,
    viewItemsById,
    viewItemsByView,
    viewCardsByView,
    viewNodesByView,
    viewSectionsByView,
    viewCardsByCardId,
    viewCardByViewAndCard,
    nodesById,
    sectionsById,
    cardsById,
    visibleCards,
    trashedCards,
    cardsByLibrary,
    cardsByFolderKey,
    unfiledCardsByLibrary,
    bindingsByInteractiveId,
    bindingsByCardId,
    getBacklinksMap,
    getTagCountsAll(extractor) {
      ensureTagStats(extractor);
      return tagCountsAllCache!;
    },
    getUntaggedCountAll(extractor) {
      ensureTagStats(extractor);
      return untaggedCountAllCache!;
    },
  };

  dbIndexCache.set(db, index);
  return index;
}
