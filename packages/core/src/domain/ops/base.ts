import {
  SCHEMA_VERSION,
  UNCATEGORIZED_LIB_ID,
  type Card,
  type CrystalDb,
  type Library,
  type Prefs,
} from '../types';
import {
  orderBetween,
} from '../order';
import { now, withCards } from './helpers';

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
