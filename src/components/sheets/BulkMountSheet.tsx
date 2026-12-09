/**
 * 批量挂载到视图（多选工具栏出口）。
 *
 * v8 的多选整理只有四个动作：归入主库 / 挂载到视图 / AI 工匠 / 删除。
 * 「挂载到视图」不是把卡片塞进"当前画布"就完事——用户可能在日志流里多选，
 * 所以要列出全部主库的全部视图，让他选一个落点；跨库选择自然形成软引用。
 */

import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { ViewIcon } from '@/components/views/ViewIcon';
import { selectLibraryViews, selectUserLibraries, selectViewCardItem } from '@/domain/selectors';
import { VIEW_TYPE_LABELS } from '@/domain/types';
import { cn } from '@/components/ui';

export function BulkMountSheet() {
  const { state, actions, view } = useApp();
  const open = state.ui.mountSheetOpen;
  const count = state.ui.selectedCardIds.length;
  const libraries = selectUserLibraries(state.db).concat(
    state.db.libraries.filter((library) => library.isSystem),
  );

  return (
    <Sheet
      open={open}
      onClose={actions.closeBulkMountSheet}
      title="挂载到视图"
      subtitle={`已选 ${count} 张卡片 · 挂进别的库的视图是软引用，内容只有一份`}
    >
      <div className="space-y-3 px-3 py-2.5">
        {libraries.map((library) => {
          const views = selectLibraryViews(state.db, library.id);
          if (views.length === 0) return null;
          return (
            <section key={library.id} className="space-y-1">
              <p className="px-1 text-micro font-semibold text-ink-400">
                {library.icon} {library.title}
              </p>
              {views.map((workspaceView) => {
                // 大略算一下：已选卡片里有多少已经在这个视图中
                const already = state.ui.selectedCardIds.reduce(
                  (total, cardId) =>
                    total + (selectViewCardItem(state.db, workspaceView.id, cardId) ? 1 : 0),
                  0,
                );
                const isCurrent = view.currentViewId === workspaceView.id;
                return (
                  <button
                    key={workspaceView.id}
                    type="button"
                    onClick={() => actions.mountSelectedToView(workspaceView.id)}
                    className={cn(
                      'press flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors',
                      isCurrent
                        ? 'border-accent-200 bg-accent-50 text-accent-800'
                        : 'border-line text-ink-700 hover:bg-paper-deep',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ViewIcon
                        viewType={workspaceView.viewType}
                        className="h-3.5 w-3.5 shrink-0 opacity-70"
                      />
                      <span className="truncate text-body">{workspaceView.title}</span>
                      <span className="shrink-0 text-micro text-ink-400">
                        {VIEW_TYPE_LABELS[workspaceView.viewType]}
                      </span>
                    </span>
                    <span className="shrink-0 text-micro text-ink-400">
                      {already > 0 ? `已有 ${already}` : '挂载'}
                    </span>
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>
    </Sheet>
  );
}