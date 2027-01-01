/**
 * 活体交互卡宿主分派层（Mobile Core Widget Dispatcher）。
 *
 * 核心代码不直接导入任何交互卡扩展组件，而是通过 Extension Host 查询注册表：
 * - 若对应扩展已安装：已持久化的交互卡始终正常渲染（即使新建开关关闭）；
 * - 若对应扩展代码已被删除：优雅降级为空态占位卡片，不影响主程序编译与使用。
 */

import { EmptyState } from '@/components/ui';
import { getWidgetRenderer } from '@/extension-host/registry';
import type { ExtensionWidgetProps } from '@/extension-host/types';

export type InteractiveWidgetProps = ExtensionWidgetProps;

export function InteractiveWidget({ card, compact = false }: InteractiveWidgetProps) {
  const Renderer = getWidgetRenderer(card.payload.widgetType);
  if (!Renderer) {
    return (
      <EmptyState
        title="暂不支持这个交互组件"
        description="对应的交互组件扩展未安装或不可用；卡片数据仍安全保留"
      />
    );
  }
  return <Renderer card={card} compact={compact} />;
}
