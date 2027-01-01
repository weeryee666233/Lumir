/**
 * Tauri 2 本地透明 Vault 文件系统仓储驱动（实现 `@lumir/storage` 端口契约）。
 *
 * 仅负责本地 Vault 文件系统读写、Markdown 增量镜像、旁路资产/墨迹与备份仓：
 * - 核心快照与自动轮转备份：`<Vault>/.lumir/db.json` + `.lumir/backups/`
 * - 机器本地密钥隔离：应用配置目录下的 `lumir-ai-prefs.json`
 * - 人类可读 Markdown 镜像：`<Vault>/notes/<主库>/<标题>__<id>.md`
 * - 旁路大文件 / 墨迹 / PDF 文本索引：`<Vault>/.lumir/{assets,annotations,pdf-text}/`
 */

import { sanitizeAiPrefsForExport } from '@lumir/core/domain/migrate';
import type { CrystalDb, InkStroke } from '@lumir/core/domain/types';
import { isTauriRuntime } from '@lumir/core/lib/platform';
import {
  IndexedDbAssetStore,
  IndexedDbRepository,
  diffVaultMarkdownMirrors,
  type AssetRecord,
  type BackupInfo,
  type BackupKind,
  type BackupStore,
  type CrystalAssetStore,
  type CrystalRepository,
  type MarkdownMirrorIndex,
} from '@lumir/storage';
import { arrayBufferToBase64, base64ToArrayBuffer, tauriInvoke } from './tauriInvoke';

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
  kind: 'hourly' | 'conflict' | 'pre-pull' | 'external' | 'other';
}

export interface ExternalDbChange {
  changed: boolean;
  diskSha256: string | null;
  modifiedAt: number;
  sizeBytes: number;
}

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

export async function readVaultSyncBase(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<string | null>('vault_read_sync_base');
}

export async function writeVaultSyncBase(dbJson: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>('vault_write_sync_base', { dbJson });
}

export async function checkVaultExternalChange(): Promise<ExternalDbChange | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<ExternalDbChange>('vault_check_external_change');
}

export async function saveVaultExternalBackup(dbJson: string): Promise<string> {
  return tauriInvoke<string>('vault_save_external_backup', { dbJson });
}

/** Tauri 本地 Vault 备份存储端口实现。 */
export class TauriVaultBackupStore implements BackupStore {
  async saveBackup(_kind: BackupKind, content: string): Promise<string> {
    return saveVaultExternalBackup(content);
  }

  async listBackups(): Promise<BackupInfo[]> {
    return listVaultBackups();
  }

  async readBackup(fileName: string): Promise<string> {
    return readVaultBackup(fileName);
  }

  async readSyncBase(): Promise<string | null> {
    return readVaultSyncBase();
  }

  async writeSyncBase(dbJson: string): Promise<void> {
    await writeVaultSyncBase(dbJson);
  }

  async clearSyncBase(): Promise<void> {
    // Vault sync base 由同步流程维护
  }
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
  private saveQueue: Promise<void> = Promise.resolve();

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
      const sanitizedAi = sanitizeAiPrefsForExport(db.prefs.ai);
      const syncSafeDb: CrystalDb = {
        ...db,
        prefs: { ...db.prefs, ai: sanitizedAi },
      };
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

      this.scheduleMirrorSync(db);
    });
  }

  async flush(): Promise<void> {
    await this.saveQueue.catch(() => {});
    if (this.mirrorTimer !== null) {
      clearTimeout(this.mirrorTimer);
      this.mirrorTimer = null;
    }
    await this.flushMirrorQueue();
  }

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
    await tauriInvoke<void>('vault_clear_sidecars');
  }
}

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
