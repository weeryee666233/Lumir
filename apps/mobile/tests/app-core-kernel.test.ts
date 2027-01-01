import { describe, expect, it, vi } from 'vitest';
import {
  createLumirKernel,
  createSharedDomainCommands,
  resolveNavContext,
} from '@lumir/app-core';
import { createLibrary, createView, emptyDb, insertCard, makeRichNoteCard } from '@lumir/core/domain/ops';
import { checkInvariants } from '@lumir/core/domain/invariants';
import {
  LocalStateStore,
  MemoryKeyValueStore,
  MemoryRepository,
  PersistenceService,
} from '@lumir/storage';
import { SyncCoordinator, normalizeWebDavConfig } from '@lumir/sync';
import { buildCardDocxBlob } from '@lumir/views/docxBuilder';

describe('Mobile cross-package parity (@lumir/app-core, @lumir/storage, @lumir/sync, @lumir/views)', () => {
  it('runs headless kernel + domain commands + PersistenceService + SyncCoordinator seamlessly', async () => {
    const repo = new MemoryRepository();
    const persistence = new PersistenceService({ defaultDebounceMs: 10 });
    const hydrated = await persistence.hydrate({
      createRepository: async () => ({ repository: repo, fallbackReason: null, vaultPath: null }),
      buildStarterDb: () => emptyDb(),
    });

    const kernel = createLumirKernel({ initialDb: hydrated.db });
    kernel.getState().hydrate({
      db: hydrated.db,
      storageKind: hydrated.storageKind,
      vaultPath: hydrated.vaultPath,
      fallbackReason: hydrated.fallbackReason,
    });

    const commands = createSharedDomainCommands({
      getDb: () => kernel.getState().db,
      commit: (nextDb, pushHistory, opts) => kernel.getState().commit(nextDb, pushHistory, opts),
      patchPrefs: (patch) => kernel.getState().patchPrefs(patch),
      issueToast: () => {},
      errorToast: () => {},
    });

    const lib = createLibrary(kernel.getState().db, { title: 'Mobile Vault' });
    const board = createView(lib.db, { libraryId: lib.library.id, title: 'Board', viewType: 'board' });
    kernel.getState().commit(board.db, true);

    const cardId = commands.createQuickNoteCard('Mobile Decoupled Card');
    expect(cardId).toBeTruthy();
    commands.addBoardSection(board.view.id, 'Section A', 40, 40);

    await persistence.flush(() => kernel.getState().db, true);
    const saved = await repo.loadAll();
    expect(saved?.cards.some((c) => c.id === cardId)).toBe(true);
    expect(checkInvariants(kernel.getState().db)).toEqual([]);
    expect(resolveNavContext(kernel.getState().db).currentVaultId).toBeTruthy();

    const kv = new MemoryKeyValueStore();
    const stateStore = new LocalStateStore(kv);
    stateStore.setFlag('semanticZoom', true);
    expect(stateStore.getFlag('semanticZoom')).toBe(true);

    const syncSpy = vi.fn();
    const coordinator = new SyncCoordinator({
      loadConfig: () => normalizeWebDavConfig({ enabled: false }),
      getStatus: () => 'idle',
      getLatestDb: () => kernel.getState().db,
      getLastSyncedDb: () => hydrated.db,
      triggerSilentSync: syncSpy,
    });
    expect(coordinator.hasUnsyncedEdits()).toBe(false);
    coordinator.dispose();
    persistence.dispose();

    const card = makeRichNoteCard({ markdown: '# Mobile DOCX Test\nParagraph' });
    const docxRes = await buildCardDocxBlob(card);
    expect(docxRes.blob.size).toBeGreaterThan(100);
    expect(insertCard(emptyDb(), card).cards).toHaveLength(1);
  });
});
