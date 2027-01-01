/**
 * 移动端 / 浏览器仓储工厂：优先 IndexedDB，失败回退内存并给出原因。
 * `MemoryRepository` 实现已统一收归 `@lumir/storage`。
 */

import {
  IndexedDbAssetStore,
  IndexedDbRepository,
  MemoryAssetStore,
  MemoryRepository,
  configureStorageServices,
  setAssetStore,
  type CrystalRepository,
} from '@lumir/storage';

export { MemoryRepository };

export async function createRepository(): Promise<{
  repository: CrystalRepository;
  fallbackReason: string | null;
  vaultPath: string | null;
}> {
  try {
    const repository = new IndexedDbRepository();
    await repository.init();
    const assets = new IndexedDbAssetStore();
    setAssetStore(assets);
    configureStorageServices({ assets });
    return { repository, fallbackReason: null, vaultPath: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const assets = new MemoryAssetStore();
    setAssetStore(assets);
    configureStorageServices({ assets });
    return { repository: new MemoryRepository(), fallbackReason: reason, vaultPath: null };
  }
}
