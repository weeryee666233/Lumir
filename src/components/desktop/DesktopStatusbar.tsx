/**
 * 桌面工作台底部状态栏（28px）：
 * 承接「本地优先」承诺、AI 引擎状态、主库与卡片计数、可点击的原生快捷键提示。
 */

import { useMemo } from 'react';
import { useApp } from '@/app/store';
import { isRemoteAiConfigured, providerDisplayName } from '@/ai/providers';
import { Icon } from '@/components/Icon';
import { selectVisibleCards } from '@/domain/selectors';
import { cn } from '@/components/ui';
import { modShortcut } from '@/lib/platform';

export function DesktopStatusbar() {
  const { state, actions, view } = useApp();
  const cardCount = useMemo(() => selectVisibleCards(state.db).length, [state.db]);
  const aiPrefs = state.db.prefs.ai;
  const aiRemote = isRemoteAiConfigured(aiPrefs);
  const aiLabel = providerDisplayName(aiPrefs);

  return (
    <footer className="flex h-7 shrink-0 items-center gap-2 border-t border-line bg-paper-deep/80 px-3 text-[11px] text-ink-500 select-none">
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
              ? '正在写入本机…'
              : '已本地保存'}
        </span>
      </span>

      <span className="text-ink-300" aria-hidden="true">
        ·
      </span>
      <button
        type="button"
        onClick={actions.openSettings}
        title={state.ui.vaultPath ? `本地 Vault：${state.ui.vaultPath}` : '点击配置本地 Vault 目录与 WebDAV 同步'}
        className="press inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800"
      >
        <Icon
          name={state.ui.storageKind === 'tauri-fs' ? 'folder' : 'database'}
          className="h-3 w-3 text-ink-400"
        />
        <span>{state.ui.storageKind === 'tauri-fs' ? '本地 Vault' : '仅存本机'}</span>
      </button>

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

      <span className="text-ink-300" aria-hidden="true">
        ·
      </span>
      <button
        type="button"
        onClick={actions.openSettings}
        title="点击配置 AI 模型提供方（本地 / OpenAI / Claude / DeepSeek）"
        className="press inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-accent-700"
      >
        <Icon name="sparkles" className={cn('h-3 w-3', aiRemote ? 'text-accent-600' : 'text-ink-400')} />
        <span>AI：{aiLabel}</span>
      </button>

      <div className="ml-auto flex items-center gap-2.5">
        <span className="whitespace-nowrap font-mono tabular-nums text-ink-500">
          {view.userLibraries.length} 主库 · {cardCount} 卡片 · {state.db.views.length} 视图
        </span>
        <span className="hidden text-ink-300 lg:inline" aria-hidden="true">
          ·
        </span>
        <button
          type="button"
          onClick={actions.openSearch}
          className="hidden items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 text-ink-400 hover:bg-black/[0.05] hover:text-ink-800 lg:inline-flex"
        >
          <kbd className="rounded border border-line bg-surface px-1 font-mono text-[10px] text-ink-500">
            {modShortcut('K')}
          </kbd>
          <span>搜索</span>
        </button>
        <button
          type="button"
          onClick={() => actions.setCaptureSheetOpen(true)}
          className="hidden items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 text-ink-400 hover:bg-black/[0.05] hover:text-ink-800 lg:inline-flex"
        >
          <kbd className="rounded border border-line bg-surface px-1 font-mono text-[10px] text-ink-500">
            {modShortcut('N')}
          </kbd>
          <span>随手记</span>
        </button>
        <button
          type="button"
          onClick={() => actions.openAiSheet()}
          className="hidden items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 text-ink-400 hover:bg-black/[0.05] hover:text-ink-800 lg:inline-flex"
        >
          <kbd className="rounded border border-line bg-surface px-1 font-mono text-[10px] text-ink-500">
            {modShortcut('J')}
          </kbd>
          <span>Lumir AI</span>
        </button>
      </div>
    </footer>
  );
}
