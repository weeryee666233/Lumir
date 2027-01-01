import {
  callProviderChat,
  isRemoteAiConfigured,
  providerModelId,
  type ProviderMessage,
} from '../providers';
import {
  cardLabel,
  type Card,
} from '../../domain/types';
import {
  cardFullMarkdown,
  getCardsInScope,
  inspectViewDetails,
  searchWorkspaceCards,
} from '../retrieval';
import type { AiProposal, CompanionRunRequest, CompanionTraceStep, CompanionTurnResult, RetrievedCardRef } from './types';
import { runLocalCompanion } from './localEngine';
import { COMPANION_TOOLS, buildSystemPrompt, nextLocalId, resolveMentionedCards } from './tools';
import { resolveValidView, safeJsonParse, sanitizeProposalFromTool } from './sanitizer';

// ---------------------------------------------------------------------------
// 远程多轮 Tool-Calling 编排器（OpenAI / Claude / DeepSeek 统一走这里）
// ---------------------------------------------------------------------------

export async function runCompanionTurn(req: CompanionRunRequest): Promise<CompanionTurnResult> {
  const { db, context, scope, history, userText, settings, mentions } = req;

  if (!isRemoteAiConfigured(settings)) {
    const localResult = runLocalCompanion(req);
    const localSteps: CompanionTraceStep[] = [];
    if (mentions && mentions.length > 0) {
      localSteps.push({
        id: nextLocalId('step'),
        tool: 'mentions',
        label: `载入 ${mentions.length} 项 @ 引用上下文`,
        detail: mentions.map((m) => `@${m.label}`).join('、'),
      });
    }
    if (localResult.retrievedCards.length > 0) {
      localSteps.push({
        id: nextLocalId('step'),
        tool: 'search_cards',
        label: `本地检索命中 ${localResult.retrievedCards.length} 张卡片`,
      });
    }
    if (localResult.proposals.length > 0) {
      localSteps.push({
        id: nextLocalId('step'),
        tool: 'propose',
        label: `生成 ${localResult.proposals.length} 份可执行提案`,
      });
    }
    if (localSteps.length > 0) {
      req.onSteps?.(localSteps);
      return { ...localResult, steps: localSteps };
    }
    return localResult;
  }

  const model = providerModelId(settings);
  const libMap = new Map(db.libraries.map((l) => [l.id, l]));
  const retrievedMap = new Map<string, RetrievedCardRef>();
  const proposals: AiProposal[] = [];
  const steps: CompanionTraceStep[] = [];
  const pushStep = (tool: string, label: string, detail?: string) => {
    steps.push({ id: nextLocalId('step'), tool, label, ...(detail ? { detail } : {}) });
    req.onSteps?.([...steps]);
  };

  const trackCard = (card: Card) => {
    if (retrievedMap.has(card.id)) return;
    retrievedMap.set(card.id, {
      id: card.id,
      title: cardLabel(card),
      libraryTitle: libMap.get(card.libraryId)?.title ?? '未归类',
    });
  };

  const mentionedCards = resolveMentionedCards(db, mentions);
  if (mentions && mentions.length > 0) {
    for (const card of mentionedCards) trackCard(card);
    if (retrievedMap.size > 0) req.onRetrievedCards?.([...retrievedMap.values()]);
    pushStep(
      'mentions',
      `载入 ${mentions.length} 项 @ 引用上下文`,
      mentions.map((m) => `@${m.label}`).join('、'),
    );
  }

  // 保留最近 12 条消息作为多轮对话上下文
  const messages: ProviderMessage[] = [
    {
      role: 'system',
      content: buildSystemPrompt(db, context, scope, mentions, settings.customInstructions, userText),
    },
    ...history
      .filter((m) => !m.streaming && m.content.trim())
      .slice(-12)
      .map((m): ProviderMessage => ({ role: m.role, content: m.content })),
    { role: 'user', content: userText.trim() },
  ];

  if (scope === 'selected') {
    for (const card of getCardsInScope(db, 'selected', context)) trackCard(card);
    if (retrievedMap.size > 0) req.onRetrievedCards?.([...retrievedMap.values()]);
  }

  const MAX_ROUNDS = 6;
  let finalText = '';

  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      req.onStatus?.(round === 0 ? 'Lumir AI 思考中…' : '结合上下文继续处理中…');
      let streamedThisRound = '';
      let reasoningChars = 0;

      const res = await callProviderChat({
        settings,
        messages,
        tools: COMPANION_TOOLS,
        temperature: 0.3,
        maxTokens: 4096,
        stream: true,
        signal: req.signal,
        fetchImpl: req.fetchImpl,
        onReasoningDelta: (delta) => {
          reasoningChars += delta.length;
          req.onStatus?.(`正在深度推理（已思考 ${reasoningChars} 字）…`);
        },
        onTextDelta: (delta) => {
          streamedThisRound += delta;
          req.onTextDelta?.(finalText ? `${finalText}\n\n${streamedThisRound}` : streamedThisRound);
        },
      });

      const roundText = res.content.trim();
      if (res.toolCalls.length === 0) {
        if (roundText) {
          finalText = finalText ? `${finalText}\n\n${roundText}` : roundText;
        }
        break;
      }
      if (round === MAX_ROUNDS - 1 && roundText) {
        finalText = finalText ? `${finalText}\n\n${roundText}` : roundText;
      }

      messages.push({ role: 'assistant', content: res.content, toolCalls: res.toolCalls });

      for (const call of res.toolCalls) {
        const args = safeJsonParse(call.argumentsJson);

        if (call.name === 'search_cards') {
          const queryStr = typeof args.query === 'string' ? args.query : '';
          req.onStatus?.(queryStr ? `正在检索「${queryStr.slice(0, 14)}」…` : '正在检索你的笔记…');
          const hits = searchWorkspaceCards(db, queryStr, {
            scope,
            context,
            libraryId: typeof args.libraryId === 'string' ? args.libraryId : undefined,
            tag: typeof args.tag === 'string' ? args.tag : undefined,
            limit: typeof args.limit === 'number' ? args.limit : 8,
          });
          for (const hit of hits) trackCard(hit.card);
          req.onRetrievedCards?.([...retrievedMap.values()]);
          pushStep(
            'search_cards',
            `检索笔记命中 ${hits.length} 张卡片`,
            queryStr ? `关键词：${queryStr}` : '按最近编辑浏览',
          );
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              total: hits.length,
              cards: hits.map((h) => ({
                id: h.card.id,
                title: h.title,
                libraryId: h.card.libraryId,
                libraryTitle: h.libraryTitle,
                folderTitle: h.folderTitle,
                tags: h.tags,
                snippet: h.snippet,
              })),
            }),
          });
        } else if (call.name === 'read_cards') {
          req.onStatus?.('正在精读相关卡片…');
          const ids = Array.isArray(args.cardIds)
            ? args.cardIds.filter((id): id is string => typeof id === 'string').slice(0, 8)
            : [];
          const allowedSet = new Set([
            ...getCardsInScope(db, scope, context).map((c) => c.id),
            ...mentionedCards.map((c) => c.id),
          ]);
          const readResults = ids
            .filter((id) => allowedSet.has(id))
            .map((id) => db.cards.find((c) => c.id === id))
            .filter((c): c is Card => Boolean(c));
          for (const card of readResults) trackCard(card);
          req.onRetrievedCards?.([...retrievedMap.values()]);
          pushStep(
            'read_cards',
            `精读了 ${readResults.length} 张卡片全文`,
            readResults.map((c) => cardLabel(c)).slice(0, 3).join('、'),
          );
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              cards: readResults.map((card) => ({
                id: card.id,
                title: cardLabel(card),
                libraryId: card.libraryId,
                folderId: card.folderId ?? null,
                markdown: cardFullMarkdown(card).slice(0, 2400),
              })),
            }),
          });
        } else if (call.name === 'inspect_view') {
          req.onStatus?.('正在查看视图内部结构…');
          const view = resolveValidView(db, args.viewId, context.currentViewId);
          // 作用域隐私隔离：current/selected 模式下禁止越权探测整库视图；vault 模式下仅限当前主库
          const scopeAllowed =
            !view ||
            scope === 'all' ||
            (scope === 'vault' && view.libraryId === context.currentLibraryId);
          const details = view && scopeAllowed ? inspectViewDetails(db, view.id) : null;
          pushStep(
            'inspect_view',
            view && scopeAllowed ? `查看视图「${view.title}」内部结构` : '查询目标视图结构',
          );
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: !scopeAllowed
              ? JSON.stringify({
                  ok: false,
                  error: '当前 AI 作用域仅限当前主库，无权读取其它主库的视图结构',
                })
              : details
                ? JSON.stringify({ ok: true, view: details })
                : JSON.stringify({ ok: false, error: '未找到指定视图' }),
          });
        } else {
          req.onStatus?.('正在生成可确认的操作提案…');
          const { proposal, toolReply } = sanitizeProposalFromTool(
            call.name,
            args,
            db,
            context,
            userText.trim(),
            model,
          );
          if (proposal) {
            proposals.push(proposal);
            pushStep(call.name, `生成提案：${proposal.title}`);
          }
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: toolReply,
          });
        }
      }
    }

    if (!finalText && proposals.length > 0) {
      finalText = `已为你准备好 ${proposals.length} 份可执行提案，请确认后点击下方按钮应用。`;
    }
    if (!finalText) {
      finalText = '已完成处理。';
    }

    return {
      content: finalText,
      retrievedCards: [...retrievedMap.values()],
      ...(steps.length > 0 ? { steps } : {}),
      proposals,
      model,
    };
  } catch (error) {
    if (req.signal?.aborted) {
      return {
        content: finalText || '已停止生成。',
        retrievedCards: [...retrievedMap.values()],
        ...(steps.length > 0 ? { steps } : {}),
        proposals,
        model,
      };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return runLocalCompanion(req, `远程模型调用失败（${reason}），已自动回落本地引擎`);
  }
}
