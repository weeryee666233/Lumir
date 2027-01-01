/**
 * 领域文献探索引擎（Research Atlas · Connected Papers × Knowledge Atlas）。
 *
 * 纯领域与聚合引擎（零 React / Tauri / Capacitor / DOM 依赖）：
 * 1. 多源检索：优先学术文献源（OpenAlex / arXiv / Semantic Scholar，免费免 Key 可用），
 *    同时支持通用网页与百科源（Wikipedia / DuckDuckGo / Tavily / Brave / Serper / 博查 / SearXNG）；
 * 2. Connected Papers 种子文献扩散：输入 DOI / arXiv ID / OpenAlex ID 或选中任意论文，
 *    自动抓取其「奠基前作 Prior Works + 衍生新作 Derivative Works + 共引相似文献」；
 * 3. 临时预览知识地图：将外部检索结果构造成内存临时 CrystalDb，直接复用 `buildKnowledgeAtlas`
 *    完成 MDS 流形投影、大洲/子区域聚落、等高线地形与发表年份时序着色，绝不污染用户主库；
 * 4. 按需入库：支持单篇收藏、批量导入或整图保存为新主库，自动保留文献元数据属性与 `[[双链]]` 引用脉络。
 */

import { callProviderChat, isRemoteAiConfigured } from '../../ai/providers';
import {
  buildKnowledgeAtlas,
  type AtlasLayoutMode,
  type KnowledgeAtlasData,
} from '../knowledge-atlas/knowledgeAtlas';
import { createLibrary, emptyDb, makeRichNoteCard } from '../../domain/ops';
import {
  cardLabel,
  isNoteCard,
  type AiPrefs,
  type CardPropertyValue,
  type CrystalDb,
} from '../../domain/types';

// ---------------------------------------------------------------------------
// 公开类型
// ---------------------------------------------------------------------------

export type ResearchMode = 'academic' | 'hybrid' | 'web';

export type ResearchProviderId =
  | 'auto'
  | 'openalex'
  | 'arxiv'
  | 'semantic_scholar'
  | 'wikipedia'
  | 'duckduckgo'
  | 'tavily'
  | 'brave'
  | 'serper'
  | 'bocha'
  | 'searxng';

export type ConcreteResearchProviderId = Exclude<ResearchProviderId, 'auto'>;

export type ResearchItemRole = 'seed' | 'prior' | 'derivative' | 'related' | 'web';

export interface ResearchItem {
  id: string;
  kind: 'paper' | 'web';
  title: string;
  authors: string[];
  year: number | null;
  venue?: string;
  citationCount: number;
  abstract: string;
  url: string;
  pdfUrl?: string;
  doi?: string;
  arxivId?: string;
  openAlexId?: string;
  semanticScholarId?: string;
  sourceProvider: ConcreteResearchProviderId;
  concepts: string[];
  /** 规范化的外部引用 ID 列表（用于构建引用边与文献耦合相似度） */
  referencedIds: string[];
  role: ResearchItemRole;
  isSeed?: boolean;
}

export interface ResearchSession {
  id: string;
  query: string;
  mode: ResearchMode;
  provider: ResearchProviderId;
  seedItemId?: string;
  items: ResearchItem[];
  providersUsed: string[];
  warnings: string[];
  fetchedAt: number;
}

export interface ResearchProviderConfig {
  semanticScholarApiKey?: string;
  tavilyApiKey?: string;
  braveApiKey?: string;
  serperApiKey?: string;
  bochaApiKey?: string;
  searxngBaseUrl?: string;
  openalexEmail?: string;
}

export interface ResearchHttpRequest {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface ResearchHttpResponse {
  status: number;
  finalUrl?: string;
  contentType?: string;
  body: string;
}

export type ResearchHttpTransport = (req: ResearchHttpRequest) => Promise<ResearchHttpResponse>;

export interface ResearchSearchOptions {
  query: string;
  mode?: ResearchMode;
  provider?: ResearchProviderId;
  limit?: number;
  config?: ResearchProviderConfig;
  transport?: ResearchHttpTransport;
}

export interface ResearchCitationEdge {
  source: string;
  target: string;
  kind: 'citation' | 'coupling';
  weight: number;
}

export interface ResearchPreviewAtlas {
  atlas: KnowledgeAtlasData;
  itemById: Record<string, ResearchItem>;
  citationEdges: ResearchCitationEdge[];
  stats: {
    total: number;
    papers: number;
    web: number;
    minYear: number | null;
    maxYear: number | null;
    totalCitations: number;
    continents: number;
  };
}

export interface ResearchCardDraft {
  title: string;
  markdown: string;
  icon: string;
  properties: Record<string, CardPropertyValue>;
}

export interface ResearchSeedIdentifier {
  kind: 'doi' | 'arxiv' | 'openalex';
  value: string;
}

// ---------------------------------------------------------------------------
// 本地配置存取（严格设备本地，绝不写入 CrystalDb 或跨端同步）
// ---------------------------------------------------------------------------

export const RESEARCH_CONFIG_STORAGE_KEY = 'lumir_research_atlas_config_v1';

export function loadResearchConfig(storage?: Storage): ResearchProviderConfig {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return {};
  try {
    const raw = store.getItem(RESEARCH_CONFIG_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const pick = (k: keyof ResearchProviderConfig): string | undefined => {
      const v = parsed[k];
      return typeof v === 'string' && v.trim() ? v.trim() : undefined;
    };
    return {
      semanticScholarApiKey: pick('semanticScholarApiKey'),
      tavilyApiKey: pick('tavilyApiKey'),
      braveApiKey: pick('braveApiKey'),
      serperApiKey: pick('serperApiKey'),
      bochaApiKey: pick('bochaApiKey'),
      searxngBaseUrl: pick('searxngBaseUrl'),
      openalexEmail: pick('openalexEmail'),
    };
  } catch {
    return {};
  }
}

export function saveResearchConfig(config: ResearchProviderConfig, storage?: Storage): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return;
  try {
    const clean: ResearchProviderConfig = {};
    for (const [k, v] of Object.entries(config) as Array<[keyof ResearchProviderConfig, string | undefined]>) {
      if (typeof v === 'string' && v.trim()) {
        clean[k] = v.trim();
      }
    }
    store.setItem(RESEARCH_CONFIG_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* ignore storage quota errors */
  }
}

// ---------------------------------------------------------------------------
// 基础工具函数
// ---------------------------------------------------------------------------

function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function cleanText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function stripHtmlTags(raw: string): string {
  return cleanText(decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' ')));
}

function sanitizeTagSegment(raw: string): string {
  return raw
    .trim()
    .replace(/[\s/\\]+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

export function normalizeDoi(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim()
    .toLowerCase();
  return /^10\.\d{4,9}\/\S+/.test(cleaned) ? cleaned : undefined;
}

export function normalizeArxivId(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const fromUrl = trimmed.match(/arxiv\.org\/(?:abs|pdf)\/([a-z-]+\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i);
  if (fromUrl?.[1]) return fromUrl[1].toLowerCase();
  const fromPrefix = trimmed.match(/^(?:arxiv:\s*)?(\d{4}\.\d{4,5})(?:v\d+)?$/i);
  if (fromPrefix?.[1]) return fromPrefix[1].toLowerCase();
  return undefined;
}

export function normalizeOpenAlexId(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const m = raw.trim().match(/(?:https?:\/\/openalex\.org\/)?(W\d{4,})/i);
  return m?.[1] ? m[1].toUpperCase() : undefined;
}

/** 检测用户输入是否为单篇论文标识（DOI / arXiv ID / OpenAlex ID），用于直接触发 Connected Papers 种子展开。 */
export function detectSeedIdentifier(rawQuery: string): ResearchSeedIdentifier | null {
  const q = rawQuery.trim();
  if (!q) return null;
  const doi = normalizeDoi(q);
  if (doi) return { kind: 'doi', value: doi };
  const arxiv = normalizeArxivId(q);
  if (arxiv) return { kind: 'arxiv', value: arxiv };
  const oa = normalizeOpenAlexId(q);
  if (oa && /^(?:https?:\/\/openalex\.org\/)?W\d{4,}$/i.test(q)) {
    return { kind: 'openalex', value: oa };
  }
  return null;
}

export function reconstructOpenAlexAbstract(
  invertedIndex: Record<string, number[]> | null | undefined,
): string {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && Number.isFinite(pos) && pos >= 0) {
        pairs.push([pos, word]);
      }
    }
  }
  if (pairs.length === 0) return '';
  pairs.sort((a, b) => a[0] - b[0]);
  return cleanText(pairs.map((p) => p[1]).join(' '));
}

function normalizeUrlForDedupe(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '');
    return `${u.hostname.toLowerCase()}${pathname}${u.search}`.toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

function normalizeTitleForDedupe(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

export function defaultBrowserTransport(req: ResearchHttpRequest): Promise<ResearchHttpResponse> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && req.timeoutMs
      ? setTimeout(() => controller.abort(), req.timeoutMs)
      : null;

  return fetch(req.url, {
    method: req.method ?? 'GET',
    headers: req.headers,
    body: req.body,
    signal: controller?.signal,
  })
    .then(async (resp) => {
      const text = await resp.text();
      return {
        status: resp.status,
        finalUrl: resp.url || req.url,
        contentType: resp.headers.get('content-type') ?? '',
        body: text,
      };
    })
    .finally(() => {
      if (timer) clearTimeout(timer);
    });
}

// ---------------------------------------------------------------------------
// 1. OpenAlex 学术文献提供方（免费、免 Key、带引用网络与开放 PDF）
// ---------------------------------------------------------------------------

interface OpenAlexWorkRaw {
  id?: string;
  doi?: string;
  title?: string;
  display_name?: string;
  publication_year?: number;
  cited_by_count?: number;
  abstract_inverted_index?: Record<string, number[]> | null;
  referenced_works?: string[];
  related_works?: string[];
  ids?: {
    openalex?: string;
    doi?: string;
  };
  authorships?: Array<{
    author?: { display_name?: string };
  }>;
  primary_location?: {
    landing_page_url?: string;
    pdf_url?: string;
    source?: { display_name?: string };
  };
  best_oa_location?: {
    landing_page_url?: string;
    pdf_url?: string;
  };
  open_access?: {
    oa_url?: string;
  };
  topics?: Array<{ display_name?: string }>;
  concepts?: Array<{ display_name?: string; score?: number }>;
}

const OPENALEX_SELECT_FIELDS =
  'id,doi,title,display_name,publication_year,cited_by_count,abstract_inverted_index,referenced_works,related_works,ids,authorships,primary_location,best_oa_location,open_access,topics,concepts';

function parseOpenAlexWork(raw: OpenAlexWorkRaw, role: ResearchItemRole = 'related'): ResearchItem | null {
  const title = cleanText(raw.display_name || raw.title || '');
  if (!title) return null;

  const openAlexId = normalizeOpenAlexId(raw.id || raw.ids?.openalex);
  const doi = normalizeDoi(raw.doi || raw.ids?.doi);
  const landingUrl =
    raw.primary_location?.landing_page_url ||
    raw.best_oa_location?.landing_page_url ||
    raw.open_access?.oa_url ||
    (doi ? `https://doi.org/${doi}` : undefined) ||
    (openAlexId ? `https://openalex.org/${openAlexId}` : '');

  const arxivId =
    normalizeArxivId(landingUrl) ||
    normalizeArxivId(raw.best_oa_location?.pdf_url) ||
    normalizeArxivId(raw.primary_location?.pdf_url);

  const pdfUrl =
    raw.best_oa_location?.pdf_url ||
    raw.primary_location?.pdf_url ||
    (raw.open_access?.oa_url?.endsWith('.pdf') ? raw.open_access.oa_url : undefined) ||
    (arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : undefined);

  const authors = (raw.authorships ?? [])
    .map((a) => cleanText(a.author?.display_name ?? ''))
    .filter(Boolean)
    .slice(0, 6);

  const conceptsRaw = [
    ...(raw.topics ?? []).map((t) => cleanText(t.display_name ?? '')),
    ...(raw.concepts ?? [])
      .filter((c) => (c.score ?? 1) >= 0.3)
      .map((c) => cleanText(c.display_name ?? '')),
  ].filter(Boolean);
  const concepts = Array.from(new Set(conceptsRaw)).slice(0, 6);

  const referencedIds = (raw.referenced_works ?? [])
    .map((r) => normalizeOpenAlexId(r))
    .filter((id): id is string => Boolean(id));

  const abstract = reconstructOpenAlexAbstract(raw.abstract_inverted_index);
  const stableKey = openAlexId || doi || arxivId || landingUrl || title;

  return {
    id: `res_oa_${hashString(stableKey)}`,
    kind: 'paper',
    title,
    authors,
    year: typeof raw.publication_year === 'number' && raw.publication_year > 1800 ? raw.publication_year : null,
    venue: cleanText(raw.primary_location?.source?.display_name ?? '') || undefined,
    citationCount: typeof raw.cited_by_count === 'number' && raw.cited_by_count >= 0 ? raw.cited_by_count : 0,
    abstract,
    url: landingUrl || `https://openalex.org/${openAlexId ?? ''}`,
    pdfUrl,
    doi,
    arxivId,
    openAlexId,
    sourceProvider: 'openalex',
    concepts,
    referencedIds,
    role,
    isSeed: role === 'seed',
  };
}

function buildOpenAlexParams(base: Record<string, string>, config?: ResearchProviderConfig): string {
  const params = new URLSearchParams(base);
  params.set('select', OPENALEX_SELECT_FIELDS);
  if (config?.openalexEmail?.trim()) {
    params.set('mailto', config.openalexEmail.trim());
  }
  return params.toString();
}

export async function searchOpenAlex(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  config?: ResearchProviderConfig,
): Promise<ResearchItem[]> {
  const qs = buildOpenAlexParams(
    {
      search: query,
      'per-page': String(Math.max(5, Math.min(50, limit))),
      sort: 'relevance_score:desc',
    },
    config,
  );
  const resp = await transport({
    url: `https://api.openalex.org/works?${qs}`,
    method: 'GET',
    headers: { Accept: 'application/json' },
    timeoutMs: 15_000,
  });
  if (resp.status >= 400) {
    throw new Error(`OpenAlex HTTP ${resp.status}`);
  }
  const json = JSON.parse(resp.body) as { results?: OpenAlexWorkRaw[] };
  return (json.results ?? [])
    .map((w) => parseOpenAlexWork(w, 'related'))
    .filter((item): item is ResearchItem => Boolean(item));
}

async function resolveOpenAlexSeedWork(
  seed: ResearchSeedIdentifier | { title: string; openAlexId?: string; doi?: string; arxivId?: string },
  transport: ResearchHttpTransport,
  config?: ResearchProviderConfig,
): Promise<OpenAlexWorkRaw | null> {
  const mailto = config?.openalexEmail?.trim() ? `&mailto=${encodeURIComponent(config.openalexEmail.trim())}` : '';
  const select = `select=${encodeURIComponent(OPENALEX_SELECT_FIELDS)}${mailto}`;

  const tryFetchSingle = async (path: string): Promise<OpenAlexWorkRaw | null> => {
    try {
      const resp = await transport({
        url: `https://api.openalex.org/works/${path}?${select}`,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs: 15_000,
      });
      if (resp.status >= 400) return null;
      return JSON.parse(resp.body) as OpenAlexWorkRaw;
    } catch {
      return null;
    }
  };

  if ('kind' in seed) {
    if (seed.kind === 'openalex') {
      return tryFetchSingle(seed.value);
    }
    if (seed.kind === 'doi') {
      return tryFetchSingle(`https://doi.org/${encodeURIComponent(seed.value)}`);
    }
    if (seed.kind === 'arxiv') {
      const byDoi = await tryFetchSingle(`https://doi.org/${encodeURIComponent(`10.48550/arxiv.${seed.value}`)}`);
      if (byDoi) return byDoi;
      const qs = buildOpenAlexParams({ search: seed.value, 'per-page': '3' }, config);
      const resp = await transport({
        url: `https://api.openalex.org/works?${qs}`,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs: 15_000,
      });
      if (resp.status < 400) {
        const json = JSON.parse(resp.body) as { results?: OpenAlexWorkRaw[] };
        return json.results?.[0] ?? null;
      }
      return null;
    }
  } else {
    if (seed.openAlexId) {
      const exact = await tryFetchSingle(seed.openAlexId);
      if (exact) return exact;
    }
    if (seed.doi) {
      const exact = await tryFetchSingle(`https://doi.org/${encodeURIComponent(seed.doi)}`);
      if (exact) return exact;
    }
    if (seed.arxivId) {
      const exact = await tryFetchSingle(`https://doi.org/${encodeURIComponent(`10.48550/arxiv.${seed.arxivId}`)}`);
      if (exact) return exact;
    }
    if (seed.title) {
      const qs = buildOpenAlexParams({ search: seed.title, 'per-page': '3' }, config);
      const resp = await transport({
        url: `https://api.openalex.org/works?${qs}`,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs: 15_000,
      });
      if (resp.status < 400) {
        const json = JSON.parse(resp.body) as { results?: OpenAlexWorkRaw[] };
        return json.results?.[0] ?? null;
      }
    }
  }
  return null;
}

/**
 * Connected Papers 风格种子文献展开：
 * 围绕一篇核心论文并行拉取 Prior Works（参考文献）、Derivative Works（高引后续文献）与相关研究。
 */
export async function expandOpenAlexSeed(
  seedInput: ResearchSeedIdentifier | ResearchItem,
  limit: number,
  transport: ResearchHttpTransport,
  config?: ResearchProviderConfig,
): Promise<{ seed: ResearchItem; items: ResearchItem[]; warnings: string[] }> {
  const warnings: string[] = [];
  const rawSeed = await resolveOpenAlexSeedWork(
    'kind' in seedInput && (seedInput.kind === 'doi' || seedInput.kind === 'arxiv' || seedInput.kind === 'openalex')
      ? seedInput
      : {
          title: (seedInput as ResearchItem).title,
          openAlexId: (seedInput as ResearchItem).openAlexId,
          doi: (seedInput as ResearchItem).doi,
          arxivId: (seedInput as ResearchItem).arxivId,
        },
    transport,
    config,
  );

  if (!rawSeed) {
    throw new Error('未在 OpenAlex 中定位到该种子文献，可尝试改用标题关键词检索');
  }

  const seedItem = parseOpenAlexWork(rawSeed, 'seed');
  if (!seedItem || !seedItem.openAlexId) {
    throw new Error('种子文献元数据不完整');
  }

  const priorCap = Math.max(4, Math.floor((limit - 1) * 0.42));
  const derivCap = Math.max(4, Math.floor((limit - 1) * 0.42));
  const relatedCap = Math.max(3, limit - 1 - priorCap - derivCap);

  const refIds = (rawSeed.referenced_works ?? [])
    .map((r) => normalizeOpenAlexId(r))
    .filter((id): id is string => Boolean(id))
    .slice(0, 35);
  const relatedIds = (rawSeed.related_works ?? [])
    .map((r) => normalizeOpenAlexId(r))
    .filter((id): id is string => Boolean(id))
    .slice(0, 20);

  const fetchBatchByIds = async (
    ids: string[],
    cap: number,
    role: ResearchItemRole,
  ): Promise<ResearchItem[]> => {
    if (ids.length === 0) return [];
    const qs = buildOpenAlexParams(
      {
        filter: `ids.openalex:${ids.join('|')}`,
        'per-page': String(Math.min(50, Math.max(cap, ids.length))),
        sort: 'cited_by_count:desc',
      },
      config,
    );
    const resp = await transport({
      url: `https://api.openalex.org/works?${qs}`,
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeoutMs: 15_000,
    });
    if (resp.status >= 400) return [];
    const json = JSON.parse(resp.body) as { results?: OpenAlexWorkRaw[] };
    return (json.results ?? [])
      .map((w) => parseOpenAlexWork(w, role))
      .filter((item): item is ResearchItem => Boolean(item))
      .slice(0, cap);
  };

  const fetchCiting = async (): Promise<ResearchItem[]> => {
    const qs = buildOpenAlexParams(
      {
        filter: `cites:${seedItem.openAlexId}`,
        'per-page': String(Math.min(40, derivCap + 4)),
        sort: 'cited_by_count:desc',
      },
      config,
    );
    const resp = await transport({
      url: `https://api.openalex.org/works?${qs}`,
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeoutMs: 15_000,
    });
    if (resp.status >= 400) return [];
    const json = JSON.parse(resp.body) as { results?: OpenAlexWorkRaw[] };
    return (json.results ?? [])
      .map((w) => parseOpenAlexWork(w, 'derivative'))
      .filter((item): item is ResearchItem => Boolean(item))
      .slice(0, derivCap);
  };

  const [priors, derivatives, related] = await Promise.all([
    fetchBatchByIds(refIds, priorCap, 'prior').catch(() => {
      warnings.push('部分参考文献拉取超时');
      return [] as ResearchItem[];
    }),
    fetchCiting().catch(() => {
      warnings.push('部分后续被引文献拉取超时');
      return [] as ResearchItem[];
    }),
    fetchBatchByIds(relatedIds, relatedCap, 'related').catch(() => [] as ResearchItem[]),
  ]);

  let combined = dedupeResearchItems([seedItem, ...priors, ...derivatives, ...related]).slice(0, limit);
  if (combined.length < Math.min(8, limit)) {
    try {
      const extra = await searchOpenAlex(seedItem.title, limit - combined.length + 4, transport, config);
      combined = dedupeResearchItems([...combined, ...extra]).slice(0, limit);
    } catch {
      /* ignore */
    }
  }

  return { seed: seedItem, items: combined, warnings };
}

// ---------------------------------------------------------------------------
// 2. arXiv Atom XML 检索（免费、免 Key、零 DOM 依赖）
// ---------------------------------------------------------------------------

function extractXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m?.[1] ? cleanText(decodeHtmlEntities(m[1])) : '';
}

export function parseArxivAtomFeed(xml: string): ResearchItem[] {
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  const out: ResearchItem[] = [];
  for (const entry of entries) {
    const rawId = extractXmlTag(entry, 'id');
    const title = extractXmlTag(entry, 'title');
    if (!title) continue;
    const abstract = extractXmlTag(entry, 'summary');
    const published = extractXmlTag(entry, 'published');
    const yearMatch = published.match(/^(\d{4})/);
    const year = yearMatch ? Number(yearMatch[1]) : null;

    const authors: string[] = [];
    const authorRegex = /<author\b[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
    let am: RegExpExecArray | null;
    while ((am = authorRegex.exec(entry)) !== null && authors.length < 6) {
      const name = cleanText(decodeHtmlEntities(am[1]));
      if (name) authors.push(name);
    }

    const concepts: string[] = [];
    const catRegex = /<category\b[^>]*term=["']([^"']+)["']/gi;
    let cm: RegExpExecArray | null;
    while ((cm = catRegex.exec(entry)) !== null && concepts.length < 5) {
      const cat = cleanText(cm[1]);
      if (cat && !concepts.includes(cat)) concepts.push(cat);
    }

    const arxivId = normalizeArxivId(rawId);
    const url = arxivId ? `https://arxiv.org/abs/${arxivId}` : rawId;
    const pdfUrl = arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : undefined;
    const doiMatch = entry.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/i);
    const doi = normalizeDoi(doiMatch?.[1]);

    out.push({
      id: `res_ax_${hashString(arxivId || rawId || title)}`,
      kind: 'paper',
      title,
      authors,
      year,
      venue: concepts[0] ? `arXiv · ${concepts[0]}` : 'arXiv',
      citationCount: 0,
      abstract,
      url,
      pdfUrl,
      doi,
      arxivId,
      sourceProvider: 'arxiv',
      concepts,
      referencedIds: [],
      role: 'related',
    });
  }
  return out;
}

export async function searchArxiv(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
): Promise<ResearchItem[]> {
  const maxResults = Math.max(4, Math.min(30, limit));
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${maxResults}&sortBy=relevance&sortOrder=descending`;
  const resp = await transport({
    url,
    method: 'GET',
    headers: { Accept: 'application/atom+xml, application/xml, text/xml' },
    timeoutMs: 15_000,
  });
  if (resp.status >= 400) {
    throw new Error(`arXiv HTTP ${resp.status}`);
  }
  return parseArxivAtomFeed(resp.body);
}

// ---------------------------------------------------------------------------
// 3. Semantic Scholar Graph API（免费 / 可选 Key）
// ---------------------------------------------------------------------------

interface S2PaperRaw {
  paperId?: string;
  title?: string;
  abstract?: string | null;
  year?: number | null;
  citationCount?: number | null;
  venue?: string | null;
  url?: string | null;
  tldr?: { text?: string } | null;
  openAccessPdf?: { url?: string } | null;
  externalIds?: { DOI?: string; ArXiv?: string } | null;
  authors?: Array<{ name?: string }>;
  fieldsOfStudy?: string[] | null;
}

export async function searchSemanticScholar(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  config?: ResearchProviderConfig,
): Promise<ResearchItem[]> {
  const fields = 'paperId,title,abstract,year,citationCount,venue,url,tldr,openAccessPdf,externalIds,authors,fieldsOfStudy';
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${Math.max(5, Math.min(40, limit))}&fields=${fields}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (config?.semanticScholarApiKey) {
    headers['x-api-key'] = config.semanticScholarApiKey;
  }
  const resp = await transport({ url, method: 'GET', headers, timeoutMs: 15_000 });
  if (resp.status >= 400) {
    throw new Error(`Semantic Scholar HTTP ${resp.status}`);
  }
  const json = JSON.parse(resp.body) as { data?: S2PaperRaw[] };
  return (json.data ?? [])
    .filter((p) => Boolean(p.title?.trim()))
    .map((p): ResearchItem => {
      const doi = normalizeDoi(p.externalIds?.DOI);
      const arxivId = normalizeArxivId(p.externalIds?.ArXiv);
      const abstract = cleanText(p.abstract || p.tldr?.text || '');
      const urlResolved =
        p.url ||
        (doi ? `https://doi.org/${doi}` : undefined) ||
        (arxivId ? `https://arxiv.org/abs/${arxivId}` : `https://www.semanticscholar.org/paper/${p.paperId ?? ''}`);
      return {
        id: `res_s2_${hashString(p.paperId || doi || arxivId || p.title || '')}`,
        kind: 'paper',
        title: cleanText(p.title ?? ''),
        authors: (p.authors ?? []).map((a) => cleanText(a.name ?? '')).filter(Boolean).slice(0, 6),
        year: typeof p.year === 'number' && p.year > 1800 ? p.year : null,
        venue: cleanText(p.venue ?? '') || undefined,
        citationCount: typeof p.citationCount === 'number' ? p.citationCount : 0,
        abstract,
        url: urlResolved,
        pdfUrl: p.openAccessPdf?.url || (arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : undefined),
        doi,
        arxivId,
        semanticScholarId: p.paperId,
        sourceProvider: 'semantic_scholar',
        concepts: (p.fieldsOfStudy ?? []).filter(Boolean).slice(0, 5),
        referencedIds: [],
        role: 'related',
      };
    });
}

// ---------------------------------------------------------------------------
// 4. Wikipedia / DuckDuckGo / Tavily / Brave / Serper / 博查 / SearXNG 通用源
// ---------------------------------------------------------------------------

export async function searchWikipedia(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
): Promise<ResearchItem[]> {
  const hasCjk = /[\u4e00-\u9fff]/.test(query);
  const host = hasCjk ? 'zh.wikipedia.org' : 'en.wikipedia.org';
  const qs = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: String(Math.max(4, Math.min(20, limit))),
    prop: 'extracts|info',
    exintro: '1',
    explaintext: '1',
    exsentences: '4',
    inprop: 'url',
    format: 'json',
    origin: '*',
  });
  const resp = await transport({
    url: `https://${host}/w/api.php?${qs.toString()}`,
    method: 'GET',
    headers: { Accept: 'application/json' },
    timeoutMs: 12_000,
  });
  if (resp.status >= 400) {
    throw new Error(`Wikipedia HTTP ${resp.status}`);
  }
  const json = JSON.parse(resp.body) as {
    query?: {
      pages?: Record<string, { pageid?: number; title?: string; extract?: string; fullurl?: string; touched?: string }>;
    };
  };
  const pages = Object.values(json.query?.pages ?? {});
  return pages
    .filter((p) => Boolean(p.title?.trim()))
    .map((p): ResearchItem => {
      const yearMatch = p.touched?.match(/^(\d{4})/);
      const url = p.fullurl || `https://${host}/wiki/${encodeURIComponent(p.title ?? '')}`;
      return {
        id: `res_wk_${hashString(`${host}:${p.pageid ?? p.title}`)}`,
        kind: 'web',
        title: cleanText(p.title ?? ''),
        authors: [],
        year: yearMatch ? Number(yearMatch[1]) : null,
        venue: hasCjk ? '维基百科' : 'Wikipedia',
        citationCount: 0,
        abstract: cleanText(p.extract ?? ''),
        url,
        sourceProvider: 'wikipedia',
        concepts: [hasCjk ? '百科综述' : 'Encyclopedia'],
        referencedIds: [],
        role: 'web',
      };
    });
}

export function parseDuckDuckGoHtml(html: string, limit: number): ResearchItem[] {
  const out: ResearchItem[] = [];
  const blocks = html.split(/<div[^>]+class=["'][^"']*result(?:\s+results_links)?[^"']*["'][^>]*>/i).slice(1);
  for (const block of blocks) {
    if (out.length >= limit) break;
    const linkMatch = block.match(/<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    let href = decodeHtmlEntities(linkMatch[1]).trim();
    const uddg = href.match(/[?&]uddg=([^&]+)/i);
    if (uddg?.[1]) {
      try {
        href = decodeURIComponent(uddg[1]);
      } catch {
        /* keep original */
      }
    }
    if (href.startsWith('//')) href = `https:${href}`;
    if (!/^https?:\/\//i.test(href)) continue;

    const title = stripHtmlTags(linkMatch[2]);
    if (!title) continue;

    const snippetMatch = block.match(/<(?:a|div|span)[^>]+class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
    const abstract = snippetMatch ? stripHtmlTags(snippetMatch[1]) : '';
    let host = '';
    try {
      host = new URL(href).hostname.replace(/^www\./, '');
    } catch {
      host = 'Web';
    }
    const yearMatch = `${title} ${abstract}`.match(/\b(20\d{2}|199\d)\b/);

    out.push({
      id: `res_ddg_${hashString(href)}`,
      kind: 'web',
      title,
      authors: [],
      year: yearMatch ? Number(yearMatch[1]) : null,
      venue: host,
      citationCount: 0,
      abstract,
      url: href,
      sourceProvider: 'duckduckgo',
      concepts: host ? [host] : [],
      referencedIds: [],
      role: 'web',
    });
  }
  return out;
}

export async function searchDuckDuckGo(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
): Promise<ResearchItem[]> {
  const resp = await transport({
    url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    method: 'GET',
    headers: { Accept: 'text/html' },
    timeoutMs: 12_000,
  });
  if (resp.status >= 400) {
    throw new Error(`DuckDuckGo HTTP ${resp.status}`);
  }
  return parseDuckDuckGoHtml(resp.body, limit);
}

export async function searchTavily(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  apiKey: string,
): Promise<ResearchItem[]> {
  const resp = await transport({
    url: 'https://api.tavily.com/search',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: Math.max(5, Math.min(20, limit)),
      search_depth: 'basic',
      include_answer: false,
    }),
    timeoutMs: 15_000,
  });
  if (resp.status >= 400) throw new Error(`Tavily HTTP ${resp.status}`);
  const json = JSON.parse(resp.body) as {
    results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
  };
  return (json.results ?? [])
    .filter((r) => Boolean(r.title && r.url))
    .map((r): ResearchItem => {
      let host = 'Web';
      try {
        host = new URL(r.url!).hostname.replace(/^www\./, '');
      } catch {
        /* ignore */
      }
      const ym = r.published_date?.match(/(\d{4})/);
      return {
        id: `res_tv_${hashString(r.url!)}`,
        kind: 'web',
        title: cleanText(r.title!),
        authors: [],
        year: ym ? Number(ym[1]) : null,
        venue: host,
        citationCount: 0,
        abstract: cleanText(r.content ?? ''),
        url: r.url!,
        sourceProvider: 'tavily',
        concepts: [host],
        referencedIds: [],
        role: 'web',
      };
    });
}

export async function searchBrave(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  apiKey: string,
): Promise<ResearchItem[]> {
  const resp = await transport({
    url: `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.max(5, Math.min(20, limit))}`,
    method: 'GET',
    headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
    timeoutMs: 15_000,
  });
  if (resp.status >= 400) throw new Error(`Brave Search HTTP ${resp.status}`);
  const json = JSON.parse(resp.body) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
  };
  return (json.web?.results ?? [])
    .filter((r) => Boolean(r.title && r.url))
    .map((r): ResearchItem => {
      let host = 'Web';
      try {
        host = new URL(r.url!).hostname.replace(/^www\./, '');
      } catch {
        /* ignore */
      }
      const ym = r.age?.match(/(\d{4})/);
      return {
        id: `res_br_${hashString(r.url!)}`,
        kind: 'web',
        title: cleanText(r.title!),
        authors: [],
        year: ym ? Number(ym[1]) : null,
        venue: host,
        citationCount: 0,
        abstract: stripHtmlTags(r.description ?? ''),
        url: r.url!,
        sourceProvider: 'brave',
        concepts: [host],
        referencedIds: [],
        role: 'web',
      };
    });
}

export async function searchSerper(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  apiKey: string,
): Promise<ResearchItem[]> {
  const resp = await transport({
    url: 'https://google.serper.dev/search',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({ q: query, num: Math.max(5, Math.min(20, limit)) }),
    timeoutMs: 15_000,
  });
  if (resp.status >= 400) throw new Error(`Serper HTTP ${resp.status}`);
  const json = JSON.parse(resp.body) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string; date?: string }>;
  };
  return (json.organic ?? [])
    .filter((r) => Boolean(r.title && r.link))
    .map((r): ResearchItem => {
      let host = 'Web';
      try {
        host = new URL(r.link!).hostname.replace(/^www\./, '');
      } catch {
        /* ignore */
      }
      const ym = r.date?.match(/(\d{4})/);
      return {
        id: `res_sp_${hashString(r.link!)}`,
        kind: 'web',
        title: cleanText(r.title!),
        authors: [],
        year: ym ? Number(ym[1]) : null,
        venue: host,
        citationCount: 0,
        abstract: cleanText(r.snippet ?? ''),
        url: r.link!,
        sourceProvider: 'serper',
        concepts: [host],
        referencedIds: [],
        role: 'web',
      };
    });
}

export async function searchBocha(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  apiKey: string,
): Promise<ResearchItem[]> {
  const resp = await transport({
    url: 'https://api.bochaai.com/v1/web-search',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      summary: true,
      count: Math.max(5, Math.min(20, limit)),
    }),
    timeoutMs: 15_000,
  });
  if (resp.status >= 400) throw new Error(`博查 HTTP ${resp.status}`);
  const json = JSON.parse(resp.body) as {
    data?: {
      webPages?: {
        value?: Array<{
          name?: string;
          url?: string;
          snippet?: string;
          summary?: string;
          siteName?: string;
          datePublished?: string;
        }>;
      };
    };
  };
  return (json.data?.webPages?.value ?? [])
    .filter((r) => Boolean(r.name && r.url))
    .map((r): ResearchItem => {
      const ym = r.datePublished?.match(/(\d{4})/);
      return {
        id: `res_bc_${hashString(r.url!)}`,
        kind: 'web',
        title: cleanText(r.name!),
        authors: [],
        year: ym ? Number(ym[1]) : null,
        venue: cleanText(r.siteName ?? '') || '博查',
        citationCount: 0,
        abstract: cleanText(r.summary || r.snippet || ''),
        url: r.url!,
        sourceProvider: 'bocha',
        concepts: r.siteName ? [cleanText(r.siteName)] : [],
        referencedIds: [],
        role: 'web',
      };
    });
}

export async function searchSearxng(
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  baseUrl: string,
): Promise<ResearchItem[]> {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const resp = await transport({
    url: `${normalizedBase}/search?q=${encodeURIComponent(query)}&format=json`,
    method: 'GET',
    headers: { Accept: 'application/json' },
    timeoutMs: 15_000,
  });
  if (resp.status >= 400) throw new Error(`SearXNG HTTP ${resp.status}`);
  const json = JSON.parse(resp.body) as {
    results?: Array<{ title?: string; url?: string; content?: string; publishedDate?: string; engine?: string }>;
  };
  return (json.results ?? [])
    .filter((r) => Boolean(r.title && r.url))
    .slice(0, limit)
    .map((r): ResearchItem => {
      let host = r.engine || 'SearXNG';
      try {
        host = new URL(r.url!).hostname.replace(/^www\./, '');
      } catch {
        /* ignore */
      }
      const ym = r.publishedDate?.match(/(\d{4})/);
      return {
        id: `res_sx_${hashString(r.url!)}`,
        kind: 'web',
        title: cleanText(r.title!),
        authors: [],
        year: ym ? Number(ym[1]) : null,
        venue: host,
        citationCount: 0,
        abstract: cleanText(r.content ?? ''),
        url: r.url!,
        sourceProvider: 'searxng',
        concepts: [host],
        referencedIds: [],
        role: 'web',
      };
    });
}

// ---------------------------------------------------------------------------
// 5. 多源合并去重 & 统一检索入口
// ---------------------------------------------------------------------------

export function dedupeResearchItems(items: readonly ResearchItem[]): ResearchItem[] {
  const result: ResearchItem[] = [];
  const indexByKey = new Map<string, number>();

  const keysOf = (item: ResearchItem): string[] => {
    const keys: string[] = [];
    if (item.openAlexId) keys.push(`oa:${item.openAlexId}`);
    if (item.doi) keys.push(`doi:${item.doi}`);
    if (item.arxivId) keys.push(`ax:${item.arxivId}`);
    if (item.url) keys.push(`url:${normalizeUrlForDedupe(item.url)}`);
    const titleKey = normalizeTitleForDedupe(item.title);
    if (titleKey.length >= 6) keys.push(`title:${titleKey}`);
    return keys;
  };

  for (const item of items) {
    const keys = keysOf(item);
    let existingIdx: number | undefined;
    for (const k of keys) {
      const idx = indexByKey.get(k);
      if (idx !== undefined) {
        existingIdx = idx;
        break;
      }
    }

    if (existingIdx === undefined) {
      const nextIdx = result.length;
      result.push(item);
      for (const k of keys) indexByKey.set(k, nextIdx);
    } else {
      // 合并更丰富的元数据（例如 OpenAlex 被引数 + arXiv 直链 PDF 与完整摘要）
      const prev = result[existingIdx];
      const merged: ResearchItem = {
        ...prev,
        abstract: prev.abstract.length >= item.abstract.length ? prev.abstract : item.abstract,
        citationCount: Math.max(prev.citationCount, item.citationCount),
        year: prev.year ?? item.year,
        venue: prev.venue ?? item.venue,
        pdfUrl: prev.pdfUrl ?? item.pdfUrl,
        doi: prev.doi ?? item.doi,
        arxivId: prev.arxivId ?? item.arxivId,
        openAlexId: prev.openAlexId ?? item.openAlexId,
        semanticScholarId: prev.semanticScholarId ?? item.semanticScholarId,
        authors: prev.authors.length >= item.authors.length ? prev.authors : item.authors,
        concepts: Array.from(new Set([...prev.concepts, ...item.concepts])).slice(0, 6),
        referencedIds: Array.from(new Set([...prev.referencedIds, ...item.referencedIds])),
        isSeed: prev.isSeed || item.isSeed,
        role: prev.isSeed ? 'seed' : item.isSeed ? 'seed' : prev.role,
      };
      result[existingIdx] = merged;
      for (const k of keysOf(merged)) indexByKey.set(k, existingIdx);
    }
  }

  return result;
}

function pickConfiguredWebProvider(config?: ResearchProviderConfig): ConcreteResearchProviderId | null {
  if (config?.tavilyApiKey) return 'tavily';
  if (config?.bochaApiKey) return 'bocha';
  if (config?.braveApiKey) return 'brave';
  if (config?.serperApiKey) return 'serper';
  if (config?.searxngBaseUrl) return 'searxng';
  return null;
}

async function runSingleWebProvider(
  provider: ConcreteResearchProviderId,
  query: string,
  limit: number,
  transport: ResearchHttpTransport,
  config?: ResearchProviderConfig,
): Promise<ResearchItem[]> {
  switch (provider) {
    case 'openalex':
      return searchOpenAlex(query, limit, transport, config);
    case 'arxiv':
      return searchArxiv(query, limit, transport);
    case 'semantic_scholar':
      return searchSemanticScholar(query, limit, transport, config);
    case 'wikipedia':
      return searchWikipedia(query, limit, transport);
    case 'duckduckgo':
      return searchDuckDuckGo(query, limit, transport);
    case 'tavily':
      if (!config?.tavilyApiKey) throw new Error('尚未配置 Tavily API Key');
      return searchTavily(query, limit, transport, config.tavilyApiKey);
    case 'brave':
      if (!config?.braveApiKey) throw new Error('尚未配置 Brave Search API Key');
      return searchBrave(query, limit, transport, config.braveApiKey);
    case 'serper':
      if (!config?.serperApiKey) throw new Error('尚未配置 Serper API Key');
      return searchSerper(query, limit, transport, config.serperApiKey);
    case 'bocha':
      if (!config?.bochaApiKey) throw new Error('尚未配置博查 API Key');
      return searchBocha(query, limit, transport, config.bochaApiKey);
    case 'searxng':
      if (!config?.searxngBaseUrl) throw new Error('尚未配置 SearXNG 地址');
      return searchSearxng(query, limit, transport, config.searxngBaseUrl);
  }
}

/**
 * 执行领域文献与资料检索，返回临时预览会话（不写入主库）。
 */
export async function runResearchSearch(options: ResearchSearchOptions): Promise<ResearchSession> {
  const query = options.query.trim();
  if (!query) {
    throw new Error('请输入研究主题、关键词，或论文标题 / DOI / arXiv 链接');
  }
  const mode: ResearchMode = options.mode ?? 'academic';
  const provider: ResearchProviderId = options.provider ?? 'auto';
  const limit = Math.max(8, Math.min(45, options.limit ?? 24));
  const transport = options.transport ?? defaultBrowserTransport;
  const config = options.config;
  const warnings: string[] = [];
  const providersUsed: string[] = [];

  // 若用户直接输入 DOI / arXiv ID / OpenAlex ID，且处于学术或混合自动模式，直接触发 Connected Papers 种子文献展开
  const seedIdent = detectSeedIdentifier(query);
  if (seedIdent && mode !== 'web' && (provider === 'auto' || provider === 'openalex')) {
    try {
      const expanded = await expandOpenAlexSeed(seedIdent, limit, transport, config);
      return {
        id: `rs_${Date.now().toString(36)}`,
        query,
        mode,
        provider,
        seedItemId: expanded.seed.id,
        items: expanded.items,
        providersUsed: ['OpenAlex (Seed Graph)'],
        warnings: expanded.warnings,
        fetchedAt: Date.now(),
      };
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : String(err));
    }
  }

  // 指定单一提供方
  if (provider !== 'auto') {
    const items = await runSingleWebProvider(provider, query, limit, transport, config);
    return {
      id: `rs_${Date.now().toString(36)}`,
      query,
      mode,
      provider,
      items: dedupeResearchItems(items).slice(0, limit),
      providersUsed: [provider],
      warnings,
      fetchedAt: Date.now(),
    };
  }

  // 自动编排多源（学术优先 / 混合 / 通用网页）
  const tasks: Array<{ label: string; promise: Promise<ResearchItem[]> }> = [];

  if (mode === 'academic' || mode === 'hybrid') {
    const oaLimit = mode === 'academic' ? Math.ceil(limit * 0.78) : Math.ceil(limit * 0.55);
    const axLimit = mode === 'academic' ? Math.ceil(limit * 0.4) : Math.ceil(limit * 0.28);
    tasks.push({
      label: 'OpenAlex',
      promise: searchOpenAlex(query, oaLimit, transport, config),
    });
    tasks.push({
      label: 'arXiv',
      promise: searchArxiv(query, axLimit, transport),
    });
    if (config?.semanticScholarApiKey) {
      tasks.push({
        label: 'Semantic Scholar',
        promise: searchSemanticScholar(query, Math.ceil(limit * 0.35), transport, config),
      });
    }
  }

  if (mode === 'web' || mode === 'hybrid') {
    const webLimit = mode === 'web' ? limit : Math.max(6, Math.ceil(limit * 0.35));
    const configured = pickConfiguredWebProvider(config);
    if (configured) {
      tasks.push({
        label: configured,
        promise: runSingleWebProvider(configured, query, webLimit, transport, config),
      });
    } else {
      tasks.push({
        label: 'Wikipedia',
        promise: searchWikipedia(query, Math.min(12, webLimit), transport),
      });
      tasks.push({
        label: 'DuckDuckGo',
        promise: searchDuckDuckGo(query, webLimit, transport),
      });
    }
  }

  const settled = await Promise.allSettled(tasks.map((t) => t.promise));
  const collected: ResearchItem[] = [];
  settled.forEach((res, idx) => {
    const label = tasks[idx].label;
    if (res.status === 'fulfilled') {
      if (res.value.length > 0) {
        providersUsed.push(label);
        collected.push(...res.value);
      }
    } else {
      warnings.push(`${label}: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`);
    }
  });

  const merged = dedupeResearchItems(collected).slice(0, limit);
  if (merged.length === 0 && warnings.length > 0) {
    throw new Error(`未获取到结果（${warnings.join('；')}）`);
  }

  return {
    id: `rs_${Date.now().toString(36)}`,
    query,
    mode,
    provider,
    items: merged,
    providersUsed,
    warnings,
    fetchedAt: Date.now(),
  };
}

/**
 * 对当前结果中的任意一篇论文执行 Connected Papers 风格种子展开。
 */
export async function expandResearchFromItem(
  seedItem: ResearchItem,
  options: { limit?: number; config?: ResearchProviderConfig; transport?: ResearchHttpTransport } = {},
): Promise<ResearchSession> {
  const limit = Math.max(10, Math.min(45, options.limit ?? 26));
  const transport = options.transport ?? defaultBrowserTransport;
  const expanded = await expandOpenAlexSeed(seedItem, limit, transport, options.config);
  return {
    id: `rs_${Date.now().toString(36)}`,
    query: seedItem.title,
    mode: 'academic',
    provider: 'openalex',
    seedItemId: expanded.seed.id,
    items: expanded.items,
    providersUsed: ['OpenAlex (Seed Graph)'],
    warnings: expanded.warnings,
    fetchedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// 6. 临时预览知识地图构建器（零修改 knowledgeAtlas.ts，完全复用其核心算法）
// ---------------------------------------------------------------------------

/**
 * 将外部检索结果编译成临时内存版 `KnowledgeAtlasData`（Connected Papers 风格）：
 * - 发表年份映射为时序颜色（`recencyNorm`）
 * - 被引次数 + 种子标记提升节点半径与地标权重
 * - 直接引用 + 参考文献共现（Bibliographic Coupling）写入显式与耦合边
 */
export function buildResearchPreviewAtlas(
  session: ResearchSession,
  options: { layoutMode?: AtlasLayoutMode; aiSettings?: AiPrefs } = {},
): ResearchPreviewAtlas {
  const items = session.items;
  const itemById: Record<string, ResearchItem> = {};
  const byOpenAlexId = new Map<string, ResearchItem>();
  const refSets = new Map<string, Set<string>>();

  for (const item of items) {
    itemById[item.id] = item;
    if (item.openAlexId) byOpenAlexId.set(item.openAlexId, item);
    refSets.set(item.id, new Set(item.referencedIds));
  }

  // 计算直接引用边与文献耦合（共同参考文献）边
  const citationEdges: ResearchCitationEdge[] = [];
  const citationPairSet = new Set<string>();
  const directLinksByItem = new Map<string, string[]>();

  for (const item of items) {
    const linkedTitles: string[] = [];
    for (const refOaId of item.referencedIds) {
      const target = byOpenAlexId.get(refOaId);
      if (target && target.id !== item.id) {
        const pairKey = [item.id, target.id].sort().join('::');
        if (!citationPairSet.has(pairKey)) {
          citationPairSet.add(pairKey);
          citationEdges.push({ source: item.id, target: target.id, kind: 'citation', weight: 1.0 });
        }
        linkedTitles.push(target.title);
      }
    }
    directLinksByItem.set(item.id, linkedTitles);
  }

  // 文献耦合（Bibliographic Coupling）：共同引用 >= 2 篇相同文献的论文建立耦合连线
  for (let i = 0; i < items.length; i += 1) {
    const a = items[i];
    const setA = refSets.get(a.id);
    if (!setA || setA.size < 2) continue;
    for (let j = i + 1; j < items.length; j += 1) {
      const b = items[j];
      const setB = refSets.get(b.id);
      if (!setB || setB.size < 2) continue;
      let shared = 0;
      const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
      for (const ref of small) {
        if (large.has(ref)) shared += 1;
      }
      if (shared >= 2) {
        const pairKey = [a.id, b.id].sort().join('::');
        if (!citationPairSet.has(pairKey)) {
          citationPairSet.add(pairKey);
          const union = setA.size + setB.size - shared;
          const weight = Math.min(0.95, 0.45 + (shared / Math.max(1, union)) * 1.6);
          citationEdges.push({ source: a.id, target: b.id, kind: 'coupling', weight });
        }
      }
    }
  }

  // 构造临时内存 CrystalDb（绝不写入持久化存储）
  let tempDb: CrystalDb = emptyDb();
  const libRes = createLibrary(tempDb, { title: session.query || 'Research Preview', icon: '🔭' });
  tempDb = libRes.db;
  const tempLibId = libRes.library.id;

  const years = items.map((i) => i.year).filter((y): y is number => typeof y === 'number');
  const fallbackYear = years.length > 0 ? Math.round(years.reduce((a, b) => a + b, 0) / years.length) : new Date().getFullYear();
  const sortedCitations = [...items].map((i) => i.citationCount).sort((a, b) => b - a);
  const landmarkCitationThreshold = sortedCitations[Math.min(4, Math.max(0, sortedCitations.length - 1))] ?? 50;

  // 为了让 buildKnowledgeAtlas 识别真实引用与共引群落，将关联文献以 [[标题]] 与共享概念标签写入临时卡
  const couplingPartners = new Map<string, string[]>();
  for (const edge of citationEdges) {
    if (edge.kind !== 'coupling') continue;
    const srcTitle = itemById[edge.source]?.title;
    const dstTitle = itemById[edge.target]?.title;
    if (srcTitle && dstTitle) {
      const arr = couplingPartners.get(edge.source) ?? [];
      if (arr.length < 3) arr.push(dstTitle);
      couplingPartners.set(edge.source, arr);
    }
  }

  const syntheticCards = items.map((item) => {
    const tagLine = item.concepts
      .map((c) => sanitizeTagSegment(c))
      .filter(Boolean)
      .slice(0, 4)
      .map((t) => `#${t}`)
      .join(' ');
    const citedTitles = (directLinksByItem.get(item.id) ?? []).slice(0, 6);
    const coupledTitles = (couplingPartners.get(item.id) ?? []).slice(0, 3);
    const linkRefs = [...citedTitles, ...coupledTitles].map((t) => `[[${t}]]`).join(' ');
    const md = [
      `# ${item.title}`,
      tagLine,
      item.venue ? `Venue: ${item.venue}` : '',
      item.abstract,
      linkRefs,
    ]
      .filter(Boolean)
      .join('\n\n');

    const builtCard = makeRichNoteCard({
      libraryId: tempLibId,
      markdown: md,
    });
    const pubYear = item.year ?? fallbackYear;
    const ts = Date.UTC(pubYear, 6, 1);
    const isTopPaper = item.isSeed || (item.citationCount > 0 && item.citationCount >= Math.max(20, landmarkCitationThreshold));
    return {
      ...builtCard,
      id: item.id,
      createdAt: ts,
      updatedAt: ts,
      pinnedAt: isTopPaper ? ts : undefined,
    };
  });

  tempDb = {
    ...tempDb,
    cards: syntheticCards,
  };

  const rawAtlas = buildKnowledgeAtlas(tempDb, {
    libraryId: tempLibId,
    layoutMode: options.layoutMode ?? 'semantic',
    maxNodes: Math.max(60, items.length),
    aiSettings: options.aiSettings,
  });

  // 按 Connected Papers 视觉规则微调节点尺寸（被引数对数缩放 + 种子高亮）并补齐直接引用边
  const maxLogCite = Math.max(1, ...items.map((i) => Math.log1p(Math.max(0, i.citationCount))));
  const minYear = years.length > 0 ? Math.min(...years) : null;
  const maxYear = years.length > 0 ? Math.max(...years) : null;
  const yearSpan = minYear !== null && maxYear !== null ? Math.max(1, maxYear - minYear) : 1;

  const adjustedNodes = rawAtlas.nodes.map((node) => {
    const item = itemById[node.id];
    if (!item) return node;
    const citeNorm = Math.log1p(Math.max(0, item.citationCount)) / maxLogCite;
    const yearNorm =
      item.year !== null && minYear !== null && maxYear !== null
        ? maxYear === minYear
          ? 0.65
          : (item.year - minYear) / yearSpan
        : node.recencyNorm;
    const importance = Math.min(
      1,
      item.isSeed
        ? 1
        : node.importance * 0.45 + citeNorm * 0.55,
    );
    const radius = Math.round((8.5 + importance * 13.5 + (item.isSeed ? 3.5 : 0)) * 10) / 10;
    return {
      ...node,
      recencyNorm: Math.round(yearNorm * 1000) / 1000,
      importance: Math.round(importance * 1000) / 1000,
      radius,
      isLandmark: Boolean(item.isSeed) || node.isLandmark || citeNorm >= 0.72,
      pinned: Boolean(item.isSeed),
    };
  });

  const existingEdgeKeys = new Set(
    rawAtlas.edges.map((e) => [e.source, e.target].sort().join('::')),
  );
  const extraEdges = citationEdges
    .filter((ce) => !existingEdgeKeys.has([ce.source, ce.target].sort().join('::')))
    .map((ce) => ({
      source: ce.source,
      target: ce.target,
      kind: (ce.kind === 'citation' ? 'link' : 'semantic') as 'link' | 'semantic',
      weight: ce.weight,
      label: ce.kind === 'citation' ? '引用' : '共引',
    }));

  const atlas: KnowledgeAtlasData = {
    ...rawAtlas,
    nodes: adjustedNodes,
    edges: [...rawAtlas.edges, ...extraEdges],
  };

  return {
    atlas,
    itemById,
    citationEdges,
    stats: {
      total: items.length,
      papers: items.filter((i) => i.kind === 'paper').length,
      web: items.filter((i) => i.kind === 'web').length,
      minYear,
      maxYear,
      totalCitations: items.reduce((acc, i) => acc + i.citationCount, 0),
      continents: atlas.continents.length,
    },
  };
}

// ---------------------------------------------------------------------------
// 7. 查重、入库卡片构造与可选 AI 速读 / 领域综述
// ---------------------------------------------------------------------------

/** 扫描当前知识库，返回已入库的规范化 URL / DOI / arXiv ID 集合，用于临时预览中标出「已在库中」。 */
export function collectImportedResearchKeys(db: CrystalDb): Set<string> {
  const keys = new Set<string>();
  for (const card of db.cards) {
    if (!isNoteCard(card)) continue;
    const props = card.properties;
    if (props) {
      if (typeof props.sourceUrl === 'string' && props.sourceUrl.trim()) {
        keys.add(`url:${normalizeUrlForDedupe(props.sourceUrl)}`);
      }
      if (typeof props.doi === 'string') {
        const d = normalizeDoi(props.doi);
        if (d) keys.add(`doi:${d}`);
      }
      if (typeof props.arxivId === 'string') {
        const ax = normalizeArxivId(props.arxivId);
        if (ax) keys.add(`ax:${ax}`);
      }
    }
    const titleKey = normalizeTitleForDedupe(cardLabel(card));
    if (titleKey.length >= 8) keys.add(`title:${titleKey}`);
  }
  return keys;
}

export function isResearchItemImported(item: ResearchItem, importedKeys: ReadonlySet<string>): boolean {
  if (item.doi && importedKeys.has(`doi:${item.doi}`)) return true;
  if (item.arxivId && importedKeys.has(`ax:${item.arxivId}`)) return true;
  if (item.url && importedKeys.has(`url:${normalizeUrlForDedupe(item.url)}`)) return true;
  const tk = normalizeTitleForDedupe(item.title);
  if (tk.length >= 8 && importedKeys.has(`title:${tk}`)) return true;
  return false;
}

/** 将一条文献/网页预览项转为标准 Lumir 笔记卡片草稿（含属性与同批引用双链）。 */
export function researchItemToCardDraft(
  item: ResearchItem,
  options: {
    topicQuery?: string;
    batchItems?: readonly ResearchItem[];
    aiSummary?: string;
  } = {},
): ResearchCardDraft {
  const tags = [
    ...(options.topicQuery ? [sanitizeTagSegment(options.topicQuery)] : []),
    ...item.concepts.map((c) => sanitizeTagSegment(c)),
    item.kind === 'paper' ? '文献' : '网页资料',
  ].filter(Boolean);
  const uniqueTags = Array.from(new Set(tags)).slice(0, 5);

  const metaLines: string[] = [];
  if (item.authors.length > 0) metaLines.push(`- **作者**：${item.authors.join(', ')}`);
  if (item.year) metaLines.push(`- **年份**：${item.year}`);
  if (item.venue) metaLines.push(`- **来源**：${item.venue}`);
  if (item.citationCount > 0) metaLines.push(`- **被引次数**：${item.citationCount}`);
  if (item.doi) metaLines.push(`- **DOI**：${item.doi}`);
  if (item.url) metaLines.push(`- **原文链接**：[${item.url}](${item.url})`);
  if (item.pdfUrl) metaLines.push(`- **开放 PDF**：[下载 / 阅读 PDF](${item.pdfUrl})`);

  // 找出同批导入中与本篇有直接引用关系的文献，写入 [[双链]]，确保入库后在主知识地图里也保持连通
  const batchByOa = new Map<string, ResearchItem>();
  for (const b of options.batchItems ?? []) {
    if (b.openAlexId) batchByOa.set(b.openAlexId, b);
  }
  const citedPeers = item.referencedIds
    .map((id) => batchByOa.get(id))
    .filter((peer): peer is ResearchItem => Boolean(peer && peer.id !== item.id))
    .slice(0, 8);

  const sections: string[] = [
    `# ${item.title}`,
    uniqueTags.map((t) => `#${t}`).join(' '),
    metaLines.length > 0 ? `## 基本信息\n\n${metaLines.join('\n')}` : '',
    options.aiSummary?.trim() ? `## AI 中文速读\n\n${options.aiSummary.trim()}` : '',
    item.abstract ? `## 摘要\n\n${item.abstract}` : '',
    citedPeers.length > 0
      ? `## 关联文献\n\n${citedPeers.map((p) => `- [[${p.title}]]${p.year ? ` (${p.year})` : ''}`).join('\n')}`
      : '',
  ].filter(Boolean);

  const properties: Record<string, CardPropertyValue> = {
    sourceUrl: item.url,
    sourceKind: item.kind === 'paper' ? '文献' : '网页',
  };
  if (item.year) properties.year = item.year;
  if (item.citationCount > 0) properties.citations = item.citationCount;
  if (item.venue) properties.venue = item.venue;
  if (item.doi) properties.doi = item.doi;
  if (item.arxivId) properties.arxivId = item.arxivId;
  if (item.pdfUrl) properties.pdfUrl = item.pdfUrl;

  return {
    title: item.title,
    markdown: sections.join('\n\n'),
    icon: item.kind === 'paper' ? '📄' : '🌐',
    properties,
  };
}

/** 对单篇文献生成 AI 中文速读（无 AI Key 时返回结构化本地要点）。 */
export async function summarizeResearchItem(
  item: ResearchItem,
  aiPrefs?: AiPrefs,
): Promise<{ summary: string; usedRemoteAi: boolean; warning?: string }> {
  const localFallback = [
    item.venue || item.year ? `- **出处**：${[item.venue, item.year].filter(Boolean).join(' · ')}` : '',
    item.citationCount > 0 ? `- **影响力**：已被引用 ${item.citationCount} 次` : '',
    item.concepts.length > 0 ? `- **关键词**：${item.concepts.join(' / ')}` : '',
    item.abstract ? `- **原文摘要**：${item.abstract.slice(0, 420)}${item.abstract.length > 420 ? '…' : ''}` : '- 暂无摘要，建议点击原文或 PDF 查看。',
  ]
    .filter(Boolean)
    .join('\n');

  if (!aiPrefs || !isRemoteAiConfigured(aiPrefs)) {
    return { summary: localFallback, usedRemoteAi: false };
  }

  try {
    const res = await callProviderChat({
      settings: aiPrefs,
      messages: [
        {
          role: 'system',
          content:
            '你是学术文献速读助手。请用简洁清晰的中文输出 3~4 条要点：**核心问题**、**核心方法/观点**、**主要贡献与启发**。忠实于给定摘要，不要编造未出现的实验数字。',
        },
        {
          role: 'user',
          content: [
            `标题：${item.title}`,
            item.year ? `年份：${item.year}` : '',
            item.venue ? `出处：${item.venue}` : '',
            item.citationCount > 0 ? `被引次数：${item.citationCount}` : '',
            item.concepts.length > 0 ? `主题词：${item.concepts.join(', ')}` : '',
            `摘要：${item.abstract || '（无摘要）'}`,
          ]
            .filter(Boolean)
            .join('\n'),
        },
      ],
      temperature: 0.25,
      maxTokens: 450,
    });
    const text = res.content.trim();
    if (text) return { summary: text, usedRemoteAi: true };
  } catch (err) {
    return {
      summary: localFallback,
      usedRemoteAi: false,
      warning: err instanceof Error ? err.message : String(err),
    };
  }
  return { summary: localFallback, usedRemoteAi: false };
}

/** 基于当前预览知识地图生成《领域全景综述与必读路线图》（无 AI 时生成确定性本地版图综述）。 */
export async function synthesizeResearchOverview(
  session: ResearchSession,
  preview: ResearchPreviewAtlas,
  aiPrefs?: AiPrefs,
): Promise<{ markdown: string; usedRemoteAi: boolean; warning?: string }> {
  const milestones = [...session.items]
    .sort((a, b) => b.citationCount - a.citationCount || (a.year ?? 9999) - (b.year ?? 9999))
    .slice(0, 6);
  const frontier = [...session.items]
    .filter((i) => i.year !== null)
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || b.citationCount - a.citationCount)
    .slice(0, 5);

  const clusterBlocks = preview.atlas.continents.map((cont) => {
    const members = cont.cardIds
      .map((id) => preview.itemById[id])
      .filter((x): x is ResearchItem => Boolean(x))
      .sort((a, b) => b.citationCount - a.citationCount)
      .slice(0, 4);
    const lines = members.map(
      (m) => `- [[${m.title}]]${m.year ? ` (${m.year})` : ''}${m.citationCount > 0 ? ` · 引用 ${m.citationCount}` : ''}`,
    );
    return `### ${cont.label}（${cont.cardIds.length} 篇）\n\n${lines.join('\n')}`;
  });

  const topicTag = sanitizeTagSegment(session.query) || '领域调研';
  const localMarkdown = [
    `# ${session.query} · 领域文献版图综述`,
    `#${topicTag} #文献综述`,
    `> 共聚合 **${preview.stats.total}** 篇资料（文献 ${preview.stats.papers} 篇 / 网页 ${preview.stats.web} 篇），自动划分为 **${preview.stats.continents}** 个研究聚落${preview.stats.minYear && preview.stats.maxYear ? `，时间跨度 **${preview.stats.minYear}–${preview.stats.maxYear}**` : ''}。`,
    `## 一、高影响力奠基与里程碑\n\n${milestones.map((m) => `- [[${m.title}]]${m.year ? ` (${m.year})` : ''}${m.citationCount > 0 ? ` — 被引 ${m.citationCount}` : ''}`).join('\n')}`,
    `## 二、研究分支聚落\n\n${clusterBlocks.join('\n\n')}`,
    frontier.length > 0
      ? `## 三、近期前沿进展\n\n${frontier.map((m) => `- [[${m.title}]] (${m.year})${m.venue ? ` · ${m.venue}` : ''}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  if (!aiPrefs || !isRemoteAiConfigured(aiPrefs)) {
    return { markdown: localMarkdown, usedRemoteAi: false };
  }

  const briefDigest = preview.atlas.continents
    .map((cont) => {
      const members = cont.cardIds
        .map((id) => preview.itemById[id])
        .filter((x): x is ResearchItem => Boolean(x))
        .sort((a, b) => b.citationCount - a.citationCount)
        .slice(0, 5)
        .map(
          (m) =>
            `  - "${m.title}" (${m.year ?? '未知年'}, 引用:${m.citationCount}): ${m.abstract.slice(0, 180)}`,
        )
        .join('\n');
      return `【聚落：${cont.label} (${cont.cardIds.length}篇)】\n${members}`;
    })
    .join('\n\n');

  try {
    const res = await callProviderChat({
      settings: aiPrefs,
      messages: [
        {
          role: 'system',
          content:
            '你是资深科研综述助手。请根据给定的文献聚落与论文摘要，用中文撰写一份结构化 Markdown 领域全景综述，包含：1) 领域核心问题与演进脉络；2) 主要研究流派/分支对比；3) 推荐阅读路线（先读哪些奠基论文，再读哪些前沿）。引用论文时尽量使用 `[[论文原英文或中文标题]]` 格式以便知识库自动双链。',
        },
        {
          role: 'user',
          content: `研究主题：${session.query}\n共抓取 ${session.items.length} 篇资料。\n\n${briefDigest}`,
        },
      ],
      temperature: 0.3,
      maxTokens: 1200,
    });
    const text = res.content.trim();
    if (text) {
      const header = text.startsWith('# ') ? text : `# ${session.query} · 领域全景综述\n\n#${topicTag} #文献综述\n\n${text}`;
      return { markdown: header, usedRemoteAi: true };
    }
  } catch (err) {
    return {
      markdown: localMarkdown,
      usedRemoteAi: false,
      warning: err instanceof Error ? err.message : String(err),
    };
  }
  return { markdown: localMarkdown, usedRemoteAi: false };
}
