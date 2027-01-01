/**
 * 统一跨端自动同步调度器（SyncCoordinator）。
 *
 * 从 Desktop 与 Mobile 的 `store.tsx` 中抽离出完全相同的定时/启动/聚焦/联网/编辑防抖调度逻辑，
 * 零 React 依赖，可独立单测与热启停。
 */

import { hasSyncRelevantChanges } from '@lumir/core/domain/syncMerge';
import type { CrystalDb } from '@lumir/core/domain/types';
import {
  SYNC_CONFIG_CHANGED_EVENT,
  isRemoteSyncConfigured,
  type WebDavConfig,
  type WebDavSyncStatus,
} from './protocol';

export interface SyncCoordinatorOptions {
  /** 读取当前同步配置（桌面异步读 Rust 配置，移动同步读 KV 存储）。 */
  loadConfig: () => Promise<WebDavConfig> | WebDavConfig;
  /** 获取当前同步状态（syncing / conflict / error 等），用于避让。 */
  getStatus: () => WebDavSyncStatus;
  /** 获取最新内存数据库与最近一次已同步数据库基准。 */
  getLatestDb: () => CrystalDb;
  getLastSyncedDb: () => CrystalDb | null;
  /** 执行一次静默自动同步。 */
  triggerSilentSync: () => Promise<unknown> | void;
  /** 配置加载或变更后的可选回调（如同步 provider 展示标签）。 */
  onConfigLoaded?: (config: WebDavConfig) => void;
  /** 首次启动同步延迟（默认 1500ms）。 */
  startupDelayMs?: number;
  /** 聚焦 / 联网检查冷却时间（默认 30000ms）。 */
  focusCooldownMs?: number;
  /** 是否监听 `document.visibilitychange` 回前台事件（移动端常用，默认 true）。 */
  listenVisibility?: boolean;
}

export class SyncCoordinator {
  private config: WebDavConfig | null = null;
  private disposed = false;
  private started = false;
  private lastAttemptAt = 0;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private editDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupListeners: (() => void) | null = null;
  private readonly options: SyncCoordinatorOptions;

  constructor(options: SyncCoordinatorOptions) {
    this.options = options;
  }

  getConfig(): WebDavConfig | null {
    return this.config;
  }

  recordAttempt(at = Date.now()): void {
    this.lastAttemptAt = at;
  }

  hasUnsyncedEdits(): boolean {
    const cfg = this.config;
    if (!cfg?.enabled || !isRemoteSyncConfigured(cfg) || !cfg.syncOnEdit) return false;
    if (this.options.getStatus() === 'conflict') return false;
    return hasSyncRelevantChanges(this.options.getLastSyncedDb(), this.options.getLatestDb());
  }

  private canAutoTrigger(allowOnError = true): boolean {
    if (this.disposed) return false;
    const status = this.options.getStatus();
    if (status === 'syncing' || status === 'conflict') return false;
    if (!allowOnError && status === 'error') return false;
    return true;
  }

  private clearScheduleTimers(): void {
    if (this.startupTimer !== null) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer !== null) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  private clearEditTimer(): void {
    if (this.editDebounceTimer !== null) {
      clearTimeout(this.editDebounceTimer);
      this.editDebounceTimer = null;
    }
  }

  async reloadConfig(isInitialMount = false): Promise<WebDavConfig | null> {
    this.clearScheduleTimers();
    this.clearEditTimer();
    try {
      const cfg = await this.options.loadConfig();
      if (this.disposed) return null;
      this.config = cfg;
      this.options.onConfigLoaded?.(cfg);

      if (!cfg.enabled || !isRemoteSyncConfigured(cfg)) {
        return cfg;
      }

      if (isInitialMount && cfg.syncOnStartup) {
        const startupDelay = this.options.startupDelayMs ?? 1500;
        this.startupTimer = setTimeout(() => {
          this.startupTimer = null;
          if (this.canAutoTrigger(true)) {
            this.lastAttemptAt = Date.now();
            void this.options.triggerSilentSync();
          }
        }, startupDelay);
      }

      const intervalMs = Math.max(1, cfg.autoSyncMinutes || 5) * 60_000;
      this.intervalTimer = setInterval(() => {
        if (this.canAutoTrigger(true)) {
          this.lastAttemptAt = Date.now();
          void this.options.triggerSilentSync();
        }
      }, intervalMs);

      // 配置变更后若当前已有未推送修改，立刻重排编辑防抖
      this.scheduleEditSync();
      return cfg;
    } catch {
      return null;
    }
  }

  /** 在 DB 发生变化后调用，按 `syncOnEdit` + `editDebounceSeconds` 触发静默防抖推送。 */
  scheduleEditSync(): void {
    this.clearEditTimer();
    if (this.disposed) return;
    const cfg = this.config;
    if (!cfg?.enabled || !isRemoteSyncConfigured(cfg) || !cfg.syncOnEdit) return;
    if (!this.canAutoTrigger(false)) return;
    if (!hasSyncRelevantChanges(this.options.getLastSyncedDb(), this.options.getLatestDb())) return;

    const delayMs = Math.max(5, Math.min(300, cfg.editDebounceSeconds || 20)) * 1000;
    this.editDebounceTimer = setTimeout(() => {
      this.editDebounceTimer = null;
      if (
        this.canAutoTrigger(true) &&
        hasSyncRelevantChanges(this.options.getLastSyncedDb(), this.options.getLatestDb())
      ) {
        this.lastAttemptAt = Date.now();
        void this.options.triggerSilentSync();
      }
    }, delayMs);
  }

  /** 窗口聚焦、回前台或网络恢复时按冷却窗口触发静默检查。 */
  handleFocusOrOnline(): void {
    const cfg = this.config;
    if (!cfg?.enabled || !isRemoteSyncConfigured(cfg) || !cfg.syncOnFocus) return;
    const cooldownMs = this.options.focusCooldownMs ?? 30_000;
    if (Date.now() - this.lastAttemptAt < cooldownMs) return;
    if (!this.canAutoTrigger(true)) return;
    this.lastAttemptAt = Date.now();
    void this.options.triggerSilentSync();
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    void this.reloadConfig(true);

    if (typeof window !== 'undefined') {
      const onConfigChanged = () => {
        void this.reloadConfig(false);
      };
      const onFocusOrOnline = () => {
        this.handleFocusOrOnline();
      };
      const onVisibility = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          this.handleFocusOrOnline();
        }
      };
      window.addEventListener(SYNC_CONFIG_CHANGED_EVENT, onConfigChanged);
      window.addEventListener('focus', onFocusOrOnline);
      window.addEventListener('online', onFocusOrOnline);
      if (this.options.listenVisibility !== false && typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibility);
      }
      this.cleanupListeners = () => {
        window.removeEventListener(SYNC_CONFIG_CHANGED_EVENT, onConfigChanged);
        window.removeEventListener('focus', onFocusOrOnline);
        window.removeEventListener('online', onFocusOrOnline);
        if (this.options.listenVisibility !== false && typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibility);
        }
      };
    }
  }

  dispose(): void {
    this.disposed = true;
    this.started = false;
    this.clearScheduleTimers();
    this.clearEditTimer();
    this.cleanupListeners?.();
    this.cleanupListeners = null;
  }
}
