/**
 * Google-style Property-Based Testing & Chaos Monkey Fuzz Suite.
 *
 * Simulates 2,000+ randomized chaotic user sequences (nested moves, cycles,
 * rapid sibling/duplicate explosions, cross-view grouping, trashed-card attacks,
 * self-embeds, NaN/Infinity layouts, malformed JSON restores) and asserts that
 * `checkInvariants(db)` returns ZERO violations after EVERY single step.
 */

import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb } from '@/domain/migrate';
import {
  addBinding,
  addBoardEdge,
  addKanbanTodo,
  addSiblingViewNode,
  addTagsToCards,
  addViewColumn,
  addViewNode,
  appendRowToBoundTable,
  createBoardSection,
  createLibrary,
  createLibraryFolder,
  createView,
  deleteBoardSection,
  deleteLibrary,
  deleteLibraryFolder,
  deleteTag,
  deleteView,
  deleteViewNode,
  duplicateViewNodeSubtree,
  emptyDb,
  extractBlocksToNewCard,
  groupBoardItemsIntoSection,
  inlineCardEmbedToSection,
  insertCard,
  makeInteractiveCard,
  makeNoteCardFromTable,
  makeRichNoteCard,
  mountCardToView,
  moveBoardItem,
  moveBoardItemToSection,
  moveCardToFolder,
  moveCardToLibrary,
  moveKanbanCard,
  moveLibraryFolder,
  moveViewCardToNode,
  moveViewNode,
  removeCard,
  removeViewColumn,
  renameTag,
  restoreCardsBatch,
  reverseBoardEdge,
  setBoardSectionParent,
  setKanbanColumnKind,
  splitCardIntoCards,
  tidyBoardItems,
  tidyBoardSection,
  toggleKanbanTodo,
  trashCardsBatch,
  unmountViewItem,
  updateCardDoc,
} from '@/domain/ops';
import {
  DEFAULT_KANBAN_COLUMNS,
  UNCATEGORIZED_LIB_ID,
  isNoteCard,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  type CrystalDb,
} from '@/domain/types';

/** Deterministic xorshift32 PRNG for reproducible chaos runs. */
function makeRng(seed: number) {
  let x = seed >>> 0 || 1;
  return {
    next(): number {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) / 0x100000000;
    },
    int(max: number): number {
      if (max <= 0) return 0;
      return Math.floor(this.next() * max);
    },
    pick<T>(arr: readonly T[]): T | undefined {
      if (arr.length === 0) return undefined;
      return arr[this.int(arr.length)];
    },
  };
}

describe('Chaos Monkey & Property-Based Fuzzing', () => {
  it('survives 2,000 randomized chaotic workspace mutations with zero invariant violations', () => {
    const rng = makeRng(0xcafe_babe);
    let db: CrystalDb = buildSeedDb(new Date('2026-11-16T10:00:00'));
    expect(checkInvariants(db)).toEqual([]);

    const tags = ['工作', '灵感', '项目A', 'AI', '复盘', 'todo'];

    for (let step = 0; step < 2000; step += 1) {
      const action = rng.int(34);
      const libs = db.libraries;
      const userLibs = libs.filter((l) => !l.isSystem);
      const views = db.views;
      const boardViews = views.filter((v) => v.viewType === 'board');
      const mindmapViews = views.filter((v) => v.viewType === 'mindmap');
      const kanbanViews = views.filter((v) => v.viewType === 'kanban');
      const cards = db.cards;
      const activeCards = cards.filter((c) => c.triageStatus !== 'trashed');
      const trashedCards = cards.filter((c) => c.triageStatus === 'trashed');
      const noteCards = activeCards.filter(isNoteCard);

      switch (action) {
        case 0: {
          if (userLibs.length < 8) {
            db = createLibrary(db, { title: `混乱库_${step}` }).db;
          }
          break;
        }
        case 1: {
          const lib = rng.pick(userLibs);
          if (lib && userLibs.length > 2) {
            db = deleteLibrary(db, lib.id);
          }
          break;
        }
        case 2: {
          const lib = rng.pick(userLibs);
          if (lib) {
            const parent = rng.next() < 0.5 ? rng.pick(lib.folders ?? []) : undefined;
            db = createLibraryFolder(db, lib.id, `目录_${step}`, parent?.id ?? null).db;
          }
          break;
        }
        case 3: {
          const lib = rng.pick(userLibs);
          if (lib && (lib.folders?.length ?? 0) >= 2) {
            const f1 = rng.pick(lib.folders!)!;
            const f2 = rng.next() < 0.3 ? null : rng.pick(lib.folders!)!.id;
            db = moveLibraryFolder(db, lib.id, f1.id, f2);
          }
          break;
        }
        case 4: {
          const lib = rng.pick(userLibs);
          if (lib && (lib.folders?.length ?? 0) > 0) {
            const f = rng.pick(lib.folders!)!;
            db = deleteLibraryFolder(db, lib.id, f.id);
          }
          break;
        }
        case 5: {
          const lib = rng.pick(libs);
          if (lib && views.length < 15) {
            const types = ['board', 'mindmap', 'kanban'] as const;
            db = createView(db, {
              libraryId: lib.id,
              title: `视图_${step}`,
              viewType: rng.pick(types)!,
            }).db;
          }
          break;
        }
        case 6: {
          const v = rng.pick(views);
          if (v && views.length > 3) {
            db = deleteView(db, v.id);
          }
          break;
        }
        case 7: {
          if (cards.length < 80) {
            const lib = rng.pick(libs)!;
            const kind = rng.int(3);
            const card =
              kind === 0
                ? makeRichNoteCard({
                    markdown: `# 混沌笔记 ${step}\n\n包含 #${rng.pick(tags)} 标签\n\n## 子节\n内容 ${step}`,
                    libraryId: lib.id,
                    capturedDate: '2026-11-16 10:00',
                  })
                : kind === 1
                  ? makeNoteCardFromTable({
                      title: `表格卡 ${step}`,
                      columns: ['方案', '得分'],
                      rows: [['A', '90']],
                      libraryId: lib.id,
                      capturedDate: '2026-11-16 10:00',
                    })
                  : makeInteractiveCard({
                      title: `交互卡 ${step}`,
                      widgetType: 'decision_balance',
                      libraryId: lib.id,
                      capturedDate: '2026-11-16 10:00',
                    });
            db = insertCard(db, card);
          }
          break;
        }
        case 8: {
          const card = rng.pick(activeCards);
          const lib = rng.pick(libs);
          if (card && lib) {
            db = moveCardToLibrary(db, card.id, lib.id);
          }
          break;
        }
        case 9: {
          const card = rng.pick(activeCards);
          if (card) {
            const lib = db.libraries.find((l) => l.id === card.libraryId);
            const folder = rng.next() < 0.3 ? null : rng.pick(lib?.folders ?? []) ?? null;
            db = moveCardToFolder(db, card.id, folder?.id ?? null);
          }
          break;
        }
        case 10: {
          const card = rng.pick(activeCards);
          if (card && activeCards.length > 5) {
            db = trashCardsBatch(db, [card.id]);
          }
          break;
        }
        case 11: {
          const card = rng.pick(trashedCards);
          if (card) {
            db = restoreCardsBatch(db, [card.id]);
          }
          break;
        }
        case 12: {
          const card = rng.pick(trashedCards);
          if (card) {
            db = removeCard(db, card.id);
          }
          break;
        }
        case 13: {
          // Intentionally try mounting BOTH active AND trashed cards!
          const card = rng.pick(cards);
          const v = rng.pick(views);
          if (card && v) {
            db = mountCardToView(db, v.id, card.id, {
              posX: rng.next() < 0.2 ? Number.NaN : rng.int(1000) - 300,
              posY: rng.next() < 0.2 ? Number.POSITIVE_INFINITY : rng.int(800) - 200,
            }).db;
          }
          break;
        }
        case 14: {
          const item = rng.pick(db.viewItems.filter(isViewCardItem));
          if (item) {
            db = unmountViewItem(db, item.id);
          }
          break;
        }
        case 15: {
          const mv = rng.pick(mindmapViews);
          if (mv) {
            const nodes = db.viewItems.filter((i) => i.viewId === mv.id && isViewNodeItem(i));
            const parent = rng.pick(nodes);
            if (parent && nodes.length < 30) {
              db = addViewNode(db, { viewId: mv.id, parentItemId: parent.id, title: `节点_${step}` }).db;
            }
          }
          break;
        }
        case 16: {
          const mv = rng.pick(mindmapViews);
          if (mv) {
            const nodes = db.viewItems.filter((i) => i.viewId === mv.id && isViewNodeItem(i));
            const ref = rng.pick(nodes);
            if (ref && nodes.length < 30) {
              db = addSiblingViewNode(db, ref.id, `兄弟_${step}`).db;
            }
          }
          break;
        }
        case 17: {
          const mv = rng.pick(mindmapViews);
          if (mv) {
            const nodes = db.viewItems.filter((i) => i.viewId === mv.id && isViewNodeItem(i));
            const target = rng.pick(nodes);
            if (target && nodes.length < 25) {
              db = duplicateViewNodeSubtree(db, target.id).db;
            }
          }
          break;
        }
        case 18: {
          const mv = rng.pick(mindmapViews);
          if (mv) {
            const nodes = db.viewItems.filter((i) => i.viewId === mv.id && isViewNodeItem(i));
            const a = rng.pick(nodes);
            const b = rng.pick(nodes);
            if (a && b) {
              db = moveViewNode(db, a.id, b.id);
            }
          }
          break;
        }
        case 19: {
          const mv = rng.pick(mindmapViews);
          if (mv) {
            const nodes = db.viewItems.filter((i) => i.viewId === mv.id && isViewNodeItem(i));
            const target = rng.pick(nodes);
            if (target) {
              db = deleteViewNode(db, target.id);
            }
          }
          break;
        }
        case 20: {
          const mv = rng.pick(mindmapViews);
          if (mv) {
            const cardsInView = db.viewItems.filter((i) => i.viewId === mv.id && isViewCardItem(i));
            const nodes = db.viewItems.filter((i) => i.viewId === mv.id && isViewNodeItem(i));
            const ci = rng.pick(cardsInView);
            const nd = rng.pick(nodes);
            if (ci && nd) {
              db = moveViewCardToNode(db, ci.id, nd.id);
            }
          }
          break;
        }
        case 21: {
          const bv = rng.pick(boardViews);
          if (bv) {
            const secs = db.viewItems.filter((i) => i.viewId === bv.id && isViewSectionItem(i));
            if (secs.length < 10) {
              db = createBoardSection(db, {
                viewId: bv.id,
                title: `分区_${step}`,
                x: rng.int(600),
                y: rng.int(400),
                parentItemId: rng.next() < 0.4 ? rng.pick(secs)?.id ?? null : null,
              }).db;
            }
          }
          break;
        }
        case 22: {
          const bv = rng.pick(boardViews);
          if (bv) {
            const secs = db.viewItems.filter((i) => i.viewId === bv.id && isViewSectionItem(i));
            const s1 = rng.pick(secs);
            const s2 = rng.next() < 0.3 ? null : rng.pick(secs)?.id ?? null;
            if (s1) {
              db = setBoardSectionParent(db, s1.id, s2);
            }
          }
          break;
        }
        case 23: {
          const bv = rng.pick(boardViews);
          if (bv) {
            const secs = db.viewItems.filter((i) => i.viewId === bv.id && isViewSectionItem(i));
            const s = rng.pick(secs);
            if (s) db = deleteBoardSection(db, s.id);
          }
          break;
        }
        case 24: {
          const bv = rng.pick(boardViews);
          if (bv) {
            // Intentionally mix cross-view item IDs to verify cross-view guard!
            const randomItems = db.viewItems
              .filter(isViewCardItem)
              .slice(0, 3)
              .map((i) => i.id);
            if (randomItems.length > 0) {
              db = groupBoardItemsIntoSection(db, bv.id, randomItems, { title: `合组_${step}` }).db;
            }
          }
          break;
        }
        case 25: {
          const bv = rng.pick(boardViews);
          if (bv) {
            const bvCards = db.viewItems.filter((i) => i.viewId === bv.id && isViewCardItem(i));
            const bvSecs = db.viewItems.filter((i) => i.viewId === bv.id && isViewSectionItem(i));
            const c = rng.pick(bvCards);
            if (c) {
              db = moveBoardItem(db, c.id, rng.int(800) - 200, rng.int(600) - 200);
              db = moveBoardItemToSection(db, c.id, rng.next() < 0.4 ? null : rng.pick(bvSecs)?.id ?? null);
            }
            if (bvCards.length >= 2) {
              const a = rng.pick(bvCards)!;
              const b = rng.pick(bvCards)!;
              db = addBoardEdge(db, bv.id, a.id, b.id, { label: `关系_${step}_超长标签测试超长标签测试` });
              const updatedView = db.views.find((v) => v.id === bv.id);
              const lastEdge = updatedView?.config?.edges?.at(-1);
              if (lastEdge) {
                db = reverseBoardEdge(db, bv.id, lastEdge.id);
              }
            }
          }
          break;
        }
        case 26: {
          const bv = rng.pick(boardViews);
          if (bv) {
            const bvCards = db.viewItems.filter((i) => i.viewId === bv.id && isViewCardItem(i));
            const bvSecs = db.viewItems.filter((i) => i.viewId === bv.id && isViewSectionItem(i));
            const badHeights: Record<string, number> = {};
            for (const item of bvCards) {
              badHeights[item.id] = rng.next() < 0.3 ? Number.NaN : rng.next() < 0.3 ? -50 : 140;
            }
            if (bvCards.length >= 2) {
              db = tidyBoardItems(db, bv.id, bvCards.map((c) => c.id), 'grid', badHeights);
            }
            const sec = rng.pick(bvSecs);
            if (sec) {
              db = tidyBoardSection(db, sec.id, badHeights);
            }
          }
          break;
        }
        case 27: {
          const kv = rng.pick(kanbanViews);
          if (kv) {
            const cols = kv.config?.columns ?? [...DEFAULT_KANBAN_COLUMNS];
            const op = rng.int(4);
            if (op === 0 && cols.length < 7) {
              const colName = `列_${step}`;
              db = addViewColumn(db, kv.id, colName);
              if (rng.next() < 0.5) db = setKanbanColumnKind(db, kv.id, colName, 'todo');
            } else if (op === 1 && cols.length > 1) {
              db = removeViewColumn(db, kv.id, rng.pick(cols)!);
            } else if (op === 2) {
              db = addKanbanTodo(db, kv.id, rng.pick(cols)!, `待办_${step}`).db;
            } else {
              const kCards = db.viewItems.filter((i) => i.viewId === kv.id && isViewCardItem(i));
              const kc = rng.pick(kCards);
              if (kc) {
                db = toggleKanbanTodo(db, kc.id);
                db = moveKanbanCard(db, kc.id, rng.pick(cols)!);
              }
            }
          }
          break;
        }
        case 28: {
          const card = rng.pick(noteCards);
          if (card) {
            db = addTagsToCards(db, [card.id], [rng.pick(tags)!]).db;
            if (rng.next() < 0.2) db = renameTag(db, rng.pick(tags)!, rng.pick(tags)!).db;
            if (rng.next() < 0.1) db = deleteTag(db, rng.pick(tags)!).db;
          }
          break;
        }
        case 29: {
          const card = rng.pick(noteCards);
          if (card && card.payload.doc.blocks.length >= 2) {
            const blk = rng.pick(card.payload.doc.blocks);
            if (blk?.id) {
              const extracted = extractBlocksToNewCard(db, card.id, {
                sourceBlockId: blk.id,
                replaceMode: 'link',
              });
              if (extracted) db = extracted.db;
            }
          }
          break;
        }
        case 30: {
          const card = rng.pick(noteCards);
          if (card && cards.length < 80) {
            const split = splitCardIntoCards(db, card.id);
            if (split) db = split.db;
          }
          break;
        }
        case 31: {
          const card = rng.pick(noteCards);
          if (card) {
            const inter = rng.pick(cards.filter((c) => c.cardType === 'interactive'));
            if (inter) {
              db = addBinding(db, {
                interactiveCardId: inter.id,
                targetCardId: card.id,
                permission: 'read_write',
              });
              db = appendRowToBoundTable(db, inter.id, ['混沌', String(step)]).db;
            }
          }
          break;
        }
        case 32: {
          const card = rng.pick(noteCards);
          if (card) {
            const hasBinding = db.bindings.some((b) => b.targetCardId === card.id);
            const nextBlocks = [
              { id: `h_${step}`, type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: `更新 ${step}` }] },
              { id: `p_${step}`, type: 'paragraph', content: [{ type: 'text', text: `正文 #${rng.pick(tags)}` }] },
              ...(hasBinding
                ? [
                    {
                      id: `tbl_${step}`,
                      type: 'table',
                      content: {
                        type: 'tableContent' as const,
                        rows: [
                          { cells: [[{ type: 'text' as const, text: '项' }], [{ type: 'text' as const, text: '值' }]] },
                          { cells: [[{ type: 'text' as const, text: 'A' }], [{ type: 'text' as const, text: String(step) }]] },
                        ],
                      },
                    },
                  ]
                : []),
            ];
            db = updateCardDoc(db, card.id, nextBlocks);
          }
          break;
        }
        case 33: {
          if (step % 50 === 0) {
            db = normalizeDb(JSON.parse(JSON.stringify(db)));
          }
          break;
        }
      }

      const violations = checkInvariants(db);
      if (violations.length > 0) {
        throw new Error(`Invariant violated at step ${step} (action ${action}): ${violations.join('; ')}`);
      }
    }
  });

  it('survives 40 consecutive sibling inserts and subtree duplicates without OrderExhausted crash', () => {
    let db = emptyDb();
    const mv = createView(db, { libraryId: UNCATEGORIZED_LIB_ID, title: '高压导图', viewType: 'mindmap' });
    db = mv.db;
    const root = db.viewItems.find((i) => i.viewId === mv.view.id && isViewNodeItem(i))!;
    const firstChild = addViewNode(db, { viewId: mv.view.id, parentItemId: root.id, title: '起点' });
    db = firstChild.db;
    const cursorId = firstChild.node!.id;

    // Repeatedly insert siblings between the same adjacent nodes to exhaust fractional precision
    for (let i = 0; i < 40; i += 1) {
      const sib = addSiblingViewNode(db, cursorId, `密排_${i}`);
      expect(sib.node).not.toBeNull();
      db = sib.db;
    }

    // Repeatedly duplicate the same node 25 times
    for (let i = 0; i < 25; i += 1) {
      const dup = duplicateViewNodeSubtree(db, cursorId);
      expect(dup.rootNode).not.toBeNull();
      db = dup.db;
    }

    expect(checkInvariants(db)).toEqual([]);
  });

  it('normalizeDb repairs arbitrary corrupted/adversarial JSON payloads into invariant-valid CrystalDb', () => {
    const adversarialInputs: unknown[] = [
      null,
      undefined,
      42,
      'corrupted',
      [],
      {},
      { schemaVersion: 999, libraries: 'bad', views: null, viewItems: {}, cards: [null, 123, {}] },
      {
        schemaVersion: 5,
        libraries: [
          { id: '   ', title: '   ', icon: '', sortOrder: '', createdAt: Number.NaN },
          {
            id: 'lib_cycle',
            title: '   ',
            icon: '📚',
            sortOrder: 'a0',
            createdAt: 1,
            folders: [
              { id: 'f1', title: '  ', parentId: 'f2', sortOrder: 'a0', createdAt: 1 },
              { id: 'f2', title: 'F2', parentId: 'f1', sortOrder: 'a1', createdAt: 2 },
            ],
          },
        ],
        views: [
          {
            id: 'v_kanban_default_todo',
            libraryId: 'lib_cycle',
            title: '看板',
            viewType: 'kanban',
            sortOrder: 'a0',
            createdAt: 1,
            updatedAt: 1,
            config: {
              columns: [...DEFAULT_KANBAN_COLUMNS],
              columnMeta: { [DEFAULT_KANBAN_COLUMNS[0]]: { kind: 'todo' } },
            },
          },
          {
            id: 'v_board_bad',
            libraryId: 'lib_cycle',
            title: '白板',
            viewType: 'board',
            sortOrder: 'a1',
            createdAt: 1,
            updatedAt: 1,
            config: {
              edges: [
                {
                  id: 'e1',
                  fromItemId: 'vi_c1',
                  toItemId: 'vi_c2',
                  label: '这是一段远远超过二十四个字符上限的白板关系连线标签用来测试截断保护',
                },
              ],
            },
          },
          {
            id: 'v_mm_rootless',
            libraryId: 'lib_cycle',
            title: '无根导图',
            viewType: 'mindmap',
            sortOrder: 'a2',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        viewItems: [
          {
            id: 'vi_c1',
            viewId: 'v_board_bad',
            itemKind: 'card',
            cardId: 'c_active',
            posX: Number.NaN,
            posY: Number.POSITIVE_INFINITY,
            sortOrder: 'a0',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'vi_c2',
            viewId: 'v_board_bad',
            itemKind: 'card',
            cardId: 'c_inter',
            posX: 100,
            posY: 100,
            sortOrder: 'a1',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'vi_k1',
            viewId: 'v_kanban_default_todo',
            itemKind: 'card',
            cardId: 'c_active',
            columnKey: DEFAULT_KANBAN_COLUMNS[0],
            doneAt: 1700000000000,
            sortOrder: 'a0',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'vi_mm1',
            viewId: 'v_mm_rootless',
            itemKind: 'node',
            parentItemId: 'vi_mm2',
            title: '   ',
            freeOffset: { x: 120, y: 80 },
            freeSide: 'left',
            sortOrder: 'a0',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'vi_mm2',
            viewId: 'v_mm_rootless',
            itemKind: 'node',
            parentItemId: 'vi_mm1',
            title: '循环节点',
            sortOrder: 'a1',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        cards: [
          {
            id: 'c_active',
            libraryId: 'lib_cycle',
            cardType: 'note',
            authorType: 'ai_synthesized',
            aiMeta: { prompt: '', sourceCardIds: [], model: '   ' },
            triageStatus: 'organized',
            capturedDate: '2026-11-16 10:00',
            createdAt: 1,
            updatedAt: 1,
            payload: { text: '正文' },
          },
          {
            id: 'c_trashed_note',
            libraryId: 'lib_cycle',
            cardType: 'note',
            authorType: 'human',
            triageStatus: 'trashed',
            capturedDate: '2026-11-16 10:00',
            createdAt: 1,
            updatedAt: 1,
            payload: { text: '回收站里的卡必须保持 trashed' },
          },
          {
            id: 'c_inter',
            libraryId: 'lib_cycle',
            cardType: 'interactive',
            authorType: 'ai_synthesized',
            triageStatus: 'trashed',
            capturedDate: '2026-11-16 10:00',
            createdAt: 1,
            updatedAt: 1,
            payload: {
              title: '   ',
              widgetType: 'decision_balance',
              state: { badNan: Number.NaN, badInf: Number.POSITIVE_INFINITY, ok: 42 },
            },
          },
        ],
        bindings: [],
      },
    ];

    for (const input of adversarialInputs) {
      const normalized = normalizeDb(input);
      expect(checkInvariants(normalized)).toEqual([]);
    }

    const repaired = normalizeDb(adversarialInputs[adversarialInputs.length - 1]);
    // 1. Trashed note & interactive cards MUST stay trashed after reload!
    expect(repaired.cards.find((c) => c.id === 'c_trashed_note')?.triageStatus).toBe('trashed');
    expect(repaired.cards.find((c) => c.id === 'c_inter')?.triageStatus).toBe('trashed');
    // 2. Kanban default-column columnMeta and doneAt MUST survive!
    const kanban = repaired.views.find((v) => v.id === 'v_kanban_default_todo');
    expect(kanban?.config?.columnMeta?.[DEFAULT_KANBAN_COLUMNS[0]]?.kind).toBe('todo');
    const kanbanCard = repaired.viewItems.find((i) => i.id === 'vi_k1');
    expect(kanbanCard && isViewCardItem(kanbanCard) ? kanbanCard.doneAt : undefined).toBe(1700000000000);
    // 3. Promoted mindmap root MUST NOT retain freeOffset or freeSide!
    const mmRoot = repaired.viewItems.find(
      (i) => i.viewId === 'v_mm_rootless' && isViewNodeItem(i) && i.parentItemId === null,
    );
    expect(mmRoot && isViewNodeItem(mmRoot) ? mmRoot.freeOffset : 'missing').toBeUndefined();
    expect(mmRoot && isViewNodeItem(mmRoot) ? mmRoot.freeSide : 'missing').toBeUndefined();
  });

  it('extractBlocksToNewCard handles nested heading ranges cleanly and inlineCardEmbedToSection blocks self-embed', () => {
    let db = emptyDb();
    const card = makeRichNoteCard({
      markdown: '# 主标题\n\n## 章节 A\n\n### 子节 A1\n\n内容 A1\n\n## 章节 B\n\n内容 B',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    db = insertCard(db, card);
    const blocksWithIds = card.payload.doc.blocks.map((b, i) => ({ ...b, id: b.id ?? `blk_${i}` }));
    db = updateCardDoc(db, card.id, blocksWithIds);
    const h2a = blocksWithIds.find((b) => b.type === 'heading' && b.props?.level === 2)!;
    const extracted = extractBlocksToNewCard(db, card.id, {
      sourceBlockId: h2a.id!,
      replaceMode: 'embed',
    });
    expect(extracted).not.toBeNull();
    expect(extracted!.newCardId).toBeTruthy();
    expect(checkInvariants(extracted!.db)).toEqual([]);

    // Self-embed must be a no-op and never crash or corrupt
    const selfEmbedCard = makeRichNoteCard({
      markdown: '自引用卡',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: '2026-11-16 10:00',
    });
    db = insertCard(db, selfEmbedCard);
    db = updateCardDoc(db, selfEmbedCard.id, [
      { id: 'self_emb', type: 'cardEmbed', props: { cardId: selfEmbedCard.id, label: '自引用' } },
    ]);
    const inlined = inlineCardEmbedToSection(db, selfEmbedCard.id, 'self_emb');
    expect(inlined).toBe(db);
    expect(checkInvariants(inlined)).toEqual([]);
  });
});
