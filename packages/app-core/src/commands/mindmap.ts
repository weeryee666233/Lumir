/**
 * 思维导图领域命令切片（Desktop & Mobile 共享，零 React 依赖）。
 */

import {
  addFloatingViewNode as addFloatingViewNodeOp,
  addMindmapBoundary as addMindmapBoundaryOp,
  addMindmapRelation as addMindmapRelationOp,
  addMindmapSummary as addMindmapSummaryOp,
  addSiblingViewNode as addSiblingViewNodeOp,
  addViewNode as addViewNodeOp,
  applyNodeStyleToSiblings as applyNodeStyleToSiblingsOp,
  deleteViewNode as deleteViewNodeOp,
  duplicateViewNodeSubtree as duplicateViewNodeSubtreeOp,
  importMindmapOutline as importMindmapOutlineOp,
  insertParentViewNode as insertParentViewNodeOp,
  moveViewCardToNode as moveViewCardToNodeOp,
  moveViewNode as moveViewNodeOp,
  outdentViewNode as outdentViewNodeOp,
  removeMindmapBoundary as removeMindmapBoundaryOp,
  removeMindmapRelation as removeMindmapRelationOp,
  removeMindmapSummary as removeMindmapSummaryOp,
  renameViewNode as renameViewNodeOp,
  reorderViewNode as reorderViewNodeOp,
  resetAllViewNodeStyles as resetAllViewNodeStylesOp,
  resetMindmapFreePositions as resetMindmapFreePositionsOp,
  resetViewNodeStyle as resetViewNodeStyleOp,
  setAllViewNodesCollapsed as setAllViewNodesCollapsedOp,
  setMindmapCardScale as setMindmapCardScaleOp,
  setMindmapLayout as setMindmapLayoutOp,
  setMindmapStyle as setMindmapStyleOp,
  setViewNodeColor as setViewNodeColorOp,
  setViewNodeFreePosition as setViewNodeFreePositionOp,
  toggleViewNodeCollapsed,
  updateMindmapBoundary as updateMindmapBoundaryOp,
  updateMindmapRelation as updateMindmapRelationOp,
  updateMindmapSummary as updateMindmapSummaryOp,
  updateViewNodeExtras as updateViewNodeExtrasOp,
  updateViewNodeStyle as updateViewNodeStyleOp,
  type ViewNodeStylePatch,
} from '@lumir/core/domain/ops';
import type {
  MindmapLayoutMode,
  MindmapStyleConfig,
  NodeColor,
  NodeMarker,
  SectionColor,
} from '@lumir/core/domain/types';
import type { DomainCommandHost } from './types';

export function createMindmapCommands(host: DomainCommandHost) {
  const addViewNode = (
    parentItemId: string,
    options?: { openRenameSheet?: boolean; title?: string },
  ): string | null => {
    const db = host.getDb();
    const parent = db.viewItems.find((item) => item.id === parentItemId);
    if (!parent || parent.itemKind !== 'node') return null;
    const result = addViewNodeOp(db, {
      viewId: parent.viewId,
      parentItemId,
      title: options?.title ?? '新主题',
    });
    if (!result.node) return null;
    host.commit(result.db, true);
    if (options?.openRenameSheet) host.onRequestRenameItem?.(result.node.id);
    host.patchPrefs({ selectedNodeId: result.node.id });
    return result.node.id;
  };

  const addSiblingViewNode = (
    itemId: string,
    options?: { position?: 'after' | 'before'; openRenameSheet?: boolean; title?: string },
  ): string | null => {
    const result = addSiblingViewNodeOp(
      host.getDb(),
      itemId,
      options?.title ?? '新主题',
      options?.position ?? 'after',
    );
    if (!result.node) {
      host.errorToast('中心主题不能添加同级');
      return null;
    }
    host.commit(result.db, true);
    if (options?.openRenameSheet) host.onRequestRenameItem?.(result.node.id);
    host.patchPrefs({ selectedNodeId: result.node.id });
    return result.node.id;
  };

  const renameViewNode = (itemId: string, title: string, options?: { silent?: boolean }) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const db = host.getDb();
    const next = renameViewNodeOp(db, itemId, trimmed);
    if (next !== db) {
      host.commit(next, true);
      if (!options?.silent) host.issueToast('主题已重命名');
    }
    host.onDismissRenameItem?.();
  };

  const deleteViewNode = (
    itemId: string,
    mode: 'legacy' | 'subtree' | 'promote-keep' = 'legacy',
  ) => {
    const db = host.getDb();
    const node = db.viewItems.find((item) => item.id === itemId);
    if (!node || node.itemKind !== 'node' || (!node.parentItemId && !node.isFloating)) {
      host.errorToast('中心根分支不能删除；要删整张导图请到设置里删视图');
      return;
    }
    const next = deleteViewNodeOp(db, itemId, mode);
    host.commit(next, true);
    host.onDismissRenameItem?.();
    host.patchPrefs({ selectedNodeId: node.parentItemId ?? null });
    host.issueToast('已删除分支，卡片仍在主库', true);
  };

  const addFloatingViewNode = (
    viewId: string,
    title: string,
    pos: { x: number; y: number },
  ): string | null => {
    const res = addFloatingViewNodeOp(host.getDb(), viewId, title, pos);
    if (!res.node) return null;
    host.commit(res.db, true);
    return res.node.id;
  };

  const insertParentViewNode = (itemId: string, title = '新父主题'): string | null => {
    const res = insertParentViewNodeOp(host.getDb(), itemId, title);
    if (!res.node) return null;
    host.commit(res.db, true);
    return res.node.id;
  };

  const outdentViewNode = (itemId: string) => {
    const db = host.getDb();
    const next = outdentViewNodeOp(db, itemId);
    if (next === db) return;
    host.commit(next, true);
  };

  const updateViewNodeExtras = (
    itemId: string,
    patch: {
      note?: string | null;
      labels?: string[] | null;
      markers?: NodeMarker[] | null;
      task?: 'todo' | 'done' | null;
      callout?: string | null;
      hyperlink?: string | null;
      structure?: MindmapLayoutMode | null;
      floatingPos?: { x: number; y: number } | null;
    },
  ) => {
    const db = host.getDb();
    const next = updateViewNodeExtrasOp(db, itemId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const addMindmapRelation = (
    viewId: string,
    fromNodeId: string,
    toNodeId: string,
    label?: string,
    color?: NodeColor,
  ) => {
    const db = host.getDb();
    const next = addMindmapRelationOp(db, viewId, fromNodeId, toNodeId, label, color);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已创建跨分支关联线', true);
  };

  const updateMindmapRelation = (
    viewId: string,
    relationId: string,
    patch: { label?: string | null; color?: NodeColor | null; dashed?: boolean },
  ) => {
    const db = host.getDb();
    const next = updateMindmapRelationOp(db, viewId, relationId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const removeMindmapRelation = (viewId: string, relationId: string) => {
    const db = host.getDb();
    const next = removeMindmapRelationOp(db, viewId, relationId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已删除关联线', true);
  };

  const addMindmapSummary = (
    viewId: string,
    nodeIds: readonly string[],
    title = '概要',
    color?: NodeColor,
  ) => {
    const db = host.getDb();
    const next = addMindmapSummaryOp(db, viewId, nodeIds, title, color);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已添加概要括号', true);
  };

  const updateMindmapSummary = (
    viewId: string,
    summaryId: string,
    patch: { title?: string; color?: NodeColor | null },
  ) => {
    const db = host.getDb();
    const next = updateMindmapSummaryOp(db, viewId, summaryId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const removeMindmapSummary = (viewId: string, summaryId: string) => {
    const db = host.getDb();
    const next = removeMindmapSummaryOp(db, viewId, summaryId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已删除概要', true);
  };

  const addMindmapBoundary = (
    viewId: string,
    nodeIds: readonly string[],
    title?: string,
    color: SectionColor = 'indigo',
  ) => {
    const db = host.getDb();
    const next = addMindmapBoundaryOp(db, viewId, nodeIds, title, color);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已添加外框分组', true);
  };

  const updateMindmapBoundary = (
    viewId: string,
    boundaryId: string,
    patch: { title?: string | null; color?: SectionColor },
  ) => {
    const db = host.getDb();
    const next = updateMindmapBoundaryOp(db, viewId, boundaryId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const removeMindmapBoundary = (viewId: string, boundaryId: string) => {
    const db = host.getDb();
    const next = removeMindmapBoundaryOp(db, viewId, boundaryId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已删除外框', true);
  };

  const importMindmapOutline = (viewId: string, parentNodeId: string, rawText: string): number => {
    const res = importMindmapOutlineOp(host.getDb(), viewId, parentNodeId, rawText);
    if (res.createdNodeIds.length === 0) return 0;
    host.commit(res.db, true);
    host.issueToast(`已粘贴导入 ${res.createdNodeIds.length} 个导图主题`, true);
    return res.createdNodeIds.length;
  };

  const toggleViewNodeCollapse = (itemId: string) => {
    host.commit(toggleViewNodeCollapsed(host.getDb(), itemId), false);
  };

  const setViewNodeColor = (itemId: string, color: NodeColor | null) => {
    const db = host.getDb();
    const next = setViewNodeColorOp(db, itemId, color);
    if (next === db) return;
    host.commit(next, true);
  };

  const updateViewNodeStyle = (itemId: string, patch: ViewNodeStylePatch) => {
    const db = host.getDb();
    const next = updateViewNodeStyleOp(db, itemId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const resetViewNodeStyle = (itemId: string) => {
    const db = host.getDb();
    const next = resetViewNodeStyleOp(db, itemId);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('已重置节点样式', true);
  };

  const resetAllViewNodeStyles = (viewId: string) => {
    const db = host.getDb();
    const next = resetAllViewNodeStylesOp(db, viewId);
    if (next === db) {
      host.issueToast('全部节点已跟随画布全局样式');
      return;
    }
    host.commit(next, true);
    host.issueToast('已统一全部节点为画布全局样式', true);
  };

  const setViewNodeFreePosition = (
    itemId: string,
    offset: { x: number; y: number } | null,
    freeSide?: 'left' | 'right' | null,
  ) => {
    const db = host.getDb();
    const next = setViewNodeFreePositionOp(db, itemId, offset, freeSide);
    if (next === db) return;
    host.commit(next, true);
  };

  const resetMindmapFreePositions = (viewId: string) => {
    const db = host.getDb();
    const next = resetMindmapFreePositionsOp(db, viewId);
    if (next === db) {
      host.issueToast('当前没有自定义自由偏移的分支');
      return;
    }
    host.commit(next, true);
    host.issueToast('已重置全部分支位置为自动对齐', true);
  };

  const applyNodeStyleToSiblings = (itemId: string) => {
    const db = host.getDb();
    const next = applyNodeStyleToSiblingsOp(db, itemId);
    if (next === db) {
      host.issueToast('同级节点样式已经一致');
      return;
    }
    host.commit(next, true);
    host.issueToast('已同步样式到全部同级主题', true);
  };

  const moveViewNode = (nodeId: string, targetParentId: string, beforeNodeId?: string | null) => {
    const db = host.getDb();
    const next = moveViewNodeOp(db, nodeId, targetParentId, beforeNodeId ?? null);
    if (next === db) return;
    host.commit(next, true);
    host.patchPrefs({ selectedNodeId: nodeId });
    host.issueToast('分支位置已调整', true);
  };

  const reorderViewNode = (nodeId: string, direction: 'up' | 'down') => {
    const db = host.getDb();
    const next = reorderViewNodeOp(db, nodeId, direction);
    if (next === db) return;
    host.commit(next, true);
  };

  const duplicateViewNodeSubtree = (
    sourceNodeId: string,
    targetParentId?: string | null,
  ): string | null => {
    const db = host.getDb();
    const result = duplicateViewNodeSubtreeOp(db, sourceNodeId, targetParentId);
    if (!result.rootNode) {
      if (targetParentId === undefined) host.errorToast('中心主题不能直接复制');
      return null;
    }
    host.commit(result.db, true);
    host.patchPrefs({ selectedNodeId: result.rootNode.id });
    host.issueToast('已复制分支', true);
    return result.rootNode.id;
  };

  const setMindmapLayout = (viewId: string, layout: MindmapLayoutMode) => {
    const db = host.getDb();
    const next = setMindmapLayoutOp(db, viewId, layout);
    if (next === db) return;
    host.commit(next, false);
  };

  const setMindmapStyle = (viewId: string, patch: Partial<MindmapStyleConfig>) => {
    const db = host.getDb();
    const next = setMindmapStyleOp(db, viewId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const setAllViewNodesCollapsed = (viewId: string, collapsed: boolean) => {
    const db = host.getDb();
    const next = setAllViewNodesCollapsedOp(db, viewId, collapsed);
    if (next === db) return;
    host.commit(next, false);
  };

  const moveViewCardToNode = (
    itemId: string,
    targetNodeId: string,
    beforeItemId?: string | null,
  ) => {
    const db = host.getDb();
    const next = moveViewCardToNodeOp(db, itemId, targetNodeId, beforeItemId ?? null);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast('卡片已移到新分支', true);
  };

  const setMindmapCardScale = (viewId: string, scale: number) => {
    host.commit(setMindmapCardScaleOp(host.getDb(), viewId, scale), false);
  };

  return {
    addViewNode,
    addSiblingViewNode,
    renameViewNode,
    deleteViewNode,
    addFloatingViewNode,
    insertParentViewNode,
    outdentViewNode,
    updateViewNodeExtras,
    addMindmapRelation,
    updateMindmapRelation,
    removeMindmapRelation,
    addMindmapSummary,
    updateMindmapSummary,
    removeMindmapSummary,
    addMindmapBoundary,
    updateMindmapBoundary,
    removeMindmapBoundary,
    importMindmapOutline,
    toggleViewNodeCollapse,
    setViewNodeColor,
    updateViewNodeStyle,
    resetViewNodeStyle,
    resetAllViewNodeStyles,
    setViewNodeFreePosition,
    resetMindmapFreePositions,
    applyNodeStyleToSiblings,
    moveViewNode,
    reorderViewNode,
    duplicateViewNodeSubtree,
    setMindmapLayout,
    setMindmapStyle,
    setAllViewNodesCollapsed,
    moveViewCardToNode,
    setMindmapCardScale,
  };
}

export type MindmapCommands = ReturnType<typeof createMindmapCommands>;
