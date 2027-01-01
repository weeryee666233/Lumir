import {
  SECTION_COLORS,
  UNCATEGORIZED_LIB_ID,
  isNoteCard,
  isViewNodeItem,
  isViewSectionItem,
  type CrystalDb,
  type SectionColor,
  type ViewType,
} from '../../domain/types';
import type {
  AiWorkspaceContext,
} from '../retrieval';
import {
  normalizeTagName,
} from '../../domain/richdoc';
import {
  selectTagCounts,
} from '../../domain/selectors';
import {
  parseInteractivePayload,
  parseTablePayload,
} from '../deepseek';
import type { AiProposal, CraftCardProposal, CreateCardsProposal, MountCardsProposal, OrganizeCardsProposal, OrganizeViewProposal, ProposedBoardCardAssignment, ProposedBoardEdge, ProposedBoardSection, ProposedBoardSectionUpdate, ProposedCardDraft, ProposedCardMount, ProposedCardMove, ProposedCardUpdate, ProposedKanbanColumnRename, ProposedKanbanColumnSpec, ProposedKanbanColumnTodo, ProposedKanbanMove, ProposedKanbanTodoAdd, ProposedMindmapBranch, ProposedMindmapNodeRename, TagOpItem, TagOpsProposal, UpdateCardsProposal, WorkspaceOpItem, WorkspaceOpsProposal } from './types';
import { nextLocalId } from './tools';

// ---------------------------------------------------------------------------
// 提案参数净化（模型输出一律不可信，全部按领域约束校验）
// ---------------------------------------------------------------------------

export function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function resolveValidLibraryId(db: CrystalDb, rawId: unknown, fallbackId: string): string {
  if (typeof rawId === 'string' && db.libraries.some((lib) => lib.id === rawId)) {
    return rawId;
  }
  if (typeof rawId === 'string' && rawId.trim()) {
    const byTitle = db.libraries.find((lib) => lib.title === rawId.trim());
    if (byTitle) return byTitle.id;
  }
  return db.libraries.some((lib) => lib.id === fallbackId) ? fallbackId : UNCATEGORIZED_LIB_ID;
}

function resolveValidFolderId(db: CrystalDb, libraryId: string, rawFolderId: unknown): string | null {
  if (typeof rawFolderId !== 'string' || !rawFolderId.trim()) return null;
  const lib = db.libraries.find((l) => l.id === libraryId);
  const found = lib?.folders?.find((f) => f.id === rawFolderId || f.title === rawFolderId.trim());
  return found ? found.id : null;
}

export function resolveValidView(db: CrystalDb, rawIdOrTitle: unknown, fallbackViewId?: string | null) {
  if (typeof rawIdOrTitle === 'string' && rawIdOrTitle.trim()) {
    const byId = db.views.find((v) => v.id === rawIdOrTitle.trim());
    if (byId) return byId;
    const byTitle = db.views.find((v) => v.title === rawIdOrTitle.trim());
    if (byTitle) return byTitle;
  }
  if (fallbackViewId) {
    return db.views.find((v) => v.id === fallbackViewId);
  }
  return undefined;
}

function parseViewType(raw: unknown): ViewType | null {
  if (raw === 'board' || raw === 'mindmap' || raw === 'kanban') return raw;
  if (typeof raw === 'string') {
    if (/白板/.test(raw)) return 'board';
    if (/导图/.test(raw)) return 'mindmap';
    if (/看板/.test(raw)) return 'kanban';
  }
  return null;
}

function sanitizeStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeProposalFromTool(
  toolName: string,
  args: Record<string, unknown>,
  db: CrystalDb,
  context: AiWorkspaceContext,
  prompt: string,
  model: string,
): { proposal: AiProposal | null; toolReply: string } {
  const cardById = new Map(db.cards.filter((c) => c.triageStatus !== 'trashed').map((c) => [c.id, c]));
  const defaultLibId =
    db.prefs.captureTarget === 'inbox' ? UNCATEGORIZED_LIB_ID : context.currentLibraryId;
  const firstUserLibId =
    db.libraries.find((l) => !l.isSystem && l.id === context.currentLibraryId)?.id ??
    db.libraries.find((l) => !l.isSystem)?.id;

  if (toolName === 'propose_workspace_ops') {
    const rawOps = Array.isArray(args.ops) ? args.ops : [];
    const ops: WorkspaceOpItem[] = [];
    const pendingNewLibTitles = new Set<string>();

    for (const entry of rawOps.slice(0, 20)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const opType = typeof item.op === 'string' ? item.op : '';

      if (opType === 'create_library') {
        const title = typeof item.title === 'string' ? item.title.trim().slice(0, 32) : '';
        if (!title) continue;
        pendingNewLibTitles.add(title);
        const icon =
          typeof item.icon === 'string' && item.icon.trim()
            ? item.icon.trim().slice(0, 4)
            : undefined;
        const folders = sanitizeStringList(item.folders, 10, 32);
        const rawViews = Array.isArray(item.views) ? item.views : [];
        const views: NonNullable<Extract<WorkspaceOpItem, { op: 'create_library' }>['views']> = [];
        for (const v of rawViews.slice(0, 6)) {
          if (!v || typeof v !== 'object') continue;
          const vr = v as Record<string, unknown>;
          const vt = parseViewType(vr.viewType);
          const vTitle = typeof vr.title === 'string' ? vr.title.trim().slice(0, 32) : '';
          if (!vt || !vTitle) continue;
          const cols = vt === 'kanban' ? sanitizeStringList(vr.columns, 10, 24) : [];
          const todoCols = vt === 'kanban' ? sanitizeStringList(vr.todoColumns, 10, 24) : [];
          views.push({
            title: vTitle,
            viewType: vt,
            ...(cols.length > 0 ? { columns: cols } : {}),
            ...(todoCols.length > 0 ? { todoColumns: todoCols } : {}),
          });
        }
        ops.push({
          id: nextLocalId('op'),
          op: 'create_library',
          title,
          ...(icon ? { icon } : {}),
          ...(folders.length > 0 ? { folders } : {}),
          ...(views.length > 0 ? { views } : {}),
        });
      } else if (opType === 'rename_library') {
        const libId = typeof item.libraryId === 'string' ? item.libraryId : '';
        const lib = db.libraries.find((l) => l.id === libId && !l.isSystem);
        const title = typeof item.title === 'string' ? item.title.trim().slice(0, 32) : '';
        if (!lib || !title || lib.title === title) continue;
        ops.push({ id: nextLocalId('op'), op: 'rename_library', libraryId: lib.id, title });
      } else if (opType === 'create_folder') {
        const title = typeof item.title === 'string' ? item.title.trim().slice(0, 32) : '';
        if (!title) continue;
        const rawLibTitle = typeof item.libraryTitle === 'string' ? item.libraryTitle.trim() : '';
        const matchedExisting =
          (typeof item.libraryId === 'string' && db.libraries.find((l) => l.id === item.libraryId)) ||
          (rawLibTitle && db.libraries.find((l) => l.title === rawLibTitle)) ||
          undefined;
        if (matchedExisting) {
          ops.push({
            id: nextLocalId('op'),
            op: 'create_folder',
            libraryId: matchedExisting.id,
            title,
          });
        } else if (rawLibTitle && pendingNewLibTitles.has(rawLibTitle)) {
          ops.push({
            id: nextLocalId('op'),
            op: 'create_folder',
            libraryTitle: rawLibTitle,
            title,
          });
        } else {
          ops.push({
            id: nextLocalId('op'),
            op: 'create_folder',
            libraryId: context.currentLibraryId,
            title,
          });
        }
      } else if (opType === 'rename_folder') {
        const lib = db.libraries.find((l) => l.id === item.libraryId);
        const folder = lib?.folders?.find((f) => f.id === item.folderId);
        const title = typeof item.title === 'string' ? item.title.trim().slice(0, 32) : '';
        if (!lib || !folder || !title || folder.title === title) continue;
        ops.push({
          id: nextLocalId('op'),
          op: 'rename_folder',
          libraryId: lib.id,
          folderId: folder.id,
          title,
        });
      } else if (opType === 'delete_folder') {
        const lib = db.libraries.find((l) => l.id === item.libraryId);
        const folder = lib?.folders?.find((f) => f.id === item.folderId);
        if (!lib || !folder) continue;
        ops.push({
          id: nextLocalId('op'),
          op: 'delete_folder',
          libraryId: lib.id,
          folderId: folder.id,
        });
      } else if (opType === 'create_view') {
        const viewType = parseViewType(item.viewType);
        const title = typeof item.title === 'string' ? item.title.trim().slice(0, 32) : '';
        if (!viewType || !title) continue;
        const rawLibTitle = typeof item.libraryTitle === 'string' ? item.libraryTitle.trim() : '';
        const matchedLib =
          (typeof item.libraryId === 'string' &&
            db.libraries.find((l) => l.id === item.libraryId && !l.isSystem)) ||
          (rawLibTitle && db.libraries.find((l) => l.title === rawLibTitle && !l.isSystem)) ||
          undefined;
        const columns = viewType === 'kanban' ? sanitizeStringList(item.columns, 10, 24) : [];
        const todoColumns = viewType === 'kanban' ? sanitizeStringList(item.todoColumns, 10, 24) : [];
        if (matchedLib) {
          ops.push({
            id: nextLocalId('op'),
            op: 'create_view',
            libraryId: matchedLib.id,
            title,
            viewType,
            ...(columns.length > 0 ? { columns } : {}),
            ...(todoColumns.length > 0 ? { todoColumns } : {}),
          });
        } else if (rawLibTitle && pendingNewLibTitles.has(rawLibTitle)) {
          ops.push({
            id: nextLocalId('op'),
            op: 'create_view',
            libraryTitle: rawLibTitle,
            title,
            viewType,
            ...(columns.length > 0 ? { columns } : {}),
            ...(todoColumns.length > 0 ? { todoColumns } : {}),
          });
        } else if (firstUserLibId) {
          ops.push({
            id: nextLocalId('op'),
            op: 'create_view',
            libraryId: firstUserLibId,
            title,
            viewType,
            ...(columns.length > 0 ? { columns } : {}),
            ...(todoColumns.length > 0 ? { todoColumns } : {}),
          });
        }
      } else if (opType === 'rename_view') {
        const view = resolveValidView(db, item.viewId);
        const title = typeof item.title === 'string' ? item.title.trim().slice(0, 32) : '';
        if (!view || !title || view.title === title) continue;
        ops.push({ id: nextLocalId('op'), op: 'rename_view', viewId: view.id, title });
      } else if (opType === 'delete_view') {
        const view = resolveValidView(db, item.viewId);
        if (!view) continue;
        ops.push({ id: nextLocalId('op'), op: 'delete_view', viewId: view.id });
      } else if (opType === 'board_to_mindmap') {
        const view = resolveValidView(db, item.viewId, context.currentViewId);
        if (!view || view.viewType !== 'board') continue;
        ops.push({ id: nextLocalId('op'), op: 'board_to_mindmap', viewId: view.id });
      } else if (opType === 'mindmap_to_board') {
        const view = resolveValidView(db, item.viewId, context.currentViewId);
        if (!view || view.viewType !== 'mindmap') continue;
        ops.push({ id: nextLocalId('op'), op: 'mindmap_to_board', viewId: view.id });
      }
    }

    if (ops.length === 0) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '没有有效的工作台操作项' }) };
    }
    const proposal: WorkspaceOpsProposal = {
      id: nextLocalId('prop'),
      kind: 'workspace_ops',
      title:
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 60)
          : `执行 ${ops.length} 项空间结构变更`,
      summary:
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim().slice(0, 140)
          : '确认后原子生效，支持一键撤销。',
      ops,
    };
    return { proposal, toolReply: JSON.stringify({ ok: true, proposalId: proposal.id, opCount: ops.length }) };
  }

  if (toolName === 'propose_mount_cards') {
    const rawMounts = Array.isArray(args.mounts) ? args.mounts : [];
    const seen = new Set<string>();
    const mounts: ProposedCardMount[] = [];

    for (const entry of rawMounts.slice(0, 30)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const cardId = typeof item.cardId === 'string' ? item.cardId : '';
      if (!cardById.has(cardId)) continue;
      const view = resolveValidView(db, item.viewId, context.currentViewId);
      if (!view) continue;
      const action: 'mount' | 'unmount' = item.action === 'unmount' ? 'unmount' : 'mount';
      const dedupeKey = `${action}::${view.id}::${cardId}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const sectionId =
        view.viewType === 'board' &&
        typeof item.sectionId === 'string' &&
        db.viewItems.some((vi) => vi.viewId === view.id && isViewSectionItem(vi) && vi.id === item.sectionId)
          ? item.sectionId
          : undefined;
      const sectionTitle =
        view.viewType === 'board' && !sectionId && typeof item.sectionTitle === 'string' && item.sectionTitle.trim()
          ? item.sectionTitle.trim().slice(0, 28)
          : undefined;

      const nodeId =
        view.viewType === 'mindmap' &&
        typeof item.nodeId === 'string' &&
        db.viewItems.some((vi) => vi.viewId === view.id && isViewNodeItem(vi) && vi.id === item.nodeId)
          ? item.nodeId
          : undefined;
      const branchTitle =
        view.viewType === 'mindmap' && !nodeId && typeof item.branchTitle === 'string' && item.branchTitle.trim()
          ? item.branchTitle.trim().slice(0, 28)
          : undefined;

      const columnKey =
        view.viewType === 'kanban' && typeof item.columnKey === 'string' && item.columnKey.trim()
          ? item.columnKey.trim().slice(0, 24)
          : undefined;

      const reason =
        typeof item.reason === 'string' && item.reason.trim()
          ? item.reason.trim().slice(0, 32)
          : undefined;

      mounts.push({
        id: nextLocalId('mnt'),
        action,
        cardId,
        viewId: view.id,
        ...(sectionId ? { sectionId } : {}),
        ...(sectionTitle ? { sectionTitle } : {}),
        ...(nodeId ? { nodeId } : {}),
        ...(branchTitle ? { branchTitle } : {}),
        ...(columnKey ? { columnKey } : {}),
        ...(reason ? { reason } : {}),
      });
    }

    if (mounts.length === 0) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '没有有效的卡片挂载/移出项' }) };
    }
    const proposal: MountCardsProposal = {
      id: nextLocalId('prop'),
      kind: 'mount_cards',
      title:
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 60)
          : `挂载 ${mounts.length} 张卡片到视图`,
      summary:
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim().slice(0, 140)
          : '卡片本体保留在原主库，仅建立视图投影，支持一键撤销。',
      mounts,
    };
    return {
      proposal,
      toolReply: JSON.stringify({ ok: true, proposalId: proposal.id, mountCount: mounts.length }),
    };
  }

  if (toolName === 'propose_update_cards') {
    const rawUpdates = Array.isArray(args.updates) ? args.updates : [];
    const seen = new Set<string>();
    const updates: ProposedCardUpdate[] = [];
    for (const entry of rawUpdates.slice(0, 30)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const cardId = typeof item.cardId === 'string' ? item.cardId : '';
      const card = cardById.get(cardId);
      if (!card || seen.has(cardId)) continue;
      const pinned = typeof item.pinned === 'boolean' ? item.pinned : undefined;
      const addTags = sanitizeStringList(item.addTags, 6, 24)
        .map((t) => normalizeTagName(t))
        .filter(Boolean);
      const removeTags = sanitizeStringList(item.removeTags, 6, 24)
        .map((t) => normalizeTagName(t))
        .filter(Boolean);
      const appendMarkdown =
        isNoteCard(card) && typeof item.appendMarkdown === 'string' && item.appendMarkdown.trim()
          ? item.appendMarkdown.trim().slice(0, 1200)
          : undefined;
      if (pinned === undefined && addTags.length === 0 && removeTags.length === 0 && !appendMarkdown) continue;
      seen.add(cardId);
      updates.push({
        id: nextLocalId('upd'),
        cardId,
        ...(pinned !== undefined ? { pinned } : {}),
        ...(addTags.length > 0 ? { addTags } : {}),
        ...(removeTags.length > 0 ? { removeTags } : {}),
        ...(appendMarkdown ? { appendMarkdown } : {}),
        ...(typeof item.reason === 'string' && item.reason.trim()
          ? { reason: item.reason.trim().slice(0, 32) }
          : {}),
      });
    }
    if (updates.length === 0) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '没有有效的卡片更新项' }) };
    }
    const proposal: UpdateCardsProposal = {
      id: nextLocalId('prop'),
      kind: 'update_cards',
      title:
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 60)
          : `增强 ${updates.length} 张卡片`,
      summary:
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim().slice(0, 140)
          : '仅增删标签、置顶或补充要点，不破坏原有富文本格式。',
      updates,
    };
    return {
      proposal,
      toolReply: JSON.stringify({ ok: true, proposalId: proposal.id, updateCount: updates.length }),
    };
  }

  if (toolName === 'propose_tag_ops') {
    const rawOps = Array.isArray(args.ops) ? args.ops : [];
    const existingTagCounts = new Map(selectTagCounts(db).map((t) => [t.tag, t.count]));
    const ops: TagOpItem[] = [];
    const seen = new Set<string>();
    for (const entry of rawOps.slice(0, 20)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const reason =
        typeof item.reason === 'string' && item.reason.trim()
          ? item.reason.trim().slice(0, 32)
          : undefined;
      if (item.op === 'rename_tag') {
        const fromTag = typeof item.fromTag === 'string' ? normalizeTagName(item.fromTag) : '';
        const toTag = typeof item.toTag === 'string' ? normalizeTagName(item.toTag) : '';
        if (!fromTag || !toTag || fromTag === toTag || !existingTagCounts.has(fromTag)) continue;
        const key = `rename::${fromTag}::${toTag}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ops.push({ id: nextLocalId('tagop'), op: 'rename_tag', fromTag, toTag, ...(reason ? { reason } : {}) });
      } else if (item.op === 'delete_tag') {
        const tag = typeof item.tag === 'string' ? normalizeTagName(item.tag) : '';
        if (!tag || !existingTagCounts.has(tag)) continue;
        const key = `delete::${tag}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ops.push({ id: nextLocalId('tagop'), op: 'delete_tag', tag, ...(reason ? { reason } : {}) });
      }
    }
    if (ops.length === 0) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '没有有效的标签治理操作项' }) };
    }
    const proposal: TagOpsProposal = {
      id: nextLocalId('prop'),
      kind: 'tag_ops',
      title:
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 60)
          : `整理 ${ops.length} 项标签`,
      summary:
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim().slice(0, 140)
          : '确认后批量无损更新全部卡片正文，支持一键撤销。',
      ops,
    };
    return {
      proposal,
      toolReply: JSON.stringify({ ok: true, proposalId: proposal.id, opCount: ops.length }),
    };
  }

  if (toolName === 'propose_create_cards') {
    const rawCards = Array.isArray(args.cards) ? args.cards : [];
    const cards: ProposedCardDraft[] = [];
    for (const entry of rawCards.slice(0, 12)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const title = typeof item.title === 'string' ? item.title.trim().slice(0, 80) : '';
      const markdownRaw = typeof item.markdown === 'string' ? item.markdown.trim() : '';
      if (!title && !markdownRaw) continue;
      const finalTitle = title || markdownRaw.split('\n')[0].replace(/^#+\s*/, '').slice(0, 60);
      const finalMd = markdownRaw
        ? /^#\s+/.test(markdownRaw)
          ? markdownRaw
          : `# ${finalTitle}\n\n${markdownRaw}`
        : `# ${finalTitle}`;
      const newLibraryTitle =
        typeof item.newLibraryTitle === 'string' && item.newLibraryTitle.trim()
          ? item.newLibraryTitle.trim().slice(0, 32)
          : undefined;
      const targetLibraryId = resolveValidLibraryId(db, item.targetLibraryId, defaultLibId);
      const targetFolderId = newLibraryTitle
        ? null
        : resolveValidFolderId(db, targetLibraryId, item.targetFolderId);
      const newFolderTitle =
        !targetFolderId && typeof item.newFolderTitle === 'string' && item.newFolderTitle.trim()
          ? item.newFolderTitle.trim().slice(0, 24)
          : undefined;
      const validView = resolveValidView(db, item.mountToViewId);
      const sectionTitle =
        validView?.viewType === 'board' && typeof item.sectionTitle === 'string' && item.sectionTitle.trim()
          ? item.sectionTitle.trim().slice(0, 28)
          : undefined;
      const branchTitle =
        validView?.viewType === 'mindmap' && typeof item.branchTitle === 'string' && item.branchTitle.trim()
          ? item.branchTitle.trim().slice(0, 28)
          : undefined;
      const columnKey =
        validView?.viewType === 'kanban' && typeof item.columnKey === 'string' && item.columnKey.trim()
          ? item.columnKey.trim().slice(0, 24)
          : undefined;

      cards.push({
        id: nextLocalId('draft'),
        title: finalTitle,
        markdown: finalMd,
        targetLibraryId,
        ...(newLibraryTitle ? { newLibraryTitle } : {}),
        targetFolderId,
        ...(newFolderTitle ? { newFolderTitle } : {}),
        ...(validView ? { mountToViewId: validView.id } : {}),
        ...(sectionTitle ? { sectionTitle } : {}),
        ...(branchTitle ? { branchTitle } : {}),
        ...(columnKey ? { columnKey } : {}),
      });
    }
    if (cards.length === 0) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '没有可创建的有效卡片' }) };
    }
    const proposal: CreateCardsProposal = {
      id: nextLocalId('prop'),
      kind: 'create_cards',
      title:
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 60)
          : `结晶为 ${cards.length} 张卡片`,
      summary:
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim().slice(0, 140)
          : '确认后将自动写入对应主库与文件夹，支持一键撤销。',
      cards,
      prompt: prompt || 'Lumir AI 对话存卡',
      model,
      sourceCardIds: context.selectedCardIds.filter((id) => cardById.has(id)),
    };
    return {
      proposal,
      toolReply: JSON.stringify({ ok: true, proposalId: proposal.id, cardCount: cards.length }),
    };
  }

  if (toolName === 'propose_organize_cards') {
    const rawMoves = Array.isArray(args.moves) ? args.moves : [];
    const seen = new Set<string>();
    const moves: ProposedCardMove[] = [];
    for (const entry of rawMoves.slice(0, 40)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const cardId = typeof item.cardId === 'string' ? item.cardId : '';
      const card = cardById.get(cardId);
      if (!card || seen.has(cardId)) continue;
      seen.add(cardId);
      const newLibraryTitle =
        typeof item.newLibraryTitle === 'string' && item.newLibraryTitle.trim()
          ? item.newLibraryTitle.trim().slice(0, 32)
          : undefined;
      const targetLibraryId = resolveValidLibraryId(db, item.targetLibraryId, card.libraryId);
      const targetFolderId = newLibraryTitle
        ? null
        : resolveValidFolderId(db, targetLibraryId, item.targetFolderId);
      const newFolderTitle =
        !targetFolderId && typeof item.newFolderTitle === 'string' && item.newFolderTitle.trim()
          ? item.newFolderTitle.trim().slice(0, 24)
          : undefined;
      if (
        !newLibraryTitle &&
        targetLibraryId === card.libraryId &&
        (targetFolderId ?? null) === (card.folderId ?? null) &&
        !newFolderTitle
      ) {
        continue;
      }
      moves.push({
        cardId,
        targetLibraryId,
        ...(newLibraryTitle ? { newLibraryTitle } : {}),
        targetFolderId,
        ...(newFolderTitle ? { newFolderTitle } : {}),
        ...(typeof item.reason === 'string' && item.reason.trim()
          ? { reason: item.reason.trim().slice(0, 32) }
          : {}),
      });
    }
    if (moves.length === 0) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '没有需要变更归属的卡片' }) };
    }
    const proposal: OrganizeCardsProposal = {
      id: nextLocalId('prop'),
      kind: 'organize_cards',
      title:
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 60)
          : `整理 ${moves.length} 张卡片归属`,
      summary:
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim().slice(0, 140)
          : '勾选想要执行的条目，点击确认一次性归库并可撤销。',
      moves,
    };
    return {
      proposal,
      toolReply: JSON.stringify({ ok: true, proposalId: proposal.id, moveCount: moves.length }),
    };
  }

  if (toolName === 'propose_view_layout') {
    const view = resolveValidView(db, args.viewId, context.currentViewId);
    if (!view) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '未找到有效的目标视图' }) };
    }
    const validColor = (c: unknown): SectionColor =>
      typeof c === 'string' && (SECTION_COLORS as readonly string[]).includes(c)
        ? (c as SectionColor)
        : 'slate';

    const sections: ProposedBoardSection[] =
      view.viewType === 'board' && Array.isArray(args.sections)
        ? args.sections
            .slice(0, 10)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim().slice(0, 28) : '新分区';
              const cardIds = Array.isArray(rec.cardIds)
                ? rec.cardIds.filter((id): id is string => typeof id === 'string' && cardById.has(id))
                : [];
              return { title, color: validColor(rec.color), cardIds };
            })
            .filter((s) => s.cardIds.length > 0 || Boolean(s.title))
        : [];

    const existingSectionIds = new Set(
      db.viewItems.filter((vi) => vi.viewId === view.id && isViewSectionItem(vi)).map((vi) => vi.id),
    );
    const updateSections: ProposedBoardSectionUpdate[] =
      view.viewType === 'board' && Array.isArray(args.updateSections)
        ? args.updateSections
            .slice(0, 12)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const sectionId = typeof rec.sectionId === 'string' ? rec.sectionId : '';
              const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim().slice(0, 28) : undefined;
              const color =
                typeof rec.color === 'string' && (SECTION_COLORS as readonly string[]).includes(rec.color)
                  ? (rec.color as SectionColor)
                  : undefined;
              return { sectionId, ...(title ? { title } : {}), ...(color ? { color } : {}) };
            })
            .filter((u) => existingSectionIds.has(u.sectionId) && (u.title || u.color))
        : [];

    const deleteSectionIds: string[] =
      view.viewType === 'board' && Array.isArray(args.deleteSectionIds)
        ? args.deleteSectionIds.filter((id): id is string => typeof id === 'string' && existingSectionIds.has(id))
        : [];

    const assignToSections: ProposedBoardCardAssignment[] =
      view.viewType === 'board' && Array.isArray(args.assignToSections)
        ? args.assignToSections
            .slice(0, 30)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const cardId = typeof rec.cardId === 'string' ? rec.cardId : '';
              const sectionId =
                rec.sectionId === null
                  ? null
                  : typeof rec.sectionId === 'string' && existingSectionIds.has(rec.sectionId)
                    ? rec.sectionId
                    : undefined;
              const sectionTitle =
                typeof rec.sectionTitle === 'string' && rec.sectionTitle.trim()
                  ? rec.sectionTitle.trim().slice(0, 28)
                  : undefined;
              return {
                cardId,
                ...(sectionId !== undefined ? { sectionId } : {}),
                ...(sectionTitle ? { sectionTitle } : {}),
              };
            })
            .filter((a) => cardById.has(a.cardId) && (a.sectionId !== undefined || Boolean(a.sectionTitle)))
        : [];

    const edges: ProposedBoardEdge[] =
      view.viewType === 'board' && Array.isArray(args.edges)
        ? args.edges
            .slice(0, 20)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const fromCardId = typeof rec.fromCardId === 'string' ? rec.fromCardId : '';
              const toCardId = typeof rec.toCardId === 'string' ? rec.toCardId : '';
              const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 20) : undefined;
              return { fromCardId, toCardId, ...(label ? { label } : {}) };
            })
            .filter((e) => cardById.has(e.fromCardId) && cardById.has(e.toCardId) && e.fromCardId !== e.toCardId)
        : [];

    const existingEdgeIds = new Set((view.config?.edges ?? []).map((e) => e.id));
    const removeEdgeIds: string[] =
      view.viewType === 'board' && Array.isArray(args.removeEdgeIds)
        ? args.removeEdgeIds.filter((id): id is string => typeof id === 'string' && existingEdgeIds.has(id))
        : [];

    const existingNodeMap = new Map(
      db.viewItems.filter((vi) => vi.viewId === view.id && isViewNodeItem(vi)).map((vi) => [vi.id, vi]),
    );
    const branches: ProposedMindmapBranch[] =
      view.viewType === 'mindmap' && Array.isArray(args.branches)
        ? args.branches
            .slice(0, 14)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim().slice(0, 28) : '新分支';
              const parentNodeId =
                typeof rec.parentNodeId === 'string' && existingNodeMap.has(rec.parentNodeId)
                  ? rec.parentNodeId
                  : undefined;
              const parentBranchTitle =
                !parentNodeId && typeof rec.parentBranchTitle === 'string' && rec.parentBranchTitle.trim()
                  ? rec.parentBranchTitle.trim().slice(0, 28)
                  : undefined;
              const cardIds = Array.isArray(rec.cardIds)
                ? rec.cardIds.filter((id): id is string => typeof id === 'string' && cardById.has(id))
                : [];
              return {
                title,
                ...(parentNodeId ? { parentNodeId } : {}),
                ...(parentBranchTitle ? { parentBranchTitle } : {}),
                cardIds,
              };
            })
            .filter((b) => Boolean(b.title))
        : [];

    const renameNodes: ProposedMindmapNodeRename[] =
      view.viewType === 'mindmap' && Array.isArray(args.renameNodes)
        ? args.renameNodes
            .slice(0, 14)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const nodeId = typeof rec.nodeId === 'string' ? rec.nodeId : '';
              const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 28) : '';
              return { nodeId, title };
            })
            .filter((r) => existingNodeMap.has(r.nodeId) && Boolean(r.title))
        : [];

    const deleteNodeIds: string[] =
      view.viewType === 'mindmap' && Array.isArray(args.deleteNodeIds)
        ? args.deleteNodeIds.filter((id): id is string => {
            if (typeof id !== 'string') return false;
            const node = existingNodeMap.get(id);
            return Boolean(node && node.parentItemId !== null);
          })
        : [];

    const addColumns: ProposedKanbanColumnSpec[] =
      view.viewType === 'kanban' && Array.isArray(args.addColumns)
        ? args.addColumns
            .slice(0, 8)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 24) : '';
              return { title, ...(rec.isTodo === true ? { isTodo: true } : {}) };
            })
            .filter((c) => Boolean(c.title))
        : [];

    const renameColumns: ProposedKanbanColumnRename[] =
      view.viewType === 'kanban' && Array.isArray(args.renameColumns)
        ? args.renameColumns
            .slice(0, 8)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const from = typeof rec.from === 'string' ? rec.from.trim() : '';
              const to = typeof rec.to === 'string' ? rec.to.trim().slice(0, 24) : '';
              return { from, to };
            })
            .filter((r) => Boolean(r.from) && Boolean(r.to) && r.from !== r.to)
        : [];

    const removeColumns: string[] =
      view.viewType === 'kanban' ? sanitizeStringList(args.removeColumns, 8, 24) : [];

    const setColumnTodo: ProposedKanbanColumnTodo[] =
      view.viewType === 'kanban' && Array.isArray(args.setColumnTodo)
        ? args.setColumnTodo
            .slice(0, 8)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const columnKey = typeof rec.columnKey === 'string' ? rec.columnKey.trim() : '';
              return { columnKey, isTodo: Boolean(rec.isTodo) };
            })
            .filter((c) => Boolean(c.columnKey))
        : [];

    const kanbanMoves: ProposedKanbanMove[] =
      view.viewType === 'kanban' && Array.isArray(args.kanbanMoves)
        ? args.kanbanMoves
            .slice(0, 30)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const cardId = typeof rec.cardId === 'string' ? rec.cardId : '';
              const columnKey = typeof rec.columnKey === 'string' ? rec.columnKey.trim().slice(0, 24) : '';
              const markDone = typeof rec.markDone === 'boolean' ? rec.markDone : undefined;
              return { cardId, columnKey, ...(markDone !== undefined ? { markDone } : {}) };
            })
            .filter((m) => cardById.has(m.cardId) && Boolean(m.columnKey))
        : [];

    const addTodos: ProposedKanbanTodoAdd[] =
      view.viewType === 'kanban' && Array.isArray(args.addTodos)
        ? args.addTodos
            .slice(0, 12)
            .map((entry) => {
              const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
              const columnKey = typeof rec.columnKey === 'string' ? rec.columnKey.trim().slice(0, 24) : '';
              const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 80) : '';
              return { columnKey, title };
            })
            .filter((t) => Boolean(t.columnKey) && Boolean(t.title))
        : [];

    const unmountCardIds: string[] = Array.isArray(args.unmountCardIds)
      ? Array.from(
          new Set(args.unmountCardIds.filter((id): id is string => typeof id === 'string' && cardById.has(id))),
        ).slice(0, 30)
      : [];

    const hasOps =
      sections.length > 0 ||
      updateSections.length > 0 ||
      deleteSectionIds.length > 0 ||
      assignToSections.length > 0 ||
      edges.length > 0 ||
      removeEdgeIds.length > 0 ||
      branches.length > 0 ||
      renameNodes.length > 0 ||
      deleteNodeIds.length > 0 ||
      addColumns.length > 0 ||
      renameColumns.length > 0 ||
      removeColumns.length > 0 ||
      setColumnTodo.length > 0 ||
      kanbanMoves.length > 0 ||
      addTodos.length > 0 ||
      unmountCardIds.length > 0;

    if (!hasOps) {
      return { proposal: null, toolReply: JSON.stringify({ ok: false, error: '视图编排内容为空' }) };
    }

    const proposal: OrganizeViewProposal = {
      id: nextLocalId('prop'),
      kind: 'organize_view',
      title:
        typeof args.title === 'string' && args.title.trim()
          ? args.title.trim().slice(0, 60)
          : `编排「${view.title}」`,
      summary:
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim().slice(0, 140)
          : '确认后直接应用到视图，支持一键撤销。',
      viewId: view.id,
      ...(sections.length ? { sections } : {}),
      ...(updateSections.length ? { updateSections } : {}),
      ...(deleteSectionIds.length ? { deleteSectionIds } : {}),
      ...(assignToSections.length ? { assignToSections } : {}),
      ...(edges.length ? { edges } : {}),
      ...(removeEdgeIds.length ? { removeEdgeIds } : {}),
      ...(branches.length ? { branches } : {}),
      ...(renameNodes.length ? { renameNodes } : {}),
      ...(deleteNodeIds.length ? { deleteNodeIds } : {}),
      ...(addColumns.length ? { addColumns } : {}),
      ...(renameColumns.length ? { renameColumns } : {}),
      ...(removeColumns.length ? { removeColumns } : {}),
      ...(setColumnTodo.length ? { setColumnTodo } : {}),
      ...(kanbanMoves.length ? { kanbanMoves } : {}),
      ...(addTodos.length ? { addTodos } : {}),
      ...(unmountCardIds.length ? { unmountCardIds } : {}),
    };
    return { proposal, toolReply: JSON.stringify({ ok: true, proposalId: proposal.id }) };
  }

  if (toolName === 'propose_craft_card') {
    const output = args.output === 'interactive' ? 'interactive' : 'table';
    const sourceCardIds = Array.isArray(args.sourceCardIds)
      ? args.sourceCardIds.filter((id): id is string => typeof id === 'string' && cardById.has(id))
      : [];
    const fallbackTitle = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'AI 提炼卡片';
    try {
      if (output === 'table') {
        const tableDraft = parseTablePayload(args, fallbackTitle);
        const proposal: CraftCardProposal = {
          id: nextLocalId('prop'),
          kind: 'craft_card',
          title: tableDraft.title,
          summary: `对比表文档（${tableDraft.columns.length} 列 · ${tableDraft.rows.length} 行）· 带 AI 血统`,
          output: 'table',
          tableDraft,
          sourceCardIds,
          prompt: prompt || fallbackTitle,
          model,
        };
        return { proposal, toolReply: JSON.stringify({ ok: true, proposalId: proposal.id }) };
      }
      const interactivePayload = parseInteractivePayload(args, fallbackTitle);
      const widgetSummary =
        interactivePayload.widgetType === 'flashcard_deck'
          ? `主动回忆抽认卡（${interactivePayload.customConfig?.deck?.cards.length ?? 0} 题）`
          : interactivePayload.widgetType === 'formula_calculator'
            ? `通用参数模拟器（${interactivePayload.customConfig?.formula?.inputs.length ?? 0} 个参数）`
            : interactivePayload.widgetType === 'weighted_matrix'
              ? `多维加权矩阵（${interactivePayload.customConfig?.matrix?.dimensions.length ?? 0} 维 · ${interactivePayload.customConfig?.matrix?.options.length ?? 0} 方案）`
              : `活体多维权衡卡（${interactivePayload.customConfig?.items?.length ?? 0} 个方案）· 可绑定表格`;
      const proposal: CraftCardProposal = {
        id: nextLocalId('prop'),
        kind: 'craft_card',
        title: interactivePayload.title,
        summary: widgetSummary,
        output: 'interactive',
        interactivePayload,
        sourceCardIds,
        prompt: prompt || fallbackTitle,
        model,
      };
      return { proposal, toolReply: JSON.stringify({ ok: true, proposalId: proposal.id }) };
    } catch (error) {
      return {
        proposal: null,
        toolReply: JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : '工匠卡片结构不合法',
        }),
      };
    }
  }

  return { proposal: null, toolReply: JSON.stringify({ ok: false, error: `未知工具 ${toolName}` }) };
}
