/**
 * 跨端远程同步协议、配置模型、预设目录与文件同步计划（Desktop ↔ Mobile 单一真相源）。
 *
 * 彻底消除桌面端 `tauriFs.ts` 与移动端 `mobileWebdav.ts`/`mobileS3.ts` 之间的重复定义。
 */

import type { SyncMergeStats } from '@lumir/core/domain/syncMerge';
import type { CrystalDb } from '@lumir/core/domain/types';
import { isSafeFlatFilename, utf8Decode } from '@lumir/core/lib/lumirArchive';

export const SYNC_CONFIG_CHANGED_EVENT = 'lumir:webdav-config-changed';

export type SyncProvider = 'webdav' | 's3';

export type WebDavConflictResolution = 'force_push' | 'force_pull' | 'ink_local' | 'ink_remote';

export type WebDavSyncStatus = 'idle' | 'syncing' | 'synced' | 'conflict' | 'error';

export interface WebDavConfig {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  remoteDir: string;
  autoSyncMinutes: number;
  syncOnStartup: boolean;
  syncOnEdit: boolean;
  editDebounceSeconds: number;
  syncOnFocus: boolean;
  autoMerge: boolean;
  provider: SyncProvider;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3Prefix: string;
  s3ForcePathStyle: boolean;
}

export interface S3ClientConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  forcePathStyle: boolean;
}

export interface S3Preset {
  id: string;
  label: string;
  endpoint: string;
  region: string;
  forcePathStyle: boolean;
  hint: string;
}

export interface WebDavPreset {
  id: string;
  label: string;
  url: string;
  hint: string;
}

export interface SyncBackupInfo {
  fileName: string;
  sizeBytes: number;
  modifiedAt: number;
  kind: 'conflict' | 'pre-pull' | 'other';
}

export interface SyncBackupRecord extends SyncBackupInfo {
  content: string;
}

export interface SyncManifest {
  updatedAt: number;
  dbSha256: string | null;
  dbCompressed?: boolean;
  assets: Record<string, string>;
  annotations: Record<string, string>;
}

export interface LocalSyncState {
  /** 此设备最后同步的每页摘要，独立于 db.json 的同步方向。 */
  annotationHashes?: Record<string, string>;
  lastSyncedAt: number;
  lastSyncedDbSha256: string | null;
  /** 拉取并合并本机偏好后计算出的规范序列化哈希，避免拉取后下一次误判本地已改 */
  lastSyncedLocalSha256?: string | null;
}

/** 桌面原生 Rust 同步返回结构（`webdav_sync_now`）。 */
export interface WebDavSyncResult {
  status: 'pushed' | 'pulled' | 'up_to_date' | 'conflict' | 'ink_conflict' | 'needs_merge';
  message: string;
  pulledDb: boolean;
  uploadedFiles: number;
  downloadedFiles: number;
  conflictBackupPath?: string | null;
  conflictBackupFile?: string | null;
  syncedAt: number;
}

/** 纯 TypeScript 同步引擎返回结构（移动 / Web 共用）。 */
export interface RemoteSyncEngineResult {
  status: 'pushed' | 'pulled' | 'merged' | 'up_to_date' | 'conflict' | 'ink_conflict';
  message: string;
  pulledDb: boolean;
  pulledRawDb?: unknown;
  /** 自动三方合并成功后的规范 CrystalDb（仅 status === 'merged' 时有值） */
  mergedDb?: CrystalDb;
  /** 自动三方合并统计 */
  mergeStats?: SyncMergeStats;
  /** 本次自动合并是否生成了卡片级冲突副本 */
  hasConflictCopies?: boolean;
  /** 远端 db 快照是否使用 gzip 压缩存储 */
  dbCompressed?: boolean;
  /** 本次同步使用的远端提供方 */
  provider?: SyncProvider;
  remoteDbSha: string | null;
  uploadedFiles: number;
  downloadedFiles: number;
  conflictBackupName?: string | null;
  syncedAt: number;
}

export type MobileWebDavSyncResult = RemoteSyncEngineResult;

export const S3_PRESETS: readonly S3Preset[] = [
  {
    id: 'r2',
    label: 'Cloudflare R2',
    endpoint: 'https://<account-id>.r2.cloudflarestorage.com',
    region: 'auto',
    forcePathStyle: true,
    hint: '免费 10GB + 零流量费；将 <account-id> 替换为你的 Cloudflare 账户 ID，使用 R2 API 令牌的 Access/Secret Key',
  },
  {
    id: 'aliyun-oss',
    label: '阿里云 OSS',
    endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    region: 'oss-cn-hangzhou',
    forcePathStyle: false,
    hint: '国内直连高速；使用虚拟主机域名模式（已自动关闭 Path-Style），按需修改 Region 与 Endpoint',
  },
  {
    id: 'tencent-cos',
    label: '腾讯云 COS',
    endpoint: 'https://cos.ap-shanghai.myqcloud.com',
    region: 'ap-shanghai',
    forcePathStyle: false,
    hint: '国内直连高速；使用虚拟主机域名模式（已自动关闭 Path-Style），按需修改 Region 与 Endpoint',
  },
  {
    id: 'b2',
    label: 'Backblaze B2',
    endpoint: 'https://s3.us-west-004.backblazeb2.com',
    region: 'us-west-004',
    forcePathStyle: true,
    hint: '海外低价对象存储，使用 B2 S3 兼容 Endpoint 与 Application Key',
  },
  {
    id: 'minio',
    label: '自建 MinIO',
    endpoint: 'http://127.0.0.1:9000',
    region: 'us-east-1',
    forcePathStyle: true,
    hint: '适配自建 MinIO / RustFS / Garage；可通过 deploy/self-hosted-sync/docker-compose.minio.yml 一键启动',
  },
  {
    id: 'aws-s3',
    label: 'AWS S3',
    endpoint: 'https://s3.us-east-1.amazonaws.com',
    region: 'us-east-1',
    forcePathStyle: false,
    hint: 'Amazon S3 官方服务，按你的存储桶所在区域修改 Region 与 Endpoint',
  },
  {
    id: 'custom',
    label: '自定义 S3',
    endpoint: '',
    region: 'us-east-1',
    forcePathStyle: true,
    hint: '任何兼容 AWS Signature V4 的 S3 对象存储服务',
  },
];

export const WEBDAV_PRESETS: readonly WebDavPreset[] = [
  {
    id: 'nutstore',
    label: '坚果云',
    url: 'https://dav.jianguoyun.com/dav/',
    hint: '需在坚果云网页端「账户信息 → 安全选项 → 第三方应用管理」生成应用密码',
  },
  {
    id: 'nextcloud',
    label: 'Nextcloud',
    url: 'https://your-domain.com/remote.php/dav/files/username/',
    hint: '填写 Nextcloud 个人 WebDAV 地址与应用密码',
  },
  {
    id: 'alist',
    label: 'Alist / OpenList',
    url: 'http://127.0.0.1:5244/dav/',
    hint: '支持自建 Alist 挂载任意网盘作为 WebDAV 后端',
  },
  {
    id: 'synology',
    label: '群晖 NAS',
    url: 'https://your-nas:5006/',
    hint: '在群晖套件中心启用 WebDAV Server（推荐 HTTPS 5006 端口）',
  },
  {
    id: 'self-hosted-dufs',
    label: '自建 dufs',
    url: 'http://127.0.0.1:5005/',
    hint: '极简轻量单容器 WebDAV 服务，可通过 deploy/self-hosted-sync/docker-compose.dufs.yml 一键启动',
  },
  {
    id: 'custom',
    label: '自定义 WebDAV',
    url: '',
    hint: '任何兼容 RFC 4918 的标准 WebDAV 服务器',
  },
];

export const DEFAULT_WEBDAV_CONFIG: WebDavConfig = {
  enabled: false,
  url: '',
  username: '',
  password: '',
  remoteDir: 'LumirVault',
  autoSyncMinutes: 5,
  syncOnStartup: true,
  syncOnEdit: true,
  editDebounceSeconds: 20,
  syncOnFocus: true,
  autoMerge: true,
  provider: 'webdav',
  s3Endpoint: '',
  s3Region: 'auto',
  s3Bucket: '',
  s3AccessKeyId: '',
  s3SecretAccessKey: '',
  s3Prefix: 'LumirVault',
  s3ForcePathStyle: true,
};

export function normalizeWebDavConfig(raw?: Partial<WebDavConfig> | null): WebDavConfig {
  const parsed = raw ?? {};
  const provider: SyncProvider = parsed.provider === 's3' ? 's3' : 'webdav';
  return {
    enabled: Boolean(parsed.enabled),
    url: typeof parsed.url === 'string' ? parsed.url.trim() : '',
    username: typeof parsed.username === 'string' ? parsed.username.trim() : '',
    password: typeof parsed.password === 'string' ? parsed.password : '',
    remoteDir:
      typeof parsed.remoteDir === 'string' && parsed.remoteDir.trim()
        ? parsed.remoteDir.trim()
        : DEFAULT_WEBDAV_CONFIG.remoteDir,
    autoSyncMinutes:
      typeof parsed.autoSyncMinutes === 'number' && Number.isFinite(parsed.autoSyncMinutes)
        ? Math.max(1, Math.min(120, Math.round(parsed.autoSyncMinutes)))
        : DEFAULT_WEBDAV_CONFIG.autoSyncMinutes,
    syncOnStartup:
      typeof parsed.syncOnStartup === 'boolean'
        ? parsed.syncOnStartup
        : DEFAULT_WEBDAV_CONFIG.syncOnStartup,
    syncOnEdit:
      typeof parsed.syncOnEdit === 'boolean' ? parsed.syncOnEdit : DEFAULT_WEBDAV_CONFIG.syncOnEdit,
    editDebounceSeconds:
      typeof parsed.editDebounceSeconds === 'number' && Number.isFinite(parsed.editDebounceSeconds)
        ? Math.max(5, Math.min(300, Math.round(parsed.editDebounceSeconds)))
        : DEFAULT_WEBDAV_CONFIG.editDebounceSeconds,
    syncOnFocus:
      typeof parsed.syncOnFocus === 'boolean'
        ? parsed.syncOnFocus
        : DEFAULT_WEBDAV_CONFIG.syncOnFocus,
    autoMerge:
      typeof parsed.autoMerge === 'boolean' ? parsed.autoMerge : DEFAULT_WEBDAV_CONFIG.autoMerge,
    provider,
    s3Endpoint: typeof parsed.s3Endpoint === 'string' ? parsed.s3Endpoint.trim() : '',
    s3Region:
      typeof parsed.s3Region === 'string' && parsed.s3Region.trim()
        ? parsed.s3Region.trim()
        : DEFAULT_WEBDAV_CONFIG.s3Region,
    s3Bucket: typeof parsed.s3Bucket === 'string' ? parsed.s3Bucket.trim() : '',
    s3AccessKeyId: typeof parsed.s3AccessKeyId === 'string' ? parsed.s3AccessKeyId.trim() : '',
    s3SecretAccessKey:
      typeof parsed.s3SecretAccessKey === 'string' ? parsed.s3SecretAccessKey.trim() : '',
    s3Prefix:
      typeof parsed.s3Prefix === 'string'
        ? parsed.s3Prefix.trim()
        : DEFAULT_WEBDAV_CONFIG.s3Prefix,
    s3ForcePathStyle:
      typeof parsed.s3ForcePathStyle === 'boolean'
        ? parsed.s3ForcePathStyle
        : DEFAULT_WEBDAV_CONFIG.s3ForcePathStyle,
  };
}

export function extractS3Config(cfg: WebDavConfig): S3ClientConfig {
  return {
    endpoint: cfg.s3Endpoint.trim(),
    region: cfg.s3Region.trim(),
    bucket: cfg.s3Bucket.trim(),
    accessKeyId: cfg.s3AccessKeyId.trim(),
    secretAccessKey: cfg.s3SecretAccessKey.trim(),
    prefix: cfg.s3Prefix.trim(),
    forcePathStyle: cfg.s3ForcePathStyle,
  };
}

export function isRemoteSyncConfigured(cfg: Partial<WebDavConfig> | null | undefined): boolean {
  if (!cfg) return false;
  if (cfg.provider === 's3') {
    return Boolean(
      cfg.s3Endpoint?.trim() &&
        cfg.s3Bucket?.trim() &&
        cfg.s3AccessKeyId?.trim() &&
        cfg.s3SecretAccessKey?.trim(),
    );
  }
  return Boolean(cfg.url?.trim());
}

export function remoteSyncProviderLabel(cfg: Partial<WebDavConfig> | null | undefined): string {
  return cfg?.provider === 's3' ? 'S3 对象存储' : 'WebDAV';
}

export function validHashMap(value: unknown): value is Record<string, string> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash))
  );
}

export function parseSyncManifest(bytes: Uint8Array): SyncManifest {
  const invalid = new Error('远端同步清单损坏，已停止写入。请先恢复 sync-manifest.json');
  let parsed: SyncManifest;
  try {
    parsed = JSON.parse(utf8Decode(bytes));
  } catch {
    throw invalid;
  }
  if (
    !parsed ||
    !Number.isSafeInteger(parsed.updatedAt) ||
    typeof parsed.dbSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(parsed.dbSha256) ||
    (parsed.dbCompressed !== undefined && typeof parsed.dbCompressed !== 'boolean') ||
    !validHashMap(parsed.assets) ||
    !validHashMap(parsed.annotations)
  ) {
    throw invalid;
  }
  return parsed;
}

export interface FileSyncPlan {
  toUpload: string[];
  toDownload: string[];
}

export function planFileSync(
  local: Record<string, string>,
  remote: Record<string, string>,
  preferRemote: boolean,
): FileSyncPlan {
  const toUpload: string[] = [];
  const toDownload: string[] = [];

  for (const name of Object.keys(local).sort()) {
    if (!isSafeFlatFilename(name)) continue;
    const localHash = local[name];
    const remoteHash = remote[name];
    if (remoteHash === undefined) {
      toUpload.push(name);
    } else if (remoteHash !== localHash) {
      if (preferRemote) toDownload.push(name);
      else toUpload.push(name);
    }
  }

  for (const name of Object.keys(remote).sort()) {
    if (!isSafeFlatFilename(name)) continue;
    if (!(name in local)) {
      toDownload.push(name);
    }
  }

  return { toUpload, toDownload };
}
