/**
 * 文档内联 AI 写作引擎（Inline Writing Assistant）。
 *
 * 参考 Notion AI 最标志性的编辑体验：
 * - 不离开正在书写的文档，直接对「选中片段」或「当前文档上下文」做改写、润色、精简、扩写、翻译、续写、总结、提取待办；
 * - 支持真实远程模型流式输出（OpenAI / Claude / DeepSeek）与多轮微调（Refine）；
 * - 无 API Key 或网络异常时提供确定性本地离线回落，保证核心结构化能力永远可用。
 */

import type { AiPrefs } from '@/domain/types';
import { callProviderChat, isRemoteAiConfigured, providerModelId, type ProviderMessage } from './providers';

export type InlineAiMode = 'selection' | 'document';

export type InlineAiActionId =
  | 'improve'
  | 'shorter'
  | 'longer'
  | 'fix'
  | 'tone_professional'
  | 'tone_casual'
  | 'tone_direct'
  | 'bullets'
  | 'action_items'
  | 'explain'
  | 'translate_en'
  | 'translate_zh'
  | 'translate_ja'
  | 'continue'
  | 'summarize'
  | 'outline'
  | 'brainstorm'
  | 'pros_cons'
  | 'custom';

export interface InlineAiActionPreset {
  id: InlineAiActionId;
  label: string;
  shortLabel: string;
  modes: readonly InlineAiMode[];
  group: 'edit' | 'tone' | 'translate' | 'generate';
  instruction: string;
}

export const INLINE_AI_ACTIONS: readonly InlineAiActionPreset[] = [
  // 选区改写
  {
    id: 'improve',
    label: '润色表达',
    shortLabel: '润色',
    modes: ['selection'],
    group: 'edit',
    instruction: '在不改变原意的前提下，优化语言表达、增强流畅度与可读性，去除冗余口水话。',
  },
  {
    id: 'shorter',
    label: '精简压缩',
    shortLabel: '精简',
    modes: ['selection', 'document'],
    group: 'edit',
    instruction: '大幅精简篇幅，只保留核心事实与关键观点，尽量浓缩到原长度的一半以内。',
  },
  {
    id: 'longer',
    label: '扩写细化',
    shortLabel: '扩写',
    modes: ['selection'],
    group: 'edit',
    instruction: '保留原有核心立场，适当补充论证细节、具体例子或清晰分点，让表达更完整有力。',
  },
  {
    id: 'fix',
    label: '修正错别字与语病',
    shortLabel: '纠错',
    modes: ['selection'],
    group: 'edit',
    instruction: '仅修正错别字、标点符号与语法不通顺的地方，尽可能保留作者原有的用词与行文风格。',
  },
  {
    id: 'bullets',
    label: '转为要点清单',
    shortLabel: '提炼要点',
    modes: ['selection', 'document'],
    group: 'edit',
    instruction: '把内容提炼成清晰的 Markdown 无序要点列表，每条以加粗关键词开头，一目了然。',
  },
  {
    id: 'action_items',
    label: '提取待办清单',
    shortLabel: '提待办',
    modes: ['selection', 'document'],
    group: 'edit',
    instruction: '从内容中提取所有可执行行动项，使用 Markdown 待办列表（`- [ ] ...`）输出，按优先级排序。',
  },
  {
    id: 'explain',
    label: '通俗解释这段话',
    shortLabel: '解释',
    modes: ['selection'],
    group: 'edit',
    instruction: '用通俗易懂的语言解释这段内容的核心含义，并举一个贴近日常或工作场景的类比。',
  },
  // 语气切换
  {
    id: 'tone_professional',
    label: '更专业正式',
    shortLabel: '专业语气',
    modes: ['selection'],
    group: 'tone',
    instruction: '用专业、严谨、适合正式汇报或文档沉淀的语气重写，保持信息准确。',
  },
  {
    id: 'tone_casual',
    label: '更轻松自然',
    shortLabel: '轻松语气',
    modes: ['selection'],
    group: 'tone',
    instruction: '用自然、亲切、口语化但不失条理的语气重写，读起来像朋友交流。',
  },
  {
    id: 'tone_direct',
    label: '更直接果断',
    shortLabel: '直接语气',
    modes: ['selection'],
    group: 'tone',
    instruction: '去掉客套与铺垫，结论先行、表达直接利落。',
  },
  // 翻译
  {
    id: 'translate_en',
    label: '翻译为英文',
    shortLabel: '译英文',
    modes: ['selection', 'document'],
    group: 'translate',
    instruction: '翻译成地道、自然的英文（English），保留原有的 Markdown 结构与专业术语。',
  },
  {
    id: 'translate_zh',
    label: '翻译为简体中文',
    shortLabel: '译中文',
    modes: ['selection', 'document'],
    group: 'translate',
    instruction: '翻译成流畅、准确的简体中文，保留原有的 Markdown 结构，必要技术术语可保留英文。',
  },
  {
    id: 'translate_ja',
    label: '翻译为日文',
    shortLabel: '译日文',
    modes: ['selection'],
    group: 'translate',
    instruction: '翻译成自然礼貌的日文（日本語），保留原有格式。',
  },
  // 光标 / 全文生成
  {
    id: 'continue',
    label: '接着往下写',
    shortLabel: '续写',
    modes: ['document'],
    group: 'generate',
    instruction: '顺着当前文档的上下文、语气与结构自然地续写下一段或下一节内容，不要重复前文已写过的内容。',
  },
  {
    id: 'summarize',
    label: '总结全文摘要',
    shortLabel: '总结全文',
    modes: ['document'],
    group: 'generate',
    instruction: '为当前文档生成一份精炼的「核心摘要」区块（一句话结论 + 3-5 条关键要点），适合直接插入文首或文末。',
  },
  {
    id: 'outline',
    label: '生成结构大纲',
    shortLabel: '生成大纲',
    modes: ['document'],
    group: 'generate',
    instruction: '根据当前标题与已有内容，输出一份层次清晰的 Markdown 大纲（使用 ## / ### 标题和简短子要点）。',
  },
  {
    id: 'brainstorm',
    label: '头脑风暴灵感',
    shortLabel: '脑暴灵感',
    modes: ['document'],
    group: 'generate',
    instruction: '围绕当前主题发散 5-7 个有启发性的思路、角度或延伸问题，每条附一句话说明。',
  },
  {
    id: 'pros_cons',
    label: '列出优缺点对比',
    shortLabel: '优缺点',
    modes: ['selection', 'document'],
    group: 'generate',
    instruction: '围绕当前方案或主题，客观列出主要优势、潜在风险/缺点以及缓解建议。',
  },
];

export const INLINE_REFINE_CHIPS: ReadonlyArray<{ label: string; instruction: string }> = [
  { label: '更简短', instruction: '把上面的结果再压缩精简一些，保留最核心信息。' },
  { label: '更详细', instruction: '把上面的结果补充得更具体详细一些，增加关键细节。' },
  { label: '更专业', instruction: '把上面的结果调整为更专业严谨的书面语气。' },
  { label: '转成要点', instruction: '把上面的结果改写为清晰的要点列表。' },
];

export interface InlineAiRequest {
  mode: InlineAiMode;
  action: InlineAiActionId;
  /** 自由指令或微调指令 */
  customPrompt?: string;
  /** 文档标题 */
  docTitle: string;
  /** 文档完整 Markdown（用于上下文感知） */
  docMarkdown: string;
  /** 选区文本（mode === 'selection' 时传入） */
  selectedText?: string;
  /** 多轮微调时传入上一版 AI 输出 */
  previousOutput?: string;
  settings: AiPrefs;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onTextDelta?: (fullText: string) => void;
}

export interface InlineAiResult {
  content: string;
  model: string;
  warning?: string;
}

export function findInlineAiAction(id: InlineAiActionId): InlineAiActionPreset | undefined {
  return INLINE_AI_ACTIONS.find((item) => item.id === id);
}

function splitSentences(text: string): string[] {
  return text
    .split(/[\n。！？!?；;]+/)
    .map((line) => line.replace(/^[-*•\d.、\s#>\[\]xX]+/, '').trim())
    .filter((line) => line.length >= 2);
}

/** 确定性本地离线写作引擎：确保无 API Key 或断网时仍能产出干净可用的 Markdown。 */
export function runLocalInlineAi(req: InlineAiRequest, warning?: string): InlineAiResult {
  const source = (req.mode === 'selection' && req.selectedText?.trim()
    ? req.selectedText
    : req.docMarkdown
  ).trim();
  const sentences = splitSentences(source);
  const title = req.docTitle.trim() || sentences[0]?.slice(0, 24) || '当前文档';
  const baseText = req.previousOutput?.trim() || source;

  let content = '';

  switch (req.action) {
    case 'summarize': {
      const top = sentences.slice(0, 5);
      content = [
        `## 核心摘要`,
        '',
        top.length > 0
          ? top.map((item) => `- ${item.slice(0, 90)}`).join('\n')
          : `- 「${title}」目前正文较短，建议补充关键背景、结论与行动项。`,
      ].join('\n');
      break;
    }
    case 'bullets': {
      const items = splitSentences(baseText).slice(0, 8);
      content =
        items.length > 0
          ? items.map((item) => `- ${item}`).join('\n')
          : `- ${title}`;
      break;
    }
    case 'action_items': {
      const actionLike = splitSentences(baseText).filter((line) =>
        /(需要|计划|准备|待办|todo|跟进|完成|确认|验证|整理|联系|推进|修改|实现|评估|买|看)/i.test(line),
      );
      const picked = (actionLike.length > 0 ? actionLike : splitSentences(baseText)).slice(0, 6);
      content =
        picked.length > 0
          ? picked.map((item) => `- [ ] ${item.slice(0, 80)}`).join('\n')
          : `- [ ] 明确「${title}」的下一步执行人、截止时间与交付物`;
      break;
    }
    case 'shorter': {
      const items = splitSentences(baseText);
      const half = Math.max(1, Math.ceil(items.length / 2));
      content = items.length > 0 ? `${items.slice(0, half).join('；')}。` : baseText.trim();
      break;
    }
    case 'outline': {
      const seeds = sentences.slice(0, 4);
      content = [
        `## 1. 背景与核心问题`,
        `- ${seeds[0] || `明确「${title}」要解决的核心目标`}`,
        '',
        `## 2. 关键要点与分析`,
        `- ${seeds[1] || '梳理现状与主要约束条件'}`,
        `- ${seeds[2] || '对比关键方案与取舍依据'}`,
        '',
        `## 3. 结论与下一步行动`,
        `- [ ] ${seeds[3] || '确定首个可验证的最小落地步骤'}`,
      ].join('\n');
      break;
    }
    case 'pros_cons': {
      const first = sentences[0] || title;
      content = [
        `### 优势`,
        `- 聚焦明确：围绕「${first.slice(0, 48)}」展开，目标清晰`,
        `- 可逐步迭代验证，控制前期投入成本`,
        '',
        `### 风险与不足`,
        `- 隐含假设仍需结合真实场景数据验证`,
        `- 边界条件与长期维护成本尚未完全展开`,
        '',
        `### 建议`,
        `- 先选 1 个最小验证场景试跑，再决定是否全面推进`,
      ].join('\n');
      break;
    }
    case 'brainstorm': {
      content = [
        `### 围绕「${title}」的延伸思路`,
        `- **反推终局**：如果这件事半年后非常成功，最关键的 1 个指标是什么？`,
        `- **最小实验**：能否在 24 小时内用零成本方式验证核心假设？`,
        `- **常见误区**：同类实践中最容易踩坑的环节在哪里？`,
        `- **跨界借鉴**：其他领域有没有已经跑通的成熟解法？`,
        `- **减法视角**：如果砍掉一半需求，哪部分绝对不能删？`,
      ].join('\n');
      break;
    }
    case 'continue': {
      const tail = sentences.at(-1) || title;
      content = [
        `沿着「${tail.slice(0, 36)}」进一步展开，可以从以下三个维度补充细节：`,
        `- **具体依据**：支撑当前判断的关键事实或案例`,
        `- **边界条件**：在什么前提下成立、什么情况下需要调整`,
        `- **行动落点**：接下来第一步具体要验证或交付什么`,
      ].join('\n');
      break;
    }
    case 'improve':
    case 'fix':
    case 'tone_professional':
    case 'tone_casual':
    case 'tone_direct': {
      const cleaned = baseText
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/,,+/g, '，')
        .replace(/\.{4,}/g, '…')
        .trim();
      content = cleaned || title;
      break;
    }
    case 'translate_en':
    case 'translate_zh':
    case 'translate_ja':
    case 'explain':
    case 'longer':
    case 'custom':
    default: {
      const taskLabel = req.customPrompt?.trim() || findInlineAiAction(req.action)?.label || '写作处理';
      const items = splitSentences(baseText).slice(0, 5);
      content = [
        `> 本地离线模式已按「${taskLabel}」整理骨架（配置 OpenAI / Claude / DeepSeek 后可获得深度语义改写与翻译）：`,
        '',
        ...(items.length > 0
          ? items.map((item) => `- ${item}`)
          : [`- 围绕「${title}」补充核心论点、案例与行动步骤`]),
      ].join('\n');
      break;
    }
  }

  req.onTextDelta?.(content);
  return {
    content,
    model: 'local-crystal',
    ...(warning ? { warning } : {}),
  };
}

export async function runInlineAi(req: InlineAiRequest): Promise<InlineAiResult> {
  if (!isRemoteAiConfigured(req.settings)) {
    return runLocalInlineAi(req);
  }

  const preset = findInlineAiAction(req.action);
  const instruction = req.customPrompt?.trim() || preset?.instruction || '请优化这段内容。';
  const customStyle = req.settings.customInstructions?.trim();

  const systemParts = [
    '你是 Lumir 文档编辑器里的内联写作助手（类似 Notion AI）。',
    '输出规则（严格遵守）：',
    '1. **直接输出可直接插入或替换到文档中的最终 Markdown 正文**，不要寒暄（如“好的，以下是…”），不要用 ```markdown 代码块包裹整篇结果。',
    '2. 保持排版克制、清晰、可读，善用自然段落、小标题、无序列表或 `- [ ]` 待办列表。',
    '3. 忠实于用户原文事实，不凭空捏造数据。',
    customStyle ? `4. 遵循用户全局写作偏好：${customStyle}` : '',
  ].filter(Boolean);

  const docExcerpt = req.docMarkdown.trim().slice(0, 3600);
  const selectedExcerpt = (req.selectedText ?? '').trim().slice(0, 2400);

  const userParts: string[] = [];
  if (req.docTitle.trim()) {
    userParts.push(`【文档标题】${req.docTitle.trim()}`);
  }
  if (req.mode === 'selection' && selectedExcerpt) {
    userParts.push(`【当前文档背景参考】\n${docExcerpt || '（无更多上下文）'}`);
    userParts.push(`【需要处理的选中片段】\n${selectedExcerpt}`);
  } else {
    userParts.push(`【当前文档全文】\n${docExcerpt || '（空文档）'}`);
  }

  const messages: ProviderMessage[] = [
    { role: 'system', content: systemParts.join('\n') },
    { role: 'user', content: `${userParts.join('\n\n')}\n\n【写作任务】${instruction}` },
  ];

  if (req.previousOutput?.trim() && req.customPrompt?.trim()) {
    messages.splice(
      1,
      1,
      { role: 'user', content: `${userParts.join('\n\n')}\n\n【初始任务】${preset?.instruction ?? '协助写作'}` },
      { role: 'assistant', content: req.previousOutput.trim() },
      { role: 'user', content: `请按以下要求继续调整上一版结果，仍只输出最终正文：\n${req.customPrompt.trim()}` },
    );
  }

  let fullText = '';
  try {
    const res = await callProviderChat({
      settings: req.settings,
      messages,
      temperature: req.action === 'fix' || req.action.startsWith('translate_') ? 0.2 : 0.45,
      maxTokens: 1800,
      stream: true,
      signal: req.signal,
      fetchImpl: req.fetchImpl,
      onTextDelta: (delta) => {
        fullText += delta;
        req.onTextDelta?.(fullText);
      },
    });

    const content = (res.content || fullText).trim();
    return {
      content: content || '（未生成内容，请重试）',
      model: res.model || providerModelId(req.settings),
    };
  } catch (error) {
    if (req.signal?.aborted) {
      return {
        content: fullText.trim() || '已停止生成。',
        model: providerModelId(req.settings),
      };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return runLocalInlineAi(req, `远程模型调用失败（${reason}），已回落本地离线引擎`);
  }
}
