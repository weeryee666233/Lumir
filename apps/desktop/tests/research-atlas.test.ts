import { describe, expect, it } from 'vitest';
import {
  buildResearchPreviewAtlas,
  collectImportedResearchKeys,
  dedupeResearchItems,
  detectSeedIdentifier,
  isResearchItemImported,
  loadResearchConfig,
  parseArxivAtomFeed,
  parseDuckDuckGoHtml,
  reconstructOpenAlexAbstract,
  researchItemToCardDraft,
  runResearchSearch,
  saveResearchConfig,
  synthesizeResearchOverview,
  type ResearchHttpTransport,
  type ResearchItem,
  type ResearchSession,
} from '@lumir/core/extensions/research-atlas/researchAtlas';
import { emptyDb, insertCard, makeRichNoteCard } from '@lumir/core/domain/ops';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import { isModuleEnabled, isShortcutCommandVisible } from '@lumir/core/domain/modules';

describe('Research Atlas 核心引擎（Connected Papers × Knowledge Atlas）', () => {
  it('模块默认关闭且命令入口受开关控制', () => {
    expect(isModuleEnabled(undefined, 'research_atlas')).toBe(false);
    expect(isShortcutCommandVisible({} as never, 'cmd-research-atlas')).toBe(false);
    expect(isShortcutCommandVisible({ modules: { research_atlas: true } } as never, 'cmd-research-atlas')).toBe(true);
  });

  it('正确识别 DOI / arXiv ID / OpenAlex ID 种子文献标识', () => {
    expect(detectSeedIdentifier('https://doi.org/10.48550/arXiv.1706.03762')).toEqual({
      kind: 'doi',
      value: '10.48550/arxiv.1706.03762',
    });
    expect(detectSeedIdentifier('https://arxiv.org/abs/2307.09288v2')).toEqual({
      kind: 'arxiv',
      value: '2307.09288',
    });
    expect(detectSeedIdentifier('1706.03762')).toEqual({
      kind: 'arxiv',
      value: '1706.03762',
    });
    expect(detectSeedIdentifier('https://openalex.org/W2626778328')).toEqual({
      kind: 'openalex',
      value: 'W2626778328',
    });
    expect(detectSeedIdentifier('Retrieval-Augmented Generation')).toBeNull();
  });

  it('正确还原 OpenAlex 倒排索引摘要', () => {
    const text = reconstructOpenAlexAbstract({
      Attention: [0],
      is: [1],
      all: [2],
      you: [3],
      'need.': [4],
    });
    expect(text).toBe('Attention is all you need.');
  });

  it('正确解析 arXiv Atom XML 订阅源', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>http://arxiv.org/abs/1706.03762v7</id>
          <published>2017-06-12T17:57:34Z</published>
          <title>Attention Is All You Need</title>
          <summary>The dominant sequence transduction models are based on complex recurrent networks.</summary>
          <author><name>Ashish Vaswani</name></author>
          <author><name>Noam Shazeer</name></author>
          <category term="cs.CL" />
          <category term="cs.LG" />
        </entry>
      </feed>`;
    const items = parseArxivAtomFeed(sampleXml);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Attention Is All You Need');
    expect(items[0].year).toBe(2017);
    expect(items[0].arxivId).toBe('1706.03762');
    expect(items[0].pdfUrl).toBe('https://arxiv.org/pdf/1706.03762.pdf');
    expect(items[0].authors).toEqual(['Ashish Vaswani', 'Noam Shazeer']);
    expect(items[0].concepts).toContain('cs.CL');
  });

  it('正确解析 DuckDuckGo HTML 结果并还原真实目标链接', () => {
    const html = `
      <div class="result results_links">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.inkandswitch.com%2Flocal-first%2F">Local-First Software</a>
        <a class="result__snippet">You own your data, in spite of the cloud (2019).</a>
      </div>`;
    const items = parseDuckDuckGoHtml(html, 5);
    expect(items).toHaveLength(1);
    expect(items[0].url).toBe('https://www.inkandswitch.com/local-first/');
    expect(items[0].venue).toBe('inkandswitch.com');
    expect(items[0].year).toBe(2019);
  });

  it('跨源去重合并 OpenAlex 被引数与 arXiv PDF 链接', () => {
    const oaItem: ResearchItem = {
      id: 'res_oa_1',
      kind: 'paper',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani'],
      year: 2017,
      citationCount: 120000,
      abstract: 'Short abstract.',
      url: 'https://arxiv.org/abs/1706.03762',
      arxivId: '1706.03762',
      openAlexId: 'W2626778328',
      sourceProvider: 'openalex',
      concepts: ['Transformer'],
      referencedIds: ['W100', 'W200'],
      role: 'seed',
      isSeed: true,
    };
    const axItem: ResearchItem = {
      id: 'res_ax_1',
      kind: 'paper',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      year: 2017,
      citationCount: 0,
      abstract: 'A much longer and richer abstract from arXiv feed describing self-attention mechanisms.',
      url: 'https://arxiv.org/abs/1706.03762',
      pdfUrl: 'https://arxiv.org/pdf/1706.03762.pdf',
      arxivId: '1706.03762',
      sourceProvider: 'arxiv',
      concepts: ['cs.CL'],
      referencedIds: [],
      role: 'related',
    };
    const merged = dedupeResearchItems([oaItem, axItem]);
    expect(merged).toHaveLength(1);
    expect(merged[0].citationCount).toBe(120000);
    expect(merged[0].pdfUrl).toBe('https://arxiv.org/pdf/1706.03762.pdf');
    expect(merged[0].abstract).toContain('self-attention');
    expect(merged[0].isSeed).toBe(true);
  });

  it('临时预览知识地图：构建引用边、文献耦合、发表年份映射与被引尺寸且不污染主库', async () => {
    const items: ResearchItem[] = [
      {
        id: 'res_seed',
        kind: 'paper',
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani'],
        year: 2017,
        venue: 'NeurIPS',
        citationCount: 120000,
        abstract: 'Transformer architecture based solely on self attention mechanisms for sequence modeling.',
        url: 'https://arxiv.org/abs/1706.03762',
        pdfUrl: 'https://arxiv.org/pdf/1706.03762.pdf',
        arxivId: '1706.03762',
        openAlexId: 'W1000',
        sourceProvider: 'openalex',
        concepts: ['Transformer', 'Self-Attention'],
        referencedIds: ['W900', 'W901'],
        role: 'seed',
        isSeed: true,
      },
      {
        id: 'res_prior',
        kind: 'paper',
        title: 'Neural Machine Translation by Jointly Learning to Align and Translate',
        authors: ['Dzmitry Bahdanau'],
        year: 2014,
        venue: 'ICLR',
        citationCount: 35000,
        abstract: 'Attention alignment mechanism for neural machine translation sequence models.',
        url: 'https://arxiv.org/abs/1409.0473',
        openAlexId: 'W900',
        sourceProvider: 'openalex',
        concepts: ['Attention', 'Machine Translation'],
        referencedIds: ['W800'],
        role: 'prior',
      },
      {
        id: 'res_deriv_1',
        kind: 'paper',
        title: 'BERT: Pre-training of Deep Bidirectional Transformers',
        authors: ['Jacob Devlin'],
        year: 2019,
        venue: 'NAACL',
        citationCount: 95000,
        abstract: 'Bidirectional Transformer pretraining for language understanding tasks.',
        url: 'https://arxiv.org/abs/1810.04805',
        openAlexId: 'W2000',
        sourceProvider: 'openalex',
        concepts: ['Transformer', 'Pretraining'],
        referencedIds: ['W1000', 'W900', 'W901'],
        role: 'derivative',
      },
      {
        id: 'res_deriv_2',
        kind: 'paper',
        title: 'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks',
        authors: ['Patrick Lewis'],
        year: 2020,
        venue: 'NeurIPS',
        citationCount: 12000,
        abstract: 'Combining dense retrieval with pretrained seq2seq Transformer generators.',
        url: 'https://arxiv.org/abs/2005.11401',
        openAlexId: 'W3000',
        sourceProvider: 'openalex',
        concepts: ['RAG', 'Transformer'],
        referencedIds: ['W1000', 'W900', 'W901'],
        role: 'derivative',
      },
    ];

    const session: ResearchSession = {
      id: 'rs_test',
      query: 'Transformer Attention',
      mode: 'academic',
      provider: 'openalex',
      seedItemId: 'res_seed',
      items,
      providersUsed: ['OpenAlex'],
      warnings: [],
      fetchedAt: Date.now(),
    };

    const preview = buildResearchPreviewAtlas(session);
    expect(preview.atlas.nodes).toHaveLength(4);
    expect(preview.stats.minYear).toBe(2014);
    expect(preview.stats.maxYear).toBe(2020);
    expect(preview.citationEdges.some((e) => e.kind === 'citation')).toBe(true);
    expect(preview.citationEdges.some((e) => e.kind === 'coupling')).toBe(true);

    const priorNode = preview.atlas.nodes.find((n) => n.id === 'res_prior')!;
    const latestNode = preview.atlas.nodes.find((n) => n.id === 'res_deriv_2')!;
    const seedNode = preview.atlas.nodes.find((n) => n.id === 'res_seed')!;
    expect(priorNode.recencyNorm).toBe(0);
    expect(latestNode.recencyNorm).toBe(1);
    expect(seedNode.radius).toBeGreaterThan(latestNode.radius);

    // 导出卡片草稿自动带引用双链与元数据属性
    const draft = researchItemToCardDraft(items[2], { topicQuery: 'Transformer', batchItems: items });
    expect(draft.markdown).toContain('[[Attention Is All You Need]]');
    expect(draft.properties.year).toBe(2019);
    expect(draft.properties.citations).toBe(95000);

    // 查重检测：入库后能正确识别已入库状态
    let db = emptyDb();
    const card = makeRichNoteCard({
      libraryId: UNCATEGORIZED_LIB_ID,
      markdown: draft.markdown,
      properties: draft.properties,
    });
    db = insertCard(db, card);
    const keys = collectImportedResearchKeys(db);
    expect(isResearchItemImported(items[2], keys)).toBe(true);
    expect(isResearchItemImported(items[3], keys)).toBe(false);

    // 离线领域综述生成（无 AI Key 自动降级）
    const overview = await synthesizeResearchOverview(session, preview);
    expect(overview.usedRemoteAi).toBe(false);
    expect(overview.markdown).toContain('[[Attention Is All You Need]]');
  });

  it('runResearchSearch 支持依赖注入传输层并聚合学术与百科结果', async () => {
    const mockTransport: ResearchHttpTransport = async (req) => {
      if (req.url.includes('api.openalex.org/works')) {
        return {
          status: 200,
          body: JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W4001',
                display_name: 'CRDTs for Local-First Software',
                publication_year: 2021,
                cited_by_count: 180,
                abstract_inverted_index: { Conflict: [0], free: [1], sync: [2] },
                referenced_works: [],
                authorships: [{ author: { display_name: 'Martin Kleppmann' } }],
              },
            ],
          }),
        };
      }
      if (req.url.includes('export.arxiv.org')) {
        return { status: 200, body: '<feed></feed>' };
      }
      if (req.url.includes('wikipedia.org')) {
        return {
          status: 200,
          body: JSON.stringify({
            query: {
              pages: {
                '1': {
                  pageid: 1,
                  title: 'Conflict-free replicated data type',
                  extract: 'A CRDT is a data structure replicated across multiple computers.',
                  fullurl: 'https://en.wikipedia.org/wiki/CRDT',
                  touched: '2025-01-01T00:00:00Z',
                },
              },
            },
          }),
        };
      }
      return { status: 200, body: '' };
    };

    const res = await runResearchSearch({
      query: 'CRDT local-first',
      mode: 'hybrid',
      transport: mockTransport,
    });
    expect(res.items.length).toBeGreaterThanOrEqual(2);
    expect(res.items.some((i) => i.kind === 'paper')).toBe(true);
    expect(res.items.some((i) => i.kind === 'web')).toBe(true);
  });

  it('本机搜索 API 配置读写隔离且过滤空字符串', () => {
    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => mem.set(k, v),
      removeItem: (k: string) => mem.delete(k),
      clear: () => mem.clear(),
      key: () => null,
      length: 0,
    } as unknown as Storage;

    saveResearchConfig({ tavilyApiKey: '  tvly-123  ', bochaApiKey: '   ' }, fakeStorage);
    const loaded = loadResearchConfig(fakeStorage);
    expect(loaded).toEqual({ tavilyApiKey: 'tvly-123' });
  });
});
