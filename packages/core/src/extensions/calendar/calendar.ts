/**
 * 纯领域层：日历视图日期网格与事件投影（月视图 / 周视图）。
 */

import { getDbIndex } from '../../domain/dbIndex';
import { todayKey } from '../../lib/date';
import { cardLabel, isNoteCard, type Card, type CrystalDb } from '../../domain/types';

export type CalendarEventKind = 'daily' | 'due' | 'captured';

export interface CalendarCardEvent {
  dateKey: string;
  kind: CalendarEventKind;
  card: Card;
  label: string;
}

export interface CalendarDayCell {
  dateKey: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateKeyLocal(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function parseDateKeyLocal(dateKey: string): Date {
  const m = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

/** 周一为一周首日，固定返回 42 格（6×7）月历网格。 */
export function buildMonthGrid(
  year: number,
  monthIndex0: number,
  today: string = todayKey(),
): CalendarDayCell[] {
  const firstOfMonth = new Date(year, monthIndex0, 1, 12, 0, 0);
  // JS getDay(): 0=Sun..6=Sat -> Monday-first offset 0..6
  const offset = (firstOfMonth.getDay() + 6) % 7;
  const start = new Date(year, monthIndex0, 1 - offset, 12, 0, 0);

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 12, 0, 0);
    const dk = formatDateKeyLocal(d);
    cells.push({
      dateKey: dk,
      day: d.getDate(),
      inMonth: d.getMonth() === monthIndex0 && d.getFullYear() === year,
      isToday: dk === today,
    });
  }
  return cells;
}

/** 周一到周日 7 格周历网格。 */
export function buildWeekGrid(
  anchorDateKey: string,
  today: string = todayKey(),
): CalendarDayCell[] {
  const anchor = parseDateKeyLocal(anchorDateKey);
  const offset = (anchor.getDay() + 6) % 7;
  const monday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - offset, 12, 0, 0);
  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i, 12, 0, 0);
    const dk = formatDateKeyLocal(d);
    cells.push({
      dateKey: dk,
      day: d.getDate(),
      inMonth: d.getMonth() === anchor.getMonth(),
      isToday: dk === today,
    });
  }
  return cells;
}

export function shiftMonth(
  year: number,
  monthIndex0: number,
  delta: number,
): { year: number; monthIndex0: number } {
  const d = new Date(year, monthIndex0 + delta, 1, 12, 0, 0);
  return { year: d.getFullYear(), monthIndex0: d.getMonth() };
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const d = parseDateKeyLocal(dateKey);
  d.setDate(d.getDate() + deltaDays);
  return formatDateKeyLocal(d);
}

export interface SelectCalendarEventsOptions {
  libraryId?: string | null;
  kinds?: readonly CalendarEventKind[];
}

export function selectCalendarEvents(
  db: CrystalDb,
  opts: SelectCalendarEventsOptions = {},
): Map<string, CalendarCardEvent[]> {
  const idx = getDbIndex(db);
  const libFilter = opts.libraryId || null;
  const kindSet = new Set<CalendarEventKind>(opts.kinds ?? ['daily', 'due', 'captured']);
  const map = new Map<string, CalendarCardEvent[]>();

  const push = (ev: CalendarCardEvent) => {
    const bucket = map.get(ev.dateKey);
    if (bucket) bucket.push(ev);
    else map.set(ev.dateKey, [ev]);
  };

  for (const card of idx.visibleCards) {
    if (libFilter && card.libraryId !== libFilter) continue;
    const label = cardLabel(card);

    let dailyKey: string | null = null;
    if (isNoteCard(card)) {
      const propDaily = card.properties?.dailyDate;
      if (typeof propDaily === 'string' && DATE_KEY_RE.test(propDaily)) {
        dailyKey = propDaily;
      } else {
        const m = label.trim().match(/^(\d{4}-\d{2}-\d{2})(?:\s|$)/);
        if (m) dailyKey = m[1];
      }
    }

    if (dailyKey && kindSet.has('daily')) {
      push({ dateKey: dailyKey, kind: 'daily', card, label });
    }

    const dueProp = card.properties?.dueDate;
    if (typeof dueProp === 'string' && DATE_KEY_RE.test(dueProp) && kindSet.has('due')) {
      push({ dateKey: dueProp, kind: 'due', card, label });
    }

    if (kindSet.has('captured')) {
      const capKey = (card.capturedDate || '').slice(0, 10);
      // 若同一张卡已在同一天作为「每日日记」显示，避免重复渲染两遍
      if (DATE_KEY_RE.test(capKey) && !(dailyKey === capKey && kindSet.has('daily'))) {
        push({ dateKey: capKey, kind: 'captured', card, label });
      }
    }
  }

  return map;
}
