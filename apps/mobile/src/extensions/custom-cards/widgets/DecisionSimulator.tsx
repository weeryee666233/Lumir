/**
 * 多维权衡器（交互卡 · decision_simulator）。
 *
 * 一根「核心收益 vs 成本」权重滑条，把每个方案的两个基础分合成总分并实时重排。
 * 为什么用加权和而不是更"高级"的算法：采购讨论里人需要的是可解释的排序，
 * 权重挪到哪、名次为什么变，必须一眼说得清。方案清单来自 customConfig.items。
 */

import { useApp } from '@/app/store';
import { Chip, EmptyState, RangeSlider } from '@/components/ui';
import { DEMO_WIDGET_ITEMS } from '@/data/seed';
import type { InteractiveCard } from '@lumir/core/domain/types';

function readWeight(value: number | string | undefined): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 60;
}

export function DecisionSimulator({ card, compact = false }: { card: InteractiveCard; compact?: boolean }) {
  const { actions } = useApp();
  // 老版本 / 手工导入的数据可能没有 state 字段，兜底成空对象。
  const stored = card.payload.state ?? {};
  const weightA = Math.min(90, Math.max(10, readWeight(stored.weightA)));
  const weightB = 100 - weightA;

  const items = card.payload.customConfig?.items ?? DEMO_WIDGET_ITEMS;

  const update = (patch: Record<string, number | string>) => {
    actions.updateWidgetState(card.id, { ...stored, ...patch });
  };

  if (items.length === 0) {
    return (
      <EmptyState
        title="还没有可比较的方案"
        description="框选几张卡片让 AI 工匠生成，或在交互卡里补充方案清单"
        className={compact ? 'py-5' : undefined}
      />
    );
  }

  // 先算总分再排序：排名是派生结果，不写回 state，避免"权重变了但分数没跟上"。
  const ranked = items
    .map((item, index) => ({
      ...item,
      index,
      total: Math.round((item.scoreA * weightA + item.scoreB * weightB) / 100),
    }))
    .sort((a, b) => b.total - a.total || a.index - b.index);

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2.5'}>
      <RangeSlider
        label="核心收益权重"
        value={weightA}
        min={10}
        max={90}
        step={5}
        onChange={(value) => update({ weightA: value })}
        formatValue={() => `${weightA}% : ${weightB}%`}
        hint={compact ? undefined : '向左更看重成本，向右更看重收益'}
      />

      <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
        {ranked.map((item, rank) => (
          <div key={`${item.name}-${item.index}`} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                {rank === 0 ? (
                  <Chip tone="accent" className="shrink-0 px-1.5">
                    推荐
                  </Chip>
                ) : null}
                <span className="truncate text-body text-ink-700">{item.name}</span>
              </span>
              <span className="shrink-0 font-mono text-caption font-semibold tabular-nums text-accent-600">
                {item.total} 分
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100">
              {/* 拖滑条时分数条平滑跟随：数值变化要"看得见地"发生 */}
              <div
                className="h-full rounded-full bg-accent-500 transition-[width] duration-300 ease-out"
                style={{ width: `${item.total}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}