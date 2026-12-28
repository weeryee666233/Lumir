/**
 * PDF 阅读与手写批注视图（v3.3 · 第 4 种 WorkspaceView）。
 *
 * 设计理念（遵循 Crystal PKM 核心模型）：
 * - PDF 本身作为一个 `WorkspaceView`（`viewType: 'pdf'`），原件存在旁路 `assets` 仓；
 * - 零碎涂鸦 / 荧光笔属于视图墨迹层，按 `(viewId, page)` 存在旁路 `annotations` 仓，不污染卡片流；
 * - 有价值的摘录（区域截图摘录 / 手写便签卡 / 页码文字笔记）沉淀为正式 `NoteCard`，
 *   通过 `ViewCardItem`（带 `page` + 归一化 `anchorRect`）锚定到 PDF 页面，
 *   同时归属当前主库、天然可进导图 / 白板 / 看板与 AI 检索；
 * - 点击任意锚点卡直接用现有 Side-Peek 打开（平板右侧 44% 分栏，左侧继续看 PDF）。
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useApp } from '@/app/store';
import { PDF_JUMP_PAGE_EVENT, type PdfJumpPageDetail } from '@/app/events';
import { getAssetStore } from '@lumir/core/data/assets';
import { Icon } from '@/components/Icon';
import { InkCanvas, type InkMode } from '@/components/ink/InkCanvas';
import { Button, EmptyState, cn } from '@/components/ui';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import { newId } from '@lumir/core/lib/id';
import {
  DEFAULT_INK_HEIGHT,
  DEFAULT_INK_WIDTH,
  HIGHLIGHTER_PALETTE,
  HIGHLIGHTER_SIZES,
  PEN_PALETTE,
  PEN_SIZES,
  renderStrokesToCanvas,
} from '@lumir/core/lib/ink';
import {
  ensurePdfTextIndex,
  formatBytes,
  importPdfFileToAsset,
  loadPdfDocument,
  renderPdfTextLayer,
} from '@lumir/core/lib/pdf';
import { selectPdfViewCardsByPage, selectViewCards } from '@lumir/core/domain/selectors';
import {
  cardLabel,
  type Card,
  type InkStroke,
  type PdfAnchorRect,
  type ViewCardItem,
  type WorkspaceView,
} from '@lumir/core/domain/types';

type PdfToolMode = InkMode | 'crop';

const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2.4;
const ZOOM_STEP = 0.2;
/** PDF 虚拟窗口半径：仅保留当前页 ±3 页（最多 7 页）的 Canvas 与 TextLayer，远端页面自动释放显存防 OOM */
const PDF_RENDER_WINDOW_RADIUS = 3;
const EMPTY_MOUNTED_CARDS: ReadonlyArray<{ item: ViewCardItem; card: Card }> = [];

export interface PdfViewProps {
  activeView: WorkspaceView;
  viewActionsSlot?: ReactNode;
}

export function PdfView({ activeView, viewActionsSlot }: PdfViewProps) {
  const { state, actions } = useApp();
  const pdfMeta = activeView.config?.pdf;
  const assetId = pdfMeta?.assetId ?? '';
  const pageCount = pdfMeta?.pageCount ?? 1;

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [loading, setLoading] = useState(true);
  const [missingAsset, setMissingAsset] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [currentPage, setCurrentPage] = useState<number>(pdfMeta?.currentPage ?? 1);
  const [zoom, setZoom] = useState<number>(1);
  const [containerWidth, setContainerWidth] = useState<number>(760);

  const [tool, setTool] = useState<PdfToolMode>('read');
  const [penColor, setPenColor] = useState(PEN_PALETTE[1].color);
  const [highlighterColor, setHighlighterColor] = useState(HIGHLIGHTER_PALETTE[0].color);
  const [penSize, setPenSize] = useState<number>(PEN_SIZES[1]);
  const [highlighterSize, setHighlighterSize] = useState<number>(HIGHLIGHTER_SIZES[1]);
  const [penOnly, setPenOnly] = useState<boolean>(false);
  const [cardsDrawerOpen, setCardsDrawerOpen] = useState<boolean>(false);
  const [pageInputOpen, setPageInputOpen] = useState<boolean>(false);
  const [pageDraft, setPageDraft] = useState<string>('');
  const [relinkDragOver, setRelinkDragOver] = useState<boolean>(false);
  const [highlightedCardId, setHighlightedCardId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  // 页内搜索（Ctrl/⌘+F）状态
  const [pdfSearchOpen, setPdfSearchOpen] = useState<boolean>(false);
  const [pdfSearchQuery, setPdfSearchQuery] = useState<string>('');
  const [pdfTextPages, setPdfTextPages] = useState<string[] | null>(null);
  const [pdfOutline, setPdfOutline] = useState<Array<{ title: string; page: number; level: number }>>([]);
  const [drawerTab, setDrawerTab] = useState<'cards' | 'outline'>('cards');
  const [pdfSearchIdx, setPdfSearchIdx] = useState<number>(0);
  const pdfSearchInputRef = useRef<HTMLInputElement | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const pageNodeMapRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const relinkInputRef = useRef<HTMLInputElement | null>(null);
  const pageSaveTimerRef = useRef<number | null>(null);

  // 切换不同 PDF 视图时重置临时工具态与页码
  useEffect(() => {
    setCurrentPage(pdfMeta?.currentPage ?? 1);
    setTool('read');
    setPageInputOpen(false);
    setRelinkDragOver(false);
    setPdfSearchOpen(false);
    setPdfSearchQuery('');
    setPdfTextPages(null);
    setPdfSearchIdx(0);
    // 仅在切换视图 id 时重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView.id]);

  // 桌面快捷键：Ctrl/⌘+F 页内搜索 · Esc 退出搜索/画笔/框选 · Ctrl/⌘ + 滚轮/加减缩放 PDF
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setPdfSearchOpen(true);
        window.setTimeout(() => pdfSearchInputRef.current?.focus(), 20);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === 'Escape') {
        if (pdfSearchOpen) {
          event.preventDefault();
          setPdfSearchOpen(false);
          return;
        }
        if (tool !== 'read') {
          event.preventDefault();
          setTool('read');
          return;
        }
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
        if (event.key === '=' || event.key === '+') {
          event.preventDefault();
          setZoom((z) => Math.min(ZOOM_MAX, Math.round((z + ZOOM_STEP) * 10) / 10));
        } else if (event.key === '-') {
          event.preventDefault();
          setZoom((z) => Math.max(ZOOM_MIN, Math.round((z - ZOOM_STEP) * 10) / 10));
        } else if (event.key === '0') {
          event.preventDefault();
          setZoom(1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tool, pdfSearchOpen]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.1 : -0.1;
      setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((z + delta) * 10) / 10)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const viewCards = useMemo(() => selectViewCards(state.db, activeView.id), [state.db, activeView.id]);
  const cardsByPage = useMemo(() => selectPdfViewCardsByPage(state.db, activeView.id), [state.db, activeView.id]);
  const cardsMapByPage = useMemo(() => {
    const map = new Map<number, Array<{ item: ViewCardItem; card: Card }>>();
    for (const group of cardsByPage) map.set(group.page, group.items);
    return map;
  }, [cardsByPage]);

  // 监测容器宽度，用于适配平板 / 手机页宽
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const next = Math.max(280, Math.floor(el.clientWidth - 28));
      setContainerWidth(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 从旁路 assets 仓加载 PDF 二进制
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PDFDocumentProxy | null = null;
    setLoading(true);
    setMissingAsset(false);
    setLoadError(null);
    setPdfDoc(null);

    if (!assetId) {
      setLoading(false);
      setMissingAsset(true);
      return;
    }

    void (async () => {
      try {
        const asset = await getAssetStore().getAsset(assetId);
        if (cancelled) return;
        if (!asset) {
          setMissingAsset(true);
          setLoading(false);
          return;
        }
        const doc = await loadPdfDocument(asset.data);
        if (cancelled) {
          void doc.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setLoading(false);
        // Heptabase Pro：异步提取 PDF 书签目录（Outline / TOC），支持一键按章节跳转
        void (async () => {
          try {
            const rawOutline = await doc.getOutline();
            if (cancelled || !rawOutline || rawOutline.length === 0) {
              if (!cancelled) setPdfOutline([]);
              return;
            }
            const flat: Array<{ title: string; page: number; level: number }> = [];
            const walk = async (
              items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>,
              level: number,
            ) => {
              if (!items) return;
              for (const item of items) {
                if (cancelled || flat.length >= 240) return;
                let page = 1;
                try {
                  const dest =
                    typeof item.dest === 'string'
                      ? await doc.getDestination(item.dest)
                      : item.dest;
                  if (Array.isArray(dest) && dest[0]) {
                    const idx = await doc.getPageIndex(dest[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
                    if (Number.isFinite(idx)) page = idx + 1;
                  }
                } catch {
                  /* ignore malformed destination */
                }
                const title = String(item.title ?? '').trim();
                if (title) flat.push({ title, page, level });
                if (item.items && item.items.length > 0 && level < 3) {
                  await walk(item.items, level + 1);
                }
              }
            };
            await walk(rawOutline, 0);
            if (!cancelled) setPdfOutline(flat);
          } catch {
            if (!cancelled) setPdfOutline([]);
          }
        })();
        // P1-3：后台提取纯文本分页索引（缓存至旁路仓，同时驱动页内 Ctrl+F 搜索与 Lumir AI 按页检索）
        void ensurePdfTextIndex(assetId, doc)
          .then((pages) => {
            if (!cancelled && pages) setPdfTextPages(pages);
          })
          .catch(() => {
            /* 非致命：扫描版无文本层时静默忽略 */
          });
      } catch (err) {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'PDF 加载失败');
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadedDoc) void loadedDoc.destroy();
    };
  }, [assetId, reloadNonce]);

  // 打开时滚动到上次阅读页码
  useEffect(() => {
    if (!pdfDoc) return;
    const initial = pdfMeta?.currentPage ?? 1;
    if (initial <= 1) return;
    const timer = window.setTimeout(() => {
      const target = pageNodeMapRef.current.get(initial);
      target?.scrollIntoView({ behavior: 'auto', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
    // 只在文档刚加载完成时定位一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfDoc]);

  // 滚动防抖记录当前阅读页码
  const persistCurrentPage = useCallback(
    (page: number) => {
      setCurrentPage(page);
      if (pageSaveTimerRef.current !== null) window.clearTimeout(pageSaveTimerRef.current);
      pageSaveTimerRef.current = window.setTimeout(() => {
        actions.setPdfViewPage(activeView.id, page);
      }, 450);
    },
    [actions, activeView.id],
  );

  useEffect(() => {
    return () => {
      if (pageSaveTimerRef.current !== null) window.clearTimeout(pageSaveTimerRef.current);
    };
  }, []);

  const jumpToPage = useCallback(
    (page: number) => {
      const totalPages = Math.max(1, pdfDoc?.numPages ?? pageCount);
      const targetPage = Math.min(totalPages, Math.max(1, Math.floor(page)));
      persistCurrentPage(targetPage);
      const node = pageNodeMapRef.current.get(targetPage);
      node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [pageCount, pdfDoc?.numPages, persistCurrentPage],
  );

  // 同步当前阅读页码到全局状态（供 Lumir AI 感知正在看的 PDF 页）
  useEffect(() => {
    actions.setActivePdfPage(currentPage);
  }, [actions, currentPage]);

  useEffect(() => {
    return () => {
      actions.setActivePdfPage(null);
    };
  }, [actions]);

  // 响应 Lumir AI 回答里的 `[[pdf:page]]` 或卡片反链点击回跳（并脉冲高亮对应摘录锚点框）
  useEffect(() => {
    const onJump = (event: Event) => {
      const detail = (event as CustomEvent<PdfJumpPageDetail>).detail;
      if (!detail || typeof detail.page !== 'number') return;
      if (detail.viewId && detail.viewId !== activeView.id) return;
      jumpToPage(detail.page);
      if (detail.highlightCardId) {
        setHighlightedCardId(detail.highlightCardId);
        if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => {
          highlightTimerRef.current = null;
          setHighlightedCardId(null);
        }, 2800);
      }
    };
    window.addEventListener(PDF_JUMP_PAGE_EVENT, onJump);
    return () => {
      window.removeEventListener(PDF_JUMP_PAGE_EVENT, onJump);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, [activeView.id, jumpToPage]);

  // PDF 页内搜索命中列表（按页码与匹配次数聚合）
  const pdfSearchMatches = useMemo(() => {
    const q = pdfSearchQuery.trim().toLowerCase();
    if (!q || !pdfTextPages) return [] as Array<{ page: number; count: number; preview: string }>;
    const hits: Array<{ page: number; count: number; preview: string }> = [];
    for (let i = 0; i < pdfTextPages.length; i += 1) {
      const text = pdfTextPages[i] || '';
      const lower = text.toLowerCase();
      let idx = lower.indexOf(q);
      if (idx < 0) continue;
      let count = 0;
      const firstIdx = idx;
      while (idx >= 0) {
        count += 1;
        idx = lower.indexOf(q, idx + q.length);
      }
      const start = Math.max(0, firstIdx - 24);
      const preview = text.slice(start, start + 90).replace(/\s+/g, ' ').trim();
      hits.push({ page: i + 1, count, preview });
    }
    return hits;
  }, [pdfSearchQuery, pdfTextPages]);

  const jumpToSearchMatch = useCallback(
    (nextIdx: number) => {
      if (pdfSearchMatches.length === 0) return;
      const wrapped = ((nextIdx % pdfSearchMatches.length) + pdfSearchMatches.length) % pdfSearchMatches.length;
      setPdfSearchIdx(wrapped);
      jumpToPage(pdfSearchMatches[wrapped].page);
    },
    [jumpToPage, pdfSearchMatches],
  );

  // 滚动时 rAF 节流推算当前页码（避免 120Hz 同步 getBoundingClientRect 回流风暴）
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = scrollRef.current;
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      const midY = containerRect.top + containerRect.height * 0.35;
      let bestPage = currentPageRef.current;
      let bestDist = Infinity;
      for (const [page, node] of pageNodeMapRef.current.entries()) {
        const rect = node.getBoundingClientRect();
        if (rect.top <= midY && rect.bottom >= midY) {
          bestPage = page;
          break;
        }
        const dist = Math.abs(rect.top - midY);
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = page;
        }
      }
      if (bestPage !== currentPageRef.current) persistCurrentPage(bestPage);
    });
  }, [persistCurrentPage]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const handleOpenCardPeek = useCallback(
    (cardId: string) => actions.openEditor(cardId, 'peek'),
    [actions],
  );
  const handleCopyNotice = useCallback((msg: string) => actions.showToast(msg), [actions]);
  const registerPageNode = useCallback((pageNum: number, node: HTMLDivElement | null) => {
    if (node) pageNodeMapRef.current.set(pageNum, node);
    else pageNodeMapRef.current.delete(pageNum);
  }, []);

  // 在当前页新建「手写便签卡」（正式 NoteCard + 锚定到当前页 + Side-Peek 打开）
  const createHandwritingCardOnPage = useCallback(
    (page: number) => {
      const created = actions.createPdfExcerptCard({
        viewId: activeView.id,
        page,
        doc: {
          version: 1,
          blocks: [
            {
              type: 'heading',
              props: { level: 3 },
              content: [{ type: 'text', text: `${activeView.title} · P.${page} 手写笔记` }],
            },
            {
              type: 'ink',
              props: {
                strokes: '[]',
                width: DEFAULT_INK_WIDTH,
                height: DEFAULT_INK_HEIGHT,
                caption: `${activeView.title} P.${page}`,
              },
            },
          ],
        },
      });
      if (created) {
        actions.openEditor(created.card.id, 'peek');
      }
    },
    [actions, activeView.id, activeView.title],
  );

  // 在当前页新建「文字摘录卡」
  const createTextCardOnPage = useCallback(
    (page: number) => {
      const created = actions.createPdfExcerptCard({
        viewId: activeView.id,
        page,
        doc: {
          version: 1,
          blocks: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: `【${activeView.title} · P.${page}】` }],
            },
          ],
        },
      });
      if (created) {
        actions.openEditor(created.card.id, 'peek');
      }
    },
    [actions, activeView.id, activeView.title],
  );

  // 框选区域摘录成卡（合成 PDF 页面 + 页上手写墨迹快照 → 正式 NoteCard + 锚点）
  const handleCropExcerpt = useCallback(
    (page: number, anchorRect: PdfAnchorRect, imageDataUrl: string) => {
      const created = actions.createPdfExcerptCard({
        viewId: activeView.id,
        page,
        anchorRect,
        doc: {
          version: 1,
          blocks: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: `${activeView.title} · 第 ${page} 页摘录` }],
            },
            {
              type: 'image',
              props: {
                url: imageDataUrl,
                name: `${activeView.title}-p${page}.webp`,
                caption: `P.${page} 摘录`,
                previewWidth: 480,
              },
            },
          ],
        },
      });
      if (created) {
        setTool('read');
        actions.openEditor(created.card.id, 'peek');
      }
    },
    [actions, activeView.id, activeView.title],
  );

  // P1-3 + Heptabase Pro：文本层划词摘录成卡（支持多色高亮 + 锚点页码定位）
  const handleTextExcerpt = useCallback(
    (
      page: number,
      anchorRect: PdfAnchorRect,
      selectedText: string,
      highlightColor?: 'amber' | 'jade' | 'accent' | 'rose',
    ) => {
      const cleaned = selectedText.replace(/\s+/g, ' ').trim();
      if (!cleaned) return;
      const created = actions.createPdfExcerptCard({
        viewId: activeView.id,
        page,
        anchorRect,
        highlightColor,
        doc: {
          version: 1,
          blocks: [
            {
              type: 'quote',
              content: [{ type: 'text', text: cleaned }],
            },
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: `摘自「${activeView.title}」第 ${page} 页`,
                  styles: { italic: true, textColor: 'gray' },
                },
              ],
            },
          ],
        },
      });
      if (created) {
        actions.openEditor(created.card.id, 'peek');
        actions.showToast(`已摘录第 ${page} 页文字为卡片`);
      }
    },
    [actions, activeView.id, activeView.title],
  );

  // Heptabase Pro：一键在右半分屏打开同库白板，边读 PDF 边整理卡片
  const openPairedBoardSplit = useCallback(() => {
    const existingBoard = state.db.views.find(
      (v) => v.viewType === 'board' && v.libraryId === activeView.libraryId,
    );
    const boardId =
      existingBoard?.id ??
      actions.createQuickView('board', {
        libraryId: activeView.libraryId,
        title: `${activeView.title} · 阅读白板`,
        navigate: false,
      });
    if (!boardId) return;
    actions.openSplitPane('horizontal', { kind: 'view', viewId: boardId, mode: 'canvas' });
    actions.showToast('已在右侧分屏打开对照白板');
  }, [actions, activeView.libraryId, activeView.title, state.db.views]);

  const secondaryRoute = state.ui.splitPane?.secondaryRoute;
  const splitBoardViewId =
    secondaryRoute?.kind === 'view' &&
    state.db.views.find((v) => v.id === secondaryRoute.viewId)?.viewType === 'board'
      ? secondaryRoute.viewId
      : null;

  // P1-3：划词直接问 Lumir AI（翻译 / 解释 / 总结）
  const handleAskAiSelection = useCallback(
    (page: number, selectedText: string) => {
      const cleaned = selectedText.replace(/\s+/g, ' ').trim();
      if (!cleaned) return;
      actions.openAiSheet({
        scope: 'current',
        initialPrompt: `请结合当前 PDF 第 ${page} 页的上下文，解释并提炼以下选段的核心含义（若为外文请先给流畅中文翻译）：\n\n> ${cleaned.slice(0, 1200)}`,
        autoSend: true,
      });
    },
    [actions],
  );

  // 重新关联缺失的本地 PDF 原件（比如从纯 JSON 备份恢复到新设备后）
  const handleRelinkFile = async (file: File | undefined) => {
    if (!file || !assetId) return;
    try {
      await importPdfFileToAsset(file, assetId);
      setReloadNonce((n) => n + 1);
      actions.showToast('已重新关联本地 PDF 原件');
    } catch (err) {
      actions.reportError(err instanceof Error ? err.message : '关联 PDF 失败');
    } finally {
      if (relinkInputRef.current) relinkInputRef.current.value = '';
    }
  };

  const activeColor = tool === 'highlighter' ? highlighterColor : penColor;
  const activeSize = tool === 'highlighter' ? highlighterSize : penSize;
  const palette = tool === 'highlighter' ? HIGHLIGHTER_PALETTE : PEN_PALETTE;
  const pageNumbers = useMemo(
    () => Array.from({ length: pdfDoc?.numPages ?? pageCount }, (_, i) => i + 1),
    [pdfDoc?.numPages, pageCount],
  );

  const pageWidthPx = Math.round(Math.min(containerWidth, 920) * zoom);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-paper-deep/65" data-pdf-view="true">
      {/* 顶部精简阅读栏：摘录抽屉 / 翻页 / 搜索 | 建卡 / 对照白板 / 视图菜单 */}
      <div
        data-board-chrome="true"
        className="z-20 flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-surface/92 px-2.5 py-1.5 backdrop-blur-md"
      >
        {/* 左侧：摘录抽屉 + 翻页 + 搜索 */}
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCardsDrawerOpen((v) => !v)}
            aria-expanded={cardsDrawerOpen}
            title="查看本 PDF 挂载的所有摘录与手写卡片"
            className={cn(
              'press inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-caption font-medium transition-colors',
              cardsDrawerOpen
                ? 'bg-ink-900 text-white'
                : 'bg-paper-deep text-ink-700 hover:bg-line-soft',
            )}
          >
            <Icon name="cards" className="h-3.5 w-3.5" />
            <span className="font-mono text-micro tabular-nums">{viewCards.length}</span>
          </button>

          <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-paper-deep px-1 py-0.5">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => jumpToPage(currentPage - 1)}
              aria-label="上一页"
              className="press grid h-6 w-6 place-items-center rounded text-ink-600 hover:bg-black/[0.06] disabled:opacity-30"
            >
              <Icon name="chevronLeft" className="h-3.5 w-3.5" />
            </button>
            {pageInputOpen ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const parsed = Number.parseInt(pageDraft, 10);
                  setPageInputOpen(false);
                  if (Number.isFinite(parsed)) jumpToPage(parsed);
                }}
                className="flex items-center"
              >
                <input
                  autoFocus
                  type="number"
                  min={1}
                  max={pdfDoc?.numPages ?? pageCount}
                  value={pageDraft}
                  onChange={(event) => setPageDraft(event.target.value)}
                  onBlur={() => setPageInputOpen(false)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.stopPropagation();
                      setPageInputOpen(false);
                    }
                  }}
                  aria-label="跳转到页码"
                  className="h-5 w-12 rounded border border-accent-400 bg-surface px-1 text-center font-mono text-micro tabular-nums text-ink-900 focus:outline-none"
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setPageDraft(String(currentPage));
                  setPageInputOpen(true);
                }}
                title="点击输入页码跳转"
                className="press rounded px-1.5 py-0.5 font-mono text-micro tabular-nums text-ink-600 hover:bg-black/[0.06]"
              >
                {currentPage}/{pdfDoc?.numPages ?? pageCount}
              </button>
            )}
            <button
              type="button"
              disabled={currentPage >= (pdfDoc?.numPages ?? pageCount)}
              onClick={() => jumpToPage(currentPage + 1)}
              aria-label="下一页"
              className="press grid h-6 w-6 place-items-center rounded text-ink-600 hover:bg-black/[0.06] disabled:opacity-30"
            >
              <Icon name="chevronRight" className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setPdfSearchOpen((v) => !v);
              window.setTimeout(() => pdfSearchInputRef.current?.focus(), 20);
            }}
            aria-label="在 PDF 中搜索 (Ctrl+F)"
            title="在 PDF 中搜索 (Ctrl+F)"
            className={cn(
              'press grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors',
              pdfSearchOpen
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
            )}
          >
            <Icon name="search" className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 右侧：在当前页建卡（手写卡 / 笔记卡）+ 对照白板 + 视图操作 */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => createHandwritingCardOnPage(currentPage)}
            title="在当前页新建手写卡片（写入主库并锚定到本页）"
            className="press inline-flex h-8 items-center gap-1 rounded-lg bg-accent-50 px-2.5 text-caption font-medium text-accent-700 hover:bg-accent-100"
          >
            <Icon name="pen" className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">手写卡</span>
          </button>
          <button
            type="button"
            onClick={() => createTextCardOnPage(currentPage)}
            title="在当前页新建笔记卡片"
            className="press inline-flex h-8 items-center gap-1 rounded-lg bg-paper-deep px-2.5 text-caption font-medium text-ink-700 hover:bg-line-soft"
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">笔记卡</span>
          </button>
          <button
            type="button"
            onClick={openPairedBoardSplit}
            title="在右侧分屏打开同库白板，边读 PDF 边可视化整理摘录卡片"
            className="press inline-flex h-8 items-center gap-1 rounded-lg bg-paper-deep px-2 text-caption font-medium text-ink-700 hover:bg-accent-50 hover:text-accent-700"
          >
            <Icon name="board" className="h-3.5 w-3.5" />
            <span className="hidden md:inline">对照白板</span>
          </button>
          {viewActionsSlot ? (
            <>
              <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
              {viewActionsSlot}
            </>
          ) : null}
        </div>
      </div>

      {/* 页内全文搜索浮条（Ctrl/⌘+F） */}
      {pdfSearchOpen ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-line-soft bg-surface/95 px-3 py-1.5 text-caption">
          <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
          <input
            ref={pdfSearchInputRef}
            value={pdfSearchQuery}
            onChange={(e) => {
              setPdfSearchQuery(e.target.value);
              setPdfSearchIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                jumpToSearchMatch(e.shiftKey ? pdfSearchIdx - 1 : pdfSearchIdx + 1);
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                setPdfSearchOpen(false);
              }
            }}
            placeholder={pdfTextPages ? '搜索本 PDF 全文（Enter 跳下一处）…' : '正在后台提取 PDF 文本索引…'}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink-900 outline-none placeholder:text-ink-400"
          />
          {pdfSearchQuery.trim() ? (
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-400">
              {pdfSearchMatches.length > 0
                ? `${Math.min(pdfSearchIdx + 1, pdfSearchMatches.length)}/${pdfSearchMatches.length} 页`
                : '0 匹配'}
            </span>
          ) : null}
          <button
            type="button"
            disabled={pdfSearchMatches.length === 0}
            onClick={() => jumpToSearchMatch(pdfSearchIdx - 1)}
            aria-label="上一处匹配"
            className="press grid h-6 w-6 place-items-center rounded text-ink-600 hover:bg-black/[0.06] disabled:opacity-30"
          >
            <Icon name="chevronLeft" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={pdfSearchMatches.length === 0}
            onClick={() => jumpToSearchMatch(pdfSearchIdx + 1)}
            aria-label="下一处匹配"
            className="press grid h-6 w-6 place-items-center rounded text-ink-600 hover:bg-black/[0.06] disabled:opacity-30"
          >
            <Icon name="chevronRight" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setPdfSearchOpen(false)}
            aria-label="关闭搜索"
            className="press grid h-6 w-6 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
          >
            <Icon name="close" className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* 框选摘录提示条 */}
      {tool === 'crop' ? (
        <div className="flex shrink-0 items-center justify-between bg-accent-600 px-3 py-1.5 text-caption text-white">
          <span>在任意 PDF 页面上拖拽框选区域，自动截图（含页上笔迹）并生成一张锚定卡片</span>
          <button
            type="button"
            onClick={() => setTool('read')}
            className="rounded-md bg-white/20 px-2 py-0.5 text-micro font-medium hover:bg-white/30"
          >
            退出框选
          </button>
        </div>
      ) : null}

      {/* 主体：PDF 滚动阅读区 + 可选左侧/浮层「本 PDF 卡片索引」 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {cardsDrawerOpen ? (
          <aside
            aria-label="本 PDF 卡片列表"
            className="z-20 flex w-64 shrink-0 flex-col border-r border-line bg-surface/96 shadow-card backdrop-blur-md max-[759px]:absolute max-[759px]:inset-y-0 max-[759px]:left-0"
          >
            <div className="flex items-center justify-between border-b border-line-soft px-3 py-2">
              <div className="flex items-center gap-1 rounded-lg bg-paper-deep p-0.5">
                <button
                  type="button"
                  onClick={() => setDrawerTab('cards')}
                  className={cn(
                    'press rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors',
                    drawerTab === 'cards'
                      ? 'bg-surface text-ink-950 shadow-hairline'
                      : 'text-ink-500 hover:text-ink-900',
                  )}
                >
                  摘录 ({viewCards.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab('outline')}
                  className={cn(
                    'press rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors',
                    drawerTab === 'outline'
                      ? 'bg-surface text-ink-950 shadow-hairline'
                      : 'text-ink-500 hover:text-ink-900',
                  )}
                >
                  目录 {pdfOutline.length > 0 ? `(${pdfOutline.length})` : ''}
                </button>
              </div>
              <button
                type="button"
                onClick={() => setCardsDrawerOpen(false)}
                aria-label="关闭侧边栏"
                className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05]"
              >
                <Icon name="close" className="h-4 w-4" />
              </button>
            </div>

            {drawerTab === 'outline' ? (
              <div className="no-scrollbar flex-1 space-y-0.5 overflow-y-auto p-2">
                {pdfOutline.length === 0 ? (
                  <p className="px-2 py-8 text-center text-caption text-ink-400">
                    该 PDF 未内嵌章节目录书签。
                  </p>
                ) : (
                  pdfOutline.map((entry, idx) => (
                    <button
                      key={`${entry.page}-${idx}`}
                      type="button"
                      onClick={() => jumpToPage(entry.page)}
                      style={{ paddingLeft: `${8 + entry.level * 12}px` }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg py-1.5 pr-2 text-left text-[12px] transition-colors hover:bg-paper-deep',
                        currentPage === entry.page
                          ? 'bg-accent-50 font-semibold text-accent-700'
                          : 'text-ink-700',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                      <span className="shrink-0 font-mono text-[10.5px] text-ink-400">
                        {entry.page}
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : (
            <div className="no-scrollbar flex-1 space-y-3 overflow-y-auto p-2.5">
              {cardsByPage.length === 0 ? (
                <p className="px-2 py-6 text-center text-caption text-ink-400">
                  还没有挂载卡片。点顶栏「手写卡」「笔记卡」或底栏「框选摘录」，内容会同时沉淀到主库卡片流。
                </p>
              ) : (
                cardsByPage.map((group) => (
                  <div key={group.page} className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() => jumpToPage(group.page)}
                      className="flex w-full items-center justify-between rounded-md px-1.5 py-0.5 text-left text-micro font-semibold text-ink-500 hover:bg-paper-deep"
                    >
                      <span>第 {group.page} 页</span>
                      <span className="font-mono text-ink-400">{group.items.length}</span>
                    </button>
                    {group.items.map(({ item, card }) => (
                      <div
                        key={item.id}
                        className="group flex items-start gap-1 rounded-xl border border-line-soft bg-paper/70 px-2.5 py-2 transition-colors hover:border-accent-300 hover:bg-accent-50/40"
                      >
                        {item.highlightColor ? (
                          <span
                            className={cn(
                              'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                              item.highlightColor === 'amber'
                                ? 'bg-amber-400'
                                : item.highlightColor === 'jade'
                                  ? 'bg-emerald-500'
                                  : item.highlightColor === 'rose'
                                    ? 'bg-rose-500'
                                    : 'bg-sky-500',
                            )}
                          />
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            jumpToPage(group.page);
                            setHighlightedCardId(card.id);
                            actions.openEditor(card.id, 'peek');
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="line-clamp-2 text-caption font-medium text-ink-800">{cardLabel(card)}</p>
                        </button>
                        {splitBoardViewId ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              actions.mountCardToView(splitBoardViewId, card.id);
                            }}
                            title="一键发送到右侧对照白板"
                            className="press mt-0.5 rounded-md bg-accent-50 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-700 opacity-0 transition-opacity hover:bg-accent-100 group-hover:opacity-100 focus-visible:opacity-100"
                          >
                            →白板
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            actions.openMountView(card.id);
                          }}
                          aria-label={`把「${cardLabel(card)}」挂载到白板或导图`}
                          title="挂载到白板 / 导图 / 看板"
                          className="press mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-400 opacity-0 transition-opacity hover:bg-accent-100/70 hover:text-accent-700 group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Icon name="pinView" className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
            )}
          </aside>
        ) : null}

        {/* PDF 页面流 */}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-auto px-3 pb-20 pt-4 sm:px-5"
        >
          {loading ? (
            <div className="grid h-full place-items-center text-body text-ink-400">正在加载本地 PDF…</div>
          ) : missingAsset ? (
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setRelinkDragOver(true);
              }}
              onDragLeave={() => setRelinkDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setRelinkDragOver(false);
                const dropped = event.dataTransfer.files?.[0];
                if (dropped) void handleRelinkFile(dropped);
              }}
              className={cn(
                'mx-auto max-w-md rounded-2xl border border-dashed py-12 transition-colors',
                relinkDragOver ? 'border-accent-400 bg-accent-50/50' : 'border-transparent',
              )}
            >
              <EmptyState
                icon={<Icon name="pdf" className="h-6 w-6" />}
                title="这台设备上还没有该 PDF 原件"
                description={
                  pdfMeta
                    ? `原文件「${pdfMeta.fileName}」未存于当前设备的本地附件仓（例如刚从 JSON 轻备份恢复）。点击或拖拽该 PDF 到此处即可恢复阅读，所有摘录卡片和页码锚点均完好保留。`
                    : 'PDF 资产引用缺失。'
                }
                action={
                  <>
                    <input
                      ref={relinkInputRef}
                      type="file"
                      accept="application/pdf,.pdf"
                      className="hidden"
                      onChange={(event) => void handleRelinkFile(event.target.files?.[0])}
                    />
                    <Button variant="solid" size="sm" onClick={() => relinkInputRef.current?.click()}>
                      重新关联本地 PDF
                    </Button>
                  </>
                }
              />
            </div>
          ) : loadError ? (
            <div className="mx-auto max-w-md py-12">
              <EmptyState
                icon={<Icon name="alert" className="h-6 w-6 text-rose-500" />}
                title="PDF 打开失败"
                description={loadError}
              />
            </div>
          ) : pdfDoc ? (
            <div className="mx-auto flex flex-col items-center gap-4 pb-16">
              {pageNumbers.map((pageNumber) => (
                <PdfPageSurface
                  key={`${activeView.id}:${pageNumber}`}
                  viewId={activeView.id}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNumber}
                  isInWindow={Math.abs(pageNumber - currentPage) <= PDF_RENDER_WINDOW_RADIUS}
                  targetWidth={pageWidthPx}
                  tool={tool}
                  color={activeColor}
                  size={activeSize}
                  penOnly={penOnly}
                  mountedCards={cardsMapByPage.get(pageNumber) ?? EMPTY_MOUNTED_CARDS}
                  highlightedCardId={highlightedCardId}
                  searchQuery={pdfSearchOpen ? pdfSearchQuery : ''}
                  onOpenCard={handleOpenCardPeek}
                  onOpenPageCards={() => setCardsDrawerOpen(true)}
                  onCropExcerpt={handleCropExcerpt}
                  onTextExcerpt={handleTextExcerpt}
                  onAskAiSelection={handleAskAiSelection}
                  onCopyNotice={handleCopyNotice}
                  registerPageNode={registerPageNode}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {/* 底部居中浮动标注工具坞（与白板工具坞统一空间规范） */}
      <div
        data-board-chrome="true"
        data-pdf-dock="true"
        aria-label="PDF 批注工具栏"
        className="pointer-events-auto absolute bottom-3 left-1/2 z-20 -translate-x-1/2"
      >
        {(tool === 'pen' || tool === 'highlighter' || tool === 'eraser') ? (
          <div className="animate-pop-in absolute bottom-full left-1/2 mb-1.5 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-xl border border-line bg-surface/95 px-2.5 py-1.5 shadow-float backdrop-blur-md">
            {(tool === 'pen' || tool === 'highlighter') ? (
              <>
                <div className="flex items-center gap-1">
                  {palette.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => (tool === 'highlighter' ? setHighlighterColor(c.color) : setPenColor(c.color))}
                      aria-label={c.label}
                      title={c.label}
                      className={cn(
                        'h-4 w-4 rounded-full border transition-transform',
                        activeColor === c.color
                          ? 'scale-115 border-ink-900 ring-2 ring-accent-200'
                          : 'border-black/15',
                      )}
                      style={{ backgroundColor: c.color }}
                    />
                  ))}
                </div>
                <span className="h-4 w-px bg-line" aria-hidden="true" />
                <div className="flex items-center gap-0.5">
                  {(tool === 'highlighter' ? HIGHLIGHTER_SIZES : PEN_SIZES).map((sz, idx) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => (tool === 'highlighter' ? setHighlighterSize(sz) : setPenSize(sz))}
                      aria-label={`笔宽 ${idx + 1}`}
                      className={cn(
                        'grid h-6 w-6 place-items-center rounded-md',
                        activeSize === sz ? 'bg-accent-100 text-accent-700' : 'text-ink-400 hover:bg-black/[0.05]',
                      )}
                    >
                      <span
                        className="rounded-full bg-current"
                        style={{ width: `${4 + idx * 3}px`, height: `${4 + idx * 3}px` }}
                      />
                    </button>
                  ))}
                </div>
                <span className="h-4 w-px bg-line" aria-hidden="true" />
              </>
            ) : null}
            <button
              type="button"
              onClick={() => setPenOnly((v) => !v)}
              title={penOnly ? '已开启仅手写笔防误触（手指可直接滚动缩放）' : '点击开启仅手写笔防误触'}
              className={cn(
                'press rounded-lg px-2 py-0.5 text-micro font-medium transition-colors',
                penOnly ? 'bg-accent-600 text-white' : 'bg-black/[0.05] text-ink-600 hover:bg-black/[0.08]',
              )}
            >
              {penOnly ? '仅笔' : '笔+触'}
            </button>
          </div>
        ) : null}

        <div className="flex items-center gap-0.5 rounded-2xl border border-line bg-surface/95 p-1 shadow-float backdrop-blur-md">
          {(
            [
              { id: 'read', icon: 'hand', label: '阅读' },
              { id: 'pen', icon: 'pen', label: '钢笔' },
              { id: 'highlighter', icon: 'highlighter', label: '荧光笔' },
              { id: 'eraser', icon: 'eraser', label: '橡皮' },
              { id: 'crop', icon: 'crop', label: '框选摘录' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTool(item.id)}
              aria-pressed={tool === item.id}
              title={item.label}
              className={cn(
                'press inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-2.5 text-caption font-medium transition-colors',
                tool === item.id
                  ? 'bg-ink-900 text-white'
                  : 'text-ink-600 hover:bg-black/[0.05] hover:text-ink-900',
              )}
            >
              <Icon name={item.icon} className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden min-[520px]:inline">{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 右下角统一缩放胶囊（与白板 / 导图 / 图谱位置一致） */}
      <div
        data-board-chrome="true"
        aria-label="PDF 缩放"
        className="pointer-events-auto absolute bottom-3 right-3 z-20 hidden items-center gap-0.5 rounded-xl border border-line bg-surface/95 p-0.5 shadow-card backdrop-blur min-[640px]:flex"
      >
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(ZOOM_MIN, Math.round((z - ZOOM_STEP) * 10) / 10))}
          aria-label="缩小"
          disabled={zoom <= ZOOM_MIN}
          className="press grid h-7 w-7 place-items-center rounded-lg font-mono text-caption text-ink-600 hover:bg-paper-deep disabled:opacity-30"
        >
          −
        </button>
        <button
          type="button"
          onClick={() => setZoom(1)}
          title="重置 100% / 适配页宽"
          className="press min-w-[2.8rem] rounded-lg px-1 py-0.5 text-center font-mono text-micro tabular-nums text-ink-500 hover:bg-paper-deep hover:text-ink-900"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(ZOOM_MAX, Math.round((z + ZOOM_STEP) * 10) / 10))}
          aria-label="放大"
          disabled={zoom >= ZOOM_MAX}
          className="press grid h-7 w-7 place-items-center rounded-lg font-mono text-caption text-ink-600 hover:bg-paper-deep disabled:opacity-30"
        >
          +
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 单页 PDF 表面（懒渲染 PDF Canvas + 同步墨迹层 + 锚点卡片 + 框选摘录）
// ---------------------------------------------------------------------------

interface PdfPageSurfaceProps {
  viewId: string;
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  /** 是否处于活跃渲染窗口（当前页 ±3 页）：窗口外自动卸载 Canvas / InkCanvas 释放显存 */
  isInWindow: boolean;
  targetWidth: number;
  tool: PdfToolMode;
  color: string;
  size: number;
  penOnly: boolean;
  mountedCards: ReadonlyArray<{ item: ViewCardItem; card: Card }>;
  highlightedCardId: string | null;
  searchQuery?: string;
  onOpenCard: (cardId: string) => void;
  onOpenPageCards: () => void;
  onCropExcerpt: (page: number, rect: PdfAnchorRect, imageDataUrl: string) => void;
  onTextExcerpt: (
    page: number,
    rect: PdfAnchorRect,
    selectedText: string,
    highlightColor?: 'amber' | 'jade' | 'accent' | 'rose',
  ) => void;
  onAskAiSelection: (page: number, selectedText: string) => void;
  onCopyNotice: (message: string) => void;
  registerPageNode: (pageNumber: number, node: HTMLDivElement | null) => void;
}

interface TextSelectionDraft {
  text: string;
  anchorRect: PdfAnchorRect;
  lineRects: PdfAnchorRect[];
  /** 浮动工具条在当前页内的定位（百分比） */
  barX: number;
  barY: number;
}

const PdfPageSurface = memo(function PdfPageSurface({
  viewId,
  pdfDoc,
  pageNumber,
  isInWindow,
  targetWidth,
  tool,
  color,
  size,
  penOnly,
  mountedCards,
  highlightedCardId,
  searchQuery,
  onOpenCard,
  onOpenPageCards,
  onCropExcerpt,
  onTextExcerpt,
  onAskAiSelection,
  onCopyNotice,
  registerPageNode,
}: PdfPageSurfaceProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>({ width: 595, height: 842 });
  const [strokes, setStrokes] = useState<InkStroke[]>([]);
  const strokesRef = useRef<InkStroke[]>([]);
  strokesRef.current = strokes;

  // 框选状态（归一化 0..1）
  const [cropDraft, setCropDraft] = useState<PdfAnchorRect | null>(null);
  const cropStartRef = useRef<{ x: number; y: number } | null>(null);

  // P1-3：阅读态划词浮条状态
  const [textSel, setTextSel] = useState<TextSelectionDraft | null>(null);
  const [textLayerReadyRev, setTextLayerReadyRev] = useState(0);

  // Heptabase Pro：页内关键词高亮（直接在渲染好的文本层 span 上标记命中项）
  useEffect(() => {
    const container = textLayerRef.current;
    if (!container) return;
    const q = (searchQuery ?? '').trim().toLowerCase();
    const spans = container.querySelectorAll<HTMLElement>('span');
    for (const span of spans) {
      if (q && (span.textContent ?? '').toLowerCase().includes(q)) {
        span.style.backgroundColor = 'rgba(250, 204, 21, 0.42)';
        span.style.borderRadius = '2px';
      } else if (span.style.backgroundColor) {
        span.style.backgroundColor = '';
        span.style.borderRadius = '';
      }
    }
  }, [searchQuery, textLayerReadyRev, isInWindow]);

  useEffect(() => {
    if (tool !== 'read' || !isInWindow) setTextSel(null);
  }, [tool, isInWindow]);

  // 读取本页旁路墨迹层（仅窗口内加载）
  useEffect(() => {
    strokesRef.current = [];
    setStrokes([]);
    if (!isInWindow) return;
    let cancelled = false;
    void getAssetStore()
      .getPageStrokes(viewId, pageNumber)
      .then((loaded) => {
        if (!cancelled) {
          strokesRef.current = loaded;
          setStrokes(loaded);
        }
      })
      .catch(() => {
        /* ignore load error */
      });
    return () => {
      cancelled = true;
    };
  }, [viewId, pageNumber, isInWindow]);

  // 窗口化渲染 PDF Canvas + 透明文本层；离开窗口时立刻释放显存与 TextLayer DOM，杜绝百页 PDF OOM
  useEffect(() => {
    if (!isInWindow) {
      const canvas = pdfCanvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (textLayerRef.current) {
        textLayerRef.current.innerHTML = '';
      }
      return;
    }

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    let textLayerTask: { cancel: () => void; promise: Promise<void> } | null = null;
    let loadedPage: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;

    void (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        loadedPage = page;
        if (cancelled) return;
        const unscaled = page.getViewport({ scale: 1 });
        setBaseSize({ width: unscaled.width, height: unscaled.height });

        const canvas = pdfCanvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssScale = targetWidth / unscaled.width;
        const viewport = page.getViewport({ scale: cssScale * dpr });

        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        renderTask = page.render({ canvasContext: ctx, viewport }) as unknown as {
          cancel: () => void;
          promise: Promise<void>;
        };
        await renderTask.promise;
        if (cancelled) return;

        // 叠加 CSS 像素尺寸的透明文本层（供阅读态精准划词）
        const textContainer = textLayerRef.current;
        if (textContainer) {
          const cssViewport = page.getViewport({ scale: cssScale });
          textLayerTask = await renderPdfTextLayer(page, textContainer, cssViewport);
          await textLayerTask.promise;
          if (!cancelled) setTextLayerReadyRev((n) => n + 1);
        }
      } catch {
        /* 取消渲染或缩放切换属正常情况 */
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
        textLayerTask?.cancel();
        loadedPage?.cleanup?.();
      } catch {
        /* ignore */
      }
    };
  }, [pdfDoc, pageNumber, targetWidth, isInWindow]);

  const handleStrokesChange = useCallback(
    (next: InkStroke[]) => {
      setStrokes(next);
      void getAssetStore().putPageStrokes(viewId, pageNumber, next);
    },
    [viewId, pageNumber],
  );

  // P1-3：监听阅读态在文本层上的划词选区
  const handleTextMouseUp = useCallback(() => {
    if (tool !== 'read') return;
    const sel = window.getSelection();
    const textHost = textLayerRef.current;
    const wrapper = wrapperRef.current;
    if (!sel || sel.isCollapsed || !textHost || !wrapper) {
      setTextSel(null);
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) {
      setTextSel(null);
      return;
    }
    const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    if (!range || !textHost.contains(range.commonAncestorContainer)) {
      setTextSel(null);
      return;
    }
    const wrapRect = wrapper.getBoundingClientRect();
    if (wrapRect.width <= 0 || wrapRect.height <= 0) return;

    const rawRects = Array.from(range.getClientRects()).filter((r) => r.width > 2 && r.height > 2);
    if (rawRects.length === 0) return;

    const lineRects: PdfAnchorRect[] = rawRects.map((r) => ({
      x: Math.max(0, Math.min(1, (r.left - wrapRect.left) / wrapRect.width)),
      y: Math.max(0, Math.min(1, (r.top - wrapRect.top) / wrapRect.height)),
      width: Math.max(0.01, Math.min(1, r.width / wrapRect.width)),
      height: Math.max(0.008, Math.min(1, r.height / wrapRect.height)),
    }));

    const minX = Math.min(...lineRects.map((r) => r.x));
    const minY = Math.min(...lineRects.map((r) => r.y));
    const maxX = Math.max(...lineRects.map((r) => r.x + r.width));
    const maxY = Math.max(...lineRects.map((r) => r.y + r.height));

    setTextSel({
      text,
      anchorRect: {
        x: minX,
        y: minY,
        width: Math.max(0.02, maxX - minX),
        height: Math.max(0.015, maxY - minY),
      },
      lineRects,
      barX: Math.min(82, Math.max(18, ((minX + maxX) / 2) * 100)),
      barY: Math.max(4, minY * 100),
    });
  }, [tool]);

  const PDF_HL_COLORS = [
    { key: 'amber' as const, hex: '#facc15', dot: 'bg-amber-400', label: '黄' },
    { key: 'jade' as const, hex: '#34d399', dot: 'bg-emerald-400', label: '绿' },
    { key: 'accent' as const, hex: '#60a5fa', dot: 'bg-sky-400', label: '蓝' },
    { key: 'rose' as const, hex: '#fb7185', dot: 'bg-rose-400', label: '红' },
  ];

  const applySelectionHighlight = useCallback(
    (
      draft: TextSelectionDraft,
      hlColor: 'amber' | 'jade' | 'accent' | 'rose',
      alsoCreateCard: boolean,
    ) => {
      const hex = PDF_HL_COLORS.find((c) => c.key === hlColor)?.hex ?? HIGHLIGHTER_PALETTE[0].color;
      // 把选区每一行转换成彩色荧光笔矢量笔画，写入本页旁路墨迹层
      const added: InkStroke[] = draft.lineRects.map((r) => {
        const yMid = (r.y + r.height / 2) * baseSize.height;
        const x1 = r.x * baseSize.width;
        const x2 = (r.x + r.width) * baseSize.width;
        const strokeWidth = Math.max(8, Math.min(28, r.height * baseSize.height * 0.95));
        return {
          id: newId('st'),
          tool: 'highlighter',
          color: hex,
          size: strokeWidth,
          opacity: 0.36,
          points: [
            [x1, yMid, 0.5],
            [(x1 + x2) / 2, yMid, 0.5],
            [x2, yMid, 0.5],
          ],
        };
      });
      handleStrokesChange([...strokesRef.current, ...added]);
      if (alsoCreateCard) {
        onTextExcerpt(pageNumber, draft.anchorRect, draft.text, hlColor);
      } else {
        onCopyNotice('已添加高亮标注');
      }
      window.getSelection()?.removeAllRanges();
      setTextSel(null);
    },
    [baseSize.height, baseSize.width, handleStrokesChange, onCopyNotice, onTextExcerpt, pageNumber],
  );

  // 框选摘录指针处理
  const toNorm = (clientX: number, clientY: number) => {
    const el = wrapperRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  };

  const handleCropDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (tool !== 'crop') return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const pt = toNorm(event.clientX, event.clientY);
    if (!pt) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    cropStartRef.current = pt;
    setCropDraft({ x: pt.x, y: pt.y, width: 0, height: 0 });
  };

  const handleCropMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = cropStartRef.current;
    if (!start) return;
    const pt = toNorm(event.clientX, event.clientY);
    if (!pt) return;
    setCropDraft({
      x: Math.min(start.x, pt.x),
      y: Math.min(start.y, pt.y),
      width: Math.abs(pt.x - start.x),
      height: Math.abs(pt.y - start.y),
    });
  };

  const handleCropUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = cropStartRef.current;
    cropStartRef.current = null;
    if (!start) return;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* ignore */
    }
    const draft = cropDraft;
    setCropDraft(null);
    if (!draft || draft.width < 0.03 || draft.height < 0.02) return;

    // 合成 PDF 页面与本页手写墨迹，裁剪出区域快照
    const src = pdfCanvasRef.current;
    if (!src || src.width === 0 || src.height === 0) return;
    const sx = Math.floor(draft.x * src.width);
    const sy = Math.floor(draft.y * src.height);
    const sw = Math.max(8, Math.floor(draft.width * src.width));
    const sh = Math.max(8, Math.floor(draft.height * src.height));

    const out = document.createElement('canvas');
    const maxEdge = 1080;
    const ratio = Math.min(1, maxEdge / Math.max(sw, sh));
    out.width = Math.max(8, Math.round(sw * ratio));
    out.height = Math.max(8, Math.round(sh * ratio));
    const ctx = out.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, out.width, out.height);

    // 叠加本页手写墨迹层
    if (strokesRef.current.length > 0) {
      ctx.save();
      const fullScaleX = (src.width / baseSize.width) * ratio;
      const fullScaleY = (src.height / baseSize.height) * ratio;
      ctx.translate(-sx * ratio, -sy * ratio);
      renderStrokesToCanvas(ctx, strokesRef.current, fullScaleX, fullScaleY);
      ctx.restore();
    }

    let dataUrl = out.toDataURL('image/webp', 0.86);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = out.toDataURL('image/png');
    }
    onCropExcerpt(pageNumber, draft, dataUrl);
  };

  const handleCropCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    cropStartRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* ignore */
    }
    setCropDraft(null);
  };

  const displayHeight = Math.round((targetWidth * baseSize.height) / Math.max(1, baseSize.width));
  const inkMode: InkMode = tool === 'crop' ? 'read' : tool;
  const shouldMountInkCanvas = isInWindow && (inkMode !== 'read' || strokes.length > 0);

  return (
    <div
      ref={(node) => {
        wrapperRef.current = node;
        registerPageNode(pageNumber, node);
      }}
      data-pdf-page={pageNumber}
      style={{ width: `${targetWidth}px`, height: `${displayHeight}px` }}
      className="relative shrink-0 overflow-hidden rounded-xl border border-line bg-white shadow-card"
    >
      {/* 1. PDF 渲染层（离开窗口后 canvas 尺寸清零释放显存，展示轻占位） */}
      {isInWindow ? (
        <canvas ref={pdfCanvasRef} className="block h-full w-full" />
      ) : (
        <div className="grid h-full w-full place-items-center bg-paper/50 font-mono text-caption text-ink-300">
          P.{pageNumber}
        </div>
      )}

      {/* 1.5 P1-3 透明文本层：阅读态支持划词摘录，画笔/框选态完全透传指针 */}
      <div
        ref={textLayerRef}
        onMouseUp={handleTextMouseUp}
        className={cn(
          'pdf-text-layer',
          tool === 'read' ? 'pointer-events-auto select-text' : 'pointer-events-none select-none',
        )}
      />

      {/* 1.6 P1-3 + Heptabase Pro：划词浮动操作条（4 色仅高亮 / 高亮+摘卡 / 摘卡 / 问AI / 复制） */}
      {tool === 'read' && textSel ? (
        <div
          style={{
            left: `${textSel.barX}%`,
            top: `${textSel.barY}%`,
          }}
          onMouseDown={(e) => e.preventDefault()}
          className="animate-pop-in absolute z-30 flex -translate-x-1/2 -translate-y-[calc(100%+8px)] items-center gap-0.5 rounded-xl border border-line bg-surface/98 p-1 shadow-float backdrop-blur"
        >
          <div className="flex items-center gap-1 px-1" title="点击颜色直接高亮（Shift+点击同步摘卡）">
            {PDF_HL_COLORS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={(e) => applySelectionHighlight(textSel, c.key, e.shiftKey)}
                title={`${c.label}色高亮（Shift+点击同时摘成卡片）`}
                className={cn(
                  'press h-4 w-4 rounded-full border border-black/15 transition-transform hover:scale-115',
                  c.dot,
                )}
              />
            ))}
          </div>
          <span className="mx-0.5 h-4 w-px bg-line" />
          <button
            type="button"
            onClick={() => applySelectionHighlight(textSel, 'amber', true)}
            className="press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium text-amber-800 hover:bg-amber-50"
          >
            <Icon name="highlighter" className="h-3.5 w-3.5 text-amber-600" />
            高亮+摘卡
          </button>
          <button
            type="button"
            onClick={() => {
              onTextExcerpt(pageNumber, textSel.anchorRect, textSel.text);
              window.getSelection()?.removeAllRanges();
              setTextSel(null);
            }}
            className="press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium text-ink-800 hover:bg-paper-deep"
          >
            <Icon name="cards" className="h-3.5 w-3.5 text-accent-600" />
            摘卡
          </button>
          <button
            type="button"
            onClick={() => {
              onAskAiSelection(pageNumber, textSel.text);
              window.getSelection()?.removeAllRanges();
              setTextSel(null);
            }}
            className="press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium text-accent-700 hover:bg-accent-50"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5" />
            问 AI
          </button>
          <button
            type="button"
            onClick={() => {
              void writeClipboard(textSel.text)
                .then(() => onCopyNotice('已复制选中原文'))
                .catch(() => {});
              window.getSelection()?.removeAllRanges();
              setTextSel(null);
            }}
            aria-label="复制选中原文"
            title="复制选中原文"
            className="press grid h-7 w-7 place-items-center rounded-lg text-ink-500 hover:bg-paper-deep hover:text-ink-900"
          >
            <Icon name="copy" className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* 2. 本页锚定卡片的框选高亮与点击入口（按 highlightColor 语义着色） */}
      {mountedCards.map(({ item, card }) =>
        item.anchorRect ? (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpenCard(card.id)}
            title={`查看摘录卡片：${cardLabel(card)}`}
            style={{
              left: `${item.anchorRect.x * 100}%`,
              top: `${item.anchorRect.y * 100}%`,
              width: `${item.anchorRect.width * 100}%`,
              height: `${item.anchorRect.height * 100}%`,
            }}
            className={cn(
              'absolute rounded border transition-all',
              highlightedCardId === card.id
                ? 'border-2 border-rose-500 bg-rose-400/20 ring-4 ring-rose-400/35'
                : item.highlightColor === 'amber'
                  ? 'border-amber-500/75 bg-amber-400/18 hover:bg-amber-400/28'
                  : item.highlightColor === 'jade'
                    ? 'border-emerald-500/75 bg-emerald-400/18 hover:bg-emerald-400/28'
                    : item.highlightColor === 'rose'
                      ? 'border-rose-500/75 bg-rose-400/18 hover:bg-rose-400/28'
                      : 'border-accent-500/70 bg-accent-400/12 hover:bg-accent-400/22',
              tool !== 'read' && 'pointer-events-none',
            )}
          >
            <span
              className={cn(
                'absolute -right-1.5 -top-2.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-hairline',
                item.highlightColor === 'amber'
                  ? 'bg-amber-500'
                  : item.highlightColor === 'jade'
                    ? 'bg-emerald-600'
                    : item.highlightColor === 'rose'
                      ? 'bg-rose-600'
                      : 'bg-accent-600',
              )}
            >
              卡
            </span>
          </button>
        ) : null,
      )}

      {/* 3. 本页透明手写墨迹层（惰性挂载：仅窗口内且非空墨迹或书写态才分配 Canvas，300 页省 ~4GB 显存） */}
      {shouldMountInkCanvas ? (
        <div className="pointer-events-none absolute inset-0">
          <div className={cn('h-full w-full', inkMode !== 'read' && 'pointer-events-auto')}>
            <InkCanvas
              logicalWidth={baseSize.width}
              logicalHeight={baseSize.height}
              strokes={strokes}
              onChange={handleStrokesChange}
              mode={inkMode}
              color={color}
              size={size}
              penOnly={penOnly}
              interactive={inkMode !== 'read'}
            />
          </div>
        </div>
      ) : null}

      {/* 4. 框选摘录交互层 */}
      {tool === 'crop' ? (
        <div
          onPointerDown={handleCropDown}
          onPointerMove={handleCropMove}
          onPointerUp={handleCropUp}
          onPointerCancel={handleCropCancel}
          style={{ touchAction: 'none' }}
          className="absolute inset-0 cursor-crosshair bg-ink-950/[0.04]"
        >
          {cropDraft ? (
            <div
              style={{
                left: `${cropDraft.x * 100}%`,
                top: `${cropDraft.y * 100}%`,
                width: `${cropDraft.width * 100}%`,
                height: `${cropDraft.height * 100}%`,
              }}
              className="absolute rounded border-2 border-accent-600 bg-accent-500/15"
            />
          ) : null}
        </div>
      ) : null}

      {/* 5. 页脚徽章：页码 + 本页锚定卡片快捷胶囊 + 撤销墨迹 */}
      <div className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1.5">
        {strokes.length > 0 && inkMode !== 'read' ? (
          <button
            type="button"
            onClick={() => handleStrokesChange(strokes.slice(0, -1))}
            aria-label={`撤销第 ${pageNumber} 页最后一笔`}
            className="pointer-events-auto press inline-flex h-6 items-center gap-1 rounded-full border border-line bg-surface/90 px-2 text-micro text-ink-600 shadow-hairline backdrop-blur"
          >
            <Icon name="undo" className="h-3 w-3" />
            撤销
          </button>
        ) : null}
        {mountedCards.length > 0 ? (
          <button
            type="button"
            onClick={() => {
              if (mountedCards.length > 1) onOpenPageCards();
              onOpenCard(mountedCards[0].card.id);
            }}
            title={mountedCards.length > 1 ? `展开查看本页全部 ${mountedCards.length} 张摘录卡` : '在侧栏打开本页摘录卡'}
            className="pointer-events-auto press inline-flex h-6 items-center gap-1 rounded-full bg-accent-600/92 px-2 text-micro font-medium text-white shadow-hairline"
          >
            <Icon name="cards" className="h-3 w-3" />
            {mountedCards.length} 张卡
          </button>
        ) : null}
        <span className="rounded-full bg-ink-900/72 px-2 py-0.5 font-mono text-[11px] tabular-nums text-white">
          P.{pageNumber}
        </span>
      </div>
    </div>
  );
});
