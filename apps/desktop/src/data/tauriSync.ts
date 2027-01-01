/**
 * Tauri 2 桌面端原生云同步驱动（调用 Rust `webdav.rs` & `s3.rs`）。
 *
 * 协议类型与预设目录统一来自 `@lumir/sync/protocol`，桌面端不再重复定义配置模型。
 */

import { isTauriRuntime } from '@lumir/core/lib/platform';
import {
  DEFAULT_WEBDAV_CONFIG,
  SYNC_CONFIG_CHANGED_EVENT,
  type WebDavConfig,
  type WebDavConflictResolution,
  type WebDavSyncResult,
} from '@lumir/sync/protocol';
import { tauriInvoke } from './tauriInvoke';

export async function getWebDavConfig(): Promise<WebDavConfig> {
  if (!isTauriRuntime()) return { ...DEFAULT_WEBDAV_CONFIG };
  return tauriInvoke<WebDavConfig>('webdav_get_config');
}

export async function setWebDavConfig(config: WebDavConfig): Promise<WebDavConfig> {
  const saved = await tauriInvoke<WebDavConfig>('webdav_set_config', { config });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SYNC_CONFIG_CHANGED_EVENT));
  }
  return saved;
}

export async function testWebDavConnection(config: WebDavConfig): Promise<string> {
  return tauriInvoke<string>('webdav_test_connection', { config });
}

export async function syncWebDavNow(
  resolution?: WebDavConflictResolution,
  merged = false,
): Promise<WebDavSyncResult> {
  const inkResolution =
    resolution === 'ink_local' || resolution === 'ink_remote' ? resolution : null;
  return tauriInvoke<WebDavSyncResult>('webdav_sync_now', {
    resolution: merged ? 'merge_push' : inkResolution ? null : resolution ?? null,
    inkResolution,
  });
}
