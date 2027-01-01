/**
 * 每日记录热力图（12 周 × 7 天）—— v9 起只属于「我的」页。
 *
 * 为什么改成受控组件：
 * - 旧版直接写 `prefs.selectedDateFilter`，侧栏、Me 页和卡片流会互相干扰，
 *   而且它自己把「今日 / 连续 / 累计」三格统计也画在里面，放进复盘页会重复；
 * - 现在只负责"画格子 + 报日期"，选中态由父级拥有：
 *   「我的」页用它联动当日动态流，卡片流用它作为同一维度的日期聚焦。
 *
 * 交互细节沿用旧版：
 * - 格子是 `<button>`：键盘可遍历、读屏能读出"某日记了几条"；
 * - 手机没有 hover，选中日的信息必须常显；未来日期禁用；
 * - 同一格再点一次 = 取消选中（回到今天）。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { selectHeatmap } from '@lumir/core/domain/selectors';
import { formatMonthDay } from '@lumir/core/lib/date';
import { useI18n } from '@/i18n';
import { cn } from '@/components/ui';

/**
 * 5 档色阶：0 用纸面深色，1 / 2 / 3 / 4+ 逐级加深。
 * jade 色阶没有 800，最深一档的 hover 用 brightness 压暗，避免写死颜色。
 */
const CELL_TONES = [
  { bg: 'bg-paper-deep', hover: 'hover:bg-line' },
  { bg: 'bg-jade-200', hover: 'hover:bg-jade-300' },
  { bg: 'bg-jade-400', hover: 'hover:bg-jade-500' },
  { bg: 'bg-jade-500', hover: 'hover:bg-jade-600' },
  { bg: 'bg-jade-700', hover: 'hover:brightness-90' },
] as const;

function toneOf(count: number): (typeof CELL_TONES)[number] {
  if (count <= 0) return CELL_TONES[0];
  if (count === 1) return CELL_TONES[1];
  if (count === 2) return CELL_TONES[2];
  if (count === 3) return CELL_TONES[3];
  return CELL_TONES[4];
}

export interface MemoHeatmapProps {
  /** 当前选中的日期（YYYY-MM-DD）；null = 今天 */
  selectedDate: string | null;
  /** 点格子：选中某天 / 再点同一天传 null 取消 */
  onSelectDate: (dateKey: string | null) => void;
  className?: string;
}

export function MemoHeatmap({ selectedDate, onSelectDate, className }: MemoHeatmapProps) {
  const { state } = useApp();
  const { lang, t } = useI18n();
  const heat = useMemo(() => selectHeatmap(state.db.cards), [state.db.cards]);

  // 桌面悬停提示；触屏没有 hover，会自然回落到 selectedDate
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const hoverKey = hoveredKey && hoveredKey !== selectedDate ? hoveredKey : null;

  const WEEKDAY_LABELS = lang === 'en' ? (['M', '', 'W', '', 'F', '', 'S'] as const) : (['一', '', '三', '', '五', '', '日'] as const);

  return (
    <div className={cn('min-w-0', className)}>
      {/* 紧凑 12 周网格（固定桌面方格尺寸，带左侧星期轴与上方月份轴，不再撑爆首屏高度） */}
      <div className="overflow-x-auto pb-1">
        <div className="inline-flex flex-col gap-1.5">
          {/* 月份标签 */}
          <div className="flex items-end gap-1.5" aria-hidden="true">
            <span className="w-4 shrink-0" />
            <div className="relative h-3.5 flex-1 text-[10.5px] leading-none text-ink-400">
              {heat.monthLabels.map((month) => {
                const mNum = Number.parseInt(month.label, 10);
                const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                const displayLabel =
                  lang === 'en' && Number.isFinite(mNum) && mNum >= 1 && mNum <= 12
                    ? EN_MONTHS[mNum - 1]
                    : month.label;
                return (
                <span
                  key={month.weekIndex}
                  className="absolute top-0 whitespace-nowrap"
                  style={
                    month.weekIndex >= 10
                      ? { right: 0 }
                      : { left: `${(month.weekIndex / 12) * 100}%` }
                  }
                >
                  {displayLabel}
                </span>
                );
              })}
            </div>
          </div>

          {/* 星期标签 + 12 列 × 7 行格子 */}
          <div className="flex items-start gap-1.5">
            <div
              aria-hidden="true"
              className="grid w-4 shrink-0 grid-rows-7 gap-1 text-right text-[10px] leading-none text-ink-400"
            >
              {WEEKDAY_LABELS.map((label, idx) => (
                <span key={idx} className="flex h-[18px] items-center justify-end pr-0.5">
                  {label}
                </span>
              ))}
            </div>

            <div
              role="group"
              aria-label={t('最近 12 周记录热力图', 'Last 12 weeks activity heatmap')}
              className="flex gap-1"
              onMouseLeave={() => setHoveredKey(null)}
            >
              {heat.weeks.map((week, weekIndex) => (
                <div key={weekIndex} className="grid grid-rows-7 gap-1">
                  {week.map((cell) => {
                    const tone = toneOf(cell.count);
                    const isSelected = selectedDate === cell.dateKey;
                    return (
                      <button
                        key={cell.dateKey}
                        type="button"
                        disabled={cell.isFuture}
                        data-heatmap-day={cell.dateKey}
                        data-count={cell.count}
                        aria-label={
                          cell.isFuture
                            ? t(`${formatMonthDay(cell.dateKey, lang)}，未来日期`, `${formatMonthDay(cell.dateKey, lang)}, future date`)
                            : t(`${formatMonthDay(cell.dateKey, lang)}，记了 ${cell.count} 条`, `${formatMonthDay(cell.dateKey, lang)}, ${cell.count} notes`)
                        }
                        aria-current={isSelected ? 'date' : undefined}
                        title={
                          cell.isFuture
                            ? t(`${formatMonthDay(cell.dateKey, lang)} · 未来`, `${formatMonthDay(cell.dateKey, lang)} · future`)
                            : t(`${formatMonthDay(cell.dateKey, lang)} · 记了 ${cell.count} 条`, `${formatMonthDay(cell.dateKey, lang)} · ${cell.count} notes`)
                        }
                        onMouseEnter={() => setHoveredKey(cell.dateKey)}
                        onFocus={() => setHoveredKey(cell.dateKey)}
                        onBlur={() => setHoveredKey(null)}
                        onClick={() => onSelectDate(selectedDate === cell.dateKey ? null : cell.dateKey)}
                        className={cn(
                          'h-[18px] w-[18px] rounded-[4px] transition-colors',
                          cell.isFuture
                            ? 'cursor-default border border-dashed border-line-soft bg-transparent'
                            : cn(tone.bg, tone.hover),
                          // 今天与选中是两种 ring，同时开会互相覆盖颜色，所以选中优先
                          isSelected
                            ? 'ring-2 ring-accent-600 ring-offset-1 ring-offset-surface'
                            : cell.isToday
                              ? 'ring-1 ring-ink-900 ring-offset-1 ring-offset-surface'
                              : '',
                        )}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 说明行 + 图例：触屏上选中日的信息必须常显，且要写明如何取消 */}
      <div className="mt-2 flex min-h-3.5 items-center justify-between gap-2 text-micro">
        <span className={cn('min-w-0 flex-1', hoverKey ? 'truncate' : '')}>
          {hoverKey ? (
            <>
              <span className="font-medium text-ink-700">{formatMonthDay(hoverKey, lang)}</span>
              <span className="text-ink-400">{t(' · 记了 ', ' · ')}</span>
              <span className="font-mono font-semibold tabular-nums text-jade-700">
                {heat.countByDay[hoverKey] ?? 0}
              </span>
              <span className="text-ink-400">{t(' 条', ' notes')}</span>
            </>
          ) : selectedDate ? (
            <>
              <span className="text-ink-400">{t('正在看 ', 'Viewing ')}</span>
              <span className="font-medium text-ink-700">{formatMonthDay(selectedDate, lang)}</span>
              <span className="text-ink-400">{t(' · 点同一格回到今天', ' · click again for today')}</span>
            </>
          ) : (
            <span className="text-ink-400">{t('点格子按日回看', 'Click a day to filter')}</span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-[3px] pl-1 text-ink-400" aria-hidden="true">
          <span className="mr-0.5">{t('少', 'Less')}</span>
          {CELL_TONES.map((tone, index) => (
            <span
              key={tone.bg}
              className={cn('h-2.5 w-2.5 rounded-[2px]', tone.bg, index === 0 && 'border border-line-soft')}
            />
          ))}
          <span className="ml-0.5">{t('多', 'More')}</span>
        </span>
      </div>
    </div>
  );
}