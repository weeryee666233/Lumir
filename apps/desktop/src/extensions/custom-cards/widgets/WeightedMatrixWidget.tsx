/**
 * P1-5：通用多维加权决策矩阵（weighted_matrix）。
 *
 * 支持 2–5 个自定义维度滑块，实时归一化计算每个方案的加权总分并动态重排；
 * 当此交互卡绑定了可回写文档表时，支持一键把当前权重下的最优结论写入绑定表格！
 */

import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, Chip, EmptyState, RangeSlider } from '@/components/ui';
import type { InteractiveCard } from '@lumir/core/domain/types';

function numOf(val: number | string | undefined, fallback: number): number {
  const n = typeof val === 'string' ? Number(val) : val;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

export function WeightedMatrixWidget({
  card,
  compact = false,
}: {
  card: InteractiveCard;
  compact?: boolean;
}) {
  const { state, actions } = useApp();
  const matrix = card.payload.customConfig?.matrix;
  const stored = card.payload.state ?? {};

  if (!matrix || matrix.dimensions.length === 0 || matrix.options.length === 0) {
    return (
      <EmptyState
        title="多维矩阵配置为空"
        description="选中几张对比笔记卡，让 Lumir AI 一键生成多维权重矩阵"
        className={compact ? 'py-5' : undefined}
      />
    );
  }

  const weights = matrix.dimensions.map((dim) => ({
    ...dim,
    value: Math.max(0, Math.min(100, numOf(stored[`w_${dim.key}`], dim.defaultWeight))),
  }));
  const weightSum = weights.reduce((acc, d) => acc + d.value, 0) || 1;

  const ranked = matrix.options
    .map((opt, idx) => {
      const total = weights.reduce((acc, dim) => {
        const s = numOf(opt.scores?.[dim.key], 50);
        return acc + (s * dim.value) / weightSum;
      }, 0);
      return { ...opt, idx, total: Math.round(total * 10) / 10 };
    })
    .sort((a, b) => b.total - a.total || a.idx - b.idx);

  const writableBinding = state.db.bindings.find(
    (b) => b.interactiveCardId === card.id && b.permission === 'read_write',
  );

  const updateWeight = (dimKey: string, value: number) => {
    actions.updateWidgetState(card.id, { ...stored, [`w_${dimKey}`]: value });
  };

  const handleWriteBack = () => {
    const winner = ranked[0];
    if (!winner) return;
    const weightSummary = weights
      .map((w) => `${w.label}${Math.round((w.value / weightSum) * 100)}%`)
      .join('/');
    actions.writeWidgetRow(card.id, [
      winner.name,
      `${winner.total} 分`,
      weightSummary,
    ]);
  };

  return (
    <div className={compact ? 'space-y-2.5' : 'space-y-3.5'}>
      <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
        {weights.map((dim) => {
          const pct = Math.round((dim.value / weightSum) * 100);
          return (
            <RangeSlider
              key={dim.key}
              label={dim.label}
              value={dim.value}
              min={0}
              max={100}
              step={5}
              onChange={(v) => updateWeight(dim.key, v)}
              formatValue={() => `${pct}%`}
            />
          );
        })}
      </div>

      <div className={compact ? 'space-y-1.5 pt-1' : 'space-y-2.5 pt-1'}>
        {ranked.map((item, rank) => (
          <div key={`${item.name}-${item.idx}`} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                {rank === 0 ? (
                  <Chip tone="accent" className="shrink-0 px-1.5">
                    首选
                  </Chip>
                ) : (
                  <span className="shrink-0 font-mono text-[11px] text-ink-400">#{rank + 1}</span>
                )}
                <span className="truncate text-body font-medium text-ink-800">{item.name}</span>
              </span>
              <span className="shrink-0 font-mono text-caption font-semibold tabular-nums text-accent-600">
                {item.total.toFixed(1)} 分
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100">
              <div
                className={
                  rank === 0
                    ? 'h-full rounded-full bg-accent-500 transition-[width] duration-300 ease-out'
                    : 'h-full rounded-full bg-ink-300 transition-[width] duration-300 ease-out'
                }
                style={{ width: `${Math.min(100, Math.max(0, item.total))}%` }}
              />
            </div>
            {!compact && item.note ? (
              <p className="text-[11.5px] text-ink-400">{item.note}</p>
            ) : null}
          </div>
        ))}
      </div>

      {writableBinding && ranked[0] ? (
        <div className="flex justify-end border-t border-line-soft pt-2">
          <Button variant="soft" size="xs" onClick={handleWriteBack}>
            <Icon name="arrowUpRight" className="h-3 w-3" />
            回写首选「{ranked[0].name}」到绑定表格
          </Button>
        </div>
      ) : null}
    </div>
  );
}
