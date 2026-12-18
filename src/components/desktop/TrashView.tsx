/**
 * 桌面「回收站」页面：安全保管所有已软删除（triageStatus === 'trashed'）的卡片。
 * 支持按关键词筛选、单卡一键恢复、单卡彻底清除、全部恢复以及带二次确认的清空回收站。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { EmptyState } from '@/components/ui';
import { selectLibrary, selectTrashedCards } from '@/domain/selectors';
import { cardLabel, isNoteCard } from '@/domain/types';
import { dayKeyOfTimestamp, formatReadableDate, timeOfTimestamp } from '@/lib/date';

export function TrashView() {
  const { state, actions } = useApp();
  const [query, setQuery] = useState('');
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    };
  }, []);

  const trashedCards = useMemo(() => selectTrashedCards(state.db), [state.db]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return trashedCards;
    return trashedCards.filter((card) => {
      const title = cardLabel(card).toLowerCase();
      const body = isNoteCard(card) ? card.payload.text.toLowerCase() : '';
      return title.includes(q) || body.includes(q);
    });
  }, [trashedCards, query]);

  return (
    <section
      aria-label="回收站"
      data-trash-view="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line-soft bg-paper/92 px-6">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="text-[18px] font-semibold tracking-[-0.018em] text-ink-950">回收站</h1>
          <span className="font-mono text-[11.5px] tabular-nums text-ink-400">
            {trashedCards.length} 张已删除卡片
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {trashedCards.length > 0 ? (
            <>
              <button
                type="button"
                onClick={() => actions.restoreCards(trashedCards.map((c) => c.id))}
                className="press inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 hover:border-line-strong hover:text-ink-950"
              >
                <Icon name="restore" className="h-3.5 w-3.5 text-jade-600" />
                <span>全部恢复</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!confirmEmpty) {
                    setConfirmEmpty(true);
                    if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
                    confirmTimerRef.current = window.setTimeout(() => {
                      setConfirmEmpty(false);
                      confirmTimerRef.current = null;
                    }, 3500);
                    return;
                  }
                  if (confirmTimerRef.current !== null) {
                    window.clearTimeout(confirmTimerRef.current);
                    confirmTimerRef.current = null;
                  }
                  setConfirmEmpty(false);
                  actions.emptyTrash();
                }}
                className="press inline-flex h-7 items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 text-[12px] font-medium text-rose-600 hover:bg-rose-100"
              >
                <Icon name="trash" className="h-3.5 w-3.5" />
                <span>{confirmEmpty ? '再点一次确认清空' : '清空回收站'}</span>
              </button>
            </>
          ) : null}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[780px] space-y-4">
          {trashedCards.length > 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 shadow-hairline">
              <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选回收站中的卡片…"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-ink-900 outline-none placeholder:text-ink-400"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="text-ink-400 hover:text-ink-800"
                  aria-label="清空筛选"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          ) : null}

          {filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line bg-surface/60">
              <EmptyState
                className="py-14"
                icon={<Icon name="trash" className="h-5 w-5" />}
                title={trashedCards.length === 0 ? '回收站很干净' : `没有找到「${query}」`}
                description={
                  trashedCards.length === 0
                    ? '删除的卡片会先安全暂存在这里，支持随时一键恢复原主库，不再误删丢失。'
                    : '试试其他关键词，或清空筛选查看全部已删除卡片。'
                }
              />
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((card) => {
                const lib = selectLibrary(state.db, card.libraryId);
                const preview = isNoteCard(card)
                  ? card.payload.text.replace(/\s+/g, ' ').trim().slice(0, 140)
                  : `活体交互卡 · ${card.payload.widgetType}`;
                const stamp = new Date(card.updatedAt);
                const deletedTime = `${formatReadableDate(dayKeyOfTimestamp(card.capturedDate))} · ${timeOfTimestamp(
                  `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')} ${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}`,
                )}`;
                return (
                  <article
                    key={card.id}
                    className="flex items-start justify-between gap-4 rounded-xl border border-line-soft bg-surface p-3.5 shadow-hairline transition-colors hover:border-line-strong"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-[13.5px] font-semibold text-ink-900">
                          {cardLabel(card)}
                        </h3>
                        <span className="shrink-0 rounded bg-paper-deep px-1.5 py-0.5 text-[10.5px] text-ink-500">
                          {lib ? `${lib.icon} ${lib.title}` : '📥 未归类'}
                        </span>
                      </div>
                      {preview ? (
                        <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-ink-500">
                          {preview}
                        </p>
                      ) : null}
                      <p className="mt-1.5 font-mono text-[10.5px] text-ink-400">{deletedTime}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => actions.restoreCards([card.id])}
                        className="press inline-flex h-7 items-center gap-1 rounded-lg border border-jade-200 bg-jade-50 px-2.5 text-[11.5px] font-medium text-jade-700 hover:bg-jade-100"
                      >
                        <Icon name="restore" className="h-3.5 w-3.5" />
                        恢复
                      </button>
                      <button
                        type="button"
                        onClick={() => actions.purgeCards([card.id])}
                        title="彻底清除（不可撤销后将永久移除）"
                        className="press grid h-7 w-7 place-items-center rounded-lg border border-line text-ink-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                        aria-label={`彻底删除 ${cardLabel(card)}`}
                      >
                        <Icon name="trash" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
