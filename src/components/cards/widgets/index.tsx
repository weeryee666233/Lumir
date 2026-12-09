/**
 * 活体交互卡的注册表：card.payload.widgetType → 具体组件。
 *
 * 为什么要一个分派层：卡片数据是持久化的，可能来自未来的版本；
 * UI 必须对未知 widgetType 优雅降级（EmptyState），而不是整张卡崩溃。
 */

import { EmptyState } from '@/components/ui';
import type { InteractiveCard } from '@/domain/types';
import { DecisionSimulator } from './DecisionSimulator';
import { FlashcardDeckWidget } from './FlashcardDeckWidget';
import { FormulaCalculatorWidget } from './FormulaCalculatorWidget';
import { VramCalculator } from './VramCalculator';
import { WeightedMatrixWidget } from './WeightedMatrixWidget';

export interface InteractiveWidgetProps {
  card: InteractiveCard;
  /** 紧凑态：隐藏说明文案、压缩间距，操作能力不减（导图抽屉 / 悬浮胶囊用）。 */
  compact?: boolean;
}

export function InteractiveWidget({ card, compact = false }: InteractiveWidgetProps) {
  switch (card.payload.widgetType) {
    case 'vram_calculator':
      return <VramCalculator card={card} compact={compact} />;
    case 'decision_simulator':
      return <DecisionSimulator card={card} compact={compact} />;
    case 'weighted_matrix':
      return <WeightedMatrixWidget card={card} compact={compact} />;
    case 'formula_calculator':
      return <FormulaCalculatorWidget card={card} compact={compact} />;
    case 'flashcard_deck':
      return <FlashcardDeckWidget card={card} compact={compact} />;
    default:
      return (
        <EmptyState
          title="暂不支持这个交互组件"
          description="这张卡可能来自更新的版本，或数据已损坏；可以删除后重新生成"
        />
      );
  }
}

export {
  DecisionSimulator,
  FlashcardDeckWidget,
  FormulaCalculatorWidget,
  VramCalculator,
  WeightedMatrixWidget,
};
