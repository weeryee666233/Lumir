/**
 * 无框架持久化协调器（PersistenceService）。
 *
 * 从双端巨石 `store.tsx` 中完整剥离，统一承担：
 * 1. 首次装载（loadAll → normalizeDb → 不变量检查 → 未来时间修复 → 种子/迁移钩子 → 失败安全降级内存）；
 * 2. 防抖写盘（内容改动 140ms / 视口或浏览态 900ms / 离散开关立即落盘）；
 * 3. 状态通知（idle / saving / saved / error）与错误上报（绝不静默丢数据）；
 * 4. 浏览器 / WebView 生命周期刷盘（visibilitychange / pagehide）与仓库热切换（Vault ↔ IndexedDB）。
 */

import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb, repairFutureCaptures } from '@lumir/core/domain/migrate';
import type { CrystalDb } from '@lumir/core/domain/types';
import { MemoryRepository } from './memory';
import type { CrystalRepository, PersistenceStatus, RepositoryKind } from './ports';

export interface CreatedRepositoryResult {
  repository: CrystalRepository;
  fallbackReason: string | null;
  vaultPath: string | null;
}

export interface HydrateOptions {
  /** 创建初始仓储（Desktop: Vault→IDB→Memory；Mobile: IDB→Memory）。 */
  createRepository: () => Promise<CreatedRepositoryResult>;
  /** 首次空库时构建初始种子数据。 */
  buildStarterDb: () => unknown;
  /** 是否在装载时校验领域不变量（默认 true）。 */
  validateInvariants?: boolean;
  /**
   * 装载完成、修复未来时间后的可选后处理（例如恢复本机语言或注入一次性场景包）。
   * 若返回的新 `CrystalDb` 与入参引用不同，且 `persistIfChanged` 为 true，则立即落盘。
   */
  postHydrate?: (db: CrystalDb, ctx: { fromDisk: boolean }) => Promise<{ db: CrystalDb; persist?: boolean }> | { db: CrystalDb; persist?: boolean };
}

export interface HydrateResult {
  db: CrystalDb;
  repository: CrystalRepository;
  storageKind: RepositoryKind;
  vaultPath: string | null;
  fallbackReason: string | null;
}

export interface PersistenceStatusEvent {
  status: PersistenceStatus;
  error: string | null;
}

export interface PersistenceServiceOptions {
  defaultDebounceMs?: number;
  onStatusChange?: (event: PersistenceStatusEvent) => void;
  onError?: (message: string, error: unknown) => void;
}

export class PersistenceService {
  private repo: CrystalRepository | null = null;
  private lastSavedDb: CrystalDb | null = null;
  private hydrated = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDbGetter: (() => CrystalDb) | null = null;
  private readonly defaultDebounceMs: number;
  private readonly onStatusChange?: (event: PersistenceStatusEvent) => void;
  private readonly onError?: (message: string, error: unknown) => void;

  constructor(options: PersistenceServiceOptions = {}) {
    this.defaultDebounceMs = options.defaultDebounceMs ?? 140;
    this.onStatusChange = options.onStatusChange;
    this.onError = options.onError;
  }

  getRepository(): CrystalRepository | null {
    return this.repo;
  }

  getLastSavedDb(): CrystalDb | null {
    return this.lastSavedDb;
  }

  isHydrated(): boolean {
    return this.hydrated;
  }

  hasPendingChanges(currentDb: CrystalDb): boolean {
    return this.lastSavedDb !== currentDb;
  }

  /**
   * 手动标记最新已落盘快照（用于远端拉取后避免重复写盘，或 Vault 切换后同步基线）。
   */
  markSaved(db: CrystalDb): void {
    this.lastSavedDb = db;
  }

  /**
   * 热切换底层仓储（如 Desktop 切入/断开本地 Vault），清理在途定时器并重置基线。
   */
  setRepository(repo: CrystalRepository, syncedDb?: CrystalDb): void {
    this.cancelScheduledSave();
    this.repo = repo;
    if (syncedDb !== undefined) {
      this.lastSavedDb = syncedDb;
    }
  }

  /**
   * 完整启动装载流程：保证读取失败时退回内存仓储，绝不把种子写回磁盘覆盖旧库。
   */
  async hydrate(options: HydrateOptions): Promise<HydrateResult> {
    let fallbackReason: string | null = null;
    try {
      const created = await options.createRepository();
      const repo = created.repository;
      fallbackReason = created.fallbackReason;

      const loaded = await repo.loadAll();
      let db: CrystalDb;
      let fromDisk = false;
      if (loaded) {
        fromDisk = true;
        db = normalizeDb(loaded);
        if (options.validateInvariants !== false) {
          const errors = checkInvariants(db);
          if (errors.length > 0) {
            console.error('[crystal] 数据校验未通过：', errors);
          }
        }
        this.lastSavedDb = db;
      } else {
        db = normalizeDb(options.buildStarterDb());
        await repo.replaceAll(db);
        this.lastSavedDb = db;
      }

      const repaired = repairFutureCaptures(db);
      if (repaired !== db) {
        db = repaired;
        await repo.replaceAll(db);
        this.lastSavedDb = db;
      }

      if (options.postHydrate) {
        const post = await options.postHydrate(db, { fromDisk });
        if (post.db !== db) {
          db = post.db;
          if (post.persist) {
            await repo.replaceAll(db);
            this.lastSavedDb = db;
          }
        }
      }

      this.repo = repo;
      this.hydrated = true;
      return {
        db,
        repository: repo,
        storageKind: repo.kind,
        vaultPath: created.vaultPath,
        fallbackReason,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const db = repairFutureCaptures(normalizeDb(options.buildStarterDb()));
      const memory = new MemoryRepository(db);
      await memory.init();
      this.repo = memory;
      this.lastSavedDb = db;
      this.hydrated = true;
      return {
        db,
        repository: memory,
        storageKind: 'memory',
        vaultPath: null,
        fallbackReason: fallbackReason ?? reason,
      };
    }
  }

  /**
   * 立即执行一次原子落盘。装载完成前绝不写盘，防止 emptyDb 误覆写磁盘。
   */
  async saveNow(db: CrystalDb, requireSuccess = false): Promise<boolean> {
    if (!this.repo || !this.hydrated) return false;
    this.onStatusChange?.({ status: 'saving', error: null });
    try {
      await this.repo.replaceAll(db);
      this.lastSavedDb = db;
      this.onStatusChange?.({ status: 'saved', error: null });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.onStatusChange?.({ status: 'error', error: message });
      this.onError?.(`本地写入失败：${message}。数据仍在内存中，请先导出备份。`, error);
      if (requireSuccess) throw error;
      return false;
    }
  }

  /**
   * 调度保存：支持防抖延迟或离散操作的立即落盘。
   */
  scheduleSave(
    getLatestDb: () => CrystalDb,
    options?: { delayMs?: number; immediate?: boolean },
  ): void {
    if (!this.hydrated || !this.repo) return;
    const currentDb = getLatestDb();
    if (this.lastSavedDb === currentDb) return;

    this.cancelScheduledSave();
    this.pendingDbGetter = getLatestDb;

    if (options?.immediate) {
      void this.saveNow(currentDb);
      return;
    }

    const delayMs = options?.delayMs ?? this.defaultDebounceMs;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const latest = this.pendingDbGetter ? this.pendingDbGetter() : currentDb;
      void this.saveNow(latest);
    }, delayMs);
  }

  cancelScheduledSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  /**
   * 立刻取消防抖并刷出全部未保存变更与底层附属镜像（如 Vault Markdown 镜像）。
   */
  async flush(getLatestDb?: () => CrystalDb, requireSuccess = false): Promise<void> {
    if (!this.hydrated || !this.repo) return;
    this.cancelScheduledSave();
    const latest = getLatestDb ? getLatestDb() : this.pendingDbGetter?.();
    if (latest && this.lastSavedDb !== latest) {
      await this.saveNow(latest, requireSuccess);
    }
    await this.repo.flush?.();
  }

  /**
   * 绑定浏览器 / WebView 页面隐藏与卸载前自动刷盘。返回解绑函数。
   */
  attachBrowserLifecycle(getLatestDb: () => CrystalDb): () => void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return () => {};
    }
    const triggerFlush = () => {
      if (!this.hydrated || !this.repo) return;
      this.cancelScheduledSave();
      const db = getLatestDb();
      if (this.lastSavedDb !== db) {
        void this.saveNow(db);
      }
      void this.repo.flush?.();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') triggerFlush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', triggerFlush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', triggerFlush);
    };
  }

  dispose(): void {
    this.cancelScheduledSave();
    this.pendingDbGetter = null;
  }
}
