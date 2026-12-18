/**
 * 内存仓储：单元测试、以及 IndexedDB 不可用时的降级实现。
 * 用 structuredClone 隔离，避免测试之间互相污染（也模拟真实存储的序列化语义）。
 */

import type { CrystalDb } from '@/domain/types';
import { isTauriRuntime } from '@/lib/platform';
import { IndexedDbAssetStore, MemoryAssetStore, setAssetStore } from './assets';
import type { CrystalRepository } from './repository';

function clone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export class MemoryRepository implements CrystalRepository {
  readonly kind = 'memory' as const;

  private snapshot: CrystalDb | null = null;

  constructor(initial: CrystalDb | null = null) {
    this.snapshot = initial ? clone(initial) : null;
  }

  async init(): Promise<void> {
    // 内存实现无需初始化
  }

  async loadAll(): Promise<CrystalDb | null> {
    return this.snapshot ? clone(this.snapshot) : null;
  }

  async replaceAll(db: CrystalDb): Promise<void> {
    this.snapshot = clone(db);
  }

  async clear(): Promise<void> {
    this.snapshot = null;
  }
}

/** 统一入口：Tauri 桌面端且已配置 Vault 时优先本地透明文件夹；否则回落 IndexedDB，再失败回退内存。 */
export async function createRepository(): Promise<{
  repository: CrystalRepository;
  fallbackReason: string | null;
  vaultPath: string | null;
}> {
  if (isTauriRuntime()) {
    try {
      const { getVaultStatus, TauriFsAssetStore, TauriFsRepository } = await import('./tauriFs');
      const status = await getVaultStatus();
      if (status?.vaultPath) {
        const repository = new TauriFsRepository();
        await repository.init();
        setAssetStore(new TauriFsAssetStore());
        return { repository, fallbackReason: null, vaultPath: status.vaultPath };
      }
    } catch (error) {
      console.warn('[lumir] Tauri Vault 初始化失败，回落 IndexedDB：', error);
    }
  }

  try {
    const { IndexedDbRepository } = await import('./idb');
    const repository = new IndexedDbRepository();
    await repository.init();
    setAssetStore(new IndexedDbAssetStore());
    return { repository, fallbackReason: null, vaultPath: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    setAssetStore(new MemoryAssetStore());
    return { repository: new MemoryRepository(), fallbackReason: reason, vaultPath: null };
  }
}