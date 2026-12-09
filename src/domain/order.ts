/**
 * 分数索引（fractional index）。
 *
 * 为什么不用整数序号：同层插入一张卡 / 一个专题时，整数序号要重排后面所有行（O(n) 写，
 * 而且并发下容易撞）。分数索引让"插到两者之间"永远是**一次写入**。
 *
 * 实现口径（与 knowledge-tree 的 M0 一致，避免两套心智）：
 * - 8 位定长 base62，码点序 == 数值序；62^8 ≈ 2.18e14 < 2^53，可被 double 精确表示；
 * - 比较必须用 `<` / `>`（码点序），**不能用 localeCompare**（受语言环境影响）；
 * - 区间用尽时抛 `OrderExhausted`，由调用方整理（本项目规模下触达不到，但要有明确失败）。
 */

export const ORDER_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const ORDER_LENGTH = 8;
const BASE = 62;
const MAX_VALUE = BASE ** ORDER_LENGTH - 1; // 218340105584895
const MIN_VALUE = 1;

/** 第一次插入时的位置：留足左右空间（62^6 ≈ 5.68e10）。 */
export const ORDER_START = BASE ** 6;

/** 相邻两次插入的默认间隔（62^4 ≈ 1477 万，正常使用触达不到上限）。 */
export const ORDER_STEP = BASE ** 4;

export class OrderExhausted extends Error {
  constructor(a?: string | null, b?: string | null) {
    super(`分数索引区间已用尽：(${a ?? '-∞'}, ${b ?? '+∞'})`);
    this.name = 'OrderExhausted';
  }
}

function assertOrderKey(key: string): void {
  if (key.length !== ORDER_LENGTH) {
    throw new Error(`非法的分数索引：'${key}'（长度必须为 ${ORDER_LENGTH}）`);
  }
  for (const ch of key) {
    if (!ORDER_ALPHABET.includes(ch)) {
      throw new Error(`非法的分数索引：'${key}'（含非法字符 '${ch}'）`);
    }
  }
}

export function orderToNumber(key: string): number {
  assertOrderKey(key);
  let value = 0;
  for (const ch of key) value = value * BASE + ORDER_ALPHABET.indexOf(ch);
  return value;
}

export function orderFromNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`非法的分数索引数值：${value}`);
  const clamped = Math.min(MAX_VALUE, Math.max(MIN_VALUE, Math.round(value)));
  let rest = clamped;
  const chars: string[] = [];
  for (let i = 0; i < ORDER_LENGTH; i += 1) {
    chars.push(ORDER_ALPHABET[rest % BASE] ?? '0');
    rest = Math.floor(rest / BASE);
  }
  return chars.reverse().join('');
}

/** 码点序比较（唯一允许的比较方式）。 */
export function compareOrders(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function isValidOrder(key: string | null | undefined): key is string {
  if (!key || key.length !== ORDER_LENGTH) return false;
  for (const ch of key) if (!ORDER_ALPHABET.includes(ch)) return false;
  return true;
}

/**
 * 取 (a, b) 之间的一个新键。
 * - 两端都空 → ORDER_START
 * - 只有 a → a + STEP（追加到末尾）
 * - 只有 b → b - STEP（插入到最前）
 * - 两边都有 → 数值中点
 */
export function orderBetween(a?: string | null, b?: string | null): string {
  const aNum = a ? orderToNumber(a) : null;
  const bNum = b ? orderToNumber(b) : null;

  if (aNum === null && bNum === null) return orderFromNumber(ORDER_START);

  if (aNum !== null && bNum === null) {
    const candidate = aNum + ORDER_STEP;
    if (candidate <= MAX_VALUE) return orderFromNumber(candidate);
    const fallback = Math.floor((aNum + MAX_VALUE) / 2);
    if (fallback <= aNum) throw new OrderExhausted(a, b);
    return orderFromNumber(fallback);
  }

  if (aNum === null && bNum !== null) {
    const candidate = bNum - ORDER_STEP;
    if (candidate >= MIN_VALUE) return orderFromNumber(candidate);
    const fallback = Math.floor((MIN_VALUE + bNum) / 2);
    if (fallback >= bNum) throw new OrderExhausted(a, b);
    return orderFromNumber(fallback);
  }

  const low = aNum as number;
  const high = bNum as number;
  if (high - low < 2) throw new OrderExhausted(a, b);
  return orderFromNumber(Math.floor((low + high) / 2));
}

/**
 * 生成长度为 count 的**递增**等距序列（批量重排 / 种子数据用）。
 * 递增很重要：调用方通常按"期望显示顺序"逐项赋值，递减会让顺序整体反过来。
 */
export function orderSequence(count: number, from: number = ORDER_START): string[] {
  return Array.from({ length: count }, (_, i) => orderFromNumber(from + i * ORDER_STEP));
}

/** 按分数索引升序排序（稳定：同值保持原顺序）。 */
export function sortByOrder<T extends { sortOrder: string }>(items: readonly T[]): T[] {
  return [...items].sort((x, y) => compareOrders(x.sortOrder, y.sortOrder));
}

/** 给一组已有项推算"追加到末尾"的键。 */
export function orderAppend(last: { sortOrder: string } | undefined): string {
  return orderBetween(last?.sortOrder ?? null, null);
}