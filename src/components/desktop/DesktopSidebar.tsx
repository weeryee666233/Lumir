/**
 * 桌面工作台左侧主库树侧边栏（默认展开 248px，支持鼠标拖拽调宽 210–340px，Ctrl+\ / ⌘\ 折叠）：
 * - 核心导航：全部笔记 / 待归库 / 知识库
 * - 主库树：展开查看全部卡片、文件夹、空间视图；悬停显示「+ 新建视图」；支持右键菜单（重命名 / 导出 / 删除）
 * - 底部安静工具区：标签管理 / 每日复盘 / 导入导出
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { ViewIcon } from '@/components/views/ViewIcon';
import { cn } from '@/components/ui';
import {
  selectFolderCardCount,
  selectLibraryCardCount,
  selectLibraryFolders,
  selectLibraryViews,
  selectTagCounts,
  selectTodayCount,
  selectVisibleCards,
} from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, VIEW_TYPE_LABELS, type Library } from '@/domain/types';

const SIDEBAR_MIN_W = 210;
const SIDEBAR_MAX_W = 340;
const SIDEBAR_DEFAULT_W = 248;

interface LibContextMenuState {
  library: Library;
  x: number;
  y: number;
}

export function DesktopSidebar() {
  const { state, actions, view } = useApp();
  const open = state.ui.desktopSidebarOpen;

  const [width, setWidth] = useState(SIDEBAR_DEFAULT_W);
  const [resizing, setResizing] = useState(false);
  const resizeRef = useRef<{ startX: number; startW: number; pointerId: number } | null>(null);

  const [ctxMenu, setCtxMenu] = useState<LibContextMenuState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  const todayCount = useMemo(() => selectTodayCount(state.db), [state.db]);
  const totalCards = useMemo(() => selectVisibleCards(state.db).length, [state.db]);
  const tagCount = useMemo(() => selectTagCounts(state.db).length, [state.db]);

  // 默认展开前两个用户主库与当前选中的主库
  const [expandedIds, setExpandedIds] = useState<string[]>(() =>
    view.userLibraries.slice(0, 2).map((l) => l.id),
  );

  useEffect(() => {
    if (view.currentVaultId && view.currentVaultId !== UNCATEGORIZED_LIB_ID) {
      setExpandedIds((prev) =>
        prev.includes(view.currentVaultId) ? prev : [...prev, view.currentVaultId],
      );
    }
  }, [view.currentVaultId]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = (event: Event) => {
      if (ctxMenuRef.current && event.target instanceof Node && ctxMenuRef.current.contains(event.target)) {
        return;
      }
      setCtxMenu(null);
      setConfirmDeleteId(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCtxMenu(null);
        setConfirmDeleteId(null);
      }
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const toggleExpand = (libId: string) => {
    setExpandedIds((prev) =>
      prev.includes(libId) ? prev.filter((id) => id !== libId) : [...prev, libId],
    );
  };

  const openLibraryContextMenu = (event: ReactMouseEvent, library: Library) => {
    event.preventDefault();
    event.stopPropagation();
    const x = Math.min(event.clientX, window.innerWidth - 200);
    const y = Math.min(event.clientY, window.innerHeight - 210);
    setConfirmDeleteId(null);
    setCtxMenu({ library, x: Math.max(8, x), y: Math.max(8, y) });
  };

  const commitRename = (lib: Library) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    setRenameDraft('');
    if (trimmed && trimmed !== lib.title) {
      actions.renameLibrary(lib.id, trimmed);
    }
  };

  const onResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    resizeRef.current = { startX: event.clientX, startW: width, pointerId: event.pointerId };
    setResizing(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    event.preventDefault();
  };

  const onResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = resizeRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const next = Math.round(
      Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, session.startW + (event.clientX - session.startX))),
    );
    setWidth(next);
  };

  const onResizeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = resizeRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    setResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  if (!open) return null;

  const isAllStream =
    state.ui.activeTab === 'cards' && !state.ui.desktopLibrariesView && state.ui.desktopStreamAll;
  const isInbox =
    state.ui.activeTab === 'cards' &&
    !state.ui.desktopLibrariesView &&
    !state.ui.desktopStreamAll &&
    view.currentVaultId === UNCATEGORIZED_LIB_ID;
  const isLibrariesPage = state.ui.desktopLibrariesView;
  const isMePage = state.ui.activeTab === 'me' && !state.ui.desktopLibrariesView;

  return (
    <aside
      aria-label="工作台侧边栏"
      data-desktop-sidebar="true"
      style={{ width }}
      className={cn(
        'relative flex shrink-0 flex-col border-r border-line bg-paper-deep/90 select-none',
        resizing ? 'transition-none' : 'transition-[width] duration-150 ease-out',
      )}
    >
      {/* 右侧可拖拽调宽手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整侧边栏宽度"
        onPointerDown={onResizeDown}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        onPointerCancel={onResizeEnd}
        onDoubleClick={() => setWidth(SIDEBAR_DEFAULT_W)}
        title="拖动调整侧栏宽度（双击恢复默认）"
        className={cn(
          'group absolute inset-y-0 -right-[3px] z-30 w-[6px] cursor-col-resize',
          resizing && 'bg-accent-500/30',
        )}
      >
        <span
          className={cn(
            'pointer-events-none absolute inset-y-0 left-[2px] w-[2px] transition-colors',
            resizing ? 'bg-accent-500' : 'bg-transparent group-hover:bg-accent-400/70',
          )}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4 pt-3">
        {/* 核心浏览导航 */}
        <nav aria-label="浏览" className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={actions.openAllStream}
            aria-current={isAllStream ? 'page' : undefined}
            className={cn(
              'press flex h-[30px] items-center gap-2 rounded-md px-2 text-left text-[12.5px] transition-colors',
              isAllStream
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
            )}
          >
            <Icon
              name="stream"
              className={cn('h-3.5 w-3.5 shrink-0', isAllStream ? 'text-ink-800' : 'text-ink-400')}
            />
            <span className="min-w-0 flex-1 truncate">全部笔记</span>
            <span className="font-mono text-[11px] tabular-nums text-ink-400">{totalCards}</span>
          </button>

          <button
            type="button"
            onClick={() => actions.openVaultCards(UNCATEGORIZED_LIB_ID)}
            aria-current={isInbox ? 'page' : undefined}
            className={cn(
              'press flex h-[30px] items-center gap-2 rounded-md px-2 text-left text-[12.5px] transition-colors',
              isInbox
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
            )}
          >
            <Icon
              name="inbox"
              className={cn('h-3.5 w-3.5 shrink-0', isInbox ? 'text-amber-700' : 'text-ink-400')}
            />
            <span className="min-w-0 flex-1 truncate">待归库</span>
            {view.inboxCount > 0 ? (
              <span className="rounded-[4px] bg-amber-50 px-1.5 py-[1px] font-mono text-[10.5px] font-semibold tabular-nums text-amber-800 ring-1 ring-amber-200/70">
                {view.inboxCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={actions.openLibrariesOverview}
            aria-current={isLibrariesPage ? 'page' : undefined}
            className={cn(
              'press flex h-[30px] items-center gap-2 rounded-md px-2 text-left text-[12.5px] transition-colors',
              isLibrariesPage
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
            )}
          >
            <Icon
              name="library"
              className={cn('h-3.5 w-3.5 shrink-0', isLibrariesPage ? 'text-ink-800' : 'text-ink-400')}
            />
            <span className="min-w-0 flex-1 truncate">知识库</span>
            <span className="font-mono text-[11px] tabular-nums text-ink-400">
              {view.userLibraries.length}
            </span>
          </button>
        </nav>

        {/* 主库树 */}
        <div className="mb-1.5 mt-4 flex items-center justify-between px-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-400">
            主库
          </span>
          <button
            type="button"
            onClick={() => actions.openNewLibrarySheet(false)}
            title="新建主库"
            className="press inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[11px] font-medium text-ink-400 transition-colors hover:bg-black/[0.06] hover:text-ink-800"
          >
            <Icon name="plus" className="h-3 w-3" />
            <span>新建</span>
          </button>
        </div>

        <div className="flex flex-col gap-0.5">
          {view.userLibraries.map((lib) => {
            const expanded = expandedIds.includes(lib.id);
            const libCards = selectLibraryCardCount(state.db, lib.id);
            const libFolders = selectLibraryFolders(state.db, lib.id);
            const libViews = selectLibraryViews(state.db, lib.id);
            const isActiveLib =
              !isAllStream && !isLibrariesPage && !isMePage && view.currentVaultId === lib.id;
            const isAllInLib =
              isActiveLib &&
              state.ui.activeTab === 'cards' &&
              !state.ui.isViewCanvasOpen &&
              !view.currentFolderId;
            const isRenaming = renamingId === lib.id;

            return (
              <div key={lib.id} className="flex flex-col">
                <div
                  onContextMenu={(e) => openLibraryContextMenu(e, lib)}
                  className={cn(
                    'group flex h-[29px] items-center gap-0.5 rounded-md pr-1 transition-colors',
                    isActiveLib ? 'bg-black/[0.055]' : 'hover:bg-black/[0.04]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => toggleExpand(lib.id)}
                    aria-label={`${expanded ? '收起' : '展开'}「${lib.title}」`}
                    aria-expanded={expanded}
                    className="grid h-6 w-5 shrink-0 place-items-center rounded text-ink-400 hover:text-ink-700"
                  >
                    <Icon
                      name="chevronRight"
                      className={cn(
                        'h-3 w-3 transition-transform duration-150',
                        expanded && 'rotate-90',
                      )}
                      strokeWidth={2.2}
                    />
                  </button>

                  {isRenaming ? (
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => commitRename(lib)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          commitRename(lib);
                        } else if (e.key === 'Escape') {
                          setRenamingId(null);
                          setRenameDraft('');
                        }
                      }}
                      aria-label={`重命名主库「${lib.title}」`}
                      className="h-6 min-w-0 flex-1 rounded border border-accent-400 bg-surface px-1.5 text-[12.5px] font-medium text-ink-950 outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => actions.openVaultCards(lib.id)}
                      onDoubleClick={() => {
                        setRenamingId(lib.id);
                        setRenameDraft(lib.title);
                      }}
                      title={`${lib.title}（右键管理 / 双击重命名）`}
                      className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
                    >
                      <span className="shrink-0 text-[13px] leading-none" aria-hidden="true">
                        {lib.icon}
                      </span>
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate text-[12.5px]',
                          isActiveLib
                            ? 'font-semibold text-ink-950'
                            : 'text-ink-700 group-hover:text-ink-950',
                        )}
                      >
                        {lib.title}
                      </span>
                    </button>
                  )}

                  {!isRenaming ? (
                    <div className="flex shrink-0 items-center">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (view.currentVaultId !== lib.id) actions.selectVault(lib.id);
                          actions.openNewViewSheet();
                        }}
                        aria-label={`在「${lib.title}」新建视图`}
                        title="在此主库新建视图"
                        className="hidden h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900 group-hover:grid"
                      >
                        <Icon name="plus" className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => openLibraryContextMenu(e, lib)}
                        aria-label={`管理主库「${lib.title}」`}
                        title="管理主库"
                        className="hidden h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900 group-hover:grid"
                      >
                        <Icon name="more" className="h-3 w-3" />
                      </button>
                      <span className="px-1 font-mono text-[11px] tabular-nums text-ink-400 group-hover:hidden">
                        {libCards}
                      </span>
                    </div>
                  ) : null}
                </div>

                {expanded ? (
                  <div className="my-0.5 ml-[14px] flex flex-col gap-0.5 border-l border-line pl-2">
                    <button
                      type="button"
                      onClick={() => actions.openVaultCards(lib.id)}
                      className={cn(
                        'press flex h-[26px] items-center gap-1.5 rounded-md px-2 text-left text-[12px] transition-colors',
                        isAllInLib
                          ? 'bg-accent-50 font-semibold text-accent-700'
                          : 'text-ink-500 hover:bg-black/[0.045] hover:text-ink-800',
                      )}
                    >
                      <Icon
                        name="cards"
                        className={cn('h-3.5 w-3.5 shrink-0', isAllInLib ? 'text-accent-600' : 'text-ink-400')}
                      />
                      <span className="min-w-0 flex-1 truncate">全部卡片</span>
                      <span className="font-mono text-[10.5px] tabular-nums opacity-75">{libCards}</span>
                    </button>

                    {libFolders.map((folder) => {
                      const folderActive =
                        isActiveLib &&
                        state.ui.activeTab === 'cards' &&
                        view.currentFolderId === folder.id;
                      const fCount = selectFolderCardCount(state.db, lib.id, folder.id);
                      return (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => {
                            if (view.currentVaultId !== lib.id) actions.selectVault(lib.id);
                            actions.selectFolder(folder.id);
                          }}
                          className={cn(
                            'press flex h-[26px] items-center gap-1.5 rounded-md px-2 text-left text-[12px] transition-colors',
                            folderActive
                              ? 'bg-accent-50 font-semibold text-accent-700'
                              : 'text-ink-500 hover:bg-black/[0.045] hover:text-ink-800',
                          )}
                        >
                          <Icon
                            name="folder"
                            className={cn('h-3.5 w-3.5 shrink-0', folderActive ? 'text-accent-600' : 'text-ink-400')}
                          />
                          <span className="min-w-0 flex-1 truncate">{folder.title}</span>
                          <span className="font-mono text-[10.5px] tabular-nums opacity-75">{fCount}</span>
                        </button>
                      );
                    })}

                    {libViews.map((entry) => {
                      const viewActive =
                        state.ui.activeTab === 'views' &&
                        state.ui.isViewCanvasOpen &&
                        view.currentViewId === entry.id;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => actions.openView(entry.id)}
                          data-sidebar-view={entry.id}
                          className={cn(
                            'press flex h-[26px] items-center gap-1.5 rounded-md px-2 text-left text-[12px] transition-colors',
                            viewActive
                              ? 'bg-accent-50 font-semibold text-accent-700'
                              : 'text-ink-500 hover:bg-black/[0.045] hover:text-ink-800',
                          )}
                        >
                          <ViewIcon
                            viewType={entry.viewType}
                            className={cn(
                              'h-3.5 w-3.5 shrink-0',
                              viewActive
                                ? 'text-accent-600'
                                : entry.viewType === 'pdf'
                                  ? 'text-rose-500'
                                  : 'text-ink-400',
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                          <span
                            className={cn(
                              'shrink-0 text-[10px]',
                              viewActive ? 'text-accent-600' : 'text-ink-400',
                            )}
                          >
                            {VIEW_TYPE_LABELS[entry.viewType]}
                          </span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => {
                        if (view.currentVaultId !== lib.id) actions.selectVault(lib.id);
                        actions.openNewViewSheet();
                      }}
                      className="press mt-0.5 flex h-[24px] items-center gap-1.5 rounded-md px-2 text-left text-[11.5px] text-ink-400 transition-colors hover:bg-black/[0.04] hover:text-ink-700"
                    >
                      <Icon name="plus" className="h-3 w-3 shrink-0" />
                      <span>新建视图</span>
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {/* 侧栏底栏：标签管理 / 每日复盘 / 导入导出 */}
      <div className="flex shrink-0 flex-col gap-0.5 border-t border-line-soft px-2.5 py-2">
        <button
          type="button"
          onClick={actions.openTagManager}
          className="press flex h-[28px] items-center gap-2 rounded-md px-2 text-left text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.045] hover:text-ink-900"
        >
          <Icon name="tag" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1 truncate">标签管理</span>
          {tagCount > 0 ? (
            <span className="font-mono text-[11px] tabular-nums text-ink-400">{tagCount}</span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => actions.setActiveTab('me')}
          aria-current={isMePage ? 'page' : undefined}
          className={cn(
            'press flex h-[28px] items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
            isMePage
              ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
              : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
          )}
        >
          <Icon
            name="calendar"
            className={cn('h-3.5 w-3.5 shrink-0', isMePage ? 'text-ink-800' : 'text-ink-400')}
          />
          <span className="min-w-0 flex-1 truncate">每日复盘</span>
          {todayCount > 0 ? (
            <span className="font-mono text-[11px] tabular-nums text-jade-700">+{todayCount}</span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => actions.openShare({})}
          className="press flex h-[28px] items-center gap-2 rounded-md px-2 text-left text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.045] hover:text-ink-900"
        >
          <Icon name="share" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1 truncate">导入 / 导出</span>
        </button>
      </div>

      {/* 主库桌面右键菜单 */}
      {ctxMenu
        ? createPortal(
            <div
              ref={ctxMenuRef}
              role="menu"
              aria-label={`管理主库「${ctxMenu.library.title}」`}
              style={{ left: ctxMenu.x, top: ctxMenu.y }}
              className="animate-pop-in fixed z-[100] w-48 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const lib = ctxMenu.library;
                  setCtxMenu(null);
                  actions.selectVault(lib.id);
                  actions.openNewViewSheet();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="plus" className="h-3.5 w-3.5 text-ink-400" />
                <span>新建空间视图…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const lib = ctxMenu.library;
                  setCtxMenu(null);
                  actions.selectVault(lib.id);
                  actions.openFolderManager(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="folder" className="h-3.5 w-3.5 text-ink-400" />
                <span>管理文件夹…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const lib = ctxMenu.library;
                  setCtxMenu(null);
                  setRenamingId(lib.id);
                  setRenameDraft(lib.title);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                <span>重命名主库</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const lib = ctxMenu.library;
                  setCtxMenu(null);
                  actions.openShare({ libraryId: lib.id });
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="share" className="h-3.5 w-3.5 text-ink-400" />
                <span>导出此主库…</span>
              </button>
              <div className="my-1 h-px bg-line-soft" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const lib = ctxMenu.library;
                  if (confirmDeleteId !== lib.id) {
                    setConfirmDeleteId(lib.id);
                    return;
                  }
                  setCtxMenu(null);
                  setConfirmDeleteId(null);
                  actions.deleteLibrary(lib.id);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
              >
                <Icon name="trash" className="h-3.5 w-3.5" />
                <span>{confirmDeleteId === ctxMenu.library.id ? '再点一次确认删除' : '删除主库'}</span>
              </button>
            </div>,
            document.body,
          )
        : null}
    </aside>
  );
}
