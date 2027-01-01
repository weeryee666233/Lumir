/**
 * Lumir 无框架应用内核（基于 Zustand Vanilla Store）。
 *
 * 零 React 依赖：可在 Desktop、Mobile、Desktop MCP 与 Vitest 中直接实例化并订阅：
 * - 统一管理权威快照 `db`、不可变撤销/重做栈（`history` / `future`）与存储状态元信息；
 * - 每次写操作通过 `commit()` 原子推进，支持 `lowPrioritySave` 提示；
 * - 可通过 `kernel.subscribe()` 或 React `useSyncExternalStore` 细粒度订阅任意子状态。
 */

import { createStore, type StoreApi } from 'zustand/vanilla';
import { emptyDb, setPrefs } from '@lumir/core/domain/ops';
import type { CrystalDb, Prefs } from '@lumir/core/domain/types';
import type { PersistenceStatus, RepositoryKind } from '@lumir/storage/ports';

export const MAX_HISTORY = 20;

export interface CommitOptions {
  /** 视口/纯浏览态变更可传 true，通知持久化层放宽防抖延迟（如 900ms）。 */
  lowPrioritySave?: boolean;
}

export interface LumirKernelState {
  db: CrystalDb;
  history: CrystalDb[];
  future: CrystalDb[];
  hydrated: boolean;
  saving: PersistenceStatus;
  saveError: string | null;
  storageKind: RepositoryKind;
  vaultPath: string | null;
  fallbackReason: string | null;

  hydrate(payload: {
    db: CrystalDb;
    storageKind: RepositoryKind;
    vaultPath: string | null;
    fallbackReason: string | null;
  }): void;
  commit(nextDb: CrystalDb, pushHistory?: boolean, options?: CommitOptions): boolean;
  patchPrefs(patch: Partial<Prefs>): void;
  undo(): boolean;
  redo(): boolean;
  setSaving(status: PersistenceStatus, error?: string | null): void;
  setStorageMeta(patch: {
    storageKind?: RepositoryKind;
    vaultPath?: string | null;
    fallbackReason?: string | null;
  }): void;
}

export type LumirKernelStore = StoreApi<LumirKernelState>;

export interface CreateLumirKernelOptions {
  initialDb?: CrystalDb;
  maxHistory?: number;
  onCommit?: (db: CrystalDb, options?: CommitOptions) => void;
}

export function createLumirKernel(options: CreateLumirKernelOptions = {}): LumirKernelStore {
  const maxHistory = options.maxHistory ?? MAX_HISTORY;

  return createStore<LumirKernelState>()((set, get) => ({
    db: options.initialDb ?? emptyDb(),
    history: [],
    future: [],
    hydrated: false,
    saving: 'idle',
    saveError: null,
    storageKind: 'memory',
    vaultPath: null,
    fallbackReason: null,

    hydrate(payload) {
      set({
        db: payload.db,
        hydrated: true,
        saving: 'saved',
        saveError: null,
        storageKind: payload.storageKind,
        vaultPath: payload.vaultPath,
        fallbackReason: payload.fallbackReason,
      });
    },

    commit(nextDb, pushHistory = true, commitOptions) {
      const current = get();
      if (current.db === nextDb) return false;
      set({
        db: nextDb,
        history: pushHistory
          ? [current.db, ...current.history].slice(0, maxHistory)
          : current.history,
        future: pushHistory ? [] : current.future,
      });
      options.onCommit?.(nextDb, commitOptions);
      return true;
    },

    patchPrefs(patch) {
      const current = get();
      const nextDb = setPrefs(current.db, patch);
      if (nextDb === current.db) return;
      set({ db: nextDb });
    },

    undo() {
      const current = get();
      if (current.history.length === 0) return false;
      const [previous, ...rest] = current.history;
      // 保留当前导航/偏好，只回滚知识库内容快照
      const restored = setPrefs(previous!, current.db.prefs);
      set({
        db: restored,
        history: rest,
        future: [current.db, ...current.future].slice(0, maxHistory),
      });
      return true;
    },

    redo() {
      const current = get();
      if (current.future.length === 0) return false;
      const [next, ...rest] = current.future;
      const restored = setPrefs(next!, current.db.prefs);
      set({
        db: restored,
        history: [current.db, ...current.history].slice(0, maxHistory),
        future: rest,
      });
      return true;
    },

    setSaving(status, error = null) {
      set({ saving: status, saveError: error });
    },

    setStorageMeta(patch) {
      set((s) => ({
        storageKind: patch.storageKind !== undefined ? patch.storageKind : s.storageKind,
        vaultPath: patch.vaultPath !== undefined ? patch.vaultPath : s.vaultPath,
        fallbackReason:
          patch.fallbackReason !== undefined ? patch.fallbackReason : s.fallbackReason,
      }));
    },
  }));
}
