/**
 * 旁路二进制资产与视图墨迹仓储（v3.3）。
 *
 * 为什么独立于 `CrystalDb` 与 `replaceAll`：
 * - 核心知识库（libraries / views / viewItems / cards / bindings）维持全量原子事务（<10ms），
 *   不夹带几十 MB 的 PDF 原件或数万条逐页手写笔画；
 * - 原始 PDF 二进制（ArrayBuffer）存在 IndexedDB 的 `assets` 仓库；
 * - PDF 逐页荧光笔/手写涂鸦（page >= 1）和白板自由墨迹层（page = 0）存在 `annotations` 仓库，
 *   按 `(viewId, page)` 增量读写，互不阻塞。
 *
 * 浏览器不支持 IndexedDB（如 Node 单测或隐私模式）时自动回落到内存实现。
 */

import type { InkStroke } from '@/domain/types';
import { openCrystalDatabase } from './idb';

export type AssetKind = 'pdf' | 'image' | 'ink';

export interface AssetRecord {
  id: string;
  kind: AssetKind;
  name: string;
  mimeType: string;
  size: number;
  data: ArrayBuffer;
  createdAt: number;
  updatedAt: number;
}

export interface AnnotationPageRecord {
  /** 复合主键：`${viewId}#${page}`（白板墨迹层约定 page = 0，PDF 按 1-based 页码） */
  key: string;
  viewId: string;
  page: number;
  strokes: InkStroke[];
  updatedAt: number;
}

export interface PdfTextIndexRecord {
  assetId: string;
  pages: string[];
  updatedAt: number;
}

export interface CrystalAssetStore {
  readonly kind: 'tauri-fs' | 'indexeddb' | 'memory';
  putAsset(record: AssetRecord): Promise<void>;
  getAsset(id: string): Promise<AssetRecord | null>;
  deleteAsset(id: string): Promise<void>;
  listAssetIds(): Promise<string[]>;
  getPageStrokes(viewId: string, page: number): Promise<InkStroke[]>;
  putPageStrokes(viewId: string, page: number, strokes: InkStroke[]): Promise<void>;
  listViewAnnotatedPages(viewId: string): Promise<number[]>;
  listAllAnnotations?(): Promise<AnnotationPageRecord[]>;
  deleteViewAnnotations(viewId: string): Promise<void>;
  getPdfTextPages(assetId: string): Promise<string[] | null>;
  putPdfTextPages(assetId: string, pages: string[]): Promise<void>;
  clear(): Promise<void>;
}

export function annotationPageKey(viewId: string, page: number): string {
  return `${viewId}#${page}`;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 旁路请求失败'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 旁路事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 旁路事务被中止'));
  });
}

function cloneArrayBuffer(buf: ArrayBuffer): ArrayBuffer {
  return buf.slice(0);
}

// ---------------------------------------------------------------------------
// 内存实现（Node 单测 & 隐私模式回落）
// ---------------------------------------------------------------------------

export class MemoryAssetStore implements CrystalAssetStore {
  readonly kind = 'memory' as const;

  private readonly assets = new Map<string, AssetRecord>();

  private readonly annotations = new Map<string, AnnotationPageRecord>();

  private readonly pdfTexts = new Map<string, string[]>();

  async putAsset(record: AssetRecord): Promise<void> {
    this.assets.set(record.id, {
      ...record,
      data: cloneArrayBuffer(record.data),
    });
  }

  async getAsset(id: string): Promise<AssetRecord | null> {
    const found = this.assets.get(id);
    if (!found) return null;
    return { ...found, data: cloneArrayBuffer(found.data) };
  }

  async deleteAsset(id: string): Promise<void> {
    this.assets.delete(id);
    this.pdfTexts.delete(id);
  }

  async listAssetIds(): Promise<string[]> {
    return Array.from(this.assets.keys());
  }

  async getPageStrokes(viewId: string, page: number): Promise<InkStroke[]> {
    const rec = this.annotations.get(annotationPageKey(viewId, page));
    return rec ? rec.strokes.map((s) => ({ ...s, points: s.points.map((p) => [...p] as [number, number, number]) })) : [];
  }

  async putPageStrokes(viewId: string, page: number, strokes: InkStroke[]): Promise<void> {
    const key = annotationPageKey(viewId, page);
    if (strokes.length === 0) {
      this.annotations.delete(key);
      return;
    }
    this.annotations.set(key, {
      key,
      viewId,
      page,
      strokes: strokes.map((s) => ({ ...s, points: s.points.map((p) => [...p] as [number, number, number]) })),
      updatedAt: Date.now(),
    });
  }

  async listViewAnnotatedPages(viewId: string): Promise<number[]> {
    const pages: number[] = [];
    for (const rec of this.annotations.values()) {
      if (rec.viewId === viewId && rec.strokes.length > 0) pages.push(rec.page);
    }
    return pages.sort((a, b) => a - b);
  }

  async listAllAnnotations(): Promise<AnnotationPageRecord[]> {
    const out: AnnotationPageRecord[] = [];
    for (const rec of this.annotations.values()) {
      if (rec.strokes.length > 0) {
        out.push({
          ...rec,
          strokes: rec.strokes.map((s) => ({ ...s, points: s.points.map((p) => [...p] as [number, number, number]) })),
        });
      }
    }
    return out;
  }

  async deleteViewAnnotations(viewId: string): Promise<void> {
    for (const [key, rec] of this.annotations.entries()) {
      if (rec.viewId === viewId) this.annotations.delete(key);
    }
  }

  async getPdfTextPages(assetId: string): Promise<string[] | null> {
    const found = this.pdfTexts.get(assetId);
    return found ? [...found] : null;
  }

  async putPdfTextPages(assetId: string, pages: string[]): Promise<void> {
    this.pdfTexts.set(assetId, [...pages]);
  }

  async clear(): Promise<void> {
    this.assets.clear();
    this.annotations.clear();
    this.pdfTexts.clear();
  }
}

// ---------------------------------------------------------------------------
// IndexedDB 实现（浏览器 & Capacitor Android WebView）
// ---------------------------------------------------------------------------

export class IndexedDbAssetStore implements CrystalAssetStore {
  readonly kind = 'indexeddb' as const;

  private dbPromise: Promise<IDBDatabase> | null = null;

  private getDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openCrystalDatabase()
        .then((db) => {
          db.onclose = () => {
            this.dbPromise = null;
          };
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          return db;
        })
        .catch((err) => {
          this.dbPromise = null;
          throw err;
        });
    }
    return this.dbPromise;
  }

  async close(): Promise<void> {
    const pending = this.dbPromise;
    this.dbPromise = null;
    if (!pending) return;
    try {
      const db = await pending;
      db.close();
    } catch {
      // ignore
    }
  }

  async putAsset(record: AssetRecord): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction('assets', 'readwrite');
    tx.objectStore('assets').put(record);
    await transactionDone(tx);
  }

  async getAsset(id: string): Promise<AssetRecord | null> {
    const db = await this.getDb();
    const tx = db.transaction('assets', 'readonly');
    const result = await requestToPromise(tx.objectStore('assets').get(id));
    await transactionDone(tx);
    if (!result || typeof result !== 'object') return null;
    const record = result as AssetRecord;
    // pdf.js 传 ArrayBuffer 给 worker 时可能 detach，返回独立副本避免二次读取失效
    if (record.data instanceof ArrayBuffer) {
      return { ...record, data: cloneArrayBuffer(record.data) };
    }
    return record;
  }

  async deleteAsset(id: string): Promise<void> {
    const db = await this.getDb();
    const stores = db.objectStoreNames.contains('pdfTexts') ? ['assets', 'pdfTexts'] : ['assets'];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore('assets').delete(id);
    if (stores.includes('pdfTexts')) {
      tx.objectStore('pdfTexts').delete(id);
    }
    await transactionDone(tx);
  }

  async listAssetIds(): Promise<string[]> {
    const db = await this.getDb();
    const tx = db.transaction('assets', 'readonly');
    const keys = await requestToPromise(tx.objectStore('assets').getAllKeys());
    await transactionDone(tx);
    return keys.map(String);
  }

  async getPageStrokes(viewId: string, page: number): Promise<InkStroke[]> {
    const db = await this.getDb();
    const tx = db.transaction('annotations', 'readonly');
    const result = await requestToPromise(tx.objectStore('annotations').get(annotationPageKey(viewId, page)));
    await transactionDone(tx);
    if (!result || typeof result !== 'object') return [];
    const rec = result as AnnotationPageRecord;
    return Array.isArray(rec.strokes) ? rec.strokes : [];
  }

  async putPageStrokes(viewId: string, page: number, strokes: InkStroke[]): Promise<void> {
    const db = await this.getDb();
    const key = annotationPageKey(viewId, page);
    const tx = db.transaction('annotations', 'readwrite');
    const store = tx.objectStore('annotations');
    if (strokes.length === 0) {
      store.delete(key);
    } else {
      const record: AnnotationPageRecord = {
        key,
        viewId,
        page,
        strokes,
        updatedAt: Date.now(),
      };
      store.put(record);
    }
    await transactionDone(tx);
  }

  async listViewAnnotatedPages(viewId: string): Promise<number[]> {
    const db = await this.getDb();
    const tx = db.transaction('annotations', 'readonly');
    const all = (await requestToPromise(tx.objectStore('annotations').getAll())) as AnnotationPageRecord[];
    await transactionDone(tx);
    return all
      .filter((rec) => rec.viewId === viewId && Array.isArray(rec.strokes) && rec.strokes.length > 0)
      .map((rec) => rec.page)
      .sort((a, b) => a - b);
  }

  async listAllAnnotations(): Promise<AnnotationPageRecord[]> {
    const db = await this.getDb();
    const tx = db.transaction('annotations', 'readonly');
    const all = (await requestToPromise(tx.objectStore('annotations').getAll())) as AnnotationPageRecord[];
    await transactionDone(tx);
    return all.filter((rec) => Array.isArray(rec.strokes) && rec.strokes.length > 0);
  }

  async deleteViewAnnotations(viewId: string): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction('annotations', 'readwrite');
    const store = tx.objectStore('annotations');
    const all = (await requestToPromise(store.getAll())) as AnnotationPageRecord[];
    for (const rec of all) {
      if (rec.viewId === viewId) store.delete(rec.key);
    }
    await transactionDone(tx);
  }

  async getPdfTextPages(assetId: string): Promise<string[] | null> {
    const db = await this.getDb();
    if (!db.objectStoreNames.contains('pdfTexts')) return null;
    const tx = db.transaction('pdfTexts', 'readonly');
    const result = await requestToPromise(tx.objectStore('pdfTexts').get(assetId));
    await transactionDone(tx);
    if (!result || typeof result !== 'object') return null;
    const rec = result as PdfTextIndexRecord;
    return Array.isArray(rec.pages) ? rec.pages : null;
  }

  async putPdfTextPages(assetId: string, pages: string[]): Promise<void> {
    const db = await this.getDb();
    if (!db.objectStoreNames.contains('pdfTexts')) return;
    const tx = db.transaction('pdfTexts', 'readwrite');
    const record: PdfTextIndexRecord = {
      assetId,
      pages,
      updatedAt: Date.now(),
    };
    tx.objectStore('pdfTexts').put(record);
    await transactionDone(tx);
  }

  async clear(): Promise<void> {
    const db = await this.getDb();
    const stores = ['assets', 'annotations', 'pdfTexts'].filter((s) => db.objectStoreNames.contains(s));
    const tx = db.transaction(stores, 'readwrite');
    for (const s of stores) tx.objectStore(s).clear();
    await transactionDone(tx);
  }
}

// ---------------------------------------------------------------------------
// 单例入口
// ---------------------------------------------------------------------------

let activeAssetStore: CrystalAssetStore | null = null;

export function getAssetStore(): CrystalAssetStore {
  if (activeAssetStore) return activeAssetStore;
  if (typeof globalThis.indexedDB !== 'undefined') {
    activeAssetStore = new IndexedDbAssetStore();
  } else {
    activeAssetStore = new MemoryAssetStore();
  }
  return activeAssetStore;
}

export function setAssetStore(store: CrystalAssetStore | null): void {
  activeAssetStore = store;
}
