import { describe, expect, it } from 'vitest';
import { applyAiProposalToDb } from '@lumir/core/ai/apply';
import { runBatchAutofill, runLocalPropertyAutofill } from '@lumir/core/ai/autofill';
import {
  buildLocalSemanticVectors,
  cosineSimilarity,
  findRelatedCards,
  getVectorIndexStats,
  hybridSearchCards,
  indexCardsEmbeddings,
} from '@lumir/core/ai/embeddings';
import {
  analyzeKnowledgeHealth,
  buildInboxOrganizeProposal,
  buildOrphanLinkProposal,
  synthesizeClusterMocProposal,
} from '@lumir/core/extensions/ai-gardener/gardener';
import {
  CARD_HISTORY_STORAGE_KEY,
  computeLineDiff,
  deleteCardSnapshot,
  listCardSnapshots,
  recordCardSnapshot,
} from '@lumir/core/data/cardHistory';
import { findMatchesInBlocks, replaceInBlocks } from '@lumir/core/domain/docFindReplace';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb, sanitizeAiPrefsForExport } from '@lumir/core/domain/migrate';
import {
  BUILTIN_NOTE_TEMPLATES,
  deleteCustomNoteTemplate,
  getAllNoteTemplates,
  renderTemplateMarkdown,
  resolveDailyNoteTemplate,
  setDailyNoteTemplateId,
  upsertCustomNoteTemplate,
} from '@lumir/core/extensions/note-templates/noteTemplates';
import {
  createLibrary,
  emptyDb,
  insertCard,
  makeRichNoteCard,
  updateCardMeta,
} from '@lumir/core/domain/ops';
import { countWordsAndChars, docStats } from '@lumir/core/domain/richdoc';
import {
  UNCATEGORIZED_LIB_ID,
  type AiPrefs,
  type CardPropertyDef,
  type CrystalDb,
  type RichBlock,
} from '@lumir/core/domain/types';

function makeMockStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeFixtureDb(): { db: CrystalDb; aiLibId: string; prodLibId: string } {
  const base = emptyDb();
  const r1 = createLibrary(base, { title: '人工智能', icon: '🧠' });
  const r2 = createLibrary(r1.db, { title: '产品管理', icon: '🎯' });
  return { db: r2.db, aiLibId: r1.library.id, prodLibId: r2.library.id };
}

describe('Pack A — Ultimate Writing & Document Craft', () => {
  it('supports Find & Replace with case sensitivity, regex guards, single vs all replace, and preserves inline nodes/styles', () => {
    const blocks: RichBlock[] = [
      {
        id: 'b1',
        type: 'paragraph',
        props: {},
        content: [
          { type: 'text', text: 'Alpha alpha ', styles: { bold: true } },
          { type: 'cardLink', props: { cardId: 'c_ref', label: 'AlphaRef' } },
          { type: 'text', text: ' and ', styles: {} },
          { type: 'inlineMath', props: { latex: '\\alpha + 1' } },
          { type: 'text', text: ' end alpha.', styles: {} },
        ],
      },
      {
        id: 'b2',
        type: 'table',
        props: {},
        content: {
          type: 'tableContent',
          rows: [
            {
              cells: [
                { type: 'tableCell', content: [{ type: 'text', text: 'alpha cell', styles: {} }] },
                { type: 'tableCell', content: [{ type: 'text', text: 'beta 123', styles: {} }] },
              ],
            },
          ],
        } as unknown as RichBlock['content'],
      },
    ];

    // Case-insensitive vs case-sensitive
    const ci = findMatchesInBlocks(blocks, 'alpha', { caseSensitive: false });
    expect(ci.error).toBeUndefined();
    expect(ci.matches.length).toBeGreaterThanOrEqual(4);

    const cs = findMatchesInBlocks(blocks, 'Alpha', { caseSensitive: true });
    expect(cs.matches.length).toBe(2); // 'Alpha' in text + 'AlphaRef' in plain text view

    // Regex guards
    expect(findMatchesInBlocks(blocks, '[invalid', { useRegex: true }).error).toBeTruthy();
    expect(findMatchesInBlocks(blocks, 'a*', { useRegex: true }).error).toBeTruthy();

    // Valid regex match
    const rx = findMatchesInBlocks(blocks, 'beta\\s+\\d+', { useRegex: true });
    expect(rx.matches.length).toBe(1);
    expect(rx.matches[0].blockId).toBe('b2');

    // Single occurrence replace in b1 (0th occurrence: 'Alpha' -> 'Omega')
    const single = replaceInBlocks(blocks, 'alpha', 'Omega', {
      caseSensitive: false,
      targetMatch: { blockId: 'b1', occurrenceIndex: 0 },
    });
    expect(single.replacedCount).toBe(1);
    const b1Content = single.blocks[0].content as Array<{ type: string; text?: string; styles?: Record<string, boolean>; props?: Record<string, string> }>;
    expect(b1Content[0].text).toBe('Omega alpha ');
    expect(b1Content[0].styles?.bold).toBe(true);
    expect(b1Content[1].type).toBe('cardLink');
    expect(b1Content[1].props?.label).toBe('AlphaRef');
    expect(b1Content[3].type).toBe('inlineMath');
    expect(b1Content[3].props?.latex).toBe('\\alpha + 1');

    // Replace all across paragraph and table cell
    const all = replaceInBlocks(blocks, 'alpha', 'GAMMA', { caseSensitive: false });
    expect(all.replacedCount).toBe(4);
    const tableRow = (all.blocks[1].content as { rows: Array<{ cells: Array<{ content: Array<{ text: string }> }> }> }).rows[0];
    expect(tableRow.cells[0].content[0].text).toBe('GAMMA cell');
  });

  it('computes CJK + Latin word counts and reading time accurately', () => {
    expect(countWordsAndChars('')).toEqual({ chars: 0, cjkChars: 0, words: 0, readingMinutes: 0 });

    const cjk = countWordsAndChars('今天我们一起探索本地优先知识管理系统的设计哲学。');
    expect(cjk.cjkChars).toBe(23);
    expect(cjk.words).toBe(23);
    expect(cjk.readingMinutes).toBe(1);

    const engText = Array.from({ length: 450 }, () => 'knowledge').join(' ');
    const eng = countWordsAndChars(engText);
    expect(eng.words).toBe(450);
    expect(eng.readingMinutes).toBe(3);

    const mixedStats = docStats({
      version: 1,
      blocks: [
        { id: 'h1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: 'Mixed 笔记', styles: {} }] },
        { id: 'p1', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Hello world 你好世界', styles: {} }] },
      ],
    });
    expect(mixedStats.words).toBeGreaterThanOrEqual(7);
    expect(mixedStats.readingMinutes).toBe(1);
    expect(mixedStats.outline.length).toBe(1);
  });

  it('renders note template variables and persists custom templates & default daily note template', () => {
    const dt = new Date(2026, 11, 26, 9, 5); // 2026-12-26 09:05 (Saturday)
    const rendered = renderTemplateMarkdown(
      '# {{title}} ({{date}} {{time}} {{weekday}})\n{{year}}-{{month}}\n{{datetime}}',
      { title: '周会纪要', date: dt, lang: 'zh' },
    );
    expect(rendered).toContain('# 周会纪要 (2026-12-26 09:05 周六)');
    expect(rendered).toContain('2026-12');
    expect(rendered).toContain('2026-12-26 09:05');

    const storage = makeMockStorage();
    expect(BUILTIN_NOTE_TEMPLATES.length).toBe(6);
    expect(resolveDailyNoteTemplate(storage).id).toBe('tpl_daily');

    const createdList = upsertCustomNoteTemplate(
      {
        title: '自定义复盘',
        icon: '🧭',
        description: '测试自定义模板',
        markdown: '# {{date}} 自定义复盘\n- [ ] 回顾重点',
      },
      storage,
    );
    expect(createdList.length).toBe(1);
    const customId = createdList[0].id;
    expect(getAllNoteTemplates(storage).length).toBe(7);

    setDailyNoteTemplateId(customId, storage);
    expect(resolveDailyNoteTemplate(storage).id).toBe(customId);

    deleteCustomNoteTemplate(customId, storage);
    expect(resolveDailyNoteTemplate(storage).id).toBe('tpl_daily');
    expect(getAllNoteTemplates(storage).length).toBe(6);
  });

  it('records throttled/manual card snapshots, enforces LRU cap, and computes accurate line diffs', () => {
    const storage = makeMockStorage();
    const baseTime = 1_700_000_000_000;

    // First auto snapshot succeeds
    const s1 = recordCardSnapshot('c1', '笔记', '第一行\n第二行', 'auto', { now: baseTime, storage });
    expect(s1).not.toBeNull();

    // Identical content deduplicated
    expect(
      recordCardSnapshot('c1', '笔记', '第一行\n第二行', 'manual', { now: baseTime + 1000, storage }),
    ).toBeNull();

    // Auto within throttle window & small diff skipped
    expect(
      recordCardSnapshot('c1', '笔记', '第一行\n第二行!', 'auto', { now: baseTime + 10_000, storage }),
    ).toBeNull();

    // Auto with >= 40 char change records immediately
    const bigText = `第一行\n第二行\n${'补充内容'.repeat(15)}`;
    expect(
      recordCardSnapshot('c1', '笔记', bigText, 'auto', { now: baseTime + 15_000, storage }),
    ).not.toBeNull();

    // Manual / before_ai / before_restore record immediately without throttle
    expect(
      recordCardSnapshot('c1', '笔记', `${bigText}x`, 'before_ai', { now: baseTime + 16_000, storage }),
    ).not.toBeNull();
    expect(
      recordCardSnapshot('c1', '笔记', `${bigText}xy`, 'before_restore', { now: baseTime + 17_000, storage }),
    ).not.toBeNull();

    // Cap at 20 snapshots per card
    for (let i = 0; i < 25; i += 1) {
      recordCardSnapshot('c1', '笔记', `版本 ${i}\n内容 ${i}`, 'manual', {
        now: baseTime + 20_000 + i * 1000,
        storage,
      });
    }
    const list = listCardSnapshots('c1', storage);
    expect(list.length).toBe(20);
    expect(storage.getItem(CARD_HISTORY_STORAGE_KEY)).toBeTruthy();

    deleteCardSnapshot('c1', list[0].id, storage);
    expect(listCardSnapshots('c1', storage).length).toBe(19);

    const diff = computeLineDiff('A\nB\nC', 'A\nB2\nC\nD');
    expect(diff).toEqual([
      { kind: 'same', text: 'A' },
      { kind: 'del', text: 'B' },
      { kind: 'add', text: 'B2' },
      { kind: 'same', text: 'C' },
      { kind: 'add', text: 'D' },
    ]);
  });
});

describe('Pack B — AI Cognitive Engine Leap', () => {
  it('strips embeddingBaseUrl during export sanitization and normalizes embedding prefs', () => {
    const prefs: AiPrefs = {
      mode: 'openai',
      apiKey: 'sk-secret',
      model: 'gpt-4o-mini',
      baseUrl: 'https://proxy.example.com/v1',
      embeddingEnabled: true,
      embeddingModel: 'text-embedding-3-small',
      embeddingBaseUrl: 'https://private-embed.internal/v1',
    };
    const sanitized = sanitizeAiPrefsForExport(prefs);
    expect(sanitized?.apiKey).toBe('');
    expect(sanitized?.baseUrl).toBe('');
    expect(sanitized?.embeddingBaseUrl).toBe('');

    const db = emptyDb();
    db.prefs.ai = prefs;
    const norm = normalizeDb(db);
    expect(norm.prefs.ai?.embeddingEnabled).toBe(true);
    expect(norm.prefs.ai?.embeddingModel).toBe('text-embedding-3-small');
    expect(norm.prefs.ai?.embeddingBaseUrl).toBe('https://private-embed.internal/v1');
  });

  it('computes offline TF-IDF semantic similarity, related cards, neural embedding cache, and hybrid RRF search', async () => {
    const { db: db0, aiLibId, prodLibId } = makeFixtureDb();
    const c1 = makeRichNoteCard({
      id: 'c_attn',
      libraryId: aiLibId,
      capturedDate: '2026-12-20 10:00',
      markdown: '# 注意力机制 Transformer\nTransformer 使用自注意力机制处理长序列建模，优势在于并行计算效率高。 #AI/NLP',
    });
    const c2 = makeRichNoteCard({
      id: 'c_kv',
      libraryId: prodLibId,
      capturedDate: '2026-12-21 10:00',
      markdown: '# Transformer 推理优化\n自注意力机制长序列推理的缺点和瓶颈在于显存占用过高，需要 KV Cache 风险控制。 #AI/Infra',
    });
    const c3 = makeRichNoteCard({
      id: 'c_cook',
      libraryId: prodLibId,
      capturedDate: '2026-12-22 10:00',
      markdown: '# 红烧肉食谱\n准备五花肉、冰糖、生抽、八角，小火慢炖四十分钟。 #美食',
    });
    const db = insertCard(insertCard(insertCard(db0, c1), c2), c3);

    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);

    const localIdx = buildLocalSemanticVectors(db);
    expect(localIdx.vectors.size).toBe(3);

    const related = findRelatedCards(db, c1.id, { limit: 5, minScore: 0.1 });
    expect(related.length).toBeGreaterThanOrEqual(1);
    expect(related[0].card.id).toBe(c2.id);
    expect(related[0].alreadyLinked).toBe(false);
    expect(related[0].sharedTerms.length).toBeGreaterThan(0);
    expect(related[0].contrastHint).toBeTruthy();

    // Neural embedding indexing + cache stats + hybrid search
    const storage = makeMockStorage();
    const aiPrefs: AiPrefs = {
      mode: 'openai',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      embeddingEnabled: true,
      embeddingModel: 'text-embedding-3-small',
    };
    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { input?: string[] };
      const inputs = body.input ?? [];
      const data = inputs.map((text, index) => ({
        index,
        embedding: text.includes('红烧肉') ? [0, 1, 0] : [1, 0, 0.2],
      }));
      return new Response(JSON.stringify({ data, model: 'text-embedding-3-small' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const idxRes = await indexCardsEmbeddings(db, aiPrefs, { fetchImpl: mockFetch, storage });
    expect(idxRes.indexed).toBe(3);

    const stats = getVectorIndexStats(db, aiPrefs, storage);
    expect(stats.indexedCards).toBe(3);
    expect(stats.staleCards).toBe(0);

    const neuralRelated = findRelatedCards(db, c1.id, {
      limit: 5,
      minScore: 0.1,
      settings: aiPrefs,
      storage,
    });
    expect(neuralRelated[0].card.id).toBe(c2.id);
    expect(neuralRelated[0].mode).toBe('neural');

    const hybrid = hybridSearchCards(db, '长序列显存优化', {
      limit: 5,
      queryVector: [1, 0, 0.2],
      settings: aiPrefs,
      storage,
    });
    expect(hybrid[0].card.id).toBe(c2.id);
    expect(['hybrid', 'lexical', 'semantic']).toContain(hybrid[0].mode);
  });

  it('supports Database AI Autofill in both local offline and mocked remote modes', async () => {
    const { db: db0, prodLibId } = makeFixtureDb();
    let card1 = makeRichNoteCard({
      id: 'af_1',
      libraryId: prodLibId,
      capturedDate: '2026-12-20 09:00',
      markdown: '# 发布紧急故障复盘\n线上支付接口阻塞，需要立刻修复重试逻辑。\n- [ ] 验证回调签名 #后端 #高优',
    });
    card1 = { ...card1, properties: { status: '进行中' } };
    const card2 = makeRichNoteCard({
      id: 'af_2',
      libraryId: prodLibId,
      capturedDate: '2026-12-20 10:00',
      markdown: '# 架构升级已完成\n- [x] 完成数据库分片迁移\n结论：吞吐量提升 3 倍。',
    });
    const statusDef: CardPropertyDef = {
      key: 'status',
      label: '状态',
      type: 'status',
      options: ['待开始', '进行中', '已完成', '已归档'],
    };
    const kwDef: CardPropertyDef = { key: 'ai_keywords', label: 'AI 关键词', type: 'multi_select' };

    expect(runLocalPropertyAutofill(card1, { key: 'summary', label: '摘要', type: 'text' }, 'summary')).toBeTruthy();
    expect(runLocalPropertyAutofill(card1, { key: 'next', label: '下一步', type: 'text' }, 'action_item')).toContain('验证回调签名');
    expect(runLocalPropertyAutofill(card1, { key: 'priority', label: '优先级', type: 'priority', options: ['高', '中', '低'] }, 'priority')).toBe('高');
    expect(runLocalPropertyAutofill(card2, statusDef, 'status')).toBe('已完成');
    expect(Array.isArray(runLocalPropertyAutofill(card1, kwDef, 'keywords'))).toBe(true);

    // Batch with onlyEmpty: true skips card1 (already has status)
    const localBatch = await runBatchAutofill(
      [card1, card2],
      statusDef,
      'status',
      '',
      { mode: 'local', apiKey: '', model: 'local-crystal' },
      { onlyEmpty: true },
    );
    expect(localBatch.rows.length).toBe(1);
    expect(localBatch.rows[0].cardId).toBe('af_2');
    expect(localBatch.rows[0].after).toBe('已完成');

    // Remote batch enforces option validation
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '已完成' } }],
          model: 'gpt-4o-mini',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const remoteBatch = await runBatchAutofill(
      [card1, card2],
      statusDef,
      'status',
      '',
      { mode: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' },
      { onlyEmpty: false, fetchImpl: mockFetch },
    );
    expect(remoteBatch.usedRemote).toBe(true);
    expect(remoteBatch.rows.length).toBe(2);
    expect(remoteBatch.rows.every((r) => statusDef.options!.includes(String(r.after)))).toBe(true);
  });

  it('runs AI Knowledge Gardener diagnostics and applies all generated proposals cleanly without violating invariants', async () => {
    const { db: db0, aiLibId } = makeFixtureDb();
    const c1 = makeRichNoteCard({
      id: 'g1',
      libraryId: aiLibId,
      capturedDate: '2026-12-01 09:00',
      markdown: '# 大模型推理加速技术\n量化、剪枝、投机采样和 KV Cache 是大模型推理加速的核心手段。',
    });
    const c2 = makeRichNoteCard({
      id: 'g2',
      libraryId: aiLibId,
      capturedDate: '2026-12-02 09:00',
      markdown: '# 投机采样与 KV Cache 加速\n投机采样通过小模型草稿和大模型并行验证，配合 KV Cache 实现大模型推理加速。',
    });
    const c3 = makeRichNoteCard({
      id: 'g3',
      libraryId: aiLibId,
      capturedDate: '2026-12-03 09:00',
      markdown: '# 量化加速大模型推理\nINT4 与 FP8 量化大幅减少显存带宽压力，进一步提升 KV Cache 与大模型推理加速表现。',
    });
    const cDup = makeRichNoteCard({
      id: 'g4',
      libraryId: aiLibId,
      capturedDate: '2026-12-04 09:00',
      markdown: '# 大模型推理加速技术\n重复记录：量化、剪枝与投机采样加速推理。',
    });
    const cInbox = makeRichNoteCard({
      id: 'g_inbox',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-12-05 09:00',
      markdown: '# 人工智能推理随记\n大模型推理加速中 KV Cache 与量化收益显著。',
    });

    let db = insertCard(insertCard(insertCard(insertCard(insertCard(db0, c1), c2), c3), cDup), cInbox);
    db = updateCardMeta(db, c1.id, { aliases: ['LLM Inference'] });

    const report = analyzeKnowledgeHealth(db);
    expect(report.totalCards).toBe(5);
    expect(report.healthScore).toBeGreaterThanOrEqual(10);
    expect(report.healthScore).toBeLessThanOrEqual(100);
    expect(report.orphans.length).toBe(5);
    expect(report.duplicates.some((d) => d.reason === 'same_title')).toBe(true);
    expect(report.inboxSuggestions.some((i) => i.cardId === 'g_inbox' && i.suggestedLibraryId === aiLibId)).toBe(true);
    expect(report.clusters.length).toBeGreaterThanOrEqual(1);

    // Apply orphan link proposal
    const linkProp = buildOrphanLinkProposal(report.orphans);
    const linkRes = applyAiProposalToDb(db, linkProp, { defaultLibraryId: aiLibId });
    db = linkRes.db;
    expect(checkInvariants(db)).toEqual([]);

    // Apply inbox organize proposal
    const inboxProp = buildInboxOrganizeProposal(report.inboxSuggestions);
    const inboxRes = applyAiProposalToDb(db, inboxProp, { defaultLibraryId: aiLibId });
    db = inboxRes.db;
    expect(db.cards.find((c) => c.id === 'g_inbox')?.libraryId).toBe(aiLibId);
    expect(checkInvariants(db)).toEqual([]);

    // Synthesize & apply MOC card proposal (offline local engine)
    const { proposal: mocProp } = await synthesizeClusterMocProposal(
      db,
      report.clusters[0],
      { mode: 'local', apiKey: '', model: 'local-crystal' },
    );
    const mocRes = applyAiProposalToDb(db, mocProp, { defaultLibraryId: aiLibId });
    db = mocRes.db;
    expect(mocRes.createdCardIds.length).toBe(1);
    const createdMoc = db.cards.find((c) => c.id === mocRes.createdCardIds[0])!;
    expect(createdMoc.authorType).toBe('ai_synthesized');
    expect(createdMoc.aiMeta?.prompt).toBeTruthy();
    expect(createdMoc.aiMeta?.model).toBeTruthy();
    expect(checkInvariants(db)).toEqual([]);
  });
});
