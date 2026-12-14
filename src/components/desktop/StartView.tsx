/**
 * Lumir 2.0 · 起始页（Start / Home）
 *
 * 极度安静的启动画布，不做仪表盘或 KPI 堆砌：
 * 1. 极简日期与问候；
 * 2. 核心 C 位：暖纸快速捕捉卡片（支持 #标签 联想、一键切存入库、「⤢ 展开写长文」携带草稿直入沉浸文档页、⌘↵ 无感存入）；
 * 3. 最近访问（4 格清爽卡片，真实随点击动态置顶更新）；
 * 4. 今日记录轻流（写完即刻可见，点击进沉浸文档页，Alt+点击 侧栏预览）。
 */

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApp, useCaptureDraft } from '@/app/store';
import { CardView } from '@/components/cards/CardView';
import { Icon } from '@/components/Icon';
import { ViewIcon } from '@/components/views/ViewIcon';
import { cn } from '@/components/ui';
import {
  selectCard,
  selectDayActivity,
  selectLibrary,
  selectView,
  selectVisibleCards,
} from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, VIEW_TYPE_LABELS, cardLabel, type ViewType } from '@/domain/types';
import { formatReadableDate, todayKey } from '@/lib/date';
import { MOD_ENTER } from '@/lib/platform';

const VIEW_BADGE_TONE: Record<ViewType, string> = {
  board: 'bg-accent-50 text-accent-600',
  mindmap: 'bg-jade-50 text-jade-700',
  kanban: 'bg-amber-50 text-amber-700',
  pdf: 'bg-rose-50 text-rose-600',
};

function formatRelative(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 2 * 86_400_000) return '昨天';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function StartView() {
  const { state, actions, view } = useApp();
  const { captureText, setCaptureText } = useCaptureDraft();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [destLibId, setDestLibId] = useState<string>(() =>
    state.db.prefs.captureTarget === 'vault' && view.currentVaultId !== UNCATEGORIZED_LIB_ID
      ? view.currentVaultId
      : UNCATEGORIZED_LIB_ID,
  );
  const [savedFlash, setSavedFlash] = useState(0);

  const today = todayKey();
  const readableToday = formatReadableDate(today, today);
  const todayEntries = useMemo(() => selectDayActivity(state.db, today), [state.db, today]);

  // 最近访问（优先用真实访问记录，不足 4 条时用最近活跃的空间视图与文档补足）
  const recentCardsAndViews = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ kind: 'doc' | 'view'; id: string; visitedAt: number }> = [];

    for (const item of state.ui.recentItems) {
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) continue;
      if (item.kind === 'view') {
        if (!selectView(state.db, item.id)) continue;
      } else {
        const card = selectCard(state.db, item.id);
        if (!card || card.triageStatus === 'trashed') continue;
      }
      seen.add(key);
      out.push(item);
      if (out.length >= 4) return out;
    }

    // 首次启动无访问历史时，补足最近更新的视图与卡片
    const fallbackPool: Array<{ kind: 'doc' | 'view'; id: string; visitedAt: number }> = [
      ...state.db.views.map((v) => ({ kind: 'view' as const, id: v.id, visitedAt: v.updatedAt })),
      ...selectVisibleCards(state.db)
        .slice(0, 8)
        .map((c) => ({ kind: 'doc' as const, id: c.id, visitedAt: c.updatedAt })),
    ].sort((a, b) => b.visitedAt - a.visitedAt);

    for (const item of fallbackPool) {
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= 4) break;
    }
    return out;
  }, [state.db, state.ui.recentItems]);

  const effectiveDestId =
    destLibId === UNCATEGORIZED_LIB_ID || selectLibrary(state.db, destLibId)
      ? destLibId
      : UNCATEGORIZED_LIB_ID;

  const handleSubmit = () => {
    if (!captureText.trim()) return;
    actions.sendCapture({ libraryId: effectiveDestId, folderId: null });
    setSavedFlash((n) => n + 1);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleExpandToDoc = () => {
    actions.openComposer({ libraryId: effectiveDestId, folderId: null });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.preventDefault();
      handleSubmit();
    }
  };

  const canSend = captureText.trim().length > 0;

  return (
    <section
      aria-label="起始页"
      data-start-view="true"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-paper px-6 py-9"
    >
      <div className="mx-auto w-full max-w-[760px] space-y-7 animate-view-in">
        {/* 1. 安静克制的日期与问候 */}
        <div>
          <p className="text-[11.5px] font-medium text-ink-400">{readableToday}</p>
          <h1 className="mt-0.5 text-[22px] font-semibold tracking-[-0.02em] text-ink-950">
            记下此刻所想
          </h1>
        </div>

        {/* 2. 核心 C 位：暖纸快速捕捉卡片 */}
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-hairline transition-colors focus-within:border-accent-400 focus-within:shadow-card">
          <textarea
            ref={textareaRef}
            rows={3}
            value={captureText}
            onChange={(e) => setCaptureText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`无感记下想法、摘录或待办…\n敲两句按 ${MOD_ENTER} 存入，想写长文点右下角「展开写长文」直入沉浸文档页`}
            aria-label="快速记录"
            className="paper-write w-full resize-none bg-transparent text-[14px] leading-relaxed text-ink-950 outline-none placeholder:text-ink-400"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5">
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-500">
              <span>存入</span>
              <select
                value={effectiveDestId}
                onChange={(e) => setDestLibId(e.target.value)}
                aria-label="选择存入主库"
                className="h-6 cursor-pointer rounded-md border border-line-soft bg-paper-deep px-1.5 text-[11.5px] font-medium text-ink-800 outline-none hover:border-line-strong"
              >
                <option value={UNCATEGORIZED_LIB_ID}>📥 收集箱</option>
                {view.userLibraries.map((lib) => (
                  <option key={lib.id} value={lib.id}>
                    {lib.icon} {lib.title}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-center gap-1.5">
              {savedFlash > 0 ? (
                <span
                  key={savedFlash}
                  className="animate-check-pop mr-1 inline-flex items-center gap-1 text-[11.5px] font-medium text-jade-700"
                >
                  <Icon name="check" className="h-3 w-3" strokeWidth={2.5} />
                  已存入
                </span>
              ) : null}

              <button
                type="button"
                onClick={handleExpandToDoc}
                title="携带当前草稿直接跳转至沉浸式文档编辑页"
                className="press inline-flex h-[26px] items-center gap-1 rounded-md px-2.5 text-[11.5px] font-medium text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
              >
                <Icon name="expand" className="h-3 w-3 opacity-75" />
                <span>展开写长文</span>
              </button>

              <button
                type="button"
                onClick={handleSubmit}
                disabled={!canSend}
                className="press inline-flex h-[26px] items-center gap-1 rounded-md bg-ink-950 px-3 text-[11.5px] font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-35"
              >
                <span>记下</span>
                <span className="font-mono text-[10px] opacity-75">{MOD_ENTER}</span>
              </button>
            </div>
          </div>
        </div>

        {/* 3. 最近访问（4 格清爽卡片） */}
        {recentCardsAndViews.length > 0 ? (
          <section aria-label="最近访问">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-[12px] font-semibold tracking-wide text-ink-500">最近访问</h2>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {recentCardsAndViews.map((item) => {
                if (item.kind === 'view') {
                  const v = selectView(state.db, item.id);
                  if (!v) return null;
                  const lib = selectLibrary(state.db, v.libraryId);
                  return (
                    <button
                      key={`view_${v.id}`}
                      type="button"
                      onClick={() => actions.openView(v.id)}
                      className="press group flex flex-col justify-between gap-2.5 rounded-xl border border-line bg-surface p-3 text-left shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            'grid h-7 w-7 shrink-0 place-items-center rounded-lg',
                            VIEW_BADGE_TONE[v.viewType],
                          )}
                        >
                          <ViewIcon viewType={v.viewType} className="h-3.5 w-3.5" />
                        </span>
                        <span className="font-mono text-[10.5px] tabular-nums text-ink-400">
                          {formatRelative(item.visitedAt)}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-ink-950 group-hover:text-accent-700">
                          {v.title}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-ink-400">
                          {lib && !lib.isSystem ? `${lib.icon} ${lib.title} · ` : ''}
                          {VIEW_TYPE_LABELS[v.viewType]}
                        </div>
                      </div>
                    </button>
                  );
                }

                const card = selectCard(state.db, item.id);
                if (!card) return null;
                const lib = selectLibrary(state.db, card.libraryId);
                return (
                  <button
                    key={`doc_${card.id}`}
                    type="button"
                    onClick={(event) => {
                      if (event.altKey) {
                        actions.openEditor(card.id, 'peek');
                      } else {
                        actions.openEditor(card.id, 'full');
                      }
                    }}
                    className="press group flex flex-col justify-between gap-2.5 rounded-xl border border-line bg-surface p-3 text-left shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                        <Icon
                          name={card.cardType === 'interactive' ? 'calculator' : 'file'}
                          className="h-3.5 w-3.5"
                        />
                      </span>
                      <span className="font-mono text-[10.5px] tabular-nums text-ink-400">
                        {formatRelative(item.visitedAt)}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-semibold text-ink-950 group-hover:text-accent-700">
                        {cardLabel(card)}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-ink-400">
                        {lib && !lib.isSystem ? `${lib.icon} ${lib.title}` : '📥 收集箱'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* 4. 今日记录轻流 */}
        <section aria-label="今日记录" className="pt-1">
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="text-[12px] font-semibold text-ink-500">今日记录</h2>
              <span className="font-mono text-[11px] tabular-nums text-ink-400">
                {todayEntries.length}
              </span>
            </div>
            <button
              type="button"
              onClick={actions.openAllStream}
              className="press inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] text-ink-400 transition-colors hover:bg-black/[0.04] hover:text-ink-900"
            >
              <span>全部笔记</span>
              <Icon name="arrowUpRight" className="h-3 w-3" />
            </button>
          </div>

          {todayEntries.length > 0 ? (
            <div className="space-y-2">
              {todayEntries.map((entry, idx) => (
                <CardView
                  key={entry.card.id}
                  card={entry.card}
                  variant="stream"
                  contextLibraryId={null}
                  dateMode="time"
                  index={idx}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-line bg-surface/50 py-10 text-center text-[12.5px] text-ink-400">
              今天还没有记录，在上方写下第一条吧
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
