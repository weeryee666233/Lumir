import { describe, expect, it } from 'vitest';
import { assertInvariants } from '@/domain/invariants';
import {
  createBoardSection,
  createLibrary,
  createView,
  emptyDb,
  extractBlocksToNewCard,
  inlineCardEmbedToSection,
  insertCard,
  makeNoteCard,
  mountCardToView,
  splitCardIntoCards,
  updateBoardSection,
} from '@/domain/ops';
import {
  blocksFromMarkdown,
  computeFoldedBlocks,
  docStats,
  extractPartialDoc,
  findCollapsedHeadingsHidingBlock,
  findEnclosingHeadingId,
  getHeadingSectionRange,
  hasSectionBlocks,
  listCardReferenceTargets,
  listHeadingFoldTargets,
  markdownFromBlocks,
  normalizeRichDoc,
} from '@/domain/richdoc';
import {
  clearSavedCollapsedHeadings,
  getSavedCollapsedHeadings,
  saveCollapsedHeadings,
} from '@/app/headingFoldMemory';
import { selectBoardSections, selectCardBacklinks } from '@/domain/selectors';
import { isNoteCard, type RichBlock } from '@/domain/types';

function makeBaseDb() {
  const libRes = createLibrary(emptyDb(), { title: '研究库', icon: '🔬' });
  const boardRes = createView(libRes.db, {
    libraryId: libRes.library.id,
    title: '研究白板',
    viewType: 'board',
  });
  return { db: boardRes.db, lib: libRes.library, board: boardRes.view };
}

describe('卡片标题章节（Heading-as-Section）：零缩进、纯净 Markdown 与折叠范围', () => {
  it('按 H2 → H3 自动计算章节管辖范围，导出纯净标准 Markdown', () => {
    const blocks: RichBlock[] = [
      { id: 'h1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '架构笔记' }] },
      { id: 'h2_core', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '核心原语' }] },
      { id: 'p1', type: 'paragraph', content: [{ type: 'text', text: '卡片扁平，标题即章节。' }] },
      { id: 'h3_tradeoff', type: 'heading', props: { level: 3 }, content: [{ type: 'text', text: '设计取舍' }] },
      { id: 'p2', type: 'paragraph', content: [{ type: 'text', text: '零列表缩进，100% 原生 Markdown。' }] },
      { id: 'h2_next', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '下一步' }] },
      { id: 'p3', type: 'paragraph', content: [{ type: 'text', text: '落地测试。' }] },
    ];

    const normalized = normalizeRichDoc({ version: 1, blocks })!;
    expect(hasSectionBlocks(normalized)).toBe(true);

    // H2 管辖到下一个 H2 之前（含嵌套 H3）
    const range = getHeadingSectionRange(normalized.blocks, 'h2_core')!;
    expect(range.title).toBe('核心原语');
    expect(range.bodyBlockIds).toEqual(['p1', 'h3_tradeoff', 'p2']);

    // H3 仅管辖到下一个同级或更高级标题（h2_next）之前
    const subRange = getHeadingSectionRange(normalized.blocks, 'h3_tradeoff')!;
    expect(subRange.bodyBlockIds).toEqual(['p2']);

    // Markdown 纯净无 HTML 注释
    const md = markdownFromBlocks(normalized.blocks);
    expect(md).toContain('## 核心原语');
    expect(md).toContain('### 设计取舍');
    expect(md).not.toContain('lumir:section');

    const stats = docStats(normalized);
    expect(stats.outline.map((o) => o.text)).toEqual(['架构笔记', '核心原语', '设计取舍', '下一步']);
  });

  it('兼容历史显式 section 块：normalizeRichDoc 自动展平为平铺 H2/H3 标题（零缩进）', () => {
    const legacyDoc = {
      version: 1,
      blocks: [
        {
          id: 'sec_old',
          type: 'section',
          props: { color: 'amber', collapsed: false },
          content: [{ type: 'text', text: '旧区块' }],
          children: [
            { id: 'p_old', type: 'paragraph', content: [{ type: 'text', text: '正文' }] },
          ],
        },
      ],
    };
    const normalized = normalizeRichDoc(legacyDoc)!;
    expect(normalized.blocks.length).toBe(2);
    expect(normalized.blocks[0].type).toBe('heading');
    expect(normalized.blocks[0].props?.level).toBe(2);
    expect(normalized.blocks[1].id).toBe('p_old');
  });

  it('可折叠标题：按层级计算隐藏块子树、光标进入自动展开边界与快捷键定位所属标题', () => {
    const blocks: RichBlock[] = [
      { id: 'h1_title', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '卡片主标题' }] },
      { id: 'p_intro', type: 'paragraph', content: [{ type: 'text', text: '导语' }] },
      { id: 'h2_a', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '章节 A' }] },
      {
        id: 'li_1',
        type: 'bulletListItem',
        content: [{ type: 'text', text: '父列表项' }],
        children: [{ id: 'li_1_child', type: 'bulletListItem', content: [{ type: 'text', text: '子列表项' }] }],
      },
      { id: 'h3_sub', type: 'heading', props: { level: 3 }, content: [{ type: 'text', text: '子节 A.1' }] },
      { id: 'p_sub', type: 'paragraph', content: [{ type: 'text', text: '子节正文' }] },
      { id: 'h2_b', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '空章节 B' }] },
    ];

    const targets = listHeadingFoldTargets(blocks, { skipFirstHeading: true });
    expect(targets.map((t) => `${t.id}:${t.bodyCount}`)).toEqual(['h2_a:3', 'h3_sub:1', 'h2_b:0']);

    // 折叠章节 A 时，连同子列表嵌套项和子节 A.1 及其正文一并隐藏
    const folded = computeFoldedBlocks(blocks, new Set(['h2_a']), { skipFirstHeading: true });
    expect(folded.collapsedCounts.get('h2_a')).toBe(3);
    expect(Array.from(folded.hiddenBlockIds)).toEqual(['li_1', 'li_1_child', 'h3_sub', 'p_sub']);
    expect(folded.hiddenBlockIds.has('h2_b')).toBe(false);

    // 光标停在已折叠标题本身时不自动展开（允许就地改标题）；落入被折叠正文/嵌套子项时触发自动展开
    expect(
      findCollapsedHeadingsHidingBlock(blocks, new Set(['h2_a']), 'h2_a', {
        skipFirstHeading: true,
        includeSelf: false,
      }),
    ).toEqual([]);
    expect(
      findCollapsedHeadingsHidingBlock(blocks, new Set(['h2_a']), 'h2_a', {
        skipFirstHeading: true,
        includeSelf: true,
      }),
    ).toEqual(['h2_a']);
    expect(
      findCollapsedHeadingsHidingBlock(blocks, new Set(['h2_a']), 'li_1_child', {
        skipFirstHeading: true,
        includeSelf: false,
      }),
    ).toEqual(['h2_a']);

    // 快捷键定位所属标题
    expect(findEnclosingHeadingId(blocks, 'p_intro', { skipFirstHeading: true })).toBeNull();
    expect(findEnclosingHeadingId(blocks, 'li_1_child', { skipFirstHeading: true })).toBe('h2_a');
    expect(findEnclosingHeadingId(blocks, 'p_sub', { skipFirstHeading: true })).toBe('h3_sub');
    expect(findEnclosingHeadingId(blocks, 'h2_b', { skipFirstHeading: true })).toBe('h2_b');

    // 折叠态内存记忆可读写与清除
    clearSavedCollapsedHeadings('card_fold_test');
    expect(getSavedCollapsedHeadings('card_fold_test').size).toBe(0);
    saveCollapsedHeadings('card_fold_test', new Set(['h2_a', 'h3_sub']));
    expect(Array.from(getSavedCollapsedHeadings('card_fold_test'))).toEqual(['h2_a', 'h3_sub']);
    clearSavedCollapsedHeadings('card_fold_test');
    expect(getSavedCollapsedHeadings('card_fold_test').size).toBe(0);
  });
});

describe('局部引用（Partial Reference）与自愈截取', () => {
  it('能列出卡片内的子标题 / 表格锚点，并精确截取局部文档与自愈匹配', () => {
    const doc = {
      version: 1 as const,
      blocks: [
        { id: 'title_1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: 'LLM 推理综述' }] },
        { id: 'h2_kv', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: 'KV Cache 优化' }] },
        { id: 'p_kv', type: 'paragraph', content: [{ type: 'text', text: 'PagedAttention 减少显存碎片。' }] },
        { id: 'h2_quant', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '量化方案' }] },
        { id: 'p_q1', type: 'paragraph', content: [{ type: 'text', text: 'INT4 AWQ 保真度高。' }] },
        {
          id: 'tbl_1',
          type: 'table',
          content: {
            type: 'tableContent' as const,
            headerRows: 1,
            rows: [
              { cells: [[{ type: 'text', text: '方法' }], [{ type: 'text', text: '显存' }]] },
              { cells: [[{ type: 'text', text: 'FP16' }], [{ type: 'text', text: '14GB' }]] },
            ],
          },
        },
        { id: 'h2_next', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '结论' }] },
        { id: 'p_end', type: 'paragraph', content: [{ type: 'text', text: '按场景权衡。' }] },
      ],
    };

    const targets = listCardReferenceTargets(doc);
    expect(targets.map((t) => `${t.kind}:${t.blockId}`)).toEqual([
      'heading:h2_kv',
      'heading:h2_quant',
      'block:tbl_1',
      'heading:h2_next',
    ]);

    const headingSlice = extractPartialDoc(doc, { blockId: 'h2_quant', scope: 'section' });
    expect(headingSlice.found).toBe(true);
    expect(headingSlice.doc.blocks.map((b) => b.id)).toEqual(['p_q1', 'tbl_1']);

    const tableSlice = extractPartialDoc(doc, { blockId: 'tbl_1', scope: 'block' });
    expect(tableSlice.found).toBe(true);
    expect(tableSlice.doc.blocks.map((b) => b.id)).toEqual(['tbl_1']);

    const healed = extractPartialDoc(doc, {
      blockId: 'deleted_old_id',
      anchorLabel: 'KV Cache 优化',
      scope: 'section',
    });
    expect(healed.found).toBe(true);
    expect(healed.resolvedBlockId).toBe('h2_kv');
    expect(healed.doc.blocks.map((b) => b.id)).toEqual(['p_kv']);
  });

  it('支持局部 cardLink 与局部 cardEmbed 的 Markdown 序列化、反解析与反向链接索引', () => {
    const md = [
      '参考 [[综述#KV Cache 优化|card:c_target#h2_kv]] 与单块 [[综述#表格|card:c_target#tbl_1~block]]',
      '',
      '![[综述#KV Cache 优化|card:c_target#h2_kv]]',
    ].join('\n');

    const blocks = blocksFromMarkdown(md);
    const roundTrip = markdownFromBlocks(blocks);
    expect(roundTrip).toContain('[[综述#KV Cache 优化|card:c_target#h2_kv]]');
    expect(roundTrip).toContain('[[综述#表格|card:c_target#tbl_1~block]]');
    expect(roundTrip).toContain('![[综述#KV Cache 优化|card:c_target#h2_kv]]');

    const { db: baseDb, lib } = makeBaseDb();
    const targetCard = makeNoteCard({
      id: 'c_target',
      libraryId: lib.id,
      doc: {
        version: 1,
        blocks: [
          { id: 'h2_kv', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: 'KV Cache 优化' }] },
          { id: 'p1', type: 'paragraph', content: [{ type: 'text', text: '细节' }] },
        ],
      },
    });
    const hostCard = makeNoteCard({
      id: 'c_host',
      libraryId: lib.id,
      doc: { version: 1, blocks },
    });
    let db = insertCard(baseDb, targetCard);
    db = insertCard(db, hostCard);
    assertInvariants(db);

    const backlinks = selectCardBacklinks(db, targetCard.id);
    expect(backlinks.mentions.length).toBe(1);
    expect(backlinks.mentions[0].sourceCard.id).toBe(hostCard.id);
  });
});

describe('卡片拆分、内联吸收与白板独立折叠', () => {
  it('支持把 H2 章节拆为独立卡片（原地留内嵌），以及反向内联吸收回 H2 标题章节', () => {
    const { db: baseDb, lib } = makeBaseDb();
    const source = makeNoteCard({
      libraryId: lib.id,
      doc: {
        version: 1,
        blocks: [
          { id: 'h1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '主笔记' }] },
          { id: 'h2_a', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '子主题 A' }] },
          { id: 'p_a', type: 'paragraph', content: [{ type: 'text', text: '这是子主题 A 的独立论点。' }] },
          { id: 'h2_b', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '子主题 B' }] },
          { id: 'p_b', type: 'paragraph', content: [{ type: 'text', text: '留在原卡的内容。' }] },
        ],
      },
    });
    let db = insertCard(baseDb, source);

    const extracted = extractBlocksToNewCard(db, source.id, {
      sourceBlockId: 'h2_a',
      replaceMode: 'embed',
    });
    expect(extracted).not.toBeNull();
    db = extracted!.db;
    assertInvariants(db);

    const updatedSource = db.cards.find((c) => c.id === source.id)!;
    const embedBlock = isNoteCard(updatedSource)
      ? updatedSource.payload.doc.blocks.find((b) => b.type === 'cardEmbed')
      : undefined;
    expect(embedBlock?.props?.cardId).toBe(extracted!.newCardId);
    expect(isNoteCard(updatedSource) && updatedSource.payload.doc.blocks.some((b) => b.id === 'p_a')).toBe(false);
    expect(isNoteCard(updatedSource) && updatedSource.payload.doc.blocks.some((b) => b.id === 'h2_b')).toBe(true);

    // 反向内联吸收回平铺标题章节（原卡安全保留）
    db = inlineCardEmbedToSection(db, source.id, embedBlock!.id!);
    assertInvariants(db);
    const afterInline = db.cards.find((c) => c.id === source.id)!;
    if (isNoteCard(afterInline)) {
      const headings = afterInline.payload.doc.blocks.filter((b) => b.type === 'heading');
      expect(headings.some((h) => h.props?.level === 2 && JSON.stringify(h.content).includes('子主题 A'))).toBe(true);
    }
    expect(db.cards.some((c) => c.id === extracted!.newCardId && c.triageStatus !== 'trashed')).toBe(true);
  });

  it('支持按 H2 批量拆分长卡，并将原卡转为内嵌总览卡', () => {
    const { db: baseDb, lib } = makeBaseDb();
    const longCard = makeNoteCard({
      libraryId: lib.id,
      doc: {
        version: 1,
        blocks: [
          { id: 'h1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '读书总览' }] },
          { id: 'h2_1', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '第一章' }] },
          { id: 'p1', type: 'paragraph', content: [{ type: 'text', text: '第一章重点' }] },
          { id: 'h2_2', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '第二章' }] },
          { id: 'p2', type: 'paragraph', content: [{ type: 'text', text: '第二章重点' }] },
        ],
      },
    });
    let db = insertCard(baseDb, longCard);

    const res = splitCardIntoCards(db, longCard.id, { replaceMode: 'embed' });
    expect(res).not.toBeNull();
    expect(res!.createdCardIds.length).toBe(2);
    db = res!.db;
    assertInvariants(db);

    const overview = db.cards.find((c) => c.id === longCard.id)!;
    if (isNoteCard(overview)) {
      const embeds = overview.payload.doc.blocks.filter((b) => b.type === 'cardEmbed');
      expect(embeds.length).toBe(2);
    }
  });

  it('白板分区支持独立折叠态，收拢高度并保留卡片总数统计', () => {
    const { db: baseDb, lib, board } = makeBaseDb();
    const c1 = makeNoteCard({
      libraryId: lib.id,
      doc: { version: 1, blocks: [{ id: 'b1', type: 'paragraph', content: [{ type: 'text', text: '论据一' }] }] },
    });
    let db = insertCard(baseDb, c1);
    const secRes = createBoardSection(db, { viewId: board.id, title: '总论', x: 60, y: 60, color: 'indigo' });
    db = secRes.db;
    const sec = secRes.section!;
    db = mountCardToView(db, board.id, c1.id, { sectionId: sec.id, x: 90, y: 110 }).db;

    db = updateBoardSection(db, sec.id, { collapsed: true });
    assertInvariants(db);
    const groups = selectBoardSections(db, board.id);
    const collapsed = groups.find((g) => g.section.id === sec.id)!;
    expect(collapsed.section.collapsed).toBe(true);
    expect(collapsed.totalCardCount).toBe(1);
    expect(collapsed.bounds.height).toBeLessThan(80);
  });
});
