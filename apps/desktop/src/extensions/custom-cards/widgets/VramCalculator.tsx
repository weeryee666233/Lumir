/**
 * 显存测算器（交互卡 · vram_calculator）。
 *
 * 公式沿用蓝本 reference/crystal_pkm_mobile-v4.html 的 InteractiveWidgetContent：
 * 权重 + KV 缓存 + 4.5G 运行时开销，再按 H200 可用 132G 向上取整算卡数。
 * 为什么不把公式做得更"准"：这张卡的价值是让人 3 秒内看到量级和瓶颈（权重 or KV），
 * 精确数字留给绑定的参数表；所有输入写回 payload.state，跨会话保留。
 */

import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, RangeSlider, Segmented, type SegmentedOption } from '@/components/ui';
import { selectBoundTable } from '@lumir/core/domain/selectors';
import { cardLabel, type InteractiveCard } from '@lumir/core/domain/types';

type Quant = 'FP16' | 'FP8' | 'INT4';

const QUANT_OPTIONS: Array<SegmentedOption<Quant>> = [
  { value: 'FP16', label: 'FP16' },
  { value: 'FP8', label: 'FP8' },
  { value: 'INT4', label: 'INT4' },
];

/** H200 单卡可用于权重的显存（GB），蓝本同款。 */
const H200_USABLE_GB = 132;
/** 框架 / CUDA context / 碎片等的固定开销（GB）。 */
const RUNTIME_OVERHEAD_GB = 4.5;

const round1 = (value: number): number => Math.round(value * 10) / 10;

function readNumber(value: number | string | undefined, fallback: number): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : fallback;
}

function readQuant(value: number | string | undefined): Quant {
  return value === 'FP16' || value === 'FP8' || value === 'INT4' ? value : 'FP8';
}

export function VramCalculator({ card, compact = false }: { card: InteractiveCard; compact?: boolean }) {
  const { state, actions } = useApp();
  // 老版本 / 手工导入的数据可能没有 state 字段，兜底成空对象，避免整条时间流白屏。
  const stored = card.payload.state ?? {};

  const paramsB = readNumber(stored.paramsB, 70);
  const contextK = readNumber(stored.contextK, 32);
  const batchSize = readNumber(stored.batchSize, 16);
  const quant = readQuant(stored.quant);

  // 量化字节数：FP16 2 byte / FP8 1 byte / INT4 约 0.55 byte（含 scale/zero 等元数据）。
  const bytesPerParam = quant === 'FP16' ? 2 : quant === 'FP8' ? 1 : 0.55;
  const weightMemGB = round1(paramsB * bytesPerParam);
  // FP16 的 KV cache 按 1.5 倍算（值更大、对齐更差）。
  const kvMemGB = round1(contextK * batchSize * 0.085 * (quant === 'FP16' ? 1.5 : 1));
  const totalMemGB = round1(weightMemGB + kvMemGB + RUNTIME_OVERHEAD_GB);
  const gpuCount = Math.ceil(totalMemGB / H200_USABLE_GB);

  // 绑定解析到「note 卡 + 表格块」；无绑定 / 目标文档没有表格时为 undefined。
  const boundTable = selectBoundTable(state.db, card.id);
  const binding = state.db.bindings.find((item) => item.interactiveCardId === card.id);
  const readOnly = binding?.permission === 'read';

  // 每个控件都提交完整 state（不是局部覆盖）：ops.updateWidgetState 是整体替换语义，
  // 只传 patch 会把其它滑条的位置丢掉。
  const update = (patch: Record<string, number | string>) => {
    actions.updateWidgetState(card.id, { ...stored, ...patch });
  };

  const writeRow = () => {
    // 行内容对齐源表的三列：标签 / 参数量 / 总显存。列名由目标表格决定，
    // appendRowToBoundTable 会按目标列数补 '—'，所以这里只给前三个值。
    actions.writeWidgetRow(card.id, [
      `模拟(${quant}/${contextK}K)`,
      String(paramsB),
      `${totalMemGB}GB`,
    ]);
  };

  const weightPercent = totalMemGB > 0 ? (weightMemGB / totalMemGB) * 100 : 0;
  const kvPercent = totalMemGB > 0 ? (kvMemGB / totalMemGB) * 100 : 0;

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2.5'}>
      {!compact ? (
        <p className="text-micro text-ink-400">
          拖动滑条估单机显存；权重与 KV 哪一项在涨，一眼能看出来。
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-2 min-[340px]:grid-cols-2">
        <RangeSlider
          label="参数量"
          value={paramsB}
          min={7}
          max={671}
          step={1}
          onChange={(value) => update({ paramsB: value })}
          formatValue={(value) => `${value}B`}
        />
        <RangeSlider
          label="上下文"
          value={contextK}
          min={4}
          max={128}
          step={4}
          onChange={(value) => update({ contextK: value })}
          formatValue={(value) => `${value}K`}
        />
        <RangeSlider
          label="并发数"
          value={batchSize}
          min={1}
          max={128}
          step={1}
          onChange={(value) => update({ batchSize: value })}
          formatValue={(value) => `${value}`}
        />
        <div className="flex flex-col justify-between rounded-xl bg-black/[0.03] px-3 py-2.5">
          <span className="mb-1 text-caption text-ink-500">精度</span>
          {/* 窄屏两列布局里让三段等分，避免 FP16/FP8/INT4 把卡片撑出横向滚动。 */}
          <Segmented
            options={QUANT_OPTIONS}
            value={quant}
            onChange={(value) => update({ quant: value })}
            size="sm"
            ariaLabel="量化精度"
            className="w-full [&>button]:flex-1 [&>button]:px-1"
          />
        </div>
      </div>

      <div className="rounded-xl bg-ink-900 p-3 text-white">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-caption text-white/55">总显存预估</span>
          <span className="font-mono text-headline font-semibold tabular-nums text-jade-400">
            {totalMemGB} GB
          </span>
        </div>

        {/* 两段色块：权重（靛蓝）= 模型本身，KV（琥珀）= 随上下文/并发上涨的部分。 */}
        <div
          role="img"
          aria-label={`显存组成：权重 ${weightMemGB}GB，KV 缓存 ${kvMemGB}GB，合计 ${totalMemGB}GB`}
          className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-white/10"
        >
          <div className="h-full bg-accent-400 transition-[width] duration-300 ease-out" style={{ width: `${weightPercent}%` }} />
          <div className="h-full bg-amber-400 transition-[width] duration-300 ease-out" style={{ width: `${kvPercent}%` }} />
        </div>

        <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-micro text-white/65">
          <span className="font-mono tabular-nums">权重 {weightMemGB}G · KV {kvMemGB}G</span>
          <span className="font-mono tabular-nums">约需 {gpuCount} × H200</span>
        </div>
      </div>

      {/* 只有真的绑定了数据表才给回写入口；没绑定的人不该看到一个必然报错的按钮。 */}
      {!compact && boundTable ? (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="flex min-w-0 items-center gap-1 text-micro text-ink-400">
            <Icon name="link" className="h-3 w-3 shrink-0 text-accent-500" />
            <span className="truncate">数据源：《{cardLabel(boundTable.card)}》</span>
          </span>
          <Button
            variant="accent"
            size="sm"
            className="shrink-0"
            onClick={writeRow}
            disabled={readOnly}
            title={readOnly ? '绑定权限为只读，不能回写表格' : '把这组参数追加到绑定表格'}
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
            写入对比表
          </Button>
        </div>
      ) : null}
    </div>
  );
}