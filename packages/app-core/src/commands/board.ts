/**
 * 白板领域命令切片（Desktop & Mobile 共享，零 React 依赖）。
 */

import {
  organizeBoard as organizeBoardOp,
  type BoardOrganizeMode,
  type BoardOrganizeSummary,
} from '@lumir/core/domain/boardAutoOrganize';
import {
  addBoardEdge as addBoardEdgeOp,
  addBoardTextNode as addBoardTextNodeOp,
  alignBoardItems as alignBoardItemsOp,
  createBoardSection as createBoardSectionOp,
  deleteBoardSection as deleteBoardSectionOp,
  groupBoardItemsIntoSection as groupBoardItemsIntoSectionOp,
  moveBoardItem as moveBoardItemOp,
  moveBoardItemsBatch as moveBoardItemsBatchOp,
  moveBoardItemToSection as moveBoardItemToSectionOp,
  moveBoardSectionTo as moveBoardSectionToOp,
  moveCardToLibrary as moveCardToLibraryOp,
  removeBoardEdge as removeBoardEdgeOp,
  removeBoardTextNode as removeBoardTextNodeOp,
  renameBoardSection as renameBoardSectionOp,
  reverseBoardEdge as reverseBoardEdgeOp,
  setBoardLocked as setBoardLockedOp,
  setBoardSectionParent as setBoardSectionParentOp,
  setViewViewport as setViewViewportOp,
  tidyBoardItems as tidyBoardItemsOp,
  tidyBoardSection as tidyBoardSectionOp,
  unmountViewItem as unmountViewItemOp,
  unmountViewItemsBatch,
  updateBoardCardItem as updateBoardCardItemOp,
  updateBoardEdge as updateBoardEdgeOp,
  updateBoardSection as updateBoardSectionOp,
  updateBoardTextNode as updateBoardTextNodeOp,
  type BoardAlignmentKind,
} from '@lumir/core/domain/ops';
import { selectCard, selectLibrary, selectView } from '@lumir/core/domain/selectors';
import {
  UNCATEGORIZED_LIB_ID,
  type BoardAnchor,
  type BoardEdgeArrow,
  type BoardEdgeStyle,
  type BoardTextNode,
  type DisplayMode,
  type SectionColor,
} from '@lumir/core/domain/types';
import type { DomainCommandHost } from './types';

export function createBoardCommands(host: DomainCommandHost) {
  const unmountViewItem = (itemId: string) => {
    const db = host.getDb();
    const next = unmountViewItemOp(db, itemId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已从当前视图移出（主库原卡保留）', true);
  };

  const unmountViewItems = (itemIds: readonly string[]) => {
    if (itemIds.length === 0) return;
    const db = host.getDb();
    const nextDb = unmountViewItemsBatch(db, itemIds);
    if (nextDb === db) return;
    host.commit(nextDb, true);
    host.clearSelection?.();
    host.onBoardItemsUnmounted?.();
    host.issueToast(`已从视图移出 ${itemIds.length} 张卡片（主库卡片仍保留）`, true);
  };

  const addBoardSection = (
    viewId: string,
    title: string,
    x = 48,
    y = 48,
    parentItemId: string | null = null,
  ): string | null => {
    const result = createBoardSectionOp(host.getDb(), { viewId, title, x, y, parentItemId });
    if (!result.section) {
      host.errorToast('只能在白板里新建分区');
      return null;
    }
    host.commit(result.db, true);
    host.issueToast(
      result.section.parentItemId
        ? `已新建子分区「${result.section.title}」`
        : `已新建分区「${result.section.title}」`,
    );
    return result.section.id;
  };

  const groupBoardItemsIntoSection = (
    viewId: string,
    itemIds: readonly string[],
    options?: {
      title?: string;
      color?: SectionColor;
      cardHeights?: Readonly<Record<string, number>>;
    },
  ): string | null => {
    const db = host.getDb();
    const targetView = selectView(db, viewId);
    const result = groupBoardItemsIntoSectionOp(db, viewId, itemIds, options);
    if (!result.section) return null;
    let nextDb = result.db;
    if (targetView && targetView.libraryId !== UNCATEGORIZED_LIB_ID) {
      const idSet = new Set(itemIds);
      for (const item of db.viewItems) {
        if (item.itemKind !== 'card' || !idSet.has(item.id)) continue;
        const card = selectCard(nextDb, item.cardId);
        if (card && card.libraryId === UNCATEGORIZED_LIB_ID) {
          nextDb = moveCardToLibraryOp(nextDb, card.id, targetView.libraryId);
        }
      }
    }
    host.commit(nextDb, true);
    host.clearSelection?.();
    host.issueToast(`已将 ${itemIds.length} 张卡片成组为分区`, true);
    return result.section.id;
  };

  const tidyBoardSection = (sectionId: string, cardHeights?: Readonly<Record<string, number>>) => {
    const db = host.getDb();
    const next = tidyBoardSectionOp(db, sectionId, cardHeights);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已整齐排列分区内卡片', true);
  };

  const renameBoardSection = (sectionId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    host.commit(renameBoardSectionOp(host.getDb(), sectionId, trimmed), true);
  };

  const setBoardSectionColor = (sectionId: string, color: SectionColor) => {
    host.commit(updateBoardSectionOp(host.getDb(), sectionId, { color }), true);
  };

  const setBoardSectionLocked = (sectionId: string, locked: boolean) => {
    const db = host.getDb();
    const next = updateBoardSectionOp(db, sectionId, { locked });
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(locked ? '已锁定分区位置与尺寸' : '已解锁分区');
  };

  const setBoardSectionCollapsed = (sectionId: string, collapsed: boolean) => {
    const db = host.getDb();
    const next = updateBoardSectionOp(db, sectionId, { collapsed });
    if (next === db) return;
    host.commit(next, true);
  };

  const setBoardSectionParent = (
    sectionId: string,
    parentSectionId: string | null,
    x?: number,
    y?: number,
  ) => {
    const db = host.getDb();
    const next = setBoardSectionParentOp(db, sectionId, parentSectionId, x, y);
    if (next === db) return;
    host.commit(next, true);
    if (parentSectionId) {
      const parent = next.viewItems.find((entry) => entry.id === parentSectionId);
      const parentTitle = parent && parent.itemKind === 'section' ? parent.title : '父分区';
      host.issueToast(`已嵌套进「${parentTitle}」`, true);
    } else {
      host.issueToast('已移出父分区，变为顶层分区', true);
    }
  };

  const updateBoardCardDisplayMode = (itemId: string, displayMode: DisplayMode) => {
    const db = host.getDb();
    const next = updateBoardCardItemOp(db, itemId, { displayMode });
    if (next === db) return;
    host.commit(next, true);
  };

  const resizeBoardCard = (itemId: string, width: number | null) => {
    const db = host.getDb();
    const next = updateBoardCardItemOp(db, itemId, { width });
    if (next === db) return;
    host.commit(next, true);
  };

  const setBoardCardLocked = (itemId: string, locked: boolean) => {
    const db = host.getDb();
    const next = updateBoardCardItemOp(db, itemId, { locked });
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(locked ? '已锁定卡片位置' : '已解锁卡片');
  };

  const setBoardCardColor = (itemId: string, color: SectionColor | null) => {
    const db = host.getDb();
    const next = updateBoardCardItemOp(db, itemId, { cardColor: color });
    if (next === db) return;
    host.commit(next, true);
  };

  const tidyBoardItems = (
    viewId: string,
    itemIds: readonly string[],
    mode: 'grid' | 'row' | 'column' = 'grid',
    cardHeights?: Readonly<Record<string, number>>,
  ) => {
    const db = host.getDb();
    const next = tidyBoardItemsOp(db, viewId, itemIds, mode, cardHeights);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已整齐排列选中卡片', true);
  };

  const organizeBoard = (
    viewId: string,
    mode: BoardOrganizeMode = 'gentle',
    cardHeights?: Readonly<Record<string, number>>,
  ): BoardOrganizeSummary => {
    const db = host.getDb();
    const result = organizeBoardOp(db, viewId, { mode, cardHeights });
    if (!result.summary.changed) {
      host.issueToast('当前白板已经很整齐啦');
      return result.summary;
    }
    host.commit(result.db, true);
    const modeLabel: Record<BoardOrganizeMode, string> = {
      gentle: '轻度规整',
      flow: '连线脉络',
      grid: '海报方阵',
      cluster: '智能归类',
    };
    const parts: string[] = [];
    if (result.summary.createdSections > 0) {
      parts.push(`新建 ${result.summary.createdSections} 个分区`);
    }
    if (result.summary.movedSections > 0) {
      parts.push(`整理 ${result.summary.movedSections} 个分区`);
    }
    if (result.summary.movedCards > 0) {
      parts.push(`重排 ${result.summary.movedCards} 张卡片`);
    }
    const detail = parts.length > 0 ? `（${parts.join('、')}）` : '';
    host.issueToast(`已完成「${modeLabel[mode]}」${detail}`, true);
    return result.summary;
  };

  const setBoardLocked = (viewId: string, locked: boolean) => {
    const db = host.getDb();
    const next = setBoardLockedOp(db, viewId, locked);
    if (next === db) return;
    host.commit(next, false);
    host.issueToast(locked ? '已锁定白板布局（只读防误拖）' : '已解锁白板布局');
  };

  const moveBoardSection = (sectionId: string, x: number, y: number) => {
    host.commit(moveBoardSectionToOp(host.getDb(), sectionId, x, y), false);
  };

  const resizeBoardSection = (sectionId: string, width: number, height: number) => {
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;
    host.commit(updateBoardSectionOp(host.getDb(), sectionId, { width, height }), true);
  };

  const deleteBoardSection = (sectionId: string) => {
    const db = host.getDb();
    const next = deleteBoardSectionOp(db, sectionId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已删除分区，卡片保留在白板上', true);
  };

  const moveBoardItemToSection = (
    itemId: string,
    sectionId: string | null,
    x?: number,
    y?: number,
  ) => {
    const db = host.getDb();
    const item = db.viewItems.find((entry) => entry.id === itemId);
    const targetView = item ? selectView(db, item.viewId) : undefined;
    const card = item && item.itemKind === 'card' ? selectCard(db, item.cardId) : undefined;
    if (!item || !targetView || !card) return;
    let nextDb = moveBoardItemToSectionOp(db, itemId, sectionId, x, y);
    const section = sectionId ? db.viewItems.find((entry) => entry.id === sectionId) : undefined;
    const autoFiled =
      Boolean(sectionId) &&
      card.libraryId === UNCATEGORIZED_LIB_ID &&
      targetView.libraryId !== UNCATEGORIZED_LIB_ID;
    if (autoFiled) nextDb = moveCardToLibraryOp(nextDb, card.id, targetView.libraryId);
    if (nextDb === db) return;
    host.commit(nextDb, true);
    const library = selectLibrary(nextDb, targetView.libraryId);
    if (autoFiled) {
      host.issueToast(
        `已放入分区并自动归入「${library?.icon ?? ''}${library?.title ?? targetView.title}」`,
        true,
      );
    } else if (sectionId && section && section.itemKind === 'section') {
      host.issueToast(`已归入分区「${section.title}」`, true);
    } else {
      host.issueToast('已移出分区（卡片保留在白板）', true);
    }
  };

  const addBoardEdge = (
    viewId: string,
    fromItemId: string,
    toItemId: string,
    anchors?: { fromAnchor?: BoardAnchor; toAnchor?: BoardAnchor },
  ) => {
    const db = host.getDb();
    const next = addBoardEdgeOp(db, viewId, fromItemId, toItemId, anchors);
    if (next === db) {
      const existing = db.views
        .find((entry) => entry.id === viewId)
        ?.config?.edges?.some(
          (edge) =>
            (edge.fromItemId === fromItemId && edge.toItemId === toItemId) ||
            (edge.fromItemId === toItemId && edge.toItemId === fromItemId),
        );
      host.issueToast(existing ? '这两张卡之间已经有一条关系线了' : '无法建立关联线');
      return;
    }
    host.commit(next, true);
    host.issueToast('已建立关联线');
  };

  const updateEdgeLabel = (viewId: string, edgeId: string, label: string) => {
    const trimmed = label.trim().slice(0, 24);
    const next = updateBoardEdgeOp(host.getDb(), viewId, edgeId, {
      label: trimmed || null,
    } as { label?: string | null });
    host.commit(next, true);
    host.onEdgeEditDismissed?.();
    host.issueToast(trimmed ? `关系词已设为「${trimmed}」` : '已清除关系词');
  };

  const updateBoardEdgeStyle = (
    viewId: string,
    edgeId: string,
    patch: {
      label?: string | null;
      style?: BoardEdgeStyle;
      dashed?: boolean;
      arrow?: BoardEdgeArrow;
      color?: SectionColor | null;
    },
  ) => {
    const db = host.getDb();
    const next = updateBoardEdgeOp(db, viewId, edgeId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const removeBoardEdge = (viewId: string, edgeId: string) => {
    const db = host.getDb();
    const next = removeBoardEdgeOp(db, viewId, edgeId);
    if (next === db) return;
    host.commit(next, true);
    host.onEdgeEditDismissed?.();
    host.issueToast('已删除关联线', true);
  };

  const reverseBoardEdge = (viewId: string, edgeId: string) => {
    const db = host.getDb();
    const next = reverseBoardEdgeOp(db, viewId, edgeId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已反转连线方向', true);
  };

  const moveBoardItem = (itemId: string, x: number, y: number) => {
    host.commit(moveBoardItemOp(host.getDb(), itemId, x, y), false);
  };

  const moveBoardItemsBatch = (
    viewId: string,
    moves: readonly { itemId: string; x: number; y: number; sectionId?: string | null }[],
  ) => {
    const db = host.getDb();
    const targetView = selectView(db, viewId);
    let nextDb = moveBoardItemsBatchOp(db, viewId, moves);
    if (nextDb === db) return;
    let autoFiledCount = 0;
    if (targetView && targetView.libraryId !== UNCATEGORIZED_LIB_ID) {
      for (const move of moves) {
        if (!move.sectionId) continue;
        const item = db.viewItems.find((entry) => entry.id === move.itemId);
        if (!item || item.itemKind !== 'card') continue;
        const card = selectCard(nextDb, item.cardId);
        if (card && card.libraryId === UNCATEGORIZED_LIB_ID) {
          nextDb = moveCardToLibraryOp(nextDb, card.id, targetView.libraryId);
          autoFiledCount += 1;
        }
      }
    }
    host.commit(nextDb, true);
    if (autoFiledCount > 0) {
      const lib = selectLibrary(nextDb, targetView!.libraryId);
      host.issueToast(`已归入分区并自动归档 ${autoFiledCount} 张卡片至「${lib?.title ?? ''}」`, true);
    }
  };

  const alignBoardItems = (
    viewId: string,
    itemIds: readonly string[],
    alignment: BoardAlignmentKind,
    measuredHeights?: Readonly<Record<string, number>>,
  ) => {
    const db = host.getDb();
    const next = alignBoardItemsOp(db, viewId, itemIds, alignment, measuredHeights);
    if (next === db) return;
    host.commit(next, true);
  };

  const addBoardTextNode = (viewId: string, input: Omit<BoardTextNode, 'id'>): string | null => {
    const res = addBoardTextNodeOp(host.getDb(), viewId, input);
    if (!res.node) return null;
    host.commit(res.db, true);
    return res.node.id;
  };

  const updateBoardTextNode = (
    viewId: string,
    nodeId: string,
    patch: Partial<Omit<BoardTextNode, 'id' | 'kind'>>,
  ) => {
    const db = host.getDb();
    const next = updateBoardTextNodeOp(db, viewId, nodeId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const removeBoardTextNode = (viewId: string, nodeId: string) => {
    const db = host.getDb();
    const next = removeBoardTextNodeOp(db, viewId, nodeId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已删除画布元素', true);
  };

  const saveViewport = (viewId: string, viewport: { x: number; y: number; zoom: number }) => {
    host.commit(setViewViewportOp(host.getDb(), viewId, viewport), false, {
      lowPrioritySave: true,
    });
  };

  return {
    unmountViewItem,
    unmountViewItems,
    addBoardSection,
    groupBoardItemsIntoSection,
    tidyBoardSection,
    renameBoardSection,
    setBoardSectionColor,
    setBoardSectionLocked,
    setBoardSectionCollapsed,
    setBoardSectionParent,
    updateBoardCardDisplayMode,
    resizeBoardCard,
    setBoardCardLocked,
    setBoardCardColor,
    tidyBoardItems,
    organizeBoard,
    setBoardLocked,
    moveBoardSection,
    resizeBoardSection,
    deleteBoardSection,
    moveBoardItemToSection,
    addBoardEdge,
    updateEdgeLabel,
    updateBoardEdgeStyle,
    removeBoardEdge,
    reverseBoardEdge,
    moveBoardItem,
    moveBoardItemsBatch,
    alignBoardItems,
    addBoardTextNode,
    updateBoardTextNode,
    removeBoardTextNode,
    saveViewport,
  };
}

export type BoardCommands = ReturnType<typeof createBoardCommands>;
