/**
 * 自定义卡片模板领域模型：内置预设、结构校验、公式预检与 JSON 导入导出。
 *
 * 原则：
 * - 纯声明式 JSON（基于 safeFormula 无 eval 求值器），安全可分享；
 * - 严格校验变量名、范围、步长与公式合法性，导入外部 JSON 时绝不信任原始输入。
 */

import {
  defaultStateForFormula,
  normalizeCustomCardTemplates,
  sanitizeFormulaConfig,
  validateFormulaConfig,
  type TemplateValidationResult,
} from '../../domain/customCardSchema';
import type { CustomCardTemplate, FormulaCalculatorConfig } from '../../domain/types';

export {
  defaultStateForFormula,
  normalizeCustomCardTemplates,
  validateFormulaConfig,
  type TemplateValidationResult,
};

export const LUMIR_CARD_TEMPLATE_FORMAT = 'lumir.card-template.v1' as const;

export const CUSTOM_CARD_ICONS = ['🧮', '📊', '💰', '⚡', '🎯', '⏱️', '📐', '🔬', '🌱', '🧠'] as const;

export interface CustomCardTemplateExport {
  format: typeof LUMIR_CARD_TEMPLATE_FORMAT;
  template: {
    title: string;
    description?: string;
    icon?: string;
    formula: FormulaCalculatorConfig;
  };
}

/** 官方内置预设模板（只读样本，可一键生成卡片或克隆到「我的模板」二次改造）。 */
export const BUILTIN_CARD_TEMPLATES: readonly CustomCardTemplate[] = [
  {
    id: 'builtin_compound_savings',
    title: '定投复利测算器',
    description: '按月定投金额、年化收益率与年限，实时估算期末总资产与复利收益占比。',
    icon: '💰',
    formula: {
      inputs: [
        { key: 'monthly', label: '每月定投', min: 500, max: 30000, step: 500, defaultValue: 3000, unit: '元' },
        { key: 'rate', label: '年化收益率', min: 1, max: 20, step: 0.5, defaultValue: 7, unit: '%' },
        { key: 'years', label: '投入年限', min: 1, max: 30, step: 1, defaultValue: 10, unit: '年' },
      ],
      outputs: [
        {
          label: '期末总资产',
          formula: 'monthly * ((pow(1 + rate / 1200, years * 12) - 1) / (rate / 1200)) / 10000',
          unit: '万元',
          decimals: 2,
          highlight: true,
        },
        {
          label: '累计投入本金',
          formula: 'monthly * years * 12 / 10000',
          unit: '万元',
          decimals: 2,
        },
        {
          label: '纯复利收益',
          formula: '(monthly * ((pow(1 + rate / 1200, years * 12) - 1) / (rate / 1200)) - monthly * years * 12) / 10000',
          unit: '万元',
          decimals: 2,
        },
      ],
    },
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'builtin_project_roi',
    title: '项目 ROI 与回本周期',
    description: '评估独立项目或功能投入的研发成本、月净收益与回本所需月数。',
    icon: '📊',
    formula: {
      inputs: [
        { key: 'dev_cost', label: '前期投入', min: 1, max: 200, step: 1, defaultValue: 20, unit: '万' },
        { key: 'users', label: '付费用户数', min: 50, max: 10000, step: 50, defaultValue: 600, unit: '人' },
        { key: 'arpu', label: '人均月费', min: 10, max: 500, step: 10, defaultValue: 40, unit: '元' },
        { key: 'margin', label: '毛利率', min: 10, max: 95, step: 5, defaultValue: 75, unit: '%' },
      ],
      outputs: [
        {
          label: '月净现金流',
          formula: 'users * arpu * (margin / 100) / 10000',
          unit: '万/月',
          decimals: 2,
          highlight: true,
        },
        {
          label: '预计回本周期',
          formula: 'dev_cost / max(0.01, users * arpu * (margin / 100) / 10000)',
          unit: '个月',
          decimals: 1,
        },
        {
          label: '首年 ROI',
          formula: '((users * arpu * (margin / 100) * 12 / 10000) - dev_cost) / dev_cost * 100',
          unit: '%',
          decimals: 0,
        },
      ],
    },
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'builtin_reading_plan',
    title: '长书 / 论文阅读进度规划',
    description: '根据总页数、每日精读页数与复习系数，估算完读天数与总耗时。',
    icon: '⏱️',
    formula: {
      inputs: [
        { key: 'pages', label: '总页数', min: 20, max: 1200, step: 10, defaultValue: 320, unit: '页' },
        { key: 'daily_pages', label: '每日阅读', min: 5, max: 100, step: 5, defaultValue: 25, unit: '页/天' },
        { key: 'min_per_page', label: '单页耗时', min: 1, max: 15, step: 0.5, defaultValue: 3, unit: '分钟' },
      ],
      outputs: [
        {
          label: '预计完读天数',
          formula: 'ceil(pages / max(1, daily_pages))',
          unit: '天',
          decimals: 0,
          highlight: true,
        },
        {
          label: '每日投入时长',
          formula: 'daily_pages * min_per_page',
          unit: '分钟/天',
          decimals: 0,
        },
        {
          label: '总计投入时长',
          formula: 'pages * min_per_page / 60',
          unit: '小时',
          decimals: 1,
        },
      ],
    },
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'builtin_llm_6nd',
    title: '大模型训练算力 (6ND) 估算',
    description: '根据参数量、Token 规模与单卡有效算力估算总 FLOPs 与单卡 GPU 小时。',
    icon: '⚡',
    formula: {
      inputs: [
        { key: 'params_b', label: '参数量', min: 1, max: 70, step: 1, defaultValue: 7, unit: 'B' },
        { key: 'tokens_b', label: '训练 Token', min: 10, max: 1000, step: 10, defaultValue: 100, unit: 'B' },
        { key: 'gpu_tflops', label: '有效算力', min: 50, max: 1000, step: 10, defaultValue: 312, unit: 'TFLOPS' },
      ],
      outputs: [
        {
          label: '估算训练总算力 (6ND)',
          formula: '6 * params_b * tokens_b / 1000',
          unit: '×10²¹ FLOPs',
          decimals: 2,
          highlight: true,
        },
        {
          label: '单卡 GPU 小时',
          formula: '(6 * params_b * tokens_b * 1000000) / (gpu_tflops * 3600)',
          unit: 'GPU·h',
          decimals: 0,
        },
      ],
    },
    createdAt: 1,
    updatedAt: 1,
  },
];

export function validateCustomCardTemplate(
  draft: Pick<CustomCardTemplate, 'title' | 'formula'>,
): TemplateValidationResult {
  const formulaRes = validateFormulaConfig(draft.formula);
  const errors = [...formulaRes.errors];
  if (!draft.title.trim()) {
    errors.unshift('模板名称不能为空');
  }
  return {
    valid: errors.length === 0,
    errors,
    inputErrors: formulaRes.inputErrors,
    outputErrors: formulaRes.outputErrors,
  };
}

/** 序列化为可分享的标准 JSON 文本。 */
export function serializeCardTemplate(
  tpl: Pick<CustomCardTemplate, 'title' | 'description' | 'icon' | 'formula'>,
): string {
  const payload: CustomCardTemplateExport = {
    format: LUMIR_CARD_TEMPLATE_FORMAT,
    template: {
      title: tpl.title.trim(),
      ...(tpl.description?.trim() ? { description: tpl.description.trim() } : {}),
      ...(tpl.icon?.trim() ? { icon: tpl.icon.trim() } : {}),
      formula: {
        inputs: tpl.formula.inputs.map((i) => ({ ...i })),
        outputs: tpl.formula.outputs.map((o) => ({ ...o })),
      },
    },
  };
  return JSON.stringify(payload, null, 2);
}

/** 解析用户粘贴或上传的 JSON 模板（兼容标准包裹格式与裸模板对象）。 */
export function parseCardTemplateJson(
  jsonText: string,
): { ok: true; template: Omit<CustomCardTemplate, 'id' | 'createdAt' | 'updatedAt'> } | { ok: false; error: string } {
  const trimmed = jsonText.trim();
  if (!trimmed) return { ok: false, error: '请输入或选择模板 JSON 内容' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'JSON 格式解析失败，请检查括号与引号是否完整' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '模板 JSON 必须是一个对象' };
  }
  const root = parsed as Record<string, unknown>;
  if (root.format !== undefined && root.format !== LUMIR_CARD_TEMPLATE_FORMAT) {
    return { ok: false, error: `不支持的模板格式版本：${String(root.format)}` };
  }
  const body =
    root.template && typeof root.template === 'object' && !Array.isArray(root.template)
      ? (root.template as Record<string, unknown>)
      : root;

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 60) : '';
  if (!title) {
    return { ok: false, error: '模板缺少有效的 title（名称）字段' };
  }
  const formula = sanitizeFormulaConfig(body.formula);
  if (!formula) {
    return {
      ok: false,
      error: 'formula 配置无效：请确认至少包含 1 个合法输入参数与 1 个可通过安全求值的输出公式',
    };
  }
  const description =
    typeof body.description === 'string' && body.description.trim()
      ? body.description.trim().slice(0, 160)
      : undefined;
  const icon = typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim().slice(0, 8) : undefined;
  return {
    ok: true,
    template: {
      title,
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
      formula,
    },
  };
}

/** 创建一个干净的空白模板草稿。 */
export function createBlankTemplateDraft(): Omit<CustomCardTemplate, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    title: '未命名测算卡片',
    description: '',
    icon: '🧮',
    formula: {
      inputs: [
        { key: 'a', label: '单价', min: 1, max: 1000, step: 10, defaultValue: 100, unit: '元' },
        { key: 'b', label: '数量', min: 1, max: 100, step: 1, defaultValue: 10, unit: '件' },
      ],
      outputs: [
        {
          label: '总计',
          formula: 'a * b',
          unit: '元',
          decimals: 0,
          highlight: true,
        },
      ],
    },
  };
}
