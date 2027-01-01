/**
 * AI 模块统一出口：
 * - `runCraftsman`：保留原有对比表/交互卡工匠能力，现已支持 OpenAI / Claude / DeepSeek 与本地回落；
 * - `runCompanionTurn`：全新「晶体对话」引擎，覆盖聊着记、聊着理、伴随写、聊着找答全链路；
 * - `providers` / `retrieval`：多协议接口层与本地中文混合检索引擎。
 */

import type { CraftsmanRequest, CraftsmanResult } from './types';
import { CraftsmanError, describeCardForPrompt, shortPrompt } from './types';
import { craftLocally } from './mock';
import { craftWithDeepSeek, parseInteractivePayload, parseTablePayload } from './deepseek';
import { callProviderChat, isRemoteAiConfigured, providerPresetOf } from './providers';

export interface RunCraftsmanOptions {
  /** 测试注入用；生产环境走全局 fetch */
  fetchImpl?: typeof fetch;
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  return trimmed;
}

async function craftWithRemoteProvider(
  req: CraftsmanRequest,
  options: RunCraftsmanOptions,
): Promise<CraftsmanResult> {
  if (req.settings.mode === 'deepseek' && !req.settings.baseUrl?.trim()) {
    return craftWithDeepSeek(req, {
      apiKey: req.settings.apiKey,
      model: req.settings.model,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  const common =
    '你是一个本地知识工作台里的"工匠"，只做结构化整理，不代写、不改写用户原文。' +
    '用户给你一组卡片和一个指令，请只输出一个合法 JSON 对象，不要输出任何解释或 Markdown。';
  const formatPrompt =
    req.output === 'table'
      ? `${common}产出格式：{"title": string, "columns": string[], "rows": string[][]}。columns 2-4 列、rows 每行长度等于列数，内容必须来自给定卡片。`
      : `${common}产出格式：{"title": string, "items": [{"name": string, "scoreA": number, "scoreB": number}]}。items 2-8 个，scoreA/scoreB 为 0-100 整数，name 必须来自给定卡片。`;

  const cardsText = req.cards.map((card, index) => `${index + 1}. ${describeCardForPrompt(card)}`).join('\n');
  const userMessage = `指令：${req.prompt.trim() || '把选中的卡片整理成可用的结构化卡片'}\n\n选中的卡片（${req.cards.length} 张）：\n${cardsText}`;

  const res = await callProviderChat({
    settings: req.settings,
    messages: [
      { role: 'system', content: formatPrompt },
      { role: 'user', content: userMessage },
    ],
    temperature: 0.2,
    maxTokens: 1200,
    jsonMode: req.settings.mode !== 'claude',
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(res.content));
  } catch {
    throw new CraftsmanError('返回内容不是合法 JSON');
  }

  const fallbackTitle = `AI 生成：${shortPrompt(req.prompt, req.output === 'table' ? '要点对比' : '多维权衡')}`;
  const meta = {
    prompt: req.prompt.trim() || fallbackTitle,
    sourceCardIds: req.cards.map((card) => card.id),
    model: res.model,
  };

  if (req.output === 'table') {
    return { cardType: 'note', payload: parseTablePayload(parsed, fallbackTitle), meta };
  }
  return { cardType: 'interactive', payload: parseInteractivePayload(parsed, fallbackTitle), meta };
}

export async function runCraftsman(req: CraftsmanRequest, options: RunCraftsmanOptions = {}): Promise<CraftsmanResult> {
  const activeCards = req.cards.filter((card) => card.triageStatus !== 'trashed');
  if (activeCards.length === 0) throw new CraftsmanError('请先框选至少一张卡片');
  const cleanReq: CraftsmanRequest =
    activeCards.length === req.cards.length ? req : { ...req, cards: activeCards };

  if (isRemoteAiConfigured(cleanReq.settings)) {
    try {
      return await craftWithRemoteProvider(cleanReq, options);
    } catch (error) {
      const local = craftLocally(cleanReq);
      const reason = error instanceof Error ? error.message : String(error);
      const label = providerPresetOf(cleanReq.settings.mode).label;
      return { ...local, warning: `${label} 调用失败（${reason}），已回落到本地引擎` };
    }
  }

  return craftLocally(cleanReq);
}

export { craftLocally } from './mock';
export { craftWithDeepSeek, parseTablePayload, parseInteractivePayload } from './deepseek';
export * from './types';
export * from './providers';
export * from './retrieval';
export * from './companion';
export * from './apply';
export * from './history';
export * from './prompts';
export * from './inline';
export * from './embeddings';
export * from './autofill';
