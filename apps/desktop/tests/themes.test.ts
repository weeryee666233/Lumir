import { describe, expect, it } from 'vitest';
import {
  BUILTIN_THEMES,
  MANAGED_THEME_CSS_VARS,
  applyThemeToRoot,
  cloneThemeAsCustomDraft,
  compilePaletteToCssVars,
  exportThemeAsJson,
  isDarkThemeMode,
  isValidThemeMode,
  listThemeOptions,
  parseImportedThemeJson,
  resolveTheme,
  sanitizeCustomCssVars,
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

describe('Decoupled Theme Engine (@lumir/core/domain/themes)', () => {
  it('registers all built-in classic, liquid-glass, and VS Code themes cleanly', () => {
    const ids = BUILTIN_THEMES.map((t) => t.id);
    expect(ids).toContain('light');
    expect(ids).toContain('dark');
    expect(ids).toContain('sepia');
    expect(ids).toContain('liquid-glass');
    expect(ids).toContain('liquid-glass-dark');
    expect(ids).toContain('everforest-dark');
    expect(ids).toContain('everforest-light');
    expect(ids).toContain('tokyo-night');
    expect(ids).toContain('catppuccin-mocha');
    expect(ids).toContain('nord');
    expect(ids).toContain('gruvbox-dark');
    expect(ids).toContain('one-dark-pro');

    for (const def of BUILTIN_THEMES) {
      const compiled = resolveTheme(def.id, undefined, false);
      expect(compiled.id).toBe(def.id);
      expect(compiled.colorScheme).toBe(def.colorScheme);
      expect(compiled.surfaceStyle).toBe(def.surfaceStyle);
      expect(compiled.cssVars['--color-paper']).toBeTruthy();
      expect(compiled.cssVars['--color-surface']).toBeTruthy();
      expect(compiled.cssVars['--color-ink-900']).toBeTruthy();
      expect(compiled.cssVars['--color-accent-600']).toBeTruthy();
      expect(compiled.cssVars['--lumir-code-bg']).toBeTruthy();
    }
  });

  it('compiles Liquid Glass themes with translucent surfaces and ambient backdrop', () => {
    const lightGlass = resolveTheme('liquid-glass', undefined, false);
    expect(lightGlass.colorScheme).toBe('light');
    expect(lightGlass.surfaceStyle).toBe('glass');
    expect(lightGlass.cssVars['--color-shell']).toBe('transparent');
    expect(lightGlass.cssVars['--color-paper']).toContain('rgb(');
    expect(lightGlass.cssVars['--lumir-glass-backdrop']).toContain('radial-gradient');

    const darkGlass = resolveTheme('liquid-glass-dark', undefined, false);
    expect(darkGlass.colorScheme).toBe('dark');
    expect(darkGlass.surfaceStyle).toBe('glass');
    expect(isDarkThemeMode('liquid-glass-dark', undefined, false)).toBe(true);
    expect(isDarkThemeMode('everforest-dark', undefined, false)).toBe(true);
    expect(isDarkThemeMode('everforest-light', undefined, false)).toBe(false);
  });

  it('atomically clears stale CSS variables when switching across themes on DOM root', () => {
    const root = createMockRoot();
    applyThemeToRoot(root, 'liquid-glass-dark', undefined, false);
    expect(root.dataset.theme).toBe('liquid-glass-dark');
    expect(root.dataset.colorScheme).toBe('dark');
    expect(root.dataset.surfaceStyle).toBe('glass');
    expect(root.props.has('--lumir-glass-backdrop')).toBe(true);

    // Switch to solid Everforest Dark — glass backdrop must be cleared
    applyThemeToRoot(root, 'everforest-dark', undefined, false);
    expect(root.dataset.theme).toBe('everforest-dark');
    expect(root.dataset.colorScheme).toBe('dark');
    expect(root.dataset.surfaceStyle).toBe('solid');
    expect(root.props.has('--lumir-glass-backdrop')).toBe(false);
    expect(root.props.get('--color-paper')).toBe('#2d353b');
    expect(root.props.get('--color-accent-600')).toBe('#a7c080');
    expect(MANAGED_THEME_CSS_VARS.length).toBeGreaterThan(50);
  });

  it('supports custom theme cloning, JSON export/import, and VS Code JSONC import', () => {
    const draft = cloneThemeAsCustomDraft('everforest-dark', undefined, 'Test');
    draft.surfaceStyle = 'glass';
    const exported = exportThemeAsJson(draft);
    const reimported = parseImportedThemeJson(exported);
    expect(reimported.ok).toBe(true);
    if (reimported.ok) {
      expect(reimported.sourceFormat).toBe('lumir');
      expect(reimported.theme.colorScheme).toBe('dark');
      expect(reimported.theme.surfaceStyle).toBe('glass');
      expect(reimported.theme.palette.paper).toBe('#2d353b');
    }

    // VS Code JSONC with line comments, block comments, and trailing commas
    const vscodeJsonc = `{
      // Popular Dracula-style VS Code theme
      "name": "Dracula Custom",
      "type": "dark",
      /* Main workbench colors */
      "colors": {
        "editor.background": "#282a36",
        "sideBar.background": "#21222c",
        "editorWidget.background": "#343746",
        "editor.foreground": "#f8f8f2",
        "focusBorder": "#bd93f9",
        "panel.border": "#44475a",
        "terminal.ansiGreen": "#50fa7b",
        "terminal.ansiYellow": "#f1fa8c",
        "terminal.ansiRed": "#ff5555",
      },
    }`;
    const parsedVscode = parseImportedThemeJson(vscodeJsonc);
    expect(parsedVscode.ok).toBe(true);
    if (parsedVscode.ok) {
      expect(parsedVscode.sourceFormat).toBe('vscode');
      expect(parsedVscode.theme.name).toBe('Dracula Custom');
      expect(parsedVscode.theme.colorScheme).toBe('dark');
      expect(parsedVscode.theme.palette.paper).toBe('#282a36');
      expect(parsedVscode.theme.palette.shell).toBe('#21222c');
      expect(parsedVscode.theme.palette.accent).toBe('#bd93f9');

      const options = listThemeOptions([parsedVscode.theme]);
      expect(options.some((o) => o.isCustom && o.zhName === 'Dracula Custom')).toBe(true);
    }
  });

  it('sanitizes customCssVars against CSS injection vectors', () => {
    const safe = sanitizeCustomCssVars({
      '--color-paper': '#111111',
      '--lumir-heading-c1': '#a7c080',
      '--evil-var': '#ffffff',
      '--color-ink-900': '#fff; background: url(https://evil.test)',
    });
    expect(safe).toEqual({
      '--color-paper': '#111111',
      '--lumir-heading-c1': '#a7c080',
    });

    const compiled = compilePaletteToCssVars(
      {
        shell: '#101010',
        paper: '#181818',
        surface: '#222222',
        ink: '#f0f0f0',
        accent: '#61afef',
        customCssVars: { '--color-paper': '#141414' },
      },
      'dark',
      'solid',
    );
    expect(compiled['--color-paper']).toBe('#141414');
  });

  it('persists new themes & customThemes across normalizeDb and 3-way syncMerge', () => {
    const customA: CustomThemeDefinition = {
      id: 'thm_forest_glass',
      name: 'Forest Glass',
      colorScheme: 'dark',
      surfaceStyle: 'glass',
      palette: {
        shell: '#1e2629',
        paper: '#273136',
        surface: '#313d43',
        ink: '#d3c6aa',
        accent: '#a7c080',
      },
      createdAt: 1000,
      updatedAt: 2000,
    };
    const customB: CustomThemeDefinition = {
      id: 'thm_sakura',
      name: 'Sakura Light',
      colorScheme: 'light',
      surfaceStyle: 'solid',
      palette: {
        shell: '#f9edf1',
        paper: '#fff7f9',
        surface: '#ffffff',
        ink: '#312329',
        accent: '#e11d48',
      },
      createdAt: 1500,
      updatedAt: 2500,
    };

    expect(isValidThemeMode('everforest-dark')).toBe(true);
    expect(isValidThemeMode('custom:thm_forest_glass')).toBe(true);
    expect(isValidThemeMode('invalid-unknown-theme')).toBe(false);

    const base = emptyDb();
    const local = normalizeDb({
      ...base,
      prefs: {
        ...base.prefs,
        themeMode: 'custom:thm_forest_glass',
        customThemes: [customA],
      },
    });
    expect(local.prefs.themeMode).toBe('custom:thm_forest_glass');
    expect(local.prefs.customThemes).toHaveLength(1);

    const remote = normalizeDb({
      ...base,
      prefs: {
        ...base.prefs,
        themeMode: 'everforest-dark',
        customThemes: [customB],
      },
    });

    const merged = mergeCrystalDb(base, local, remote);
    const mergedIds = (merged.merged.prefs.customThemes ?? []).map((t) => t.id).sort();
    expect(mergedIds).toEqual(['thm_forest_glass', 'thm_sakura']);
  });
});
