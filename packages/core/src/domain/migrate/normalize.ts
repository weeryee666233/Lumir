import {
  SCHEMA_VERSION,
  type CrystalDb,
  type ViewItem,
  type WorkspaceView,
} from '../types';
import {
  recomputeTriage,
} from '../ops';
import {
  parseTimestamp,
  toTimestamp,
} from '../../lib/date';
import { asRecord, rawShape } from './legacy';
import { migrateClusterTagsToSections, migrateLegacyV3, normalizeV4, repairEdges } from './entities';

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/** 在容错迁移之前校验外部快照，避免把损坏的备份修复成空库并覆盖本机。 */
export function validateSnapshot(input: unknown): void {
  const raw = asRecord(input);
  const version = raw.schemaVersion;
  if (version !== undefined &&
      (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION)) {
    throw new Error('不支持此知识库版本，请检查备份或升级 Lumir');
  }
  const modern = (typeof version === 'number' && version >= 4) ||
    'libraries' in raw || 'views' in raw || 'viewItems' in raw;
  const required = modern ? ['cards', 'libraries', 'views', 'viewItems'] : ['cards', 'maps'];
  for (const key of [...required, 'bindings', 'hubs', 'refs']) {
    if (!(key in raw) && !required.includes(key)) continue;
    const rows = raw[key];
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error(`不是有效的 Lumir 知识库备份（${key} 缺失或格式错误）`);
    }
  }
}

/**
 * v5 出口收口：不管数据从哪条链路来（v1–v3 旧导图 / v4 快照 / v5 快照），
 * 出 normalizeDb 之前都统一再做一次：
 * 1. 白板 clusterTag 聚成 Section（旧链路没有该字段则 no-op）；
 * 2. 逐视图修复 config（edges 端点 / columns / viewport），摘掉不属于该形态的字段。
 *
 * 纯函数、幂等：normalizeV4 已经做过的步骤再跑一遍不会改变结果。
 */
function finalizeV5(
  views: WorkspaceView[],
  viewItems: ViewItem[],
): { views: WorkspaceView[]; viewItems: ViewItem[] } {
  const usedIds = new Set(viewItems.map((item) => item.id));
  const itemsByView = new Map<string, ViewItem[]>();
  for (const item of viewItems) {
    const bucket = itemsByView.get(item.viewId);
    if (bucket) bucket.push(item);
    else itemsByView.set(item.viewId, [item]);
  }

  const nextItems: ViewItem[] = [];
  for (const view of views) {
    const items = itemsByView.get(view.id) ?? [];
    nextItems.push(
      ...(view.viewType === 'board' ? migrateClusterTagsToSections(view, items, usedIds) : items),
    );
  }
  const nextViews = views.map((view) => repairEdges(view, nextItems));
  return { views: nextViews, viewItems: nextItems };
}

/** 把任意版本（v1 / v2 / v3 / v4）的库收敛成 schema v5；不修改入参。 */
export function normalizeDb(input: unknown): CrystalDb {
  const raw = rawShape(input);
  const usedCardIds = new Set<string>();

  const hasV4Shape =
    Array.isArray(raw.libraries) || Array.isArray(raw.views) || Array.isArray(raw.viewItems);
  const migrated = hasV4Shape ? normalizeV4(raw, usedCardIds) : migrateLegacyV3(raw, usedCardIds);

  // v5 收口：view.config（连线 / 列 / 视口）与白板 Section 都在这里最终定型
  const finalized = finalizeV5(migrated.views, migrated.viewItems);

  return recomputeTriage({
    schemaVersion: SCHEMA_VERSION,
    libraries: migrated.libraries,
    views: finalized.views,
    viewItems: finalized.viewItems,
    cards: migrated.cards,
    bindings: migrated.bindings,
    prefs: migrated.prefs,
  });
}

// ---------------------------------------------------------------------------
// 未来时间修复
// ---------------------------------------------------------------------------

/**
 * 把"记录时间晚于现在"的卡片压回过去。
 *
 * 什么时候会有未来时间：
 * - 演示种子用的是固定钟点（例如今天 21:14），在上午打开就会出现未来卡片；
 * - 设备时钟被往前调过、或从别处导入过时钟不对的备份。
 *
 * 为什么必须修：时间流按记录时间倒序，未来时间的卡片会永远压在顶部，
 * 用户刚记的那条反而沉到下面 —— "写完就找不到"比"时间严格有序"更糟。
 *
 * 修法：按原时间倒序，把它们依次压到 now-1min、now-2min…，先后关系不变；
 * 已经正常的卡片一个都不动。返回新对象（没得修时原样返回，方便调用方判断）。
 */
export function repairFutureCaptures(db: CrystalDb, now: Date = new Date()): CrystalDb {
  const nowMs = now.getTime();
  const future = db.cards.filter((card) => parseTimestamp(card.capturedDate).getTime() > nowMs);
  if (future.length === 0) return db;

  const ordered = [...future].sort((a, b) => (a.capturedDate < b.capturedDate ? 1 : -1));
  const repairedTimes = new Map<string, number>();
  ordered.forEach((card, index) => {
    repairedTimes.set(card.id, nowMs - (index + 1) * 60_000);
  });

  return {
    ...db,
    cards: db.cards.map((card) => {
      const stamp = repairedTimes.get(card.id);
      if (stamp === undefined) return card;
      return {
        ...card,
        capturedDate: toTimestamp(new Date(stamp)),
        // 创建 / 更新时间也不能在未来，否则"同分钟按写入先后"的排序依旧会颠倒
        createdAt: Math.min(card.createdAt, stamp),
        updatedAt: Math.min(card.updatedAt, stamp),
      };
    }),
  };
}
