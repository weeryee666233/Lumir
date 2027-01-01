/**
 * 桌面端「每日复盘」工作区页面（原手机端「我的」Tab 全面桌面化）：
 * - 标准 52px 桌面工作区顶栏：标题 + 日期标签 + 「AI 复盘」「导出 Markdown」；
 * - 顶部 4 栏等宽指标卡：今日已记 / 连续记录 / 累计卡片 / 待归库；
 * - 完整 12 周活动热力图：点击任意日期立即在下方筛选预览当日记录；
 * - 所选日期记录列表直接呈现在页面内，点击任意卡片在右侧伴随编辑栏打开，无需跳转离开复盘上下文。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { MemoHeatmap } from './MemoHeatmap';
import { CardView } from '@/components/cards/CardView';
import { EmptyState, cn } from '@/components/ui';
import { selectDayActivity, selectHeatmap } from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import { formatMonthDay, formatReadableDate, todayKey } from '@lumir/core/lib/date';
import { useI18n } from '@/i18n';
import { dayMarkdown, exportMarkdownFile, fileNameFor } from '@/lib/share';

export function MePage() {
  const { state, actions, view } = useApp();
  const { lang, t } = useI18n();
  const today = todayKey();
  const selectedDate = state.db.prefs.selectedDateFilter ?? null;
  const activeDate = selectedDate ?? today;

  const heat = useMemo(() => selectHeatmap(state.db.cards, today), [state.db.cards, today]);
  const dayEntries = useMemo(() => selectDayActivity(state.db, activeDate), [state.db, activeDate]);
  const [exporting, setExporting] = useState(false);

  const dayLabel = selectedDate ? formatMonthDay(selectedDate, lang) : t('今天', 'Today');
  const readableDate = formatReadableDate(activeDate, today, lang);

  const handleExport = async () => {
    if (exporting) return;
    if (dayEntries.length === 0) {
      actions.issueToast(t('这一天还没有记录', 'No notes for this day yet'));
      return;
    }
    setExporting(true);
    try {
      const outcome = await exportMarkdownFile(
        dayMarkdown(activeDate, dayEntries.map((entry) => entry.card)),
        fileNameFor(`lumir-${activeDate}`, 'md', 'lumir'),
        `Lumir · ${activeDate}`,
      );
      if (outcome.outcome === 'failed') {
        actions.reportError(`${t('导出失败：', 'Export failed: ')}${outcome.error ?? t('当前环境不允许', 'Not permitted in this environment')}`);
      } else {
        actions.issueToast(
          outcome.via === 'download'
            ? t(`已导出 ${activeDate} 的 Markdown`, `Exported Markdown for ${activeDate}`)
            : t('已导出 Markdown', 'Exported Markdown'),
        );
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <section
      aria-label={t('每日复盘', 'Daily Review')}
      data-me-page="true"
      className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-8 @[640px]:px-8">
        <div className="mx-auto max-w-[820px] animate-view-in">
          <header className="flex flex-wrap items-baseline justify-between gap-3 pb-6">
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink-950">
                {t('每日复盘', 'Daily Review')}
              </h1>
              <span className="text-[12.5px] text-ink-400">{readableDate}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedDate ? (
                <button
                  type="button"
                  onClick={() => actions.setSelectedDateFilter(null)}
                  className="press inline-flex h-7 items-center whitespace-nowrap rounded-md px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.045] hover:text-ink-950"
                >
                  {t('回到今天', 'Today')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() =>
                  actions.openAiSheet({
                    scope: 'all',
                    initialPrompt: selectedDate
                      ? t(
                          `帮我复盘 ${selectedDate} 这天记录的卡片，提炼核心主题、收获与待办`,
                          `Review the notes recorded on ${selectedDate} and summarize key themes, takeaways, and action items.`,
                        )
                      : t(
                          '帮我复盘今天记录的卡片，提炼核心主题、收获与下一步待办',
                          'Review today’s notes and summarize key themes, takeaways, and next action items.',
                        ),
                    autoSend: true,
                  })
                }
                className="press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.045] hover:text-ink-950"
              >
                <Icon name="sparkles" className="h-3.5 w-3.5 text-ink-400" />
                <span>{t('AI 复盘', 'AI Review')}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={exporting || dayEntries.length === 0}
                title={exporting ? t('导出中…', 'Exporting…') : t(`导出 ${dayLabel} (.md)`, `Export ${dayLabel} (.md)`)}
                className="press inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 transition-colors hover:border-line-strong hover:text-ink-950 disabled:opacity-40"
              >
                <Icon name="download" className="h-3.5 w-3.5 shrink-0" />
                <span>{exporting ? t('导出中…', 'Exporting…') : t(`导出 ${dayLabel} .md`, `Export .md`)}</span>
              </button>
            </div>
          </header>

          {/* 1 + 2. 合并为单一安静总览面板：去四宫格 KPI 卡片模板，左侧纯排版数字，右侧 12 周热力图 */}
          <section
            aria-label={t('记录总览与热度', 'Activity overview')}
            className="flex flex-col gap-5 rounded-xl border border-line-soft bg-surface px-5 py-4 @[640px]:flex-row @[640px]:items-center @[640px]:justify-between"
          >
            <div className="flex flex-wrap items-baseline gap-x-7 gap-y-3">
              <div>
                <p className="text-[11px] font-medium text-ink-400">{t('今日已记', 'Today')}</p>
                <p className="mt-1 font-mono text-[26px] font-semibold leading-none tabular-nums text-ink-950">
                  {heat.todayCount}
                </p>
              </div>
              <div className="h-7 w-px bg-line-soft" aria-hidden="true" />
              <div>
                <p className="text-[11px] font-medium text-ink-400">{t('连续', 'Streak')}</p>
                <p className="mt-1 flex items-baseline gap-0.5 font-mono text-[20px] font-semibold leading-none tabular-nums text-ink-800">
                  <span>{heat.streak}</span>
                  <span className="font-sans text-[11px] font-normal text-ink-400">{t('天', 'd')}</span>
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium text-ink-400">{t('累计', 'Total')}</p>
                <p className="mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums text-ink-800">
                  {heat.total}
                </p>
              </div>
              <button
                type="button"
                onClick={() => actions.openVaultCards(UNCATEGORIZED_LIB_ID)}
                className="press text-left transition-opacity hover:opacity-80"
              >
                <p className="text-[11px] font-medium text-ink-400">{t('待归库', 'Inbox')}</p>
                <p
                  className={cn(
                    'mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums',
                    view.inboxCount > 0 ? 'text-amber-700' : 'text-ink-400',
                  )}
                >
                  {view.inboxCount}
                </p>
              </button>
            </div>

            <div className="border-t border-line-soft pt-4 @[640px]:border-l @[640px]:border-t-0 @[640px]:pl-5 @[640px]:pt-0">
              <MemoHeatmap
                selectedDate={selectedDate}
                onSelectDate={(date) => actions.setSelectedDateFilter(date)}
              />
            </div>
          </section>

          {/* 3. 所选日期的卡片流 */}
          <section aria-label={t(`${dayLabel}的记录`, `Notes for ${dayLabel}`)} className="mt-8">
            <div className="mb-2 flex items-baseline justify-between gap-2 border-b border-line-soft pb-2.5">
              <div className="flex items-baseline gap-2">
                <h2 className="text-[14px] font-semibold text-ink-900">
                  {t(`${readableDate} 的记录`, `Notes · ${readableDate}`)}
                </h2>
                <span className="font-mono text-[11.5px] tabular-nums text-ink-400">
                  {dayEntries.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => actions.openDayInCards(activeDate)}
                className="press inline-flex items-center gap-1 text-[12px] font-medium text-ink-500 transition-colors hover:text-ink-950"
              >
                <span>{t('在笔记流中查看', 'Open in Stream')}</span>
                <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
              </button>
            </div>

            {dayEntries.length === 0 ? (
              <div className="py-10">
                <EmptyState
                  className="py-4"
                  title={t(`${dayLabel}还没有记录`, `No notes for ${dayLabel}`)}
                  description={t(
                    '点击热力图中其他活跃日期可回看历史记录。',
                    'Select another active day on the heatmap to review earlier notes.',
                  )}
                />
              </div>
            ) : (
              <div className="divide-y divide-line-soft">
                {dayEntries.map((entry, idx) => (
                  <CardView
                    key={entry.card.id}
                    card={entry.card}
                    variant="stream"
                    contextLibraryId={null}
                    dateMode="time"
                    index={idx}
                    className="!rounded-md !border-0 !bg-transparent !py-3.5 !shadow-none hover:!bg-paper-deep/55"
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
