import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb } from '@/domain/migrate';
import {
  createAndMountBoardCard,
  createBoardSection,
  deleteBoardSection,
  moveBoardSectionTo,
  setBoardLocked,
  setBoardSectionParent,
  tidyBoardItems,
  updateBoardCardItem,
  updateBoardSection,
} from '@/domain/ops';
import { selectBoardSections } from '@/domain/selectors';
import {
  BOARD_CARD_DEFAULT_WIDTH,
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  SECTION_MAX_DEPTH,
  boardCardDisplayModeOf,
  boardCardWidthOf,
  isBoardLocked,
  isViewCardItem,
  isViewSectionItem,
  type CrystalDb,
  type ViewCardItem,
  type ViewSectionItem,
} from '@/domain/types';

const NOW = new Date('2026-12-08T10:00:00');

function seedBoard(): { db: CrystalDb; boardId: string } {
  const db = normalizeDb(buildSeedDb(NOW));
  const board = db.views.find((v) => v.viewType === 'board')!;
  return { db, boardId: board.id };
}

function findSection(db: CrystalDb, id: string): ViewSectionItem {
  const item = db.viewItems.find((entry) => entry.id === id);
  if (!item || !isViewSectionItem(item)) throw new Error(`Section not found: ${id}`);
  return item;
}

function findCardItem(db: CrystalDb, id: string): ViewCardItem {
  const item = db.viewItems.find((entry) => entry.id === id);
  if (!item || !isViewCardItem(item)) throw new Error(`Card item not found: ${id}`);
  return item;
}

describe('白板 Heptabase 升级：Section 多层嵌套', () => {
  it('支持最多 4 层 Section 嵌套，超出深度与成环被拦截', () => {
    let { db, boardId } = seedBoard();
    const s1 = createBoardSection(db, { viewId: boardId, title: 'L1', x: 100, y: 100 });
    db = s1.db;
    const s2 = createBoardSection(db, {
      viewId: boardId,
      title: 'L2',
      x: 120,
      y: 150,
      parentItemId: s1.section!.id,
    });
    db = s2.db;
    const s3 = createBoardSection(db, {
      viewId: boardId,
      title: 'L3',
      x: 140,
      y: 200,
      parentItemId: s2.section!.id,
    });
    db = s3.db;
    const s4 = createBoardSection(db, {
      viewId: boardId,
      title: 'L4',
      x: 160,
      y: 250,
      parentItemId: s3.section!.id,
    });
    db = s4.db;
    expect(s4.section!.parentItemId).toBe(s3.section!.id);
    expect(checkInvariants(db)).toEqual([]);

    // 第 5 层会被降为顶层（不破坏深度限制）
    const s5 = createBoardSection(db, {
      viewId: boardId,
      title: 'L5',
      x: 180,
      y: 300,
      parentItemId: s4.section!.id,
    });
    expect(s5.section!.parentItemId).toBeUndefined();
    expect(checkInvariants(s5.db)).toEqual([]);

    // 不能把父分区嵌套进自己的后代分区（防成环）
    const cyclicAttempt = setBoardSectionParent(db, s1.section!.id, s3.section!.id);
    expect(cyclicAttempt).toBe(db);

    // 校验 selectBoardSections 按父在前、子在后排布且深度正确
    const groups = selectBoardSections(db, boardId);
    const l1 = groups.find((g) => g.section.id === s1.section!.id)!;
    const l4 = groups.find((g) => g.section.id === s4.section!.id)!;
    expect(l1.depth).toBe(0);
    expect(l4.depth).toBe(SECTION_MAX_DEPTH - 1);
    expect(groups.indexOf(l1)).toBeLessThan(groups.indexOf(l4));
    // 父分区包围盒必须包住所有后代子分区
    expect(l1.bounds.x).toBeLessThanOrEqual(l4.bounds.x);
    expect(l1.bounds.y).toBeLessThanOrEqual(l4.bounds.y);
    expect(l1.bounds.x + l1.bounds.width).toBeGreaterThanOrEqual(l4.bounds.x + l4.bounds.width);
    expect(l1.bounds.y + l1.bounds.height).toBeGreaterThanOrEqual(l4.bounds.y + l4.bounds.height);
  });

  it('拖动父分区时，子分区与其中卡片按同一 delta 同步平移', () => {
    let { db, boardId } = seedBoard();
    const parent = createBoardSection(db, { viewId: boardId, title: '外层', x: 100, y: 100 });
    db = parent.db;
    const child = createBoardSection(db, {
      viewId: boardId,
      title: '内层',
      x: 140,
      y: 160,
      parentItemId: parent.section!.id,
    });
    db = child.db;
    const createdCard = createAndMountBoardCard(db, boardId, {
      x: 160,
      y: 210,
      sectionId: child.section!.id,
      title: '深层卡片',
    });
    db = createdCard.db;

    // 聚合计数：外层分区 totalCardCount 包含内层卡片
    const beforeGroups = selectBoardSections(db, boardId);
    expect(beforeGroups.find((g) => g.section.id === parent.section!.id)!.totalCardCount).toBe(1);

    const moved = moveBoardSectionTo(db, parent.section!.id, 300, 250);
    expect(findSection(moved, parent.section!.id)).toMatchObject({ posX: 300, posY: 250 });
    expect(findSection(moved, child.section!.id)).toMatchObject({ posX: 340, posY: 310 });
    expect(findCardItem(moved, createdCard.item!.id)).toMatchObject({ posX: 360, posY: 360 });
    expect(checkInvariants(moved)).toEqual([]);
  });

  it('删除中间层分区时，其子分区和子卡片自动提升到上一级父分区', () => {
    let { db, boardId } = seedBoard();
    const outer = createBoardSection(db, { viewId: boardId, title: '外层', x: 100, y: 100 });
    db = outer.db;
    const mid = createBoardSection(db, {
      viewId: boardId,
      title: '中层',
      x: 120,
      y: 140,
      parentItemId: outer.section!.id,
    });
    db = mid.db;
    const inner = createBoardSection(db, {
      viewId: boardId,
      title: '内层',
      x: 140,
      y: 180,
      parentItemId: mid.section!.id,
    });
    db = inner.db;
    const midCard = createAndMountBoardCard(db, boardId, {
      x: 150,
      y: 200,
      sectionId: mid.section!.id,
      title: '中层卡片',
    });
    db = midCard.db;

    const deleted = deleteBoardSection(db, mid.section!.id);
    expect(findSection(deleted, inner.section!.id).parentItemId).toBe(outer.section!.id);
    expect(findCardItem(deleted, midCard.item!.id).parentItemId).toBe(outer.section!.id);
    expect(checkInvariants(deleted)).toEqual([]);
  });
});

describe('白板 Heptabase 升级：卡片三态展开/调宽、布局锁定与整理排列', () => {
  it('卡片支持 folded / compact / full 三态切换、自定义宽度收敛与恢复、单卡锁定及持久化往返', () => {
    let { db, boardId } = seedBoard();
    const cardItem = db.viewItems.find((i): i is ViewCardItem => i.viewId === boardId && isViewCardItem(i))!;

    expect(boardCardDisplayModeOf(cardItem)).toBe('compact');
    expect(boardCardWidthOf(cardItem)).toBe(BOARD_CARD_DEFAULT_WIDTH);

    db = updateBoardCardItem(db, cardItem.id, { displayMode: 'full', width: 999, locked: true });
    let updated = findCardItem(db, cardItem.id);
    expect(updated.displayMode).toBe('full');
    expect(updated.width).toBe(BOARD_CARD_MAX_WIDTH);
    expect(updated.locked).toBe(true);
    expect(checkInvariants(db)).toEqual([]);

    // normalizeDb 往返必须保留 displayMode / width / locked
    const normalized = normalizeDb(JSON.parse(JSON.stringify(db)));
    expect(findCardItem(normalized, cardItem.id)).toMatchObject({
      displayMode: 'full',
      width: BOARD_CARD_MAX_WIDTH,
      locked: true,
    });

    // 折叠态 + 最小宽下限 + 解锁
    db = updateBoardCardItem(db, cardItem.id, { displayMode: 'folded', width: 80, locked: false });
    updated = findCardItem(db, cardItem.id);
    expect(updated.displayMode).toBe('folded');
    expect(updated.width).toBe(BOARD_CARD_MIN_WIDTH);
    expect(updated.locked).toBeUndefined();

    // 恢复默认宽度（null）
    db = updateBoardCardItem(db, cardItem.id, { width: null });
    expect(findCardItem(db, cardItem.id).width).toBeUndefined();
    expect(boardCardWidthOf(findCardItem(db, cardItem.id))).toBe(BOARD_CARD_DEFAULT_WIDTH);
    expect(checkInvariants(db)).toEqual([]);
  });

  it('分区锁定与整板锁定支持持久化并满足不变量', () => {
    let { db, boardId } = seedBoard();
    const section = db.viewItems.find((i): i is ViewSectionItem => i.viewId === boardId && isViewSectionItem(i))!;

    db = updateBoardSection(db, section.id, { locked: true });
    db = setBoardLocked(db, boardId, true);
    expect(findSection(db, section.id).locked).toBe(true);
    expect(isBoardLocked(db.views.find((v) => v.id === boardId)!)).toBe(true);
    expect(checkInvariants(db)).toEqual([]);

    const roundTrip = normalizeDb(JSON.parse(JSON.stringify(db)));
    expect(findSection(roundTrip, section.id).locked).toBe(true);
    expect(isBoardLocked(roundTrip.views.find((v) => v.id === boardId)!)).toBe(true);

    db = setBoardLocked(db, boardId, false);
    expect(isBoardLocked(db.views.find((v) => v.id === boardId)!)).toBe(false);
    expect(checkInvariants(db)).toEqual([]);
  });

  it('tidyBoardItems 按网格整齐排列选中的未锁定卡片并尊重已锁定卡片位置', () => {
    let { db, boardId } = seedBoard();
    const c1 = createAndMountBoardCard(db, boardId, { x: 100, y: 100, title: '卡1' });
    db = c1.db;
    const c2 = createAndMountBoardCard(db, boardId, { x: 140, y: 115, title: '卡2' });
    db = c2.db;
    const c3 = createAndMountBoardCard(db, boardId, { x: 800, y: 500, title: '锁定卡' });
    db = c3.db;
    db = updateBoardCardItem(db, c3.item!.id, { locked: true });

    const tidied = tidyBoardItems(db, boardId, [c1.item!.id, c2.item!.id, c3.item!.id], 'grid');
    const p1 = findCardItem(tidied, c1.item!.id);
    const p2 = findCardItem(tidied, c2.item!.id);
    const p3 = findCardItem(tidied, c3.item!.id);
    // 未锁定的两张卡排成同一行且互不重叠
    expect(p1.posY).toBe(p2.posY);
    expect(p2.posX!).toBeGreaterThanOrEqual(p1.posX! + BOARD_CARD_DEFAULT_WIDTH);
    // 锁定的卡片原地不动
    expect(p3.posX).toBe(800);
    expect(p3.posY).toBe(500);
    expect(checkInvariants(tidied)).toEqual([]);
  });
});
