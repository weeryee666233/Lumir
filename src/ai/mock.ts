/**
 * 本地工匠引擎：确定性规则生成，无网络、无 key，永远可用。
 *
 * 它不假装自己"理解"内容，目标只有一个：**把一组卡片变成一张结构正确的卡**，
 * 让人立刻能在表格里改数字、在交互卡里拖滑条。真实语义能力交给 DeepSeek。
 */

import type { WidgetItem } from '@/domain/types';
import { cardLabel } from '@/domain/types';
import { type CraftsmanRequest, type CraftsmanResult, type TableDraft, describeCardForPrompt, shortPrompt } from './types';

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function pickColumns(prompt: string): string[] {
  if (/对比|比较|差异|分歧|优劣/.test(prompt)) return ['对比维度', '核心结论'];
  if (/步骤|流程|顺序/.test(prompt)) return ['步骤', '执行要点'];
  if (/清单|待办|行动|下一步/.test(prompt)) return ['事项', '说明'];
  return ['提炼维度', '核心结论'];
}

/** 稳定伪随机：同一张卡永远得到同一组分数，避免每次点 AI 分数乱跳。 */
function stableScore(seed: string, salt: number): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const value = Math.abs(hash + salt * 2654435761);
  return 58 + (value % 34); // 58–91
}

function dimensionLabel(index: number): string {
  const numerals = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
  return numerals[index] ?? `${index + 1}.`;
}

export function craftLocally(req: CraftsmanRequest): CraftsmanResult {
  const { cards, prompt, output } = req;
  const selected = cards.filter((card) => card.triageStatus !== 'trashed');
  const sourceCardIds = selected.map((card) => card.id);
  const command = prompt.trim();

  if (output === 'table') {
    const columns = pickColumns(command);
    const rows = selected.map((card, index) => [
      `${dimensionLabel(index)} ${truncate(cardLabel(card), 14)}`,
      truncate(describeCardForPrompt(card).replace(/^\[[^\]]+\]\s*/, ''), 30),
    ]);
    const typeSummary = summarizeTypes(selected.length, selected.map((card) => card.cardType));
    rows.push(['综合判断', `${selected.length} 张卡片（${typeSummary}）· 原文保持不动`]);

    const payload: TableDraft = {
      title: `AI 汇总：${shortPrompt(command, '多卡要点提炼')}`,
      columns,
      rows,
    };

    return {
      cardType: 'note',
      payload,
      meta: {
        prompt: command || '提炼结构化对比表',
        sourceCardIds,
        model: 'local-craftsman',
      },
    };
  }

  // P1-5：按指令语义生成 3 类通用活体交互卡（抽认卡 / 参数模拟器 / 多维加权矩阵），其余保持双维权衡器兼容
  if (/抽认卡|闪卡|复习|记忆|自测|flashcard/i.test(command)) {
    const cards = selected.slice(0, 12).map((card, idx) => {
      const label = cardLabel(card);
      const rawBody =
        card.cardType === 'note'
          ? card.payload.text.replace(/\s+/g, ' ').trim()
          : card.payload.prompt || card.payload.title;
      return {
        id: `c${idx + 1}`,
        front: `请复述「${truncate(label, 36)}」的核心结论与关键依据？`,
        back: truncate(rawBody, 220) || label,
        sourceCardId: card.id,
      };
    });
    return {
      cardType: 'interactive',
      payload: {
        title: `抽认卡：${shortPrompt(command, '核心概念自测')}`,
        widgetType: 'flashcard_deck',
        prompt: command || '生成主动回忆抽认卡',
        state: { currentIndex: 0 },
        customConfig: { deck: { cards }, generator: 'local-craftsman' },
      },
      meta: {
        prompt: command || '生成主动回忆抽认卡',
        sourceCardIds,
        model: 'local-craftsman',
      },
    };
  }

  if (/计算器|模拟器|公式|预算|ROI|估算|算力/i.test(command)) {
    return {
      cardType: 'interactive',
      payload: {
        title: `参数模拟器：${shortPrompt(command, '成本与产出测算')}`,
        widgetType: 'formula_calculator',
        prompt: command || '生成通用参数模拟器',
        state: { volume: 100, unitCost: 20, conversion: 35, unitValue: 120 },
        customConfig: {
          formula: {
            inputs: [
              { key: 'volume', label: '规模 / 投入量', min: 10, max: 1000, step: 10, defaultValue: 100, unit: '份' },
              { key: 'unitCost', label: '单份成本', min: 1, max: 200, step: 1, defaultValue: 20, unit: '元' },
              { key: 'conversion', label: '有效转化率', min: 5, max: 100, step: 5, defaultValue: 35, unit: '%' },
              { key: 'unitValue', label: '单次产出价值', min: 10, max: 500, step: 10, defaultValue: 120, unit: '元' },
            ],
            outputs: [
              { label: '净收益估算', formula: 'volume * (conversion / 100) * unitValue - volume * unitCost', unit: '元', decimals: 0, highlight: true },
              { label: '投入产出比 (ROI)', formula: '((volume * (conversion / 100) * unitValue) / max(1, volume * unitCost)) * 100', unit: '%', decimals: 1 },
              { label: '总投入成本', formula: 'volume * unitCost', unit: '元', decimals: 0 },
              { label: '预期总产出', formula: 'volume * (conversion / 100) * unitValue', unit: '元', decimals: 0 },
            ],
          },
          generator: 'local-craftsman',
        },
      },
      meta: {
        prompt: command || '生成通用参数模拟器',
        sourceCardIds,
        model: 'local-craftsman',
      },
    };
  }

  if (/多维|矩阵|打分/i.test(command) && selected.length >= 2) {
    const dimensions = [
      { key: 'impact', label: '核心收益', defaultWeight: 45 },
      { key: 'feasibility', label: '落地可行性', defaultWeight: 30 },
      { key: 'longevity', label: '长期价值', defaultWeight: 25 },
    ];
    const options = selected.slice(0, 8).map((card) => {
      const label = cardLabel(card);
      return {
        name: truncate(label, 18) || '未命名方案',
        scores: {
          impact: stableScore(label, 3),
          feasibility: stableScore(label, 7),
          longevity: stableScore(label, 11),
        },
        note: truncate(describeCardForPrompt(card).replace(/^\[[^\]]+\]\s*/, ''), 50),
      };
    });
    return {
      cardType: 'interactive',
      payload: {
        title: `多维矩阵：${shortPrompt(command, '方案权重评估')}`,
        widgetType: 'weighted_matrix',
        prompt: command || '生成多维加权决策矩阵',
        state: { w_impact: 45, w_feasibility: 30, w_longevity: 25 },
        customConfig: { matrix: { dimensions, options }, generator: 'local-craftsman' },
      },
      meta: {
        prompt: command || '生成多维加权决策矩阵',
        sourceCardIds,
        model: 'local-craftsman',
      },
    };
  }

  const items: WidgetItem[] = selected.map((card) => {
    const label = cardLabel(card);
    return {
      name: truncate(label, 12) || '未命名方案',
      scoreA: stableScore(label, card.cardType === 'note' ? 3 : 5),
      scoreB: stableScore(label, card.cardType === 'interactive' ? 5 : 2),
    };
  });

  return {
    cardType: 'interactive',
    payload: {
      title: `交互评估：${shortPrompt(command, '多维权衡')}`,
      widgetType: 'decision_simulator',
      prompt: command || '生成多维权重交互评估卡',
      state: { weightA: 60 },
      customConfig: { items, generator: 'local-craftsman' },
    },
    meta: {
      prompt: command || '生成多维权重交互评估卡',
      sourceCardIds,
      model: 'local-craftsman',
    },
  };
}

function summarizeTypes(total: number, types: string[]): string {
  const counts = new Map<string, number>();
  for (const type of types) counts.set(type, (counts.get(type) ?? 0) + 1);
  const labels: Record<string, string> = { note: '文档', interactive: '交互' };
  return [...counts.entries()]
    .map(([type, count]) => `${labels[type] ?? type} ${count}`)
    .join(' / ')
    .concat(total === 0 ? '空选' : '');
}