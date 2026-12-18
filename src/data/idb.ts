/**
 * IndexedDB 仓储实现。
 *
 * v4 的仓库：meta / libraries / views / viewItems / cards / bindings，一起放在**一个事务**里读写，
 * 保证"主库归属 + 视图挂载 + 整理态 + 绑定"永远同时生效。
 *
 * 物理库升级（v1 → v2）时：
 * - 新仓库在 `onupgradeneeded` 里创建；
 * - 旧的 maps / hubs / refs **不删**——装载层要靠它们做 v3 → v4 迁移；
 * - 「新仓库有没有数据」决定返回 v4 快照还是旧快照；写回 v4 快照时在同一个事务里把旧仓库清空。
 *
 * 浏览器不支持 IndexedDB（或隐私模式拦了）时抛错，由 `createRepository` 回退到内存实现——
 * 内存实现只在本次会话有效，设置面板会明确提示"未持久化"。
 */

import type { Card, CardBinding, Library, Prefs, ViewItem, WorkspaceView } from '@/domain/types';
import { SCHEMA_VERSION } from '@/domain/types';
import {
  DB_NAME,
  DB_VERSION,
  LEGACY_STORE_NAMES,
  SIDECAR_STORE_NAMES,
  STORE_NAMES,
  type CrystalRepository,
  type LegacySnapshot,
  type SidecarStoreName,
  type StoreName,
} from './repository';

interface MetaRecord {
  key: string;
  value: unknown;
}

interface V4Snapshot {
  schemaVersion: number;
  libraries: Library[];
  views: WorkspaceView[];
  viewItems: ViewItem[];
  cards: Card[];
  bindings: CardBinding[];
  prefs: Prefs;
}

const META_SCHEMA = 'schemaVersion';
const META_PREFS = 'prefs';
const META_SAVED_AT = 'savedAt';
/**
 * 显式"已初始化"标记：
 * 用户清空全部数据后，磁盘上就是一份空库。如果只按"有没有卡片"判断首启，
 * 刷新后会把演示数据又装回来——用户的"清空"在跨会话上失效。有这个标记就永远不会。
 */
const META_INITIALIZED = 'initialized';

const STORE_CONFIG: Record<StoreName, { keyPath: string | string[] }> = {
  meta: { keyPath: 'key' },
  libraries: { keyPath: 'id' },
  views: { keyPath: 'id' },
  viewItems: { keyPath: 'id' },
  cards: { keyPath: 'id' },
  bindings: { keyPath: ['interactiveCardId', 'targetCardId'] },
};

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'));
  });
}

const SIDECAR_STORE_CONFIG: Record<SidecarStoreName, { keyPath: string }> = {
  assets: { keyPath: 'id' },
  annotations: { keyPath: 'key' },
  pdfTexts: { keyPath: 'assetId' },
};

export function openCrystalDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // 核心快照仓库；旧仓库（maps / hubs / refs）保留给装载迁移读取
      for (const name of STORE_NAMES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: STORE_CONFIG[name].keyPath });
        }
      }
      // v3.3 旁路仓库：PDF 二进制原件与按页存储的墨迹图层（独立于 replaceAll）
      for (const name of SIDECAR_STORE_NAMES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: SIDECAR_STORE_CONFIG[name].keyPath });
        }
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('无法打开 IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB 升级被其它标签页阻塞，请关闭其它标签页后重试'));
  });
}

export class IndexedDbRepository implements CrystalRepository {
  readonly kind = 'indexeddb' as const;

  private db: IDBDatabase | null = null;
  private lastSaved: V4Snapshot | null = null;
  private hasCleanedLegacy = false;
  private writeQueue: Promise<void> = Promise.resolve();

  async init(): Promise<void> {
    if (!globalThis.indexedDB) throw new Error('当前浏览器不支持 IndexedDB');
    const db = await openCrystalDatabase();
    db.onclose = () => {
      if (this.db === db) {
        this.db = null;
        this.lastSaved = null;
      }
    };
    this.db = db;
    this.lastSaved = null;
    this.hasCleanedLegacy = false;
  }

  private async ensureDb(): Promise<IDBDatabase> {
    if (!this.db) {
      await this.init();
    }
    return this.requireDb();
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.catch(() => {}).then(task);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private requireDb(): IDBDatabase {
    if (!this.db) throw new Error('仓储未初始化：请先调用 init()');
    return this.db;
  }

  /** 当前物理库里实际存在的（新 + 旧）仓库名，用来决定一次事务读哪些。 */
  private presentStores(db: IDBDatabase): string[] {
    return [...STORE_NAMES, ...LEGACY_STORE_NAMES].filter((name) => db.objectStoreNames.contains(name));
  }

  async loadAll(): Promise<unknown | null> {
    const db = this.requireDb();
    const present = this.presentStores(db);
    const tx = db.transaction(present, 'readonly');
    const rows = await Promise.all(
      present.map(async (name) => [name, await requestToPromise(tx.objectStore(name).getAll())] as const),
    );
    await transactionDone(tx);

    const byStore = new Map<string, unknown[]>(rows);
    const read = <T>(name: string): T[] => (byStore.get(name) as T[] | undefined) ?? [];

    const metaRows = read<MetaRecord>('meta');
    const meta = new Map(metaRows.map((row) => [row.key, row.value]));
    const prefs = (meta.get(META_PREFS) as Prefs | undefined) ?? {};
    const schemaVersion = (meta.get(META_SCHEMA) as number | undefined) ?? SCHEMA_VERSION;
    const initialized = meta.get(META_INITIALIZED) === true;

    const libraries = read<Library>('libraries');
    const views = read<WorkspaceView>('views');
    const viewItems = read<ViewItem>('viewItems');
    const cards = read<Card>('cards');
    const bindings = read<CardBinding>('bindings');

    // 1) v4 数据：只要新结构里有任何东西，就按 v4 快照返回
    if (libraries.length > 0 || views.length > 0 || viewItems.length > 0) {
      return { schemaVersion, libraries, views, viewItems, cards, bindings, prefs } satisfies V4Snapshot;
    }

    // 2) 旧库（v1–v3）：maps / hubs / refs 里有数据 → 交给 normalizeDb 迁移
    const maps = read<unknown>('maps');
    const hubs = read<unknown>('hubs');
    const refs = read<unknown>('refs');
    if (maps.length > 0 || hubs.length > 0 || refs.length > 0) {
      const legacy: LegacySnapshot = {
        schemaVersion: schemaVersion < SCHEMA_VERSION ? schemaVersion : 3,
        maps,
        hubs,
        cards,
        refs,
        bindings,
        prefs,
      };
      return legacy;
    }

    // 3) 空库但显式初始化过（用户清空 / 旧库删光了导图）：返回空 v4 快照，不回装种子
    if (initialized || cards.length > 0 || bindings.length > 0) {
      return { schemaVersion, libraries: [], views: [], viewItems: [], cards, bindings, prefs } satisfies V4Snapshot;
    }

    // 4) 真正首启：没有 initialized 标记、也没有任何数据
    return null;
  }

  async replaceAll(snapshot: V4Snapshot): Promise<void> {
    return this.enqueueWrite(async () => {
      const db = await this.ensureDb();
      const prev = this.lastSaved;

      // 增量引用差量写盘：基于不可变快照对象引用相等（===），只写新增/改动的行并删除移除的键。
      // 通过串行写队列确保并发保存严格按 FIFO 顺序落盘，不会产生幽灵记录。
      if (prev && this.hasCleanedLegacy) {
        const tx = db.transaction([...STORE_NAMES], 'readwrite');
        diffStoreById(tx.objectStore('libraries'), prev.libraries, snapshot.libraries);
        diffStoreById(tx.objectStore('views'), prev.views, snapshot.views);
        diffStoreById(tx.objectStore('viewItems'), prev.viewItems, snapshot.viewItems);
        diffStoreById(tx.objectStore('cards'), prev.cards, snapshot.cards);
        diffBindingsStore(tx.objectStore('bindings'), prev.bindings, snapshot.bindings);

        const metaStore = tx.objectStore('meta');
        if (prev.schemaVersion !== snapshot.schemaVersion) {
          metaStore.put({ key: META_SCHEMA, value: snapshot.schemaVersion } satisfies MetaRecord);
        }
        if (prev.prefs !== snapshot.prefs) {
          metaStore.put({ key: META_PREFS, value: snapshot.prefs } satisfies MetaRecord);
        }
        metaStore.put({ key: META_SAVED_AT, value: Date.now() } satisfies MetaRecord);

        await transactionDone(tx);
        this.lastSaved = snapshot;
        return;
      }

      const present = this.presentStores(db);
      const tx = db.transaction(present, 'readwrite');

      for (const name of present) tx.objectStore(name).clear();

      for (const library of snapshot.libraries) tx.objectStore('libraries').put(library);
      for (const view of snapshot.views) tx.objectStore('views').put(view);
      for (const item of snapshot.viewItems) tx.objectStore('viewItems').put(item);
      for (const card of snapshot.cards) tx.objectStore('cards').put(card);
      for (const binding of snapshot.bindings) tx.objectStore('bindings').put(binding);

      const meta: MetaRecord[] = [
        { key: META_SCHEMA, value: snapshot.schemaVersion },
        { key: META_PREFS, value: snapshot.prefs },
        { key: META_SAVED_AT, value: Date.now() },
        { key: META_INITIALIZED, value: true },
      ];
      for (const row of meta) tx.objectStore('meta').put(row);

      await transactionDone(tx);
      this.lastSaved = snapshot;
      this.hasCleanedLegacy = true;
    });
  }

  async clear(): Promise<void> {
    return this.enqueueWrite(async () => {
      const db = await this.ensureDb();
      const present = [
        ...this.presentStores(db),
        ...SIDECAR_STORE_NAMES.filter((name) => db.objectStoreNames.contains(name)),
      ];
      const tx = db.transaction(present, 'readwrite');
      for (const name of present) tx.objectStore(name).clear();
      await transactionDone(tx);
      this.lastSaved = null;
    });
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.lastSaved = null;
  }
}

function diffStoreById<T extends { id: string }>(
  store: IDBObjectStore,
  prevList: readonly T[],
  nextList: readonly T[],
): void {
  if (prevList === nextList) return;
  const prevById = new Map<string, T>();
  for (const item of prevList) prevById.set(item.id, item);

  const nextIds = new Set<string>();
  for (const item of nextList) {
    nextIds.add(item.id);
    if (prevById.get(item.id) !== item) {
      store.put(item);
    }
  }
  for (const prevId of prevById.keys()) {
    if (!nextIds.has(prevId)) {
      store.delete(prevId);
    }
  }
}

function diffBindingsStore(
  store: IDBObjectStore,
  prevList: readonly CardBinding[],
  nextList: readonly CardBinding[],
): void {
  if (prevList === nextList) return;
  const keyOf = (b: CardBinding) => `${b.interactiveCardId}\0${b.targetCardId}`;
  const prevByKey = new Map<string, CardBinding>();
  for (const item of prevList) prevByKey.set(keyOf(item), item);

  const nextKeys = new Set<string>();
  for (const item of nextList) {
    const key = keyOf(item);
    nextKeys.add(key);
    if (prevByKey.get(key) !== item) {
      store.put(item);
    }
  }
  for (const [key, item] of prevByKey) {
    if (!nextKeys.has(key)) {
      store.delete([item.interactiveCardId, item.targetCardId]);
    }
  }
}