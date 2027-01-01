/**
 * C3 · 日历视图（CalendarView）：月视图 / 周视图。
 *
 * 同时支持两种形态：
 * - 顶层页面（`{ kind: 'calendar' }`）：聚合全库每日日记、截止日期与创建记录；
 * - 内嵌于 `LibraryHubView` 的「日历」视角（传入 `embeddedLibraryId`）。
 */

import { useMemo, useState, type FormEvent } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  buildMonthGrid,
  buildWeekGrid,
  parseDateKeyLocal,
  selectCalendarEvents,
  shiftDateKey,
  shiftMonth,
  type CalendarEventKind,
} from '@lumir/core/extensions/calendar/calendar';
import { useI18n } from '@/i18n';
import { todayKey } from '@lumir/core/lib/date';

/** 日历事件语义分级：截止（唯一带微底提示）> 日记（玉绿点）> 创建（中性点），取消全彩描边胶囊 */
const KIND_META: Record<CalendarEventKind, { zh: string; en: string; cell: string; tag: string; dot: string }> = {
  due: { zh: '截止', en: 'Due', cell: 'bg-amber-50/90 text-amber-900 font-medium', tag: 'text-amber-800 font-medium', dot: 'bg-amber-500' },
  daily: { zh: '日记', en: 'Daily', cell: 'text-ink-800', tag: 'text-ink-500', dot: 'bg-jade-500' },
  captured: { zh: '创建', en: 'Created', cell: 'text-ink-500', tag: 'text-ink-400', dot: 'bg-ink-300' },
};

const WEEKDAYS_ZH = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface CalendarViewProps {
  embeddedLibraryId?: string | null;
}

export function CalendarView({ embeddedLibraryId = null }: CalendarViewProps) {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const today = todayKey();
  const todayDate = parseDateKeyLocal(today);

  const [mode, setMode] = useState<'month' | 'week'>('month');
  const [cursor, setCursor] = useState({ year: todayDate.getFullYear(), monthIndex0: todayDate.getMonth() });
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [activeKinds, setActiveKinds] = useState<Record<CalendarEventKind, boolean>>({
    daily: true,
    due: true,
    captured: true,
  });
  const [newDatedTitle, setNewDatedTitle] = useState('');

  const enabledKinds = useMemo(
    () => (['daily', 'due', 'captured'] as CalendarEventKind[]).filter((k) => activeKinds[k]),
    [activeKinds],
  );

  const eventsMap = useMemo(
    () =>
      selectCalendarEvents(state.db, {
        libraryId: embeddedLibraryId,
        kinds: enabledKinds,
      }),
    [state.db, embeddedLibraryId, enabledKinds],
  );

  const cells = useMemo(() => {
    if (mode === 'week') return buildWeekGrid(selectedDate, today);
    return buildMonthGrid(cursor.year, cursor.monthIndex0, today);
  }, [mode, selectedDate, cursor, today]);

  const selectedEvents = eventsMap.get(selectedDate) ?? [];

  const toggleKind = (kind: CalendarEventKind) => {
    setActiveKinds((prev) => ({ ...prev, [kind]: !prev[kind] }));
  };

  const handlePrev = () => {
    if (mode === 'week') {
      setSelectedDate((d) => shiftDateKey(d, -7));
    } else {
      setCursor((c) => shiftMonth(c.year, c.monthIndex0, -1));
    }
  };

  const handleNext = () => {
    if (mode === 'week') {
      setSelectedDate((d) => shiftDateKey(d, 7));
    } else {
      setCursor((c) => shiftMonth(c.year, c.monthIndex0, 1));
    }
  };

  const handleToday = () => {
    setCursor({ year: todayDate.getFullYear(), monthIndex0: todayDate.getMonth() });
    setSelectedDate(today);
  };

  const handleAddDatedCard = (e: FormEvent) => {
    e.preventDefault();
    const title = newDatedTitle.trim();
    if (!title) return;
    const id = actions.createCardFromTemplate({
      markdown: `# ${title}\n\n`,
      libraryId: embeddedLibraryId ?? undefined,
      properties: { dueDate: selectedDate, status: '待开始' },
      openEditor: false,
    });
    if (id) setNewDatedTitle('');
  };

  const headerLabel =
    mode === 'week'
      ? `${cells[0]?.dateKey} ~ ${cells[6]?.dateKey}`
      : lang === 'en'
        ? `${cursor.year}-${String(cursor.monthIndex0 + 1).padStart(2, '0')}`
        : `${cursor.year} 年 ${cursor.monthIndex0 + 1} 月`;

  const inner = (
    <div className="flex min-h-0 flex-col gap-4">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className={cn('font-semibold tracking-[-0.02em] text-ink-950', embeddedLibraryId ? 'text-[16px]' : 'text-[22px]')}>
            {headerLabel}
          </h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handlePrev}
              aria-label={t('上一周期', 'Previous')}
              className="press grid h-7 w-7 place-items-center rounded-lg border border-line bg-surface text-ink-600 hover:bg-paper-deep"
            >
              <Icon name="chevronLeft" className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToday}
              className="press h-7 rounded-lg border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 hover:bg-paper-deep"
            >
              {t('今天', 'Today')}
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label={t('下一周期', 'Next')}
              className="press grid h-7 w-7 place-items-center rounded-lg border border-line bg-surface text-ink-600 hover:bg-paper-deep"
            >
              <Icon name="chevronRight" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1">
            {(['due', 'daily', 'captured'] as CalendarEventKind[]).map((k) => {
              const meta = KIND_META[k];
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => toggleKind(k)}
                  className={cn(
                    'press inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors',
                    activeKinds[k]
                      ? 'bg-black/[0.045] text-ink-900'
                      : 'text-ink-400 opacity-60 hover:text-ink-600',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', meta.dot)} />
                  <span>{lang === 'en' ? meta.en : meta.zh}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-0.5 rounded-lg bg-black/[0.045] p-0.5">
            {(['month', 'week'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors',
                  mode === m
                    ? 'bg-surface text-ink-950 shadow-hairline'
                    : 'text-ink-500 hover:text-ink-900',
                )}
              >
                {m === 'month' ? t('月', 'Month') : t('周', 'Week')}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 日历网格 + 右侧日期详情 */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          <div className="grid grid-cols-7 border-b border-line-soft bg-paper/60">
            {(lang === 'en' ? WEEKDAYS_EN : WEEKDAYS_ZH).map((wd) => (
              <div key={wd} className="py-2 text-center text-[11.5px] font-medium text-ink-500">
                {wd}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {cells.map((cell) => {
              const dayEvents = eventsMap.get(cell.dateKey) ?? [];
              const isSelected = cell.dateKey === selectedDate;
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => setSelectedDate(cell.dateKey)}
                  className={cn(
                    'flex min-h-[84px] flex-col items-start gap-1 border-b border-r border-line-soft p-1.5 text-left transition-colors',
                    mode === 'week' && 'min-h-[180px]',
                    !cell.inMonth && mode === 'month' && 'bg-paper/60 text-ink-300',
                    isSelected ? 'bg-accent-50/40 ring-1 ring-inset ring-accent-500/60' : 'hover:bg-paper/50',
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 font-mono text-[11px] font-medium tabular-nums',
                      cell.isToday
                        ? 'bg-ink-950 text-surface'
                        : isSelected
                          ? 'font-semibold text-accent-700'
                          : cell.inMonth
                            ? 'text-ink-700'
                            : 'text-ink-400/75',
                    )}
                  >
                    {cell.day}
                  </span>
                  <div className="flex w-full flex-col gap-0.5 overflow-hidden">
                    {dayEvents.slice(0, mode === 'week' ? 8 : 3).map((ev, i) => (
                      <span
                        key={`${ev.card.id}_${ev.kind}_${i}`}
                        className={cn(
                          'flex items-center gap-1 truncate rounded px-1 py-px text-[11px] leading-tight',
                          KIND_META[ev.kind].cell,
                        )}
                      >
                        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', KIND_META[ev.kind].dot)} />
                        <span className="truncate">{ev.label}</span>
                      </span>
                    ))}
                    {dayEvents.length > (mode === 'week' ? 8 : 3) ? (
                      <span className="px-1 font-mono text-[10px] text-ink-400">
                        +{dayEvents.length - (mode === 'week' ? 8 : 3)}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 当日详情面板 */}
        <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[13.5px] font-semibold tabular-nums text-ink-950">{selectedDate}</span>
            <button
              type="button"
              onClick={() => actions.openDailyNote(selectedDate)}
              className="press rounded-md px-2 py-1 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.045] hover:text-ink-950"
            >
              {t('今日日记', 'Daily Note')}
            </button>
          </div>

          <form onSubmit={handleAddDatedCard} className="flex gap-1.5">
            <input
              type="text"
              value={newDatedTitle}
              onChange={(e) => setNewDatedTitle(e.target.value)}
              placeholder={t('在此日期新增卡片…', 'Add card due this day…')}
              className="h-8 min-w-0 flex-1 rounded-md border border-line bg-paper px-2.5 text-[12px] text-ink-900 outline-none focus:border-ink-300 focus:bg-surface"
            />
            <button
              type="submit"
              disabled={!newDatedTitle.trim()}
              className="press h-8 shrink-0 rounded-md bg-ink-950 px-2.5 text-[12px] font-medium text-surface disabled:opacity-30"
            >
              {t('添加', 'Add')}
            </button>
          </form>

          <div className="flex-1 divide-y divide-line-soft overflow-y-auto">
            {selectedEvents.length === 0 ? (
              <p className="py-10 text-center text-[12.5px] text-ink-400">
                {t('这一天暂无关联卡片', 'No notes on this date')}
              </p>
            ) : (
              selectedEvents.map((ev, idx) => (
                <button
                  key={`${ev.card.id}_${ev.kind}_${idx}`}
                  type="button"
                  onClick={() => actions.openEditor(ev.card.id, 'peek')}
                  onDoubleClick={() => actions.openEditor(ev.card.id, 'full')}
                  className="press flex w-full items-center justify-between gap-2 py-2.5 text-left transition-colors hover:text-accent-700"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', KIND_META[ev.kind].dot)} />
                    <span className="truncate text-[13px] font-medium text-ink-900">
                      {ev.label}
                    </span>
                  </span>
                  <span className={cn('shrink-0 text-[11px]', KIND_META[ev.kind].tag)}>
                    {lang === 'en' ? KIND_META[ev.kind].en : KIND_META[ev.kind].zh}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (embeddedLibraryId) {
    return <div className="py-1">{inner}</div>;
  }

  return (
    <section
      aria-label={t('日历视图', 'Calendar View')}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-paper px-5 py-7 sm:px-8"
    >
      <div className="mx-auto w-full max-w-[1140px] animate-view-in">{inner}</div>
    </section>
  );
}
