/**
 * 「我的」页（v10）：只做复盘与设置入口，**不放卡片列表**。
 *
 * 为什么去掉当日动态流：
 * - "看卡片"这件事在「卡片」页有完整的筛选 / 标签 / 文件夹 / 左滑操作，Me 再铺一遍是重复入口；
 * - 点热力图某一天 → 直接跳到「卡片」页并按那天聚焦，复盘 → 回看是一条直线，而不是在 Me 里造第二个列表。
 *
 * 页面只保留三层：
 * 1. 统计卡：今日已记 / 连续记录 / 累计卡片 + 12 周热力图（点日期 = 去卡片页）；
 * 2. 一行动作：在卡片页查看所选日期 + 导出这天（.md，复用既有导出逻辑）；
 * 3. 一条安静的存储状态（写入失败时可重试）。
 */

import { useEffect, useMemo, useState } from 'react';
import { useApp, useConciseMode } from '@/app/store';
import { TAB_SCROLL_TOP_EVENT, type TabScrollTopDetail } from '@/app/events';
import { useScrollMemory } from '@/app/scrollMemory';
import { Icon } from '@/components/Icon';
import { IconButton, cn } from '@/components/ui';
import { MemoHeatmap } from '@/components/MemoHeatmap';
import { selectDayActivity, selectHeatmap, selectTrashedCards } from '@lumir/core/domain/selectors';
import { countDueFlashcards } from '@lumir/core/domain/fsrs';
import { isModuleEnabled } from '@lumir/core/domain/modules';
import { useI18n } from '@/i18n';
import { formatMonthDay, todayKey } from '@lumir/core/lib/date';
import { dayMarkdown, exportMarkdownFile, fileNameFor } from '@/lib/share';

export function MePage() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const concise = useConciseMode();
  const today = todayKey();
  const selectedDate = state.db.prefs.selectedDateFilter ?? null;
  const activeDate = selectedDate ?? today;
  const heat = useMemo(() => selectHeatmap(state.db.cards, today), [state.db.cards, today]);
  const trashedCount = useMemo(() => selectTrashedCards(state.db).length, [state.db]);
  const showDailyReview = state.db.prefs.enableDailyReview === true;
  const atlasEnabled = state.db.prefs.enableKnowledgeAtlas === true;
  const tasksEnabled = state.db.prefs.enableTasksHub === true;
  const calendarEnabled = state.db.prefs.enableCalendarView === true;
  const flashcardsEnabled = state.db.prefs.enableFlashcardsReview === true;
  const dueFlashcards = useMemo(
    () => (flashcardsEnabled ? countDueFlashcards(state.db) : 0),
    [state.db, flashcardsEnabled],
  );
  const customStudioEnabled = isModuleEnabled(state.db.prefs, 'custom_card_studio');
  const templateCount = state.db.prefs.customCardTemplates?.length ?? 0;
  const hasAnyExtension =
    atlasEnabled || tasksEnabled || calendarEnabled || flashcardsEnabled || customStudioEnabled;
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(`me|${activeDate}`);
  const [exporting, setExporting] = useState(false);

  // 底部「我的」再点一次 → 平滑回顶
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TabScrollTopDetail>).detail;
      if (detail?.tab !== 'me') return;
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener(TAB_SCROLL_TOP_EVENT, handler);
    return () => window.removeEventListener(TAB_SCROLL_TOP_EVENT, handler);
  }, [scrollRef]);

  const dayLabel = selectedDate ? formatMonthDay(selectedDate, lang) : t('今天', 'Today');

  const handleExport = async () => {
    if (exporting) return;
    const entries = selectDayActivity(state.db, activeDate);
    if (entries.length === 0) {
      actions.issueToast('这一天还没有记录');
      return;
    }
    setExporting(true);
    try {
      const outcome = await exportMarkdownFile(
        dayMarkdown(activeDate, entries.map((entry) => entry.card)),
        fileNameFor(`lumir-${activeDate}`, 'md', 'lumir'),
        `Lumir · ${activeDate}`,
      );
      if (outcome.outcome === 'failed') {
        actions.reportError(`导出失败：${outcome.error ?? '当前环境不允许'}`);
      } else {
        actions.issueToast(
          outcome.via === 'download' ? `已导出 ${activeDate} 的 Markdown` : '已通过系统分享导出',
        );
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-me-page="true">
      <header className="mx-auto flex w-full max-w-2xl shrink-0 items-center justify-between gap-3 px-4 pb-1 pt-safe">
        <div className="min-w-0">
          <h1 className="text-display font-semibold tracking-tight text-ink-900">{t('我的', 'Me')}</h1>
        </div>
        <IconButton label={t('设置', 'Settings')} onClick={actions.openSettings} className="-mr-1 h-10 w-10 rounded-xl">
          <Icon name="settings" className="h-[19px] w-[19px]" />
        </IconButton>
      </header>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-tab-list pt-3"
      >
        <div className="mx-auto max-w-2xl">
          {/* 主视觉：统计 + 热力图。可在「设置 → 扩展模块」关闭。 */}
          {showDailyReview ? (
            <section aria-label={t('记录统计', 'Activity')} className="rounded-xl border border-line-soft bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-micro font-medium tracking-wide text-ink-400">{t('今日已记', 'Today')}</p>
                <p className="mt-1.5 flex items-baseline gap-1">
                  <span className="font-mono text-[38px] font-semibold leading-none tracking-tight tabular-nums text-jade-600">
                    {heat.todayCount}
                  </span>
                  <span className="text-caption text-ink-400">{t('张', 'cards')}</span>
                </p>
              </div>
              <div className="flex shrink-0 items-start gap-6 pt-1 text-right">
                <div>
                  <p className="flex items-baseline justify-end gap-0.5">
                    <span className="font-mono text-headline font-semibold tabular-nums text-ink-900">
                      {heat.streak}
                    </span>
                    <span className="text-micro text-ink-400">{t('天', 'd')}</span>
                  </p>
                  <p className="mt-1 text-micro text-ink-400">{t('连续记录', 'Streak')}</p>
                </div>
                <div>
                  <p className="font-mono text-headline font-semibold tabular-nums text-ink-900">{heat.total}</p>
                  <p className="mt-1 text-micro text-ink-400">{t('累计卡片', 'Total')}</p>
                </div>
              </div>
            </div>

            <div className="mt-4 border-t border-line-soft pt-3.5">
              <MemoHeatmap selectedDate={selectedDate} onSelectDate={actions.openDayInCards} />
            </div>

            {/* 复盘 → 回看 / AI 复盘 / 导出 */}
            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
              <button
                type="button"
                onClick={() => actions.openDayInCards(selectedDate)}
                className="press inline-flex h-10 min-w-0 items-center gap-1 rounded-xl px-2 text-caption font-medium text-accent-600 transition-colors hover:bg-accent-50"
              >
                <Icon name="cards" className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t(`查看${dayLabel}记录`, `View ${dayLabel}`)}</span>
                <Icon name="chevronRight" className="h-3.5 w-3.5 shrink-0 opacity-70" />
              </button>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    actions.openAiSheet({
                      scope: 'all',
                      initialPrompt: selectedDate
                        ? `帮我复盘 ${selectedDate} 这天记录的卡片，提炼核心主题、收获与待办`
                        : '帮我复盘今天记录的卡片，提炼核心主题、收获与下一步待办',
                      autoSend: true,
                    })
                  }
                  className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-accent-50 px-3 text-caption font-medium text-accent-700 transition-colors hover:bg-accent-100"
                >
                  <Icon name="sparkles" className="h-3.5 w-3.5" />
                  {t('AI 复盘', 'AI Review')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport()}
                  disabled={exporting}
                  aria-label={selectedDate ? `导出 ${activeDate} 的记录` : '导出今日记录'}
                  className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-line-strong/80 bg-surface px-3 text-caption font-medium text-ink-600 transition-colors hover:bg-paper-deep hover:text-ink-900 disabled:opacity-40"
                >
                  <Icon name="download" className="h-3.5 w-3.5" />
                  {exporting ? t('导出中…', 'Exporting…') : selectedDate ? t('导出这天', 'Export day') : t('导出今日', 'Export')}
                </button>
              </div>
            </div>
          </section>
          ) : null}

          {/* 扩展工具：仅在用户开启至少 1 项可选扩展时展示 */}
          {hasAnyExtension ? (
            <section aria-label={t('扩展工具', 'Extensions')} className="mt-5">
              <p className="mb-1.5 px-1.5 text-micro font-semibold tracking-wide text-ink-400">
                {t('扩展工具', 'Extensions')}
              </p>
              <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line-soft bg-surface">
                {atlasEnabled ? (
                  <button
                    type="button"
                    onClick={() => actions.openAtlas()}
                    className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-500">
                      <Icon name="map" className="h-[17px] w-[17px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-ink-800">{t('知识地图', 'Knowledge Atlas')}</span>
                      <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                        {t('语义缩放版图与关系拓扑浏览', 'Semantic zoom map & link topology')}
                      </span>
                    </span>
                    <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
                  </button>
                ) : null}

                {tasksEnabled ? (
                  <button
                    type="button"
                    onClick={() => actions.openTasksHub()}
                    className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-500">
                      <Icon name="todo" className="h-[17px] w-[17px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-ink-800">{t('待办中心', 'Tasks Hub')}</span>
                      <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                        {t('聚合跨库清单与今日待办', 'Aggregate tasks across all libraries')}
                      </span>
                    </span>
                    <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
                  </button>
                ) : null}

                {calendarEnabled ? (
                  <button
                    type="button"
                    onClick={() => actions.openCalendar()}
                    className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-500">
                      <Icon name="calendar" className="h-[17px] w-[17px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-ink-800">{t('日历视图', 'Calendar')}</span>
                      <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                        {t('月历/周历浏览日记、截止与新增卡片', 'Daily notes, due dates, and activity')}
                      </span>
                    </span>
                    <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
                  </button>
                ) : null}

                {flashcardsEnabled ? (
                  <button
                    type="button"
                    onClick={() => actions.openFlashcards()}
                    className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-500">
                      <Icon name="flip" className="h-[17px] w-[17px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-ink-800">{t('FSRS 间隔复习', 'FSRS Review')}</span>
                      <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                        {t('按记忆曲线复习抽认卡', 'Spaced repetition flashcard queue')}
                      </span>
                    </span>
                    {dueFlashcards > 0 ? (
                      <span className="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 font-mono text-micro font-semibold tabular-nums text-rose-600">
                        {dueFlashcards}
                      </span>
                    ) : null}
                    <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
                  </button>
                ) : null}

                {customStudioEnabled ? (
                  <button
                    type="button"
                    onClick={actions.openCustomStudio}
                    className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-500">
                      <Icon name="puzzle" className="h-[17px] w-[17px]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-ink-800">{t('自定义卡片工坊', 'Custom Card Studio')}</span>
                      <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                        {t('可视化配置参数滑块与安全计算公式', 'Build formula-driven interactive cards')}
                      </span>
                    </span>
                    {templateCount > 0 ? (
                      <span className="shrink-0 rounded-full bg-paper-deep px-2 py-0.5 font-mono text-micro font-semibold tabular-nums text-ink-600">
                        {templateCount}
                      </span>
                    ) : null}
                    <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
                  </button>
                ) : null}
              </div>
            </section>
          ) : null}

          {/* 数据与存储：单入口导入导出、回收站、静默存储状态（设置入口统一保留右上角齿轮） */}
          <section aria-label={t('数据与存储', 'Data & storage')} className={showDailyReview || hasAnyExtension ? 'mt-5' : 'mt-1'}>
            <p className="mb-1.5 px-1.5 text-micro font-semibold tracking-wide text-ink-400">
              {t('数据与存储', 'Data & storage')}
            </p>
            <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line-soft bg-surface">
              <button
                type="button"
                onClick={() => actions.openShare({})}
                className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                  <Icon name="share" className="h-[17px] w-[17px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-ink-800">
                    {t('导入 / 导出与备份', 'Import / Export & Backup')}
                  </span>
                  <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                    {t('.lumir 无损包、Obsidian Markdown 与 JSON 备份', '.lumir archive, Markdown & JSON backup')}
                  </span>
                </span>
                <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
              </button>

              <button
                type="button"
                onClick={actions.openTrash}
                className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                  <Icon name="trash" className="h-[17px] w-[17px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-ink-800">{t('回收站', 'Trash')}</span>
                  <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                    {trashedCount > 0
                      ? t(`${trashedCount} 张已删除卡片可随时恢复`, `${trashedCount} deleted cards can be restored`)
                      : t('删除的卡片会先安全暂存在这里', 'Deleted cards are kept safely here')}
                  </span>
                </span>
                {trashedCount > 0 ? (
                  <span className="shrink-0 rounded-full bg-paper-deep px-2 py-0.5 font-mono text-micro font-semibold tabular-nums text-ink-600">
                    {trashedCount}
                  </span>
                ) : null}
                <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
              </button>

              {state.ui.fallbackReason ? (
                <div className="flex min-h-13 items-center gap-3 bg-amber-50/90 px-4 py-3">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-amber-100 text-amber-700">
                    <Icon name="alert" className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-body font-medium text-amber-800">未持久化 · 数据暂存在内存</span>
                    <span className="block truncate text-micro text-amber-700/80">
                      {state.ui.fallbackReason}
                    </span>
                  </span>
                </div>
              ) : state.ui.saving === 'error' ? (
                <div className="flex min-h-13 items-center gap-3 bg-rose-50/90 px-4 py-3">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-rose-100 text-rose-600">
                    <Icon name="alert" className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium text-rose-700">本地写入失败</p>
                    <p className="truncate text-micro text-rose-600/80">{state.ui.saveError ?? '数据仍在内存中'}</p>
                  </div>
                  <button
                    type="button"
                    onClick={actions.retrySave}
                    className="press inline-flex h-9 shrink-0 items-center rounded-xl px-3 text-caption font-medium text-rose-700 hover:bg-rose-100"
                  >
                    重试
                  </button>
                </div>
              ) : (
                <div className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-jade-50">
                    <span
                      className={cn(
                        'h-2.5 w-2.5 rounded-full',
                        state.ui.saving === 'saving' ? 'animate-pulse-dot bg-amber-400' : 'bg-jade-500',
                      )}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-ink-800">
                      {state.ui.saving === 'saving'
                        ? t('保存中…', 'Saving…')
                        : concise
                          ? t('本地离线存储', 'Local storage')
                          : t('本地离线安全存储', 'Stored safely on device')}
                    </span>
                  </span>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}