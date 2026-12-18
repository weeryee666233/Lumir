/**
 * MCP 外部智能体操控面板（设置 -> MCP 外部操控）。
 *
 * 在 Tauri 桌面端提供内置 Streamable HTTP MCP 服务控制：
 * - 一键开关与端口配置（仅监听 127.0.0.1，拒绝跨站 Origin 防 DNS 重绑定）
 * - 可选 Bearer Token 访问鉴权与随机密钥生成
 * - 一键复制 Antigravity / Cursor / Claude Code 的 mcp_config.json 配置片段
 * - 实时工具目录预览与最近调用审计日志
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, Input, cn } from '@/components/ui';
import { writeClipboard } from '@/lib/clipboard';
import { isTauriRuntime } from '@/lib/platform';
import {
  DEFAULT_MCP_PORT,
  buildStreamableHttpConfigJson,
  clearMcpLogs,
  generateMcpToken,
  getMcpLogs,
  getMcpStatus,
  updateMcpConfig,
} from '@/mcp/bridge';
import { MCP_TOOLS } from '@/mcp/tools';
import type { McpCallLog, McpStatus } from '@/mcp/types';

function formatLogTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function McpSettingsPanel() {
  const { actions } = useApp();
  const tauri = isTauriRuntime();

  const [status, setStatus] = useState<McpStatus | null>(null);
  const [portInput, setPortInput] = useState(String(DEFAULT_MCP_PORT));
  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [logs, setLogs] = useState<McpCallLog[]>([]);
  const [showTools, setShowTools] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    if (!tauri) return;
    try {
      const [nextStatus, nextLogs] = await Promise.all([getMcpStatus(), getMcpLogs()]);
      if (nextStatus) {
        setStatus(nextStatus);
        setPortInput(String(nextStatus.port));
        setTokenInput(nextStatus.authToken);
      }
      setLogs(nextLogs);
    } catch {
      // 忽略首次读取失败
    }
  }, [tauri]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!tauri) return;
    const onLogUpdate = () => {
      void Promise.all([getMcpStatus(), getMcpLogs()])
        .then(([s, l]) => {
          if (s) setStatus(s);
          setLogs(l);
        })
        .catch(() => {});
    };
    window.addEventListener('lumir:mcp-log-updated', onLogUpdate);
    return () => window.removeEventListener('lumir:mcp-log-updated', onLogUpdate);
  }, [tauri]);

  const endpoint = status?.endpoint ?? `http://127.0.0.1:${portInput || DEFAULT_MCP_PORT}/mcp`;
  const effectiveToken = status?.authToken ?? tokenInput;

  const clientConfigJson = useMemo(
    () => buildStreamableHttpConfigJson(endpoint, effectiveToken),
    [endpoint, effectiveToken],
  );

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await writeClipboard(text);
      setCopiedKey(key);
      actions.showToast(`已复制${label}`);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      actions.reportError(`复制${label}失败`);
    }
  };

  const applyConfig = async (next: { enabled: boolean; port: number; authToken: string }) => {
    if (!tauri || saving) return;
    setSaving(true);
    try {
      const updated = await updateMcpConfig(next);
      setStatus(updated);
      setPortInput(String(updated.port));
      setTokenInput(updated.authToken);
      actions.showToast(
        updated.running
          ? `MCP 服务已运行在 ${updated.endpoint}`
          : 'MCP 服务已停止',
      );
    } catch (err) {
      actions.reportError(`更新 MCP 配置失败：${err instanceof Error ? err.message : String(err)}`);
      const latest = await getMcpStatus().catch(() => null);
      if (latest) setStatus(latest);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = () => {
    const parsedPort = Number.parseInt(portInput, 10);
    const port = Number.isFinite(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
      ? parsedPort
      : status?.port ?? DEFAULT_MCP_PORT;
    void applyConfig({
      enabled: !(status?.enabled ?? false),
      port,
      authToken: tokenInput.trim(),
    });
  };

  const handleSaveSettings = () => {
    const parsedPort = Number.parseInt(portInput, 10);
    if (!Number.isFinite(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      actions.reportError('端口号必须在 1024–65535 之间');
      return;
    }
    void applyConfig({
      enabled: status?.enabled ?? true,
      port: parsedPort,
      authToken: tokenInput.trim(),
    });
  };

  const handleGenerateToken = async () => {
    if (!tauri) return;
    try {
      const nextToken = await generateMcpToken();
      setTokenInput(nextToken);
      setShowToken(true);
    } catch (err) {
      actions.reportError(`生成 Token 失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleClearLogs = async () => {
    if (!tauri) return;
    await clearMcpLogs();
    setLogs([]);
  };

  return (
    <div className="space-y-4">
      {/* 顶部总览与开关 */}
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Icon name="plug" className="h-4 w-4 text-accent-600" />
              <h3 className="text-[13.5px] font-semibold text-ink-950">
                内置 MCP 服务（Model Context Protocol）
              </h3>
              {tauri ? (
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                    status?.running
                      ? 'bg-jade-50 text-jade-700 ring-1 ring-jade-200/80'
                      : status?.lastError
                        ? 'bg-rose-50 text-rose-600 ring-1 ring-rose-200/80'
                        : 'bg-black/[0.05] text-ink-500',
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      status?.running
                        ? 'bg-jade-500'
                        : status?.lastError
                          ? 'bg-rose-500'
                          : 'bg-ink-400',
                    )}
                  />
                  {status?.running ? '运行中' : status?.lastError ? '启动异常' : '已停止'}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-ink-500">
              允许 Antigravity、Cursor、Claude Code 等支持 MCP 的外部 AI 智能体直接操控当前运行的 Lumir：检索与读写笔记、整理知识库、搭建白板与思维导图、管理看板待办以及控制界面跳转。所有写入均支持{' '}
              <code className="rounded bg-paper-deep px-1">Ctrl/⌘+Z</code> 一键撤销。
            </p>
          </div>

          {tauri ? (
            <button
              type="button"
              role="switch"
              aria-checked={status?.enabled ?? false}
              disabled={saving}
              onClick={handleToggleEnabled}
              className={cn(
                'press relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50',
                status?.enabled ? 'bg-accent-600' : 'bg-ink-200',
              )}
            >
              <span
                className={cn(
                  'inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition-transform',
                  status?.enabled ? 'translate-x-5.5' : 'translate-x-1',
                )}
              />
            </button>
          ) : null}
        </div>

        {!tauri ? (
          <div className="mt-3 rounded-lg border border-line-soft bg-paper/70 px-3 py-2.5 text-[11.5px] text-ink-500">
            当前处于纯浏览器预览模式，内置本地 MCP HTTP 服务仅在 <strong>Lumir 桌面端（Tauri）</strong> 中运行。请使用{' '}
            <code className="rounded bg-paper-deep px-1">npm run tauri:dev</code> 或桌面安装包启动后开启。
          </div>
        ) : (
          <>
            {status?.lastError ? (
              <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-[11.5px] text-rose-700">
                {status.lastError}
              </div>
            ) : null}

            {/* 端点地址 + 实时指标 */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-soft bg-paper/65 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-[10.5px] text-ink-400">Streamable HTTP 端点（仅限本机回环 127.0.0.1）</p>
                <p className="mt-0.5 truncate font-mono text-[12px] font-medium text-ink-900">
                  {endpoint}
                </p>
              </div>
              <Button
                variant="outline"
                size="xs"
                onClick={() => void copyText('endpoint', endpoint, ' MCP 端点地址')}
              >
                <Icon name={copiedKey === 'endpoint' ? 'check' : 'copy'} className="h-3.5 w-3.5" />
                {copiedKey === 'endpoint' ? '已复制' : '复制地址'}
              </Button>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-line-soft bg-paper/50 px-3 py-2">
                <p className="text-[10.5px] text-ink-400">可用工具</p>
                <p className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums text-ink-900">
                  {MCP_TOOLS.length}
                </p>
              </div>
              <div className="rounded-lg border border-line-soft bg-paper/50 px-3 py-2">
                <p className="text-[10.5px] text-ink-400">活跃会话</p>
                <p className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums text-ink-900">
                  {status?.activeSessions ?? 0}
                </p>
              </div>
              <div className="rounded-lg border border-line-soft bg-paper/50 px-3 py-2">
                <p className="text-[10.5px] text-ink-400">累计调用</p>
                <p className="mt-0.5 font-mono text-[15px] font-semibold tabular-nums text-jade-700">
                  {status?.totalCalls ?? 0}
                </p>
              </div>
            </div>

            {/* 端口与安全令牌配置 */}
            <div className="mt-4 space-y-3 border-t border-line-soft pt-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[140px_1fr]">
                <label className="block">
                  <span className="mb-1 block text-[11.5px] font-medium text-ink-700">监听端口</span>
                  <Input
                    type="number"
                    min={1024}
                    max={65535}
                    value={portInput}
                    onChange={(e) => setPortInput(e.target.value)}
                    className="font-mono text-[12.5px]"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 flex items-center justify-between text-[11.5px] font-medium text-ink-700">
                    <span>Bearer 访问密钥（可选，留空则本机免密直连）</span>
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      className="text-[11px] font-normal text-accent-600 hover:underline"
                    >
                      {showToken ? '隐藏' : '显示'}
                    </button>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Input
                      type={showToken ? 'text' : 'password'}
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="留空 = 本机免密；填值则需 Authorization: Bearer"
                      className="min-w-0 flex-1 font-mono text-[12px]"
                    />
                    <Button variant="outline" size="xs" onClick={() => void handleGenerateToken()}>
                      随机生成
                    </Button>
                    {tokenInput ? (
                      <Button variant="ghost" size="xs" onClick={() => setTokenInput('')}>
                        清空
                      </Button>
                    ) : null}
                  </div>
                </label>
              </div>

              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-ink-400">
                  安全防护：强制仅绑定 127.0.0.1，并自动拦截来自外部网页的跨站 Origin 与非法 Host 请求。
                </p>
                <Button variant="solid" size="xs" disabled={saving} onClick={handleSaveSettings}>
                  {saving ? '应用中…' : '保存并重启服务'}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* 客户端一键配置 */}
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-semibold text-ink-950">接入 Antigravity / Cursor / Claude Code</h3>
            <p className="mt-0.5 text-[11.5px] text-ink-500">
              将以下配置添加到 <code className="rounded bg-paper-deep px-1">~/.gemini/config/mcp_config.json</code>（或其他支持 Streamable HTTP 的 MCP 客户端）即可直接操控 Lumir：
            </p>
          </div>
          <Button
            variant="outline"
            size="xs"
            onClick={() => void copyText('config', clientConfigJson, ' mcp_config.json 配置')}
          >
            <Icon name={copiedKey === 'config' ? 'check' : 'copy'} className="h-3.5 w-3.5" />
            {copiedKey === 'config' ? '已复制' : '复制 JSON'}
          </Button>
        </div>

        <pre className="mt-2.5 overflow-x-auto rounded-lg border border-line-soft bg-paper/80 p-3 font-mono text-[11.5px] leading-relaxed text-ink-800 select-all">
          {clientConfigJson}
        </pre>

        <p className="mt-2 text-[11px] text-ink-400">
          如果你的客户端仅支持 Stdio 模式，也可以通过仓库内置零依赖桥接脚本{' '}
          <code className="rounded bg-paper-deep px-1">node scripts/lumir-mcp-stdio.mjs</code> 转发到同一端点。
        </p>
      </div>

      {/* 工具能力目录 */}
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-semibold text-ink-950">
              已暴露 MCP 工具（{MCP_TOOLS.length} 项）
            </h3>
            <p className="mt-0.5 text-[11.5px] text-ink-500">
              覆盖卡片读写、BM25 全文检索、双链反链、主库与文件夹、白板/导图/看板原子编排、拼装成文及实时 UI 导航控制。
            </p>
          </div>
          <Button variant="outline" size="xs" onClick={() => setShowTools((v) => !v)}>
            {showTools ? '收起列表' : '查看全部'}
          </Button>
        </div>

        {showTools ? (
          <div className="mt-3 max-h-56 space-y-1.5 overflow-y-auto pr-1">
            {MCP_TOOLS.map((tool) => (
              <div
                key={tool.name}
                className="rounded-lg border border-line-soft bg-paper/55 px-2.5 py-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-[11.5px] font-semibold text-ink-900">
                    {tool.name}
                  </code>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px]',
                      tool.annotations?.readOnlyHint
                        ? 'bg-jade-50 text-jade-700'
                        : tool.annotations?.destructiveHint
                          ? 'bg-rose-50 text-rose-600'
                          : 'bg-accent-50 text-accent-700',
                    )}
                  >
                    {tool.annotations?.readOnlyHint
                      ? '只读'
                      : tool.annotations?.destructiveHint
                        ? '可逆删除'
                        : '写入 / 控制'}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-ink-500">{tool.description}</p>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* 最近调用审计日志 */}
      {tauri ? (
        <div className="rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[13px] font-semibold text-ink-950">最近外部操控记录</h3>
              <p className="mt-0.5 text-[11.5px] text-ink-500">
                实时追踪外部 AI 对 Lumir 的每一次工具调用与耗时（最多保留最近 60 条）。
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <Button variant="ghost" size="xs" onClick={() => void refreshAll()}>
                刷新
              </Button>
              {logs.length > 0 ? (
                <Button variant="outline" size="xs" onClick={() => void handleClearLogs()}>
                  清空
                </Button>
              ) : null}
            </div>
          </div>

          {logs.length === 0 ? (
            <div className="mt-3 rounded-lg border border-dashed border-line bg-paper/45 px-3 py-5 text-center text-[11.5px] text-ink-400">
              暂无外部调用记录。将上方 JSON 配置接入 AI 客户端后，每次操控都会实时显示在这里。
            </div>
          ) : (
            <div className="mt-3 max-h-56 divide-y divide-line-soft overflow-y-auto rounded-lg border border-line-soft bg-paper/45">
              {logs.map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[11.5px]">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          entry.ok ? 'bg-jade-500' : 'bg-rose-500',
                        )}
                      />
                      <code className="truncate font-mono text-[11px] font-medium text-ink-900">
                        {entry.toolName ?? entry.method}
                      </code>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-ink-500">{entry.summary}</p>
                  </div>
                  <div className="shrink-0 text-right font-mono text-[10.5px] text-ink-400">
                    <div>{formatLogTime(entry.timestamp)}</div>
                    <div>{entry.durationMs} ms</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
