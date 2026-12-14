import { describe, expect, it } from 'vitest';
import { MemoryAssetStore } from '@/data/assets';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@/domain/invariants';
import { normalizeDb } from '@/domain/migrate';
import { createView } from '@/domain/ops';
import {
  buildAssetMetaJson,
  buildZip,
  exportLumirArchive,
  parseLumirBackupBytes,
  parseZip,
  serializeSyncSafeDb,
  sha256Hex,
  utf8Encode,
} from '@/lib/lumirArchive';
import type { InkStroke } from '@/domain/types';

function makeStroke(id: string): InkStroke {
  return {
    id,
    tool: 'pen',
    color: '#0369a1',
    size: 4,
    opacity: 1,
    points: [
      [12, 24, 0.5],
      [60, 80, 0.8],
    ],
  };
}

describe('Desktop lossless .lumir archive codec (compatible with Mobile & Vault)', () => {
  it('exports and restores full CrystalDb + PDF binary + whiteboard/PDF ink losslessly', async () => {
    const baseDb = buildSeedDb();
    const userLib = baseDb.libraries.find((l) => !l.isSystem)!;
    const { db, view: pdfView } = createView(baseDb, {
      libraryId: userLib.id,
      title: '桌面精读 PDF',
      viewType: 'pdf',
      pdf: { assetId: 'ast_desk_1', fileName: 'spec.pdf', fileSize: 8, pageCount: 10 },
    });
    const boardView = db.views.find((v) => v.viewType === 'board')!;

    db.prefs = {
      ...db.prefs,
      themeMode: 'sepia',
      fontMode: 'serif',
      ai: {
        mode: 'openai',
        apiKey: 'sk-desktop-secret',
        model: 'gpt-4o-mini',
        baseUrl: 'https://custom-proxy.example/v1',
      },
    };

    const store = new MemoryAssetStore();
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    await store.putAsset({
      id: 'ast_desk_1',
      kind: 'pdf',
      name: 'spec.pdf',
      mimeType: 'application/pdf',
      size: pdfBytes.byteLength,
      data: pdfBytes.buffer.slice(0),
      createdAt: 1700000000000,
      updatedAt: 1700000002000,
    });
    const boardStroke = makeStroke('stk_b0');
    const pdfStroke = makeStroke('stk_p1');
    await store.putPageStrokes(boardView.id, 0, [boardStroke]);
    await store.putPageStrokes(pdfView!.id, 1, [pdfStroke]);

    const archive = await exportLumirArchive(db, store, '2026-12-12');
    expect(archive.fileName).toBe('lumir-backup-2026-12-12.lumir');
    const entries = await parseZip(archive.bytes);
    expect(entries.has('.lumir/db.json')).toBe(true);
    expect(entries.has('.lumir/assets/ast_desk_1.bin')).toBe(true);
    expect(entries.has('.lumir/assets/ast_desk_1.meta.json')).toBe(true);
    expect(entries.has(`.lumir/annotations/${boardView.id}__0.json`)).toBe(true);
    expect(entries.has(`.lumir/annotations/${pdfView!.id}__1.json`)).toBe(true);

    const parsed = await parseLumirBackupBytes(archive.bytes);
    expect(parsed.kind).toBe('archive');
    expect(new Uint8Array(parsed.assets[0]!.data)).toEqual(pdfBytes);
    expect(parsed.annotations).toHaveLength(2);

    const restored = normalizeDb(parsed.rawDb);
    expect(checkInvariants(restored)).toEqual([]);
    expect(restored.prefs.ai?.apiKey).toBe('');
    expect(restored.prefs.ai?.baseUrl).toBe('');
    expect(restored.prefs.themeMode).toBe('sepia');
    expect(restored.prefs.fontMode).toBe('serif');
  });

  it('imports zipped Vault folder and legacy JSON backups', async () => {
    const db = buildSeedDb();
    const bin = new Uint8Array([9, 8, 7, 6]);
    const sha = await sha256Hex(bin);
    const meta = buildAssetMetaJson(
      {
        id: 'ast_m1',
        kind: 'pdf',
        name: 'mobile.pdf',
        mimeType: 'application/pdf',
        size: bin.byteLength,
        data: bin.buffer.slice(0),
        createdAt: 10,
        updatedAt: 20,
      },
      sha,
    );
    const zip = buildZip([
      { name: 'MobileVault/.lumir/db.json', data: utf8Encode(serializeSyncSafeDb(db)) },
      { name: 'MobileVault/.lumir/assets/ast_m1.bin', data: bin },
      { name: 'MobileVault/.lumir/assets/ast_m1.meta.json', data: utf8Encode(meta) },
    ]);
    const parsed = await parseLumirBackupBytes(zip);
    expect(parsed.kind).toBe('archive');
    expect(parsed.assets[0]!.name).toBe('mobile.pdf');

    const jsonBytes = utf8Encode(JSON.stringify({ app: 'crystal-pkm', data: db }));
    const parsedJson = await parseLumirBackupBytes(jsonBytes);
    expect(parsedJson.kind).toBe('json');
    expect(checkInvariants(normalizeDb(parsedJson.rawDb))).toEqual([]);
  });
});
