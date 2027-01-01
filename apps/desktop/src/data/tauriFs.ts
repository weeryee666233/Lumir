/**
 * Tauri 桌面端数据适配层兼容门面（Compatibility Barrel）。
 *
 * 职责已按领域拆分至：
 * - `./tauriVault`：本地透明 Vault 仓储、旁路资产/墨迹与备份
 * - `./tauriSync`：原生 Rust WebDAV / S3 同步驱动
 * - `./tauriHttp`：网页剪藏与文献探索无 CORS 安全抓取驱动
 * - `@lumir/sync/protocol`：跨端共享同步配置类型与预设目录
 */

export {
  DEFAULT_WEBDAV_CONFIG,
  S3_PRESETS,
  WEBDAV_PRESETS,
  isRemoteSyncConfigured,
  remoteSyncProviderLabel,
  type S3Preset,
  type SyncProvider,
  type WebDavConfig,
  type WebDavConflictResolution,
  type WebDavPreset,
  type WebDavSyncResult,
} from '@lumir/sync/protocol';

export { arrayBufferToBase64, base64ToArrayBuffer } from './tauriInvoke';
export * from './tauriVault';
export * from './tauriSync';
export * from './tauriHttp';
