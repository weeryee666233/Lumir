/**
 * Tauri 桌面端 MCP 实时桥接层。
 *
 * - 监听 Rust 后端派发的 `lumir://mcp-request` 事件，在活体 `AppProvider` 上执行工具/资源读取，
 *   再通过 `mcp_respond` 回传 JSON-RPC 结果；
 * - 向设置面板与状态栏提供状态查询、启停/端口/Token 配置、随机 Token 生成与调用日志读取。
 */

import { isTauriRuntime } from '@/lib/platform';
import { dispatchMcpRequest } from './executor';
import type {
  McpBridgeRequest,
  McpBridgeResponse,
  McpCallLog,
  McpConfig,
  McpHost,
  McpStatus,
} from './types';

export const DEFAULT_MCP_PORT = 14410;

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error('当前非 Tauri 桌面端环境，MCP 服务不可用');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export async function getMcpStatus(): Promise<McpStatus | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<McpStatus>('mcp_get_status');
}

export async function updateMcpConfig(config: McpConfig): Promise<McpStatus> {
  const status = await tauriInvoke<McpStatus>('mcp_update_config', { config });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('lumir:mcp-status-changed', { detail: status }));
  }
  return status;
}

export async function generateMcpToken(): Promise<string> {
  return tauriInvoke<string>('mcp_generate_token');
}

export async function getMcpLogs(): Promise<McpCallLog[]> {
  if (!isTauriRuntime()) return [];
  return tauriInvoke<McpCallLog[]>('mcp_get_logs');
}

export async function clearMcpLogs(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>('mcp_clear_logs');
}

export async function focusLumirWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>('mcp_focus_window');
}

/**
 * 启动前端 MCP 桥接监听。返回清理函数（组件卸载时取消监听并标记前端未就绪）。
 */
export function startMcpFrontendBridge(getHost: () => McpHost): () => void {
  if (!isTauriRuntime()) {
    return () => {};
  }

  let disposed = false;
  let unlistenReq: (() => void) | null = null;
  let unlistenLog: (() => void) | null = null;

  (async () => {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      if (disposed) return;

      unlistenReq = await listen<McpBridgeRequest>('lumir://mcp-request', async (event) => {
        const req = event.payload;
        if (!req || typeof req.requestId !== 'string') return;

        let response: McpBridgeResponse;
        try {
          const outcome = await dispatchMcpRequest(getHost(), req.method, req.params ?? {});
          response = {
            requestId: req.requestId,
            ok: outcome.ok,
            result: outcome.result,
            errorCode: outcome.errorCode,
            errorMessage: outcome.errorMessage,
            summary: outcome.summary,
          };
        } catch (err) {
          response = {
            requestId: req.requestId,
            ok: false,
            errorCode: -32603,
            errorMessage: err instanceof Error ? err.message : String(err),
          };
        }

        try {
          await tauriInvoke<boolean>('mcp_respond', { response });
        } catch (err) {
          console.warn('[lumir-mcp] 回传 MCP 响应失败：', err);
        }
      });

      unlistenLog = await listen('lumir://mcp-log-updated', () => {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('lumir:mcp-log-updated'));
        }
      });

      if (!disposed) {
        await tauriInvoke<void>('mcp_set_frontend_ready', { ready: true });
      }
    } catch (err) {
      console.warn('[lumir-mcp] 初始化 MCP 前端桥接失败：', err);
    }
  })();

  return () => {
    disposed = true;
    unlistenReq?.();
    unlistenLog?.();
    void tauriInvoke<void>('mcp_set_frontend_ready', { ready: false }).catch(() => {});
  };
}

/** 生成标准 Streamable HTTP MCP 客户端配置 JSON（适用于 Antigravity / Cursor / Claude Code 等）。 */
export function buildStreamableHttpConfigJson(endpoint: string, authToken: string): string {
  const token = authToken.trim();
  const serverEntry: Record<string, unknown> = {
    url: endpoint,
  };
  if (token) {
    serverEntry.headers = {
      Authorization: `Bearer ${token}`,
    };
  }
  return JSON.stringify(
    {
      mcpServers: {
        lumir: serverEntry,
      },
    },
    null,
    2,
  );
}
