/**
 * 移动触控版 Lumir 知识地图（Knowledge Atlas · Connected Papers × Google Maps 语义缩放版图）。
 *
 * 移动端触控重构要点：
 * - 全屏二级页：`fixed inset-0 z-[65]`，支持左缘右滑返回（`useEdgeSwipeBack`）与安全区适配；
 * - 保留三套独立 Canvas2D 美术渲染引擎（`neural` 神经星图 / `atlas` 测绘地形 / `tech` 全息科技）、
 *   四级语义缩放（L1 大陆 → L2 区域 → L3 节点 → L4 卡片明细）、板块轮廓与焦点跳转；
 * - 接入 `usePinchZoom` 实现原生双指捏合缩放 + 双指平移，单指拖拽平移、轻点聚焦节点/板块；
 * - 桌面端浮层弹窗与侧边检视栏收敛为移动端 Bottom `Sheet`（目录、视图与图层、节点完整详情），
 *   轻点节点在底部弹出紧凑预览抽屉并附带「打开」按钮直接进入全屏编辑器。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getStorageServices } from '@lumir/storage';
import { useApp } from '@/app/store';
import { OPEN_RESEARCH_ATLAS_EVENT, type OpenResearchAtlasDetail } from '@/app/events';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { EmptyState, cn } from '@/components/ui';
import { isModuleEnabled } from '@lumir/core/domain/modules';
import { isDarkThemeMode } from '@lumir/core/domain/themes';
import { usePinchZoom } from '@/components/views/usePinchZoom';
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
import { useI18n } from '@/i18n';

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
  accent: string;
  rgb: [number, number, number];
  landLow: string;
  landMid: string;
  landHigh: string;
  stroke: string;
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

// 预生成 150 颗确定性深空背景微星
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

interface AtlasCameraControls {
  flyTo: (worldX: number, worldY: number, targetZoom: number) => void;
  zoomBy: (factor: number) => void;
  snapToTier: (tier: AtlasZoomTier) => void;
  fitAll: () => void;
  fitContinent: (continent: AtlasContinent) => void;
}

const TIER_META: Record<
  AtlasZoomTier,
  { zh: string; en: string; shortZh: string; shortEn: string }
> = {
  1: { zh: 'L1 大陆版图', en: 'L1 Macro', shortZh: '大陆', shortEn: 'Macro' },
  2: { zh: 'L2 区域群落', en: 'L2 Regions', shortZh: '区域', shortEn: 'Region' },
  3: { zh: 'L3 知识节点', en: 'L3 Nodes', shortZh: '节点', shortEn: 'Local' },
  4: { zh: 'L4 卡片明细', en: 'L4 Detail', shortZh: '明细', shortEn: 'Detail' },
};

export function KnowledgeAtlasView({
  onClose,
  initialLayoutMode,
}: {
  onClose?: () => void;
  initialLayoutMode?: AtlasLayoutMode;
} = {}) {
  const { state, actions, view } = useApp();
  const { lang, t } = useI18n();

  const open = Boolean(onClose) || state.ui.atlasOpen;
  const atlasLibraryId = state.ui.atlasLibraryId;
  const atlasFocusCardId = state.ui.atlasFocusCardId;
  const handleClose = useCallback(() => {
    if (onClose) onClose();
    else actions.closeAtlas();
  }, [actions, onClose]);

  const [visualStyle, setVisualStyle] = useState<AtlasVisualStyle>(loadSavedStyle);
  const [libraryFilter, setLibraryFilter] = useState<string>(atlasLibraryId ?? '');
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
  const [showMinimap, setShowMinimap] = useState(false);

  const [controlsOpen, setControlsOpen] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [detailSheetOpen, setDetailSheetOpen] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(atlasFocusCardId ?? null);
  const [zoomValue, setZoomValue] = useState(0.5);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cameraControlsRef = useRef<AtlasCameraControls | null>(null);

  const hasHigherOverlay = Boolean(
    state.ui.editorCardId ||
      state.ui.settingsOpen ||
      state.ui.trashOpen ||
      state.ui.aiSheetOpen ||
      state.ui.searchOpen ||
      state.ui.libraryPopover ||
      state.ui.share ||
      state.ui.folderSheet ||
      state.ui.tagSheet ||
      state.ui.isVaultSheetOpen ||
      state.ui.newViewOpen ||
      state.ui.newLibraryOpen ||
      state.ui.movingCardId ||
      state.ui.movingBulk ||
      state.ui.mountingCardId ||
      state.ui.mountSheetOpen ||
      state.ui.captureSheetOpen ||
      state.ui.renamingItemId,
  );

  useEdgeSwipeBack({
    enabled: open && !controlsOpen && !directoryOpen && !detailSheetOpen,
    onBack: handleClose,
  });

  const selectVisualStyle = (next: AtlasVisualStyle) => {
    setVisualStyle(next);
    try {
      getStorageServices().kv.setItem(STYLE_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (!open) {
      setControlsOpen(false);
      setDirectoryOpen(false);
      setDetailSheetOpen(false);
      setSearchFocused(false);
      setSearch('');
      setSelectedNodeId(null);
    }
  }, [open]);

  useEffect(() => {
    if (open) setLibraryFilter(atlasLibraryId ?? '');
  }, [open, atlasLibraryId]);

  useEffect(() => {
    if (open && atlasFocusCardId) setSelectedNodeId(atlasFocusCardId);
  }, [open, atlasFocusCardId]);

  const atlas = useMemo<KnowledgeAtlasData>(
    () =>
      open
        ? buildKnowledgeAtlas(state.db, {
            libraryId: libraryFilter || null,
            layoutMode,
            maxNodes: 260,
            aiSettings: state.db.prefs.ai,
          })
        : {
            nodes: [],
            edges: [],
            continents: [],
            regions: [],
            bridges: [],
            worldBounds: { minX: -400, minY: -300, maxX: 400, maxY: 300 },
            layoutMode,
            semanticEngine: 'local_tfidf',
            neuralCoverage: 0,
            generatedAt: 0,
          },
    [open, state.db, libraryFilter, layoutMode],
  );

  const nodeById = useMemo(() => new Map(atlas.nodes.map((n) => [n.id, n])), [atlas.nodes]);
  const continentById = useMemo(() => new Map(atlas.continents.map((c) => [c.id, c])), [atlas.continents]);
  const regionById = useMemo(() => new Map(atlas.regions.map((r) => [r.id, r])), [atlas.regions]);

  useEffect(() => {
    if (selectedNodeId && !nodeById.has(selectedNodeId)) {
      setSelectedNodeId(null);
      setDetailSheetOpen(false);
    }
  }, [selectedNodeId, nodeById]);

  useEffect(() => {
    if (!open || !atlasFocusCardId) return;
    const node = nodeById.get(atlasFocusCardId);
    if (node) {
      window.requestAnimationFrame(() => {
        cameraControlsRef.current?.flyTo(node.x, node.y, 1.62);
      });
    }
  }, [open, atlasFocusCardId, nodeById]);

  // 键盘快捷键（外接键盘/平板友好）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hasHigherOverlay) return;
      const rootEl = rootRef.current;
      if (
        rootEl &&
        Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some(
          (el) => el !== rootEl && !rootEl.contains(el),
        )
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const inInput = Boolean(
        target?.isContentEditable ||
          target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]'),
      );
      if (e.key === 'Escape') {
        if (inInput && !(searchFocused && target === searchInputRef.current)) return;
        if (detailSheetOpen) {
          setDetailSheetOpen(false);
          return;
        }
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
        if (selectedNodeId) {
          setSelectedNodeId(null);
          return;
        }
        e.preventDefault();
        handleClose();
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '+' || e.key === '=') {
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
  }, [
    open,
    hasHigherOverlay,
    controlsOpen,
    directoryOpen,
    detailSheetOpen,
    searchFocused,
    selectedNodeId,
    handleClose,
  ]);

  const world = resolveWorld(visualStyle, state.db.prefs.themeMode, state.db.prefs.customThemes);
  const darkHud = world.isDarkChrome;
  const activeTier = resolveAtlasZoomTier(zoomValue);

  const hudPill = darkHud
    ? 'border-white/14 bg-[#0b1220]/86 text-slate-100 shadow-[0_10px_28px_rgba(0,0,0,0.48)] backdrop-blur-xl'
    : 'border-[#c6d3dc]/90 bg-[#fcfbf7]/92 text-[#1b242c] shadow-[0_8px_24px_rgba(24,42,56,0.12)] backdrop-blur-xl';
  const hudPopover = darkHud
    ? 'border-white/16 bg-[#0c1424]/96 text-slate-100 shadow-[0_18px_42px_rgba(0,0,0,0.62)] backdrop-blur-xl'
    : 'border-[#c6d3dc] bg-[#fdfcf8]/97 text-[#1b242c] shadow-[0_16px_38px_rgba(24,42,56,0.18)] backdrop-blur-xl';
  const hudSubtleBtn = darkHud
    ? 'text-slate-300 active:bg-white/12'
    : 'text-[#445462] active:bg-[#e2eaf0]';
  const hudMutedText = darkHud ? 'text-slate-400' : 'text-[#5b6c7a]';
  const hudDivider = darkHud ? 'bg-white/14' : 'bg-[#d4dfe6]';
  const hudActiveSeg = darkHud
    ? 'bg-sky-500/24 text-sky-200 ring-1 ring-sky-400/40'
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
      .slice(0, 6);
    return { continents: matchedContinents, nodes: matchedNodes };
  }, [atlas.continents, atlas.nodes, search]);

  const selectedNode = selectedNodeId ? (nodeById.get(selectedNodeId) ?? null) : null;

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
    (node: AtlasNode, targetZoom = 1.62) => {
      setSelectedNodeId(node.id);
      cameraControlsRef.current?.flyTo(node.x, node.y, Math.max(zoomValue, targetZoom));
    },
    [zoomValue],
  );

  if (!open) return null;

  const selectedContinent = selectedNode ? continentById.get(selectedNode.continentId) : undefined;
  const selectedRegion = selectedNode ? regionById.get(selectedNode.regionId) : undefined;
  const activeFilterCount =
    Number(Boolean(libraryFilter)) +
    Number(layoutMode !== 'semantic') +
    Number(colorMode !== 'continent');

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 z-[65] flex animate-page-in flex-col bg-bg pt-safe pb-safe"
      data-knowledge-atlas="true"
      data-atlas-style={visualStyle}
      role="dialog"
      aria-modal="true"
      aria-label={t('知识地图', 'Knowledge Atlas')}
      style={{ backgroundColor: world.bgOuter }}
    >
      {/* 顶栏：返回 + 搜索定位 + 目录 + 视图图层（对齐 GraphView 触控高度） */}
      <header
        className={cn(
          'relative z-30 shrink-0 border-b backdrop-blur-xl transition-colors',
          darkHud
            ? 'border-white/10 bg-[#070c17]/90 text-slate-100'
            : 'border-[#c6d3dc]/85 bg-[#f7f9fa]/92 text-[#18222a]',
        )}
      >
        <div className="flex min-h-[50px] items-center gap-1.5 px-2 py-1.5">
          <button
            type="button"
            onClick={handleClose}
            aria-label={t('返回', 'Back')}
            className={cn(
              'press -ml-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors',
              hudSubtleBtn,
            )}
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>

          <div className="relative min-w-0 flex-1">
            <div
              className={cn(
                'flex h-9 items-center gap-1.5 rounded-xl border px-2.5',
                darkHud ? 'border-white/12 bg-white/[0.06]' : 'border-[#cbd6de] bg-white/95',
              )}
            >
              <Icon name="search" className={cn('h-4 w-4 shrink-0', hudMutedText)} />
              <input
                ref={searchInputRef}
                value={search}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => window.setTimeout(() => setSearchFocused(false), 180)}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    if (searchResults.nodes.length > 0) {
                      focusNodeOnMap(searchResults.nodes[0], 1.68);
                      setSearchFocused(false);
                      searchInputRef.current?.blur();
                    } else if (searchResults.continents.length > 0) {
                      cameraControlsRef.current?.fitContinent(searchResults.continents[0]);
                      setSearchFocused(false);
                      searchInputRef.current?.blur();
                    }
                  }
                }}
                placeholder={t('定位笔记、板块或 #标签…', 'Locate note, cluster, #tag…')}
                aria-label={t('在知识地图中搜索定位', 'Search Knowledge Atlas')}
                className={cn(
                  'min-w-0 flex-1 bg-transparent text-body outline-none',
                  darkHud ? 'text-slate-100 placeholder:text-slate-400/75' : 'text-[#18222a] placeholder:text-[#6a7c8a]',
                )}
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label={t('清空', 'Clear')}
                  className={cn('press grid h-7 w-7 shrink-0 place-items-center rounded-lg', hudSubtleBtn)}
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            {searchFocused &&
            search.trim().length > 0 &&
            (searchResults.continents.length > 0 || searchResults.nodes.length > 0) ? (
              <div
                className={cn(
                  'animate-pop-in absolute inset-x-0 top-full z-50 mt-2 max-h-[55vh] overflow-y-auto rounded-2xl border p-1.5',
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
                          searchInputRef.current?.blur();
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-caption',
                          hudSubtleBtn,
                        )}
                      >
                        <span className="truncate font-medium">{cont.label}</span>
                        <span className={cn('shrink-0 font-mono text-[11px]', hudMutedText)}>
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
                          focusNodeOnMap(node, 1.68);
                          setSearchFocused(false);
                          searchInputRef.current?.blur();
                        }}
                        className={cn('flex w-full flex-col rounded-xl px-2.5 py-2 text-left', hudSubtleBtn)}
                      >
                        <span className="truncate text-caption font-medium">{node.title}</span>
                        <span className={cn('truncate text-[11px]', hudMutedText)}>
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

          <button
            type="button"
            onClick={() => {
              setDirectoryOpen(true);
              setControlsOpen(false);
              setDetailSheetOpen(false);
            }}
            aria-label={t('版图目录', 'Atlas index')}
            className={cn(
              'press relative grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors',
              directoryOpen ? hudActiveSeg : hudSubtleBtn,
            )}
          >
            <Icon name="map" className="h-[18px] w-[18px]" />
          </button>

          <button
            type="button"
            onClick={() => {
              setControlsOpen(true);
              setDirectoryOpen(false);
              setDetailSheetOpen(false);
            }}
            aria-label={t('视图与图层', 'View & layers')}
            data-atlas-layers-toggle="true"
            className={cn(
              'press relative grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors',
              controlsOpen || activeFilterCount > 0 ? hudActiveSeg : hudSubtleBtn,
            )}
          >
            <Icon name="sliders" className="h-[18px] w-[18px]" />
            {activeFilterCount > 0 ? (
              <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-sky-400" />
            ) : null}
          </button>
        </div>
      </header>

      {/* 画布舞台 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {atlas.nodes.length === 0 ? (
          <div className="grid flex-1 place-items-center bg-stage/60 p-6">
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
            themeKey={state.db.prefs.themeMode ?? 'light'}
            lang={lang}
            controlsRef={cameraControlsRef}
            onZoomChange={setZoomValue}
            onSelectNode={setSelectedNodeId}
            onOpenNode={(cardId) => actions.openEditor(cardId, 'full')}
          />
        )}

        {/* 顶部悬浮芯片：三套视觉世界切换 + 节点/板块计数 */}
        {atlas.nodes.length > 0 ? (
          <div
            data-atlas-chrome="true"
            className="pointer-events-none absolute inset-x-3 top-2.5 z-20 flex items-center justify-between gap-2"
          >
            <div
              role="radiogroup"
              aria-label={t('知识地图视觉风格', 'Atlas visual style')}
              data-atlas-style-switcher="true"
              className={cn('pointer-events-auto flex items-center gap-0.5 rounded-full border p-0.5', hudPill)}
            >
              {(
                [
                  { id: 'neural', zh: '星图', en: 'Neural', dot: '#38bdf8' },
                  { id: 'atlas', zh: '地形', en: 'Atlas', dot: '#257a5c' },
                  { id: 'tech', zh: '科技', en: 'Tech', dot: '#00e5ff' },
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
                      'press inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-all',
                      active ? hudActiveSeg : hudSubtleBtn,
                    )}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        backgroundColor: active && !darkHud ? '#ffffff' : item.dot,
                        boxShadow: active && darkHud ? `0 0 6px ${item.dot}` : undefined,
                      }}
                    />
                    <span>{lang === 'en' ? item.en : item.zh}</span>
                  </button>
                );
              })}
            </div>

            <div className="pointer-events-auto flex items-center gap-1.5">
              {isModuleEnabled(state.db.prefs, 'research_atlas') ? (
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
                  className={cn(
                    'press inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors',
                    hudPill,
                  )}
                >
                  <Icon name="compass" className="h-3.5 w-3.5 text-sky-400" />
                  <span>{t('文献探索', 'Explore')}</span>
                </button>
              ) : null}

              <div
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10.5px] tabular-nums',
                  hudPill,
                )}
              >
                <span>
                  {atlas.continents.length}
                  {t('域', 'C')}
                </span>
                <span className="opacity-35">·</span>
                <span>
                  {atlas.nodes.length}
                  {t('卡', 'N')}
                </span>
              </div>
            </div>
          </div>
        ) : null}

        {/* 底部控制行：四级语义粒度芯片 + 紧凑缩放控件（选中节点时自动上移避让） */}
        {atlas.nodes.length > 0 ? (
          <div
            data-atlas-chrome="true"
            className={cn(
              'pointer-events-none absolute inset-x-3 z-20 flex flex-wrap items-center justify-between gap-2 transition-[bottom] duration-200',
              selectedNode ? 'bottom-[136px]' : 'bottom-3',
            )}
          >
            <div
              role="group"
              aria-label={t('语义缩放粒度', 'Semantic zoom granularity')}
              className={cn('pointer-events-auto flex items-center gap-0.5 rounded-full border p-0.5', hudPill)}
            >
              {([1, 2, 3, 4] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => cameraControlsRef.current?.snapToTier(tier)}
                  title={lang === 'en' ? TIER_META[tier].en : TIER_META[tier].zh}
                  className={cn(
                    'press h-7 rounded-full px-2 text-[11px] font-medium transition-colors',
                    activeTier === tier ? hudActiveSeg : hudSubtleBtn,
                  )}
                >
                  {lang === 'en' ? TIER_META[tier].shortEn : TIER_META[tier].shortZh}
                </button>
              ))}
            </div>

            <div className={cn('pointer-events-auto flex items-center gap-0.5 rounded-full border p-0.5', hudPill)}>
              <button
                type="button"
                aria-label={t('缩小地图', 'Zoom out')}
                onClick={() => cameraControlsRef.current?.zoomBy(0.78)}
                className={cn('press grid h-7 w-7 place-items-center rounded-full font-mono text-caption', hudSubtleBtn)}
              >
                −
              </button>
              <button
                type="button"
                aria-label={t('适配全图', 'Fit entire atlas')}
                title={t('适配全图', 'Fit entire atlas')}
                onClick={() => cameraControlsRef.current?.fitAll()}
                className={cn('press min-w-[2.6rem] rounded-full px-1 text-center font-mono text-[10.5px] tabular-nums', hudMutedText)}
              >
                {Math.round(zoomValue * 100)}%
              </button>
              <button
                type="button"
                aria-label={t('放大地图', 'Zoom in')}
                onClick={() => cameraControlsRef.current?.zoomBy(1.28)}
                className={cn('press grid h-7 w-7 place-items-center rounded-full font-mono text-caption', hudSubtleBtn)}
              >
                +
              </button>
            </div>
          </div>
        ) : null}

        {/* 底部选中节点紧凑预览抽屉 */}
        {selectedNode ? (
          <div
            data-atlas-chrome="true"
            data-atlas-preview="true"
            className={cn(
              'animate-pop-in absolute inset-x-3 bottom-3 z-20 rounded-2xl border p-3',
              hudPopover,
            )}
          >
            <div className="flex items-start gap-2.5">
              <div className="min-w-0 flex-1">
                <div className={cn('flex items-center gap-1 text-[10.5px]', hudMutedText)}>
                  {selectedContinent ? (
                    <button
                      type="button"
                      onClick={() => cameraControlsRef.current?.fitContinent(selectedContinent)}
                      className="truncate font-medium underline-offset-2 active:underline"
                    >
                      {selectedContinent.label}
                    </button>
                  ) : null}
                  {selectedRegion && selectedRegion.label !== selectedContinent?.label ? (
                    <>
                      <span className="opacity-45">›</span>
                      <span className="truncate">{selectedRegion.label}</span>
                    </>
                  ) : null}
                  <span className="opacity-45">·</span>
                  <span className="shrink-0 font-mono tabular-nums">
                    {selectedNode.explicitDegree}/{selectedNode.semanticDegree}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-body-lg font-semibold leading-snug">{selectedNode.title}</p>
                {selectedNode.excerpt ? (
                  <p className={cn('mt-0.5 line-clamp-1 text-[11.5px]', hudMutedText)}>{selectedNode.excerpt}</p>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => setSelectedNodeId(null)}
                aria-label={t('取消聚焦节点', 'Clear selected node')}
                className={cn('press grid h-8 w-8 shrink-0 place-items-center rounded-xl', hudSubtleBtn)}
              >
                <Icon name="close" className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-2.5 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => actions.openEditor(selectedNode.id, 'full')}
                className={cn(
                  'press inline-flex h-9 flex-1 items-center justify-center rounded-xl px-4 text-caption font-semibold transition-colors',
                  darkHud
                    ? 'bg-sky-500 text-slate-950 active:bg-sky-400'
                    : 'bg-[#174866] text-white active:bg-[#113952]',
                )}
              >
                {t('打开', 'Open')}
              </button>
              <button
                type="button"
                onClick={() => setDetailSheetOpen(true)}
                className={cn(
                  'press inline-flex h-9 items-center justify-center gap-1 rounded-xl border px-3 text-caption font-medium transition-colors',
                  darkHud
                    ? 'border-white/14 bg-white/[0.06] text-slate-200 active:bg-white/12'
                    : 'border-[#ccd7df] bg-white text-[#293742] active:bg-[#eef3f7]',
                )}
              >
                <span>{t('关联详情', 'Details')}</span>
              </button>
              <button
                type="button"
                onClick={() => cameraControlsRef.current?.flyTo(selectedNode.x, selectedNode.y, 2.55)}
                aria-label={t('推进至 L4 卡片明细', 'Zoom to L4 detail')}
                className={cn(
                  'press grid h-9 w-9 shrink-0 place-items-center rounded-xl border transition-colors',
                  darkHud
                    ? 'border-white/14 bg-white/[0.06] text-slate-200 active:bg-white/12'
                    : 'border-[#ccd7df] bg-white text-[#293742] active:bg-[#eef3f7]',
                )}
              >
                <Icon name="target" className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Bottom Sheet：知识大洲与区域目录 */}
      <Sheet
        open={directoryOpen}
        onClose={() => setDirectoryOpen(false)}
        title={t('知识大洲与区域', 'Continents & Regions')}
        subtitle={t(
          `${atlas.continents.length} 个板块 · ${atlas.nodes.length} 张卡片`,
          `${atlas.continents.length} clusters · ${atlas.nodes.length} notes`,
        )}
        headerAction={
          <button
            type="button"
            onClick={() => {
              cameraControlsRef.current?.fitAll();
              setDirectoryOpen(false);
            }}
            className="press rounded-lg px-2.5 py-1.5 text-caption font-medium text-accent-700 hover:bg-accent-50"
          >
            {t('回到全览', 'Overview')}
          </button>
        }
        size="sm"
        zIndexClass="z-[85]"
      >
        <div className="space-y-2 px-4 pb-6 pt-2">
          {atlas.continents.map((cont, idx) => {
            const tone = world.continents[cont.colorIndex % world.continents.length];
            const subRegs = cont.regionIds
              .map((id) => regionById.get(id))
              .filter((r): r is AtlasRegion => Boolean(r));
            return (
              <div key={cont.id} className="rounded-xl border border-line bg-surface p-2">
                <button
                  type="button"
                  onClick={() => {
                    cameraControlsRef.current?.fitContinent(cont);
                    setDirectoryOpen(false);
                  }}
                  className="press flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left"
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: tone.accent,
                      boxShadow: visualStyle !== 'atlas' ? `0 0 8px ${tone.accent}` : undefined,
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body font-semibold text-ink-900">
                      {visualStyle === 'tech' ? `SEC-${String(idx + 1).padStart(2, '0')} ` : ''}
                      {cont.label}
                    </div>
                    {cont.subtitle ? (
                      <div className="truncate text-micro text-ink-400">{cont.subtitle}</div>
                    ) : null}
                  </div>
                  <span className="shrink-0 font-mono text-micro tabular-nums text-ink-400">
                    {cont.cardIds.length}
                  </span>
                </button>
                {subRegs.length > 1 ? (
                  <div className="mt-1.5 flex flex-wrap gap-1.5 pl-5 pr-1">
                    {subRegs.map((reg) => (
                      <button
                        key={reg.id}
                        type="button"
                        onClick={() => {
                          cameraControlsRef.current?.flyTo(reg.cx, reg.cy, 1.52);
                          setDirectoryOpen(false);
                        }}
                        className="press rounded-md border border-line bg-paper px-2 py-1 text-micro text-ink-700"
                      >
                        {reg.label}
                        <span className="ml-1 font-mono text-[10px] text-ink-400">{reg.cardIds.length}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </Sheet>

      {/* Bottom Sheet：视图、筛选与图层控制 */}
      <Sheet
        open={controlsOpen}
        onClose={() => setControlsOpen(false)}
        title={t('视图与图层', 'View & Layers')}
        size="sm"
        zIndexClass="z-[85]"
      >
        <div className="space-y-4 px-4 pb-6 pt-2 text-body">
          {/* 视觉世界 */}
          <div>
            <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-ink-400">
              {t('视觉风格', 'Visual World')}
            </p>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-paper-deep p-1">
              {(
                [
                  { id: 'neural', zh: '神经星图', en: 'Neural' },
                  { id: 'atlas', zh: '测绘地形', en: 'Atlas' },
                  { id: 'tech', zh: '全息科技', en: 'Tech' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => selectVisualStyle(opt.id)}
                  className={cn(
                    'press rounded-lg py-1.5 text-caption font-medium transition-colors',
                    visualStyle === opt.id ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500',
                  )}
                >
                  {lang === 'en' ? opt.en : opt.zh}
                </button>
              ))}
            </div>
          </div>

          {/* 范围筛选 */}
          <div>
            <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-ink-400">
              {t('知识范围', 'Scope')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setLibraryFilter('')}
                className={cn(
                  'press rounded-xl border px-3 py-1.5 text-caption font-medium transition-colors',
                  !libraryFilter
                    ? 'border-ink-900 bg-ink-900 text-white'
                    : 'border-line bg-surface text-ink-700',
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
                    'press rounded-xl border px-3 py-1.5 text-caption font-medium transition-colors',
                    libraryFilter === lib.id
                      ? 'border-ink-900 bg-ink-900 text-white'
                      : 'border-line bg-surface text-ink-700',
                  )}
                >
                  {lib.icon} {lib.title}
                </button>
              ))}
            </div>
          </div>

          {/* 空间分布算法 */}
          <div>
            <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-ink-400">
              {t('空间分布算法', 'Projection')}
            </p>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-paper-deep p-1">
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
                    'press rounded-lg py-1.5 text-caption font-medium transition-colors',
                    layoutMode === opt.id ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500',
                  )}
                >
                  {lang === 'en' ? opt.en : opt.zh}
                </button>
              ))}
            </div>
          </div>

          {/* 着色维度 */}
          <div>
            <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-ink-400">
              {t('着色维度', 'Color By')}
            </p>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-paper-deep p-1">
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
                    'press rounded-lg py-1.5 text-caption font-medium transition-colors',
                    colorMode === opt.id ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500',
                  )}
                >
                  {lang === 'en' ? opt.en : opt.zh}
                </button>
              ))}
            </div>
          </div>

          {/* 图层开关 */}
          <div className="space-y-1 border-t border-line-soft pt-3">
            <label className="flex cursor-pointer items-center justify-between rounded-xl px-1.5 py-2">
              <span className="text-ink-800">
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
                className="h-4 w-4 accent-sky-500"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between rounded-xl px-1.5 py-2">
              <span className="text-ink-800">{t('显式双链 / 白板连线', 'Explicit & board links')}</span>
              <input
                type="checkbox"
                checked={showExplicitEdges}
                onChange={(e) => setShowExplicitEdges(e.target.checked)}
                className="h-4 w-4 accent-sky-500"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between rounded-xl px-1.5 py-2">
              <span className="text-ink-800">{t('语义近邻突触', 'Semantic similarity bridges')}</span>
              <input
                type="checkbox"
                checked={showSemanticEdges}
                onChange={(e) => setShowSemanticEdges(e.target.checked)}
                className="h-4 w-4 accent-sky-500"
              />
            </label>
            {visualStyle !== 'atlas' ? (
              <label className="flex cursor-pointer items-center justify-between rounded-xl px-1.5 py-2">
                <span className="text-ink-800">{t('神经 / 数据流动态脉冲', 'Live signal impulses')}</span>
                <input
                  type="checkbox"
                  checked={showPulses}
                  onChange={(e) => setShowPulses(e.target.checked)}
                  className="h-4 w-4 accent-sky-500"
                />
              </label>
            ) : null}
            <label className="flex cursor-pointer items-center justify-between rounded-xl px-1.5 py-2">
              <span className="text-ink-800">{t('鹰眼缩略图', 'Radar minimap')}</span>
              <input
                type="checkbox"
                checked={showMinimap}
                onChange={(e) => setShowMinimap(e.target.checked)}
                className="h-4 w-4 accent-sky-500"
              />
            </label>
          </div>

          {/* 语义引擎状态 */}
          <div className="border-t border-line-soft pt-3">
            <div className="flex items-center justify-between text-caption">
              <span className="text-ink-500">{t('测绘引擎', 'Semantic Engine')}</span>
              <span
                className={cn(
                  'rounded-md px-2 py-0.5 font-mono text-[11px] font-medium',
                  atlas.semanticEngine === 'neural'
                    ? 'bg-emerald-500/15 text-emerald-700'
                    : 'bg-paper-deep text-ink-600',
                )}
              >
                {atlas.semanticEngine === 'neural'
                  ? t(
                      `神经向量 ${Math.round(atlas.neuralCoverage * 100)}%`,
                      `Neural ${Math.round(atlas.neuralCoverage * 100)}%`,
                    )
                  : t('离线 TF-IDF', 'Offline TF-IDF')}
              </span>
            </div>
            {atlas.semanticEngine !== 'neural' ? (
              <button
                type="button"
                onClick={() => {
                  setControlsOpen(false);
                  actions.openSettings();
                }}
                className="press mt-2.5 w-full rounded-xl border border-line bg-surface px-3 py-2 text-caption font-medium text-accent-700"
              >
                {t('前往设置启用神经向量增强…', 'Open Settings for Neural Embeddings…')}
              </button>
            ) : null}
          </div>
        </div>
      </Sheet>

      {/* Bottom Sheet：选中节点完整详情与语义关联 */}
      <Sheet
        open={detailSheetOpen && Boolean(selectedNode)}
        onClose={() => setDetailSheetOpen(false)}
        title={selectedNode?.title ?? ''}
        subtitle={
          selectedNode
            ? `${selectedNode.libraryIcon} ${selectedNode.libraryTitle}${selectedNode.folderTitle ? ` · ${selectedNode.folderTitle}` : ''} · ${formatDateCompact(selectedNode.updatedAt)}`
            : undefined
        }
        size="sm"
        zIndexClass="z-[85]"
        footer={
          selectedNode ? (
            <div className="flex items-center gap-2 px-4 py-3">
              <button
                type="button"
                onClick={() => {
                  setDetailSheetOpen(false);
                  actions.openEditor(selectedNode.id, 'full');
                }}
                className="press flex h-10 flex-1 items-center justify-center rounded-xl bg-ink-900 text-caption font-semibold text-white"
              >
                {t('打开编辑器', 'Open Note')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDetailSheetOpen(false);
                  cameraControlsRef.current?.flyTo(selectedNode.x, selectedNode.y, 2.55);
                }}
                className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-surface text-ink-700"
                aria-label={t('推进至 L4 卡片明细', 'Zoom to L4 detail')}
              >
                <Icon name="target" className="h-4 w-4" />
              </button>
            </div>
          ) : undefined
        }
      >
        {selectedNode ? (
          <div className="space-y-4 px-4 pb-6 pt-2">
            {selectedNode.tags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {selectedNode.tags.slice(0, 6).map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md bg-accent-50 px-2 py-0.5 text-micro font-medium text-accent-700"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            ) : null}

            {selectedNode.excerpt ? (
              <p className="text-body leading-relaxed text-ink-700">{selectedNode.excerpt}</p>
            ) : null}

            {selectedNode.headings.length > 0 ? (
              <div className="rounded-xl border border-line bg-paper p-3">
                <p className="mb-1.5 text-micro font-semibold text-ink-400">{t('文内大纲', 'Outline')}</p>
                <ul className="space-y-1 text-caption text-ink-700">
                  {selectedNode.headings.map((h, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span className="font-mono text-micro text-accent-700">§</span>
                      <span className="truncate">{h}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {selectedExplicitLinks.length > 0 ? (
              <div className="border-t border-line-soft pt-3">
                <div className="mb-2 flex items-center justify-between text-micro font-semibold text-ink-400">
                  <span>{t('已建立连接', 'Explicit Links')}</span>
                  <span className="font-mono tabular-nums">{selectedExplicitLinks.length}</span>
                </div>
                <div className="space-y-1.5">
                  {selectedExplicitLinks.slice(0, 8).map(({ node, kind, label }) => (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => {
                        setDetailSheetOpen(false);
                        focusNodeOnMap(node, 1.62);
                      }}
                      className="press flex w-full items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-left"
                    >
                      <span className="min-w-0 flex-1 truncate text-caption font-medium text-ink-900">
                        {node.title}
                      </span>
                      <span className="shrink-0 rounded bg-paper-deep px-1.5 py-0.5 text-[10px] text-ink-500">
                        {label || (kind === 'board' ? t('白板', 'Board') : t('双链', 'Link'))}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="border-t border-line-soft pt-3">
              <div className="mb-2 flex items-center justify-between text-micro font-semibold text-ink-400">
                <span>{t('语义相近 · 潜在关联', 'Semantic Neighbors (Unlinked)')}</span>
                <span className="font-mono tabular-nums">{selectedUnlinkedSemantic.length}</span>
              </div>
              {selectedUnlinkedSemantic.length === 0 ? (
                <p className="text-caption text-ink-400">
                  {t('暂无未连接的强语义近邻。', 'No unlinked close semantic neighbors.')}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {selectedUnlinkedSemantic.map((nb) => (
                    <button
                      key={nb.cardId}
                      type="button"
                      onClick={() => {
                        setDetailSheetOpen(false);
                        focusNodeOnMap(nb.node, 1.62);
                      }}
                      className="press flex w-full flex-col gap-1 rounded-xl border border-line bg-surface px-3 py-2 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 flex-1 truncate text-caption font-medium text-ink-900">
                          {nb.node.title}
                        </span>
                        <span className="shrink-0 font-mono text-micro font-semibold tabular-nums text-amber-700">
                          {Math.round(nb.score * 100)}%
                        </span>
                      </div>
                      {nb.sharedTerms.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {nb.sharedTerms.map((term) => (
                            <span
                              key={term}
                              className="rounded bg-paper-deep px-1.5 py-0.5 text-[10px] text-ink-500"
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
        ) : null}
      </Sheet>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 60fps 三套独立渲染引擎画布 + 双指捏合缩放 + 可选鹰眼雷达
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
  themeKey,
  lang,
  controlsRef,
  onZoomChange,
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
  themeKey: string;
  lang: string;
  controlsRef: React.MutableRefObject<AtlasCameraControls | null>;
  onZoomChange: (zoom: number) => void;
  onSelectNode: (id: string | null) => void;
  onOpenNode: (id: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);

  const cameraRef = useRef<CameraState>({ x: 0, y: 0, zoom: 0.65 });
  const flyRef = useRef<FlyAnimation | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origCamX: number;
    origCamY: number;
    moved: boolean;
  } | null>(null);
  const pinchBaseRef = useRef<{
    zoom: number;
    worldX: number;
    worldY: number;
  } | null>(null);
  const suppressTapUntilRef = useRef(0);
  const minimapDragRef = useRef(false);
  const hitTargetsRef = useRef<CanvasHitTargets>({ nodes: [], continents: [], regions: [] });
  const viewportSizeRef = useRef({ width: 390, height: 640 });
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
    themeKey,
    lang,
    onZoomChange,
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
    themeKey,
    lang,
    onZoomChange,
    onSelectNode,
    onOpenNode,
  };

  // 双指捏合缩放 + 双指平移（以双指中点为锚点）
  const { pinchingRef } = usePinchZoom({
    elementRef: hostRef,
    ignoreSelector: '[data-atlas-chrome]',
    onStart: ({ centerX, centerY }) => {
      flyRef.current = null;
      dragRef.current = null;
      const { width, height } = viewportSizeRef.current;
      const cam = cameraRef.current;
      const mx = centerX - width / 2;
      const my = centerY - height / 2;
      pinchBaseRef.current = {
        zoom: cam.zoom,
        worldX: (mx - cam.x) / cam.zoom,
        worldY: (my - cam.y) / cam.zoom,
      };
    },
    onMove: ({ scale, centerX, centerY }) => {
      const base = pinchBaseRef.current;
      if (!base) return;
      const { width, height } = viewportSizeRef.current;
      const nextZoom = Math.max(ATLAS_ZOOM_MIN, Math.min(ATLAS_ZOOM_MAX, base.zoom * scale));
      const mx = centerX - width / 2;
      const my = centerY - height / 2;
      cameraRef.current = {
        x: mx - base.worldX * nextZoom,
        y: my - base.worldY * nextZoom,
        zoom: nextZoom,
      };
      drawRequestRef.current();
    },
    onEnd: () => {
      pinchBaseRef.current = null;
      suppressTapUntilRef.current = performance.now() + 220;
    },
  });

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
    (bounds: { minX: number; minY: number; maxX: number; maxY: number }, maxZoom = 1.12): CameraState => {
      const { width, height } = viewportSizeRef.current;
      const spanW = Math.max(220, bounds.maxX - bounds.minX);
      const spanH = Math.max(220, bounds.maxY - bounds.minY);
      const padW = Math.max(100, width - 56);
      const padH = Math.max(120, height - 130);
      const zoom = Math.max(ATLAS_ZOOM_MIN, Math.min(maxZoom, Math.min(padW / spanW, padH / spanH)));
      const cx = (bounds.minX + bounds.maxX) / 2;
      const cy = (bounds.minY + bounds.maxY) / 2;
      return { x: -cx * zoom, y: -cy * zoom, zoom };
    },
    [],
  );

  const startFly = useCallback((target: CameraState, duration = 380) => {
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
        startFly({ x: -worldX * clamped, y: -worldY * clamped, zoom: clamped }, 420);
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
        startFly({ x: cur.x * ratio, y: cur.y * ratio, zoom: targetZoom }, 340);
      },
      fitAll: () => {
        const next = computeFitCamera(propsRef.current.atlas.worldBounds, 1.0);
        startFly(next, 380);
      },
      fitContinent: (continent: AtlasContinent) => {
        const next = computeFitCamera(continent.bounds, 1.42);
        const minRegional = Math.max(next.zoom, 0.85);
        const ratio = minRegional / next.zoom;
        startFly({ x: next.x * ratio, y: next.y * ratio, zoom: minRegional }, 420);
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
      const fitted = computeFitCamera(atlas.worldBounds, 0.9);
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
    themeKey,
    lang,
  ]);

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
      const mmW = 120;
      const mmH = 78;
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
      const scale = Math.min((mmW - 10) / spanW, (mmH - 10) / spanH);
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
          const rad = Math.max(6, cont.radius * scale * 1.15);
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
            ctx.lineWidth = 0.6;
            ctx.stroke();
          }
        }
      }

      for (const node of curAtlas.nodes) {
        const tone = world.continents[node.colorIndex % world.continents.length];
        ctx.beginPath();
        ctx.arc(node.x * scale + ox, node.y * scale + oy, node.id === selId ? 2.4 : 1.15, 0, Math.PI * 2);
        ctx.fillStyle = node.id === selId ? world.focusGlow : tone.accent;
        ctx.fill();
      }

      const cam = cameraRef.current;
      const { width, height } = viewportSizeRef.current;
      const viewLeft = (-width / 2 - cam.x) / cam.zoom;
      const viewRight = (width / 2 - cam.x) / cam.zoom;
      const viewTop = (-height / 2 - cam.y) / cam.zoom;
      const viewBottom = (height / 2 - cam.y) / cam.zoom;
      ctx.fillStyle = world.isDarkChrome ? 'rgba(56, 189, 248, 0.14)' : 'rgba(23, 72, 102, 0.12)';
      const rx = viewLeft * scale + ox;
      const ry = viewTop * scale + oy;
      const rw = Math.max(6, (viewRight - viewLeft) * scale);
      const rh = Math.max(6, (viewBottom - viewTop) * scale);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = world.explicitLink;
      ctx.lineWidth = 1;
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

      // LAYER 1 · 环境背景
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

        // 紧凑罗盘玫瑰
        const crx = width - 34;
        const cry = 76;
        ctx.translate(crx, cry);
        ctx.strokeStyle = world.gridText;
        ctx.fillStyle = world.gridText;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(0, 0, 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -17);
        ctx.lineTo(3.2, -3.2);
        ctx.lineTo(0, -6.5);
        ctx.lineTo(-3.2, -3.2);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, 17);
        ctx.lineTo(2.4, 3.2);
        ctx.lineTo(-2.4, 3.2);
        ctx.closePath();
        ctx.stroke();
        ctx.font = '700 7.5px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText('N', 0, -18);
        ctx.restore();
      }

      // 聚焦邻域与搜索高亮集合
      const activeNeighbors = new Set<string>();
      const activeSemanticSet = new Set<string>();
      if (selId) {
        activeNeighbors.add(selId);
        const focusNode = nodeMap.get(selId);
        if (focusNode) {
          for (const nb of focusNode.semanticNeighbors) {
            activeNeighbors.add(nb.cardId);
            if (!nb.isExplicitlyLinked) activeSemanticSet.add(nb.cardId);
          }
        }
        for (const e of curAtlas.edges) {
          if (e.source === selId) activeNeighbors.add(e.target);
          else if (e.target === selId) activeNeighbors.add(e.source);
        }
      }

      const q = curSearch.trim().toLowerCase();
      const searchMatchSet = new Set<string>();
      if (q) {
        for (const n of curAtlas.nodes) {
          if (
            n.title.toLowerCase().includes(q) ||
            n.tags.some((tg) => tg.toLowerCase().includes(q.replace(/^#/, ''))) ||
            n.excerpt.toLowerCase().includes(q)
          ) {
            searchMatchSet.add(n.id);
          }
        }
      }

      // LAYER 2 · 世界坐标层
      ctx.save();
      ctx.translate(width / 2 + cam.x, height / 2 + cam.y);
      ctx.scale(cam.zoom, cam.zoom);

      // 2a. 板块轮廓 / 星云 / 战术防区 / 地形等高线
      if (curShowTerrain && alphas.terrain > 0.04) {
        if (style === 'neural') {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          for (const cont of curAtlas.continents) {
            const tone = world.continents[cont.colorIndex % world.continents.length];
            const members = nodesByContinentRef.current.get(cont.id) ?? [];
            const baseAlpha = alphas.terrain * (selId ? 0.42 : 0.92);

            const mainR = Math.max(120, cont.radius * 1.48);
            const gMain = ctx.createRadialGradient(cont.cx, cont.cy, 8, cont.cx, cont.cy, mainR);
            gMain.addColorStop(0, rgba(tone.rgb, 0.16 * baseAlpha));
            gMain.addColorStop(0.5, rgba(tone.rgb, 0.065 * baseAlpha));
            gMain.addColorStop(1, rgba(tone.rgb, 0));
            ctx.fillStyle = gMain;
            ctx.beginPath();
            ctx.arc(cont.cx, cont.cy, mainR, 0, Math.PI * 2);
            ctx.fill();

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

            traceHull();
            ctx.strokeStyle = rgba(tone.rgb, 0.48 * alphaMul);
            ctx.lineWidth = 1.25 / Math.sqrt(cam.zoom);
            ctx.stroke();

            ctx.fillStyle = rgba(tone.rgb, 0.88 * alphaMul);
            const tick = 2.6 / Math.sqrt(cam.zoom);
            for (const [px, py] of cont.hull) {
              ctx.fillRect(px - tick, py - tick, tick * 2, tick * 2);
            }
            ctx.restore();
          }
        } else {
          for (const cont of curAtlas.continents) {
            const tone = world.continents[cont.colorIndex % world.continents.length];
            const landAlpha = alphas.terrain * (selId ? 0.55 : 1);

            const drawPolyPath = (pts: Array<[number, number]>, closed: boolean) => {
              ctx.beginPath();
              ctx.moveTo(pts[0][0], pts[0][1]);
              for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
              if (closed) ctx.closePath();
            };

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

      // 2c. L1 跨洲通道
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

          if (animateSignals && !selId && bIdx < 10) {
            const t = (timeSec * (0.18 + (bIdx % 3) * 0.05) + bIdx * 0.31) % 1;
            const [px, py] = quadPoint(cA.cx, cA.cy, ctrlX, ctrlY, cB.cx, cB.cy, t);
            ctx.setLineDash([]);
            ctx.globalAlpha = alphas.continentBridge * 0.9;
            const pulseR = 3.0 / Math.sqrt(cam.zoom);
            if (style === 'tech') {
              ctx.fillStyle = world.focusGlow;
              ctx.fillRect(px - pulseR, py - pulseR, pulseR * 2, pulseR * 2);
            } else {
              const pg = ctx.createRadialGradient(px, py, 0, px, py, pulseR * 3.0);
              pg.addColorStop(0, '#ffffff');
              pg.addColorStop(0.35, toneA.accent);
              pg.addColorStop(1, rgba(toneA.rgb, 0));
              ctx.fillStyle = pg;
              ctx.beginPath();
              ctx.arc(px, py, pulseR * 3.0, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();
        });
      }

      // 2d. 细粒度显式连接与语义突触
      const edgeVisibility = Math.max(alphas.detailEdges, selId ? 0.95 : style === 'neural' ? 0.38 : 0);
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

          const touchesActive = selId ? edge.source === selId || edge.target === selId : false;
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
          const lineAlpha = selId
            ? touchesActive
              ? 0.92
              : 0.05
            : isSemantic
              ? alphas.detailEdges * 0.28
              : Math.max(0.24, alphas.detailEdges * 0.62);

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

          if (animateSignals && (touchesActive || (!selId && !isSemantic && pulseCounter < 14))) {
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

        if (selId && curShowSemantic) {
          const focusNode = nodeMap.get(selId);
          if (focusNode) {
            focusNode.semanticNeighbors.slice(0, 4).forEach((nb, nbIdx) => {
              if (nb.isExplicitlyLinked) return;
              const target = nodeMap.get(nb.cardId);
              if (!target) return;
              const alreadyDrawn = curAtlas.edges.some(
                (e) =>
                  (e.source === selId && e.target === nb.cardId) ||
                  (e.target === selId && e.source === nb.cardId),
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

        for (const item of edgeMatchLabels.slice(0, 6)) {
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

      // LAYER 3 · 屏幕像素锐利层
      const hits: CanvasHitTargets = { nodes: [], continents: [], regions: [] };
      const occupiedLabels: ScreenBox[] = [];

      const drawOrderedNodes = [...curAtlas.nodes].sort((a, b) => {
        const pa = a.id === selId ? 4 : activeNeighbors.has(a.id) ? 2 : a.isLandmark ? 1 : 0;
        const pb = b.id === selId ? 4 : activeNeighbors.has(b.id) ? 2 : b.isLandmark ? 1 : 0;
        return pa - pb || a.importance - b.importance;
      });

      const isMicroMode = alphas.microCard > 0.35;
      const l4ExpandedIds = new Set<string>();
      const l4PlacedCardBoxes: ScreenBox[] = [];
      if (isMicroMode) {
        const l4Priority = [...curAtlas.nodes].sort((a, b) => {
          const sa =
            (a.id === selId ? 200 : 0) +
            (searchMatchSet.has(a.id) ? 80 : 0) +
            (activeNeighbors.has(a.id) ? 50 : 0) +
            (a.isLandmark ? 24 : 0) +
            a.importance * 12;
          const sb =
            (b.id === selId ? 200 : 0) +
            (searchMatchSet.has(b.id) ? 80 : 0) +
            (activeNeighbors.has(b.id) ? 50 : 0) +
            (b.isLandmark ? 24 : 0) +
            b.importance * 12;
          return sb - sa;
        });
        const cardW = Math.min(184, Math.max(146, 140 + (cam.zoom - 2.1) * 22));
        for (const node of l4Priority) {
          const [sx, sy] = worldToScreen(node.x, node.y);
          if (sx < -150 || sx > width + 150 || sy < -130 || sy > height + 130) continue;
          const cardH = node.headings.length > 0 ? 108 : 88;
          const box: ScreenBox = { x1: sx - cardW / 2, y1: sy - cardH / 2, x2: sx + cardW / 2, y2: sy + cardH / 2 };
          if (node.id === selId || !l4PlacedCardBoxes.some((b) => boxesOverlap(box, b, 8))) {
            l4ExpandedIds.add(node.id);
            l4PlacedCardBoxes.push(box);
          }
        }
      }

      for (const node of drawOrderedNodes) {
        const [sx, sy] = worldToScreen(node.x, node.y);
        if (sx < -150 || sx > width + 150 || sy < -130 || sy > height + 130) continue;

        const isSel = node.id === selId;
        const isSearchMatch = q ? searchMatchSet.has(node.id) : false;
        const dimmed = (selId && !activeNeighbors.has(node.id)) || (q && !isSearchMatch && !isSel);
        const tone = nodeToneOf(node);
        const accent = nodeAccentColor(node);

        if (isMicroMode && l4ExpandedIds.has(node.id)) {
          const cardW = Math.min(184, Math.max(146, 140 + (cam.zoom - 2.1) * 22));
          const hasHeadings = node.headings.length > 0;
          const cardH = hasHeadings ? 108 : 88;
          const cx = sx - cardW / 2;
          const cy = sy - cardH / 2;

          ctx.save();
          ctx.globalAlpha = dimmed ? 0.2 : Math.min(1, alphas.microCard);
          ctx.shadowColor = world.isDarkChrome ? 'rgba(0, 0, 0, 0.55)' : 'rgba(22, 42, 56, 0.16)';
          ctx.shadowBlur = isSel ? 22 : 12;
          ctx.shadowOffsetY = 5;

          if (style === 'tech') drawChamferRect(ctx, cx, cy, cardW, cardH, 7);
          else drawRoundedRect(ctx, cx, cy, cardW, cardH, 11);

          ctx.fillStyle = world.cardBg;
          ctx.fill();
          ctx.shadowColor = 'transparent';

          ctx.lineWidth = isSel ? 1.8 : isSearchMatch ? 1.4 : 1;
          ctx.strokeStyle = isSel ? world.focusGlow : isSearchMatch ? accent : world.cardBorder;
          ctx.stroke();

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

          ctx.beginPath();
          if (style === 'tech') {
            ctx.fillStyle = accent;
            ctx.fillRect(cx + 9, cy + 12, 6, 6);
          } else {
            ctx.arc(cx + 13, cy + 15, 3.8, 0, Math.PI * 2);
            ctx.fillStyle = accent;
            ctx.fill();
          }

          ctx.font = '600 11.5px Inter, system-ui, -apple-system, "PingFang SC", sans-serif';
          ctx.fillStyle = world.inkPrimary;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const titleLine = wrapCanvasLines(ctx, node.title, cardW - 30, 1)[0] ?? node.title;
          ctx.fillText(titleLine, cx + 22, cy + 15);

          ctx.font = '9.5px Inter, system-ui, -apple-system, "PingFang SC", sans-serif';
          ctx.fillStyle = world.inkMuted;
          const metaText = `${node.libraryTitle}${node.tags.length > 0 ? ` · #${node.tags[0]}` : ''}`;
          const metaClip = wrapCanvasLines(ctx, metaText, cardW - 20, 1)[0] ?? metaText;
          ctx.fillText(metaClip, cx + 10, cy + 30);

          if (node.excerpt) {
            ctx.font = '10px Inter, system-ui, -apple-system, "PingFang SC", sans-serif';
            ctx.fillStyle = world.inkSecondary;
            const lines = wrapCanvasLines(ctx, node.excerpt, cardW - 20, 2);
            lines.forEach((line, idx) => {
              ctx.fillText(line, cx + 10, cy + 45 + idx * 13.5);
            });
          }

          ctx.beginPath();
          ctx.moveTo(cx + 10, cy + cardH - 21);
          ctx.lineTo(cx + cardW - 10, cy + cardH - 21);
          ctx.strokeStyle = world.cardDivider;
          ctx.lineWidth = 0.8;
          ctx.stroke();

          ctx.font = '9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          if (hasHeadings) {
            const headingStr = `§ ${node.headings.slice(0, 2).join(' · ')}`;
            const hClip = wrapCanvasLines(ctx, headingStr, cardW - 20, 1)[0] ?? headingStr;
            ctx.fillStyle = accent;
            ctx.fillText(hClip, cx + 10, cy + cardH - 11);
          } else {
            ctx.fillStyle = world.inkMuted;
            const stats =
              curLang === 'en'
                ? `${node.explicitDegree} links · ${node.semanticDegree} rel`
                : `${node.explicitDegree} 双链 · ${node.semanticDegree} 语义`;
            ctx.fillText(stats, cx + 10, cy + cardH - 11);
          }

          ctx.restore();
          hits.nodes.push({ node, sx, sy, rx: cardW / 2, ry: cardH / 2, isCard: true });
          occupiedLabels.push({ x1: cx, y1: cy, x2: cx + cardW, y2: cy + cardH });
        } else {
          const scaleFactor = Math.max(0.58, Math.min(1.45, Math.pow(cam.zoom, 0.52)));
          const r = Math.max(
            3.2,
            (cam.zoom < 0.56 ? node.radius * 0.54 : node.radius * 0.88) * scaleFactor + (isSel ? 2.6 : 0),
          );

          ctx.save();
          ctx.globalAlpha = dimmed ? 0.16 : 1;

          if (style === 'neural') {
            const glowR = r * (isSel ? 3.8 : node.isLandmark ? 3.0 : 2.3);
            const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, glowR);
            g.addColorStop(0, rgba(tone.rgb, isSel ? 0.72 : 0.44));
            g.addColorStop(0.45, rgba(tone.rgb, 0.16));
            g.addColorStop(1, rgba(tone.rgb, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(sx, sy, glowR, 0, Math.PI * 2);
            ctx.fill();

            if (isSel || isSearchMatch || (selId && activeSemanticSet.has(node.id))) {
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

            ctx.beginPath();
            ctx.arc(sx, sy, r, 0, Math.PI * 2);
            ctx.fillStyle = accent;
            ctx.fill();

            ctx.beginPath();
            ctx.arc(sx, sy, Math.max(1.3, r * 0.44), 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
          } else if (style === 'tech') {
            if (isSel || isSearchMatch) {
              const boxR = r + 7;
              const arm = 4.5;
              ctx.strokeStyle = isSel ? world.focusGlow : '#ffb020';
              ctx.lineWidth = 1.4;
              ctx.beginPath();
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
            ctx.lineWidth = isSel ? 2 : 1.3;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(sx - 1.3, sy - 1.3, 2.6, 2.6);
          } else {
            if (isSel || isSearchMatch || (selId && activeSemanticSet.has(node.id))) {
              ctx.beginPath();
              ctx.arc(sx, sy, r + 5.5, 0, Math.PI * 2);
              ctx.strokeStyle = isSel ? world.focusGlow : isSearchMatch ? '#d97706' : world.semanticLink;
              ctx.lineWidth = isSel ? 2 : 1.4;
              if (!isSel && !isSearchMatch) ctx.setLineDash([3, 2.5]);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            if (node.isLandmark) {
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
          // 移动端扩大命中热区至 ≥20px 半径，手指轻点更准确
          hits.nodes.push({ node, sx, sy, rx: Math.max(r + 12, 20), ry: Math.max(r + 12, 20), isCard: false });
        }
      }

      // LAYER 4 · 防碰撞高质量排版文字层
      const tryPlaceLabel = (box: ScreenBox, force = false): boolean => {
        if (!force && occupiedLabels.some((other) => boxesOverlap(box, other, 5))) return false;
        occupiedLabels.push(box);
        return true;
      };

      if (alphas.continentTitle > 0.08) {
        const sortedContinents = [...curAtlas.continents].sort((a, b) => b.cardIds.length - a.cardIds.length);
        sortedContinents.forEach((cont, cIdx) => {
          const [sx, sy] = worldToScreen(cont.cx, cont.cy);
          const northShift = cam.zoom >= 0.65 ? Math.min(cont.radius * cam.zoom * 0.54, 72) : 0;
          const ly = sy - northShift;
          if (sx < -140 || sx > width + 140 || ly < -50 || ly > height + 50) return;

          const tone = world.continents[cont.colorIndex % world.continents.length];
          const fontSize = cam.zoom < 0.65 ? 13 : 11.5;
          const titleFont =
            style === 'atlas'
              ? `700 ${fontSize}px "Songti SC", "Noto Serif SC", Georgia, serif`
              : style === 'tech'
                ? `600 ${fontSize - 0.5}px ui-monospace, SFMono-Regular, Menlo, monospace`
                : `600 ${fontSize}px Inter, system-ui, -apple-system, "PingFang SC", sans-serif`;

          ctx.save();
          ctx.font = titleFont;
          const displayTitle =
            style === 'tech' ? `[${String(cIdx + 1).padStart(2, '0')}] ${cont.label}` : cont.label;
          const countText = `${cont.cardIds.length}`;
          const tw = ctx.measureText(displayTitle).width;
          ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          const countW = ctx.measureText(countText).width;
          const badgeW = Math.max(18, countW + 8);
          const pillW = style === 'atlas' ? tw + 6 + badgeW + 6 : 20 + tw + 10 + countW + 10;
          const pillH = 24;
          const box: ScreenBox = {
            x1: sx - pillW / 2 - 3,
            y1: ly - pillH / 2,
            x2: sx + pillW / 2 + 3,
            y2: ly + pillH / 2,
          };

          const isWatermark = cam.zoom > 0.92;
          if (isWatermark || tryPlaceLabel(box, false)) {
            ctx.globalAlpha = alphas.continentTitle * (selId ? 0.36 : 1);

            if (style === 'atlas') {
              const totalW = tw + 6 + badgeW;
              const startX = sx - totalW / 2;
              ctx.font = titleFont;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              ctx.shadowColor = world.isDarkChrome ? 'rgba(6, 14, 24, 0.96)' : 'rgba(248, 244, 235, 0.98)';
              ctx.shadowBlur = 7;
              ctx.fillStyle = tone.label;
              ctx.fillText(displayTitle, startX, ly);
              ctx.shadowColor = 'transparent';

              const bx = startX + tw + 6;
              drawRoundedRect(ctx, bx, ly - 7.5, badgeW, 15, 7.5);
              ctx.fillStyle = world.cardBg;
              ctx.fill();
              ctx.strokeStyle = tone.stroke;
              ctx.lineWidth = 0.9;
              ctx.stroke();
              ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.textAlign = 'center';
              ctx.fillStyle = tone.label;
              ctx.fillText(countText, bx + badgeW / 2, ly + 0.5);
            } else {
              const leftX = sx - pillW / 2;
              if (style === 'tech') drawChamferRect(ctx, leftX, ly - pillH / 2, pillW, pillH, 5);
              else drawRoundedRect(ctx, leftX, ly - pillH / 2, pillW, pillH, 12);
              ctx.fillStyle = style === 'tech' ? 'rgba(6, 14, 24, 0.88)' : 'rgba(9, 15, 28, 0.82)';
              ctx.fill();
              ctx.strokeStyle = rgba(tone.rgb, isWatermark ? 0.22 : 0.48);
              ctx.lineWidth = 1;
              ctx.stroke();

              ctx.beginPath();
              ctx.arc(leftX + 10, ly, 2.8, 0, Math.PI * 2);
              ctx.fillStyle = tone.accent;
              ctx.fill();

              ctx.font = titleFont;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = tone.label;
              ctx.fillText(displayTitle, leftX + 18, ly + 0.5);

              const sepX = leftX + 18 + tw + 5;
              ctx.beginPath();
              ctx.moveTo(sepX, ly - 4.5);
              ctx.lineTo(sepX, ly + 4.5);
              ctx.strokeStyle = rgba(tone.rgb, 0.28);
              ctx.lineWidth = 0.8;
              ctx.stroke();

              ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.textAlign = 'right';
              ctx.fillStyle = world.inkMuted;
              ctx.fillText(countText, leftX + pillW - 9, ly + 0.5);
            }

            hits.continents.push({ continent: cont, box });
          }
          ctx.restore();
        });
      }

      if (alphas.regionOverlay > 0.14 && !isMicroMode) {
        for (const reg of curAtlas.regions) {
          const parent = contMap.get(reg.continentId);
          if (!parent || parent.regionIds.length <= 1) continue;
          const [sx, sy] = worldToScreen(reg.cx, reg.cy - reg.radius * 0.44);
          if (sx < -100 || sx > width + 100 || sy < -40 || sy > height + 40) continue;

          const tone = world.continents[reg.colorIndex % world.continents.length];
          ctx.save();
          ctx.font = '600 10px Inter, system-ui, -apple-system, "PingFang SC", sans-serif';
          const text = `${reg.label} · ${reg.cardIds.length}`;
          const tw = ctx.measureText(text).width;
          const box: ScreenBox = { x1: sx - tw / 2 - 7, y1: sy - 9, x2: sx + tw / 2 + 7, y2: sy + 9 };
          if (tryPlaceLabel(box, false)) {
            ctx.globalAlpha = alphas.regionOverlay * (selId ? 0.32 : 0.92);
            if (style === 'tech') drawChamferRect(ctx, box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1, 4);
            else drawRoundedRect(ctx, box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1, 9);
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

      if (!isMicroMode && (alphas.landmarkLabel > 0.08 || alphas.nodeLabel > 0.08 || selId || q)) {
        const labelCandidates = [...curAtlas.nodes].sort((a, b) => {
          const scoreA =
            (a.id === selId ? 100 : 0) +
            (searchMatchSet.has(a.id) ? 60 : 0) +
            (activeNeighbors.has(a.id) ? 40 : 0) +
            (a.isLandmark ? 20 : 0) +
            a.importance * 10;
          const scoreB =
            (b.id === selId ? 100 : 0) +
            (searchMatchSet.has(b.id) ? 60 : 0) +
            (activeNeighbors.has(b.id) ? 40 : 0) +
            (b.isLandmark ? 20 : 0) +
            b.importance * 10;
          return scoreB - scoreA;
        });

        for (const node of labelCandidates) {
          const isForce =
            node.id === selId ||
            (q.length > 0 && searchMatchSet.has(node.id)) ||
            (Boolean(selId) && activeNeighbors.has(node.id));
          const alpha = isForce
            ? 1
            : node.isLandmark
              ? Math.max(alphas.landmarkLabel, alphas.nodeLabel)
              : alphas.nodeLabel;
          if (alpha <= 0.08) continue;

          const [sx, sy] = worldToScreen(node.x, node.y);
          if (sx < -100 || sx > width + 100 || sy < -40 || sy > height + 40) continue;

          const scaleFactor = Math.max(0.58, Math.min(1.45, Math.pow(cam.zoom, 0.52)));
          const r = Math.max(4, node.radius * 0.88 * scaleFactor);
          const maxChars = isForce ? 18 : cam.zoom > 1.45 ? 16 : 12;
          const text = node.title.length > maxChars ? `${node.title.slice(0, maxChars - 1)}…` : node.title;
          const isBold = isForce || node.isLandmark;
          const fontSize = isForce ? 11.5 : node.isLandmark ? 11 : 10.5;

          ctx.save();
          ctx.font = `${isBold ? '600' : '500'} ${fontSize}px Inter, system-ui, -apple-system, "PingFang SC", sans-serif`;
          const tw = ctx.measureText(text).width;
          const ly = sy + r + 13;
          const box: ScreenBox = { x1: sx - tw / 2 - 5, y1: ly - 8, x2: sx + tw / 2 + 5, y2: ly + 8 };

          if (tryPlaceLabel(box, node.id === selId)) {
            const dimmed = selId && !activeNeighbors.has(node.id) && !isForce;
            ctx.globalAlpha = dimmed ? 0.14 : alpha;

            if (node.id === selId) {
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
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (pinchingRef.current || dragRef.current) return;
      flyRef.current = null;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore synthetic pointer */
      }
      dragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origCamX: cameraRef.current.x,
        origCamY: cameraRef.current.y,
        moved: false,
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (pinchingRef.current) {
        dragRef.current = null;
        return;
      }
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 6) drag.moved = true;
      if (drag.moved) {
        cameraRef.current = { ...cameraRef.current, x: drag.origCamX + dx, y: drag.origCamY + dy };
        scheduleDraw();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (drag.moved || pinchingRef.current || performance.now() < suppressTapUntilRef.current) return;

      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      const hitNode = hitTestNode(sx, sy);
      if (hitNode) {
        if (propsRef.current.selectedNodeId === hitNode.id) {
          if (cameraRef.current.zoom < 1.5) controlsRef.current?.flyTo(hitNode.x, hitNode.y, 1.65);
        } else {
          propsRef.current.onSelectNode(hitNode.id);
        }
        scheduleDraw();
        return;
      }
      const hitReg = hitTestRegion(sx, sy);
      if (hitReg) {
        controlsRef.current?.flyTo(hitReg.cx, hitReg.cy, 1.54);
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
        propsRef.current.onOpenNode(hitNode.id);
        return;
      }
      const mx = sx - rect.width / 2;
      const my = sy - rect.height / 2;
      const cam = cameraRef.current;
      const wx = (mx - cam.x) / cam.zoom;
      const wy = (my - cam.y) / cam.zoom;
      const nextZoom = Math.min(ATLAS_ZOOM_MAX, cam.zoom * 1.65);
      startFly({ x: -wx * nextZoom, y: -wy * nextZoom, zoom: nextZoom }, 340);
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
  }, [controlsRef, pinchingRef, startFly]);

  const panFromMinimap = (clientX: number, clientY: number) => {
    const mm = minimapRef.current;
    if (!mm) return;
    const rect = mm.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const wb = atlas.worldBounds;
    const spanW = Math.max(100, wb.maxX - wb.minX);
    const spanH = Math.max(100, wb.maxY - wb.minY);
    const scale = Math.min((rect.width - 10) / spanW, (rect.height - 10) / spanH);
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
      <canvas ref={canvasRef} className="block h-full w-full touch-none" />

      {showMinimap ? (
        <div
          data-atlas-chrome="true"
          aria-label="知识地图鹰眼缩略图"
          className={cn(
            'absolute left-3 z-20 overflow-hidden rounded-xl border p-0.5 backdrop-blur-xl transition-[bottom] duration-200',
            selectedNodeId ? 'bottom-[180px]' : 'bottom-[56px]',
            world.isDarkChrome
              ? 'border-white/14 bg-[#0b1220]/86 shadow-[0_10px_28px_rgba(0,0,0,0.48)]'
              : 'border-[#c6d3dc] bg-[#fcfbf7]/92 shadow-[0_8px_20px_rgba(24,42,56,0.12)]',
          )}
        >
          <canvas
            ref={minimapRef}
            width={120}
            height={78}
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
            className="block h-[78px] w-[120px] rounded-lg touch-none"
          />
        </div>
      ) : null}
    </div>
  );
}
