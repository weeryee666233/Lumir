import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { sanitizeAiPrefsForExport } from '@lumir/core/domain/migrate';
import { selectCards } from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID, type AiPrefs } from '@lumir/core/domain/types';
import type { TableDraft } from '@lumir/core/ai/types';
import { craftLocally } from '@lumir/core/ai/mock';
import { craftWithDeepSeek, parseInteractivePayload, parseTablePayload } from '@lumir/core/ai/deepseek';
import {
  BUILTIN_AI_PROMPTS,
  addCustomAiPrompt,
  applyAiProposalToDb,
  callProviderChat,
  createEmptyThread,
  deleteChatThread,
  deleteCustomAiPrompt,
  deriveThreadTitle,
  describeCardForPrompt,
  filterAiPrompts,
  inspectViewDetails,
  isProviderModeConfigured,
  loadChatThreads,
  loadCustomAiPrompts,
  mergeAiPrefsWithProfiles,
  renameChatThread,
  resolveMentionedCards,
  resolveProviderEndpoint,
  runCompanionTurn,
  runCraftsman,
  runInlineAi,
  saveChatThreads,
  saveCustomAiPrompts,
  searchWorkspaceCards,
  setChatThreadArchived,
  upsertChatThread,
  type AiWorkspaceContext,
} from '@lumir/core/ai';
import { generateFlashcardsFromCard, generateFlashcardsLocally } from '@lumir/core/extensions/flashcards/flashcardGen';
import { DEFAULT_MINDMAP_STYLE, type ViewNodeItem } from '@lumir/core/domain/types';
import { layoutMindmap } from '@lumir/core/domain/layout';
import { createLibrary, createView, emptyDb, importMindmapOutline } from '@lumir/core/domain/ops';
import { selectRootViewNode } from '@lumir/core/domain/selectors';
import { importMarkdownVaultFiles, parseYamlFrontmatter } from '@lumir/core/lib/markdownImport';
import { renderMermaidSvg } from '@lumir/core/lib/mermaidRender';
import { buildMindmapOpml, buildMindmapSvg } from '@/lib/mindmapExport';
import {
  buildClippedNoteMarkdown,
  extractArticleFromHtml,
  fetchWebClipUrl,
  parsePastedClipContent,
  summarizeClippedArticle,
  validateClipUrl,
} from '@/extensions/web-clipper/webClipper';
import { isViewCardItem, isViewNodeItem, isViewSectionItem, viewColumns, isTodoColumn } from '@lumir/core/domain/types';

const NOW = new Date('2026-11-16T10:00:00');
const LOCAL: AiPrefs = { mode: 'local', apiKey: '', model: 'deepseek-chat' };

function selectedCards() {
  const db = buildSeedDb(NOW);
  return selectCards(db, ['crd_1', 'crd_2', 'crd_hist_15a']);
}

describe('本地工匠引擎', () => {
  it('对比表：产出 note 卡草稿（TableDraft），每张源卡一行，末尾多一条综合判断，血统完整', () => {
    const cards = selectedCards();
    const result = craftLocally({ prompt: '对比这几张卡的核心结论', cards, output: 'table', settings: LOCAL });
    expect(result.cardType).toBe('note');
    if (result.cardType !== 'note') return;
    const payload: TableDraft = result.payload;
    expect(payload.columns).toHaveLength(2);
    expect(payload.rows).toHaveLength(cards.length + 1);
    expect(payload.rows.at(-1)?.[0]).toBe('综合判断');
    expect(payload.title).toContain('对比');
    expect(result.meta.sourceCardIds).toEqual(cards.map((card) => card.id));
    expect(result.meta.model).toBe('local-craftsman');
    expect(result.meta.prompt).toBe('对比这几张卡的核心结论');
  });

  it('交互卡：同样的输入得到同样的分数（确定性），2–8 项', () => {
    const cards = selectedCards();
    const first = craftLocally({ prompt: '生成权重评估器', cards, output: 'interactive', settings: LOCAL });
    const second = craftLocally({ prompt: '生成权重评估器', cards, output: 'interactive', settings: LOCAL });
    expect(first.cardType).toBe('interactive');
    if (first.cardType !== 'interactive' || second.cardType !== 'interactive') return;

    const items = first.payload.customConfig?.items ?? [];
    expect(items.length).toBe(cards.length);
    expect(items).toEqual(second.payload.customConfig?.items);
    for (const item of items) {
      expect(item.scoreA).toBeGreaterThanOrEqual(0);
      expect(item.scoreA).toBeLessThanOrEqual(100);
      expect(item.name.length).toBeGreaterThan(0);
    }
    expect(first.payload.state.weightA).toBe(60);
  });

  it('空选时抛错（不会生成一张空卡）', async () => {
    await expect(
      runCraftsman({ prompt: '', cards: [], output: 'table', settings: LOCAL }),
    ).rejects.toThrow(/框选/);
  });
});

describe('卡片压成提示行', () => {
  it('note 卡走「文档」投影（标签 + 正文），交互卡走「交互卡」', () => {
    const db = buildSeedDb(NOW);
    const note = db.cards.find((card) => card.id === 'crd_1');
    const interactive = db.cards.find((card) => card.id === 'crd_3');
    expect(note?.cardType).toBe('note');
    expect(interactive?.cardType).toBe('interactive');
    if (!note || !interactive) return;

    const noteLine = describeCardForPrompt(note);
    expect(noteLine.startsWith('[文档] ')).toBe(true);
    expect(noteLine).toContain('KV Cache');
    expect(noteLine).not.toContain('[交互卡]');

    const widgetLine = describeCardForPrompt(interactive);
    expect(widgetLine.startsWith('[交互卡] ')).toBe(true);
    expect(widgetLine).toContain('LLM 显存与并发测算器');
    expect(widgetLine).not.toContain('[文档]');
  });
});

describe('DeepSeek 输出校验（模型输出不可信）', () => {
  it('表格：短行补齐、长行截断、非法结构报错', () => {
    const payload: TableDraft = parseTablePayload(
      {
        title: '模型给的标题',
        columns: ['维度', '结论'],
        rows: [['A'], ['B', 'x', '多余']],
      },
      '兜底标题',
    );
    expect(payload.title).toBe('模型给的标题');
    expect(payload.columns).toEqual(['维度', '结论']);
    expect(payload.rows[0]).toEqual(['A', '—']);
    expect(payload.rows[1]).toEqual(['B', 'x']);

    expect(() => parseTablePayload({ columns: [], rows: [] }, 't')).toThrow();
    expect(() => parseTablePayload({ columns: ['a', 'b'], rows: [] }, 't')).toThrow();
    expect(() => parseTablePayload({ columns: ['a', 'b'], rows: ['bad-row'] }, 't')).toThrow(/非数组行/);
    expect(() => parseTablePayload(null, 't')).toThrow();
  });

  it('交互：分数钳制到 0–100、缺省名兜底、少于 2 项报错', () => {
    const payload = parseInteractivePayload(
      { title: '评估', items: [{ name: 'A', scoreA: 180, scoreB: -20 }, { scoreA: 50, scoreB: 60 }] },
      '兜底',
    );
    expect(payload.customConfig?.items).toEqual([
      { name: 'A', scoreA: 100, scoreB: 0 },
      { name: '方案 2', scoreA: 50, scoreB: 60 },
    ]);
    expect(() => parseInteractivePayload({ items: [{ name: 'A' }] }, 't')).toThrow();
  });

  it('成功调用：对比表结果 cardType 为 note，并带 deepseek 血统', async () => {
    const cards = selectedCards();
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({ title: '深度对比', columns: ['A', 'B'], rows: [['1', '2']] }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;

    const result = await craftWithDeepSeek(
      { prompt: '对比', cards, output: 'table', settings: { ...LOCAL, mode: 'deepseek', apiKey: 'sk-test' } },
      { apiKey: 'sk-test', model: 'deepseek-chat', fetchImpl: fakeFetch },
    );
    expect(result.cardType).toBe('note');
    expect(result.meta.model).toBe('deepseek:deepseek-chat');
    if (result.cardType === 'note') {
      expect(result.payload.title).toBe('深度对比');
      expect(result.payload.columns).toEqual(['A', 'B']);
      expect(result.payload.rows).toEqual([['1', '2']]);
    }
  });

  it('非 2xx 与非法 JSON 都会抛错（由上层回落）', async () => {
    const failing = (async () => new Response('{"error":{"message":"quota"}}', { status: 402 })) as unknown as typeof fetch;
    await expect(
      craftWithDeepSeek(
        { prompt: 'x', cards: selectedCards(), output: 'table', settings: LOCAL },
        { apiKey: 'k', model: 'deepseek-chat', fetchImpl: failing },
      ),
    ).rejects.toThrow(/DeepSeek 返回错误/);

    const badJson = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'not json' } }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(
      craftWithDeepSeek(
        { prompt: 'x', cards: selectedCards(), output: 'table', settings: LOCAL },
        { apiKey: 'k', model: 'deepseek-chat', fetchImpl: badJson },
      ),
    ).rejects.toThrow(/JSON/);
  });
});

describe('执行器路由', () => {
  it('DeepSeek 网络失败 → 自动回落到本地引擎，并给出 warning', async () => {
    const failing = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;

    const result = await runCraftsman(
      {
        prompt: '对比',
        cards: selectedCards(),
        output: 'interactive',
        settings: { mode: 'deepseek', apiKey: 'sk-x', model: 'deepseek-chat' },
      },
      { fetchImpl: failing },
    );
    expect(result.cardType).toBe('interactive');
    expect(result.meta.model).toBe('local-craftsman');
    expect(result.warning).toMatch(/回落/);
  });

  it('没有 key 时即使选了 DeepSeek 也走本地', async () => {
    const result = await runCraftsman({
      prompt: '',
      cards: selectedCards(),
      output: 'table',
      settings: { mode: 'deepseek', apiKey: '   ', model: 'deepseek-chat' },
    });
    expect(result.cardType).toBe('note');
    expect(result.meta.model).toBe('local-craftsman');
    expect(result.warning).toBeUndefined();
  });
});

describe('多接口协议（OpenAI / Claude / DeepSeek）', () => {
  it('resolveProviderEndpoint 自动规整各类 Base URL 格式', () => {
    expect(resolveProviderEndpoint('openai', '')).toBe('https://api.openai.com/v1/chat/completions');
    expect(resolveProviderEndpoint('openai', 'https://proxy.example.com')).toBe(
      'https://proxy.example.com/v1/chat/completions',
    );
    expect(resolveProviderEndpoint('openai', 'https://proxy.example.com/v1/')).toBe(
      'https://proxy.example.com/v1/chat/completions',
    );
    expect(resolveProviderEndpoint('openai', 'https://proxy.example.com/v1/chat/completions')).toBe(
      'https://proxy.example.com/v1/chat/completions',
    );
    expect(resolveProviderEndpoint('claude', '')).toBe('https://api.anthropic.com/v1/messages');
    expect(resolveProviderEndpoint('claude', 'https://relay.example.com')).toBe(
      'https://relay.example.com/v1/messages',
    );
    expect(resolveProviderEndpoint('deepseek', '')).toBe('https://api.deepseek.com/v1/chat/completions');
  });

  it('Claude Messages API 正确发送 headers 并解析 text 与 tool_use', async () => {
    let seenUrl = '';
    let seenHeaders: Record<string, string> = {};
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response(
        JSON.stringify({
          content: [
            { type: 'text', text: '我来帮你查一下。' },
            { type: 'tool_use', id: 'tu_1', name: 'search_cards', input: { query: '显存' } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await callProviderChat({
      settings: { mode: 'claude', apiKey: 'sk-ant-test', model: 'claude-sonnet-4-20250514' },
      messages: [
        { role: 'system', content: '你是晶体' },
        { role: 'user', content: '查显存' },
      ],
      fetchImpl: fakeFetch,
    });

    expect(seenUrl).toBe('https://api.anthropic.com/v1/messages');
    expect(seenHeaders['x-api-key']).toBe('sk-ant-test');
    expect(seenHeaders['anthropic-version']).toBe('2023-06-01');
    expect(res.content).toBe('我来帮你查一下。');
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0].name).toBe('search_cards');
    expect(JSON.parse(res.toolCalls[0].argumentsJson)).toEqual({ query: '显存' });
  });
});

describe('晶体对话（记 · 理 · 找）与原子提案落盘', () => {
  function defaultContext(db = buildSeedDb(NOW)): AiWorkspaceContext {
    return {
      activeTab: 'cards',
      currentLibraryId: UNCATEGORIZED_LIB_ID,
      currentFolderId: null,
      currentViewId: null,
      selectedCardIds: [],
      openEditorCardId: null,
    };
  }

  it('本地中文混合检索能按关键词命中相关卡片', () => {
    const db = buildSeedDb(NOW);
    const hits = searchWorkspaceCards(db, '显存', {
      scope: 'all',
      context: defaultContext(db),
      limit: 5,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.title.includes('显存') || h.snippet.includes('显存'))).toBe(true);
  });

  it('聊着记：拆解多条想法为 create_cards 提案，原子落盘后满足全部不变量', async () => {
    const db = buildSeedDb(NOW);
    const beforeCount = db.cards.length;
    const res = await runCompanionTurn({
      db,
      context: defaultContext(db),
      scope: 'all',
      history: [],
      userText: '帮我记下来：1. 升级安卓打包工具链到 JDK21\n2. 调研本地混合检索排序权重',
      settings: LOCAL,
    });

    expect(res.proposals).toHaveLength(1);
    const proposal = res.proposals[0];
    expect(proposal.kind).toBe('create_cards');
    if (proposal.kind !== 'create_cards') return;
    expect(proposal.cards.length).toBe(2);

    const applied = applyAiProposalToDb(db, proposal, {
      defaultLibraryId: UNCATEGORIZED_LIB_ID,
    });
    expect(applied.changed).toBe(true);
    expect(applied.createdCardIds).toHaveLength(2);
    expect(applied.db.cards.length).toBe(beforeCount + 2);
    expect(checkInvariants(applied.db)).toEqual([]);
  });

  it('聊着理：未归类收集箱生成 organize_cards 提案，落盘后卡片归入目标主库且不变量全绿', async () => {
    const db = buildSeedDb(NOW);
    const res = await runCompanionTurn({
      db,
      context: defaultContext(db),
      scope: 'all',
      history: [],
      userText: '帮我整理未归类收集箱里的卡片',
      settings: LOCAL,
    });

    expect(res.proposals).toHaveLength(1);
    const proposal = res.proposals[0];
    expect(proposal.kind).toBe('organize_cards');
    if (proposal.kind !== 'organize_cards') return;
    expect(proposal.moves.length).toBeGreaterThan(0);

    const applied = applyAiProposalToDb(db, proposal, {
      defaultLibraryId: UNCATEGORIZED_LIB_ID,
    });
    expect(applied.changed).toBe(true);
    expect(checkInvariants(applied.db)).toEqual([]);
  });

  it('远程 OpenAI 多轮 Tool Calling：检索 + 生成提案卡 + 溯源引用', async () => {
    const db = buildSeedDb(NOW);
    let callCount = 0;
    const fakeFetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'search_cards', arguments: JSON.stringify({ query: 'KV Cache' }) },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '你的笔记指出 KV Cache 是推理显存大头 [[card:crd_1]]。',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await runCompanionTurn({
      db,
      context: defaultContext(db),
      scope: 'all',
      history: [],
      userText: 'KV Cache 显存占用怎么算？',
      settings: { mode: 'openai', apiKey: 'sk-oai-test', model: 'gpt-4o-mini' },
      fetchImpl: fakeFetch,
    });

    expect(callCount).toBe(2);
    expect(res.model).toBe('openai:gpt-4o-mini');
    expect(res.retrievedCards.length).toBeGreaterThan(0);
    expect(res.content).toContain('[[card:crd_1]]');
  });

  it('视图编排提案（白板分区 + 连线）原子落盘满足全部不变量', () => {
    const db = buildSeedDb(NOW);
    const board = db.views.find((v) => v.viewType === 'board');
    expect(board).toBeDefined();
    if (!board) return;
    const sampleCards = db.cards.filter((c) => c.triageStatus !== 'trashed').slice(0, 2);

    const applied = applyAiProposalToDb(
      db,
      {
        id: 'prop_view_1',
        kind: 'organize_view',
        title: '白板聚类测试',
        summary: '新建分区并连线',
        viewId: board.id,
        sections: [{ title: 'AI 聚类分区', color: 'indigo', cardIds: sampleCards.map((c) => c.id) }],
        edges: [{ fromCardId: sampleCards[0].id, toCardId: sampleCards[1].id, label: '关联' }],
      },
      { defaultLibraryId: board.libraryId },
    );

    expect(applied.changed).toBe(true);
    expect(checkInvariants(applied.db)).toEqual([]);
    // 确认卡片确实被归入新建的分区（修复了之前 parentItemId/sectionId 传错的 bug）
    const createdSection = applied.db.viewItems.find(
      (i) => i.viewId === board.id && isViewSectionItem(i) && i.title === 'AI 聚类分区',
    );
    expect(createdSection).toBeDefined();
    const cardsInSection = applied.db.viewItems.filter(
      (i) => i.viewId === board.id && isViewCardItem(i) && i.parentItemId === createdSection?.id,
    );
    expect(cardsInSection.length).toBe(2);
  });

  it('空间结构提案（新建主库 + 文件夹 + 带待办列的看板 + 视图互转）落盘满足全部不变量', () => {
    const db = buildSeedDb(NOW);
    const board = db.views.find((v) => v.viewType === 'board');
    expect(board).toBeDefined();
    if (!board) return;

    const applied = applyAiProposalToDb(
      db,
      {
        id: 'prop_ws_1',
        kind: 'workspace_ops',
        title: '创建阅读空间',
        summary: '建主库、文件夹与自定义看板',
        ops: [
          {
            id: 'op_1',
            op: 'create_library',
            title: '阅读笔记',
            icon: '📖',
            folders: ['书摘', '长评'],
          },
          {
            id: 'op_2',
            op: 'create_folder',
            libraryTitle: '阅读笔记',
            title: '待读书单',
          },
          {
            id: 'op_3',
            op: 'create_view',
            libraryTitle: '阅读笔记',
            title: '阅读进度看板',
            viewType: 'kanban',
            columns: ['想读', '在读', '已读'],
            todoColumns: ['想读'],
          },
          {
            id: 'op_4',
            op: 'board_to_mindmap',
            viewId: board.id,
          },
        ],
      },
      { defaultLibraryId: UNCATEGORIZED_LIB_ID },
    );

    expect(applied.changed).toBe(true);
    expect(applied.createdLibraryIds).toHaveLength(1);
    expect(applied.createdViewIds.length).toBeGreaterThanOrEqual(2);
    expect(checkInvariants(applied.db)).toEqual([]);

    const newLib = applied.db.libraries.find((l) => l.title === '阅读笔记');
    expect(newLib).toBeDefined();
    expect(newLib?.folders?.map((f) => f.title)).toEqual(['书摘', '长评', '待读书单']);
    const kanban = applied.db.views.find((v) => v.title === '阅读进度看板');
    expect(kanban?.viewType).toBe('kanban');
    expect(kanban ? viewColumns(kanban) : []).toEqual(['想读', '在读', '已读']);
    expect(kanban ? isTodoColumn(kanban, '想读') : false).toBe(true);
  });

  it('卡片挂载与移出提案（mount_cards）支持白板分区、导图分支与看板列且满足不变量', () => {
    const db = buildSeedDb(NOW);
    const board = db.views.find((v) => v.viewType === 'board')!;
    const mindmap = db.views.find((v) => v.viewType === 'mindmap')!;
    const kanban = db.views.find((v) => v.viewType === 'kanban')!;
    const inboxCard = db.cards.find((c) => c.libraryId === UNCATEGORIZED_LIB_ID && c.triageStatus !== 'trashed')!;

    const mounted = applyAiProposalToDb(
      db,
      {
        id: 'prop_mnt_1',
        kind: 'mount_cards',
        title: '批量挂载测试卡片',
        summary: '挂载到三种视图',
        mounts: [
          { id: 'm1', action: 'mount', cardId: inboxCard.id, viewId: board.id, sectionTitle: '灵感区' },
          { id: 'm2', action: 'mount', cardId: inboxCard.id, viewId: mindmap.id, branchTitle: '新分支A' },
          { id: 'm3', action: 'mount', cardId: inboxCard.id, viewId: kanban.id, columnKey: 'AI验收列' },
        ],
      },
      { defaultLibraryId: board.libraryId },
    );

    expect(mounted.changed).toBe(true);
    expect(checkInvariants(mounted.db)).toEqual([]);
    expect(mounted.db.viewItems.some((i) => i.viewId === board.id && isViewCardItem(i) && i.cardId === inboxCard.id)).toBe(true);
    expect(mounted.db.viewItems.some((i) => i.viewId === mindmap.id && isViewCardItem(i) && i.cardId === inboxCard.id)).toBe(true);
    expect(mounted.db.viewItems.some((i) => i.viewId === kanban.id && isViewCardItem(i) && i.cardId === inboxCard.id && i.columnKey === 'AI验收列')).toBe(true);

    // 移出视图：卡片本体仍保留
    const unmounted = applyAiProposalToDb(
      mounted.db,
      {
        id: 'prop_mnt_2',
        kind: 'mount_cards',
        title: '移出看板',
        summary: '从看板移出',
        mounts: [{ id: 'm4', action: 'unmount', cardId: inboxCard.id, viewId: kanban.id }],
      },
      { defaultLibraryId: board.libraryId },
    );
    expect(unmounted.changed).toBe(true);
    expect(checkInvariants(unmounted.db)).toEqual([]);
    expect(unmounted.db.cards.some((c) => c.id === inboxCard.id)).toBe(true);
    expect(unmounted.db.viewItems.some((i) => i.viewId === kanban.id && isViewCardItem(i) && i.cardId === inboxCard.id)).toBe(false);
  });

  it('看板与导图高级视图编排（增删改列、待办列、多级分支）落盘满足不变量', () => {
    const db = buildSeedDb(NOW);
    const kanban = db.views.find((v) => v.viewType === 'kanban')!;
    const mindmap = db.views.find((v) => v.viewType === 'mindmap')!;
    const card = db.cards.find((c) => c.triageStatus !== 'trashed')!;

    const kRes = applyAiProposalToDb(
      db,
      {
        id: 'prop_kv_1',
        kind: 'organize_view',
        title: '升级看板结构',
        summary: '加待办列、加待办项并移动卡片',
        viewId: kanban.id,
        addColumns: [{ title: '本周待办', isTodo: true }],
        kanbanMoves: [{ cardId: card.id, columnKey: '本周待办', markDone: true }],
        addTodos: [{ columnKey: '本周待办', title: '完成压测报告' }],
      },
      { defaultLibraryId: kanban.libraryId },
    );
    expect(kRes.changed).toBe(true);
    expect(kRes.createdCardIds).toHaveLength(1);
    expect(checkInvariants(kRes.db)).toEqual([]);

    // 删除刚设为待办列的列（确保 columnMeta 与 doneAt 一并清理，不变量全绿）
    const kRemove = applyAiProposalToDb(
      kRes.db,
      {
        id: 'prop_kv_2',
        kind: 'organize_view',
        title: '清理临时列',
        summary: '移除本周待办列',
        viewId: kanban.id,
        removeColumns: ['本周待办'],
      },
      { defaultLibraryId: kanban.libraryId },
    );
    expect(kRemove.changed).toBe(true);
    expect(checkInvariants(kRemove.db)).toEqual([]);

    // 导图多级分支
    const mRes = applyAiProposalToDb(
      db,
      {
        id: 'prop_mm_1',
        kind: 'organize_view',
        title: '构建两级分支',
        summary: '一级分支 + 二级子分支',
        viewId: mindmap.id,
        branches: [
          { title: '一级主题', cardIds: [] },
          { title: '二级子主题', parentBranchTitle: '一级主题', cardIds: [card.id] },
        ],
      },
      { defaultLibraryId: mindmap.libraryId },
    );
    expect(mRes.changed).toBe(true);
    expect(checkInvariants(mRes.db)).toEqual([]);
    const level1 = mRes.db.viewItems.find((i) => i.viewId === mindmap.id && isViewNodeItem(i) && i.title === '一级主题');
    const level2 = mRes.db.viewItems.find((i) => i.viewId === mindmap.id && isViewNodeItem(i) && i.title === '二级子主题');
    expect(level1).toBeDefined();
    expect(level2 && isViewNodeItem(level2) ? level2.parentItemId : null).toBe(level1?.id);
  });

  it('卡片增强提案（update_cards：置顶 + 标签 + 追加内容）落盘满足不变量', () => {
    const db = buildSeedDb(NOW);
    const note = db.cards.find((c) => c.cardType === 'note' && c.triageStatus !== 'trashed')!;
    const applied = applyAiProposalToDb(
      db,
      {
        id: 'prop_upd_1',
        kind: 'update_cards',
        title: '置顶并补充标签',
        summary: '非破坏追加',
        updates: [
          {
            id: 'u1',
            cardId: note.id,
            pinned: true,
            addTags: ['重点复盘'],
            appendMarkdown: '- 补充结论：保持本地优先',
          },
        ],
      },
      { defaultLibraryId: note.libraryId },
    );
    expect(applied.changed).toBe(true);
    expect(checkInvariants(applied.db)).toEqual([]);
    const updated = applied.db.cards.find((c) => c.id === note.id);
    expect(updated?.pinnedAt).toBeGreaterThan(0);
    expect(updated?.cardType === 'note' ? updated.payload.text : '').toContain('#重点复盘');
  });

  it('本地引擎支持新建主库、新建文件夹、新建看板与查看视图详情', async () => {
    const db = buildSeedDb(NOW);
    const libTurn = await runCompanionTurn({
      db,
      context: defaultContext(db),
      scope: 'all',
      history: [],
      userText: '帮我新建一个主库「项目复盘」',
      settings: LOCAL,
    });
    expect(libTurn.proposals).toHaveLength(1);
    expect(libTurn.proposals[0].kind).toBe('workspace_ops');

    const folderTurn = await runCompanionTurn({
      db,
      context: defaultContext(db),
      scope: 'all',
      history: [],
      userText: '新建文件夹「灵感归档」',
      settings: LOCAL,
    });
    expect(folderTurn.proposals).toHaveLength(1);
    expect(folderTurn.proposals[0].kind).toBe('workspace_ops');

    const view = db.views.find((v) => v.viewType === 'board')!;
    const detail = inspectViewDetails(db, view.id);
    expect(detail?.viewType).toBe('board');
    expect(detail?.viewId).toBe(view.id);
  });

  it('远程多轮 Tool Calling：支持 inspect_view + propose_workspace_ops + propose_mount_cards', async () => {
    const db = buildSeedDb(NOW);
    const board = db.views.find((v) => v.viewType === 'board')!;
    const card = db.cards.find((c) => c.triageStatus !== 'trashed')!;
    let round = 0;
    const fakeFetch = (async () => {
      round += 1;
      if (round === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'c1',
                      type: 'function',
                      function: { name: 'inspect_view', arguments: JSON.stringify({ viewId: board.id }) },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (round === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'c2',
                      type: 'function',
                      function: {
                        name: 'propose_mount_cards',
                        arguments: JSON.stringify({
                          title: '挂载卡片到白板',
                          mounts: [{ cardId: card.id, viewId: board.id, sectionTitle: '重点区' }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '已查看白板结构并准备好挂载提案。' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await runCompanionTurn({
      db,
      context: defaultContext(db),
      scope: 'all',
      history: [],
      userText: '帮我把这张卡片挂到白板的重点区',
      settings: { mode: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' },
      fetchImpl: fakeFetch,
    });
    expect(round).toBe(3);
    expect(res.proposals).toHaveLength(1);
    expect(res.proposals[0].kind).toBe('mount_cards');
  });
});

describe('AI 聊天记录本地持久化（history.ts）', () => {
  function createMemoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (key) => map.get(key) ?? null,
      key: (idx) => Array.from(map.keys())[idx] ?? null,
      removeItem: (key) => {
        map.delete(key);
      },
      setItem: (key, val) => {
        map.set(key, val);
      },
    };
  }

  it('支持保存、读取、重命名、删除多条会话，并保留提案应用状态与剥离 streaming', () => {
    const storage = createMemoryStorage();
    const t1 = createEmptyThread('all');
    t1.messages = [
      { id: 'u1', role: 'user', content: '帮我建一个阅读库并整理卡片', createdAt: 1000 },
      { id: 'a1', role: 'assistant', content: '已生成提案', createdAt: 1100, streaming: true },
    ];
    t1.title = deriveThreadTitle(t1.messages);
    t1.appliedProposals = { p1: { summary: '已完成 1 项工作台操作', affectedLibraryId: 'lib_1' } };

    let list = upsertChatThread([], t1);
    saveChatThreads(list, storage);

    const loaded = loadChatThreads(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].title).toBe('帮我建一个阅读库并整理卡片');
    // streaming 消息会被过滤，保留已完成的用户消息
    expect(loaded[0].messages).toHaveLength(1);
    expect(loaded[0].appliedProposals.p1?.affectedLibraryId).toBe('lib_1');

    list = renameChatThread(loaded, t1.id, '阅读库整理记录');
    saveChatThreads(list, storage);
    expect(loadChatThreads(storage)[0].title).toBe('阅读库整理记录');

    list = setChatThreadArchived(list, t1.id, true);
    saveChatThreads(list, storage);
    expect(loadChatThreads(storage)[0].archived).toBe(true);

    list = setChatThreadArchived(list, t1.id, false);
    saveChatThreads(list, storage);
    expect(loadChatThreads(storage)[0].archived).toBeUndefined();

    list = deleteChatThread(list, t1.id);
    saveChatThreads(list, storage);
    expect(loadChatThreads(storage)).toHaveLength(0);
  });
});

describe('AI 标签治理、编辑伴随与每日复盘', () => {
  it('tag_ops 提案支持全局重命名/合并与删除，update_cards 支持无损移除标签且满足不变量', () => {
    const db = buildSeedDb(NOW);
    const taggedCard = db.cards.find((c) => c.cardType === 'note' && c.payload.text.includes('#上手'));
    expect(taggedCard).toBeDefined();
    if (!taggedCard) return;

    const renamed = applyAiProposalToDb(
      db,
      {
        id: 'prop_tag_1',
        kind: 'tag_ops',
        title: '统一标签命名',
        summary: '将 #上手 改为 #入门指南',
        ops: [{ id: 'top_1', op: 'rename_tag', fromTag: '上手', toTag: '入门指南' }],
      },
      { defaultLibraryId: UNCATEGORIZED_LIB_ID },
    );
    expect(renamed.changed).toBe(true);
    expect(checkInvariants(renamed.db)).toEqual([]);
    const afterRename = renamed.db.cards.find((c) => c.id === taggedCard.id)!;
    expect(afterRename.cardType === 'note' ? afterRename.payload.text : '').toContain('#入门指南');
    expect(afterRename.cardType === 'note' ? afterRename.payload.text : '').not.toContain('#上手');

    const updated = applyAiProposalToDb(
      renamed.db,
      {
        id: 'prop_upd_rem',
        kind: 'update_cards',
        title: '替换标签',
        summary: '移除旧标签并补新标签',
        updates: [{ id: 'u_rem', cardId: taggedCard.id, removeTags: ['入门指南'], addTags: ['核心教程'] }],
      },
      { defaultLibraryId: UNCATEGORIZED_LIB_ID },
    );
    expect(updated.changed).toBe(true);
    expect(checkInvariants(updated.db)).toEqual([]);
    const afterUpdate = updated.db.cards.find((c) => c.id === taggedCard.id)!;
    expect(afterUpdate.cardType === 'note' ? afterUpdate.payload.text : '').toContain('#核心教程');
    expect(afterUpdate.cardType === 'note' ? afterUpdate.payload.text : '').not.toContain('#入门指南');
  });

  it('本地引擎支持 current 编辑卡片伴随写、标签整理提案与每日复盘', async () => {
    const db = buildSeedDb(NOW);
    const openNote = db.cards.find((c) => c.cardType === 'note' && c.triageStatus !== 'trashed')!;
    const editorCtx: AiWorkspaceContext = {
      activeTab: 'cards',
      currentLibraryId: openNote.libraryId,
      currentFolderId: null,
      currentViewId: null,
      selectedCardIds: [],
      openEditorCardId: openNote.id,
    };

    const summaryTurn = await runCompanionTurn({
      db,
      context: editorCtx,
      scope: 'current',
      history: [],
      userText: '帮我提炼当前这篇卡片的核心要点',
      settings: LOCAL,
    });
    expect(summaryTurn.proposals).toHaveLength(1);
    expect(summaryTurn.proposals[0].kind).toBe('update_cards');

    const tagTurn = await runCompanionTurn({
      db,
      context: editorCtx,
      scope: 'all',
      history: [],
      userText: '把 #上手 改为 #新手入门',
      settings: LOCAL,
    });
    expect(tagTurn.proposals).toHaveLength(1);
    expect(tagTurn.proposals[0].kind).toBe('tag_ops');

    const reviewTurn = await runCompanionTurn({
      db,
      context: editorCtx,
      scope: 'all',
      history: [],
      userText: '帮我复盘 2026-11-16 这天记录的卡片',
      settings: LOCAL,
    });
    expect(reviewTurn.content).toContain('2026-11-16');
  });
});

describe('Notion 风格 AI 进阶能力（多提供方独立配置 / 内联写作 / @引用 / /指令 / 步骤轨迹）', () => {
  function createMemoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (key) => map.get(key) ?? null,
      key: (idx) => Array.from(map.keys())[idx] ?? null,
      removeItem: (key) => {
        map.delete(key);
      },
      setItem: (key, val) => {
        map.set(key, val);
      },
    };
  }

  it('多提供方独立凭据缓存：切换 OpenAI / Claude / DeepSeek 不丢 Key，导出备份全量脱敏', () => {
    let prefs: AiPrefs = { mode: 'openai', apiKey: 'sk-openai-1', model: 'gpt-4o', baseUrl: '' };
    prefs = mergeAiPrefsWithProfiles(prefs, { mode: 'claude' });
    expect(prefs.mode).toBe('claude');
    expect(prefs.apiKey).toBe('');
    expect(prefs.model).toBe('claude-sonnet-4-20250514');
    expect(isProviderModeConfigured(prefs, 'openai')).toBe(true);
    expect(isProviderModeConfigured(prefs, 'claude')).toBe(false);

    prefs = mergeAiPrefsWithProfiles(prefs, { apiKey: 'sk-ant-2', model: 'claude-3-5-haiku-20241022' });
    expect(isProviderModeConfigured(prefs, 'claude')).toBe(true);

    // 切回 OpenAI：自动恢复之前填好的 Key 与模型
    prefs = mergeAiPrefsWithProfiles(prefs, { mode: 'openai' });
    expect(prefs.apiKey).toBe('sk-openai-1');
    expect(prefs.model).toBe('gpt-4o');

    // 导出脱敏：顶层和所有 profile 里的 apiKey 都必须清空
    const sanitized = sanitizeAiPrefsForExport(prefs);
    expect(sanitized?.apiKey).toBe('');
    expect(sanitized?.profiles?.openai?.apiKey).toBe('');
    expect(sanitized?.profiles?.claude?.apiKey).toBe('');
  });

  it('文档内联 AI（runInlineAi）：离线支持总结/待办/大纲，远程支持流式与 Refine 微调及异常回落', async () => {
    const localSummary = await runInlineAi({
      mode: 'document',
      action: 'summarize',
      docTitle: '产品发布清单',
      docMarkdown: '本周五发布新版。\n需要确认支付回调测试。\n准备更新日志并通知核心用户。',
      settings: LOCAL,
    });
    expect(localSummary.model).toBe('local-crystal');
    expect(localSummary.content).toContain('核心摘要');

    const localTodos = await runInlineAi({
      mode: 'selection',
      action: 'action_items',
      docTitle: '产品发布清单',
      docMarkdown: '',
      selectedText: '需要确认支付回调测试；准备更新日志；联系设计师核对图标',
      settings: LOCAL,
    });
    expect(localTodos.content).toContain('- [ ]');

    // 远程流式 + customInstructions + Refine 多轮微调
    let capturedBody = '';
    const chunks: string[] = [];
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      const sse = [
        'data: {"choices":[{"delta":{"content":"精简后的"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"最终版本。"}}]}\n\n',
        'data: [DONE]\n\n',
      ].join('');
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    }) as unknown as typeof fetch;

    const remoteRes = await runInlineAi({
      mode: 'selection',
      action: 'improve',
      docTitle: '周报',
      docMarkdown: '原正文',
      selectedText: '这是原始的一段长文字',
      previousOutput: '第一版改写结果',
      customPrompt: '再精简一半',
      settings: {
        mode: 'openai',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        customInstructions: '永远结论先行',
      },
      fetchImpl: fakeFetch,
      onTextDelta: (full) => chunks.push(full),
    });
    expect(remoteRes.content).toBe('精简后的最终版本。');
    expect(chunks.at(-1)).toBe('精简后的最终版本。');
    expect(capturedBody).toContain('永远结论先行');
    expect(capturedBody).toContain('第一版改写结果');
  });

  it('晶体对话支持 @精准引用注入、customInstructions 与工具调用步骤轨迹（steps）', async () => {
    const db = buildSeedDb(NOW);
    const card = db.cards.find((c) => c.triageStatus !== 'trashed')!;
    const board = db.views.find((v) => v.viewType === 'board')!;

    const resolved = resolveMentionedCards(db, [{ kind: 'card', id: card.id, label: '指定卡片' }]);
    expect(resolved.map((c) => c.id)).toEqual([card.id]);

    let capturedSystemPrompt = '';
    const observedSteps: number[] = [];
    let round = 0;
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      round += 1;
      if (round === 1) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        capturedSystemPrompt = parsed.messages?.find((m) => m.role === 'system')?.content ?? '';
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'c_step_1',
                      type: 'function',
                      function: { name: 'inspect_view', arguments: JSON.stringify({ viewId: board.id }) },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: `已结合 [[card:${card.id}]] 完成分析。` } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const turn = await runCompanionTurn({
      db,
      context: {
        activeTab: 'cards',
        currentLibraryId: UNCATEGORIZED_LIB_ID,
        currentFolderId: null,
        currentViewId: null,
        selectedCardIds: [],
        openEditorCardId: null,
      },
      scope: 'vault',
      history: [],
      userText: '帮我分析引用的这张卡和白板的关系',
      mentions: [
        { kind: 'card', id: card.id, label: '指定卡片' },
        { kind: 'view', id: board.id, label: board.title },
      ],
      settings: {
        mode: 'openai',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        customInstructions: '用工程师风格简洁输出',
      },
      fetchImpl: fakeFetch,
      onSteps: (steps) => observedSteps.push(steps.length),
    });

    expect(capturedSystemPrompt).toContain('用户显式 @ 引用的精准上下文');
    expect(capturedSystemPrompt).toContain(card.id);
    expect(capturedSystemPrompt).toContain('用工程师风格简洁输出');
    expect(turn.retrievedCards.some((r) => r.id === card.id)).toBe(true);
    expect((turn.steps ?? []).length).toBeGreaterThanOrEqual(2);
    expect(observedSteps.length).toBeGreaterThanOrEqual(2);
  });

  it('快捷指令库（prompts.ts）：支持过滤内置命令与本地增删自定义模板', () => {
    const storage = createMemoryStorage();
    expect(filterAiPrompts(BUILTIN_AI_PROMPTS, '/todo').some((p) => p.command === 'todo')).toBe(true);

    let custom = addCustomAiPrompt([], {
      label: '生成周报',
      prompt: '把本周记录整理成进展、阻塞与下周计划',
    });
    saveCustomAiPrompts(custom, storage);
    const loaded = loadCustomAiPrompts(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].label).toBe('生成周报');
    expect(loaded[0].isCustom).toBe(true);

    custom = deleteCustomAiPrompt(loaded, loaded[0].id);
    saveCustomAiPrompts(custom, storage);
    expect(loadCustomAiPrompts(storage)).toHaveLength(0);
  });
});

describe('移动端 AI 制卡、离线 Mermaid 与安全网页剪藏（SSRF/CORS）', () => {
  it('generateFlashcardsLocally 与远程制卡均可用，异常时安全回落本地引擎', async () => {
    const db = buildSeedDb(NOW);
    const note = db.cards.find((c) => c.cardType === 'note' && c.triageStatus !== 'trashed');
    expect(note?.cardType).toBe('note');
    if (!note || note.cardType !== 'note') return;

    const local = generateFlashcardsLocally(note, 4);
    expect(local.length).toBeGreaterThan(0);
    expect(local.every((c) => c.sourceCardId === note.id)).toBe(true);

    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '[{"front":"核心问题","back":"核心答案"}]' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch;

    const remote = await generateFlashcardsFromCard(
      note,
      { mode: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' },
      { fetchImpl: mockFetch },
    );
    expect(remote.usedRemote).toBe(true);
    expect(remote.cards).toHaveLength(1);
    expect(remote.cards[0].front).toBe('核心问题');
  });

  it('renderMermaidSvg 离线渲染五类图表为合法 SVG', () => {
    const cases = [
      'flowchart LR\nA[开始] --> B{判断}\nB -->|是| C((完成))',
      'sequenceDiagram\nAlice->>Bob: 你好\nBob-->>Alice: 收到',
      'pie title 分布\n"研发" : 60\n"设计" : 40',
      'stateDiagram-v2\n[*] --> Active\nActive --> [*]',
      'mindmap\n  root((中心))\n    节点A\n    节点B',
    ];
    for (const code of cases) {
      const res = renderMermaidSvg(code);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.svg).toContain('<svg');
        expect(res.svg).toContain('</svg>');
      }
    }
  });

  it('validateClipUrl 严格拦截回环、RFC1918 内网、链路本地与非 HTTP 协议，放行公网地址', () => {
    const blocked = [
      'file:///etc/passwd',
      'ftp://example.com/a',
      'http://127.0.0.1:8080/',
      'http://localhost/secret',
      'http://sub.localhost/x',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/internal',
      'http://172.16.0.1/admin',
      'http://192.168.1.1/router',
      'http://100.64.0.10/cgnat',
      'http://0.0.0.0/',
      'http://[::1]/',
      'http://[fe80::1]/',
      'http://[fc00::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://metadata.google.internal/',
      'http://printer.local/',
    ];
    for (const raw of blocked) {
      expect(validateClipUrl(raw).ok, `expected blocked: ${raw}`).toBe(false);
    }

    expect(validateClipUrl('https://example.com/article').ok).toBe(true);
    expect(validateClipUrl('http://arxiv.org/abs/1706.03762').ok).toBe(true);
    expect(validateClipUrl('http://172.32.0.1/public').ok).toBe(true);
  });

  it('fetchWebClipUrl 在 CORS 失败时给出切换至粘贴模式的清晰提示，并支持 HTML/纯文本粘贴解析与摘要', async () => {
    const corsFailFetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    await expect(fetchWebClipUrl('https://example.com/post', { fetchImpl: corsFailFetch })).rejects.toThrow(
      /CORS.*粘贴 HTML/,
    );

    await expect(fetchWebClipUrl('http://192.168.1.1/admin', { fetchImpl: corsFailFetch })).rejects.toThrow(
      /拦截/,
    );

    const html =
      '<html><head><meta property="og:title" content="移动剪藏测试" /></head><body><article><p>本地优先知识管理需要高效的网页剪藏能力，支持离线粘贴与智能摘要，帮助用户沉淀长文精华。</p><p>第二段补充更多高质量正文内容以稳定通过正文提取阈值检查。</p><a href="/docs">文档</a><a href="javascript:alert(1)">危险</a></article></body></html>';
    const okFetch = (async () =>
      new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })) as unknown as typeof fetch;

    const fetched = await fetchWebClipUrl('https://example.com/blog', { fetchImpl: okFetch });
    const article = extractArticleFromHtml(fetched.html, fetched.finalUrl);
    expect(article.title).toBe('移动剪藏测试');
    expect(article.markdown).toContain('[文档](https://example.com/docs)');
    expect(article.markdown).not.toContain('javascript:');

    const pastedPlain = parsePastedClipContent('# 纯文本标题\n\n一段直接粘贴的笔记正文。', 'https://example.com');
    expect(pastedPlain.title).toBe('纯文本标题');

    const md = buildClippedNoteMarkdown(article, { tags: ['知识管理'] });
    expect(md).toContain('#网页剪藏 #知识管理');

    const sum = await summarizeClippedArticle(article, LOCAL);
    expect(sum.usedRemote).toBe(false);
    expect(sum.summary).toBeTruthy();
  });

  it('markdownImport 解析 YAML Frontmatter、重建嵌套文件夹并两阶段解析 Obsidian 双链', () => {
    const fm = parseYamlFrontmatter(
      '---\ntags: [PKM/Obsidian, Graph]\naliases: ["知识图谱"]\nicon: "🧠"\nstatus: 已完成\n---\n# 图谱\n正文',
    );
    expect(fm.tags).toEqual(['PKM/Obsidian', 'Graph']);
    expect(fm.aliases).toEqual(['知识图谱']);
    expect(fm.icon).toBe('🧠');
    expect(fm.properties.status).toBe('已完成');

    const { db: db0, library } = createLibrary(emptyDb(), { title: '导入库' });
    const res = importMarkdownVaultFiles(
      db0,
      [
        {
          relativePath: 'Research/AI/Attention.md',
          content: '---\ntags: [AI/NLP]\naliases: [Attn]\n---\n# Attention\n核心机制',
        },
        {
          relativePath: 'Research/Overview.md',
          content: '# Overview\n参见 [[Attention|注意力详解]] 与 ![[Attention]]',
        },
      ],
      { targetLibraryId: library.id },
    );
    expect(res.importedCount).toBe(2);
    expect(res.resolvedLinks).toBeGreaterThanOrEqual(2);
    expect(res.db.libraries.find((l) => l.id === library.id)?.folders?.length).toBeGreaterThanOrEqual(2);
    expect(checkInvariants(res.db)).toEqual([]);
  });

  it('mindmapExport 生成合法 SVG（含真实路径而非 [object Object]）与标准 OPML 2.0 XML', () => {
    const { db: db0, library } = createLibrary(emptyDb(), { title: '导图库' });
    const vRes = createView(db0, { libraryId: library.id, title: '架构导图', viewType: 'mindmap' });
    const root = selectRootViewNode(vRes.db, vRes.view.id)!;
    const pasted = importMindmapOutline(vRes.db, vRes.view.id, root.id, '- 前端\n  - [x] 移动端\n- 同步');
    const nodes = pasted.db.viewItems.filter(
      (i): i is ViewNodeItem => i.viewId === vRes.view.id && i.itemKind === 'node',
    );
    const layout = layoutMindmap(nodes, { mode: 'brace', cardCounts: new Map() });

    const svg = buildMindmapSvg(layout, DEFAULT_MINDMAP_STYLE);
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
    expect(svg).not.toContain('[object Object]');
    expect(svg).toContain('移动端');

    const taperedSvg = buildMindmapSvg(layout, { ...DEFAULT_MINDMAP_STYLE, lineStyle: 'tapered' });
    expect(taperedSvg).not.toContain('[object Object]');

    const opml = buildMindmapOpml('架构导图', nodes);
    expect(opml).toContain('<opml version="2.0">');
    expect(opml).toContain('前端');
    expect(opml).toContain('_status="done"');
  });
});