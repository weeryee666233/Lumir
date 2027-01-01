/**
 * XMind 风格「样式」二级格式面板（画布全局样式 + 节点样式）与主题视觉映射。
 *
 * 对照 XMind 右侧 Format 面板：
 * - 两个分段 Tab：「节点样式」与「画布样式」；
 * - 节点样式：节点颜色、节点形状（圆角/胶囊/矩形/下划线）、文字样式（S/M/L + B/I/S）、
 *   轻标（★ / 1 / 2 / 3 / ! / ? / ✓）、恢复单分支位置、应用于同级、重置样式；
 * - 画布样式：
 *   - 6 种结构布局（思维导图 / 右逻辑图 / 左逻辑图 / 组织结构图 / 树状图 / 时间轴）；
 *   - 8 套 XMind 视觉主题卡片（暖纸墨韵 / 彩虹活力 / 商务靛蓝 / 森系青绿 / 极简线稿 / 午夜暗黑 / 落日暖橙 / 暮紫轻雅）；
 *   - 全局节点样式（全局默认形状 / 全局字号 / 全局字体 / 一键统一清除节点覆盖）；
 *   - 分支与线条（4 种线型 / 3 档线宽 / 彩虹分支开关）；
 *   - 布局与自由排布（分支间距密度 / 分支自由布局开关 + 重置分支位置 / 自动层级编号）；
 *   - 画布背景（7 色背景色板 + 点阵/方格/纯纸底纹）。
 */

import { Icon } from '@lumir/ui/Icon';
import { cn } from '@lumir/ui/primitives';
import type { ViewNodeStylePatch } from '@lumir/core/domain/ops';
import {
  MINDMAP_BG_COLORS,
  MINDMAP_BG_COLOR_LABELS,
  MINDMAP_BG_PATTERNS,
  MINDMAP_BG_PATTERN_LABELS,
  MINDMAP_DENSITIES,
  MINDMAP_DENSITY_LABELS,
  MINDMAP_FONT_FAMILIES,
  MINDMAP_FONT_FAMILY_LABELS,
  MINDMAP_GLOBAL_NODE_SHAPES,
  MINDMAP_GLOBAL_NODE_SHAPE_LABELS,
  MINDMAP_LAYOUT_LABELS,
  MINDMAP_LAYOUT_MODES,
  MINDMAP_LINE_STYLES,
  MINDMAP_LINE_STYLE_LABELS,
  MINDMAP_LINE_WIDTHS,
  MINDMAP_LINE_WIDTH_LABELS,
  MINDMAP_THEMES,
  MINDMAP_THEME_LABELS,
  NODE_COLORS,
  NODE_COLOR_LABELS,
  NODE_FONT_SIZES,
  NODE_MARKERS,
  NODE_MARKER_LABELS,
  NODE_SHAPES,
  NODE_SHAPE_LABELS,
  type MindmapBgColor,
  type MindmapFontFamily,
  type MindmapLayoutMode,
  type MindmapLineStyle,
  type MindmapLineWidth,
  type MindmapStyleConfig,
  type MindmapTheme,
  type NodeColor,
  type NodeFontSize,
  type NodeMarker,
  type NodeShape,
  type ViewNodeItem,
} from '@lumir/core/domain/types';

export type StylePanelTab = 'node' | 'canvas';

// ---------------------------------------------------------------------------
// 公共视觉映射（供 MindMapView 与 StylePanel 共享）
// ---------------------------------------------------------------------------

export const NODE_SWATCH_DOT: Record<NodeColor, string> = {
  indigo: 'bg-indigo-500',
  amber: 'bg-amber-500',
  emerald: 'bg-emerald-500',
  rose: 'bg-rose-500',
  slate: 'bg-slate-500',
};

/** 浅色画布彩虹分支 6 色（按一级主干 branchIndex 循环）。 */
const RAINBOW_BRANCH_STROKES_LIGHT = [
  '#4F46E5', // indigo
  '#059669', // emerald
  '#D97706', // amber
  '#E11D48', // rose
  '#0284C7', // sky
  '#7C3AED', // violet
] as const;

/** 深色画布彩虹分支 6 色（高对比霓虹柔光）。 */
const RAINBOW_BRANCH_STROKES_DARK = [
  '#818CF8', // indigo-400
  '#34D399', // emerald-400
  '#FBBF24', // amber-400
  '#FB7185', // rose-400
  '#38BDF8', // sky-400
  '#C084FC', // purple-400
] as const;

const RAINBOW_BRANCH_BG_LIGHT: readonly string[] = [
  'border-[#A5B4FC] bg-[#EEF2FF] text-[#1E1B4B]',
  'border-[#6EE7B7] bg-[#ECFDF5] text-[#064E3B]',
  'border-[#FCD34D] bg-[#FFFBEB] text-[#451A03]',
  'border-[#FDA4AF] bg-[#FFF1F2] text-[#4C0519]',
  'border-[#7DD3FC] bg-[#F0F9FF] text-[#082F49]',
  'border-[#C4B5FD] bg-[#F5F3FF] text-[#2E1065]',
];

const RAINBOW_BRANCH_BG_DARK: readonly string[] = [
  'border-[#818CF8]/55 bg-[#1E1B4B]/85 text-[#E0E7FF]',
  'border-[#34D399]/55 bg-[#064E3B]/85 text-[#D1FAE5]',
  'border-[#FBBF24]/55 bg-[#451A03]/85 text-[#FEF3C7]',
  'border-[#FB7185]/55 bg-[#4C0519]/85 text-[#FFE4E6]',
  'border-[#38BDF8]/55 bg-[#082F49]/85 text-[#E0F2FE]',
  'border-[#A78BFA]/55 bg-[#2E1065]/85 text-[#EDE9FE]',
];

const RAINBOW_UNDERLINE_LIGHT: readonly string[] = [
  'border-b-[#6366F1] text-[#1F2328]',
  'border-b-[#10B981] text-[#1F2328]',
  'border-b-[#F59E0B] text-[#1F2328]',
  'border-b-[#F43F5E] text-[#1F2328]',
  'border-b-[#0EA5E9] text-[#1F2328]',
  'border-b-[#8B5CF6] text-[#1F2328]',
];

const RAINBOW_UNDERLINE_DARK: readonly string[] = [
  'border-b-[#818CF8] text-[#F1F5F9]',
  'border-b-[#34D399] text-[#F1F5F9]',
  'border-b-[#FBBF24] text-[#F1F5F9]',
  'border-b-[#FB7185] text-[#F1F5F9]',
  'border-b-[#38BDF8] text-[#F1F5F9]',
  'border-b-[#A78BFA] text-[#F1F5F9]',
];

export interface CanvasSurfaceTheme {
  bgHex: string;
  isDark: boolean;
  dotColor: string;
  gridColor: string;
  ringOffsetHex: string;
}

const THEME_CANVAS_HEX: Record<MindmapTheme, string> = {
  crystal: '#F7F5F0',
  colorful: '#F9FAFF',
  business: '#F3F6FA',
  forest: '#F2F7F4',
  minimal: '#FFFFFF',
  midnight: '#111622',
  sunset: '#FDF7F1',
  lavender: '#F6F4FC',
};

export const BG_COLOR_SWATCH_HEX: Record<Exclude<MindmapBgColor, 'theme'>, string> = {
  paper: '#F7F5F0',
  white: '#FFFFFF',
  mist: '#F1F5FA',
  sage: '#F1F7F4',
  sand: '#FBF5EC',
  night: '#111622',
};

/** 解析画布实际背景色、深浅色模式与底纹色（支持随应用深色模式自动适配默认暖纸/极简主题）。 */
export function resolveCanvasSurface(
  styleConfig: Required<MindmapStyleConfig>,
  appIsDark = false,
): CanvasSurfaceTheme {
  const followAppDark =
    appIsDark &&
    styleConfig.bgColor === 'theme' &&
    (styleConfig.theme === 'crystal' || styleConfig.theme === 'minimal');
  const bgHex = followAppDark
    ? '#12151A'
    : styleConfig.bgColor === 'theme'
      ? THEME_CANVAS_HEX[styleConfig.theme]
      : BG_COLOR_SWATCH_HEX[styleConfig.bgColor];
  const isDark =
    followAppDark ||
    styleConfig.bgColor === 'night' ||
    (styleConfig.bgColor === 'theme' && styleConfig.theme === 'midnight');
  return {
    bgHex,
    isDark,
    dotColor: isDark ? 'rgba(226, 232, 240, 0.14)' : 'rgba(24, 25, 29, 0.11)',
    gridColor: isDark ? 'rgba(226, 232, 240, 0.08)' : 'rgba(24, 25, 29, 0.055)',
    ringOffsetHex: bgHex,
  };
}

/** 彩虹多色分支是否激活（独立开关或彩虹主题）。 */
export function isRainbowActive(styleConfig: Required<MindmapStyleConfig>): boolean {
  return styleConfig.rainbowBranches || styleConfig.theme === 'colorful';
}

/** 根据线宽档位与层级计算 SVG strokeWidth。 */
export function resolveEdgeStrokeWidth(lineWidth: MindmapLineWidth, depth: number): number {
  if (lineWidth === 'thin') return depth === 0 ? 1.55 : 1.05;
  if (lineWidth === 'bold') return depth === 0 ? 3.2 : 2.25;
  return depth === 0 ? 2.2 : 1.55;
}

/** 根据画布主题、彩虹开关、深浅背景与主干序号计算连线颜色。 */
export function resolveEdgeStroke(
  styleConfig: Required<MindmapStyleConfig>,
  depth: number,
  branchIndex: number | undefined,
  isHighlighted: boolean,
  isDarkCanvas: boolean,
): string {
  if (isHighlighted) return isDarkCanvas ? '#38BDF8' : 'var(--color-accent-500)';
  if (isRainbowActive(styleConfig)) {
    const palette = isDarkCanvas ? RAINBOW_BRANCH_STROKES_DARK : RAINBOW_BRANCH_STROKES_LIGHT;
    const idx = Math.max(0, branchIndex ?? 0) % palette.length;
    return palette[idx]!;
  }
  if (isDarkCanvas) {
    if (styleConfig.theme === 'sunset') return depth === 0 ? '#FB923C' : '#64748B';
    if (styleConfig.theme === 'forest') return depth === 0 ? '#34D399' : '#475569';
    if (styleConfig.theme === 'lavender') return depth === 0 ? '#A78BFA' : '#64748B';
    return depth === 0 ? '#38BDF8' : '#475569';
  }
  switch (styleConfig.theme) {
    case 'business':
      return depth === 0 ? '#3B5998' : '#94A3B8';
    case 'forest':
      return depth === 0 ? '#2F6F5E' : '#8FB3A5';
    case 'minimal':
      return depth === 0 ? '#64748B' : '#CBD5E1';
    case 'sunset':
      return depth === 0 ? '#EA580C' : '#E2A98A';
    case 'lavender':
      return depth === 0 ? '#7C3AED' : '#C4B5FD';
    case 'midnight':
      return depth === 0 ? '#0284C7' : '#94A3B8';
    default:
      return depth === 0 ? 'var(--color-ink-300)' : 'var(--color-line-strong)';
  }
}

/** 根据节点覆写 shape + 画布全局 nodeShape + 主题推导实际生效形状。 */
export function resolveNodeShape(
  node: ViewNodeItem,
  depth: number,
  styleConfig: Required<MindmapStyleConfig>,
): NodeShape {
  if (node.shape) {
    if (depth === 0 && node.shape === 'underline') return 'rounded';
    return node.shape;
  }
  if (styleConfig.nodeShape !== 'theme') {
    if (depth === 0 && styleConfig.nodeShape === 'underline') return 'rounded';
    return styleConfig.nodeShape;
  }
  if (styleConfig.theme === 'minimal' && depth >= 2) return 'underline';
  if (styleConfig.theme === 'lavender' && depth === 1) return 'pill';
  return 'rounded';
}

export function resolveShapeRadiusClass(shape: NodeShape, depth: number): string {
  if (shape === 'pill') return 'rounded-full';
  if (shape === 'rect') return 'rounded-[5px]';
  if (shape === 'underline') return 'rounded-none rounded-t-md';
  return depth === 0 ? 'rounded-2xl' : depth === 1 ? 'rounded-xl' : 'rounded-[10px]';
}

export function resolveNodeSurfaceClass(
  depth: number,
  color: NodeColor | undefined,
  shape: NodeShape,
  styleConfig: Required<MindmapStyleConfig>,
  branchIndex: number | undefined,
  isDarkCanvas: boolean,
): string {
  const rainbow = isRainbowActive(styleConfig);
  const { theme } = styleConfig;

  // 下划线无框形态：仅保留底部彩线与极轻底色（显式色板与全局 data-theme 解耦，确保任何主题下高对比可读）
  if (shape === 'underline' && depth > 0) {
    if (color) {
      if (isDarkCanvas) {
        switch (color) {
          case 'indigo':
            return 'border-0 border-b-2 border-b-[#818CF8] bg-[#1E1B4B]/45 text-[#E0E7FF]';
          case 'amber':
            return 'border-0 border-b-2 border-b-[#FBBF24] bg-[#451A03]/45 text-[#FEF3C7]';
          case 'emerald':
            return 'border-0 border-b-2 border-b-[#34D399] bg-[#064E3B]/45 text-[#D1FAE5]';
          case 'rose':
            return 'border-0 border-b-2 border-b-[#FB7185] bg-[#4C0519]/45 text-[#FFE4E6]';
          case 'slate':
            return 'border-0 border-b-2 border-b-[#94A3B8] bg-[#1E293B]/55 text-[#F1F5F9]';
        }
      }
      switch (color) {
        case 'indigo':
          return 'border-0 border-b-2 border-b-[#6366F1] bg-[#EEF2FF]/75 text-[#1E1B4B]';
        case 'amber':
          return 'border-0 border-b-2 border-b-[#F59E0B] bg-[#FFFBEB]/85 text-[#451A03]';
        case 'emerald':
          return 'border-0 border-b-2 border-b-[#10B981] bg-[#ECFDF5]/80 text-[#064E3B]';
        case 'rose':
          return 'border-0 border-b-2 border-b-[#F43F5E] bg-[#FFF1F2]/85 text-[#4C0519]';
        case 'slate':
          return 'border-0 border-b-2 border-b-[#64748B] bg-[#F1F5F9]/85 text-[#0F172A]';
      }
    }
    if (rainbow) {
      const list = isDarkCanvas ? RAINBOW_UNDERLINE_DARK : RAINBOW_UNDERLINE_LIGHT;
      const idx = Math.max(0, branchIndex ?? 0) % list.length;
      return `border-0 border-b-2 bg-transparent ${list[idx]!}`;
    }
    if (isDarkCanvas) return 'border-0 border-b-2 border-b-[#64748B] bg-transparent text-[#E2E8F0]';
    if (theme === 'business') return 'border-0 border-b-2 border-b-[#94A3B8] bg-transparent text-[#1E293B]';
    if (theme === 'forest') return 'border-0 border-b-2 border-b-[#059669]/60 bg-transparent text-[#1F2328]';
    if (theme === 'sunset') return 'border-0 border-b-2 border-b-[#FB923C]/80 bg-transparent text-[#1F2328]';
    if (theme === 'lavender') return 'border-0 border-b-2 border-b-[#A78BFA]/80 bg-transparent text-[#1F2328]';
    return 'border-0 border-b-2 border-b-[#B3B9C2] bg-transparent text-[#1F2328]';
  }

  // 中心主题
  if (depth === 0) {
    if (color) {
      switch (color) {
        case 'indigo':
          return 'border-[#4F46E5] bg-[#4F46E5] text-white shadow-card';
        case 'amber':
          return 'border-[#B45309] bg-[#B45309] text-white shadow-card';
        case 'emerald':
          return 'border-[#059669] bg-[#059669] text-white shadow-card';
        case 'rose':
          return 'border-[#E11D48] bg-[#E11D48] text-white shadow-card';
        case 'slate':
          return 'border-[#334155] bg-[#334155] text-white shadow-card';
      }
    }
    if (theme === 'midnight') return 'border-[#818CF8]/60 bg-[#4F46E5] text-white shadow-card';
    if (theme === 'colorful') return 'border-[#1E1B4B] bg-[#1E1B4B] text-white shadow-card';
    if (theme === 'business') return 'border-[#1E3A5F] bg-[#1E3A5F] text-white shadow-card';
    if (theme === 'forest') return 'border-[#1F4E43] bg-[#1F4E43] text-white shadow-card';
    if (theme === 'sunset') return 'border-[#9A3412] bg-[#9A3412] text-white shadow-card';
    if (theme === 'lavender') return 'border-[#4C1D95] bg-[#4C1D95] text-white shadow-card';
    if (theme === 'minimal') {
      return isDarkCanvas
        ? 'border-2 border-[#E2E8F0] bg-[#1B2336] text-[#F1F5F9] shadow-card'
        : 'border-2 border-[#1F2328] bg-[#FFFFFF] text-[#1F2328] shadow-hairline';
    }
    return isDarkCanvas
      ? 'border-[#475569] bg-[#1E293B] text-white shadow-card'
      : 'border-[#1F2328] bg-[#1F2328] text-white shadow-card';
  }

  // 显式节点配色始终优先于主题默认色（固定高对比色板，不受全局暗色 token 反转干扰）
  if (color) {
    if (isDarkCanvas) {
      switch (color) {
        case 'indigo':
          return 'border-[#818CF8]/55 bg-[#1E1B4B]/88 text-[#E0E7FF] shadow-hairline';
        case 'amber':
          return 'border-[#FBBF24]/55 bg-[#451A03]/88 text-[#FEF3C7] shadow-hairline';
        case 'emerald':
          return 'border-[#34D399]/55 bg-[#064E3B]/88 text-[#D1FAE5] shadow-hairline';
        case 'rose':
          return 'border-[#FB7185]/55 bg-[#4C0519]/88 text-[#FFE4E6] shadow-hairline';
        case 'slate':
          return 'border-[#94A3B8]/60 bg-[#1E293B]/92 text-[#F1F5F9] shadow-hairline';
      }
    }
    switch (color) {
      case 'indigo':
        return 'border-[#A5B4FC] bg-[#EEF2FF] text-[#1E1B4B] shadow-hairline';
      case 'amber':
        return 'border-[#FCD34D] bg-[#FFFBEB] text-[#451A03] shadow-hairline';
      case 'emerald':
        return 'border-[#6EE7B7] bg-[#ECFDF5] text-[#064E3B] shadow-hairline';
      case 'rose':
        return 'border-[#FDA4AF] bg-[#FFF1F2] text-[#4C0519] shadow-hairline';
      case 'slate':
        return 'border-[#CBD5E1] bg-[#F1F5F9] text-[#0F172A] shadow-hairline';
    }
  }

  // 彩虹分支激活时：一级主干自带柔和分支色
  if (rainbow && depth === 1) {
    const bgList = isDarkCanvas ? RAINBOW_BRANCH_BG_DARK : RAINBOW_BRANCH_BG_LIGHT;
    const idx = Math.max(0, branchIndex ?? 0) % bgList.length;
    return `${bgList[idx]!} shadow-hairline`;
  }

  // 暗黑画布基础节点样式
  if (isDarkCanvas) {
    return depth === 1
      ? 'border-[#475569]/80 bg-[#1D263B] text-[#F1F5F9] shadow-hairline'
      : 'border-[#334155]/80 bg-[#171F31]/95 text-[#E2E8F0] shadow-hairline';
  }

  // 浅色画布各主题默认配色（显式浅色底与深墨字，避免在全局暗黑模式下浅色画布里冒出深色卡片）
  if (theme === 'business') {
    return depth === 1
      ? 'border-[#B8CBE0] bg-[#EEF4FA] text-[#1E3A5F] shadow-hairline'
      : 'border-[#E2E8F0] bg-[#FFFFFF] text-[#2B3138] shadow-hairline';
  }
  if (theme === 'forest') {
    return depth === 1
      ? 'border-[#6EE7B7]/80 bg-[#ECFDF5] text-[#1F4E43] shadow-hairline'
      : 'border-[#A7F3D0]/70 bg-[#FFFFFF] text-[#2B3138] shadow-hairline';
  }
  if (theme === 'sunset') {
    return depth === 1
      ? 'border-[#FDBA74]/80 bg-[#FFF7ED] text-[#7C2D12] shadow-hairline'
      : 'border-[#FED7AA]/75 bg-[#FFFFFF] text-[#2B3138] shadow-hairline';
  }
  if (theme === 'lavender') {
    return depth === 1
      ? 'border-[#C4B5FD]/80 bg-[#F5F3FF] text-[#4C1D95] shadow-hairline'
      : 'border-[#DDD6FE]/75 bg-[#FFFFFF] text-[#2B3138] shadow-hairline';
  }
  if (theme === 'minimal') {
    return 'border-[#B3B9C2] bg-[#FFFFFF] text-[#1F2328] shadow-hairline';
  }
  return depth === 1
    ? 'border-[#B3B9C2] bg-[#FFFFFF] text-[#1F2328] shadow-hairline'
    : 'border-[#D5D0C4] bg-[#FFFFFF]/95 text-[#2B3138] shadow-hairline';
}

export function resolveNodeFontClass(
  depth: number,
  nodeFontSize: NodeFontSize | undefined,
  globalFontSize: NodeFontSize = 'md',
  fontFamily: MindmapFontFamily = 'sans',
  bold?: boolean,
  italic?: boolean,
  strike?: boolean,
): string {
  const fontSize = nodeFontSize ?? globalFontSize;
  const sizeClass =
    depth === 0
      ? fontSize === 'sm'
        ? 'text-[13.5px]'
        : fontSize === 'lg'
          ? 'text-[17px]'
          : 'text-[15px]'
      : depth === 1
        ? fontSize === 'sm'
          ? 'text-[12px]'
          : fontSize === 'lg'
            ? 'text-[15.5px]'
            : 'text-[13.5px]'
        : fontSize === 'sm'
          ? 'text-[11.5px]'
          : fontSize === 'lg'
            ? 'text-[14.5px]'
            : 'text-[12.5px]';

  const weightClass = bold
    ? 'font-bold'
    : depth === 0
      ? 'font-semibold'
      : depth === 1
        ? 'font-medium'
        : 'font-normal';

  const familyClass =
    fontFamily === 'serif'
      ? 'font-serif'
      : fontFamily === 'mono'
        ? 'font-mono tracking-tight'
        : 'font-sans';

  return cn(sizeClass, weightClass, familyClass, italic && 'italic', strike && 'line-through opacity-75');
}

export function renderNodeMarker(marker: NodeMarker) {
  switch (marker) {
    case 'star':
      return (
        <span
          title={NODE_MARKER_LABELS.star}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#FEF3C7] text-[10px] leading-none text-[#B45309]"
        >
          ★
        </span>
      );
    case 'p1':
      return (
        <span
          title={NODE_MARKER_LABELS.p1}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#F43F5E] font-mono text-[10px] font-bold leading-none text-white"
        >
          1
        </span>
      );
    case 'p2':
      return (
        <span
          title={NODE_MARKER_LABELS.p2}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#F59E0B] font-mono text-[10px] font-bold leading-none text-white"
        >
          2
        </span>
      );
    case 'p3':
      return (
        <span
          title={NODE_MARKER_LABELS.p3}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#6366F1] font-mono text-[10px] font-bold leading-none text-white"
        >
          3
        </span>
      );
    case 'alert':
      return (
        <span
          title={NODE_MARKER_LABELS.alert}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#FFE4E6] font-mono text-[10px] font-bold leading-none text-[#E11D48]"
        >
          !
        </span>
      );
    case 'question':
      return (
        <span
          title={NODE_MARKER_LABELS.question}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#E0E7FF] font-mono text-[10px] font-bold leading-none text-[#4F46E5]"
        >
          ?
        </span>
      );
    case 'check':
      return (
        <span
          title={NODE_MARKER_LABELS.check}
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#D1FAE5] text-[10px] font-bold leading-none text-[#047857]"
        >
          ✓
        </span>
      );
  }
}

// ---------------------------------------------------------------------------
// XMind 风格视觉主题卡片预览配置
// ---------------------------------------------------------------------------

interface ThemeCardSpec {
  bg: string;
  rootFill: string;
  rootBorder?: string;
  branch1: string;
  branch2: string;
  nodeFill: string;
  isDark?: boolean;
}

const THEME_CARD_SPECS: Record<MindmapTheme, ThemeCardSpec> = {
  crystal: { bg: '#F7F5F0', rootFill: '#1F2328', branch1: '#9CA3AF', branch2: '#0284C7', nodeFill: '#FFFFFF' },
  colorful: { bg: '#F9FAFF', rootFill: '#1E1B4B', branch1: '#10B981', branch2: '#F59E0B', nodeFill: '#EEF2FF' },
  business: { bg: '#F3F6FA', rootFill: '#1E3A5F', branch1: '#3B5998', branch2: '#64748B', nodeFill: '#E3EEF9' },
  forest: { bg: '#F2F7F4', rootFill: '#1F4E43', branch1: '#2F6F5E', branch2: '#34D399', nodeFill: '#E2F5EC' },
  minimal: { bg: '#FFFFFF', rootFill: '#FFFFFF', rootBorder: '#18191D', branch1: '#64748B', branch2: '#94A3B8', nodeFill: '#F8FAFC' },
  midnight: { bg: '#111622', rootFill: '#0284C7', branch1: '#38BDF8', branch2: '#7DD3FC', nodeFill: '#1E293B', isDark: true },
  sunset: { bg: '#FDF7F1', rootFill: '#9A3412', branch1: '#EA580C', branch2: '#F59E0B', nodeFill: '#FFEDD5' },
  lavender: { bg: '#F6F4FC', rootFill: '#4C1D95', branch1: '#7C3AED', branch2: '#A78BFA', nodeFill: '#EDE9FE' },
};

// ---------------------------------------------------------------------------
// 主面板组件
// ---------------------------------------------------------------------------

export interface MindMapStylePanelProps {
  tab: StylePanelTab;
  onTabChange: (tab: StylePanelTab) => void;
  onClose: () => void;
  selectedNode: ViewNodeItem | null;
  layoutMode: MindmapLayoutMode;
  styleConfig: Required<MindmapStyleConfig>;
  customStyledNodeCount: number;
  freePositionedNodeCount: number;
  onLayoutChange: (mode: MindmapLayoutMode) => void;
  onStyleChange: (patch: Partial<MindmapStyleConfig>) => void;
  onNodeStyleChange: (nodeId: string, patch: ViewNodeStylePatch) => void;
  onApplyToSiblings: (nodeId: string) => void;
  onResetNodeStyle: (nodeId: string) => void;
  onResetAllNodeStyles: () => void;
  onResetNodeFreePosition: (nodeId: string) => void;
  onResetAllFreePositions: () => void;
}

export function MindMapStylePanel({
  tab,
  onTabChange,
  onClose,
  selectedNode,
  layoutMode,
  styleConfig,
  customStyledNodeCount,
  freePositionedNodeCount,
  onLayoutChange,
  onStyleChange,
  onNodeStyleChange,
  onApplyToSiblings,
  onResetNodeStyle,
  onResetAllNodeStyles,
  onResetNodeFreePosition,
  onResetAllFreePositions,
}: MindMapStylePanelProps) {
  const isRoot = selectedNode ? selectedNode.parentItemId === null : false;
  const hasNodeOverrides = Boolean(
    selectedNode &&
      (selectedNode.color ||
        selectedNode.shape ||
        selectedNode.fontSize ||
        selectedNode.bold ||
        selectedNode.italic ||
        selectedNode.strike ||
        selectedNode.marker),
  );
  const hasSelectedFreePos = Boolean(
    selectedNode && !isRoot && (selectedNode.freeOffset || selectedNode.freeSide),
  );
  const effectiveNodeShape = selectedNode
    ? resolveNodeShape(selectedNode, isRoot ? 0 : 1, styleConfig)
    : 'rounded';
  const effectiveNodeFontSize = selectedNode?.fontSize ?? styleConfig.fontSize;

  return (
    <aside
      data-no-pan
      role="dialog"
      aria-label="导图样式面板"
      className="absolute right-2.5 top-12 z-30 flex max-h-[calc(100%-72px)] w-[292px] flex-col overflow-hidden rounded-2xl border border-line bg-surface/98 shadow-float backdrop-blur"
    >
      {/* 顶栏：XMind 风格「节点 / 画布」双 Tab 分段器 */}
      <div className="flex items-center justify-between gap-2 border-b border-line-soft bg-paper/75 px-2.5 py-2">
        <div
          role="tablist"
          aria-label="样式分类"
          className="grid flex-1 grid-cols-2 rounded-lg bg-black/[0.045] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'node'}
            onClick={() => onTabChange('node')}
            className={cn(
              'press rounded-[6px] py-1 text-[12px] font-medium transition-all',
              tab === 'node'
                ? 'bg-surface text-ink-900 shadow-xs'
                : 'text-ink-500 hover:text-ink-800',
            )}
          >
            节点样式
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'canvas'}
            onClick={() => onTabChange('canvas')}
            className={cn(
              'press rounded-[6px] py-1 text-[12px] font-medium transition-all',
              tab === 'canvas'
                ? 'bg-surface text-ink-900 shadow-xs'
                : 'text-ink-500 hover:text-ink-800',
            )}
          >
            画布与全局
          </button>
        </div>
        <button
          type="button"
          aria-label="关闭样式面板"
          onClick={onClose}
          className="press flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-400 hover:bg-paper-deep hover:text-ink-700"
        >
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 面板内容（内部可滚动，不抢画布滚轮） */}
      <div
        data-mindmap-popover-scroll
        className="flex-1 space-y-4 overflow-y-auto px-3 py-3 text-[12px]"
      >
        {tab === 'node' ? (
          selectedNode ? (
            <>
              {/* 当前目标节点提示 */}
              <div className="flex items-center justify-between gap-2 rounded-xl bg-paper px-2.5 py-1.5">
                <span className="truncate font-medium text-ink-800">{selectedNode.title}</span>
                <span className="shrink-0 font-mono text-[10px] text-ink-400">
                  {isRoot ? '中心主题' : '分支主题'}
                </span>
              </div>

              {/* 1. 节点颜色 */}
              <Section title="节点颜色">
                <div className="grid grid-cols-6 gap-1.5">
                  <button
                    type="button"
                    title="跟随主题"
                    aria-label="跟随主题默认颜色"
                    aria-pressed={!selectedNode.color}
                    onClick={() => onNodeStyleChange(selectedNode.id, { color: null })}
                    className={cn(
                      'press flex h-7 items-center justify-center rounded-lg border bg-surface transition-all',
                      !selectedNode.color
                        ? 'border-accent-500 ring-2 ring-accent-500/30'
                        : 'border-line hover:border-ink-300',
                    )}
                  >
                    <span className="h-3.5 w-3.5 rounded-full border border-ink-300 bg-paper" />
                  </button>
                  {NODE_COLORS.map((color) => {
                    const active = selectedNode.color === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        title={NODE_COLOR_LABELS[color]}
                        aria-label={`节点颜色：${NODE_COLOR_LABELS[color]}`}
                        aria-pressed={active}
                        onClick={() =>
                          onNodeStyleChange(selectedNode.id, { color: active ? null : color })
                        }
                        className={cn(
                          'press flex h-7 items-center justify-center rounded-lg border bg-surface transition-all',
                          active
                            ? 'border-accent-500 ring-2 ring-accent-500/30'
                            : 'border-line hover:border-ink-300',
                        )}
                      >
                        <span className={cn('h-3.5 w-3.5 rounded-full', NODE_SWATCH_DOT[color])} />
                      </button>
                    );
                  })}
                </div>
              </Section>

              {/* 2. 节点形状 */}
              <Section
                title="形状"
                meta={!selectedNode.shape ? '跟随全局' : undefined}
              >
                <div className="grid grid-cols-4 gap-1.5">
                  {NODE_SHAPES.map((shape) => {
                    const active = effectiveNodeShape === shape;
                    const disabled = isRoot && shape === 'underline';
                    return (
                      <button
                        key={shape}
                        type="button"
                        disabled={disabled}
                        title={disabled ? '中心主题不支持下划线无框' : NODE_SHAPE_LABELS[shape]}
                        onClick={() =>
                          onNodeStyleChange(selectedNode.id, {
                            shape: selectedNode.shape === shape ? null : shape,
                          })
                        }
                        className={cn(
                          'press flex flex-col items-center gap-1 rounded-xl border py-2 text-[11px] transition-colors disabled:pointer-events-none disabled:opacity-30',
                          active
                            ? 'border-accent-500 bg-accent-50/70 font-medium text-accent-700'
                            : 'border-line bg-paper/50 text-ink-600 hover:bg-paper-deep',
                        )}
                      >
                        <ShapeGlyph shape={shape} />
                        <span>{NODE_SHAPE_LABELS[shape]}</span>
                      </button>
                    );
                  })}
                </div>
              </Section>

              {/* 3. 文字样式 */}
              <Section
                title="文字"
                meta={!selectedNode.fontSize ? '跟随全局' : undefined}
              >
                <div className="flex items-center gap-1.5">
                  <div className="grid flex-1 grid-cols-3 rounded-lg border border-line bg-paper/60 p-0.5">
                    {NODE_FONT_SIZES.map((sz) => {
                      const active = effectiveNodeFontSize === sz;
                      const label = sz === 'sm' ? '小' : sz === 'lg' ? '大' : '中';
                      return (
                        <button
                          key={sz}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            onNodeStyleChange(selectedNode.id, {
                              fontSize: sz === styleConfig.fontSize ? null : sz,
                            })
                          }
                          className={cn(
                            'press rounded-md py-1 text-[11.5px] font-medium transition-colors',
                            active
                              ? 'bg-surface text-ink-900 shadow-xs'
                              : 'text-ink-500 hover:text-ink-800',
                          )}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-1">
                    <ToggleIconBtn
                      label="B"
                      title="加粗"
                      active={Boolean(selectedNode.bold)}
                      className="font-bold"
                      onClick={() =>
                        onNodeStyleChange(selectedNode.id, { bold: !selectedNode.bold })
                      }
                    />
                    <ToggleIconBtn
                      label="I"
                      title="斜体"
                      active={Boolean(selectedNode.italic)}
                      className="italic font-serif"
                      onClick={() =>
                        onNodeStyleChange(selectedNode.id, { italic: !selectedNode.italic })
                      }
                    />
                    <ToggleIconBtn
                      label="S"
                      title="删除线"
                      active={Boolean(selectedNode.strike)}
                      className="line-through"
                      onClick={() =>
                        onNodeStyleChange(selectedNode.id, { strike: !selectedNode.strike })
                      }
                    />
                  </div>
                </div>
              </Section>

              {/* 4. XMind 轻量标记 */}
              <Section title="标记">
                <div className="grid grid-cols-4 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={!selectedNode.marker}
                    onClick={() => onNodeStyleChange(selectedNode.id, { marker: null })}
                    className={cn(
                      'press flex h-8 items-center justify-center rounded-xl border text-[11px] transition-colors',
                      !selectedNode.marker
                        ? 'border-accent-500 bg-accent-50/70 font-medium text-accent-700'
                        : 'border-line bg-paper/50 text-ink-500 hover:bg-paper-deep',
                    )}
                  >
                    无
                  </button>
                  {NODE_MARKERS.map((marker) => {
                    const active = selectedNode.marker === marker;
                    return (
                      <button
                        key={marker}
                        type="button"
                        title={NODE_MARKER_LABELS[marker]}
                        aria-label={`标记：${NODE_MARKER_LABELS[marker]}`}
                        aria-pressed={active}
                        onClick={() =>
                          onNodeStyleChange(selectedNode.id, {
                            marker: active ? null : marker,
                          })
                        }
                        className={cn(
                          'press flex h-8 items-center justify-center rounded-xl border transition-colors',
                          active
                            ? 'border-accent-500 bg-accent-50/70'
                            : 'border-line bg-paper/50 hover:bg-paper-deep',
                        )}
                      >
                        {renderNodeMarker(marker)}
                      </button>
                    );
                  })}
                </div>
              </Section>

              {/* 5. 自由布局位置重置（当前节点有偏移时显示） */}
              {hasSelectedFreePos ? (
                <div className="rounded-xl border border-accent-200 bg-accent-50/50 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-accent-700">此分支已自由定位</span>
                    <button
                      type="button"
                      onClick={() => onResetNodeFreePosition(selectedNode.id)}
                      className="press rounded-lg bg-surface px-2 py-1 text-[11px] font-medium text-accent-700 shadow-xs hover:bg-accent-50"
                    >
                      恢复自动位置
                    </button>
                  </div>
                </div>
              ) : null}

              {/* 6. 批量同步与重置 */}
              <div className="flex items-center gap-1.5 border-t border-line-soft pt-3">
                {!isRoot ? (
                  <button
                    type="button"
                    onClick={() => onApplyToSiblings(selectedNode.id)}
                    className="press flex-1 rounded-xl border border-line bg-paper px-2.5 py-1.5 text-[11.5px] font-medium text-ink-700 hover:bg-paper-deep"
                  >
                    应用于同级
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={!hasNodeOverrides}
                  onClick={() => onResetNodeStyle(selectedNode.id)}
                  className="press flex-1 rounded-xl border border-line bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ink-600 hover:bg-paper-deep disabled:pointer-events-none disabled:opacity-40"
                >
                  重置样式
                </button>
              </div>
            </>
          ) : (
            <div className="py-10 text-center text-ink-400">
              先在画布中点选一个主题节点，
              <br />
              即可调整节点颜色、形状与文字样式。
            </div>
          )
        ) : (
          /* 画布与全局样式 Tab */
          <>
            {/* 1. 结构布局（6 种 XMind 经典结构 3×2 网格） */}
            <Section title="结构布局">
              <div className="grid grid-cols-3 gap-1.5">
                {MINDMAP_LAYOUT_MODES.map((mode) => {
                  const active = layoutMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onLayoutChange(mode)}
                      className={cn(
                        'press flex flex-col items-center gap-1 rounded-xl border px-1 py-2 text-[10.5px] transition-colors',
                        active
                          ? 'border-accent-500 bg-accent-50/70 font-medium text-accent-700'
                          : 'border-line bg-paper/50 text-ink-600 hover:bg-paper-deep',
                      )}
                    >
                      <LayoutGlyph mode={mode} />
                      <span className="truncate">{MINDMAP_LAYOUT_LABELS[mode]}</span>
                    </button>
                  );
                })}
              </div>
            </Section>

            {/* 2. 主题风格（8 套可视化主题卡片画廊） */}
            <Section title="主题风格">
              <div className="grid grid-cols-2 gap-1.5">
                {MINDMAP_THEMES.map((theme) => {
                  const active = styleConfig.theme === theme;
                  const spec = THEME_CARD_SPECS[theme];
                  return (
                    <button
                      key={theme}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        const patch: Partial<MindmapStyleConfig> = { theme };
                        if (theme === 'colorful') {
                          patch.rainbowBranches = true;
                        } else if (styleConfig.theme === 'colorful') {
                          patch.rainbowBranches = false;
                        }
                        // 切换主题时，若此前锁定了暗/浅冲突背景则自动回跟随主题
                        if (theme === 'midnight' || styleConfig.theme === 'midnight') {
                          patch.bgColor = 'theme';
                        }
                        onStyleChange(patch);
                      }}
                      className={cn(
                        'press group flex flex-col overflow-hidden rounded-xl border text-left transition-all',
                        active
                          ? 'border-accent-500 ring-2 ring-accent-500/25'
                          : 'border-line hover:border-ink-300',
                      )}
                    >
                      {/* 微型导图预览画布 */}
                      <div
                        className="flex h-10 w-full items-center justify-center px-2"
                        style={{ backgroundColor: spec.bg }}
                      >
                        <svg width="88" height="28" viewBox="0 0 88 28" fill="none" aria-hidden="true">
                          <path
                            d="M34 14 C25 14 25 7 16 7 M34 14 C25 14 25 21 16 21"
                            stroke={spec.branch1}
                            strokeWidth="1.6"
                            strokeLinecap="round"
                          />
                          <path
                            d="M54 14 C63 14 63 7 72 7 M54 14 C63 14 63 21 72 21"
                            stroke={spec.branch2}
                            strokeWidth="1.6"
                            strokeLinecap="round"
                          />
                          <rect x="4" y="4.5" width="13" height="5" rx="2.5" fill={spec.nodeFill} stroke={spec.branch1} strokeWidth="0.9" />
                          <rect x="4" y="18.5" width="13" height="5" rx="2.5" fill={spec.nodeFill} stroke={spec.branch1} strokeWidth="0.9" />
                          <rect x="71" y="4.5" width="13" height="5" rx="2.5" fill={spec.nodeFill} stroke={spec.branch2} strokeWidth="0.9" />
                          <rect x="71" y="18.5" width="13" height="5" rx="2.5" fill={spec.nodeFill} stroke={spec.branch2} strokeWidth="0.9" />
                          <rect
                            x="33"
                            y="9"
                            width="22"
                            height="10"
                            rx="4"
                            fill={spec.rootFill}
                            stroke={spec.rootBorder ?? 'none'}
                            strokeWidth={spec.rootBorder ? '1.3' : '0'}
                          />
                        </svg>
                      </div>
                      <div className="flex items-center justify-between bg-surface px-2 py-1">
                        <span
                          className={cn(
                            'truncate text-[11px]',
                            active ? 'font-semibold text-accent-700' : 'text-ink-700',
                          )}
                        >
                          {MINDMAP_THEME_LABELS[theme]}
                        </span>
                        {active ? (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-500" />
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </Section>

            {/* 3. 画布全局节点样式（统一控制全部节点的默认形状、字号、字体） */}
            <Section title="全局节点样式" meta="未单独覆写的节点生效">
              <div className="space-y-2 rounded-xl border border-line-soft bg-paper/45 p-2">
                {/* 全局默认形状 */}
                <div>
                  <span className="mb-1 block text-[10.5px] text-ink-500">默认形状</span>
                  <div className="grid grid-cols-5 gap-1">
                    {MINDMAP_GLOBAL_NODE_SHAPES.map((shape) => {
                      const active = styleConfig.nodeShape === shape;
                      return (
                        <button
                          key={shape}
                          type="button"
                          aria-pressed={active}
                          title={MINDMAP_GLOBAL_NODE_SHAPE_LABELS[shape]}
                          onClick={() => onStyleChange({ nodeShape: shape })}
                          className={cn(
                            'press flex flex-col items-center justify-center gap-0.5 rounded-lg border py-1.5 text-[10px] transition-colors',
                            active
                              ? 'border-accent-500 bg-accent-50/80 font-medium text-accent-700'
                              : 'border-line bg-surface text-ink-600 hover:bg-paper-deep',
                          )}
                        >
                          {shape === 'theme' ? (
                            <span className="text-[11px] leading-[14px]">自动</span>
                          ) : (
                            <ShapeGlyph shape={shape} compact />
                          )}
                          <span className="truncate">
                            {shape === 'theme' ? '主题' : MINDMAP_GLOBAL_NODE_SHAPE_LABELS[shape]}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 全局默认字号 */}
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[10.5px] text-ink-500">全局字号</span>
                  <div className="grid w-36 grid-cols-3 rounded-lg border border-line bg-surface p-0.5">
                    {NODE_FONT_SIZES.map((sz) => {
                      const active = styleConfig.fontSize === sz;
                      const label = sz === 'sm' ? '小' : sz === 'lg' ? '大' : '中';
                      return (
                        <button
                          key={sz}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onStyleChange({ fontSize: sz })}
                          className={cn(
                            'press rounded-md py-0.5 text-[11px] font-medium transition-colors',
                            active
                              ? 'bg-accent-600 text-white'
                              : 'text-ink-500 hover:text-ink-800',
                          )}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 全局字体 */}
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[10.5px] text-ink-500">全局字体</span>
                  <div className="grid flex-1 grid-cols-3 rounded-lg border border-line bg-surface p-0.5">
                    {MINDMAP_FONT_FAMILIES.map((ff) => {
                      const active = styleConfig.fontFamily === ff;
                      return (
                        <button
                          key={ff}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onStyleChange({ fontFamily: ff })}
                          className={cn(
                            'press rounded-md py-0.5 text-[10.5px] font-medium transition-colors',
                            ff === 'serif' && 'font-serif',
                            ff === 'mono' && 'font-mono',
                            active
                              ? 'bg-accent-600 text-white'
                              : 'text-ink-500 hover:text-ink-800',
                          )}
                        >
                          {MINDMAP_FONT_FAMILY_LABELS[ff]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 统一清除所有节点个性化覆盖 */}
                {customStyledNodeCount > 0 ? (
                  <button
                    type="button"
                    onClick={onResetAllNodeStyles}
                    className="press mt-0.5 w-full rounded-lg border border-line bg-surface py-1 text-[11px] font-medium text-ink-600 hover:bg-paper-deep hover:text-ink-900"
                  >
                    统一重置 {customStyledNodeCount} 个节点的单独样式
                  </button>
                ) : null}
              </div>
            </Section>

            {/* 4. 分支与线条 */}
            <Section title="分支线条">
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  {MINDMAP_LINE_STYLES.map((line) => {
                    const active = styleConfig.lineStyle === line;
                    return (
                      <button
                        key={line}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onStyleChange({ lineStyle: line })}
                        className={cn(
                          'press flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[11.5px] transition-colors',
                          active
                            ? 'border-accent-500 bg-accent-50/70 font-medium text-accent-700'
                            : 'border-line bg-paper/50 text-ink-600 hover:bg-paper-deep',
                        )}
                      >
                        <LineGlyph lineStyle={line} />
                        <span>{MINDMAP_LINE_STYLE_LABELS[line]}</span>
                      </button>
                    );
                  })}
                </div>

                {/* 线条粗细 */}
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[11px] text-ink-500">线条粗细</span>
                  <div className="grid w-40 grid-cols-3 rounded-lg border border-line bg-paper/60 p-0.5">
                    {MINDMAP_LINE_WIDTHS.map((lw) => {
                      const active = styleConfig.lineWidth === lw;
                      return (
                        <button
                          key={lw}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onStyleChange({ lineWidth: lw })}
                          className={cn(
                            'press rounded-md py-1 text-[11px] font-medium transition-colors',
                            active
                              ? 'bg-surface text-ink-900 shadow-xs'
                              : 'text-ink-500 hover:text-ink-800',
                          )}
                        >
                          {MINDMAP_LINE_WIDTH_LABELS[lw]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 彩虹分支开关 */}
                <SwitchRow
                  label="彩虹多色分支"
                  desc="按一级主干自动分配配色"
                  checked={isRainbowActive(styleConfig)}
                  onChange={(next) => {
                    if (!next && styleConfig.theme === 'colorful') {
                      onStyleChange({ theme: 'crystal', rainbowBranches: false });
                    } else {
                      onStyleChange({ rainbowBranches: next });
                    }
                  }}
                />
              </div>
            </Section>

            {/* 5. 布局控制与 XMind 细节开关 */}
            <Section title="布局与高级选项">
              <div className="space-y-2">
                {/* 分支间距 */}
                <div className="grid grid-cols-3 rounded-xl border border-line bg-paper/60 p-0.5">
                  {MINDMAP_DENSITIES.map((density) => {
                    const active = styleConfig.density === density;
                    return (
                      <button
                        key={density}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onStyleChange({ density })}
                        className={cn(
                          'press rounded-lg py-1.5 text-[11.5px] font-medium transition-colors',
                          active
                            ? 'bg-surface text-ink-900 shadow-xs'
                            : 'text-ink-500 hover:text-ink-800',
                        )}
                      >
                        {MINDMAP_DENSITY_LABELS[density]}
                      </button>
                    );
                  })}
                </div>

                {/* 分支自由布局（对照 XMind Branch Free Positioning） */}
                <SwitchRow
                  label="分支自由布局"
                  desc="拖到空白处即可自由定位分支与子树"
                  checked={styleConfig.freeBranchLayout}
                  onChange={(next) => onStyleChange({ freeBranchLayout: next })}
                />

                {freePositionedNodeCount > 0 ? (
                  <button
                    type="button"
                    onClick={onResetAllFreePositions}
                    className="press flex w-full items-center justify-between rounded-xl border border-accent-200 bg-accent-50/55 px-2.5 py-1.5 text-[11px] font-medium text-accent-700 hover:bg-accent-50"
                  >
                    <span>重置全部自由分支位置</span>
                    <span className="font-mono text-[10.5px]">{freePositionedNodeCount} 处</span>
                  </button>
                ) : null}

                {/* 自动层级编号 */}
                <SwitchRow
                  label="自动层级编号"
                  desc="为分支显示 1 / 1.1 / 1.2 序号"
                  checked={styleConfig.autoNumbering}
                  onChange={(next) => onStyleChange({ autoNumbering: next })}
                />
              </div>
            </Section>

            {/* 6. 画布背景（背景色 + 底纹） */}
            <Section title="画布背景">
              <div className="space-y-2">
                <div className="grid grid-cols-7 gap-1">
                  {MINDMAP_BG_COLORS.map((bgColor) => {
                    const active = styleConfig.bgColor === bgColor;
                    const hex =
                      bgColor === 'theme'
                        ? THEME_CANVAS_HEX[styleConfig.theme]
                        : BG_COLOR_SWATCH_HEX[bgColor];
                    return (
                      <button
                        key={bgColor}
                        type="button"
                        title={MINDMAP_BG_COLOR_LABELS[bgColor]}
                        aria-label={`画布背景色：${MINDMAP_BG_COLOR_LABELS[bgColor]}`}
                        aria-pressed={active}
                        onClick={() => onStyleChange({ bgColor })}
                        className={cn(
                          'press relative flex h-7 items-center justify-center rounded-lg border transition-all',
                          active
                            ? 'border-accent-500 ring-2 ring-accent-500/30'
                            : 'border-line hover:border-ink-300',
                        )}
                        style={{ backgroundColor: hex }}
                      >
                        {bgColor === 'theme' ? (
                          <span
                            className={cn(
                              'text-[9px] font-semibold',
                              styleConfig.theme === 'midnight' ? 'text-slate-200' : 'text-ink-600',
                            )}
                          >
                            自
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-3 rounded-xl border border-line bg-paper/60 p-0.5">
                  {MINDMAP_BG_PATTERNS.map((bgPattern) => {
                    const active = styleConfig.bgPattern === bgPattern;
                    return (
                      <button
                        key={bgPattern}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onStyleChange({ bgPattern })}
                        className={cn(
                          'press rounded-lg py-1.5 text-[11.5px] font-medium transition-colors',
                          active
                            ? 'bg-surface text-ink-900 shadow-xs'
                            : 'text-ink-500 hover:text-ink-800',
                        )}
                      >
                        {MINDMAP_BG_PATTERN_LABELS[bgPattern]}
                      </button>
                    );
                  })}
                </div>
              </div>
            </Section>
          </>
        )}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// 面板内部小组件 & 微型 SVG 示意图
// ---------------------------------------------------------------------------

function Section({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <p className="text-[11px] font-semibold tracking-wide text-ink-400">{title}</p>
        {meta ? <span className="text-[10px] text-ink-400">{meta}</span> : null}
      </div>
      {children}
    </div>
  );
}

function SwitchRow({
  label,
  desc,
  checked,
  onChange,
}: {
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="press flex w-full items-center justify-between gap-2 rounded-xl border border-line bg-paper/45 px-2.5 py-2 text-left transition-colors hover:bg-paper-deep/70"
    >
      <div className="min-w-0">
        <p className="text-[11.5px] font-medium text-ink-800">{label}</p>
        {desc ? <p className="text-[10px] text-ink-400">{desc}</p> : null}
      </div>
      <span
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors',
          checked ? 'bg-accent-600' : 'bg-ink-200',
        )}
      >
        <span
          className={cn(
            'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform',
            checked ? 'translate-x-4' : 'translate-x-0.5',
          )}
        />
      </span>
    </button>
  );
}

function ToggleIconBtn({
  label,
  title,
  active,
  className,
  onClick,
}: {
  label: string;
  title: string;
  active: boolean;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'press flex h-7 w-7 items-center justify-center rounded-lg border text-[12px] transition-colors',
        active
          ? 'border-accent-500 bg-accent-50 text-accent-700'
          : 'border-line bg-paper/50 text-ink-600 hover:bg-paper-deep',
        className,
      )}
    >
      {label}
    </button>
  );
}

function LayoutGlyph({ mode }: { mode: MindmapLayoutMode }) {
  if (mode === 'mindmap') {
    return (
      <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
        <rect x="12" y="7" width="10" height="8" rx="2.5" fill="currentColor" opacity="0.85" />
        <path d="M12 11C9 11 9 5 5 5M12 11C9 11 9 17 5 17M22 11C25 11 25 5 29 5M22 11C25 11 25 17 29 17" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <rect x="1" y="3" width="5" height="4" rx="1.2" fill="currentColor" opacity="0.45" />
        <rect x="1" y="15" width="5" height="4" rx="1.2" fill="currentColor" opacity="0.45" />
        <rect x="28" y="3" width="5" height="4" rx="1.2" fill="currentColor" opacity="0.45" />
        <rect x="28" y="15" width="5" height="4" rx="1.2" fill="currentColor" opacity="0.45" />
      </svg>
    );
  }
  if (mode === 'logic') {
    return (
      <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
        <rect x="2" y="7" width="9" height="8" rx="2.2" fill="currentColor" opacity="0.85" />
        <path d="M11 11C16 11 16 5 21 5M11 11C16 11 16 17 21 17" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <rect x="21" y="3" width="11" height="4.5" rx="1.4" fill="currentColor" opacity="0.45" />
        <rect x="21" y="14.5" width="11" height="4.5" rx="1.4" fill="currentColor" opacity="0.45" />
      </svg>
    );
  }
  if (mode === 'logic_left') {
    return (
      <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
        <rect x="23" y="7" width="9" height="8" rx="2.2" fill="currentColor" opacity="0.85" />
        <path d="M23 11C18 11 18 5 13 5M23 11C18 11 18 17 13 17" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <rect x="2" y="3" width="11" height="4.5" rx="1.4" fill="currentColor" opacity="0.45" />
        <rect x="2" y="14.5" width="11" height="4.5" rx="1.4" fill="currentColor" opacity="0.45" />
      </svg>
    );
  }
  if (mode === 'tree') {
    return (
      <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
        <rect x="3" y="2" width="13" height="5" rx="1.6" fill="currentColor" opacity="0.85" />
        <path d="M8 7V17H13M8 11.5H13" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="13" y="9.5" width="14" height="4" rx="1.2" fill="currentColor" opacity="0.5" />
        <rect x="13" y="15" width="17" height="4" rx="1.2" fill="currentColor" opacity="0.4" />
      </svg>
    );
  }
  if (mode === 'timeline') {
    return (
      <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
        <rect x="1.5" y="8" width="7" height="6" rx="1.6" fill="currentColor" opacity="0.85" />
        <path d="M8.5 11H31M15 11V6M25 11V16" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <rect x="11.5" y="2" width="9" height="4" rx="1.2" fill="currentColor" opacity="0.5" />
        <rect x="21" y="16" width="10" height="4" rx="1.2" fill="currentColor" opacity="0.45" />
      </svg>
    );
  }
  if (mode === 'fishbone') {
    return (
      <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
        <rect x="25" y="8" width="7.5" height="6" rx="2" fill="currentColor" opacity="0.85" />
        <path d="M3 11H25M12 11L7 4M20 11L15 4M12 11L7 18M20 11L15 18" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (mode === 'brace') {
    return (
      <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
        <rect x="2" y="8" width="8" height="6" rx="1.8" fill="currentColor" opacity="0.85" />
        <path d="M10 11Q14 11 14 7V5Q14 3 18 3M10 11Q14 11 14 15V17Q14 19 18 19" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <rect x="19" y="1.5" width="12" height="3.5" rx="1" fill="currentColor" opacity="0.45" />
        <rect x="19" y="17" width="12" height="3.5" rx="1" fill="currentColor" opacity="0.45" />
      </svg>
    );
  }
  return (
    <svg width="34" height="22" viewBox="0 0 34 22" fill="none" aria-hidden="true">
      <rect x="12" y="1.5" width="10" height="6" rx="2" fill="currentColor" opacity="0.85" />
      <path d="M17 7.5C17 11 7 11 7 15M17 7.5V15M17 7.5C17 11 27 11 27 15" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <rect x="3" y="15" width="8" height="5" rx="1.4" fill="currentColor" opacity="0.45" />
      <rect x="13" y="15" width="8" height="5" rx="1.4" fill="currentColor" opacity="0.45" />
      <rect x="23" y="15" width="8" height="5" rx="1.4" fill="currentColor" opacity="0.45" />
    </svg>
  );
}

function ShapeGlyph({ shape, compact = false }: { shape: NodeShape; compact?: boolean }) {
  const w = compact ? 18 : 24;
  const h = compact ? 12 : 14;
  if (shape === 'pill') {
    return (
      <svg width={w} height={h} viewBox="0 0 24 14" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="10" rx="5" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (shape === 'rect') {
    return (
      <svg width={w} height={h} viewBox="0 0 24 14" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    );
  }
  if (shape === 'underline') {
    return (
      <svg width={w} height={h} viewBox="0 0 24 14" fill="none" aria-hidden="true">
        <path d="M3 11H21" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M6 6.5H18" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.45" />
      </svg>
    );
  }
  return (
    <svg width={w} height={h} viewBox="0 0 24 14" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="20" height="10" rx="3.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function LineGlyph({ lineStyle }: { lineStyle: MindmapLineStyle }) {
  if (lineStyle === 'elbow') {
    return (
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
        <path d="M2 11H10V3H20" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (lineStyle === 'straight') {
    return (
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
        <path d="M2 11L20 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (lineStyle === 'tapered') {
    return (
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
        <path d="M2 9C9 9 12 3 20 2.6L20 3.6C13 4.2 10 12.2 2 13Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
      <path d="M2 11C10 11 11 3 20 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
