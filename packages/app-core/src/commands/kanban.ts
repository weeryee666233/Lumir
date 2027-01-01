/**
 * 看板领域命令切片（Desktop & Mobile 共享，零 React 依赖）。
 */

import {
  addKanbanCard as addKanbanCardOp,
  addKanbanTodo as addKanbanTodoOp,
  addViewColumn as addViewColumnOp,
  moveKanbanCard as moveKanbanCardOp,
  moveKanbanItems as moveKanbanItemsOp,
  removeViewColumn as removeViewColumnOp,
  renameViewColumn as renameViewColumnOp,
  reorderViewColumns as reorderViewColumnsOp,
  setKanbanColumnKind as setKanbanColumnKindOp,
  toggleKanbanTodo as toggleKanbanTodoOp,
  updateKanbanColumnMeta as updateKanbanColumnMetaOp,
  updateKanbanViewConfig as updateKanbanViewConfigOp,
} from '@lumir/core/domain/ops';
import { selectView } from '@lumir/core/domain/selectors';
import type { SectionColor } from '@lumir/core/domain/types';
import { resolveNavContext } from '../selectors';
import type { DomainCommandHost } from './types';

export function createKanbanCommands(host: DomainCommandHost) {
  const addViewColumn = (viewId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    host.commit(addViewColumnOp(host.getDb(), viewId, trimmed), true);
  };

  const removeViewColumn = (viewId: string, columnKey: string) => {
    host.commit(removeViewColumnOp(host.getDb(), viewId, columnKey), true);
    host.issueToast(`已删除看板列「${columnKey}」`);
  };

  const moveKanbanCard = (itemId: string, columnKey: string) => {
    const next = moveKanbanCardOp(host.getDb(), itemId, columnKey);
    host.commit(next, true);
    host.issueToast(`已移至「${columnKey}」列`);
  };

  const moveKanbanItems = (
    itemIds: string[],
    columnKey: string,
    beforeItemId?: string | null,
  ) => {
    const db = host.getDb();
    const { currentViewId } = resolveNavContext(db);
    const view = currentViewId ? selectView(db, currentViewId) : undefined;
    if (!view || view.viewType !== 'kanban') return;
    const next = moveKanbanItemsOp(db, view.id, itemIds, columnKey, beforeItemId ?? null);
    if (next === db) return;
    host.commit(next, true);
  };

  const setKanbanColumnKind = (viewId: string, columnKey: string, kind: 'todo' | null) => {
    const db = host.getDb();
    const next = setKanbanColumnKindOp(db, viewId, columnKey, kind);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(
      kind === 'todo' ? `「${columnKey}」已设为待办列` : `「${columnKey}」已取消待办列`,
      true,
    );
  };

  const toggleKanbanTodo = (itemId: string) => {
    host.commit(toggleKanbanTodoOp(host.getDb(), itemId), false);
  };

  const addKanbanTodo = (viewId: string, columnKey: string, title: string) => {
    const result = addKanbanTodoOp(host.getDb(), viewId, columnKey, title);
    if (!result.card) return;
    host.commit(result.db, true);
  };

  const addKanbanCard = (viewId: string, columnKey: string, title: string) => {
    const res = addKanbanCardOp(host.getDb(), viewId, columnKey, title);
    if (!res.card) return;
    host.commit(res.db, true);
    host.issueToast(`已添加到「${columnKey}」`, true);
  };

  const renameViewColumn = (viewId: string, columnKey: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) {
      host.errorToast('列名不能为空');
      return;
    }
    const db = host.getDb();
    const next = renameViewColumnOp(db, viewId, columnKey, trimmed);
    if (next === db) {
      if (trimmed !== columnKey) host.errorToast('这个列名已经被占用了');
      return;
    }
    host.commit(next, true);
  };

  const updateKanbanColumnMeta = (
    viewId: string,
    columnKey: string,
    patch: { color?: SectionColor | null; wipLimit?: number | null; collapsed?: boolean },
  ) => {
    const db = host.getDb();
    const next = updateKanbanColumnMetaOp(db, viewId, columnKey, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const reorderViewColumns = (viewId: string, orderedColumns: readonly string[]) => {
    const db = host.getDb();
    const next = reorderViewColumnsOp(db, viewId, orderedColumns);
    if (next === db) return;
    host.commit(next, true);
  };

  const updateKanbanViewConfig = (
    viewId: string,
    patch: { kanbanShowCover?: boolean; kanbanVisibleProps?: string[] },
  ) => {
    const db = host.getDb();
    const next = updateKanbanViewConfigOp(db, viewId, patch);
    if (next === db) return;
    host.commit(next, false);
  };

  return {
    addViewColumn,
    removeViewColumn,
    moveKanbanCard,
    moveKanbanItems,
    setKanbanColumnKind,
    toggleKanbanTodo,
    addKanbanTodo,
    addKanbanCard,
    renameViewColumn,
    updateKanbanColumnMeta,
    reorderViewColumns,
    updateKanbanViewConfig,
  };
}

export type KanbanCommands = ReturnType<typeof createKanbanCommands>;
