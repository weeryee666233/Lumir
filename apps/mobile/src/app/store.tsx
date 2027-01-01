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
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  AI_THREADS_SYNC_EVENT,
  EDITOR_FOCUS_BLOCK_EVENT,
  EDITOR_INSERT_MARKDOWN_EVENT,
  EDITOR_JUMP_BLOCK_EVENT,
  PDF_JUMP_PAGE_EVENT,
  type EditorFocusBlockDetail,
  type EditorInsertMarkdownDetail,
  type EditorJumpBlockDetail,
  type PdfJumpPageDetail,
} from './events';
import type { AiProposal, AiScopeKind, CraftOutput } from '@lumir/core/ai';
import { applyAiProposalToDb, mergeAiPrefsWithProfiles, runCraftsman } from '@lumir/core/ai';
import { clearChatThreads } from '@lumir/core/ai/history';
import { resolveDailyNoteDraft } from '@/extension-host/registry';
import { newId } from '@lumir/core/lib/id';
import {
  createLumirKernel,
  createSharedDomainCommands,
  type LumirKernelState,
  type LumirKernelStore,
} from '@lumir/app-core';
import { createRepository } from '@/data/memory';
import { buildSeedDb, buildStarterDb } from '@/data/seed';
import { mergeScenarioPackIntoDb } from '@lumir/core/data/seedScenario';
import {
  PersistenceService,
  getAssetStore,
  getStorageServices,
  type RepositoryKind,
} from '@lumir/storage';
import { exportLumirArchive, parseLumirBackupBytes } from '@lumir/core/lib/lumirArchive';
import { SyncCoordinator } from '@lumir/sync/coordinator';
import {
  isRemoteSyncConfigured,
  loadWebDavConfig,
  recordSyncedStateAfterPull,
  remoteSyncProviderLabel,
  runMobileWebDavSync,
  type SyncProvider,
  type WebDavConflictResolution,
} from '@/data/mobileWebdav';
import { exportArchiveFile } from '@/lib/share';
import { rebaseSyncResult } from '@lumir/core/domain/syncMerge';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { DEFAULT_AI_PREFS, normalizeDb, repairFutureCaptures, sanitizeAiPrefsForExport, validateSnapshot } from '@lumir/core/domain/migrate';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import { docHasContent, listTableBlocks, markdownFromDoc, toggleCheckListItemInDoc } from '@lumir/core/domain/richdoc';
import {
  addBinding,
  addBoardEdge as addBoardEdgeOp,
  addBoardTextNode as addBoardTextNodeOp,
  addFloatingViewNode as addFloatingViewNodeOp,
  addKanbanCard as addKanbanCardOp,
  addKanbanTodo as addKanbanTodoOp,
  addMindmapBoundary as addMindmapBoundaryOp,
  addMindmapRelation as addMindmapRelationOp,
  addMindmapSummary as addMindmapSummaryOp,
  addSiblingViewNode as addSiblingViewNodeOp,
  addTagsToCards as addTagsToCardsOp,
  addViewColumn as addViewColumnOp,
  addViewNode as addViewNodeOp,
  alignBoardItems as alignBoardItemsOp,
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
  extractBlocksToNewCard as extractBlocksToNewCardOp,
  flattenMindmapToBoard as flattenMindmapToBoardOp,
  groupBoardItemsIntoSection as groupBoardItemsIntoSectionOp,
  importMindmapOutline as importMindmapOutlineOp,
  inlineCardEmbedToSection as inlineCardEmbedToSectionOp,
  insertCard,
  insertCardsBatch,
  insertParentViewNode as insertParentViewNodeOp,
  linkUnlinkedMention as linkUnlinkedMentionOp,
  makeInteractiveCard,
  makeNoteCardFromTable,
  makeRichNoteCard,
  mountCardToView,
  moveBoardItem as moveBoardItemOp,
  moveBoardItemsBatch as moveBoardItemsBatchOp,
  moveBoardItemToSection as moveBoardItemToSectionOp,
  moveBoardSectionTo as moveBoardSectionToOp,
  moveCardToLibrary as moveCardToLibraryOp,
  moveCardsToLibraryBatch,
  moveCardsToFolder as moveCardsToFolderOp,
  moveLibraryFolder as moveLibraryFolderOp,
  moveViewToFolder as moveViewToFolderOp,
  moveKanbanItems as moveKanbanItemsOp,
  moveKanbanCard as moveKanbanCardOp,
  moveViewCardToNode as moveViewCardToNodeOp,
  moveViewNode as moveViewNodeOp,
  outdentViewNode as outdentViewNodeOp,
  purgeTrashedCards as purgeTrashedCardsOp,
  removeBoardEdge as removeBoardEdgeOp,
  removeBoardTextNode as removeBoardTextNodeOp,
  removeCard,
  removeCardsBatch as removeCardsBatchOp,
  removeMindmapBoundary as removeMindmapBoundaryOp,
  removeMindmapRelation as removeMindmapRelationOp,
  removeMindmapSummary as removeMindmapSummaryOp,
  removeTagFromCards as removeTagFromCardsOp,
  removeViewColumn as removeViewColumnOp,
  renameBoardSection as renameBoardSectionOp,
  renameLibrary as renameLibraryOp,
  renameLibraryFolder as renameLibraryFolderOp,
  renameTag as renameTagOp,
  renameView as renameViewOp,
  renameViewColumn as renameViewColumnOp,
  renameViewNode as renameViewNodeOp,
  reorderViewColumns as reorderViewColumnsOp,
  reorderViewNode as reorderViewNodeOp,
  resetAllViewNodeStyles as resetAllViewNodeStylesOp,
  resetMindmapFreePositions as resetMindmapFreePositionsOp,
  resetViewNodeStyle as resetViewNodeStyleOp,
  restoreCardsBatch as restoreCardsBatchOp,
  reverseBoardEdge as reverseBoardEdgeOp,
  setAllViewNodesCollapsed as setAllViewNodesCollapsedOp,
  setBoardLocked as setBoardLockedOp,
  setBoardSectionParent as setBoardSectionParentOp,
  setCardPinned as setCardPinnedOp,
  setCardTitleStyle as setCardTitleStyleOp,
  setKanbanColumnKind as setKanbanColumnKindOp,
  setLibraryIcon as setLibraryIconOp,
  setMindmapCardScale as setMindmapCardScaleOp,
  setMindmapLayout as setMindmapLayoutOp,
  setMindmapStyle as setMindmapStyleOp,
  setPdfViewPage as setPdfViewPageOp,
  setPrefs,
  setViewNodeColor as setViewNodeColorOp,
  setViewNodeFreePosition as setViewNodeFreePositionOp,
  setViewViewport as setViewViewportOp,
  splitCardIntoCards as splitCardIntoCardsOp,
  tidyBoardItems as tidyBoardItemsOp,
  tidyBoardSection as tidyBoardSectionOp,
  toggleKanbanTodo as toggleKanbanTodoOp,
  toggleViewNodeCollapsed,
  trashCardsBatch as trashCardsBatchOp,
  unmountViewItem as unmountViewItemOp,
  updateBoardCardItem as updateBoardCardItemOp,
  updateBoardEdge as updateBoardEdgeOp,
  updateBoardSection as updateBoardSectionOp,
  updateBoardTextNode as updateBoardTextNodeOp,
  updateCardDoc as updateCardDocOp,
  updateCardMeta as updateCardMetaOp,
  updateInteractivePayload as updateInteractivePayloadOp,
  updateKanbanColumnMeta as updateKanbanColumnMetaOp,
  updateKanbanViewConfig as updateKanbanViewConfigOp,
  updateLibraryPropertySchema as updateLibraryPropertySchemaOp,
  updateMindmapBoundary as updateMindmapBoundaryOp,
  updateMindmapRelation as updateMindmapRelationOp,
  updateMindmapSummary as updateMindmapSummaryOp,
  updateTableCell as updateTableCellOp,
  updateViewNodeExtras as updateViewNodeExtrasOp,
  updateViewNodeStyle as updateViewNodeStyleOp,
  updateWidgetState as updateWidgetStateOp,
  type BoardAlignmentKind,
  type ExtractBlocksOptions,
  type ViewNodeStylePatch,
} from '@lumir/core/domain/ops';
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
} from '@lumir/core/domain/selectors';
import { dayKeyOfTimestamp, todayKey, toTimestamp } from '@lumir/core/lib/date';
import {
  cardLabel,
  UNCATEGORIZED_LIB_ID,
  type AiPrefs,
  type AppLanguage,
  type AppTab,
  type BoardAnchor,
  type BoardEdgeArrow,
  type BoardEdgeStyle,
  type BoardTextNode,
  type Card,
  type CardPropertyDef,
  type CardPropertyValue,
  type CaptureTarget,
  type CrystalDb,
  type CustomCardTemplate,
  type CustomThemeDefinition,
  type DisplayMode,
  type DocTitleAlign,
  type DocTitleColor,
  type EditorFontSize,
  type FontMode,
  type HeadingAlign,
  type HeadingFontSize,
  type InteractivePayload,
  type Library,
  type LibraryFolder,
  type MindmapLayoutMode,
  type MindmapStyleConfig,
  type NodeColor,
  type NodeMarker,
  type NoteCard,
  type PdfAnchorRect,
  type PdfViewConfig,
  type Prefs,
  type ReadingWidth,
  type RichBlock,
  type RichDoc,
  type SectionColor,
  type SidebarExtensionFlag,
  type ThemeMode,
  type UiMode,
  type ViewCardItem,
  type ViewNodeItem,
  type ViewType,
  type WorkspaceView,
} from '@lumir/core/domain/types';
import { defaultStateForFormula } from '@lumir/core/domain/customCardSchema';
import { CORE_MODULES, toggleModuleInPrefs, type CoreModuleId } from '@lumir/core/domain/modules';
import { saveStoredLanguage } from '@/i18n';

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

export type PreviewWidth = 'sm' | 'md' | 'tablet';

/** v9 主界面三栏。 */
export type { AppTab };

/** v8：全屏编辑器（聚焦写作） / Side-Peek 伴随编辑器（桌面右栏）。 */
export type EditorMode = 'full' | 'peek';

/** 桌面右栏模式：伴随编辑 / 晶体 AI / 宽屏并排 / 收起 */
export type DesktopRightDock = 'editor' | 'ai' | 'split' | 'closed';

/** 空间视图呈现模式：原生画布 / 顺序阅读成文（Assemble View） */
export type ViewDisplayMode = 'canvas' | 'assemble';

/** WebDAV / S3 远程同步状态 */
export type WebDavSyncStatus = 'idle' | 'syncing' | 'synced' | 'conflict' | 'error';

/** 离线手动新建活体交互卡预设 */
export type InteractivePreset =
  | 'flashcard_deck'
  | 'vram_calculator'
  | 'weighted_matrix'
  | 'formula_calculator';

/** 打开视图时的精准定位参数（PDF 页码锚点 / 白板卡片 / 导图分支） */
export interface OpenViewOptions {
  pdfPage?: number | null;
  highlightCardId?: string;
  boardItemId?: string | null;
  nodeItemId?: string | null;
  mode?: ViewDisplayMode;
}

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

/** v10 文件夹弹层：管理（新建 / 改名 / 删除）或在移动卡片/视图时挑选目标文件夹。 */
export type FolderSheetState =
  | { mode: 'manage'; create?: boolean; initialParentId?: string | null }
  | { mode: 'pick'; cardIds: string[] }
  | { mode: 'pickView'; viewId: string };

/** 标签管理弹层：全局/当前库浏览、筛选、重命名/合并、删除，或为单张/多张卡打标签。 */
export type TagSheetState =
  | { mode: 'manage' }
  | { mode: 'pick'; cardIds: string[] };

/** 场景化召唤晶体 AI 时的预置意图（编辑器伴随写 / 收集箱整理 / 每日复盘 / 标签治理 / 搜索升级）。 */
export interface AiLaunchOptions {
  initialPrompt?: string;
  autoSend?: boolean;
  scope?: AiScopeKind;
  /** 可选：指定聚焦某张卡片（如从卡片菜单「问晶体 AI」进入） */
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
  /** 标签管理与打标签弹层。 */
  tagSheet: TagSheetState | null;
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
  newViewInitialType: ViewType;
  /** 导图分支重命名弹层 */
  renamingItemId: string | null;
  aiSheetOpen: boolean;
  aiLaunch: AiLaunchRequest | null;
  aiRunning: boolean;
  settingsOpen: boolean;
  trashOpen: boolean;
  graphOpen: boolean;
  customStudioOpen: boolean;
  /** 全屏二级页：知识地图（Knowledge Atlas） */
  atlasOpen: boolean;
  atlasLibraryId: string | null;
  atlasFocusCardId: string | null;
  atlasLayoutMode?: 'semantic' | 'topology' | 'library';
  /** 全屏二级页：全局待办中心（Tasks Hub） */
  tasksHubOpen: boolean;
  tasksHubLibraryId: string | null;
  /** 全屏二级页：日历视图（Calendar） */
  calendarOpen: boolean;
  calendarLibraryId: string | null;
  /** 全屏二级页：FSRS 间隔复习（Flashcards） */
  flashcardsOpen: boolean;
  flashcardsDeckCardId: string | null;
  searchOpen: boolean;
  /** 正在全屏/侧滑编辑的文档卡；null = 编辑器关闭 */
  editorCardId: string | null;
  /** 编辑器的呈现方式：日志流全屏 / 空间视图 Side-Peek */
  editorMode: EditorMode;
  /** 卡片跳转返回栈（在编辑器内点击双链/反链跳转后可逐级返回） */
  editorHistory: string[];
  /** 局部引用跳转目标块 id；编辑器消费滚动高亮后清空 */
  editorFocusBlockId: string | null;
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
  /** 桌面工作台：右侧伴随栏模式（伴随编辑 / 晶体 AI / 宽屏并排 / 收起） */
  desktopRightDock: DesktopRightDock;
  /** 本地底层存储模式 */
  storageKind: RepositoryKind;
  /** Tauri 本地 Vault 路径（仅 tauri-fs 模式有值） */
  vaultPath: string | null;
  /** 远程同步状态（WebDAV / S3 对象存储） */
  webdavSyncStatus: WebDavSyncStatus;
  webdavInkConflict?: boolean;
  webdavSyncMessage: string | null;
  webdavLastSyncedAt: number | null;
  remoteSyncProvider: SyncProvider;
  /** 空间视图呈现模式：画布 / 顺序阅读成文 */
  viewDisplayMode: ViewDisplayMode;
  /** PDF 视图当前正在阅读的页码（供 Lumir AI 读取页码上下文） */
  activePdfPage: number | null;
  /** 聚焦的主库 id（专注浏览单个主库，持久化于本机） */
  focusedLibraryId: string | null;
  /** 当前激活的 AI 会话 ID（供跨入口共享同一会话源） */
  aiActiveThreadId: string | null;
}

export interface AppState {
  db: CrystalDb;
  ui: UiState;
  history: CrystalDb[];
  future: CrystalDb[];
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
  tagSheet: null,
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
  newViewInitialType: 'board',
  renamingItemId: null,
  aiSheetOpen: false,
  aiLaunch: null,
  aiRunning: false,
  settingsOpen: false,
  trashOpen: false,
  graphOpen: false,
  customStudioOpen: false,
  atlasOpen: false,
  atlasLibraryId: null,
  atlasFocusCardId: null,
  tasksHubOpen: false,
  tasksHubLibraryId: null,
  calendarOpen: false,
  calendarLibraryId: null,
  flashcardsOpen: false,
  flashcardsDeckCardId: null,
  searchOpen: false,
  editorCardId: null,
  editorMode: 'full',
  editorHistory: [],
  editorFocusBlockId: null,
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
  remoteSyncProvider: loadWebDavConfig().provider,
  viewDisplayMode: 'canvas',
  activePdfPage: null,
  focusedLibraryId: (() => {
    try {
      const raw = typeof window !== 'undefined' ? getStorageServices().kv.getItem('lumir_focused_library_v1') : null;
      return raw && raw.trim() ? raw.trim() : null;
    } catch {
      return null;
    }
  })(),
  aiActiveThreadId: null,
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
  | { type: 'redo' }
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
        future: [],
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
      const future = action.pushHistory ? [] : state.future;
      return { ...state, db: action.db, history, future };
    }
    case 'prefs':
      return { ...state, db: setPrefs(state.db, action.patch) };
    case 'undo': {
      if (state.history.length === 0) return state;
      const [previous, ...rest] = state.history;
      const future = [state.db, ...state.future].slice(0, MAX_HISTORY);
      // 撤销回滚"内容"，不回滚导航 / 筛选：用户刚点开的主库视图、刚选的分支不该被静默换掉。
      return { ...state, db: setPrefs(previous, state.db.prefs), history: rest, future };
    }
    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      const history = [state.db, ...state.history].slice(0, MAX_HISTORY);
      return { ...state, db: setPrefs(next, state.db.prefs), history, future: rest };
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
    future: [],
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
  sendCapture(options?: { libraryId?: string; folderId?: string | null }): void;
  /** 底部输入放大：把草稿落成一张卡（归当前目标库或指定库）并打开全屏编辑器继续写 */
  openComposer(options?: { libraryId?: string; folderId?: string | null }): void;

  // 卡片编辑
  updateCardDoc(cardId: string, blocks: readonly RichBlock[]): void;
  /** 打开文档编辑器；mode='peek' 时在桌面右侧伴随栏呈现 */
  openEditor(
    cardId: string,
    mode?: EditorMode,
    options?: { recordHistory?: boolean; preserveMode?: boolean; focusBlockId?: string },
  ): void;
  clearEditorFocusBlock(): void;
  setEditorMode(mode: EditorMode): void;
  goBackEditor(): void;
  closeEditor(): void;
  setCardTitleStyle(
    cardId: string,
    patch: { titleColor?: DocTitleColor; titleAlign?: DocTitleAlign },
  ): void;
  updateCardMeta(
    cardId: string,
    patch: {
      icon?: string | null;
      cover?: string | null;
      aliases?: string[] | null;
      properties?: Record<string, CardPropertyValue | null | undefined>;
    },
  ): void;
  batchUpdateCardProperties(
    updates: ReadonlyArray<{
      cardId: string;
      properties: Record<string, CardPropertyValue | null | undefined>;
    }>,
    toastMsg?: string,
  ): number;
  linkUnlinkedMention(sourceCardId: string, targetCardId: string, matchedTerm: string): void;
  extractBlocksToNewCard(sourceCardId: string, options: ExtractBlocksOptions): string | null;
  splitCardIntoCards(sourceCardId: string, options?: { replaceMode?: 'embed' | 'link' | 'keep' }): string[];
  inlineCardEmbedToSection(hostCardId: string, embedBlockId: string): boolean;
  copyCardMarkdown(cardId: string): void;
  updateTableCell(cardId: string, blockId: string, rowIndex: number, colIndex: number, value: string): void;
  addTableRow(cardId: string, blockId: string, row?: string[]): void;
  updateWidgetState(cardId: string, state: Record<string, number | string>): void;
  /** 离线手动新建一张活体交互卡（抽认卡 / 显存测算 / 决策矩阵 / 公式计算） */
  createInteractiveCard(
    preset: InteractivePreset,
    options?: { title?: string; libraryId?: string; folderId?: string | null; openEditor?: boolean },
  ): string | null;
  /** 更新活体交互卡标题或自定义配置（如手动添加抽认卡条目） */
  updateInteractivePayload(
    cardId: string,
    patch: { title?: string; customConfig?: InteractivePayload['customConfig'] },
  ): void;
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
  moveCardToLibrary(cardId: string, libraryId: string, folderId?: string | null): void;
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
  /** 卡片页选中库内文件夹；null = 全部卡片（可选传 libraryId 一步跨库直达）。 */
  selectFolder(folderId: string | null, libraryId?: string): void;
  /** 回到当前库的「全部卡片」：切到「卡片」Tab。 */
  openVaultCards(libraryId?: string): void;
  /** 进入某个库的视图列表。 */
  openLibrary(libraryId: string): void;
  /** 打开某个视图画布（视图 Tab），可选精准定位到 PDF 页码 / 白板卡 / 导图分支。 */
  openView(viewId: string, options?: OpenViewOptions): void;
  /** 从画布退回当前库的视图列表（仍停在「视图」Tab）。 */
  closeView(): void;
  selectViewNode(itemId: string | null): void;
  setCaptureSheetOpen(open: boolean): void;
  /** v9：快速记录默认落点（跟随当前库 / 固定未归类）。 */
  setCaptureTarget(target: CaptureTarget): void;

  // v10：库内文件夹
  openFolderManager(create?: boolean, initialParentId?: string | null): void;
  openFolderPicker(cardIds: string[]): void;
  openViewFolderPicker(viewId: string): void;
  closeFolderSheet(): void;
  /** 新建文件夹并切到它；返回新文件夹 id */
  createFolder(title: string, parentId?: string | null): string | null;
  renameFolder(folderId: string, title: string): void;
  moveLibraryFolder(folderId: string, parentId: string | null): void;
  moveViewToFolder(viewId: string, folderId: string | null, targetLibraryId?: string): void;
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
  setBoardSectionCollapsed(sectionId: string, collapsed: boolean): void;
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
  updateBoardEdgeStyle(
    viewId: string,
    edgeId: string,
    patch: {
      label?: string | null;
      style?: BoardEdgeStyle;
      dashed?: boolean;
      arrow?: BoardEdgeArrow;
      color?: SectionColor | null;
    },
  ): void;
  setBoardCardColor(itemId: string, color: SectionColor | null): void;
  alignBoardItems(
    viewId: string,
    itemIds: readonly string[],
    alignment: BoardAlignmentKind,
    measuredHeights?: Readonly<Record<string, number>>,
  ): void;
  addBoardTextNode(viewId: string, input: Omit<BoardTextNode, 'id'>): string | null;
  updateBoardTextNode(
    viewId: string,
    nodeId: string,
    patch: Partial<Omit<BoardTextNode, 'id' | 'kind'>>,
  ): void;
  removeBoardTextNode(viewId: string, nodeId: string): void;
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
  setLibraryIcon(libraryId: string, icon: string): void;
  updateLibraryPropertySchema(libraryId: string, schema: readonly CardPropertyDef[]): void;
  deleteLibrary(libraryId: string): void;
  /** 聚焦某个主库（仅聚焦浏览该主库） */
  focusLibrary(libraryId: string): void;
  /** 退出主库聚焦 */
  clearFocusedLibrary(): void;

  // 视图管理
  openNewViewSheet(initialType?: ViewType): void;
  closeNewViewSheet(): void;
  createView(
    title: string,
    viewType: ViewType,
    pdf?: PdfViewConfig,
    libraryId?: string,
    folderId?: string | null,
  ): void;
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
    highlightColor?: 'amber' | 'jade' | 'accent' | 'rose';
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
  deleteViewNode(itemId: string, mode?: 'legacy' | 'subtree' | 'promote-keep'): void;
  addFloatingViewNode(viewId: string, title: string, pos: { x: number; y: number }): string | null;
  insertParentViewNode(itemId: string, title?: string): string | null;
  outdentViewNode(itemId: string): void;
  updateViewNodeExtras(
    itemId: string,
    patch: {
      note?: string | null;
      labels?: string[] | null;
      markers?: NodeMarker[] | null;
      task?: 'todo' | 'done' | null;
      callout?: string | null;
      hyperlink?: string | null;
      structure?: MindmapLayoutMode | null;
      floatingPos?: { x: number; y: number } | null;
    },
  ): void;
  addMindmapRelation(
    viewId: string,
    fromNodeId: string,
    toNodeId: string,
    label?: string,
    color?: NodeColor,
  ): void;
  updateMindmapRelation(
    viewId: string,
    relationId: string,
    patch: { label?: string | null; color?: NodeColor | null; dashed?: boolean },
  ): void;
  removeMindmapRelation(viewId: string, relationId: string): void;
  addMindmapSummary(viewId: string, nodeIds: readonly string[], title?: string, color?: NodeColor): void;
  updateMindmapSummary(
    viewId: string,
    summaryId: string,
    patch: { title?: string; color?: NodeColor | null },
  ): void;
  removeMindmapSummary(viewId: string, summaryId: string): void;
  addMindmapBoundary(
    viewId: string,
    nodeIds: readonly string[],
    title?: string,
    color?: SectionColor,
  ): void;
  updateMindmapBoundary(
    viewId: string,
    boundaryId: string,
    patch: { title?: string | null; color?: SectionColor },
  ): void;
  removeMindmapBoundary(viewId: string, boundaryId: string): void;
  importMindmapOutline(viewId: string, parentNodeId: string, rawText: string): number;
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

  // v3.2 字体 / 主题 / 排版 / 语言 / 界面模式 / 标签
  setThemeMode(mode: ThemeMode): void;
  saveCustomTheme(theme: CustomThemeDefinition, options?: { activate?: boolean }): void;
  deleteCustomTheme(themeId: string): void;
  setEditorFontSize(size: EditorFontSize): void;
  setHeadingAlign(align: HeadingAlign): void;
  setHeadingFontSize(size: HeadingFontSize): void;
  setColorfulHeadings(enabled: boolean): void;
  setReadingWidth(width: ReadingWidth): void;
  setLanguage(lang: AppLanguage): void;
  /** 字体：跟随系统（默认）/ 晶体字体（打包 Inter + JetBrains Mono）/ 书卷衬线 */
  setFontMode(mode: FontMode): void;
  /** 界面模式：标准（带解释引导）/ 简洁（隐藏所有解释文字） */
  setUiMode(mode: UiMode): void;
  /** 日志流只看某个 #标签；null = 清掉筛选。会同时清日期筛选。 */
  setTagFilter(tag: string | null, options?: { global?: boolean }): void;
  /** 打开标签管理抽屉（浏览 / 搜索 / 重命名 / 合并 / 删除） */
  openTagManager(): void;
  /** 为单张或多张卡片打标签 / 移除标签 */
  openTagPicker(cardIds: string[]): void;
  closeTagSheet(): void;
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
  /** 导出完整无损备份包（.lumir ZIP：含核心快照 + PDF 资产 + 白板/PDF 墨迹） */
  exportArchive(): Promise<void>;
  /** 恢复 .lumir / .zip 无损归档或 .json 备份（含旁路资产与墨迹） */
  restoreBackupArchive(buffer: ArrayBuffer): Promise<boolean>;

  // v3.2 看板待办列与看板增强
  setKanbanColumnKind(viewId: string, columnKey: string, kind: 'todo' | null): void;
  /** 勾选 / 取消勾选一条待办（不压历史） */
  toggleKanbanTodo(itemId: string): void;
  /** 在待办列底部快速加一条待办（造卡 + 挂列 + 置顶在该列） */
  addKanbanTodo(viewId: string, columnKey: string, title: string): void;
  addKanbanCard(viewId: string, columnKey: string, title: string): void;
  renameViewColumn(viewId: string, columnKey: string, title: string): void;
  updateKanbanColumnMeta(
    viewId: string,
    columnKey: string,
    patch: { color?: SectionColor | null; wipLimit?: number | null; collapsed?: boolean },
  ): void;
  reorderViewColumns(viewId: string, orderedColumns: readonly string[]): void;
  updateKanbanViewConfig(
    viewId: string,
    patch: { kanbanShowCover?: boolean; kanbanVisibleProps?: string[] },
  ): void;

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
  setAiActiveThreadId(threadId: string | null): void;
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
  openTrash(): void;
  closeTrash(): void;
  openGraph(): void;
  closeGraph(): void;
  openCustomStudio(): void;
  closeCustomStudio(): void;
  openAtlas(libraryId?: string | null, focusCardId?: string | null, layoutMode?: 'semantic' | 'topology' | 'library'): void;
  closeAtlas(): void;
  openTasksHub(libraryId?: string | null): void;
  closeTasksHub(): void;
  openCalendar(libraryId?: string | null): void;
  closeCalendar(): void;
  openFlashcards(deckCardId?: string | null): void;
  closeFlashcards(): void;
  toggleModule(moduleId: CoreModuleId, enabled: boolean): void;
  setExtensionFlag(flag: SidebarExtensionFlag, enabled: boolean): void;
  // 模板 / 日记 / 任务 / 闪卡 / 批量导入工作流
  openDailyNote(dateKey?: string): string | null;
  createCardFromTemplate(input: {
    markdown: string;
    icon?: string;
    libraryId?: string;
    folderId?: string | null;
    properties?: Record<string, CardPropertyValue>;
    openEditor?: boolean;
  }): string | null;
  toggleCardTask(cardId: string, blockId: string, checked?: boolean): boolean;
  quickAddTaskToToday(text: string): boolean;
  createFlashcardDeckFromDrafts(input: {
    title: string;
    cards: readonly { id?: string; front: string; back: string; hint?: string; sourceCardId?: string }[];
    libraryId?: string;
    targetDeckCardId?: string | null;
    sourceCardId?: string;
    model?: string;
    openReview?: boolean;
  }): string | null;
  commitImportedDb(nextDb: CrystalDb, toastMsg: string): void;
  saveCustomCardTemplate(template: CustomCardTemplate): void;
  deleteCustomCardTemplate(templateId: string): void;
  createCustomCardFromTemplate(
    template: Pick<CustomCardTemplate, 'title' | 'formula'>,
    options?: { libraryId?: string; folderId?: string | null; openEditor?: boolean },
  ): string | null;
  restoreCards(cardIds: readonly string[]): void;
  purgeCards(cardIds: readonly string[]): void;
  emptyTrash(): void;
  openSearch(): void;
  closeSearch(): void;
  detachCard(cardId: string): void;
  minimizeDetached(minimized: boolean): void;
  closeDetached(): void;
  issueToast(message: string, undoable?: boolean): void;
  reportError(message: string): void;
  undo(): void;
  redo(): void;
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
  syncWebDav(
    resolution?: WebDavConflictResolution,
    options?: { silent?: boolean },
  ): Promise<boolean>;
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
const LumirKernelContext = createContext<LumirKernelStore | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => createInitialState(emptyDb()));
  const [captureText, setCaptureTextState] = useState('');
  const [toast, setToast] = useState<ToastState | null>(null);
  const captureTextRef = useRef('');
  const persistenceRef = useRef<PersistenceService | null>(null);
  const syncCoordinatorRef = useRef<SyncCoordinator | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastSyncedContentDbRef = useRef<CrystalDb | null>(null);
  /** 本次打开编辑器后是否已压过快照：第一次编辑可撤销，之后的自动保存不刷历史栈 */
  const editorCheckpointRef = useRef(false);
  const latestRef = useRef(state);
  latestRef.current = state;
  const kernelRef = useRef<LumirKernelStore | null>(null);
  if (!kernelRef.current) {
    kernelRef.current = createLumirKernel({ initialDb: state.db });
  }
  // 将当前权威状态同步镜像到无框架 Zustand Kernel，支持组件细粒度订阅与外部桥接
  useEffect(() => {
    const kernel = kernelRef.current;
    if (!kernel) return;
    kernel.setState({
      db: state.db,
      history: state.history,
      future: state.future,
      hydrated: state.ui.hydrated,
      saving: state.ui.saving,
      saveError: state.ui.saveError,
      storageKind: state.ui.storageKind,
      vaultPath: state.ui.vaultPath,
      fallbackReason: state.ui.fallbackReason,
    });
  }, [
    state.db,
    state.history,
    state.future,
    state.ui.hydrated,
    state.ui.saving,
    state.ui.saveError,
    state.ui.storageKind,
    state.ui.vaultPath,
    state.ui.fallbackReason,
  ]);

  // -------------------------------------------------------------------------
  // 提示条（独立 Context，避免弹出/消失触发整树重渲染）
  // -------------------------------------------------------------------------
  const issueToast = useCallback((message: string, undoable = false) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const next: ToastState = { id: Date.now(), message, undoable, tone: 'default' };
    setToast(next);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const errorToast = useCallback((message: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const next: ToastState = { id: Date.now(), message, undoable: false, tone: 'error' };
    setToast(next);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 5200);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  const reportError = useCallback((message: string) => errorToast(message), [errorToast]);

  // -------------------------------------------------------------------------
  // 落盘（统一交由 @lumir/storage PersistenceService 协调）
  // -------------------------------------------------------------------------
  if (!persistenceRef.current) {
    persistenceRef.current = new PersistenceService({
      defaultDebounceMs: 140,
      onStatusChange: ({ status, error }) => {
        dispatch({ type: 'saving', saving: status, error });
      },
      onError: (message) => {
        errorToast(message);
      },
    });
  }

  const persist = useCallback(async (db: CrystalDb, requireSuccess = false) => {
    const svc = persistenceRef.current;
    if (!svc || !latestRef.current.ui.hydrated) return;
    await svc.saveNow(db, requireSuccess);
  }, []);

  // 首次装载：IndexedDB → 没有就装种子；失败回退内存并明确提示
  useEffect(() => {
    let cancelled = false;
    const svc = persistenceRef.current!;
    void svc
      .hydrate({
        createRepository,
        buildStarterDb,
        validateInvariants: true,
        postHydrate: (db) => {
          // 一次性无损写入「产品实战 · 0→1」真实场景白板与导图示例（不覆盖已有数据）
          if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
            const SCENARIO_SEED_FLAG = 'lumir:scenario-pack:indie-v2';
            const localState = getStorageServices().localState;
            if (!localState.getString(SCENARIO_SEED_FLAG)) {
              const upgradeFromV1 = localState.getString('lumir:scenario-pack:indie-v1') === '1';
              const merged = repairFutureCaptures(
                mergeScenarioPackIntoDb(db, new Date(), { refreshBoardLayout: upgradeFromV1 }),
              );
              localState.setString(SCENARIO_SEED_FLAG, '1');
              if (merged !== db && checkInvariants(merged).length === 0) {
                return { db: merged, persist: true };
              }
            }
          }
          return { db };
        },
      })
      .then((res) => {
        if (cancelled) return;
        lastSyncedContentDbRef.current = res.db;
        dispatch({
          type: 'hydrate',
          db: res.db,
          fallbackReason: res.fallbackReason,
          storageKind: res.storageKind,
          vaultPath: res.vaultPath,
        });
      });
    return () => {
      cancelled = true;
      svc.dispose();
    };
  }, []);

  // db 变化 → 防抖落盘（模块开关离散操作立即入库）
  useEffect(() => {
    const svc = persistenceRef.current;
    if (!state.ui.hydrated || !svc) return;
    if (!svc.hasPendingChanges(state.db)) return;
    const immediate = svc.getLastSavedDb()?.prefs.modules !== state.db.prefs.modules;
    svc.scheduleSave(() => latestRef.current.db, { delayMs: 140, immediate });
    return () => {
      svc.cancelScheduledSave();
    };
  }, [state.db, state.ui.hydrated]);

  // 页面隐藏 / 关闭前补一次保存（移动端切后台很常见）
  useEffect(() => {
    const svc = persistenceRef.current;
    if (!svc) return;
    return svc.attachBrowserLifecycle(() => latestRef.current.db);
  }, []);

  // -------------------------------------------------------------------------
  // 提交工具
  // -------------------------------------------------------------------------
  const commit = useCallback((db: CrystalDb, pushHistory = true) => {
    // React 的 dispatch 是异步的：同一次事件里连续调两个 action 时，第二个必须看到第一个写入的 db，
    // 否则「新建主库 + 把卡片归入新库」这类组合动作会读到旧快照而静默失败（UI 实测踩过）。
    // 这里只更新 latestRef（供本事件内的后续读写），历史栈仍由 reducer 基于真实 state 计算。
    if (latestRef.current.db !== db) {
      latestRef.current = { ...latestRef.current, db };
    }
    dispatch({ type: 'commit', db, pushHistory });
  }, []);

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
    const snap = latestRef.current;
    if (snap.history.length === 0) {
      issueToast('没有可撤销的操作');
      return;
    }
    const [previous, ...rest] = snap.history;
    latestRef.current = {
      ...snap,
      db: setPrefs(previous, snap.db.prefs),
      history: rest,
      future: [snap.db, ...snap.future].slice(0, MAX_HISTORY),
    };
    dismissToast();
    dispatch({ type: 'undo' });
  }, [dismissToast, issueToast]);

  const redo = useCallback(() => {
    const snap = latestRef.current;
    if (snap.future.length === 0) {
      issueToast('没有可重做的操作');
      return;
    }
    const [next, ...rest] = snap.future;
    latestRef.current = {
      ...snap,
      db: setPrefs(next, snap.db.prefs),
      history: [snap.db, ...snap.history].slice(0, MAX_HISTORY),
      future: rest,
    };
    dismissToast();
    dispatch({ type: 'redo' });
  }, [dismissToast, issueToast]);

  // -------------------------------------------------------------------------
  // 共享领域命令切片（来自 @lumir/app-core，Desktop / Mobile 零重复）
  // -------------------------------------------------------------------------
  const sharedCommands = useMemo(
    () =>
      createSharedDomainCommands({
        getDb: () => latestRef.current.db,
        commit,
        patchPrefs,
        issueToast,
        errorToast,
        clearSelection: () => dispatch({ type: 'clearSelect' }),
        onEdgeEditDismissed: () => patchUi({ edgeLabelEdit: null }),
        onBoardItemsUnmounted: () => patchUi({ activeBoardItemId: null }),
        onRequestRenameItem: (itemId) => patchUi({ renamingItemId: itemId }),
        onDismissRenameItem: () => patchUi({ renamingItemId: null }),
      }),
    [commit, errorToast, issueToast, patchPrefs, patchUi],
  );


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

  const sendCapture = useCallback(
    (options?: { libraryId?: string; folderId?: string | null }) => {
      const current = latestRef.current;
      const text = captureTextRef.current.trim();
      if (!text) return;
      const capturedDate = toTimestamp(new Date());
      const requestedLib =
        options?.libraryId && selectLibrary(current.db, options.libraryId) ? options.libraryId : null;
      const libraryId = requestedLib ?? captureTargetLibraryId(current.db);
      const folderId =
        options?.folderId !== undefined
          ? options.folderId
          : requestedLib
            ? null
            : captureFolderId(current.db, libraryId, current.ui.activeTab === 'cards');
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
    },
    [commit, issueToast, setCaptureText],
  );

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
    (
      cardId: string,
      mode?: EditorMode,
      options?: { recordHistory?: boolean; preserveMode?: boolean; focusBlockId?: string },
    ) => {
      const latest = latestRef.current;
      const card = selectCard(latest.db, cardId);
      if (!card || card.triageStatus === 'trashed') return;
      editorCheckpointRef.current = false;
      const focusBlockId = options?.focusBlockId?.trim() || null;
      const alreadyEditingSame = latest.ui.editorCardId === cardId;
      // 记录卡片跳转历史（最多保留 20 条，跳过连续重复项）
      let nextHistory = latest.ui.editorHistory;
      if (options?.recordHistory !== false && latest.ui.editorCardId && latest.ui.editorCardId !== cardId) {
        const last = nextHistory[nextHistory.length - 1];
        if (last !== latest.ui.editorCardId) {
          nextHistory = [...nextHistory, latest.ui.editorCardId].slice(-20);
        }
      }
      // Notion 桌面端默认语义：显式传 'peek' 用右侧伴随预览，否则直接进入中央卡片整页
      const resolvedMode: EditorMode =
        options?.preserveMode && latest.ui.editorCardId ? latest.ui.editorMode : (mode ?? 'full');
      // 移动端/统一外壳里 AiSheet 是带遮罩的浮层抽屉（z-[85]），打开卡片时收起它避免遮住新卡片；
      // 保持底层全屏二级路由（graph/atlas/tasksHub/calendar/flashcards/customStudio）不变，编辑器以 z-[70] 盖在上面
      const nextDock: DesktopRightDock = resolvedMode === 'peek' ? 'editor' : 'closed';
      patchUi({
        editorCardId: cardId,
        editorMode: resolvedMode,
        editorHistory: nextHistory,
        editorFocusBlockId: alreadyEditingSame ? null : focusBlockId,
        desktopRightDock: nextDock,
        aiSheetOpen: false,
        aiLaunch: null,
        composerCardId: null,
        cardShelf: null,
        libraryPopover: null,
        captureSheetOpen: false,
        isVaultSheetOpen: false,
        folderSheet: null,
      });
      if (focusBlockId && alreadyEditingSame && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent<EditorFocusBlockDetail>(EDITOR_FOCUS_BLOCK_EVENT, {
            detail: { cardId, blockId: focusBlockId },
          }),
        );
        window.dispatchEvent(
          new CustomEvent<EditorJumpBlockDetail>(EDITOR_JUMP_BLOCK_EVENT, {
            detail: { cardId, blockId: focusBlockId },
          }),
        );
      }
    },
    [patchUi],
  );

  const clearEditorFocusBlock = useCallback(() => {
    patchUi({ editorFocusBlockId: null });
  }, [patchUi]);

  const extractBlocksToNewCard = useCallback(
    (sourceCardId: string, options: ExtractBlocksOptions): string | null => {
      const db = latestRef.current.db;
      const result = extractBlocksToNewCardOp(db, sourceCardId, options);
      if (!result) return null;
      commit(result.db, true);
      const created = selectCard(result.db, result.newCardId);
      issueToast(`已拆分为卡片「${created ? cardLabel(created) : '新卡片'}」`, true);
      return result.newCardId;
    },
    [commit, issueToast],
  );

  const splitCardIntoCards = useCallback(
    (sourceCardId: string, options?: { replaceMode?: 'embed' | 'link' | 'keep' }): string[] => {
      const db = latestRef.current.db;
      const result = splitCardIntoCardsOp(db, sourceCardId, options);
      if (!result || result.createdCardIds.length === 0) return [];
      commit(result.db, true);
      issueToast(`已拆分为 ${result.createdCardIds.length} 张独立卡片`, true);
      return result.createdCardIds;
    },
    [commit, issueToast],
  );

  const inlineCardEmbedToSection = useCallback(
    (hostCardId: string, embedBlockId: string): boolean => {
      const db = latestRef.current.db;
      const next = inlineCardEmbedToSectionOp(db, hostCardId, embedBlockId);
      if (next === db) return false;
      commit(next, true);
      issueToast('已将内嵌卡片展开为本地章节', true);
      return true;
    },
    [commit, issueToast],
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
  const openComposer = useCallback(
    (options?: { libraryId?: string; folderId?: string | null }) => {
      const current = latestRef.current;
      const markdown = captureTextRef.current.replace(/\r\n/g, '\n').trim();
      const capturedDate = toTimestamp(new Date());
      const requestedLib =
        options?.libraryId && selectLibrary(current.db, options.libraryId) ? options.libraryId : null;
      const libraryId = requestedLib ?? captureTargetLibraryId(current.db);
      const folderId =
        options?.folderId !== undefined
          ? options.folderId
          : requestedLib
            ? null
            : captureFolderId(current.db, libraryId, current.ui.activeTab === 'cards');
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
      const nextDock: DesktopRightDock =
        current.ui.desktopRightDock === 'split'
          ? 'ai'
          : current.ui.desktopRightDock === 'editor'
            ? 'closed'
            : current.ui.desktopRightDock;
      setCaptureText('');
      patchUi({
        editorCardId: card.id,
        editorMode: 'full',
        composerCardId: card.id,
        desktopRightDock: nextDock,
        aiSheetOpen: nextDock === 'ai',
        isVaultSheetOpen: false,
        captureSheetOpen: false,
      });
    },
    [commit, patchUi, setCaptureText],
  );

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
    patchUi({
      editorCardId: null,
      composerCardId: null,
      editorFocusBlockId: null,
      editorHistory: [],
      editorMode: 'peek',
      desktopRightDock: nextDock,
    });
  }, [commit, patchUi]);

  const goBackEditor = useCallback(() => {
    const current = latestRef.current;
    const history = current.ui.editorHistory;
    if (history.length === 0) {
      closeEditor();
      return;
    }
    let idx = history.length - 1;
    while (idx >= 0) {
      const prevId = history[idx];
      const prevCard = selectCard(current.db, prevId);
      if (prevCard && prevCard.triageStatus !== 'trashed') {
        patchUi({
          editorCardId: prevId,
          editorHistory: history.slice(0, idx),
          editorFocusBlockId: null,
          composerCardId: null,
        });
        return;
      }
      idx -= 1;
    }
    closeEditor();
  }, [closeEditor, patchUi]);

  const createInteractiveCard = useCallback(
    (
      preset: InteractivePreset,
      options?: { title?: string; libraryId?: string; folderId?: string | null; openEditor?: boolean },
    ): string | null => {
      const current = latestRef.current;
      const requestedLib =
        options?.libraryId && selectLibrary(current.db, options.libraryId) ? options.libraryId : null;
      const libraryId = requestedLib ?? captureTargetLibraryId(current.db);
      const folderId =
        options?.folderId !== undefined
          ? options.folderId
          : requestedLib
            ? null
            : captureFolderId(current.db, libraryId, current.ui.activeTab === 'cards');
      const capturedDate = toTimestamp(new Date());

      let card: ReturnType<typeof makeInteractiveCard>;
      if (preset === 'flashcard_deck') {
        card = makeInteractiveCard({
          title: options?.title?.trim() || '主动回忆抽认卡组',
          widgetType: 'flashcard_deck',
          state: { currentIndex: 0 },
          customConfig: {
            deck: {
              cards: [
                {
                  id: 'fc_1',
                  front: '这篇论文 / 核心概念解决的关键瓶颈是什么？',
                  back: '点击下方「编辑题库」即可把论文要点、公式直觉与反例写成可翻转复习题。',
                },
                {
                  id: 'fc_2',
                  front: '相比基线方法，它的核心创新与代价分别是什么？',
                  back: '从假设、机制、实验提升与局限边界四个维度检验自己是否真正理解。',
                },
              ],
            },
          },
          authorType: 'human',
          capturedDate,
          libraryId,
          folderId,
        });
      } else if (preset === 'vram_calculator') {
        card = makeInteractiveCard({
          title: options?.title?.trim() || '大模型显存与算力测算',
          widgetType: 'vram_calculator',
          state: { paramsB: 7, contextK: 32, batchSize: 4, quant: 'FP8' },
          authorType: 'human',
          capturedDate,
          libraryId,
          folderId,
        });
      } else if (preset === 'weighted_matrix') {
        card = makeInteractiveCard({
          title: options?.title?.trim() || '创新方案多维评估矩阵',
          widgetType: 'weighted_matrix',
          state: { w_novelty: 35, w_gain: 30, w_feasibility: 20, w_cost: 15 },
          customConfig: {
            matrix: {
              dimensions: [
                { key: 'novelty', label: '创新性', defaultWeight: 35 },
                { key: 'gain', label: '预期收益', defaultWeight: 30 },
                { key: 'feasibility', label: '复现可行性', defaultWeight: 20 },
                { key: 'cost', label: '算力友好度', defaultWeight: 15 },
              ],
              options: [
                {
                  name: '方案 A（改进架构/注意力）',
                  note: '理论上限高，需消融实验验证',
                  scores: { novelty: 90, gain: 84, feasibility: 62, cost: 60 },
                },
                {
                  name: '方案 B（数据/训练策略优化）',
                  note: '落地快、风险低，适合快速出基线',
                  scores: { novelty: 65, gain: 74, feasibility: 92, cost: 85 },
                },
              ],
            },
          },
          authorType: 'human',
          capturedDate,
          libraryId,
          folderId,
        });
      } else {
        card = makeInteractiveCard({
          title: options?.title?.trim() || '训练 / 推理公式计算器',
          widgetType: 'formula_calculator',
          state: { params_b: 7, tokens_b: 100, gpu_tflops: 312 },
          customConfig: {
            formula: {
              inputs: [
                { key: 'params_b', label: '参数量', min: 1, max: 70, step: 1, defaultValue: 7, unit: 'B' },
                { key: 'tokens_b', label: '训练 Token', min: 10, max: 1000, step: 10, defaultValue: 100, unit: 'B' },
                { key: 'gpu_tflops', label: '有效算力', min: 50, max: 1000, step: 10, defaultValue: 312, unit: 'TFLOPS' },
              ],
              outputs: [
                {
                  label: '估算训练总算力 (6ND)',
                  formula: '6 * params_b * tokens_b / 1000',
                  unit: '×10²¹ FLOPs',
                  decimals: 2,
                  highlight: true,
                },
                {
                  label: '单卡 GPU 小时',
                  formula: '(6 * params_b * tokens_b * 1000000) / (gpu_tflops * 3600)',
                  unit: 'GPU·h',
                  decimals: 0,
                },
              ],
            },
          },
          authorType: 'human',
          capturedDate,
          libraryId,
          folderId,
        });
      }

      const nextDb = insertCard(current.db, card);
      commit(nextDb, true);
      if (options?.openEditor !== false) {
        openEditor(card.id, 'full');
        const library = selectLibrary(nextDb, libraryId);
        issueToast(
          `已新建交互卡「${card.payload.title}」，存入「${library?.isSystem ? '未归类' : (library?.title ?? '未归类')}」`,
          true,
        );
      } else {
        issueToast(`已插入交互组件「${card.payload.title}」`, true);
      }
      return card.id;
    },
    [commit, issueToast, openEditor],
  );

  const deleteCard = useCallback(
    (cardId: string) => {
      const current = latestRef.current;
      const card = selectCard(current.db, cardId);
      if (!card) return;
      const nextDb = trashCardsBatchOp(current.db, [cardId]);
      commit(nextDb, true);
      patchUi({
        selectedCardIds: current.ui.selectedCardIds.filter((id) => id !== cardId),
        detachedCardId: current.ui.detachedCardId === cardId ? null : current.ui.detachedCardId,
        editorCardId: current.ui.editorCardId === cardId ? null : current.ui.editorCardId,
        composerCardId: current.ui.composerCardId === cardId ? null : current.ui.composerCardId,
        movingCardId: current.ui.movingCardId === cardId ? null : current.ui.movingCardId,
        mountingCardId: current.ui.mountingCardId === cardId ? null : current.ui.mountingCardId,
      });
      issueToast('已移入回收站', true);
    },
    [commit, issueToast, patchUi],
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
    (cardId: string, libraryId: string, folderId?: string | null) => {
      const db = latestRef.current.db;
      const card = selectCard(db, cardId);
      const library = selectLibrary(db, libraryId);
      if (!card || !library) return;
      let next = moveCardToLibraryOp(db, cardId, libraryId);
      if (folderId !== undefined) {
        next = moveCardsToFolderOp(next, [cardId], folderId);
      }
      commit(next, true);
      patchUi({ movingCardId: null, libraryPopover: null });
      const targetFolder = folderId ? library.folders?.find((item) => item.id === folderId) : undefined;
      issueToast(
        targetFolder
          ? `已归入「${library.icon} ${library.title} / ${targetFolder.title}」`
          : `主库已设为「${library.icon} ${library.title}」`,
      );
    },
    [commit, issueToast, patchUi],
  );

  /** 多选工具栏：批量归入同一个主库（单次 O(N) 批量提交、一个撤销点）。 */
  const moveSelectedToLibrary = useCallback(
    (libraryId: string) => {
      const current = latestRef.current;
      const library = selectLibrary(current.db, libraryId);
      if (!library) return;
      const movableIds = current.ui.selectedCardIds.filter((cardId) => {
        const card = selectCard(current.db, cardId);
        return Boolean(card && card.libraryId !== libraryId);
      });
      if (movableIds.length === 0) {
        patchUi({ movingBulk: false, movingCardId: null });
        return;
      }
      const nextDb = moveCardsToLibraryBatch(current.db, movableIds, libraryId);
      commit(nextDb, true);
      patchUi({ movingBulk: false, movingCardId: null, selectedCardIds: [] });
      issueToast(`已把 ${movableIds.length} 张卡片归入「${library.icon} ${library.title}」`, true);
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

  /** 多选工具栏：批量移入回收站（一个撤销点）。 */
  const deleteSelected = useCallback(() => {
    const current = latestRef.current;
    const ids = current.ui.selectedCardIds;
    if (ids.length === 0) return;
    const removed = new Set(ids);
    const nextDb = trashCardsBatchOp(current.db, ids);
    commit(nextDb, true);
    // 只清掉"确实被移走"的浮层目标：批量删 B/C 不应关掉正在编辑的 A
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
    issueToast(`已将 ${ids.length} 张卡片移入回收站`, true);
  }, [commit, issueToast, patchUi]);

  // -------------------------------------------------------------------------
  // v8 白板 Section / 连线 / 视口 / Heptabase 交互增强
  // -------------------------------------------------------------------------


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

  const openEdgeLabelEdit = useCallback(
    (viewId: string, edgeId: string) => patchUi({ edgeLabelEdit: { viewId, edgeId } }),
    [patchUi],
  );
  const closeEdgeLabelEdit = useCallback(() => patchUi({ edgeLabelEdit: null }), [patchUi]);

  const setActiveBoardItem = useCallback(
    (itemId: string | null) => patchUi({ activeBoardItemId: itemId }),
    [patchUi],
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
  /** 切 Tab / 换库 / 点击侧栏前收掉所有临时层与当前编辑器（含 peek 与 full），并清掉二级全屏页。 */
  const dismissTransientForNav = useCallback(() => {
    const latest = latestRef.current;
    if (latest.ui.editorCardId && latest.ui.composerCardId && latest.ui.composerCardId === latest.ui.editorCardId) {
      const draft = selectCard(latest.db, latest.ui.composerCardId);
      if (draft && draft.cardType === 'note' && !docHasContent(draft.payload.doc)) {
        commit(removeCard(latest.db, latest.ui.composerCardId), false);
      }
    }
    patchUi({
      editorCardId: null,
      composerCardId: null,
      editorHistory: [],
      editorFocusBlockId: null,
      desktopRightDock: 'closed',
      settingsOpen: false,
      trashOpen: false,
      graphOpen: false,
      customStudioOpen: false,
      atlasOpen: false,
      atlasLibraryId: null,
      atlasFocusCardId: null,
      tasksHubOpen: false,
      tasksHubLibraryId: null,
      calendarOpen: false,
      calendarLibraryId: null,
      flashcardsOpen: false,
      flashcardsDeckCardId: null,
      aiSheetOpen: false,
      aiLaunch: null,
      searchOpen: false,
      share: null,
      libraryPopover: null,
      tagSheet: null,
      renamingItemId: null,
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
    (folderId: string | null, libraryId?: string) => {
      const db = latestRef.current.db;
      const targetVaultId = libraryId ?? resolveNavContext(db).currentVaultId;
      const library = selectLibrary(db, targetVaultId);
      if (!library) return;
      if (folderId && !library.folders?.some((folder) => folder.id === folderId)) return;
      dismissTransientForNav();
      patchPrefs({
        activeTab: 'cards',
        ...(libraryId ? { activeLibraryId: targetVaultId } : {}),
        activeFolderId: folderId,
      });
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

  /** 视图 Tab：打开某个视图的画布（不动卡片页的文件夹），可选精准定位到 PDF 页码 / 白板卡 / 导图分支。 */
  const openView = useCallback(
    (viewId: string, options?: OpenViewOptions) => {
      const db = latestRef.current.db;
      const targetView = selectView(db, viewId);
      if (!targetView) return;
      const nodeId =
        options?.nodeItemId !== undefined
          ? options.nodeItemId
          : targetView.viewType === 'mindmap'
            ? (db.viewItems.find(
                (item) => item.itemKind === 'node' && item.viewId === targetView.id && !item.parentItemId,
              )?.id ?? null)
            : null;
      dismissTransientForNav();
      // 进入白板/导图/看板等空间画布时，把自动占位的伴随编辑器先收起，把完整空间还给画布（双击卡片随时打开）
      const collapseEditorDock =
        latestRef.current.ui.desktopRightDock === 'editor' && !options?.highlightCardId;
      if (targetView.viewType === 'pdf' && typeof options?.pdfPage === 'number' && options.pdfPage >= 1) {
        const nextDb = setPdfViewPageOp(latestRef.current.db, targetView.id, options.pdfPage);
        if (nextDb !== latestRef.current.db) commit(nextDb, false);
      }
      patchUi({
        activeTab: 'views',
        isViewCanvasOpen: true,
        viewDisplayMode: options?.mode ?? 'canvas',
        desktopStreamAll: false,
        desktopLibrariesView: false,
        ...(options?.boardItemId !== undefined ? { activeBoardItemId: options.boardItemId } : {}),
        ...(collapseEditorDock ? { desktopRightDock: 'closed' } : {}),
      });
      patchPrefs({
        activeTab: 'views',
        activeLibraryId: targetView.libraryId,
        activeViewId: targetView.id,
        selectedNodeId: nodeId,
      });
      if (
        targetView.viewType === 'pdf' &&
        typeof options?.pdfPage === 'number' &&
        options.pdfPage >= 1 &&
        typeof window !== 'undefined'
      ) {
        const dispatchJump = () =>
          window.dispatchEvent(
            new CustomEvent<PdfJumpPageDetail>(PDF_JUMP_PAGE_EVENT, {
              detail: {
                viewId: targetView.id,
                page: options.pdfPage!,
                highlightCardId: options.highlightCardId,
              },
            }),
          );
        dispatchJump();
        window.setTimeout(dispatchJump, 180);
      }
    },
    [commit, dismissTransientForNav, patchPrefs, patchUi],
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

  /** 从画布退回当前库的视图列表：同步收起预览/编辑器、卡片仓与成文模式，底部导航重新出现。 */
  const closeView = useCallback(() => {
    const current = latestRef.current;
    if (current.ui.editorCardId && current.ui.composerCardId && current.ui.composerCardId === current.ui.editorCardId) {
      const draft = selectCard(current.db, current.ui.composerCardId);
      if (draft && draft.cardType === 'note' && !docHasContent(draft.payload.doc)) {
        commit(removeCard(current.db, current.ui.composerCardId), false);
      }
    }
    patchUi({
      isViewCanvasOpen: false,
      editorCardId: null,
      composerCardId: null,
      editorHistory: [],
      editorFocusBlockId: null,
      cardShelf: null,
      selectedCardIds: [],
      activeBoardItemId: null,
      edgeLabelEdit: null,
      viewDisplayMode: 'canvas',
      desktopRightDock: 'closed',
    });
  }, [commit, patchUi]);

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
    (create = false, initialParentId: string | null = null) => {
      const nav = resolveNavContext(latestRef.current.db);
      if (!selectLibrary(latestRef.current.db, nav.currentVaultId)) return;
      dismissTransientForNav();
      patchUi({ folderSheet: { mode: 'manage', create, initialParentId } });
    },
    [dismissTransientForNav, patchUi],
  );

  const openViewFolderPicker = useCallback(
    (viewId: string) => {
      if (!selectView(latestRef.current.db, viewId)) return;
      patchUi({
        folderSheet: { mode: 'pickView', viewId },
        isVaultSheetOpen: false,
        captureSheetOpen: false,
        cardShelf: null,
        libraryPopover: null,
        movingCardId: null,
        mountingCardId: null,
      });
    },
    [patchUi],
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
    (title: string, parentId: string | null = null): string | null => {
      const current = latestRef.current;
      const nav = resolveNavContext(current.db);
      const result = createLibraryFolderOp(current.db, nav.currentVaultId, title, parentId);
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

  const moveLibraryFolder = useCallback(
    (folderId: string, parentId: string | null) => {
      const db = latestRef.current.db;
      const nav = resolveNavContext(db);
      const next = moveLibraryFolderOp(db, nav.currentVaultId, folderId, parentId);
      if (next === db) return;
      commit(next, true);
      issueToast(parentId ? '已移动至子文件夹' : '已移回根目录', true);
    },
    [commit, issueToast],
  );

  const moveViewToFolder = useCallback(
    (viewId: string, folderId: string | null, targetLibraryId?: string) => {
      const db = latestRef.current.db;
      const next = moveViewToFolderOp(db, viewId, folderId, targetLibraryId);
      if (next === db) return;
      commit(next, true);
      patchUi({ folderSheet: null });
      issueToast(folderId ? '视图已移入文件夹' : '视图已移出文件夹', true);
    },
    [commit, issueToast, patchUi],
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
        // 新库默认空白：建完直接进入该库的「卡片」Tab
        activeTab: 'cards',
        isViewCanvasOpen: false,
      });
      patchPrefs({
        activeTab: 'cards',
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
      const clearingFocus = current.ui.focusedLibraryId === libraryId;
      if (clearingFocus) {
        try {
          getStorageServices().kv.removeItem('lumir_focused_library_v1');
        } catch {
          // ignore
        }
      }
      // 删库后落回另一个库的视图列表；画布收起，避免落在一个陌生的旧视图上
      patchUi({
        ...(clearingFocus ? { focusedLibraryId: null } : {}),
        activeTab: 'views',
        isViewCanvasOpen: false,
        folderSheet: null,
        activeBoardItemId: null,
        edgeLabelEdit: null,
      });
      issueToast(`已删除主库「${library.title}」，卡片已回到未归类`, true);
    },
    [commit, errorToast, issueToast, patchPrefs, patchUi],
  );

  const focusLibrary = useCallback(
    (libraryId: string) => {
      const current = latestRef.current;
      const lib = selectLibrary(current.db, libraryId);
      if (!lib || lib.isSystem) return;
      try {
        getStorageServices().kv.setItem('lumir_focused_library_v1', libraryId);
      } catch {
        // ignore
      }
      patchUi({
        focusedLibraryId: libraryId,
        isVaultSheetOpen: false,
        folderSheet: null,
        isViewCanvasOpen: false,
        activeTab: 'cards',
      });
      patchPrefs({
        activeTab: 'cards',
        activeLibraryId: libraryId,
        activeFolderId: null,
        activeViewId: null,
        selectedNodeId: null,
        selectedDateFilter: null,
      });
      issueToast(`已聚焦主库「${lib.title}」`);
    },
    [issueToast, patchPrefs, patchUi],
  );

  const clearFocusedLibrary = useCallback(() => {
    if (!latestRef.current.ui.focusedLibraryId) return;
    try {
      getStorageServices().kv.removeItem('lumir_focused_library_v1');
    } catch {
      // ignore
    }
    patchUi({ focusedLibraryId: null });
    issueToast('已退出主库聚焦');
  }, [issueToast, patchUi]);

  // -------------------------------------------------------------------------
  // 视图管理
  // -------------------------------------------------------------------------
  const openNewViewSheet = useCallback(
    (initialType?: ViewType) => {
      if (resolveNavContext(latestRef.current.db).currentVaultId === UNCATEGORIZED_LIB_ID) {
        issueToast('请先选中或新建一个主库，再在库里创建视图');
        return;
      }
      patchUi({
        newViewOpen: true,
        newViewInitialType: initialType ?? 'board',
        isVaultSheetOpen: false,
        folderSheet: null,
      });
    },
    [issueToast, patchUi],
  );
  const closeNewViewSheet = useCallback(() => patchUi({ newViewOpen: false }), [patchUi]);

  const createViewAction = useCallback(
    (
      title: string,
      viewType: ViewType,
      pdf?: PdfViewConfig,
      libraryId?: string,
      folderId?: string | null,
    ) => {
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
        folderId: folderId ?? null,
        title: trimmed,
        viewType,
        pdf,
      });
      commit(created.db, true);
      patchUi({
        newViewOpen: false,
        newViewInitialType: 'board',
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

  const showToast = useCallback((message: string) => issueToast(message), [issueToast]);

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

  // -------------------------------------------------------------------------
  // 导图分支（对照 XMind 操作体系）
  // -------------------------------------------------------------------------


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
        tagSheet: null,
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
  const setAiActiveThreadId = useCallback(
    (threadId: string | null) => {
      patchUi({ aiActiveThreadId: threadId });
    },
    [patchUi],
  );

  /** 打开全屏二级路由（z-[65]）前清理空草稿并关闭当前编辑器与其它二级路由，确保互斥干净。 */
  const prepareSecondaryRoutePatch = useCallback((): Partial<UiState> => {
    const current = latestRef.current;
    if (
      current.ui.editorCardId &&
      current.ui.composerCardId &&
      current.ui.composerCardId === current.ui.editorCardId
    ) {
      const draft = selectCard(current.db, current.ui.composerCardId);
      if (draft && draft.cardType === 'note' && !docHasContent(draft.payload.doc)) {
        commit(removeCard(current.db, current.ui.composerCardId), false);
      }
    }
    return {
      editorCardId: null,
      composerCardId: null,
      editorHistory: [],
      editorFocusBlockId: null,
      desktopRightDock: 'closed',
      settingsOpen: false,
      trashOpen: false,
      graphOpen: false,
      customStudioOpen: false,
      atlasOpen: false,
      atlasLibraryId: null,
      atlasFocusCardId: null,
      tasksHubOpen: false,
      tasksHubLibraryId: null,
      calendarOpen: false,
      calendarLibraryId: null,
      flashcardsOpen: false,
      flashcardsDeckCardId: null,
      aiSheetOpen: false,
      aiLaunch: null,
      isVaultSheetOpen: false,
      folderSheet: null,
      tagSheet: null,
      searchOpen: false,
      captureSheetOpen: false,
      cardShelf: null,
      libraryPopover: null,
      share: null,
    };
  }, [commit]);

  const openSettings = useCallback(
    () =>
      patchUi({
        settingsOpen: true,
        aiSheetOpen: false,
        aiLaunch: null,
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
  const openTrash = useCallback(
    () =>
      patchUi({
        trashOpen: true,
        isVaultSheetOpen: false,
        folderSheet: null,
        tagSheet: null,
        searchOpen: false,
      }),
    [patchUi],
  );
  const closeTrash = useCallback(() => patchUi({ trashOpen: false }), [patchUi]);

  const openAtlas = useCallback(
    (
      libraryId?: string | null,
      focusCardId?: string | null,
      layoutMode?: 'semantic' | 'topology' | 'library',
    ) =>
      patchUi({
        ...prepareSecondaryRoutePatch(),
        atlasOpen: true,
        atlasLibraryId: libraryId ?? null,
        atlasFocusCardId: focusCardId ?? null,
        atlasLayoutMode: layoutMode,
      }),
    [patchUi, prepareSecondaryRoutePatch],
  );
  const closeAtlas = useCallback(
    () =>
      patchUi({
        atlasOpen: false,
        atlasLibraryId: null,
        atlasFocusCardId: null,
        atlasLayoutMode: undefined,
      }),
    [patchUi],
  );

  const openGraph = useCallback(
    () => openAtlas(null, null, 'topology'),
    [openAtlas],
  );
  const closeGraph = useCallback(() => patchUi({ graphOpen: false }), [patchUi]);

  const openCustomStudio = useCallback(
    () =>
      patchUi({
        ...prepareSecondaryRoutePatch(),
        customStudioOpen: true,
      }),
    [patchUi, prepareSecondaryRoutePatch],
  );
  const closeCustomStudio = useCallback(() => patchUi({ customStudioOpen: false }), [patchUi]);

  const openTasksHub = useCallback(
    (libraryId?: string | null) =>
      patchUi({
        ...prepareSecondaryRoutePatch(),
        tasksHubOpen: true,
        tasksHubLibraryId: libraryId ?? null,
      }),
    [patchUi, prepareSecondaryRoutePatch],
  );
  const closeTasksHub = useCallback(
    () => patchUi({ tasksHubOpen: false, tasksHubLibraryId: null }),
    [patchUi],
  );

  const openCalendar = useCallback(
    (libraryId?: string | null) =>
      patchUi({
        ...prepareSecondaryRoutePatch(),
        calendarOpen: true,
        calendarLibraryId: libraryId ?? null,
      }),
    [patchUi, prepareSecondaryRoutePatch],
  );
  const closeCalendar = useCallback(
    () => patchUi({ calendarOpen: false, calendarLibraryId: null }),
    [patchUi],
  );

  const openFlashcards = useCallback(
    (deckCardId?: string | null) =>
      patchUi({
        ...prepareSecondaryRoutePatch(),
        flashcardsOpen: true,
        flashcardsDeckCardId: deckCardId ?? null,
      }),
    [patchUi, prepareSecondaryRoutePatch],
  );
  const closeFlashcards = useCallback(
    () => patchUi({ flashcardsOpen: false, flashcardsDeckCardId: null }),
    [patchUi],
  );

  const toggleModule = useCallback(
    (moduleId: CoreModuleId, enabled: boolean) => {
      const current = latestRef.current;
      const nextPrefs = toggleModuleInPrefs(current.db.prefs, moduleId, enabled);
      commit(setPrefs(current.db, { modules: nextPrefs.modules }), false);
      if (moduleId === 'custom_card_studio' && !enabled && current.ui.customStudioOpen) {
        patchUi({ customStudioOpen: false });
      }
      const manifest = CORE_MODULES.find((m) => m.id === moduleId);
      if (manifest?.category === 'shortcut') return;
      const label = manifest?.name ?? moduleId;
      issueToast(enabled ? `已开启「${label}」` : `已关闭「${label}」`);
    },
    [commit, issueToast, patchUi],
  );

  const setExtensionFlag = useCallback(
    (flag: SidebarExtensionFlag, enabled: boolean) => {
      const current = latestRef.current;
      commit(setPrefs(current.db, { [flag]: enabled }), false);
      if (!enabled) {
        if (flag === 'enableGraphView' && current.ui.graphOpen) {
          patchUi({ graphOpen: false });
        } else if (flag === 'enableKnowledgeAtlas' && current.ui.atlasOpen) {
          patchUi({ atlasOpen: false, atlasLibraryId: null, atlasFocusCardId: null });
        } else if (flag === 'enableTasksHub' && current.ui.tasksHubOpen) {
          patchUi({ tasksHubOpen: false, tasksHubLibraryId: null });
        } else if (flag === 'enableCalendarView' && current.ui.calendarOpen) {
          patchUi({ calendarOpen: false, calendarLibraryId: null });
        } else if (flag === 'enableFlashcardsReview' && current.ui.flashcardsOpen) {
          patchUi({ flashcardsOpen: false, flashcardsDeckCardId: null });
        }
      }
      const labels: Record<SidebarExtensionFlag, string> = {
        enableTasksHub: '全局待办',
        enableCalendarView: '日历视图',
        enableFlashcardsReview: '间隔复习',
        showTagTreeInSidebar: '侧栏标签树',
        showNotesInSidebarTree: '侧栏树内展开笔记',
        showAiInSidebar: '侧栏 Lumir AI 工作台入口',
        enableDailyReview: '每日复盘（热力图）',
        enableGraphView: '知识图谱',
        enableKnowledgeAtlas: '知识地图',
        enableDatabaseViews: '表格与属性视图',
      };
      issueToast(enabled ? `已开启「${labels[flag]}」` : `已隐藏「${labels[flag]}」`);
    },
    [commit, issueToast, patchUi],
  );

  const openDailyNote = useCallback(
    (dateKey?: string): string | null => {
      const day = dateKey || todayKey();
      const db = latestRef.current.db;
      const existing = db.cards.find(
        (c) =>
          c.triageStatus !== 'trashed' &&
          c.cardType === 'note' &&
          (cardLabel(c).trim() === day ||
            cardLabel(c).trim().startsWith(`${day} `) ||
            cardLabel(c).trim() === `${day} 日记` ||
            c.properties?.dailyDate === day),
      );
      if (existing) {
        openEditor(existing.id, 'full');
        return existing.id;
      }
      const libId =
        db.prefs.activeLibraryId && db.libraries.some((l) => l.id === db.prefs.activeLibraryId)
          ? db.prefs.activeLibraryId
          : UNCATEGORIZED_LIB_ID;
      const lang = db.prefs.language === 'en' ? 'en' : 'zh';
      const draft = resolveDailyNoteDraft(db.prefs, day, lang);
      const card = makeRichNoteCard({
        markdown: draft.markdown,
        capturedDate: toTimestamp(new Date()),
        libraryId: libId,
      });
      let next = insertCard(db, card);
      next = updateCardMetaOp(next, card.id, {
        icon: draft.icon || '📅',
        properties: { ...(draft.defaultProperties ?? {}), dailyDate: day, status: '进行中' },
      });
      commit(next, true);
      openEditor(card.id, 'full');
      issueToast(`已创建今日日记 ${day}`, true);
      return card.id;
    },
    [commit, issueToast, openEditor],
  );

  const createCardFromTemplate = useCallback(
    (input: {
      markdown: string;
      icon?: string;
      libraryId?: string;
      folderId?: string | null;
      properties?: Record<string, CardPropertyValue>;
      openEditor?: boolean;
    }): string | null => {
      const db = latestRef.current.db;
      const md = input.markdown.trim();
      if (!md) return null;
      const targetLibId =
        input.libraryId && db.libraries.some((l) => l.id === input.libraryId)
          ? input.libraryId
          : db.prefs.activeLibraryId && db.libraries.some((l) => l.id === db.prefs.activeLibraryId)
            ? db.prefs.activeLibraryId
            : UNCATEGORIZED_LIB_ID;
      const card = makeRichNoteCard({
        markdown: md,
        capturedDate: toTimestamp(new Date()),
        libraryId: targetLibId,
        folderId: targetLibId === UNCATEGORIZED_LIB_ID ? null : (input.folderId ?? null),
      });
      let next = insertCard(db, card);
      if (input.icon || (input.properties && Object.keys(input.properties).length > 0)) {
        next = updateCardMetaOp(next, card.id, {
          ...(input.icon ? { icon: input.icon } : {}),
          ...(input.properties ? { properties: input.properties } : {}),
        });
      }
      commit(next, true);
      if (input.openEditor !== false) {
        openEditor(card.id, 'full');
      }
      issueToast('已从模板新建笔记', true);
      return card.id;
    },
    [commit, issueToast, openEditor],
  );

  const quickAddTaskToToday = useCallback(
    (text: string): boolean => {
      const trimmed = text.trim();
      if (!trimmed) return false;
      const day = todayKey();
      const db = latestRef.current.db;
      const existing = db.cards.find(
        (c) =>
          c.triageStatus !== 'trashed' &&
          c.cardType === 'note' &&
          (cardLabel(c).trim() === day ||
            cardLabel(c).trim().startsWith(`${day} `) ||
            c.properties?.dailyDate === day),
      );
      const newTaskBlock: RichBlock = {
        id: newId('blk'),
        type: 'checkListItem',
        props: { checked: false },
        content: [{ type: 'text', text: trimmed, styles: {} }],
      };
      if (existing && existing.cardType === 'note') {
        const nextBlocks = [...existing.payload.doc.blocks, newTaskBlock];
        const next = updateCardDocOp(db, existing.id, nextBlocks);
        commit(next, true);
        issueToast(`已添加待办到 ${day}`, true);
        return true;
      }
      const libId =
        db.prefs.activeLibraryId && db.libraries.some((l) => l.id === db.prefs.activeLibraryId)
          ? db.prefs.activeLibraryId
          : UNCATEGORIZED_LIB_ID;
      const card = makeRichNoteCard({
        markdown: `# ${day}\n\n## 今日聚焦\n- [ ] ${trimmed}\n\n#每日日记`,
        capturedDate: toTimestamp(new Date()),
        libraryId: libId,
      });
      let next = insertCard(db, card);
      next = updateCardMetaOp(next, card.id, {
        icon: '📅',
        properties: { dailyDate: day, status: '进行中' },
      });
      commit(next, true);
      issueToast('已创建今日日记并添加待办', true);
      return true;
    },
    [commit, issueToast],
  );

  const createFlashcardDeckFromDrafts = useCallback(
    (input: {
      title: string;
      cards: readonly { id?: string; front: string; back: string; hint?: string; sourceCardId?: string }[];
      libraryId?: string;
      targetDeckCardId?: string | null;
      sourceCardId?: string;
      model?: string;
      openReview?: boolean;
    }): string | null => {
      if (input.cards.length === 0) return null;
      const db = latestRef.current.db;

      if (input.targetDeckCardId) {
        const existingDeck = db.cards.find(
          (c) =>
            c.id === input.targetDeckCardId &&
            c.triageStatus !== 'trashed' &&
            c.cardType === 'interactive' &&
            c.payload.widgetType === 'flashcard_deck',
        );
        if (existingDeck && existingDeck.cardType === 'interactive') {
          const prevCards = existingDeck.payload.customConfig?.deck?.cards ?? [];
          const merged = [
            ...prevCards,
            ...input.cards.map((d) => ({
              id: d.id || newId('wgt'),
              front: d.front,
              back: d.back,
              sourceCardId: d.sourceCardId || input.sourceCardId,
            })),
          ];
          const next = updateInteractivePayloadOp(db, existingDeck.id, {
            customConfig: { deck: { cards: merged } },
          });
          commit(next, true);
          issueToast(`已向「${existingDeck.payload.title}」追加 ${input.cards.length} 张记忆卡`, true);
          if (input.openReview) {
            openFlashcards(existingDeck.id);
          }
          return existingDeck.id;
        }
      }

      const libId =
        input.libraryId && db.libraries.some((l) => l.id === input.libraryId)
          ? input.libraryId
          : db.prefs.activeLibraryId && db.libraries.some((l) => l.id === db.prefs.activeLibraryId)
            ? db.prefs.activeLibraryId
            : UNCATEGORIZED_LIB_ID;
      const isRemoteModel = Boolean(input.model && !input.model.startsWith('local'));
      const newCard = makeInteractiveCard({
        title: input.title.trim() || '主动回忆抽认卡组',
        widgetType: 'flashcard_deck',
        state: { currentIndex: 0 },
        customConfig: {
          deck: {
            cards: input.cards.map((d) => ({
              id: d.id || newId('wgt'),
              front: d.front,
              back: d.back,
              sourceCardId: d.sourceCardId || input.sourceCardId,
            })),
          },
        },
        authorType: isRemoteModel ? 'ai_synthesized' : 'human',
        ...(isRemoteModel
          ? {
              aiMeta: {
                prompt: `从笔记生成 FSRS 记忆卡：${input.title}`,
                sourceCardIds: input.sourceCardId ? [input.sourceCardId] : [],
                model: input.model!,
              },
            }
          : {}),
        capturedDate: toTimestamp(new Date()),
        libraryId: libId,
      });
      const next = insertCard(db, newCard);
      commit(next, true);
      issueToast(`已创建记忆卡组（${input.cards.length} 张）`, true);
      if (input.openReview) {
        openFlashcards(newCard.id);
      }
      return newCard.id;
    },
    [commit, issueToast, openFlashcards],
  );

  const createCustomCardFromTemplate = useCallback(
    (
      template: Pick<CustomCardTemplate, 'title' | 'formula'>,
      options?: { libraryId?: string; folderId?: string | null; openEditor?: boolean },
    ): string | null => {
      const current = latestRef.current;
      const requestedLib =
        options?.libraryId && selectLibrary(current.db, options.libraryId)
          ? options.libraryId
          : null;
      const libraryId = requestedLib ?? captureTargetLibraryId(current.db);
      const folderId =
        options?.folderId !== undefined
          ? options.folderId
          : requestedLib
            ? null
            : captureFolderId(current.db, libraryId, current.ui.activeTab === 'cards');
      const capturedDate = toTimestamp(new Date());
      const card = makeInteractiveCard({
        title: template.title.trim() || '自定义测算卡',
        widgetType: 'formula_calculator',
        state: defaultStateForFormula(template.formula),
        customConfig: {
          formula: {
            inputs: template.formula.inputs.map((i) => ({ ...i })),
            outputs: template.formula.outputs.map((o) => ({ ...o })),
          },
          generator: 'custom_template',
        },
        authorType: 'human',
        capturedDate,
        libraryId,
        folderId,
      });
      const nextDb = insertCard(current.db, card);
      commit(nextDb, true);
      if (options?.openEditor !== false) {
        patchUi({ customStudioOpen: false });
        openEditor(card.id, 'full');
        const library = selectLibrary(nextDb, libraryId);
        issueToast(`已根据模板生成「${card.payload.title}」，存入「${library?.title ?? '待归库'}」`, true);
      } else {
        issueToast(`已插入自定义组件「${card.payload.title}」`, true);
      }
      return card.id;
    },
    [commit, issueToast, openEditor, patchUi],
  );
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

  const exportArchive = useCallback(async () => {
    try {
      const result = await exportLumirArchive(latestRef.current.db, getAssetStore());
      const outcome = await exportArchiveFile(result.blob, result.fileName, 'Lumir 完整无损备份');
      if (outcome.outcome === 'cancelled') return;
      if (outcome.outcome === 'failed') {
        errorToast(`导出无损完整包失败：${outcome.error ?? '当前环境不允许'}`);
        return;
      }
      const extras: string[] = [];
      if (result.counts.assets > 0) extras.push(`${result.counts.assets} 个附件`);
      if (result.counts.annotations > 0) extras.push(`${result.counts.annotations} 页墨迹`);
      const extraText = extras.length > 0 ? `（含 ${extras.join(' · ')}，不含 API Key）` : '（不含 API Key）';
      const verb = outcome.via === 'native-share' ? '已调起系统分享' : '已导出';
      issueToast(`${verb}无损完整包 ${result.fileName}${extraText}`);
    } catch (error) {
      errorToast(`导出无损完整包失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [errorToast, issueToast]);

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
        trashOpen: false,
        graphOpen: false,
        customStudioOpen: false,
        atlasOpen: false,
        atlasLibraryId: null,
        atlasFocusCardId: null,
        tasksHubOpen: false,
        tasksHubLibraryId: null,
        calendarOpen: false,
        calendarLibraryId: null,
        flashcardsOpen: false,
        flashcardsDeckCardId: null,
        aiActiveThreadId: null,
        newLibraryOpen: false,
        newViewOpen: false,
        newViewInitialType: 'board',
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
    clearChatThreads();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AI_THREADS_SYNC_EVENT));
    }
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
      trashOpen: false,
      graphOpen: false,
      customStudioOpen: false,
      atlasOpen: false,
      atlasLibraryId: null,
      atlasFocusCardId: null,
      tasksHubOpen: false,
      tasksHubLibraryId: null,
      calendarOpen: false,
      calendarLibraryId: null,
      flashcardsOpen: false,
      flashcardsDeckCardId: null,
      aiActiveThreadId: null,
      newLibraryOpen: false,
      newViewOpen: false,
      newViewInitialType: 'board',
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


  const setLanguage = useCallback(
    (lang: AppLanguage) => {
      saveStoredLanguage(lang);
      const current = latestRef.current;
      if ((current.db.prefs.language ?? 'zh') === lang) return;
      commit(setPrefs(current.db, { language: lang }), false);
    },
    [commit],
  );

  const setTagFilter = useCallback(
    (tag: string | null, options?: { global?: boolean }) => {
      const current = latestRef.current;
      const next = tag ? tag.replace(/^#/, '').trim() || null : null;
      const previous = current.db.prefs.tagFilter ?? null;
      const inOverlayOrNonStream =
        current.ui.activeTab !== 'cards' ||
        current.ui.isViewCanvasOpen ||
        Boolean(current.ui.editorCardId) ||
        current.ui.graphOpen ||
        current.ui.atlasOpen ||
        current.ui.tasksHubOpen ||
        current.ui.calendarOpen ||
        current.ui.flashcardsOpen ||
        current.ui.customStudioOpen ||
        current.ui.settingsOpen ||
        current.ui.trashOpen;
      if (previous === next && !current.db.prefs.selectedDateFilter && (!next || !inOverlayOrNonStream)) return;
      patchPrefs({
        tagFilter: next,
        selectedDateFilter: null,
        ...(options?.global ? { activeFolderId: null } : {}),
      });
      // 标签只在「卡片」流里呈现结果：从画布/我的/编辑器/二级全屏页点标签时收起临时层与编辑器并跳到卡片流
      if (next && (inOverlayOrNonStream || options?.global)) {
        dismissTransientForNav();
        patchUi({
          activeTab: 'cards',
          isViewCanvasOpen: false,
          tagSheet: null,
          ...(options?.global ? { desktopStreamAll: true } : {}),
        });
        patchPrefs({ activeTab: 'cards' });
      }
    },
    [dismissTransientForNav, patchPrefs, patchUi],
  );

  const openTagManager = useCallback(() => {
    patchUi({
      tagSheet: { mode: 'manage' },
      isVaultSheetOpen: false,
      folderSheet: null,
      captureSheetOpen: false,
      searchOpen: false,
    });
  }, [patchUi]);

  const openTagPicker = useCallback(
    (cardIds: string[]) => {
      const unique = Array.from(new Set(cardIds)).filter(Boolean);
      if (unique.length === 0) return;
      patchUi({
        tagSheet: { mode: 'pick', cardIds: unique },
        isVaultSheetOpen: false,
        folderSheet: null,
        captureSheetOpen: false,
      });
    },
    [patchUi],
  );

  const closeTagSheet = useCallback(() => patchUi({ tagSheet: null }), [patchUi]);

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
      const headingIndexes: number[] = [];
      let fenceMarker: string | null = null;
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]!;
        const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
        if (fenceMatch) {
          const marker = fenceMatch[1]![0]!;
          if (!fenceMarker) fenceMarker = marker;
          else if (fenceMarker === marker) fenceMarker = null;
          continue;
        }
        if (!fenceMarker && /^#\s+\S/.test(line)) {
          headingIndexes.push(index);
        }
      }
      const parts: string[] = [];
      if (headingIndexes.length > 0) {
        const preamble = lines.slice(0, headingIndexes[0]!).join('\n').trim();
        if (preamble) parts.push(preamble);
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
      const incomingCards = parts.map((chunk) =>
        makeRichNoteCard({ markdown: chunk, capturedDate, libraryId, folderId }),
      );
      let nextDb = insertCardsBatch(current.db, incomingCards);
      if (nextDb === current.db) return 0;
      if (nextDb.prefs.selectedDateFilter) nextDb = setPrefs(nextDb, { selectedDateFilter: null });
      commit(nextDb, true);
      const library = selectLibrary(nextDb, libraryId);
      issueToast(`已导入 ${parts.length} 张卡片到「${library?.title ?? '未归类'}」`, true);
      return parts.length;
    },
    [commit, errorToast, issueToast],
  );

  const restoreBackupArchive = useCallback(
    async (buffer: ArrayBuffer): Promise<boolean> => {
      let parsed: Awaited<ReturnType<typeof parseLumirBackupBytes>>;
      try {
        parsed = await parseLumirBackupBytes(buffer);
      } catch (error) {
        errorToast(error instanceof Error ? error.message : String(error));
        return false;
      }

      let db: CrystalDb;
      try {
        db = normalizeDb(parsed.rawDb);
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

      const assetStore = getAssetStore();
      if (parsed.kind === 'archive') {
        try {
          const oldAssetIds = await assetStore.listAssetIds();
          for (const id of oldAssetIds) {
            await assetStore.deleteAsset(id);
          }
          for (const oldView of latestRef.current.db.views) {
            await assetStore.deleteViewAnnotations(oldView.id);
          }
          for (const asset of parsed.assets) {
            await assetStore.putAsset(asset);
          }
          for (const annot of parsed.annotations) {
            await assetStore.putPageStrokes(annot.viewId, annot.page, annot.strokes);
          }
        } catch (error) {
          errorToast(`恢复附件/墨迹失败：${error instanceof Error ? error.message : String(error)}`);
          return false;
        }
      } else if (parsed.annotations.length > 0) {
        try {
          for (const annot of parsed.annotations) {
            await assetStore.putPageStrokes(annot.viewId, annot.page, annot.strokes);
          }
        } catch (error) {
          console.warn('[lumir] 恢复 JSON 附带墨迹失败：', error);
        }
      }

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
        trashOpen: false,
        graphOpen: false,
        customStudioOpen: false,
        atlasOpen: false,
        atlasLibraryId: null,
        atlasFocusCardId: null,
        tasksHubOpen: false,
        tasksHubLibraryId: null,
        calendarOpen: false,
        calendarLibraryId: null,
        flashcardsOpen: false,
        flashcardsDeckCardId: null,
        newLibraryOpen: false,
        newViewOpen: false,
        newViewInitialType: 'board',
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
      const detailParts = [`${nextDb.cards.length} 张卡片`, `${nextDb.libraries.length} 个主库`];
      if (parsed.assets.length > 0) detailParts.push(`${parsed.assets.length} 个附件`);
      if (parsed.annotations.length > 0) detailParts.push(`${parsed.annotations.length} 页墨迹`);
      issueToast(`已无损恢复：${detailParts.join(' · ')}`, true);
      return true;
    },
    [commit, errorToast, issueToast, patchPrefs, patchUi],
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
        validateSnapshot(raw);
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
        trashOpen: false,
        graphOpen: false,
        customStudioOpen: false,
        atlasOpen: false,
        atlasLibraryId: null,
        atlasFocusCardId: null,
        tasksHubOpen: false,
        tasksHubLibraryId: null,
        calendarOpen: false,
        calendarLibraryId: null,
        flashcardsOpen: false,
        flashcardsDeckCardId: null,
        newLibraryOpen: false,
        newViewOpen: false,
        newViewInitialType: 'board',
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


  // -------------------------------------------------------------------------
  // v3.2：导图卡片拖动 / 显示比例
  // -------------------------------------------------------------------------


  // -------------------------------------------------------------------------
  // 本地 Vault 占位 + 移动端 WebDAV 跨端增量同步（与桌面端 webdav.rs 协议完全一致）
  // -------------------------------------------------------------------------

  const switchToVault = useCallback(
    async (_path: string, _mode: 'migrate' | 'open'): Promise<boolean> => {
      errorToast('本地文件夹存储仅在桌面客户端中可用');
      return false;
    },
    [errorToast],
  );

  const disconnectVault = useCallback(async (): Promise<boolean> => {
    return false;
  }, []);

  const syncWebDav = useCallback(
    async (
      resolution?: WebDavConflictResolution,
      options?: { silent?: boolean },
    ): Promise<boolean> => {
      const silent = options?.silent === true;
      const cfg = loadWebDavConfig();
      const provider: SyncProvider = cfg.provider === 's3' ? 's3' : 'webdav';
      const providerLabel = remoteSyncProviderLabel(cfg);
      if (!cfg.enabled || !isRemoteSyncConfigured(cfg)) {
        if (!silent) {
          errorToast(`请先在设置中配置并启用 ${providerLabel} 同步`);
        }
        return false;
      }
      if (latestRef.current.ui.webdavSyncStatus === 'syncing') {
        return false;
      }

      syncCoordinatorRef.current?.recordAttempt(Date.now());
      patchUi({
        remoteSyncProvider: provider,
        webdavSyncStatus: 'syncing',
        webdavInkConflict: false,
        webdavSyncMessage:
          resolution === 'force_push'
            ? `正在以本机版本强制推送至 ${providerLabel}…`
            : resolution === 'force_pull'
              ? `正在从 ${providerLabel} 拉取云端版本覆盖本机…`
              : `正在与 ${providerLabel} 同步…`,
      });

      try {
        // 同步前确保内存中的未防抖改动已落盘
        await persistenceRef.current?.flush(() => latestRef.current.db, true);

        const syncStart = latestRef.current.db;
        const result = await runMobileWebDavSync({
          config: cfg,
          currentDb: syncStart,
          assetStore: getAssetStore(),
          resolution,
        });

        const resolvedProvider: SyncProvider = result.provider ?? provider;

        if (result.status === 'conflict' || result.status === 'ink_conflict') {
          patchUi({
            webdavInkConflict: result.status === 'ink_conflict',
            remoteSyncProvider: resolvedProvider,
            webdavSyncStatus: 'conflict',
            webdavSyncMessage: result.message,
            webdavLastSyncedAt: result.syncedAt,
          });
          errorToast(result.message);
          return false;
        }

        if (result.pulledDb && (result.mergedDb || result.pulledRawDb)) {
          const rawCandidate = result.mergedDb ?? result.pulledRawDb;
          const normalized = repairFutureCaptures(normalizeDb(rawCandidate));
          // 保留本机 AI 凭据与本机设备界面偏好
          const currentPrefs = latestRef.current.db.prefs;
          const hydratedDb: CrystalDb = {
            ...normalized,
            prefs: {
              ...normalized.prefs,
              ai: { ...DEFAULT_AI_PREFS, ...(currentPrefs.ai ?? {}) },
              activeTab: currentPrefs.activeTab ?? normalized.prefs.activeTab,
              captureTarget: currentPrefs.captureTarget ?? normalized.prefs.captureTarget,
              previewWidth: currentPrefs.previewWidth ?? normalized.prefs.previewWidth,
              fontMode: currentPrefs.fontMode ?? normalized.prefs.fontMode,
              themeMode: currentPrefs.themeMode ?? normalized.prefs.themeMode,
              customThemes: currentPrefs.customThemes ?? normalized.prefs.customThemes,
              editorFontSize: currentPrefs.editorFontSize ?? normalized.prefs.editorFontSize,
              headingAlign: currentPrefs.headingAlign ?? normalized.prefs.headingAlign,
              headingFontSize: currentPrefs.headingFontSize ?? normalized.prefs.headingFontSize,
              colorfulHeadings: currentPrefs.colorfulHeadings ?? normalized.prefs.colorfulHeadings,
              readingWidth: currentPrefs.readingWidth ?? normalized.prefs.readingWidth,
              uiMode: currentPrefs.uiMode ?? normalized.prefs.uiMode,
            },
          };
          const nextDb = rebaseSyncResult(syncStart, latestRef.current.db, hydratedDb);
          // 同步更新内存后再等待落盘，避免在 await 期间产生的编辑被旧快照覆盖。
          latestRef.current = { ...latestRef.current, db: nextDb };
          dispatch({
            type: 'hydrate',
            db: nextDb,
            fallbackReason: latestRef.current.ui.fallbackReason,
            storageKind: latestRef.current.ui.storageKind,
            vaultPath: latestRef.current.ui.vaultPath,
          });
          await persist(nextDb, true);
          lastSyncedContentDbRef.current = hydratedDb;
          await recordSyncedStateAfterPull(hydratedDb, result.remoteDbSha, result.syncedAt);
        } else {
          lastSyncedContentDbRef.current = syncStart;
        }

        const finalMessage =
          result.status === 'merged' && result.hasConflictCopies && result.mergeStats
            ? `已自动合并多端修改（为 ${result.mergeStats.conflictCopiesCreated} 张冲突卡片保留了副本）`
            : result.message;

        patchUi({
          remoteSyncProvider: resolvedProvider,
          webdavSyncStatus: 'synced',
          webdavSyncMessage: finalMessage,
          webdavLastSyncedAt: result.syncedAt,
        });
        if (
          result.status === 'merged' ||
          result.status === 'pulled' ||
          (!silent && result.status !== 'up_to_date')
        ) {
          issueToast(finalMessage);
        }
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        patchUi({ remoteSyncProvider: provider, webdavSyncStatus: 'error', webdavSyncMessage: msg });
        if (!silent) {
          errorToast(`${providerLabel} 同步失败：${msg}`);
        }
        return false;
      }
    },
    [errorToast, issueToast, patchUi, persist],
  );

  // 移动端智能自动同步（统一交由 @lumir/sync SyncCoordinator 调度）
  useEffect(() => {
    if (!state.ui.hydrated) return;
    const coordinator = new SyncCoordinator({
      loadConfig: () => loadWebDavConfig(),
      getStatus: () => latestRef.current.ui.webdavSyncStatus,
      getLatestDb: () => latestRef.current.db,
      getLastSyncedDb: () => lastSyncedContentDbRef.current,
      triggerSilentSync: () => syncWebDav(undefined, { silent: true }),
      onConfigLoaded: (cfg) => {
        patchUi({ remoteSyncProvider: cfg.provider === 's3' ? 's3' : 'webdav' });
      },
      listenVisibility: true,
    });
    syncCoordinatorRef.current = coordinator;
    coordinator.start();

    return () => {
      coordinator.dispose();
      if (syncCoordinatorRef.current === coordinator) {
        syncCoordinatorRef.current = null;
      }
    };
  }, [state.ui.hydrated, patchUi, syncWebDav]);

  // 编辑后通知 SyncCoordinator 调度防抖静默推送
  useEffect(() => {
    if (!state.ui.hydrated) return;
    syncCoordinatorRef.current?.scheduleEditSync();
  }, [state.db, state.ui.hydrated, state.ui.webdavSyncStatus]);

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

  const actions = useMemo<AppActions>(
    () => ({
      ...sharedCommands,
      setCaptureText,
      sendCapture,
      openComposer,
      updateCardDoc,
      openEditor,
      clearEditorFocusBlock,
      extractBlocksToNewCard,
      splitCardIntoCards,
      inlineCardEmbedToSection,
      setEditorMode,
      goBackEditor,
      closeEditor,
      createInteractiveCard,
      deleteCard,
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
      openFolderManager,
      openFolderPicker,
      openViewFolderPicker,
      closeFolderSheet,
      createFolder,
      renameFolder,
      moveLibraryFolder,
      moveViewToFolder,
      deleteFolder,
      moveCardsToFolder,
      openDayInCards,
      openNewLibrarySheet,
      closeNewLibrarySheet,
      createLibrary: createLibraryAction,
      deleteLibrary,
      focusLibrary,
      clearFocusedLibrary,
      openNewViewSheet,
      closeNewViewSheet,
      createView: createViewAction,
      deleteView,
      showToast,
      createMindmapFromBoard,
      flattenMindmapToBoard,
      createCardOnMindmapNode,
      openRenameItem,
      closeRenameItem,
      createBoardCardAt,
      openEdgeLabelEdit,
      closeEdgeLabelEdit,
      setActiveBoardItem,
      openCardShelf,
      closeCardShelf,
      insertCardFromShelf,
      dropCardFromShelf,
      setSelectedDateFilter,
      openAiSheet,
      clearAiLaunch,
      closeAiSheet,
      setAiActiveThreadId,
      runCraftsman: runCraftsmanAction,
      applyAiProposal,
      crystallizeTextToCard,
      openCardFromAi,
      openSettings,
      closeSettings,
      openTrash,
      closeTrash,
      openGraph,
      closeGraph,
      openCustomStudio,
      closeCustomStudio,
      openAtlas,
      closeAtlas,
      openTasksHub,
      closeTasksHub,
      openCalendar,
      closeCalendar,
      openFlashcards,
      closeFlashcards,
      toggleModule,
      setExtensionFlag,
      openDailyNote,
      createCardFromTemplate,
      quickAddTaskToToday,
      createFlashcardDeckFromDrafts,
      createCustomCardFromTemplate,
      openSearch,
      closeSearch,
      detachCard,
      minimizeDetached,
      closeDetached,
      issueToast,
      reportError,
      undo,
      redo,
      retrySave,
      setPreviewWidth,
      openAllStream,
      openLibrariesOverview,
      toggleDesktopSidebar,
      setDesktopRightDock,
      exportArchive,
      exportData,
      setLanguage,
      setTagFilter,
      openTagManager,
      openTagPicker,
      closeTagSheet,
      openShare,
      closeShare,
      importMarkdown,
      restoreBackup,
      restoreBackupArchive,
      resetStarter,
      resetSeed,
      clearAll,
      switchToVault,
      disconnectVault,
      syncWebDav,
      setViewDisplayMode,
      setActivePdfPage,
    }),
    [
      sharedCommands,
      createBoardCardAt,
      createCardFromTemplate,
      createFlashcardDeckFromDrafts,
      createInteractiveCard,
      openAtlas,
      closeAtlas,
      openCalendar,
      closeCalendar,
      openDailyNote,
      openFlashcards,
      closeFlashcards,
      openTasksHub,
      closeTasksHub,
      quickAddTaskToToday,
      redo,
      setAiActiveThreadId,
      createCardOnMindmapNode,
      applyAiProposal,
      clearAll,
      clearSelection,
      closeAiSheet,
      closeBulkMountSheet,
      closeCardShelf,
      closeDetached,
      closeEdgeLabelEdit,
      goBackEditor,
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
      createFolder,
      createLibraryAction,
      createMindmapFromBoard,
      createViewAction,
      crystallizeTextToCard,
      deleteCard,
      deleteFolder,
      deleteLibrary,
      focusLibrary,
      clearFocusedLibrary,
      deleteSelected,
      deleteView,
      showToast,
      detachCard,
      dropCardFromShelf,
      exportArchive,
      exportData,
      flattenMindmapToBoard,
      importMarkdown,
      insertCardFromShelf,
      issueToast,
      minimizeDetached,
      mountCardToViewAction,
      mountSelectedToView,
      moveCardToLibrary,
      moveSelectedToLibrary,
      openAiSheet,
      openBulkMountSheet,
      openBulkMoveLibrary,
      openCardFromAi,
      openCardShelf,
      openComposer,
      openEdgeLabelEdit,
      openEditor,
      clearEditorFocusBlock,
      extractBlocksToNewCard,
      splitCardIntoCards,
      inlineCardEmbedToSection,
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
      openTrash,
      closeTrash,
      openGraph,
      closeGraph,
      openCustomStudio,
      closeCustomStudio,
      toggleModule,
      setExtensionFlag,
      createCustomCardFromTemplate,
      openShare,
      openVaultCards,
      openVaultSheet,
      openView,
      reportError,
      resetStarter,
      resetSeed,
      restoreBackup,
      restoreBackupArchive,
      retrySave,
      runCraftsmanAction,
      selectViewNode,
      sendCapture,
      setActiveBoardItem,
      setCaptureSheetOpen,
      setCaptureTarget,
      setCaptureText,
      setLanguage,
      setPreviewWidth,
      setSelectedDateFilter,
      setSelectedCards,
      setActiveTab,
      selectFolder,
      selectVault,
      moveCardsToFolder,
      openDayInCards,
      openFolderManager,
      openFolderPicker,
      openViewFolderPicker,
      renameFolder,
      moveLibraryFolder,
      moveViewToFolder,
      setTagFilter,
      openTagManager,
      openTagPicker,
      closeTagSheet,
      clearAiLaunch,
      startSelection,
      toggleSelectCard,
      undo,
      updateCardDoc,
      switchToVault,
      disconnectVault,
      syncWebDav,
      setViewDisplayMode,
      setActivePdfPage,
    ],
  );

  const dbValue = useMemo<AppDbContextValue>(() => ({ db: state.db, view }), [state.db, view]);
  const captureDraftValue = useMemo<CaptureDraftContextValue>(
    () => ({ captureText, setCaptureText }),
    [captureText, setCaptureText],
  );
  const value = useMemo<AppContextValue>(() => ({ state, actions, view }), [state, actions, view]);

  return (
    <LumirKernelContext.Provider value={kernelRef.current}>
      <AppActionsContext.Provider value={actions}>
      <AppDbContext.Provider value={dbValue}>
        <CaptureDraftContext.Provider value={captureDraftValue}>
          <ToastContext.Provider value={toast}>
            <AppContext.Provider value={value}>{children}</AppContext.Provider>
          </ToastContext.Provider>
        </CaptureDraftContext.Provider>
      </AppDbContext.Provider>
    </AppActionsContext.Provider>
    </LumirKernelContext.Provider>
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

/** 可选获取 actions（在 <AppProvider> 外部或单测中安全返回 null）。 */
export function useOptionalAppActions(): AppActions | null {
  return useContext(AppActionsContext);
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
/** 获取底层无框架 Zustand 应用内核实例（用于细粒度订阅与扩展桥接）。 */
export function useLumirKernel(): LumirKernelStore {
  const kernel = useContext(LumirKernelContext);
  if (!kernel) throw new Error('useLumirKernel 必须在 <AppProvider> 内使用');
  return kernel;
}

/** 基于 Zustand Vanilla + useSyncExternalStore 的细粒度切片订阅 Hook，避免全树重渲染。 */
export function useKernelSelector<T>(selector: (state: LumirKernelState) => T): T {
  const kernel = useLumirKernel();
  return useSyncExternalStore(
    kernel.subscribe,
    () => selector(kernel.getState()),
    () => selector(kernel.getState()),
  );
}

/** 是否处于简洁模式（隐藏全部解释、引导与副标题文字）。 */
export function useConciseMode(): boolean {
  return useKernelSelector((s) => (s.db.prefs.uiMode ?? 'standard') === 'concise');
}