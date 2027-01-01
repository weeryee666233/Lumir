import { describe, expect, it, vi } from 'vitest';
import { emptyDb, insertCard, makeRichNoteCard } from '@lumir/core/domain/ops';
import {
  CardHistoryService,
  LocalStateStore,
  MemoryBackupStore,
  MemoryKeyValueStore,
  MemoryRepository,
  PersistenceService,
} from '@lumir/storage';
import {
  DEFAULT_WEBDAV_CONFIG,
  S3_PRESETS,
  SyncCoordinator,
  WEBDAV_PRESETS,
  isRemoteSyncConfigured,
  normalizeWebDavConfig,
} from '@lumir/sync';

describe('@lumir/storage decoupled data layer', () => {
  it('hydrates starter DB, schedules debounced saves, and flushes cleanly via PersistenceService', async () => {
    const repo = new MemoryRepository();
    const statuses: string[] = [];
    const svc = new PersistenceService({
      defaultDebounceMs: 15,
      onStatusChange: (ev) => statuses.push(ev.status),
    });

    const hydrated = await svc.hydrate({
      createRepository: async () => ({ repository: repo, fallbackReason: null, vaultPath: null }),
      buildStarterDb: () => emptyDb(),
    });
    expect(svc.isHydrated()).toBe(true);
    expect(hydrated.storageKind).toBe('memory');
    expect(svc.hasPendingChanges(hydrated.db)).toBe(false);

    const card = makeRichNoteCard({ markdown: '# Decoupled Storage Test\nHello world' });
    const nextDb = insertCard(hydrated.db, card);
    expect(svc.hasPendingChanges(nextDb)).toBe(true);

    svc.scheduleSave(() => nextDb, { delayMs: 20 });
    await svc.flush(() => nextDb, true);

    expect(svc.hasPendingChanges(nextDb)).toBe(false);
    expect(statuses).toContain('saving');
    expect(statuses).toContain('saved');
    const saved = await repo.loadAll();
    expect(saved?.cards.some((c) => c.id === card.id)).toBe(true);
    svc.dispose();
  });

  it('falls back to MemoryRepository without clobbering disk when repository loadAll throws', async () => {
    const brokenRepo = {
      kind: 'indexeddb' as const,
      async init() {},
      async loadAll() {
        throw new Error('corrupted storage');
      },
      replaceAll: vi.fn(async () => {}),
      async clear() {},
    };
    const svc = new PersistenceService();
    const res = await svc.hydrate({
      createRepository: async () => ({
        repository: brokenRepo,
        fallbackReason: null,
        vaultPath: null,
      }),
      buildStarterDb: () => emptyDb(),
    });

    expect(res.storageKind).toBe('memory');
    expect(res.fallbackReason).toContain('corrupted storage');
    expect(brokenRepo.replaceAll).not.toHaveBeenCalled();
    svc.dispose();
  });

  it('isolates KeyValueStore, LocalStateStore, CardHistoryService, and MemoryBackupStore with zero DOM globals', async () => {
    const kv = new MemoryKeyValueStore();
    const localState = new LocalStateStore(kv);
    localState.setFlag('typewriter', true);
    localState.setJson('layout', { sidebarWidth: 260 });
    expect(localState.getFlag('typewriter')).toBe(true);
    expect(localState.getJson('layout', { sidebarWidth: 0 })).toEqual({ sidebarWidth: 260 });

    const history = new CardHistoryService(kv);
    const snap = history.record('card_1', 'Title', '# Body text', 'manual', 1000);
    expect(snap?.cardId).toBe('card_1');
    expect(history.list('card_1')).toHaveLength(1);
    history.clear('card_1');
    expect(history.list('card_1')).toHaveLength(0);

    const backups = new MemoryBackupStore(2);
    const f1 = await backups.saveBackup('conflict', '{"a":1}', 100);
    const f2 = await backups.saveBackup('pre-pull', '{"a":2}', 200);
    const f3 = await backups.saveBackup('other', '{"a":3}', 300);
    const listed = await backups.listBackups();
    expect(listed.map((b) => b.fileName)).toEqual([f3, f2]);
    expect(await backups.readBackup(f2)).toBe('{"a":2}');
    await expect(backups.readBackup(f1)).rejects.toThrow();
    await backups.writeSyncBase('{"base":true}');
    expect(await backups.readSyncBase()).toBe('{"base":true}');
  });
});

describe('@lumir/sync decoupled protocol and SyncCoordinator', () => {
  it('provides unified presets and config normalization for both WebDAV and S3', () => {
    expect(WEBDAV_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(S3_PRESETS.length).toBeGreaterThanOrEqual(5);

    const davCfg = normalizeWebDavConfig({
      enabled: true,
      url: ' https://dav.example.com/dav/ ',
      autoSyncMinutes: 999,
      editDebounceSeconds: 1,
    });
    expect(davCfg.url).toBe('https://dav.example.com/dav/');
    expect(davCfg.autoSyncMinutes).toBe(120);
    expect(davCfg.editDebounceSeconds).toBe(5);
    expect(isRemoteSyncConfigured(davCfg)).toBe(true);

    const s3Cfg = normalizeWebDavConfig({
      enabled: true,
      provider: 's3',
      s3Endpoint: 'https://r2.example.com',
      s3Bucket: 'lumir-vault',
      s3AccessKeyId: 'AKIA123',
      s3SecretAccessKey: 'SECRET123',
    });
    expect(isRemoteSyncConfigured(s3Cfg)).toBe(true);
    expect(isRemoteSyncConfigured({ ...DEFAULT_WEBDAV_CONFIG, provider: 's3' })).toBe(false);
  });

  it('triggers startup sync and debounced edit sync only for sync-relevant DB changes', async () => {
    vi.useFakeTimers();
    try {
      const baseDb = emptyDb();
      let latestDb = baseDb;
      let lastSyncedDb = baseDb;
      const triggerSilentSync = vi.fn(async () => {
        lastSyncedDb = latestDb;
      });

      const coordinator = new SyncCoordinator({
        loadConfig: () =>
          normalizeWebDavConfig({
            enabled: true,
            url: 'https://dav.example.com/dav/',
            syncOnStartup: true,
            syncOnEdit: true,
            editDebounceSeconds: 5,
            autoSyncMinutes: 60,
          }),
        getStatus: () => 'idle',
        getLatestDb: () => latestDb,
        getLastSyncedDb: () => lastSyncedDb,
        triggerSilentSync,
        startupDelayMs: 500,
        listenVisibility: false,
      });

      coordinator.start();
      await Promise.resolve();
      expect(triggerSilentSync).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(500);
      expect(triggerSilentSync).toHaveBeenCalledTimes(1);

      // No sync-relevant edits → scheduleEditSync should not fire
      coordinator.scheduleEditSync();
      await vi.advanceTimersByTimeAsync(6000);
      expect(triggerSilentSync).toHaveBeenCalledTimes(1);

      // Add a card → should fire once after 5s debounce
      latestDb = insertCard(latestDb, makeRichNoteCard({ markdown: '# Synced Note' }));
      expect(coordinator.hasUnsyncedEdits()).toBe(true);
      coordinator.scheduleEditSync();
      await vi.advanceTimersByTimeAsync(5000);
      expect(triggerSilentSync).toHaveBeenCalledTimes(2);
      expect(coordinator.hasUnsyncedEdits()).toBe(false);

      coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
