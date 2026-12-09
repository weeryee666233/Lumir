import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYOUT,
  EMPTY_LAYOUT,
  LEAF_GAP,
  LEAF_HEIGHT,
  LEAF_WIDTH,
  buildChildrenIndex,
  edgePath,
  isCollapsedWithChildren,
  layoutMindmap,
  type LayoutNode,
  type LeafSlot,
} from '@/domain/layout';
import { orderSequence } from '@/domain/order';
import type { ViewNodeItem } from '@/domain/types';

const ORDERS = orderSequence(20);

function node(
  id: string,
  parentItemId: string | null,
  title: string,
  orderIndex: number,
  extra: Partial<ViewNodeItem> = {},
): ViewNodeItem {
  return {
    id,
    viewId: 'view_map',
    itemKind: 'node',
    parentItemId,
    title,
    isCollapsed: false,
    sortOrder: ORDERS[orderIndex],
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

/** 一棵 5 节点的标准树：root → (A, B)，A → (A1, A2)。 */
function sampleTree(): ViewNodeItem[] {
  return [
    node('n_root', null, '根', 0),
    node('n_a', 'n_root', 'A', 1),
    node('n_b', 'n_root', 'B', 2),
    node('n_a1', 'n_a', 'A1', 3),
    node('n_a2', 'n_a', 'A2', 4),
  ];
}

/** 同层节点按 y 排序后必须首尾不重叠（手机上最怕的 bug）。 */
function expectNoOverlap(nodes: readonly LayoutNode[]): void {
  const byDepth = new Map<number, LayoutNode[]>();
  for (const item of nodes) {
    const bucket = byDepth.get(item.depth) ?? [];
    bucket.push(item);
    byDepth.set(item.depth, bucket);
  }
  for (const bucket of byDepth.values()) {
    const sorted = [...bucket].sort((left, right) => left.y - right.y);
    for (let index = 1; index < sorted.length; index += 1) {
      expect(sorted[index].y).toBeGreaterThanOrEqual(sorted[index - 1].y + sorted[index - 1].height);
    }
  }
}

describe('导图自动布局', () => {
  it('每个节点都被布局，边的数量 = 节点数 - 1（单根树）', () => {
    const layout = layoutMindmap(sampleTree());
    expect(layout.nodes).toHaveLength(5);
    expect(layout.edges).toHaveLength(4);
    expect(layout.nodes.every((item) => item.x >= 0 && item.y >= 0)).toBe(true);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
    expectNoOverlap(layout.nodes);
  });

  it('父节点垂直居中于首末子节点之间；depth 与 x 随层级递增', () => {
    const layout = layoutMindmap(sampleTree());
    const root = layout.nodes.find((item) => item.node.id === 'n_root')!;
    const a = layout.nodes.find((item) => item.node.id === 'n_a')!;
    const b = layout.nodes.find((item) => item.node.id === 'n_b')!;
    const a1 = layout.nodes.find((item) => item.node.id === 'n_a1')!;
    const a2 = layout.nodes.find((item) => item.node.id === 'n_a2')!;

    expect(root.depth).toBe(0);
    expect(a.depth).toBe(1);
    expect(a1.depth).toBe(2);
    expect(root.x).toBeLessThan(a.x);
    expect(a.x).toBeLessThan(a1.x);
    // 父节点中心 = 首末子节点中心的中点
    expect(a.y + a.height / 2).toBeCloseTo((a1.y + a2.y) / 2 + a.height / 2, 5);
    expect(root.y + root.height / 2).toBeCloseTo((a.y + b.y) / 2 + b.height / 2, 5);
    // 根横向居中于整棵子树：A 子树在上、B 在下
    expect(root.y + root.height / 2).toBeGreaterThan(a.y);
    expect(root.y + root.height / 2).toBeLessThan(b.y);
  });

  it('叶子按遍历顺序纵向排开，父节点带 hasChildren 标记', () => {
    const layout = layoutMindmap(sampleTree());
    const leaves = layout.nodes
      .filter((item) => !item.hasChildren)
      .sort((left, right) => left.y - right.y)
      .map((item) => item.node.id);
    // 遍历顺序：root → A → A1 → A2 → B，所以叶子是 A1、A2、B
    expect(leaves).toEqual(['n_a1', 'n_a2', 'n_b']);
    expect(layout.nodes.find((item) => item.node.id === 'n_root')?.hasChildren).toBe(true);
    expect(layout.nodes.find((item) => item.node.id === 'n_a1')?.hasChildren).toBe(false);
  });

  it('折叠节点隐藏自己的子树，布局随之收缩；折叠节点自己仍然显示', () => {
    const collapsed = sampleTree().map((item) =>
      item.id === 'n_a' ? { ...item, isCollapsed: true } : item,
    );
    const layout = layoutMindmap(collapsed);
    expect(layout.nodes).toHaveLength(3);
    expect(layout.nodes.some((item) => item.node.id === 'n_a1')).toBe(false);
    expect(layout.nodes.some((item) => item.node.id === 'n_a2')).toBe(false);
    const a = layout.nodes.find((item) => item.node.id === 'n_a')!;
    expect(a.hasChildren).toBe(true);
    expect(isCollapsedWithChildren(a, collapsed)).toBe(true);
    // 展开状态：没有"可折叠的隐藏子节点"
    const expandedA = layoutMindmap(sampleTree()).nodes.find((item) => item.node.id === 'n_a')!;
    expect(isCollapsedWithChildren(expandedA, sampleTree())).toBe(false);
  });

  it('空视图返回空布局；多根 + 孤儿节点也全部排出来', () => {
    expect(layoutMindmap([])).toBe(EMPTY_LAYOUT);
    expect(EMPTY_LAYOUT).toEqual({ nodes: [], edges: [], width: 0, height: 0 });

    const multiRoot = [
      node('n_r1', null, '根一', 0),
      node('n_r2', null, '根二', 1),
      node('n_child', 'n_r1', '子', 2),
      node('n_orphan', 'n_missing', '孤儿', 3),
    ];
    const layout = layoutMindmap(multiRoot);
    expect(layout.nodes).toHaveLength(4);
    expect(layout.nodes.some((item) => item.node.id === 'n_orphan')).toBe(true);
    expect(layout.nodes.some((item) => item.node.id === 'n_r2')).toBe(true);
    expectNoOverlap(layout.nodes);
  });

  it('成环数据不会死循环，节点也不会从画布消失', () => {
    const cyclic = [
      node('n_root', null, '根', 0),
      node('n_x', 'n_y', 'X', 1),
      node('n_y', 'n_x', 'Y', 2),
    ];
    const layout = layoutMindmap(cyclic);
    expect(layout.nodes).toHaveLength(3);
    expect(layout.nodes.some((item) => item.node.id === 'n_x')).toBe(true);
    expect(layout.nodes.some((item) => item.node.id === 'n_y')).toBe(true);
  });

  it('buildChildrenIndex 按分数索引给兄弟排序', () => {
    const shuffled = [
      node('n_b', 'n_root', 'B', 2),
      node('n_a2', 'n_a', 'A2', 4),
      node('n_root', null, '根', 0),
      node('n_a1', 'n_a', 'A1', 3),
      node('n_a', 'n_root', 'A', 1),
    ];
    const index = buildChildrenIndex(shuffled);
    expect(index.get(null)?.map((item) => item.id)).toEqual(['n_root']);
    expect(index.get('n_root')?.map((item) => item.id)).toEqual(['n_a', 'n_b']);
    expect(index.get('n_a')?.map((item) => item.id)).toEqual(['n_a1', 'n_a2']);
    expect(index.get('n_b')).toBeUndefined();
  });

  it('边路径是合法 SVG 三次贝塞尔；端点落在父节点右缘与子节点左缘', () => {
    const layout = layoutMindmap(sampleTree());
    const root = layout.nodes.find((item) => item.node.id === 'n_root')!;
    const a = layout.nodes.find((item) => item.node.id === 'n_a')!;
    const edge = layout.edges.find((item) => item.id === 'n_root->n_a')!;
    expect(edge).toBeDefined();
    expect(edge.fromX).toBe(root.x + root.width);
    expect(edge.fromY).toBe(root.y + root.height / 2);
    expect(edge.toX).toBe(a.x);
    expect(edge.toY).toBe(a.y + a.height / 2);
    for (const line of layout.edges) {
      expect(edgePath(line)).toMatch(/^M [\d.]+ [\d.]+ C [\d.]+ [\d.]+, [\d.]+ [\d.]+, [\d.]+ [\d.]+$/);
    }
  });

  it('布局参数可覆盖（沿用 v3 默认值 148 / 38 / 42 / 14）', () => {
    expect(DEFAULT_LAYOUT).toMatchObject({ nodeWidth: 148, nodeHeight: 38, hGap: 42, vGap: 14 });
    const layout = layoutMindmap(sampleTree(), { nodeWidth: 100, nodeHeight: 20, hGap: 10 });
    expect(layout.nodes.every((item) => item.width === 100 && item.height === 20)).toBe(true);
    const root = layout.nodes.find((item) => item.node.id === 'n_root')!;
    const a = layout.nodes.find((item) => item.node.id === 'n_a')!;
    expect(a.x - root.x).toBe(100 + 10);
  });
});

// ---------------------------------------------------------------------------
// v8：导图内联叶子卡（leafSlots）
// ---------------------------------------------------------------------------

function allLeafSlots(layout: ReturnType<typeof layoutMindmap>): LeafSlot[] {
  return [...(layout.leafSlots?.values() ?? [])].flat();
}

describe('导图内联叶子卡（v8）', () => {
  it('叶子常量：196 × 96，间距 10；不传 cardCounts 时几何与 v7 完全一致', () => {
    expect(LEAF_WIDTH).toBe(196);
    expect(LEAF_HEIGHT).toBe(96);
    expect(LEAF_GAP).toBe(10);
    expect(DEFAULT_LAYOUT).toMatchObject({ leafWidth: LEAF_WIDTH, leafHeight: LEAF_HEIGHT, leafGap: LEAF_GAP });
    // 空视图连 leafSlots 都不需要（保持 v7 的精确形状）
    expect(EMPTY_LAYOUT.leafSlots).toBeUndefined();

    const plain = layoutMindmap(sampleTree());
    const emptyCounts = layoutMindmap(sampleTree(), { cardCounts: {} });
    expect(emptyCounts.nodes).toEqual(plain.nodes);
    expect(emptyCounts.edges).toEqual(plain.edges);
    expect(emptyCounts.width).toBe(plain.width);
    expect(emptyCounts.height).toBe(plain.height);
    expect(plain.leafSlots?.size).toBe(0);
    expect(emptyCounts.leafSlots?.size).toBe(0);
  });

  it('cardCounts 按分支输出叶子槽位：贴右一列、纵向堆叠、计入画布包围盒', () => {
    const tree = sampleTree();
    const layout = layoutMindmap(tree, { cardCounts: { n_root: 2, n_a: 1 } });
    expect(layout.leafSlots?.get('n_root')).toHaveLength(2);
    expect(layout.leafSlots?.get('n_a')).toHaveLength(1);
    expect(layout.leafSlots?.get('n_b')).toBeUndefined();

    const root = layout.nodes.find((item) => item.node.id === 'n_root')!;
    const a = layout.nodes.find((item) => item.node.id === 'n_a')!;
    const rootSlots = layout.leafSlots!.get('n_root')!;
    // 叶子贴在分支节点右侧的下一列（与子分支同列）
    expect(rootSlots[0].x).toBe(root.x + root.width + DEFAULT_LAYOUT.hGap);
    expect(rootSlots[0].x).toBe(a.x);
    expect(rootSlots.every((slot) => slot.width === LEAF_WIDTH && slot.height === LEAF_HEIGHT)).toBe(true);
    expect(rootSlots[1].y).toBe(rootSlots[0].y + LEAF_HEIGHT + LEAF_GAP);
    // 卡片行排在子分支行之前：最后一张卡在 A 子树上方
    expect(rootSlots[1].y + LEAF_HEIGHT).toBeLessThanOrEqual(a.y);

    // 每条叶子边：分支右缘 → 叶子左缘中点
    const leafEdges = layout.edges.filter((edge) => edge.id.includes('->leaf:'));
    expect(leafEdges).toHaveLength(3);
    const firstEdge = layout.edges.find((edge) => edge.id === 'n_root->leaf:0')!;
    expect(firstEdge).toMatchObject({
      fromX: root.x + root.width,
      fromY: root.y + root.height / 2,
      toX: rootSlots[0].x,
      toY: rootSlots[0].y + LEAF_HEIGHT / 2,
    });
    expect(edgePath(firstEdge)).toMatch(/^M [\d.]+ [\d.]+ C /);

    // 画布包围盒要把最右一列叶子算进去，否则最右卡被裁掉
    const slots = allLeafSlots(layout);
    const maxX = Math.max(...slots.map((slot) => slot.x + slot.width));
    const maxY = Math.max(...slots.map((slot) => slot.y + slot.height));
    expect(layout.width).toBe(maxX + DEFAULT_LAYOUT.paddingX);
    expect(layout.height).toBe(
      Math.max(...layout.nodes.map((node) => node.y + node.height), maxY) + DEFAULT_LAYOUT.paddingY,
    );
  });

  it('叶子槽位与节点 / 彼此不重叠：同父按遍历顺序纵向排开，不同父子树整体错开', () => {
    const layout = layoutMindmap(sampleTree(), {
      cardCounts: new Map([
        ['n_root', 2],
        ['n_a', 2],
        ['n_a1', 1],
        ['n_b', 1],
      ]),
    });
    expect(allLeafSlots(layout)).toHaveLength(6);

    /** 实际矩形：节点只占 nodeHeight（LayoutNode.height 是子树高度，不是视觉高度）。 */
    const rects = [
      ...layout.nodes.map((item) => ({ x: item.x, y: item.y, width: item.width, height: item.height })),
      ...allLeafSlots(layout),
    ];
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i];
        const b = rects[j];
        const overlapX = a.x < b.x + b.width && b.x < a.x + a.width;
        const overlapY = a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlapX && overlapY).toBe(false);
      }
    }
    // 同一分支的叶子槽位严格递增、不重叠
    for (const slots of layout.leafSlots!.values()) {
      for (let index = 1; index < slots.length; index += 1) {
        expect(slots[index].y).toBeGreaterThanOrEqual(slots[index - 1].y + slots[index - 1].height);
      }
    }
  });

  it('leafCount / hasChildren：挂了卡片的分支即使没有子分支也可折叠', () => {
    const tree = sampleTree();
    const layout = layoutMindmap(tree, { cardCounts: { n_a1: 2, n_a: 1 } });
    const a1 = layout.nodes.find((item) => item.node.id === 'n_a1')!;
    const a = layout.nodes.find((item) => item.node.id === 'n_a')!;
    expect(a1.leafCount).toBe(2);
    expect(a1.hasChildren).toBe(true); // 只有卡片也算有内容
    expect(a.leafCount).toBe(1);

    const collapsedA1 = layoutMindmap(
      tree.map((item) => (item.id === 'n_a1' ? { ...item, isCollapsed: true } : item)),
      { cardCounts: { n_a1: 2 } },
    );
    expect(collapsedA1.leafSlots?.get('n_a1')).toBeUndefined();
    expect(collapsedA1.edges.some((edge) => edge.id === 'n_a1->leaf:0')).toBe(false);
    const collapsedA1Node = collapsedA1.nodes.find((item) => item.node.id === 'n_a1')!;
    expect(collapsedA1Node.leafCount).toBe(2); // 角标仍显示卡片数
    expect(collapsedA1Node.hasChildren).toBe(true);
    expect(isCollapsedWithChildren(collapsedA1Node, tree, { n_a1: 2 })).toBe(true);
    // 不传 cardCounts 的旧调用口径：没有子分支就不算可折叠
    expect(isCollapsedWithChildren(collapsedA1Node, tree)).toBe(false);
  });

  it('折叠节点连同叶子卡一起隐藏，布局重新收缩', () => {
    const tree = sampleTree();
    const expanded = layoutMindmap(tree, { cardCounts: { n_a: 3, n_root: 1 } });
    const collapsed = layoutMindmap(
      tree.map((item) => (item.id === 'n_a' ? { ...item, isCollapsed: true } : item)),
      { cardCounts: { n_a: 3, n_root: 1 } },
    );
    expect(expanded.leafSlots?.get('n_a')).toHaveLength(3);
    expect(collapsed.leafSlots?.get('n_a')).toBeUndefined();
    // root 的叶子还在，A 的 3 张卡不再占位
    expect(collapsed.leafSlots?.get('n_root')).toHaveLength(1);
    expect(collapsed.height).toBeLessThan(expanded.height);
    // 折叠 A：A 的子分支 A1 / A2 与它自己的叶子卡一起隐藏，只剩根 / A / B
    expect(collapsed.nodes).toHaveLength(3);
    expect(isCollapsedWithChildren(
      collapsed.nodes.find((item) => item.node.id === 'n_a')!,
      tree,
      { n_a: 3 },
    )).toBe(true);
  });

  it('卡片数容错：负数 / NaN / 小数 / 非数字都收敛成安全整数', () => {
    const sanitized = layoutMindmap(sampleTree(), {
      cardCounts: {
        n_a: -3,
        n_b: Number.NaN,
        n_a1: 2.9,
        n_a2: '2' as unknown as number,
      },
    });
    expect(sanitized.leafSlots?.get('n_a')).toBeUndefined();
    expect(sanitized.leafSlots?.get('n_b')).toBeUndefined();
    expect(sanitized.leafSlots?.get('n_a2')).toBeUndefined();
    expect(sanitized.leafSlots?.get('n_a1')).toHaveLength(2);
    expect(sanitized.nodes.find((item) => item.node.id === 'n_a1')?.leafCount).toBe(2);
    expect(sanitized.nodes.find((item) => item.node.id === 'n_a')?.leafCount).toBe(0);
  });
});