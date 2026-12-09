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
import { MemoHeatmap } from '@/components/MemoHeatmap';
import { CardView } from '@/components/cards/CardView';
import { EmptyState, cn } from '@/components/ui';
import { selectDayActivity, selectHeatmap } from '@/domain/selectors';
import { formatMonthDay, formatReadableDate, todayKey } from '@/lib/date';
import { dayMarkdown, exportMarkdownFile, fileNameFor } from '@/lib/share';

export function MePage() {
  const { state, actions, view } = useApp();
  const today = todayKey();
  const selectedDate = state.db.prefs.selectedDateFilter ?? null;
  const activeDate = selectedDate ?? today;

  const heat = useMemo(() => selectHeatmap(state.db.cards, today), [state.db.cards, today]);
  const dayEntries = useMemo(() => selectDayActivity(state.db, activeDate), [state.db, activeDate]);
  const [exporting, setExporting] = useState(false);

  const dayLabel = selectedDate ? formatMonthDay(selectedDate) : '今天';
  const readableDate = formatReadableDate(activeDate, today);

  const handleExport = async () => {
    if (exporting) return;
    if (dayEntries.length === 0) {
      actions.issueToast('这一天还没有记录');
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
        actions.reportError(`导出失败：${outcome.error ?? '当前环境不允许'}`);
      } else {
        actions.issueToast(
          outcome.via === 'download' ? `已导出 ${activeDate} 的 Markdown` : '已导出 Markdown',
        );
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <section
      aria-label="每日复盘"
      data-me-page="true"
      className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      {/* 标准桌面工作区页头 */}
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line-soft bg-paper/92 px-6">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="text-[18px] font-semibold tracking-[-0.018em] text-ink-950">每日复盘</h1>
          <span className="font-mono text-[11.5px] tabular-nums text-ink-400">
            {readableDate} · {dayEntries.length} 条记录
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {selectedDate ? (
            <button
              type="button"
              onClick={() => actions.setSelectedDateFilter(null)}
              className="press inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
            >
              回到今天
            </button>
          ) : null}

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
            className="press inline-flex h-7 items-center gap-1.5 rounded-md border border-accent-200 bg-accent-50/80 px-2.5 text-[12px] font-medium text-accent-700 transition-colors hover:bg-accent-100"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5" />
            <span>AI 复盘{dayLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting || dayEntries.length === 0}
            className="press inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 shadow-hairline transition-colors hover:border-line-strong hover:text-ink-950 disabled:opacity-40"
          >
            <Icon name="download" className="h-3.5 w-3.5" />
            <span>{exporting ? '导出中…' : `导出 ${dayLabel} (.md)`}</span>
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[960px] space-y-5">
          {/* 1. 桌面四栏 KPI 指标卡（按容器实际宽度自适应） */}
          <div className="grid grid-cols-2 gap-3 @[620px]:grid-cols-4">
            <div className="rounded-xl border border-line-soft bg-surface px-4 py-3.5 shadow-hairline">
              <p className="text-[11.5px] font-medium text-ink-400">今日已记</p>
              <p className="mt-1.5 flex items-baseline gap-1">
                <span className="font-mono text-[26px] font-semibold leading-none tabular-nums text-jade-600">
                  {heat.todayCount}
                </span>
                <span className="text-[12px] text-ink-400">张</span>
              </p>
            </div>

            <div className="rounded-xl border border-line-soft bg-surface px-4 py-3.5 shadow-hairline">
              <p className="text-[11.5px] font-medium text-ink-400">连续记录</p>
              <p className="mt-1.5 flex items-baseline gap-1">
                <span className="font-mono text-[26px] font-semibold leading-none tabular-nums text-ink-950">
                  {heat.streak}
                </span>
                <span className="text-[12px] text-ink-400">天</span>
              </p>
            </div>

            <div className="rounded-xl border border-line-soft bg-surface px-4 py-3.5 shadow-hairline">
              <p className="text-[11.5px] font-medium text-ink-400">累计卡片</p>
              <p className="mt-1.5 flex items-baseline gap-1">
                <span className="font-mono text-[26px] font-semibold leading-none tabular-nums text-ink-950">
                  {heat.total}
                </span>
                <span className="text-[12px] text-ink-400">张</span>
              </p>
            </div>

            <button
              type="button"
              onClick={() => actions.openVaultCards('lib_uncategorized')}
              className="press rounded-xl border border-line-soft bg-surface px-4 py-3.5 text-left shadow-hairline transition-colors hover:border-amber-200 hover:bg-amber-50/40"
            >
              <p className="text-[11.5px] font-medium text-ink-400">待归库碎片</p>
              <p className="mt-1.5 flex items-baseline gap-1">
                <span
                  className={cn(
                    'font-mono text-[26px] font-semibold leading-none tabular-nums',
                    view.inboxCount > 0 ? 'text-amber-700' : 'text-ink-950',
                  )}
                >
                  {view.inboxCount}
                </span>
                <span className="text-[12px] text-ink-400">张</span>
              </p>
            </button>
          </div>

          {/* 2. 12 周记录热度图 */}
          <section
            aria-label="记录热度"
            className="rounded-xl border border-line-soft bg-surface p-5 shadow-hairline"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-[13.5px] font-semibold text-ink-900">记录热度</h2>
              <span className="text-[11.5px] text-ink-400">
                点击任意日期在下方预览当日卡片
              </span>
            </div>
            <MemoHeatmap
              selectedDate={selectedDate}
              onSelectDate={(date) => actions.setSelectedDateFilter(date)}
            />
          </section>

          {/* 3. 所选日期的卡片流（就地复盘，点开直接在右侧伴随栏阅读编辑） */}
          <section aria-label={`${dayLabel}的记录`}>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-[13.5px] font-semibold text-ink-900">
                  {readableDate} 的记录
                </h2>
                <span className="font-mono text-[11px] tabular-nums text-ink-400">
                  {dayEntries.length} 张
                </span>
              </div>
              <button
                type="button"
                onClick={() => actions.openDayInCards(activeDate)}
                className="press inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-accent-600 hover:bg-accent-50"
              >
                <span>在笔记流中聚焦查看</span>
                <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
              </button>
            </div>

            {dayEntries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-surface/60">
                <EmptyState
                  className="py-10"
                  icon={<Icon name="calendar" className="h-5 w-5" />}
                  title={`${dayLabel}还没有记录`}
                  description="随时按快捷键写下新卡片，或在热力图中点选其他活跃日期回看。"
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {dayEntries.map((entry, idx) => (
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
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
