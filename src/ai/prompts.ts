/**
 * 晶体 AI 快捷指令库（Slash Commands + 用户自定义模板）。
 *
 * 参考 Notion AI 的快捷命令与自定义 Prompt 体系：
 * - 内置 4 组高频场景命令（写作与提炼 / 整理与归档 / 视图编排 / 思考与复盘），在对话输入 `/` 或点快捷指令按钮即可呼出；
 * - 支持用户将常用工作流存为自定义模板（localStorage 持久化，纯本地）。
 */

export type AiPromptCategory = 'write' | 'organize' | 'view' | 'think' | 'custom';

export interface AiPromptTemplate {
  id: string;
  /** 简短指令名（支持用 `/command` 搜索，如 `summary` / `todo`） */
  command: string;
  label: string;
  description: string;
  category: AiPromptCategory;
  prompt: string;
  /** true = 填入输入框待用户补充细节；false = 点选直接发送 */
  needsInput?: boolean;
  isCustom?: boolean;
}

export const AI_PROMPT_CATEGORY_LABELS: Record<AiPromptCategory, string> = {
  custom: '我的常用',
  write: '写作与提炼',
  organize: '整理与归档',
  view: '视图与空间',
  think: '思考与复盘',
};

export const BUILTIN_AI_PROMPTS: readonly AiPromptTemplate[] = [
  // 写作与提炼
  {
    id: 'builtin_summary',
    command: 'summary',
    label: '提炼核心要点',
    description: '总结当前范围的核心结论、关键事实与可行动建议',
    category: 'write',
    prompt: '请帮我提炼当前范围内笔记的核心要点、关键结论与下一步行动项，保持精炼并标注卡片来源。',
  },
  {
    id: 'builtin_action_items',
    command: 'todo',
    label: '提取行动待办',
    description: '从笔记中揪出所有待办、阻塞项与截止时间',
    category: 'write',
    prompt: '请从当前范围的笔记中提取所有可执行的待办事项（按优先级排序），如果有合适的看板待办列也可以提议加入。',
  },
  {
    id: 'builtin_compare',
    command: 'compare',
    label: '多卡对比成表',
    description: '把相关卡片提炼成一张结构化对比表文档卡',
    category: 'write',
    prompt: '请对比当前范围里最相关的卡片核心观点、优缺点与适用场景，并提议生成一张结构化对比表文档卡。',
  },
  {
    id: 'builtin_meeting',
    command: 'meeting',
    label: '整理会议 / 谈话纪要',
    description: '把零散速记整理成「背景 · 结论 · 待办」并拆卡',
    category: 'write',
    prompt: '请把下面这段零散记录整理成结构化纪要（核心结论、关键分歧、下一步行动），并提议拆成卡片入库：\n',
    needsInput: true,
  },
  // 整理与归档
  {
    id: 'builtin_triage',
    command: 'triage',
    label: '整理收集箱归库',
    description: '扫描「未归类」卡片，逐张给出主库与文件夹归属建议',
    category: 'organize',
    prompt: '帮我整理未归类收集箱里的卡片，逐张给出最合适的主库与文件夹归属提案。',
  },
  {
    id: 'builtin_tags',
    command: 'tags',
    label: '治理 #标签体系',
    description: '合并近义/重复标签，为无标签卡片自动推荐标签',
    category: 'organize',
    prompt: '请梳理现有标签体系，找出可以合并或清理的重复标签，并为当前范围里缺少标签的卡片推荐合适 #标签。',
  },
  {
    id: 'builtin_split',
    command: 'split',
    label: '长想法拆分为多张卡片',
    description: '把一段脑暴或长文按主题拆成独立原子卡片并分类',
    category: 'organize',
    prompt: '请把下面这段想法按主题拆成几张独立卡片，并给出各自建议归属的主库和 #标签：\n1. ',
    needsInput: true,
  },
  // 视图与空间
  {
    id: 'builtin_board',
    command: 'board',
    label: '按主题编排白板 / 导图',
    description: '自动建分区或分支、挂载未上板卡片并梳理关系连线',
    category: 'view',
    prompt: '请先查看当前视图结构，再把本库尚未上板的卡片按主题分组/建分支挂载进去，必要时补充关键关系连线。',
  },
  {
    id: 'builtin_decision',
    command: 'decision',
    label: '生成多维权衡交互卡',
    description: '把多个备选方案做成可调权重的活体决策卡',
    category: 'view',
    prompt: '请基于当前范围里的备选方案，提炼一张多维权衡交互卡（收益与成本维度），方便我拖动滑块做决策。',
  },
  // 思考与复盘
  {
    id: 'builtin_review',
    command: 'review',
    label: '每日 / 阶段复盘',
    description: '回顾近期记录的主题脉络、收获亮点与遗留待办',
    category: 'think',
    prompt: '帮我复盘今天和最近记录的卡片，提炼核心主题、关键收获、值得深挖的问题与下一步待办。',
  },
  {
    id: 'builtin_connect',
    command: 'connect',
    label: '发现跨库隐藏关联',
    description: '找出当前内容与全库其他笔记的共鸣、冲突或互补点',
    category: 'think',
    prompt: '请在全库里查找与当前主题存在隐藏关联、互补观点或潜在矛盾的卡片，用引用标注出来并说明联系。',
  },
  {
    id: 'builtin_paper_read',
    command: 'paper',
    label: '论文精读拆解',
    description: '按「核心问题 · 方法创新 · 实验结论 · 局限与可改进点」拆解笔记或 PDF 摘录',
    category: 'write',
    prompt:
      '请结合当前笔记或 PDF 摘录，按「1. 核心问题与动机 · 2. 方法创新与直觉 · 3. 关键实验与消融 · 4. 局限性与我的改进/创新切入点」结构化精读拆解，并标注卡片或页码来源。',
  },
  {
    id: 'builtin_outline_map',
    command: 'outline',
    label: '生成学习大纲导图',
    description: '把当前主库或主题笔记梳理由浅入深的学习大纲，并提议编排进导图',
    category: 'view',
    prompt:
      '请基于当前范围里的资料与论文笔记，帮我设计一份由浅入深的系统学习大纲（前置基础 → 核心原理 → 经典论文 → 动手实践），并提议按章节在思维导图中建分支挂载对应卡片。',
  },
  {
    id: 'builtin_innovation',
    command: 'idea',
    label: '挖掘研究创新点',
    description: '交叉比对多篇论文与笔记，找出假设盲区、跨方法组合与可验证创新方向',
    category: 'think',
    prompt:
      '请交叉分析当前范围与全库相关论文/笔记，找出各方法的隐含假设、共同瓶颈与可组合之处，提炼 3 个具体且可验证的研究创新点（每个含：动机、核心思路、最小消融验证实验），并标注引用卡片。',
  },
  {
    id: 'builtin_critique',
    command: 'critique',
    label: '魔鬼代言人 / 挑战盲区',
    description: '从反方视角挑出当前想法里的假设漏洞与风险',
    category: 'think',
    prompt: '请扮演严谨的审稿人，指出当前笔记/方案里最容易被忽略的隐含假设、潜在风险与反例，并给出验证办法。',
  },
];

export const CUSTOM_PROMPTS_STORAGE_KEY = 'crystal_ai_custom_prompts_v1';
const MAX_CUSTOM_PROMPTS = 30;

function getSafePromptStorage(storage?: Storage): Storage | undefined {
  if (storage) return storage;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function loadCustomAiPrompts(storage?: Storage): AiPromptTemplate[] {
  const store = getSafePromptStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(CUSTOM_PROMPTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: AiPromptTemplate[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 32) : '';
      const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim().slice(0, 1000) : '';
      if (!label || !prompt) continue;
      const id =
        typeof rec.id === 'string' && rec.id
          ? rec.id
          : `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const command =
        typeof rec.command === 'string' && rec.command.trim()
          ? rec.command.trim().slice(0, 24)
          : label.toLowerCase().replace(/\s+/g, '-').slice(0, 16);
      out.push({
        id,
        command,
        label,
        description:
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim().slice(0, 60)
            : prompt.slice(0, 48),
        category: 'custom',
        prompt,
        needsInput: Boolean(rec.needsInput),
        isCustom: true,
      });
      if (out.length >= MAX_CUSTOM_PROMPTS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomAiPrompts(prompts: readonly AiPromptTemplate[], storage?: Storage): void {
  const store = getSafePromptStorage(storage);
  if (!store) return;
  try {
    store.setItem(CUSTOM_PROMPTS_STORAGE_KEY, JSON.stringify(prompts.slice(0, MAX_CUSTOM_PROMPTS)));
  } catch {
    // 忽略配额错误
  }
}

export function addCustomAiPrompt(
  current: readonly AiPromptTemplate[],
  input: { label: string; prompt: string; needsInput?: boolean },
): AiPromptTemplate[] {
  const label = input.label.trim().slice(0, 32);
  const prompt = input.prompt.trim().slice(0, 1000);
  if (!label || !prompt) return [...current];
  const created: AiPromptTemplate = {
    id: `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    command: label.toLowerCase().replace(/\s+/g, '-').slice(0, 16),
    label,
    description: prompt.replace(/\s+/g, ' ').slice(0, 48),
    category: 'custom',
    prompt,
    needsInput: Boolean(input.needsInput),
    isCustom: true,
  };
  return [created, ...current].slice(0, MAX_CUSTOM_PROMPTS);
}

export function deleteCustomAiPrompt(
  current: readonly AiPromptTemplate[],
  id: string,
): AiPromptTemplate[] {
  return current.filter((item) => item.id !== id);
}

export function filterAiPrompts(
  all: readonly AiPromptTemplate[],
  query: string,
): AiPromptTemplate[] {
  const q = query.trim().replace(/^\/+/, '').toLowerCase();
  if (!q) return [...all];
  return all.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.command.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q),
  );
}
