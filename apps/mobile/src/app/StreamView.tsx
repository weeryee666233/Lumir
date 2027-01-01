/**
 * 卡片流（v9「卡片」Tab）：某个库 / 文件夹的时间流。
 *
 * 与旧「日志流」的差别：
 * - 范围不再由顶部分段（全部 / 待归库 / 选库）临时决定，而是**顶栏选库上下文**：
 *   当前库 + 可选的文件夹（视图）筛选；切换库在抽屉里，不在页内再放一条控件；
 * - 选库 / 选文件夹是跨 Tab 的：切到「视图」不会被重置。
 *
 * 保留的时间维度：
 * - 按日分组、组头粘性、置顶卡单独成组；
 * - 日期聚焦（来自「我的」热力图；以可关闭胶囊呈现，罕见状态才占一行）；
 * - 行内 `#标签` 筛选（与日期 / 文件夹叠加，胶囊常显、一键清除）。
 *
 * 卡片本身仍交给 CardView（variant=stream）：卡面只剩内容与时间，低频动作在 `•••`。
 */

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useApp } from './store';
import { TAB_SCROLL_TOP_EVENT, type TabScrollTopDetail } from './events';
import { useScrollMemory } from './scrollMemory';
import { CardView } from '@/components/cards/CardView';
import { EmptyState } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { getActiveStreamModes } from '@/extension-host/registry';
import { useI18n } from '@/i18n';
import {
  cardMatchesTag,
  selectCardsInFolder,
  selectGroupedStream,
  selectPinnedStreamCards,
} from '@lumir/core/domain/selectors';
import { FolderBar } from '@/components/folders/FolderBar';
import { formatReadableDate, todayKey } from '@lumir/core/lib/date';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';

/** 组头文字拆成「主标签 + 副标签」：今天 / 11月19日；11月14日 / 周五。 */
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
  const { t } = useI18n();
  const [viewMode, setViewMode] = useState<string>('stream');
  const extraStreamModes = useMemo(
    () => getActiveStreamModes(state.db.prefs),
    [state.db.prefs],
  );
  const activeExtraMode = useMemo(
    () => extraStreamModes.find((m) => m.id === viewMode) ?? null,
    [extraStreamModes, viewMode],
  );
  useEffect(() => {
    if (viewMode !== 'stream' && !activeExtraMode) setViewMode('stream');
  }, [activeExtraMode, viewMode]);
  const dateFilter = state.db.prefs.selectedDateFilter ?? null;
  const tagFilter = state.db.prefs.tagFilter ?? null;
  const vaultId = view.currentVaultId;
  const folderId = view.currentFolderId;
  const folder = view.currentFolder;
  const isInbox = vaultId === UNCATEGORIZED_LIB_ID;

  // 库内文件夹范围（v10）：卡片自己的 folderId 归组，与视图挂载无关
  const folderIds = useMemo(() => {
    if (!folderId) return null;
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
  const scopeCards = useMemo(
    () => [...pinnedCards, ...dayGroups.flatMap((group) => group.cards)],
    [pinnedCards, dayGroups],
  );
  const isEmpty = pinnedCards.length === 0 && dayGroups.length === 0;
  const today = todayKey();

  // 滚动位置按「库 + 文件夹 + 筛选」分别记忆：换库 / 清筛选从顶部开始，切 Tab 回来保持原位
  const scrollKey = `cards|${vaultId}|${folderId ?? 'all'}|${tagFilter ?? ''}|${dateFilter ?? ''}`;
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(scrollKey);

  // 底部「卡片」再点一次 → 平滑回顶
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TabScrollTopDetail>).detail;
      if (detail?.tab !== 'cards') return;
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener(TAB_SCROLL_TOP_EVENT, handler);
    return () => window.removeEventListener(TAB_SCROLL_TOP_EVENT, handler);
  }, [scrollRef]);

  // 空态优先级：标签（最窄）→ 日期 → 文件夹 → 收集箱 → 整库为空
  const emptyState = tagFilter ? (
    <EmptyState
      className="pt-14"
      icon={<Icon name="tag" className="h-6 w-6" />}
      title={`没有 #${tagFilter} 的记录`}
      description={
        dateFilter
          ? '这一天里没有带这个标签的卡片。标签筛选和日期聚焦是叠加的。'
          : '标签来自正文里随手写的 #标签。换个标签，或清除筛选看全部。'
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
              回到今天
            </button>
          ) : null}
        </>
      }
    />
  ) : dateFilter ? (
    <EmptyState
      className="pt-14"
      title="这一天还没有记录"
      description="可以继续补记，或回到今天看看当前库的全部卡片。"
      action={
        <button
          type="button"
          onClick={() => actions.setSelectedDateFilter(null)}
          className="press rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
        >
          回到今天
        </button>
      }
    />
  ) : folder ? (
    <EmptyState
      className="pt-14"
      icon={<Icon name="folder" className="h-6 w-6" />}
      title={`「${folder.title}」里还没有卡片`}
      description="点右下角速记，新卡会直接落进这个文件夹；也可以从卡片 ••• 菜单移进来。"
      action={
        <button
          type="button"
          onClick={() => actions.selectFolder(null)}
          className="press rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-caption font-medium text-ink-700 hover:bg-paper-deep"
        >
          查看全部卡片
        </button>
      }
    />
  ) : isInbox ? (
    <EmptyState
      className="pt-14"
      icon={<Icon name="inbox" className="h-6 w-6" />}
      title="未归类收集箱是空的"
      description="新记的卡片会先落在这里；想好归属后在卡片 ••• 菜单里归库。"
    />
  ) : (
    <EmptyState
      className="pt-14"
      icon={<Icon name="cards" className="h-6 w-6" />}
      title={`「${view.currentVault.title}」还没有卡片`}
      description="点右下角速记写一句，或从「未归类收集箱」把卡片移进来。"
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-cards-tab="true">
      <div className="shrink-0 border-b border-line-soft px-4">
        <div className="mx-auto flex w-full max-w-2xl items-center gap-3">
          <FolderBar />
          {extraStreamModes.length > 0 ? (
            <label className="relative ml-auto flex h-11 shrink-0 items-center gap-1.5 rounded-md px-1 text-caption font-medium text-ink-600 focus-within:ring-2 focus-within:ring-accent-500">
              <Icon name={activeExtraMode ? activeExtraMode.icon : 'stream'} className="h-4 w-4" />
              <span>
                {activeExtraMode
                  ? t(activeExtraMode.label.zh, activeExtraMode.label.en)
                  : t('列表', 'List')}
              </span>
              <Icon name="chevronDown" className="h-3 w-3" />
              <select
                aria-label={t('切换视图模式', 'Switch view mode')}
                value={viewMode}
                onChange={(event) => setViewMode(event.target.value)}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              >
                <option value="stream">{t('列表', 'List')}</option>
                {extraStreamModes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {t(m.label.zh, m.label.en)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </div>

      {viewMode === 'stream' ? (
      /* 滚动容器：卡片流唯一的竖向滚动区；底部给导航 + 速记 FAB 留出空间 */
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto pb-tab-list pt-1"
        aria-label={`${view.currentVault.title}的卡片流`}
      >
        <div className="mx-auto max-w-2xl px-4">
          {isEmpty ? (
            emptyState
          ) : (
            <>
              {pinnedCards.length > 0 ? (
                <section aria-label="置顶卡片" className="pb-1">
                  <div className="flex items-center gap-1.5 px-1 pt-4">
                    <Icon name="pin" className="h-3.5 w-3.5 text-ink-400" />
                    <h2 className="text-caption font-medium text-ink-500">{t('置顶', 'Pinned')}</h2>
                  </div>
                  <div className="flex flex-col divide-y divide-line-soft">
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

              {dayGroups.map((group, groupIndex) => {
                const parts = dayParts(group.dateKey, today);
                const isToday = group.dateKey === today;
                return (
                  <section key={group.dateKey} className="group/day">
                    <div className="sticky top-0 z-10 -mx-4 flex items-baseline gap-2 bg-paper/85 px-5 pb-1 pt-5 backdrop-blur-xl">
                      <h2
                        className={
                          isToday
                            ? 'text-[13px] font-semibold tracking-wide text-ink-900'
                            : 'text-[13px] font-semibold tracking-wide text-ink-700'
                        }
                      >
                        {parts.primary}
                      </h2>
                      {parts.secondary ? (
                        <span className="font-mono text-micro tabular-nums text-ink-400">
                          {parts.secondary}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-col divide-y divide-line-soft pb-1">
                      {group.cards.map((card, cardIndex) => (
                        <CardView
                          key={card.id}
                          card={card}
                          variant="stream"
                          contextLibraryId={vaultId}
                          dateMode="time"
                          index={groupIndex === 0 ? cardIndex : undefined}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
            </>
          )}
        </div>
      </div>
      ) : activeExtraMode ? (
        <Suspense fallback={null}>
          <activeExtraMode.Component
            library={view.currentVault}
            folderId={folderId}
            cards={scopeCards}
            mode={activeExtraMode.id}
          />
        </Suspense>
      ) : null}
    </div>
  );
}