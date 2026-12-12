/**
 * 选择器：从 `CrystalDb` 派生 UI 需要的一切。纯函数、可单测、不缓存。
 *
 * 密度法则的落地在这一层：时间流按日分组、热力图聚合、导图扁平成目录、
 * 卡片反链位置——界面只负责画，不再各自算一遍。
 *
 * v4 目录：
 * - 主库：选库抽屉的库树、系统库兜底；
 * - 视图：某个主库下的导图 / 白板 / 看板；
 * - 视图项：导图分支树、白板卡片、看板列 → 卡片流；
 * - 卡片位置 / 反链：一张卡被哪些视图投影（跨库引用胶囊的数据源）；
 * - 时间流 / 整理态 / 查找 / 统计（沿用 v3 口径）。
 *
 * 约定：
 * - 视图 / 视图项 / 主库一律用 `sortByOrder`（码点序）排序，UI 不再二次排；
 * - 引用了不存在的卡片 / 视图 / 主库的坏数据在查询时静默跳过（不把坏数据画到屏幕上），
 *   真正的清理交给 `migrate.normalizeDb` / `ops.normalizeViewItems`。
 */

import { addDays, dayKeyOfTimestamp, diffDays, formatMonthDay, parseDateKey, startOfDay, toDateKey, todayKey } from '@/lib/date';
import { orderBetween, sortByOrder } from './order';
import { resolveBoundTableBlock } from './ops';
import {
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  UNCATEGORIZED_LIB_ID,
  boardCardWidthOf,
  isNoteCard,
  isTodoColumn,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  sectionRect,
  viewColumns,
  type Card,
  type CrystalDb,
  type Library,
  type LibraryFolder,
  type NoteCard,
  type RichBlock,
  type ViewCardItem,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type ViewType,
  type WorkspaceView,
} from './types';

// ---------------------------------------------------------------------------
// 主库
// ---------------------------------------------------------------------------

export function selectLibraries(db: CrystalDb): Library[] {
  return sortByOrder(db.libraries);
}

/** 「我的库」：系统库「未归类」不在其中（它作为收集箱快捷入口单独出现）。 */
export function selectUserLibraries(db: CrystalDb): Library[] {
  return sortByOrder(db.libraries.filter((library) => !library.isSystem));
}

/**
 * 系统库「未归类」。
 * 数据缺失时返回内存兜底对象（不写库、不触发持久化）：界面永远能画出这一栏，
 * 真实修复交给 normalizeDb / emptyDb。
 */
const FALLBACK_UNCATEGORIZED: Library = {
  id: UNCATEGORIZED_LIB_ID,
  title: '未归类',
  icon: '📥',
  isSystem: true,
  sortOrder: orderBetween(null, null),
  createdAt: 0,
};

export function selectUncategorizedLibrary(db: CrystalDb): Library {
  return (
    db.libraries.find((library) => library.id === UNCATEGORIZED_LIB_ID && library.isSystem) ??
    db.libraries.find((library) => library.id === UNCATEGORIZED_LIB_ID) ??
    FALLBACK_UNCATEGORIZED
  );
}

export function selectLibrary(db: CrystalDb, libraryId: string | null | undefined): Library | undefined {
  if (!libraryId) return undefined;
  return db.libraries.find((library) => library.id === libraryId);
}

/** 主库里的卡片数（不含 trashed——和卡片流里能看到的条数一致）。 */
export function selectLibraryCardCount(db: CrystalDb, libraryId: string): number {
  return selectCardsByLibrary(db, libraryId).length;
}

/** v10：主库内的文件夹（按 sortOrder；缺省返回空数组）。 */
export function selectLibraryFolders(db: CrystalDb, libraryId: string): LibraryFolder[] {
  const library = selectLibrary(db, libraryId);
  return sortByOrder((library?.folders ?? []).filter((folder) => Boolean(folder.id)));
}

/** v10：某个文件夹里的可见卡片（文件夹不属于该库时返回空数组）。 */
export function selectCardsInFolder(db: CrystalDb, libraryId: string, folderId: string): Card[] {
  if (!selectLibraryFolders(db, libraryId).some((folder) => folder.id === folderId)) return [];
  return selectCardsByLibrary(db, libraryId).filter((card) => card.folderId === folderId);
}

/** v10：文件夹卡片数（列表角标用）。 */
export function selectFolderCardCount(db: CrystalDb, libraryId: string, folderId: string): number {
  return selectCardsInFolder(db, libraryId, folderId).length;
}

/** v10：未归入任何文件夹的可见卡片。 */
export function selectUnfiledCards(db: CrystalDb, libraryId: string): Card[] {
  return selectCardsByLibrary(db, libraryId).filter((card) => !card.folderId);
}

export function selectLibraryViewCount(db: CrystalDb, libraryId: string): number {
  return db.views.reduce((count, view) => (view.libraryId === libraryId ? count + 1 : count), 0);
}

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

export function selectViews(db: CrystalDb): WorkspaceView[] {
  return sortByOrder(db.views);
}

export function selectLibraryViews(db: CrystalDb, libraryId: string): WorkspaceView[] {
  return sortByOrder(db.views.filter((view) => view.libraryId === libraryId));
}

export function selectView(db: CrystalDb, viewId: string | null | undefined): WorkspaceView | undefined {
  if (!viewId) return undefined;
  return db.views.find((view) => view.id === viewId);
}

/** 视图里的视图项总数（分支 + 卡片 + 分区框），设置页 / 统计用。 */
export function selectViewItemCount(db: CrystalDb, viewId: string): number {
  return db.viewItems.reduce((count, item) => (item.viewId === viewId ? count + 1 : count), 0);
}

/** 视图里的卡片挂载数（不含分支节点与 Section 分区框）。 */
export function selectViewCardCount(db: CrystalDb, viewId: string): number {
  return db.viewItems.reduce(
    (count, item) => (item.viewId === viewId && isViewCardItem(item) ? count + 1 : count),
    0,
  );
}

// ---------------------------------------------------------------------------
// 视图项
// ---------------------------------------------------------------------------

export function selectViewItems(db: CrystalDb, viewId: string): ViewItem[] {
  return sortByOrder(db.viewItems.filter((item) => item.viewId === viewId));
}

export function selectViewItem(db: CrystalDb, itemId: string | null | undefined): ViewItem | undefined {
  if (!itemId) return undefined;
  return db.viewItems.find((item) => item.id === itemId);
}

export function selectViewNode(db: CrystalDb, itemId: string | null | undefined): ViewNodeItem | undefined {
  const item = selectViewItem(db, itemId);
  return item && isViewNodeItem(item) ? item : undefined;
}

export function selectViewNodes(db: CrystalDb, viewId: string): ViewNodeItem[] {
  return sortByOrder(
    db.viewItems.filter((item): item is ViewNodeItem => item.viewId === viewId && isViewNodeItem(item)),
  );
}

/** 视图里的卡片投影（按 sortOrder），坏数据（卡片不存在）静默跳过。 */
export function selectViewCards(db: CrystalDb, viewId: string): Array<{ item: ViewCardItem; card: Card }> {
  const cardById = new Map(db.cards.map((card) => [card.id, card]));
  const result: Array<{ item: ViewCardItem; card: Card }> = [];
  for (const item of db.viewItems) {
    if (item.viewId !== viewId || !isViewCardItem(item)) continue;
    const card = cardById.get(item.cardId);
    if (card) result.push({ item, card });
  }
  return result.sort((a, b) => (a.item.sortOrder < b.item.sortOrder ? -1 : a.item.sortOrder > b.item.sortOrder ? 1 : 0));
}

/** 白板 / 视图里的 Section 分区框（按 sortOrder）。 */
export function selectViewSections(db: CrystalDb, viewId: string): ViewSectionItem[] {
  return sortByOrder(
    db.viewItems.filter(
      (item): item is ViewSectionItem => item.viewId === viewId && isViewSectionItem(item),
    ),
  );
}

/** 导图视图的根分支；一张导图恰好一个根，坏数据时取排序最前的那个。 */
export function selectRootViewNode(db: CrystalDb, viewId: string): ViewNodeItem | undefined {
  return sortByOrder(
    db.viewItems.filter(
      (item): item is ViewNodeItem =>
        item.viewId === viewId && isViewNodeItem(item) && item.parentItemId === null,
    ),
  )[0];
}

export function selectViewNodeChildren(db: CrystalDb, nodeId: string): ViewNodeItem[] {
  const node = selectViewNode(db, nodeId);
  if (!node) return [];
  return sortByOrder(
    db.viewItems.filter(
      (item): item is ViewNodeItem =>
        item.viewId === node.viewId && isViewNodeItem(item) && item.parentItemId === node.id,
    ),
  );
}

/** 面包屑：从根到该分支的路径（含自己）；成环 / 悬空时安全截断。 */
export function selectViewNodePath(db: CrystalDb, nodeId: string): ViewNodeItem[] {
  const path: ViewNodeItem[] = [];
  const visited = new Set<string>();
  let current = selectViewNode(db, nodeId);
  while (current && !visited.has(current.id)) {
    path.unshift(current);
    visited.add(current.id);
    current = current.parentItemId ? selectViewNode(db, current.parentItemId) : undefined;
  }
  return path;
}

/** 某个分支直属挂载的卡片（按 sortOrder）。 */
export function selectViewNodeCards(
  db: CrystalDb,
  viewId: string,
  nodeId: string,
): Array<{ item: ViewCardItem; card: Card }> {
  const cardById = new Map(db.cards.map((card) => [card.id, card]));
  const result: Array<{ item: ViewCardItem; card: Card }> = [];
  for (const item of db.viewItems) {
    if (item.viewId !== viewId || !isViewCardItem(item) || item.parentItemId !== nodeId) continue;
    const card = cardById.get(item.cardId);
    if (card) result.push({ item, card });
  }
  return result.sort((a, b) => (a.item.sortOrder < b.item.sortOrder ? -1 : a.item.sortOrder > b.item.sortOrder ? 1 : 0));
}

/**
 * 导图分支树，扁平成带深度的序列（面包屑 / 分支下拉用）。
 * 正常数据恰好 1 个根；多根 / 孤儿数据也照样排出来（不让分支从目录里消失）。
 */
export function selectMindmapTree(
  db: CrystalDb,
  viewId: string,
): Array<ViewNodeItem & { depth: number }> {
  const nodes = selectViewNodes(db, viewId);
  if (nodes.length === 0) return [];
  const nodeIds = new Set(nodes.map((node) => node.id));
  const childrenOf = new Map<string | null, ViewNodeItem[]>();
  for (const node of nodes) {
    const key = node.parentItemId !== null && nodeIds.has(node.parentItemId) ? node.parentItemId : null;
    const bucket = childrenOf.get(key);
    if (bucket) bucket.push(node);
    else childrenOf.set(key, [node]);
  }
  for (const [key, bucket] of childrenOf) childrenOf.set(key, sortByOrder(bucket));

  const result: Array<ViewNodeItem & { depth: number }> = [];
  const visited = new Set<string>();
  const walk = (parentKey: string | null, depth: number) => {
    for (const node of childrenOf.get(parentKey) ?? []) {
      if (visited.has(node.id)) continue; // 成环保护
      visited.add(node.id);
      result.push({ ...node, depth });
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  // 成环导致从根走不到的节点：兜底按根排出来（宁可多一行，也不要静默丢数据）
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    result.push({ ...node, depth: 0 });
    walk(node.id, 1);
  }
  return result;
}

export function selectViewNodeCardCount(db: CrystalDb, viewId: string, nodeId: string): number {
  return db.viewItems.reduce(
    (count, item) =>
      item.viewId === viewId && isViewCardItem(item) && item.parentItemId === nodeId ? count + 1 : count,
    0,
  );
}

/** 分支的子孙分支数（不含自己；面包屑 / 删除确认用）。 */
export function selectViewNodeDescendantCount(db: CrystalDb, nodeId: string): number {
  const node = selectViewNode(db, nodeId);
  if (!node) return 0;
  const childrenOf = new Map<string, ViewNodeItem[]>();
  for (const item of db.viewItems) {
    if (item.viewId !== node.viewId || !isViewNodeItem(item) || !item.parentItemId) continue;
    const bucket = childrenOf.get(item.parentItemId);
    if (bucket) bucket.push(item);
    else childrenOf.set(item.parentItemId, [item]);
  }
  const result = new Set<string>();
  const stack = [node.id];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const child of childrenOf.get(current) ?? []) {
      if (result.has(child.id)) continue; // 成环保护
      result.add(child.id);
      stack.push(child.id);
    }
  }
  return result.size;
}

/**
 * 白板卡片：返回**全部**卡片项（分区内 + 自由卡片），按 sortOrder。
 * 坐标由 UI 直接用 item.posX / posY；需要按分区成组时用 `selectBoardSections`。
 */
export function selectBoardItems(db: CrystalDb, viewId: string): Array<{ item: ViewCardItem; card: Card }> {
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'board') return [];
  return selectViewCards(db, viewId);
}

/** 白板卡片默认高度（领域层用于估算分区包围盒，宽度改读 `boardCardWidthOf(item)`）。 */
const BOARD_CARD_DEFAULT_HEIGHT = 148;

export interface BoardSectionGroup {
  section: ViewSectionItem;
  /** 嵌套深度：0 = 顶层分区，1 = 一级子分区 … 最多 3（4 层） */
  depth: number;
  /** 合法的父分区 id（顶层为 null） */
  parentSectionId: string | null;
  /** 直属子卡片（按 sortOrder；坏卡静默跳过） */
  items: Array<{ item: ViewCardItem; card: Card }>;
  /** 含所有嵌套子分区在内的总卡片数（徽标展示用） */
  totalCardCount: number;
  /** Section 矩形 ∪ 子卡矩形 ∪ 子分区包围盒，四周扩展 SECTION_PADDING（渲染层按它画背景，不写回数据库） */
  bounds: { x: number; y: number; width: number; height: number };
}

/**
 * 白板分区成组（支持多层嵌套）：每个 Section + 深度 + 直属子卡片 + 自底向上扩展后的包围盒。
 *
 * - 返回顺序按「父在前、子在后（同层按 sortOrder）」，保证外层分区总画在内层分区下面；
 * - 包围盒 = Section 自身矩形 ∪ 直属子卡矩形 ∪ 子分区包围盒，再向四周扩 `SECTION_PADDING`；
 * - 子卡坐标缺失 / 卡片不存在 / 脏父级时静默兜底，不让坏数据把整块画崩。
 */
export function selectBoardSections(db: CrystalDb, viewId: string): BoardSectionGroup[] {
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'board') return [];
  const sections = selectViewSections(db, viewId);
  if (sections.length === 0) return [];

  const sectionById = new Map(sections.map((section) => [section.id, section]));
  const sectionIds = new Set(sectionById.keys());
  const itemsBySection = new Map<string, Array<{ item: ViewCardItem; card: Card }>>();
  for (const entry of selectViewCards(db, viewId)) {
    const parentItemId = entry.item.parentItemId;
    if (!parentItemId || !sectionIds.has(parentItemId)) continue;
    const bucket = itemsBySection.get(parentItemId);
    if (bucket) bucket.push(entry);
    else itemsBySection.set(parentItemId, [entry]);
  }

  // 解析每个分区的合法父级与深度（防成环）
  const parentOf = new Map<string, string | null>();
  const depthOf = new Map<string, number>();
  const childrenOf = new Map<string | null, ViewSectionItem[]>();
  for (const section of sections) {
    let parentId: string | null =
      section.parentItemId && section.parentItemId !== section.id && sectionIds.has(section.parentItemId)
        ? section.parentItemId
        : null;
    if (parentId) {
      const visited = new Set<string>([section.id]);
      let cursor: string | null | undefined = parentId;
      while (cursor) {
        if (visited.has(cursor)) {
          parentId = null;
          break;
        }
        visited.add(cursor);
        cursor = sectionById.get(cursor)?.parentItemId;
      }
    }
    parentOf.set(section.id, parentId);
    const bucket = childrenOf.get(parentId);
    if (bucket) bucket.push(section);
    else childrenOf.set(parentId, [section]);
  }

  const ordered: ViewSectionItem[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const child of childrenOf.get(parentId) ?? []) {
      if (depthOf.has(child.id)) continue;
      depthOf.set(child.id, depth);
      ordered.push(child);
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  // 兜底：若存在孤立环，保证不丢分区
  for (const section of sections) {
    if (!depthOf.has(section.id)) {
      depthOf.set(section.id, 0);
      parentOf.set(section.id, null);
      ordered.push(section);
    }
  }

  // 自底向上计算包围盒与总卡片数：父分区自动包住所有子分区
  const groupById = new Map<string, BoardSectionGroup>();
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const section = ordered[index];
    const items = itemsBySection.get(section.id) ?? [];
    const childSections = (childrenOf.get(section.id) ?? [])
      .map((child) => groupById.get(child.id))
      .filter((entry): entry is BoardSectionGroup => Boolean(entry));
    const rect = sectionRect(section);
    let minX = rect.x;
    let minY = rect.y;
    let maxX = rect.x + rect.width;
    let maxY = rect.y + rect.height;
    for (const { item } of items) {
      const x = typeof item.posX === 'number' && Number.isFinite(item.posX) ? item.posX : rect.x;
      const y = typeof item.posY === 'number' && Number.isFinite(item.posY) ? item.posY : rect.y;
      const cardWidth = boardCardWidthOf(item);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + cardWidth);
      maxY = Math.max(maxY, y + BOARD_CARD_DEFAULT_HEIGHT);
    }
    let totalCardCount = items.length;
    for (const child of childSections) {
      totalCardCount += child.totalCardCount;
      minX = Math.min(minX, child.bounds.x);
      minY = Math.min(minY, child.bounds.y - SECTION_HEADER_HEIGHT);
      maxX = Math.max(maxX, child.bounds.x + child.bounds.width);
      maxY = Math.max(maxY, child.bounds.y + child.bounds.height);
    }
    groupById.set(section.id, {
      section,
      depth: depthOf.get(section.id) ?? 0,
      parentSectionId: parentOf.get(section.id) ?? null,
      items,
      totalCardCount,
      bounds: {
        x: minX - SECTION_PADDING,
        y: minY - SECTION_PADDING,
        width: maxX - minX + SECTION_PADDING * 2,
        height: Math.max(maxY - minY + SECTION_PADDING * 2, SECTION_HEADER_HEIGHT + SECTION_PADDING * 2),
      },
    });
  }

  return ordered.map((section) => groupById.get(section.id)!);
}

/**
 * 白板自由卡片：没有分区归属，或 parentItemId 指向了不存在的分区（坏数据静默当作自由卡片）。
 * 按 sortOrder；UI 用来画「未分组」区域。
 */
export function selectUngroupedBoardItems(
  db: CrystalDb,
  viewId: string,
): Array<{ item: ViewCardItem; card: Card }> {
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'board') return [];
  const sectionIds = new Set(selectViewSections(db, viewId).map((section) => section.id));
  return selectViewCards(db, viewId).filter(
    (entry) => !entry.item.parentItemId || !sectionIds.has(entry.item.parentItemId),
  );
}

/**
 * 看板列 → 卡片。
 * 列定义读 `view.config.columns`（v5；缺失时回落默认三列，见 `viewColumns`）；
 * columnKey 不命中列的坏数据并入第一列，而不是"隐藏"——用户挂上去的卡不能凭空消失。
 * v3.2：额外返回「是不是待办列」与完成数拖（done 只看 item.doneAt）。
 */
export interface KanbanColumnGroup {
  key: string;
  items: Array<{ item: ViewCardItem; card: Card }>;
  /** 待办列（config.columnMeta[key].kind === 'todo'） */
  todo: boolean;
  /** 待办列里已完成数量 */
  doneCount: number;
}

export function selectKanbanColumns(db: CrystalDb, viewId: string): KanbanColumnGroup[] {
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'kanban') return [];
  const columns = viewColumns(view);
  const entries = selectViewCards(db, viewId);
  const buckets = new Map<string, Array<{ item: ViewCardItem; card: Card }>>();
  for (const column of columns) buckets.set(column, []);
  for (const entry of entries) {
    const key =
      entry.item.columnKey && buckets.has(entry.item.columnKey) ? entry.item.columnKey : columns[0];
    buckets.get(key)!.push(entry);
  }
  return columns.map((key) => {
    const items = buckets.get(key) ?? [];
    const todo = isTodoColumn(view, key);
    return {
      key,
      items,
      todo,
      doneCount: todo ? items.filter((entry) => typeof entry.item.doneAt === 'number').length : 0,
    };
  });
}

/** v3.3：PDF 视图里的卡片按页码分组（升序）。 */
export function selectPdfViewCardsByPage(
  db: CrystalDb,
  viewId: string,
): Array<{ page: number; items: Array<{ item: ViewCardItem; card: Card }> }> {
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'pdf') return [];
  const entries = selectViewCards(db, viewId);
  const byPage = new Map<number, Array<{ item: ViewCardItem; card: Card }>>();
  for (const entry of entries) {
    const page = entry.item.page ?? 1;
    const bucket = byPage.get(page);
    if (bucket) bucket.push(entry);
    else byPage.set(page, [entry]);
  }
  return Array.from(byPage.keys())
    .sort((a, b) => a - b)
    .map((page) => ({ page, items: byPage.get(page) ?? [] }));
}

// ---------------------------------------------------------------------------
// 行内 #标签（v3.2）：flomo 式分类依据。
// 标签只从正文派生、不进数据库——写作时随手写 #选题，顶栏「标签筛选」就能按它筛。
// ---------------------------------------------------------------------------

/**
 * 标签词法：`#` 后紧跟 1–24 个「中文 / 字母 / 数字 / _ / -」，遇到空白或标点即结束。
 * 刻意不吃 `# 标题`（井号后带空格是 Markdown 标题，不是标签），也不吃 `##` 这种多级标题。
 */
const HASHTAG_PATTERN = /(^|[^\w#&/])#([\p{L}\p{N}_-]{1,24})/gu;

/** HTML 实体 / URL 里的井号（`&#39;`、`href="#top"`）不应该被读成标签。 */
const HASHTAG_IGNORE = new Set(['39', '34', 'x27', 'x22', 'top', 'bottom']);

export interface HashtagMatch {
  /** `#` 字符在原始文本中的起始下标（含 `#`） */
  start: number;
  /** 标签在原始文本中的结束下标（不含） */
  end: number;
  /** 不含 `#` 的标签名 */
  tag: string;
}

/** 扫描文本中的所有合法 `#标签` 位置（与 `extractHashtags` 词法完全一致，供编辑态 / 读态共用）。 */
export function findHashtagMatches(text: string): HashtagMatch[] {
  if (!text || !text.includes('#')) return [];
  const matches: HashtagMatch[] = [];
  for (const match of text.matchAll(HASHTAG_PATTERN)) {
    const prefix = match[1] ?? '';
    const tag = match[2];
    if (!tag || HASHTAG_IGNORE.has(tag)) continue;
    // 纯数字（#123）更像编号 / 色值，不收；至少含一个字母或中文/下划线
    if (/^\d+$/.test(tag)) continue;
    const start = (match.index ?? 0) + prefix.length;
    matches.push({ start, end: start + 1 + tag.length, tag });
  }
  return matches;
}

/** 从一段文本提取 `#标签`（去重、保持出现顺序）。 */
export function extractHashtags(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const { tag } of findHashtagMatches(text)) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

/** 一张卡上的全部标签：note 取正文纯文本投影，交互卡取标题。 */
export function selectCardTags(card: Card): string[] {
  const text = isNoteCard(card) ? card.payload.text : card.payload.title;
  return extractHashtags(text ?? '');
}

/** 标签计数（按出现次数降序、同次数按字典序），供「标签筛选」菜单与搜索用。 */
export function selectTagCounts(
  db: CrystalDb,
  options: { libraryId?: string | null } = {},
): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const card of selectVisibleCards(db)) {
    if (options.libraryId && card.libraryId !== options.libraryId) continue;
    for (const tag of selectCardTags(card)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));
}

/** 一张卡是否命中当前标签筛选。 */
export function cardMatchesTag(card: Card, tag: string | null | undefined): boolean {
  if (!tag) return true;
  return selectCardTags(card).includes(tag);
}

/** 未打任何 `#标签` 的可见卡片数（标签管理与 AI 整理用）。 */
export function selectUntaggedCardCount(
  db: CrystalDb,
  options: { libraryId?: string | null } = {},
): number {
  let count = 0;
  for (const card of selectVisibleCards(db)) {
    if (options.libraryId && card.libraryId !== options.libraryId) continue;
    if (selectCardTags(card).length === 0) count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// 卡片位置 / 反链（跨库软引用的数据源）
// ---------------------------------------------------------------------------

export interface CardViewLocation {
  libraryId: string;
  libraryTitle: string;
  libraryIcon: string;
  viewId: string;
  viewTitle: string;
  viewType: ViewType;
  /** 导图分支：卡片挂在哪个分支下；白板 / 看板为 null */
  nodeItemId: string | null;
  nodeTitle: string | null;
  /** v5 白板：卡片所属 Section 标题；导图 / 看板为 null */
  sectionTitle: string | null;
  /** 视图所属库 !== 卡片主库 → 跨库软引用（UI 用 accent 区分） */
  isCrossLibrary: boolean;
}

interface CardLocationCandidate {
  location: CardViewLocation;
  libraryOrder: string;
  viewOrder: string;
  itemOrder: string;
}

/**
 * 一张卡被哪些视图投影（反链位置）。
 * 排序：主库排序键 → 视图排序键 → 视图项排序键，保证同一张卡的位置胶囊顺序稳定。
 */
export function selectCardLocations(db: CrystalDb, cardId: string): CardViewLocation[] {
  const card = selectCard(db, cardId);
  if (!card) return [];
  const libraryById = new Map(db.libraries.map((library) => [library.id, library]));
  const viewById = new Map(db.views.map((view) => [view.id, view]));
  const nodeById = new Map<string, ViewNodeItem>();
  const sectionById = new Map<string, ViewSectionItem>();
  for (const item of db.viewItems) {
    if (isViewNodeItem(item)) nodeById.set(item.id, item);
    else if (isViewSectionItem(item)) sectionById.set(item.id, item);
  }

  const candidates: CardLocationCandidate[] = [];
  for (const item of db.viewItems) {
    if (!isViewCardItem(item) || item.cardId !== cardId) continue;
    const view = viewById.get(item.viewId);
    if (!view) continue;
    const library = libraryById.get(view.libraryId);
    if (!library) continue;
    const node = view.viewType === 'mindmap' && item.parentItemId ? nodeById.get(item.parentItemId) : undefined;
    const section =
      view.viewType === 'board' && item.parentItemId ? sectionById.get(item.parentItemId) : undefined;
    const boardSection = section && section.viewId === view.id ? section : undefined;
    candidates.push({
      location: {
        libraryId: library.id,
        libraryTitle: library.title,
        libraryIcon: library.icon,
        viewId: view.id,
        viewTitle: view.title,
        viewType: view.viewType,
        nodeItemId: node?.id ?? null,
        nodeTitle: node?.title ?? null,
        sectionTitle: boardSection?.title ?? null,
        isCrossLibrary: view.libraryId !== card.libraryId,
      },
      libraryOrder: library.sortOrder,
      viewOrder: view.sortOrder,
      itemOrder: item.sortOrder,
    });
  }

  candidates.sort((a, b) => {
    if (a.libraryOrder !== b.libraryOrder) return a.libraryOrder < b.libraryOrder ? -1 : 1;
    if (a.viewOrder !== b.viewOrder) return a.viewOrder < b.viewOrder ? -1 : 1;
    if (a.itemOrder !== b.itemOrder) return a.itemOrder < b.itemOrder ? -1 : 1;
    return 0;
  });
  return candidates.map((candidate) => candidate.location);
}

/** 一张卡被多少个视图投影（"被 N 处引用"）。 */
export function selectCardViewCount(db: CrystalDb, cardId: string): number {
  return db.viewItems.reduce(
    (count, item) => (isViewCardItem(item) && item.cardId === cardId ? count + 1 : count),
    0,
  );
}

/** P1-4：从单份富文本文档中提取全部卡片引用（行内 `cardLink` 与全文内嵌 `cardEmbed`）。 */
export interface ExtractedCardRef {
  cardId: string;
  kind: 'inline' | 'embed';
  context: string;
}

export function extractDocCardRefs(doc: NoteCard['payload']['doc']): ExtractedCardRef[] {
  const refs: ExtractedCardRef[] = [];
  const walkInlines = (inlines: unknown, blockText: string) => {
    if (!Array.isArray(inlines)) return;
    for (const item of inlines) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { type?: string; props?: Record<string, unknown>; content?: unknown };
      if (rec.type === 'cardLink') {
        const targetId = typeof rec.props?.cardId === 'string' ? rec.props.cardId.trim() : '';
        if (targetId) {
          refs.push({ cardId: targetId, kind: 'inline', context: blockText });
        }
      } else if (Array.isArray(rec.content)) {
        walkInlines(rec.content, blockText);
      }
    }
  };
  const walkBlocks = (blocks: readonly { type: string; props?: Record<string, unknown>; content?: unknown; children?: readonly unknown[] }[]) => {
    for (const block of blocks) {
      if (block.type === 'cardEmbed') {
        const targetId = typeof block.props?.cardId === 'string' ? block.props.cardId.trim() : '';
        const label = typeof block.props?.label === 'string' ? block.props.label.trim() : '';
        if (targetId) {
          refs.push({
            cardId: targetId,
            kind: 'embed',
            context: label ? `全文内嵌「${label}」` : '全文内嵌引用',
          });
        }
      } else if (Array.isArray(block.content)) {
        const snippet = block.content
          .map((item) => {
            if (!item || typeof item !== 'object') return '';
            const rec = item as { type?: string; text?: string; props?: Record<string, unknown> };
            if (rec.type === 'cardLink') return `[[${String(rec.props?.label || '')}]]`;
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
  walkBlocks(doc.blocks);
  return refs;
}

export interface CardBacklinkMention {
  sourceCard: Card;
  sourceLibraryTitle: string;
  kind: 'inline' | 'embed';
  context: string;
}

export interface CardBacklinksResult {
  mentions: CardBacklinkMention[];
  locations: CardViewLocation[];
  boundCards: Array<{ card: Card; role: 'interactive' | 'target'; permission: 'read' | 'read_write' }>;
  totalCount: number;
}

/**
 * P1-4：查询一张卡片的全部反向链接与出现位置：
 * 1. 被哪些文档卡片通过 `[[` 行内胶囊或全文内嵌引用；
 * 2. 被挂载在哪些空间视图（白板 / 导图 / 看板 / PDF）；
 * 3. 与哪些交互卡存在 CardBinding 读写绑定。
 */
export function selectCardBacklinks(db: CrystalDb, cardId: string): CardBacklinksResult {
  const libMap = new Map(db.libraries.map((l) => [l.id, l.title]));
  const cardMap = new Map(
    db.cards.filter((c) => c.triageStatus !== 'trashed').map((c) => [c.id, c]),
  );

  const mentions: CardBacklinkMention[] = [];
  const seenMentionCardIds = new Set<string>();

  for (const card of cardMap.values()) {
    if (card.id === cardId || !isNoteCard(card)) continue;
    const refs = extractDocCardRefs(card.payload.doc);
    const matching = refs.filter((r) => r.cardId === cardId);
    if (matching.length > 0 && !seenMentionCardIds.has(card.id)) {
      seenMentionCardIds.add(card.id);
      const preferred = matching.find((m) => m.kind === 'embed') ?? matching[0];
      mentions.push({
        sourceCard: card,
        sourceLibraryTitle: libMap.get(card.libraryId) ?? '未归类',
        kind: preferred.kind,
        context: preferred.context,
      });
    }
  }
  mentions.sort((a, b) => b.sourceCard.updatedAt - a.sourceCard.updatedAt);

  const locations = selectCardLocations(db, cardId);

  const boundCards: CardBacklinksResult['boundCards'] = [];
  for (const binding of db.bindings) {
    if (binding.targetCardId === cardId) {
      const interactive = cardMap.get(binding.interactiveCardId);
      if (interactive) {
        boundCards.push({ card: interactive, role: 'interactive', permission: binding.permission });
      }
    } else if (binding.interactiveCardId === cardId) {
      const target = cardMap.get(binding.targetCardId);
      if (target) {
        boundCards.push({ card: target, role: 'target', permission: binding.permission });
      }
    }
  }

  return {
    mentions,
    locations,
    boundCards,
    totalCount: mentions.length + locations.length + boundCards.length,
  };
}

export function selectViewCardItem(
  db: CrystalDb,
  viewId: string,
  cardId: string,
): ViewCardItem | undefined {
  return db.viewItems.find(
    (item): item is ViewCardItem =>
      item.viewId === viewId && isViewCardItem(item) && item.cardId === cardId,
  );
}

// ---------------------------------------------------------------------------
// 时间流 / 整理态
// ---------------------------------------------------------------------------

export function selectVisibleCards(db: CrystalDb): Card[] {
  return db.cards.filter((card) => card.triageStatus !== 'trashed');
}

/** 某个主库的卡片流（卡片唯一归属；不含 trashed）。 */
export function selectCardsByLibrary(db: CrystalDb, libraryId: string): Card[] {
  return selectVisibleCards(db).filter((card) => card.libraryId === libraryId);
}

/** 「未归类」= 归属系统库的卡片（整理态是推导结果，以 libraryId 为准）。 */
export function selectInboxCards(db: CrystalDb): Card[] {
  return selectCardsByLibrary(db, UNCATEGORIZED_LIB_ID);
}

export function selectInboxCount(db: CrystalDb): number {
  return selectInboxCards(db).length;
}

export function selectTodayCount(db: CrystalDb, today: string = todayKey()): number {
  return selectVisibleCards(db).reduce(
    (count, card) => (dayKeyOfTimestamp(card.capturedDate) === today ? count + 1 : count),
    0,
  );
}

/** 某一天记了几条（日期筛选横幅用）。 */
export function selectSelectedDayCount(db: CrystalDb, day: string): number {
  return selectVisibleCards(db).reduce(
    (count, card) => (dayKeyOfTimestamp(card.capturedDate) === day ? count + 1 : count),
    0,
  );
}

/**
 * 某一天「新建或编辑过」的卡片（「我的」页导出 / 计数用；v10 起不再在 Me 里铺列表）。
 */
export interface DayActivityEntry {
  card: Card;
  /** 这一天里最后一次动它的时刻（ms）：新建卡的创建时间，编辑卡的更新时间 */
  changedAt: number;
  /** 这一天是新建的，还是之前就有、今天改过 */
  kind: 'created' | 'edited';
}

export function selectDayActivity(db: CrystalDb, day: string): DayActivityEntry[] {
  const entries: DayActivityEntry[] = [];
  for (const card of selectVisibleCards(db)) {
    const createdKey = dayKeyOfTimestamp(card.capturedDate);
    const updatedMs = Number.isFinite(card.updatedAt) ? Math.max(card.updatedAt, card.createdAt) : card.createdAt;
    const editedKey = toDateKey(new Date(updatedMs));
    if (createdKey !== day && editedKey !== day) continue;
    entries.push({
      card,
      changedAt: editedKey === day ? updatedMs : card.createdAt,
      kind: createdKey === day ? 'created' : 'edited',
    });
  }
  return entries.sort((a, b) => b.changedAt - a.changedAt);
}

export interface StreamGroup {
  dateKey: string;
  cards: Card[];
}

/**
 * 时间流：按日倒序分组；组内按记录时间倒序（刚记的在最上面）。
 *
 * - `options.libraryId`：null / 不传 = 全部可见卡片；传主库 id = 该库卡片流；
 * - `options.dateFilter`：限定某一天（热力图 / 日筛选横幅）；
 * - 同一分钟连记多条时 capturedDate 相同，用 createdAt 兜底，保证后写入的在前，
 *   也让排序结果不受数组顺序（IndexedDB getAll 按主键返回）影响。
 */
export function selectGroupedStream(
  db: CrystalDb,
  options: { libraryId?: string | null; dateFilter?: string | null } = {},
): StreamGroup[] {
  const { libraryId = null, dateFilter = null } = options;
  const visible = selectVisibleCards(db).filter(
    (card) => (!libraryId || card.libraryId === libraryId) &&
      (!dateFilter || dayKeyOfTimestamp(card.capturedDate) === dateFilter),
  );

  const groups = new Map<string, Card[]>();
  for (const card of visible) {
    const key = dayKeyOfTimestamp(card.capturedDate);
    const bucket = groups.get(key);
    if (bucket) bucket.push(card);
    else groups.set(key, [card]);
  }

  return [...groups.entries()]
    .map(([dateKey, cards]) => ({ dateKey, cards: [...cards].sort(byCapturedDesc) }))
    .sort((a, b) => (a.dateKey < b.dateKey ? 1 : -1));
}

/**
 * 日志流置顶组：与日期组使用同一套范围过滤（主库 / 待归库 / 日期），
 * 但只取 `pinnedAt` 有效的卡片，按“最近置顶”在前排序。
 * 调用方负责把置顶卡从日期组里排除，避免同一张卡在时间流里出现两次。
 */
export function selectPinnedStreamCards(
  db: CrystalDb,
  options: { libraryId?: string | null; dateFilter?: string | null } = {},
): Card[] {
  const { libraryId = null, dateFilter = null } = options;
  return selectVisibleCards(db)
    .filter(
      (card) =>
        typeof card.pinnedAt === 'number' &&
        Number.isFinite(card.pinnedAt) &&
        card.pinnedAt > 0 &&
        (!libraryId || card.libraryId === libraryId) &&
        (!dateFilter || dayKeyOfTimestamp(card.capturedDate) === dateFilter),
    )
    .sort((a, b) => {
      const pinnedDelta = (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
      return pinnedDelta !== 0 ? pinnedDelta : byCapturedDesc(a, b);
    });
}

/** 记录时间倒序；同分钟按写入先后（后写的在前）。 */
function byCapturedDesc(a: Card, b: Card): number {
  if (a.capturedDate !== b.capturedDate) return a.capturedDate < b.capturedDate ? 1 : -1;
  if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
  return 0;
}

// ---------------------------------------------------------------------------
// Memo 每日热力图（12 周 × 7 天贡献格）—— v4 不变
// ---------------------------------------------------------------------------

export interface HeatmapCell {
  dateKey: string;
  count: number;
  isToday: boolean;
  isFuture: boolean;
}

export interface HeatmapData {
  countByDay: Record<string, number>;
  todayCount: number;
  streak: number;
  total: number;
  activeDays: number;
  weeks: HeatmapCell[][];
  monthLabels: Array<{ weekIndex: number; label: string }>;
}

export const HEATMAP_WEEKS = 12;

export function selectHeatmap(cards: readonly Card[], today: string = todayKey()): HeatmapData {
  const countByDay: Record<string, number> = {};
  for (const card of cards) {
    const key = dayKeyOfTimestamp(card.capturedDate, today);
    countByDay[key] = (countByDay[key] ?? 0) + 1;
  }

  const todayDate = parseDateKey(today);

  // 连续记录：从今天（今天没记就从昨天）往前数
  let streak = 0;
  let cursor = new Date(todayDate);
  if (!countByDay[toDateKey(cursor)]) cursor = addDays(cursor, -1);
  while ((countByDay[toDateKey(cursor)] ?? 0) > 0) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }

  // 12 周网格，列 = 周（周一开始），行 = 周一到周日；最后一列是本周
  const mondayOffset = (todayDate.getDay() + 6) % 7;
  const endOfWeek = addDays(todayDate, 6 - mondayOffset);
  const startDate = addDays(endOfWeek, -(HEATMAP_WEEKS * 7 - 1));

  const weeks: HeatmapCell[][] = [];
  const monthLabels: Array<{ weekIndex: number; label: string }> = [];
  let lastMonth = -1;

  for (let w = 0; w < HEATMAP_WEEKS; w += 1) {
    const column: HeatmapCell[] = [];
    for (let d = 0; d < 7; d += 1) {
      const cellDate = addDays(startDate, w * 7 + d);
      const dateKey = toDateKey(cellDate);
      const isFuture = dateKey > today;
      if (d === 0) {
        const month = cellDate.getMonth() + 1;
        if (month !== lastMonth) {
          monthLabels.push({ weekIndex: w, label: `${month}月` });
          lastMonth = month;
        }
      }
      column.push({
        dateKey,
        count: isFuture ? 0 : (countByDay[dateKey] ?? 0),
        isToday: dateKey === today,
        isFuture,
      });
    }
    weeks.push(column);
  }

  return {
    countByDay,
    todayCount: countByDay[today] ?? 0,
    streak,
    total: cards.length,
    activeDays: Object.values(countByDay).filter((count) => count > 0).length,
    weeks,
    monthLabels,
  };
}

// ---------------------------------------------------------------------------
// 查找
// ---------------------------------------------------------------------------

export type SearchResult =
  | {
      kind: 'card';
      card: Card;
      /** 命中卡片被投影进的第一个视图；nodeItemId 让搜索落点能精确选中导图分支（不用按标题反查） */
      matchedView?: {
        view: WorkspaceView;
        library: Library;
        nodeTitle?: string;
        nodeItemId?: string | null;
      };
    }
  | { kind: 'tag'; tag: string; count: number }
  | { kind: 'library'; library: Library }
  | { kind: 'view'; view: WorkspaceView; library: Library }
  | { kind: 'node'; node: ViewNodeItem; view: WorkspaceView; library: Library };

function includesQuery(haystack: string, query: string): boolean {
  return haystack.toLowerCase().includes(query.toLowerCase());
}

function cardSearchText(card: Card): string {
  return isNoteCard(card) ? card.payload.text : card.payload.title;
}

/**
 * 一个输入框搜四类：卡片（正文 / 表格单元格）、主库标题、视图标题、导图分支标题。
 * 卡片结果的 `matchedView` 指向它被投影进的第一个视图（最近一条反链），
 * 搜索面板据此决定"打开视图并选中分支"还是"进卡片主库流"。
 */
export function selectSearchResults(db: CrystalDb, rawQuery: string, limit = 20): SearchResult[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const results: SearchResult[] = [];

  const views = selectViews(db);
  const viewById = new Map(views.map((view) => [view.id, view]));
  const libraryById = new Map(db.libraries.map((library) => [library.id, library]));
  const nodeById = new Map<string, ViewNodeItem>();
  const cardViewItems = new Map<string, ViewCardItem[]>();
  for (const item of db.viewItems) {
    if (isViewNodeItem(item)) {
      nodeById.set(item.id, item);
      continue;
    }
    if (!isViewCardItem(item)) continue; // v5：section 不参与卡片反链索引
    const bucket = cardViewItems.get(item.cardId);
    if (bucket) bucket.push(item);
    else cardViewItems.set(item.cardId, [item]);
  }

  // 标签：输入 `#词` 或命中已有标签名时置顶给出筛选入口（最多 5 个）
  const cleanTagQuery = query.replace(/^#+/, '').trim();
  if (cleanTagQuery || query.startsWith('#')) {
    const tagMatches = selectTagCounts(db).filter((entry) =>
      cleanTagQuery ? includesQuery(entry.tag, cleanTagQuery) : true,
    );
    for (const entry of tagMatches.slice(0, 5)) {
      results.push({ kind: 'tag', tag: entry.tag, count: entry.count });
    }
  }

  // 卡片：正文 / 表格单元格（note 的 text 投影）或交互卡标题
  const cardResults: SearchResult[] = [];
  for (const card of selectVisibleCards(db)) {
    if (cardResults.length >= limit) break;
    if (!includesQuery(cardSearchText(card), query)) continue;
    const items = sortByOrder(cardViewItems.get(card.id) ?? []);
    let matchedView:
      | { view: WorkspaceView; library: Library; nodeTitle?: string; nodeItemId?: string | null }
      | undefined;
    for (const item of items) {
      const view = viewById.get(item.viewId);
      if (!view) continue;
      const library = libraryById.get(view.libraryId);
      if (!library) continue;
      const node = view.viewType === 'mindmap' && item.parentItemId ? nodeById.get(item.parentItemId) : undefined;
      matchedView = {
        view,
        library,
        ...(node ? { nodeTitle: node.title, nodeItemId: node.id } : {}),
      };
      break;
    }
    cardResults.push({ kind: 'card', card, ...(matchedView ? { matchedView } : {}) });
  }
  results.push(...cardResults);

  // 主库 / 视图 / 分支：各类最多 limit 条，避免一次输入把整个库刷进结果面板
  let libraryCount = 0;
  for (const library of sortByOrder(db.libraries)) {
    if (libraryCount >= limit) break;
    if (!includesQuery(library.title, query)) continue;
    results.push({ kind: 'library', library });
    libraryCount += 1;
  }

  let viewCount = 0;
  for (const view of views) {
    if (viewCount >= limit) break;
    const library = libraryById.get(view.libraryId);
    if (!library || !includesQuery(view.title, query)) continue;
    results.push({ kind: 'view', view, library });
    viewCount += 1;
  }

  let nodeCount = 0;
  for (const node of sortByOrder(db.viewItems.filter(isViewNodeItem))) {
    if (nodeCount >= limit) break;
    if (!includesQuery(node.title, query)) continue;
    const view = viewById.get(node.viewId);
    if (!view) continue;
    const library = libraryById.get(view.libraryId);
    if (!library) continue;
    results.push({ kind: 'node', node, view, library });
    nodeCount += 1;
  }

  return results;
}

// ---------------------------------------------------------------------------
// 其它
// ---------------------------------------------------------------------------

export function selectCard(db: CrystalDb, cardId: string | null | undefined): Card | undefined {
  if (!cardId) return undefined;
  return db.cards.find((card) => card.id === cardId);
}

/** 按 id 取卡（保持 db 数组顺序，方便 AI 上下文 / 批量操作稳定）。 */
export function selectCards(db: CrystalDb, cardIds: readonly string[]): Card[] {
  const wanted = new Set(cardIds);
  return db.cards.filter((card) => wanted.has(card.id));
}

export interface BoundTableInfo {
  card: NoteCard;
  block: RichBlock;
}

/** 交互卡绑定的目标文档卡 + 表格块（显式绑定；目标没有表格时返回 undefined）。 */
export function selectBoundTable(db: CrystalDb, interactiveCardId: string): BoundTableInfo | undefined {
  const binding = db.bindings.find((item) => item.interactiveCardId === interactiveCardId);
  if (!binding) return undefined;
  const card = selectCard(db, binding.targetCardId);
  if (!card || card.cardType !== 'note') return undefined;
  const block = resolveBoundTableBlock(card, binding.targetBlockId);
  return block ? { card, block } : undefined;
}

export interface DbStats {
  libraries: number;
  views: number;
  viewItems: number;
  cards: number;
  bindings: number;
  inbox: number;
  aiCards: number;
  activeDays: number;
  firstCapturedDate: string | null;
}

export function selectStats(db: CrystalDb): DbStats {
  const dates = db.cards.map((card) => dayKeyOfTimestamp(card.capturedDate)).sort();
  return {
    libraries: db.libraries.length,
    views: db.views.length,
    viewItems: db.viewItems.length,
    cards: db.cards.length,
    bindings: db.bindings.length,
    inbox: selectInboxCount(db),
    aiCards: db.cards.filter((card) => card.authorType === 'ai_synthesized').length,
    activeDays: new Set(dates).size,
    firstCapturedDate: dates[0] ?? null,
  };
}

/** 距离今天最近的一条记录（"上次记录"提示）。 */
export function selectLastCaptured(db: CrystalDb): Card | undefined {
  return [...selectVisibleCards(db)].sort((a, b) => {
    if (a.capturedDate !== b.capturedDate) return a.capturedDate < b.capturedDate ? 1 : -1;
    return b.createdAt - a.createdAt;
  })[0];
}

export function selectDaysSinceLastCapture(db: CrystalDb, today: string = todayKey()): number | null {
  const last = selectLastCaptured(db);
  if (!last) return null;
  return Math.max(0, diffDays(today, dayKeyOfTimestamp(last.capturedDate, today)));
}

/** 热力图悬停文案：'11月16日 周日 · 记了 6 条' */
export function formatHeatmapCellLabel(cell: HeatmapCell): string {
  return `${formatMonthDay(cell.dateKey)} · 记了 ${cell.count} 条`;
}

/** 卡片所属日期键（视图统一从这里取，方便测试注入）。 */
export function dateOf(card: Card): string {
  return dayKeyOfTimestamp(card.capturedDate);
}

export function startOfToday(): Date {
  return startOfDay(new Date());
}