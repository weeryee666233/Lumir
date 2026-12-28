/**
 * 应用外壳（v9 · 三栏底部导航）。
 *
 * 信息架构：
 * - **卡片**：当前库 / 文件夹的卡片流（默认首页）；
 * - **视图**：当前库的视图文件列表，进入具体画布后全屏（隐藏底部导航）；
 * - **我的**：每日复盘（统计 / 热力图 / 当日动态 / 导出）与设置入口。
 *
 * 这一版彻底删除了侧边栏（Drawer）：
 * - 没有 `☰` 按钮、没有常驻 228px 侧栏、没有左缘右滑拉出抽屉的手势；
 * - 选库改由顶栏左侧的「库名 ▾」打开 `VaultBottomSheet` 完成；
 * - 左缘手势现在归系统返回（设置页自己挂 passive 的右滑返回，见 useEdgeSwipeBack）。
 *
 * 路由不是 React Router：主 Tab 与"选中的库 / 文件夹 / 画布"都在 store 里，
 * 刷新后回到同一个工作台；二级页（设置 / 卡片编辑器 / 画布）让底部导航让位。
 *
 * 外壳只负责装配与布局，不维护第二份导航状态。
 */

import { isModuleEnabled } from '@lumir/core/domain/modules';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Capacitor, SystemBars, SystemBarsStyle, registerPlugin } from '@capacitor/core';

const LumirChrome = registerPlugin<{ setBarColor(opts: { color: string }): Promise<void> }>('LumirChrome');
import { AppProvider, useApp } from './store';
import { StreamView } from './StreamView';
import { TopHeader } from '@/components/header/TopHeader';
import { BottomNav } from '@/components/nav/BottomNav';
import { QuickCapture } from '@/components/nav/QuickCapture';
import { VaultBottomSheet } from '@/components/vault/VaultBottomSheet';
import { FolderSheet } from '@/components/folders/FolderSheet';
import { MePage } from '@/components/me/MePage';
import { SettingsPage } from '@/components/me/SettingsPage';
import { TrashPage } from '@/components/me/TrashPage';

const CustomCardStudioView = lazy(() =>
  import('@/modules/custom-cards/CustomCardStudioView').then((mod) => ({
    default: mod.CustomCardStudioView,
  })),
);
const KnowledgeAtlasView = lazy(() =>
  import('@/components/views/KnowledgeAtlasView').then((mod) => ({
    default: mod.KnowledgeAtlasView,
  })),
);
const TasksHubView = lazy(() =>
  import('@/components/views/TasksHubView').then((mod) => ({
    default: mod.TasksHubView,
  })),
);
const CalendarView = lazy(() =>
  import('@/components/views/CalendarView').then((mod) => ({
    default: mod.CalendarView,
  })),
);
const FlashcardsReviewView = lazy(() =>
  import('@/components/views/FlashcardsReviewView').then((mod) => ({
    default: mod.FlashcardsReviewView,
  })),
);
import { NoteTemplateModal } from '@/components/sheets/NoteTemplateModal';
import { WebClipperModal } from '@/components/sheets/WebClipperModal';
import { KnowledgeGardenerModal } from '@/components/ai/KnowledgeGardenerModal';
import { BrandMark } from '@/components/BrandMark';
import { Toast } from '@/components/Toast';
import { SearchPalette } from '@/components/SearchPalette';
import { ViewWorkspace } from '@/components/views/ViewWorkspace';
import { LibraryHome } from '@/components/views/LibraryHome';
import { DetachedWidget } from '@/components/DetachedWidget';
import { AiSheet } from '@/components/AiSheet';
import { DocEditorHost } from '@/components/editor/DocEditorHost';
import { CaptureBar } from '@/components/CaptureBar';
import { CardShelf } from '@/components/cards/CardShelf';
import { LibraryPopover } from '@/components/cards/LibraryPopover';
import { MoveLibrarySheet } from '@/components/sheets/MoveLibrarySheet';
import { MountViewSheet } from '@/components/sheets/MountViewSheet';
import { BulkMountSheet } from '@/components/sheets/BulkMountSheet';
import { NewLibrarySheet } from '@/components/sheets/NewLibrarySheet';
import { NewViewSheet } from '@/components/sheets/NewViewSheet';
import { RenameNodeSheet } from '@/components/sheets/RenameNodeSheet';
import { ShareSheet } from '@/components/ShareSheet';
import { Sheet } from '@/components/Sheet';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';

export function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}

function AppShell() {
  const { state, actions } = useApp();
  const latestRef = useRef({ state, actions });
  latestRef.current = { state, actions };

  const [systemDark, setSystemDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const themeMode = state.db.prefs.themeMode ?? 'light';
  const resolvedTheme: 'light' | 'sepia' | 'dark' =
    themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode;

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme;
    root.dataset.font = state.db.prefs.fontMode ?? 'system';
    root.dataset.uiMode = state.db.prefs.uiMode ?? 'standard';
    root.dataset.editorSize = state.db.prefs.editorFontSize ?? 'md';
    root.dataset.headingSize = state.db.prefs.headingFontSize ?? 'md';
    root.dataset.headingAlign = state.db.prefs.headingAlign ?? 'left';
    root.dataset.colorfulHeadings = state.db.prefs.colorfulHeadings ? 'true' : 'false';
    root.dataset.readingWidth = state.db.prefs.readingWidth ?? 'standard';
    const lang = state.db.prefs.language ?? 'zh';
    root.dataset.lang = lang;
    root.lang = lang === 'en' ? 'en' : 'zh-CN';

    const themeColor = resolvedTheme === 'dark' ? '#12151A' : resolvedTheme === 'sepia' ? '#F3ECDC' : '#F7F5F0';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', themeColor);
    const metaScheme = document.querySelector('meta[name="color-scheme"]');
    if (metaScheme) metaScheme.setAttribute('content', resolvedTheme === 'dark' ? 'dark' : 'light');

    if (Capacitor.isNativePlatform()) {
      void SystemBars.setStyle({
        style: resolvedTheme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
      })
        .catch(() => {})
        .finally(() => {
          void LumirChrome.setBarColor({ color: themeColor }).catch(() => {});
        });
    }
  }, [
    resolvedTheme,
    state.db.prefs.fontMode,
    state.db.prefs.uiMode,
    state.db.prefs.editorFontSize,
    state.db.prefs.headingFontSize,
    state.db.prefs.headingAlign,
    state.db.prefs.colorfulHeadings,
    state.db.prefs.readingWidth,
    state.db.prefs.language,
  ]);

  // 全局快捷键：只在应用内生效；Esc 由外层最高浮层 → 编辑器 → 全屏页 → 画布逐层收起
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const { state: currentState, actions: doAction } = latestRef.current;
      const ui = currentState.ui;

      // ⌘J 随时唤出 / 收起 Lumir AI
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        if (ui.aiSheetOpen) doAction.closeAiSheet();
        else doAction.openAiSheet();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !ui.editorCardId) {
        event.preventDefault();
        doAction.openSearch();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'n' && !ui.editorCardId) {
        event.preventDefault();
        doAction.setCaptureSheetOpen(true);
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented) return;

      // 1. 高于编辑器的浮层 / 设置页（与视觉 z-index 层级一致）
      if (ui.searchOpen) {
        event.preventDefault();
        return doAction.closeSearch();
      }
      if (ui.libraryPopover) {
        event.preventDefault();
        return doAction.closeLibraryPopover();
      }
      if (ui.aiSheetOpen) {
        event.preventDefault();
        return doAction.closeAiSheet();
      }
      if (ui.share) {
        event.preventDefault();
        return doAction.closeShare();
      }
      if (ui.folderSheet) {
        event.preventDefault();
        return doAction.closeFolderSheet();
      }
      if (ui.isVaultSheetOpen) {
        event.preventDefault();
        return doAction.closeVaultSheet();
      }
      if (ui.newViewOpen) {
        event.preventDefault();
        return doAction.closeNewViewSheet();
      }
      if (ui.newLibraryOpen) {
        event.preventDefault();
        return doAction.closeNewLibrarySheet();
      }
      if (ui.movingCardId || ui.movingBulk) {
        event.preventDefault();
        return doAction.closeMoveLibrary();
      }
      if (ui.mountingCardId) {
        event.preventDefault();
        return doAction.closeMountView();
      }
      if (ui.mountSheetOpen) {
        event.preventDefault();
        return doAction.closeBulkMountSheet();
      }
      if (ui.captureSheetOpen) {
        event.preventDefault();
        return doAction.setCaptureSheetOpen(false);
      }
      if (ui.renamingItemId) {
        event.preventDefault();
        return doAction.closeRenameItem();
      }
      if (ui.trashOpen) {
        event.preventDefault();
        return doAction.closeTrash();
      }
      if (ui.settingsOpen) {
        event.preventDefault();
        return doAction.closeSettings();
      }

      // 2. 编辑器（full / peek）：交给 DocEditorSheet / DocEditorHost 处理保存与关闭，绝不穿透到画布
      if (ui.editorCardId) return;

      // 3. 低于编辑器的全屏二级页
      if (ui.atlasOpen) {
        event.preventDefault();
        return doAction.closeAtlas();
      }
      if (ui.tasksHubOpen) {
        event.preventDefault();
        return doAction.closeTasksHub();
      }
      if (ui.calendarOpen) {
        event.preventDefault();
        return doAction.closeCalendar();
      }
      if (ui.flashcardsOpen) {
        event.preventDefault();
        return doAction.closeFlashcards();
      }
      if (ui.customStudioOpen) {
        event.preventDefault();
        return doAction.closeCustomStudio();
      }
      if (ui.graphOpen) {
        event.preventDefault();
        return doAction.closeGraph();
      }

      // 4. 画布 / 列表临时状态
      if (ui.cardShelf) {
        event.preventDefault();
        return doAction.closeCardShelf();
      }
      if (ui.edgeLabelEdit) {
        event.preventDefault();
        return doAction.closeEdgeLabelEdit();
      }
      if (ui.selectedCardIds.length > 0) {
        event.preventDefault();
        return doAction.clearSelection();
      }
      if (ui.activeBoardItemId) {
        event.preventDefault();
        return doAction.setActiveBoardItem(null);
      }
      // 5. 画布无浮层时，Esc = 退回视图列表
      if (ui.activeTab === 'views' && ui.isViewCanvasOpen) {
        event.preventDefault();
        doAction.closeView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Android 返回键：与桌面 Esc 顺序完全对齐，先关高层浮层/设置，再关编辑器，再关二级页，再退出画布/回卡片/退出。
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    let handle: { remove: () => void } | undefined;
    void (async () => {
      const { App: NativeApp } = await import('@capacitor/app');
      if (disposed) return;
      handle = await NativeApp.addListener('backButton', () => {
        const current = latestRef.current;
        const ui = current.state.ui;
        const doAction = current.actions;
        // 1. 高于编辑器的浮层 / 设置页
        if (ui.searchOpen) return doAction.closeSearch();
        if (ui.libraryPopover) return doAction.closeLibraryPopover();
        if (ui.aiSheetOpen) return doAction.closeAiSheet();
        if (ui.share) return doAction.closeShare();
        if (ui.folderSheet) return doAction.closeFolderSheet();
        if (ui.isVaultSheetOpen) return doAction.closeVaultSheet();
        if (ui.newViewOpen) return doAction.closeNewViewSheet();
        if (ui.newLibraryOpen) return doAction.closeNewLibrarySheet();
        if (ui.movingCardId || ui.movingBulk) return doAction.closeMoveLibrary();
        if (ui.mountingCardId) return doAction.closeMountView();
        if (ui.mountSheetOpen) return doAction.closeBulkMountSheet();
        if (ui.captureSheetOpen) return doAction.setCaptureSheetOpen(false);
        if (ui.renamingItemId) return doAction.closeRenameItem();
        if (ui.trashOpen) return doAction.closeTrash();
        if (ui.settingsOpen) return doAction.closeSettings();
        // 2. 编辑器：派发 Escape，让它走"内部浮层 → flush 保存 → 关闭"的完整路径
        if (ui.editorCardId) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
          return;
        }
        // 3. 低于编辑器的全屏二级页
        if (ui.atlasOpen) return doAction.closeAtlas();
        if (ui.tasksHubOpen) return doAction.closeTasksHub();
        if (ui.calendarOpen) return doAction.closeCalendar();
        if (ui.flashcardsOpen) return doAction.closeFlashcards();
        if (ui.customStudioOpen) return doAction.closeCustomStudio();
        if (ui.graphOpen) return doAction.closeGraph();
        // 4. 画布 / 列表临时状态
        if (ui.cardShelf) return doAction.closeCardShelf();
        if (ui.edgeLabelEdit) return doAction.closeEdgeLabelEdit();
        if (ui.activeBoardItemId) return doAction.setActiveBoardItem(null);
        if (ui.selectedCardIds.length > 0) return doAction.clearSelection();
        if (ui.detachedCardId) return doAction.closeDetached();
        // 5. 二级路由 → 主 Tab：画布 → 视图列表 → 卡片 → 退出
        if (ui.activeTab === 'views' && ui.isViewCanvasOpen) return doAction.closeView();
        if (ui.activeTab !== 'cards') return doAction.setActiveTab('cards');
        void NativeApp.exitApp();
      });
    })();
    return () => {
      disposed = true;
      handle?.remove();
    };
  }, []);

  if (!state.ui.hydrated) return <Splash />;

  return <PreviewStage />;
}

// ---------------------------------------------------------------------------
// 应用舞台（v10.1 Real App First：默认真实应用铺满；仅 ?preview=1 开启设备尺寸模拟框）
// ---------------------------------------------------------------------------

function isDevicePreviewEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('preview') === '1';
}

function PreviewStage() {
  const { state, actions } = useApp();
  const previewMode = isDevicePreviewEnabled();

  if (!previewMode) {
    return (
      <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-paper">
        <AppFrame />
      </div>
    );
  }

  const width = state.ui.previewWidth;
  const frameWidth =
    width === 'sm' ? 'lg:w-[375px]' : width === 'md' ? 'lg:w-[414px]' : 'lg:w-[820px]';

  return (
    <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-stage lg:py-6">
      <PreviewToolbar />
      <div
        className={cn(
          'relative flex h-[100dvh] w-full flex-col overflow-hidden bg-paper',
          'lg:h-[min(880px,calc(100dvh-118px))] lg:rounded-frame lg:border-[7px] lg:border-ink-900 lg:shadow-frame',
          frameWidth,
        )}
      >
        <AppFrame />
      </div>
      <p data-explain="" className="mt-3 hidden select-none items-center gap-1.5 text-micro text-ink-400 lg:flex">
        <span className="h-1.5 w-1.5 rounded-full bg-jade-500" />
        {state.ui.saving === 'saving' ? '正在写入本地…' : '本地优先 · 数据只在这台设备'}
        <span className="text-ink-300">·</span>
        ⌘K 搜索
        <span className="text-ink-300">·</span>
        <button
          type="button"
          onClick={() => actions.setPreviewWidth(width === 'tablet' ? 'sm' : 'tablet')}
          className="text-ink-400 underline decoration-ink-200 underline-offset-2 hover:text-ink-600"
        >
          切换 {width === 'tablet' ? '手机' : '平板'}视图
        </button>
      </p>
    </div>
  );
}

function PreviewToolbar() {
  const { state, actions } = useApp();
  return (
    <div className="mb-3 hidden items-center gap-3 rounded-full border border-line-strong/80 bg-surface/80 px-3 py-1.5 text-micro text-ink-500 shadow-hairline backdrop-blur lg:flex">
      <span className="flex items-center gap-1.5 font-medium text-ink-700">
        <BrandMark className="h-4 w-4" />
        Lumir
      </span>
      <span className="h-3 w-px bg-line" />
      <span className="text-ink-400">演示视图</span>
      <div className="flex items-center gap-1">
        {(
          [
            { value: 'sm', label: '375', icon: 'phone' },
            { value: 'md', label: '414', icon: 'phone' },
            { value: 'tablet', label: '820 平板', icon: 'tablet' },
          ] as const
        ).map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => actions.setPreviewWidth(option.value)}
            className={cn(
              'press inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium transition-colors',
              state.ui.previewWidth === option.value
                ? 'bg-ink-900 text-white'
                : 'text-ink-500 hover:bg-black/[0.06]',
            )}
          >
            <Icon name={option.icon} className="h-3 w-3" />
            {option.label}
          </button>
        ))}
      </div>
      <span className="h-3 w-px bg-line" />
      <span className="flex items-center gap-1">
        <span
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            state.ui.saving === 'error' ? 'bg-rose-500' : state.ui.saving === 'saving' ? 'bg-amber-400' : 'bg-jade-500',
          )}
        />
        {state.ui.saving === 'error' ? '写入失败' : state.ui.saving === 'saving' ? '保存中' : '已本地保存'}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 应用内部框架
// ---------------------------------------------------------------------------

function AppFrame() {
  const { state, view } = useApp();
  const activeTab = view.activeTab;
  /** 「视图」Tab 已钻进具体画布：二级路由，底部导航让位。 */
  const inCanvas =
    activeTab === 'views' && state.ui.isViewCanvasOpen && Boolean(view.currentView);
  /** 需要底部导航让位的二级路由：设置页 / 回收站 / 图谱 / 知识地图 / 待办 / 日历 / 复习 / 工坊 / 卡片编辑器 / 视图画布。 */
  const hideBottomChrome =
    state.ui.settingsOpen ||
    state.ui.trashOpen ||
    state.ui.graphOpen ||
    state.ui.atlasOpen ||
    state.ui.tasksHubOpen ||
    state.ui.calendarOpen ||
    state.ui.flashcardsOpen ||
    state.ui.customStudioOpen ||
    Boolean(state.ui.editorCardId) ||
    inCanvas;
  /**
   * 顶栏：卡片 / 视图两个 Tab（含画布）显示；「我的」与全屏二级页有自己的标题栏。
   * 画布必须保留顶栏 —— 返回箭头是它唯一的出口（底部导航已经让位）。
   */
  const showTopHeader =
    !state.ui.settingsOpen &&
    !state.ui.trashOpen &&
    !state.ui.graphOpen &&
    !state.ui.atlasOpen &&
    !state.ui.tasksHubOpen &&
    !state.ui.calendarOpen &&
    !state.ui.flashcardsOpen &&
    !state.ui.customStudioOpen &&
    activeTab !== 'me' &&
    !(state.ui.editorCardId && state.ui.editorMode === 'full');
  const showBottomNav = !hideBottomChrome;
  /** 全局速记只在「卡片」「视图」两个 Tab 出现；二级路由里一并收起。 */
  const showQuickCapture = showBottomNav && activeTab !== 'me';
  // Side-Peek：平板右侧 44% 分栏时，主内容区同步让出右侧，画布真正露出左侧 56%
  const peekOpen = Boolean(state.ui.editorCardId && state.ui.editorMode === 'peek');

  return (
    <div data-device-frame="true" className="relative flex h-full w-full overflow-hidden bg-paper">
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {showTopHeader ? <TopHeader /> : null}

        <DetachedWidget />

        <main
          className={cn(
            'relative flex min-h-0 flex-1 flex-col overflow-hidden transition-[padding] duration-200',
            // Side-Peek 平板分栏：工作区让出与 peek 完全等宽的一列（含 min 360px 的情况）
            peekOpen && 'min-[760px]:pr-[max(44%,360px)]',
          )}
        >
          {activeTab === 'me' ? (
            <MePage />
          ) : activeTab === 'views' ? (
            inCanvas ? (
              <ViewWorkspace />
            ) : (
              <LibraryHome />
            )
          ) : (
            <StreamView />
          )}

          {/* 伴随式卡片仓挂在 main 内：平板不遮 Header、手机不遮底部导航 */}
          <CardShelf />
          {/* Side-Peek 也挂在 main 内：手机顶部露出的是真正的画布预览，而不是 Header */}
          <DocEditorHost mode="peek" />

          <SelectionBar />
        </main>

        {/* 三栏底部导航：设置页 / 编辑器 / 画布不渲染，避免"点了导航却被模态遮住" */}
        {showBottomNav ? <BottomNav /> : null}
      </div>

      {/* 全局速记：浮在导航上方，只在卡片 / 视图 Tab 出现；切「我的」平滑淡出 */}
      <QuickCapture visible={showQuickCapture} />

      {/* 浮层：都相对设备框定位 */}
      <VaultBottomSheet />
      <FolderSheet />
      <MoveLibrarySheet />
      <MountViewSheet />
      <BulkMountSheet />
      <NewLibrarySheet />
      <NewViewSheet />
      <RenameNodeSheet />
      <AiSheet />
      <CaptureSheet />
      <SearchPalette />
      <LibraryPopover />
      <ShareSheet />
      <SettingsPage />
      <TrashPage />
      {state.ui.atlasOpen ? (
        <Suspense fallback={null}>
          <KnowledgeAtlasView initialLayoutMode={state.ui.atlasLayoutMode} />
        </Suspense>
      ) : null}
      {state.ui.tasksHubOpen ? (
        <Suspense fallback={null}>
          <TasksHubView />
        </Suspense>
      ) : null}
      {state.ui.calendarOpen ? (
        <Suspense fallback={null}>
          <CalendarView />
        </Suspense>
      ) : null}
      {state.ui.flashcardsOpen ? (
        <Suspense fallback={null}>
          <FlashcardsReviewView />
        </Suspense>
      ) : null}
      {state.ui.customStudioOpen ? (
        <Suspense fallback={null}>
          <CustomCardStudioView />
        </Suspense>
      ) : null}
      {isModuleEnabled(state.db.prefs, 'note_templates') ? <NoteTemplateModal /> : null}
      {isModuleEnabled(state.db.prefs, 'web_clipper') ? <WebClipperModal /> : null}
      {isModuleEnabled(state.db.prefs, 'ai_gardener') ? <KnowledgeGardenerModal /> : null}
      <DocEditorHost mode="full" />
      <Toast />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 多选悬浮工具栏
// ---------------------------------------------------------------------------

function SelectionBar() {
  const { state, actions } = useApp();
  const count = state.ui.selectedCardIds.length;
  if (count === 0) return null;
  const onlyCard =
    count === 1 ? state.db.cards.find((card) => card.id === state.ui.selectedCardIds[0]) : undefined;
  const onlyPinned = Boolean(onlyCard?.pinnedAt);

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3">
      <div className="pointer-events-auto flex max-w-full animate-pop-in items-center gap-0.5 overflow-x-auto rounded-full border border-white/10 bg-ink-900/95 p-1.5 pl-2 text-white shadow-float backdrop-blur-xl no-scrollbar">
        <span className="shrink-0 pr-1 font-mono text-[11px] tabular-nums text-white/55">
          已选 <span className="font-semibold text-white">{count}</span>
        </span>
        <CapsuleAction
          label="移动至"
          icon="folderMove"
          primary
          onClick={actions.openBulkMoveLibrary}
        />
        {onlyCard ? (
          <CapsuleAction
            label={onlyPinned ? '取消置顶' : '置顶'}
            icon="pin"
            onClick={() => actions.togglePinCard(onlyCard.id)}
          />
        ) : null}
        <CapsuleAction label="挂载" icon="pinView" onClick={actions.openBulkMountSheet} />
        <CapsuleAction label="文件夹" icon="folder" onClick={() => actions.openFolderPicker(state.ui.selectedCardIds)} />
        <CapsuleAction label="AI" icon="sparkle" onClick={() => actions.openAiSheet({ scope: 'selected' })} />
        <CapsuleAction label="删除" icon="trash" tone="danger" onClick={actions.deleteSelected} />
        <button
          type="button"
          onClick={actions.clearSelection}
          aria-label="取消选择"
          className="press ml-0.5 grid h-10 w-8 shrink-0 place-items-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Icon name="close" className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/** 多选胶囊里的单个动作：竖排图标 + 小字，一眼可扫、整条不超过一屏。 */
function CapsuleAction({
  label,
  icon,
  onClick,
  tone = 'default',
  primary = false,
}: {
  label: string;
  icon: 'folderMove' | 'pinView' | 'sparkle' | 'trash' | 'pin' | 'folder';
  onClick: () => void;
  tone?: 'default' | 'danger';
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'press flex h-11 w-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-full text-[10px] font-medium leading-none transition-colors',
        tone === 'danger'
          ? 'text-rose-300 hover:bg-white/10'
          : primary
            ? 'bg-white/12 text-white hover:bg-white/20'
            : 'text-white/80 hover:bg-white/10 hover:text-white',
      )}
    >
      <Icon name={icon} className="h-4 w-4" />
      <span>{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// 随手记底部书写面
// ---------------------------------------------------------------------------

function CaptureSheet() {
  const { state, actions } = useApp();
  const open = state.ui.captureSheetOpen;

  // 从书写面放大写作 → 编辑器接管，书写面先收起，避免关掉编辑器后还叠一层空抽屉
  useEffect(() => {
    if (state.ui.editorCardId && open) actions.setCaptureSheetOpen(false);
  }, [state.ui.editorCardId, open, actions]);

  return (
    <Sheet
      open={open}
      onClose={() => actions.setCaptureSheetOpen(false)}
      ariaLabel="随手记"
      bare
      maxHeight="94%"
      // 抓手向上拖过阈值 = 带着当前草稿进完整编辑器（openComposer 会落成草稿卡并打开全屏）
      onExpand={actions.openComposer}
    >
      <CaptureBar />
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// 装载态
// ---------------------------------------------------------------------------

function Splash() {
  return (
    <div className="flex h-[100dvh] w-full flex-col items-center justify-center gap-3 bg-paper">
      <div className="flex animate-pop-in flex-col items-center gap-4">
        <BrandMark className="h-12 w-12" />
        <div className="text-center">
          <p className="text-body-lg font-semibold tracking-tight text-ink-900">Lumir</p>
          <p className="mt-1 text-caption text-ink-400">正在打开本地工作台…</p>
        </div>
        <div className="h-0.5 w-24 overflow-hidden rounded-full bg-line">
          <div className="h-full w-1/2 animate-pulse-dot rounded-full bg-ink-300" />
        </div>
      </div>
    </div>
  );
}