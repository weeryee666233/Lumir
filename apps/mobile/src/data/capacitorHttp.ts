/**
 * Capacitor 8 Android 原生无 CORS HTTP 传输层（驱动 `@lumir/sync`）。
 *
 * - Android 原生壳走 `LumirWebDav` OkHttp 插件（绕过 WebView CORS 限制，支持 300s 超时与 160MB 安全上限）；
 * - 浏览器预览与 Vitest 单测自动回落 `@lumir/sync/http` 的 `fetchWebDavTransport`。
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { base64ToBytes, bytesToBase64, utf8Encode } from '@lumir/core/lib/lumirArchive';
import {
  MAX_WEBDAV_RESPONSE_BYTES,
  fetchWebDavTransport,
  registerDefaultSyncTransport,
  validateRemoteUrl,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavTransport,
} from '@lumir/sync/http';

interface NativeWebDavPlugin {
  request(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    bodyBase64?: string;
    bodyText?: string;
    responseType?: 'base64' | 'text';
    timeoutMs?: number;
  }): Promise<{
    status: number;
    bodyBase64?: string;
    bodyText?: string;
    headers?: Record<string, string>;
  }>;
}

let cachedNativePlugin: NativeWebDavPlugin | null = null;
function getNativeWebDavPlugin(): NativeWebDavPlugin {
  if (!cachedNativePlugin) {
    cachedNativePlugin = registerPlugin<NativeWebDavPlugin>('LumirWebDav');
  }
  return cachedNativePlugin;
}

function isCapacitorNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export const capacitorWebDavTransport: WebDavTransport = {
  async request(req: WebDavHttpRequest): Promise<WebDavHttpResponse> {
    validateRemoteUrl(req.url);
    if (isCapacitorNative()) {
      const plugin = getNativeWebDavPlugin();
      const res = await plugin.request({
        url: req.url,
        method: req.method,
        headers: req.headers,
        ...(req.body ? { bodyBase64: bytesToBase64(req.body) } : {}),
        responseType: req.responseType === 'text' ? 'text' : 'base64',
        timeoutMs: req.timeoutMs ?? 300_000,
      });
      const bytes =
        req.responseType === 'text'
          ? utf8Encode(res.bodyText ?? '')
          : res.bodyBase64
            ? base64ToBytes(res.bodyBase64)
            : new Uint8Array(0);
      if (bytes.byteLength > MAX_WEBDAV_RESPONSE_BYTES) {
        throw new Error('远端响应体超过安全上限（160MB），已中止读取');
      }
      return { status: res.status, bytes, ...(res.headers ? { headers: res.headers } : {}) };
    }
    return fetchWebDavTransport.request(req);
  },
};

// 注册为移动端默认同步传输层，使 `@lumir/sync` 自动使用 Capacitor OkHttp 原生通道
registerDefaultSyncTransport(capacitorWebDavTransport);
