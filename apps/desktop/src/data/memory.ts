/**
 * 桌面端仓储工厂：Tauri 本地透明 Vault 优先，回落 IndexedDB，再失败回退内存仓储。
 * `MemoryRepository` 实现已统一收归 `@lumir/storage`。
 */

import { isTauriRuntime } from '@lumir/core/lib/platform';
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
  if (isTauriRuntime()) {
    try {
      const { getVaultStatus, TauriFsAssetStore, TauriFsRepository, TauriVaultBackupStore } =
        await import('./tauriVault');
      const { tauriWebFetchPort } = await import('./tauriHttp');
      const status = await getVaultStatus();
      if (status?.vaultPath) {
        const repository = new TauriFsRepository();
        await repository.init();
        const assets = new TauriFsAssetStore();
        setAssetStore(assets);
        configureStorageServices({
          assets,
          backups: new TauriVaultBackupStore(),
          webFetch: tauriWebFetchPort,
        });
        return { repository, fallbackReason: null, vaultPath: status.vaultPath };
      }
    } catch (error) {
      console.warn('[lumir] Tauri Vault 初始化失败，回落 IndexedDB：', error);
    }
  }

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
