import {
  UNCATEGORIZED_LIB_ID,
  cardLabel,
  isViewCardItem,
  viewEdges,
  type AiMeta,
  type AuthorType,
  type Card,
  type CardBinding,
  type CardPropertyValue,
  type CrystalDb,
  type InteractiveCard,
  type InteractivePayload,
  type NoteCard,
  type NotePayload,
  type RichBlock,
  type RichDoc,
  type WidgetItem,
  type WidgetType,
} from '../types';
import {
  newId,
} from '../../lib/id';
import {
  toTimestamp,
} from '../../lib/date';
import {
  appendMarkdownToDoc,
  appendTableRowInDoc,
  docFromPlainText,
  docHasContent,
  linkUnlinkedMentionInDoc,
  listTableBlocks,
  normalizeRichDoc,
  richTextFromBlocks,
  richTextFromMarkdown,
  setTableCellInDoc,
  tableBlockFromRows,
} from '../richdoc';
import { markHumanEdited, now, patchCard, withCards } from './helpers';
import { recomputeTriage } from './base';

// ---------------------------------------------------------------------------
// 卡片构造（libraryId 缺省 = 未归类，整理态跟着推导）
// ---------------------------------------------------------------------------

export interface CardInit {
  id?: string;
  /** 唯一主库；缺省进「未归类」系统库 */
  libraryId?: string;
  /** v10：库内文件夹；缺省 / null = 未分组（文件夹必须属于 libraryId） */
  folderId?: string | null;
  capturedDate?: string;
  authorType?: AuthorType;
  aiMeta?: AiMeta;
}

/** 卡片的公共字段：主库归属、整理态、时间戳一次算齐。 */
function cardStamp(init: CardInit) {
  const timestamp = now();
  const libraryId = init.libraryId ?? UNCATEGORIZED_LIB_ID;
  return {
    id: init.id ?? newId('crd'),
    libraryId,
    ...(init.folderId ? { folderId: init.folderId } : {}),
    authorType: init.authorType ?? ('human' as AuthorType),
    ...(init.aiMeta ? { aiMeta: init.aiMeta } : {}),
    triageStatus: libraryId === UNCATEGORIZED_LIB_ID ? ('inbox' as const) : ('curated' as const),
    capturedDate: init.capturedDate ?? toTimestamp(new Date()),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/** note 卡的 text / md 永远是 doc 的派生投影，不存在"只剩 text 没有 doc"的状态。 */
export function notePayloadFromBlocks(blocks: readonly RichBlock[], md?: string): NotePayload {
  return richTextFromBlocks(blocks, md);
}

export function makeNoteCard(init: CardInit & { doc: RichDoc }): NoteCard {
  const doc = normalizeRichDoc(init.doc) ?? init.doc;
  return {
    ...cardStamp(init),
    cardType: 'note',
    payload: notePayloadFromBlocks(doc.blocks),
  };
}

/**
 * 从 Markdown 造一张文档卡（快记 / 导入 / 种子都走这里）。
 * 表格不需要单独卡片形态：GFM 表格会落成文档里的 table 块。
 * 只有分隔线 / 空白之类的"解析后无正文"输入，回落成纯文本段落，避免造出空文档。
 */
export function makeRichNoteCard(init: CardInit & { markdown: string }): NoteCard {
  const { markdown, ...rest } = init;
  const projection = richTextFromMarkdown(markdown);
  const doc = docHasContent(projection.doc) ? projection.doc : docFromPlainText(markdown);
  return makeNoteCard({ ...rest, doc });
}

/**
 * AI 对比表：标题做 heading(2)，数据做一张表格块——和用户手写的文档结构一致，
 * 不再有"表格卡"这种第二形态。空标题只放表格。
 */
export function makeNoteCardFromTable(
  init: CardInit & { title?: string; columns: string[]; rows: string[][] },
): NoteCard {
  const { title: rawTitle, columns: rawColumns, rows, ...rest } = init;
  const columns = rawColumns.length > 0 ? rawColumns : ['维度', '数值'];
  const title = (rawTitle ?? '').trim();
  const blocks: RichBlock[] = [];
  if (title) {
    blocks.push({
      id: newId('blk'),
      type: 'heading',
      props: { level: 2 },
      content: [{ type: 'text', text: title }],
    });
  }
  blocks.push(tableBlockFromRows(columns, rows, newId('tbl')));
  return makeNoteCard({ ...rest, doc: { version: 1, blocks } });
}

export function makeInteractiveCard(
  init: CardInit & {
    title: string;
    widgetType: WidgetType;
    state?: Record<string, number | string>;
    prompt?: string;
    items?: WidgetItem[];
    customConfig?: InteractivePayload['customConfig'];
    generator?: string;
  },
): InteractiveCard {
  const mergedConfig: InteractivePayload['customConfig'] | undefined =
    init.customConfig || init.items || init.generator
      ? {
          ...(init.customConfig ?? {}),
          ...(init.items ? { items: init.items } : {}),
          ...(init.generator ? { generator: init.generator } : {}),
        }
      : undefined;
  const payload: InteractivePayload = {
    title: init.title,
    widgetType: init.widgetType,
    state: init.state ?? { weightA: 60 },
    ...(init.prompt ? { prompt: init.prompt } : {}),
    ...(mergedConfig ? { customConfig: mergedConfig } : {}),
  };
  return { ...cardStamp(init), cardType: 'interactive', payload };
}

/**
 * 插入一张已经造好的卡片（置顶）。
 * v4：不自动挂视图——"捕获"只负责收进主库，挂载是视图里的显式动作。
 * 若卡片的 libraryId 在库里不存在（跨库引用手滑 / 旧数据），兜底回「未归类」，
 * 保证「卡片 libraryId 必须存在」这条不变量。
 */
export function insertCard(db: CrystalDb, card: Card): CrystalDb {
  if (db.cards.some((item) => item.id === card.id)) return db;
  const libraryId = db.libraries.some((library) => library.id === card.libraryId)
    ? card.libraryId
    : UNCATEGORIZED_LIB_ID;
  const triageStatus: Card['triageStatus'] =
    card.triageStatus === 'trashed'
      ? 'trashed'
      : libraryId === UNCATEGORIZED_LIB_ID
        ? 'inbox'
        : 'curated';
  // 文件夹必须真实属于落库后的主库；否则丢弃，避免出现"幽灵文件夹"
  const folderId = card.folderId && db.libraries
    .find((library) => library.id === libraryId)
    ?.folders?.some((folder) => folder.id === card.folderId)
    ? card.folderId
    : undefined;
  const { folderId: _incoming, ...rest } = card;
  void _incoming;
  const nextCard: Card = folderId
    ? { ...rest, libraryId, triageStatus, folderId }
    : { ...rest, libraryId, triageStatus };
  return withCards(db, [nextCard, ...db.cards]);
}

// ---------------------------------------------------------------------------
// 卡片编辑
// ---------------------------------------------------------------------------

/** 文档保存后同步校验绑定：若指定 targetBlockId 已不存在但文档仍有其它表格块，自动重绑到首张表；若文档已无表格块，保留绑定供回写侧给出明确 'no_table' 提示。 */
function reconcileBindingsForCard(db: CrystalDb, cardId: string, blocks: readonly RichBlock[]): CrystalDb {
  if (!db.bindings.some((binding) => binding.targetCardId === cardId)) return db;
  const tables = listTableBlocks(blocks);
  if (tables.length === 0) return db;
  let changed = false;
  const nextBindings: CardBinding[] = db.bindings.map((binding) => {
    if (binding.targetCardId !== cardId) return binding;
    if (binding.targetBlockId && !tables.some((table) => table.id === binding.targetBlockId)) {
      changed = true;
      const fallbackId = tables.find((table) => table.id)?.id;
      if (fallbackId) {
        return { ...binding, targetBlockId: fallbackId };
      }
      const { targetBlockId: _dropped, ...rest } = binding;
      void _dropped;
      return rest;
    }
    return binding;
  });
  return changed ? { ...db, bindings: nextBindings } : db;
}

/**
 * 文档保存：normalize + 有正文校验（空文档返回原快照）→ 从 doc 重算 text / md。
 * 空正文会被拒绝——"把卡片删空"不是编辑，是删除，走 removeCard。
 */
export function updateCardDoc(db: CrystalDb, cardId: string, blocks: readonly RichBlock[]): CrystalDb {
  const doc = normalizeRichDoc({ version: 1, blocks: [...blocks] });
  // 允许"只有图片 / 表格"的文档：用 docHasContent 而不是 text 判空
  if (!doc || !docHasContent(doc)) return db;

  const updated = patchCard(db, cardId, (card) => {
    if (card.cardType !== 'note') return card;
    return markHumanEdited({
      ...card,
      payload: notePayloadFromBlocks(doc.blocks),
      updatedAt: now(),
    });
  });
  if (updated === db) return db;
  return reconcileBindingsForCard(updated, cardId, doc.blocks);
}

/** 改文档：统一重算投影，避免调用方各自维护 text / md。 */
function updateNoteDoc(db: CrystalDb, cardId: string, updater: (doc: RichDoc) => RichDoc): CrystalDb {
  return patchCard(db, cardId, (card) => {
    if (card.cardType !== 'note') return card;
    const nextDoc = updater(card.payload.doc);
    if (nextDoc === card.payload.doc) return card;
    return markHumanEdited({
      ...card,
      payload: notePayloadFromBlocks(nextDoc.blocks),
      updatedAt: now(),
    });
  });
}

/** 文档里某张表格块改一格（读态卡片 / 编辑器外都走这里）。 */
export function updateTableCell(
  db: CrystalDb,
  cardId: string,
  blockId: string,
  rowIndex: number,
  colIndex: number,
  value: string,
): CrystalDb {
  return updateNoteDoc(db, cardId, (doc) => setTableCellInDoc(doc, blockId, rowIndex, colIndex, value));
}

/** 文档里某张表格块追加一行（缺格补空字符串，编辑态手感）。 */
export function appendTableRow(
  db: CrystalDb,
  cardId: string,
  blockId: string,
  row?: readonly string[],
): CrystalDb {
  return updateNoteDoc(db, cardId, (doc) => appendTableRowInDoc(doc, blockId, row));
}

export function updateWidgetState(
  db: CrystalDb,
  cardId: string,
  state: Record<string, number | string>,
): CrystalDb {
  return patchCard(db, cardId, (card) => {
    if (card.cardType !== 'interactive') return card;
    return markHumanEdited({ ...card, payload: { ...card.payload, state }, updatedAt: now() });
  });
}

/** 更新活体交互卡标题或自定义配置（如离线手动增删抽认卡题目、重命名交互卡）。 */
export function updateInteractivePayload(
  db: CrystalDb,
  cardId: string,
  patch: {
    title?: string;
    customConfig?: InteractivePayload['customConfig'];
  },
): CrystalDb {
  return patchCard(db, cardId, (card) => {
    if (card.cardType !== 'interactive') return card;
    const nextTitle =
      patch.title !== undefined ? patch.title.trim().slice(0, 80) || card.payload.title : card.payload.title;
    const nextConfig =
      patch.customConfig !== undefined
        ? { ...(card.payload.customConfig ?? {}), ...patch.customConfig }
        : card.payload.customConfig;
    return markHumanEdited({
      ...card,
      payload: {
        ...card.payload,
        title: nextTitle,
        ...(nextConfig ? { customConfig: nextConfig } : {}),
      },
      updatedAt: now(),
    });
  });
}

/**
 * 置顶 / 取消置顶。置顶只影响日志流呈现，不改变主库归属、视图挂载或内容。
 * 用 `pinnedAt`（毫秒）而不是布尔值：多张置顶卡按“最近置顶”排序，取消后再置顶会回到最前。
 */
export function setCardPinned(db: CrystalDb, cardId: string, pinned: boolean, at: number = now()): CrystalDb {
  return patchCard(db, cardId, (card) => {
    if (pinned) {
      const stamp = Number.isFinite(at) ? Math.max(1, Math.round(at)) : now();
      if (card.pinnedAt === stamp) return card;
      return { ...card, pinnedAt: stamp };
    }
    if (card.pinnedAt === undefined) return card;
    const { pinnedAt: _pinnedAt, ...rest } = card;
    void _pinnedAt;
    return rest as Card;
  });
}

/** Lumir 2.0：更新文档卡片的标题颜色与对齐方式（不改动正文与 updatedAt）。 */
export function setCardTitleStyle(
  db: CrystalDb,
  cardId: string,
  patch: { titleColor?: Card['titleColor']; titleAlign?: Card['titleAlign'] },
): CrystalDb {
  return patchCard(db, cardId, (card) => {
    let next: Card = { ...card };
    let changed = false;
    if (patch.titleColor !== undefined) {
      const normalized = patch.titleColor === 'default' ? undefined : patch.titleColor;
      if (card.titleColor !== normalized) {
        if (normalized) {
          next = { ...next, titleColor: normalized };
        } else {
          const { titleColor: _tc, ...rest } = next;
          void _tc;
          next = rest as Card;
        }
        changed = true;
      }
    }
    if (patch.titleAlign !== undefined) {
      const normalized = patch.titleAlign === 'left' ? undefined : patch.titleAlign;
      if (card.titleAlign !== normalized) {
        if (normalized) {
          next = { ...next, titleAlign: normalized };
        } else {
          const { titleAlign: _ta, ...rest } = next;
          void _ta;
          next = rest as Card;
        }
        changed = true;
      }
    }
    return changed ? next : card;
  });
}

/**
 * 删除卡片：级联清掉
 * - 该卡在所有视图里的投影（ViewCardItem）；
 * - 白板视图里引用这些投影的连线（from / to 都是 item id）；
 * - 交互卡 ↔ 文档卡的绑定（两个方向都清）。
 * 卡片本体删除后整理态无需重算（其他卡不受影响），但仍走一遍保证推导列不漂移。
 */
export function removeCard(db: CrystalDb, cardId: string): CrystalDb {
  if (!db.cards.some((card) => card.id === cardId)) return db;

  const removedItemIds = new Set(
    db.viewItems.filter((item) => isViewCardItem(item) && item.cardId === cardId).map((item) => item.id),
  );
  const viewItems = db.viewItems.filter((item) => !removedItemIds.has(item.id));

  const timestamp = now();
  const views = db.views.map((view) => {
    const edges = viewEdges(view);
    if (edges.length === 0) return view;
    const kept = edges.filter(
      (edge) => !removedItemIds.has(edge.fromItemId) && !removedItemIds.has(edge.toItemId),
    );
    if (kept.length === edges.length) return view;
    return { ...view, config: { ...(view.config ?? {}), edges: kept }, updatedAt: timestamp };
  });

  return recomputeTriage({
    ...db,
    cards: db.cards.filter((card) => card.id !== cardId),
    viewItems,
    views,
    bindings: db.bindings.filter(
      (binding) => binding.interactiveCardId !== cardId && binding.targetCardId !== cardId,
    ),
  });
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** 最近编辑的卡片（空搜索 / 设置统计用）；trashed 不出现。 */
export function recentCards(db: CrystalDb, limit = 5): Card[] {
  return [...db.cards]
    .filter((card) => card.triageStatus !== 'trashed')
    .sort((a, b) => {
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return b.createdAt - a.createdAt;
    })
    .slice(0, Math.max(0, limit));
}

/** 卡片的一句话标签（UI 列表 / 搜索结果复用，避免各处自己取 payload）。 */
export function summarizeCard(card: Card): string {
  return cardLabel(card);
}

/** 无损向文档卡末尾追加 Markdown 块（不破坏原有富文本样式与图片宽度）。 */
export function appendMarkdownToCard(db: CrystalDb, cardId: string, markdown: string): CrystalDb {
  const trimmed = markdown.trim();
  if (!trimmed) return db;
  return patchCard(db, cardId, (card) => {
    if (card.cardType !== 'note' || card.triageStatus === 'trashed') return card;
    const nextDoc = appendMarkdownToDoc(card.payload.doc, trimmed);
    if (nextDoc === card.payload.doc) return card;
    return markHumanEdited({
      ...card,
      payload: notePayloadFromBlocks(nextDoc.blocks),
      updatedAt: now(),
    });
  });
}

// ---------------------------------------------------------------------------
// Notion / Obsidian / XMind / Heptabase 专业级领域扩展操作
// ---------------------------------------------------------------------------

/** Notion 级页面图标 / 封面 / Obsidian 别名 / 结构化属性更新。 */
export function updateCardMeta(
  db: CrystalDb,
  cardId: string,
  patch: {
    icon?: string | null;
    cover?: string | null;
    aliases?: string[] | null;
    properties?: Record<string, CardPropertyValue | null | undefined>;
  },
): CrystalDb {
  return patchCard(db, cardId, (card) => {
    let next: Card = { ...card };
    let changed = false;

    if ('icon' in patch) {
      const icon = typeof patch.icon === 'string' ? patch.icon.trim().slice(0, 12) : '';
      if ((card.icon ?? '') !== icon) {
        if (icon) next = { ...next, icon };
        else {
          const { icon: _i, ...rest } = next;
          next = rest as Card;
        }
        changed = true;
      }
    }

    if ('cover' in patch) {
      const cover = typeof patch.cover === 'string' ? patch.cover.trim().slice(0, 500) : '';
      if ((card.cover ?? '') !== cover) {
        if (cover) next = { ...next, cover };
        else {
          const { cover: _c, ...rest } = next;
          next = rest as Card;
        }
        changed = true;
      }
    }

    if ('aliases' in patch) {
      const nextAliases = Array.isArray(patch.aliases)
        ? Array.from(new Set(patch.aliases.map((a) => a.trim().slice(0, 64)).filter(Boolean))).slice(0, 16)
        : [];
      if (JSON.stringify(card.aliases ?? []) !== JSON.stringify(nextAliases)) {
        if (nextAliases.length > 0) next = { ...next, aliases: nextAliases };
        else {
          const { aliases: _a, ...rest } = next;
          next = rest as Card;
        }
        changed = true;
      }
    }

    if (patch.properties) {
      const merged: Record<string, CardPropertyValue> = { ...(card.properties ?? {}) };
      for (const [rawKey, rawVal] of Object.entries(patch.properties)) {
        const k = rawKey.trim().slice(0, 48);
        if (!k) continue;
        if (rawVal === null || rawVal === undefined || rawVal === '') {
          delete merged[k];
        } else if (Array.isArray(rawVal)) {
          const arr = Array.from(new Set(rawVal.map((v) => String(v).trim().slice(0, 64)).filter(Boolean))).slice(0, 24);
          if (arr.length > 0) merged[k] = arr;
          else delete merged[k];
        } else if (typeof rawVal === 'string') {
          merged[k] = rawVal.trim().slice(0, 500);
        } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
          merged[k] = rawVal;
        } else if (typeof rawVal === 'boolean') {
          merged[k] = rawVal;
        }
      }
      if (JSON.stringify(card.properties ?? {}) !== JSON.stringify(merged)) {
        if (Object.keys(merged).length > 0) next = { ...next, properties: merged };
        else {
          const { properties: _p, ...rest } = next;
          next = rest as Card;
        }
        changed = true;
      }
    }

    return changed ? { ...next, updatedAt: now() } : card;
  });
}

/** Obsidian 级一键将「未链接提及」转为真正的 `[[双链]]` 节点。 */
export function linkUnlinkedMention(
  db: CrystalDb,
  sourceCardId: string,
  targetCardId: string,
  matchedTerm: string,
): CrystalDb {
  if (!sourceCardId || !targetCardId || sourceCardId === targetCardId) return db;
  const source = db.cards.find((c): c is NoteCard => c.id === sourceCardId && c.cardType === 'note' && c.triageStatus !== 'trashed');
  const target = db.cards.find((c) => c.id === targetCardId && c.triageStatus !== 'trashed');
  if (!source || !target) return db;
  const res = linkUnlinkedMentionInDoc(source.payload.doc, matchedTerm, target.id, cardLabel(target));
  if (!res.changed) return db;
  return updateCardDoc(db, source.id, res.doc.blocks);
}
