/**
 * Lumir 知识地图（Knowledge Atlas · Connected Papers × Google Maps 语义缩放版图）。
 *
 * 设计定位（与「自由白板」严格分工）：
 * - 白板 = 人工建构、自由拖拽与主观推演工作台；
 * - 知识地图 = 客观全息语义测绘仪：完全由语义向量与双链拓扑自动生成，禁止手工拖乱位置，
 *   忠实反映知识版图的自然聚落、跨界桥梁与孤岛盲区。
 *
 * 三套独立美术渲染引擎（一键实时切换，非简单换色）：
 * 1. `neural`（神经星图）：深空黑曜底 + 视差微星尘 + 体积星云光晕 + 渐变神经突触丝 + 流动光脉冲 + 恒星核心；
 * 2. `atlas`（测绘地形）：深海/浅海大陆架分层 + 分形 fBm 真实海岸线与浮雕阴影 + 分层等高线 + 航海虚线 + 罗盘玫瑰；
 * 3. `tech`（全息科技）：极坐标战术雷达圈 + 十字准星栅格 + 凸包防区斜纹扫描 + 数据包脉冲 + 棱角准星节点。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getStorageServices } from '@lumir/storage';
import { useApp } from '@/app/store';
import { OPEN_RESEARCH_ATLAS_EVENT, type OpenResearchAtlasDetail } from '@/app/events';
import { Icon } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { isModuleEnabled } from '@lumir/core/domain/modules';
import { isDarkThemeMode } from '@lumir/core/domain/themes';
import {
  ATLAS_TIER_SNAP_ZOOMS,
  ATLAS_ZOOM_MAX,
  ATLAS_ZOOM_MIN,
  buildKnowledgeAtlas,
  computeAtlasLayerAlphas,
  resolveAtlasZoomTier,
  type AtlasColorMode,
  type AtlasContinent,
  type AtlasEdge,
  type AtlasLayoutMode,
  type AtlasNode,
  type AtlasRegion,
  type AtlasVisualStyle,
  type AtlasZoomTier,
  type KnowledgeAtlasData,
} from '@lumir/core/extensions/knowledge-atlas/knowledgeAtlas';

const STYLE_STORAGE_KEY = 'lumir_knowledge_atlas_style_v1';

function loadSavedStyle(): AtlasVisualStyle {
  if (typeof window === 'undefined') return 'neural';
  try {
    const raw = getStorageServices().kv.getItem(STYLE_STORAGE_KEY);
    if (raw === 'neural' || raw === 'atlas' || raw === 'tech') return raw;
  } catch {
    /* ignore */
  }
  return 'neural';
}

// ---------------------------------------------------------------------------
// 三套视觉世界的精细配色体系
// ---------------------------------------------------------------------------

interface ContinentTone {
  /** 主发光/点缀色 */
  accent: string;
  /** RGB 三元组（便于动态拼 alpha） */
  rgb: [number, number, number];
  /** 测绘地形浅陆地 / 丘陵 / 高地色 */
  landLow: string;
  landMid: string;
  landHigh: string;
  /** 海岸线 / 边框色 */
  stroke: string;
  /** 大洲标题文字色 */
  label: string;
}

interface VisualWorldConfig {
  isDarkChrome: boolean;
  bgOuter: string;
  bgCenter: string;
  gridColor: string;
  gridText: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  cardBg: string;
  cardBorder: string;
  cardDivider: string;
  explicitLink: string;
  boardLink: string;
  semanticLink: string;
  focusGlow: string;
  recencyRamp: readonly [string, string, string, string];
  shallowSea?: string;
  coastShadow?: string;
  continents: readonly ContinentTone[];
}

const NEURAL_WORLD: VisualWorldConfig = {
  isDarkChrome: true,
  bgOuter: '#04070f',
  bgCenter: '#0d1629',
  gridColor: 'rgba(148, 179, 224, 0.055)',
  gridText: 'rgba(148, 179, 224, 0.28)',
  inkPrimary: '#f1f5f9',
  inkSecondary: '#cbd5e1',
  inkMuted: '#8193ad',
  cardBg: 'rgba(13, 20, 35, 0.93)',
  cardBorder: 'rgba(148, 179, 224, 0.20)',
  cardDivider: 'rgba(148, 179, 224, 0.12)',
  explicitLink: '#38bdf8',
  boardLink: '#34d399',
  semanticLink: '#fbbf24',
  focusGlow: '#7dd3fc',
  recencyRamp: ['#334155', '#0284c7', '#38bdf8', '#e0f2fe'],
  continents: [
    { accent: '#38bdf8', rgb: [56, 189, 248], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(56, 189, 248, 0.34)', label: '#bae6fd' },
    { accent: '#34d399', rgb: [52, 211, 153], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(52, 211, 153, 0.32)', label: '#a7f3d0' },
    { accent: '#a78bfa', rgb: [167, 139, 250], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(167, 139, 250, 0.34)', label: '#ddd6fe' },
    { accent: '#fbbf24', rgb: [251, 191, 36], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(251, 191, 36, 0.32)', label: '#fde68a' },
    { accent: '#fb7185', rgb: [251, 113, 133], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(251, 113, 133, 0.32)', label: '#fecdd3' },
    { accent: '#2dd4bf', rgb: [45, 212, 191], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(45, 212, 191, 0.32)', label: '#99f6e4' },
    { accent: '#818cf8', rgb: [129, 140, 248], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(129, 140, 248, 0.32)', label: '#c7d2fe' },
    { accent: '#f59e0b', rgb: [245, 158, 11], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(245, 158, 11, 0.30)', label: '#fed7aa' },
  ],
};

const TECH_WORLD: VisualWorldConfig = {
  isDarkChrome: true,
  bgOuter: '#04080e',
  bgCenter: '#091420',
  gridColor: 'rgba(0, 224, 255, 0.065)',
  gridText: 'rgba(0, 224, 255, 0.36)',
  inkPrimary: '#e6f6ff',
  inkSecondary: '#9ec5d8',
  inkMuted: '#5b8399',
  cardBg: 'rgba(7, 15, 25, 0.94)',
  cardBorder: 'rgba(0, 224, 255, 0.28)',
  cardDivider: 'rgba(0, 224, 255, 0.14)',
  explicitLink: '#00e5ff',
  boardLink: '#10f5a0',
  semanticLink: '#ffb020',
  focusGlow: '#00f0ff',
  recencyRamp: ['#1e3a4c', '#0284c7', '#00d4ff', '#d8fbff'],
  continents: [
    { accent: '#00e5ff', rgb: [0, 229, 255], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(0, 229, 255, 0.48)', label: '#7cf4ff' },
    { accent: '#10f5a0', rgb: [16, 245, 160], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(16, 245, 160, 0.44)', label: '#86fcd0' },
    { accent: '#ffb020', rgb: [255, 176, 32], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(255, 176, 32, 0.45)', label: '#ffd580' },
    { accent: '#b794ff', rgb: [183, 148, 255], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(183, 148, 255, 0.45)', label: '#dfd0ff' },
    { accent: '#ff5d8f', rgb: [255, 93, 143], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(255, 93, 143, 0.44)', label: '#ffb3ca' },
    { accent: '#38f8d6', rgb: [56, 248, 214], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(56, 248, 214, 0.44)', label: '#a6fdf0' },
    { accent: '#60a5fa', rgb: [96, 165, 250], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(96, 165, 250, 0.44)', label: '#bfdbfe' },
    { accent: '#a3e635', rgb: [163, 230, 53], landLow: '', landMid: '', landHigh: '', stroke: 'rgba(163, 230, 53, 0.42)', label: '#d9f99d' },
  ],
};

const ATLAS_LIGHT_WORLD: VisualWorldConfig = {
  isDarkChrome: false,
  bgOuter: '#c8dce7',
  bgCenter: '#dceaf1',
  shallowSea: 'rgba(240, 249, 253, 0.56)',
  coastShadow: 'rgba(32, 58, 76, 0.16)',
  gridColor: 'rgba(42, 74, 96, 0.10)',
  gridText: 'rgba(42, 74, 96, 0.46)',
  inkPrimary: '#1a242c',
  inkSecondary: '#3b4a56',
  inkMuted: '#5b6c7a',
  cardBg: '#fdfbf5',
  cardBorder: '#cfc6b4',
  cardDivider: '#e5dfd1',
  explicitLink: '#16658c',
  boardLink: '#1d7a5f',
  semanticLink: '#9c6b30',
  focusGlow: '#0369a1',
  recencyRamp: ['#b9b3a3', '#6ca4be', '#1c78a6', '#0a4a6e'],
  continents: [
    { accent: '#1d6fa0', rgb: [29, 111, 160], landLow: '#f2efe4', landMid: '#dde9e8', landHigh: '#c4dce0', stroke: '#5d869a', label: '#183f57' },
    { accent: '#257a5c', rgb: [37, 122, 92], landLow: '#f1f0e3', landMid: '#dcead9', landHigh: '#c2ddc0', stroke: '#5c8c72', label: '#194a38' },
    { accent: '#b36b28', rgb: [179, 107, 40], landLow: '#f6efe0', landMid: '#efe0c4', landHigh: '#e4cca4', stroke: '#a07c4f', label: '#5e3914' },
    { accent: '#6953a3', rgb: [105, 83, 163], landLow: '#f2eef4', landMid: '#e3dcf0', landHigh: '#d1c5e6', stroke: '#7d6ea3', label: '#382a5e' },
    { accent: '#a8475c', rgb: [168, 71, 92], landLow: '#f6eeec', landMid: '#eedbd9', landHigh: '#e2c3c0', stroke: '#a06a70', label: '#5e212e' },
    { accent: '#1e7d78', rgb: [30, 125, 120], landLow: '#edf2ee', landMid: '#d5e7e2', landHigh: '#bad9d1', stroke: '#548b84', label: '#144c49' },
    { accent: '#6d7c30', rgb: [109, 124, 48], landLow: '#f2f1e1', landMid: '#e3e4c5', landHigh: '#d1d5a8', stroke: '#7f894c', label: '#3d4617' },
    { accent: '#4f6278', rgb: [79, 98, 120], landLow: '#eff0f0', landMid: '#dfe4e8', landHigh: '#ccd4dc', stroke: '#6d7e90', label: '#2b3a4a' },
  ],
};

const ATLAS_DARK_WORLD: VisualWorldConfig = {
  isDarkChrome: true,
  bgOuter: '#081320',
  bgCenter: '#0f2235',
  shallowSea: 'rgba(56, 152, 198, 0.14)',
  coastShadow: 'rgba(0, 0, 0, 0.45)',
  gridColor: 'rgba(148, 197, 228, 0.08)',
  gridText: 'rgba(148, 197, 228, 0.36)',
  inkPrimary: '#edf3f8',
  inkSecondary: '#bfd0df',
  inkMuted: '#7e97ae',
  cardBg: 'rgba(16, 28, 42, 0.94)',
  cardBorder: 'rgba(120, 165, 196, 0.24)',
  cardDivider: 'rgba(120, 165, 196, 0.14)',
  explicitLink: '#38bdf8',
  boardLink: '#34d399',
  semanticLink: '#eab308',
  focusGlow: '#7dd3fc',
  recencyRamp: ['#475569', '#0284c7', '#38bdf8', '#bae6fd'],
  continents: [
    { accent: '#38bdf8', rgb: [56, 189, 248], landLow: '#182b3b', landMid: '#1f394e', landHigh: '#294c66', stroke: '#3e7396', label: '#bae6fd' },
    { accent: '#34d399', rgb: [52, 211, 153], landLow: '#162d2a', landMid: '#1d3c36', landHigh: '#264f46', stroke: '#387d6b', label: '#a7f3d0' },
    { accent: '#f59e0b', rgb: [245, 158, 11], landLow: '#2d261a', landMid: '#3d3320', landHigh: '#504227', stroke: '#8c6e37', label: '#fde68a' },
    { accent: '#a78bfa', rgb: [167, 139, 250], landLow: '#231e36', landMid: '#2f2748', landHigh: '#3d335d', stroke: '#6c5aa3', label: '#ddd6fe' },
    { accent: '#fb7185', rgb: [251, 113, 133], landLow: '#2e1d26', landMid: '#3f2632', landHigh: '#523040', stroke: '#8c4b62', label: '#fecdd3' },
    { accent: '#2dd4bf', rgb: [45, 212, 191], landLow: '#142c30', landMid: '#1b3c41', landHigh: '#234e54', stroke: '#367d85', label: '#99f6e4' },
    { accent: '#a3e635', rgb: [163, 230, 53], landLow: '#232b1a', landMid: '#303b22', landHigh: '#3e4d2b', stroke: '#6f8541', label: '#d9f99d' },
    { accent: '#94a3b8', rgb: [148, 163, 184], landLow: '#1d2530', landMid: '#273240', landHigh: '#334152', stroke: '#55677d', label: '#e2e8f0' },
  ],
};

function resolveWorld(
  style: AtlasVisualStyle,
  themeMode: string | undefined,
  customThemes?: readonly import('@lumir/core/domain/types').CustomThemeDefinition[],
): VisualWorldConfig {
  if (style === 'neural') return NEURAL_WORLD;
  if (style === 'tech') return TECH_WORLD;
  return isDarkThemeMode(themeMode, customThemes) ? ATLAS_DARK_WORLD : ATLAS_LIGHT_WORLD;
}

function rgba(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function interpolateHex(a: string, b: string, t: number): string {
  const clamp = Math.max(0, Math.min(1, t));
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const r = Math.round(((pa >> 16) & 255) + (((pb >> 16) & 255) - ((pa >> 16) & 255)) * clamp);
  const g = Math.round(((pa >> 8) & 255) + (((pb >> 8) & 255) - ((pa >> 8) & 255)) * clamp);
  const bl = Math.round((pa & 255) + ((pb & 255) - (pa & 255)) * clamp);
  return `rgb(${r}, ${g}, ${bl})`;
}

function recencyColor(norm: number, ramp: readonly [string, string, string, string]): string {
  const clamped = Math.max(0, Math.min(1, norm));
  const scaled = clamped * 3;
  const idx = Math.min(2, Math.floor(scaled));
  return interpolateHex(ramp[idx], ramp[idx + 1], scaled - idx);
}

interface ScreenBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function boxesOverlap(a: ScreenBox, b: ScreenBox, pad = 4): boolean {
  return !(a.x2 + pad < b.x1 || a.x1 - pad > b.x2 || a.y2 + pad < b.y1 || a.y1 - pad > b.y2);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawChamferRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cut: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + w - cut, y);
  ctx.lineTo(x + w, y + cut);
  ctx.lineTo(x + w, y + h - cut);
  ctx.lineTo(x + w - cut, y + h);
  ctx.lineTo(x + cut, y + h);
  ctx.lineTo(x, y + h - cut);
  ctx.lineTo(x, y + cut);
  ctx.closePath();
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  if (!text) return [];
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current.length > 0) {
      lines.push(current);
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
        return lines;
      }
      current = ch === ' ' ? '' : ch;
    } else {
      current = next;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

function formatDateCompact(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function quadPoint(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number,
): [number, number] {
  const mt = 1 - t;
  return [mt * mt * x0 + 2 * mt * t * cx + t * t * x1, mt * mt * y0 + 2 * mt * t * cy + t * t * y1];
}

// 预生成 150 颗确定性深空背景微星（零随机抖动）
const AMBIENT_STARS = Array.from({ length: 150 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  const s2 = Math.sin(i * 93.9898 + 11.417) * 28461.2191;
  const s3 = Math.sin(i * 45.164 + 63.726) * 19532.8713;
  return {
    u: s1 - Math.floor(s1),
    v: s2 - Math.floor(s2),
    size: 0.65 + (s3 - Math.floor(s3)) * 1.35,
    alpha: 0.16 + ((i * 29) % 100) / 210,
    phase: (i * 0.73) % (Math.PI * 2),
  };
});

interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

interface FlyAnimation {
  startX: number;
  startY: number;
  startZoom: number;
  targetX: number;
  targetY: number;
  targetZoom: number;
  startTime: number;
  duration: number;
}

interface CanvasHitTargets {
  nodes: Array<{ node: AtlasNode; sx: number; sy: number; rx: number; ry: number; isCard: boolean }>;
  continents: Array<{ continent: AtlasContinent; box: ScreenBox }>;
  regions: Array<{ region: AtlasRegion; box: ScreenBox }>;
}

const TIER_META: Record<
  AtlasZoomTier,
  { zh: string; en: string; shortZh: string; shortEn: string; descZh: string; descEn: string }
> = {
  1: {
    zh: 'L1 大陆版图',
    en: 'L1 Macro',
    shortZh: '大陆',
    shortEn: 'Macro',
    descZh: '宏观知识板块 · 跨界主干通路',
    descEn: 'Knowledge continents & macro highways',
  },
  2: {
    zh: 'L2 区域群落',
    en: 'L2 Regions',
    shortZh: '区域',
    shortEn: 'Region',
    descZh: '主题子群落 · 核心地标笔记',
    descEn: 'Sub-topic districts & landmark notes',
  },
  3: {
    zh: 'L3 知识节点',
    en: 'L3 Nodes',
    shortZh: '节点',
    shortEn: 'Local',
    descZh: '节点网络 · 显式双链与语义突触',
    descEn: 'All notes, explicit links & semantic synapses',
  },
  4: {
    zh: 'L4 卡片明细',
    en: 'L4 Detail',
    shortZh: '明细',
    shortEn: 'Detail',
    descZh: '笔记摘要与章节大纲直读',
    descEn: 'Inline excerpts & heading outlines',
  },
};

export function KnowledgeAtlasView({
  initialLibraryId = null,
  initialFocusCardId = null,
  initialLayoutMode,
}: {
  initialLibraryId?: string | null;
  initialFocusCardId?: string | null;
  initialLayoutMode?: AtlasLayoutMode;
} = {}) {
  const { state, actions, view } = useApp();
  const { lang, t } = useI18n();

  const [visualStyle, setVisualStyle] = useState<AtlasVisualStyle>(loadSavedStyle);
  const [libraryFilter, setLibraryFilter] = useState<string>(initialLibraryId ?? '');
  const [layoutMode, setLayoutMode] = useState<AtlasLayoutMode>(initialLayoutMode ?? 'semantic');
  useEffect(() => {
    if (initialLayoutMode) setLayoutMode(initialLayoutMode);
  }, [initialLayoutMode]);
  const [colorMode, setColorMode] = useState<AtlasColorMode>('continent');
  const [search, setSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);

  const [showTerrain, setShowTerrain] = useState(true);
  const [showExplicitEdges, setShowExplicitEdges] = useState(true);
  const [showSemanticEdges, setShowSemanticEdges] = useState(true);
  const [showPulses, setShowPulses] = useState(true);
  const [showMinimap, setShowMinimap] = useState(true);

  const [controlsOpen, setControlsOpen] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialFocusCardId ?? null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [zoomValue, setZoomValue] = useState(0.5);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const controlsMenuRef = useRef<HTMLDivElement | null>(null);
  const directoryRef = useRef<HTMLDivElement | null>(null);
  const cameraControlsRef = useRef<{
    flyTo: (worldX: number, worldY: number, targetZoom: number) => void;
    zoomBy: (factor: number) => void;
    snapToTier: (tier: AtlasZoomTier) => void;
    fitAll: () => void;
    fitContinent: (continent: AtlasContinent) => void;
  } | null>(null);

  const selectVisualStyle = (next: AtlasVisualStyle) => {
    setVisualStyle(next);
    try {
      getStorageServices().kv.setItem(STYLE_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (initialLibraryId !== undefined) setLibraryFilter(initialLibraryId ?? '');
  }, [initialLibraryId]);

  useEffect(() => {
    if (initialFocusCardId) setSelectedNodeId(initialFocusCardId);
  }, [initialFocusCardId]);

  useEffect(() => {
    if (!controlsOpen && !directoryOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (controlsOpen && controlsMenuRef.current && !controlsMenuRef.current.contains(target)) {
        setControlsOpen(false);
      }
      if (directoryOpen && directoryRef.current && !directoryRef.current.contains(target)) {
        setDirectoryOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [controlsOpen, directoryOpen]);

  const atlas = useMemo<KnowledgeAtlasData>(
    () =>
      buildKnowledgeAtlas(state.db, {
        libraryId: libraryFilter || null,
        layoutMode,
        maxNodes: 360,
        aiSettings: state.db.prefs.ai,
      }),
    [state.db, libraryFilter, layoutMode],
  );

  const nodeById = useMemo(() => new Map(atlas.nodes.map((n) => [n.id, n])), [atlas.nodes]);
  const continentById = useMemo(() => new Map(atlas.continents.map((c) => [c.id, c])), [atlas.continents]);
  const regionById = useMemo(() => new Map(atlas.regions.map((r) => [r.id, r])), [atlas.regions]);

  useEffect(() => {
    if (selectedNodeId && !nodeById.has(selectedNodeId)) setSelectedNodeId(null);
  }, [selectedNodeId, nodeById]);

  useEffect(() => {
    if (!initialFocusCardId) return;
    const node = nodeById.get(initialFocusCardId);
    if (node) {
      window.requestAnimationFrame(() => {
        cameraControlsRef.current?.flyTo(node.x, node.y, 1.68);
      });
    }
  }, [initialFocusCardId, nodeById]);

  // 键盘快捷键：1-4 切粒度、+ / - 缩放、0 适配全图、/ 聚焦搜索、Esc 取消聚焦
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
      if (e.key === 'Escape') {
        if (controlsOpen) {
          setControlsOpen(false);
          return;
        }
        if (directoryOpen) {
          setDirectoryOpen(false);
          return;
        }
        if (searchFocused) {
          setSearchFocused(false);
          searchInputRef.current?.blur();
          return;
        }
        if (selectedNodeId) setSelectedNodeId(null);
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        cameraControlsRef.current?.zoomBy(1.26);
      } else if (e.key === '-') {
        e.preventDefault();
        cameraControlsRef.current?.zoomBy(0.79);
      } else if (e.key === '0') {
        e.preventDefault();
        cameraControlsRef.current?.fitAll();
      } else if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
        e.preventDefault();
        cameraControlsRef.current?.snapToTier(Number(e.key) as AtlasZoomTier);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controlsOpen, directoryOpen, searchFocused, selectedNodeId]);

  const world = resolveWorld(visualStyle, state.db.prefs.themeMode, state.db.prefs.customThemes);
  const darkHud = world.isDarkChrome;
  const activeTier = resolveAtlasZoomTier(zoomValue);

  // 自适应明暗悬浮 HUD 样式类（让深空/科技画布与地形画布的浮层浑然一体）
  const hudPill = darkHud
    ? 'border-white/12 bg-[#0b1220]/84 text-slate-100 shadow-[0_12px_36px_rgba(0,0,0,0.48)] backdrop-blur-xl'
    : 'border-[#c6d3dc]/90 bg-[#fcfbf7]/90 text-[#1b242c] shadow-[0_8px_28px_rgba(24,42,56,0.12)] backdrop-blur-xl';
  const hudPopover = darkHud
    ? 'border-white/14 bg-[#0c1424]/95 text-slate-100 shadow-[0_20px_48px_rgba(0,0,0,0.62)] backdrop-blur-xl'
    : 'border-[#c6d3dc] bg-[#fdfcf8]/96 text-[#1b242c] shadow-[0_16px_42px_rgba(24,42,56,0.18)] backdrop-blur-xl';
  const hudSubtleBtn = darkHud
    ? 'text-slate-300 hover:bg-white/10 hover:text-white'
    : 'text-[#445462] hover:bg-[#e8eff4] hover:text-[#111920]';
  const hudMutedText = darkHud ? 'text-slate-400' : 'text-[#5b6c7a]';
  const hudDivider = darkHud ? 'bg-white/12' : 'bg-[#d4dfe6]';
  const hudActiveSeg = darkHud
    ? 'bg-sky-500/22 text-sky-200 ring-1 ring-sky-400/35'
    : 'bg-[#174866] text-white shadow-xs';

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return { continents: [] as AtlasContinent[], nodes: [] as AtlasNode[] };
    const matchedContinents = atlas.continents
      .filter((c) => c.label.toLowerCase().includes(q) || c.keywords.some((k) => k.toLowerCase().includes(q)))
      .slice(0, 3);
    const matchedNodes = atlas.nodes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.tags.some((tg) => tg.toLowerCase().includes(q.replace(/^#/, ''))) ||
          n.excerpt.toLowerCase().includes(q),
      )
      .sort((a, b) => b.importance - a.importance)
      .slice(0, 7);
    return { continents: matchedContinents, nodes: matchedNodes };
  }, [atlas.continents, atlas.nodes, search]);

  const selectedNode = selectedNodeId ? (nodeById.get(selectedNodeId) ?? null) : null;
  const hoveredNode = hoveredNodeId ? (nodeById.get(hoveredNodeId) ?? null) : null;

  const selectedExplicitLinks = useMemo(() => {
    if (!selectedNode) return [] as Array<{ node: AtlasNode; kind: AtlasEdge['kind']; label?: string }>;
    const out: Array<{ node: AtlasNode; kind: AtlasEdge['kind']; label?: string }> = [];
    const seen = new Set<string>();
    for (const edge of atlas.edges) {
      if (edge.kind === 'semantic') continue;
      const otherId =
        edge.source === selectedNode.id ? edge.target : edge.target === selectedNode.id ? edge.source : null;
      if (!otherId || seen.has(otherId)) continue;
      const other = nodeById.get(otherId);
      if (!other) continue;
      seen.add(otherId);
      out.push({ node: other, kind: edge.kind, label: edge.label });
    }
    return out;
  }, [atlas.edges, nodeById, selectedNode]);

  const selectedUnlinkedSemantic = useMemo(() => {
    if (!selectedNode) return [];
    return selectedNode.semanticNeighbors
      .filter((nb) => !nb.isExplicitlyLinked)
      .map((nb) => ({ ...nb, node: nodeById.get(nb.cardId) }))
      .filter((item): item is typeof item & { node: AtlasNode } => Boolean(item.node));
  }, [nodeById, selectedNode]);

  const focusNodeOnMap = useCallback(
    (node: AtlasNode, targetZoom = 1.68) => {
      setSelectedNodeId(node.id);
      cameraControlsRef.current?.flyTo(node.x, node.y, Math.max(zoomValue, targetZoom));
    },
    [zoomValue],
  );

  const selectedContinent = selectedNode ? continentById.get(selectedNode.continentId) : undefined;
  const selectedRegion = selectedNode ? regionById.get(selectedNode.regionId) : undefined;
  const activeFilterCount =
    Number(Boolean(libraryFilter)) +
    Number(layoutMode !== 'semantic') +
    Number(colorMode !== 'continent');

  return (
    <section
      aria-label={t('知识地图', 'Knowledge Atlas')}
      data-knowledge-atlas="true"
      data-atlas-style={visualStyle}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* 左上角：极简聚光灯搜索 + 版图目录 + 筛选与图层控制（零原生下拉框堆砌） */}
        <div
          className={cn(
            'absolute left-3 top-3 z-20 flex items-center gap-1 rounded-full border p-1 transition-colors',
            hudPill,
          )}
        >
          {/* 搜索定位 */}
          <div className="relative">
            <div className="flex h-7 items-center gap-1.5 rounded-full px-2.5">
              <Icon name="search" className={cn('h-3.5 w-3.5 shrink-0', hudMutedText)} />
              <input
                ref={searchInputRef}
                value={search}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => window.setTimeout(() => setSearchFocused(false), 160)}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    if (searchResults.nodes.length > 0) {
                      focusNodeOnMap(searchResults.nodes[0], 1.72);
                      setSearchFocused(false);
                    } else if (searchResults.continents.length > 0) {
                      cameraControlsRef.current?.fitContinent(searchResults.continents[0]);
                      setSearchFocused(false);
                    }
                  }
                }}
                placeholder={t('定位知识、板块或 #标签…', 'Locate note, continent, #tag…')}
                aria-label={t('在知识地图中搜索定位', 'Search Knowledge Atlas')}
                className={cn(
                  'w-36 bg-transparent text-[12px] outline-none sm:w-44',
                  darkHud ? 'text-slate-100 placeholder:text-slate-400/75' : 'text-[#18222a] placeholder:text-[#6a7c8a]',
                )}
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label={t('清空搜索', 'Clear search')}
                  className={cn('grid h-4 w-4 place-items-center rounded-full', hudSubtleBtn)}
                >
                  <Icon name="close" className="h-2.5 w-2.5" />
                </button>
              ) : (
                <kbd
                  className={cn(
                    'hidden rounded px-1 font-mono text-[9.5px] sm:inline',
                    darkHud ? 'bg-white/8 text-slate-400' : 'bg-[#e6eef3] text-[#556775]',
                  )}
                >
                  /
                </kbd>
              )}
            </div>

            {searchFocused &&
            search.trim().length > 0 &&
            (searchResults.continents.length > 0 || searchResults.nodes.length > 0) ? (
              <div
                className={cn(
                  'animate-pop-in absolute left-0 top-full z-50 mt-2 w-72 overflow-hidden rounded-2xl border p-1.5',
                  hudPopover,
                )}
              >
                {searchResults.continents.length > 0 ? (
                  <div className="mb-1">
                    <div className={cn('px-2 py-1 text-[10px] font-semibold tracking-wider', hudMutedText)}>
                      {t('知识板块', 'Continents')}
                    </div>
                    {searchResults.continents.map((cont) => (
                      <button
                        key={cont.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          cameraControlsRef.current?.fitContinent(cont);
                          setSearchFocused(false);
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] transition-colors',
                          hudSubtleBtn,
                        )}
                      >
                        <span className="truncate font-medium">{cont.label}</span>
                        <span className={cn('shrink-0 font-mono text-[10.5px]', hudMutedText)}>
                          {cont.cardIds.length}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}

                {searchResults.nodes.length > 0 ? (
                  <div>
                    <div className={cn('px-2 py-1 text-[10px] font-semibold tracking-wider', hudMutedText)}>
                      {t('知识卡片', 'Notes')}
                    </div>
                    {searchResults.nodes.map((node) => (
                      <button
                        key={node.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          focusNodeOnMap(node, 1.72);
                          setSearchFocused(false);
                        }}
                        className={cn(
                          'flex w-full flex-col rounded-xl px-2.5 py-1.5 text-left transition-colors',
                          hudSubtleBtn,
                        )}
                      >
                        <span className="truncate text-[12px] font-medium">{node.title}</span>
                        <span className={cn('truncate text-[10.5px]', hudMutedText)}>
                          {continentById.get(node.continentId)?.label ?? node.libraryTitle}
                          {node.tags.length > 0 ? ` · #${node.tags[0]}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <span className={cn('h-4 w-px', hudDivider)} aria-hidden="true" />

          {/* 版图目录按钮 */}
          <div ref={directoryRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setDirectoryOpen((prev) => !prev);
                setControlsOpen(false);
              }}
              aria-expanded={directoryOpen}
              className={cn(
                'press inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors',
                directoryOpen ? hudActiveSeg : hudSubtleBtn,
              )}
            >
              <Icon name="map" className="h-3.5 w-3.5 opacity-85" />
              <span>{t('目录', 'Index')}</span>
              <span className="font-mono text-[10px] tabular-nums opacity-70">{atlas.continents.length}</span>
            </button>

            {directoryOpen ? (
              <div
                className={cn(
                  'animate-pop-in absolute left-0 top-full z-50 mt-2 max-h-[64vh] w-72 overflow-y-auto rounded-2xl border p-2',
                  hudPopover,
                )}
              >
                <div className="mb-1.5 flex items-center justify-between px-1.5">
                  <span className={cn('text-[11px] font-semibold', hudMutedText)}>
                    {t('知识大洲与区域', 'Continents & Regions')}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      cameraControlsRef.current?.fitAll();
                      setDirectoryOpen(false);
                    }}
                    className={cn(
                      'rounded-md px-1.5 py-0.5 text-[10.5px] font-medium',
                      darkHud ? 'text-sky-300 hover:bg-sky-500/15' : 'text-[#174866] hover:bg-[#e5eff5]',
                    )}
                  >
                    {t('回到全览', 'Overview')}
                  </button>
                </div>
                <div className="space-y-1.5">
                  {atlas.continents.map((cont, idx) => {
                    const tone = world.continents[cont.colorIndex % world.continents.length];
                    const subRegs = cont.regionIds
                      .map((id) => regionById.get(id))
                      .filter((r): r is AtlasRegion => Boolean(r));
                    return (
                      <div
                        key={cont.id}
                        className={cn(
                          'rounded-xl border p-1.5',
                          darkHud ? 'border-white/8 bg-white/[0.03]' : 'border-[#dde5eb] bg-[#f7f9fa]',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            cameraControlsRef.current?.fitContinent(cont);
                            setDirectoryOpen(false);
                          }}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors',
                            hudSubtleBtn,
                          )}
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: tone.accent,
                              boxShadow: visualStyle !== 'atlas' ? `0 0 8px ${tone.accent}` : undefined,
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-semibold">
                              {visualStyle === 'tech' ? `SEC-${String(idx + 1).padStart(2, '0')} ` : ''}
                              {cont.label}
                            </div>
                            {cont.subtitle ? (
                              <div className={cn('truncate text-[10.5px]', hudMutedText)}>{cont.subtitle}</div>
                            ) : null}
                          </div>
                          <span className={cn('shrink-0 font-mono text-[10.5px] tabular-nums', hudMutedText)}>
                            {cont.cardIds.length}
                          </span>
                        </button>
                        {subRegs.length > 1 ? (
                          <div className="mt-1 flex flex-wrap gap-1 pl-5 pr-1">
                            {subRegs.map((reg) => (
                              <button
                                key={reg.id}
                                type="button"
                                onClick={() => {
                                  cameraControlsRef.current?.flyTo(reg.cx, reg.cy, 1.52);
                                  setDirectoryOpen(false);
                                }}
                                className={cn(
                                  'rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors',
                                  darkHud
                                    ? 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-sky-400/40 hover:text-sky-200'
                                    : 'border-[#d4dfe6] bg-white text-[#41515e] hover:border-[#174866] hover:text-[#174866]',
                                )}
                              >
                                {reg.label}
                                <span className="ml-1 font-mono text-[9.5px] opacity-65">
                                  {reg.cardIds.length}
                                </span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* 筛选与图层综合弹窗（替代 4 个原生 select） */}
          <div ref={controlsMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setControlsOpen((prev) => !prev);
                setDirectoryOpen(false);
              }}
              aria-expanded={controlsOpen}
              data-atlas-layers-toggle="true"
              className={cn(
                'press inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors',
                controlsOpen || activeFilterCount > 0 ? hudActiveSeg : hudSubtleBtn,
              )}
            >
              <Icon name="layers" className="h-3.5 w-3.5 opacity-85" />
              <span>{t('视图与图层', 'View')}</span>
              {activeFilterCount > 0 ? (
                <span className="font-mono text-[10px] tabular-nums">{activeFilterCount}</span>
              ) : null}
            </button>

            {controlsOpen ? (
              <div
                className={cn(
                  'animate-pop-in absolute left-0 top-full z-50 mt-2 w-72 space-y-3 rounded-2xl border p-3 text-[12px]',
                  hudPopover,
                )}
              >
                {/* 范围筛选 */}
                <div>
                  <div className={cn('mb-1.5 text-[10.5px] font-semibold tracking-wider', hudMutedText)}>
                    {t('知识范围', 'Scope')}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => setLibraryFilter('')}
                      className={cn(
                        'rounded-lg px-2 py-1 text-[11px] font-medium transition-colors',
                        !libraryFilter ? hudActiveSeg : hudSubtleBtn,
                      )}
                    >
                      {t('全部主库', 'All')}
                    </button>
                    {view.libraries.map((lib) => (
                      <button
                        key={lib.id}
                        type="button"
                        onClick={() => setLibraryFilter(lib.id)}
                        className={cn(
                          'rounded-lg px-2 py-1 text-[11px] font-medium transition-colors',
                          libraryFilter === lib.id ? hudActiveSeg : hudSubtleBtn,
                        )}
                      >
                        {lib.icon} {lib.title}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 空间分布算法 */}
                <div>
                  <div className={cn('mb-1.5 text-[10.5px] font-semibold tracking-wider', hudMutedText)}>
                    {t('空间分布算法', 'Projection')}
                  </div>
                  <div
                    className={cn(
                      'grid grid-cols-3 gap-1 rounded-xl p-0.5',
                      darkHud ? 'bg-white/[0.05]' : 'bg-[#eaf0f4]',
                    )}
                  >
                    {(
                      [
                        { id: 'semantic', zh: '语义地形', en: 'Semantic' },
                        { id: 'topology', zh: '关系拓扑', en: 'Links' },
                        { id: 'library', zh: '主库版图', en: 'Library' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setLayoutMode(opt.id)}
                        className={cn(
                          'rounded-lg py-1 text-[11px] font-medium transition-colors',
                          layoutMode === opt.id ? hudActiveSeg : hudSubtleBtn,
                        )}
                      >
                        {lang === 'en' ? opt.en : opt.zh}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 节点着色维度 */}
                <div>
                  <div className={cn('mb-1.5 text-[10.5px] font-semibold tracking-wider', hudMutedText)}>
                    {t('着色维度', 'Color By')}
                  </div>
                  <div
                    className={cn(
                      'grid grid-cols-3 gap-1 rounded-xl p-0.5',
                      darkHud ? 'bg-white/[0.05]' : 'bg-[#eaf0f4]',
                    )}
                  >
                    {(
                      [
                        { id: 'continent', zh: '知识板块', en: 'Cluster' },
                        { id: 'library', zh: '所属主库', en: 'Library' },
                        { id: 'recency', zh: '时序热度', en: 'Recency' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setColorMode(opt.id)}
                        className={cn(
                          'rounded-lg py-1 text-[11px] font-medium transition-colors',
                          colorMode === opt.id ? hudActiveSeg : hudSubtleBtn,
                        )}
                      >
                        {lang === 'en' ? opt.en : opt.zh}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 图层开关 */}
                <div className={cn('space-y-1 border-t pt-2.5', darkHud ? 'border-white/10' : 'border-[#dce5eb]')}>
                  <label className="flex cursor-pointer items-center justify-between rounded-lg px-1.5 py-1">
                    <span>
                      {visualStyle === 'neural'
                        ? t('星云光晕与轮廓', 'Nebula glow fields')
                        : visualStyle === 'tech'
                          ? t('战术防区多边形', 'Tactical sector hulls')
                          : t('分形地形等高线', 'Relief coastlines & contours')}
                    </span>
                    <input
                      type="checkbox"
                      checked={showTerrain}
                      onChange={(e) => setShowTerrain(e.target.checked)}
                      className="accent-sky-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between rounded-lg px-1.5 py-1">
                    <span>{t('显式双链 / 白板连线', 'Explicit & board links')}</span>
                    <input
                      type="checkbox"
                      checked={showExplicitEdges}
                      onChange={(e) => setShowExplicitEdges(e.target.checked)}
                      className="accent-sky-500"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between rounded-lg px-1.5 py-1">
                    <span>{t('语义近邻突触', 'Semantic similarity bridges')}</span>
                    <input
                      type="checkbox"
                      checked={showSemanticEdges}
                      onChange={(e) => setShowSemanticEdges(e.target.checked)}
                      className="accent-sky-500"
                    />
                  </label>
                  {visualStyle !== 'atlas' ? (
                    <label className="flex cursor-pointer items-center justify-between rounded-lg px-1.5 py-1">
                      <span>{t('神经 / 数据流动态脉冲', 'Live signal impulses')}</span>
                      <input
                        type="checkbox"
                        checked={showPulses}
                        onChange={(e) => setShowPulses(e.target.checked)}
                        className="accent-sky-500"
                      />
                    </label>
                  ) : null}
                  <label className="flex cursor-pointer items-center justify-between rounded-lg px-1.5 py-1">
                    <span>{t('左下角鹰眼缩略图', 'Radar minimap')}</span>
                    <input
                      type="checkbox"
                      checked={showMinimap}
                      onChange={(e) => setShowMinimap(e.target.checked)}
                      className="accent-sky-500"
                    />
                  </label>
                </div>

                {/* 语义引擎状态 */}
                <div className={cn('border-t pt-2.5', darkHud ? 'border-white/10' : 'border-[#dce5eb]')}>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className={hudMutedText}>{t('测绘引擎', 'Semantic Engine')}</span>
                    <span
                      className={cn(
                        'rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium',
                        atlas.semanticEngine === 'neural'
                          ? 'bg-emerald-500/18 text-emerald-400'
                          : darkHud
                            ? 'bg-white/8 text-slate-300'
                            : 'bg-[#e8eff4] text-[#445462]',
                      )}
                    >
                      {atlas.semanticEngine === 'neural'
                        ? t(`神经向量 ${Math.round(atlas.neuralCoverage * 100)}%`, `Neural ${Math.round(atlas.neuralCoverage * 100)}%`)
                        : t('离线 TF-IDF', 'Offline TF-IDF')}
                    </span>
                  </div>
                  {atlas.semanticEngine !== 'neural' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setControlsOpen(false);
                        actions.openSettingsSection('ai');
                      }}
                      className={cn(
                        'mt-2 w-full rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition-colors',
                        darkHud
                          ? 'border-sky-400/25 bg-sky-500/12 text-sky-200 hover:bg-sky-500/20'
                          : 'border-[#c6d6e2] bg-[#f2f7fa] text-[#165378] hover:bg-[#e5f0f7]',
                      )}
                    >
                      {t('在 AI 设置中启用神经向量增强…', 'Enable Neural Embeddings in AI Settings…')}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          {isModuleEnabled(state.db.prefs, 'research_atlas') ? (
            <>
              <span className={cn('mx-0.5 h-4 w-px', hudDivider)} />
              <button
                type="button"
                data-atlas-research-btn="true"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent<OpenResearchAtlasDetail>(OPEN_RESEARCH_ATLAS_EVENT, {
                      detail: { libraryId: libraryFilter || null },
                    }),
                  )
                }
                title={t('自动抓取学术文献与网页资料，在临时知识地图中聚合预览', 'Explore literature & web sources in a temporary Connected-Papers atlas')}
                className={cn(
                  'press inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors',
                  darkHud
                    ? 'bg-sky-500/18 text-sky-200 hover:bg-sky-500/28'
                    : 'bg-[#174866]/10 text-[#144766] hover:bg-[#174866]/18',
                )}
              >
                <Icon name="compass" className="h-3.5 w-3.5" />
                <span>{t('文献探索', 'Explore')}</span>
              </button>
            </>
          ) : null}
        </div>

        {/* 顶部居中：三套视觉世界一键切换胶囊（神经星图 · 测绘地形 · 科技全息） */}
        <div
          role="radiogroup"
          aria-label={t('知识地图视觉风格', 'Atlas visual style')}
          data-atlas-style-switcher="true"
          className={cn(
            'absolute left-1/2 top-3 z-20 hidden -translate-x-1/2 items-center gap-0.5 rounded-full border p-1 transition-colors lg:flex',
            hudPill,
          )}
        >
          {(
            [
              { id: 'neural', zh: '神经星图', en: 'Neural', dot: '#38bdf8' },
              { id: 'atlas', zh: '测绘地形', en: 'Cartographic', dot: '#257a5c' },
              { id: 'tech', zh: '全息科技', en: 'Tactical HUD', dot: '#00e5ff' },
            ] as const
          ).map((item) => {
            const active = visualStyle === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-atlas-style-btn={item.id}
                onClick={() => selectVisualStyle(item.id)}
                className={cn(
                  'press inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium transition-all',
                  active ? hudActiveSeg : hudSubtleBtn,
                )}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor: active && !darkHud ? '#ffffff' : item.dot,
                    boxShadow: active && darkHud ? `0 0 8px ${item.dot}` : undefined,
                  }}
                />
                <span>{lang === 'en' ? item.en : item.zh}</span>
              </button>
            );
          })}
        </div>

        {/* 窄屏风格切换（当顶中隐藏时显示在左侧栏右侧） */}
        <div
          className={cn(
            'absolute left-3 top-[52px] z-20 flex items-center gap-0.5 rounded-full border p-0.5 lg:hidden',
            hudPill,
          )}
        >
          {(
            [
              { id: 'neural', zh: '星图', en: 'Neural' },
              { id: 'atlas', zh: '地形', en: 'Map' },
              { id: 'tech', zh: '科技', en: 'Tech' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => selectVisualStyle(item.id)}
              className={cn(
                'rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
                visualStyle === item.id ? hudActiveSeg : hudSubtleBtn,
              )}
            >
              {lang === 'en' ? item.en : item.zh}
            </button>
          ))}
        </div>

        {/* 主画布 */}
        {atlas.nodes.length === 0 ? (
          <div className="grid flex-1 place-items-center bg-stage/60 p-8">
            <EmptyState
              icon={<Icon name="map" className="h-6 w-6" />}
              title={t('暂无可绘制的知识版图', 'No notes to map yet')}
              description={t(
                '记录几篇笔记或切换为「全部主库」，知识地图会自动按语义相似度生成全景星图与地形。',
                'Capture a few notes or switch to All Libraries to generate your semantic knowledge atlas.',
              )}
            />
          </div>
        ) : (
          <AtlasCanvas
            atlas={atlas}
            visualStyle={visualStyle}
            colorMode={colorMode}
            searchQuery={search}
            showTerrain={showTerrain}
            showExplicitEdges={showExplicitEdges}
            showSemanticEdges={showSemanticEdges}
            showPulses={showPulses}
            showMinimap={showMinimap}
            selectedNodeId={selectedNodeId}
            hoveredNodeId={hoveredNodeId}
            themeKey={state.db.prefs.themeMode ?? 'light'}
            lang={lang}
            controlsRef={cameraControlsRef}
            onZoomChange={setZoomValue}
            onHoverNode={setHoveredNodeId}
            onSelectNode={setSelectedNodeId}
            onOpenNode={(cardId, full) => actions.openEditor(cardId, full ? 'full' : 'peek')}
          />
        )}

        {/* 右上角：Connected Papers 聚焦雷达检视卡 */}
        {selectedNode ? (
          <aside
            aria-label={t('知识节点详情与语义关联', 'Selected node inspector')}
            data-atlas-inspector="true"
            className={cn(
              'animate-pop-in absolute right-3 top-3 z-20 flex max-h-[calc(100%-86px)] w-[310px] flex-col overflow-hidden rounded-2xl border',
              hudPopover,
            )}
          >
            <div
              className={cn(
                'flex items-center justify-between gap-2 border-b px-3.5 py-2.5',
                darkHud ? 'border-white/10 bg-white/[0.03]' : 'border-[#e0e7ec] bg-[#f4f7f9]',
              )}
            >
              <div className={cn('flex min-w-0 items-center gap-1 text-[11px]', hudMutedText)}>
                {selectedContinent ? (
                  <button
                    type="button"
                    onClick={() => cameraControlsRef.current?.fitContinent(selectedContinent)}
                    className={cn('truncate rounded px-1 py-0.5', hudSubtleBtn)}
                  >
                    {selectedContinent.label}
                  </button>
                ) : null}
                {selectedRegion && selectedRegion.label !== selectedContinent?.label ? (
                  <>
                    <span className="opacity-45">›</span>
                    <button
                      type="button"
                      onClick={() => cameraControlsRef.current?.flyTo(selectedRegion.cx, selectedRegion.cy, 1.52)}
                      className={cn('truncate rounded px-1 py-0.5', hudSubtleBtn)}
                    >
                      {selectedRegion.label}
                    </button>
                  </>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setSelectedNodeId(null)}
                aria-label={t('取消聚焦节点', 'Clear selected node')}
                className={cn('grid h-6 w-6 shrink-0 place-items-center rounded-lg', hudSubtleBtn)}
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
              <div>
                <h3 className="text-[14px] font-semibold leading-snug">{selectedNode.title}</h3>
                <div className={cn('mt-1 flex flex-wrap items-center gap-1.5 text-[11px]', hudMutedText)}>
                  <span>
                    {selectedNode.libraryIcon} {selectedNode.libraryTitle}
                  </span>
                  {selectedNode.folderTitle ? <span>· {selectedNode.folderTitle}</span> : null}
                  <span className="font-mono tabular-nums">· {formatDateCompact(selectedNode.updatedAt)}</span>
                </div>
                {selectedNode.tags.length > 0 ? (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {selectedNode.tags.slice(0, 5).map((tag) => (
                      <span
                        key={tag}
                        className={cn(
                          'rounded-md px-1.5 py-0.5 text-[10.5px] font-medium',
                          darkHud ? 'bg-sky-500/16 text-sky-300' : 'bg-[#e6f1f8] text-[#14587e]',
                        )}
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {selectedNode.excerpt ? (
                <p className={cn('text-[12px] leading-relaxed', darkHud ? 'text-slate-300' : 'text-[#3f4f5c]')}>
                  {selectedNode.excerpt}
                </p>
              ) : null}

              {selectedNode.headings.length > 0 ? (
                <div
                  className={cn(
                    'rounded-xl border px-2.5 py-2',
                    darkHud ? 'border-white/10 bg-white/[0.03]' : 'border-[#dde5eb] bg-[#f7f9fa]',
                  )}
                >
                  <div className={cn('mb-1 text-[10.5px] font-semibold', hudMutedText)}>
                    {t('文内大纲', 'Outline')}
                  </div>
                  <ul className="space-y-1 text-[11.5px]">
                    {selectedNode.headings.map((h, idx) => (
                      <li key={idx} className="flex items-start gap-1.5">
                        <span className={cn('font-mono text-[10px]', darkHud ? 'text-sky-400' : 'text-[#1c6b96]')}>
                          §
                        </span>
                        <span className="truncate">{h}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => actions.openEditor(selectedNode.id, 'peek')}
                  className={cn(
                    'press flex flex-1 items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11.5px] font-medium transition-colors',
                    darkHud
                      ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                      : 'bg-[#174866] text-white hover:bg-[#113952]',
                  )}
                >
                  <Icon name="panelRight" className="h-3.5 w-3.5" />
                  <span>{t('侧栏编辑', 'Side Peek')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => actions.openEditor(selectedNode.id, 'full')}
                  className={cn(
                    'press flex items-center justify-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors',
                    darkHud
                      ? 'border-white/12 bg-white/[0.05] text-slate-200 hover:bg-white/10'
                      : 'border-[#ccd7df] bg-white text-[#293742] hover:bg-[#eef3f7]',
                  )}
                >
                  <Icon name="expand" className="h-3.5 w-3.5" />
                  <span>{t('整页', 'Full')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => cameraControlsRef.current?.flyTo(selectedNode.x, selectedNode.y, 2.7)}
                  title={t('推进至 L4 卡片明细', 'Zoom to L4 detail')}
                  className={cn(
                    'press grid h-[30px] w-[30px] shrink-0 place-items-center rounded-xl border transition-colors',
                    darkHud
                      ? 'border-white/12 bg-white/[0.05] text-slate-200 hover:bg-white/10'
                      : 'border-[#ccd7df] bg-white text-[#293742] hover:bg-[#eef3f7]',
                  )}
                >
                  <Icon name="target" className="h-3.5 w-3.5" />
                </button>
              </div>

              {selectedExplicitLinks.length > 0 ? (
                <div className={cn('border-t pt-2.5', darkHud ? 'border-white/10' : 'border-[#e0e7ec]')}>
                  <div className={cn('mb-1.5 flex items-center justify-between text-[11px] font-semibold', hudMutedText)}>
                    <span>{t('已建立连接', 'Explicit Links')}</span>
                    <span className="font-mono text-[10px] tabular-nums">{selectedExplicitLinks.length}</span>
                  </div>
                  <div className="space-y-1">
                    {selectedExplicitLinks.slice(0, 6).map(({ node, kind, label }) => (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => focusNodeOnMap(node, 1.72)}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition-colors',
                          darkHud
                            ? 'border-white/8 bg-white/[0.03] hover:border-sky-400/35 hover:bg-sky-500/10'
                            : 'border-[#e2e9ee] bg-[#f7fafc] hover:border-[#1c6b96]/40 hover:bg-[#ebf4fa]',
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium">{node.title}</span>
                        <span
                          className={cn(
                            'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                            darkHud ? 'bg-white/8 text-sky-300' : 'bg-white text-[#3b5263]',
                          )}
                        >
                          {label || (kind === 'board' ? t('白板', 'Board') : t('双链', 'Link'))}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className={cn('border-t pt-2.5', darkHud ? 'border-white/10' : 'border-[#e0e7ec]')}>
                <div className={cn('mb-1.5 flex items-center justify-between text-[11px] font-semibold', hudMutedText)}>
                  <span>{t('语义相近 · 潜在关联', 'Semantic Neighbors (Unlinked)')}</span>
                  <span className="font-mono text-[10px] tabular-nums">{selectedUnlinkedSemantic.length}</span>
                </div>
                {selectedUnlinkedSemantic.length === 0 ? (
                  <p className={cn('text-[11px]', hudMutedText)}>
                    {t('暂无未连接的强语义近邻。', 'No unlinked close semantic neighbors.')}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {selectedUnlinkedSemantic.map((nb) => (
                      <button
                        key={nb.cardId}
                        type="button"
                        onClick={() => focusNodeOnMap(nb.node, 1.72)}
                        className={cn(
                          'flex w-full flex-col gap-1 rounded-xl border px-2.5 py-1.5 text-left transition-colors',
                          darkHud
                            ? 'border-white/8 bg-white/[0.03] hover:border-amber-400/40 hover:bg-amber-500/10'
                            : 'border-[#e4dfd2] bg-[#faf7ef] hover:border-[#b37b2c]/50 hover:bg-[#f6eedc]',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium">{nb.node.title}</span>
                          <span
                            className={cn(
                              'shrink-0 font-mono text-[10.5px] font-semibold tabular-nums',
                              darkHud ? 'text-amber-300' : 'text-[#9e6218]',
                            )}
                          >
                            {Math.round(nb.score * 100)}%
                          </span>
                        </div>
                        {nb.sharedTerms.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {nb.sharedTerms.map((term) => (
                              <span
                                key={term}
                                className={cn(
                                  'rounded px-1.5 py-0.5 text-[9.5px]',
                                  darkHud ? 'bg-white/8 text-slate-300' : 'bg-white text-[#5d6b76]',
                                )}
                              >
                                {term}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </aside>
        ) : hoveredNode ? (
          <div
            className={cn(
              'pointer-events-none absolute right-3 top-3 z-20 max-w-[268px] animate-pop-in rounded-2xl border px-3.5 py-2.5',
              hudPopover,
            )}
          >
            <p className="truncate text-[12.5px] font-semibold">{hoveredNode.title}</p>
            <p className={cn('mt-0.5 text-[11px]', hudMutedText)}>
              {continentById.get(hoveredNode.continentId)?.label ?? hoveredNode.libraryTitle} ·{' '}
              {t(
                `${hoveredNode.explicitDegree} 双链 / ${hoveredNode.semanticDegree} 语义近邻`,
                `${hoveredNode.explicitDegree} links / ${hoveredNode.semanticDegree} similar`,
              )}
            </p>
            {hoveredNode.excerpt ? (
              <p className={cn('mt-1 line-clamp-2 text-[11px] leading-relaxed', darkHud ? 'text-slate-300' : 'text-[#485764]')}>
                {hoveredNode.excerpt}
              </p>
            ) : null}
            <p className={cn('mt-1 text-[10px]', hudMutedText)}>
              {t('单击开启语义雷达 · 双击侧栏打开', 'Click for radar · Double-click to open')}
            </p>
          </div>
        ) : null}

        {/* 右下角：Google Maps 四级语义粒度标尺 + 缩放控制 */}
        {atlas.nodes.length > 0 ? (
          <div className="absolute bottom-3 right-3 z-20 flex flex-col items-end gap-1.5">
            <div
              className={cn(
                'pointer-events-none flex items-center gap-2 rounded-full border px-3 py-1 text-[11px]',
                hudPill,
              )}
            >
              <span className={cn('font-semibold', darkHud ? 'text-sky-300' : 'text-[#155275]')}>
                {lang === 'en' ? TIER_META[activeTier].en : TIER_META[activeTier].zh}
              </span>
              <span className={cn('hidden sm:inline', hudMutedText)}>
                {lang === 'en' ? TIER_META[activeTier].descEn : TIER_META[activeTier].descZh}
              </span>
            </div>

            <div className={cn('flex items-center gap-1 rounded-full border p-1', hudPill)}>
              <div
                role="group"
                aria-label={t('语义缩放粒度', 'Semantic zoom granularity')}
                className={cn(
                  'flex items-center gap-0.5 rounded-full p-0.5',
                  darkHud ? 'bg-white/[0.05]' : 'bg-[#e6eef3]',
                )}
              >
                {([1, 2, 3, 4] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => cameraControlsRef.current?.snapToTier(tier)}
                    title={`${lang === 'en' ? TIER_META[tier].en : TIER_META[tier].zh} (${tier})`}
                    className={cn(
                      'press rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
                      activeTier === tier ? hudActiveSeg : hudSubtleBtn,
                    )}
                  >
                    {lang === 'en' ? TIER_META[tier].shortEn : TIER_META[tier].shortZh}
                  </button>
                ))}
              </div>

              <span className={cn('mx-0.5 h-4 w-px', hudDivider)} aria-hidden="true" />

              <button
                type="button"
                aria-label={t('缩小地图', 'Zoom out')}
                title={`${t('缩小', 'Zoom out')} (-)`}
                onClick={() => cameraControlsRef.current?.zoomBy(0.78)}
                className={cn('press grid h-7 w-7 place-items-center rounded-full font-mono text-caption', hudSubtleBtn)}
              >
                −
              </button>
              <span className={cn('min-w-[2.9rem] text-center font-mono text-[11px] tabular-nums', hudMutedText)}>
                {Math.round(zoomValue * 100)}%
              </span>
              <button
                type="button"
                aria-label={t('放大地图', 'Zoom in')}
                title={`${t('放大', 'Zoom in')} (+)`}
                onClick={() => cameraControlsRef.current?.zoomBy(1.28)}
                className={cn('press grid h-7 w-7 place-items-center rounded-full font-mono text-caption', hudSubtleBtn)}
              >
                +
              </button>
              <button
                type="button"
                aria-label={t('适配全图', 'Fit entire atlas')}
                title={`${t('适配全部知识版图', 'Fit entire atlas')} (0)`}
                onClick={() => cameraControlsRef.current?.fitAll()}
                className={cn('press grid h-7 w-7 place-items-center rounded-full', hudSubtleBtn)}
              >
                <Icon name="expand" className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        {/* 左下角：轻量图例胶囊 */}
        {atlas.nodes.length > 0 ? (
          <div
            className={cn(
              'pointer-events-none absolute left-3 z-10 flex items-center gap-3 rounded-full border px-3 py-1 text-[10.5px]',
              hudPill,
              showMinimap ? 'bottom-[124px]' : 'bottom-3',
            )}
          >
            {colorMode === 'recency' ? (
              <span className="inline-flex items-center gap-1.5">
                <span className={hudMutedText}>{t('较早', 'Older')}</span>
                <span
                  className="h-2 w-16 rounded-full"
                  style={{
                    background: `linear-gradient(90deg, ${world.recencyRamp[0]} 0%, ${world.recencyRamp[1]} 40%, ${world.recencyRamp[2]} 72%, ${world.recencyRamp[3]} 100%)`,
                  }}
                />
                <span className={hudMutedText}>{t('最新', 'Recent')}</span>
              </span>
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 rounded" style={{ backgroundColor: world.explicitLink }} />
                  <span className={hudMutedText}>{t('双链', 'Links')}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 rounded" style={{ backgroundColor: world.boardLink }} />
                  <span className={hudMutedText}>{t('白板', 'Board')}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-0.5 w-3.5 border-t border-dashed"
                    style={{ borderColor: world.semanticLink }}
                  />
                  <span className={hudMutedText}>{t('语义', 'Semantic')}</span>
                </span>
              </>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 60fps 三套独立渲染引擎画布 + 鹰眼雷达
// ---------------------------------------------------------------------------

function AtlasCanvas({
  atlas,
  visualStyle,
  colorMode,
  searchQuery,
  showTerrain,
  showExplicitEdges,
  showSemanticEdges,
  showPulses,
  showMinimap,
  selectedNodeId,
  hoveredNodeId,
  themeKey,
  lang,
  controlsRef,
  onZoomChange,
  onHoverNode,
  onSelectNode,
  onOpenNode,
}: {
  atlas: KnowledgeAtlasData;
  visualStyle: AtlasVisualStyle;
  colorMode: AtlasColorMode;
  searchQuery: string;
  showTerrain: boolean;
  showExplicitEdges: boolean;
  showSemanticEdges: boolean;
  showPulses: boolean;
  showMinimap: boolean;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  themeKey: string;
  lang: string;
  controlsRef: React.MutableRefObject<{
    flyTo: (worldX: number, worldY: number, targetZoom: number) => void;
    zoomBy: (factor: number) => void;
    snapToTier: (tier: AtlasZoomTier) => void;
    fitAll: () => void;
    fitContinent: (continent: AtlasContinent) => void;
  } | null>;
  onZoomChange: (zoom: number) => void;
  onHoverNode: (id: string | null) => void;
  onSelectNode: (id: string | null) => void;
  onOpenNode: (id: string, full: boolean) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);

  const cameraRef = useRef<CameraState>({ x: 0, y: 0, zoom: 0.65 });
  const flyRef = useRef<FlyAnimation | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origCamX: number;
    origCamY: number;
    moved: boolean;
  } | null>(null);
  const minimapDragRef = useRef(false);
  const hitTargetsRef = useRef<CanvasHitTargets>({ nodes: [], continents: [], regions: [] });
  const viewportSizeRef = useRef({ width: 960, height: 640 });
  const drawRequestRef = useRef<() => void>(() => {});
  const lastReportedZoomRef = useRef(0.65);

  const propsRef = useRef({
    atlas,
    visualStyle,
    colorMode,
    searchQuery,
    showTerrain,
    showExplicitEdges,
    showSemanticEdges,
    showPulses,
    showMinimap,
    selectedNodeId,
    hoveredNodeId,
    themeKey,
    lang,
    onZoomChange,
    onHoverNode,
    onSelectNode,
    onOpenNode,
  });
  propsRef.current = {
    atlas,
    visualStyle,
    colorMode,
    searchQuery,
    showTerrain,
    showExplicitEdges,
    showSemanticEdges,
    showPulses,
    showMinimap,
    selectedNodeId,
    hoveredNodeId,
    themeKey,
    lang,
    onZoomChange,
    onHoverNode,
    onSelectNode,
    onOpenNode,
  };

  const libraryColorIndex = useMemo(() => {
    const map = new Map<string, number>();
    for (const node of atlas.nodes) {
      if (!map.has(node.libraryId)) map.set(node.libraryId, map.size);
    }
    return map;
  }, [atlas.nodes]);
  const libraryColorIndexRef = useRef(libraryColorIndex);
  libraryColorIndexRef.current = libraryColorIndex;

  const nodeMapRef = useRef<Map<string, AtlasNode>>(new Map());
  const continentMapRef = useRef<Map<string, AtlasContinent>>(new Map());
  const nodesByContinentRef = useRef<Map<string, AtlasNode[]>>(new Map());
  nodeMapRef.current = useMemo(() => new Map(atlas.nodes.map((n) => [n.id, n])), [atlas.nodes]);
  continentMapRef.current = useMemo(
    () => new Map(atlas.continents.map((c) => [c.id, c])),
    [atlas.continents],
  );
  nodesByContinentRef.current = useMemo(() => {
    const map = new Map<string, AtlasNode[]>();
    for (const n of atlas.nodes) {
      const list = map.get(n.continentId);
      if (list) list.push(n);
      else map.set(n.continentId, [n]);
    }
    return map;
  }, [atlas.nodes]);

  // 神经星图 / 科技模式用：预计算每个大洲内部的轻量星轨骨架（最近邻生成树），让板块呈现精致星座连线
  const constellationSkeleton = useMemo(() => {
    const pairs: Array<[string, string, number]> = [];
    for (const cont of atlas.continents) {
      const members = cont.cardIds
        .map((id) => nodeMapRef.current.get(id))
        .filter((n): n is AtlasNode => Boolean(n));
      if (members.length < 2) continue;
      const inTree = new Set<number>([0]);
      while (inTree.size < members.length) {
        let bestU = -1;
        let bestV = -1;
        let bestD = Infinity;
        for (const u of inTree) {
          for (let v = 0; v < members.length; v += 1) {
            if (inTree.has(v)) continue;
            const d = Math.hypot(members[u].x - members[v].x, members[u].y - members[v].y);
            if (d < bestD) {
              bestD = d;
              bestU = u;
              bestV = v;
            }
          }
        }
        if (bestV === -1) break;
        inTree.add(bestV);
        pairs.push([members[bestU].id, members[bestV].id, cont.colorIndex]);
      }
    }
    return pairs;
  }, [atlas.continents]);
  const constellationRef = useRef(constellationSkeleton);
  constellationRef.current = constellationSkeleton;

  const computeFitCamera = useCallback(
    (bounds: { minX: number; minY: number; maxX: number; maxY: number }, maxZoom = 1.15): CameraState => {
      const { width, height } = viewportSizeRef.current;
      const spanW = Math.max(240, bounds.maxX - bounds.minX);
      const spanH = Math.max(220, bounds.maxY - bounds.minY);
      const padW = Math.max(120, width - 110);
      const padH = Math.max(120, height - 130);
      const zoom = Math.max(ATLAS_ZOOM_MIN, Math.min(maxZoom, Math.min(padW / spanW, padH / spanH)));
      const cx = (bounds.minX + bounds.maxX) / 2;
      const cy = (bounds.minY + bounds.maxY) / 2;
      return { x: -cx * zoom, y: -cy * zoom, zoom };
    },
    [],
  );

  const startFly = useCallback((target: CameraState, duration = 420) => {
    const cur = cameraRef.current;
    flyRef.current = {
      startX: cur.x,
      startY: cur.y,
      startZoom: cur.zoom,
      targetX: target.x,
      targetY: target.y,
      targetZoom: Math.max(ATLAS_ZOOM_MIN, Math.min(ATLAS_ZOOM_MAX, target.zoom)),
      startTime: performance.now(),
      duration,
    };
    drawRequestRef.current();
  }, []);

  useEffect(() => {
    controlsRef.current = {
      flyTo: (worldX: number, worldY: number, targetZoom: number) => {
        const clamped = Math.max(ATLAS_ZOOM_MIN, Math.min(ATLAS_ZOOM_MAX, targetZoom));
        startFly({ x: -worldX * clamped, y: -worldY * clamped, zoom: clamped }, 440);
      },
      zoomBy: (factor: number) => {
        const cur = cameraRef.current;
        const nextZoom = Math.max(ATLAS_ZOOM_MIN, Math.min(ATLAS_ZOOM_MAX, cur.zoom * factor));
        const ratio = nextZoom / cur.zoom;
        startFly({ x: cur.x * ratio, y: cur.y * ratio, zoom: nextZoom }, 220);
      },
      snapToTier: (tier: AtlasZoomTier) => {
        const cur = cameraRef.current;
        const targetZoom = ATLAS_TIER_SNAP_ZOOMS[tier];
        const ratio = targetZoom / cur.zoom;
        startFly({ x: cur.x * ratio, y: cur.y * ratio, zoom: targetZoom }, 360);
      },
      fitAll: () => {
        const next = computeFitCamera(propsRef.current.atlas.worldBounds, 1.05);
        startFly(next, 420);
      },
      fitContinent: (continent: AtlasContinent) => {
        const next = computeFitCamera(continent.bounds, 1.45);
        const minRegional = Math.max(next.zoom, 0.88);
        const ratio = minRegional / next.zoom;
        startFly({ x: next.x * ratio, y: next.y * ratio, zoom: minRegional }, 460);
      },
    };
    return () => {
      controlsRef.current = null;
    };
  }, [computeFitCamera, controlsRef, startFly]);

  const initializedLayoutKeyRef = useRef<string>('');
  useEffect(() => {
    const key = `${atlas.layoutMode}:${atlas.nodes.length}:${atlas.continents.length}`;
    if (initializedLayoutKeyRef.current !== key) {
      initializedLayoutKeyRef.current = key;
      const fitted = computeFitCamera(atlas.worldBounds, 0.92);
      cameraRef.current = fitted;
      lastReportedZoomRef.current = fitted.zoom;
      onZoomChange(fitted.zoom);
      drawRequestRef.current();
    }
  }, [atlas, computeFitCamera, onZoomChange]);

  useEffect(() => {
    drawRequestRef.current();
  }, [
    atlas,
    visualStyle,
    colorMode,
    searchQuery,
    showTerrain,
    showExplicitEdges,
    showSemanticEdges,
    showPulses,
    showMinimap,
    selectedNodeId,
    hoveredNodeId,
    themeKey,
    lang,
  ]);

  // 主 60fps 渲染循环
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;

    let rafId = 0;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const resize = () => {
      const w = Math.max(200, host.clientWidth);
      const h = Math.max(200, host.clientHeight);
      viewportSizeRef.current = { width: w, height: h };
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scheduleDraw();
    };

    const drawMinimap = (world: VisualWorldConfig, style: AtlasVisualStyle) => {
      const mm = minimapRef.current;
      if (!mm || !propsRef.current.showMinimap) return;
      const mmW = 156;
      const mmH = 102;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (mm.width !== Math.floor(mmW * dpr) || mm.height !== Math.floor(mmH * dpr)) {
        mm.width = Math.floor(mmW * dpr);
        mm.height = Math.floor(mmH * dpr);
      }
      const ctx = mm.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, mmW, mmH);
      ctx.fillStyle = world.bgOuter;
      ctx.fillRect(0, 0, mmW, mmH);

      const { atlas: curAtlas, selectedNodeId: selId } = propsRef.current;
      const wb = curAtlas.worldBounds;
      const spanW = Math.max(100, wb.maxX - wb.minX);
      const spanH = Math.max(100, wb.maxY - wb.minY);
      const scale = Math.min((mmW - 14) / spanW, (mmH - 14) / spanH);
      const ox = mmW / 2 - ((wb.minX + wb.maxX) / 2) * scale;
      const oy = mmH / 2 - ((wb.minY + wb.maxY) / 2) * scale;

      for (const cont of curAtlas.continents) {
        const tone = world.continents[cont.colorIndex % world.continents.length];
        if (style === 'tech' && cont.hull.length >= 3) {
          ctx.beginPath();
          cont.hull.forEach(([px, py], i) => {
            const mx = px * scale + ox;
            const my = py * scale + oy;
            if (i === 0) ctx.moveTo(mx, my);
            else ctx.lineTo(mx, my);
          });
          ctx.closePath();
          ctx.fillStyle = rgba(tone.rgb, 0.14);
          ctx.fill();
          ctx.strokeStyle = rgba(tone.rgb, 0.55);
          ctx.lineWidth = 0.7;
          ctx.stroke();
        } else if (style === 'neural') {
          const cx = cont.cx * scale + ox;
          const cy = cont.cy * scale + oy;
          const rad = Math.max(8, cont.radius * scale * 1.15);
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
          grad.addColorStop(0, rgba(tone.rgb, 0.36));
          grad.addColorStop(1, rgba(tone.rgb, 0));
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, rad, 0, Math.PI * 2);
          ctx.fill();
        } else {
          for (const poly of cont.contours) {
            if (poly.level !== 0 || poly.points.length < 3) continue;
            ctx.beginPath();
            poly.points.forEach(([px, py], i) => {
              const mx = px * scale + ox;
              const my = py * scale + oy;
              if (i === 0) ctx.moveTo(mx, my);
              else ctx.lineTo(mx, my);
            });
            if (poly.closed) ctx.closePath();
            ctx.fillStyle = tone.landMid;
            ctx.fill();
            ctx.strokeStyle = tone.stroke;
            ctx.lineWidth = 0.7;
            ctx.stroke();
          }
        }
      }

      for (const node of curAtlas.nodes) {
        const tone = world.continents[node.colorIndex % world.continents.length];
        const mx = node.x * scale + ox;
        const my = node.y * scale + oy;
        ctx.beginPath();
        ctx.arc(mx, my, node.id === selId ? 2.8 : 1.35, 0, Math.PI * 2);
        ctx.fillStyle = node.id === selId ? world.focusGlow : tone.accent;
        ctx.fill();
      }

      // 视口矩形
      const cam = cameraRef.current;
      const { width, height } = viewportSizeRef.current;
      const viewLeft = (-width / 2 - cam.x) / cam.zoom;
      const viewRight = (width / 2 - cam.x) / cam.zoom;
      const viewTop = (-height / 2 - cam.y) / cam.zoom;
      const viewBottom = (height / 2 - cam.y) / cam.zoom;
      const rx = viewLeft * scale + ox;
      const ry = viewTop * scale + oy;
      const rw = Math.max(8, (viewRight - viewLeft) * scale);
      const rh = Math.max(8, (viewBottom - viewTop) * scale);

      ctx.fillStyle = world.isDarkChrome ? 'rgba(56, 189, 248, 0.14)' : 'rgba(23, 72, 102, 0.12)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = world.explicitLink;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(rx, ry, rw, rh);
    };

    const render = (now: number) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const {
        atlas: curAtlas,
        visualStyle: style,
        colorMode: curColorMode,
        searchQuery: curSearch,
        showTerrain: curShowTerrain,
        showExplicitEdges: curShowExplicit,
        showSemanticEdges: curShowSemantic,
        showPulses: curShowPulses,
        selectedNodeId: selId,
        hoveredNodeId: hovId,
        themeKey: curThemeKey,
        lang: curLang,
      } = propsRef.current;

      const world = resolveWorld(style, curThemeKey);
      const { width, height } = viewportSizeRef.current;
      const cam = cameraRef.current;
      const alphas = computeAtlasLayerAlphas(cam.zoom);
      const nodeMap = nodeMapRef.current;
      const contMap = continentMapRef.current;
      const libColorMap = libraryColorIndexRef.current;
      const timeSec = now * 0.001;
      const animateSignals = curShowPulses && !prefersReducedMotion && style !== 'atlas';

      const worldToScreen = (wx: number, wy: number): [number, number] => [
        width / 2 + cam.x + wx * cam.zoom,
        height / 2 + cam.y + wy * cam.zoom,
      ];

      const nodeToneOf = (node: AtlasNode): ContinentTone => {
        if (curColorMode === 'library') {
          const idx = libColorMap.get(node.libraryId) ?? 0;
          return world.continents[idx % world.continents.length];
        }
        return world.continents[node.colorIndex % world.continents.length];
      };

      const nodeAccentColor = (node: AtlasNode): string => {
        if (curColorMode === 'recency') return recencyColor(node.recencyNorm, world.recencyRamp);
        return nodeToneOf(node).accent;
      };

      // =====================================================================
      // LAYER 1 · 环境背景（深空星尘 / 测绘海洋 / 战术极坐标雷达）
      // =====================================================================
      const bgGrad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.48,
        Math.min(width, height) * 0.05,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.78,
      );
      bgGrad.addColorStop(0, world.bgCenter);
      bgGrad.addColorStop(1, world.bgOuter);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      const viewLeft = (-width / 2 - cam.x) / cam.zoom;
      const viewRight = (width / 2 - cam.x) / cam.zoom;
      const viewTop = (-height / 2 - cam.y) / cam.zoom;
      const viewBottom = (height / 2 - cam.y) / cam.zoom;

      if (style === 'neural') {
        // 视差微星尘（随平移轻微流动，带来深邃三维空间感）
        ctx.save();
        for (const star of AMBIENT_STARS) {
          const sx = (((star.u * width + cam.x * 0.14) % width) + width) % width;
          const sy = (((star.v * height + cam.y * 0.14) % height) + height) % height;
          const twinkle = animateSignals ? 0.75 + 0.25 * Math.sin(timeSec * 1.4 + star.phase) : 1;
          ctx.fillStyle = `rgba(206, 228, 255, ${star.alpha * twinkle})`;
          ctx.beginPath();
          ctx.arc(sx, sy, star.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (style === 'tech') {
        // 精密十字准星栅格 + 极坐标雷达环
        const rawStep = 150 / cam.zoom;
        const stepExp = Math.pow(2, Math.round(Math.log2(Math.max(40, rawStep) / 100)));
        const gridStep = Math.max(60, 100 * stepExp);
        const startX = Math.floor(viewLeft / gridStep) * gridStep;
        const startY = Math.floor(viewTop / gridStep) * gridStep;

        ctx.save();
        ctx.strokeStyle = world.gridColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let gx = startX; gx <= viewRight; gx += gridStep) {
          const [sx] = worldToScreen(gx, 0);
          ctx.moveTo(Math.round(sx) + 0.5, 0);
          ctx.lineTo(Math.round(sx) + 0.5, height);
        }
        for (let gy = startY; gy <= viewBottom; gy += gridStep) {
          const [, sy] = worldToScreen(0, gy);
          ctx.moveTo(0, Math.round(sy) + 0.5);
          ctx.lineTo(width, Math.round(sy) + 0.5);
        }
        ctx.stroke();

        // 交叉点微十字准星
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.22)';
        ctx.beginPath();
        for (let gx = startX; gx <= viewRight; gx += gridStep) {
          const [sx] = worldToScreen(gx, 0);
          for (let gy = startY; gy <= viewBottom; gy += gridStep) {
            const [, sy] = worldToScreen(0, gy);
            ctx.moveTo(sx - 3, sy);
            ctx.lineTo(sx + 3, sy);
            ctx.moveTo(sx, sy - 3);
            ctx.lineTo(sx, sy + 3);
          }
        }
        ctx.stroke();

        // 同心雷达测距圈（以世界原点为中心）
        const [ox, oy] = worldToScreen(0, 0);
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.08)';
        ctx.setLineDash([4, 6]);
        for (const rWorld of [180, 380, 620, 900, 1220]) {
          const sr = rWorld * cam.zoom;
          if (sr > 24 && sr < Math.max(width, height) * 1.8) {
            ctx.beginPath();
            ctx.arc(ox, oy, sr, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        ctx.setLineDash([]);
        ctx.restore();
      } else {
        // 测绘地形：经纬航海网格 + 边缘度分坐标 + 右下海面罗盘玫瑰
        const rawStep = 160 / cam.zoom;
        const stepExp = Math.pow(2, Math.round(Math.log2(Math.max(40, rawStep) / 100)));
        const gridStep = Math.max(60, 100 * stepExp);
        const startX = Math.floor(viewLeft / gridStep) * gridStep;
        const startY = Math.floor(viewTop / gridStep) * gridStep;

        ctx.save();
        ctx.strokeStyle = world.gridColor;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        for (let gx = startX; gx <= viewRight; gx += gridStep) {
          const [sx] = worldToScreen(gx, 0);
          ctx.moveTo(Math.round(sx) + 0.5, 0);
          ctx.lineTo(Math.round(sx) + 0.5, height);
        }
        for (let gy = startY; gy <= viewBottom; gy += gridStep) {
          const [, sy] = worldToScreen(0, gy);
          ctx.moveTo(0, Math.round(sy) + 0.5);
          ctx.lineTo(width, Math.round(sy) + 0.5);
        }
        ctx.stroke();

        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = world.gridText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        for (let gx = startX; gx <= viewRight; gx += gridStep * 2) {
          const [sx] = worldToScreen(gx, 0);
          if (sx > 180 && sx < width - 220) {
            const deg = Math.round(gx / 20);
            ctx.fillText(`${deg >= 0 ? 'E' : 'W'} ${Math.abs(deg)}°`, sx + 5, height - 18);
          }
        }

        // 海面精致罗盘玫瑰（位于右下控制栏上方，不遮挡内容）
        const crx = width - 48;
        const cry = height - 118;
        ctx.translate(crx, cry);
        ctx.strokeStyle = world.gridText;
        ctx.fillStyle = world.gridText;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(0, 0, 18, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -22);
        ctx.lineTo(4, -4);
        ctx.lineTo(0, -8);
        ctx.lineTo(-4, -4);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, 22);
        ctx.lineTo(3, 4);
        ctx.lineTo(-3, 4);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-20, 0);
        ctx.lineTo(20, 0);
        ctx.stroke();
        ctx.font = '700 8.5px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText('N', 0, -23);
        ctx.restore();
      }

      // 聚焦邻域与搜索高亮集合
      const activeId = selId || hovId;
      const activeNeighbors = new Set<string>();
      const activeSemanticSet = new Set<string>();
      if (activeId) {
        activeNeighbors.add(activeId);
        const focusNode = nodeMap.get(activeId);
        if (focusNode) {
          for (const nb of focusNode.semanticNeighbors) {
            activeNeighbors.add(nb.cardId);
            if (!nb.isExplicitlyLinked) activeSemanticSet.add(nb.cardId);
          }
        }
        for (const e of curAtlas.edges) {
          if (e.source === activeId) activeNeighbors.add(e.target);
          else if (e.target === activeId) activeNeighbors.add(e.source);
        }
      }

      const q = curSearch.trim().toLowerCase();
      const searchMatchSet = new Set<string>();
      if (q) {
        for (const n of curAtlas.nodes) {
          if (
            n.title.toLowerCase().includes(q) ||
            n.tags.some((t) => t.toLowerCase().includes(q.replace(/^#/, ''))) ||
            n.excerpt.toLowerCase().includes(q)
          ) {
            searchMatchSet.add(n.id);
          }
        }
      }

      // =====================================================================
      // LAYER 2 · 世界坐标层（地形/星云/战术防区 + 跨洲航线 + 节点连接）
      // =====================================================================
      ctx.save();
      ctx.translate(width / 2 + cam.x, height / 2 + cam.y);
      ctx.scale(cam.zoom, cam.zoom);

      // 2a. 板块载体（三套风格完全不同的几何表现！）
      if (curShowTerrain && alphas.terrain > 0.04) {
        if (style === 'neural') {
          // --- 神经星图：体积星云叠加光晕（additive blending）+ 细腻星轨骨架 ---
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          for (const cont of curAtlas.continents) {
            const tone = world.continents[cont.colorIndex % world.continents.length];
            const members = nodesByContinentRef.current.get(cont.id) ?? [];
            const baseAlpha = alphas.terrain * (selId ? 0.42 : 0.92);

            // 主星云核心柔光
            const mainR = Math.max(120, cont.radius * 1.48);
            const gMain = ctx.createRadialGradient(cont.cx, cont.cy, 8, cont.cx, cont.cy, mainR);
            gMain.addColorStop(0, rgba(tone.rgb, 0.16 * baseAlpha));
            gMain.addColorStop(0.5, rgba(tone.rgb, 0.065 * baseAlpha));
            gMain.addColorStop(1, rgba(tone.rgb, 0));
            ctx.fillStyle = gMain;
            ctx.beginPath();
            ctx.arc(cont.cx, cont.cy, mainR, 0, Math.PI * 2);
            ctx.fill();

            // 沿着地标与节点叠加局部星云团，让星云紧贴节点群落呈现真实有机形状
            for (let m = 0; m < members.length; m += Math.max(1, Math.floor(members.length / 8))) {
              const nd = members[m];
              const subR = 88 + nd.importance * 58;
              const gSub = ctx.createRadialGradient(nd.x, nd.y, 0, nd.x, nd.y, subR);
              gSub.addColorStop(0, rgba(tone.rgb, 0.11 * baseAlpha));
              gSub.addColorStop(1, rgba(tone.rgb, 0));
              ctx.fillStyle = gSub;
              ctx.beginPath();
              ctx.arc(nd.x, nd.y, subR, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();

          // 极细星域等密外环 + 板块内部星轨骨架（星座感！）
          for (const cont of curAtlas.continents) {
            const tone = world.continents[cont.colorIndex % world.continents.length];
            for (const poly of cont.contours) {
              if (poly.level !== 0 || poly.points.length < 3) continue;
              ctx.save();
              ctx.globalAlpha = alphas.terrain * (selId ? 0.12 : 0.28);
              ctx.beginPath();
              poly.points.forEach(([px, py], i) => {
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              });
              if (poly.closed) ctx.closePath();
              ctx.strokeStyle = tone.stroke;
              ctx.lineWidth = 0.9 / Math.sqrt(cam.zoom);
              ctx.setLineDash([4 / cam.zoom, 6 / cam.zoom]);
              ctx.stroke();
              ctx.restore();
            }
          }

          // 星座内部细丝（MST 骨架，宏观与中观时赋予星图强烈结构美感）
          if (!selId) {
            for (const [uId, vId, colorIdx] of constellationRef.current) {
              const a = nodeMap.get(uId);
              const b = nodeMap.get(vId);
              if (!a || !b) continue;
              const tone = world.continents[colorIdx % world.continents.length];
              ctx.save();
              ctx.beginPath();
              ctx.moveTo(a.x, a.y);
              ctx.lineTo(b.x, b.y);
              ctx.strokeStyle = rgba(tone.rgb, 0.19 * Math.max(0.45, alphas.terrain));
              ctx.lineWidth = 0.95 / Math.sqrt(cam.zoom);
              ctx.stroke();
              ctx.restore();
            }
          }
        } else if (style === 'tech') {
          // --- 全息科技：外扩凸包战术扇区 + 对角细纹填充 + 发光角标 ---
          for (const cont of curAtlas.continents) {
            if (cont.hull.length < 3) continue;
            const tone = world.continents[cont.colorIndex % world.continents.length];
            const alphaMul = alphas.terrain * (selId ? 0.35 : 0.95);

            ctx.save();
            const traceHull = () => {
              ctx.beginPath();
              cont.hull.forEach(([px, py], i) => {
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              });
              ctx.closePath();
            };

            traceHull();
            ctx.fillStyle = rgba(tone.rgb, 0.055 * alphaMul);
            ctx.fill();

            // 裁剪在防区多边形内部绘制 45° 精密斜线网格
            ctx.save();
            ctx.clip();
            const b = cont.bounds;
            const hatchStep = Math.max(14, 18 / Math.sqrt(cam.zoom));
            ctx.strokeStyle = rgba(tone.rgb, 0.11 * alphaMul);
            ctx.lineWidth = 0.75 / cam.zoom;
            ctx.beginPath();
            const diagSpan = b.maxX - b.minX + (b.maxY - b.minY);
            for (let d = -diagSpan; d <= diagSpan; d += hatchStep) {
              ctx.moveTo(b.minX + d, b.minY);
              ctx.lineTo(b.minX + d - (b.maxY - b.minY), b.maxY);
            }
            ctx.stroke();
            ctx.restore();

            // 重新描绘外轮廓再描边（避免 restore 后把未裁剪的斜线路径重新描边）
            traceHull();
            ctx.strokeStyle = rgba(tone.rgb, 0.48 * alphaMul);
            ctx.lineWidth = 1.25 / Math.sqrt(cam.zoom);
            ctx.stroke();

            // 顶点准星方点
            ctx.fillStyle = rgba(tone.rgb, 0.88 * alphaMul);
            const tick = 2.6 / Math.sqrt(cam.zoom);
            for (const [px, py] of cont.hull) {
              ctx.fillRect(px - tick, py - tick, tick * 2, tick * 2);
            }
            ctx.restore();
          }
        } else {
          // --- 测绘地形：浅海大陆架 + 分形海岸线浮雕落影 + 三层海拔设色与刻画等高线 ---
          for (const cont of curAtlas.continents) {
            const tone = world.continents[cont.colorIndex % world.continents.length];
            const landAlpha = alphas.terrain * (selId ? 0.55 : 1);

            const drawPolyPath = (pts: Array<[number, number]>, closed: boolean) => {
              ctx.beginPath();
              ctx.moveTo(pts[0][0], pts[0][1]);
              for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
              if (closed) ctx.closePath();
            };

            // (1) level -1 浅海大陆架环
            for (const poly of cont.contours) {
              if (poly.level !== -1 || poly.points.length < 3) continue;
              ctx.save();
              ctx.globalAlpha = landAlpha * 0.9;
              drawPolyPath(poly.points, poly.closed);
              ctx.fillStyle = world.shallowSea ?? 'rgba(255,255,255,0.4)';
              ctx.fill();
              ctx.strokeStyle = rgba(tone.rgb, 0.16);
              ctx.lineWidth = 0.8 / Math.sqrt(cam.zoom);
              ctx.setLineDash([4 / cam.zoom, 4 / cam.zoom]);
              ctx.stroke();
              ctx.restore();
            }

            // (2) level 0 海岸线（带浮雕阴影 + 平原设色 + 清晰岸线）
            for (const poly of cont.contours) {
              if (poly.level !== 0 || poly.points.length < 3) continue;
              ctx.save();
              ctx.globalAlpha = landAlpha;
              drawPolyPath(poly.points, poly.closed);
              ctx.shadowColor = world.coastShadow ?? 'rgba(0,0,0,0.16)';
              ctx.shadowBlur = 10 / Math.sqrt(cam.zoom);
              ctx.shadowOffsetX = 3 / Math.sqrt(cam.zoom);
              ctx.shadowOffsetY = 4 / Math.sqrt(cam.zoom);
              ctx.fillStyle = tone.landLow;
              ctx.fill();
              ctx.shadowColor = 'transparent';
              ctx.strokeStyle = tone.stroke;
              ctx.lineWidth = 1.35 / Math.sqrt(cam.zoom);
              ctx.stroke();
              ctx.restore();
            }

            // (3) level 1 丘陵缓坡
            for (const poly of cont.contours) {
              if (poly.level !== 1 || poly.points.length < 3) continue;
              ctx.save();
              ctx.globalAlpha = landAlpha * 0.92;
              drawPolyPath(poly.points, poly.closed);
              ctx.fillStyle = tone.landMid;
              ctx.fill();
              ctx.strokeStyle = rgba(tone.rgb, 0.28);
              ctx.lineWidth = 0.8 / Math.sqrt(cam.zoom);
              ctx.stroke();
              ctx.restore();
            }

            // (4) level 2 高地山脊
            for (const poly of cont.contours) {
              if (poly.level !== 2 || poly.points.length < 3) continue;
              ctx.save();
              ctx.globalAlpha = landAlpha * 0.88;
              drawPolyPath(poly.points, poly.closed);
              ctx.fillStyle = tone.landHigh;
              ctx.fill();
              ctx.strokeStyle = rgba(tone.rgb, 0.34);
              ctx.lineWidth = 0.7 / Math.sqrt(cam.zoom);
              ctx.stroke();
              ctx.restore();
            }
          }
        }
      }

      // 2b. L2 区域群落柔框
      if (alphas.regionOverlay > 0.06) {
        for (const reg of curAtlas.regions) {
          const parent = contMap.get(reg.continentId);
          if (!parent || parent.regionIds.length <= 1) continue;
          const tone = world.continents[reg.colorIndex % world.continents.length];
          ctx.save();
          ctx.globalAlpha = alphas.regionOverlay * (selId ? 0.24 : 0.5);
          ctx.beginPath();
          ctx.arc(reg.cx, reg.cy, reg.radius * 0.86, 0, Math.PI * 2);
          ctx.strokeStyle = tone.stroke;
          ctx.lineWidth = 1.0 / cam.zoom;
          ctx.setLineDash([4 / cam.zoom, 5 / cam.zoom]);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 2c. L1 跨洲通道（神经光束 / 航海虚线 / 战术总线 + 动态信号脉冲）
      if (alphas.continentBridge > 0.05 && (curShowExplicit || curShowSemantic)) {
        curAtlas.bridges.forEach((bridge, bIdx) => {
          if (!curShowExplicit && bridge.explicitCount > 0 && bridge.semanticCount === 0) return;
          if (!curShowSemantic && bridge.semanticCount > 0 && bridge.explicitCount === 0) return;
          const cA = contMap.get(bridge.fromContinentId);
          const cB = contMap.get(bridge.toContinentId);
          if (!cA || !cB) return;
          const mx = (cA.cx + cB.cx) / 2;
          const my = (cA.cy + cB.cy) / 2;
          const dx = cB.cx - cA.cx;
          const dy = cB.cy - cA.cy;
          const len = Math.hypot(dx, dy) || 1;
          const bend = Math.min(82, len * 0.16);
          const ctrlX = mx - (dy / len) * bend;
          const ctrlY = my + (dx / len) * bend;

          const toneA = world.continents[cA.colorIndex % world.continents.length];
          const toneB = world.continents[cB.colorIndex % world.continents.length];
          const grad = ctx.createLinearGradient(cA.cx, cA.cy, cB.cx, cB.cy);
          grad.addColorStop(0, style === 'atlas' ? world.explicitLink : toneA.accent);
          grad.addColorStop(1, style === 'atlas' ? world.explicitLink : toneB.accent);

          ctx.save();
          ctx.globalAlpha = alphas.continentBridge * (selId ? 0.14 : style === 'neural' ? 0.55 : 0.48);
          ctx.beginPath();
          ctx.moveTo(cA.cx, cA.cy);
          ctx.quadraticCurveTo(ctrlX, ctrlY, cB.cx, cB.cy);
          ctx.strokeStyle = bridge.explicitCount > 0 ? grad : world.semanticLink;
          const baseW = Math.min(3.2, 1.0 + Math.log1p(bridge.totalWeight)) / Math.sqrt(cam.zoom);
          ctx.lineWidth = baseW;
          if (bridge.explicitCount === 0 || style === 'atlas') {
            ctx.setLineDash([7 / cam.zoom, 5 / cam.zoom]);
          }
          ctx.stroke();

          // 神经星图 / 科技模式：沿跨洲光缆缓慢滑行的光脉冲粒子
          if (animateSignals && !selId && bIdx < 12) {
            const t = (timeSec * (0.18 + (bIdx % 3) * 0.05) + bIdx * 0.31) % 1;
            const [px, py] = quadPoint(cA.cx, cA.cy, ctrlX, ctrlY, cB.cx, cB.cy, t);
            ctx.setLineDash([]);
            ctx.globalAlpha = alphas.continentBridge * 0.9;
            const pulseR = 3.2 / Math.sqrt(cam.zoom);
            if (style === 'tech') {
              ctx.fillStyle = world.focusGlow;
              ctx.fillRect(px - pulseR, py - pulseR, pulseR * 2, pulseR * 2);
            } else {
              const pg = ctx.createRadialGradient(px, py, 0, px, py, pulseR * 3.2);
              pg.addColorStop(0, '#ffffff');
              pg.addColorStop(0.35, toneA.accent);
              pg.addColorStop(1, rgba(toneA.rgb, 0));
              ctx.fillStyle = pg;
              ctx.beginPath();
              ctx.arc(px, py, pulseR * 3.2, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();
        });
      }

      // 2d. 细粒度显式连接与语义突触
      const edgeVisibility = Math.max(alphas.detailEdges, activeId ? 0.95 : style === 'neural' ? 0.38 : 0);
      if (edgeVisibility > 0.04) {
        const edgeMatchLabels: Array<{ x: number; y: number; text: string; isExplicit: boolean }> = [];
        let pulseCounter = 0;

        for (const edge of curAtlas.edges) {
          const isSemantic = edge.kind === 'semantic';
          if (isSemantic && !curShowSemantic) continue;
          if (!isSemantic && !curShowExplicit) continue;

          const a = nodeMap.get(edge.source);
          const b = nodeMap.get(edge.target);
          if (!a || !b) continue;

          const touchesActive = activeId ? edge.source === activeId || edge.target === activeId : false;
          if (!touchesActive && isSemantic && cam.zoom < 1.05) continue;
          if (
            Math.max(a.x, b.x) < viewLeft - 140 ||
            Math.min(a.x, b.x) > viewRight + 140 ||
            Math.max(a.y, b.y) < viewTop - 140 ||
            Math.min(a.y, b.y) > viewBottom + 140
          ) {
            continue;
          }

          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 1;
          const curve = Math.min(30, dist * 0.13);
          const cx = mx - (dy / dist) * curve;
          const cy = my + (dx / dist) * curve;

          const strokeColor =
            edge.kind === 'board'
              ? world.boardLink
              : isSemantic
                ? world.semanticLink
                : style === 'neural'
                  ? (() => {
                      const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
                      g.addColorStop(0, nodeAccentColor(a));
                      g.addColorStop(1, nodeAccentColor(b));
                      return g;
                    })()
                  : world.explicitLink;

          ctx.save();
          const lineAlpha = activeId
            ? touchesActive
              ? 0.92
              : 0.05
            : isSemantic
              ? alphas.detailEdges * 0.28
              : Math.max(0.24, alphas.detailEdges * 0.62);

          // 神经星图高亮边增加柔和发光外晕
          if (style === 'neural' && (touchesActive || !isSemantic)) {
            ctx.globalAlpha = lineAlpha * 0.22;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.quadraticCurveTo(cx, cy, b.x, b.y);
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = (touchesActive ? 5.5 : 3.2) / Math.max(0.75, Math.sqrt(cam.zoom));
            ctx.stroke();
          }

          ctx.globalAlpha = lineAlpha;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.quadraticCurveTo(cx, cy, b.x, b.y);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth =
            (touchesActive ? 2.0 : isSemantic ? 0.95 : 1.3) / Math.max(0.75, Math.sqrt(cam.zoom));
          if (isSemantic) ctx.setLineDash([4.5 / cam.zoom, 4 / cam.zoom]);
          ctx.stroke();

          // 动态突触脉冲（聚焦边必发脉冲，非聚焦时限量展示）
          if (animateSignals && (touchesActive || (!activeId && !isSemantic && pulseCounter < 18))) {
            pulseCounter += 1;
            const t = (timeSec * (touchesActive ? 0.45 : 0.26) + pulseCounter * 0.27) % 1;
            const [px, py] = quadPoint(a.x, a.y, cx, cy, b.x, b.y, t);
            ctx.setLineDash([]);
            ctx.globalAlpha = touchesActive ? 0.98 : 0.72;
            const pr = (touchesActive ? 2.8 : 2.0) / Math.max(0.75, Math.sqrt(cam.zoom));
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(px, py, pr, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();

          if (touchesActive && (edge.label || isSemantic)) {
            edgeMatchLabels.push({
              x: (a.x + 2 * cx + b.x) / 4,
              y: (a.y + 2 * cy + b.y) / 4,
              text: edge.label || `${Math.round(edge.weight * 100)}%`,
              isExplicit: !isSemantic,
            });
          }
        }

        // 聚焦模式下补齐未入全局稀疏边的 Top 潜在语义雷达弧线
        if (activeId && curShowSemantic) {
          const focusNode = nodeMap.get(activeId);
          if (focusNode) {
            focusNode.semanticNeighbors.slice(0, 4).forEach((nb, nbIdx) => {
              if (nb.isExplicitlyLinked) return;
              const target = nodeMap.get(nb.cardId);
              if (!target) return;
              const alreadyDrawn = curAtlas.edges.some(
                (e) =>
                  (e.source === activeId && e.target === nb.cardId) ||
                  (e.target === activeId && e.source === nb.cardId),
              );
              if (alreadyDrawn) return;
              const mx = (focusNode.x + target.x) / 2;
              const my = (focusNode.y + target.y) / 2;
              const dx = target.x - focusNode.x;
              const dy = target.y - focusNode.y;
              const dist = Math.hypot(dx, dy) || 1;
              const curve = Math.min(34, dist * 0.14);
              const cx = mx - (dy / dist) * curve;
              const cy = my + (dx / dist) * curve;
              ctx.save();
              ctx.globalAlpha = 0.82;
              ctx.beginPath();
              ctx.moveTo(focusNode.x, focusNode.y);
              ctx.quadraticCurveTo(cx, cy, target.x, target.y);
              ctx.strokeStyle = world.semanticLink;
              ctx.lineWidth = 1.65 / Math.max(0.75, Math.sqrt(cam.zoom));
              ctx.setLineDash([5 / cam.zoom, 4 / cam.zoom]);
              ctx.stroke();

              if (animateSignals) {
                const t = (timeSec * 0.42 + nbIdx * 0.25) % 1;
                const [px, py] = quadPoint(focusNode.x, focusNode.y, cx, cy, target.x, target.y, t);
                ctx.setLineDash([]);
                ctx.fillStyle = world.semanticLink;
                ctx.beginPath();
                ctx.arc(px, py, 2.5 / Math.max(0.75, Math.sqrt(cam.zoom)), 0, Math.PI * 2);
                ctx.fill();
              }
              ctx.restore();

              edgeMatchLabels.push({
                x: (focusNode.x + 2 * cx + target.x) / 4,
                y: (focusNode.y + 2 * cy + target.y) / 4,
                text: `${Math.round(nb.score * 100)}%`,
                isExplicit: false,
              });
            });
          }
        }

        for (const item of edgeMatchLabels.slice(0, 8)) {
          ctx.save();
          ctx.translate(item.x, item.y);
          ctx.scale(1 / cam.zoom, 1 / cam.zoom);
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          const tw = ctx.measureText(item.text).width;
          const bw = tw + 12;
          const bh = 18;
          drawRoundedRect(ctx, -bw / 2, -bh / 2, bw, bh, style === 'tech' ? 3 : 9);
          ctx.fillStyle = world.cardBg;
          ctx.fill();
          ctx.strokeStyle = item.isExplicit ? world.explicitLink : world.semanticLink;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = item.isExplicit ? world.explicitLink : world.semanticLink;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(item.text, 0, 0.5);
          ctx.restore();
        }
      }

      ctx.restore();

      // =====================================================================
      // LAYER 3 · 屏幕像素锐利层（节点 / L4 卡片 + 无重叠高质量排版）
      // =====================================================================
      const hits: CanvasHitTargets = { nodes: [], continents: [], regions: [] };
      const occupiedLabels: ScreenBox[] = [];

      const drawOrderedNodes = [...curAtlas.nodes].sort((a, b) => {
        const pa = a.id === selId ? 4 : a.id === hovId ? 3 : activeNeighbors.has(a.id) ? 2 : a.isLandmark ? 1 : 0;
        const pb = b.id === selId ? 4 : b.id === hovId ? 3 : activeNeighbors.has(b.id) ? 2 : b.isLandmark ? 1 : 0;
        return pa - pb || a.importance - b.importance;
      });

      const isMicroMode = alphas.microCard > 0.35;
      const l4ExpandedIds = new Set<string>();
      const l4PlacedCardBoxes: ScreenBox[] = [];
      if (isMicroMode) {
        const l4Priority = [...curAtlas.nodes].sort((a, b) => {
          const sa =
            (a.id === selId ? 200 : 0) +
            (a.id === hovId ? 180 : 0) +
            (searchMatchSet.has(a.id) ? 80 : 0) +
            (activeNeighbors.has(a.id) ? 50 : 0) +
            (a.isLandmark ? 24 : 0) +
            a.importance * 12;
          const sb =
            (b.id === selId ? 200 : 0) +
            (b.id === hovId ? 180 : 0) +
            (searchMatchSet.has(b.id) ? 80 : 0) +
            (activeNeighbors.has(b.id) ? 50 : 0) +
            (b.isLandmark ? 24 : 0) +
            b.importance * 12;
          return sb - sa;
        });
        const cardW = Math.min(212, Math.max(162, 154 + (cam.zoom - 2.1) * 28));
        for (const node of l4Priority) {
          const [sx, sy] = worldToScreen(node.x, node.y);
          if (sx < -160 || sx > width + 160 || sy < -140 || sy > height + 140) continue;
          const cardH = node.headings.length > 0 ? 116 : 96;
          const box: ScreenBox = { x1: sx - cardW / 2, y1: sy - cardH / 2, x2: sx + cardW / 2, y2: sy + cardH / 2 };
          if (node.id === selId || node.id === hovId || !l4PlacedCardBoxes.some((b) => boxesOverlap(box, b, 8))) {
            l4ExpandedIds.add(node.id);
            l4PlacedCardBoxes.push(box);
          }
        }
      }

      for (const node of drawOrderedNodes) {
        const [sx, sy] = worldToScreen(node.x, node.y);
        if (sx < -160 || sx > width + 160 || sy < -140 || sy > height + 140) continue;

        const isSel = node.id === selId;
        const isHov = node.id === hovId;
        const isSearchMatch = q ? searchMatchSet.has(node.id) : false;
        const dimmed = (activeId && !activeNeighbors.has(node.id)) || (q && !isSearchMatch && !isSel);
        const tone = nodeToneOf(node);
        const accent = nodeAccentColor(node);

        if (isMicroMode && l4ExpandedIds.has(node.id)) {
          // --- L4 微观卡片（随三套风格独立精雕） ---
          const cardW = Math.min(212, Math.max(162, 154 + (cam.zoom - 2.1) * 28));
          const hasHeadings = node.headings.length > 0;
          const cardH = hasHeadings ? 116 : 96;
          const cx = sx - cardW / 2;
          const cy = sy - cardH / 2;

          ctx.save();
          ctx.globalAlpha = dimmed ? 0.2 : Math.min(1, alphas.microCard);
          ctx.shadowColor = world.isDarkChrome ? 'rgba(0, 0, 0, 0.55)' : 'rgba(22, 42, 56, 0.16)';
          ctx.shadowBlur = isSel || isHov ? 22 : 12;
          ctx.shadowOffsetY = 5;

          if (style === 'tech') drawChamferRect(ctx, cx, cy, cardW, cardH, 7);
          else drawRoundedRect(ctx, cx, cy, cardW, cardH, 11);

          ctx.fillStyle = world.cardBg;
          ctx.fill();
          ctx.shadowColor = 'transparent';

          ctx.lineWidth = isSel ? 1.8 : isHov || isSearchMatch ? 1.4 : 1;
          ctx.strokeStyle = isSel
            ? world.focusGlow
            : isHov || isSearchMatch
              ? accent
              : world.cardBorder;
          ctx.stroke();

          // 科技模式：四角发光战术括弧；神经星图：顶部柔光边线
          if (style === 'tech') {
            ctx.strokeStyle = accent;
            ctx.lineWidth = 1.6;
            const br = 8;
            ctx.beginPath();
            ctx.moveTo(cx + 7, cy);
            ctx.lineTo(cx + 7 + br, cy);
            ctx.moveTo(cx + cardW - 7 - br, cy + cardH);
            ctx.lineTo(cx + cardW - 7, cy + cardH);
            ctx.stroke();
          } else if (style === 'neural') {
            const topGrad = ctx.createLinearGradient(cx + 12, cy, cx + cardW - 12, cy);
            topGrad.addColorStop(0, rgba(tone.rgb, 0));
            topGrad.addColorStop(0.5, rgba(tone.rgb, 0.72));
            topGrad.addColorStop(1, rgba(tone.rgb, 0));
            ctx.strokeStyle = topGrad;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(cx + 14, cy + 0.7);
            ctx.lineTo(cx + cardW - 14, cy + 0.7);
            ctx.stroke();
          }

          // 状态点 + 标题
          ctx.beginPath();
          if (style === 'tech') {
            ctx.fillStyle = accent;
            ctx.fillRect(cx + 9, cy + 13, 6, 6);
          } else {
            ctx.arc(cx + 13, cy + 16, 4, 0, Math.PI * 2);
            ctx.fillStyle = accent;
            ctx.fill();
          }

          ctx.font = '600 12px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
          ctx.fillStyle = world.inkPrimary;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const titleLine = wrapCanvasLines(ctx, node.title, cardW - 32, 1)[0] ?? node.title;
          ctx.fillText(titleLine, cx + 22, cy + 16);

          ctx.font = '10px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
          ctx.fillStyle = world.inkMuted;
          const metaText = `${node.libraryTitle}${node.tags.length > 0 ? ` · #${node.tags[0]}` : ''}`;
          const metaClip = wrapCanvasLines(ctx, metaText, cardW - 22, 1)[0] ?? metaText;
          ctx.fillText(metaClip, cx + 11, cy + 32);

          if (node.excerpt) {
            ctx.font = '10.5px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
            ctx.fillStyle = world.inkSecondary;
            const lines = wrapCanvasLines(ctx, node.excerpt, cardW - 22, 2);
            lines.forEach((line, idx) => {
              ctx.fillText(line, cx + 11, cy + 49 + idx * 14.5);
            });
          }

          ctx.beginPath();
          ctx.moveTo(cx + 10, cy + cardH - 23);
          ctx.lineTo(cx + cardW - 10, cy + cardH - 23);
          ctx.strokeStyle = world.cardDivider;
          ctx.lineWidth = 0.8;
          ctx.stroke();

          ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
          if (hasHeadings) {
            const headingStr = `§ ${node.headings.slice(0, 2).join(' · ')}`;
            const hClip = wrapCanvasLines(ctx, headingStr, cardW - 22, 1)[0] ?? headingStr;
            ctx.fillStyle = accent;
            ctx.fillText(hClip, cx + 11, cy + cardH - 12);
          } else {
            ctx.fillStyle = world.inkMuted;
            const stats =
              curLang === 'en'
                ? `${node.explicitDegree} links · ${node.semanticDegree} related`
                : `${node.explicitDegree} 双链 · ${node.semanticDegree} 语义关联`;
            ctx.fillText(stats, cx + 11, cy + cardH - 12);
          }

          ctx.restore();
          hits.nodes.push({ node, sx, sy, rx: cardW / 2, ry: cardH / 2, isCard: true });
          occupiedLabels.push({ x1: cx, y1: cy, x2: cx + cardW, y2: cy + cardH });
        } else {
          // --- L1–L3 节点精绘（恒星发光核 / 制图首都双环 / 科技棱形准星） ---
          const scaleFactor = Math.max(0.55, Math.min(1.45, Math.pow(cam.zoom, 0.52)));
          const r = Math.max(
            3.0,
            (cam.zoom < 0.56 ? node.radius * 0.52 : node.radius * 0.86) * scaleFactor +
              (isSel ? 2.6 : isHov ? 1.8 : 0),
          );

          ctx.save();
          ctx.globalAlpha = dimmed ? 0.16 : 1;

          if (style === 'neural') {
            // 柔和恒星光晕
            const glowR = r * (isSel ? 3.8 : node.isLandmark ? 3.0 : 2.3);
            const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, glowR);
            g.addColorStop(0, rgba(tone.rgb, isSel || isHov ? 0.72 : 0.44));
            g.addColorStop(0.45, rgba(tone.rgb, 0.16));
            g.addColorStop(1, rgba(tone.rgb, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(sx, sy, glowR, 0, Math.PI * 2);
            ctx.fill();

            // 选中呼吸雷达环 / 地标轨道环
            if (isSel || isSearchMatch || (activeId && activeSemanticSet.has(node.id))) {
              const breathe = animateSignals && isSel ? Math.sin(timeSec * 3.2) * 2.2 : 0;
              ctx.beginPath();
              ctx.arc(sx, sy, r + 6 + breathe, 0, Math.PI * 2);
              ctx.strokeStyle = isSel ? world.focusGlow : isSearchMatch ? '#fbbf24' : world.semanticLink;
              ctx.lineWidth = isSel ? 1.6 : 1.2;
              if (!isSel) ctx.setLineDash([3, 3]);
              ctx.stroke();
              ctx.setLineDash([]);
            } else if (node.isLandmark && cam.zoom >= 0.48) {
              ctx.beginPath();
              ctx.arc(sx, sy, r + 4.2, 0, Math.PI * 2);
              ctx.strokeStyle = rgba(tone.rgb, 0.45);
              ctx.lineWidth = 0.9;
              ctx.stroke();
            }

            // 恒星主体 + 白炽亮核
            ctx.beginPath();
            ctx.arc(sx, sy, r, 0, Math.PI * 2);
            ctx.fillStyle = accent;
            ctx.fill();

            ctx.beginPath();
            ctx.arc(sx, sy, Math.max(1.3, r * 0.44), 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
          } else if (style === 'tech') {
            // 科技棱形（地标）或精密菱方节点 + 锁定四角准星
            if (isSel || isHov || isSearchMatch) {
              const boxR = r + 7;
              const arm = 4.5;
              ctx.strokeStyle = isSel ? world.focusGlow : isSearchMatch ? '#ffb020' : accent;
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              // 左上 / 右上 / 右下 / 左下 准星角
              ctx.moveTo(sx - boxR, sy - boxR + arm);
              ctx.lineTo(sx - boxR, sy - boxR);
              ctx.lineTo(sx - boxR + arm, sy - boxR);
              ctx.moveTo(sx + boxR - arm, sy - boxR);
              ctx.lineTo(sx + boxR, sy - boxR);
              ctx.lineTo(sx + boxR, sy - boxR + arm);
              ctx.moveTo(sx + boxR, sy + boxR - arm);
              ctx.lineTo(sx + boxR, sy + boxR);
              ctx.lineTo(sx + boxR - arm, sy + boxR);
              ctx.moveTo(sx - boxR + arm, sy + boxR);
              ctx.lineTo(sx - boxR, sy + boxR);
              ctx.lineTo(sx - boxR, sy + boxR - arm);
              ctx.stroke();
            }

            ctx.beginPath();
            if (node.isLandmark || isSel) {
              // 旋转 45° 菱形
              ctx.moveTo(sx, sy - r * 1.25);
              ctx.lineTo(sx + r * 1.25, sy);
              ctx.lineTo(sx, sy + r * 1.25);
              ctx.lineTo(sx - r * 1.25, sy);
              ctx.closePath();
            } else {
              ctx.rect(sx - r * 0.82, sy - r * 0.82, r * 1.64, r * 1.64);
            }
            ctx.fillStyle = rgba(tone.rgb, 0.28);
            ctx.fill();
            ctx.strokeStyle = accent;
            ctx.lineWidth = isSel || isHov ? 2 : 1.3;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(sx - 1.3, sy - 1.3, 2.6, 2.6);
          } else {
            // 测绘地形：经典城市地标（双环首都记号 / 精刻聚落点）
            if (isSel || isSearchMatch || (activeId && activeSemanticSet.has(node.id))) {
              ctx.beginPath();
              ctx.arc(sx, sy, r + 5.5, 0, Math.PI * 2);
              ctx.strokeStyle = isSel ? world.focusGlow : isSearchMatch ? '#d97706' : world.semanticLink;
              ctx.lineWidth = isSel ? 2 : 1.4;
              if (!isSel && !isSearchMatch) ctx.setLineDash([3, 2.5]);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            if (node.isLandmark) {
              // 地图首都双环记号：外圈白色象牙底 + 主题色描边 + 内实心圆
              ctx.beginPath();
              ctx.arc(sx, sy, r + 1.5, 0, Math.PI * 2);
              ctx.fillStyle = world.cardBg;
              ctx.fill();
              ctx.lineWidth = 1.6;
              ctx.strokeStyle = accent;
              ctx.stroke();

              ctx.beginPath();
              ctx.arc(sx, sy, Math.max(2.2, r * 0.52), 0, Math.PI * 2);
              ctx.fillStyle = accent;
              ctx.fill();
            } else {
              ctx.beginPath();
              ctx.arc(sx, sy, Math.max(2.6, r * 0.85), 0, Math.PI * 2);
              ctx.fillStyle = accent;
              ctx.fill();
              ctx.lineWidth = 1.2;
              ctx.strokeStyle = world.cardBg;
              ctx.stroke();
            }
          }

          ctx.restore();
          hits.nodes.push({ node, sx, sy, rx: Math.max(r + 6, 12), ry: Math.max(r + 6, 12), isCard: false });
        }
      }

      // =====================================================================
      // LAYER 4 · 防碰撞高质量排版文字层（彻底告别粗陋白描边）
      // =====================================================================
      const tryPlaceLabel = (box: ScreenBox, force = false): boolean => {
        if (!force && occupiedLabels.some((other) => boxesOverlap(box, other, 5))) return false;
        occupiedLabels.push(box);
        return true;
      };

      // 4a. L1 大洲标题
      if (alphas.continentTitle > 0.08) {
        const sortedContinents = [...curAtlas.continents].sort((a, b) => b.cardIds.length - a.cardIds.length);
        sortedContinents.forEach((cont, cIdx) => {
          const [sx, sy] = worldToScreen(cont.cx, cont.cy);
          const northShift = cam.zoom >= 0.65 ? Math.min(cont.radius * cam.zoom * 0.54, 86) : 0;
          const ly = sy - northShift;
          if (sx < -150 || sx > width + 150 || ly < -60 || ly > height + 60) return;

          const tone = world.continents[cont.colorIndex % world.continents.length];
          const fontSize = cam.zoom < 0.65 ? 14 : 12.5;
          const titleFont =
            style === 'atlas'
              ? `700 ${fontSize}px "Songti SC", "Noto Serif SC", Georgia, serif`
              : style === 'tech'
                ? `600 ${fontSize - 0.5}px ui-monospace, SFMono-Regular, Menlo, monospace`
                : `600 ${fontSize}px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;

          ctx.save();
          ctx.font = titleFont;
          const displayTitle =
            style === 'tech' ? `[${String(cIdx + 1).padStart(2, '0')}] ${cont.label}` : cont.label;
          const countText = `${cont.cardIds.length}`;
          const tw = ctx.measureText(displayTitle).width;
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          const countW = ctx.measureText(countText).width;
          const badgeW = Math.max(20, countW + 10);
          const pillW = style === 'atlas' ? tw + 8 + badgeW + 8 : 22 + tw + 12 + countW + 12;
          const pillH = 26;
          const box: ScreenBox = {
            x1: sx - pillW / 2 - 4,
            y1: ly - pillH / 2,
            x2: sx + pillW / 2 + 4,
            y2: ly + (cam.zoom < 0.74 && cont.subtitle ? 28 : pillH / 2),
          };

          const isWatermark = cam.zoom > 0.92;
          if (isWatermark || tryPlaceLabel(box, false)) {
            ctx.globalAlpha = alphas.continentTitle * (selId ? 0.36 : 1);

            if (style === 'atlas') {
              // 测绘地图：纯粹克制的衬线大洲名 + 独立间距计数徽标（零贴边）
              const totalW = tw + 8 + badgeW;
              const startX = sx - totalW / 2;
              ctx.font = titleFont;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              ctx.shadowColor = world.isDarkChrome ? 'rgba(6, 14, 24, 0.96)' : 'rgba(248, 244, 235, 0.98)';
              ctx.shadowBlur = 8;
              ctx.fillStyle = tone.label;
              ctx.fillText(displayTitle, startX, ly);
              ctx.shadowColor = 'transparent';

              const bx = startX + tw + 8;
              drawRoundedRect(ctx, bx, ly - 8, badgeW, 16, 8);
              ctx.fillStyle = world.cardBg;
              ctx.fill();
              ctx.strokeStyle = tone.stroke;
              ctx.lineWidth = 0.9;
              ctx.stroke();
              ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.textAlign = 'center';
              ctx.fillStyle = tone.label;
              ctx.fillText(countText, bx + badgeW / 2, ly + 0.5);
            } else {
              // 神经星图 / 全息科技：磨砂暗玻璃铭牌胶囊（精确量宽，标题与数字永不重叠）
              const leftX = sx - pillW / 2;
              if (style === 'tech') drawChamferRect(ctx, leftX, ly - pillH / 2, pillW, pillH, 5);
              else drawRoundedRect(ctx, leftX, ly - pillH / 2, pillW, pillH, 13);
              ctx.fillStyle = style === 'tech' ? 'rgba(6, 14, 24, 0.88)' : 'rgba(9, 15, 28, 0.82)';
              ctx.fill();
              ctx.strokeStyle = rgba(tone.rgb, isWatermark ? 0.22 : 0.48);
              ctx.lineWidth = 1;
              ctx.stroke();

              // 左侧发光色点
              ctx.beginPath();
              ctx.arc(leftX + 11, ly, 3, 0, Math.PI * 2);
              ctx.fillStyle = tone.accent;
              ctx.fill();

              // 板块名
              ctx.font = titleFont;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = tone.label;
              ctx.fillText(displayTitle, leftX + 20, ly + 0.5);

              // 右侧计数微隔线 + 精准右对齐数字
              const sepX = leftX + 20 + tw + 6;
              ctx.beginPath();
              ctx.moveTo(sepX, ly - 5);
              ctx.lineTo(sepX, ly + 5);
              ctx.strokeStyle = rgba(tone.rgb, 0.28);
              ctx.lineWidth = 0.8;
              ctx.stroke();

              ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.textAlign = 'right';
              ctx.fillStyle = world.inkMuted;
              ctx.fillText(countText, leftX + pillW - 10, ly + 0.5);
            }

            // L1 宏观关键词副标（测绘模式下垫极轻半透明暖底保证在节点上方依然清晰）
            if (cam.zoom < 0.76 && cont.subtitle) {
              ctx.font = '500 10.5px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
              const subClip = cont.subtitle.length > 22 ? `${cont.subtitle.slice(0, 21)}…` : cont.subtitle;
              const subW = ctx.measureText(subClip).width;
              const subY = ly + 22;
              if (style === 'atlas') {
                drawRoundedRect(ctx, sx - subW / 2 - 6, subY - 7.5, subW + 12, 15, 7);
                ctx.fillStyle = world.isDarkChrome ? 'rgba(11, 24, 38, 0.76)' : 'rgba(250, 248, 242, 0.80)';
                ctx.fill();
              } else {
                ctx.shadowColor = 'rgba(4, 7, 15, 0.96)';
                ctx.shadowBlur = 5;
              }
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = world.inkMuted;
              ctx.fillText(subClip, sx, subY + 0.5);
              ctx.shadowColor = 'transparent';
            }

            hits.continents.push({ continent: cont, box });
          }
          ctx.restore();
        });
      }

      // 4b. L2 区域群落标题
      if (alphas.regionOverlay > 0.14 && !isMicroMode) {
        for (const reg of curAtlas.regions) {
          const parent = contMap.get(reg.continentId);
          if (!parent || parent.regionIds.length <= 1) continue;
          const [sx, sy] = worldToScreen(reg.cx, reg.cy - reg.radius * 0.44);
          if (sx < -100 || sx > width + 100 || sy < -40 || sy > height + 40) continue;

          const tone = world.continents[reg.colorIndex % world.continents.length];
          ctx.save();
          ctx.font = '600 10.5px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
          const text = `${reg.label} · ${reg.cardIds.length}`;
          const tw = ctx.measureText(text).width;
          const box: ScreenBox = { x1: sx - tw / 2 - 8, y1: sy - 9.5, x2: sx + tw / 2 + 8, y2: sy + 9.5 };
          if (tryPlaceLabel(box, false)) {
            ctx.globalAlpha = alphas.regionOverlay * (selId ? 0.32 : 0.92);
            if (style === 'tech') drawChamferRect(ctx, box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1, 4);
            else drawRoundedRect(ctx, box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1, 9.5);
            ctx.fillStyle = world.cardBg;
            ctx.fill();
            ctx.strokeStyle = rgba(tone.rgb, 0.45);
            ctx.lineWidth = 0.9;
            ctx.stroke();
            ctx.fillStyle = tone.label;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(text, sx, sy + 0.5);
            hits.regions.push({ region: reg, box });
          }
          ctx.restore();
        }
      }

      // 4c. L2 地标节点名 & L3 节点标题（清晰阴影，零糊边）
      if (!isMicroMode && (alphas.landmarkLabel > 0.08 || alphas.nodeLabel > 0.08 || activeId || q)) {
        const labelCandidates = [...curAtlas.nodes].sort((a, b) => {
          const scoreA =
            (a.id === selId ? 100 : 0) +
            (a.id === hovId ? 90 : 0) +
            (searchMatchSet.has(a.id) ? 60 : 0) +
            (activeNeighbors.has(a.id) ? 40 : 0) +
            (a.isLandmark ? 20 : 0) +
            a.importance * 10;
          const scoreB =
            (b.id === selId ? 100 : 0) +
            (b.id === hovId ? 90 : 0) +
            (searchMatchSet.has(b.id) ? 60 : 0) +
            (activeNeighbors.has(b.id) ? 40 : 0) +
            (b.isLandmark ? 20 : 0) +
            b.importance * 10;
          return scoreB - scoreA;
        });

        for (const node of labelCandidates) {
          const isForce =
            node.id === selId ||
            node.id === hovId ||
            (q.length > 0 && searchMatchSet.has(node.id)) ||
            (Boolean(activeId) && activeNeighbors.has(node.id));
          const alpha = isForce
            ? 1
            : node.isLandmark
              ? Math.max(alphas.landmarkLabel, alphas.nodeLabel)
              : alphas.nodeLabel;
          if (alpha <= 0.08) continue;

          const [sx, sy] = worldToScreen(node.x, node.y);
          if (sx < -100 || sx > width + 100 || sy < -40 || sy > height + 40) continue;

          const scaleFactor = Math.max(0.55, Math.min(1.45, Math.pow(cam.zoom, 0.52)));
          const r = Math.max(4, node.radius * 0.86 * scaleFactor);
          const maxChars = isForce ? 22 : cam.zoom > 1.45 ? 18 : 14;
          const text = node.title.length > maxChars ? `${node.title.slice(0, maxChars - 1)}…` : node.title;
          const isBold = isForce || node.isLandmark;
          const fontSize = isForce ? 12 : node.isLandmark ? 11.5 : 11;

          ctx.save();
          ctx.font = `${isBold ? '600' : '500'} ${fontSize}px Inter, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
          const tw = ctx.measureText(text).width;
          const ly = sy + r + 13;
          const box: ScreenBox = { x1: sx - tw / 2 - 6, y1: ly - 8, x2: sx + tw / 2 + 6, y2: ly + 8 };

          if (tryPlaceLabel(box, node.id === selId || node.id === hovId)) {
            const dimmed = activeId && !activeNeighbors.has(node.id) && !isForce;
            ctx.globalAlpha = dimmed ? 0.14 : alpha;

            if (node.id === selId || node.id === hovId) {
              drawRoundedRect(ctx, box.x1, box.y1 - 1, box.x2 - box.x1, 18, style === 'tech' ? 3 : 9);
              ctx.fillStyle = world.cardBg;
              ctx.fill();
              ctx.strokeStyle = world.focusGlow;
              ctx.lineWidth = 1;
              ctx.stroke();
            } else {
              ctx.shadowColor = world.isDarkChrome ? 'rgba(4, 7, 15, 0.96)' : 'rgba(248, 245, 238, 0.96)';
              ctx.shadowBlur = 5;
            }

            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = isForce ? world.inkPrimary : world.inkSecondary;
            ctx.fillText(text, sx, ly);
            ctx.shadowColor = 'transparent';
          }
          ctx.restore();
        }
      }

      hitTargetsRef.current = hits;
      drawMinimap(world, style);
    };

    const tick = (now: number) => {
      rafId = 0;
      const fly = flyRef.current;
      let needsNext = false;
      if (fly) {
        const rawT = Math.min(1, (now - fly.startTime) / Math.max(1, fly.duration));
        const eased = rawT >= 1 ? 1 : 1 - Math.pow(2, -10 * rawT);
        cameraRef.current = {
          x: fly.startX + (fly.targetX - fly.startX) * eased,
          y: fly.startY + (fly.targetY - fly.startY) * eased,
          zoom: fly.startZoom + (fly.targetZoom - fly.startZoom) * eased,
        };
        if (rawT >= 1) flyRef.current = null;
        else needsNext = true;
      }

      if (Math.abs(cameraRef.current.zoom - lastReportedZoomRef.current) > 0.012) {
        lastReportedZoomRef.current = cameraRef.current.zoom;
        propsRef.current.onZoomChange(cameraRef.current.zoom);
      }

      render(now);

      const keepAnimating =
        propsRef.current.showPulses &&
        !prefersReducedMotion &&
        propsRef.current.visualStyle !== 'atlas' &&
        !document.hidden;
      if (needsNext || keepAnimating) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const scheduleDraw = () => {
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };
    drawRequestRef.current = scheduleDraw;

    const onVisibility = () => {
      if (!document.hidden) scheduleDraw();
    };
    document.addEventListener('visibilitychange', onVisibility);

    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    const hitTestNode = (sx: number, sy: number): AtlasNode | null => {
      const list = hitTargetsRef.current.nodes;
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const item = list[i];
        if (item.isCard) {
          if (Math.abs(sx - item.sx) <= item.rx && Math.abs(sy - item.sy) <= item.ry) return item.node;
        } else if (Math.hypot(sx - item.sx, sy - item.sy) <= item.rx) {
          return item.node;
        }
      }
      return null;
    };

    const hitTestRegion = (sx: number, sy: number): AtlasRegion | null => {
      for (const item of hitTargetsRef.current.regions) {
        const b = item.box;
        if (sx >= b.x1 && sx <= b.x2 && sy >= b.y1 && sy <= b.y2) return item.region;
      }
      return null;
    };

    const hitTestContinent = (sx: number, sy: number): AtlasContinent | null => {
      for (const item of hitTargetsRef.current.continents) {
        const b = item.box;
        if (sx >= b.x1 && sx <= b.x2 && sy >= b.y1 && sy <= b.y2) return item.continent;
      }
      return null;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      flyRef.current = null;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left - rect.width / 2;
      const my = e.clientY - rect.top - rect.height / 2;
      const cam = cameraRef.current;
      const zoomFactor = Math.exp(-e.deltaY * 0.00145);
      const nextZoom = Math.max(ATLAS_ZOOM_MIN, Math.min(ATLAS_ZOOM_MAX, cam.zoom * zoomFactor));
      const wx = (mx - cam.x) / cam.zoom;
      const wy = (my - cam.y) / cam.zoom;
      cameraRef.current = { x: mx - wx * nextZoom, y: my - wy * nextZoom, zoom: nextZoom };
      scheduleDraw();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      flyRef.current = null;
      canvas.setPointerCapture(e.pointerId);
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origCamX: cameraRef.current.x,
        origCamY: cameraRef.current.y,
        moved: false,
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      const drag = dragRef.current;
      if (drag) {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (Math.hypot(dx, dy) > 4) drag.moved = true;
        cameraRef.current = { ...cameraRef.current, x: drag.origCamX + dx, y: drag.origCamY + dy };
        canvas.style.cursor = 'grabbing';
        scheduleDraw();
        return;
      }

      const hitNode = hitTestNode(sx, sy);
      if (hitNode) {
        if (propsRef.current.hoveredNodeId !== hitNode.id) propsRef.current.onHoverNode(hitNode.id);
        canvas.style.cursor = 'pointer';
        return;
      }
      if (propsRef.current.hoveredNodeId !== null) propsRef.current.onHoverNode(null);
      canvas.style.cursor = hitTestRegion(sx, sy) || hitTestContinent(sx, sy) ? 'zoom-in' : 'grab';
    };

    const onPointerUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (!drag || drag.moved) {
        canvas.style.cursor = 'grab';
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      const hitNode = hitTestNode(sx, sy);
      if (hitNode) {
        if (propsRef.current.selectedNodeId === hitNode.id) {
          if (cameraRef.current.zoom < 1.5) controlsRef.current?.flyTo(hitNode.x, hitNode.y, 1.72);
        } else {
          propsRef.current.onSelectNode(hitNode.id);
        }
        scheduleDraw();
        return;
      }
      const hitReg = hitTestRegion(sx, sy);
      if (hitReg) {
        controlsRef.current?.flyTo(hitReg.cx, hitReg.cy, 1.56);
        return;
      }
      const hitCont = hitTestContinent(sx, sy);
      if (hitCont) {
        controlsRef.current?.fitContinent(hitCont);
        return;
      }
      if (propsRef.current.selectedNodeId) {
        propsRef.current.onSelectNode(null);
        scheduleDraw();
      }
    };

    const onDoubleClick = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hitNode = hitTestNode(sx, sy);
      if (hitNode) {
        propsRef.current.onOpenNode(hitNode.id, e.altKey || e.shiftKey);
        return;
      }
      const mx = sx - rect.width / 2;
      const my = sy - rect.height / 2;
      const cam = cameraRef.current;
      const wx = (mx - cam.x) / cam.zoom;
      const wy = (my - cam.y) / cam.zoom;
      const nextZoom = Math.min(ATLAS_ZOOM_MAX, cam.zoom * 1.65);
      startFly({ x: -wx * nextZoom, y: -wy * nextZoom, zoom: nextZoom }, 360);
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('dblclick', onDoubleClick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('dblclick', onDoubleClick);
    };
  }, [controlsRef, startFly]);

  const panFromMinimap = (clientX: number, clientY: number) => {
    const mm = minimapRef.current;
    if (!mm) return;
    const rect = mm.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const wb = atlas.worldBounds;
    const spanW = Math.max(100, wb.maxX - wb.minX);
    const spanH = Math.max(100, wb.maxY - wb.minY);
    const scale = Math.min((rect.width - 14) / spanW, (rect.height - 14) / spanH);
    const ox = rect.width / 2 - ((wb.minX + wb.maxX) / 2) * scale;
    const oy = rect.height / 2 - ((wb.minY + wb.maxY) / 2) * scale;
    const worldX = (mx - ox) / scale;
    const worldY = (my - oy) / scale;
    flyRef.current = null;
    cameraRef.current = {
      ...cameraRef.current,
      x: -worldX * cameraRef.current.zoom,
      y: -worldY * cameraRef.current.zoom,
    };
    drawRequestRef.current();
  };

  const world = resolveWorld(visualStyle, themeKey);

  return (
    <div ref={hostRef} className="relative h-full w-full flex-1 overflow-hidden select-none">
      <canvas ref={canvasRef} className="block h-full w-full cursor-grab touch-none" />

      {showMinimap ? (
        <div
          aria-label="知识地图鹰眼缩略图"
          className={cn(
            'absolute bottom-3 left-3 z-20 overflow-hidden rounded-2xl border p-1 backdrop-blur-xl',
            world.isDarkChrome
              ? 'border-white/12 bg-[#0b1220]/84 shadow-[0_12px_32px_rgba(0,0,0,0.52)]'
              : 'border-[#c6d3dc] bg-[#fcfbf7]/90 shadow-[0_8px_24px_rgba(24,42,56,0.12)]',
          )}
        >
          <canvas
            ref={minimapRef}
            width={156}
            height={102}
            onPointerDown={(e) => {
              minimapDragRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              panFromMinimap(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!minimapDragRef.current) return;
              panFromMinimap(e.clientX, e.clientY);
            }}
            onPointerUp={(e) => {
              minimapDragRef.current = false;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            className="block h-[102px] w-[156px] cursor-crosshair rounded-xl"
          />
        </div>
      ) : null}
    </div>
  );
}
