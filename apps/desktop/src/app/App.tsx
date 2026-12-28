/**
 * Lumir 2.0 · 桌面工作台外壳（单一真相路由 + 40px 统一顶栏 + 左侧空间树 + 中央主工作区 + 右侧统一伴随栏）。
 *
 * 骨架：
 * ┌ DesktopTopbar (40px：侧栏开关 · 历史←→ · 面包屑 · 搜索⌘K · 上下文槽 · 随手记⌘N · 伴随栏◫) ──┐
 * │ DesktopSidebar (236px) │ Main Workspace (Start / Inbox / All / LibraryHub / View / Doc / AI) │ DesktopRightDock │
 * └ DesktopStatusbar (24px：本地 Vault · WebDAV · 撤销 · 当前范围统计) ─────────────────────────┘
 *
 * 全局快捷键（零冲突、全应用一致）：
 * ⌘K 搜索 · ⌘N 随手记 · ⌘\ 左侧栏 · ⌘. 右侧伴随栏 · ⌘J Lumir AI · ⌘[/⌘] 导航历史 · ⌘, 设置 · ⌘Z 撤销 · Esc 逐层收起
 */

import { Suspense, lazy, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { AppProvider, useApp, type SplitPaneId, type ViewDisplayMode, type WorkspaceRoute } from './store';
import {
  LUMIR_ROUTE_DRAG_MIME,
  SPLIT_RATIO_DEFAULT,
  clampSplitRatio,
  computeDropSplitZone,
  decodeDraggedRoute,
  type DropSplitZone,
} from './workspaceLayout';
import { resolveLanguage, tr, useI18n } from '@/i18n';
import { selectCard, selectLibrary, selectView } from '@lumir/core/domain/selectors';
import { cardLabel } from '@lumir/core/domain/types';
import { StreamView } from './StreamView';
import { BrandMark } from '@/components/BrandMark';
import { DesktopTopbar } from '@/components/desktop/DesktopTopbar';
import { DesktopSidebar } from '@/components/desktop/DesktopSidebar';
import { WorkspaceTabBar } from '@/components/desktop/WorkspaceTabBar';
import { DesktopRightDock } from '@/components/desktop/DesktopRightDock';
import { DesktopStatusbar } from '@/components/desktop/DesktopStatusbar';
import { DesktopCaptureModal } from '@/components/desktop/DesktopCaptureModal';
import { StartView } from '@/components/desktop/StartView';
import { InboxView } from '@/components/desktop/InboxView';
import { LibraryHubView } from '@/components/desktop/LibraryHubView';
import { FolderSheet } from '@/components/folders/FolderSheet';
import { Toast } from '@/components/Toast';
import { SearchPalette } from '@/components/SearchPalette';
import { ViewWorkspace } from '@/components/views/ViewWorkspace';
import { DetachedWidget } from '@/components/DetachedWidget';
import { DocEditorHost } from '@/components/editor/DocEditorHost';
import { CardShelf } from '@/components/cards/CardShelf';
import { LibraryPopover } from '@/components/cards/LibraryPopover';
import { MoveLibrarySheet } from '@/components/sheets/MoveLibrarySheet';
import { MountViewSheet } from '@/components/sheets/MountViewSheet';
import { BulkMountSheet } from '@/components/sheets/BulkMountSheet';
import { NewLibrarySheet } from '@/components/sheets/NewLibrarySheet';
import { NewViewSheet } from '@/components/sheets/NewViewSheet';
import { RenameNodeSheet } from '@/components/sheets/RenameNodeSheet';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { isModuleEnabled } from '@lumir/core/domain/modules';
import { getRegisteredModule } from '@/modules/registry';

/** 低频面板、全页 AI 工作台与可选扩展按需懒加载，保持首屏轻量。 */
const AiSheet = lazy(() => import('@/components/AiSheet').then((mod) => ({ default: mod.AiSheet })));
const KnowledgeAtlasView = lazy(() =>
  import('@/components/views/KnowledgeAtlasView').then((mod) => ({
    default: mod.KnowledgeAtlasView,
  })),
);
const MePage = lazy(() => import('@/components/me/MePage').then((mod) => ({ default: mod.MePage })));
const SettingsPage = lazy(() =>
  import('@/components/me/SettingsPage').then((mod) => ({ default: mod.SettingsPage })),
);
const ShareSheet = lazy(() =>
  import('@/components/ShareSheet').then((mod) => ({ default: mod.ShareSheet })),
);
const NoteTemplateModal = lazy(() =>
  import('@/components/sheets/NoteTemplateModal').then((mod) => ({
    default: mod.NoteTemplateModal,
  })),
);
const KnowledgeGardenerModal = lazy(() =>
  import('@/components/ai/KnowledgeGardenerModal').then((mod) => ({
    default: mod.KnowledgeGardenerModal,
  })),
);
const TasksHubView = lazy(() =>
  import('@/components/desktop/TasksHubView').then((mod) => ({ default: mod.TasksHubView })),
);
const FlashcardsReviewView = lazy(() =>
  import('@/components/desktop/FlashcardsReviewView').then((mod) => ({
    default: mod.FlashcardsReviewView,
  })),
);
const CalendarView = lazy(() =>
  import('@/components/desktop/CalendarView').then((mod) => ({ default: mod.CalendarView })),
);
const WebClipperModal = lazy(() =>
  import('@/components/sheets/WebClipperModal').then((mod) => ({ default: mod.WebClipperModal })),
);

export function App() {
  return (
    <AppProvider>
      <DesktopShell />
    </AppProvider>
  );
}

function DesktopShell() {
  const { state, actions, view } = useApp();

  // 主题、字体、字号、版宽与简洁模式同步到 <html>
  useEffect(() => {
    const mode = state.db.prefs.themeMode ?? 'light';
    const apply = () => {
      const resolved =
        mode === 'system'
          ? window.matchMedia?.('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
          : mode;
      document.documentElement.dataset.theme = resolved;
    };
    apply();
    if (mode !== 'system' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => apply();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [state.db.prefs.themeMode]);

  useEffect(() => {
    document.documentElement.dataset.font = state.db.prefs.fontMode ?? 'system';
  }, [state.db.prefs.fontMode]);

  useEffect(() => {
    document.documentElement.dataset.editorSize = state.db.prefs.editorFontSize ?? 'md';
  }, [state.db.prefs.editorFontSize]);

  useEffect(() => {
    document.documentElement.dataset.headingAlign = state.db.prefs.headingAlign ?? 'left';
  }, [state.db.prefs.headingAlign]);

  useEffect(() => {
    document.documentElement.dataset.headingSize = state.db.prefs.headingFontSize ?? 'md';
  }, [state.db.prefs.headingFontSize]);

  useEffect(() => {
    document.documentElement.dataset.colorfulHeadings = state.db.prefs.colorfulHeadings ? 'true' : 'false';
  }, [state.db.prefs.colorfulHeadings]);

  useEffect(() => {
    document.documentElement.dataset.readingWidth = state.db.prefs.readingWidth ?? 'standard';
  }, [state.db.prefs.readingWidth]);

  useEffect(() => {
    document.documentElement.dataset.uiMode = state.db.prefs.uiMode ?? 'standard';
  }, [state.db.prefs.uiMode]);

  useEffect(() => {
    const lang = resolveLanguage(state.db.prefs);
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.documentElement.dataset.lang = lang;
  }, [state.db.prefs]);

  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const [secondaryViewMode, setSecondaryViewMode] = useState<ViewDisplayMode>('canvas');
  const mainWorkspaceRef = useRef<HTMLElement | null>(null);
  const [dropZone, setDropZone] = useState<DropSplitZone | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const splitDragRef = useRef<{ pointerId: number } | null>(null);
  const [splitDragging, setSplitDragging] = useState(false);

  // Lumir 2.0 桌面全局快捷键：⌘K 搜索 · ⌘N 随手记 · ⌘\ 左栏 · ⌘. 右伴随栏 · ⌘J AI · ⌘[/⌘] 导航历史 · ⌘, 设置 · ⌘Z 撤销 · Esc 逐层收起
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const target = event.target as HTMLElement | null;
      const inEditable = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"], .ProseMirror'),
      );

      // 全局撤销 / 重做（不拦截输入框或 ProseMirror 编辑器自身的细粒度文字撤销）
      if (meta && (key === 'z' || (key === 'y' && !event.shiftKey))) {
        if (!inEditable && !event.defaultPrevented) {
          event.preventDefault();
          if (key === 'y' || event.shiftKey) {
            actions.redo();
          } else {
            actions.undo();
          }
          return;
        }
      }

      // 导航历史后退 / 前进（⌘[ / ⌘] 或 Alt+← / Alt+→）
      if (
        (meta && !event.shiftKey && !event.altKey && (event.key === '[' || event.key === ']')) ||
        (event.altKey && !meta && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
      ) {
        if (!inEditable) {
          event.preventDefault();
          if (event.key === '[' || event.key === 'ArrowLeft') actions.navBack();
          else actions.navForward();
          return;
        }
      }

      // 一键打开 / 创建今日日记（Alt+D）
      if (event.altKey && !meta && !event.shiftKey && key === 'd') {
        if (!inEditable) {
          event.preventDefault();
          actions.openDailyNote();
          return;
        }
      }

      // 分屏窗格焦点切换（Alt+1 / Alt+2）与互换（Alt+Shift+S）
      if (event.altKey && !meta && !inEditable && state.ui.splitPane) {
        if (!event.shiftKey && key === '1') {
          event.preventDefault();
          actions.setActiveSplitPane('primary');
          return;
        }
        if (!event.shiftKey && key === '2') {
          event.preventDefault();
          actions.setActiveSplitPane('secondary');
          return;
        }
        if (event.shiftKey && key === 's') {
          event.preventDefault();
          actions.swapSplitPanes();
          return;
        }
      }

      // 右侧统一伴随栏开关（⌘.，不在编辑区拦截标题折叠）
      if (meta && !event.shiftKey && event.key === '.') {
        if (!inEditable && !event.defaultPrevented) {
          event.preventDefault();
          actions.toggleRightDock();
          return;
        }
      }

      if (meta && !event.shiftKey && key === 'j') {
        event.preventDefault();
        if (state.ui.route.kind === 'ai') {
          actions.collapseAiToRightDock();
          return;
        }
        const inCardPage = state.ui.route.kind === 'doc';
        const dock = state.ui.desktopRightDock;
        if (inCardPage) {
          if (dock === 'ai') actions.closeAiSheet();
          else actions.openAiSheet({ scope: 'current' });
          return;
        }
        if (dock === 'ai') {
          actions.setDesktopRightDock(state.ui.editorCardId ? 'editor' : 'closed');
        } else if (dock === 'split') {
          actions.setDesktopRightDock('editor');
        } else {
          actions.openAiSheet();
        }
        return;
      }

      if (meta && !event.shiftKey && key === 'k') {
        event.preventDefault();
        if (state.ui.searchOpen) actions.closeSearch();
        else actions.openSearch();
        return;
      }

      if (meta && !event.shiftKey && key === 'n') {
        event.preventDefault();
        actions.setCaptureSheetOpen(!state.ui.captureSheetOpen);
        return;
      }

      if (meta && !event.shiftKey && event.key === '\\') {
        event.preventDefault();
        actions.toggleDesktopSidebar();
        return;
      }

      if (meta && event.shiftKey && key === 'l') {
        event.preventDefault();
        if (state.ui.splitPane) actions.closeSplitPane('primary');
        else actions.openSplitPane('horizontal');
        return;
      }

      if (meta && !event.shiftKey && event.key === ',') {
        event.preventDefault();
        if (state.ui.settingsOpen) actions.closeSettings();
        else actions.openSettings();
        return;
      }

      // 中央沉浸文档页激活时：Esc 优先逐层关闭外层浮层
      if (state.ui.route.kind === 'doc') {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          if (state.ui.searchOpen) {
            event.preventDefault();
            actions.closeSearch();
          } else if (state.ui.captureSheetOpen) {
            event.preventDefault();
            actions.setCaptureSheetOpen(false);
          } else if (state.ui.share) {
            event.preventDefault();
            actions.closeShare();
          } else if (state.ui.libraryPopover) {
            event.preventDefault();
            actions.closeLibraryPopover();
          } else if (state.ui.settingsOpen) {
            event.preventDefault();
            actions.closeSettings();
          }
        }
        return;
      }

      if (event.key === 'Escape' && !event.defaultPrevented) {
        if (state.ui.searchOpen) actions.closeSearch();
        else if (state.ui.captureSheetOpen) actions.setCaptureSheetOpen(false);
        else if (state.ui.settingsOpen) actions.closeSettings();
        else if (state.ui.share) actions.closeShare();
        else if (state.ui.folderSheet) actions.closeFolderSheet();
        else if (state.ui.libraryPopover) actions.closeLibraryPopover();
        else if (state.ui.isVaultSheetOpen) actions.closeVaultSheet();
        else if (state.ui.cardShelf) actions.closeCardShelf();
        else if (state.ui.edgeLabelEdit) actions.closeEdgeLabelEdit();
        else if (state.ui.selectedCardIds.length > 0) actions.clearSelection();
        else if (state.ui.activeBoardItemId) actions.setActiveBoardItem(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    actions,
    state.ui.route.kind,
    state.ui.searchOpen,
    state.ui.captureSheetOpen,
    state.ui.settingsOpen,
    state.ui.share,
    state.ui.folderSheet,
    state.ui.libraryPopover,
    state.ui.isVaultSheetOpen,
    state.ui.cardShelf,
    state.ui.edgeLabelEdit,
    state.ui.selectedCardIds.length,
    state.ui.activeBoardItemId,
    state.ui.editorCardId,
    state.ui.desktopRightDock,
    state.ui.splitPane,
  ]);

  if (!state.ui.hydrated) return <Splash />;

  const lang = resolveLanguage(state.db.prefs);
  const route = state.ui.route;
  const splitPane = state.ui.splitPane;
  const sidebarInline = state.ui.desktopSidebarOpen && viewportWidth >= 900;

  const describeRoute = (r: WorkspaceRoute): string => {
    switch (r.kind) {
      case 'start':
        return tr(lang, '起始页', 'Start');
      case 'inbox':
        return tr(lang, '收集箱', 'Inbox');
      case 'all':
        return tr(lang, '全部笔记', 'All Notes');
      case 'library': {
        const lib = selectLibrary(state.db, r.libraryId);
        return lib ? `${lib.icon} ${lib.title}` : tr(lang, '主库', 'Library');
      }
      case 'view': {
        const v = selectView(state.db, r.viewId);
        return v?.title || tr(lang, '空间视图', 'View');
      }
      case 'doc': {
        const c = selectCard(state.db, r.cardId);
        return (c && cardLabel(c)) || tr(lang, '文档', 'Note');
      }
      case 'ai':
        return 'Lumir AI';
      case 'graph':
        return tr(lang, '知识图谱', 'Graph');
      case 'atlas':
        return tr(lang, '知识地图', 'Knowledge Atlas');
      case 'review':
        return tr(lang, '每日复盘', 'Review');
      case 'tasks':
        return tr(lang, '全局待办', 'Tasks');
      case 'flashcards':
        return tr(lang, '间隔复习', 'Flashcards');
      case 'calendar':
        return tr(lang, '日历视图', 'Calendar');
      case 'module':
        return getRegisteredModule(r.moduleId)?.manifest.name ?? tr(lang, '扩展模块', 'Module');
    }
  };

  const renderRouteContent = (
    targetRoute: WorkspaceRoute,
    paneId: SplitPaneId,
    isActivePane: boolean,
  ) => {
    const isCardDoc =
      targetRoute.kind === 'doc' &&
      state.db.cards.some((card) => card.id === targetRoute.cardId && card.triageStatus !== 'trashed');

    if (isCardDoc) {
      return <DocEditorHost mode="full" cardId={targetRoute.cardId} />;
    }

    switch (targetRoute.kind) {
      case 'start':
        return <StartView />;
      case 'inbox':
        return <InboxView />;
      case 'all':
        return <StreamView />;
      case 'library':
        return (
          <LibraryHubView
            libraryId={targetRoute.libraryId}
            folderId={targetRoute.folderId ?? null}
            tab={targetRoute.tab}
          />
        );
      case 'view': {
        const targetView = selectView(state.db, targetRoute.viewId);
        if (!targetView) return <StartView />;
        return paneId === 'secondary' ? (
          <ViewWorkspace
            viewId={targetRoute.viewId}
            displayMode={secondaryViewMode}
            onDisplayModeChange={setSecondaryViewMode}
            suppressTopbarSlot={!isActivePane}
          />
        ) : (
          <ViewWorkspace suppressTopbarSlot={!isActivePane} />
        );
      }
      case 'ai':
        return (
          <Suspense fallback={<PageFallback />}>
            <AiSheet workbench suppressTopbarSlot={!isActivePane} />
          </Suspense>
        );
      case 'graph':
        return (
          <Suspense fallback={<PageFallback />}>
            <KnowledgeAtlasView
              initialLibraryId={targetRoute.libraryId ?? null}
              initialLayoutMode="topology"
            />
          </Suspense>
        );
      case 'atlas':
        return (
          <Suspense fallback={<PageFallback />}>
            <KnowledgeAtlasView
              initialLibraryId={targetRoute.libraryId ?? null}
              initialFocusCardId={targetRoute.focusCardId ?? null}
              initialLayoutMode={targetRoute.layoutMode}
            />
          </Suspense>
        );
      case 'review':
        return (
          <Suspense fallback={<PageFallback />}>
            <MePage />
          </Suspense>
        );
      case 'tasks':
        return (
          <Suspense fallback={<PageFallback />}>
            <TasksHubView initialLibraryId={targetRoute.libraryId ?? null} />
          </Suspense>
        );
      case 'flashcards':
        return (
          <Suspense fallback={<PageFallback />}>
            <FlashcardsReviewView initialDeckCardId={targetRoute.deckCardId ?? null} />
          </Suspense>
        );
      case 'calendar':
        return (
          <Suspense fallback={<PageFallback />}>
            <CalendarView embeddedLibraryId={null} />
          </Suspense>
        );
      case 'module': {
        const mod = isModuleEnabled(state.db.prefs, targetRoute.moduleId)
          ? getRegisteredModule(targetRoute.moduleId)
          : undefined;
        const Comp = mod?.workspaceComponent ?? null;
        return Comp ? (
          <Suspense fallback={<PageFallback />}>
            <Comp />
          </Suspense>
        ) : (
          <StartView />
        );
      }
      default:
        return <StartView />;
    }
  };

  const onSplitPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !splitPane) return;
    splitDragRef.current = { pointerId: event.pointerId };
    setSplitDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = splitPane.direction === 'horizontal' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    event.preventDefault();
  };

  const onSplitPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current || splitDragRef.current.pointerId !== event.pointerId || !splitPane) return;
    const host = splitContainerRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const raw =
      splitPane.direction === 'horizontal'
        ? (event.clientX - rect.left) / Math.max(1, rect.width)
        : (event.clientY - rect.top) / Math.max(1, rect.height);
    actions.setSplitRatio(clampSplitRatio(raw));
  };

  const onSplitPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current || splitDragRef.current.pointerId !== event.pointerId) return;
    splitDragRef.current = null;
    setSplitDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  const onMainDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes(LUMIR_ROUTE_DRAG_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const host = mainWorkspaceRef.current;
    if (!host) return;
    const nextZone = computeDropSplitZone(event.clientX, event.clientY, host.getBoundingClientRect());
    setDropZone((prev) => (prev === nextZone ? prev : nextZone));
  };

  const onMainDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropZone(null);
    }
  };

  const onMainDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes(LUMIR_ROUTE_DRAG_MIME)) return;
    event.preventDefault();
    const raw = event.dataTransfer.getData(LUMIR_ROUTE_DRAG_MIME);
    const zone = dropZone ?? 'center';
    setDropZone(null);
    const droppedRoute = decodeDraggedRoute(raw);
    if (!droppedRoute) return;
    if (zone === 'right') {
      actions.openSplitPane('horizontal', droppedRoute, { placement: 'secondary' });
    } else if (zone === 'left') {
      actions.openSplitPane('horizontal', droppedRoute, { placement: 'primary' });
    } else if (zone === 'bottom') {
      actions.openSplitPane('vertical', droppedRoute, { placement: 'secondary' });
    } else {
      actions.navigate(droppedRoute);
    }
  };

  const inCardPage =
    route.kind === 'doc' &&
    state.db.cards.some((card) => card.id === route.cardId && card.triageStatus !== 'trashed');

  return (
    <div
      data-desktop-workbench="true"
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-shell text-ink-900"
    >
      {/* 1. 一体化原生顶栏（42px） */}
      <DesktopTopbar />

      {/* 2. 主体三栏：左侧空间栏 + 浮纸主工作区（单栏或灵活分屏） + 浮纸右侧伴随栏 */}
      <div
        className={cn(
          'relative flex min-h-0 flex-1 overflow-hidden pr-2 pb-0.5',
          sidebarInline ? 'pl-0' : 'pl-2',
        )}
      >
        <DesktopSidebar />

        <main
          ref={mainWorkspaceRef}
          onDragOver={onMainDragOver}
          onDragLeave={onMainDragLeave}
          onDrop={onMainDrop}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line/70 bg-paper"
        >
          <WorkspaceTabBar />
          <DetachedWidget />

          {dropZone ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-50 bg-ink-950/[0.03]"
            >
              <div
                className={cn(
                  'absolute grid place-items-center rounded-xl border-2 border-dashed border-accent-500/80 bg-accent-500/[0.09] backdrop-blur-[1px] transition-all duration-100',
                  dropZone === 'left' && 'inset-y-2 left-2 w-[calc(50%-12px)]',
                  dropZone === 'right' && 'inset-y-2 right-2 w-[calc(50%-12px)]',
                  dropZone === 'bottom' && 'inset-x-2 bottom-2 h-[calc(50%-12px)]',
                  dropZone === 'center' && 'inset-2',
                )}
              >
                <span className="inline-flex items-center gap-1.5 rounded-full border border-accent-300 bg-surface/95 px-3 py-1.5 text-[12px] font-semibold text-accent-700 shadow-float">
                  <Icon
                    name={dropZone === 'bottom' ? 'rows' : dropZone === 'center' ? 'expand' : 'columns'}
                    className="h-3.5 w-3.5"
                  />
                  {dropZone === 'right'
                    ? tr(lang, '松手在右侧分屏打开', 'Drop to split right')
                    : dropZone === 'left'
                      ? tr(lang, '松手在左侧分屏打开', 'Drop to split left')
                      : dropZone === 'bottom'
                        ? tr(lang, '松手在下方分屏打开', 'Drop to split bottom')
                        : tr(lang, '松手在此打开', 'Drop to open here')}
                </span>
              </div>
            </div>
          ) : null}

          {splitPane ? (
            <div
              ref={splitContainerRef}
              data-split-workspace={splitPane.direction}
              className={cn(
                'relative flex min-h-0 min-w-0 flex-1 overflow-hidden',
                splitPane.direction === 'horizontal' ? 'flex-row' : 'flex-col',
              )}
            >
              {/* 主窗格 */}
              <div
                onPointerDown={() => actions.setActiveSplitPane('primary')}
                data-split-pane="primary"
                style={{ flexBasis: `${splitPane.ratio * 100}%` }}
                className={cn(
                  '@container relative flex min-h-0 min-w-0 shrink-0 grow-0 flex-col overflow-hidden',
                  splitPane.activePane === 'primary' && 'ring-1 ring-inset ring-accent-400/45',
                )}
              >
                <div
                  title={tr(lang, '点击聚焦主窗格 (Alt+1)', 'Focus primary pane (Alt+1)')}
                  className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-line-soft/80 bg-paper-deep/65 px-2.5 text-[11.5px]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        splitPane.activePane === 'primary' ? 'bg-accent-500' : 'bg-ink-300',
                      )}
                    />
                    <span className="truncate font-medium text-ink-800">{describeRoute(route)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      actions.closeSplitPane('secondary');
                    }}
                    title={
                      splitPane.direction === 'horizontal'
                        ? tr(lang, '关闭左侧窗格', 'Close left pane')
                        : tr(lang, '关闭上方窗格', 'Close top pane')
                    }
                    aria-label={
                      splitPane.direction === 'horizontal'
                        ? tr(lang, '关闭左侧窗格', 'Close left pane')
                        : tr(lang, '关闭上方窗格', 'Close top pane')
                    }
                    className="press grid h-5 w-5 shrink-0 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
                  >
                    <Icon name="close" className="h-3 w-3" />
                  </button>
                </div>
                <div className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  {renderRouteContent(route, 'primary', splitPane.activePane === 'primary')}
                  {!inCardPage && route.kind === 'view' ? <CardShelf /> : null}
                  {!inCardPage ? <SelectionBar /> : null}
                </div>
              </div>

              {/* 拖拽分屏分隔条（双击归中 50%） */}
              <div
                role="separator"
                aria-orientation={splitPane.direction === 'horizontal' ? 'vertical' : 'horizontal'}
                aria-label={tr(lang, '拖动调整分屏比例', 'Drag to resize split panes')}
                onPointerDown={onSplitPointerDown}
                onPointerMove={onSplitPointerMove}
                onPointerUp={onSplitPointerEnd}
                onPointerCancel={onSplitPointerEnd}
                onDoubleClick={() => actions.setSplitRatio(SPLIT_RATIO_DEFAULT)}
                className={cn(
                  'group relative z-20 shrink-0 select-none bg-line/70 transition-colors hover:bg-accent-400/70',
                  splitPane.direction === 'horizontal' ? 'w-[5px] cursor-col-resize' : 'h-[5px] cursor-row-resize',
                  splitDragging && 'bg-accent-500',
                )}
              />

              {/* 副窗格 */}
              <div
                onPointerDown={() => actions.setActiveSplitPane('secondary')}
                data-split-pane="secondary"
                className={cn(
                  '@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
                  splitPane.activePane === 'secondary' && 'ring-1 ring-inset ring-accent-400/45',
                )}
              >
                <div
                  title={tr(lang, '点击聚焦副窗格 (Alt+2) · Alt+Shift+S 互换', 'Focus secondary pane (Alt+2) · Alt+Shift+S swap')}
                  className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-line-soft/80 bg-paper-deep/65 px-2.5 text-[11.5px]"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        splitPane.activePane === 'secondary' ? 'bg-accent-500' : 'bg-ink-300',
                      )}
                    />
                    <span className="truncate font-medium text-ink-800">
                      {describeRoute(splitPane.secondaryRoute)}
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        actions.setSplitDirection(
                          splitPane.direction === 'horizontal' ? 'vertical' : 'horizontal',
                        );
                      }}
                      title={
                        splitPane.direction === 'horizontal'
                          ? tr(lang, '切为上下分屏', 'Vertical Split')
                          : tr(lang, '切为左右分屏', 'Horizontal Split')
                      }
                      aria-label={tr(lang, '切换分屏方向', 'Toggle split direction')}
                      className="press grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
                    >
                      <Icon name={splitPane.direction === 'horizontal' ? 'rows' : 'columns'} className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        actions.swapSplitPanes();
                      }}
                      title={tr(lang, '互换两侧窗格', 'Swap panes')}
                      aria-label={tr(lang, '互换两侧窗格', 'Swap panes')}
                      className="press grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
                    >
                      <Icon name="swap" className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        actions.closeSplitPane('primary');
                      }}
                      title={tr(lang, '关闭此分屏', 'Close split pane')}
                      aria-label={tr(lang, '关闭此分屏', 'Close split pane')}
                      className="press grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
                    >
                      <Icon name="close" className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                <div className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  {renderRouteContent(
                    splitPane.secondaryRoute,
                    'secondary',
                    splitPane.activePane === 'secondary',
                  )}
                  {splitPane.secondaryRoute.kind === 'view' ? <CardShelf /> : null}
                  {splitPane.activePane === 'secondary' && splitPane.secondaryRoute.kind !== 'doc' ? <SelectionBar /> : null}
                </div>
              </div>
            </div>
          ) : (
            <div className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {renderRouteContent(route, 'primary', true)}
              {/* 伴随式卡片仓：在画布边缘滑出，边看画布边挑卡 */}
              {!inCardPage && route.kind === 'view' ? <CardShelf /> : null}
              {/* 多选底部悬浮工具栏（严格收敛 ≤ 5 个高频批量动作） */}
              {!inCardPage ? <SelectionBar /> : null}
            </div>
          )}
        </main>

        <DesktopRightDock />
      </div>

      {/* 3. 底部极轻状态条（26px · 融于外壳托盘） */}
      <DesktopStatusbar />

      {/* 4. 全局浮层与弹窗 */}
      <DesktopCaptureModal />
      <SearchPalette />
      {state.ui.settingsOpen ? (
        <Suspense fallback={null}>
          <SettingsPage />
        </Suspense>
      ) : null}

      <FolderSheet />
      <MoveLibrarySheet />
      <MountViewSheet />
      <BulkMountSheet />
      <NewLibrarySheet />
      <NewViewSheet />
      <RenameNodeSheet />
      <LibraryPopover />
      {state.ui.share ? (
        <Suspense fallback={null}>
          <ShareSheet />
        </Suspense>
      ) : null}
      <Suspense fallback={null}>
        {isModuleEnabled(state.db.prefs, 'note_templates') ? <NoteTemplateModal /> : null}
        {isModuleEnabled(state.db.prefs, 'ai_gardener') ? <KnowledgeGardenerModal /> : null}
        {isModuleEnabled(state.db.prefs, 'web_clipper') ? <WebClipperModal /> : null}
      </Suspense>
      <Toast />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 多选悬浮工具栏（Lumir 2.0：收敛为 ≤ 5 个高频批量动作）
// ---------------------------------------------------------------------------

function SelectionBar() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const count = state.ui.selectedCardIds.length;
  if (count === 0) return null;
  const onlyCard =
    count === 1 ? state.db.cards.find((card) => card.id === state.ui.selectedCardIds[0]) : undefined;
  const onlyPinned = Boolean(onlyCard?.pinnedAt);
  const inBoard =
    state.ui.route.kind === 'view' &&
    state.ui.route.mode === 'canvas' &&
    view.currentView?.viewType === 'board';
  const boardViewId = inBoard ? view.currentView!.id : null;
  const selectedBoardItemIds = boardViewId
    ? state.db.viewItems
        .filter(
          (item) =>
            item.itemKind === 'card' &&
            item.viewId === boardViewId &&
            state.ui.selectedCardIds.includes(item.cardId),
        )
        .map((item) => item.id)
    : [];

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-3">
      <div className="pointer-events-auto flex max-w-full animate-pop-in items-center gap-0.5 overflow-x-auto rounded-xl border border-white/12 bg-ink-900/95 p-1 pl-3 text-white shadow-dialog backdrop-blur-xl">
        <span className="shrink-0 pr-2 font-mono text-[11px] tabular-nums text-white/65">
          {t('已选', 'Selected')} <span className="font-semibold text-white">{count}</span>
        </span>
        <span className="mr-1 h-4 w-px shrink-0 bg-white/15" aria-hidden="true" />
        {boardViewId && selectedBoardItemIds.length > 0 ? (
          <>
            <CapsuleAction
              label={t('成组为分区', 'Group Section')}
              icon="layers"
              primary
              onClick={() => actions.groupBoardItemsIntoSection(boardViewId, selectedBoardItemIds)}
            />
            {selectedBoardItemIds.length >= 2 ? (
              <CapsuleAction
                label={t('整齐排列', 'Tidy Grid')}
                icon="board"
                onClick={() => actions.tidyBoardItems(boardViewId, selectedBoardItemIds, 'grid')}
              />
            ) : null}
            <CapsuleAction
              label={t('移出白板', 'Remove')}
              icon="close"
              onClick={() => actions.unmountViewItems(selectedBoardItemIds)}
            />
          </>
        ) : (
          <>
            <CapsuleAction
              label={t('归入主库', 'Move Library')}
              icon="folderMove"
              primary
              onClick={actions.openBulkMoveLibrary}
            />
            <CapsuleAction
              label={t('移至文件夹', 'Move Folder')}
              icon="folder"
              onClick={() => actions.openFolderPicker(state.ui.selectedCardIds)}
            />
            <CapsuleAction label={t('挂载到视图', 'Add to View')} icon="pinView" onClick={actions.openBulkMountSheet} />
          </>
        )}
        {onlyCard ? (
          <CapsuleAction
            label={onlyPinned ? t('取消置顶', 'Unpin') : t('置顶', 'Pin')}
            icon="pin"
            onClick={() => actions.togglePinCard(onlyCard.id)}
          />
        ) : null}
        <CapsuleAction label={t('AI 整理', 'AI Organize')} icon="sparkle" onClick={() => actions.openAiSheet({ scope: 'selected' })} />
        <span className="mx-0.5 h-4 w-px shrink-0 bg-white/15" aria-hidden="true" />
        <CapsuleAction label={t('删除', 'Delete')} icon="trash" tone="danger" onClick={actions.deleteSelected} />
        <button
          type="button"
          onClick={actions.clearSelection}
          aria-label={t('取消选择 (Esc)', 'Clear selection (Esc)')}
          title={t('取消选择 (Esc)', 'Clear selection (Esc)')}
          className="press ml-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg text-white/55 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

function CapsuleAction({
  label,
  icon,
  onClick,
  tone = 'default',
  primary = false,
}: {
  label: string;
  icon: 'folderMove' | 'pinView' | 'sparkle' | 'trash' | 'pin' | 'folder' | 'tag' | 'layers' | 'close' | 'calculator' | 'board';
  onClick: () => void;
  tone?: 'default' | 'danger';
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors',
        tone === 'danger'
          ? 'text-rose-300 hover:bg-rose-500/20'
          : primary
            ? 'bg-white/16 text-white hover:bg-white/24'
            : 'text-white/85 hover:bg-white/10 hover:text-white',
      )}
    >
      <Icon name={icon} className="h-3.5 w-3.5" />
      <span>{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// 装载态
// ---------------------------------------------------------------------------

function PageFallback() {
  const { t } = useI18n();
  return (
    <div className="grid flex-1 place-items-center bg-paper text-caption text-ink-400">
      {t('正在加载…', 'Loading…')}
    </div>
  );
}

function Splash() {
  const { t } = useI18n();
  return (
    <div className="flex h-[100dvh] w-full flex-col items-center justify-center gap-3 bg-paper">
      <div className="flex animate-pop-in flex-col items-center gap-4">
        <BrandMark className="h-12 w-12 drop-shadow-sm" />
        <div className="text-center">
          <p className="text-body-lg font-semibold tracking-[-0.02em] text-ink-950">Lumir</p>
          <p className="mt-1 text-caption text-ink-400">
            {t('正在加载本地工作空间…', 'Loading local workspace…')}
          </p>
        </div>
        <div className="h-0.5 w-24 overflow-hidden rounded-full bg-line">
          <div className="h-full w-1/2 animate-pulse-dot rounded-full bg-accent-500" />
        </div>
      </div>
    </div>
  );
}
