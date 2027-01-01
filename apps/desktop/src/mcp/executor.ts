import {
  addBoardEdge,
  addKanbanTodo,
  addTagsToCards,
  addViewColumn,
  addViewNode,
  appendMarkdownToCard,
  createBoardSection,
  createLibrary,
  createLibraryFolder,
  createMindmapSkeletonFromBoard,
  createView,
  deleteBoardSection,
  deleteLibrary,
  deleteLibraryFolder,
  deleteTag,
  deleteView,
  deleteViewNode,
  flattenMindmapToBoard,
  insertCard,
  makeInteractiveCard,
  makeRichNoteCard,
  mountCardToView,
  moveBoardItem,
  moveBoardItemToSection,
  moveCardsToFolder,
  moveCardsToLibraryBatch,
  moveKanbanCard,
  moveKanbanItems,
  moveLibraryFolder,
  moveViewCardToNode,
  moveViewNode,
  moveViewToFolder,
  removeBoardEdge,
  removeTagFromCards,
  removeViewColumn,
  renameBoardSection,
  renameLibrary,
  renameLibraryFolder,
  renameTag,
  renameView,
  renameViewColumn,
  renameViewNode,
  restoreCardsBatch,
  setBoardLocked,
  setBoardSectionParent,
  setCardPinned,
  setCardTitleStyle,
  setKanbanColumnKind,
  setLibraryIcon,
  setMindmapLayout,
  setMindmapStyle,
  tidyBoardItems,
  tidyBoardSection,
  toggleKanbanTodo,
  toggleViewNodeCollapsed,
  trashCardsBatch,
  unmountViewItemsBatch,
  updateBoardCardItem,
  updateBoardEdge,
  updateBoardSection,
  updateCardDoc,
  updateViewNodeStyle,
} from '@lumir/core/domain/ops';
import { assembledToMarkdown, buildViewAssembleModel } from '@lumir/core/domain/assemble';
import { docFromMarkdown, markdownFromDoc } from '@lumir/core/domain/richdoc';
import {
  cardMatchesTag,
  selectBoardSections,
  selectCard,
  selectCardBacklinks,
  selectCardLocations,
  selectCardTags,
  selectCardsByLibrary,
  selectCardsInFolder,
  selectInboxCards,
  selectInboxCount,
  selectKanbanColumns,
  selectLibraries,
  selectLibrary,
  selectLibraryCardCount,
  selectLibraryFolderTree,
  selectLibraryViewCount,
  selectLibraryViews,
  selectMindmapTree,
  selectPdfViewCardsByPage,
  selectRootViewNode,
  selectSearchResults,
  selectStats,
  selectTagCounts,
  selectTrashedCards,
  selectTrashedCount,
  selectUngroupedBoardItems,
  selectUnlinkedMentions,
  selectView,
  selectViewCardCount,
  selectViewCardItem,
  selectViewNodeCards,
  selectViews,
  selectVisibleCards,
} from '@lumir/core/domain/selectors';
import {
  UNCATEGORIZED_LIB_ID,
  cardLabel,
  isNoteCard,
  isViewCardItem,
  isViewSectionItem,
  sectionRect,
  viewColumns,
  viewEdges,
  type BoardAnchor,
  type Card,
  type CrystalDb,
  type DisplayMode,
  type DocTitleAlign,
  type DocTitleColor,
  type FontMode,
  type InteractivePayload,
  type MindmapLayoutMode,
  type MindmapStyleConfig,
  type NodeColor,
  type NodeFontSize,
  type NodeMarker,
  type NodeShape,
  type ReadingWidth,
  type SectionColor,
  type UiMode,
  type ViewType,
  type WidgetType,
  type WorkspaceView,
} from '@lumir/core/domain/types';
import { BUILTIN_THEME_IDS, isValidThemeMode } from '@lumir/core/domain/themes';
import type { DesktopRightDock, LibraryHubTab, SettingsSection, WorkspaceRoute } from '@/app/store';
import { toTimestamp } from '@lumir/core/lib/date';
import { MCP_RESOURCES, MCP_RESOURCE_TEMPLATES, MCP_TOOLS } from './tools';
import type { McpDispatchOutcome, McpHost } from './types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asRawStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function asBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

function asNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function asStrArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
}

function toolOk(data: unknown, summary: string): McpDispatchOutcome {
  return {
    ok: true,
    result: {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      isError: false,
    },
    summary,
  };
}

function toolErr(message: string): McpDispatchOutcome {
  return {
    ok: true,
    result: {
      content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
      isError: true,
    },
    summary: `参数/执行错误: ${message}`,
  };
}

function summarizeCardBrief(db: CrystalDb, card: Card) {
  const lib = selectLibrary(db, card.libraryId);
  const text = isNoteCard(card) ? card.payload.text : `${card.payload.title} (${card.payload.widgetType})`;
  return {
    id: card.id,
    cardType: card.cardType,
    title: cardLabel(card),
    libraryId: card.libraryId,
    libraryTitle: lib?.title ?? '未归类',
    folderId: card.folderId ?? null,
    triageStatus: card.triageStatus,
    pinned: typeof card.pinnedAt === 'number',
    tags: selectCardTags(card),
    excerpt: text.replace(/\s+/g, ' ').trim().slice(0, 180),
    capturedDate: card.capturedDate,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}

function serializeCardFull(db: CrystalDb, card: Card) {
  const lib = selectLibrary(db, card.libraryId);
  const locations = selectCardLocations(db, card.id);
  const backlinks = selectCardBacklinks(db, card.id);
  const unlinked = selectUnlinkedMentions(db, card.id, 10);
  const base = {
    id: card.id,
    cardType: card.cardType,
    title: cardLabel(card),
    libraryId: card.libraryId,
    libraryTitle: lib?.title ?? '未归类',
    folderId: card.folderId ?? null,
    triageStatus: card.triageStatus,
    authorType: card.authorType,
    pinned: typeof card.pinnedAt === 'number',
    titleColor: card.titleColor ?? 'default',
    titleAlign: card.titleAlign ?? 'left',
    tags: selectCardTags(card),
    capturedDate: card.capturedDate,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    locations: locations.map((loc) => ({
      itemId: loc.itemId,
      viewId: loc.viewId,
      viewTitle: loc.viewTitle,
      viewType: loc.viewType,
      libraryId: loc.libraryId,
      libraryTitle: loc.libraryTitle,
      nodeItemId: loc.nodeItemId,
      nodeTitle: loc.nodeTitle,
      sectionTitle: loc.sectionTitle,
      page: loc.page,
      isCrossLibrary: loc.isCrossLibrary,
    })),
    backlinks: backlinks.mentions.map((entry) => ({
      sourceCardId: entry.sourceCard.id,
      sourceTitle: cardLabel(entry.sourceCard),
      sourceLibraryTitle: entry.sourceLibraryTitle,
      kind: entry.kind,
      context: entry.context,
    })),
    unlinkedMentions: unlinked.map((m) => ({
      sourceCardId: m.sourceCard.id,
      sourceTitle: cardLabel(m.sourceCard),
      sourceLibraryTitle: m.sourceLibraryTitle,
      matchedTerm: m.matchedTerm,
      context: m.context,
    })),
  };

  if (isNoteCard(card)) {
    return {
      ...base,
      markdown: card.payload.md ?? markdownFromDoc(card.payload.doc),
      plainText: card.payload.text,
    };
  }
  return {
    ...base,
    interactive: card.payload,
  };
}

function serializeViewDetail(db: CrystalDb, view: WorkspaceView, includeAssembledMarkdown: boolean) {
  const lib = selectLibrary(db, view.libraryId);
  const base: Record<string, unknown> = {
    id: view.id,
    title: view.title,
    viewType: view.viewType,
    libraryId: view.libraryId,
    libraryTitle: lib?.title ?? '',
    folderId: view.folderId ?? null,
    cardCount: selectViewCardCount(db, view.id),
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };

  if (view.viewType === 'board') {
    const sections = selectBoardSections(db, view.id);
    const ungrouped = selectUngroupedBoardItems(db, view.id);
    const edges = viewEdges(view);
    base.boardLocked = view.config?.boardLocked === true;
    base.sections = sections.map((group) => ({
      id: group.section.id,
      title: group.section.title,
      color: group.section.color ?? 'slate',
      parentItemId: group.section.parentItemId ?? null,
      locked: group.section.locked === true,
      collapsed: group.section.collapsed === true,
      rect: sectionRect(group.section),
      cards: group.items.map(({ item, card }) => ({
        itemId: item.id,
        cardId: card.id,
        title: cardLabel(card),
        x: item.posX ?? 0,
        y: item.posY ?? 0,
        width: item.width ?? null,
        displayMode: item.displayMode ?? 'compact',
        locked: item.locked === true,
      })),
    }));
    base.ungroupedCards = ungrouped.map(({ item, card }) => ({
      itemId: item.id,
      cardId: card.id,
      title: cardLabel(card),
      x: item.posX ?? 0,
      y: item.posY ?? 0,
      width: item.width ?? null,
      displayMode: item.displayMode ?? 'compact',
      locked: item.locked === true,
    }));
    base.edges = edges;
  } else if (view.viewType === 'mindmap') {
    const tree = selectMindmapTree(db, view.id);
    base.layout = view.config?.mindmapLayout ?? 'mindmap';
    base.style = view.config?.mindmapStyle ?? {};
    base.nodes = tree.map((node) => {
      const mountedCards = selectViewNodeCards(db, view.id, node.id);
      return {
        id: node.id,
        parentItemId: node.parentItemId,
        depth: node.depth,
        title: node.title,
        isCollapsed: node.isCollapsed === true,
        color: node.color ?? null,
        shape: node.shape ?? null,
        fontSize: node.fontSize ?? null,
        bold: node.bold === true,
        italic: node.italic === true,
        strike: node.strike === true,
        marker: node.marker ?? null,
        cards: mountedCards.map(({ item, card }) => ({
          itemId: item.id,
          cardId: card.id,
          title: cardLabel(card),
        })),
      };
    });
  } else if (view.viewType === 'kanban') {
    const cols = selectKanbanColumns(db, view.id);
    base.columns = cols.map((col) => ({
      key: col.key,
      isTodo: col.todo,
      doneCount: col.doneCount,
      cards: col.items.map(({ item, card }) => ({
        itemId: item.id,
        cardId: card.id,
        title: cardLabel(card),
        done: typeof item.doneAt === 'number',
        doneAt: item.doneAt ?? null,
      })),
    }));
  } else if (view.viewType === 'pdf') {
    base.pdf = view.config?.pdf ?? null;
    const byPage = selectPdfViewCardsByPage(db, view.id);
    base.pages = byPage.map((entry) => ({
      page: entry.page,
      cards: entry.items.map(({ item, card }) => ({
        itemId: item.id,
        cardId: card.id,
        title: cardLabel(card),
        anchorRect: item.anchorRect ?? null,
      })),
    }));
  }

  if (includeAssembledMarkdown) {
    const model = buildViewAssembleModel(db, view);
    base.assembledMarkdown = assembledToMarkdown(model);
  }
  return base;
}

function buildWorkspaceOverview(host: McpHost) {
  const db = host.getDb();
  const ui = host.getUiState();
  const stats = selectStats(db);
  const libraries = selectLibraries(db).map((lib) => ({
    id: lib.id,
    title: lib.title,
    icon: lib.icon,
    isSystem: lib.isSystem === true,
    cardCount: selectLibraryCardCount(db, lib.id),
    viewCount: selectLibraryViewCount(db, lib.id),
    folders: selectLibraryFolderTree(db, lib.id).map((f) => ({
      id: f.id,
      title: f.title,
      parentId: f.parentId,
      depth: f.depth,
      path: f.path.join(' / '),
    })),
  }));
  const views = selectViews(db).map((v) => ({
    id: v.id,
    title: v.title,
    viewType: v.viewType,
    libraryId: v.libraryId,
    folderId: v.folderId ?? null,
    cardCount: selectViewCardCount(db, v.id),
  }));
  const topTags = selectTagCounts(db).slice(0, 30);

  return {
    stats: {
      ...stats,
      inboxCount: selectInboxCount(db),
      trashedCount: selectTrashedCount(db),
    },
    libraries,
    views,
    topTags,
    ui,
  };
}

// ---------------------------------------------------------------------------
// Main MCP JSON-RPC Method Dispatcher
// ---------------------------------------------------------------------------

export async function dispatchMcpRequest(
  host: McpHost,
  method: string,
  params: Record<string, unknown>,
): Promise<McpDispatchOutcome> {
  try {
    switch (method) {
      case 'tools/list':
        return { ok: true, result: { tools: MCP_TOOLS } };

      case 'resources/list':
        return { ok: true, result: { resources: MCP_RESOURCES } };

      case 'resources/templates/list':
        return { ok: true, result: { resourceTemplates: MCP_RESOURCE_TEMPLATES } };

      case 'resources/read':
        return handleReadResource(host, params);

      case 'tools/call':
        return await handleCallTool(host, params);

      default:
        return {
          ok: false,
          errorCode: -32601,
          errorMessage: `Method not found: ${method}`,
        };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: -32603,
      errorMessage: `Lumir MCP 内部异常: ${message}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Resource Reader
// ---------------------------------------------------------------------------

function handleReadResource(host: McpHost, params: Record<string, unknown>): McpDispatchOutcome {
  const uri = asStr(params.uri);
  if (!uri) {
    return { ok: false, errorCode: -32602, errorMessage: 'Missing required parameter: uri' };
  }
  const db = host.getDb();

  if (uri === 'lumir://workspace/overview') {
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(buildWorkspaceOverview(host), null, 2),
          },
        ],
      },
      summary: '读取工作区总览资源',
    };
  }

  if (uri === 'lumir://workspace/state') {
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(host.getUiState(), null, 2),
          },
        ],
      },
      summary: '读取实时 UI 状态资源',
    };
  }

  if (uri === 'lumir://tags') {
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ tags: selectTagCounts(db) }, null, 2),
          },
        ],
      },
      summary: '读取标签列表资源',
    };
  }

  if (uri === 'lumir://inbox') {
    const cards = selectInboxCards(db).map((c) => summarizeCardBrief(db, c));
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ count: cards.length, cards }, null, 2),
          },
        ],
      },
      summary: `读取收集箱资源 (${cards.length} 张卡)`,
    };
  }

  if (uri.startsWith('lumir://card/')) {
    const cardId = decodeURIComponent(uri.slice('lumir://card/'.length));
    const card = selectCard(db, cardId);
    if (!card) {
      return { ok: false, errorCode: -32002, errorMessage: `Card not found: ${cardId}` };
    }
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(serializeCardFull(db, card), null, 2),
          },
        ],
      },
      summary: `读取卡片资源 ${cardLabel(card)}`,
    };
  }

  if (uri.startsWith('lumir://view/')) {
    const viewId = decodeURIComponent(uri.slice('lumir://view/'.length));
    const view = selectView(db, viewId);
    if (!view) {
      return { ok: false, errorCode: -32002, errorMessage: `View not found: ${viewId}` };
    }
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(serializeViewDetail(db, view, true), null, 2),
          },
        ],
      },
      summary: `读取视图资源 ${view.title}`,
    };
  }

  if (uri.startsWith('lumir://library/')) {
    const libraryId = decodeURIComponent(uri.slice('lumir://library/'.length));
    const lib = selectLibrary(db, libraryId);
    if (!lib) {
      return { ok: false, errorCode: -32002, errorMessage: `Library not found: ${libraryId}` };
    }
    const cards = selectCardsByLibrary(db, lib.id).map((c) => summarizeCardBrief(db, c));
    const views = selectLibraryViews(db, lib.id).map((v) => ({
      id: v.id,
      title: v.title,
      viewType: v.viewType,
      folderId: v.folderId ?? null,
      cardCount: selectViewCardCount(db, v.id),
    }));
    const folders = selectLibraryFolderTree(db, lib.id);
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ library: lib, folders, views, cards }, null, 2),
          },
        ],
      },
      summary: `读取主库资源 ${lib.title}`,
    };
  }

  return { ok: false, errorCode: -32002, errorMessage: `Unknown resource URI: ${uri}` };
}

// ---------------------------------------------------------------------------
// Tool Execution
// ---------------------------------------------------------------------------

async function handleCallTool(
  host: McpHost,
  params: Record<string, unknown>,
): Promise<McpDispatchOutcome> {
  const name = asStr(params.name);
  if (!name) {
    return { ok: false, errorCode: -32602, errorMessage: 'Missing tool name' };
  }
  const args = isRecord(params.arguments) ? params.arguments : {};

  switch (name) {
    case 'lumir_get_workspace_overview':
      return toolOk(buildWorkspaceOverview(host), '读取工作区总览');

    case 'lumir_get_ui_state':
      return toolOk(host.getUiState(), '读取实时界面状态');

    case 'lumir_navigate':
      return toolNavigate(host, args);

    case 'lumir_control_ui':
      return await toolControlUi(host, args);

    case 'lumir_search_cards':
      return toolSearchCards(host, args);

    case 'lumir_list_tags':
      return toolListTags(host, args);

    case 'lumir_get_card_backlinks':
      return toolGetCardBacklinks(host, args);

    case 'lumir_list_cards':
      return toolListCards(host, args);

    case 'lumir_get_card':
      return toolGetCard(host, args);

    case 'lumir_create_card':
      return toolCreateCard(host, args);

    case 'lumir_update_card':
      return toolUpdateCard(host, args);

    case 'lumir_create_interactive_card':
      return toolCreateInteractiveCard(host, args);

    case 'lumir_move_cards':
      return toolMoveCards(host, args);

    case 'lumir_trash_cards':
      return toolTrashCards(host, args);

    case 'lumir_restore_cards':
      return toolRestoreCards(host, args);

    case 'lumir_manage_tags':
      return toolManageTags(host, args);

    case 'lumir_list_libraries':
      return toolListLibraries(host);

    case 'lumir_manage_library':
      return toolManageLibrary(host, args);

    case 'lumir_manage_folder':
      return toolManageFolder(host, args);

    case 'lumir_list_views':
      return toolListViews(host, args);

    case 'lumir_get_view':
      return toolGetView(host, args);

    case 'lumir_create_view':
      return toolCreateView(host, args);

    case 'lumir_manage_view':
      return toolManageView(host, args);

    case 'lumir_mount_cards_to_view':
      return toolMountCardsToView(host, args);

    case 'lumir_unmount_view_items':
      return toolUnmountViewItems(host, args);

    case 'lumir_board_ops':
      return toolBoardOps(host, args);

    case 'lumir_mindmap_ops':
      return toolMindmapOps(host, args);

    case 'lumir_kanban_ops':
      return toolKanbanOps(host, args);

    case 'lumir_assemble_view':
      return toolAssembleView(host, args);

    case 'lumir_get_pdf_text':
      return await toolGetPdfText(host, args);

    case 'lumir_import_markdown':
      return toolImportMarkdown(host, args);

    case 'lumir_sync_webdav':
      return await toolSyncWebDav(host);

    default:
      return { ok: false, errorCode: -32601, errorMessage: `Unknown tool: ${name}` };
  }
}

// ---------------------------------------------------------------------------
// 1. Workspace & UI Control Tools
// ---------------------------------------------------------------------------

function toolNavigate(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const target = asStr(args.target);
  const db = host.getDb();
  if (!target) return toolErr('缺少 target 参数');

  if (target === 'settings') {
    const sec = (asStr(args.settingsSection) as SettingsSection | undefined) ?? 'general';
    host.ui.openSettings(sec);
    return toolOk({ navigated: 'settings', section: sec }, `打开设置 · ${sec}`);
  }

  let route: WorkspaceRoute;
  if (target === 'start') {
    route = { kind: 'start' };
  } else if (target === 'inbox') {
    route = { kind: 'inbox' };
  } else if (target === 'all') {
    route = {
      kind: 'all',
      tag: args.tag === null ? null : asStr(args.tag) ?? null,
      date: args.date === null ? null : asStr(args.date) ?? null,
    };
  } else if (target === 'library') {
    const libraryId = asStr(args.libraryId);
    if (!libraryId || !selectLibrary(db, libraryId)) {
      return toolErr(`主库不存在: ${libraryId ?? '(空)'}`);
    }
    const tab = (asStr(args.libraryTab) as LibraryHubTab | undefined) ?? 'notes';
    const folderId = args.folderId === null ? null : asStr(args.folderId) ?? null;
    route = { kind: 'library', libraryId, folderId, tab };
  } else if (target === 'view') {
    const viewId = asStr(args.viewId);
    const view = selectView(db, viewId);
    if (!viewId || !view) {
      return toolErr(`视图不存在: ${viewId ?? '(空)'}`);
    }
    const mode = asStr(args.viewMode) === 'assemble' ? 'assemble' : 'canvas';
    route = { kind: 'view', viewId, mode };
    host.ui.navigate(route, {
      openViewOptions: {
        pdfPage: asNum(args.pdfPage) ?? null,
        boardItemId: asStr(args.boardItemId) ?? null,
        nodeItemId: asStr(args.nodeItemId) ?? null,
      },
    });
    return toolOk({ navigated: route, ui: host.getUiState() }, `跳转到视图「${view.title}」`);
  } else if (target === 'doc') {
    const cardId = asStr(args.cardId);
    const card = selectCard(db, cardId);
    if (!cardId || !card) {
      return toolErr(`卡片不存在: ${cardId ?? '(空)'}`);
    }
    const editorMode = asStr(args.editorMode) === 'peek' ? 'peek' : 'full';
    host.ui.openEditor(cardId, editorMode, {
      focusBlockId: asStr(args.focusBlockId),
    });
    return toolOk(
      { navigated: 'doc', cardId, editorMode, ui: host.getUiState() },
      `打开卡片「${cardLabel(card)}」(${editorMode})`,
    );
  } else if (target === 'graph') {
    route = { kind: 'graph', libraryId: asStr(args.libraryId) ?? null };
  } else if (target === 'atlas') {
    route = {
      kind: 'atlas',
      libraryId: asStr(args.libraryId) ?? null,
      focusCardId: asStr(args.cardId) ?? null,
    };
  } else if (target === 'ai') {
    route = { kind: 'ai' };
  } else if (target === 'review') {
    route = { kind: 'review', date: args.date === null ? null : asStr(args.date) ?? null };
  } else {
    return toolErr(`不支持的导航目标: ${target}`);
  }

  host.ui.navigate(route);
  return toolOk({ navigated: route, ui: host.getUiState() }, `导航至 ${target}`);
}

const VALID_DOCK_MODES = new Set<DesktopRightDock>(['editor', 'info', 'ai', 'split', 'closed']);
const VALID_FONTS = new Set<FontMode>(['system', 'crystal', 'serif']);
const VALID_READING_WIDTHS = new Set<ReadingWidth>(['narrow', 'standard', 'wide']);
const VALID_UI_MODES = new Set<UiMode>(['standard', 'concise']);
const VALID_WIDGET_TYPES = new Set<WidgetType>([
  'flashcard_deck',
  'vram_calculator',
  'decision_simulator',
  'weighted_matrix',
  'formula_calculator',
]);
const VALID_DISPLAY_MODES = new Set<DisplayMode>(['folded', 'compact', 'full']);

async function toolControlUi(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<McpDispatchOutcome> {
  const action = asStr(args.action);
  if (!action) return toolErr('缺少 action 参数');

  switch (action) {
    case 'set_sidebar': {
      const open = asBool(args.open);
      if (open === undefined) return toolErr('set_sidebar 需要布尔参数 open');
      host.ui.setDesktopSidebarOpen(open);
      return toolOk({ action, open, ui: host.getUiState() }, open ? '展开左侧边栏' : '收起左侧边栏');
    }
    case 'set_right_dock': {
      const dock = asStr(args.dock) as DesktopRightDock | undefined;
      if (!dock || !VALID_DOCK_MODES.has(dock)) {
        return toolErr(`无效的 dock 参数: ${String(args.dock ?? '')}（可选：editor | info | ai | split | closed）`);
      }
      host.ui.setDesktopRightDock(dock);
      return toolOk({ action, dock, ui: host.getUiState() }, `切换右侧伴随栏 → ${dock}`);
    }
    case 'set_theme': {
      const theme = asStr(args.theme);
      if (!theme || !isValidThemeMode(theme)) {
        return toolErr(
          `无效的 theme 参数: ${String(args.theme ?? '')}（可选：system | ${BUILTIN_THEME_IDS.join(' | ')} | custom:<id>）`,
        );
      }
      host.ui.setThemeMode(theme);
      return toolOk({ action, theme }, `切换主题 → ${theme}`);
    }
    case 'set_font': {
      const font = asStr(args.font) as FontMode | undefined;
      if (!font || !VALID_FONTS.has(font)) {
        return toolErr(`无效的 font 参数: ${String(args.font ?? '')}（可选：system | crystal | serif）`);
      }
      host.ui.setFontMode(font);
      return toolOk({ action, font }, `切换字体 → ${font}`);
    }
    case 'set_reading_width': {
      const readingWidth = asStr(args.readingWidth) as ReadingWidth | undefined;
      if (!readingWidth || !VALID_READING_WIDTHS.has(readingWidth)) {
        return toolErr(`无效的 readingWidth 参数: ${String(args.readingWidth ?? '')}（可选：narrow | standard | wide）`);
      }
      host.ui.setReadingWidth(readingWidth);
      return toolOk({ action, readingWidth }, `切换版宽 → ${readingWidth}`);
    }
    case 'set_ui_mode': {
      const uiMode = asStr(args.uiMode) as UiMode | undefined;
      if (!uiMode || !VALID_UI_MODES.has(uiMode)) {
        return toolErr(`无效的 uiMode 参数: ${String(args.uiMode ?? '')}（可选：standard | concise）`);
      }
      host.ui.setUiMode(uiMode);
      return toolOk({ action, uiMode }, `切换界面模式 → ${uiMode}`);
    }
    case 'open_search':
      host.ui.openSearch();
      return toolOk({ action }, '打开全局搜索面板');
    case 'close_search':
      host.ui.closeSearch();
      return toolOk({ action }, '关闭全局搜索面板');
    case 'open_capture':
      host.ui.setCaptureSheetOpen(true);
      return toolOk({ action }, '打开随手记弹窗');
    case 'close_capture':
      host.ui.setCaptureSheetOpen(false);
      return toolOk({ action }, '关闭随手记弹窗');
    case 'close_editor':
      host.ui.closeEditor();
      return toolOk({ action }, '关闭编辑器');
    case 'close_settings':
      host.ui.closeSettings();
      return toolOk({ action }, '关闭设置弹窗');
    case 'select_cards': {
      const ids = asStrArray(args.cardIds) ?? [];
      host.ui.setSelectedCards(ids);
      return toolOk({ action, selectedCardIds: ids }, `选中 ${ids.length} 张卡片`);
    }
    case 'clear_selection':
      host.ui.clearSelection();
      return toolOk({ action }, '清空卡片选择');
    case 'toast': {
      const msg = asStr(args.message);
      if (!msg) return toolErr('toast 需要 message 参数');
      host.ui.showToast(msg);
      return toolOk({ action, message: msg }, `显示提示：${msg.slice(0, 40)}`);
    }
    case 'undo':
      host.ui.undo();
      return toolOk({ action, ui: host.getUiState() }, '执行撤销 (Undo)');
    case 'redo':
      host.ui.redo();
      return toolOk({ action, ui: host.getUiState() }, '执行重做 (Redo)');
    case 'focus_window':
      await host.ui.focusWindow?.();
      return toolOk({ action, focused: true }, '前置聚焦 Lumir 桌面窗口');
    default:
      return toolErr(`未知的 UI 操作: ${action}`);
  }
}

// ---------------------------------------------------------------------------
// 2. Search & Discovery Tools
// ---------------------------------------------------------------------------

function toolSearchCards(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const query = asRawStr(args.query)?.trim() ?? '';
  if (!query) return toolErr('query 不能为空');
  const db = host.getDb();
  const limit = Math.min(100, Math.max(1, Math.floor(asNum(args.limit) ?? 20)));
  const libraryId = asStr(args.libraryId);
  const tag = asStr(args.tag);

  let results = selectSearchResults(db, query, Math.min(200, limit * 3)).filter(
    (r): r is Extract<ReturnType<typeof selectSearchResults>[number], { kind: 'card' }> =>
      r.kind === 'card',
  );
  if (libraryId) {
    results = results.filter((r) => r.card.libraryId === libraryId);
  }
  if (tag) {
    results = results.filter((r) => cardMatchesTag(r.card, tag));
  }
  const sliced = results.slice(0, limit).map((r) => ({
    ...summarizeCardBrief(db, r.card),
    snippet: r.snippet ?? null,
    matchedView: r.matchedView
      ? {
          viewId: r.matchedView.view.id,
          viewTitle: r.matchedView.view.title,
          nodeTitle: r.matchedView.nodeTitle ?? null,
        }
      : null,
  }));

  return toolOk(
    { query, total: results.length, count: sliced.length, results: sliced },
    `搜索「${query}」命中 ${sliced.length} 条`,
  );
}

function toolListTags(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const db = host.getDb();
  const libraryId = asStr(args.libraryId);
  const tags = selectTagCounts(db, libraryId ? { libraryId } : undefined);
  return toolOk({ libraryId: libraryId ?? null, count: tags.length, tags }, `读取 ${tags.length} 个标签`);
}

function toolGetCardBacklinks(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const cardId = asStr(args.cardId);
  if (!cardId) return toolErr('缺少 cardId');
  const db = host.getDb();
  const card = selectCard(db, cardId);
  if (!card) return toolErr(`卡片不存在: ${cardId}`);

  const backlinks = selectCardBacklinks(db, cardId);
  const unlinked = selectUnlinkedMentions(db, cardId, 15);
  const locations = selectCardLocations(db, cardId);
  return toolOk(
    {
      cardId,
      title: cardLabel(card),
      backlinks: backlinks.mentions.map((e) => ({
        sourceCardId: e.sourceCard.id,
        sourceTitle: cardLabel(e.sourceCard),
        sourceLibraryTitle: e.sourceLibraryTitle,
        kind: e.kind,
        context: e.context,
      })),
      unlinkedMentions: unlinked.map((m) => ({
        sourceCardId: m.sourceCard.id,
        sourceTitle: cardLabel(m.sourceCard),
        sourceLibraryTitle: m.sourceLibraryTitle,
        matchedTerm: m.matchedTerm,
        context: m.context,
      })),
      locations,
    },
    `查询「${cardLabel(card)}」反链 (${backlinks.mentions.length}) 与位置 (${locations.length})`,
  );
}

// ---------------------------------------------------------------------------
// 3. Card Tools
// ---------------------------------------------------------------------------

function toolListCards(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const db = host.getDb();
  const libraryId = asStr(args.libraryId);
  const folderId = asStr(args.folderId);
  const includeSubfolders = asBool(args.includeSubfolders) ?? true;
  const tag = asStr(args.tag);
  const triageStatus = asStr(args.triageStatus);
  const pinnedOnly = asBool(args.pinnedOnly) ?? false;
  const limit = Math.min(200, Math.max(1, Math.floor(asNum(args.limit) ?? 50)));
  const offset = Math.max(0, Math.floor(asNum(args.offset) ?? 0));

  let cards: Card[];
  if (triageStatus === 'trashed') {
    cards = selectTrashedCards(db);
  } else if (libraryId && folderId) {
    cards = selectCardsInFolder(db, libraryId, folderId, { includeDescendants: includeSubfolders });
  } else if (libraryId) {
    cards = selectCardsByLibrary(db, libraryId);
  } else if (triageStatus === 'inbox') {
    cards = selectInboxCards(db);
  } else {
    cards = selectVisibleCards(db);
  }

  if (triageStatus === 'curated') {
    cards = cards.filter((c) => c.triageStatus === 'curated');
  }
  if (tag) {
    cards = cards.filter((c) => cardMatchesTag(c, tag));
  }
  if (pinnedOnly) {
    cards = cards.filter((c) => typeof c.pinnedAt === 'number');
  }

  const total = cards.length;
  const page = cards.slice(offset, offset + limit).map((c) => summarizeCardBrief(db, c));
  return toolOk({ total, offset, count: page.length, cards: page }, `列出卡片 ${page.length}/${total} 张`);
}

function toolGetCard(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const cardId = asStr(args.cardId);
  if (!cardId) return toolErr('缺少 cardId');
  const db = host.getDb();
  const card = selectCard(db, cardId);
  if (!card) return toolErr(`卡片不存在: ${cardId}`);
  return toolOk(serializeCardFull(db, card), `读取卡片「${cardLabel(card)}」`);
}

function toolCreateCard(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const title = asStr(args.title);
  const rawMd = asRawStr(args.markdown)?.trim() ?? '';
  if (!title && !rawMd) {
    return toolErr('请至少提供 title 或 markdown');
  }

  let markdown = rawMd;
  if (title) {
    // 仅当正文首行已是 H1 (`# `) 时才免插标题；H2/H3 (`## `) 属于正文小节，不应吞掉显式传入的 title
    const startsWithH1 = /^#\s+/.test(markdown);
    markdown = markdown
      ? startsWithH1
        ? markdown
        : `# ${title}\n\n${markdown}`
      : `# ${title}`;
  }

  const db = host.getDb();
  const requestedLib = asStr(args.libraryId);
  if (requestedLib && !selectLibrary(db, requestedLib)) {
    return toolErr(`目标主库不存在: ${requestedLib}`);
  }
  const libraryId = requestedLib ?? UNCATEGORIZED_LIB_ID;
  const folderId = args.folderId === null ? null : asStr(args.folderId) ?? null;

  const card = makeRichNoteCard({
    markdown,
    libraryId,
    folderId,
    capturedDate: toTimestamp(new Date()),
  });

  let nextDb = insertCard(db, card);
  const tags = asStrArray(args.tags);
  if (tags && tags.length > 0) {
    nextDb = addTagsToCards(nextDb, [card.id], tags).db;
  }
  if (asBool(args.pinned) === true) {
    nextDb = setCardPinned(nextDb, card.id, true);
  }

  host.commitDb(nextDb, true);
  if (asBool(args.openInUi) === true) {
    host.ui.openEditor(card.id, 'full');
  }

  const created = selectCard(nextDb, card.id) ?? card;
  return toolOk(
    { card: serializeCardFull(nextDb, created) },
    `创建卡片「${cardLabel(created)}」`,
  );
}

function toolUpdateCard(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const cardId = asStr(args.cardId);
  if (!cardId) return toolErr('缺少 cardId');
  const db = host.getDb();
  const existing = selectCard(db, cardId);
  if (!existing) return toolErr(`卡片不存在: ${cardId}`);

  let nextDb = db;
  const markdown = asRawStr(args.markdown);
  if (markdown !== undefined) {
    if (!isNoteCard(existing)) {
      return toolErr('该卡片是交互卡，不支持 Markdown 正文编辑');
    }
    const mode = asStr(args.mode) ?? 'replace';
    if (mode === 'append') {
      nextDb = appendMarkdownToCard(nextDb, cardId, markdown);
    } else if (mode === 'prepend') {
      const currentMd = existing.payload.md ?? markdownFromDoc(existing.payload.doc);
      const merged = currentMd.trim() ? `${markdown.trim()}\n\n${currentMd}` : markdown;
      const doc = docFromMarkdown(merged);
      nextDb = updateCardDoc(nextDb, cardId, doc.blocks);
    } else {
      const doc = docFromMarkdown(markdown);
      nextDb = updateCardDoc(nextDb, cardId, doc.blocks);
    }
  }

  const pinned = asBool(args.pinned);
  if (pinned !== undefined) {
    nextDb = setCardPinned(nextDb, cardId, pinned);
  }

  const titleColor = asStr(args.titleColor) as DocTitleColor | undefined;
  const titleAlign = asStr(args.titleAlign) as DocTitleAlign | undefined;
  if (titleColor || titleAlign) {
    nextDb = setCardTitleStyle(nextDb, cardId, {
      ...(titleColor ? { titleColor } : {}),
      ...(titleAlign ? { titleAlign } : {}),
    });
  }

  const addTags = asStrArray(args.addTags);
  if (addTags && addTags.length > 0) {
    nextDb = addTagsToCards(nextDb, [cardId], addTags).db;
  }

  const removeTags = asStrArray(args.removeTags);
  if (removeTags && removeTags.length > 0) {
    for (const t of removeTags) {
      nextDb = removeTagFromCards(nextDb, [cardId], t).db;
    }
  }

  if (nextDb !== db) {
    host.commitDb(nextDb, true);
  }
  if (asBool(args.openInUi) === true) {
    host.ui.openEditor(cardId, 'full');
  }

  const updated = selectCard(nextDb, cardId) ?? existing;
  return toolOk(
    { changed: nextDb !== db, card: serializeCardFull(nextDb, updated) },
    `更新卡片「${cardLabel(updated)}」`,
  );
}

function toolCreateInteractiveCard(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const title = asStr(args.title);
  const widgetType = asStr(args.widgetType) as WidgetType | undefined;
  if (!title || !widgetType) return toolErr('缺少 title 或 widgetType');
  if (!VALID_WIDGET_TYPES.has(widgetType)) {
    return toolErr(
      `不支持的 widgetType: ${widgetType}（可选：flashcard_deck | vram_calculator | decision_simulator | weighted_matrix | formula_calculator）`,
    );
  }

  const db = host.getDb();
  const requestedLib = asStr(args.libraryId);
  if (requestedLib && !selectLibrary(db, requestedLib)) {
    return toolErr(`目标主库不存在: ${requestedLib}`);
  }
  const libraryId = requestedLib ?? UNCATEGORIZED_LIB_ID;
  const folderId = args.folderId === null ? null : asStr(args.folderId) ?? null;

  const state: Record<string, number | string> = {};
  if (isRecord(args.state)) {
    for (const [k, v] of Object.entries(args.state)) {
      if (typeof v === 'number' || typeof v === 'string') state[k] = v;
    }
  }

  const customConfig = isRecord(args.customConfig)
    ? (args.customConfig as InteractivePayload['customConfig'])
    : undefined;

  const card = makeInteractiveCard({
    title,
    widgetType,
    prompt: asStr(args.prompt) ?? '由外部 MCP 智能体创建',
    state,
    customConfig: customConfig ? { ...customConfig, generator: 'mcp' } : { generator: 'mcp' },
    libraryId,
    folderId,
    capturedDate: toTimestamp(new Date()),
    authorType: 'ai_synthesized',
  });

  const nextDb = insertCard(db, card);
  host.commitDb(nextDb, true);
  if (asBool(args.openInUi) === true) {
    host.ui.openEditor(card.id, 'full');
  }

  return toolOk(
    { card: serializeCardFull(nextDb, card) },
    `创建交互卡「${title}」(${widgetType})`,
  );
}

function toolMoveCards(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const cardIds = asStrArray(args.cardIds);
  if (!cardIds || cardIds.length === 0) return toolErr('缺少 cardIds');
  const libraryId = asStr(args.libraryId);
  const hasFolderArg = 'folderId' in args;
  const folderId = args.folderId === null ? null : asStr(args.folderId) ?? null;
  if (!libraryId && !hasFolderArg) {
    return toolErr('请至少指定 libraryId 或 folderId');
  }

  const db = host.getDb();
  if (libraryId && !selectLibrary(db, libraryId)) {
    return toolErr(`目标主库不存在: ${libraryId}`);
  }

  let nextDb = db;
  if (libraryId) {
    nextDb = moveCardsToLibraryBatch(nextDb, cardIds, libraryId);
  }
  if (hasFolderArg) {
    nextDb = moveCardsToFolder(nextDb, cardIds, folderId);
  }

  if (nextDb !== db) {
    host.commitDb(nextDb, true);
  }
  return toolOk(
    { movedCount: cardIds.length, libraryId: libraryId ?? null, folderId: hasFolderArg ? folderId : undefined },
    `移动 ${cardIds.length} 张卡片`,
  );
}

function toolTrashCards(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const cardIds = asStrArray(args.cardIds);
  if (!cardIds || cardIds.length === 0) return toolErr('缺少 cardIds');
  const db = host.getDb();
  const nextDb = trashCardsBatch(db, cardIds);
  if (nextDb !== db) host.commitDb(nextDb, true);
  return toolOk({ trashedCount: cardIds.length, changed: nextDb !== db }, `移入回收站 ${cardIds.length} 张卡片`);
}

function toolRestoreCards(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const cardIds = asStrArray(args.cardIds);
  if (!cardIds || cardIds.length === 0) return toolErr('缺少 cardIds');
  const db = host.getDb();
  const nextDb = restoreCardsBatch(db, cardIds);
  if (nextDb !== db) host.commitDb(nextDb, true);
  return toolOk({ restoredCount: cardIds.length, changed: nextDb !== db }, `恢复 ${cardIds.length} 张卡片`);
}

function toolManageTags(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const action = asStr(args.action);
  if (!action) return toolErr('缺少 action');
  const db = host.getDb();
  let nextDb = db;

  if (action === 'add') {
    const cardIds = asStrArray(args.cardIds);
    const tags = asStrArray(args.tags);
    if (!cardIds?.length || !tags?.length) return toolErr('add 需要 cardIds 与 tags');
    nextDb = addTagsToCards(db, cardIds, tags).db;
  } else if (action === 'remove') {
    const cardIds = asStrArray(args.cardIds);
    const tag = asStr(args.tag);
    if (!cardIds?.length || !tag) return toolErr('remove 需要 cardIds 与 tag');
    nextDb = removeTagFromCards(db, cardIds, tag).db;
  } else if (action === 'rename') {
    const tag = asStr(args.tag);
    const newTag = asStr(args.newTag);
    if (!tag || !newTag) return toolErr('rename 需要 tag 与 newTag');
    nextDb = renameTag(db, tag, newTag).db;
  } else if (action === 'delete') {
    const tag = asStr(args.tag);
    if (!tag) return toolErr('delete 需要 tag');
    nextDb = deleteTag(db, tag).db;
  } else {
    return toolErr(`未知标签操作: ${action}`);
  }

  if (nextDb !== db) host.commitDb(nextDb, true);
  return toolOk({ action, changed: nextDb !== db }, `标签操作：${action}`);
}

// ---------------------------------------------------------------------------
// 4. Library & Folder Tools
// ---------------------------------------------------------------------------

function toolListLibraries(host: McpHost): McpDispatchOutcome {
  const db = host.getDb();
  const libraries = selectLibraries(db).map((lib) => ({
    id: lib.id,
    title: lib.title,
    icon: lib.icon,
    isSystem: lib.isSystem === true,
    cardCount: selectLibraryCardCount(db, lib.id),
    viewCount: selectLibraryViewCount(db, lib.id),
    folders: selectLibraryFolderTree(db, lib.id).map((f) => ({
      id: f.id,
      title: f.title,
      parentId: f.parentId,
      depth: f.depth,
      path: f.path,
    })),
    views: selectLibraryViews(db, lib.id).map((v) => ({
      id: v.id,
      title: v.title,
      viewType: v.viewType,
      folderId: v.folderId ?? null,
    })),
  }));
  return toolOk({ count: libraries.length, libraries }, `列出 ${libraries.length} 个主库`);
}

function toolManageLibrary(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const action = asStr(args.action);
  if (!action) return toolErr('缺少 action');
  const db = host.getDb();

  if (action === 'create') {
    const title = asStr(args.title);
    if (!title) return toolErr('create 需要 title');
    const icon = asStr(args.icon);
    const created = createLibrary(db, { title, ...(icon ? { icon } : {}) });
    host.commitDb(created.db, true);
    return toolOk({ library: created.library }, `新建主库「${created.library.title}」`);
  }

  const libraryId = asStr(args.libraryId);
  if (!libraryId) return toolErr(`${action} 需要 libraryId`);
  const lib = selectLibrary(db, libraryId);
  if (!lib) return toolErr(`主库不存在: ${libraryId}`);
  if (lib.isSystem) return toolErr('系统主库「未归类」不可修改或删除');

  let nextDb = db;
  if (action === 'rename') {
    const title = asStr(args.title);
    if (!title) return toolErr('rename 需要 title');
    nextDb = renameLibrary(db, libraryId, title);
  } else if (action === 'set_icon') {
    const icon = asStr(args.icon);
    if (!icon) return toolErr('set_icon 需要 icon');
    nextDb = setLibraryIcon(db, libraryId, icon);
  } else if (action === 'delete') {
    nextDb = deleteLibrary(db, libraryId);
  } else {
    return toolErr(`未知主库操作: ${action}`);
  }

  if (nextDb !== db) host.commitDb(nextDb, true);
  return toolOk({ action, libraryId, changed: nextDb !== db }, `主库操作 ${action}: ${lib.title}`);
}

function toolManageFolder(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const action = asStr(args.action);
  const libraryId = asStr(args.libraryId);
  if (!action || !libraryId) return toolErr('缺少 action 或 libraryId');
  const db = host.getDb();
  if (!selectLibrary(db, libraryId)) return toolErr(`主库不存在: ${libraryId}`);

  if (action === 'create') {
    const title = asStr(args.title);
    if (!title) return toolErr('create 需要 title');
    const parentId = args.parentId === null ? null : asStr(args.parentId) ?? null;
    const created = createLibraryFolder(db, libraryId, title, parentId);
    if (!created.folder) return toolErr('创建文件夹失败（请检查父文件夹是否存在）');
    host.commitDb(created.db, true);
    return toolOk({ folder: created.folder }, `新建文件夹「${created.folder.title}」`);
  }

  const folderId = asStr(args.folderId);
  if (!folderId) return toolErr(`${action} 需要 folderId`);

  let nextDb = db;
  if (action === 'rename') {
    const title = asStr(args.title);
    if (!title) return toolErr('rename 需要 title');
    nextDb = renameLibraryFolder(db, libraryId, folderId, title);
  } else if (action === 'move') {
    const parentId = args.parentId === null ? null : asStr(args.parentId) ?? null;
    nextDb = moveLibraryFolder(db, libraryId, folderId, parentId);
  } else if (action === 'delete') {
    nextDb = deleteLibraryFolder(db, libraryId, folderId);
  } else {
    return toolErr(`未知文件夹操作: ${action}`);
  }

  if (nextDb !== db) host.commitDb(nextDb, true);
  return toolOk({ action, libraryId, folderId, changed: nextDb !== db }, `文件夹操作 ${action}`);
}

// ---------------------------------------------------------------------------
// 5. Spatial Views: Board, Mindmap, Kanban, Assemble
// ---------------------------------------------------------------------------

function toolListViews(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const db = host.getDb();
  const libraryId = asStr(args.libraryId);
  const viewType = asStr(args.viewType) as ViewType | undefined;

  let views = libraryId ? selectLibraryViews(db, libraryId) : selectViews(db);
  if (viewType) {
    views = views.filter((v) => v.viewType === viewType);
  }
  const items = views.map((v) => ({
    id: v.id,
    title: v.title,
    viewType: v.viewType,
    libraryId: v.libraryId,
    libraryTitle: selectLibrary(db, v.libraryId)?.title ?? '',
    folderId: v.folderId ?? null,
    cardCount: selectViewCardCount(db, v.id),
    updatedAt: v.updatedAt,
  }));
  return toolOk({ count: items.length, views: items }, `列出 ${items.length} 个空间视图`);
}

function toolGetView(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const viewId = asStr(args.viewId);
  if (!viewId) return toolErr('缺少 viewId');
  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view) return toolErr(`视图不存在: ${viewId}`);
  const includeAssembled = asBool(args.includeAssembledMarkdown) ?? false;
  return toolOk(serializeViewDetail(db, view, includeAssembled), `读取视图「${view.title}」`);
}

function toolCreateView(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const libraryId = asStr(args.libraryId);
  const title = asStr(args.title);
  const viewType = asStr(args.viewType) as ViewType | undefined;
  if (!libraryId || !title || !viewType) return toolErr('缺少 libraryId、title 或 viewType');
  if (viewType !== 'board' && viewType !== 'mindmap' && viewType !== 'kanban') {
    return toolErr('viewType 必须为 board | mindmap | kanban');
  }

  const db = host.getDb();
  if (!selectLibrary(db, libraryId)) return toolErr(`主库不存在: ${libraryId}`);
  const folderId = args.folderId === null ? null : asStr(args.folderId) ?? null;

  const created = createView(db, { libraryId, title, viewType, folderId });
  let nextDb = created.db;
  const viewId = created.view.id;

  if (viewType === 'kanban') {
    const columns = asStrArray(args.columns);
    if (columns && columns.length > 0) {
      for (const col of columns) {
        nextDb = addViewColumn(nextDb, viewId, col);
      }
      const curView = selectView(nextDb, viewId);
      const existingCols = curView ? viewColumns(curView) : [];
      for (const col of existingCols) {
        if (!columns.includes(col)) {
          nextDb = setKanbanColumnKind(nextDb, viewId, col, null);
          nextDb = removeViewColumn(nextDb, viewId, col);
        }
      }
    }
    const todoColumns = asStrArray(args.todoColumns);
    if (todoColumns) {
      for (const col of todoColumns) {
        nextDb = setKanbanColumnKind(nextDb, viewId, col, 'todo');
      }
    }
  }

  host.commitDb(nextDb, true);
  if (asBool(args.openInUi) === true) {
    host.ui.navigate({ kind: 'view', viewId, mode: 'canvas' });
  }

  const finalView = selectView(nextDb, viewId) ?? created.view;
  return toolOk(
    { view: serializeViewDetail(nextDb, finalView, false) },
    `新建${viewType}视图「${finalView.title}」`,
  );
}

function toolManageView(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const action = asStr(args.action);
  const viewId = asStr(args.viewId);
  if (!action || !viewId) return toolErr('缺少 action 或 viewId');
  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view) return toolErr(`视图不存在: ${viewId}`);

  if (action === 'rename') {
    const title = asStr(args.title);
    if (!title) return toolErr('rename 需要 title');
    const nextDb = renameView(db, viewId, title);
    if (nextDb !== db) host.commitDb(nextDb, true);
    return toolOk({ viewId, title, changed: nextDb !== db }, `重命名视图 → 「${title}」`);
  }
  if (action === 'move') {
    const folderId = args.folderId === null ? null : asStr(args.folderId) ?? null;
    const targetLibraryId = asStr(args.targetLibraryId);
    const nextDb = moveViewToFolder(db, viewId, folderId, targetLibraryId);
    if (nextDb !== db) host.commitDb(nextDb, true);
    return toolOk({ viewId, folderId, targetLibraryId: targetLibraryId ?? view.libraryId }, `移动视图「${view.title}」`);
  }
  if (action === 'delete') {
    const nextDb = deleteView(db, viewId);
    if (nextDb !== db) host.commitDb(nextDb, true);
    return toolOk({ viewId, deleted: true }, `删除视图「${view.title}」`);
  }
  if (action === 'board_to_mindmap') {
    const res = createMindmapSkeletonFromBoard(db, viewId);
    if (!res.viewId) return toolErr('转换失败：请确认源视图为白板');
    host.commitDb(res.db, true);
    if (asBool(args.openInUi) === true) {
      host.ui.navigate({ kind: 'view', viewId: res.viewId, mode: 'canvas' });
    }
    const nextView = selectView(res.db, res.viewId)!;
    return toolOk({ view: serializeViewDetail(res.db, nextView, false) }, `白板转导图「${nextView.title}」`);
  }
  if (action === 'mindmap_to_board') {
    const res = flattenMindmapToBoard(db, viewId);
    if (!res.viewId) return toolErr('转换失败：请确认源视图为导图');
    host.commitDb(res.db, true);
    if (asBool(args.openInUi) === true) {
      host.ui.navigate({ kind: 'view', viewId: res.viewId, mode: 'canvas' });
    }
    const nextView = selectView(res.db, res.viewId)!;
    return toolOk({ view: serializeViewDetail(res.db, nextView, false) }, `导图转白板「${nextView.title}」`);
  }

  return toolErr(`未知视图操作: ${action}`);
}

function toolMountCardsToView(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const viewId = asStr(args.viewId);
  const mounts = Array.isArray(args.mounts) ? args.mounts : [];
  if (!viewId || mounts.length === 0) return toolErr('缺少 viewId 或 mounts');
  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view) return toolErr(`视图不存在: ${viewId}`);

  let nextDb = db;
  const mounted: Array<{ cardId: string; itemId: string | null }> = [];
  for (const raw of mounts) {
    if (!isRecord(raw)) continue;
    const cardId = asStr(raw.cardId);
    if (!cardId || !selectCard(nextDb, cardId)) continue;
    const mountedRes = mountCardToView(nextDb, viewId, cardId, {
      sectionId: raw.sectionId === null ? null : asStr(raw.sectionId),
      parentItemId: raw.parentItemId === null ? null : asStr(raw.parentItemId),
      columnKey: asStr(raw.columnKey),
      x: asNum(raw.x),
      y: asNum(raw.y),
    });
    nextDb = mountedRes.db;
    const item = mountedRes.item ?? selectViewCardItem(nextDb, viewId, cardId);
    mounted.push({ cardId, itemId: item?.id ?? null });
  }

  if (nextDb !== db) host.commitDb(nextDb, true);
  return toolOk({ viewId, mountedCount: mounted.length, mounted }, `挂载 ${mounted.length} 张卡片到「${view.title}」`);
}

function toolUnmountViewItems(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const itemIds = asStrArray(args.itemIds);
  if (!itemIds?.length) return toolErr('缺少 itemIds');
  const db = host.getDb();
  const nextDb = unmountViewItemsBatch(db, itemIds);
  if (nextDb !== db) host.commitDb(nextDb, true);
  return toolOk({ unmountedCount: itemIds.length, changed: nextDb !== db }, `移除 ${itemIds.length} 个视图挂载项`);
}

function resolveAlias(raw: string | null | undefined, aliases: Map<string, string>): string | null | undefined {
  if (!raw) return raw;
  if (raw.startsWith('$')) {
    return aliases.get(raw.slice(1)) ?? raw;
  }
  return raw;
}

const ALIAS_REF_FIELDS = [
  'sectionId',
  'parentItemId',
  'itemId',
  'fromItemId',
  'toItemId',
  'nodeId',
  'targetParentId',
  'targetNodeId',
  'beforeNodeId',
  'beforeItemId',
] as const;

function findUnresolvedAlias(rawOp: Record<string, unknown>, aliases: Map<string, string>): string | null {
  for (const field of ALIAS_REF_FIELDS) {
    const val = rawOp[field];
    if (typeof val === 'string' && val.startsWith('$') && !aliases.has(val.slice(1))) {
      return val;
    }
  }
  if (Array.isArray(rawOp.itemIds)) {
    for (const val of rawOp.itemIds) {
      if (typeof val === 'string' && val.startsWith('$') && !aliases.has(val.slice(1))) {
        return val;
      }
    }
  }
  return null;
}

function toolBoardOps(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const viewId = asStr(args.viewId);
  const ops = Array.isArray(args.ops) ? args.ops : [];
  if (!viewId || ops.length === 0) return toolErr('缺少 viewId 或 ops');

  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'board') {
    return toolErr(`白板视图不存在: ${viewId}`);
  }

  let nextDb = db;
  const aliases = new Map<string, string>();
  const createdIds: Record<string, string> = {};
  let executed = 0;

  for (const rawOp of ops) {
    if (!isRecord(rawOp)) continue;
    const unresolved = findUnresolvedAlias(rawOp, aliases);
    if (unresolved) {
      return toolErr(`未定义的临时别名: ${unresolved}`);
    }
    const op = asStr(rawOp.op);
    const tempId = asStr(rawOp.tempId);

    switch (op) {
      case 'create_section': {
        const title = asStr(rawOp.title) ?? '未命名分区';
        const existingSections = nextDb.viewItems
          .filter(isViewSectionItem)
          .filter((i) => i.viewId === viewId);
        const defaultY =
          existingSections.length > 0
            ? Math.max(...existingSections.map((s) => sectionRect(s).y + sectionRect(s).height)) + 48
            : 48;
        const parentItemId = resolveAlias(
          rawOp.parentItemId === null ? null : asStr(rawOp.parentItemId) ?? null,
          aliases,
        );
        const res = createBoardSection(nextDb, {
          viewId,
          title,
          x: asNum(rawOp.x) ?? 48,
          y: asNum(rawOp.y) ?? defaultY,
          width: asNum(rawOp.width) ?? 340,
          height: asNum(rawOp.height) ?? 260,
          color: (asStr(rawOp.color) as SectionColor | undefined) ?? 'indigo',
          parentItemId: parentItemId ?? null,
        });
        if (res.section) {
          nextDb = res.db;
          if (tempId) {
            aliases.set(tempId, res.section.id);
            createdIds[tempId] = res.section.id;
          }
          executed += 1;
        }
        break;
      }
      case 'rename_section': {
        const sid = resolveAlias(asStr(rawOp.sectionId), aliases);
        const title = asStr(rawOp.title);
        if (sid && title) {
          nextDb = renameBoardSection(nextDb, sid, title);
          executed += 1;
        }
        break;
      }
      case 'update_section': {
        const sid = resolveAlias(asStr(rawOp.sectionId), aliases);
        if (sid) {
          nextDb = updateBoardSection(nextDb, sid, {
            ...(asNum(rawOp.x) !== undefined ? { x: asNum(rawOp.x) } : {}),
            ...(asNum(rawOp.y) !== undefined ? { y: asNum(rawOp.y) } : {}),
            ...(asNum(rawOp.width) !== undefined ? { width: asNum(rawOp.width) } : {}),
            ...(asNum(rawOp.height) !== undefined ? { height: asNum(rawOp.height) } : {}),
            ...(asStr(rawOp.color) ? { color: asStr(rawOp.color) as SectionColor } : {}),
            ...(asBool(rawOp.locked) !== undefined ? { locked: asBool(rawOp.locked) } : {}),
            ...(asBool(rawOp.collapsed) !== undefined ? { collapsed: asBool(rawOp.collapsed) } : {}),
          });
          if ('parentItemId' in rawOp) {
            const parentId = resolveAlias(
              rawOp.parentItemId === null ? null : asStr(rawOp.parentItemId) ?? null,
              aliases,
            );
            nextDb = setBoardSectionParent(nextDb, sid, parentId ?? null);
          }
          executed += 1;
        }
        break;
      }
      case 'delete_section': {
        const sid = resolveAlias(asStr(rawOp.sectionId), aliases);
        if (sid) {
          nextDb = deleteBoardSection(nextDb, sid);
          executed += 1;
        }
        break;
      }
      case 'mount_card': {
        const cardId = asStr(rawOp.cardId);
        if (cardId && selectCard(nextDb, cardId)) {
          const sectionId = resolveAlias(
            rawOp.sectionId === null ? null : asStr(rawOp.sectionId),
            aliases,
          );
          const mountedRes = mountCardToView(nextDb, viewId, cardId, {
            sectionId: sectionId ?? null,
            x: asNum(rawOp.x),
            y: asNum(rawOp.y),
          });
          nextDb = mountedRes.db;
          const item = mountedRes.item ?? selectViewCardItem(nextDb, viewId, cardId);
          if (item) {
            const displayMode = asStr(rawOp.displayMode) as DisplayMode | undefined;
            if (displayMode && VALID_DISPLAY_MODES.has(displayMode)) {
              nextDb = updateBoardCardItem(nextDb, item.id, { displayMode });
            }
            if (tempId) {
              aliases.set(tempId, item.id);
              createdIds[tempId] = item.id;
            }
          }
          executed += 1;
        }
        break;
      }
      case 'move_item': {
        const itemId = resolveAlias(asStr(rawOp.itemId), aliases);
        if (itemId) {
          if ('sectionId' in rawOp) {
            const sid = resolveAlias(
              rawOp.sectionId === null ? null : asStr(rawOp.sectionId) ?? null,
              aliases,
            );
            nextDb = moveBoardItemToSection(nextDb, itemId, sid ?? null, asNum(rawOp.x), asNum(rawOp.y));
          } else if (asNum(rawOp.x) !== undefined && asNum(rawOp.y) !== undefined) {
            nextDb = moveBoardItem(nextDb, itemId, asNum(rawOp.x)!, asNum(rawOp.y)!);
          }
          executed += 1;
        }
        break;
      }
      case 'update_card_item': {
        const itemId = resolveAlias(asStr(rawOp.itemId), aliases);
        if (itemId) {
          nextDb = updateBoardCardItem(nextDb, itemId, {
            ...(asStr(rawOp.displayMode) ? { displayMode: asStr(rawOp.displayMode) as DisplayMode } : {}),
            ...(rawOp.width === null ? { width: null } : asNum(rawOp.width) !== undefined ? { width: asNum(rawOp.width) } : {}),
            ...(asBool(rawOp.locked) !== undefined ? { locked: asBool(rawOp.locked) } : {}),
          });
          executed += 1;
        }
        break;
      }
      case 'add_edge': {
        const fromId = resolveAlias(asStr(rawOp.fromItemId), aliases);
        const toId = resolveAlias(asStr(rawOp.toItemId), aliases);
        if (fromId && toId) {
          nextDb = addBoardEdge(nextDb, viewId, fromId, toId, {
            fromAnchor: asStr(rawOp.fromAnchor) as BoardAnchor | undefined,
            toAnchor: asStr(rawOp.toAnchor) as BoardAnchor | undefined,
            label: asStr(rawOp.label),
          });
          executed += 1;
        }
        break;
      }
      case 'update_edge': {
        const edgeId = asStr(rawOp.edgeId);
        if (edgeId) {
          nextDb = updateBoardEdge(nextDb, viewId, edgeId, {
            ...(rawOp.label === null ? { label: null } : asStr(rawOp.label) ? { label: asStr(rawOp.label) } : {}),
            ...(asStr(rawOp.fromAnchor) ? { fromAnchor: asStr(rawOp.fromAnchor) as BoardAnchor } : {}),
            ...(asStr(rawOp.toAnchor) ? { toAnchor: asStr(rawOp.toAnchor) as BoardAnchor } : {}),
          });
          executed += 1;
        }
        break;
      }
      case 'remove_edge': {
        const edgeId = asStr(rawOp.edgeId);
        if (edgeId) {
          nextDb = removeBoardEdge(nextDb, viewId, edgeId);
          executed += 1;
        }
        break;
      }
      case 'tidy_section': {
        const sid = resolveAlias(asStr(rawOp.sectionId), aliases);
        if (sid) {
          nextDb = tidyBoardSection(nextDb, sid);
          executed += 1;
        }
        break;
      }
      case 'tidy_items': {
        const rawIds = asStrArray(rawOp.itemIds) ?? [];
        const resolvedIds = rawIds
          .map((id) => resolveAlias(id, aliases))
          .filter((id): id is string => Boolean(id));
        const mode = (asStr(rawOp.tidyMode) as 'grid' | 'row' | 'column' | undefined) ?? 'grid';
        if (resolvedIds.length > 0) {
          nextDb = tidyBoardItems(nextDb, viewId, resolvedIds, mode);
          executed += 1;
        }
        break;
      }
      case 'set_locked': {
        const locked = asBool(rawOp.locked);
        if (locked !== undefined) {
          nextDb = setBoardLocked(nextDb, viewId, locked);
          executed += 1;
        }
        break;
      }
      default:
        break;
    }
  }

  if (nextDb !== db) host.commitDb(nextDb, true);
  if (asBool(args.openInUi) === true) {
    host.ui.navigate({ kind: 'view', viewId, mode: 'canvas' });
  }

  const finalView = selectView(nextDb, viewId) ?? view;
  return toolOk(
    {
      executed,
      createdIds,
      view: serializeViewDetail(nextDb, finalView, false),
    },
    `白板「${finalView.title}」执行 ${executed} 项操作`,
  );
}

function toolMindmapOps(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const viewId = asStr(args.viewId);
  const ops = Array.isArray(args.ops) ? args.ops : [];
  if (!viewId || ops.length === 0) return toolErr('缺少 viewId 或 ops');

  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'mindmap') {
    return toolErr(`导图视图不存在: ${viewId}`);
  }

  let nextDb = db;
  const aliases = new Map<string, string>();
  const createdIds: Record<string, string> = {};
  let executed = 0;

  for (const rawOp of ops) {
    if (!isRecord(rawOp)) continue;
    const unresolved = findUnresolvedAlias(rawOp, aliases);
    if (unresolved) {
      return toolErr(`未定义的临时别名: ${unresolved}`);
    }
    const op = asStr(rawOp.op);
    const tempId = asStr(rawOp.tempId);

    switch (op) {
      case 'add_node': {
        const root = selectRootViewNode(nextDb, viewId);
        const requestedParent = resolveAlias(
          rawOp.parentItemId === null ? null : asStr(rawOp.parentItemId) ?? null,
          aliases,
        );
        const parentItemId = requestedParent ?? root?.id ?? null;
        if (!parentItemId) break;
        const res = addViewNode(nextDb, {
          viewId,
          parentItemId,
          title: asStr(rawOp.title) ?? '新分支',
        });
        if (res.node) {
          nextDb = res.db;
          if (tempId) {
            aliases.set(tempId, res.node.id);
            createdIds[tempId] = res.node.id;
          }
          executed += 1;
        }
        break;
      }
      case 'rename_node': {
        const nodeId = resolveAlias(asStr(rawOp.nodeId), aliases);
        const title = asStr(rawOp.title);
        if (nodeId && title) {
          nextDb = renameViewNode(nextDb, nodeId, title);
          executed += 1;
        }
        break;
      }
      case 'delete_node': {
        const nodeId = resolveAlias(asStr(rawOp.nodeId), aliases);
        if (nodeId) {
          nextDb = deleteViewNode(nextDb, nodeId);
          executed += 1;
        }
        break;
      }
      case 'move_node': {
        const nodeId = resolveAlias(asStr(rawOp.nodeId), aliases);
        const targetParentId = resolveAlias(asStr(rawOp.targetParentId), aliases);
        const beforeNodeId = resolveAlias(
          rawOp.beforeNodeId === null ? null : asStr(rawOp.beforeNodeId),
          aliases,
        );
        if (nodeId && targetParentId) {
          nextDb = moveViewNode(nextDb, nodeId, targetParentId, beforeNodeId ?? null);
          executed += 1;
        }
        break;
      }
      case 'toggle_collapse': {
        const nodeId = resolveAlias(asStr(rawOp.nodeId), aliases);
        if (nodeId) {
          nextDb = toggleViewNodeCollapsed(nextDb, nodeId, asBool(rawOp.collapsed));
          executed += 1;
        }
        break;
      }
      case 'style_node': {
        const nodeId = resolveAlias(asStr(rawOp.nodeId), aliases);
        if (nodeId) {
          nextDb = updateViewNodeStyle(nextDb, nodeId, {
            ...('color' in rawOp ? { color: (rawOp.color as NodeColor | null) } : {}),
            ...('shape' in rawOp ? { shape: (rawOp.shape as NodeShape | null) } : {}),
            ...('fontSize' in rawOp ? { fontSize: (rawOp.fontSize as NodeFontSize | null) } : {}),
            ...(asBool(rawOp.bold) !== undefined ? { bold: asBool(rawOp.bold) } : {}),
            ...(asBool(rawOp.italic) !== undefined ? { italic: asBool(rawOp.italic) } : {}),
            ...(asBool(rawOp.strike) !== undefined ? { strike: asBool(rawOp.strike) } : {}),
            ...('marker' in rawOp ? { marker: (rawOp.marker as NodeMarker | null) } : {}),
          });
          executed += 1;
        }
        break;
      }
      case 'mount_card': {
        const cardId = asStr(rawOp.cardId);
        const root = selectRootViewNode(nextDb, viewId);
        const parentItemId =
          resolveAlias(asStr(rawOp.parentItemId) ?? asStr(rawOp.nodeId), aliases) ?? root?.id ?? null;
        if (cardId && parentItemId && selectCard(nextDb, cardId)) {
          nextDb = mountCardToView(nextDb, viewId, cardId, { parentItemId }).db;
          executed += 1;
        }
        break;
      }
      case 'move_card_to_node': {
        const itemId = resolveAlias(asStr(rawOp.itemId), aliases);
        const targetNodeId = resolveAlias(asStr(rawOp.targetNodeId), aliases);
        const beforeItemId = resolveAlias(
          rawOp.beforeItemId === null ? null : asStr(rawOp.beforeItemId),
          aliases,
        );
        if (itemId && targetNodeId) {
          nextDb = moveViewCardToNode(nextDb, itemId, targetNodeId, beforeItemId ?? null);
          executed += 1;
        }
        break;
      }
      case 'set_layout': {
        const layout = asStr(rawOp.layout) as MindmapLayoutMode | undefined;
        if (layout) {
          nextDb = setMindmapLayout(nextDb, viewId, layout);
          executed += 1;
        }
        break;
      }
      case 'set_style': {
        if (isRecord(rawOp.style)) {
          nextDb = setMindmapStyle(nextDb, viewId, rawOp.style as Partial<MindmapStyleConfig>);
          executed += 1;
        }
        break;
      }
      default:
        break;
    }
  }

  if (nextDb !== db) host.commitDb(nextDb, true);
  if (asBool(args.openInUi) === true) {
    host.ui.navigate({ kind: 'view', viewId, mode: 'canvas' });
  }

  const finalView = selectView(nextDb, viewId) ?? view;
  return toolOk(
    {
      executed,
      createdIds,
      view: serializeViewDetail(nextDb, finalView, false),
    },
    `导图「${finalView.title}」执行 ${executed} 项操作`,
  );
}

function toolKanbanOps(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const viewId = asStr(args.viewId);
  const ops = Array.isArray(args.ops) ? args.ops : [];
  if (!viewId || ops.length === 0) return toolErr('缺少 viewId 或 ops');

  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'kanban') {
    return toolErr(`看板视图不存在: ${viewId}`);
  }

  let nextDb = db;
  let executed = 0;
  const createdTodos: Array<{ cardId: string; itemId: string }> = [];

  for (const rawOp of ops) {
    if (!isRecord(rawOp)) continue;
    const op = asStr(rawOp.op);

    switch (op) {
      case 'add_column': {
        const title = asStr(rawOp.title) ?? asStr(rawOp.columnKey);
        if (title) {
          nextDb = addViewColumn(nextDb, viewId, title);
          executed += 1;
        }
        break;
      }
      case 'rename_column': {
        const col = asStr(rawOp.columnKey);
        const title = asStr(rawOp.title);
        if (col && title) {
          nextDb = renameViewColumn(nextDb, viewId, col, title);
          executed += 1;
        }
        break;
      }
      case 'remove_column': {
        const col = asStr(rawOp.columnKey);
        if (col) {
          nextDb = removeViewColumn(nextDb, viewId, col);
          executed += 1;
        }
        break;
      }
      case 'set_column_kind': {
        const col = asStr(rawOp.columnKey);
        const kind = rawOp.kind === 'todo' ? 'todo' : null;
        if (col) {
          nextDb = setKanbanColumnKind(nextDb, viewId, col, kind);
          executed += 1;
        }
        break;
      }
      case 'mount_card': {
        const cardId = asStr(rawOp.cardId);
        const col = asStr(rawOp.columnKey);
        if (cardId && selectCard(nextDb, cardId)) {
          nextDb = mountCardToView(nextDb, viewId, cardId, { columnKey: col }).db;
          executed += 1;
        }
        break;
      }
      case 'move_card': {
        const itemId = asStr(rawOp.itemId);
        const col = asStr(rawOp.columnKey);
        if (itemId && col) {
          if ('beforeItemId' in rawOp) {
            const before = rawOp.beforeItemId === null ? null : asStr(rawOp.beforeItemId) ?? null;
            nextDb = moveKanbanItems(nextDb, viewId, [itemId], col, before);
          } else {
            nextDb = moveKanbanCard(nextDb, itemId, col);
          }
          executed += 1;
        }
        break;
      }
      case 'add_todo': {
        const col = asStr(rawOp.columnKey);
        const title = asStr(rawOp.title);
        if (col && title) {
          const res = addKanbanTodo(nextDb, viewId, col, title);
          if (res.card && res.itemId) {
            nextDb = res.db;
            createdTodos.push({ cardId: res.card.id, itemId: res.itemId });
            executed += 1;
          }
        }
        break;
      }
      case 'toggle_todo': {
        const itemId = asStr(rawOp.itemId);
        if (itemId) {
          const item = nextDb.viewItems.find((i) => i.id === itemId);
          if (item && isViewCardItem(item)) {
            nextDb = toggleKanbanTodo(nextDb, itemId);
            executed += 1;
          }
        }
        break;
      }
      default:
        break;
    }
  }

  if (nextDb !== db) host.commitDb(nextDb, true);
  if (asBool(args.openInUi) === true) {
    host.ui.navigate({ kind: 'view', viewId, mode: 'canvas' });
  }

  const finalView = selectView(nextDb, viewId) ?? view;
  return toolOk(
    {
      executed,
      createdTodos,
      view: serializeViewDetail(nextDb, finalView, false),
    },
    `看板「${finalView.title}」执行 ${executed} 项操作`,
  );
}

function toolAssembleView(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const viewId = asStr(args.viewId);
  if (!viewId) return toolErr('缺少 viewId');
  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view) return toolErr(`视图不存在: ${viewId}`);

  const model = buildViewAssembleModel(db, view);
  const markdown = assembledToMarkdown(model);

  let createdCardId: string | null = null;
  if (asBool(args.saveAsCard) === true) {
    const title = asStr(args.cardTitle) ?? `${view.title} · 拼装成文`;
    const body = markdown.startsWith('# ') ? markdown : `# ${title}\n\n${markdown}`;
    const card = makeRichNoteCard({
      markdown: body,
      libraryId: view.libraryId,
      folderId: view.folderId ?? null,
      capturedDate: toTimestamp(new Date()),
    });
    const nextDb = insertCard(db, card);
    host.commitDb(nextDb, true);
    createdCardId = card.id;
    if (asBool(args.openInUi) === true) {
      host.ui.openEditor(card.id, 'full');
    }
  }

  return toolOk(
    {
      viewId,
      title: model.title,
      totalCards: model.totalCards,
      totalChars: model.totalChars,
      createdCardId,
      markdown,
    },
    createdCardId ? `拼装「${view.title}」并保存为新卡片` : `导出「${view.title}」拼装文档`,
  );
}

async function toolGetPdfText(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<McpDispatchOutcome> {
  const viewId = asStr(args.viewId);
  if (!viewId) return toolErr('缺少 viewId');
  const db = host.getDb();
  const view = selectView(db, viewId);
  if (!view || view.viewType !== 'pdf' || !view.config?.pdf?.assetId) {
    return toolErr(`PDF 视图不存在或缺少 PDF 资产: ${viewId}`);
  }
  if (!host.ui.getPdfTextPages) {
    return toolErr('当前运行环境暂不支持读取 PDF 文本索引');
  }
  const pages = await host.ui.getPdfTextPages(view.config.pdf.assetId);
  if (!pages || pages.length === 0) {
    return toolOk(
      {
        viewId,
        fileName: view.config.pdf.fileName,
        pageCount: view.config.pdf.pageCount,
        indexed: false,
        pages: [],
        note: '该 PDF 尚未提取文本索引（在 Lumir 中打开一次该 PDF 视图即可自动建立文本索引）。',
      },
      `PDF「${view.title}」尚无文本索引`,
    );
  }

  const query = asStr(args.query)?.toLowerCase();
  if (query) {
    const matched = pages
      .map((text, idx) => ({ page: idx + 1, text }))
      .filter((entry) => entry.text.toLowerCase().includes(query))
      .slice(0, 20)
      .map((entry) => ({
        page: entry.page,
        text: entry.text.slice(0, 4000),
      }));
    return toolOk(
      {
        viewId,
        fileName: view.config.pdf.fileName,
        totalPages: pages.length,
        query,
        matchedCount: matched.length,
        pages: matched,
      },
      `检索 PDF「${view.title}」命中 ${matched.length} 页`,
    );
  }

  const startPage = Math.max(1, Math.floor(asNum(args.startPage) ?? 1));
  const endPage = Math.min(pages.length, Math.max(startPage, Math.floor(asNum(args.endPage) ?? startPage + 9)));
  const slice = pages.slice(startPage - 1, endPage).map((text, i) => ({
    page: startPage + i,
    text,
  }));
  return toolOk(
    {
      viewId,
      fileName: view.config.pdf.fileName,
      totalPages: pages.length,
      startPage,
      endPage,
      pages: slice,
    },
    `读取 PDF「${view.title}」第 ${startPage}–${endPage} 页`,
  );
}

function toolImportMarkdown(host: McpHost, args: Record<string, unknown>): McpDispatchOutcome {
  const markdown = asRawStr(args.markdown)?.trim() ?? '';
  if (!markdown) return toolErr('markdown 不能为空');
  if (!host.ui.importMarkdown) {
    return toolErr('当前宿主不支持批量导入 Markdown');
  }
  const importedCount = host.ui.importMarkdown(markdown, asStr(args.fileName));
  return toolOk(
    { importedCount },
    `批量导入 Markdown 生成 ${importedCount} 张卡片`,
  );
}

async function toolSyncWebDav(host: McpHost): Promise<McpDispatchOutcome> {
  if (!host.ui.syncWebDav) {
    return toolErr('当前环境不支持 WebDAV 同步');
  }
  const ok = await host.ui.syncWebDav();
  return toolOk({ ok }, ok ? '触发 WebDAV 同步成功' : 'WebDAV 同步未完成或存在冲突');
}
