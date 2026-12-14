import { describe, expect, it } from 'vitest';
import { checkInvariants } from '@/domain/invariants';
import {
  addBinding,
  addBoardEdge,
  addSiblingViewNode,
  addViewColumn,
  addViewEdge,
  addViewNode,
  appendRowToBoundTable,
  appendTableRow,
  createBoardSection,
  createLibrary,
  createLibraryFolder,
  createMindmapSkeletonFromBoard,
  createUncategorizedLibrary,
  createView,
  deleteBoardSection,
  deleteLibrary,
  deleteLibraryFolder,
  deleteView,
  deleteViewNode,
  emptyDb,
  flattenMindmapToBoard,
  groupBoardItemsIntoSection,
  insertCard,
  makeInteractiveCard,
  makeNoteCard,
  makeNoteCardFromTable,
  makeRichNoteCard,
  mountCardToView,
  moveBoardItem,
  moveBoardItemsBatch,
  moveBoardItemToSection,
  moveBoardSectionTo,
  moveCardToLibrary,
  moveCardToFolder,
  moveLibraryFolder,
  moveViewToFolder,
  moveKanbanCard,
  moveKanbanItems,
  normalizeViewItems,
  patchViewConfig,
  recentCards,
  recomputeTriage,
  removeBinding,
  removeBoardEdge,
  removeCard,
  removeViewColumn,
  removeViewEdge,
  renameBoardSection,
  renameLibrary,
  renameLibraryFolder,
  renameView,
  renameViewNode,
  resolveBoundTableBlock,
  reverseBoardEdge,
  setCardPinned,
  setPrefs,
  setViewViewport,
  tidyBoardSection,
  toggleViewNodeCollapsed,
  unmountViewItem,
  updateBoardEdge,
  updateBoardSection,
  updateCardDoc,
  updateTableCell,
  updateWidgetState,
} from '@/domain/ops';
import {
  selectCard,
  selectCardsInFolder,
  selectFolderCardCount,
  selectFolderPath,
  selectFolderViewCount,
  selectInboxCount,
  selectKanbanColumns,
  selectLibraryFolders,
  selectLibraryFolderTree,
  selectView,
  selectViewCardItem,
  selectViewsInFolder,
} from '@/domain/selectors';
import {
  docFromPlainText,
  listTableBlocks,
  tableBlockFromRows,
  tableBlockRows,
  tableCellText,
} from '@/domain/richdoc';
import {
  DEFAULT_KANBAN_COLUMNS,
  DEFAULT_SECTION_COLOR,
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  SCHEMA_VERSION,
  SECTION_COLORS,
  UNCATEGORIZED_LIB_ID,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  sectionRect,
  viewColumns,
  viewEdges,
  type CrystalDb,
  type NoteCard,
  type RichBlock,
  type SectionColor,
  type ViewCardItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type WorkspaceView,
} from '@/domain/types';

const TODAY = '2026-11-16';

/** 每个 op 之后都验收一遍不变量（lead 的 invariants.ts 是唯一验收口径）。 */
function expectValid(db: CrystalDb): void {
  expect(checkInvariants(db)).toEqual([]);
}

function textCard(markdown: string, libraryId?: string, capturedDate = `${TODAY} 09:00`): NoteCard {
  return makeRichNoteCard({ markdown, libraryId, capturedDate });
}

function rootOf(db: CrystalDb, viewId: string): ViewNodeItem {
  const root = db.viewItems.find(
    (item): item is ViewNodeItem =>
      isViewNodeItem(item) && item.viewId === viewId && item.parentItemId === null,
  );
  if (!root) throw new Error(`视图 ${viewId} 没有根分支`);
  return root;
}

/** 一个主库 + 它默认的两张视图（白板「整理白板」+ 导图「知识导图」）。 */
function libraryFixture() {
  const created = createLibrary(emptyDb(), { title: 'AI 推理架构', id: 'lib_ai', icon: '⚡' });
  const board = created.views.find((view) => view.viewType === 'board')!;
  const mindmap = created.views.find((view) => view.viewType === 'mindmap')!;
  return {
    db: created.db,
    library: created.library,
    board,
    mindmap,
    root: rootOf(created.db, mindmap.id),
  };
}

function viewById(db: CrystalDb, viewId: string): WorkspaceView {
  const view = db.views.find((item) => item.id === viewId);
  if (!view) throw new Error(`视图不存在 ${viewId}`);
  return view;
}

/** v5：连线住在 `view.config.edges`（旧 `view.edges` 只读兼容，测试不再直接读它）。 */
function edgesOf(db: CrystalDb, viewId: string) {
  return viewEdges(viewById(db, viewId));
}

/** v5：看板列住在 `view.config.columns`（缺省回落默认三列）。 */
function columnsOf(db: CrystalDb, viewId: string): string[] {
  return viewColumns(viewById(db, viewId));
}

function boardItem(db: CrystalDb, viewId: string, cardId: string): ViewCardItem {
  const item = selectViewCardItem(db, viewId, cardId);
  if (!item) throw new Error(`卡片 ${cardId} 没有挂在视图 ${viewId}`);
  return item;
}

function sectionOf(db: CrystalDb, sectionId: string): ViewSectionItem {
  const section = db.viewItems.find(
    (item): item is ViewSectionItem => isViewSectionItem(item) && item.id === sectionId,
  );
  if (!section) throw new Error(`分区不存在 ${sectionId}`);
  return section;
}

/** 按 id 取导图分支（带窄化，避免 `.find(...)?.title` 落到联合类型上）。 */
function nodeIn(db: CrystalDb, itemId: string): ViewNodeItem | undefined {
  const item = db.viewItems.find((entry) => entry.id === itemId);
  return item && isViewNodeItem(item) ? item : undefined;
}

// ---------------------------------------------------------------------------
// 基础
// ---------------------------------------------------------------------------

describe('基础：空库 / 系统主库 / 卡片构造', () => {
  it('emptyDb 只有系统库「未归类」，且本身满足不变量', () => {
    const db = emptyDb();
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    expect(db.libraries).toHaveLength(1);
    expect(db.libraries[0]).toMatchObject({
      id: UNCATEGORIZED_LIB_ID,
      title: '未归类',
      icon: '📥',
      isSystem: true,
    });
    expect(db.views).toEqual([]);
    expect(db.viewItems).toEqual([]);
    expect(db.cards).toEqual([]);
    expect(db.prefs.activeTab).toBe('cards');
    expect(db.prefs.activeLibraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(db.prefs.captureTarget).toBe('vault');
    expectValid(db);
  });

  it('createUncategorizedLibrary 返回合法系统库（sortOrder 是 8 位分数索引）', () => {
    const library = createUncategorizedLibrary();
    expect(library.id).toBe(UNCATEGORIZED_LIB_ID);
    expect(library.isSystem).toBe(true);
    expect(library.icon).toBe('📥');
    expect(library.sortOrder).toHaveLength(8);
  });

  it('卡片构造器接受 libraryId，并按「未归类」推导整理态', () => {
    const inbox = makeNoteCard({ doc: docFromPlainText('随手记一条') });
    expect(inbox.libraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(inbox.triageStatus).toBe('inbox');
    expect(inbox.capturedDate).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

    const curated = makeNoteCard({ doc: docFromPlainText('归入主库'), libraryId: 'lib_ai' });
    expect(curated.libraryId).toBe('lib_ai');
    expect(curated.triageStatus).toBe('curated');
  });

  it('makeRichNoteCard 一次产出 text / md / doc 三个投影；无正文输入回落成纯文本', () => {
    const card = makeRichNoteCard({ markdown: '# 采购结论\n\n- H200 优先' });
    expect(card.cardType).toBe('note');
    expect(card.payload.doc.blocks.map((block) => block.type)).toEqual([
      'heading',
      'bulletListItem',
    ]);
    expect(card.payload.text).toContain('H200 优先');
    expect(card.payload.md).toContain('# 采购结论');

    const dividerOnly = makeRichNoteCard({ markdown: '---' });
    expect(dividerOnly.payload.doc.blocks.map((block) => block.type)).toEqual(['paragraph']);
  });

  it('makeNoteCardFromTable 产出「标题 heading + 表格块」；makeInteractiveCard 保留生成器信息', () => {
    const tableCard = makeNoteCardFromTable({
      title: '推理模型参数',
      columns: ['模型', '显存'],
      rows: [['H100', '80GB']],
    });
    expect(tableCard.payload.doc.blocks.map((block) => block.type)).toEqual(['heading', 'table']);
    const table = listTableBlocks(tableCard.payload.doc.blocks)[0];
    expect(tableBlockRows(table)).toEqual([
      ['模型', '显存'],
      ['H100', '80GB'],
    ]);

    const widget = makeInteractiveCard({
      title: '测算器',
      widgetType: 'decision_simulator',
      items: [{ name: 'A', scoreA: 1, scoreB: 2 }],
      generator: 'local',
      prompt: '比较方案',
    });
    expect(widget.payload.customConfig?.items).toHaveLength(1);
    expect(widget.payload.customConfig?.generator).toBe('local');
    expect(widget.cardType).toBe('interactive');
  });

  it('recomputeTriage：inbox ⇔ 未归类；trashed 保持不动；无变化时引用相等', () => {
    const { db: base } = libraryFixture();
    const inboxCard = textCard('未归类卡', undefined);
    const curatedCard = textCard('已在主库', 'lib_ai');
    let db = insertCard(base, inboxCard);
    db = insertCard(db, curatedCard);
    // 人为制造错误缓存列：验证 recomputeTriage 会按主库纠正
    db = {
      ...db,
      cards: db.cards.map((card) => {
        if (card.id === inboxCard.id) return { ...card, triageStatus: 'curated' as const };
        if (card.id === curatedCard.id) return { ...card, triageStatus: 'inbox' as const };
        return card;
      }),
    };
    expect(recomputeTriage(db)).not.toBe(db);
    const fixed = recomputeTriage(db);
    expect(selectCard(fixed, inboxCard.id)?.triageStatus).toBe('inbox');
    expect(selectCard(fixed, curatedCard.id)?.triageStatus).toBe('curated');
    expect(recomputeTriage(fixed)).toBe(fixed);

    // trashed 不参与推导：即便归属未归类也保持 trashed
    const trashedDb: CrystalDb = {
      ...fixed,
      cards: fixed.cards.map((card) =>
        card.id === inboxCard.id ? { ...card, triageStatus: 'trashed' as const } : card,
      ),
    };
    expect(selectCard(recomputeTriage(trashedDb), inboxCard.id)?.triageStatus).toBe('trashed');
  });

  it('setPrefs 浅合并 prefs，不碰其它集合', () => {
    const db = emptyDb();
    const next = setPrefs(db, { activeTab: 'views', activeViewId: 'view_x' });
    expect(next.prefs).toMatchObject({ activeTab: 'views', activeViewId: 'view_x' });
    expect(next.cards).toBe(db.cards);
    expect(next.libraries).toBe(db.libraries);
  });

  it('insertCard 置顶插入、不自动挂视图；重复 id 原样返回；主库不存在兜底未归类', () => {
    const { db: base } = libraryFixture();
    const first = textCard('第一张', 'lib_ai');
    const db = insertCard(base, first);
    expect(db.cards[0].id).toBe(first.id);
    // 只插卡：唯一新增的视图项仍是导图根节点
    expect(db.viewItems).toHaveLength(1);

    const second = textCard('第二张', 'lib_ai');
    const withSecond = insertCard(db, second);
    expect(withSecond.cards[0].id).toBe(second.id);
    expect(insertCard(withSecond, first)).toBe(withSecond);

    // 手滑写了个不存在的主库：兜底回「未归类」，不产生非法 libraryId
    const orphan = insertCard(withSecond, textCard('孤儿卡', 'lib_missing'));
    expect(orphan.cards[0].libraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(orphan.cards[0].triageStatus).toBe('inbox');
    expectValid(orphan);
  });
});

// ---------------------------------------------------------------------------
// 卡片编辑
// ---------------------------------------------------------------------------

describe('卡片编辑', () => {
  function paragraph(text: string): RichBlock {
    return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] };
  }

  it('updateCardDoc 一次写三投影；空文档被拒绝；只有图片的文档可以保存', () => {
    const db = insertCard(emptyDb(), textCard('旧文本'));
    const cardId = db.cards[0].id;

    const next = updateCardDoc(db, cardId, [paragraph(' 新正文 ')]);
    expect(next).not.toBe(db);
    const updated = selectCard(next, cardId);
    expect(updated?.cardType).toBe('note');
    if (updated?.cardType !== 'note') return;
    expect(updated.payload.text).toBe('新正文');
    expect(updated.payload.md).toBe('新正文');
    expectValid(next);

    // 空块 / 只有空段落 → 返回原快照（引用相等）
    expect(updateCardDoc(next, cardId, [])).toBe(next);
    expect(updateCardDoc(next, cardId, [paragraph('')])).toBe(next);

    const imageOnly = updateCardDoc(next, cardId, [
      { type: 'image', props: { url: 'https://example.com/a.png', caption: '架构图' } },
    ]);
    expect(imageOnly).not.toBe(next);
    const imageCard = selectCard(imageOnly, cardId);
    if (imageCard?.cardType !== 'note') return;
    expect(imageCard.payload.text).toBe('架构图');
    expect(imageCard.payload.md).toContain('https://example.com/a.png');
    expectValid(imageOnly);
  });

  it('updateCardDoc 不作用于交互卡（形态不匹配是 no-op）', () => {
    const widget = makeInteractiveCard({ title: '测算器', widgetType: 'vram_calculator' });
    const db = insertCard(emptyDb(), widget);
    expect(updateCardDoc(db, widget.id, [paragraph('写进交互卡')])).toBe(db);
  });

  it('updateTableCell / appendTableRow 通过表格块 id 改文档并重算投影', () => {
    const card = makeNoteCardFromTable({
      title: '参数',
      columns: ['型号', '显存'],
      rows: [['H100', '80GB']],
      capturedDate: `${TODAY} 09:00`,
    });
    const blockId = listTableBlocks(card.payload.doc.blocks)[0].id!;
    let db = insertCard(emptyDb(), card);

    db = appendTableRow(db, card.id, blockId, ['H200', '141GB']);
    let updated = selectCard(db, card.id);
    if (updated?.cardType !== 'note') throw new Error('card 形态不对');
    let table = listTableBlocks(updated.payload.doc.blocks)[0];
    expect(tableBlockRows(table)).toEqual([
      ['型号', '显存'],
      ['H100', '80GB'],
      ['H200', '141GB'],
    ]);

    db = updateTableCell(db, card.id, blockId, 1, 1, '141GB SXM');
    updated = selectCard(db, card.id);
    if (updated?.cardType !== 'note') throw new Error('card 形态不对');
    table = listTableBlocks(updated.payload.doc.blocks)[0];
    expect(tableCellText(table, 1, 1)).toBe('141GB SXM');
    expect(updated.payload.text).toContain('141GB SXM');
    expectValid(db);
  });

  it('setCardPinned 只记录置顶时刻；取消时移除字段，内容 / 主库 / 挂载不变', () => {
    const card = makeRichNoteCard({ markdown: '置顶测试卡片', libraryId: UNCATEGORIZED_LIB_ID });
    const db = insertCard(emptyDb(), card);

    const pinned = setCardPinned(db, card.id, true, 1_700_000_000_000);
    const pinnedCard = selectCard(pinned, card.id);
    expect(pinnedCard?.pinnedAt).toBe(1_700_000_000_000);
    expect(pinnedCard?.payload).toEqual(card.payload);
    expect(pinnedCard?.libraryId).toBe(card.libraryId);
    // 置顶不是编辑：不触发 updatedAt / 整理态 / 视图挂载的变化
    expect(pinnedCard?.updatedAt).toBe(card.updatedAt);
    expect(pinned.viewItems).toEqual(db.viewItems);
    expectValid(pinned);

    // 重复置顶同一时刻 = no-op（避免多余的历史快照）
    expect(setCardPinned(pinned, card.id, true, 1_700_000_000_000)).toBe(pinned);
    // 未知卡片 no-op
    expect(setCardPinned(pinned, 'crd_missing', true, 123)).toBe(pinned);

    const unpinned = setCardPinned(pinned, card.id, false);
    const restored = selectCard(unpinned, card.id);
    expect(restored && 'pinnedAt' in restored).toBe(false);
    expect(restored?.payload).toEqual(card.payload);
    expect(restored?.updatedAt).toBe(card.updatedAt);
    expectValid(unpinned);
  });

  it('updateWidgetState 手改 AI 卡只标记 editedByHuman，不洗白血统', () => {
    const widget = makeInteractiveCard({
      title: '测算器',
      widgetType: 'vram_calculator',
      authorType: 'ai_synthesized',
      aiMeta: { prompt: '生成测算器', sourceCardIds: [], model: 'local-craftsman' },
    });
    const db = insertCard(emptyDb(), widget);
    const next = updateWidgetState(db, widget.id, { paramsB: 70, contextK: 32 });
    const card = selectCard(next, widget.id);
    expect(card?.authorType).toBe('ai_synthesized');
    expect(card?.aiMeta?.editedByHuman).toBe(true);
    expect(card?.aiMeta?.prompt).toBe('生成测算器');
    if (card?.cardType === 'interactive') expect(card.payload.state.paramsB).toBe(70);
    expectValid(next);
  });
});

// ---------------------------------------------------------------------------
// 删除卡片：级联
// ---------------------------------------------------------------------------

describe('removeCard 级联', () => {
  it('删卡同时清掉所有视图项 / 白板连线 / 绑定', () => {
    const { db: base, board, mindmap } = libraryFixture();
    const target = makeNoteCardFromTable({
      title: '对照表',
      columns: ['方案', '显存'],
      rows: [['A', '1']],
      libraryId: 'lib_ai',
      capturedDate: `${TODAY} 09:00`,
    });
    const widget = makeInteractiveCard({
      title: '测算器',
      widgetType: 'vram_calculator',
      libraryId: 'lib_ai',
      capturedDate: `${TODAY} 09:01`,
    });
    const other = textCard('另一张白板卡', 'lib_ai', `${TODAY} 09:02`);
    let db = insertCard(base, target);
    db = insertCard(db, widget);
    db = insertCard(db, other);

    db = mountCardToView(db, board.id, target.id).db;
    db = mountCardToView(db, board.id, widget.id).db;
    db = mountCardToView(db, mindmap.id, target.id).db;
    db = mountCardToView(db, board.id, other.id).db;
    db = addBinding(db, widget.id, target.id);
    expect(db.bindings).toHaveLength(1);

    const targetBoardItem = boardItem(db, board.id, target.id);
    const otherBoardItem = boardItem(db, board.id, other.id);
    db = addBoardEdge(db, board.id, targetBoardItem.id, otherBoardItem.id, {
      fromAnchor: 'right',
      toAnchor: 'left',
      label: '对照',
    });
    expect(edgesOf(db, board.id)).toHaveLength(1);

    const next = removeCard(db, target.id);
    expect(next.cards.some((card) => card.id === target.id)).toBe(false);
    expect(next.viewItems.some((item) => isViewCardItem(item) && item.cardId === target.id)).toBe(false);
    // 白板 / 导图里的其它卡片项还在；只移除目标卡的投影
    const remainingCardIds = next.viewItems
      .filter(isViewCardItem)
      .map((item) => item.cardId)
      .sort();
    expect(remainingCardIds).toEqual([other.id, widget.id].sort());
    expect(edgesOf(next, board.id)).toEqual([]);
    // 绑定被删（目标卡没了）
    expect(next.bindings).toEqual([]);
    // 其他卡片不受影响
    expect(next.cards.some((card) => card.id === other.id)).toBe(true);
    expectValid(next);

    // 不存在的卡片：原样返回
    expect(removeCard(next, 'crd_missing')).toBe(next);
  });
});

// ---------------------------------------------------------------------------
// 主库
// ---------------------------------------------------------------------------

describe('主库', () => {
  it('createLibrary 默认建「整理白板」+「知识导图」，导图自带标题=主库名的根节点', () => {
    const { db, library, board, mindmap, root } = libraryFixture();
    expect(library.title).toBe('AI 推理架构');
    expect(library.icon).toBe('⚡');
    expect(board.title).toBe('整理白板');
    expect(board.viewType).toBe('board');
    // v5：白板连线收进 config.edges（初始为空数组，UI 不必处理 undefined）
    expect(board.config?.edges).toEqual([]);
    expect(board.edges).toBeUndefined();
    expect(mindmap.title).toBe('知识导图');
    expect(mindmap.viewType).toBe('mindmap');
    expect(root.title).toBe('AI 推理架构');
    expect(root.viewId).toBe(mindmap.id);
    expect(root.parentItemId).toBeNull();
    expect(db.views).toHaveLength(2);
    expect(db.viewItems).toHaveLength(1);
    expectValid(db);
  });

  it('createLibrary 的 id 冲突会被替换；图标按用户库数量轮换', () => {
    const first = createLibrary(emptyDb(), { title: 'A', id: 'lib_a' });
    const second = createLibrary(first.db, { title: 'B', id: 'lib_a' });
    expect(second.library.id).not.toBe('lib_a');
    expect(second.library.icon.length).toBeGreaterThan(0);
    expectValid(second.db);
  });

  it('renameLibrary：正常改名；系统库 / 空标题 / 同名是 no-op', () => {
    const { db } = libraryFixture();
    const renamed = renameLibrary(db, 'lib_ai', '  AI 架构  ');
    expect(renamed.libraries.find((library) => library.id === 'lib_ai')?.title).toBe('AI 架构');
    expectValid(renamed);

    expect(renameLibrary(db, UNCATEGORIZED_LIB_ID, '乱改系统库')).toBe(db);
    expect(renameLibrary(db, 'lib_ai', '   ')).toBe(db);
    expect(renameLibrary(renamed, 'lib_ai', 'AI 架构')).toBe(renamed);
    expect(renameLibrary(db, 'lib_missing', 'x')).toBe(db);
  });

  it('deleteLibrary：卡片回未归类、视图清理、系统库不可删；跨库挂载保留', () => {
    const ai = libraryFixture();
    const pkm = createLibrary(ai.db, { title: 'PKM 产品设计', id: 'lib_pkm' });
    const pkmBoard = pkm.views.find((view) => view.viewType === 'board')!;
    const card = textCard('准备搬家的卡', 'lib_ai', `${TODAY} 10:00`);
    let db = insertCard(pkm.db, card);
    // 卡挂在别的库（PKM）的白板里：跨库软引用
    db = mountCardToView(db, pkmBoard.id, card.id).db;
    db = setPrefs(db, { activeTab: 'views', activeLibraryId: 'lib_ai', activeViewId: ai.board.id });

    const next = deleteLibrary(db, 'lib_ai');
    expect(next.libraries.some((library) => library.id === 'lib_ai')).toBe(false);
    expect(next.views.some((view) => view.libraryId === 'lib_ai')).toBe(false);
    expect(next.viewItems.some((item) => item.viewId === ai.board.id || item.viewId === ai.mindmap.id)).toBe(false);
    // 卡片本体保留、回未归类、整理态重算
    const moved = selectCard(next, card.id);
    expect(moved?.libraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(moved?.triageStatus).toBe('inbox');
    // 别的库视图里的挂载不动（现在它成了跨库引用）
    expect(selectViewCardItem(next, pkmBoard.id, card.id)).toBeDefined();
    // prefs 指向被删库 / 视图的导航状态被清掉
    expect(next.prefs.activeLibraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(next.prefs.activeViewId).toBeNull();
    expectValid(next);

    // 系统库不可删；不存在的库原样返回
    expect(deleteLibrary(next, UNCATEGORIZED_LIB_ID)).toBe(next);
    expect(deleteLibrary(next, 'lib_missing')).toBe(next);
  });

  it('moveCardToLibrary：只改主库归属并重算整理态，视图挂载保持不变', () => {
    const { db: base, board } = libraryFixture();
    const card = textCard('未归类的卡', undefined, `${TODAY} 09:30`);
    let db = insertCard(base, card);
    db = mountCardToView(db, board.id, card.id).db;
    expect(selectInboxCount(db)).toBe(1);

    const next = moveCardToLibrary(db, card.id, 'lib_ai');
    expect(selectCard(next, card.id)?.libraryId).toBe('lib_ai');
    expect(selectCard(next, card.id)?.triageStatus).toBe('curated');
    expect(selectInboxCount(next)).toBe(0);
    // 挂载不变：视图项还在
    expect(selectViewCardItem(next, board.id, card.id)).toBeDefined();
    expectValid(next);

    // 原地移动 / 目标库不存在 / 卡片不存在：no-op
    expect(moveCardToLibrary(next, card.id, 'lib_ai')).toBe(next);
    expect(moveCardToLibrary(next, card.id, 'lib_missing')).toBe(next);
    expect(moveCardToLibrary(next, 'crd_missing', 'lib_ai')).toBe(next);
  });
});

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

describe('库内文件夹（v10）', () => {
  it('create / rename / delete：卡片保留，folderId 清空，prefs 清空', () => {
    let db = libraryFixture().db;
    const created = createLibraryFolder(db, 'lib_ai', '  方法  ');
    expect(created.folder).not.toBeNull();
    db = created.db;
    const folder = created.folder!;
    expect(folder.title).toBe('方法');

    const card = textCard('放进文件夹的卡', 'lib_ai');
    db = insertCard(db, { ...card, folderId: folder.id });
    expect(selectCard(db, card.id)?.folderId).toBe(folder.id);

    db = renameLibraryFolder(db, 'lib_ai', folder.id, '方法 2');
    expect(selectLibraryFolders(db, 'lib_ai')[0]?.title).toBe('方法 2');

    db = setPrefs(db, { activeLibraryId: 'lib_ai', activeFolderId: folder.id });
    db = deleteLibraryFolder(db, 'lib_ai', folder.id);
    expect(selectCard(db, card.id)?.folderId).toBeUndefined();
    expect(selectLibraryFolders(db, 'lib_ai')).toEqual([]);
    expect(db.prefs.activeFolderId).toBeNull();
    expectValid(db);
  });

  it('moveCardToFolder：只能放进本库文件夹；换库自动清空 folderId；幽灵 folderId 被丢弃', () => {
    let db = libraryFixture().db;
    const created = createLibraryFolder(db, 'lib_ai', '方法');
    db = created.db;
    const folder = created.folder!;
    const card = textCard('卡片', 'lib_ai');
    db = insertCard(db, card);

    db = moveCardToFolder(db, card.id, folder.id);
    expect(selectCard(db, card.id)?.folderId).toBe(folder.id);

    // 换库：文件夹属于原库，必须清空
    db = moveCardToLibrary(db, card.id, UNCATEGORIZED_LIB_ID);
    expect(selectCard(db, card.id)?.folderId).toBeUndefined();

    // 不属于该库的文件夹：no-op
    const other = createLibrary(db, { title: '另一个库', id: 'lib_other' });
    db = other.db;
    const otherFolder = createLibraryFolder(db, 'lib_other', '别的文件夹');
    db = otherFolder.db;
    const before = db;
    db = moveCardToFolder(db, card.id, otherFolder.folder!.id);
    expect(db).toBe(before);

    // insertCard 直接带幽灵 folderId：卡片保留，folderId 被清掉
    const ghost = textCard('幽灵文件夹卡', 'lib_ai');
    db = insertCard(db, { ...ghost, folderId: 'fold_missing' });
    expect(selectCard(db, ghost.id)?.folderId).toBeUndefined();
    expectValid(db);
  });

  it('deleteLibrary：卡片回「未归类」时清空 folderId', () => {
    let db = libraryFixture().db;
    const created = createLibraryFolder(db, 'lib_ai', '方法');
    db = created.db;
    const folder = created.folder!;
    const card = textCard('跟着库消失的文件夹', 'lib_ai');
    db = insertCard(db, { ...card, folderId: folder.id });
    db = deleteLibrary(db, 'lib_ai');
    expect(selectCard(db, card.id)?.libraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(selectCard(db, card.id)?.folderId).toBeUndefined();
    expectValid(db);
  });

  it('多层嵌套树：子文件夹创建 / 移动防环 / 子树卡片聚合 / 视图归属文件夹 / 删除中间目录安全上移', () => {
    let db = libraryFixture().db;
    const rootRes = createLibraryFolder(db, 'lib_ai', '论文精读');
    db = rootRes.db;
    const fRoot = rootRes.folder!;

    const subRes = createLibraryFolder(db, 'lib_ai', '推理优化', fRoot.id);
    db = subRes.db;
    const fSub = subRes.folder!;

    const leafRes = createLibraryFolder(db, 'lib_ai', 'KV Cache', fSub.id);
    db = leafRes.db;
    const fLeaf = leafRes.folder!;

    // 树结构与路径
    const tree = selectLibraryFolderTree(db, 'lib_ai');
    expect(tree.map((n) => [n.title, n.depth])).toEqual([
      ['论文精读', 0],
      ['推理优化', 1],
      ['KV Cache', 2],
    ]);
    expect(selectFolderPath(db, 'lib_ai', fLeaf.id).map((f) => f.title)).toEqual([
      '论文精读',
      '推理优化',
      'KV Cache',
    ]);

    // 卡片放在最深层：父文件夹默认包含子孙卡片
    const card = textCard('PagedAttention 笔记', 'lib_ai');
    db = insertCard(db, { ...card, folderId: fLeaf.id });
    expect(selectFolderCardCount(db, 'lib_ai', fRoot.id)).toBe(1);
    expect(selectFolderCardCount(db, 'lib_ai', fRoot.id, { includeDescendants: false })).toBe(0);
    expect(selectCardsInFolder(db, 'lib_ai', fRoot.id).map((c) => c.id)).toEqual([card.id]);

    // 视图直接建在嵌套文件夹里 & 移动到另一个文件夹 & 跨库移动
    const viewRes = createView(db, {
      libraryId: 'lib_ai',
      folderId: fSub.id,
      title: '推理架构白板',
      viewType: 'board',
    });
    db = viewRes.db;
    const nestedView = viewRes.view;
    expect(nestedView.folderId).toBe(fSub.id);
    expect(selectViewsInFolder(db, 'lib_ai', fSub.id).map((v) => v.id)).toEqual([nestedView.id]);
    expect(selectFolderViewCount(db, 'lib_ai', fRoot.id)).toBe(1);

    // 移动文件夹防成环：不能把 fRoot 移到自己的子孙 fLeaf 下
    const beforeCycle = db;
    db = moveLibraryFolder(db, 'lib_ai', fRoot.id, fLeaf.id);
    expect(db).toBe(beforeCycle);

    // 正常移动 fLeaf 到主库根目录
    db = moveLibraryFolder(db, 'lib_ai', fLeaf.id, null);
    expect(selectFolderPath(db, 'lib_ai', fLeaf.id).map((f) => f.title)).toEqual(['KV Cache']);
    // 再移回 fSub 下面
    db = moveLibraryFolder(db, 'lib_ai', fLeaf.id, fSub.id);
    expect(selectFolderPath(db, 'lib_ai', fLeaf.id).map((f) => f.title)).toEqual([
      '论文精读',
      '推理优化',
      'KV Cache',
    ]);

    // 删除中间层 fSub：子文件夹 fLeaf 与视图 nestedView 自动上移到 fRoot，不丢数据
    db = deleteLibraryFolder(db, 'lib_ai', fSub.id);
    expect(selectFolderPath(db, 'lib_ai', fLeaf.id).map((f) => f.title)).toEqual([
      '论文精读',
      'KV Cache',
    ]);
    expect(selectView(db, nestedView.id)?.folderId).toBe(fRoot.id);
    expectValid(db);

    // 视图移回主库根 & 跨主库移入另一个主库的文件夹
    db = moveViewToFolder(db, nestedView.id, null);
    expect(selectView(db, nestedView.id)?.folderId).toBeUndefined();

    const otherLib = createLibrary(db, { title: '归档库', id: 'lib_archive' });
    db = otherLib.db;
    const otherFolder = createLibraryFolder(db, 'lib_archive', '历史白板');
    db = otherFolder.db;
    db = moveViewToFolder(db, nestedView.id, otherFolder.folder!.id, 'lib_archive');
    expect(selectView(db, nestedView.id)?.libraryId).toBe('lib_archive');
    expect(selectView(db, nestedView.id)?.folderId).toBe(otherFolder.folder!.id);
    expectValid(db);
  });
});

describe('视图管理', () => {
  it('createView 三种类型各自的初值；invalid 主库直接抛错', () => {
    const { db: base, board } = libraryFixture();

    const created = createView(base, { libraryId: 'lib_ai', title: '  技术验证看板  ', viewType: 'kanban' });
    expect(created.view.title).toBe('技术验证看板');
    expect(created.view.config?.columns).toEqual([...DEFAULT_KANBAN_COLUMNS]);
    expect(created.view.columns).toBeUndefined();
    expect(created.db.views).toContainEqual(created.view);
    // 同库视图按分数索引追加到末尾
    expect(created.view.sortOrder > board.sortOrder).toBe(true);
    expectValid(created.db);

    const boardView = createView(created.db, { libraryId: 'lib_ai', title: '预算推演白板', viewType: 'board' });
    expect(boardView.view.config?.edges).toEqual([]);
    expect(boardView.view.edges).toBeUndefined();
    const mapView = createView(boardView.db, { libraryId: 'lib_ai', title: '采购架构导图', viewType: 'mindmap' });
    const root = rootOf(mapView.db, mapView.view.id);
    expect(root.title).toBe('AI 推理架构');
    expect(mapView.db.views).toHaveLength(base.views.length + 3);
    expectValid(mapView.db);

    expect(() =>
      createView(mapView.db, { libraryId: 'lib_missing', title: 'x', viewType: 'board' }),
    ).toThrow();
  });

  it('renameView / deleteView：只删视图与它的视图项，卡片保留', () => {
    const { db: base, board } = libraryFixture();
    const card = textCard('白板上的卡', 'lib_ai');
    let db = insertCard(base, card);
    db = mountCardToView(db, board.id, card.id).db;
    db = setPrefs(db, { activeLibraryId: 'lib_ai', activeViewId: board.id, selectedNodeId: null });

    const renamed = renameView(db, board.id, '显存优化白板');
    expect(renamed.views.find((view) => view.id === board.id)?.title).toBe('显存优化白板');
    expect(renameView(renamed, board.id, '   ')).toBe(renamed);

    const next = deleteView(renamed, board.id);
    expect(next.views.some((view) => view.id === board.id)).toBe(false);
    expect(next.viewItems.some((item) => item.viewId === board.id)).toBe(false);
    expect(next.cards.some((item) => item.id === card.id)).toBe(true);
    expect(next.prefs.activeViewId).toBeNull();
    expectValid(next);

    expect(deleteView(next, board.id)).toBe(next);
  });

  it('addViewColumn / removeViewColumn：去重、删列并入第一列、至少保留 1 列', () => {
    const { db: base } = libraryFixture();
    const { db, view } = createView(base, { libraryId: 'lib_ai', title: '看板', viewType: 'kanban' });
    const cardA = textCard('A', 'lib_ai');
    const cardB = textCard('B', 'lib_ai');
    let next = insertCard(db, cardA);
    next = insertCard(next, cardB);
    next = mountCardToView(next, view.id, cardA.id, { columnKey: '待梳理' }).db;
    next = mountCardToView(next, view.id, cardB.id, { columnKey: '推进中' }).db;

    const withColumn = addViewColumn(next, view.id, '已废弃');
    expect(columnsOf(withColumn, view.id)).toEqual([...DEFAULT_KANBAN_COLUMNS, '已废弃']);
    expect(viewById(withColumn, view.id).config?.columns).toEqual([...DEFAULT_KANBAN_COLUMNS, '已废弃']);
    expect(viewById(withColumn, view.id).columns).toBeUndefined();
    // 重名 / 空标题 / 非看板：no-op（引用相等）
    expect(addViewColumn(withColumn, view.id, '已废弃')).toBe(withColumn);
    expect(addViewColumn(withColumn, view.id, '  ')).toBe(withColumn);
    const { db: boardDb, view: boardView } = createView(withColumn, {
      libraryId: 'lib_ai',
      title: '白板',
      viewType: 'board',
    });
    expect(addViewColumn(boardDb, boardView.id, '看板列')).toBe(boardDb);

    // 删除「待梳理」：该列卡片并入删除后的第一列「推进中」
    const removed = removeViewColumn(withColumn, view.id, '待梳理');
    expect(columnsOf(removed, view.id)).toEqual(['推进中', '已沉淀', '已废弃']);
    const itemA = selectViewCardItem(removed, view.id, cardA.id)!;
    expect(itemA.columnKey).toBe('推进中');
    expectValid(removed);

    // 不存在 / 只剩 1 列时 no-op
    expect(removeViewColumn(removed, view.id, '不存在')).toBe(removed);
    const oneColumn = removeViewColumn(removeViewColumn(removed, view.id, '推进中'), view.id, '已沉淀');
    expect(columnsOf(oneColumn, view.id)).toEqual(['已废弃']);
    expect(removeViewColumn(oneColumn, view.id, '已废弃')).toBe(oneColumn);
  });

  it('addBoardEdge / updateBoardEdge / removeBoardEdge：锚点、关系词、双向去重、防自环', () => {
    const { db: base, board, root } = libraryFixture();
    const cardA = textCard('A', 'lib_ai');
    const cardB = textCard('B', 'lib_ai');
    const cardC = textCard('C', 'lib_ai');
    let db = insertCard(base, cardA);
    db = insertCard(db, cardB);
    db = insertCard(db, cardC);
    db = mountCardToView(db, board.id, cardA.id).db;
    db = mountCardToView(db, board.id, cardB.id).db;
    db = mountCardToView(db, board.id, cardC.id).db;
    const itemA = boardItem(db, board.id, cardA.id);
    const itemB = boardItem(db, board.id, cardB.id);
    const itemC = boardItem(db, board.id, cardC.id);

    const withEdge = addBoardEdge(db, board.id, itemA.id, itemB.id, {
      fromAnchor: 'right',
      toAnchor: 'left',
      label: '  依赖  ',
    });
    const [edge] = edgesOf(withEdge, board.id);
    expect(edgesOf(withEdge, board.id)).toHaveLength(1);
    expect(edge).toMatchObject({
      fromItemId: itemA.id,
      toItemId: itemB.id,
      fromAnchor: 'right',
      toAnchor: 'left',
      label: '依赖',
    });
    expect(edge.id).toMatch(/^edge_/);
    expect(viewById(withEdge, board.id).edges).toBeUndefined();
    // 反向再连一次：同一对无序端点视为重复（一条线画一次）
    expect(addBoardEdge(withEdge, board.id, itemB.id, itemA.id)).toBe(withEdge);
    // 自环 / 端点不存在 / 端点不是卡片项（节点 id）/ 跨视图卡片：no-op
    expect(addBoardEdge(withEdge, board.id, itemA.id, itemA.id)).toBe(withEdge);
    expect(addBoardEdge(withEdge, board.id, itemA.id, 'vi_missing')).toBe(withEdge);
    expect(addBoardEdge(withEdge, board.id, root.id, itemA.id)).toBe(withEdge);
    // 非法锚点被丢弃、超长关系词截断到 24 字
    const second = addBoardEdge(withEdge, board.id, itemC.id, itemA.id, {
      fromAnchor: 'diagonal' as unknown as 'top',
      label: '一二三四五六七八九十一二三四五六七八九十一二三四五',
    });
    const secondEdge = edgesOf(second, board.id).find((entry) => entry.fromItemId === itemC.id)!;
    expect(secondEdge.fromAnchor).toBeUndefined();
    expect(secondEdge.label).toHaveLength(24);
    expectValid(second);

    // 关系词：trim 后写入；更新可清空（null / 空串等价）
    const updated = updateBoardEdge(second, board.id, edge.id, { label: '新关系', fromAnchor: 'top' });
    expect(edgesOf(updated, board.id).find((entry) => entry.id === edge.id)).toMatchObject({
      label: '新关系',
      fromAnchor: 'top',
      toAnchor: 'left',
    });
    const cleared = updateBoardEdge(updated, board.id, edge.id, { label: '   ' });
    expect(edgesOf(cleared, board.id).find((entry) => entry.id === edge.id)?.label).toBeUndefined();
    expect(updateBoardEdge(cleared, board.id, edge.id, { label: null })).toBe(cleared);
    // 非法锚点 / 不存在的连线：no-op
    expect(
      updateBoardEdge(cleared, board.id, edge.id, { fromAnchor: 'diagonal' as unknown as 'top' }),
    ).toBe(cleared);
    expect(updateBoardEdge(cleared, board.id, 'edge_missing', { label: 'x' })).toBe(cleared);

    const removed = removeBoardEdge(cleared, board.id, edge.id);
    expect(edgesOf(removed, board.id).some((entry) => entry.id === edge.id)).toBe(false);
    expect(removeBoardEdge(removed, board.id, edge.id)).toBe(removed);
    expectValid(removed);

    // v4 兼容包装：仍写进 config.edges（不写旧 view.edges）
    const wrapped = addViewEdge(db, board.id, itemA.id, itemB.id);
    expect(edgesOf(wrapped, board.id)).toEqual([
      expect.objectContaining({ fromItemId: itemA.id, toItemId: itemB.id }),
    ]);
    expect(viewById(wrapped, board.id).edges).toBeUndefined();
    const unwrapped = removeViewEdge(wrapped, board.id, itemB.id, itemA.id);
    expect(edgesOf(unwrapped, board.id)).toEqual([]);
    expectValid(unwrapped);
  });

  it('moveBoardItem 钳制非负坐标；坏坐标 / 非白板项 no-op', () => {
    const { db: base, board, mindmap } = libraryFixture();
    const card = textCard('拖拽卡', 'lib_ai');
    let db = insertCard(base, card);
    db = mountCardToView(db, board.id, card.id).db;
    const item = selectViewCardItem(db, board.id, card.id)!;

    const moved = moveBoardItem(db, item.id, 320, -20);
    const movedItem = moved.viewItems.find((entry) => entry.id === item.id) as ViewCardItem;
    expect(movedItem.posX).toBe(320);
    expect(movedItem.posY).toBe(0);
    expectValid(moved);

    expect(moveBoardItem(moved, item.id, Number.NaN, 10)).toBe(moved);
    expect(moveBoardItem(moved, item.id, 320, 0)).toBe(moved);
    expect(moveBoardItem(moved, 'vi_missing', 1, 1)).toBe(moved);
    // 导图里的卡片项不在白板上：no-op
    const withMapItem = mountCardToView(moved, mindmap.id, card.id).db;
    const mapItem = selectViewCardItem(withMapItem, mindmap.id, card.id)!;
    expect(moveBoardItem(withMapItem, mapItem.id, 1, 1)).toBe(withMapItem);
  });

  it('moveKanbanCard：命中列才移动；非法列 / 非看板项 no-op', () => {
    const { db: base } = libraryFixture();
    const { db, view } = createView(base, { libraryId: 'lib_ai', title: '看板', viewType: 'kanban' });
    const card = textCard('看板卡', 'lib_ai');
    let next = insertCard(db, card);
    next = mountCardToView(next, view.id, card.id).db;
    const item = selectViewCardItem(next, view.id, card.id)!;
    expect(item.columnKey).toBe(DEFAULT_KANBAN_COLUMNS[0]);

    const moved = moveKanbanCard(next, item.id, '推进中');
    expect(selectViewCardItem(moved, view.id, card.id)?.columnKey).toBe('推进中');
    expect(moveKanbanCard(moved, item.id, '不存在的列')).toBe(moved);
    expect(moveKanbanCard(moved, item.id, '推进中')).toBe(moved);
    expect(moveKanbanCard(moved, 'vi_missing', '推进中')).toBe(moved);
    expectValid(moved);
  });
});

// ---------------------------------------------------------------------------
// 挂载 / 移出
// ---------------------------------------------------------------------------

describe('mountCardToView / unmountViewItem', () => {
  it('导图：缺省挂到第一个非根分支，没有分支时挂根；父分支自动展开', () => {
    const { db: base, mindmap, root } = libraryFixture();
    const card = textCard('导图卡', 'lib_ai');
    let db = insertCard(base, card);

    // 只有根 → 缺省挂根
    const first = mountCardToView(db, mindmap.id, card.id);
    expect(first.reason).toBe('ok');
    expect(first.item?.parentItemId).toBe(root.id);
    db = first.db;

    const node = addViewNode(db, { viewId: mindmap.id, parentItemId: root.id, title: '显存与 KV' });
    db = node.db;
    const collapses = toggleViewNodeCollapsed(db, node.node!.id, true);
    expect(nodeIn(collapses, node.node!.id)?.isCollapsed).toBe(true);

    const card2 = textCard('第二个导图卡', 'lib_ai');
    db = insertCard(collapses, card2);
    const second = mountCardToView(db, mindmap.id, card2.id);
    expect(second.reason).toBe('ok');
    // 缺省父级 = 第一个非根分支
    expect(second.item?.parentItemId).toBe(node.node!.id);
    // 挂载时父分支被展开
    expect(nodeIn(second.db, node.node!.id)?.isCollapsed).toBe(false);
    expectValid(second.db);

    // 显式 parentItemId 生效；不存在的父分支 → missing
    const third = mountCardToView(second.db, mindmap.id, card2.id, { parentItemId: root.id });
    expect(third.reason).toBe('duplicate');
    const card3 = textCard('第三张', 'lib_ai');
    const db3 = insertCard(second.db, card3);
    expect(mountCardToView(db3, mindmap.id, card3.id, { parentItemId: 'vi_missing' }).reason).toBe('missing');
    expect(mountCardToView(db3, mindmap.id, card3.id, { parentItemId: root.id }).item?.parentItemId).toBe(
      root.id,
    );
  });

  it('白板：自动错位摆放；sectionId 落入分区并自动错开；显式坐标生效', () => {
    const ai = libraryFixture();
    const pkm = createLibrary(ai.db, { title: 'PKM 产品设计', id: 'lib_pkm' });
    const pkmBoard = pkm.views.find((view) => view.viewType === 'board')!;
    const own = textCard('本库卡', 'lib_pkm');
    const cross = textCard('跨库卡', 'lib_ai');
    let db = insertCard(pkm.db, own);
    db = insertCard(db, cross);

    // 自由卡片：3 列网格自动错位，坐标非负
    const first = mountCardToView(db, pkmBoard.id, own.id);
    const second = mountCardToView(first.db, pkmBoard.id, cross.id);
    expect(first.reason).toBe('ok');
    expect(second.reason).toBe('ok');
    expect(first.item?.posX).not.toBe(second.item?.posX);
    expect(first.item?.posX).toBeGreaterThanOrEqual(0);
    expect(second.item?.posY).toBeGreaterThanOrEqual(0);
    // v5：clusterTag 被 Section 取代，新挂载不再写这个旧字段（跨库与否都一样）
    expect(first.item?.clusterTag).toBeUndefined();
    expect(second.item?.clusterTag).toBeUndefined();
    expectValid(second.db);

    // 显式坐标生效（0 也是合法坐标，不会被自动摆放覆盖）
    const third = textCard('显式坐标', 'lib_pkm');
    const db3 = insertCard(second.db, third);
    const explicit = mountCardToView(db3, pkmBoard.id, third.id, { x: 500, y: 300 });
    expect(explicit.item).toMatchObject({ posX: 500, posY: 300 });
    const originCard = textCard('原点卡', 'lib_pkm');
    const atZero = mountCardToView(insertCard(explicit.db, originCard), pkmBoard.id, originCard.id, {
      x: 0,
      y: 0,
    });
    expect(atZero.item?.posX).toBe(0);
    expect(atZero.item?.posY).toBe(0);
    expect(atZero.item?.parentItemId).toBeUndefined();
    expectValid(atZero.db);

    // v5：给了同视图 sectionId → 落进分区，坐标按分区内边距 + 子卡数自动排
    const created = createBoardSection(db3, {
      viewId: pkmBoard.id,
      title: '外部参考',
      x: 640,
      y: 80,
      width: 320,
      height: 240,
      color: 'indigo',
    });
    const section = created.section!;
    const sectionCard1 = textCard('分区卡一', 'lib_pkm');
    const inSection1 = mountCardToView(
      insertCard(created.db, sectionCard1),
      pkmBoard.id,
      sectionCard1.id,
      { sectionId: section.id },
    );
    const crossCard = textCard('第二张分区卡', 'lib_pkm');
    const inSection2 = mountCardToView(insertCard(inSection1.db, crossCard), pkmBoard.id, crossCard.id, {
      sectionId: section.id,
    });
    expect(inSection1.item?.parentItemId).toBe(section.id);
    expect(inSection2.item?.parentItemId).toBe(section.id);
    expect(inSection1.item?.posX).toBe(section.posX + 24);
    expect(inSection1.item?.posY).toBe(section.posY + 32 + 16);
    // 同分区第二张卡纵向错开
    expect(inSection2.item!.posY!).toBeGreaterThan(inSection1.item!.posY!);
    // 显式坐标优先于分区自动落点
    const manualCard = textCard('手摆卡', 'lib_pkm');
    const manual = mountCardToView(insertCard(inSection2.db, manualCard), pkmBoard.id, manualCard.id, {
      sectionId: section.id,
      x: 700,
      y: 200,
    });
    expect(manual.item).toMatchObject({ parentItemId: section.id, posX: 700, posY: 200 });
    // 不存在的 sectionId：当自由卡片处理（不造悬空层级）
    const orphanCard = textCard('悬空分区卡', 'lib_pkm');
    const orphanSection = mountCardToView(insertCard(manual.db, orphanCard), pkmBoard.id, orphanCard.id, {
      sectionId: 'vi_missing',
    });
    expect(orphanSection.item?.parentItemId).toBeUndefined();
    expectValid(orphanSection.db);
  });

  it('看板：缺省第一列；指定列生效；非法列名回落第一列', () => {
    const { db: base } = libraryFixture();
    const { db, view } = createView(base, { libraryId: 'lib_ai', title: '看板', viewType: 'kanban' });
    const a = textCard('A', 'lib_ai');
    const b = textCard('B', 'lib_ai');
    const c = textCard('C', 'lib_ai');
    let next = insertCard(db, a);
    next = insertCard(next, b);
    next = insertCard(next, c);

    const first = mountCardToView(next, view.id, a.id);
    expect(first.item?.columnKey).toBe(DEFAULT_KANBAN_COLUMNS[0]);
    const second = mountCardToView(first.db, view.id, b.id, { columnKey: '压测中' });
    expect(second.item?.columnKey).toBe(DEFAULT_KANBAN_COLUMNS[0]); // 列不存在 → 回落
    const third = mountCardToView(second.db, view.id, c.id, { columnKey: '推进中' });
    expect(third.item?.columnKey).toBe('推进中');
    expectValid(third.db);
  });

  it('moveKanbanItems：同列排序 + 多选一起换列', () => {
    const { db: base } = libraryFixture();
    const { db, view } = createView(base, { libraryId: 'lib_ai', title: '看板', viewType: 'kanban' });
    const a = textCard('A', 'lib_ai');
    const b = textCard('B', 'lib_ai');
    const c = textCard('C', 'lib_ai');
    let next = insertCard(db, a);
    next = insertCard(next, b);
    next = insertCard(next, c);
    next = mountCardToView(next, view.id, a.id, { columnKey: '待梳理' }).db;
    next = mountCardToView(next, view.id, b.id, { columnKey: '待梳理' }).db;
    next = mountCardToView(next, view.id, c.id, { columnKey: '推进中' }).db;

    const idsOf = (snapshot: CrystalDb, key: string) =>
      selectKanbanColumns(snapshot, view.id)
        .find((column) => column.key === key)
        ?.items.map((entry) => entry.card.id) ?? [];
    const itemIdOf = (cardId: string) =>
      next.viewItems.find((item) => isViewCardItem(item) && item.viewId === view.id && item.cardId === cardId)!.id;

    expect(idsOf(next, '待梳理')).toEqual([a.id, b.id]);

    // 同列排序：C 从推进中挪到待梳理最前（插在 A 之前）
    next = moveKanbanItems(next, view.id, [itemIdOf(c.id)], '待梳理', itemIdOf(a.id));
    expect(idsOf(next, '待梳理')).toEqual([c.id, a.id, b.id]);
    expect(idsOf(next, '推进中')).toEqual([]);

    // 多选一起换列：A + B 一起移到推进中列尾（保持 A 在前）
    next = moveKanbanItems(next, view.id, [itemIdOf(a.id), itemIdOf(b.id)], '推进中', null);
    expect(idsOf(next, '待梳理')).toEqual([c.id]);
    expect(idsOf(next, '推进中')).toEqual([a.id, b.id]);
    expectValid(next);
  });

  it('重复挂载 / 卡片不存在 / 视图不存在 各自的 reason', () => {
    const { db: base, board } = libraryFixture();
    const card = textCard('x', 'lib_ai');
    let db = insertCard(base, card);
    const first = mountCardToView(db, board.id, card.id);
    expect(first.reason).toBe('ok');
    const duplicate = mountCardToView(first.db, board.id, card.id);
    expect(duplicate.reason).toBe('duplicate');
    expect(duplicate.item?.id).toBe(first.item?.id);
    expect(duplicate.db).toBe(first.db);

    expect(mountCardToView(first.db, board.id, 'crd_missing').reason).toBe('missing');
    expect(mountCardToView(first.db, 'view_missing', card.id).reason).toBe('invalid_view');
  });

  it('unmountViewItem：只删投影与连线，卡片和主库归属不变；传分支节点 no-op', () => {
    const { db: base, board, mindmap, root } = libraryFixture();
    const a = textCard('A', 'lib_ai');
    const b = textCard('B', 'lib_ai');
    let db = insertCard(base, a);
    db = insertCard(db, b);
    db = mountCardToView(db, board.id, a.id).db;
    db = mountCardToView(db, board.id, b.id).db;
    const itemA = boardItem(db, board.id, a.id);
    const itemB = boardItem(db, board.id, b.id);
    db = addBoardEdge(db, board.id, itemA.id, itemB.id, { label: '引用' });

    const next = unmountViewItem(db, itemA.id);
    expect(next.viewItems.some((item) => item.id === itemA.id)).toBe(false);
    expect(edgesOf(next, board.id)).toEqual([]);
    expect(next.cards.some((card) => card.id === a.id)).toBe(true);
    expect(selectViewCardItem(next, board.id, a.id)).toBeUndefined();
    expect(selectViewCardItem(next, board.id, b.id)).toBeDefined();
    expectValid(next);

    expect(unmountViewItem(next, itemA.id)).toBe(next);
    // 分支节点不通过"移出视图"删除
    expect(unmountViewItem(next, root.id)).toBe(next);
    // 兜底：导图卡片也能移出
    const mounted = mountCardToView(next, mindmap.id, a.id).db;
    const mapItem = selectViewCardItem(mounted, mindmap.id, a.id)!;
    const removed = unmountViewItem(mounted, mapItem.id);
    expect(mounted.viewItems.some((item) => item.id === mapItem.id)).toBe(true);
    expect(removed.viewItems.some((item) => item.id === mapItem.id)).toBe(false);
    expectValid(removed);
  });
});

// ---------------------------------------------------------------------------
// 导图分支
// ---------------------------------------------------------------------------

describe('导图分支节点', () => {
  it('addViewNode：缺省标题「新分支」、父分支展开、根已有则不允许第二个根', () => {
    const { db: base, mindmap, board, root } = libraryFixture();
    const collapsed = toggleViewNodeCollapsed(base, root.id, true);
    const first = addViewNode(collapsed, { viewId: mindmap.id, parentItemId: root.id });
    expect(first.node?.title).toBe('新分支');
    expect(first.node?.parentItemId).toBe(root.id);
    expect(nodeIn(first.db, root.id)?.isCollapsed).toBe(false);
    expectValid(first.db);

    // 已有根：再建根返回 null
    expect(addViewNode(first.db, { viewId: mindmap.id, parentItemId: null }).node).toBeNull();
    // 非导图视图 / 父节点不存在 / 视图不存在：null 且原样返回
    expect(addViewNode(first.db, { viewId: board.id, parentItemId: root.id }).node).toBeNull();
    const missingParent = addViewNode(first.db, { viewId: mindmap.id, parentItemId: 'vi_missing' });
    expect(missingParent.node).toBeNull();
    expect(missingParent.db).toBe(first.db);
    expect(addViewNode(first.db, { viewId: 'view_missing', parentItemId: null }).node).toBeNull();
  });

  it('addSiblingViewNode：挂到父级；根节点没有同级', () => {
    const { db: base, mindmap, root } = libraryFixture();
    const child = addViewNode(base, { viewId: mindmap.id, parentItemId: root.id, title: '显存' });
    const sibling = addSiblingViewNode(child.db, child.node!.id, '量化');
    expect(sibling.node?.parentItemId).toBe(root.id);
    expect(sibling.node?.title).toBe('量化');

    const defaultTitle = addSiblingViewNode(sibling.db, child.node!.id);
    expect(defaultTitle.node?.title).toBe('新分支');

    expect(addSiblingViewNode(defaultTitle.db, root.id)).toEqual({ db: defaultTitle.db, node: null });
    const missing = addSiblingViewNode(defaultTitle.db, 'vi_missing');
    expect(missing.node).toBeNull();
    expect(missing.db).toBe(defaultTitle.db);
    expectValid(defaultTitle.db);
  });

  it('renameViewNode / toggleViewNodeCollapsed：只作用于节点；空标题 no-op', () => {
    const { db: base, mindmap, root } = libraryFixture();
    const child = addViewNode(base, { viewId: mindmap.id, parentItemId: root.id });
    const nodeId = child.node!.id;

    const renamed = renameViewNode(child.db, nodeId, '  显存与 KV 优化 ');
    expect(nodeIn(renamed, nodeId)?.title).toBe('显存与 KV 优化');
    expect(renameViewNode(renamed, nodeId, '  ')).toBe(renamed);

    const collapsed = toggleViewNodeCollapsed(renamed, nodeId);
    expect(nodeIn(collapsed, nodeId)?.isCollapsed).toBe(true);
    expect(toggleViewNodeCollapsed(collapsed, nodeId, true)).toBe(collapsed);
    expect(toggleViewNodeCollapsed(collapsed, nodeId, false)).not.toBe(collapsed);
    // 卡片 id / 不存在的 id：no-op
    expect(renameViewNode(collapsed, 'vi_missing', 'x')).toBe(collapsed);
    expect(toggleViewNodeCollapsed(collapsed, 'vi_missing')).toBe(collapsed);
    expectValid(collapsed);
  });

  it('deleteViewNode：子树删除、直属子分支上提到父级原位置、子树卡片移出视图、根不可删', () => {
    const { db: base, mindmap, root } = libraryFixture();
    // 根下顺序：X, A, Y；A 下：B, C；C 下：D
    const x = addViewNode(base, { viewId: mindmap.id, parentItemId: root.id, title: 'X' });
    const a = addViewNode(x.db, { viewId: mindmap.id, parentItemId: root.id, title: 'A' });
    const y = addViewNode(a.db, { viewId: mindmap.id, parentItemId: root.id, title: 'Y' });
    const b = addViewNode(y.db, { viewId: mindmap.id, parentItemId: a.node!.id, title: 'B' });
    const c = addViewNode(b.db, { viewId: mindmap.id, parentItemId: a.node!.id, title: 'C' });
    const d = addViewNode(c.db, { viewId: mindmap.id, parentItemId: c.node!.id, title: 'D' });
    let db = d.db;

    // 每个分支各挂一张卡（A 子树里的卡会被一起移出视图）
    const cards: Record<string, NoteCard> = {
      X: textCard('X 卡', 'lib_ai'),
      A: textCard('A 卡', 'lib_ai'),
      B: textCard('B 卡', 'lib_ai'),
      C: textCard('C 卡', 'lib_ai'),
      D: textCard('D 卡', 'lib_ai'),
    };
    db = insertCard(db, cards.X);
    db = insertCard(db, cards.A);
    db = insertCard(db, cards.B);
    db = insertCard(db, cards.C);
    db = insertCard(db, cards.D);
    db = mountCardToView(db, mindmap.id, cards.X.id, { parentItemId: x.node!.id }).db;
    db = mountCardToView(db, mindmap.id, cards.A.id, { parentItemId: a.node!.id }).db;
    db = mountCardToView(db, mindmap.id, cards.B.id, { parentItemId: b.node!.id }).db;
    db = mountCardToView(db, mindmap.id, cards.C.id, { parentItemId: c.node!.id }).db;
    db = mountCardToView(db, mindmap.id, cards.D.id, { parentItemId: d.node!.id }).db;
    db = setPrefs(db, { selectedNodeId: a.node!.id });

    const next = deleteViewNode(db, a.node!.id);
    const remainingNodeIds = next.viewItems
      .filter(isViewNodeItem)
      .sort((left, right) => (left.sortOrder < right.sortOrder ? -1 : 1))
      .map((node) => node.title);
    // 保留：根 + X + 上提的 B、C + Y；A 与 C 的子分支 D 删除
    expect(new Set(remainingNodeIds)).toEqual(new Set(['AI 推理架构', 'X', 'B', 'C', 'Y']));
    // root 的子分支顺序：X, B, C, Y（直属子分支插回 A 原来的位置）
    const rootChildren = next.viewItems
      .filter((item): item is ViewNodeItem => isViewNodeItem(item) && item.parentItemId === root.id)
      .sort((left, right) => (left.sortOrder < right.sortOrder ? -1 : 1))
      .map((node) => node.title);
    expect(rootChildren).toEqual(['X', 'B', 'C', 'Y']);
    // D 整棵子树删除
    expect(next.viewItems.some((item) => isViewNodeItem(item) && item.title === 'D')).toBe(false);
    // 子树里的卡片项全部移出视图，只剩 X 卡
    expect(
      next.viewItems.filter(isViewCardItem).map((item) => item.cardId).sort(),
    ).toEqual([cards.X.id].sort());
    // 卡片本体一张不少，都在主库里
    for (const card of Object.values(cards)) {
      expect(next.cards.some((item) => item.id === card.id)).toBe(true);
    }
    // 被删分支的选中态清空
    expect(next.prefs.selectedNodeId).toBeNull();
    expectValid(next);

    // 根节点不可删
    expect(deleteViewNode(next, root.id)).toBe(next);
    expect(deleteViewNode(next, 'vi_missing')).toBe(next);
  });
});

// ---------------------------------------------------------------------------
// 绑定
// ---------------------------------------------------------------------------

describe('绑定与回写', () => {
  it('交互卡把结果写回绑定文档里的表格块；只读 / 无绑定 / 无表格各自 blocked', () => {
    const target = makeNoteCardFromTable({
      title: '对照表',
      columns: ['方案', '显存'],
      rows: [['A', '1']],
      capturedDate: `${TODAY} 09:00`,
    });
    const tableBlockId = listTableBlocks(target.payload.doc.blocks)[0].id!;
    const widget = makeInteractiveCard({
      title: '测算器',
      widgetType: 'vram_calculator',
      capturedDate: `${TODAY} 09:01`,
    });
    const plain = textCard('没有表格的文档');
    let db = insertCard(emptyDb(), target);
    db = insertCard(db, widget);
    db = insertCard(db, plain);

    db = addBinding(db, widget.id, target.id, 'read_write', tableBlockId);
    expect(db.bindings).toHaveLength(1);
    expect(db.bindings[0]).toMatchObject({
      interactiveCardId: widget.id,
      targetCardId: target.id,
      targetBlockId: tableBlockId,
      permission: 'read_write',
    });
    // 重复绑定 / 无表格目标 / 非交互卡来源 / 卡片不存在：no-op
    expect(addBinding(db, widget.id, target.id, 'read')).toBe(db);
    expect(addBinding(db, widget.id, plain.id, 'read_write')).toBe(db);
    expect(addBinding(db, target.id, target.id, 'read_write')).toBe(db);
    expect(addBinding(db, widget.id, 'crd_missing', 'read_write')).toBe(db);

    const result = appendRowToBoundTable(db, widget.id, ['模拟', '42GB']);
    expect(result.blocked).toBeNull();
    expect(result.targetCardId).toBe(target.id);
    expect(result.targetBlockId).toBe(tableBlockId);
    const written = selectCard(result.db, target.id);
    if (written?.cardType !== 'note') throw new Error('目标卡形态不对');
    expect(tableBlockRows(listTableBlocks(written.payload.doc.blocks)[0]).at(-1)).toEqual([
      '模拟',
      '42GB',
    ]);
    expectValid(result.db);

    // 只读绑定：拒绝写回且不动数据
    const readOnlyDb: CrystalDb = {
      ...result.db,
      bindings: result.db.bindings.map((binding) => ({ ...binding, permission: 'read' as const })),
    };
    const blocked = appendRowToBoundTable(readOnlyDb, widget.id, ['x', 'y']);
    expect(blocked.blocked).toBe('read_only');
    expect(blocked.db).toBe(readOnlyDb);

    // 没有绑定
    const noBinding = appendRowToBoundTable(db, plain.id, ['x']);
    expect(noBinding.blocked).toBe('no_binding');
    expect(noBinding.targetCardId).toBeNull();
    expect(noBinding.db).toBe(db);

    // 绑定还在但目标文档里的表格被删掉
    db = addBinding(db, widget.id, target.id);
    db = updateCardDoc(db, target.id, [{ type: 'paragraph', content: [{ type: 'text', text: '表格没了' }] }]);
    const noTable = appendRowToBoundTable(db, widget.id, ['x']);
    expect(noTable.blocked).toBe('no_table');

    // removeBinding
    const unbound = removeBinding(db, widget.id, target.id);
    expect(unbound.bindings).toEqual([]);
    expect(removeBinding(unbound, widget.id, target.id)).toBe(unbound);
  });

  it('resolveBoundTableBlock：缺省取第一张表，显式 id 精确命中', () => {
    const first = tableBlockFromRows(['A', 'B'], [['1', '2']], 'tbl_first');
    const second = tableBlockFromRows(['C', 'D'], [['3', '4']], 'tbl_second');
    const target = makeNoteCard({ doc: { version: 1, blocks: [first, second] } });
    expect(resolveBoundTableBlock(target)?.id).toBe('tbl_first');
    expect(resolveBoundTableBlock(target, 'tbl_second')?.id).toBe('tbl_second');
    expect(resolveBoundTableBlock(target, 'tbl_missing')).toBeUndefined();
    expect(resolveBoundTableBlock(makeNoteCard({ doc: docFromPlainText('没有表格') }))).toBeUndefined();
  });

  it('两处表格：显式 targetBlockId 只回写对应的表', () => {
    const first = tableBlockFromRows(['A', 'B'], [['1', '2']], 'tbl_first');
    const second = tableBlockFromRows(['C', 'D'], [['3', '4']], 'tbl_second');
    const target = makeNoteCard({ doc: { version: 1, blocks: [first, second] } });
    const widget = makeInteractiveCard({ title: '测算器', widgetType: 'vram_calculator' });
    let db = insertCard(emptyDb(), target);
    db = insertCard(db, widget);
    db = addBinding(db, widget.id, target.id, 'read_write', 'tbl_second');
    const result = appendRowToBoundTable(db, widget.id, ['5', '6']);
    expect(result.targetBlockId).toBe('tbl_second');
    const written = selectCard(result.db, target.id);
    if (written?.cardType !== 'note') throw new Error('目标卡形态不对');
    const tables = listTableBlocks(written.payload.doc.blocks);
    expect(tableBlockRows(tables[0])).toEqual([
      ['A', 'B'],
      ['1', '2'],
    ]);
    expect(tableBlockRows(tables[1])).toEqual([
      ['C', 'D'],
      ['3', '4'],
      ['5', '6'],
    ]);
    expectValid(result.db);
  });
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

describe('recentCards', () => {
  it('按 updatedAt 倒序、排除 trashed、limit 生效', () => {
    const { db: base } = libraryFixture();
    const first = textCard('第一', 'lib_ai');
    const second = textCard('第二', 'lib_ai');
    let db = insertCard(base, first);
    db = insertCard(db, second);
    // 直接构造时间差，避免依赖毫秒级 now()
    db = {
      ...db,
      cards: db.cards.map((card) =>
        card.id === first.id
          ? { ...card, updatedAt: 100 }
          : card.id === second.id
            ? { ...card, updatedAt: 200 }
            : card,
      ),
    };
    const recent = recentCards(db, 1);
    expect(recent).toHaveLength(1);
    expect(recent[0].id).toBe(second.id);

    const trashed = {
      ...db,
      cards: db.cards.map((card) => (card.id === second.id ? { ...card, triageStatus: 'trashed' as const } : card)),
    };
    expect(recentCards(trashed, 5).map((card) => card.id)).toEqual([first.id]);
    expect(recentCards(trashed, 0)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 视图项宽松收敛（供 migrate 复用）
// ---------------------------------------------------------------------------

describe('normalizeViewItems', () => {
  it('合法库原样返回（引用相等）', () => {
    const { db, board } = libraryFixture();
    const card = textCard('合法卡', 'lib_ai');
    let valid = insertCard(db, card);
    valid = mountCardToView(valid, board.id, card.id).db;
    expect(normalizeViewItems(valid)).toBe(valid);
  });

  it('修复悬空 / 重复 / 无根 / 成环 / 坏列与坏坐标，并清掉不属于视图形态的字段', () => {
    const { db: valid } = libraryFixture();
    const card = textCard('卡片', 'lib_ai');
    const card2 = textCard('卡片二', 'lib_ai');
    const based = insertCard(insertCard(valid, card), card2);
    const card3 = textCard('卡片三', 'lib_ai');
    const based3 = insertCard(based, card3);

    const raw: CrystalDb = {
      ...based3,
      views: [
        // 导图：没有根（只有一个指向不存在父级的节点）+ 悬空卡片 + 重复挂载
        {
          id: 'view_map',
          libraryId: 'lib_ai',
          title: '坏导图',
          viewType: 'mindmap',
          sortOrder: '000000A1',
          edges: [{ from: 'x', to: 'y' }],
          createdAt: 0,
          updatedAt: 0,
        },
        // 白板：坏坐标 + 非法连线 + 不属于白板的 legacy columns + 越界视口
        {
          id: 'view_board',
          libraryId: 'lib_ai',
          title: '坏白板',
          viewType: 'board',
          sortOrder: '000000A2',
          columns: ['不应存在'],
          config: {
            edges: [
              { id: 'edge_self', fromItemId: 'vi_b1', toItemId: 'vi_b1' },
              { id: 'edge_ghost', fromItemId: 'vi_b1', toItemId: 'vi_missing' },
              { id: 'edge_dup_a', fromItemId: 'vi_b1', toItemId: 'vi_b2' },
              { id: 'edge_dup_b', fromItemId: 'vi_b2', toItemId: 'vi_b1' },
              { id: 'edge_ok', fromItemId: 'vi_b2', toItemId: 'vi_b3', label: ' 关系 ', fromAnchor: 'right' },
            ],
            viewport: { x: 0, y: 0, zoom: 99 },
          },
          createdAt: 0,
          updatedAt: 0,
        },
        // 看板：列定义带空 / 重复项；看板不该有视口
        {
          id: 'view_kanban',
          libraryId: 'lib_ai',
          title: '坏看板',
          viewType: 'kanban',
          sortOrder: '000000A3',
          config: {
            columns: ['待梳理', '待梳理', '  ', '推进中'],
            viewport: { x: 0, y: 0, zoom: 1 },
          },
          createdAt: 0,
          updatedAt: 0,
        },
        // 另一个导图：完全没有节点 → 补根
        {
          id: 'view_empty_map',
          libraryId: 'lib_ai',
          title: '空导图',
          viewType: 'mindmap',
          sortOrder: '000000A4',
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      viewItems: [
        // 坏导图：n1 悬空（父不存在）、n2<n3 成环；卡片挂在悬空父级上
        {
          id: 'vi_n1',
          viewId: 'view_map',
          itemKind: 'node',
          parentItemId: 'vi_ghost',
          title: '悬空分支',
          sortOrder: 'bad',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_n2',
          viewId: 'view_map',
          itemKind: 'node',
          parentItemId: 'vi_n3',
          title: '环 A',
          sortOrder: '000000B1',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_n3',
          viewId: 'view_map',
          itemKind: 'node',
          parentItemId: 'vi_n2',
          title: '环 B',
          sortOrder: '000000B2',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_mc1',
          viewId: 'view_map',
          itemKind: 'card',
          cardId: card.id,
          parentItemId: 'vi_ghost',
          sortOrder: '000000B3',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_mc2',
          viewId: 'view_map',
          itemKind: 'card',
          cardId: card.id,
          parentItemId: 'vi_n2',
          sortOrder: '000000B4',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_orphan_view',
          viewId: 'view_missing',
          itemKind: 'node',
          parentItemId: null,
          title: '视图不存在的项',
          sortOrder: '000000B5',
          createdAt: 0,
          updatedAt: 0,
        },
        // 白板：坏坐标 + 坏 Section + 指向不存在分区的卡片
        {
          id: 'vi_b1',
          viewId: 'view_board',
          itemKind: 'card',
          cardId: card.id,
          posX: -5,
          posY: Number.NaN,
          sortOrder: '000000C1',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_sec_bad',
          viewId: 'view_board',
          itemKind: 'section',
          title: '   ',
          posX: -5,
          posY: -8,
          width: 100,
          height: 40,
          color: 'neon' as unknown as SectionColor,
          parentItemId: 'vi_should_be_dropped' as unknown as null,
          sortOrder: '000000C2',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_b2',
          viewId: 'view_board',
          itemKind: 'card',
          cardId: card2.id,
          parentItemId: 'vi_sec_bad',
          posX: 40,
          posY: 80,
          sortOrder: '000000C3',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_b3',
          viewId: 'view_board',
          itemKind: 'card',
          cardId: card3.id,
          parentItemId: 'vi_ghost_section',
          posX: 400,
          posY: 80,
          sortOrder: '000000C4',
          createdAt: 0,
          updatedAt: 0,
        },
        {
          id: 'vi_b_node',
          viewId: 'view_board',
          itemKind: 'node',
          parentItemId: null,
          title: '白板里的分支',
          sortOrder: '000000C5',
          createdAt: 0,
          updatedAt: 0,
        },
        // 看板：非法列键
        {
          id: 'vi_k1',
          viewId: 'view_kanban',
          itemKind: 'card',
          cardId: card.id,
          columnKey: '不存在的列',
          sortOrder: '000000D1',
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    };

    const fixed = normalizeViewItems(raw);
    expect(fixed).not.toBe(raw);
    expect(checkInvariants(fixed)).toEqual([]);

    // 坏导图：恰好一个根，父子合法，卡片挂到有效分支
    const mapNodes = fixed.viewItems.filter(
      (item): item is ViewNodeItem => isViewNodeItem(item) && item.viewId === 'view_map',
    );
    expect(mapNodes.filter((node) => node.parentItemId === null)).toHaveLength(1);
    const mapCards = fixed.viewItems.filter(
      (item): item is ViewCardItem => isViewCardItem(item) && item.viewId === 'view_map',
    );
    expect(mapCards).toHaveLength(1); // 重复挂载被去掉
    const nodeIds = new Set(mapNodes.map((node) => node.id));
    expect(mapCards[0].parentItemId && nodeIds.has(mapCards[0].parentItemId)).toBe(true);
    // 视图不存在的项被丢掉
    expect(fixed.viewItems.some((item) => item.id === 'vi_orphan_view')).toBe(false);
    // 白板里不能有 node 项；坐标修复成非负有限数
    expect(fixed.viewItems.some((item) => item.id === 'vi_b_node')).toBe(false);
    const boardItem1 = fixed.viewItems.find((item) => item.id === 'vi_b1') as ViewCardItem;
    expect(boardItem1.posX).toBeGreaterThanOrEqual(0);
    expect(boardItem1.posY).toBeGreaterThanOrEqual(0);

    // v5：坏的 Section 被修成合法：标题兜底、坐标非负、尺寸收敛、色板回落、不参与父子层级
    const fixedSection = fixed.viewItems.find(
      (item): item is ViewSectionItem => item.id === 'vi_sec_bad' && isViewSectionItem(item),
    )!;
    expect(fixedSection).toMatchObject({
      title: '新分区',
      posX: 0,
      posY: 0,
      width: 160,
      height: 80,
      color: DEFAULT_SECTION_COLOR,
    });
    expect(fixedSection.parentItemId).toBeUndefined();
    // 卡片指向的分区存在 → 保留归属；指向不存在分区 → 清空（自由卡片）
    expect((fixed.viewItems.find((item) => item.id === 'vi_b2') as ViewCardItem).parentItemId).toBe(
      'vi_sec_bad',
    );
    expect((fixed.viewItems.find((item) => item.id === 'vi_b3') as ViewCardItem).parentItemId).toBeNull();

    // 白板连线：自环 / 悬空端点 / 无序重复都被清掉；留下的连线补 id、trim 关系词、保留合法锚点
    const boardView = fixed.views.find((view) => view.id === 'view_board')!;
    expect(boardView.edges).toBeUndefined();
    expect(boardView.columns).toBeUndefined();
    expect(boardView.config?.edges).toHaveLength(2);
    expect(boardView.config?.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fromItemId: 'vi_b1', toItemId: 'vi_b2' }),
        expect.objectContaining({ fromItemId: 'vi_b2', toItemId: 'vi_b3', label: '关系', fromAnchor: 'right' }),
      ]),
    );
    for (const edge of boardView.config?.edges ?? []) {
      expect(edge.id).toBeTruthy();
    }
    // 视口 zoom 收敛到 3
    expect(boardView.config?.viewport).toEqual({ x: 0, y: 0, zoom: 3 });

    // 非白板视图的 edges / 非看板视图的 columns 被清掉（legacy 字段也从记录上摘掉）
    const mapView = fixed.views.find((view) => view.id === 'view_map')!;
    expect(mapView.edges).toBeUndefined();
    expect(mapView.config?.edges).toBeUndefined();
    // 看板列去重去空；看板的视口被摘掉
    const kanban = fixed.views.find((view) => view.id === 'view_kanban')!;
    expect(kanban.columns).toBeUndefined();
    expect(kanban.config?.columns).toEqual(['待梳理', '推进中']);
    expect(kanban.config?.viewport).toBeUndefined();
    const kanbanItem = fixed.viewItems.find((item) => item.id === 'vi_k1') as ViewCardItem;
    expect(kanbanItem.columnKey).toBe('待梳理');
    // 空导图补了根节点（标题 = 主库名）
    const emptyMapRoot = fixed.viewItems.find(
      (item): item is ViewNodeItem =>
        isViewNodeItem(item) && item.viewId === 'view_empty_map' && item.parentItemId === null,
    );
    expect(emptyMapRoot?.title).toBe('AI 推理架构');

    // 幂等：再跑一次不再变化
    expect(normalizeViewItems(fixed)).toBe(fixed);
  });
});

// ---------------------------------------------------------------------------
// v5：白板 Section 分区
// ---------------------------------------------------------------------------

/** 一个主库 + 白板 + 3 张卡 + 一块「KV 瓶颈」分区（卡片还没挂）。 */
function sectionFixture() {
  const fixture = libraryFixture();
  const a = textCard('分区卡 A', 'lib_ai');
  const b = textCard('分区卡 B', 'lib_ai');
  const free = textCard('自由卡', 'lib_ai');
  let db = insertCard(fixture.db, a);
  db = insertCard(db, b);
  db = insertCard(db, free);
  const created = createBoardSection(db, {
    viewId: fixture.board.id,
    title: 'KV 瓶颈',
    x: 100,
    y: 100,
    width: 320,
    height: 240,
    color: 'indigo',
  });
  return { ...fixture, db: created.db, section: created.section!, cards: { a, b, free } };
}

describe('白板 Section 分区（v5）', () => {
  it('createBoardSection：只有白板能建；标题 / 坐标 / 尺寸 / 色板全部收敛', () => {
    const { db: base, board, mindmap } = libraryFixture();
    const created = createBoardSection(base, {
      viewId: board.id,
      title: '   ',
      x: -10,
      y: Number.NaN,
      width: 9999,
      height: 10,
      color: 'neon' as unknown as SectionColor,
    });
    const section = created.section!;
    expect(section.itemKind).toBe('section');
    expect(section).toMatchObject({
      title: '新分区',
      posX: 0,
      posY: 24,
      width: 2400,
      height: 80,
      color: DEFAULT_SECTION_COLOR,
    });
    expect(section.parentItemId).toBeUndefined();
    expectValid(created.db);

    const defaults = createBoardSection(base, {
      viewId: board.id,
      title: '  KV 瓶颈  ',
      x: 40,
      y: 50,
    });
    expect(defaults.section).toMatchObject({
      title: 'KV 瓶颈',
      posX: 40,
      posY: 50,
      width: DEFAULT_SECTION_WIDTH,
      height: DEFAULT_SECTION_HEIGHT,
      color: DEFAULT_SECTION_COLOR,
    });
    expectValid(defaults.db);

    // 非白板 / 视图不存在：返回 null 且原样返回（不造非法视图项）
    expect(createBoardSection(base, { viewId: mindmap.id, title: 'x', x: 1, y: 1 })).toEqual({
      db: base,
      section: null,
    });
    expect(createBoardSection(base, { viewId: 'view_missing', title: 'x', x: 1, y: 1 }).db).toBe(base);
  });

  it('renameBoardSection / updateBoardSection：改名 trim、空标题 no-op、坐标尺寸色板收敛', () => {
    const { db, section } = sectionFixture();
    const renamed = renameBoardSection(db, section.id, '  显存瓶颈  ');
    expect(sectionOf(renamed, section.id).title).toBe('显存瓶颈');
    expect(renameBoardSection(renamed, section.id, '   ')).toBe(renamed);
    expect(renameBoardSection(renamed, 'vi_missing', 'x')).toBe(renamed);
    // 卡片 id 不是分区：no-op
    expect(renameBoardSection(renamed, section.id, '显存瓶颈')).toBe(renamed);

    const updated = updateBoardSection(renamed, section.id, {
      x: -5,
      y: 20,
      width: 100,
      height: 5000,
      color: 'rose',
    });
    expect(sectionOf(updated, section.id)).toMatchObject({
      posX: 0,
      posY: 20,
      width: 160,
      height: 2000,
      color: 'rose',
    });
    expect(updateBoardSection(updated, section.id, { x: 0 })).toBe(updated);
    // 非有限 / 非白名单值直接忽略（不会把坏数据写进库）
    expect(
      updateBoardSection(updated, section.id, {
        x: Number.NaN,
        width: Number.POSITIVE_INFINITY,
        color: 'neon' as unknown as SectionColor,
      }),
    ).toBe(updated);
    expectValid(updated);
  });

  it('moveBoardSectionTo：分区与直属子卡片按同一 delta 整体平移，坐标钳非负', () => {
    const { db: seeded, board, section, cards } = sectionFixture();
    let db = mountCardToView(seeded, board.id, cards.a.id, { sectionId: section.id }).db;
    db = mountCardToView(db, board.id, cards.b.id, { sectionId: section.id }).db;
    db = mountCardToView(db, board.id, cards.free.id).db;
    const itemA = boardItem(db, board.id, cards.a.id);
    const itemB = boardItem(db, board.id, cards.b.id);
    const freeItem = boardItem(db, board.id, cards.free.id);
    // 分区内边距落点：x = 100 + 24；第一张 y = 100 + 48，第二张再 +96
    expect(itemA).toMatchObject({ posX: 124, posY: 148 });
    expect(itemB).toMatchObject({ posX: 124, posY: 244 });

    const moved = moveBoardSectionTo(db, section.id, 150, 130);
    expect(sectionOf(moved, section.id)).toMatchObject({ posX: 150, posY: 130 });
    expect(boardItem(moved, board.id, cards.a.id)).toMatchObject({ posX: 174, posY: 178 });
    expect(boardItem(moved, board.id, cards.b.id)).toMatchObject({ posX: 174, posY: 274 });
    // 自由卡片不跟着分区动
    expect(boardItem(moved, board.id, cards.free.id)).toMatchObject({
      posX: freeItem.posX,
      posY: freeItem.posY,
    });
    expectValid(moved);

    // 拖到负坐标：分区钳到 0，子卡按同一 delta 平移后再各自钳非负
    const clamped = moveBoardSectionTo(moved, section.id, -10, -20);
    expect(sectionOf(clamped, section.id)).toMatchObject({ posX: 0, posY: 0 });
    expect(boardItem(clamped, board.id, cards.a.id)).toMatchObject({ posX: 24, posY: 48 });
    expect(boardItem(clamped, board.id, cards.b.id)).toMatchObject({ posX: 24, posY: 144 });
    expectValid(clamped);

    // 原地 / 坏数 / 不存在 / 非分区项：no-op 且引用相等
    expect(moveBoardSectionTo(clamped, section.id, 0, 0)).toBe(clamped);
    expect(moveBoardSectionTo(clamped, section.id, Number.NaN, 10)).toBe(clamped);
    expect(moveBoardSectionTo(clamped, 'vi_missing', 10, 10)).toBe(clamped);
    expect(moveBoardSectionTo(clamped, itemA.id, 10, 10)).toBe(clamped);
  });

  it('deleteBoardSection：分区删除、子卡散开（parentItemId 置空、坐标保留）、连线不受影响', () => {
    const { db: seeded, board, section, cards } = sectionFixture();
    let db = mountCardToView(seeded, board.id, cards.a.id, { sectionId: section.id }).db;
    db = mountCardToView(db, board.id, cards.b.id, { sectionId: section.id }).db;
    db = mountCardToView(db, board.id, cards.free.id).db;
    const itemA = boardItem(db, board.id, cards.a.id);
    const freeItem = boardItem(db, board.id, cards.free.id);
    db = addBoardEdge(db, board.id, itemA.id, freeItem.id, { label: '引用' });
    expect(edgesOf(db, board.id)).toHaveLength(1);

    const next = deleteBoardSection(db, section.id);
    expect(next.viewItems.some((item) => item.id === section.id)).toBe(false);
    for (const cardId of [cards.a.id, cards.b.id]) {
      const item = boardItem(next, board.id, cardId);
      expect(item.parentItemId).toBeNull();
    }
    // 坐标保留：卡片不离开白板，只是散开
    expect(boardItem(next, board.id, cards.a.id)).toMatchObject({
      posX: itemA.posX,
      posY: itemA.posY,
    });
    // 连线只连卡片，不因分区删除而消失
    expect(edgesOf(next, board.id)).toHaveLength(1);
    expectValid(next);

    // 不存在 / 不是分区：no-op
    expect(deleteBoardSection(next, section.id)).toBe(next);
    expect(deleteBoardSection(next, itemA.id)).toBe(next);
  });

  it('moveBoardItemToSection：归入 / 移出 / 换区；悬空分区与外区分区拒绝', () => {
    const { db: seeded, board, cards, ...rest } = sectionFixture();
    const second = createBoardSection(seeded, { viewId: board.id, title: '模型实测', x: 400, y: 100 });
    let db = second.db;
    db = mountCardToView(db, board.id, cards.free.id).db;
    const freeItem = boardItem(db, board.id, cards.free.id);
    const secondSection = second.section!;

    // 归入分区：坐标默认保留
    const movedIn = moveBoardItemToSection(db, freeItem.id, secondSection.id);
    expect(boardItem(movedIn, board.id, cards.free.id)).toMatchObject({
      parentItemId: secondSection.id,
      posX: freeItem.posX,
      posY: freeItem.posY,
    });
    expectValid(movedIn);

    // 带显式坐标：clamp 非负
    const positioned = moveBoardItemToSection(movedIn, freeItem.id, secondSection.id, -10, 30);
    expect(boardItem(positioned, board.id, cards.free.id)).toMatchObject({ posX: 0, posY: 30 });

    // 换区 / 移出
    const swapped = moveBoardItemToSection(positioned, freeItem.id, rest.section.id);
    expect(boardItem(swapped, board.id, cards.free.id).parentItemId).toBe(rest.section.id);
    const movedOut = moveBoardItemToSection(swapped, freeItem.id, null);
    expect(boardItem(movedOut, board.id, cards.free.id).parentItemId).toBeNull();
    expectValid(movedOut);

    // 不存在的分区 / 其它视图的分区：no-op（不造悬空层级）
    expect(moveBoardItemToSection(movedOut, freeItem.id, 'vi_missing')).toBe(movedOut);
    const otherView = createView(movedOut, { libraryId: 'lib_ai', title: '另一块白板', viewType: 'board' });
    const foreign = createBoardSection(otherView.db, {
      viewId: otherView.view.id,
      title: '别的区',
      x: 10,
      y: 10,
    });
    const foreignDb = foreign.db;
    const myItem = boardItem(foreignDb, board.id, cards.free.id);
    expect(moveBoardItemToSection(foreignDb, myItem.id, foreign.section!.id)).toBe(foreignDb);
    // 卡片 id / 节点 id 不是卡片项：no-op
    expect(moveBoardItemToSection(foreignDb, rest.section.id, secondSection.id)).toBe(foreignDb);
  });
});

// ---------------------------------------------------------------------------
// v5：画布视口（config.viewport）
// ---------------------------------------------------------------------------

describe('画布视口（v5）', () => {
  it('setViewViewport：白板 / 导图可记忆，zoom 收敛到 0.2–3，坏数与看板 no-op', () => {
    const { db: base, board, mindmap } = libraryFixture();
    const withViewport = setViewViewport(base, board.id, { x: 120, y: -40, zoom: 1.5 });
    expect(viewById(withViewport, board.id).config?.viewport).toEqual({ x: 120, y: -40, zoom: 1.5 });
    expect(withViewport).not.toBe(base);
    expectValid(withViewport);

    // 导图也共用视口；zoom 上限收敛
    const mapViewport = setViewViewport(withViewport, mindmap.id, { x: 0, y: 0, zoom: 99 });
    expect(viewById(mapViewport, mindmap.id).config?.viewport).toEqual({ x: 0, y: 0, zoom: 3 });
    // zoom 下限收敛
    const min = setViewViewport(mapViewport, board.id, { x: 1, y: 2, zoom: 0.01 });
    expect(viewById(min, board.id).config?.viewport).toEqual({ x: 1, y: 2, zoom: 0.2 });
    // 同值 no-op（引用相等）
    expect(setViewViewport(min, board.id, { x: 1, y: 2, zoom: 0.2 })).toBe(min);
    // 坏数 no-op
    expect(setViewViewport(min, board.id, { x: Number.NaN, y: 0, zoom: 1 })).toBe(min);
    expect(setViewViewport(min, board.id, { x: 0, y: 0, zoom: Number.POSITIVE_INFINITY })).toBe(min);
    expect(setViewViewport(min, 'view_missing', { x: 0, y: 0, zoom: 1 })).toBe(min);
    // 看板不需要视口：no-op
    const kanban = createView(min, { libraryId: 'lib_ai', title: '看板', viewType: 'kanban' });
    expect(setViewViewport(kanban.db, kanban.view.id, { x: 0, y: 0, zoom: 1 })).toBe(kanban.db);
  });

  it('viewport 持久化：更新连线 / 列 / 挂载卡片后仍在，其它 config 字段也保留', () => {
    const { db: base, board } = libraryFixture();
    const card = textCard('挂载卡', 'lib_ai');
    const card2 = textCard('连线卡', 'lib_ai');
    let db = insertCard(base, card);
    db = insertCard(db, card2);
    db = setViewViewport(db, board.id, { x: 33, y: 44, zoom: 0.8 });
    // 挂载卡片 / 增加连线只改 config 的对应键，不丢视口
    db = mountCardToView(db, board.id, card.id).db;
    db = mountCardToView(db, board.id, card2.id).db;
    const item = boardItem(db, board.id, card.id);
    const item2 = boardItem(db, board.id, card2.id);
    db = addBoardEdge(db, board.id, item.id, item2.id, { label: '引用' });
    expect(edgesOf(db, board.id)).toHaveLength(1);
    expect(viewById(db, board.id).config?.viewport).toEqual({ x: 33, y: 44, zoom: 0.8 });
    expectValid(db);

    // patchViewConfig 局部合并：只覆盖显式传入的键
    const patched = patchViewConfig(db, board.id, { edges: [] });
    expect(viewById(patched, board.id).config?.viewport).toEqual({ x: 33, y: 44, zoom: 0.8 });
    expect(viewById(patched, board.id).config?.edges).toEqual([]);

    // 看板列同样持久化：改列 / 挂卡不会把 columns 弄丢
    const kanban = createView(patched, { libraryId: 'lib_ai', title: '看板', viewType: 'kanban' });
    const withColumn = addViewColumn(kanban.db, kanban.view.id, '已废弃');
    expect(columnsOf(withColumn, kanban.view.id)).toEqual([...DEFAULT_KANBAN_COLUMNS, '已废弃']);
    const second = textCard('看板卡', 'lib_ai');
    const mounted = mountCardToView(insertCard(withColumn, second), kanban.view.id, second.id);
    expect(columnsOf(mounted.db, kanban.view.id)).toEqual([...DEFAULT_KANBAN_COLUMNS, '已废弃']);
    expectValid(mounted.db);
  });
});

// ---------------------------------------------------------------------------
// v5：Section ⇄ 导图分支互通
// ---------------------------------------------------------------------------

describe('Section ⇄ 导图互通（v8）', () => {
  it('createMindmapSkeletonFromBoard：Section 变一级分支、分区卡片跟挂、自由卡片不迁移', () => {
    const { db: base, board } = libraryFixture();
    const a = textCard('A 卡', 'lib_ai');
    const b = textCard('B 卡', 'lib_ai');
    const free = textCard('自由卡', 'lib_ai');
    let db = insertCard(base, a);
    db = insertCard(db, b);
    db = insertCard(db, free);

    const s1 = createBoardSection(db, { viewId: board.id, title: 'KV 瓶颈', x: 24, y: 24 });
    db = s1.db;
    const s2 = createBoardSection(db, { viewId: board.id, title: '模型实测', x: 400, y: 24 });
    db = s2.db;
    db = mountCardToView(db, board.id, a.id, { sectionId: s1.section!.id }).db;
    db = mountCardToView(db, board.id, b.id, { sectionId: s2.section!.id }).db;
    db = mountCardToView(db, board.id, free.id).db;

    const result = createMindmapSkeletonFromBoard(db, board.id);
    expect(result.viewId).toBeTruthy();
    const mapView = viewById(result.db, result.viewId!);
    expect(mapView).toMatchObject({ viewType: 'mindmap', libraryId: 'lib_ai' });
    expect(mapView.title).toBe('整理白板 · 骨架');
    expectValid(result.db);

    const nodes = result.db.viewItems.filter(
      (item): item is ViewNodeItem => isViewNodeItem(item) && item.viewId === mapView.id,
    );
    expect(nodes).toHaveLength(3); // 根 + 2 个一级分支
    const root = nodes.find((node) => node.parentItemId === null)!;
    expect(root.title).toBe('AI 推理架构');
    const branches = nodes
      .filter((node) => node.parentItemId === root.id)
      .sort((left, right) => (left.sortOrder < right.sortOrder ? -1 : 1));
    expect(branches.map((node) => node.title)).toEqual(['KV 瓶颈', '模型实测']);

    const cardItems = result.db.viewItems.filter(
      (item): item is ViewCardItem =>
        isViewCardItem(item) && item.viewId === mapView.id,
    );
    expect(cardItems).toHaveLength(2);
    expect(cardItems.find((item) => item.cardId === a.id)?.parentItemId).toBe(branches[0].id);
    expect(cardItems.find((item) => item.cardId === b.id)?.parentItemId).toBe(branches[1].id);
    // 自由卡片不迁移：白板上的随手乱放不等于导图分支归属
    expect(cardItems.some((item) => item.cardId === free.id)).toBe(false);

    // 每次调用生成新视图，标题重名自动加后缀
    const again = createMindmapSkeletonFromBoard(result.db, board.id);
    expect(again.viewId).not.toBe(result.viewId);
    expect(viewById(again.db, again.viewId!).title).toBe('整理白板 · 骨架 2');
    expectValid(again.db);

    // 不是白板 / 不存在：no-op
    expect(createMindmapSkeletonFromBoard(db, 'view_missing')).toEqual({ db, viewId: null });
    const mindmapView = db.views.find((view) => view.viewType === 'mindmap')!;
    expect(createMindmapSkeletonFromBoard(db, mindmapView.id)).toEqual({ db, viewId: null });
  });

  it('flattenMindmapToBoard：一级分支 → 两列网格 Section、卡片随迁、深层卡片不迁移', () => {
    const { db: base, mindmap, root } = libraryFixture();
    const n1 = addViewNode(base, { viewId: mindmap.id, parentItemId: root.id, title: 'KV 瓶颈' });
    const n2 = addViewNode(n1.db, { viewId: mindmap.id, parentItemId: root.id, title: '模型实测' });
    const n3 = addViewNode(n2.db, { viewId: mindmap.id, parentItemId: root.id, title: '交互测算' });
    const deep = addViewNode(n3.db, { viewId: mindmap.id, parentItemId: n1.node!.id, title: '深层分支' });
    let db = deep.db;
    const cards = {
      a: textCard('A', 'lib_ai'),
      b: textCard('B', 'lib_ai'),
      c: textCard('C', 'lib_ai'),
      deep: textCard('深层卡', 'lib_ai'),
    };
    for (const card of Object.values(cards)) db = insertCard(db, card);
    db = mountCardToView(db, mindmap.id, cards.a.id, { parentItemId: n1.node!.id }).db;
    db = mountCardToView(db, mindmap.id, cards.b.id, { parentItemId: n1.node!.id }).db;
    db = mountCardToView(db, mindmap.id, cards.c.id, { parentItemId: n2.node!.id }).db;
    db = mountCardToView(db, mindmap.id, cards.deep.id, { parentItemId: deep.node!.id }).db;

    const result = flattenMindmapToBoard(db, mindmap.id);
    expect(result.viewId).toBeTruthy();
    const boardView = viewById(result.db, result.viewId!);
    expect(boardView).toMatchObject({ viewType: 'board', libraryId: 'lib_ai' });
    expect(boardView.title).toBe('知识导图 · 分区');
    expectValid(result.db);

    const sections = result.db.viewItems
      .filter((item): item is ViewSectionItem => isViewSectionItem(item) && item.viewId === boardView.id)
      .sort((left, right) => (left.sortOrder < right.sortOrder ? -1 : 1));
    expect(sections.map((section) => section.title)).toEqual(['KV 瓶颈', '模型实测', '交互测算']);
    // 两列网格：0/1 同行（y 相同），2 换行（y 更大）；行高按本行最高分区
    expect(sections[0].posX).toBe(48);
    expect(sections[1].posX).toBe(48 + DEFAULT_SECTION_WIDTH + 64);
    expect(sections[0].posY).toBe(48);
    expect(sections[1].posY).toBe(48);
    expect(sections[2].posX).toBe(48);
    expect(sections[2].posY).toBeGreaterThan(sections[0].posY);
    // 两级分支 2 张卡 → 分区高度按卡片数自动扩展
    expect(sections[0].height).toBeGreaterThan(DEFAULT_SECTION_HEIGHT);
    // 分区矩形互不重叠
    const rects = sections.map((section) => sectionRect(section));
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i];
        const b = rects[j];
        const overlapX = a.x < b.x + b.width && b.x < a.x + a.width;
        const overlapY = a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlapX && overlapY).toBe(false);
      }
    }
    // 一层分支的卡片随迁并落在分区内；深层分支的卡片不迁移
    const boardCards = result.db.viewItems.filter(
      (item): item is ViewCardItem => isViewCardItem(item) && item.viewId === boardView.id,
    );
    expect(boardCards).toHaveLength(3);
    expect(boardCards.some((item) => item.cardId === cards.deep.id)).toBe(false);
    const sectionById = new Map(sections.map((section) => [section.id, section]));
    for (const item of boardCards) {
      const section = sectionById.get(item.parentItemId ?? '');
      expect(section).toBeDefined();
      const rect = sectionRect(section!);
      expect(item.posX).toBeGreaterThanOrEqual(rect.x);
      expect(item.posY).toBeGreaterThanOrEqual(rect.y);
      expect(item.posX! + 248).toBeLessThanOrEqual(rect.x + rect.width);
    }
  });

  it('flattenMindmapToBoard：没有一级分支时根卡片退化成「未分叉」分区；空导图只建空板', () => {
    const { db: base, mindmap, root } = libraryFixture();
    const a = textCard('根卡 A', 'lib_ai');
    const b = textCard('根卡 B', 'lib_ai');
    let db = insertCard(base, a);
    db = insertCard(db, b);
    db = mountCardToView(db, mindmap.id, a.id, { parentItemId: root.id }).db;
    db = mountCardToView(db, mindmap.id, b.id, { parentItemId: root.id }).db;

    const result = flattenMindmapToBoard(db, mindmap.id);
    const boardView = viewById(result.db, result.viewId!);
    const sections = result.db.viewItems.filter(
      (item): item is ViewSectionItem => isViewSectionItem(item) && item.viewId === boardView.id,
    );
    expect(sections).toHaveLength(1);
    expect(sections[0].title).toBe('未分叉');
    const boardCards = result.db.viewItems.filter(
      (item): item is ViewCardItem => isViewCardItem(item) && item.viewId === boardView.id,
    );
    expect(boardCards).toHaveLength(2);
    expect(boardCards.every((item) => item.parentItemId === sections[0].id)).toBe(true);
    expectValid(result.db);

    // 空导图：只建一块空板，没有分区
    const empty = createView(emptyDb(), { libraryId: UNCATEGORIZED_LIB_ID, title: '空导图', viewType: 'mindmap' });
    const emptyResult = flattenMindmapToBoard(empty.db, empty.view.id);
    const emptyBoard = viewById(emptyResult.db, emptyResult.viewId!);
    expect(emptyBoard.viewType).toBe('board');
    expect(
      emptyResult.db.viewItems.filter(
        (item) => isViewSectionItem(item) && item.viewId === emptyBoard.id,
      ),
    ).toHaveLength(0);
    expectValid(emptyResult.db);

    // 不是导图 / 不存在：no-op
    const boardViewId = result.viewId!;
    expect(flattenMindmapToBoard(result.db, boardViewId)).toEqual({ db: result.db, viewId: null });
    expect(flattenMindmapToBoard(result.db, 'view_missing')).toEqual({ db: result.db, viewId: null });
  });
});

describe('Heptabase 白板成组 / 批量移动 / 自动整理 / 反转连线', () => {
  it('groupBoardItemsIntoSection：按选中卡片包围盒建分区并归入子卡，靠近左上角时自动留出标题栏', () => {
    const { db: base, board } = libraryFixture();
    const a = textCard('卡 A', 'lib_ai');
    const b = textCard('卡 B', 'lib_ai');
    let db = insertCard(base, a);
    db = insertCard(db, b);
    db = mountCardToView(db, board.id, a.id).db;
    db = mountCardToView(db, board.id, b.id).db;
    const itemA = boardItem(db, board.id, a.id);
    const itemB = boardItem(db, board.id, b.id);
    db = moveBoardItem(db, itemA.id, 10, 10);
    db = moveBoardItem(db, itemB.id, 300, 180);

    const grouped = groupBoardItemsIntoSection(db, board.id, [itemA.id, itemB.id], {
      title: '核心推理',
      color: 'indigo',
    });
    expect(grouped.section).not.toBeNull();
    expect(grouped.section?.title).toBe('核心推理');
    expect(grouped.section?.color).toBe('indigo');
    const nextA = boardItem(grouped.db, board.id, a.id);
    const nextB = boardItem(grouped.db, board.id, b.id);
    expect(nextA.parentItemId).toBe(grouped.section!.id);
    expect(nextB.parentItemId).toBe(grouped.section!.id);
    expect(nextA.posY).toBeGreaterThanOrEqual(grouped.section!.posY + 32);
    expectValid(grouped.db);
  });

  it('moveBoardItemsBatch 与 tidyBoardSection：一次原子平移多张卡，并按干净网格整齐排好分区', () => {
    const { db: base, board } = libraryFixture();
    const a = textCard('卡 1', 'lib_ai');
    const b = textCard('卡 2', 'lib_ai');
    const c = textCard('卡 3', 'lib_ai');
    let db = insertCard(base, a);
    db = insertCard(db, b);
    db = insertCard(db, c);
    db = mountCardToView(db, board.id, a.id).db;
    db = mountCardToView(db, board.id, b.id).db;
    db = mountCardToView(db, board.id, c.id).db;
    const itemA = boardItem(db, board.id, a.id);
    const itemB = boardItem(db, board.id, b.id);
    const itemC = boardItem(db, board.id, c.id);

    const created = createBoardSection(db, { viewId: board.id, title: '实验区', x: 80, y: 80 });
    db = created.db;
    const secId = created.section!.id;

    const batched = moveBoardItemsBatch(db, board.id, [
      { itemId: itemA.id, x: 400, y: 200, sectionId: secId },
      { itemId: itemB.id, x: 110, y: 120, sectionId: secId },
      { itemId: itemC.id, x: 520, y: 410, sectionId: secId },
    ]);
    expect(boardItem(batched, board.id, a.id).parentItemId).toBe(secId);
    expect(boardItem(batched, board.id, b.id).posX).toBe(110);
    expectValid(batched);

    const tidied = tidyBoardSection(batched, secId);
    const secAfter = tidied.viewItems.find((i) => i.id === secId) as ViewSectionItem;
    const tidyB = boardItem(tidied, board.id, b.id);
    const tidyA = boardItem(tidied, board.id, a.id);
    expect(tidyB.posX).toBe(secAfter.posX + 16);
    expect(tidyA.posX).toBeGreaterThan(tidyB.posX!);
    expectValid(tidied);
  });

  it('reverseBoardEdge：互换起终点与锚点，保留关系词', () => {
    const { db: base, board } = libraryFixture();
    const a = textCard('前因', 'lib_ai');
    const b = textCard('后果', 'lib_ai');
    let db = insertCard(base, a);
    db = insertCard(db, b);
    db = mountCardToView(db, board.id, a.id).db;
    db = mountCardToView(db, board.id, b.id).db;
    const itemA = boardItem(db, board.id, a.id);
    const itemB = boardItem(db, board.id, b.id);

    const withEdge = addBoardEdge(db, board.id, itemA.id, itemB.id, {
      fromAnchor: 'right',
      toAnchor: 'left',
      label: '导致',
    });
    const edgeId = edgesOf(withEdge, board.id)[0].id;
    const reversed = reverseBoardEdge(withEdge, board.id, edgeId);
    expect(edgesOf(reversed, board.id)[0]).toMatchObject({
      id: edgeId,
      fromItemId: itemB.id,
      toItemId: itemA.id,
      fromAnchor: 'left',
      toAnchor: 'right',
      label: '导致',
    });
    expectValid(reversed);
  });
});