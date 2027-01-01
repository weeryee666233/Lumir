/**
 * 纯 TypeScript AWS Signature V4 S3 兼容对象存储客户端（零平台依赖）。
 *
 * 与桌面端 `src-tauri/src/s3.rs` 保持 100% 协议一致，兼容 R2 / OSS / COS / B2 / MinIO / AWS S3。
 */

import { sha256Hex, sha256HexSync, utf8Decode, utf8Encode } from '@lumir/core/lib/lumirArchive';
import {
  GZIP_DB_THRESHOLD_BYTES,
  canUseGzipCompression,
  getDefaultSyncTransport,
  getResponseHeader,
  gzipCompress,
  gzipDecompress,
  isGzipBytes,
  isRetryableStatus,
  isSuccessStatus,
  parseRemoteDirSegments,
  validateRemoteUrl,
  withRetry,
  type RetryOptions,
  type WebDavTransport,
} from './http';
import type { S3ClientConfig } from './protocol';

export interface S3Target {
  url: string;
  hostHeader: string;
  canonicalUri: string;
}

export interface SignedV4Headers {
  host: string;
  amzDate: string;
  payloadHash: string;
  authorization: string;
}

export interface S3ObjectEntry {
  key: string;
  size: number;
  etag?: string;
  lastModified?: string;
}

export interface S3ListObjectsResult {
  objects: S3ObjectEntry[];
  isTruncated: boolean;
  nextContinuationToken?: string;
}

export interface S3HeadResult {
  exists: boolean;
  status: number;
  headers?: Record<string, string>;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hmacSha256Sync(key: Uint8Array, data: Uint8Array): Uint8Array {
  const BLOCK_SIZE = 64;
  const padded = new Uint8Array(BLOCK_SIZE);
  if (key.length > BLOCK_SIZE) {
    padded.set(hexToBytes(sha256HexSync(key)));
  } else {
    padded.set(key);
  }
  const ipad = new Uint8Array(BLOCK_SIZE);
  const opad = new Uint8Array(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    ipad[i] = padded[i]! ^ 0x36;
    opad[i] = padded[i]! ^ 0x5c;
  }
  const innerInput = new Uint8Array(BLOCK_SIZE + data.length);
  innerInput.set(ipad, 0);
  innerInput.set(data, BLOCK_SIZE);
  const innerHash = hexToBytes(sha256HexSync(innerInput));

  const outerInput = new Uint8Array(BLOCK_SIZE + innerHash.length);
  outerInput.set(opad, 0);
  outerInput.set(innerHash, BLOCK_SIZE);
  return hexToBytes(sha256HexSync(outerInput));
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (
    typeof globalThis.crypto?.subtle?.importKey === 'function' &&
    typeof globalThis.crypto?.subtle?.sign === 'function'
  ) {
    try {
      const keyCopy = new Uint8Array(key.byteLength);
      keyCopy.set(key);
      const dataCopy = new Uint8Array(data.byteLength);
      dataCopy.set(data);
      const cryptoKey = await globalThis.crypto.subtle.importKey(
        'raw',
        keyCopy.buffer,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, dataCopy.buffer);
      return new Uint8Array(sig);
    } catch {
      // 回落纯 JS HMAC-SHA256
    }
  }
  return hmacSha256Sync(key, data);
}

/** Unix 秒 → (YYYYMMDD, YYYYMMDDTHHMMSSZ)，与 Rust `s3::format_amz_timestamps` 逐字符一致。 */
export function formatAmzTimestamps(unixSecs: number): { dateStamp: string; amzDate: string } {
  const safeSecs = Math.max(0, Math.floor(unixSecs));
  const d = new Date(safeSecs * 1000);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = String(d.getUTCHours()).padStart(2, '0');
  const minute = String(d.getUTCMinutes()).padStart(2, '0');
  const second = String(d.getUTCSeconds()).padStart(2, '0');
  const dateStamp = `${year}${month}${day}`;
  const amzDate = `${dateStamp}T${hour}${minute}${second}Z`;
  return { dateStamp, amzDate };
}

function currentUnixSecs(): number {
  return Math.floor(Date.now() / 1000);
}

export function awsUriEncode(input: string, encodeSlash: boolean): string {
  const bytes = utf8Encode(input);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    const ch = String.fromCharCode(b);
    if (/[A-Za-z0-9\-_.~]/.test(ch) || (!encodeSlash && ch === '/')) {
      out += ch;
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export function buildCanonicalQueryString(
  params: Record<string, string | number | undefined>,
): string {
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    pairs.push([awsUriEncode(k, true), awsUriEncode(String(v), true)]);
  }
  pairs.sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0,
  );
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

export function effectiveS3Region(raw: string): string {
  const trimmed = raw.trim();
  return trimmed || 'us-east-1';
}

export function parseS3PrefixSegments(raw: string): string[] {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return [];
  return parseRemoteDirSegments(trimmed);
}

export function validateS3Config(cfg: S3ClientConfig): void {
  validateRemoteUrl(cfg.endpoint);

  const bucket = cfg.bucket.trim();
  if (bucket.length < 3 || bucket.length > 63) {
    throw new Error('S3 存储桶名称长度需在 3–63 个字符之间');
  }
  if (
    bucket.startsWith('.') ||
    bucket.endsWith('.') ||
    bucket.startsWith('-') ||
    bucket.endsWith('-') ||
    bucket.includes('..') ||
    bucket.includes('/') ||
    bucket.includes('\\') ||
    !/^[a-z0-9.-]+$/.test(bucket)
  ) {
    throw new Error('S3 存储桶名称仅允许小写字母、数字、连字符 (-) 和点号 (.)');
  }

  if (!cfg.accessKeyId.trim()) {
    throw new Error('请填写 S3 Access Key ID');
  }
  if (!cfg.secretAccessKey.trim()) {
    throw new Error('请填写 S3 Secret Access Key');
  }

  const region = effectiveS3Region(cfg.region);
  if (!/^[a-zA-Z0-9-]+$/.test(region)) {
    throw new Error(`非法的 S3 Region：${region}`);
  }

  parseS3PrefixSegments(cfg.prefix);
}

export function buildS3ObjectKey(cfg: S3ClientConfig, relSegments: readonly string[]): string {
  const parts = parseS3PrefixSegments(cfg.prefix);
  for (const seg of relSegments) {
    const pieces = seg.trim().replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    for (const piece of pieces) {
      if (piece === '.' || piece === '..' || piece.includes('\\') || piece.includes('\0')) {
        throw new Error(`非法的 S3 对象路径：${seg}`);
      }
      parts.push(piece);
    }
  }
  return parts.join('/');
}

export function buildS3Target(cfg: S3ClientConfig, objectKey?: string | null): S3Target {
  let parsed: URL;
  try {
    parsed = new URL(cfg.endpoint.trim());
  } catch {
    throw new Error('S3 Endpoint 地址格式无效，请检查是否以 https:// 或 http:// 开头');
  }
  const scheme = parsed.protocol.replace(/:$/, '');
  const rawHost = parsed.hostname;
  if (!rawHost) {
    throw new Error('S3 Endpoint 缺少有效主机名');
  }

  const port = parsed.port;
  const portSuffix =
    port && !((scheme === 'http' && port === '80') || (scheme === 'https' && port === '443'))
      ? `:${port}`
      : '';

  const bucket = cfg.bucket.trim();
  const cleanedKey = objectKey?.trim().replace(/^\/+/, '') || '';

  let hostHeader: string;
  let canonicalUri: string;

  if (cfg.forcePathStyle) {
    const basePath = parsed.pathname.replace(/\/+$/, '');
    const encodedBucket = awsUriEncode(bucket, true);
    if (cleanedKey) {
      const encodedKey = awsUriEncode(cleanedKey, false);
      canonicalUri = basePath
        ? `${basePath}/${encodedBucket}/${encodedKey}`
        : `/${encodedBucket}/${encodedKey}`;
    } else {
      canonicalUri = basePath ? `${basePath}/${encodedBucket}` : `/${encodedBucket}`;
    }
    hostHeader = `${rawHost}${portSuffix}`;
  } else {
    const bucketPrefix = `${bucket.toLowerCase()}.`;
    const vhHost = rawHost.toLowerCase().startsWith(bucketPrefix)
      ? rawHost
      : `${bucket}.${rawHost}`;
    canonicalUri = cleanedKey ? `/${awsUriEncode(cleanedKey, false)}` : '/';
    hostHeader = `${vhHost}${portSuffix}`;
  }

  const url = `${scheme}://${hostHeader}${canonicalUri}`;
  return { url, hostHeader, canonicalUri };
}

export async function deriveSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service = 's3',
): Promise<Uint8Array> {
  const kSecret = utf8Encode(`AWS4${secretKey}`);
  const kDate = await hmacSha256(kSecret, utf8Encode(dateStamp));
  const kRegion = await hmacSha256(kDate, utf8Encode(region));
  const kService = await hmacSha256(kRegion, utf8Encode(service));
  return hmacSha256(kService, utf8Encode('aws4_request'));
}

export interface SignAwsV4Params {
  method: string;
  canonicalUri: string;
  canonicalQuery?: string;
  hostHeader: string;
  payload?: Uint8Array;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  unixSecs?: number;
  service?: string;
}

export async function signAwsV4(params: SignAwsV4Params): Promise<SignedV4Headers> {
  const method = params.method.toUpperCase();
  const canonicalQuery = params.canonicalQuery ?? '';
  const payload = params.payload ?? new Uint8Array(0);
  const service = params.service ?? 's3';
  const { dateStamp, amzDate } = formatAmzTimestamps(params.unixSecs ?? currentUnixSecs());
  const payloadHash = await sha256Hex(payload);

  const canonicalHeaders = `host:${params.hostHeader}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    params.canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const canonicalRequestHash = await sha256Hex(utf8Encode(canonicalRequest));
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${canonicalRequestHash}`;

  const signingKey = await deriveSigningKey(
    params.secretAccessKey,
    dateStamp,
    params.region,
    service,
  );
  const signature = bytesToHex(await hmacSha256(signingKey, utf8Encode(stringToSign)));

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    host: params.hostHeader,
    amzDate,
    payloadHash,
    authorization,
  };
}

function buildS3Headers(
  signed: SignedV4Headers,
  extra?: Record<string, string>,
): Record<string, string> {
  return {
    Host: signed.host,
    'x-amz-date': signed.amzDate,
    'x-amz-content-sha256': signed.payloadHash,
    Authorization: signed.authorization,
    ...(extra ?? {}),
  };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractXmlTag(block: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1]!.trim()) : undefined;
}

export function parseS3ListObjectsXml(xml: string): S3ListObjectsResult {
  const objects: S3ObjectEntry[] = [];
  const contentsRe = /<Contents(?:\s[^>]*)?>([\s\S]*?)<\/Contents>/gi;
  let match: RegExpExecArray | null;
  while ((match = contentsRe.exec(xml)) !== null) {
    const block = match[1]!;
    const key = extractXmlTag(block, 'Key');
    if (!key) continue;
    const sizeRaw = extractXmlTag(block, 'Size');
    const size = sizeRaw !== undefined && Number.isFinite(Number(sizeRaw)) ? Number(sizeRaw) : 0;
    const etag = extractXmlTag(block, 'ETag');
    const lastModified = extractXmlTag(block, 'LastModified');
    objects.push({
      key,
      size,
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
    });
  }
  const truncatedRaw = extractXmlTag(xml, 'IsTruncated');
  const isTruncated = truncatedRaw?.toLowerCase() === 'true';
  const nextContinuationToken = extractXmlTag(xml, 'NextContinuationToken');
  return {
    objects,
    isTruncated,
    ...(nextContinuationToken ? { nextContinuationToken } : {}),
  };
}

export async function s3TestConnection(
  cfg: S3ClientConfig,
  transport: WebDavTransport = getDefaultSyncTransport(),
): Promise<string> {
  validateS3Config(cfg);
  const target = buildS3Target(cfg, null);
  const query = buildCanonicalQueryString({ 'list-type': 2, 'max-keys': 1 });
  const url = `${target.url}?${query}`;
  const region = effectiveS3Region(cfg.region);
  const signed = await signAwsV4({
    method: 'GET',
    canonicalUri: target.canonicalUri,
    canonicalQuery: query,
    hostHeader: target.hostHeader,
    region,
    accessKeyId: cfg.accessKeyId.trim(),
    secretAccessKey: cfg.secretAccessKey.trim(),
  });

  const resp = await transport.request({
    url,
    method: 'GET',
    headers: buildS3Headers(signed),
    responseType: 'text',
  });

  if (isSuccessStatus(resp.status)) {
    const prefixSegs = parseS3PrefixSegments(cfg.prefix);
    const prefixDisplay = prefixSegs.length === 0 ? '根目录' : `/${prefixSegs.join('/')}`;
    return `连接成功，S3 存储桶 ${cfg.bucket.trim()} 已就绪（前缀 ${prefixDisplay}）`;
  }
  if (resp.status === 401 || resp.status === 403) {
    throw new Error('认证或权限失败：请检查 Access Key ID / Secret Access Key、Region 或存储桶读写权限');
  }
  if (resp.status === 404) {
    throw new Error('未找到目标存储桶：请检查 Bucket 名称、Endpoint 或尝试切换 Path-Style 模式');
  }
  if (resp.status === 301 || resp.status === 400) {
    throw new Error(
      `请求被拒绝（HTTP ${resp.status}）：请检查 Endpoint、Region 以及是否需要开启/关闭 Path-Style 模式`,
    );
  }
  throw new Error(`S3 服务器返回异常状态：HTTP ${resp.status}`);
}

export async function s3GetBytes(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): Promise<Uint8Array | null> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  return withRetry<Uint8Array | null>(async () => {
    const signed = await signAwsV4({
      method: 'GET',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'GET',
      headers: buildS3Headers(signed),
      responseType: 'bytes',
    });
    if (resp.status === 404) return { done: true, value: null };
    if (isSuccessStatus(resp.status)) return { done: true, value: resp.bytes };
    const errMsg = `S3 拉取对象失败 (${key})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

export async function s3PutBytes(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  bytes: Uint8Array,
  contentType: string,
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): Promise<void> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  await withRetry<void>(async () => {
    const signed = await signAwsV4({
      method: 'PUT',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      payload: bytes,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'PUT',
      headers: buildS3Headers(signed, { 'Content-Type': contentType }),
      body: bytes,
      responseType: 'text',
    });
    if (isSuccessStatus(resp.status)) return { done: true, value: undefined };
    const errMsg = `S3 上传对象失败 (${key})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

export async function s3DeleteObject(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): Promise<boolean> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  return withRetry<boolean>(async () => {
    const signed = await signAwsV4({
      method: 'DELETE',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'DELETE',
      headers: buildS3Headers(signed),
      responseType: 'text',
    });
    if (resp.status === 404) return { done: true, value: false };
    if (isSuccessStatus(resp.status)) return { done: true, value: true };
    const errMsg = `S3 删除对象失败 (${key})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

export async function s3HeadObject(
  cfg: S3ClientConfig,
  relSegments: readonly string[],
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): Promise<S3HeadResult> {
  validateS3Config(cfg);
  const key = buildS3ObjectKey(cfg, relSegments);
  const target = buildS3Target(cfg, key);
  const region = effectiveS3Region(cfg.region);

  return withRetry<S3HeadResult>(async () => {
    const signed = await signAwsV4({
      method: 'HEAD',
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url: target.url,
      method: 'HEAD',
      headers: buildS3Headers(signed),
      responseType: 'text',
    });
    if (resp.status === 404) {
      return { done: true, value: { exists: false, status: 404, headers: resp.headers } };
    }
    if (isSuccessStatus(resp.status)) {
      return { done: true, value: { exists: true, status: resp.status, headers: resp.headers } };
    }
    const errMsg = `S3 检查对象状态失败 (${key})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

export async function s3ListObjects(
  cfg: S3ClientConfig,
  relPrefixSegments: readonly string[] = [],
  options?: { maxKeys?: number; continuationToken?: string },
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): Promise<S3ListObjectsResult> {
  validateS3Config(cfg);
  const target = buildS3Target(cfg, null);
  const fullPrefix = buildS3ObjectKey(cfg, relPrefixSegments);
  const query = buildCanonicalQueryString({
    'continuation-token': options?.continuationToken,
    'list-type': 2,
    'max-keys': options?.maxKeys ?? 1000,
    prefix: fullPrefix || undefined,
  });
  const url = `${target.url}?${query}`;
  const region = effectiveS3Region(cfg.region);

  return withRetry<S3ListObjectsResult>(async () => {
    const signed = await signAwsV4({
      method: 'GET',
      canonicalUri: target.canonicalUri,
      canonicalQuery: query,
      hostHeader: target.hostHeader,
      region,
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
    });
    const resp = await transport.request({
      url,
      method: 'GET',
      headers: buildS3Headers(signed),
      responseType: 'text',
    });
    if (isSuccessStatus(resp.status)) {
      return { done: true, value: parseS3ListObjectsXml(utf8Decode(resp.bytes)) };
    }
    const errMsg = `S3 列举对象失败 (${cfg.bucket.trim()})：HTTP ${resp.status}`;
    if (!isRetryableStatus(resp.status)) throw new Error(errMsg);
    return {
      done: false,
      retryAfter: getResponseHeader(resp.headers, 'retry-after'),
      errorMessage: errMsg,
    };
  }, retryOptions);
}

export async function s3GetRemoteDb(
  cfg: S3ClientConfig,
  preferCompressed: boolean,
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): Promise<Uint8Array | null> {
  if (preferCompressed) {
    const gzBytes = await s3GetBytes(cfg, ['.lumir', 'db.json.gz'], transport, retryOptions);
    if (gzBytes) {
      return isGzipBytes(gzBytes) ? gzipDecompress(gzBytes) : gzBytes;
    }
  }
  const plainBytes = await s3GetBytes(cfg, ['.lumir', 'db.json'], transport, retryOptions);
  if (plainBytes && isGzipBytes(plainBytes)) {
    return gzipDecompress(plainBytes);
  }
  return plainBytes;
}

export async function s3PutRemoteDb(
  cfg: S3ClientConfig,
  dbBytes: Uint8Array,
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): Promise<{ compressed: boolean }> {
  if (dbBytes.byteLength >= GZIP_DB_THRESHOLD_BYTES && canUseGzipCompression()) {
    const compressed = await gzipCompress(dbBytes);
    await s3PutBytes(
      cfg,
      ['.lumir', 'db.json.gz'],
      compressed,
      'application/gzip',
      transport,
      retryOptions,
    );
    return { compressed: true };
  }
  await s3PutBytes(
    cfg,
    ['.lumir', 'db.json'],
    dbBytes,
    'application/json',
    transport,
    retryOptions,
  );
  return { compressed: false };
}

export interface RemoteS3Client {
  readonly config: S3ClientConfig;
  testConnection(): Promise<string>;
  getBytes(relSegments: readonly string[]): Promise<Uint8Array | null>;
  putBytes(relSegments: readonly string[], bytes: Uint8Array, contentType: string): Promise<void>;
  deleteObject(relSegments: readonly string[]): Promise<boolean>;
  headObject(relSegments: readonly string[]): Promise<S3HeadResult>;
  listObjects(
    relPrefixSegments?: readonly string[],
    options?: { maxKeys?: number; continuationToken?: string },
  ): Promise<S3ListObjectsResult>;
  getRemoteDb(preferCompressed: boolean): Promise<Uint8Array | null>;
  putRemoteDb(dbBytes: Uint8Array): Promise<{ compressed: boolean }>;
}

export type MobileS3Client = RemoteS3Client;

export function createS3Client(
  cfg: S3ClientConfig,
  transport: WebDavTransport = getDefaultSyncTransport(),
  retryOptions?: RetryOptions,
): RemoteS3Client {
  return {
    config: cfg,
    testConnection: () => s3TestConnection(cfg, transport),
    getBytes: (relSegments) => s3GetBytes(cfg, relSegments, transport, retryOptions),
    putBytes: (relSegments, bytes, contentType) =>
      s3PutBytes(cfg, relSegments, bytes, contentType, transport, retryOptions),
    deleteObject: (relSegments) => s3DeleteObject(cfg, relSegments, transport, retryOptions),
    headObject: (relSegments) => s3HeadObject(cfg, relSegments, transport, retryOptions),
    listObjects: (relPrefixSegments, options) =>
      s3ListObjects(cfg, relPrefixSegments, options, transport, retryOptions),
    getRemoteDb: (preferCompressed) => s3GetRemoteDb(cfg, preferCompressed, transport, retryOptions),
    putRemoteDb: (dbBytes) => s3PutRemoteDb(cfg, dbBytes, transport, retryOptions),
  };
}
