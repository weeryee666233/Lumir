/**
 * 平台无关跨端增量同步引擎（WebDAV + S3 对象存储）+ 本地同步配置/快照管理。
 *
 * 与桌面端 Rust `webdav.rs` & `s3.rs` 逐字节协议一致，零 Capacitor / Tauri 依赖：
 * - 通过 `@lumir/storage` 读写本机键值与同步快照；
 * - 通过可注入 `WebDavTransport` 发起 HTTP 请求（Android 注入 OkHttp 插件、Web 走 fetch、测试注入 FakeServer）。
 */

import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb, validateSnapshot } from '@lumir/core/domain/migrate';
import {
  hasSyncRelevantChanges,
  mergeCrystalDb,
  type SyncMergeStats,
} from '@lumir/core/domain/syncMerge';
import type { CrystalDb, InkStroke } from '@lumir/core/domain/types';
import {
  buildAssetMetaJson,
  collectAllAnnotations,
  isSafeFlatFilename,
  parseAnnotationFileName,
  sanitizeSidecarId,
  serializeSyncSafeDb,
  sha256Hex,
  utf8Decode,
  utf8Encode,
  type LumirAssetMetaJson,
} from '@lumir/core/lib/lumirArchive';
import {
  IndexedDbBackupStore,
  clearSyncBaseSnapshot,
  getDefaultKeyValueStore,
  readSyncBaseSnapshot,
  writeSyncBaseSnapshot,
  type AssetKind,
  type AssetRecord,
  type CrystalAssetStore,
  type KeyValueStore,
} from '@lumir/storage';
import {
  GZIP_DB_THRESHOLD_BYTES,
  basicAuthHeader,
  canUseGzipCompression,
  getDefaultSyncTransport,
  getResponseHeader,
  gzipCompress,
  gzipDecompress,
  isGzipBytes,
  isRetryableStatus,
  isSuccessStatus,
  joinWebDavUrl,
  parseRemoteDirSegments,
  validateWebDavUrl,
  withRetry,
  type RetryOptions,
  type WebDavTransport,
} from './http';
import {
  DEFAULT_WEBDAV_CONFIG,
  SYNC_CONFIG_CHANGED_EVENT,
  extractS3Config,
  isRemoteSyncConfigured,
  normalizeWebDavConfig,
  parseSyncManifest,
  planFileSync,
  remoteSyncProviderLabel,
  validHashMap,
  type FileSyncPlan,
  type LocalSyncState,
  type RemoteSyncEngineResult,
  type SyncBackupInfo,
  type SyncManifest,
  type SyncProvider,
  type WebDavConfig,
  type WebDavConflictResolution,
} from './protocol';
import { s3GetBytes, s3PutBytes, s3TestConnection, validateS3Config } from './s3';

export const SIDECAR_CONCURRENCY = 4;

const WEBDAV_CONFIG_KEY = 'lumir:webdav:config:v1';
const WEBDAV_STATE_KEY = 'lumir:webdav:sync-state:v1';
const defaultBackupStore = new IndexedDbBackupStore(12);

// ---------------------------------------------------------------------------
// 本地配置与同步状态持久化（经由 KeyValueStore，不进 CrystalDb）
// ---------------------------------------------------------------------------

export function loadWebDavConfig(kv: KeyValueStore = getDefaultKeyValueStore()): WebDavConfig {
  try {
    const raw = kv.getItem(WEBDAV_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_WEBDAV_CONFIG };
    const parsed = JSON.parse(raw) as Partial<WebDavConfig>;
    return normalizeWebDavConfig(parsed);
  } catch {
    return { ...DEFAULT_WEBDAV_CONFIG };
  }
}

export function saveWebDavConfig(
  config: Partial<WebDavConfig>,
  kv: KeyValueStore = getDefaultKeyValueStore(),
): WebDavConfig {
  const normalized = normalizeWebDavConfig(config);
  try {
    kv.setItem(WEBDAV_CONFIG_KEY, JSON.stringify(normalized));
  } catch {
    // 隐私模式忽略写失败
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SYNC_CONFIG_CHANGED_EVENT));
  }
  return normalized;
}

export function loadLocalSyncState(kv: KeyValueStore = getDefaultKeyValueStore()): LocalSyncState {
  try {
    const raw = kv.getItem(WEBDAV_STATE_KEY);
    if (!raw) return { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
    const parsed = JSON.parse(raw) as Partial<LocalSyncState>;
    return {
      annotationHashes: validHashMap(parsed.annotationHashes) ? parsed.annotationHashes : {},
      lastSyncedAt: typeof parsed.lastSyncedAt === 'number' ? parsed.lastSyncedAt : 0,
      lastSyncedDbSha256:
        typeof parsed.lastSyncedDbSha256 === 'string' ? parsed.lastSyncedDbSha256 : null,
      lastSyncedLocalSha256:
        typeof parsed.lastSyncedLocalSha256 === 'string' ? parsed.lastSyncedLocalSha256 : null,
    };
  } catch {
    return { lastSyncedAt: 0, lastSyncedDbSha256: null, lastSyncedLocalSha256: null };
  }
}

export function saveLocalSyncState(
  state: LocalSyncState,
  kv: KeyValueStore = getDefaultKeyValueStore(),
): void {
  try {
    kv.setItem(WEBDAV_STATE_KEY, JSON.stringify(state));
  } catch {
    // 忽略隐私模式写失败
  }
}

export async function readSyncBase(): Promise<string | null> {
  return readSyncBaseSnapshot();
}

export async function writeSyncBase(dbJson: string, timestampMs = Date.now()): Promise<void> {
  await writeSyncBaseSnapshot(dbJson, timestampMs);
}

export async function clearSyncBase(): Promise<void> {
  await clearSyncBaseSnapshot();
}

export async function recordSyncedStateAfterPull(
  hydratedDb: CrystalDb,
  remoteDbSha: string | null,
  syncedAt: number,
  kv: KeyValueStore = getDefaultKeyValueStore(),
): Promise<void> {
  const safeJson = serializeSyncSafeDb(hydratedDb);
  const localSha = await sha256Hex(utf8Encode(safeJson));
  saveLocalSyncState(
    {
      annotationHashes: loadLocalSyncState(kv).annotationHashes,
      lastSyncedAt: syncedAt,
      lastSyncedDbSha256: remoteDbSha,
      lastSyncedLocalSha256: localSha,
    },
    kv,
  );
  await writeSyncBaseSnapshot(safeJson, syncedAt);
}

export async function saveSyncBackup(
  kind: 'conflict' | 'pre-pull' | 'other',
  content: string,
  timestampMs = Date.now(),
): Promise<string> {
  return defaultBackupStore.saveBackup(kind, content, timestampMs);
}

export async function listSyncBackups(): Promise<SyncBackupInfo[]> {
  const list = await defaultBackupStore.listBackups();
  return list.map((item) => ({
    fileName: item.fileName,
    sizeBytes: item.sizeBytes,
    modifiedAt: item.modifiedAt,
    kind: item.kind === 'conflict' || item.kind === 'pre-pull' ? item.kind : 'other',
  }));
}

export async function readSyncBackup(fileName: string): Promise<string> {
  return defaultBackupStore.readBackup(fileName);
}

// ---------------------------------------------------------------------------
// 墨迹逐页冲突计划与受控并发执行
// ---------------------------------------------------------------------------

function planAnnotations(
  local: Record<string, string>,
  remote: Record<string, string>,
  base: Record<string, string>,
  resolution?: WebDavConflictResolution,
): FileSyncPlan | string {
  const plan: FileSyncPlan = { toUpload: [], toDownload: [] };
  for (const name of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    if (!isSafeFlatFilename(name) || !parseAnnotationFileName(name)) continue;
    const l = local[name];
    const r = remote[name];
    if (l === r) continue;
    if (!l) plan.toDownload.push(name);
    else if (!r) plan.toUpload.push(name);
    else if (l === base[name]) plan.toDownload.push(name);
    else if (r === base[name]) plan.toUpload.push(name);
    else if (resolution === 'ink_remote' || resolution === 'force_pull') plan.toDownload.push(name);
    else if (resolution === 'ink_local' || resolution === 'force_push') plan.toUpload.push(name);
    else return `墨迹 ${name} 存在不同版本，已停止覆盖。请备份两端并选择保留版本`;
  }
  return plan;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  let firstError: unknown = null;

  const runner = async () => {
    while (true) {
      if (firstError !== null) return;
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      try {
        await worker(items[idx]!);
      } catch (err) {
        if (firstError === null) firstError = err;
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runner()));
  if (firstError !== null) throw firstError;
}

// ---------------------------------------------------------------------------
// WebDAV 原语操作与统一后端抽象
// ---------------------------------------------------------------------------

async function ensureRemoteCollection(
  transport: WebDavTransport,
  cfg: WebDavConfig,
  segments: readonly string[],
  retryOptions?: RetryOptions,
): Promise<void> {
  const auth = basicAuthHeader(cfg.username, cfg.password);
  const current: string[] = [];
  for (const seg of segments) {
    const cleaned = seg.trim().replace(/^\/+|\/+$/g, '');
    if (!cleaned) continue;
    current.push(cleaned);
    const url = joinWebDavUrl(cfg.url, current);
    await withRetry<void>(async () => {
      const resp = await transport.request({
        url,
        method: 'MKCOL',
        headers: { Authorization: auth },
        responseType: 'text',
      });
      if (
        isSuccessStatus(resp.status) ||
        resp.status === 405 ||
        resp.status === 301 ||
        resp.status === 302 ||
        resp.status === 409
      ) {
        return { done: true, value: undefined };
      }
      const errMsg = `远端目录创建失败 (${url})：HTTP ${resp.status}`;
      if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
      return {
        done: false,
        retryAfter: getResponseHeader(resp.headers, 'retry-after'),
        errorMessage: errMsg,
      };
    }, retryOptions);
  }
}

async function webdavGetBytes(
  transport: WebDavTransport,
  cfg: WebDavConfig,
  url: string,
  retryOptions?: RetryOptions,
): Promise<Uint8Array | null> {
  return withRetry<Uint8Array | null>(async () => {
    const resp = await transport.request({
      url,
      method: 'GET',
      headers: { Authorization: basicAuthHeader(cfg.username, cfg.password) },
      responseType: 'bytes',
    });
    if (resp.status === 404) return { done: true, value: null };
    if (isSuccessStatus(resp.status)) return { done: true, value: resp.bytes };
    const errMsg = `拉取远端文件失败 (${url})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

async function webdavPutBytes(
  transport: WebDavTransport,
  cfg: WebDavConfig,
  url: string,
  bytes: Uint8Array,
  contentType: string,
  retryOptions?: RetryOptions,
): Promise<void> {
  await withRetry<void>(async () => {
    const resp = await transport.request({
      url,
      method: 'PUT',
      headers: {
        Authorization: basicAuthHeader(cfg.username, cfg.password),
        'Content-Type': contentType,
      },
      body: bytes,
      responseType: 'text',
    });
    if (isSuccessStatus(resp.status)) return { done: true, value: undefined };
    const errMsg = `上传文件失败 (${url})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

interface RemoteSyncBackend {
  readonly provider: SyncProvider;
  readonly label: string;
  prepare(): Promise<void>;
  testConnection(): Promise<string>;
  getBytes(relSegments: readonly string[]): Promise<Uint8Array | null>;
  putBytes(relSegments: readonly string[], bytes: Uint8Array, contentType: string): Promise<void>;
}

function createRemoteSyncBackend(
  cfg: WebDavConfig,
  transport: WebDavTransport,
  retryOptions?: RetryOptions,
): RemoteSyncBackend {
  if (cfg.provider === 's3') {
    const s3Cfg = extractS3Config(cfg);
    validateS3Config(s3Cfg);
    return {
      provider: 's3',
      label: 'S3 对象存储',
      async prepare() {
        // 对象存储扁平命名空间无需 MKCOL
      },
      testConnection: () => s3TestConnection(s3Cfg, transport),
      getBytes: (relSegments) => s3GetBytes(s3Cfg, relSegments, transport, retryOptions),
      putBytes: (relSegments, bytes, contentType) =>
        s3PutBytes(s3Cfg, relSegments, bytes, contentType, transport, retryOptions),
    };
  }

  validateWebDavUrl(cfg.url);
  const remoteSegs = parseRemoteDirSegments(cfg.remoteDir);
  const remoteDir = remoteSegs.join('/');

  return {
    provider: 'webdav',
    label: 'WebDAV',
    async prepare() {
      await ensureRemoteCollection(transport, cfg, [...remoteSegs, '.lumir', 'assets'], retryOptions);
      await ensureRemoteCollection(
        transport,
        cfg,
        [...remoteSegs, '.lumir', 'annotations'],
        retryOptions,
      );
    },
    async testConnection() {
      const baseUrl = joinWebDavUrl(cfg.url, []);
      const resp = await transport.request({
        url: baseUrl,
        method: 'PROPFIND',
        headers: {
          Authorization: basicAuthHeader(cfg.username, cfg.password),
          Depth: '0',
        },
        responseType: 'text',
      });
      if (resp.status === 401 || resp.status === 403) {
        throw new Error('认证失败：请检查用户名或应用专用密码（坚果云需使用应用密码）');
      }
      if (!(isSuccessStatus(resp.status) || resp.status === 207)) {
        throw new Error(`服务器返回异常状态：HTTP ${resp.status}`);
      }
      await this.prepare();
      return `连接成功，已就绪远端目录 /${remoteSegs.join('/')}`;
    },
    getBytes: (relSegments) =>
      webdavGetBytes(transport, cfg, joinWebDavUrl(cfg.url, [remoteDir, ...relSegments]), retryOptions),
    putBytes: (relSegments, bytes, contentType) =>
      webdavPutBytes(
        transport,
        cfg,
        joinWebDavUrl(cfg.url, [remoteDir, ...relSegments]),
        bytes,
        contentType,
        retryOptions,
      ),
  };
}

async function fetchRemoteDb(
  backend: RemoteSyncBackend,
  manifest: SyncManifest | null,
): Promise<Uint8Array | null> {
  const preferGz = Boolean(manifest?.dbCompressed);
  if (preferGz) {
    const gzBytes = await backend.getBytes(['.lumir', 'db.json.gz']);
    if (gzBytes) {
      return isGzipBytes(gzBytes) ? gzipDecompress(gzBytes) : gzBytes;
    }
  }
  const plainBytes = await backend.getBytes(['.lumir', 'db.json']);
  if (plainBytes && isGzipBytes(plainBytes)) {
    return gzipDecompress(plainBytes);
  }
  return plainBytes;
}

async function pushRemoteDb(backend: RemoteSyncBackend, bytes: Uint8Array): Promise<boolean> {
  if (bytes.byteLength >= GZIP_DB_THRESHOLD_BYTES && canUseGzipCompression()) {
    const compressed = await gzipCompress(bytes);
    await backend.putBytes(['.lumir', 'db.json.gz'], compressed, 'application/gzip');
    return true;
  }
  await backend.putBytes(['.lumir', 'db.json'], bytes, 'application/json');
  return false;
}

export async function testWebDavConnection(
  config: Partial<WebDavConfig>,
  transport: WebDavTransport = getDefaultSyncTransport(),
): Promise<string> {
  const cfg = normalizeWebDavConfig(config);
  const backend = createRemoteSyncBackend(cfg, transport);
  return backend.testConnection();
}

export const testRemoteSyncConnection = testWebDavConnection;

// ---------------------------------------------------------------------------
// 完整增量同步主流程（WebDAV + S3 + Gzip + 三方自动合并 + 并发旁路）
// ---------------------------------------------------------------------------

let syncInProgress = false;

export function isRemoteSyncInProgress(): boolean {
  return syncInProgress;
}

export interface RunRemoteSyncOptions {
  config: Partial<WebDavConfig>;
  currentDb: CrystalDb;
  assetStore: CrystalAssetStore;
  resolution?: WebDavConflictResolution;
  transport?: WebDavTransport;
  localSyncState?: LocalSyncState;
  onSaveLocalSyncState?: (state: LocalSyncState) => void;
  onSaveBackup?: (
    kind: 'conflict' | 'pre-pull' | 'other',
    content: string,
    ts: number,
  ) => Promise<string>;
  readSyncBase?: () => Promise<string | null>;
  writeSyncBase?: (content: string, ts: number) => Promise<void>;
  retryDelayMs?: (attempt: number, retryAfterHeader?: string | null) => number;
  sidecarConcurrency?: number;
}

export type RunMobileWebDavSyncOptions = RunRemoteSyncOptions;

export async function runRemoteSync(
  options: RunRemoteSyncOptions,
): Promise<RemoteSyncEngineResult> {
  if (syncInProgress) {
    throw new Error('当前已有远程同步任务正在进行，请稍候');
  }
  syncInProgress = true;

  try {
    const cfg = normalizeWebDavConfig(options.config);
    const providerLabel = remoteSyncProviderLabel(cfg);
    if (!cfg.enabled || !isRemoteSyncConfigured(cfg)) {
      throw new Error(`${providerLabel} 同步尚未启用或配置不完整`);
    }

    const transport = options.transport ?? getDefaultSyncTransport();
    const retryOptions: RetryOptions | undefined = options.retryDelayMs
      ? { retryDelayMs: options.retryDelayMs }
      : undefined;
    const backend = createRemoteSyncBackend(cfg, transport, retryOptions);
    const localState = options.localSyncState ?? loadLocalSyncState();
    const persistSyncState = options.onSaveLocalSyncState ?? saveLocalSyncState;
    const persistBackup = options.onSaveBackup ?? saveSyncBackup;
    const loadSyncBaseFn = options.readSyncBase ?? readSyncBase;
    const saveSyncBaseFn = options.writeSyncBase ?? writeSyncBase;
    const sidecarConcurrency = Math.max(1, options.sidecarConcurrency ?? SIDECAR_CONCURRENCY);

    await backend.prepare();

    // 1. 拉取远端 sync-manifest.json
    let remoteManifest: SyncManifest | null = null;
    const rawManifestBytes = await backend.getBytes(['.lumir', 'sync-manifest.json']);
    if (rawManifestBytes) {
      remoteManifest = parseSyncManifest(rawManifestBytes);
    } else if (
      (await backend.getBytes(['.lumir', 'db.json'])) ||
      (await backend.getBytes(['.lumir', 'db.json.gz']))
    ) {
      throw new Error('远端已有知识库但缺少同步清单，已停止写入。请先恢复 sync-manifest.json');
    }

    // 2. 扫描本地主库与旁路资产/墨迹哈希
    const localDbText = serializeSyncSafeDb(options.currentDb);
    const localDbBytes = utf8Encode(localDbText);
    const localDbSha = await sha256Hex(localDbBytes);

    const localAssetHashes: Record<string, string> = {};
    const localAssetBytes = new Map<string, Uint8Array>();
    const localAssetsByStem = new Map<string, AssetRecord>();

    const assetIds = await options.assetStore.listAssetIds();
    for (const id of assetIds) {
      const asset = await options.assetStore.getAsset(id);
      if (!asset) continue;
      let safeId: string;
      try {
        safeId = sanitizeSidecarId(asset.id);
      } catch {
        continue;
      }
      const binBytes = new Uint8Array(asset.data);
      const binSha = await sha256Hex(binBytes);
      const metaBytes = utf8Encode(buildAssetMetaJson(asset, binSha));
      const metaSha = await sha256Hex(metaBytes);

      const binName = `${safeId}.bin`;
      const metaName = `${safeId}.meta.json`;
      localAssetHashes[binName] = binSha;
      localAssetHashes[metaName] = metaSha;
      localAssetBytes.set(binName, binBytes);
      localAssetBytes.set(metaName, metaBytes);
      localAssetsByStem.set(safeId, asset);
    }

    const localAnnotHashes: Record<string, string> = {};
    const localAnnotBytes = new Map<string, Uint8Array>();
    const allAnnotations = options.assetStore.listAllAnnotations
      ? await options.assetStore.listAllAnnotations(true)
      : await collectAllAnnotations(options.currentDb, options.assetStore);
    for (const entry of allAnnotations) {
      let safeVid: string;
      try {
        safeVid = sanitizeSidecarId(entry.viewId);
      } catch {
        continue;
      }
      const name = `${safeVid}__${entry.page}.json`;
      const bytes = utf8Encode(JSON.stringify(entry.strokes));
      const sha = await sha256Hex(bytes);
      localAnnotHashes[name] = sha;
      localAnnotBytes.set(name, bytes);
    }

    // 3. 三向哈希判定主库同步方向
    const remoteDbSha = remoteManifest?.dbSha256 ?? null;
    let remoteCompressedFlag = Boolean(remoteManifest?.dbCompressed);
    const baselineLocalSha = localState.lastSyncedLocalSha256 ?? localState.lastSyncedDbSha256;
    let localChanged = localDbSha !== baselineLocalSha;
    const remoteChanged = remoteDbSha !== null && remoteDbSha !== localState.lastSyncedDbSha256;
    const forceMode =
      options.resolution === 'force_pull' || options.resolution === 'force_push'
        ? options.resolution
        : undefined;

    let cachedBaseRaw: string | null | undefined = undefined;
    const getBaseDbIfAvailable = async (): Promise<{ raw: string | null; db: CrystalDb | null }> => {
      if (cachedBaseRaw === undefined) {
        try {
          cachedBaseRaw = await loadSyncBaseFn();
        } catch {
          cachedBaseRaw = null;
        }
      }
      if (!cachedBaseRaw) return { raw: null, db: null };
      try {
        return { raw: cachedBaseRaw, db: normalizeDb(JSON.parse(cachedBaseRaw)) };
      } catch {
        return { raw: cachedBaseRaw, db: null };
      }
    };

    if (localChanged && baselineLocalSha !== null && !forceMode) {
      const { raw: baseRaw, db: baseDb } = await getBaseDbIfAvailable();
      if (baseRaw && baseDb) {
        const baseSha = await sha256Hex(utf8Encode(baseRaw));
        if (
          (baseSha === baselineLocalSha || baseSha === localState.lastSyncedDbSha256) &&
          !hasSyncRelevantChanges(baseDb, options.currentDb)
        ) {
          localChanged = false;
        }
      }
    }

    let uploadedFiles = 0;
    let downloadedFiles = 0;
    let pulledDb = false;
    let pulledRawDb: unknown = undefined;
    let mergedDb: CrystalDb | undefined = undefined;
    let mergeStats: SyncMergeStats | undefined = undefined;
    let hasConflictCopies: boolean | undefined = undefined;
    let pendingPushDb: Uint8Array | null = null;
    let status: RemoteSyncEngineResult['status'] = 'up_to_date';
    let message = '本地与云端已保持一致';
    let conflictBackupName: string | null = null;
    let finalRemoteDbSha: string | null = remoteDbSha ?? localDbSha;
    let finalSyncBaseText: string | null = localDbText;
    let sidecarPreferRemote = false;

    const hashesEqual =
      (localDbSha === remoteDbSha || (!localChanged && !remoteChanged && remoteDbSha !== null)) &&
      !forceMode;
    const shouldPull =
      forceMode === 'force_pull' ||
      (forceMode !== 'force_push' && !hashesEqual && remoteDbSha !== null && !localChanged);
    const shouldPush = forceMode === 'force_push' || (!hashesEqual && !remoteChanged);

    if (hashesEqual) {
      finalRemoteDbSha = remoteDbSha;
    } else if (shouldPull) {
      const remoteBytes = await fetchRemoteDb(backend, remoteManifest);
      if (remoteBytes) {
        const actualSha = await sha256Hex(remoteBytes);
        if (remoteDbSha && actualSha !== remoteDbSha) {
          throw new Error('云端 db.json 完整性校验失败（SHA-256 不一致），已中止拉取以保护本地数据');
        }
        const remoteText = utf8Decode(remoteBytes);
        let parsedRemote: unknown;
        try {
          parsedRemote = JSON.parse(remoteText) as unknown;
        } catch {
          throw new Error('云端 db.json 格式损坏，已中止拉取以保护本地数据');
        }
        validateSnapshot(parsedRemote);
        const normalizedCandidate = normalizeDb(parsedRemote);
        const invErrors = checkInvariants(normalizedCandidate);
        if (invErrors.length > 0) {
          throw new Error(`云端 db.json 数据校验未通过（${invErrors[0]}），已中止拉取`);
        }

        await persistBackup('pre-pull', localDbText, Date.now());
        pulledDb = true;
        pulledRawDb = parsedRemote;
        sidecarPreferRemote = true;
        downloadedFiles += 1;
        finalRemoteDbSha = actualSha;
        finalSyncBaseText = remoteText;
        status = 'pulled';
        message =
          forceMode === 'force_pull'
            ? '已采用云端版本覆盖本机（原本机快照已保存在本机备份列表）'
            : `已从 ${providerLabel} 拉取最新知识库`;
      } else {
        throw new Error('云端尚未找到 db.json，无法采用云端版本覆盖本机');
      }
    } else if (shouldPush) {
      pendingPushDb = localDbBytes;
      finalRemoteDbSha = localDbSha;
      finalSyncBaseText = localDbText;
      status = 'pushed';
      message =
        forceMode === 'force_push'
          ? '已强制以本机版本覆盖云端'
          : `已将本地更改推送到 ${providerLabel}`;
    } else {
      const ts = Date.now();
      const remoteBytes = await fetchRemoteDb(backend, remoteManifest);
      let parsedRemote: unknown = undefined;
      if (remoteBytes) {
        const actualSha = await sha256Hex(remoteBytes);
        if (remoteDbSha && actualSha !== remoteDbSha) {
          throw new Error('云端冲突副本完整性校验失败（SHA-256 不一致），已中止同步');
        }
        const remoteText = utf8Decode(remoteBytes);
        try {
          parsedRemote = JSON.parse(remoteText) as unknown;
        } catch {
          throw new Error('云端冲突副本 JSON 格式损坏，已中止同步');
        }
        conflictBackupName = await persistBackup('conflict', remoteText, ts);
      }

      let mergedOk = false;
      if (cfg.autoMerge && parsedRemote !== undefined) {
        try {
          const { db: baseDb } = await getBaseDbIfAvailable();
          validateSnapshot(parsedRemote);
          const remoteDb = normalizeDb(parsedRemote);
          const mergeRes = mergeCrystalDb(baseDb, options.currentDb, remoteDb);
          const violations = checkInvariants(mergeRes.merged);
          if (violations.length > 0) {
            throw new Error(`合并结果校验未通过：${violations[0]}`);
          }

          await persistBackup('pre-pull', localDbText, ts);
          const mergedText = serializeSyncSafeDb(mergeRes.merged);
          const mergedBytes = utf8Encode(mergedText);
          const mergedSha = await sha256Hex(mergedBytes);

          pulledDb = true;
          pulledRawDb = mergeRes.merged;
          mergedDb = mergeRes.merged;
          mergeStats = mergeRes.stats;
          hasConflictCopies = mergeRes.hasConflictCopies;
          downloadedFiles += 1;
          sidecarPreferRemote = false;

          if (mergedSha !== remoteDbSha) {
            pendingPushDb = mergedBytes;
          }
          finalRemoteDbSha = mergedSha;
          finalSyncBaseText = mergedText;
          status = 'merged';
          message = mergeRes.hasConflictCopies
            ? `已自动合并多端修改（为 ${mergeRes.stats.conflictCopiesCreated} 张冲突卡片保留了副本）`
            : `已自动合并多端修改并同步至 ${providerLabel}`;
          mergedOk = true;
        } catch (mergeErr) {
          const detail = mergeErr instanceof Error ? mergeErr.message : String(mergeErr);
          return {
            status: 'conflict',
            message: `自动合并未完成（${detail}），已保留本机版本并将远端快照备份至本机快照列表，请手动选择「保留本机强推」或「采用云端版本」。`,
            pulledDb: false,
            remoteDbSha,
            provider: cfg.provider,
            uploadedFiles: 0,
            downloadedFiles: 0,
            conflictBackupName,
            syncedAt: ts,
          };
        }
      }

      if (!mergedOk) {
        return {
          status: 'conflict',
          message:
            '检测到多端同时修改冲突：已保留本机版本，远端快照已备份至本机快照列表；请选择「保留本机强推」或「采用云端版本」。',
          pulledDb: false,
          remoteDbSha,
          provider: cfg.provider,
          uploadedFiles: 0,
          downloadedFiles: 0,
          conflictBackupName,
          syncedAt: ts,
        };
      }
    }

    // 4. 受控并发增量同步旁路资产与手写墨迹
    const remoteAssets: Record<string, string> = {};
    for (const [k, v] of Object.entries(remoteManifest?.assets ?? {})) {
      if (isSafeFlatFilename(k) && typeof v === 'string') remoteAssets[k] = v;
    }
    const remoteAnnots: Record<string, string> = {};
    for (const [k, v] of Object.entries(remoteManifest?.annotations ?? {})) {
      if (isSafeFlatFilename(k) && typeof v === 'string') remoteAnnots[k] = v;
    }

    const annotPlan = planAnnotations(
      localAnnotHashes,
      remoteAnnots,
      localState.annotationHashes ?? {},
      options.resolution,
    );
    if (typeof annotPlan === 'string') {
      return {
        status: 'ink_conflict',
        message: annotPlan,
        pulledDb: false,
        remoteDbSha,
        provider: cfg.provider,
        uploadedFiles: 0,
        downloadedFiles: 0,
        syncedAt: localState.lastSyncedAt,
      };
    }
    const assetPlan = planFileSync(localAssetHashes, remoteAssets, sidecarPreferRemote);
    const mergedAssets: Record<string, string> = { ...remoteAssets };

    await runWithConcurrency(assetPlan.toUpload, sidecarConcurrency, async (name) => {
      const bytes = localAssetBytes.get(name);
      const hash = localAssetHashes[name];
      if (!bytes || !hash) return;
      const contentType = name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      await backend.putBytes(['.lumir', 'assets', name], bytes, contentType);
      mergedAssets[name] = hash;
      uploadedFiles += 1;
    });

    const downloadedBins = new Map<string, Uint8Array>();
    const downloadedMetas = new Map<string, Partial<LumirAssetMetaJson>>();
    const touchedStems = new Set<string>();

    await runWithConcurrency(assetPlan.toDownload, sidecarConcurrency, async (name) => {
      const expectedHash = remoteAssets[name];
      if (!expectedHash) return;
      const bytes = await backend.getBytes(['.lumir', 'assets', name]);
      if (!bytes) return;
      const actualHash = await sha256Hex(bytes);
      if (actualHash !== expectedHash) {
        throw new Error(`远端附件 ${name} 完整性校验失败，已中止同步`);
      }
      if (name.endsWith('.bin')) {
        const stem = name.slice(0, -'.bin'.length);
        downloadedBins.set(stem, bytes);
        touchedStems.add(stem);
      } else if (name.endsWith('.meta.json')) {
        const stem = name.slice(0, -'.meta.json'.length);
        try {
          downloadedMetas.set(stem, JSON.parse(utf8Decode(bytes)) as Partial<LumirAssetMetaJson>);
        } catch {
          // 忽略损坏 meta
        }
        touchedStems.add(stem);
      }
      mergedAssets[name] = expectedHash;
      downloadedFiles += 1;
    });

    const now = Date.now();
    for (const stem of touchedStems) {
      const existing = localAssetsByStem.get(stem);
      const binBytes = downloadedBins.get(stem);
      const meta = downloadedMetas.get(stem);

      let dataBuffer: ArrayBuffer | null = null;
      if (binBytes) {
        const copy = new Uint8Array(binBytes.byteLength);
        copy.set(binBytes);
        dataBuffer = copy.buffer;
      } else if (existing) {
        dataBuffer = existing.data;
      }
      if (!dataBuffer) continue;

      const kind: AssetKind =
        meta?.kind === 'pdf' || meta?.kind === 'image' || meta?.kind === 'ink'
          ? meta.kind
          : existing?.kind ?? 'pdf';
      const record: AssetRecord = {
        id: (typeof meta?.id === 'string' && meta.id) || existing?.id || stem,
        kind,
        name: (typeof meta?.name === 'string' && meta.name) || existing?.name || `${stem}.pdf`,
        mimeType:
          (typeof meta?.mimeType === 'string' && meta.mimeType) ||
          existing?.mimeType ||
          (kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
        size: dataBuffer.byteLength,
        data: dataBuffer,
        createdAt: typeof meta?.createdAt === 'number' ? meta.createdAt : existing?.createdAt ?? now,
        updatedAt: typeof meta?.updatedAt === 'number' ? meta.updatedAt : existing?.updatedAt ?? now,
      };
      await options.assetStore.putAsset(record);
    }

    const mergedAnnots: Record<string, string> = { ...remoteAnnots };

    await runWithConcurrency(annotPlan.toUpload, sidecarConcurrency, async (name) => {
      const bytes = localAnnotBytes.get(name);
      const hash = localAnnotHashes[name];
      if (!bytes || !hash) return;
      await backend.putBytes(['.lumir', 'annotations', name], bytes, 'application/json');
      mergedAnnots[name] = hash;
      uploadedFiles += 1;
    });

    const downloadedAnnots: Array<{ viewId: string; page: number; strokes: InkStroke[] }> = [];
    await runWithConcurrency(annotPlan.toDownload, sidecarConcurrency, async (name) => {
      const expectedHash = remoteAnnots[name];
      if (!expectedHash) return;
      const bytes = await backend.getBytes(['.lumir', 'annotations', name]);
      if (!bytes) throw new Error(`远端缺少墨迹 ${name}，已停止同步`);
      const actualHash = await sha256Hex(bytes);
      if (actualHash !== expectedHash) {
        throw new Error(`远端墨迹 ${name} 完整性校验失败，已中止同步`);
      }
      const parsedName = parseAnnotationFileName(name);
      if (parsedName) {
        try {
          const strokes = JSON.parse(utf8Decode(bytes)) as unknown;
          if (!Array.isArray(strokes)) throw new Error();
          downloadedAnnots.push({ ...parsedName, strokes: strokes as InkStroke[] });
        } catch {
          throw new Error(`远端墨迹 ${name} 格式损坏，已中止同步`);
        }
      }
      mergedAnnots[name] = expectedHash;
      downloadedFiles += 1;
    });
    for (const item of downloadedAnnots) {
      const name = `${item.viewId}__${item.page}.json`;
      const previous = localAnnotBytes.get(name);
      const current = await options.assetStore.getPageStrokes(item.viewId, item.page);
      if (JSON.stringify(current) !== (previous ? utf8Decode(previous) : '[]')) {
        throw new Error('下载期间本机墨迹有修改，已保留本机版本，请重新同步');
      }
      await options.assetStore.putPageStrokes(item.viewId, item.page, item.strokes);
    }

    // 5. 原子发布顺序：旁路就绪后再上传 db.json(.gz)，最后更新 sync-manifest.json
    if (pendingPushDb) {
      remoteCompressedFlag = await pushRemoteDb(backend, pendingPushDb);
      uploadedFiles += 1;
    }

    const syncedAt = Date.now();
    if (uploadedFiles > 0 || remoteManifest === null) {
      const nextManifest: SyncManifest = {
        updatedAt: syncedAt,
        dbSha256: finalRemoteDbSha,
        dbCompressed: remoteCompressedFlag,
        assets: mergedAssets,
        annotations: mergedAnnots,
      };
      const manifestBytes = utf8Encode(JSON.stringify(nextManifest, null, 2));
      await backend.putBytes(['.lumir', 'sync-manifest.json'], manifestBytes, 'application/json');
      if (status === 'up_to_date') {
        status = 'pushed';
        message = `已同步 ${uploadedFiles} 个附件/墨迹文件至云端`;
      }
    } else if (downloadedFiles > 0 && status === 'up_to_date') {
      status = 'pulled';
      message = `已从云端拉取 ${downloadedFiles} 个附件/墨迹文件`;
    }

    // 6. 持久化三方合并基准快照与本地同步状态
    if (finalSyncBaseText !== null) {
      await saveSyncBaseFn(finalSyncBaseText, syncedAt);
    }

    if (!pulledDb) {
      persistSyncState({
        annotationHashes: mergedAnnots,
        lastSyncedAt: syncedAt,
        lastSyncedDbSha256: finalRemoteDbSha,
        lastSyncedLocalSha256: localDbSha,
      });
    } else if (status === 'merged') {
      persistSyncState({
        annotationHashes: mergedAnnots,
        lastSyncedAt: syncedAt,
        lastSyncedDbSha256: finalRemoteDbSha,
        lastSyncedLocalSha256: finalRemoteDbSha,
      });
    } else {
      persistSyncState({ ...localState, annotationHashes: mergedAnnots });
    }

    return {
      status,
      message,
      pulledDb,
      pulledRawDb,
      ...(mergedDb ? { mergedDb } : {}),
      ...(mergeStats ? { mergeStats } : {}),
      ...(hasConflictCopies !== undefined ? { hasConflictCopies } : {}),
      dbCompressed: remoteCompressedFlag,
      provider: cfg.provider,
      remoteDbSha: finalRemoteDbSha,
      uploadedFiles,
      downloadedFiles,
      conflictBackupName,
      syncedAt,
    };
  } finally {
    syncInProgress = false;
  }
}
