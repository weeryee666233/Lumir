/**
 * Lumir 2.0 · 全部笔记（All Notes）—— 全局单一真相时间流
 *
 * - 44px 页面局部选项栏（max-w-[820px]）：
 *   左侧：标题 + 计数 + 统一筛选胶囊（主库 ▾ / # 标签 ▾ / 类型 ▾ / 日期聚焦胶囊 + 一键重置）；
 *   右侧：排序（最近编辑 / 创建时间 / 标题）· 密度切换（舒适 / 紧凑）· •••（多选整理 / 导出筛选结果 .md）；
 * - 内容区：置顶组 + 吸顶日期分组 + 渐进分页渲染（千条零卡顿）；
 * - 彻底移除跳动的 FolderBar、重复切库下拉与顶部重复输入框。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './store';
import { TAB_SCROLL_TOP_EVENT, type TabScrollTopDetail } from './events';
import { useScrollMemory } from './scrollMemory';
import { CardView } from '@/components/cards/CardView';
import { EmptyState, cn } from '@/components/ui';
import { Icon } from '@/components/Icon';
import {
  cardMatchesTag,
  selectGroupedStream,
  selectPinnedStreamCards,
  selectTagCounts,
  selectVisibleCards,
} from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, cardLabel, type Card } from '@/domain/types';
import { formatMonthDay, formatReadableDate, todayKey } from '@/lib/date';
import { dayMarkdown, exportMarkdownFile, fileNameFor } from '@/lib/share';

const INITIAL_STREAM_LIMIT = 80;
const STREAM_PAGE_SIZE = 80;

type TypeFilter = 'all' | 'note' | 'interactive' | 'pinned';
type SortMode = 'updated' | 'created' | 'title';

function dayParts(dateKey: string, today: string): { primary: string; secondary: string } {
  const text = formatReadableDate(dateKey, today);
  if (text.includes(' · ')) {
    const [primary, secondary] = text.split(' · ');
    return { primary: primary ?? text, secondary: secondary ?? '' };
  }
  const [date, weekday] = text.split(' ');
  return { primary: date ?? text, secondary: weekday ?? '' };
}

export function StreamView() {
  const { state, actions, view } = useApp();
  const dateFilter = state.db.prefs.selectedDateFilter ?? null;
  const tagFilter = state.db.prefs.tagFilter ?? null;
  const selectionActive = state.ui.selectedCardIds.length > 0;

  const [libFilter, setLibFilter] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [sortBy, setSortBy] = useState<SortMode>('updated');
  const [density, setDensity] = useState<'comfortable' | 'compact'>('comfortable');
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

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

  const allTags = useMemo(() => selectTagCounts(state.db), [state.db]);
  const totalAllCards = useMemo(() => selectVisibleCards(state.db).length, [state.db]);

  const matchesType = (card: Card): boolean => {
    if (typeFilter === 'note') return card.cardType === 'note';
    if (typeFilter === 'interactive') return card.cardType === 'interactive';
    if (typeFilter === 'pinned') return Boolean(card.pinnedAt);
    return true;
  };

  const feed = useMemo(() => {
    const options = { libraryId: libFilter || null, dateFilter };
    const pinnedInScope = selectPinnedStreamCards(state.db, options);
    const pinnedCards = pinnedInScope.filter(
      (card) => cardMatchesTag(card, tagFilter) && matchesType(card),
    );
    const pinnedIds = new Set(pinnedInScope.map((card) => card.id));
    const dayGroups = selectGroupedStream(state.db, options)
      .map((group) => ({
        ...group,
        cards: group.cards.filter(
          (card) =>
            !pinnedIds.has(card.id) &&
            cardMatchesTag(card, tagFilter) &&
            matchesType(card),
        ),
      }))
      .filter((group) => group.cards.length > 0);

    const flat: Card[] = [...pinnedCards, ...dayGroups.flatMap((g) => g.cards)];
    if (sortBy === 'title') {
      flat.sort((a, b) => cardLabel(a).localeCompare(cardLabel(b), 'zh-Hans-CN'));
    } else if (sortBy === 'created') {
      flat.sort((a, b) => b.createdAt - a.createdAt);
    }
    return { pinnedCards, dayGroups, flat };
  }, [state.db, libFilter, dateFilter, tagFilter, typeFilter, sortBy]);

  const { pinnedCards, dayGroups, flat } = feed;
  const totalDayCards = useMemo(
    () => dayGroups.reduce((sum, group) => sum + group.cards.length, 0),
    [dayGroups],
  );
  const visibleCount = flat.length;
  const hasActiveFilter = Boolean(libFilter || tagFilter || dateFilter || typeFilter !== 'all');
  const today = todayKey();

  const scrollKey = `all|${libFilter}|${tagFilter ?? ''}|${dateFilter ?? ''}|${typeFilter}|${sortBy}`;
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(scrollKey);

  const [renderLimit, setRenderLimit] = useState(INITIAL_STREAM_LIMIT);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRenderLimit(INITIAL_STREAM_LIMIT);
  }, [scrollKey]);

  const { visibleDayGroups, remainingDayCards } = useMemo(() => {
    if (totalDayCards <= renderLimit) {
      return { visibleDayGroups: dayGroups, remainingDayCards: 0 };
    }
    const groups: typeof dayGroups = [];
    let budget = renderLimit;
    for (const group of dayGroups) {
      if (budget <= 0) break;
      if (group.cards.length <= budget) {
        groups.push(group);
        budget -= group.cards.length;
      } else {
        groups.push({ ...group, cards: group.cards.slice(0, budget) });
        budget = 0;
      }
    }
    return {
      visibleDayGroups: groups,
      remainingDayCards: Math.max(0, totalDayCards - renderLimit),
    };
  }, [dayGroups, totalDayCards, renderLimit]);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    const root = scrollRef.current;
    if (!sentinel || remainingDayCards <= 0 || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRenderLimit((prev) => prev + STREAM_PAGE_SIZE);
        }
      },
      { root, rootMargin: '420px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [remainingDayCards, scrollRef]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TabScrollTopDetail>).detail;
      if (detail?.tab !== 'cards') return;
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener(TAB_SCROLL_TOP_EVENT, handler);
    return () => window.removeEventListener(TAB_SCROLL_TOP_EVENT, handler);
  }, [scrollRef]);

  const resetFilters = () => {
    setLibFilter('');
    setTypeFilter('all');
    if (tagFilter) actions.setTagFilter(null);
    if (dateFilter) actions.setSelectedDateFilter(null);
  };

  const toggleMultiSelect = () => {
    setMoreOpen(false);
    if (selectionActive) {
      actions.clearSelection();
      return;
    }
    const first = flat[0];
    if (first) actions.startSelection(first.id);
    else actions.issueToast('当前列表暂无可勾选的笔记');
  };

  const handleExportFiltered = async () => {
    setMoreOpen(false);
    if (flat.length === 0) {
      actions.issueToast('当前筛选结果为空');
      return;
    }
    const label = dateFilter ?? (tagFilter ? `tag-${tagFilter}` : 'all-notes');
    const md = dayMarkdown(label, flat);
    const res = await exportMarkdownFile(md, fileNameFor(`lumir-${label}`, 'md', 'lumir'), `Lumir · ${label}`);
    if (res.outcome === 'failed') {
      actions.reportError(`导出失败：${res.error ?? '当前环境不允许'}`);
    } else {
      actions.issueToast(`已导出 ${flat.length} 条笔记为 Markdown`);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper" data-cards-tab="true">
      {/* 44px 页面局部选项栏：所有筛选归一，无二次堆叠横条 */}
      <div className="flex h-11 shrink-0 items-center border-b border-line-soft px-6">
        <div className="mx-auto flex w-full max-w-[820px] items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto no-scrollbar">
            <h1 className="mr-1 shrink-0 text-[15px] font-semibold tracking-[-0.015em] text-ink-950">
              全部笔记
            </h1>
            <span className="mr-1.5 shrink-0 font-mono text-[11px] tabular-nums text-ink-400">
              {hasActiveFilter ? `${visibleCount}/${totalAllCards}` : totalAllCards}
            </span>

            {/* 1. 主库筛选 */}
            <select
              value={libFilter}
              onChange={(e) => setLibFilter(e.target.value)}
              aria-label="按主库筛选"
              className={cn(
                'h-7 shrink-0 cursor-pointer rounded-md border px-2 text-[11.5px] outline-none',
                libFilter
                  ? 'border-accent-200 bg-accent-50 font-medium text-accent-700'
                  : 'border-line bg-surface text-ink-600 hover:border-line-strong',
              )}
            >
              <option value="">全部主库</option>
              <option value={UNCATEGORIZED_LIB_ID}>📥 收集箱</option>
              {view.userLibraries.map((lib) => (
                <option key={lib.id} value={lib.id}>
                  {lib.icon} {lib.title}
                </option>
              ))}
            </select>

            {/* 2. 标签筛选 */}
            <select
              value={tagFilter ?? ''}
              onChange={(e) => actions.setTagFilter(e.target.value || null, { global: true })}
              aria-label="按标签筛选"
              className={cn(
                'h-7 shrink-0 cursor-pointer rounded-md border px-2 text-[11.5px] outline-none',
                tagFilter
                  ? 'border-accent-200 bg-accent-50 font-medium text-accent-700'
                  : 'border-line bg-surface text-ink-600 hover:border-line-strong',
              )}
            >
              <option value=""># 全部标签</option>
              {allTags.map(({ tag, count }) => (
                <option key={tag} value={tag}>
                  #{tag} ({count})
                </option>
              ))}
            </select>

            {/* 3. 类型筛选 */}
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
              aria-label="按类型筛选"
              className={cn(
                'h-7 shrink-0 cursor-pointer rounded-md border px-2 text-[11.5px] outline-none',
                typeFilter !== 'all'
                  ? 'border-accent-200 bg-accent-50 font-medium text-accent-700'
                  : 'border-line bg-surface text-ink-600 hover:border-line-strong',
              )}
            >
              <option value="all">全部类型</option>
              <option value="note">文档卡</option>
              <option value="interactive">活体交互卡</option>
              <option value="pinned">仅看置顶</option>
            </select>

            {/* 若从复盘热力图跳来，显示紧凑日期胶囊 */}
            {dateFilter ? (
              <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-accent-200 bg-accent-50 px-2 text-[11.5px] font-medium text-accent-700">
                <span>{formatMonthDay(dateFilter)}</span>
                <button
                  type="button"
                  onClick={() => actions.setSelectedDateFilter(null)}
                  aria-label="清除日期筛选"
                  className="rounded hover:bg-accent-100"
                >
                  <Icon name="close" className="h-3 w-3" />
                </button>
              </span>
            ) : null}

            {hasActiveFilter ? (
              <button
                type="button"
                onClick={resetFilters}
                className="press h-7 shrink-0 rounded-md px-2 text-[11.5px] text-ink-400 hover:bg-black/[0.04] hover:text-ink-900"
              >
                重置
              </button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortMode)}
              aria-label="排序方式"
              className="h-7 cursor-pointer rounded-md bg-transparent px-1.5 text-[11.5px] text-ink-500 outline-none hover:bg-black/[0.04] hover:text-ink-900"
            >
              <option value="updated">最近编辑</option>
              <option value="created">创建时间</option>
              <option value="title">标题排序</option>
            </select>

            <button
              type="button"
              onClick={() => setDensity((d) => (d === 'comfortable' ? 'compact' : 'comfortable'))}
              title="切换舒适 / 紧凑列表密度"
              className="press h-7 rounded-md px-2 text-[11.5px] text-ink-500 hover:bg-black/[0.04] hover:text-ink-900"
            >
              {density === 'comfortable' ? '☰ 舒适' : '≡ 紧凑'}
            </button>

            <div ref={moreRef} className="relative">
              <button
                type="button"
                onClick={() => setMoreOpen((prev) => !prev)}
                aria-label="更多操作"
                aria-expanded={moreOpen}
                className="press grid h-7 w-7 place-items-center rounded-md text-ink-500 hover:bg-black/[0.05] hover:text-ink-950"
              >
                <Icon name="more" className="h-4 w-4" />
              </button>
              {moreOpen ? (
                <div
                  role="menu"
                  className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-48 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={toggleMultiSelect}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="check" className="h-3.5 w-3.5 text-ink-400" />
                    <span>{selectionActive ? '退出多选整理' : '多选整理'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExportFiltered()}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="download" className="h-3.5 w-3.5 text-ink-400" />
                    <span>导出当前筛选结果 (.md)</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* 内容滚动区 */}
      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto max-w-[820px] space-y-5 pb-16 animate-view-in">
          {visibleCount === 0 ? (
            <EmptyState
              className="pt-14"
              icon={<Icon name="cards" className="h-6 w-6" />}
              title={hasActiveFilter ? '当前筛选条件下没有匹配的笔记' : '还没有笔记'}
              description={
                hasActiveFilter
                  ? '试试切换主库、标签或类型条件，或一键重置筛选。'
                  : '在起始页或按快捷键随手记下你的第一条想法。'
              }
              action={
                hasActiveFilter ? (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="press rounded-lg border border-line bg-surface px-3.5 py-1.5 text-[12px] font-medium text-ink-700 hover:border-line-strong"
                  >
                    重置全部筛选
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => actions.setCaptureSheetOpen(true)}
                    className="press rounded-lg bg-ink-950 px-3.5 py-1.5 text-[12px] font-medium text-surface"
                  >
                    ＋ 记下第一条笔记
                  </button>
                )
              }
            />
          ) : sortBy === 'title' ? (
            <div className={cn(density === 'compact' ? 'space-y-0.5' : 'space-y-2')}>
              {flat.slice(0, renderLimit).map((card, idx) => (
                <CardView
                  key={card.id}
                  card={card}
                  variant="stream"
                  contextLibraryId={null}
                  dateMode="datetime"
                  index={idx}
                  compactRow={density === 'compact'}
                />
              ))}
            </div>
          ) : (
            <>
              {pinnedCards.length > 0 ? (
                <section aria-label="置顶">
                  <div className="mb-2 flex items-center gap-2 text-[11.5px] font-semibold text-ink-500">
                    <Icon name="pin" className="h-3 w-3 text-amber-600" />
                    <span>置顶</span>
                    <span className="h-px flex-1 bg-line-soft" />
                    <span className="font-mono text-ink-400">{pinnedCards.length}</span>
                  </div>
                  <div className={cn(density === 'compact' ? 'space-y-0.5' : 'space-y-2')}>
                    {pinnedCards.map((card, idx) => (
                      <CardView
                        key={card.id}
                        card={card}
                        variant="stream"
                        contextLibraryId={null}
                        dateMode="datetime"
                        index={idx}
                        compactRow={density === 'compact'}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {visibleDayGroups.map((group) => {
                const { primary, secondary } = dayParts(group.dateKey, today);
                const ordered =
                  sortBy === 'created'
                    ? group.cards.slice().sort((a, b) => b.createdAt - a.createdAt)
                    : group.cards;
                return (
                  <section key={group.dateKey}>
                    <div className="sticky top-0 z-10 mb-2 flex items-center gap-2 bg-paper/95 py-1 text-[11.5px] font-semibold text-ink-500 backdrop-blur-sm">
                      <span>{primary}</span>
                      {secondary ? <span className="font-normal text-ink-400">{secondary}</span> : null}
                      <span className="h-px flex-1 bg-line-soft" />
                      <span className="font-mono text-ink-400">{ordered.length}</span>
                    </div>
                    <div className={cn(density === 'compact' ? 'space-y-0.5' : 'space-y-2')}>
                      {ordered.map((card, idx) => (
                        <CardView
                          key={card.id}
                          card={card}
                          variant="stream"
                          contextLibraryId={null}
                          dateMode="time"
                          index={idx}
                          compactRow={density === 'compact'}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}

              {remainingDayCards > 0 ? (
                <div ref={loadMoreRef} className="flex justify-center py-4">
                  <button
                    type="button"
                    onClick={() => setRenderLimit((prev) => prev + STREAM_PAGE_SIZE)}
                    className="press rounded-lg border border-line bg-surface px-3.5 py-1.5 text-[12px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-950"
                  >
                    加载更多（剩余 {remainingDayCards} 条）
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
