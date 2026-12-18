/**
 * 可选的 DeepSeek 直连执行器（用户在设置里填 key 才启用）。
 *
 * 约定：
 * - 只发**框选的卡片内容**与指令，不发送全库、不发送用户 id；
 * - 强制 JSON 输出并在本地**重新校验结构**（模型输出不可信，越界字段一律丢弃）；
 * - 任何失败（网络 / CORS / 限流 / 结构不合法）都抛错，由上层回落到本地引擎——
 *   AI 入口永远不该因为网络问题变成死按钮。
 */

import type { InteractivePayload, WidgetItem } from '@/domain/types';
import {
  type CraftsmanRequest,
  type CraftsmanResult,
  type TableDraft,
  CraftsmanError,
  describeCardForPrompt,
  shortPrompt,
} from './types';

const ENDPOINT = 'https://api.deepseek.com/chat/completions';

export interface DeepSeekOptions {
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
}

function systemPrompt(output: 'table' | 'interactive'): string {
  const common =
    '你是一个本地知识工作台里的"工匠"，只做结构化整理，不代写、不改写用户原文。' +
    '用户给你一组卡片和一个指令，你要产出一个 JSON 对象，不要输出任何解释或 Markdown。';
  if (output === 'table') {
    return (
      `${common}产出格式：{"title": string, "columns": string[], "rows": string[][]}。` +
      'columns 2–4 列、rows 每行长度等于列数；内容必须来自给定卡片，不得编造事实。'
    );
  }
  return (
    `${common}产出格式：{"title": string, "items": [{"name": string, "scoreA": number, "scoreB": number}]}。` +
    'items 2–8 个，scoreA/scoreB 为 0–100 的整数（收益维度 / 成本维度）；name 必须来自给定卡片，不得编造。'
  );
}

function buildUserMessage(req: CraftsmanRequest): string {
  const cards = req.cards.map((card, index) => `${index + 1}. ${describeCardForPrompt(card)}`).join('\n');
  return `指令：${req.prompt.trim() || '把选中的卡片整理成可用的结构化卡片'}\n\n选中的卡片（${req.cards.length} 张）：\n${cards}`;
}

import { evaluateFormula } from '@/lib/safeFormula';

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) return fenced[1].trim();
  return trimmed;
}

function asStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new CraftsmanError(`${label} 不是非空数组`);
  return value.map((item) => {
    if (typeof item !== 'string') throw new CraftsmanError(`${label} 含非字符串项`);
    return item;
  });
}

/** 把不可信的模型输出收敛成合法的表格载荷。 */
export function parseTablePayload(raw: unknown, fallbackTitle: string): TableDraft {
  if (!raw || typeof raw !== 'object') throw new CraftsmanError('返回不是 JSON 对象');
  const record = raw as Record<string, unknown>;

  const columns = asStringArray(record.columns, 'columns').slice(0, 4);
  if (columns.length < 2) throw new CraftsmanError('columns 少于 2 列');
  if (!Array.isArray(record.rows) || record.rows.length === 0) throw new CraftsmanError('rows 为空');

  const rows = record.rows.slice(0, 30).map((row) => {
    if (!Array.isArray(row)) throw new CraftsmanError('rows 含非数组行');
    return columns.map((_, index) => String(row[index] ?? '—').slice(0, 200));
  });

  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim().slice(0, 60) : fallbackTitle;
  return { title, columns: columns.map((column) => column.slice(0, 30)), rows };
}

/** 把不可信的模型输出收敛成合法的交互载荷（支持 decision_simulator / weighted_matrix / formula_calculator / flashcard_deck）。 */
export function parseInteractivePayload(raw: unknown, fallbackTitle: string): InteractivePayload {
  if (!raw || typeof raw !== 'object') throw new CraftsmanError('返回不是 JSON 对象');
  const record = raw as Record<string, unknown>;
  const title =
    typeof record.title === 'string' && record.title.trim() ? record.title.trim().slice(0, 60) : fallbackTitle;
  const widgetType = typeof record.widgetType === 'string' ? record.widgetType.trim() : '';

  // 1) 主动回忆抽认卡（flashcard_deck）：仅当显式指定类型或 flashcards 非空时进入，避免 LLM 填 [] 误判
  if (
    widgetType === 'flashcard_deck' ||
    (!widgetType && Array.isArray(record.flashcards) && record.flashcards.length > 0)
  ) {
    const rawCards = Array.isArray(record.flashcards) ? record.flashcards : [];
    const cards = rawCards
      .slice(0, 20)
      .map((entry, idx) => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const front = typeof obj.front === 'string' ? obj.front.trim().slice(0, 200) : '';
        const back = typeof obj.back === 'string' ? obj.back.trim().slice(0, 400) : '';
        if (!front || !back) return null;
        return {
          id: `c${idx + 1}`,
          front,
          back,
          ...(typeof obj.sourceCardId === 'string' && obj.sourceCardId.trim()
            ? { sourceCardId: obj.sourceCardId.trim() }
            : {}),
        };
      })
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    if (cards.length === 0) throw new CraftsmanError('flashcards 为空');
    return {
      title,
      widgetType: 'flashcard_deck',
      prompt: fallbackTitle,
      state: { currentIndex: 0 },
      customConfig: { deck: { cards }, generator: 'ai-craftsman' },
    };
  }

  // 2) 通用参数模拟器（formula_calculator）
  if (
    widgetType === 'formula_calculator' ||
    (!widgetType &&
      Array.isArray(record.inputs) &&
      record.inputs.length > 0 &&
      Array.isArray(record.outputs) &&
      record.outputs.length > 0)
  ) {
    const rawInputs = Array.isArray(record.inputs) ? record.inputs : [];
    const rawOutputs = Array.isArray(record.outputs) ? record.outputs : [];
    const usedInputKeys = new Set<string>();
    const inputs = rawInputs
      .slice(0, 8)
      .map((entry, idx) => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const rawKey = typeof obj.key === 'string' ? obj.key.replace(/[^a-zA-Z0-9_]/g, '') : '';
        const baseKey =
          rawKey && /^[a-zA-Z_]/.test(rawKey) && rawKey !== '__proto__' && rawKey !== 'constructor'
            ? rawKey
            : `var_${idx + 1}`;
        let key = baseKey;
        let suffix = 2;
        while (usedInputKeys.has(key)) {
          key = `${baseKey}_${suffix++}`;
        }
        usedInputKeys.add(key);
        const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 24) : key;
        const min = Number.isFinite(Number(obj.min)) ? Number(obj.min) : 0;
        const max = Number.isFinite(Number(obj.max)) && Number(obj.max) > min ? Number(obj.max) : min + 100;
        const step = Number.isFinite(Number(obj.step)) && Number(obj.step) > 0 ? Number(obj.step) : 1;
        const defVal = Number.isFinite(Number(obj.defaultValue))
          ? Math.min(max, Math.max(min, Number(obj.defaultValue)))
          : Math.round((min + max) / 2);
        const unit = typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim().slice(0, 12) : undefined;
        return { key, label, min, max, step, defaultValue: defVal, ...(unit ? { unit } : {}) };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const sampleVars: Record<string, number> = {};
    for (const field of inputs) sampleVars[field.key] = field.defaultValue;
    const outputs = rawOutputs
      .slice(0, 6)
      .map((entry, idx) => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const formula = typeof obj.formula === 'string' ? obj.formula.trim().slice(0, 200) : '';
        if (!formula) return null;
        try {
          evaluateFormula(formula, sampleVars);
        } catch {
          return null;
        }
        const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 24) : `指标 ${idx + 1}`;
        const unit = typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim().slice(0, 12) : undefined;
        const decimals = Number.isFinite(Number(obj.decimals)) ? Math.max(0, Math.min(4, Math.round(Number(obj.decimals)))) : 1;
        return { label, formula, ...(unit ? { unit } : {}), decimals, highlight: idx === 0 || obj.highlight === true };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    if (inputs.length === 0 || outputs.length === 0) throw new CraftsmanError('参数模拟器缺少 inputs 或 outputs');
    const initState: Record<string, number> = {};
    for (const field of inputs) initState[field.key] = field.defaultValue;
    return {
      title,
      widgetType: 'formula_calculator',
      prompt: fallbackTitle,
      state: initState,
      customConfig: { formula: { inputs, outputs }, generator: 'ai-craftsman' },
    };
  }

  // 3) 通用多维加权矩阵（weighted_matrix）
  if (
    widgetType === 'weighted_matrix' ||
    (!widgetType &&
      Array.isArray(record.dimensions) &&
      record.dimensions.length > 0 &&
      Array.isArray(record.options) &&
      record.options.length > 0)
  ) {
    const rawDims = Array.isArray(record.dimensions) ? record.dimensions : [];
    const rawOpts = Array.isArray(record.options) ? record.options : [];
    const usedDimKeys = new Set<string>();
    const rawKeyByDimKey = new Map<string, string>();
    const dimensions = rawDims
      .slice(0, 5)
      .map((entry, idx) => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const originalKey = typeof obj.key === 'string' ? obj.key.trim() : '';
        const cleanedKey = originalKey.replace(/[^a-zA-Z0-9_]/g, '');
        const baseKey = cleanedKey || `d${idx + 1}`;
        let key = baseKey;
        let suffix = 2;
        while (usedDimKeys.has(key)) {
          key = `${baseKey}_${suffix++}`;
        }
        usedDimKeys.add(key);
        if (originalKey) rawKeyByDimKey.set(key, originalKey);
        const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 20) : `维度 ${idx + 1}`;
        const defaultWeight = clampScore(obj.defaultWeight ?? Math.round(100 / Math.max(1, rawDims.length)));
        return { key, label, defaultWeight };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const options = rawOpts
      .slice(0, 8)
      .map((entry, idx) => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 28) : `方案 ${idx + 1}`;
        const rawScores = obj.scores && typeof obj.scores === 'object' ? (obj.scores as Record<string, unknown>) : {};
        const scores: Record<string, number> = {};
        for (const dim of dimensions) {
          const origKey = rawKeyByDimKey.get(dim.key);
          const rawScore =
            rawScores[dim.key] !== undefined
              ? rawScores[dim.key]
              : origKey && rawScores[origKey] !== undefined
                ? rawScores[origKey]
                : rawScores[dim.label];
          scores[dim.key] = clampScore(rawScore);
        }
        const note = typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim().slice(0, 100) : undefined;
        return { name, scores, ...(note ? { note } : {}) };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    if (dimensions.length < 2 || options.length < 2) {
      throw new CraftsmanError('多维矩阵至少需要 2 个维度和 2 个方案');
    }
    const initState: Record<string, number> = {};
    for (const dim of dimensions) initState[`w_${dim.key}`] = dim.defaultWeight;
    return {
      title,
      widgetType: 'weighted_matrix',
      prompt: fallbackTitle,
      state: initState,
      customConfig: { matrix: { dimensions, options }, generator: 'ai-craftsman' },
    };
  }

  // 4) 默认向后兼容：双维权衡器（decision_simulator）
  if (!Array.isArray(record.items)) throw new CraftsmanError('items 缺失');

  const items: WidgetItem[] = record.items.slice(0, 8).map((item, index) => {
    if (!item || typeof item !== 'object') throw new CraftsmanError('items 含非对象');
    const entry = item as Record<string, unknown>;
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 24) : `方案 ${index + 1}`;
    const scoreA = clampScore(entry.scoreA);
    const scoreB = clampScore(entry.scoreB);
    return { name, scoreA, scoreB };
  });
  if (items.length < 2) throw new CraftsmanError('items 少于 2 项');

  return {
    title,
    widgetType: 'decision_simulator',
    prompt: fallbackTitle,
    state: { weightA: 60 },
    customConfig: { items, generator: 'deepseek' },
  };
}

function clampScore(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 60;
  return Math.min(100, Math.max(0, Math.round(num)));
}

export async function craftWithDeepSeek(req: CraftsmanRequest, options: DeepSeekOptions): Promise<CraftsmanResult> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new CraftsmanError('未填写 DeepSeek API Key');

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(req.output) },
    { role: 'user', content: buildUserMessage(req) },
  ];

  let body: ChatCompletionResponse;
  try {
    let response: Response;
    try {
      response = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: options.model || 'deepseek-chat',
          messages,
          temperature: 0.2,
          max_tokens: 1200,
          response_format: { type: 'json_object' },
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError') {
        throw new CraftsmanError('请求超时（30s）');
      }
      throw new CraftsmanError(`网络请求失败：${error instanceof Error ? error.message : String(error)}`);
    }

    if (!response.ok) {
      let detail = `${response.status}`;
      try {
        const errBody = (await response.json()) as ChatCompletionResponse | null;
        if (errBody?.error?.message) detail = `${response.status} ${errBody.error.message}`;
      } catch {
        // 忽略响应体解析失败
      }
      throw new CraftsmanError(`DeepSeek 返回错误：${detail}`);
    }

    try {
      const json = (await response.json()) as ChatCompletionResponse | null;
      if (!json || typeof json !== 'object') throw new Error('empty');
      body = json;
    } catch (error) {
      if (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError') {
        throw new CraftsmanError('请求超时（30s）');
      }
      throw new CraftsmanError('DeepSeek 返回内容不是合法 JSON');
    }
  } finally {
    clearTimeout(timeout);
  }

  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new CraftsmanError('DeepSeek 返回空内容');

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(content));
  } catch {
    throw new CraftsmanError('返回内容不是合法 JSON');
  }

  const fallbackTitle = `AI 生成：${shortPrompt(req.prompt, req.output === 'table' ? '要点对比' : '多维权衡')}`;
  const meta = {
    prompt: req.prompt.trim() || fallbackTitle,
    sourceCardIds: req.cards.map((card) => card.id),
    model: `deepseek:${options.model || 'deepseek-chat'}`,
  };

  if (req.output === 'table') {
    return { cardType: 'note', payload: parseTablePayload(parsed, fallbackTitle), meta };
  }
  return {
    cardType: 'interactive',
    payload: parseInteractivePayload(parsed, fallbackTitle),
    meta,
  };
}
