/**
 * 卡片内标题折叠状态记忆（Desktop & Mobile 共享，经由 `@lumir/storage` LocalStateStore 持久化）。
 */

import { getStorageServices, type KeyValueStore } from '@lumir/storage';

const STORAGE_KEY = 'lumir.headingFolds.v1';
const MAX_STORED_CARDS = 200;

let loadedForKv: KeyValueStore | null = null;
const cache = new Map<string, string[]>();

function ensureLoaded(): void {
  const { kv, localState } = getStorageServices();
  if (loadedForKv === kv) return;
  loadedForKv = kv;
  cache.clear();
  const parsed = localState.getJson<Record<string, unknown> | null>(STORAGE_KEY, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  for (const [cardId, ids] of Object.entries(parsed)) {
    if (!cardId || !Array.isArray(ids)) continue;
    const clean = ids.filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    );
    if (clean.length > 0) cache.set(cardId, clean);
  }
}

function persist(): void {
  while (cache.size > MAX_STORED_CARDS) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  const payload: Record<string, string[]> = {};
  for (const [cardId, ids] of cache) {
    if (ids.length > 0) payload[cardId] = ids;
  }
  getStorageServices().localState.setJson(STORAGE_KEY, payload);
}

export function getSavedCollapsedHeadings(cardId: string): ReadonlySet<string> {
  ensureLoaded();
  const ids = cache.get(cardId);
  if (!ids || ids.length === 0) return new Set();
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
