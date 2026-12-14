/**
 * P1-4：卡片反向链接与出现位置折叠面板（BacklinksPanel）。
 *
 * 挂在文档编辑器底部（整页与侧栏预览共用），一次聚合：
 * 1. 被哪些卡片通过 `[[` 行内胶囊或 `![[` 全文内嵌引用（含上下文摘要）；
 * 2. 挂载在哪些空间视图（导图 / 白板 / 看板 / PDF）；
 * 3. 与哪些活体交互卡存在 CardBinding 读写绑定。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { ViewIcon } from '@/components/views/ViewIcon';
import { LocalGraphMini } from '@/components/views/GraphView';
import { cn } from '@/components/ui';
import { selectCardBacklinks, selectUnlinkedMentions } from '@/domain/selectors';
import { VIEW_TYPE_LABELS, cardLabel } from '@/domain/types';

export interface BacklinksPanelProps {
  cardId: string;
  onBeforeNavigate?: () => void;
  onHide?: () => void;
}

export function BacklinksPanel({ cardId, onBeforeNavigate, onHide }: BacklinksPanelProps) {
  const { state, actions } = useApp();
  const backlinks = useMemo(() => selectCardBacklinks(state.db, cardId), [state.db, cardId]);
  const unlinked = useMemo(() => selectUnlinkedMentions(state.db, cardId, 8), [state.db, cardId]);
  const [expanded, setExpanded] = useState(true);
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);

  return (
    <section
      id="lumir-card-backlinks"
      aria-label="反向链接与出现位置"
      className="mt-10 border-t border-line-soft pt-5 pb-10"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="press flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-1 py-1 text-left hover:bg-black/[0.03]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Icon
              name={expanded ? 'chevronDown' : 'chevronRight'}
              className="h-3.5 w-3.5 shrink-0 text-ink-400"
            />
            <Icon name="link" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
            <span className="truncate text-[12.5px] font-semibold text-ink-800">出现在这里（反向链接）</span>
            <span className="rounded-full bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-ink-500">
              {backlinks.totalCount}
            </span>
          </div>
          <span className="hidden shrink-0 text-[11px] text-ink-400 sm:inline">
            {backlinks.totalCount === 0
              ? '在正文输入 [[ 可快速引用任意卡片'
              : `${backlinks.mentions.length} 条卡片引用 · ${backlinks.locations.length} 个视图`}
          </span>
        </button>
        {onHide ? (
          <button
            type="button"
            onClick={onHide}
            title="隐藏反向链接面板"
            aria-label="隐藏反向链接面板"
            className="press grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-400 hover:bg-black/[0.05] hover:text-ink-800"
          >
            <Icon name="close" className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {expanded && backlinks.totalCount > 0 ? (
        <div className="mt-3 space-y-4">
          {/* 1. 被其它卡片引用 */}
          {backlinks.mentions.length > 0 ? (
            <div className="space-y-1.5">
              <p className="px-1 text-[11px] font-medium text-ink-400">
                被 {backlinks.mentions.length} 张卡片引用
              </p>
              <div className="space-y-1.5">
                {backlinks.mentions.map((mention) => (
                  <button
                    key={mention.sourceCard.id}
                    type="button"
                    onClick={(e) => {
                      onBeforeNavigate?.();
                      actions.openEditor(mention.sourceCard.id, e.altKey ? 'peek' : undefined, {
                        preserveMode: !e.altKey,
                      });
                    }}
                    className="press block w-full rounded-xl border border-line-soft bg-paper/55 px-3 py-2 text-left transition-colors hover:border-accent-200 hover:bg-accent-50/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-medium text-ink-900">
                        {cardLabel(mention.sourceCard)}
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
                        {mention.context}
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
              <p className="px-1 text-[11px] font-medium text-ink-400">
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
                    className="press inline-flex items-center gap-1.5 rounded-lg border border-line-soft bg-paper/65 px-2.5 py-1.5 text-[12px] text-ink-700 transition-colors hover:border-accent-300 hover:bg-accent-50/50 hover:text-accent-800"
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
              <p className="px-1 text-[11px] font-medium text-ink-400">
                关联交互卡绑定（{backlinks.boundCards.length}）
              </p>
              <div className="flex flex-wrap gap-1.5">
                {backlinks.boundCards.map((entry) => (
                  <button
                    key={`${entry.role}_${entry.card.id}`}
                    type="button"
                    onClick={(e) => {
                      onBeforeNavigate?.();
                      actions.openEditor(entry.card.id, e.altKey ? 'peek' : undefined, {
                        preserveMode: !e.altKey,
                      });
                    }}
                    className="press inline-flex items-center gap-1.5 rounded-lg border border-jade-200/80 bg-jade-50/50 px-2.5 py-1.5 text-[12px] font-medium text-jade-800 hover:bg-jade-100/60"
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
      ) : null}

      {/* 4. 潜在未链接提及（Unlinked Mentions，类似 Obsidian） */}
      {unlinked.length > 0 ? (
        <div className="mt-4 border-t border-line-soft/70 pt-3">
          <button
            type="button"
            onClick={() => setUnlinkedOpen((v) => !v)}
            className="press flex w-full items-center justify-between gap-2 rounded-lg px-1 py-1 text-left hover:bg-black/[0.03]"
          >
            <div className="flex items-center gap-2">
              <Icon
                name={unlinkedOpen ? 'chevronDown' : 'chevronRight'}
                className="h-3.5 w-3.5 text-ink-400"
              />
              <span className="text-[12px] font-medium text-ink-600">未链接提及</span>
              <span className="rounded-full bg-paper-deep px-1.5 py-0.5 font-mono text-[10px] text-ink-500">
                {unlinked.length}
              </span>
            </div>
            <span className="text-[11px] text-ink-400">正文提及本卡标题但尚未双链</span>
          </button>
          {unlinkedOpen ? (
            <div className="mt-2 space-y-1.5">
              {unlinked.map((item) => (
                <button
                  key={item.sourceCard.id}
                  type="button"
                  onClick={(e) => {
                    onBeforeNavigate?.();
                    actions.openEditor(item.sourceCard.id, e.altKey ? 'peek' : undefined, {
                      preserveMode: !e.altKey,
                    });
                  }}
                  className="press block w-full rounded-xl border border-dashed border-line bg-paper/45 px-3 py-2 text-left transition-colors hover:border-accent-200 hover:bg-accent-50/35"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] font-medium text-ink-800">
                      {cardLabel(item.sourceCard)}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-ink-400">{item.sourceLibraryTitle}</span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-ink-500">
                    {item.context}
                  </p>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 5. 局部知识图谱（1–2 跳关系网） */}
      <div className="mt-3 flex items-center justify-between px-1">
        <button
          type="button"
          onClick={() => setGraphOpen((v) => !v)}
          className="press inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink-500 transition-colors hover:bg-black/[0.04] hover:text-ink-900"
        >
          <Icon name="graph" className="h-3.5 w-3.5 text-accent-600" />
          <span>{graphOpen ? '收起局部关系图谱' : '展开局部关系图谱'}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onBeforeNavigate?.();
            actions.openGraphView();
          }}
          className="press inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-ink-400 hover:bg-black/[0.04] hover:text-accent-600"
        >
          <span>全局图谱</span>
          <Icon name="arrowUpRight" className="h-3 w-3" />
        </button>
      </div>
      {graphOpen ? (
        <LocalGraphMini
          cardId={cardId}
          onSelectCard={(targetId) => {
            onBeforeNavigate?.();
            actions.openEditor(targetId, undefined, { preserveMode: true });
          }}
        />
      ) : null}
    </section>
  );
}
