/**
 * 桌面卡片流（StreamView · 极简纸面版）：
 * - 顶部单行克制页头：标题即范围切换下拉（全部笔记 / 待归库 / 各主库），待归库仅在 >0 时轻提示，低频动作收进 `•••`；
 * - 列表顶部内置极轻「行内快速输入框」：点一下直接敲字 `⌘/Ctrl + Enter` 存入，也可一键「展开」带着草稿直入完整编辑器；
 * - 居中 `max-w-[740px]` 阅读流：置顶组 + 粘性按日分组，点击任意卡片在右侧展开伴随编辑。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApp, useCaptureDraft } from './store';
import { TAB_SCROLL_TOP_EVENT, type TabScrollTopDetail } from './events';
import { useScrollMemory } from './scrollMemory';
import { CardView } from '@/components/cards/CardView';
import { EmptyState, cn } from '@/components/ui';
import { Icon } from '@/components/Icon';
import {
  cardMatchesTag,
  selectCardsInFolder,
  selectFolderPath,
  selectGroupedStream,
  selectLibrary,
  selectLibraryCardCount,
  selectPinnedStreamCards,
  selectTagCounts,
  selectVisibleCards,
} from '@/domain/selectors';
import { FolderBar } from '@/components/folders/FolderBar';
import { formatMonthDay, formatReadableDate, todayKey } from '@/lib/date';
import { MOD_ENTER } from '@/lib/platform';
import { UNCATEGORIZED_LIB_ID } from '@/domain/types';

const INITIAL_STREAM_LIMIT = 80;
const STREAM_PAGE_SIZE = 80;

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
  const isAllStream = state.ui.desktopStreamAll;
  const dateFilter = state.db.prefs.selectedDateFilter ?? null;
  const tagFilter = state.db.prefs.tagFilter ?? null;
  const vaultId = isAllStream ? null : view.currentVaultId;
  const folderId = isAllStream ? null : view.currentFolderId;
  const folder = isAllStream ? null : view.currentFolder;
  const isInbox = !isAllStream && view.currentVaultId === UNCATEGORIZED_LIB_ID;
  const selectionActive = state.ui.selectedCardIds.length > 0;

  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const scopeMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!scopeMenuOpen && !moreMenuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (scopeMenuOpen && scopeMenuRef.current && !scopeMenuRef.current.contains(target)) {
        setScopeMenuOpen(false);
      }
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [scopeMenuOpen, moreMenuOpen]);

  const totalAllCards = useMemo(() => selectVisibleCards(state.db).length, [state.db]);

  const folderIds = useMemo(() => {
    if (!folderId || !vaultId) return null;
    return new Set(selectCardsInFolder(state.db, vaultId, folderId).map((card) => card.id));
  }, [state.db, vaultId, folderId]);

  const feed = useMemo(() => {
    const options = { libraryId: vaultId, dateFilter };
    const pinnedInScope = selectPinnedStreamCards(state.db, options).filter(
      (card) => !folderIds || folderIds.has(card.id),
    );
    const pinnedCards = tagFilter
      ? pinnedInScope.filter((card) => cardMatchesTag(card, tagFilter))
      : pinnedInScope;
    const pinnedIds = new Set(pinnedInScope.map((card) => card.id));
    const dayGroups = selectGroupedStream(state.db, options)
      .map((group) => ({
        ...group,
        cards: group.cards.filter(
          (card) =>
            !pinnedIds.has(card.id) &&
            (!folderIds || folderIds.has(card.id)) &&
            cardMatchesTag(card, tagFilter),
        ),
      }))
      .filter((group) => group.cards.length > 0);
    return { pinnedCards, dayGroups };
  }, [state.db, vaultId, folderIds, dateFilter, tagFilter]);

  const { pinnedCards, dayGroups } = feed;
  const totalDayCards = useMemo(
    () => dayGroups.reduce((sum, group) => sum + group.cards.length, 0),
    [dayGroups],
  );
  const visibleCount = pinnedCards.length + totalDayCards;
  const isEmpty = visibleCount === 0;
  const today = todayKey();

  const scrollKey = `cards|${vaultId ?? 'all'}|${folderId ?? 'all'}|${tagFilter ?? ''}|${dateFilter ?? ''}`;
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(scrollKey);

  // 分批渐进渲染：笔记量很大（数百/上千条）时首屏仅挂载前 80 条，滚动接近底部自动续载，保持零卡顿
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

  const headingTitle = isAllStream
    ? '全部笔记'
    : isInbox
      ? '待归库'
      : view.currentVault.title;

  const toggleMultiSelect = () => {
    setMoreMenuOpen(false);
    if (selectionActive) {
      actions.clearSelection();
      return;
    }
    const firstCard = pinnedCards[0] ?? dayGroups[0]?.cards[0];
    if (firstCard) actions.startSelection(firstCard.id);
    else actions.issueToast('当前列表暂无可勾选的卡片');
  };

  const emptyState = tagFilter ? (
    <EmptyState
      className="pt-12"
      icon={<Icon name="tag" className="h-6 w-6" />}
      title={`没有 #${tagFilter} 的记录`}
      description={
        dateFilter
          ? '这一天里没有带这个标签的卡片。'
          : '在正文里写下 #标签 即可自动归类。'
      }
      action={
        <>
          <button
            type="button"
            onClick={() => actions.setTagFilter(null)}
            className="press rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
          >
            清除标签筛选
          </button>
          {dateFilter ? (
            <button
              type="button"
              onClick={() => actions.setSelectedDateFilter(null)}
              className="press rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
            >
              查看全部日期
            </button>
          ) : null}
        </>
      }
    />
  ) : dateFilter ? (
    <EmptyState
      className="pt-12"
      title={`${formatMonthDay(dateFilter)} 还没有记录`}
      description="可以直接在上方记一条，或清除日期筛选。"
      action={
        <button
          type="button"
          onClick={() => actions.setSelectedDateFilter(null)}
          className="press rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
        >
          查看全部日期
        </button>
      }
    />
  ) : folder ? (
    <EmptyState
      className="pt-12"
      icon={<Icon name="folder" className="h-6 w-6" />}
      title={`「${folder.title}」里还没有卡片`}
      description="在上方输入框写下新卡片会自动归入这个文件夹。"
      action={
        <button
          type="button"
          onClick={() => actions.selectFolder(null)}
          className="press rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
        >
          查看本库全部卡片
        </button>
      }
    />
  ) : isInbox ? (
    <EmptyState
      className="pt-12"
      icon={<Icon name="inbox" className="h-6 w-6" />}
      title="待归库已清空"
      description="所有碎片都已整理妥当。"
    />
  ) : (
    <EmptyState
      className="pt-12"
      icon={<Icon name="cards" className="h-6 w-6" />}
      title={isAllStream ? '还没有笔记' : `「${view.currentVault.title}」还没有笔记`}
      description="在上方输入框直接写下第一条想法，或点「展开」进入完整编辑器。"
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper" data-cards-tab="true">
      {/* 极简工作区页头：居中对齐卡片列，标题即范围切换器，次级操作收进 ••• */}
      <header className="relative z-20 shrink-0 border-b border-line-soft/80 bg-paper/92 px-6">
        <div className="mx-auto flex h-[52px] w-full max-w-[780px] items-center gap-2">
          {/* 标题 + 范围下拉 */}
          <div ref={scopeMenuRef} className="relative flex min-w-0 items-center">
            <button
              type="button"
              onClick={() => setScopeMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={scopeMenuOpen}
              className="press -ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-left transition-colors hover:bg-black/[0.045]"
            >
              {!isAllStream && !isInbox ? (
                <span className="shrink-0 text-[15px] leading-none" aria-hidden="true">
                  {view.currentVault.icon}
                </span>
              ) : null}
              <h1 className="truncate text-[17.5px] font-semibold tracking-[-0.018em] text-ink-950">
                {headingTitle}
              </h1>
              <Icon
                name="chevronDown"
                className={cn(
                  'h-3.5 w-3.5 shrink-0 text-ink-400 transition-transform duration-150',
                  scopeMenuOpen && 'rotate-180',
                )}
              />
            </button>

            {scopeMenuOpen ? (
              <div
                role="menu"
                className="animate-pop-in absolute left-0 top-full z-40 mt-1.5 w-56 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-float"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setScopeMenuOpen(false);
                    actions.openAllStream();
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px]',
                    isAllStream
                      ? 'bg-accent-50 font-semibold text-accent-700'
                      : 'text-ink-700 hover:bg-paper-deep',
                  )}
                >
                  <Icon name="stream" className="h-3.5 w-3.5 text-ink-400" />
                  <span className="min-w-0 flex-1 truncate">全部笔记</span>
                  <span className="font-mono text-[11px] text-ink-400">{totalAllCards}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setScopeMenuOpen(false);
                    actions.openVaultCards(UNCATEGORIZED_LIB_ID);
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px]',
                    isInbox
                      ? 'bg-accent-50 font-semibold text-accent-700'
                      : 'text-ink-700 hover:bg-paper-deep',
                  )}
                >
                  <Icon name="inbox" className="h-3.5 w-3.5 text-amber-600" />
                  <span className="min-w-0 flex-1 truncate">待归库</span>
                  {view.inboxCount > 0 ? (
                    <span className="font-mono text-[11px] font-semibold text-amber-700">
                      {view.inboxCount}
                    </span>
                  ) : (
                    <span className="font-mono text-[11px] text-ink-400">0</span>
                  )}
                </button>
                {view.userLibraries.length > 0 ? (
                  <>
                    <div className="my-1 h-px bg-line-soft" />
                    <p className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-400">
                      主库
                    </p>
                    {view.userLibraries.map((lib) => {
                      const active = !isAllStream && view.currentVaultId === lib.id;
                      const count = selectLibraryCardCount(state.db, lib.id);
                      return (
                        <button
                          key={lib.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setScopeMenuOpen(false);
                            actions.openVaultCards(lib.id);
                          }}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px]',
                            active
                              ? 'bg-accent-50 font-semibold text-accent-700'
                              : 'text-ink-700 hover:bg-paper-deep',
                          )}
                        >
                          <span aria-hidden="true">{lib.icon}</span>
                          <span className="min-w-0 flex-1 truncate">{lib.title}</span>
                          <span className="font-mono text-[11px] text-ink-400">{count}</span>
                        </button>
                      );
                    })}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 当前文件夹层级面包屑（支持多层嵌套路径，点击上级快速返回，可一键聚焦到侧栏） */}
          {folder && vaultId ? (() => {
            const path = selectFolderPath(state.db, vaultId, folder.id);
            const isFocusedHere =
              state.ui.focusedFolder?.libraryId === vaultId &&
              state.ui.focusedFolder?.folderId === folder.id;
            return (
              <div className="flex min-w-0 shrink-0 items-center gap-1">
                <div className="inline-flex h-6 max-w-[280px] shrink-0 items-center gap-0.5 overflow-hidden rounded-md bg-black/[0.045] pl-2 pr-1 text-[11.5px] font-medium text-ink-600">
                  <Icon name="folder" className="mr-0.5 h-3 w-3 shrink-0 text-ink-400" />
                  {path.map((seg, idx) => {
                    const isLast = idx === path.length - 1;
                    return (
                      <span key={seg.id} className="inline-flex min-w-0 items-center gap-0.5">
                        {idx > 0 ? <span className="shrink-0 text-ink-300">/</span> : null}
                        {isLast ? (
                          <span className="truncate text-ink-800">{seg.title}</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => actions.selectFolder(seg.id, vaultId)}
                            className="truncate text-ink-500 hover:text-ink-900"
                            title={`跳转到「${seg.title}」`}
                          >
                            {seg.title}
                          </button>
                        )}
                      </span>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => actions.selectFolder(null)}
                    aria-label="返回本库全部卡片"
                    title="返回本库全部卡片"
                    className="ml-0.5 grid h-4 w-4 shrink-0 place-items-center rounded text-ink-400 hover:bg-black/[0.08] hover:text-ink-900"
                  >
                    <Icon name="close" className="h-2.5 w-2.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    isFocusedHere
                      ? actions.clearFocusedFolder()
                      : actions.focusFolder(vaultId, folder.id)
                  }
                  aria-pressed={isFocusedHere}
                  title={isFocusedHere ? '点击退出侧栏文件夹聚焦' : '在侧栏聚焦此文件夹'}
                  className={cn(
                    'press inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors',
                    isFocusedHere
                      ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-200/80 hover:bg-accent-100'
                      : 'text-ink-400 hover:bg-black/[0.05] hover:text-ink-800',
                  )}
                >
                  <Icon name="target" className="h-3 w-3 shrink-0" />
                  <span className="hidden sm:inline">{isFocusedHere ? '已聚焦' : '聚焦'}</span>
                </button>
              </div>
            );
          })() : null}

          {/* 仅当侧栏收起且「全部笔记」存在待归库碎片时，给一枚克制的直达胶囊（侧栏展开时已常驻显示，避免重复） */}
          {!state.ui.desktopSidebarOpen && isAllStream && view.inboxCount > 0 ? (
            <button
              type="button"
              onClick={() => actions.openVaultCards(UNCATEGORIZED_LIB_ID)}
              className="press inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-amber-50/90 px-2.5 text-[11.5px] font-medium text-amber-800 ring-1 ring-amber-200/70 transition-colors hover:bg-amber-100/80"
            >
              <span>待归库</span>
              <span className="font-mono font-semibold tabular-nums">{view.inboxCount}</span>
            </button>
          ) : null}

          {/* 右侧：仅在多选时显状态，其余收进安静的 ••• 菜单 */}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {selectionActive ? (
              <button
                type="button"
                onClick={actions.clearSelection}
                className="press inline-flex h-7 items-center gap-1.5 rounded-lg bg-ink-900 px-2.5 text-[12px] font-medium text-white hover:bg-ink-800"
              >
                <span>已选 {state.ui.selectedCardIds.length}</span>
                <span className="text-white/60">·</span>
                <span>完成</span>
              </button>
            ) : (
              <div ref={moreMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((prev) => !prev)}
                  aria-label="更多列表操作"
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  title="更多操作"
                  className={cn(
                    'press grid h-7 w-7 place-items-center rounded-lg text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800',
                    moreMenuOpen && 'bg-black/[0.05] text-ink-900',
                  )}
                >
                  <Icon name="more" className="h-4 w-4" />
                </button>

                {moreMenuOpen ? (
                  <div
                    role="menu"
                    className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-float"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={toggleMultiSelect}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep"
                    >
                      <Icon name="check" className="h-3.5 w-3.5 text-ink-400" />
                      <span>多选整理</span>
                    </button>
                    <div className="my-1 h-px bg-line-soft" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        actions.openAiSheet({
                          scope: isAllStream ? 'all' : 'vault',
                          initialPrompt: isInbox
                            ? '帮我整理待归库收集箱里的卡片，逐张给出最合适的主库与文件夹归属提案。'
                            : '请帮我提炼当前范围内笔记的核心要点、关键结论与下一步行动项，保持精炼并标注卡片来源。',
                          autoSend: true,
                        });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-accent-700 hover:bg-accent-50"
                    >
                      <Icon name="sparkles" className="h-3.5 w-3.5 text-accent-600" />
                      <span>{isInbox ? 'AI 归库建议' : 'AI 提炼要点'}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 待归库精简整理条（仅在待归库视角且有碎片时出现） */}
      {isInbox && view.inboxCount > 0 ? (
        <div className="shrink-0 border-b border-line-soft bg-amber-50/45 px-6 py-2">
          <div className="mx-auto flex w-full max-w-[780px] items-center gap-2.5 text-[12px] text-amber-900">
            <Icon name="inbox" className="h-3.5 w-3.5 shrink-0 text-amber-700" />
            <span className="min-w-0 flex-1 truncate">
              <b>{view.inboxCount} 条待整理</b> · 点击卡片「归库」移入体系，或由 AI 批量建议归属
            </span>
            <button
              type="button"
              onClick={() =>
                actions.openAiSheet({
                  scope: 'all',
                  initialPrompt: '帮我整理待归库里的卡片，逐张给出最合适的主库与文件夹归属提案。',
                  autoSend: true,
                })
              }
              className="press inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-ink-900 px-2.5 text-[11px] font-medium text-white hover:bg-ink-800"
            >
              <Icon name="sparkles" className="h-3 w-3" />
              <span>AI 归库</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* 库内文件夹栏（单库有文件夹时显示；全部笔记只在激活日期/标签筛选时显示胶囊） */}
      {!isAllStream ? (
        <FolderBar />
      ) : dateFilter || tagFilter ? (
        <div className="shrink-0 border-b border-line-soft/80 bg-paper px-6 py-2">
          <div className="mx-auto flex w-full max-w-[780px] flex-wrap items-center gap-1.5">
            {dateFilter ? (
              <span className="inline-flex h-6 items-center gap-1 rounded-full border border-jade-200 bg-jade-50 px-2.5 text-[11.5px] font-medium text-jade-700">
                <Icon name="calendar" className="h-3 w-3" />
                <span>{formatMonthDay(dateFilter)}</span>
                <button
                  type="button"
                  aria-label="清除日期筛选"
                  onClick={() => actions.setSelectedDateFilter(null)}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-jade-200/60"
                >
                  <Icon name="close" className="h-2.5 w-2.5" />
                </button>
              </span>
            ) : null}
            {tagFilter ? (
              <span className="inline-flex h-6 items-center gap-1 rounded-full border border-accent-200 bg-accent-50 px-2.5 text-[11.5px] font-medium text-accent-700">
                <span>#{tagFilter}</span>
                <button
                  type="button"
                  aria-label="清除标签筛选"
                  onClick={() => actions.setTagFilter(null)}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-accent-200/60"
                >
                  <Icon name="close" className="h-2.5 w-2.5" />
                </button>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 居中阅读与记录流 */}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto px-6 pb-12 pt-4"
        aria-label={`${headingTitle}的卡片流`}
      >
        <div className="mx-auto w-full max-w-[780px]">
          {/* 顶部极轻行内输入框：待归库聚焦整理不重复放输入栏，其余视角打开即写 */}
          {!isInbox ? <InlineCaptureBox /> : null}

          {isEmpty ? (
            emptyState
          ) : (
            <div className="mt-4">
              {pinnedCards.length > 0 ? (
                <section aria-label="置顶卡片" className="pb-1">
                  <div className="sticky top-0 z-10 flex h-9 items-center gap-2 bg-paper/95 backdrop-blur-sm">
                    <Icon name="pin" className="h-3.5 w-3.5 text-amber-600" />
                    <h2 className="text-[12px] font-semibold text-ink-600">置顶</h2>
                    <span className="h-px flex-1 bg-line-soft" />
                    <span className="font-mono text-[11px] tabular-nums text-ink-400">
                      {pinnedCards.length}
                    </span>
                  </div>
                  <div className="flex flex-col gap-2 pb-2">
                    {pinnedCards.map((card, cardIndex) => (
                      <CardView
                        key={card.id}
                        card={card}
                        variant="stream"
                        contextLibraryId={vaultId}
                        dateMode="datetime"
                        index={cardIndex}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {visibleDayGroups.map((group) => {
                const parts = dayParts(group.dateKey, today);
                const isToday = group.dateKey === today;
                return (
                  <section key={group.dateKey} className="group/day">
                    <div className="sticky top-0 z-10 flex h-9 items-center gap-2 bg-paper/95 backdrop-blur-sm">
                      <h2
                        className={cn(
                          'text-[12px] font-semibold tracking-wide',
                          isToday ? 'text-ink-900' : 'text-ink-600',
                        )}
                      >
                        {parts.primary}
                      </h2>
                      {parts.secondary ? (
                        <span className="font-mono text-[11px] tabular-nums text-ink-400">
                          {parts.secondary}
                        </span>
                      ) : null}
                      <span className="h-px flex-1 bg-line-soft" />
                      <span className="font-mono text-[11px] tabular-nums text-ink-400">
                        {group.cards.length}
                      </span>
                    </div>

                    <div className="flex flex-col gap-2 pb-2">
                      {group.cards.map((card, cardIndex) => (
                        <CardView
                          key={card.id}
                          card={card}
                          variant="stream"
                          contextLibraryId={vaultId}
                          dateMode="time"
                          index={cardIndex}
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
                    className="press rounded-lg border border-line bg-surface px-3.5 py-1.5 text-[12px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
                  >
                    继续加载（还有 {remainingDayCards} 条）
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 行内极简快速输入框（可一键展开进入完整编辑器）
// ---------------------------------------------------------------------------

function InlineCaptureBox() {
  const { state, actions, view } = useApp();
  const { captureText: value, setCaptureText } = useCaptureDraft();
  const [focused, setFocused] = useState(false);
  const [destMenuOpen, setDestMenuOpen] = useState(false);
  const [overrideLibId, setOverrideLibId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const destMenuRef = useRef<HTMLDivElement | null>(null);

  const expanded = focused || value.length > 0 || destMenuOpen;
  const canSend = value.trim().length > 0;

  useEffect(() => {
    if (!destMenuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (destMenuRef.current && !destMenuRef.current.contains(event.target as Node)) {
        setDestMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [destMenuOpen]);

  const defaultTargetId =
    state.db.prefs.captureTarget === 'inbox' ? UNCATEGORIZED_LIB_ID : view.currentVaultId;
  const effectiveTargetId =
    overrideLibId && selectLibrary(state.db, overrideLibId) ? overrideLibId : defaultTargetId;
  const effectiveTargetLib = selectLibrary(state.db, effectiveTargetId);
  const targetIcon =
    effectiveTargetId === UNCATEGORIZED_LIB_ID ? '📥' : (effectiveTargetLib?.icon ?? '📝');
  const targetTitle =
    effectiveTargetId === UNCATEGORIZED_LIB_ID
      ? '待归库'
      : (effectiveTargetLib?.title ?? view.currentVault.title);
  const targetFolderTitle =
    !overrideLibId && state.db.prefs.captureTarget !== 'inbox' && !state.ui.desktopStreamAll
      ? view.currentFolder?.title
      : null;

  const allTags = useMemo(() => selectTagCounts(state.db).slice(0, 10), [state.db]);
  const typingTagMatch = useMemo(() => {
    const match = value.match(/(?:^|[\s\n])#([\p{L}\p{N}_-]{0,20})$/u);
    return match ? match[1] : null;
  }, [value]);
  const suggestedTags = useMemo(() => {
    if (typingTagMatch === null) return [];
    const q = typingTagMatch.toLowerCase();
    return allTags.filter((item) => (!q ? true : item.tag.toLowerCase().includes(q))).slice(0, 6);
  }, [allTags, typingTagMatch]);

  // 自动根据内容微调高度
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || !expanded) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(220, Math.max(76, el.scrollHeight))}px`;
  }, [value, expanded]);

  const submit = () => {
    if (!canSend) return;
    actions.sendCapture(overrideLibId ? { libraryId: overrideLibId, folderId: null } : undefined);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const insertTag = (tag: string) => {
    const next = value.replace(/#[\p{L}\p{N}_-]{0,20}$/u, `#${tag} `);
    setCaptureText(next);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === 'Escape' && !value.trim()) {
      event.preventDefault();
      textareaRef.current?.blur();
      setFocused(false);
    }
  };

  if (!expanded) {
    return (
      <div
        data-inline-capture="true"
        className="flex h-10 items-center gap-2 rounded-xl border border-line/95 bg-surface pl-3.5 pr-2 shadow-hairline transition-colors hover:border-line-strong"
      >
        <button
          type="button"
          onClick={() => {
            setFocused(true);
            window.requestAnimationFrame(() => textareaRef.current?.focus());
          }}
          className="flex min-w-0 flex-1 items-center gap-2.5 py-2 text-left text-[13.5px] text-ink-400 hover:text-ink-600"
        >
          <Icon name="edit" className="h-4 w-4 shrink-0 text-ink-300" />
          <span className="truncate">记下此刻的想法…</span>
        </button>

        <button
          type="button"
          onClick={() => actions.openComposer()}
          aria-label="展开进入完整编辑器"
          title="展开进入完整编辑器"
          data-inline-capture-expand="true"
          className="press inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800"
        >
          <Icon name="expand" className="h-3.5 w-3.5" />
          <span>展开</span>
        </button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-inline-capture="true"
      onBlurCapture={(event) => {
        if (!containerRef.current?.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      className="rounded-xl border border-line-strong/85 bg-surface shadow-card transition-all"
    >
      <div className="px-4 pb-2 pt-3">
        <textarea
          ref={textareaRef}
          rows={3}
          value={value}
          onChange={(event) => setCaptureText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="记下此刻的想法…（支持 #标题、- 列表、#标签）"
          aria-label={`快速记一条卡片，存入「${targetTitle}」`}
          autoComplete="off"
          className="paper-write block w-full resize-none border-0 bg-transparent text-[14.5px] leading-[1.68] text-ink-800 placeholder:text-ink-400 focus:outline-none"
        />

        {suggestedTags.length > 0 ? (
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pt-1.5">
            {suggestedTags.map(({ tag }) => (
              <button
                key={tag}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertTag(tag)}
                className="press inline-flex h-6 shrink-0 items-center rounded-full border border-accent-200/80 bg-accent-50/75 px-2 text-[11px] font-medium text-accent-700 hover:bg-accent-100"
              >
                #{tag}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line-soft px-3 py-2">
        <div ref={destMenuRef} className="relative min-w-0">
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setDestMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={destMenuOpen}
            title="点击切换存入主库"
            className="press inline-flex h-6 max-w-full items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <span className="shrink-0 text-ink-400">存入</span>
            <span aria-hidden="true" className="shrink-0 text-[12px] leading-none">
              {targetIcon}
            </span>
            <span className="truncate text-ink-700">
              {targetTitle}
              {targetFolderTitle ? ` · ${targetFolderTitle}` : ''}
            </span>
            <Icon name="chevronDown" className="h-3 w-3 shrink-0 opacity-65" />
          </button>

          {destMenuOpen ? (
            <div
              role="menu"
              aria-label="选择存入目标"
              className="animate-pop-in absolute left-0 top-full z-40 mt-1 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-float"
            >
              <button
                type="button"
                role="menuitem"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setOverrideLibId(UNCATEGORIZED_LIB_ID);
                  setDestMenuOpen(false);
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]',
                  effectiveTargetId === UNCATEGORIZED_LIB_ID
                    ? 'bg-accent-50 font-semibold text-accent-700'
                    : 'text-ink-700 hover:bg-paper-deep',
                )}
              >
                <Icon name="inbox" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span className="min-w-0 flex-1 truncate">待归库</span>
              </button>
              {view.userLibraries.length > 0 ? <div className="my-1 h-px bg-line-soft" /> : null}
              {view.userLibraries.map((lib) => {
                const active = effectiveTargetId === lib.id;
                return (
                  <button
                    key={lib.id}
                    type="button"
                    role="menuitem"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setOverrideLibId(lib.id);
                      setDestMenuOpen(false);
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]',
                      active
                        ? 'bg-accent-50 font-semibold text-accent-700'
                        : 'text-ink-700 hover:bg-paper-deep',
                    )}
                  >
                    <span aria-hidden="true" className="shrink-0">
                      {lib.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{lib.title}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              actions.openComposer(
                overrideLibId ? { libraryId: overrideLibId, folderId: null } : undefined,
              )
            }
            aria-label="展开进入完整编辑器"
            title="带着当前内容进入完整文档编辑器"
            data-inline-capture-expand="true"
            className="press inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="expand" className="h-3.5 w-3.5 text-ink-400" />
            <span>展开编辑</span>
          </button>

          <button
            type="button"
            disabled={!canSend}
            onMouseDown={(event) => event.preventDefault()}
            onClick={submit}
            title={`记下（${MOD_ENTER}）`}
            className="press inline-flex h-7 items-center gap-1 rounded-md bg-ink-900 px-3 text-[12px] font-semibold text-white transition-opacity hover:bg-ink-800 disabled:opacity-30"
          >
            <span>记下</span>
            <kbd className="rounded border border-white/20 bg-white/10 px-1 font-mono text-[10px] text-white/80">
              {MOD_ENTER}
            </kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
