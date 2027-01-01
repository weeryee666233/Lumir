/**
 * 桌面端扩展自动发现注册表（Extension Host Registry）。
 *
 * 通过 Vite `import.meta.glob('../extensions/ * /index.{ts,tsx}', { eager: true })`
 * 自动发现并装配扩展。核心代码不静态导入任何具体扩展文件；
 * 即使删除 `src/extensions/` 下部分或全部代码，glob 仅返回空映射，主程序零报错正常运行。
 */

import type { ComponentType } from 'react';
import {
  buildDefaultDailyNoteDraft,
  isExtensionPrefEnabled,
  type DailyNoteDraft,
  type ExtensionGroup,
} from '@lumir/core/domain/extensionContract';
import type { Prefs, WidgetType } from '@lumir/core/domain/types';
import type { WorkspaceRoute } from '@/app/store';
import type {
  DesktopExtension,
  DesktopExtensionModuleExport,
  ExtensionActionContext,
  ExtensionCommandContext,
  ExtensionCommandItem,
  ExtensionLibraryNotesMode,
  ExtensionLocalGraphProps,
  ExtensionMenuAction,
  ExtensionSidebarContribution,
  ExtensionWidgetProps,
  InteractivePresetId,
} from './types';

const discoveredModules = import.meta.glob<DesktopExtensionModuleExport>(
  '../extensions/*/index.{ts,tsx}',
  { eager: true },
);

const ALL_EXTENSIONS: readonly DesktopExtension[] = Object.values(discoveredModules)
  .flatMap((mod) => {
    const list: DesktopExtension[] = [];
    if (mod.extension) list.push(mod.extension);
    if (Array.isArray(mod.extensions)) list.push(...mod.extensions);
    return list;
  })
  .sort((a, b) => a.order - b.order);

const EXTENSION_BY_ID = new Map<string, DesktopExtension>(
  ALL_EXTENSIONS.map((ext) => [ext.id, ext]),
);

const WIDGET_RENDERER_BY_TYPE = new Map<WidgetType, ComponentType<ExtensionWidgetProps>>();
for (const ext of ALL_EXTENSIONS) {
  for (const w of ext.widgets ?? []) {
    WIDGET_RENDERER_BY_TYPE.set(w.widgetType, w.Renderer);
  }
}

export function getAllExtensions(): readonly DesktopExtension[] {
  return ALL_EXTENSIONS;
}

export function hasAnyInstalledExtension(): boolean {
  return ALL_EXTENSIONS.length > 0;
}

export function getExtensionById(id: string): DesktopExtension | undefined {
  return EXTENSION_BY_ID.get(id);
}

export function isExtensionInstalled(id: string): boolean {
  return EXTENSION_BY_ID.has(id);
}

export function isExtensionActive(prefs: Prefs | undefined, ext: DesktopExtension): boolean {
  return isExtensionPrefEnabled(prefs, ext.prefKey);
}

export function isExtensionIdActive(prefs: Prefs | undefined, id: string): boolean {
  const ext = EXTENSION_BY_ID.get(id);
  if (!ext) return false;
  return isExtensionActive(prefs, ext);
}

export function getExtensionsByGroup(group: ExtensionGroup): DesktopExtension[] {
  return ALL_EXTENSIONS.filter((ext) => ext.group === group);
}

/** 根据当前路由查找匹配且已启用的工作区扩展（若扩展未安装或被关闭则返回 null，调用方回退主页）。 */
export function resolveWorkspaceExtension(
  route: WorkspaceRoute,
  prefs: Prefs | undefined,
): DesktopExtension | null {
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.Workspace || !ext.matchesRoute) continue;
    if (!ext.matchesRoute(route)) continue;
    if (!isExtensionActive(prefs, ext)) return null;
    return ext;
  }
  return null;
}

/** 返回当前所有已启用且声明了全局浮层/弹窗的扩展。 */
export function getActiveOverlayExtensions(prefs: Prefs | undefined): DesktopExtension[] {
  return ALL_EXTENSIONS.filter((ext) => Boolean(ext.Overlay) && isExtensionActive(prefs, ext));
}

/** 返回侧边栏「工具」区中已启用的扩展入口。 */
export function getActiveSidebarExtensions(
  prefs: Prefs | undefined,
): Array<{ extension: DesktopExtension; sidebar: ExtensionSidebarContribution }> {
  const out: Array<{ extension: DesktopExtension; sidebar: ExtensionSidebarContribution }> = [];
  for (const ext of ALL_EXTENSIONS) {
    if (ext.sidebar && isExtensionActive(prefs, ext)) {
      out.push({ extension: ext, sidebar: ext.sidebar });
    }
  }
  return out;
}

/** 聚合所有已启用扩展贡献的 ⌘K 命令。 */
export function getActiveExtensionCommands(ctx: ExtensionCommandContext): ExtensionCommandItem[] {
  const out: ExtensionCommandItem[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.commands || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.commands(ctx));
  }
  return out;
}

/** 获取主库笔记页中当前可用的扩展视图模式（表格 / 属性看板 / 日历）。 */
export function getActiveLibraryNotesModes(prefs: Prefs | undefined): ExtensionLibraryNotesMode[] {
  const out: ExtensionLibraryNotesMode[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.libraryNotesModes?.length || !isExtensionActive(prefs, ext)) continue;
    for (const mode of ext.libraryNotesModes) {
      if (mode.requiresPrefs && (!prefs || !mode.requiresPrefs(prefs))) continue;
      out.push(mode);
    }
  }
  return out.sort((a, b) => a.order - b.order);
}

/**
 * 查找交互卡片渲染器：只要对应扩展代码存在，既有卡片始终可渲染（不受开关关闭影响）。
 * 若扩展代码已被删除，返回 undefined，由外层 `InteractiveWidget` 优雅降级展示占位态。
 */
export function getWidgetRenderer(
  widgetType: WidgetType,
): ComponentType<ExtensionWidgetProps> | undefined {
  return WIDGET_RENDERER_BY_TYPE.get(widgetType);
}

export interface ActiveWidgetPreset {
  extensionId: string;
  preset: InteractivePresetId;
  label: { zh: string; en: string };
  icon: ExtensionSidebarContribution['icon'];
  accent?: boolean;
}

/** 获取所有已开启且可在新建菜单展示的交互卡片预设。 */
export function getActiveWidgetPresets(prefs: Prefs | undefined): ActiveWidgetPreset[] {
  const out: ActiveWidgetPreset[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.widgets?.length || !isExtensionActive(prefs, ext)) continue;
    for (const w of ext.widgets) {
      if (!w.preset) continue;
      out.push({
        extensionId: ext.id,
        preset: w.preset.id,
        label: w.preset.label,
        icon: w.preset.icon,
        accent: w.preset.accent,
      });
    }
  }
  return out;
}

/** 获取局部图谱微件（由知识地图扩展提供；扩展被删除时返回 null）。 */
export function getLocalGraphComponent(): ComponentType<ExtensionLocalGraphProps> | null {
  for (const ext of ALL_EXTENSIONS) {
    if (ext.LocalGraphMini) return ext.LocalGraphMini;
  }
  return null;
}

/** 聚合扩展贡献的编辑器菜单动作。 */
export function getActiveEditorMenuActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.editorMenuActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.editorMenuActions(ctx));
  }
  return out;
}

export function getActiveBacklinksActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.backlinksActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.backlinksActions(ctx));
  }
  return out;
}

export function getActiveInspectorActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.inspectorActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.inspectorActions(ctx));
  }
  return out;
}

export function getActiveAiSheetActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.aiSheetActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.aiSheetActions(ctx));
  }
  return out;
}

export function getActiveLibraryCreateActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.libraryCreateActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.libraryCreateActions(ctx));
  }
  return out;
}

export function getActiveLibraryMoreActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.libraryMoreActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.libraryMoreActions(ctx));
  }
  return out;
}

export function getActiveGeneralSettingsActions(ctx: ExtensionActionContext) {
  const out: Array<{
    id: string;
    label: string;
    description: string;
    buttonLabel: string;
    onClick: () => void;
  }> = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.generalSettingsAction || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    const item = ext.generalSettingsAction(ctx);
    if (item) out.push({ id: ext.id, ...item });
  }
  return out;
}

/** 解析每日日记草稿：优先调用已启用的模板扩展提供器，否则回落到核心内建格式。 */
export function resolveDailyNoteDraft(
  prefs: Prefs | undefined,
  day: string,
  lang: 'zh' | 'en',
): DailyNoteDraft {
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.dailyNoteProvider || !isExtensionActive(prefs, ext)) continue;
    const draft = ext.dailyNoteProvider(day, lang);
    if (draft) return draft;
  }
  return buildDefaultDailyNoteDraft(day, lang);
}
