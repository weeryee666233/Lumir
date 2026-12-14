/**
 * 桌面端单库视图画廊（LibraryHome）：
 * 展示当前主库下的所有空间视图（白板 / 导图 / 看板 / PDF），桌面网格卡片布局，带标准 52px 页头。
 */

import { useState } from 'react';
import { useApp } from '@/app/store';
import { useScrollMemory } from '@/app/scrollMemory';
import { Icon } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import { selectFolderPath, selectViewCardCount } from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, VIEW_TYPE_LABELS, type ViewType } from '@/domain/types';
import { ViewIcon } from './ViewIcon';

const VIEW_BADGE_TONE: Record<ViewType, string> = {
  board: 'bg-accent-50 text-accent-600',
  mindmap: 'bg-jade-50 text-jade-700',
  kanban: 'bg-amber-50 text-amber-700',
  pdf: 'bg-rose-50 text-rose-600',
};

const QUICK_VIEW_STARTERS: ReadonlyArray<{
  type: ViewType;
  title: string;
  subtitle: string;
}> = [
  { type: 'board', title: '自由白板', subtitle: '分区聚类、自由连线与墨迹' },
  { type: 'mindmap', title: '思维导图', subtitle: '把主题拆成树状学习大纲' },
  { type: 'kanban', title: '多列看板', subtitle: '按阶段推进与论文待办清单' },
  { type: 'pdf', title: 'PDF 论文空间', subtitle: '导入论文 PDF、批注与摘录成卡' },
];

export function LibraryHome() {
  const { state, actions, view } = useApp();
  const library = view.currentVault;
  const libraryId = view.currentVaultId;
  const isUncategorized = libraryId === UNCATEGORIZED_LIB_ID;
  const views = view.currentVaultViews;
  const [typeFilter, setTypeFilter] = useState<ViewType | 'all'>('all');
  const filteredViews = typeFilter === 'all' ? views : views.filter((v) => v.viewType === typeFilter);
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(`views|${libraryId}`);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-paper" data-views-tab="true">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-paper/92 px-4 @[640px]:px-6">
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden @[640px]:gap-2">
          <button
            type="button"
            onClick={actions.openLibrariesOverview}
            className="press hidden shrink-0 whitespace-nowrap rounded px-1 py-0.5 text-[12px] text-ink-400 hover:bg-black/[0.05] hover:text-ink-800 @[460px]:inline-flex"
          >
            知识库
          </button>
          <Icon name="chevronRight" className="hidden h-3 w-3 shrink-0 text-ink-300 @[460px]:block" />
          <span aria-hidden="true" className="shrink-0 text-[15px] leading-none">
            {library.icon}
          </span>
          <h1 className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.015em] text-ink-950 @[640px]:text-[16px]">
            {library.title}
          </h1>
          <span className="shrink-0 whitespace-nowrap font-mono text-[11.5px] tabular-nums text-ink-400">
            · {views.length} 个视图
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 @[640px]:gap-2">
          <button
            type="button"
            onClick={() => actions.openVaultCards(libraryId)}
            title="查看当前主库卡片流"
            className="press inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-2 text-[12px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-950 @[520px]:px-2.5"
          >
            <Icon name="cards" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
            <span className="hidden @[500px]:inline">查看卡片流</span>
          </button>
          {!isUncategorized ? (
            <button
              type="button"
              onClick={() => actions.openNewViewSheet()}
              aria-label={`在「${library.title}」新建视图`}
              className="press inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-ink-900 px-2.5 text-[12px] font-medium text-white shadow-hairline hover:bg-ink-800"
            >
              <Icon name="plus" className="h-3.5 w-3.5 shrink-0" />
              <span>新建视图</span>
            </button>
          ) : null}
        </div>
      </header>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-5"
      >
        <div className="mx-auto max-w-[960px]">
          {isUncategorized ? (
            <div className="py-12">
              <EmptyState
                icon={<Icon name="inbox" className="h-6 w-6" />}
                title="收集箱不建空间视图"
                description="把碎片归入任意主库后，就可以用白板、导图或看板进行结构化整理。"
                action={
                  <button
                    type="button"
                    onClick={actions.openLibrariesOverview}
                    className="press h-8 rounded-lg bg-ink-900 px-3.5 text-[12.5px] font-medium text-white shadow-hairline hover:bg-ink-800"
                  >
                    查看全部主库
                  </button>
                }
              />
            </div>
          ) : views.length === 0 ? (
            <div className="py-6">
              <div className="mb-4">
                <h2 className="text-[16px] font-semibold tracking-tight text-ink-900">
                  给「{library.title}」建第一个视图
                </h2>
                <p className="mt-1 text-[12.5px] text-ink-400">
                  选一种空间维度展开卡片，随时可以增删或互相转换。
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 @[720px]:grid-cols-4">
                {QUICK_VIEW_STARTERS.map((starter) => (
                  <button
                    key={starter.type}
                    type="button"
                    onClick={() =>
                      starter.type === 'pdf'
                        ? actions.openNewViewSheet('pdf')
                        : actions.createView(starter.title, starter.type)
                    }
                    className="press group flex flex-col items-start gap-3 rounded-xl border border-line bg-surface p-4 text-left shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                  >
                    <span
                      className={cn(
                        'grid h-9 w-9 shrink-0 place-items-center rounded-lg',
                        VIEW_BADGE_TONE[starter.type],
                      )}
                    >
                      <ViewIcon viewType={starter.type} className="h-4.5 w-4.5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[14px] font-semibold text-ink-900">{starter.title}</span>
                      <span className="mt-0.5 block text-[12px] text-ink-400">{starter.subtitle}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {views.length > 2 ? (
                <div className="mb-3.5 flex flex-wrap items-center gap-1.5">
                  {(['all', 'board', 'mindmap', 'kanban', 'pdf'] as const).map((kind) => {
                    const count = kind === 'all' ? views.length : views.filter((v) => v.viewType === kind).length;
                    if (kind !== 'all' && count === 0) return null;
                    const active = typeFilter === kind;
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setTypeFilter(kind)}
                        className={cn(
                          'press inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors',
                          active
                            ? 'bg-ink-900 text-white shadow-hairline'
                            : 'bg-black/[0.045] text-ink-600 hover:bg-black/[0.08] hover:text-ink-900',
                        )}
                      >
                        <span>{kind === 'all' ? '全部' : VIEW_TYPE_LABELS[kind]}</span>
                        <span
                          className={cn(
                            'font-mono text-[10.5px] tabular-nums',
                            active ? 'text-white/65' : 'text-ink-400',
                          )}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            <div className="grid grid-cols-1 gap-3 @[520px]:grid-cols-2 @[800px]:grid-cols-3">
              {filteredViews.map((entry) => {
                const cardCount = selectViewCardCount(state.db, entry.id);
                const folderPath = entry.folderId
                  ? selectFolderPath(state.db, libraryId, entry.folderId).map((f) => f.title).join(' / ')
                  : null;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => actions.openView(entry.id)}
                    aria-label={`打开${VIEW_TYPE_LABELS[entry.viewType]}「${entry.title}」`}
                    className="press group flex items-center gap-3 rounded-xl border border-line bg-surface p-3.5 text-left shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                  >
                    <span
                      className={cn(
                        'grid h-9 w-9 shrink-0 place-items-center rounded-lg',
                        VIEW_BADGE_TONE[entry.viewType],
                      )}
                    >
                      <ViewIcon viewType={entry.viewType} className="h-[18px] w-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ink-900 group-hover:text-accent-700">
                        {entry.title}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[11px] tabular-nums text-ink-400">
                        {entry.viewType === 'pdf' && entry.config?.pdf
                          ? `PDF · ${entry.config.pdf.pageCount} 页 · ${cardCount} 卡`
                          : `${VIEW_TYPE_LABELS[entry.viewType]} · ${cardCount} 张卡片`}
                      </span>
                      {folderPath ? (
                        <span className="mt-0.5 flex items-center gap-1 truncate text-[10.5px] text-ink-400">
                          <Icon name="folder" className="h-2.5 w-2.5 shrink-0 opacity-75" />
                          <span className="truncate">{folderPath}</span>
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
              {/* 论文阅读快捷入口：无需翻二级菜单，在任意主库下均可一键导入 PDF 论文空间 */}
              <button
                type="button"
                onClick={() => actions.openNewViewSheet('pdf')}
                aria-label={`在「${library.title}」导入 PDF 论文阅读空间`}
                className="press group flex items-center gap-3 rounded-xl border border-dashed border-line-strong bg-surface/65 p-3.5 text-left transition-all hover:border-rose-300 hover:bg-rose-50/40"
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-rose-50 text-rose-600">
                  <ViewIcon viewType="pdf" className="h-[18px] w-[18px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ink-800 group-hover:text-rose-700">
                    导入 PDF 论文空间
                  </span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-ink-400">
                    批注、手写与页码锚定摘录成卡
                  </span>
                </span>
              </button>
            </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
