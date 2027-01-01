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
import { AmbientRelatedPane } from '@/components/editor/AmbientRelatedPane';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { ViewIcon } from '@/components/views/ViewIcon';
import { docStats } from '@lumir/core/domain/richdoc';
import { selectCard, selectCardLocations, selectLibrary, selectView, selectViewCards } from '@lumir/core/domain/selectors';
import { cardLabel, isNoteCard } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';
import { getActiveInspectorActions } from '@/extension-host/registry';

export function InspectorInfoPane() {
  const { state, actions } = useApp();
  const { t, viewType } = useI18n();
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
              {t('当前空间视图', 'Current View')}
            </h3>
            <div className="rounded-xl border border-line bg-paper/75 p-3">
              <div className="flex items-center gap-2">
                <ViewIcon viewType={activeView.viewType} className="h-4 w-4 text-accent-600" />
                <span className="truncate font-semibold text-ink-950">{activeView.title}</span>
              </div>
              <p className="mt-1 font-mono text-[11px] text-ink-400">
                {viewType(activeView.viewType)} · {lib ? `${lib.icon} ${lib.title}` : ''} ·{' '}
                {t(`${viewCards.length} 张卡片`, `${viewCards.length} cards`)}
              </p>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
              {t('已挂载卡片', 'Mounted Cards')} ({viewCards.length})
            </h3>
            {viewCards.length === 0 ? (
              <p className="text-[12px] text-ink-400">
                {t(
                  '当前视图尚未挂载任何卡片，可点击右上角「＋ 放入卡片」拖入。',
                  'No cards mounted yet. Click "+ Add Card" to place cards here.',
                )}
              </p>
            ) : (
              <div className="space-y-1.5">
                {viewCards.map(({ item, card: c }) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => actions.openEditor(c.id, 'peek')}
                    className="press flex w-full items-center justify-between gap-2 rounded-lg border border-line-soft bg-paper/60 px-2.5 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface"
                  >
                    <span className="truncate font-medium text-ink-800">
                      {renderMathPlainText(cardLabel(c), `insp_vc_${c.id}`)}
                    </span>
                    <span className="shrink-0 text-[11px] text-ink-400">{t('预览', 'Peek')}</span>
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
        <p className="text-[13px] font-medium text-ink-700">{t('信息与反链', 'Info & Backlinks')}</p>
        <p className="max-w-[220px] text-[12px] leading-relaxed text-ink-400">
          {t(
            '打开任意文档或在列表/画布中选中卡片，即可在此查看目录大纲、挂载视图与反向链接。',
            'Open a note or select a card to view its outline, linked views, and backlinks.',
          )}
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
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink-950">
              {renderMathPlainText(cardLabel(card), `insp_title_${card.id}`)}
            </p>
            {getActiveInspectorActions({
              state,
              actions,
              lang: state.db.prefs.language === 'en' ? 'en' : 'zh',
              t,
              cardId: card.id,
            }).map((act) => (
              <button
                key={act.id}
                type="button"
                onClick={act.run}
                title={act.title ?? act.label}
                className="press inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[10.5px] font-medium text-ink-600 transition-colors hover:border-accent-300 hover:text-accent-700"
              >
                <Icon name={act.icon} className="h-3 w-3" />
                <span>{act.label}</span>
              </button>
            ))}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-400">
            <span>{homeLib && !homeLib.isSystem ? `${homeLib.icon} ${homeLib.title}` : t('📥 收集箱', '📥 Inbox')}</span>
            {stats ? (
              <>
                <span>·</span>
                <span>{t(`${stats.chars.toLocaleString()} 字`, `${stats.chars.toLocaleString()} chars`)}</span>
                <span>·</span>
                <span>{t(`${stats.blocks} 块`, `${stats.blocks} blocks`)}</span>
              </>
            ) : null}
          </div>
        </section>

        {/* 1. 文档大纲目录 */}
        {stats ? (
          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
              {t('文档目录', 'Outline')} ({stats.outline.length})
            </h3>
            {stats.outline.length === 0 ? (
              <p className="text-[12px] text-ink-400">
                {t('暂无标题。在正文输入 # / ## / ### 即可自动生成目录。', 'No headings yet. Type # / ## / ### to build an outline.')}
              </p>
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
                    <span className="min-w-0 flex-1 truncate">
                      {renderMathPlainText(item.text, `insp_ol_${item.id ?? idx}`)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : null}

        {/* 2. 反向链接、挂载视图与微图（已合并至 BacklinksPanel，避免重复渲染） */}

        {/* 3. 静默语义联想（Ambient Context） */}
        <AmbientRelatedPane cardId={card.id} />

        {/* 4. 反向链接与局部关系微图 */}
        <section>
          <BacklinksPanel cardId={card.id} />
        </section>
      </div>
    </div>
  );
}
