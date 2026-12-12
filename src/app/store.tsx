/**
 * 应用状态层（v9）：一份 db 快照 + 一层 UI 状态 + 一层撤销快照。
 *
 * 为什么用"整库快照 + 单向提交"：
 * - 所有写入都必须经过 `commit(db)`，UI 不能各自 setState 改数据 —— 这是不变量能成立的前提；
 * - 撤销用快照栈（不是反向操作），比写逆操作便宜得多，也不会出现"撤销一半"；
 * - 落盘自动防抖（140ms），写失败可见（PRD 的硬要求：不允许静默丢数据）。
 *
 * v9 的导航是**三栏 + 选库上下文**：
 * - `activeTab`（卡片 / 视图 / 我的）与选中的库 / 文件夹都写进 `db.prefs`，刷新后回到同一页；
 * - 卡片页与视图页共享 `currentVaultId` / `currentFolderId`：切 Tab 不重置选库；
 * - 侧栏（Drawer）相关的状态与手势已全部删除，导航只剩底部三栏 + 顶栏选库抽屉。
 *
 * 组件只通过 `useApp()` 拿 `{ state, actions, view }`，不直接碰仓储。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  EDITOR_INSERT_MARKDOWN_EVENT,
  type EditorInsertMarkdownDetail,
} from './events';
import type { AiProposal, AiScopeKind, CraftOutput } from '@/ai';
import { applyAiProposalToDb } from '@/ai/apply';
import { mergeAiPrefsWithProfiles } from '@/ai/providers';
import { createRepository, MemoryRepository } from '@/data/memory';
import { buildSeedDb, buildStarterDb } from '@/data/seed';
import { mergeScenarioPackIntoDb } from '@/data/seedScenario';
import type { CrystalRepository, RepositoryKind } from '@/data/repository';
import { setAssetStore, IndexedDbAssetStore } from '@/data/assets';
import { isTauriRuntime } from '@/lib/platform';
import { checkInvariants } from '@/domain/invariants';
import { DEFAULT_AI_PREFS, normalizeDb, repairFutureCaptures, sanitizeAiPrefsForExport } from '@/domain/migrate';
import { writeClipboard } from '@/lib/clipboard';
import { docHasContent, listTableBlocks, markdownFromDoc } from '@/domain/richdoc';
import {
  addBinding,
  addBoardEdge as addBoardEdgeOp,
  addKanbanTodo as addKanbanTodoOp,
  addSiblingViewNode as addSiblingViewNodeOp,
  addTagsToCards as addTagsToCardsOp,
  addViewColumn as addViewColumnOp,
  addViewNode as addViewNodeOp,
  applyNodeStyleToSiblings as applyNodeStyleToSiblingsOp,
  appendRowToBoundTable,
  appendTableRow,
  createAndMountBoardCard as createAndMountBoardCardOp,
  createBoardSection as createBoardSectionOp,
  createLibrary,
  createLibraryFolder as createLibraryFolderOp,
  createMindmapSkeletonFromBoard as createMindmapSkeletonFromBoardOp,
  createPdfExcerptCard as createPdfExcerptCardOp,
  createView,
  deleteBoardSection as deleteBoardSectionOp,
  deleteLibrary as deleteLibraryOp,
  deleteLibraryFolder as deleteLibraryFolderOp,
  deleteTag as deleteTagOp,
  deleteView as deleteViewOp,
  deleteViewNode as deleteViewNodeOp,
  duplicateViewNodeSubtree as duplicateViewNodeSubtreeOp,
  emptyDb,
  flattenMindmapToBoard as flattenMindmapToBoardOp,
  groupBoardItemsIntoSection as groupBoardItemsIntoSectionOp,
  insertCard,
  makeInteractiveCard,
  makeNoteCardFromTable,
  makeRichNoteCard,
  mountCardToView,
  moveBoardItem as moveBoardItemOp,
  moveBoardItemsBatch as moveBoardItemsBatchOp,
  moveBoardItemToSection as moveBoardItemToSectionOp,
  moveBoardSectionTo as moveBoardSectionToOp,
  moveCardToLibrary as moveCardToLibraryOp,
  moveCardsToFolder as moveCardsToFolderOp,
  moveKanbanItems as moveKanbanItemsOp,
  moveKanbanCard as moveKanbanCardOp,
  moveViewCardToNode as moveViewCardToNodeOp,
  moveViewNode as moveViewNodeOp,
  removeBoardEdge as removeBoardEdgeOp,
  removeCard,
  removeTagFromCards as removeTagFromCardsOp,
  removeViewColumn as removeViewColumnOp,
  renameBoardSection as renameBoardSectionOp,
  renameLibrary as renameLibraryOp,
  renameLibraryFolder as renameLibraryFolderOp,
  renameTag as renameTagOp,
  renameView as renameViewOp,
  renameViewColumn as renameViewColumnOp,
  renameViewNode as renameViewNodeOp,
  reorderViewNode as reorderViewNodeOp,
  resetAllViewNodeStyles as resetAllViewNodeStylesOp,
  resetMindmapFreePositions as resetMindmapFreePositionsOp,
  resetViewNodeStyle as resetViewNodeStyleOp,
  reverseBoardEdge as reverseBoardEdgeOp,
  setAllViewNodesCollapsed as setAllViewNodesCollapsedOp,
  setBoardLocked as setBoardLockedOp,
  setBoardSectionParent as setBoardSectionParentOp,
  setCardPinned as setCardPinnedOp,
  setKanbanColumnKind as setKanbanColumnKindOp,
  setMindmapCardScale as setMindmapCardScaleOp,
  setMindmapLayout as setMindmapLayoutOp,
  setMindmapStyle as setMindmapStyleOp,
  setPdfViewPage as setPdfViewPageOp,
  setPrefs,
  setViewNodeColor as setViewNodeColorOp,
  setViewNodeFreePosition as setViewNodeFreePositionOp,
  setViewViewport as setViewViewportOp,
  tidyBoardItems as tidyBoardItemsOp,
  tidyBoardSection as tidyBoardSectionOp,
  toggleKanbanTodo as toggleKanbanTodoOp,
  toggleViewNodeCollapsed,
  unmountViewItem as unmountViewItemOp,
  updateBoardCardItem as updateBoardCardItemOp,
  updateBoardEdge as updateBoardEdgeOp,
  updateBoardSection as updateBoardSectionOp,
  updateCardDoc as updateCardDocOp,
  updateTableCell as updateTableCellOp,
  updateViewNodeStyle as updateViewNodeStyleOp,
  updateWidgetState as updateWidgetStateOp,
  type ViewNodeStylePatch,
} from '@/domain/ops';
import {
  selectCard,
  selectCards,
  selectInboxCount,
  selectLibraries,
  selectLibrary,
  selectLibraryViews,
  selectSelectedDayCount,
  selectTodayCount,
  selectUncategorizedLibrary,
  selectUserLibraries,
  selectView,
  selectViewNode as selectViewNodeById,
} from '@/domain/selectors';
import { dayKeyOfTimestamp, todayKey, toTimestamp } from '@/lib/date';
import {
  cardLabel,
  UNCATEGORIZED_LIB_ID,
  type AiPrefs,
  type AppTab,
  type BoardAnchor,
  type Card,
  type CaptureTarget,
  type CrystalDb,
  type DisplayMode,
  type Library,
  type LibraryFolder,
  type MindmapLayoutMode,
  type MindmapStyleConfig,
  type NodeColor,
  type NoteCard,
  type PdfAnchorRect,
  type PdfViewConfig,
  type Prefs,
  type RichBlock,
  type RichDoc,
  type SectionColor,
  type UiMode,
  type ViewCardItem,
  type ViewNodeItem,
  type ViewType,
  type WorkspaceView,
} from '@/domain/types';

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

export type PreviewWidth = 'sm' | 'md' | 'tablet';

/** v9 主界面三栏。 */
export type { AppTab };

/** v8：全屏编辑器（聚焦写作） / Side-Peek 伴随编辑器（桌面右栏）。 */
export type EditorMode = 'full' | 'peek';

/** 桌面右栏模式：伴随编辑 / Lumir AI / 宽屏并排 / 收起 */
export type DesktopRightDock = 'editor' | 'ai' | 'split' | 'closed';

/** 空间视图呈现模式：原生画布 / 顺序阅读成文（Assemble View） */
export type ViewDisplayMode = 'canvas' | 'assemble';

/** WebDAV 同步状态 */
export type WebDavSyncStatus = 'idle' | 'syncing' | 'synced' | 'conflict' | 'error';

export interface ToastState {
  id: number;
  message: string;
  undoable: boolean;
  tone: 'default' | 'error';
}

/** v8 伴随式卡片仓：在画布边缘滑出，边看画布边挑卡。 */
export interface CardShelfContext {
  viewId: string;
  /** 白板：当前激活的 Section（点 + 时飞入的分区） */
  sectionId?: string | null;
  /** 导图：当前激活的分支 */
  parentItemId?: string | null;
  /** 看板：当前激活的列 */
  columnKey?: string;
  /** 打开时默认选中的过滤态 */
  tab?: 'unmounted' | 'inbox' | 'cross';
}

/**
 * v3.2 分享面板的目标（ShareSheet 按 scope 决定显示哪些动作）：
 * - `cardId`：分享单张卡片（复制文字 / Markdown / 图片 / 打印 / 导出 md）；
 * - `viewId`：分享整个视图（导出结构化 Markdown / 打印）；
 * - `libraryId`：分享主库（Markdown / JSON）；
 * - 都不传：数据面板（导入导出 / 备份）。
 */
export interface ShareScope {
  cardId?: string;
  viewId?: string;
  libraryId?: string;
}

/** v10 文件夹弹层：管理（新建 / 改名 / 删除）或在移动卡片时挑选目标文件夹。 */
export type FolderSheetState =
  | { mode: 'manage'; create?: boolean }
  | { mode: 'pick'; cardIds: string[] };

/** 场景化召唤 Lumir AI 时的预置意图（编辑器伴随写 / 收集箱整理 / 每日复盘 / 标签治理 / 搜索升级）。 */
export interface AiLaunchOptions {
  initialPrompt?: string;
  autoSend?: boolean;
  scope?: AiScopeKind;
  /** 可选：指定聚焦某张卡片（如从卡片菜单「问 Lumir AI」进入） */
  cardId?: string;
}

export interface AiLaunchRequest extends AiLaunchOptions {
  id: number;
}

export interface UiState {
  hydrated: boolean;
  saving: 'idle' | 'saving' | 'saved' | 'error';
  saveError: string | null;
  fallbackReason: string | null;
  /** v9：当前主 Tab（卡片 / 视图 / 我的）；与 `db.prefs.activeTab` 同步，刷新后回到同一页。 */
  activeTab: AppTab;
  /** v9：顶栏「切换库」底部抽屉是否打开。 */
  isVaultSheetOpen: boolean;
  /** v9：「视图」Tab 是否已经钻进了具体视图的画布（此时隐藏底部导航）。 */
  isViewCanvasOpen: boolean;
  /** v10：库内文件夹弹层（管理 / 移动卡片）。 */
  folderSheet: FolderSheetState | null;
  selectedCardIds: string[];
  /** 底部拇指区输入抽屉（+ 随手记 / AI） */
  captureSheetOpen: boolean;
  /** 归库弹层正在操作的卡片 */
  movingCardId: string | null;
  /** v8 轻量主库 Popover：点卡片左上角主库胶囊时在胶囊下方弹出 */
  libraryPopover: { cardId: string; x: number; y: number } | null;
  /** 批量归入主库（多选工具栏） */
  movingBulk: boolean;
  /** 挂载到视图弹层正在操作的卡片 */
  mountingCardId: string | null;
  /** 多选工具栏「挂载到视图」的目标视图选择弹层 */
  mountSheetOpen: boolean;
  /** v8 伴随式卡片仓 */
  cardShelf: CardShelfContext | null;
  /** 新建主库弹层；moveSelected = 把当前选中卡片一起归入 */
  newLibraryOpen: boolean;
  newLibraryMoveSelected: boolean;
  /** 新建视图弹层（针对当前主库） */
  newViewOpen: boolean;
  /** 导图分支重命名弹层 */
  renamingItemId: string | null;
  aiSheetOpen: boolean;
  aiLaunch: AiLaunchRequest | null;
  aiRunning: boolean;
  settingsOpen: boolean;
  searchOpen: boolean;
  /** 正在全屏/侧滑编辑的文档卡；null = 编辑器关闭 */
  editorCardId: string | null;
  /** 编辑器的呈现方式：日志流全屏 / 空间视图 Side-Peek */
  editorMode: EditorMode;
  /** 本次编辑是"底部输入放大"新建的草稿卡：关闭时若仍为空文档，就把它撤掉 */
  composerCardId: string | null;
  detachedCardId: string | null;
  detachedMinimized: boolean;
  /** 正在编辑语义标签的白板连线 */
  edgeLabelEdit: { viewId: string; edgeId: string } | null;
  /** 当前选中的白板卡片项（选中态显示四边锚点，用于拉线） */
  activeBoardItemId: string | null;
  previewWidth: PreviewWidth;
  /** v3.2 分享 / 导出 / 导入面板的目标；null = 关闭 */
  share: ShareScope | null;
  /** 桌面工作台：日志流是否显示全部主库（默认 true） */
  desktopStreamAll: boolean;
  /** 桌面工作台：是否处于「知识库总览」页面 */
  desktopLibrariesView: boolean;
  /** 桌面工作台：左侧边栏展开状态 */
  desktopSidebarOpen: boolean;
  /** 桌面工作台：右侧伴随栏模式（伴随编辑 / Lumir AI / 宽屏并排 / 收起） */
  desktopRightDock: DesktopRightDock;
  /** 本地底层存储模式 */
  storageKind: RepositoryKind;
  /** Tauri 本地 Vault 路径（仅 tauri-fs 模式有值） */
  vaultPath: string | null;
  /** WebDAV 同步状态 */
  webdavSyncStatus: WebDavSyncStatus;
  webdavSyncMessage: string | null;
  webdavLastSyncedAt: number | null;
  /** 空间视图呈现模式：画布 / 顺序阅读成文 */
  viewDisplayMode: ViewDisplayMode;
  /** PDF 视图当前正在阅读的页码（供 Lumir AI 读取页码上下文） */
  activePdfPage: number | null;
}

export interface AppState {
  db: CrystalDb;
  ui: UiState;
  history: CrystalDb[];
}

export interface ViewModel {
  libraries: Library[];
  userLibraries: Library[];
  uncategorized: Library;
  /** v9 全局上下文：当前选中的库（= `currentVaultId`，持久化在 prefs.activeLibraryId）。 */
  currentVaultId: string;
  currentVault: Library;
  currentVaultViews: WorkspaceView[];
  /** v10 全局上下文：卡片页选中的库内文件夹（真文件夹，不是视图）。 */
  currentFolderId: string | null;
  currentFolder: LibraryFolder | null;
  /** 当前打开的视图（视图 Tab 的画布）；与卡片文件夹互不影响。 */
  currentViewId: string | null;
  currentView: WorkspaceView | null;
  /** 当前主 Tab */
  activeTab: AppTab;
  /** 导图视图里选中的分支节点 */
  selectedNodeId: string | null;
  selectedNode: ViewNodeItem | null;
  inboxCount: number;
  selectedCards: Card[];
  selectedDayCount: number;
}

const MAX_HISTORY = 30;

const initialUi: UiState = {
  hydrated: false,
  saving: 'idle',
  saveError: null,
  fallbackReason: null,
  activeTab: 'cards',
  isVaultSheetOpen: false,
  isViewCanvasOpen: false,
  folderSheet: null,
  selectedCardIds: [],
  captureSheetOpen: false,
  movingCardId: null,
  libraryPopover: null,
  movingBulk: false,
  mountingCardId: null,
  mountSheetOpen: false,
  cardShelf: null,
  newLibraryOpen: false,
  newLibraryMoveSelected: false,
  newViewOpen: false,
  renamingItemId: null,
  aiSheetOpen: false,
  aiLaunch: null,
  aiRunning: false,
  settingsOpen: false,
  searchOpen: false,
  editorCardId: null,
  editorMode: 'full',
  composerCardId: null,
  detachedCardId: null,
  detachedMinimized: false,
  edgeLabelEdit: null,
  activeBoardItemId: null,
  previewWidth: 'tablet',
  share: null,
  desktopStreamAll: true,
  desktopLibrariesView: false,
  desktopSidebarOpen: true,
  desktopRightDock: 'closed',
  storageKind: 'indexeddb',
  vaultPath: null,
  webdavSyncStatus: 'idle',
  webdavSyncMessage: null,
  webdavLastSyncedAt: null,
  viewDisplayMode: 'canvas',
  activePdfPage: null,
};

// ---------------------------------------------------------------------------
// reducer
// ---------------------------------------------------------------------------

type Action =
  | {
      type: 'hydrate';
      db: CrystalDb;
      fallbackReason: string | null;
      storageKind: RepositoryKind;
      vaultPath: string | null;
    }
  | { type: 'commit'; db: CrystalDb; pushHistory: boolean }
  | { type: 'prefs'; patch: Partial<Prefs> }
  | { type: 'undo' }
  | { type: 'ui'; patch: Partial<UiState> }
  | { type: 'toggleSelect'; cardId: string }
  | { type: 'selectOnly'; cardId: string }
  | { type: 'selectMany'; cardIds: string[] }
  | { type: 'clearSelect' }
  | { type: 'saving'; saving: UiState['saving']; error?: string | null };

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'hydrate':
      return {
        db: action.db,
        history: [],
        ui: {
          ...state.ui,
          hydrated: true,
          fallbackReason: action.fallbackReason,
          storageKind: action.storageKind,
          vaultPath: action.vaultPath,
          activeTab: action.db.prefs.activeTab ?? 'cards',
          previewWidth: action.db.prefs.previewWidth ?? 'tablet',
          saving: action.fallbackReason ? 'idle' : 'saved',
        },
      };
    case 'commit': {
      if (action.db === state.db) return state;
      const history = action.pushHistory ? [state.db, ...state.history].slice(0, MAX_HISTORY) : state.history;
      return { ...state, db: action.db, history };
    }
    case 'prefs':
      return { ...state, db: setPrefs(state.db, action.patch) };
    case 'undo': {
      if (state.history.length === 0) return state;
      const [previous, ...rest] = state.history;
      // 撤销回滚"内容"，不回滚导航 / 筛选：用户刚点开的主库视图、刚选的分支不该被静默换掉。
      return { ...state, db: setPrefs(previous, state.db.prefs), history: rest };
    }
    case 'ui':
      return { ...state, ui: { ...state.ui, ...action.patch } };
    case 'toggleSelect': {
      const exists = state.ui.selectedCardIds.includes(action.cardId);
      return {
        ...state,
        ui: {
          ...state.ui,
          selectedCardIds: exists
            ? state.ui.selectedCardIds.filter((id) => id !== action.cardId)
            : [...state.ui.selectedCardIds, action.cardId],
        },
      };
    }
    case 'clearSelect':
      return { ...state, ui: { ...state.ui, selectedCardIds: [] } };
    case 'selectOnly':
      return { ...state, ui: { ...state.ui, selectedCardIds: [action.cardId] } };
    case 'selectMany':
      return { ...state, ui: { ...state.ui, selectedCardIds: action.cardIds } };
    case 'saving':
      return {
        ...state,
        ui: {
          ...state.ui,
          saving: action.saving,
          saveError: action.error === undefined ? state.ui.saveError : action.error,
        },
      };
    default:
      return state;
  }
}

function createInitialState(db: CrystalDb): AppState {
  return {
    db,
    history: [],
    ui: { ...initialUi },
  };
}

// ---------------------------------------------------------------------------
// 选库 / 文件夹 / 视图上下文解析（v10）
// ---------------------------------------------------------------------------

interface NavContext {
  currentVaultId: string;
  /** 卡片页选中的库内文件夹 */
  currentFolderId: string | null;
  currentFolder: LibraryFolder | null;
  /** 视图 Tab 当前打开的视图（画布） */
  currentViewId: string | null;
  currentView: WorkspaceView | null;
  selectedNodeId: string | null;
}

/**
 * 把持久化的 prefs 解析成**一定合法**的上下文：
 * - 库被删 / 快照过期 → 回落到第一个真实主库，再回落到「未归类」；
 * - 文件夹必须真的属于当前库，否则当「全部卡片」；
 * - 视图必须属于当前库，否则视为没有打开视图；
 * - 导图分支必须真的属于当前视图，否则回落到根分支。
 * 校验只发生在读的一侧，写入侧不重复做防御。
 */
function resolveNavContext(db: CrystalDb): NavContext {
  const libraries = db.libraries;
  const wantedVaultId = db.prefs.activeLibraryId;
  const currentVaultId =
    wantedVaultId && libraries.some((library) => library.id === wantedVaultId)
      ? wantedVaultId
      : (libraries.find((library) => !library.isSystem)?.id ?? UNCATEGORIZED_LIB_ID);

  const wantedFolderId = db.prefs.activeFolderId;
  const currentFolder =
    (wantedFolderId
      ? libraries
          .find((library) => library.id === currentVaultId)
          ?.folders?.find((folder) => folder.id === wantedFolderId)
      : undefined) ?? null;
  const currentFolderId = currentFolder?.id ?? null;

  const wantedViewId = db.prefs.activeViewId;
  const currentView =
    (wantedViewId
      ? db.views.find((view) => view.id === wantedViewId && view.libraryId === currentVaultId)
      : undefined) ?? null;
  const currentViewId = currentView?.id ?? null;

  let selectedNodeId: string | null = null;
  if (currentView?.viewType === 'mindmap') {
    const wantedNode = db.prefs.selectedNodeId;
    const node = wantedNode
      ? db.viewItems.find(
          (item) => item.itemKind === 'node' && item.id === wantedNode && item.viewId === currentView.id,
        )
      : undefined;
    selectedNodeId =
      (node as ViewNodeItem | undefined)?.id ??
      (db.viewItems.find(
        (item) => item.itemKind === 'node' && item.viewId === currentView.id && !item.parentItemId,
      )?.id ?? null);
  }
  return {
    currentVaultId,
    currentFolderId,
    currentFolder,
    currentViewId,
    currentView,
    selectedNodeId,
  };
}

/** 快速记录的落库目标：默认跟随当前库；可在设置里固定进「未归类」收集箱。 */
function captureTargetLibraryId(db: CrystalDb): string {
  if (db.prefs.captureTarget === 'inbox') return UNCATEGORIZED_LIB_ID;
  return resolveNavContext(db).currentVaultId;
}

/**
 * 快速记录的文件夹归属：只有「落当前库」且**正停在卡片页**并选中了真实文件夹时才带上。
 * 这样"打开文件夹 → 速记"天然把新卡收进这个文件夹；收集箱模式 / 视图页保持未分组。
 */
function captureFolderId(
  db: CrystalDb,
  targetLibraryId: string,
  inCardsTab: boolean,
): string | null {
  if (!inCardsTab || db.prefs.captureTarget === 'inbox') return null;
  const nav = resolveNavContext(db);
  return nav.currentVaultId === targetLibraryId ? nav.currentFolderId : null;
}

// ---------------------------------------------------------------------------
// actions
// ---------------------------------------------------------------------------

export interface AppActions {
  // 捕获
  setCaptureText(text: string): void;
  sendCapture(): void;
  /** 底部输入放大：把草稿落成一张卡（归当前目标库）并打开全屏编辑器继续写 */
  openComposer(): void;

  // 卡片编辑
  updateCardDoc(cardId: string, blocks: readonly RichBlock[]): void;
  /** 打开文档编辑器；mode='peek' 时在桌面右侧伴随栏呈现 */
  openEditor(cardId: string, mode?: EditorMode): void;
  setEditorMode(mode: EditorMode): void;
  closeEditor(): void;
  copyCardMarkdown(cardId: string): void;
  updateTableCell(cardId: string, blockId: string, rowIndex: number, colIndex: number, value: string): void;
  addTableRow(cardId: string, blockId: string, row?: string[]): void;
  updateWidgetState(cardId: string, state: Record<string, number | string>): void;
  /** 置顶 / 取消置顶：日志流顶部单独成组，不影响主库与视图挂载。 */
  togglePinCard(cardId: string): void;
  deleteCard(cardId: string): void;
  writeWidgetRow(cardId: string, row: string[]): void;
  toggleSelectCard(cardId: string): void;
  /** v8 长按进入多选：把这张卡设为当前选择集的唯一成员 */
  startSelection(cardId: string): void;
  /** 白板框选：一次设置整个选择集（marquee 拖动结束时调用） */
  setSelectedCards(cardIds: string[]): void;
  clearSelection(): void;
  /** 批量归入主库（多选工具栏） */
  moveSelectedToLibrary(libraryId: string): void;
  /** 批量挂载到指定视图（多选工具栏） */
  mountSelectedToView(viewId: string): void;
  /** 批量删除（多选工具栏，4.5 秒可撤销） */
  deleteSelected(): void;

  // 主库 / 跨库
  moveCardToLibrary(cardId: string, libraryId: string): void;
  openMoveLibrary(cardId: string): void;
  /** v8：点主库胶囊 → 在胶囊下方弹出轻量主库切换 Popover */
  openLibraryPopover(cardId: string, x: number, y: number): void;
  closeLibraryPopover(): void;
  openBulkMoveLibrary(): void;
  closeMoveLibrary(): void;
  openMountView(cardId: string): void;
  closeMountView(): void;
  openBulkMountSheet(): void;
  closeBulkMountSheet(): void;
  mountCardToView(
    viewId: string,
    cardId: string,
    options?: { parentItemId?: string | null; columnKey?: string },
  ): void;
  unmountViewItem(itemId: string): void;

  // 导航（v10：三栏 + 库 / 文件夹 / 视图上下文）
  /** 切主 Tab；切走时收起浮层、清掉跨视图的选择集。 */
  setActiveTab(tab: AppTab): void;
  openVaultSheet(): void;
  closeVaultSheet(): void;
  /** 切库：清空文件夹 / 视图上下文；抽屉关闭。 */
  selectVault(libraryId: string): void;
  /** 卡片页选中库内文件夹；null = 全部卡片。 */
  selectFolder(folderId: string | null): void;
  /** 回到当前库的「全部卡片」：切到「卡片」Tab。 */
  openVaultCards(libraryId?: string): void;
  /** 进入某个库的视图列表。 */
  openLibrary(libraryId: string): void;
  /** 打开某个视图画布（视图 Tab）。 */
  openView(viewId: string): void;
  /** 从画布退回当前库的视图列表（仍停在「视图」Tab）。 */
  closeView(): void;
  selectViewNode(itemId: string | null): void;
  setCaptureSheetOpen(open: boolean): void;
  /** v9：快速记录默认落点（跟随当前库 / 固定未归类）。 */
  setCaptureTarget(target: CaptureTarget): void;

  // v10：库内文件夹
  openFolderManager(create?: boolean): void;
  openFolderPicker(cardIds: string[]): void;
  closeFolderSheet(): void;
  /** 新建文件夹并切到它；返回新文件夹 id */
  createFolder(title: string): string | null;
  renameFolder(folderId: string, title: string): void;
  deleteFolder(folderId: string): void;
  /** 把一张或多张卡放进 / 移出文件夹（null = 未分组） */
  moveCardsToFolder(cardIds: string[], folderId: string | null): void;
  /** 「我的」热力图：聚焦某天并跳到卡片页 */
  openDayInCards(day: string | null): void;

  // v8 白板 Section / 连线 / 视口 / Heptabase 交互增强
  addBoardSection(
    viewId: string,
    title: string,
    x?: number,
    y?: number,
    parentItemId?: string | null,
  ): string | null;
  groupBoardItemsIntoSection(
    viewId: string,
    itemIds: readonly string[],
    options?: { title?: string; color?: SectionColor; cardHeights?: Readonly<Record<string, number>> },
  ): string | null;
  tidyBoardSection(sectionId: string, cardHeights?: Readonly<Record<string, number>>): void;
  tidyBoardItems(
    viewId: string,
    itemIds: readonly string[],
    mode?: 'grid' | 'row' | 'column',
    cardHeights?: Readonly<Record<string, number>>,
  ): void;
  renameBoardSection(sectionId: string, title: string): void;
  setBoardSectionColor(sectionId: string, color: SectionColor): void;
  setBoardSectionLocked(sectionId: string, locked: boolean): void;
  setBoardSectionParent(sectionId: string, parentSectionId: string | null, x?: number, y?: number): void;
  moveBoardSection(sectionId: string, x: number, y: number): void;
  /** 白板分区改尺寸（右下角拖拽手柄，pointerup 一次提交） */
  resizeBoardSection(sectionId: string, width: number, height: number): void;
  deleteBoardSection(sectionId: string): void;
  updateBoardCardDisplayMode(itemId: string, displayMode: DisplayMode): void;
  resizeBoardCard(itemId: string, width: number | null): void;
  setBoardCardLocked(itemId: string, locked: boolean): void;
  setBoardLocked(viewId: string, locked: boolean): void;
  createBoardCardAt(viewId: string, x: number, y: number, sectionId?: string | null): string | null;
  moveBoardItemToSection(itemId: string, sectionId: string | null, x?: number, y?: number): void;
  moveBoardItemsBatch(
    viewId: string,
    moves: readonly { itemId: string; x: number; y: number; sectionId?: string | null }[],
  ): void;
  unmountViewItems(itemIds: readonly string[]): void;
  addBoardEdge(
    viewId: string,
    fromItemId: string,
    toItemId: string,
    anchors?: { fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor },
  ): void;
  reverseBoardEdge(viewId: string, edgeId: string): void;
  openEdgeLabelEdit(viewId: string, edgeId: string): void;
  closeEdgeLabelEdit(): void;
  updateEdgeLabel(viewId: string, edgeId: string, label: string): void;
  removeBoardEdge(viewId: string, edgeId: string): void;
  setActiveBoardItem(itemId: string | null): void;
  saveViewport(viewId: string, viewport: { x: number; y: number; zoom: number }): void;

  // v8 伴随式卡片仓
  openCardShelf(context: CardShelfContext): void;
  closeCardShelf(): void;
  /** 轻点 +：卡片飞入画布当前视口中心 / 当前激活分区。 */
  insertCardFromShelf(cardId: string): void;
  /** 拖拽上板：落到指定 Section / 导图分支 / 看板列与坐标。 */
  dropCardFromShelf(
    cardId: string,
    target: { sectionId?: string | null; parentItemId?: string | null; x?: number; y?: number; columnKey?: string },
  ): void;

  // 主库管理
  openNewLibrarySheet(moveSelected?: boolean): void;
  closeNewLibrarySheet(): void;
  /** 新建主库；返回新库 id（失败返回 null），方便"新建并归入某张卡"一步到位 */
  createLibrary(title: string, moveSelected: boolean): string | null;
  renameLibrary(libraryId: string, title: string): void;
  deleteLibrary(libraryId: string): void;

  // 视图管理
  openNewViewSheet(): void;
  closeNewViewSheet(): void;
  createView(title: string, viewType: ViewType, pdf?: PdfViewConfig, libraryId?: string): void;
  renameView(viewId: string, title: string): void;
  deleteView(viewId: string): void;
  /** v3.3：更新 PDF 视图阅读页码 */
  setPdfViewPage(viewId: string, page: number): void;
  /** v3.3：在 PDF 视图当前页创建并挂载摘录 / 手写卡 */
  createPdfExcerptCard(input: {
    viewId: string;
    page: number;
    anchorRect?: PdfAnchorRect;
    doc: RichDoc;
  }): { card: NoteCard; item: ViewCardItem } | null;
  /** 轻提示 */
  showToast(message: string): void;
  /** v8：白板分区 → 导图骨架（同主库新建导图并挂好卡片） */
  createMindmapFromBoard(boardViewId: string): void;
  /** v8：导图一级分支 → 白板分区（同主库新建白板并摆好卡片） */
  flattenMindmapToBoard(mindmapViewId: string): void;
  addViewColumn(viewId: string, title: string): void;
  removeViewColumn(viewId: string, columnKey: string): void;
  moveBoardItem(itemId: string, x: number, y: number): void;
  moveKanbanCard(itemId: string, columnKey: string): void;
  /** v10：一次拖动多张 / 同列排序（beforeItemId = 插在它前面；null = 列尾） */
  moveKanbanItems(itemIds: string[], columnKey: string, beforeItemId?: string | null): void;

  // 导图分支（对照 XMind 操作体系）
  addViewNode(parentItemId: string, options?: { openRenameSheet?: boolean; title?: string }): string | null;
  addSiblingViewNode(
    itemId: string,
    options?: { position?: 'after' | 'before'; openRenameSheet?: boolean; title?: string },
  ): string | null;
  renameViewNode(itemId: string, title: string, options?: { silent?: boolean }): void;
  deleteViewNode(itemId: string): void;
  toggleViewNodeCollapse(itemId: string): void;
  setViewNodeColor(itemId: string, color: NodeColor | null): void;
  updateViewNodeStyle(itemId: string, patch: ViewNodeStylePatch): void;
  resetViewNodeStyle(itemId: string): void;
  resetAllViewNodeStyles(viewId: string): void;
  applyNodeStyleToSiblings(itemId: string): void;
  setViewNodeFreePosition(
    itemId: string,
    offset: { x: number; y: number } | null,
    freeSide?: 'left' | 'right' | null,
  ): void;
  resetMindmapFreePositions(viewId: string): void;
  moveViewNode(nodeId: string, targetParentId: string, beforeNodeId?: string | null): void;
  reorderViewNode(nodeId: string, direction: 'up' | 'down'): void;
  duplicateViewNodeSubtree(sourceNodeId: string, targetParentId?: string | null): string | null;
  setMindmapLayout(viewId: string, layout: MindmapLayoutMode): void;
  setMindmapStyle(viewId: string, patch: Partial<MindmapStyleConfig>): void;
  setAllViewNodesCollapsed(viewId: string, collapsed: boolean): void;
  createCardOnMindmapNode(viewId: string, nodeId: string): string | null;
  openRenameItem(itemId: string): void;
  closeRenameItem(): void;

  // v3.2 字体 / 界面模式 / 标签
  /** 字体：跟随系统（默认）/ 晶体字体（打包 Inter + JetBrains Mono） */
  setFontMode(mode: 'system' | 'crystal'): void;
  /** 界面模式：标准（带解释引导）/ 简洁（隐藏所有解释文字） */
  setUiMode(mode: UiMode): void;
  /** 日志流只看某个 #标签；null = 清掉筛选。会同时清日期筛选。 */
  setTagFilter(tag: string | null): void;
  addTagsToCards(cardIds: string[], tags: string[]): void;
  removeTagFromCards(cardIds: string[], tag: string): void;
  renameTag(oldTag: string, newTag: string): void;
  deleteTag(tag: string): void;

  // v3.2 分享 / 导出 / 导入
  openShare(scope: ShareScope): void;
  closeShare(): void;
  /** 导入 Markdown：按 `# 标题` 切卡，目标库 = 当前捕获目标；返回新建卡片数 */
  importMarkdown(text: string, fileName?: string): number;
  /** 恢复 JSON 备份（导出数据的 { app, data } 包或裸 CrystalDb）；成功后整库替换 */
  restoreBackup(text: string): boolean;

  // v3.2 看板待办列
  setKanbanColumnKind(viewId: string, columnKey: string, kind: 'todo' | null): void;
  /** 勾选 / 取消勾选一条待办（不压历史） */
  toggleKanbanTodo(itemId: string): void;
  /** 在待办列底部快速加一条待办（造卡 + 挂列 + 置顶在该列） */
  addKanbanTodo(viewId: string, columnKey: string, title: string): void;
  renameViewColumn(viewId: string, columnKey: string, title: string): void;

  // v3.2 导图卡片
  /** 把叶子卡移到另一个分支 / 同分支的某个位置（beforeItemId 为空 = 追加） */
  moveViewCardToNode(itemId: string, targetNodeId: string, beforeItemId?: string | null): void;
  /** 导图叶片显示比例 0.7–1.4（浏览状态，不压历史） */
  setMindmapCardScale(viewId: string, scale: number): void;

  // 面板 / 设置 / 搜索 / AI / 数据
  setSelectedDateFilter(day: string | null): void;
  openAiSheet(options?: AiLaunchOptions): void;
  clearAiLaunch(): void;
  closeAiSheet(): void;
  runCraftsman(output: CraftOutput, prompt: string): Promise<void>;
  applyAiProposal(
    proposal: AiProposal,
    selectedIds?: readonly string[],
  ): {
    ok: boolean;
    summary: string;
    createdCardIds: string[];
    createdLibraryIds: string[];
    createdViewIds: string[];
    affectedViewId?: string;
    affectedLibraryId?: string;
  };
  crystallizeTextToCard(input: {
    title: string;
    markdown: string;
    prompt: string;
    sourceCardIds?: string[];
    model?: string;
  }): string | null;
  openCardFromAi(cardId: string): void;
  openSettings(): void;
  closeSettings(): void;
  openSearch(): void;
  closeSearch(): void;
  detachCard(cardId: string): void;
  minimizeDetached(minimized: boolean): void;
  closeDetached(): void;
  issueToast(message: string, undoable?: boolean): void;
  reportError(message: string): void;
  undo(): void;
  retrySave(): void;
  setPreviewWidth(width: PreviewWidth): void;
  setAiMode(mode: AiPrefs['mode']): void;
  setAiKey(key: string): void;
  setAiModel(model: string): void;
  setAiBaseUrl(baseUrl: string): void;
  setAiPrefs(patch: Partial<AiPrefs>): void;
  // 桌面工作台导航与右栏控制
  openAllStream(): void;
  openLibrariesOverview(): void;
  toggleDesktopSidebar(): void;
  setDesktopRightDock(mode: DesktopRightDock): void;
  exportData(): void;
  resetStarter(): void;
  resetSeed(): void;
  clearAll(): void;
  // P0-1 本地 Vault 与 WebDAV 同步
  switchToVault(path: string, mode: 'migrate' | 'open'): Promise<boolean>;
  disconnectVault(): Promise<boolean>;
  syncWebDav(): Promise<boolean>;
  // P0-2 顺序阅读 / 成文模式
  setViewDisplayMode(mode: ViewDisplayMode): void;
  // P1-3 PDF 当前阅读页码同步（供 AI 上下文）
  setActivePdfPage(page: number | null): void;
  // P1-4 键盘流 [[ 双链快捷新建卡片（返回新建卡片 ID）
  createQuickNoteCard(title: string): string | null;
}

export interface AppContextValue {
  state: AppState;
  actions: AppActions;
  view: ViewModel;
}

export interface AppDbContextValue {
  db: CrystalDb;
  view: ViewModel;
}

export interface CaptureDraftContextValue {
  captureText: string;
  setCaptureText(text: string): void;
}

const AppContext = createContext<AppContextValue | null>(null);
const AppActionsContext = createContext<AppActions | null>(null);
const AppDbContext = createContext<AppDbContextValue | null>(null);
const CaptureDraftContext = createContext<CaptureDraftContextValue | null>(null);
const ToastContext = createContext<ToastState | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => createInitialState(emptyDb()));
  // 高频独立通道：随手记草稿与 Toast 脱离全局 AppContext，避免每次敲字或提示消失触发全树重渲染
  const [captureText, setCaptureTextState] = useState('');
  const captureTextRef = useRef('');
  const [toast, setToast] = useState<ToastState | null>(null);
  const repoRef = useRef<CrystalRepository | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  /** 待写盘的防抖延迟：普通内容修改 140ms；仅视口/浏览态变更放宽到 900ms（若已有高优内容修改在排队则保持短延迟） */
  const pendingSaveDelayRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastSavedRef = useRef<CrystalDb | null>(null);
  /** 本次打开编辑器后是否已压过快照：第一次编辑可撤销，之后的自动保存不刷历史栈 */
  const editorCheckpointRef = useRef(false);
  const latestRef = useRef(state);
  latestRef.current = state;

  // -------------------------------------------------------------------------
  // 提示条
  // -------------------------------------------------------------------------
  const issueToast = useCallback((message: string, undoable = false) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const nextToast: ToastState = { id: Date.now(), message, undoable, tone: 'default' };
    setToast(nextToast);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const errorToast = useCallback((message: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const nextToast: ToastState = { id: Date.now(), message, undoable: false, tone: 'error' };
    setToast(nextToast);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 5200);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  const reportError = useCallback((message: string) => errorToast(message), [errorToast]);

  // -------------------------------------------------------------------------
  // 落盘
  // -------------------------------------------------------------------------
  const persist = useCallback(
    async (db: CrystalDb) => {
      const repo = repoRef.current;
      if (!repo) return;
      // 装载完成前不写盘：此时 latestRef 里还是 emptyDb，flush 会把磁盘清空
      if (!latestRef.current.ui.hydrated) return;
      dispatch({ type: 'saving', saving: 'saving', error: null });
      try {
        await repo.replaceAll(db);
        lastSavedRef.current = db;
        dispatch({ type: 'saving', saving: 'saved', error: null });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        dispatch({ type: 'saving', saving: 'error', error: message });
        errorToast(`本地写入失败：${message}。数据仍在内存中，请先导出备份。`);
      }
    },
    [errorToast],
  );

  // 首次装载：IndexedDB → 没有就装种子；失败回退内存并明确提示
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let fallbackReason: string | null = null;
      try {
        const created = await createRepository();
        const repo = created.repository;
        fallbackReason = created.fallbackReason;

        const loaded = await repo.loadAll();
        let db: CrystalDb;
        if (loaded) {
          // 先迁移再验收：旧库（v1–v3）的 schemaVersion=3 是历史事实，不是坏数据
          db = normalizeDb(loaded);
          const errors = checkInvariants(db);
          if (errors.length > 0) console.error('[crystal] 数据校验未通过：', errors);
          // 关键：刚读出来的库就是磁盘上的版本，不能触发一次"启动即全库重写"
          lastSavedRef.current = db;
        } else {
          db = normalizeDb(buildStarterDb());
          await repo.replaceAll(db);
          lastSavedRef.current = db;
        }
        // 未来时间的卡片会永远压在时间流顶部（用户刚记的反而沉底）：装载时压回过去，
        // 修完立刻写回磁盘，避免每次启动都依赖"库里有未来时间"这个异常状态。
        const repaired = repairFutureCaptures(db);
        if (repaired !== db) {
          db = repaired;
          await repo.replaceAll(db);
          lastSavedRef.current = db;
        }
        // 一次性无损写入「产品实战 · 0→1」真实场景白板与导图示例（不覆盖已有数据；若用户后续删除不会重复灌入）
        if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
          const SCENARIO_SEED_FLAG = 'lumir:scenario-pack:indie-v2';
          try {
            if (!window.localStorage.getItem(SCENARIO_SEED_FLAG)) {
              const upgradeFromV1 = window.localStorage.getItem('lumir:scenario-pack:indie-v1') === '1';
              const merged = repairFutureCaptures(
                mergeScenarioPackIntoDb(db, new Date(), { refreshBoardLayout: upgradeFromV1 }),
              );
              if (merged !== db && checkInvariants(merged).length === 0) {
                db = merged;
                await repo.replaceAll(db);
                lastSavedRef.current = db;
              }
              window.localStorage.setItem(SCENARIO_SEED_FLAG, '1');
            }
          } catch {
            // localStorage 不可用时静默跳过，不影响正常启动
          }
        }
        if (cancelled) return;
        // 只有"读成功"后才把仓储交给后续落盘；装载窗口内的 flush 不得写盘
        repoRef.current = repo;
        dispatch({
          type: 'hydrate',
          db,
          fallbackReason,
          storageKind: repo.kind,
          vaultPath: created.vaultPath,
        });
      } catch (error) {
        if (cancelled) return;
        const reason = error instanceof Error ? error.message : String(error);
        // 读失败（不是"没有数据"）：退回内存仓储，绝不把种子写回磁盘覆盖读不出来的旧库
        const db = repairFutureCaptures(normalizeDb(buildStarterDb()));
        const memory = new MemoryRepository(db);
        await memory.init();
        repoRef.current = memory;
        lastSavedRef.current = db;
        dispatch({
          type: 'hydrate',
          db,
          fallbackReason: fallbackReason ?? reason,
          storageKind: 'memory',
          vaultPath: null,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // db 变化 → 防抖落盘（内容修改 140ms，视口/纯浏览态 900ms）
  useEffect(() => {
    if (!state.ui.hydrated || !repoRef.current) return;
    if (lastSavedRef.current === state.db) return;
    const delayMs = pendingSaveDelayRef.current ?? 140;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      pendingSaveDelayRef.current = null;
      void persist(latestRef.current.db);
    }, delayMs);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [state.db, state.ui.hydrated, persist]);

  // 页面隐藏 / 关闭前补一次保存，同时立即刷出延迟队列中的 Markdown 镜像
  useEffect(() => {
    const flush = () => {
      if (!latestRef.current.ui.hydrated) return;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingSaveDelayRef.current = null;
      const repo = repoRef.current;
      const db = latestRef.current.db;
      if (!repo) return;
      if (lastSavedRef.current !== db) {
        void persist(db).then(() => repo.flush?.());
      } else {
        void repo.flush?.();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [persist]);

  // -------------------------------------------------------------------------
  // 提交工具
  // -------------------------------------------------------------------------
  const commit = useCallback(
    (db: CrystalDb, pushHistory = true, options?: { lowPrioritySave?: boolean }) => {
      // React 的 dispatch 是异步的：同一次事件里连续调两个 action 时，第二个必须看到第一个写入的 db，
      // 否则「新建主库 + 把卡片归入新库」这类组合动作会读到旧快照而静默失败（UI 实测踩过）。
      // 这里只更新 latestRef（供本事件内的后续读写），历史栈仍由 reducer 基于真实 state 计算。
      if (latestRef.current.db !== db) {
        latestRef.current = { ...latestRef.current, db };
        const nextDelay = options?.lowPrioritySave ? 900 : 140;
        pendingSaveDelayRef.current =
          pendingSaveDelayRef.current === null
            ? nextDelay
            : Math.min(pendingSaveDelayRef.current, nextDelay);
      }
      dispatch({ type: 'commit', db, pushHistory });
    },
    [],
  );

  const patchUi = useCallback((patch: Partial<UiState>) => {
    // 同步镜像到 latestRef：同一事件里连续动作（例如 AI 防并发读 aiRunning、切库后立刻建视图）
    // 必须看到刚写入的 UI，而不是上一帧的旧值。reducer 仍负责真实 state。
    latestRef.current = {
      ...latestRef.current,
      ui: { ...latestRef.current.ui, ...patch },
    };
    dispatch({ type: 'ui', patch });
  }, []);

  const patchPrefs = useCallback((patch: Partial<Prefs>) => {
    // 走 reducer 而不是读 latestRef：同一事件里可能先 commit(db) 再改 prefs，
    // 读外部 ref 会拿到旧快照，把刚写入的数据覆盖回去。
    // 同时乐观更新 latestRef.prefs：紧跟其后的动作（例如新建库后立刻归库）要基于新导航状态计算。
    latestRef.current = {
      ...latestRef.current,
      db: setPrefs(latestRef.current.db, patch),
    };
    dispatch({ type: 'prefs', patch });
  }, []);

  const undo = useCallback(() => {
    if (latestRef.current.history.length === 0) {
      issueToast('没有可撤销的操作');
      return;
    }
    dismissToast();
    dispatch({ type: 'undo' });
  }, [dismissToast, issueToast]);

  // -------------------------------------------------------------------------
  // 派生视图
  // -------------------------------------------------------------------------
  const view = useMemo<ViewModel>(() => {
    const db = state.db;
    const libraries = selectLibraries(db);
    const nav = resolveNavContext(db);
    const currentVault = selectLibrary(db, nav.currentVaultId) ?? selectUncategorizedLibrary(db);
    const selectedNode = nav.selectedNodeId ? selectViewNodeById(db, nav.selectedNodeId) : undefined;
    const selectedDay = db.prefs.selectedDateFilter ?? null;

    return {
      libraries,
      userLibraries: selectUserLibraries(db),
      uncategorized: selectUncategorizedLibrary(db),
      currentVaultId: nav.currentVaultId,
      currentVault,
      currentVaultViews: selectLibraryViews(db, nav.currentVaultId),
      currentFolderId: nav.currentFolderId,
      currentFolder: nav.currentFolder,
      currentViewId: nav.currentViewId,
      currentView: nav.currentView,
      activeTab: state.ui.activeTab,
      selectedNodeId: nav.selectedNodeId,
      selectedNode: selectedNode ?? null,
      inboxCount: selectInboxCount(db),
      selectedCards: selectCards(db, state.ui.selectedCardIds),
      selectedDayCount: selectedDay ? selectSelectedDayCount(db, selectedDay) : 0,
    };
  }, [state.db, state.ui.selectedCardIds, state.ui.activeTab]);

  // -------------------------------------------------------------------------
  // 卡片：捕获 / 编辑 / 删除
  // -------------------------------------------------------------------------
  const setCaptureText = useCallback((text: string) => {
    captureTextRef.current = text;
    setCaptureTextState(text);
  }, []);

  const sendCapture = useCallback(() => {
    const current = latestRef.current;
    const text = captureTextRef.current.trim();
    if (!text) return;
    const capturedDate = toTimestamp(new Date());
    const libraryId = captureTargetLibraryId(current.db);
    const folderId = captureFolderId(current.db, libraryId, current.ui.activeTab === 'cards');
    let nextDb = current.db;

    // 快记直接落成一张文档卡：一行一块；Markdown（# 标题 / - 列表 / - [ ] 待办 /
    // > 引用 / | 表格 |）在解析时自动成块。
    const normalizedText = text.replace(/\r\n/g, '\n');
    const card = makeRichNoteCard({ markdown: normalizedText, capturedDate, libraryId, folderId });

    nextDb = insertCard(nextDb, card);

    // 记录卡不属于正在筛选的那一天 → 取消筛选，让用户看见刚记的东西
    if (
      current.db.prefs.selectedDateFilter &&
      current.db.prefs.selectedDateFilter !== dayKeyOfTimestamp(capturedDate)
    ) {
      nextDb = setPrefs(nextDb, { selectedDateFilter: null });
    }

    commit(nextDb, true);
    setCaptureText('');
    // 书写面开着时，反馈由它自己给（按钮旁的对勾 +「已记下」）；
    // 不再从底部弹一条会被遮罩盖住的 Toast，避免"点了没反应"的错觉。
    if (current.ui.captureSheetOpen) return;
    const todayAfter = selectTodayCount(nextDb);
    const library = selectLibrary(nextDb, libraryId);
    issueToast(
      libraryId === UNCATEGORIZED_LIB_ID || !library
        ? `已存入「未归类」（今日第 ${todayAfter} 条）`
        : `已存入「${library.title}」主库（今日第 ${todayAfter} 条）`,
    );
  }, [commit, issueToast, setCaptureText]);

  /**
   * 编辑器自动保存。第一次提交带一次撤销快照（回到打开编辑器之前），
   * 之后只更新内容，不把 100 次自动保存塞满撤销栈。
   */
  const updateCardDoc = useCallback(
    (cardId: string, blocks: readonly RichBlock[]) => {
      const db = latestRef.current.db;
      const card = selectCard(db, cardId);
      if (!card || card.cardType !== 'note') return;
      const next = updateCardDocOp(db, cardId, blocks);
      if (next === db) return;
      const pushHistory = !editorCheckpointRef.current;
      editorCheckpointRef.current = true;
      commit(next, pushHistory);
    },
    [commit],
  );

  const openEditor = useCallback(
    (cardId: string, mode?: EditorMode) => {
      const latest = latestRef.current;
      const card = selectCard(latest.db, cardId);
      if (!card || card.triageStatus === 'trashed') return;
      editorCheckpointRef.current = false;
      // Notion 桌面端默认语义：显式传 'peek' 用右侧伴随预览，否则直接进入中央卡片整页
      const resolvedMode: EditorMode = mode ?? 'full';
      const currentDock = latest.ui.desktopRightDock;
      let nextDock: DesktopRightDock = currentDock;
      if (resolvedMode === 'full') {
        // 进入中央卡片整页：如果右栏原本在显示编辑器，收起避免双份展示；如果开着 AI/并排，则保留纯 AI 在右侧对照
        if (currentDock === 'editor') nextDock = 'closed';
        else if (currentDock === 'split') nextDock = 'ai';
      } else {
        // 侧栏预览模式：打开右侧编辑器（已并排则保持并排）
        if (currentDock === 'closed' || currentDock === 'ai') nextDock = 'editor';
      }
      patchUi({
        editorCardId: cardId,
        editorMode: resolvedMode,
        desktopRightDock: nextDock,
        aiSheetOpen: nextDock === 'ai' || nextDock === 'split',
        composerCardId: null,
        cardShelf: null,
        libraryPopover: null,
        captureSheetOpen: false,
        isVaultSheetOpen: false,
        folderSheet: null,
      });
    },
    [patchUi],
  );

  const setEditorMode = useCallback(
    (mode: EditorMode) => {
      const latest = latestRef.current;
      if (!latest.ui.editorCardId) return;
      if (mode === 'peek') {
        const nextDock: DesktopRightDock =
          latest.ui.desktopRightDock === 'ai' || latest.ui.desktopRightDock === 'split'
            ? 'split'
            : 'editor';
        patchUi({
          editorMode: 'peek',
          desktopRightDock: nextDock,
          aiSheetOpen: nextDock === 'split',
        });
        return;
      }
      // peek → full：提升为中央卡片整页；若右栏原本是 editor 则收起，split 则收敛为纯 AI 伴随栏
      const nextDock: DesktopRightDock =
        latest.ui.desktopRightDock === 'split'
          ? 'ai'
          : latest.ui.desktopRightDock === 'editor'
            ? 'closed'
            : latest.ui.desktopRightDock;
      patchUi({
        editorMode: 'full',
        desktopRightDock: nextDock,
        aiSheetOpen: nextDock === 'ai',
      });
    },
    [patchUi],
  );

  /**
   * 底部输入 → 放大：草稿先落成一张卡片（所以时间流最前面立刻能看到），
   * 再把这张卡交给全屏文档编辑器继续写。空草稿也允许 —— 等于"新建一篇"，
   * 关闭时如果还是空文档，closeEditor 会把这张空卡撤掉，不留空记录。
   */
  const openComposer = useCallback(() => {
    const current = latestRef.current;
    const markdown = captureTextRef.current.replace(/\r\n/g, '\n').trim();
    const capturedDate = toTimestamp(new Date());
    const libraryId = captureTargetLibraryId(current.db);
    const folderId = captureFolderId(current.db, libraryId, current.ui.activeTab === 'cards');
    const card = makeRichNoteCard({ markdown, capturedDate, libraryId, folderId });

    let nextDb = insertCard(current.db, card);
    if (
      current.db.prefs.selectedDateFilter &&
      current.db.prefs.selectedDateFilter !== dayKeyOfTimestamp(capturedDate)
    ) {
      nextDb = setPrefs(nextDb, { selectedDateFilter: null });
    }

    editorCheckpointRef.current = false;
    commit(nextDb, true);
    setCaptureText('');
    const nextDock: DesktopRightDock =
      current.ui.desktopRightDock === 'split'
        ? 'ai'
        : current.ui.desktopRightDock === 'editor'
          ? 'closed'
          : current.ui.desktopRightDock;
    patchUi({
      editorCardId: card.id,
      editorMode: 'full',
      composerCardId: card.id,
      desktopRightDock: nextDock,
      aiSheetOpen: nextDock === 'ai',
      isVaultSheetOpen: false,
      captureSheetOpen: false,
    });
  }, [commit, patchUi, setCaptureText]);

  const closeEditor = useCallback(() => {
    const current = latestRef.current;
    const { editorCardId, composerCardId } = current.ui;
    // 放大新建的草稿一个字都没写：撤掉空卡，别在时间流里留一条空记录。
    // 不压历史（false）：撤销应该回到"打开编辑器之前"，而不是把空卡又变回来。
    if (composerCardId && composerCardId === editorCardId) {
      const draft = selectCard(current.db, composerCardId);
      if (draft && draft.cardType === 'note' && !docHasContent(draft.payload.doc)) {
        commit(removeCard(current.db, composerCardId), false);
      }
    }
    const nextDock: DesktopRightDock =
      current.ui.desktopRightDock === 'split'
        ? 'ai'
        : current.ui.desktopRightDock === 'editor'
          ? 'closed'
          : current.ui.desktopRightDock;
    patchUi({ editorCardId: null, composerCardId: null, editorMode: 'peek', desktopRightDock: nextDock });
  }, [commit, patchUi]);

  const copyCardMarkdown = useCallback(
    async (cardId: string) => {
      const card = selectCard(latestRef.current.db, cardId);
      if (!card || card.cardType !== 'note') return;
      const markdown = card.payload.md ?? markdownFromDoc(card.payload.doc);
      if (!markdown.trim()) {
        errorToast('这张卡还没有可复制的正文');
        return;
      }
      try {
        await writeClipboard(markdown);
        issueToast('已复制为 Markdown');
      } catch (error) {
        errorToast(`复制失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [errorToast, issueToast],
  );

  const updateTableCell = useCallback(
    (cardId: string, blockId: string, rowIndex: number, colIndex: number, value: string) => {
      commit(updateTableCellOp(latestRef.current.db, cardId, blockId, rowIndex, colIndex, value), false);
    },
    [commit],
  );

  const addTableRow = useCallback(
    (cardId: string, blockId: string, row?: string[]) => {
      commit(appendTableRow(latestRef.current.db, cardId, blockId, row), true);
      if (row) issueToast('测算结果已写入表格，所有引用处实时同步');
    },
    [commit, issueToast],
  );

  const updateWidgetState = useCallback(
    (cardId: string, nextState: Record<string, number | string>) => {
      commit(updateWidgetStateOp(latestRef.current.db, cardId, nextState), false);
    },
    [commit],
  );

  const togglePinCard = useCallback(
    (cardId: string) => {
      const db = latestRef.current.db;
      const card = selectCard(db, cardId);
      if (!card) return;
      const nextPinned = card.pinnedAt === undefined;
      const next = setCardPinnedOp(db, cardId, nextPinned);
      if (next === db) return;
      commit(next, true);
      issueToast(nextPinned ? '已置顶' : '已取消置顶', true);
    },
    [commit, issueToast],
  );

  const deleteCard = useCallback(
    (cardId: string) => {
      const current = latestRef.current;
      const card = selectCard(current.db, cardId);
      if (!card) return;
      const nextDb = removeCard(current.db, cardId);
      commit(nextDb, true);
      patchUi({
        selectedCardIds: current.ui.selectedCardIds.filter((id) => id !== cardId),
        detachedCardId: current.ui.detachedCardId === cardId ? null : current.ui.detachedCardId,
        editorCardId: current.ui.editorCardId === cardId ? null : current.ui.editorCardId,
        composerCardId: current.ui.composerCardId === cardId ? null : current.ui.composerCardId,
        movingCardId: current.ui.movingCardId === cardId ? null : current.ui.movingCardId,
        mountingCardId: current.ui.mountingCardId === cardId ? null : current.ui.mountingCardId,
      });
      issueToast('已删除卡片及其视图挂载', true);
    },
    [commit, issueToast, patchUi],
  );

  const writeWidgetRow = useCallback(
    (cardId: string, row: string[]) => {
      const db = latestRef.current.db;
      const result = appendRowToBoundTable(db, cardId, row);
      if (result.blocked === 'no_binding') {
        errorToast('这张交互卡还没有绑定数据表');
        return;
      }
      if (result.blocked === 'read_only') {
        errorToast('绑定权限为只读，不能回写表格');
        return;
      }
      if (result.blocked === 'no_table') {
        errorToast('绑定的文档里找不到表格块');
        return;
      }
      const target = result.targetCardId ? selectCard(db, result.targetCardId) : undefined;
      commit(result.db, true);
      issueToast(
        target && target.cardType === 'note'
          ? `已写入「${cardLabel(target)}」，所有引用处实时同步`
          : '已写入绑定表格',
      );
    },
    [commit, errorToast, issueToast],
  );

  const toggleSelectCard = useCallback((cardId: string) => dispatch({ type: 'toggleSelect', cardId }), []);
  /** v8 长按 350ms 进入多选：以这张卡为起点，卡片上滑出复选框。 */
  const startSelection = useCallback((cardId: string) => dispatch({ type: 'selectOnly', cardId }), []);
  const setSelectedCards = useCallback(
    (cardIds: string[]) => dispatch({ type: 'selectMany', cardIds }),
    [],
  );
  const clearSelection = useCallback(() => dispatch({ type: 'clearSelect' }), []);

  // -------------------------------------------------------------------------
  // 主库 / 跨库
  // -------------------------------------------------------------------------
  const moveCardToLibrary = useCallback(
    (cardId: string, libraryId: string) => {
      const db = latestRef.current.db;
      const card = selectCard(db, cardId);
      const library = selectLibrary(db, libraryId);
      if (!card || !library) return;
      const next = moveCardToLibraryOp(db, cardId, libraryId);
      commit(next, true);
      patchUi({ movingCardId: null, libraryPopover: null });
      issueToast(`主库已设为「${library.icon} ${library.title}」`);
    },
    [commit, issueToast, patchUi],
  );

  /** 多选工具栏：批量归入同一个主库（一次提交、一个撤销点）。 */
  const moveSelectedToLibrary = useCallback(
    (libraryId: string) => {
      const current = latestRef.current;
      const library = selectLibrary(current.db, libraryId);
      if (!library) return;
      let nextDb = current.db;
      let moved = 0;
      for (const cardId of current.ui.selectedCardIds) {
        const card = selectCard(nextDb, cardId);
        if (!card || card.libraryId === libraryId) continue;
        nextDb = moveCardToLibraryOp(nextDb, cardId, libraryId);
        moved += 1;
      }
      if (moved === 0) {
        patchUi({ movingBulk: false, movingCardId: null });
        return;
      }
      commit(nextDb, true);
      patchUi({ movingBulk: false, movingCardId: null, selectedCardIds: [] });
      issueToast(`已把 ${moved} 张卡片归入「${library.icon} ${library.title}」`, true);
    },
    [commit, issueToast, patchUi],
  );

  const openMoveLibrary = useCallback(
    (cardId: string) => {
      if (!selectCard(latestRef.current.db, cardId)) return;
      patchUi({ movingCardId: cardId, libraryPopover: null, movingBulk: false, mountingCardId: null });
    },
    [patchUi],
  );

  /** v8 轻量主库 Popover：坐标是点按时胶囊的 client 坐标，渲染层负责夹在视口内。 */
  const openLibraryPopover = useCallback(
    (cardId: string, x: number, y: number) => {
      if (!selectCard(latestRef.current.db, cardId)) return;
      patchUi({ libraryPopover: { cardId, x, y } });
    },
    [patchUi],
  );
  const closeLibraryPopover = useCallback(() => patchUi({ libraryPopover: null }), [patchUi]);
  const openBulkMoveLibrary = useCallback(
    () => patchUi({ movingBulk: true, movingCardId: null, mountingCardId: null }),
    [patchUi],
  );
  const closeMoveLibrary = useCallback(() => patchUi({ movingCardId: null, movingBulk: false }), [patchUi]);

  const openMountView = useCallback(
    (cardId: string) => {
      if (!selectCard(latestRef.current.db, cardId)) return;
      patchUi({ mountingCardId: cardId, movingCardId: null });
    },
    [patchUi],
  );
  const closeMountView = useCallback(() => patchUi({ mountingCardId: null }), [patchUi]);
  const openBulkMountSheet = useCallback(
    () => patchUi({ mountSheetOpen: true, mountingCardId: null, movingCardId: null }),
    [patchUi],
  );
  const closeBulkMountSheet = useCallback(() => patchUi({ mountSheetOpen: false }), [patchUi]);

  const mountCardToViewAction = useCallback(
    (
      viewId: string,
      cardId: string,
      options?: { parentItemId?: string | null; columnKey?: string; sectionId?: string | null; x?: number; y?: number },
    ) => {
      const db = latestRef.current.db;
      const card = selectCard(db, cardId);
      const targetView = selectView(db, viewId);
      if (!card || !targetView) return;
      const result = mountCardToView(db, viewId, cardId, options);
      if (result.reason === 'duplicate') {
        issueToast(`该卡片已在「${targetView.title}」中`);
        return;
      }
      if (result.reason !== 'ok' || result.item === null) {
        errorToast('挂载失败：视图或卡片已不存在');
        return;
      }
      commit(result.db, true);
      const crossLibrary = targetView.libraryId !== card.libraryId;
      issueToast(
        crossLibrary
          ? `已跨库引用至「${targetView.title}」（与原库实时同步）`
          : `已挂载到「${targetView.title}」`,
      );
    },
    [commit, errorToast, issueToast],
  );

  /** 多选工具栏：批量挂载到同一个视图（跨库则形成软引用）。 */
  const mountSelectedToView = useCallback(
    (viewId: string) => {
      const current = latestRef.current;
      const targetView = selectView(current.db, viewId);
      if (!targetView) return;
      let nextDb = current.db;
      let mounted = 0;
      let crossLibrary = false;
      for (const cardId of current.ui.selectedCardIds) {
        const card = selectCard(nextDb, cardId);
        if (!card) continue;
        const result = mountCardToView(nextDb, viewId, cardId, {});
        if (result.reason !== 'ok') continue;
        nextDb = result.db;
        mounted += 1;
        if (targetView.libraryId !== card.libraryId) crossLibrary = true;
      }
      if (mounted === 0) {
        patchUi({ mountSheetOpen: false });
        issueToast('选中的卡片都已在目标视图里');
        return;
      }
      commit(nextDb, true);
      patchUi({ mountSheetOpen: false, selectedCardIds: [] });
      issueToast(
        crossLibrary
          ? `已把 ${mounted} 张卡片跨库引用到「${targetView.title}」`
          : `已把 ${mounted} 张卡片挂载到「${targetView.title}」`,
        true,
      );
    },
    [commit, issueToast, patchUi],
  );

  /** 多选工具栏：批量删除（一个撤销点）。 */
  const deleteSelected = useCallback(() => {
    const current = latestRef.current;
    const ids = current.ui.selectedCardIds;
    if (ids.length === 0) return;
    const removed = new Set(ids);
    let nextDb = current.db;
    for (const cardId of ids) nextDb = removeCard(nextDb, cardId);
    commit(nextDb, true);
    // 只清掉"确实被删掉"的浮层目标：批量删 B/C 不应关掉正在编辑的 A
    patchUi({
      selectedCardIds: [],
      detachedCardId:
        current.ui.detachedCardId && removed.has(current.ui.detachedCardId) ? null : current.ui.detachedCardId,
      editorCardId:
        current.ui.editorCardId && removed.has(current.ui.editorCardId) ? null : current.ui.editorCardId,
      composerCardId:
        current.ui.composerCardId && removed.has(current.ui.composerCardId) ? null : current.ui.composerCardId,
      movingCardId:
        current.ui.movingCardId && removed.has(current.ui.movingCardId) ? null : current.ui.movingCardId,
      mountingCardId:
        current.ui.mountingCardId && removed.has(current.ui.mountingCardId) ? null : current.ui.mountingCardId,
    });
    issueToast(`已删除 ${ids.length} 张卡片（含全部视图挂载）`, true);
  }, [commit, issueToast, patchUi]);

  const unmountViewItem = useCallback(
    (itemId: string) => {
      const db = latestRef.current.db;
      const next = unmountViewItemOp(db, itemId);
      if (next === db) return;
      commit(next, true);
      issueToast('已从当前视图移出（主库原卡保留）', true);
    },
    [commit, issueToast],
  );

  // -------------------------------------------------------------------------
  // v8 白板 Section / 连线 / 视口 / Heptabase 交互增强
  // -------------------------------------------------------------------------
  const addBoardSection = useCallback(
    (viewId: string, title: string, x = 48, y = 48, parentItemId: string | null = null): string | null => {
      const result = createBoardSectionOp(latestRef.current.db, { viewId, title, x, y, parentItemId });
      if (!result.section) {
        errorToast('只能在白板里新建分区');
        return null;
      }
      commit(result.db, true);
      issueToast(
        result.section.parentItemId
          ? `已新建子分区「${result.section.title}」`
          : `已新建分区「${result.section.title}」`,
      );
      return result.section.id;
    },
    [commit, errorToast, issueToast],
  );

  const groupBoardItemsIntoSection = useCallback(
    (
      viewId: string,
      itemIds: readonly string[],
      options?: { title?: string; color?: SectionColor; cardHeights?: Readonly<Record<string, number>> },
    ): string | null => {
      const current = latestRef.current;
      const targetView = selectView(current.db, viewId);
      const result = groupBoardItemsIntoSectionOp(current.db, viewId, itemIds, options);
      if (!result.section) return null;
      let nextDb = result.db;
      // 「整理即归库」：把未归类卡片成组进某个真实主库的分区时，自动归入该主库
      if (targetView && targetView.libraryId !== UNCATEGORIZED_LIB_ID) {
        const idSet = new Set(itemIds);
        for (const item of current.db.viewItems) {
          if (item.itemKind !== 'card' || !idSet.has(item.id)) continue;
          const card = selectCard(nextDb, item.cardId);
          if (card && card.libraryId === UNCATEGORIZED_LIB_ID) {
            nextDb = moveCardToLibraryOp(nextDb, card.id, targetView.libraryId);
          }
        }
      }
      commit(nextDb, true);
      dispatch({ type: 'clearSelect' });
      issueToast(`已将 ${itemIds.length} 张卡片成组为分区`, true);
      return result.section.id;
    },
    [commit, issueToast],
  );

  const tidyBoardSection = useCallback(
    (sectionId: string, cardHeights?: Readonly<Record<string, number>>) => {
      const db = latestRef.current.db;
      const next = tidyBoardSectionOp(db, sectionId, cardHeights);
      if (next === db) return;
      commit(next, true);
      issueToast('已整齐排列分区内卡片', true);
    },
    [commit, issueToast],
  );

  const renameBoardSection = useCallback(
    (sectionId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      commit(renameBoardSectionOp(latestRef.current.db, sectionId, trimmed), true);
    },
    [commit],
  );

  const setBoardSectionColor = useCallback(
    (sectionId: string, color: SectionColor) => {
      commit(updateBoardSectionOp(latestRef.current.db, sectionId, { color }), true);
    },
    [commit],
  );

  const setBoardSectionLocked = useCallback(
    (sectionId: string, locked: boolean) => {
      const db = latestRef.current.db;
      const next = updateBoardSectionOp(db, sectionId, { locked });
      if (next === db) return;
      commit(next, true);
      issueToast(locked ? '已锁定分区位置与尺寸' : '已解锁分区');
    },
    [commit, issueToast],
  );

  const setBoardSectionParent = useCallback(
    (sectionId: string, parentSectionId: string | null, x?: number, y?: number) => {
      const db = latestRef.current.db;
      const next = setBoardSectionParentOp(db, sectionId, parentSectionId, x, y);
      if (next === db) return;
      commit(next, true);
      if (parentSectionId) {
        const parent = next.viewItems.find((entry) => entry.id === parentSectionId);
        const parentTitle = parent && parent.itemKind === 'section' ? parent.title : '父分区';
        issueToast(`已嵌套进「${parentTitle}」`, true);
      } else {
        issueToast('已移出父分区，变为顶层分区', true);
      }
    },
    [commit, issueToast],
  );

  const updateBoardCardDisplayMode = useCallback(
    (itemId: string, displayMode: DisplayMode) => {
      const db = latestRef.current.db;
      const next = updateBoardCardItemOp(db, itemId, { displayMode });
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const resizeBoardCard = useCallback(
    (itemId: string, width: number | null) => {
      const db = latestRef.current.db;
      const next = updateBoardCardItemOp(db, itemId, { width });
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const setBoardCardLocked = useCallback(
    (itemId: string, locked: boolean) => {
      const db = latestRef.current.db;
      const next = updateBoardCardItemOp(db, itemId, { locked });
      if (next === db) return;
      commit(next, true);
      issueToast(locked ? '已锁定卡片位置' : '已解锁卡片');
    },
    [commit, issueToast],
  );

  const tidyBoardItems = useCallback(
    (
      viewId: string,
      itemIds: readonly string[],
      mode: 'grid' | 'row' | 'column' = 'grid',
      cardHeights?: Readonly<Record<string, number>>,
    ) => {
      const db = latestRef.current.db;
      const next = tidyBoardItemsOp(db, viewId, itemIds, mode, cardHeights);
      if (next === db) return;
      commit(next, true);
      issueToast('已整齐排列选中卡片', true);
    },
    [commit, issueToast],
  );

  const setBoardLocked = useCallback(
    (viewId: string, locked: boolean) => {
      const db = latestRef.current.db;
      const next = setBoardLockedOp(db, viewId, locked);
      if (next === db) return;
      commit(next, false);
      issueToast(locked ? '已锁定白板布局（只读防误拖）' : '已解锁白板布局');
    },
    [commit, issueToast],
  );

  const createBoardCardAt = useCallback(
    (viewId: string, x: number, y: number, sectionId: string | null = null): string | null => {
      const result = createAndMountBoardCardOp(latestRef.current.db, viewId, { x, y, sectionId });
      if (!result.card || !result.item) return null;
      commit(result.db, true);
      patchUi({
        activeBoardItemId: result.item.id,
        editorCardId: result.card.id,
        editorMode: 'peek',
        desktopRightDock:
          latestRef.current.ui.desktopRightDock === 'split' ? 'split' : 'editor',
      });
      issueToast('已在画布新建卡片', true);
      return result.item.id;
    },
    [commit, issueToast, patchUi],
  );

  const moveBoardSection = useCallback(
    (sectionId: string, x: number, y: number) => {
      commit(moveBoardSectionToOp(latestRef.current.db, sectionId, x, y), false);
    },
    [commit],
  );

  /** 白板分区改尺寸（右下角拖拽手柄，pointerup 一次提交） */
  const resizeBoardSection = useCallback(
    (sectionId: string, width: number, height: number) => {
      if (!Number.isFinite(width) || !Number.isFinite(height)) return;
      commit(updateBoardSectionOp(latestRef.current.db, sectionId, { width, height }), true);
    },
    [commit],
  );

  const deleteBoardSection = useCallback(
    (sectionId: string) => {
      const db = latestRef.current.db;
      const next = deleteBoardSectionOp(db, sectionId);
      if (next === db) return;
      commit(next, true);
      issueToast('已删除分区，卡片保留在白板上', true);
    },
    [commit, issueToast],
  );

  /**
   * 卡片落入 / 移出分区（含 v8「整理即归库」副作用）：
   * 未归类卡片放进某个主库的白板分区时，主库归属自动改成该库 —— 省掉二次归档。
   */
  const moveBoardItemToSection = useCallback(
    (itemId: string, sectionId: string | null, x?: number, y?: number) => {
      const current = latestRef.current;
      const item = current.db.viewItems.find((entry) => entry.id === itemId);
      const targetView = item ? selectView(current.db, item.viewId) : undefined;
      const card = item && item.itemKind === 'card' ? selectCard(current.db, item.cardId) : undefined;
      if (!item || !targetView || !card) return;
      let nextDb = moveBoardItemToSectionOp(current.db, itemId, sectionId, x, y);
      const section = sectionId
        ? current.db.viewItems.find((entry) => entry.id === sectionId)
        : undefined;
      const autoFiled =
        Boolean(sectionId) &&
        card.libraryId === UNCATEGORIZED_LIB_ID &&
        targetView.libraryId !== UNCATEGORIZED_LIB_ID;
      if (autoFiled) nextDb = moveCardToLibraryOp(nextDb, card.id, targetView.libraryId);
      if (nextDb === current.db) return;
      commit(nextDb, true);
      const library = selectLibrary(nextDb, targetView.libraryId);
      if (autoFiled) {
        issueToast(
          `已放入分区并自动归入「${library?.icon ?? ''}${library?.title ?? targetView.title}」`,
          true,
        );
      } else if (sectionId && section && section.itemKind === 'section') {
        issueToast(`已归入分区「${section.title}」`, true);
      } else {
        issueToast('已移出分区（卡片保留在白板）', true);
      }
    },
    [commit, issueToast],
  );

  const addBoardEdge = useCallback(
    (viewId: string, fromItemId: string, toItemId: string, anchors?: { fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor }) => {
      const db = latestRef.current.db;
      const next = addBoardEdgeOp(db, viewId, fromItemId, toItemId, anchors);
      if (next === db) {
        // op 幂等吞掉（重复连线 / 自环 / 端点失效）：至少给一次轻提示，不让用户以为点击失灵
        const existing = db.views
          .find((entry) => entry.id === viewId)
          ?.config?.edges?.some(
            (edge) =>
              (edge.fromItemId === fromItemId && edge.toItemId === toItemId) ||
              (edge.fromItemId === toItemId && edge.toItemId === fromItemId),
          );
        issueToast(existing ? '这两张卡之间已经有一条关系线了' : '无法建立关联线');
        return;
      }
      commit(next, true);
      issueToast('已建立关联线');
    },
    [commit, issueToast],
  );

  const openEdgeLabelEdit = useCallback(
    (viewId: string, edgeId: string) => patchUi({ edgeLabelEdit: { viewId, edgeId } }),
    [patchUi],
  );
  const closeEdgeLabelEdit = useCallback(() => patchUi({ edgeLabelEdit: null }), [patchUi]);

  const updateEdgeLabel = useCallback(
    (viewId: string, edgeId: string, label: string) => {
      const trimmed = label.trim().slice(0, 24);
      const next = updateBoardEdgeOp(latestRef.current.db, viewId, edgeId, {
        label: trimmed || null,
      } as { label?: string | null });
      commit(next, true);
      patchUi({ edgeLabelEdit: null });
      issueToast(trimmed ? `关系词已设为「${trimmed}」` : '已清除关系词');
    },
    [commit, issueToast, patchUi],
  );

  const removeBoardEdge = useCallback(
    (viewId: string, edgeId: string) => {
      const db = latestRef.current.db;
      const next = removeBoardEdgeOp(db, viewId, edgeId);
      if (next === db) return;
      commit(next, true);
      patchUi({ edgeLabelEdit: null });
      issueToast('已删除关联线', true);
    },
    [commit, issueToast, patchUi],
  );

  const reverseBoardEdge = useCallback(
    (viewId: string, edgeId: string) => {
      const db = latestRef.current.db;
      const next = reverseBoardEdgeOp(db, viewId, edgeId);
      if (next === db) return;
      commit(next, true);
      issueToast('已反转连线方向', true);
    },
    [commit, issueToast],
  );

  const moveBoardItemsBatch = useCallback(
    (
      viewId: string,
      moves: readonly { itemId: string; x: number; y: number; sectionId?: string | null }[],
    ) => {
      const current = latestRef.current;
      const targetView = selectView(current.db, viewId);
      let nextDb = moveBoardItemsBatchOp(current.db, viewId, moves);
      if (nextDb === current.db) return;
      let autoFiledCount = 0;
      if (targetView && targetView.libraryId !== UNCATEGORIZED_LIB_ID) {
        for (const move of moves) {
          if (!move.sectionId) continue;
          const item = current.db.viewItems.find((entry) => entry.id === move.itemId);
          if (!item || item.itemKind !== 'card') continue;
          const card = selectCard(nextDb, item.cardId);
          if (card && card.libraryId === UNCATEGORIZED_LIB_ID) {
            nextDb = moveCardToLibraryOp(nextDb, card.id, targetView.libraryId);
            autoFiledCount += 1;
          }
        }
      }
      commit(nextDb, true);
      if (autoFiledCount > 0) {
        const lib = selectLibrary(nextDb, targetView!.libraryId);
        issueToast(`已归入分区并自动归档 ${autoFiledCount} 张卡片至「${lib?.title ?? ''}」`, true);
      }
    },
    [commit, issueToast],
  );

  const unmountViewItems = useCallback(
    (itemIds: readonly string[]) => {
      if (itemIds.length === 0) return;
      let nextDb = latestRef.current.db;
      for (const id of itemIds) {
        nextDb = unmountViewItemOp(nextDb, id);
      }
      if (nextDb === latestRef.current.db) return;
      commit(nextDb, true);
      dispatch({ type: 'clearSelect' });
      patchUi({ activeBoardItemId: null });
      issueToast(`已从视图移出 ${itemIds.length} 张卡片（主库卡片仍保留）`, true);
    },
    [commit, issueToast, patchUi],
  );

  const setActiveBoardItem = useCallback(
    (itemId: string | null) => patchUi({ activeBoardItemId: itemId }),
    [patchUi],
  );

  const saveViewport = useCallback(
    (viewId: string, viewport: { x: number; y: number; zoom: number }) => {
      // 视口是高频浏览状态：不压撤销栈，且放宽落盘防抖（900ms）避免拖画布时频繁重写整库
      commit(setViewViewportOp(latestRef.current.db, viewId, viewport), false, {
        lowPrioritySave: true,
      });
    },
    [commit],
  );

  // -------------------------------------------------------------------------
  // v8 伴随式卡片仓
  // -------------------------------------------------------------------------
  const openCardShelf = useCallback(
    (context: CardShelfContext) =>
      patchUi({ cardShelf: context, isVaultSheetOpen: false, folderSheet: null }),
    [patchUi],
  );
  const closeCardShelf = useCallback(() => patchUi({ cardShelf: null }), [patchUi]);

  /**
   * 卡片从卡片仓进入当前视图：
   * - 本库卡片 / 跨库卡片都只挂一次投影（内容永远一份）；
   * - 未归类卡片放进真实主库的视图时，自动改 library_id（整理即归库）。
   */
  const placeShelfCard = useCallback(
    (
      cardId: string,
      target?: {
        sectionId?: string | null;
        parentItemId?: string | null;
        x?: number;
        y?: number;
        columnKey?: string;
      },
    ) => {
      const current = latestRef.current;
      const shelf = current.ui.cardShelf;
      if (!shelf) return;
      const targetView = selectView(current.db, shelf.viewId);
      const card = selectCard(current.db, cardId);
      if (!targetView || !card) return;

      const options: {
        parentItemId?: string | null;
        columnKey?: string;
        sectionId?: string | null;
        x?: number;
        y?: number;
      } = {};
      if (targetView.viewType === 'mindmap') {
        options.parentItemId = target?.parentItemId ?? shelf.parentItemId ?? null;
      } else if (targetView.viewType === 'kanban') {
        options.columnKey = target?.columnKey ?? shelf.columnKey;
      } else {
        options.sectionId = target?.sectionId !== undefined ? target.sectionId : (shelf.sectionId ?? null);
        if (typeof target?.x === 'number') options.x = target.x;
        if (typeof target?.y === 'number') options.y = target.y;
      }

      const result = mountCardToView(current.db, shelf.viewId, cardId, options);
      if (result.reason === 'duplicate') {
        issueToast(`该卡片已在「${targetView.title}」中`);
        return;
      }
      if (result.reason !== 'ok') {
        errorToast('放入失败：视图或卡片已不存在');
        return;
      }
      let nextDb = result.db;
      const autoFiled =
        card.libraryId === UNCATEGORIZED_LIB_ID && targetView.libraryId !== UNCATEGORIZED_LIB_ID;
      if (autoFiled) nextDb = moveCardToLibraryOp(nextDb, cardId, targetView.libraryId);
      commit(nextDb, true);
      const library = selectLibrary(nextDb, targetView.libraryId);
      if (autoFiled) {
        issueToast(
          `已飞入画布并自动归入「${library?.icon ?? ''}${library?.title ?? targetView.title}」`,
          true,
        );
      } else if (targetView.libraryId !== card.libraryId) {
        issueToast(`已跨库引用至「${targetView.title}」（内容只有一份，实时同步）`, true);
      } else {
        issueToast(`已放入「${targetView.title}」`, true);
      }
    },
    [commit, errorToast, issueToast],
  );

  const insertCardFromShelf = useCallback(
    (cardId: string) => placeShelfCard(cardId),
    [placeShelfCard],
  );
  const dropCardFromShelf = useCallback(
    (
      cardId: string,
      target: {
        sectionId?: string | null;
        parentItemId?: string | null;
        x?: number;
        y?: number;
        columnKey?: string;
      },
    ) => placeShelfCard(cardId, target),
    [placeShelfCard],
  );

  // -------------------------------------------------------------------------
  // 导航（v10：三栏 + 库 / 文件夹 / 视图上下文）
  // -------------------------------------------------------------------------
  /** 切 Tab / 换库 / 点击侧栏前收掉临时层；若当前正在中央整页查看卡片，也平滑退出回到目标工作区（Notion 导航行为）。 */
  const dismissTransientForNav = useCallback(() => {
    const latest = latestRef.current;
    const leavingFullCard = Boolean(latest.ui.editorCardId && latest.ui.editorMode === 'full');
    if (leavingFullCard && latest.ui.composerCardId && latest.ui.composerCardId === latest.ui.editorCardId) {
      const draft = selectCard(latest.db, latest.ui.composerCardId);
      if (draft && draft.cardType === 'note' && !docHasContent(draft.payload.doc)) {
        commit(removeCard(latest.db, latest.ui.composerCardId), false);
      }
    }
    patchUi({
      ...(leavingFullCard ? { editorCardId: null, composerCardId: null } : {}),
      captureSheetOpen: false,
      isVaultSheetOpen: false,
      folderSheet: null,
      cardShelf: null,
      selectedCardIds: [],
      activeBoardItemId: null,
      edgeLabelEdit: null,
      movingCardId: null,
      movingBulk: false,
      mountingCardId: null,
      mountSheetOpen: false,
    });
  }, [commit, patchUi]);

  /**
   * 三个主 Tab 平级切换：只换 activeTab，**不动选库 / 文件夹**。
   * 若当前停留在卡片整页或知识库总览，点同 Tab 也要正常退出并回到该页。
   */
  const setActiveTab = useCallback(
    (tab: AppTab) => {
      const ui = latestRef.current.ui;
      const inFullCard = Boolean(ui.editorCardId && ui.editorMode === 'full');
      if (ui.activeTab === tab && !ui.desktopLibrariesView && !inFullCard && !ui.isViewCanvasOpen) {
        return;
      }
      dismissTransientForNav();
      patchUi({ activeTab: tab, isViewCanvasOpen: false, desktopLibrariesView: false });
      patchPrefs({ activeTab: tab });
    },
    [dismissTransientForNav, patchPrefs, patchUi],
  );

  const openVaultSheet = useCallback(
    () =>
      patchUi({
        isVaultSheetOpen: true,
        folderSheet: null,
        captureSheetOpen: false,
        cardShelf: null,
        // 抽屉是模态的：多选工具栏先收起，避免两个底部层抢位置
        selectedCardIds: [],
      }),
    [patchUi],
  );
  const closeVaultSheet = useCallback(() => patchUi({ isVaultSheetOpen: false }), [patchUi]);

  /**
   * 切库：换库并清空文件夹 / 视图上下文，关闭抽屉。
   * 不改变 Tab —— 在「视图」Tab 里切库落到新库的视图列表，在「卡片」Tab 里看新库的卡片流。
   */
  const selectVault = useCallback(
    (libraryId: string) => {
      const db = latestRef.current.db;
      if (!selectLibrary(db, libraryId)) return;
      dismissTransientForNav();
      patchPrefs({
        activeLibraryId: libraryId,
        activeFolderId: null,
        activeViewId: null,
        selectedNodeId: null,
        // 换库时清掉日期聚焦：否则会看到"一个空白的新库"
        selectedDateFilter: null,
      });
      patchUi({
        isVaultSheetOpen: false,
        desktopStreamAll: false,
        desktopLibrariesView: false,
        selectedCardIds: [],
        activeBoardItemId: null,
        edgeLabelEdit: null,
        isViewCanvasOpen: false,
      });
    },
    [dismissTransientForNav, patchPrefs, patchUi],
  );

  /** 卡片页选中库内文件夹；null = 全部卡片。切到卡片 Tab，不打开任何视图。 */
  const selectFolder = useCallback(
    (folderId: string | null) => {
      const db = latestRef.current.db;
      if (folderId) {
        const nav = resolveNavContext(db);
        const library = selectLibrary(db, nav.currentVaultId);
        if (!library?.folders?.some((folder) => folder.id === folderId)) return;
      }
      dismissTransientForNav();
      patchPrefs({ activeTab: 'cards', activeFolderId: folderId });
      patchUi({
        activeTab: 'cards',
        desktopStreamAll: false,
        desktopLibrariesView: false,
        isViewCanvasOpen: false,
        isVaultSheetOpen: false,
        folderSheet: null,
        captureSheetOpen: false,
        cardShelf: null,
        selectedCardIds: [],
        activeBoardItemId: null,
        edgeLabelEdit: null,
      });
    },
    [dismissTransientForNav, patchPrefs, patchUi],
  );

  /** 视图 Tab：打开某个视图的画布（不动卡片页的文件夹）。 */
  const openView = useCallback(
    (viewId: string) => {
      const db = latestRef.current.db;
      const targetView = selectView(db, viewId);
      if (!targetView) return;
      const nodeId =
        targetView.viewType === 'mindmap'
          ? (db.viewItems.find(
              (item) => item.itemKind === 'node' && item.viewId === targetView.id && !item.parentItemId,
            )?.id ?? null)
          : null;
      dismissTransientForNav();
      // 进入白板/导图/看板等空间画布时，把自动占位的伴随编辑器先收起，把完整空间还给画布（双击卡片随时打开）
      const collapseEditorDock =
        latestRef.current.ui.desktopRightDock === 'editor';
      patchUi({
        activeTab: 'views',
        isViewCanvasOpen: true,
        desktopStreamAll: false,
        desktopLibrariesView: false,
        ...(collapseEditorDock ? { desktopRightDock: 'closed' } : {}),
      });
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: targetView.libraryId,
        activeViewId: targetView.id,
        selectedNodeId: nodeId,
      });
    },
    [dismissTransientForNav, patchPrefs, patchUi],
  );

  /** 当前库的「全部卡片」：切到卡片 Tab，文件夹 / 视图上下文清空。 */
  const openVaultCards = useCallback(
    (libraryId?: string) => {
      const targetVaultId = libraryId ?? resolveNavContext(latestRef.current.db).currentVaultId;
      if (!selectLibrary(latestRef.current.db, targetVaultId)) return;
      dismissTransientForNav();
      patchUi({ activeTab: 'cards', isViewCanvasOpen: false, desktopStreamAll: false, desktopLibrariesView: false });
      patchPrefs({
        activeTab: 'cards',
        activeLibraryId: targetVaultId,
        activeFolderId: null,
        activeViewId: null,
        selectedNodeId: null,
      });
    },
    [dismissTransientForNav, patchPrefs, patchUi],
  );

  /** 打开某个库的视图列表（搜索 / 跨库引用 / 挂载面板的「去该库」都走这里）。 */
  const openLibrary = useCallback(
    (libraryId: string) => {
      const db = latestRef.current.db;
      if (!selectLibrary(db, libraryId)) return;
      dismissTransientForNav();
      patchUi({ activeTab: 'views', isViewCanvasOpen: false, desktopStreamAll: false, desktopLibrariesView: false });
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: libraryId,
        activeFolderId: null,
        activeViewId: null,
        selectedNodeId: null,
      });
    },
    [dismissTransientForNav, patchPrefs, patchUi],
  );

  /** 从画布退回当前库的视图列表：仍停在「视图」Tab，底部导航重新出现。 */
  const closeView = useCallback(() => {
    patchUi({ isViewCanvasOpen: false, activeBoardItemId: null, edgeLabelEdit: null });
  }, [patchUi]);

  const selectViewNode = useCallback(
    (itemId: string | null) => {
      patchPrefs({ selectedNodeId: itemId });
    },
    [patchPrefs],
  );

  // -------------------------------------------------------------------------
  // 库内文件夹（v10）
  // -------------------------------------------------------------------------
  const openFolderManager = useCallback(
    (create = false) => {
      const nav = resolveNavContext(latestRef.current.db);
      if (!selectLibrary(latestRef.current.db, nav.currentVaultId)) return;
      dismissTransientForNav();
      patchUi({ folderSheet: { mode: 'manage', create } });
    },
    [dismissTransientForNav, patchUi],
  );

  const openFolderPicker = useCallback(
    (cardIds: string[]) => {
      const db = latestRef.current.db;
      const unique = Array.from(new Set(cardIds)).filter((id) => Boolean(selectCard(db, id)));
      if (unique.length === 0) return;
      const libraries = new Set(unique.map((id) => selectCard(db, id)?.libraryId));
      if (libraries.size > 1) {
        errorToast('这几张卡不属于同一个库，先归到同一个库再整理文件夹');
        return;
      }
      patchUi({
        folderSheet: { mode: 'pick', cardIds: unique },
        isVaultSheetOpen: false,
        captureSheetOpen: false,
        cardShelf: null,
        libraryPopover: null,
        movingCardId: null,
        mountingCardId: null,
      });
    },
    [errorToast, patchUi],
  );

  const closeFolderSheet = useCallback(() => patchUi({ folderSheet: null }), [patchUi]);

  const createFolder = useCallback(
    (title: string): string | null => {
      const current = latestRef.current;
      const nav = resolveNavContext(current.db);
      const result = createLibraryFolderOp(current.db, nav.currentVaultId, title);
      if (!result.folder) return null;
      commit(result.db, true);
      patchPrefs({ activeTab: 'cards', activeFolderId: result.folder.id });
      patchUi({
        activeTab: 'cards',
        folderSheet: null,
        isVaultSheetOpen: false,
        isViewCanvasOpen: false,
      });
      issueToast(`已新建文件夹「${result.folder.title}」`);
      return result.folder.id;
    },
    [commit, issueToast, patchPrefs, patchUi],
  );

  const renameFolder = useCallback(
    (folderId: string, title: string) => {
      const db = latestRef.current.db;
      const nav = resolveNavContext(db);
      const next = renameLibraryFolderOp(db, nav.currentVaultId, folderId, title);
      if (next === db) return;
      commit(next, true);
      issueToast('文件夹已重命名');
    },
    [commit, issueToast],
  );

  const deleteFolder = useCallback(
    (folderId: string) => {
      const db = latestRef.current.db;
      const nav = resolveNavContext(db);
      const next = deleteLibraryFolderOp(db, nav.currentVaultId, folderId);
      if (next === db) return;
      commit(next, true);
      issueToast('已删除文件夹，卡片保留在库里', true);
    },
    [commit, issueToast],
  );

  const moveCardsToFolder = useCallback(
    (cardIds: string[], folderId: string | null) => {
      const db = latestRef.current.db;
      const cards = selectCards(db, cardIds).filter((card) => card.triageStatus !== 'trashed');
      if (cards.length === 0) return;
      const libraryId = cards[0].libraryId;
      if (cards.some((card) => card.libraryId !== libraryId)) {
        errorToast('这几张卡不属于同一个库，先归到同一个库再移动');
        return;
      }
      const library = selectLibrary(db, libraryId);
      const folder = folderId ? library?.folders?.find((entry) => entry.id === folderId) : null;
      if (folderId && !folder) {
        errorToast('目标文件夹已不存在');
        return;
      }
      const next = moveCardsToFolderOp(db, cards.map((card) => card.id), folderId);
      patchUi({ folderSheet: null, selectedCardIds: [] });
      if (next === db) return;
      commit(next, true);
      issueToast(
        folder
          ? `已把 ${cards.length} 张卡片放进「${folder.title}」`
          : `已把 ${cards.length} 张卡片移出文件夹`,
        true,
      );
    },
    [commit, errorToast, issueToast, patchUi],
  );

  /**
   * 「我的」页热力图：聚焦某天并直接跳到卡片页（v10 起 Me 不再铺卡片列表）。
   * 同时清掉文件夹上下文，保证看到的是"这一天全库/全库当前范围"的结果。
   */
  const openDayInCards = useCallback(
    (day: string | null) => {
      const target = day && day !== todayKey() ? day : null;
      dismissTransientForNav();
      patchUi({ activeTab: 'cards', isViewCanvasOpen: false, desktopStreamAll: true, desktopLibrariesView: false });
      patchPrefs({ activeTab: 'cards', activeFolderId: null, selectedDateFilter: target });
      if (target) issueToast(`已聚焦 ${target} · 在卡片页查看`);
      else issueToast('已回到今天');
    },
    [dismissTransientForNav, issueToast, patchPrefs, patchUi],
  );

  /** 看板一次拖动多张 / 同列排序：落到目标列的目标位置（itemIds 顺序 = 插入顺序）。 */
  const moveKanbanItems = useCallback(
    (itemIds: string[], columnKey: string, beforeItemId?: string | null) => {
      const db = latestRef.current.db;
      const view = resolveNavContext(db).currentView;
      if (!view || view.viewType !== 'kanban') return;
      const next = moveKanbanItemsOp(db, view.id, itemIds, columnKey, beforeItemId ?? null);
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const setCaptureSheetOpen = useCallback(
    (open: boolean) => patchUi({ captureSheetOpen: open, isVaultSheetOpen: false, folderSheet: null }),
    [patchUi],
  );

  const setCaptureTarget = useCallback(
    (target: CaptureTarget) => {
      commit(setPrefs(latestRef.current.db, { captureTarget: target }), false);
    },
    [commit],
  );

  // -------------------------------------------------------------------------
  // 主库管理
  // -------------------------------------------------------------------------
  const openNewLibrarySheet = useCallback(
    (moveSelected = false) =>
      patchUi({
        newLibraryOpen: true,
        newLibraryMoveSelected: moveSelected && latestRef.current.ui.selectedCardIds.length > 0,
        isVaultSheetOpen: false,
        folderSheet: null,
      }),
    [patchUi],
  );
  const closeNewLibrarySheet = useCallback(
    () => patchUi({ newLibraryOpen: false, newLibraryMoveSelected: false }),
    [patchUi],
  );

  const createLibraryAction = useCallback(
    (title: string, moveSelected: boolean): string | null => {
      const current = latestRef.current;
      const trimmed = title.trim();
      if (!trimmed) return null;
      const created = createLibrary(current.db, { title: trimmed });
      let nextDb = created.db;
      const selectedIds = current.ui.selectedCardIds;
      if (moveSelected && selectedIds.length > 0) {
        for (const cardId of selectedIds) nextDb = moveCardToLibraryOp(nextDb, cardId, created.library.id);
      }
      commit(nextDb, true);
      patchUi({
        newLibraryOpen: false,
        newLibraryMoveSelected: false,
        isVaultSheetOpen: false,
        folderSheet: null,
        selectedCardIds: moveSelected ? [] : current.ui.selectedCardIds,
        // 建完落到新库的「视图」Tab：看得到刚生成的整理白板 / 知识导图
        activeTab: 'views',
        isViewCanvasOpen: false,
      });
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: created.library.id,
        activeFolderId: null,
        activeViewId: null,
        selectedNodeId: null,
      });
      issueToast(`已新建主库「${trimmed}」`);
      return created.library.id;
    },
    [commit, issueToast, patchPrefs, patchUi],
  );

  const renameLibrary = useCallback(
    (libraryId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      const next = renameLibraryOp(latestRef.current.db, libraryId, trimmed);
      commit(next, true);
      issueToast(`主库已重命名为「${trimmed}」`);
    },
    [commit, issueToast],
  );

  const deleteLibrary = useCallback(
    (libraryId: string) => {
      const current = latestRef.current;
      const library = selectLibrary(current.db, libraryId);
      if (!library) return;
      if (library.isSystem) {
        errorToast('「未归类」是系统主库，不能删除');
        return;
      }
      const nextDb = deleteLibraryOp(current.db, libraryId);
      commit(nextDb, true);
      const nav = resolveNavContext(nextDb);
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: nav.currentVaultId,
        activeFolderId: null,
        activeViewId: null,
        selectedNodeId: null,
      });
      // 删库后落回另一个库的视图列表；画布收起，避免落在一个陌生的旧视图上
      patchUi({
        activeTab: 'views',
        isViewCanvasOpen: false,
        folderSheet: null,
        activeBoardItemId: null,
        edgeLabelEdit: null,
      });
      issueToast(`已删除主库「${library.title}」，卡片已回到未归类`, true);
    },
    [commit, errorToast, issueToast, patchPrefs],
  );

  // -------------------------------------------------------------------------
  // 视图管理
  // -------------------------------------------------------------------------
  const openNewViewSheet = useCallback(
    () =>
      patchUi({
        newViewOpen: true,
        isVaultSheetOpen: false,
        folderSheet: null,
      }),
    [patchUi],
  );
  const closeNewViewSheet = useCallback(() => patchUi({ newViewOpen: false }), [patchUi]);

  const createViewAction = useCallback(
    (title: string, viewType: ViewType, pdf?: PdfViewConfig, libraryId?: string) => {
      const current = latestRef.current;
      const trimmed = title.trim();
      if (!trimmed) return;
      const nav = resolveNavContext(current.db);
      const targetLibraryId = libraryId ?? nav.currentVaultId;
      if (targetLibraryId === UNCATEGORIZED_LIB_ID) {
        errorToast('「未归类」是暂存库：先归库到主库，再建视图');
        return;
      }
      const created = createView(current.db, {
        libraryId: targetLibraryId,
        title: trimmed,
        viewType,
        pdf,
      });
      commit(created.db, true);
      patchUi({
        newViewOpen: false,
        desktopLibrariesView: false,
        desktopStreamAll: false,
        activeTab: 'views',
        isViewCanvasOpen: true,
      });
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: targetLibraryId,
        activeViewId: created.view.id,
        selectedNodeId:
          viewType === 'mindmap'
            ? (created.db.viewItems.find(
                (item) =>
                  item.itemKind === 'node' &&
                  item.viewId === created.view.id &&
                  !item.parentItemId,
              )?.id ?? null)
            : null,
      });
      const typeLabel =
        viewType === 'mindmap'
          ? '导图'
          : viewType === 'board'
            ? '白板'
            : viewType === 'pdf'
              ? 'PDF 视图'
              : '看板';
      issueToast(`已新建${typeLabel}「${trimmed}」`);
    },
    [commit, errorToast, issueToast, patchPrefs, patchUi],
  );

  const setPdfViewPage = useCallback(
    (viewId: string, page: number) => {
      const next = setPdfViewPageOp(latestRef.current.db, viewId, page);
      if (next !== latestRef.current.db) commit(next, false);
    },
    [commit],
  );

  const createPdfExcerptCard = useCallback(
    (input: { viewId: string; page: number; anchorRect?: PdfAnchorRect; doc: RichDoc }) => {
      const created = createPdfExcerptCardOp(latestRef.current.db, input);
      if (!created) return null;
      commit(created.db, true);
      issueToast(`已在第 ${created.item.page ?? input.page} 页新建卡片`);
      return { card: created.card, item: created.item };
    },
    [commit, issueToast],
  );

  const showToast = useCallback((message: string) => issueToast(message), [issueToast]);

  const renameView = useCallback(
    (viewId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      const next = renameViewOp(latestRef.current.db, viewId, trimmed);
      commit(next, true);
      issueToast('视图已重命名');
    },
    [commit, issueToast],
  );

  const deleteView = useCallback(
    (viewId: string) => {
      const current = latestRef.current;
      const targetView = selectView(current.db, viewId);
      if (!targetView) return;
      const wasActiveView = resolveNavContext(current.db).currentViewId === viewId;
      const nextDb = deleteViewOp(current.db, viewId);
      commit(nextDb, true);
      const nav = resolveNavContext(nextDb);
      patchPrefs({
        activeLibraryId: nav.currentVaultId,
        activeViewId: nav.currentViewId,
        selectedNodeId: nav.selectedNodeId,
      });
      // 删掉的正是当前画布：退回当前库的视图列表（仍停在「视图」Tab）
      if (wasActiveView) patchUi({ isViewCanvasOpen: false });
      issueToast(`已删除视图「${targetView.title}」，卡片仍在主库`, true);
    },
    [commit, issueToast, patchPrefs],
  );

  const addViewColumn = useCallback(
    (viewId: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      commit(addViewColumnOp(latestRef.current.db, viewId, trimmed), true);
    },
    [commit],
  );

  /** v8 Direction A：白板 Section 语义 = 导图一级分支，一键生成导图骨架。 */
  const createMindmapFromBoard = useCallback(
    (boardViewId: string) => {
      const current = latestRef.current;
      const boardView = selectView(current.db, boardViewId);
      if (!boardView || boardView.viewType !== 'board') return;
      const result = createMindmapSkeletonFromBoardOp(current.db, boardViewId);
      const created = result.viewId ? selectView(result.db, result.viewId) : undefined;
      if (!created) {
        errorToast('先给白板建几个分区，再生成导图骨架');
        return;
      }
      commit(result.db, true);
      patchUi({ cardShelf: null, activeTab: 'views', isViewCanvasOpen: true });
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: created.libraryId,
        activeViewId: created.id,
        selectedNodeId: null,
      });
      issueToast(`已从白板分区生成导图骨架「${created.title}」`, true);
    },
    [commit, errorToast, issueToast, patchPrefs, patchUi],
  );

  /** v8 Direction B：导图一级分支 = Section 语义，一键平铺成白板分区。 */
  const flattenMindmapToBoard = useCallback(
    (mindmapViewId: string) => {
      const current = latestRef.current;
      const mindmapView = selectView(current.db, mindmapViewId);
      if (!mindmapView || mindmapView.viewType !== 'mindmap') return;
      const result = flattenMindmapToBoardOp(current.db, mindmapViewId);
      const created = result.viewId ? selectView(result.db, result.viewId) : undefined;
      if (!created) {
        errorToast('导图里还没有可以平铺的分支');
        return;
      }
      commit(result.db, true);
      patchUi({ cardShelf: null, activeTab: 'views', isViewCanvasOpen: true });
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: created.libraryId,
        activeViewId: created.id,
        selectedNodeId: null,
      });
      issueToast(`已把导图分支铺成白板分区「${created.title}」`, true);
    },
    [commit, errorToast, issueToast, patchPrefs, patchUi],
  );

  const removeViewColumn = useCallback(
    (viewId: string, columnKey: string) => {
      commit(removeViewColumnOp(latestRef.current.db, viewId, columnKey), true);
      issueToast(`已删除看板列「${columnKey}」`);
    },
    [commit, issueToast],
  );

  const moveBoardItem = useCallback(
    (itemId: string, x: number, y: number) => {
      // 拖拽期间每帧都会调用：不压历史，避免一次拖动塞满撤销栈
      commit(moveBoardItemOp(latestRef.current.db, itemId, x, y), false);
    },
    [commit],
  );

  const moveKanbanCard = useCallback(
    (itemId: string, columnKey: string) => {
      const next = moveKanbanCardOp(latestRef.current.db, itemId, columnKey);
      commit(next, true);
      issueToast(`已移至「${columnKey}」列`);
    },
    [commit, issueToast],
  );

  // -------------------------------------------------------------------------
  // 导图分支（对照 XMind 操作体系）
  // -------------------------------------------------------------------------
  const addViewNode = useCallback(
    (parentItemId: string, options?: { openRenameSheet?: boolean; title?: string }): string | null => {
      const db = latestRef.current.db;
      const parent = db.viewItems.find((item) => item.id === parentItemId);
      if (!parent || parent.itemKind !== 'node') return null;
      const result = addViewNodeOp(db, {
        viewId: parent.viewId,
        parentItemId,
        title: options?.title ?? '新主题',
      });
      if (!result.node) return null;
      commit(result.db, true);
      if (options?.openRenameSheet) patchUi({ renamingItemId: result.node.id });
      patchPrefs({ selectedNodeId: result.node.id });
      return result.node.id;
    },
    [commit, patchPrefs, patchUi],
  );

  const addSiblingViewNode = useCallback(
    (
      itemId: string,
      options?: { position?: 'after' | 'before'; openRenameSheet?: boolean; title?: string },
    ): string | null => {
      const result = addSiblingViewNodeOp(
        latestRef.current.db,
        itemId,
        options?.title ?? '新主题',
        options?.position ?? 'after',
      );
      if (!result.node) {
        errorToast('中心主题不能添加同级');
        return null;
      }
      commit(result.db, true);
      if (options?.openRenameSheet) patchUi({ renamingItemId: result.node.id });
      patchPrefs({ selectedNodeId: result.node.id });
      return result.node.id;
    },
    [commit, errorToast, patchPrefs, patchUi],
  );

  const renameViewNode = useCallback(
    (itemId: string, title: string, options?: { silent?: boolean }) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      const db = latestRef.current.db;
      const next = renameViewNodeOp(db, itemId, trimmed);
      if (next !== db) {
        commit(next, true);
        if (!options?.silent) issueToast('主题已重命名');
      }
      patchUi({ renamingItemId: null });
    },
    [commit, issueToast, patchUi],
  );

  const deleteViewNode = useCallback(
    (itemId: string) => {
      const db = latestRef.current.db;
      const node = db.viewItems.find((item) => item.id === itemId);
      if (!node || node.itemKind !== 'node' || !node.parentItemId) {
        errorToast('根分支不能删除；要删整张导图请到设置里删视图');
        return;
      }
      const next = deleteViewNodeOp(db, itemId);
      commit(next, true);
      patchUi({ renamingItemId: null });
      patchPrefs({ selectedNodeId: node.parentItemId });
      issueToast('已删除分支，卡片仍在主库', true);
    },
    [commit, errorToast, issueToast, patchPrefs, patchUi],
  );

  const toggleViewNodeCollapse = useCallback(
    (itemId: string) => {
      commit(toggleViewNodeCollapsed(latestRef.current.db, itemId), false);
    },
    [commit],
  );

  const setViewNodeColor = useCallback(
    (itemId: string, color: NodeColor | null) => {
      const db = latestRef.current.db;
      const next = setViewNodeColorOp(db, itemId, color);
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const updateViewNodeStyle = useCallback(
    (itemId: string, patch: ViewNodeStylePatch) => {
      const db = latestRef.current.db;
      const next = updateViewNodeStyleOp(db, itemId, patch);
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const resetViewNodeStyle = useCallback(
    (itemId: string) => {
      const db = latestRef.current.db;
      const next = resetViewNodeStyleOp(db, itemId);
      if (next === db) return;
      commit(next, true);
      issueToast('已重置节点样式', true);
    },
    [commit, issueToast],
  );

  const resetAllViewNodeStyles = useCallback(
    (viewId: string) => {
      const db = latestRef.current.db;
      const next = resetAllViewNodeStylesOp(db, viewId);
      if (next === db) {
        issueToast('全部节点已跟随画布全局样式');
        return;
      }
      commit(next, true);
      issueToast('已统一全部节点为画布全局样式', true);
    },
    [commit, issueToast],
  );

  const setViewNodeFreePosition = useCallback(
    (
      itemId: string,
      offset: { x: number; y: number } | null,
      freeSide?: 'left' | 'right' | null,
    ) => {
      const db = latestRef.current.db;
      const next = setViewNodeFreePositionOp(db, itemId, offset, freeSide);
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const resetMindmapFreePositions = useCallback(
    (viewId: string) => {
      const db = latestRef.current.db;
      const next = resetMindmapFreePositionsOp(db, viewId);
      if (next === db) {
        issueToast('当前没有自定义自由偏移的分支');
        return;
      }
      commit(next, true);
      issueToast('已重置全部分支位置为自动对齐', true);
    },
    [commit, issueToast],
  );

  const applyNodeStyleToSiblings = useCallback(
    (itemId: string) => {
      const db = latestRef.current.db;
      const next = applyNodeStyleToSiblingsOp(db, itemId);
      if (next === db) {
        issueToast('同级节点样式已经一致');
        return;
      }
      commit(next, true);
      issueToast('已同步样式到全部同级主题', true);
    },
    [commit, issueToast],
  );

  const moveViewNode = useCallback(
    (nodeId: string, targetParentId: string, beforeNodeId?: string | null) => {
      const db = latestRef.current.db;
      const next = moveViewNodeOp(db, nodeId, targetParentId, beforeNodeId ?? null);
      if (next === db) return;
      commit(next, true);
      patchPrefs({ selectedNodeId: nodeId });
      issueToast('分支位置已调整', true);
    },
    [commit, issueToast, patchPrefs],
  );

  const reorderViewNode = useCallback(
    (nodeId: string, direction: 'up' | 'down') => {
      const db = latestRef.current.db;
      const next = reorderViewNodeOp(db, nodeId, direction);
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const duplicateViewNodeSubtree = useCallback(
    (sourceNodeId: string, targetParentId?: string | null): string | null => {
      const db = latestRef.current.db;
      const result = duplicateViewNodeSubtreeOp(db, sourceNodeId, targetParentId);
      if (!result.rootNode) {
        if (targetParentId === undefined) errorToast('中心主题不能直接复制');
        return null;
      }
      commit(result.db, true);
      patchPrefs({ selectedNodeId: result.rootNode.id });
      issueToast('已复制分支', true);
      return result.rootNode.id;
    },
    [commit, errorToast, issueToast, patchPrefs],
  );

  const setMindmapLayout = useCallback(
    (viewId: string, layout: MindmapLayoutMode) => {
      const db = latestRef.current.db;
      const next = setMindmapLayoutOp(db, viewId, layout);
      if (next === db) return;
      commit(next, false);
    },
    [commit],
  );

  const setMindmapStyle = useCallback(
    (viewId: string, patch: Partial<MindmapStyleConfig>) => {
      const db = latestRef.current.db;
      const next = setMindmapStyleOp(db, viewId, patch);
      if (next === db) return;
      commit(next, true);
    },
    [commit],
  );

  const setAllViewNodesCollapsed = useCallback(
    (viewId: string, collapsed: boolean) => {
      const db = latestRef.current.db;
      const next = setAllViewNodesCollapsedOp(db, viewId, collapsed);
      if (next === db) return;
      commit(next, false);
    },
    [commit],
  );

  const createCardOnMindmapNode = useCallback(
    (viewId: string, nodeId: string): string | null => {
      const current = latestRef.current;
      const viewItem = selectView(current.db, viewId);
      const node = selectViewNodeById(current.db, nodeId);
      if (!viewItem || viewItem.viewType !== 'mindmap' || !node || node.viewId !== viewId) {
        return null;
      }
      const capturedDate = toTimestamp(new Date());
      const starterTitle = node.title.trim() || '新卡片';
      const card = makeRichNoteCard({
        markdown: `# ${starterTitle}\n\n`,
        capturedDate,
        libraryId: viewItem.libraryId,
      });
      let nextDb = insertCard(current.db, card);
      const mounted = mountCardToView(nextDb, viewId, card.id, { parentItemId: nodeId });
      nextDb = mounted.db;
      commit(nextDb, true);
      openEditor(card.id, 'peek');
      issueToast(`已在「${starterTitle}」下新建卡片`, true);
      return card.id;
    },
    [commit, issueToast, openEditor],
  );

  const openRenameItem = useCallback((itemId: string) => patchUi({ renamingItemId: itemId }), [patchUi]);
  const closeRenameItem = useCallback(() => patchUi({ renamingItemId: null }), [patchUi]);

  // -------------------------------------------------------------------------
  // 面板与设置
  // -------------------------------------------------------------------------
  /**
   * 日期聚焦是 Me 页热力图与卡片流共享的一条时间维度：
   * 选某一天只改 `prefs.selectedDateFilter`，不动 Tab / 库 / 文件夹，
   * 所以「我的」里点一格不会把用户踢出当前空间上下文。
   */
  const setSelectedDateFilter = useCallback(
    (day: string | null) => {
      const current = latestRef.current;
      patchPrefs({ selectedDateFilter: day });
      patchUi({ selectedCardIds: [], activeBoardItemId: null, edgeLabelEdit: null });
      if (day) {
        const count = selectSelectedDayCount(current.db, day);
        issueToast(`已聚焦 ${day}（共 ${count} 条）`);
      } else {
        issueToast('已回到今天');
      }
    },
    [issueToast, patchPrefs, patchUi],
  );

  const openAllStream = useCallback(() => {
    dismissTransientForNav();
    patchUi({
      activeTab: 'cards',
      isViewCanvasOpen: false,
      desktopStreamAll: true,
      desktopLibrariesView: false,
    });
    patchPrefs({
      activeTab: 'cards',
      activeFolderId: null,
      activeViewId: null,
      selectedNodeId: null,
    });
  }, [dismissTransientForNav, patchPrefs, patchUi]);

  const openLibrariesOverview = useCallback(() => {
    dismissTransientForNav();
    patchUi({
      activeTab: 'cards',
      isViewCanvasOpen: false,
      desktopStreamAll: false,
      desktopLibrariesView: true,
    });
  }, [dismissTransientForNav, patchUi]);

  const toggleDesktopSidebar = useCallback(() => {
    patchUi({ desktopSidebarOpen: !latestRef.current.ui.desktopSidebarOpen });
  }, [patchUi]);

  const setDesktopRightDock = useCallback(
    (mode: DesktopRightDock) => {
      const latest = latestRef.current;
      if (mode === 'closed') {
        patchUi({
          desktopRightDock: 'closed',
          aiSheetOpen: false,
          ...(latest.ui.editorMode === 'peek' ? { editorCardId: null } : {}),
        });
        return;
      }
      if (mode === 'ai') {
        patchUi({ desktopRightDock: 'ai', aiSheetOpen: true });
        return;
      }
      if (mode === 'split') {
        const shouldAutoCollapseSidebar =
          typeof window !== 'undefined' && window.innerWidth < 1680 && latest.ui.desktopSidebarOpen;
        patchUi({
          desktopRightDock: 'split',
          aiSheetOpen: true,
          ...(latest.ui.editorCardId ? { editorMode: 'peek' } : {}),
          ...(shouldAutoCollapseSidebar ? { desktopSidebarOpen: false } : {}),
        });
        return;
      }
      // mode === 'editor'
      patchUi({
        desktopRightDock: 'editor',
        aiSheetOpen: false,
        ...(latest.ui.editorCardId ? { editorMode: 'peek' } : {}),
      });
    },
    [patchUi],
  );

  const openAiSheet = useCallback(
    (options?: AiLaunchOptions) => {
      const latest = latestRef.current;
      const inCardPage = Boolean(latest.ui.editorCardId && latest.ui.editorMode === 'full');
      const nextDock: DesktopRightDock = inCardPage
        ? 'ai'
        : latest.ui.desktopRightDock === 'split'
          ? 'split'
          : 'ai';
      patchUi({
        aiSheetOpen: true,
        desktopRightDock: nextDock,
        aiLaunch: options ? { ...options, id: Date.now() } : null,
        isVaultSheetOpen: false,
        folderSheet: null,
        captureSheetOpen: false,
        searchOpen: false,
      });
    },
    [patchUi],
  );
  const clearAiLaunch = useCallback(() => patchUi({ aiLaunch: null }), [patchUi]);
  const closeAiSheet = useCallback(() => {
    const latest = latestRef.current;
    const inCardPage = Boolean(latest.ui.editorCardId && latest.ui.editorMode === 'full');
    const hasPeekCard = Boolean(latest.ui.editorCardId && latest.ui.editorMode === 'peek');
    const nextDock: DesktopRightDock = inCardPage
      ? 'closed'
      : latest.ui.desktopRightDock === 'split'
        ? hasPeekCard
          ? 'editor'
          : 'closed'
        : latest.ui.desktopRightDock === 'ai'
          ? hasPeekCard
            ? 'editor'
            : 'closed'
          : latest.ui.desktopRightDock;
    patchUi({ aiSheetOpen: false, aiLaunch: null, desktopRightDock: nextDock });
  }, [patchUi]);
  const openSettings = useCallback(
    () =>
      patchUi({
        settingsOpen: true,
        // 设置是二级全屏页：把选库抽屉 / 文件夹弹层 / 随手记 / 卡片菜单一起收掉
        isVaultSheetOpen: false,
        folderSheet: null,
        captureSheetOpen: false,
        cardShelf: null,
        libraryPopover: null,
        selectedCardIds: [],
      }),
    [patchUi],
  );
  const closeSettings = useCallback(() => patchUi({ settingsOpen: false }), [patchUi]);
  const openSearch = useCallback(
    () => patchUi({ searchOpen: true, isVaultSheetOpen: false, folderSheet: null }),
    [patchUi],
  );
  const closeSearch = useCallback(() => patchUi({ searchOpen: false }), [patchUi]);

  const detachCard = useCallback(
    (cardId: string) => {
      patchUi({ detachedCardId: cardId, detachedMinimized: false });
      issueToast('已分离为悬浮小窗，切换主库视图依然可用');
    },
    [issueToast, patchUi],
  );
  const minimizeDetached = useCallback((minimized: boolean) => patchUi({ detachedMinimized: minimized }), [patchUi]);
  const closeDetached = useCallback(() => patchUi({ detachedCardId: null }), [patchUi]);

  // -------------------------------------------------------------------------
  // AI 工匠
  // -------------------------------------------------------------------------
  const runCraftsmanAction = useCallback(
    async (output: CraftOutput, prompt: string) => {
      const current = latestRef.current;
      // 防并发：AI 请求进行中再点一次生成，会产生两张同样的卡 + 两次整库提交
      if (current.ui.aiRunning) return;
      const requestedCardIds = current.ui.selectedCardIds;
      const selected = selectCards(current.db, requestedCardIds);
      if (selected.length === 0) {
        errorToast('请先框选至少一张卡片');
        return;
      }
      patchUi({ aiRunning: true });
      try {
        const settings = current.db.prefs.ai ?? DEFAULT_AI_PREFS;
        const { runCraftsman } = await import('@/ai');
        const result = await runCraftsman({ prompt, cards: selected, output, settings });

        // 请求可能跑 30s（DeepSeek）：这期间用户完全可能继续记录 / 编辑 / 删卡。
        // 提交必须基于**此刻**的最新快照，否则一次 AI 返回会把期间的改动整库回滚（审查 P0）。
        const latest = latestRef.current;
        const aliveCardIds = selectCards(latest.db, requestedCardIds)
          .filter((card) => card.triageStatus !== 'trashed')
          .map((card) => card.id);
        if (aliveCardIds.length === 0) {
          patchUi({ aiRunning: false });
          errorToast('选中的卡片已被删除，本次生成已取消');
          return;
        }

        // 生成卡归属：主库模式进当前主库（并跟随当前文件夹），否则进未归类（与快记一致）
        const libraryId = captureTargetLibraryId(latest.db);
        const folderId = captureFolderId(latest.db, libraryId, latest.ui.activeTab === 'cards');
        const card =
          result.cardType === 'note'
            ? makeNoteCardFromTable({
                title: result.payload.title,
                columns: result.payload.columns,
                rows: result.payload.rows,
                authorType: 'ai_synthesized',
                aiMeta: result.meta,
                libraryId,
                folderId,
              })
            : makeInteractiveCard({
                title: result.payload.title,
                widgetType: result.payload.widgetType,
                state: result.payload.state,
                prompt: result.payload.prompt,
                items: result.payload.customConfig?.items,
                generator: result.payload.customConfig?.generator,
                authorType: 'ai_synthesized',
                aiMeta: result.meta,
                libraryId,
                folderId,
              });

        let nextDb = insertCard(latest.db, card);

        // 交互卡 + 唯一一张含表格块、仍在的文档卡 → 建立显式绑定（指向第一张表，可回写）
        const latestById = new Map(latest.db.cards.map((item) => [item.id, item]));
        const tableTargets = aliveCardIds
          .map((id) => latestById.get(id))
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .filter((item) => item.cardType === 'note')
          .map((item) => ({ card: item, block: listTableBlocks(item.payload.doc.blocks)[0] }))
          .filter((entry) => entry.block);
        if (card.cardType === 'interactive' && tableTargets.length === 1) {
          nextDb = addBinding(
            nextDb,
            card.id,
            tableTargets[0].card.id,
            'read_write',
            tableTargets[0].block?.id,
          );
        }

        commit(nextDb, true);
        patchUi({ aiRunning: false, aiSheetOpen: false, selectedCardIds: [] });
        const suffix = result.warning ? `（${result.warning}）` : '';
        const library = selectLibrary(nextDb, libraryId);
        issueToast(
          `AI 工匠已生成一张${card.cardType === 'note' ? '对比表文档' : '活体交互'}卡${
            library ? `，已存入「${library.title}」` : ''
          }${suffix}`,
        );
      } catch (error) {
        patchUi({ aiRunning: false });
        errorToast(error instanceof Error ? error.message : String(error));
      }
    },
    [commit, errorToast, issueToast, patchUi],
  );

  const applyAiProposal = useCallback(
    (proposal: AiProposal, selectedIds?: readonly string[]) => {
      const latest = latestRef.current;
      const defaultLibraryId = captureTargetLibraryId(latest.db);
      const defaultFolderId = captureFolderId(latest.db, defaultLibraryId, latest.ui.activeTab === 'cards');
      const result = applyAiProposalToDb(latest.db, proposal, {
        selectedIds,
        defaultLibraryId,
        defaultFolderId,
      });
      if (!result.changed) {
        issueToast(result.summary);
        return {
          ok: false,
          summary: result.summary,
          createdCardIds: [] as string[],
          createdLibraryIds: [] as string[],
          createdViewIds: [] as string[],
        };
      }
      commit(result.db, true);
      // 若本次 update_cards 向当前正在打开编辑的文档追加了正文，同步推送给活着的 BlockNote 实例
      if (
        proposal.kind === 'update_cards' &&
        latest.ui.editorCardId &&
        typeof window !== 'undefined'
      ) {
        const selectedSet = selectedIds ? new Set(selectedIds) : null;
        const appendedForOpen = proposal.updates
          .filter(
            (u) =>
              u.cardId === latest.ui.editorCardId &&
              Boolean(u.appendMarkdown?.trim()) &&
              (!selectedSet || selectedSet.has(u.id)),
          )
          .map((u) => u.appendMarkdown!.trim())
          .join('\n\n');
        if (appendedForOpen) {
          window.dispatchEvent(
            new CustomEvent<EditorInsertMarkdownDetail>(EDITOR_INSERT_MARKDOWN_EVENT, {
              detail: {
                cardId: latest.ui.editorCardId,
                markdown: appendedForOpen,
                position: 'end',
                alreadySaved: true,
              },
            }),
          );
        }
      }
      if (
        (proposal.kind === 'craft_card' || proposal.kind === 'mount_cards' || proposal.kind === 'update_cards') &&
        latest.ui.selectedCardIds.length > 0
      ) {
        patchUi({ selectedCardIds: [] });
      }
      issueToast(result.summary, true);
      return {
        ok: true,
        summary: result.summary,
        createdCardIds: result.createdCardIds,
        createdLibraryIds: result.createdLibraryIds,
        createdViewIds: result.createdViewIds,
        affectedViewId: result.affectedViewId,
        affectedLibraryId: result.affectedLibraryId,
      };
    },
    [commit, issueToast, patchUi],
  );

  const crystallizeTextToCard = useCallback(
    (input: {
      title: string;
      markdown: string;
      prompt: string;
      sourceCardIds?: string[];
      model?: string;
    }) => {
      const trimmed = input.markdown.trim();
      if (!trimmed) return null;
      const latest = latestRef.current;
      const libraryId = captureTargetLibraryId(latest.db);
      const folderId = captureFolderId(latest.db, libraryId, latest.ui.activeTab === 'cards');
      const title = input.title.trim().slice(0, 60) || 'AI 整理笔记';
      const markdown = /^#\s+/.test(trimmed) ? trimmed : `# ${title}\n\n${trimmed}`;
      const card = makeRichNoteCard({
        markdown,
        authorType: 'ai_synthesized',
        aiMeta: {
          prompt: input.prompt.trim() || title,
          sourceCardIds: input.sourceCardIds ?? [],
          model: input.model || 'local-crystal',
        },
        libraryId,
        folderId,
      });
      const nextDb = insertCard(latest.db, card);
      commit(nextDb, true);
      const library = selectLibrary(nextDb, libraryId);
      issueToast(`已结晶为卡片，存入「${library?.title ?? '未归类'}」`, true);
      return card.id;
    },
    [commit, issueToast],
  );

  const openCardFromAi = useCallback(
    (cardId: string) => {
      const latest = latestRef.current;
      const card = selectCard(latest.db, cardId);
      if (!card || card.triageStatus === 'trashed') {
        errorToast('这张卡片已不存在或已被删除');
        return;
      }
      // Notion AI 体验：点击引用卡片在中央主工作区直接打开该卡片整页，同时右侧 AI 栏保持可见对照
      openEditor(card.id, 'full');
    },
    [errorToast, openEditor],
  );

  // -------------------------------------------------------------------------
  // 设置与数据管理
  // -------------------------------------------------------------------------
  const retrySave = useCallback(() => {
    void persist(latestRef.current.db);
  }, [persist]);

  const setPreviewWidth = useCallback(
    (width: PreviewWidth) => {
      patchUi({ previewWidth: width });
      patchPrefs({ previewWidth: width });
    },
    [patchPrefs, patchUi],
  );

  const setAiPrefs = useCallback(
    (patch: Partial<AiPrefs>) => {
      const db = latestRef.current.db;
      const current: AiPrefs = { ...DEFAULT_AI_PREFS, ...(db.prefs.ai ?? {}) };
      const ai = mergeAiPrefsWithProfiles(current, patch);
      commit(setPrefs(db, { ai }), false);
    },
    [commit],
  );

  const setAiMode = useCallback(
    (mode: AiPrefs['mode']) => {
      setAiPrefs({ mode });
    },
    [setAiPrefs],
  );

  const setAiKey = useCallback(
    (key: string) => {
      setAiPrefs({ apiKey: key });
    },
    [setAiPrefs],
  );

  const setAiModel = useCallback(
    (model: string) => {
      setAiPrefs({ model });
    },
    [setAiPrefs],
  );

  const setAiBaseUrl = useCallback(
    (baseUrl: string) => {
      setAiPrefs({ baseUrl });
    },
    [setAiPrefs],
  );

  const exportData = useCallback(() => {
    const db = latestRef.current.db;
    const ai = sanitizeAiPrefsForExport(db.prefs.ai);
    const payload = {
      app: 'crystal-pkm',
      exportedAt: new Date().toISOString(),
      data: { ...db, prefs: { ...db.prefs, ai } },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const date = new Date().toISOString().slice(0, 10);
    anchor.href = url;
    anchor.download = `lumir-backup-${date}.json`;
    anchor.click();
    // 立刻 revoke 在部分浏览器会中断下载：延迟回收
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    issueToast('已导出 JSON 备份（不含 API Key）');
  }, [issueToast]);

  const applyPresetDb = useCallback(
    (preset: CrystalDb, toastMessage: string) => {
      const seeded = normalizeDb(preset);
      // 重置只替换"内容"：AI 设置与本机浏览偏好是用户的，不能被覆盖
      const currentPrefs = latestRef.current.db.prefs;
      const db: CrystalDb = {
        ...seeded,
        prefs: {
          ...seeded.prefs,
          ai: { ...DEFAULT_AI_PREFS, ...(currentPrefs.ai ?? {}) },
          activeTab: 'cards',
          captureTarget: currentPrefs.captureTarget ?? seeded.prefs.captureTarget,
          previewWidth: currentPrefs.previewWidth ?? seeded.prefs.previewWidth,
          fontMode: currentPrefs.fontMode ?? seeded.prefs.fontMode,
          uiMode: currentPrefs.uiMode ?? seeded.prefs.uiMode,
        },
      };
      commit(db, true);
      patchUi({
        selectedCardIds: [],
        movingCardId: null,
        movingBulk: false,
        mountingCardId: null,
        mountSheetOpen: false,
        cardShelf: null,
        edgeLabelEdit: null,
        activeBoardItemId: null,
        detachedCardId: null,
        editorCardId: null,
        editorMode: 'peek',
        desktopRightDock: 'closed',
        desktopStreamAll: true,
        desktopLibrariesView: false,
        composerCardId: null,
        settingsOpen: false,
        newLibraryOpen: false,
        newViewOpen: false,
        renamingItemId: null,
        captureSheetOpen: false,
        isVaultSheetOpen: false,
        folderSheet: null,
        activeTab: 'cards',
        isViewCanvasOpen: false,
      });
      const nav = resolveNavContext(db);
      patchPrefs({
        activeTab: 'cards',
        activeLibraryId: nav.currentVaultId,
        activeViewId: nav.currentViewId,
        activeFolderId: nav.currentFolderId,
        selectedNodeId: nav.selectedNodeId,
        selectedDateFilter: null,
      });
      issueToast(toastMessage);
    },
    [commit, issueToast, patchPrefs, patchUi],
  );

  const resetStarter = useCallback(() => {
    applyPresetDb(buildStarterDb(), '已恢复清爽初始状态（保留 2 张示例卡）');
  }, [applyPresetDb]);

  const resetSeed = useCallback(() => {
    applyPresetDb(buildSeedDb(), '已载入完整演示工作台（AI 设置与界面偏好保留）');
  }, [applyPresetDb]);

  const clearAll = useCallback(() => {
    const currentPrefs = latestRef.current.db.prefs;
    const db = emptyDb();
    db.prefs = {
      ...db.prefs,
      ai: { ...DEFAULT_AI_PREFS, ...(currentPrefs.ai ?? {}) },
      activeTab: 'cards',
      activeLibraryId: UNCATEGORIZED_LIB_ID,
      activeViewId: null,
      activeFolderId: null,
      selectedNodeId: null,
      fontMode: currentPrefs.fontMode,
      uiMode: currentPrefs.uiMode,
      captureTarget: currentPrefs.captureTarget,
    };
    commit(db, true);
    patchUi({
      selectedCardIds: [],
      movingCardId: null,
      movingBulk: false,
      mountingCardId: null,
      mountSheetOpen: false,
      cardShelf: null,
      edgeLabelEdit: null,
      activeBoardItemId: null,
      detachedCardId: null,
      editorCardId: null,
      editorMode: 'full',
      composerCardId: null,
      settingsOpen: false,
      newLibraryOpen: false,
      newViewOpen: false,
      renamingItemId: null,
      captureSheetOpen: false,
      isVaultSheetOpen: false,
      folderSheet: null,
      activeTab: 'cards',
      isViewCanvasOpen: false,
    });
    issueToast('已清空全部数据');
  }, [commit, issueToast, patchUi]);

  // -------------------------------------------------------------------------
  // v3.2：字体 / 标签
  // -------------------------------------------------------------------------

  const setFontMode = useCallback(
    (mode: 'system' | 'crystal') => {
      const current = latestRef.current;
      if ((current.db.prefs.fontMode ?? 'system') === mode) return;
      commit(setPrefs(current.db, { fontMode: mode }), false);
    },
    [commit],
  );

  const setUiMode = useCallback(
    (mode: UiMode) => {
      const current = latestRef.current;
      if ((current.db.prefs.uiMode ?? 'standard') === mode) return;
      commit(setPrefs(current.db, { uiMode: mode }), false);
    },
    [commit],
  );

  const setTagFilter = useCallback(
    (tag: string | null) => {
      const current = latestRef.current;
      const next = tag ? tag.replace(/^#/, '').trim() || null : null;
      const previous = current.db.prefs.tagFilter ?? null;
      if (previous === next && !current.db.prefs.selectedDateFilter) return;
      patchPrefs({ tagFilter: next, selectedDateFilter: null });
      // 标签只在「卡片」流里呈现结果：从画布/我的点标签时把用户带到能看到筛选的地方
      if (next && current.ui.activeTab !== 'cards') {
        patchUi({ activeTab: 'cards', isViewCanvasOpen: false, isVaultSheetOpen: false });
        patchPrefs({ activeTab: 'cards' });
      }
    },
    [patchPrefs, patchUi],
  );

  const addTagsToCards = useCallback(
    (cardIds: string[], tags: string[]) => {
      const current = latestRef.current;
      const res = addTagsToCardsOp(current.db, cardIds, tags);
      if (res.updatedCount === 0) return;
      commit(res.db, true);
      const label = res.normalizedTags.map((t) => `#${t}`).join(' ');
      issueToast(
        res.updatedCount === 1 ? `已添加标签 ${label}` : `已为 ${res.updatedCount} 张卡片添加 ${label}`,
        true,
      );
    },
    [commit, issueToast],
  );

  const removeTagFromCards = useCallback(
    (cardIds: string[], tag: string) => {
      const current = latestRef.current;
      const res = removeTagFromCardsOp(current.db, cardIds, tag);
      if (res.updatedCount === 0) return;
      commit(res.db, true);
      issueToast(`已移除 #${tag.replace(/^#/, '')}`, true);
    },
    [commit, issueToast],
  );

  const renameTag = useCallback(
    (oldTag: string, newTag: string) => {
      const current = latestRef.current;
      const res = renameTagOp(current.db, oldTag, newTag);
      if (res.updatedCount === 0) {
        issueToast('标签名称未变化或格式不合法');
        return;
      }
      commit(res.db, true);
      issueToast(
        res.merged
          ? `已将 #${res.oldTag} 合并到 #${res.newTag}（${res.updatedCount} 张卡）`
          : `已将 #${res.oldTag} 重命名为 #${res.newTag}（${res.updatedCount} 张卡）`,
        true,
      );
    },
    [commit, issueToast],
  );

  const deleteTag = useCallback(
    (tag: string) => {
      const current = latestRef.current;
      const res = deleteTagOp(current.db, tag);
      if (res.updatedCount === 0) return;
      commit(res.db, true);
      issueToast(`已从 ${res.updatedCount} 张卡片移除 #${res.tag}`, true);
    },
    [commit, issueToast],
  );

  // -------------------------------------------------------------------------
  // v3.2：分享 / 导入导出
  // -------------------------------------------------------------------------

  const openShare = useCallback(
    (scope: ShareScope) => {
      patchUi({
        share: { ...scope },
        // 分享面板是模态的：把同层的其它浮层收掉，避免遮罩叠遮罩
        cardShelf: null,
        libraryPopover: null,
        captureSheetOpen: false,
        isVaultSheetOpen: false,
        folderSheet: null,
      });
    },
    [patchUi],
  );

  const closeShare = useCallback(() => patchUi({ share: null }), [patchUi]);

  /**
   * 导入 Markdown：按 `# 一级标题` 切卡（文件没有标题就整篇一张卡）。
   * 卡片落进「当前捕获目标库」（库内 = 当前库，日志流 = 未归类），与随手记同一条落库规则。
   */
  const importMarkdown = useCallback(
    (text: string, _fileName?: string): number => {
      const current = latestRef.current;
      const source = text.replace(/\r\n?/g, '\n');
      if (!source.trim()) {
        errorToast('这个文件里没有可导入的文字');
        return 0;
      }
      const lines = source.split('\n');
      const headingIndexes = lines
        .map((line, index) => ({ line, index }))
        .filter((entry) => /^#\s+\S/.test(entry.line))
        .map((entry) => entry.index);
      const parts: string[] = [];
      if (headingIndexes.length > 0) {
        for (let i = 0; i < headingIndexes.length; i += 1) {
          const start = headingIndexes[i]!;
          const end = i + 1 < headingIndexes.length ? headingIndexes[i + 1]! : lines.length;
          const chunk = lines.slice(start, end).join('\n').trim();
          if (chunk) parts.push(chunk);
        }
      } else {
        parts.push(source.trim());
      }

      const libraryId = captureTargetLibraryId(current.db);
      const folderId = captureFolderId(current.db, libraryId, current.ui.activeTab === 'cards');
      const capturedDate = toTimestamp(new Date());
      // insertCard 把新卡放最前：倒序插入，卡片在流里的顺序才和文件顺序一致
      let nextDb = current.db;
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const card = makeRichNoteCard({ markdown: parts[i]!, capturedDate, libraryId, folderId });
        nextDb = insertCard(nextDb, card);
      }
      if (nextDb === current.db) return 0;
      if (nextDb.prefs.selectedDateFilter) nextDb = setPrefs(nextDb, { selectedDateFilter: null });
      commit(nextDb, true);
      const library = selectLibrary(nextDb, libraryId);
      issueToast(`已导入 ${parts.length} 张卡片到「${library?.title ?? '未归类'}」`, true);
      return parts.length;
    },
    [commit, errorToast, issueToast],
  );

  /** 恢复 JSON 备份：接受 `{ app, data }` 包装或裸 CrystalDb；校验不通过不落库。 */
  const restoreBackup = useCallback(
    (text: string): boolean => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        errorToast('备份文件不是合法 JSON');
        return false;
      }
      const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      const raw = record && 'data' in record ? record.data : parsed;
      if (!raw || typeof raw !== 'object') {
        errorToast('备份内容为空或格式不对');
        return false;
      }
      let db: CrystalDb;
      try {
        db = normalizeDb(raw);
      } catch (error) {
        errorToast(`备份解析失败：${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
      const errors = checkInvariants(db);
      if (errors.length > 0) {
        console.error('[crystal] 备份数据校验未通过：', errors);
        errorToast(`备份数据不完整：${errors[0]}`);
        return false;
      }
      // 本机 AI key / Tab 与预览偏好属于"这台设备"，不被备份覆盖
      const currentPrefs = latestRef.current.db.prefs;
      const nextDb: CrystalDb = {
        ...db,
        prefs: {
          ...db.prefs,
          ai: { ...DEFAULT_AI_PREFS, ...(currentPrefs.ai ?? {}) },
          activeTab: currentPrefs.activeTab ?? db.prefs.activeTab,
          captureTarget: currentPrefs.captureTarget ?? db.prefs.captureTarget,
          previewWidth: currentPrefs.previewWidth ?? db.prefs.previewWidth,
          fontMode: currentPrefs.fontMode ?? db.prefs.fontMode,
          uiMode: currentPrefs.uiMode ?? db.prefs.uiMode,
        },
      };
      commit(nextDb, true);
      patchUi({
        share: null,
        selectedCardIds: [],
        movingCardId: null,
        movingBulk: false,
        mountingCardId: null,
        mountSheetOpen: false,
        cardShelf: null,
        edgeLabelEdit: null,
        activeBoardItemId: null,
        detachedCardId: null,
        editorCardId: null,
        editorMode: 'full',
        composerCardId: null,
        settingsOpen: false,
        newLibraryOpen: false,
        newViewOpen: false,
        renamingItemId: null,
        captureSheetOpen: false,
        isVaultSheetOpen: false,
        folderSheet: null,
        activeTab: nextDb.prefs.activeTab ?? 'cards',
        isViewCanvasOpen: false,
      });
      const nav = resolveNavContext(nextDb);
      patchPrefs({
        activeTab: nextDb.prefs.activeTab ?? 'cards',
        activeLibraryId: nav.currentVaultId,
        activeViewId: nav.currentViewId,
        activeFolderId: nav.currentFolderId,
        selectedNodeId: nav.selectedNodeId,
        selectedDateFilter: null,
        tagFilter: null,
      });
      issueToast(`已恢复备份：${nextDb.cards.length} 张卡片 · ${nextDb.libraries.length} 个主库`, true);
      return true;
    },
    [commit, errorToast, issueToast, patchPrefs, patchUi],
  );

  // -------------------------------------------------------------------------
  // v3.2：看板待办列
  // -------------------------------------------------------------------------

  const setKanbanColumnKind = useCallback(
    (viewId: string, columnKey: string, kind: 'todo' | null) => {
      const db = latestRef.current.db;
      const next = setKanbanColumnKindOp(db, viewId, columnKey, kind);
      if (next === db) return;
      commit(next, true);
      issueToast(kind === 'todo' ? `「${columnKey}」已设为待办列` : `「${columnKey}」已取消待办列`, true);
    },
    [commit, issueToast],
  );

  const toggleKanbanTodo = useCallback(
    (itemId: string) => {
      commit(toggleKanbanTodoOp(latestRef.current.db, itemId), false);
    },
    [commit],
  );

  const addKanbanTodo = useCallback(
    (viewId: string, columnKey: string, title: string) => {
      const result = addKanbanTodoOp(latestRef.current.db, viewId, columnKey, title);
      if (!result.card) return;
      commit(result.db, true);
    },
    [commit],
  );

  const renameViewColumn = useCallback(
    (viewId: string, columnKey: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) {
        errorToast('列名不能为空');
        return;
      }
      const db = latestRef.current.db;
      const next = renameViewColumnOp(db, viewId, columnKey, trimmed);
      if (next === db) {
        if (trimmed !== columnKey) errorToast('这个列名已经被占用了');
        return;
      }
      commit(next, true);
    },
    [commit, errorToast],
  );

  // -------------------------------------------------------------------------
  // v3.2：导图卡片拖动 / 显示比例
  // -------------------------------------------------------------------------

  const moveViewCardToNode = useCallback(
    (itemId: string, targetNodeId: string, beforeItemId?: string | null) => {
      const db = latestRef.current.db;
      const next = moveViewCardToNodeOp(db, itemId, targetNodeId, beforeItemId ?? null);
      if (next === db) return;
      commit(next, true);
      issueToast('卡片已移到新分支', true);
    },
    [commit, issueToast],
  );

  const setMindmapCardScale = useCallback(
    (viewId: string, scale: number) => {
      commit(setMindmapCardScaleOp(latestRef.current.db, viewId, scale), false);
    },
    [commit],
  );

  // -------------------------------------------------------------------------
  // P0-1：Tauri 原生本地 Vault 切换与 WebDAV 增量同步
  // -------------------------------------------------------------------------

  const switchToVault = useCallback(
    async (path: string, mode: 'migrate' | 'open'): Promise<boolean> => {
      if (!isTauriRuntime()) {
        errorToast('本地文件夹存储仅在桌面客户端中可用');
        return false;
      }
      const trimmed = path.trim();
      if (!trimmed) {
        errorToast('请先选择本地目录');
        return false;
      }
      try {
        const {
          TauriFsAssetStore,
          TauriFsRepository,
          migrateCurrentDataToVault,
          setVaultPath,
        } = await import('@/data/tauriFs');

        if (mode === 'migrate') {
          const result = await migrateCurrentDataToVault(latestRef.current.db, trimmed);
          const nextRepo = new TauriFsRepository();
          await nextRepo.init();
          repoRef.current = nextRepo;
          setAssetStore(new TauriFsAssetStore());
          lastSavedRef.current = latestRef.current.db;
          patchUi({
            storageKind: 'tauri-fs',
            vaultPath: trimmed,
            fallbackReason: null,
            saving: 'saved',
            saveError: null,
          });
          issueToast(
            `已切换至本地 Vault（同步迁移 ${result.migratedAssets} 个附件 · ${result.migratedPages} 页墨迹）`,
          );
          return true;
        }

        // mode === 'open'：打开已有本地 Vault（若目录中已有 db.json 则载入，否则写入当前库）
        await setVaultPath(trimmed);
        const nextRepo = new TauriFsRepository();
        await nextRepo.init();
        const loaded = await nextRepo.loadAll();
        repoRef.current = nextRepo;
        setAssetStore(new TauriFsAssetStore());

        if (loaded) {
          const nextDb = repairFutureCaptures(normalizeDb(loaded));
          lastSavedRef.current = nextDb;
          dispatch({
            type: 'hydrate',
            db: nextDb,
            fallbackReason: null,
            storageKind: 'tauri-fs',
            vaultPath: trimmed,
          });
          issueToast(`已打开本地 Vault：${nextDb.cards.length} 张卡片 · ${nextDb.libraries.length} 个主库`);
        } else {
          await nextRepo.replaceAll(latestRef.current.db);
          await nextRepo.flush();
          lastSavedRef.current = latestRef.current.db;
          patchUi({
            storageKind: 'tauri-fs',
            vaultPath: trimmed,
            fallbackReason: null,
            saving: 'saved',
            saveError: null,
          });
          issueToast('已初始化新的本地 Vault 文件夹');
        }
        return true;
      } catch (err) {
        errorToast(`切换本地 Vault 失败：${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    },
    [errorToast, issueToast, patchUi],
  );

  const disconnectVault = useCallback(async (): Promise<boolean> => {
    if (!isTauriRuntime()) return false;
    try {
      const { setVaultPath, syncCurrentDataToIndexedDb } = await import('@/data/tauriFs');
      const idbRepo = await syncCurrentDataToIndexedDb(latestRef.current.db);
      await setVaultPath(null);
      repoRef.current = idbRepo;
      setAssetStore(new IndexedDbAssetStore());
      lastSavedRef.current = latestRef.current.db;
      patchUi({
        storageKind: 'indexeddb',
        vaultPath: null,
        webdavSyncStatus: 'idle',
        webdavSyncMessage: null,
      });
      issueToast('已切回内置浏览器存储（原本地文件夹数据仍保留在磁盘上）');
      return true;
    } catch (err) {
      errorToast(`切回内置存储失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }, [errorToast, issueToast, patchUi]);

  const syncWebDav = useCallback(async (): Promise<boolean> => {
    if (!isTauriRuntime()) {
      errorToast('WebDAV 同步仅在桌面客户端中可用');
      return false;
    }
    if (latestRef.current.ui.storageKind !== 'tauri-fs') {
      errorToast('请先启用本地 Vault 文件夹存储，再开启 WebDAV 同步');
      return false;
    }
    patchUi({ webdavSyncStatus: 'syncing', webdavSyncMessage: '正在与 WebDAV 同步…' });
    try {
      // 同步前先确保内存中的未防抖变更与待同步镜像落盘
      if (repoRef.current && lastSavedRef.current !== latestRef.current.db) {
        await persist(latestRef.current.db);
      }
      await repoRef.current?.flush?.();
      const { syncWebDavNow, TauriFsRepository } = await import('@/data/tauriFs');
      const result = await syncWebDavNow();

      if (result.status === 'conflict') {
        patchUi({
          webdavSyncStatus: 'conflict',
          webdavSyncMessage: result.message,
          webdavLastSyncedAt: result.syncedAt,
        });
        errorToast(result.message);
        return false;
      }

      if (result.pulledDb && repoRef.current) {
        const reloaded = await repoRef.current.loadAll();
        if (reloaded) {
          const nextDb = repairFutureCaptures(normalizeDb(reloaded));
          lastSavedRef.current = nextDb;
          if (repoRef.current instanceof TauriFsRepository) {
            void repoRef.current.syncMirrorsForDb(nextDb);
          }
          dispatch({
            type: 'hydrate',
            db: nextDb,
            fallbackReason: null,
            storageKind: repoRef.current.kind,
            vaultPath: latestRef.current.ui.vaultPath,
          });
        }
      }

      patchUi({
        webdavSyncStatus: 'synced',
        webdavSyncMessage: result.message,
        webdavLastSyncedAt: result.syncedAt,
      });
      if (result.status !== 'up_to_date') {
        issueToast(result.message);
      }
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      patchUi({ webdavSyncStatus: 'error', webdavSyncMessage: msg });
      errorToast(`WebDAV 同步失败：${msg}`);
      return false;
    }
  }, [errorToast, issueToast, patchUi, persist]);

  // Tauri Vault 模式下按配置定时自动同步 WebDAV
  useEffect(() => {
    if (!state.ui.hydrated || state.ui.storageKind !== 'tauri-fs' || !isTauriRuntime()) return;
    let disposed = false;
    let timerId: number | null = null;

    void (async () => {
      try {
        const { getWebDavConfig } = await import('@/data/tauriFs');
        const cfg = await getWebDavConfig();
        if (disposed || !cfg.enabled || !cfg.url.trim()) return;
        const intervalMs = Math.max(1, cfg.autoSyncMinutes || 5) * 60_000;
        timerId = window.setInterval(() => {
          if (latestRef.current.ui.webdavSyncStatus !== 'syncing') {
            void syncWebDav();
          }
        }, intervalMs);
      } catch {
        // 忽略读取失败
      }
    })();

    return () => {
      disposed = true;
      if (timerId !== null) window.clearInterval(timerId);
    };
  }, [state.ui.hydrated, state.ui.storageKind, syncWebDav]);

  const setViewDisplayMode = useCallback(
    (mode: ViewDisplayMode) => {
      patchUi({ viewDisplayMode: mode });
    },
    [patchUi],
  );

  const setActivePdfPage = useCallback(
    (page: number | null) => {
      if (latestRef.current.ui.activePdfPage === page) return;
      patchUi({ activePdfPage: page });
    },
    [patchUi],
  );

  const createQuickNoteCard = useCallback(
    (title: string): string | null => {
      const trimmed = title.trim();
      if (!trimmed) return null;
      const db = latestRef.current.db;
      const targetLibId =
        db.prefs.activeLibraryId && db.libraries.some((l) => l.id === db.prefs.activeLibraryId)
          ? db.prefs.activeLibraryId
          : UNCATEGORIZED_LIB_ID;
      const card = makeRichNoteCard({
        libraryId: targetLibId,
        folderId: db.prefs.activeFolderId ?? null,
        markdown: `## ${trimmed}\n`,
      });
      commit(insertCard(db, card), true);
      issueToast(`已新建并引用卡片「${trimmed}」`, true);
      return card.id;
    },
    [commit, issueToast],
  );

  const actions = useMemo<AppActions>(
    () => ({
      setCaptureText,
      sendCapture,
      openComposer,
      updateCardDoc,
      openEditor,
      setEditorMode,
      closeEditor,
      copyCardMarkdown,
      updateTableCell,
      addTableRow,
      updateWidgetState,
      togglePinCard,
      deleteCard,
      writeWidgetRow,
      toggleSelectCard,
      startSelection,
      setSelectedCards,
      clearSelection,
      moveSelectedToLibrary,
      mountSelectedToView,
      deleteSelected,
      moveCardToLibrary,
      openMoveLibrary,
      openLibraryPopover,
      closeLibraryPopover,
      openBulkMoveLibrary,
      closeMoveLibrary,
      openMountView,
      closeMountView,
      openBulkMountSheet,
      closeBulkMountSheet,
      mountCardToView: mountCardToViewAction,
      unmountViewItem,
      // v10 三栏导航 + 库 / 文件夹 / 视图上下文
      setActiveTab,
      openVaultSheet,
      closeVaultSheet,
      selectVault,
      selectFolder,
      openVaultCards,
      openLibrary,
      openView,
      closeView,
      selectViewNode,
      setCaptureSheetOpen,
      setCaptureTarget,
      // v10 库内文件夹
      openFolderManager,
      openFolderPicker,
      closeFolderSheet,
      createFolder,
      renameFolder,
      deleteFolder,
      moveCardsToFolder,
      openDayInCards,
      openNewLibrarySheet,
      closeNewLibrarySheet,
      createLibrary: createLibraryAction,
      renameLibrary,
      deleteLibrary,
      openNewViewSheet,
      closeNewViewSheet,
      createView: createViewAction,
      renameView,
      deleteView,
      setPdfViewPage,
      createPdfExcerptCard,
      showToast,
      createMindmapFromBoard,
      flattenMindmapToBoard,
      addViewColumn,
      removeViewColumn,
      moveBoardItem,
      moveKanbanCard,
      moveKanbanItems,
      addViewNode,
      addSiblingViewNode,
      renameViewNode,
      deleteViewNode,
      toggleViewNodeCollapse,
      setViewNodeColor,
      updateViewNodeStyle,
      resetViewNodeStyle,
      resetAllViewNodeStyles,
      applyNodeStyleToSiblings,
      setViewNodeFreePosition,
      resetMindmapFreePositions,
      moveViewNode,
      reorderViewNode,
      duplicateViewNodeSubtree,
      setMindmapLayout,
      setMindmapStyle,
      setAllViewNodesCollapsed,
      createCardOnMindmapNode,
      openRenameItem,
      closeRenameItem,
      // v8 白板 Section / 连线 / 视口 / Heptabase 交互增强
      addBoardSection,
      groupBoardItemsIntoSection,
      tidyBoardSection,
      tidyBoardItems,
      renameBoardSection,
      setBoardSectionColor,
      setBoardSectionLocked,
      setBoardSectionParent,
      moveBoardSection,
      resizeBoardSection,
      deleteBoardSection,
      updateBoardCardDisplayMode,
      resizeBoardCard,
      setBoardCardLocked,
      setBoardLocked,
      createBoardCardAt,
      moveBoardItemToSection,
      moveBoardItemsBatch,
      unmountViewItems,
      addBoardEdge,
      reverseBoardEdge,
      openEdgeLabelEdit,
      closeEdgeLabelEdit,
      updateEdgeLabel,
      removeBoardEdge,
      setActiveBoardItem,
      saveViewport,
      // v8 伴随式卡片仓
      openCardShelf,
      closeCardShelf,
      insertCardFromShelf,
      dropCardFromShelf,
      setSelectedDateFilter,
      openAiSheet,
      clearAiLaunch,
      closeAiSheet,
      runCraftsman: runCraftsmanAction,
      applyAiProposal,
      crystallizeTextToCard,
      openCardFromAi,
      openSettings,
      closeSettings,
      openSearch,
      closeSearch,
      detachCard,
      minimizeDetached,
      closeDetached,
      issueToast,
      reportError,
      undo,
      retrySave,
      setPreviewWidth,
      setAiMode,
      setAiKey,
      setAiModel,
      setAiBaseUrl,
      setAiPrefs,
      openAllStream,
      openLibrariesOverview,
      toggleDesktopSidebar,
      setDesktopRightDock,
      exportData,
      // v3.2 字体 / 界面模式 / 标签 / 分享 / 导入导出 / 待办列 / 导图卡片
      setFontMode,
      setUiMode,
      setTagFilter,
      addTagsToCards,
      removeTagFromCards,
      renameTag,
      deleteTag,
      openShare,
      closeShare,
      importMarkdown,
      restoreBackup,
      setKanbanColumnKind,
      toggleKanbanTodo,
      addKanbanTodo,
      renameViewColumn,
      moveViewCardToNode,
      setMindmapCardScale,
      resetStarter,
      resetSeed,
      clearAll,
      switchToVault,
      disconnectVault,
      syncWebDav,
      setViewDisplayMode,
      setActivePdfPage,
      createQuickNoteCard,
    }),
    [
      addBoardEdge,
      addBoardSection,
      createBoardCardAt,
      groupBoardItemsIntoSection,
      resizeBoardCard,
      setBoardCardLocked,
      setBoardLocked,
      setBoardSectionLocked,
      setBoardSectionParent,
      tidyBoardItems,
      tidyBoardSection,
      updateBoardCardDisplayMode,
      moveBoardItemsBatch,
      unmountViewItems,
      reverseBoardEdge,
      addSiblingViewNode,
      addTableRow,
      addViewColumn,
      addViewNode,
      applyNodeStyleToSiblings,
      createCardOnMindmapNode,
      duplicateViewNodeSubtree,
      moveViewNode,
      reorderViewNode,
      resetAllViewNodeStyles,
      resetMindmapFreePositions,
      resetViewNodeStyle,
      setAllViewNodesCollapsed,
      setMindmapLayout,
      setMindmapStyle,
      setViewNodeColor,
      setViewNodeFreePosition,
      updateViewNodeStyle,
      applyAiProposal,
      clearAll,
      clearSelection,
      closeAiSheet,
      closeBulkMountSheet,
      closeCardShelf,
      closeDetached,
      closeEdgeLabelEdit,
      closeEditor,
      closeFolderSheet,
      closeView,
      closeMountView,
      closeMoveLibrary,
      closeNewLibrarySheet,
      closeNewViewSheet,
      closeRenameItem,
      closeSearch,
      closeSettings,
      closeVaultSheet,
      copyCardMarkdown,
      createFolder,
      createLibraryAction,
      createMindmapFromBoard,
      createPdfExcerptCard,
      createViewAction,
      crystallizeTextToCard,
      deleteBoardSection,
      deleteCard,
      deleteFolder,
      deleteLibrary,
      deleteSelected,
      deleteView,
      setPdfViewPage,
      showToast,
      deleteViewNode,
      detachCard,
      dropCardFromShelf,
      exportData,
      flattenMindmapToBoard,
      importMarkdown,
      insertCardFromShelf,
      issueToast,
      minimizeDetached,
      mountCardToViewAction,
      mountSelectedToView,
      moveBoardItem,
      moveBoardItemToSection,
      moveBoardSection,
      moveCardToLibrary,
      moveKanbanCard,
      moveViewCardToNode,
      moveSelectedToLibrary,
      openAiSheet,
      openBulkMountSheet,
      openBulkMoveLibrary,
      openCardFromAi,
      openCardShelf,
      openComposer,
      openEdgeLabelEdit,
      openEditor,
      setEditorMode,
      openAllStream,
      openLibrariesOverview,
      toggleDesktopSidebar,
      setDesktopRightDock,
      openLibrary,
      openLibraryPopover,
      closeLibraryPopover,
      closeShare,
      openMountView,
      openMoveLibrary,
      openNewLibrarySheet,
      openNewViewSheet,
      openRenameItem,
      openSearch,
      openSettings,
      openShare,
      openVaultCards,
      openVaultSheet,
      openView,
      removeBoardEdge,
      removeViewColumn,
      renameBoardSection,
      renameLibrary,
      renameView,
      renameViewColumn,
      renameViewNode,
      reportError,
      resetStarter,
      resetSeed,
      resizeBoardSection,
      restoreBackup,
      retrySave,
      runCraftsmanAction,
      saveViewport,
      selectViewNode,
      sendCapture,
      setActiveBoardItem,
      setAiBaseUrl,
      setAiKey,
      setAiMode,
      setAiModel,
      setAiPrefs,
      setBoardSectionColor,
      setCaptureSheetOpen,
      setCaptureTarget,
      setCaptureText,
      setFontMode,
      setUiMode,
      setKanbanColumnKind,
      setMindmapCardScale,
      setPreviewWidth,
      setSelectedDateFilter,
      setSelectedCards,
      setActiveTab,
      selectFolder,
      selectVault,
      moveCardsToFolder,
      moveKanbanItems,
      openDayInCards,
      openFolderManager,
      openFolderPicker,
      renameFolder,
      setTagFilter,
      addTagsToCards,
      removeTagFromCards,
      renameTag,
      deleteTag,
      clearAiLaunch,
      startSelection,
      toggleKanbanTodo,
      togglePinCard,
      toggleSelectCard,
      toggleViewNodeCollapse,
      undo,
      unmountViewItem,
      updateCardDoc,
      updateEdgeLabel,
      updateTableCell,
      updateWidgetState,
      writeWidgetRow,
      switchToVault,
      disconnectVault,
      syncWebDav,
      setViewDisplayMode,
      setActivePdfPage,
      createQuickNoteCard,
    ],
  );

  const dbValue = useMemo<AppDbContextValue>(() => ({ db: state.db, view }), [state.db, view]);
  const captureDraftValue = useMemo<CaptureDraftContextValue>(
    () => ({ captureText, setCaptureText }),
    [captureText, setCaptureText],
  );
  const value = useMemo<AppContextValue>(() => ({ state, actions, view }), [state, actions, view]);

  return (
    <AppActionsContext.Provider value={actions}>
      <AppDbContext.Provider value={dbValue}>
        <CaptureDraftContext.Provider value={captureDraftValue}>
          <ToastContext.Provider value={toast}>
            <AppContext.Provider value={value}>{children}</AppContext.Provider>
          </ToastContext.Provider>
        </CaptureDraftContext.Provider>
      </AppDbContext.Provider>
    </AppActionsContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// hooks
// ---------------------------------------------------------------------------

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp 必须在 <AppProvider> 内使用');
  return context;
}

/** 仅订阅引用稳定的 actions，不随 state.db / state.ui 变化重渲染。 */
export function useAppActions(): AppActions {
  const context = useContext(AppActionsContext);
  if (!context) throw new Error('useAppActions 必须在 <AppProvider> 内使用');
  return context;
}

/** 仅订阅数据库快照与派生视图，不受弹窗开关等纯 UI 状态影响。 */
export function useAppDb(): AppDbContextValue {
  const context = useContext(AppDbContext);
  if (!context) throw new Error('useAppDb 必须在 <AppProvider> 内使用');
  return context;
}

/** 独立订阅随手记草稿，输入文字时只重渲染输入控件本身。 */
export function useCaptureDraft(): CaptureDraftContextValue {
  const context = useContext(CaptureDraftContext);
  if (!context) throw new Error('useCaptureDraft 必须在 <AppProvider> 内使用');
  return context;
}

/** 独立订阅底部 Toast，弹出与自动消失不触发主工作区重渲染。 */
export function useToastState(): ToastState | null {
  return useContext(ToastContext);
}

/** 是否处于简洁模式（隐藏全部解释、引导与副标题文字）。 */
export function useConciseMode(): boolean {
  const { db } = useAppDb();
  return (db.prefs.uiMode ?? 'standard') === 'concise';
}