import {
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  SECTION_COLORS,
  SECTION_PADDING,
  type CrystalDb,
  type ViewCardItem,
} from '../types';
import {
  sortByOrder,
} from '../order';
import {
  SECTION_CARD_INSET_Y,
  SECTION_CARD_STEP_Y,
  now,
  sectionCardItems,
  viewCardItems,
  viewNodes,
  viewSectionItems,
} from './helpers';
import { createView, mountCardToView } from './views';
import { addViewNode } from './mindmap';
import { createBoardSection } from './board';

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
