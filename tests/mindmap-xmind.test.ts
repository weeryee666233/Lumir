/**
 * XMind 风格导图布局、节点配色、拖拽重组与迁移不变量单测。
 */
import { describe, expect, it } from 'vitest';
import { checkInvariants } from '@/domain/invariants';
import { edgePath, edgePathForStyle, layoutMindmap, measureXmindNode, type LayoutNode } from '@/domain/layout';
import { normalizeDb } from '@/domain/migrate';
import {
  addSiblingViewNode,
  addViewNode,
  applyNodeStyleToSiblings,
  createLibrary,
  createView,
  duplicateViewNodeSubtree,
  emptyDb,
  moveViewNode,
  reorderViewNode,
  resetAllViewNodeStyles,
  resetMindmapFreePositions,
  resetViewNodeStyle,
  setAllViewNodesCollapsed,
  setMindmapLayout,
  setMindmapStyle,
  setViewNodeColor,
  setViewNodeFreePosition,
  updateViewNodeStyle,
} from '@/domain/ops';
import { orderSequence } from '@/domain/order';
import { selectViewNodes } from '@/domain/selectors';
import {
  resolveCanvasSurface,
  resolveNodeSurfaceClass,
} from '@/components/views/MindMapStylePanel';
import {
  DEFAULT_MINDMAP_STYLE,
  NODE_COLORS,
  NODE_SHAPES,
  mindmapLayoutOf,
  mindmapStyleOf,
  type CrystalDb,
  type ViewNodeItem,
} from '@/domain/types';

const ORDERS = orderSequence(20);

function mkNode(
  id: string,
  parentItemId: string | null,
  title: string,
  orderIndex: number,
  extra: Partial<ViewNodeItem> = {},
): ViewNodeItem {
  return {
    id,
    viewId: 'view_xm',
    itemKind: 'node',
    parentItemId,
    title,
    isCollapsed: false,
    sortOrder: ORDERS[orderIndex]!,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

function expectNoRectOverlap(nodes: readonly LayoutNode[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i]!;
      const b = nodes[j]!;
      const overlapX = a.x < b.x + b.width && b.x < a.x + a.width;
      const overlapY = a.y < b.y + b.height && b.y < a.y + a.height;
      expect(overlapX && overlapY).toBe(false);
    }
  }
}

function sampleBalancedTree(): ViewNodeItem[] {
  return [
    mkNode('root', null, '计算机系统核心知识地图', 0),
    mkNode('b1', 'root', '操作系统', 1),
    mkNode('b2', 'root', '计算机网络', 2),
    mkNode('b3', 'root', '体系结构', 3),
    mkNode('b4', 'root', '编译原理', 4),
    mkNode('b1_1', 'b1', '进程与线程调度', 5),
    mkNode('b1_2', 'b1', '虚拟内存分页', 6),
    mkNode('b3_1', 'b3', '缓存一致性协议 MESI', 7),
  ];
}

function mindmapFixture() {
  const lib = createLibrary(emptyDb(), { title: '学习库', id: 'lib_study', icon: '📚' });
  const created = createView(lib.db, {
    libraryId: lib.library.id,
    title: '系统架构导图',
    viewType: 'mindmap',
    id: 'view_study_map',
  });
  const root = selectViewNodes(created.db, created.view.id).find((n) => n.parentItemId === null)!;
  const a = addViewNode(created.db, { viewId: created.view.id, parentItemId: root.id, title: 'A' });
  const b = addViewNode(a.db, { viewId: created.view.id, parentItemId: root.id, title: 'B' });
  const c = addViewNode(b.db, { viewId: created.view.id, parentItemId: root.id, title: 'C' });
  const a1 = addViewNode(c.db, { viewId: created.view.id, parentItemId: a.node!.id, title: 'A1' });
  return {
    db: a1.db,
    viewId: created.view.id,
    root,
    a: a.node!,
    b: b.node!,
    c: c.node!,
    a1: a1.node!,
  };
}

describe('XMind 三态布局引擎', () => {
  it('mindmap 左右平衡模式：一级分支分布左右两侧，卡片只作附件计数不生成树枝槽位', () => {
    const layout = layoutMindmap(sampleBalancedTree(), {
      mode: 'mindmap',
      cardCounts: { b1: 3, b3: 2, b1_1: 1 },
    });
    expect(layout.nodes).toHaveLength(8);
    expect(layout.edges).toHaveLength(7);
    expect(layout.leafSlots).toBeUndefined();
    expectNoRectOverlap(layout.nodes);

    const root = layout.nodes.find((n) => n.node.id === 'root')!;
    const b1 = layout.nodes.find((n) => n.node.id === 'b1')!;
    const b2 = layout.nodes.find((n) => n.node.id === 'b2')!;
    const b3 = layout.nodes.find((n) => n.node.id === 'b3')!;
    const b4 = layout.nodes.find((n) => n.node.id === 'b4')!;
    const b3_1 = layout.nodes.find((n) => n.node.id === 'b3_1')!;

    expect(root.side).toBe('center');
    expect(b1.side).toBe('right');
    expect(b2.side).toBe('right');
    expect(b3.side).toBe('left');
    expect(b4.side).toBe('left');
    expect(b1.x).toBeGreaterThan(root.x + root.width);
    expect(b3.x + b3.width).toBeLessThan(root.x);
    // 左子树继续向左展开
    expect(b3_1.side).toBe('left');
    expect(b3_1.x + b3_1.width).toBeLessThan(b3.x);
    // 附件计数保留，但无子分支的节点 hasChildren 为 false（折叠只作用于子分支）
    expect(b1.leafCount).toBe(3);
    expect(b1.hasChildren).toBe(true);
    const b1_1 = layout.nodes.find((n) => n.node.id === 'b1_1')!;
    expect(b1_1.leafCount).toBe(1);
    expect(b1_1.hasChildren).toBe(false);
  });

  it('logic 逻辑图模式：全部向右展开且不重叠，折叠节点输出隐藏后代计数', () => {
    const collapsed = sampleBalancedTree().map((n) =>
      n.id === 'b1' ? { ...n, isCollapsed: true } : n,
    );
    const layout = layoutMindmap(collapsed, { mode: 'logic', cardCounts: { b1: 4 } });
    expect(layout.nodes).toHaveLength(6); // 隐藏了 b1_1, b1_2
    expectNoRectOverlap(layout.nodes);
    const root = layout.nodes.find((n) => n.node.id === 'root')!;
    const b1 = layout.nodes.find((n) => n.node.id === 'b1')!;
    expect(b1.hiddenDescendantCount).toBe(2);
    expect(b1.leafCount).toBe(4);
    expect(layout.nodes.filter((n) => n.depth > 0).every((n) => n.x > root.x + root.width)).toBe(true);
  });

  it('org 组织结构图模式：自顶向下垂直展开，连线为垂直贝塞尔曲线', () => {
    const layout = layoutMindmap(sampleBalancedTree(), { mode: 'org' });
    expect(layout.nodes).toHaveLength(8);
    expectNoRectOverlap(layout.nodes);
    const root = layout.nodes.find((n) => n.node.id === 'root')!;
    const b1 = layout.nodes.find((n) => n.node.id === 'b1')!;
    const b1_1 = layout.nodes.find((n) => n.node.id === 'b1_1')!;
    expect(b1.y).toBeGreaterThan(root.y + root.height);
    expect(b1_1.y).toBeGreaterThan(b1.y + b1.height);
    expect(layout.edges.every((edge) => edge.orientation === 'vertical')).toBe(true);
    for (const edge of layout.edges) {
      expect(edgePath(edge)).toMatch(/^M [\d.]+ [\d.]+ C /);
    }
  });

  it('动态尺寸测量随层级高度递减，并随标题与附件徽标自适应加宽', () => {
    const d0 = measureXmindNode('主题', 0, 0);
    const d1 = measureXmindNode('主题', 1, 0);
    const d2 = measureXmindNode('主题', 2, 0);
    expect(d0.height).toBeGreaterThan(d1.height);
    expect(d1.height).toBeGreaterThan(d2.height);

    const noCard = measureXmindNode('操作系统调度器', 1, 0);
    const withCards = measureXmindNode('操作系统调度器', 1, 5);
    expect(withCards.width).toBeGreaterThan(noCard.width);
  });
});

describe('XMind 节点领域操作与不变量', () => {
  it('addSiblingViewNode 支持紧贴当前节点之后 / 之前插入（对照 Enter / Shift+Enter）', () => {
    const fx = mindmapFixture();
    const afterA = addSiblingViewNode(fx.db, fx.a.id, 'A之后', 'after');
    expect(afterA.node).toBeTruthy();
    const orderAfter = selectViewNodes(afterA.db, fx.viewId)
      .filter((n) => n.parentItemId === fx.root.id)
      .map((n) => n.title);
    expect(orderAfter).toEqual(['A', 'A之后', 'B', 'C']);

    const beforeA = addSiblingViewNode(afterA.db, fx.a.id, 'A之前', 'before');
    const orderBefore = selectViewNodes(beforeA.db, fx.viewId)
      .filter((n) => n.parentItemId === fx.root.id)
      .map((n) => n.title);
    expect(orderBefore).toEqual(['A之前', 'A', 'A之后', 'B', 'C']);
    expect(checkInvariants(beforeA.db)).toEqual([]);
  });

  it('setViewNodeColor 设置与清除节点配色，非法色 no-op，normalizeDb 保留合法色', () => {
    const fx = mindmapFixture();
    let db = setViewNodeColor(fx.db, fx.a.id, 'amber');
    expect(selectViewNodes(db, fx.viewId).find((n) => n.id === fx.a.id)?.color).toBe('amber');
    expect(checkInvariants(db)).toEqual([]);

    // 迁移保留
    const loaded = normalizeDb(JSON.parse(JSON.stringify(db)) as CrystalDb);
    expect(selectViewNodes(loaded, fx.viewId).find((n) => n.id === fx.a.id)?.color).toBe('amber');
    expect(checkInvariants(loaded)).toEqual([]);

    // 清除颜色
    db = setViewNodeColor(db, fx.a.id, null);
    expect(selectViewNodes(db, fx.viewId).find((n) => n.id === fx.a.id)?.color).toBeUndefined();
    expect(checkInvariants(db)).toEqual([]);
  });

  it('moveViewNode 重组父子与排序：防成环、不可移根、支持插队与跨父移动', () => {
    const fx = mindmapFixture();
    // 不可把 A 移到自己的子节点 A1 下（防成环）
    expect(moveViewNode(fx.db, fx.a.id, fx.a1.id)).toBe(fx.db);
    // 不可移动根节点
    expect(moveViewNode(fx.db, fx.root.id, fx.a.id)).toBe(fx.db);

    // 把 C 移到 A 下作为 A1 的前一个兄弟
    let db = moveViewNode(fx.db, fx.c.id, fx.a.id, fx.a1.id);
    const aChildren = selectViewNodes(db, fx.viewId)
      .filter((n) => n.parentItemId === fx.a.id)
      .map((n) => n.title);
    expect(aChildren).toEqual(['C', 'A1']);
    expect(checkInvariants(db)).toEqual([]);

    // 同级调序 Alt+↑ / Alt+↓
    db = reorderViewNode(db, fx.a1.id, 'up');
    const swapped = selectViewNodes(db, fx.viewId)
      .filter((n) => n.parentItemId === fx.a.id)
      .map((n) => n.title);
    expect(swapped).toEqual(['A1', 'C']);
    expect(checkInvariants(db)).toEqual([]);
  });

  it('setMindmapLayout 与 setAllViewNodesCollapsed 正常工作且通过不变量和迁移', () => {
    const fx = mindmapFixture();
    let db = setMindmapLayout(fx.db, fx.viewId, 'org');
    expect(mindmapLayoutOf(db.views.find((v) => v.id === fx.viewId)!)).toBe('org');
    expect(checkInvariants(db)).toEqual([]);

    const migrated = normalizeDb(JSON.parse(JSON.stringify(db)) as CrystalDb);
    expect(mindmapLayoutOf(migrated.views.find((v) => v.id === fx.viewId)!)).toBe('org');
    expect(checkInvariants(migrated)).toEqual([]);

    // 一键折叠：只折叠有子节点的非根分支（A），根保持展开
    db = setAllViewNodesCollapsed(db, fx.viewId, true);
    const afterCollapse = selectViewNodes(db, fx.viewId);
    expect(afterCollapse.find((n) => n.id === fx.root.id)?.isCollapsed).toBe(false);
    expect(afterCollapse.find((n) => n.id === fx.a.id)?.isCollapsed).toBe(true);
    expect(afterCollapse.find((n) => n.id === fx.b.id)?.isCollapsed).toBe(false);

    // 一键展开
    db = setAllViewNodesCollapsed(db, fx.viewId, false);
    expect(selectViewNodes(db, fx.viewId).find((n) => n.id === fx.a.id)?.isCollapsed).toBe(false);
  });

  it('节点完整样式（形状/字号/粗斜删除线/标记）更新、同步同级、重置与迁移保留', () => {
    const fx = mindmapFixture();
    let db = updateViewNodeStyle(fx.db, fx.a.id, {
      color: 'emerald',
      shape: 'pill',
      fontSize: 'lg',
      bold: true,
      italic: true,
      strike: true,
      marker: 'star',
    });
    const styledA = selectViewNodes(db, fx.viewId).find((n) => n.id === fx.a.id)!;
    expect(styledA).toMatchObject({
      color: 'emerald',
      shape: 'pill',
      fontSize: 'lg',
      bold: true,
      italic: true,
      strike: true,
      marker: 'star',
    });
    expect(checkInvariants(db)).toEqual([]);

    // 应用于同级（同步视觉样式给 B/C，不复制个体 marker）
    db = applyNodeStyleToSiblings(db, fx.a.id);
    const styledB = selectViewNodes(db, fx.viewId).find((n) => n.id === fx.b.id)!;
    expect(styledB).toMatchObject({
      color: 'emerald',
      shape: 'pill',
      fontSize: 'lg',
      bold: true,
      italic: true,
      strike: true,
    });
    expect(styledB.marker).toBeUndefined();
    expect(checkInvariants(db)).toEqual([]);

    // 迁移保留全部样式字段
    const migrated = normalizeDb(JSON.parse(JSON.stringify(db)) as CrystalDb);
    expect(selectViewNodes(migrated, fx.viewId).find((n) => n.id === fx.a.id)).toMatchObject({
      color: 'emerald',
      shape: 'pill',
      fontSize: 'lg',
      bold: true,
      italic: true,
      strike: true,
      marker: 'star',
    });
    expect(checkInvariants(migrated)).toEqual([]);

    // 重置样式
    db = resetViewNodeStyle(db, fx.a.id);
    const resetA = selectViewNodes(db, fx.viewId).find((n) => n.id === fx.a.id)!;
    expect(resetA.color).toBeUndefined();
    expect(resetA.shape).toBeUndefined();
    expect(resetA.fontSize).toBeUndefined();
    expect(resetA.bold).toBeUndefined();
    expect(resetA.marker).toBeUndefined();
    expect(checkInvariants(db)).toEqual([]);
  });

  it('setMindmapStyle 画布全局样式、主题与全局节点样式、连线路径风格与布局密度缩放', () => {
    const fx = mindmapFixture();
    const db = setMindmapStyle(fx.db, fx.viewId, {
      theme: 'midnight',
      lineStyle: 'tapered',
      lineWidth: 'bold',
      bgPattern: 'grid',
      bgColor: 'night',
      density: 'relaxed',
      nodeShape: 'pill',
      fontSize: 'lg',
      fontFamily: 'serif',
      rainbowBranches: true,
      freeBranchLayout: true,
      autoNumbering: true,
    });
    const style = mindmapStyleOf(db.views.find((v) => v.id === fx.viewId)!);
    expect(style).toEqual({
      theme: 'midnight',
      lineStyle: 'tapered',
      lineWidth: 'bold',
      bgPattern: 'grid',
      bgColor: 'night',
      density: 'relaxed',
      nodeShape: 'pill',
      fontSize: 'lg',
      fontFamily: 'serif',
      rainbowBranches: true,
      freeBranchLayout: true,
      autoNumbering: true,
    });
    expect(checkInvariants(db)).toEqual([]);

    const migrated = normalizeDb(JSON.parse(JSON.stringify(db)) as CrystalDb);
    expect(mindmapStyleOf(migrated.views.find((v) => v.id === fx.viewId)!)).toEqual(style);
    expect(checkInvariants(migrated)).toEqual([]);

    // 密度缩放影响画布包围盒，且 4 种连线风格 + 线宽都能生成合法 SVG 路径
    const compact = layoutMindmap(sampleBalancedTree(), { mode: 'mindmap', density: 'compact' });
    const relaxed = layoutMindmap(sampleBalancedTree(), { mode: 'mindmap', density: 'relaxed' });
    expect(relaxed.width).toBeGreaterThan(compact.width);
    expect(relaxed.height).toBeGreaterThan(compact.height);

    const edge = compact.edges[0]!;
    expect(edgePathForStyle(edge, 'curve', 'normal')).toMatchObject({ filled: false });
    expect(edgePathForStyle(edge, 'elbow', 'thin').d).toMatch(/^M /);
    expect(edgePathForStyle(edge, 'straight', 'bold').d).toMatch(/^M .* L /);
    expect(edgePathForStyle(edge, 'tapered', 'bold')).toMatchObject({ filled: true });
    expect(edgePathForStyle(edge, 'tapered', 'bold').d).toMatch(/Z$/);
  });

  it('新增布局结构（左逻辑图 / 树状图 / 时间轴）均无重叠并生成合法连线，自动编号正常生效', () => {
    const tree = sampleBalancedTree();

    const leftLogic = layoutMindmap(tree, { mode: 'logic_left', defaultFontSize: 'lg' });
    expect(leftLogic.nodes).toHaveLength(8);
    expectNoRectOverlap(leftLogic.nodes);
    const leftRoot = leftLogic.nodes.find((n) => n.node.id === 'root')!;
    expect(leftLogic.nodes.filter((n) => n.depth > 0).every((n) => n.x + n.width < leftRoot.x)).toBe(true);

    const treeChart = layoutMindmap(tree, { mode: 'tree', autoNumbering: true });
    expect(treeChart.nodes).toHaveLength(8);
    expectNoRectOverlap(treeChart.nodes);
    expect(treeChart.edges.every((e) => e.orientation === 'tree')).toBe(true);
    for (const edge of treeChart.edges) {
      expect(edgePathForStyle(edge, 'curve').d).toMatch(/^M /);
    }
    expect(treeChart.nodes.find((n) => n.node.id === 'root')?.numbering).toBeUndefined();
    expect(treeChart.nodes.find((n) => n.node.id === 'b1')?.numbering).toBe('1');
    expect(treeChart.nodes.find((n) => n.node.id === 'b1_1')?.numbering).toBe('1.1');
    expect(treeChart.nodes.find((n) => n.node.id === 'b1_2')?.numbering).toBe('1.2');
    expect(treeChart.nodes.find((n) => n.node.id === 'b2')?.numbering).toBe('2');

    const timeline = layoutMindmap(tree, { mode: 'timeline' });
    expect(timeline.nodes).toHaveLength(8);
    expectNoRectOverlap(timeline.nodes);
    const spineEdges = timeline.edges.filter((e) => e.depth === 0);
    expect(spineEdges.length).toBe(4);
    expect(spineEdges.every((e) => e.orientation === 'timeline')).toBe(true);
    for (const edge of timeline.edges) {
      expect(edgePathForStyle(edge, 'curve').d).toMatch(/^M /);
    }
  });

  it('分支自由布局：支持自定义偏移与子树联动、跨侧翻转、迁移保留、重排清空与一键重置', () => {
    const fx = mindmapFixture();
    // 根节点不可设置自由偏移
    expect(setViewNodeFreePosition(fx.db, fx.root.id, { x: 40, y: 20 })).toBe(fx.db);

    // 给分支 A 设置自由偏移并锁定到左侧
    let db = setViewNodeFreePosition(fx.db, fx.a.id, { x: 60, y: -45 }, 'left');
    const aNode = selectViewNodes(db, fx.viewId).find((n) => n.id === fx.a.id)!;
    expect(aNode.freeOffset).toEqual({ x: 60, y: -45 });
    expect(aNode.freeSide).toBe('left');
    expect(checkInvariants(db)).toEqual([]);

    // 迁移保留 freeOffset / freeSide
    const migrated = normalizeDb(JSON.parse(JSON.stringify(db)) as CrystalDb);
    const migratedA = selectViewNodes(migrated, fx.viewId).find((n) => n.id === fx.a.id)!;
    expect(migratedA.freeOffset).toEqual({ x: 60, y: -45 });
    expect(migratedA.freeSide).toBe('left');
    expect(checkInvariants(migrated)).toEqual([]);

    // 布局引擎：开启 freeBranchLayout 时 A 与其子节点 A1 一起向左侧展开并生效偏移；关闭时忽略偏移
    const nodesAfter = selectViewNodes(db, fx.viewId);
    const freeLayout = layoutMindmap(nodesAfter, { mode: 'mindmap', freeBranchLayout: true });
    const autoLayout = layoutMindmap(nodesAfter, { mode: 'mindmap', freeBranchLayout: false });
    const freeA = freeLayout.nodes.find((n) => n.node.id === fx.a.id)!;
    const freeA1 = freeLayout.nodes.find((n) => n.node.id === fx.a1.id)!;
    const autoA = autoLayout.nodes.find((n) => n.node.id === fx.a.id)!;
    expect(freeA.hasFreeOffset).toBe(true);
    expect(freeA.side).toBe('left');
    expect(freeA1.side).toBe('left');
    expect(autoA.hasFreeOffset).toBeUndefined();
    expect(autoA.side).toBe('right');

    // 复制子树不带原节点的自由偏移
    const dup = duplicateViewNodeSubtree(db, fx.a.id);
    expect(dup.rootNode?.freeOffset).toBeUndefined();
    expect(dup.rootNode?.freeSide).toBeUndefined();

    // 拖放重组到别的父节点后自动清空自由偏移
    const moved = moveViewNode(db, fx.a.id, fx.b.id);
    const movedA = selectViewNodes(moved, fx.viewId).find((n) => n.id === fx.a.id)!;
    expect(movedA.freeOffset).toBeUndefined();
    expect(movedA.freeSide).toBeUndefined();
    expect(checkInvariants(moved)).toEqual([]);

    // 一键重置全部分支自由位置
    db = resetMindmapFreePositions(db, fx.viewId);
    expect(selectViewNodes(db, fx.viewId).every((n) => !n.freeOffset && !n.freeSide)).toBe(true);
    expect(checkInvariants(db)).toEqual([]);
  });

  it('resetAllViewNodeStyles 统一清除全部节点的视觉覆盖，同时保留语义 marker', () => {
    const fx = mindmapFixture();
    let db = updateViewNodeStyle(fx.db, fx.a.id, {
      color: 'rose',
      shape: 'rect',
      fontSize: 'lg',
      bold: true,
      marker: 'p1',
    });
    db = updateViewNodeStyle(db, fx.b.id, { color: 'emerald', italic: true });

    db = resetAllViewNodeStyles(db, fx.viewId);
    const aAfter = selectViewNodes(db, fx.viewId).find((n) => n.id === fx.a.id)!;
    const bAfter = selectViewNodes(db, fx.viewId).find((n) => n.id === fx.b.id)!;
    expect(aAfter.color).toBeUndefined();
    expect(aAfter.shape).toBeUndefined();
    expect(aAfter.fontSize).toBeUndefined();
    expect(aAfter.bold).toBeUndefined();
    expect(aAfter.marker).toBe('p1');
    expect(bAfter.color).toBeUndefined();
    expect(bAfter.italic).toBeUndefined();
    expect(checkInvariants(db)).toEqual([]);
  });

  it('duplicateViewNodeSubtree 完整克隆节点及其子树，支持同级复制与跨父粘贴', () => {
    const fx = mindmapFixture();
    // 原地复制 A（包含子节点 A1），应插在 A 与 B 之间
    const dup = duplicateViewNodeSubtree(fx.db, fx.a.id);
    expect(dup.rootNode).toBeTruthy();
    const rootChildren = selectViewNodes(dup.db, fx.viewId)
      .filter((n) => n.parentItemId === fx.root.id)
      .map((n) => n.title);
    expect(rootChildren).toEqual(['A', 'A', 'B', 'C']);
    const clonedChildren = selectViewNodes(dup.db, fx.viewId)
      .filter((n) => n.parentItemId === dup.rootNode!.id)
      .map((n) => n.title);
    expect(clonedChildren).toEqual(['A1']);
    expect(checkInvariants(dup.db)).toEqual([]);

    // 粘贴 A 子树到 C 下面
    const pasted = duplicateViewNodeSubtree(dup.db, fx.a.id, fx.c.id);
    expect(pasted.rootNode?.parentItemId).toBe(fx.c.id);
    expect(checkInvariants(pasted.db)).toEqual([]);
  });

  it('导图节点配色与画布在全局深色模式及暗黑画布下保持高对比、不依赖受反转的语义色 token', () => {
    const darkDefault = resolveCanvasSurface(DEFAULT_MINDMAP_STYLE, true);
    expect(darkDefault.isDark).toBe(true);
    expect(darkDefault.bgHex).toBe('#12151A');

    const explicitLight = resolveCanvasSurface({ ...DEFAULT_MINDMAP_STYLE, bgColor: 'white' }, true);
    expect(explicitLight.isDark).toBe(false);

    // 全部 5 种节点颜色 × 全部形状 × 深浅画布 × 中心/子节点，绝不出现会被 :root[data-theme=dark] 反转致不可见的 amber-50/100/950 或 rose-50/100/950
    const forbidden = /\b(bg|text)-(amber|rose)-(50|100|950)\b/;
    for (const isDarkCanvas of [false, true]) {
      for (const color of NODE_COLORS) {
        for (const shape of NODE_SHAPES) {
          for (const depth of [0, 1, 2]) {
            const cls = resolveNodeSurfaceClass(
              depth,
              color,
              shape,
              DEFAULT_MINDMAP_STYLE,
              0,
              isDarkCanvas,
            );
            expect(cls).not.toMatch(forbidden);
            expect(cls).toMatch(/text-(white|\[#[0-9A-Fa-f]{6}\])/);
          }
        }
      }
    }
  });
});
