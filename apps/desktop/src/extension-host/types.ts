/**
 * 桌面端扩展宿主契约（Extension Host Types）。
 *
 * 主应用只依赖本目录（`extension-host/`）暴露的抽象契约与查询 API，
 * 绝不直接导入 `src/extensions/*` 中的任何具体实现。
 * 删除 `src/extensions/` 下任意单个扩展或整个目录，主应用仍可零报错编译与运行。
 */

import type { ComponentType } from 'react';
import type { IconName } from '@/components/Icon';
import type { AppActions, AppState, WorkspaceRoute } from '@/app/store';
import type {
  DailyNoteDraft,
  ExtensionGroup,
  ExtensionPrefKey,
  ExtensionText,
} from '@lumir/core/domain/extensionContract';
import type { CoreModuleId } from '@lumir/core/domain/modules';
import type { Card, CrystalDb, InteractiveCard, Library, Prefs, WidgetType } from '@lumir/core/domain/types';

export type InteractivePresetId =
  | 'flashcard_deck'
  | 'vram_calculator'
  | 'weighted_matrix'
  | 'formula_calculator';

export interface ExtensionWidgetProps {
  card: InteractiveCard;
  compact?: boolean;
}

export interface ExtensionWorkspaceProps {
  route: WorkspaceRoute;
}

export interface ExtensionSidebarContribution {
  section: 'daily' | 'extension';
  label: ExtensionText;
  icon: IconName;
  activeRouteKinds?: readonly WorkspaceRoute['kind'][];
  activeModuleId?: CoreModuleId;
  activeTone?: 'accent' | 'jade' | 'ink';
  badgeTone?: 'accent' | 'jade' | 'muted';
  badge?: (db: CrystalDb) => string | number | null;
  dataAttr?: string;
  onOpen: (actions: AppActions) => void;
}

export interface ExtensionCommandContext {
  state: AppState;
  actions: AppActions;
  lang: 'zh' | 'en';
  t: (zh: string, en: string) => string;
}

export interface ExtensionCommandItem {
  id: string;
  label: string;
  keywords: string;
  icon: IconName;
  run: () => void;
}

export interface ExtensionLibraryNotesMode {
  id: string;
  label: ExtensionText;
  order: number;
  requiresPrefs?: (prefs: Prefs) => boolean;
  Component: ComponentType<{
    library: Library;
    folderId: string | null;
    cards: Card[];
    mode: string;
  }>;
}

export interface ExtensionWidgetContribution {
  widgetType: WidgetType;
  Renderer: ComponentType<ExtensionWidgetProps>;
  preset?: {
    id: InteractivePresetId;
    label: ExtensionText;
    icon: IconName;
    accent?: boolean;
  };
}

export interface ExtensionActionContext {
  state: AppState;
  actions: AppActions;
  lang: 'zh' | 'en';
  t: (zh: string, en: string) => string;
  libraryId?: string;
  folderId?: string | null;
  cardId?: string;
  onBeforeAction?: () => void;
}

export interface ExtensionMenuAction {
  id: string;
  label: string;
  icon: IconName;
  iconClassName?: string;
  title?: string;
  run: () => void;
}

export interface ExtensionLocalGraphProps {
  cardId: string;
  onSelectCard: (cardId: string) => void;
}

export interface DesktopExtension {
  id: string;
  order: number;
  group: ExtensionGroup;
  name: ExtensionText;
  description: ExtensionText;
  icon: IconName;
  defaultEnabled: boolean;
  prefKey: ExtensionPrefKey;
  /** 设置页「打开」按钮回调（工作台型扩展） */
  onOpenFromSettings?: (actions: AppActions) => void;
  /** 是否属于某类工作区路由（例如 atlas / graph / tasks / calendar / flashcards / review / module） */
  matchesRoute?: (route: WorkspaceRoute) => boolean;
  Workspace?: ComponentType<ExtensionWorkspaceProps>;
  /** 启用时自动挂载的全局浮层 / 弹窗 */
  Overlay?: ComponentType;
  /** 侧边栏「工具」区入口 */
  sidebar?: ExtensionSidebarContribution;
  /** ⌘K 全局命令面板命令 */
  commands?: (ctx: ExtensionCommandContext) => ExtensionCommandItem[];
  /** 主库笔记页的可选展示模式（表格 / 看板 / 日历） */
  libraryNotesModes?: readonly ExtensionLibraryNotesMode[];
  /** 交互卡片渲染器与新建菜单预设 */
  widgets?: readonly ExtensionWidgetContribution[];
  /** 编辑器反向链接面板中的局部图谱微件 */
  LocalGraphMini?: ComponentType<ExtensionLocalGraphProps>;
  /** 编辑器「更多」菜单扩展项 */
  editorMenuActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 反向链接面板头部操作（如「在知识地图查看」） */
  backlinksActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 检查器卡片概要头部操作（如「地图定位」） */
  inspectorActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** AI 伴随栏顶栏动作（如「体检」） */
  aiSheetActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 主库「＋ 新建」菜单扩展项（如从模板新建、网页剪藏） */
  libraryCreateActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 主库「•••」菜单扩展项（如在知识地图中查看此主库） */
  libraryMoreActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 设置页「通用」中附带的快捷配置行（例如每日日记模板管理） */
  generalSettingsAction?: (ctx: ExtensionActionContext) => {
    label: string;
    description: string;
    buttonLabel: string;
    onClick: () => void;
  } | null;
  /** 每日日记草稿提供器（例如由「笔记模板」扩展接管） */
  dailyNoteProvider?: (day: string, lang: 'zh' | 'en') => DailyNoteDraft | null;
}

export interface DesktopExtensionModuleExport {
  extension?: DesktopExtension;
  extensions?: readonly DesktopExtension[];
}
