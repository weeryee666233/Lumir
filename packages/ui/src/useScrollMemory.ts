/**
 * 三个主 Tab 的滚动位置记忆（v9）。
 *
 * 为什么需要：底部三栏是**平级**切换，用户从「卡片」切到「我的」再回来，
 * 应该还在刚才那一段，而不是被丢回列表顶部。三个 Tab 各自挂载 / 卸载，
 * 所以把 scrollTop 按 key 存在模块级 Map 里（不落库：滚动位置是浏览状态，不是数据）。
 *
 * 用法：
 *   const { ref, onScroll } = useScrollMemory<HTMLDivElement>('cards');
 *   <div ref={ref} onScroll={onScroll} className="overflow-y-auto" />
 *
 * 关键点：
 * - 恢复用 `useLayoutEffect`（绘制前）完成，不会先闪一下顶部再跳；
 * - 保存用 rAF 合并：手指滚动时每帧最多写一次 Map，不在 scroll 事件里做重活；
 * - 卸载时把最后位置补写一次（rAF 还没跑的拍子不会丢）。
 */

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

const positions = new Map<string, number>();

export interface ScrollMemory<T extends HTMLElement> {
  ref: RefObject<T | null>;
  onScroll: () => void;
}

export function useScrollMemory<T extends HTMLElement = HTMLDivElement>(key: string): ScrollMemory<T> {
  const ref = useRef<T | null>(null);
  const frameRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const top = positions.get(key) ?? 0;
    // scrollTop 超出当前内容高度时浏览器会自己夹住，不会出现空白页
    if (top > 0) element.scrollTop = top;
    return () => {
      // 卸载时补写：切 Tab 的那一下可能还有一帧没被 rAF 写进去
      positions.set(key, element.scrollTop);
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [key]);

  const onScroll = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const element = ref.current;
      if (element) positions.set(key, element.scrollTop);
    });
  }, [key]);

  return { ref, onScroll };
}