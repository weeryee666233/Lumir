/**
 * 内置核心模块（Core Modules）领域清单与状态读写。
 *
 * 设计原则：
 * - 不引入第三方代码沙箱，用内置模块化开关解决“功能越加越乱”的问题；
 * - 未开启的模块在侧边栏、⌘K 与新建菜单中零存在感；
 * - 关闭模块只隐藏入口，永不破坏或隐藏用户已经创建好的卡片数据；
 * - prefs.modules 存覆写表（true / false），缺省回落到各模块的 defaultEnabled。
 */

import type { Prefs, WidgetType } from './types';

export type CoreModuleId =
  | 'web_clipper'
  | 'research_atlas'
  | 'note_templates'
  | 'ai_gardener'
  | 'toolbar_ai'
  | 'custom_card_studio'
  | 'widget_flashcards'
  | 'widget_vram'
  | 'widget_matrix'
  | 'widget_formula';

export type CoreModuleCategory = 'workspace' | 'widget' | 'shortcut';

export interface CoreModuleManifest {
  id: CoreModuleId;
  name: string;
  shortName: string;
  description: string;
  category: CoreModuleCategory;
  defaultEnabled: boolean;
  /** 该模块是否关联一个交互卡 widgetType */
  widgetType?: WidgetType;
  /** 是否拥有独立的中央工作区视图（侧边栏 + ⌘K 可直接打开） */
  hasWorkspace?: boolean;
}

/** 新库默认跟随模块表（toolbar_ai 开启，其余可选扩展与交互卡组件默认关闭）。 */
export const STARTER_MODULES = {} as const;

export const SHORTCUT_MODULES = [
  {
    id: 'web_clipper', name: '网页剪藏', shortName: '剪藏', english: 'Web clipper',
    description: '从网址或 HTML 创建笔记', hint: 'Capture a URL or HTML as a note',
    category: 'shortcut', defaultEnabled: false, command: 'cmd-web-clipper',
  },
  {
    id: 'research_atlas', name: '领域文献探索', shortName: '文献地图', english: 'Research Atlas',
    description: '自动抓取学术文献与网页资料，在知识地图中临时预览并按需入库', hint: 'Auto-fetch papers & web sources into a Connected-Papers preview atlas',
    category: 'shortcut', defaultEnabled: false, command: 'cmd-research-atlas',
  },
  {
    id: 'note_templates', name: '笔记模板', shortName: '模板', english: 'Note templates',
    description: '新建、插入和管理模板', hint: 'Create, insert and manage templates',
    category: 'shortcut', defaultEnabled: false, command: 'cmd-note-templates',
  },
  {
    id: 'ai_gardener', name: 'AI 知识园丁', shortName: '知识园丁', english: 'AI knowledge gardener',
    description: '检查重复笔记、孤立卡片与整理建议', hint: 'Find duplicates and unlinked notes',
    category: 'shortcut', defaultEnabled: false, command: 'cmd-ai-gardener',
  },
  {
    id: 'toolbar_ai', name: '顶栏 AI 按钮', shortName: '顶栏 AI', english: 'AI toolbar button',
    description: '仅控制顶栏按钮，其他 AI 入口不受影响', hint: 'Other AI actions stay available',
    category: 'shortcut', defaultEnabled: true, command: null,
  },
] as const;

export const CORE_MODULES: readonly CoreModuleManifest[] = [
  ...SHORTCUT_MODULES,
  {
    id: 'custom_card_studio',
    name: '自定义卡片工坊',
    shortName: '自定义卡片',
    description: '可视化配置参数滑块与安全公式，实时预览交互卡，并支持 JSON 模板导入导出分享。',
    category: 'workspace',
    defaultEnabled: false,
    hasWorkspace: true,
  },
  {
    id: 'widget_flashcards',
    name: '主动回忆抽认卡',
    shortName: '抽认卡',
    description: '支持正反面翻转与掌握度标记的复习卡组，可挂载到白板与思维导图。',
    category: 'widget',
    defaultEnabled: false,
    widgetType: 'flashcard_deck',
  },
  {
    id: 'widget_formula',
    name: '公式参数计算器',
    shortName: '公式计算器',
    description: '基于无 eval 安全表达式引擎的多参数实时测算卡，适合估算模型与指标推导。',
    category: 'widget',
    defaultEnabled: false,
    widgetType: 'formula_calculator',
  },
  {
    id: 'widget_matrix',
    name: '多维决策评估矩阵',
    shortName: '评估矩阵',
    description: '自定义多个评分维度与权重滑条，自动对多个候选方案加权排序。',
    category: 'widget',
    defaultEnabled: false,
    widgetType: 'weighted_matrix',
  },
  {
    id: 'widget_vram',
    name: '显存与算力测算卡',
    shortName: '显存测算',
    description: '面向大模型训练与推理的显存占用和量化精度快速估算卡。',
    category: 'widget',
    defaultEnabled: false,
    widgetType: 'vram_calculator',
  },
] as const;

const MODULE_BY_ID = new Map<CoreModuleId, CoreModuleManifest>(
  CORE_MODULES.map((m) => [m.id, m]),
);

const KNOWN_MODULE_IDS = new Set<string>(CORE_MODULES.map((m) => m.id));

const WIDGET_TO_MODULE_ID: Partial<Record<WidgetType, CoreModuleId>> = {
  flashcard_deck: 'widget_flashcards',
  vram_calculator: 'widget_vram',
  weighted_matrix: 'widget_matrix',
  formula_calculator: 'widget_formula',
};

export function getCoreModule(id: CoreModuleId): CoreModuleManifest | undefined {
  return MODULE_BY_ID.get(id);
}

export function isKnownModuleId(id: string): id is CoreModuleId {
  return KNOWN_MODULE_IDS.has(id);
}

/** 查询某个模块在当前偏好下是否处于开启状态。 */
export function isModuleEnabled(prefs: Pick<Prefs, 'modules'> | undefined, id: CoreModuleId): boolean {
  const override = prefs?.modules?.[id];
  if (typeof override === 'boolean') return override;
  return MODULE_BY_ID.get(id)?.defaultEnabled ?? false;
}

/** 查询某类交互卡对应的模块是否允许在新建菜单中出现。 */
export function isWidgetModuleEnabled(
  prefs: Pick<Prefs, 'modules'> | undefined,
  widgetType: WidgetType,
): boolean {
  const moduleId = WIDGET_TO_MODULE_ID[widgetType];
  if (!moduleId) return true;
  return isModuleEnabled(prefs, moduleId);
}

export function widgetModuleIdOf(widgetType: WidgetType): CoreModuleId | undefined {
  return WIDGET_TO_MODULE_ID[widgetType];
}

/** 返回所有已开启的模块清单（按注册顺序）。 */
export function getEnabledModules(prefs: Pick<Prefs, 'modules'> | undefined): CoreModuleManifest[] {
  return CORE_MODULES.filter((m) => isModuleEnabled(prefs, m.id));
}

/** 生成更新模块开关后的新 prefs（不可变）。 */
export function toggleModuleInPrefs(
  prefs: Prefs,
  id: CoreModuleId,
  enabled: boolean,
): Prefs {
  return {
    ...prefs,
    modules: {
      ...(prefs.modules ?? {}),
      [id]: enabled,
    },
  };
}

/** 规范化从磁盘 / 备份读入的 modules 覆写表，过滤非法值与未知 key。 */
export function normalizeModulePrefs(raw: unknown): Record<string, boolean> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, boolean> = {};
  let hasEntry = false;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (KNOWN_MODULE_IDS.has(key) && typeof val === 'boolean') {
      out[key] = val;
      hasEntry = true;
    }
  }
  return hasEntry ? out : undefined;
}

/** 控制可选工具的命令入口。原有的侧栏显示偏好只影响导航。 */
export function isShortcutCommandVisible(prefs: Prefs, command: string): boolean {
  const shortcut = SHORTCUT_MODULES.find(item => item.command === command);
  return !shortcut || isModuleEnabled(prefs, shortcut.id);
}
