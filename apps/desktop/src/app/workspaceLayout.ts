/**
 * 工作区布局尺寸 / 分屏状态 / 快速视图命名的纯函数工具（可独立单测）。
 */

import type { AppLanguage, ViewType, WorkspaceView } from '@lumir/core/domain/types';
import { getStorageServices } from '@lumir/storage';
import type { WorkspaceRoute } from './store';

export const WORKSPACE_LAYOUT_STORAGE_KEY = 'lumir_workspace_layout_v1';
export const LUMIR_ROUTE_DRAG_MIME = 'application/x-lumir-route';

export type DropSplitZone = 'left' | 'right' | 'bottom' | 'center';

const VALID_ROUTE_KINDS = new Set<WorkspaceRoute['kind']>([
  'start',
  'inbox',
  'all',
  'library',
  'view',
  'doc',
  'ai',
  'graph',
  'atlas',
  'review',
  'tasks',
  'flashcards',
  'calendar',
  'module',
]);

export function encodeDraggedRoute(route: WorkspaceRoute): string {
  return JSON.stringify(route);
}

export function decodeDraggedRoute(raw: string): WorkspaceRoute | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const kind = parsed.kind;
    if (typeof kind !== 'string' || !VALID_ROUTE_KINDS.has(kind as WorkspaceRoute['kind'])) {
      return null;
    }
    switch (kind) {
      case 'doc':
        return typeof parsed.cardId === 'string' && parsed.cardId ? (parsed as unknown as WorkspaceRoute) : null;
      case 'view':
        return typeof parsed.viewId === 'string' &&
          parsed.viewId &&
          (parsed.mode === 'canvas' || parsed.mode === 'assemble')
          ? (parsed as unknown as WorkspaceRoute)
          : null;
      case 'library':
        return typeof parsed.libraryId === 'string' &&
          parsed.libraryId &&
          (parsed.tab === 'notes' || parsed.tab === 'views' || parsed.tab === 'assets')
          ? (parsed as unknown as WorkspaceRoute)
          : null;
      case 'module':
        return typeof parsed.moduleId === 'string' && parsed.moduleId ? (parsed as unknown as WorkspaceRoute) : null;
      default:
        return parsed as unknown as WorkspaceRoute;
    }
  } catch {
    return null;
  }
}

export function reorderTabs<T extends { key: string; pinned?: boolean }>(
  tabs: readonly T[],
  fromKey: string,
  toKey: string,
): T[] {
  if (fromKey === toKey) return [...tabs];
  const fromIdx = tabs.findIndex((tb) => tb.key === fromKey);
  const toIdx = tabs.findIndex((tb) => tb.key === toKey);
  if (fromIdx < 0 || toIdx < 0) return [...tabs];
  const fromPinned = Boolean(tabs[fromIdx].pinned);
  const toPinned = Boolean(tabs[toIdx].pinned);
  if (fromPinned !== toPinned) return [...tabs];
  const next = [...tabs];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  // 保持固定标签始终位于非固定标签之前
  const pinned = next.filter((tb) => Boolean(tb.pinned));
  const unpinned = next.filter((tb) => !tb.pinned);
  return [...pinned, ...unpinned];
}

export function computeDropSplitZone(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): DropSplitZone | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (
    clientX < rect.left ||
    clientX > rect.left + rect.width ||
    clientY < rect.top ||
    clientY > rect.top + rect.height
  ) {
    return null;
  }
  const rx = (clientX - rect.left) / rect.width;
  const ry = (clientY - rect.top) / rect.height;
  if (rx >= 0.68) return 'right';
  if (rx <= 0.24) return 'left';
  if (ry >= 0.72) return 'bottom';
  return 'center';
}

export function shouldAutoCollapseDockOnSplit(
  viewportWidth: number,
  sidebarOpen: boolean,
  sidebarWidth: number,
  dockWidth: number,
): boolean {
  const effectiveSidebarWidth = sidebarOpen && viewportWidth >= 900 ? sidebarWidth : 0;
  const remaining = viewportWidth - effectiveSidebarWidth - dockWidth;
  return remaining < 760;
}

export const SIDEBAR_WIDTH_MIN = 190;
export const SIDEBAR_WIDTH_MAX = 340;
export const SIDEBAR_WIDTH_DEFAULT = 236;

export const DOCK_WIDTH_MIN = 300;
export const DOCK_WIDTH_MAX = 620;
export const DOCK_WIDTH_DEFAULT = 380;

export const DOCK_SPLIT_WIDTH_MIN = 640;
export const DOCK_SPLIT_WIDTH_MAX = 1040;
export const DOCK_SPLIT_WIDTH_DEFAULT = 720;

export const SPLIT_RATIO_MIN = 0.25;
export const SPLIT_RATIO_MAX = 0.75;
export const SPLIT_RATIO_DEFAULT = 0.5;

export interface PersistedLayoutSizes {
  sidebarWidth: number;
  dockWidth: number;
  dockSplitWidth: number;
}

export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.round(Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, value)));
}

export function clampDockWidth(value: number): number {
  if (!Number.isFinite(value)) return DOCK_WIDTH_DEFAULT;
  return Math.round(Math.min(DOCK_WIDTH_MAX, Math.max(DOCK_WIDTH_MIN, value)));
}

export function clampDockSplitWidth(value: number): number {
  if (!Number.isFinite(value)) return DOCK_SPLIT_WIDTH_DEFAULT;
  return Math.round(Math.min(DOCK_SPLIT_WIDTH_MAX, Math.max(DOCK_SPLIT_WIDTH_MIN, value)));
}

export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return SPLIT_RATIO_DEFAULT;
  return Math.round(Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, value)) * 1000) / 1000;
}

export function loadPersistedLayoutSizes(): PersistedLayoutSizes {
  const fallback: PersistedLayoutSizes = {
    sidebarWidth: SIDEBAR_WIDTH_DEFAULT,
    dockWidth: DOCK_WIDTH_DEFAULT,
    dockSplitWidth: DOCK_SPLIT_WIDTH_DEFAULT,
  };
  const parsed = getStorageServices().localState.getJson<Partial<PersistedLayoutSizes> | null>(
    WORKSPACE_LAYOUT_STORAGE_KEY,
    null,
  );
  if (!parsed) return fallback;
  return {
    sidebarWidth:
      typeof parsed.sidebarWidth === 'number' ? clampSidebarWidth(parsed.sidebarWidth) : fallback.sidebarWidth,
    dockWidth: typeof parsed.dockWidth === 'number' ? clampDockWidth(parsed.dockWidth) : fallback.dockWidth,
    dockSplitWidth:
      typeof parsed.dockSplitWidth === 'number'
        ? clampDockSplitWidth(parsed.dockSplitWidth)
        : fallback.dockSplitWidth,
  };
}

export function savePersistedLayoutSizes(sizes: PersistedLayoutSizes): void {
  getStorageServices().localState.setJson(WORKSPACE_LAYOUT_STORAGE_KEY, sizes);
}

const QUICK_VIEW_BASE_TITLES: Record<Exclude<ViewType, 'pdf'>, { zh: string; en: string }> = {
  board: { zh: '未命名白板', en: 'Untitled Board' },
  mindmap: { zh: '未命名导图', en: 'Untitled Mind Map' },
  kanban: { zh: '未命名看板', en: 'Untitled Kanban' },
};

/**
 * 为快速新建的视图生成在当前主库内不重名的默认标题（如「未命名白板」「未命名白板 2」）。
 */
export function nextQuickViewTitle(
  existingViews: readonly Pick<WorkspaceView, 'libraryId' | 'title'>[],
  libraryId: string,
  viewType: Exclude<ViewType, 'pdf'>,
  lang: AppLanguage = 'zh',
): string {
  const base = QUICK_VIEW_BASE_TITLES[viewType][lang === 'en' ? 'en' : 'zh'];
  const used = new Set(
    existingViews.filter((v) => v.libraryId === libraryId).map((v) => v.title.trim()),
  );
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base} ${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base} ${Date.now()}`;
}
