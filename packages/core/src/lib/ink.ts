/**
 * 通用矢量手写墨迹引擎（v3.3）。
 *
 * 复用于三处：
 * 1. 文档内 `ink` 手写块（BlockNote + RichText 读态预览）；
 * 2. PDF 视图每页的透明墨迹批注层；
 * 3. 白板视图的自由墨迹层。
 *
 * 本模块不依赖 React，纯函数可在 Node 单测直接验证。
 */

import getStroke from 'perfect-freehand';
import type { InkPoint, InkStroke, InkTool } from '../domain/types';

export interface InkPaletteItem {
  id: string;
  label: string;
  color: string;
}

/** 纸墨色板：钢笔用深墨色，荧光笔用低干扰高亮色。 */
export const PEN_PALETTE: readonly InkPaletteItem[] = [
  { id: 'ink', label: '墨黑', color: '#1f2328' },
  { id: 'accent', label: '冰川蓝', color: '#0284c7' },
  { id: 'rose', label: '朱红', color: '#e11d48' },
  { id: 'jade', label: '玉绿', color: '#059669' },
  { id: 'amber', label: '琥珀', color: '#d97706' },
];

export const HIGHLIGHTER_PALETTE: readonly InkPaletteItem[] = [
  { id: 'yellow', label: '荧光黄', color: '#facc15' },
  { id: 'jade', label: '荧光绿', color: '#34d399' },
  { id: 'accent', label: '荧光蓝', color: '#38bdf8' },
  { id: 'rose', label: '荧光粉', color: '#fb7185' },
];

export const PEN_SIZES = [2, 3.5, 5.5] as const;
export const HIGHLIGHTER_SIZES = [14, 20, 28] as const;

export const DEFAULT_INK_WIDTH = 640;
export const DEFAULT_INK_HEIGHT = 280;

const MAX_STROKES_PER_BLOCK = 600;
const MAX_POINTS_PER_STROKE = 2000;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 采样点去抖 + 精度收敛，显著缩小 JSON 体积但不丢笔锋。 */
export function compactInkPoints(points: readonly InkPoint[], minDistance = 1.2): InkPoint[] {
  if (points.length === 0) return [];
  const out: InkPoint[] = [];
  for (let i = 0; i < points.length && out.length < MAX_POINTS_PER_STROKE; i += 1) {
    const [rawX, rawY, rawP] = points[i];
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;
    const x = round1(rawX);
    const y = round1(rawY);
    const p = round2(Number.isFinite(rawP) ? Math.min(1, Math.max(0.05, rawP)) : 0.5);
    const prev = out[out.length - 1];
    if (prev && i < points.length - 1) {
      if (Math.hypot(x - prev[0], y - prev[1]) < minDistance) continue;
    }
    out.push([x, y, p]);
  }
  return out;
}

/** 从字符串或数组安全解析 `InkStroke[]`。 */
export function parseStrokes(raw: unknown): InkStroke[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '[]') return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const result: InkStroke[] = [];
  for (const item of list.slice(0, MAX_STROKES_PER_BLOCK)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const tool: InkTool = rec.tool === 'highlighter' ? 'highlighter' : 'pen';
    const color = typeof rec.color === 'string' && rec.color.trim() ? rec.color.trim().slice(0, 32) : '#1f2328';
    const size =
      typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size > 0
        ? Math.min(64, Math.max(1, round1(rec.size)))
        : tool === 'highlighter'
          ? 18
          : 3.5;
    const opacity =
      typeof rec.opacity === 'number' && Number.isFinite(rec.opacity)
        ? Math.min(1, Math.max(0.05, round2(rec.opacity)))
        : tool === 'highlighter'
          ? 0.34
          : 1;
    if (!Array.isArray(rec.points)) continue;
    const points: InkPoint[] = [];
    for (const pt of rec.points.slice(0, MAX_POINTS_PER_STROKE)) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const x = Number(pt[0]);
      const y = Number(pt[1]);
      const p = pt.length >= 3 ? Number(pt[2]) : 0.5;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      points.push([round1(x), round1(y), round2(Number.isFinite(p) ? Math.min(1, Math.max(0.05, p)) : 0.5)]);
    }
    if (points.length === 0) continue;
    const id = typeof rec.id === 'string' && rec.id ? rec.id.slice(0, 48) : `st_${result.length + 1}`;
    result.push({ id, tool, color, size, opacity, points });
  }
  return result;
}

/** 序列化为紧凑 JSON（供 BlockNote `ink` 块 props 存储）。 */
export function serializeStrokes(strokes: readonly InkStroke[]): string {
  if (strokes.length === 0) return '[]';
  const cleaned = strokes
    .slice(0, MAX_STROKES_PER_BLOCK)
    .map((stroke) => ({
      id: stroke.id,
      tool: stroke.tool,
      color: stroke.color,
      size: round1(Number.isFinite(stroke.size) && stroke.size > 0 ? stroke.size : 3.5),
      ...(stroke.opacity !== undefined && stroke.opacity !== 1 ? { opacity: round2(stroke.opacity) } : {}),
      points: compactInkPoints(stroke.points, stroke.tool === 'highlighter' ? 2 : 0.8),
    }))
    .filter((stroke) => stroke.points.length > 0);
  return cleaned.length > 0 ? JSON.stringify(cleaned) : '[]';
}

/**
 * 把 `perfect-freehand` 输出的多边形点集转成平滑闭合 SVG path 字符串。
 * 采用 Excalidraw 同款闭合二次贝塞尔中点样条（显式 `Q` 控制点），
 * 避免 SVG `T` 命令反射控制点导致的振荡尖刺与闭合接缝折角。
 */
export function svgPathFromPolygon(points: number[][]): string {
  const len = points.length;
  if (len === 0) return '';
  if (len === 1) {
    const [x, y] = points[0];
    return `M ${x.toFixed(1)} ${y.toFixed(1)} a 1 1 0 1 0 0.1 0 Z`;
  }
  if (len === 2) {
    const [a, b] = points;
    return `M ${a[0].toFixed(1)} ${a[1].toFixed(1)} L ${b[0].toFixed(1)} ${b[1].toFixed(1)} Z`;
  }
  const d: string[] = [];
  const last = points[len - 1];
  const first = points[0];
  d.push(`M ${((last[0] + first[0]) / 2).toFixed(1)} ${((last[1] + first[1]) / 2).toFixed(1)}`);
  for (let i = 0; i < len; i += 1) {
    const p0 = points[i];
    const p1 = points[(i + 1) % len];
    d.push(
      `Q ${p0[0].toFixed(1)} ${p0[1].toFixed(1)} ${((p0[0] + p1[0]) / 2).toFixed(1)} ${((p0[1] + p1[1]) / 2).toFixed(1)}`,
    );
  }
  d.push('Z');
  return d.join(' ');
}

/** 计算单条笔画的矢量轮廓 SVG path（支持压感、钢笔/荧光笔差异化笔锋）。 */
export function strokeToSvgPath(stroke: InkStroke, scale = 1): string {
  if (stroke.points.length === 0) return '';
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const safeSize = Number.isFinite(stroke.size) && stroke.size > 0 ? stroke.size : 3.5;
  const isHighlighter = stroke.tool === 'highlighter';
  const scaledPoints =
    safeScale === 1
      ? stroke.points
      : stroke.points.map(([x, y, p]) => [x * safeScale, y * safeScale, p] as InkPoint);

  const outline = getStroke(scaledPoints, {
    size: safeSize * safeScale,
    thinning: isHighlighter ? 0.05 : 0.52,
    smoothing: 0.55,
    streamline: 0.5,
    simulatePressure: stroke.points.every((p) => p[2] === 0.5),
    start: { taper: isHighlighter ? 0 : Math.min(safeSize * safeScale * 1.4, 8), cap: true },
    end: { taper: isHighlighter ? 0 : Math.min(safeSize * safeScale * 1.4, 8), cap: true },
  });
  return svgPathFromPolygon(outline);
}

/** 直接绘制笔画数组到 2D Canvas（用于实时绘制或截图合成）。 */
export function renderStrokesToCanvas(
  ctx: CanvasRenderingContext2D,
  strokes: readonly InkStroke[],
  scaleX = 1,
  scaleY = 1,
): void {
  if (strokes.length === 0) return;
  const scale = (scaleX + scaleY) / 2;
  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    const isHighlighter = stroke.tool === 'highlighter';
    const mapped = stroke.points.map(([x, y, p]) => [x * scaleX, y * scaleY, p] as InkPoint);
    const outline = getStroke(mapped, {
      size: stroke.size * scale,
      thinning: isHighlighter ? 0.05 : 0.52,
      smoothing: 0.55,
      streamline: 0.5,
      simulatePressure: stroke.points.every((p) => p[2] === 0.5),
      start: { taper: isHighlighter ? 0 : Math.min(stroke.size * scale * 1.4, 8), cap: true },
      end: { taper: isHighlighter ? 0 : Math.min(stroke.size * scale * 1.4, 8), cap: true },
    });
    if (outline.length === 0) continue;
    ctx.save();
    ctx.fillStyle = stroke.color;
    ctx.globalAlpha = stroke.opacity ?? (isHighlighter ? 0.34 : 1);
    if (isHighlighter) ctx.globalCompositeOperation = 'multiply';
    ctx.beginPath();
    ctx.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i += 1) {
      ctx.lineTo(outline[i][0], outline[i][1]);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  let t = 0;
  if (lenSq > 0.0001) {
    t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  }
  const dx = px - (ax + t * abx);
  const dy = py - (ay + t * aby);
  return dx * dx + dy * dy;
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

/** 橡皮擦命中检测：判断点 `(x, y)` 是否落在该笔画任意线段 `radius` 范围内。 */
export function hitTestStroke(stroke: InkStroke, x: number, y: number, radius = 12): boolean {
  const threshold = radius + stroke.size * 0.5;
  const thresholdSq = threshold * threshold;
  const pts = stroke.points;
  if (pts.length === 0) return false;
  if (pts.length === 1) {
    const dx = x - pts[0][0];
    const dy = y - pts[0][1];
    return dx * dx + dy * dy <= thresholdSq;
  }
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    if (pointToSegmentDistSq(x, y, ax, ay, bx, by) <= thresholdSq) return true;
  }
  return false;
}

/**
 * Excalidraw 风格扫掠线段橡皮擦命中检测：
 * 判断橡皮移动轨迹线段 `(ax, ay) → (bx, by)` 是否与笔画相交或在 `radius` 范围内，
 * 避免快速挥动橡皮擦时在离散采样点之间跳过细笔画。
 */
export function hitTestStrokeSegment(
  stroke: InkStroke,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  radius = 12,
): boolean {
  if (Math.hypot(bx - ax, by - ay) < 0.5) {
    return hitTestStroke(stroke, bx, by, radius);
  }
  const threshold = radius + stroke.size * 0.5;
  const thresholdSq = threshold * threshold;
  const pts = stroke.points;
  if (pts.length === 0) return false;
  if (pts.length === 1) {
    return pointToSegmentDistSq(pts[0][0], pts[0][1], ax, ay, bx, by) <= thresholdSq;
  }
  const segMinX = Math.min(ax, bx) - threshold;
  const segMaxX = Math.max(ax, bx) + threshold;
  const segMinY = Math.min(ay, by) - threshold;
  const segMaxY = Math.max(ay, by) + threshold;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [cx, cy] = pts[i];
    const [dx, dy] = pts[i + 1];
    if (
      Math.max(cx, dx) < segMinX ||
      Math.min(cx, dx) > segMaxX ||
      Math.max(cy, dy) < segMinY ||
      Math.min(cy, dy) > segMaxY
    ) {
      continue;
    }
    if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return true;
    if (
      pointToSegmentDistSq(ax, ay, cx, cy, dx, dy) <= thresholdSq ||
      pointToSegmentDistSq(bx, by, cx, cy, dx, dy) <= thresholdSq ||
      pointToSegmentDistSq(cx, cy, ax, ay, bx, by) <= thresholdSq ||
      pointToSegmentDistSq(dx, dy, ax, ay, bx, by) <= thresholdSq
    ) {
      return true;
    }
  }
  return false;
}
