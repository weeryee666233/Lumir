/**
 * 桌面工作台左侧主库树侧边栏（Obsidian 风格多层嵌套树 · 默认 248px，支持拖拽调宽 210–340px，Ctrl+\ / ⌘\ 折叠）：
 * - 核心导航：全部笔记 / 待归库
 * - 主库多层树：每个主库内支持无限多层嵌套文件夹，文件夹同时收纳卡片流与空间视图（白板 / 导图 / 看板 / PDF）
 *   - 顶部轻量工具：树内快速过滤 / 一键折叠展开 / 新建主库
 *   - 语义微色区分 4 种空间视图，文件夹在上、视图在下，每层带垂直引导线
 *   - 支持原生拖拽把文件夹或视图拖入任意目录 / 移回主库根，支持双击行内重命名、行内新建子文件夹与完整右键菜单
 * - 底部安静工具区：已启用扩展模块 / 知识图谱 / 每日复盘 / 回收站 / 导入导出
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { ViewIcon } from '@/components/views/ViewIcon';
import { cn } from '@/components/ui';
import {
  selectCard,
  selectCardsInFolder,
  selectFolderCardCount,
  selectFolderDescendantIds,
  selectFolderPath,
  selectLibraryCardCount,
  selectLibraryFolderTree,
  selectLibraryFolders,
  selectLibraryViews,
  selectTodayCount,
  selectUnfiledCards,
  selectViewCardCount,
  selectVisibleCards,
} from '@/domain/selectors';
import {
  UNCATEGORIZED_LIB_ID,
  VIEW_TYPE_LABELS,
  cardLabel,
  isInteractiveCard,
  type Card,
  type Library,
  type LibraryFolder,
  type ViewType,
  type WorkspaceView,
} from '@/domain/types';
import { getActiveSidebarModules } from '@/modules/registry';
import { modShortcut } from '@/lib/platform';
import { loadChatThreads } from '@/ai';
import { AI_THREADS_SYNC_EVENT } from '@/app/events';

const SIDEBAR_MIN_W = 200;
const SIDEBAR_MAX_W = 320;
const SIDEBAR_DEFAULT_W = 236;
const EXPANDED_STORAGE_KEY = 'lumir_sidebar_tree_expanded_v1';
const SIDEBAR_CARD_PAGE_LIMIT = 50;

function sortSidebarCards(cards: readonly Card[]): Card[] {
  return [...cards].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt));
    if (pinDiff !== 0) return pinDiff;
    if (a.pinnedAt && b.pinnedAt && b.pinnedAt !== a.pinnedAt) return b.pinnedAt - a.pinnedAt;
    return b.updatedAt - a.updatedAt;
  });
}

const VIEW_ICON_TONE: Record<ViewType, string> = {
  board: 'text-accent-600',
  mindmap: 'text-jade-600',
  kanban: 'text-amber-600',
  pdf: 'text-rose-500',
};

type ContextMenuState =
  | { kind: 'library'; library: Library; x: number; y: number }
  | { kind: 'libraryCreate'; library: Library; x: number; y: number }
  | { kind: 'folder'; library: Library; folder: LibraryFolder; x: number; y: number }
  | { kind: 'view'; library: Library; view: WorkspaceView; x: number; y: number }
  | { kind: 'card'; library: Library; card: Card; x: number; y: number };

type DragPayload =
  | { kind: 'folder'; libraryId: string; folderId: string }
  | { kind: 'view'; libraryId: string; viewId: string }
  | { kind: 'card'; libraryId: string; cardId: string };

type DropTarget =
  | { kind: 'library'; libraryId: string }
  | { kind: 'folder'; libraryId: string; folderId: string };

interface InlineCreateFolderState {
  libraryId: string;
  parentId: string | null;
}

type InlineRenameState =
  | { kind: 'library'; id: string; title: string }
  | { kind: 'folder'; libraryId: string; id: string; title: string }
  | { kind: 'view'; id: string; title: string };

interface PersistedExpanded {
  libs: string[];
  folders: string[];
}

function loadExpandedState(defaultLibs: string[]): PersistedExpanded {
  try {
    const raw = window.localStorage.getItem(EXPANDED_STORAGE_KEY);
    if (!raw) return { libs: defaultLibs, folders: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedExpanded>;
    return {
      libs: Array.isArray(parsed.libs) ? parsed.libs.filter((x): x is string => typeof x === 'string') : defaultLibs,
      folders: Array.isArray(parsed.folders) ? parsed.folders.filter((x): x is string => typeof x === 'string') : [],
    };
  } catch {
    return { libs: defaultLibs, folders: [] };
  }
}

export function DesktopSidebar() {
  const { state, actions, view } = useApp();
  const open = state.ui.desktopSidebarOpen;

  const [width, setWidth] = useState(SIDEBAR_DEFAULT_W);
  const [resizing, setResizing] = useState(false);
  const resizeRef = useRef<{ startX: number; startW: number; pointerId: number } | null>(null);

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [ctxMovePickerOpen, setCtxMovePickerOpen] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<InlineRenameState | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [creatingFolder, setCreatingFolder] = useState<InlineCreateFolderState | null>(null);
  const [newFolderDraft, setNewFolderDraft] = useState('');

  // 树内快速过滤（类 Obsidian / VS Code 侧栏搜索）
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  // 单个目录超过 50 篇笔记时按需展开全部，兼顾大库流畅度
  const [expandedCardBuckets, setExpandedCardBuckets] = useState<ReadonlySet<string>>(() => new Set());

  // 原生拖拽移动文件夹 / 视图
  const [dragItem, setDragItem] = useState<DragPayload | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  const todayCount = useMemo(() => selectTodayCount(state.db), [state.db]);
  const totalCards = useMemo(() => selectVisibleCards(state.db).length, [state.db]);
  const [aiThreadCount, setAiThreadCount] = useState<number>(() => loadChatThreads().length);

  useEffect(() => {
    const sync = () => setAiThreadCount(loadChatThreads().length);
    window.addEventListener(AI_THREADS_SYNC_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(AI_THREADS_SYNC_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const activeSidebarModules = useMemo(
    () => getActiveSidebarModules(state.db.prefs),
    [state.db.prefs],
  );

  // 展开态持久化（主库 + 文件夹）
  const [expanded, setExpanded] = useState<PersistedExpanded>(() =>
    loadExpandedState(view.userLibraries.slice(0, 2).map((l) => l.id)),
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(expanded));
    } catch {
      // 隐私模式或存储受限时静默忽略
    }
  }, [expanded]);

  // 自动展开当前激活的主库，以及当前选中文件夹 / 当前打开视图 / 当前打开笔记的全部祖先文件夹
  const activeViewObj = useMemo(
    () => (view.currentViewId ? state.db.views.find((v) => v.id === view.currentViewId) : undefined),
    [state.db.views, view.currentViewId],
  );
  const activeDocCard = useMemo(() => {
    const docId = state.ui.route.kind === 'doc' ? state.ui.route.cardId : state.ui.editorCardId;
    if (!docId) return undefined;
    const hit = selectCard(state.db, docId);
    return hit && hit.triageStatus !== 'trashed' ? hit : undefined;
  }, [state.db, state.ui.editorCardId, state.ui.route]);

  // 当前侧栏聚焦的文件夹（若已被删或不存在则安全回落 null）
  const focusedTarget = useMemo(() => {
    const raw = state.ui.focusedFolder;
    if (!raw) return null;
    const lib = view.userLibraries.find((l) => l.id === raw.libraryId);
    const folder = lib?.folders?.find((f) => f.id === raw.folderId);
    if (!lib || !folder) return null;
    const path = selectFolderPath(state.db, lib.id, folder.id);
    return { library: lib, folder, path };
  }, [state.ui.focusedFolder, state.db, view.userLibraries]);

  // 聚焦对象失效时静默清理
  useEffect(() => {
    if (state.ui.focusedFolder && !focusedTarget) {
      actions.clearFocusedFolder();
    }
  }, [state.ui.focusedFolder, focusedTarget, actions]);

  useEffect(() => {
    const inDocRoute = state.ui.route.kind === 'doc' && Boolean(activeDocCard);
    const targetLibId = inDocRoute
      ? activeDocCard!.libraryId
      : state.ui.activeTab === 'views' && state.ui.isViewCanvasOpen && activeViewObj
        ? activeViewObj.libraryId
        : view.currentVaultId;
    const targetFolderId = inDocRoute
      ? (activeDocCard!.folderId ?? null)
      : state.ui.activeTab === 'views' && state.ui.isViewCanvasOpen && activeViewObj
        ? (activeViewObj.folderId ?? null)
        : view.currentFolderId;

    if (!targetLibId || targetLibId === UNCATEGORIZED_LIB_ID) return;
    const ancestorIds = targetFolderId
      ? selectFolderPath(state.db, targetLibId, targetFolderId).map((f) => f.id)
      : [];

    setExpanded((prev) => {
      const hasLib = prev.libs.includes(targetLibId);
      const missingFolders = ancestorIds.filter((id) => !prev.folders.includes(id));
      if (hasLib && missingFolders.length === 0) return prev;
      return {
        libs: hasLib ? prev.libs : [...prev.libs, targetLibId],
        folders: missingFolders.length > 0 ? [...prev.folders, ...missingFolders] : prev.folders,
      };
    });
  }, [
    state.db,
    state.ui.activeTab,
    state.ui.isViewCanvasOpen,
    state.ui.route.kind,
    view.currentVaultId,
    view.currentFolderId,
    activeViewObj,
    activeDocCard,
  ]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = (event: Event) => {
      if (ctxMenuRef.current && event.target instanceof Node && ctxMenuRef.current.contains(event.target)) {
        return;
      }
      setCtxMenu(null);
      setCtxMovePickerOpen(false);
      setConfirmDeleteKey(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCtxMenu(null);
        setCtxMovePickerOpen(false);
        setConfirmDeleteKey(null);
      }
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  useEffect(() => {
    if (filterOpen) {
      window.requestAnimationFrame(() => filterInputRef.current?.focus());
    }
  }, [filterOpen]);

  const toggleExpandLib = (libId: string) => {
    setExpanded((prev) => ({
      ...prev,
      libs: prev.libs.includes(libId) ? prev.libs.filter((id) => id !== libId) : [...prev.libs, libId],
    }));
  };

  const toggleExpandFolder = (folderId: string) => {
    setExpanded((prev) => ({
      ...prev,
      folders: prev.folders.includes(folderId)
        ? prev.folders.filter((id) => id !== folderId)
        : [...prev.folders, folderId],
    }));
  };

  const ensureExpanded = (libId: string, folderId?: string | null) => {
    setExpanded((prev) => {
      const libs = prev.libs.includes(libId) ? prev.libs : [...prev.libs, libId];
      const folders =
        folderId && !prev.folders.includes(folderId) ? [...prev.folders, folderId] : prev.folders;
      return libs === prev.libs && folders === prev.folders ? prev : { libs, folders };
    });
  };

  const anyExpanded = focusedTarget
    ? expanded.folders.some((id) =>
        selectFolderDescendantIds(state.db, focusedTarget.library.id, focusedTarget.folder.id).has(id),
      )
    : expanded.libs.length > 0 || expanded.folders.length > 0;
  const toggleCollapseAll = () => {
    if (focusedTarget) {
      const descIds = [...selectFolderDescendantIds(state.db, focusedTarget.library.id, focusedTarget.folder.id)];
      if (anyExpanded) {
        const descSet = new Set(descIds);
        setExpanded((prev) => ({
          ...prev,
          folders: prev.folders.filter((id) => !descSet.has(id)),
        }));
      } else {
        setExpanded((prev) => ({
          ...prev,
          folders: Array.from(new Set([...prev.folders, ...descIds])),
        }));
      }
      return;
    }
    if (anyExpanded) {
      setExpanded({ libs: [], folders: [] });
    } else {
      const allLibIds = view.userLibraries.map((l) => l.id);
      const allFolderIds = view.userLibraries.flatMap((l) => (l.folders ?? []).map((f) => f.id));
      setExpanded({ libs: allLibIds, folders: allFolderIds });
    }
  };

  const openContextMenu = (event: ReactMouseEvent, menu: ContextMenuState) => {
    event.preventDefault();
    event.stopPropagation();
    const x = Math.min(event.clientX, window.innerWidth - 220);
    const y = Math.min(event.clientY, window.innerHeight - 280);
    setConfirmDeleteKey(null);
    setCtxMovePickerOpen(false);
    setCtxMenu({ ...menu, x: Math.max(8, x), y: Math.max(8, y) });
  };

  const startInlineRename = (target: InlineRenameState) => {
    setCtxMenu(null);
    setRenaming(target);
    setRenameDraft(target.title);
  };

  const commitInlineRename = () => {
    const target = renaming;
    if (!target) return;
    const trimmed = renameDraft.trim();
    setRenaming(null);
    setRenameDraft('');
    if (!trimmed || trimmed === target.title) return;
    if (target.kind === 'library') {
      actions.renameLibrary(target.id, trimmed);
    } else if (target.kind === 'folder') {
      actions.renameFolder(target.id, trimmed, target.libraryId);
    } else {
      actions.renameView(target.id, trimmed);
    }
  };

  const startInlineCreateFolder = (libraryId: string, parentId: string | null) => {
    setCtxMenu(null);
    ensureExpanded(libraryId, parentId);
    setCreatingFolder({ libraryId, parentId });
    setNewFolderDraft('');
  };

  const commitInlineCreateFolder = () => {
    const target = creatingFolder;
    if (!target) return;
    const trimmed = newFolderDraft.trim();
    setCreatingFolder(null);
    setNewFolderDraft('');
    if (!trimmed) return;
    const newId = actions.createFolder(trimmed, {
      libraryId: target.libraryId,
      parentId: target.parentId,
      silentNavigate: true,
    });
    if (newId) {
      ensureExpanded(target.libraryId, target.parentId);
    }
  };

  // --- 拖拽校验与落盘 ---
  const canDropOn = (payload: DragPayload | null, target: DropTarget): boolean => {
    if (!payload) return false;
    if (payload.kind === 'folder') {
      // 文件夹只允许在同一个主库内调整层级
      if (payload.libraryId !== target.libraryId) return false;
      if (target.kind === 'library') return true;
      if (target.folderId === payload.folderId) return false;
      const descendants = selectFolderDescendantIds(state.db, payload.libraryId, payload.folderId);
      return !descendants.has(target.folderId);
    }
    // 视图可拖进任意非系统主库的根目录或任意文件夹（支持跨主库）
    return target.libraryId !== UNCATEGORIZED_LIB_ID;
  };

  const handleDrop = (event: ReactDragEvent, target: DropTarget) => {
    event.preventDefault();
    event.stopPropagation();
    const payload = dragItem;
    setDragItem(null);
    setDropTarget(null);
    if (!payload || !canDropOn(payload, target)) return;

    if (payload.kind === 'folder') {
      const nextParentId = target.kind === 'folder' ? target.folderId : null;
      actions.moveFolder(payload.libraryId, payload.folderId, nextParentId);
      ensureExpanded(target.libraryId, nextParentId);
    } else if (payload.kind === 'card') {
      const nextFolderId = target.kind === 'folder' ? target.folderId : null;
      actions.moveCardToLibrary(payload.cardId, target.libraryId, nextFolderId);
      ensureExpanded(target.libraryId, nextFolderId);
    } else {
      const nextFolderId = target.kind === 'folder' ? target.folderId : null;
      actions.moveViewToFolder(payload.viewId, nextFolderId, target.libraryId);
      ensureExpanded(target.libraryId, nextFolderId);
    }
  };

  // --- 侧栏拖拽调宽 ---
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

  const normalizedFilter = filterQuery.trim().toLowerCase();

  if (!open) return null;

  const route = state.ui.route;
  const activeModuleId = route.kind === 'module' ? route.moduleId : null;
  const isStartPage = route.kind === 'start';
  const isAllStream = route.kind === 'all';
  const isInbox = route.kind === 'inbox';
  const isAiPage = route.kind === 'ai';
  const isGraphPage = route.kind === 'graph';
  const isMePage = route.kind === 'review';
  const showAiEntry = state.db.prefs.showAiInSidebar !== false;
  const reviewEnabled = state.db.prefs.enableDailyReview === true;
  const graphEnabled = state.db.prefs.enableGraphView === true;
  const hasExtensions = reviewEnabled || graphEnabled || activeSidebarModules.length > 0;

  // --- 单库子树渲染器（支持无限多层文件夹 + 视图挂载 + 过滤高亮 + 聚焦单文件夹根） ---
  const renderLibrarySubtree = (
    lib: Library,
    isActiveLib: boolean,
    focusRootFolderId: string | null = null,
  ) => {
    const allFolders = selectLibraryFolders(state.db, lib.id);
    const allViews = selectLibraryViews(state.db, lib.id);
    const folderIds = new Set(allFolders.map((f) => f.id));

    const childFoldersByParent = new Map<string | null, LibraryFolder[]>();
    for (const folder of allFolders) {
      const parentKey =
        folder.parentId && folderIds.has(folder.parentId) && folder.parentId !== folder.id
          ? folder.parentId
          : null;
      const list = childFoldersByParent.get(parentKey);
      if (list) list.push(folder);
      else childFoldersByParent.set(parentKey, [folder]);
    }

    const viewsByFolder = new Map<string | null, WorkspaceView[]>();
    for (const entry of allViews) {
      const folderKey = entry.folderId && folderIds.has(entry.folderId) ? entry.folderId : null;
      const list = viewsByFolder.get(folderKey);
      if (list) list.push(entry);
      else viewsByFolder.set(folderKey, [entry]);
    }

    const cardsByFolder = new Map<string | null, Card[]>();
    cardsByFolder.set(null, sortSidebarCards(selectUnfiledCards(state.db, lib.id)));
    for (const folder of allFolders) {
      cardsByFolder.set(
        folder.id,
        sortSidebarCards(selectCardsInFolder(state.db, lib.id, folder.id, { includeDescendants: false })),
      );
    }

    // 过滤模式：预先算好哪些文件夹子树、视图与笔记命中（避免无关分支干扰）
    const libTitleMatches =
      !focusRootFolderId && (!normalizedFilter || lib.title.toLowerCase().includes(normalizedFilter));
    const visibleFolderSet = new Set<string>();
    const visibleViewSet = new Set<string>();
    const visibleCardSet = new Set<string>();

    if (normalizedFilter) {
      const checkView = (v: WorkspaceView) =>
        libTitleMatches ||
        v.title.toLowerCase().includes(normalizedFilter) ||
        VIEW_TYPE_LABELS[v.viewType].toLowerCase().includes(normalizedFilter);
      const checkCard = (c: Card) =>
        libTitleMatches || cardLabel(c).toLowerCase().includes(normalizedFilter);

      const walkMatch = (parentKey: string | null, ancestorMatched: boolean): boolean => {
        let anyHit = false;
        for (const folder of childFoldersByParent.get(parentKey) ?? []) {
          const selfMatch = ancestorMatched || folder.title.toLowerCase().includes(normalizedFilter);
          const childHit = walkMatch(folder.id, selfMatch);
          if (selfMatch || childHit) {
            visibleFolderSet.add(folder.id);
            anyHit = true;
          }
        }
        for (const entry of viewsByFolder.get(parentKey) ?? []) {
          if (ancestorMatched || checkView(entry)) {
            visibleViewSet.add(entry.id);
            anyHit = true;
          }
        }
        for (const entry of cardsByFolder.get(parentKey) ?? []) {
          if (ancestorMatched || checkCard(entry)) {
            visibleCardSet.add(entry.id);
            anyHit = true;
          }
        }
        return anyHit;
      };
      walkMatch(focusRootFolderId, libTitleMatches);
    }

    const renderInlineCreateInput = (parentId: string | null) => {
      if (!creatingFolder || creatingFolder.libraryId !== lib.id || creatingFolder.parentId !== parentId) {
        return null;
      }
      return (
        <div className="flex h-[26px] items-center gap-1.5 rounded-md bg-surface px-1.5 ring-1 ring-accent-400">
          <Icon name="folder" className="h-3.5 w-3.5 shrink-0 text-accent-500" />
          <input
            autoFocus
            value={newFolderDraft}
            onChange={(e) => setNewFolderDraft(e.target.value)}
            onBlur={commitInlineCreateFolder}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitInlineCreateFolder();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setCreatingFolder(null);
                setNewFolderDraft('');
              }
            }}
            placeholder={parentId ? '输入子文件夹名称…' : '输入文件夹名称…'}
            aria-label="新建文件夹名称"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-ink-900 outline-none placeholder:text-ink-400"
          />
        </div>
      );
    };

    const renderViewRow = (entry: WorkspaceView) => {
      if (normalizedFilter && !visibleViewSet.has(entry.id)) return null;
      const viewActive = route.kind === 'view' && route.viewId === entry.id;
      const isRenamingView = renaming?.kind === 'view' && renaming.id === entry.id;
      const cardCount = selectViewCardCount(state.db, entry.id);

      return (
        <div
          key={entry.id}
          draggable={!isRenamingView}
          onDragStart={(e) => {
            e.stopPropagation();
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', entry.id);
            setDragItem({ kind: 'view', libraryId: lib.id, viewId: entry.id });
          }}
          onDragEnd={() => {
            setDragItem(null);
            setDropTarget(null);
          }}
          onContextMenu={(e) => openContextMenu(e, { kind: 'view', library: lib, view: entry, x: 0, y: 0 })}
          className={cn(
            'group/view flex h-[26px] items-center gap-1 rounded-md pr-1 pl-[18px] transition-colors',
            viewActive
              ? 'bg-accent-50 font-semibold text-accent-700'
              : 'text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
            dragItem?.kind === 'view' && dragItem.viewId === entry.id && 'opacity-45',
          )}
        >
          {isRenamingView ? (
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={commitInlineRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commitInlineRename();
                } else if (e.key === 'Escape') {
                  setRenaming(null);
                  setRenameDraft('');
                }
              }}
              aria-label={`重命名视图「${entry.title}」`}
              className="h-5 min-w-0 flex-1 rounded border border-accent-400 bg-surface px-1.5 text-[12px] font-medium text-ink-950 outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => actions.openView(entry.id)}
              onDoubleClick={() => startInlineRename({ kind: 'view', id: entry.id, title: entry.title })}
              data-sidebar-view={entry.id}
              title={`${entry.title}（${VIEW_TYPE_LABELS[entry.viewType]} · 拖动可移入文件夹，右键管理）`}
              className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[12px]"
            >
              <ViewIcon
                viewType={entry.viewType}
                className={cn(
                  'h-3.5 w-3.5 shrink-0',
                  viewActive ? 'text-accent-600' : VIEW_ICON_TONE[entry.viewType],
                )}
              />
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
            </button>
          )}

          {!isRenamingView ? (
            <div className="flex shrink-0 items-center">
              <button
                type="button"
                onClick={(e) => openContextMenu(e, { kind: 'view', library: lib, view: entry, x: 0, y: 0 })}
                aria-label={`管理视图「${entry.title}」`}
                title="管理视图"
                className="hidden h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900 group-hover/view:grid"
              >
                <Icon name="more" className="h-3 w-3" />
              </button>
              {cardCount > 0 ? (
                <span className="px-1 font-mono text-[10px] tabular-nums text-ink-400/80 group-hover/view:hidden">
                  {cardCount}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      );
    };

    const renderCardRow = (entry: Card) => {
      if (normalizedFilter && !visibleCardSet.has(entry.id)) return null;
      const cardActive =
        (route.kind === 'doc' && route.cardId === entry.id) ||
        state.ui.editorCardId === entry.id;
      const label = cardLabel(entry);
      const isWidget = isInteractiveCard(entry);
      const isPinned = Boolean(entry.pinnedAt);

      return (
        <div
          key={entry.id}
          draggable
          onDragStart={(e) => {
            e.stopPropagation();
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', entry.id);
            setDragItem({ kind: 'card', libraryId: lib.id, cardId: entry.id });
          }}
          onDragEnd={() => {
            setDragItem(null);
            setDropTarget(null);
          }}
          onContextMenu={(e) => openContextMenu(e, { kind: 'card', library: lib, card: entry, x: 0, y: 0 })}
          className={cn(
            'group/card flex h-[26px] items-center gap-1 rounded-md pr-1 pl-[18px] transition-colors',
            cardActive
              ? 'bg-accent-50 font-semibold text-accent-700'
              : 'text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
            dragItem?.kind === 'card' && dragItem.cardId === entry.id && 'opacity-45',
          )}
        >
          <button
            type="button"
            onClick={(e) => actions.openEditor(entry.id, e.altKey ? 'peek' : 'full')}
            data-sidebar-card={entry.id}
            title={`${label}（点击打开 · Alt+点击侧栏预览 · 拖动可移入文件夹）`}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[12px]"
          >
            <Icon
              name={isWidget ? 'sparkles' : 'file'}
              className={cn(
                'h-3.5 w-3.5 shrink-0',
                cardActive
                  ? 'text-accent-600'
                  : isWidget
                    ? 'text-violet-500'
                    : 'text-ink-400',
              )}
            />
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </button>

          <div className="flex shrink-0 items-center">
            {isPinned ? (
              <Icon
                name="pin"
                className="h-2.5 w-2.5 shrink-0 text-amber-500 group-hover/card:hidden"
              />
            ) : null}
            <button
              type="button"
              onClick={(e) => openContextMenu(e, { kind: 'card', library: lib, card: entry, x: 0, y: 0 })}
              aria-label={`管理笔记「${label}」`}
              title="笔记菜单"
              className="hidden h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900 group-hover/card:grid"
            >
              <Icon name="more" className="h-3 w-3" />
            </button>
          </div>
        </div>
      );
    };

    const renderCardList = (cards: readonly Card[], bucketKey: string) => {
      const visible = normalizedFilter ? cards.filter((c) => visibleCardSet.has(c.id)) : cards;
      if (visible.length === 0) return null;
      const showAll = Boolean(normalizedFilter) || expandedCardBuckets.has(bucketKey);
      const shown = showAll ? visible : visible.slice(0, SIDEBAR_CARD_PAGE_LIMIT);
      const hiddenCount = visible.length - shown.length;
      return (
        <>
          {shown.map((entry) => renderCardRow(entry))}
          {hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() =>
                setExpandedCardBuckets((prev) => {
                  const next = new Set(prev);
                  next.add(bucketKey);
                  return next;
                })
              }
              className="flex h-[24px] items-center gap-1 rounded-md pl-[18px] pr-2 text-left text-[11px] font-medium text-ink-400 hover:bg-black/[0.04] hover:text-ink-700"
            >
              <span>展开其余 {hiddenCount} 篇笔记…</span>
            </button>
          ) : null}
        </>
      );
    };

    const renderFolderBranch = (folder: LibraryFolder, depth: number) => {
      if (normalizedFilter && !visibleFolderSet.has(folder.id)) return null;
      const childFolders = childFoldersByParent.get(folder.id) ?? [];
      const childViews = viewsByFolder.get(folder.id) ?? [];
      const childCards = cardsByFolder.get(folder.id) ?? [];
      const isCreatingHere =
        creatingFolder?.libraryId === lib.id && creatingFolder.parentId === folder.id;
      const hasChildren =
        childFolders.length > 0 || childViews.length > 0 || childCards.length > 0 || isCreatingHere;
      const isFolderExpanded = Boolean(normalizedFilter) || expanded.folders.includes(folder.id);
      const folderActive =
        route.kind === 'library' &&
        route.libraryId === lib.id &&
        route.folderId === folder.id;
      const isRenamingFolder = renaming?.kind === 'folder' && renaming.id === folder.id;
      const fCardCount = selectFolderCardCount(state.db, lib.id, folder.id);
      const isDropHere =
        dropTarget?.kind === 'folder' &&
        dropTarget.libraryId === lib.id &&
        dropTarget.folderId === folder.id;
      const isDraggingSelf = dragItem?.kind === 'folder' && dragItem.folderId === folder.id;

      return (
        <div key={folder.id} className="flex flex-col" data-sidebar-folder={folder.id}>
          <div
            draggable={!isRenamingFolder}
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', folder.id);
              setDragItem({ kind: 'folder', libraryId: lib.id, folderId: folder.id });
            }}
            onDragEnd={() => {
              setDragItem(null);
              setDropTarget(null);
            }}
            onDragOver={(e) => {
              const target: DropTarget = { kind: 'folder', libraryId: lib.id, folderId: folder.id };
              if (!canDropOn(dragItem, target)) return;
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'move';
              setDropTarget(target);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDropTarget((prev) =>
                  prev?.kind === 'folder' && prev.folderId === folder.id ? null : prev,
                );
              }
            }}
            onDrop={(e) => handleDrop(e, { kind: 'folder', libraryId: lib.id, folderId: folder.id })}
            onContextMenu={(e) => openContextMenu(e, { kind: 'folder', library: lib, folder, x: 0, y: 0 })}
            className={cn(
              'group/folder flex h-[26px] items-center gap-0.5 rounded-md pr-1 transition-colors',
              isDropHere
                ? 'bg-accent-50 ring-1 ring-accent-400'
                : folderActive
                  ? 'bg-accent-50 font-semibold text-accent-700'
                  : 'text-ink-600 hover:bg-black/[0.045] hover:text-ink-900',
              isDraggingSelf && 'opacity-45',
            )}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleExpandFolder(folder.id);
              }}
              aria-label={`${isFolderExpanded ? '收起' : '展开'}文件夹「${folder.title}」`}
              aria-expanded={hasChildren ? isFolderExpanded : undefined}
              className={cn(
                'grid h-5 w-[18px] shrink-0 place-items-center rounded text-ink-400 hover:text-ink-700',
                !hasChildren && 'opacity-25 hover:opacity-70',
              )}
            >
              <Icon
                name="chevronRight"
                className={cn(
                  'h-2.5 w-2.5 transition-transform duration-150',
                  isFolderExpanded && hasChildren && 'rotate-90',
                )}
                strokeWidth={2.3}
              />
            </button>

            {isRenamingFolder ? (
              <input
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={commitInlineRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    commitInlineRename();
                  } else if (e.key === 'Escape') {
                    setRenaming(null);
                    setRenameDraft('');
                  }
                }}
                aria-label={`重命名文件夹「${folder.title}」`}
                className="h-5 min-w-0 flex-1 rounded border border-accent-400 bg-surface px-1.5 text-[12px] font-medium text-ink-950 outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => actions.selectFolder(folder.id, lib.id)}
                onDoubleClick={() =>
                  startInlineRename({ kind: 'folder', libraryId: lib.id, id: folder.id, title: folder.title })
                }
                title={`${folder.title}（点击查看卡片，拖动可调整层级，右键管理）`}
                className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[12px]"
              >
                <Icon
                  name={isFolderExpanded && hasChildren ? 'folderOpen' : 'folder'}
                  className={cn(
                    'h-3.5 w-3.5 shrink-0',
                    folderActive ? 'text-accent-600' : 'text-ink-400',
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{folder.title}</span>
              </button>
            )}

            {!isRenamingFolder ? (
              <div className="flex shrink-0 items-center">
                <button
                  type="button"
                  onClick={(e) => openContextMenu(e, { kind: 'folder', library: lib, folder, x: 0, y: 0 })}
                  aria-label={`管理文件夹「${folder.title}」`}
                  title="文件夹菜单（聚焦 / 新建 / 重命名 / 删除）"
                  className="hidden h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900 group-hover/folder:grid"
                >
                  <Icon name="more" className="h-3 w-3" />
                </button>
                {fCardCount > 0 ? (
                  <span className="px-1 font-mono text-[10px] tabular-nums opacity-65 group-hover/folder:hidden">
                    {fCardCount}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          {isFolderExpanded && hasChildren ? (
            <div className="my-0.5 ml-[9px] flex flex-col gap-0.5 border-l border-line/85 pl-1.5">
              {renderInlineCreateInput(folder.id)}
              {childFolders.map((sub) => renderFolderBranch(sub, depth + 1))}
              {childViews.map((entry) => renderViewRow(entry))}
              {renderCardList(childCards, `${lib.id}:${folder.id}`)}
            </div>
          ) : null}
        </div>
      );
    };

    const containerKey = focusRootFolderId;
    const rootFolders = childFoldersByParent.get(containerKey) ?? [];
    const rootViews = viewsByFolder.get(containerKey) ?? [];
    const rootCards = cardsByFolder.get(containerKey) ?? [];
    const isCreatingAtRoot =
      creatingFolder?.libraryId === lib.id && creatingFolder.parentId === containerKey;

    if (
      !focusRootFolderId &&
      normalizedFilter &&
      !libTitleMatches &&
      visibleFolderSet.size === 0 &&
      visibleViewSet.size === 0 &&
      visibleCardSet.size === 0
    ) {
      return { hidden: true, content: null, hasSubtreeItems: false };
    }

    const hasSubtreeItems =
      rootFolders.length > 0 || rootViews.length > 0 || rootCards.length > 0 || isCreatingAtRoot;
    const content = hasSubtreeItems ? (
      <div
        className={cn(
          'flex flex-col gap-0.5',
          focusRootFolderId ? 'mt-1' : 'my-0.5 ml-[12px] border-l border-line pl-1.5',
        )}
      >
        {renderInlineCreateInput(containerKey)}
        {rootFolders.map((folder) => renderFolderBranch(folder, 0))}
        {rootFolders.length > 0 && (rootViews.length > 0 || rootCards.length > 0) && !normalizedFilter ? (
          <div className="my-0.5 mx-1.5 h-px bg-line-soft/80" aria-hidden="true" />
        ) : null}
        {rootViews.map((entry) => renderViewRow(entry))}
        {renderCardList(rootCards, `${lib.id}:${containerKey ?? '__root__'}`)}
      </div>
    ) : null;

    return { hidden: false, content, hasSubtreeItems };
  };

  return (
    <aside
      aria-label="工作台侧边栏"
      data-desktop-sidebar="true"
      style={{ width }}
      className={cn(
        'relative flex shrink-0 flex-col bg-transparent select-none',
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
          'group absolute inset-y-0 right-0 z-30 w-[6px] cursor-col-resize',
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

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4 pt-1.5">
        {/* 区块 A：主库空间树标题与 3 键工具（过滤树 / 全部折展 / 新建主库） */}
        <div
          className="mb-1.5 flex items-center justify-between gap-1 px-2"
          onContextMenu={(e) => {
            e.preventDefault();
            toggleCollapseAll();
          }}
        >
          {focusedTarget ? (
            <button
              type="button"
              onClick={actions.clearFocusedFolder}
              title="退出聚焦，返回全部主库"
              className="press -ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] font-semibold text-accent-700 transition-colors hover:bg-accent-50"
            >
              <Icon name="arrowLeft" className="h-3 w-3 shrink-0" />
              <span>全部主库</span>
            </button>
          ) : (
            <span
              onDoubleClick={toggleCollapseAll}
              title="主库空间树（双击全部展开/折叠）"
              className="text-[11px] font-semibold tracking-wider text-ink-400"
            >
              主库
            </span>
          )}

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                setFilterOpen((prev) => {
                  if (prev) setFilterQuery('');
                  return !prev;
                });
              }}
              aria-pressed={filterOpen}
              aria-label={focusedTarget ? '在聚焦目录内筛选' : '筛选主库、文件夹与视图'}
              title={focusedTarget ? '在聚焦目录内筛选' : '筛选目录树'}
              className={cn(
                'press grid h-5 w-5 place-items-center rounded transition-colors',
                filterOpen || normalizedFilter
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-ink-400 hover:bg-black/[0.06] hover:text-ink-800',
              )}
            >
              <Icon name="search" className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={toggleCollapseAll}
              aria-label={anyExpanded ? '全部折叠' : '全部展开'}
              title={anyExpanded ? '全部折叠目录树' : '全部展开目录树'}
              className="press grid h-5 w-5 place-items-center rounded text-ink-400 transition-colors hover:bg-black/[0.06] hover:text-ink-800"
            >
              <Icon name={anyExpanded ? 'collapseAll' : 'expandAll'} className="h-3 w-3" />
            </button>
            {focusedTarget ? (
              <button
                type="button"
                onClick={actions.clearFocusedFolder}
                title="退出文件夹聚焦"
                aria-label="退出文件夹聚焦"
                className="press grid h-5 w-5 place-items-center rounded text-ink-400 transition-colors hover:bg-black/[0.06] hover:text-ink-800"
              >
                <Icon name="close" className="h-3 w-3" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => actions.openNewLibrarySheet(false)}
                title="新建主库"
                aria-label="新建主库"
                className="press grid h-5 w-5 place-items-center rounded text-ink-400 transition-colors hover:bg-black/[0.06] hover:text-ink-800"
              >
                <Icon name="plus" className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 侧栏树内快速过滤框 */}
        {filterOpen ? (
          <div className="mb-2 px-1">
            <div className="flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2 focus-within:border-accent-400">
              <Icon name="search" className="h-3 w-3 shrink-0 text-ink-400" />
              <input
                ref={filterInputRef}
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setFilterQuery('');
                    setFilterOpen(false);
                  }
                }}
                placeholder="过滤主库、文件夹、视图、笔记…"
                aria-label="过滤主库目录树"
                className="min-w-0 flex-1 bg-transparent text-[11.5px] text-ink-900 outline-none placeholder:text-ink-400"
              />
              {filterQuery ? (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  aria-label="清空过滤"
                  className="grid h-4 w-4 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
                >
                  <Icon name="close" className="h-2.5 w-2.5" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* 主库多层目录树（或聚焦单文件夹子树） */}
        {focusedTarget ? (() => {
          const { library: fLib, folder: fFolder, path: fPath } = focusedTarget;
          const ancestors = fPath.slice(0, -1);
          const isActiveLib =
            (route.kind === 'library' && route.libraryId === fLib.id) ||
            (route.kind === 'view' && activeViewObj?.libraryId === fLib.id);
          const isFocusRootActive =
            route.kind === 'library' &&
            route.libraryId === fLib.id &&
            route.folderId === fFolder.id;
          const isRenamingFocusRoot = renaming?.kind === 'folder' && renaming.id === fFolder.id;
          const focusCardCount = selectFolderCardCount(state.db, fLib.id, fFolder.id);
          const isDropOnFocusRoot =
            dropTarget?.kind === 'folder' &&
            dropTarget.libraryId === fLib.id &&
            dropTarget.folderId === fFolder.id;
          const subtree = renderLibrarySubtree(fLib, isActiveLib, fFolder.id);

          return (
            <div className="flex flex-col" data-sidebar-focused-folder={fFolder.id}>
              {/* 聚焦上级路径面包屑（点主库退出并进主库，点上级目录上移聚焦） */}
              <div className="mb-1 flex flex-wrap items-center gap-0.5 px-1.5 text-[10.5px] text-ink-400">
                <button
                  type="button"
                  onClick={() => {
                    actions.clearFocusedFolder();
                    actions.openVaultCards(fLib.id);
                  }}
                  title={`退出聚焦并查看「${fLib.title}」`}
                  className="inline-flex max-w-[110px] items-center gap-1 truncate rounded px-1 py-0.5 hover:bg-black/[0.05] hover:text-ink-800"
                >
                  <span aria-hidden="true">{fLib.icon}</span>
                  <span className="truncate">{fLib.title}</span>
                </button>
                {ancestors.map((seg) => (
                  <span key={seg.id} className="inline-flex min-w-0 items-center gap-0.5">
                    <Icon name="chevronRight" className="h-2.5 w-2.5 shrink-0 text-ink-300" />
                    <button
                      type="button"
                      onClick={() => actions.focusFolder(fLib.id, seg.id)}
                      title={`上移聚焦到「${seg.title}」`}
                      className="max-w-[96px] truncate rounded px-1 py-0.5 hover:bg-black/[0.05] hover:text-ink-800"
                    >
                      {seg.title}
                    </button>
                  </span>
                ))}
              </div>

              {/* 聚焦根文件夹头 */}
              <div
                onDragOver={(e) => {
                  const target: DropTarget = { kind: 'folder', libraryId: fLib.id, folderId: fFolder.id };
                  if (!canDropOn(dragItem, target)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  setDropTarget(target);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDropTarget((prev) =>
                      prev?.kind === 'folder' && prev.folderId === fFolder.id ? null : prev,
                    );
                  }
                }}
                onDrop={(e) => handleDrop(e, { kind: 'folder', libraryId: fLib.id, folderId: fFolder.id })}
                onContextMenu={(e) =>
                  openContextMenu(e, { kind: 'folder', library: fLib, folder: fFolder, x: 0, y: 0 })
                }
                className={cn(
                  'group/froot flex h-[31px] items-center gap-1 rounded-lg border px-2 transition-colors',
                  isDropOnFocusRoot
                    ? 'border-accent-400 bg-accent-50'
                    : isFocusRootActive
                      ? 'border-accent-200 bg-surface shadow-hairline'
                      : 'border-line bg-surface/80 hover:border-line-strong',
                )}
              >
                <Icon name="target" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
                {isRenamingFocusRoot ? (
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={commitInlineRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        commitInlineRename();
                      } else if (e.key === 'Escape') {
                        setRenaming(null);
                        setRenameDraft('');
                      }
                    }}
                    aria-label={`重命名文件夹「${fFolder.title}」`}
                    className="h-5 min-w-0 flex-1 rounded border border-accent-400 bg-surface px-1 text-[12.5px] font-semibold text-ink-950 outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => actions.selectFolder(fFolder.id, fLib.id)}
                    onDoubleClick={() =>
                      startInlineRename({
                        kind: 'folder',
                        libraryId: fLib.id,
                        id: fFolder.id,
                        title: fFolder.title,
                      })
                    }
                    title={`${fFolder.title}（当前聚焦根目录 · 点击查看卡片，拖放至此移入本目录）`}
                    className="min-w-0 flex-1 truncate text-left text-[12.5px] font-semibold text-ink-950"
                  >
                    {fFolder.title}
                  </button>
                )}

                {!isRenamingFocusRoot ? (
                  <div className="flex shrink-0 items-center">
                    <button
                      type="button"
                      onClick={() => startInlineCreateFolder(fLib.id, fFolder.id)}
                      aria-label={`在「${fFolder.title}」新建子文件夹`}
                      title="新建子文件夹"
                      className="grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900"
                    >
                      <Icon name="folderPlus" className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (view.currentVaultId !== fLib.id) actions.selectVault(fLib.id);
                        actions.openNewViewSheet('board', fFolder.id);
                      }}
                      aria-label={`在「${fFolder.title}」新建视图`}
                      title="在此文件夹新建视图"
                      className="grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900"
                    >
                      <Icon name="plus" className="h-3 w-3" />
                    </button>
                    <span className="ml-0.5 px-1 font-mono text-[10.5px] tabular-nums text-ink-400">
                      {focusCardCount}
                    </span>
                  </div>
                ) : null}
              </div>

              {subtree.hasSubtreeItems ? (
                subtree.content
              ) : (
                <div className="mt-2 rounded-lg border border-dashed border-line px-3 py-3 text-center">
                  <p className="text-[11px] text-ink-400">此目录下还没有子文件夹、视图或笔记</p>
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => actions.openComposer({ libraryId: fLib.id, folderId: fFolder.id })}
                      className="press inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
                    >
                      <Icon name="edit" className="h-3 w-3" />
                      <span>新建笔记</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => startInlineCreateFolder(fLib.id, fFolder.id)}
                      className="press inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
                    >
                      <Icon name="folderPlus" className="h-3 w-3" />
                      <span>子文件夹</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (view.currentVaultId !== fLib.id) actions.selectVault(fLib.id);
                        actions.openNewViewSheet('board', fFolder.id);
                      }}
                      className="press inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11px] font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
                    >
                      <Icon name="plus" className="h-3 w-3" />
                      <span>新建视图</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })() : (
        <div className="flex flex-col gap-0.5">
          {view.userLibraries.map((lib) => {
            const isActiveLib =
              (route.kind === 'library' && route.libraryId === lib.id) ||
              (route.kind === 'view' && activeViewObj?.libraryId === lib.id) ||
              (route.kind === 'doc' && activeDocCard?.libraryId === lib.id);
            const subtree = renderLibrarySubtree(lib, isActiveLib);
            if (subtree.hidden) return null;

            const isExpanded = Boolean(normalizedFilter) || expanded.libs.includes(lib.id);
            const libCards = selectLibraryCardCount(state.db, lib.id);
            const isAllInLib =
              route.kind === 'library' &&
              route.libraryId === lib.id &&
              !route.folderId;
            const isRenamingLib = renaming?.kind === 'library' && renaming.id === lib.id;
            const isDropHere = dropTarget?.kind === 'library' && dropTarget.libraryId === lib.id;

            return (
              <div key={lib.id} className="flex flex-col">
                <div
                  onDragOver={(e) => {
                    const target: DropTarget = { kind: 'library', libraryId: lib.id };
                    if (!canDropOn(dragItem, target)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    setDropTarget(target);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDropTarget((prev) =>
                        prev?.kind === 'library' && prev.libraryId === lib.id ? null : prev,
                      );
                    }
                  }}
                  onDrop={(e) => handleDrop(e, { kind: 'library', libraryId: lib.id })}
                  onContextMenu={(e) => openContextMenu(e, { kind: 'library', library: lib, x: 0, y: 0 })}
                  className={cn(
                    'group flex h-[29px] items-center gap-0.5 rounded-md pr-1 transition-colors',
                    isDropHere
                      ? 'bg-accent-50 ring-1 ring-accent-400'
                      : isAllInLib
                        ? 'bg-surface shadow-hairline ring-1 ring-black/[0.04]'
                        : isActiveLib
                          ? 'bg-black/[0.045]'
                          : 'hover:bg-black/[0.04]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => toggleExpandLib(lib.id)}
                    aria-label={`${isExpanded ? '收起' : '展开'}「${lib.title}」`}
                    aria-expanded={isExpanded}
                    className="grid h-6 w-5 shrink-0 place-items-center rounded text-ink-400 hover:text-ink-700"
                  >
                    <Icon
                      name="chevronRight"
                      className={cn(
                        'h-3 w-3 transition-transform duration-150',
                        isExpanded && 'rotate-90',
                      )}
                      strokeWidth={2.2}
                    />
                  </button>

                  {isRenamingLib ? (
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={commitInlineRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          commitInlineRename();
                        } else if (e.key === 'Escape') {
                          setRenaming(null);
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
                      onDoubleClick={() =>
                        startInlineRename({ kind: 'library', id: lib.id, title: lib.title })
                      }
                      title={`${lib.title}（右键管理 / 双击重命名 / 拖放至此移回根目录）`}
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

                  {!isRenamingLib ? (
                    <div className="flex shrink-0 items-center">
                      <button
                        type="button"
                        onClick={(e) =>
                          openContextMenu(e, { kind: 'libraryCreate', library: lib, x: 0, y: 0 })
                        }
                        aria-label={`在「${lib.title}」新建`}
                        title="新建笔记 / 视图 / 文件夹"
                        className="hidden h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900 group-hover:grid"
                      >
                        <Icon name="plus" className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => openContextMenu(e, { kind: 'library', library: lib, x: 0, y: 0 })}
                        aria-label={`管理主库「${lib.title}」`}
                        title="主库菜单"
                        className="hidden h-5 w-5 place-items-center rounded text-ink-400 hover:bg-black/[0.07] hover:text-ink-900 group-hover:grid"
                      >
                        <Icon name="more" className="h-3 w-3" />
                      </button>
                      <span className="px-1 font-mono text-[10.5px] tabular-nums text-ink-400 group-hover:hidden">
                        {libCards}
                      </span>
                    </div>
                  ) : null}
                </div>

                {isExpanded ? subtree.content : null}
              </div>
            );
          })}
        </div>
        )}
      </div>

      {/* 区块 B：左下角工作台底座（起始页 / 收集箱 / 全部笔记 / Lumir AI / 可选扩展 / 唯一设置入口） */}
      <div className="flex shrink-0 flex-col gap-0.5 border-t border-line-soft px-2 py-2">
        <nav aria-label="核心工作台" className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={actions.openStartPage}
            aria-current={isStartPage ? 'page' : undefined}
            className={cn(
              'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
              isStartPage
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
            )}
          >
            <Icon
              name="compass"
              className={cn('h-3.5 w-3.5 shrink-0', isStartPage ? 'text-ink-900' : 'text-ink-400')}
            />
            <span className="min-w-0 flex-1 truncate">起始页</span>
          </button>

          <button
            type="button"
            onClick={actions.openInbox}
            aria-current={isInbox ? 'page' : undefined}
            className={cn(
              'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
              isInbox
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
            )}
          >
            <Icon
              name="inbox"
              className={cn(
                'h-3.5 w-3.5 shrink-0',
                isInbox || view.inboxCount > 0 ? 'text-amber-600' : 'text-ink-400',
              )}
            />
            <span className="min-w-0 flex-1 truncate">收集箱</span>
            {view.inboxCount > 0 ? (
              <span className="rounded-[4px] bg-amber-50 px-1.5 py-[1px] font-mono text-[10px] font-semibold tabular-nums text-amber-800 ring-1 ring-amber-200/70">
                {view.inboxCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={actions.openAllStream}
            aria-current={isAllStream ? 'page' : undefined}
            className={cn(
              'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
              isAllStream
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
            )}
          >
            <Icon
              name="stream"
              className={cn('h-3.5 w-3.5 shrink-0', isAllStream ? 'text-ink-900' : 'text-ink-400')}
            />
            <span className="min-w-0 flex-1 truncate">全部笔记</span>
            <span className="font-mono text-[10.5px] tabular-nums text-ink-400">{totalCards}</span>
          </button>

          {showAiEntry ? (
            <button
              type="button"
              onClick={() => actions.openAiWorkbench()}
              aria-current={isAiPage ? 'page' : undefined}
              className={cn(
                'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
                isAiPage
                  ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                  : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
              )}
            >
              <Icon
                name="sparkles"
                className={cn('h-3.5 w-3.5 shrink-0', isAiPage ? 'text-accent-600' : 'text-ink-400')}
              />
              <span className="min-w-0 flex-1 truncate">Lumir AI</span>
              {aiThreadCount > 0 ? (
                <span className="font-mono text-[10px] tabular-nums text-ink-400">{aiThreadCount}</span>
              ) : null}
            </button>
          ) : null}
        </nav>

        {/* 可选扩展区：默认关闭零存在感，仅在设置开启后静默浮现 */}
        {hasExtensions ? (
          <div className="mt-1 flex flex-col gap-0.5 border-t border-line-soft/75 pt-1">
            {reviewEnabled ? (
              <button
                type="button"
                onClick={() => actions.setActiveTab('me')}
                aria-current={isMePage ? 'page' : undefined}
                className={cn(
                  'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
                  isMePage
                    ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                    : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
                )}
              >
                <Icon
                  name="calendar"
                  className={cn('h-3.5 w-3.5 shrink-0', isMePage ? 'text-ink-900' : 'text-ink-400')}
                />
                <span className="min-w-0 flex-1 truncate">每日复盘</span>
                {todayCount > 0 ? (
                  <span className="font-mono text-[10.5px] tabular-nums text-jade-700">+{todayCount}</span>
                ) : null}
              </button>
            ) : null}

            {graphEnabled ? (
              <button
                type="button"
                onClick={() => actions.openGraphView()}
                aria-current={isGraphPage ? 'page' : undefined}
                className={cn(
                  'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
                  isGraphPage
                    ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                    : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
                )}
              >
                <Icon
                  name="graph"
                  className={cn('h-3.5 w-3.5 shrink-0', isGraphPage ? 'text-accent-600' : 'text-ink-400')}
                />
                <span className="min-w-0 flex-1 truncate">知识图谱</span>
              </button>
            ) : null}

            {activeSidebarModules.map((mod) => {
              const active = activeModuleId === mod.moduleId;
              const badge = mod.badge?.(state.db);
              return (
                <button
                  key={mod.moduleId}
                  type="button"
                  onClick={() => actions.openModuleView(mod.moduleId)}
                  aria-current={active ? 'page' : undefined}
                  data-sidebar-module={mod.moduleId}
                  className={cn(
                    'press flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
                    active
                      ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                      : 'font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-950',
                  )}
                >
                  <Icon
                    name={mod.icon}
                    className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-accent-600' : 'text-ink-400')}
                  />
                  <span className="min-w-0 flex-1 truncate">{mod.label}</span>
                  {badge !== null && badge !== undefined ? (
                    <span className="font-mono text-[10.5px] tabular-nums text-ink-400">{badge}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* 最底行唯一系统入口：设置（内含回收站、功能扩展、存储备份） */}
        <div className="mt-1 border-t border-line-soft/75 pt-1">
          <button
            type="button"
            onClick={actions.openSettings}
            aria-label={`设置 (${modShortcut(',')})`}
            title={`偏好设置 · 含功能扩展开关、回收站与备份 (${modShortcut(',')})`}
            className={cn(
              'press flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors',
              state.ui.settingsOpen
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'font-medium text-ink-500 hover:bg-black/[0.045] hover:text-ink-950',
            )}
          >
            <Icon
              name="settings"
              className={cn('h-3.5 w-3.5 shrink-0', state.ui.settingsOpen ? 'text-ink-900' : 'text-ink-400')}
            />
            <span className="min-w-0 flex-1 truncate">设置</span>
            <span className="font-mono text-[10px] text-ink-400">{modShortcut(',')}</span>
          </button>
        </div>
      </div>

      {/* 统一右键上下文菜单：主库 / 文件夹 / 视图 */}
      {ctxMenu
        ? createPortal(
            <div
              ref={ctxMenuRef}
              role="menu"
              aria-label="目录树快捷菜单"
              style={{ left: ctxMenu.x, top: ctxMenu.y }}
              className="animate-pop-in fixed z-[100] w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
            >
              {ctxMenu.kind === 'libraryCreate' ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const lib = ctxMenu.library;
                      setCtxMenu(null);
                      actions.openComposer({ libraryId: lib.id, folderId: null });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-ink-800 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                    <span>新建笔记</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => startInlineCreateFolder(ctxMenu.library.id, null)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="folderPlus" className="h-3.5 w-3.5 text-ink-400" />
                    <span>新建文件夹</span>
                  </button>
                  <div className="my-1 h-px bg-line-soft" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const lib = ctxMenu.library;
                      setCtxMenu(null);
                      actions.selectVault(lib.id);
                      actions.openNewViewSheet('board', null);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <ViewIcon viewType="board" className="h-3.5 w-3.5 text-accent-600" />
                    <span>新建自由白板</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const lib = ctxMenu.library;
                      setCtxMenu(null);
                      actions.selectVault(lib.id);
                      actions.openNewViewSheet('mindmap', null);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <ViewIcon viewType="mindmap" className="h-3.5 w-3.5 text-jade-600" />
                    <span>新建思维导图</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const lib = ctxMenu.library;
                      setCtxMenu(null);
                      actions.selectVault(lib.id);
                      actions.openNewViewSheet('kanban', null);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <ViewIcon viewType="kanban" className="h-3.5 w-3.5 text-amber-600" />
                    <span>新建多列看板</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const lib = ctxMenu.library;
                      setCtxMenu(null);
                      actions.selectVault(lib.id);
                      actions.openNewViewSheet('pdf', null);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="pdf" className="h-3.5 w-3.5 text-rose-500" />
                    <span>导入 PDF 论文…</span>
                  </button>
                </>
              ) : ctxMenu.kind === 'library' ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => startInlineCreateFolder(ctxMenu.library.id, null)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="folderPlus" className="h-3.5 w-3.5 text-ink-400" />
                    <span>新建文件夹</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const lib = ctxMenu.library;
                      setCtxMenu(null);
                      actions.selectVault(lib.id);
                      actions.openNewViewSheet('board', null);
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
                      actions.openNewViewSheet('pdf', null);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="pdf" className="h-3.5 w-3.5 text-rose-500" />
                    <span>导入 PDF 论文…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const lib = ctxMenu.library;
                      setCtxMenu(null);
                      actions.openLibraryHub(lib.id, { folderId: null, tab: 'views' });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="library" className="h-3.5 w-3.5 text-ink-400" />
                    <span>查看空间视图</span>
                  </button>
                  <div className="my-1 h-px bg-line-soft" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      startInlineRename({
                        kind: 'library',
                        id: ctxMenu.library.id,
                        title: ctxMenu.library.title,
                      })
                    }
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
                      const key = `lib:${ctxMenu.library.id}`;
                      if (confirmDeleteKey !== key) {
                        setConfirmDeleteKey(key);
                        return;
                      }
                      const id = ctxMenu.library.id;
                      setCtxMenu(null);
                      setConfirmDeleteKey(null);
                      actions.deleteLibrary(id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                    <span>
                      {confirmDeleteKey === `lib:${ctxMenu.library.id}` ? '再点一次确认删除' : '删除主库'}
                    </span>
                  </button>
                </>
              ) : ctxMenu.kind === 'folder' ? (
                <>
                  {focusedTarget &&
                  focusedTarget.library.id === ctxMenu.library.id &&
                  focusedTarget.folder.id === ctxMenu.folder.id ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCtxMenu(null);
                        actions.clearFocusedFolder();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-accent-700 hover:bg-accent-50"
                    >
                      <Icon name="arrowLeft" className="h-3.5 w-3.5 text-accent-600" />
                      <span>退出文件夹聚焦</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const { library, folder } = ctxMenu;
                        setCtxMenu(null);
                        actions.focusFolder(library.id, folder.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-accent-700 hover:bg-accent-50"
                    >
                      <Icon name="target" className="h-3.5 w-3.5 text-accent-600" />
                      <span>聚焦此文件夹</span>
                    </button>
                  )}
                  <div className="my-1 h-px bg-line-soft" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const { library, folder } = ctxMenu;
                      setCtxMenu(null);
                      ensureExpanded(library.id, folder.id);
                      actions.openComposer({ libraryId: library.id, folderId: folder.id });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-ink-800 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                    <span>在此新建笔记</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => startInlineCreateFolder(ctxMenu.library.id, ctxMenu.folder.id)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="folderPlus" className="h-3.5 w-3.5 text-ink-400" />
                    <span>新建子文件夹</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const { library, folder } = ctxMenu;
                      setCtxMenu(null);
                      actions.selectVault(library.id);
                      actions.openNewViewSheet('board', folder.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="plus" className="h-3.5 w-3.5 text-ink-400" />
                    <span>在此新建视图…</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const { library, folder } = ctxMenu;
                      setCtxMenu(null);
                      actions.selectVault(library.id);
                      actions.openNewViewSheet('pdf', folder.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="pdf" className="h-3.5 w-3.5 text-rose-500" />
                    <span>导入 PDF 到此目录…</span>
                  </button>
                  {ctxMenu.folder.parentId ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const { library, folder } = ctxMenu;
                        setCtxMenu(null);
                        actions.moveFolder(library.id, folder.id, null);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <Icon name="folderMove" className="h-3.5 w-3.5 text-ink-400" />
                      <span>移回主库根目录</span>
                    </button>
                  ) : null}
                  <div className="my-1 h-px bg-line-soft" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      startInlineRename({
                        kind: 'folder',
                        libraryId: ctxMenu.library.id,
                        id: ctxMenu.folder.id,
                        title: ctxMenu.folder.title,
                      })
                    }
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                    <span>重命名文件夹</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const key = `folder:${ctxMenu.folder.id}`;
                      if (confirmDeleteKey !== key) {
                        setConfirmDeleteKey(key);
                        return;
                      }
                      const { library, folder } = ctxMenu;
                      setCtxMenu(null);
                      setConfirmDeleteKey(null);
                      actions.deleteFolder(folder.id, library.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                    <span>
                      {confirmDeleteKey === `folder:${ctxMenu.folder.id}`
                        ? '再点确认（内容会保留）'
                        : '删除文件夹'}
                    </span>
                  </button>
                </>
              ) : ctxMenu.kind === 'card' ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const target = ctxMenu.card;
                      setCtxMenu(null);
                      actions.openEditor(target.id, 'full');
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="file" className="h-3.5 w-3.5 text-ink-400" />
                    <span>打开笔记</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const target = ctxMenu.card;
                      setCtxMenu(null);
                      actions.openEditor(target.id, 'peek');
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="columns" className="h-3.5 w-3.5 text-ink-400" />
                    <span>在右侧栏预览</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const target = ctxMenu.card;
                      setCtxMenu(null);
                      actions.togglePinCard(target.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="pin" className="h-3.5 w-3.5 text-ink-400" />
                    <span>{ctxMenu.card.pinnedAt ? '取消置顶' : '置顶此笔记'}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setCtxMovePickerOpen((prev) => !prev)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <span className="flex items-center gap-2">
                      <Icon name="folderMove" className="h-3.5 w-3.5 text-ink-400" />
                      <span>移动到文件夹…</span>
                    </span>
                    <Icon
                      name="chevronDown"
                      className={cn('h-3 w-3 text-ink-400 transition-transform', ctxMovePickerOpen && 'rotate-180')}
                    />
                  </button>

                  {ctxMovePickerOpen ? (
                    <div className="my-1 max-h-44 overflow-y-auto rounded-lg border border-line-soft bg-paper/75 p-1">
                      <button
                        type="button"
                        onClick={() => {
                          const target = ctxMenu.card;
                          const libId = ctxMenu.library.id;
                          setCtxMenu(null);
                          setCtxMovePickerOpen(false);
                          actions.moveCardToLibrary(target.id, libId, null);
                          ensureExpanded(libId, null);
                        }}
                        className={cn(
                          'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px]',
                          !ctxMenu.card.folderId
                            ? 'bg-accent-50 font-semibold text-accent-700'
                            : 'text-ink-600 hover:bg-black/[0.05]',
                        )}
                      >
                        <span aria-hidden="true">{ctxMenu.library.icon}</span>
                        <span className="truncate">主库根目录</span>
                      </button>
                      {selectLibraryFolderTree(state.db, ctxMenu.library.id).map((node) => {
                        const isCur = ctxMenu.card.folderId === node.id;
                        return (
                          <button
                            key={node.id}
                            type="button"
                            style={{ paddingLeft: `${8 + node.depth * 12}px` }}
                            onClick={() => {
                              const target = ctxMenu.card;
                              const libId = ctxMenu.library.id;
                              setCtxMenu(null);
                              setCtxMovePickerOpen(false);
                              actions.moveCardToLibrary(target.id, libId, node.id);
                              ensureExpanded(libId, node.id);
                            }}
                            className={cn(
                              'flex w-full items-center gap-1.5 rounded-md pr-2 py-1 text-left text-[11.5px]',
                              isCur
                                ? 'bg-accent-50 font-semibold text-accent-700'
                                : 'text-ink-600 hover:bg-black/[0.05]',
                            )}
                          >
                            <Icon name="folder" className="h-3 w-3 shrink-0 text-ink-400" />
                            <span className="truncate">{node.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className="my-1 h-px bg-line-soft" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const key = `card:${ctxMenu.card.id}`;
                      if (confirmDeleteKey !== key) {
                        setConfirmDeleteKey(key);
                        return;
                      }
                      const id = ctxMenu.card.id;
                      setCtxMenu(null);
                      setConfirmDeleteKey(null);
                      actions.deleteCard(id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                    <span>
                      {confirmDeleteKey === `card:${ctxMenu.card.id}` ? '再点一次移入回收站' : '移入回收站'}
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const target = ctxMenu.view;
                      setCtxMenu(null);
                      actions.openView(target.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <ViewIcon
                      viewType={ctxMenu.view.viewType}
                      className={cn('h-3.5 w-3.5', VIEW_ICON_TONE[ctxMenu.view.viewType])}
                    />
                    <span>打开{VIEW_TYPE_LABELS[ctxMenu.view.viewType]}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setCtxMovePickerOpen((prev) => !prev)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <span className="flex items-center gap-2">
                      <Icon name="folderMove" className="h-3.5 w-3.5 text-ink-400" />
                      <span>移动到文件夹…</span>
                    </span>
                    <Icon
                      name="chevronDown"
                      className={cn('h-3 w-3 text-ink-400 transition-transform', ctxMovePickerOpen && 'rotate-180')}
                    />
                  </button>

                  {ctxMovePickerOpen ? (
                    <div className="my-1 max-h-44 overflow-y-auto rounded-lg border border-line-soft bg-paper/75 p-1">
                      <button
                        type="button"
                        onClick={() => {
                          const target = ctxMenu.view;
                          setCtxMenu(null);
                          setCtxMovePickerOpen(false);
                          actions.moveViewToFolder(target.id, null);
                        }}
                        className={cn(
                          'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px]',
                          !ctxMenu.view.folderId
                            ? 'bg-accent-50 font-semibold text-accent-700'
                            : 'text-ink-600 hover:bg-black/[0.05]',
                        )}
                      >
                        <span aria-hidden="true">{ctxMenu.library.icon}</span>
                        <span className="truncate">主库根目录</span>
                      </button>
                      {selectLibraryFolderTree(state.db, ctxMenu.library.id).map((node) => {
                        const isCur = ctxMenu.view.folderId === node.id;
                        return (
                          <button
                            key={node.id}
                            type="button"
                            style={{ paddingLeft: `${8 + node.depth * 12}px` }}
                            onClick={() => {
                              const target = ctxMenu.view;
                              const libId = ctxMenu.library.id;
                              setCtxMenu(null);
                              setCtxMovePickerOpen(false);
                              actions.moveViewToFolder(target.id, node.id, libId);
                              ensureExpanded(libId, node.id);
                            }}
                            className={cn(
                              'flex w-full items-center gap-1.5 rounded-md pr-2 py-1 text-left text-[11.5px]',
                              isCur
                                ? 'bg-accent-50 font-semibold text-accent-700'
                                : 'text-ink-600 hover:bg-black/[0.05]',
                            )}
                          >
                            <Icon name="folder" className="h-3 w-3 shrink-0 text-ink-400" />
                            <span className="truncate">{node.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      startInlineRename({
                        kind: 'view',
                        id: ctxMenu.view.id,
                        title: ctxMenu.view.title,
                      })
                    }
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                    <span>重命名视图</span>
                  </button>
                  <div className="my-1 h-px bg-line-soft" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const key = `view:${ctxMenu.view.id}`;
                      if (confirmDeleteKey !== key) {
                        setConfirmDeleteKey(key);
                        return;
                      }
                      const id = ctxMenu.view.id;
                      setCtxMenu(null);
                      setConfirmDeleteKey(null);
                      actions.deleteView(id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
                  >
                    <Icon name="trash" className="h-3.5 w-3.5" />
                    <span>
                      {confirmDeleteKey === `view:${ctxMenu.view.id}` ? '再点一次确认删除' : '删除视图'}
                    </span>
                  </button>
                </>
              )}
            </div>,
            document.body,
          )
        : null}
    </aside>
  );
}
