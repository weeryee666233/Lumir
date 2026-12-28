/**
 * 装载迁移：任意旧版本（v1 / v2 / v3 / v4）→ 当前 schema v5。
 *
 * v4 把「导图 + 专题节点 + 引用」重构成「主库 + 视图 + 视图项」：
 * - 每张导图 → 一个主库 + 一张导图视图；
 * - 每个专题节点 → 一个 `viewItem(node)`；
 * - 每条引用（一卡多处）→ 一个 `viewItem(card)`；
 * - 卡片按"最早被哪张导图引用"决定唯一主库，其余导图里的挂载自然变成跨库软引用。
 *
 * v5（Crystal PKM v8）在 v4 之上再做三件事：
 * - 白板旧 `clusterTag` 聚成真正的 Section 视图项（`itemKind: 'section'`，卡片 `parentItemId` 指过去）；
 * - 旧 `view.edges` / `view.columns` 收进 `view.config`（`edges` 升级成带 id / 锚点 / 关系词的 BoardEdge）；
 * - 画布视口 `config.viewport` 校验后保留。
 *
 * 迁移必须**宽松**：坏一条数据不能挡住整库装载；能推导就修，不能推导就丢弃悬空项，
 * 不丢用户内容。迁移在内存里完成，下一次落盘才写成 v5（不搞"启动即全库重写"）。
 */

import { parseTimestamp, toTimestamp } from '../lib/date';
import { orderFromNumber, orderSequence, sortByOrder } from './order';
import { recomputeTriage } from './ops';
import {
  docFromMarkdown,
  docFromPlainText,
  docHasContent,
  listTableBlocks,
  normalizeRichDoc,
  richTextFromBlocks,
  tableBlockFromRows,
} from './richdoc';
import {
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  BOARD_EDGE_ARROWS,
  BOARD_EDGE_STYLES,
  CARD_PROPERTY_TYPES,
  DEFAULT_SECTION_COLOR,
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  MINDMAP_BG_COLORS,
  MINDMAP_BG_PATTERNS,
  MINDMAP_CARD_SCALE_MAX,
  MINDMAP_CARD_SCALE_MIN,
  MINDMAP_DENSITIES,
  MINDMAP_FONT_FAMILIES,
  MINDMAP_GLOBAL_NODE_SHAPES,
  MINDMAP_LAYOUT_MODES,
  MINDMAP_LINE_STYLES,
  MINDMAP_LINE_WIDTHS,
  MINDMAP_THEMES,
  NODE_COLORS,
  NODE_FONT_SIZES,
  NODE_MARKERS,
  NODE_SHAPES,
  SCHEMA_VERSION,
  SECTION_COLORS,
  SECTION_MAX_DEPTH,
  SECTION_PADDING,
  UNCATEGORIZED_LIB_ID,
  isTodoColumn,
  isViewCardItem,
  isViewSectionItem,
  viewColumns,
  type AiMeta,
  type AiPrefs,
  type BoardAnchor,
  type BoardEdge,
  type BoardEdgeArrow,
  type BoardEdgeStyle,
  type BoardTextNode,
  type Card,
  type CardBinding,
  type CardPropertyDef,
  type CardPropertyType,
  type CardPropertyValue,
  type CrystalDb,
  type InteractiveCard,
  type InteractivePayload,
  type KanbanColumnMeta,
  type Library,
  type LibraryFolder,
  type MindmapBgColor,
  type MindmapBgPattern,
  type MindmapBoundary,
  type MindmapDensity,
  type MindmapFontFamily,
  type MindmapGlobalNodeShape,
  type MindmapLayoutMode,
  type MindmapLineStyle,
  type MindmapLineWidth,
  type MindmapRelation,
  type MindmapStyleConfig,
  type MindmapSummary,
  type MindmapTheme,
  type NodeColor,
  type NodeFontSize,
  type NodeMarker,
  type NodeShape,
  type NoteCard,
  type NotePayload,
  type PdfAnchorRect,
  type PdfViewConfig,
  type Prefs,
  type RichBlock,
  type RichDoc,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type ViewType,
  type WorkspaceView,
} from './types';
import { normalizeModulePrefs } from './modules';
import { normalizeCustomCardTemplates } from './customCardTemplates';

// ---------------------------------------------------------------------------
// 旧结构（只在本文件出现）
// ---------------------------------------------------------------------------

interface LegacyTextPayload {
  text?: string;
  md?: string;
  doc?: RichDoc;
}

interface LegacyTablePayload {
  title?: string;
  columns?: string[];
  rows?: string[][];
}

interface LegacyCardBase {
  id?: unknown;
  authorType?: unknown;
  aiMeta?: unknown;
  triageStatus?: unknown;
  capturedDate?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  libraryId?: unknown;
  pinnedAt?: unknown;
  /** v10：库内文件夹归属 */
  folderId?: unknown;
  /** Lumir 2.0：文档标题颜色与对齐方式 */
  titleColor?: unknown;
  titleAlign?: unknown;
  icon?: unknown;
  cover?: unknown;
  aliases?: unknown;
  properties?: unknown;
}

type RawCard = LegacyCardBase & {
  cardType?: unknown;
  payload?: unknown;
};

interface LegacyMap {
  id?: unknown;
  title?: unknown;
  icon?: unknown;
  sortOrder?: unknown;
  createdAt?: unknown;
}

interface LegacyHub {
  id?: unknown;
  mapId?: unknown;
  parentId?: unknown;
  title?: unknown;
  isCollapsed?: unknown;
  sortOrder?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface LegacyRef {
  hubId?: unknown;
  cardId?: unknown;
  sortOrder?: unknown;
  displayMode?: unknown;
  addedAt?: unknown;
}

interface RawBinding {
  interactiveCardId?: unknown;
  targetCardId?: unknown;
  targetBlockId?: unknown;
  permission?: unknown;
}

interface RawDb {
  schemaVersion?: unknown;
  libraries?: unknown;
  views?: unknown;
  viewItems?: unknown;
  cards?: unknown;
  bindings?: unknown;
  prefs?: unknown;
  maps?: unknown;
  hubs?: unknown;
  refs?: unknown;
}

export const DEFAULT_AI_PREFS: AiPrefs = {
  mode: 'local',
  apiKey: '',
  model: 'deepseek-chat',
  baseUrl: '',
};

const KNOWN_AI_MODES = new Set<AiPrefs['mode']>(['local', 'openai', 'claude', 'deepseek', 'ollama']);
const REMOTE_AI_MODES = ['openai', 'claude', 'deepseek', 'ollama'] as const;

function normalizeAiPrefs(raw: unknown): AiPrefs {
  const record = asRecord(raw);
  const rawMode = record.mode;
  const mode: AiPrefs['mode'] =
    typeof rawMode === 'string' && KNOWN_AI_MODES.has(rawMode as AiPrefs['mode'])
      ? (rawMode as AiPrefs['mode'])
      : DEFAULT_AI_PREFS.mode;
  const apiKey = typeof record.apiKey === 'string' ? record.apiKey : DEFAULT_AI_PREFS.apiKey;
  const model = typeof record.model === 'string' && record.model.trim() ? record.model : DEFAULT_AI_PREFS.model;
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl : '';

  const rawProfiles = asRecord(record.profiles);
  const profiles: NonNullable<AiPrefs['profiles']> = {};
  for (const remoteMode of REMOTE_AI_MODES) {
    const entry = asRecord(rawProfiles[remoteMode]);
    if (
      typeof entry.apiKey === 'string' ||
      typeof entry.model === 'string' ||
      typeof entry.baseUrl === 'string'
    ) {
      profiles[remoteMode] = {
        apiKey: typeof entry.apiKey === 'string' ? entry.apiKey : '',
        model: typeof entry.model === 'string' ? entry.model : '',
        baseUrl: typeof entry.baseUrl === 'string' ? entry.baseUrl : '',
      };
    }
  }
  if (mode !== 'local' && !profiles[mode] && (apiKey || baseUrl)) {
    profiles[mode] = { apiKey, model, baseUrl };
  }

  const customInstructions =
    typeof record.customInstructions === 'string' ? record.customInstructions.slice(0, 600) : '';
  const embeddingEnabled = typeof record.embeddingEnabled === 'boolean' ? record.embeddingEnabled : undefined;
  const embeddingModel =
    typeof record.embeddingModel === 'string' && record.embeddingModel.trim()
      ? record.embeddingModel.trim().slice(0, 120)
      : undefined;
  const embeddingBaseUrl =
    typeof record.embeddingBaseUrl === 'string' && record.embeddingBaseUrl.trim()
      ? record.embeddingBaseUrl.trim().slice(0, 300)
      : undefined;

  return {
    mode,
    apiKey,
    model,
    baseUrl,
    ...(Object.keys(profiles).length > 0 ? { profiles } : {}),
    ...(customInstructions ? { customInstructions } : {}),
    ...(embeddingEnabled !== undefined ? { embeddingEnabled } : {}),
    ...(embeddingModel ? { embeddingModel } : {}),
    ...(embeddingBaseUrl ? { embeddingBaseUrl } : {}),
  };
}

/** 导出 JSON 备份 / 写入 Vault db.json 时脱敏：清除全部 API Key 与自定义代理 baseUrl，防止外部 Vault 凭据或路由投毒。 */
export function sanitizeAiPrefsForExport(ai: AiPrefs | undefined): AiPrefs | undefined {
  if (!ai) return undefined;
  const profiles = ai.profiles
    ? Object.fromEntries(
        Object.entries(ai.profiles).map(([key, profile]) => [
          key,
          profile ? { ...profile, apiKey: '', baseUrl: '' } : profile,
        ]),
      )
    : undefined;
  return {
    ...ai,
    apiKey: '',
    baseUrl: '',
    embeddingBaseUrl: '',
    ...(profiles ? { profiles } : {}),
  };
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const KNOWN_VIEW_TYPES = new Set<ViewType>(['mindmap', 'board', 'kanban', 'pdf']);
const KNOWN_WIDGETS = new Set([
  'vram_calculator',
  'decision_simulator',
  'weighted_matrix',
  'formula_calculator',
  'flashcard_deck',
]);

// ---------------------------------------------------------------------------
// v5：Section / BoardEdge / 视口 的修复口径
// ---------------------------------------------------------------------------

/** Section 尺寸硬边界：低于这个值标题栏都放不下，高于这个值一屏看不完。 */
const SECTION_MIN_WIDTH = 160;
const SECTION_MAX_WIDTH = 2400;
const SECTION_MIN_HEIGHT = 80;
const SECTION_MAX_HEIGHT = 2000;
/** Section 坐标缺省值 / 迁移旧 clusterTag 时允许的最小坐标（别把分区顶出画布）。 */
const SECTION_DEFAULT_POS = 24;
const SECTION_MIN_POS = 12;
/** 旧 clusterTag 聚成 Section 时假设的卡片尺寸（与白板 248 宽渲染口径一致）。 */
const ASSUMED_BOARD_CARD_WIDTH = 248;
const ASSUMED_BOARD_CARD_HEIGHT = 148;
/** 旧 clusterTag 聚成 Section 时右下角额外留白（左上复用 SECTION_PADDING）。 */
const SECTION_CONTENT_PADDING = 24;
/** 视口缩放边界：太小看不清内容，太大一张卡占满屏。 */
const VIEWPORT_MIN_ZOOM = 0.2;
const VIEWPORT_MAX_ZOOM = 3;

const KNOWN_ANCHORS: ReadonlySet<string> = new Set(['top', 'right', 'bottom', 'left']);

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function nextId(prefix: string, used: Set<string>): string {
  let index = used.size + 1;
  let id = `${prefix}_${index}`;
  while (used.has(id)) {
    index += 1;
    id = `${prefix}_${index}`;
  }
  used.add(id);
  return id;
}

/** 旧数据的 sortOrder 可能缺省 / 不是字符串：宽松排序（缺省当空串，最后排）。 */
function sortLegacy<T extends { sortOrder?: unknown }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const keyA = typeof a.sortOrder === 'string' ? a.sortOrder : '';
    const keyB = typeof b.sortOrder === 'string' ? b.sortOrder : '';
    if (keyA === keyB) return 0;
    return keyA < keyB ? -1 : 1;
  });
}

/** 把一组乱序 / 重复 / 非法的 sortOrder 重排成合法且递增的序列（保住相对顺序）。 */
function repairOrders<T extends { sortOrder: string }>(items: T[]): T[] {
  const sorted = [...items].sort((a, b) =>
    typeof a.sortOrder === 'string' && typeof b.sortOrder === 'string' && a.sortOrder !== b.sortOrder
      ? a.sortOrder < b.sortOrder
        ? -1
        : 1
      : 0,
  );
  const keys = orderSequence(sorted.length);
  return sorted.map((item, index) => ({ ...item, sortOrder: keys[index] }));
}

// ---------------------------------------------------------------------------
// v5：Section / BoardEdge / 视口 的宽松解析（只在迁移里做，领域写操作不依赖）
// ---------------------------------------------------------------------------

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function asFiniteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** 导图画布全局样式清洗：合法枚举与布尔开关保留，非法项静默丢弃。 */
function normalizeMindmapStyle(raw: unknown): MindmapStyleConfig | undefined {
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

function normalizeSectionColor(value: unknown): SectionColor {
  return typeof value === 'string' && (SECTION_COLORS as readonly string[]).includes(value)
    ? (value as SectionColor)
    : DEFAULT_SECTION_COLOR;
}

/** Section 坐标：有限数取 max(0, value)，缺省 / 非法值用 24。 */
function normalizeSectionPos(value: unknown): number {
  const num = asFiniteOrNull(value);
  return num === null ? SECTION_DEFAULT_POS : Math.max(0, num);
}

/** Section 尺寸：缺省用默认值，有限数 clamp 到 [min, max]。 */
function normalizeSectionSize(value: unknown, fallback: number, min: number, max: number): number {
  const num = asFiniteOrNull(value);
  return num === null ? fallback : clampNumber(num, min, max);
}

function normalizeBoardAnchor(value: unknown): BoardAnchor | undefined {
  return typeof value === 'string' && KNOWN_ANCHORS.has(value) ? (value as BoardAnchor) : undefined;
}

/** 看板列：trim、去空、去重；空数组不写 config，由 `viewColumns()` 回落默认三列。 */
function normalizeColumnList(raw: unknown): string[] {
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
function normalizeColumnMeta(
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

function normalizeCardProperties(raw: unknown): Record<string, CardPropertyValue> | undefined {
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

function normalizeCardAliases(raw: unknown): string[] | undefined {
  const arr = asArray(raw)
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 64));
  const unique = Array.from(new Set(arr)).slice(0, 16);
  return unique.length > 0 ? unique : undefined;
}

function normalizePropertySchema(raw: unknown): CardPropertyDef[] | undefined {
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

function normalizeBoardTextNodes(raw: unknown): BoardTextNode[] | undefined {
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

function normalizeMindmapRelations(raw: unknown, nodeIds?: ReadonlySet<string>): MindmapRelation[] | undefined {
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

function normalizeMindmapSummaries(raw: unknown, nodeIds?: ReadonlySet<string>): MindmapSummary[] | undefined {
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

function normalizeMindmapBoundaries(raw: unknown, nodeIds?: ReadonlySet<string>): MindmapBoundary[] | undefined {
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
function normalizeViewport(value: unknown): ViewConfig['viewport'] | undefined {
  const record = asRecord(value);
  if (Object.keys(record).length === 0) return undefined;
  const x = asFiniteOrNull(record.x);
  const y = asFiniteOrNull(record.y);
  const zoom = asFiniteOrNull(record.zoom);
  if (x === null || y === null || zoom === null) return undefined;
  return { x, y, zoom: clampNumber(zoom, VIEWPORT_MIN_ZOOM, VIEWPORT_MAX_ZOOM) };
}

/** 下一条连线 id：按已用集合生成确定性的 `edg_N`，重复迁移同一个库结果一致。 */
function nextEdgeId(used: Set<string>): string {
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
function normalizeBoardEdges(raw: unknown): BoardEdge[] {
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

function normalizeCapturedDate(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    if (TIMESTAMP_RE.test(value)) return value;
    if (DATE_KEY_RE.test(value.slice(0, 10))) return `${value.slice(0, 10)} 00:00`;
    const parsed = parseTimestamp(value);
    if (!Number.isNaN(parsed.getTime())) return toTimestamp(parsed);
  }
  return fallback;
}

/** 置顶时刻：只接受正的有限毫秒时间戳；脏值当没置顶（不阻断整库装载）。 */
function normalizePinnedAt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value);
}

function normalizeAiMeta(value: unknown): AiMeta | undefined {
  const record = asRecord(value);
  if (!isNonEmptyString(record.prompt)) return undefined;
  const model = asString(record.model, '').trim() || 'unknown';
  const sourceCardIds = asArray(record.sourceCardIds).filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
  return {
    prompt: record.prompt,
    model,
    sourceCardIds,
    ...(record.editedByHuman === true ? { editedByHuman: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// 卡片 / 载荷迁移（v1 / v2 / v3 → v4，载荷形状不变）
// ---------------------------------------------------------------------------

function legacyTextToNote(raw: RawCard, id: string, fallbackDate: string): NoteCard {
  const payload = asRecord(raw.payload) as LegacyTextPayload;
  const rawDoc = payload.doc ? normalizeRichDoc(payload.doc) : undefined;
  const md = typeof payload.md === 'string' ? payload.md : undefined;
  const doc: RichDoc =
    rawDoc ?? (md ? docFromMarkdown(md) : docFromPlainText(typeof payload.text === 'string' ? payload.text : ''));
  return buildNote(raw, id, fallbackDate, doc);
}

function legacyTableToNote(raw: RawCard, id: string, fallbackDate: string): NoteCard {
  const payload = asRecord(raw.payload) as LegacyTablePayload;
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const columns =
    Array.isArray(payload.columns) && payload.columns.length > 0
      ? payload.columns.map((column) => String(column))
      : ['维度', '数值'];
  const rows = Array.isArray(payload.rows)
    ? payload.rows
        .filter((row): row is string[] => Array.isArray(row))
        .map((row) => columns.map((_, index) => (row[index] === undefined ? '—' : String(row[index]))))
    : [];
  const blocks: RichBlock[] = [];
  if (title) {
    blocks.push({
      id: `mig_${id}_title`,
      type: 'heading',
      props: { level: 2 },
      content: [{ type: 'text', text: title }],
    });
  }
  blocks.push(tableBlockFromRows(columns, rows, `tbl_${id}`));
  return buildNote(raw, id, fallbackDate, { version: 1, blocks });
}

const VALID_TITLE_COLORS = new Set(['default', 'blue', 'jade', 'amber', 'rose', 'violet']);

function buildNote(raw: RawCard, id: string, fallbackDate: string, doc: RichDoc): NoteCard {
  // 空文档不是合法卡（不变量要求有正文）：迁移期给一句占位说明，宁可多一行也不丢卡
  const safeDoc = docHasContent(doc) ? doc : docFromPlainText('（迁移的空卡片）');
  const payload: NotePayload = richTextFromBlocks(safeDoc.blocks);
  const titleColor =
    typeof raw.titleColor === 'string' && VALID_TITLE_COLORS.has(raw.titleColor)
      ? (raw.titleColor as NoteCard['titleColor'])
      : undefined;
  const titleAlign =
    raw.titleAlign === 'left' || raw.titleAlign === 'center' ? raw.titleAlign : undefined;
  const aiMeta = normalizeAiMeta(raw.aiMeta);
  const authorType: NoteCard['authorType'] =
    raw.authorType === 'ai_synthesized' && aiMeta ? 'ai_synthesized' : 'human';
  const pinnedAt = normalizePinnedAt(raw.pinnedAt);
  const icon = isNonEmptyString(raw.icon) ? raw.icon.trim().slice(0, 12) : undefined;
  const cover = isNonEmptyString(raw.cover) ? raw.cover.trim().slice(0, 500) : undefined;
  const aliases = normalizeCardAliases(raw.aliases);
  const properties = normalizeCardProperties(raw.properties);
  return {
    id,
    libraryId: asString(raw.libraryId, ''),
    ...(isNonEmptyString(raw.folderId) ? { folderId: raw.folderId } : {}),
    cardType: 'note',
    authorType,
    ...(aiMeta ? { aiMeta } : {}),
    ...(pinnedAt ? { pinnedAt } : {}),
    ...(titleColor && titleColor !== 'default' ? { titleColor } : {}),
    ...(titleAlign && titleAlign !== 'left' ? { titleAlign } : {}),
    ...(icon ? { icon } : {}),
    ...(cover ? { cover } : {}),
    ...(aliases ? { aliases } : {}),
    ...(properties ? { properties } : {}),
    payload,
    triageStatus: raw.triageStatus === 'trashed' ? 'trashed' : 'inbox',
    capturedDate: normalizeCapturedDate(raw.capturedDate, fallbackDate),
    createdAt: asTimestamp(raw.createdAt, Date.now()),
    updatedAt: asTimestamp(raw.updatedAt, Date.now()),
  };
}

function normalizeNotePayload(payload: NotePayload): NotePayload {
  const rawDoc = normalizeRichDoc(payload.doc);
  if (!rawDoc) {
    const md = typeof payload.md === 'string' ? payload.md : '';
    const doc = md ? docFromMarkdown(md) : docFromPlainText(typeof payload.text === 'string' ? payload.text : '');
    return richTextFromBlocks(doc.blocks, md || undefined);
  }
  return richTextFromBlocks(rawDoc.blocks, typeof payload.md === 'string' ? payload.md : undefined);
}

function normalizeInteractivePayload(value: unknown): InteractivePayload {
  const record = asRecord(value);
  const widgetType = asString(record.widgetType, 'decision_simulator');
  const state = asRecord(record.state);
  const customConfig = asRecord(record.customConfig);
  const items = asArray(customConfig.items)
    .map((item) => {
      const entry = asRecord(item);
      if (!isNonEmptyString(entry.name)) return null;
      return {
        name: entry.name,
        scoreA: Math.max(0, Math.min(100, asFiniteNumber(entry.scoreA, 60))),
        scoreB: Math.max(0, Math.min(100, asFiniteNumber(entry.scoreB, 60))),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const rawMatrix = asRecord(customConfig.matrix);
  const matrixDimensions = asArray(rawMatrix.dimensions)
    .map((d) => {
      const rec = asRecord(d);
      if (!isNonEmptyString(rec.key) || !isNonEmptyString(rec.label)) return null;
      return {
        key: rec.key,
        label: rec.label,
        defaultWeight: Math.max(0, Math.min(100, asFiniteNumber(rec.defaultWeight, 33))),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const matrixOptions = asArray(rawMatrix.options)
    .map((o) => {
      const rec = asRecord(o);
      if (!isNonEmptyString(rec.name)) return null;
      const rawScores = asRecord(rec.scores);
      const scores: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawScores)) {
        scores[k] = Math.max(0, Math.min(100, asFiniteNumber(v, 50)));
      }
      return {
        name: rec.name,
        scores,
        ...(isNonEmptyString(rec.note) ? { note: rec.note } : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const matrix =
    matrixDimensions.length > 0 && matrixOptions.length > 0
      ? { dimensions: matrixDimensions, options: matrixOptions }
      : undefined;

  const rawFormula = asRecord(customConfig.formula);
  const formulaInputs = asArray(rawFormula.inputs)
    .map((f) => {
      const rec = asRecord(f);
      if (!isNonEmptyString(rec.key) || !isNonEmptyString(rec.label)) return null;
      const min = asFiniteNumber(rec.min, 0);
      const max = Math.max(min + 1, asFiniteNumber(rec.max, min + 100));
      return {
        key: rec.key,
        label: rec.label,
        min,
        max,
        step: Math.max(0.001, asFiniteNumber(rec.step, 1)),
        defaultValue: Math.min(max, Math.max(min, asFiniteNumber(rec.defaultValue, min))),
        ...(isNonEmptyString(rec.unit) ? { unit: rec.unit } : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const formulaOutputs = asArray(rawFormula.outputs)
    .map((f) => {
      const rec = asRecord(f);
      if (!isNonEmptyString(rec.label) || !isNonEmptyString(rec.formula)) return null;
      return {
        label: rec.label,
        formula: rec.formula,
        ...(isNonEmptyString(rec.unit) ? { unit: rec.unit } : {}),
        ...(typeof rec.decimals === 'number' && Number.isFinite(rec.decimals)
          ? { decimals: Math.max(0, Math.min(4, Math.round(rec.decimals))) }
          : {}),
        ...(rec.highlight === true ? { highlight: true } : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const formula =
    formulaInputs.length > 0 && formulaOutputs.length > 0
      ? { inputs: formulaInputs, outputs: formulaOutputs }
      : undefined;

  const rawDeck = asRecord(customConfig.deck);
  const deckCards = asArray(rawDeck.cards)
    .map((c, idx) => {
      const rec = asRecord(c);
      if (!isNonEmptyString(rec.front) || !isNonEmptyString(rec.back)) return null;
      return {
        id: isNonEmptyString(rec.id) ? rec.id : `c${idx + 1}`,
        front: rec.front,
        back: rec.back,
        ...(isNonEmptyString(rec.sourceCardId) ? { sourceCardId: rec.sourceCardId } : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const deck = deckCards.length > 0 ? { cards: deckCards } : undefined;

  const hasCustomConfig =
    items.length > 0 || Boolean(matrix) || Boolean(formula) || Boolean(deck) || isNonEmptyString(customConfig.generator);

  return {
    title: asString(record.title, '').trim() || '交互卡',
    widgetType: (KNOWN_WIDGETS.has(widgetType) ? widgetType : 'decision_simulator') as InteractivePayload['widgetType'],
    ...(isNonEmptyString(record.prompt) ? { prompt: record.prompt } : {}),
    state: Object.fromEntries(
      Object.entries(state).filter(
        (entry): entry is [string, number | string] =>
          (typeof entry[1] === 'number' && Number.isFinite(entry[1])) || typeof entry[1] === 'string',
      ),
    ),
    ...(hasCustomConfig
      ? {
          customConfig: {
            ...(items.length > 0 ? { items } : {}),
            ...(matrix ? { matrix } : {}),
            ...(formula ? { formula } : {}),
            ...(deck ? { deck } : {}),
            ...(isNonEmptyString(customConfig.generator) ? { generator: customConfig.generator } : {}),
          },
        }
      : {}),
  };
}

function normalizeCard(raw: unknown, index: number, usedIds: Set<string>): Card | null {
  const record = asRecord(raw) as RawCard;
  if (Object.keys(record).length === 0) return null;
  const id = isNonEmptyString(record.id) && !usedIds.has(record.id) ? record.id : nextId('crd_mig', usedIds);
  usedIds.add(id);
  const fallbackDate = toTimestamp(new Date());
  const cardType = asString(record.cardType);

  switch (cardType) {
    case 'text':
      return legacyTextToNote({ ...record, id }, id, fallbackDate);
    case 'table':
      return legacyTableToNote({ ...record, id }, id, fallbackDate);
    case 'interactive': {
      const payload = normalizeInteractivePayload(record.payload);
      const aiMeta = normalizeAiMeta(record.aiMeta);
      const authorType: InteractiveCard['authorType'] =
        record.authorType === 'ai_synthesized' && aiMeta ? 'ai_synthesized' : 'human';
      const pinnedAt = normalizePinnedAt(record.pinnedAt);
      const icon = isNonEmptyString(record.icon) ? record.icon.trim().slice(0, 12) : undefined;
      const cover = isNonEmptyString(record.cover) ? record.cover.trim().slice(0, 500) : undefined;
      const aliases = normalizeCardAliases(record.aliases);
      const properties = normalizeCardProperties(record.properties);
      const card: InteractiveCard = {
        id,
        libraryId: asString(record.libraryId, ''),
        ...(isNonEmptyString(record.folderId) ? { folderId: record.folderId } : {}),
        cardType: 'interactive',
        authorType,
        ...(aiMeta ? { aiMeta } : {}),
        ...(pinnedAt ? { pinnedAt } : {}),
        ...(icon ? { icon } : {}),
        ...(cover ? { cover } : {}),
        ...(aliases ? { aliases } : {}),
        ...(properties ? { properties } : {}),
        payload,
        triageStatus: record.triageStatus === 'trashed' ? 'trashed' : 'inbox',
        capturedDate: normalizeCapturedDate(record.capturedDate, fallbackDate),
        createdAt: asTimestamp(record.createdAt, Date.now()),
        updatedAt: asTimestamp(record.updatedAt, Date.now()),
      };
      return card;
    }
    case 'note':
    default: {
      const payload = asRecord(record.payload);
      // 未知形态 / 脏数据保守按文档卡处理：尽量不丢内容
      if (normalizeRichDoc(payload.doc as RichDoc | undefined)) {
        const note = buildNote({ ...record, id }, id, fallbackDate, payload.doc as RichDoc);
        return { ...note, payload: normalizeNotePayload(note.payload) };
      }
      if (typeof payload.md === 'string' || typeof payload.text === 'string') {
        return legacyTextToNote({ ...record, id }, id, fallbackDate);
      }
      // 兜底：一张占位文档（保证 note 卡结构合法；避免整库装载失败）
      return buildNote({ ...record, id }, id, fallbackDate, docFromPlainText('（迁移的空卡片）'));
    }
  }
}

// ---------------------------------------------------------------------------
// 主库 / 视图 / 视图项 normalizer
// ---------------------------------------------------------------------------

/** v3.2+：外观主题 / 字体 / 排版 / 简洁模式 / 标签筛选 / 内置扩展模块与模板是浏览偏好，装载时必须保留。 */
function v32PrefsFrom(
  rawPrefs: Record<string, unknown>,
): Pick<
  Prefs,
  | 'language'
  | 'fontMode'
  | 'themeMode'
  | 'editorFontSize'
  | 'headingAlign'
  | 'headingFontSize'
  | 'colorfulHeadings'
  | 'readingWidth'
  | 'uiMode'
  | 'tagFilter'
  | 'modules'
  | 'enableTasksHub'
  | 'enableCalendarView'
  | 'enableFlashcardsReview'
  | 'showTagTreeInSidebar'
  | 'showNotesInSidebarTree'
  | 'showAiInSidebar'
  | 'enableDailyReview'
  | 'enableGraphView'
  | 'enableKnowledgeAtlas'
  | 'enableDatabaseViews'
  | 'customCardTemplates'
> {
  const modules = normalizeModulePrefs(rawPrefs.modules);
  const customCardTemplates = normalizeCustomCardTemplates(rawPrefs.customCardTemplates);
  return {
    ...(rawPrefs.language === 'zh' || rawPrefs.language === 'en'
      ? { language: rawPrefs.language }
      : {}),
    ...(rawPrefs.fontMode === 'crystal' || rawPrefs.fontMode === 'system' || rawPrefs.fontMode === 'serif'
      ? { fontMode: rawPrefs.fontMode }
      : {}),
    ...(rawPrefs.themeMode === 'light' ||
    rawPrefs.themeMode === 'dark' ||
    rawPrefs.themeMode === 'sepia' ||
    rawPrefs.themeMode === 'system'
      ? { themeMode: rawPrefs.themeMode }
      : {}),
    ...(rawPrefs.editorFontSize === 'sm' ||
    rawPrefs.editorFontSize === 'md' ||
    rawPrefs.editorFontSize === 'lg'
      ? { editorFontSize: rawPrefs.editorFontSize }
      : {}),
    ...(rawPrefs.headingAlign === 'left' || rawPrefs.headingAlign === 'center'
      ? { headingAlign: rawPrefs.headingAlign }
      : {}),
    ...(rawPrefs.headingFontSize === 'sm' ||
    rawPrefs.headingFontSize === 'md' ||
    rawPrefs.headingFontSize === 'lg'
      ? { headingFontSize: rawPrefs.headingFontSize }
      : {}),
    ...(typeof rawPrefs.colorfulHeadings === 'boolean'
      ? { colorfulHeadings: rawPrefs.colorfulHeadings }
      : {}),
    ...(rawPrefs.readingWidth === 'narrow' ||
    rawPrefs.readingWidth === 'standard' ||
    rawPrefs.readingWidth === 'wide'
      ? { readingWidth: rawPrefs.readingWidth }
      : {}),
    ...(rawPrefs.uiMode === 'standard' || rawPrefs.uiMode === 'concise'
      ? { uiMode: rawPrefs.uiMode }
      : {}),
    ...(typeof rawPrefs.tagFilter === 'string' && rawPrefs.tagFilter.trim()
      ? { tagFilter: rawPrefs.tagFilter.trim() }
      : {}),
    ...(modules ? { modules } : {}),
    ...(typeof rawPrefs.enableTasksHub === 'boolean'
      ? { enableTasksHub: rawPrefs.enableTasksHub }
      : {}),
    ...(typeof rawPrefs.enableCalendarView === 'boolean'
      ? { enableCalendarView: rawPrefs.enableCalendarView }
      : {}),
    ...(typeof rawPrefs.enableFlashcardsReview === 'boolean'
      ? { enableFlashcardsReview: rawPrefs.enableFlashcardsReview }
      : {}),
    ...(typeof rawPrefs.showTagTreeInSidebar === 'boolean'
      ? { showTagTreeInSidebar: rawPrefs.showTagTreeInSidebar }
      : {}),
    ...(typeof rawPrefs.showNotesInSidebarTree === 'boolean'
      ? { showNotesInSidebarTree: rawPrefs.showNotesInSidebarTree }
      : {}),
    ...(typeof rawPrefs.showAiInSidebar === 'boolean'
      ? { showAiInSidebar: rawPrefs.showAiInSidebar }
      : {}),
    ...(typeof rawPrefs.enableDailyReview === 'boolean'
      ? { enableDailyReview: rawPrefs.enableDailyReview }
      : {}),
    ...(typeof rawPrefs.enableGraphView === 'boolean'
      ? { enableGraphView: rawPrefs.enableGraphView }
      : {}),
    ...(typeof rawPrefs.enableKnowledgeAtlas === 'boolean'
      ? { enableKnowledgeAtlas: rawPrefs.enableKnowledgeAtlas }
      : {}),
    ...(typeof rawPrefs.enableDatabaseViews === 'boolean'
      ? { enableDatabaseViews: rawPrefs.enableDatabaseViews }
      : {}),
    ...(customCardTemplates ? { customCardTemplates } : {}),
  };
}

/**
 * v10+：库内树状文件夹的宽松修复（支持多层嵌套）。
 * - id 必填且库内唯一；缺 id / 重复直接丢弃（卡片与视图引用的 folderId 会在外层一起清掉）；
 * - parentId 必须指向同库已存在的其它文件夹且不能成环，否则回落顶层（清空 parentId）；
 * - 标题 trim 后为空回落「未命名文件夹」；
 * - sortOrder 重排成合法递增序列（保住原相对顺序）。
 */
function normalizeLibraryFolders(raw: unknown): LibraryFolder[] {
  const used = new Set<string>();
  const folders: LibraryFolder[] = [];
  for (const item of asArray(raw)) {
    const record = asRecord(item);
    const id = asString(record.id, '');
    if (!id || used.has(id)) continue;
    used.add(id);
    const rawParentId = isNonEmptyString(record.parentId) ? record.parentId : undefined;
    folders.push({
      id,
      title: asString(record.title, '').trim() || '未命名文件夹',
      ...(rawParentId && rawParentId !== id ? { parentId: rawParentId } : {}),
      sortOrder: asString(record.sortOrder, ''),
      createdAt: asTimestamp(record.createdAt, Date.now()),
      updatedAt: asTimestamp(record.updatedAt, Date.now()),
    });
  }
  // 丢弃指向不存在文件夹的 parentId，并确定性地断开任何环路
  const parentMap = new Map<string, string | null>();
  for (const folder of folders) {
    const validParent = folder.parentId && used.has(folder.parentId) && folder.parentId !== folder.id
      ? folder.parentId
      : null;
    parentMap.set(folder.id, validParent);
  }
  for (const folder of folders) {
    let cur = parentMap.get(folder.id) ?? null;
    const seen = new Set<string>([folder.id]);
    while (cur) {
      if (seen.has(cur)) {
        parentMap.set(folder.id, null);
        break;
      }
      seen.add(cur);
      cur = parentMap.get(cur) ?? null;
    }
  }
  const cleaned = folders.map((folder) => {
    const parentId = parentMap.get(folder.id) ?? null;
    if (parentId) return { ...folder, parentId };
    const { parentId: _dropped, ...rest } = folder;
    void _dropped;
    return rest;
  });
  return repairOrders(cleaned);
}

function normalizeLibrary(raw: unknown, index: number, fallbackIcon: string): Library {
  const record = asRecord(raw);
  const isSystem = record.id === UNCATEGORIZED_LIB_ID;
  const folders = normalizeLibraryFolders(record.folders);
  const rawId = asString(record.id, '').trim();
  const propertySchema = normalizePropertySchema(record.propertySchema);
  return {
    id: rawId || `lib_mig_${index + 1}`,
    title: isSystem ? '未归类' : asString(record.title, '').trim() || '未命名主库',
    icon: isSystem ? '📥' : asString(record.icon, '').trim() || fallbackIcon,
    ...(isSystem ? { isSystem: true } : {}),
    sortOrder: asString(record.sortOrder, ''),
    ...(folders.length > 0 ? { folders } : {}),
    ...(propertySchema ? { propertySchema } : {}),
    createdAt: asTimestamp(record.createdAt, Date.now()),
  };
}

/**
 * 视图宽松修复（v5）：
 * - 旧 `edges`（v4 `{from,to}[]`）/ `columns`（v4 `string[]`）收进 `config`，输出对象不再保留旧字段；
 * - 白板连线升级成 BoardEdge（补 id / 锚点 / 关系词，重复项与自环丢弃）；
 * - 看板列 trim / 去空 / 去重，空数组不写（读取侧回落默认三列）；
 * - 画布视口（白板 / 导图）校验后保留；zoom 钳到 0.2–3。
 */
function normalizePdfConfig(raw: unknown): PdfViewConfig | undefined {
  const record = asRecord(raw);
  const assetId = asString(record.assetId, '').trim();
  if (!assetId) return undefined;
  const fileName = asString(record.fileName, '').trim() || '文档.pdf';
  const rawCount = typeof record.pageCount === 'number' && Number.isFinite(record.pageCount) ? Math.floor(record.pageCount) : 1;
  const pageCount = Math.max(1, rawCount);
  const rawCurrent =
    typeof record.currentPage === 'number' && Number.isFinite(record.currentPage)
      ? Math.floor(record.currentPage)
      : undefined;
  const currentPage = rawCurrent !== undefined ? Math.min(pageCount, Math.max(1, rawCurrent)) : undefined;
  const fileSize =
    typeof record.fileSize === 'number' && Number.isFinite(record.fileSize) && record.fileSize >= 0
      ? Math.round(record.fileSize)
      : undefined;
  return {
    assetId,
    fileName,
    pageCount,
    ...(fileSize !== undefined ? { fileSize } : {}),
    ...(currentPage !== undefined ? { currentPage } : {}),
  };
}

function normalizeAnchorRect(raw: unknown): PdfAnchorRect | undefined {
  const record = asRecord(raw);
  const x = asFiniteOrNull(record.x);
  const y = asFiniteOrNull(record.y);
  const width = asFiniteOrNull(record.width);
  const height = asFiniteOrNull(record.height);
  if (x === null || y === null || width === null || height === null) return undefined;
  const cx = clampNumber(x, 0, 1);
  const cy = clampNumber(y, 0, 1);
  const cw = clampNumber(width, 0.005, 1);
  const ch = clampNumber(height, 0.005, 1);
  return { x: cx, y: cy, width: cw, height: ch };
}

function normalizeView(raw: unknown, index: number, libraryIds: Set<string>): WorkspaceView | null {
  const record = asRecord(raw);
  const id = asString(record.id, '');
  if (!id) return null;
  const libraryId = asString(record.libraryId, '');
  if (!libraryIds.has(libraryId)) return null;
  const candidate = asString(record.viewType, 'mindmap');
  const viewType: ViewType = KNOWN_VIEW_TYPES.has(candidate as ViewType)
    ? (candidate as ViewType)
    : 'mindmap';
  const configRaw = asRecord(record.config);
  const config: ViewConfig = {};

  if (viewType === 'board') {
    // v5 的 config.edges 是权威数据；只有它不是一个数组时才去读 v4 旧字段 edges（只兜底一次）
    const rawEdges = Array.isArray(configRaw.edges) ? configRaw.edges : record.edges;
    config.edges = normalizeBoardEdges(rawEdges);
    const textNodes = normalizeBoardTextNodes(configRaw.boardTextNodes);
    if (textNodes) config.boardTextNodes = textNodes;
    if (configRaw.boardLocked === true) config.boardLocked = true;
  }

  if (viewType === 'kanban') {
    // v5 的 config.columns 是权威数据；只有它不是一个数组时才去读 v4 旧字段 columns（只兜底一次）
    const rawColumns = Array.isArray(configRaw.columns) ? configRaw.columns : record.columns;
    const columns = normalizeColumnList(rawColumns);
    // 空列不写：读取侧 `viewColumns()` 会回落默认三列
    if (columns.length > 0) config.columns = columns;

    // v3.2+ 看板列元信息
    const effectiveColumns = columns.length > 0 ? columns : viewColumns({ viewType: 'kanban' } as WorkspaceView);
    const columnMeta = normalizeColumnMeta(configRaw.columnMeta, effectiveColumns);
    if (columnMeta) config.columnMeta = columnMeta;
    if (typeof configRaw.kanbanShowCover === 'boolean') config.kanbanShowCover = configRaw.kanbanShowCover;
    const visProps = asArray(configRaw.kanbanVisibleProps).filter((k): k is string => typeof k === 'string' && k.trim().length > 0);
    if (visProps.length > 0) config.kanbanVisibleProps = Array.from(new Set(visProps)).slice(0, 12);
  }

  if (viewType === 'board' || viewType === 'mindmap') {
    const viewport = normalizeViewport(configRaw.viewport);
    if (viewport) config.viewport = viewport;
  }

  // v3.2+ 导图配置：比例、布局、样式、跨分支关联、概要与外框
  if (viewType === 'mindmap') {
    const rawScale = configRaw.mindmapCardScale;
    if (typeof rawScale === 'number' && Number.isFinite(rawScale)) {
      config.mindmapCardScale = Math.round(
        Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, rawScale)) * 100,
      ) / 100;
    }
    const rawLayout = configRaw.mindmapLayout;
    if (typeof rawLayout === 'string' && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(rawLayout)) {
      config.mindmapLayout = rawLayout as MindmapLayoutMode;
    }
    const mindmapStyle = normalizeMindmapStyle(configRaw.mindmapStyle);
    if (mindmapStyle) config.mindmapStyle = mindmapStyle;
    const mindmapRelations = normalizeMindmapRelations(configRaw.mindmapRelations);
    if (mindmapRelations) config.mindmapRelations = mindmapRelations;
    const mindmapSummaries = normalizeMindmapSummaries(configRaw.mindmapSummaries);
    if (mindmapSummaries) config.mindmapSummaries = mindmapSummaries;
    const mindmapBoundaries = normalizeMindmapBoundaries(configRaw.mindmapBoundaries);
    if (mindmapBoundaries) config.mindmapBoundaries = mindmapBoundaries;
  }

  // v3.3 PDF 视图配置：缺少 assetId 时说明是坏视图，直接丢弃避免破坏不变量
  if (viewType === 'pdf') {
    const pdf = normalizePdfConfig(configRaw.pdf);
    if (!pdf) return null;
    config.pdf = pdf;
  }

  const rawFolderId = isNonEmptyString(record.folderId) ? record.folderId : undefined;
  return {
    id,
    libraryId,
    ...(rawFolderId ? { folderId: rawFolderId } : {}),
    title: asString(record.title, '').trim() || '未命名视图',
    viewType,
    sortOrder: asString(record.sortOrder, '') || orderFromNumber(orderIndexSeed(index)),
    ...(Object.keys(config).length > 0 ? { config } : {}),
    createdAt: asTimestamp(record.createdAt, Date.now()),
    updatedAt: asTimestamp(record.updatedAt, Date.now()),
  };
}

/** Section 视图项：只属于白板；标题 / 坐标 / 尺寸 / 色板全部收敛到合法值；保留嵌套 parentItemId 与锁定态。 */
function normalizeSectionItem(
  record: Record<string, unknown>,
  base: { id: string; viewId: string; sortOrder: string; createdAt: number; updatedAt: number },
): ViewSectionItem {
  const parentItemId = isNonEmptyString(record.parentItemId) ? record.parentItemId : null;
  return {
    ...base,
    itemKind: 'section',
    title: asString(record.title, '').trim() || '分区',
    posX: normalizeSectionPos(record.posX),
    posY: normalizeSectionPos(record.posY),
    width: normalizeSectionSize(record.width, DEFAULT_SECTION_WIDTH, SECTION_MIN_WIDTH, SECTION_MAX_WIDTH),
    height: normalizeSectionSize(record.height, DEFAULT_SECTION_HEIGHT, SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT),
    color: normalizeSectionColor(record.color),
    parentItemId,
    ...(record.locked === true ? { locked: true } : {}),
    ...(record.collapsed === true ? { collapsed: true } : {}),
  };
}

/** 单条视图项（还不做跨项约束修复）。v5 起支持白板 Section。 */
function normalizeViewItem(
  raw: unknown,
  view: WorkspaceView,
  cardIds: Set<string>,
): ViewItem | null {
  const record = asRecord(raw);
  const id = asString(record.id, '');
  const viewId = asString(record.viewId, '');
  if (!id || viewId !== view.id) return null;
  const itemKind = asString(record.itemKind, '');
  const base = {
    id,
    viewId,
    sortOrder: asString(record.sortOrder, '') || orderFromNumber(orderIndexSeed(0)),
    createdAt: asTimestamp(record.createdAt, Date.now()),
    updatedAt: asTimestamp(record.updatedAt, Date.now()),
  };

  // v5：白板 Section 分区框（其它视图形态没有 section，直接丢弃）
  if (itemKind === 'section') {
    return view.viewType === 'board' ? normalizeSectionItem(record, base) : null;
  }

  const cardId = asString(record.cardId, '');
  const parentItemId = isNonEmptyString(record.parentItemId) ? record.parentItemId : undefined;

  if (itemKind === 'node' && view.viewType === 'mindmap') {
    const rawColor = record.color;
    const color =
      typeof rawColor === 'string' && (NODE_COLORS as readonly string[]).includes(rawColor)
        ? (rawColor as NodeColor)
        : undefined;
    const rawShape = record.shape;
    const shape =
      typeof rawShape === 'string' && (NODE_SHAPES as readonly string[]).includes(rawShape)
        ? (rawShape as NodeShape)
        : undefined;
    const rawFontSize = record.fontSize;
    const fontSize =
      typeof rawFontSize === 'string' && (NODE_FONT_SIZES as readonly string[]).includes(rawFontSize)
        ? (rawFontSize as NodeFontSize)
        : undefined;
    const rawMarker = record.marker;
    const marker =
      typeof rawMarker === 'string' && (NODE_MARKERS as readonly string[]).includes(rawMarker)
        ? (rawMarker as NodeMarker)
        : undefined;
    const rawFreeOffset = asRecord(record.freeOffset);
    const fx = asFiniteOrNull(rawFreeOffset.x);
    const fy = asFiniteOrNull(rawFreeOffset.y);
    const freeOffset =
      parentItemId && fx !== null && fy !== null && (Math.round(fx) !== 0 || Math.round(fy) !== 0)
        ? {
            x: Math.round(clampNumber(fx, -4000, 4000)),
            y: Math.round(clampNumber(fy, -4000, 4000)),
          }
        : undefined;
    const freeSide =
      parentItemId && (record.freeSide === 'left' || record.freeSide === 'right')
        ? record.freeSide
        : undefined;
    const markers = asArray(record.markers).filter(
      (m): m is NodeMarker => typeof m === 'string' && (NODE_MARKERS as readonly string[]).includes(m),
    );
    const uniqueMarkers = markers.length > 0 ? Array.from(new Set(markers)).slice(0, 6) : undefined;
    const task = record.task === 'todo' || record.task === 'done' ? record.task : undefined;
    const note = isNonEmptyString(record.note) ? record.note.trim().slice(0, 2000) : undefined;
    const labels = asArray(record.labels)
      .filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
      .map((l) => l.trim().slice(0, 24));
    const uniqueLabels = labels.length > 0 ? Array.from(new Set(labels)).slice(0, 8) : undefined;
    const callout = isNonEmptyString(record.callout) ? record.callout.trim().slice(0, 120) : undefined;
    const hyperlink = isNonEmptyString(record.hyperlink) ? record.hyperlink.trim().slice(0, 500) : undefined;
    const isFloating = record.isFloating === true && !parentItemId ? true : undefined;
    const rawFloatingPos = asRecord(record.floatingPos);
    const flx = asFiniteOrNull(rawFloatingPos.x);
    const fly = asFiniteOrNull(rawFloatingPos.y);
    const floatingPos =
      isFloating && flx !== null && fly !== null
        ? { x: Math.round(clampNumber(flx, -8000, 8000)), y: Math.round(clampNumber(fly, -8000, 8000)) }
        : undefined;
    const structure =
      typeof record.structure === 'string' && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(record.structure)
        ? (record.structure as MindmapLayoutMode)
        : undefined;
    const node: ViewNodeItem = {
      ...base,
      itemKind: 'node',
      parentItemId: parentItemId ?? null,
      title: asString(record.title, '').trim() || '未命名分支',
      ...(record.isCollapsed === true ? { isCollapsed: true } : {}),
      ...(color ? { color } : {}),
      ...(shape ? { shape } : {}),
      ...(fontSize ? { fontSize } : {}),
      ...(record.bold === true ? { bold: true } : {}),
      ...(record.italic === true ? { italic: true } : {}),
      ...(record.strike === true ? { strike: true } : {}),
      ...(marker ? { marker } : {}),
      ...(uniqueMarkers ? { markers: uniqueMarkers } : {}),
      ...(task ? { task } : {}),
      ...(note ? { note } : {}),
      ...(uniqueLabels ? { labels: uniqueLabels } : {}),
      ...(callout ? { callout } : {}),
      ...(hyperlink ? { hyperlink } : {}),
      ...(isFloating ? { isFloating: true } : {}),
      ...(floatingPos ? { floatingPos } : {}),
      ...(structure ? { structure } : {}),
      ...(freeOffset ? { freeOffset } : {}),
      ...(freeSide ? { freeSide } : {}),
    };
    return node;
  }

  if (itemKind === 'card' && cardIds.has(cardId)) {
    const cardItem: ViewCardItem = {
      ...base,
      itemKind: 'card',
      cardId,
    };
    if (view.viewType === 'mindmap') {
      if (parentItemId) cardItem.parentItemId = parentItemId;
      if (record.displayMode === 'compact' || record.displayMode === 'full') {
        cardItem.displayMode = record.displayMode;
      }
      return cardItem;
    }
    if (view.viewType === 'board') {
      if (isFiniteNonNegative(record.posX)) cardItem.posX = record.posX;
      if (isFiniteNonNegative(record.posY)) cardItem.posY = record.posY;
      if (
        record.displayMode === 'folded' ||
        record.displayMode === 'compact' ||
        record.displayMode === 'full'
      ) {
        cardItem.displayMode = record.displayMode;
      }
      if (typeof record.width === 'number' && Number.isFinite(record.width)) {
        cardItem.width = Math.round(clampNumber(record.width, BOARD_CARD_MIN_WIDTH, BOARD_CARD_MAX_WIDTH));
      }
      if (typeof record.cardColor === 'string' && (SECTION_COLORS as readonly string[]).includes(record.cardColor)) {
        cardItem.cardColor = record.cardColor as SectionColor;
      }
      if (record.locked === true) cardItem.locked = true;
      // clusterTag 是 v4 旧字段：先留着，等 `migrateClusterTagsToSections` 聚成 Section 后再删
      if (isNonEmptyString(record.clusterTag)) cardItem.clusterTag = record.clusterTag;
      // 指向 Section 的挂载先收下，`repairViewItems` 里再校验 Section 是否真的存在
      if (parentItemId) cardItem.parentItemId = parentItemId;
      return cardItem;
    }
    if (view.viewType === 'pdf') {
      const maxPage = view.config?.pdf?.pageCount ?? 1;
      if (typeof record.page === 'number' && Number.isFinite(record.page)) {
        cardItem.page = Math.min(maxPage, Math.max(1, Math.floor(record.page)));
      }
      const rect = normalizeAnchorRect(record.anchorRect);
      if (rect) cardItem.anchorRect = rect;
      if (
        record.highlightColor === 'amber' ||
        record.highlightColor === 'jade' ||
        record.highlightColor === 'accent' ||
        record.highlightColor === 'rose'
      ) {
        cardItem.highlightColor = record.highlightColor;
      }
      return cardItem;
    }
    // kanban：列定义读 config.columns，缺省回落默认三列
    const columns = viewColumns(view);
    const columnKey = isNonEmptyString(record.columnKey) && columns.includes(record.columnKey)
      ? record.columnKey
      : columns[0];
    cardItem.columnKey = columnKey;
    // v3.2：待办列的完成时刻（非待办列 / 非法值丢弃；最终由 ops.normalizeViewItems 再兜一层）
    if (isTodoColumn(view, columnKey) && typeof record.doneAt === 'number' && Number.isFinite(record.doneAt) && record.doneAt > 0) {
      cardItem.doneAt = record.doneAt;
    }
    return cardItem;
  }

  return null;
}

/**
 * 白板项修复（v5+）：
 * - 只保留 section / card（node 属于导图，混进白板直接丢）；
 * - Section 嵌套关系：parentItemId 必须指向同视图另一 Section、不成环、深度 ≤ SECTION_MAX_DEPTH，否则归顶层；
 * - 卡片 `parentItemId` 必须命中本视图的 Section，否则清空归属（卡片留在白板上当自由卡）；
 * - 整视图排序键重排保序。
 */
function repairBoardItems(items: readonly ViewItem[]): ViewItem[] {
  const rawSections = items.filter(isViewSectionItem);
  const sectionById = new Map(rawSections.map((section) => [section.id, section]));
  const sections: ViewSectionItem[] = rawSections.map((section) => {
    const pid = section.parentItemId;
    if (!pid) return section.parentItemId === null ? section : { ...section, parentItemId: null };
    if (pid === section.id || !sectionById.has(pid)) {
      return { ...section, parentItemId: null };
    }
    const visited = new Set<string>([section.id]);
    let cursor: string | null | undefined = pid;
    let depth = 1;
    let valid = true;
    while (cursor) {
      if (visited.has(cursor)) {
        valid = false;
        break;
      }
      visited.add(cursor);
      depth += 1;
      if (depth > SECTION_MAX_DEPTH) {
        valid = false;
        break;
      }
      cursor = sectionById.get(cursor)?.parentItemId;
    }
    return valid ? section : { ...section, parentItemId: null };
  });
  const sectionIds = new Set(sections.map((section) => section.id));
  const cards: ViewCardItem[] = [];
  for (const item of items) {
    if (!isViewCardItem(item)) continue;
    if (!item.parentItemId || sectionIds.has(item.parentItemId)) {
      cards.push(item);
      continue;
    }
    // 指向不存在的 Section（或导图分支）：清空归属，卡片不自带坏指针
    const { parentItemId: _invalidParent, ...rest } = item;
    cards.push(rest);
  }
  return repairOrders([...sections, ...cards]);
}

/**
 * 修复一个视图的 viewItems：去重、修正悬空、补齐导图根、排序键去重。
 * 返回该视图下合法的项（调用方负责写回 db）。
 */
function repairViewItems(
  view: WorkspaceView,
  rawItems: ViewItem[],
  cardIds: Set<string>,
  libraryTitle: string,
): ViewItem[] {
  const usedIds = new Set<string>();
  const items: ViewItem[] = [];
  for (const item of rawItems) {
    if (usedIds.has(item.id)) continue;
    // 同一张卡在同一视图最多出现一次
    if (
      item.itemKind === 'card' &&
      items.some((existing) => existing.itemKind === 'card' && existing.cardId === item.cardId)
    ) {
      continue;
    }
    usedIds.add(item.id);
    items.push(item);
  }

  // 白板：section + card（node 一律丢弃）；看板 / PDF：只有 card
  if (view.viewType === 'board') return repairBoardItems(items);
  if (view.viewType === 'pdf') {
    return repairOrders(
      items
        .filter((item): item is ViewCardItem => item.itemKind === 'card')
        .map((item) => {
          const {
            parentItemId: _ignoredParent,
            clusterTag: _ignoredTag,
            columnKey: _ignoredColumn,
            doneAt: _ignoredDoneAt,
            ...rest
          } = item;
          return rest;
        }),
    );
  }
  if (view.viewType === 'kanban') {
    return repairOrders(
      items
        .filter((item): item is ViewCardItem => item.itemKind === 'card')
        .map((item) => {
          // 看板没有 Section / 聚类标签这类空间归属，脏数据里带的字段直接摘掉
          const { parentItemId: _ignoredParent, clusterTag: _ignoredTag, ...rest } = item;
          return rest;
        }),
    );
  }

  // --- 导图：先修节点树（保留 1 个中心根 + 0..N 个自由主题根）---
  const nodes = items.filter((item): item is ViewNodeItem => item.itemKind === 'node');
  const cards = items.filter((item): item is ViewCardItem => item.itemKind === 'card');
  const byId = new Map(nodes.map((node) => [node.id, node]));

  let root = sortByOrder(nodes.filter((node) => !node.parentItemId && !node.isFloating))[0];
  if (!root) {
    const id = nextId('vi_root', usedIds);
    root = {
      id,
      viewId: view.id,
      itemKind: 'node',
      parentItemId: null,
      title: libraryTitle || view.title,
      sortOrder: orderFromNumber(orderIndexSeed(0)),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    byId.set(id, root);
  }

  // 多余非自由根 / 悬空父 / 成环 → 挂到中心根下（自由主题根保留 parentItemId = null）
  const attachToRoot = (node: ViewNodeItem) => {
    const { isFloating: _f, floatingPos: _fp, ...rest } = node;
    void _f;
    void _fp;
    byId.set(node.id, { ...rest, parentItemId: root!.id });
  };
  for (const node of nodes) {
    if (node.id === root.id) continue;
    if (!node.parentItemId) {
      if (node.isFloating) continue;
      attachToRoot(node);
      continue;
    }
    if (!byId.has(node.parentItemId)) {
      attachToRoot(node);
    }
  }
  const parentOf = new Map<string, string | null>();
  for (const node of byId.values()) parentOf.set(node.id, node.parentItemId);
  for (const node of byId.values()) {
    let cursor = node.parentItemId;
    let hops = 0;
    while (cursor && cursor !== root!.id) {
      hops += 1;
      if (cursor === node.id || hops > byId.size + 1) {
        byId.set(node.id, { ...node, parentItemId: root!.id });
        break;
      }
      cursor = parentOf.get(cursor) ?? null;
    }
  }

  // 兄弟分组重排 sortOrder
  const nodeGroups = new Map<string, ViewNodeItem[]>();
  for (const node of byId.values()) {
    const key = node.parentItemId ?? '__root__';
    const bucket = nodeGroups.get(key);
    if (bucket) bucket.push(node);
    else nodeGroups.set(key, [node]);
  }
  const orderedNodes: ViewNodeItem[] = [];
  for (const group of nodeGroups.values()) {
    for (const node of repairOrders(group)) {
      orderedNodes.push(node);
      byId.set(node.id, node);
    }
  }

  // 卡片：父节点必须存在；排序键按父分组合法化
  const nodeIds = new Set(byId.keys());
  const fixedCards = cards.map((card) => {
    const parentItemId =
      card.parentItemId && nodeIds.has(card.parentItemId) ? card.parentItemId : root!.id;
    return { ...card, parentItemId };
  });
  const cardGroups = new Map<string, ViewCardItem[]>();
  for (const card of fixedCards) {
    const key = card.parentItemId ?? '__root__';
    const bucket = cardGroups.get(key);
    if (bucket) bucket.push(card);
    else cardGroups.set(key, [card]);
  }
  const orderedCards: ViewCardItem[] = [];
  for (const group of cardGroups.values()) orderedCards.push(...repairOrders(group));

  return [...orderedNodes, ...orderedCards];
}

/**
 * v4 `clusterTag` → v5 Section 迁移（幂等）。
 *
 * 白板上仍带非空 `clusterTag` 的卡片按 tag（trim 后）分组，每组生成一个 Section：
 * - 分区左上角 = 组内卡片包围盒左上角 - `SECTION_PADDING`（不小于 12）；
 * - 分区宽高至少覆盖组内卡片右下角 + 24 留白，且不低于默认 320×240；
 * - 色板按 `SECTION_COLORS` 轮转；分区 `sortOrder` 取组内首项的排序键；
 * - 组内卡片 `parentItemId` 指向新 Section，`clusterTag` 字段从卡片上删掉（v5 不再落盘该字段）。
 *
 * 没有 clusterTag 时 no-op；id 按已用集合确定性生成，同一个库重复迁移结果稳定。
 */
function migrateClusterTagsToSections(
  view: WorkspaceView,
  items: readonly ViewItem[],
  usedIds: Set<string>,
): ViewItem[] {
  if (view.viewType !== 'board') return [...items];

  const kept: ViewItem[] = [];
  const cards: ViewCardItem[] = [];
  for (const item of items) {
    if (isViewCardItem(item)) cards.push(item);
    else kept.push(item);
  }

  const groups = new Map<string, ViewCardItem[]>();
  const strippedCards: ViewCardItem[] = [];
  let hadClusterTag = false;
  for (const card of cards) {
    const { clusterTag, ...rest } = card;
    if (typeof clusterTag === 'string') hadClusterTag = true;
    strippedCards.push(rest);
    const tag = typeof clusterTag === 'string' ? clusterTag.trim() : '';
    if (!tag) continue;
    const bucket = groups.get(tag);
    if (bucket) bucket.push(rest);
    else groups.set(tag, [rest]);
  }
  // 没有 clusterTag 就完全不动（幂等）；只有空 tag 也要把字段清干净
  if (!hadClusterTag) return [...items];
  if (groups.size === 0) return [...kept, ...strippedCards];

  const sectionByCard = new Map<string, string>();
  const sections: ViewSectionItem[] = [];
  let colorIndex = 0;
  for (const [tag, groupCards] of groups) {
    const sectionId = nextId('sec', usedIds);
    // 组内坐标：缺省 24（与 normalizeViewItem 同口径）；包围盒右下按假定卡片尺寸算
    const rects = groupCards.map((card) => ({
      x: isFiniteNonNegative(card.posX) ? card.posX : SECTION_DEFAULT_POS,
      y: isFiniteNonNegative(card.posY) ? card.posY : SECTION_DEFAULT_POS,
    }));
    const minX = Math.min(...rects.map((rect) => rect.x));
    const minY = Math.min(...rects.map((rect) => rect.y));
    const maxRight = Math.max(...rects.map((rect) => rect.x + ASSUMED_BOARD_CARD_WIDTH));
    const maxBottom = Math.max(...rects.map((rect) => rect.y + ASSUMED_BOARD_CARD_HEIGHT));
    const posX = Math.max(SECTION_MIN_POS, minX - SECTION_PADDING);
    const posY = Math.max(SECTION_MIN_POS, minY - SECTION_PADDING);
    const first = groupCards[0];
    const timestamp = first?.createdAt ?? Date.now();
    sections.push({
      id: sectionId,
      viewId: view.id,
      itemKind: 'section',
      title: tag,
      posX,
      posY,
      width: normalizeSectionSize(
        maxRight + SECTION_CONTENT_PADDING - posX,
        DEFAULT_SECTION_WIDTH,
        SECTION_MIN_WIDTH,
        SECTION_MAX_WIDTH,
      ),
      height: normalizeSectionSize(
        maxBottom + SECTION_CONTENT_PADDING - posY,
        DEFAULT_SECTION_HEIGHT,
        SECTION_MIN_HEIGHT,
        SECTION_MAX_HEIGHT,
      ),
      color: SECTION_COLORS[colorIndex % SECTION_COLORS.length],
      parentItemId: null,
      sortOrder: first?.sortOrder ?? orderFromNumber(orderIndexSeed(0)),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    colorIndex += 1;
    for (const card of groupCards) sectionByCard.set(card.id, sectionId);
  }

  const nextCards = strippedCards.map((card) => {
    const sectionId = sectionByCard.get(card.id);
    return sectionId ? { ...card, parentItemId: sectionId } : card;
  });
  return [...kept, ...nextCards, ...sections];
}

/**
 * 视图配置收口（v5）：
 * - 白板：只保留本视图卡片项之间的合法连线（去悬空 / 自环 / 无序重复），id 去重补全；
 *   始终写 `config.edges`（哪怕空数组），UI 不必处理 undefined；
 * - 看板：config 只留 columns + v3.2 的 columnMeta（待办列）；
 * - 导图：config 只留 viewport + v3.2 的 mindmapCardScale；不属于该形态的字段一律摘掉。
 */
function repairEdges(view: WorkspaceView, items: readonly ViewItem[]): WorkspaceView {
  if (view.viewType === 'kanban') {
    const columns = normalizeColumnList(view.config?.columns);
    const effectiveColumns = columns.length > 0 ? columns : viewColumns({ viewType: 'kanban' } as WorkspaceView);
    const columnMeta = normalizeColumnMeta(view.config?.columnMeta, effectiveColumns);
    const visProps = Array.isArray(view.config?.kanbanVisibleProps)
      ? Array.from(new Set(view.config.kanbanVisibleProps.filter((k) => typeof k === 'string' && k.trim()))).slice(0, 12)
      : undefined;
    return withConfig(view, {
      ...(columns.length > 0 ? { columns } : {}),
      ...(columnMeta ? { columnMeta } : {}),
      ...(typeof view.config?.kanbanShowCover === 'boolean' ? { kanbanShowCover: view.config.kanbanShowCover } : {}),
      ...(visProps && visProps.length > 0 ? { kanbanVisibleProps: visProps } : {}),
    });
  }

  if (view.viewType === 'mindmap') {
    const viewport = normalizeViewport(view.config?.viewport);
    const rawScale = view.config?.mindmapCardScale;
    const cardScale =
      typeof rawScale === 'number' && Number.isFinite(rawScale)
        ? Math.round(Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, rawScale)) * 100) / 100
        : undefined;
    const rawLayout = view.config?.mindmapLayout;
    const mindmapLayout =
      typeof rawLayout === 'string' && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(rawLayout)
        ? (rawLayout as MindmapLayoutMode)
        : undefined;
    const mindmapStyle = normalizeMindmapStyle(view.config?.mindmapStyle);
    const nodeIds = new Set(
      items
        .filter((item): item is ViewNodeItem => item.viewId === view.id && item.itemKind === 'node')
        .map((item) => item.id),
    );
    const mindmapRelations = normalizeMindmapRelations(view.config?.mindmapRelations, nodeIds);
    const mindmapSummaries = normalizeMindmapSummaries(view.config?.mindmapSummaries, nodeIds);
    const mindmapBoundaries = normalizeMindmapBoundaries(view.config?.mindmapBoundaries, nodeIds);
    return withConfig(view, {
      ...(viewport ? { viewport } : {}),
      ...(cardScale !== undefined ? { mindmapCardScale: cardScale } : {}),
      ...(mindmapLayout ? { mindmapLayout } : {}),
      ...(mindmapStyle ? { mindmapStyle } : {}),
      ...(mindmapRelations ? { mindmapRelations } : {}),
      ...(mindmapSummaries ? { mindmapSummaries } : {}),
      ...(mindmapBoundaries ? { mindmapBoundaries } : {}),
    });
  }

  if (view.viewType === 'pdf') {
    const pdf = normalizePdfConfig(view.config?.pdf);
    const viewport = normalizeViewport(view.config?.viewport);
    return withConfig(view, {
      ...(pdf ? { pdf } : {}),
      ...(viewport ? { viewport } : {}),
    });
  }

  if (view.viewType !== 'board') {
    const viewport = normalizeViewport(view.config?.viewport);
    return withConfig(view, viewport ? { viewport } : undefined);
  }

  const cardItemIds = new Set(
    items
      .filter(
        (item): item is ViewCardItem =>
          item.viewId === view.id && item.itemKind === 'card',
      )
      .map((item) => item.id),
  );
  const edges: BoardEdge[] = [];
  const usedIds = new Set<string>();
  const seenPairs = new Set<string>();
  for (const edge of view.config?.edges ?? []) {
    if (!cardItemIds.has(edge.fromItemId) || !cardItemIds.has(edge.toItemId)) continue;
    if (edge.fromItemId === edge.toItemId) continue;
    const pairKey = [edge.fromItemId, edge.toItemId].sort().join('::');
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const id = edge.id && !usedIds.has(edge.id) ? edge.id : nextEdgeId(usedIds);
    usedIds.add(id);
    const fromAnchor = normalizeBoardAnchor(edge.fromAnchor);
    const toAnchor = normalizeBoardAnchor(edge.toAnchor);
    const label = typeof edge.label === 'string' ? edge.label.trim().slice(0, 24) : '';
    const style =
      typeof edge.style === 'string' && (BOARD_EDGE_STYLES as readonly string[]).includes(edge.style)
        ? edge.style
        : undefined;
    const arrow =
      typeof edge.arrow === 'string' && (BOARD_EDGE_ARROWS as readonly string[]).includes(edge.arrow)
        ? edge.arrow
        : undefined;
    const color =
      typeof edge.color === 'string' && (SECTION_COLORS as readonly string[]).includes(edge.color)
        ? edge.color
        : undefined;
    edges.push({
      id,
      fromItemId: edge.fromItemId,
      toItemId: edge.toItemId,
      ...(fromAnchor ? { fromAnchor } : {}),
      ...(toAnchor ? { toAnchor } : {}),
      ...(label ? { label } : {}),
      ...(style && style !== 'curve' ? { style } : {}),
      ...(edge.dashed === true ? { dashed: true } : {}),
      ...(arrow && arrow !== 'end' ? { arrow } : {}),
      ...(color ? { color } : {}),
    });
  }
  const viewport = normalizeViewport(view.config?.viewport);
  const boardTextNodes = normalizeBoardTextNodes(view.config?.boardTextNodes);
  return withConfig(view, {
    edges,
    ...(boardTextNodes ? { boardTextNodes } : {}),
    ...(viewport ? { viewport } : {}),
    ...(view.config?.boardLocked === true ? { boardLocked: true } : {}),
  });
}

/** 写回 config：空配置则把 config 字段整个摘掉，落盘数据保持干净。 */
function withConfig(view: WorkspaceView, config: ViewConfig | undefined): WorkspaceView {
  if (config && Object.keys(config).length > 0) return { ...view, config };
  const { config: _ignored, ...rest } = view;
  return rest;
}

/** 只用于给缺失 sortOrder 的项补一个确定性的合法键。 */
function orderIndexSeed(index: number): number {
  // ORDER_START 的近似锚点：62^6；这里只要求 8 位合法递增
  return 62 ** 6 + index * 62 ** 3;
}

// ---------------------------------------------------------------------------
// v3 → v4：旧导图 / 专题 / 引用合成为主库 + 视图项
// ---------------------------------------------------------------------------

function migrateLegacyV3(raw: RawDb, usedCardIds: Set<string>): {
  libraries: Library[];
  views: WorkspaceView[];
  viewItems: ViewItem[];
  cards: Card[];
  bindings: CardBinding[];
  prefs: Prefs;
} {
  const timestamp = Date.now();
  const legacyMaps = asArray(raw.maps)
    .map((item) => asRecord(item) as LegacyMap)
    .filter((map): map is LegacyMap & { id: string } => isNonEmptyString(map.id));
  const legacyHubs = asArray(raw.hubs)
    .map((item) => asRecord(item) as LegacyHub)
    .filter((hub) => isNonEmptyString(hub.id) && isNonEmptyString(hub.mapId));
  const legacyRefs = asArray(raw.refs)
    .map((item) => asRecord(item) as LegacyRef)
    .filter((ref) => isNonEmptyString(ref.hubId) && isNonEmptyString(ref.cardId));

  const cards = asArray(raw.cards)
    .map((item, index) => normalizeCard(item, index, usedCardIds))
    .filter((card): card is Card => card !== null);
  const cardIds = new Set(cards.map((card) => card.id));

  // ---- 主库：一张导图一个库 ----
  const usedLibraryIds = new Set<string>();
  const libraries: Library[] = [];
  const mapToLibrary = new Map<string, Library>();
  for (const map of sortLegacy(legacyMaps)) {
    let id = `lib_${map.id}`;
    let suffix = 2;
    while (usedLibraryIds.has(id)) id = `lib_${map.id}_${suffix++}`;
    usedLibraryIds.add(id);
    const library: Library = {
      id,
      title: asString(map.title, '').trim() || '未命名主库',
      icon: asString(map.icon, '').trim() || '📚',
      sortOrder: asString(map.sortOrder, '') || orderFromNumber(orderIndexSeed(libraries.length)),
      createdAt: asTimestamp(map.createdAt, timestamp),
    };
    libraries.push(library);
    mapToLibrary.set(map.id, library);
  }

  // ---- 视图：一张导图一个导图视图 ----
  // 系统库「未归类」始终存在：旧库里没有引用任何导图的卡都要落到这里。
  if (!libraries.some((library) => library.id === UNCATEGORIZED_LIB_ID)) {
    libraries.unshift({
      id: UNCATEGORIZED_LIB_ID,
      title: '未归类',
      icon: '📥',
      isSystem: true,
      sortOrder: orderFromNumber(1),
      createdAt: timestamp,
    });
    usedLibraryIds.add(UNCATEGORIZED_LIB_ID);
  }

  // 旧 sortOrder 可能重复 / 非法：统一重排一遍（保住相对顺序），并把 map → library 引用换成新对象
  {
    const repaired = repairOrders(libraries);
    libraries.length = 0;
    libraries.push(...repaired);
    for (const [mapId, library] of [...mapToLibrary.entries()]) {
      const updated = libraries.find((item) => item.id === library.id);
      if (updated) mapToLibrary.set(mapId, updated);
    }
  }

  const usedViewIds = new Set<string>();
  const views: WorkspaceView[] = [];
  const mapToView = new Map<string, WorkspaceView>();
  for (const map of sortLegacy(legacyMaps)) {
    const library = mapToLibrary.get(map.id);
    if (!library) continue;
    let id = `view_${map.id}`;
    let suffix = 2;
    while (usedViewIds.has(id)) id = `view_${map.id}_${suffix++}`;
    usedViewIds.add(id);
    const view: WorkspaceView = {
      id,
      libraryId: library.id,
      title: library.title,
      viewType: 'mindmap',
      sortOrder: library.sortOrder,
      createdAt: library.createdAt,
      updatedAt: timestamp,
    };
    views.push(view);
    mapToView.set(map.id, view);
  }

  // ---- 导图分支：hub → view node ----
  const usedItemIds = new Set<string>();
  const nodesByMap = new Map<string, ViewNodeItem[]>();
  for (const hub of sortLegacy(legacyHubs)) {
    const mapId = hub.mapId as string;
    const view = mapToView.get(mapId);
    if (!view) continue;
    const node: ViewNodeItem = {
      id: `vi_${hub.id}`,
      viewId: view.id,
      itemKind: 'node',
      parentItemId:
        isNonEmptyString(hub.parentId) && legacyHubs.some((item) => item.id === hub.parentId)
          ? `vi_${hub.parentId}`
          : null,
      title: asString(hub.title, '').trim() || '未命名分支',
      ...(hub.isCollapsed === true ? { isCollapsed: true } : {}),
      sortOrder: asString(hub.sortOrder, '') || orderFromNumber(orderIndexSeed(0)),
      createdAt: asTimestamp(hub.createdAt, timestamp),
      updatedAt: asTimestamp(hub.updatedAt, timestamp),
    };
    if (usedItemIds.has(node.id)) continue;
    usedItemIds.add(node.id);
    const bucket = nodesByMap.get(mapId);
    if (bucket) bucket.push(node);
    else nodesByMap.set(mapId, [node]);
  }

  // ---- 卡片主库：最早被引用（按导图顺序，再按引用顺序） ----
  const mapRank = new Map(
    sortLegacy(legacyMaps).map((map, index) => [map.id, index] as const),
  );
  const hubToMap = new Map<string, string>();
  for (const hub of legacyHubs) {
    if (isNonEmptyString(hub.id) && isNonEmptyString(hub.mapId)) hubToMap.set(hub.id, hub.mapId);
  }
  const primaryRefByCard = new Map<string, { mapRank: number; refRank: number; mapId: string }>();
  const orderedRefs = sortLegacy(legacyRefs);
  for (const ref of orderedRefs) {
    const cardId = ref.cardId as string;
    const mapId = hubToMap.get(ref.hubId as string);
    if (!mapId) continue;
    const rank = mapRank.get(mapId) ?? Number.MAX_SAFE_INTEGER;
    const refRank = orderedRefs.indexOf(ref);
    const current = primaryRefByCard.get(cardId);
    if (
      !current ||
      rank < current.mapRank ||
      (rank === current.mapRank && refRank < current.refRank)
    ) {
      primaryRefByCard.set(cardId, { mapRank: rank, refRank, mapId });
    }
  }
  const cardLibraryId = new Map<string, string>();
  for (const card of cards) {
    const primary = primaryRefByCard.get(card.id);
    const library = primary ? mapToLibrary.get(primary.mapId) : undefined;
    cardLibraryId.set(card.id, library?.id ?? UNCATEGORIZED_LIB_ID);
  }

  // ---- 引用：ref → view card item ----
  const refsByMap = new Map<string, LegacyRef[]>();
  for (const ref of legacyRefs) {
    const mapId = hubToMap.get(ref.hubId as string);
    if (!mapId) continue;
    const bucket = refsByMap.get(mapId);
    if (bucket) bucket.push(ref);
    else refsByMap.set(mapId, [ref]);
  }
  const cardItemsByMap = new Map<string, ViewCardItem[]>();
  for (const [mapId, refs] of refsByMap) {
    const view = mapToView.get(mapId);
    if (!view) continue;
    const cardItems: ViewCardItem[] = [];
    const mountedCards = new Set<string>();
    for (const ref of sortLegacy(refs)) {
      const cardId = ref.cardId as string;
      if (!cardIds.has(cardId) || mountedCards.has(cardId)) continue;
      mountedCards.add(cardId);
      let id = `vi_${mapId}_${String(ref.hubId)}_${cardId}`;
      let suffix = 2;
      while (usedItemIds.has(id)) id = `${id}_${suffix++}`;
      usedItemIds.add(id);
      const cardItem: ViewCardItem = {
        id,
        viewId: view.id,
        itemKind: 'card',
        cardId,
        parentItemId: `vi_${String(ref.hubId)}`,
        ...(ref.displayMode === 'compact' ? { displayMode: 'compact' as const } : {}),
        sortOrder: asString(ref.sortOrder, '') || orderFromNumber(orderIndexSeed(cardItems.length)),
        createdAt: asTimestamp(ref.addedAt, timestamp),
        updatedAt: asTimestamp(ref.addedAt, timestamp),
      };
      cardItems.push(cardItem);
    }
    cardItemsByMap.set(mapId, cardItems);
  }

  // ---- 每个视图合并节点 + 卡片，并修复导图结构 ----
  const viewItems: ViewItem[] = [];
  for (const view of views) {
    const originalMapId = [...mapToView.entries()].find(([, item]) => item.id === view.id)?.[0];
    if (!originalMapId) continue;
    const nodes = nodesByMap.get(originalMapId) ?? [];
    const cardItems = cardItemsByMap.get(originalMapId) ?? [];
    const repaired = repairViewItems(
      view,
      [...nodes, ...cardItems],
      cardIds,
      libraries.find((library) => library.id === view.libraryId)?.title ?? view.title,
    );
    viewItems.push(...repaired);
  }

  // ---- 卡片归库 + 整理态 ----
  const normalizedCards = cards.map((card) => ({
    ...card,
    libraryId: card.libraryId && usedLibraryIds.has(card.libraryId)
      ? card.libraryId
      : (cardLibraryId.get(card.id) || ''),
  }));

  // ---- 绑定迁移 ----
  const cardById = new Map(normalizedCards.map((card) => [card.id, card]));
  const bindings = migrateBindings(asArray(raw.bindings), cardById);

  // ---- 导航偏好 ----
  const prefs = asRecord(raw.prefs);
  const activeMapId = asString(prefs.activeMapId, '');
  const activeView = mapToView.get(activeMapId);
  const selectedHubId = asString(prefs.selectedHubId, '');
  const nextPrefs: Prefs = {
    // v9：导图时代没有三栏导航；有视图就落在「视图」Tab，否则回「卡片」
    activeTab: activeView ? 'views' : 'cards',
    activeFolderId: null,
    activeLibraryId: activeView?.libraryId ?? UNCATEGORIZED_LIB_ID,
    activeViewId: activeView?.id ?? null,
    selectedNodeId: selectedHubId && nodesByMap.get(activeMapId)?.some((node) => node.id === `vi_${selectedHubId}`)
      ? `vi_${selectedHubId}`
      : activeView
        ? (viewItems.find(
            (item) =>
              item.itemKind === 'node' &&
              item.viewId === activeView.id &&
              item.parentItemId === null,
          )?.id ?? null)
        : null,
    selectedDateFilter: isNonEmptyString(prefs.selectedDateFilter) ? prefs.selectedDateFilter : null,
    captureTarget: 'vault',
    ...(prefs.previewWidth === 'sm' || prefs.previewWidth === 'md' || prefs.previewWidth === 'tablet'
      ? { previewWidth: prefs.previewWidth }
      : {}),
    ...v32PrefsFrom(prefs),
    ai: normalizeAiPrefs(prefs.ai),
  };

  return {
    libraries,
    views,
    viewItems,
    cards: normalizedCards,
    bindings,
    prefs: nextPrefs,
  };
}

// ---------------------------------------------------------------------------
// 绑定迁移
// ---------------------------------------------------------------------------

function migrateBindings(rawBindings: unknown[], cardById: Map<string, Card>): CardBinding[] {
  const bindings: CardBinding[] = [];
  const seen = new Set<string>();
  for (const raw of rawBindings) {
    const record = asRecord(raw) as RawBinding;
    const interactiveCardId = asString(record.interactiveCardId, '');
    const targetCardId = asString(record.targetCardId, '');
    const source = cardById.get(interactiveCardId);
    const target = cardById.get(targetCardId);
    if (!source || source.cardType !== 'interactive') continue;
    if (!target || target.cardType !== 'note') continue;
    const tables = listTableBlocks(target.payload.doc.blocks);
    if (tables.length === 0) continue;
    const pair = `${interactiveCardId}::${targetCardId}`;
    if (seen.has(pair)) continue;
    seen.add(pair);
    const requested = asString(record.targetBlockId, '');
    const resolved =
      requested && tables.some((block) => block.id === requested)
        ? requested
        : tables.find((block) => block.id)?.id;
    bindings.push({
      interactiveCardId,
      targetCardId,
      ...(resolved ? { targetBlockId: resolved } : {}),
      permission: record.permission === 'read' ? 'read' : 'read_write',
    });
  }
  return bindings;
}

// ---------------------------------------------------------------------------
// v4 / v5 数据 normalizer（逐集合宽松修复）
//
// 规则：
// - v4 的 `edges` / `columns` 读进 config；v5 的 config 原样收敛（重复 / 悬空 / 非法项丢弃）；
// - 白板 `clusterTag` 聚成 Section（见 migrateClusterTagsToSections），迁移后不再保留该字段；
// - 输出始终是 schema v5 的形状，schemaVersion 在 normalizeDb 出口统一写。
// ---------------------------------------------------------------------------

function normalizeV4(raw: RawDb, usedCardIds: Set<string>): {
  libraries: Library[];
  views: WorkspaceView[];
  viewItems: ViewItem[];
  cards: Card[];
  bindings: CardBinding[];
  prefs: Prefs;
} {
  const timestamp = Date.now();

  // ---- 主库 ----
  const usedLibraryIds = new Set<string>();
  const parsedLibraries: Library[] = [];
  for (const [index, item] of asArray(raw.libraries).entries()) {
    const library = normalizeLibrary(item, index, '📚');
    if (usedLibraryIds.has(library.id)) continue;
    usedLibraryIds.add(library.id);
    parsedLibraries.push(library);
  }
  if (!parsedLibraries.some((library) => library.id === UNCATEGORIZED_LIB_ID)) {
    parsedLibraries.unshift(normalizeLibrary({ id: UNCATEGORIZED_LIB_ID }, 0, '📥'));
  }
  const repairedLibraries = repairOrders(
    parsedLibraries.map((library): Library => {
      if (library.id === UNCATEGORIZED_LIB_ID) {
        return { ...library, title: '未归类', icon: '📥', isSystem: true };
      }
      if (!library.isSystem) return library;
      const { isSystem: _ignored, ...rest } = library;
      return rest;
    }),
  );
  const libraryIds = new Set(repairedLibraries.map((library) => library.id));
  const folderIdsByLibrary = new Map<string, Set<string>>(
    repairedLibraries.map((library) => [
      library.id,
      new Set((library.folders ?? []).map((folder) => folder.id)),
    ]),
  );

  // ---- 视图 ----
  const usedViewIds = new Set<string>();
  const views: WorkspaceView[] = [];
  for (const [index, item] of asArray(raw.views).entries()) {
    const view = normalizeView(item, index, libraryIds);
    if (!view || usedViewIds.has(view.id)) continue;
    usedViewIds.add(view.id);
    // 悬空 / 跨库的 folderId 直接丢弃：视图保留在主库根下
    if (view.folderId && !folderIdsByLibrary.get(view.libraryId)?.has(view.folderId)) {
      const { folderId: _dropped, ...rest } = view;
      void _dropped;
      views.push(rest);
    } else {
      views.push(view);
    }
  }
  // 同一主库内 sortOrder 修复
  const viewsByLibrary = new Map<string, WorkspaceView[]>();
  for (const view of views) {
    const bucket = viewsByLibrary.get(view.libraryId);
    if (bucket) bucket.push(view);
    else viewsByLibrary.set(view.libraryId, [view]);
  }
  const repairedViews: WorkspaceView[] = [];
  for (const group of viewsByLibrary.values()) repairedViews.push(...repairOrders(group));

  // ---- 卡片 ----
  const cards = asArray(raw.cards)
    .map((item, index) => normalizeCard(item, index, usedCardIds))
    .filter((card): card is Card => card !== null);
  const cardIds = new Set(cards.map((card) => card.id));
  const normalizedCards = cards.map((card) => {
    const libraryId = card.libraryId && libraryIds.has(card.libraryId) ? card.libraryId : UNCATEGORIZED_LIB_ID;
    const folderId =
      card.folderId && folderIdsByLibrary.get(libraryId)?.has(card.folderId) ? card.folderId : undefined;
    if (folderId) return { ...card, libraryId, folderId };
    // 悬空 / 跨库的 folderId 直接丢弃：卡片保留，只是回到「未分组」
    const { folderId: _dropped, ...rest } = card;
    void _dropped;
    return { ...rest, libraryId };
  });

  // ---- 视图项 ----
  const usedItemIds = new Set<string>();
  const itemsByView = new Map<string, ViewItem[]>();
  for (const rawItem of asArray(raw.viewItems)) {
    const record = asRecord(rawItem);
    const viewId = asString(record.viewId, '');
    const view = repairedViews.find((item) => item.id === viewId);
    if (!view) continue;
    const item = normalizeViewItem(rawItem, view, cardIds);
    if (!item || usedItemIds.has(item.id)) continue;
    usedItemIds.add(item.id);
    const bucket = itemsByView.get(view.id);
    if (bucket) bucket.push(item);
    else itemsByView.set(view.id, [item]);
  }
  const viewItems: ViewItem[] = [];
  for (const view of repairedViews) {
    const rawItems = itemsByView.get(view.id) ?? [];
    const repaired = repairViewItems(
      view,
      rawItems,
      cardIds,
      repairedLibraries.find((library) => library.id === view.libraryId)?.title ?? view.title,
    );
    // v4 → v5：白板的 clusterTag 聚成 Section，卡片 parentItemId 改指 Section。
    // 这一步放在 viewItems 生成之后（normalizeV4 的收尾动作），没有 clusterTag 时 no-op。
    const withSections =
      view.viewType === 'board'
        ? migrateClusterTagsToSections(view, repaired, usedItemIds)
        : repaired;
    for (const item of withSections) usedItemIds.add(item.id);
    viewItems.push(...withSections);
  }
  // 连边修复（必须在视图项修复之后）
  const finalViews = repairedViews.map((view) => repairEdges(view, viewItems));

  // ---- 绑定 ----
  const cardById = new Map(normalizedCards.map((card) => [card.id, card]));
  const bindings = migrateBindings(asArray(raw.bindings), cardById);

  // ---- 偏好 ----
  // v9：导航从「日志 / 库 / 视图」三层换成「卡片 / 视图 / 我的」三栏。
  // 旧快照没有 activeTab，按老 navMode 推导一次；此后 activeTab 就是唯一真源。
  const rawPrefs = asRecord(raw.prefs);
  const explicitTab =
    rawPrefs.activeTab === 'cards' || rawPrefs.activeTab === 'views' || rawPrefs.activeTab === 'me'
      ? rawPrefs.activeTab
      : null;
  const legacyNavMode =
    rawPrefs.navMode === 'library' || rawPrefs.navMode === 'all_stream' || rawPrefs.navMode === 'libraries'
      ? rawPrefs.navMode
      : 'all_stream';
  const activeTab = explicitTab ?? (legacyNavMode === 'all_stream' ? 'cards' : 'views');

  let activeLibraryId = asString(rawPrefs.activeLibraryId, '');
  if (!libraryIds.has(activeLibraryId)) {
    activeLibraryId =
      repairedLibraries.find((library) => !library.isSystem)?.id ?? UNCATEGORIZED_LIB_ID;
  }
  // 旧快照停在「待归库」分段：升级后直接落在未归类的收集箱，不把人丢进陌生主库
  if (!explicitTab && legacyNavMode === 'all_stream' && rawPrefs.streamFilter === 'inbox') {
    activeLibraryId = UNCATEGORIZED_LIB_ID;
  }

  const requestedViewId = asString(rawPrefs.activeViewId, '');
  const viewCandidate = finalViews.find(
    (view) => view.id === requestedViewId && view.libraryId === activeLibraryId,
  );
  // 新快照的文件夹上下文与所在 Tab 无关（卡片页筛选 / 视图页画布共用）；
  // 旧快照只有 navMode === 'library' 时才恢复上次打开的视图。
  const activeViewId: string | null =
    explicitTab || legacyNavMode === 'library' ? (viewCandidate?.id ?? null) : null;

  let selectedNodeId: string | null = null;
  const activeView = finalViews.find((view) => view.id === activeViewId);
  if (activeView?.viewType === 'mindmap') {
    const wantedNode = asString(rawPrefs.selectedNodeId, '');
    const nodeOk =
      wantedNode &&
      viewItems.some(
        (item) => item.itemKind === 'node' && item.id === wantedNode && item.viewId === activeView.id,
      );
    selectedNodeId = nodeOk
      ? wantedNode
      : (viewItems.find(
          (item) =>
            item.itemKind === 'node' &&
            item.viewId === activeView.id &&
            item.parentItemId === null,
        )?.id ?? null);
  }
  const selectedDateFilter = isNonEmptyString(rawPrefs.selectedDateFilter)
    ? rawPrefs.selectedDateFilter
    : null;
  // v10：卡片页选中的库内文件夹；只接受当前库里真实存在的文件夹
  const requestedFolderId = asString(rawPrefs.activeFolderId, '');
  const activeFolderId =
    requestedFolderId &&
    repairedLibraries
      .find((library) => library.id === activeLibraryId)
      ?.folders?.some((folder) => folder.id === requestedFolderId)
      ? requestedFolderId
      : null;
  const prefs: Prefs = {
    activeTab,
    activeLibraryId,
    activeViewId,
    activeFolderId,
    selectedNodeId,
    selectedDateFilter,
    captureTarget: rawPrefs.captureTarget === 'inbox' ? 'inbox' : 'vault',
    ...(rawPrefs.previewWidth === 'sm' || rawPrefs.previewWidth === 'md' || rawPrefs.previewWidth === 'tablet'
      ? { previewWidth: rawPrefs.previewWidth }
      : {}),
    ...v32PrefsFrom(rawPrefs),
    ai: normalizeAiPrefs(rawPrefs.ai),
  };
  void timestamp;

  return {
    libraries: repairedLibraries,
    views: finalViews,
    viewItems,
    cards: normalizedCards,
    bindings,
    prefs,
  };
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/** 在容错迁移之前校验外部快照，避免把损坏的备份修复成空库并覆盖本机。 */
export function validateSnapshot(input: unknown): void {
  const raw = asRecord(input);
  const version = raw.schemaVersion;
  if (version !== undefined &&
      (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION)) {
    throw new Error('不支持此知识库版本，请检查备份或升级 Lumir');
  }
  const modern = (typeof version === 'number' && version >= 4) ||
    'libraries' in raw || 'views' in raw || 'viewItems' in raw;
  const required = modern ? ['cards', 'libraries', 'views', 'viewItems'] : ['cards', 'maps'];
  for (const key of [...required, 'bindings', 'hubs', 'refs']) {
    if (!(key in raw) && !required.includes(key)) continue;
    const rows = raw[key];
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error(`不是有效的 Lumir 知识库备份（${key} 缺失或格式错误）`);
    }
  }
}

function rawShape(input: unknown): RawDb {
  return asRecord(input) as RawDb;
}

/**
 * v5 出口收口：不管数据从哪条链路来（v1–v3 旧导图 / v4 快照 / v5 快照），
 * 出 normalizeDb 之前都统一再做一次：
 * 1. 白板 clusterTag 聚成 Section（旧链路没有该字段则 no-op）；
 * 2. 逐视图修复 config（edges 端点 / columns / viewport），摘掉不属于该形态的字段。
 *
 * 纯函数、幂等：normalizeV4 已经做过的步骤再跑一遍不会改变结果。
 */
function finalizeV5(
  views: WorkspaceView[],
  viewItems: ViewItem[],
): { views: WorkspaceView[]; viewItems: ViewItem[] } {
  const usedIds = new Set(viewItems.map((item) => item.id));
  const itemsByView = new Map<string, ViewItem[]>();
  for (const item of viewItems) {
    const bucket = itemsByView.get(item.viewId);
    if (bucket) bucket.push(item);
    else itemsByView.set(item.viewId, [item]);
  }

  const nextItems: ViewItem[] = [];
  for (const view of views) {
    const items = itemsByView.get(view.id) ?? [];
    nextItems.push(
      ...(view.viewType === 'board' ? migrateClusterTagsToSections(view, items, usedIds) : items),
    );
  }
  const nextViews = views.map((view) => repairEdges(view, nextItems));
  return { views: nextViews, viewItems: nextItems };
}

/** 把任意版本（v1 / v2 / v3 / v4）的库收敛成 schema v5；不修改入参。 */
export function normalizeDb(input: unknown): CrystalDb {
  const raw = rawShape(input);
  const usedCardIds = new Set<string>();

  const hasV4Shape =
    Array.isArray(raw.libraries) || Array.isArray(raw.views) || Array.isArray(raw.viewItems);
  const migrated = hasV4Shape ? normalizeV4(raw, usedCardIds) : migrateLegacyV3(raw, usedCardIds);

  // v5 收口：view.config（连线 / 列 / 视口）与白板 Section 都在这里最终定型
  const finalized = finalizeV5(migrated.views, migrated.viewItems);

  return recomputeTriage({
    schemaVersion: SCHEMA_VERSION,
    libraries: migrated.libraries,
    views: finalized.views,
    viewItems: finalized.viewItems,
    cards: migrated.cards,
    bindings: migrated.bindings,
    prefs: migrated.prefs,
  });
}

// ---------------------------------------------------------------------------
// 未来时间修复
// ---------------------------------------------------------------------------

/**
 * 把"记录时间晚于现在"的卡片压回过去。
 *
 * 什么时候会有未来时间：
 * - 演示种子用的是固定钟点（例如今天 21:14），在上午打开就会出现未来卡片；
 * - 设备时钟被往前调过、或从别处导入过时钟不对的备份。
 *
 * 为什么必须修：时间流按记录时间倒序，未来时间的卡片会永远压在顶部，
 * 用户刚记的那条反而沉到下面 —— "写完就找不到"比"时间严格有序"更糟。
 *
 * 修法：按原时间倒序，把它们依次压到 now-1min、now-2min…，先后关系不变；
 * 已经正常的卡片一个都不动。返回新对象（没得修时原样返回，方便调用方判断）。
 */
export function repairFutureCaptures(db: CrystalDb, now: Date = new Date()): CrystalDb {
  const nowMs = now.getTime();
  const future = db.cards.filter((card) => parseTimestamp(card.capturedDate).getTime() > nowMs);
  if (future.length === 0) return db;

  const ordered = [...future].sort((a, b) => (a.capturedDate < b.capturedDate ? 1 : -1));
  const repairedTimes = new Map<string, number>();
  ordered.forEach((card, index) => {
    repairedTimes.set(card.id, nowMs - (index + 1) * 60_000);
  });

  return {
    ...db,
    cards: db.cards.map((card) => {
      const stamp = repairedTimes.get(card.id);
      if (stamp === undefined) return card;
      return {
        ...card,
        capturedDate: toTimestamp(new Date(stamp)),
        // 创建 / 更新时间也不能在未来，否则"同分钟按写入先后"的排序依旧会颠倒
        createdAt: Math.min(card.createdAt, stamp),
        updatedAt: Math.min(card.updatedAt, stamp),
      };
    }),
  };
}