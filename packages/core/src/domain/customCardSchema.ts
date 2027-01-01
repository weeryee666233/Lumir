/**
 * 自定义卡片模板的 Schema v5 数据规范化与安全校验（核心持久化层）。
 *
 * 保留在核心 domain 中，使 `migrate.ts`、`syncMerge.ts` 与主 store 即使在卸载
 * 「自定义卡片工坊」扩展时也能无损读写、同步和校验用户既有模板数据。
 */

import { evaluateFormula } from '../lib/safeFormula';
import type {
  CustomCardTemplate,
  FormulaCalculatorConfig,
  FormulaInputField,
  FormulaOutputField,
} from './types';

const IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const MAX_INPUTS = 12;
const MAX_OUTPUTS = 8;
const MAX_TEMPLATES = 100;

export interface TemplateValidationResult {
  valid: boolean;
  errors: string[];
  /** 每个输入参数按下标对应的校验错误（若有） */
  inputErrors: Record<number, string>;
  /** 每个输出项按下标对应的公式错误（若有） */
  outputErrors: Record<number, string>;
}

/** 从公式配置生成卡片初始 state（每个输入字段取钳位后的默认值，键名统一 trim）。 */
export function defaultStateForFormula(formula: FormulaCalculatorConfig): Record<string, number> {
  const state: Record<string, number> = {};
  for (const field of formula.inputs) {
    const key = field.key.trim();
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const clamped = Math.min(field.max, Math.max(field.min, field.defaultValue));
    state[key] = Number.isFinite(clamped) ? clamped : field.min;
  }
  return state;
}

/** 校验公式配置和每一个输出公式（使用 safeFormula 预跑）。 */
export function validateFormulaConfig(formula: FormulaCalculatorConfig): TemplateValidationResult {
  const errors: string[] = [];
  const inputErrors: Record<number, string> = {};
  const outputErrors: Record<number, string> = {};

  if (!Array.isArray(formula.inputs) || formula.inputs.length === 0) {
    errors.push('至少需要 1 个输入参数');
  } else if (formula.inputs.length > MAX_INPUTS) {
    errors.push(`输入参数最多支持 ${MAX_INPUTS} 个`);
  }

  if (!Array.isArray(formula.outputs) || formula.outputs.length === 0) {
    errors.push('至少需要 1 个输出指标');
  } else if (formula.outputs.length > MAX_OUTPUTS) {
    errors.push(`输出指标最多支持 ${MAX_OUTPUTS} 个`);
  }

  const seenKeys = new Set<string>();
  const sampleVars: Record<string, number> = Object.create(null);
  const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const recordInputError = (idx: number, msg: string) => {
    inputErrors[idx] = inputErrors[idx] ? `${inputErrors[idx]}；${msg}` : msg;
    errors.push(msg);
  };

  for (let i = 0; i < (formula.inputs?.length ?? 0); i += 1) {
    const input = formula.inputs[i];
    const key = input.key.trim();
    if (!IDENTIFIER_RE.test(key) || RESERVED_KEYS.has(key)) {
      recordInputError(
        i,
        `第 ${i + 1} 个参数变量名「${key || '空'}」无效（仅支持字母、数字、下划线且不能以数字或保留关键字开头）`,
      );
    } else if (seenKeys.has(key)) {
      recordInputError(i, `参数变量名「${key}」重复`);
    } else {
      seenKeys.add(key);
    }
    if (!input.label.trim()) {
      recordInputError(i, `第 ${i + 1} 个参数缺少显示名称`);
    }
    if (!Number.isFinite(input.min) || !Number.isFinite(input.max) || input.min >= input.max) {
      recordInputError(i, `参数「${input.label || key}」的最小值必须小于最大值`);
    }
    if (!Number.isFinite(input.step) || input.step <= 0) {
      recordInputError(i, `参数「${input.label || key}」的步长必须大于 0`);
    }
    sampleVars[key] = Number.isFinite(input.defaultValue) ? input.defaultValue : input.min;
  }

  for (let i = 0; i < (formula.outputs?.length ?? 0); i += 1) {
    const out = formula.outputs[i];
    if (!out.label.trim()) {
      const msg = '指标名称不能为空';
      outputErrors[i] = outputErrors[i] ? `${outputErrors[i]}；${msg}` : msg;
      errors.push(`第 ${i + 1} 个输出指标缺少名称`);
    }
    const expr = out.formula.trim();
    if (!expr) {
      const msg = '公式不能为空';
      outputErrors[i] = outputErrors[i] ? `${outputErrors[i]}；${msg}` : msg;
      errors.push(`输出「${out.label || `#${i + 1}`}」：${msg}`);
      continue;
    }
    if (/\b(?:__proto__|constructor|prototype)\b/.test(expr)) {
      const msg = '公式不能包含保留关键字';
      outputErrors[i] = msg;
      errors.push(`输出「${out.label || `#${i + 1}`}」：${msg}`);
      continue;
    }
    try {
      evaluateFormula(expr, sampleVars);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '公式语法错误';
      outputErrors[i] = msg;
      errors.push(`输出「${out.label || `#${i + 1}`}」：${msg}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    inputErrors,
    outputErrors,
  };
}

function sanitizeInputField(raw: unknown): FormulaInputField | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const key = typeof r.key === 'string' ? r.key.trim() : '';
  const label = typeof r.label === 'string' ? r.label.trim().slice(0, 40) : '';
  const min = Number(r.min);
  const max = Number(r.max);
  const step = Number(r.step);
  const rawDefault = Number(r.defaultValue);
  if (!IDENTIFIER_RE.test(key) || !label) return null;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return null;
  const safeStep = Number.isFinite(step) && step > 0 ? step : Math.max(0.01, (max - min) / 100);
  const defaultValue = Number.isFinite(rawDefault) ? Math.min(max, Math.max(min, rawDefault)) : min;
  const unit = typeof r.unit === 'string' && r.unit.trim() ? r.unit.trim().slice(0, 16) : undefined;
  return {
    key,
    label,
    min,
    max,
    step: safeStep,
    defaultValue,
    ...(unit ? { unit } : {}),
  };
}

function sanitizeOutputField(raw: unknown): FormulaOutputField | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const label = typeof r.label === 'string' ? r.label.trim().slice(0, 48) : '';
  const formula = typeof r.formula === 'string' ? r.formula.trim().slice(0, 240) : '';
  if (!label || !formula) return null;
  const rawDecimals = r.decimals === undefined ? 1 : Number(r.decimals);
  const decimals = Number.isFinite(rawDecimals) ? Math.max(0, Math.min(4, Math.round(rawDecimals))) : 1;
  const unit = typeof r.unit === 'string' && r.unit.trim() ? r.unit.trim().slice(0, 20) : undefined;
  const highlight = r.highlight === true ? true : undefined;
  return {
    label,
    formula,
    decimals,
    ...(unit ? { unit } : {}),
    ...(highlight ? { highlight } : {}),
  };
}

export function sanitizeFormulaConfig(raw: unknown): FormulaCalculatorConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawInputs = Array.isArray(r.inputs) ? r.inputs : [];
  const rawOutputs = Array.isArray(r.outputs) ? r.outputs : [];
  const seenKeys = new Set<string>();
  const inputs: FormulaInputField[] = [];
  for (const item of rawInputs) {
    if (inputs.length >= MAX_INPUTS) break;
    const clean = sanitizeInputField(item);
    if (!clean || seenKeys.has(clean.key)) continue;
    seenKeys.add(clean.key);
    inputs.push(clean);
  }
  const outputs: FormulaOutputField[] = [];
  for (const item of rawOutputs) {
    if (outputs.length >= MAX_OUTPUTS) break;
    const clean = sanitizeOutputField(item);
    if (!clean) continue;
    outputs.push(clean);
  }
  if (inputs.length === 0 || outputs.length === 0) return null;
  const formula: FormulaCalculatorConfig = { inputs, outputs };
  const validation = validateFormulaConfig(formula);
  if (!validation.valid) return null;
  return formula;
}

/** 规范化从 prefs / 备份加载的用户模板数组（过滤损坏条目与重复 id）。 */
export function normalizeCustomCardTemplates(raw: unknown): CustomCardTemplate[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: CustomCardTemplate[] = [];
  for (const item of raw) {
    if (out.length >= MAX_TEMPLATES) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : '';
    const title = typeof r.title === 'string' ? r.title.trim().slice(0, 60) : '';
    if (!id || !title || seen.has(id)) continue;
    const formula = sanitizeFormulaConfig(r.formula);
    if (!formula) continue;
    seen.add(id);
    const description =
      typeof r.description === 'string' && r.description.trim()
        ? r.description.trim().slice(0, 160)
        : undefined;
    const icon = typeof r.icon === 'string' && r.icon.trim() ? r.icon.trim().slice(0, 8) : undefined;
    const now = Date.now();
    const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : now;
    const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : createdAt;
    out.push({
      id,
      title,
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
      formula,
      createdAt,
      updatedAt,
    });
  }
  return out.length > 0 ? out : undefined;
}
