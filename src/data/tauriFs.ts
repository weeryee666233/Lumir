/**
 * Tauri 2 原生透明 Vault 仓储与 WebDAV 增量同步桥接层。
 *
 * 仅在 Tauri 桌面端生效（浏览器 / Vitest 不会调用 invoke）：
 * - 核心快照与自动轮转备份：`<Vault>/.lumir/db.json` + `.lumir/backups/`
 * - 机器本地密钥隔离：应用配置目录下的 `lumir-ai-prefs.json`（不写入 Vault 目录，避免被云盘或 WebDAV 同步）
 * - 人类可读 Markdown 镜像：`<Vault>/notes/<主库>/<标题>__<id>.md`
 * - 旁路大文件 / 墨迹 / PDF 文本索引：`<Vault>/.lumir/{assets,annotations,pdf-text}/`
 */

import { sanitizeAiPrefsForExport } from '@/domain/migrate';
import type { CrystalDb, InkStroke } from '@/domain/types';
import { isTauriRuntime } from '@/lib/platform';
import { IndexedDbAssetStore, type AssetRecord, type CrystalAssetStore } from './assets';
import { IndexedDbRepository } from './idb';
import {
  diffVaultMarkdownMirrors,
  type MarkdownMirrorIndex,
} from './markdownMirror';
import type { CrystalRepository } from './repository';

export interface VaultStatus {
  vaultPath: string | null;
  defaultSuggestedPath: string;
  hasDbFile: boolean;
  backupCount: number;
}

export interface VaultBackupInfo {
  fileName: string;
  sizeBytes: number;
  modifiedAt: number;
  kind: 'hourly' | 'conflict' | 'pre-pull' | 'other';
}

export type WebDavConflictResolution = 'force_push' | 'force_pull';

export interface WebDavConfig {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  remoteDir: string;
  autoSyncMinutes: number;
}

export interface WebDavSyncResult {
  status: 'pushed' | 'pulled' | 'up_to_date' | 'conflict';
  message: string;
  pulledDb: boolean;
  uploadedFiles: number;
  downloadedFiles: number;
  conflictBackupPath?: string | null;
  syncedAt: number;
}

export interface WebDavPreset {
  id: string;
  label: string;
  url: string;
  hint: string;
}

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
};

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error('当前非 Tauri 桌面端环境，无法访问原生本地文件系统');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** 分块编码大二进制 ArrayBuffer → Base64（支持 120MB PDF，避免栈溢出）。 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

// ---------------------------------------------------------------------------
// Vault & WebDAV 原生命令封装
// ---------------------------------------------------------------------------

export async function getVaultStatus(): Promise<VaultStatus | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<VaultStatus>('vault_get_status');
}

export async function setVaultPath(path: string | null): Promise<VaultStatus> {
  return tauriInvoke<VaultStatus>('vault_set_path', { path });
}

export async function pickVaultDirectory(defaultPath?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    directory: true,
    multiple: false,
    title: '选择 Lumir 本地知识库文件夹（Vault）',
    defaultPath: defaultPath || undefined,
  });
  return typeof selected === 'string' ? selected : null;
}

export async function openVaultInExplorer(path?: string): Promise<void> {
  await tauriInvoke<void>('vault_open_in_explorer', { path: path ?? null });
}

export async function listVaultBackups(): Promise<VaultBackupInfo[]> {
  if (!isTauriRuntime()) return [];
  return tauriInvoke<VaultBackupInfo[]>('vault_list_backups');
}

export async function readVaultBackup(fileName: string): Promise<string> {
  return tauriInvoke<string>('vault_read_backup', { fileName });
}

export async function getWebDavConfig(): Promise<WebDavConfig> {
  if (!isTauriRuntime()) return { ...DEFAULT_WEBDAV_CONFIG };
  return tauriInvoke<WebDavConfig>('webdav_get_config');
}

export async function setWebDavConfig(config: WebDavConfig): Promise<WebDavConfig> {
  const saved = await tauriInvoke<WebDavConfig>('webdav_set_config', { config });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('lumir:webdav-config-changed'));
  }
  return saved;
}

export async function testWebDavConnection(config: WebDavConfig): Promise<string> {
  return tauriInvoke<string>('webdav_test_connection', { config });
}

export async function syncWebDavNow(resolution?: WebDavConflictResolution): Promise<WebDavSyncResult> {
  return tauriInvoke<WebDavSyncResult>('webdav_sync_now', { resolution: resolution ?? null });
}

// ---------------------------------------------------------------------------
// Tauri 原生仓储实现
// ---------------------------------------------------------------------------

const MIRROR_SYNC_DEBOUNCE_MS = 1800;

export class TauriFsRepository implements CrystalRepository {
  readonly kind = 'tauri-fs' as const;
  private mirrorIndex: MarkdownMirrorIndex | null = null;
  private mirrorTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingMirrorDb: CrystalDb | null = null;
  private mirrorInFlight: Promise<void> = Promise.resolve();
  private lastLocalAiJson: string | null | undefined = undefined;

  async init(): Promise<void> {
    this.resetInternalCaches();
    const status = await getVaultStatus();
    if (!status?.vaultPath) {
      throw new Error('尚未配置本地 Vault 目录');
    }
  }

  private resetInternalCaches(): void {
    if (this.mirrorTimer !== null) {
      clearTimeout(this.mirrorTimer);
      this.mirrorTimer = null;
    }
    this.pendingMirrorDb = null;
    this.mirrorIndex = null;
    this.lastLocalAiJson = undefined;
  }

  private scheduleMirrorSync(db: CrystalDb): void {
    this.pendingMirrorDb = db;
    if (this.mirrorTimer !== null) {
      clearTimeout(this.mirrorTimer);
    }
    this.mirrorTimer = setTimeout(() => {
      this.mirrorTimer = null;
      void this.flushMirrorQueue();
    }, MIRROR_SYNC_DEBOUNCE_MS);
  }

  private flushMirrorQueue(): Promise<void> {
    const db = this.pendingMirrorDb;
    if (!db) return this.mirrorInFlight;
    this.pendingMirrorDb = null;

    this.mirrorInFlight = this.mirrorInFlight
      .catch(() => {})
      .then(async () => {
        const delta = diffVaultMarkdownMirrors(this.mirrorIndex, db);
        if (!delta.fullSync && delta.upserts.length === 0 && delta.removes.length === 0) {
          this.mirrorIndex = delta.nextIndex;
          return;
        }
        await tauriInvoke<void>('vault_sync_markdown_mirrors', {
          upserts: delta.upserts,
          removes: delta.removes,
          fullSync: delta.fullSync,
        });
        this.mirrorIndex = delta.nextIndex;
      })
      .catch((err) => {
        console.warn('[lumir] 增量同步 Markdown 镜像失败（下次保存将自动重试）：', err);
      });

    return this.mirrorInFlight;
  }

  private saveQueue: Promise<void> = Promise.resolve();

  private enqueueSave<T>(task: () => Promise<T>): Promise<T> {
    const run = this.saveQueue.catch(() => {}).then(task);
    this.saveQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async loadAll(): Promise<unknown | null> {
    return this.enqueueSave(async () => {
      if (this.mirrorTimer !== null) {
        clearTimeout(this.mirrorTimer);
        this.mirrorTimer = null;
      }
      this.pendingMirrorDb = null;
      await this.mirrorInFlight.catch(() => {});
      this.resetInternalCaches();
      return tauriInvoke<unknown | null>('vault_load_db');
    });
  }

  async replaceAll(db: CrystalDb): Promise<void> {
    return this.enqueueSave(async () => {
      // 敏感 API Key 写入本机应用配置目录（不写入 Vault 目录，避免进入 WebDAV / 网盘同步）
      const sanitizedAi = sanitizeAiPrefsForExport(db.prefs.ai);
      const syncSafeDb: CrystalDb = {
        ...db,
        prefs: { ...db.prefs, ai: sanitizedAi },
      };
      // 紧凑序列化：省去缩进空白，降低序列化耗时、IPC 体积与 WebDAV 流量
      const dbJson = JSON.stringify(syncSafeDb);
      const rawLocalAiJson = db.prefs.ai ? JSON.stringify(db.prefs.ai, null, 2) : null;
      const localAiJson = rawLocalAiJson !== this.lastLocalAiJson ? rawLocalAiJson : null;

      await tauriInvoke<void>('vault_save_db', {
        dbJson,
        localAiJson,
        mirrorFiles: null,
      });
      if (localAiJson !== null || rawLocalAiJson === null) {
        this.lastLocalAiJson = rawLocalAiJson;
      }

      // 与主库落盘解耦：延迟执行增量 Markdown 镜像，不阻塞打字或白板拖拽
      this.scheduleMirrorSync(db);
    });
  }

  /** 立即刷盘所有待同步的 Markdown 镜像（用于窗口关闭、切换 Vault 或 WebDAV 拉取后）。 */
  async flush(): Promise<void> {
    await this.saveQueue.catch(() => {});
    if (this.mirrorTimer !== null) {
      clearTimeout(this.mirrorTimer);
      this.mirrorTimer = null;
    }
    await this.flushMirrorQueue();
  }

  /** 远端拉取 db.json 后等待在途镜像结束、重置增量索引并立刻刷新 notes/*.md 镜像。 */
  async syncMirrorsForDb(db: CrystalDb): Promise<void> {
    if (this.mirrorTimer !== null) {
      clearTimeout(this.mirrorTimer);
      this.mirrorTimer = null;
    }
    this.pendingMirrorDb = null;
    await this.mirrorInFlight.catch(() => {});
    this.mirrorIndex = null;
    this.pendingMirrorDb = db;
    await this.flush();
  }

  async clear(): Promise<void> {
    return this.enqueueSave(async () => {
      this.resetInternalCaches();
      await this.mirrorInFlight.catch(() => {});
      await tauriInvoke<void>('vault_clear');
    });
  }
}

interface TauriAssetPayload {
  id: string;
  kind: AssetRecord['kind'];
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
  updatedAt: number;
  dataBase64: string;
}

export class TauriFsAssetStore implements CrystalAssetStore {
  readonly kind = 'tauri-fs' as const;

  async putAsset(record: AssetRecord): Promise<void> {
    await tauriInvoke<void>('vault_put_asset', {
      id: record.id,
      kind: record.kind,
      name: record.name,
      mimeType: record.mimeType,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      dataBase64: arrayBufferToBase64(record.data),
    });
  }

  async getAsset(id: string): Promise<AssetRecord | null> {
    const payload = await tauriInvoke<TauriAssetPayload | null>('vault_get_asset', { id });
    if (!payload) return null;
    return {
      id: payload.id,
      kind: payload.kind,
      name: payload.name,
      mimeType: payload.mimeType,
      size: payload.size,
      data: base64ToArrayBuffer(payload.dataBase64),
      createdAt: payload.createdAt,
      updatedAt: payload.updatedAt,
    };
  }

  async deleteAsset(id: string): Promise<void> {
    await tauriInvoke<void>('vault_delete_asset', { id });
  }

  async listAssetIds(): Promise<string[]> {
    return tauriInvoke<string[]>('vault_list_asset_ids');
  }

  async getPageStrokes(viewId: string, page: number): Promise<InkStroke[]> {
    const raw = await tauriInvoke<string>('vault_get_page_strokes', { viewId, page });
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as InkStroke[]) : [];
    } catch {
      return [];
    }
  }

  async putPageStrokes(viewId: string, page: number, strokes: InkStroke[]): Promise<void> {
    await tauriInvoke<void>('vault_put_page_strokes', {
      viewId,
      page,
      strokesJson: JSON.stringify(strokes),
    });
  }

  async listViewAnnotatedPages(viewId: string): Promise<number[]> {
    return tauriInvoke<number[]>('vault_list_annotated_pages', { viewId });
  }

  async deleteViewAnnotations(viewId: string): Promise<void> {
    await tauriInvoke<void>('vault_delete_view_annotations', { viewId });
  }

  async getPdfTextPages(assetId: string): Promise<string[] | null> {
    return tauriInvoke<string[] | null>('vault_get_pdf_text', { assetId });
  }

  async putPdfTextPages(assetId: string, pages: string[]): Promise<void> {
    await tauriInvoke<void>('vault_put_pdf_text', { assetId, pages });
  }

  async clear(): Promise<void> {
    // 仅清理旁路资产/手写墨迹/PDF 文本索引，绝不删除主库 db.json 与 notes/
    await tauriInvoke<void>('vault_clear_sidecars');
  }
}

/**
 * 将当前内存快照 + IndexedDB 中的全部旁路资产/墨迹无损迁移到目标本地 Vault 目录。
 */
export async function migrateCurrentDataToVault(
  currentDb: CrystalDb,
  targetPath: string,
): Promise<{ migratedAssets: number; migratedPages: number }> {
  await setVaultPath(targetPath);
  const fsRepo = new TauriFsRepository();
  const fsAssets = new TauriFsAssetStore();

  await fsRepo.replaceAll(currentDb);
  await fsRepo.flush();

  let migratedAssets = 0;
  let migratedPages = 0;

  if (typeof globalThis.indexedDB !== 'undefined') {
    const idbAssets = new IndexedDbAssetStore();
    try {
      const assetIds = await idbAssets.listAssetIds();
      for (const id of assetIds) {
        const asset = await idbAssets.getAsset(id);
        if (asset) {
          await fsAssets.putAsset(asset);
          migratedAssets += 1;
        }
        const pdfText = await idbAssets.getPdfTextPages(id);
        if (pdfText) {
          await fsAssets.putPdfTextPages(id, pdfText);
        }
      }
      for (const view of currentDb.views) {
        const pages = await idbAssets.listViewAnnotatedPages(view.id);
        for (const page of pages) {
          const strokes = await idbAssets.getPageStrokes(view.id, page);
          if (strokes.length > 0) {
            await fsAssets.putPageStrokes(view.id, page, strokes);
            migratedPages += 1;
          }
        }
      }
    } catch (err) {
      console.warn('[lumir] 迁移 IndexedDB 旁路附件时出现非致命警告：', err);
    } finally {
      await idbAssets.close();
    }
  }

  return { migratedAssets, migratedPages };
}

/** 切回 IndexedDB 仓储（例如断开本地 Vault 时完整保留主库 + PDF 资产 + 手写墨迹）。 */
export async function syncCurrentDataToIndexedDb(currentDb: CrystalDb): Promise<IndexedDbRepository> {
  const idbRepo = new IndexedDbRepository();
  await idbRepo.init();
  await idbRepo.replaceAll(currentDb);

  if (typeof globalThis.indexedDB !== 'undefined') {
    const fsAssets = new TauriFsAssetStore();
    const idbAssets = new IndexedDbAssetStore();
    try {
      const assetIds = await fsAssets.listAssetIds();
      for (const id of assetIds) {
        const asset = await fsAssets.getAsset(id);
        if (asset) {
          await idbAssets.putAsset(asset);
        }
        const pdfText = await fsAssets.getPdfTextPages(id);
        if (pdfText) {
          await idbAssets.putPdfTextPages(id, pdfText);
        }
      }
      for (const view of currentDb.views) {
        const pages = await fsAssets.listViewAnnotatedPages(view.id);
        for (const page of pages) {
          const strokes = await fsAssets.getPageStrokes(view.id, page);
          if (strokes.length > 0) {
            await idbAssets.putPageStrokes(view.id, page, strokes);
          }
        }
      }
    } catch (err) {
      console.warn('[lumir] 切回 IndexedDB 时同步旁路附件出现非致命警告：', err);
    } finally {
      await idbAssets.close();
    }
  }

  return idbRepo;
}
