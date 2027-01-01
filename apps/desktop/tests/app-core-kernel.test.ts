import { describe, expect, it, vi } from 'vitest';
import {
  createLumirKernel,
  createSharedDomainCommands,
  getSavedCollapsedHeadings,
  resolveNavContext,
  saveCollapsedHeadings,
  clearSavedCollapsedHeadings,
} from '@lumir/app-core';
import { createLibrary, createView, emptyDb, insertCard, makeRichNoteCard } from '@lumir/core/domain/ops';
import { checkInvariants } from '@lumir/core/domain/invariants';
import {
  MemoryKeyValueStore,
  configureStorageServices,
} from '@lumir/storage';
import { buildCardDocxBlob } from '@lumir/views/docxBuilder';

describe('@lumir/app-core Zustand Vanilla Kernel & Domain Command Slices', () => {
  it('supports headless commit, undo/redo preserving prefs, and fine-grained subscriptions', () => {
    const onCommit = vi.fn();
    const kernel = createLumirKernel({ onCommit });

    const observedCardCounts: number[] = [];
    const unsubscribe = kernel.subscribe((state, prev) => {
      if (state.db.cards.length !== prev.db.cards.length) {
        observedCardCounts.push(state.db.cards.length);
      }
    });

    const initial = emptyDb();
    kernel.getState().hydrate({
      db: initial,
      storageKind: 'memory',
      vaultPath: null,
      fallbackReason: null,
    });
    expect(kernel.getState().hydrated).toBe(true);
    expect(kernel.getState().saving).toBe('saved');

    const card1 = makeRichNoteCard({ markdown: '# First Card\nBody 1' });
    expect(kernel.getState().commit(insertCard(kernel.getState().db, card1), true)).toBe(true);
    expect(kernel.getState().history).toHaveLength(1);
    expect(observedCardCounts).toEqual([1]);
    expect(onCommit).toHaveBeenCalledTimes(1);

    // Updating prefs should NOT fire card-count subscriber and should survive undo
    kernel.getState().patchPrefs({ uiMode: 'concise' });
    expect(observedCardCounts).toEqual([1]);

    expect(kernel.getState().undo()).toBe(true);
    expect(kernel.getState().db.cards).toHaveLength(0);
    expect(kernel.getState().db.prefs.uiMode).toBe('concise');
    expect(kernel.getState().future).toHaveLength(1);

    expect(kernel.getState().redo()).toBe(true);
    expect(kernel.getState().db.cards).toHaveLength(1);
    expect(kernel.getState().db.prefs.uiMode).toBe('concise');

    unsubscribe();
  });

  it('executes board, mindmap, kanban, tag, trash, and theme commands cleanly with zero React', () => {
    const kernel = createLumirKernel();
    const toasts: string[] = [];
    const errors: string[] = [];

    const libRes = createLibrary(emptyDb(), { title: 'Architecture Lab' });
    const boardRes = createView(libRes.db, {
      libraryId: libRes.library.id,
      title: 'System Board',
      viewType: 'board',
    });
    const mmRes = createView(boardRes.db, {
      libraryId: libRes.library.id,
      title: 'System Map',
      viewType: 'mindmap',
    });
    const kbRes = createView(mmRes.db, {
      libraryId: libRes.library.id,
      title: 'Sprint Kanban',
      viewType: 'kanban',
    });
    kernel.getState().hydrate({
      db: kbRes.db,
      storageKind: 'memory',
      vaultPath: null,
      fallbackReason: null,
    });

    const commands = createSharedDomainCommands({
      getDb: () => kernel.getState().db,
      commit: (nextDb, pushHistory, opts) => kernel.getState().commit(nextDb, pushHistory, opts),
      patchPrefs: (patch) => kernel.getState().patchPrefs(patch),
      issueToast: (msg) => toasts.push(msg),
      errorToast: (msg) => errors.push(msg),
    });

    // Board commands
    const secId = commands.addBoardSection(boardRes.view.id, 'Data Layer', 100, 100);
    expect(secId).toBeTruthy();
    commands.renameBoardSection(secId!, 'Storage & Sync Layer');
    const noteNodeId = commands.addBoardTextNode(boardRes.view.id, {
      kind: 'sticky',
      text: 'Hexagonal Ports',
      x: 200,
      y: 200,
      width: 180,
      height: 120,
      color: 'amber',
    });
    expect(noteNodeId).toBeTruthy();

    // Mindmap commands
    const mmRoot = kernel
      .getState()
      .db.viewItems.find((i) => i.viewId === mmRes.view.id && i.itemKind === 'node');
    expect(mmRoot).toBeTruthy();
    const childId = commands.addViewNode(mmRoot!.id, { title: '@lumir/storage' });
    expect(childId).toBeTruthy();
    const imported = commands.importMindmapOutline(
      mmRes.view.id,
      childId!,
      '- Ports\n  - KeyValueStore\n  - BackupStore\n- PersistenceService',
    );
    expect(imported).toBe(4);

    // Kanban commands
    commands.addViewColumn(kbRes.view.id, 'Blocked');
    commands.addKanbanCard(kbRes.view.id, 'Blocked', 'Migrate SQLite Driver');

    // Quick note + tag + pin + prefs commands
    const quickCardId = commands.createQuickNoteCard('Zustand Kernel Notes');
    expect(quickCardId).toBeTruthy();
    commands.addTagsToCards([quickCardId!], ['architecture', 'decoupling']);
    commands.togglePinCard(quickCardId!);
    commands.setThemeMode('dark');
    commands.setFontMode('serif');

    // Verify all domain invariants hold after complex multi-slice workflow
    const finalDb = kernel.getState().db;
    expect(checkInvariants(finalDb)).toEqual([]);
    expect(finalDb.prefs.themeMode).toBe('dark');
    expect(finalDb.prefs.fontMode).toBe('serif');
    expect(errors).toEqual([]);
    expect(toasts.length).toBeGreaterThan(0);

    // Verify nav context selector
    const nav = resolveNavContext(finalDb);
    expect(nav.currentVaultId).toBeTruthy();
  });

  it('persists heading fold memory cleanly through injected @lumir/storage MemoryKeyValueStore', () => {
    const kv = new MemoryKeyValueStore();
    configureStorageServices({ kv });

    clearSavedCollapsedHeadings();
    saveCollapsedHeadings('card_fold_test', new Set(['h1', 'h2']));
    expect(Array.from(getSavedCollapsedHeadings('card_fold_test'))).toEqual(['h1', 'h2']);
    clearSavedCollapsedHeadings('card_fold_test');
    expect(getSavedCollapsedHeadings('card_fold_test').size).toBe(0);
  });

  it('builds a valid DOCX blob from @lumir/views/docxBuilder', async () => {
    const card = makeRichNoteCard({ markdown: '# Architecture Report\n\n- Storage\n- Sync\n- App Core' });
    const { blob, title } = await buildCardDocxBlob(card);
    expect(title).toBe('Architecture Report');
    expect(blob.size).toBeGreaterThan(100);
  });
});
