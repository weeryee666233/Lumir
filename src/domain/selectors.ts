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
import { extractDocCardRefsCached, getCachedCardTags, getDbIndex, type ExtractedCardRef } from './dbIndex';
import { orderBetween, sortByOrder } from './order';
import { resolveBoundTableBlock } from './ops';
import { searchIndexedCards } from './searchIndex';
import {
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  UNCATEGORIZED_LIB_ID,
  boardCardWidthOf,
  cardLabel,
  isNoteCard,
  isTodoColumn,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  sectionRect,
  viewColumns,
  viewEdges,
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
  return [...getDbIndex(db).sortedLibraries];
}

/** 「我的库」：系统库「未归类」不在其中（它作为收集箱快捷入口单独出现）。 */
export function selectUserLibraries(db: CrystalDb): Library[] {
  return [...getDbIndex(db).userLibraries];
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
  const lib = getDbIndex(db).librariesById.get(UNCATEGORIZED_LIB_ID);
  return lib ?? FALLBACK_UNCATEGORIZED;
}

export function selectLibrary(db: CrystalDb, libraryId: string | null | undefined): Library | undefined {
  if (!libraryId) return undefined;
  return getDbIndex(db).librariesById.get(libraryId);
}

/** 主库里的卡片数（不含 trashed——和卡片流里能看到的条数一致）。 */
export function selectLibraryCardCount(db: CrystalDb, libraryId: string): number {
  return getDbIndex(db).cardsByLibrary.get(libraryId)?.length ?? 0;
}

/** v10+：主库内的文件夹（按 sortOrder；缺省返回空数组）。 */
export function selectLibraryFolders(db: CrystalDb, libraryId: string): LibraryFolder[] {
  const library = selectLibrary(db, libraryId);
  return sortByOrder((library?.folders ?? []).filter((folder) => Boolean(folder.id)));
}

export interface LibraryFolderTreeNode extends LibraryFolder {
  /** 嵌套深度：0 = 主库顶层文件夹，1 = 一级子文件夹 … */
  depth: number;
  /** 合法的父文件夹 id（顶层为 null） */
  parentId: string | null;
  /** 从顶层到当前文件夹的标题路径 */
  path: string[];
}

/** 主库内树状文件夹的 DFS 扁平序列（父在前、子在后、同层按 sortOrder；自带成环保护）。 */
export function selectLibraryFolderTree(db: CrystalDb, libraryId: string): LibraryFolderTreeNode[] {
  const folders = selectLibraryFolders(db, libraryId);
  if (folders.length === 0) return [];
  const folderIds = new Set(folders.map((folder) => folder.id));
  const childrenOf = new Map<string | null, LibraryFolder[]>();
  for (const folder of folders) {
    const key = folder.parentId && folderIds.has(folder.parentId) && folder.parentId !== folder.id
      ? folder.parentId
      : null;
    const bucket = childrenOf.get(key);
    if (bucket) bucket.push(folder);
    else childrenOf.set(key, [folder]);
  }
  const result: LibraryFolderTreeNode[] = [];
  const visited = new Set<string>();
  const walk = (parentKey: string | null, depth: number, ancestorPath: string[]) => {
    for (const folder of childrenOf.get(parentKey) ?? []) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      const path = [...ancestorPath, folder.title];
      result.push({ ...folder, depth, parentId: parentKey, path });
      walk(folder.id, depth + 1, path);
    }
  };
  walk(null, 0, []);
  // 成环兜底：防止坏数据导致文件夹从树里凭空消失
  for (const folder of folders) {
    if (visited.has(folder.id)) continue;
    visited.add(folder.id);
    const path = [folder.title];
    result.push({ ...folder, depth: 0, parentId: null, path });
    walk(folder.id, 1, path);
  }
  return result;
}

/** 某文件夹从顶层到自身的路径（面包屑 & Markdown 镜像目录用；自带成环保护）。 */
export function selectFolderPath(db: CrystalDb, libraryId: string, folderId: string): LibraryFolder[] {
  const folders = selectLibraryFolders(db, libraryId);
  if (folders.length === 0) return [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const path: LibraryFolder[] = [];
  const visited = new Set<string>();
  let current = byId.get(folderId);
  while (current && !visited.has(current.id)) {
    path.unshift(current);
    visited.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

/** 某文件夹的所有后代文件夹 id（不含自身；用于防环与子树聚合统计）。 */
export function selectFolderDescendantIds(db: CrystalDb, libraryId: string, folderId: string): Set<string> {
  const folders = selectLibraryFolders(db, libraryId);
  const childrenOf = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.parentId) continue;
    const bucket = childrenOf.get(folder.parentId);
    if (bucket) bucket.push(folder.id);
    else childrenOf.set(folder.parentId, [folder.id]);
  }
  const descendants = new Set<string>();
  const stack = [folderId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const childId of childrenOf.get(cur) ?? []) {
      if (childId === folderId || descendants.has(childId)) continue;
      descendants.add(childId);
      stack.push(childId);
    }
  }
  return descendants;
}

/** 某文件夹直属子文件夹（parentId = null 表示主库顶层文件夹）。 */
export function selectChildFolders(
  db: CrystalDb,
  libraryId: string,
  parentId: string | null,
): LibraryFolder[] {
  const folders = selectLibraryFolders(db, libraryId);
  const validIds = new Set(folders.map((f) => f.id));
  return folders.filter((folder) => {
    const normalized = folder.parentId && validIds.has(folder.parentId) && folder.parentId !== folder.id
      ? folder.parentId
      : null;
    return normalized === (parentId ?? null);
  });
}

/** v10+：某个文件夹里的可见卡片（默认包含所有子文件夹里的卡片，更符合树形目录直觉）。 */
export function selectCardsInFolder(
  db: CrystalDb,
  libraryId: string,
  folderId: string,
  options?: { includeDescendants?: boolean },
): Card[] {
  const library = selectLibrary(db, libraryId);
  if (!library?.folders?.some((folder) => folder.id === folderId)) return [];
  const idx = getDbIndex(db);
  if (options?.includeDescendants === false) {
    return [...(idx.cardsByFolderKey.get(`${libraryId}\0${folderId}`) ?? [])];
  }
  const ids = [folderId, ...selectFolderDescendantIds(db, libraryId, folderId)];
  const result: Card[] = [];
  for (const id of ids) {
    const bucket = idx.cardsByFolderKey.get(`${libraryId}\0${id}`);
    if (bucket) result.push(...bucket);
  }
  return result;
}

/** v10+：文件夹卡片数（默认含子文件夹；列表角标用）。 */
export function selectFolderCardCount(
  db: CrystalDb,
  libraryId: string,
  folderId: string,
  options?: { includeDescendants?: boolean },
): number {
  const library = selectLibrary(db, libraryId);
  if (!library?.folders?.some((folder) => folder.id === folderId)) return 0;
  const idx = getDbIndex(db);
  if (options?.includeDescendants === false) {
    return idx.cardsByFolderKey.get(`${libraryId}\0${folderId}`)?.length ?? 0;
  }
  let count = idx.cardsByFolderKey.get(`${libraryId}\0${folderId}`)?.length ?? 0;
  for (const id of selectFolderDescendantIds(db, libraryId, folderId)) {
    count += idx.cardsByFolderKey.get(`${libraryId}\0${id}`)?.length ?? 0;
  }
  return count;
}

/** 某个文件夹直属的空间视图（folderId = null 表示挂在主库根目录的视图）。 */
export function selectViewsInFolder(
  db: CrystalDb,
  libraryId: string,
  folderId: string | null,
): WorkspaceView[] {
  const idx = getDbIndex(db);
  if (!folderId) {
    return [...(idx.rootViewsByLibrary.get(libraryId) ?? [])];
  }
  return [...(idx.viewsByFolderKey.get(`${libraryId}\0${folderId}`) ?? [])];
}

/** 某个文件夹内的视图数（默认包含子文件夹）。 */
export function selectFolderViewCount(
  db: CrystalDb,
  libraryId: string,
  folderId: string,
  options?: { includeDescendants?: boolean },
): number {
  const idx = getDbIndex(db);
  let count = idx.viewsByFolderKey.get(`${libraryId}\0${folderId}`)?.length ?? 0;
  if (options?.includeDescendants === false) return count;
  for (const id of selectFolderDescendantIds(db, libraryId, folderId)) {
    count += idx.viewsByFolderKey.get(`${libraryId}\0${id}`)?.length ?? 0;
  }
  return count;
}

/** v10：未归入任何文件夹的可见卡片。 */
export function selectUnfiledCards(db: CrystalDb, libraryId: string): Card[] {
  return [...(getDbIndex(db).unfiledCardsByLibrary.get(libraryId) ?? [])];
}

export function selectLibraryViewCount(db: CrystalDb, libraryId: string): number {
  return getDbIndex(db).viewsByLibrary.get(libraryId)?.length ?? 0;
}

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

export function selectViews(db: CrystalDb): WorkspaceView[] {
  return [...getDbIndex(db).sortedViews];
}

export function selectLibraryViews(db: CrystalDb, libraryId: string): WorkspaceView[] {
  return [...(getDbIndex(db).viewsByLibrary.get(libraryId) ?? [])];
}

export function selectView(db: CrystalDb, viewId: string | null | undefined): WorkspaceView | undefined {
  if (!viewId) return undefined;
  return getDbIndex(db).viewsById.get(viewId);
}

/** 视图里的视图项总数（分支 + 卡片 + 分区框），设置页 / 统计用。 */
export function selectViewItemCount(db: CrystalDb, viewId: string): number {
  return getDbIndex(db).viewItemsByView.get(viewId)?.length ?? 0;
}

/** 视图里的卡片挂载数（不含分支节点与 Section 分区框）。 */
export function selectViewCardCount(db: CrystalDb, viewId: string): number {
  return getDbIndex(db).viewCardsByView.get(viewId)?.length ?? 0;
}

// ---------------------------------------------------------------------------
// 视图项
// ---------------------------------------------------------------------------

export function selectViewItems(db: CrystalDb, viewId: string): ViewItem[] {
  return [...(getDbIndex(db).viewItemsByView.get(viewId) ?? [])];
}

export function selectViewItem(db: CrystalDb, itemId: string | null | undefined): ViewItem | undefined {
  if (!itemId) return undefined;
  return getDbIndex(db).viewItemsById.get(itemId);
}

export function selectViewNode(db: CrystalDb, itemId: string | null | undefined): ViewNodeItem | undefined {
  if (!itemId) return undefined;
  return getDbIndex(db).nodesById.get(itemId);
}

export function selectViewNodes(db: CrystalDb, viewId: string): ViewNodeItem[] {
  return [...(getDbIndex(db).viewNodesByView.get(viewId) ?? [])];
}

/** 视图里的卡片投影（按 sortOrder），坏数据（卡片不存在）静默跳过。 */
export function selectViewCards(db: CrystalDb, viewId: string): Array<{ item: ViewCardItem; card: Card }> {
  const idx = getDbIndex(db);
  const items = idx.viewCardsByView.get(viewId);
  if (!items || items.length === 0) return [];
  const result: Array<{ item: ViewCardItem; card: Card }> = [];
  for (const item of items) {
    const card = idx.cardsById.get(item.cardId);
    if (card && card.triageStatus !== 'trashed') result.push({ item, card });
  }
  return result;
}

/** 白板 / 视图里的 Section 分区框（按 sortOrder）。 */
export function selectViewSections(db: CrystalDb, viewId: string): ViewSectionItem[] {
  return [...(getDbIndex(db).viewSectionsByView.get(viewId) ?? [])];
}

/** 导图视图的根分支；一张导图恰好一个根，坏数据时取排序最前的那个。 */
export function selectRootViewNode(db: CrystalDb, viewId: string): ViewNodeItem | undefined {
  const nodes = getDbIndex(db).viewNodesByView.get(viewId);
  if (!nodes) return undefined;
  return nodes.find((node) => node.parentItemId === null);
}

export function selectViewNodeChildren(db: CrystalDb, nodeId: string): ViewNodeItem[] {
  const idx = getDbIndex(db);
  const node = idx.nodesById.get(nodeId);
  if (!node) return [];
  const nodes = idx.viewNodesByView.get(node.viewId) ?? [];
  return nodes.filter((item) => item.parentItemId === node.id);
}

/** 面包屑：从根到该分支的路径（含自己）；成环 / 悬空时安全截断。 */
export function selectViewNodePath(db: CrystalDb, nodeId: string): ViewNodeItem[] {
  const idx = getDbIndex(db);
  const path: ViewNodeItem[] = [];
  const visited = new Set<string>();
  let current = idx.nodesById.get(nodeId);
  while (current && !visited.has(current.id)) {
    path.unshift(current);
    visited.add(current.id);
    current = current.parentItemId ? idx.nodesById.get(current.parentItemId) : undefined;
  }
  return path;
}

/** 某个分支直属挂载的卡片（按 sortOrder）。 */
export function selectViewNodeCards(
  db: CrystalDb,
  viewId: string,
  nodeId: string,
): Array<{ item: ViewCardItem; card: Card }> {
  const idx = getDbIndex(db);
  const items = idx.viewCardsByView.get(viewId);
  if (!items || items.length === 0) return [];
  const result: Array<{ item: ViewCardItem; card: Card }> = [];
  for (const item of items) {
    if (item.parentItemId !== nodeId) continue;
    const card = idx.cardsById.get(item.cardId);
    if (card && card.triageStatus !== 'trashed') result.push({ item, card });
  }
  return result;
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
  const items = getDbIndex(db).viewCardsByView.get(viewId);
  if (!items) return 0;
  let count = 0;
  for (const item of items) {
    if (item.parentItemId === nodeId) count += 1;
  }
  return count;
}

/** 分支的子孙分支数（不含自己；面包屑 / 删除确认用）。 */
export function selectViewNodeDescendantCount(db: CrystalDb, nodeId: string): number {
  const idx = getDbIndex(db);
  const node = idx.nodesById.get(nodeId);
  if (!node) return 0;
  const nodes = idx.viewNodesByView.get(node.viewId) ?? [];
  const childrenOf = new Map<string, ViewNodeItem[]>();
  for (const item of nodes) {
    if (!item.parentItemId) continue;
    const bucket = childrenOf.get(item.parentItemId);
    if (bucket) bucket.push(item);
    else childrenOf.set(item.parentItemId, [item]);
  }
  const result = new Set<string>();
  const stack = [node.id];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const child of childrenOf.get(current) ?? []) {
      if (child.id === node.id || result.has(child.id)) continue; // 成环保护，不把自身算作子孙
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
      if (!section.collapsed) {
        minX = Math.min(minX, child.bounds.x);
        minY = Math.min(minY, child.bounds.y - SECTION_HEADER_HEIGHT);
        maxX = Math.max(maxX, child.bounds.x + child.bounds.width);
        maxY = Math.max(maxY, child.bounds.y + child.bounds.height);
      }
    }
    const bounds = section.collapsed
      ? {
          x: rect.x - SECTION_PADDING,
          y: rect.y - SECTION_PADDING,
          width: Math.max(220, Math.min(rect.width + SECTION_PADDING * 2, 340)),
          height: SECTION_HEADER_HEIGHT + 16,
        }
      : {
          x: minX - SECTION_PADDING,
          y: minY - SECTION_PADDING,
          width: maxX - minX + SECTION_PADDING * 2,
          height: Math.max(maxY - minY + SECTION_PADDING * 2, SECTION_HEADER_HEIGHT + SECTION_PADDING * 2),
        };
    groupById.set(section.id, {
      section,
      depth: depthOf.get(section.id) ?? 0,
      parentSectionId: parentOf.get(section.id) ?? null,
      items,
      totalCardCount,
      bounds,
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

/** 一张卡上的全部标签：note 取正文纯文本投影，交互卡取标题（带 WeakMap<Card> 缓存，返回副本防止外部误改缓存）。 */
export function selectCardTags(card: Card): string[] {
  return [...getCachedCardTags(card, extractHashtags)];
}

/** 标签计数（按出现次数降序、同次数按字典序），供「标签筛选」菜单与搜索用。 */
export function selectTagCounts(
  db: CrystalDb,
  options: { libraryId?: string | null } = {},
): Array<{ tag: string; count: number }> {
  const idx = getDbIndex(db);
  if (!options.libraryId) {
    return [...idx.getTagCountsAll(extractHashtags)];
  }
  const counts = new Map<string, number>();
  for (const card of idx.cardsByLibrary.get(options.libraryId) ?? []) {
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
  const idx = getDbIndex(db);
  if (!options.libraryId) {
    return idx.getUntaggedCountAll(extractHashtags);
  }
  let count = 0;
  for (const card of idx.cardsByLibrary.get(options.libraryId) ?? []) {
    if (selectCardTags(card).length === 0) count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// 卡片位置 / 反链（跨库软引用的数据源）
// ---------------------------------------------------------------------------

export interface CardViewLocation {
  /** 对应的 ViewCardItem id（用于白板/导图/PDF 精准定位） */
  itemId: string;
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
  /** v3.3 PDF：卡片锚定的页码（1-based）；非 PDF 视图为 null */
  page: number | null;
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
  const idx = getDbIndex(db);
  const card = idx.cardsById.get(cardId);
  if (!card) return [];
  const items = idx.viewCardsByCardId.get(cardId);
  if (!items || items.length === 0) return [];

  const candidates: CardLocationCandidate[] = [];
  for (const item of items) {
    const view = idx.viewsById.get(item.viewId);
    if (!view) continue;
    const library = idx.librariesById.get(view.libraryId);
    if (!library) continue;
    const node = view.viewType === 'mindmap' && item.parentItemId ? idx.nodesById.get(item.parentItemId) : undefined;
    const section =
      view.viewType === 'board' && item.parentItemId ? idx.sectionsById.get(item.parentItemId) : undefined;
    const boardSection = section && section.viewId === view.id ? section : undefined;
    candidates.push({
      location: {
        itemId: item.id,
        libraryId: library.id,
        libraryTitle: library.title,
        libraryIcon: library.icon,
        viewId: view.id,
        viewTitle: view.title,
        viewType: view.viewType,
        nodeItemId: node?.id ?? null,
        nodeTitle: node?.title ?? null,
        sectionTitle: boardSection?.title ?? null,
        page: view.viewType === 'pdf' && typeof item.page === 'number' ? item.page : null,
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
  return getDbIndex(db).viewCardsByCardId.get(cardId)?.length ?? 0;
}

/** P1-4：从单份富文本文档中提取全部卡片引用（行内 `cardLink` 与全文内嵌 `cardEmbed`）。 */
export type { ExtractedCardRef };

export function extractDocCardRefs(doc: NoteCard['payload']['doc']): ExtractedCardRef[] {
  return [...extractDocCardRefsCached(doc)];
}

export interface CardBacklinkMention {
  sourceCard: Card;
  sourceLibraryTitle: string;
  kind: 'inline' | 'embed';
  context: string;
}

export interface UnlinkedMention {
  sourceCard: Card;
  sourceLibraryTitle: string;
  matchedTerm: string;
  context: string;
}

export interface CardBacklinksResult {
  mentions: CardBacklinkMention[];
  locations: CardViewLocation[];
  boundCards: Array<{ card: Card; role: 'interactive' | 'target'; permission: 'read' | 'read_write' }>;
  totalCount: number;
}

/**
 * P1-4：查询一张卡片的全部反向链接与出现位置（走 WeakMap 惰性反链索引，O(1) 命中）：
 * 1. 被哪些文档卡片通过 `[[` 行内胶囊或全文内嵌引用；
 * 2. 被挂载在哪些空间视图（白板 / 导图 / 看板 / PDF）；
 * 3. 与哪些交互卡存在 CardBinding 读写绑定。
 */
export function selectCardBacklinks(db: CrystalDb, cardId: string): CardBacklinksResult {
  const idx = getDbIndex(db);
  const mentions = [...(idx.getBacklinksMap().get(cardId) ?? [])];
  const locations = selectCardLocations(db, cardId);

  const boundCards: CardBacklinksResult['boundCards'] = [];
  for (const binding of idx.bindingsByCardId.get(cardId) ?? []) {
    if (binding.targetCardId === cardId) {
      const interactive = idx.cardsById.get(binding.interactiveCardId);
      if (interactive && interactive.triageStatus !== 'trashed') {
        boundCards.push({ card: interactive, role: 'interactive', permission: binding.permission });
      }
    } else if (binding.interactiveCardId === cardId) {
      const target = idx.cardsById.get(binding.targetCardId);
      if (target && target.triageStatus !== 'trashed') {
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

/**
 * 未链接提及（Unlinked Mentions）：找出正文提到当前卡片标题但尚未建立 `[[双链]]` 的其它卡片。
 * 忽略过短（< 2 字）或通用无标题词，最多返回 `limit` 条。
 */
export function selectUnlinkedMentions(
  db: CrystalDb,
  cardId: string,
  limit = 12,
): UnlinkedMention[] {
  const idx = getDbIndex(db);
  const target = idx.cardsById.get(cardId);
  if (!target || target.triageStatus === 'trashed') return [];
  const rawTitle = cardLabel(target).trim();
  const title = rawTitle.replace(/^#+\s*/, '').replace(/[。！？；：.,!?;:]+$/, '').trim();
  if (title.length < 2 || title.length > 48 || /^(无标题|新卡片|图片|富文本文档)$/.test(title)) {
    return [];
  }
  const needle = title.toLowerCase();
  const linkedSourceIds = new Set((idx.getBacklinksMap().get(cardId) ?? []).map((m) => m.sourceCard.id));
  linkedSourceIds.add(cardId);

  const results: UnlinkedMention[] = [];
  for (const card of idx.visibleCards) {
    if (linkedSourceIds.has(card.id) || !isNoteCard(card)) continue;
    const text = card.payload.text || '';
    const pos = text.toLowerCase().indexOf(needle);
    if (pos < 0) continue;
    const start = Math.max(0, pos - 36);
    const end = Math.min(text.length, pos + title.length + 64);
    const context = `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
    results.push({
      sourceCard: card,
      sourceLibraryTitle: idx.librariesById.get(card.libraryId)?.title ?? '未归类',
      matchedTerm: title,
      context,
    });
    if (results.length >= limit) break;
  }
  return results.sort((a, b) => b.sourceCard.updatedAt - a.sourceCard.updatedAt);
}

export function selectViewCardItem(
  db: CrystalDb,
  viewId: string,
  cardId: string,
): ViewCardItem | undefined {
  return getDbIndex(db).viewCardByViewAndCard.get(`${viewId}\0${cardId}`);
}

// ---------------------------------------------------------------------------
// 时间流 / 整理态 / 回收站
// ---------------------------------------------------------------------------

export function selectVisibleCards(db: CrystalDb): Card[] {
  return [...getDbIndex(db).visibleCards];
}

/** 回收站中的软删除卡片（按最近删除/更新时间倒序）。 */
export function selectTrashedCards(db: CrystalDb): Card[] {
  return [...getDbIndex(db).trashedCards].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function selectTrashedCount(db: CrystalDb): number {
  return getDbIndex(db).trashedCards.length;
}

/** 某个主库的卡片流（卡片唯一归属；不含 trashed）。 */
export function selectCardsByLibrary(db: CrystalDb, libraryId: string): Card[] {
  return [...(getDbIndex(db).cardsByLibrary.get(libraryId) ?? [])];
}

/** 「未归类」= 归属系统库的卡片（整理态是推导结果，以 libraryId 为准）。 */
export function selectInboxCards(db: CrystalDb): Card[] {
  return selectCardsByLibrary(db, UNCATEGORIZED_LIB_ID);
}

export function selectInboxCount(db: CrystalDb): number {
  return getDbIndex(db).cardsByLibrary.get(UNCATEGORIZED_LIB_ID)?.length ?? 0;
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

  const parsedToday = parseDateKey(today);
  const todayDate = Number.isNaN(parsedToday.getTime()) ? parseDateKey(todayKey()) : parsedToday;
  const effectiveToday = toDateKey(todayDate);

  // 连续记录：从今天（今天没记就从昨天）往前数（加迭代上限防止非法日期死循环）
  let streak = 0;
  let cursor = new Date(todayDate);
  if (!countByDay[toDateKey(cursor)]) cursor = addDays(cursor, -1);
  let guard = 0;
  while ((countByDay[toDateKey(cursor)] ?? 0) > 0 && guard < 36500) {
    streak += 1;
    cursor = addDays(cursor, -1);
    guard += 1;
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
      const isFuture = dateKey > effectiveToday;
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
      /** 命中的摘要片段（带上下文截取，供命令面板预览） */
      snippet?: string;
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

/**
 * 一个输入框搜五类：标签、卡片（走倒排 BM25 + 操作符引擎，万级卡片毫秒级命中）、主库标题、视图标题、导图分支标题。
 * 卡片结果的 `matchedView` 指向它被投影进的第一个视图（最近一条反链），
 * 搜索面板据此决定"打开视图并选中分支"还是"进卡片主库流"。
 */
export function selectSearchResults(db: CrystalDb, rawQuery: string, limit = 20): SearchResult[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const results: SearchResult[] = [];
  const idx = getDbIndex(db);

  // 标签：输入 `#词` 或命中已有标签名时置顶给出筛选入口（最多 5 个）
  const cleanTagQuery = query.replace(/^#+/, '').trim();
  if ((cleanTagQuery || query.startsWith('#')) && !/^(tag|lib|type|is|has):/i.test(query)) {
    const tagMatches = idx.getTagCountsAll(extractHashtags).filter((entry) =>
      cleanTagQuery ? includesQuery(entry.tag, cleanTagQuery) : true,
    );
    for (const entry of tagMatches.slice(0, 5)) {
      results.push({ kind: 'tag', tag: entry.tag, count: entry.count });
    }
  }

  // 卡片：倒排 BM25 + 操作符极速检索
  const hits = searchIndexedCards(db, query, { limit, allowSubstringFallback: true });
  for (const hit of hits) {
    const card = hit.record.card;
    const rawItems = idx.viewCardsByCardId.get(card.id);
    const items = rawItems ? sortByOrder(rawItems) : [];
    let matchedView:
      | { view: WorkspaceView; library: Library; nodeTitle?: string; nodeItemId?: string | null }
      | undefined;
    for (const item of items) {
      const view = idx.viewsById.get(item.viewId);
      if (!view) continue;
      const library = idx.librariesById.get(view.libraryId);
      if (!library) continue;
      const node = view.viewType === 'mindmap' && item.parentItemId ? idx.nodesById.get(item.parentItemId) : undefined;
      matchedView = {
        view,
        library,
        ...(node ? { nodeTitle: node.title, nodeItemId: node.id } : {}),
      };
      break;
    }
    results.push({
      kind: 'card',
      card,
      snippet: hit.snippet,
      ...(matchedView ? { matchedView } : {}),
    });
  }

  // 主库 / 视图 / 分支：各类最多 limit 条，避免一次输入把整个库刷进结果面板
  let libraryCount = 0;
  for (const library of idx.sortedLibraries) {
    if (libraryCount >= limit) break;
    if (!includesQuery(library.title, query)) continue;
    results.push({ kind: 'library', library });
    libraryCount += 1;
  }

  let viewCount = 0;
  for (const view of idx.sortedViews) {
    if (viewCount >= limit) break;
    const library = idx.librariesById.get(view.libraryId);
    if (!library || !includesQuery(view.title, query)) continue;
    results.push({ kind: 'view', view, library });
    viewCount += 1;
  }

  let nodeCount = 0;
  for (const node of idx.nodesById.values()) {
    if (nodeCount >= limit) break;
    if (!includesQuery(node.title, query)) continue;
    const view = idx.viewsById.get(node.viewId);
    if (!view) continue;
    const library = idx.librariesById.get(view.libraryId);
    if (!library) continue;
    results.push({ kind: 'node', node, view, library });
    nodeCount += 1;
  }

  return results;
}

// ---------------------------------------------------------------------------
// 知识图谱（全局图谱 & 单卡局部图谱）
// ---------------------------------------------------------------------------

export interface KnowledgeGraphNode {
  id: string;
  label: string;
  libraryId: string;
  libraryTitle: string;
  cardType: Card['cardType'];
  tags: string[];
  degree: number;
  isOrphan: boolean;
}

export interface KnowledgeGraphEdge {
  source: string;
  target: string;
  kind: 'link' | 'embed' | 'board' | 'tag' | 'binding';
  label?: string;
  weight: number;
}

export interface KnowledgeGraphData {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
}

export interface KnowledgeGraphOptions {
  libraryId?: string | null;
  includeTagEdges?: boolean;
  /** 指定中心卡片时，仅返回该卡的 1–2 跳局部图谱 */
  focusCardId?: string | null;
  maxHops?: 1 | 2;
  maxNodes?: number;
}

export function selectKnowledgeGraph(
  db: CrystalDb,
  options: KnowledgeGraphOptions = {},
): KnowledgeGraphData {
  const idx = getDbIndex(db);
  const {
    libraryId = null,
    includeTagEdges = false,
    focusCardId = null,
    maxHops = 2,
    maxNodes = 260,
  } = options;

  const visibleSet = new Set<string>();
  const sourceCards = libraryId
    ? (idx.cardsByLibrary.get(libraryId) ?? [])
    : idx.visibleCards;
  for (const c of sourceCards) visibleSet.add(c.id);

  const edgeMap = new Map<string, KnowledgeGraphEdge>();
  const addEdge = (
    a: string,
    b: string,
    kind: KnowledgeGraphEdge['kind'],
    weight: number,
    label?: string,
  ) => {
    if (a === b || !visibleSet.has(a) || !visibleSet.has(b)) return;
    const [u, v] = a < b ? [a, b] : [b, a];
    const key = `${u}\0${v}\0${kind}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.weight += weight;
      if (!existing.label && label) existing.label = label;
    } else {
      edgeMap.set(key, { source: u, target: v, kind, weight, ...(label ? { label } : {}) });
    }
  };

  // 1. 显式 [[双链]] 与全文内嵌
  for (const card of sourceCards) {
    if (!isNoteCard(card)) continue;
    for (const ref of extractDocCardRefsCached(card.payload.doc)) {
      addEdge(card.id, ref.cardId, ref.kind === 'embed' ? 'embed' : 'link', ref.kind === 'embed' ? 2.5 : 2);
    }
  }

  // 2. 白板关系连线（BoardEdge）
  for (const view of idx.sortedViews) {
    if (view.viewType !== 'board') continue;
    const edges = viewEdges(view);
    if (edges.length === 0) continue;
    for (const edge of edges) {
      const fromItem = idx.viewItemsById.get(edge.fromItemId);
      const toItem = idx.viewItemsById.get(edge.toItemId);
      if (fromItem && toItem && isViewCardItem(fromItem) && isViewCardItem(toItem)) {
        addEdge(fromItem.cardId, toItem.cardId, 'board', 2.2, edge.label);
      }
    }
  }

  // 3. 交互卡读写绑定
  for (const binding of db.bindings) {
    addEdge(binding.interactiveCardId, binding.targetCardId, 'binding', 2);
  }

  // 4. 可选：同 #标签 弱关联（仅连接频率适中的标签，避免超高频通用标签把全图连成毛线团）
  if (includeTagEdges) {
    const byTag = new Map<string, string[]>();
    for (const card of sourceCards) {
      for (const tag of selectCardTags(card)) {
        const list = byTag.get(tag);
        if (list) list.push(card.id);
        else byTag.set(tag, [card.id]);
      }
    }
    for (const [tag, ids] of byTag) {
      if (ids.length < 2 || ids.length > 12) continue;
      if (ids.length <= 6) {
        for (let i = 0; i < ids.length; i += 1) {
          for (let j = i + 1; j < ids.length; j += 1) {
            addEdge(ids[i], ids[j], 'tag', 0.6, `#${tag}`);
          }
        }
      } else {
        // 7–12 张同标签卡片改为轻量链式连接，保留聚类线索但杜绝 O(n²) 稠密毛线团
        for (let i = 0; i < ids.length - 1; i += 1) {
          addEdge(ids[i], ids[i + 1], 'tag', 0.45, `#${tag}`);
        }
      }
    }
  }

  let selectedIds: Set<string>;
  if (focusCardId && visibleSet.has(focusCardId)) {
    const adj = new Map<string, string[]>();
    for (const e of edgeMap.values()) {
      const a = adj.get(e.source);
      if (a) a.push(e.target);
      else adj.set(e.source, [e.target]);
      const b = adj.get(e.target);
      if (b) b.push(e.source);
      else adj.set(e.target, [e.source]);
    }
    selectedIds = new Set([focusCardId]);
    let frontier = [focusCardId];
    for (let hop = 0; hop < maxHops; hop += 1) {
      const nextFrontier: string[] = [];
      for (const id of frontier) {
        for (const nb of adj.get(id) ?? []) {
          if (!selectedIds.has(nb) && selectedIds.size < maxNodes) {
            selectedIds.add(nb);
            nextFrontier.push(nb);
          }
        }
      }
      frontier = nextFrontier;
      if (frontier.length === 0) break;
    }
  } else {
    // 超过节点上限时优先保留连接度高及最近更新的卡片
    if (sourceCards.length <= maxNodes) {
      selectedIds = visibleSet;
    } else {
      const deg = new Map<string, number>();
      for (const e of edgeMap.values()) {
        deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
        deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
      }
      const ranked = [...sourceCards].sort(
        (a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0) || b.updatedAt - a.updatedAt,
      );
      selectedIds = new Set(ranked.slice(0, maxNodes).map((c) => c.id));
    }
  }

  const finalEdges: KnowledgeGraphEdge[] = [];
  const degreeById = new Map<string, number>();
  for (const e of edgeMap.values()) {
    if (!selectedIds.has(e.source) || !selectedIds.has(e.target)) continue;
    finalEdges.push(e);
    degreeById.set(e.source, (degreeById.get(e.source) ?? 0) + 1);
    degreeById.set(e.target, (degreeById.get(e.target) ?? 0) + 1);
  }

  const nodes: KnowledgeGraphNode[] = [];
  for (const id of selectedIds) {
    const card = idx.cardsById.get(id);
    if (!card) continue;
    const degree = degreeById.get(id) ?? 0;
    nodes.push({
      id: card.id,
      label: cardLabel(card),
      libraryId: card.libraryId,
      libraryTitle: idx.librariesById.get(card.libraryId)?.title ?? '未归类',
      cardType: card.cardType,
      tags: selectCardTags(card),
      degree,
      isOrphan: degree === 0,
    });
  }

  return { nodes, edges: finalEdges };
}

// ---------------------------------------------------------------------------
// 其它
// ---------------------------------------------------------------------------

export function selectCard(db: CrystalDb, cardId: string | null | undefined): Card | undefined {
  if (!cardId) return undefined;
  return getDbIndex(db).cardsById.get(cardId);
}

/** 按 id 取卡（保持 db 数组顺序，方便 AI 上下文 / 批量操作稳定）。 */
export function selectCards(db: CrystalDb, cardIds: readonly string[]): Card[] {
  if (cardIds.length === 0) return [];
  const wanted = new Set(cardIds);
  return db.cards.filter((card) => wanted.has(card.id));
}

export interface BoundTableInfo {
  card: NoteCard;
  block: RichBlock;
}

/** 交互卡绑定的目标文档卡 + 表格块（显式绑定；目标没有表格时返回 undefined）。 */
export function selectBoundTable(db: CrystalDb, interactiveCardId: string): BoundTableInfo | undefined {
  const idx = getDbIndex(db);
  const source = idx.cardsById.get(interactiveCardId);
  if (!source || source.triageStatus === 'trashed') return undefined;
  const binding = idx.bindingsByInteractiveId.get(interactiveCardId);
  if (!binding) return undefined;
  const card = idx.cardsById.get(binding.targetCardId);
  if (!card || card.cardType !== 'note' || card.triageStatus === 'trashed') return undefined;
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