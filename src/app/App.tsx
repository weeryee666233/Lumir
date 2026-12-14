/**
 * Lumir · 桌面工作台外壳（三栏侧边栏布局 + 智能右栏伴随编辑/Lumir AI + 宽屏并排）。
 *
 * 骨架：
 * ┌ DesktopTopbar (48px) ─────────────────────────────────────────────────────┐
 * │ DesktopSidebar (256px) │ Workspace (Stream / Libraries / Views / Me) │ DesktopRightDock │
 * └ DesktopStatusbar (28px) ──────────────────────────────────────────────────┘
 *
 * - 基于统一数据模型（schema v5 / IndexedDB / Tauri Vault）、BlockNote 文档编辑器、
 *   多态空间视图（白板 / 导图 / 看板 / PDF）与可控 Lumir AI（多模型对话 / 提案卡 / 文档内联 AI）；
 * - 右栏支持「伴随编辑 / Lumir AI」一键切换（⌘J）及宽屏一键「并排模式」同时写作与对话；
 * - 全局快捷键：⌘K 搜索 · ⌘N 随手记 · ⌘J Lumir AI · ⌘\ 侧边栏 · Esc 逐层关闭。
 */

import { Suspense, lazy, useEffect } from 'react';
import { AppProvider, useApp } from './store';
import { StreamView } from './StreamView';
import { BrandMark } from '@/components/BrandMark';
import { DesktopTopbar } from '@/components/desktop/DesktopTopbar';
import { DesktopSidebar } from '@/components/desktop/DesktopSidebar';
import { DesktopRightDock } from '@/components/desktop/DesktopRightDock';
import { DesktopStatusbar } from '@/components/desktop/DesktopStatusbar';
import { DesktopViewHeader } from '@/components/desktop/DesktopViewHeader';
import { DesktopCaptureModal } from '@/components/desktop/DesktopCaptureModal';
import { FolderSheet } from '@/components/folders/FolderSheet';
import { Toast } from '@/components/Toast';
import { SearchPalette } from '@/components/SearchPalette';
import { ViewWorkspace } from '@/components/views/ViewWorkspace';
import { LibraryHome } from '@/components/views/LibraryHome';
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

/** 低频面板与二级页面按需懒加载，保持首屏轻量。 */
const DesktopLibrariesView = lazy(() =>
  import('@/components/desktop/DesktopLibrariesView').then((mod) => ({ default: mod.DesktopLibrariesView })),
);
const GraphView = lazy(() =>
  import('@/components/views/GraphView').then((mod) => ({ default: mod.GraphView })),
);
const TrashView = lazy(() =>
  import('@/components/desktop/TrashView').then((mod) => ({ default: mod.TrashView })),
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
    document.documentElement.dataset.readingWidth = state.db.prefs.readingWidth ?? 'standard';
  }, [state.db.prefs.readingWidth]);

  useEffect(() => {
    document.documentElement.dataset.uiMode = state.db.prefs.uiMode ?? 'standard';
  }, [state.db.prefs.uiMode]);

  // 桌面全局快捷键：⌘K 搜索 · ⌘N 随手记 · ⌘J Lumir AI · ⌘\ 侧边栏 · ⌘Z/⌘⇧Z 全局撤销重做 · Esc 逐层收起
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      // 全局撤销 / 重做（不拦截输入框、textarea 或 ProseMirror/BlockNote 编辑器自身的细粒度文字撤销）
      if (meta && (key === 'z' || (key === 'y' && !event.shiftKey))) {
        const target = event.target as HTMLElement | null;
        const inEditable = Boolean(
          target?.closest('input, textarea, select, [contenteditable="true"], .ProseMirror'),
        );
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

      if (meta && !event.shiftKey && key === 'j') {
        event.preventDefault();
        const inCardPage = Boolean(state.ui.editorCardId && state.ui.editorMode === 'full');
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

      // 中央卡片整页激活时：Esc 优先逐层关闭外层浮层（搜索 / 随手记 / 设置 / 分享 / 标签 / 主库切换），其余交给编辑器自身返回列表
      if (state.ui.editorCardId && state.ui.editorMode === 'full') {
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
    state.ui.editorMode,
    state.ui.aiSheetOpen,
    state.ui.desktopRightDock,
  ]);

  if (!state.ui.hydrated) return <Splash />;

  const activeTab = view.activeTab;
  const inCanvas =
    activeTab === 'views' && state.ui.isViewCanvasOpen && Boolean(view.currentView);
  const inCardPage = Boolean(
    state.ui.editorCardId &&
      state.ui.editorMode === 'full' &&
      state.db.cards.some(
        (card) => card.id === state.ui.editorCardId && card.triageStatus !== 'trashed',
      ),
  );

  const activeModuleEntry =
    state.ui.activeModuleId && isModuleEnabled(state.db.prefs, state.ui.activeModuleId)
      ? getRegisteredModule(state.ui.activeModuleId)
      : undefined;
  const ActiveModuleComponent = activeModuleEntry?.workspaceComponent ?? null;

  return (
    <div
      data-desktop-workbench="true"
      className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-paper text-ink-900"
    >
      {/* 1. 顶栏（44px） */}
      <DesktopTopbar />

      {/* 2. 主体三栏：左侧常驻主库树 + 中央工作区（列表 / 卡片整页 / 知识库 / 视图 / 复盘）+ 右侧伴随栏（侧栏预览 / Lumir AI） */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <DesktopSidebar />

        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper">
          <DetachedWidget />

          {inCardPage ? (
            <DocEditorHost mode="full" />
          ) : ActiveModuleComponent ? (
            <Suspense fallback={<PageFallback />}>
              <ActiveModuleComponent />
            </Suspense>
          ) : state.ui.desktopGraphView ? (
            <Suspense fallback={<PageFallback />}>
              <GraphView />
            </Suspense>
          ) : state.ui.desktopTrashView ? (
            <Suspense fallback={<PageFallback />}>
              <TrashView />
            </Suspense>
          ) : state.ui.desktopLibrariesView ? (
            <Suspense fallback={<PageFallback />}>
              <DesktopLibrariesView />
            </Suspense>
          ) : activeTab === 'me' ? (
            <Suspense fallback={<PageFallback />}>
              <MePage />
            </Suspense>
          ) : activeTab === 'views' ? (
            inCanvas ? (
              <>
                <DesktopViewHeader />
                <ViewWorkspace />
              </>
            ) : (
              <LibraryHome />
            )
          ) : (
            <StreamView />
          )}

          {/* 伴随式卡片仓：在工作区边缘滑出，边看画布边挑卡 */}
          {!inCardPage ? <CardShelf /> : null}

          {/* 多选底部悬浮工具栏 */}
          {!inCardPage ? <SelectionBar /> : null}
        </main>

        <DesktopRightDock />
      </div>

      {/* 3. 桌面常驻底部状态栏（28px） */}
      <DesktopStatusbar />

      {/* 4. 桌面浮层与弹窗 */}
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
// 多选悬浮工具栏
// ---------------------------------------------------------------------------

function SelectionBar() {
  const { state, actions, view } = useApp();
  const count = state.ui.selectedCardIds.length;
  if (count === 0) return null;
  const onlyCard =
    count === 1 ? state.db.cards.find((card) => card.id === state.ui.selectedCardIds[0]) : undefined;
  const onlyPinned = Boolean(onlyCard?.pinnedAt);
  const inBoard =
    view.activeTab === 'views' &&
    state.ui.isViewCanvasOpen &&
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
          <CapsuleAction
            label="移动至"
            icon="folderMove"
            primary
            onClick={actions.openBulkMoveLibrary}
          />
        )}
        {onlyCard ? (
          <CapsuleAction
            label={onlyPinned ? '取消置顶' : '置顶'}
            icon="pin"
            onClick={() => actions.togglePinCard(onlyCard.id)}
          />
        ) : null}
        {!inBoard ? (
          <CapsuleAction label="挂载" icon="pinView" onClick={actions.openBulkMountSheet} />
        ) : null}
        {!inBoard ? (
          <CapsuleAction label="文件夹" icon="folder" onClick={() => actions.openFolderPicker(state.ui.selectedCardIds)} />
        ) : null}
        <CapsuleAction label="AI 整理" icon="sparkle" onClick={() => actions.openAiSheet({ scope: 'selected' })} />
        <CapsuleAction
          label="生成交互卡"
          icon="calculator"
          onClick={() =>
            actions.openAiSheet({
              scope: 'selected',
              initialPrompt:
                '请基于我选中的这些卡片，帮我生成一张最合适的活体交互卡（如多维加权决策矩阵、参数计算器或主动回忆抽认卡），便于拖动滑块对比或翻卡复习。',
              autoSend: true,
            })
          }
        />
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
