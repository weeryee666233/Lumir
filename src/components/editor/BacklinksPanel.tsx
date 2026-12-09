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
import { cn } from '@/components/ui';
import { selectCardBacklinks } from '@/domain/selectors';
import { VIEW_TYPE_LABELS, cardLabel } from '@/domain/types';

export interface BacklinksPanelProps {
  cardId: string;
  onBeforeNavigate?: () => void;
}

export function BacklinksPanel({ cardId, onBeforeNavigate }: BacklinksPanelProps) {
  const { state, actions } = useApp();
  const backlinks = useMemo(() => selectCardBacklinks(state.db, cardId), [state.db, cardId]);
  const [expanded, setExpanded] = useState(true);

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
                    onClick={() => {
                      onBeforeNavigate?.();
                      actions.openEditor(mention.sourceCard.id, 'peek');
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
                    key={`${loc.viewId}_${loc.nodeItemId ?? ''}`}
                    type="button"
                    onClick={() => {
                      onBeforeNavigate?.();
                      actions.openView(loc.viewId);
                      if (loc.nodeItemId) actions.selectViewNode(loc.nodeItemId);
                    }}
                    className="press inline-flex items-center gap-1.5 rounded-lg border border-line-soft bg-paper/65 px-2.5 py-1.5 text-[12px] text-ink-700 transition-colors hover:border-accent-300 hover:bg-accent-50/50 hover:text-accent-800"
                  >
                    <ViewIcon viewType={loc.viewType} className="h-3.5 w-3.5 text-ink-400" />
                    <span className="font-medium">{loc.viewTitle}</span>
                    <span className="text-[10.5px] text-ink-400">
                      {VIEW_TYPE_LABELS[loc.viewType]}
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
                    onClick={() => {
                      onBeforeNavigate?.();
                      actions.openEditor(entry.card.id, 'peek');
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
    </section>
  );
}
