/**
 * 日期与时间工具。
 *
 * 全项目只有两种时间表示：
 * - `DateKey`：'YYYY-MM-DD'，用于按日聚合（时间流 / 热力图 / 日期筛选）；
 * - `Timestamp`：'YYYY-MM-DD HH:mm'，用于卡片上的记录时间（本地时区，不存 UTC）。
 *
 * 规则：两者都是**本地时间的字符串**，不做时区换算——这是本地优先产品的选择：
 * 用户在自己的手机上看到的时间就是他按下发送的时间。
 */

export type DateKey = string;
export type Timestamp = string;

const WEEKDAYS_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toDateKey(date: Date): DateKey {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function toTimestamp(date: Date): Timestamp {
  return `${toDateKey(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function parseDateKey(key: DateKey): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

export function parseTimestamp(ts: Timestamp): Date {
  const [datePart, timePart = '00:00'] = ts.split(' ');
  const base = parseDateKey(datePart);
  const [hh, mm] = timePart.split(':').map(Number);
  base.setHours(hh ?? 0, mm ?? 0, 0, 0);
  return base;
}

/** 卡片时间戳所属的日期键。空值回退到今天，保证聚合不漏卡。 */
export function dayKeyOfTimestamp(ts: Timestamp | string | undefined | null, fallback?: DateKey): DateKey {
  if (!ts) return fallback ?? todayKey();
  return ts.slice(0, 10);
}

/** 时间戳里的 'HH:mm'。 */
export function timeOfTimestamp(ts: Timestamp | string | undefined | null): string {
  if (!ts) return '';
  return ts.length > 10 ? ts.slice(11, 16) : '';
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function startOfDay(date: Date): Date {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

export function todayKey(now: Date = new Date()): DateKey {
  return toDateKey(now);
}

/** '11月16日 周日' */
export function formatMonthDay(key: DateKey): string {
  const d = parseDateKey(key);
  if (Number.isNaN(d.getTime())) return key || '未知日期';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS_CN[d.getDay()]}`;
}

/**
 * 时间流分组标题：今天 / 昨天 / '11月14日 周五'。
 * 跨年时补年份，避免"2025 年 12 月"读成今年。
 */
export function formatReadableDate(key: DateKey, today: DateKey = todayKey()): string {
  const todayDate = parseDateKey(today);
  const target = parseDateKey(key);
  if (Number.isNaN(target.getTime()) || Number.isNaN(todayDate.getTime())) {
    return key || '未知日期';
  }
  const diffDays = Math.round((startOfDay(todayDate).getTime() - startOfDay(target).getTime()) / 86_400_000);

  if (diffDays === 0) return `今天 · ${target.getMonth() + 1}月${target.getDate()}日`;
  if (diffDays === 1) return `昨天 · ${target.getMonth() + 1}月${target.getDate()}日`;

  const weekday = WEEKDAYS_CN[target.getDay()];
  if (target.getFullYear() !== todayDate.getFullYear()) {
    return `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日 ${weekday}`;
  }
  return `${target.getMonth() + 1}月${target.getDate()}日 ${weekday}`;
}

/** '16' —— 热力图悬停提示用。 */
export function dayOfMonth(key: DateKey): number {
  return parseDateKey(key).getDate();
}

/** 两个日期键相差的天数（a - b）。 */
export function diffDays(a: DateKey, b: DateKey): number {
  return Math.round((startOfDay(parseDateKey(a)).getTime() - startOfDay(parseDateKey(b)).getTime()) / 86_400_000);
}

/** 是否为未来日期（按日粒度）。 */
export function isFutureDay(key: DateKey, today: DateKey = todayKey()): boolean {
  return key > today;
}