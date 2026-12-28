/**
 * UX 体验打磨与 AI 学习/论文精读链路单元测试：
 * 1. cleanPreviewText：净化 Markdown 表格竖线/标题/引用符号，保留内联 #标签；
 * 2. selectCardLocations：保留 itemId 与 PDF 页码锚点（支持全应用精确溯源跳页）；
 * 3. updateInteractivePayload：离线修改交互卡标题与抽认卡题库且满足领域不变量；
 * 4. selectKnowledgeGraph：高频标签防稠密完全图（毛球图）退化；
 * 5. BUILTIN_AI_PROMPTS：包含论文精读 / 学习大纲 / 创新点挖掘等高频研究指令。
 */

import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_PROMPTS } from '@lumir/core/ai/prompts';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb } from '@lumir/core/domain/migrate';
import {
  createLibrary,
  createPdfExcerptCard,
  createView,
  emptyDb,
  insertCard,
  makeInteractiveCard,
  makeRichNoteCard,
  mountCardToView,
  setCardTitleStyle,
  setLibraryIcon,
  updateInteractivePayload,
} from '@lumir/core/domain/ops';
import { cleanPreviewText } from '@lumir/core/domain/richdoc';
import { selectCardLocations, selectKnowledgeGraph } from '@lumir/core/domain/selectors';

describe('UX 体验打磨核心不变量', () => {
  it('cleanPreviewText 清除 Markdown 表格竖线与语法噪音，同时保留内联 #标签', () => {
    const raw = [
      '## 论文对比表',
      '| 模型 | 显存占用 | 结论 |',
      '| --- | --- | --- |',
      '| **FlashAttention-2** | `O(N)` | 显著降低 HBM 访问 #论文精读 #注意力 |',
      '> 适合长上下文训练',
    ].join('\n');

    const cleaned = cleanPreviewText(raw);
    expect(cleaned).not.toContain('|');
    expect(cleaned).not.toContain('---');
    expect(cleaned).not.toContain('##');
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('`');
    expect(cleaned).toContain('FlashAttention-2');
    expect(cleaned).toContain('#论文精读');
    expect(cleaned).toContain('#注意力');
    expect(cleaned).toContain('适合长上下文训练');
  });

  it('selectCardLocations 携带精确 itemId 与 PDF 页码锚点', () => {
    let db = emptyDb();
    const { db: db1, library } = createLibrary(db, { title: 'AI 研究', icon: '🧠' });
    const { db: db2, view: pdfView } = createView(db1, {
      libraryId: library.id,
      title: 'Attention 精读',
      viewType: 'pdf',
      pdf: {
        assetId: 'asset_paper_1',
        fileName: 'attention.pdf',
        pageCount: 15,
        currentPage: 1,
      },
    });
    const { db: db3, view: boardView } = createView(db2, {
      libraryId: library.id,
      title: '论文灵感白板',
      viewType: 'board',
    });

    const excerpt = createPdfExcerptCard(db3, {
      viewId: pdfView.id,
      page: 7,
      doc: {
        version: 1,
        blocks: [{ type: 'paragraph', content: [{ type: 'text', text: '缩放点积注意力推导' }] }],
      },
    });
    expect(excerpt).not.toBeNull();
    db = excerpt!.db;

    const mounted = mountCardToView(db, boardView.id, excerpt!.card.id);
    expect(mounted.reason).toBe('ok');
    db = mounted.db;

    const locations = selectCardLocations(db, excerpt!.card.id);
    expect(locations.length).toBe(2);

    const pdfLoc = locations.find((l) => l.viewId === pdfView.id);
    expect(pdfLoc).toBeDefined();
    expect(pdfLoc!.itemId).toBe(excerpt!.item.id);
    expect(pdfLoc!.page).toBe(7);

    const boardLoc = locations.find((l) => l.viewId === boardView.id);
    expect(boardLoc).toBeDefined();
    expect(boardLoc!.itemId).toBeTruthy();
    expect(boardLoc!.page).toBeNull();
  });

  it('updateInteractivePayload 支持离线更新交互卡标题与抽认卡题库并保持不变量', () => {
    let db = emptyDb();
    const { db: db1, library } = createLibrary(db, { title: '深度学习', icon: '📚' });
    const card = makeInteractiveCard({
      title: '初始抽认卡',
      widgetType: 'flashcard_deck',
      state: { currentIndex: 0 },
      customConfig: {
        deck: {
          cards: [{ id: 'wgt_1', front: '什么是 Softmax？', back: '将 logits 归一化为概率分布' }],
        },
      },
      libraryId: library.id,
    });
    db = insertCard(db1, card);

    const updated = updateInteractivePayload(db, card.id, {
      title: 'Transformer 核心自测题库',
      customConfig: {
        deck: {
          cards: [
            { id: 'wgt_1', front: '什么是 Softmax？', back: '将 logits 归一化为概率分布' },
            { id: 'wgt_2', front: '为什么要除以 sqrt(d_k)？', back: '防止点积方差过大导致梯度消失' },
          ],
        },
      },
    });

    expect(checkInvariants(updated)).toEqual([]);
    const nextCard = updated.cards.find((c) => c.id === card.id);
    expect(nextCard?.cardType).toBe('interactive');
    if (nextCard?.cardType === 'interactive') {
      expect(nextCard.payload.title).toBe('Transformer 核心自测题库');
      expect(nextCard.payload.customConfig?.deck?.cards.length).toBe(2);
    }
  });

  it('selectKnowledgeGraph 对中高频标签自动稀疏化，避免毛球完全图', () => {
    let db = emptyDb();
    const { db: db1, library } = createLibrary(db, { title: 'AI 知识库', icon: '🧠' });
    db = db1;

    // 4 张卡共享 #小众标签 → 两两全连 C(4,2) = 6
    for (let i = 0; i < 4; i += 1) {
      db = insertCard(
        db,
        makeRichNoteCard({
          id: `crd_small_${i}`,
          libraryId: library.id,
          markdown: `## 小组卡片 ${i}\n讨论稀疏注意力 #小众标签`,
        }),
      );
    }

    // 9 张卡共享 #中频标签 → 链式稀疏连接 9 - 1 = 8（而非 C(9,2)=36）
    for (let i = 0; i < 9; i += 1) {
      db = insertCard(
        db,
        makeRichNoteCard({
          id: `crd_mid_${i}`,
          libraryId: library.id,
          markdown: `## 中频卡片 ${i}\n整理学习大纲 #中频标签`,
        }),
      );
    }

    // 15 张卡共享 #宽泛标签 → 自动忽略（0 条边，避免 C(15,2)=105 毛球）
    for (let i = 0; i < 15; i += 1) {
      db = insertCard(
        db,
        makeRichNoteCard({
          id: `crd_broad_${i}`,
          libraryId: library.id,
          markdown: `## 宽泛卡片 ${i}\n通用记录 #宽泛标签`,
        }),
      );
    }

    const graph = selectKnowledgeGraph(db, { includeTagEdges: true });
    const smallEdges = graph.edges.filter((e) => e.label === '#小众标签');
    const midEdges = graph.edges.filter((e) => e.label === '#中频标签');
    const broadEdges = graph.edges.filter((e) => e.label === '#宽泛标签');

    expect(smallEdges.length).toBe(6);
    expect(midEdges.length).toBe(8);
    expect(broadEdges.length).toBe(0);
  });

  it('内置 AI 指令库涵盖论文精读 / 学习大纲 / 创新点挖掘', () => {
    const commands = new Set(BUILTIN_AI_PROMPTS.map((p) => p.command));
    expect(commands.has('paper')).toBe(true);
    expect(commands.has('outline')).toBe(true);
    expect(commands.has('idea')).toBe(true);
  });

  it('Lumir 2.0：setCardTitleStyle / setLibraryIcon 与迁移持久化保持不变量', () => {
    let db = emptyDb();
    const { db: db1, library } = createLibrary(db, { title: '系统研究', icon: '📘' });
    const card = makeRichNoteCard({
      id: 'crd_lumir2_style',
      libraryId: library.id,
      markdown: '# 架构演进记录\n正文内容',
    });
    db = insertCard(db1, card);
    db = setCardTitleStyle(db, card.id, { titleColor: 'blue', titleAlign: 'center' });
    db = setLibraryIcon(db, library.id, '🧭');
    db = {
      ...db,
      prefs: {
        ...db.prefs,
        enableTasksHub: false,
        enableCalendarView: false,
        enableFlashcardsReview: false,
        showTagTreeInSidebar: false,
        showNotesInSidebarTree: true,
        showAiInSidebar: false,
        enableDailyReview: true,
        enableGraphView: true,
        enableDatabaseViews: true,
      },
    };

    expect(checkInvariants(db)).toEqual([]);

    const roundTripped = normalizeDb(JSON.parse(JSON.stringify(db)));
    expect(checkInvariants(roundTripped)).toEqual([]);

    const nextLib = roundTripped.libraries.find((l) => l.id === library.id);
    expect(nextLib?.icon).toBe('🧭');

    const nextCard = roundTripped.cards.find((c) => c.id === card.id);
    expect(nextCard?.titleColor).toBe('blue');
    expect(nextCard?.titleAlign).toBe('center');

    expect(roundTripped.prefs.enableTasksHub).toBe(false);
    expect(roundTripped.prefs.enableCalendarView).toBe(false);
    expect(roundTripped.prefs.enableFlashcardsReview).toBe(false);
    expect(roundTripped.prefs.showTagTreeInSidebar).toBe(false);
    expect(roundTripped.prefs.showNotesInSidebarTree).toBe(true);
    expect(roundTripped.prefs.showAiInSidebar).toBe(false);
    expect(roundTripped.prefs.enableDailyReview).toBe(true);
    expect(roundTripped.prefs.enableGraphView).toBe(true);
    expect(roundTripped.prefs.enableDatabaseViews).toBe(true);
  });
});
