/**
 * Lumir 2.0 · 右侧伴随栏「目录与反链 / 信息与反链」面板（InspectorInfoPane）
 *
 * 按当前上下文呈现三块核心结构化信息：
 * 1. 文档大纲目录（支持点击平滑滚动高亮目标块）+ 字数统计；
 * 2. 挂载于空间视图（白板 / 导图 / 看板 / PDF，支持点击直达画布或精确 PDF 页码）；
 * 3. 反向链接与局部知识微图（复用 BacklinksPanel，含 LocalGraphMini 力导向微图）。
 */

import { useMemo } from 'react';
import { useApp } from '@/app/store';
import { EDITOR_JUMP_BLOCK_EVENT, type EditorJumpBlockDetail } from '@/app/events';
import { BacklinksPanel } from '@/components/editor/BacklinksPanel';
import { Icon } from '@/components/Icon';
import { ViewIcon } from '@/components/views/ViewIcon';
import { docStats } from '@/domain/richdoc';
import { selectCard, selectCardLocations, selectLibrary, selectView, selectViewCards } from '@/domain/selectors';
import { VIEW_TYPE_LABELS, cardLabel, isNoteCard } from '@/domain/types';

export function InspectorInfoPane() {
  const { state, actions } = useApp();
  const route = state.ui.route;

  // 解析当前聚焦的卡片（优先沉浸文档页，其次侧栏预览中的卡片）
  const activeCardId =
    route.kind === 'doc'
      ? route.cardId
      : state.ui.editorCardId;
  const card = activeCardId ? selectCard(state.db, activeCardId) : undefined;
  const activeView = route.kind === 'view' ? selectView(state.db, route.viewId) : undefined;

  const stats = useMemo(
    () => (card && isNoteCard(card) ? docStats(card.payload.doc) : null),
    [card],
  );
  const locations = useMemo(
    () => (card ? selectCardLocations(state.db, card.id) : []),
    [state.db, card],
  );
  const viewCards = useMemo(
    () => (activeView ? selectViewCards(state.db, activeView.id) : []),
    [state.db, activeView],
  );

  // 若无聚焦卡片但当前在空间视图中：展示当前空间视图的信息与已挂载卡片索引
  if (!card && activeView) {
    const lib = selectLibrary(state.db, activeView.libraryId);
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 text-[12.5px]">
        <div className="space-y-5">
          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
              当前空间视图
            </h3>
            <div className="rounded-xl border border-line bg-paper/75 p-3">
              <div className="flex items-center gap-2">
                <ViewIcon viewType={activeView.viewType} className="h-4 w-4 text-accent-600" />
                <span className="truncate font-semibold text-ink-950">{activeView.title}</span>
              </div>
              <p className="mt-1 font-mono text-[11px] text-ink-400">
                {VIEW_TYPE_LABELS[activeView.viewType]} · {lib ? `${lib.icon} ${lib.title}` : ''} ·{' '}
                {viewCards.length} 张卡片
              </p>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
              已挂载卡片 ({viewCards.length})
            </h3>
            {viewCards.length === 0 ? (
              <p className="text-[12px] text-ink-400">当前视图尚未挂载任何卡片，可点击右上角「＋ 放入卡片」拖入。</p>
            ) : (
              <div className="space-y-1.5">
                {viewCards.map(({ item, card: c }) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => actions.openEditor(c.id, 'peek')}
                    className="press flex w-full items-center justify-between gap-2 rounded-lg border border-line-soft bg-paper/60 px-2.5 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface"
                  >
                    <span className="truncate font-medium text-ink-800">{cardLabel(c)}</span>
                    <span className="shrink-0 text-[11px] text-ink-400">预览</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  if (!card) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <div className="grid h-9 w-9 place-items-center rounded-xl bg-paper-deep text-ink-400">
          <Icon name="list" className="h-4 w-4" />
        </div>
        <p className="text-[13px] font-medium text-ink-700">信息与反链</p>
        <p className="max-w-[220px] text-[12px] leading-relaxed text-ink-400">
          打开任意文档或在列表/画布中选中卡片，即可在此查看目录大纲、挂载视图与反向链接。
        </p>
      </div>
    );
  }

  const homeLib = selectLibrary(state.db, card.libraryId);

  const jumpToBlock = (blockId?: string) => {
    if (!blockId) return;
    window.dispatchEvent(
      new CustomEvent<EditorJumpBlockDetail>(EDITOR_JUMP_BLOCK_EVENT, {
        detail: { cardId: card.id, blockId },
      }),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 text-[12.5px]">
      <div className="space-y-5">
        {/* 卡片概要与字数统计 */}
        <section className="rounded-xl border border-line-soft bg-paper/70 px-3 py-2.5">
          <p className="truncate text-[13px] font-semibold text-ink-950">{cardLabel(card)}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-400">
            <span>{homeLib && !homeLib.isSystem ? `${homeLib.icon} ${homeLib.title}` : '📥 收集箱'}</span>
            {stats ? (
              <>
                <span>·</span>
                <span>{stats.chars.toLocaleString()} 字</span>
                <span>·</span>
                <span>{stats.blocks} 块</span>
              </>
            ) : null}
          </div>
        </section>

        {/* 1. 文档大纲目录 */}
        {stats ? (
          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
              文档目录 ({stats.outline.length})
            </h3>
            {stats.outline.length === 0 ? (
              <p className="text-[12px] text-ink-400">暂无标题。在正文输入 # / ## / ### 即可自动生成目录。</p>
            ) : (
              <div className="space-y-0.5">
                {stats.outline.map((item, idx) => (
                  <button
                    key={item.id ?? idx}
                    type="button"
                    disabled={!item.id}
                    onClick={() => jumpToBlock(item.id)}
                    style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
                    className="press flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-[12px] text-ink-700 transition-colors hover:bg-paper-deep hover:text-ink-950 disabled:opacity-50"
                  >
                    {item.kind === 'section' ? (
                      <Icon name="layers" className="h-3 w-3 shrink-0 text-accent-500" />
                    ) : (
                      <span className="font-mono text-[10px] text-ink-400">H{item.level}</span>
                    )}
                    <span className="min-w-0 flex-1 truncate">{item.text}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : null}

        {/* 2. 挂载于空间视图 */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
              挂载于空间视图 ({locations.length})
            </h3>
            <button
              type="button"
              onClick={() => actions.openMountView(card.id)}
              className="press text-[11px] font-medium text-accent-600 hover:underline"
            >
              ＋ 挂载
            </button>
          </div>
          {locations.length === 0 ? (
            <p className="text-[12px] text-ink-400">尚未挂载到任何白板 / 导图 / 看板 / PDF。</p>
          ) : (
            <div className="space-y-1.5">
              {locations.map((loc) => (
                <button
                  key={`${loc.viewId}_${loc.itemId}`}
                  type="button"
                  onClick={() =>
                    actions.openView(loc.viewId, {
                      pdfPage: loc.page,
                      highlightCardId: loc.viewType === 'pdf' ? card.id : undefined,
                      boardItemId: loc.viewType === 'board' ? loc.itemId : undefined,
                      nodeItemId: loc.nodeItemId ?? undefined,
                    })
                  }
                  className="press flex w-full items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-accent-200 hover:bg-accent-50/40"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ViewIcon viewType={loc.viewType} className="h-3.5 w-3.5 shrink-0 text-ink-500" />
                    <span className="truncate font-medium text-ink-800">{loc.viewTitle}</span>
                    {typeof loc.page === 'number' ? (
                      <span className="shrink-0 rounded bg-rose-50 px-1 py-0.5 font-mono text-[10px] font-semibold text-rose-600">
                        P.{loc.page}
                      </span>
                    ) : null}
                  </span>
                  <Icon name="arrowUpRight" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
                </button>
              ))}
            </div>
          )}
        </section>

        {/* 3. 反向链接与局部关系微图 */}
        <section>
          <BacklinksPanel cardId={card.id} />
        </section>
      </div>
    </div>
  );
}
