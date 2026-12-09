/**
 * 视图类型图标：把 `ViewType` 映射成 `@/components/Icon` 里的图标名。
 *
 * 为什么单独一层：三种画布的空态 / 头部都要按类型出图标，
 * 而 `VIEW_TYPE_ICONS` 是字符串字面量表（给非 TS 的 UI 文案用的），
 * 直接塞给 `<Icon name>` 会丢类型；这里用 `Record<ViewType, IconName>` 收口，
 * 以后新增视图类型时编译期就能发现漏映射。
 */

import { Icon, type IconName } from '@/components/Icon';
import type { ViewType } from '@/domain/types';

const VIEW_ICON_NAMES: Record<ViewType, IconName> = {
  mindmap: 'mindmap',
  board: 'board',
  kanban: 'kanban',
  pdf: 'pdf',
};

export interface ViewIconProps {
  viewType: ViewType;
  className?: string;
}

export function ViewIcon({ viewType, className = 'h-4 w-4' }: ViewIconProps) {
  return <Icon name={VIEW_ICON_NAMES[viewType]} className={className} />;
}