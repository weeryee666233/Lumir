import {
  BOARD_EDGE_ARROWS,
  BOARD_EDGE_STYLES,
  CARD_PROPERTY_TYPES,
  DEFAULT_SECTION_COLOR,
  MINDMAP_BG_COLORS,
  MINDMAP_BG_PATTERNS,
  MINDMAP_DENSITIES,
  MINDMAP_FONT_FAMILIES,
  MINDMAP_GLOBAL_NODE_SHAPES,
  MINDMAP_LINE_STYLES,
  MINDMAP_LINE_WIDTHS,
  MINDMAP_THEMES,
  NODE_COLORS,
  NODE_FONT_SIZES,
  SECTION_COLORS,
  type BoardAnchor,
  type BoardEdge,
  type BoardEdgeArrow,
  type BoardEdgeStyle,
  type BoardTextNode,
  type CardPropertyDef,
  type CardPropertyType,
  type CardPropertyValue,
  type KanbanColumnMeta,
  type MindmapBgColor,
  type MindmapBgPattern,
  type MindmapBoundary,
  type MindmapDensity,
  type MindmapFontFamily,
  type MindmapGlobalNodeShape,
  type MindmapLineStyle,
  type MindmapLineWidth,
  type MindmapRelation,
  type MindmapStyleConfig,
  type MindmapSummary,
  type MindmapTheme,
  type NodeColor,
  type NodeFontSize,
  type SectionColor,
  type ViewConfig,
} from '../types';
import {
  parseTimestamp,
  toTimestamp,
} from '../../lib/date';
import {
  DATE_KEY_RE,
  KNOWN_ANCHORS,
  SECTION_DEFAULT_POS,
  TIMESTAMP_RE,
  VIEWPORT_MAX_ZOOM,
  VIEWPORT_MIN_ZOOM,
  asArray,
  asRecord,
  asString,
  isNonEmptyString,
} from './legacy';

// ---------------------------------------------------------------------------
// v5：Section / BoardEdge / 视口 的宽松解析（只在迁移里做，领域写操作不依赖）
// ---------------------------------------------------------------------------

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function asFiniteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 导图画布全局样式清洗：合法枚举与布尔开关保留，非法项静默丢弃。 */
export function normalizeMindmapStyle(raw: unknown): MindmapStyleConfig | undefined {
  const record = asRecord(raw);
  const style: MindmapStyleConfig = {};
  if (typeof record.theme === 'string' && (MINDMAP_THEMES as readonly string[]).includes(record.theme)) {
    style.theme = record.theme as MindmapTheme;
  }
  if (
    typeof record.lineStyle === 'string' &&
    (MINDMAP_LINE_STYLES as readonly string[]).includes(record.lineStyle)
  ) {
    style.lineStyle = record.lineStyle as MindmapLineStyle;
  }
  if (
    typeof record.lineWidth === 'string' &&
    (MINDMAP_LINE_WIDTHS as readonly string[]).includes(record.lineWidth)
  ) {
    style.lineWidth = record.lineWidth as MindmapLineWidth;
  }
  if (
    typeof record.bgPattern === 'string' &&
    (MINDMAP_BG_PATTERNS as readonly string[]).includes(record.bgPattern)
  ) {
    style.bgPattern = record.bgPattern as MindmapBgPattern;
  }
  if (
    typeof record.bgColor === 'string' &&
    (MINDMAP_BG_COLORS as readonly string[]).includes(record.bgColor)
  ) {
    style.bgColor = record.bgColor as MindmapBgColor;
  }
  if (
    typeof record.density === 'string' &&
    (MINDMAP_DENSITIES as readonly string[]).includes(record.density)
  ) {
    style.density = record.density as MindmapDensity;
  }
  if (
    typeof record.nodeShape === 'string' &&
    (MINDMAP_GLOBAL_NODE_SHAPES as readonly string[]).includes(record.nodeShape)
  ) {
    style.nodeShape = record.nodeShape as MindmapGlobalNodeShape;
  }
  if (
    typeof record.fontSize === 'string' &&
    (NODE_FONT_SIZES as readonly string[]).includes(record.fontSize)
  ) {
    style.fontSize = record.fontSize as NodeFontSize;
  }
  if (
    typeof record.fontFamily === 'string' &&
    (MINDMAP_FONT_FAMILIES as readonly string[]).includes(record.fontFamily)
  ) {
    style.fontFamily = record.fontFamily as MindmapFontFamily;
  }
  if (typeof record.rainbowBranches === 'boolean') {
    style.rainbowBranches = record.rainbowBranches;
  }
  if (typeof record.freeBranchLayout === 'boolean') {
    style.freeBranchLayout = record.freeBranchLayout;
  }
  if (typeof record.autoNumbering === 'boolean') {
    style.autoNumbering = record.autoNumbering;
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

export function normalizeSectionColor(value: unknown): SectionColor {
  return typeof value === 'string' && (SECTION_COLORS as readonly string[]).includes(value)
    ? (value as SectionColor)
    : DEFAULT_SECTION_COLOR;
}

/** Section 坐标：有限数取 max(0, value)，缺省 / 非法值用 24。 */
export function normalizeSectionPos(value: unknown): number {
  const num = asFiniteOrNull(value);
  return num === null ? SECTION_DEFAULT_POS : Math.max(0, num);
}

/** Section 尺寸：缺省用默认值，有限数 clamp 到 [min, max]。 */
export function normalizeSectionSize(value: unknown, fallback: number, min: number, max: number): number {
  const num = asFiniteOrNull(value);
  return num === null ? fallback : clampNumber(num, min, max);
}

export function normalizeBoardAnchor(value: unknown): BoardAnchor | undefined {
  return typeof value === 'string' && KNOWN_ANCHORS.has(value) ? (value as BoardAnchor) : undefined;
}

/** 看板列：trim、去空、去重；空数组不写 config，由 `viewColumns()` 回落默认三列。 */
export function normalizeColumnList(raw: unknown): string[] {
  const seen = new Set<string>();
  const columns: string[] = [];
  for (const item of asArray(raw)) {
    if (typeof item !== 'string') continue;
    const column = item.trim();
    if (!column || seen.has(column)) continue;
    seen.add(column);
    columns.push(column);
  }
  return columns;
}

/** 看板列元信息（v3.2+）：保留命中列的 kind / color / wipLimit / collapsed。 */
export function normalizeColumnMeta(
  raw: unknown,
  columns: readonly string[],
): Record<string, KanbanColumnMeta> | undefined {
  const record = asRecord(raw);
  const meta: Record<string, KanbanColumnMeta> = {};
  for (const column of columns) {
    const entry = asRecord(record[column]);
    const clean: KanbanColumnMeta = {};
    if (entry.kind === 'todo') clean.kind = 'todo';
    if (typeof entry.color === 'string' && (SECTION_COLORS as readonly string[]).includes(entry.color)) {
      clean.color = entry.color as SectionColor;
    }
    if (typeof entry.wipLimit === 'number' && Number.isFinite(entry.wipLimit)) {
      const lim = Math.floor(entry.wipLimit);
      if (lim >= 1 && lim <= 99) clean.wipLimit = lim;
    }
    if (entry.collapsed === true) clean.collapsed = true;
    if (Object.keys(clean).length > 0) meta[column] = clean;
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

export function normalizeCardProperties(raw: unknown): Record<string, CardPropertyValue> | undefined {
  const record = asRecord(raw);
  const out: Record<string, CardPropertyValue> = {};
  for (const [key, val] of Object.entries(record)) {
    const k = key.trim().slice(0, 48);
    if (!k) continue;
    if (typeof val === 'string') {
      const s = val.trim().slice(0, 500);
      if (s) out[k] = s;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[k] = val;
    } else if (typeof val === 'boolean') {
      out[k] = val;
    } else if (Array.isArray(val)) {
      const arr = val
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 64))
        .slice(0, 24);
      if (arr.length > 0) out[k] = arr;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeCardAliases(raw: unknown): string[] | undefined {
  const arr = asArray(raw)
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 64));
  const unique = Array.from(new Set(arr)).slice(0, 16);
  return unique.length > 0 ? unique : undefined;
}

export function normalizePropertySchema(raw: unknown): CardPropertyDef[] | undefined {
  const out: CardPropertyDef[] = [];
  const seen = new Set<string>();
  for (const item of asArray(raw)) {
    const rec = asRecord(item);
    const key = asString(rec.key, '').trim().slice(0, 48);
    const label = asString(rec.label, '').trim().slice(0, 48);
    const type = asString(rec.type, '');
    if (!key || !label || seen.has(key) || !(CARD_PROPERTY_TYPES as readonly string[]).includes(type)) continue;
    seen.add(key);
    const options = asArray(rec.options)
      .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
      .map((o) => o.trim().slice(0, 48))
      .slice(0, 32);
    const width =
      typeof rec.width === 'number' && Number.isFinite(rec.width)
        ? Math.round(clampNumber(rec.width, 64, 480))
        : undefined;
    out.push({
      key,
      label,
      type: type as CardPropertyType,
      ...(options.length > 0 ? { options } : {}),
      ...(typeof rec.visible === 'boolean' ? { visible: rec.visible } : {}),
      ...(width !== undefined ? { width } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeBoardTextNodes(raw: unknown): BoardTextNode[] | undefined {
  const out: BoardTextNode[] = [];
  const used = new Set<string>();
  for (const item of asArray(raw)) {
    const rec = asRecord(item);
    const id = asString(rec.id, '').trim();
    const kind = rec.kind === 'sticky' || rec.kind === 'portal' || rec.kind === 'text' ? rec.kind : null;
    if (!id || !kind || used.has(id)) continue;
    used.add(id);
    const posX = normalizeSectionPos(rec.posX);
    const posY = normalizeSectionPos(rec.posY);
    const width =
      typeof rec.width === 'number' && Number.isFinite(rec.width)
        ? Math.round(clampNumber(rec.width, 100, 800))
        : undefined;
    const height =
      typeof rec.height === 'number' && Number.isFinite(rec.height)
        ? Math.round(clampNumber(rec.height, 40, 800))
        : undefined;
    const color =
      typeof rec.color === 'string' && (SECTION_COLORS as readonly string[]).includes(rec.color)
        ? (rec.color as SectionColor)
        : undefined;
    const fontSize =
      rec.fontSize === 'sm' || rec.fontSize === 'md' || rec.fontSize === 'lg' ? rec.fontSize : undefined;
    const targetViewId = kind === 'portal' && isNonEmptyString(rec.targetViewId) ? rec.targetViewId : undefined;
    out.push({
      id,
      kind,
      text: asString(rec.text, '').slice(0, 2000),
      posX,
      posY,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(color ? { color } : {}),
      ...(targetViewId ? { targetViewId } : {}),
      ...(fontSize ? { fontSize } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeMindmapRelations(raw: unknown, nodeIds?: ReadonlySet<string>): MindmapRelation[] | undefined {
  const out: MindmapRelation[] = [];
  const used = new Set<string>();
  for (const item of asArray(raw)) {
    const rec = asRecord(item);
    const id = asString(rec.id, '').trim();
    const fromNodeId = asString(rec.fromNodeId, '').trim();
    const toNodeId = asString(rec.toNodeId, '').trim();
    if (!id || !fromNodeId || !toNodeId || fromNodeId === toNodeId || used.has(id)) continue;
    if (nodeIds && (!nodeIds.has(fromNodeId) || !nodeIds.has(toNodeId))) continue;
    used.add(id);
    const label = asString(rec.label, '').trim().slice(0, 40);
    const color =
      typeof rec.color === 'string' && (NODE_COLORS as readonly string[]).includes(rec.color)
        ? (rec.color as NodeColor)
        : undefined;
    out.push({
      id,
      fromNodeId,
      toNodeId,
      ...(label ? { label } : {}),
      ...(color ? { color } : {}),
      ...(typeof rec.dashed === 'boolean' ? { dashed: rec.dashed } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeMindmapSummaries(raw: unknown, nodeIds?: ReadonlySet<string>): MindmapSummary[] | undefined {
  const out: MindmapSummary[] = [];
  const used = new Set<string>();
  for (const item of asArray(raw)) {
    const rec = asRecord(item);
    const id = asString(rec.id, '').trim();
    const parentNodeId = asString(rec.parentNodeId, '').trim();
    const ids = asArray(rec.nodeIds).filter(
      (nid): nid is string => typeof nid === 'string' && nid.length > 0 && (!nodeIds || nodeIds.has(nid)),
    );
    if (!id || !parentNodeId || ids.length === 0 || used.has(id)) continue;
    if (nodeIds && !nodeIds.has(parentNodeId)) continue;
    used.add(id);
    const title = asString(rec.title, '').trim().slice(0, 80) || '概要';
    const color =
      typeof rec.color === 'string' && (NODE_COLORS as readonly string[]).includes(rec.color)
        ? (rec.color as NodeColor)
        : undefined;
    out.push({
      id,
      parentNodeId,
      nodeIds: Array.from(new Set(ids)),
      title,
      ...(color ? { color } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeMindmapBoundaries(raw: unknown, nodeIds?: ReadonlySet<string>): MindmapBoundary[] | undefined {
  const out: MindmapBoundary[] = [];
  const used = new Set<string>();
  for (const item of asArray(raw)) {
    const rec = asRecord(item);
    const id = asString(rec.id, '').trim();
    const ids = asArray(rec.nodeIds).filter(
      (nid): nid is string => typeof nid === 'string' && nid.length > 0 && (!nodeIds || nodeIds.has(nid)),
    );
    if (!id || ids.length === 0 || used.has(id)) continue;
    used.add(id);
    const title = asString(rec.title, '').trim().slice(0, 60);
    const color =
      typeof rec.color === 'string' && (SECTION_COLORS as readonly string[]).includes(rec.color)
        ? (rec.color as SectionColor)
        : undefined;
    out.push({
      id,
      nodeIds: Array.from(new Set(ids)),
      ...(title ? { title } : {}),
      ...(color ? { color } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * 画布视口：x / y / zoom 必须都是有限数，否则整块丢弃（与 `ops.normalizeViewItems` 同口径）；
 * zoom 收敛到 0.2–3。
 */
export function normalizeViewport(value: unknown): ViewConfig['viewport'] | undefined {
  const record = asRecord(value);
  if (Object.keys(record).length === 0) return undefined;
  const x = asFiniteOrNull(record.x);
  const y = asFiniteOrNull(record.y);
  const zoom = asFiniteOrNull(record.zoom);
  if (x === null || y === null || zoom === null) return undefined;
  return { x, y, zoom: clampNumber(zoom, VIEWPORT_MIN_ZOOM, VIEWPORT_MAX_ZOOM) };
}

/** 下一条连线 id：按已用集合生成确定性的 `edg_N`，重复迁移同一个库结果一致。 */
export function nextEdgeId(used: Set<string>): string {
  let index = used.size + 1;
  let id = `edg_${index}`;
  while (used.has(id)) {
    index += 1;
    id = `edg_${index}`;
  }
  used.add(id);
  return id;
}

/**
 * 连线宽松修复：同时接受 v5 `{ id, fromItemId, toItemId, ... }` 与 v4 旧 `{ from, to }`。
 * - 端点非空且不同；同一对端点（无序）只留第一条（画布上一条线只画一次）；
 * - id 缺失 / 重复时补一个确定性 id；
 * - anchor 不合法、label 为空则不写（保持"缺省即不画"）。
 * 端点是否真的存在于本视图交给 `repairEdges`（那时卡片项已经修好）。
 */
export function normalizeBoardEdges(raw: unknown): BoardEdge[] {
  const edges: BoardEdge[] = [];
  const usedIds = new Set<string>();
  const seenPairs = new Set<string>();
  for (const item of asArray(raw)) {
    const record = asRecord(item);
    const fromItemId = asString(record.fromItemId, '') || asString(record.from, '');
    const toItemId = asString(record.toItemId, '') || asString(record.to, '');
    if (!fromItemId || !toItemId || fromItemId === toItemId) continue;
    const pairKey = [fromItemId, toItemId].sort().join('::');
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const rawId = asString(record.id, '').trim();
    const id = rawId && !usedIds.has(rawId) ? rawId : nextEdgeId(usedIds);
    usedIds.add(id);
    const fromAnchor = normalizeBoardAnchor(record.fromAnchor);
    const toAnchor = normalizeBoardAnchor(record.toAnchor);
    const label = asString(record.label, '').trim().slice(0, 24);
    const style =
      typeof record.style === 'string' && (BOARD_EDGE_STYLES as readonly string[]).includes(record.style)
        ? (record.style as BoardEdgeStyle)
        : undefined;
    const arrow =
      typeof record.arrow === 'string' && (BOARD_EDGE_ARROWS as readonly string[]).includes(record.arrow)
        ? (record.arrow as BoardEdgeArrow)
        : undefined;
    const color =
      typeof record.color === 'string' && (SECTION_COLORS as readonly string[]).includes(record.color)
        ? (record.color as SectionColor)
        : undefined;
    edges.push({
      id,
      fromItemId,
      toItemId,
      ...(fromAnchor ? { fromAnchor } : {}),
      ...(toAnchor ? { toAnchor } : {}),
      ...(label ? { label } : {}),
      ...(style && style !== 'curve' ? { style } : {}),
      ...(record.dashed === true ? { dashed: true } : {}),
      ...(arrow && arrow !== 'end' ? { arrow } : {}),
      ...(color ? { color } : {}),
    });
  }
  return edges;
}

export function normalizeCapturedDate(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    if (TIMESTAMP_RE.test(value)) return value;
    if (DATE_KEY_RE.test(value.slice(0, 10))) return `${value.slice(0, 10)} 00:00`;
    const parsed = parseTimestamp(value);
    if (!Number.isNaN(parsed.getTime())) return toTimestamp(parsed);
  }
  return fallback;
}

/** 置顶时刻：只接受正的有限毫秒时间戳；脏值当没置顶（不阻断整库装载）。 */
export function normalizePinnedAt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value);
}
