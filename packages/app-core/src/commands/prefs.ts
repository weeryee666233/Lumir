/**
 * 偏好设置 / 外观主题 / AI 配置 / 自定义卡片模板命令切片（Desktop & Mobile 共享）。
 */

import { mergeAiPrefsWithProfiles } from '@lumir/core/ai/providers';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { setPrefs } from '@lumir/core/domain/ops';
import type {
  AiPrefs,
  CrystalDb,
  CustomCardTemplate,
  CustomThemeDefinition,
  EditorFontSize,
  FontMode,
  HeadingAlign,
  HeadingFontSize,
  ReadingWidth,
  ThemeMode,
  UiMode,
} from '@lumir/core/domain/types';
import type { DomainCommandHost } from './types';

export function createPrefsAndThemeCommands(host: DomainCommandHost) {
  const setAiPrefs = (patch: Partial<AiPrefs>) => {
    const db = host.getDb();
    const current: AiPrefs = { ...DEFAULT_AI_PREFS, ...(db.prefs.ai ?? {}) };
    const ai = mergeAiPrefsWithProfiles(current, patch);
    host.commit(setPrefs(db, { ai }), false);
  };

  const setAiMode = (mode: AiPrefs['mode']) => {
    setAiPrefs({ mode });
  };

  const setAiKey = (key: string) => {
    setAiPrefs({ apiKey: key });
  };

  const setAiModel = (model: string) => {
    setAiPrefs({ model });
  };

  const setAiBaseUrl = (baseUrl: string) => {
    setAiPrefs({ baseUrl });
  };

  const setFontMode = (mode: FontMode) => {
    const db = host.getDb();
    if ((db.prefs.fontMode ?? 'system') === mode) return;
    host.commit(setPrefs(db, { fontMode: mode }), false);
  };

  const setThemeMode = (mode: ThemeMode) => {
    const db = host.getDb();
    if ((db.prefs.themeMode ?? 'light') === mode) return;
    host.commit(setPrefs(db, { themeMode: mode }), false);
  };

  const saveCustomTheme = (theme: CustomThemeDefinition, options?: { activate?: boolean }) => {
    const db = host.getDb();
    const existing = db.prefs.customThemes ?? [];
    const idx = existing.findIndex((item) => item.id === theme.id);
    const nextThemes =
      idx >= 0 ? existing.map((item, i) => (i === idx ? theme : item)) : [theme, ...existing];
    const nextPrefs: Partial<CrystalDb['prefs']> = {
      customThemes: nextThemes,
      ...(options?.activate ? { themeMode: `custom:${theme.id}` as ThemeMode } : {}),
    };
    host.commit(setPrefs(db, nextPrefs), false);
    host.issueToast(
      idx >= 0 ? `已更新自定义主题「${theme.name}」` : `已保存自定义主题「${theme.name}」`,
    );
  };

  const deleteCustomTheme = (themeId: string) => {
    const db = host.getDb();
    const existing = db.prefs.customThemes ?? [];
    const target = existing.find((item) => item.id === themeId);
    if (!target) return;
    const nextThemes = existing.filter((item) => item.id !== themeId);
    const activeDeleted = db.prefs.themeMode === `custom:${themeId}`;
    const nextPrefs: Partial<CrystalDb['prefs']> = {
      customThemes: nextThemes.length > 0 ? nextThemes : undefined,
      ...(activeDeleted ? { themeMode: 'light' as ThemeMode } : {}),
    };
    host.commit(setPrefs(db, nextPrefs), false);
    host.issueToast(`已删除自定义主题「${target.name}」`);
  };

  const setEditorFontSize = (size: EditorFontSize) => {
    const db = host.getDb();
    if ((db.prefs.editorFontSize ?? 'md') === size) return;
    host.commit(setPrefs(db, { editorFontSize: size }), false);
  };

  const setHeadingAlign = (align: HeadingAlign) => {
    const db = host.getDb();
    if ((db.prefs.headingAlign ?? 'left') === align) return;
    host.commit(setPrefs(db, { headingAlign: align }), false);
  };

  const setHeadingFontSize = (size: HeadingFontSize) => {
    const db = host.getDb();
    if ((db.prefs.headingFontSize ?? 'md') === size) return;
    host.commit(setPrefs(db, { headingFontSize: size }), false);
  };

  const setColorfulHeadings = (enabled: boolean) => {
    const db = host.getDb();
    if ((db.prefs.colorfulHeadings === true) === enabled) return;
    host.commit(setPrefs(db, { colorfulHeadings: enabled }), false);
  };

  const setReadingWidth = (width: ReadingWidth) => {
    const db = host.getDb();
    if ((db.prefs.readingWidth ?? 'standard') === width) return;
    host.commit(setPrefs(db, { readingWidth: width }), false);
  };

  const setUiMode = (mode: UiMode) => {
    const db = host.getDb();
    if ((db.prefs.uiMode ?? 'standard') === mode) return;
    host.commit(setPrefs(db, { uiMode: mode }), false);
  };

  const saveCustomCardTemplate = (template: CustomCardTemplate) => {
    const existing = host.getDb().prefs.customCardTemplates ?? [];
    const idx = existing.findIndex((item) => item.id === template.id);
    const next =
      idx >= 0 ? existing.map((item, i) => (i === idx ? template : item)) : [template, ...existing];
    host.patchPrefs({ customCardTemplates: next });
    host.issueToast(idx >= 0 ? `已更新模板「${template.title}」` : `已保存模板「${template.title}」`);
  };

  const deleteCustomCardTemplate = (templateId: string) => {
    const existing = host.getDb().prefs.customCardTemplates ?? [];
    const target = existing.find((item) => item.id === templateId);
    if (!target) return;
    const next = existing.filter((item) => item.id !== templateId);
    host.patchPrefs({ customCardTemplates: next });
    host.issueToast(`已删除模板「${target.title}」`);
  };

  return {
    setAiPrefs,
    setAiMode,
    setAiKey,
    setAiModel,
    setAiBaseUrl,
    setFontMode,
    setThemeMode,
    saveCustomTheme,
    deleteCustomTheme,
    setEditorFontSize,
    setHeadingAlign,
    setHeadingFontSize,
    setColorfulHeadings,
    setReadingWidth,
    setUiMode,
    saveCustomCardTemplate,
    deleteCustomCardTemplate,
  };
}

export type PrefsAndThemeCommands = ReturnType<typeof createPrefsAndThemeCommands>;
