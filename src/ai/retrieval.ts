/**
 * 本地优先中文混合检索引擎（L1 BM25 + Bigram + 标签/库/文件夹加权）。
 *
 * 特点：
 * - 零服务端、零外置模型体积、完全离线可用；
 * - 兼顾中文语义片段（二元字词 Bigram + 单字回退）与英文/数字词元；
 * - 严格尊重用户可见的作用域（已选卡片 / 当前库 / 全库），绝不越界偷读。
 */

import {
  UNCATEGORIZED_LIB_ID,
  cardLabel,
  isNoteCard,
  isTodoColumn,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  viewColumns,
  viewEdges,
  type Card,
  type CrystalDb,
  type WorkspaceView,
} from '@/domain/types';
import {
  selectCardTags,
  selectFolderDescendantIds,
  selectTagCounts,
  selectUntaggedCardCount,
} from '@/domain/selectors';
import { getDbIndex } from '@/domain/dbIndex';
import { searchIndexedCards, tokenizeSearchText } from '@/domain/searchIndex';

export type AiScopeKind = 'current' | 'selected' | 'vault' | 'all';

export interface AiWorkspaceContext {
  activeTab: 'cards' | 'views' | 'me';
  currentLibraryId: string;
  currentFolderId: string | null;
  currentViewId: string | null;
  selectedCardIds: string[];
  openEditorCardId: string | null;
  /** P1-3：当前 PDF 视图正在阅读的页码（1-based） */
  activePdfPage?: number | null;
  /** P1-3：当前 PDF 视图的纯文本分页索引（按页 0-based 存储） */
  pdfPages?: readonly string[] | null;
}

export interface RetrievedCardHit {
  card: Card;
  score: number;
  title: string;
  snippet: string;
  libraryTitle: string;
  folderTitle: string | null;
  tags: string[];
}

/** 中英文混合分词：委托给共享倒排索引分词器。 */
export function tokenizeForSearch(text: string): string[] {
  return tokenizeSearchText(text);
}

function cardBodyText(card: Card): string {
  if (isNoteCard(card)) return card.payload.text || '';
  const items = card.payload.customConfig?.items?.map((i) => i.name).join(' ') ?? '';
  return `${card.payload.title} ${card.payload.prompt ?? ''} ${items}`.trim();
}

export function cardFullMarkdown(card: Card): string {
  if (isNoteCard(card)) {
    return (card.payload.md || card.payload.text || '').trim();
  }
  const items = card.payload.customConfig?.items ?? [];
  const itemLines = items.map((i) => `- ${i.name}（收益 ${i.scoreA} / 成本 ${i.scoreB}）`).join('\n');
  return `# ${card.payload.title}\n类型：交互卡（${card.payload.widgetType}）\n${itemLines}`.trim();
}

function makeSnippet(card: Card, query: string, maxLen = 140): string {
  const text = cardBodyText(card).replace(/\s+/g, ' ').trim();
  if (text.length <= maxLen) return text;
  const q = query.trim().toLowerCase();
  if (q) {
    const terms = q.split(/\s+/).filter((t) => t.length >= 2);
    for (const term of terms) {
      const idx = text.toLowerCase().indexOf(term);
      if (idx >= 0) {
        const start = Math.max(0, idx - 32);
        const slice = text.slice(start, start + maxLen);
        return `${start > 0 ? '…' : ''}${slice}${start + maxLen < text.length ? '…' : ''}`;
      }
    }
  }
  return `${text.slice(0, maxLen)}…`;
}

export function getCardsInScope(
  db: CrystalDb,
  scope: AiScopeKind,
  context: AiWorkspaceContext,
): Card[] {
  const active = db.cards.filter((card) => card.triageStatus !== 'trashed');
  if (scope === 'current') {
    if (!context.openEditorCardId) return [];
    const open = active.find((card) => card.id === context.openEditorCardId);
    return open ? [open] : [];
  }
  if (scope === 'selected') {
    if (context.selectedCardIds.length === 0) return [];
    const idSet = new Set(context.selectedCardIds);
    return active.filter((card) => idSet.has(card.id));
  }
  if (scope === 'vault') {
    const allowedFolders =
      context.activeTab === 'cards' && context.currentFolderId
        ? new Set([
            context.currentFolderId,
            ...selectFolderDescendantIds(db, context.currentLibraryId, context.currentFolderId),
          ])
        : null;
    return active.filter((card) => {
      if (card.libraryId !== context.currentLibraryId) return false;
      if (allowedFolders) {
        return Boolean(card.folderId && allowedFolders.has(card.folderId));
      }
      return true;
    });
  }
  return active;
}

export interface SearchCardsOptions {
  scope: AiScopeKind;
  context: AiWorkspaceContext;
  libraryId?: string;
  folderId?: string;
  tag?: string;
  limit?: number;
}

export function searchWorkspaceCards(
  db: CrystalDb,
  query: string,
  options: SearchCardsOptions,
): RetrievedCardHit[] {
  const limit = Math.min(20, Math.max(1, options.limit ?? 8));
  const idx = getDbIndex(db);
  const candidates = getCardsInScope(db, options.scope, options.context);
  const queryTrimmed = query.trim();

  // 空查询时按最近编辑时间返回
  if (!queryTrimmed) {
    let filtered = candidates;
    if (options.libraryId) filtered = filtered.filter((card) => card.libraryId === options.libraryId);
    if (options.folderId) filtered = filtered.filter((card) => card.folderId === options.folderId);
    if (options.tag) {
      const targetTag = options.tag.replace(/^#/, '').toLowerCase();
      filtered = filtered.filter((card) =>
        selectCardTags(card).some((t) => t.toLowerCase() === targetTag),
      );
    }
    return [...filtered]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((card) => buildHit(card, 1, '', idx.librariesById));
  }

  // 作用域为 'all' 时直接命中全局倒排表；其它窄作用域传 allowedCardIds 严格隔离
  const allowedCardIds =
    options.scope === 'all' ? null : new Set(candidates.map((card) => card.id));

  const hits = searchIndexedCards(db, queryTrimmed, {
    allowedCardIds,
    libraryId: options.libraryId ?? null,
    folderId: options.folderId ?? null,
    tag: options.tag ?? null,
    limit,
    allowSubstringFallback: false,
  });

  return hits.map((hit) => {
    const card = hit.record.card;
    const lib = idx.librariesById.get(card.libraryId);
    const folder = lib?.folders?.find((f) => f.id === card.folderId);
    return {
      card,
      score: hit.score,
      title: hit.record.title,
      snippet: hit.snippet,
      libraryTitle: lib?.title ?? '未归类',
      folderTitle: folder?.title ?? null,
      tags: hit.record.tags,
    };
  });
}

function buildHit(
  card: Card,
  score: number,
  query: string,
  libMap: Map<string, CrystalDb['libraries'][number]>,
): RetrievedCardHit {
  const lib = libMap.get(card.libraryId);
  const folder = lib?.folders?.find((f) => f.id === card.folderId);
  return {
    card,
    score,
    title: cardLabel(card),
    snippet: makeSnippet(card, query),
    libraryTitle: lib?.title ?? '未归类',
    folderTitle: folder?.title ?? null,
    tags: selectCardTags(card),
  };
}

// ---------------------------------------------------------------------------
// 轻量级工作台结构目录（极少 Token，让 AI 瞬间拥有完整空间感）
// ---------------------------------------------------------------------------

function summarizeView(db: CrystalDb, view: WorkspaceView): string {
  const idx = getDbIndex(db);
  const cardCount = idx.viewCardsByView.get(view.id)?.length ?? 0;
  if (view.viewType === 'board') {
    const sections = (idx.viewSectionsByView.get(view.id) ?? [])
      .map((s) => `${s.title}(id=${s.id})`)
      .slice(0, 8);
    const edgeCount = viewEdges(view).length;
    return `白板「${view.title}」(id=${view.id}, ${cardCount}卡${edgeCount ? `, ${edgeCount}连线` : ''}${
      sections.length ? `, 分区: ${sections.join('/')}` : ''
    })`;
  }
  if (view.viewType === 'mindmap') {
    const nodes = (idx.viewNodesByView.get(view.id) ?? [])
      .map((n) => `${n.title}(id=${n.id})`)
      .slice(0, 10);
    return `导图「${view.title}」(id=${view.id}, ${cardCount}卡${
      nodes.length ? `, 分支: ${nodes.join('/')}` : ''
    })`;
  }
  if (view.viewType === 'pdf') {
    return `PDF「${view.title}」(id=${view.id}, ${cardCount}条摘录, ${view.config?.pdf?.pageCount ?? 1}页)`;
  }
  const cols = viewColumns(view).map((col) => (isTodoColumn(view, col) ? `${col}[待办]` : col));
  return `看板「${view.title}」(id=${view.id}, ${cardCount}卡, 列: ${cols.join('/')})`;
}

/** 供 AI 工具 `inspect_view` 精细查看任意视图的分区 / 分支 / 列 / 已挂载卡片 / 同库未挂载卡片。 */
export function inspectViewDetails(db: CrystalDb, viewId: string): Record<string, unknown> | null {
  const idx = getDbIndex(db);
  const view = idx.viewsById.get(viewId);
  if (!view) return null;
  const lib = idx.librariesById.get(view.libraryId);
  const cardMap = idx.cardsById;
  const items = idx.viewItemsByView.get(view.id) ?? [];
  const cardItems = idx.viewCardsByView.get(view.id) ?? [];
  const mountedCardIds = new Set(cardItems.map((i) => i.cardId));

  const unmountedLibraryCards = (idx.cardsByLibrary.get(view.libraryId) ?? [])
    .filter((c) => !mountedCardIds.has(c.id))
    .slice(0, 15)
    .map((c) => ({ id: c.id, title: cardLabel(c), cardType: c.cardType }));

  const base = {
    viewId: view.id,
    title: view.title,
    viewType: view.viewType,
    libraryId: view.libraryId,
    libraryTitle: lib?.title ?? '未归类',
    mountedCardCount: cardItems.length,
    unmountedLibraryCards,
  };

  if (view.viewType === 'board') {
    const sections = items.filter(isViewSectionItem);
    const sectionMap = new Map(sections.map((s) => [s.id, s]));
    const itemToCard = new Map(cardItems.map((ci) => [ci.id, ci.cardId]));
    return {
      ...base,
      sections: sections.map((s) => ({
        id: s.id,
        title: s.title,
        color: s.color ?? 'slate',
        cardIds: cardItems.filter((ci) => ci.parentItemId === s.id).map((ci) => ci.cardId),
      })),
      ungroupedCards: cardItems
        .filter((ci) => !ci.parentItemId || !sectionMap.has(ci.parentItemId))
        .map((ci) => {
          const card = cardMap.get(ci.cardId);
          return { cardId: ci.cardId, title: card ? cardLabel(card) : ci.cardId };
        }),
      mountedCards: cardItems.map((ci) => {
        const card = cardMap.get(ci.cardId);
        const sec = ci.parentItemId ? sectionMap.get(ci.parentItemId) : undefined;
        return {
          cardId: ci.cardId,
          title: card ? cardLabel(card) : ci.cardId,
          sectionId: sec?.id ?? null,
          sectionTitle: sec?.title ?? null,
        };
      }),
      edges: viewEdges(view).map((e) => {
        const fromCardId = itemToCard.get(e.fromItemId) ?? '';
        const toCardId = itemToCard.get(e.toItemId) ?? '';
        return {
          id: e.id,
          fromCardId,
          toCardId,
          label: e.label ?? '',
        };
      }),
    };
  }

  if (view.viewType === 'mindmap') {
    const nodes = items.filter(isViewNodeItem);
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const root = nodes.find((n) => n.parentItemId === null);
    return {
      ...base,
      rootNodeId: root?.id ?? null,
      nodes: nodes.map((n) => ({
        id: n.id,
        title: n.title,
        parentItemId: n.parentItemId,
        cardIds: cardItems.filter((ci) => ci.parentItemId === n.id).map((ci) => ci.cardId),
      })),
      mountedCards: cardItems.map((ci) => {
        const card = cardMap.get(ci.cardId);
        const node = ci.parentItemId ? nodeMap.get(ci.parentItemId) : undefined;
        return {
          cardId: ci.cardId,
          title: card ? cardLabel(card) : ci.cardId,
          nodeId: node?.id ?? null,
          nodeTitle: node?.title ?? null,
        };
      }),
    };
  }

  if (view.viewType === 'pdf') {
    const pdfCfg = view.config?.pdf;
    return {
      ...base,
      pdf: {
        fileName: pdfCfg?.fileName ?? view.title,
        pageCount: pdfCfg?.pageCount ?? 0,
        assetId: pdfCfg?.assetId ?? null,
      },
      mountedCards: cardItems.map((ci) => {
        const card = cardMap.get(ci.cardId);
        return {
          cardId: ci.cardId,
          title: card ? cardLabel(card) : ci.cardId,
          page: typeof ci.page === 'number' ? ci.page : null,
        };
      }),
    };
  }

  const cols = viewColumns(view);
  return {
    ...base,
    columns: cols.map((col) => ({
      columnKey: col,
      isTodo: isTodoColumn(view, col),
      cards: cardItems
        .filter((ci) => (ci.columnKey && cols.includes(ci.columnKey) ? ci.columnKey : cols[0]) === col)
        .map((ci) => {
          const card = cardMap.get(ci.cardId);
          return {
            cardId: ci.cardId,
            title: card ? cardLabel(card) : ci.cardId,
            done: typeof ci.doneAt === 'number',
          };
        }),
    })),
  };
}

export function buildWorkspaceStructureText(
  db: CrystalDb,
  context: AiWorkspaceContext,
  scope: AiScopeKind,
): string {
  const idx = getDbIndex(db);
  const activeCards = idx.visibleCards;
  // 严格遵守作用域隐私边界：narrow scope（current / selected / vault）仅暴露当前上下文库目录，不泄漏其它库的标题与结构
  const scopedLibs =
    scope === 'all'
      ? idx.sortedLibraries
      : idx.sortedLibraries.filter((lib) => lib.id === context.currentLibraryId);

  const libLines = scopedLibs.map((lib) => {
    const count = idx.cardsByLibrary.get(lib.id)?.length ?? 0;
    const folders = (lib.folders ?? []).map((f) => `${f.title}(id=${f.id})`).join('、');
    const views = (idx.viewsByLibrary.get(lib.id) ?? [])
      .map((v) => summarizeView(db, v))
      .join('；');
    const sysTag = lib.id === UNCATEGORIZED_LIB_ID ? '[收集箱]' : '';
    return `- ${lib.icon} ${lib.title}${sysTag} (id=${lib.id}, ${count}张卡)${
      folders ? ` | 文件夹: ${folders}` : ''
    }${views ? ` | 视图: ${views}` : ''}`;
  });

  const currentLib = idx.librariesById.get(context.currentLibraryId);
  const currentFolder = currentLib?.folders?.find((f) => f.id === context.currentFolderId);
  const currentView = context.currentViewId ? idx.viewsById.get(context.currentViewId) : undefined;
  const openEditorCard = context.openEditorCardId
    ? idx.cardsById.get(context.openEditorCardId)
    : undefined;

  const locationParts = [
    `当前主库：${currentLib ? `${currentLib.title} (id=${currentLib.id})` : '未归类'}`,
    currentFolder ? `当前文件夹：${currentFolder.title} (id=${currentFolder.id})` : null,
    currentView ? `当前打开视图：${summarizeView(db, currentView)}` : null,
    openEditorCard && openEditorCard.triageStatus !== 'trashed'
      ? `正在编辑卡片：「${cardLabel(openEditorCard)}」(id=${openEditorCard.id})`
      : null,
    context.selectedCardIds.length > 0 ? `已框选卡片数：${context.selectedCardIds.length}` : null,
    `当前检索作用域：${
      scope === 'current'
        ? '当前编辑卡片'
        : scope === 'selected'
          ? '仅已选卡片'
          : scope === 'vault'
            ? '当前库'
            : '全库'
    }`,
  ].filter(Boolean);

  const scopeLibraryId = scope === 'all' ? null : context.currentLibraryId;
  const scopedTags = selectTagCounts(db, { libraryId: scopeLibraryId });
  const untaggedCount = selectUntaggedCardCount(db, { libraryId: scopeLibraryId });
  const tagBlock =
    scopedTags.length > 0
      ? `\n\n【标签体系（共 ${scopedTags.length} 个标签，${untaggedCount} 张无标签卡）】\n` +
        scopedTags
          .slice(0, 24)
          .map((t) => `#${t.tag}(${t.count})`)
          .join(' · ')
      : `\n\n【标签体系】暂无标签（${untaggedCount} 张无标签卡）`;

  const scopedCount =
    scope === 'all' ? activeCards.length : (idx.cardsByLibrary.get(context.currentLibraryId)?.length ?? 0);

  return `【当前位置】\n${locationParts.join(' · ')}\n\n【主库与视图目录（当前可见 ${scopedCount} 张卡片）】\n${libLines.join('\n')}${tagBlock}`;
}
