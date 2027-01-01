/**
 * 移动端跨端同步薄适配层（WebDAV + S3 核心同步引擎已统一收归 `@lumir/sync`）。
 * 自动注册 Capacitor 原生 OkHttp 传输驱动以绕过 Android WebView CORS 限制。
 */

import './capacitorHttp';
export { capacitorWebDavTransport as defaultWebDavTransport } from './capacitorHttp';
export { hasSyncRelevantChanges } from '@lumir/core/domain/syncMerge';

export {
  GZIP_DB_THRESHOLD_BYTES,
  MAX_RETRY_ATTEMPTS,
  basicAuthHeader,
  encodeUrlSegment,
  gzipCompress,
  gzipDecompress,
  isRetryableStatus,
  joinWebDavUrl,
  parseRemoteDirSegments,
  retryBackoffMs,
  validateWebDavUrl,
  type RetryOptions,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavTransport,
} from '@lumir/sync/http';

export {
  DEFAULT_WEBDAV_CONFIG,
  S3_PRESETS,
  WEBDAV_PRESETS,
  extractS3Config,
  isRemoteSyncConfigured,
  normalizeWebDavConfig,
  planFileSync,
  remoteSyncProviderLabel,
  type FileSyncPlan,
  type LocalSyncState,
  type MobileWebDavSyncResult,
  type S3ClientConfig,
  type S3Preset,
  type SyncBackupInfo,
  type SyncBackupRecord,
  type SyncManifest,
  type SyncProvider,
  type WebDavConfig,
  type WebDavConflictResolution,
  type WebDavPreset,
} from '@lumir/sync/protocol';

export {
  SIDECAR_CONCURRENCY,
  clearSyncBase,
  isRemoteSyncInProgress as isMobileSyncInProgress,
  listSyncBackups,
  loadLocalSyncState,
  loadWebDavConfig,
  readSyncBackup,
  readSyncBase,
  recordSyncedStateAfterPull,
  runRemoteSync as runMobileRemoteSync,
  runRemoteSync as runMobileWebDavSync,
  saveLocalSyncState,
  saveSyncBackup,
  saveWebDavConfig,
  testRemoteSyncConnection,
  testWebDavConnection,
  writeSyncBase,
  type RunMobileWebDavSyncOptions,
} from '@lumir/sync/engine';
