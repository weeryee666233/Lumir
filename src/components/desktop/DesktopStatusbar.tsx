/**
 * 桌面工作台底部状态栏（24px）：
 * 左侧：本地存储状态点 + WebDAV 轻同步入口
 * 右侧：当前作用域精简计数（在主库内显示当前主库计数，否则全局计数） + 可撤销时浮现 ↺ 撤销 ⌘Z
 */

import { useMemo } from 'react';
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
import { modShortcut } from '@/lib/platform';

export function DesktopStatusbar() {
  const { state, actions } = useApp();
  const route = state.ui.route;
  const inCardPage = route.kind === 'doc';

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
    <footer className="flex h-6 shrink-0 items-center gap-2 border-t border-line-soft bg-paper-deep/65 px-3 text-[11px] text-ink-400 select-none">
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            state.ui.saving === 'error'
              ? 'bg-rose-500'
              : state.ui.saving === 'saving'
                ? 'animate-pulse-dot bg-amber-400'
                : 'bg-jade-500',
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

      <div className="ml-auto flex items-center gap-2">
        {!inCardPage && (state.history.length > 0 || state.future.length > 0) ? (
          <>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                disabled={state.history.length === 0}
                onClick={actions.undo}
                title={`撤销上一步改动 (${modShortcut('Z')})`}
                aria-label="撤销"
                className="press inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ink-500 hover:bg-black/[0.05] hover:text-ink-900 disabled:opacity-30"
              >
                <Icon name="undo" className="h-3 w-3" />
                <span className="hidden sm:inline">撤销</span>
                <span className="hidden font-mono text-[10px] opacity-65 sm:inline">{modShortcut('Z')}</span>
              </button>
              <button
                type="button"
                disabled={state.future.length === 0}
                onClick={actions.redo}
                title="重做"
                aria-label="重做"
                className="press grid h-5 w-5 place-items-center rounded text-ink-500 hover:bg-black/[0.05] hover:text-ink-900 disabled:opacity-30"
              >
                <Icon name="redo" className="h-3 w-3" />
              </button>
            </div>
            <span className="text-ink-300" aria-hidden="true">
              ·
            </span>
          </>
        ) : null}
        <span className="whitespace-nowrap font-mono tabular-nums text-ink-400">
          {statsLabel}
        </span>
      </div>
    </footer>
  );
}
