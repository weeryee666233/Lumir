import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { runCompanionTurn } from '@/ai/companion';
import { searchPdfTextPages } from '@/lib/pdf';

describe('P1-3 PDF Text Search & AI Page Citations', () => {
  const samplePages = [
    'Chapter 1 Introduction to Spatial Knowledge Management and Local-First Architecture.',
    'Chapter 2 Attention Mechanism and Transformer Scaling Laws for Long Context Inference.',
    'Chapter 3 KV Cache Compression and FP8 Quantization reduces GPU VRAM consumption by 50%.',
    'Chapter 4 Conclusion and Future Roadmap for Interactive Knowledge Cards.',
  ];

  it('prioritizes keyword-matching PDF pages and current reading window', () => {
    const hits = searchPdfTextPages(samplePages, 'KV Cache FP8 VRAM', 1, 3);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].page).toBe(3);
    expect(hits.some((h) => h.page === 1 && h.isCurrentWindow)).toBe(true);
  });

  it('returns clickable [[pdf:page]] citations in local companion when pdfPages are provided', async () => {
    const db = buildSeedDb();
    const res = await runCompanionTurn({
      db,
      context: {
        activeTab: 'views',
        currentLibraryId: db.libraries[0].id,
        currentFolderId: null,
        currentViewId: null,
        selectedCardIds: [],
        openEditorCardId: null,
        activePdfPage: 3,
        pdfPages: samplePages,
      },
      scope: 'current',
      history: [],
      userText: '帮我查一下 FP8 Quantization 在第几页？',
      settings: { mode: 'local', apiKey: '', model: '' },
    });

    expect(res.content).toContain('[[pdf:3]]');
    expect(res.content).toContain('FP8 Quantization');
  });
});
