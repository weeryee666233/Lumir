import { describe, expect, it } from 'vitest';
import { generateFlashcardsFromCard, generateFlashcardsLocally } from '@lumir/core/extensions/flashcards/flashcardGen';
import {
  buildMonthGrid,
  buildWeekGrid,
  selectCalendarEvents,
  shiftDateKey,
  shiftMonth,
} from '@lumir/core/extensions/calendar/calendar';
import {
  countDueFlashcards,
  formatFsrsInterval,
  previewFsrsIntervals,
  readFsrsFromWidgetState,
  scheduleFsrsReview,
  selectDueFlashcards,
  writeFsrsToWidgetState,
} from '@lumir/core/extensions/flashcards/fsrs';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb } from '@lumir/core/domain/migrate';
import {
  createLibrary,
  emptyDb,
  insertCard,
  makeInteractiveCard,
  makeRichNoteCard,
  updateCardDoc,
  updateCardMeta,
} from '@lumir/core/domain/ops';
import {
  countOpenTasks,
  extractCardTasks,
  selectAllTasks,
  toggleTaskInDoc,
} from '@lumir/core/extensions/tasks/tasks';
import type { CrystalDb } from '@lumir/core/domain/types';
import {
  buildClippedNoteMarkdown,
  extractArticleFromHtml,
  summarizeClippedArticle,
} from '@/extensions/web-clipper/webClipper';

function fixtureDb(): { db: CrystalDb; libA: string; libB: string } {
  const base = emptyDb();
  const r1 = createLibrary(base, { title: '研究', icon: '🔬' });
  const r2 = createLibrary(r1.db, { title: '生活', icon: '🌿' });
  return { db: r2.db, libA: r1.library.id, libB: r2.library.id };
}

describe('Pack C1 — Global Tasks Hub', () => {
  it('extracts nested checklist items, parses inline due dates, filters, and toggles immutably', () => {
    const { db: db0, libA, libB } = fixtureDb();
    let c1 = makeRichNoteCard({
      id: 't_card_1',
      libraryId: libA,
      capturedDate: '2026-12-20 09:00',
      markdown: '# 实验计划\n- [ ] 完成消融实验 @2026-12-28\n- [x] 整理数据集 #AI\n  - [ ] 核查评估指标',
    });
    c1 = { ...c1, properties: { dueDate: '2026-12-30', priority: '高' } };
    const c2 = makeRichNoteCard({
      id: 't_card_2',
      libraryId: libB,
      capturedDate: '2026-12-21 09:00',
      markdown: '# 采购清单\n- [ ] 买咖啡豆',
    });
    let db = insertCard(insertCard(db0, c1), c2);

    const extracted = extractCardTasks(c1, '研究', '🔬');
    expect(extracted.length).toBe(3);
    expect(extracted[0].dueDate).toBe('2026-12-28'); // inline overrides card dueDate
    expect(extracted[0].priority).toBe('高');
    expect(extracted[2].dueDate).toBe('2026-12-30'); // inherits card dueDate

    expect(countOpenTasks(db)).toBe(3);
    expect(selectAllTasks(db, { status: 'done' }).length).toBe(1);
    expect(selectAllTasks(db, { libraryId: libA, status: 'open' }).length).toBe(2);
    expect(selectAllTasks(db, { tag: 'AI', status: 'all' }).length).toBe(3);
    expect(selectAllTasks(db, { query: '咖啡豆' }).length).toBe(1);

    // Toggle first task immutably
    const target = extracted[0];
    const toggled = toggleTaskInDoc(c1.payload.doc, target.blockId, true);
    expect(toggled.changed).toBe(true);
    expect(toggled.nextChecked).toBe(true);
    db = updateCardDoc(db, c1.id, toggled.doc.blocks);
    expect(countOpenTasks(db)).toBe(2);
    expect(checkInvariants(db)).toEqual([]);
  });
});

describe('Pack C2 — FSRS Spaced Repetition & AI Flashcard Generation', () => {
  it('schedules reviews monotonically via FSRS-4.5, handles lapses, and persists compatibly in InteractivePayload.state', () => {
    const now = 1_760_000_000_000;
    const again = scheduleFsrsReview(null, 1, now);
    const hard = scheduleFsrsReview(null, 2, now);
    const good = scheduleFsrsReview(null, 3, now);
    const easy = scheduleFsrsReview(null, 4, now);

    expect(again.dueAt).toBeLessThan(hard.dueAt);
    expect(hard.dueAt).toBeLessThan(good.dueAt);
    expect(good.dueAt).toBeLessThanOrEqual(easy.dueAt);
    expect(again.state).toBe('learning');
    expect(good.state).toBe('review');

    // Subsequent review grows stability and handles lapse
    const later = good.dueAt;
    const good2 = scheduleFsrsReview(good, 3, later);
    expect(good2.stability).toBeGreaterThan(good.stability);
    expect(good2.reps).toBe(2);

    const lapsed = scheduleFsrsReview(good2, 1, good2.dueAt);
    expect(lapsed.state).toBe('relearning');
    expect(lapsed.lapses).toBe(1);

    expect(formatFsrsInterval(now + 10 * 60_000, now, 'zh')).toContain('分钟');
    expect(formatFsrsInterval(now + 5 * 86_400_000, now, 'en')).toBe('5d');

    const preview = previewFsrsIntervals(null, now, 'zh');
    expect(preview[1].label).toBeTruthy();
    expect(preview[4].dueAt).toBeGreaterThan(preview[1].dueAt);

    // Compatibility round-trip through normalizeDb
    const { db: db0, libA } = fixtureDb();
    const deck = makeInteractiveCard({
      title: 'Transformer 卡组',
      widgetType: 'flashcard_deck',
      state: writeFsrsToWidgetState({ currentIndex: 0 }, 'fc_1', good2, 3),
      customConfig: {
        deck: {
          cards: [
            { id: 'fc_1', front: 'Q1', back: 'A1' },
            { id: 'fc_2', front: 'Q2', back: 'A2' },
          ],
        },
      },
      authorType: 'human',
      libraryId: libA,
    });
    const db = normalizeDb(insertCard(db0, deck));
    const saved = db.cards.find((c) => c.id === deck.id)!;
    expect(saved.cardType).toBe('interactive');
    if (saved.cardType === 'interactive') {
      const read = readFsrsFromWidgetState(saved.payload.state, 'fc_1');
      expect(read?.reps).toBe(2);
      expect(saved.payload.state.fc_fc_1).toBe('known');
    }

    // fc_1 is scheduled far in the future; only fc_2 is due now
    expect(countDueFlashcards(db, now)).toBe(1);
    expect(selectDueFlashcards(db, now)[0].item.id).toBe('fc_2');
  });

  it('generates flashcards locally and via mocked remote LLM with safe fallback', async () => {
    const { libA } = fixtureDb();
    const note = makeRichNoteCard({
      id: 'n_fc',
      libraryId: libA,
      capturedDate: '2026-12-20 10:00',
      markdown:
        '# 注意力机制\n\n## 缩放点积\n通过除以 sqrt(d_k) 防止 softmax 梯度消失。\n\nKV Cache：缓存历史 Key 和 Value 张量以加速自回归推理。',
    });

    const local = generateFlashcardsLocally(note, 5);
    expect(local.length).toBeGreaterThanOrEqual(2);
    expect(local.every((c) => c.sourceCardId === note.id)).toBe(true);

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '```json\n[{"front":"为什么要除以 sqrt(d_k)?","back":"防止点积过大导致梯度消失"}]\n```',
              },
            },
          ],
          model: 'gpt-4o-mini',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const remote = await generateFlashcardsFromCard(
      note,
      { mode: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' },
      { fetchImpl: mockFetch },
    );
    expect(remote.usedRemote).toBe(true);
    expect(remote.cards.length).toBe(1);
    expect(remote.cards[0].front).toContain('sqrt(d_k)');
  });
});

describe('Pack C3 — Calendar View', () => {
  it('builds Monday-first month/week grids and deduplicates daily vs captured events', () => {
    const monthGrid = buildMonthGrid(2026, 11, '2026-12-26'); // December 2026
    expect(monthGrid.length).toBe(42);
    expect(monthGrid.filter((c) => c.isToday).length).toBe(1);
    expect(monthGrid.find((c) => c.isToday)?.dateKey).toBe('2026-12-26');

    const weekGrid = buildWeekGrid('2026-12-26', '2026-12-26');
    expect(weekGrid.length).toBe(7);
    expect(weekGrid[0].dateKey).toBe('2026-12-21'); // Monday
    expect(weekGrid[6].dateKey).toBe('2026-12-27'); // Sunday

    expect(shiftMonth(2026, 11, 1)).toEqual({ year: 2027, monthIndex0: 0 });
    expect(shiftMonth(2026, 0, -1)).toEqual({ year: 2025, monthIndex0: 11 });
    expect(shiftDateKey('2026-12-31', 1)).toBe('2027-01-01');

    const { db: db0, libA } = fixtureDb();
    let daily = makeRichNoteCard({
      id: 'd_1',
      libraryId: libA,
      capturedDate: '2026-12-26 08:00',
      markdown: '# 2026-12-26\n日记正文',
    });
    daily = updateCardMeta(insertCard(db0, daily), daily.id, {
      properties: { dailyDate: '2026-12-26', dueDate: '2026-12-29' },
    }).cards.find((c) => c.id === daily.id)! as typeof daily;
    const db = insertCard(db0, daily);

    const events = selectCalendarEvents(db);
    // Deduplicated on 2026-12-26: only 'daily', not also 'captured'
    expect(events.get('2026-12-26')?.length).toBe(1);
    expect(events.get('2026-12-26')?.[0].kind).toBe('daily');
    expect(events.get('2026-12-29')?.[0].kind).toBe('due');
  });
});

describe('Pack C4 — Web Clipper', () => {
  it('cleans HTML to safe Markdown, resolves relative links, blocks javascript URLs, and summarizes', async () => {
    const html = `
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="Deep Dive into PKM" />
          <meta property="og:site_name" content="Example Blog" />
          <meta property="og:image" content="/images/cover.png" />
          <style>.hidden { display: none; }</style>
          <script>alert('xss')</script>
        </head>
        <body>
          <nav><a href="/home">NavLink</a></nav>
          <article>
            <h2>Introduction</h2>
            <p>Knowledge systems need <strong>local-first</strong> design and fast capture. See <a href="/guide">the guide</a> or <a href="javascript:alert(1)">bad link</a>.</p>
            <p>More content to ensure article extraction threshold passes cleanly with plenty of meaningful text about spatial thinking and note taking.</p>
            <pre><code class="language-ts">const x = 1;</code></pre>
            <ul><li>First point</li><li>Second point</li></ul>
            <img src="/pic.jpg" alt="Diagram" />
          </article>
          <footer>Copyright 2026</footer>
        </body>
      </html>
    `;

    const article = extractArticleFromHtml(html, 'https://example.com/posts/pkm');
    expect(article.title).toBe('Deep Dive into PKM');
    expect(article.siteName).toBe('Example Blog');
    expect(article.coverImage).toBe('https://example.com/images/cover.png');
    expect(article.markdown).not.toContain('alert(');
    expect(article.markdown).not.toContain('NavLink');
    expect(article.markdown).not.toContain('Copyright 2026');
    expect(article.markdown).toContain('[the guide](https://example.com/guide)');
    expect(article.markdown).toContain('![Diagram](https://example.com/pic.jpg)');
    expect(article.markdown).toContain('```ts');

    const md = buildClippedNoteMarkdown(article, {
      aiSummary: '- 要点一\n- 要点二',
      tags: ['PKM'],
      includeCover: true,
    });
    expect(md).toContain('# Deep Dive into PKM');
    expect(md).toContain('![封面](https://example.com/images/cover.png)');
    expect(md).toContain('#网页剪藏 #PKM');

    const localSum = await summarizeClippedArticle(article, {
      mode: 'local',
      apiKey: '',
      model: 'local-crystal',
    });
    expect(localSum.usedRemote).toBe(false);
    expect(localSum.summary).toBeTruthy();

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"summary":"- 核心观点","tags":["知识管理"]}' } }],
          model: 'gpt-4o-mini',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const remoteSum = await summarizeClippedArticle(
      article,
      { mode: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' },
      { fetchImpl: mockFetch },
    );
    expect(remoteSum.usedRemote).toBe(true);
    expect(remoteSum.tags).toEqual(['知识管理']);
  });
});
