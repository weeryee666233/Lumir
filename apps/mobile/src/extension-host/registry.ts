/**
 * 移动端扩展自动发现注册表（Mobile Extension Host Registry）。
 *
 * 通过 Vite `import.meta.glob('../extensions/ * /index.{ts,tsx}', { eager: true })`
 * 自动发现并装配扩展。核心代码不静态导入任何具体扩展文件；
 * 即使删除 `src/extensions/` 下部分或全部代码，主程序仍可零报错编译、构建与运行。
 */

import type { ComponentType } from 'react';
import {
  buildDefaultDailyNoteDraft,
  isExtensionPrefEnabled,
  type DailyNoteDraft,
  type ExtensionGroup,
} from '@lumir/core/domain/extensionContract';
import type { Prefs, WidgetType } from '@lumir/core/domain/types';
import type { AppState } from '@/app/store';
import type {
  ExtensionActionContext,
  ExtensionCommandContext,
  ExtensionCommandItem,
  ExtensionLocalGraphProps,
  ExtensionMeEntry,
  ExtensionMenuAction,
  ExtensionStreamMode,
  ExtensionWidgetProps,
  InteractivePresetId,
  MobileExtension,
  MobileExtensionModuleExport,
} from './types';

const discoveredModules = import.meta.glob<MobileExtensionModuleExport>(
  '../extensions/*/index.{ts,tsx}',
  { eager: true },
);

const ALL_EXTENSIONS: readonly MobileExtension[] = Object.values(discoveredModules)
  .flatMap((mod) => {
    const list: MobileExtension[] = [];
    if (mod.extension) list.push(mod.extension);
    if (Array.isArray(mod.extensions)) list.push(...mod.extensions);
    return list;
  })
  .sort((a, b) => a.order - b.order);

const EXTENSION_BY_ID = new Map<string, MobileExtension>(
  ALL_EXTENSIONS.map((ext) => [ext.id, ext]),
);

const WIDGET_RENDERER_BY_TYPE = new Map<WidgetType, ComponentType<ExtensionWidgetProps>>();
for (const ext of ALL_EXTENSIONS) {
  for (const w of ext.widgets ?? []) {
    WIDGET_RENDERER_BY_TYPE.set(w.widgetType, w.Renderer);
  }
}

export function getAllExtensions(): readonly MobileExtension[] {
  return ALL_EXTENSIONS;
}

export function hasAnyInstalledExtension(): boolean {
  return ALL_EXTENSIONS.length > 0;
}

export function getExtensionById(id: string): MobileExtension | undefined {
  return EXTENSION_BY_ID.get(id);
}

export function isExtensionActive(prefs: Prefs | undefined, ext: MobileExtension): boolean {
  return isExtensionPrefEnabled(prefs, ext.prefKey);
}

export function isExtensionIdActive(prefs: Prefs | undefined, id: string): boolean {
  const ext = EXTENSION_BY_ID.get(id);
  if (!ext) return false;
  return isExtensionActive(prefs, ext);
}

export function getExtensionsByGroup(group: ExtensionGroup): MobileExtension[] {
  return ALL_EXTENSIONS.filter((ext) => ext.group === group);
}

/** 返回当前打开的全屏二级扩展页。 */
export function getOpenScreenExtensions(state: AppState): MobileExtension[] {
  return ALL_EXTENSIONS.filter((ext) => Boolean(ext.Screen) && Boolean(ext.isScreenOpen?.(state)));
}

/** 返回当前启用且声明了全局弹窗的扩展。 */
export function getActiveOverlayExtensions(prefs: Prefs | undefined): MobileExtension[] {
  return ALL_EXTENSIONS.filter((ext) => Boolean(ext.Overlay) && isExtensionActive(prefs, ext));
}

/** 返回「我的」页顶部启用的扩展区块（如每日复盘热力图）。 */
export function getActiveMeSections(prefs: Prefs | undefined): MobileExtension[] {
  return ALL_EXTENSIONS.filter((ext) => Boolean(ext.MeSection) && isExtensionActive(prefs, ext));
}

/** 返回「我的」页「扩展工具」区块的入口列表。 */
export function getActiveMeEntries(
  prefs: Prefs | undefined,
): Array<{ extension: MobileExtension; entry: ExtensionMeEntry }> {
  const out: Array<{ extension: MobileExtension; entry: ExtensionMeEntry }> = [];
  for (const ext of ALL_EXTENSIONS) {
    if (ext.meEntry && isExtensionActive(prefs, ext)) {
      out.push({ extension: ext, entry: ext.meEntry });
    }
  }
  return out;
}

export function getActiveExtensionCommands(ctx: ExtensionCommandContext): ExtensionCommandItem[] {
  const out: ExtensionCommandItem[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.commands || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.commands(ctx));
  }
  return out;
}

export function getActiveStreamModes(prefs: Prefs | undefined): ExtensionStreamMode[] {
  const out: ExtensionStreamMode[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.streamModes?.length || !isExtensionActive(prefs, ext)) continue;
    out.push(...ext.streamModes);
  }
  return out.sort((a, b) => a.order - b.order);
}

export function getWidgetRenderer(
  widgetType: WidgetType,
): ComponentType<ExtensionWidgetProps> | undefined {
  return WIDGET_RENDERER_BY_TYPE.get(widgetType);
}

export interface ActiveWidgetPreset {
  extensionId: string;
  preset: InteractivePresetId;
  label: { zh: string; en: string };
  icon: ExtensionMeEntry['icon'];
  accent?: boolean;
}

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

export function getLocalGraphComponent(): ComponentType<ExtensionLocalGraphProps> | null {
  for (const ext of ALL_EXTENSIONS) {
    if (ext.LocalGraphMini) return ext.LocalGraphMini;
  }
  return null;
}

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

export function getActiveAiSheetActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.aiSheetActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.aiSheetActions(ctx));
  }
  return out;
}

export function getActiveHeaderMenuActions(ctx: ExtensionActionContext): ExtensionMenuAction[] {
  const out: ExtensionMenuAction[] = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.headerMenuActions || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    out.push(...ext.headerMenuActions(ctx));
  }
  return out;
}

export function getActiveSettingsExtraRows(ctx: ExtensionActionContext) {
  const out: Array<{
    id: string;
    icon: ExtensionMeEntry['icon'];
    title: string;
    hint: string;
    onClick: () => void;
  }> = [];
  for (const ext of ALL_EXTENSIONS) {
    if (!ext.settingsExtraRow || !isExtensionActive(ctx.state.db.prefs, ext)) continue;
    const row = ext.settingsExtraRow(ctx);
    if (row) out.push({ id: ext.id, ...row });
  }
  return out;
}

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
