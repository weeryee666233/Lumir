import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { updateCardDoc } from '@/domain/ops';
import {
  blocksFromMarkdown,
  markdownFromBlocks,
  normalizeRichDoc,
  plainTextFromBlocks,
} from '@/domain/richdoc';
import { extractDocCardRefs, selectCardBacklinks } from '@/domain/selectors';
import { isNoteCard } from '@/domain/types';

describe('P1-4 Card Links, Transclusion & Backlinks', () => {
  it('round-trips [[label|card:id]] inline links and ![[label|card:id]] embeds through Markdown', () => {
    const md = [
      '请参考 [[GPU 显存估算|card:crd_target_1]] 的实验结果。',
      '',
      '![[核心架构笔记|card:crd_target_2]]',
    ].join('\n');

    const blocks = blocksFromMarkdown(md);
    const normalized = normalizeRichDoc({ version: 1, blocks });

    expect(plainTextFromBlocks(normalized.blocks)).toContain('GPU 显存估算');
    expect(plainTextFromBlocks(normalized.blocks)).toContain('核心架构笔记');

    const refs = extractDocCardRefs(normalized);
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({ cardId: 'crd_target_1', kind: 'inline' });
    expect(refs[1]).toMatchObject({ cardId: 'crd_target_2', kind: 'embed' });

    const serialized = markdownFromBlocks(normalized.blocks);
    expect(serialized).toContain('[[GPU 显存估算|card:crd_target_1]]');
    expect(serialized).toContain('![[核心架构笔记|card:crd_target_2]]');
  });

  it('aggregates card mentions, view locations, and bindings in selectCardBacklinks', () => {
    let db = buildSeedDb();
    const noteCards = db.cards.filter(isNoteCard);
    expect(noteCards.length).toBeGreaterThanOrEqual(3);

    const target = noteCards[0];
    const sourceA = noteCards[1];
    const sourceB = noteCards[2];

    db = updateCardDoc(db, sourceA.id, [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '这里引用了 ' },
          { type: 'cardLink', props: { cardId: target.id, label: '目标卡' } },
          { type: 'text', text: ' 的结论。' },
        ],
      },
    ]);
    db = updateCardDoc(db, sourceB.id, [
      {
        type: 'cardEmbed',
        props: { cardId: target.id, label: '目标卡', collapsed: false },
      },
    ]);

    const backlinks = selectCardBacklinks(db, target.id);
    expect(backlinks.mentions.map((m) => m.sourceCard.id)).toEqual(
      expect.arrayContaining([sourceA.id, sourceB.id]),
    );
    expect(backlinks.mentions.find((m) => m.sourceCard.id === sourceA.id)?.kind).toBe('inline');
    expect(backlinks.mentions.find((m) => m.sourceCard.id === sourceB.id)?.kind).toBe('embed');
    expect(backlinks.totalCount).toBe(
      backlinks.mentions.length + backlinks.locations.length + backlinks.boundCards.length,
    );
  });
});
