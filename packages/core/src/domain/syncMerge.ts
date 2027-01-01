/**
 * 实体级三方自动合并引擎（3-Way Merge）— 纯函数，无 IO / Tauri 依赖。
 *
 * 用于 WebDAV / S3 跨端同步（Desktop ↔ Mobile）与本地同步盘热重载：
 * - 按 `id`（绑定按 `interactiveCardId::targetCardId`）独立合并 libraries / folders / cards / views / viewItems / bindings / portable prefs；
 * - A 端改卡片 1 + B 端改卡片 2 → 自动无感合并，零冲突弹窗；
 * - 同一张卡片双端同时产生实质性修改 → 较新 `updatedAt` 保留原 ID，较旧版本无损另存为「同步冲突副本」卡片；
 * - 并发修改 vs 删除 → 修改胜出，未修改项尊重删除；
 * - 并发新增产生相同 `sortOrder` → 自动重排去重，确保 `checkInvariants` 零违规；
 * - 设备本地敏感/导航状态（`prefs.ai`、`activeTab`、`activeViewId`、`config.viewport` 等）始终保留本机。
 */

import { toTimestamp } from '../lib/date';
import { normalizeDb } from './migrate';
import { compareOrders, orderSequence, sortByOrder } from './order';
import { paragraphBlock, richTextFromBlocks } from './richdoc';
import {
  UNCATEGORIZED_LIB_ID,
  isInteractiveCard,
  isNoteCard,
  isViewCardItem,
  isViewNodeItem,
  type BoardEdge,
  type Card,
  type CardBinding,
  type CrystalDb,
  type CustomCardTemplate,
  type CustomThemeDefinition,
  type Library,
  type LibraryFolder,
  type Prefs,
  type TriageStatus,
  type ViewCardItem,
  type ViewConfig,
  type ViewItem,
  type ViewNodeItem,
  type WorkspaceView,
} from './types';

export interface SyncMergeStats {
  cardsFromLocal: number;
  cardsFromRemote: number;
  cardsAutoMerged: number;
  conflictCopiesCreated: number;
  viewsMerged: number;
  librariesMerged: number;
  viewItemsMerged: number;
}

export interface SyncMergeResult {
  merged: CrystalDb;
  changedLocal: boolean;
  changedRemote: boolean;
  hasConflictCopies: boolean;
  stats: SyncMergeStats;
}

const PORTABLE_PREF_KEYS: ReadonlyArray<keyof Prefs> = [
  'language',
  'themeMode',
  'fontMode',
  'editorFontSize',
  'headingAlign',
  'headingFontSize',
  'colorfulHeadings',
  'readingWidth',
  'uiMode',
  'enableTasksHub',
  'enableCalendarView',
  'enableFlashcardsReview',
  'showTagTreeInSidebar',
  'showNotesInSidebarTree',
  'showAiInSidebar',
  'enableDailyReview',
  'enableGraphView',
  'enableKnowledgeAtlas',
  'enableDatabaseViews',
  'captureTarget',
  'modules',
];

const LOCAL_ONLY_PREF_KEYS: ReadonlyArray<keyof Prefs> = [
  'ai',
  'activeTab',
  'activeLibraryId',
  'activeViewId',
  'activeFolderId',
  'selectedNodeId',
  'selectedDateFilter',
  'previewWidth',
  'tagFilter',
];

/** 确定性序列化：对象键字典序排列、忽略值为 `undefined` 的键。 */
export function stableSerialize(value: unknown): string {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (t === 'boolean' || t === 'string') return JSON.stringify(value);
  if (t === 'undefined') return 'undefined';
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableSerialize(item))).join(',')}]`;
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(obj[k])}`).join(',')}}`;
  }
  return 'null';
}

function shortHashHex(input: string): string {
  // FNV-1a 32-bit deterministic hash for conflict copy IDs
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function stripViewViewport(view: WorkspaceView): WorkspaceView {
  if (!view.config || view.config.viewport === undefined) return view;
  const { viewport: _viewport, ...restConfig } = view.config;
  const hasRest = Object.values(restConfig).some((v) => v !== undefined);
  if (!hasRest) {
    const { config: _config, ...restView } = view;
    return restView;
  }
  return { ...view, config: restConfig };
}

function stripViewForSyncCompare(view: WorkspaceView): Omit<WorkspaceView, 'updatedAt'> {
  const { updatedAt: _updatedAt, ...rest } = stripViewViewport(view);
  return rest;
}

function extractPortablePrefs(prefs: Prefs): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PORTABLE_PREF_KEYS) {
    const val = prefs[key];
    if (val !== undefined) out[key] = val;
  }
  if (prefs.customCardTemplates !== undefined) {
    out.customCardTemplates = [...prefs.customCardTemplates].sort((a, b) => a.id.localeCompare(b.id));
  }
  if (prefs.customThemes !== undefined) {
    out.customThemes = [...prefs.customThemes].sort((a, b) => a.id.localeCompare(b.id));
  }
  return out;
}

function syncFingerprint(db: CrystalDb): string {
  const libraries = [...db.libraries].sort((a, b) => a.id.localeCompare(b.id));
  const views = [...db.views].map(stripViewForSyncCompare).sort((a, b) => a.id.localeCompare(b.id));
  const viewItems = [...db.viewItems].sort((a, b) => a.id.localeCompare(b.id));
  const cards = [...db.cards].sort((a, b) => a.id.localeCompare(b.id));
  const bindings = [...db.bindings].sort((a, b) =>
    `${a.interactiveCardId}::${a.targetCardId}`.localeCompare(`${b.interactiveCardId}::${b.targetCardId}`),
  );
  const prefs = extractPortablePrefs(db.prefs);
  return stableSerialize({ libraries, views, viewItems, cards, bindings, prefs });
}

/**
 * 判断两个快照之间是否存在“需要跨端同步的实质性变化”。
 * 忽略画布视口平移缩放（`config.viewport`）及设备本地态（`prefs.ai`、`activeTab`、`activeViewId` 等）。
 */
export function hasSyncRelevantChanges(a: CrystalDb | null, b: CrystalDb | null): boolean {
  if (a === b) return false;
  if (!a || !b) return true;
  // 切换标签页等纯导航操作共享所有实体数组，避免在防抖前序列化两次整库。
  if (a.cards === b.cards && a.libraries === b.libraries && a.views === b.views &&
      a.viewItems === b.viewItems && a.bindings === b.bindings) {
    return a.prefs !== b.prefs && !sameValue(extractPortablePrefs(a.prefs), extractPortablePrefs(b.prefs));
  }
  return syncFingerprint(a) !== syncFingerprint(b);
}

/** 按 `sortOrder` 稳定去重：无重复时保持原样；存在重复时用 `orderSequence` 重新均匀分配。 */
function ensureUniqueSortOrders<T extends { id: string; sortOrder: string }>(items: readonly T[]): T[] {
  if (items.length <= 1) return [...items];
  const seen = new Set<string>();
  let hasDup = false;
  for (const item of items) {
    if (seen.has(item.sortOrder)) {
      hasDup = true;
      break;
    }
    seen.add(item.sortOrder);
  }
  if (!hasDup) return [...items];
  const sorted = [...items].sort((x, y) => {
    const cmp = compareOrders(x.sortOrder, y.sortOrder);
    return cmp !== 0 ? cmp : x.id.localeCompare(y.id);
  });
  const seq = orderSequence(sorted.length);
  return sorted.map((item, idx) => ({ ...item, sortOrder: seq[idx]! }));
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableSerialize(a) === stableSerialize(b);
}

function cardContentFingerprint(card: Card): string {
  const meta = {
    icon: card.icon ?? '',
    cover: card.cover ?? '',
    aliases: card.aliases ?? [],
    properties: card.properties ?? {},
  };
  if (isNoteCard(card)) {
    return stableSerialize({
      type: 'note',
      text: card.payload.text,
      md: card.payload.md ?? '',
      doc: card.payload.doc,
      ...meta,
    });
  }
  return stableSerialize({
    type: 'interactive',
    title: card.payload.title,
    widgetType: card.payload.widgetType,
    state: card.payload.state,
    customConfig: card.payload.customConfig,
    ...meta,
  });
}

/** 正文、主库归属和置顶可以独立修改。相互依赖的字段必须作为一组处理。 */
function mergeCardFields(base: Card, winner: Card, other: Card): Card {
  const result = { ...winner };
  const groups: (keyof Card)[][] = [
    ['libraryId', 'folderId', 'triageStatus'],
    ['pinnedAt'], ['titleAlign'], ['titleColor'], ['icon'], ['cover'], ['aliases'], ['properties'],
    ['cardType', 'payload', 'authorType', 'aiMeta'],
  ];
  for (const keys of groups) {
    if (!keys.every(key => sameValue(winner[key], base[key]))) continue;
    for (const key of keys) {
      if (other[key] === undefined) delete result[key];
      else Object.assign(result, { [key]: other[key] });
    }
  }
  return result;
}

function createUniqueConflictId(baseCardId: string, losing: Card, takenIds: Set<string>): string {
  const digest = shortHashHex(`${baseCardId}:${losing.updatedAt}:${cardContentFingerprint(losing)}`);
  let candidate = `crd_conflict_${digest}`;
  let suffix = 2;
  while (takenIds.has(candidate)) {
    candidate = `crd_conflict_${digest}_${suffix}`;
    suffix += 1;
  }
  takenIds.add(candidate);
  return candidate;
}

function buildConflictCopyCard(
  primaryId: string,
  losing: Card,
  takenIds: Set<string>,
  nowMs: number,
): Card {
  const conflictId = createUniqueConflictId(primaryId, losing, takenIds);
  const stamp = toTimestamp(new Date(losing.updatedAt > 0 ? losing.updatedAt : nowMs));
  const triageStatus: TriageStatus =
    losing.triageStatus === 'trashed'
      ? 'trashed'
      : losing.libraryId === UNCATEGORIZED_LIB_ID
        ? 'inbox'
        : 'curated';

  if (isNoteCard(losing)) {
    const bannerBlock = paragraphBlock(`[同步冲突副本 ${stamp}]`);
    const nextBlocks = [bannerBlock, ...losing.payload.doc.blocks];
    const proj = richTextFromBlocks(nextBlocks);
    return {
      ...losing,
      id: conflictId,
      triageStatus,
      capturedDate: stamp,
      createdAt: losing.createdAt || nowMs,
      updatedAt: losing.updatedAt || nowMs,
      payload: {
        doc: { version: 1, blocks: nextBlocks },
        text: proj.text,
        md: proj.md,
      },
    };
  }

  const baseTitle = (losing.payload.title || '交互卡').replace(/（同步冲突副本）$/u, '');
  return {
    ...losing,
    id: conflictId,
    triageStatus,
    capturedDate: stamp,
    createdAt: losing.createdAt || nowMs,
    updatedAt: losing.updatedAt || nowMs,
    payload: {
      ...losing.payload,
      title: `${baseTitle}（同步冲突副本）`,
    },
  };
}

function mergeFolders(
  baseFolders: readonly LibraryFolder[] | undefined,
  localFolders: readonly LibraryFolder[] | undefined,
  remoteFolders: readonly LibraryFolder[] | undefined,
): LibraryFolder[] {
  const bMap = new Map((baseFolders ?? []).map((f) => [f.id, f]));
  const lMap = new Map((localFolders ?? []).map((f) => [f.id, f]));
  const rMap = new Map((remoteFolders ?? []).map((f) => [f.id, f]));
  const allIds = new Set<string>([...lMap.keys(), ...rMap.keys()]);

  const merged: LibraryFolder[] = [];
  for (const id of allIds) {
    const b = bMap.get(id);
    const l = lMap.get(id);
    const r = rMap.get(id);

    let chosen: LibraryFolder | undefined;
    if (l && r) {
      if (sameValue(l, r)) chosen = l;
      else if (b && sameValue(l, b)) chosen = r;
      else if (b && sameValue(r, b)) chosen = l;
      else chosen = l.updatedAt >= r.updatedAt ? l : r;
    } else if (l && !r) {
      if (!b || !sameValue(l, b)) chosen = l;
    } else if (!l && r) {
      if (!b || !sameValue(r, b)) chosen = r;
    }
    if (chosen) merged.push(chosen);
  }

  // 修复悬空 parentId，防止环或指向已删除父文件夹
  const keptIds = new Set(merged.map((f) => f.id));
  const cleaned = merged.map((folder) => {
    if (!folder.parentId) return folder;
    if (folder.parentId === folder.id || !keptIds.has(folder.parentId)) {
      return { ...folder, parentId: null };
    }
    return folder;
  });

  // 破环保护
  const parentMap = new Map(cleaned.map((f) => [f.id, f.parentId ?? null]));
  const cycleSafe = cleaned.map((folder) => {
    let cur = folder.parentId ?? null;
    const seen = new Set<string>([folder.id]);
    while (cur) {
      if (seen.has(cur)) return { ...folder, parentId: null };
      seen.add(cur);
      cur = parentMap.get(cur) ?? null;
    }
    return folder;
  });

  return ensureUniqueSortOrders(sortByOrder(cycleSafe));
}

function mergeLibraries(
  base: CrystalDb | null,
  local: CrystalDb,
  remote: CrystalDb,
  referencedLibIds: Set<string>,
): { libraries: Library[]; mergedCount: number } {
  const bMap = new Map((base?.libraries ?? []).map((l) => [l.id, l]));
  const lMap = new Map(local.libraries.map((l) => [l.id, l]));
  const rMap = new Map(remote.libraries.map((l) => [l.id, l]));
  const allIds = new Set<string>([UNCATEGORIZED_LIB_ID, ...lMap.keys(), ...rMap.keys()]);

  const merged: Library[] = [];
  let mergedCount = 0;

  for (const id of allIds) {
    const b = bMap.get(id);
    const l = lMap.get(id);
    const r = rMap.get(id);

    const isSystem = id === UNCATEGORIZED_LIB_ID;
    let chosen: Library | undefined;

    if (isSystem) {
      const baseLib = l ?? r ?? b;
      const mergedFolders = mergeFolders(b?.folders, l?.folders, r?.folders);
      if (baseLib) {
        chosen = {
          ...baseLib,
          id: UNCATEGORIZED_LIB_ID,
          isSystem: true,
          folders: mergedFolders.length > 0 ? mergedFolders : undefined,
        };
      } else {
        chosen = {
          id: UNCATEGORIZED_LIB_ID,
          title: '未归类',
          icon: '🗂️',
          isSystem: true,
          sortOrder: '00000001',
          createdAt: Date.now(),
          ...(mergedFolders.length > 0 ? { folders: mergedFolders } : {}),
        };
      }
    } else if (l && r) {
      const { folders: bF, ...bMeta } = b ?? { folders: undefined };
      const { folders: lF, ...lMeta } = l;
      const { folders: rF, ...rMeta } = r;

      let metaWinner: Omit<Library, 'folders'>;
      if (sameValue(lMeta, rMeta)) {
        metaWinner = lMeta;
      } else if (b && sameValue(lMeta, bMeta)) {
        metaWinner = rMeta;
        mergedCount += 1;
      } else if (b && sameValue(rMeta, bMeta)) {
        metaWinner = lMeta;
      } else {
        // Library 没有 updatedAt，优先保留 local
        metaWinner = lMeta;
        mergedCount += 1;
      }
      const mergedFolders = mergeFolders(bF, lF, rF);
      chosen = {
        ...metaWinner,
        ...(mergedFolders.length > 0 ? { folders: mergedFolders } : {}),
      };
    } else if (l && !r) {
      // 被对方删除，但若存活端有修改或仍被卡片/视图引用则复活保留
      if (!b || !sameValue(l, b) || referencedLibIds.has(id)) {
        chosen = l;
      } else {
        mergedCount += 1;
      }
    } else if (!l && r) {
      if (!b || !sameValue(r, b) || referencedLibIds.has(id)) {
        chosen = r;
        mergedCount += 1;
      }
    }

    if (chosen) merged.push(chosen);
  }

  return {
    libraries: ensureUniqueSortOrders(sortByOrder(merged)),
    mergedCount,
  };
}

function mergeBoardEdges(
  baseEdges: readonly BoardEdge[] | undefined,
  localEdges: readonly BoardEdge[] | undefined,
  remoteEdges: readonly BoardEdge[] | undefined,
): BoardEdge[] {
  const pairKey = (e: BoardEdge) => [e.fromItemId, e.toItemId].sort().join('::');
  const bMap = new Map((baseEdges ?? []).map((e) => [pairKey(e), e]));
  const lMap = new Map((localEdges ?? []).map((e) => [pairKey(e), e]));
  const rMap = new Map((remoteEdges ?? []).map((e) => [pairKey(e), e]));
  const allPairs = new Set<string>([...lMap.keys(), ...rMap.keys()]);
  const out: BoardEdge[] = [];
  const usedIds = new Set<string>();

  for (const key of allPairs) {
    const b = bMap.get(key);
    const l = lMap.get(key);
    const r = rMap.get(key);
    let edge: BoardEdge | undefined;
    if (l && r) {
      if (sameValue(l, r)) edge = l;
      else if (b && sameValue(l, b)) edge = r;
      else edge = l;
    } else if (l && !r) {
      if (!b || !sameValue(l, b)) edge = l;
    } else if (!l && r) {
      if (!b || !sameValue(r, b)) edge = r;
    }
    if (edge && !usedIds.has(edge.id)) {
      usedIds.add(edge.id);
      out.push(edge);
    }
  }
  return out;
}

function mergeKanbanColumns(
  winnerCols: readonly string[] | undefined,
  otherCols: readonly string[] | undefined,
): string[] | undefined {
  if (!winnerCols && !otherCols) return undefined;
  const out = [...(winnerCols ?? [])];
  const seen = new Set(out);
  for (const col of otherCols ?? []) {
    if (col.trim() && !seen.has(col)) {
      seen.add(col);
      out.push(col);
    }
  }
  return out.length > 0 ? out : undefined;
}

function mergeViews(
  base: CrystalDb | null,
  local: CrystalDb,
  remote: CrystalDb,
): { views: WorkspaceView[]; mergedCount: number } {
  const bMap = new Map((base?.views ?? []).map((v) => [v.id, v]));
  const lMap = new Map(local.views.map((v) => [v.id, v]));
  const rMap = new Map(remote.views.map((v) => [v.id, v]));
  const allIds = new Set<string>([...lMap.keys(), ...rMap.keys()]);

  const merged: WorkspaceView[] = [];
  let mergedCount = 0;

  for (const id of allIds) {
    const b = bMap.get(id);
    const l = lMap.get(id);
    const r = rMap.get(id);
    let chosen: WorkspaceView | undefined;

    if (l && r) {
      const lClean = stripViewForSyncCompare(l);
      const rClean = stripViewForSyncCompare(r);
      const bClean = b ? stripViewForSyncCompare(b) : undefined;
      const localViewport = l.config?.viewport;

      if (sameValue(lClean, rClean)) {
        chosen = l;
      } else if (bClean && sameValue(lClean, bClean)) {
        chosen =
          localViewport !== undefined
            ? { ...r, config: { ...(r.config ?? {}), viewport: localViewport } }
            : r;
        mergedCount += 1;
      } else if (bClean && sameValue(rClean, bClean)) {
        chosen = l;
      } else {
        const localWins = l.updatedAt >= r.updatedAt;
        const winner = localWins ? l : r;
        const loser = localWins ? r : l;
        let nextConfig: ViewConfig | undefined = winner.config ? { ...winner.config } : undefined;
        if (winner.viewType === 'board' && loser.viewType === 'board') {
          const edges = mergeBoardEdges(b?.config?.edges, l.config?.edges, r.config?.edges);
          nextConfig = { ...(nextConfig ?? {}), edges };
        }
        if (winner.viewType === 'kanban' && loser.viewType === 'kanban') {
          const cols = mergeKanbanColumns(winner.config?.columns, loser.config?.columns);
          if (cols) nextConfig = { ...(nextConfig ?? {}), columns: cols };
        }
        if (localViewport !== undefined) {
          nextConfig = { ...(nextConfig ?? {}), viewport: localViewport };
        }
        chosen = nextConfig ? { ...winner, config: nextConfig } : winner;
        mergedCount += 1;
      }
    } else if (l && !r) {
      const lClean = stripViewForSyncCompare(l);
      const bClean = b ? stripViewForSyncCompare(b) : undefined;
      if (!bClean || !sameValue(lClean, bClean)) chosen = l;
      else mergedCount += 1;
    } else if (!l && r) {
      const rClean = stripViewForSyncCompare(r);
      const bClean = b ? stripViewForSyncCompare(b) : undefined;
      if (!bClean || !sameValue(rClean, bClean)) {
        chosen = r;
        mergedCount += 1;
      }
    }

    if (chosen) merged.push(chosen);
  }

  // 按 libraryId 分组去重 sortOrder
  const byLib = new Map<string, WorkspaceView[]>();
  for (const v of merged) {
    const bucket = byLib.get(v.libraryId);
    if (bucket) bucket.push(v);
    else byLib.set(v.libraryId, [v]);
  }
  const result: WorkspaceView[] = [];
  for (const group of byLib.values()) {
    result.push(...ensureUniqueSortOrders(sortByOrder(group)));
  }

  return { views: result, mergedCount };
}

function mergeViewItems(
  base: CrystalDb | null,
  local: CrystalDb,
  remote: CrystalDb,
  validViewIds: Set<string>,
  validCardIds: Set<string>,
): { viewItems: ViewItem[]; mergedCount: number } {
  const bMap = new Map((base?.viewItems ?? []).map((i) => [i.id, i]));
  const lMap = new Map(local.viewItems.map((i) => [i.id, i]));
  const rMap = new Map(remote.viewItems.map((i) => [i.id, i]));
  const allIds = new Set<string>([...lMap.keys(), ...rMap.keys()]);

  const candidates: ViewItem[] = [];
  let mergedCount = 0;

  for (const id of allIds) {
    const b = bMap.get(id);
    const l = lMap.get(id);
    const r = rMap.get(id);
    let chosen: ViewItem | undefined;

    if (l && r) {
      if (sameValue(l, r)) chosen = l;
      else if (b && sameValue(l, b)) {
        chosen = r;
        mergedCount += 1;
      } else if (b && sameValue(r, b)) {
        chosen = l;
      } else {
        chosen = l.updatedAt >= r.updatedAt ? l : r;
        mergedCount += 1;
      }
    } else if (l && !r) {
      if (!b || !sameValue(l, b)) chosen = l;
      else mergedCount += 1;
    } else if (!l && r) {
      if (!b || !sameValue(r, b)) {
        chosen = r;
        mergedCount += 1;
      }
    }

    if (!chosen) continue;
    if (!validViewIds.has(chosen.viewId)) continue;
    if (isViewCardItem(chosen) && !validCardIds.has(chosen.cardId)) continue;
    candidates.push(chosen);
  }

  // 保证 (viewId, cardId) 唯一：双端各自挂载了同一张卡到同一视图时保留 updatedAt 较新者
  const bestCardItemByPair = new Map<string, ViewCardItem>();
  const nonCardItems: ViewItem[] = [];
  for (const item of candidates) {
    if (isViewCardItem(item)) {
      const pair = `${item.viewId}::${item.cardId}`;
      const existing = bestCardItemByPair.get(pair);
      if (!existing || item.updatedAt > existing.updatedAt) {
        bestCardItemByPair.set(pair, item);
      }
    } else {
      nonCardItems.push(item);
    }
  }

  const deduped: ViewItem[] = [...nonCardItems, ...bestCardItemByPair.values()];

  // 对导图节点与导图卡片按 (viewId, parentItemId) 去重 sortOrder
  const nodeGroups = new Map<string, ViewNodeItem[]>();
  const cardGroups = new Map<string, ViewCardItem[]>();
  const otherItems: ViewItem[] = [];

  for (const item of deduped) {
    if (isViewNodeItem(item)) {
      const key = `${item.viewId}::${item.parentItemId ?? '__root__'}`;
      const bucket = nodeGroups.get(key);
      if (bucket) bucket.push(item);
      else nodeGroups.set(key, [item]);
    } else if (isViewCardItem(item) && item.parentItemId !== undefined) {
      const key = `${item.viewId}::${item.parentItemId ?? '__none__'}`;
      const bucket = cardGroups.get(key);
      if (bucket) bucket.push(item);
      else cardGroups.set(key, [item]);
    } else {
      otherItems.push(item);
    }
  }

  const finalItems: ViewItem[] = [...otherItems];
  for (const group of nodeGroups.values()) {
    finalItems.push(...ensureUniqueSortOrders(group));
  }
  for (const group of cardGroups.values()) {
    finalItems.push(...ensureUniqueSortOrders(group));
  }

  return { viewItems: finalItems, mergedCount };
}

function mergeBindings(
  base: CrystalDb | null,
  local: CrystalDb,
  remote: CrystalDb,
  validCardIds: Set<string>,
): CardBinding[] {
  const keyOf = (b: CardBinding) => `${b.interactiveCardId}::${b.targetCardId}`;
  const bMap = new Map((base?.bindings ?? []).map((x) => [keyOf(x), x]));
  const lMap = new Map(local.bindings.map((x) => [keyOf(x), x]));
  const rMap = new Map(remote.bindings.map((x) => [keyOf(x), x]));
  const allKeys = new Set<string>([...lMap.keys(), ...rMap.keys()]);

  const out: CardBinding[] = [];
  for (const key of allKeys) {
    const b = bMap.get(key);
    const l = lMap.get(key);
    const r = rMap.get(key);
    let chosen: CardBinding | undefined;
    if (l && r) {
      if (sameValue(l, r)) chosen = l;
      else if (b && sameValue(l, b)) chosen = r;
      else chosen = l;
    } else if (l && !r) {
      if (!b || !sameValue(l, b)) chosen = l;
    } else if (!l && r) {
      if (!b || !sameValue(r, b)) chosen = r;
    }
    if (!chosen) continue;
    if (!validCardIds.has(chosen.interactiveCardId) || !validCardIds.has(chosen.targetCardId)) continue;
    out.push(chosen);
  }
  return out;
}

function mergeCustomTemplates(
  baseTpls: readonly CustomCardTemplate[] | undefined,
  localTpls: readonly CustomCardTemplate[] | undefined,
  remoteTpls: readonly CustomCardTemplate[] | undefined,
): CustomCardTemplate[] | undefined {
  if (!baseTpls && !localTpls && !remoteTpls) return undefined;
  const bMap = new Map((baseTpls ?? []).map((t) => [t.id, t]));
  const lMap = new Map((localTpls ?? []).map((t) => [t.id, t]));
  const rMap = new Map((remoteTpls ?? []).map((t) => [t.id, t]));
  const allIds = new Set<string>([...lMap.keys(), ...rMap.keys()]);
  const out: CustomCardTemplate[] = [];
  for (const id of allIds) {
    const b = bMap.get(id);
    const l = lMap.get(id);
    const r = rMap.get(id);
    let chosen: CustomCardTemplate | undefined;
    if (l && r) {
      if (sameValue(l, r)) chosen = l;
      else if (b && sameValue(l, b)) chosen = r;
      else if (b && sameValue(r, b)) chosen = l;
      else chosen = l.updatedAt >= r.updatedAt ? l : r;
    } else if (l && !r) {
      if (!b || !sameValue(l, b)) chosen = l;
    } else if (!l && r) {
      if (!b || !sameValue(r, b)) chosen = r;
    }
    if (chosen) out.push(chosen);
  }
  return out.length > 0 ? out : undefined;
}

function mergeCustomThemes(
  baseThemes: readonly CustomThemeDefinition[] | undefined,
  localThemes: readonly CustomThemeDefinition[] | undefined,
  remoteThemes: readonly CustomThemeDefinition[] | undefined,
): CustomThemeDefinition[] | undefined {
  if (!baseThemes && !localThemes && !remoteThemes) return undefined;
  const bMap = new Map((baseThemes ?? []).map((t) => [t.id, t]));
  const lMap = new Map((localThemes ?? []).map((t) => [t.id, t]));
  const rMap = new Map((remoteThemes ?? []).map((t) => [t.id, t]));
  const allIds = new Set<string>([...lMap.keys(), ...rMap.keys()]);
  const out: CustomThemeDefinition[] = [];
  for (const id of allIds) {
    const b = bMap.get(id);
    const l = lMap.get(id);
    const r = rMap.get(id);
    let chosen: CustomThemeDefinition | undefined;
    if (l && r) {
      if (sameValue(l, r)) chosen = l;
      else if (b && sameValue(l, b)) chosen = r;
      else if (b && sameValue(r, b)) chosen = l;
      else chosen = l.updatedAt >= r.updatedAt ? l : r;
    } else if (l && !r) {
      if (!b || !sameValue(l, b)) chosen = l;
    } else if (!l && r) {
      if (!b || !sameValue(r, b)) chosen = r;
    }
    if (chosen) out.push(chosen);
  }
  return out.length > 0 ? out : undefined;
}

function mergePrefs(base: CrystalDb | null, local: CrystalDb, remote: CrystalDb): Prefs {
  const next: Record<string, unknown> = {};

  // 设备本地态永远保留 local（含敏感 prefs.ai 与导航位置，跨端桌面/移动端均独立保留）
  for (const key of LOCAL_ONLY_PREF_KEYS) {
    if (local.prefs[key] !== undefined) {
      next[key] = local.prefs[key];
    }
  }

  // 可同步标量偏好：仅远端改动时采纳远端，否则保留本地
  for (const key of PORTABLE_PREF_KEYS) {
    const bVal = base?.prefs[key];
    const lVal = local.prefs[key];
    const rVal = remote.prefs[key];
    if (base && sameValue(lVal, bVal) && !sameValue(rVal, bVal)) {
      if (rVal !== undefined) next[key] = rVal;
    } else if (lVal !== undefined) {
      next[key] = lVal;
    } else if (!base && rVal !== undefined) {
      next[key] = rVal;
    }
  }

  const mergedTemplates = mergeCustomTemplates(
    base?.prefs.customCardTemplates,
    local.prefs.customCardTemplates,
    remote.prefs.customCardTemplates,
  );
  if (mergedTemplates) {
    next.customCardTemplates = mergedTemplates;
  }

  const mergedThemes = mergeCustomThemes(
    base?.prefs.customThemes,
    local.prefs.customThemes,
    remote.prefs.customThemes,
  );
  if (mergedThemes) {
    next.customThemes = mergedThemes;
  }

  return next as Prefs;
}

/**
 * 执行实体级三方自动合并。
 * - `base === null`（首次跨端合并无共同基准）：无损取并集，双端均有且内容实质不同时保留冲突副本。
 */
export function mergeCrystalDb(
  base: CrystalDb | null,
  local: CrystalDb,
  remote: CrystalDb,
): SyncMergeResult {
  const nowMs = Date.now();
  const stats: SyncMergeStats = {
    cardsFromLocal: 0,
    cardsFromRemote: 0,
    cardsAutoMerged: 0,
    conflictCopiesCreated: 0,
    viewsMerged: 0,
    librariesMerged: 0,
    viewItemsMerged: 0,
  };

  // 1. 合并 Cards（优先计算以确定存活的 libraryId 引用集合）
  const bCardMap = new Map((base?.cards ?? []).map((c) => [c.id, c]));
  const lCardMap = new Map(local.cards.map((c) => [c.id, c]));
  const rCardMap = new Map(remote.cards.map((c) => [c.id, c]));
  const allCardIds = new Set<string>([...lCardMap.keys(), ...rCardMap.keys()]);
  const takenCardIds = new Set<string>([...allCardIds, ...bCardMap.keys()]);

  const mergedCards: Card[] = [];
  const conflictCopies: Card[] = [];

  for (const id of allCardIds) {
    const b = bCardMap.get(id);
    const l = lCardMap.get(id);
    const r = rCardMap.get(id);

    if (l && r) {
      if (sameValue(l, r)) {
        mergedCards.push(l);
      } else if (b && sameValue(l, b)) {
        mergedCards.push(r);
        stats.cardsFromRemote += 1;
      } else if (b && sameValue(r, b)) {
        mergedCards.push(l);
        stats.cardsFromLocal += 1;
      } else {
        // 双端同时修改（或无共同基准且内容不同）
        const localWins = l.updatedAt >= r.updatedAt;
        const winner = localWins ? l : r;
        const loser = localWins ? r : l;
        mergedCards.push(b ? mergeCardFields(b, winner, loser) : winner);
        stats.cardsAutoMerged += 1;
        const left = cardContentFingerprint(l);
        const right = cardContentFingerprint(r);
        const original = b && cardContentFingerprint(b);
        if (left !== right && left !== original && right !== original) {
          conflictCopies.push(buildConflictCopyCard(id, loser, takenCardIds, nowMs));
          stats.conflictCopiesCreated += 1;
        }
      }
    } else if (l && !r) {
      if (!b || !sameValue(l, b)) {
        mergedCards.push(l);
        stats.cardsFromLocal += 1;
      }
    } else if (!l && r) {
      if (!b || !sameValue(r, b)) {
        mergedCards.push(r);
        stats.cardsFromRemote += 1;
      }
    }
  }

  const allKeptCards = [...mergedCards, ...conflictCopies];

  // 2. 合并 Views（确定存活的 libraryId 引用集合）
  const { views: rawMergedViews, mergedCount: viewsMerged } = mergeViews(base, local, remote);
  stats.viewsMerged = viewsMerged;

  const referencedLibIds = new Set<string>([UNCATEGORIZED_LIB_ID]);
  for (const c of allKeptCards) referencedLibIds.add(c.libraryId);
  for (const v of rawMergedViews) referencedLibIds.add(v.libraryId);

  // 3. 合并 Libraries 与 Folders
  const { libraries, mergedCount: librariesMerged } = mergeLibraries(base, local, remote, referencedLibIds);
  stats.librariesMerged = librariesMerged;

  const validLibIds = new Set(libraries.map((l) => l.id));
  const folderIdsByLib = new Map<string, Set<string>>();
  for (const lib of libraries) {
    folderIdsByLib.set(lib.id, new Set((lib.folders ?? []).map((f) => f.id)));
  }

  // 修复卡片与视图的 libraryId / folderId / triageStatus
  const sanitizedCards: Card[] = allKeptCards.map((card) => {
    const libraryId = validLibIds.has(card.libraryId) ? card.libraryId : UNCATEGORIZED_LIB_ID;
    const validFolders = folderIdsByLib.get(libraryId);
    const folderId = card.folderId && validFolders?.has(card.folderId) ? card.folderId : null;
    const triageStatus: TriageStatus =
      card.triageStatus === 'trashed'
        ? 'trashed'
        : libraryId === UNCATEGORIZED_LIB_ID
          ? 'inbox'
          : 'curated';
    const baseFixed = {
      ...card,
      libraryId,
      folderId: card.folderId === undefined && folderId === null ? undefined : folderId,
      triageStatus,
    };
    if (isInteractiveCard(baseFixed)) {
      return {
        ...baseFixed,
        payload: { ...baseFixed.payload, title: baseFixed.payload.title || '交互卡' },
      };
    }
    return baseFixed;
  });

  const sanitizedViews: WorkspaceView[] = rawMergedViews.map((view) => {
    const libraryId = validLibIds.has(view.libraryId) ? view.libraryId : UNCATEGORIZED_LIB_ID;
    const validFolders = folderIdsByLib.get(libraryId);
    const folderId = view.folderId && validFolders?.has(view.folderId) ? view.folderId : null;
    return {
      ...view,
      libraryId,
      folderId: view.folderId === undefined && folderId === null ? undefined : folderId,
    };
  });

  const validCardIds = new Set(sanitizedCards.map((c) => c.id));
  const validViewIds = new Set(sanitizedViews.map((v) => v.id));

  // 4. 合并 ViewItems & Bindings & Prefs
  const { viewItems, mergedCount: viewItemsMerged } = mergeViewItems(
    base,
    local,
    remote,
    validViewIds,
    validCardIds,
  );
  stats.viewItemsMerged = viewItemsMerged;

  const bindings = mergeBindings(base, local, remote, validCardIds);
  const prefs = mergePrefs(base, local, remote);

  const rawMerged: CrystalDb = {
    schemaVersion: local.schemaVersion,
    libraries,
    views: sanitizedViews,
    viewItems,
    cards: sanitizedCards,
    bindings,
    prefs,
  };

  // 5. 通过 normalizeDb 兜底修复全部约束（如导图单根、看板列名、Section 嵌套深度等）
  const merged = normalizeDb(rawMerged);

  return {
    merged,
    changedLocal: hasSyncRelevantChanges(local, merged),
    changedRemote: hasSyncRelevantChanges(remote, merged),
    hasConflictCopies: stats.conflictCopiesCreated > 0,
    stats,
  };
}

/** 同步请求只确认发出时的快照。重放请求期间的本地编辑，不把它们算作已上传。 */
export function rebaseSyncResult(start: CrystalDb, current: CrystalDb, synced: CrystalDb): CrystalDb {
  return start === current ? synced : mergeCrystalDb(start, current, synced).merged;
}
