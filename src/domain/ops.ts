/**
 * 领域操作（纯函数，全部返回新的 `CrystalDb`）。
 *
 * 分层口径（v4）：
 * - **不修改入参**，永远返回新快照（React 才能可靠地 diff）；无法完成时原样返回入参（引用相等）。
 * - **所有写入都进这里**，UI / store 不允许直接改 db：整理态推导、视图级联、排序键只在这层做。
 * - 只依赖 `types` / `order` / `richdoc` / `lib/*`，不 import React / store / data（领域层可单测、可换存储）。
 * - 每个操作只做一件事；组合动作由 store 层拼（例如"新建主库 + 把选中卡归入"）。
 *
 * v4 四表模型带来的新规则（不变量由 `invariants.ts` 验收，这里保证常规路径满足）：
 * 1. 卡片只归属一个主库（`libraryId`）；整理态是推导结果：inbox ⇔ 归属「未归类」。
 * 2. 视图项是卡片的一次投影：一卡在一个视图里最多出现一次（`(viewId, cardId)` 唯一）。
 * 3. 导图视图恰好一个根分支；白板只有卡片 + 连线；看板只有卡片 + 列键。
 * 4. 删除的级联方向：删卡 → 清挂载 / 白板线 / 绑定；删视图 → 只删投影；删主库 → 卡片回「未归类」。
 */

import { toTimestamp } from '@/lib/date';
import { newId } from '@/lib/id';
import { OrderExhausted, isValidOrder, orderAppend, orderBetween, orderSequence, sortByOrder } from './order';
import {
  addTagsToDoc,
  appendMarkdownToDoc,
  appendTableRowInDoc,
  blockPlainText,
  cloneBlocksWithFreshIds,
  demoteHeadingsInBlocks,
  docFromPlainText,
  docHasContent,
  extractPartialDoc,
  findBlockById,
  getHeadingSectionRange,
  listTableBlocks,
  normalizeRichDoc,
  normalizeTagName,
  paragraphBlock,
  removeTagFromDoc,
  renameTagInDoc,
  replaceBlockInTree,
  richTextFromBlocks,
  richTextFromMarkdown,
  setTableCellInDoc,
  tableBlockFromRows,
} from './richdoc';
import {
  BOARD_CARD_DEFAULT_WIDTH,
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  DEFAULT_KANBAN_COLUMNS,
  DEFAULT_SECTION_COLOR,
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  KANBAN_TODO_KIND,
  LIBRARY_ICONS,
  MINDMAP_BG_COLORS,
  MINDMAP_BG_PATTERNS,
  MINDMAP_CARD_SCALE_MAX,
  MINDMAP_CARD_SCALE_MIN,
  MINDMAP_DENSITIES,
  MINDMAP_FONT_FAMILIES,
  MINDMAP_GLOBAL_NODE_SHAPES,
  MINDMAP_LAYOUT_MODES,
  MINDMAP_LINE_STYLES,
  MINDMAP_LINE_WIDTHS,
  MINDMAP_THEMES,
  NODE_COLORS,
  NODE_FONT_SIZES,
  NODE_MARKERS,
  NODE_SHAPES,
  SCHEMA_VERSION,
  SECTION_COLORS,
  SECTION_HEADER_HEIGHT,
  SECTION_MAX_DEPTH,
  SECTION_PADDING,
  UNCATEGORIZED_LIB_ID,
  boardCardWidthOf,
  cardLabel,
  isTodoColumn,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  mindmapCardScaleOf,
  mindmapLayoutOf,
  mindmapStyleOf,
  sectionRect,
  viewColumns,
  viewEdges,
  type AiMeta,
  type AuthorType,
  type BoardAnchor,
  type BoardEdge,
  type Card,
  type CardBinding,
  type CrystalDb,
  type DisplayMode,
  type InteractiveCard,
  type InteractivePayload,
  type KanbanColumnMeta,
  type Library,
  type LibraryFolder,
  type MindmapLayoutMode,
  type MindmapStyleConfig,
  type NodeColor,
  type NodeFontSize,
  type NodeMarker,
  type NodeShape,
  type NoteCard,
  type NotePayload,
  type PdfAnchorRect,
  type PdfViewConfig,
  type Prefs,
  type RichBlock,
  type RichDoc,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type ViewEdge,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type ViewType,
  type WidgetItem,
  type WidgetType,
  type WorkspaceView,
} from './types';

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const now = () => Date.now();

function withCards(db: CrystalDb, cards: Card[]): CrystalDb {
  return { ...db, cards };
}

function withViews(db: CrystalDb, views: WorkspaceView[]): CrystalDb {
  return { ...db, views };
}

function withViewItems(db: CrystalDb, viewItems: ViewItem[]): CrystalDb {
  return { ...db, viewItems };
}

function patchCard(db: CrystalDb, cardId: string, updater: (card: Card) => Card): CrystalDb {
  let changed = false;
  const cards = db.cards.map((card) => {
    if (card.id !== cardId) return card;
    const next = updater(card);
    if (next !== card) changed = true;
    return next;
  });
  return changed ? withCards(db, cards) : db;
}

/** 用户手改 AI 卡：不改血统，只留痕（"AI 起草 · 人工改过"）。 */
function markHumanEdited(card: Card): Card {
  if (card.authorType !== 'ai_synthesized' || !card.aiMeta) return card;
  return { ...card, aiMeta: { ...card.aiMeta, editedByHuman: true } };
}

function isFiniteNonNegative(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// v5 常量：Section / 连线 / 视口的收敛口径。normalize 与 invariants 必须用同一组数字。

/** Section 尺寸越界收敛范围（与 types 的默认值一起构成 UI 可用的安全区间）。 */
const SECTION_MIN_WIDTH = 160;
const SECTION_MAX_WIDTH = 2400;
const SECTION_MIN_HEIGHT = 80;
const SECTION_MAX_HEIGHT = 2000;
/** 空白标题兜底：Invariant「分区标题非空」不允许空串进库。 */
const DEFAULT_SECTION_TITLE = '新分区';
/** 关系词上限：画布气泡最多两行，超过就截断（trim 后再算）。 */
const EDGE_LABEL_MAX_LENGTH = 24;
/** 端点方位白名单。 */
const BOARD_ANCHORS: readonly BoardAnchor[] = ['top', 'right', 'bottom', 'left'];
/** 视口缩放区间：小于 0.2 看不清，大于 3 没有意义。 */
const VIEWPORT_MIN_ZOOM = 0.2;
const VIEWPORT_MAX_ZOOM = 3;
/** 卡片落入 Section 时的左上内缩（x 固定 24，y 让开 32px 标题栏 + 16px 留白）。 */
const SECTION_CARD_INSET_X = 24;
const SECTION_CARD_INSET_Y = SECTION_HEADER_HEIGHT + SECTION_PADDING;
/** 同 Section 内多张卡的纵向步进：紧凑卡高度 + 间距（默认 240 高刚好放下两张）。 */
const SECTION_CARD_STEP_Y = 96;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 坐标收敛：有限数 clamp 到 >= 0，坏数值（NaN / Infinity）回落到 fallback。 */
function clampPosition(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

/** Section 尺寸收敛：非有限数视为缺省。 */
function clampSectionWidth(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return clamp(value, SECTION_MIN_WIDTH, SECTION_MAX_WIDTH);
}

function clampSectionHeight(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return clamp(value, SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT);
}

/** 色板守卫：不在 SECTION_COLORS 里的一律回落默认色。 */
function sectionColor(value: SectionColor | undefined): SectionColor {
  return value && SECTION_COLORS.includes(value) ? value : DEFAULT_SECTION_COLOR;
}

function isBoardAnchor(value: unknown): value is BoardAnchor {
  return typeof value === 'string' && (BOARD_ANCHORS as readonly string[]).includes(value);
}

/** 关系词收敛：trim + 截断到 24 字；空串等价于「没有关系词」。 */
function normalizeEdgeLabel(label: string | null | undefined): string | undefined {
  if (typeof label !== 'string') return undefined;
  const trimmed = label.trim().slice(0, EDGE_LABEL_MAX_LENGTH);
  return trimmed || undefined;
}

/** 连线 id：沿用可读前缀风格（edge_xxx），由 lib/id 生成器保证唯一。 */
function newEdgeId(): string {
  return `edge_${newId('vi').slice(3)}`;
}

/** 视图里满足条件的节点项（类型守卫版，避免 UI 层再过滤一遍）。 */
function viewNodes(db: CrystalDb, viewId: string): ViewNodeItem[] {
  return db.viewItems.filter(
    (item): item is ViewNodeItem => item.viewId === viewId && isViewNodeItem(item),
  );
}

function viewCardItems(db: CrystalDb, viewId: string): ViewCardItem[] {
  return db.viewItems.filter(
    (item): item is ViewCardItem => item.viewId === viewId && isViewCardItem(item),
  );
}

/** v5：视图里的分区框（按插入顺序；排序交给 selectors）。 */
function viewSectionItems(db: CrystalDb, viewId: string): ViewSectionItem[] {
  return db.viewItems.filter(
    (item): item is ViewSectionItem => item.viewId === viewId && isViewSectionItem(item),
  );
}

/** 对单个视图做局部更新；updater 返回 null 表示没有变化（原样返回入参）。 */
function updateView(
  db: CrystalDb,
  viewId: string,
  updater: (view: WorkspaceView) => WorkspaceView | null,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view) return db;
  const next = updater(view);
  if (!next) return db;
  return withViews(
    db,
    db.views.map((item) => (item.id === viewId ? next : item)),
  );
}

/**
 * 只改视图配置（edges / columns / viewport），其余字段原样保留。
 * updater 拿到的是配置副本，返回 null 表示没有变化。
 */
function updateViewConfig(
  db: CrystalDb,
  viewId: string,
  updater: (config: ViewConfig, view: WorkspaceView) => ViewConfig | null,
): CrystalDb {
  return updateView(db, viewId, (view) => {
    const nextConfig = updater({ ...(view.config ?? {}) }, view);
    if (!nextConfig) return null;
    return { ...view, config: nextConfig, updatedAt: now() };
  });
}

/** 对单个视图项做局部更新；updater 返回 null 表示没有变化。 */
function updateViewItem(
  db: CrystalDb,
  itemId: string,
  updater: (item: ViewItem) => ViewItem | null,
): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item) return db;
  const next = updater(item);
  if (!next) return db;
  return withViewItems(
    db,
    db.viewItems.map((entry) => (entry.id === itemId ? next : entry)),
  );
}

/** 给一组兄弟项推算"追加到末尾"的键（调用方保证同组）。 */
function appendSiblingOrder(siblings: readonly { sortOrder: string }[]): string {
  return orderAppend(sortByOrder(siblings).at(-1));
}

// ---------------------------------------------------------------------------
// 基础：空库 / 偏好 / 系统主库 / 整理态
// ---------------------------------------------------------------------------

export function setPrefs(db: CrystalDb, patch: Partial<Prefs>): CrystalDb {
  return { ...db, prefs: { ...db.prefs, ...patch } };
}

/**
 * 系统主库「未归类」。
 * 它是主库集合里唯一 `isSystem` 的库：不可删除、不可改名，新建卡片默认暂存于此。
 * sortOrder 用 ORDER_START，保证它永远排在用户主库前面。
 */
export function createUncategorizedLibrary(): Library {
  return {
    id: UNCATEGORIZED_LIB_ID,
    title: '未归类',
    icon: '📥',
    isSystem: true,
    sortOrder: orderBetween(null, null),
    createdAt: now(),
  };
}

/** 空库：只有系统主库；prefs 停在「卡片」Tab 的未归类收集箱。 */
export function emptyDb(): CrystalDb {
  return {
    schemaVersion: SCHEMA_VERSION,
    libraries: [createUncategorizedLibrary()],
    views: [],
    viewItems: [],
    cards: [],
    bindings: [],
    prefs: {
      activeTab: 'cards',
      activeLibraryId: UNCATEGORIZED_LIB_ID,
      activeViewId: null,
      activeFolderId: null,
      selectedNodeId: null,
      selectedDateFilter: null,
      captureTarget: 'vault',
      previewWidth: 'tablet',
    },
  };
}

/**
 * 整理态是**推导结果**：`inbox ⇔ 归属「未归类」`，其余（非 trashed）为 curated。
 * `trashed` 只保留给 AI 并发保护，不参与推导——它不会被"顺手重算"洗掉。
 * 每次移动主库 / 删除主库后必须重算（缓存列只服务查询速度）。
 */
export function recomputeTriage(db: CrystalDb): CrystalDb {
  let changed = false;
  const cards = db.cards.map((card) => {
    if (card.triageStatus === 'trashed') return card;
    const expected: Card['triageStatus'] =
      card.libraryId === UNCATEGORIZED_LIB_ID ? 'inbox' : 'curated';
    if (card.triageStatus === expected) return card;
    changed = true;
    return { ...card, triageStatus: expected };
  });
  return changed ? withCards(db, cards) : db;
}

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
function notePayloadFromBlocks(blocks: readonly RichBlock[], md?: string): NotePayload {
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
// 主库
// ---------------------------------------------------------------------------

/** 新建主库的默认视图：一块自由白板 + 一张知识导图（导图自动长根节点）。 */
const DEFAULT_LIBRARY_VIEWS = [
  { title: '整理白板', viewType: 'board' as const },
  { title: '知识导图', viewType: 'mindmap' as const },
];
const DEFAULT_VIEW_TITLES: Record<ViewType, string> = {
  mindmap: '知识导图',
  board: '整理白板',
  kanban: '整理看板',
  pdf: 'PDF 阅读',
};

/**
 * 新建主库：返回 { db, library, views }。
 *
 * 默认同时建 2 个视图（白板「整理白板」+ 导图「知识导图」）：
 * 新库必须立刻"可用"——用户建完库就能在白板上铺卡、在导图上拆体系，
 * 而不是先看到两个空 Tab 再手动建视图。导图的根节点标题 = 主库名，
 * 这样切进导图时画布中央不是"新分支"而是这个库的名字。
 *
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

  const viewOrders = orderSequence(DEFAULT_LIBRARY_VIEWS.length);
  const views: WorkspaceView[] = DEFAULT_LIBRARY_VIEWS.map((preset, index) =>
    buildViewRecord({
      libraryId: id,
      title: preset.title,
      viewType: preset.viewType,
      sortOrder: viewOrders[index],
      timestamp,
    }),
  );

  const mindmap = views.find((view) => view.viewType === 'mindmap');
  const root: ViewNodeItem | null = mindmap
    ? {
        id: newId('vi'),
        viewId: mindmap.id,
        itemKind: 'node',
        parentItemId: null,
        title,
        isCollapsed: false,
        sortOrder: orderBetween(null, null),
        createdAt: timestamp,
        updatedAt: timestamp,
      }
    : null;

  return {
    db: {
      ...db,
      libraries: [...db.libraries, library],
      views: [...db.views, ...views],
      viewItems: root ? [...db.viewItems, root] : db.viewItems,
    },
    library,
    views,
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

// ---------------------------------------------------------------------------
// 白板连线（v5：BoardEdge 存在 views.config.edges）
// ---------------------------------------------------------------------------

/** 同一对无序端点是否已有连线（画布上一条线只画一次）。 */
function hasBoardEdge(edges: readonly BoardEdge[], fromItemId: string, toItemId: string): boolean {
  return edges.some(
    (edge) =>
      (edge.fromItemId === fromItemId && edge.toItemId === toItemId) ||
      (edge.fromItemId === toItemId && edge.toItemId === fromItemId),
  );
}

/**
 * 白板连线：两端必须是同一视图里的卡片项，不能自环；
 * 同一对无序端点已存在则幂等返回原快照（store 用 `next === db` 判断 no-op）。
 * label 先 trim 再截断到 24 字；anchor 非白名单值会被丢弃。
 */
export function addBoardEdge(
  db: CrystalDb,
  viewId: string,
  fromItemId: string,
  toItemId: string,
  options: { fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor; label?: string } = {},
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  if (fromItemId === toItemId) return db;
  const itemIds = new Set(viewCardItems(db, viewId).map((item) => item.id));
  if (!itemIds.has(fromItemId) || !itemIds.has(toItemId)) return db;

  const fromAnchor = isBoardAnchor(options.fromAnchor) ? options.fromAnchor : undefined;
  const toAnchor = isBoardAnchor(options.toAnchor) ? options.toAnchor : undefined;
  const label = normalizeEdgeLabel(options.label);

  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    if (hasBoardEdge(edges, fromItemId, toItemId)) return null;
    const edge: BoardEdge = {
      id: newEdgeId(),
      fromItemId,
      toItemId,
      ...(fromAnchor ? { fromAnchor } : {}),
      ...(toAnchor ? { toAnchor } : {}),
      ...(label ? { label } : {}),
    };
    return { ...config, edges: [...edges, edge] };
  });
}

/**
 * 更新连线：`label` 传 null / 空串 = 清除关系词；锚点只接受白名单方位。
 * 没有任何实际变化时返回原快照。
 */
export function updateBoardEdge(
  db: CrystalDb,
  viewId: string,
  edgeId: string,
  patch: { label?: string | null; fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor },
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    const index = edges.findIndex((edge) => edge.id === edgeId);
    if (index < 0) return null;
    const current = edges[index];
    let next: BoardEdge = current;

    if ('label' in patch) {
      const label = normalizeEdgeLabel(patch.label);
      if (label !== current.label) {
        if (label === undefined) {
          const { label: _dropped, ...rest } = current;
          next = rest;
        } else {
          next = { ...next, label };
        }
      }
    }
    if (patch.fromAnchor !== undefined && isBoardAnchor(patch.fromAnchor) && patch.fromAnchor !== current.fromAnchor) {
      next = { ...next, fromAnchor: patch.fromAnchor };
    }
    if (patch.toAnchor !== undefined && isBoardAnchor(patch.toAnchor) && patch.toAnchor !== current.toAnchor) {
      next = { ...next, toAnchor: patch.toAnchor };
    }
    if (next === current) return null;
    const nextEdges = [...edges];
    nextEdges[index] = next;
    return { ...config, edges: nextEdges };
  });
}

export function removeBoardEdge(db: CrystalDb, viewId: string, edgeId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    const kept = edges.filter((edge) => edge.id !== edgeId);
    if (kept.length === edges.length) return null;
    return { ...config, edges: kept };
  });
}

/** 反转连线方向：起点与终点互换，锚点同步互换，关系词原样保留。 */
export function reverseBoardEdge(db: CrystalDb, viewId: string, edgeId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  return updateViewConfig(db, viewId, (config) => {
    const edges = config.edges ?? [];
    const index = edges.findIndex((edge) => edge.id === edgeId);
    if (index < 0) return null;
    const current = edges[index];
    const reversed: BoardEdge = {
      id: current.id,
      fromItemId: current.toItemId,
      toItemId: current.fromItemId,
      ...(current.toAnchor ? { fromAnchor: current.toAnchor } : {}),
      ...(current.fromAnchor ? { toAnchor: current.fromAnchor } : {}),
      ...(current.label ? { label: current.label } : {}),
    };
    const nextEdges = [...edges];
    nextEdges[index] = reversed;
    return { ...config, edges: nextEdges };
  });
}

/**
 * v4 兼容包装：旧签名（无 anchor / label）转调 addBoardEdge。
 * store / UI 还没切完时保留，内部已统一写 config.edges。
 */
export function addViewEdge(
  db: CrystalDb,
  viewId: string,
  fromItemId: string,
  toItemId: string,
): CrystalDb {
  return addBoardEdge(db, viewId, fromItemId, toItemId);
}

/** v4 兼容包装：按无序端点找到那条连线再删（旧 ViewEdge 没有 id）。 */
export function removeViewEdge(
  db: CrystalDb,
  viewId: string,
  fromItemId: string,
  toItemId: string,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  const edge = viewEdges(view).find(
    (entry) =>
      (entry.fromItemId === fromItemId && entry.toItemId === toItemId) ||
      (entry.fromItemId === toItemId && entry.toItemId === fromItemId),
  );
  if (!edge) return db;
  return removeBoardEdge(db, viewId, edge.id);
}

/**
 * 白板卡片拖拽落点：item 必须属于某个白板视图；坐标钳到非负（invariant 要求 >= 0），
 * 非有限数（NaN / Infinity，通常是手势计算坏了）原样返回，避免把坏坐标写进库。
 */
export function moveBoardItem(db: CrystalDb, itemId: string, x: number, y: number): CrystalDb {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return db;
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'board') return db;
  const posX = Math.max(0, x);
  const posY = Math.max(0, y);
  if (item.posX === posX && item.posY === posY) return db;
  return withViewItems(
    db,
    db.viewItems.map((entry) =>
      entry.id === itemId ? { ...item, posX, posY, updatedAt: now() } : entry,
    ),
  );
}

/**
 * 批量移动白板卡片（多选一起拖）：一次原子更新坐标与可选分区归属，撤销栈只记一步。
 */
export function moveBoardItemsBatch(
  db: CrystalDb,
  viewId: string,
  moves: readonly { itemId: string; x: number; y: number; sectionId?: string | null }[],
): CrystalDb {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board' || moves.length === 0) return db;
  const validSectionIds = new Set(
    db.viewItems
      .filter((entry) => isViewSectionItem(entry) && entry.viewId === viewId)
      .map((entry) => entry.id),
  );
  const moveMap = new Map(moves.map((m) => [m.itemId, m]));
  let changed = false;
  const timestamp = now();
  const nextItems = db.viewItems.map((entry) => {
    if (!isViewCardItem(entry) || entry.viewId !== viewId) return entry;
    const move = moveMap.get(entry.id);
    if (!move || !Number.isFinite(move.x) || !Number.isFinite(move.y)) return entry;
    const posX = Math.max(0, move.x);
    const posY = Math.max(0, move.y);
    let nextParent = entry.parentItemId ?? null;
    if (move.sectionId !== undefined) {
      if (move.sectionId === null) nextParent = null;
      else if (validSectionIds.has(move.sectionId)) nextParent = move.sectionId;
    }
    if (entry.posX === posX && entry.posY === posY && (entry.parentItemId ?? null) === nextParent) {
      return entry;
    }
    changed = true;
    return { ...entry, posX, posY, parentItemId: nextParent, updatedAt: timestamp };
  });
  return changed ? withViewItems(db, nextItems) : db;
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

// ---------------------------------------------------------------------------
// 白板 Section 分区（v5：itemKind='section' 的空间分区框）
// ---------------------------------------------------------------------------

/** 同视图 Section 的排序键追加（在所有视图项之后，避免和卡片撞键）。 */
function appendSectionOrder(db: CrystalDb, viewId: string): string {
  return appendSiblingOrder(db.viewItems.filter((item) => item.viewId === viewId));
}

/** 某 Section 直属的子卡片（按 sortOrder）。 */
function sectionCardItems(db: CrystalDb, viewId: string, sectionId: string): ViewCardItem[] {
  return sortByOrder(viewCardItems(db, viewId).filter((item) => item.parentItemId === sectionId));
}

/**
 * 在白板里新建一个 Section 分区框。
 *
 * - 只有白板支持（其它视图返回 `section: null`，store 据此提示）；
 * - 标题 trim 后为空 → 「新分区」（标题非空不变量）；
 * - 坐标 clamp 到 >= 0；宽高缺省 320×240，越界收敛到安全区间；
 * - 色板缺省 slate，不在 SECTION_COLORS 里的值回落默认色。
 */
/** 计算 Section 在同视图嵌套树中的深度（1 = 顶层，最多 SECTION_MAX_DEPTH）。 */
function sectionDepthOf(byId: ReadonlyMap<string, ViewSectionItem>, sectionId: string): number {
  let depth = 1;
  const visited = new Set<string>([sectionId]);
  let cursor = byId.get(sectionId)?.parentItemId ?? null;
  while (cursor && byId.has(cursor) && !visited.has(cursor)) {
    visited.add(cursor);
    depth += 1;
    cursor = byId.get(cursor)?.parentItemId ?? null;
  }
  return depth;
}

/** 收集某个 Section 的全部后代 Section id（不含自己，防成环）。 */
function sectionDescendantIds(sections: readonly ViewSectionItem[], rootId: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const section of sections) {
    if (!section.parentItemId) continue;
    const bucket = childrenOf.get(section.parentItemId);
    if (bucket) bucket.push(section.id);
    else childrenOf.set(section.parentItemId, [section.id]);
  }
  const result = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const childId of childrenOf.get(current) ?? []) {
      if (childId === rootId || result.has(childId)) continue;
      result.add(childId);
      stack.push(childId);
    }
  }
  return result;
}

/** 计算某个 Section 子树向下延伸的最大层数（叶分区 = 0，有一层子分区 = 1）。 */
function sectionSubtreeHeight(sections: readonly ViewSectionItem[], rootId: string): number {
  const childrenOf = new Map<string, string[]>();
  for (const section of sections) {
    if (!section.parentItemId) continue;
    const bucket = childrenOf.get(section.parentItemId);
    if (bucket) bucket.push(section.id);
    else childrenOf.set(section.parentItemId, [section.id]);
  }
  const visited = new Set<string>([rootId]);
  const walk = (id: string): number => {
    let maxChild = 0;
    for (const childId of childrenOf.get(id) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      maxChild = Math.max(maxChild, 1 + walk(childId));
    }
    return maxChild;
  };
  return walk(rootId);
}

/** 校验把 sectionId 嵌套进 parentSectionId 是否合法（同视图、不成环、不超过 SECTION_MAX_DEPTH）。 */
function canNestBoardSection(
  sections: readonly ViewSectionItem[],
  sectionId: string,
  parentSectionId: string | null,
): boolean {
  if (parentSectionId === null) return true;
  if (parentSectionId === sectionId) return false;
  const byId = new Map(sections.map((item) => [item.id, item]));
  if (!byId.has(parentSectionId)) return false;
  const descendants = sectionDescendantIds(sections, sectionId);
  if (descendants.has(parentSectionId)) return false;
  const parentDepth = sectionDepthOf(byId, parentSectionId);
  const subtreeH = byId.has(sectionId) ? sectionSubtreeHeight(sections, sectionId) : 0;
  return parentDepth + 1 + subtreeH <= SECTION_MAX_DEPTH;
}

export function createBoardSection(
  db: CrystalDb,
  input: {
    viewId: string;
    title: string;
    x: number;
    y: number;
    width?: number;
    height?: number;
    color?: SectionColor;
    parentItemId?: string | null;
  },
): { db: CrystalDb; section: ViewSectionItem | null } {
  const view = db.views.find((item) => item.id === input.viewId);
  if (!view || view.viewType !== 'board') return { db, section: null };
  let parentItemId: string | undefined;
  if (input.parentItemId) {
    const viewSections = db.viewItems.filter(
      (item): item is ViewSectionItem => item.viewId === view.id && isViewSectionItem(item),
    );
    if (canNestBoardSection(viewSections, '__new__', input.parentItemId)) {
      parentItemId = input.parentItemId;
    }
  }
  const timestamp = now();
  const section: ViewSectionItem = {
    id: newId('vi'),
    viewId: view.id,
    itemKind: 'section',
    title: input.title.trim() || DEFAULT_SECTION_TITLE,
    posX: clampPosition(input.x, 24),
    posY: clampPosition(input.y, 24),
    width: clampSectionWidth(input.width) ?? DEFAULT_SECTION_WIDTH,
    height: clampSectionHeight(input.height) ?? DEFAULT_SECTION_HEIGHT,
    color: sectionColor(input.color),
    ...(parentItemId ? { parentItemId } : {}),
    sortOrder: appendSectionOrder(db, view.id),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  return { db: { ...db, viewItems: [...db.viewItems, section] }, section };
}

/** 分区改名：空标题原样返回（不把标题改成空串）。 */
export function renameBoardSection(db: CrystalDb, sectionId: string, title: string): CrystalDb {
  const trimmed = title.trim();
  if (!trimmed) return db;
  return updateViewItem(db, sectionId, (item) => {
    if (!isViewSectionItem(item) || item.title === trimmed) return null;
    return { ...item, title: trimmed, updatedAt: now() };
  });
}

/** 分区局部更新：坐标 clamp >= 0，尺寸收敛，颜色必须命中色板，支持锁定态与折叠态。 */
export function updateBoardSection(
  db: CrystalDb,
  sectionId: string,
  patch: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    color?: SectionColor;
    locked?: boolean;
    collapsed?: boolean;
  },
): CrystalDb {
  return updateViewItem(db, sectionId, (item) => {
    if (!isViewSectionItem(item)) return null;
    let next = item;
    if (patch.x !== undefined && Number.isFinite(patch.x) && Math.max(0, patch.x) !== item.posX) {
      next = { ...next, posX: Math.max(0, patch.x) };
    }
    if (patch.y !== undefined && Number.isFinite(patch.y) && Math.max(0, patch.y) !== item.posY) {
      next = { ...next, posY: Math.max(0, patch.y) };
    }
    const width = clampSectionWidth(patch.width);
    if (width !== undefined && width !== item.width) next = { ...next, width };
    const height = clampSectionHeight(patch.height);
    if (height !== undefined && height !== item.height) next = { ...next, height };
    if (patch.color !== undefined && patch.color !== item.color && SECTION_COLORS.includes(patch.color)) {
      next = { ...next, color: patch.color };
    }
    if (patch.locked !== undefined) {
      const nextLocked = patch.locked === true;
      if (Boolean(next.locked) !== nextLocked) {
        if (nextLocked) {
          next = { ...next, locked: true };
        } else {
          const { locked: _unlocked, ...rest } = next;
          next = rest;
        }
      }
    }
    if (patch.collapsed !== undefined) {
      const nextCollapsed = patch.collapsed === true;
      if (Boolean(next.collapsed) !== nextCollapsed) {
        if (nextCollapsed) {
          next = { ...next, collapsed: true };
        } else {
          const { collapsed: _expanded, ...rest } = next;
          next = rest;
        }
      }
    }
    return next === item ? null : { ...next, updatedAt: now() };
  });
}

/**
 * 拖动分区框：Section 与所有后代子分区、所有归属卡片按**同一 delta** 平移，一次提交。
 * 目标坐标 clamp 到 >= 0；后代各自再 clamp 一次（贴边时允许相对位置轻微挤压，但不写负坐标）。
 */
export function moveBoardSectionTo(db: CrystalDb, sectionId: string, x: number, y: number): CrystalDb {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return db;
  const section = db.viewItems.find((item) => item.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const posX = Math.max(0, x);
  const posY = Math.max(0, y);
  const deltaX = posX - section.posX;
  const deltaY = posY - section.posY;
  if (deltaX === 0 && deltaY === 0) return db;

  const viewSections = db.viewItems.filter(
    (item): item is ViewSectionItem => item.viewId === section.viewId && isViewSectionItem(item),
  );
  const affectedSections = sectionDescendantIds(viewSections, sectionId);
  affectedSections.add(sectionId);

  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((item) => {
      if (item.viewId !== section.viewId) return item;
      if (isViewSectionItem(item) && affectedSections.has(item.id)) {
        if (item.id === sectionId) return { ...item, posX, posY, updatedAt: timestamp };
        return {
          ...item,
          posX: Math.max(0, item.posX + deltaX),
          posY: Math.max(0, item.posY + deltaY),
          updatedAt: timestamp,
        };
      }
      if (!isViewCardItem(item) || !item.parentItemId || !affectedSections.has(item.parentItemId)) {
        return item;
      }
      // 有坐标 → 按同一 delta 平移；坐标缺失（坏数据）→ 直接落到分区内边距处
      const cardX = isFiniteNonNegative(item.posX) ? item.posX + deltaX : posX + SECTION_CARD_INSET_X;
      const cardY = isFiniteNonNegative(item.posY) ? item.posY + deltaY : posY + SECTION_CARD_INSET_Y;
      return {
        ...item,
        posX: Math.max(0, cardX),
        posY: Math.max(0, cardY),
        updatedAt: timestamp,
      };
    }),
  );
}

/**
 * 分区嵌套 / 移出父分区（支持最多 4 层嵌套，自动防自指 / 防成环 / 防超深）。
 * 传入 x / y 时会同步平移本分区与所有后代子分区和卡片。
 */
export function setBoardSectionParent(
  db: CrystalDb,
  sectionId: string,
  parentSectionId: string | null,
  x?: number,
  y?: number,
): CrystalDb {
  const section = db.viewItems.find((item) => item.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const viewSections = db.viewItems.filter(
    (item): item is ViewSectionItem => item.viewId === section.viewId && isViewSectionItem(item),
  );
  if (!canNestBoardSection(viewSections, sectionId, parentSectionId)) return db;

  let nextDb = db;
  if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
    nextDb = moveBoardSectionTo(nextDb, sectionId, x, y);
  }
  const currentParent = section.parentItemId ?? null;
  if (currentParent === parentSectionId) return nextDb;

  const timestamp = now();
  return withViewItems(
    nextDb,
    nextDb.viewItems.map((item) => {
      if (item.id !== sectionId || !isViewSectionItem(item)) return item;
      if (parentSectionId === null) {
        return { ...item, parentItemId: null, updatedAt: timestamp };
      }
      return { ...item, parentItemId: parentSectionId, updatedAt: timestamp };
    }),
  );
}

/**
 * 删除分区框：直属子卡片与子分区自动提升到被删分区的父级（顶层则置空），坐标全部保留。
 * 连线只连卡片，不受影响。
 */
export function deleteBoardSection(db: CrystalDb, sectionId: string): CrystalDb {
  const section = db.viewItems.find((item) => item.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const promotedParent = section.parentItemId ?? null;
  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems
      .filter((item) => item.id !== sectionId)
      .map((item) => {
        if (item.viewId !== section.viewId) return item;
        if (isViewCardItem(item) && item.parentItemId === sectionId) {
          return { ...item, parentItemId: promotedParent, updatedAt: timestamp };
        }
        if (isViewSectionItem(item) && item.parentItemId === sectionId) {
          return { ...item, parentItemId: promotedParent, updatedAt: timestamp };
        }
        return item;
      }),
  );
}

/**
 * 卡片归入 / 移出分区（白板专用）。
 *
 * - `sectionId = null`：脱离分区（parentItemId 置空），坐标保留或按 x/y 更新；
 * - `sectionId` 必须是同视图的 Section，否则原样返回（不造悬空层级）；
 * - 显式 x / y 会 clamp 到 >= 0；缺省则保持卡片原坐标。
 *
 * 「整理即归库」（未归类卡放入真实主库的分区后自动改 libraryId）属于调用方语义，
 * 由 store 在同一事务里接着调 `moveCardToLibrary`，领域层不在这里做。
 */
export function moveBoardItemToSection(
  db: CrystalDb,
  itemId: string,
  sectionId: string | null,
  x?: number,
  y?: number,
): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'board') return db;

  let parentItemId: string | null = null;
  if (sectionId !== null) {
    const section = db.viewItems.find((entry) => entry.id === sectionId);
    if (!section || !isViewSectionItem(section) || section.viewId !== view.id) return db;
    parentItemId = section.id;
  }

  let posX = item.posX;
  let posY = item.posY;
  if (x !== undefined && Number.isFinite(x)) posX = Math.max(0, x);
  if (y !== undefined && Number.isFinite(y)) posY = Math.max(0, y);

  const currentParent = item.parentItemId ?? null;
  if (currentParent === parentItemId && posX === item.posX && posY === item.posY) return db;
  return withViewItems(
    db,
    db.viewItems.map((entry) =>
      entry.id === itemId ? { ...item, parentItemId, posX, posY, updatedAt: now() } : entry,
    ),
  );
}

/**
 * Heptabase 式一键成组：按选中卡片的当前包围盒创建 Section，并把这些卡片归入该分区。
 * 若卡片贴近画布左上角导致 Section 坐标需要留出标题栏空间，会自动轻推卡片保证不压住标题栏且坐标 >= 0。
 */
export function groupBoardItemsIntoSection(
  db: CrystalDb,
  viewId: string,
  itemIds: readonly string[],
  options: {
    title?: string;
    color?: SectionColor;
    cardHeights?: Readonly<Record<string, number>>;
  } = {},
): { db: CrystalDb; section: ViewSectionItem | null } {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return { db, section: null };
  const targetIdSet = new Set(itemIds);
  const targets = db.viewItems.filter(
    (entry): entry is ViewCardItem =>
      isViewCardItem(entry) && entry.viewId === viewId && targetIdSet.has(entry.id),
  );
  if (targets.length === 0) return { db, section: null };

  const defaultCardHeight = 148;
  const padX = SECTION_PADDING;
  const padTop = SECTION_HEADER_HEIGHT + SECTION_PADDING;
  const padBottom = SECTION_PADDING;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const item of targets) {
    const x = isFiniteNonNegative(item.posX) ? item.posX : 24;
    const y = isFiniteNonNegative(item.posY) ? item.posY : 24;
    const w = boardCardWidthOf(item);
    const rawH = options.cardHeights?.[item.id];
    const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : defaultCardHeight;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }

  // 若卡片太靠左上角，补一点正向偏移让标题栏与内边距放得下
  const shiftX = Math.max(0, padX - minX);
  const shiftY = Math.max(0, padTop - minY);
  const secX = Math.max(0, Math.round(minX + shiftX - padX));
  const secY = Math.max(0, Math.round(minY + shiftY - padTop));
  const secW = Math.round(maxX - minX + padX * 2);
  const secH = Math.round(maxY - minY + padTop + padBottom);

  const created = createBoardSection(db, {
    viewId,
    title: options.title ?? '新分区',
    x: secX,
    y: secY,
    width: secW,
    height: secH,
    color: options.color,
  });
  if (!created.section) return { db, section: null };

  const sectionId = created.section.id;
  const timestamp = now();
  const nextDb = withViewItems(
    created.db,
    created.db.viewItems.map((entry) => {
      if (!isViewCardItem(entry) || entry.viewId !== viewId || !targetIdSet.has(entry.id)) return entry;
      const baseX = isFiniteNonNegative(entry.posX) ? entry.posX : 24;
      const baseY = isFiniteNonNegative(entry.posY) ? entry.posY : 24;
      return {
        ...entry,
        parentItemId: sectionId,
        posX: Math.max(0, Math.round(baseX + shiftX)),
        posY: Math.max(0, Math.round(baseY + shiftY)),
        updatedAt: timestamp,
      };
    }),
  );
  return { db: nextDb, section: created.section };
}

/**
 * Heptabase 式分区自动整理（Tidy Grid）：把分区内卡片按干净网格整齐排列，并把分区框收合到贴合尺寸。
 */
export function tidyBoardSection(
  db: CrystalDb,
  sectionId: string,
  cardHeights: Readonly<Record<string, number>> = {},
): CrystalDb {
  const section = db.viewItems.find((entry) => entry.id === sectionId);
  if (!section || !isViewSectionItem(section)) return db;
  const children = sectionCardItems(db, section.viewId, sectionId);
  if (children.length === 0) return db;

  // 按当前阅读顺序（先按 64px 行带自上而下，同行自左而右；严格弱序可传递）
  const ordered = [...children].sort((a, b) => {
    const ay = isFiniteNonNegative(a.posY) ? a.posY : 0;
    const by = isFiniteNonNegative(b.posY) ? b.posY : 0;
    const rowDiff = Math.floor(ay / 64) - Math.floor(by / 64);
    if (rowDiff !== 0) return rowDiff;
    const ax = isFiniteNonNegative(a.posX) ? a.posX : 0;
    const bx = isFiniteNonNegative(b.posX) ? b.posX : 0;
    return ax - bx || ay - by;
  });

  const defaultCardHeight = 148;
  const gapX = 18;
  const gapY = 18;
  const columns = ordered.length <= 2 ? ordered.length : ordered.length <= 4 ? 2 : 3;

  const startX = section.posX + SECTION_PADDING;
  const startY = section.posY + SECTION_HEADER_HEIGHT + SECTION_PADDING;
  const posById = new Map<string, { x: number; y: number }>();

  let cursorY = startY;
  let maxRight = startX + BOARD_CARD_DEFAULT_WIDTH;
  for (let rowStart = 0; rowStart < ordered.length; rowStart += columns) {
    const row = ordered.slice(rowStart, rowStart + columns);
    let rowHeight = 0;
    let cursorX = startX;
    row.forEach((item) => {
      const w = boardCardWidthOf(item);
      const x = Math.round(cursorX);
      const y = Math.round(cursorY);
      posById.set(item.id, { x: Math.max(0, x), y: Math.max(0, y) });
      const rawH = cardHeights[item.id];
      const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : defaultCardHeight;
      rowHeight = Math.max(rowHeight, h);
      cursorX += w + gapX;
      maxRight = Math.max(maxRight, x + w);
    });
    cursorY += rowHeight + gapY;
  }

  const totalWidth = clampSectionWidth(Math.round(maxRight - section.posX + SECTION_PADDING)) ?? section.width;
  const totalHeight =
    clampSectionHeight(Math.round(cursorY - gapY - section.posY + SECTION_PADDING)) ?? section.height;

  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((entry) => {
      if (entry.id === sectionId && isViewSectionItem(entry)) {
        return { ...entry, width: totalWidth, height: totalHeight, updatedAt: timestamp };
      }
      if (!isViewCardItem(entry)) return entry;
      const pos = posById.get(entry.id);
      if (!pos) return entry;
      return { ...entry, posX: Math.max(0, pos.x), posY: Math.max(0, pos.y), updatedAt: timestamp };
    }),
  );
}

/**
 * 更新白板卡片的展示属性：三态折叠/摘要/展开、单卡自定义宽度、单卡位置锁定。
 */
export function updateBoardCardItem(
  db: CrystalDb,
  itemId: string,
  patch: { displayMode?: DisplayMode; width?: number | null; locked?: boolean },
): CrystalDb {
  const target = db.viewItems.find((entry) => entry.id === itemId);
  if (!target || !isViewCardItem(target)) return db;
  const view = db.views.find((entry) => entry.id === target.viewId);
  if (!view || view.viewType !== 'board') return db;

  return updateViewItem(db, itemId, (item) => {
    if (!isViewCardItem(item)) return null;
    let next = item;
    if (
      patch.displayMode !== undefined &&
      (patch.displayMode === 'folded' || patch.displayMode === 'compact' || patch.displayMode === 'full') &&
      patch.displayMode !== next.displayMode
    ) {
      next = { ...next, displayMode: patch.displayMode };
    }
    if (patch.width === null) {
      if (next.width !== undefined) {
        const { width: _resetWidth, ...rest } = next;
        next = rest;
      }
    } else if (typeof patch.width === 'number' && Number.isFinite(patch.width)) {
      const clamped = Math.round(
        Math.min(BOARD_CARD_MAX_WIDTH, Math.max(BOARD_CARD_MIN_WIDTH, patch.width)),
      );
      if (clamped !== next.width) {
        next = { ...next, width: clamped };
      }
    }
    if (patch.locked !== undefined) {
      const nextLocked = patch.locked === true;
      if (Boolean(next.locked) !== nextLocked) {
        if (nextLocked) {
          next = { ...next, locked: true };
        } else {
          const { locked: _unlocked, ...rest } = next;
          next = rest;
        }
      }
    }
    return next === item ? null : { ...next, updatedAt: now() };
  });
}

/** 整板布局锁定开关（写进 `views.config.boardLocked`）。 */
export function setBoardLocked(db: CrystalDb, viewId: string, locked: boolean): CrystalDb {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  const current = view.config?.boardLocked === true;
  if (current === locked) return db;
  const nextConfig: ViewConfig = { ...(view.config ?? {}) };
  if (locked) nextConfig.boardLocked = true;
  else delete nextConfig.boardLocked;
  const timestamp = now();
  return {
    ...db,
    views: db.views.map((entry) =>
      entry.id === viewId ? { ...entry, config: nextConfig, updatedAt: timestamp } : entry,
    ),
  };
}

/**
 * Heptabase 式多选卡片整理排列（Tidy Up）：把选中的未锁定卡片按网格 / 水平行 / 垂直列排齐。
 */
export function tidyBoardItems(
  db: CrystalDb,
  viewId: string,
  itemIds: readonly string[],
  mode: 'grid' | 'row' | 'column' = 'grid',
  cardHeights: Readonly<Record<string, number>> = {},
): CrystalDb {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return db;
  const idSet = new Set(itemIds);
  const targets = db.viewItems.filter(
    (entry): entry is ViewCardItem =>
      isViewCardItem(entry) && entry.viewId === viewId && idSet.has(entry.id) && !entry.locked,
  );
  if (targets.length < 2) return db;

  const ordered = [...targets].sort((a, b) => {
    const ay = isFiniteNonNegative(a.posY) ? a.posY : 0;
    const by = isFiniteNonNegative(b.posY) ? b.posY : 0;
    if (mode === 'row') {
      const ax = isFiniteNonNegative(a.posX) ? a.posX : 0;
      const bx = isFiniteNonNegative(b.posX) ? b.posX : 0;
      return ax - bx || ay - by;
    }
    if (mode === 'column') return ay - by;
    const rowDiff = Math.floor(ay / 64) - Math.floor(by / 64);
    if (rowDiff !== 0) return rowDiff;
    const ax = isFiniteNonNegative(a.posX) ? a.posX : 0;
    const bx = isFiniteNonNegative(b.posX) ? b.posX : 0;
    return ax - bx || ay - by;
  });

  const startX = Math.max(
    0,
    Math.round(Math.min(...ordered.map((item) => (isFiniteNonNegative(item.posX) ? item.posX : 24)))),
  );
  const startY = Math.max(
    0,
    Math.round(Math.min(...ordered.map((item) => (isFiniteNonNegative(item.posY) ? item.posY : 24)))),
  );
  const defaultCardHeight = 148;
  const gapX = 20;
  const gapY = 20;
  const columns =
    mode === 'row'
      ? ordered.length
      : mode === 'column'
        ? 1
        : ordered.length <= 2
          ? ordered.length
          : ordered.length <= 4
            ? 2
            : 3;

  const posById = new Map<string, { x: number; y: number }>();
  let cursorY = startY;
  for (let rowStart = 0; rowStart < ordered.length; rowStart += columns) {
    const row = ordered.slice(rowStart, rowStart + columns);
    let cursorX = startX;
    let rowHeight = 0;
    for (const item of row) {
      const w = boardCardWidthOf(item);
      const rawH = cardHeights[item.id];
      const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : defaultCardHeight;
      posById.set(item.id, { x: Math.max(0, Math.round(cursorX)), y: Math.max(0, Math.round(cursorY)) });
      cursorX += w + gapX;
      rowHeight = Math.max(rowHeight, h);
    }
    cursorY += rowHeight + gapY;
  }

  const timestamp = now();
  return withViewItems(
    db,
    db.viewItems.map((entry) => {
      if (!isViewCardItem(entry)) return entry;
      const pos = posById.get(entry.id);
      if (!pos) return entry;
      return { ...entry, posX: Math.max(0, pos.x), posY: Math.max(0, pos.y), updatedAt: timestamp };
    }),
  );
}

/**
 * Heptabase 式画布就地建卡：在白板指定世界坐标直接新建一张文档卡并挂载（归属当前白板主库）。
 */
export function createAndMountBoardCard(
  db: CrystalDb,
  viewId: string,
  input: { x: number; y: number; sectionId?: string | null; title?: string },
): { db: CrystalDb; card: NoteCard | null; item: ViewCardItem | null } {
  const view = db.views.find((entry) => entry.id === viewId);
  if (!view || view.viewType !== 'board') return { db, card: null, item: null };
  const title = input.title?.trim() || '新卡片';
  const card = makeNoteCard({
    libraryId: view.libraryId,
    doc: docFromPlainText(title),
  });
  let nextDb = insertCard(db, card);
  const validSectionId =
    input.sectionId &&
    nextDb.viewItems.some(
      (entry) => entry.id === input.sectionId && entry.viewId === view.id && isViewSectionItem(entry),
    )
      ? input.sectionId
      : null;
  const mounted = mountCardToView(nextDb, view.id, card.id, {
    sectionId: validSectionId,
    posX: clampPosition(input.x, 24),
    posY: clampPosition(input.y, 24),
  });
  return { db: mounted.db, card, item: mounted.item };
}

// ---------------------------------------------------------------------------
// 视图互通：白板 Section ⇄ 导图分支（v8「升级成导图 / 拆回白板」）
// ---------------------------------------------------------------------------

/** 同主库内不重名的视图标题：同名时追加「 2」「 3」后缀（迁移动作可反复点，不撞名）。 */
function uniqueViewTitle(db: CrystalDb, libraryId: string, base: string): string {
  const titles = new Set(
    db.views.filter((view) => view.libraryId === libraryId).map((view) => view.title),
  );
  if (!titles.has(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base} ${index}`;
    if (!titles.has(candidate)) return candidate;
  }
  return `${base} ${now()}`;
}

/**
 * 白板 → 导图骨架：同主库新建一张导图，把白板的 Section 一级分区映射成分支。
 *
 * - 根分支 = 主库名（createView 的既定行为）；每个 Section 生成一个一级子分支（顺序 = Section 顺序）；
 * - Section 直属卡片挂到对应分支下（parentItemId = 分支节点）；卡片的唯一主库与内容不变，
 *   跨库引用仍是软引用；同一张卡在本视图已挂载则跳过（duplicate 由 mountCardToView 兜底）；
 * - 白板上的自由卡片（不在任何分区里）不迁移：白板上的随手乱放不等于导图里的分支归属；
 * - 每次调用都生成新视图（标题重名自动加后缀），不做原位合并。
 */
export function createMindmapSkeletonFromBoard(
  db: CrystalDb,
  boardViewId: string,
): { db: CrystalDb; viewId: string | null } {
  const board = db.views.find((view) => view.id === boardViewId);
  if (!board || board.viewType !== 'board') return { db, viewId: null };
  if (!db.libraries.some((library) => library.id === board.libraryId)) return { db, viewId: null };

  const sections = sortByOrder(viewSectionItems(db, boardViewId));
  const created = createView(db, {
    libraryId: board.libraryId,
    title: uniqueViewTitle(db, board.libraryId, `${board.title} · 骨架`),
    viewType: 'mindmap',
  });
  let nextDb = created.db;
  const viewId = created.view.id;

  // createView 已建好根分支（标题 = 主库名）；没有根就无法挂卡片，直接返回空骨架视图
  const root = viewNodes(nextDb, viewId).find((node) => node.parentItemId === null);
  if (!root) return { db: nextDb, viewId };
  const cardIds = new Set(nextDb.cards.map((card) => card.id));

  for (const section of sections) {
    const added = addViewNode(nextDb, { viewId, parentItemId: root.id, title: section.title });
    if (!added.node) continue;
    nextDb = added.db;
    const branchId = added.node.id;
    for (const item of sectionCardItems(nextDb, boardViewId, section.id)) {
      if (!cardIds.has(item.cardId)) continue;
      const mounted = mountCardToView(nextDb, viewId, item.cardId, { parentItemId: branchId });
      nextDb = mounted.db;
    }
  }

  return { db: nextDb, viewId };
}

/** 导图拆成白板时，Section 两列网格的起点与间距（Section 默认 320 宽，留出 64 的手感间距）。 */
const FLATTEN_ORIGIN = 48;
const FLATTEN_COLUMNS = 2;
const FLATTEN_GAP_X = 64;
const FLATTEN_GAP_Y = 64;
/** 卡片在 Section 内纵向步进（与 mountCardToView 的自动落点一致）。 */
const FLATTEN_CARD_STEP_Y = SECTION_CARD_STEP_Y;
/** 白板卡片的参考高度（与 BoardView 的默认卡高 148px 对齐，只用于估算 Section 高度）。 */
const FLATTEN_CARD_HEIGHT = 148;

/** Section 高度按卡片数自动扩展：默认 240，卡片多了跟着长，保证卡片不溢出分区。 */
function flattenSectionHeight(cardCount: number): number {
  return Math.max(
    DEFAULT_SECTION_HEIGHT,
    SECTION_CARD_INSET_Y + Math.max(0, cardCount - 1) * FLATTEN_CARD_STEP_Y + FLATTEN_CARD_HEIGHT + SECTION_PADDING,
  );
}

/**
 * 导图 → 白板分区：同主库新建一块白板，把根分支的一级子分支映射成 Section。
 *
 * - 每个一级分支生成一个 Section（标题 = 分支标题），两列网格排布，色板按 SECTION_COLORS 轮转；
 *   Section 高度按直属卡片数自动扩展，行高取本行最大高度，保证区块互不重叠；
 * - 分支直属卡片生成白板卡片项并放进对应 Section（落点复用 mountCardToView 的区内步进）；
 *   卡片唯一主库与内容不变，跨库归属不变；
 * - 深层分支的卡片不迁移（只保留一级骨架；v8 的「拆回白板」是粗粒度重排，不是无损双向同步）；
 * - 没有一级分支时退化：根节点直属卡片平铺进一个「未分叉」Section；连卡片也没有就只建空板；
 * - 每次调用都生成新视图（标题重名自动加后缀）。
 */
export function flattenMindmapToBoard(
  db: CrystalDb,
  mindmapViewId: string,
): { db: CrystalDb; viewId: string | null } {
  const mindmap = db.views.find((view) => view.id === mindmapViewId);
  if (!mindmap || mindmap.viewType !== 'mindmap') return { db, viewId: null };
  if (!db.libraries.some((library) => library.id === mindmap.libraryId)) {
    return { db, viewId: null };
  }

  const created = createView(db, {
    libraryId: mindmap.libraryId,
    title: uniqueViewTitle(db, mindmap.libraryId, `${mindmap.title} · 分区`),
    viewType: 'board',
  });
  let nextDb = created.db;
  const viewId = created.view.id;

  const nodes = sortByOrder(viewNodes(nextDb, mindmapViewId));
  const root = nodes.find((node) => node.parentItemId === null);
  const branches = root ? nodes.filter((node) => node.parentItemId === root.id) : [];

  const cardsByParent = new Map<string, ViewCardItem[]>();
  for (const item of viewCardItems(nextDb, mindmapViewId)) {
    if (!item.parentItemId) continue;
    const bucket = cardsByParent.get(item.parentItemId);
    if (bucket) bucket.push(item);
    else cardsByParent.set(item.parentItemId, [item]);
  }
  const cardsOf = (parentId: string): ViewCardItem[] =>
    sortByOrder(cardsByParent.get(parentId) ?? []);
  const cardIds = new Set(nextDb.cards.map((card) => card.id));

  // 一级分支 → 分区；没有一级分支时退化成「未分叉」分区（只收根直属卡片）
  const groups: Array<{ title: string; cards: ViewCardItem[] }> = branches.map((branch) => ({
    title: branch.title,
    cards: cardsOf(branch.id),
  }));
  if (groups.length === 0) {
    const rootCards = root ? cardsOf(root.id) : [];
    if (rootCards.length > 0) groups.push({ title: '未分叉', cards: rootCards });
  }

  // 先按卡片数算每块高度，再算行高 / 行距，最后落坐标（两列网格，互不重叠）
  const heights = groups.map((group) => flattenSectionHeight(group.cards.length));
  const rowHeights: number[] = [];
  for (let index = 0; index < groups.length; index += 1) {
    const row = Math.floor(index / FLATTEN_COLUMNS);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, heights[index]);
  }
  const rowOffsets: number[] = [];
  let cursorY = FLATTEN_ORIGIN;
  for (let row = 0; row < rowHeights.length; row += 1) {
    rowOffsets[row] = cursorY;
    cursorY += rowHeights[row] + FLATTEN_GAP_Y;
  }

  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    const column = index % FLATTEN_COLUMNS;
    const row = Math.floor(index / FLATTEN_COLUMNS);
    const sectionResult = createBoardSection(nextDb, {
      viewId,
      title: group.title,
      x: FLATTEN_ORIGIN + column * (DEFAULT_SECTION_WIDTH + FLATTEN_GAP_X),
      y: rowOffsets[row],
      width: DEFAULT_SECTION_WIDTH,
      height: heights[index],
      // 色板轮转：相邻分区一眼能分开，又不做语义映射
      color: SECTION_COLORS[index % SECTION_COLORS.length],
    });
    if (!sectionResult.section) continue;
    nextDb = sectionResult.db;
    const sectionId = sectionResult.section.id;
    for (const item of group.cards) {
      if (!cardIds.has(item.cardId)) continue;
      const mounted = mountCardToView(nextDb, viewId, item.cardId, { sectionId });
      nextDb = mounted.db;
    }
  }

  return { db: nextDb, viewId };
}

// ---------------------------------------------------------------------------
// 视图项：卡片挂载 / 移出
// ---------------------------------------------------------------------------

/**
 * 白板自动错位摆放：3 列网格，从左上开始找空位。
 * 不用随机坐标（不可复现、可能叠在一起）；也不总是从 (24,24) 起步（新卡会盖住旧卡）。
 */
function autoBoardPosition(items: readonly ViewCardItem[]): { posX: number; posY: number } {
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

// ---------------------------------------------------------------------------
// 视图项：导图分支节点
// ---------------------------------------------------------------------------

/**
 * 新增导图分支。
 * - `parentItemId` 为 null 时只允许"视图还没有根"的抢救场景（正常根由 createView 建）；
 * - 新分支默认标题「新分支」；根节点缺省标题 = 主库名；
 * - 父节点自动展开（isCollapsed = false）——刚加的子分支必须看得见。
 */
export function addViewNode(
  db: CrystalDb,
  input: { viewId: string; parentItemId: string | null; title?: string; id?: string },
): { db: CrystalDb; node: ViewNodeItem | null } {
  const view = db.views.find((item) => item.id === input.viewId);
  if (!view || view.viewType !== 'mindmap') return { db, node: null };

  const nodes = viewNodes(db, view.id);
  const parent = input.parentItemId
    ? nodes.find((node) => node.id === input.parentItemId)
    : undefined;
  if (input.parentItemId && !parent) return { db, node: null };
  if (!parent && nodes.some((node) => node.parentItemId === null)) {
    // 已经有根了，不允许再造第二个根（"恰好 1 个根"）。
    return { db, node: null };
  }

  const library = db.libraries.find((item) => item.id === view.libraryId);
  const fallbackTitle = parent ? '新分支' : (library?.title ?? view.title);
  const title = (input.title ?? fallbackTitle).trim() || fallbackTitle;
  const parentItemId = parent ? parent.id : null;
  const timestamp = now();
  const id =
    input.id && !db.viewItems.some((item) => item.id === input.id) ? input.id : newId('vi');

  const node: ViewNodeItem = {
    id,
    viewId: view.id,
    itemKind: 'node',
    parentItemId,
    title,
    isCollapsed: false,
    sortOrder: appendSiblingOrder(
      db.viewItems.filter((item) => item.viewId === view.id && item.parentItemId === parentItemId),
    ),
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const viewItems = parent
    ? db.viewItems
        .map((item) =>
          item.id === parent.id && isViewNodeItem(item)
            ? { ...item, isCollapsed: false, updatedAt: timestamp }
            : item,
        )
        .concat(node)
    : [...db.viewItems, node];

  return { db: { ...db, viewItems }, node };
}

/**
 * 新增同级分支：根节点没有同级（"中心节点"是唯一根），返回 null。
 * 对照 XMind 语义：默认插在当前选中节点正下方（after），传 before 则插在正上方。
 */
export function addSiblingViewNode(
  db: CrystalDb,
  itemId: string,
  title?: string,
  position: 'after' | 'before' = 'after',
): { db: CrystalDb; node: ViewNodeItem | null } {
  const target = db.viewItems.find((item) => item.id === itemId);
  if (!target || !isViewNodeItem(target) || target.parentItemId === null) return { db, node: null };
  const view = db.views.find((item) => item.id === target.viewId);
  if (!view || view.viewType !== 'mindmap') return { db, node: null };

  const siblings = sortByOrder(
    viewNodes(db, view.id).filter((item) => item.parentItemId === target.parentItemId),
  );
  const index = siblings.findIndex((item) => item.id === target.id);
  const fallbackTitle = '新分支';
  const resolvedTitle = (title ?? fallbackTitle).trim() || fallbackTitle;
  const timestamp = now();
  const id = newId('vi');

  let prevOrder: string | null = null;
  let nextOrder: string | null = null;
  let insertAt = siblings.length;
  if (index >= 0) {
    if (position === 'before') {
      insertAt = index;
      prevOrder = index > 0 ? siblings[index - 1]!.sortOrder : null;
      nextOrder = siblings[index]!.sortOrder;
    } else {
      insertAt = index + 1;
      prevOrder = siblings[index]!.sortOrder;
      nextOrder = index < siblings.length - 1 ? siblings[index + 1]!.sortOrder : null;
    }
  } else {
    prevOrder = siblings.at(-1)?.sortOrder ?? null;
  }

  let sortOrder: string;
  let reindexed: Map<string, string> | null = null;
  try {
    sortOrder = orderBetween(prevOrder, nextOrder);
  } catch (error) {
    if (!(error instanceof OrderExhausted)) throw error;
    const keys = orderSequence(siblings.length + 1);
    sortOrder = keys[insertAt]!;
    reindexed = new Map<string, string>();
    siblings.forEach((sib, idx) => {
      reindexed!.set(sib.id, keys[idx < insertAt ? idx : idx + 1]!);
    });
  }

  const node: ViewNodeItem = {
    id,
    viewId: view.id,
    itemKind: 'node',
    parentItemId: target.parentItemId,
    title: resolvedTitle,
    isCollapsed: false,
    sortOrder,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const viewItems = db.viewItems
    .map((item) => {
      let next = item;
      if (next.id === target.parentItemId && isViewNodeItem(next) && next.isCollapsed) {
        next = { ...next, isCollapsed: false, updatedAt: timestamp };
      }
      const reindexedKey = reindexed?.get(next.id);
      if (reindexedKey) {
        next = { ...next, sortOrder: reindexedKey };
      }
      return next;
    })
    .concat(node);

  return { db: { ...db, viewItems }, node };
}

/** 导图节点样式局部补丁（传 null 表示清除该自定义覆盖、回落画布主题）。 */
export interface ViewNodeStylePatch {
  color?: NodeColor | null;
  shape?: NodeShape | null;
  fontSize?: NodeFontSize | null;
  bold?: boolean | null;
  italic?: boolean | null;
  strike?: boolean | null;
  marker?: NodeMarker | null;
}

/** 更新导图节点样式（颜色 / 形状 / 字号 / 粗斜删除线 / 轻量标记）。 */
export function updateViewNodeStyle(
  db: CrystalDb,
  itemId: string,
  patch: ViewNodeStylePatch,
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node)) return db;

  if (patch.color !== undefined && patch.color !== null && !NODE_COLORS.includes(patch.color)) return db;
  if (patch.shape !== undefined && patch.shape !== null && !NODE_SHAPES.includes(patch.shape)) return db;
  if (patch.fontSize !== undefined && patch.fontSize !== null && !NODE_FONT_SIZES.includes(patch.fontSize)) {
    return db;
  }
  if (patch.marker !== undefined && patch.marker !== null && !NODE_MARKERS.includes(patch.marker)) {
    return db;
  }

  const next: ViewNodeItem = { ...node };
  let changed = false;

  const setOpt = <K extends 'color' | 'shape' | 'fontSize' | 'marker'>(
    key: K,
    val: ViewNodeItem[K] | null | undefined,
  ) => {
    if (val === undefined) return;
    const resolved = val === null ? undefined : val;
    if (next[key] === resolved) return;
    changed = true;
    if (resolved === undefined) delete next[key];
    else next[key] = resolved;
  };
  const setBool = <K extends 'bold' | 'italic' | 'strike'>(
    key: K,
    val: boolean | null | undefined,
  ) => {
    if (val === undefined) return;
    const resolved = val ? true : undefined;
    if (next[key] === resolved) return;
    changed = true;
    if (resolved === undefined) delete next[key];
    else next[key] = true;
  };

  setOpt('color', patch.color);
  setOpt('shape', patch.shape);
  setOpt('fontSize', patch.fontSize);
  setOpt('marker', patch.marker);
  setBool('bold', patch.bold);
  setBool('italic', patch.italic);
  setBool('strike', patch.strike);

  if (!changed) return db;
  next.updatedAt = now();
  return withViewItems(
    db,
    db.viewItems.map((item) => (item.id === itemId ? next : item)),
  );
}

/** 清除节点上的全部自定义样式覆盖，回落画布主题默认样式。 */
export function resetViewNodeStyle(db: CrystalDb, itemId: string): CrystalDb {
  return updateViewNodeStyle(db, itemId, {
    color: null,
    shape: null,
    fontSize: null,
    bold: null,
    italic: null,
    strike: null,
    marker: null,
  });
}

/** 把选中节点的视觉样式（颜色/形状/字号/文字样式）一键同步到全部同级兄弟节点。 */
export function applyNodeStyleToSiblings(db: CrystalDb, itemId: string): CrystalDb {
  const source = db.viewItems.find((item) => item.id === itemId);
  if (!source || !isViewNodeItem(source) || source.parentItemId === null) return db;
  const timestamp = now();
  let changed = false;
  const viewItems = db.viewItems.map((item) => {
    if (
      !isViewNodeItem(item) ||
      item.viewId !== source.viewId ||
      item.parentItemId !== source.parentItemId ||
      item.id === source.id
    ) {
      return item;
    }
    const next: ViewNodeItem = { ...item };
    let localChanged = false;
    for (const key of ['color', 'shape', 'fontSize', 'bold', 'italic', 'strike'] as const) {
      if (next[key] !== source[key]) {
        localChanged = true;
        if (source[key] === undefined) delete next[key];
        else (next as unknown as Record<string, unknown>)[key] = source[key];
      }
    }
    if (!localChanged) return item;
    changed = true;
    next.updatedAt = timestamp;
    return next;
  });
  return changed ? withViewItems(db, viewItems) : db;
}

/** 设置或清除导图节点的强调色（对照 XMind 节点换色突出重点；null = 恢复默认）。 */
export function setViewNodeColor(
  db: CrystalDb,
  itemId: string,
  color: NodeColor | null,
): CrystalDb {
  return updateViewNodeStyle(db, itemId, { color });
}

/** 更新导图画布全局样式（主题 / 全局节点形状字号字体 / 彩虹分支 / 自由布局 / 编号 / 连线 / 背景 / 密度）。 */
export function setMindmapStyle(
  db: CrystalDb,
  viewId: string,
  patch: Partial<MindmapStyleConfig>,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const current = mindmapStyleOf(view);
  const next: Required<MindmapStyleConfig> = {
    theme:
      patch.theme && MINDMAP_THEMES.includes(patch.theme) ? patch.theme : current.theme,
    lineStyle:
      patch.lineStyle && MINDMAP_LINE_STYLES.includes(patch.lineStyle)
        ? patch.lineStyle
        : current.lineStyle,
    lineWidth:
      patch.lineWidth && MINDMAP_LINE_WIDTHS.includes(patch.lineWidth)
        ? patch.lineWidth
        : current.lineWidth,
    bgPattern:
      patch.bgPattern && MINDMAP_BG_PATTERNS.includes(patch.bgPattern)
        ? patch.bgPattern
        : current.bgPattern,
    bgColor:
      patch.bgColor && MINDMAP_BG_COLORS.includes(patch.bgColor)
        ? patch.bgColor
        : current.bgColor,
    density:
      patch.density && MINDMAP_DENSITIES.includes(patch.density)
        ? patch.density
        : current.density,
    nodeShape:
      patch.nodeShape && MINDMAP_GLOBAL_NODE_SHAPES.includes(patch.nodeShape)
        ? patch.nodeShape
        : current.nodeShape,
    fontSize:
      patch.fontSize && NODE_FONT_SIZES.includes(patch.fontSize)
        ? patch.fontSize
        : current.fontSize,
    fontFamily:
      patch.fontFamily && MINDMAP_FONT_FAMILIES.includes(patch.fontFamily)
        ? patch.fontFamily
        : current.fontFamily,
    rainbowBranches:
      typeof patch.rainbowBranches === 'boolean'
        ? patch.rainbowBranches
        : current.rainbowBranches,
    freeBranchLayout:
      typeof patch.freeBranchLayout === 'boolean'
        ? patch.freeBranchLayout
        : current.freeBranchLayout,
    autoNumbering:
      typeof patch.autoNumbering === 'boolean'
        ? patch.autoNumbering
        : current.autoNumbering,
  };
  const existing = view.config?.mindmapStyle;
  if (
    existing &&
    existing.theme === next.theme &&
    existing.lineStyle === next.lineStyle &&
    existing.lineWidth === next.lineWidth &&
    existing.bgPattern === next.bgPattern &&
    existing.bgColor === next.bgColor &&
    existing.density === next.density &&
    existing.nodeShape === next.nodeShape &&
    existing.fontSize === next.fontSize &&
    existing.fontFamily === next.fontFamily &&
    existing.rainbowBranches === next.rainbowBranches &&
    existing.freeBranchLayout === next.freeBranchLayout &&
    existing.autoNumbering === next.autoNumbering
  ) {
    return db;
  }
  return updateViewConfig(db, viewId, (config) => ({ ...config, mindmapStyle: next }));
}

/** 清除导图内全部节点的个体视觉覆盖（保留语义 marker），统一回归画布全局样式。 */
export function resetAllViewNodeStyles(db: CrystalDb, viewId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const timestamp = now();
  let changed = false;
  const viewItems = db.viewItems.map((item) => {
    if (!isViewNodeItem(item) || item.viewId !== viewId) return item;
    if (
      item.color === undefined &&
      item.shape === undefined &&
      item.fontSize === undefined &&
      item.bold === undefined &&
      item.italic === undefined &&
      item.strike === undefined
    ) {
      return item;
    }
    changed = true;
    const next: ViewNodeItem = { ...item, updatedAt: timestamp };
    delete next.color;
    delete next.shape;
    delete next.fontSize;
    delete next.bold;
    delete next.italic;
    delete next.strike;
    return next;
  });
  return changed ? withViewItems(db, viewItems) : db;
}

const FREE_OFFSET_LIMIT = 4000;

function sanitizeFreeOffset(
  offset: { x: number; y: number } | null,
): { x: number; y: number } | undefined {
  if (!offset) return undefined;
  if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y)) return undefined;
  const x = Math.round(Math.max(-FREE_OFFSET_LIMIT, Math.min(FREE_OFFSET_LIMIT, offset.x)));
  const y = Math.round(Math.max(-FREE_OFFSET_LIMIT, Math.min(FREE_OFFSET_LIMIT, offset.y)));
  if (x === 0 && y === 0) return undefined;
  return { x, y };
}

/** 设置或清除单个非根分支在「分支自由布局」下的相对偏移量与侧向。 */
export function setViewNodeFreePosition(
  db: CrystalDb,
  itemId: string,
  offset: { x: number; y: number } | null,
  freeSide?: 'left' | 'right' | null,
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node) || node.parentItemId === null) return db;
  const view = db.views.find((item) => item.id === node.viewId);
  if (!view || view.viewType !== 'mindmap') return db;

  const resolvedOffset = sanitizeFreeOffset(offset);
  const resolvedSide =
    freeSide === undefined
      ? node.freeSide
      : freeSide === 'left' || freeSide === 'right'
        ? freeSide
        : undefined;

  const sameOffset =
    (!node.freeOffset && !resolvedOffset) ||
    Boolean(
      node.freeOffset &&
        resolvedOffset &&
        node.freeOffset.x === resolvedOffset.x &&
        node.freeOffset.y === resolvedOffset.y,
    );
  const sameSide = node.freeSide === resolvedSide;
  if (sameOffset && sameSide) return db;

  const next: ViewNodeItem = { ...node, updatedAt: now() };
  if (resolvedOffset) next.freeOffset = resolvedOffset;
  else delete next.freeOffset;
  if (resolvedSide) next.freeSide = resolvedSide;
  else delete next.freeSide;

  return withViewItems(
    db,
    db.viewItems.map((item) => (item.id === itemId ? next : item)),
  );
}

/** 一键清空导图全部节点的自由偏移与锁定侧向，恢复自动布局整齐排布。 */
export function resetMindmapFreePositions(db: CrystalDb, viewId: string): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const timestamp = now();
  let changed = false;
  const viewItems = db.viewItems.map((item) => {
    if (!isViewNodeItem(item) || item.viewId !== viewId) return item;
    if (item.freeOffset === undefined && item.freeSide === undefined) return item;
    changed = true;
    const next: ViewNodeItem = { ...item, updatedAt: timestamp };
    delete next.freeOffset;
    delete next.freeSide;
    return next;
  });
  return changed ? withViewItems(db, viewItems) : db;
}

/**
 * 复制导图分支及其整棵子树（对照 XMind ⌘D 复制 / ⌘C+⌘V 粘贴分支）：
 * - 若未指定 targetParentId：作为源节点的紧邻下一个同级节点插入（根节点不可原地复制）；
 * - 若指定 targetParentId：作为目标父节点的子分支追加到末尾（支持跨父级粘贴，目标折叠时自动展开）。
 */
export function duplicateViewNodeSubtree(
  db: CrystalDb,
  sourceNodeId: string,
  targetParentId?: string | null,
): { db: CrystalDb; rootNode: ViewNodeItem | null } {
  const source = db.viewItems.find((item) => item.id === sourceNodeId);
  if (!source || !isViewNodeItem(source)) return { db, rootNode: null };
  const view = db.views.find((item) => item.id === source.viewId);
  if (!view || view.viewType !== 'mindmap') return { db, rootNode: null };

  const allNodes = viewNodes(db, view.id);
  const destParentId = targetParentId !== undefined ? targetParentId : source.parentItemId;
  if (!destParentId) return { db, rootNode: null };
  const destParent = allNodes.find((n) => n.id === destParentId);
  if (!destParent) return { db, rootNode: null };

  const childrenMap = new Map<string, ViewNodeItem[]>();
  for (const n of allNodes) {
    if (!n.parentItemId) continue;
    const bucket = childrenMap.get(n.parentItemId);
    if (bucket) bucket.push(n);
    else childrenMap.set(n.parentItemId, [n]);
  }
  for (const [key, list] of childrenMap) childrenMap.set(key, sortByOrder(list));

  const siblings = sortByOrder(allNodes.filter((n) => n.parentItemId === destParentId));
  let rootOrder: string;
  let reindexedSiblings: Map<string, string> | null = null;
  if (targetParentId === undefined) {
    const idx = siblings.findIndex((n) => n.id === source.id);
    const insertAt = idx >= 0 ? idx + 1 : siblings.length;
    const prevOrder = idx >= 0 ? siblings[idx]!.sortOrder : (siblings.at(-1)?.sortOrder ?? null);
    const nextOrder = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1]!.sortOrder : null;
    try {
      rootOrder = orderBetween(prevOrder, nextOrder);
    } catch (error) {
      if (!(error instanceof OrderExhausted)) throw error;
      const keys = orderSequence(siblings.length + 1);
      rootOrder = keys[insertAt]!;
      reindexedSiblings = new Map<string, string>();
      siblings.forEach((sib, sIdx) => {
        reindexedSiblings!.set(sib.id, keys[sIdx < insertAt ? sIdx : sIdx + 1]!);
      });
    }
  } else {
    rootOrder = appendSiblingOrder(siblings);
  }

  const timestamp = now();
  const cloned: ViewNodeItem[] = [];
  const visited = new Set<string>();

  const cloneRec = (orig: ViewNodeItem, parentId: string, sortOrder: string): ViewNodeItem => {
    visited.add(orig.id);
    const copy: ViewNodeItem = {
      ...orig,
      id: newId('vi'),
      parentItemId: parentId,
      sortOrder,
      isCollapsed: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    delete copy.freeOffset;
    delete copy.freeSide;
    cloned.push(copy);
    const kids = (childrenMap.get(orig.id) ?? []).filter((c) => !visited.has(c.id));
    if (kids.length > 0) {
      const orders = orderSequence(kids.length);
      kids.forEach((kid, idx) => cloneRec(kid, copy.id, orders[idx]!));
    }
    return copy;
  };

  const clonedRoot = cloneRec(source, destParentId, rootOrder);

  const viewItems = db.viewItems
    .map((item) => {
      let next = item;
      if (next.id === destParentId && isViewNodeItem(next) && next.isCollapsed) {
        next = { ...next, isCollapsed: false, updatedAt: timestamp };
      }
      const reindexedKey = reindexedSiblings?.get(next.id);
      if (reindexedKey) {
        next = { ...next, sortOrder: reindexedKey };
      }
      return next;
    })
    .concat(cloned);

  return { db: { ...db, viewItems }, rootNode: clonedRoot };
}

/**
 * 移动导图分支到新父节点 / 调整兄弟顺序（对照 XMind 拖拽节点重组）。
 * - 不可移动根节点；
 * - 不可移到自身或自身的任意后代（防成环）；
 * - beforeNodeId 命中目标父节点下的兄弟节点时插在它前面，否则追加到末尾；
 * - 目标父节点处于折叠态时自动展开。
 */
export function moveViewNode(
  db: CrystalDb,
  nodeId: string,
  targetParentId: string,
  beforeNodeId?: string | null,
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === nodeId);
  if (!node || !isViewNodeItem(node) || node.parentItemId === null) return db;
  const targetParent = db.viewItems.find((item) => item.id === targetParentId);
  if (!targetParent || !isViewNodeItem(targetParent) || targetParent.viewId !== node.viewId) {
    return db;
  }
  const view = db.views.find((item) => item.id === node.viewId);
  if (!view || view.viewType !== 'mindmap') return db;

  const nodes = viewNodes(db, node.viewId);
  const subtree = collectNodeSubtree(nodes, node.id);
  if (subtree.has(targetParentId)) return db;

  const siblings = sortByOrder(
    nodes.filter((item) => item.parentItemId === targetParentId && item.id !== node.id),
  );
  const beforeIndex = beforeNodeId
    ? siblings.findIndex((item) => item.id === beforeNodeId)
    : -1;
  const insertIndex = beforeIndex >= 0 ? beforeIndex : siblings.length;
  const previous = insertIndex > 0 ? siblings[insertIndex - 1] : undefined;
  const next = siblings[insertIndex];

  // 同父且相对位置没变 → no-op
  if (node.parentItemId === targetParentId) {
    const currentSiblings = sortByOrder(
      nodes.filter((item) => item.parentItemId === targetParentId),
    );
    const currentIndex = currentSiblings.findIndex((item) => item.id === node.id);
    if (currentIndex === insertIndex) return db;
  }

  let sortOrder: string;
  let reindexed: Map<string, string> | null = null;
  try {
    sortOrder = orderBetween(previous?.sortOrder ?? null, next?.sortOrder ?? null);
  } catch (err) {
    if (err instanceof OrderExhausted) {
      const desired = [...siblings];
      desired.splice(insertIndex, 0, node);
      const keys = orderSequence(desired.length);
      reindexed = new Map(desired.map((item, i) => [item.id, keys[i]!]));
      sortOrder = reindexed.get(node.id)!;
    } else {
      throw err;
    }
  }

  const timestamp = now();
  const viewItems = db.viewItems.map((entry) => {
    if (!isViewNodeItem(entry)) return entry;
    if (entry.id === node.id) {
      const moved: ViewNodeItem = { ...entry, parentItemId: targetParentId, sortOrder, updatedAt: timestamp };
      delete moved.freeOffset;
      delete moved.freeSide;
      return moved;
    }
    if (entry.id === targetParentId && entry.isCollapsed) {
      return { ...entry, isCollapsed: false, updatedAt: timestamp };
    }
    if (reindexed && reindexed.has(entry.id)) {
      return { ...entry, sortOrder: reindexed.get(entry.id)!, updatedAt: timestamp };
    }
    return entry;
  });
  return withViewItems(db, viewItems);
}

/** 同级上移 / 下移一个位置（对照 XMind Alt+↑ / Alt+↓）。 */
export function reorderViewNode(
  db: CrystalDb,
  nodeId: string,
  direction: 'up' | 'down',
): CrystalDb {
  const node = db.viewItems.find((item) => item.id === nodeId);
  if (!node || !isViewNodeItem(node) || node.parentItemId === null) return db;
  const siblings = sortByOrder(
    viewNodes(db, node.viewId).filter((item) => item.parentItemId === node.parentItemId),
  );
  const index = siblings.findIndex((item) => item.id === node.id);
  if (index < 0) return db;
  if (direction === 'up') {
    if (index === 0) return db;
    return moveViewNode(db, node.id, node.parentItemId, siblings[index - 1]!.id);
  }
  if (index >= siblings.length - 1) return db;
  const afterNext = siblings[index + 2]?.id ?? null;
  return moveViewNode(db, node.id, node.parentItemId, afterNext);
}

/** 切换导图布局结构（mindmap 左右平衡 / logic 向右逻辑图 / org 向下组织图）。 */
export function setMindmapLayout(
  db: CrystalDb,
  viewId: string,
  layout: MindmapLayoutMode,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  if (!(MINDMAP_LAYOUT_MODES as readonly string[]).includes(layout)) return db;
  if (mindmapLayoutOf(view) === layout && view.config?.mindmapLayout === layout) return db;
  return updateViewConfig(db, viewId, (config) => ({ ...config, mindmapLayout: layout }));
}

/** 一键折叠 / 展开导图所有非根分支（对照 XMind 全部收起 / 全部展开）。 */
export function setAllViewNodesCollapsed(
  db: CrystalDb,
  viewId: string,
  collapsed: boolean,
): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  const nodes = viewNodes(db, viewId);
  const parentIds = new Set(nodes.map((node) => node.parentItemId).filter(Boolean));
  let changed = false;
  const timestamp = now();
  const viewItems = db.viewItems.map((item) => {
    if (!isViewNodeItem(item) || item.viewId !== viewId) return item;
    // 根节点不折叠（否则整张图只剩一个孤根）
    if (item.parentItemId === null) {
      if (item.isCollapsed) {
        changed = true;
        return { ...item, isCollapsed: false, updatedAt: timestamp };
      }
      return item;
    }
    if (!parentIds.has(item.id)) return item;
    if (Boolean(item.isCollapsed) === collapsed) return item;
    changed = true;
    return { ...item, isCollapsed: collapsed, updatedAt: timestamp };
  });
  return changed ? withViewItems(db, viewItems) : db;
}

// ---------------------------------------------------------------------------
// 导图卡片叶子：跨分支拖动 + 显示比例（v3.2）
// ---------------------------------------------------------------------------

/**
 * 把挂在一张导图分支上的卡片移到另一个分支 / 同一分支的某个位置。
 * - 只处理导图；item 必须是同视图卡片项，targetNode 必须是同视图分支；
 * - beforeItemId 命中目标分支下的卡片就插到它前面，否则追加到末尾；
 * - 重新计算 sortOrder（一次写入），parentItemId 改到目标分支；无变化时原样返回。
 */
export function moveViewCardToNode(
  db: CrystalDb,
  itemId: string,
  targetNodeId: string,
  beforeItemId?: string | null,
): CrystalDb {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  if (!item || !isViewCardItem(item)) return db;
  const target = db.viewItems.find((entry) => entry.id === targetNodeId);
  if (!target || !isViewNodeItem(target) || target.viewId !== item.viewId) return db;
  const view = db.views.find((entry) => entry.id === item.viewId);
  if (!view || view.viewType !== 'mindmap') return db;

  const siblings = sortByOrder(
    db.viewItems.filter(
      (entry): entry is ViewCardItem =>
        entry.viewId === item.viewId &&
        isViewCardItem(entry) &&
        entry.parentItemId === targetNodeId &&
        entry.id !== itemId,
    ),
  );
  const beforeIndex = beforeItemId
    ? siblings.findIndex((entry) => entry.id === beforeItemId)
    : -1;
  const insertIndex = beforeIndex >= 0 ? beforeIndex : siblings.length;
  const previous = insertIndex > 0 ? siblings[insertIndex - 1] : undefined;
  const next = siblings[insertIndex];
  let sortOrder: string;
  let reindexed: Map<string, string> | null = null;
  try {
    sortOrder = orderBetween(previous?.sortOrder ?? null, next?.sortOrder ?? null);
  } catch (error) {
    if (!(error instanceof OrderExhausted)) throw error;
    const keys = orderSequence(siblings.length + 1);
    sortOrder = keys[insertIndex]!;
    reindexed = new Map<string, string>();
    siblings.forEach((sib, sIdx) => {
      reindexed!.set(sib.id, keys[sIdx < insertIndex ? sIdx : sIdx + 1]!);
    });
  }

  if (
    !reindexed &&
    item.parentItemId === targetNodeId &&
    item.sortOrder === sortOrder &&
    (beforeIndex < 0 || insertIndex === siblings.length)
  ) {
    return db;
  }

  const timestamp = now();
  const viewItems = db.viewItems.map((entry) => {
    if (entry.id === itemId && isViewCardItem(entry)) {
      return { ...entry, parentItemId: targetNodeId, sortOrder, updatedAt: timestamp };
    }
    const nextKey = reindexed?.get(entry.id);
    if (nextKey) return { ...entry, sortOrder: nextKey };
    return entry;
  });
  // 目标分支折叠时卡片拖进去会“消失”，顺手展开（与 mountCardToView 一致）
  const expanded = target.isCollapsed
    ? viewItems.map((entry) =>
        entry.id === targetNodeId && isViewNodeItem(entry)
          ? { ...entry, isCollapsed: false, updatedAt: timestamp }
          : entry,
      )
    : viewItems;
  return { ...db, viewItems: expanded };
}

/** 导图叶片卡片显示比例：0.7–1.4，未变化时原样返回。 */
export function setMindmapCardScale(db: CrystalDb, viewId: string, scale: number): CrystalDb {
  const view = db.views.find((item) => item.id === viewId);
  if (!view || view.viewType !== 'mindmap') return db;
  if (!Number.isFinite(scale)) return db;
  const clamped = Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, scale));
  // 保留两位小数：滑条 5% 步进，避免 0.7000000001 这类噪声触发重复落盘
  const next = Math.round(clamped * 100) / 100;
  if (Math.abs(mindmapCardScaleOf(view) - next) < 0.001) return db;
  return updateViewConfig(db, viewId, (config) => ({ ...config, mindmapCardScale: next }));
}

export function renameViewNode(db: CrystalDb, itemId: string, title: string): CrystalDb {
  const trimmed = title.trim();
  if (!trimmed) return db;
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node) || node.title === trimmed) return db;
  return withViewItems(
    db,
    db.viewItems.map((item) =>
      item.id === itemId && isViewNodeItem(item)
        ? { ...item, title: trimmed, updatedAt: now() }
        : item,
    ),
  );
}

/** 折叠 / 展开分支。`collapsed` 省略 = 切换；显式传值便于"全部展开"这类批量动作。 */
export function toggleViewNodeCollapsed(db: CrystalDb, itemId: string, collapsed?: boolean): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node)) return db;
  const next = collapsed === undefined ? !node.isCollapsed : collapsed;
  if (Boolean(node.isCollapsed) === next) return db;
  return withViewItems(
    db,
    db.viewItems.map((item) =>
      item.id === itemId && isViewNodeItem(item)
        ? { ...item, isCollapsed: next, updatedAt: now() }
        : item,
    ),
  );
}

/** 收集某分支节点及其全部后代节点 id（成环保护）。 */
function collectNodeSubtree(nodes: readonly ViewNodeItem[], rootId: string): Set<string> {
  const childrenOf = new Map<string, ViewNodeItem[]>();
  for (const node of nodes) {
    if (!node.parentItemId) continue;
    const bucket = childrenOf.get(node.parentItemId);
    if (bucket) bucket.push(node);
    else childrenOf.set(node.parentItemId, [node]);
  }
  const result = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (result.has(current)) continue; // 成环保护
    result.add(current);
    for (const child of childrenOf.get(current) ?? []) stack.push(child.id);
  }
  return result;
}

/**
 * 删除导图分支：见 spec §1.1 删除语义。
 * 1. 该节点及其所有后代节点删除；
 * 2. 直属子 node **上提**到被删节点的父级（保持原来的相对顺序，并插回被删节点原来的位置）；
 * 3. 子树里的 card item 一并移出视图（卡片保留在主库，由 UI Toast 说明）；
 * 4. 根节点不可删（删整张导图请用 deleteView）。
 */
export function deleteViewNode(db: CrystalDb, itemId: string): CrystalDb {
  const node = db.viewItems.find((item) => item.id === itemId);
  if (!node || !isViewNodeItem(node)) return db;
  if (node.parentItemId === null) return db;

  const nodes = viewNodes(db, node.viewId);
  const subtreeIds = collectNodeSubtree(nodes, node.id);
  const parentId = node.parentItemId;

  const directChildren = sortByOrder(nodes.filter((child) => child.parentItemId === node.id));
  const originalSiblings = sortByOrder(nodes.filter((sibling) => sibling.parentItemId === parentId));
  const deletedIndex = Math.max(
    0,
    originalSiblings.findIndex((sibling) => sibling.id === node.id),
  );

  // 保留：不在子树里的节点；以及没挂在子树节点上的卡片（白板/看板卡片 parentItemId 为空，永远保留）
  const remainingItems = db.viewItems.filter((item) => {
    if (isViewNodeItem(item)) return !subtreeIds.has(item.id);
    return !(item.parentItemId && subtreeIds.has(item.parentItemId));
  });

  // 重新排号：先保住现有兄弟的相对顺序，再把上提的直属子节点插回被删节点原来的位置。
  const remainingSiblings = sortByOrder(
    remainingItems.filter(
      (item): item is ViewNodeItem =>
        isViewNodeItem(item) && item.viewId === node.viewId && item.parentItemId === parentId,
    ),
  );
  const desiredOrder: ViewNodeItem[] = [...remainingSiblings];
  desiredOrder.splice(Math.min(deletedIndex, desiredOrder.length), 0, ...directChildren);
  const sequences = orderSequence(desiredOrder.length);
  const keyed = new Map(desiredOrder.map((item, index) => [item.id, sequences[index]]));

  const promoted = directChildren.map((child) => ({
    ...child,
    parentItemId: parentId,
    sortOrder: keyed.get(child.id) ?? child.sortOrder,
  }));

  const nextItems = remainingItems
    .map((item) =>
      isViewNodeItem(item) && keyed.has(item.id) ? { ...item, sortOrder: keyed.get(item.id)! } : item,
    )
    .concat(promoted);

  const prefs: Prefs = { ...db.prefs };
  if (prefs.selectedNodeId && subtreeIds.has(prefs.selectedNodeId)) prefs.selectedNodeId = null;

  return { ...db, viewItems: nextItems, prefs };
}

// ---------------------------------------------------------------------------
// 绑定：交互卡 ↔ 数据卡（v3 语义，v4 不变）
// ---------------------------------------------------------------------------

/** 解析绑定目标里的表格块：指定 id 必须命中；缺省取文档第一张表。 */
export function resolveBoundTableBlock(target: NoteCard, targetBlockId?: string): RichBlock | undefined {
  const tables = listTableBlocks(target.payload.doc.blocks);
  if (tables.length === 0) return undefined;
  if (targetBlockId) return tables.find((block) => block.id === targetBlockId);
  return tables[0];
}

/** 手工导入 / 极老数据里的表格块可能没有 id：绑定前补一个稳定 id，否则无法按块回写。 */
function ensureTableBlockId(
  db: CrystalDb,
  target: NoteCard,
  block: RichBlock,
): { db: CrystalDb; blockId: string | null } {
  if (block.id) return { db, blockId: block.id };
  const blockId = newId('tbl');
  const assign = (blocks: RichBlock[]): RichBlock[] =>
    blocks.map((item) => {
      if (item === block) return { ...item, id: blockId };
      if (!item.children || item.children.length === 0) return item;
      return { ...item, children: assign(item.children) };
    });
  const nextDoc: RichDoc = { version: 1, blocks: assign(target.payload.doc.blocks) };
  const next = patchCard(db, target.id, (card) =>
    card.cardType === 'note'
      ? {
          ...card,
          payload: notePayloadFromBlocks(nextDoc.blocks),
          updatedAt: now(),
        }
      : card,
  );
  return { db: next, blockId };
}

export function addBinding(
  db: CrystalDb,
  interactiveCardId: string,
  targetCardId: string,
  permission: CardBinding['permission'] = 'read_write',
  targetBlockId?: string,
): CrystalDb {
  const interactive = db.cards.find(
    (card) => card.id === interactiveCardId && card.triageStatus !== 'trashed',
  );
  const target = db.cards.find(
    (card) => card.id === targetCardId && card.triageStatus !== 'trashed',
  );
  if (!interactive || interactive.cardType !== 'interactive') return db;
  if (!target || target.cardType !== 'note') return db;
  const block = resolveBoundTableBlock(target, targetBlockId);
  if (!block) return db;
  if (db.bindings.some((b) => b.interactiveCardId === interactiveCardId && b.targetCardId === targetCardId)) {
    return db;
  }
  const ensured = ensureTableBlockId(db, target, block);
  return {
    ...ensured.db,
    bindings: [
      ...ensured.db.bindings,
      {
        interactiveCardId,
        targetCardId,
        ...(ensured.blockId ? { targetBlockId: ensured.blockId } : {}),
        permission,
      },
    ],
  };
}

export function removeBinding(db: CrystalDb, interactiveCardId: string, targetCardId: string): CrystalDb {
  const bindings = db.bindings.filter(
    (binding) =>
      !(binding.interactiveCardId === interactiveCardId && binding.targetCardId === targetCardId),
  );
  return bindings.length === db.bindings.length ? db : { ...db, bindings };
}

/** 交互卡回写文档里的表格：追加一行（列数对齐；权限不足直接拒绝）。 */
export function appendRowToBoundTable(
  db: CrystalDb,
  interactiveCardId: string,
  row: readonly string[],
): {
  db: CrystalDb;
  targetCardId: string | null;
  targetBlockId: string | null;
  blocked: 'no_binding' | 'read_only' | 'no_table' | null;
} {
  const binding = db.bindings.find((b) => b.interactiveCardId === interactiveCardId);
  if (!binding) return { db, targetCardId: null, targetBlockId: null, blocked: 'no_binding' };
  if (binding.permission !== 'read_write') {
    return {
      db,
      targetCardId: binding.targetCardId,
      targetBlockId: binding.targetBlockId ?? null,
      blocked: 'read_only',
    };
  }
  const source = db.cards.find(
    (card) => card.id === interactiveCardId && card.triageStatus !== 'trashed',
  );
  if (!source || source.cardType !== 'interactive') {
    return { db, targetCardId: binding.targetCardId, targetBlockId: null, blocked: 'no_binding' };
  }
  const target = db.cards.find(
    (card) => card.id === binding.targetCardId && card.triageStatus !== 'trashed',
  );
  if (!target || target.cardType !== 'note') {
    return { db, targetCardId: binding.targetCardId, targetBlockId: null, blocked: 'no_table' };
  }
  const block = resolveBoundTableBlock(target, binding.targetBlockId);
  if (!block) {
    return { db, targetCardId: target.id, targetBlockId: null, blocked: 'no_table' };
  }
  const ensured = ensureTableBlockId(db, target, block);
  if (!ensured.blockId) {
    return { db, targetCardId: target.id, targetBlockId: null, blocked: 'no_table' };
  }
  return {
    db: appendTableRow(ensured.db, target.id, ensured.blockId, row),
    targetCardId: target.id,
    targetBlockId: ensured.blockId,
    blocked: null,
  };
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
    if (fromAnchor !== raw.fromAnchor || toAnchor !== raw.toAnchor || label !== raw.label) changed = true;
    const edge: BoardEdge = { id, fromItemId, toItemId };
    if (fromAnchor) edge.fromAnchor = fromAnchor;
    if (toAnchor) edge.toAnchor = toAnchor;
    if (label) edge.label = label;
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

    // v3.2 待办列：只保留「命中列 + kind=todo」的元信息，其余键一律清掉。
    if (config.columnMeta !== undefined) {
      const source = config.columnMeta;
      if (typeof source !== 'object' || source === null || Array.isArray(source)) {
        delete config.columnMeta;
        changed = true;
      } else {
        const nextMeta: Record<string, KanbanColumnMeta> = {};
        for (const column of config.columns) {
          const meta = (source as Record<string, KanbanColumnMeta | undefined>)[column];
          if (meta && typeof meta === 'object' && meta.kind === KANBAN_TODO_KIND) {
            nextMeta[column] = { kind: KANBAN_TODO_KIND };
          }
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

  // 1) 找根；没有根就补一个（标题 = 主库名），有多个就把多余的挂到第一个根下
  const roots = sortByOrder(nodes.filter((node) => node.parentItemId === null));
  let root = roots[0];
  if (!root) {
    if (nodes.length > 0) {
      const candidate = sortByOrder(nodes)[0];
      const { freeOffset: _droppedOffset, freeSide: _droppedSide, ...restRoot } = candidate;
      void _droppedOffset;
      void _droppedSide;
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

/** 卡片的一句话标签（UI 列表 / 搜索结果复用，避免各处自己取 payload）。 */
export function summarizeCard(card: Card): string {
  return cardLabel(card);
}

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

// ---------------------------------------------------------------------------
// 卡片内 Section ↔ 独立卡片 ↔ 白板分区（颗粒度自由升降）
// ---------------------------------------------------------------------------

function makeFreshBlockId(): string {
  return newId('blk');
}

function buildNewCardDocFromBlocks(title: string, bodyBlocks: readonly RichBlock[]): RichDoc {
  const freshBody = cloneBlocksWithFreshIds(bodyBlocks, makeFreshBlockId);
  const trimmedTitle = title.trim();
  const firstIsH1 =
    freshBody[0]?.type === 'heading' && Number(freshBody[0].props?.level ?? 1) === 1;
  const blocks: RichBlock[] = [];
  if (trimmedTitle && !firstIsH1) {
    blocks.push({
      id: makeFreshBlockId(),
      type: 'heading',
      props: { level: 1 },
      content: [{ type: 'text', text: trimmedTitle }],
    });
  }
  blocks.push(...freshBody);
  if (!docHasContent({ version: 1, blocks })) {
    blocks.push({
      id: makeFreshBlockId(),
      type: 'paragraph',
      content: [{ type: 'text', text: trimmedTitle || '新卡片' }],
    });
  }
  return { version: 1, blocks };
}

export type ExtractReplaceMode = 'embed' | 'link' | 'remove' | 'none';

export interface ExtractBlocksOptions {
  /** 新卡片标题（缺省取第一块文本） */
  title?: string;
  /** 要提取到新卡片的内容块（若指定 sourceBlockId 且未传 blocks，则自动从源卡取该块） */
  blocks?: readonly RichBlock[];
  /** 可选：源卡片中要被替换的块 id（如某个 section 块 id） */
  sourceBlockId?: string;
  /** 原位置如何处理：替换为 cardEmbed / cardLink / 仅移出 / 保留原样 */
  replaceMode?: ExtractReplaceMode;
  /** 可选：顺手挂载到指定视图 */
  mountToView?: {
    viewId: string;
    x?: number;
    y?: number;
    sectionId?: string | null;
    parentItemId?: string | null;
    columnKey?: string;
  };
}

/**
 * 将卡片中的某个 Section 或任意块切片提炼为独立新卡片（继承源卡的主库与文件夹），
 * 并按 `replaceMode` 在源卡原位替换为 `cardEmbed` / `cardLink` 或移除，可选顺手挂到目标视图。
 */
/** 抽卡/拆卡把原卡里的表格迁走后，将原卡上已悬空的绑定平滑迁移到承接表格的新卡（若无承接表则清理悬空绑定）。 */
function reconcileExtractedBindings(
  db: CrystalDb,
  sourceCardId: string,
  candidateCardIds: readonly string[],
): CrystalDb {
  const affected = db.bindings.filter((b) => b.targetCardId === sourceCardId);
  if (affected.length === 0) return db;
  const sourceCard = db.cards.find((c): c is NoteCard => c.id === sourceCardId && c.cardType === 'note');
  if (sourceCard && listTableBlocks(sourceCard.payload.doc.blocks).length > 0) {
    return db;
  }

  let fallbackTarget: { cardId: string; blockId?: string } | null = null;
  for (const cid of candidateCardIds) {
    const candidate = db.cards.find((c): c is NoteCard => c.id === cid && c.cardType === 'note');
    if (!candidate) continue;
    const tables = listTableBlocks(candidate.payload.doc.blocks);
    if (tables.length > 0) {
      fallbackTarget = { cardId: candidate.id, blockId: tables[0]?.id };
      break;
    }
  }

  const seenPairs = new Set<string>();
  const nextBindings: CardBinding[] = [];
  for (const b of db.bindings) {
    if (b.targetCardId !== sourceCardId) {
      seenPairs.add(`${b.interactiveCardId}::${b.targetCardId}`);
      nextBindings.push(b);
    }
  }
  if (fallbackTarget) {
    for (const b of affected) {
      const pair = `${b.interactiveCardId}::${fallbackTarget.cardId}`;
      if (seenPairs.has(pair)) continue;
      seenPairs.add(pair);
      nextBindings.push({
        ...b,
        targetCardId: fallbackTarget.cardId,
        ...(fallbackTarget.blockId ? { targetBlockId: fallbackTarget.blockId } : { targetBlockId: undefined }),
      });
    }
  }
  return { ...db, bindings: nextBindings };
}

export function extractBlocksToNewCard(
  db: CrystalDb,
  sourceCardId: string,
  options: ExtractBlocksOptions,
): { db: CrystalDb; newCardId: string } | null {
  const source = db.cards.find(
    (card): card is NoteCard => card.id === sourceCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!source) return null;

  let extractedBlocks: readonly RichBlock[] = options.blocks ?? [];
  let inferredTitle = options.title?.trim() ?? '';
  let headingRange: ReturnType<typeof getHeadingSectionRange> = null;

  if (options.sourceBlockId) {
    headingRange = getHeadingSectionRange(source.payload.doc.blocks, options.sourceBlockId);
  }

  if (options.sourceBlockId && extractedBlocks.length === 0) {
    if (headingRange) {
      inferredTitle = inferredTitle || headingRange.title || '拆分卡片';
      extractedBlocks =
        headingRange.bodyBlocks.length > 0 ? headingRange.bodyBlocks : [paragraphBlock(inferredTitle)];
    } else {
      const hit = findBlockById(source.payload.doc.blocks, options.sourceBlockId);
      if (!hit) return null;
      if (hit.block.type === 'section') {
        inferredTitle = inferredTitle || blockPlainText(hit.block).trim() || '拆分卡片';
        extractedBlocks = hit.block.children?.length ? hit.block.children : [paragraphBlock(inferredTitle)];
      } else {
        inferredTitle = inferredTitle || blockPlainText(hit.block).trim().slice(0, 48) || '拆分卡片';
        extractedBlocks = [hit.block];
      }
    }
  }

  if (extractedBlocks.length === 0) return null;
  if (!inferredTitle) {
    inferredTitle = blockPlainText(extractedBlocks[0]).trim().slice(0, 48) || '拆分卡片';
  }

  const newDoc = buildNewCardDocFromBlocks(inferredTitle, extractedBlocks);
  const newCard = makeNoteCard({
    libraryId: source.libraryId,
    folderId: source.folderId ?? null,
    doc: newDoc,
  });

  let next = insertCard(db, newCard);

  const replaceMode = options.replaceMode ?? 'embed';
  if (options.sourceBlockId && replaceMode !== 'none') {
    const replacement: RichBlock[] =
      replaceMode === 'embed'
        ? [
            {
              id: makeFreshBlockId(),
              type: 'cardEmbed',
              props: {
                cardId: newCard.id,
                label: inferredTitle,
                collapsed: false,
              },
            },
          ]
        : replaceMode === 'link'
          ? [
              {
                id: makeFreshBlockId(),
                type: 'paragraph',
                content: [
                  {
                    type: 'cardLink',
                    props: { cardId: newCard.id, label: inferredTitle },
                  },
                ],
              },
            ]
          : [];

    let nextSourceBlocks: RichBlock[] | null = null;
    if (headingRange) {
      // 在标题真正所在的父块列表（顶层或嵌套 children）里精确替换章节范围，避免拿嵌套下标误切顶层块
      const replaceRangeInTree = (
        list: readonly RichBlock[],
      ): { blocks: RichBlock[]; replaced: boolean } => {
        const idx = list.findIndex((b) => b.id === options.sourceBlockId);
        if (idx >= 0) {
          return {
            blocks: [
              ...list.slice(0, headingRange!.headingIndex),
              ...replacement,
              ...list.slice(headingRange!.endIndex + 1),
            ],
            replaced: true,
          };
        }
        let changedAny = false;
        const mapped = list.map((block) => {
          if (!block.children || block.children.length === 0) return block;
          const childRes = replaceRangeInTree(block.children);
          if (!childRes.replaced) return block;
          changedAny = true;
          return { ...block, children: childRes.blocks };
        });
        return changedAny ? { blocks: mapped, replaced: true } : { blocks: list as RichBlock[], replaced: false };
      };
      const replaced = replaceRangeInTree(source.payload.doc.blocks);
      if (replaced.replaced) nextSourceBlocks = replaced.blocks;
    } else {
      const replaced = replaceBlockInTree(source.payload.doc.blocks, options.sourceBlockId, replacement);
      if (replaced.replaced) nextSourceBlocks = replaced.blocks;
    }

    if (nextSourceBlocks) {
      const candidateBlocks =
        nextSourceBlocks.length > 0 && docHasContent({ version: 1, blocks: nextSourceBlocks })
          ? nextSourceBlocks
          : [
              {
                id: makeFreshBlockId(),
                type: 'paragraph',
                content: [
                  {
                    type: 'cardLink',
                    props: { cardId: newCard.id, label: inferredTitle },
                  },
                ],
              },
            ];
      next = updateCardDoc(next, source.id, candidateBlocks);
    }
  }

  if (options.mountToView) {
    next = mountCardToView(next, options.mountToView.viewId, newCard.id, {
      x: options.mountToView.x,
      y: options.mountToView.y,
      sectionId: options.mountToView.sectionId,
      parentItemId: options.mountToView.parentItemId,
      columnKey: options.mountToView.columnKey,
    }).db;
  }

  next = reconcileExtractedBindings(next, source.id, [newCard.id]);

  return { db: next, newCardId: newCard.id };
}

/**
 * 将长卡片按顶层 `section` 区块（优先）或二级标题（H2）批量拆分为多张独立卡片；
 * 支持把原卡转换为包含内嵌卡或双链列表的总览索引卡。
 */
export function splitCardIntoCards(
  db: CrystalDb,
  sourceCardId: string,
  options: { replaceMode?: 'embed' | 'link' | 'keep' } = {},
): { db: CrystalDb; createdCardIds: string[] } | null {
  const source = db.cards.find(
    (card): card is NoteCard => card.id === sourceCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!source) return null;

  const replaceMode = options.replaceMode ?? 'embed';
  const topBlocks = source.payload.doc.blocks;
  const hasTopSections = topBlocks.some((b) => b.type === 'section');

  interface SplitChunk {
    title: string;
    bodyBlocks: RichBlock[];
    sourceIndexStart: number;
    sourceIndexEnd: number;
  }

  const chunks: SplitChunk[] = [];
  const preservedPrefix: RichBlock[] = [];

  if (hasTopSections) {
    for (let i = 0; i < topBlocks.length; i += 1) {
      const b = topBlocks[i];
      if (b.type === 'section') {
        const title = blockPlainText(b).trim() || `区块 ${chunks.length + 1}`;
        const body = b.children?.length ? b.children : [paragraphBlock(title)];
        chunks.push({ title, bodyBlocks: body, sourceIndexStart: i, sourceIndexEnd: i });
      } else if (chunks.length === 0) {
        preservedPrefix.push(b);
      }
    }
  } else {
    // 按 H2 标题切分（保留首块 H1 及首个 H2 之前的前言）
    let current: SplitChunk | null = null;
    for (let i = 0; i < topBlocks.length; i += 1) {
      const b = topBlocks[i];
      const isH2 = b.type === 'heading' && Number(b.props?.level ?? 1) === 2;
      if (isH2) {
        if (current) {
          current.sourceIndexEnd = i - 1;
          chunks.push(current);
        }
        const title = blockPlainText(b).trim() || `章节 ${chunks.length + 1}`;
        current = {
          title,
          bodyBlocks: b.children?.length ? [...b.children] : [],
          sourceIndexStart: i,
          sourceIndexEnd: i,
        };
      } else if (current) {
        current.bodyBlocks.push(b);
      } else {
        preservedPrefix.push(b);
      }
    }
    if (current) {
      current.sourceIndexEnd = topBlocks.length - 1;
      chunks.push(current);
    }
  }

  if (chunks.length === 0) return null;

  let next = db;
  const created: Array<{ id: string; title: string; chunk: SplitChunk }> = [];
  for (const chunk of chunks) {
    const newDoc = buildNewCardDocFromBlocks(chunk.title, chunk.bodyBlocks);
    const newCard = makeNoteCard({
      libraryId: source.libraryId,
      folderId: source.folderId ?? null,
      doc: newDoc,
    });
    next = insertCard(next, newCard);
    created.push({ id: newCard.id, title: chunk.title, chunk });
  }

  if (replaceMode !== 'keep') {
    const nextSourceBlocks: RichBlock[] = [];
    if (hasTopSections) {
      let chunkCursor = 0;
      for (const b of topBlocks) {
        if (b.type === 'section') {
          const item = created[chunkCursor++];
          if (item) {
            nextSourceBlocks.push(
              replaceMode === 'embed'
                ? {
                    id: makeFreshBlockId(),
                    type: 'cardEmbed',
                    props: { cardId: item.id, label: item.title, collapsed: false },
                  }
                : {
                    id: makeFreshBlockId(),
                    type: 'bulletListItem',
                    content: [{ type: 'cardLink', props: { cardId: item.id, label: item.title } }],
                  },
            );
          }
        } else {
          nextSourceBlocks.push(b);
        }
      }
    } else {
      nextSourceBlocks.push(...preservedPrefix);
      for (const item of created) {
        nextSourceBlocks.push(
          replaceMode === 'embed'
            ? {
                id: makeFreshBlockId(),
                type: 'cardEmbed',
                props: { cardId: item.id, label: item.title, collapsed: false },
              }
            : {
                id: makeFreshBlockId(),
                type: 'bulletListItem',
                content: [{ type: 'cardLink', props: { cardId: item.id, label: item.title } }],
              },
        );
      }
    }
    if (docHasContent({ version: 1, blocks: nextSourceBlocks })) {
      next = updateCardDoc(next, source.id, nextSourceBlocks);
    }
    next = reconcileExtractedBindings(
      next,
      source.id,
      created.map((c) => c.id),
    );
  }

  return { db: next, createdCardIds: created.map((c) => c.id) };
}

/**
 * 反向降维：将文档内的某条 `cardEmbed`（支持整卡或局部引用）内联吸收为本地 `section` 区块。
 * 不删除被引用的原卡，保证数据绝对安全。
 */
export function inlineCardEmbedToSection(
  db: CrystalDb,
  hostCardId: string,
  embedBlockId: string,
): CrystalDb {
  const host = db.cards.find(
    (card): card is NoteCard => card.id === hostCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!host) return db;

  const hit = findBlockById(host.payload.doc.blocks, embedBlockId);
  if (!hit || hit.block.type !== 'cardEmbed') return db;

  const targetCardId = typeof hit.block.props?.cardId === 'string' ? hit.block.props.cardId.trim() : '';
  // 禁止自内嵌原地展开，防止指数级自我复制
  if (!targetCardId || targetCardId === hostCardId) return db;
  const target = db.cards.find(
    (card): card is NoteCard => card.id === targetCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!target) return db;

  const blockId = typeof hit.block.props?.blockId === 'string' ? hit.block.props.blockId.trim() : '';
  const anchorLabel = typeof hit.block.props?.anchorLabel === 'string' ? hit.block.props.anchorLabel.trim() : '';
  const rawScope = hit.block.props?.scope;
  const scope = rawScope === 'section' || rawScope === 'block' ? rawScope : 'card';

  let title = cardLabel(target);
  let bodyBlocks: RichBlock[];

  if (blockId || anchorLabel) {
    const partial = extractPartialDoc(target.payload.doc, { blockId, anchorLabel, scope });
    if (!partial.found) return db;
    title = partial.resolvedLabel || anchorLabel || title;
    bodyBlocks = cloneBlocksWithFreshIds(partial.doc.blocks, makeFreshBlockId);
  } else {
    const srcBlocks = target.payload.doc.blocks;
    // 若原卡首块是 H1 标题，将其作为 section 标题，其余作为 children，避免重复标题
    const first = srcBlocks[0];
    if (first && first.type === 'heading') {
      title = blockPlainText(first).trim() || title;
      const bodySource = first.children?.length
        ? [...first.children, ...srcBlocks.slice(1)]
        : srcBlocks.slice(1);
      bodyBlocks = cloneBlocksWithFreshIds(bodySource, makeFreshBlockId);
    } else {
      bodyBlocks = cloneBlocksWithFreshIds(srcBlocks, makeFreshBlockId);
    }
  }

  // 自动推算当前内嵌所处的标题层级（若前方已有 H2，则吸收为 H3；否则为 H2，零列表缩进）
  let parentHeadingLevel = 1;
  const hostBlocks = host.payload.doc.blocks;
  const topIdx = hostBlocks.findIndex((b) => b.id === embedBlockId);
  if (topIdx > 0) {
    for (let i = topIdx - 1; i >= 0; i -= 1) {
      const prev = hostBlocks[i];
      if (prev.type === 'heading') {
        parentHeadingLevel = Math.min(5, Math.max(1, Number(prev.props?.level ?? 1)));
        break;
      }
    }
  }
  const headingLevel = Math.min(6, Math.max(2, parentHeadingLevel + 1));
  const demotedBody = demoteHeadingsInBlocks(bodyBlocks, Math.max(0, headingLevel - 1));

  const replacementBlocks: RichBlock[] = [
    {
      id: makeFreshBlockId(),
      type: 'heading',
      props: {
        level: headingLevel,
      },
      content: [{ type: 'text', text: title }],
    },
    ...(demotedBody.length > 0 ? demotedBody : [paragraphBlock()]),
  ];

  const replaced = replaceBlockInTree(host.payload.doc.blocks, embedBlockId, replacementBlocks);
  if (!replaced.replaced) return db;
  return updateCardDoc(db, host.id, replaced.blocks);
}