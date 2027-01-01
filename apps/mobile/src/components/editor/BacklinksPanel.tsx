/**
 * P1-4：卡片反向链接与出现位置面板（BacklinksPanel）。
 *
 * 默认以 `sheet` 模式挂载在编辑器底部弹出框内（保持正文纯粹白纸，无冗余折叠条）；
 * 保留可选 `inline` 模式供其他场景复用。
 *
 * 一次聚合：
 * 1. 被哪些卡片通过 `[[` 行内胶囊或 `![[` 全文内嵌引用（含上下文摘要）；
 * 2. 挂载在哪些空间视图（导图 / 白板 / 看板 / PDF）；
 * 3. 与哪些活体交互卡存在 CardBinding 读写绑定。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { ViewIcon } from '@/components/views/ViewIcon';
import { getActiveBacklinksActions, getLocalGraphComponent } from '@/extension-host/registry';
import { cn } from '@/components/ui';
import { selectCardBacklinks, selectUnlinkedMentions } from '@lumir/core/domain/selectors';
import { VIEW_TYPE_LABELS, cardLabel } from '@lumir/core/domain/types';

export interface BacklinksPanelProps {
  cardId: string;
  onBeforeNavigate?: () => void;
  /** `sheet`（默认）：直接展开在底部弹出框中；`inline`：文档内折叠展示。 */
  variant?: 'inline' | 'sheet';
}

export function BacklinksPanel({ cardId, onBeforeNavigate, variant = 'sheet' }: BacklinksPanelProps) {
  const { state, actions } = useApp();
  const backlinks = useMemo(() => selectCardBacklinks(state.db, cardId), [state.db, cardId]);
  const unlinked = useMemo(() => selectUnlinkedMentions(state.db, cardId, 8), [state.db, cardId]);
  const [expanded, setExpanded] = useState(true);
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);

  const isSheet = variant === 'sheet';

  const body =
    backlinks.totalCount === 0 ? (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong/80 bg-paper/40 px-5 py-7 text-center">
        <span className="mb-2 grid h-9 w-9 place-items-center rounded-xl bg-surface text-ink-300 shadow-hairline">
          <Icon name="link" className="h-4.5 w-4.5" />
        </span>
        <p className="text-caption font-medium text-ink-600">暂无反向链接与挂载视图</p>
        <p className="mt-1 text-micro leading-relaxed text-ink-400">
          在正文输入 <code className="rounded bg-paper-deep px-1 py-0.5 font-mono">[[</code> 可快速引用任意卡片，或点击下方挂载到空间视图。
        </p>
      </div>
    ) : (
      <div className="space-y-4">
        {/* 1. 被其它卡片引用 */}
        {backlinks.mentions.length > 0 ? (
          <div className="space-y-1.5">
            <p className="px-0.5 text-[11.5px] font-semibold text-ink-500">
              被 {backlinks.mentions.length} 张卡片引用
            </p>
            <div className="space-y-1.5">
              {backlinks.mentions.map((mention) => (
                <button
                  key={mention.sourceCard.id}
                  type="button"
                  onClick={() => {
                    onBeforeNavigate?.();
                    actions.openEditor(mention.sourceCard.id, undefined, { preserveMode: true });
                  }}
                  className="press block w-full rounded-xl border border-line-soft bg-paper/60 px-3 py-2.5 text-left transition-colors hover:border-accent-200 hover:bg-accent-50/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-ink-900">
                      {renderMathPlainText(cardLabel(mention.sourceCard), `bl_t_${mention.sourceCard.id}`)}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-medium',
                          mention.kind === 'embed'
                            ? 'bg-accent-50 text-accent-700'
                            : 'bg-black/[0.05] text-ink-500',
                        )}
                      >
                        {mention.kind === 'embed' ? '全文内嵌' : '行内双链'}
                      </span>
                      <span className="text-[10.5px] text-ink-400">{mention.sourceLibraryTitle}</span>
                    </div>
                  </div>
                  {mention.context ? (
                    <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-ink-500">
                      {renderMathPlainText(mention.context, `bl_ctx_${mention.sourceCard.id}`)}
                    </p>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* 2. 挂载在哪些空间视图 */}
        {backlinks.locations.length > 0 ? (
          <div className="space-y-1.5">
            <p className="px-0.5 text-[11.5px] font-semibold text-ink-500">
              挂载在 {backlinks.locations.length} 个空间视图
            </p>
            <div className="flex flex-wrap gap-1.5">
              {backlinks.locations.map((loc) => (
                <button
                  key={`${loc.viewId}_${loc.itemId}`}
                  type="button"
                  onClick={() => {
                    onBeforeNavigate?.();
                    actions.openView(loc.viewId, {
                      pdfPage: loc.page,
                      highlightCardId: loc.viewType === 'pdf' ? cardId : undefined,
                      boardItemId: loc.viewType === 'board' ? loc.itemId : undefined,
                      nodeItemId: loc.nodeItemId ?? undefined,
                    });
                  }}
                  className="press inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-line-soft bg-paper/65 px-3 py-1.5 text-[12.5px] text-ink-700 transition-colors hover:border-accent-300 hover:bg-accent-50/50 hover:text-accent-800"
                >
                  <ViewIcon
                    viewType={loc.viewType}
                    className={cn(
                      'h-3.5 w-3.5',
                      loc.viewType === 'pdf' ? 'text-rose-500' : 'text-ink-400',
                    )}
                  />
                  <span className="font-medium">{loc.viewTitle}</span>
                  <span className="text-[10.5px] text-ink-400">
                    {VIEW_TYPE_LABELS[loc.viewType]}
                    {loc.page ? ` · P.${loc.page}` : ''}
                    {loc.sectionTitle ? ` · ${loc.sectionTitle}` : ''}
                    {loc.nodeTitle ? ` · ${loc.nodeTitle}` : ''}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* 3. 活体交互卡读写绑定 */}
        {backlinks.boundCards.length > 0 ? (
          <div className="space-y-1.5">
            <p className="px-0.5 text-[11.5px] font-semibold text-ink-500">
              关联交互卡绑定（{backlinks.boundCards.length}）
            </p>
            <div className="flex flex-wrap gap-1.5">
              {backlinks.boundCards.map((entry) => (
                <button
                  key={`${entry.role}_${entry.card.id}`}
                  type="button"
                  onClick={() => {
                    onBeforeNavigate?.();
                    actions.openEditor(entry.card.id, undefined, { preserveMode: true });
                  }}
                  className="press inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-jade-200/80 bg-jade-50/50 px-3 py-1.5 text-[12.5px] font-medium text-jade-800 hover:bg-jade-100/60"
                >
                  <Icon name="sparkles" className="h-3.5 w-3.5 text-jade-600" />
                  <span>{cardLabel(entry.card)}</span>
                  <span className="text-[10.5px] opacity-75">
                    {entry.permission === 'read_write' ? '双向回写' : '只读引用'}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );

  const extras = (
    <>
      {/* 4. 潜在未链接提及（Obsidian 级一键转为双链） */}
      {unlinked.length > 0 ? (
        <div className="mt-4 border-t border-line-soft/70 pt-3">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setUnlinkedOpen((v) => !v)}
              className="press flex min-h-[38px] min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-1 text-left active:bg-black/[0.03]"
            >
              <Icon
                name={unlinkedOpen ? 'chevronDown' : 'chevronRight'}
                className="h-3.5 w-3.5 shrink-0 text-ink-400"
              />
              <span className="text-[12.5px] font-semibold text-ink-700">未链接提及</span>
              <span className="rounded-full bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-500">
                {unlinked.length}
              </span>
            </button>
            {unlinkedOpen && unlinked.length > 1 ? (
              <button
                type="button"
                onClick={() => {
                  for (const item of unlinked) {
                    actions.linkUnlinkedMention(item.sourceCard.id, cardId, item.matchedTerm);
                  }
                }}
                className="press inline-flex min-h-[32px] shrink-0 items-center rounded-lg border border-accent-200 bg-accent-50 px-2.5 text-[11.5px] font-medium text-accent-700 active:bg-accent-100"
              >
                全部链接
              </button>
            ) : null}
          </div>
          {unlinkedOpen ? (
            <div className="mt-2 space-y-2">
              {unlinked.map((item) => (
                <div
                  key={item.sourceCard.id}
                  className="rounded-xl border border-dashed border-line bg-paper/45 px-3 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onBeforeNavigate?.();
                        actions.openEditor(item.sourceCard.id, undefined, { preserveMode: true });
                      }}
                      className="min-w-0 flex-1 truncate text-left text-[12.5px] font-medium text-ink-800 active:text-accent-700"
                    >
                      {renderMathPlainText(cardLabel(item.sourceCard), `ul_t_${item.sourceCard.id}`)}
                    </button>
                    <button
                      type="button"
                      onClick={() => actions.linkUnlinkedMention(item.sourceCard.id, cardId, item.matchedTerm)}
                      title={`将「${item.matchedTerm}」一键转为 [[双链]]`}
                      className="press inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-accent-300/70 bg-accent-50 px-2.5 text-[11.5px] font-medium text-accent-700 active:bg-accent-600 active:text-white"
                    >
                      <Icon name="link" className="h-3 w-3" />
                      <span>链接</span>
                    </button>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-ink-500">
                    {renderMathPlainText(item.context, `ul_ctx_${item.sourceCard.id}`)}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 5. 局部关系图谱与扩展动作（由已安装的图谱/地图扩展提供；扩展删除时自动隐藏） */}
      {(() => {
        const LocalGraph = getLocalGraphComponent();
        const extActions = getActiveBacklinksActions({
          state,
          actions,
          lang: state.db.prefs.language === 'en' ? 'en' : 'zh',
          t: (zh, en) => (state.db.prefs.language === 'en' ? en : zh),
          cardId,
          onBeforeAction: onBeforeNavigate,
        });
        if (!LocalGraph && extActions.length === 0) return null;
        return (
          <>
            <div className="mt-3 flex items-center justify-between px-0.5">
              {LocalGraph ? (
                <button
                  type="button"
                  onClick={() => setGraphOpen((v) => !v)}
                  className="press inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-ink-500 active:bg-black/[0.04] hover:text-ink-900"
                >
                  <Icon name="graph" className="h-3.5 w-3.5 text-accent-600" />
                  <span>{graphOpen ? '收起局部图谱' : '展开局部图谱'}</span>
                </button>
              ) : (
                <span />
              )}
              {extActions.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={act.run}
                  className="press inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 text-[11.5px] text-ink-400 active:bg-black/[0.04] hover:text-accent-600"
                >
                  <Icon name={act.icon} className="h-3 w-3" />
                  <span>{act.label}</span>
                  <Icon name="arrowUpRight" className="h-3 w-3" />
                </button>
              ))}
            </div>
            {graphOpen && LocalGraph ? (
              <div className="mt-2">
                <LocalGraph
                  cardId={cardId}
                  onSelectCard={(targetId) => {
                    onBeforeNavigate?.();
                    actions.openEditor(targetId, undefined, { preserveMode: true });
                  }}
                />
              </div>
            ) : null}
          </>
        );
      })()}
    </>
  );

  if (isSheet) {
    return (
      <section aria-label="反向链接与出现位置">
        {body}
        {extras}
      </section>
    );
  }

  return (
    <section
      aria-label="反向链接与出现位置"
      className="mt-10 border-t border-line-soft pt-5 pb-10"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="press flex w-full items-center justify-between gap-2 rounded-lg px-1 py-1 text-left hover:bg-black/[0.03]"
      >
        <div className="flex items-center gap-2">
          <Icon
            name={expanded ? 'chevronDown' : 'chevronRight'}
            className="h-3.5 w-3.5 text-ink-400"
          />
          <Icon name="link" className="h-3.5 w-3.5 text-accent-600" />
          <span className="text-[12.5px] font-semibold text-ink-800">出现在这里（反向链接）</span>
          <span className="rounded-full bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-ink-500">
            {backlinks.totalCount}
          </span>
        </div>
        <span className="text-[11px] text-ink-400">
          {backlinks.totalCount === 0
            ? '在正文输入 [[ 可快速引用任意卡片'
            : `${backlinks.mentions.length} 条卡片引用 · ${backlinks.locations.length} 个视图`}
        </span>
      </button>

      {expanded && backlinks.totalCount > 0 ? <div className="mt-3">{body}</div> : null}
      {extras}
    </section>
  );
}
