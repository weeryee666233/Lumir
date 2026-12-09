import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb } from '@/domain/migrate';
import { UNCATEGORIZED_LIB_ID, type CrystalDb } from '@/domain/types';

const NOW = new Date('2026-11-17T23:30:00');

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function seed(): CrystalDb {
  return normalizeDb(buildSeedDb(NOW));
}

describe('不变量：正常数据', () => {
  it('种子数据与系统空库都满足全部不变量', () => {
    expect(checkInvariants(seed())).toEqual([]);
    expect(checkInvariants(normalizeDb({}))).toEqual([]);
  });
});

describe('不变量：坏数据必须被点名', () => {
  it('缺少系统主库', () => {
    const db = clone(seed());
    db.libraries = db.libraries.filter((library) => library.id !== UNCATEGORIZED_LIB_ID);
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('系统主库'))).toBe(true);
  });

  it('主库标题为空 / 排序键非法', () => {
    const db = clone(seed());
    db.libraries[1].title = '   ';
    db.libraries[1].sortOrder = 'bad';
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('标题为空'))).toBe(true);
    expect(errors.some((error) => error.includes('sortOrder 非法'))).toBe(true);
  });

  it('视图所属主库不存在', () => {
    const db = clone(seed());
    db.views[0].libraryId = 'lib_missing';
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('所属主库不存在'))).toBe(true);
  });

  it('导图没有根分支 / 父分支跨视图 / 卡片项缺父分支', () => {
    const db = clone(seed());
    const mindmap = db.views.find((view) => view.viewType === 'mindmap')!;
    const nodes = db.viewItems.filter(
      (item) => item.itemKind === 'node' && item.viewId === mindmap.id,
    );
    // 删掉根节点，再让一个卡片项没有父分支
    db.viewItems = db.viewItems.filter((item) => item.id !== nodes[0].id);
    const cardItem = db.viewItems.find(
      (item) => item.itemKind === 'card' && item.viewId === mindmap.id,
    );
    if (cardItem && cardItem.itemKind === 'card') cardItem.parentItemId = null;
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('根分支'))).toBe(true);
    expect(errors.some((error) => error.includes('parentItemId'))).toBe(true);
  });

  it('白板混入 node 项 / 看板列名不存在', () => {
    const db = clone(seed());
    const board = db.views.find((view) => view.viewType === 'board')!;
    const kanban = db.views.find((view) => view.viewType === 'kanban')!;
    const mindmapNode = db.viewItems.find((item) => item.itemKind === 'node')!;
    db.viewItems.push({ ...clone(mindmapNode), id: 'vi_node_in_board', viewId: board.id });
    const kanbanCard = db.viewItems.find(
      (item) => item.itemKind === 'card' && item.viewId === kanban.id,
    )!;
    if (kanbanCard.itemKind === 'card') kanbanCard.columnKey = '野列';
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('只有导图可以有 node 项'))).toBe(true);
    expect(errors.some((error) => error.includes('列名不存在'))).toBe(true);
  });

  it('同一张卡在同一视图重复挂载', () => {
    const db = clone(seed());
    const cardItem = db.viewItems.find((item) => item.itemKind === 'card')!;
    db.viewItems.push({ ...clone(cardItem), id: 'vi_dup', sortOrder: 'ZZZZZZZZ' });
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('重复挂载'))).toBe(true);
  });

  it('整理态与主库不一致', () => {
    const db = clone(seed());
    const inboxCard = db.cards.find((card) => card.libraryId === UNCATEGORIZED_LIB_ID)!;
    inboxCard.triageStatus = 'curated';
    const curatedCard = db.cards.find((card) => card.libraryId !== UNCATEGORIZED_LIB_ID)!;
    curatedCard.triageStatus = 'inbox';
    const errors = checkInvariants(db);
    expect(errors.filter((error) => error.includes('triageStatus')).length).toBeGreaterThanOrEqual(2);
  });

  it('卡片主库不存在 / 视图项引用不存在的卡片', () => {
    const db = clone(seed());
    db.cards[0].libraryId = 'lib_nowhere';
    db.viewItems.push({
      id: 'vi_ghost',
      viewId: db.views[0].id,
      itemKind: 'card',
      cardId: 'crd_nowhere',
      sortOrder: 'ZZZZZZZZ',
      createdAt: 1,
      updatedAt: 1,
    });
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('主库不存在'))).toBe(true);
    expect(errors.some((error) => error.includes('卡片不存在'))).toBe(true);
  });

  it('绑定指向非文档卡 / 文档没有表格块', () => {
    const db = clone(seed());
    const interactive = db.cards.find((card) => card.cardType === 'interactive')!;
    db.bindings.push({
      interactiveCardId: interactive.id,
      targetCardId: interactive.id,
      permission: 'read_write',
    });
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('目标文档卡不存在'))).toBe(true);
  });

  it('白板连线指向不存在的项 / 自环 / 重复端点对', () => {
    const base = clone(seed());
    const board = base.views.find((view) => view.viewType === 'board')!;
    const cards = base.viewItems.filter(
      (item) => item.itemKind === 'card' && item.viewId === board.id,
    );
    expect(cards.length).toBeGreaterThanOrEqual(3);
    const [a, b, c] = cards;
    const withEdges = (edges: Array<Record<string, unknown>>) => {
      const db = clone(base);
      const view = db.views.find((entry) => entry.id === board.id)!;
      view.config = { ...(view.config ?? {}), edges: edges as never };
      return db;
    };

    const ghost = checkInvariants(
      withEdges([{ id: 'edg_ghost', fromItemId: a.id, toItemId: 'vi_missing' }]),
    );
    expect(ghost.some((error) => error.includes('终点不存在'))).toBe(true);

    const selfLoop = checkInvariants(
      withEdges([{ id: 'edg_self', fromItemId: a.id, toItemId: a.id }]),
    );
    expect(selfLoop.some((error) => error.includes('不能指向自己'))).toBe(true);

    const duplicate = checkInvariants(
      withEdges([
        { id: 'edg_dupa', fromItemId: a.id, toItemId: b.id },
        { id: 'edg_dupb', fromItemId: b.id, toItemId: a.id },
        { id: 'edg_dupc', fromItemId: b.id, toItemId: c.id },
      ]),
    );
    expect(duplicate.some((error) => error.includes('重复'))).toBe(true);
    expect(duplicate.some((error) => error.includes('连线 id 重复'))).toBe(false);

    const duplicateIds = checkInvariants(
      withEdges([
        { id: 'edg_same', fromItemId: a.id, toItemId: b.id },
        { id: 'edg_same', fromItemId: b.id, toItemId: c.id },
      ]),
    );
    expect(duplicateIds.some((error) => error.includes('连线 id 重复'))).toBe(true);

    const badAnchor = checkInvariants(
      withEdges([{ id: 'edg_anchor', fromItemId: a.id, toItemId: b.id, fromAnchor: 'diagonal' }]),
    );
    expect(badAnchor.some((error) => error.includes('fromAnchor 非法'))).toBe(true);

    const badLabel = checkInvariants(
      withEdges([
        { id: 'edg_empty_label', fromItemId: a.id, toItemId: b.id, label: '   ' },
        { id: 'edg_long_label', fromItemId: c.id, toItemId: a.id, label: 'x'.repeat(25) },
      ]),
    );
    expect(badLabel.some((error) => error.includes('关系词为空'))).toBe(true);
    expect(badLabel.some((error) => error.includes('关系词超过 24 字'))).toBe(true);

    // config.edges 不是数组
    const notArray = clone(base);
    const notArrayView = notArray.views.find((view) => view.id === board.id)!;
    notArrayView.config = { ...(notArrayView.config ?? {}), edges: 'bad' as never };
    expect(checkInvariants(notArray).some((error) => error.includes('连线配置不是数组'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// v5 新条款：Section / config 归属 / 视口 / schemaVersion
// ---------------------------------------------------------------------------

function seedBoard(): { db: CrystalDb; board: CrystalDb['views'][number] } {
  const db = clone(seed());
  const board = db.views.find((view) => view.viewType === 'board')!;
  return { db, board };
}

describe('不变量：v5 新条款', () => {
  it('schemaVersion 不匹配会被点名', () => {
    const db = clone(seed());
    db.schemaVersion = 4;
    expect(checkInvariants(db).some((error) => error.includes('schemaVersion'))).toBe(true);
  });

  it('Section 只属于白板；标题 / 坐标 / 尺寸 / 色板 / 父子层级都要合法', () => {
    const { db: base, board } = seedBoard();
    const section = base.viewItems.find(
      (item) => item.itemKind === 'section' && item.viewId === board.id,
    )!;
    expect(section).toBeDefined();

    // 非白板视图出现 section 项
    const wrongView = clone(base);
    const mindmap = wrongView.views.find((view) => view.viewType === 'mindmap')!;
    wrongView.viewItems.push({ ...clone(section), id: 'vi_section_in_map', viewId: mindmap.id });
    expect(
      checkInvariants(wrongView).some((error) => error.includes('只有白板可以有 section 项')),
    ).toBe(true);

    // 各项非法值
    const broken = clone(base);
    const target = broken.viewItems.find((item) => item.id === section.id)!;
    if (target.itemKind !== 'section') throw new Error('应为 section');
    target.title = '   ';
    target.posX = -1;
    target.width = 10;
    target.height = 5000;
    target.color = 'neon' as never;
    target.parentItemId = 'vi_parent';
    const errors = checkInvariants(broken);
    for (const keyword of ['标题为空', 'posX 非法', 'width 越界', 'height 越界', '色板非法', '父分区不存在']) {
      expect(errors.some((error) => error.includes(keyword))).toBe(true);
    }
  });

  it('同视图 Section id 重复会被点名', () => {
    const { db, board } = seedBoard();
    const section = db.viewItems.find(
      (item) => item.itemKind === 'section' && item.viewId === board.id,
    )!;
    db.viewItems.push({ ...clone(section), sortOrder: 'ZZZZZZZZ' });
    const errors = checkInvariants(db);
    expect(errors.some((error) => error.includes('分区 id 重复'))).toBe(true);
    expect(errors.some((error) => error.includes('视图项 id 重复'))).toBe(true);
  });

  it('白板卡片的 parentItemId 必须指向同视图 Section（空 = 自由卡片）', () => {
    const { db, board } = seedBoard();
    const cardItem = db.viewItems.find(
      (item) => item.itemKind === 'card' && item.viewId === board.id,
    )!;
    if (cardItem.itemKind !== 'card') throw new Error('应为卡片项');
    cardItem.parentItemId = 'vi_not_a_section';
    expect(
      checkInvariants(db).some((error) => error.includes('所属分区不存在')),
    ).toBe(true);

    // 指向另一视图的 Section 也算悬空
    const cross = clone(seed());
    const anotherBoard = cross.views.filter((view) => view.viewType === 'board')[1];
    const foreignSection = cross.viewItems.find(
      (item) => item.itemKind === 'section' && item.viewId === anotherBoard.id,
    )!;
    const target = cross.viewItems.find(
      (item) => item.itemKind === 'card' && item.viewId === anotherBoard.id,
    )!;
    if (target.itemKind !== 'card') throw new Error('应为卡片项');
    target.parentItemId = cross.viewItems.find(
      (item) => item.itemKind === 'section' && item.viewId !== anotherBoard.id,
    )!.id;
    expect(
      checkInvariants(cross).some((error) => error.includes('所属分区不存在')),
    ).toBe(true);
    expect(foreignSection).toBeDefined();
  });

  it('config 归属：edges 只属于白板、columns 只属于看板、列定义非空不重复', () => {
    const { db: base } = seedBoard();
    // 白板上挂 columns
    const boardColumns = clone(base);
    const board = boardColumns.views.find((view) => view.viewType === 'board')!;
    board.config = { ...(board.config ?? {}), columns: ['非法列'] };
    expect(
      checkInvariants(boardColumns).some((error) => error.includes('只有看板可以有 columns')),
    ).toBe(true);

    // 导图上挂 edges
    const mapEdges = clone(base);
    const mindmap = mapEdges.views.find((view) => view.viewType === 'mindmap')!;
    mindmap.config = { edges: [] };
    (mindmap.config as unknown as { edges: Array<Record<string, unknown>> }).edges = [
      { id: 'edg_x', fromItemId: 'a', toItemId: 'b' },
    ];
    expect(checkInvariants(mapEdges).some((error) => error.includes('只有白板可以有 edges'))).toBe(true);

    // 看板列：空定义 / 重复列名 / 空列名
    const kanbanBroken = clone(base);
    const kanban = kanbanBroken.views.find((view) => view.viewType === 'kanban')!;
    kanban.config = { ...(kanban.config ?? {}), columns: [] };
    const emptyErrors = checkInvariants(kanbanBroken);
    expect(emptyErrors.some((error) => error.includes('列定义不能为空'))).toBe(true);

    const kanbanDup = clone(base);
    const kanbanView = kanbanDup.views.find((view) => view.viewType === 'kanban')!;
    kanbanView.config = { ...(kanbanView.config ?? {}), columns: ['待验证', '待验证', '  '] };
    const dupErrors = checkInvariants(kanbanDup);
    expect(dupErrors.some((error) => error.includes('列名重复'))).toBe(true);
    expect(dupErrors.some((error) => error.includes('存在空列名'))).toBe(true);
  });

  it('旧 edges / columns 字段只读兼容：出现在错误形态上会被点名', () => {
    const { db: base } = seedBoard();
    const mindmapLegacy = clone(base);
    const mindmap = mindmapLegacy.views.find((view) => view.viewType === 'mindmap')!;
    mindmap.edges = [{ from: 'a', to: 'b' }];
    expect(
      checkInvariants(mindmapLegacy).some((error) => error.includes('旧 edges 字段')),
    ).toBe(true);

    const boardLegacy = clone(base);
    const board = boardLegacy.views.find((view) => view.viewType === 'board')!;
    board.columns = ['旧列'];
    expect(
      checkInvariants(boardLegacy).some((error) => error.includes('旧 columns 字段')),
    ).toBe(true);
  });

  it('视口：坐标必须有限、zoom 收敛 0.2–3；看板不需要视口', () => {
    const { db: base } = seedBoard();
    const board = base.views.find((view) => view.viewType === 'board')!;

    const badCoords = clone(base);
    const badCoordsBoard = badCoords.views.find((view) => view.id === board.id)!;
    badCoordsBoard.config = { ...(badCoordsBoard.config ?? {}), viewport: { x: Number.NaN, y: 0, zoom: 1 } };
    expect(checkInvariants(badCoords).some((error) => error.includes('视口坐标非法'))).toBe(true);

    const badZoom = clone(base);
    const badZoomBoard = badZoom.views.find((view) => view.id === board.id)!;
    badZoomBoard.config = { ...(badZoomBoard.config ?? {}), viewport: { x: 0, y: 0, zoom: 9 } };
    expect(checkInvariants(badZoom).some((error) => error.includes('视口 zoom 非法'))).toBe(true);

    const kanbanViewport = clone(base);
    const kanban = kanbanViewport.views.find((view) => view.viewType === 'kanban')!;
    kanban.config = { ...(kanban.config ?? {}), viewport: { x: 0, y: 0, zoom: 1 } };
    expect(
      checkInvariants(kanbanViewport).some((error) => error.includes('看板不需要画布视口')),
    ).toBe(true);
  });
});