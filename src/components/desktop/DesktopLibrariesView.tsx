/**
 * 桌面端「知识库」总览页（双栏卡片网格布局）：
 * 展示所有主库（卡片数 / 文件夹数 / 视图胶囊），支持直达主库或任意视图、新建主库与导出，
 * 顶部附带「未归类收集箱」轻提示与一键「AI 整理归库」。
 */

import { useMemo } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { ViewIcon } from '@/components/views/ViewIcon';
import {
  selectFolderPath,
  selectLibraryCardCount,
  selectLibraryFolders,
  selectLibraryViews,
  selectVisibleCards,
} from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, type ViewType } from '@/domain/types';

const VIEW_ICON_TONE: Record<ViewType, string> = {
  board: 'text-accent-600',
  mindmap: 'text-jade-600',
  kanban: 'text-amber-600',
  pdf: 'text-rose-500',
};

export function DesktopLibrariesView() {
  const { state, actions, view } = useApp();
  const totalCards = useMemo(() => selectVisibleCards(state.db).length, [state.db]);

  return (
    <section
      aria-label="知识库总览"
      data-desktop-libraries="true"
      className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line-soft bg-paper/92 px-6">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="shrink-0 whitespace-nowrap text-[18px] font-semibold tracking-[-0.018em] text-ink-950">
            知识库
          </h1>
          <span className="truncate font-mono text-[11.5px] tabular-nums text-ink-400">
            {view.userLibraries.length} 主库 · {totalCards} 卡片 · {state.db.views.length} 视图
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() =>
              actions.openAiSheet({
                scope: 'all',
                initialPrompt: '请概览我目前所有主库与视图的结构，给我一条最值得优先整理的建议。',
                autoSend: true,
              })
            }
            className="press inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-accent-200 bg-accent-50/75 px-2.5 text-[12px] font-medium text-accent-700 hover:bg-accent-100"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5 shrink-0" />
            <span>AI 体检</span>
          </button>
          <button
            type="button"
            onClick={() => actions.openNewLibrarySheet(false)}
            className="press inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-ink-900 px-3 text-[12px] font-medium text-white shadow-hairline hover:bg-ink-800"
          >
            <Icon name="plus" className="h-3.5 w-3.5 shrink-0" />
            <span>新建主库</span>
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1040px] space-y-5">
          {/* 未归类收集箱提醒条 */}
          {view.inboxCount > 0 ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200/90 bg-amber-50/80 px-4 py-3">
              <Icon name="inbox" className="h-4 w-4 shrink-0 text-amber-700" />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-amber-900">
                  待归库 · {view.inboxCount} 条想法待整理
                </p>
                <p className="mt-0.5 text-[11.5px] text-amber-800/80">
                  一键归入主库与文件夹，或交由 AI 逐条给出归属建议。
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    actions.openAiSheet({
                      scope: 'all',
                      initialPrompt: '帮我整理待归库里的卡片，逐张给出最合适的主库与文件夹归属提案。',
                      autoSend: true,
                    })
                  }
                  className="press inline-flex h-7 items-center gap-1 rounded-md bg-accent-600 px-2.5 text-[12px] font-medium text-white shadow-hairline hover:bg-accent-700"
                >
                  <Icon name="sparkles" className="h-3.5 w-3.5" />
                  <span>AI 整理归库</span>
                </button>
                <button
                  type="button"
                  onClick={() => actions.openVaultCards(UNCATEGORIZED_LIB_ID)}
                  className="press inline-flex h-7 items-center rounded-md border border-amber-200 bg-surface px-2.5 text-[12px] font-medium text-amber-900 hover:bg-amber-100/70"
                >
                  去查看
                </button>
              </div>
            </div>
          ) : null}

          {/* 双栏桌面主库网格（按中央工作区容器实际宽度自适应，三栏并发时不挤压） */}
          <div className="grid grid-cols-1 gap-3.5 @[820px]:grid-cols-2">
            {view.userLibraries.map((lib) => {
              const cardCount = selectLibraryCardCount(state.db, lib.id);
              const libViews = selectLibraryViews(state.db, lib.id);
              const libFolders = selectLibraryFolders(state.db, lib.id);
              return (
                <div
                  key={lib.id}
                  className="group flex flex-col justify-between gap-3 rounded-xl border border-line bg-surface p-4 shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                >
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => actions.openVaultCards(lib.id)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span
                        aria-hidden="true"
                        className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-paper-deep text-[18px]"
                      >
                        {lib.icon}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[14.5px] font-semibold tracking-[-0.012em] text-ink-950 group-hover:text-accent-700">
                          {lib.title}
                        </span>
                        <span className="mt-0.5 block font-mono text-[11px] tabular-nums text-ink-400">
                          {cardCount} 张卡片 · {libViews.length} 个视图
                          {libFolders.length > 0 ? ` · ${libFolders.length} 文件夹` : ''}
                        </span>
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => actions.openShare({ libraryId: lib.id })}
                        title={`导出「${lib.title}」`}
                        aria-label={`导出「${lib.title}」`}
                        className="press grid h-7 w-7 place-items-center rounded-md text-ink-400 hover:bg-paper-deep hover:text-ink-800"
                      >
                        <Icon name="share" className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => actions.openVaultCards(lib.id)}
                        title={`打开「${lib.title}」`}
                        aria-label={`打开「${lib.title}」`}
                        className="press inline-flex h-7 items-center gap-1 rounded-md border border-line bg-paper px-2 text-[11.5px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-950"
                      >
                        <span>进入</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-3">
                    {libViews.map((entry) => {
                      const fPath = entry.folderId
                        ? selectFolderPath(state.db, lib.id, entry.folderId).map((f) => f.title).join(' / ')
                        : null;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => actions.openView(entry.id)}
                          title={fPath ? `${fPath} / ${entry.title}` : entry.title}
                          className="press inline-flex h-[26px] items-center gap-1.5 rounded-md border border-line-soft bg-paper px-2 text-[11.5px] font-medium text-ink-600 transition-colors hover:border-accent-200 hover:bg-accent-50 hover:text-accent-700"
                        >
                          <ViewIcon
                            viewType={entry.viewType}
                            className={`h-3 w-3 shrink-0 ${VIEW_ICON_TONE[entry.viewType]}`}
                          />
                          <span className="max-w-[140px] truncate">{entry.title}</span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => {
                        actions.selectVault(lib.id);
                        actions.openNewViewSheet();
                      }}
                      title={`在「${lib.title}」新建视图`}
                      className="press inline-flex h-[26px] items-center gap-1 rounded-md border border-dashed border-line-strong/80 px-2 text-[11px] text-ink-400 hover:border-accent-300 hover:text-accent-700"
                    >
                      <Icon name="plus" className="h-3 w-3" />
                      <span>新建视图</span>
                    </button>
                  </div>
                </div>
              );
            })}

            {/* 新建主库虚线卡片 */}
            <button
              type="button"
              onClick={() => actions.openNewLibrarySheet(false)}
              className="press flex min-h-[116px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong bg-transparent p-4 text-center transition-colors hover:border-ink-400 hover:bg-surface/65"
            >
              <span className="grid h-8 w-8 place-items-center rounded-lg border border-dashed border-line-strong text-ink-400">
                <Icon name="plus" className="h-4 w-4" />
              </span>
              <div>
                <span className="block text-[13px] font-semibold text-ink-700">新建主库</span>
                <span className="mt-0.5 block text-[11.5px] text-ink-400">
                  按主题或项目沉淀知识，支持跨库挂载到同一视图
                </span>
              </div>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
