/**
 * 存储服务依赖注入容器（StorageServices）。
 *
 * 将原本分散的全局单例（`getAssetStore()`、`localStorage`、备份仓、HTTP 传输）
 * 收敛为一个可注入、可替换、可测试的统一服务容器。
 */

import { getAssetStore, setAssetStore } from '@lumir/core/data/assets';
import { CardHistoryService } from './cardHistory';
import { IndexedDbBackupStore } from './indexedDb';
import { getDefaultKeyValueStore, LocalStateStore, setDefaultKeyValueStore } from './kv';
import type {
  AssetStore,
  BackupStore,
  HttpTransport,
  KeyValueStore,
  WebFetchPort,
} from './ports';

export { getAssetStore, setAssetStore };

export interface StorageServices {
  assets: AssetStore;
  kv: KeyValueStore;
  localState: LocalStateStore;
  cardHistory: CardHistoryService;
  backups: BackupStore;
  http?: HttpTransport;
  webFetch?: WebFetchPort;
}

export function createStorageServices(overrides?: Partial<StorageServices>): StorageServices {
  const kv = overrides?.kv ?? getDefaultKeyValueStore();
  const assets = overrides?.assets ?? getAssetStore();
  return {
    assets,
    kv,
    localState: overrides?.localState ?? new LocalStateStore(kv),
    cardHistory: overrides?.cardHistory ?? new CardHistoryService(kv),
    backups: overrides?.backups ?? new IndexedDbBackupStore(),
    http: overrides?.http,
    webFetch: overrides?.webFetch,
  };
}

let activeServices: StorageServices | null = null;

export function getStorageServices(): StorageServices {
  if (!activeServices) {
    activeServices = createStorageServices();
  }
  return activeServices;
}

export function configureStorageServices(services: Partial<StorageServices>): StorageServices {
  if (services.kv) {
    setDefaultKeyValueStore(services.kv);
  }
  if (services.assets) {
    setAssetStore(services.assets);
  }
  activeServices = createStorageServices({
    ...(activeServices ?? {}),
    ...services,
  });
  return activeServices;
}
