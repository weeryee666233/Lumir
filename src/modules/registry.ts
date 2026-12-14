/**
 * UI 级内置模块注册表（ModuleRegistry）。
 *
 * 将纯领域层的 CoreModuleManifest 绑定到桌面工作台的 4 个受控扩展点：
 * 1. workspaceComponent：按需 React.lazy 懒加载的中央工作区页面；
 * 2. sidebarEntry：左侧栏「扩展」区的导航入口（未开启则完全不渲染）；
 * 3. commands：⌘K 全局命令面板动态注册的快捷指令；
 * 4. widgetPreset：卡片流 `•••` 菜单里的交互卡新建项。
 *
 * 后续新增 Anki 间隔复习、全局待办、保险柜等内置模块，只需在此处补充一条声明即可接入全局，
 * 无需在 App / Sidebar / SearchPalette / StreamView 里到处堆砌条件分支。
 */

import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { IconName } from '@/components/Icon';
import {
  CORE_MODULES,
  isModuleEnabled,
  type CoreModuleId,
  type CoreModuleManifest,
} from '@/domain/modules';
import type { CrystalDb, Prefs } from '@/domain/types';

export type InteractivePresetId =
  | 'flashcard_deck'
  | 'vram_calculator'
  | 'weighted_matrix'
  | 'formula_calculator';

export interface ModuleCommandContext {
  openModuleView: (moduleId: CoreModuleId) => void;
  createInteractiveCard: (preset: InteractivePresetId) => void;
}

export interface ModuleCommandDef {
  id: string;
  moduleId: CoreModuleId;
  label: string;
  keywords: string;
  icon: IconName;
  run: (ctx: ModuleCommandContext) => void;
}

export interface ModuleSidebarDef {
  moduleId: CoreModuleId;
  label: string;
  icon: IconName;
  /** 可选徽标（例如模板数、今日待办数、待复习数） */
  badge?: (db: CrystalDb) => string | number | null;
}

export interface ModuleWidgetPresetDef {
  moduleId: CoreModuleId;
  preset: InteractivePresetId;
  label: string;
  icon: IconName;
  accent?: boolean;
}

export interface RegisteredModule {
  manifest: CoreModuleManifest;
  icon: IconName;
  workspaceComponent?: LazyExoticComponent<ComponentType>;
  sidebar?: ModuleSidebarDef;
  commands?: ModuleCommandDef[];
  widgetPreset?: ModuleWidgetPresetDef;
}

const CustomCardStudioView = lazy(() =>
  import('./custom-cards/CustomCardStudioView').then((mod) => ({
    default: mod.CustomCardStudioView,
  })),
);

function mustManifest(id: CoreModuleId): CoreModuleManifest {
  const found = CORE_MODULES.find((m) => m.id === id);
  if (!found) throw new Error(`Unknown core module manifest: ${id}`);
  return found;
}

export const MODULE_REGISTRY: readonly RegisteredModule[] = [
  {
    manifest: mustManifest('custom_card_studio'),
    icon: 'puzzle',
    workspaceComponent: CustomCardStudioView,
    sidebar: {
      moduleId: 'custom_card_studio',
      label: '自定义卡片',
      icon: 'puzzle',
      badge: (db) => {
        const count = db.prefs.customCardTemplates?.length ?? 0;
        return count > 0 ? count : null;
      },
    },
    commands: [
      {
        id: 'cmd-module-custom-cards',
        moduleId: 'custom_card_studio',
        label: '打开自定义卡片工坊',
        keywords: '自定义 卡片 工坊 模板 公式 custom card builder studio template',
        icon: 'puzzle',
        run: (ctx) => ctx.openModuleView('custom_card_studio'),
      },
    ],
  },
  {
    manifest: mustManifest('widget_flashcards'),
    icon: 'flip',
    widgetPreset: {
      moduleId: 'widget_flashcards',
      preset: 'flashcard_deck',
      label: '主动回忆抽认卡',
      icon: 'flip',
      accent: true,
    },
    commands: [
      {
        id: 'cmd-flashcards',
        moduleId: 'widget_flashcards',
        label: '新建主动回忆抽认卡组',
        keywords: '抽认卡 记忆 复习 交互卡 flashcard study quiz',
        icon: 'flip',
        run: (ctx) => ctx.createInteractiveCard('flashcard_deck'),
      },
    ],
  },
  {
    manifest: mustManifest('widget_formula'),
    icon: 'sparkle',
    widgetPreset: {
      moduleId: 'widget_formula',
      preset: 'formula_calculator',
      label: '自定义公式计算器',
      icon: 'sparkle',
    },
    commands: [
      {
        id: 'cmd-formula',
        moduleId: 'widget_formula',
        label: '新建公式参数计算器',
        keywords: '公式 参数 计算器 测算 交互卡 formula calculator',
        icon: 'sparkle',
        run: (ctx) => ctx.createInteractiveCard('formula_calculator'),
      },
    ],
  },
  {
    manifest: mustManifest('widget_matrix'),
    icon: 'target',
    widgetPreset: {
      moduleId: 'widget_matrix',
      preset: 'weighted_matrix',
      label: '多维方案评估矩阵',
      icon: 'target',
    },
    commands: [
      {
        id: 'cmd-matrix',
        moduleId: 'widget_matrix',
        label: '新建多维决策评估矩阵',
        keywords: '矩阵 决策 评估 权重 对比 交互卡 matrix weighted',
        icon: 'target',
        run: (ctx) => ctx.createInteractiveCard('weighted_matrix'),
      },
    ],
  },
  {
    manifest: mustManifest('widget_vram'),
    icon: 'calculator',
    widgetPreset: {
      moduleId: 'widget_vram',
      preset: 'vram_calculator',
      label: '显存与算力测算卡',
      icon: 'calculator',
    },
    commands: [
      {
        id: 'cmd-vram',
        moduleId: 'widget_vram',
        label: '新建显存与算力测算卡',
        keywords: '显存 算力 gpu vram llm 交互卡 calculator',
        icon: 'calculator',
        run: (ctx) => ctx.createInteractiveCard('vram_calculator'),
      },
    ],
  },
];

const REGISTERED_BY_ID = new Map<CoreModuleId, RegisteredModule>(
  MODULE_REGISTRY.map((entry) => [entry.manifest.id, entry]),
);

export function getRegisteredModule(id: CoreModuleId): RegisteredModule | undefined {
  return REGISTERED_BY_ID.get(id);
}

export function getActiveSidebarModules(prefs: Prefs | undefined): ModuleSidebarDef[] {
  const result: ModuleSidebarDef[] = [];
  for (const mod of MODULE_REGISTRY) {
    if (mod.sidebar && isModuleEnabled(prefs, mod.manifest.id)) {
      result.push(mod.sidebar);
    }
  }
  return result;
}

export function getActiveModuleCommands(prefs: Prefs | undefined): ModuleCommandDef[] {
  const result: ModuleCommandDef[] = [];
  for (const mod of MODULE_REGISTRY) {
    if (mod.commands && isModuleEnabled(prefs, mod.manifest.id)) {
      result.push(...mod.commands);
    }
  }
  return result;
}

export function getActiveWidgetPresets(prefs: Prefs | undefined): ModuleWidgetPresetDef[] {
  const result: ModuleWidgetPresetDef[] = [];
  for (const mod of MODULE_REGISTRY) {
    if (mod.widgetPreset && isModuleEnabled(prefs, mod.manifest.id)) {
      result.push(mod.widgetPreset);
    }
  }
  return result;
}
