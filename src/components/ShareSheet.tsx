/**
 * 分享 / 导入 / 导出面板（v3.2 · item 7）。
 *
 * 底部 Sheet，按 `state.ui.share` 的 scope 换内容：
 * - `{ cardId }`  单张卡：复制文字 / Markdown / 系统分享文字 / 分享为图片 / 打印存 PDF / 下载 .md；
 * - `{ viewId }`  整个视图：导出结构化 Markdown（导图分支 / 白板分区 / 看板列）/ 复制大纲 / 打印；
 * - `{ libraryId }` 主库：导出全部卡片 Markdown / 子集 JSON（明确不是完整备份）/ 打印大纲；
 * - `{}`（数据面板）：完整 JSON 备份 / 全部 Markdown / 导入 Markdown / 导入 PDF / 导入 JSON（面板内二次确认）。
 *
 * 设计口径（与计划 §4.7 对齐）：
 * - 所有动作都是「Icon + 行式按钮」，不用一级大按钮抢视觉；
 * - 图片生成后**在面板里给缩略预览**，分享优先走系统分享，不支持才下载；
 * - 打印不新开窗口：Web 往 `body` 挂隐藏打印容器 + `@media print`；原生壳 `window.print()`
 *   不可用，改为导出**自包含可打印 HTML**（分享后浏览器打开另存 PDF），Toast 说明路径；
 * - 原生壳（Capacitor）里 `.md / .json / .png` 一律先 Filesystem 写 Cache 再 Share 系统分享，
 *   「下载」文案相应改成「分享…文件」；
 * - 面板本身只是 scope 的投影：打开 / 关闭 / Esc 都交给 store 与 Sheet，不维护第二份状态。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/app/store';
import { RichText } from '@/components/editor/RichText';
import { selectCard, selectLibrary, selectStats, selectView } from '@/domain/selectors';
import {
  UNCATEGORIZED_LIB_ID,
  VIEW_TYPE_LABELS,
  type Card,
  type InteractiveCard,
  type Library,
  type WorkspaceView,
} from '@/domain/types';
import { importPdfFileToAsset } from '@/lib/pdf';
import { toTimestamp } from '@/lib/date';
import {
  allCardsMarkdown,
  backupFileName,
  buildBackupJson,
  buildPrintableHtml,
  cardMarkdown,
  cardPlainText,
  cardPrintableDocument,
  cardTitleOf,
  copyText,
  downloadFile,
  ensureSharePrintStyles,
  exportDateStamp,
  exportJsonFile,
  exportMarkdownFile,
  exportPrintableHtml,
  fileNameFor,
  formatBytes,
  interactiveCardSummary,
  libraryMarkdown,
  libraryOutlineText,
  librarySubsetJson,
  outcomeMessage,
  outlinePrintableDocument,
  renderCardImage,
  shareCapabilities,
  shareImageToSystem,
  shareTextToSystem,
  viewMarkdown,
  viewOutlineText,
  waitForPrintAssets,
  type PrintableDocument,
  type ShareResult,
} from '@/lib/share';
import { Sheet } from './Sheet';
import { Icon, type IconName } from './Icon';
import { Button, cn } from './ui';

// ---------------------------------------------------------------------------
// 打印容器：常驻 body 的隐藏宿主 + 每次打印的内容
// ---------------------------------------------------------------------------

type PrintPayload =
  | { kind: 'card'; card: Card; libraryTitle: string }
  | { kind: 'outline'; title: string; meta: string; body: string };

function stampOf(ms: number | undefined): string {
  const value = typeof ms === 'number' && Number.isFinite(ms) ? ms : Date.now();
  return toTimestamp(new Date(value));
}

function cardMetaLine(card: Card, libraryTitle: string): string {
  const chars = [...cardPlainText(card).replace(/\s/g, '')].length;
  return `创建 ${stampOf(card.createdAt)} · 修改 ${stampOf(card.updatedAt)} · ${chars} 字 · ${libraryTitle}`;
}

function interactivePrintBody(card: InteractiveCard): string {
  return [
    `交互卡 · ${interactiveCardSummary(card)}`,
    card.payload.prompt?.trim() ? `生成指令：${card.payload.prompt.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function PrintDocument({ payload }: { payload: PrintPayload }) {
  if (payload.kind === 'card') {
    return (
      <article className="share-print-doc">
        <h1 className="share-print-title">{cardTitleOf(payload.card)}</h1>
        <p className="share-print-meta">{cardMetaLine(payload.card, payload.libraryTitle)}</p>
        <div className="share-print-body">
          {payload.card.cardType === 'note' ? (
            <RichText doc={payload.card.payload.doc} collapsibleHeadings={false} />
          ) : (
            <pre className="share-print-outline">{interactivePrintBody(payload.card)}</pre>
          )}
        </div>
        <div className="share-print-watermark">Lumir</div>
      </article>
    );
  }
  return (
    <article className="share-print-doc">
      <h1 className="share-print-title">{payload.title}</h1>
      <p className="share-print-meta">{payload.meta}</p>
      <div className="share-print-body">
        <pre className="share-print-outline">{payload.body}</pre>
      </div>
      <div className="share-print-watermark">Lumir</div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// 行式动作按钮
// ---------------------------------------------------------------------------

interface ActionRowProps {
  icon: IconName;
  title: string;
  description?: string;
  action: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  tone?: 'default' | 'danger';
}

function ActionRow({ icon, title, description, action, onClick, disabled, busy, tone = 'default' }: ActionRowProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      data-share-action={action}
      aria-label={description ? `${title}：${description}` : title}
      className={cn(
        'press flex min-h-12 w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors',
        'hover:bg-black/[0.04] disabled:pointer-events-none disabled:opacity-45',
      )}
    >
      <span
        className={cn(
          'grid h-9 w-9 shrink-0 place-items-center rounded-xl',
          tone === 'danger' ? 'bg-rose-50 text-rose-600' : 'bg-black/[0.045] text-ink-600',
        )}
      >
        <Icon name={icon} className="h-[18px] w-[18px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-ink-800">{title}</span>
        {description ? <span className="mt-0.5 block text-micro leading-snug text-ink-400">{description}</span> : null}
      </span>
      {busy ? (
        <span
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-ink-200 border-t-ink-500"
        />
      ) : (
        <Icon name="chevronRight" className="h-3.5 w-3.5 shrink-0 text-ink-300" />
      )}
    </button>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-0.5">
      <h3 className="px-2 pb-1 pt-1 text-micro font-semibold uppercase tracking-wider text-ink-400">{title}</h3>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 面板
// ---------------------------------------------------------------------------

export function ShareSheet() {
  const { state, actions, view: appView } = useApp();
  const db = state.db;
  const scope = state.ui.share;
  const open = scope !== null;

  const card = scope?.cardId ? selectCard(db, scope.cardId) : undefined;
  const view = scope?.viewId ? selectView(db, scope.viewId) : undefined;
  const library = scope?.libraryId ? selectLibrary(db, scope.libraryId) : undefined;
  /** 目标被删 / scope 不完整时退回数据面板，不显示一个"没有动作"的空面板。 */
  const mode: 'card' | 'view' | 'library' | 'data' = card ? 'card' : view ? 'view' : library ? 'library' : 'data';
  const cardLibrary = card ? db.libraries.find((entry) => entry.id === card.libraryId) : undefined;
  /** 运行环境能力：原生壳（Capacitor WebView）下载/打印不可靠，文案与动作都要换一套。 */
  const caps = shareCapabilities();

  const [busy, setBusy] = useState<string | null>(null);
  const [image, setImage] = useState<{
    url: string;
    blob: Blob;
    filename: string;
    width: number;
    height: number;
  } | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    buffer: ArrayBuffer;
    fileName: string;
    isArchive: boolean;
  } | null>(null);
  const [printPayload, setPrintPayload] = useState<PrintPayload | null>(null);
  const [printHost, setPrintHost] = useState<HTMLDivElement | null>(null);
  const mdInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const targetPdfLibrary =
    appView.currentVaultId !== UNCATEGORIZED_LIB_ID ? appView.currentVault : appView.userLibraries[0];

  // 打印宿主：常驻 body 的一个隐藏 div；应用主体在 @media print 里整体 display:none
  useEffect(() => {
    ensureSharePrintStyles();
    const host = document.createElement('div');
    host.className = 'share-print-root';
    document.body.appendChild(host);
    setPrintHost(host);
    return () => {
      host.remove();
    };
  }, []);

  // 图片 objectURL 回收：换图 / 关闭 / 卸载都不泄漏
  useEffect(() => {
    if (!image) return;
    return () => URL.revokeObjectURL(image.url);
  }, [image]);

  // 关闭面板 / 切换目标时清空一次性的浏览状态（图片预览、待确认恢复、打印内容）
  useEffect(() => {
    if (!open) {
      setImage(null);
      setPendingRestore(null);
      setPrintPayload(null);
      setBusy(null);
    }
  }, [open]);

  useEffect(() => {
    setImage(null);
    setPendingRestore(null);
  }, [scope?.cardId, scope?.viewId, scope?.libraryId]);

  // 内容渲染完 → 等图片 → window.print()；afterprint 清掉打印内容
  useEffect(() => {
    if (!printPayload || !printHost) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        await waitForPrintAssets(printHost);
        if (!cancelled) window.print();
      })();
    }, 140);
    const onAfterPrint = () => setPrintPayload(null);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [printPayload, printHost]);

  const reportOutcome = useCallback(
    (result: ShareResult, action: string, errorPrefix: string) => {
      if (result.outcome === 'cancelled') return;
      if (result.outcome === 'failed') {
        actions.reportError(`${errorPrefix}${result.error ? `：${result.error}` : '：当前环境不允许'}`);
        return;
      }
      const message = outcomeMessage(result, action);
      if (message) {
        // 原生分享失败但下载兜底成功时，把真实原因一起说清楚，别让用户以为一切正常
        actions.issueToast(result.error ? `${message}（原生分享失败：${result.error}）` : message);
      }
    },
    [actions],
  );

  const run = useCallback(
    async (key: string, task: () => Promise<void>) => {
      if (busy) return;
      setBusy(key);
      try {
        await task();
      } catch (error) {
        actions.reportError(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(null);
      }
    },
    [actions, busy],
  );

  const toastCopied = useCallback(
    (ok: boolean, label: string) => {
      if (ok) actions.issueToast(`已复制${label}`);
      else actions.reportError('这张卡还没有可复制的正文');
    },
    [actions],
  );

  // -------------------------------------------------------------------------
  // 卡片动作
  // -------------------------------------------------------------------------

  const handleCopyCardText = () => {
    if (!card) return;
    void run('copy-text', async () => {
      const text = cardPlainText(card);
      if (!text.trim()) {
        actions.reportError('这张卡还没有可复制的正文');
        return;
      }
      toastCopied(await copyText(text), '纯文本');
    });
  };

  const handleCopyCardMarkdown = () => {
    if (!card) return;
    void run('copy-md', async () => {
      toastCopied(await copyText(cardMarkdown(card)), ' Markdown');
    });
  };

  const handleShareCardText = () => {
    if (!card) return;
    void run('share-text', async () => {
      const outcome = await shareTextToSystem(cardPlainText(card), cardTitleOf(card));
      reportOutcome(outcome, '卡片文字', '分享文字失败');
    });
  };

  const handleShareCardImage = () => {
    if (!card) return;
    void run('image', async () => {
      const result = await renderCardImage(card);
      const filename = fileNameFor(cardTitleOf(card), 'png', 'lumir-card');
      setImage({ url: URL.createObjectURL(result.blob), blob: result.blob, filename, width: result.width, height: result.height });
      const outcome = await shareImageToSystem(result.blob, filename, {
        title: cardTitleOf(card),
        text: cardPlainText(card).slice(0, 200),
      });
      reportOutcome(outcome, '分享图片', '分享图片失败');
    });
  };

  const handlePrintCard = () => {
    if (!card) return;
    const libraryTitle = cardLibrary ? `${cardLibrary.icon} ${cardLibrary.title}` : '主库';
    if (!caps.print) {
      exportPrintableDocument(cardPrintableDocument(card, libraryTitle), fileNameFor(cardTitleOf(card), 'html', 'lumir-card'));
      return;
    }
    setPrintPayload({ kind: 'card', card, libraryTitle });
  };

  /** 原生壳的打印兜底：导出可打印 HTML 并系统分享（Web 端不走这里）。 */
  const exportPrintableDocument = (document: PrintableDocument, filename: string) => {
    void run('print-export', async () => {
      const result = await exportPrintableHtml(buildPrintableHtml(document), filename, document.title);
      if (result.outcome === 'cancelled') return;
      if (result.outcome === 'failed') {
        actions.reportError(`导出可打印 HTML 失败：${result.error ?? '当前环境不允许'}`);
        return;
      }
      actions.issueToast('已导出可打印 HTML：在浏览器打开后选择「打印 / 另存为 PDF」');
    });
  };

  /** 图片预览里的保存：原生壳改为系统分享 PNG 文件。 */
  const handleSaveImage = () => {
    if (!image) return;
    void run('save-image', async () => {
      if (caps.downloads) {
        downloadFile(image.blob, image.filename);
        actions.issueToast('已下载 PNG');
        return;
      }
      const result = await shareImageToSystem(image.blob, image.filename, {
        title: card ? cardTitleOf(card) : 'Lumir',
      });
      reportOutcome(result, '分享图片', '分享图片失败');
    });
  };

  const handleDownloadCardMarkdown = () => {
    if (!card) return;
    void run('download-md', async () => {
      const outcome = await exportMarkdownFile(
        cardMarkdown(card),
        fileNameFor(cardTitleOf(card), 'md', 'lumir-card'),
        cardTitleOf(card),
      );
      reportOutcome(outcome, ' Markdown 文件', '导出 .md 失败');
    });
  };

  // -------------------------------------------------------------------------
  // 视图动作
  // -------------------------------------------------------------------------

  const handleExportViewMarkdown = () => {
    if (!view) return;
    void run('view-md', async () => {
      const markdown = viewMarkdown(db, view);
      const outcome = await exportMarkdownFile(markdown, fileNameFor(view.title, 'md', 'lumir-view'), view.title);
      reportOutcome(outcome, '视图 Markdown', '导出视图 Markdown 失败');
    });
  };

  const handleCopyViewOutline = () => {
    if (!view) return;
    void run('view-outline', async () => {
      toastCopied(await copyText(viewOutlineText(db, view)), '视图大纲');
    });
  };

  const handlePrintView = () => {
    if (!view) return;
    const viewLibrary = db.libraries.find((entry) => entry.id === view.libraryId);
    const count = db.viewItems.reduce((total, item) => (item.viewId === view.id && item.itemKind === 'card' ? total + 1 : total), 0);
    const meta = `${VIEW_TYPE_LABELS[view.viewType]} · ${viewLibrary?.title ?? '主库'} · ${count} 张卡片 · 打印于 ${stampOf(Date.now())}`;
    if (!caps.print) {
      exportPrintableDocument(
        outlinePrintableDocument(view.title, meta, viewOutlineText(db, view)),
        fileNameFor(view.title, 'html', 'lumir-view'),
      );
      return;
    }
    setPrintPayload({ kind: 'outline', title: view.title, meta, body: viewOutlineText(db, view) });
  };

  // -------------------------------------------------------------------------
  // 主库动作
  // -------------------------------------------------------------------------

  const handleExportLibraryMarkdown = () => {
    if (!library) return;
    void run('library-md', async () => {
      const outcome = await exportMarkdownFile(
        libraryMarkdown(db, library),
        fileNameFor(library.title, 'md', 'lumir-library'),
        library.title,
      );
      reportOutcome(outcome, '主库 Markdown', '导出主库 Markdown 失败');
    });
  };

  const handleExportLibraryJson = () => {
    if (!library) return;
    void run('library-json', async () => {
      const json = librarySubsetJson(db, library);
      const filename = fileNameFor(`${library.title}-子集`, 'json', 'lumir-library');
      const result = await exportJsonFile(json, filename, `${library.title} 子集 JSON`);
      if (result.outcome === 'cancelled') return;
      if (result.outcome === 'failed') {
        actions.reportError(`导出主库 JSON 失败：${result.error ?? '当前环境不允许'}`);
        return;
      }
      // 子集 JSON 只用于搬库 / 归档，明确告知不能当整库备份恢复，避免误导
      const verb = result.via === 'download' ? '已导出' : '已分享';
      actions.issueToast(`${verb}主库子集 JSON（非完整备份，不能用「恢复 JSON」整库还原）`);
    });
  };

  const handlePrintLibrary = () => {
    if (!library) return;
    const cardCount = db.cards.reduce((count, entry) => (entry.libraryId === library.id ? count + 1 : count), 0);
    const title = `${library.icon} ${library.title}`;
    const meta = `主库 · ${cardCount} 张卡片 · 打印于 ${stampOf(Date.now())}`;
    if (!caps.print) {
      exportPrintableDocument(
        outlinePrintableDocument(title, meta, libraryOutlineText(db, library)),
        fileNameFor(library.title, 'html', 'lumir-library'),
      );
      return;
    }
    setPrintPayload({ kind: 'outline', title, meta, body: libraryOutlineText(db, library) });
  };

  // -------------------------------------------------------------------------
  // 数据动作
  // -------------------------------------------------------------------------

  const handleExportAllMarkdown = () => {
    void run('export-all-md', async () => {
      const outcome = await exportMarkdownFile(
        allCardsMarkdown(db),
        fileNameFor(`lumir-全部内容-${exportDateStamp()}`, 'md', 'lumir-all'),
        '全部内容',
      );
      reportOutcome(outcome, '全部卡片 Markdown', '导出全部 Markdown 失败');
    });
  };

  const handleExportFullArchive = () => {
    void run('export-archive', async () => {
      await actions.exportArchive();
    });
  };

  /**
   * 完整 JSON 备份：
   * - Web：沿用 store 的 actions.exportData（与设置页同一个实现）；
   * - 原生壳：WebView 的 `<a download>` 不可靠，用 buildBackupJson 直接系统分享文件。
   */
  const handleExportFullJson = () => {
    if (!caps.native) {
      actions.exportData();
      return;
    }
    void run('export-json', async () => {
      const result = await exportJsonFile(buildBackupJson(db), backupFileName(), 'Lumir 完整备份');
      if (result.outcome === 'cancelled') return;
      if (result.outcome === 'failed') {
        actions.reportError(`导出 JSON 备份失败：${result.error ?? '当前环境不允许'}`);
        return;
      }
      const verb = result.via === 'download' ? '已下载' : '已通过系统分享导出';
      actions.issueToast(`${verb} JSON 备份（不含 API Key）`);
    });
  };

  const readFileText = async (file: File, maxBytes: number, label: string): Promise<string | null> => {
    if (file.size > maxBytes) {
      actions.reportError(`${label}太大（${formatBytes(file.size)}），请控制在 ${formatBytes(maxBytes)} 以内`);
      return null;
    }
    try {
      return await file.text();
    } catch (error) {
      actions.reportError(`读取文件失败：${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const handleMarkdownFile = async (file: File) => {
    const text = await readFileText(file, 4 * 1024 * 1024, 'Markdown 文件');
    if (text === null) return;
    if (!text.trim()) {
      actions.reportError('这个 Markdown 文件是空的，没有可导入的内容');
      return;
    }
    actions.importMarkdown(text, file.name);
  };

  const handlePdfFile = (file: File) => {
    if (!targetPdfLibrary) {
      actions.reportError('请先创建一个主库，再导入 PDF');
      return;
    }
    void run('import-pdf', async () => {
      const { pdf, suggestedTitle } = await importPdfFileToAsset(file);
      actions.createView(suggestedTitle, 'pdf', pdf, targetPdfLibrary.id);
      actions.closeShare();
    });
  };

  const handleJsonFile = async (file: File) => {
    const isArchive = /\.(lumir|zip)$/i.test(file.name);
    const maxBytes = isArchive ? 512 * 1024 * 1024 : 32 * 1024 * 1024;
    if (file.size > maxBytes) {
      actions.reportError(`备份文件太大（${formatBytes(file.size)}），请控制在 ${formatBytes(maxBytes)} 以内`);
      return;
    }
    if (file.size === 0) {
      actions.reportError('这个备份文件是空的，无法恢复');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      setPendingRestore({ buffer, fileName: file.name, isArchive });
    } catch (error) {
      actions.reportError(`读取备份文件失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const confirmRestore = () => {
    if (!pendingRestore) return;
    const payload = pendingRestore;
    setPendingRestore(null);
    void run('restore-backup', async () => {
      await actions.restoreBackupArchive(payload.buffer);
    });
  };

  // -------------------------------------------------------------------------
  // 文案
  // -------------------------------------------------------------------------

  const sheetTitle =
    mode === 'card' ? '分享卡片' : mode === 'view' ? '分享视图' : mode === 'library' ? '分享主库' : '导入 / 导出';
  const subtitle =
    mode === 'card'
      ? `${cardTitleOf(card!)}${card!.cardType === 'interactive' ? ' · 交互卡' : ''}`
      : mode === 'view'
        ? `${view!.title} · ${VIEW_TYPE_LABELS[view!.viewType]}`
        : mode === 'library'
          ? `${library!.icon} ${library!.title}`
          : '备份、导出与导入都只在这台设备上完成';
  const footerNote = caps.native
    ? mode === 'card'
      ? '图片与 .md 会先写入应用缓存，再调起系统分享；「导出可打印 HTML」在浏览器打开后可另存为 PDF。'
      : mode === 'view' || mode === 'library'
        ? '文件通过系统分享发送 / 保存；「导出可打印 HTML」在浏览器打开后可另存为 PDF。'
        : '原生壳里备份通过系统分享导出；导入仍用系统文件选择器。'
    : mode === 'card'
      ? '图片导出为 1080px 宽 PNG；「打印 / 存为 PDF」在系统打印面板里选「另存为 PDF」。'
      : mode === 'view'
        ? '导出的 Markdown 会按分支 / 分区 / 列保留结构，可直接用其他工具打开。'
        : mode === 'library'
          ? '主库 JSON 是子集数据（只含该库卡片与视图），不是整库备份。'
          : '导入 Markdown 按「# 标题」切卡；导入 PDF 会新建阅读视图；导入 JSON 会整库替换，请先导出备份。';

  // 数据面板统计（让用户知道"备份的是什么"）
  const stats = mode === 'data' ? selectStats(db) : null;

  return (
    <>
      <Sheet
        open={open}
        onClose={actions.closeShare}
        size="lg"
        title={sheetTitle}
        subtitle={subtitle}
        ariaLabel={sheetTitle}
        footer={<p className="text-micro leading-relaxed text-ink-400">{footerNote}</p>}
      >
        <div className="px-4 pb-4 pt-3" data-share-mode={mode}>
          {mode === 'card' && card ? (
            <div className="space-y-3">
              <Group title="复制 / 分享">
                <ActionRow
                  icon="copy"
                  title="复制文字"
                  description="纯文本，粘到任何地方都不带格式"
                  action="copy-text"
                  onClick={handleCopyCardText}
                  busy={busy === 'copy-text'}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon="file"
                  title="复制 Markdown"
                  description="保留标题 / 列表 / 表格的 Markdown 原文"
                  action="copy-md"
                  onClick={handleCopyCardMarkdown}
                  busy={busy === 'copy-md'}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon="share"
                  title="分享文字"
                  description="调起系统分享面板；不支持时复制到剪贴板"
                  action="share-text"
                  onClick={handleShareCardText}
                  busy={busy === 'share-text'}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon="image"
                  title="分享为图片"
                  description={
                    caps.native
                      ? '1080px 暖纸底卡片图；写入缓存后调起系统分享'
                      : '1080px 暖纸底卡片图；Web Share 优先，否则下载'
                  }
                  action="image"
                  onClick={handleShareCardImage}
                  busy={busy === 'image'}
                  disabled={Boolean(busy)}
                />
              </Group>

              {image ? (
                <div className="rounded-xl border border-line bg-paper-deep/60 p-2.5" data-share-image-card>
                  <div className="flex items-start gap-3">
                    <img
                      data-share-image
                      src={image.url}
                      alt="分享图片预览"
                      className="w-24 shrink-0 rounded-lg border border-line bg-paper object-cover shadow-hairline"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-caption font-medium text-ink-700">图片已生成</p>
                      <p className="mt-0.5 font-mono text-micro tabular-nums text-ink-400">
                        {image.width} × {image.height} · {formatBytes(image.blob.size)}
                      </p>
                      <p className="mt-1 break-all text-micro text-ink-400">{image.filename}</p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            void (async () => {
                              const outcome = await shareImageToSystem(image.blob, image.filename, {
                                title: cardTitleOf(card),
                              });
                              reportOutcome(outcome, '分享图片', '分享图片失败');
                            })();
                          }}
                        >
                          <Icon name="share" className="h-3.5 w-3.5" />
                          再分享一次
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={handleSaveImage}
                        >
                          <Icon name={caps.downloads ? 'download' : 'share'} className="h-3.5 w-3.5" />
                          {caps.downloads ? '下载 PNG' : '分享 PNG 文件'}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              <Group title="导出 / 打印">
                <ActionRow
                  icon="print"
                  title={caps.print ? '打印 / 存为 PDF' : '导出可打印 HTML（PDF）'}
                  description={
                    caps.print
                      ? 'A4 排版：标题、正文、时间与 Lumir 水印'
                      : '分享 HTML 文件；在浏览器打开后选「打印 / 另存为 PDF」'
                  }
                  action="print"
                  onClick={handlePrintCard}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon={caps.downloads ? 'download' : 'share'}
                  title={caps.downloads ? '下载 .md' : '分享 .md 文件'}
                  description={
                    caps.downloads
                      ? `${fileNameFor(cardTitleOf(card), 'md', 'lumir-card')}（移动端失败时改为系统分享）`
                      : `${fileNameFor(cardTitleOf(card), 'md', 'lumir-card')} · 写入缓存后调起系统分享`
                  }
                  action="download-md"
                  onClick={handleDownloadCardMarkdown}
                  busy={busy === 'download-md'}
                  disabled={Boolean(busy)}
                />
              </Group>
            </div>
          ) : null}

          {mode === 'view' && view ? (
            <div className="space-y-3">
              <Group title="导出">
                <ActionRow
                  icon={caps.downloads ? 'file' : 'share'}
                  title={caps.downloads ? '导出 Markdown' : '分享 Markdown 文件'}
                  description={
                    caps.native
                      ? '按分支 / 分区 / 列保留结构，写入缓存后调起系统分享'
                      : '按分支 / 分区 / 列保留结构，卡片正文完整带出'
                  }
                  action="view-download-md"
                  onClick={handleExportViewMarkdown}
                  busy={busy === 'view-md'}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon="copy"
                  title="复制大纲文字"
                  description="只有标题层级，适合快速贴进聊天或文档"
                  action="view-copy-outline"
                  onClick={handleCopyViewOutline}
                  busy={busy === 'view-outline'}
                  disabled={Boolean(busy)}
                />
              </Group>
              <Group title="打印">
                <ActionRow
                  icon="print"
                  title={caps.print ? '打印大纲' : '导出可打印 HTML（PDF）'}
                  description={
                    caps.print
                      ? 'A4 排版，带视图名、卡片数与 Lumir 水印'
                      : '分享 HTML 文件；在浏览器打开后选「打印 / 另存为 PDF」'
                  }
                  action="view-print"
                  onClick={handlePrintView}
                  disabled={Boolean(busy)}
                />
              </Group>
            </div>
          ) : null}

          {mode === 'library' && library ? (
            <div className="space-y-3">
              <Group title="导出">
                <ActionRow
                  icon={caps.downloads ? 'file' : 'share'}
                  title={caps.downloads ? '导出全部卡片 Markdown' : '分享全部卡片 Markdown'}
                  description={
                    caps.native
                      ? `单文件，${db.cards.reduce((count, entry) => (entry.libraryId === library.id ? count + 1 : count), 0)} 张卡片按「# 标题」分卡，写入缓存后系统分享`
                      : `单文件，${db.cards.reduce((count, entry) => (entry.libraryId === library.id ? count + 1 : count), 0)} 张卡片按「# 标题」分卡`
                  }
                  action="library-md"
                  onClick={handleExportLibraryMarkdown}
                  busy={busy === 'library-md'}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon={caps.downloads ? 'database' : 'share'}
                  title={caps.downloads ? '导出主库 JSON' : '分享主库 JSON 文件'}
                  description="只含该库卡片 / 视图 / 视图项的子集数据，不是整库备份"
                  action="library-json"
                  onClick={handleExportLibraryJson}
                  busy={busy === 'library-json'}
                  disabled={Boolean(busy)}
                />
              </Group>
              <Group title="打印">
                <ActionRow
                  icon="print"
                  title={caps.print ? '打印大纲' : '导出可打印 HTML（PDF）'}
                  description={
                    caps.print
                      ? '按视图分组 + 全部卡片标题'
                      : '按视图分组 + 全部卡片标题；分享 HTML 后在浏览器另存 PDF'
                  }
                  action="library-print"
                  onClick={handlePrintLibrary}
                  disabled={Boolean(busy)}
                />
              </Group>
              <Group title="返回">
                <ActionRow
                  icon="arrowLeft"
                  title="返回导入 / 导出"
                  description="回到完整备份、全部 Markdown 与导入"
                  action="back-to-data"
                  onClick={() => actions.openShare({})}
                  disabled={Boolean(busy)}
                />
              </Group>
            </div>
          ) : null}

          {mode === 'data' ? (
            <div className="space-y-3">
              {stats ? (
                <p className="mx-2 rounded-lg bg-black/[0.035] px-2.5 py-2 font-mono text-micro tabular-nums text-ink-500">
                  {stats.cards} 张卡片 · {stats.libraries} 个主库 · {stats.views} 个视图 · 活跃 {stats.activeDays} 天
                </p>
              ) : null}

              <Group title="导出备份">
                <ActionRow
                  icon={caps.downloads ? 'download' : 'share'}
                  title={caps.downloads ? '导出无损完整包 (.lumir)' : '分享无损完整包 (.lumir)'}
                  description="含全部卡片、视图、PDF 原件与白板/PDF 手写墨迹，手机/电脑完全无损互通（不含 API Key）"
                  action="export-archive"
                  onClick={handleExportFullArchive}
                  busy={busy === 'export-archive'}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon={caps.downloads ? 'database' : 'share'}
                  title={caps.downloads ? '导出轻量 JSON 备份' : '分享轻量 JSON 备份'}
                  description={
                    caps.native
                      ? '仅含卡片与视图结构（不含 PDF 原件与视图墨迹），不含 API Key'
                      : '仅含卡片与视图结构（不含 PDF 原件与视图墨迹），不含 API Key'
                  }
                  action="export-json"
                  onClick={handleExportFullJson}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon={caps.downloads ? 'file' : 'share'}
                  title={caps.downloads ? '导出全部 Markdown' : '分享全部 Markdown'}
                  description={
                    caps.native
                      ? '单文件，每张卡以「# 标题」分卡；写入缓存后系统分享'
                      : '单文件，每张卡以「# 标题」分卡，可再导入'
                  }
                  action="export-all-md"
                  onClick={handleExportAllMarkdown}
                  busy={busy === 'export-all-md'}
                  disabled={Boolean(busy)}
                />
              </Group>

              <Group title="导入">
                <ActionRow
                  icon="upload"
                  title="导入 Markdown"
                  description="按「# 标题」切卡，落到当前捕获目标库"
                  action="import-md"
                  onClick={() => mdInputRef.current?.click()}
                  disabled={Boolean(busy)}
                />
                <ActionRow
                  icon="pdf"
                  title="导入 PDF"
                  description={
                    targetPdfLibrary
                      ? `导入到「${targetPdfLibrary.title}」，建立可批注与摘录的阅读视图`
                      : '请先创建一个主库，再导入 PDF'
                  }
                  action="import-pdf"
                  onClick={() => pdfInputRef.current?.click()}
                  busy={busy === 'import-pdf'}
                  disabled={Boolean(busy) || !targetPdfLibrary}
                />
                <ActionRow
                  icon="database"
                  title="导入备份 (.lumir / .json)"
                  description="支持 .lumir 无损包、Vault 压缩包与 .json 备份；整库替换，选择后再确认"
                  action="import-json"
                  tone="danger"
                  onClick={() => jsonInputRef.current?.click()}
                  busy={busy === 'restore-backup'}
                  disabled={Boolean(busy)}
                />
              </Group>

              {pendingRestore ? (
                <div
                  className="rounded-xl border border-amber-200 bg-amber-50/70 p-3"
                  data-share-confirm
                  role="alertdialog"
                  aria-label="确认恢复备份"
                >
                  <p className="flex items-center gap-1.5 text-caption font-semibold text-amber-900">
                    <Icon name="alert" className="h-4 w-4" />
                    用这份备份替换当前全部数据？
                  </p>
                  <p className="mt-1 break-all font-mono text-micro text-amber-800">{pendingRestore.fileName}</p>
                  <p className="mt-1 text-micro leading-relaxed text-ink-500">
                    {pendingRestore.isArchive
                      ? '将无损恢复主库、视图、卡片、PDF 原件与手写墨迹；本机 AI Key 与界面偏好保留。'
                      : '会整库替换主库 / 视图 / 卡片；本机 AI Key 与界面偏好保留。建议先导出 .lumir 无损包。'}
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <span data-share-action="cancel-restore">
                      <Button variant="outline" size="sm" onClick={() => setPendingRestore(null)}>
                        取消
                      </Button>
                    </span>
                    <span data-share-action="confirm-restore">
                      <Button variant="danger" size="sm" onClick={confirmRestore}>
                        <Icon name="upload" className="h-3.5 w-3.5" />
                        确认恢复
                      </Button>
                    </span>
                  </div>
                </div>
              ) : null}

              {/* 按主库导出：库级 scope 的稳定入口（从数据面板进，可返回）。
                  主库是"整理的最小单位"，用户想搬走一个库时不该被迫导出整库。 */}
              {db.libraries.some((entry) => !entry.isSystem) ? (
                <Group title="按主库导出">
                  {db.libraries
                    .filter((entry) => !entry.isSystem)
                    .map((entry) => {
                      const count = db.cards.reduce(
                        (total, card) => (card.libraryId === entry.id ? total + 1 : total),
                        0,
                      );
                      return (
                        <ActionRow
                          key={entry.id}
                          icon="library"
                          title={`${entry.icon} ${entry.title}`}
                          description={`${count} 张卡片 · Markdown / 子集 JSON / 打印大纲`}
                          action={`library-scope:${entry.id}`}
                          onClick={() => actions.openShare({ libraryId: entry.id })}
                          disabled={Boolean(busy)}
                        />
                      );
                    })}
                </Group>
              ) : null}
            </div>
          ) : null}

          {/* 隐藏的文件选择器：必须在动作行之后，Sheet 打开时焦点不会落到隐藏 input 上 */}
          <input
            ref={mdInputRef}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            className="sr-only"
            data-share-input="md"
            aria-label="选择要导入的 Markdown 文件"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleMarkdownFile(file);
            }}
          />
          <input
            ref={pdfInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            data-share-input="pdf"
            aria-label="选择要导入的 PDF 文件"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) handlePdfFile(file);
            }}
          />
          <input
            ref={jsonInputRef}
            type="file"
            accept=".lumir,.zip,.json,application/zip,application/json"
            className="sr-only"
            data-share-input="json"
            aria-label="选择要恢复的 Lumir 备份文件（.lumir / .zip / .json）"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleJsonFile(file);
            }}
          />
        </div>
      </Sheet>

      {printHost && printPayload ? createPortal(<PrintDocument payload={printPayload} />, printHost) : null}
    </>
  );
}

export default ShareSheet;