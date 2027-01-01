import {
  DEFAULT_SECTION_COLOR,
  SECTION_COLORS,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  type BoardAnchor,
  type Card,
  type CrystalDb,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type ViewType,
  type WorkspaceView,
} from '../types';
import {
  newId,
} from '../../lib/id';
import {
  orderAppend,
  sortByOrder,
} from '../order';

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

export const now = () => Date.now();

export function withCards(db: CrystalDb, cards: Card[]): CrystalDb {
  return { ...db, cards };
}

export function withViews(db: CrystalDb, views: WorkspaceView[]): CrystalDb {
  return { ...db, views };
}

export function withViewItems(db: CrystalDb, viewItems: ViewItem[]): CrystalDb {
  return { ...db, viewItems };
}

export function patchCard(db: CrystalDb, cardId: string, updater: (card: Card) => Card): CrystalDb {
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
export function markHumanEdited(card: Card): Card {
  if (card.authorType !== 'ai_synthesized' || !card.aiMeta) return card;
  return { ...card, aiMeta: { ...card.aiMeta, editedByHuman: true } };
}

export function isFiniteNonNegative(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// v5 常量：Section / 连线 / 视口的收敛口径。normalize 与 invariants 必须用同一组数字。

/** Section 尺寸越界收敛范围（与 types 的默认值一起构成 UI 可用的安全区间）。 */
const SECTION_MIN_WIDTH = 160;

const SECTION_MAX_WIDTH = 2400;

const SECTION_MIN_HEIGHT = 80;

const SECTION_MAX_HEIGHT = 2000;

/** 空白标题兜底：Invariant「分区标题非空」不允许空串进库。 */
export const DEFAULT_SECTION_TITLE = '新分区';

/** 关系词上限：画布气泡最多两行，超过就截断（trim 后再算）。 */
const EDGE_LABEL_MAX_LENGTH = 24;

/** 端点方位白名单。 */
const BOARD_ANCHORS: readonly BoardAnchor[] = ['top', 'right', 'bottom', 'left'];

/** 视口缩放区间：小于 0.2 看不清，大于 3 没有意义。 */
export const VIEWPORT_MIN_ZOOM = 0.2;

export const VIEWPORT_MAX_ZOOM = 3;

/** 卡片落入 Section 时的左上内缩（x 固定 24，y 让开 32px 标题栏 + 16px 留白）。 */
export const SECTION_CARD_INSET_X = 24;

export const SECTION_CARD_INSET_Y = SECTION_HEADER_HEIGHT + SECTION_PADDING;

/** 同 Section 内多张卡的纵向步进：紧凑卡高度 + 间距（默认 240 高刚好放下两张）。 */
export const SECTION_CARD_STEP_Y = 96;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 坐标收敛：有限数 clamp 到 >= 0，坏数值（NaN / Infinity）回落到 fallback。 */
export function clampPosition(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

/** Section 尺寸收敛：非有限数视为缺省。 */
export function clampSectionWidth(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return clamp(value, SECTION_MIN_WIDTH, SECTION_MAX_WIDTH);
}

export function clampSectionHeight(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return clamp(value, SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT);
}

/** 色板守卫：不在 SECTION_COLORS 里的一律回落默认色。 */
export function sectionColor(value: SectionColor | undefined): SectionColor {
  return value && SECTION_COLORS.includes(value) ? value : DEFAULT_SECTION_COLOR;
}

export function isBoardAnchor(value: unknown): value is BoardAnchor {
  return typeof value === 'string' && (BOARD_ANCHORS as readonly string[]).includes(value);
}

/** 关系词收敛：trim + 截断到 24 字；空串等价于「没有关系词」。 */
export function normalizeEdgeLabel(label: string | null | undefined): string | undefined {
  if (typeof label !== 'string') return undefined;
  const trimmed = label.trim().slice(0, EDGE_LABEL_MAX_LENGTH);
  return trimmed || undefined;
}

/** 连线 id：沿用可读前缀风格（edge_xxx），由 lib/id 生成器保证唯一。 */
export function newEdgeId(): string {
  return `edge_${newId('vi').slice(3)}`;
}

/** 视图里满足条件的节点项（类型守卫版，避免 UI 层再过滤一遍）。 */
export function viewNodes(db: CrystalDb, viewId: string): ViewNodeItem[] {
  return db.viewItems.filter(
    (item): item is ViewNodeItem => item.viewId === viewId && isViewNodeItem(item),
  );
}

export function viewCardItems(db: CrystalDb, viewId: string): ViewCardItem[] {
  return db.viewItems.filter(
    (item): item is ViewCardItem => item.viewId === viewId && isViewCardItem(item),
  );
}

/** v5：视图里的分区框（按插入顺序；排序交给 selectors）。 */
export function viewSectionItems(db: CrystalDb, viewId: string): ViewSectionItem[] {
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
export function updateViewConfig(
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
export function updateViewItem(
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
export function appendSiblingOrder(siblings: readonly { sortOrder: string }[]): string {
  return orderAppend(sortByOrder(siblings).at(-1));
}

// ---------------------------------------------------------------------------
// 主库
// ---------------------------------------------------------------------------

export const DEFAULT_VIEW_TITLES: Record<ViewType, string> = {
  mindmap: '知识导图',
  board: '整理白板',
  kanban: '整理看板',
  pdf: 'PDF 阅读',
};

/** 某 Section 直属的子卡片（按 sortOrder）。 */
export function sectionCardItems(db: CrystalDb, viewId: string, sectionId: string): ViewCardItem[] {
  return sortByOrder(viewCardItems(db, viewId).filter((item) => item.parentItemId === sectionId));
}
