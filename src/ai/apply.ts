/**
 * 提案原子执行器（纯函数）：把用户在晶体对话中确认的 `AiProposal` 一次性落成合法的新 `CrystalDb` 快照。
 *
 * 所有操作均经由 `domain/ops.ts` 完成，保证不变量（唯一主库、文件夹同库约束、视图挂载不重复、AI 血统完整）。
 */

import {
  addBinding,
  addBoardEdge,
  addKanbanTodo,
  addTagsToCards,
  addViewColumn,
  addViewNode,
  appendMarkdownToCard,
  createBoardSection,
  createLibrary,
  createLibraryFolder,
  createMindmapSkeletonFromBoard,
  createView,
  deleteBoardSection,
  deleteLibraryFolder,
  deleteTag,
  deleteView,
  deleteViewNode,
  flattenMindmapToBoard,
  insertCard,
  makeInteractiveCard,
  makeNoteCardFromTable,
  makeRichNoteCard,
  mountCardToView,
  moveBoardItemToSection,
  moveCardToFolder,
  moveCardToLibrary,
  moveKanbanCard,
  moveViewCardToNode,
  removeBoardEdge,
  removeTagFromCards,
  removeViewColumn,
  renameBoardSection,
  renameLibrary,
  renameLibraryFolder,
  renameTag,
  renameView,
  renameViewColumn,
  renameViewNode,
  setCardPinned,
  setKanbanColumnKind,
  toggleKanbanTodo,
  unmountViewItem,
  updateBoardSection,
} from '@/domain/ops';
import { listTableBlocks } from '@/domain/richdoc';
import {
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  UNCATEGORIZED_LIB_ID,
  isNoteCard,
  isTodoColumn,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  sectionRect,
  viewColumns,
  type CrystalDb,
  type ViewType,
} from '@/domain/types';
import type { AiProposal } from './companion';

export interface ApplyProposalOptions {
  /** 可选：用于过滤用户取消勾选的子项（create_cards 用 draft.id，organize_cards 用 move.cardId，workspace_ops 用 op.id，mount_cards 用 mount.id，update_cards 用 update.id） */
  selectedIds?: readonly string[];
  /** craft_card 落库目标（默认当前主库或未归类） */
  defaultLibraryId: string;
  defaultFolderId?: string | null;
}

export interface ApplyProposalResult {
  db: CrystalDb;
  changed: boolean;
  summary: string;
  createdCardIds: string[];
  createdLibraryIds: string[];
  createdViewIds: string[];
  affectedViewId?: string;
  affectedLibraryId?: string;
}

function ensureLibraryByTitle(
  db: CrystalDb,
  title: string | undefined,
  fallbackId: string,
  createdLibraryIds: string[],
): { db: CrystalDb; libraryId: string } {
  const trimmed = title?.trim();
  if (trimmed) {
    const existing = db.libraries.find((l) => l.title === trimmed);
    if (existing) return { db, libraryId: existing.id };
    const created = createLibrary(db, { title: trimmed });
    createdLibraryIds.push(created.library.id);
    return { db: created.db, libraryId: created.library.id };
  }
  const validId = db.libraries.some((l) => l.id === fallbackId) ? fallbackId : UNCATEGORIZED_LIB_ID;
  return { db, libraryId: validId };
}

function ensureFolder(
  db: CrystalDb,
  libraryId: string,
  folderId: string | null | undefined,
  newFolderTitle: string | undefined,
): { db: CrystalDb; folderId: string | null } {
  const lib = db.libraries.find((l) => l.id === libraryId);
  if (!lib) return { db, folderId: null };
  if (folderId && lib.folders?.some((f) => f.id === folderId)) {
    return { db, folderId };
  }
  const trimmed = newFolderTitle?.trim();
  if (!trimmed) return { db, folderId: null };
  const existing = lib.folders?.find((f) => f.title === trimmed);
  if (existing) return { db, folderId: existing.id };
  const created = createLibraryFolder(db, libraryId, trimmed);
  return { db: created.db, folderId: created.folder?.id ?? null };
}

function createConfiguredView(
  initialDb: CrystalDb,
  input: {
    libraryId: string;
    title: string;
    viewType: ViewType;
    columns?: string[];
    todoColumns?: string[];
  },
): { db: CrystalDb; viewId: string } {
  const safeViewType: ViewType = input.viewType === 'pdf' ? 'board' : input.viewType;
  const created = createView(initialDb, {
    libraryId: input.libraryId,
    title: input.title,
    viewType: safeViewType,
  });
  let db = created.db;
  const viewId = created.view.id;

  if (input.viewType === 'kanban') {
    if (input.columns && input.columns.length > 0) {
      const desired = input.columns.map((c) => c.trim()).filter(Boolean);
      if (desired.length > 0) {
        for (const col of desired) {
          db = addViewColumn(db, viewId, col);
        }
        const currentView = db.views.find((v) => v.id === viewId);
        const existingCols = currentView ? viewColumns(currentView) : [];
        for (const col of existingCols) {
          if (!desired.includes(col)) {
            db = setKanbanColumnKind(db, viewId, col, null);
            db = removeViewColumn(db, viewId, col);
          }
        }
      }
    }
    if (input.todoColumns && input.todoColumns.length > 0) {
      for (const col of input.todoColumns) {
        db = setKanbanColumnKind(db, viewId, col, 'todo');
      }
    }
  }

  return { db, viewId };
}

function ensureBoardSectionByTitle(
  db: CrystalDb,
  viewId: string,
  title: string,
): { db: CrystalDb; sectionId: string | null } {
  const trimmed = title.trim();
  if (!trimmed) return { db, sectionId: null };
  const existing = db.viewItems.find(
    (item) => item.viewId === viewId && isViewSectionItem(item) && item.title === trimmed,
  );
  if (existing) return { db, sectionId: existing.id };
  const existingSections = db.viewItems
    .filter(isViewSectionItem)
    .filter((item) => item.viewId === viewId);
  const baseY =
    existingSections.length > 0
      ? Math.max(...existingSections.map((s) => sectionRect(s).y + sectionRect(s).height)) + 48
      : 48;
  const created = createBoardSection(db, {
    viewId,
    title: trimmed,
    x: 48,
    y: baseY,
    width: 320,
    height: 240,
    color: 'indigo',
  });
  return { db: created.db, sectionId: created.section?.id ?? null };
}

function ensureMindmapBranchByTitle(
  db: CrystalDb,
  viewId: string,
  title: string,
  parentNodeId?: string,
): { db: CrystalDb; nodeId: string | null } {
  const trimmed = title.trim();
  if (!trimmed) return { db, nodeId: null };
  const existing = db.viewItems.find(
    (item) => item.viewId === viewId && isViewNodeItem(item) && item.title === trimmed,
  );
  if (existing) return { db, nodeId: existing.id };
  const root = db.viewItems.find(
    (item) => item.viewId === viewId && isViewNodeItem(item) && item.parentItemId === null,
  );
  const parentId =
    parentNodeId &&
    db.viewItems.some((item) => item.viewId === viewId && isViewNodeItem(item) && item.id === parentNodeId)
      ? parentNodeId
      : root?.id ?? null;
  if (!parentId) return { db, nodeId: null };
  const created = addViewNode(db, { viewId, parentItemId: parentId, title: trimmed });
  return { db: created.db, nodeId: created.node?.id ?? null };
}

export function applyAiProposalToDb(
  initialDb: CrystalDb,
  proposal: AiProposal,
  options: ApplyProposalOptions,
): ApplyProposalResult {
  const filterSet = options.selectedIds ? new Set(options.selectedIds) : null;
  let db = initialDb;
  const createdCardIds: string[] = [];
  const createdLibraryIds: string[] = [];
  const createdViewIds: string[] = [];

  // -------------------------------------------------------------------------
  // 1) 工作台空间结构变更（新建/改名库、文件夹、视图、白板⇄导图互转）
  // -------------------------------------------------------------------------
  if (proposal.kind === 'workspace_ops') {
    const ops = filterSet ? proposal.ops.filter((op) => filterSet.has(op.id)) : proposal.ops;
    if (ops.length === 0) {
      return {
        db,
        changed: false,
        summary: '未勾选任何空间操作',
        createdCardIds,
        createdLibraryIds,
        createdViewIds,
      };
    }

    let executed = 0;
    let lastLibraryId: string | undefined;
    let lastViewId: string | undefined;
    const libIdByTitle = new Map(db.libraries.map((l) => [l.title, l.id]));

    const resolveTargetLib = (libraryId?: string, libraryTitle?: string, requireReal = false): string | null => {
      if (libraryId && db.libraries.some((l) => l.id === libraryId && (!requireReal || !l.isSystem))) {
        return libraryId;
      }
      if (libraryTitle) {
        const mapped = libIdByTitle.get(libraryTitle.trim());
        if (mapped && db.libraries.some((l) => l.id === mapped && (!requireReal || !l.isSystem))) {
          return mapped;
        }
      }
      return null;
    };

    for (const op of ops) {
      if (op.op === 'create_library') {
        const existing = db.libraries.find((l) => !l.isSystem && l.title === op.title.trim());
        let libId: string;
        if (existing) {
          libId = existing.id;
        } else {
          const created = createLibrary(db, {
            title: op.title,
            ...(op.icon ? { icon: op.icon } : {}),
          });
          db = created.db;
          libId = created.library.id;
          createdLibraryIds.push(libId);
          libIdByTitle.set(created.library.title, libId);
          executed += 1;
        }
        lastLibraryId = libId;

        for (const folderTitle of op.folders ?? []) {
          const ensured = ensureFolder(db, libId, null, folderTitle);
          if (ensured.db !== db) {
            db = ensured.db;
            executed += 1;
          }
        }
        for (const viewSpec of op.views ?? []) {
          const createdView = createConfiguredView(db, {
            libraryId: libId,
            title: viewSpec.title,
            viewType: viewSpec.viewType,
            columns: viewSpec.columns,
            todoColumns: viewSpec.todoColumns,
          });
          db = createdView.db;
          createdViewIds.push(createdView.viewId);
          lastViewId = createdView.viewId;
          executed += 1;
        }
      } else if (op.op === 'rename_library') {
        const next = renameLibrary(db, op.libraryId, op.title);
        if (next !== db) {
          db = next;
          libIdByTitle.set(op.title.trim(), op.libraryId);
          lastLibraryId = op.libraryId;
          executed += 1;
        }
      } else if (op.op === 'create_folder') {
        const targetLibId = resolveTargetLib(op.libraryId, op.libraryTitle, false);
        if (!targetLibId) continue;
        const ensured = ensureFolder(db, targetLibId, null, op.title);
        if (ensured.db !== db) {
          db = ensured.db;
          lastLibraryId = targetLibId;
          executed += 1;
        }
      } else if (op.op === 'rename_folder') {
        const next = renameLibraryFolder(db, op.libraryId, op.folderId, op.title);
        if (next !== db) {
          db = next;
          lastLibraryId = op.libraryId;
          executed += 1;
        }
      } else if (op.op === 'delete_folder') {
        const next = deleteLibraryFolder(db, op.libraryId, op.folderId);
        if (next !== db) {
          db = next;
          lastLibraryId = op.libraryId;
          executed += 1;
        }
      } else if (op.op === 'create_view') {
        const targetLibId = resolveTargetLib(op.libraryId, op.libraryTitle, true);
        if (!targetLibId) continue;
        const createdView = createConfiguredView(db, {
          libraryId: targetLibId,
          title: op.title,
          viewType: op.viewType,
          columns: op.columns,
          todoColumns: op.todoColumns,
        });
        db = createdView.db;
        createdViewIds.push(createdView.viewId);
        lastViewId = createdView.viewId;
        lastLibraryId = targetLibId;
        executed += 1;
      } else if (op.op === 'rename_view') {
        const next = renameView(db, op.viewId, op.title);
        if (next !== db) {
          db = next;
          lastViewId = op.viewId;
          executed += 1;
        }
      } else if (op.op === 'delete_view') {
        const next = deleteView(db, op.viewId);
        if (next !== db) {
          db = next;
          executed += 1;
        }
      } else if (op.op === 'board_to_mindmap') {
        const converted = createMindmapSkeletonFromBoard(db, op.viewId);
        if (converted.viewId && converted.db !== db) {
          db = converted.db;
          createdViewIds.push(converted.viewId);
          lastViewId = converted.viewId;
          executed += 1;
        }
      } else if (op.op === 'mindmap_to_board') {
        const converted = flattenMindmapToBoard(db, op.viewId);
        if (converted.viewId && converted.db !== db) {
          db = converted.db;
          createdViewIds.push(converted.viewId);
          lastViewId = converted.viewId;
          executed += 1;
        }
      }
    }

    return {
      db,
      changed: executed > 0,
      summary: executed > 0 ? `已完成 ${executed} 项工作台操作` : '工作台未发生变化',
      createdCardIds,
      createdLibraryIds,
      createdViewIds,
      affectedViewId: lastViewId,
      affectedLibraryId: lastLibraryId,
    };
  }

  // -------------------------------------------------------------------------
  // 2) 批量挂载卡片到视图 / 从视图移出
  // -------------------------------------------------------------------------
  if (proposal.kind === 'mount_cards') {
    const mounts = filterSet ? proposal.mounts.filter((m) => filterSet.has(m.id)) : proposal.mounts;
    if (mounts.length === 0) {
      return {
        db,
        changed: false,
        summary: '未勾选任何挂载项',
        createdCardIds,
        createdLibraryIds,
        createdViewIds,
      };
    }

    let opsCount = 0;
    let lastViewId: string | undefined;

    for (const m of mounts) {
      const view = db.views.find((v) => v.id === m.viewId);
      const card = db.cards.find((c) => c.id === m.cardId && c.triageStatus !== 'trashed');
      if (!view || !card) continue;

      const existingItem = db.viewItems
        .filter(isViewCardItem)
        .find((item) => item.viewId === view.id && item.cardId === card.id);

      if (m.action === 'unmount') {
        if (existingItem) {
          const next = unmountViewItem(db, existingItem.id);
          if (next !== db) {
            db = next;
            opsCount += 1;
            lastViewId = view.id;
          }
        }
        continue;
      }

      // action === 'mount'
      if (view.viewType === 'board') {
        let sectionId: string | null = m.sectionId ?? null;
        if (!sectionId && m.sectionTitle) {
          const ensured = ensureBoardSectionByTitle(db, view.id, m.sectionTitle);
          db = ensured.db;
          sectionId = ensured.sectionId;
        }
        if (existingItem) {
          if (sectionId && existingItem.parentItemId !== sectionId) {
            const next = moveBoardItemToSection(db, existingItem.id, sectionId);
            if (next !== db) {
              db = next;
              opsCount += 1;
              lastViewId = view.id;
            }
          }
        } else {
          const mounted = mountCardToView(db, view.id, card.id, {
            ...(sectionId ? { sectionId } : {}),
          });
          if (mounted.reason === 'ok') {
            db = mounted.db;
            opsCount += 1;
            lastViewId = view.id;
          }
        }
        // 整理即归库：未归类卡放到真实主库视图时自动归入该库
        const latestCard = db.cards.find((c) => c.id === card.id);
        if (latestCard && latestCard.libraryId === UNCATEGORIZED_LIB_ID && view.libraryId !== UNCATEGORIZED_LIB_ID) {
          db = moveCardToLibrary(db, card.id, view.libraryId);
        }
      } else if (view.viewType === 'mindmap') {
        let nodeId: string | null = m.nodeId ?? null;
        if (!nodeId && m.branchTitle) {
          const ensured = ensureMindmapBranchByTitle(db, view.id, m.branchTitle);
          db = ensured.db;
          nodeId = ensured.nodeId;
        }
        if (existingItem) {
          if (nodeId && existingItem.parentItemId !== nodeId) {
            const next = moveViewCardToNode(db, existingItem.id, nodeId);
            if (next !== db) {
              db = next;
              opsCount += 1;
              lastViewId = view.id;
            }
          }
        } else {
          const mounted = mountCardToView(db, view.id, card.id, {
            ...(nodeId ? { parentItemId: nodeId } : {}),
          });
          if (mounted.reason === 'ok') {
            db = mounted.db;
            opsCount += 1;
            lastViewId = view.id;
          }
        }
      } else if (view.viewType === 'kanban') {
        let colKey = m.columnKey?.trim();
        const currentView = db.views.find((v) => v.id === view.id) ?? view;
        const cols = viewColumns(currentView);
        if (colKey && !cols.includes(colKey)) {
          db = addViewColumn(db, view.id, colKey);
        }
        const finalView = db.views.find((v) => v.id === view.id) ?? currentView;
        const finalCols = viewColumns(finalView);
        const resolvedCol = colKey && finalCols.includes(colKey) ? colKey : finalCols[0];

        if (existingItem) {
          if (existingItem.columnKey !== resolvedCol) {
            const next = moveKanbanCard(db, existingItem.id, resolvedCol);
            if (next !== db) {
              db = next;
              opsCount += 1;
              lastViewId = view.id;
            }
          }
        } else {
          const mounted = mountCardToView(db, view.id, card.id, { columnKey: resolvedCol });
          if (mounted.reason === 'ok') {
            db = mounted.db;
            opsCount += 1;
            lastViewId = view.id;
          }
        }
      }
    }

    return {
      db,
      changed: opsCount > 0,
      summary: opsCount > 0 ? `已更新 ${opsCount} 项视图卡片挂载` : '视图挂载未发生变化',
      createdCardIds,
      createdLibraryIds,
      createdViewIds,
      affectedViewId: lastViewId,
    };
  }

  // -------------------------------------------------------------------------
  // 3) 卡片非破坏增强（置顶 / 无损增删标签 / 无损末尾补充）
  // -------------------------------------------------------------------------
  if (proposal.kind === 'update_cards') {
    const updates = filterSet ? proposal.updates.filter((u) => filterSet.has(u.id)) : proposal.updates;
    let updatedCount = 0;
    for (const upd of updates) {
      const card = db.cards.find((c) => c.id === upd.cardId && c.triageStatus !== 'trashed');
      if (!card) continue;
      let changedThis = false;

      if (typeof upd.pinned === 'boolean') {
        const next = setCardPinned(db, card.id, upd.pinned);
        if (next !== db) {
          db = next;
          changedThis = true;
        }
      }

      if (isNoteCard(card)) {
        if (upd.removeTags && upd.removeTags.length > 0) {
          for (const tag of upd.removeTags) {
            const res = removeTagFromCards(db, [card.id], tag);
            if (res.updatedCount > 0) {
              db = res.db;
              changedThis = true;
            }
          }
        }
        if (upd.appendMarkdown?.trim()) {
          const next = appendMarkdownToCard(db, card.id, upd.appendMarkdown);
          if (next !== db) {
            db = next;
            changedThis = true;
          }
        }
        if (upd.addTags && upd.addTags.length > 0) {
          const res = addTagsToCards(db, [card.id], upd.addTags);
          if (res.updatedCount > 0) {
            db = res.db;
            changedThis = true;
          }
        }
      }

      if (changedThis) updatedCount += 1;
    }

    return {
      db,
      changed: updatedCount > 0,
      summary: updatedCount > 0 ? `已更新 ${updatedCount} 张卡片` : '卡片内容未发生变化',
      createdCardIds,
      createdLibraryIds,
      createdViewIds,
    };
  }

  // -------------------------------------------------------------------------
  // 3b) 全局标签治理（重命名 / 合并 / 清理）
  // -------------------------------------------------------------------------
  if (proposal.kind === 'tag_ops') {
    const ops = filterSet ? proposal.ops.filter((op) => filterSet.has(op.id)) : proposal.ops;
    let executed = 0;
    let totalCards = 0;
    for (const op of ops) {
      if (op.op === 'rename_tag') {
        const res = renameTag(db, op.fromTag, op.toTag);
        if (res.updatedCount > 0) {
          db = res.db;
          executed += 1;
          totalCards += res.updatedCount;
        }
      } else if (op.op === 'delete_tag') {
        const res = deleteTag(db, op.tag);
        if (res.updatedCount > 0) {
          db = res.db;
          executed += 1;
          totalCards += res.updatedCount;
        }
      }
    }
    return {
      db,
      changed: executed > 0,
      summary: executed > 0 ? `已整理 ${executed} 项标签（更新 ${totalCards} 张卡）` : '标签未发生变化',
      createdCardIds,
      createdLibraryIds,
      createdViewIds,
    };
  }

  // -------------------------------------------------------------------------
  // 4) 新建卡片草稿入库（支持新建主库 / 新建文件夹 / 顺手挂载到视图）
  // -------------------------------------------------------------------------
  if (proposal.kind === 'create_cards') {
    const drafts = filterSet
      ? proposal.cards.filter((draft) => filterSet.has(draft.id))
      : proposal.cards;
    if (drafts.length === 0) {
      return {
        db,
        changed: false,
        summary: '未勾选任何卡片草稿',
        createdCardIds,
        createdLibraryIds,
        createdViewIds,
      };
    }

    let lastLibraryId: string | undefined;
    let lastViewId: string | undefined;

    for (const draft of drafts) {
      const libEnsured = ensureLibraryByTitle(db, draft.newLibraryTitle, draft.targetLibraryId, createdLibraryIds);
      db = libEnsured.db;
      const targetLibId = libEnsured.libraryId;
      lastLibraryId = targetLibId;

      const ensured = ensureFolder(db, targetLibId, draft.targetFolderId, draft.newFolderTitle);
      db = ensured.db;

      const card = makeRichNoteCard({
        markdown: draft.markdown,
        authorType: 'ai_synthesized',
        aiMeta: {
          prompt: proposal.prompt || draft.title || 'Lumir AI 对话存卡',
          sourceCardIds: proposal.sourceCardIds,
          model: proposal.model || 'local-crystal',
        },
        libraryId: targetLibId,
        folderId: ensured.folderId,
      });
      db = insertCard(db, card);
      createdCardIds.push(card.id);

      if (draft.mountToViewId) {
        const view = db.views.find((v) => v.id === draft.mountToViewId);
        if (view) {
          lastViewId = view.id;
          if (view.viewType === 'board') {
            let sectionId: string | undefined;
            if (draft.sectionTitle) {
              const sec = ensureBoardSectionByTitle(db, view.id, draft.sectionTitle);
              db = sec.db;
              sectionId = sec.sectionId ?? undefined;
            }
            db = mountCardToView(db, view.id, card.id, sectionId ? { sectionId } : {}).db;
          } else if (view.viewType === 'mindmap') {
            let parentItemId: string | undefined;
            if (draft.branchTitle) {
              const br = ensureMindmapBranchByTitle(db, view.id, draft.branchTitle);
              db = br.db;
              parentItemId = br.nodeId ?? undefined;
            }
            db = mountCardToView(db, view.id, card.id, parentItemId ? { parentItemId } : {}).db;
          } else if (view.viewType === 'kanban') {
            let colKey = draft.columnKey?.trim();
            if (colKey && !viewColumns(view).includes(colKey)) {
              db = addViewColumn(db, view.id, colKey);
            }
            db = mountCardToView(db, view.id, card.id, colKey ? { columnKey: colKey } : {}).db;
          }
        }
      }
    }

    return {
      db,
      changed: createdCardIds.length > 0,
      summary: `已结晶入库 ${createdCardIds.length} 张卡片`,
      createdCardIds,
      createdLibraryIds,
      createdViewIds,
      affectedLibraryId: lastLibraryId,
      affectedViewId: lastViewId,
    };
  }

  // -------------------------------------------------------------------------
  // 5) 批量整理卡片归属（支持新建主库 / 新建文件夹）
  // -------------------------------------------------------------------------
  if (proposal.kind === 'organize_cards') {
    const moves = filterSet
      ? proposal.moves.filter((move) => filterSet.has(move.cardId))
      : proposal.moves;
    let movedCount = 0;
    let lastLibraryId: string | undefined;

    for (const move of moves) {
      const card = db.cards.find((c) => c.id === move.cardId && c.triageStatus !== 'trashed');
      if (!card) continue;

      const libEnsured = ensureLibraryByTitle(db, move.newLibraryTitle, move.targetLibraryId, createdLibraryIds);
      db = libEnsured.db;
      const targetLibId = libEnsured.libraryId;

      const ensured = ensureFolder(db, targetLibId, move.targetFolderId, move.newFolderTitle);
      db = ensured.db;

      let cardChanged = false;
      if (card.libraryId !== targetLibId) {
        db = moveCardToLibrary(db, card.id, targetLibId);
        cardChanged = true;
      }
      const latestCard = db.cards.find((c) => c.id === card.id);
      if (latestCard && (latestCard.folderId ?? null) !== ensured.folderId) {
        db = moveCardToFolder(db, card.id, ensured.folderId);
        cardChanged = true;
      }
      if (cardChanged) {
        movedCount += 1;
        lastLibraryId = targetLibId;
      }
    }

    return {
      db,
      changed: movedCount > 0,
      summary: movedCount > 0 ? `已整理 ${movedCount} 张卡片归属` : '卡片归属未发生变化',
      createdCardIds,
      createdLibraryIds,
      createdViewIds,
      affectedLibraryId: lastLibraryId,
    };
  }

  // -------------------------------------------------------------------------
  // 6) 视图全能力编排（白板 / 导图 / 看板）
  // -------------------------------------------------------------------------
  if (proposal.kind === 'organize_view') {
    const view = db.views.find((v) => v.id === proposal.viewId);
    if (!view) {
      return {
        db,
        changed: false,
        summary: '目标视图不存在',
        createdCardIds,
        createdLibraryIds,
        createdViewIds,
      };
    }
    let opsCount = 0;
    const selectedSet = options.selectedIds ? new Set(options.selectedIds) : null;
    const allowItem = (id: string) => !selectedSet || selectedSet.has(id);

    if (view.viewType === 'board') {
      // 6a. 更新已有分区（重命名 / 改色）
      for (const upd of proposal.updateSections ?? []) {
        if (!allowItem(`updateSection:${upd.sectionId}`)) continue;
        if (upd.title) {
          const next = renameBoardSection(db, upd.sectionId, upd.title);
          if (next !== db) {
            db = next;
            opsCount += 1;
          }
        }
        if (upd.color) {
          const next = updateBoardSection(db, upd.sectionId, { color: upd.color });
          if (next !== db) {
            db = next;
            opsCount += 1;
          }
        }
      }

      // 6b. 删除指定分区（支持 selectedIds 逐项取消勾选）
      for (const secId of proposal.deleteSectionIds ?? []) {
        if (!allowItem(`deleteSection:${secId}`)) continue;
        const next = deleteBoardSection(db, secId);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }

      // 6c. 删除指定连线（支持 selectedIds 逐项取消勾选）
      for (const edgeId of proposal.removeEdgeIds ?? []) {
        if (!allowItem(`removeEdge:${edgeId}`)) continue;
        const next = removeBoardEdge(db, view.id, edgeId);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }

      // 6d. 新建分区并把卡片放入分区（修复：传 sectionId 而非 parentItemId！）
      const existingSections = db.viewItems.filter(isViewSectionItem).filter((item) => item.viewId === view.id);
      const baseY =
        existingSections.length > 0
          ? Math.max(...existingSections.map((s) => sectionRect(s).y + sectionRect(s).height)) + 48
          : 48;

      const cardItemIdByCardId = new Map<string, string>();
      for (const item of db.viewItems) {
        if (item.viewId === view.id && isViewCardItem(item)) {
          cardItemIdByCardId.set(item.cardId, item.id);
        }
      }

      const sections = proposal.sections ?? [];
      for (let sIdx = 0; sIdx < sections.length; sIdx += 1) {
        const spec = sections[sIdx];
        const secX = 48 + (sIdx % 3) * 356;
        const secY = baseY + Math.floor(sIdx / 3) * 320;
        const created = createBoardSection(db, {
          viewId: view.id,
          title: spec.title,
          x: secX,
          y: secY,
          width: 320,
          height: Math.max(240, SECTION_HEADER_HEIGHT + SECTION_PADDING * 2 + spec.cardIds.length * 116),
          color: spec.color ?? 'slate',
        });
        db = created.db;
        const section = created.section;
        if (!section) continue;
        opsCount += 1;

        for (let cIdx = 0; cIdx < spec.cardIds.length; cIdx += 1) {
          const cardId = spec.cardIds[cIdx];
          if (!db.cards.some((c) => c.id === cardId && c.triageStatus !== 'trashed')) continue;
          const cardX = secX + SECTION_PADDING;
          const cardY = secY + SECTION_HEADER_HEIGHT + SECTION_PADDING + cIdx * 112;
          const existingItemId = cardItemIdByCardId.get(cardId);
          if (existingItemId) {
            db = moveBoardItemToSection(db, existingItemId, section.id, cardX, cardY);
          } else {
            const mounted = mountCardToView(db, view.id, cardId, {
              sectionId: section.id,
              x: cardX,
              y: cardY,
            });
            db = mounted.db;
            if (mounted.item) cardItemIdByCardId.set(cardId, mounted.item.id);
          }
          const card = db.cards.find((c) => c.id === cardId);
          if (card && card.libraryId === UNCATEGORIZED_LIB_ID && view.libraryId !== UNCATEGORIZED_LIB_ID) {
            db = moveCardToLibrary(db, cardId, view.libraryId);
          }
          opsCount += 1;
        }
      }

      // 6e. 将卡片归入已有分区或移出分区
      for (const assign of proposal.assignToSections ?? []) {
        if (!db.cards.some((c) => c.id === assign.cardId && c.triageStatus !== 'trashed')) continue;
        let targetSecId: string | null = assign.sectionId ?? null;
        if (targetSecId === null && assign.sectionTitle) {
          const ensured = ensureBoardSectionByTitle(db, view.id, assign.sectionTitle);
          db = ensured.db;
          targetSecId = ensured.sectionId;
        }
        const existingItemId = cardItemIdByCardId.get(assign.cardId);
        if (existingItemId) {
          const next = moveBoardItemToSection(db, existingItemId, targetSecId);
          if (next !== db) {
            db = next;
            opsCount += 1;
          }
        } else {
          const mounted = mountCardToView(db, view.id, assign.cardId, {
            ...(targetSecId ? { sectionId: targetSecId } : {}),
          });
          if (mounted.reason === 'ok' && mounted.item) {
            db = mounted.db;
            cardItemIdByCardId.set(assign.cardId, mounted.item.id);
            opsCount += 1;
          }
        }
      }

      // 6f. 建立语义关系连线
      for (const edge of proposal.edges ?? []) {
        let fromItemId = cardItemIdByCardId.get(edge.fromCardId);
        let toItemId = cardItemIdByCardId.get(edge.toCardId);
        if (!fromItemId && db.cards.some((c) => c.id === edge.fromCardId && c.triageStatus !== 'trashed')) {
          const mounted = mountCardToView(db, view.id, edge.fromCardId);
          db = mounted.db;
          fromItemId = mounted.item?.id;
          if (fromItemId) cardItemIdByCardId.set(edge.fromCardId, fromItemId);
        }
        if (!toItemId && db.cards.some((c) => c.id === edge.toCardId && c.triageStatus !== 'trashed')) {
          const mounted = mountCardToView(db, view.id, edge.toCardId);
          db = mounted.db;
          toItemId = mounted.item?.id;
          if (toItemId) cardItemIdByCardId.set(edge.toCardId, toItemId);
        }
        if (fromItemId && toItemId && fromItemId !== toItemId) {
          const next = addBoardEdge(db, view.id, fromItemId, toItemId, edge.label ? { label: edge.label } : {});
          if (next !== db) {
            db = next;
            opsCount += 1;
          }
        }
      }
    } else if (view.viewType === 'mindmap') {
      // 重命名已有分支
      for (const ren of proposal.renameNodes ?? []) {
        const next = renameViewNode(db, ren.nodeId, ren.title);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }
      // 删除非根分支（支持 selectedIds 逐项取消勾选）
      for (const nodeId of proposal.deleteNodeIds ?? []) {
        if (!allowItem(`deleteNode:${nodeId}`)) continue;
        const next = deleteViewNode(db, nodeId);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }

      const root = db.viewItems.find(
        (item) => item.viewId === view.id && isViewNodeItem(item) && item.parentItemId === null,
      );
      if (root) {
        const nodeIdByTitle = new Map<string, string>();
        for (const item of db.viewItems) {
          if (item.viewId === view.id && isViewNodeItem(item)) {
            nodeIdByTitle.set(item.title, item.id);
          }
        }

        for (const branch of proposal.branches ?? []) {
          let parentId = root.id;
          if (branch.parentNodeId && db.viewItems.some((i) => i.id === branch.parentNodeId && i.viewId === view.id)) {
            parentId = branch.parentNodeId;
          } else if (branch.parentBranchTitle) {
            const byTitle = nodeIdByTitle.get(branch.parentBranchTitle);
            if (byTitle) parentId = byTitle;
          }

          let branchNodeId = nodeIdByTitle.get(branch.title);
          if (!branchNodeId) {
            const created = addViewNode(db, {
              viewId: view.id,
              parentItemId: parentId,
              title: branch.title,
            });
            db = created.db;
            if (!created.node) continue;
            branchNodeId = created.node.id;
            nodeIdByTitle.set(branch.title, branchNodeId);
            opsCount += 1;
          }

          for (const cardId of branch.cardIds) {
            if (!db.cards.some((c) => c.id === cardId && c.triageStatus !== 'trashed')) continue;
            const existing = db.viewItems.find(
              (item) => item.viewId === view.id && isViewCardItem(item) && item.cardId === cardId,
            );
            if (existing) {
              const next = moveViewCardToNode(db, existing.id, branchNodeId);
              if (next !== db) {
                db = next;
                opsCount += 1;
              }
            } else {
              const mounted = mountCardToView(db, view.id, cardId, { parentItemId: branchNodeId });
              if (mounted.reason === 'ok') {
                db = mounted.db;
                opsCount += 1;
              }
            }
          }
        }
      }
    } else if (view.viewType === 'kanban') {
      // 重命名列
      for (const ren of proposal.renameColumns ?? []) {
        const next = renameViewColumn(db, view.id, ren.from, ren.to);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }
      // 新增列
      for (const col of proposal.addColumns ?? []) {
        const next = addViewColumn(db, view.id, col.title);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
        if (col.isTodo) {
          const todoNext = setKanbanColumnKind(db, view.id, col.title, 'todo');
          if (todoNext !== db) {
            db = todoNext;
            opsCount += 1;
          }
        }
      }
      // 切换待办列属性
      for (const todoSpec of proposal.setColumnTodo ?? []) {
        const next = setKanbanColumnKind(db, view.id, todoSpec.columnKey, todoSpec.isTodo ? 'todo' : null);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }
      // 删除列（先清理 columnMeta 防止不变量残留；支持 selectedIds 逐项取消勾选）
      for (const colKey of proposal.removeColumns ?? []) {
        if (!allowItem(`removeColumn:${colKey}`)) continue;
        const currentView = db.views.find((v) => v.id === view.id);
        if (!currentView || viewColumns(currentView).length <= 1) continue;
        if (!viewColumns(currentView).includes(colKey)) continue;
        db = setKanbanColumnKind(db, view.id, colKey, null);
        const next = removeViewColumn(db, view.id, colKey);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }
      // 卡片换列 / 挂载 / 勾选完成
      for (const move of proposal.kanbanMoves ?? []) {
        if (!db.cards.some((c) => c.id === move.cardId && c.triageStatus !== 'trashed')) continue;
        const latestView = db.views.find((v) => v.id === view.id) ?? view;
        const cols = viewColumns(latestView);
        const col = cols.includes(move.columnKey) ? move.columnKey : cols[0];
        let item = db.viewItems.find(
          (vi) => vi.viewId === view.id && isViewCardItem(vi) && vi.cardId === move.cardId,
        );
        if (item) {
          const next = moveKanbanCard(db, item.id, col);
          if (next !== db) {
            db = next;
            opsCount += 1;
          }
        } else {
          const mounted = mountCardToView(db, view.id, move.cardId, { columnKey: col });
          if (mounted.reason === 'ok' && mounted.item) {
            db = mounted.db;
            item = mounted.item;
            opsCount += 1;
          }
        }
        if (item && typeof move.markDone === 'boolean') {
          const refreshedView = db.views.find((v) => v.id === view.id);
          const refreshedItem = db.viewItems.find((vi) => vi.id === item!.id && isViewCardItem(vi));
          if (refreshedView && refreshedItem && isViewCardItem(refreshedItem) && isTodoColumn(refreshedView, col)) {
            const currentlyDone = typeof refreshedItem.doneAt === 'number';
            if (currentlyDone !== move.markDone) {
              db = toggleKanbanTodo(db, refreshedItem.id);
              opsCount += 1;
            }
          }
        }
      }
      // 待办列快速加待办
      for (const todo of proposal.addTodos ?? []) {
        const latestView = db.views.find((v) => v.id === view.id);
        if (!latestView) continue;
        if (!viewColumns(latestView).includes(todo.columnKey)) {
          db = addViewColumn(db, view.id, todo.columnKey);
        }
        const afterColView = db.views.find((v) => v.id === view.id);
        if (afterColView && !isTodoColumn(afterColView, todo.columnKey)) {
          db = setKanbanColumnKind(db, view.id, todo.columnKey, 'todo');
        }
        const added = addKanbanTodo(db, view.id, todo.columnKey, todo.title);
        if (added.card) {
          db = added.db;
          createdCardIds.push(added.card.id);
          opsCount += 1;
        }
      }
    }

    // 通用：从该视图移出卡片
    for (const cardId of proposal.unmountCardIds ?? []) {
      const existing = db.viewItems.find(
        (item) => item.viewId === view.id && isViewCardItem(item) && item.cardId === cardId,
      );
      if (existing) {
        const next = unmountViewItem(db, existing.id);
        if (next !== db) {
          db = next;
          opsCount += 1;
        }
      }
    }

    return {
      db,
      changed: opsCount > 0,
      summary: opsCount > 0 ? `已应用到「${view.title}」` : '视图未发生变化',
      createdCardIds,
      createdLibraryIds,
      createdViewIds,
      affectedViewId: view.id,
    };
  }

  // -------------------------------------------------------------------------
  // 7) AI 工匠卡片（对比表 / 活体交互卡）
  // -------------------------------------------------------------------------
  if (proposal.kind === 'craft_card') {
    const targetLibId = db.libraries.some((l) => l.id === options.defaultLibraryId)
      ? options.defaultLibraryId
      : UNCATEGORIZED_LIB_ID;
    const validFolderId =
      options.defaultFolderId &&
      db.libraries.find((l) => l.id === targetLibId)?.folders?.some((f) => f.id === options.defaultFolderId)
        ? options.defaultFolderId
        : null;

    if (proposal.output === 'table' && proposal.tableDraft) {
      const card = makeNoteCardFromTable({
        title: proposal.tableDraft.title,
        columns: proposal.tableDraft.columns,
        rows: proposal.tableDraft.rows,
        authorType: 'ai_synthesized',
        aiMeta: {
          prompt: proposal.prompt || proposal.tableDraft.title,
          sourceCardIds: proposal.sourceCardIds,
          model: proposal.model || 'local-crystal',
        },
        libraryId: targetLibId,
        folderId: validFolderId,
      });
      db = insertCard(db, card);
      createdCardIds.push(card.id);
      return {
        db,
        changed: true,
        summary: `已生成对比表文档「${proposal.tableDraft.title}」`,
        createdCardIds,
        createdLibraryIds,
        createdViewIds,
        affectedLibraryId: targetLibId,
      };
    }

    if (proposal.output === 'interactive' && proposal.interactivePayload) {
      const payload = proposal.interactivePayload;
      const card = makeInteractiveCard({
        title: payload.title,
        widgetType: payload.widgetType,
        state: payload.state,
        prompt: payload.prompt,
        items: payload.customConfig?.items,
        customConfig: payload.customConfig,
        generator: payload.customConfig?.generator,
        authorType: 'ai_synthesized',
        aiMeta: {
          prompt: proposal.prompt || payload.title,
          sourceCardIds: proposal.sourceCardIds,
          model: proposal.model || 'local-crystal',
        },
        libraryId: targetLibId,
        folderId: validFolderId,
      });
      db = insertCard(db, card);
      createdCardIds.push(card.id);

      const tableTargets = proposal.sourceCardIds
        .map((id) => db.cards.find((c) => c.id === id && c.triageStatus !== 'trashed'))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .filter((item) => item.cardType === 'note')
        .map((item) => ({ card: item, block: listTableBlocks(item.payload.doc.blocks)[0] }))
        .filter((entry) => entry.block);
      if (tableTargets.length === 1) {
        db = addBinding(db, card.id, tableTargets[0].card.id, 'read_write', tableTargets[0].block?.id);
      }
      return {
        db,
        changed: true,
        summary: `已生成活体交互卡「${payload.title}」`,
        createdCardIds,
        createdLibraryIds,
        createdViewIds,
        affectedLibraryId: targetLibId,
      };
    }
  }

  return {
    db,
    changed: false,
    summary: '没有可执行的操作',
    createdCardIds,
    createdLibraryIds,
    createdViewIds,
  };
}
