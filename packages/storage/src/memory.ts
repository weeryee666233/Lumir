/**
 * 纯内存存储驱动集合（Desktop / Mobile / Vitest 单一真相源）。
 *
 * - `MemoryRepository`：用 `structuredClone` 隔离快照引用，保证测试互不污染，
 *   并在 IndexedDB / 文件系统不可用时作为安全降级实现；
 * - `MemoryAssetStore`：复导自 `@lumir/core/data/assets`；
 * - `MemoryBackupStore`：纯内存备份与三方合并基准仓。
 */

import type { CrystalDb } from '@lumir/core/domain/types';
import { MemoryAssetStore } from '@lumir/core/data/assets';
import type { BackupInfo, BackupKind, BackupRecord, BackupStore, DatabaseRepository } from './ports';

export { MemoryAssetStore };

function cloneSnapshot<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export class MemoryRepository implements DatabaseRepository {
  readonly kind = 'memory' as const;

  private snapshot: CrystalDb | null = null;

  constructor(initial: CrystalDb | null = null) {
    this.snapshot = initial ? cloneSnapshot(initial) : null;
  }

  async init(): Promise<void> {
    // 内存实现无需异步初始化
  }

  async loadAll(): Promise<CrystalDb | null> {
    return this.snapshot ? cloneSnapshot(this.snapshot) : null;
  }

  async replaceAll(db: CrystalDb): Promise<void> {
    this.snapshot = cloneSnapshot(db);
  }

  async clear(): Promise<void> {
    this.snapshot = null;
  }
}

export class MemoryBackupStore implements BackupStore {
  private readonly records = new Map<string, BackupRecord>();
  private syncBase: string | null = null;
  private readonly maxBackups: number;

  constructor(maxBackups = 12) {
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
    const sizeBytes = new TextEncoder().encode(content).byteLength;
    this.records.set(fileName, {
      fileName,
      kind,
      modifiedAt: timestampMs,
      sizeBytes,
      content,
    });
    if (this.records.size > this.maxBackups) {
      const sorted = Array.from(this.records.values()).sort((a, b) => a.modifiedAt - b.modifiedAt);
      for (const old of sorted.slice(0, sorted.length - this.maxBackups)) {
        this.records.delete(old.fileName);
      }
    }
    return fileName;
  }

  async listBackups(): Promise<BackupInfo[]> {
    return Array.from(this.records.values())
      .map(({ content: _c, ...meta }) => meta)
      .sort((a, b) => b.modifiedAt - a.modifiedAt || (a.fileName < b.fileName ? 1 : -1));
  }

  async readBackup(fileName: string): Promise<string> {
    const rec = this.records.get(fileName);
    if (!rec) throw new Error(`未找到备份文件：${fileName}`);
    return rec.content;
  }

  async readSyncBase(): Promise<string | null> {
    return this.syncBase;
  }

  async writeSyncBase(dbJson: string): Promise<void> {
    this.syncBase = dbJson;
  }

  async clearSyncBase(): Promise<void> {
    this.syncBase = null;
  }
}
