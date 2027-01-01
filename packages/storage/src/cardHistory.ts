/**
 * 单卡历史快照服务门面（支持注入 `KeyValueStore`，不再硬编码 `window.localStorage`）。
 */

export {
  CARD_HISTORY_STORAGE_KEY,
  clearCardSnapshots,
  computeLineDiff,
  deleteCardSnapshot,
  listCardSnapshots,
  recordCardSnapshot,
  type CardSnapshot,
  type CardSnapshotReason,
  type DiffLine,
  type RecordSnapshotOptions,
} from '@lumir/core/data/cardHistory';

import {
  clearCardSnapshots,
  deleteCardSnapshot,
  listCardSnapshots,
  recordCardSnapshot,
  type CardSnapshot,
  type CardSnapshotReason,
} from '@lumir/core/data/cardHistory';
import { getDefaultKeyValueStore } from './kv';
import type { KeyValueStore } from './ports';

function asStorageAdapter(kv: KeyValueStore): Storage {
  return {
    get length() {
      return kv.keys ? kv.keys().length : 0;
    },
    clear() {
      if (kv.keys) {
        for (const k of kv.keys()) kv.removeItem(k);
      }
    },
    getItem(key: string) {
      return kv.getItem(key);
    },
    key(index: number) {
      return kv.keys ? (kv.keys()[index] ?? null) : null;
    },
    removeItem(key: string) {
      kv.removeItem(key);
    },
    setItem(key: string, value: string) {
      kv.setItem(key, value);
    },
  };
}

export class CardHistoryService {
  private readonly storageAdapter: Storage;

  constructor(kv: KeyValueStore = getDefaultKeyValueStore()) {
    this.storageAdapter = asStorageAdapter(kv);
  }

  list(cardId: string): CardSnapshot[] {
    return listCardSnapshots(cardId, this.storageAdapter);
  }

  record(
    cardId: string,
    title: string,
    markdown: string,
    reason: CardSnapshotReason = 'auto',
    now = Date.now(),
  ): CardSnapshot | null {
    return recordCardSnapshot(cardId, title, markdown, reason, {
      now,
      storage: this.storageAdapter,
    });
  }

  delete(cardId: string, snapshotId: string): CardSnapshot[] {
    return deleteCardSnapshot(cardId, snapshotId, this.storageAdapter);
  }

  clear(cardId: string): void {
    clearCardSnapshots(cardId, this.storageAdapter);
  }
}
