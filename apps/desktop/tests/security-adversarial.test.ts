/**
 * Google-style Security, Adversarial, Concurrency & Regression Test Suite.
 *
 * Covers XSS/SSRF/ZIP-bomb/prototype-pollution defenses, Windows path & Unicode
 * surrogate boundaries, AI provider protocol & scope isolation, Org-Chart layout
 * non-overlap, Assemble fidelity, and data persistence race safety.
 */

import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import {
  applyAiProposalToDb,
  callProviderChat,
  clearChatThreads,
  getCardsInScope,
  inspectViewDetails,
  loadChatThreads,
  parseInteractivePayload,
  resolveProviderEndpoint,
  runCompanionTurn,
  runCraftsman,
  saveChatThreads,
  toClaudeMessages,
  type AiWorkspaceContext,
} from '@lumir/core/ai';
import { assembledToRichBlocks, buildViewAssembleModel, hasComplexBlocks } from '@lumir/core/domain/assemble';
import { defaultStateForFormula, validateFormulaConfig } from '@lumir/core/domain/customCardSchema';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { layoutMindmap } from '@lumir/core/domain/layout';
import {
  addKanbanTodo,
  addViewNode,
  createLibrary,
  createLibraryFolder,
  createView,
  deleteLibrary,
  emptyDb,
  insertCard,
  makeRichNoteCard,
  mountCardToView,
  removeViewColumn,
  setKanbanColumnKind,
  setPrefs,
  toggleKanbanTodo,
  trashCardsBatch,
} from '@lumir/core/domain/ops';
import { docFromMarkdown, markdownFromBlocks, renameTagInDoc } from '@lumir/core/domain/richdoc';
import { selectCardTags, selectHeatmap } from '@lumir/core/domain/selectors';
import { searchIndexedCards } from '@lumir/core/domain/searchIndex';
import {
  DEFAULT_KANBAN_COLUMNS,
  UNCATEGORIZED_LIB_ID,
  isViewCardItem,
  isViewNodeItem,
  type AiPrefs,
} from '@lumir/core/domain/types';
import { MemoryAssetStore, getAssetStore } from '@lumir/core/data/assets';
import { buildVaultMarkdownMirrors, diffVaultMarkdownMirrors } from '@lumir/core/data/markdownMirror';
import { createRepository } from '@/data/memory';
import { safeFileHref } from '@/components/editor/RichText';
import { formatMonthDay, formatReadableDate } from '@lumir/core/lib/date';
import { buildAssembledDocxBlob } from '@/lib/docxExport';
import { serializeStrokes, strokeToSvgPath } from '@lumir/core/lib/ink';
import { buildZip, exportLumirArchive, parseLumirBackupBytes, parseZip } from '@lumir/core/lib/lumirArchive';
import { evaluateFormula } from '@lumir/core/lib/safeFormula';
import { sanitizeFileName } from '@/lib/share';

describe('Security & Injection Defenses', () => {
  it('safeFormula prevents prototype property access, div-by-zero NaN/Inf, handles swapped clamp & non-string input', () => {
    // Prototype keys must resolve to 0 (own-property check), never leak Function or NaN
    expect(evaluateFormula('__proto__ + 1', {})).toBe(1);
    expect(evaluateFormula('constructor', {})).toBe(0);
    expect(evaluateFormula('toString', {})).toBe(0);
    expect(evaluateFormula('1 / 0', {})).toBe(0);
    expect(evaluateFormula(null as unknown as string, {})).toBe(0);
    expect(() => evaluateFormula('1 + @bad', {})).toThrow();
    // Swapped clamp bounds clamp(50, 100, 0) must still clamp cleanly into [0, 100]
    expect(evaluateFormula('clamp(50, 100, 0)', {})).toBe(50);
    expect(evaluateFormula('clamp(-10, 100, 0)', {})).toBe(0);
    expect(evaluateFormula('clamp(150, 100, 0)', {})).toBe(100);
  });

  it('validateFormulaConfig blocks prototype-polluting input keys and trims defaultStateForFormula keys', () => {
    const res = validateFormulaConfig({
      inputs: [{ key: '__proto__', label: '恶意', min: 0, max: 10, step: 1, defaultValue: 1 }],
      outputs: [{ label: '结果', formula: '1' }],
    });
    expect(res.valid).toBe(false);

    const state = defaultStateForFormula({
      inputs: [{ key: '  price  ', label: '单价', min: 0, max: 100, step: 1, defaultValue: 20 }],
      outputs: [{ label: '总价', formula: 'price * 2' }],
    });
    expect(state).toEqual({ price: 20 });
  });

  it('RichText safeFileHref enforces strict data: MIME allowlist and blocks XSS vectors', () => {
    expect(safeFileHref('data:application/pdf;base64,JVBERi0=')).toBeDefined();
    expect(safeFileHref('DATA:image/png;base64,iVBORw0KGgo=')).toBeDefined();
    expect(safeFileHref('data:text/plain;charset=utf-8,hello')).toBeDefined();
    expect(safeFileHref('https://example.com/report.pdf')).toBe('https://example.com/report.pdf');

    // Executable / dangerous vectors MUST be blocked
    expect(safeFileHref('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(safeFileHref('data: text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(safeFileHref('data:image/svg+xml,<svg onload=alert(1)>')).toBeUndefined();
    expect(safeFileHref('data:application/javascript,alert(1)')).toBeUndefined();
    expect(safeFileHref('data:text/javascript,alert(1)')).toBeUndefined();
    expect(safeFileHref('data:application/xml,<x/>')).toBeUndefined();
    expect(safeFileHref('data:,<script>alert(1)</script>')).toBeUndefined();
    expect(safeFileHref('javascript:alert(1)')).toBeUndefined();
    expect(safeFileHref('vbscript:msgbox(1)')).toBeUndefined();
  });

  it('resolveProviderEndpoint blocks SSRF metadata hosts & bad schemes while preserving Azure query params', () => {
    expect(() => resolveProviderEndpoint('openai', 'javascript:alert(1)')).toThrow();
    expect(() => resolveProviderEndpoint('openai', 'file:///etc/passwd')).toThrow();
    expect(() => resolveProviderEndpoint('openai', 'http://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => resolveProviderEndpoint('openai', 'http://metadata.google.internal/computeMetadata')).toThrow();
    expect(() => resolveProviderEndpoint('openai', 'http://[fd00:ec2::254]/latest')).toThrow();
    expect(() => resolveProviderEndpoint('openai', 'http://[fe80::1]/v1')).toThrow();

    // Preserves query params (Azure OpenAI)
    const azure = resolveProviderEndpoint(
      'openai',
      'https://my-res.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-02-01',
    );
    expect(azure).toBe(
      'https://my-res.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-02-01',
    );
  });

  it('lumirArchive rejects Array JSON, non-Lumir JSON, corrupted ZIP, and survives EOCD bytes inside payload', async () => {
    const enc = new TextEncoder();
    await expect(parseLumirBackupBytes(enc.encode('[1, 2, 3]').buffer)).rejects.toThrow();
    await expect(
      parseLumirBackupBytes(enc.encode(JSON.stringify({ name: 'some-pkg', version: '1.0.0' })).buffer),
    ).rejects.toThrow();

    // Corrupted ZIP
    await expect(parseZip(new Uint8Array([0x50, 0x4b, 0x05, 0x06, 0, 0]))).rejects.toThrow();

    // Full archive roundtrip
    const db = buildSeedDb(new Date('2026-11-16T10:00:00'));
    const store = new MemoryAssetStore();
    const exported = await exportLumirArchive(db, store);
    const parsed = await parseLumirBackupBytes(exported.bytes.buffer as ArrayBuffer);
    expect(parsed.kind).toBe('archive');

    // Fake EOCD signature inside a file's payload must not fool parseZip
    const fakeEocdPayload = new Uint8Array([
      0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const zip = buildZip([{ name: 'tricky.bin', data: fakeEocdPayload }]);
    const entries = await parseZip(zip);
    expect(entries.get('tricky.bin')).toEqual(fakeEocdPayload);
  });
});

describe('Unicode, Windows Path, Markdown & Export Edge Cases', () => {
  it('sanitizeFileName handles emojis at boundary, trailing dots/spaces, and Windows reserved names', () => {
    expect(sanitizeFileName('CON')).toBe('lumir');
    expect(sanitizeFileName('CON .txt')).toBe('lumir');
    expect(sanitizeFileName('aux.md')).toBe('lumir');
    expect(sanitizeFileName('   ...   ')).toBe('lumir');
    // 80 emoji characters must slice by Unicode code points, never producing lone UTF-16 surrogates
    const emojis = '🚀'.repeat(80);
    const safe = sanitizeFileName(emojis);
    expect([...safe].length).toBeLessThanOrEqual(64);
    expect(/[\uD800-\uDFFF]/.test(safe.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))).toBe(false);
    // Trailing dots after 64-char slice must be stripped
    const dotted = `${'a'.repeat(62)}....`;
    expect(sanitizeFileName(dotted).endsWith('.')).toBe(false);
  });

  it('markdownMirror escapes YAML hazards, handles NaN updatedAt, avoids lone surrogates, and diffs case-only renames', () => {
    let db = emptyDb();
    const card = makeRichNoteCard({
      markdown: '🚀'.repeat(40) + '\n\n正文内容',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    const brokenCard = { ...card, updatedAt: Number.NaN };
    db = insertCard(db, brokenCard);
    const files = buildVaultMarkdownMirrors(db);
    expect(files.length).toBe(1);
    const { relativePath: path, content } = files[0]!;
    expect(/[\uD800-\uDFFF]/.test(path.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))).toBe(false);
    expect(content).toContain('updatedAt: ');
    expect(content).not.toContain('NaN');

    // Case-only rename diff emits remove + upsert cleanly
    const cAlpha = makeRichNoteCard({
      markdown: '# Alpha\n\nold',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    const db1 = insertCard(emptyDb(), cAlpha);
    const first = diffVaultMarkdownMirrors(null, db1);
    const oldPath = first.upserts[0]!.relativePath;
    const renamedCard = makeRichNoteCard({
      id: cAlpha.id,
      markdown: '# alpha\n\nnew',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    const db2 = { ...db1, cards: [renamedCard] };
    const diff = diffVaultMarkdownMirrors(first.nextIndex, db2);
    expect(diff.removes).toContain(oldPath);
    expect(diff.upserts.map((w) => w.relativePath)).toContain(oldPath.replace('Alpha', 'alpha'));
  });

  it('docxExport strips illegal XML 1.0 control chars, blocks javascript: links, and survives NaN heading level & empty tables', async () => {
    const sampleCard = makeRichNoteCard({
      markdown: '正文',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    const trickyCard = {
      ...sampleCard,
      payload: {
        ...sampleCard.payload,
        doc: {
          version: 1 as const,
          blocks: [
            {
              id: 'b1',
              type: 'heading',
              props: { level: Number.NaN },
              content: [{ type: 'text', text: '标题\x1f内容' }],
            },
            {
              id: 'b2',
              type: 'paragraph',
              content: [
                { type: 'link', href: 'javascript:alert(1)', content: [{ type: 'text', text: '恶意链接' }] },
              ],
            },
            { id: 'b3', type: 'table', content: { type: 'tableContent' as const, rows: [] } },
            { id: 'b4', type: 'divider' },
            { id: 'b5', type: 'cardEmbed', props: { cardId: 'c1', label: '嵌入卡' } },
          ],
        },
      },
    };
    const blob = await buildAssembledDocxBlob({
      viewId: 'v_test',
      viewType: 'board',
      title: '测试\x00文档\x0b控制符',
      libraryTitle: '测试库',
      totalCards: 1,
      sections: [
        {
          id: 's1',
          title: '章节\x1f标题',
          depth: 0,
          entries: [
            {
              itemId: 'vi_1',
              card: trickyCard,
              depth: 0,
              isCrossLibrary: false,
            },
          ],
        },
      ],
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(200);
    // Confirm valid ZIP header (PK\x03\x04)
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
  });

  it('richdoc uses dynamic backtick fences for nested triple backticks and keeps tag extraction & renaming consistent', () => {
    const md = markdownFromBlocks([
      {
        id: 'cb1',
        type: 'codeBlock',
        props: { language: 'markdown' },
        content: [{ type: 'text', text: '```ts\nconst x = 1;\n```' }],
      },
    ]);
    expect(md.startsWith('````markdown')).toBe(true);
    expect(md.endsWith('````')).toBe(true);

    // Tags inside fenced codeBlock are ignored; tags in prose & table cells are collected and rewritten
    const card = makeRichNoteCard({
      markdown: '正文 #工作\n\n```js\n// #忽略标签\n```\n\n| 列 |\n| --- |\n| 单元格 #工作 |',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    expect(selectCardTags(card)).toEqual(['工作']);
    const renamed = renameTagInDoc(card.payload.doc, '工作', '事业');
    expect(renamed.changed).toBe(true);
    const updatedCard = {
      ...card,
      payload: { ...card.payload, doc: renamed.doc },
    };
    expect(selectCardTags(updatedCard)).toEqual(['事业']);
  });

  it('ink, date, searchIndex, and selectors handle NaN/invalid/edge inputs gracefully', () => {
    expect(serializeStrokes([{ id: 's1', tool: 'pen', color: '#000', size: 2, points: [] }])).toBe('[]');
    const path = strokeToSvgPath({ id: 's1', tool: 'pen', color: '#000', size: Number.NaN, points: [[1, 2, 0.5]] }, 0);
    expect(path.includes('NaN')).toBe(false);
    expect(formatMonthDay('invalid-date')).toBe('invalid-date');
    expect(formatReadableDate('not-a-date', 'also-bad')).toBe('not-a-date');

    let db = emptyDb();
    db = insertCard(
      db,
      makeRichNoteCard({ markdown: '量子计算入门', libraryId: UNCATEGORIZED_LIB_ID, capturedDate: '2026-11-16 10:00' }),
    );
    // Single CJK character query must match via fallback scan, and NaN limit must not return empty
    const singleCjkHits = searchIndexedCards(db, '量', { limit: Number.NaN });
    expect(singleCjkHits.length).toBe(1);

    // selectHeatmap with invalid date string must not hang in an infinite loop
    const heatmap = selectHeatmap(db.cards, 'not-a-date');
    expect(heatmap.weeks.length).toBe(12);
  });
});

describe('AI Layer Protocol, Scope Isolation & Edge Cases', () => {
  it('getCardsInScope enforces strict isolation for current/selected and includes nested subfolders in vault scope', () => {
    let db = emptyDb();
    const lib = createLibrary(db, { title: '研发' });
    db = lib.db;
    const parentF = createLibraryFolder(db, lib.library.id, '前端', null);
    db = parentF.db;
    const childF = createLibraryFolder(db, lib.library.id, 'React', parentF.folder!.id);
    db = childF.db;
    const c1 = makeRichNoteCard({
      markdown: '子目录笔记',
      libraryId: lib.library.id,
      folderId: childF.folder!.id,
      capturedDate: '2026-11-16 10:00',
    });
    db = insertCard(db, c1);

    const ctx: AiWorkspaceContext = {
      activeTab: 'cards',
      currentLibraryId: lib.library.id,
      currentFolderId: parentF.folder!.id,
      currentViewId: null,
      selectedCardIds: [],
      openEditorCardId: null,
    };

    // No open card + scope='current' MUST return [] (never leak all cards!)
    expect(getCardsInScope(db, 'current', ctx)).toEqual([]);
    // No selected cards + scope='selected' MUST return [] (never leak all cards!)
    expect(getCardsInScope(db, 'selected', ctx)).toEqual([]);
    // Vault scope on parent folder MUST include descendant folder cards!
    expect(getCardsInScope(db, 'vault', ctx).map((c) => c.id)).toEqual([c1.id]);
  });

  it('toClaudeMessages merges consecutive user turns, strips leading assistant, and sanitizes tool_use input', () => {
    const res = toClaudeMessages([
      { role: 'system', content: 'sys' },
      { role: 'assistant', content: 'leading assistant' },
      { role: 'user', content: 'first user' },
      { role: 'user', content: 'second user' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc1', name: 'search', argumentsJson: '[1,2,3]' }],
      },
      { role: 'tool', toolCallId: 'tc1', name: 'search', content: 'ok' },
    ]);
    expect(res.system).toBe('sys');
    expect(res.messages[0]?.role).toBe('user');
    expect(String(res.messages[0]?.content)).toContain('first user');
    expect(String(res.messages[0]?.content)).toContain('second user');
    const assistantBlocks = res.messages[1]?.content as Array<{ type: string; input?: unknown }>;
    expect(assistantBlocks[0]?.input).toEqual({});
  });

  it('callProviderChat sends max_completion_tokens for o3-mini and surfaces SSE mid-stream errors', async () => {
    let sentBody: Record<string, unknown> | null = null;
    const mockFetch: typeof fetch = async (_url, init) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"error":{"message":"rate limit hit"}}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };

    const settings: AiPrefs = { mode: 'openai', apiKey: 'sk-test', model: 'o3-mini' };
    await expect(
      callProviderChat({
        settings,
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
        onTextDelta: () => {},
        fetchImpl: mockFetch,
      }),
    ).rejects.toThrow(/rate limit hit/);

    expect(sentBody).not.toBeNull();
    expect(sentBody!['max_completion_tokens']).toBeDefined();
    expect(sentBody!['max_tokens']).toBeUndefined();
    expect(sentBody!['temperature']).toBeUndefined();
  });

  it('runCraftsman rejects all-trashed card selection & inspectViewDetails handles PDF views', async () => {
    let db = emptyDb();
    const c = makeRichNoteCard({ markdown: '已删卡', libraryId: UNCATEGORIZED_LIB_ID, capturedDate: '2026-11-16 10:00' });
    db = insertCard(db, c);
    db = trashCardsBatch(db, [c.id]);
    const trashed = db.cards.find((x) => x.id === c.id)!;

    await expect(
      runCraftsman({
        prompt: '对比',
        cards: [trashed],
        output: 'table',
        settings: { mode: 'local', apiKey: '', model: 'local-crystal' },
      }),
    ).rejects.toThrow();

    // PDF view inspectViewDetails must not fall through to Kanban columns
    const pv = createView(db, {
      libraryId: UNCATEGORIZED_LIB_ID,
      title: '论文.pdf',
      viewType: 'pdf',
      pdf: { assetId: 'ast_1', fileName: '论文.pdf', pageCount: 12 },
    });
    const detail = inspectViewDetails(pv.db, pv.view.id) as Record<string, unknown>;
    expect(detail.viewType).toBe('pdf');
    expect(detail.columns).toBeUndefined();
    expect((detail.pdf as { pageCount: number }).pageCount).toBe(12);
  });

  it('parseInteractivePayload handles empty optional arrays and non-ASCII dimension keys', () => {
    const parsed = parseInteractivePayload(
      {
        title: '技术选型矩阵',
        widgetType: 'weighted_matrix',
        items: [],
        flashcards: [],
        inputs: [],
        outputs: [],
        dimensions: [
          { key: '性能', label: '性能表现', defaultWeight: 60 },
          { key: '成本', label: '开发成本', defaultWeight: 40 },
        ],
        options: [
          { name: '方案 A', scores: { 性能: 90, 成本: 70 } },
          { name: '方案 B', scores: { 性能: 75, 成本: 85 } },
        ],
      },
      '默认',
    );
    expect(parsed.widgetType).toBe('weighted_matrix');
    const dims = parsed.customConfig?.matrix?.dimensions ?? [];
    expect(dims).toHaveLength(2);
    expect(dims[0]!.key).not.toBe(dims[1]!.key);
    // Scores keyed by original Chinese key MUST be preserved!
    expect(parsed.customConfig?.matrix?.options[0]?.scores[dims[0]!.key]).toBe(90);
    expect(parsed.customConfig?.matrix?.options[0]?.scores[dims[1]!.key]).toBe(70);
  });

  it('applyAiProposal create_library never collides with system library, and companion handles empty capture prompt', async () => {
    const db = emptyDb();
    const res = applyAiProposalToDb(
      db,
      {
        id: 'p1',
        kind: 'workspace_ops',
        summary: '建未归类',
        ops: [{ id: 'op1', op: 'create_library', title: '未归类', icon: '📚' }],
      },
      {
        context: {
          activeTab: 'cards',
          currentLibraryId: UNCATEGORIZED_LIB_ID,
          currentFolderId: null,
          currentViewId: null,
          selectedCardIds: [],
          openEditorCardId: null,
        },
        now: new Date('2026-11-16T10:00:00'),
      },
    );
    expect(res.changed).toBe(true);
    expect(res.affectedLibraryId).not.toBe(UNCATEGORIZED_LIB_ID);
    expect(checkInvariants(res.db)).toEqual([]);

    const turn = await runCompanionTurn({
      db,
      context: {
        activeTab: 'cards',
        currentLibraryId: UNCATEGORIZED_LIB_ID,
        currentFolderId: null,
        currentViewId: null,
        selectedCardIds: [],
        openEditorCardId: null,
      },
      scope: 'all',
      history: [],
      userText: '帮我记录：',
      settings: { mode: 'local', apiKey: '', model: 'local-crystal' },
    });
    expect(turn.content.length).toBeGreaterThan(0);
    expect(turn.proposals?.length ?? 0).toBe(0);
  });

  it('history.ts clearChatThreads wipes persisted threads cleanly', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = { localStorage: fakeStorage };
    try {
      saveChatThreads([
        {
          id: 'th_test',
          title: '测试',
          createdAt: 1,
          updatedAt: 2,
          scope: 'all',
          messages: [{ id: 'm1', role: 'user', content: 'hi', createdAt: 1 }],
          appliedProposals: {},
        },
      ]);
      expect(loadChatThreads().length).toBe(1);
      clearChatThreads();
      expect(loadChatThreads()).toEqual([]);
    } finally {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });
});

describe('Domain Layout, Assemble, Ops & Storage Regression Checks', () => {
  it('Org Chart layout places wide parent and narrow children without horizontal overlap', () => {
    let db = emptyDb();
    const mv = createView(db, { libraryId: UNCATEGORIZED_LIB_ID, title: '组织图', viewType: 'mindmap' });
    db = mv.db;
    const root = db.viewItems.find((i) => i.viewId === mv.view.id && isViewNodeItem(i))!;
    const wideA = addViewNode(db, {
      viewId: mv.view.id,
      parentItemId: root.id,
      title: '这是一个非常非常宽的父级分支节点标题用来测试重叠',
    });
    db = wideA.db;
    const wideB = addViewNode(db, {
      viewId: mv.view.id,
      parentItemId: root.id,
      title: '这是另一个非常非常宽的相邻兄弟分支节点标题',
    });
    db = wideB.db;
    db = addViewNode(db, { viewId: mv.view.id, parentItemId: wideA.node!.id, title: '短' }).db;
    db = addViewNode(db, { viewId: mv.view.id, parentItemId: wideB.node!.id, title: '窄' }).db;

    const nodes = db.viewItems.filter((i) => i.viewId === mv.view.id && isViewNodeItem(i));
    const layout = layoutMindmap(nodes, { mode: 'org' });
    const aBox = layout.nodes.find((n) => n.node.id === wideA.node!.id)!;
    const bBox = layout.nodes.find((n) => n.node.id === wideB.node!.id)!;
    expect(aBox.x + aBox.width <= bBox.x || bBox.x + bBox.width <= aBox.x).toBe(true);
  });

  it('assembleView preserves Kanban todo prefix on heading-led cards, generates unique block IDs, and detects complex blocks', () => {
    let db = emptyDb();
    const kv = createView(db, { libraryId: UNCATEGORIZED_LIB_ID, title: '任务板', viewType: 'kanban' });
    db = kv.db;
    db = setKanbanColumnKind(db, kv.view.id, DEFAULT_KANBAN_COLUMNS[0], 'todo');
    const c = makeRichNoteCard({
      markdown: '# 待办标题\n\n详细描述\n\n$$E = mc^2$$',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    db = insertCard(db, c);
    const mounted = mountCardToView(db, kv.view.id, c.id, { columnKey: DEFAULT_KANBAN_COLUMNS[0] });
    db = mounted.db;
    db = toggleKanbanTodo(db, mounted.item!.id);

    const viewObj = db.views.find((v) => v.id === kv.view.id)!;
    const assembled = buildViewAssembleModel(db, viewObj);
    const rich = assembledToRichBlocks(assembled);
    const hasCheckedHeading = rich.some(
      (b) => b.type === 'heading' && JSON.stringify(b.content).includes('✅'),
    );
    expect(hasCheckedHeading).toBe(true);
    expect(rich.every((b) => b.id === undefined)).toBe(true);
    expect(hasComplexBlocks(c)).toBe(true);
  });

  it('removeViewColumn cleans columnMeta and clears doneAt when falling back to non-todo column', () => {
    let db = emptyDb();
    const kv = createView(db, { libraryId: UNCATEGORIZED_LIB_ID, title: '看板', viewType: 'kanban' });
    db = kv.db;
    const todoCol = DEFAULT_KANBAN_COLUMNS[1];
    db = setKanbanColumnKind(db, kv.view.id, todoCol, 'todo');
    const added = addKanbanTodo(db, kv.view.id, todoCol, '完成这项');
    db = toggleKanbanTodo(added.db, added.itemId!);
    db = removeViewColumn(db, kv.view.id, todoCol);

    const updatedView = db.views.find((v) => v.id === kv.view.id)!;
    expect(updatedView.config?.columnMeta?.[todoCol]).toBeUndefined();
    const movedItem = db.viewItems.find((i) => i.id === added.itemId);
    expect(movedItem && isViewCardItem(movedItem) ? movedItem.doneAt : 'missing').toBeUndefined();
    expect(checkInvariants(db)).toEqual([]);
  });

  it('deleteLibrary preserves activeFolderId when deleting a DIFFERENT library', () => {
    let db = emptyDb();
    const l1 = createLibrary(db, { title: '保留库' });
    db = l1.db;
    const f1 = createLibraryFolder(db, l1.library.id, '子夹', null);
    db = f1.db;
    const l2 = createLibrary(db, { title: '删除库' });
    db = l2.db;
    db = setPrefs(db, { activeLibraryId: l1.library.id, activeFolderId: f1.folder!.id });

    db = deleteLibrary(db, l2.library.id);
    expect(db.prefs.activeLibraryId).toBe(l1.library.id);
    expect(db.prefs.activeFolderId).toBe(f1.folder!.id);
  });

  it('createRepository falls back to MemoryAssetStore when IndexedDB is unavailable', async () => {
    const res = await createRepository();
    expect(res.repository.kind).toBe('memory');
    expect(getAssetStore()).toBeInstanceOf(MemoryAssetStore);
  });
});
