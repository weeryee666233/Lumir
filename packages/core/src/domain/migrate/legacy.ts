import type {
  AiPrefs,
  RichDoc,
  ViewType,
} from '../types';
import {
  orderSequence,
} from '../order';

// ---------------------------------------------------------------------------
// 旧结构（只在本文件出现）
// ---------------------------------------------------------------------------

export interface LegacyTextPayload {
  text?: string;
  md?: string;
  doc?: RichDoc;
}

export interface LegacyTablePayload {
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

export type RawCard = LegacyCardBase & {
  cardType?: unknown;
  payload?: unknown;
};

export interface LegacyMap {
  id?: unknown;
  title?: unknown;
  icon?: unknown;
  sortOrder?: unknown;
  createdAt?: unknown;
}

export interface LegacyHub {
  id?: unknown;
  mapId?: unknown;
  parentId?: unknown;
  title?: unknown;
  isCollapsed?: unknown;
  sortOrder?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LegacyRef {
  hubId?: unknown;
  cardId?: unknown;
  sortOrder?: unknown;
  displayMode?: unknown;
  addedAt?: unknown;
}

export interface RawBinding {
  interactiveCardId?: unknown;
  targetCardId?: unknown;
  targetBlockId?: unknown;
  permission?: unknown;
}

export interface RawDb {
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

export function normalizeAiPrefs(raw: unknown): AiPrefs {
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

export const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

export const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const KNOWN_VIEW_TYPES = new Set<ViewType>(['mindmap', 'board', 'kanban', 'pdf']);

export const KNOWN_WIDGETS = new Set([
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
export const SECTION_MIN_WIDTH = 160;

export const SECTION_MAX_WIDTH = 2400;

export const SECTION_MIN_HEIGHT = 80;

export const SECTION_MAX_HEIGHT = 2000;

/** Section 坐标缺省值 / 迁移旧 clusterTag 时允许的最小坐标（别把分区顶出画布）。 */
export const SECTION_DEFAULT_POS = 24;

export const SECTION_MIN_POS = 12;

/** 旧 clusterTag 聚成 Section 时假设的卡片尺寸（与白板 248 宽渲染口径一致）。 */
export const ASSUMED_BOARD_CARD_WIDTH = 248;

export const ASSUMED_BOARD_CARD_HEIGHT = 148;

/** 旧 clusterTag 聚成 Section 时右下角额外留白（左上复用 SECTION_PADDING）。 */
export const SECTION_CONTENT_PADDING = 24;

/** 视口缩放边界：太小看不清内容，太大一张卡占满屏。 */
export const VIEWPORT_MIN_ZOOM = 0.2;

export const VIEWPORT_MAX_ZOOM = 3;

export const KNOWN_ANCHORS: ReadonlySet<string> = new Set(['top', 'right', 'bottom', 'left']);

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function asTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function nextId(prefix: string, used: Set<string>): string {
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
export function sortLegacy<T extends { sortOrder?: unknown }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const keyA = typeof a.sortOrder === 'string' ? a.sortOrder : '';
    const keyB = typeof b.sortOrder === 'string' ? b.sortOrder : '';
    if (keyA === keyB) return 0;
    return keyA < keyB ? -1 : 1;
  });
}

/** 把一组乱序 / 重复 / 非法的 sortOrder 重排成合法且递增的序列（保住相对顺序）。 */
export function repairOrders<T extends { sortOrder: string }>(items: T[]): T[] {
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

export function rawShape(input: unknown): RawDb {
  return asRecord(input) as RawDb;
}
