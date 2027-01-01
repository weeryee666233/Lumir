/**
 * 平台无关同步 HTTP 传输契约、SSRF 防护、指数退避重试与 Gzip 编解码。
 *
 * 零 Capacitor / Tauri 依赖：默认使用标准 `fetch`，各平台壳层（如 Android Capacitor OkHttp）
 * 可通过 `registerDefaultSyncTransport()` 注入原生无 CORS 传输驱动，或在单次调用显式传入 `transport`。
 */

import { bytesToBase64, utf8Encode } from '@lumir/core/lib/lumirArchive';
import type { HttpRequest, HttpResponse, HttpTransport } from '@lumir/storage/ports';

export const MAX_WEBDAV_RESPONSE_BYTES = 160 * 1024 * 1024;
export const GZIP_DB_THRESHOLD_BYTES = 4096;
export const MAX_RETRY_ATTEMPTS = 3;

export type WebDavHttpRequest = HttpRequest;
export type WebDavHttpResponse = HttpResponse;
export type WebDavTransport = HttpTransport;

export interface RetryOptions {
  maxAttempts?: number;
  retryDelayMs?: (attempt: number, retryAfterHeader?: string | null) => number;
}

export function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function retryBackoffMs(attempt: number, retryAfterHeader?: string | null): number {
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader.trim());
    if (Number.isInteger(secs) && secs >= 0) {
      return Math.max(1, Math.min(5, secs)) * 1000;
    }
  }
  return attempt === 0 ? 400 : 1200;
}

export function getResponseHeader(
  headers: Record<string, string> | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return null;
}

export function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isNonRetryableLocalError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /安全限制|超过安全上限|地址格式无效|地址必须以|地址包含非法|缺少有效主机名|非法的/.test(msg);
}

export async function withRetry<T>(
  action: (
    attempt: number,
  ) => Promise<
    { done: true; value: T } | { done: false; retryAfter?: string | null; errorMessage: string }
  >,
  options?: RetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? MAX_RETRY_ATTEMPTS);
  const calcDelay = options?.retryDelayMs ?? retryBackoffMs;
  let lastErr = '请求失败';

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const outcome = await action(attempt);
      if (outcome.done) return outcome.value;
      lastErr = outcome.errorMessage;
      if (attempt + 1 >= maxAttempts) {
        throw new Error(lastErr);
      }
      await sleepMs(calcDelay(attempt, outcome.retryAfter));
    } catch (err) {
      if (isNonRetryableLocalError(err) || attempt + 1 >= maxAttempts) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      lastErr = err instanceof Error ? err.message : String(err);
      await sleepMs(calcDelay(attempt, null));
    }
  }
  throw new Error(lastErr);
}

// ---------------------------------------------------------------------------
// SSRF 防护与路径分段（与桌面端 webdav.rs 逐条一致）
// ---------------------------------------------------------------------------

function isBlockedIpv4(a: number, b: number): boolean {
  return a === 169 && b === 254;
}

function isBlockedIpv6Host(host: string): boolean {
  if (host === 'fd00:ec2::254') return true;
  if (/^fe[89ab][0-9a-f]?:/i.test(host)) return true;
  const mappedDotted = host.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (mappedDotted) {
    return isBlockedIpv4(Number(mappedDotted[1]), Number(mappedDotted[2]));
  }
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    return isBlockedIpv4((hi >> 8) & 0xff, hi & 0xff);
  }
  if (host.includes(':')) {
    const parts = host.split('::');
    if (parts.length <= 2) {
      const left = parts[0] ? parts[0].split(':') : [];
      const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
      const missing = 8 - (left.length + right.length);
      if (missing >= 0 && (parts.length === 2 || missing === 0)) {
        const segs = [...left, ...new Array<string>(missing).fill('0'), ...right].map((s) =>
          parseInt(s || '0', 16),
        );
        if (segs.length === 8 && segs.every((n) => Number.isFinite(n))) {
          if ((segs[0]! & 0xffc0) === 0xfe80) return true;
          if (
            segs[0] === 0xfd00 &&
            segs[1] === 0x0ec2 &&
            segs[2] === 0 &&
            segs[3] === 0 &&
            segs[4] === 0 &&
            segs[5] === 0 &&
            segs[6] === 0 &&
            segs[7] === 0x0254
          ) {
            return true;
          }
          if (
            segs[0] === 0 &&
            segs[1] === 0 &&
            segs[2] === 0 &&
            segs[3] === 0 &&
            segs[4] === 0 &&
            segs[5] === 0xffff
          ) {
            return isBlockedIpv4((segs[6]! >> 8) & 0xff, segs[6]! & 0xff);
          }
        }
      }
    }
  }
  return false;
}

export function validateRemoteUrl(raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('请先填写服务器地址');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('服务器地址包含非法控制字符');
  }
  const schemeSep = trimmed.indexOf('://');
  if (schemeSep < 0) {
    throw new Error('服务器地址必须以 https:// 或 http:// 开头');
  }
  const rest = trimmed.slice(schemeSep + 3);
  if (rest.startsWith('/') || rest.startsWith('\\')) {
    throw new Error('服务器地址缺少有效主机名');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('服务器地址格式无效，请检查是否以 https:// 或 http:// 开头');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('服务器地址必须以 https:// 或 http:// 开头');
  }
  const host = parsed.hostname
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  if (!host) {
    throw new Error('服务器地址缺少有效主机名');
  }
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'instance-data' ||
    host === '169.254.169.254' ||
    host === '169.254.170.2' ||
    host === 'fd00:ec2::254'
  ) {
    throw new Error('安全限制：禁止连接到云元数据地址');
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    if (isBlockedIpv4(Number(ipv4Match[1]), Number(ipv4Match[2]))) {
      throw new Error('安全限制：禁止连接到云元数据或链路本地地址');
    }
  } else if (isBlockedIpv6Host(host)) {
    throw new Error('安全限制：禁止连接到云元数据或链路本地地址');
  }
}

export function validateWebDavUrl(raw: string): void {
  try {
    validateRemoteUrl(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      msg
        .replace(/^请先填写服务器地址$/, '请先填写 WebDAV 服务器地址')
        .replace(/^服务器地址/, 'WebDAV 地址'),
    );
  }
}

export function parseRemoteDirSegments(raw: string): string[] {
  const effective = raw.trim() || 'LumirVault';
  const segs: string[] = [];
  for (const seg of effective.split('/').filter(Boolean)) {
    if (seg === '.' || seg === '..' || seg.includes('\\') || seg.includes('\0')) {
      throw new Error(`非法的远端目录路径：${raw}`);
    }
    segs.push(seg);
  }
  if (segs.length === 0) segs.push('LumirVault');
  return segs;
}

export function encodeUrlSegment(seg: string): string {
  const bytes = utf8Encode(seg);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    const ch = String.fromCharCode(b);
    if (/[a-zA-Z0-9\-_.~]/.test(ch)) {
      out += ch;
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export function joinWebDavUrl(base: string, segments: readonly string[]): string {
  let url = base.trim().replace(/\/+$/, '');
  for (const seg of segments) {
    const pieces = seg.trim().replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    for (const piece of pieces) {
      url += `/${encodeUrlSegment(piece)}`;
    }
  }
  return url;
}

export function basicAuthHeader(username: string, password: string): string {
  return `Basic ${bytesToBase64(utf8Encode(`${username}:${password}`))}`;
}

// ---------------------------------------------------------------------------
// 标准浏览器/Node fetch 传输层 + 可注册的原生默认传输层
// ---------------------------------------------------------------------------

async function readResponseBytesBounded(resp: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLengthHeader = resp.headers?.get?.('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error('远端响应体超过安全上限（160MB），已中止读取');
    }
  }
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error('远端响应体超过安全上限（160MB），已中止读取');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
  const ab = await resp.arrayBuffer();
  if (ab.byteLength > maxBytes) {
    throw new Error('远端响应体超过安全上限（160MB），已中止读取');
  }
  return new Uint8Array(ab);
}

export const fetchWebDavTransport: WebDavTransport = {
  async request(req: WebDavHttpRequest): Promise<WebDavHttpResponse> {
    validateRemoteUrl(req.url);
    try {
      let fetchBody: BodyInit | undefined;
      if (req.body) {
        const copy = new Uint8Array(req.body.byteLength);
        copy.set(req.body);
        fetchBody = copy.buffer;
      }
      const resp = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        ...(fetchBody !== undefined ? { body: fetchBody } : {}),
      });
      if (resp.url) {
        validateRemoteUrl(resp.url);
      }
      const headers: Record<string, string> = {};
      if (resp.headers && typeof resp.headers.forEach === 'function') {
        resp.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      }
      const bytes =
        req.method.toUpperCase() === 'HEAD'
          ? new Uint8Array(0)
          : await readResponseBytesBounded(resp, MAX_WEBDAV_RESPONSE_BYTES);
      return { status: resp.status, bytes, headers };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/安全限制|超过安全上限|服务器地址|WebDAV 地址/.test(msg)) {
        throw error;
      }
      if (/failed to fetch|networkerror|cors|load failed/i.test(msg)) {
        throw new Error(
          '浏览器跨域限制（CORS）或网络不可达：坚果云 / S3 等服务请使用 Lumir Android 客户端或桌面客户端同步，或在服务端开启 CORS。',
        );
      }
      throw new Error(`网络请求失败：${msg}`);
    }
  },
};

let registeredTransport: WebDavTransport | null = null;

/** 由端侧壳层（如 Mobile Capacitor OkHttp 插件）注入原生无 CORS 传输驱动。 */
export function registerDefaultSyncTransport(transport: WebDavTransport | null): void {
  registeredTransport = transport;
}

export function getDefaultSyncTransport(): WebDavTransport {
  return registeredTransport ?? fetchWebDavTransport;
}

// ---------------------------------------------------------------------------
// Gzip 压缩 / 解压（Web Streams CompressionStream / DecompressionStream）
// ---------------------------------------------------------------------------

export function canUseGzipCompression(): boolean {
  return typeof globalThis.CompressionStream === 'function';
}

export function canUseGzipDecompression(): boolean {
  return typeof globalThis.DecompressionStream === 'function';
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function readStreamBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  overflowMsg: string,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(overflowMsg);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array> {
  if (!canUseGzipCompression()) {
    throw new Error('当前运行环境不支持 CompressionStream(gzip)');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  });
  const compressedStream = input.pipeThrough(
    new CompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  return readStreamBounded(
    compressedStream,
    MAX_WEBDAV_RESPONSE_BYTES,
    '压缩同步快照体积超出安全上限',
  );
}

export async function gzipDecompress(
  bytes: Uint8Array,
  maxBytes = MAX_WEBDAV_RESPONSE_BYTES,
): Promise<Uint8Array> {
  if (!canUseGzipDecompression()) {
    throw new Error('当前运行环境不支持 DecompressionStream(gzip)，无法解压远端 db.json.gz');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(copy);
      controller.close();
    },
  });
  const decompressedStream = input.pipeThrough(
    new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  try {
    return await readStreamBounded(
      decompressedStream,
      maxBytes,
      '远端 gzip 快照解压体积超过安全上限（160MB），已中止读取',
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/超过安全上限/.test(msg)) throw err;
    throw new Error(`解压远端同步快照失败：${msg}`);
  }
}
