/**
 * Lumir 2.0 统一全局顶栏（40px · Unified Topbar）：
 * - 左：侧栏开关 (⌘\) · 导航历史 ← / → (⌘[ / ⌘]) · 精准可点击面包屑（唯一空间坐标）
 * - 中偏右：轻量全局搜索胶囊 (⌘K)
 * - 右：页面级动态上下文槽 (#lumir-topbar-context-slot) · 写入失败重试（仅异常时）· 随手记 (⌘N) · 统一伴随栏开关 (⌘.)
 */

import { useMemo } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectCard, selectFolderPath, selectLibrary, selectView } from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, cardLabel } from '@/domain/types';
import { formatReadableDate, todayKey } from '@/lib/date';
import { modShortcut } from '@/lib/platform';
import { getCoreModule } from '@/domain/modules';
import { loadChatThreads } from '@/ai';
import { TOPBAR_CONTEXT_SLOT_ID } from './TopbarSlot';

interface CrumbItem {
  key: string;
  label: string;
  current?: boolean;
  muted?: boolean;
  onClick?: () => void;
}

export function DesktopTopbar() {
  const { state, actions } = useApp();
  const route = state.ui.route;
  const sidebarOpen = state.ui.desktopSidebarOpen;
  const dockOpen = state.ui.desktopRightDock !== 'closed';
  const canGoBack = state.ui.navHistoryIndex > 0;
  const canGoForward = state.ui.navHistoryIndex < state.ui.navHistory.length - 1;
  const isAiPage = route.kind === 'ai';

  const crumbs = useMemo<CrumbItem[]>(() => {
    const db = state.db;
    switch (route.kind) {
      case 'start': {
        const readable = formatReadableDate(todayKey(), todayKey());
        return [
          { key: 'start', label: '起始页', current: true },
          { key: 'today', label: readable, muted: true },
        ];
      }
      case 'inbox':
        return [{ key: 'inbox', label: '收集箱', current: true }];
      case 'all':
        return [{ key: 'all', label: '全部笔记', current: true }];
      case 'library': {
        const lib = selectLibrary(db, route.libraryId);
        if (!lib) return [{ key: 'lib', label: '主库', current: true }];
        const list: CrumbItem[] = [
          {
            key: `lib_${lib.id}`,
            label: `${lib.icon} ${lib.title}`,
            current: !route.folderId,
            onClick: route.folderId
              ? () => actions.openLibraryHub(lib.id, { folderId: null, tab: route.tab })
              : undefined,
          },
        ];
        if (route.folderId) {
          const path = selectFolderPath(db, lib.id, route.folderId);
          path.forEach((seg, idx) => {
            const isLast = idx === path.length - 1;
            list.push({
              key: `fld_${seg.id}`,
              label: seg.title,
              current: isLast,
              onClick: isLast
                ? undefined
                : () => actions.openLibraryHub(lib.id, { folderId: seg.id, tab: route.tab }),
            });
          });
        }
        return list;
      }
      case 'view': {
        const v = selectView(db, route.viewId);
        if (!v) return [{ key: 'view', label: '空间视图', current: true }];
        const lib = selectLibrary(db, v.libraryId);
        const list: CrumbItem[] = [];
        if (lib && !lib.isSystem) {
          list.push({
            key: `lib_${lib.id}`,
            label: `${lib.icon} ${lib.title}`,
            onClick: () => actions.openLibraryHub(lib.id, { folderId: null, tab: 'views' }),
          });
        }
        if (v.folderId && lib) {
          const path = selectFolderPath(db, lib.id, v.folderId);
          path.forEach((seg) => {
            list.push({
              key: `fld_${seg.id}`,
              label: seg.title,
              onClick: () => actions.openLibraryHub(lib.id, { folderId: seg.id, tab: 'views' }),
            });
          });
        }
        list.push({
          key: `view_${v.id}`,
          label: v.title,
          current: true,
        });
        return list;
      }
      case 'doc': {
        const card = selectCard(db, route.cardId);
        if (!card) return [{ key: 'doc', label: '文档', current: true }];
        const lib = selectLibrary(db, card.libraryId);
        const list: CrumbItem[] = [];
        if (!lib || lib.id === UNCATEGORIZED_LIB_ID) {
          list.push({
            key: 'inbox',
            label: '📥 收集箱',
            onClick: actions.openInbox,
          });
        } else {
          list.push({
            key: `lib_${lib.id}`,
            label: `${lib.icon} ${lib.title}`,
            onClick: () => actions.openLibraryHub(lib.id, { folderId: null, tab: 'notes' }),
          });
          if (card.folderId) {
            const path = selectFolderPath(db, lib.id, card.folderId);
            const lastFolder = path[path.length - 1];
            if (lastFolder) {
              list.push({
                key: `fld_${lastFolder.id}`,
                label: lastFolder.title,
                onClick: () => actions.openLibraryHub(lib.id, { folderId: lastFolder.id, tab: 'notes' }),
              });
            }
          }
        }
        list.push({
          key: `doc_${card.id}`,
          label: cardLabel(card) || '无标题',
          current: true,
        });
        return list;
      }
      case 'ai': {
        const threads = loadChatThreads();
        const activeTh =
          (state.ui.aiActiveThreadId && threads.find((t) => t.id === state.ui.aiActiveThreadId)) ||
          threads[0];
        return [
          { key: 'ai_root', label: '✨ Lumir AI', current: !activeTh },
          ...(activeTh ? [{ key: `ai_${activeTh.id}`, label: activeTh.title || '新对话', current: true }] : []),
        ];
      }
      case 'review':
        return [
          { key: 'review', label: '每日复盘', current: true },
          { key: 'ext', label: '扩展模块', muted: true },
        ];
      case 'graph':
        return [
          { key: 'graph', label: '知识图谱', current: true },
          { key: 'ext', label: '扩展模块', muted: true },
        ];
      case 'module': {
        const mod = getCoreModule(route.moduleId);
        return [
          { key: `mod_${route.moduleId}`, label: mod?.name ?? '扩展模块', current: true },
          { key: 'ext', label: '扩展模块', muted: true },
        ];
      }
    }
  }, [actions, route, state.db, state.ui.aiActiveThreadId]);

  return (
    <header className="relative z-40 flex h-10 shrink-0 items-center gap-2 border-b border-line bg-paper/95 px-2.5 select-none backdrop-blur-md">
      {/* 左侧：侧栏开关 + 历史前进后退 + 精准面包屑 */}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        <button
          type="button"
          onClick={actions.toggleDesktopSidebar}
          aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          aria-pressed={sidebarOpen}
          title={`${sidebarOpen ? '收起侧边栏' : '展开侧边栏'} (${modShortcut('\\')})`}
          className={cn(
            'press grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900',
            sidebarOpen && 'bg-black/[0.045] text-ink-800',
          )}
        >
          <Icon name="sidebar" className="h-[15px] w-[15px]" />
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={!canGoBack}
            onClick={actions.navBack}
            aria-label="后退"
            title={`后退 (${modShortcut('[')})`}
            className="press grid h-6 w-6 place-items-center rounded text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900 disabled:pointer-events-none disabled:opacity-30"
          >
            <Icon name="chevronLeft" className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={actions.navForward}
            aria-label="前进"
            title={`前进 (${modShortcut(']')})`}
            className="press grid h-6 w-6 place-items-center rounded text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900 disabled:pointer-events-none disabled:opacity-30"
          >
            <Icon name="chevronRight" className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </div>

        <span className="mx-1 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />

        <nav aria-label="当前位置" className="flex min-w-0 items-center gap-1 overflow-hidden text-[12.5px]">
          {crumbs.map((crumb, idx) => {
            if (crumb.muted) {
              return (
                <span
                  key={crumb.key}
                  className="ml-1 hidden truncate text-[11.5px] text-ink-400 sm:inline"
                >
                  {crumb.label}
                </span>
              );
            }
            const showSep = idx > 0;
            return (
              <span key={crumb.key} className="inline-flex min-w-0 items-center gap-1">
                {showSep ? (
                  <span className="shrink-0 text-ink-300" aria-hidden="true">
                    /
                  </span>
                ) : null}
                {crumb.current || !crumb.onClick ? (
                  <span className="truncate font-semibold text-ink-950">{crumb.label}</span>
                ) : (
                  <button
                    type="button"
                    onClick={crumb.onClick}
                    className="press max-w-[140px] truncate rounded px-1 py-0.5 text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
                  >
                    {crumb.label}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
      </div>

      {/* 中偏右：轻量全局搜索入口 */}
      <button
        type="button"
        onClick={actions.openSearch}
        data-desktop-search="true"
        aria-label={`全局搜索（${modShortcut('K')}）`}
        className="press hidden h-7 w-[210px] shrink-0 items-center gap-2 rounded-lg border border-line bg-surface/85 px-2.5 text-left text-[12px] text-ink-400 shadow-hairline transition-colors hover:border-line-strong hover:bg-surface hover:text-ink-600 md:flex lg:w-[252px]"
      >
        <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
        <span className="min-w-0 flex-1 truncate">搜索或执行命令…</span>
        <kbd className="shrink-0 rounded-[4px] border border-line bg-paper px-1.5 py-[2px] font-mono text-[10px] leading-none text-ink-400">
          {modShortcut('K')}
        </kbd>
      </button>

      {/* 右侧：页面级上下文槽 + 异常重试 + 随手记 + 统一伴随栏开关 */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div id={TOPBAR_CONTEXT_SLOT_ID} className="flex items-center gap-1 empty:hidden" />

        {state.ui.saving === 'error' ? (
          <button
            type="button"
            onClick={actions.retrySave}
            title={state.ui.saveError ?? '写入本地失败，点此重试'}
            className="press inline-flex h-7 items-center gap-1.5 rounded-md bg-rose-50 px-2 text-[11.5px] font-medium text-rose-600 hover:bg-rose-100"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
            <span>写入失败 · 重试</span>
          </button>
        ) : null}

        <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />

        <button
          type="button"
          onClick={() => actions.setCaptureSheetOpen(true)}
          data-desktop-capture="true"
          aria-label={`随手记（${modShortcut('N')}）`}
          title={`全局随手记 (${modShortcut('N')})`}
          className="press inline-flex h-7 items-center gap-1.5 rounded-md bg-ink-950 px-2.5 text-[12px] font-medium text-surface shadow-hairline transition-opacity hover:opacity-90"
        >
          <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
          <span className="hidden sm:inline">随手记</span>
        </button>

        {!isAiPage ? (
          <button
            type="button"
            onClick={actions.toggleRightDock}
            data-desktop-dock-toggle="true"
            aria-label={dockOpen ? '收起右侧伴随栏' : '展开右侧伴随栏'}
            aria-pressed={dockOpen}
            title={`开关右侧统一伴随栏 (${modShortcut('.')}) · Lumir AI (${modShortcut('J')})`}
            className={cn(
              'press grid h-7 w-7 place-items-center rounded-md transition-colors',
              dockOpen
                ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-200/80'
                : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
            )}
          >
            <Icon name="panelRight" className="h-[15px] w-[15px]" />
          </button>
        ) : null}
      </div>
    </header>
  );
}
