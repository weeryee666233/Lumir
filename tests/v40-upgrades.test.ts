/**
 * Lumir 架构跃迁与 10,000 卡规模性能基准测试。
 *
 * 覆盖核心升级模块：
 * 1. O(1) WeakMap 索引层 + 10,000 张卡片实时基准（批量写入 / 反链 / 标签 / BM25 检索 / 单卡增量更新）；
 * 2. 高级检索操作符（tag:/lib:/type:/is:/has:/-排除/"精确短语"）；
 * 3. 全局 & 局部知识图谱 + 未链接提及检测；
 * 4. 回收站软删 / 还原 / 彻底清理与 O(N) 批量操作不变量；
 * 5. 主题 / 排版 / Ollama 迁移与导出凭据/Base URL 安全剥离；
 * 6. Ollama 零密钥直连、DeepSeek/Claude 深度思考流式回调、organize_view 逐项勾选过滤、文件名 Windows 保留字净化。
 */

import { describe, expect, it } from 'vitest';
import { applyAiProposalToDb } from '@/ai/apply';
import {
  callProviderChat,
  isProviderModeConfigured,
  isRemoteAiConfigured,
} from '@/ai/providers';
import { getDbIndex } from '@/domain/dbIndex';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb, sanitizeAiPrefsForExport } from '@/domain/migrate';
import {
  addBoardEdge,
  createBoardSection,
  createLibrary,
  createView,
  emptyDb,
  insertCard,
  insertCardsBatch,
  makeNoteCard,
  makeRichNoteCard,
  mountCardToView,
  moveCardsToLibraryBatch,
  purgeTrashedCards,
  restoreCardsBatch,
  setCardPinned,
  trashCardsBatch,
  unmountViewItemsBatch,
  updateCardDoc,
} from '@/domain/ops';
import { docStats } from '@/domain/richdoc';
import { searchIndexedCards } from '@/domain/searchIndex';
import {
  selectCard,
  selectCardBacklinks,
  selectKnowledgeGraph,
  selectSearchResults,
  selectTagCounts,
  selectTrashedCards,
  selectTrashedCount,
  selectUnlinkedMentions,
  selectVisibleCards,
} from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, type AiPrefs, type CrystalDb, type NoteCard } from '@/domain/types';
import { sanitizeFileName } from '@/lib/share';

function makeSseResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/** 轻量构造普通卡片（跳过完整 Markdown 解析器以聚焦基准测试引擎本身）。 */
function makeFastBenchCard(init: {
  id: string;
  libraryId: string;
  title: string;
  body: string;
  pinned?: boolean;
  linkTo?: { cardId: string; label: string };
}): NoteCard {
  const blocks: NoteCard['payload']['doc']['blocks'] = [
    {
      id: `blk_h_${init.id}`,
      type: 'heading',
      props: { level: 2 },
      content: [{ type: 'text', text: init.title, styles: {} }],
    },
    {
      id: `blk_p_${init.id}`,
      type: 'paragraph',
      props: {},
      content: init.linkTo
        ? [
            { type: 'text', text: `${init.body} `, styles: {} },
            { type: 'cardLink', props: { cardId: init.linkTo.cardId, label: init.linkTo.label } },
          ]
        : [{ type: 'text', text: init.body, styles: {} }],
    },
  ];
  return makeNoteCard({
    id: init.id,
    libraryId: init.libraryId,
    pinned: init.pinned,
    doc: { version: 1, blocks },
  });
}

describe('10,000-card O(1) index & BM25 search benchmark', () => {
  it('handles 10,000 cards with sub-millisecond lookups and fast incremental BM25 search', () => {
    let db = emptyDb();
    const { db: db1, library: libArch } = createLibrary(db, { title: '系统架构', icon: 'layers', color: 'cobalt' });
    const { db: db2, library: libResearch } = createLibrary(db1, { title: '认知研究', icon: 'book', color: 'jade' });
    db = db2;

    const hubCard = makeFastBenchCard({
      id: 'crd_hub_target',
      libraryId: libArch.id,
      title: '分布式一致性核心',
      body: 'Paxos 与 Raft 共识算法总结 #架构 #一致性',
    });

    const batch: NoteCard[] = [hubCard];
    for (let i = 0; i < 9_999; i += 1) {
      const libId = i % 3 === 0 ? libArch.id : i % 3 === 1 ? libResearch.id : UNCATEGORIZED_LIB_ID;
      const isSpecial = i === 4242;
      batch.push(
        makeFastBenchCard({
          id: `crd_bench_${i}`,
          libraryId: libId,
          pinned: i % 500 === 0,
          title: isSpecial ? '零拷贝量子索引引擎' : `知识条目 ${i}`,
          body: isSpecial
            ? '基于 WeakMap 的增量倒排索引让万级知识库瞬间响应 #性能 #rust'
            : `这是第 ${i} 条笔记，讨论模块 ${i % 40} 与缓存策略 #topic${i % 25} ${i % 7 === 0 ? '#架构' : ''}`,
          linkTo: i % 500 === 1 ? { cardId: hubCard.id, label: '分布式一致性核心' } : undefined,
        }),
      );
    }

    const tInsert0 = performance.now();
    db = insertCardsBatch(db, batch);
    const tInsertMs = performance.now() - tInsert0;

    expect(db.cards.length).toBe(10_000);

    // 预热索引 + 测量构建耗时
    const tIndex0 = performance.now();
    const idx = getDbIndex(db);
    const tIndexMs = performance.now() - tIndex0;
    expect(idx.cardsById.size).toBe(10_000);

    // 1,000 次 O(1) 主键查询
    const tLookup0 = performance.now();
    for (let k = 0; k < 1_000; k += 1) {
      const found = selectCard(db, `crd_bench_${(k * 9) % 9_999}`);
      expect(found).toBeDefined();
    }
    const tLookupMs = performance.now() - tLookup0;

    // 10,000 卡反链查询（首次惰性建反链图 + 二次命中缓存）
    const tBack0 = performance.now();
    const backlinks = selectCardBacklinks(db, hubCard.id);
    const tBackWarmMs = performance.now() - tBack0;
    const tBackCached0 = performance.now();
    const backlinksCached = selectCardBacklinks(db, hubCard.id);
    const tBackCachedMs = performance.now() - tBackCached0;
    expect(backlinks.mentions.length).toBe(20);
    expect(backlinksCached.mentions.length).toBe(20);

    // 10,000 卡标签统计
    const tTag0 = performance.now();
    const tags = selectTagCounts(db);
    const tTagMs = performance.now() - tTag0;
    expect(tags.some((t) => t.tag === '架构')).toBe(true);

    // 10,000 卡 BM25 检索（首次建倒排索引 + 后续热查询）
    const tSearchBuild0 = performance.now();
    const firstHits = searchIndexedCards(db, '零拷贝量子索引引擎', { limit: 10 });
    const tSearchBuildMs = performance.now() - tSearchBuild0;
    expect(firstHits[0]?.record.card.id).toBe('crd_bench_4242');

    const tSearchQuery0 = performance.now();
    const hotHits = searchIndexedCards(db, '增量倒排索引 #rust', { limit: 10 });
    const tSearchQueryMs = performance.now() - tSearchQuery0;
    expect(hotHits[0]?.record.card.id).toBe('crd_bench_4242');

    // 修改其中 1 张卡片，验证单卡 WeakMap 复用下的增量索引刷新耗时
    const tEdit0 = performance.now();
    const dbEdited = updateCardDoc(db, 'crd_bench_100', [
      {
        id: 'blk_edit_100',
        type: 'heading',
        props: { level: 2 },
        content: [{ type: 'text', text: '超导神经记忆矩阵 #前沿', styles: {} }],
      },
    ]);
    const editHits = searchIndexedCards(dbEdited, '超导神经记忆矩阵', { limit: 5 });
    const tIncrementalEditSearchMs = performance.now() - tEdit0;
    expect(editHits[0]?.record.card.id).toBe('crd_bench_100');

    // 不变量检查在 10,000 卡上也必须快速且 0 错误
    const tInv0 = performance.now();
    const violations = checkInvariants(dbEdited);
    const tInvMs = performance.now() - tInv0;
    expect(violations).toEqual([]);

    console.info(
      `[BENCH 10,000 cards] batchInsert=${tInsertMs.toFixed(1)}ms | dbIndex=${tIndexMs.toFixed(1)}ms | 1kLookups=${tLookupMs.toFixed(2)}ms | backlinksWarm=${tBackWarmMs.toFixed(1)}ms | backlinksCached=${tBackCachedMs.toFixed(3)}ms | tagCounts=${tTagMs.toFixed(1)}ms | searchIndexBuild=${tSearchBuildMs.toFixed(1)}ms | searchHotQuery=${tSearchQueryMs.toFixed(2)}ms | edit1+Requery=${tIncrementalEditSearchMs.toFixed(1)}ms | invariants=${tInvMs.toFixed(1)}ms`,
    );

    // 宽裕上限断言防止 CI/慢机抖动，同时严防回退到 O(N^2)
    expect(tLookupMs).toBeLessThan(200);
    expect(tBackCachedMs).toBeLessThan(20);
    expect(tSearchQueryMs).toBeLessThan(100);
  });
});

describe('Advanced search operators & snippet extraction', () => {
  it('supports tag:, lib:, type:, is:, has:, -exclude and quoted phrase filters', () => {
    let db = emptyDb();
    const { db: db1, library: libDev } = createLibrary(db, { title: '研发工程', icon: 'code', color: 'cobalt' });
    db = db1;

    const c1 = makeRichNoteCard({
      id: 'crd_op_1',
      libraryId: libDev.id,
      markdown: '## Rust 存储引擎\n实现原子落盘与 WAL 日志\n- [ ] 补齐压力测试\n#rust #storage',
      pinned: true,
    });
    const c2 = makeRichNoteCard({
      id: 'crd_op_2',
      libraryId: libDev.id,
      markdown: '## React 渲染优化\n减少不必要的状态广播\n- [x] 已完成 Memo 改造\n#frontend',
    });
    const c3 = makeRichNoteCard({
      id: 'crd_op_3',
      libraryId: UNCATEGORIZED_LIB_ID,
      markdown: '## 收集箱灵感\n关于语音转文字的随想 #inbox',
      authorType: 'ai_synthesized',
    });

    db = insertCardsBatch(db, [c1, c2, c3]);
    db = setCardPinned(db, c1.id, true);

    expect(searchIndexedCards(db, 'tag:rust').map((h) => h.record.card.id)).toEqual(['crd_op_1']);
    expect(searchIndexedCards(db, 'lib:研发工程 -React').map((h) => h.record.card.id)).toEqual(['crd_op_1']);
    expect(searchIndexedCards(db, 'is:pinned').map((h) => h.record.card.id)).toEqual(['crd_op_1']);
    expect(searchIndexedCards(db, 'is:ai').map((h) => h.record.card.id)).toEqual(['crd_op_3']);
    expect(searchIndexedCards(db, 'is:inbox').map((h) => h.record.card.id)).toEqual(['crd_op_3']);
    expect(searchIndexedCards(db, 'has:open').map((h) => h.record.card.id)).toEqual(['crd_op_1']);
    expect(searchIndexedCards(db, 'has:todo').map((h) => h.record.card.id).sort()).toEqual(['crd_op_1', 'crd_op_2']);
    expect(searchIndexedCards(db, '"原子落盘"').map((h) => h.record.card.id)).toEqual(['crd_op_1']);
    expect(selectSearchResults(db, '不存在的火星关键词zzz')).toEqual([]);
  });
});

describe('Knowledge graph & unlinked mentions', () => {
  it('builds global & local hop-bounded knowledge graphs across links, board edges and tags', () => {
    let db = emptyDb();
    const { db: db1, library } = createLibrary(db, { title: '知识网络', icon: 'spark', color: 'indigo' });
    const { db: db2, view: board } = createView(db1, {
      libraryId: library.id,
      title: '关系白板',
      viewType: 'board',
    });
    db = db2;

    const a = makeFastBenchCard({
      id: 'crd_g_a',
      libraryId: library.id,
      title: '卡片甲',
      body: '讨论认知脚手架 #认知',
      linkTo: { cardId: 'crd_g_b', label: '卡片乙' },
    });
    const b = makeFastBenchCard({
      id: 'crd_g_b',
      libraryId: library.id,
      title: '卡片乙',
      body: '这里直接提到卡片甲但没有打双链 #认知',
    });
    const c = makeFastBenchCard({
      id: 'crd_g_c',
      libraryId: library.id,
      title: '卡片丙',
      body: '第三跳测试节点',
    });
    const d = makeFastBenchCard({
      id: 'crd_g_d',
      libraryId: library.id,
      title: '卡片丁',
      body: '孤立卡片',
    });

    db = insertCardsBatch(db, [a, b, c, d]);

    // 在白板上连接 乙 -> 丙
    const mB = mountCardToView(db, board.id, b.id, { x: 100, y: 100 });
    db = mB.db;
    const mC = mountCardToView(db, board.id, c.id, { x: 400, y: 100 });
    db = mC.db;
    db = addBoardEdge(db, board.id, mB.item!.id, mC.item!.id, { label: '推导出' });

    const globalGraph = selectKnowledgeGraph(db);
    expect(globalGraph.nodes.length).toBe(4);
    expect(globalGraph.edges.some((e) => e.kind === 'link')).toBe(true);
    expect(globalGraph.edges.some((e) => e.kind === 'board' && e.label === '推导出')).toBe(true);
    expect(globalGraph.nodes.find((n) => n.id === d.id)?.isOrphan).toBe(true);

    // 1 跳局部图谱（以甲为中心）：只包含 甲、乙，不包含 2 跳外的丙与孤立的丁
    const local1 = selectKnowledgeGraph(db, { focusCardId: a.id, maxHops: 1 });
    expect(local1.nodes.map((n) => n.id).sort()).toEqual(['crd_g_a', 'crd_g_b']);

    // 2 跳局部图谱（以甲为中心）：通过白板边延伸到 丙
    const local2 = selectKnowledgeGraph(db, { focusCardId: a.id, maxHops: 2 });
    expect(local2.nodes.map((n) => n.id).sort()).toEqual(['crd_g_a', 'crd_g_b', 'crd_g_c']);

    // 未链接提及：乙的正文提到了「卡片甲」且没有显式双链指向甲
    const mentions = selectUnlinkedMentions(db, a.id);
    expect(mentions.map((m) => m.sourceCard.id)).toEqual(['crd_g_b']);
  });
});

describe('Trash bin lifecycle & O(N) batch operations', () => {
  it('soft-deletes, restores, purges, and batch-moves while keeping all DB invariants intact', () => {
    let db = emptyDb();
    const { db: db1, library: libA } = createLibrary(db, { title: '主库 A', icon: 'folder', color: 'amber' });
    const { db: db2, library: libB } = createLibrary(db1, { title: '主库 B', icon: 'folder', color: 'jade' });
    const { db: db3, view: board } = createView(db2, { libraryId: libA.id, title: '白板', viewType: 'board' });
    db = db3;

    const c1 = makeRichNoteCard({ id: 'crd_t_1', libraryId: libA.id, markdown: '## 量子回收站样卡\n待测试回收站逻辑' });
    const c2 = makeRichNoteCard({ id: 'crd_t_2', libraryId: libA.id, markdown: '## 常规保留文档\n始终可见的内容' });
    db = insertCardsBatch(db, [c1, c2]);

    const mounted = mountCardToView(db, board.id, c1.id);
    db = mounted.db;

    // 1. 软删除进入回收站
    db = trashCardsBatch(db, [c1.id]);
    expect(selectTrashedCount(db)).toBe(1);
    expect(selectTrashedCards(db).map((c) => c.id)).toEqual([c1.id]);
    expect(selectVisibleCards(db).map((c) => c.id)).toEqual([c2.id]);
    expect(selectSearchResults(db, '量子回收站样卡')).toEqual([]);
    expect(checkInvariants(db)).toEqual([]);

    // 2. 从回收站还原
    db = restoreCardsBatch(db, [c1.id]);
    expect(selectTrashedCount(db)).toBe(0);
    expect(selectVisibleCards(db).map((c) => c.id).sort()).toEqual([c1.id, c2.id]);

    // 3. 批量迁移主库 + 批量卸下视图挂载
    db = moveCardsToLibraryBatch(db, [c1.id, c2.id], libB.id);
    expect(db.cards.every((c) => c.libraryId === libB.id)).toBe(true);
    db = unmountViewItemsBatch(db, [mounted.item!.id]);
    expect(db.viewItems.some((item) => item.id === mounted.item!.id)).toBe(false);
    expect(checkInvariants(db)).toEqual([]);

    // 4. 再次软删并清空回收站，彻底移除卡片
    db = trashCardsBatch(db, [c1.id]);
    db = purgeTrashedCards(db);
    expect(db.cards.map((c) => c.id)).toEqual([c2.id]);
    expect(selectTrashedCount(db)).toBe(0);
    expect(checkInvariants(db)).toEqual([]);
  });
});

describe('Theme/Typography/Ollama migration & security hardening', () => {
  it('preserves new appearance/ollama prefs and strips API keys + baseUrls on export', () => {
    const base = emptyDb();
    const raw: CrystalDb = {
      ...base,
      prefs: {
        ...base.prefs,
        themeMode: 'dark',
        fontMode: 'serif',
        editorFontSize: 'lg',
        readingWidth: 'wide',
        ai: {
          mode: 'ollama',
          apiKey: 'secret-key',
          model: 'qwen2.5:7b',
          baseUrl: 'http://internal.corp:11434/v1',
          profiles: {
            openai: { apiKey: 'sk-live', model: 'gpt-4o', baseUrl: 'https://proxy.corp/v1' },
            ollama: { apiKey: '', model: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434/v1' },
          },
        },
      },
    };

    const migrated = normalizeDb(raw);
    expect(migrated.prefs.themeMode).toBe('dark');
    expect(migrated.prefs.fontMode).toBe('serif');
    expect(migrated.prefs.editorFontSize).toBe('lg');
    expect(migrated.prefs.readingWidth).toBe('wide');
    expect(migrated.prefs.ai?.mode).toBe('ollama');

    const sanitized = sanitizeAiPrefsForExport(migrated.prefs.ai);
    expect(sanitized?.apiKey).toBe('');
    expect(sanitized?.baseUrl).toBe('');
    expect(sanitized?.profiles?.openai?.apiKey).toBe('');
    expect(sanitized?.profiles?.openai?.baseUrl).toBe('');
    expect(sanitized?.profiles?.ollama?.baseUrl).toBe('');
  });

  it('sanitizes Windows reserved filenames, dots, and traversal patterns', () => {
    expect(sanitizeFileName('CON')).toBe('lumir');
    expect(sanitizeFileName('nul.txt')).toBe('lumir');
    expect(sanitizeFileName('COM1')).toBe('lumir');
    expect(sanitizeFileName('..')).toBe('lumir');
    expect(sanitizeFileName('...notes... ')).toBe('notes');
    expect(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
  });

  it('supports zero-key Ollama, reasoning_content streaming (DeepSeek/Ollama), and Claude thinking_delta', async () => {
    const ollamaPrefs: AiPrefs = {
      mode: 'ollama',
      apiKey: '',
      model: 'deepseek-r1:8b',
      baseUrl: '',
    };
    expect(isRemoteAiConfigured(ollamaPrefs)).toBe(true);
    expect(isProviderModeConfigured(ollamaPrefs, 'ollama')).toBe(true);
    expect(
      isRemoteAiConfigured({
        mode: 'openai',
        apiKey: '',
        model: 'local-model',
        baseUrl: 'http://127.0.0.1:1234/v1',
      }),
    ).toBe(true);

    // 1. OpenAI/DeepSeek/Ollama SSE 思考流 + 正文流 + 空 Key 不发 Authorization 头
    let capturedHeaders: Record<string, string> | undefined;
    const reasoningParts: string[] = [];
    const textParts: string[] = [];
    const ollamaResp = await callProviderChat({
      settings: ollamaPrefs,
      messages: [{ role: 'user', content: '你好' }],
      stream: true,
      onReasoningDelta: (d) => reasoningParts.push(d),
      onTextDelta: (d) => textParts.push(d),
      fetchImpl: async (_url, init) => {
        capturedHeaders = init?.headers as Record<string, string>;
        return makeSseResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"先分析问题"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"最终回答"}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
      },
    });
    expect(capturedHeaders?.Authorization).toBeUndefined();
    expect(reasoningParts.join('')).toBe('先分析问题');
    expect(textParts.join('')).toBe('最终回答');
    expect(ollamaResp.reasoning).toBe('先分析问题');
    expect(ollamaResp.content).toBe('最终回答');

    // 2. Claude SSE thinking_delta + text_delta
    const claudeThinking: string[] = [];
    const claudeText: string[] = [];
    const claudeResp = await callProviderChat({
      settings: { mode: 'claude', apiKey: 'sk-ant-test', model: 'claude-sonnet-4-20250514' },
      messages: [{ role: 'user', content: '你好' }],
      stream: true,
      onReasoningDelta: (d) => claudeThinking.push(d),
      onTextDelta: (d) => claudeText.push(d),
      fetchImpl: async () =>
        makeSseResponse([
          'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"深度推演"}}\n\n',
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"清晰结论"}}\n\n',
          'data: {"type":"message_stop"}\n\n',
        ]),
    });
    expect(claudeThinking.join('')).toBe('深度推演');
    expect(claudeText.join('')).toBe('清晰结论');
    expect(claudeResp.reasoning).toBe('深度推演');
    expect(claudeResp.content).toBe('清晰结论');
  });

  it('respects selectedIds filtering on organize_view destructive actions', () => {
    let db = emptyDb();
    const { db: db1, library } = createLibrary(db, { title: '项目', icon: 'folder', color: 'cobalt' });
    const { db: db2, view: board } = createView(db1, {
      libraryId: library.id,
      title: '白板',
      viewType: 'board',
    });
    const sec1 = createBoardSection(db2, { viewId: board.id, title: '分区一', x: 0, y: 0 });
    const sec2 = createBoardSection(sec1.db, { viewId: board.id, title: '分区二', x: 500, y: 0 });
    db = sec2.db;

    // 提案想同时删掉 sec1 和 sec2，但用户只勾选了删除 sec1
    const applied = applyAiProposalToDb(
      db,
      {
        id: 'prop_org_1',
        kind: 'organize_view',
        title: '整理白板分区',
        summary: '删除旧分区',
        viewId: board.id,
        viewTitle: board.title,
        viewType: 'board',
        deleteSectionIds: [sec1.section!.id, sec2.section!.id],
      },
      { selectedIds: [`deleteSection:${sec1.section!.id}`] },
    );

    expect(applied.changed).toBe(true);
    expect(applied.db.viewItems.some((item) => item.id === sec1.section!.id)).toBe(false);
    expect(applied.db.viewItems.some((item) => item.id === sec2.section!.id)).toBe(true);
  });

  it('caches docStats per RichDoc via WeakMap and estimates readingMinutes', () => {
    let db = emptyDb();
    const card = makeRichNoteCard({
      id: 'crd_stats_1',
      libraryId: UNCATEGORIZED_LIB_ID,
      markdown: `## 长文测算\n${'深度思考知识管理引擎架构设计'.repeat(60)}`,
    });
    db = insertCard(db, card);
    const s1 = docStats(card.payload.doc);
    const s2 = docStats(card.payload.doc);
    expect(s1).toBe(s2);
    expect(s1.readingMinutes).toBeGreaterThanOrEqual(2);
    expect(db.cards.length).toBe(1);
  });
});
