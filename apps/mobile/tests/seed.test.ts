import { describe, expect, it } from 'vitest';
import { buildSeedDb, buildStarterDb } from '@/data/seed';
import { isModuleEnabled } from '@lumir/core/domain/modules';
import { stripInlineTagsForPreview } from '@lumir/core/domain/richdoc';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb } from '@lumir/core/domain/migrate';
import {
  extractHashtags,
  selectCardTags,
  selectHeatmap,
  selectInboxCount,
  selectKanbanColumns,
  selectTagCounts,
} from '@lumir/core/domain/selectors';
import { listTableBlocks, tableBlockRows } from '@lumir/core/domain/richdoc';
import { addDays, toDateKey } from '@lumir/core/lib/date';
import {
  SCHEMA_VERSION,
  UNCATEGORIZED_LIB_ID,
  isTodoColumn,
  isViewCardItem,
  isViewSectionItem,
  mindmapCardScaleOf,
  sectionRect,
  viewColumns,
  viewEdges,
  type RichBlock,
  type ViewSectionItem,
} from '@lumir/core/domain/types';

/** 用固定的"今天 23:30"生成种子：避免种子里的固定钟点变成未来时间。 */
const NOW = new Date('2026-11-17T23:30:00');
const TODAY = toDateKey(NOW);
const db = normalizeDb(buildSeedDb(NOW));

/** 文档块类型（递归，含子块）。 */
function blockTypes(blocks: readonly RichBlock[]): string[] {
  const types: string[] = [];
  const walk = (list: readonly RichBlock[]) => {
    for (const block of list) {
      types.push(block.type);
      if (block.children && block.children.length > 0) walk(block.children);
    }
  };
  walk(blocks);
  return types;
}

describe('教程种子数据（schema v5）', () => {
  it('schemaVersion = 5，且满足全部不变量', () => {
    expect(SCHEMA_VERSION).toBe(5);
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    expect(checkInvariants(db)).toEqual([]);
  });

  it('四个用户主库（新手教程 / 进阶演示 / LLM 原理 / 产品实战）+ 系统未归类库', () => {
    expect(db.libraries).toHaveLength(5);
    expect(db.libraries.filter((library) => library.isSystem)).toHaveLength(1);
    expect(db.libraries.find((library) => library.id === UNCATEGORIZED_LIB_ID)?.title).toBe('未归类');

    const userLibraries = db.libraries.filter((library) => !library.isSystem);
    expect(userLibraries.map((library) => library.id)).toEqual([
      'lib_tutorial',
      'lib_demo',
      'lib_llm',
      'lib_indie_launch',
    ]);
    expect(userLibraries.map((library) => library.title)).toEqual([
      '新手教程',
      '进阶演示',
      'LLM 原理',
      '产品实战 · 0→1',
    ]);
    expect(userLibraries.map((library) => library.icon)).toEqual(['🎓', '🧪', '🧠', '🚀']);
  });

  it('置顶一张「从这里开始」欢迎卡：5 步对应真实功能，落在今天早些时候', () => {
    const pinned = db.cards.filter((card) => card.pinnedAt !== undefined);
    expect(pinned).toHaveLength(1);
    const welcome = pinned[0]!;
    expect(welcome.libraryId).toBe('lib_tutorial');
    expect(welcome.pinnedAt).toBeGreaterThan(0);
    expect(welcome.capturedDate).toBe(`${TODAY} 08:42`);
    expect(welcome.cardType).toBe('note');
    if (welcome.cardType !== 'note') throw new Error('欢迎卡应为文档卡');

    const text = welcome.payload.text;
    expect(text.startsWith('从这里开始：3 分钟上手 Lumir')).toBe(true);
    // 1 记 / 2 理 / 3 写 / 4 找 / 5 分享：每步都点到一个可操作功能
    expect(text).toContain('随手记');
    expect(text).toContain('归进主库');
    expect(text).toContain('编辑器');
    expect(text).toContain('搜索');
    expect(text).toContain('分享按钮');
    expect(text).toContain('多选');
    // 欢迎卡本身带 #上手 标签，点侧栏标签就能筛到它
    expect(selectCardTags(welcome)).toContain('上手');
  });

  it('行内 #标签：多张卡带不同标签，标签计数可筛选', () => {
    const tagCounts = selectTagCounts(db);
    const tagNames = tagCounts.map((entry) => entry.tag);
    for (const tag of ['上手', '方法', '待办', '随手记', '待归库']) {
      expect(tagNames).toContain(tag);
    }
    // 至少 5 张卡带标签，教程库里也能按标签筛
    const taggedCards = db.cards.filter((card) => selectCardTags(card).length > 0);
    expect(taggedCards.length).toBeGreaterThanOrEqual(5);
    const tutorialTags = selectTagCounts(db, { libraryId: 'lib_tutorial' }).map((entry) => entry.tag);
    expect(tutorialTags).toContain('上手');
    expect(tutorialTags).toContain('方法');
    // 计数按 count 降序
    for (let index = 1; index < tagCounts.length; index += 1) {
      expect(tagCounts[index - 1]!.count).toBeGreaterThanOrEqual(tagCounts[index]!.count);
    }
    // Markdown 标题的 `# ` 不算标签
    expect(extractHashtags('# 这是标题')).toEqual([]);
  });

  it('未归类里留了 2 张教程碎片（演示待归库 / 归库 / 标签）', () => {
    const inboxCards = db.cards.filter((card) => card.libraryId === UNCATEGORIZED_LIB_ID);
    expect(inboxCards).toHaveLength(2);
    expect(inboxCards.every((card) => card.triageStatus === 'inbox')).toBe(true);
    expect(selectInboxCount(db)).toBe(2);
    expect(
      inboxCards.some(
        (card) => card.cardType === 'note' && card.payload.text.includes('待归库'),
      ),
    ).toBe(true);
    expect(inboxCards.some((card) => selectCardTags(card).includes('待归库'))).toBe(true);
  });

  it('11 个视图：覆盖教程/进阶/LLM/实战四库，包含白板 / 导图 / 看板三种形态', () => {
    expect(db.views).toHaveLength(11);
    for (const view of db.views) {
      expect(db.libraries.some((library) => library.id === view.libraryId)).toBe(true);
    }
    const byType = (type: string) => db.views.filter((view) => view.viewType === type);
    expect(byType('board')).toHaveLength(5);
    expect(byType('mindmap')).toHaveLength(3);
    expect(byType('kanban')).toHaveLength(3);
    for (const libraryId of ['lib_tutorial', 'lib_demo', 'lib_llm']) {
      expect(db.views.filter((view) => view.libraryId === libraryId)).toHaveLength(3);
    }
    expect(db.views.filter((view) => view.libraryId === 'lib_indie_launch')).toHaveLength(2);
    expect(db.views.map((view) => view.title)).toEqual(
      expect.arrayContaining([
        '功能地图',
        '上手路径',
        '本周上手',
        '整理心法',
        '功能结构',
        '内容流水线',
        'Transformer 架构图',
        '训练到推理全景',
        'LLM 学习进度',
        '产品 0→1 战略全景',
        'FocusFlow 1.0 全链路蓝图',
      ]),
    );
  });

  it('每个主库都有卡片，且跨库软引用双向各一处（卡面会显示「引用自」）', () => {
    for (const library of db.libraries) {
      expect(db.cards.filter((card) => card.libraryId === library.id).length).toBeGreaterThan(0);
    }
    const crossItems = db.viewItems.filter((item) => {
      if (item.itemKind !== 'card') return false;
      const card = db.cards.find((entry) => entry.id === item.cardId);
      const view = db.views.find((entry) => entry.id === item.viewId);
      return Boolean(card && view && card.libraryId !== view.libraryId);
    });
    expect(crossItems.length).toBeGreaterThanOrEqual(2);

    // 进阶演示的 AI 卡挂进新手教程白板
    expect(
      crossItems.some(
        (item) =>
          item.itemKind === 'card' &&
          item.cardId === 'crd_ai_synth' &&
          item.viewId === 'view_tut_board' &&
          db.cards.find((card) => card.id === item.cardId)?.libraryId === 'lib_demo',
      ),
    ).toBe(true);
    // 新手教程的分享卡挂进进阶演示看板
    expect(
      crossItems.some(
        (item) =>
          item.itemKind === 'card' &&
          item.cardId === 'crd_share' &&
          item.viewId === 'view_demo_kanban' &&
          db.cards.find((card) => card.id === item.cardId)?.libraryId === 'lib_tutorial',
      ),
    ).toBe(true);
  });

  it('白板：教程/进阶板含 2–3 个 Section（记录 / 整理 / 输出），全部白板满足几何与连线契约', () => {
    const boards = db.views.filter((view) => view.viewType === 'board');
    expect(boards).toHaveLength(5);
    const coreBoardIds = new Set(['view_tut_board', 'view_demo_board']);

    for (const board of boards) {
      const sections = db.viewItems.filter(
        (item): item is ViewSectionItem => isViewSectionItem(item) && item.viewId === board.id,
      );
      expect(sections.length).toBeGreaterThanOrEqual(2);
      if (coreBoardIds.has(board.id)) {
        expect(sections.length).toBeLessThanOrEqual(3);
        const sectionTitles = sections.map((section) => section.title);
        // 新手教程的分区带步骤序号（① 记录），进阶演示的是纯「记录 / 整理 / 输出」
        for (const keyword of ['记录', '整理', '输出']) {
          expect(sectionTitles.some((title) => title.includes(keyword))).toBe(true);
        }
      }

      const cards = db.viewItems.filter(
        (item) => item.itemKind === 'card' && item.viewId === board.id,
      );
      expect(cards.length).toBeGreaterThanOrEqual(3);
      for (const item of cards) {
        if (item.itemKind !== 'card') continue;
        expect(item.posX).toBeTypeOf('number');
        expect(item.posY).toBeTypeOf('number');
        expect(item.posX!).toBeGreaterThanOrEqual(0);
        expect(item.posY!).toBeGreaterThanOrEqual(0);
        // 归入分区的卡片要落在分区框内；没有分区的自由卡允许，用来演示「拖入分区」
        if (item.parentItemId) {
          const section = sections.find((entry) => entry.id === item.parentItemId);
          expect(section).toBeDefined();
          const rect = sectionRect(section!);
          expect(item.posX!).toBeGreaterThanOrEqual(rect.x);
          expect(item.posY!).toBeGreaterThanOrEqual(rect.y);
          if (coreBoardIds.has(board.id)) {
            expect(item.posX! + 248).toBeLessThanOrEqual(rect.x + rect.width);
          }
        }
      }

      // 视口记忆：白板若提供 config.viewport 则必须合法；白板不带 columns
      const viewport = board.config?.viewport;
      if (coreBoardIds.has(board.id) || viewport !== undefined) {
        expect(viewport).toBeDefined();
        expect(Number.isFinite(viewport!.x)).toBe(true);
        expect(Number.isFinite(viewport!.y)).toBe(true);
        expect(viewport!.zoom).toBeGreaterThanOrEqual(0.2);
        expect(viewport!.zoom).toBeLessThanOrEqual(3);
      }
      expect(board.config?.columns).toBeUndefined();
    }

    // 至少 2 条带关系词的连线，端点都是同视图卡片
    const edges = boards.flatMap((board) => viewEdges(board));
    expect(edges.length).toBeGreaterThanOrEqual(2);
    for (const edge of edges) {
      expect(edge.id).toBeTruthy();
      expect(edge.label).toBeTruthy();
      expect(edge.fromAnchor).toBeDefined();
      expect(edge.toAnchor).toBeDefined();
    }
    expect(edges.map((edge) => edge.label)).toEqual(expect.arrayContaining(['沉淀', '兑现', '加工']));
    for (const board of boards) {
      const cardItemIds = new Set(
        db.viewItems
          .filter((item) => isViewCardItem(item) && item.viewId === board.id)
          .map((item) => item.id),
      );
      for (const edge of viewEdges(board)) {
        expect(cardItemIds.has(edge.fromItemId)).toBe(true);
        expect(cardItemIds.has(edge.toItemId)).toBe(true);
      }
      const pairs = viewEdges(board).map((edge) => [edge.fromItemId, edge.toItemId].sort().join('::'));
      expect(new Set(pairs).size).toBe(pairs.length);
    }

    // 自由卡（不带 Section）各留一张，演示「拖入分区自动归库」
    const freeBoardCards = db.viewItems.filter(
      (item) => isViewCardItem(item) && item.viewId === 'view_tut_board' && !item.parentItemId,
    );
    expect(freeBoardCards.length).toBeGreaterThanOrEqual(1);
  });

  it('导图：至少 4 个分支、教程导图每支 1–2 张叶子卡，卡片比例合法', () => {
    const mindmaps = db.views.filter((view) => view.viewType === 'mindmap');
    expect(mindmaps).toHaveLength(3);
    const coreMindmapIds = new Set(['view_tut_map', 'view_demo_map']);

    for (const view of mindmaps) {
      const nodes = db.viewItems.filter(
        (item) => item.itemKind === 'node' && item.viewId === view.id,
      );
      const roots = nodes.filter((node) => node.itemKind === 'node' && !node.parentItemId);
      expect(roots).toHaveLength(1);
      const rootId = roots[0]!.id;
      const branches = nodes.filter((node) => node.itemKind === 'node' && node.parentItemId === rootId);
      expect(branches.length).toBeGreaterThanOrEqual(4);

      if (coreMindmapIds.has(view.id)) {
        const leafCounts = branches.map((branch) => {
          const leaves = db.viewItems.filter(
            (item) => item.itemKind === 'card' && item.viewId === view.id && item.parentItemId === branch.id,
          );
          expect(leaves.length).toBeGreaterThanOrEqual(1);
          expect(leaves.length).toBeLessThanOrEqual(2);
          return leaves.length;
        });
        // 至少一个分支挂 2 张叶子：演示「拖动叶子换分支 / 同分支排序」
        expect(leafCounts).toContain(2);
      }

      // 卡片显示比例落在契约区间；config 与读取函数一致
      const scale = mindmapCardScaleOf(view);
      expect(scale).toBeGreaterThanOrEqual(0.7);
      expect(scale).toBeLessThanOrEqual(1.4);
      expect(view.config?.mindmapCardScale).toBe(scale);
      expect(view.config?.columns).toBeUndefined();
      expect(view.config?.edges).toBeUndefined();
    }
  });

  it('看板：3 列，第一列是待办列（columnMeta + doneAt 完成态）', () => {
    const kanbans = db.views.filter((view) => view.viewType === 'kanban');
    expect(kanbans).toHaveLength(3);
    for (const view of kanbans) {
      expect(viewColumns(view)).toHaveLength(3);
      expect(view.config?.columns).toEqual(viewColumns(view));
    }

    // 新手教程看板：第一列「待办」= 待办列，4 张卡里 2 张已完成
    const tutorialKanban = db.views.find((view) => view.id === 'view_tut_kanban')!;
    expect(viewColumns(tutorialKanban)).toEqual(['待办', '进行中', '已掌握']);
    expect(tutorialKanban.config?.columnMeta).toEqual({ 待办: { kind: 'todo' } });
    expect(isTodoColumn(tutorialKanban, '待办')).toBe(true);
    expect(isTodoColumn(tutorialKanban, '进行中')).toBe(false);

    const groups = selectKanbanColumns(db, tutorialKanban.id);
    expect(groups.map((group) => group.key)).toEqual(['待办', '进行中', '已掌握']);
    const todoGroup = groups[0]!;
    expect(todoGroup.todo).toBe(true);
    expect(todoGroup.items.length).toBeGreaterThanOrEqual(3);
    expect(todoGroup.items.length).toBeLessThanOrEqual(4);
    expect(todoGroup.doneCount).toBe(2);

    const doneItems = todoGroup.items.filter((entry) => entry.item.doneAt !== undefined);
    expect(doneItems).toHaveLength(2);
    for (const entry of doneItems) {
      expect(Number.isFinite(entry.item.doneAt)).toBe(true);
      expect(entry.item.doneAt!).toBeGreaterThan(0);
    }
    // doneAt 只允许出现在待办列
    for (const group of groups) {
      for (const entry of group.items) {
        if (group.todo) continue;
        expect(entry.item.doneAt).toBeUndefined();
      }
    }

    // 进阶演示看板：三列都有卡，演示拖动换列；不是待办列
    const demoGroups = selectKanbanColumns(db, 'view_demo_kanban');
    expect(demoGroups.map((group) => group.key)).toEqual(['选题', '草稿', '发布']);
    expect(demoGroups.every((group) => !group.todo)).toBe(true);
    expect(demoGroups.every((group) => group.items.length > 0)).toBe(true);
  });

  it('交互卡：vram_calculator / decision_simulator / formula_calculator 各 1 张，可直接玩', () => {
    const interactive = db.cards.filter((card) => card.cardType === 'interactive');
    expect(interactive).toHaveLength(3);
    const widgets = interactive.map((card) => (card.cardType === 'interactive' ? card.payload.widgetType : ''));
    expect(widgets.sort()).toEqual(['decision_simulator', 'formula_calculator', 'vram_calculator']);

    const titles = interactive.map((card) =>
      card.cardType === 'interactive' ? card.payload.title : '',
    );
    // 标题写成教程语气，告诉用户「拖一下试试」
    expect(titles.some((title) => title.includes('拖滑条试试'))).toBe(true);
    expect(titles.some((title) => title.includes('拖权重试试'))).toBe(true);
    // ai.test 依赖这张交互卡的标题片段（历史夹具）
    expect(titles.some((title) => title.includes('LLM 显存与并发测算器'))).toBe(true);
  });

  it('AI 血统：所有 AI 卡都带 prompt / model / sourceCardIds，且有一张 AI 文档卡', () => {
    const aiCards = db.cards.filter((card) => card.authorType === 'ai_synthesized');
    expect(aiCards.length).toBeGreaterThanOrEqual(3);
    for (const card of aiCards) {
      expect(card.aiMeta?.prompt).toBeTruthy();
      expect(card.aiMeta?.model).toBeTruthy();
      expect((card.aiMeta?.sourceCardIds ?? []).length).toBeGreaterThan(0);
    }
    // 一张文档卡演示「AI 合成卡」的血统面板
    const aiNote = aiCards.find((card) => card.cardType === 'note');
    expect(aiNote).toBeDefined();
    if (aiNote?.cardType === 'note') {
      expect(aiNote.payload.text).toContain('AI 合成卡');
      expect(aiNote.aiMeta?.sourceCardIds).toEqual(['crd_1', 'crd_2']);
    }
    // 交互卡也是 AI 生成的（血统不可丢失）
    const interactive = db.cards.filter((card) => card.cardType === 'interactive');
    expect(interactive.every((card) => card.authorType === 'ai_synthesized')).toBe(true);
  });

  it('交互卡绑定到文档卡里的表格块（可回写）', () => {
    expect(db.bindings).toHaveLength(1);
    const binding = db.bindings[0]!;
    expect(binding.interactiveCardId).toBe('crd_3');
    const target = db.cards.find((card) => card.id === binding.targetCardId)!;
    expect(target.cardType).toBe('note');
    if (target.cardType !== 'note') throw new Error('绑定目标应为文档卡');
    const tables = listTableBlocks(target.payload.doc.blocks);
    expect(tables.length).toBeGreaterThan(0);
    expect(binding.targetBlockId).toBe(tables[0]!.id);
    expect(tableBlockRows(tables[0]!)[0]).toEqual(['上下文', '批量', 'FP8 显存', 'FP16 显存']);
  });

  it('编辑器教程卡覆盖 标题 / 多级列表 / 待办 / 引用 / 代码块 / 表格 / 图片占位说明', () => {
    const editorCard = db.cards.find(
      (card) => card.cardType === 'note' && card.payload.text.includes('编辑器里的 7 种块'),
    );
    expect(editorCard).toBeDefined();
    if (!editorCard || editorCard.cardType !== 'note') throw new Error('缺少编辑器教程卡');
    const types = new Set(blockTypes(editorCard.payload.doc.blocks));
    for (const type of ['heading', 'bulletListItem', 'checkListItem', 'quote', 'codeBlock', 'table']) {
      expect(types.has(type)).toBe(true);
    }
    expect(editorCard.payload.text).toContain('图片占位');
  });

  it('分享导出指引卡：说明卡片菜单 / 编辑器 header 与 md / 图片 / PDF', () => {
    const shareCard = db.cards.find(
      (card) => card.cardType === 'note' && card.payload.text.includes('把卡片带出 Lumir'),
    );
    expect(shareCard).toBeDefined();
    if (!shareCard || shareCard.cardType !== 'note') throw new Error('缺少分享教程卡');
    const text = shareCard.payload.text;
    for (const keyword of ['•••', '分享按钮', 'Markdown', '图片', 'PDF']) {
      expect(text).toContain(keyword);
    }
  });

  it('日期全部相对今天：今天 / 昨天 / 前天 / 上周都有记录，热力图有连续天数', () => {
    const dayKeys = new Set(db.cards.map((card) => card.capturedDate.slice(0, 10)));
    expect(dayKeys.has(TODAY)).toBe(true);
    expect(dayKeys.has(toDateKey(addDays(NOW, -1)))).toBe(true);
    expect(dayKeys.has(toDateKey(addDays(NOW, -2)))).toBe(true);
    expect(dayKeys.has(toDateKey(addDays(NOW, -7)))).toBe(true);
    // 今天早些时候的欢迎卡
    expect(db.cards.some((card) => card.capturedDate === `${TODAY} 08:42`)).toBe(true);

    const heat = selectHeatmap(db.cards, TODAY);
    expect(heat.total).toBe(db.cards.length);
    expect(heat.activeDays).toBeGreaterThanOrEqual(10);
    expect(heat.todayCount).toBeGreaterThanOrEqual(10);
    expect(heat.streak).toBeGreaterThanOrEqual(5);
    expect(heat.countByDay[toDateKey(addDays(NOW, -1))]).toBeGreaterThan(0);
  });

  it('教程与示例体量落在合理区间，首屏回到「全部时间流」', () => {
    const coreLibIds = new Set([UNCATEGORIZED_LIB_ID, 'lib_tutorial', 'lib_demo']);
    const coreCards = db.cards.filter((card) => coreLibIds.has(card.libraryId));
    expect(coreCards.length).toBeGreaterThanOrEqual(30);
    expect(coreCards.length).toBeLessThanOrEqual(48);

    expect(db.cards.length).toBeGreaterThanOrEqual(65);
    expect(db.cards.length).toBeLessThanOrEqual(110);
    expect(db.viewItems.length).toBeGreaterThanOrEqual(120);
    expect(db.viewItems.length).toBeLessThanOrEqual(240);

    // id 唯一（不变量已覆盖，这里给失败时更直观的断言）
    expect(new Set(db.cards.map((card) => card.id)).size).toBe(db.cards.length);
    expect(new Set(db.viewItems.map((item) => item.id)).size).toBe(db.viewItems.length);

    expect(db.prefs.activeTab).toBe('cards');
    expect(db.prefs.activeLibraryId).toBe('lib_tutorial');
    expect(db.prefs.activeViewId).toBeNull();
    expect(db.prefs.selectedNodeId).toBeNull();
    expect(db.prefs.captureTarget).toBe('vault');
    expect(db.libraries.some((library) => library.id === db.prefs.activeLibraryId)).toBe(true);

    // v10：库内文件夹 + 卡片归属演示
    const tutorial = db.libraries.find((library) => library.id === 'lib_tutorial');
    const demo = db.libraries.find((library) => library.id === 'lib_demo');
    expect(tutorial?.folders?.map((folder) => folder.title)).toEqual(['记录方法', '结构整理']);
    expect(demo?.folders?.map((folder) => folder.title)).toEqual(['方法沉淀', '内容流水线']);
    expect(db.cards.find((card) => card.id === 'crd_capture')?.folderId).toBe('fold_tut_capture');
    expect(db.cards.find((card) => card.id === 'crd_flow_capture')?.folderId).toBe('fold_demo_flow');
    expect(db.cards.filter((card) => Boolean(card.folderId)).length).toBeGreaterThanOrEqual(10);
  });
});

describe('极简初始工作台（buildStarterDb）', () => {
  const starter = normalizeDb(buildStarterDb(NOW));

  it('满足全部不变量且只保留 1 个用户主库 + 2 张示例卡', () => {
    expect(starter.schemaVersion).toBe(SCHEMA_VERSION);
    expect(checkInvariants(starter)).toEqual([]);
    expect(starter.libraries).toHaveLength(2);
    expect(starter.libraries.filter((library) => !library.isSystem).map((library) => library.id)).toEqual([
      'lib_notes',
    ]);
    expect(starter.views).toHaveLength(0);
    expect(starter.cards).toHaveLength(2);
    expect(selectInboxCount(starter)).toBe(1);
    expect(starter.cards.filter((card) => Boolean(card.pinnedAt))).toHaveLength(1);
  });

  it('不伪造历史记录，且午夜临界时间也不会产生未来时间戳', () => {
    const midnight = new Date('2026-11-17T00:00:30');
    const atMidnight = normalizeDb(buildStarterDb(midnight));
    expect(checkInvariants(atMidnight)).toEqual([]);
    for (const card of atMidnight.cards) {
      expect(card.capturedDate.slice(0, 10)).toBe('2026-11-17');
      expect(card.createdAt).toBeLessThanOrEqual(midnight.getTime());
    }
  });
});

it('移动端初始工具默认仅保留顶栏 AI 按钮，可选工具默认关闭', () => {
  const { prefs } = normalizeDb(buildStarterDb(NOW));
  expect(isModuleEnabled(prefs, 'note_templates')).toBe(false);
  expect(isModuleEnabled(prefs, 'web_clipper')).toBe(false);
  expect(isModuleEnabled(prefs, 'toolbar_ai')).toBe(true);
  expect(isModuleEnabled(prefs, 'ai_gardener')).toBe(false);
});

it('卡片摘要不重复显示标签，保留版本号和正文内的井号', () => {
  expect(stripInlineTagsForPreview('阅读 #文献 #进度')).toBe('阅读');
  expect(stripInlineTagsForPreview('C# 与 #v1.1')).toBe('C# 与 #v1.1');
});
