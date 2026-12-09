import { describe, expect, it } from 'vitest';
import { buildSeedDb, buildStarterDb } from '@/data/seed';
import {
  SCENARIO_BOARD_VIEW_ID,
  SCENARIO_LIB_ID,
  SCENARIO_MINDMAP_VIEW_ID,
  mergeScenarioPackIntoDb,
} from '@/data/seedScenario';
import { checkInvariants } from '@/domain/invariants';
import { layoutMindmap } from '@/domain/layout';
import { normalizeDb } from '@/domain/migrate';
import { selectBoardSections, selectViewCards, selectViewNodes } from '@/domain/selectors';
import {
  isInteractiveCard,
  isViewCardItem,
  isViewSectionItem,
  viewEdges,
} from '@/domain/types';
import { evaluateFormula } from '@/lib/safeFormula';

const NOW = new Date('2026-12-08T21:00:00');

describe('真实场景白板与思维导图示例（seedScenario）', () => {
  it('合并进极简初始库与演示库均满足全部不变量，且支持幂等合并与 JSON 往返', () => {
    const starterMerged = mergeScenarioPackIntoDb(buildStarterDb(NOW), NOW);
    expect(checkInvariants(starterMerged)).toEqual([]);

    // 幂等：重复合并原样返回
    expect(mergeScenarioPackIntoDb(starterMerged, NOW)).toBe(starterMerged);

    // JSON 序列化 + normalizeDb 往返无损
    const roundTrip = normalizeDb(JSON.parse(JSON.stringify(starterMerged)));
    expect(checkInvariants(roundTrip)).toEqual([]);

    // 演示库也已包含该主库且满足全部不变量
    const seedDb = normalizeDb(buildSeedDb(NOW));
    expect(checkInvariants(seedDb)).toEqual([]);
    expect(seedDb.libraries.some((lib) => lib.id === SCENARIO_LIB_ID)).toBe(true);
  });

  it('白板覆盖嵌套分区、三态卡片、锁定项、语义连线与可求值交互卡', () => {
    const db = mergeScenarioPackIntoDb(buildStarterDb(NOW), NOW);
    const board = db.views.find((v) => v.id === SCENARIO_BOARD_VIEW_ID)!;
    expect(board.viewType).toBe('board');

    const groups = selectBoardSections(db, board.id);
    expect(groups.length).toBe(8);
    expect(groups.some((g) => g.depth === 0)).toBe(true);
    expect(groups.some((g) => g.depth === 1)).toBe(true);
    expect(groups.some((g) => g.section.locked === true)).toBe(true);

    const cardItems = db.viewItems.filter(
      (item) => item.viewId === board.id && isViewCardItem(item),
    );
    expect(cardItems.length).toBe(16);
    const modes = new Set(cardItems.map((i) => i.displayMode));
    expect(modes).toEqual(new Set(['folded', 'compact', 'full']));
    expect(cardItems.some((i) => i.locked === true)).toBe(true);
    expect(cardItems.some((i) => !i.parentItemId)).toBe(true);

    const edges = viewEdges(board);
    expect(edges.length).toBe(12);
    expect(edges.every((e) => Boolean(e.label && e.fromAnchor && e.toAnchor))).toBe(true);

    // 验证交互公式卡所有输出公式都能安全求值
    const calcCard = db.cards.find((c) => c.id === 'crd_indie_mrr_calc');
    expect(calcCard && isInteractiveCard(calcCard)).toBe(true);
    if (calcCard && isInteractiveCard(calcCard)) {
      const vars = Object.fromEntries(
        Object.entries(calcCard.payload.state).map(([k, v]) => [k, Number(v)]),
      );
      for (const out of calcCard.payload.customConfig?.formula?.outputs ?? []) {
        const val = evaluateFormula(out.formula, vars);
        expect(Number.isFinite(val)).toBe(true);
      }
    }

    // 所有归属分区的 Section 均存在
    const sectionIds = new Set(
      db.viewItems.filter((i) => i.viewId === board.id && isViewSectionItem(i)).map((i) => i.id),
    );
    for (const item of cardItems) {
      if (item.parentItemId) expect(sectionIds.has(item.parentItemId)).toBe(true);
    }
  });

  it('思维导图覆盖 4 层深树、XMind 样式/轻标/折叠与跨视图卡片复用，且自动布局无 NaN', () => {
    const db = mergeScenarioPackIntoDb(buildStarterDb(NOW), NOW);
    const mindmap = db.views.find((v) => v.id === SCENARIO_MINDMAP_VIEW_ID)!;
    expect(mindmap.viewType).toBe('mindmap');
    expect(mindmap.config?.mindmapLayout).toBe('mindmap');
    expect(mindmap.config?.mindmapStyle?.rainbowBranches).toBe(true);

    const nodes = selectViewNodes(db, mindmap.id);
    expect(nodes.length).toBe(38);
    expect(nodes.filter((n) => n.parentItemId === null)).toHaveLength(1);
    expect(nodes.some((n) => n.isCollapsed === true)).toBe(true);
    expect(nodes.some((n) => n.marker === 'star')).toBe(true);
    expect(nodes.some((n) => n.marker === 'alert')).toBe(true);

    const mounted = selectViewCards(db, mindmap.id);
    expect(mounted.length).toBe(16);

    const cardCounts = new Map<string, number>();
    for (const { item } of mounted) {
      if (!item.parentItemId) continue;
      cardCounts.set(item.parentItemId, (cardCounts.get(item.parentItemId) ?? 0) + 1);
    }

    const layout = layoutMindmap(nodes, {
      mode: 'mindmap',
      density: 'standard',
      cardCounts,
    });
    expect(layout.nodes.length).toBe(35); // 38 nodes minus 3 collapsed children under mm_indie_b2_2
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
    for (const n of layout.nodes) {
      expect(Number.isFinite(n.x)).toBe(true);
      expect(Number.isFinite(n.y)).toBe(true);
    }
    const collapsed = layout.nodes.find((n) => n.node.id === 'mm_indie_b2_2');
    expect(collapsed?.hiddenDescendantCount).toBe(3);
  });
});
