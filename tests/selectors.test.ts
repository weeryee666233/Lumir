import { describe, expect, it } from 'vitest';
import { checkInvariants } from '@/domain/invariants';
import {
  makeInteractiveCard,
  makeNoteCardFromTable,
  makeRichNoteCard,
} from '@/domain/ops';
import { orderSequence } from '@/domain/order';
import { listTableBlocks } from '@/domain/richdoc';
import {
  HEATMAP_WEEKS,
  dateOf,
  extractHashtags,
  findHashtagMatches,
  formatHeatmapCellLabel,
  selectBoardItems,
  selectBoardSections,
  selectBoundTable,
  selectCard,
  selectCardLocations,
  selectCardViewCount,
  selectCards,
  selectCardsByLibrary,
  selectDaysSinceLastCapture,
  selectDayActivity,
  selectCardsInFolder,
  selectFolderCardCount,
  selectGroupedStream,
  selectLibraryFolders,
  selectUnfiledCards,
  selectHeatmap,
  selectInboxCards,
  selectInboxCount,
  selectKanbanColumns,
  selectLastCaptured,
  selectLibraries,
  selectLibrary,
  selectLibraryCardCount,
  selectLibraryViewCount,
  selectLibraryViews,
  selectMindmapTree,
  selectPinnedStreamCards,
  selectRootViewNode,
  selectSearchResults,
  selectSelectedDayCount,
  selectStats,
  selectTodayCount,
  selectUncategorizedLibrary,
  selectUngroupedBoardItems,
  selectUserLibraries,
  selectView,
  selectViewCardCount,
  selectViewCardItem,
  selectViewCards,
  selectViewItems,
  selectViewItem,
  selectViewItemCount,
  selectViewNode,
  selectViewNodeCardCount,
  selectViewNodeCards,
  selectViewNodeChildren,
  selectViewNodeDescendantCount,
  selectViewNodePath,
  selectViewNodes,
  selectViewSections,
  selectVisibleCards,
  selectViews,
  startOfToday,
} from '@/domain/selectors';
import {
  DEFAULT_KANBAN_COLUMNS,
  UNCATEGORIZED_LIB_ID,
  isViewCardItem,
  type Card,
  type CrystalDb,
  type Library,
  type ViewCardItem,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type WorkspaceView,
} from '@/domain/types';
import { todayKey } from '@/lib/date';

const TODAY = '2026-11-16';
const YESTERDAY = '2026-11-15';

/** 40 个互不相同的合法分数索引（测试里手写顺序，避免到处造字符串）。 */
const ORDERS = orderSequence(40);
const orderAt = (index: number) => ORDERS[index];

/**
 * 自造 v5 快照（不依赖 src/data/seed.ts：seed 由 lead 并行维护）。
 * 结构刻意覆盖：时间流 / 跨库软引用 / 三视图 / Section 分区 / 孤立卡片 / trashed 卡片 / 绑定。
 */
function buildFixture(): CrystalDb {
  const libraries: Library[] = [
    {
      id: UNCATEGORIZED_LIB_ID,
      title: '未归类',
      icon: '📥',
      isSystem: true,
      sortOrder: orderAt(0),
      createdAt: 0,
    },
    {
      id: 'lib_ai',
      title: 'AI 推理架构',
      icon: '⚡',
      sortOrder: orderAt(1),
      createdAt: 0,
      folders: [
        { id: 'fold_ai_method', title: '方法', sortOrder: orderAt(3), createdAt: 0, updatedAt: 0 },
        { id: 'fold_ai_note', title: '笔记', sortOrder: orderAt(4), createdAt: 0, updatedAt: 0 },
      ],
    },
    { id: 'lib_hw', title: 'Q4 算力采购', icon: '🖥️', sortOrder: orderAt(2), createdAt: 0 },
  ];

  const views: WorkspaceView[] = [
    {
      id: 'view_ai_map',
      libraryId: 'lib_ai',
      title: '推理体系导图',
      viewType: 'mindmap',
      sortOrder: orderAt(0),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'view_ai_board',
      libraryId: 'lib_ai',
      title: '显存优化白板',
      viewType: 'board',
      sortOrder: orderAt(1),
      config: {
        edges: [
          {
            id: 'edg_b1_b2',
            fromItemId: 'vi_b1',
            toItemId: 'vi_b2',
            fromAnchor: 'right',
            toAnchor: 'left',
            label: '验证',
          },
        ],
        viewport: { x: 0, y: 0, zoom: 1 },
      },
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'view_ai_kanban',
      libraryId: 'lib_ai',
      title: '技术验证看板',
      viewType: 'kanban',
      sortOrder: orderAt(2),
      config: { columns: [...DEFAULT_KANBAN_COLUMNS] },
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'view_hw_board',
      libraryId: 'lib_hw',
      title: '预算推演白板',
      viewType: 'board',
      sortOrder: orderAt(3),
      config: { edges: [], viewport: { x: 10, y: 20, zoom: 0.8 } },
      createdAt: 0,
      updatedAt: 0,
    },
  ];

  const note = (init: Parameters<typeof makeRichNoteCard>[0]) => makeRichNoteCard(init);

  const crd1 = note({
    id: 'crd_1',
    libraryId: 'lib_ai',
    folderId: 'fold_ai_method',
    capturedDate: `${TODAY} 09:20`,
    markdown: 'KV Cache 在长上下文高并发推理下会成为显存第一瓶颈，需要 FP8 量化压缩。',
  });
  const crd2 = makeNoteCardFromTable({
    id: 'crd_2',
    libraryId: 'lib_ai',
    folderId: 'fold_ai_method',
    capturedDate: `${TODAY} 09:35`,
    title: '模型参数对照',
    columns: ['模型', '单 Token KV'],
    rows: [['DeepSeek-V4.1', '70KB']],
  });
  const crd3 = makeInteractiveCard({
    id: 'crd_3',
    libraryId: 'lib_ai',
    capturedDate: `${TODAY} 09:42`,
    title: 'LLM 显存测算器',
    widgetType: 'vram_calculator',
  });
  const crdHist = note({
    id: 'crd_hist',
    libraryId: 'lib_ai',
    folderId: 'fold_ai_note',
    capturedDate: `${YESTERDAY} 21:14`,
    markdown: 'FP8 权重在 Hopper 架构上能跑满 Tensor Core 吞吐。',
  });
  const crdHw = note({
    id: 'crd_hw',
    libraryId: 'lib_hw',
    capturedDate: `${YESTERDAY} 16:30`,
    markdown: '单机 8×H200 节点采购基线：1128GB HBM3e。',
  });
  const crdInbox = note({
    id: 'crd_inbox',
    libraryId: UNCATEGORIZED_LIB_ID,
    capturedDate: `${TODAY} 10:05`,
    markdown: '刚随手记的灵感：Q4 算力采购节点评估，优先考虑单机 8×H200。',
  });
  const crdTrashed: Card = {
    ...note({
      id: 'crd_trashed',
      libraryId: 'lib_ai',
      capturedDate: `${TODAY} 23:00`,
      markdown: '被 AI 并发保护临时标记 trashed 的卡。',
    }),
    triageStatus: 'trashed',
  };

  const targetBlockId = listTableBlocks(crd2.payload.doc.blocks)[0].id!;

  const viewItems: ViewItem[] = [
    // 导图：1 根 + 2 分支 + 2 张卡
    {
      id: 'vi_map_root',
      viewId: 'view_ai_map',
      itemKind: 'node',
      parentItemId: null,
      title: 'AI 推理架构',
      isCollapsed: false,
      sortOrder: orderAt(10),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_map_vram',
      viewId: 'view_ai_map',
      itemKind: 'node',
      parentItemId: 'vi_map_root',
      title: '显存与 KV 优化',
      isCollapsed: false,
      sortOrder: orderAt(11),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_map_quant',
      viewId: 'view_ai_map',
      itemKind: 'node',
      parentItemId: 'vi_map_root',
      title: 'FP8 / INT4 量化',
      isCollapsed: false,
      sortOrder: orderAt(12),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_mc1',
      viewId: 'view_ai_map',
      itemKind: 'card',
      cardId: 'crd_1',
      parentItemId: 'vi_map_vram',
      sortOrder: orderAt(13),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_mc2',
      viewId: 'view_ai_map',
      itemKind: 'card',
      cardId: 'crd_hist',
      parentItemId: 'vi_map_quant',
      sortOrder: orderAt(14),
      createdAt: 0,
      updatedAt: 0,
    },
    // 白板：3 张卡（2 张在分区里 + 1 张自由卡）+ 1 条线 + 1 块分区
    {
      id: 'vi_b1',
      viewId: 'view_ai_board',
      itemKind: 'card',
      cardId: 'crd_1',
      parentItemId: 'sec_kv',
      posX: 40,
      posY: 72,
      sortOrder: orderAt(15),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_b2',
      viewId: 'view_ai_board',
      itemKind: 'card',
      cardId: 'crd_2',
      posX: 320,
      posY: 42,
      sortOrder: orderAt(16),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_b3',
      viewId: 'view_ai_board',
      itemKind: 'card',
      cardId: 'crd_hist',
      parentItemId: 'sec_kv',
      posX: 40,
      posY: 168,
      sortOrder: orderAt(17),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'sec_kv',
      viewId: 'view_ai_board',
      itemKind: 'section',
      title: 'KV 瓶颈',
      posX: 24,
      posY: 24,
      width: 320,
      height: 240,
      color: 'indigo',
      sortOrder: orderAt(23),
      createdAt: 0,
      updatedAt: 0,
    },
    // 看板：3 张卡分布在两列
    {
      id: 'vi_k1',
      viewId: 'view_ai_kanban',
      itemKind: 'card',
      cardId: 'crd_hist',
      columnKey: DEFAULT_KANBAN_COLUMNS[0],
      sortOrder: orderAt(18),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_k2',
      viewId: 'view_ai_kanban',
      itemKind: 'card',
      cardId: 'crd_1',
      columnKey: DEFAULT_KANBAN_COLUMNS[1],
      sortOrder: orderAt(19),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_k3',
      viewId: 'view_ai_kanban',
      itemKind: 'card',
      cardId: 'crd_3',
      columnKey: DEFAULT_KANBAN_COLUMNS[1],
      sortOrder: orderAt(20),
      createdAt: 0,
      updatedAt: 0,
    },
    // 另一个库的白板：跨库软引用 crd_2（主库 lib_ai），落在跨库分区里
    {
      id: 'vi_hw_b1',
      viewId: 'view_hw_board',
      itemKind: 'card',
      cardId: 'crd_hw',
      posX: 28,
      posY: 28,
      sortOrder: orderAt(21),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'vi_hw_b2',
      viewId: 'view_hw_board',
      itemKind: 'card',
      cardId: 'crd_2',
      parentItemId: 'sec_hw',
      posX: 40,
      posY: 72,
      sortOrder: orderAt(22),
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: 'sec_hw',
      viewId: 'view_hw_board',
      itemKind: 'section',
      title: '外部参考',
      posX: 24,
      posY: 24,
      width: 320,
      height: 240,
      color: 'emerald',
      sortOrder: orderAt(23),
      createdAt: 0,
      updatedAt: 0,
    },
  ];

  return {
    schemaVersion: 5,
    libraries,
    views,
    viewItems,
    cards: [crd1, crd2, crd3, crdHist, crdHw, crdInbox, crdTrashed],
    bindings: [
      {
        interactiveCardId: 'crd_3',
        targetCardId: 'crd_2',
        targetBlockId,
        permission: 'read_write',
      },
    ],
    prefs: {
      activeTab: 'cards',
      activeLibraryId: UNCATEGORIZED_LIB_ID,
      activeViewId: null,
      selectedNodeId: null,
      selectedDateFilter: null,
      captureTarget: 'vault',
      previewWidth: 'tablet',
    },
  };
}

const db = buildFixture();

describe('fixture 自检', () => {
  it('自造快照本身满足 v5 不变量', () => {
    expect(db.schemaVersion).toBe(5);
    expect(checkInvariants(db)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 主库
// ---------------------------------------------------------------------------

describe('主库选择器', () => {
  it('按分数索引排序；系统库不在「我的库」里；缺失时返回内存兜底对象', () => {
    expect(selectLibraries(db).map((library) => library.id)).toEqual([
      UNCATEGORIZED_LIB_ID,
      'lib_ai',
      'lib_hw',
    ]);
    expect(selectUserLibraries(db).map((library) => library.id)).toEqual(['lib_ai', 'lib_hw']);
    expect(selectUncategorizedLibrary(db)).toMatchObject({
      id: UNCATEGORIZED_LIB_ID,
      title: '未归类',
      icon: '📥',
    });
    expect(selectLibrary(db, 'lib_ai')?.title).toBe('AI 推理架构');
    expect(selectLibrary(db, 'lib_missing')).toBeUndefined();
    expect(selectLibrary(db, null)).toBeUndefined();

    // 数据里系统库缺失：兜底对象不写库（返回一个合法形状的临时主库）
    const withoutSystem: CrystalDb = {
      ...db,
      libraries: db.libraries.filter((library) => library.id !== UNCATEGORIZED_LIB_ID),
    };
    const fallback = selectUncategorizedLibrary(withoutSystem);
    expect(fallback.id).toBe(UNCATEGORIZED_LIB_ID);
    expect(fallback.isSystem).toBe(true);
    expect(fallback.sortOrder).toHaveLength(8);
  });

  it('卡片数 / 视图数正确（卡片数不含 trashed）', () => {
    expect(selectLibraryCardCount(db, 'lib_ai')).toBe(4);
    expect(selectLibraryCardCount(db, 'lib_hw')).toBe(1);
    expect(selectLibraryCardCount(db, UNCATEGORIZED_LIB_ID)).toBe(1);
    expect(selectLibraryViewCount(db, 'lib_ai')).toBe(3);
    expect(selectLibraryViewCount(db, 'lib_hw')).toBe(1);
    expect(selectLibraryViewCount(db, 'lib_missing')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

describe('视图选择器', () => {
  it('按分数索引排序；按主库过滤', () => {
    expect(selectViews(db).map((view) => view.id)).toEqual([
      'view_ai_map',
      'view_ai_board',
      'view_ai_kanban',
      'view_hw_board',
    ]);
    expect(selectLibraryViews(db, 'lib_ai').map((view) => view.id)).toEqual([
      'view_ai_map',
      'view_ai_board',
      'view_ai_kanban',
    ]);
    expect(selectLibraryViews(db, 'lib_missing')).toEqual([]);
    expect(selectView(db, 'view_ai_board')?.title).toBe('显存优化白板');
    expect(selectView(db, 'view_missing')).toBeUndefined();
  });

  it('视图项总数（含 Section）/ 卡片挂载数', () => {
    expect(selectViewItemCount(db, 'view_ai_map')).toBe(5);
    // v5：白板视图项 = 3 张卡 + 1 块 Section
    expect(selectViewItemCount(db, 'view_ai_board')).toBe(4);
    expect(selectViewItemCount(db, 'view_hw_board')).toBe(3);
    expect(selectViewCardCount(db, 'view_ai_map')).toBe(2);
    expect(selectViewCardCount(db, 'view_ai_board')).toBe(3);
    expect(selectViewCardCount(db, 'view_ai_kanban')).toBe(3);
    expect(selectViewCardCount(db, 'view_missing')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 视图项
// ---------------------------------------------------------------------------

describe('视图项选择器', () => {
  it('selectViewItems 按 sortOrder；selectViewNode / selectViewNodes / selectRootViewNode', () => {
    expect(selectViewItems(db, 'view_ai_map').map((item) => item.id)).toEqual([
      'vi_map_root',
      'vi_map_vram',
      'vi_map_quant',
      'vi_mc1',
      'vi_mc2',
    ]);
    expect(selectViewItem(db, 'vi_mc1')?.itemKind).toBe('card');
    expect(selectViewItem(db, 'vi_missing')).toBeUndefined();
    expect(selectViewNode(db, 'vi_map_vram')?.title).toBe('显存与 KV 优化');
    // 卡片项不是 node
    expect(selectViewNode(db, 'vi_mc1')).toBeUndefined();
    expect(selectViewNodes(db, 'view_ai_map').map((node) => node.id)).toEqual([
      'vi_map_root',
      'vi_map_vram',
      'vi_map_quant',
    ]);
    expect(selectRootViewNode(db, 'view_ai_map')?.id).toBe('vi_map_root');
    expect(selectRootViewNode(db, 'view_missing')).toBeUndefined();
  });

  it('子分支 / 路径 / 分支卡片 / 分支树深度', () => {
    expect(selectViewNodeChildren(db, 'vi_map_root').map((node) => node.id)).toEqual([
      'vi_map_vram',
      'vi_map_quant',
    ]);
    expect(selectViewNodeChildren(db, 'vi_map_vram')).toEqual([]);
    expect(selectViewNodeChildren(db, 'vi_missing')).toEqual([]);

    expect(selectViewNodePath(db, 'vi_map_vram').map((node) => node.id)).toEqual([
      'vi_map_root',
      'vi_map_vram',
    ]);
    expect(selectViewNodePath(db, 'vi_missing')).toEqual([]);

    expect(selectViewNodeCards(db, 'view_ai_map', 'vi_map_vram').map((entry) => entry.card.id)).toEqual([
      'crd_1',
    ]);
    expect(selectViewNodeCards(db, 'view_ai_map', 'vi_map_root')).toEqual([]);

    const tree = selectMindmapTree(db, 'view_ai_map');
    expect(tree.map((node) => [node.id, node.depth])).toEqual([
      ['vi_map_root', 0],
      ['vi_map_vram', 1],
      ['vi_map_quant', 1],
    ]);
    expect(selectMindmapTree(db, 'view_missing')).toEqual([]);
  });

  it('分支卡片数 / 子孙分支数', () => {
    expect(selectViewNodeCardCount(db, 'view_ai_map', 'vi_map_vram')).toBe(1);
    expect(selectViewNodeCardCount(db, 'view_ai_map', 'vi_map_root')).toBe(0);
    expect(selectViewNodeDescendantCount(db, 'vi_map_root')).toBe(2);
    expect(selectViewNodeDescendantCount(db, 'vi_map_vram')).toBe(0);
    expect(selectViewNodeDescendantCount(db, 'vi_missing')).toBe(0);
  });

  it('白板卡片 / 看板列（含空列）', () => {
    expect(selectBoardItems(db, 'view_ai_board').map((entry) => entry.item.id)).toEqual([
      'vi_b1',
      'vi_b2',
      'vi_b3',
    ]);
    // 非白板视图不是 board
    expect(selectBoardItems(db, 'view_ai_map')).toEqual([]);

    const columns = selectKanbanColumns(db, 'view_ai_kanban');
    expect(columns.map((column) => column.key)).toEqual([...DEFAULT_KANBAN_COLUMNS]);
    expect(columns[0].items.map((entry) => entry.card.id)).toEqual(['crd_hist']);
    expect(columns[1].items.map((entry) => entry.card.id)).toEqual(['crd_1', 'crd_3']);
    expect(columns[2].items).toEqual([]);
    expect(selectKanbanColumns(db, 'view_ai_board')).toEqual([]);
  });

  it('selectViewCards 按 sortOrder 组装卡片', () => {
    const entries = selectViewCards(db, 'view_ai_board');
    expect(entries.map((entry) => entry.item.id)).toEqual(['vi_b1', 'vi_b2', 'vi_b3']);
    expect(entries.map((entry) => entry.card.id)).toEqual(['crd_1', 'crd_2', 'crd_hist']);
  });
});

// ---------------------------------------------------------------------------
// v5 白板 Section 选择器
// ---------------------------------------------------------------------------

describe('白板 Section 选择器（v5）', () => {
  it('selectViewSections：只取白板 Section 并按 sortOrder 排序', () => {
    expect(selectViewSections(db, 'view_ai_board').map((section) => section.id)).toEqual(['sec_kv']);
    expect(selectViewSections(db, 'view_hw_board').map((section) => section.id)).toEqual(['sec_hw']);
    expect(selectViewSections(db, 'view_missing')).toEqual([]);
    // 非白板视图没有 Section
    expect(selectViewSections(db, 'view_ai_map')).toEqual([]);
    expect(selectViewSections(db, 'view_ai_kanban')).toEqual([]);
  });

  it('selectBoardSections：分区内卡片分组 + 自动扩展包围盒（覆盖子卡、留出 padding）', () => {
    const groups = selectBoardSections(db, 'view_ai_board');
    expect(groups).toHaveLength(1);
    const group = groups[0];
    expect(group.section.id).toBe('sec_kv');
    expect(group.items.map((entry) => entry.item.id)).toEqual(['vi_b1', 'vi_b3']);
    // 包围盒 = 分区 ∪ 子卡矩形，四周扩 SECTION_PADDING(16)
    expect(group.bounds).toEqual({ x: 8, y: 8, width: 352, height: 324 });
    expect(groups.map((entry) => entry.section.id)).toEqual(['sec_kv']);
    // 非白板 / 不存在返回空数组
    expect(selectBoardSections(db, 'view_ai_map')).toEqual([]);
    expect(selectBoardSections(db, 'view_missing')).toEqual([]);
  });

  it('selectBoardSections：空分区也有可点中的标题栏高度', () => {
    const empty: ViewSectionItem = {
      id: 'sec_empty',
      viewId: 'view_ai_board',
      itemKind: 'section',
      title: '空分区',
      posX: 400,
      posY: 24,
      width: 320,
      height: 240,
      color: 'slate',
      sortOrder: orderAt(30),
      createdAt: 0,
      updatedAt: 0,
    };
    const withEmpty: CrystalDb = { ...db, viewItems: [...db.viewItems, empty] };
    const groups = selectBoardSections(withEmpty, 'view_ai_board');
    const emptyGroup = groups.find((group) => group.section.id === 'sec_empty')!;
    expect(emptyGroup.items).toEqual([]);
    expect(emptyGroup.bounds).toEqual({ x: 384, y: 8, width: 352, height: 272 });
    // 高度至少容纳标题栏 + 上下留白
    expect(emptyGroup.bounds.height).toBeGreaterThanOrEqual(32 + 16 * 2);
  });

  it('selectUngroupedBoardItems：自由卡片 / 悬空分区归属的卡片归为未分组', () => {
    expect(selectUngroupedBoardItems(db, 'view_ai_board').map((entry) => entry.item.id)).toEqual(['vi_b2']);
    expect(selectUngroupedBoardItems(db, 'view_hw_board').map((entry) => entry.item.id)).toEqual([
      'vi_hw_b1',
    ]);
    // 非白板 / 不存在返回空数组
    expect(selectUngroupedBoardItems(db, 'view_ai_map')).toEqual([]);
    expect(selectUngroupedBoardItems(db, 'view_missing')).toEqual([]);

    // parentItemId 指向不存在的分区：坏数据静默当自由卡片
    const broken: CrystalDb = {
      ...db,
      viewItems: db.viewItems.map((item) =>
        item.id === 'vi_b1' && isViewCardItem(item) ? { ...item, parentItemId: 'sec_missing' } : item,
      ),
    };
    const ungrouped = selectUngroupedBoardItems(broken, 'view_ai_board').map((entry) => entry.item.id);
    expect(ungrouped).toContain('vi_b1');
  });
});

// ---------------------------------------------------------------------------
// 卡片位置 / 反链
// ---------------------------------------------------------------------------

describe('卡片位置（跨库软引用）', () => {
  it('一张卡被哪些视图投影：库 / 视图 / 分支标题 / 分区标题 / 跨库标记', () => {
    const locations = selectCardLocations(db, 'crd_1');
    expect(locations.map((location) => location.viewId)).toEqual([
      'view_ai_map',
      'view_ai_board',
      'view_ai_kanban',
    ]);
    expect(locations[0]).toMatchObject({
      libraryId: 'lib_ai',
      libraryTitle: 'AI 推理架构',
      libraryIcon: '⚡',
      viewTitle: '推理体系导图',
      viewType: 'mindmap',
      nodeItemId: 'vi_map_vram',
      nodeTitle: '显存与 KV 优化',
      sectionTitle: null,
      isCrossLibrary: false,
    });
    // 白板：没有分支但有 Section 标题；看板两者都没有
    expect(locations[1].nodeItemId).toBeNull();
    expect(locations[1].nodeTitle).toBeNull();
    expect(locations[1].sectionTitle).toBe('KV 瓶颈');
    expect(locations[2].viewType).toBe('kanban');
    expect(locations[2].sectionTitle).toBeNull();

    // crd_2 主库是 lib_ai，但挂在 lib_hw 的白板里 → 一条跨库位置
    const crossLocations = selectCardLocations(db, 'crd_2');
    expect(crossLocations.map((location) => location.viewId)).toEqual(['view_ai_board', 'view_hw_board']);
    expect(crossLocations[1]).toMatchObject({
      libraryId: 'lib_hw',
      viewId: 'view_hw_board',
      sectionTitle: '外部参考',
      isCrossLibrary: true,
    });
    // AI 白板里的自由卡片没有分区
    expect(crossLocations[0].sectionTitle).toBeNull();
    expect(crossLocations[0].isCrossLibrary).toBe(false);

    expect(selectCardLocations(db, 'crd_missing')).toEqual([]);
    expect(selectCardLocations(db, 'crd_inbox')).toEqual([]);
  });

  it('引用数 / 视图内卡片项查询', () => {
    expect(selectCardViewCount(db, 'crd_1')).toBe(3);
    expect(selectCardViewCount(db, 'crd_2')).toBe(2);
    expect(selectCardViewCount(db, 'crd_inbox')).toBe(0);
    expect(selectViewCardItem(db, 'view_ai_board', 'crd_2')?.id).toBe('vi_b2');
    expect(selectViewCardItem(db, 'view_hw_board', 'crd_2')?.parentItemId).toBe('sec_hw');
    expect(selectViewCardItem(db, 'view_ai_board', 'crd_inbox')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 时间流 / 整理态
// ---------------------------------------------------------------------------

describe('时间流 / 整理态', () => {
  it('可见卡片排除 trashed；未归类按 libraryId 判定', () => {
    expect(selectVisibleCards(db)).toHaveLength(6);
    expect(selectVisibleCards(db).some((card) => card.id === 'crd_trashed')).toBe(false);
    expect(selectCardsByLibrary(db, 'lib_ai').map((card) => card.id)).toEqual([
      'crd_1',
      'crd_2',
      'crd_3',
      'crd_hist',
    ]);
    expect(selectInboxCards(db).map((card) => card.id)).toEqual(['crd_inbox']);
    expect(selectInboxCount(db)).toBe(1);
  });

  it('今日条数 / 某日条数（trashed 不计）', () => {
    expect(selectTodayCount(db, TODAY)).toBe(4);
    expect(selectSelectedDayCount(db, TODAY)).toBe(4);
    expect(selectSelectedDayCount(db, YESTERDAY)).toBe(2);
    expect(selectSelectedDayCount(db, '2026-01-01')).toBe(0);
  });

  it('时间流按日倒序分组、组内按记录时间倒序；支持主库与日期过滤', () => {
    const groups = selectGroupedStream(db);
    expect(groups.map((group) => group.dateKey)).toEqual([TODAY, YESTERDAY]);
    expect(groups[0].cards.map((card) => card.id)).toEqual([
      'crd_inbox',
      'crd_3',
      'crd_2',
      'crd_1',
    ]);
    expect(groups[1].cards.map((card) => card.id)).toEqual(['crd_hist', 'crd_hw']);

    const libraryGroups = selectGroupedStream(db, { libraryId: 'lib_ai' });
    expect(libraryGroups[0].cards.map((card) => card.id)).toEqual(['crd_3', 'crd_2', 'crd_1']);

    const dateFiltered = selectGroupedStream(db, { dateFilter: YESTERDAY });
    expect(dateFiltered).toHaveLength(1);
    expect(dateFiltered[0].cards).toHaveLength(2);

    expect(selectGroupedStream(db, { libraryId: 'lib_missing' })).toEqual([]);
  });

  it('置顶流：按最近置顶排序，遵循主库 / 日期范围，trashed 不出现', () => {
    const pinned = (id: string, pinnedAt: number): Card => {
      const card = db.cards.find((entry) => entry.id === id);
      if (!card) throw new Error(`fixture 缺卡片 ${id}`);
      return { ...card, pinnedAt };
    };
    const withPinned: CrystalDb = {
      ...db,
      cards: db.cards.map((card) => {
        if (card.id === 'crd_1') return pinned(card.id, 1_000);
        if (card.id === 'crd_hw') return pinned(card.id, 2_000);
        if (card.id === 'crd_trashed') return pinned(card.id, 9_000);
        return card;
      }),
    };

    // 最近置顶在前；crd_trashed 虽然 pinnedAt 最大，但不可见
    expect(selectPinnedStreamCards(withPinned).map((card) => card.id)).toEqual(['crd_hw', 'crd_1']);
    // 与日期组一致的库过滤
    expect(selectPinnedStreamCards(withPinned, { libraryId: 'lib_ai' }).map((card) => card.id)).toEqual([
      'crd_1',
    ]);
    expect(selectPinnedStreamCards(withPinned, { libraryId: 'lib_hw' }).map((card) => card.id)).toEqual([
      'crd_hw',
    ]);
    expect(selectPinnedStreamCards(withPinned, { libraryId: 'lib_missing' })).toEqual([]);
    // 日期过滤同样生效
    expect(selectPinnedStreamCards(withPinned, { dateFilter: TODAY }).map((card) => card.id)).toEqual([
      'crd_1',
    ]);
    expect(selectPinnedStreamCards(withPinned, { dateFilter: YESTERDAY }).map((card) => card.id)).toEqual([
      'crd_hw',
    ]);
    // 脏 pinnedAt 不进入置顶组
    const dirty: CrystalDb = {
      ...withPinned,
      cards: withPinned.cards.map((card) =>
        card.id === 'crd_1' ? { ...card, pinnedAt: Number.NaN } : card,
      ),
    };
    expect(selectPinnedStreamCards(dirty).map((card) => card.id)).toEqual(['crd_hw']);
  });

  it('v10 文件夹卡片：按 card.folderId 过滤、排除 trashed、校验归属', () => {
    expect(selectLibraryFolders(db, 'lib_ai').map((folder) => folder.id)).toEqual([
      'fold_ai_method',
      'fold_ai_note',
    ]);
    expect(selectCardsInFolder(db, 'lib_ai', 'fold_ai_method').map((card) => card.id).sort()).toEqual([
      'crd_1',
      'crd_2',
    ]);
    expect(selectFolderCardCount(db, 'lib_ai', 'fold_ai_method')).toBe(2);
    expect(selectUnfiledCards(db, 'lib_ai').map((card) => card.id)).toContain('crd_3');
    expect(selectCardsInFolder(db, 'lib_hw', 'fold_ai_method')).toEqual([]);
    expect(selectCardsInFolder(db, 'lib_ai', 'fold_missing')).toEqual([]);
  });

  it('v9 每日动态：当天新建或编辑过、按最后动作倒序、排除 trashed', () => {
    // fixture 的 capturedDate 是 TODAY：当天新建的卡全部进来，trashed 不算
    const createdToday = selectDayActivity(db, TODAY);
    expect(createdToday.map((entry) => entry.card.id).sort()).toEqual([
      'crd_1',
      'crd_2',
      'crd_3',
      'crd_inbox',
    ]);
    expect(createdToday.every((entry) => entry.kind === 'created')).toBe(true);

    // 昨天创建的卡，updatedAt 是"现在"（比 TODAY 晚）→ 在今天算「编辑过」
    const editedToday = selectDayActivity(db, todayKey());
    expect(editedToday.some((entry) => entry.card.id === 'crd_hist' && entry.kind === 'edited')).toBe(true);
    expect(editedToday.some((entry) => entry.card.id === 'crd_trashed')).toBe(false);
    // 倒序：changedAt 单调不增
    for (let index = 1; index < editedToday.length; index += 1) {
      expect(editedToday[index - 1].changedAt).toBeGreaterThanOrEqual(editedToday[index].changedAt);
    }
  });

  it('同一分钟连记：后写入的排在前（不依赖数组顺序）', () => {
    const stamp = `${TODAY} 09:30`;
    const firstWritten: Card = {
      ...makeRichNoteCard({ id: 'crd_same_1', markdown: '先写的一条', capturedDate: stamp }),
      createdAt: 1_000,
    };
    const laterWritten: Card = {
      ...makeRichNoteCard({ id: 'crd_same_2', markdown: '后写的一条', capturedDate: stamp }),
      createdAt: 2_000,
    };
    // 故意把旧卡放在数组前面：IndexedDB getAll 按主键返回，不能指望数组顺序
    const withSameMinute: CrystalDb = { ...db, cards: [firstWritten, laterWritten, ...db.cards] };
    const todayCards = selectGroupedStream(withSameMinute)[0].cards;
    const ids = todayCards.map((card) => card.id);
    expect(ids.indexOf('crd_same_2')).toBe(ids.indexOf('crd_same_1') - 1);
  });
});

// ---------------------------------------------------------------------------
// Memo 热力图
// ---------------------------------------------------------------------------

describe('Memo 热力图', () => {
  it('12 周 × 7 天、今天在列、未来格为零、连续记录正确', () => {
    const heatmap = selectHeatmap(selectVisibleCards(db), TODAY);
    expect(heatmap.weeks).toHaveLength(HEATMAP_WEEKS);
    expect(heatmap.weeks.every((week) => week.length === 7)).toBe(true);
    expect(heatmap.total).toBe(6);
    expect(heatmap.todayCount).toBe(4);
    expect(heatmap.activeDays).toBe(2);
    // 今天 + 昨天都有记录 → 连续 2 天
    expect(heatmap.streak).toBe(2);
    const cells = heatmap.weeks.flat();
    const todayCell = cells.find((cell) => cell.dateKey === TODAY);
    expect(todayCell?.isToday).toBe(true);
    expect(todayCell?.count).toBe(4);
    expect(cells.filter((cell) => cell.isFuture).every((cell) => cell.count === 0)).toBe(true);
    expect(heatmap.monthLabels.length).toBeGreaterThan(0);
  });

  it('悬停文案：{月日 周几} · 记了 N 条', () => {
    expect(
      formatHeatmapCellLabel({ dateKey: TODAY, count: 3, isToday: true, isFuture: false }),
    ).toContain('记了 3 条');
    expect(formatHeatmapCellLabel({ dateKey: TODAY, count: 0, isToday: false, isFuture: false })).toContain(
      '11月16日',
    );
  });
});

// ---------------------------------------------------------------------------
// 查找
// ---------------------------------------------------------------------------

describe('查找', () => {
  it('卡片：正文 / 表格单元格都能搜到，并带 matchedView', () => {
    const byBody = selectSearchResults(db, 'KV Cache');
    expect(byBody.some((result) => result.kind === 'card' && result.card.id === 'crd_1')).toBe(true);
    const cardResult = byBody.find((result) => result.kind === 'card' && result.card.id === 'crd_1');
    if (cardResult?.kind !== 'card') throw new Error('期望卡片结果');
    // 排序最前的挂载视图 = 导图，带分支标题
    expect(cardResult.matchedView?.view.id).toBe('view_ai_map');
    expect(cardResult.matchedView?.library.id).toBe('lib_ai');
    expect(cardResult.matchedView?.nodeTitle).toBe('显存与 KV 优化');

    const byCell = selectSearchResults(db, 'DeepSeek-V4.1');
    expect(byCell.some((result) => result.kind === 'card' && result.card.id === 'crd_2')).toBe(true);
    const tableCard = byCell.find((result) => result.kind === 'card' && result.card.id === 'crd_2');
    if (tableCard?.kind !== 'card') throw new Error('期望卡片结果');
    expect(tableCard.matchedView?.view.id).toBe('view_ai_board');
    expect(tableCard.matchedView?.nodeTitle).toBeUndefined();
  });

  it('主库 / 视图 / 导图分支各自成类', () => {
    const byLibrary = selectSearchResults(db, 'AI 推理');
    expect(byLibrary.some((result) => result.kind === 'library' && result.library.id === 'lib_ai')).toBe(
      true,
    );

    const byView = selectSearchResults(db, '导图');
    expect(byView.some((result) => result.kind === 'view' && result.view.id === 'view_ai_map')).toBe(true);

    const byNode = selectSearchResults(db, '显存与 KV');
    const nodeResult = byNode.find((result) => result.kind === 'node');
    if (nodeResult?.kind !== 'node') throw new Error('期望分支结果');
    expect(nodeResult.node.id).toBe('vi_map_vram');
    expect(nodeResult.view.id).toBe('view_ai_map');
    expect(nodeResult.library.id).toBe('lib_ai');
  });

  it('空查询 / 无匹配返回空数组；limit 限制卡片数量', () => {
    expect(selectSearchResults(db, '   ')).toEqual([]);
    expect(selectSearchResults(db, '不存在的关键词xyz')).toEqual([]);
    const limited = selectSearchResults(db, '显存', 1);
    expect(limited.filter((result) => result.kind === 'card').length).toBeLessThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// 其它
// ---------------------------------------------------------------------------

describe('其它选择器', () => {
  it('按 id 取卡 / 批量取卡（保持 db 顺序）', () => {
    expect(selectCard(db, 'crd_1')?.id).toBe('crd_1');
    expect(selectCard(db, 'crd_missing')).toBeUndefined();
    expect(selectCard(db, null)).toBeUndefined();
    expect(selectCards(db, ['crd_hist', 'crd_1']).map((card) => card.id)).toEqual(['crd_1', 'crd_hist']);
    expect(selectCards(db, [])).toEqual([]);
  });

  it('selectBoundTable 解析交互卡绑定的目标表格块', () => {
    const info = selectBoundTable(db, 'crd_3');
    expect(info).toBeDefined();
    if (!info) return;
    expect(info.card.id).toBe('crd_2');
    expect(info.block.type).toBe('table');
    expect(info.block.id).toBe(db.bindings[0].targetBlockId);
    expect(selectBoundTable(db, 'crd_1')).toBeUndefined();
    expect(selectBoundTable(db, 'crd_missing')).toBeUndefined();
  });

  it('统计：主库 / 视图 / 视图项 / 卡片 / 绑定 / 未归类 / 活跃天数', () => {
    const stats = selectStats(db);
    expect(stats).toMatchObject({
      libraries: 3,
      views: 4,
      viewItems: 15,
      cards: 7,
      bindings: 1,
      inbox: 1,
      aiCards: 0,
      activeDays: 2,
      firstCapturedDate: YESTERDAY,
    });
  });

  it('上次记录 / 距今天数 / 日期工具', () => {
    expect(selectLastCaptured(db)?.id).toBe('crd_inbox');
    expect(selectDaysSinceLastCapture(db, TODAY)).toBe(0);
    expect(selectDaysSinceLastCapture(db, '2026-11-18')).toBe(2);
    const empty: CrystalDb = { ...db, cards: [] };
    expect(selectLastCaptured(empty)).toBeUndefined();
    expect(selectDaysSinceLastCapture(empty, TODAY)).toBeNull();

    expect(dateOf(db.cards[0])).toBe(TODAY);
    const today = startOfToday();
    expect(today instanceof Date).toBe(true);
    expect(today.getHours()).toBe(0);
    expect(today.getMinutes()).toBe(0);
  });

  it('findHashtagMatches：精确返回行内 #标签 偏移区间并与 extractHashtags 一致', () => {
    const sample = '记录一条 #推理优化 和 #LLM_2026，忽略 #123、##标题、a#b、https://x.com/#top';
    const matches = findHashtagMatches(sample);
    expect(matches.map((m) => sample.slice(m.start, m.end))).toEqual(['#推理优化', '#LLM_2026']);
    expect(matches.map((m) => m.tag)).toEqual(extractHashtags(sample));
  });
});