/**
 * 视图与编辑器滚动位置内存记忆（Desktop & Mobile 共享，纯会话态，不落盘）。
 */

const scrollMap = new Map<string, number>();

export function saveScrollPosition(key: string, top: number): void {
  if (!key || !Number.isFinite(top)) return;
  scrollMap.set(key, Math.max(0, top));
}

export function getScrollPosition(key: string): number {
  return scrollMap.get(key) ?? 0;
}

export function clearScrollPosition(key?: string): void {
  if (key) scrollMap.delete(key);
  else scrollMap.clear();
}
