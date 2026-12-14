/**
 * 卡片内标题折叠状态记忆（浏览/写作视图状态，不污染文档数据、不触发脏状态与 Markdown 改写）。
 *
 * 与 scrollMemory.ts 相同的设计理念：
 * - 按 cardId 存储已折叠的标题 blockId 集合；
 * - 内存 Map + localStorage 持久化（LRU 上限 200 张卡），切卡、切全屏/侧栏或重启后仍保留折叠态；
 * - SSR / 隐私模式 / 单测环境下安全降级为纯内存，不抛错。
 */

const STORAGE_KEY = 'lumir.headingFolds.v1';
const MAX_STORED_CARDS = 200;

let loaded = false;
const cache = new Map<string, string[]>();

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    for (const [cardId, ids] of Object.entries(parsed as Record<string, unknown>)) {
      if (!cardId || !Array.isArray(ids)) continue;
      const clean = ids.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      if (clean.length > 0) cache.set(cardId, clean);
    }
  } catch {
    // 坏数据或存储受限时安静降级
  }
}

function persist(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    while (cache.size > MAX_STORED_CARDS) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
    const payload: Record<string, string[]> = {};
    for (const [cardId, ids] of cache) {
      if (ids.length > 0) payload[cardId] = ids;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 配额满或无权限时忽略
  }
}

export function getSavedCollapsedHeadings(cardId: string): ReadonlySet<string> {
  ensureLoaded();
  const ids = cache.get(cardId);
  if (!ids || ids.length === 0) return new Set();
  // LRU 触碰：移到末尾
  cache.delete(cardId);
  cache.set(cardId, ids);
  return new Set(ids);
}

export function saveCollapsedHeadings(cardId: string, ids: ReadonlySet<string>): void {
  ensureLoaded();
  const list = Array.from(ids).filter((id) => id.trim().length > 0);
  cache.delete(cardId);
  if (list.length > 0) {
    cache.set(cardId, list);
  }
  persist();
}

export function clearSavedCollapsedHeadings(cardId?: string): void {
  ensureLoaded();
  if (cardId) {
    cache.delete(cardId);
  } else {
    cache.clear();
  }
  persist();
}
