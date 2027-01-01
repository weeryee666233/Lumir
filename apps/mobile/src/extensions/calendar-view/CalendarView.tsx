/**
 * 日历视图（CalendarView · 移动端适配版）：月视图 / 周视图。
 *
 * 移动端采用上下堆叠布局：
 * - 顶部：紧凑月/周日历网格（日期格内以彩色圆点提示日记/截止/创建数量，避免窄屏截断）；
 * - 下方：选中日期的日程详情列表 + 一键打开/新建日记 + 快速新增该日截止卡片。
 */

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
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

/** 日历事件语义分级（与桌面端对齐）：截止 > 日记 > 创建，取消全彩描边胶囊 */
const KIND_META: Record<CalendarEventKind, { zh: string; en: string; tag: string; dot: string }> = {
  due: { zh: '截止', en: 'Due', tag: 'text-amber-800 font-medium', dot: 'bg-amber-500' },
  daily: { zh: '日记', en: 'Daily', tag: 'text-ink-500', dot: 'bg-jade-500' },
  captured: { zh: '创建', en: 'Created', tag: 'text-ink-400', dot: 'bg-ink-300' },
};

const WEEKDAYS_ZH = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAYS_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

export function CalendarView({ onClose }: { onClose?: () => void } = {}) {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const open = state.ui.calendarOpen;
  const libraryId = state.ui.calendarLibraryId;
  const today = todayKey();
  const todayDate = parseDateKeyLocal(today);

  const [mode, setMode] = useState<'month' | 'week'>('month');
  const [cursor, setCursor] = useState({
    year: todayDate.getFullYear(),
    monthIndex0: todayDate.getMonth(),
  });
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [activeKinds, setActiveKinds] = useState<Record<CalendarEventKind, boolean>>({
    daily: true,
    due: true,
    captured: true,
  });
  const [newDatedTitle, setNewDatedTitle] = useState('');

  const handleClose = onClose ?? actions.closeCalendar;

  useEdgeSwipeBack({ enabled: open, onBack: handleClose });

  useEffect(() => {
    if (!open) return;
    const d = parseDateKeyLocal(selectedDate);
    setCursor({ year: d.getFullYear(), monthIndex0: d.getMonth() });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const enabledKinds = useMemo(
    () => (['daily', 'due', 'captured'] as CalendarEventKind[]).filter((k) => activeKinds[k]),
    [activeKinds],
  );

  const eventsMap = useMemo(
    () =>
      open
        ? selectCalendarEvents(state.db, {
            libraryId: libraryId || null,
            kinds: enabledKinds,
          })
        : new Map(),
    [open, state.db, libraryId, enabledKinds],
  );

  const cells = useMemo(() => {
    if (mode === 'week') return buildWeekGrid(selectedDate, today);
    return buildMonthGrid(cursor.year, cursor.monthIndex0, today);
  }, [mode, selectedDate, cursor, today]);

  if (!open) return null;

  const selectedEvents = (eventsMap.get(selectedDate) ?? []) as Array<{
    card: { id: string };
    kind: CalendarEventKind;
    label: string;
  }>;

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
      libraryId: libraryId ?? undefined,
      properties: { dueDate: selectedDate, status: '待开始' },
      openEditor: false,
    });
    if (id) setNewDatedTitle('');
  };

  const headerLabel =
    mode === 'week'
      ? `${cells[0]?.dateKey.slice(5)} ~ ${cells[6]?.dateKey.slice(5)}`
      : lang === 'en'
        ? `${cursor.year}-${String(cursor.monthIndex0 + 1).padStart(2, '0')}`
        : `${cursor.year}年${cursor.monthIndex0 + 1}月`;

  return (
    <div
      className="absolute inset-0 z-[65] flex animate-page-in flex-col bg-paper"
      data-calendar-view="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('日历视图', 'Calendar View')}
    >
      {/* 顶栏 */}
      <header className="relative z-20 shrink-0 border-b border-line-soft/80 bg-paper/92 backdrop-blur-xl">
        <div className="flex min-h-[52px] items-center gap-1.5 px-2 pb-1.5 pt-safe">
          <button
            type="button"
            onClick={handleClose}
            aria-label={t('返回', 'Back')}
            className="press -ml-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-xl text-ink-600 hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>

          <h1 className="min-w-0 flex-1 truncate text-[16px] font-semibold tracking-[-0.01em] text-ink-950">
            {headerLabel}
          </h1>

          {/* 月 / 周 切换 */}
          <div className="flex shrink-0 items-center gap-0.5 rounded-xl bg-paper-deep p-0.5">
            {(['month', 'week'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={cn(
                  'min-h-[34px] rounded-lg px-2.5 text-[12px] font-medium transition-colors',
                  mode === m
                    ? 'bg-surface text-ink-950 shadow-hairline'
                    : 'text-ink-500',
                )}
              >
                {m === 'month' ? t('月', 'M') : t('周', 'W')}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* 上下堆叠内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-safe pt-2.5">
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3 pb-6">
          {/* 周期切换与事件类型过滤 */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handlePrev}
                aria-label={t('上一周期', 'Previous')}
                className="press grid h-9 w-9 place-items-center rounded-xl border border-line bg-surface text-ink-600"
              >
                <Icon name="chevronLeft" className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleToday}
                className="press h-9 rounded-xl border border-line bg-surface px-3 text-[12.5px] font-medium text-ink-700"
              >
                {t('今天', 'Today')}
              </button>
              <button
                type="button"
                onClick={handleNext}
                aria-label={t('下一周期', 'Next')}
                className="press grid h-9 w-9 place-items-center rounded-xl border border-line bg-surface text-ink-600"
              >
                <Icon name="chevronRight" className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {(['due', 'daily', 'captured'] as CalendarEventKind[]).map((k) => {
                const meta = KIND_META[k];
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => toggleKind(k)}
                    className={cn(
                      'press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors',
                      activeKinds[k]
                        ? 'bg-black/[0.05] text-ink-900'
                        : 'text-ink-400 opacity-55',
                    )}
                  >
                    <span className={cn('h-1.5 w-1.5 rounded-full', meta.dot)} />
                    <span>{lang === 'en' ? meta.en : meta.zh}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 紧凑日历网格 */}
          <div className="overflow-hidden rounded-2xl border border-line bg-surface">
            <div className="grid grid-cols-7 border-b border-line-soft bg-paper-deep/50">
              {(lang === 'en' ? WEEKDAYS_EN : WEEKDAYS_ZH).map((wd, idx) => (
                <div
                  key={`${wd}_${idx}`}
                  className="py-1.5 text-center text-[11px] font-medium text-ink-500"
                >
                  {wd}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {cells.map((cell) => {
                const dayEvents = (eventsMap.get(cell.dateKey) ?? []) as Array<{
                  kind: CalendarEventKind;
                }>;
                const isSelected = cell.dateKey === selectedDate;
                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    onClick={() => setSelectedDate(cell.dateKey)}
                    className={cn(
                      'flex flex-col items-center justify-between border-b border-r border-line-soft/70 px-0.5 py-1.5 transition-colors',
                      mode === 'week' ? 'min-h-[68px]' : 'min-h-[52px]',
                      !cell.inMonth && mode === 'month' && 'bg-paper/60 opacity-60',
                      isSelected ? 'bg-accent-50/75 ring-1 ring-inset ring-accent-500' : 'active:bg-paper-deep/60',
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-6 w-6 place-items-center rounded-full font-mono text-[12px] font-medium tabular-nums',
                        cell.isToday
                          ? 'bg-ink-950 text-surface'
                          : isSelected
                            ? 'font-semibold text-accent-700'
                            : 'text-ink-800',
                      )}
                    >
                      {cell.day}
                    </span>

                    <div className="mt-1 flex min-h-[10px] items-center justify-center gap-0.5">
                      {dayEvents.slice(0, 3).map((ev, i) => (
                        <span
                          key={`${cell.dateKey}_dot_${i}`}
                          className={cn('h-1.5 w-1.5 rounded-full', KIND_META[ev.kind].dot)}
                        />
                      ))}
                      {dayEvents.length > 3 ? (
                        <span className="font-mono text-[9px] leading-none text-ink-400">
                          +{dayEvents.length - 3}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 选中日期详情与日程列表 */}
          <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[14px] font-semibold text-ink-950">
                  {selectedDate}
                </span>
                <span className="rounded-md bg-paper-deep px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink-500">
                  {selectedEvents.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => actions.openDailyNote(selectedDate)}
                className="press h-9 rounded-lg px-2.5 text-[12.5px] font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950"
              >
                {t('今日日记', 'Daily Note')}
              </button>
            </div>

            <form onSubmit={handleAddDatedCard} className="flex gap-2">
              <input
                type="text"
                value={newDatedTitle}
                onChange={(e) => setNewDatedTitle(e.target.value)}
                placeholder={t('在此日期新增卡片…', 'Add card due this day…')}
                className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-paper px-3 text-[13.5px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
              />
              <button
                type="submit"
                disabled={!newDatedTitle.trim()}
                className="press h-10 shrink-0 rounded-xl bg-ink-950 px-4 text-[13px] font-medium text-white disabled:opacity-35"
              >
                {t('添加', 'Add')}
              </button>
            </form>

            {selectedEvents.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-ink-400">
                {t('这一天暂无关联卡片', 'No notes on this date')}
              </p>
            ) : (
              <div className="divide-y divide-line-soft">
                {selectedEvents.map((ev, idx) => (
                  <button
                    key={`${ev.card.id}_${ev.kind}_${idx}`}
                    type="button"
                    onClick={() => actions.openEditor(ev.card.id, 'full')}
                    className="press flex min-h-[46px] w-full items-center justify-between gap-2.5 py-2.5 text-left"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', KIND_META[ev.kind].dot)} />
                      <span className="truncate text-[14px] font-medium text-ink-900">
                        {ev.label}
                      </span>
                    </span>
                    <span className={cn('shrink-0 text-[11.5px]', KIND_META[ev.kind].tag)}>
                      {lang === 'en' ? KIND_META[ev.kind].en : KIND_META[ev.kind].zh}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
