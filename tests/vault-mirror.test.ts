import { describe, expect, it } from 'vitest';
import { buildSeedDb } from '@/data/seed';
import { buildVaultMarkdownMirrors } from '@/data/markdownMirror';
import { MemoryAssetStore } from '@/data/assets';
import { arrayBufferToBase64, base64ToArrayBuffer } from '@/data/tauriFs';

describe('P0-1 Vault Markdown Mirror & Asset Sidecar', () => {
  it('generates frontmatter Markdown mirrors grouped by library without trashed cards', () => {
    const db = buildSeedDb();
    const visibleCount = db.cards.filter((c) => c.triageStatus !== 'trashed').length;
    const files = buildVaultMarkdownMirrors(db);

    expect(files.length).toBe(visibleCount);
    const paths = new Set(files.map((f) => f.relativePath.toLowerCase()));
    expect(paths.size).toBe(files.length);

    for (const file of files) {
      expect(file.relativePath.endsWith('.md')).toBe(true);
      expect(file.content.startsWith('---\n')).toBe(true);
      expect(file.content).toContain('\nid: ');
      expect(file.content).toContain('\nlibrary: ');
    }
  });

  it('round-trips binary payloads through chunked Base64 cleanly', () => {
    const sample = new Uint8Array(120_000);
    for (let i = 0; i < sample.length; i += 1) {
      sample[i] = (i * 31 + 7) & 0xff;
    }
    const encoded = arrayBufferToBase64(sample.buffer);
    const decoded = new Uint8Array(base64ToArrayBuffer(encoded));
    expect(decoded.length).toBe(sample.length);
    expect(decoded[0]).toBe(sample[0]);
    expect(decoded[54321]).toBe(sample[54321]);
    expect(decoded[sample.length - 1]).toBe(sample[sample.length - 1]);
  });

  it('stores and retrieves PDF text index pages in asset store', async () => {
    const store = new MemoryAssetStore();
    expect(await store.getPdfTextPages('asset_missing')).toBeNull();
    await store.putPdfTextPages('asset_pdf_1', ['Page 1 content', 'Page 2 content']);
    expect(await store.getPdfTextPages('asset_pdf_1')).toEqual(['Page 1 content', 'Page 2 content']);
    await store.deleteAsset('asset_pdf_1');
    expect(await store.getPdfTextPages('asset_pdf_1')).toBeNull();
  });
});
