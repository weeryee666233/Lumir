/**
 * Lumir 2.0 统一全局顶栏（40px · Unified Topbar）：
 * - 左：侧栏开关 (⌘\) · 导航历史 ← / → (⌘[ / ⌘]) · 精准可点击面包屑（唯一空间坐标）
 * - 中偏右：轻量全局搜索胶囊 (⌘K)
 * - 右：页面级动态上下文槽 (#lumir-topbar-context-slot) · 写入失败重试（仅异常时）· 随手记 (⌘N) · 统一伴随栏开关 (⌘.)
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { AI_THREADS_SYNC_EVENT } from '@/app/events';
import { BrandMark } from '@/components/BrandMark';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { selectCard, selectFolderPath, selectLibrary, selectView } from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID, cardLabel } from '@lumir/core/domain/types';
import { isTauriRuntime, modShortcut } from '@lumir/core/lib/platform';
import { isModuleEnabled, getCoreModule } from '@lumir/core/domain/modules';
import { loadChatThreads } from '@lumir/core/ai';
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
  const { lang, t } = useI18n();
  const route = state.ui.route;
  const sidebarOpen = state.ui.desktopSidebarOpen;
  const dockOpen = state.ui.desktopRightDock !== 'closed';
  const splitPane = state.ui.splitPane;
  const canGoBack = state.ui.navHistoryIndex > 0;
  const canGoForward = state.ui.navHistoryIndex < state.ui.navHistory.length - 1;
  const isAiPage = route.kind === 'ai';
  const [threadSyncTick, setThreadSyncTick] = useState(0);
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutMenuRef = useRef<HTMLDivElement | null>(null);
  const tauri = isTauriRuntime();
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!layoutMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (layoutMenuRef.current && !layoutMenuRef.current.contains(target)) {
        setLayoutMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLayoutMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [layoutMenuOpen]);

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
      case 'start':
        return [{ key: 'start', label: 'Lumir', current: true }];
      case 'inbox':
        return [{ key: 'inbox', label: t('收集箱', 'Inbox'), current: true }];
      case 'all':
        return [{ key: 'all', label: t('全部笔记', 'All Notes'), current: true }];
      case 'library': {
        const lib = selectLibrary(db, route.libraryId);
        if (!lib) return [{ key: 'lib', label: t('主库', 'Library'), current: true }];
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
        if (!v) return [{ key: 'view', label: t('空间视图', 'View'), current: true }];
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
        if (!card) return [{ key: 'doc', label: t('文档', 'Note'), current: true }];
        const lib = selectLibrary(db, card.libraryId);
        const list: CrumbItem[] = [];
        if (!lib || lib.id === UNCATEGORIZED_LIB_ID) {
          list.push({
            key: 'inbox',
            label: t('📥 收集箱', '📥 Inbox'),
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
          label: cardLabel(card) || t('无标题', 'Untitled'),
          current: true,
        });
        return list;
      }
      case 'ai': {
        void threadSyncTick;
        const threads = loadChatThreads();
        const activeTh = state.ui.aiActiveThreadId
          ? threads.find((tItem) => tItem.id === state.ui.aiActiveThreadId)
          : threads.find((tItem) => !tItem.archived);
        return [
          { key: 'ai_root', label: '✨ Lumir AI', current: !activeTh },
          ...(activeTh ? [{ key: `ai_${activeTh.id}`, label: activeTh.title || t('新对话', 'New Chat'), current: true }] : []),
        ];
      }
      case 'review':
        return [
          { key: 'review', label: t('每日复盘', 'Daily Review'), current: true },
          { key: 'ext', label: t('扩展模块', 'Extension'), muted: true },
        ];
      case 'tasks':
        return [{ key: 'tasks', label: t('全局待办', 'Tasks Hub'), current: true }];
      case 'flashcards':
        return [{ key: 'flashcards', label: t('间隔复习', 'Flashcards'), current: true }];
      case 'calendar':
        return [{ key: 'calendar', label: t('日历视图', 'Calendar'), current: true }];
      case 'graph':
        return [
          { key: 'graph', label: t('知识图谱', 'Knowledge Graph'), current: true },
          { key: 'ext', label: t('扩展模块', 'Extension'), muted: true },
        ];
      case 'atlas':
        return [
          { key: 'atlas', label: t('知识地图', 'Knowledge Atlas'), current: true },
          { key: 'atlas_sub', label: t('语义缩放版图', 'Semantic Zoom Atlas'), muted: true },
        ];
      case 'module': {
        const mod = getCoreModule(route.moduleId);
        const modLabel =
          route.moduleId === 'custom_card_studio'
            ? t('自定义卡片工坊', 'Custom Card Studio')
            : (mod?.name ?? t('扩展模块', 'Extension'));
        return [
          { key: `mod_${route.moduleId}`, label: modLabel, current: true },
          { key: 'ext', label: t('扩展模块', 'Extension'), muted: true },
        ];
      }
    }
  }, [actions, lang, route, state.db, state.ui.aiActiveThreadId, t, threadSyncTick]);

  return (
    <header
      data-tauri-drag-region
      className="relative z-40 flex h-[42px] shrink-0 items-center gap-1.5 bg-transparent px-2.5 select-none"
    >
      {/* 左侧：点击品牌徽标直达起始页 + 侧栏开关 + 历史前进后退 + 精准面包屑 */}
      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        <button
          type="button"
          onClick={actions.openStartPage}
          data-topbar-home="true"
          aria-label={t('回到起始页', 'Go to Start Page')}
          title={t('回到起始页', 'Go to Start Page')}
          className={cn(
            'press ml-0.5 mr-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md transition-colors hover:bg-black/[0.06]',
          )}
        >
          <BrandMark className="pointer-events-none h-[18px] w-[18px] drop-shadow-[0_1px_2px_rgba(20,23,27,0.18)]" />
        </button>

        <button
          type="button"
          onClick={actions.toggleDesktopSidebar}
          aria-label={sidebarOpen ? t('收起侧边栏', 'Hide Sidebar') : t('展开侧边栏', 'Show Sidebar')}
          aria-pressed={sidebarOpen}
          title={`${sidebarOpen ? t('收起侧边栏', 'Hide Sidebar') : t('展开侧边栏', 'Show Sidebar')} (${modShortcut('\\')})`}
          className={cn(
            'press grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900',
            sidebarOpen && 'text-ink-800',
          )}
        >
          <Icon name="sidebar" className="h-[15px] w-[15px]" />
        </button>

        <div className={canGoBack || canGoForward ? 'flex shrink-0 items-center gap-0.5' : 'hidden'}>
          <button
            type="button"
            disabled={!canGoBack}
            onClick={actions.navBack}
            aria-label={t('后退', 'Back')}
            title={`${t('后退', 'Back')} (${modShortcut('[')})`}
            className="press grid h-6 w-6 place-items-center rounded text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900 disabled:pointer-events-none disabled:opacity-30"
          >
            <Icon name="chevronLeft" className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={actions.navForward}
            aria-label={t('前进', 'Forward')}
            title={`${t('前进', 'Forward')} (${modShortcut(']')})`}
            className="press grid h-6 w-6 place-items-center rounded text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900 disabled:pointer-events-none disabled:opacity-30"
          >
            <Icon name="chevronRight" className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </div>

        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line-strong/65" aria-hidden="true" />

        <nav
          data-tauri-drag-region
          aria-label={t('当前位置', 'Breadcrumb')}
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
            const isIntermediate = !crumb.current && idx < crumbs.length - 1;
            return (
              <span
                key={crumb.key}
                className={cn(
                  'min-w-0 items-center gap-1',
                  isIntermediate ? 'hidden sm:inline-flex' : 'inline-flex',
                )}
              >
                {showSep ? (
                  <span className={cn('shrink-0 text-ink-300', idx === 1 && 'hidden sm:inline')} aria-hidden="true">
                    /
                  </span>
                ) : null}
                {crumb.current || !crumb.onClick ? (
                  <span data-tauri-drag-region className="truncate font-semibold text-ink-950">
                    {renderMathPlainText(crumb.label, `tb_${crumb.key}`)}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={crumb.onClick}
                    className="press max-w-[140px] truncate rounded px-1 py-0.5 text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
                  >
                    {renderMathPlainText(crumb.label, `tb_${crumb.key}`)}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
      </div>

      {/* 中偏右：轻量全局搜索入口（窄屏收敛为紧凑图标按钮，宽屏显示胶囊） */}
      <button
        type="button"
        onClick={actions.openSearch}
        data-desktop-search="true"
        aria-label={`${t('全局搜索', 'Search')} (${modShortcut('K')})`}
        title={`${t('全局搜索或命令', 'Search or Run Command')} (${modShortcut('K')})`}
        className="press grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-900 md:hidden"
      >
        <Icon name="search" className="h-[15px] w-[15px]" />
      </button>
      <button
        type="button"
        onClick={actions.openSearch}
        data-desktop-search="true"
        aria-label={`${t('全局搜索', 'Search')} (${modShortcut('K')})`}
        className="press hidden h-7 shrink-0 items-center gap-2 rounded-md px-2.5 text-[12.5px] text-ink-500 transition-colors hover:bg-paper hover:text-ink-900 md:flex"
      >
        <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
        <span className="min-w-0 flex-1 truncate">{t('搜索', 'Search')}</span>
        <kbd className="hidden shrink-0 rounded-[4px] border border-line bg-paper px-1.5 py-[2px] font-mono text-[10px] leading-none text-ink-400 lg:inline">
          {modShortcut('K')}
        </kbd>
      </button>

      {/* 右侧：页面级主模式切换槽 + 异常重试 + 随手记 + 布局预设/分屏 + 伴随栏开关 + 原生窗口三键 */}
      <div className="flex shrink-0 items-center gap-1">
        <div id={TOPBAR_CONTEXT_SLOT_ID} className="flex items-center gap-1 empty:hidden" />

        {state.ui.saving === 'error' ? (
          <button
            type="button"
            onClick={actions.retrySave}
            title={state.ui.saveError ?? t('写入本地失败，点此重试', 'Save failed, click to retry')}
            className="press inline-flex h-7 items-center gap-1.5 rounded-md bg-rose-50 px-2 text-[11.5px] font-medium text-rose-600 hover:bg-rose-100"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
            <span>{t('写入失败 · 重试', 'Save Failed · Retry')}</span>
          </button>
        ) : null}

        <span className="mx-0.5 h-3.5 w-px bg-line-strong/65" aria-hidden="true" />

        <button
          type="button"
          onClick={() => actions.setCaptureSheetOpen(true)}
          data-desktop-capture="true"
          aria-label={`${t('随手记', 'Quick Note')} (${modShortcut('N')})`}
          title={`${t('全局随手记', 'Quick Note')} (${modShortcut('N')})`}
          className={cn(
            'press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-opacity hover:opacity-90 sm:px-2.5',
            route.kind === 'start' ? 'bg-ink-900/[0.065] text-ink-800' : 'bg-ink-950 text-surface',
          )}
        >
          <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
          <span className="hidden sm:inline">{t('随手记', 'Quick Note')}</span>
        </button>

        {!isAiPage && isModuleEnabled(state.db.prefs, 'toolbar_ai') ? (
          <button
            type="button"
            onClick={() => {
              if (state.ui.desktopRightDock === 'ai') actions.closeAiSheet();
              else actions.openAiSheet();
            }}
            data-desktop-ai-toggle="true"
            aria-pressed={state.ui.desktopRightDock === 'ai' || state.ui.desktopRightDock === 'split'}
            aria-label={`Lumir AI (${modShortcut('J')})`}
            title={`Lumir AI (${modShortcut('J')})`}
            className={cn(
              'press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors',
              state.ui.desktopRightDock === 'ai' || state.ui.desktopRightDock === 'split'
                ? 'bg-accent-50 text-accent-700 shadow-hairline ring-1 ring-accent-200/80'
                : 'text-ink-600 hover:bg-black/[0.06] hover:text-accent-700',
            )}
          >
            <Icon name="sparkles" className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">AI</span>
          </button>
        ) : null}

        {/* 窗口灵活布局菜单（分屏 / 专注模式 / 重置栏宽） */}
        <div ref={layoutMenuRef} className="relative">
          <button
            type="button"
            onClick={() => setLayoutMenuOpen((v) => !v)}
            data-desktop-layout-toggle="true"
            aria-expanded={layoutMenuOpen}
            aria-label={t('窗口布局与分屏', 'Window layout & split panes')}
            title={t('分屏与专注模式', 'Split panes & focus mode')}
            className={cn(
              'press grid h-7 w-7 place-items-center rounded-md transition-colors',
              splitPane || layoutMenuOpen
                ? 'bg-surface text-accent-700 shadow-hairline ring-1 ring-accent-200/80'
                : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
            )}
          >
            <Icon name={splitPane?.direction === 'vertical' ? 'rows' : 'columns'} className="h-[15px] w-[15px]" />
          </button>

          {layoutMenuOpen ? (
            <div
              role="menu"
              aria-label={t('窗口布局选项', 'Window layout options')}
              className="animate-pop-in absolute right-0 top-full z-50 mt-1.5 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
            >
              {!splitPane ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      actions.openSplitPane('horizontal');
                      setLayoutMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="columns" className="h-3.5 w-3.5 text-ink-400" />
                    <span className="flex-1">{t('左右分屏', 'Split Left / Right')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      actions.openSplitPane('vertical');
                      setLayoutMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="rows" className="h-3.5 w-3.5 text-ink-400" />
                    <span className="flex-1">{t('上下分屏', 'Split Top / Bottom')}</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      actions.setSplitDirection(
                        splitPane.direction === 'horizontal' ? 'vertical' : 'horizontal',
                      );
                      setLayoutMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name={splitPane.direction === 'horizontal' ? 'rows' : 'columns'} className="h-3.5 w-3.5 text-ink-400" />
                    <span className="flex-1">
                      {splitPane.direction === 'horizontal'
                        ? t('切为上下分屏', 'Switch to Vertical Split')
                        : t('切为左右分屏', 'Switch to Horizontal Split')}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      actions.swapSplitPanes();
                      setLayoutMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="swap" className="h-3.5 w-3.5 text-ink-400" />
                    <span className="flex-1">{t('互换两侧窗格', 'Swap Split Panes')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      actions.closeSplitPane('primary');
                      setLayoutMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-rose-600 hover:bg-rose-50"
                  >
                    <Icon name="close" className="h-3.5 w-3.5" />
                    <span className="flex-1">{t('关闭分屏', 'Close Split')}</span>
                  </button>
                </>
              )}

              <div className="my-1 h-px bg-line-soft" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  actions.applyLayoutPreset('focus');
                  setLayoutMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="expand" className="h-3.5 w-3.5 text-ink-400" />
                <span>{t('专注模式', 'Focus Mode')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  actions.resetLayoutSizes();
                  setLayoutMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-500 hover:bg-paper-deep hover:text-ink-900"
              >
                <Icon name="restore" className="h-3.5 w-3.5" />
                <span>{t('重置栏宽', 'Reset Panel Sizes')}</span>
              </button>
            </div>
          ) : null}
        </div>

        {!isAiPage ? (
          <button
            type="button"
            onClick={actions.toggleRightDock}
            data-desktop-dock-toggle="true"
            aria-label={dockOpen ? t('收起右侧伴随栏', 'Hide Right Dock') : t('展开右侧伴随栏', 'Show Right Dock')}
            aria-pressed={dockOpen}
            title={`${t('开关右侧统一伴随栏', 'Toggle Right Dock')} (${modShortcut('.')}) · Lumir AI (${modShortcut('J')})`}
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
