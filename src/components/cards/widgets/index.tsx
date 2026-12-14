/**
 * 活体交互卡的注册表：card.payload.widgetType → 具体组件。
 *
 * 为什么要一个分派层：卡片数据是持久化的，可能来自未来的版本；
 * UI 必须对未知 widgetType 优雅降级（EmptyState），而不是整张卡崩溃。
 */

import type { ComponentType } from 'react';
import { EmptyState } from '@/components/ui';
import type { InteractiveCard, WidgetType } from '@/domain/types';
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

/**
 * 交互卡渲染注册表：已持久化的卡片永远可以正常渲染，不受模块开关关闭影响。
 * 模块开关只控制“新建入口 / 侧边栏 / 命令面板”，确保永不破坏用户既有数据。
 */
export const WIDGET_RENDERER_REGISTRY: Record<WidgetType, ComponentType<InteractiveWidgetProps>> = {
  vram_calculator: VramCalculator,
  decision_simulator: DecisionSimulator,
  weighted_matrix: WeightedMatrixWidget,
  formula_calculator: FormulaCalculatorWidget,
  flashcard_deck: FlashcardDeckWidget,
};

export function InteractiveWidget({ card, compact = false }: InteractiveWidgetProps) {
  const Renderer = WIDGET_RENDERER_REGISTRY[card.payload.widgetType];
  if (!Renderer) {
    return (
      <EmptyState
        title="暂不支持这个交互组件"
        description="这张卡可能来自更新的版本，或数据已损坏；可以删除后重新生成"
      />
    );
  }
  return <Renderer card={card} compact={compact} />;
}

export {
  DecisionSimulator,
  FlashcardDeckWidget,
  FormulaCalculatorWidget,
  VramCalculator,
  WeightedMatrixWidget,
};
