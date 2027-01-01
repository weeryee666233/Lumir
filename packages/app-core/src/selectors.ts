/**
 * 共享选库 / 文件夹 / 视图导航上下文解析器（Desktop & Mobile 单一真相源）。
 */

import {
  selectLibrary,
  selectLibraryViews,
  selectUncategorizedLibrary,
  selectView,
  selectViewNode,
} from '@lumir/core/domain/selectors';
import type { CrystalDb } from '@lumir/core/domain/types';

export interface ResolvedNavContext {
  currentVaultId: string;
  currentFolderId: string | null;
  currentViewId: string | null;
  selectedNodeId: string | null;
}

export function resolveNavContext(db: CrystalDb): ResolvedNavContext {
  const uncategorized = selectUncategorizedLibrary(db);
  const currentVault =
    (db.prefs.activeLibraryId ? selectLibrary(db, db.prefs.activeLibraryId) : undefined) ??
    uncategorized;
  const currentVaultId = currentVault.id;

  const rawFolderId = db.prefs.activeFolderId ?? null;
  const currentFolderId =
    rawFolderId && (currentVault.folders ?? []).some((f) => f.id === rawFolderId)
      ? rawFolderId
      : null;

  const rawView = db.prefs.activeViewId ? selectView(db, db.prefs.activeViewId) : undefined;
  let currentViewId: string | null = null;
  if (rawView && rawView.libraryId === currentVaultId) {
    currentViewId = rawView.id;
  } else {
    const firstView = selectLibraryViews(db, currentVaultId)[0];
    currentViewId = firstView?.id ?? null;
  }

  let selectedNodeId: string | null = null;
  if (currentViewId && db.prefs.selectedNodeId) {
    const node = selectViewNode(db, db.prefs.selectedNodeId);
    if (node && node.viewId === currentViewId) {
      selectedNodeId = node.id;
    }
  }

  return { currentVaultId, currentFolderId, currentViewId, selectedNodeId };
}
