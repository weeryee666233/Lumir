/**
 * Lumir 2.0 统一全局顶栏（40px · Unified Topbar）：
 * - 左：侧栏开关 (⌘\) · 导航历史 ← / → (⌘[ / ⌘]) · 精准可点击面包屑（唯一空间坐标）
 * - 中偏右：轻量全局搜索胶囊 (⌘K)
 * - 右：页面级动态上下文槽 (#lumir-topbar-context-slot) · 写入失败重试（仅异常时）· 随手记 (⌘N) · 统一伴随栏开关 (⌘.)
 */

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { AI_THREADS_SYNC_EVENT } from '@/app/events';
import { BrandMark } from '@/components/BrandMark';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectCard, selectFolderPath, selectLibrary, selectView } from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, cardLabel } from '@/domain/types';
import { formatReadableDate, todayKey } from '@/lib/date';
import { isTauriRuntime, modShortcut } from '@/lib/platform';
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
  const [threadSyncTick, setThreadSyncTick] = useState(0);
  const tauri = isTauriRuntime();
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!tauri) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      try {
        const win = getCurrentWindow();
        const max = await win.isMaximized();
        if (active) setIsMaximized(max);
        unlisten = await win.onResized(async () => {
          const nextMax = await win.isMaximized();
          if (active) setIsMaximized(nextMax);
        });
      } catch {
        // 非桌面原生窗口上下文忽略
      }
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [tauri]);

  const handleWindowAction = (action: 'minimize' | 'toggleMaximize' | 'close') => {
    if (!tauri) return;
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      if (action === 'minimize') void win.minimize();
      else if (action === 'toggleMaximize') void win.toggleMaximize();
      else void win.close();
    });
  };

  useEffect(() => {
    const bump = () => setThreadSyncTick((t) => t + 1);
    window.addEventListener(AI_THREADS_SYNC_EVENT, bump);
    window.addEventListener('storage', bump);
    return () => {
      window.removeEventListener(AI_THREADS_SYNC_EVENT, bump);
      window.removeEventListener('storage', bump);
    };
  }, []);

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
        void threadSyncTick;
        const threads = loadChatThreads();
        const activeTh = state.ui.aiActiveThreadId
          ? threads.find((t) => t.id === state.ui.aiActiveThreadId)
          : threads.find((t) => !t.archived);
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
  }, [actions, route, state.db, state.ui.aiActiveThreadId, threadSyncTick]);

  return (
    <header
      data-tauri-drag-region
      className="relative z-40 flex h-[42px] shrink-0 items-center gap-2 bg-transparent px-2.5 select-none"
    >
      {/* 左侧：品牌徽标 + 侧栏开关 + 历史前进后退 + 精准面包屑 */}
      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        <span
          data-tauri-drag-region
          className="ml-0.5 mr-1 flex h-7 w-7 shrink-0 items-center justify-center"
          title="Lumir"
        >
          <BrandMark className="pointer-events-none h-[18px] w-[18px] drop-shadow-[0_1px_2px_rgba(20,23,27,0.18)]" />
        </span>

        <button
          type="button"
          onClick={actions.toggleDesktopSidebar}
          aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          aria-pressed={sidebarOpen}
          title={`${sidebarOpen ? '收起侧边栏' : '展开侧边栏'} (${modShortcut('\\')})`}
          className={cn(
            'press grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900',
            sidebarOpen && 'bg-black/[0.055] text-ink-800',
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

        <span className="mx-1 h-3.5 w-px shrink-0 bg-line-strong/65" aria-hidden="true" />

        <nav
          data-tauri-drag-region
          aria-label="当前位置"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[12.5px]"
        >
          {crumbs.map((crumb, idx) => {
            if (crumb.muted) {
              return (
                <span
                  key={crumb.key}
                  data-tauri-drag-region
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
                  <span data-tauri-drag-region className="truncate font-semibold text-ink-950">
                    {crumb.label}
                  </span>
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
        className="press hidden h-7 w-[210px] shrink-0 items-center gap-2 rounded-lg border border-line/90 bg-surface/85 px-2.5 text-left text-[12px] text-ink-400 shadow-hairline transition-colors hover:border-line-strong hover:bg-surface hover:text-ink-600 md:flex lg:w-[252px]"
      >
        <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
        <span className="min-w-0 flex-1 truncate">搜索或执行命令…</span>
        <kbd className="shrink-0 rounded-[4px] border border-line bg-paper px-1.5 py-[2px] font-mono text-[10px] leading-none text-ink-400">
          {modShortcut('K')}
        </kbd>
      </button>

      {/* 右侧：页面级主模式切换槽 + 异常重试 + 随手记 + 统一伴随栏开关 + 原生窗口三键 */}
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

        <span className="mx-0.5 h-3.5 w-px bg-line-strong/65" aria-hidden="true" />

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
                ? 'bg-surface text-accent-700 shadow-hairline ring-1 ring-accent-200/80'
                : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
            )}
          >
            <Icon name="panelRight" className="h-[15px] w-[15px]" />
          </button>
        ) : null}

        {tauri ? (
          <>
            <span className="mx-0.5 h-3.5 w-px bg-line-strong/65" aria-hidden="true" />
            <div className="flex items-center gap-0.5" aria-label="窗口控制">
              <button
                type="button"
                onClick={() => handleWindowAction('minimize')}
                aria-label="最小化窗口"
                title="最小化"
                className="grid h-7 w-8 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.07] hover:text-ink-950"
              >
                <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden="true">
                  <path d="M2.5 6h7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => handleWindowAction('toggleMaximize')}
                aria-label={isMaximized ? '还原窗口' : '最大化窗口'}
                title={isMaximized ? '向下还原' : '最大化'}
                className="grid h-7 w-8 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.07] hover:text-ink-950"
              >
                {isMaximized ? (
                  <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden="true" fill="none">
                    <rect x="2.2" y="3.8" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.1" />
                    <path d="M4.2 3.8V2.8a.6.6 0 0 1 .6-.6h4.4a.6.6 0 0 1 .6.6v4.4a.6.6 0 0 1-.6.6h-1" stroke="currentColor" strokeWidth="1.1" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden="true" fill="none">
                    <rect x="2.3" y="2.3" width="7.4" height="7.4" rx="1.2" stroke="currentColor" strokeWidth="1.15" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                onClick={() => handleWindowAction('close')}
                aria-label="关闭窗口"
                title="关闭"
                className="grid h-7 w-8 place-items-center rounded-md text-ink-500 transition-colors hover:bg-rose-500 hover:text-white"
              >
                <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden="true">
                  <path
                    d="M3 3l6 6M9 3L3 9"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          </>
        ) : null}
      </div>
    </header>
  );
}
