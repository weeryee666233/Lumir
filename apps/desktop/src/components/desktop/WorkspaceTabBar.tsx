/**
 * Obsidian 级多标签页工作台栏（WorkspaceTabBar）：
 * - 自动追踪主/副分屏打开的笔记 / 空间视图 / 主库 / 图谱 / AI 标签页，刷新后保留；
 * - 支持固定标签（📌）、拖拽重排、拖到主区边缘直接分屏、悬停快捷分屏、中键或 `×` 关闭、
 *   右键菜单（左右/上下分屏、固定、关闭其他、关闭）、`Ctrl/⌘+W` 关闭当前标签、`Ctrl+Tab` 轮切标签；
 * - 分屏模式下清晰标识主/副窗格对应的标签，点击另一侧窗格已开标签直接切换焦点；
 * - 极简 32px 暖纸风格，仅在打开 >= 2 个标签或有固定标签时自动呈现（零视觉冗余）。
 */

import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { createPortal } from 'react-dom';
import { getStorageServices } from '@lumir/storage';
import { useApp, type WorkspaceRoute } from '@/app/store';
import {
  LUMIR_ROUTE_DRAG_MIME,
  encodeDraggedRoute,
  reorderTabs,
} from '@/app/workspaceLayout';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectCard, selectLibrary, selectView } from '@lumir/core/domain/selectors';
import { getCoreModule } from '@lumir/core/domain/modules';
import { cardLabel } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

const TABS_STORAGE_KEY = 'lumir_workspace_tabs_v1';

interface WorkspaceTab {
  key: string;
  route: WorkspaceRoute;
  pinned?: boolean;
}

interface TabContextMenuState {
  tab: WorkspaceTab;
  x: number;
  y: number;
}

function routeKey(route: WorkspaceRoute): string {
  switch (route.kind) {
    case 'doc':
      return `doc:${route.cardId}`;
    case 'view':
      return `view:${route.viewId}`;
    case 'library':
      return `lib:${route.libraryId}:${route.folderId ?? ''}`;
    case 'graph':
      return `graph:${route.libraryId ?? 'all'}`;
    case 'atlas':
      return `atlas:${route.libraryId ?? 'all'}`;
    case 'ai':
      return `ai:${route.threadId ?? 'main'}`;
    case 'review':
      return 'review';
    case 'tasks':
      return `tasks:${route.libraryId ?? 'all'}`;
    case 'flashcards':
      return `flashcards:${route.deckCardId ?? 'all'}`;
    case 'calendar':
      return `calendar:${route.libraryId ?? 'all'}`;
    case 'inbox':
      return 'inbox';
    case 'all':
      return `all:${route.tag ?? ''}`;
    case 'module':
      return `mod:${route.moduleId}`;
    default:
      return 'start';
  }
}

function loadTabs(): WorkspaceTab[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = getStorageServices().kv.getItem(TABS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 14) : [];
  } catch {
    return [];
  }
}

function persistTabs(next: WorkspaceTab[]): void {
  try {
    getStorageServices().kv.setItem(TABS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function upsertRouteIntoTabs(
  prev: WorkspaceTab[],
  route: WorkspaceRoute,
  protectedKeys: ReadonlySet<string>,
): WorkspaceTab[] {
  const key = routeKey(route);
  const idx = prev.findIndex((tb) => tb.key === key);
  let next: WorkspaceTab[];
  if (idx >= 0) {
    next = prev.map((tb, i) => (i === idx ? { ...tb, route } : tb));
  } else {
    next = [...prev, { key, route }];
    while (next.length > 12) {
      const dropIdx = next.findIndex((tb) => !tb.pinned && !protectedKeys.has(tb.key));
      if (dropIdx < 0) break;
      next.splice(dropIdx, 1);
    }
  }
  return next;
}

export function WorkspaceTabBar() {
  const { state, actions } = useApp();
  const { t } = useI18n();
  const splitPane = state.ui.splitPane;
  const primaryRoute = state.ui.route;
  const secondaryRoute = splitPane?.secondaryRoute ?? null;
  const primaryKey = routeKey(primaryRoute);
  const secondaryKey = secondaryRoute ? routeKey(secondaryRoute) : null;
  const activeKey = splitPane?.activePane === 'secondary' && secondaryKey ? secondaryKey : primaryKey;

  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => loadTabs());
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<TabContextMenuState | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  // 同步主窗格与副窗格路由进标签页列表（上限 12 个非固定标签）
  useEffect(() => {
    setTabs((prev) => {
      const protectedKeys = new Set<string>([primaryKey]);
      if (secondaryKey) protectedKeys.add(secondaryKey);
      let next = upsertRouteIntoTabs(prev, primaryRoute, protectedKeys);
      if (secondaryRoute) {
        next = upsertRouteIntoTabs(next, secondaryRoute, protectedKeys);
      }
      persistTabs(next);
      return next;
    });
  }, [primaryKey, primaryRoute, secondaryKey, secondaryRoute]);

  // 点击外部或 Esc 关闭标签右键菜单
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const closeTab = (key: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((tb) => tb.key === key);
      if (idx < 0 || prev[idx].pinned) return prev;
      const next = prev.filter((tb) => tb.key !== key);
      persistTabs(next);
      if (key === activeKey && next.length > 0) {
        const fallback = next[Math.max(0, idx - 1)] ?? next[0];
        actions.navigate(fallback.route);
      }
      return next;
    });
  };

  const closeOtherTabs = (keepKey: string) => {
    setTabs((prev) => {
      const next = prev.filter((tb) => tb.pinned || tb.key === keepKey);
      persistTabs(next);
      if (!next.some((tb) => tb.key === activeKey)) {
        const target = next.find((tb) => tb.key === keepKey) ?? next[0];
        if (target) actions.navigate(target.route);
      }
      return next;
    });
  };

  const togglePin = (key: string) => {
    setTabs((prev) => {
      const next = prev
        .map((tb) => (tb.key === key ? { ...tb, pinned: !tb.pinned } : tb))
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      persistTabs(next);
      return next;
    });
  };

  // 键盘流：Ctrl+Tab 轮切标签；Ctrl/⌘+W 关闭当前标签（分屏副窗格激活时关闭副窗格）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'Tab') {
        if (tabs.length < 2) return;
        e.preventDefault();
        const curIdx = tabs.findIndex((tb) => tb.key === activeKey);
        const step = e.shiftKey ? -1 : 1;
        const nextIdx = (curIdx + step + tabs.length) % tabs.length;
        actions.navigate(tabs[nextIdx].route);
        return;
      }
      const meta = e.metaKey || e.ctrlKey;
      if (meta && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
        if (splitPane?.activePane === 'secondary') {
          e.preventDefault();
          actions.closeSplitPane('primary');
          return;
        }
        const activeTab = tabs.find((tb) => tb.key === activeKey);
        if (tabs.length >= 2 && activeTab && !activeTab.pinned) {
          e.preventDefault();
          closeTab(activeTab.key);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const tabLabel = (route: WorkspaceRoute): { icon: string; title: string } => {
    switch (route.kind) {
      case 'doc': {
        const card = selectCard(state.db, route.cardId);
        return { icon: card?.icon || '📄', title: card ? cardLabel(card) : t('已删除卡片', 'Deleted') };
      }
      case 'view': {
        const v = selectView(state.db, route.viewId);
        const icon =
          v?.viewType === 'board' ? '🧩' : v?.viewType === 'mindmap' ? '🌿' : v?.viewType === 'kanban' ? '📋' : '📕';
        return { icon, title: v?.title ?? t('视图', 'View') };
      }
      case 'library': {
        const lib = selectLibrary(state.db, route.libraryId);
        return { icon: lib?.icon ?? '📚', title: lib?.title ?? t('主库', 'Library') };
      }
      case 'graph':
        return { icon: '🕸️', title: t('知识图谱', 'Graph') };
      case 'atlas':
        return { icon: '🗺️', title: t('知识地图', 'Atlas') };
      case 'ai':
        return { icon: '✨', title: 'Lumir AI' };
      case 'review':
        return { icon: '📅', title: t('每日复盘', 'Daily Review') };
      case 'tasks':
        return { icon: '✅', title: t('全局待办', 'Tasks') };
      case 'flashcards':
        return { icon: '🗂️', title: t('间隔复习', 'Flashcards') };
      case 'calendar':
        return { icon: '🗓️', title: t('日历视图', 'Calendar') };
      case 'inbox':
        return { icon: '📥', title: t('收集箱', 'Inbox') };
      case 'all':
        return { icon: '🗂️', title: route.tag ? `#${route.tag}` : t('全部笔记', 'All Notes') };
      case 'module': {
        const mod = getCoreModule(route.moduleId);
        const modTitle =
          route.moduleId === 'custom_card_studio'
            ? t('自定义卡片工坊', 'Custom Card Studio')
            : (mod?.name ?? route.moduleId);
        return { icon: '🧩', title: modTitle };
      }
      default:
        return { icon: '🏠', title: t('起始页', 'Home') };
    }
  };

  const handleTabDragStart = (e: ReactDragEvent<HTMLDivElement>, tb: WorkspaceTab) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(LUMIR_ROUTE_DRAG_MIME, encodeDraggedRoute(tb.route));
    e.dataTransfer.setData('text/plain', tb.key);
    setDraggingKey(tb.key);
    setCtxMenu(null);
  };

  const handleTabDragOver = (e: ReactDragEvent<HTMLDivElement>, targetKey: string) => {
    if (!draggingKey || draggingKey === targetKey) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDragOverKey(targetKey);
  };

  const handleTabDrop = (e: ReactDragEvent<HTMLDivElement>, targetKey: string) => {
    if (!draggingKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (draggingKey !== targetKey) {
      setTabs((prev) => {
        const next = reorderTabs(prev, draggingKey, targetKey);
        persistTabs(next);
        return next;
      });
    }
    setDraggingKey(null);
    setDragOverKey(null);
  };

  const handleTabDragEnd = () => {
    setDraggingKey(null);
    setDragOverKey(null);
  };

  const handleTabClick = (e: React.MouseEvent, tb: WorkspaceTab) => {
    if (e.metaKey || e.ctrlKey) {
      actions.openSplitPane('horizontal', tb.route);
      return;
    }
    if (splitPane) {
      if (tb.key === primaryKey) {
        actions.setActiveSplitPane('primary');
        return;
      }
      if (secondaryKey && tb.key === secondaryKey) {
        actions.setActiveSplitPane('secondary');
        return;
      }
    }
    actions.navigate(tb.route);
  };

  const handleTabContextMenu = (e: React.MouseEvent, tb: WorkspaceTab) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 188;
    const menuHeight = 196;
    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuWidth - 8));
    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuHeight - 8));
    setCtxMenu({ tab: tb, x, y });
  };

  if (tabs.length < 2 && !tabs.some((tb) => tb.pinned)) return null;

  return (
    <div
      role="tablist"
      aria-label={t('工作区标签页', 'Workspace Tabs')}
      className="no-scrollbar flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line-soft bg-paper-deep/55 px-2"
    >
      {tabs.map((tb) => {
        const isPrimary = tb.key === primaryKey;
        const isSecondary = Boolean(secondaryKey && tb.key === secondaryKey);
        const active = splitPane
          ? splitPane.activePane === 'secondary'
            ? isSecondary
            : isPrimary
          : isPrimary;
        const isOtherPane = Boolean(splitPane && !active && (isPrimary || isSecondary));
        const { icon, title } = tabLabel(tb.route);
        return (
          <div
            key={tb.key}
            role="tab"
            aria-selected={active}
            draggable
            onDragStart={(e) => handleTabDragStart(e, tb)}
            onDragOver={(e) => handleTabDragOver(e, tb.key)}
            onDragLeave={() => setDragOverKey((cur) => (cur === tb.key ? null : cur))}
            onDrop={(e) => handleTabDrop(e, tb.key)}
            onDragEnd={handleTabDragEnd}
            onContextMenu={(e) => handleTabContextMenu(e, tb)}
            onMouseDown={(e) => {
              if (e.button === 1 && !tb.pinned) {
                e.preventDefault();
                closeTab(tb.key);
              }
            }}
            className={cn(
              'group relative flex h-[26px] max-w-[192px] shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 text-[11.5px] transition-colors',
              active
                ? 'border-line bg-surface font-medium text-ink-950 shadow-xs'
                : isOtherPane
                  ? 'border-accent-200/80 bg-accent-50/45 text-ink-700 hover:bg-accent-50/75'
                  : 'border-transparent text-ink-500 hover:bg-black/[0.04] hover:text-ink-900',
              draggingKey === tb.key && 'opacity-45',
            )}
          >
            {dragOverKey === tb.key ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0.5 -left-[2px] z-10 w-[2px] rounded-full bg-accent-500"
              />
            ) : null}
            <button
              type="button"
              onClick={(e) => handleTabClick(e, tb)}
              onDoubleClick={() => togglePin(tb.key)}
              title={`${title} · ${t('双击固定 · Ctrl/⌘+点击分屏 · 拖到主区边缘分屏', 'Double-click to pin · Ctrl/⌘+click to split · Drag to workspace edge')}`}
              className="flex min-w-0 flex-1 items-center gap-1 truncate text-left"
            >
              {splitPane && (isPrimary || isSecondary) ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    active ? 'bg-accent-500' : 'bg-accent-300',
                  )}
                />
              ) : null}
              <span className="shrink-0 text-[11px]">{tb.pinned ? '📌' : icon}</span>
              <span className="truncate">{title}</span>
            </button>
            {!active ? (
              <button
                type="button"
                aria-label={t('在分屏中打开', 'Open in split pane')}
                title={t('在右侧分屏中打开', 'Open in split pane')}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.openSplitPane('horizontal', tb.route);
                }}
                className="hidden h-4 w-4 shrink-0 place-items-center rounded text-ink-400 transition hover:bg-black/[0.07] hover:text-accent-600 group-hover:grid"
              >
                <Icon name="columns" className="h-2.5 w-2.5" />
              </button>
            ) : null}
            {!tb.pinned ? (
              <button
                type="button"
                aria-label={t('关闭标签', 'Close tab')}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tb.key);
                }}
                className="grid h-4 w-4 shrink-0 place-items-center rounded text-ink-400 opacity-0 transition group-hover:opacity-100 hover:bg-black/[0.07] hover:text-ink-900"
              >
                <Icon name="close" className="h-2.5 w-2.5" />
              </button>
            ) : null}
          </div>
        );
      })}

      {ctxMenu
        ? createPortal(
            <div
              ref={ctxMenuRef}
              role="menu"
              style={{ left: ctxMenu.x, top: ctxMenu.y }}
              className="animate-pop-in fixed z-[110] w-[184px] rounded-xl border border-line bg-surface p-1 shadow-dialog"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = ctxMenu.tab;
                  setCtxMenu(null);
                  actions.openSplitPane('horizontal', target.route);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="columns" className="h-3.5 w-3.5 text-ink-400" />
                <span>{t('左右分屏打开', 'Split Left / Right')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = ctxMenu.tab;
                  setCtxMenu(null);
                  actions.openSplitPane('vertical', target.route);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="rows" className="h-3.5 w-3.5 text-ink-400" />
                <span>{t('上下分屏打开', 'Split Top / Bottom')}</span>
              </button>
              <div className="my-1 h-px bg-line-soft" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const key = ctxMenu.tab.key;
                  setCtxMenu(null);
                  togglePin(key);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="pin" className="h-3.5 w-3.5 text-ink-400" />
                <span>{ctxMenu.tab.pinned ? t('取消固定标签', 'Unpin Tab') : t('固定标签', 'Pin Tab')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const key = ctxMenu.tab.key;
                  setCtxMenu(null);
                  closeOtherTabs(key);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="layers" className="h-3.5 w-3.5 text-ink-400" />
                <span>{t('关闭其他标签', 'Close Other Tabs')}</span>
              </button>
              {!ctxMenu.tab.pinned ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const key = ctxMenu.tab.key;
                    setCtxMenu(null);
                    closeTab(key);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-rose-600 hover:bg-rose-50"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                  <span>{t('关闭标签', 'Close Tab')}</span>
                </button>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
