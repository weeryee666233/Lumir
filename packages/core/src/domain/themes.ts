/**
 * 解耦式主题引擎（@lumir/core · 唯一事实源，零 React / Tauri / Capacitor 依赖）。
 *
 * 架构分层：
 * 1. **声明式主题注册表**：内置经典 / 液态玻璃 / VS Code 经典主题，全部以纯数据描述；
 * 2. **种子色板推导引擎**：由 5–9 个核心色（shell / paper / surface / ink / accent + 可选语义色）
 *    确定性推导全套 45+ CSS 设计 Token（纸面层级、分隔线、10 档墨色阶、强调/玉绿/琥珀/玫瑰色阶、
 *    彩虹标题色、代码块色、投影、液态毛玻璃折射层）；
 * 3. **明暗极性 & 材质正交解耦**：
 *    - `data-theme`: 具体主题 ID（如 `everforest-dark` / `liquid-glass` / `custom:thm_xxx`）
 *    - `data-color-scheme`: `'light' | 'dark'`（驱动 Tailwind `dark:` 变体、系统栏图标色与画布适配）
 *    - `data-surface-style`: `'solid' | 'glass'`（驱动液态玻璃模糊、高光描边与流光背景）
 * 4. **自定义主题 & VS Code 主题 JSON 导入导出**：
 *    支持可视化编辑、克隆任意内置主题、直接粘贴/导入 Lumir JSON 或 VS Code Color Theme JSON(C)。
 */

import type {
  BuiltinThemeId,
  CustomThemeDefinition,
  ThemeCategory,
  ThemeColorScheme,
  ThemeMode,
  ThemePaletteSeed,
  ThemeSurfaceStyle,
} from './types';

// ---------------------------------------------------------------------------
// 公共类型
// ---------------------------------------------------------------------------

export interface BuiltinThemeDefinition {
  id: BuiltinThemeId;
  zhName: string;
  enName: string;
  zhDesc: string;
  enDesc: string;
  category: Exclude<ThemeCategory, 'custom'>;
  colorScheme: ThemeColorScheme;
  surfaceStyle: ThemeSurfaceStyle;
  palette: ThemePaletteSeed;
  /** 可选：对内置主题做像素级微调的精确 CSS 变量覆写（保障 light/dark/sepia 零回退） */
  exactOverrides?: Record<string, string>;
}

export interface ThemeOptionItem {
  mode: ThemeMode;
  id: string;
  category: ThemeCategory;
  zhName: string;
  enName: string;
  zhDesc: string;
  enDesc: string;
  colorScheme: ThemeColorScheme;
  surfaceStyle: ThemeSurfaceStyle;
  /** 3 点预览色板：[paper/backdrop, surface, accent] */
  swatches: [string, string, string];
  isCustom: boolean;
  customTheme?: CustomThemeDefinition;
}

export interface CompiledTheme {
  id: string;
  mode: ThemeMode;
  name: string;
  colorScheme: ThemeColorScheme;
  surfaceStyle: ThemeSurfaceStyle;
  /** 顶部系统状态栏 / `<meta name="theme-color">` 用的实色十六进制 */
  chromeColor: string;
  swatches: [string, string, string];
  cssVars: Record<string, string>;
  isCustom: boolean;
}

export interface ThemeStyleTarget {
  dataset: Record<string, string | undefined>;
  style: {
    colorScheme?: string;
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

export type ThemeImportResult =
  | { ok: true; theme: CustomThemeDefinition; sourceFormat: 'lumir' | 'vscode' }
  | { ok: false; error: string };

// ---------------------------------------------------------------------------
// 颜色数学纯函数（sRGB）
// ---------------------------------------------------------------------------

export function isValidHexColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value.trim());
}

/** 将 `#rgb` / `#rgba` / `#rrggbb` / `#rrggbbaa` 规范化为 6 位小写 `#rrggbb`。 */
export function normalizeHexColor(value: unknown, fallback = '#0284c7'): string {
  if (typeof value !== 'string') return fallback;
  const raw = value.trim();
  const match = /^#([0-9a-fA-F]{3,8})$/.exec(raw);
  if (!match) return fallback;
  const hex = match[1]!;
  if (hex.length === 3 || hex.length === 4) {
    const r = hex[0]!;
    const g = hex[1]!;
    const b = hex[2]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (hex.length === 6 || hex.length === 8) {
    return `#${hex.slice(0, 6)}`.toLowerCase();
  }
  return fallback;
}

export function hexToRgb(hex: string): [number, number, number] {
  const norm = normalizeHexColor(hex, '#000000').slice(1);
  return [
    parseInt(norm.slice(0, 2), 16),
    parseInt(norm.slice(2, 4), 16),
    parseInt(norm.slice(4, 6), 16),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`;
}

/** 线性混合两色：`weightB = 0` 全取 `a`，`weightB = 1` 全取 `b`。 */
export function mixHex(a: string, b: string, weightB: number): string {
  const t = Math.max(0, Math.min(1, weightB));
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

/** 返回现代 CSS `rgb(r g b / alpha)` 字符串。 */
export function hexToRgbaCss(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, Number(alpha.toFixed(3))));
  return `rgb(${r} ${g} ${b} / ${a})`;
}

/** WCAG 2.1 相对亮度（0 = 纯黑，1 = 纯白）。 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** 根据背景亮度返回高对比度前景色（用于主强调按钮文字）。 */
export function contrastForegroundFor(bgHex: string): string {
  return relativeLuminance(bgHex) > 0.36 ? '#0f172a' : '#ffffff';
}

// ---------------------------------------------------------------------------
// 内置主题注册表（经典 / 液态玻璃 / VS Code 经典主题）
// ---------------------------------------------------------------------------

export const BUILTIN_THEMES: readonly BuiltinThemeDefinition[] = [
  // ---- 1. 经典主题 ----
  {
    id: 'light',
    zhName: '浅色档案纸',
    enName: 'Light Paper',
    zhDesc: '暖纸底 + 墨色字 + 冰川蓝，Lumir 经典默认主题',
    enDesc: 'Warm archival paper with crisp ink and glacier blue',
    category: 'classic',
    colorScheme: 'light',
    surfaceStyle: 'solid',
    palette: {
      shell: '#f3f2ef',
      paper: '#fbfaf8',
      surface: '#ffffff',
      ink: '#1f2328',
      accent: '#0284c7',
      border: '#e3e2de',
      jade: '#10b981',
      amber: '#f59e0b',
      rose: '#f43f5e',
    },
    exactOverrides: {
      '--color-paper': '#fbfaf8',
      '--color-paper-deep': '#f1f0ec',
      '--color-sunken': '#f3f0e9',
      '--color-surface': '#ffffff',
      '--color-stage': '#e7e4dc',
      '--color-shell': '#f3f2ef',
      '--color-line': '#e3e2de',
      '--color-line-soft': '#ecebe7',
      '--color-line-strong': '#d5d0c4',
      '--color-ink-950': '#14171b',
      '--color-ink-900': '#1f2328',
      '--color-ink-800': '#2b3138',
      '--color-ink-700': '#3a4048',
      '--color-ink-600': '#4e555f',
      '--color-ink-500': '#5b6472',
      '--color-ink-400': '#646c79',
      '--color-ink-300': '#b3b9c2',
      '--color-ink-200': '#d6d9de',
      '--color-ink-100': '#e8eaed',
      '--color-accent-700': '#075985',
      '--color-accent-600': '#0369a1',
      '--color-accent-500': '#0284c7',
      '--color-accent-400': '#38bdf8',
      '--color-accent-200': '#bae6fd',
      '--color-accent-100': '#e0f2fe',
      '--color-accent-50': '#f0f9ff',
    },
  },
  {
    id: 'dark',
    zhName: '墨夜深空',
    enName: 'Ink Night',
    zhDesc: '低眩光深色工作台 + 冰川蓝微光',
    enDesc: 'Low-glare dark workbench with glacier sky accents',
    category: 'classic',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#0a0d12',
      paper: '#12151a',
      surface: '#1c2129',
      ink: '#e6ebf2',
      accent: '#38bdf8',
      border: '#2b323e',
      jade: '#34d399',
      amber: '#fbbf24',
      rose: '#fb7185',
    },
    exactOverrides: {
      '--color-paper': '#12151a',
      '--color-paper-deep': '#181c23',
      '--color-sunken': '#0e1015',
      '--color-surface': '#1c2129',
      '--color-stage': '#0d0f14',
      '--color-shell': '#0a0d12',
      '--color-line': '#2b323e',
      '--color-line-soft': '#232934',
      '--color-line-strong': '#3b4454',
      '--color-ink-950': '#f3f6fb',
      '--color-ink-900': '#e6ebf2',
      '--color-ink-800': '#d1d8e3',
      '--color-ink-700': '#b8c2d0',
      '--color-ink-600': '#9da8b8',
      '--color-ink-500': '#8793a6',
      '--color-ink-400': '#7c889b',
      '--color-ink-300': '#525c6d',
      '--color-ink-200': '#353d4c',
      '--color-ink-100': '#252b36',
      '--color-accent-700': '#7dd3fc',
      '--color-accent-600': '#38bdf8',
      '--color-accent-500': '#0ea5e9',
      '--color-accent-400': '#38bdf8',
      '--color-accent-200': '#0c4a6e',
      '--color-accent-100': '#0c3b59',
      '--color-accent-50': '#0d273a',
    },
  },
  {
    id: 'sepia',
    zhName: '护眼羊皮纸',
    enName: 'Sepia Parchment',
    zhDesc: '温暖低蓝光书页质感，适合长文精读',
    enDesc: 'Warm low-blue-light parchment built for long reading',
    category: 'classic',
    colorScheme: 'light',
    surfaceStyle: 'solid',
    palette: {
      shell: '#e2d7c0',
      paper: '#f3ecdc',
      surface: '#fbf7ed',
      ink: '#2b231a',
      accent: '#0369a1',
      border: '#ddd1ba',
      jade: '#059669',
      amber: '#d97706',
      rose: '#e11d48',
    },
    exactOverrides: {
      '--color-paper': '#f3ecdc',
      '--color-paper-deep': '#eae0cc',
      '--color-sunken': '#ece3cf',
      '--color-surface': '#fbf7ed',
      '--color-stage': '#e3d7bf',
      '--color-shell': '#e2d7c0',
      '--color-line': '#ddd1ba',
      '--color-line-soft': '#e6dcc8',
      '--color-line-strong': '#c9baa0',
      '--color-ink-950': '#1f1912',
      '--color-ink-900': '#2b231a',
      '--color-ink-800': '#3a3024',
      '--color-ink-700': '#4c4031',
      '--color-ink-600': '#5e503f',
      '--color-ink-500': '#6e5f4c',
      '--color-ink-400': '#786955',
      '--color-accent-700': '#0c4a6e',
      '--color-accent-600': '#0369a1',
      '--color-accent-500': '#0284c7',
      '--color-accent-50': '#e8f3f8',
    },
  },

  // ---- 2. 液态玻璃（通透毛玻璃材质） ----
  {
    id: 'liquid-glass',
    zhName: '液态玻璃',
    enName: 'Liquid Glass',
    zhDesc: '通透磨砂折射、冰川流光底纹与高光玻璃描边',
    enDesc: 'Luminous frosted glass panels with specular rims & airy aurora mist',
    category: 'glass',
    colorScheme: 'light',
    surfaceStyle: 'glass',
    palette: {
      shell: '#dfe9f8',
      paper: '#f5f9ff',
      surface: '#ffffff',
      ink: '#111827',
      accent: '#007aff',
      border: '#cbd8ec',
      jade: '#10b981',
      amber: '#f59e0b',
      rose: '#f43f5e',
      glassBackdrop:
        'radial-gradient(ellipse 80% 70% at 12% 8%, rgb(147 197 253 / 0.42), transparent 58%), radial-gradient(ellipse 70% 65% at 88% 16%, rgb(196 181 253 / 0.36), transparent 56%), radial-gradient(ellipse 75% 70% at 52% 94%, rgb(153 246 228 / 0.34), transparent 60%), linear-gradient(135deg, #e7f0fc 0%, #eff2fb 48%, #e6f4f2 100%)',
    },
  },
  {
    id: 'liquid-glass-dark',
    zhName: '液态玻璃 · 深邃',
    enName: 'Liquid Glass Dark',
    zhDesc: '极光黑曜石毛玻璃，深海折射光晕与通透浮层',
    enDesc: 'Obsidian frosted glass over a deep midnight aurora mesh',
    category: 'glass',
    colorScheme: 'dark',
    surfaceStyle: 'glass',
    palette: {
      shell: '#09111f',
      paper: '#111b2e',
      surface: '#192640',
      ink: '#eef4ff',
      accent: '#38bdf8',
      border: '#33486e',
      jade: '#34d399',
      amber: '#fbbf24',
      rose: '#fb7185',
      glassBackdrop:
        'radial-gradient(ellipse 75% 65% at 14% 10%, rgb(56 189 248 / 0.22), transparent 56%), radial-gradient(ellipse 68% 60% at 86% 18%, rgb(129 140 248 / 0.22), transparent 56%), radial-gradient(ellipse 72% 65% at 50% 95%, rgb(45 212 191 / 0.16), transparent 60%), linear-gradient(145deg, #070d18 0%, #0d1629 50%, #091821 100%)',
    },
  },

  // ---- 3. VS Code 经典主题 ----
  {
    id: 'everforest-dark',
    zhName: 'Everforest Dark',
    enName: 'Everforest Dark',
    zhDesc: '经典森林暖灰深色，柔和鼠尾草绿护眼配色',
    enDesc: 'Comfortable organic forest-slate dark theme with sage green accents',
    category: 'vscode',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#232a2e',
      paper: '#2d353b',
      surface: '#343f44',
      ink: '#d3c6aa',
      accent: '#a7c080',
      border: '#475258',
      jade: '#83c092',
      amber: '#dbbc7f',
      rose: '#e67e80',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#a7c080',
      '--lumir-heading-c2': '#83c092',
      '--lumir-heading-c3': '#dbbc7f',
      '--lumir-heading-c4': '#d699b6',
      '--lumir-heading-c5': '#e67e80',
      '--lumir-code-bg': '#232a2e',
      '--lumir-code-fg': '#d3c6aa',
    },
  },
  {
    id: 'everforest-light',
    zhName: 'Everforest Light',
    enName: 'Everforest Light',
    zhDesc: '森林晨光暖米色纸面，清雅橄榄绿强调色',
    enDesc: 'Warm cream daylight Everforest palette with organic olive accents',
    category: 'vscode',
    colorScheme: 'light',
    surfaceStyle: 'solid',
    palette: {
      shell: '#e6dfc9',
      paper: '#f3ead3',
      surface: '#fdf6e3',
      ink: '#5c6a72',
      accent: '#35a77c',
      border: '#d8cfb8',
      jade: '#8da101',
      amber: '#dfa000',
      rose: '#f85552',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#35a77c',
      '--lumir-heading-c2': '#8da101',
      '--lumir-heading-c3': '#dfa000',
      '--lumir-heading-c4': '#df69ba',
      '--lumir-heading-c5': '#f85552',
    },
  },
  {
    id: 'tokyo-night',
    zhName: 'Tokyo Night',
    enName: 'Tokyo Night',
    zhDesc: '东京霓虹夜色，深靛蓝底与电光矢车菊蓝',
    enDesc: 'Clean Tokyo night indigo paired with luminous periwinkle accents',
    category: 'vscode',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#16161e',
      paper: '#1a1b26',
      surface: '#24283b',
      ink: '#c0caf5',
      accent: '#7aa2f7',
      border: '#323854',
      jade: '#73daca',
      amber: '#e0af68',
      rose: '#f7768e',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#7aa2f7',
      '--lumir-heading-c2': '#73daca',
      '--lumir-heading-c3': '#e0af68',
      '--lumir-heading-c4': '#bb9af7',
      '--lumir-heading-c5': '#f7768e',
      '--lumir-code-bg': '#15161e',
      '--lumir-code-fg': '#c0caf5',
    },
  },
  {
    id: 'catppuccin-mocha',
    zhName: 'Catppuccin Mocha',
    enName: 'Catppuccin Mocha',
    zhDesc: '柔和粉彩暗夜摩卡，薰衣草紫与丝滑低对比度',
    enDesc: 'Soothing pastel dark mocha with lavender accents',
    category: 'vscode',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#181825',
      paper: '#1e1e2e',
      surface: '#262639',
      ink: '#cdd6f4',
      accent: '#b4befe',
      border: '#3b3d54',
      jade: '#a6e3a1',
      amber: '#fab387',
      rose: '#f38ba8',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#b4befe',
      '--lumir-heading-c2': '#a6e3a1',
      '--lumir-heading-c3': '#f9e2af',
      '--lumir-heading-c4': '#cba6f7',
      '--lumir-heading-c5': '#f38ba8',
      '--lumir-code-bg': '#11111b',
      '--lumir-code-fg': '#cdd6f4',
    },
  },
  {
    id: 'catppuccin-latte',
    zhName: 'Catppuccin Latte',
    enName: 'Catppuccin Latte',
    zhDesc: '柔和粉彩日间拿铁，清澈宝石蓝与轻雾灰白',
    enDesc: 'Soothing pastel light latte with sapphire accents',
    category: 'vscode',
    colorScheme: 'light',
    surfaceStyle: 'solid',
    palette: {
      shell: '#e6e9ef',
      paper: '#eff1f5',
      surface: '#ffffff',
      ink: '#4c4f69',
      accent: '#1e66f5',
      border: '#ccd0da',
      jade: '#40a02b',
      amber: '#df8e1d',
      rose: '#d20f39',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#1e66f5',
      '--lumir-heading-c2': '#40a02b',
      '--lumir-heading-c3': '#df8e1d',
      '--lumir-heading-c4': '#8839ef',
      '--lumir-heading-c5': '#d20f39',
    },
  },
  {
    id: 'nord',
    zhName: 'Nord',
    enName: 'Nord',
    zhDesc: '北欧极地冰川蓝灰，纯净克制的冷调暗色',
    enDesc: 'Arctic north-bluish dark palette inspired by polar frost',
    category: 'vscode',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#242933',
      paper: '#2e3440',
      surface: '#3b4252',
      ink: '#eceff4',
      accent: '#88c0d0',
      border: '#4c566a',
      jade: '#a3be8c',
      amber: '#ebcb8b',
      rose: '#bf616a',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#88c0d0',
      '--lumir-heading-c2': '#a3be8c',
      '--lumir-heading-c3': '#ebcb8b',
      '--lumir-heading-c4': '#b48ead',
      '--lumir-heading-c5': '#bf616a',
      '--lumir-code-bg': '#242933',
      '--lumir-code-fg': '#eceff4',
    },
  },
  {
    id: 'gruvbox-dark',
    zhName: 'Gruvbox Dark',
    enName: 'Gruvbox Dark',
    zhDesc: '复古暖调暗黑，炭褐底色与琥珀暖金强调',
    enDesc: 'Retro groove dark theme with warm charcoal and golden accents',
    category: 'vscode',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#1d2021',
      paper: '#282828',
      surface: '#32302f',
      ink: '#ebdbb2',
      accent: '#fabd2f',
      border: '#504945',
      jade: '#b8bb26',
      amber: '#fe8019',
      rose: '#fb4934',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#fabd2f',
      '--lumir-heading-c2': '#b8bb26',
      '--lumir-heading-c3': '#fe8019',
      '--lumir-heading-c4': '#d3869b',
      '--lumir-heading-c5': '#fb4934',
      '--lumir-code-bg': '#1d2021',
      '--lumir-code-fg': '#ebdbb2',
    },
  },
  {
    id: 'one-dark-pro',
    zhName: 'One Dark Pro',
    enName: 'One Dark Pro',
    zhDesc: 'VS Code 人气经典暗色，中性石板灰与标志性天蓝',
    enDesc: 'Iconic balanced slate dark theme with signature sky blue',
    category: 'vscode',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#21252b',
      paper: '#282c34',
      surface: '#303642',
      ink: '#dcdfe4',
      accent: '#61afef',
      border: '#3e4451',
      jade: '#98c379',
      amber: '#e5c07b',
      rose: '#e06c75',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#61afef',
      '--lumir-heading-c2': '#98c379',
      '--lumir-heading-c3': '#e5c07b',
      '--lumir-heading-c4': '#c678dd',
      '--lumir-heading-c5': '#e06c75',
      '--lumir-code-bg': '#1e2228',
      '--lumir-code-fg': '#dcdfe4',
    },
  },
  {
    id: 'rose-pine',
    zhName: 'Rosé Pine',
    enName: 'Rosé Pine',
    zhDesc: '自然松木与玫瑰暮色，优雅紫调暗色氛围',
    enDesc: 'All natural pine, faux fur and Soho twilight vibes',
    category: 'vscode',
    colorScheme: 'dark',
    surfaceStyle: 'solid',
    palette: {
      shell: '#15131f',
      paper: '#191724',
      surface: '#232034',
      ink: '#e0def4',
      accent: '#c4a7e7',
      border: '#393552',
      jade: '#9ccfd8',
      amber: '#f6c177',
      rose: '#eb6f92',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#c4a7e7',
      '--lumir-heading-c2': '#9ccfd8',
      '--lumir-heading-c3': '#f6c177',
      '--lumir-heading-c4': '#ebbcba',
      '--lumir-heading-c5': '#eb6f92',
      '--lumir-code-bg': '#14121d',
      '--lumir-code-fg': '#e0def4',
    },
  },
  {
    id: 'solarized-light',
    zhName: 'Solarized Light',
    enName: 'Solarized Light',
    zhDesc: '经典光学精密浅色，低眩光暖米与稳健钴蓝',
    enDesc: 'Precision-engineered warm daylight theme with balanced contrast',
    category: 'vscode',
    colorScheme: 'light',
    surfaceStyle: 'solid',
    palette: {
      shell: '#e4decb',
      paper: '#fdf6e3',
      surface: '#fffdf5',
      ink: '#395057',
      accent: '#268bd2',
      border: '#dcd5be',
      jade: '#2aa198',
      amber: '#b58900',
      rose: '#dc322f',
    },
    exactOverrides: {
      '--lumir-heading-c1': '#268bd2',
      '--lumir-heading-c2': '#2aa198',
      '--lumir-heading-c3': '#b58900',
      '--lumir-heading-c4': '#6c71c4',
      '--lumir-heading-c5': '#dc322f',
    },
  },
];

export const BUILTIN_THEME_MAP: ReadonlyMap<BuiltinThemeId, BuiltinThemeDefinition> = new Map(
  BUILTIN_THEMES.map((item) => [item.id, item]),
);

export const BUILTIN_THEME_IDS: readonly BuiltinThemeId[] = BUILTIN_THEMES.map((t) => t.id);

export function isBuiltinThemeId(value: unknown): value is BuiltinThemeId {
  return typeof value === 'string' && BUILTIN_THEME_MAP.has(value as BuiltinThemeId);
}

export function isCustomThemeMode(value: unknown): value is `custom:${string}` {
  return typeof value === 'string' && value.startsWith('custom:') && value.length > 7;
}

export function customThemeIdFromMode(mode: ThemeMode | string | undefined): string | null {
  if (!isCustomThemeMode(mode)) return null;
  return mode.slice(7);
}

export function customThemeModeOf(id: string): `custom:${string}` {
  return `custom:${id}`;
}

export function isValidThemeMode(value: unknown): value is ThemeMode {
  if (value === 'system') return true;
  if (isBuiltinThemeId(value)) return true;
  if (isCustomThemeMode(value)) {
    const id = value.slice(7).trim();
    return id.length > 0 && id.length <= 80;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 全套 CSS Token 推导引擎
// ---------------------------------------------------------------------------

/** 所有由主题引擎接管的 CSS 变量名（切主题前完整清理，避免残影）。 */
export const MANAGED_THEME_CSS_VARS: readonly string[] = [
  '--color-paper',
  '--color-paper-deep',
  '--color-sunken',
  '--color-surface',
  '--color-stage',
  '--color-shell',
  '--color-line',
  '--color-line-soft',
  '--color-line-strong',
  '--color-ink-950',
  '--color-ink-900',
  '--color-ink-800',
  '--color-ink-700',
  '--color-ink-600',
  '--color-ink-500',
  '--color-ink-400',
  '--color-ink-300',
  '--color-ink-200',
  '--color-ink-100',
  '--color-accent-700',
  '--color-accent-600',
  '--color-accent-500',
  '--color-accent-400',
  '--color-accent-200',
  '--color-accent-100',
  '--color-accent-50',
  '--color-jade-700',
  '--color-jade-600',
  '--color-jade-500',
  '--color-jade-400',
  '--color-jade-300',
  '--color-jade-200',
  '--color-jade-100',
  '--color-jade-50',
  '--color-amber-950',
  '--color-amber-900',
  '--color-amber-800',
  '--color-amber-700',
  '--color-amber-600',
  '--color-amber-500',
  '--color-amber-400',
  '--color-amber-300',
  '--color-amber-200',
  '--color-amber-100',
  '--color-amber-50',
  '--color-rose-950',
  '--color-rose-900',
  '--color-rose-800',
  '--color-rose-700',
  '--color-rose-600',
  '--color-rose-500',
  '--color-rose-300',
  '--color-rose-200',
  '--color-rose-100',
  '--color-rose-50',
  '--lumir-heading-c1',
  '--lumir-heading-c2',
  '--lumir-heading-c3',
  '--lumir-heading-c4',
  '--lumir-heading-c5',
  '--lumir-code-bg',
  '--lumir-code-fg',
  '--lumir-primary-btn-bg',
  '--lumir-primary-btn-hover',
  '--lumir-primary-btn-fg',
  '--shadow-hairline',
  '--shadow-card',
  '--shadow-float',
  '--shadow-sheet',
  '--shadow-dialog',
  '--shadow-popover',
  '--shadow-workspace',
  '--lumir-glass-backdrop',
  '--lumir-glass-blur',
  '--lumir-glass-sat',
  '--lumir-glass-rim',
  '--lumir-glass-panel-bg',
  '--lumir-glass-elevated-bg',
];

const ALLOWED_CUSTOM_VAR_PREFIXES = ['--color-', '--lumir-', '--shadow-'] as const;

export function sanitizeCustomCssVars(
  raw: unknown,
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 64) break;
    if (typeof v !== 'string') continue;
    const key = k.trim();
    const val = v.trim();
    if (!key || !val || val.length > 320) continue;
    if (!ALLOWED_CUSTOM_VAR_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    if (!/^--[a-z0-9-]+$/i.test(key)) continue;
    // 防止注入 CSS 分号 / url()
    if (/[;{}]|url\s*\(/i.test(val)) continue;
    out[key] = val;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function buildAutoGlassBackdrop(
  shell: string,
  accent: string,
  jade: string,
  colorScheme: ThemeColorScheme,
): string {
  const isDark = colorScheme === 'dark';
  const a1 = isDark ? 0.22 : 0.34;
  const a2 = isDark ? 0.16 : 0.28;
  const baseA = isDark ? mixHex(shell, '#000000', 0.25) : mixHex(shell, '#ffffff', 0.22);
  const baseB = isDark ? mixHex(shell, accent, 0.12) : mixHex(shell, accent, 0.08);
  const baseC = isDark ? mixHex(shell, jade, 0.1) : mixHex(shell, jade, 0.08);
  return `radial-gradient(ellipse 78% 68% at 12% 10%, ${hexToRgbaCss(accent, a1)}, transparent 58%), radial-gradient(ellipse 68% 62% at 88% 18%, ${hexToRgbaCss(jade, a2)}, transparent 56%), linear-gradient(140deg, ${baseA} 0%, ${baseB} 52%, ${baseC} 100%)`;
}

/** 从核心种子色板推导全套 50+ CSS 变量。 */
export function compilePaletteToCssVars(
  palette: ThemePaletteSeed,
  colorScheme: ThemeColorScheme,
  surfaceStyle: ThemeSurfaceStyle,
  exactOverrides?: Record<string, string>,
): Record<string, string> {
  const isDark = colorScheme === 'dark';
  const shell = normalizeHexColor(palette.shell, isDark ? '#0a0d12' : '#f3f2ef');
  const paper = normalizeHexColor(palette.paper, isDark ? '#12151a' : '#fbfaf8');
  const surface = normalizeHexColor(palette.surface, isDark ? '#1c2129' : '#ffffff');
  const ink = normalizeHexColor(palette.ink, isDark ? '#e6ebf2' : '#1f2328');
  const accent = normalizeHexColor(palette.accent, isDark ? '#38bdf8' : '#0284c7');
  const border = palette.border
    ? normalizeHexColor(palette.border, mixHex(paper, ink, isDark ? 0.16 : 0.12))
    : mixHex(paper, ink, isDark ? 0.16 : 0.12);
  const jade = normalizeHexColor(palette.jade, isDark ? '#34d399' : '#10b981');
  const amber = normalizeHexColor(palette.amber, isDark ? '#fbbf24' : '#f59e0b');
  const rose = normalizeHexColor(palette.rose, isDark ? '#fb7185' : '#f43f5e');

  const extreme = isDark ? '#ffffff' : '#000000';
  const deepBg = isDark ? mixHex(paper, surface, 0.45) : mixHex(paper, border, 0.38);
  const sunkenBg = isDark ? mixHex(paper, shell, 0.65) : mixHex(paper, shell, 0.55);
  const stageBg = isDark ? mixHex(shell, '#000000', 0.15) : mixHex(shell, border, 0.5);

  const lineSoft = mixHex(paper, border, 0.62);
  const lineStrong = mixHex(border, ink, isDark ? 0.18 : 0.14);

  // 10 档墨色阶：由主文字 ink 向纸面 paper 渐变，保证深浅色都有稳定可读层次
  const ink950 = mixHex(ink, extreme, isDark ? 0.35 : 0.25);
  const ink900 = ink;
  const ink800 = mixHex(ink, paper, 0.09);
  const ink700 = mixHex(ink, paper, 0.18);
  const ink600 = mixHex(ink, paper, 0.28);
  const ink500 = mixHex(ink, paper, 0.38);
  const ink400 = mixHex(ink, paper, 0.46);
  const ink300 = mixHex(ink, paper, 0.64);
  const ink200 = mixHex(ink, paper, 0.78);
  const ink100 = mixHex(ink, paper, 0.88);

  // 强调色阶
  const accent700 = isDark ? mixHex(accent, '#ffffff', 0.32) : mixHex(accent, '#000000', 0.28);
  const accent600 = isDark ? accent : mixHex(accent, '#000000', 0.12);
  const accent500 = isDark ? mixHex(accent, '#000000', 0.1) : accent;
  const accent400 = isDark ? mixHex(accent, '#ffffff', 0.15) : mixHex(accent, '#ffffff', 0.28);
  const accent200 = isDark ? mixHex(paper, accent, 0.35) : mixHex(surface, accent, 0.28);
  const accent100 = isDark ? mixHex(paper, accent, 0.24) : mixHex(surface, accent, 0.16);
  const accent50 = isDark ? mixHex(paper, accent, 0.14) : mixHex(surface, accent, 0.08);

  // 语义色阶（玉绿 / 琥珀 / 玫瑰）
  const jade700 = isDark ? mixHex(jade, '#ffffff', 0.28) : mixHex(jade, '#000000', 0.3);
  const jade600 = isDark ? jade : mixHex(jade, '#000000', 0.14);
  const jade500 = isDark ? mixHex(jade, '#000000', 0.12) : jade;
  const jade400 = mixHex(jade, '#ffffff', 0.22);
  const jade300 = mixHex(jade, '#ffffff', 0.42);
  const jade200 = isDark ? mixHex(paper, jade, 0.34) : mixHex(surface, jade, 0.32);
  const jade100 = isDark ? mixHex(paper, jade, 0.24) : mixHex(surface, jade, 0.18);
  const jade50 = isDark ? mixHex(paper, jade, 0.14) : mixHex(surface, jade, 0.09);

  const amber950 = isDark ? mixHex(amber, '#ffffff', 0.72) : mixHex(amber, '#000000', 0.52);
  const amber900 = isDark ? mixHex(amber, '#ffffff', 0.54) : mixHex(amber, '#000000', 0.42);
  const amber800 = isDark ? mixHex(amber, '#ffffff', 0.35) : mixHex(amber, '#000000', 0.34);
  const amber700 = isDark ? mixHex(amber, '#ffffff', 0.18) : mixHex(amber, '#000000', 0.22);
  const amber600 = isDark ? amber : mixHex(amber, '#000000', 0.12);
  const amber500 = amber;
  const amber400 = mixHex(amber, '#ffffff', 0.2);
  const amber300 = isDark ? mixHex(paper, amber, 0.42) : mixHex(surface, amber, 0.46);
  const amber200 = isDark ? mixHex(paper, amber, 0.32) : mixHex(surface, amber, 0.32);
  const amber100 = isDark ? mixHex(paper, amber, 0.22) : mixHex(surface, amber, 0.2);
  const amber50 = isDark ? mixHex(paper, amber, 0.13) : mixHex(surface, amber, 0.1);

  const rose950 = isDark ? mixHex(rose, '#ffffff', 0.76) : mixHex(rose, '#000000', 0.52);
  const rose900 = isDark ? mixHex(rose, '#ffffff', 0.6) : mixHex(rose, '#000000', 0.42);
  const rose800 = isDark ? mixHex(rose, '#ffffff', 0.42) : mixHex(rose, '#000000', 0.32);
  const rose700 = isDark ? mixHex(rose, '#ffffff', 0.24) : mixHex(rose, '#000000', 0.22);
  const rose600 = isDark ? rose : mixHex(rose, '#000000', 0.12);
  const rose500 = rose;
  const rose300 = isDark ? mixHex(paper, rose, 0.42) : mixHex(surface, rose, 0.44);
  const rose200 = isDark ? mixHex(paper, rose, 0.32) : mixHex(surface, rose, 0.3);
  const rose100 = isDark ? mixHex(paper, rose, 0.22) : mixHex(surface, rose, 0.16);
  const rose50 = isDark ? mixHex(paper, rose, 0.13) : mixHex(surface, rose, 0.08);

  const primaryBtnBg = isDark ? accent600 : ink900;
  const primaryBtnHover = isDark ? accent700 : ink800;
  const primaryBtnFg = isDark ? contrastForegroundFor(accent600) : '#ffffff';

  const codeBg = isDark ? mixHex(shell, '#000000', 0.18) : '#181c23';
  const codeFg = isDark ? ink900 : '#f3f6fb';

  const vars: Record<string, string> = {
    '--color-paper': paper,
    '--color-paper-deep': deepBg,
    '--color-sunken': sunkenBg,
    '--color-surface': surface,
    '--color-stage': stageBg,
    '--color-shell': shell,
    '--color-line': border,
    '--color-line-soft': lineSoft,
    '--color-line-strong': lineStrong,
    '--color-ink-950': ink950,
    '--color-ink-900': ink900,
    '--color-ink-800': ink800,
    '--color-ink-700': ink700,
    '--color-ink-600': ink600,
    '--color-ink-500': ink500,
    '--color-ink-400': ink400,
    '--color-ink-300': ink300,
    '--color-ink-200': ink200,
    '--color-ink-100': ink100,
    '--color-accent-700': accent700,
    '--color-accent-600': accent600,
    '--color-accent-500': accent500,
    '--color-accent-400': accent400,
    '--color-accent-200': accent200,
    '--color-accent-100': accent100,
    '--color-accent-50': accent50,
    '--color-jade-700': jade700,
    '--color-jade-600': jade600,
    '--color-jade-500': jade500,
    '--color-jade-400': jade400,
    '--color-jade-300': jade300,
    '--color-jade-200': jade200,
    '--color-jade-100': jade100,
    '--color-jade-50': jade50,
    '--color-amber-950': amber950,
    '--color-amber-900': amber900,
    '--color-amber-800': amber800,
    '--color-amber-700': amber700,
    '--color-amber-600': amber600,
    '--color-amber-500': amber500,
    '--color-amber-400': amber400,
    '--color-amber-300': amber300,
    '--color-amber-200': amber200,
    '--color-amber-100': amber100,
    '--color-amber-50': amber50,
    '--color-rose-950': rose950,
    '--color-rose-900': rose900,
    '--color-rose-800': rose800,
    '--color-rose-700': rose700,
    '--color-rose-600': rose600,
    '--color-rose-500': rose500,
    '--color-rose-300': rose300,
    '--color-rose-200': rose200,
    '--color-rose-100': rose100,
    '--color-rose-50': rose50,
    '--lumir-heading-c1': accent600,
    '--lumir-heading-c2': jade600,
    '--lumir-heading-c3': amber600,
    '--lumir-heading-c4': isDark ? '#a78bfa' : '#6d28d9',
    '--lumir-heading-c5': rose600,
    '--lumir-code-bg': codeBg,
    '--lumir-code-fg': codeFg,
    '--lumir-primary-btn-bg': primaryBtnBg,
    '--lumir-primary-btn-hover': primaryBtnHover,
    '--lumir-primary-btn-fg': primaryBtnFg,
    '--shadow-hairline': isDark
      ? '0 1px 2px rgb(0 0 0 / 0.35), 0 0 0 0.5px rgb(255 255 255 / 0.04)'
      : '0 1px 2px rgb(31 35 40 / 0.045), 0 0 0 0.5px rgb(31 35 40 / 0.03)',
    '--shadow-card': isDark
      ? '0 2px 6px rgb(0 0 0 / 0.38), 0 8px 20px -8px rgb(0 0 0 / 0.55)'
      : '0 1px 2px rgb(31 35 40 / 0.05), 0 6px 16px -8px rgb(31 35 40 / 0.11)',
    '--shadow-float': isDark
      ? '0 16px 40px -8px rgb(0 0 0 / 0.65), 0 0 0 1px rgb(255 255 255 / 0.07)'
      : '0 12px 32px -8px rgb(20 23 27 / 0.22), 0 2px 8px -2px rgb(20 23 27 / 0.1)',
    '--shadow-sheet': isDark
      ? '0 -14px 44px -10px rgb(0 0 0 / 0.58)'
      : '0 -14px 44px -10px rgb(20 23 27 / 0.22)',
    '--shadow-dialog': isDark
      ? '0 24px 64px -12px rgb(0 0 0 / 0.72), 0 0 0 1px rgb(255 255 255 / 0.08)'
      : '0 20px 56px -12px rgb(20 23 27 / 0.24), 0 4px 16px -4px rgb(20 23 27 / 0.1), 0 0 0 1px rgb(31 35 40 / 0.06)',
    '--shadow-popover': isDark
      ? '0 12px 32px -8px rgb(0 0 0 / 0.62), 0 0 0 1px rgb(255 255 255 / 0.07)'
      : '0 10px 28px -10px rgb(20 23 27 / 0.18), 0 2px 8px -2px rgb(20 23 27 / 0.08), 0 0 0 1px rgb(31 35 40 / 0.06)',
    '--shadow-workspace': isDark
      ? '0 0 0 1px rgb(255 255 255 / 0.04), 0 14px 36px -14px rgb(0 0 0 / 0.68)'
      : '0 1px 2px rgb(31 35 40 / 0.05), 0 10px 28px -16px rgb(31 35 40 / 0.14)',
  };

  // 液态玻璃材质：把表面层转为通透折射玻璃态 + 流光背景 + 高光边缘
  if (surfaceStyle === 'glass') {
    vars['--color-shell'] = 'transparent';
    vars['--color-paper'] = hexToRgbaCss(paper, isDark ? 0.62 : 0.58);
    vars['--color-paper-deep'] = hexToRgbaCss(deepBg, isDark ? 0.5 : 0.44);
    vars['--color-sunken'] = hexToRgbaCss(sunkenBg, isDark ? 0.46 : 0.42);
    vars['--color-surface'] = hexToRgbaCss(surface, isDark ? 0.72 : 0.74);
    vars['--color-stage'] = hexToRgbaCss(stageBg, isDark ? 0.52 : 0.48);
    vars['--color-line'] = isDark ? 'rgb(255 255 255 / 0.15)' : 'rgb(255 255 255 / 0.72)';
    vars['--color-line-soft'] = isDark ? 'rgb(255 255 255 / 0.09)' : 'rgb(15 23 42 / 0.08)';
    vars['--color-line-strong'] = isDark ? 'rgb(255 255 255 / 0.24)' : 'rgb(15 23 42 / 0.14)';
    vars['--lumir-glass-backdrop'] =
      palette.glassBackdrop?.trim() || buildAutoGlassBackdrop(shell, accent, jade, colorScheme);
    vars['--lumir-glass-blur'] = isDark ? '24px' : '22px';
    vars['--lumir-glass-sat'] = isDark ? '175%' : '185%';
    vars['--lumir-glass-rim'] = isDark
      ? 'inset 0 1px 0 rgb(255 255 255 / 0.15), inset 0 -1px 0 rgb(0 0 0 / 0.2)'
      : 'inset 0 1px 0 rgb(255 255 255 / 0.85), inset 0 -1px 0 rgb(15 23 42 / 0.04)';
    vars['--lumir-glass-panel-bg'] = hexToRgbaCss(surface, isDark ? 0.68 : 0.66);
    vars['--lumir-glass-elevated-bg'] = hexToRgbaCss(surface, isDark ? 0.84 : 0.86);
    vars['--shadow-card'] = isDark
      ? 'inset 0 1px 0 rgb(255 255 255 / 0.14), 0 8px 28px -10px rgb(0 0 0 / 0.55)'
      : 'inset 0 1px 0 rgb(255 255 255 / 0.85), 0 8px 24px -10px rgb(15 23 42 / 0.14)';
    vars['--shadow-dialog'] = isDark
      ? 'inset 0 1px 0 rgb(255 255 255 / 0.18), 0 28px 72px -14px rgb(0 0 0 / 0.72), 0 0 0 1px rgb(255 255 255 / 0.12)'
      : 'inset 0 1px 0 rgb(255 255 255 / 0.92), 0 24px 64px -14px rgb(15 23 42 / 0.22), 0 0 0 1px rgb(255 255 255 / 0.72)';
    vars['--shadow-popover'] = isDark
      ? 'inset 0 1px 0 rgb(255 255 255 / 0.16), 0 16px 40px -10px rgb(0 0 0 / 0.64), 0 0 0 1px rgb(255 255 255 / 0.12)'
      : 'inset 0 1px 0 rgb(255 255 255 / 0.9), 0 14px 36px -10px rgb(15 23 42 / 0.18), 0 0 0 1px rgb(255 255 255 / 0.72)';
  }

  if (exactOverrides) {
    Object.assign(vars, exactOverrides);
  }
  if (palette.customCssVars) {
    const safe = sanitizeCustomCssVars(palette.customCssVars);
    if (safe) Object.assign(vars, safe);
  }

  return vars;
}

// ---------------------------------------------------------------------------
// 主题解析与 DOM 注入
// ---------------------------------------------------------------------------

/** 解析任意 `ThemeMode`（含 `system` 与 `custom:<id>`）为完整可渲染的 `CompiledTheme`。 */
export function resolveTheme(
  themeMode: ThemeMode | string | undefined,
  customThemes: readonly CustomThemeDefinition[] | undefined,
  systemDark: boolean,
): CompiledTheme {
  const mode: ThemeMode = isValidThemeMode(themeMode) ? themeMode : 'light';

  if (mode === 'system') {
    const target = BUILTIN_THEME_MAP.get(systemDark ? 'dark' : 'light')!;
    return compileBuiltinTheme(target, 'system');
  }

  if (isCustomThemeMode(mode)) {
    const customId = mode.slice(7);
    const hit = (customThemes ?? []).find((t) => t.id === customId);
    if (hit) {
      return compileCustomTheme(hit);
    }
    // 找不到对应自定义主题时安全回落默认浅色
    return compileBuiltinTheme(BUILTIN_THEME_MAP.get('light')!, 'light');
  }

  const builtin = BUILTIN_THEME_MAP.get(mode as BuiltinThemeId) ?? BUILTIN_THEME_MAP.get('light')!;
  return compileBuiltinTheme(builtin, builtin.id);
}

function compileBuiltinTheme(def: BuiltinThemeDefinition, mode: ThemeMode): CompiledTheme {
  const cssVars = compilePaletteToCssVars(
    def.palette,
    def.colorScheme,
    def.surfaceStyle,
    def.exactOverrides,
  );
  const chromeColor = normalizeHexColor(
    def.surfaceStyle === 'glass' ? def.palette.shell : def.palette.paper,
    def.colorScheme === 'dark' ? '#12151a' : '#fbfaf8',
  );
  return {
    id: def.id,
    mode,
    name: def.zhName,
    colorScheme: def.colorScheme,
    surfaceStyle: def.surfaceStyle,
    chromeColor,
    swatches: [
      normalizeHexColor(def.palette.paper),
      normalizeHexColor(def.palette.surface),
      normalizeHexColor(def.palette.accent),
    ],
    cssVars,
    isCustom: false,
  };
}

export function compileCustomTheme(def: CustomThemeDefinition): CompiledTheme {
  const cssVars = compilePaletteToCssVars(def.palette, def.colorScheme, def.surfaceStyle);
  const chromeColor = normalizeHexColor(
    def.surfaceStyle === 'glass' ? def.palette.shell : def.palette.paper,
    def.colorScheme === 'dark' ? '#12151a' : '#fbfaf8',
  );
  return {
    id: customThemeModeOf(def.id),
    mode: customThemeModeOf(def.id),
    name: def.name,
    colorScheme: def.colorScheme,
    surfaceStyle: def.surfaceStyle,
    chromeColor,
    swatches: [
      normalizeHexColor(def.palette.paper),
      normalizeHexColor(def.palette.surface),
      normalizeHexColor(def.palette.accent),
    ],
    cssVars,
    isCustom: true,
  };
}

/** 将主题原子化应用到文档根节点（`document.documentElement`），返回解析结果。 */
export function applyThemeToRoot(
  root: ThemeStyleTarget,
  themeMode: ThemeMode | string | undefined,
  customThemes: readonly CustomThemeDefinition[] | undefined,
  systemDark: boolean,
): CompiledTheme {
  const compiled = resolveTheme(themeMode, customThemes, systemDark);

  // 先清理全部受管变量，确保任意两个主题切换时无残留 token
  for (const key of MANAGED_THEME_CSS_VARS) {
    root.style.removeProperty(key);
  }
  for (const [key, value] of Object.entries(compiled.cssVars)) {
    root.style.setProperty(key, value);
  }

  root.dataset.theme = compiled.id;
  root.dataset.colorScheme = compiled.colorScheme;
  root.dataset.surfaceStyle = compiled.surfaceStyle;
  root.style.colorScheme = compiled.colorScheme;

  return compiled;
}

/** 判断当前主题是否为深色极性（兼容 system / 全部 VS Code 深色 / 自定义深色主题）。 */
export function isDarkThemeMode(
  themeMode: ThemeMode | string | undefined,
  customThemes?: readonly CustomThemeDefinition[],
  systemDark?: boolean,
): boolean {
  const sysDark =
    systemDark ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false);
  return resolveTheme(themeMode, customThemes, sysDark).colorScheme === 'dark';
}

/** 列出下拉栏全部可选主题（含跟随系统 + 内置分组 + 用户自定义主题）。 */
export function listThemeOptions(
  customThemes?: readonly CustomThemeDefinition[],
): ThemeOptionItem[] {
  const systemOption: ThemeOptionItem = {
    mode: 'system',
    id: 'system',
    category: 'classic',
    zhName: '跟随系统',
    enName: 'Follow System',
    zhDesc: '自动匹配操作系统的浅色 / 深色外观',
    enDesc: 'Automatically match OS light or dark appearance',
    colorScheme: 'light',
    surfaceStyle: 'solid',
    swatches: ['#fbfaf8', '#12151a', '#0284c7'],
    isCustom: false,
  };

  const builtinOptions: ThemeOptionItem[] = BUILTIN_THEMES.map((t) => ({
    mode: t.id,
    id: t.id,
    category: t.category,
    zhName: t.zhName,
    enName: t.enName,
    zhDesc: t.zhDesc,
    enDesc: t.enDesc,
    colorScheme: t.colorScheme,
    surfaceStyle: t.surfaceStyle,
    swatches: [
      normalizeHexColor(t.palette.paper),
      normalizeHexColor(t.palette.surface),
      normalizeHexColor(t.palette.accent),
    ],
    isCustom: false,
  }));

  const customOptions: ThemeOptionItem[] = (customThemes ?? []).map((ct) => ({
    mode: customThemeModeOf(ct.id),
    id: ct.id,
    category: 'custom',
    zhName: ct.name,
    enName: ct.name,
    zhDesc:
      ct.description ||
      `${ct.colorScheme === 'dark' ? '深色' : '浅色'} · ${ct.surfaceStyle === 'glass' ? '液态玻璃' : '纸面'}`,
    enDesc:
      ct.description ||
      `${ct.colorScheme === 'dark' ? 'Dark' : 'Light'} · ${ct.surfaceStyle === 'glass' ? 'Liquid Glass' : 'Solid'}`,
    colorScheme: ct.colorScheme,
    surfaceStyle: ct.surfaceStyle,
    swatches: [
      normalizeHexColor(ct.palette.paper),
      normalizeHexColor(ct.palette.surface),
      normalizeHexColor(ct.palette.accent),
    ],
    isCustom: true,
    customTheme: ct,
  }));

  return [systemOption, ...builtinOptions, ...customOptions];
}

export function getThemeDisplayName(
  themeMode: ThemeMode | string | undefined,
  customThemes: readonly CustomThemeDefinition[] | undefined,
  lang: 'zh' | 'en' = 'zh',
): string {
  if (themeMode === 'system') return lang === 'en' ? 'Follow System' : '跟随系统';
  if (isCustomThemeMode(themeMode)) {
    const id = themeMode.slice(7);
    const hit = (customThemes ?? []).find((t) => t.id === id);
    if (hit) return hit.name;
  }
  const builtin = BUILTIN_THEME_MAP.get((themeMode ?? 'light') as BuiltinThemeId);
  if (builtin) return lang === 'en' ? builtin.enName : builtin.zhName;
  return lang === 'en' ? 'Light Paper' : '浅色档案纸';
}

// ---------------------------------------------------------------------------
// 持久化规范化（供 migrate.ts 调用，宽松修复老数据与跨端快照）
// ---------------------------------------------------------------------------

export function normalizeCustomThemeDefinition(
  raw: unknown,
  fallbackNow = Date.now(),
): CustomThemeDefinition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim().slice(0, 64) : '';
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 60) : '';
  if (!id || !name) return null;

  const colorScheme: ThemeColorScheme = r.colorScheme === 'dark' ? 'dark' : 'light';
  const surfaceStyle: ThemeSurfaceStyle = r.surfaceStyle === 'glass' ? 'glass' : 'solid';
  const isDark = colorScheme === 'dark';

  const rawPalette =
    r.palette && typeof r.palette === 'object' && !Array.isArray(r.palette)
      ? (r.palette as Record<string, unknown>)
      : {};

  const palette: ThemePaletteSeed = {
    shell: normalizeHexColor(rawPalette.shell, isDark ? '#0a0d12' : '#f3f2ef'),
    paper: normalizeHexColor(rawPalette.paper, isDark ? '#12151a' : '#fbfaf8'),
    surface: normalizeHexColor(rawPalette.surface, isDark ? '#1c2129' : '#ffffff'),
    ink: normalizeHexColor(rawPalette.ink, isDark ? '#e6ebf2' : '#1f2328'),
    accent: normalizeHexColor(rawPalette.accent, isDark ? '#38bdf8' : '#0284c7'),
    ...(isValidHexColor(rawPalette.border)
      ? { border: normalizeHexColor(rawPalette.border) }
      : {}),
    ...(isValidHexColor(rawPalette.jade) ? { jade: normalizeHexColor(rawPalette.jade) } : {}),
    ...(isValidHexColor(rawPalette.amber) ? { amber: normalizeHexColor(rawPalette.amber) } : {}),
    ...(isValidHexColor(rawPalette.rose) ? { rose: normalizeHexColor(rawPalette.rose) } : {}),
    ...(typeof rawPalette.glassBackdrop === 'string' &&
    rawPalette.glassBackdrop.trim() &&
    rawPalette.glassBackdrop.length <= 600 &&
    !/[;{}]|url\s*\(/i.test(rawPalette.glassBackdrop)
      ? { glassBackdrop: rawPalette.glassBackdrop.trim() }
      : {}),
    ...(sanitizeCustomCssVars(rawPalette.customCssVars)
      ? { customCssVars: sanitizeCustomCssVars(rawPalette.customCssVars) }
      : {}),
  };

  const createdAt =
    typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) && r.createdAt > 0
      ? r.createdAt
      : fallbackNow;
  const updatedAt =
    typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) && r.updatedAt > 0
      ? r.updatedAt
      : createdAt;

  return {
    id,
    name,
    colorScheme,
    surfaceStyle,
    palette,
    ...(typeof r.description === 'string' && r.description.trim()
      ? { description: r.description.trim().slice(0, 120) }
      : {}),
    createdAt,
    updatedAt,
  };
}

export function normalizeCustomThemes(raw: unknown): CustomThemeDefinition[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: CustomThemeDefinition[] = [];
  for (const item of raw) {
    const norm = normalizeCustomThemeDefinition(item);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
    if (out.length >= 64) break;
  }
  return out.length > 0 ? out : undefined;
}

// ---------------------------------------------------------------------------
// 克隆预设 & 导入导出（同时支持 Lumir JSON 与 VS Code 主题 JSONC）
// ---------------------------------------------------------------------------

export function createCustomThemeId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `thm_${Date.now().toString(36)}_${rand}`;
}

/** 基于任意内置主题或自定义主题创建一份可编辑草稿。 */
export function cloneThemeAsCustomDraft(
  sourceMode: ThemeMode | BuiltinThemeId,
  customThemes?: readonly CustomThemeDefinition[],
  nameSuffix = '自定义',
): CustomThemeDefinition {
  const now = Date.now();
  if (isCustomThemeMode(sourceMode)) {
    const found = (customThemes ?? []).find((t) => t.id === sourceMode.slice(7));
    if (found) {
      return {
        ...found,
        id: createCustomThemeId(),
        name: `${found.name} (${nameSuffix})`.slice(0, 60),
        palette: { ...found.palette },
        createdAt: now,
        updatedAt: now,
      };
    }
  }
  const builtinId: BuiltinThemeId =
    sourceMode === 'system'
      ? 'light'
      : isBuiltinThemeId(sourceMode)
        ? sourceMode
        : 'everforest-dark';
  const builtin = BUILTIN_THEME_MAP.get(builtinId)!;
  return {
    id: createCustomThemeId(),
    name: `${builtin.zhName} ${nameSuffix}`.slice(0, 60),
    colorScheme: builtin.colorScheme,
    surfaceStyle: builtin.surfaceStyle,
    palette: { ...builtin.palette },
    description: builtin.zhDesc,
    createdAt: now,
    updatedAt: now,
  };
}

/** 将主题序列化为可分享的 Lumir Theme JSON。 */
export function exportThemeAsJson(
  theme: CustomThemeDefinition | BuiltinThemeDefinition,
): string {
  const name = 'zhName' in theme ? theme.zhName : theme.name;
  const description = 'zhDesc' in theme ? theme.zhDesc : theme.description;
  const payload = {
    lumirThemeVersion: 1,
    name,
    ...(description ? { description } : {}),
    colorScheme: theme.colorScheme,
    surfaceStyle: theme.surfaceStyle,
    palette: theme.palette,
  };
  return JSON.stringify(payload, null, 2);
}

/** 安全去除 JSONC 中的 `//`、`/* ... *\/` 注释与尾逗号（不破坏字符串内容）。 */
function stripJsoncCommentsAndTrailingCommas(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  // 去掉对象/数组闭合前的尾逗号
  return out.replace(/,\s*([}\]])/g, '$1');
}

function pickFirstValidHex(
  colors: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const k of keys) {
    const val = colors[k];
    if (isValidHexColor(val)) return normalizeHexColor(val);
  }
  return undefined;
}

/**
 * 解析并导入主题 JSON：
 * - 自动识别 **Lumir Theme JSON**（包含 `palette`）
 * - 自动识别 **VS Code Color Theme JSON / JSONC**（包含 `colors` 映射表，如 `editor.background` / `sideBar.background` / `editor.foreground`）
 */
export function parseImportedThemeJson(rawText: string): ThemeImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入或粘贴主题 JSON 内容' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsoncCommentsAndTrailingCommas(trimmed));
  } catch {
    return { ok: false, error: 'JSON 语法无法解析，请检查括号与引号格式' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '主题文件根节点必须是 JSON 对象' };
  }
  const obj = parsed as Record<string, unknown>;
  const now = Date.now();

  // 1. Lumir 原生格式
  if (obj.palette && typeof obj.palette === 'object' && !Array.isArray(obj.palette)) {
    const rawName =
      typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : '导入的自定义主题';
    const rawPalette = obj.palette as Record<string, unknown>;
    const inferredDark = isValidHexColor(rawPalette.paper)
      ? relativeLuminance(normalizeHexColor(rawPalette.paper)) < 0.32
      : false;
    const colorScheme: ThemeColorScheme =
      obj.colorScheme === 'dark' || obj.colorScheme === 'light'
        ? obj.colorScheme
        : inferredDark
          ? 'dark'
          : 'light';
    const norm = normalizeCustomThemeDefinition(
      {
        ...obj,
        id: createCustomThemeId(),
        name: rawName,
        colorScheme,
        createdAt: now,
        updatedAt: now,
      },
      now,
    );
    if (!norm) {
      return { ok: false, error: '主题色板字段不完整' };
    }
    return { ok: true, theme: norm, sourceFormat: 'lumir' };
  }

  // 2. VS Code Color Theme JSON 格式
  if (obj.colors && typeof obj.colors === 'object' && !Array.isArray(obj.colors)) {
    const colors = obj.colors as Record<string, unknown>;
    const paper = pickFirstValidHex(colors, [
      'editor.background',
      'panel.background',
      'sideBar.background',
    ]);
    if (!paper) {
      return { ok: false, error: '未在 VS Code 主题 colors 中找到 editor.background 颜色' };
    }
    const inferredDark =
      obj.type === 'dark' || obj.type === 'hcDark'
        ? true
        : obj.type === 'light' || obj.type === 'hcLight'
          ? false
          : relativeLuminance(paper) < 0.32;
    const colorScheme: ThemeColorScheme = inferredDark ? 'dark' : 'light';

    const shell =
      pickFirstValidHex(colors, [
        'activityBar.background',
        'sideBar.background',
        'titleBar.activeBackground',
      ]) ?? mixHex(paper, inferredDark ? '#000000' : '#000000', inferredDark ? 0.18 : 0.05);

    const surface =
      pickFirstValidHex(colors, [
        'editorWidget.background',
        'menu.background',
        'dropdown.background',
        'quickInput.background',
        'sideBar.background',
      ]) ?? mixHex(paper, inferredDark ? '#ffffff' : '#ffffff', inferredDark ? 0.06 : 0.55);

    const ink =
      pickFirstValidHex(colors, [
        'editor.foreground',
        'foreground',
        'sideBar.foreground',
      ]) ?? (inferredDark ? '#e6ebf2' : '#1f2328');

    const accent =
      pickFirstValidHex(colors, [
        'button.background',
        'focusBorder',
        'textLink.foreground',
        'activityBarBadge.background',
        'statusBar.background',
        'terminal.ansiBlue',
      ]) ?? (inferredDark ? '#38bdf8' : '#0284c7');

    const border = pickFirstValidHex(colors, [
      'panel.border',
      'sideBar.border',
      'editorGroup.border',
      'widget.border',
      'input.border',
    ]);

    const jade = pickFirstValidHex(colors, [
      'terminal.ansiGreen',
      'gitDecoration.addedResourceForeground',
      'editorGutter.addedBackground',
    ]);
    const amber = pickFirstValidHex(colors, [
      'terminal.ansiYellow',
      'editorWarning.foreground',
      'gitDecoration.modifiedResourceForeground',
    ]);
    const rose = pickFirstValidHex(colors, [
      'terminal.ansiRed',
      'errorForeground',
      'editorError.foreground',
    ]);

    const rawName =
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 60)
        : 'VS Code 导入主题';

    const theme: CustomThemeDefinition = {
      id: createCustomThemeId(),
      name: rawName,
      colorScheme,
      surfaceStyle: 'solid',
      palette: {
        shell,
        paper,
        surface,
        ink,
        accent,
        ...(border ? { border } : {}),
        ...(jade ? { jade } : {}),
        ...(amber ? { amber } : {}),
        ...(rose ? { rose } : {}),
      },
      description: 'Imported from VS Code theme JSON',
      createdAt: now,
      updatedAt: now,
    };
    return { ok: true, theme, sourceFormat: 'vscode' };
  }

  return {
    ok: false,
    error: '未识别的主题格式：请粘贴 Lumir 主题 JSON（含 palette）或 VS Code 主题 JSON（含 colors）',
  };
}
