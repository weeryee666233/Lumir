/**
 * 移动端 S3 客户端薄适配层（核心 SigV4 / XML / 重试 / Gzip 实现已下沉至 `@lumir/sync`）。
 * 自动注入 Capacitor 原生 OkHttp 传输驱动。
 */

export { capacitorWebDavTransport as defaultWebDavTransport } from './capacitorHttp';

export {
  GZIP_DB_THRESHOLD_BYTES,
  MAX_RETRY_ATTEMPTS,
  MAX_WEBDAV_RESPONSE_BYTES,
  canUseGzipCompression,
  canUseGzipDecompression,
  getResponseHeader,
  gzipCompress,
  gzipDecompress,
  isGzipBytes,
  isRetryableStatus,
  isSuccessStatus,
  parseRemoteDirSegments,
  retryBackoffMs,
  sleepMs,
  validateRemoteUrl,
  withRetry,
  type RetryOptions,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavTransport,
} from '@lumir/sync/http';

export {
  S3_PRESETS,
  type S3ClientConfig,
  type S3Preset,
} from '@lumir/sync/protocol';

export {
  awsUriEncode,
  buildCanonicalQueryString,
  buildS3ObjectKey,
  buildS3Target,
  bytesToHex,
  createS3Client,
  deriveSigningKey,
  effectiveS3Region,
  formatAmzTimestamps,
  hmacSha256,
  parseS3ListObjectsXml,
  parseS3PrefixSegments,
  s3DeleteObject,
  s3GetBytes,
  s3GetRemoteDb,
  s3HeadObject,
  s3ListObjects,
  s3PutBytes,
  s3PutRemoteDb,
  s3TestConnection,
  signAwsV4,
  validateS3Config,
  type MobileS3Client,
  type S3HeadResult,
  type S3ListObjectsResult,
  type S3ObjectEntry,
  type S3Target,
  type SignedV4Headers,
} from '@lumir/sync/s3';
