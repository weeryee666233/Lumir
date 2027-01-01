import { describe, expect, it } from 'vitest';
import {
  buildResearchPreviewAtlas,
  detectSeedIdentifier,
  parseArxivAtomFeed,
  researchItemToCardDraft,
  type ResearchItem,
  type ResearchSession,
} from '@lumir/core/extensions/research-atlas/researchAtlas';
import { isModuleEnabled } from '@lumir/core/domain/modules';

describe('Mobile Research Atlas 双端共享内核对齐校验', () => {
  it('默认关闭且共享核心算法输出一致的预览版图与卡片草稿', () => {
    expect(isModuleEnabled(undefined, 'research_atlas')).toBe(false);
    expect(detectSeedIdentifier('https://arxiv.org/abs/2401.00001')).toEqual({
      kind: 'arxiv',
      value: '2401.00001',
    });

    const parsed = parseArxivAtomFeed(`
      <feed>
        <entry>
          <id>http://arxiv.org/abs/2401.00001v1</id>
          <published>2024-01-01T00:00:00Z</published>
          <title>Mobile Knowledge Graphs</title>
          <summary>Compact semantic mapping for mobile knowledge management.</summary>
          <author><name>Jane Doe</name></author>
          <category term="cs.HC" />
        </entry>
      </feed>
    `);
    expect(parsed).toHaveLength(1);

    const items: ResearchItem[] = [
      { ...parsed[0], openAlexId: 'W1', citationCount: 50, referencedIds: ['W2'], role: 'seed', isSeed: true },
      {
        id: 'res_2',
        kind: 'paper',
        title: 'Foundations of Personal Knowledge Graphs',
        authors: ['John Smith'],
        year: 2021,
        citationCount: 200,
        abstract: 'Foundational survey on personal knowledge graphs and semantic clustering.',
        url: 'https://example.org/pkg',
        openAlexId: 'W2',
        sourceProvider: 'openalex',
        concepts: ['Knowledge Graph'],
        referencedIds: [],
        role: 'prior',
      },
    ];
    const session: ResearchSession = {
      id: 'rs_mobile',
      query: 'Mobile Knowledge Graphs',
      mode: 'academic',
      provider: 'auto',
      seedItemId: items[0].id,
      items,
      providersUsed: ['OpenAlex', 'arXiv'],
      warnings: [],
      fetchedAt: Date.now(),
    };

    const preview = buildResearchPreviewAtlas(session);
    expect(preview.atlas.nodes).toHaveLength(2);
    expect(preview.citationEdges).toHaveLength(1);

    const draft = researchItemToCardDraft(items[0], { batchItems: items });
    expect(draft.markdown).toContain('[[Foundations of Personal Knowledge Graphs]]');
    expect(draft.properties.arxivId).toBe('2401.00001');
  });
});
