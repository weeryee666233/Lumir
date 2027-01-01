/**
 * 存储层抽象端口契约（Hexagonal Ports）。
 *
 * 业务层、应用内核（app-core）、同步层（@lumir/sync）与 AI 层只依赖这些接口，
 * 不直接依赖 IndexedDB、localStorage、Tauri FS、Capacitor 或具体网络库。
 */

import type { CrystalDb } from '@lumir/core/domain/types';
import type { CrystalRepository, RepositoryKind } from '@lumir/core/data/repository';
import type { CrystalAssetStore } from '@lumir/core/data/assets';

export {
  DB_NAME,
  DB_VERSION,
  LEGACY_STORE_NAMES,
  SIDECAR_STORE_NAMES,
  STORE_NAMES,
  type CrystalRepository,
  type LegacySnapshot,
  type LegacyStoreName,
  type RepositoryKind,
  type SidecarStoreName,
  type StoreName,
} from '@lumir/core/data/repository';

export {
  annotationPageKey,
  type AnnotationPageRecord,
  type AssetKind,
  type AssetRecord,
  type CrystalAssetStore,
  type PdfTextIndexRecord,
} from '@lumir/core/data/assets';

/** 面向未来万级卡片增量写（如 SQLite）的脏实体集合描述。 */
export interface DirtyEntitySet {
  cards?: ReadonlySet<string>;
  libraries?: ReadonlySet<string>;
  views?: ReadonlySet<string>;
  viewItems?: ReadonlySet<string>;
  bindingsChanged?: boolean;
  prefsChanged?: boolean;
}

/** 扩展后的数据库仓储端口（向后完全兼容 CrystalRepository）。 */
export interface DatabaseRepository extends CrystalRepository {
  /** 可选增量提交契约：供未来 SQLite / 增量事务驱动无缝演进。 */
  applyChanges?(prev: CrystalDb, next: CrystalDb, dirty: DirtyEntitySet): Promise<void>;
}

/** 旁路二进制资产与墨迹存储端口别名。 */
export type AssetStore = CrystalAssetStore;

/** 持久化运行状态。 */
export type PersistenceStatus = 'idle' | 'saving' | 'saved' | 'error';

/**
 * 同步键值存储端口（取代各处裸调 `window.localStorage`）。
 * 可无缝切换为内存实现（单测/隐私模式）、浏览器 localStorage 或原生配置存储。
 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys?(): string[];
}

/**
 * 机器本机隔离密钥存储端口（AI API Key / WebDAV / S3 / MCP Token）。
 * 绝不进入同步库或 Vault 目录。
 */
export interface SecretStore {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
}

export type BackupKind = 'hourly' | 'conflict' | 'pre-pull' | 'external' | 'other';

export interface BackupInfo {
  fileName: string;
  sizeBytes: number;
  modifiedAt: number;
  kind: BackupKind;
}

export interface BackupRecord extends BackupInfo {
  content: string;
}

/** 统一本地备份与三方合并基准快照端口（桌面 .lumir/backups/ 与移动 IDB syncBackups 共用契约）。 */
export interface BackupStore {
  saveBackup(kind: BackupKind, content: string, timestampMs?: number): Promise<string>;
  listBackups(): Promise<BackupInfo[]>;
  readBackup(fileName: string): Promise<string>;
  readSyncBase(): Promise<string | null>;
  writeSyncBase(dbJson: string, timestampMs?: number): Promise<void>;
  clearSyncBase(): Promise<void>;
}

/** 通用二进制/文本 HTTP 传输端口（跨端 WebDAV / S3 / 扩展共用，消除 CORS 耦合）。 */
export interface HttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  responseType?: 'bytes' | 'text';
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  bytes: Uint8Array;
  headers?: Record<string, string>;
}

export interface HttpTransport {
  request(req: HttpRequest): Promise<HttpResponse>;
}

/** 网页剪藏与文献抓取等文本类 HTTP 请求端口。 */
export interface WebFetchRequest {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface WebFetchResponse {
  status: number;
  finalUrl: string;
  contentType: string;
  body: string;
}

export interface WebFetchPort {
  fetchText(req: WebFetchRequest): Promise<WebFetchResponse>;
}

export type StorageKind = RepositoryKind;
