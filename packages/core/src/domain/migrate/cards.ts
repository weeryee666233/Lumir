import type {
  AiMeta,
  Card,
  InteractiveCard,
  InteractivePayload,
  NoteCard,
  NotePayload,
  RichBlock,
  RichDoc,
} from '../types';
import {
  docFromMarkdown,
  docFromPlainText,
  docHasContent,
  normalizeRichDoc,
  richTextFromBlocks,
  tableBlockFromRows,
} from '../richdoc';
import {
  toTimestamp,
} from '../../lib/date';
import {
  KNOWN_WIDGETS,
  asArray,
  asFiniteNumber,
  asRecord,
  asString,
  asTimestamp,
  isNonEmptyString,
  nextId,
  type LegacyTablePayload,
  type LegacyTextPayload,
  type RawCard,
} from './legacy';
import { normalizeCapturedDate, normalizeCardAliases, normalizeCardProperties, normalizePinnedAt } from './viewConfig';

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

export function normalizeCard(raw: unknown, index: number, usedIds: Set<string>): Card | null {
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
