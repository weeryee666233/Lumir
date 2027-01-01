/**
 * AI 知识园丁（Knowledge Gardener）：主动体检与自组织引擎。
 *
 * 100% 本地秒级诊断，零 API 成本；所有修复动作均输出原生 `AiProposal`，经用户确认后单步提交并可 Ctrl+Z 撤销：
 * 1. 孤岛卡片诊断（0 出链 + 0 反链 + 0 视图挂载），附带语义推荐连接对象；
 * 2. 疑似重复笔记检测（高相似度或同名卡片对）；
 * 3. 收集箱归库建议（根据语义相似度与主库标题匹配推荐归属库）；
 * 4. 涌现主题簇（≥3 张强关联笔记），支持一键 AI 综合为常青 MOC 卡片。
 */

import { extractDocCardRefsCached, getDbIndex } from '../../domain/dbIndex';
import {
  UNCATEGORIZED_LIB_ID,
  cardLabel,
  isNoteCard,
  type AiPrefs,
  type Card,
  type CrystalDb,
} from '../../domain/types';
import type { CreateCardsProposal, OrganizeCardsProposal, UpdateCardsProposal } from '../../ai/companion';
import {
  buildLocalSemanticVectors,
  findRelatedCards,
  localSparseCosine,
  sharedConceptTerms,
} from '../../ai/embeddings';
import { callProviderChat, isRemoteAiConfigured, providerModelId } from '../../ai/providers';

export interface OrphanFinding {
  cardId: string;
  cardTitle: string;
  libraryId: string;
  suggestedTargetId: string | null;
  suggestedTargetTitle: string | null;
  similarity: number;
  sharedTerms: string[];
}

export interface DuplicatePairFinding {
  cardAId: string;
  cardATitle: string;
  cardBId: string;
  cardBTitle: string;
  similarity: number;
  reason: 'same_title' | 'high_similarity';
  sharedTerms: string[];
}

export interface InboxSuggestionFinding {
  cardId: string;
  cardTitle: string;
  suggestedLibraryId: string;
  suggestedLibraryTitle: string;
  confidence: number;
  reason: string;
}

export interface ClusterMocFinding {
  id: string;
  themeLabel: string;
  libraryId: string;
  cardIds: string[];
  cardTitles: string[];
  avgSimilarity: number;
}

export interface KnowledgeHealthReport {
  healthScore: number;
  totalCards: number;
  orphans: OrphanFinding[];
  duplicates: DuplicatePairFinding[];
  inboxSuggestions: InboxSuggestionFinding[];
  clusters: ClusterMocFinding[];
}

export function analyzeKnowledgeHealth(
  db: CrystalDb,
  opts: { libraryId?: string | null; settings?: AiPrefs; storage?: Storage } = {},
): KnowledgeHealthReport {
  const idx = getDbIndex(db);
  const localIdx = buildLocalSemanticVectors(db);
  const scopeLib = opts.libraryId ?? null;

  const activeNotes = db.cards.filter(
    (c) =>
      c.triageStatus !== 'trashed' &&
      isNoteCard(c) &&
      (!scopeLib || c.libraryId === scopeLib),
  );
  const totalCards = activeNotes.length;
  if (totalCards === 0) {
    return {
      healthScore: 100,
      totalCards: 0,
      orphans: [],
      duplicates: [],
      inboxSuggestions: [],
      clusters: [],
    };
  }

  // 1. 孤岛卡片诊断
  const backlinksMap = idx.getBacklinksMap();
  const orphans: OrphanFinding[] = [];
  for (const card of activeNotes) {
    const outCount = isNoteCard(card) ? extractDocCardRefsCached(card.payload.doc).length : 0;
    const inCount = backlinksMap.get(card.id)?.length ?? 0;
    const isMounted = (idx.viewCardsByCardId.get(card.id)?.length ?? 0) > 0;
    if (outCount === 0 && inCount === 0 && !isMounted) {
      const top = findRelatedCards(db, card.id, {
        limit: 1,
        minScore: 0.16,
        settings: opts.settings,
        storage: opts.storage,
      })[0];
      orphans.push({
        cardId: card.id,
        cardTitle: cardLabel(card),
        libraryId: card.libraryId,
        suggestedTargetId: top?.card.id ?? null,
        suggestedTargetTitle: top ? cardLabel(top.card) : null,
        similarity: top?.score ?? 0,
        sharedTerms: top?.sharedTerms ?? [],
      });
    }
  }

  // 2. 疑似重复笔记检测（限制采样避免万卡库 O(N^2) 阻塞）
  const comparePool = activeNotes.slice(0, 160);
  const duplicates: DuplicatePairFinding[] = [];
  const titleMap = new Map<string, Card[]>();
  for (const c of comparePool) {
    const normTitle = cardLabel(c).trim().toLowerCase();
    if (normTitle.length >= 2) {
      const list = titleMap.get(normTitle);
      if (list) list.push(c);
      else titleMap.set(normTitle, [c]);
    }
  }
  const seenPairs = new Set<string>();
  for (const group of titleMap.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length - 1; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i];
        const b = group[j];
        const pairKey = [a.id, b.id].sort().join('::');
        seenPairs.add(pairKey);
        const vecA = localIdx.vectors.get(a.id);
        const vecB = localIdx.vectors.get(b.id);
        const sim =
          vecA && vecB
            ? localSparseCosine(vecA, vecB, localIdx.norms.get(a.id), localIdx.norms.get(b.id))
            : 0.9;
        duplicates.push({
          cardAId: a.id,
          cardATitle: cardLabel(a),
          cardBId: b.id,
          cardBTitle: cardLabel(b),
          similarity: Math.round(Math.max(sim, 0.85) * 100) / 100,
          reason: 'same_title',
          sharedTerms: vecA && vecB ? sharedConceptTerms(vecA, vecB, 3) : [],
        });
      }
    }
  }
  for (let i = 0; i < comparePool.length; i += 1) {
    const a = comparePool[i];
    const vecA = localIdx.vectors.get(a.id);
    if (!vecA || vecA.size < 3) continue;
    for (let j = i + 1; j < comparePool.length; j += 1) {
      const b = comparePool[j];
      const pairKey = [a.id, b.id].sort().join('::');
      if (seenPairs.has(pairKey)) continue;
      const vecB = localIdx.vectors.get(b.id);
      if (!vecB || vecB.size < 3) continue;
      const sim = localSparseCosine(vecA, vecB, localIdx.norms.get(a.id), localIdx.norms.get(b.id));
      if (sim >= 0.72) {
        seenPairs.add(pairKey);
        duplicates.push({
          cardAId: a.id,
          cardATitle: cardLabel(a),
          cardBId: b.id,
          cardBTitle: cardLabel(b),
          similarity: Math.round(sim * 100) / 100,
          reason: 'high_similarity',
          sharedTerms: sharedConceptTerms(vecA, vecB, 3),
        });
      }
    }
  }
  duplicates.sort((a, b) => b.similarity - a.similarity);
  const topDuplicates = duplicates.slice(0, 20);

  // 3. 收集箱归库建议
  const userLibs = db.libraries.filter((l) => !l.isSystem && l.id !== UNCATEGORIZED_LIB_ID);
  const inboxCards = activeNotes.filter((c) => c.libraryId === UNCATEGORIZED_LIB_ID);
  const inboxSuggestions: InboxSuggestionFinding[] = [];
  if (userLibs.length > 0 && inboxCards.length > 0) {
    for (const card of inboxCards) {
      const vec = localIdx.vectors.get(card.id);
      const textLower = `${cardLabel(card)} ${isNoteCard(card) ? card.payload.text : ''}`.toLowerCase();
      let bestLib = userLibs[0];
      let bestScore = 0;
      let bestReason = '语义关联';

      for (const lib of userLibs) {
        const libCards = (idx.cardsByLibrary.get(lib.id) ?? []).filter((c) => c.triageStatus !== 'trashed');
        let maxSim = 0;
        let sumTop = 0;
        const sims: number[] = [];
        if (vec) {
          for (const lc of libCards.slice(0, 40)) {
            const lVec = localIdx.vectors.get(lc.id);
            if (!lVec) continue;
            const s = localSparseCosine(vec, lVec, localIdx.norms.get(card.id), localIdx.norms.get(lc.id));
            if (s > 0.08) sims.push(s);
          }
        }
        sims.sort((a, b) => b - a);
        maxSim = sims[0] ?? 0;
        sumTop = sims.slice(0, 3).reduce((acc, v) => acc + v, 0) / Math.max(1, Math.min(3, sims.length));
        const titleBoost = lib.title.length >= 2 && textLower.includes(lib.title.toLowerCase()) ? 0.35 : 0;
        const combined = Math.min(0.99, sumTop * 0.65 + maxSim * 0.35 + titleBoost);
        if (combined > bestScore) {
          bestScore = combined;
          bestLib = lib;
          bestReason = titleBoost > 0 ? `提及主库名「${lib.title}」` : `与库内笔记概念相似`;
        }
      }

      if (bestScore >= 0.16) {
        inboxSuggestions.push({
          cardId: card.id,
          cardTitle: cardLabel(card),
          suggestedLibraryId: bestLib.id,
          suggestedLibraryTitle: bestLib.title,
          confidence: Math.round(bestScore * 100) / 100,
          reason: bestReason,
        });
      }
    }
  }

  // 4. 涌现主题簇（>=3 张相似卡，可用于 AI 一键综合 MOC）
  const visited = new Set<string>();
  const clusters: ClusterMocFinding[] = [];
  for (let i = 0; i < comparePool.length; i += 1) {
    const seed = comparePool[i];
    if (visited.has(seed.id)) continue;
    const seedVec = localIdx.vectors.get(seed.id);
    if (!seedVec || seedVec.size < 2) continue;

    const members: Array<{ card: Card; sim: number; terms: string[] }> = [];
    for (let j = i + 1; j < comparePool.length; j += 1) {
      const other = comparePool[j];
      if (visited.has(other.id)) continue;
      const oVec = localIdx.vectors.get(other.id);
      if (!oVec) continue;
      const sim = localSparseCosine(seedVec, oVec, localIdx.norms.get(seed.id), localIdx.norms.get(other.id));
      if (sim >= 0.22) {
        members.push({ card: other, sim, terms: sharedConceptTerms(seedVec, oVec, 2) });
      }
    }
    if (members.length >= 2) {
      const clusterCards = [seed, ...members.slice(0, 7).map((m) => m.card)];
      for (const cc of clusterCards) visited.add(cc.id);

      const termFreq = new Map<string, number>();
      for (const m of members) {
        for (const t of m.terms) termFreq.set(t, (termFreq.get(t) ?? 0) + 1);
      }
      const topTerms = [...termFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => t);
      const themeLabel = topTerms.length > 0 ? `${topTerms.join(' · ')} 主题汇总` : `${cardLabel(seed).slice(0, 12)} 专题`;
      const avgSim = members.reduce((s, m) => s + m.sim, 0) / members.length;

      clusters.push({
        id: `cluster_${seed.id}`,
        themeLabel,
        libraryId: seed.libraryId,
        cardIds: clusterCards.map((c) => c.id),
        cardTitles: clusterCards.map((c) => cardLabel(c)),
        avgSimilarity: Math.round(avgSim * 100) / 100,
      });
      if (clusters.length >= 8) break;
    }
  }

  // 健康分计算（0–100）
  const connectedRatio = Math.max(0, 1 - orphans.length / Math.max(1, totalCards));
  const inboxPenalty = Math.min(20, (inboxCards.length / Math.max(1, totalCards)) * 40);
  const dupPenalty = Math.min(20, topDuplicates.length * 4);
  const healthScore = Math.max(
    10,
    Math.min(100, Math.round(connectedRatio * 75 + 25 - inboxPenalty - dupPenalty)),
  );

  return {
    healthScore,
    totalCards,
    orphans: orphans.slice(0, 40),
    duplicates: topDuplicates,
    inboxSuggestions: inboxSuggestions.slice(0, 40),
    clusters,
  };
}

// ---------------------------------------------------------------------------
// 原生提案构造器（直连 applyAiProposalToDb，支持预览与一键 Ctrl+Z 撤销）
// ---------------------------------------------------------------------------

export function buildOrphanLinkProposal(findings: readonly OrphanFinding[]): UpdateCardsProposal {
  const linkable = findings.filter((f) => f.suggestedTargetId && f.suggestedTargetTitle);
  return {
    id: `prop_gardener_orphans_${Date.now().toString(36)}`,
    kind: 'update_cards',
    title: `为 ${linkable.length} 张孤岛卡片补齐双链`,
    summary: '在每张孤岛笔记末尾追加相关笔记的 [[双向链接]]，激活知识网络。',
    updates: linkable.map((f) => ({
      id: `upd_link_${f.cardId}`,
      cardId: f.cardId,
      appendMarkdown: `\n\n> 相关延伸：[[${f.suggestedTargetTitle}]]`,
      reason: `语义相似度 ${Math.round(f.similarity * 100)}%`,
    })),
  };
}

export function buildInboxOrganizeProposal(
  findings: readonly InboxSuggestionFinding[],
): OrganizeCardsProposal {
  return {
    id: `prop_gardener_inbox_${Date.now().toString(36)}`,
    kind: 'organize_cards',
    title: `按建议归库 ${findings.length} 张收集箱卡片`,
    summary: '将收集箱卡片移动至语义最匹配的主库（可随时撤销）。',
    moves: findings.map((f) => ({
      cardId: f.cardId,
      targetLibraryId: f.suggestedLibraryId,
      reason: `${f.reason}（置信度 ${Math.round(f.confidence * 100)}%）`,
    })),
  };
}

export async function synthesizeClusterMocProposal(
  db: CrystalDb,
  cluster: ClusterMocFinding,
  settings: AiPrefs,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ proposal: CreateCardsProposal; warning?: string }> {
  const idx = getDbIndex(db);
  const cards = cluster.cardIds
    .map((id) => idx.cardsById.get(id))
    .filter((c): c is Card => Boolean(c && c.triageStatus !== 'trashed'));

  const linksList = cards.map((c) => `- [[${cardLabel(c)}]]`).join('\n');
  let markdown = [
    `# ${cluster.themeLabel}`,
    '',
    '> 由 AI 知识园丁从高关联笔记簇综合生成的主题索引（MOC），点击双链即可回跳原文。',
    '',
    '## 核心脉络与关联卡片',
    ...cards.map((c) => {
      const preview = isNoteCard(c)
        ? c.payload.text.replace(/\s+/g, ' ').trim().slice(0, 72)
        : '';
      return `- [[${cardLabel(c)}]]${preview ? ` — ${preview}` : ''}`;
    }),
    '',
    '## 待深挖问题',
    '- [ ] 这些笔记之间是否存在尚未验证的隐含假设或矛盾？',
    '- [ ] 能否进一步提炼成一篇完整的常青总结？',
    '',
    '#MOC #主题汇总',
  ].join('\n');

  let model = 'local-gardener';
  let warning: string | undefined;

  if (isRemoteAiConfigured(settings) && cards.length > 0) {
    try {
      const digest = cards
        .map((c) => {
          const text = isNoteCard(c) ? c.payload.text.slice(0, 360) : c.payload.title;
          return `### ${cardLabel(c)}\n${text}`;
        })
        .join('\n\n');
      const res = await callProviderChat({
        settings,
        messages: [
          {
            role: 'system',
            content:
              '你是 Lumir 知识园丁，擅长把一组高度相关的碎片笔记综合成一张结构清晰的「主题索引卡片（MOC）」。' +
              '请直接输出 Markdown 正文（以 # 标题开头），务必保留并使用 `[[原卡片标题]]` 双链引用源卡片，末尾加 `#MOC`。',
          },
          {
            role: 'user',
            content: `主题建议：${cluster.themeLabel}\n\n待综合卡片清单：\n${linksList}\n\n各卡片摘要：\n${digest}`,
          },
        ],
        temperature: 0.4,
        maxTokens: 1200,
        stream: false,
        signal: opts.signal,
        fetchImpl: opts.fetchImpl,
      });
      if (res.content.trim()) {
        markdown = res.content.trim();
        model = res.model || providerModelId(settings);
      }
    } catch (err) {
      warning = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    proposal: {
      id: `prop_gardener_moc_${Date.now().toString(36)}`,
      kind: 'create_cards',
      title: `生成主题 MOC：「${cluster.themeLabel}」`,
      summary: `基于 ${cards.length} 张高关联卡片综合创建常青主题索引卡。`,
      prompt: `AI 知识园丁综合主题簇：${cluster.themeLabel}`,
      model,
      sourceCardIds: cards.map((c) => c.id),
      cards: [
        {
          id: `draft_moc_${cluster.id}`,
          title: cluster.themeLabel,
          markdown,
          targetLibraryId: cluster.libraryId || UNCATEGORIZED_LIB_ID,
        },
      ],
    },
    ...(warning ? { warning } : {}),
  };
}
