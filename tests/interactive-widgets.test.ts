import { describe, expect, it } from 'vitest';
import { applyAiProposalToDb, runCompanionTurn } from '@/ai';
import { parseInteractivePayload } from '@/ai/deepseek';
import { craftLocally } from '@/ai/mock';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb } from '@/domain/migrate';
import { isInteractiveCard } from '@/domain/types';
import { evaluateFormula } from '@/lib/safeFormula';

describe('P1-5 Safe Formula Engine & Generic Interactive Widgets', () => {
  it('evaluates math expressions safely without eval and blocks unsafe characters', () => {
    expect(evaluateFormula('2 + 3 * 4', {})).toBe(14);
    expect(evaluateFormula('(a + b) * 2 ^ 3', { a: 2, b: 3 })).toBe(40);
    expect(evaluateFormula('max(10, min(50, x * 1.5))', { x: 20 })).toBe(30);
    expect(evaluateFormula('clamp(v, 0, 100)', { v: 135 })).toBe(100);
    expect(evaluateFormula('100 / zero', { zero: 0 })).toBe(0);
    expect(() => evaluateFormula('window.alert(1)', {})).toThrow();
    expect(() => evaluateFormula('1; process.exit()', {})).toThrow();
  });

  it('parses weighted_matrix, formula_calculator, and flashcard_deck payloads cleanly', () => {
    const matrix = parseInteractivePayload(
      {
        widgetType: 'weighted_matrix',
        title: '数据库选型矩阵',
        dimensions: [
          { key: 'perf', label: '性能', defaultWeight: 50 },
          { key: 'cost', label: '成本', defaultWeight: 50 },
        ],
        options: [
          { name: 'SQLite', scores: { perf: 88, cost: 95 } },
          { name: 'Postgres', scores: { perf: 95, cost: 72 } },
        ],
      },
      'fallback',
    );
    expect(matrix.widgetType).toBe('weighted_matrix');
    expect(matrix.customConfig?.matrix?.dimensions).toHaveLength(2);
    expect(matrix.customConfig?.matrix?.options).toHaveLength(2);

    const calc = parseInteractivePayload(
      {
        widgetType: 'formula_calculator',
        title: 'Token 成本模拟器',
        inputs: [
          { key: 'tokensK', label: '每日用量', min: 10, max: 1000, step: 10, defaultValue: 100, unit: 'K' },
          { key: 'price', label: '单价', min: 1, max: 50, step: 1, defaultValue: 5, unit: '元' },
        ],
        outputs: [{ label: '月度成本', formula: 'tokensK * price * 30 / 1000', unit: '元', decimals: 1 }],
      },
      'fallback',
    );
    expect(calc.widgetType).toBe('formula_calculator');
    expect(calc.state.tokensK).toBe(100);

    const deck = parseInteractivePayload(
      {
        widgetType: 'flashcard_deck',
        title: '论文复习抽认卡',
        flashcards: [
          { front: '什么是 KV Cache？', back: '缓存注意力机制中的 Key 和 Value 张量以加速自回归解码。' },
        ],
      },
      'fallback',
    );
    expect(deck.widgetType).toBe('flashcard_deck');
    expect(deck.customConfig?.deck?.cards).toHaveLength(1);
  });

  it('crafts and applies flashcard_deck, formula_calculator, and weighted_matrix via AI proposal end-to-end', async () => {
    let db = buildSeedDb();
    const sampleCards = db.cards.slice(0, 3);

    const localFlash = craftLocally({
      prompt: '把这些卡片生成主动回忆抽认卡',
      cards: sampleCards,
      output: 'interactive',
      settings: { mode: 'local', apiKey: '', model: '' },
    });
    expect(localFlash.cardType).toBe('interactive');
    if (localFlash.cardType === 'interactive') {
      expect(localFlash.payload.widgetType).toBe('flashcard_deck');
      expect(localFlash.payload.customConfig?.deck?.cards.length).toBe(3);
    }

    const turn = await runCompanionTurn({
      db,
      context: {
        activeTab: 'cards',
        currentLibraryId: db.libraries[0].id,
        currentFolderId: null,
        currentViewId: null,
        selectedCardIds: sampleCards.map((c) => c.id),
        openEditorCardId: null,
      },
      scope: 'selected',
      history: [],
      userText: '帮我基于选中的卡片生成一个多维加权矩阵交互卡',
      settings: { mode: 'local', apiKey: '', model: '' },
    });

    expect(turn.proposals.length).toBe(1);
    const applied = applyAiProposalToDb(db, turn.proposals[0], {
      defaultLibraryId: db.libraries[0].id,
    });
    expect(applied.changed).toBe(true);
    expect(applied.createdCardIds).toHaveLength(1);
    db = applied.db;

    const created = db.cards.find((c) => c.id === applied.createdCardIds[0]);
    expect(created && isInteractiveCard(created)).toBe(true);
    if (created && isInteractiveCard(created)) {
      expect(created.payload.widgetType).toBe('weighted_matrix');
      expect(created.payload.customConfig?.matrix?.dimensions.length).toBe(3);
    }
    expect(checkInvariants(db)).toEqual([]);
    // Verify normalizeDb preserves generic widgetType & customConfig across reload
    const reloaded = normalizeDb(JSON.parse(JSON.stringify(db)));
    const reloadedCard = reloaded.cards.find((c) => c.id === applied.createdCardIds[0]);
    expect(reloadedCard && isInteractiveCard(reloadedCard)).toBe(true);
    if (reloadedCard && isInteractiveCard(reloadedCard)) {
      expect(reloadedCard.payload.widgetType).toBe('weighted_matrix');
      expect(reloadedCard.payload.customConfig?.matrix?.dimensions.length).toBe(3);
    }
  });
});
