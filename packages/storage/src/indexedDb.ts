/**
 * 浏览器 / 移动端 IndexedDB 存储驱动集合。
 *
 * 复导并统一封装：
 * - `IndexedDbRepository`（核心 6 仓库增量引用差量事务写）
 * - `IndexedDbAssetStore`（PDF / 图片 / 逐页墨迹 / PDF 文本索引）
 * - `IndexedDbBackupStore`（`syncBackups` 仓库：备份轮转 + 三方合并基准快照）
 */

import {
  IndexedDbRepository,
  SYNC_BASE_FILE_NAME,
  clearSyncBaseSnapshot,
  openCrystalDatabase,
  readSyncBaseSnapshot,
  writeSyncBaseSnapshot,
} from '@lumir/core/data/idb';
import { IndexedDbAssetStore } from '@lumir/core/data/assets';
import type { BackupInfo, BackupKind, BackupRecord, BackupStore } from './ports';

export {
  IndexedDbAssetStore,
  IndexedDbRepository,
  SYNC_BASE_FILE_NAME,
  clearSyncBaseSnapshot,
  openCrystalDatabase,
  readSyncBaseSnapshot,
  writeSyncBaseSnapshot,
};

const DEFAULT_MAX_LOCAL_BACKUPS = 12;

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 快照请求失败'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 快照事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 快照事务中止'));
  });
}

/**
 * 基于 IndexedDB `syncBackups` 仓库的备份存储实现（Node / 隐私模式自动回落内存）。
 */
export class IndexedDbBackupStore implements BackupStore {
  private readonly memoryFallback = new Map<string, BackupRecord>();
  private readonly maxBackups: number;

  constructor(maxBackups = DEFAULT_MAX_LOCAL_BACKUPS) {
    this.maxBackups = Math.max(1, maxBackups);
  }

  async saveBackup(kind: BackupKind, content: string, timestampMs = Date.now()): Promise<string> {
    const prefix =
      kind === 'conflict'
        ? 'db.conflict'
        : kind === 'pre-pull'
          ? 'db.pre-pull'
          : kind === 'external'
            ? 'db.external'
            : kind === 'hourly'
              ? 'db.hourly'
              : 'db.backup';
    const fileName = `${prefix}.${timestampMs}.json`;
    const record: BackupRecord = {
      fileName,
      kind,
      modifiedAt: timestampMs,
      sizeBytes: new TextEncoder().encode(content).byteLength,
      content,
    };

    if (typeof globalThis.indexedDB === 'undefined') {
      this.memoryFallback.set(fileName, record);
      return fileName;
    }

    try {
      const db = await openCrystalDatabase();
      if (!db.objectStoreNames.contains('syncBackups')) {
        this.memoryFallback.set(fileName, record);
        return fileName;
      }
      const tx = db.transaction('syncBackups', 'readwrite');
      const store = tx.objectStore('syncBackups');
      store.put(record);
      const all = ((await idbReq(store.getAll())) as BackupRecord[]).filter(
        (item) => item.fileName !== SYNC_BASE_FILE_NAME,
      );
      if (all.length > this.maxBackups) {
        all.sort((a, b) => a.modifiedAt - b.modifiedAt);
        for (const old of all.slice(0, all.length - this.maxBackups)) {
          store.delete(old.fileName);
        }
      }
      await idbTxDone(tx);
    } catch {
      this.memoryFallback.set(fileName, record);
    }
    return fileName;
  }

  async listBackups(): Promise<BackupInfo[]> {
    if (typeof globalThis.indexedDB === 'undefined') {
      return Array.from(this.memoryFallback.values())
        .filter((item) => item.fileName !== SYNC_BASE_FILE_NAME)
        .map(({ content: _c, ...meta }) => meta)
        .sort((a, b) => b.modifiedAt - a.modifiedAt || (a.fileName < b.fileName ? 1 : -1));
    }
    try {
      const db = await openCrystalDatabase();
      if (!db.objectStoreNames.contains('syncBackups')) return [];
      const tx = db.transaction('syncBackups', 'readonly');
      const all = (await idbReq(tx.objectStore('syncBackups').getAll())) as BackupRecord[];
      await idbTxDone(tx);
      return all
        .filter((item) => item.fileName !== SYNC_BASE_FILE_NAME)
        .map(({ content: _c, ...meta }) => meta)
        .sort((a, b) => b.modifiedAt - a.modifiedAt || (a.fileName < b.fileName ? 1 : -1));
    } catch {
      return Array.from(this.memoryFallback.values())
        .filter((item) => item.fileName !== SYNC_BASE_FILE_NAME)
        .map(({ content: _c, ...meta }) => meta)
        .sort((a, b) => b.modifiedAt - a.modifiedAt);
    }
  }

  async readBackup(fileName: string): Promise<string> {
    if (typeof globalThis.indexedDB !== 'undefined') {
      try {
        const db = await openCrystalDatabase();
        if (db.objectStoreNames.contains('syncBackups')) {
          const tx = db.transaction('syncBackups', 'readonly');
          const rec = (await idbReq(tx.objectStore('syncBackups').get(fileName))) as
            | BackupRecord
            | undefined;
          await idbTxDone(tx);
          if (rec) return rec.content;
        }
      } catch {
        // 回落内存快照
      }
    }
    const fallback = this.memoryFallback.get(fileName);
    if (!fallback) {
      throw new Error(`未找到同步备份：${fileName}`);
    }
    return fallback.content;
  }

  async readSyncBase(): Promise<string | null> {
    return readSyncBaseSnapshot();
  }

  async writeSyncBase(dbJson: string, timestampMs = Date.now()): Promise<void> {
    await writeSyncBaseSnapshot(dbJson, timestampMs);
  }

  async clearSyncBase(): Promise<void> {
    await clearSyncBaseSnapshot();
  }
}
