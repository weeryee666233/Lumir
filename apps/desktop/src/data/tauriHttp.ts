/**
 * Tauri 2 桌面端无 CORS 安全网络抓取驱动（实现 `@lumir/storage` `WebFetchPort`）。
 *
 * 与本地文件系统 Vault 彻底解耦：供网页剪藏与领域文献探索扩展调用。
 */

import { isTauriRuntime } from '@lumir/core/lib/platform';
import type { WebFetchPort, WebFetchRequest, WebFetchResponse } from '@lumir/storage/ports';
import { tauriInvoke } from './tauriInvoke';

export interface WebClipFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  html: string;
}

/** Tauri 桌面端安全抓取网页 HTML（Rust 后端已拦截内网/回环/元数据 SSRF 与 2 MB 体积限制）。 */
export async function webClipFetchUrl(url: string): Promise<WebClipFetchResult> {
  if (!isTauriRuntime()) {
    throw new Error(
      '当前为浏览器预览模式，请使用「粘贴 HTML / 正文」方式剪藏，或在桌面客户端中直接抓网址。',
    );
  }
  return tauriInvoke<WebClipFetchResult>('web_clip_fetch_url', { url });
}

export type WebResearchHttpResponse = WebFetchResponse;

/** Tauri 桌面端安全 HTTP 请求通道（供「领域文献探索」扩展绕过浏览器 CORS，内置 SSRF 与 2 MB 限流）。 */
export async function webResearchHttpRequest(req: WebFetchRequest): Promise<WebFetchResponse> {
  return tauriInvoke<WebFetchResponse>('web_research_http_request', {
    url: req.url,
    method: req.method ?? 'GET',
    headers: req.headers,
    body: req.body,
    timeoutMs: req.timeoutMs,
  });
}

export const tauriWebFetchPort: WebFetchPort = {
  fetchText: (req) => webResearchHttpRequest(req),
};
