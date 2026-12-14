import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb, repairFutureCaptures } from '@/domain/migrate';
import { plainTextFromBlocks, tableBlockRows } from '@/domain/richdoc';
import { ORDER_START, ORDER_STEP, orderFromNumber } from '@/domain/order';
import {
  SCHEMA_VERSION,
  UNCATEGORIZED_LIB_ID,
  isViewCardItem,
  isViewSectionItem,
  viewColumns,
  viewEdges,
  type Card,
  type CrystalDb,
} from '@/domain/types';
import { parseTimestamp, toTimestamp } from '@/lib/date';

const NOW = new Date('2026-11-17T23:30:00');
const orderAt = (index: number) => orderFromNumber(ORDER_START + index * ORDER_STEP);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * v3 旧库：两张导图 / 三个专题 / 三条引用 / 三张卡 / 一条绑定。
 * - c1 首次被 map_a 引用 → 主库 lib_map_a；同时挂到 map_b → 变成跨库视图项
 * - c2 旧「表格卡」→ 迁移成文档卡（heading + table 块）
 * - c3 交互卡，绑定到 c2 的表格
 */
function v3Db(): Record<string, unknown> {
  return {
    schemaVersion: 3,
    maps: [
      { id: 'map_a', title: '导图 A', icon: '⚡', sortOrder: orderAt(0), createdAt: 1 },
      { id: 'map_b', title: '导图 B', icon: '💎', sortOrder: orderAt(1), createdAt: 1 },
    ],
    hubs: [
      { id: 'hub_a_root', mapId: 'map_a', parentId: null, title: 'A 根', isCollapsed: false, sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
      { id: 'hub_a_child', mapId: 'map_a', parentId: 'hub_a_root', title: 'A 子', isCollapsed: false, sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
      { id: 'hub_b_root', mapId: 'map_b', parentId: null, title: 'B 根', isCollapsed: false, sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
    ],
    refs: [
      { hubId: 'hub_a_root', cardId: 'c1', sortOrder: orderAt(0), displayMode: 'full', addedAt: 1 },
      { hubId: 'hub_a_child', cardId: 'c2', sortOrder: orderAt(0), displayMode: 'full', addedAt: 1 },
      { hubId: 'hub_b_root', cardId: 'c1', sortOrder: orderAt(0), displayMode: 'full', addedAt: 1 },
      { hubId: 'hub_b_root', cardId: 'c3', sortOrder: orderAt(1), displayMode: 'full', addedAt: 1 },
    ],
    cards: [
      {
        id: 'c1',
        cardType: 'note',
        authorType: 'human',
        triageStatus: 'curated',
        capturedDate: '2026-11-16 14:20',
        createdAt: 1,
        updatedAt: 1,
        payload: {
          text: '第一张卡',
          doc: { version: 1, blocks: [{ id: 'b1', type: 'paragraph', content: [{ type: 'text', text: '第一张卡' }] }] },
        },
      },
      {
        id: 'c2',
        cardType: 'table',
        authorType: 'ai_synthesized',
        aiMeta: { prompt: '对比显存', sourceCardIds: ['c1'], model: 'local-craftsman' },
        triageStatus: 'curated',
        capturedDate: '2026-11-16 14:35',
        createdAt: 1,
        updatedAt: 1,
        payload: { title: '显存对比', columns: ['型号', '显存'], rows: [['H100', '80GB'], ['H200', '141GB']] },
      },
      {
        id: 'c3',
        cardType: 'interactive',
        authorType: 'ai_synthesized',
        aiMeta: { prompt: '生成测算器', sourceCardIds: ['c2'], model: 'local-craftsman' },
        triageStatus: 'curated',
        capturedDate: '2026-11-16 14:42',
        createdAt: 1,
        updatedAt: 1,
        payload: {
          title: '显存测算器',
          widgetType: 'vram_calculator',
          state: { paramsB: 70 },
        },
      },
    ],
    bindings: [{ interactiveCardId: 'c3', targetCardId: 'c2', permission: 'read_write' }],
    prefs: { activeMapId: 'map_a', selectedHubId: 'hub_a_child', selectedDateFilter: null, sidebarDocked: true },
  };
}

describe('v3 → v5 结构迁移（旧链路保持）', () => {
  const db = normalizeDb(v3Db());

  it('导图变成主库 + 导图视图，专题变成 view node，引用变成 view card item', () => {
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    expect(db.libraries.map((library) => library.id).sort()).toEqual(
      ['lib_map_a', 'lib_map_b', UNCATEGORIZED_LIB_ID].sort(),
    );
    expect(db.views).toHaveLength(2);
    expect(db.views.every((view) => view.viewType === 'mindmap')).toBe(true);

    const viewA = db.views.find((view) => view.id === 'view_map_a')!;
    const rootNode = db.viewItems.find(
      (item) => item.itemKind === 'node' && item.viewId === viewA.id && !item.parentItemId,
    );
    expect(rootNode).toMatchObject({ id: 'vi_hub_a_root', title: 'A 根' });

    const cardItem = db.viewItems.find(
      (item) => item.itemKind === 'card' && item.cardId === 'c1' && item.viewId === viewA.id,
    );
    expect(cardItem).toMatchObject({ parentItemId: 'vi_hub_a_root' });
  });

  it('卡片主库按"最早被引用的导图"决定；其余导图里的挂载成为跨库视图项', () => {
    expect(db.cards.find((card) => card.id === 'c1')?.libraryId).toBe('lib_map_a');
    expect(db.cards.find((card) => card.id === 'c2')?.libraryId).toBe('lib_map_a');
    expect(db.cards.find((card) => card.id === 'c3')?.libraryId).toBe('lib_map_b');

    const viewB = db.views.find((view) => view.id === 'view_map_b')!;
    const crossItem = db.viewItems.find(
      (item) => item.itemKind === 'card' && item.cardId === 'c1' && item.viewId === viewB.id,
    );
    expect(crossItem).toBeDefined();
  });

  it('旧表格卡转成「heading + table 块」的文档卡，旧绑定补上 targetBlockId', () => {
    const c2 = db.cards.find((card) => card.id === 'c2');
    expect(c2?.cardType).toBe('note');
    if (c2?.cardType !== 'note') throw new Error('c2 应为文档卡');
    const tables = c2.payload.doc.blocks.filter((block) => block.type === 'table');
    expect(tables).toHaveLength(1);
    expect(tableBlockRows(tables[0])).toEqual([
      ['型号', '显存'],
      ['H100', '80GB'],
      ['H200', '141GB'],
    ]);
    expect(plainTextFromBlocks(c2.payload.doc.blocks)).toContain('显存对比');

    expect(db.bindings).toHaveLength(1);
    expect(db.bindings[0].targetCardId).toBe('c2');
    expect(db.bindings[0].targetBlockId).toBeTruthy();
  });

  it('导航偏好映射到主库 / 视图 / 分支；v9 三栏 Tab 落在「视图」', () => {
    // 旧导图时代有 activeMapId：升级后直接进「视图」Tab
    expect(db.prefs.activeTab).toBe('views');
    expect(db.prefs.activeLibraryId).toBe('lib_map_a');
    expect(db.prefs.activeViewId).toBe('view_map_a');
    expect(db.prefs.selectedNodeId).toBe('vi_hub_a_child');
    expect(db.prefs.captureTarget).toBe('vault');
  });

  it('迁移结果满足 v5 不变量；导图不带多余 config', () => {
    expect(checkInvariants(db)).toEqual([]);
    for (const view of db.views) {
      expect(view.edges).toBeUndefined();
      expect(view.columns).toBeUndefined();
      expect(view.config).toBeUndefined();
    }
  });
});

describe('旧卡形态与空输入', () => {
  it('旧文本卡（只有 text/md）迁移成有正文的文档卡，并落到未归类', () => {
    const db = normalizeDb({
      schemaVersion: 1,
      maps: [],
      hubs: [],
      refs: [],
      bindings: [],
      prefs: {},
      cards: [
        {
          id: 't1',
          cardType: 'text',
          authorType: 'human',
          triageStatus: 'inbox',
          capturedDate: '2026-11-01 09:00',
          createdAt: 1,
          updatedAt: 1,
          payload: { text: '旧纯文本', md: '# 标题' },
        },
      ],
    });
    const card = db.cards[0];
    expect(card.cardType).toBe('note');
    if (card.cardType !== 'note') throw new Error('应为文档卡');
    expect(card.libraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(card.payload.text).toContain('标题');
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    expect(checkInvariants(db)).toEqual([]);
  });

  it('空 / 完全非法输入落到「只有系统库」的合法库', () => {
    for (const input of [null, undefined, {}, { foo: 'bar' }]) {
      const db = normalizeDb(input);
      expect(db.schemaVersion).toBe(SCHEMA_VERSION);
      expect(db.libraries).toHaveLength(1);
      expect(db.libraries[0].id).toBe(UNCATEGORIZED_LIB_ID);
      expect(db.prefs.activeTab).toBe('cards');
      expect(db.prefs.activeLibraryId).toBe(UNCATEGORIZED_LIB_ID);
      expect(checkInvariants(db)).toEqual([]);
    }
  });

  it('v5 种子快照重复迁移：结构不变、依然满足不变量', () => {
    const once = normalizeDb(buildSeedDb(NOW));
    const twice = normalizeDb(once);
    expect(twice.libraries.length).toBe(once.libraries.length);
    expect(twice.views.length).toBe(once.views.length);
    expect(twice.viewItems.length).toBe(once.viewItems.length);
    expect(twice.cards.length).toBe(once.cards.length);
    expect(twice.views.map((view) => view.config)).toEqual(once.views.map((view) => view.config));
    expect(checkInvariants(twice)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// v4 → v5：clusterTag 聚成 Section / 旧 edges·columns 收进 config / 视口
// ---------------------------------------------------------------------------

/**
 * 一张 v4 白板快照：cards 带 clusterTag（一组两块分区）、旧 `view.edges`（{from,to}）、
 * 看板旧 `columns`、一块只带 config.viewport 的白板。
 */
function v4Db(): Record<string, unknown> {
  const seedCards = buildSeedDb(NOW).cards;
  const seedCard = (id: string): Record<string, unknown> => {
    const card = seedCards.find((entry) => entry.id === id);
    if (!card) throw new Error(`种子卡不存在 ${id}`);
    return { ...clone(card), libraryId: 'lib_ai' };
  };

  return {
    schemaVersion: 4,
    libraries: [
      { id: UNCATEGORIZED_LIB_ID, title: '未归类', icon: '📥', isSystem: true, sortOrder: orderAt(0), createdAt: 1 },
      { id: 'lib_ai', title: 'AI 推理架构', icon: '⚡', sortOrder: orderAt(1), createdAt: 1 },
    ],
    views: [
      {
        id: 'view_ai_map',
        libraryId: 'lib_ai',
        title: '推理体系导图',
        viewType: 'mindmap',
        sortOrder: orderAt(0),
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'view_ai_board',
        libraryId: 'lib_ai',
        title: '显存优化白板',
        viewType: 'board',
        sortOrder: orderAt(1),
        // v4 旧格式：没有 id / 锚点 / 关系词，且第二条是第一条的反向重复
        edges: [
          { from: 'vi_b1', to: 'vi_b2' },
          { from: 'vi_b2', to: 'vi_b1' },
        ],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'view_ai_kanban',
        libraryId: 'lib_ai',
        title: '技术验证看板',
        viewType: 'kanban',
        sortOrder: orderAt(2),
        // v4 旧字段：带空格 / 重复的列定义
        columns: ['待验证', ' 压测中 ', '待验证', '已定型'],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'view_ai_board2',
        libraryId: 'lib_ai',
        title: '第二轮白板',
        viewType: 'board',
        sortOrder: orderAt(3),
        // 只有 v5 才有 config；越界 zoom 应被收敛
        config: { viewport: { x: 12, y: -8, zoom: 9 } },
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    viewItems: [
      { id: 'vi_map_root', viewId: 'view_ai_map', itemKind: 'node', parentItemId: null, title: 'AI 推理架构', sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
      { id: 'vi_map_child', viewId: 'view_ai_map', itemKind: 'node', parentItemId: 'vi_map_root', title: '显存', sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
      { id: 'vi_mc1', viewId: 'view_ai_map', itemKind: 'card', cardId: 'crd_1', parentItemId: 'vi_map_child', sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
      // 白板：同 tag 的两张卡 + 另一 tag 一张 + 自由卡一张
      { id: 'vi_b1', viewId: 'view_ai_board', itemKind: 'card', cardId: 'crd_1', posX: 200, posY: 200, clusterTag: 'KV 瓶颈', sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
      { id: 'vi_b2', viewId: 'view_ai_board', itemKind: 'card', cardId: 'crd_2', posX: 260, posY: 240, clusterTag: ' KV 瓶颈 ', sortOrder: orderAt(1), createdAt: 1, updatedAt: 1 },
      { id: 'vi_b3', viewId: 'view_ai_board', itemKind: 'card', cardId: 'crd_3', posX: 600, posY: 80, clusterTag: '模型实测', sortOrder: orderAt(2), createdAt: 1, updatedAt: 1 },
      { id: 'vi_b4', viewId: 'view_ai_board', itemKind: 'card', cardId: 'crd_hist_14b', posX: 20, posY: 20, sortOrder: orderAt(3), createdAt: 1, updatedAt: 1 },
      // 看板：非法列键 → 并入第一列
      { id: 'vi_k1', viewId: 'view_ai_kanban', itemKind: 'card', cardId: 'crd_1', columnKey: '野列', sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
      // 白板 2：父级指向不存在的 Section → 清空
      { id: 'vi_b2_1', viewId: 'view_ai_board2', itemKind: 'card', cardId: 'crd_2', posX: 40, posY: 40, parentItemId: 'sec_ghost', sortOrder: orderAt(0), createdAt: 1, updatedAt: 1 },
    ],
    cards: [seedCard('crd_1'), seedCard('crd_2'), seedCard('crd_3'), seedCard('crd_hist_14b')],
    bindings: [],
    prefs: {
      navMode: 'library',
      activeLibraryId: 'lib_ai',
      activeViewId: 'view_ai_board',
      selectedNodeId: null,
      selectedDateFilter: null,
      sidebarDocked: true,
    },
  };
}

describe('v4 → v5 迁移（clusterTag / config / viewport）', () => {
  const db = normalizeDb(v4Db());

  it('schemaVersion 升到 5，旧 edges / columns 字段从视图记录上摘掉，数据满足不变量', () => {
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    expect(checkInvariants(db)).toEqual([]);
    for (const view of db.views) {
      expect(view.edges).toBeUndefined();
      expect(view.columns).toBeUndefined();
    }
  });

  it('白板旧 edges 收进 config.edges，升级成 BoardEdge（补 id、去反向重复）', () => {
    const board = db.views.find((view) => view.id === 'view_ai_board')!;
    const edges = viewEdges(board);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ fromItemId: 'vi_b1', toItemId: 'vi_b2' });
    expect(edges[0].id).toBeTruthy();
    expect(board.config?.columns).toBeUndefined();
    expect(board.config?.viewport).toBeUndefined();
  });

  it('clusterTag 聚成 Section：同 tag 归一块、几何覆盖卡片包围盒、卡片 parentItemId 指过去', () => {
    const board = db.views.find((view) => view.id === 'view_ai_board')!;
    const sections = db.viewItems.filter(
      (item) => isViewSectionItem(item) && item.viewId === board.id,
    );
    expect(sections).toHaveLength(2);
    expect(sections.map((section) => section.itemKind === 'section' && section.title).sort()).toEqual([
      'KV 瓶颈',
      '模型实测',
    ]);

    const kv = sections.find((section) => isViewSectionItem(section) && section.title === 'KV 瓶颈')!;
    const model = sections.find(
      (section) => isViewSectionItem(section) && section.title === '模型实测',
    )!;
    if (kv.itemKind !== 'section' || model.itemKind !== 'section') throw new Error('应为 section');
    // 左上 = 组内卡片包围盒左上 - SECTION_PADDING(16)；宽高覆盖到右下 + 24 留白
    expect(kv).toMatchObject({ posX: 184, posY: 184, width: 348, height: 228, color: 'slate' });
    expect(model).toMatchObject({ posX: 584, posY: 64, width: 288, height: 188, color: 'indigo' });
    expect(kv.parentItemId).toBeNull();

    // 卡片归组；clusterTag 字段不再落盘
    const b1 = db.viewItems.find((item) => item.id === 'vi_b1')!;
    const b2 = db.viewItems.find((item) => item.id === 'vi_b2')!;
    const b3 = db.viewItems.find((item) => item.id === 'vi_b3')!;
    const b4 = db.viewItems.find((item) => item.id === 'vi_b4')!;
    expect(b1.parentItemId).toBe(kv.id);
    expect(b2.parentItemId).toBe(kv.id);
    expect(b3.parentItemId).toBe(model.id);
    // 没有 tag 的自由卡片保持自由
    expect(b4.parentItemId).toBeUndefined();
    for (const item of db.viewItems) {
      if (isViewCardItem(item)) expect(item.clusterTag).toBeUndefined();
    }
    // 卡片坐标保持不变（Section 不强行重排卡片）
    expect(b1).toMatchObject({ posX: 200, posY: 200 });
  });

  it('看板旧 columns 收进 config.columns（trim / 去重），非法列键并入第一列', () => {
    const kanban = db.views.find((view) => view.id === 'view_ai_kanban')!;
    expect(viewColumns(kanban)).toEqual(['待验证', '压测中', '已定型']);
    expect(kanban.config?.edges).toBeUndefined();
    const kanbanItem = db.viewItems.find((item) => item.id === 'vi_k1');
    expect(kanbanItem && isViewCardItem(kanbanItem) ? kanbanItem.columnKey : undefined).toBe('待验证');
  });

  it('v5 viewport 校验后保留：zoom 收敛到 3；卡片父级指不到 Section 时清空', () => {
    const board2 = db.views.find((view) => view.id === 'view_ai_board2')!;
    expect(board2.config?.viewport).toEqual({ x: 12, y: -8, zoom: 3 });
    expect(db.viewItems.find((item) => item.id === 'vi_b2_1')?.parentItemId).toBeUndefined();
  });

  it('navigation prefs 落点仍在真实主库 / 视图上（v9 落在视图 Tab）', () => {
    expect(db.prefs.activeTab).toBe('views');
    expect(db.prefs.activeLibraryId).toBe('lib_ai');
    expect(db.prefs.activeViewId).toBe('view_ai_board');
  });

  it('同一份 v4 数据重复迁移是稳定的（第二次结果满足不变量且语义不变）', () => {
    const once = normalizeDb(v4Db());
    const twice = normalizeDb(once);
    expect(checkInvariants(twice)).toEqual([]);
    expect(twice.viewItems.filter(isViewSectionItem)).toHaveLength(
      once.viewItems.filter(isViewSectionItem).length,
    );
    // 卡片 → Section 归属关系稳定
    const parentOf = (snapshot: CrystalDb, cardItemId: string) =>
      snapshot.viewItems.find((item) => item.id === cardItemId)?.parentItemId;
    for (const id of ['vi_b1', 'vi_b2', 'vi_b3', 'vi_b4']) {
      expect(parentOf(twice, id)).toBe(parentOf(once, id));
    }
    // 连线 / 列 / 视口稳定
    const configOf = (snapshot: CrystalDb, viewId: string) =>
      snapshot.views.find((view) => view.id === viewId)?.config;
    for (const viewId of ['view_ai_board', 'view_ai_kanban', 'view_ai_board2']) {
      expect(configOf(twice, viewId)).toEqual(configOf(once, viewId));
    }
    // 第三遍到达不动点
    expect(normalizeDb(twice)).toEqual(twice);
  });
});

// ---------------------------------------------------------------------------
// v5 脏数据修复（宽松）
// ---------------------------------------------------------------------------

describe('v5 脏数据修复（宽松）', () => {
  function brokenSeed(): CrystalDb {
    const seeded = normalizeDb(buildSeedDb(NOW));
    const raw = clone(seeded);
    // 1) 主库排序键重复
    raw.libraries[1].sortOrder = raw.libraries[0].sortOrder;
    // 2) 同一张卡在同一视图重复挂载
    const boardView = raw.views.find((view) => view.viewType === 'board')!;
    const existingCardItem = raw.viewItems.find(
      (item) => item.itemKind === 'card' && item.viewId === boardView.id,
    )!;
    raw.viewItems.push({
      ...clone(existingCardItem),
      id: 'vi_duplicate',
      sortOrder: orderAt(9),
    });
    // 3) 白板里混入 node 项
    const mindmapView = raw.views.find((view) => view.viewType === 'mindmap')!;
    const rootNode = raw.viewItems.find(
      (item) => item.itemKind === 'node' && item.viewId === mindmapView.id && !item.parentItemId,
    )!;
    raw.viewItems.push({ ...clone(rootNode), id: 'vi_stray_node', viewId: boardView.id });
    // 4) 看板卡片列名不存在 + 列定义带重复 / 空项
    const kanbanView = raw.views.find((view) => view.viewType === 'kanban')!;
    const kanbanCardItem = raw.viewItems.find(
      (item) => item.itemKind === 'card' && item.viewId === kanbanView.id,
    ) as { columnKey?: string };
    kanbanCardItem.columnKey = '不存在的列';
    kanbanView.config = {
      ...(kanbanView.config ?? {}),
      columns: ['待验证', '待验证', '  ', '已定型'],
    };
    // 5) 白板连线：悬空端点 / 自环
    boardView.config = {
      ...(boardView.config ?? {}),
      edges: [
        ...(boardView.config?.edges ?? []),
        { id: 'edg_ghost', fromItemId: existingCardItem.id, toItemId: 'vi_missing' },
        { id: 'edg_self', fromItemId: existingCardItem.id, toItemId: existingCardItem.id },
      ],
    };
    // 6) 坏的 Section + 指向不存在分区的卡片
    raw.viewItems.push(
      {
        id: 'vi_sec_bad',
        viewId: boardView.id,
        itemKind: 'section',
        title: '   ',
        posX: -5,
        posY: -8,
        width: 10,
        height: 99999,
        color: 'neon' as never,
        sortOrder: orderAt(20),
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'vi_sec_stray_card',
        viewId: boardView.id,
        itemKind: 'card',
        // 这张卡没有挂在 seed 的任一白板上，保证不会因重复挂载被去重
        cardId: 'crd_hist_15a',
        parentItemId: 'vi_no_such_section',
        posX: -20,
        posY: Number.NaN,
        sortOrder: orderAt(21),
        createdAt: 1,
        updatedAt: 1,
      } as never,
    );
    // 7) 视口坏数
    boardView.config = {
      ...(boardView.config ?? {}),
      viewport: { x: 0, y: 0, zoom: 99 },
    };
    return raw;
  }

  it('重复挂载 / 多余 node / 非法列 / 悬空连线 / 重复排序键都会被收敛', () => {
    const broken = brokenSeed();
    const errors = checkInvariants(broken);
    expect(errors.length).toBeGreaterThan(0); // 先确认确实造出了坏数据

    const repaired = normalizeDb(broken);
    expect(checkInvariants(repaired)).toEqual([]);

    const boardView = repaired.views.find((view) => view.viewType === 'board')!;
    const boardCardItems = repaired.viewItems.filter(
      (item) => item.viewId === boardView.id && item.itemKind === 'card',
    );
    const cardIds = boardCardItems.map((item) => (item.itemKind === 'card' ? item.cardId : ''));
    expect(new Set(cardIds).size).toBe(cardIds.length);
    expect(
      repaired.viewItems.some((item) => item.viewId === boardView.id && item.itemKind === 'node'),
    ).toBe(false);

    // 白板连线全部收敛成同视图卡片之间的合法 BoardEdge
    const cardItemIds = new Set(boardCardItems.map((item) => item.id));
    for (const edge of viewEdges(boardView)) {
      expect(cardItemIds.has(edge.fromItemId)).toBe(true);
      expect(cardItemIds.has(edge.toItemId)).toBe(true);
      expect(edge.fromItemId).not.toBe(edge.toItemId);
    }

    // 坏的 Section 修成合法值；指向不存在分区的卡片清空归属、坐标非负
    const fixedSection = repaired.viewItems.find(
      (item) => item.id === 'vi_sec_bad' && isViewSectionItem(item),
    )!;
    if (fixedSection.itemKind !== 'section') throw new Error('应为 section');
    expect(fixedSection.title).toBe('分区');
    expect(fixedSection.posX).toBe(0);
    expect(fixedSection.posY).toBe(0);
    expect(fixedSection.width).toBe(160);
    expect(fixedSection.height).toBe(2000);
    expect(fixedSection.color).toBe('slate');
    const strayCard = repaired.viewItems.find((item) => item.id === 'vi_sec_stray_card')!;
    expect(strayCard.parentItemId).toBeUndefined();
    if (isViewCardItem(strayCard)) {
      // 负数 / NaN 坐标不会被写进库；缺坐标由渲染层兜底（白板卡片坐标可选）
      expect(strayCard.posX ?? 0).toBeGreaterThanOrEqual(0);
      expect(strayCard.posY ?? 0).toBeGreaterThanOrEqual(0);
    }

    // 看板列：trim / 去重后的合法列定义，卡片列名命中
    const kanbanView = repaired.views.find((view) => view.viewType === 'kanban')!;
    const columns = viewColumns(kanbanView);
    expect(columns).toEqual(['待验证', '已定型']);
    for (const item of repaired.viewItems) {
      if (item.itemKind === 'card' && item.viewId === kanbanView.id) {
        expect(columns).toContain(item.columnKey);
      }
    }

    // 视口 zoom 收敛
    expect(boardView.config?.viewport?.zoom).toBe(3);
    // 主库排序键唯一
    const orders = repaired.libraries.map((library) => library.sortOrder);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it('悬空 card item 与未知主库的卡片会被收敛到未归类', () => {
    const seeded = normalizeDb(buildSeedDb(NOW));
    const raw = clone(seeded);
    raw.cards[0].libraryId = 'lib_deleted';
    raw.viewItems.push({
      id: 'vi_ghost',
      viewId: raw.views[0].id,
      itemKind: 'card',
      cardId: 'crd_missing',
      sortOrder: orderAt(30),
      createdAt: 1,
      updatedAt: 1,
    });
    const repaired = normalizeDb(raw);
    expect(repaired.cards[0].libraryId).toBe(UNCATEGORIZED_LIB_ID);
    expect(repaired.viewItems.some((item) => item.id === 'vi_ghost')).toBe(false);
    expect(checkInvariants(repaired)).toEqual([]);
  });

  it('activeTab：新字段合法值保留；旧快照缺省按 navMode 推导（library → views，其余 → cards）', () => {
    const base = v4Db();
    const explicit = clone(base);
    (explicit.prefs as Record<string, unknown>).activeTab = 'me';
    const withViews = clone(base);
    (withViews.prefs as Record<string, unknown>).activeTab = 'views';
    const withBad = clone(base);
    (withBad.prefs as Record<string, unknown>).activeTab = 'sidebar';

    expect(normalizeDb(v4Db()).prefs.activeTab).toBe('views');
    expect(normalizeDb(explicit).prefs.activeTab).toBe('me');
    expect(normalizeDb(withViews).prefs.activeTab).toBe('views');
    expect(normalizeDb(withBad).prefs.activeTab).toBe('views');
  });

  it('captureTarget：旧快照缺省 vault；inbox 保留；非法值回落 vault', () => {
    const base = v4Db();
    const withInbox = clone(base);
    (withInbox.prefs as Record<string, unknown>).captureTarget = 'inbox';
    const withBad = clone(base);
    (withBad.prefs as Record<string, unknown>).captureTarget = 'clipboard';

    expect(normalizeDb(base).prefs.captureTarget).toBe('vault');
    expect(normalizeDb(withInbox).prefs.captureTarget).toBe('inbox');
    expect(normalizeDb(withBad).prefs.captureTarget).toBe('vault');
  });

  it('v10：库内文件夹与卡片 folderId 保留；悬空 / 跨库 folderId 清空', () => {
    const seeded = normalizeDb(buildSeedDb(NOW));
    const tutorial = seeded.libraries.find((library) => library.id === 'lib_tutorial');
    expect(tutorial?.folders?.map((folder) => folder.id)).toEqual([
      'fold_tut_capture',
      'fold_tut_structure',
    ]);
    expect(seeded.cards.find((card) => card.id === 'crd_capture')?.folderId).toBe('fold_tut_capture');

    const raw = clone(seeded);
    raw.cards = raw.cards.map((card) => {
      if (card.id === 'crd_1') return { ...card, folderId: 'fold_tut_capture' }; // 跨库
      if (card.id === 'crd_2') return { ...card, folderId: 'fold_missing' };
      return card;
    });
    const fixed = normalizeDb(raw);
    expect(fixed.cards.find((card) => card.id === 'crd_1')?.folderId).toBeUndefined();
    expect(fixed.cards.find((card) => card.id === 'crd_2')?.folderId).toBeUndefined();
    expect(fixed.cards.find((card) => card.id === 'crd_capture')?.folderId).toBe('fold_tut_capture');
    expect(checkInvariants(fixed)).toEqual([]);
  });

  it('v10：activeFolderId 只保留当前库里的真实文件夹，跨库 / 悬空回落 null', () => {
    const seeded = normalizeDb(buildSeedDb(NOW));
    const withFolder = clone(seeded);
    (withFolder.prefs as Record<string, unknown>).activeLibraryId = 'lib_tutorial';
    (withFolder.prefs as Record<string, unknown>).activeFolderId = 'fold_tut_capture';
    expect(normalizeDb(withFolder).prefs.activeFolderId).toBe('fold_tut_capture');

    const crossLibrary = clone(withFolder);
    (crossLibrary.prefs as Record<string, unknown>).activeFolderId = 'fold_demo_mind';
    expect(normalizeDb(crossLibrary).prefs.activeFolderId).toBeNull();

    const stale = clone(withFolder);
    (stale.prefs as Record<string, unknown>).activeFolderId = 'fold_missing';
    expect(normalizeDb(stale).prefs.activeFolderId).toBeNull();
  });

  it('多层文件夹树与视图 folderId：保留合法层级，自动断开环路并清理悬空/跨库视图 folderId', () => {
    const seeded = normalizeDb(buildSeedDb(NOW));
    const raw = clone(seeded);
    const tutorial = raw.libraries.find((lib) => lib.id === 'lib_tutorial')!;
    // 造一个成环文件夹对 + 一个合法子文件夹
    tutorial.folders = [
      { ...tutorial.folders![0], parentId: tutorial.folders![1].id },
      { ...tutorial.folders![1], parentId: tutorial.folders![0].id },
      {
        id: 'fold_tut_child',
        title: '嵌套子目录',
        parentId: tutorial.folders![0].id,
        sortOrder: '0000000030',
        createdAt: 0,
        updatedAt: 0,
      },
    ];
    // 给一个视图放合法文件夹，另一个视图放跨库文件夹
    const tutViews = raw.views.filter((v) => v.libraryId === 'lib_tutorial');
    if (tutViews[0]) tutViews[0].folderId = 'fold_tut_child';
    if (tutViews[1]) tutViews[1].folderId = 'fold_demo_mind';

    const fixed = normalizeDb(raw);
    expect(checkInvariants(fixed)).toEqual([]);
    const fixedTut = fixed.libraries.find((lib) => lib.id === 'lib_tutorial')!;
    expect(fixedTut.folders?.find((f) => f.id === 'fold_tut_child')?.parentId).toBe('fold_tut_capture');
    if (tutViews[0]) {
      expect(fixed.views.find((v) => v.id === tutViews[0].id)?.folderId).toBe('fold_tut_child');
    }
    if (tutViews[1]) {
      expect(fixed.views.find((v) => v.id === tutViews[1].id)?.folderId).toBeUndefined();
    }
  });

  it('pinnedAt：合法置顶时刻跨迁移保留；0 / 负数 / 非数字 / NaN 丢弃', () => {
    const base = v4Db();
    const withPinned = clone(base);
    (withPinned.cards[0] as Record<string, unknown>).pinnedAt = 1_700_000_000_000;
    (withPinned.cards[1] as Record<string, unknown>).pinnedAt = 0;
    (withPinned.cards[2] as Record<string, unknown>).pinnedAt = -1;
    const withBad = clone(base);
    (withBad.cards[0] as Record<string, unknown>).pinnedAt = 'yesterday';

    const migrated = normalizeDb(withPinned);
    expect(migrated.cards[0].pinnedAt).toBe(1_700_000_000_000);
    expect(migrated.cards[1].pinnedAt).toBeUndefined();
    expect(migrated.cards[2].pinnedAt).toBeUndefined();
    expect(normalizeDb(withBad).cards[0].pinnedAt).toBeUndefined();
    expect(checkInvariants(migrated)).toEqual([]);
  });

  it('libraryHome → activeTab 的旧快照推导：libraries 也落到「视图」', () => {
    const base = clone(v4Db());
    (base.prefs as Record<string, unknown>).navMode = 'libraries';
    (base.prefs as Record<string, unknown>).activeViewId = null;
    (base.prefs as Record<string, unknown>).libraryHome = true;

    const migrated = normalizeDb(base);
    expect(migrated.prefs.activeTab).toBe('views');
    expect(migrated.prefs.activeViewId).toBeNull();
  });

  it('保留标题样式偏好（居中、字号、彩色标题），并过滤非法值', () => {
    const base = normalizeDb(buildSeedDb(NOW));
    base.prefs.headingAlign = 'center';
    base.prefs.headingFontSize = 'lg';
    base.prefs.colorfulHeadings = true;

    const valid = normalizeDb(base);
    expect(valid.prefs.headingAlign).toBe('center');
    expect(valid.prefs.headingFontSize).toBe('lg');
    expect(valid.prefs.colorfulHeadings).toBe(true);

    const invalid = clone(base);
    (invalid.prefs as Record<string, unknown>).headingAlign = 'justify';
    (invalid.prefs as Record<string, unknown>).headingFontSize = 'xl';
    (invalid.prefs as Record<string, unknown>).colorfulHeadings = 'yes';
    const cleaned = normalizeDb(invalid);
    expect(cleaned.prefs.headingAlign).toBeUndefined();
    expect(cleaned.prefs.headingFontSize).toBeUndefined();
    expect(cleaned.prefs.colorfulHeadings).toBeUndefined();
  });
});

describe('未来时间修复', () => {
  it('未来时间按原先后压回 now 之前，正常卡片不动', () => {
    const nowMs = parseTimestamp(toTimestamp(NOW)).getTime();
    const base = normalizeDb(buildSeedDb(NOW));
    const raw = clone(base);
    raw.cards[0].capturedDate = toTimestamp(new Date(nowMs + 3_600_000));
    raw.cards[0].createdAt = nowMs + 3_600_000;
    raw.cards[1].capturedDate = toTimestamp(new Date(nowMs + 7_200_000));
    raw.cards[1].createdAt = nowMs + 7_200_000;
    const repaired = repairFutureCaptures(raw, NOW);
    for (const card of repaired.cards) {
      expect(parseTimestamp(card.capturedDate).getTime()).toBeLessThanOrEqual(nowMs);
    }
    // 原先后关系保持：raw.cards[1] 更晚 → 修完更靠近 now
    const later = repaired.cards.find((card) => card.id === raw.cards[1].id)!;
    const earlier = repaired.cards.find((card) => card.id === raw.cards[0].id)!;
    expect(parseTimestamp(later.capturedDate).getTime()).toBeGreaterThan(
      parseTimestamp(earlier.capturedDate).getTime(),
    );
  });
});