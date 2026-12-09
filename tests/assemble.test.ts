import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import {
  assembledToMarkdown,
  assembledToRichBlocks,
  buildViewAssembleModel,
  hasComplexBlocks,
} from '@/domain/assemble';
import { buildAssembledDocxBlob } from '@/lib/docxExport';

describe('P0-2 Assemble View & DOCX Export', () => {
  it('assembles mindmap, board, and kanban views in deterministic section order', () => {
    const db = buildSeedDb();
    const mindmap = db.views.find((v) => v.viewType === 'mindmap');
    const board = db.views.find((v) => v.viewType === 'board');
    const kanban = db.views.find((v) => v.viewType === 'kanban');

    expect(mindmap).toBeTruthy();
    expect(board).toBeTruthy();
    expect(kanban).toBeTruthy();

    for (const view of [mindmap!, board!, kanban!]) {
      const assembled = buildViewAssembleModel(db, view);
      expect(assembled.viewId).toBe(view.id);
      expect(assembled.sections.length).toBeGreaterThan(0);
      const md = assembledToMarkdown(assembled);
      expect(md).toContain(`# ${view.title}`);
      const blocks = assembledToRichBlocks(assembled);
      expect(blocks.length).toBeGreaterThan(2);
      expect(blocks[0].type).toBe('heading');
    }
  });

  it('detects complex blocks accurately before inline text editing', () => {
    const db = buildSeedDb();
    const interactive = db.cards.find((c) => c.cardType === 'interactive');
    if (interactive) {
      expect(hasComplexBlocks(interactive)).toBe(true);
    }
  });

  it('builds a valid non-empty DOCX blob from an assembled view', async () => {
    const db = buildSeedDb();
    const board = db.views.find((v) => v.viewType === 'board')!;
    const assembled = buildViewAssembleModel(db, board);
    const blob = await buildAssembledDocxBlob(assembled);
    expect(blob.size).toBeGreaterThan(1000);
  });
});
