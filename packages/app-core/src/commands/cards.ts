/**
 * 卡片编辑 / 属性 / 标签 / 回收站 / PDF 摘录 / 表格绑定领域命令切片（Desktop & Mobile 共享）。
 */

import {
  addTagsToCards as addTagsToCardsOp,
  appendRowToBoundTable,
  appendTableRow,
  createPdfExcerptCard as createPdfExcerptCardOp,
  deleteTag as deleteTagOp,
  insertCard,
  linkUnlinkedMention as linkUnlinkedMentionOp,
  makeRichNoteCard,
  purgeTrashedCards as purgeTrashedCardsOp,
  removeCardsBatch,
  removeTagFromCards as removeTagFromCardsOp,
  renameLibrary as renameLibraryOp,
  renameTag as renameTagOp,
  renameView as renameViewOp,
  restoreCardsBatch,
  setCardPinned as setCardPinnedOp,
  setCardTitleStyle as setCardTitleStyleOp,
  setLibraryIcon as setLibraryIconOp,
  setPdfViewPage as setPdfViewPageOp,
  updateCardDoc as updateCardDocOp,
  updateCardMeta as updateCardMetaOp,
  updateInteractivePayload as updateInteractivePayloadOp,
  updateLibraryPropertySchema as updateLibraryPropertySchemaOp,
  updateTableCell as updateTableCellOp,
  updateWidgetState as updateWidgetStateOp,
} from '@lumir/core/domain/ops';
import { markdownFromDoc, toggleCheckListItemInDoc } from '@lumir/core/domain/richdoc';
import { selectCard } from '@lumir/core/domain/selectors';
import {
  UNCATEGORIZED_LIB_ID,
  cardLabel,
  type CardPropertyDef,
  type CardPropertyValue,
  type CrystalDb,
  type DocTitleAlign,
  type DocTitleColor,
  type InteractivePayload,
  type NoteCard,
  type PdfAnchorRect,
  type RichDoc,
  type ViewCardItem,
} from '@lumir/core/domain/types';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import type { DomainCommandHost } from './types';

export function createCardAndTagCommands(host: DomainCommandHost) {
  const copyCardMarkdown = async (cardId: string) => {
    const card = selectCard(host.getDb(), cardId);
    if (!card || card.cardType !== 'note') return;
    const markdown = card.payload.md ?? markdownFromDoc(card.payload.doc);
    if (!markdown.trim()) {
      host.errorToast('这张卡还没有可复制的正文');
      return;
    }
    try {
      await writeClipboard(markdown);
      host.issueToast('已复制为 Markdown');
    } catch (error) {
      host.errorToast(`复制失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const updateTableCell = (
    cardId: string,
    blockId: string,
    rowIndex: number,
    colIndex: number,
    value: string,
  ) => {
    host.commit(updateTableCellOp(host.getDb(), cardId, blockId, rowIndex, colIndex, value), false);
  };

  const addTableRow = (cardId: string, blockId: string, row?: string[]) => {
    host.commit(appendTableRow(host.getDb(), cardId, blockId, row), true);
    if (row) host.issueToast('测算结果已写入表格，所有引用处实时同步');
  };

  const updateWidgetState = (cardId: string, nextState: Record<string, number | string>) => {
    host.commit(updateWidgetStateOp(host.getDb(), cardId, nextState), false);
  };

  const updateInteractivePayload = (
    cardId: string,
    patch: { title?: string; customConfig?: InteractivePayload['customConfig'] },
  ) => {
    const db = host.getDb();
    const next = updateInteractivePayloadOp(db, cardId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const togglePinCard = (cardId: string) => {
    const db = host.getDb();
    const card = selectCard(db, cardId);
    if (!card) return;
    const nextPinned = card.pinnedAt === undefined;
    const next = setCardPinnedOp(db, cardId, nextPinned);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(nextPinned ? '已置顶' : '已取消置顶', true);
  };

  const writeWidgetRow = (cardId: string, row: string[]) => {
    const db = host.getDb();
    const result = appendRowToBoundTable(db, cardId, row);
    if (result.blocked === 'no_binding') {
      host.errorToast('这张交互卡还没有绑定数据表');
      return;
    }
    if (result.blocked === 'read_only') {
      host.errorToast('绑定权限为只读，不能回写表格');
      return;
    }
    if (result.blocked === 'no_table') {
      host.errorToast('绑定的文档里找不到表格块');
      return;
    }
    const target = result.targetCardId ? selectCard(db, result.targetCardId) : undefined;
    host.commit(result.db, true);
    host.issueToast(
      target && target.cardType === 'note'
        ? `已写入「${cardLabel(target)}」，所有引用处实时同步`
        : '已写入绑定表格',
    );
  };

  const renameLibrary = (libraryId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const db = host.getDb();
    const next = renameLibraryOp(db, libraryId, trimmed);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(`主库已改名为「${trimmed}」`);
  };

  const setLibraryIcon = (libraryId: string, icon: string) => {
    const trimmed = icon.trim();
    if (!trimmed) return;
    const db = host.getDb();
    const next = setLibraryIconOp(db, libraryId, trimmed);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(`已更换主库图标为 ${trimmed}`);
  };

  const renameView = (viewId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const db = host.getDb();
    const next = renameViewOp(db, viewId, trimmed);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(`视图已改名为「${trimmed}」`);
  };

  const setCardTitleStyle = (
    cardId: string,
    patch: { titleColor?: DocTitleColor; titleAlign?: DocTitleAlign },
  ) => {
    const db = host.getDb();
    const next = setCardTitleStyleOp(db, cardId, patch);
    if (next === db) return;
    host.commit(next, false);
  };

  const updateCardMeta = (
    cardId: string,
    patch: {
      icon?: string | null;
      cover?: string | null;
      aliases?: string[] | null;
      properties?: Record<string, CardPropertyValue | null | undefined>;
    },
  ) => {
    const db = host.getDb();
    const next = updateCardMetaOp(db, cardId, patch);
    if (next === db) return;
    host.commit(next, true);
  };

  const updateLibraryPropertySchema = (libraryId: string, schema: readonly CardPropertyDef[]) => {
    const db = host.getDb();
    const next = updateLibraryPropertySchemaOp(db, libraryId, schema);
    if (next === db) return;
    host.commit(next, true);
  };

  const batchUpdateCardProperties = (
    updates: ReadonlyArray<{
      cardId: string;
      properties: Record<string, CardPropertyValue | null | undefined>;
    }>,
    toastMsg?: string,
  ): number => {
    if (updates.length === 0) return 0;
    let next = host.getDb();
    let count = 0;
    for (const item of updates) {
      const exists = next.cards.some((c) => c.id === item.cardId && c.triageStatus !== 'trashed');
      if (!exists) continue;
      next = updateCardMetaOp(next, item.cardId, { properties: item.properties });
      count += 1;
    }
    if (count > 0) {
      host.commit(next, true);
      host.issueToast(toastMsg ?? `已批量更新 ${count} 张卡片属性`, true);
    }
    return count;
  };

  const toggleCardTask = (cardId: string, blockId: string, checked?: boolean): boolean => {
    const db = host.getDb();
    const card = db.cards.find((c) => c.id === cardId && c.triageStatus !== 'trashed');
    if (!card || card.cardType !== 'note') return false;
    const res = toggleCheckListItemInDoc(card.payload.doc, blockId, checked);
    if (!res.changed) return false;
    const next = updateCardDocOp(db, cardId, res.doc.blocks);
    host.commit(next, true);
    host.issueToast(res.nextChecked ? '已标记待办完成' : '已恢复为待办', true);
    return true;
  };

  const linkUnlinkedMention = (sourceCardId: string, targetCardId: string, matchedTerm: string) => {
    const db = host.getDb();
    const next = linkUnlinkedMentionOp(db, sourceCardId, targetCardId, matchedTerm);
    if (next === db) return;
    host.commit(next, true);
    host.issueToast(`已将「${matchedTerm}」转为双向链接`, true);
  };

  const commitImportedDb = (nextDb: CrystalDb, toastMsg: string) => {
    host.commit(nextDb, true);
    host.issueToast(toastMsg, true);
  };

  const restoreCards = (cardIds: readonly string[]) => {
    if (cardIds.length === 0) return;
    const db = host.getDb();
    const nextDb = restoreCardsBatch(db, cardIds);
    if (nextDb === db) return;
    host.commit(nextDb, true);
    host.issueToast(`已从回收站恢复 ${cardIds.length} 张卡片`, true);
  };

  const purgeCards = (cardIds: readonly string[]) => {
    if (cardIds.length === 0) return;
    const db = host.getDb();
    const nextDb = removeCardsBatch(db, cardIds);
    if (nextDb === db) return;
    host.commit(nextDb, true);
    host.issueToast(`已彻底删除 ${cardIds.length} 张卡片`, true);
  };

  const emptyTrash = () => {
    const db = host.getDb();
    const nextDb = purgeTrashedCardsOp(db);
    if (nextDb === db) return;
    host.commit(nextDb, true);
    host.issueToast('回收站已清空', true);
  };

  const addTagsToCards = (cardIds: string[], tags: string[]) => {
    const res = addTagsToCardsOp(host.getDb(), cardIds, tags);
    if (res.updatedCount === 0) return;
    host.commit(res.db, true);
    const label = res.normalizedTags.map((t) => `#${t}`).join(' ');
    host.issueToast(
      res.updatedCount === 1
        ? `已添加标签 ${label}`
        : `已为 ${res.updatedCount} 张卡片添加 ${label}`,
      true,
    );
  };

  const removeTagFromCards = (cardIds: string[], tag: string) => {
    const res = removeTagFromCardsOp(host.getDb(), cardIds, tag);
    if (res.updatedCount === 0) return;
    host.commit(res.db, true);
    host.issueToast(`已移除 #${tag.replace(/^#/, '')}`, true);
  };

  const renameTag = (oldTag: string, newTag: string) => {
    const res = renameTagOp(host.getDb(), oldTag, newTag);
    if (res.updatedCount === 0) {
      host.issueToast('标签名称未变化或格式不合法');
      return;
    }
    host.commit(res.db, true);
    host.issueToast(
      res.merged
        ? `已将 #${res.oldTag} 合并到 #${res.newTag}（${res.updatedCount} 张卡）`
        : `已将 #${res.oldTag} 重命名为 #${res.newTag}（${res.updatedCount} 张卡）`,
      true,
    );
  };

  const deleteTag = (tag: string) => {
    const res = deleteTagOp(host.getDb(), tag);
    if (res.updatedCount === 0) return;
    host.commit(res.db, true);
    host.issueToast(`已从 ${res.updatedCount} 张卡片移除 #${res.tag}`, true);
  };

  const setPdfViewPage = (viewId: string, page: number) => {
    host.commit(setPdfViewPageOp(host.getDb(), viewId, page), false, { lowPrioritySave: true });
  };

  const createPdfExcerptCard = (input: {
    viewId: string;
    page: number;
    anchorRect?: PdfAnchorRect;
    highlightColor?: 'amber' | 'jade' | 'accent' | 'rose';
    doc: RichDoc;
  }): { card: NoteCard; item: ViewCardItem } | null => {
    const res = createPdfExcerptCardOp(host.getDb(), input);
    if (!res) return null;
    host.commit(res.db, true);
    host.issueToast(`已摘录第 ${input.page} 页并生成卡片`, true);
    return { card: res.card, item: res.item };
  };

  const createQuickNoteCard = (title: string): string | null => {
    const trimmed = title.trim();
    if (!trimmed) return null;
    const db = host.getDb();
    const targetLibId =
      db.prefs.activeLibraryId && db.libraries.some((l) => l.id === db.prefs.activeLibraryId)
        ? db.prefs.activeLibraryId
        : UNCATEGORIZED_LIB_ID;
    const card = makeRichNoteCard({
      libraryId: targetLibId,
      folderId: db.prefs.activeFolderId ?? null,
      markdown: `## ${trimmed}\n`,
    });
    host.commit(insertCard(db, card), true);
    host.issueToast(`已新建并引用卡片「${trimmed}」`, true);
    return card.id;
  };

  return {
    copyCardMarkdown,
    updateTableCell,
    addTableRow,
    updateWidgetState,
    updateInteractivePayload,
    togglePinCard,
    writeWidgetRow,
    renameLibrary,
    setLibraryIcon,
    renameView,
    setCardTitleStyle,
    updateCardMeta,
    updateLibraryPropertySchema,
    batchUpdateCardProperties,
    toggleCardTask,
    linkUnlinkedMention,
    commitImportedDb,
    restoreCards,
    purgeCards,
    emptyTrash,
    addTagsToCards,
    removeTagFromCards,
    renameTag,
    deleteTag,
    setPdfViewPage,
    createPdfExcerptCard,
    createQuickNoteCard,
  };
}

export type CardAndTagCommands = ReturnType<typeof createCardAndTagCommands>;
