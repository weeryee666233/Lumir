/**
 * 桌面工作台顶栏（44px）：
 * 左：侧栏开关（Ctrl+\ / ⌘\）· Crystal 品牌
 * 中：全局命令搜索（Ctrl+K / ⌘K）
 * 右：异常重试（仅失败时）· 伴随编辑切换 · Lumir AI（Ctrl+J / ⌘J）· 设置（Ctrl+, / ⌘,）· ＋随手记（Ctrl+N / ⌘N）
 */

import { useApp } from '@/app/store';
import { isRemoteAiConfigured, providerDisplayName } from '@/ai/providers';
import { BrandMark } from '@/components/BrandMark';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { modShortcut } from '@/lib/platform';

export function DesktopTopbar() {
  const { state, actions } = useApp();
  const aiPrefs = state.db.prefs.ai;
  const aiRemote = isRemoteAiConfigured(aiPrefs);
  const aiLabel = providerDisplayName(aiPrefs);
  const dock = state.ui.desktopRightDock;
  const inCardPage = Boolean(state.ui.editorCardId && state.ui.editorMode === 'full');
  const aiActive = dock === 'ai' || dock === 'split';
  const editorActive = !inCardPage && (dock === 'editor' || dock === 'split');
  const sidebarOpen = state.ui.desktopSidebarOpen;

  const toggleAi = () => {
    if (inCardPage) {
      if (dock === 'ai') actions.closeAiSheet();
      else actions.openAiSheet({ scope: 'current' });
      return;
    }
    if (dock === 'ai') {
      actions.setDesktopRightDock(state.ui.editorCardId ? 'editor' : 'closed');
    } else if (dock === 'split') {
      actions.setDesktopRightDock('editor');
    } else {
      actions.openAiSheet();
    }
  };

  const toggleEditorDock = () => {
    if (inCardPage) {
      actions.setEditorMode('peek');
      return;
    }
    if (dock === 'editor') {
      actions.setDesktopRightDock('closed');
    } else if (dock === 'split') {
      actions.setDesktopRightDock('ai');
    } else {
      actions.setDesktopRightDock('editor');
    }
  };

  return (
    <header className="relative z-40 flex h-11 shrink-0 items-center gap-2.5 border-b border-line bg-paper/95 px-3 select-none backdrop-blur-md">
      {/* 左：侧栏折叠 + 品牌 */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={actions.toggleDesktopSidebar}
          aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          aria-pressed={sidebarOpen}
          title={`${sidebarOpen ? '收起侧边栏' : '展开侧边栏'} (${modShortcut('\\')})`}
          className={cn(
            'press grid h-7 w-7 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900',
            sidebarOpen && 'bg-black/[0.05] text-ink-900',
          )}
        >
          <Icon name="sidebar" className="h-[15.5px] w-[15.5px]" />
        </button>

        <button
          type="button"
          onClick={actions.openAllStream}
          className="press flex items-center gap-2 rounded-md px-1.5 py-0.5 transition-colors hover:bg-black/[0.04]"
          title="回到全部笔记"
        >
          <BrandMark className="h-[21px] w-[21px] shrink-0" />
          <span className="text-[13.5px] font-semibold tracking-[-0.02em] text-ink-950">Lumir</span>
        </button>
      </div>

      {/* 中：全局命令搜索触发器 */}
      <div className="flex min-w-0 flex-1 justify-center px-2">
        <button
          type="button"
          onClick={actions.openSearch}
          data-desktop-search="true"
          aria-label={`全局搜索（${modShortcut('K')}）`}
          className="press flex h-[28px] w-full max-w-[420px] items-center gap-2 rounded-lg border border-line bg-surface/80 px-2.5 text-left text-[12px] text-ink-400 shadow-hairline transition-colors hover:border-line-strong hover:bg-surface hover:text-ink-600"
        >
          <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1 truncate">搜索卡片、视图或执行命令…</span>
          <kbd className="shrink-0 rounded-[4px] border border-line bg-paper px-1.5 py-[2px] font-mono text-[10px] leading-none text-ink-400">
            {modShortcut('K')}
          </kbd>
        </button>
      </div>

      {/* 右：异常重试 + 右侧栏开关 + Lumir AI + 设置 + 随手记 */}
      <div className="flex shrink-0 items-center gap-1">
        {state.ui.saving === 'error' ? (
          <button
            type="button"
            onClick={actions.retrySave}
            title={state.ui.saveError ?? '写入本地失败，点此重试'}
            className="press inline-flex h-7 items-center gap-1.5 rounded-md bg-rose-50 px-2 text-caption font-medium text-rose-600 hover:bg-rose-100"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
            <span>重试保存</span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={toggleEditorDock}
          aria-label={editorActive ? '收起伴随编辑栏' : '展开伴随编辑栏'}
          aria-pressed={editorActive}
          title={editorActive ? '收起伴随编辑栏' : '展开右侧伴随编辑栏'}
          className={cn(
            'press inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors',
            editorActive
              ? 'bg-black/[0.06] text-ink-950'
              : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
          )}
        >
          <Icon name="columns" className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">伴随栏</span>
        </button>

        <button
          type="button"
          onClick={toggleAi}
          data-desktop-ai-toggle="true"
          aria-pressed={aiActive}
          title={`Lumir AI · ${aiLabel} (${modShortcut('J')})`}
          className={cn(
            'press inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors',
            aiActive
              ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-200/80'
              : 'text-ink-600 hover:bg-black/[0.05] hover:text-ink-950',
          )}
        >
          <Icon
            name="sparkles"
            className={cn('h-3.5 w-3.5', aiActive ? 'text-accent-600' : 'text-ink-400')}
          />
          <span>Lumir AI</span>
          {aiRemote ? (
            <span className="h-1.5 w-1.5 rounded-full bg-jade-500" title={`已配置 ${aiLabel}`} />
          ) : null}
        </button>

        <button
          type="button"
          onClick={actions.openSettings}
          aria-label={`设置 (${modShortcut(',')})`}
          title={`偏好设置 (${modShortcut(',')})`}
          className="press grid h-7 w-7 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
        >
          <Icon name="settings" className="h-[15px] w-[15px]" />
        </button>

        <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />

        <button
          type="button"
          onClick={() => actions.setCaptureSheetOpen(true)}
          data-desktop-capture="true"
          aria-label={`随手记（${modShortcut('N')}）`}
          title={`随手记 (${modShortcut('N')})`}
          className="press inline-flex h-7 items-center gap-1.5 rounded-md bg-ink-900 px-2.5 text-[12px] font-semibold text-white shadow-hairline transition-colors hover:bg-ink-800"
        >
          <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
          <span>随手记</span>
        </button>
      </div>
    </header>
  );
}
