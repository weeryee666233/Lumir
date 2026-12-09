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
import { selectCardTags, selectTagCounts, selectUntaggedCardCount } from '@/domain/selectors';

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

const CJK_RE = /[\u4e00-\u9fff]/;

/** 中英文混合分词：英文/数字按词，中文产出二元词（Bigram）+ 少量单字用于短查询。 */
export function tokenizeForSearch(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];

  // 英文、数字、#标签词元
  const latinMatches = lower.match(/[a-z0-9_+#-]{2,}/g);
  if (latinMatches) {
    for (const token of latinMatches) tokens.push(token);
  }

  // 连续中文段：切 Bigram；长度为 1 时保留单字
  const cjkSegments = lower.match(/[\u4e00-\u9fff]+/g);
  if (cjkSegments) {
    for (const seg of cjkSegments) {
      if (seg.length === 1) {
        tokens.push(seg);
      } else {
        for (let i = 0; i < seg.length - 1; i += 1) {
          tokens.push(seg.slice(i, i + 2));
        }
        // 短词也保留单字提升容错
        if (seg.length <= 4) {
          for (const ch of seg) tokens.push(ch);
        }
      }
    }
  }

  return tokens;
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
  if (scope === 'current' && context.openEditorCardId) {
    const open = active.find((card) => card.id === context.openEditorCardId);
    if (open) return [open];
  }
  if (scope === 'selected' && context.selectedCardIds.length > 0) {
    const idSet = new Set(context.selectedCardIds);
    return active.filter((card) => idSet.has(card.id));
  }
  if (scope === 'vault') {
    return active.filter((card) => {
      if (card.libraryId !== context.currentLibraryId) return false;
      if (context.activeTab === 'cards' && context.currentFolderId) {
        return card.folderId === context.currentFolderId;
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
  let candidates = getCardsInScope(db, options.scope, options.context);

  if (options.libraryId) {
    candidates = candidates.filter((card) => card.libraryId === options.libraryId);
  }
  if (options.folderId) {
    candidates = candidates.filter((card) => card.folderId === options.folderId);
  }
  if (options.tag) {
    const targetTag = options.tag.replace(/^#/, '').toLowerCase();
    candidates = candidates.filter((card) =>
      selectCardTags(card).some((t) => t.toLowerCase() === targetTag),
    );
  }

  const libMap = new Map(db.libraries.map((lib) => [lib.id, lib]));
  const queryTrimmed = query.trim();
  const queryLower = queryTrimmed.toLowerCase();
  const queryTags = Array.from(queryTrimmed.matchAll(/#([\p{L}\p{N}_-]{1,24})/gu)).map((m) =>
    m[1].toLowerCase(),
  );
  const queryTokens = Array.from(new Set(tokenizeForSearch(queryTrimmed)));

  // 空查询时按最近编辑时间返回
  if (!queryTrimmed) {
    return [...candidates]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((card) => buildHit(card, 1, '', libMap));
  }

  // 计算简化 BM25 IDF
  const docCount = Math.max(1, candidates.length);
  const df = new Map<string, number>();
  const cardData = candidates.map((card) => {
    const title = cardLabel(card);
    const body = cardBodyText(card);
    const tags = selectCardTags(card);
    const lib = libMap.get(card.libraryId);
    const folder = lib?.folders?.find((f) => f.id === card.folderId);
    const titleTokens = tokenizeForSearch(title);
    const bodyTokens = tokenizeForSearch(body);
    const metaTokens = tokenizeForSearch(`${lib?.title ?? ''} ${folder?.title ?? ''} ${tags.join(' ')}`);

    const unique = new Set([...titleTokens, ...bodyTokens, ...metaTokens]);
    for (const token of unique) {
      df.set(token, (df.get(token) ?? 0) + 1);
    }

    return {
      card,
      title,
      body,
      tags,
      libTitle: lib?.title ?? '未归类',
      folderTitle: folder?.title ?? null,
      titleLower: title.toLowerCase(),
      bodyLower: body.toLowerCase(),
      titleSet: new Set(titleTokens),
      metaSet: new Set(metaTokens),
      bodyFreq: countFreq(bodyTokens),
      bodyLen: Math.max(1, bodyTokens.length),
    };
  });

  const avgBodyLen =
    cardData.reduce((sum, item) => sum + item.bodyLen, 0) / Math.max(1, cardData.length);

  const scored: RetrievedCardHit[] = [];
  for (const item of cardData) {
    let score = 0;

    // 完整子串命中强加权
    if (item.titleLower.includes(queryLower)) score += 10;
    else if (item.bodyLower.includes(queryLower)) score += 5;

    // 显式 #标签 查询命中强加权
    if (queryTags.length > 0) {
      const cardTagSet = new Set(item.tags.map((t) => t.toLowerCase()));
      for (const qt of queryTags) {
        if (cardTagSet.has(qt)) score += 7;
      }
    }

    for (const token of queryTokens) {
      const freqInDocs = df.get(token) ?? 0;
      if (freqInDocs === 0) continue;
      const idf = Math.log(1 + (docCount - freqInDocs + 0.5) / (freqInDocs + 0.5));
      const isSingleCjk = token.length === 1 && CJK_RE.test(token);
      const tokenWeight = isSingleCjk ? 0.45 : 1.0;

      if (item.titleSet.has(token)) score += 3.2 * idf * tokenWeight;
      if (item.metaSet.has(token)) score += 2.4 * idf * tokenWeight;

      const tf = item.bodyFreq.get(token) ?? 0;
      if (tf > 0) {
        const k1 = 1.2;
        const b = 0.75;
        const bm25 = (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * item.bodyLen) / Math.max(1, avgBodyLen)));
        score += bm25 * idf * tokenWeight;
      }
    }

    if (score > 0.15) {
      scored.push({
        card: item.card,
        score,
        title: item.title,
        snippet: makeSnippet(item.card, queryTrimmed),
        libraryTitle: item.libTitle,
        folderTitle: item.folderTitle,
        tags: item.tags,
      });
    }
  }

  return scored.sort((a, b) => b.score - a.score || b.card.updatedAt - a.card.updatedAt).slice(0, limit);
}

function countFreq(tokens: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const token of tokens) map.set(token, (map.get(token) ?? 0) + 1);
  return map;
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
  const items = db.viewItems.filter((item) => item.viewId === view.id);
  const cardCount = items.filter(isViewCardItem).length;
  if (view.viewType === 'board') {
    const sections = items
      .filter(isViewSectionItem)
      .map((s) => `${s.title}(id=${s.id})`)
      .slice(0, 8);
    const edgeCount = viewEdges(view).length;
    return `白板「${view.title}」(id=${view.id}, ${cardCount}卡${edgeCount ? `, ${edgeCount}连线` : ''}${
      sections.length ? `, 分区: ${sections.join('/')}` : ''
    })`;
  }
  if (view.viewType === 'mindmap') {
    const nodes = items
      .filter(isViewNodeItem)
      .map((n) => `${n.title}(id=${n.id})`)
      .slice(0, 10);
    return `导图「${view.title}」(id=${view.id}, ${cardCount}卡${
      nodes.length ? `, 分支: ${nodes.join('/')}` : ''
    })`;
  }
  const cols = viewColumns(view).map((col) => (isTodoColumn(view, col) ? `${col}[待办]` : col));
  return `看板「${view.title}」(id=${view.id}, ${cardCount}卡, 列: ${cols.join('/')})`;
}

/** 供 AI 工具 `inspect_view` 精细查看任意视图的分区 / 分支 / 列 / 已挂载卡片 / 同库未挂载卡片。 */
export function inspectViewDetails(db: CrystalDb, viewId: string): Record<string, unknown> | null {
  const view = db.views.find((v) => v.id === viewId);
  if (!view) return null;
  const lib = db.libraries.find((l) => l.id === view.libraryId);
  const cardMap = new Map(
    db.cards.filter((c) => c.triageStatus !== 'trashed').map((c) => [c.id, c]),
  );
  const items = db.viewItems.filter((item) => item.viewId === view.id);
  const cardItems = items.filter(isViewCardItem);
  const mountedCardIds = new Set(cardItems.map((i) => i.cardId));

  const unmountedLibraryCards = db.cards
    .filter((c) => c.triageStatus !== 'trashed' && c.libraryId === view.libraryId && !mountedCardIds.has(c.id))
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
  const activeCards = db.cards.filter((c) => c.triageStatus !== 'trashed');
  const libLines = db.libraries.map((lib) => {
    const count = activeCards.filter((c) => c.libraryId === lib.id).length;
    const folders = (lib.folders ?? []).map((f) => `${f.title}(id=${f.id})`).join('、');
    const views = db.views
      .filter((v) => v.libraryId === lib.id)
      .map((v) => summarizeView(db, v))
      .join('；');
    const sysTag = lib.id === UNCATEGORIZED_LIB_ID ? '[收集箱]' : '';
    return `- ${lib.icon} ${lib.title}${sysTag} (id=${lib.id}, ${count}张卡)${
      folders ? ` | 文件夹: ${folders}` : ''
    }${views ? ` | 视图: ${views}` : ''}`;
  });

  const currentLib = db.libraries.find((l) => l.id === context.currentLibraryId);
  const currentFolder = currentLib?.folders?.find((f) => f.id === context.currentFolderId);
  const currentView = context.currentViewId
    ? db.views.find((v) => v.id === context.currentViewId)
    : undefined;
  const openEditorCard = context.openEditorCardId
    ? activeCards.find((c) => c.id === context.openEditorCardId)
    : undefined;

  const locationParts = [
    `当前主库：${currentLib ? `${currentLib.title} (id=${currentLib.id})` : '未归类'}`,
    currentFolder ? `当前文件夹：${currentFolder.title} (id=${currentFolder.id})` : null,
    currentView ? `当前打开视图：${summarizeView(db, currentView)}` : null,
    openEditorCard ? `正在编辑卡片：「${cardLabel(openEditorCard)}」(id=${openEditorCard.id})` : null,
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

  const allTags = selectTagCounts(db);
  const untaggedCount = selectUntaggedCardCount(db);
  const tagBlock =
    allTags.length > 0
      ? `\n\n【标签体系（共 ${allTags.length} 个标签，${untaggedCount} 张无标签卡）】\n` +
        allTags
          .slice(0, 24)
          .map((t) => `#${t.tag}(${t.count})`)
          .join(' · ')
      : `\n\n【标签体系】暂无标签（${untaggedCount} 张无标签卡）`;

  return `【当前位置】\n${locationParts.join(' · ')}\n\n【主库与视图目录（总计 ${activeCards.length} 张卡片）】\n${libLines.join('\n')}${tagBlock}`;
}
