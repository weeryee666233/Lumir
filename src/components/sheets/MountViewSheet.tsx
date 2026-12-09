/**
 * 挂载弹层：把一张卡片投影到「某个主库的某个视图」里。
 *
 * 语义：
 * - 选当前卡主库的视图 = 直接整理（卡片本来就住在这里）；
 * - 选其他主库的视图 = 跨库软引用（内容仍在原主库，改一处所有视图同步）。
 *   跨库行会带「↗ 跨库引用」标，避免用户误以为复制了一份。
 *
 * 交互取舍：
 * - 顶部横滑库 tab 一次只显示一个库的视图：手机上一列平铺所有库的所有视图会失控，
 *   "先选库、再选视图"点击目标更大、路径更短；
 * - 点击已挂载的视图 = 移出（不弹二次确认：移出只删视图项，主库原卡保留，撤销栈兜底）；
 * - 完成一次挂载后弹层保持打开：整理时常常要"这张卡同时放进导图和看板"。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { Icon, type IconName } from '@/components/Icon';
import { Button, EmptyState, cn } from '@/components/ui';
import { selectCard, selectLibraryViews, selectViewCardItem } from '@/domain/selectors';
import { VIEW_TYPE_LABELS, type Card, type ViewType } from '@/domain/types';

const VIEW_ICON_NAMES: Record<ViewType, IconName> = {
  mindmap: 'mindmap',
  board: 'board',
  kanban: 'kanban',
  pdf: 'pdf',
};

export function MountViewSheet() {
  const { state } = useApp();
  const cardId = state.ui.mountingCardId;
  const card = cardId ? selectCard(state.db, cardId) : undefined;

  // 卡片被删 / id 失效时不渲染，避免出现一个空白抽屉
  if (!card) return null;
  return <MountViewPanel key={card.id} card={card} />;
}

function MountViewPanel({ card }: { card: Card }) {
  const { state, actions, view } = useApp();
  const libraries = view.userLibraries;

  // 目标库优先当前卡的主库；主库是系统库 / 已被删时落到第一个用户主库
  const initialLibraryId = useMemo(() => {
    if (libraries.some((library) => library.id === card.libraryId)) return card.libraryId;
    return libraries[0]?.id ?? null;
  }, [libraries, card.libraryId]);
  const [targetLibraryId, setTargetLibraryId] = useState<string | null>(initialLibraryId);

  const activeLibraryId =
    targetLibraryId && libraries.some((library) => library.id === targetLibraryId)
      ? targetLibraryId
      : initialLibraryId;
  const targetLibrary = libraries.find((library) => library.id === activeLibraryId);
  const views = activeLibraryId ? selectLibraryViews(state.db, activeLibraryId) : [];

  return (
    <Sheet
      open
      onClose={actions.closeMountView}
      title="挂载到整理视图"
      subtitle="选本库视图为直接整理；选其他库视图则自动建立「↗ 跨库软引用」"
    >
      <div className="pb-3">
        {/* 第一步：横滑选库；当前卡主库带「主库」标 */}
        <div
          role="tablist"
          aria-label="选择视图所属主库"
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-b border-line-soft px-4 py-3"
        >
          {libraries.map((library) => {
            const selected = library.id === activeLibraryId;
            const isHome = library.id === card.libraryId;
            return (
              <button
                key={library.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setTargetLibraryId(library.id)}
                aria-label={`查看「${library.title}」的视图${isHome ? '（这张卡片的主库）' : ''}`}
                className={cn(
                  'press inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-caption font-medium transition-colors',
                  selected ? 'bg-ink-900 text-white' : 'bg-paper-deep text-ink-700',
                )}
              >
                <span aria-hidden="true">{library.icon}</span>
                <span className="max-w-[120px] truncate">{library.title}</span>
                {isHome ? (
                  <span
                    className={cn(
                      'shrink-0 rounded px-1 text-micro',
                      selected ? 'bg-jade-500/25 text-jade-300' : 'bg-jade-50 text-jade-700',
                    )}
                  >
                    主库
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* 第二步：当前库的视图列表；已挂载点击移出，未挂载点击挂载 */}
        {libraries.length === 0 ? (
          <div className="px-4 pt-3">
            <EmptyState
              icon={<Icon name="pinView" className="h-6 w-6" />}
              title="还没有主库"
              description="先新建一个主库（自带白板与导图视图），再把卡片挂进去整理。"
              action={
                <Button
                  variant="accent"
                  size="sm"
                  onClick={() => {
                    actions.closeMountView();
                    actions.openNewLibrarySheet(false);
                  }}
                >
                  新建主库
                </Button>
              }
            />
          </div>
        ) : views.length === 0 ? (
          <div className="px-4 pt-3">
            <EmptyState
              icon={<Icon name="pinView" className="h-6 w-6" />}
              title="这个主库还没有视图"
              description="先在主库里新建导图 / 白板 / 看板，再回来把卡片挂上去。"
              action={
                targetLibrary ? (
                  <Button
                    variant="soft"
                    size="sm"
                    onClick={() => {
                      actions.closeMountView();
                      actions.openLibrary(targetLibrary.id);
                    }}
                  >
                    打开「{targetLibrary.title}」
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div className="space-y-1.5 px-4 pt-3">
            {views.map((workspaceView) => {
              const mountedItem = selectViewCardItem(state.db, workspaceView.id, card.id);
              const isCrossLibrary = workspaceView.libraryId !== card.libraryId;
              return (
                <button
                  key={workspaceView.id}
                  type="button"
                  onClick={() =>
                    mountedItem
                      ? actions.unmountViewItem(mountedItem.id)
                      : actions.mountCardToView(workspaceView.id, card.id)
                  }
                  aria-pressed={Boolean(mountedItem)}
                  aria-label={
                    mountedItem
                      ? `从「${workspaceView.title}」移出这张卡片`
                      : `把卡片挂载到「${workspaceView.title}」${isCrossLibrary ? '（跨库软引用）' : ''}`
                  }
                  className={cn(
                    'press flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition-colors',
                    mountedItem
                      ? 'border-accent-200 bg-accent-50 text-accent-700'
                      : 'border-line text-ink-700 hover:bg-paper-deep',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon
                      name={VIEW_ICON_NAMES[workspaceView.viewType]}
                      className={cn('h-4 w-4 shrink-0', mountedItem ? 'text-accent-600' : 'text-ink-400')}
                    />
                    <span className={cn('truncate text-body', mountedItem && 'font-semibold')}>
                      {workspaceView.title}
                    </span>
                    <span className="shrink-0 rounded bg-black/[0.05] px-1.5 text-micro text-ink-500">
                      {VIEW_TYPE_LABELS[workspaceView.viewType]}
                    </span>
                    {isCrossLibrary ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-accent-100/80 px-1.5 text-micro text-accent-700">
                        <Icon name="arrowUpRight" className="h-2.5 w-2.5" strokeWidth={2.2} />
                        跨库引用
                      </span>
                    ) : null}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
                      mountedItem
                        ? 'bg-accent-600 text-white'
                        : 'border border-line-strong text-ink-300',
                    )}
                  >
                    {mountedItem ? <Icon name="check" className="h-3 w-3" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Sheet>
  );
}