/**
 * 白板四级语义缩放引擎（Board Semantic Zoom · 4-Tier LOD）。
 *
 * 与「知识地图」形成互补但不破坏白板自由排版：
 * - 永不修改数据库里的 `item.displayMode` 或卡片/分区坐标（100% 非破坏性视图投影）；
 * - 缩放范围 `0.22 – 2.20`，随缩放倍率自动切换四档可读粒度：
 *   - L1 分区鸟瞰（`< 0.48`）：顶层分区呈现建筑海报式宏观总览（大标题 + 子分区 + 核心卡纲要），
 *     点一下直接平滑飞入；游离卡自动转为高可读标题牌；
 *   - L2 标题纲要（`0.48 – 0.78`）：分区恢复并自动放大标题，所有卡片原地转为大字号标题纲要卡
 *     （锁住原始几何占位高度，缩放零抖动、连线不跳位）；
 *   - L3 标准摘要（`0.78 – 1.38`）：标准工作态，遵循每张卡自身的 `folded / compact / full`；
 *   - L4 全文精读（`>= 1.38`）：视口内的 `compact` 卡片自动展开富文本全文与活体交互卡，
 *     拉近即可直接精读，无需逐张手动点展开。
 */

import type { DisplayMode } from './types';

export type BoardZoomTier = 1 | 2 | 3 | 4;

export type BoardCardZoomLod =
  | 'macro_ghost'
  | 'macro_landmark'
  | 'outline'
  | 'normal'
  | 'reading';

export const BOARD_ZOOM_MIN = 0.22;
export const BOARD_ZOOM_MAX = 2.2;

export const BOARD_TIER_THRESHOLDS = {
  outline: 0.48,
  summary: 0.78,
  reading: 1.38,
} as const;

export const BOARD_TIER_SNAP_ZOOMS: Record<BoardZoomTier, number> = {
  1: 0.34,
  2: 0.62,
  3: 1.0,
  4: 1.56,
};

export function resolveBoardZoomTier(zoom: number): BoardZoomTier {
  if (!Number.isFinite(zoom)) return 3;
  if (zoom < BOARD_TIER_THRESHOLDS.outline) return 1;
  if (zoom < BOARD_TIER_THRESHOLDS.summary) return 2;
  if (zoom < BOARD_TIER_THRESHOLDS.reading) return 3;
  return 4;
}

export interface ResolveBoardCardLodInput {
  zoom: number;
  enabled: boolean;
  itemDisplayMode: DisplayMode;
  /** 该卡是否位于某个展开的顶层/嵌套分区之内 */
  inSection: boolean;
  /** 当前是否处于选中 / 悬停 / 拖拽 / 正在编辑连接状态 */
  isActive: boolean;
  /** 是否与当前画布视口相交（用于 L4 按需展开，避免屏外大批量富文本重排） */
  inViewport: boolean;
}

export interface ResolvedBoardCardLod {
  tier: BoardZoomTier;
  lod: BoardCardZoomLod;
  effectiveDisplayMode: DisplayMode;
}

export function resolveBoardCardLod(input: ResolveBoardCardLodInput): ResolvedBoardCardLod {
  const tier = resolveBoardZoomTier(input.zoom);
  if (!input.enabled) {
    return { tier, lod: 'normal', effectiveDisplayMode: input.itemDisplayMode };
  }

  if (tier === 1) {
    if (input.inSection && !input.isActive) {
      return { tier, lod: 'macro_ghost', effectiveDisplayMode: 'folded' };
    }
    return { tier, lod: 'macro_landmark', effectiveDisplayMode: 'folded' };
  }

  if (tier === 2) {
    return { tier, lod: 'outline', effectiveDisplayMode: 'folded' };
  }

  if (tier === 4) {
    if (input.itemDisplayMode === 'compact' && (input.inViewport || input.isActive)) {
      return { tier, lod: 'reading', effectiveDisplayMode: 'full' };
    }
    if (input.itemDisplayMode === 'full') {
      return { tier, lod: 'reading', effectiveDisplayMode: 'full' };
    }
    return { tier, lod: 'normal', effectiveDisplayMode: input.itemDisplayMode };
  }

  return { tier, lod: 'normal', effectiveDisplayMode: input.itemDisplayMode };
}

/** L1 鸟瞰下：顶层未折叠分区显示宏观海报封面（点击直飞进入该分区）。 */
export function shouldShowSectionMacroCover(
  depth: number,
  collapsed: boolean,
  tier: BoardZoomTier,
  enabled: boolean,
): boolean {
  return enabled && tier === 1 && depth === 0 && !collapsed;
}

/** L1 鸟瞰下：隐藏嵌套子分区细碎框线，由顶层海报里的子分区胶囊统一呈现。 */
export function shouldHideSubSectionInMacro(
  depth: number,
  tier: BoardZoomTier,
  enabled: boolean,
): boolean {
  return enabled && tier === 1 && depth > 0;
}

/** 低倍鸟瞰（< 0.48，无论是否开启语义缩放）隐藏非悬停/非编辑连线关系词胶囊，避免全尺寸胶囊堆叠遮盖画布。 */
export function shouldShowEdgeLabelAtZoom(
  tier: BoardZoomTier,
  _enabled: boolean,
  hovered: boolean,
  editing: boolean,
): boolean {
  return tier >= 2 || hovered || editing;
}

/** 根据画布缩放倍率计算连线关系词胶囊缩放比：悬停或编辑时恢复 1:1 清晰可读，缩小时按比例收敛避免压住卡片。 */
export function computeEdgeLabelScale(zoom: number, active: boolean): number {
  if (active || !Number.isFinite(zoom) || zoom >= 0.9) return 1;
  return Math.round(Math.min(1, Math.max(0.64, zoom / 0.9)) * 100) / 100;
}

/**
 * 根据连线在屏幕上的跨度计算关系词胶囊最大宽度（px）：
 * - 悬停 / 编辑时放宽至 240px 展示完整关系词；
 * - 水平连线按水平间隙收敛宽度，防止压入左右卡片正文；
 * - 垂直 / 斜向连线随缩放轻度收敛，保持行间通道整洁。
 */
export function computeEdgeLabelMaxWidth(
  dx: number,
  dy: number,
  zoom: number,
  active: boolean,
): number {
  if (active) return 240;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const safeZoom = Number.isFinite(zoom) ? zoom : 1;
  if (absDx >= absDy) {
    return Math.min(152, Math.max(48, Math.round(absDx * 0.76)));
  }
  const zoomFactor = Math.min(1, Math.max(0.65, safeZoom / 0.85));
  return Math.min(152, Math.max(88, Math.round(152 * zoomFactor)));
}

/** 两端间距极窄（< 28px）且非悬停/编辑时暂时隐去关系词胶囊，防止压在贴边卡片接缝上。 */
export function shouldHideCrampedEdgeLabel(spanPx: number, active: boolean): boolean {
  return !active && Number.isFinite(spanPx) && spanPx < 28;
}

/** 连线箭头终点外退距离：正常退 4px 轻吻卡片边缘；超短间距按跨度 25% 限幅，防止反向交叉。 */
export function computeEdgeEndPullback(
  start: { x: number; y: number },
  rawEnd: { x: number; y: number },
  maxPullback = 4,
): number {
  const span = Math.hypot(rawEnd.x - start.x, rawEnd.y - start.y);
  if (!Number.isFinite(span) || span <= 0) return 0;
  return Math.min(maxPullback, span * 0.25);
}

/**
 * 三次贝塞尔连线控制点外推距离（屏幕坐标）：
 * - 常规间距按跨度 40% 平滑弯曲，上限 180px；
 * - 相对锚点（如 下→上 / 右→左）在窄间距或低倍缩放时按正向间隙限幅，
 *   彻底杜绝控制点冲过目标卡片造成的回环与 `><` 反向穿图。
 */
export function computeBezierHandleDistance(
  start: { x: number; y: number },
  end: { x: number; y: number },
  startDir: { x: number; y: number },
  endDir: { x: number; y: number },
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const span = Math.hypot(dx, dy);
  if (!Number.isFinite(span) || span <= 1) return 0;

  let distance = Math.min(180, span * 0.4);
  const opposing = startDir.x === -endDir.x && startDir.y === -endDir.y;
  if (opposing) {
    const forwardGap = dx * startDir.x + dy * startDir.y;
    if (forwardGap > 0) {
      distance = Math.min(distance, Math.max(6, forwardGap * 0.55));
    } else {
      distance = Math.min(120, Math.max(18, span * 0.35));
    }
  } else {
    distance = Math.min(180, Math.max(Math.min(24, span * 0.35), span * 0.4));
  }
  return distance;
}

export interface SectionMacroCoverLayout {
  titlePx: number;
  metaPx: number;
  bulletPx: number;
  maxBullets: number;
  showFooter: boolean;
}

/** 计算 L1 分区鸟瞰宏观海报字号与可容纳条目数，确保底部「点击进入分区查看细节」永不被挤压裁切。 */
export function computeSectionMacroCoverLayout(
  zoom: number,
  frameHeight: number,
  subTitleCount: number,
): SectionMacroCoverLayout {
  const safeZoom = Math.max(0.24, Number.isFinite(zoom) ? zoom : 0.34);
  const titlePx = Math.round(Math.min(54, Math.max(24, 19 / safeZoom)));
  const metaPx = Math.round(Math.min(32, Math.max(15, 12 / safeZoom)));
  const bulletPx = Math.round(Math.min(34, Math.max(16, 12.5 / safeZoom)));
  const paddingY = 48; // p-6 上下内边距
  const titleBlockH = Math.ceil(titlePx * 1.3);
  const subBlockH = subTitleCount > 0 ? Math.ceil(metaPx * 1.65) + 16 : 0;
  const footerBlockH = Math.ceil(metaPx * 1.45) + 28;
  const showFooter = frameHeight >= paddingY + titleBlockH + footerBlockH + 8;
  const remainingForBullets =
    frameHeight - paddingY - titleBlockH - subBlockH - (showFooter ? footerBlockH : 0) - 16;
  const rowH = Math.ceil(bulletPx * 1.35) + 8;
  const maxBullets =
    remainingForBullets > 0 ? Math.min(4, Math.floor(remainingForBullets / rowH)) : 0;
  return { titlePx, metaPx, bulletPx, maxBullets, showFooter };
}

/** 区域/纲要级分区标题反缩放补偿倍率，保证缩小时分区标题依旧清晰易读。 */
export function computeSectionTitleScale(zoom: number, enabled: boolean): number {
  if (zoom >= 0.72) return 1;
  const ceiling = enabled ? 1.95 : 1.75;
  return Math.min(ceiling, Math.max(1, 0.72 / Math.max(0.22, zoom)));
}

/** Excalidraw 风格自适应点阵步长：低倍缩放时按 2 的幂次倍增世界步长，避免屏幕点阵过密产生摩尔纹噪点。 */
export function computeAdaptiveDotGridSpacing(
  zoom: number,
  baseStep = 22,
  minScreenPx = 16,
): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  let worldStep = baseStep;
  while (worldStep * safeZoom < minScreenPx && worldStep < baseStep * 32) {
    worldStep *= 2;
  }
  return worldStep * safeZoom;
}

/** 归一化不同浏览器/鼠标的 WheelEvent deltaMode（PIXEL/LINE/PAGE）并限幅，防止单次快速拨轮或触控板飞跃。 */
export function normalizeWheelDeltaY(deltaY: number, deltaMode: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  const multiplier = deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1;
  return Math.max(-220, Math.min(220, deltaY * multiplier));
}

/** 根据归一化后的滚轮增量计算单次缩放倍率因子。 */
export function computeWheelZoomFactor(
  deltaY: number,
  deltaMode: number,
  isPinchOrMeta: boolean,
): number {
  const normalized = normalizeWheelDeltaY(deltaY, deltaMode);
  if (normalized === 0) return 1;
  const intensity = isPinchOrMeta ? 0.0024 : 0.0016;
  return Math.exp(-normalized * intensity);
}

/** 判断世界坐标矩形是否与当前画布视口相交（带屏幕像素缓冲边距）。 */
export function rectIntersectsBoardViewport(
  rect: { x: number; y: number; width: number; height: number },
  camera: { x: number; y: number; zoom: number },
  viewport: { width: number; height: number },
  marginPx = 140,
): boolean {
  if (viewport.width <= 0 || viewport.height <= 0 || camera.zoom <= 0) return true;
  const screenLeft = rect.x * camera.zoom + camera.x;
  const screenTop = rect.y * camera.zoom + camera.y;
  const screenRight = (rect.x + rect.width) * camera.zoom + camera.x;
  const screenBottom = (rect.y + rect.height) * camera.zoom + camera.y;
  return (
    screenRight >= -marginPx &&
    screenLeft <= viewport.width + marginPx &&
    screenBottom >= -marginPx &&
    screenTop <= viewport.height + marginPx
  );
}
