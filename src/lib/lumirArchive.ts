/**
 * Lumir 跨端无损归档编解码器（手机版 & 桌面版逐字节一致）。
 *
 * 归档格式 `.lumir` 本质上是标准 ZIP 容器（方法 0 = STORE，兼容任意解压工具），
 * 内部目录结构与桌面端本地 Vault 及 WebDAV 远端目录完全一致：
 *
 * ```text
 * lumir-backup-YYYY-MM-DD.lumir
 * ├── manifest.json
 * └── .lumir/
 *     ├── db.json                        # 脱敏后的 CrystalDb 快照（不含 API Key 与自定义代理 baseUrl）
 *     ├── assets/<id>.bin                # PDF / 图片等原始二进制（无 Base64 膨胀）
 *     ├── assets/<id>.meta.json          # AssetMeta 元数据（含 SHA-256 校验值）
 *     └── annotations/<viewId>__<p>.json # 白板自由墨迹层（page=0）与 PDF 逐页手写/荧光笔（page>=1）
 * ```
 *
 * 导入时自动识别：
 * 1. `.lumir` / `.zip` 无损归档（含用户手动压缩的桌面端 Vault 文件夹，支持 STORE 与 DEFLATE）；
 * 2. `.json` 备份（兼容旧版 `{ app, data }`、裸 `CrystalDb` 以及带 `annotations` 的增强 JSON）。
 */

import type { AssetKind, AssetRecord, CrystalAssetStore } from '@/data/assets';
import { sanitizeAiPrefsForExport } from '@/domain/migrate';
import type { CrystalDb, InkStroke } from '@/domain/types';

export const LUMIR_ARCHIVE_FORMAT_VERSION = 1;
const MAX_ASSET_ID_LEN = 128;

export interface LumirAssetMetaJson {
  id: string;
  kind: AssetKind;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  createdAt: number;
  updatedAt: number;
}

export interface LumirArchiveCounts {
  cards: number;
  libraries: number;
  views: number;
  assets: number;
  annotations: number;
}

export interface LumirArchiveManifest {
  app: 'lumir';
  formatVersion: number;
  schemaVersion: number;
  exportedAt: string;
  counts: LumirArchiveCounts;
}

export interface LumirAnnotationEntry {
  viewId: string;
  page: number;
  strokes: InkStroke[];
}

export interface ExportedLumirArchive {
  bytes: Uint8Array;
  blob: Blob;
  fileName: string;
  counts: LumirArchiveCounts;
}

export interface ParsedLumirBackup {
  kind: 'archive' | 'json';
  rawDb: unknown;
  assets: AssetRecord[];
  annotations: LumirAnnotationEntry[];
  /** 是否包含完整的旁路资产语义（.lumir 归档为 true，旧纯文本 JSON 为 false） */
  hasSidecars: boolean;
  summary: {
    assetCount: number;
    annotationPageCount: number;
  };
}

// ---------------------------------------------------------------------------
// 通用编码 / ID 清洗 / SHA-256（与 Rust vault.rs / webdav.rs 口径一致）
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function utf8Encode(text: string): Uint8Array {
  return textEncoder.encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

/** 与桌面端 `vault::sanitize_id` 逐字符一致：仅保留 ASCII 字母数字下划线连字符，限长 128。 */
export function sanitizeSidecarId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, MAX_ASSET_ID_LEN);
  if (!cleaned) {
    throw new Error('无效的资源 ID');
  }
  return cleaned;
}

/** 校验单层扁平文件名（与 Rust `webdav::is_safe_flat_filename` 一致）。 */
export function isSafeFlatFilename(name: string): boolean {
  if (!name || name.length > 160 || name.startsWith('.')) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  return /^[a-zA-Z0-9_.-]+$/.test(name);
}

/** 序列化可同步/可归档的脱敏 db.json（与桌面端 `TauriFsRepository.replaceAll` 一致）。 */
export function serializeSyncSafeDb(db: CrystalDb): string {
  const sanitizedAi = sanitizeAiPrefsForExport(db.prefs.ai);
  const syncSafeDb: CrystalDb = {
    ...db,
    prefs: { ...db.prefs, ai: sanitizedAi },
  };
  return JSON.stringify(syncSafeDb);
}

/** 生成与桌面端 `vault::AssetMeta` 字段顺序和 2 空格缩进完全一致的 `.meta.json` 文本。 */
export function buildAssetMetaJson(record: AssetRecord, binSha256: string): string {
  const safeId = sanitizeSidecarId(record.id);
  const meta: LumirAssetMetaJson = {
    id: safeId,
    kind: record.kind,
    name: record.name,
    mimeType: record.mimeType,
    size: record.data.byteLength,
    sha256: binSha256,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  return JSON.stringify(meta, null, 2);
}

/** 解析 `<viewId>__<page>.json` 墨迹文件名（兼容含 `_` 的 viewId）。 */
export function parseAnnotationFileName(fileName: string): { viewId: string; page: number } | null {
  if (!fileName.endsWith('.json')) return null;
  const stem = fileName.slice(0, -'.json'.length);
  const sep = stem.lastIndexOf('__');
  if (sep <= 0) return null;
  const viewId = stem.slice(0, sep);
  const pageRaw = stem.slice(sep + 2);
  if (!/^\d+$/.test(pageRaw)) return null;
  const page = Number(pageRaw);
  if (!Number.isSafeInteger(page) || page < 0) return null;
  return { viewId, page };
}

/** 纯 JS SHA-256 兜底（用于非 HTTPS 局域网 Web 环境没有 crypto.subtle 时）。 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexSync(data: Uint8Array): string {
  const len = data.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = ((len + 9 + 63) & ~63);
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256Hex(input: Uint8Array | ArrayBuffer): Promise<string> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
      const out = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < out.length; i += 1) {
        hex += out[i]!.toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fall back to pure JS SHA-256 below
    }
  }
  return sha256HexSync(bytes);
}

/** 分块编码 ArrayBuffer / Uint8Array → Base64（支持 120MB PDF，避免调用栈溢出）。 */
export function bytesToBase64(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// 零依赖标准 ZIP 读写器（写入 STORE=0，读取支持 STORE=0 与 DEFLATE=8）
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(timestampMs: number): { time: number; date: number } {
  const d = new Date(Number.isFinite(timestampMs) ? timestampMs : Date.now());
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  const time = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const date = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { time, date };
}

export interface ZipInputEntry {
  name: string;
  data: Uint8Array;
  modifiedAt?: number;
}

export function buildZip(entries: readonly ZipInputEntry[]): Uint8Array {
  if (entries.length > 0xffff) {
    throw new Error('归档文件数超过标准 ZIP 上限（65535）');
  }
  const prepared = entries.map((entry) => {
    const nameBytes = utf8Encode(entry.name.replace(/\\/g, '/').replace(/^\/+/, ''));
    const data = entry.data;
    const crc = crc32(data);
    const dos = dosDateTime(entry.modifiedAt ?? Date.now());
    return { nameBytes, data, crc, dos };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const item of prepared) {
    localSize += 30 + item.nameBytes.length + item.data.length;
    centralSize += 46 + item.nameBytes.length;
  }
  const totalSize = localSize + centralSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  const offsets: number[] = [];
  let cursor = 0;

  // Local file headers + file payloads
  for (const item of prepared) {
    offsets.push(cursor);
    view.setUint32(cursor, 0x04034b50, true); // signature
    view.setUint16(cursor + 4, 20, true); // version needed (2.0)
    view.setUint16(cursor + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(cursor + 8, 0, true); // compression method: STORE
    view.setUint16(cursor + 10, item.dos.time, true);
    view.setUint16(cursor + 12, item.dos.date, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.data.length, true);
    view.setUint32(cursor + 22, item.data.length, true);
    view.setUint16(cursor + 26, item.nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true); // extra length
    cursor += 30;
    out.set(item.nameBytes, cursor);
    cursor += item.nameBytes.length;
    out.set(item.data, cursor);
    cursor += item.data.length;
  }

  const centralOffset = cursor;

  // Central directory headers
  for (let i = 0; i < prepared.length; i += 1) {
    const item = prepared[i]!;
    view.setUint32(cursor, 0x02014b50, true); // signature
    view.setUint16(cursor + 4, 20, true); // version made by
    view.setUint16(cursor + 6, 20, true); // version needed
    view.setUint16(cursor + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(cursor + 10, 0, true); // STORE
    view.setUint16(cursor + 12, item.dos.time, true);
    view.setUint16(cursor + 14, item.dos.date, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.data.length, true);
    view.setUint32(cursor + 24, item.data.length, true);
    view.setUint16(cursor + 28, item.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true); // extra
    view.setUint16(cursor + 32, 0, true); // comment
    view.setUint16(cursor + 34, 0, true); // disk
    view.setUint16(cursor + 36, 0, true); // internal attrs
    view.setUint32(cursor + 38, 0, true); // external attrs
    view.setUint32(cursor + 42, offsets[i]!, true); // local header offset
    cursor += 46;
    out.set(item.nameBytes, cursor);
    cursor += item.nameBytes.length;
  }

  // End of Central Directory Record
  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 4, 0, true); // disk number
  view.setUint16(cursor + 6, 0, true); // cd start disk
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralSize, true);
  view.setUint32(cursor + 16, centralOffset, true);
  view.setUint16(cursor + 20, 0, true); // comment length

  return out;
}

const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

async function inflateRaw(compressed: Uint8Array, maxBytes = MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持解压 DEFLATE 压缩的 ZIP 归档，请使用 Lumir 导出的 .lumir 备份包');
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('归档条目解压体积超出安全上限，已中止导入');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function isZipBuffer(input: Uint8Array | ArrayBuffer): boolean {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export async function parseZip(input: Uint8Array | ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 22) throw new Error('ZIP / .lumir 归档文件过小或已损坏');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory signature backwards (spec-compliant commentLen check)
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.length - 22; pos >= minOffset; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) throw new Error('无效的 .lumir / ZIP 归档（缺少中央目录结尾）');

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset > eocdOffset) throw new Error('无效的 .lumir / ZIP 归档（中央目录偏移越界）');

  const files = new Map<string, Uint8Array>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('无效的 .lumir / ZIP 归档（中央目录项损坏）');
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > bytes.length) {
      throw new Error('无效的 .lumir / ZIP 归档（中央目录项越界）');
    }
    const rawName = utf8Decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalizedName || normalizedName.endsWith('/')) continue;
    if (normalizedName.split('/').some((seg) => seg === '..' || seg === '.')) continue;
    if (uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES || totalUncompressed + uncompressedSize > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error(`归档条目 ${normalizedName} 体积超过安全上限，已中止导入`);
    }

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`归档条目 ${normalizedName} 头部损坏`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) {
      throw new Error(`归档条目 ${normalizedName} 数据截断`);
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    let payload: Uint8Array;
    if (method === 0) {
      payload = slice.slice();
    } else if (method === 8) {
      payload = await inflateRaw(slice, Math.min(MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES, MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES - totalUncompressed));
    } else {
      throw new Error(`归档条目 ${normalizedName} 使用了不支持的压缩方式 (${method})`);
    }
    totalUncompressed += payload.byteLength;

    if (payload.length !== uncompressedSize || crc32(payload) !== expectedCrc) {
      throw new Error(`归档条目 ${normalizedName} 完整性校验失败（CRC 不一致）`);
    }

    files.set(normalizedName, payload);
  }

  return files;
}

// ---------------------------------------------------------------------------
// 导出 / 解析完整无损 .lumir 归档（与 .json 向下兼容）
// ---------------------------------------------------------------------------

export function archiveFileName(dateStamp = new Date().toISOString().slice(0, 10)): string {
  return `lumir-backup-${dateStamp}.lumir`;
}

/** 收集当前全部旁路视图墨迹（优先遍历视图，若仓储支持全量枚举则一并补齐）。 */
export async function collectAllAnnotations(
  db: CrystalDb,
  assetStore: CrystalAssetStore,
): Promise<LumirAnnotationEntry[]> {
  const seen = new Set<string>();
  const out: LumirAnnotationEntry[] = [];

  for (const view of db.views) {
    const pages = await assetStore.listViewAnnotatedPages(view.id);
    for (const page of pages) {
      const strokes = await assetStore.getPageStrokes(view.id, page);
      if (strokes.length === 0) continue;
      const key = `${view.id}#${page}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ viewId: view.id, page, strokes });
    }
  }

  if (typeof assetStore.listAllAnnotations === 'function') {
    const extras = await assetStore.listAllAnnotations();
    for (const rec of extras) {
      if (!Array.isArray(rec.strokes) || rec.strokes.length === 0) continue;
      const key = `${rec.viewId}#${rec.page}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ viewId: rec.viewId, page: rec.page, strokes: rec.strokes });
    }
  }

  return out;
}

/** 导出完整无损 `.lumir` 备份包（含核心 db.json + PDF/图片二进制资产 + 白板/PDF 墨迹层）。 */
export async function exportLumirArchive(
  db: CrystalDb,
  assetStore: CrystalAssetStore,
  dateStamp?: string,
): Promise<ExportedLumirArchive> {
  const entries: ZipInputEntry[] = [];
  const now = Date.now();

  const dbJson = serializeSyncSafeDb(db);
  entries.push({ name: '.lumir/db.json', data: utf8Encode(dbJson), modifiedAt: now });

  // 1. 旁路资产（PDF 原件等）
  const assetIds = await assetStore.listAssetIds();
  let assetCount = 0;
  for (const id of assetIds) {
    const asset = await assetStore.getAsset(id);
    if (!asset) continue;
    let safeId: string;
    try {
      safeId = sanitizeSidecarId(asset.id);
    } catch {
      continue;
    }
    const binBytes = new Uint8Array(asset.data);
    const binSha = await sha256Hex(binBytes);
    const metaJson = buildAssetMetaJson(asset, binSha);
    entries.push({
      name: `.lumir/assets/${safeId}.bin`,
      data: binBytes,
      modifiedAt: asset.updatedAt || now,
    });
    entries.push({
      name: `.lumir/assets/${safeId}.meta.json`,
      data: utf8Encode(metaJson),
      modifiedAt: asset.updatedAt || now,
    });
    assetCount += 1;
  }

  // 2. 旁路视图墨迹层（白板 page=0 & PDF page>=1）
  const annotations = await collectAllAnnotations(db, assetStore);
  for (const item of annotations) {
    let safeViewId: string;
    try {
      safeViewId = sanitizeSidecarId(item.viewId);
    } catch {
      continue;
    }
    entries.push({
      name: `.lumir/annotations/${safeViewId}__${item.page}.json`,
      data: utf8Encode(JSON.stringify(item.strokes)),
      modifiedAt: now,
    });
  }

  const counts: LumirArchiveCounts = {
    cards: db.cards.length,
    libraries: db.libraries.length,
    views: db.views.length,
    assets: assetCount,
    annotations: annotations.length,
  };

  const manifest: LumirArchiveManifest = {
    app: 'lumir',
    formatVersion: LUMIR_ARCHIVE_FORMAT_VERSION,
    schemaVersion: db.schemaVersion,
    exportedAt: new Date(now).toISOString(),
    counts,
  };
  entries.unshift({
    name: 'manifest.json',
    data: utf8Encode(JSON.stringify(manifest, null, 2)),
    modifiedAt: now,
  });

  const bytes = buildZip(entries);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/zip' });
  return {
    bytes,
    blob,
    fileName: archiveFileName(dateStamp),
    counts,
  };
}

/** 从增强 JSON（带可选 `annotations` 映射）中提取墨迹列表。 */
function extractJsonAnnotations(raw: unknown): LumirAnnotationEntry[] {
  if (!raw || typeof raw !== 'object') return [];
  const entries: LumirAnnotationEntry[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value) || value.length === 0) continue;
    // 兼容 `viewId#page` 或 `viewId__page`
    let viewId = '';
    let page = -1;
    const hashIdx = key.lastIndexOf('#');
    if (hashIdx > 0) {
      viewId = key.slice(0, hashIdx);
      const parsedPage = Number(key.slice(hashIdx + 1));
      if (Number.isSafeInteger(parsedPage) && parsedPage >= 0) page = parsedPage;
    } else {
      const parsed = parseAnnotationFileName(key.endsWith('.json') ? key : `${key}.json`);
      if (parsed) {
        viewId = parsed.viewId;
        page = parsed.page;
      }
    }
    if (viewId && page >= 0) {
      entries.push({ viewId, page, strokes: value as InkStroke[] });
    }
  }
  return entries;
}

/** 统一解析 `.lumir` / `.zip` 无损归档或 `.json` 备份文件。 */
export async function parseLumirBackupBytes(
  input: ArrayBuffer | Uint8Array,
): Promise<ParsedLumirBackup> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);

  // 1. ZIP / .lumir 归档（也兼容用户手动打包的桌面端 Vault 文件夹）
  if (isZipBuffer(bytes)) {
    const files = await parseZip(bytes);

    // 定位 db.json 与对应的 `.lumir/` 根前缀
    let dbKey: string | null = null;
    let basePrefix = '';
    if (files.has('.lumir/db.json')) {
      dbKey = '.lumir/db.json';
      basePrefix = '.lumir/';
    } else {
      for (const name of files.keys()) {
        if (name.endsWith('/.lumir/db.json')) {
          dbKey = name;
          basePrefix = name.slice(0, -'db.json'.length);
          break;
        }
      }
      if (!dbKey && files.has('db.json')) {
        dbKey = 'db.json';
        basePrefix = '';
      }
    }
    if (!dbKey) {
      throw new Error('归档包中未找到 .lumir/db.json，不是有效的 Lumir 备份包');
    }

    let rawDb: unknown;
    try {
      rawDb = JSON.parse(utf8Decode(files.get(dbKey)!)) as unknown;
    } catch {
      throw new Error('归档包中的 db.json 格式损坏');
    }

    const assetsPrefix = `${basePrefix}assets/`;
    const annotsPrefix = `${basePrefix}annotations/`;

    // 还原旁路资产（配对 <id>.bin + <id>.meta.json，校验 SHA-256）
    const assetBins = new Map<string, Uint8Array>();
    const assetMetas = new Map<string, Partial<LumirAssetMetaJson>>();
    const annotations: LumirAnnotationEntry[] = [];

    for (const [name, data] of files.entries()) {
      if (name.startsWith(assetsPrefix)) {
        const flat = name.slice(assetsPrefix.length);
        if (!isSafeFlatFilename(flat)) continue;
        if (flat.endsWith('.bin')) {
          assetBins.set(flat.slice(0, -'.bin'.length), data);
        } else if (flat.endsWith('.meta.json')) {
          try {
            const meta = JSON.parse(utf8Decode(data)) as Partial<LumirAssetMetaJson>;
            assetMetas.set(flat.slice(0, -'.meta.json'.length), meta);
          } catch {
            // 忽略损坏的 meta，下面会按默认元信息兜底
          }
        }
      } else if (name.startsWith(annotsPrefix)) {
        const flat = name.slice(annotsPrefix.length);
        if (!isSafeFlatFilename(flat)) continue;
        const parsedName = parseAnnotationFileName(flat);
        if (!parsedName) continue;
        try {
          const strokes = JSON.parse(utf8Decode(data)) as unknown;
          if (Array.isArray(strokes) && strokes.length > 0) {
            annotations.push({
              viewId: parsedName.viewId,
              page: parsedName.page,
              strokes: strokes as InkStroke[],
            });
          }
        } catch {
          // 忽略单页损坏墨迹，不阻断整库恢复
        }
      }
    }

    const assets: AssetRecord[] = [];
    const now = Date.now();
    for (const [stem, binData] of assetBins.entries()) {
      const meta = assetMetas.get(stem);
      if (meta?.sha256) {
        const actualSha = await sha256Hex(binData);
        if (actualSha !== meta.sha256) {
          throw new Error(`归档中的附件 ${meta.name || stem} 完整性校验失败（SHA-256 不一致）`);
        }
      }
      const copy = new Uint8Array(binData.byteLength);
      copy.set(binData);
      const kind: AssetKind =
        meta?.kind === 'pdf' || meta?.kind === 'image' || meta?.kind === 'ink' ? meta.kind : 'pdf';
      let safeAssetId = stem;
      if (typeof meta?.id === 'string' && meta.id.trim()) {
        try {
          safeAssetId = sanitizeSidecarId(meta.id);
        } catch {
          safeAssetId = stem;
        }
      }
      assets.push({
        id: safeAssetId,
        kind,
        name: typeof meta?.name === 'string' && meta.name ? meta.name : `${stem}.pdf`,
        mimeType:
          typeof meta?.mimeType === 'string' && meta.mimeType
            ? meta.mimeType
            : kind === 'pdf'
              ? 'application/pdf'
              : 'application/octet-stream',
        size: copy.byteLength,
        data: copy.buffer,
        createdAt: typeof meta?.createdAt === 'number' ? meta.createdAt : now,
        updatedAt: typeof meta?.updatedAt === 'number' ? meta.updatedAt : now,
      });
    }

    return {
      kind: 'archive',
      rawDb,
      assets,
      annotations,
      hasSidecars: true,
      summary: {
        assetCount: assets.length,
        annotationPageCount: annotations.length,
      },
    };
  }

  // 2. 纯 JSON 备份（向后兼容 { app, data, annotations? } 或裸 CrystalDb）
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(bytes)) as unknown;
  } catch {
    throw new Error('备份文件既不是有效的 .lumir 归档，也不是合法 JSON');
  }
  const record =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  const rawDb = record && 'data' in record ? record.data : parsed;
  if (!rawDb || typeof rawDb !== 'object' || Array.isArray(rawDb)) {
    throw new Error('备份内容为空或格式不对');
  }
  const dbObj = rawDb as Record<string, unknown>;
  const looksLikeLumirDb =
    'cards' in dbObj ||
    'libraries' in dbObj ||
    'views' in dbObj ||
    'maps' in dbObj ||
    'schemaVersion' in dbObj;
  if (!looksLikeLumirDb) {
    throw new Error('该 JSON 文件不是有效的 Lumir 知识库备份');
  }
  const annotations = record && 'annotations' in record ? extractJsonAnnotations(record.annotations) : [];
  return {
    kind: 'json',
    rawDb,
    assets: [],
    annotations,
    hasSidecars: annotations.length > 0,
    summary: {
      assetCount: 0,
      annotationPageCount: annotations.length,
    },
  };
}
