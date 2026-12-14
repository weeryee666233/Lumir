/**
 * Lumir 2.0 · 收集箱（Inbox / 零摩擦分诊台）
 *
 * 核心定位：所有 ⌘N 随手记的默认暂存港湾，专注「快速判断归属、把数字清零」：
 * - 44px 局部选项栏：标题 + 琥珀计数 + 轻筛选（>5 条时显示）+ 「⚡ 逐条整理（键盘流）」+ 多选 + •••（正序/倒序、AI 生成归库提案）；
 * - 键盘流分诊模式：J/K 切换焦点卡片、M 唤起归库选择器、E 沉浸编辑、D 移入回收站（可撤销）、Esc 退出；
 * - 每张卡自带醒目「归入主库 ▾」直达按钮；清空态展示安静的 Inbox Zero。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { CardView } from '@/components/cards/CardView';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectCardTags, selectCardsByLibrary } from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID } from '@/domain/types';
import { dayKeyOfTimestamp, todayKey } from '@/lib/date';
import { modShortcut } from '@/lib/platform';

type InboxFilter = 'all' | 'today' | 'tagged';
type InboxSort = 'desc' | 'asc';

export function InboxView() {
  const { state, actions } = useApp();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [sortOrder, setSortOrder] = useState<InboxSort>('desc');
  const [triageMode, setTriageMode] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const selectionActive = state.ui.selectedCardIds.length > 0;
  const today = todayKey();

  const allInboxCards = useMemo(
    () => selectCardsByLibrary(state.db, UNCATEGORIZED_LIB_ID),
    [state.db],
  );

  const visibleCards = useMemo(() => {
    let list = allInboxCards.slice();
    if (filter === 'today') {
      list = list.filter((c) => dayKeyOfTimestamp(c.capturedDate) === today);
    } else if (filter === 'tagged') {
      list = list.filter((c) => selectCardTags(c).length > 0);
    }
    list.sort((a, b) => (sortOrder === 'desc' ? b.createdAt - a.createdAt : a.createdAt - b.createdAt));
    return list;
  }, [allInboxCards, filter, sortOrder, today]);

  useEffect(() => {
    if (visibleCards.length === 0) {
      setTriageMode(false);
      setActiveIdx(0);
    } else if (activeIdx >= visibleCards.length) {
      setActiveIdx(Math.max(0, visibleCards.length - 1));
    }
  }, [visibleCards.length, activeIdx]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [moreOpen]);

  // 键盘流逐条分诊（J/K 切换 · M 归库 · E 编辑 · D 删除 · Esc 退出）
  useEffect(() => {
    if (!triageMode || visibleCards.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (state.ui.searchOpen || state.ui.captureSheetOpen || state.ui.settingsOpen) return;

      const key = event.key.toLowerCase();
      const focusedCard = visibleCards[activeIdx];
      if (!focusedCard) return;

      if (key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIdx((prev) => Math.min(visibleCards.length - 1, prev + 1));
      } else if (key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIdx((prev) => Math.max(0, prev - 1));
      } else if (key === 'm') {
        event.preventDefault();
        const host = cardRefs.current.get(focusedCard.id);
        const rect = host?.getBoundingClientRect();
        if (rect) {
          actions.openLibraryPopover(focusedCard.id, Math.min(rect.right - 220, window.innerWidth - 240), rect.top + 42);
        } else {
          actions.openMoveLibrary(focusedCard.id);
        }
      } else if (key === 'e' || event.key === 'Enter') {
        event.preventDefault();
        actions.openEditor(focusedCard.id, 'full');
      } else if (key === 'd' || event.key === 'Backspace') {
        event.preventDefault();
        actions.deleteCard(focusedCard.id);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setTriageMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    triageMode,
    visibleCards,
    activeIdx,
    actions,
    state.ui.searchOpen,
    state.ui.captureSheetOpen,
    state.ui.settingsOpen,
  ]);

  // 聚焦卡片自动滚入视野
  useEffect(() => {
    if (!triageMode) return;
    const card = visibleCards[activeIdx];
    if (!card) return;
    cardRefs.current.get(card.id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [triageMode, activeIdx, visibleCards]);

  const toggleMultiSelect = () => {
    if (selectionActive) {
      actions.clearSelection();
      return;
    }
    const first = visibleCards[0];
    if (first) actions.startSelection(first.id);
  };

  return (
    <section
      aria-label="收集箱"
      data-inbox-view="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      {/* 页面局部选项栏（44px） */}
      <div className="flex h-11 shrink-0 items-center border-b border-line-soft px-6">
        <div className="mx-auto flex w-full max-w-[780px] items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="shrink-0 text-[15.5px] font-semibold tracking-[-0.015em] text-ink-950">
              收集箱
            </h1>
            {allInboxCards.length > 0 ? (
              <span className="shrink-0 rounded-md bg-amber-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-amber-800 ring-1 ring-amber-200/75">
                {allInboxCards.length} 待归库
              </span>
            ) : null}

            {/* 仅当卡片 > 5 时展示轻筛选分段，少量卡片保持极简 */}
            {allInboxCards.length > 5 ? (
              <div className="ml-1 inline-flex items-center rounded-lg bg-black/[0.045] p-0.5 text-[11.5px]">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'today', label: '今日' },
                    { id: 'tagged', label: '含标签' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={cn(
                      'press h-6 rounded-md px-2 font-medium transition-colors',
                      filter === item.id
                        ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                        : 'text-ink-500 hover:text-ink-800',
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {allInboxCards.length > 0 ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setTriageMode((prev) => !prev);
                  setActiveIdx(0);
                }}
                aria-pressed={triageMode}
                className={cn(
                  'press inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[12px] font-medium transition-colors',
                  triageMode
                    ? 'bg-ink-950 text-surface'
                    : 'border border-line bg-surface text-ink-700 hover:border-line-strong hover:text-ink-950',
                )}
              >
                <span>{triageMode ? '退出逐条整理' : '⚡ 逐条整理'}</span>
              </button>

              <button
                type="button"
                onClick={toggleMultiSelect}
                className={cn(
                  'press inline-flex h-7 items-center rounded-md px-2 text-[12px] font-medium transition-colors',
                  selectionActive
                    ? 'bg-accent-50 text-accent-700'
                    : 'text-ink-600 hover:bg-black/[0.05] hover:text-ink-950',
                )}
              >
                {selectionActive ? '取消多选' : '多选'}
              </button>

              <div ref={moreRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMoreOpen((prev) => !prev)}
                  aria-label="收集箱更多操作"
                  aria-expanded={moreOpen}
                  className="press grid h-7 w-7 place-items-center rounded-md text-ink-500 hover:bg-black/[0.05] hover:text-ink-950"
                >
                  <Icon name="more" className="h-4 w-4" />
                </button>
                {moreOpen ? (
                  <div
                    role="menu"
                    className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
                        setMoreOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <Icon name="clock" className="h-3.5 w-3.5 text-ink-400" />
                      <span>{sortOrder === 'desc' ? '按最早创建正序' : '按最新创建倒序'}</span>
                    </button>
                    <div className="my-1 h-px bg-line-soft" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false);
                        actions.openAiSheet({
                          scope: 'vault',
                          initialPrompt:
                            '请帮我逐条审阅收集箱里的待归库卡片，给出最合适的主库与文件夹归属提案。',
                          autoSend: true,
                        });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-accent-700 hover:bg-accent-50"
                    >
                      <Icon name="sparkles" className="h-3.5 w-3.5 text-accent-600" />
                      <span>用 Lumir AI 生成归库提案</span>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* 卡片列表区 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[780px] space-y-2.5 animate-view-in">
          {visibleCards.length === 0 ? (
            <div className="py-20 text-center">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-jade-50 text-jade-600">
                <Icon name="check" className="h-6 w-6" strokeWidth={2.4} />
              </div>
              <h2 className="mt-3 text-[15px] font-semibold text-ink-950">
                {allInboxCards.length === 0 ? '收集箱已清空' : '当前筛选下无待归库卡片'}
              </h2>
              <p className="mt-1 text-[12.5px] text-ink-400">
                {allInboxCards.length === 0
                  ? `所有碎片都已各归其位。随时按 ${modShortcut('N')} 记下新想法。`
                  : '可以切回「全部」查看其余待归库记录。'}
              </p>
              {filter !== 'all' ? (
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className="press mt-3 inline-flex h-7 items-center rounded-md border border-line bg-surface px-3 text-[12px] font-medium text-ink-700 hover:border-line-strong"
                >
                  查看全部收集箱
                </button>
              ) : null}
            </div>
          ) : (
            visibleCards.map((card, idx) => (
              <div
                key={card.id}
                ref={(node) => {
                  if (node) cardRefs.current.set(card.id, node);
                  else cardRefs.current.delete(card.id);
                }}
                onMouseEnter={() => {
                  if (triageMode) setActiveIdx(idx);
                }}
              >
                <CardView
                  card={card}
                  variant="stream"
                  contextLibraryId={UNCATEGORIZED_LIB_ID}
                  dateMode="datetime"
                  index={idx}
                  inboxMode
                  triageFocused={triageMode && idx === activeIdx}
                />
              </div>
            ))
          )}
        </div>
      </div>

      {/* 键盘流分诊底部提示条 */}
      {triageMode && visibleCards.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-line bg-surface px-4 py-2 text-[11.5px] text-ink-500">
          <span>
            <kbd className="rounded border border-line bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-800">
              J
            </kbd>{' '}
            /{' '}
            <kbd className="rounded border border-line bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-800">
              K
            </kbd>{' '}
            切换卡片
          </span>
          <span>
            <kbd className="rounded border border-line bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-800">
              M
            </kbd>{' '}
            归入主库
          </span>
          <span>
            <kbd className="rounded border border-line bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-800">
              E
            </kbd>{' '}
            打开编辑
          </span>
          <span>
            <kbd className="rounded border border-line bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-800">
              D
            </kbd>{' '}
            删除
          </span>
          <span>
            <kbd className="rounded border border-line bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px] text-ink-800">
              Esc
            </kbd>{' '}
            退出
          </span>
        </div>
      ) : null}
    </section>
  );
}
