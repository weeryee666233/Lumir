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

import { Suspense, lazy, useEffect } from 'react';
import { AppProvider, useApp } from './store';
import { StreamView } from './StreamView';
import { BrandMark } from '@/components/BrandMark';
import { DesktopTopbar } from '@/components/desktop/DesktopTopbar';
import { DesktopSidebar } from '@/components/desktop/DesktopSidebar';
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
import { VaultBottomSheet } from '@/components/vault/VaultBottomSheet';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { isModuleEnabled } from '@/domain/modules';
import { getRegisteredModule } from '@/modules/registry';

/** 低频面板、全页 AI 工作台与可选扩展按需懒加载，保持首屏轻量。 */
const AiSheet = lazy(() => import('@/components/AiSheet').then((mod) => ({ default: mod.AiSheet })));
const GraphView = lazy(() =>
  import('@/components/views/GraphView').then((mod) => ({ default: mod.GraphView })),
);
const MePage = lazy(() => import('@/components/me/MePage').then((mod) => ({ default: mod.MePage })));
const SettingsPage = lazy(() =>
  import('@/components/me/SettingsPage').then((mod) => ({ default: mod.SettingsPage })),
);
const ShareSheet = lazy(() =>
  import('@/components/ShareSheet').then((mod) => ({ default: mod.ShareSheet })),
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

      // 导航历史后退 / 前进（⌘[ / ⌘]）
      if (meta && !event.shiftKey && !event.altKey && (event.key === '[' || event.key === ']')) {
        if (!inEditable) {
          event.preventDefault();
          if (event.key === '[') actions.navBack();
          else actions.navForward();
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
  ]);

  if (!state.ui.hydrated) return <Splash />;

  const route = state.ui.route;
  const inCardPage =
    route.kind === 'doc' &&
    state.db.cards.some((card) => card.id === route.cardId && card.triageStatus !== 'trashed');

  const activeModuleEntry =
    route.kind === 'module' && isModuleEnabled(state.db.prefs, route.moduleId)
      ? getRegisteredModule(route.moduleId)
      : undefined;
  const ActiveModuleComponent = activeModuleEntry?.workspaceComponent ?? null;

  const renderWorkspace = () => {
    if (inCardPage) {
      return <DocEditorHost mode="full" />;
    }
    switch (route.kind) {
      case 'start':
        return <StartView />;
      case 'inbox':
        return <InboxView />;
      case 'all':
        return <StreamView />;
      case 'library':
        return (
          <LibraryHubView
            libraryId={route.libraryId}
            folderId={route.folderId ?? null}
            tab={route.tab}
          />
        );
      case 'view':
        return view.currentView ? <ViewWorkspace /> : <StartView />;
      case 'ai':
        return (
          <Suspense fallback={<PageFallback />}>
            <AiSheet workbench />
          </Suspense>
        );
      case 'graph':
        return (
          <Suspense fallback={<PageFallback />}>
            <GraphView initialLibraryId={route.libraryId ?? null} />
          </Suspense>
        );
      case 'review':
        return (
          <Suspense fallback={<PageFallback />}>
            <MePage />
          </Suspense>
        );
      case 'module':
        return ActiveModuleComponent ? (
          <Suspense fallback={<PageFallback />}>
            <ActiveModuleComponent />
          </Suspense>
        ) : (
          <StartView />
        );
      default:
        return <StartView />;
    }
  };

  return (
    <div
      data-desktop-workbench="true"
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-shell text-ink-900"
    >
      {/* 1. 一体化原生顶栏（42px） */}
      <DesktopTopbar />

      {/* 2. 主体三栏：左侧空间栏 + 浮纸主工作区 + 浮纸右侧伴随栏 */}
      <div
        className={cn(
          'relative flex min-h-0 flex-1 overflow-hidden pr-2 pb-0.5',
          state.ui.desktopSidebarOpen ? 'pl-0' : 'pl-2',
        )}
      >
        <DesktopSidebar />

        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-line/85 bg-paper shadow-workspace">
          <DetachedWidget />
          {renderWorkspace()}

          {/* 伴随式卡片仓：在画布边缘滑出，边看画布边挑卡 */}
          {!inCardPage && route.kind === 'view' ? <CardShelf /> : null}

          {/* 多选底部悬浮工具栏（严格收敛 ≤ 5 个高频批量动作） */}
          {!inCardPage ? <SelectionBar /> : null}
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

      <VaultBottomSheet />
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
      <Toast />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 多选悬浮工具栏（Lumir 2.0：收敛为 ≤ 5 个高频批量动作）
// ---------------------------------------------------------------------------

function SelectionBar() {
  const { state, actions, view } = useApp();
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
          已选 <span className="font-semibold text-white">{count}</span>
        </span>
        <span className="mr-1 h-4 w-px shrink-0 bg-white/15" aria-hidden="true" />
        {boardViewId && selectedBoardItemIds.length > 0 ? (
          <>
            <CapsuleAction
              label="成组为分区"
              icon="layers"
              primary
              onClick={() => actions.groupBoardItemsIntoSection(boardViewId, selectedBoardItemIds)}
            />
            {selectedBoardItemIds.length >= 2 ? (
              <CapsuleAction
                label="整齐排列"
                icon="board"
                onClick={() => actions.tidyBoardItems(boardViewId, selectedBoardItemIds, 'grid')}
              />
            ) : null}
            <CapsuleAction
              label="移出白板"
              icon="close"
              onClick={() => actions.unmountViewItems(selectedBoardItemIds)}
            />
          </>
        ) : (
          <>
            <CapsuleAction
              label="归入主库"
              icon="folderMove"
              primary
              onClick={actions.openBulkMoveLibrary}
            />
            <CapsuleAction
              label="移至文件夹"
              icon="folder"
              onClick={() => actions.openFolderPicker(state.ui.selectedCardIds)}
            />
            <CapsuleAction label="挂载到视图" icon="pinView" onClick={actions.openBulkMountSheet} />
          </>
        )}
        {onlyCard ? (
          <CapsuleAction
            label={onlyPinned ? '取消置顶' : '置顶'}
            icon="pin"
            onClick={() => actions.togglePinCard(onlyCard.id)}
          />
        ) : null}
        <CapsuleAction label="AI 整理" icon="sparkle" onClick={() => actions.openAiSheet({ scope: 'selected' })} />
        <span className="mx-0.5 h-4 w-px shrink-0 bg-white/15" aria-hidden="true" />
        <CapsuleAction label="删除" icon="trash" tone="danger" onClick={actions.deleteSelected} />
        <button
          type="button"
          onClick={actions.clearSelection}
          aria-label="取消选择 (Esc)"
          title="取消选择 (Esc)"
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
  return (
    <div className="grid flex-1 place-items-center bg-paper text-caption text-ink-400">
      正在加载…
    </div>
  );
}

function Splash() {
  return (
    <div className="flex h-[100dvh] w-full flex-col items-center justify-center gap-3 bg-paper">
      <div className="flex animate-pop-in flex-col items-center gap-4">
        <BrandMark className="h-12 w-12 drop-shadow-sm" />
        <div className="text-center">
          <p className="text-body-lg font-semibold tracking-[-0.02em] text-ink-950">Lumir</p>
          <p className="mt-1 text-caption text-ink-400">正在加载本地工作空间…</p>
        </div>
        <div className="h-0.5 w-24 overflow-hidden rounded-full bg-line">
          <div className="h-full w-1/2 animate-pulse-dot rounded-full bg-accent-500" />
        </div>
      </div>
    </div>
  );
}
