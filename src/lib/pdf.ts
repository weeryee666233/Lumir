/**
 * 本地离线 PDF 解析与导入工具（v3.3）。
 *
 * - 通过动态 import 懒加载 `pdfjs-dist`，首屏零开销；
 * - Worker 通过 Vite `?url` 打包进本地静态资源，完全离线（适配 Web 与 Capacitor Android）；
 * - 原始 PDF 二进制写入旁路 `assets` 仓（IndexedDB ArrayBuffer），不受 1.5MB 附件限制。
 */

import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import { getAssetStore } from '@/data/assets';
import { newId } from '@/lib/id';
import type { PdfViewConfig } from '@/domain/types';

/** 单份 PDF 上限 120MB（旁路 ArrayBuffer 独立存储，不走 replaceAll）。 */
export const MAX_PDF_BYTES = 120 * 1024 * 1024;

let pdfjsReady: Promise<typeof import('pdfjs-dist')> | null = null;

async function getPdfJs(): Promise<typeof import('pdfjs-dist')> {
  if (!pdfjsReady) {
    pdfjsReady = (async () => {
      const [pdfjs, workerUrlMod] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrlMod.default;
      return pdfjs;
    })().catch((err) => {
      pdfjsReady = null;
      throw err;
    });
  }
  return pdfjsReady;
}

export async function loadPdfDocument(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  const pdfjs = await getPdfJs();
  // 拷贝一份 Uint8Array，防止 worker transfer 把原始 buffer detach
  const copy = new Uint8Array(data.slice(0));
  const task = pdfjs.getDocument({ data: copy });
  return task.promise;
}

/**
 * 渲染单页透明文本层（pdfjs-dist v4 TextLayer），用于阅读态划词摘录与复制。
 */
export async function renderPdfTextLayer(
  page: PDFPageProxy,
  container: HTMLDivElement,
  viewport: PageViewport,
): Promise<{ cancel: () => void; promise: Promise<void> }> {
  const pdfjs = await getPdfJs();
  container.innerHTML = '';
  container.style.setProperty('--scale-factor', String(viewport.scale));
  const textLayer = new pdfjs.TextLayer({
    textContentSource: page.streamTextContent(),
    container,
    viewport,
  });
  return {
    cancel: () => {
      try {
        textLayer.cancel();
      } catch {
        /* ignore */
      }
    },
    promise: textLayer.render(),
  };
}

/**
 * 分批异步提取整份 PDF 的纯文本分页数组（不阻塞主线程），结果写入旁路资产仓缓存。
 */
export async function extractPdfTextPages(
  doc: PDFDocumentProxy,
  maxPagesToIndex = 300,
): Promise<string[]> {
  const total = Math.min(doc.numPages, maxPagesToIndex);
  const pages: string[] = [];
  for (let p = 1; p <= total; p += 1) {
    try {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const parts: string[] = [];
      for (const item of content.items) {
        if ('str' in item && typeof item.str === 'string') {
          parts.push(item.str);
          if ('hasEOL' in item && item.hasEOL) parts.push('\n');
          else parts.push(' ');
        }
      }
      pages.push(parts.join('').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim());
    } catch {
      pages.push('');
    }
    if (p % 8 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return pages;
}

/** 确保指定 PDF 资产已有纯文本分页缓存；命中缓存直接返回，否则后台提取并落盘。 */
export async function ensurePdfTextIndex(
  assetId: string,
  doc: PDFDocumentProxy,
): Promise<string[]> {
  const store = getAssetStore();
  const cached = await store.getPdfTextPages(assetId);
  if (cached && cached.length > 0) return cached;
  const pages = await extractPdfTextPages(doc);
  if (pages.some((t) => t.length > 0)) {
    await store.putPdfTextPages(assetId, pages);
  }
  return pages;
}

export interface PdfPageTextHit {
  /** 1-based 页码 */
  page: number;
  text: string;
  score: number;
  isCurrentWindow: boolean;
}

/**
 * 在 PDF 纯文本分页索引中检索最相关页码（当前阅读页 ± 1 优先 + 查询词命中页）。
 */
export function searchPdfTextPages(
  pages: readonly string[],
  query: string,
  activePage: number | null | undefined,
  maxPages = 4,
): PdfPageTextHit[] {
  if (pages.length === 0) return [];
  const terms = query
    .toLowerCase()
    .split(/[\s,，。！？；：、?!.;:()[\]{}"']+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  // 中文短语切 2-gram 提升命中率
  const expanded = new Set<string>(terms);
  for (const t of terms) {
    if (/[\u4e00-\u9fff]{3,}/.test(t)) {
      for (let i = 0; i < t.length - 1; i += 1) {
        expanded.add(t.slice(i, i + 2));
      }
    }
  }
  const tokens = Array.from(expanded);
  const current = typeof activePage === 'number' && activePage >= 1 ? activePage : 1;

  const scored: PdfPageTextHit[] = [];
  for (let i = 0; i < pages.length; i += 1) {
    const pageNum = i + 1;
    const raw = pages[i]?.trim() ?? '';
    if (!raw) continue;
    const lower = raw.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (lower.includes(tok)) {
        score += tok.length >= 3 ? 3 : 1.5;
      }
    }
    const isCurrentWindow = Math.abs(pageNum - current) <= 1;
    if (pageNum === current) score += 2.5;
    else if (isCurrentWindow) score += 1.0;

    if (score > 0) {
      scored.push({
        page: pageNum,
        text: raw.slice(0, 1400),
        score,
        isCurrentWindow,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.page - b.page);
  return scored.slice(0, Math.max(1, maxPages));
}

export function isPdfFileLike(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type === 'application/pdf') return true;
  return /\.pdf$/i.test(file.name || '');
}

export function stripPdfExtension(fileName: string): string {
  const cleaned = fileName.replace(/\.pdf$/i, '').trim();
  return cleaned || 'PDF 文档';
}

export function formatBytes(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 导入本地 PDF 文件：校验 → 解析真实页数 → 存入旁路 `assets` 仓 → 返回轻量 `PdfViewConfig`。
 * 可传 `overrideAssetId` 用于「重新关联缺失的本地 PDF 原件」。
 */
export async function importPdfFileToAsset(
  file: File,
  overrideAssetId?: string,
): Promise<{ pdf: PdfViewConfig; suggestedTitle: string }> {
  if (!isPdfFileLike(file)) {
    throw new Error('请选择 .pdf 格式的文件');
  }
  if (file.size <= 0) {
    throw new Error('PDF 文件为空，无法导入');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error(`PDF 超过 ${Math.round(MAX_PDF_BYTES / (1024 * 1024))}MB 上限，请先拆分或压缩`);
  }

  const buffer = await file.arrayBuffer();
  const doc = await loadPdfDocument(buffer);
  const pageCount = Math.max(1, doc.numPages);
  await doc.destroy();

  const assetId = overrideAssetId || newId('asset');
  const timestamp = Date.now();
  await getAssetStore().putAsset({
    id: assetId,
    kind: 'pdf',
    name: file.name || '文档.pdf',
    mimeType: 'application/pdf',
    size: file.size,
    data: buffer,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  return {
    pdf: {
      assetId,
      fileName: file.name || '文档.pdf',
      fileSize: file.size,
      pageCount,
      currentPage: 1,
    },
    suggestedTitle: stripPdfExtension(file.name || 'PDF 文档'),
  };
}
