import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { MemoHeatmap } from './MemoHeatmap';
import { selectDayActivity, selectHeatmap } from '@lumir/core/domain/selectors';
import { useI18n } from '@/i18n';
import { formatMonthDay, todayKey } from '@lumir/core/lib/date';
import { dayMarkdown, exportMarkdownFile, fileNameFor } from '@/lib/share';

export function DailyReviewSection() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const today = todayKey();
  const selectedDate = state.db.prefs.selectedDateFilter ?? null;
  const activeDate = selectedDate ?? today;
  const heat = useMemo(() => selectHeatmap(state.db.cards, today), [state.db.cards, today]);
  const [exporting, setExporting] = useState(false);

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
    <section aria-label={t('记录统计', 'Activity')} className="rounded-xl border border-line-soft bg-surface p-4">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <p className="text-micro font-medium text-ink-400">{t('今日已记', 'Today')}</p>
          <p className="mt-1 flex items-baseline gap-1">
            <span className="font-mono text-[32px] font-semibold leading-none tracking-tight tabular-nums text-ink-950">
              {heat.todayCount}
            </span>
            <span className="text-caption text-ink-400">{t('张', 'cards')}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-baseline gap-5 text-right">
          <div>
            <p className="flex items-baseline justify-end gap-0.5">
              <span className="font-mono text-headline font-semibold tabular-nums text-ink-800">
                {heat.streak}
              </span>
              <span className="text-micro text-ink-400">{t('天', 'd')}</span>
            </p>
            <p className="mt-0.5 text-micro text-ink-400">{t('连续', 'Streak')}</p>
          </div>
          <div>
            <p className="font-mono text-headline font-semibold tabular-nums text-ink-800">{heat.total}</p>
            <p className="mt-0.5 text-micro text-ink-400">{t('累计', 'Total')}</p>
          </div>
        </div>
      </div>

      <div className="mt-4 border-t border-line-soft pt-3.5">
        <MemoHeatmap selectedDate={selectedDate} onSelectDate={actions.openDayInCards} />
      </div>

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
        <button
          type="button"
          onClick={() => actions.openDayInCards(selectedDate)}
          className="press inline-flex h-10 min-w-0 items-center gap-1 rounded-lg px-2 text-caption font-medium text-ink-700 transition-colors hover:bg-black/[0.045] hover:text-ink-950"
        >
          <Icon name="cards" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
          <span className="truncate">{t(`查看${dayLabel}记录`, `View ${dayLabel}`)}</span>
          <Icon name="chevronRight" className="h-3.5 w-3.5 shrink-0 text-ink-300" />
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
            className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-caption font-medium text-ink-600 transition-colors hover:bg-black/[0.045] hover:text-ink-950"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5 text-ink-400" />
            {t('AI 复盘', 'AI Review')}
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting}
            aria-label={selectedDate ? `导出 ${activeDate} 的记录` : '导出今日记录'}
            className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-caption font-medium text-ink-700 transition-colors hover:border-line-strong hover:text-ink-950 disabled:opacity-40"
          >
            <Icon name="download" className="h-3.5 w-3.5" />
            {exporting ? t('导出中…', 'Exporting…') : selectedDate ? t('导出这天', 'Export day') : t('导出今日', 'Export')}
          </button>
        </div>
      </div>
    </section>
  );
}
