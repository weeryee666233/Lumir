/**
 * 高性能增量倒排检索与 BM25 引擎（WeakMap 跨快照复用单卡分词，万级卡片毫秒级命中）。
 *
 * 供全局命令搜索面板（SearchPalette）与 Lumir AI 检索（ai/retrieval.ts）共用：
 * - 单卡分词缓存于 WeakMap<Card, IndexedCardRecord>：编辑 1 张卡，其余 9,999 张零重算；
 * - 库级倒排表缓存于 WeakMap<CrystalDb, WorkspaceSearchIndex>：查询直走 posting list，不再 O(N) 全文扫描；
 * - 支持多词 BM25 相关性排序、中英文 Bigram + 短词容错、标题加权、高级操作符：
 *   `tag:xxx` / `#xxx` · `lib:主库名` · `type:note|interactive` · `is:pinned|ai|inbox|orphan` · `has:todo|open|link|image` · `-排除词`
 */

import { extractDocCardRefsCached, getCachedCardTags, getDbIndex } from './dbIndex';
import {
  UNCATEGORIZED_LIB_ID,
  cardLabel,
  isAiCard,
  isNoteCard,
  type Card,
  type CrystalDb,
  type RichBlock,
} from './types';

const CJK_RE = /[\u4e00-\u9fff]/;

// 轻量内联 hashtag 提取（避免与 selectors.ts 循环引用）
const INDEX_HASHTAG_RE = /(^|[^\w#&/])#([\p{L}\p{N}_-]{1,24})/gu;
const INDEX_HASHTAG_IGNORE = new Set(['39', '34', 'x27', 'x22', 'top', 'bottom']);

function extractTagsFast(text: string): string[] {
  if (!text || !text.includes('#')) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const match of text.matchAll(INDEX_HASHTAG_RE)) {
    const tag = match[2];
    if (!tag || INDEX_HASHTAG_IGNORE.has(tag) || /^\d+$/.test(tag) || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

/** 中英文混合分词：英文/数字按词，中文产出二元词（Bigram）+ 短词单字容错。 */
export function tokenizeSearchText(text: string): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const tokens: string[] = [];

  const latinMatches = lower.match(/[a-z0-9_+#-]{2,}/g);
  if (latinMatches) {
    for (const token of latinMatches) tokens.push(token);
  }

  const cjkSegments = lower.match(/[\u4e00-\u9fff]+/g);
  if (cjkSegments) {
    for (const seg of cjkSegments) {
      if (seg.length === 1) {
        tokens.push(seg);
      } else {
        for (let i = 0; i < seg.length - 1; i += 1) {
          tokens.push(seg.slice(i, i + 2));
        }
        if (seg.length <= 4) {
          for (const ch of seg) tokens.push(ch);
        }
      }
    }
  }

  return tokens;
}

function scanDocFlags(blocks: readonly RichBlock[]): { hasTodo: boolean; hasOpenTodo: boolean; hasImage: boolean } {
  let hasTodo = false;
  let hasOpenTodo = false;
  let hasImage = false;
  const walk = (list: readonly RichBlock[]) => {
    for (const block of list) {
      if (block.type === 'checkListItem') {
        hasTodo = true;
        if (!block.props?.checked) hasOpenTodo = true;
      } else if (block.type === 'image') {
        hasImage = true;
      }
      if (block.children?.length) walk(block.children);
      if (hasTodo && hasOpenTodo && hasImage) return;
    }
  };
  walk(blocks);
  return { hasTodo, hasOpenTodo, hasImage };
}

function cardBodyText(card: Card): string {
  if (isNoteCard(card)) return card.payload.text || '';
  const items = card.payload.customConfig?.items?.map((i) => i.name).join(' ') ?? '';
  return `${card.payload.title} ${card.payload.prompt ?? ''} ${items}`.trim();
}

export interface IndexedCardRecord {
  card: Card;
  title: string;
  body: string;
  titleLower: string;
  bodyLower: string;
  tags: string[];
  tagsLowerSet: Set<string>;
  titleSet: Set<string>;
  bodyFreq: Map<string, number>;
  bodyLen: number;
  uniqueTokens: string[];
  hasTodo: boolean;
  hasOpenTodo: boolean;
  hasLink: boolean;
  hasImage: boolean;
}

const cardRecordCache = new WeakMap<Card, IndexedCardRecord>();

export function getIndexedCardRecord(card: Card): IndexedCardRecord {
  const cached = cardRecordCache.get(card);
  if (cached) return cached;

  const title = cardLabel(card);
  const body = cardBodyText(card);
  const titleLower = title.toLowerCase();
  const bodyLower = body.toLowerCase();
  const tags = getCachedCardTags(card, extractTagsFast);
  const tagsLowerSet = new Set(tags.map((t) => t.toLowerCase()));

  const titleTokens = tokenizeSearchText(title);
  const bodyTokens = tokenizeSearchText(body);
  const tagTokens = tags.length > 0 ? tokenizeSearchText(tags.join(' ')) : [];

  const titleSet = new Set(titleTokens);
  const bodyFreq = new Map<string, number>();
  for (const token of bodyTokens) {
    bodyFreq.set(token, (bodyFreq.get(token) ?? 0) + 1);
  }

  const uniqueSet = new Set<string>(titleTokens);
  for (const token of bodyTokens) uniqueSet.add(token);
  for (const token of tagTokens) uniqueSet.add(token);

  const flags = isNoteCard(card)
    ? scanDocFlags(card.payload.doc.blocks)
    : { hasTodo: false, hasOpenTodo: false, hasImage: false };
  const hasLink = isNoteCard(card) ? extractDocCardRefsCached(card.payload.doc).length > 0 : false;

  const record: IndexedCardRecord = {
    card,
    title,
    body,
    titleLower,
    bodyLower,
    tags,
    tagsLowerSet,
    titleSet,
    bodyFreq,
    bodyLen: Math.max(1, bodyTokens.length),
    uniqueTokens: Array.from(uniqueSet),
    hasTodo: flags.hasTodo,
    hasOpenTodo: flags.hasOpenTodo,
    hasLink,
    hasImage: flags.hasImage,
  };
  cardRecordCache.set(card, record);
  return record;
}

export interface WorkspaceSearchIndex {
  readonly cardsLen: number;
  readonly cardsRef: readonly Card[];
  readonly records: IndexedCardRecord[];
  readonly recordIndexById: Map<string, number>;
  readonly postings: Map<string, number[]>;
  readonly df: Map<string, number>;
  readonly avgBodyLen: number;
}

const searchIndexCache = new WeakMap<CrystalDb, WorkspaceSearchIndex>();

export function getWorkspaceSearchIndex(db: CrystalDb): WorkspaceSearchIndex {
  const cached = searchIndexCache.get(db);
  if (cached && cached.cardsRef === db.cards && cached.cardsLen === db.cards.length) {
    return cached;
  }

  const dbIdx = getDbIndex(db);
  const visible = dbIdx.visibleCards;
  const records: IndexedCardRecord[] = new Array(visible.length);
  const recordIndexById = new Map<string, number>();
  const postings = new Map<string, number[]>();
  const df = new Map<string, number>();
  let totalBodyLen = 0;

  for (let i = 0; i < visible.length; i += 1) {
    const rec = getIndexedCardRecord(visible[i]);
    records[i] = rec;
    recordIndexById.set(rec.card.id, i);
    totalBodyLen += rec.bodyLen;

    for (const token of rec.uniqueTokens) {
      const list = postings.get(token);
      if (list) list.push(i);
      else postings.set(token, [i]);
    }
  }

  for (const [token, list] of postings) {
    df.set(token, list.length);
  }

  const index: WorkspaceSearchIndex = {
    cardsLen: db.cards.length,
    cardsRef: db.cards,
    records,
    recordIndexById,
    postings,
    df,
    avgBodyLen: visible.length > 0 ? totalBodyLen / visible.length : 1,
  };
  searchIndexCache.set(db, index);
  return index;
}

// ---------------------------------------------------------------------------
// 查询解析（支持高级检索操作符）
// ---------------------------------------------------------------------------

export interface ParsedSearchQuery {
  raw: string;
  freeText: string;
  terms: string[];
  phrases: string[];
  excludes: string[];
  tags: string[];
  libraryFilter: string | null;
  cardType: 'note' | 'interactive' | null;
  flags: {
    pinned?: boolean;
    ai?: boolean;
    inbox?: boolean;
    orphan?: boolean;
    hasTodo?: boolean;
    hasOpenTodo?: boolean;
    hasLink?: boolean;
    hasImage?: boolean;
  };
  hasOperators: boolean;
}

export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const trimmed = raw.trim();
  const phrases: string[] = [];
  const excludes: string[] = [];
  const tags: string[] = [];
  let libraryFilter: string | null = null;
  let cardType: 'note' | 'interactive' | null = null;
  const flags: ParsedSearchQuery['flags'] = {};
  let hasOperators = false;

  // 提取双引号短语
  let remainder = trimmed.replace(/"([^"]+)"/g, (_m, phrase: string) => {
    const clean = phrase.trim().toLowerCase();
    if (clean) phrases.push(clean);
    return ' ';
  });

  const freeParts: string[] = [];
  for (const rawPart of remainder.split(/\s+/)) {
    const part = rawPart.trim();
    if (!part) continue;
    const lower = part.toLowerCase();

    if (lower.startsWith('tag:') && part.length > 4) {
      tags.push(part.slice(4).replace(/^#/, '').toLowerCase());
      hasOperators = true;
      continue;
    }
    if (lower.startsWith('lib:') && part.length > 4) {
      libraryFilter = part.slice(4).toLowerCase();
      hasOperators = true;
      continue;
    }
    if (lower.startsWith('type:') && part.length > 5) {
      const val = lower.slice(5);
      if (val === 'note' || val === 'doc') {
        cardType = 'note';
        hasOperators = true;
        continue;
      }
      if (val === 'interactive' || val === 'widget') {
        cardType = 'interactive';
        hasOperators = true;
        continue;
      }
    }
    if (lower.startsWith('is:') && part.length > 3) {
      const val = lower.slice(3);
      if (val === 'pinned' || val === 'pin') {
        flags.pinned = true;
        hasOperators = true;
        continue;
      }
      if (val === 'ai') {
        flags.ai = true;
        hasOperators = true;
        continue;
      }
      if (val === 'inbox' || val === 'uncategorized') {
        flags.inbox = true;
        hasOperators = true;
        continue;
      }
      if (val === 'orphan' || val === 'unmounted') {
        flags.orphan = true;
        hasOperators = true;
        continue;
      }
    }
    if (lower.startsWith('has:') && part.length > 4) {
      const val = lower.slice(4);
      if (val === 'todo' || val === 'task') {
        flags.hasTodo = true;
        hasOperators = true;
        continue;
      }
      if (val === 'open' || val === 'unchecked') {
        flags.hasOpenTodo = true;
        hasOperators = true;
        continue;
      }
      if (val === 'link' || val === 'ref') {
        flags.hasLink = true;
        hasOperators = true;
        continue;
      }
      if (val === 'image' || val === 'img') {
        flags.hasImage = true;
        hasOperators = true;
        continue;
      }
    }
    if (part.startsWith('-') && part.length >= 2) {
      excludes.push(lower.slice(1));
      hasOperators = true;
      continue;
    }
    if (part.startsWith('#') && part.length >= 2) {
      tags.push(part.slice(1).toLowerCase());
      freeParts.push(part);
      continue;
    }
    freeParts.push(part);
  }

  const freeText = freeParts.join(' ').trim();
  const terms = freeParts.map((p) => p.toLowerCase()).filter(Boolean);

  return {
    raw: trimmed,
    freeText,
    terms,
    phrases,
    excludes,
    tags,
    libraryFilter,
    cardType,
    flags,
    hasOperators,
  };
}

export interface SearchIndexedCardsOptions {
  /** 限定候选卡片 ID 集合（不传则检索全部可见卡片） */
  allowedCardIds?: ReadonlySet<string> | null;
  libraryId?: string | null;
  folderId?: string | null;
  tag?: string | null;
  limit?: number;
  /** 是否允许用模糊/前缀回退（用于 ⌘K 命令面板） */
  allowSubstringFallback?: boolean;
}

export interface SearchIndexedCardHit {
  record: IndexedCardRecord;
  score: number;
  snippet: string;
}

export function makeHighlightSnippet(body: string, query: string, maxLen = 140): string {
  const clean = body.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const q = query.trim().toLowerCase();
  if (q) {
    const lower = clean.toLowerCase();
    const direct = lower.indexOf(q);
    if (direct >= 0) {
      const start = Math.max(0, direct - 32);
      const slice = clean.slice(start, start + maxLen);
      return `${start > 0 ? '…' : ''}${slice}${start + maxLen < clean.length ? '…' : ''}`;
    }
    const terms = q.split(/\s+/).filter((t) => t.length >= 1);
    for (const term of terms) {
      const idx = lower.indexOf(term);
      if (idx >= 0) {
        const start = Math.max(0, idx - 32);
        const slice = clean.slice(start, start + maxLen);
        return `${start > 0 ? '…' : ''}${slice}${start + maxLen < clean.length ? '…' : ''}`;
      }
    }
  }
  return `${clean.slice(0, maxLen)}…`;
}

/** 轻量模糊子序列打分：容错拼写缩写（如 `kvc` 命中 `KV Cache`）。 */
function subsequenceBonus(haystack: string, needle: string): number {
  if (needle.length < 2 || needle.length > 24) return 0;
  let hi = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  for (let ni = 0; ni < needle.length; ni += 1) {
    const ch = needle[ni];
    const found = haystack.indexOf(ch, hi);
    if (found < 0) return 0;
    if (found === hi) {
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 1;
    }
    hi = found + 1;
  }
  return 0.6 + Math.min(1.5, maxConsecutive * 0.35);
}

/**
 * 倒排 + BM25 + 操作符极速卡片检索。
 * 万级卡片下常见查询仅评估命中的 posting list（< 2ms），无需扫描全库。
 */
export function searchIndexedCards(
  db: CrystalDb,
  rawQuery: string,
  options: SearchIndexedCardsOptions = {},
): SearchIndexedCardHit[] {
  const rawLimit = typeof options.limit === 'number' && Number.isFinite(options.limit) ? options.limit : 20;
  const limit = Math.min(100, Math.max(1, Math.floor(rawLimit)));
  const parsed = parseSearchQuery(rawQuery);
  const dbIdx = getDbIndex(db);
  const searchIdx = getWorkspaceSearchIndex(db);
  const docCount = Math.max(1, searchIdx.records.length);

  const passesFilters = (rec: IndexedCardRecord): boolean => {
    const card = rec.card;
    if (options.allowedCardIds && !options.allowedCardIds.has(card.id)) return false;
    if (options.libraryId && card.libraryId !== options.libraryId) return false;
    if (options.folderId && card.folderId !== options.folderId) return false;
    if (options.tag) {
      const target = options.tag.replace(/^#/, '').toLowerCase();
      if (!rec.tagsLowerSet.has(target)) return false;
    }
    if (parsed.cardType && card.cardType !== parsed.cardType) return false;
    if (parsed.libraryFilter) {
      const libTitle = (dbIdx.librariesById.get(card.libraryId)?.title ?? '未归类').toLowerCase();
      if (!libTitle.includes(parsed.libraryFilter)) return false;
    }
    if (parsed.flags.pinned && !(typeof card.pinnedAt === 'number' && card.pinnedAt > 0)) return false;
    if (parsed.flags.ai && !isAiCard(card)) return false;
    if (parsed.flags.inbox && card.libraryId !== UNCATEGORIZED_LIB_ID) return false;
    if (parsed.flags.orphan) {
      const mounted = (dbIdx.viewCardsByCardId.get(card.id)?.length ?? 0) > 0;
      if (mounted) return false;
    }
    if (parsed.flags.hasTodo && !rec.hasTodo) return false;
    if (parsed.flags.hasOpenTodo && !rec.hasOpenTodo) return false;
    if (parsed.flags.hasLink && !rec.hasLink) return false;
    if (parsed.flags.hasImage && !rec.hasImage) return false;

    for (const tag of parsed.tags) {
      if (parsed.hasOperators && !rec.tagsLowerSet.has(tag)) {
        // 显式 tag:xxx 要求包含该标签（或前缀匹配）
        let matched = false;
        for (const t of rec.tagsLowerSet) {
          if (t.includes(tag)) {
            matched = true;
            break;
          }
        }
        if (!matched) return false;
      }
    }
    for (const phrase of parsed.phrases) {
      if (!rec.titleLower.includes(phrase) && !rec.bodyLower.includes(phrase)) return false;
    }
    for (const excl of parsed.excludes) {
      if (rec.titleLower.includes(excl) || rec.bodyLower.includes(excl)) return false;
    }
    return true;
  };

  // 纯操作符/空文本过滤（如 `is:pinned` / `has:open` / `tag:架构`）
  if (!parsed.freeText && parsed.phrases.length === 0) {
    if (!parsed.hasOperators && parsed.tags.length === 0 && !options.tag) {
      return [];
    }
    const matched: SearchIndexedCardHit[] = [];
    for (const rec of searchIdx.records) {
      if (!passesFilters(rec)) continue;
      matched.push({
        record: rec,
        score: 5,
        snippet: makeHighlightSnippet(rec.body, ''),
      });
    }
    return matched
      .sort((a, b) => b.record.card.updatedAt - a.record.card.updatedAt)
      .slice(0, limit);
  }

  const queryText = parsed.freeText || parsed.phrases.join(' ');
  const queryLower = queryText.toLowerCase();
  const queryTokens = Array.from(new Set(tokenizeSearchText(queryText)));
  const cjkCharCount = (queryLower.match(/[\u4e00-\u9fff]/g) ?? []).length;

  // 1) 从倒排表快速收集候选下标集合（避免全库扫描）
  const candidateIndices = new Set<number>();
  if (queryTokens.length > 0) {
    for (const token of queryTokens) {
      const list = searchIdx.postings.get(token);
      if (list) {
        for (const idx of list) candidateIndices.add(idx);
      }
    }
  }

  // 若查询包含极短拉丁前缀（如 "kv" 未切出完整 token，或 "rea" 想前缀命中 "react"），做受控前缀扩展
  const allowFallback = options.allowSubstringFallback !== false;
  if (allowFallback && candidateIndices.size < limit * 3) {
    const shortLatinTerms = parsed.terms.filter((t) => /^[a-z0-9_+#-]{1,12}$/.test(t));
    if (shortLatinTerms.length > 0) {
      for (const [token, list] of searchIdx.postings) {
        for (const term of shortLatinTerms) {
          if (token.startsWith(term) || (term.length >= 3 && token.includes(term))) {
            for (const idx of list) candidateIndices.add(idx);
            break;
          }
        }
        if (candidateIndices.size >= limit * 12) break;
      }
    }
  }

  // 若倒排与前缀仍未命中足够结果（或查询含单个中文汉字：长中文词段只建了 Bigram 未建单字），轻量扫一遍可见卡
  const hasSingleCjkTerm = parsed.terms.some((t) => t.length === 1 && CJK_RE.test(t));
  const scanAll = allowFallback && (candidateIndices.size === 0 || hasSingleCjkTerm);

  const scored: SearchIndexedCardHit[] = [];
  const evaluate = (rec: IndexedCardRecord) => {
    if (!passesFilters(rec)) return;
    let score = 0;

    const exactInTitle = rec.titleLower.includes(queryLower);
    const exactInBody = !exactInTitle && rec.bodyLower.includes(queryLower);
    if (exactInTitle) score += 12;
    else if (exactInBody) score += 6;

    for (const phrase of parsed.phrases) {
      if (rec.titleLower.includes(phrase)) score += 10;
      else if (rec.bodyLower.includes(phrase)) score += 5;
    }

    let tagDirectHit = false;
    if (parsed.tags.length > 0) {
      for (const qt of parsed.tags) {
        if (rec.tagsLowerSet.has(qt)) {
          score += 7;
          tagDirectHit = true;
        }
      }
    }

    // 库名 / 文件夹名加权
    const lib = dbIdx.librariesById.get(rec.card.libraryId);
    const libLower = (lib?.title ?? '').toLowerCase();
    const libDirectHit = Boolean(libLower && libLower.includes(queryLower));
    if (libDirectHit) score += 3;

    // 多词子串命中加权
    let matchedTerms = 0;
    if (parsed.terms.length > 1) {
      for (const term of parsed.terms) {
        if (rec.titleLower.includes(term)) {
          score += 3.5;
          matchedTerms += 1;
        } else if (rec.bodyLower.includes(term)) {
          score += 1.6;
          matchedTerms += 1;
        }
      }
      if (matchedTerms === parsed.terms.length) score += 4;
    }

    // BM25 词元打分 + 命中覆盖率统计（防止长无关联中文串被单个高频二元组误召回）
    let matchedTokenCount = 0;
    let bm25Score = 0;
    for (const token of queryTokens) {
      const freqInDocs = searchIdx.df.get(token) ?? 0;
      if (freqInDocs === 0) continue;
      const idf = Math.log(1 + (docCount - freqInDocs + 0.5) / (freqInDocs + 0.5));
      const isSingleCjk = token.length === 1 && CJK_RE.test(token);
      const tokenWeight = isSingleCjk ? 0.45 : 1.0;

      let hit = false;
      if (rec.titleSet.has(token)) {
        bm25Score += 3.2 * idf * tokenWeight;
        hit = true;
      }
      const tf = rec.bodyFreq.get(token) ?? 0;
      if (tf > 0) {
        const k1 = 1.2;
        const b = 0.75;
        const bm25 =
          (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * rec.bodyLen) / Math.max(1, searchIdx.avgBodyLen)));
        bm25Score += bm25 * idf * tokenWeight;
        hit = true;
      }
      if (hit) matchedTokenCount += 1;
    }

    // 精度门控：纯单段混合/长中文串未出现完整子串时，要求命中足够比例词元才计分（避免「不存在的关键词xyz」误匹配）
    const directHit = exactInTitle || exactInBody || tagDirectHit || libDirectHit || matchedTerms > 0;
    if (!directHit && queryTokens.length >= 3 && cjkCharCount >= 3) {
      const coverage = matchedTokenCount / queryTokens.length;
      if (coverage < 0.45) {
        bm25Score = 0;
      }
    }
    score += bm25Score;

    // 标题模糊缩写兜底（仅当短 ASCII 缩写查询无直接命中时）
    if (
      score === 0 &&
      allowFallback &&
      parsed.terms.length === 1 &&
      /^[a-z0-9]{2,10}$/i.test(queryLower)
    ) {
      score += subsequenceBonus(rec.titleLower, queryLower);
    }

    if (score > 0.15) {
      scored.push({
        record: rec,
        score,
        snippet: makeHighlightSnippet(rec.body, queryText),
      });
    }
  };

  if (scanAll) {
    for (const rec of searchIdx.records) evaluate(rec);
  } else {
    for (const idx of candidateIndices) evaluate(searchIdx.records[idx]);
  }

  return scored
    .sort((a, b) => b.score - a.score || b.record.card.updatedAt - a.record.card.updatedAt)
    .slice(0, limit);
}
