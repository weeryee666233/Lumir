/**
 * 桌面工作台底部状态栏（24px）：
 * 左侧：本地存储状态点 + WebDAV 轻同步入口
 * 右侧：当前作用域精简计数（在主库内显示当前主库计数，否则全局计数） + 可撤销时浮现 ↺ 撤销 ⌘Z
 */

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import {
  selectCardsInFolder,
  selectLibrary,
  selectLibraryCardCount,
  selectLibraryViews,
  selectVisibleCards,
} from '@/domain/selectors';
import { cn } from '@/components/ui';
import { isTauriRuntime } from '@/lib/platform';
import { getMcpStatus } from '@/mcp/bridge';
import type { McpStatus } from '@/mcp/types';

export function DesktopStatusbar() {
  const { state, actions } = useApp();
  const route = state.ui.route;
  const tauri = isTauriRuntime();
  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null);

  useEffect(() => {
    if (!tauri) return;
    let cancelled = false;
    const refresh = () => {
      void getMcpStatus()
        .then((s) => {
          if (!cancelled && s) setMcpStatus(s);
        })
        .catch(() => {});
    };
    refresh();
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<McpStatus>).detail;
      if (detail) setMcpStatus(detail);
      else refresh();
    };
    window.addEventListener('lumir:mcp-status-changed', onChanged);
    window.addEventListener('lumir:mcp-log-updated', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('lumir:mcp-status-changed', onChanged);
      window.removeEventListener('lumir:mcp-log-updated', refresh);
    };
  }, [tauri]);

  const statsLabel = useMemo(() => {
    if (route.kind === 'library') {
      const lib = selectLibrary(state.db, route.libraryId);
      if (lib) {
        const cardsCount = route.folderId
          ? selectCardsInFolder(state.db, lib.id, route.folderId).length
          : selectLibraryCardCount(state.db, lib.id);
        const libViews = selectLibraryViews(state.db, lib.id);
        return `${lib.title} · ${cardsCount} 笔记 · ${libViews.length} 视图`;
      }
    }
    const cardCount = selectVisibleCards(state.db).length;
    return `${cardCount} 卡片 · ${state.db.views.length} 视图`;
  }, [route, state.db]);

  return (
    <footer className="flex h-[26px] shrink-0 items-center gap-2 bg-transparent px-3.5 text-[11px] text-ink-400 select-none">
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            state.ui.saving === 'error'
              ? 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.65)]'
              : state.ui.saving === 'saving'
                ? 'animate-pulse-dot bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.6)]'
                : 'bg-jade-500 shadow-[0_0_6px_rgba(16,185,129,0.5)]',
          )}
        />
        <span>
          {state.ui.saving === 'error'
            ? '写入失败'
            : state.ui.saving === 'saving'
              ? '保存中…'
              : state.ui.storageKind === 'tauri-fs'
                ? '本地 Vault 已保存'
                : '已本地保存'}
        </span>
      </span>

      {state.ui.storageKind === 'tauri-fs' ? (
        <>
          <span className="text-ink-300" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={() => void actions.syncWebDav()}
            disabled={state.ui.webdavSyncStatus === 'syncing'}
            title={state.ui.webdavSyncMessage ?? '点击立即执行 WebDAV 同步'}
            className={cn(
              'press inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-black/[0.05]',
              state.ui.webdavSyncStatus === 'conflict' || state.ui.webdavSyncStatus === 'error'
                ? 'text-rose-600'
                : state.ui.webdavSyncStatus === 'synced'
                  ? 'text-jade-700'
                  : 'text-ink-500',
            )}
          >
            <Icon name="cloud" className="h-3 w-3" />
            <span>
              {state.ui.webdavSyncStatus === 'syncing'
                ? '同步中…'
                : state.ui.webdavSyncStatus === 'conflict'
                  ? '同步冲突'
                  : state.ui.webdavSyncStatus === 'error'
                    ? '同步异常'
                    : state.ui.webdavSyncStatus === 'synced'
                      ? '已同步'
                      : 'WebDAV'}
            </span>
          </button>
        </>
      ) : null}

      {tauri ? (
        <>
          <span className="text-ink-300" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={() => actions.openSettingsSection('mcp')}
            title={
              mcpStatus?.running
                ? `MCP 服务运行中 (${mcpStatus.endpoint})，点击管理`
                : 'MCP 外部操控服务未启动，点击开启'
            }
            className={cn(
              'press inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-black/[0.05]',
              mcpStatus?.running
                ? 'text-jade-700'
                : mcpStatus?.lastError
                  ? 'text-rose-600'
                  : 'text-ink-400',
            )}
          >
            <Icon name="plug" className="h-3 w-3" />
            <span className="font-mono">
              {mcpStatus?.running ? `MCP :${mcpStatus.port}` : 'MCP'}
            </span>
          </button>
        </>
      ) : null}

      <div className="ml-auto flex items-center gap-2">
        <span className="whitespace-nowrap font-mono tabular-nums text-ink-400">
          {statsLabel}
        </span>
      </div>
    </footer>
  );
}
