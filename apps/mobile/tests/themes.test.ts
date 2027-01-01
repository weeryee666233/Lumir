import { describe, expect, it } from 'vitest';
import {
  BUILTIN_THEMES,
  applyThemeToRoot,
  cloneThemeAsCustomDraft,
  exportThemeAsJson,
  isDarkThemeMode,
  parseImportedThemeJson,
  resolveTheme,
  type ThemeStyleTarget,
} from '@lumir/core/domain/themes';
import { normalizeDb } from '@lumir/core/domain/migrate';
import { mergeCrystalDb } from '@lumir/core/domain/syncMerge';
import { emptyDb } from '@lumir/core/domain/ops';
import type { CustomThemeDefinition } from '@lumir/core/domain/types';

function createMockRoot(): ThemeStyleTarget & { props: Map<string, string> } {
  const props = new Map<string, string>();
  return {
    dataset: {},
    props,
    style: {
      colorScheme: '',
      setProperty(name: string, value: string) {
        props.set(name, value);
      },
      removeProperty(name: string) {
        props.delete(name);
      },
    },
  };
}

describe('Mobile Decoupled Theme Engine & Sync Parity', () => {
  it('resolves all built-in themes and derives chromeColor for Android SystemBars', () => {
    for (const def of BUILTIN_THEMES) {
      const compiled = resolveTheme(def.id, undefined, false);
      expect(compiled.chromeColor).toMatch(/^#[0-9a-f]{6}$/);
      expect(compiled.colorScheme).toBe(def.colorScheme);
      expect(compiled.surfaceStyle).toBe(def.surfaceStyle);
    }
    const root = createMockRoot();
    const glass = applyThemeToRoot(root, 'liquid-glass', undefined, false);
    expect(root.dataset.surfaceStyle).toBe('glass');
    expect(root.dataset.colorScheme).toBe('light');
    expect(glass.chromeColor).toBe('#dfe9f8');

    const ef = applyThemeToRoot(root, 'everforest-dark', undefined, false);
    expect(root.dataset.surfaceStyle).toBe('solid');
    expect(root.dataset.colorScheme).toBe('dark');
    expect(ef.chromeColor).toBe('#2d353b');
    expect(isDarkThemeMode('everforest-dark')).toBe(true);
  });

  it('imports VS Code theme JSON and syncs custom themes losslessly', () => {
    const draft = cloneThemeAsCustomDraft('tokyo-night', undefined, 'Mobile');
    const json = exportThemeAsJson(draft);
    const parsed = parseImportedThemeJson(json);
    expect(parsed.ok).toBe(true);

    const customTheme: CustomThemeDefinition = parsed.ok ? parsed.theme : draft;
    const base = emptyDb();
    const desktopDb = normalizeDb({
      ...base,
      prefs: {
        ...base.prefs,
        themeMode: `custom:${customTheme.id}`,
        customThemes: [customTheme],
      },
    });
    const mobileDb = normalizeDb({ ...base });
    const res = mergeCrystalDb(base, mobileDb, desktopDb);
    expect(res.merged.prefs.themeMode).toBe(`custom:${customTheme.id}`);
    expect(res.merged.prefs.customThemes?.[0]?.id).toBe(customTheme.id);
  });
});
