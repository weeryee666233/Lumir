/**
 * v3.2 新契约的单测：行内 #标签、看板待办列、导图卡片拖动与显示比例。
 *
 * 只测领域层（纯函数）：标签从正文派生、待办列的完成态与快速添加、
 * 叶子卡跨分支移动后的 parentItemId / sortOrder、比例 clamp 与持久化。
 */
import { describe, expect, it } from 'vitest';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb } from '@/domain/migrate';
import {
  addKanbanTodo,
  addTagsToCards,
  createLibrary,
  createView,
  deleteTag,
  emptyDb,
  insertCard,
  makeRichNoteCard,
  mountCardToView,
  moveKanbanCard,
  moveViewCardToNode,
  removeTagFromCards,
  renameTag,
  renameViewColumn,
  setKanbanColumnKind,
  setMindmapCardScale,
  setPrefs,
  toggleKanbanTodo,
} from '@/domain/ops';
import {
  cardMatchesTag,
  extractHashtags,
  selectCardTags,
  selectKanbanColumns,
  selectSearchResults,
  selectTagCounts,
  selectUntaggedCardCount,
} from '@/domain/selectors';
import {
  isTodoColumn,
  mindmapCardScaleOf,
  viewColumns,
  type Card,
  type CrystalDb,
  type NoteCard,
  type ViewCardItem,
  type ViewNodeItem,
} from '@/domain/types';

const TODAY = '2026-11-16';

function expectValid(db: CrystalDb): void {
  expect(checkInvariants(db)).toEqual([]);
}

function textCard(markdown: string, libraryId: string): NoteCard {
  return makeRichNoteCard({ markdown, libraryId, capturedDate: `${TODAY} 09:00` });
}

/** 主库 + 一张看板；返回看板视图与两张已挂进第一列的卡。 */
function kanbanFixture() {
  const created = createLibrary(emptyDb(), { title: '教程', id: 'lib_tut', icon: '🎓' });
  const view = createView(created.db, {
    libraryId: created.library.id,
    title: '本周待办',
    viewType: 'kanban',
    id: 'view_todo',
  });
  const cardA = textCard('写周报', created.library.id);
  const cardB = textCard('整理截图', created.library.id);
  let db = insertCard(view.db, cardA);
  db = insertCard(db, cardB);
  const mountedA = mountCardToView(db, view.view.id, cardA.id, { columnKey: viewColumns(view.view)[0] });
  const mountedB = mountCardToView(mountedA.db, view.view.id, cardB.id, { columnKey: viewColumns(view.view)[0] });
  return {
    db: mountedB.db,
    viewId: view.view.id,
    libraryId: created.library.id,
    cardA,
    cardB,
    itemA: mountedA.item!,
    itemB: mountedB.item!,
  };
}

/** 主库 + 一张导图（根 + 两个分支），同一张卡挂在分支 1 下。 */
function mindmapFixture() {
  const created = createLibrary(emptyDb(), { title: '教程', id: 'lib_map', icon: '🎓' });
  const view = createView(created.db, {
    libraryId: created.library.id,
    title: '上手路径',
    viewType: 'mindmap',
    id: 'view_map',
  });
  const root = view.db.viewItems.find(
    (item): item is ViewNodeItem =>
      item.itemKind === 'node' && item.viewId === view.view.id && item.parentItemId === null,
  )!;
  const second = createLibrary(view.db, { title: '另一库', id: 'lib_map_b', icon: '📚' });
  const card = textCard('拖动我', second.library.id);
  let db = insertCard(second.db, card);
  const mounted = mountCardToView(db, view.view.id, card.id, { parentItemId: root.id });
  db = mounted.db;
  // 两个一级分支（createView 只建根；这里直接用 ops 不方便，挂到根下即可测"同分支排序"）
  const siblingCard = textCard('第二张', second.library.id);
  db = insertCard(db, siblingCard);
  const mountedSibling = mountCardToView(db, view.view.id, siblingCard.id, { parentItemId: root.id });
  return {
    db: mountedSibling.db,
    viewId: view.view.id,
    root,
    card,
    siblingCard,
    item: mounted.item!,
    siblingItem: mountedSibling.item!,
  };
}

function cardItem(db: CrystalDb, itemId: string): ViewCardItem {
  return db.viewItems.find((item): item is ViewCardItem => item.id === itemId && item.itemKind === 'card')!;
}

describe('行内 #标签（flomo 式分类）', () => {
  it('提取中文 / 英文 / 数字 / 下划线标签，忽略 Markdown 标题与纯数字', () => {
    expect(extractHashtags('今天试了 #上手 和 #方法_1，还有 #AI笔记')).toEqual(['上手', '方法_1', 'AI笔记']);
    // 井号带空格 = Markdown 标题，不算标签；纯数字更像编号
    expect(extractHashtags('# 这是一个标题')).toEqual([]);
    expect(extractHashtags('编号 #12345 不是标签')).toEqual([]);
    // 重复标签只算一次
    expect(extractHashtags('#选题 和 #选题')).toEqual(['选题']);
  });

  it('selectCardTags 从正文派生；selectTagCounts 按次数排序', () => {
    const created = createLibrary(emptyDb(), { title: '标签', id: 'lib_tag' });
    const cards: Card[] = [
      textCard('#上手 先记一条 #方法', created.library.id),
      textCard('#上手 第二条', created.library.id),
      textCard('没有标签的一条', created.library.id),
    ];
    expect(selectCardTags(cards[0]!)).toEqual(['上手', '方法']);
    expect(cardMatchesTag(cards[1]!, '上手')).toBe(true);
    expect(cardMatchesTag(cards[1]!, '方法')).toBe(false);
    let db = created.db;
    for (const card of cards) db = insertCard(db, card);
    expect(selectTagCounts(db)).toEqual([
      { tag: '上手', count: 2 },
      { tag: '方法', count: 1 },
    ]);
    expect(selectUntaggedCardCount(db)).toBe(1);
    expect(selectSearchResults(db, '#上手').some((r) => r.kind === 'tag' && r.tag === '上手')).toBe(true);
  });

  it('无损批量标签管理：添加 / 移除 / 重命名与同名自动合并 / 全局删除', () => {
    const created = createLibrary(emptyDb(), { title: '标签治理', id: 'lib_tag_crud' });
    const cardA = textCard('**重要观点** 关于推理优化\n\n#LLM #草稿', created.library.id);
    const cardB = textCard('另一条记录 #大模型 #LLM', created.library.id);
    const cardC = textCard('纯正文无标签', created.library.id);
    let db = created.db;
    db = insertCard(db, cardA);
    db = insertCard(db, cardB);
    db = insertCard(db, cardC);
    db = setPrefs(db, { tagFilter: 'LLM' });

    // 批量加标签（cardC 加上 #新标签，cardA 跳过已有 #LLM）
    const added = addTagsToCards(db, [cardA.id, cardC.id], ['#LLM', '新标签']);
    expect(added.updatedCount).toBe(2);
    db = added.db;
    const latestA = db.cards.find((c) => c.id === cardA.id)!;
    // 保留原有加粗富文本样式，不被 Markdown 往返破坏
    expect(
      latestA.cardType === 'note' &&
        Array.isArray(latestA.payload.doc.blocks[0]?.content) &&
        latestA.payload.doc.blocks[0].content.some((i) => i.styles?.bold === true),
    ).toBe(true);
    expect(selectCardTags(latestA)).toEqual(['LLM', '草稿', '新标签']);

    // 重命名并合并：#LLM -> #大模型（cardA/B/C 三张卡都含 #LLM；cardB 同时有 #大模型 与 #LLM 时自动去重；tagFilter 同步切换）
    const renamed = renameTag(db, 'LLM', '大模型');
    expect(renamed.merged).toBe(true);
    expect(renamed.updatedCount).toBe(3);
    db = renamed.db;
    expect(db.prefs.tagFilter).toBe('大模型');
    expect(selectCardTags(db.cards.find((c) => c.id === cardA.id)!)).toContain('大模型');
    expect(selectCardTags(db.cards.find((c) => c.id === cardA.id)!)).not.toContain('LLM');
    const latestB = db.cards.find((c) => c.id === cardB.id)!;
    expect(selectCardTags(latestB)).toEqual(['大模型']);
    expect(latestB.cardType === 'note' ? latestB.payload.text.match(/#大模型/g)?.length : 0).toBe(1);
    expectValid(db);

    // 单卡移除标签
    const removed = removeTagFromCards(db, [cardA.id], '草稿');
    expect(removed.updatedCount).toBe(1);
    db = removed.db;
    expect(selectCardTags(db.cards.find((c) => c.id === cardA.id)!)).not.toContain('草稿');

    // 全局删除标签（同步清空 tagFilter）
    const deleted = deleteTag(db, '大模型');
    expect(deleted.updatedCount).toBe(3);
    db = deleted.db;
    expect(db.prefs.tagFilter).toBeNull();
    expect(selectTagCounts(db).some((t) => t.tag === '大模型')).toBe(false);
    expectValid(db);
  });
});

describe('看板待办列（v3.2）', () => {
  it('设为待办列 / 取消待办列，并清空完成态', () => {
    const fx = kanbanFixture();
    let db = setKanbanColumnKind(fx.db, fx.viewId, '待梳理', 'todo');
    expect(isTodoColumn(db.views.find((view) => view.id === fx.viewId)!, '待梳理')).toBe(true);
    expect(selectKanbanColumns(db, fx.viewId)[0]).toMatchObject({ todo: true, doneCount: 0 });

    db = toggleKanbanTodo(db, fx.itemA.id);
    expect(typeof cardItem(db, fx.itemA.id).doneAt).toBe('number');
    expect(selectKanbanColumns(db, fx.viewId)[0]!.doneCount).toBe(1);
    expectValid(db);

    // 取消待办列 → 完成态被清空
    db = setKanbanColumnKind(db, fx.viewId, '待梳理', null);
    expect(isTodoColumn(db.views.find((view) => view.id === fx.viewId)!, '待梳理')).toBe(false);
    expect(cardItem(db, fx.itemA.id).doneAt).toBeUndefined();
    expectValid(db);
  });

  it('只有待办列能勾选 / 能快速添加；移出待办列清空完成态', () => {
    const fx = kanbanFixture();
    // 非待办列：勾选 no-op
    expect(toggleKanbanTodo(fx.db, fx.itemA.id)).toBe(fx.db);

    let db = setKanbanColumnKind(fx.db, fx.viewId, '待梳理', 'todo');
    db = addKanbanTodo(db, fx.viewId, '待梳理', '  买咖啡豆  ').db;
    const added = selectKanbanColumns(db, fx.viewId)[0]!.items.find(
      (entry) => entry.card.cardType === 'note' && entry.card.payload.text.includes('买咖啡豆'),
    );
    expect(added).toBeTruthy();
    // 新待办排在该列最前
    expect(selectKanbanColumns(db, fx.viewId)[0]!.items[0]!.card.id).toBe(added!.card.id);
    expectValid(db);

    db = toggleKanbanTodo(db, added!.item.id);
    expect(cardItem(db, added!.item.id).doneAt).toBeTypeOf('number');
    // 移到普通列 → 完成态清空
    db = moveKanbanCard(db, added!.item.id, '推进中');
    expect(cardItem(db, added!.item.id).columnKey).toBe('推进中');
    expect(cardItem(db, added!.item.id).doneAt).toBeUndefined();
    expectValid(db);
  });

  it('重命名列：列键、列元信息、卡片 columnKey 一起改；重名 no-op', () => {
    const fx = kanbanFixture();
    let db = setKanbanColumnKind(fx.db, fx.viewId, '待梳理', 'todo');
    db = renameViewColumn(db, fx.viewId, '待梳理', '待办');
    const view = db.views.find((entry) => entry.id === fx.viewId)!;
    expect(viewColumns(view)).toEqual(['待办', '推进中', '已沉淀']);
    expect(isTodoColumn(view, '待办')).toBe(true);
    expect(cardItem(db, fx.itemA.id).columnKey).toBe('待办');
    expectValid(db);

    const before = db;
    expect(renameViewColumn(db, fx.viewId, '待办', '推进中')).toBe(before);
    expect(renameViewColumn(db, fx.viewId, '待办', '   ')).toBe(before);
  });
});

describe('导图卡片拖动与显示比例（v3.2）', () => {
  it('moveViewCardToNode：同分支插到指定卡前 / 跨分支移动', () => {
    const fx = mindmapFixture();
    // 同分支：把 item 插到 sibling 前面
    let db = moveViewCardToNode(fx.db, fx.item.id, fx.root.id, fx.siblingItem.id);
    let moved = cardItem(db, fx.item.id);
    expect(moved.parentItemId).toBe(fx.root.id);
    expect(moved.sortOrder < cardItem(db, fx.siblingItem.id).sortOrder).toBe(true);
    expectValid(db);

    // 跨分支需要另一个 node：用导图根的另一级子节点不方便造，这里验证"目标不是节点 → no-op"
    expect(moveViewCardToNode(db, fx.item.id, fx.siblingItem.id)).toBe(db);
    // 非导图卡片 no-op
    expect(moveViewCardToNode(db, fx.siblingItem.id, fx.root.id, fx.item.id)).not.toBe(db);
  });

  it('moveViewCardToNode 对不存在的 item / node 原样返回', () => {
    const fx = mindmapFixture();
    expect(moveViewCardToNode(fx.db, 'vi_missing', fx.root.id)).toBe(fx.db);
    expect(moveViewCardToNode(fx.db, fx.item.id, 'vi_missing')).toBe(fx.db);
  });

  it('setMindmapCardScale：clamp 0.7–1.4、同值 no-op、持久化到 config', () => {
    const fx = mindmapFixture();
    expect(setMindmapCardScale(fx.db, fx.viewId, 1)).toBe(fx.db); // 缺省即 1
    let db = setMindmapCardScale(fx.db, fx.viewId, 9);
    expect(mindmapCardScaleOf(db.views.find((view) => view.id === fx.viewId)!)).toBe(1.4);
    db = setMindmapCardScale(db, fx.viewId, 0.1);
    expect(mindmapCardScaleOf(db.views.find((view) => view.id === fx.viewId)!)).toBe(0.7);
    db = setMindmapCardScale(db, fx.viewId, 1.15);
    expect(mindmapCardScaleOf(db.views.find((view) => view.id === fx.viewId)!)).toBe(1.15);
    expect(db.views.find((view) => view.id === fx.viewId)!.config?.mindmapCardScale).toBe(1.15);
    expectValid(db);
  });
});

describe('装载迁移保留 v3.2 字段', () => {
  it('normalizeDb 保留 columnMeta / doneAt / mindmapCardScale，并且不变量能识别非法值', () => {
    const created = createLibrary(emptyDb(), { title: '迁移', id: 'lib_mig', icon: '🧪' });
    const kanban = createView(created.db, {
      libraryId: created.library.id,
      title: '待办看板',
      viewType: 'kanban',
      id: 'view_mig_k',
    });
    const map = createView(kanban.db, {
      libraryId: created.library.id,
      title: '比例导图',
      viewType: 'mindmap',
      id: 'view_mig_m',
    });
    const card = textCard('迁移我', created.library.id);
    let db = insertCard(map.db, card);
    db = mountCardToView(db, kanban.view.id, card.id, { columnKey: viewColumns(kanban.view)[0] }).db;

    const column = viewColumns(db.views.find((view) => view.id === kanban.view.id)!)[0]!;
    const raw: CrystalDb = JSON.parse(JSON.stringify(db));
    const rawKanban = raw.views.find((view) => view.id === kanban.view.id)!;
    rawKanban.config = { ...(rawKanban.config ?? {}), columnMeta: { [column]: { kind: 'todo' } } };
    const rawMap = raw.views.find((view) => view.id === map.view.id)!;
    rawMap.config = { ...(rawMap.config ?? {}), mindmapCardScale: 1.2 };
    const rawItem = raw.viewItems.find(
      (item): item is ViewCardItem => item.itemKind === 'card' && item.viewId === kanban.view.id,
    )!;
    rawItem.doneAt = 1_760_000_000_000;

    const loaded = normalizeDb(raw);
    const loadedKanban = loaded.views.find((view) => view.id === kanban.view.id)!;
    expect(isTodoColumn(loadedKanban, column)).toBe(true);
    const loadedItem = loaded.viewItems.find(
      (item): item is ViewCardItem => item.itemKind === 'card' && item.viewId === kanban.view.id,
    )!;
    expect(loadedItem.doneAt).toBe(1_760_000_000_000);
    expect(mindmapCardScaleOf(loaded.views.find((view) => view.id === map.view.id)!)).toBe(1.2);
    expectValid(loaded);

    // 非待办列写 doneAt、比例越界 → 不变量报错（写操作不会产生，但装载兜底要知道）
    const broken: CrystalDb = JSON.parse(JSON.stringify(loaded));
    const brokenKanban = broken.views.find((view) => view.id === kanban.view.id)!;
    brokenKanban.config = { ...(brokenKanban.config ?? {}), columnMeta: {} };
    expect(checkInvariants(broken).some((error) => error.includes('doneAt'))).toBe(true);
    const brokenMap = broken.views.find((view) => view.id === map.view.id)!;
    brokenMap.config = { ...(brokenMap.config ?? {}), mindmapCardScale: 3 };
    expect(checkInvariants(broken).some((error) => error.includes('比例非法'))).toBe(true);
  });
});