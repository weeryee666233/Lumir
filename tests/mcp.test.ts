import { describe, expect, it } from 'vitest';
import { checkInvariants } from '@/domain/invariants';
import { createView, emptyDb } from '@/domain/ops';
import type { CrystalDb } from '@/domain/types';
import { buildStreamableHttpConfigJson } from '@/mcp/bridge';
import { dispatchMcpRequest } from '@/mcp/executor';
import { MCP_TOOLS } from '@/mcp/tools';
import type { McpHost, McpUiSnapshot } from '@/mcp/types';

function createTestHost(initialDb: CrystalDb = emptyDb()) {
  let db = initialDb;
  const history: CrystalDb[] = [];
  const future: CrystalDb[] = [];
  const events: string[] = [];

  const uiState: McpUiSnapshot = {
    route: { kind: 'start' },
    editorCardId: null,
    peekCardId: null,
    editorMode: 'full',
    selectedCardIds: [],
    desktopSidebarOpen: true,
    desktopRightDock: 'closed',
    searchOpen: false,
    captureSheetOpen: false,
    settingsOpen: false,
    storageKind: 'memory',
    vaultPath: null,
    activePdfPage: null,
    canUndo: false,
    canRedo: false,
    undoCount: 0,
    redoCount: 0,
    themeMode: 'light',
    fontMode: 'system',
    readingWidth: 'standard',
    uiMode: 'standard',
  };

  const syncHistoryFlags = () => {
    uiState.canUndo = history.length > 0;
    uiState.canRedo = future.length > 0;
    uiState.undoCount = history.length;
    uiState.redoCount = future.length;
  };

  const host: McpHost = {
    getDb: () => db,
    commitDb: (nextDb, pushHistory = true) => {
      if (pushHistory && nextDb !== db) {
        history.unshift(db);
        future.length = 0;
      }
      db = nextDb;
      syncHistoryFlags();
    },
    getUiState: () => ({ ...uiState }),
    ui: {
      navigate: (route) => {
        uiState.route = route;
        events.push(`navigate:${route.kind}`);
      },
      openEditor: (cardId, mode = 'full') => {
        uiState.editorCardId = cardId;
        uiState.editorMode = mode;
        if (mode === 'full') uiState.route = { kind: 'doc', cardId };
        events.push(`openEditor:${cardId}:${mode}`);
      },
      closeEditor: () => {
        uiState.editorCardId = null;
        events.push('closeEditor');
      },
      openSettings: (sec) => {
        uiState.settingsOpen = true;
        events.push(`openSettings:${sec ?? 'general'}`);
      },
      closeSettings: () => {
        uiState.settingsOpen = false;
        events.push('closeSettings');
      },
      openSearch: () => {
        uiState.searchOpen = true;
        events.push('openSearch');
      },
      closeSearch: () => {
        uiState.searchOpen = false;
        events.push('closeSearch');
      },
      setCaptureSheetOpen: (open) => {
        uiState.captureSheetOpen = open;
        events.push(`capture:${open}`);
      },
      setDesktopSidebarOpen: (open) => {
        uiState.desktopSidebarOpen = open;
        events.push(`sidebar:${open}`);
      },
      setDesktopRightDock: (mode) => {
        uiState.desktopRightDock = mode;
        events.push(`dock:${mode}`);
      },
      setThemeMode: (mode) => {
        uiState.themeMode = mode;
        events.push(`theme:${mode}`);
      },
      setFontMode: (mode) => {
        uiState.fontMode = mode;
        events.push(`font:${mode}`);
      },
      setReadingWidth: (width) => {
        uiState.readingWidth = width;
        events.push(`width:${width}`);
      },
      setUiMode: (mode) => {
        uiState.uiMode = mode;
        events.push(`uiMode:${mode}`);
      },
      setSelectedCards: (ids) => {
        uiState.selectedCardIds = [...ids];
      },
      clearSelection: () => {
        uiState.selectedCardIds = [];
      },
      showToast: (message) => {
        events.push(`toast:${message}`);
      },
      undo: () => {
        if (history.length > 0) {
          future.unshift(db);
          db = history.shift()!;
          syncHistoryFlags();
          events.push('undo');
        }
      },
      redo: () => {
        if (future.length > 0) {
          history.unshift(db);
          db = future.shift()!;
          syncHistoryFlags();
          events.push('redo');
        }
      },
      focusWindow: () => {
        events.push('focus_window');
      },
      importMarkdown: (md) => {
        const count = md.split(/^#\s+/m).filter((s) => s.trim()).length;
        events.push(`importMarkdown:${count}`);
        return count;
      },
      syncWebDav: async () => {
        events.push('syncWebDav');
        return true;
      },
      getPdfTextPages: async (assetId) =>
        assetId === 'pdf_1' ? ['Page 1: Lumir MCP intro', 'Page 2: Streamable HTTP spec'] : null,
    },
  };

  return { host, events, getDb: () => db };
}

async function callTool(host: McpHost, name: string, args: Record<string, unknown> = {}) {
  const outcome = await dispatchMcpRequest(host, 'tools/call', { name, arguments: args });
  expect(outcome.ok).toBe(true);
  const res = outcome.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
  return {
    isError: Boolean(res.isError),
    data: JSON.parse(res.content[0].text),
    summary: outcome.summary,
  };
}

describe('Lumir MCP Server Tool & Resource Dispatcher', () => {
  it('lists tools, resources, and resource templates cleanly', async () => {
    const { host } = createTestHost();
    const toolsResp = await dispatchMcpRequest(host, 'tools/list', {});
    expect(toolsResp.ok).toBe(true);
    expect((toolsResp.result as { tools: unknown[] }).tools.length).toBe(MCP_TOOLS.length);

    const resResp = await dispatchMcpRequest(host, 'resources/list', {});
    expect(resResp.ok).toBe(true);
    expect((resResp.result as { resources: unknown[] }).resources.length).toBeGreaterThanOrEqual(4);

    const tplResp = await dispatchMcpRequest(host, 'resources/templates/list', {});
    expect(tplResp.ok).toBe(true);
    expect((tplResp.result as { resourceTemplates: unknown[] }).resourceTemplates.length).toBe(3);
  });

  it('creates libraries, nested folders, cards, bidirectional links, updates content/tags, searches, trashes & restores', async () => {
    const { host, getDb } = createTestHost();

    // 1. Create library
    const libRes = await callTool(host, 'lumir_manage_library', {
      action: 'create',
      title: '系统架构',
      icon: '🧠',
    });
    expect(libRes.isError).toBe(false);
    const libId = libRes.data.library.id as string;

    // 2. Create nested folder
    const rootFolder = await callTool(host, 'lumir_manage_folder', {
      action: 'create',
      libraryId: libId,
      title: '后端设计',
    });
    const folderId = rootFolder.data.folder.id as string;

    const childFolder = await callTool(host, 'lumir_manage_folder', {
      action: 'create',
      libraryId: libId,
      title: 'MCP 协议',
      parentId: folderId,
    });
    const childFolderId = childFolder.data.folder.id as string;
    expect(childFolder.data.folder.parentId).toBe(folderId);

    // 3. Create Markdown card with tags & openInUi
    const cardRes = await callTool(host, 'lumir_create_card', {
      title: 'Streamable HTTP 规范',
      markdown: '支持 POST /mcp 与 202 通知响应。',
      libraryId: libId,
      folderId: childFolderId,
      tags: ['MCP', '协议'],
      pinned: true,
      openInUi: true,
    });
    expect(cardRes.isError).toBe(false);
    const cardId = cardRes.data.card.id as string;
    expect(cardRes.data.card.pinned).toBe(true);
    expect(cardRes.data.card.tags).toEqual(expect.arrayContaining(['MCP', '协议']));
    expect(host.getUiState().editorCardId).toBe(cardId);

    // 4. Append Markdown & verify
    const updRes = await callTool(host, 'lumir_update_card', {
      cardId,
      mode: 'append',
      markdown: '## 安全机制\n仅监听 127.0.0.1 并校验 Origin。',
    });
    expect(updRes.isError).toBe(false);
    expect(updRes.data.card.markdown).toContain('安全机制');

    // 4b. Bidirectional [[Title|card:id]] link + backlink query
    const linkerRes = await callTool(host, 'lumir_create_card', {
      title: '索引卡片',
      markdown: `参考 [[Streamable HTTP 规范|card:${cardId}]]。`,
      libraryId: libId,
    });
    expect(linkerRes.isError).toBe(false);
    const backlinksRes = await callTool(host, 'lumir_get_card_backlinks', { cardId });
    expect(backlinksRes.data.backlinks.length).toBe(1);
    expect(backlinksRes.data.backlinks[0].sourceCardId).toBe(linkerRes.data.card.id);

    // 5. Search via BM25
    const searchRes = await callTool(host, 'lumir_search_cards', {
      query: 'Streamable #MCP',
    });
    expect(searchRes.isError).toBe(false);
    expect(searchRes.data.results.some((r: { id: string }) => r.id === cardId)).toBe(true);

    // 6. Read resource lumir://card/{cardId}
    const readCardRes = await dispatchMcpRequest(host, 'resources/read', { uri: `lumir://card/${cardId}` });
    expect(readCardRes.ok).toBe(true);

    // 7. Trash and restore
    const trashRes = await callTool(host, 'lumir_trash_cards', { cardIds: [cardId] });
    expect(trashRes.isError).toBe(false);
    expect((await callTool(host, 'lumir_list_cards', { triageStatus: 'trashed' })).data.total).toBe(1);

    const restoreRes = await callTool(host, 'lumir_restore_cards', { cardIds: [cardId] });
    expect(restoreRes.isError).toBe(false);
    expect((await callTool(host, 'lumir_list_cards', { libraryId: libId })).data.total).toBe(2);

    expect(checkInvariants(getDb())).toEqual([]);
  });

  it('builds whiteboards with $tempId sections/cards/edges, mind maps with nested trees, kanban todos, reads PDF text, and assembles Markdown', async () => {
    const { host, getDb } = createTestHost();
    const libId = (await callTool(host, 'lumir_manage_library', { action: 'create', title: '研发项目' })).data
      .library.id as string;

    const c1 = (
      await callTool(host, 'lumir_create_card', {
        title: '需求拆解',
        markdown: '支持外部 AI 操控 Lumir',
        libraryId: libId,
      })
    ).data.card.id as string;
    const c2 = (
      await callTool(host, 'lumir_create_card', {
        title: '架构落地',
        markdown: 'Rust HTTP + Tauri Event 桥接前端',
        libraryId: libId,
      })
    ).data.card.id as string;

    // Whiteboard with atomic batch ops & $tempId references
    const boardId = (
      await callTool(host, 'lumir_create_view', {
        libraryId: libId,
        title: 'MCP 架构白板',
        viewType: 'board',
      })
    ).data.view.id as string;

    const boardOpsRes = await callTool(host, 'lumir_board_ops', {
      viewId: boardId,
      openInUi: true,
      ops: [
        { op: 'create_section', tempId: 'sec_core', title: '核心模块', x: 40, y: 40, color: 'indigo' },
        { op: 'mount_card', tempId: 'item_req', cardId: c1, sectionId: '$sec_core', x: 60, y: 90 },
        { op: 'mount_card', tempId: 'item_arch', cardId: c2, sectionId: '$sec_core', x: 340, y: 90 },
        { op: 'add_edge', fromItemId: '$item_req', toItemId: '$item_arch', label: '驱动' },
        { op: 'tidy_section', sectionId: '$sec_core' },
      ],
    });
    expect(boardOpsRes.isError).toBe(false);
    expect(boardOpsRes.data.executed).toBe(5);
    expect(boardOpsRes.data.view.sections.length).toBe(1);
    expect(boardOpsRes.data.view.sections[0].cards.length).toBe(2);
    expect(boardOpsRes.data.view.edges.length).toBe(1);
    expect(boardOpsRes.data.view.edges[0].label).toBe('驱动');

    // Assemble whiteboard & save as new card
    const assembleRes = await callTool(host, 'lumir_assemble_view', {
      viewId: boardId,
      saveAsCard: true,
    });
    expect(assembleRes.isError).toBe(false);
    expect(assembleRes.data.createdCardId).toBeTruthy();
    expect(assembleRes.data.markdown).toContain('核心模块');

    // Mind map nested tree construction in one call
    const mmId = (
      await callTool(host, 'lumir_create_view', {
        libraryId: libId,
        title: 'MCP 思维导图',
        viewType: 'mindmap',
      })
    ).data.view.id as string;

    const mmOpsRes = await callTool(host, 'lumir_mindmap_ops', {
      viewId: mmId,
      ops: [
        { op: 'add_node', tempId: 'n_proto', title: '协议层' },
        { op: 'add_node', tempId: 'n_http', parentItemId: '$n_proto', title: 'Streamable HTTP' },
        { op: 'style_node', nodeId: '$n_http', color: 'emerald', marker: 'star' },
        { op: 'mount_card', parentItemId: '$n_http', cardId: c2 },
        { op: 'set_layout', layout: 'logic' },
      ],
    });
    expect(mmOpsRes.isError).toBe(false);
    expect(mmOpsRes.data.view.layout).toBe('logic');
    expect(mmOpsRes.data.view.nodes.length).toBe(3);

    // Kanban with todo column
    const kbId = (
      await callTool(host, 'lumir_create_view', {
        libraryId: libId,
        title: '发布看板',
        viewType: 'kanban',
        columns: ['待办', '已完成'],
        todoColumns: ['待办'],
      })
    ).data.view.id as string;

    const kbRes = await callTool(host, 'lumir_kanban_ops', {
      viewId: kbId,
      ops: [{ op: 'add_todo', columnKey: '待办', title: '补充单测' }],
    });
    expect(kbRes.isError).toBe(false);
    const todoItemId = kbRes.data.createdTodos[0].itemId as string;

    const toggleRes = await callTool(host, 'lumir_kanban_ops', {
      viewId: kbId,
      ops: [{ op: 'toggle_todo', itemId: todoItemId }],
    });
    expect(toggleRes.data.view.columns[0].doneCount).toBe(1);

    // PDF view text retrieval & keyword filter
    const pdfCreated = createView(host.getDb(), {
      libraryId: libId,
      title: 'MCP 论文.pdf',
      viewType: 'pdf',
      pdf: { assetId: 'pdf_1', fileName: 'mcp.pdf', pageCount: 2, currentPage: 1 },
    });
    host.commitDb(pdfCreated.db, false);
    const pdfRes = await callTool(host, 'lumir_get_pdf_text', {
      viewId: pdfCreated.view.id,
      query: 'Streamable',
    });
    expect(pdfRes.isError).toBe(false);
    expect(pdfRes.data.matchedCount).toBe(1);
    expect(pdfRes.data.pages[0].page).toBe(2);

    expect(checkInvariants(getDb())).toEqual([]);
  });

  it('controls live UI navigation, theme, dock, toast, focus_window, import, sync, and undo/redo', async () => {
    const { host, events } = createTestHost();

    await callTool(host, 'lumir_navigate', { target: 'inbox' });
    expect(host.getUiState().route).toEqual({ kind: 'inbox' });

    await callTool(host, 'lumir_control_ui', { action: 'set_theme', theme: 'dark' });
    await callTool(host, 'lumir_control_ui', { action: 'set_right_dock', dock: 'ai' });
    await callTool(host, 'lumir_control_ui', { action: 'toast', message: '来自 MCP 的操控' });
    await callTool(host, 'lumir_control_ui', { action: 'focus_window' });

    expect(host.getUiState().themeMode).toBe('dark');
    expect(host.getUiState().desktopRightDock).toBe('ai');
    expect(events).toContain('toast:来自 MCP 的操控');
    expect(events).toContain('focus_window');

    const impRes = await callTool(host, 'lumir_import_markdown', {
      markdown: '# 第一篇\n内容1\n\n# 第二篇\n内容2',
    });
    expect(impRes.data.importedCount).toBe(2);

    const syncRes = await callTool(host, 'lumir_sync_webdav');
    expect(syncRes.data.ok).toBe(true);

    // Undo / Redo after mutation
    await callTool(host, 'lumir_create_card', { title: '临时想法' });
    expect(host.getDb().cards.length).toBe(1);
    await callTool(host, 'lumir_control_ui', { action: 'undo' });
    expect(host.getDb().cards.length).toBe(0);
    await callTool(host, 'lumir_control_ui', { action: 'redo' });
    expect(host.getDb().cards.length).toBe(1);
  });

  it('generates valid client mcp_config.json with and without auth token', () => {
    const plain = JSON.parse(buildStreamableHttpConfigJson('http://127.0.0.1:14410/mcp', ''));
    expect(plain.mcpServers.lumir).toEqual({ url: 'http://127.0.0.1:14410/mcp' });

    const withAuth = JSON.parse(
      buildStreamableHttpConfigJson('http://127.0.0.1:14410/mcp', 'lumir_abc123'),
    );
    expect(withAuth.mcpServers.lumir).toEqual({
      url: 'http://127.0.0.1:14410/mcp',
      headers: { Authorization: 'Bearer lumir_abc123' },
    });
  });

  it('validates enum args, preserves title when markdown starts with H2, rejects dangling $tempId, and honors mount displayMode', async () => {
    const { host } = createTestHost();

    // 1. title preserved when markdown begins with ## H2
    const h2Card = await callTool(host, 'lumir_create_card', {
      title: '显式卡片主标题',
      markdown: '## 1. 小节标题\n正文内容',
    });
    expect(h2Card.isError).toBe(false);
    expect(h2Card.data.card.title).toBe('显式卡片主标题');
    expect(h2Card.data.card.markdown).toContain('# 显式卡片主标题');
    expect(h2Card.data.card.markdown).toContain('## 1. 小节标题');

    // 2. Invalid theme / font / width / uiMode / dock / widgetType rejected
    expect((await callTool(host, 'lumir_control_ui', { action: 'set_theme', theme: 'neon_pink' })).isError).toBe(true);
    expect((await callTool(host, 'lumir_control_ui', { action: 'set_font', font: 'comic_sans' })).isError).toBe(true);
    expect((await callTool(host, 'lumir_control_ui', { action: 'set_reading_width', readingWidth: 'mega' })).isError).toBe(true);
    expect((await callTool(host, 'lumir_control_ui', { action: 'set_ui_mode', uiMode: 'turbo' })).isError).toBe(true);
    expect((await callTool(host, 'lumir_control_ui', { action: 'set_right_dock', dock: 'invalid' })).isError).toBe(true);
    expect(
      (await callTool(host, 'lumir_create_interactive_card', { title: 'Bad', widgetType: 'eval_js' })).isError,
    ).toBe(true);

    // 3. Dangling $tempId rejected on board & mindmap ops, and displayMode honored on mount_card
    const libId = (await callTool(host, 'lumir_manage_library', { action: 'create', title: '校验库' })).data.library.id as string;
    const boardId = (await callTool(host, 'lumir_create_view', { libraryId: libId, title: '白板', viewType: 'board' })).data.view.id as string;
    const mmId = (await callTool(host, 'lumir_create_view', { libraryId: libId, title: '导图', viewType: 'mindmap' })).data.view.id as string;

    const badBoard = await callTool(host, 'lumir_board_ops', {
      viewId: boardId,
      ops: [{ op: 'mount_card', cardId: h2Card.data.card.id, sectionId: '$ghost' }],
    });
    expect(badBoard.isError).toBe(true);

    const badMm = await callTool(host, 'lumir_mindmap_ops', {
      viewId: mmId,
      ops: [{ op: 'add_node', parentItemId: '$ghost', title: '孤立节点' }],
    });
    expect(badMm.isError).toBe(true);

    const okBoard = await callTool(host, 'lumir_board_ops', {
      viewId: boardId,
      ops: [{ op: 'mount_card', cardId: h2Card.data.card.id, displayMode: 'full', x: 60, y: 60 }],
    });
    expect(okBoard.isError).toBe(false);
    expect(okBoard.data.view.ungroupedCards[0].displayMode).toBe('full');
  });
});
