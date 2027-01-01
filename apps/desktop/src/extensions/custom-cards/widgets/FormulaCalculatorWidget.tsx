/**
 * P1-5：通用声明式参数模拟器（formula_calculator）。
 *
 * 通过无 `eval` 的安全递归下降公式引擎 `evaluateFormula` 实时计算多组输出指标，
 * 可用于预算估算、ROI 测算、实验参数配比、吞吐/成本建模等任意场景。
 */

import { useMemo } from 'react';
import { useApp } from '@/app/store';
import { EmptyState, RangeSlider, cn } from '@/components/ui';
import type { InteractiveCard } from '@lumir/core/domain/types';
import { evaluateFormula } from '@lumir/core/lib/safeFormula';

function readNum(val: number | string | undefined, fallback: number): number {
  const n = typeof val === 'string' ? Number(val) : val;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

export function FormulaCalculatorWidget({
  card,
  compact = false,
}: {
  card: InteractiveCard;
  compact?: boolean;
}) {
  const { actions } = useApp();
  const cfg = card.payload.customConfig?.formula;
  const stored = card.payload.state ?? {};

  const variables = useMemo(() => {
    const vars: Record<string, number> = {};
    if (!cfg) return vars;
    for (const field of cfg.inputs) {
      vars[field.key] = Math.min(
        field.max,
        Math.max(field.min, readNum(stored[field.key], field.defaultValue)),
      );
    }
    return vars;
  }, [cfg, stored]);

  if (!cfg || cfg.inputs.length === 0 || cfg.outputs.length === 0) {
    return (
      <EmptyState
        title="参数模拟器尚未配置公式"
        description="选中包含数据与公式的笔记卡，让 Lumir AI 一键生成可拖动滑块的参数计算器"
        className={compact ? 'py-5' : undefined}
      />
    );
  }

  const results = cfg.outputs.map((out) => {
    let val = 0;
    let error = false;
    try {
      val = evaluateFormula(out.formula, variables);
    } catch {
      error = true;
    }
    const decimals =
      typeof out.decimals === 'number' && Number.isFinite(out.decimals)
        ? Math.max(0, Math.min(4, Math.floor(out.decimals)))
        : 1;
    const formatted = error ? '—' : Number.isInteger(val) && decimals === 0 ? String(val) : val.toFixed(decimals);
    return { ...out, formatted };
  });

  const updateInput = (key: string, value: number) => {
    actions.updateWidgetState(card.id, { ...stored, [key]: value });
  };

  return (
    <div className={compact ? 'space-y-2.5' : 'space-y-3.5'}>
      {/* 输出指标看板 */}
      <div className={cn('grid gap-2', results.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
        {results.map((res, idx) => (
          <div
            key={`${res.label}-${idx}`}
            className={cn(
              'rounded-xl border px-3 py-2',
              res.highlight
                ? 'border-accent-200 bg-accent-50/70'
                : 'border-line-soft bg-paper/75',
            )}
          >
            <p className="truncate text-[11px] text-ink-500">{res.label}</p>
            <p
              className={cn(
                'mt-0.5 whitespace-nowrap font-mono font-bold tabular-nums',
                compact ? 'text-[16px]' : 'text-[20px]',
                res.highlight ? 'text-accent-700' : 'text-ink-950',
              )}
            >
              {res.formatted}
              {res.unit ? <span className="ml-1 text-[11.5px] font-medium text-ink-500">{res.unit}</span> : null}
            </p>
          </div>
        ))}
      </div>

      {/* 可调参数滑块 */}
      <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
        {cfg.inputs.map((field) => (
          <RangeSlider
            key={field.key}
            label={field.label}
            value={variables[field.key] ?? field.defaultValue}
            min={field.min}
            max={field.max}
            step={field.step}
            onChange={(v) => updateInput(field.key, v)}
            formatValue={(v) => `${v}${field.unit ? ` ${field.unit}` : ''}`}
          />
        ))}
      </div>
    </div>
  );
}
