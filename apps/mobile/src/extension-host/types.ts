/**
 * 移动端扩展宿主契约（Mobile Extension Host Types）。
 *
 * 主应用只依赖本目录（`extension-host/`）暴露的抽象契约与查询 API，
 * 绝不直接导入 `src/extensions/*` 中的任何具体实现。
 * 删除 `src/extensions/` 下任意单个扩展或整个目录，主应用仍可零报错编译与运行。
 */

import type { ComponentType } from 'react';
import type { IconName } from '@/components/Icon';
import type { AppActions, AppState } from '@/app/store';
import type {
  DailyNoteDraft,
  ExtensionGroup,
  ExtensionPrefKey,
  ExtensionText,
} from '@lumir/core/domain/extensionContract';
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

export interface ExtensionScreenProps {
  state: AppState;
}

export interface ExtensionMeEntry {
  label: ExtensionText;
  description: ExtensionText;
  icon: IconName;
  badge?: (db: CrystalDb) => string | number | null;
  badgeTone?: 'rose' | 'muted';
  onOpen: (actions: AppActions) => void;
}

export interface ExtensionViewContext {
  currentVaultId: string;
  currentFolderId: string | null;
}

export interface ExtensionCommandContext {
  state: AppState;
  actions: AppActions;
  view: ExtensionViewContext;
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

export interface ExtensionStreamMode {
  id: string;
  label: ExtensionText;
  icon: IconName;
  order: number;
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
  view?: ExtensionViewContext;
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

export interface MobileExtension {
  id: string;
  order: number;
  group: ExtensionGroup;
  name: ExtensionText;
  description: ExtensionText;
  icon: IconName;
  defaultEnabled: boolean;
  prefKey: ExtensionPrefKey;
  /** 移动端全屏二级扩展页（例如 Atlas / TasksHub / Calendar / Flashcards / CustomCardStudio） */
  isScreenOpen?: (state: AppState) => boolean;
  Screen?: ComponentType<ExtensionScreenProps>;
  /** 启用时自动挂载的全局浮层 / 弹窗（例如 WebClipper / NoteTemplates / Gardener / ResearchAtlas） */
  Overlay?: ComponentType;
  /** 「我的」页中的扩展入口行 */
  meEntry?: ExtensionMeEntry;
  /** 「我的」页顶部的扩展区块（例如每日复盘热力图） */
  MeSection?: ComponentType;
  /** 全局搜索面板命令 */
  commands?: (ctx: ExtensionCommandContext) => ExtensionCommandItem[];
  /** 卡片流顶部的可选展示模式（表格 / 看板） */
  streamModes?: readonly ExtensionStreamMode[];
  /** 交互卡片渲染器与新建预设 */
  widgets?: readonly ExtensionWidgetContribution[];
  /** 反向链接局部图谱微件 */
  LocalGraphMini?: ComponentType<ExtensionLocalGraphProps>;
  /** 编辑器「更多」菜单扩展动作 */
  editorMenuActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 反向链接面板头部扩展动作 */
  backlinksActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** AI 面板顶栏扩展动作 */
  aiSheetActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 顶栏「•••」菜单扩展动作 */
  headerMenuActions?: (ctx: ExtensionActionContext) => ExtensionMenuAction[];
  /** 设置页中该扩展附带的快捷管理行（例如管理模板） */
  settingsExtraRow?: (ctx: ExtensionActionContext) => {
    icon: IconName;
    title: string;
    hint: string;
    onClick: () => void;
  } | null;
  /** 每日日记草稿提供器 */
  dailyNoteProvider?: (day: string, lang: 'zh' | 'en') => DailyNoteDraft | null;
}

export interface MobileExtensionModuleExport {
  extension?: MobileExtension;
  extensions?: readonly MobileExtension[];
}
