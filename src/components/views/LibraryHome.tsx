/**
 * 桌面端单库视图画廊（LibraryHome）：
 * 展示当前主库下的所有空间视图（白板 / 导图 / 看板 / PDF），桌面网格卡片布局，带标准 52px 页头。
 */

import { useApp } from '@/app/store';
import { useScrollMemory } from '@/app/scrollMemory';
import { Icon } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import { selectViewCardCount } from '@/domain/selectors';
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
  { type: 'mindmap', title: '思维导图', subtitle: '把主题拆成树状脉络' },
  { type: 'kanban', title: '多列看板', subtitle: '按阶段推进与待办清单' },
];

export function LibraryHome() {
  const { state, actions, view } = useApp();
  const library = view.currentVault;
  const libraryId = view.currentVaultId;
  const isUncategorized = libraryId === UNCATEGORIZED_LIB_ID;
  const views = view.currentVaultViews;
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(`views|${libraryId}`);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-paper" data-views-tab="true">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line-soft bg-paper/92 px-6">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={actions.openLibrariesOverview}
            className="press rounded px-1 py-0.5 text-[12px] text-ink-400 hover:bg-black/[0.05] hover:text-ink-800"
          >
            知识库
          </button>
          <Icon name="chevronRight" className="h-3 w-3 shrink-0 text-ink-300" />
          <span aria-hidden="true" className="text-[15px] leading-none">
            {library.icon}
          </span>
          <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink-950">
            {library.title}
          </h1>
          <span className="font-mono text-[11.5px] tabular-nums text-ink-400">
            · {views.length} 个视图
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => actions.openVaultCards(libraryId)}
            className="press inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-950"
          >
            <Icon name="cards" className="h-3.5 w-3.5 text-ink-400" />
            <span>查看卡片流</span>
          </button>
          {!isUncategorized ? (
            <button
              type="button"
              onClick={actions.openNewViewSheet}
              aria-label={`在「${library.title}」新建视图`}
              className="press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-ink-900 px-2.5 text-[12px] font-medium text-white shadow-hairline hover:bg-ink-800"
            >
              <Icon name="plus" className="h-3.5 w-3.5" />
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
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {QUICK_VIEW_STARTERS.map((starter) => (
                  <button
                    key={starter.type}
                    type="button"
                    onClick={() => actions.createView(starter.title, starter.type)}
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
            <div className="grid grid-cols-1 gap-3 @[520px]:grid-cols-2 @[800px]:grid-cols-3">
              {views.map((entry) => {
                const cardCount = selectViewCardCount(state.db, entry.id);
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
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
