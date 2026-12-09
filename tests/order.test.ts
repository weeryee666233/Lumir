import { describe, expect, it } from 'vitest';
import {
  OrderExhausted,
  ORDER_LENGTH,
  ORDER_START,
  compareOrders,
  orderBetween,
  orderFromNumber,
  orderSequence,
  orderToNumber,
  sortByOrder,
} from '@/domain/order';

describe('分数索引 order', () => {
  it('数值与键可以互相转换，且保持码点序', () => {
    const samples = [1, 2, 61, 62, 63, 3843, 100_000, 1_000_000, 2 ** 40];
    for (const value of samples) {
      const key = orderFromNumber(value);
      expect(key).toHaveLength(ORDER_LENGTH);
      expect(orderToNumber(key)).toBe(value);
    }
    expect(orderFromNumber(62)).toBe('00000010');
    expect(orderFromNumber(63)).toBe('00000011');
    expect(compareOrders(orderFromNumber(62), orderFromNumber(63))).toBe(-1);
  });

  it('orderBetween 永远落在两端之间', () => {
    const a = orderFromNumber(1000);
    const b = orderFromNumber(2000);
    const mid = orderBetween(a, b);
    expect(compareOrders(a, mid)).toBe(-1);
    expect(compareOrders(mid, b)).toBe(-1);
  });

  it('连续插入 300 次后，键仍然唯一且保持有序', () => {
    // 模拟真实用法：从 30 个已有序的引用出发，反复"插到某一对相邻项之间"
    const ordered: string[] = Array.from({ length: 30 }, (_, index) =>
      orderFromNumber(ORDER_START + index * 1_000_000),
    );

    // 固定种子的伪随机，保证测试可复现
    let seedValue = 42;
    const nextRandom = () => {
      seedValue = (seedValue * 1103515245 + 12345) % 2_147_483_648;
      return seedValue / 2_147_483_648;
    };

    for (let i = 0; i < 300; i += 1) {
      const index = Math.floor(nextRandom() * (ordered.length - 1));
      const mid = orderBetween(ordered[index], ordered[index + 1]);
      ordered.splice(index + 1, 0, mid);
    }
    expect(new Set(ordered).size).toBe(ordered.length);
    expect([...ordered].sort()).toEqual(ordered); // 码点序 == 插入后的顺序
    expect(ordered).toHaveLength(330);
  });

  it('两端为空 / 单端为空时给出可用键', () => {
    const first = orderBetween(null, null);
    expect(orderToNumber(first)).toBe(ORDER_START);
    const appended = orderBetween(first, null);
    expect(compareOrders(first, appended)).toBe(-1);
    const prepended = orderBetween(null, first);
    expect(compareOrders(prepended, first)).toBe(-1);
    expect(orderSequence(3).every((key) => key.length === ORDER_LENGTH)).toBe(true);
    expect(new Set(orderSequence(3)).size).toBe(3);
  });

  it('区间用尽时抛 OrderExhausted（明确失败，不产生重复键）', () => {
    const a = orderFromNumber(500);
    const b = orderFromNumber(501);
    expect(() => orderBetween(a, b)).toThrow(OrderExhausted);
  });

  it('非法键会直接报错，而不是悄悄排错', () => {
    expect(() => orderToNumber('abc')).toThrow();
    expect(() => orderToNumber('0000000!')).toThrow();
  });
});