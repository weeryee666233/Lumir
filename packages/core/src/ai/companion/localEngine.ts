import {
  LIBRARY_ICONS,
  UNCATEGORIZED_LIB_ID,
  cardLabel,
  isNoteCard,
  isViewCardItem,
  viewColumns,
  type Card,
  type CrystalDb,
  type ViewType,
} from '../../domain/types';
import {
  getCardsInScope,
  searchWorkspaceCards,
  tokenizeForSearch,
} from '../retrieval';
import {
  selectCardTags,
  selectDayActivity,
  selectTagCounts,
} from '../../domain/selectors';
import {
  normalizeTagName,
} from '../../domain/richdoc';
import {
  todayKey,
} from '../../lib/date';
import {
  craftLocally,
} from '../mock';
import {
  searchPdfTextPages,
} from '../../lib/pdf';
import {
  isRemoteAiConfigured,
} from '../providers';
import type { AiProposal, CompanionRunRequest, CompanionTurnResult, CraftCardProposal, CreateCardsProposal, MountCardsProposal, OrganizeCardsProposal, OrganizeViewProposal, ProposedCardDraft, ProposedCardMount, ProposedCardMove, ProposedCardUpdate, RetrievedCardRef, TagOpItem, TagOpsProposal, UpdateCardsProposal, WorkspaceOpItem, WorkspaceOpsProposal } from './types';
import { nextLocalId, resolveMentionedCards } from './tools';

// ---------------------------------------------------------------------------
// 本地离线智能引擎（无 Key / 离线 / 远程失败兜底，保证全链路操作可用）
// ---------------------------------------------------------------------------

function suggestLibraryForText(db: CrystalDb, text: string, fallbackId: string): {
  libraryId: string;
  folderId: string | null;
  reason?: string;
} {
  const realLibraries = db.libraries.filter((l) => !l.isSystem);
  if (realLibraries.length === 0) {
    return { libraryId: UNCATEGORIZED_LIB_ID, folderId: null };
  }
  const inputTokens = new Set(tokenizeForSearch(text));
  if (inputTokens.size === 0) return { libraryId: fallbackId, folderId: null };

  let bestLibId = fallbackId;
  let bestFolderId: string | null = null;
  let bestScore = 0;
  let bestReason: string | undefined;

  for (const lib of realLibraries) {
    let score = 0;
    for (const token of tokenizeForSearch(lib.title)) {
      if (inputTokens.has(token)) score += 3;
    }
    const libCards = db.cards.filter((c) => c.libraryId === lib.id && c.triageStatus !== 'trashed');
    for (const card of libCards.slice(0, 20)) {
      const labelTokens = tokenizeForSearch(cardLabel(card));
      let matches = 0;
      for (const token of labelTokens) {
        if (inputTokens.has(token)) matches += 1;
      }
      if (matches >= 2) score += Math.min(3, matches * 0.7);
    }

    let matchedFolder: { id: string; title: string } | null = null;
    for (const folder of lib.folders ?? []) {
      let fScore = 0;
      for (const token of tokenizeForSearch(folder.title)) {
        if (inputTokens.has(token)) fScore += 2.5;
      }
      if (fScore > 0) {
        score += fScore;
        matchedFolder = folder;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestLibId = lib.id;
      bestFolderId = matchedFolder?.id ?? null;
      bestReason = matchedFolder
        ? `与「${lib.title} / ${matchedFolder.title}」主题相近`
        : `与「${lib.title}」主题相关`;
    }
  }

  return bestScore >= 1.4
    ? { libraryId: bestLibId, folderId: bestFolderId, reason: bestReason }
    : { libraryId: fallbackId, folderId: null };
}

function splitBrainDumpItems(text: string): string[] {
  const cleaned = text
    .replace(/^(?:帮我|请帮我|麻烦)?(?:记录|记一下|记下来|拆分|拆成卡片|记几条|记个想法)[：:，,\s]*/u, '')
    .trim();
  if (!cleaned) return [];

  const byLines = cleaned
    .split(/\n+/)
    .map((line) => line.replace(/^[-*•]\s*/, '').replace(/^\d+[.、)）]\s*/, '').trim())
    .filter(Boolean);
  if (byLines.length >= 2) return byLines.slice(0, 8);

  const byClauses = cleaned
    .split(/[;；]+|(?:^|[，,])\s*(?:第[一二三四五六七八九十]+[是、:：]?|[一二三四五六七八九十]+[是、.．:：]|\d+[.、)）]|另外|还有|对了|顺便)[：:，,\s]*/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
  if (byClauses.length >= 2) return byClauses.slice(0, 8);

  return [cleaned];
}

function extractQuotedOrTailName(text: string, keywordPattern: RegExp): string {
  const quoted = text.match(/[「《"“]([^」》"”]{1,30})[」》"”]/);
  if (quoted?.[1]) return quoted[1].trim();
  const match = text.match(keywordPattern);
  if (match?.[1]) {
    return match[1]
      .replace(/^(?:叫做?|名为|为|一个|个|：|:|\s)+/, '')
      .replace(/[，。！？、\s].*$/, '')
      .trim()
      .slice(0, 28);
  }
  return '';
}

function findMentionedView(db: CrystalDb, text: string, fallbackViewId: string | null) {
  for (const v of db.views) {
    if (text.includes(v.title)) return v;
  }
  if (/白板/.test(text)) {
    const fromCurrent = db.views.find((v) => v.id === fallbackViewId && v.viewType === 'board');
    if (fromCurrent) return fromCurrent;
    return db.views.find((v) => v.viewType === 'board');
  }
  if (/导图/.test(text)) {
    const fromCurrent = db.views.find((v) => v.id === fallbackViewId && v.viewType === 'mindmap');
    if (fromCurrent) return fromCurrent;
    return db.views.find((v) => v.viewType === 'mindmap');
  }
  if (/看板/.test(text)) {
    const fromCurrent = db.views.find((v) => v.id === fallbackViewId && v.viewType === 'kanban');
    if (fromCurrent) return fromCurrent;
    return db.views.find((v) => v.viewType === 'kanban');
  }
  return fallbackViewId ? db.views.find((v) => v.id === fallbackViewId) : undefined;
}

function findMentionedLibrary(db: CrystalDb, text: string, fallbackLibId: string) {
  for (const lib of db.libraries) {
    if (!lib.isSystem && text.includes(lib.title)) return lib;
  }
  return db.libraries.find((l) => l.id === fallbackLibId) ?? db.libraries.find((l) => !l.isSystem);
}

export function runLocalCompanion(req: CompanionRunRequest, warning?: string): CompanionTurnResult {
  const { db, context, scope, userText } = req;
  const text = userText.trim();
  const model = 'local-crystal';
  const libMap = new Map(db.libraries.map((l) => [l.id, l]));
  const mentionedCards = resolveMentionedCards(db, req.mentions);
  const scopeCards = mentionedCards.length > 0 ? mentionedCards : getCardsInScope(db, scope, context);
  const toRef = (card: Card): RetrievedCardRef => ({
    id: card.id,
    title: cardLabel(card),
    libraryTitle: libMap.get(card.libraryId)?.title ?? '未归类',
  });
  if (mentionedCards.length > 0) {
    req.onRetrievedCards?.(mentionedCards.map(toRef));
  }

  // 0a) 空间结构操作：新建主库 / 新建文件夹 / 新建视图 / 白板⇄导图互转
  if (/(?:新建|创建|增加|添加|建一个|加一个).{0,8}(?:主库|知识库|新库|库)/.test(text) && !/文件夹|视图|白板|导图|看板/.test(text)) {
    const title =
      extractQuotedOrTailName(text, /(?:主库|知识库|新库|库)\s*(?:叫做?|名为|[:：])?\s*([^\s，。！？]+)/) ||
      '新知识库';
    const userLibCount = db.libraries.filter((l) => !l.isSystem).length;
    const op: WorkspaceOpItem = {
      id: nextLocalId('op'),
      op: 'create_library',
      title,
      icon: LIBRARY_ICONS[userLibCount % LIBRARY_ICONS.length],
    };
    const proposal: WorkspaceOpsProposal = {
      id: nextLocalId('prop'),
      kind: 'workspace_ops',
      title: `新建主库「${title}」`,
      summary: '创建空白主库，后续可按需添加笔记、文件夹与视图，支持一键撤销。',
      ops: [op],
    };
    return {
      content: `我已准备好新建主库「${title}」的提案，确认后即可创建空白主库。`,
      retrievedCards: [],
      proposals: [proposal],
      model,
      warning,
    };
  }

  if (/(?:新建|创建|增加|添加|建一个|加一个).{0,8}文件夹/.test(text)) {
    const targetLib = findMentionedLibrary(db, text, context.currentLibraryId);
    const title =
      extractQuotedOrTailName(text, /文件夹\s*(?:叫做?|名为|[:：])?\s*([^\s，。！？]+)/) || '新文件夹';
    const libId = targetLib?.id ?? context.currentLibraryId;
    const op: WorkspaceOpItem = {
      id: nextLocalId('op'),
      op: 'create_folder',
      libraryId: libId,
      title,
    };
    const proposal: WorkspaceOpsProposal = {
      id: nextLocalId('prop'),
      kind: 'workspace_ops',
      title: `在「${libMap.get(libId)?.title ?? '当前库'}」新建文件夹「${title}」`,
      summary: '确认后立即在目标主库内创建该文件夹，支持一键撤销。',
      ops: [op],
    };
    return {
      content: `我准备了在「${libMap.get(libId)?.title ?? '当前库'}」下新建文件夹「${title}」的提案，点下方确认即可生效。`,
      retrievedCards: [],
      proposals: [proposal],
      model,
      warning,
    };
  }

  if (/(?:白板.{0,6}(?:转|生成|升级).{0,6}导图|导图.{0,6}(?:转|平铺|拆).{0,6}白板)/.test(text)) {
    const toMindmap = /白板.{0,6}(?:转|生成|升级).{0,6}导图/.test(text);
    const targetView = toMindmap
      ? db.views.find((v) => v.id === context.currentViewId && v.viewType === 'board') ??
        db.views.find((v) => v.viewType === 'board')
      : db.views.find((v) => v.id === context.currentViewId && v.viewType === 'mindmap') ??
        db.views.find((v) => v.viewType === 'mindmap');
    if (targetView) {
      const op: WorkspaceOpItem = toMindmap
        ? { id: nextLocalId('op'), op: 'board_to_mindmap', viewId: targetView.id }
        : { id: nextLocalId('op'), op: 'mindmap_to_board', viewId: targetView.id };
      const proposal: WorkspaceOpsProposal = {
        id: nextLocalId('prop'),
        kind: 'workspace_ops',
        title: toMindmap
          ? `从白板「${targetView.title}」生成导图骨架`
          : `将导图「${targetView.title}」平铺为白板分区`,
        summary: '在同主库新建转换后的视图，原视图与卡片保持不动。',
        ops: [op],
      };
      return {
        content: `已准备好视图转换提案，确认后将基于「${targetView.title}」生成新的结构视图。`,
        retrievedCards: [],
        proposals: [proposal],
        model,
        warning,
      };
    }
  }

  if (/(?:新建|创建|增加|添加|建一个|加一个).{0,8}(?:白板|导图|看板|视图)/.test(text)) {
    const viewType: ViewType = /看板/.test(text)
      ? 'kanban'
      : /导图/.test(text)
        ? 'mindmap'
        : 'board';
    const typeLabel = viewType === 'kanban' ? '看板' : viewType === 'mindmap' ? '导图' : '白板';
    const targetLib =
      findMentionedLibrary(db, text, context.currentLibraryId) ??
      db.libraries.find((l) => !l.isSystem);
    if (!targetLib || targetLib.isSystem) {
      return {
        content: '「未归类」是收集箱，不能直接建视图。你可以先说“新建一个主库 XX”，我再为你创建视图。',
        retrievedCards: [],
        proposals: [],
        model,
        warning,
      };
    }
    const title =
      extractQuotedOrTailName(text, /(?:白板|导图|看板|视图)\s*(?:叫做?|名为|[:：])?\s*([^\s，。！？]+)/) ||
      `新${typeLabel}`;
    const wantsTodo = viewType === 'kanban' && /待办/.test(text);
    const op: WorkspaceOpItem = {
      id: nextLocalId('op'),
      op: 'create_view',
      libraryId: targetLib.id,
      title,
      viewType,
      ...(wantsTodo ? { columns: ['待办', '进行中', '已完成'], todoColumns: ['待办'] } : {}),
    };
    const proposal: WorkspaceOpsProposal = {
      id: nextLocalId('prop'),
      kind: 'workspace_ops',
      title: `在「${targetLib.title}」新建${typeLabel}「${title}」`,
      summary: wantsTodo ? '创建带待办列的看板视图，支持一键撤销。' : `在主库下创建新${typeLabel}视图。`,
      ops: [op],
    };
    return {
      content: `我准备了在「${targetLib.title}」下新建${typeLabel}「${title}」的提案，确认即可创建。`,
      retrievedCards: [],
      proposals: [proposal],
      model,
      warning,
    };
  }

  // 0b) 卡片挂载到视图 / 从视图移出
  if (/挂载|放入视图|挂到|上板|移出视图|取消挂载/.test(text)) {
    const isUnmount = /移出视图|取消挂载/.test(text);
    const targetView = findMentionedView(db, text, context.currentViewId);
    if (targetView) {
      const mountedIds = new Set(
        db.viewItems
          .filter(isViewCardItem)
          .filter((i) => i.viewId === targetView.id)
          .map((i) => i.cardId),
      );
      const candidates = isUnmount
        ? scopeCards.filter((c) => mountedIds.has(c.id)).slice(0, 8)
        : (context.selectedCardIds.length > 0
            ? scopeCards
            : db.cards.filter((c) => c.triageStatus !== 'trashed' && c.libraryId === targetView.libraryId)
          )
            .filter((c) => !mountedIds.has(c.id))
            .slice(0, 8);

      if (candidates.length > 0) {
        const mounts: ProposedCardMount[] = candidates.map((card) => ({
          id: nextLocalId('mnt'),
          action: isUnmount ? 'unmount' : 'mount',
          cardId: card.id,
          viewId: targetView.id,
          ...(targetView.viewType === 'kanban' ? { columnKey: viewColumns(targetView)[0] } : {}),
        }));
        const proposal: MountCardsProposal = {
          id: nextLocalId('prop'),
          kind: 'mount_cards',
          title: isUnmount
            ? `从「${targetView.title}」移出 ${mounts.length} 张卡片`
            : `将 ${mounts.length} 张卡片挂载到「${targetView.title}」`,
          summary: isUnmount
            ? '仅移除视图投影，卡片本体保留在原主库。'
            : '保留卡片唯一主库归属，批量建立视图投影，支持一键撤销。',
          mounts,
        };
        return {
          content: `已为你筛选出 ${mounts.length} 张卡片准备${isUnmount ? '移出' : '挂载到'}「${targetView.title}」，勾选确认即可生效。`,
          retrievedCards: candidates.map(toRef),
          proposals: [proposal],
          model,
          warning,
        };
      }
    }
  }

  // 0c-0) 全局标签治理：重命名 / 合并 / 删除 / 梳理标签体系与自动推荐标签
  const allTagEntries = selectTagCounts(db);
  const existingTagSet = new Set(allTagEntries.map((t) => t.tag));

  if (/(?:重命名|改名|改为|改成|合并).{0,20}标签|把\s*#[^\s]+\s*(?:改为|改成|合并到|并入)\s*#?[^\s]+/.test(text)) {
    const hashTags = Array.from(text.matchAll(/#([\p{L}\p{N}_-]{1,24})/gu)).map((m) => normalizeTagName(m[1])).filter(Boolean);
    if (hashTags.length >= 2) {
      const [fromTag, toTag] = hashTags;
      if (fromTag !== toTag && existingTagSet.has(fromTag)) {
        const isMerge = existingTagSet.has(toTag);
        const op: TagOpItem = {
          id: nextLocalId('tagop'),
          op: 'rename_tag',
          fromTag,
          toTag,
          reason: isMerge ? '合并重复标签并去重' : '全局重命名标签',
        };
        const proposal: TagOpsProposal = {
          id: nextLocalId('prop'),
          kind: 'tag_ops',
          title: isMerge ? `合并 #${fromTag} → #${toTag}` : `重命名 #${fromTag} → #${toTag}`,
          summary: '无损更新所有卡片正文中的标签，支持一键撤销。',
          ops: [op],
        };
        return {
          content: `已为你准备好${isMerge ? '合并' : '重命名'}标签的提案（#${fromTag} → #${toTag}），确认即可批量生效。`,
          retrievedCards: [],
          proposals: [proposal],
          model,
          warning,
        };
      }
    }
  }

  if (/(?:删除|移除|清理).{0,6}标签/.test(text)) {
    const hashTags = Array.from(text.matchAll(/#([\p{L}\p{N}_-]{1,24})/gu))
      .map((m) => normalizeTagName(m[1]))
      .filter((t) => Boolean(t) && existingTagSet.has(t));
    if (hashTags.length > 0) {
      const ops: TagOpItem[] = hashTags.map((tag) => ({
        id: nextLocalId('tagop'),
        op: 'delete_tag',
        tag,
        reason: '从全部卡片移除该标签',
      }));
      const proposal: TagOpsProposal = {
        id: nextLocalId('prop'),
        kind: 'tag_ops',
        title: `移除 ${ops.length} 个标签`,
        summary: '仅移除标签标记，卡片正文与格式保持不动。',
        ops,
      };
      return {
        content: `已准备好从所有卡片中移除 ${hashTags.map((t) => `#${t}`).join('、')} 的提案，请确认。`,
        retrievedCards: [],
        proposals: [proposal],
        model,
        warning,
      };
    }
  }

  if (/(?:梳理|整理|治理|推荐|自动打|补充).{0,8}标签/.test(text)) {
    const proposals: AiProposal[] = [];
    // 1. 检测大小写不同或几乎同名的标签，自动建议合并到高频标签
    const byLower = new Map<string, Array<{ tag: string; count: number }>>();
    for (const entry of allTagEntries) {
      const key = entry.tag.toLowerCase();
      const list = byLower.get(key) ?? [];
      list.push(entry);
      byLower.set(key, list);
    }
    const mergeOps: TagOpItem[] = [];
    for (const group of byLower.values()) {
      if (group.length < 2) continue;
      const sorted = [...group].sort((a, b) => b.count - a.count);
      const canonical = sorted[0].tag;
      for (const dup of sorted.slice(1)) {
        mergeOps.push({
          id: nextLocalId('tagop'),
          op: 'rename_tag',
          fromTag: dup.tag,
          toTag: canonical,
          reason: `与 #${canonical} 重复`,
        });
      }
    }
    if (mergeOps.length > 0) {
      proposals.push({
        id: nextLocalId('prop'),
        kind: 'tag_ops',
        title: `合并 ${mergeOps.length} 组重复标签`,
        summary: '统一大小写或重复写法，保持标签体系清爽。',
        ops: mergeOps,
      });
    }

    // 2. 为作用域内无标签（或当前编辑）文档卡匹配已有标签 / 主库主题标签
    const targetNotes = scopeCards
      .filter((c) => isNoteCard(c) && (scope === 'current' || selectCardTags(c).length === 0))
      .slice(0, 12);
    const updates: ProposedCardUpdate[] = [];
    for (const card of targetNotes) {
      const currentTags = new Set(selectCardTags(card));
      const haystack = `${cardLabel(card)} ${isNoteCard(card) ? card.payload.text.slice(0, 300) : ''}`.toLowerCase();
      const matched: string[] = [];
      for (const entry of allTagEntries) {
        if (currentTags.has(entry.tag)) continue;
        if (entry.tag.length >= 2 && haystack.includes(entry.tag.toLowerCase())) {
          matched.push(entry.tag);
          if (matched.length >= 2) break;
        }
      }
      if (matched.length === 0) {
        const lib = libMap.get(card.libraryId);
        const libTag = lib && !lib.isSystem ? normalizeTagName(lib.title.slice(0, 8)) : '';
        if (libTag && !currentTags.has(libTag)) matched.push(libTag);
      }
      if (matched.length > 0) {
        updates.push({
          id: nextLocalId('upd'),
          cardId: card.id,
          addTags: matched,
          reason: '按内容与已有标签体系推荐',
        });
      }
    }
    if (updates.length > 0) {
      proposals.push({
        id: nextLocalId('prop'),
        kind: 'update_cards',
        title: `为 ${updates.length} 张卡片推荐标签`,
        summary: '优先复用工作台已有标签，勾选微调后一键应用。',
        updates,
      });
    }

    if (proposals.length > 0) {
      return {
        content: `已扫描全库 ${allTagEntries.length} 个标签与作用域内卡片，为你准备了 ${proposals.length} 份标签整理提案（勾选确认后生效，可一键撤销）。`,
        retrievedCards: targetNotes.slice(0, 8).map(toRef),
        proposals,
        model,
        warning,
      };
    }

    return {
      content: `当前标签体系共 ${allTagEntries.length} 个标签，没有发现明显的重复标签或待补标签卡片。你可以直接告诉我“把 #旧标签 改为 #新标签”或“删除标签 #某标签”。`,
      retrievedCards: [],
      proposals: [],
      model,
      warning,
    };
  }

  // 0c-1) 每日复盘（今日 / 指定日期）
  if (/复盘|今日总结|今天记了|每日总结|日报/.test(text)) {
    const dateMatch = text.match(/(\d{4}-\d{2}-\d{2})/);
    const targetDay = dateMatch?.[1] ?? db.prefs.selectedDateFilter ?? todayKey();
    const entries = selectDayActivity(db, targetDay);
    if (entries.length === 0) {
      return {
        content: `${targetDay} 还没有新建或编辑过的卡片。你可以随时点右下角「+」随手记下想法，或者告诉我让我帮你拆卡入库。`,
        retrievedCards: [],
        proposals: [],
        model,
        warning,
      };
    }
    const createdCount = entries.filter((e) => e.kind === 'created').length;
    const editedCount = entries.length - createdCount;
    const dayTagCounts = new Map<string, number>();
    const todos: string[] = [];
    for (const entry of entries) {
      for (const tag of selectCardTags(entry.card)) {
        dayTagCounts.set(tag, (dayTagCounts.get(tag) ?? 0) + 1);
      }
      if (isNoteCard(entry.card)) {
        const lines = (entry.card.payload.md || entry.card.payload.text).split('\n');
        for (const line of lines) {
          const m = line.match(/^\s*[-*]\s*\[\s*\]\s+(.+)$/);
          if (m?.[1] && todos.length < 6) todos.push(m[1].trim());
        }
      }
    }
    const topDayTags = [...dayTagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag, c]) => `#${tag}(${c})`);
    const cardLines = entries
      .slice(0, 8)
      .map((e, i) => `${i + 1}. **${cardLabel(e.card)}** [[card:${e.card.id}]]（${e.kind === 'created' ? '新建' : '更新'}）`);

    const sections = [
      `### ${targetDay} 复盘摘要`,
      `共活跃 **${entries.length}** 张卡片（新建 ${createdCount} · 更新 ${editedCount}）${
        topDayTags.length > 0 ? `，高频主题：${topDayTags.join(' ')}` : ''
      }。`,
      cardLines.join('\n'),
      ...(todos.length > 0 ? [`**待推进事项**\n${todos.map((t) => `- ${t}`).join('\n')}`] : []),
    ];
    return {
      content: sections.join('\n\n'),
      retrievedCards: entries.slice(0, 8).map((e) => toRef(e.card)),
      proposals: [],
      model,
      warning,
    };
  }

  // 0c-2) 当前编辑卡片伴随写（提炼要点 / 找关联卡片）
  if (scope === 'current' && context.openEditorCardId && /要点|摘要|总结|提炼|关联|相关/.test(text)) {
    const openCard = db.cards.find((c) => c.id === context.openEditorCardId && c.triageStatus !== 'trashed');
    if (openCard && isNoteCard(openCard)) {
      if (/关联|相关/.test(text)) {
        const hits = searchWorkspaceCards(db, cardLabel(openCard), { scope: 'all', context, limit: 6 }).filter(
          (h) => h.card.id !== openCard.id,
        );
        if (hits.length === 0) {
          return {
            content: `全库暂时没有找到与「${cardLabel(openCard)}」高度相关的其他卡片。`,
            retrievedCards: [toRef(openCard)],
            proposals: [],
            model,
            warning,
          };
        }
        const lines = hits.map((h, i) => `${i + 1}. **${h.title}** [[card:${h.card.id}]] — ${h.snippet}`);
        return {
          content: `为你找到 ${hits.length} 张与当前文档相关的卡片：\n\n${lines.join('\n\n')}`,
          retrievedCards: hits.map((h) => toRef(h.card)),
          proposals: [],
          model,
          warning,
        };
      }
      const lines = openCard.payload.text
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length >= 4)
        .slice(0, 5);
      const bulletSummary = lines.map((l) => `- ${l.slice(0, 80)}`).join('\n');
      const proposal: UpdateCardsProposal = {
        id: nextLocalId('prop'),
        kind: 'update_cards',
        title: `为「${cardLabel(openCard)}」补充要点小结`,
        summary: '追加到当前文档末尾，保留原文不变。',
        updates: [
          {
            id: nextLocalId('upd'),
            cardId: openCard.id,
            appendMarkdown: `## 核心要点\n${bulletSummary}`,
            reason: '提炼当前卡片要点',
          },
        ],
      };
      return {
        content: `已基于当前文档 [[card:${openCard.id}]] 提炼出要点，确认后可直接追加到文末：\n\n${bulletSummary}`,
        retrievedCards: [toRef(openCard)],
        proposals: [proposal],
        model,
        warning,
      };
    }
  }

  // 0c) 卡片增强：置顶 / 加标签 / 删标签
  if (/置顶|加标签|打标签|添加标签|移除标签|去掉标签/.test(text) && scopeCards.length > 0) {
    const wantsPin = /置顶/.test(text) && !/取消置顶/.test(text);
    const wantsUnpin = /取消置顶/.test(text);
    const wantsRemoveTag = /移除标签|去掉标签/.test(text);
    const tagMatches = Array.from(text.matchAll(/#([\p{L}\p{N}_-]{1,24})/gu))
      .map((m) => normalizeTagName(m[1]))
      .filter(Boolean);
    const targets = scopeCards.slice(0, 8);
    if (wantsPin || wantsUnpin || tagMatches.length > 0) {
      const updates: ProposedCardUpdate[] = targets.map((c) => ({
        id: nextLocalId('upd'),
        cardId: c.id,
        ...(wantsPin ? { pinned: true } : wantsUnpin ? { pinned: false } : {}),
        ...(tagMatches.length > 0 && !wantsRemoveTag ? { addTags: tagMatches } : {}),
        ...(tagMatches.length > 0 && wantsRemoveTag ? { removeTags: tagMatches } : {}),
      }));
      const proposal: UpdateCardsProposal = {
        id: nextLocalId('prop'),
        kind: 'update_cards',
        title: `更新 ${updates.length} 张卡片属性`,
        summary: '非破坏操作，确认后生效并支持一键撤销。',
        updates,
      };
      return {
        content: `已准备好对 ${updates.length} 张卡片执行更新提案，请确认。`,
        retrievedCards: targets.map(toRef),
        proposals: [proposal],
        model,
        warning,
      };
    }
  }

  // 1) 对比表 / 通用活体交互卡（工匠意图）
  if (/对比表|对照表|表格|权衡|评分卡|评估卡|交互卡|决策卡|抽认卡|闪卡|计算器|模拟器|加权矩阵|活体卡/i.test(text)) {
    const candidates =
      scopeCards.length > 0
        ? scopeCards.slice(0, 8)
        : searchWorkspaceCards(db, text, { scope: 'all', context, limit: 6 }).map((h) => h.card);
    if (candidates.length === 0) {
      return {
        content: '当前范围内还没有可用卡片，先记几条再让我为你提炼对比表或活体交互卡吧。',
        retrievedCards: [],
        proposals: [],
        model,
        warning,
      };
    }
    const output = /交互|评分|权衡|决策|抽认卡|闪卡|计算器|模拟器|矩阵|活体/i.test(text) ? 'interactive' : 'table';
    const crafted = craftLocally({
      prompt: text,
      cards: candidates,
      output,
      settings: req.settings,
    });
    const proposal: CraftCardProposal =
      crafted.cardType === 'note'
        ? {
            id: nextLocalId('prop'),
            kind: 'craft_card',
            title: crafted.payload.title,
            summary: `基于 ${candidates.length} 张卡片生成对比表文档（本地引擎）`,
            output: 'table',
            tableDraft: crafted.payload,
            sourceCardIds: crafted.meta.sourceCardIds,
            prompt: crafted.meta.prompt,
            model: crafted.meta.model,
          }
        : {
            id: nextLocalId('prop'),
            kind: 'craft_card',
            title: crafted.payload.title,
            summary: `基于 ${candidates.length} 张卡片生成活体权重评估卡（本地引擎）`,
            output: 'interactive',
            interactivePayload: crafted.payload,
            sourceCardIds: crafted.meta.sourceCardIds,
            prompt: crafted.meta.prompt,
            model: crafted.meta.model,
          };

    return {
      content: `我已基于 ${candidates.length} 张相关卡片起草了${
        output === 'table' ? '对比表文档' : '多维权衡交互卡'
      }，确认无误后点下方按钮即可存入当前库（原文不动，带 AI 血统）。`,
      retrievedCards: candidates.map(toRef),
      proposals: [proposal],
      model,
      warning,
    };
  }

  // 2) 视图整理与操作意图（支持当前视图或消息中点名的白板/导图/看板）
  const mentionedView = findMentionedView(db, text, context.currentViewId);
  if (mentionedView && /分区|白板|导图|分支|看板|列|待办列|上板|排布|编排/.test(text)) {
    const view = mentionedView;
    // 看板新增列 / 待办列
    if (view.viewType === 'kanban' && /(?:加一列|新增列|添加列|建一列)/.test(text)) {
      const colName =
        extractQuotedOrTailName(text, /(?:加一列|新增列|添加列|建一列)\s*(?:叫做?|名为|[:：])?\s*([^\s，。！？]+)/) ||
        '待验收';
      const isTodo = /待办/.test(text);
      const proposal: OrganizeViewProposal = {
        id: nextLocalId('prop'),
        kind: 'organize_view',
        title: `给看板「${view.title}」新增列「${colName}」`,
        summary: isTodo ? '新增为待办列（带勾选与进度条）' : '在看板末尾新增该列',
        viewId: view.id,
        addColumns: [{ title: colName, isTodo }],
      };
      return {
        content: `已准备好给看板「${view.title}」新增「${colName}」列的提案，确认即可生效。`,
        retrievedCards: [],
        proposals: [proposal],
        model,
        warning,
      };
    }

    const mountedIds = new Set(
      db.viewItems
        .filter(isViewCardItem)
        .filter((item) => item.viewId === view.id)
        .map((item) => item.cardId),
    );
    const unmounted = db.cards
      .filter((c) => c.triageStatus !== 'trashed' && c.libraryId === view.libraryId && !mountedIds.has(c.id))
      .slice(0, 6);
    if (unmounted.length > 0 && view.viewType !== 'pdf') {
      const proposal: OrganizeViewProposal =
        view.viewType === 'board'
          ? {
              id: nextLocalId('prop'),
              kind: 'organize_view',
              title: `把 ${unmounted.length} 张未上板卡片分组放入「${view.title}」`,
              summary: '按当前库卡片自动新建分区并挂载（可在应用后自由拖拽调整）',
              viewId: view.id,
              sections: [
                {
                  title: '待梳理主题',
                  color: 'indigo',
                  cardIds: unmounted.map((c) => c.id),
                },
              ],
            }
          : view.viewType === 'mindmap'
            ? {
                id: nextLocalId('prop'),
                kind: 'organize_view',
                title: `将 ${unmounted.length} 张卡片挂入导图「${view.title}」`,
                summary: '在根节点下新建分支并挂载未上板卡片',
                viewId: view.id,
                branches: [{ title: '新增梳理分支', cardIds: unmounted.map((c) => c.id) }],
              }
            : {
                id: nextLocalId('prop'),
                kind: 'organize_view',
                title: `将 ${unmounted.length} 张卡片加入看板「${view.title}」`,
                summary: `批量挂载到「${viewColumns(view)[0]}」列`,
                viewId: view.id,
                kanbanMoves: unmounted.map((c) => ({ cardId: c.id, columnKey: viewColumns(view)[0] })),
              };
      return {
        content: `在「${view.title}」所属主库里找到了 ${unmounted.length} 张尚未上板的卡片，我准备了视图编排提案，点确认即可一键放入。`,
        retrievedCards: unmounted.map(toRef),
        proposals: [proposal],
        model,
        warning,
      };
    }
  }

  // 3) 整理 / 归库意图
  if (/整理|归库|归类|分类|未归类|收集箱|文件夹/.test(text)) {
    const inboxCards = db.cards.filter(
      (c) => c.triageStatus !== 'trashed' && c.libraryId === UNCATEGORIZED_LIB_ID,
    );
    const targets = inboxCards.length > 0 ? inboxCards : scopeCards.slice(0, 12);
    const realLibraries = db.libraries.filter((l) => !l.isSystem);
    const defaultTargetLib =
      realLibraries.find((l) => l.id === context.currentLibraryId)?.id ??
      realLibraries[0]?.id ??
      UNCATEGORIZED_LIB_ID;

    const moves: ProposedCardMove[] = [];
    for (const card of targets.slice(0, 15)) {
      const contentText = `${cardLabel(card)} ${isNoteCard(card) ? card.payload.text.slice(0, 200) : ''}`;
      const suggestion = suggestLibraryForText(db, contentText, defaultTargetLib);
      if (
        suggestion.libraryId !== card.libraryId ||
        (suggestion.folderId ?? null) !== (card.folderId ?? null)
      ) {
        moves.push({
          cardId: card.id,
          targetLibraryId: suggestion.libraryId,
          targetFolderId: suggestion.folderId,
          reason: suggestion.reason ?? '按关键词推荐归库',
        });
      }
    }

    if (moves.length > 0) {
      const proposal: OrganizeCardsProposal = {
        id: nextLocalId('prop'),
        kind: 'organize_cards',
        title: `建议整理 ${moves.length} 张卡片归属`,
        summary: '本地引擎已按主题词匹配目标主库与文件夹；配置 OpenAI / Claude / DeepSeek 后可获得深度语义分类。',
        moves,
      };
      return {
        content: `我检查了 ${targets.length} 张卡片，整理出 ${moves.length} 条归库建议。你可以勾选微调后一键执行，随时可撤销。`,
        retrievedCards: targets.slice(0, 8).map(toRef),
        proposals: [proposal],
        model,
        warning,
      };
    }

    return {
      content:
        inboxCards.length === 0
          ? '你的「未归类收集箱」目前是空的，或者卡片都已经归位得很整齐啦。'
          : '目前没有其他用户主库可供归入，你可以直接说“新建主库 XX”，我为你建好后再归类。',
      retrievedCards: targets.slice(0, 6).map(toRef),
      proposals: [],
      model,
      warning,
    };
  }

  // 4) 聊着记（拆卡 / 记想法 / 记待办）
  const looksLikeCapture =
    /^(?:帮我|请)?(?:记|记录|拆|备忘|待办)|拆成卡片|记下来|记几条|记一条/.test(text) ||
    (text.includes('\n') && !/[?？]$/.test(text) && !/查|找|搜|怎么|为什么|什么|哪些/.test(text));

  if (looksLikeCapture) {
    const items = splitBrainDumpItems(text);
    if (items.length === 0) {
      return {
        content: '请直接告诉我你想记录的具体内容（可以换行写多条），我会帮你拆解成卡片草稿并匹配主库。',
        retrievedCards: [],
        proposals: [],
        model,
        warning,
      };
    }
    const fallbackLib =
      db.prefs.captureTarget === 'inbox' ? UNCATEGORIZED_LIB_ID : context.currentLibraryId;
    const cards: ProposedCardDraft[] = items.map((chunk) => {
      const firstSentence = chunk.split(/[。！？\n]/)[0].trim();
      const title = firstSentence.slice(0, 32) || '随手记录';
      const suggested = suggestLibraryForText(db, chunk, fallbackLib);
      return {
        id: nextLocalId('draft'),
        title,
        markdown: `# ${title}\n\n${chunk}`,
        targetLibraryId: suggested.libraryId,
        targetFolderId: suggested.folderId,
      };
    });
    const proposal: CreateCardsProposal = {
      id: nextLocalId('prop'),
      kind: 'create_cards',
      title: `拆解为 ${cards.length} 张卡片草稿`,
      summary: '点按确认即可一次性结晶入库，支持单步撤销。',
      cards,
      prompt: text,
      model,
      sourceCardIds: [],
    };
    return {
      content: `我帮你把这段内容整理成了 ${cards.length} 张卡片草稿并匹配了目标库，确认后点下方按钮即可入库。`,
      retrievedCards: [],
      proposals: [proposal],
      model,
      warning,
    };
  }

  // 5) 聊着找与答（本地 BM25 混合检索 + PDF 原文页检索 + 溯源引用）
  const cleanedQuery = text
    .replace(/^(?:帮我)?(?:找一下|查找|搜一下|搜索|查一下|总结一下|总结|问一下|看看)\s*/u, '')
    .replace(/[？?！!]+$/g, '')
    .trim();
  const hits = searchWorkspaceCards(db, cleanedQuery, { scope, context, limit: 6 });
  const pdfHits =
    context.pdfPages && context.pdfPages.length > 0
      ? searchPdfTextPages(context.pdfPages, cleanedQuery || text, context.activePdfPage ?? 1, 3)
      : [];
  if (hits.length === 0 && pdfHits.length === 0) {
    const scopeHint =
      scope === 'vault' ? '（当前仅在「当前库」检索，可以点上方切换到「全库」再试）' : '';
    return {
      content: `在当前作用域内没有找到与「${cleanedQuery || text}」直接相关的笔记卡片${scopeHint}。\n\n你可以试着让我：\n- 记下来：“帮我记下来：…”\n- 建结构：“新建主库 阅读笔记” / “新建看板 任务追踪”\n- 挂视图：“把卡片挂载到整理白板”`,
      retrievedCards: [],
      proposals: [],
      model,
      warning,
    };
  }

  const sections: string[] = [];
  if (pdfHits.length > 0) {
    const pdfLines = pdfHits.map(
      (hit, idx) =>
        `${idx + 1}. **第 ${hit.page} 页** [[pdf:${hit.page}]]\n   ${hit.text.slice(0, 180).replace(/\n+/g, ' ')}…`,
    );
    sections.push(`**PDF 原文命中（点击页码胶囊即可跳转）**：\n\n${pdfLines.join('\n\n')}`);
  }
  if (hits.length > 0) {
    const lines = hits.map(
      (hit, idx) =>
        `${idx + 1}. **${hit.title}** [[card:${hit.card.id}]]\n   ${hit.snippet}`,
    );
    sections.push(`**相关笔记卡片（共 ${hits.length} 条）**：\n\n${lines.join('\n\n')}`);
  }
  const footer = isRemoteAiConfigured(req.settings)
    ? ''
    : '\n\n> 当前为离线本地引擎（支持检索、PDF 按页检索、拆卡、建库/文件夹/视图、挂载与基础视图操作）；在「设置 → Lumir AI」配置 OpenAI / Claude / DeepSeek 后可获得深度语义归纳与翻译解释。';

  return {
    content: `${sections.join('\n\n')}${footer}`,
    retrievedCards: hits.map((h) => ({
      id: h.card.id,
      title: h.title,
      libraryTitle: h.libraryTitle,
    })),
    proposals: [],
    model,
    warning,
  };
}
