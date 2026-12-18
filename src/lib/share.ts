/**
 * 分享 / 导出 / 导入工具（v3.2 · item 7）。
 *
 * 这一层只放**纯函数与浏览器能力封装**，不放 React：
 * - 文本投影：卡片 / 视图 / 主库 → 可读的 Markdown、大纲、子集 JSON；
 * - 文件出口：原生壳（Capacitor）走 Filesystem + Share 插件；Web 走 Blob 下载 / Web Share；
 * - 图片出口：Canvas 2D 画分享卡（1080 宽暖纸底 PNG，标题 + 摘要 + 时间 + Crystal 水印）；
 * - 打印：Web 注入一次性 `@media print` 样式；原生壳导出独立可打印 HTML（再另存 PDF）。
 *
 * 为什么导出内容单独算：ShareSheet 只负责"按 scope 给按钮"，格式细节（导图缩进 /
 * 白板分区 / 看板列 / 交互卡摘要）都在这里，方便测试与以后换入口复用。
 *
 * 为什么要有原生分支：Capacitor Android WebView 里 `<a download>` 常静默失败、
 * `navigator.share` 不存在、`window.print()` 不可用。原生插件（Filesystem 写 Cache +
 * Share 系统分享）才是唯一可靠出口，所以下面用**懒加载**引入插件——Web 用户不会多下载。
 */

import { sanitizeAiPrefsForExport } from '@/domain/migrate';
import { markdownFromDoc } from '@/domain/richdoc';
import {
  selectBoardSections,
  selectCardsByLibrary,
  selectKanbanColumns,
  selectLibraryViews,
  selectMindmapTree,
  selectUngroupedBoardItems,
  selectViewCards,
  selectViewNodeCards,
  selectViewNodes,
} from '@/domain/selectors';
import { writeClipboard } from '@/lib/clipboard';
import { todayKey, toTimestamp } from '@/lib/date';
import {
  VIEW_TYPE_LABELS,
  cardLabel,
  type Card,
  type CrystalDb,
  type InteractiveCard,
  type Library,
  type WorkspaceView,
} from '@/domain/types';

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

/** 分享 / 导出的结果：UI 用它决定 toast 文案。 */
export type ShareOutcome = 'shared' | 'copied' | 'downloaded' | 'cancelled' | 'failed';

/** 实际走通的通道（native-share = Capacitor Share 插件；web-share = navigator.share）。 */
export type ShareVia = 'native-share' | 'web-share' | 'download' | 'copy' | 'none';

/** 分享 / 导出结果：outcome 语义保持不变，额外带 via 与真实失败原因（供 toast 用）。 */
export interface ShareResult {
  outcome: ShareOutcome;
  via: ShareVia;
  error?: string;
}

/** UI 用能力表：原生壳 files/text=true、downloads/print=false（WebView 下载/打印不可靠）。 */
export interface ShareCapabilities {
  native: boolean;
  share: boolean;
  files: boolean;
  text: boolean;
  downloads: boolean;
  print: boolean;
}

/** 桌面 Web 版始终运行在浏览器环境（非 Capacitor 原生壳）。 */
export function isNativeRuntime(): boolean {
  return false;
}

export function shareCapabilities(): ShareCapabilities {
  const native = isNativeRuntime();
  const webShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  return {
    native,
    share: native || webShare,
    files: native || webShare,
    text: native || webShare,
    downloads: !native,
    print: !native,
  };
}

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\s*\.|$)/i;

/** 文件名清洗：去掉 Windows / macOS / Linux 不接受的字符、尾随点号/空格与保留设备名，按 Unicode 码点限长（防孤立代理项），中文原样保留。 */
export function sanitizeFileName(raw: string, fallback = 'lumir'): string {
  const pre = String(raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const sliced = Array.from(pre).slice(0, 64).join('');
  const cleaned = sliced.replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

/** 『标题.md』式的安全文件名（不含扩展名）。 */
export function fileNameFor(title: string, extension: string, fallback = 'lumir'): string {
  return `${sanitizeFileName(title, fallback)}.${extension}`;
}

/** 今天：2026-11-20（用于导出文件名与元信息行）。 */
export function exportDateStamp(): string {
  return todayKey();
}

/** 毫秒 → 'YYYY-MM-DD HH:mm'；非法时间回落到当前时刻。 */
function timestampOf(ms: number | undefined): string {
  const value = typeof ms === 'number' && Number.isFinite(ms) ? ms : Date.now();
  return toTimestamp(new Date(value));
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // 立刻 revoke 在部分浏览器会中断下载：延迟回收（与 store.exportData 相同做法）
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Blob 下载（供 JSON 包等二进制场景复用）。 */
export function downloadFile(blob: Blob, filename: string): void {
  downloadBlob(blob, filename);
}

/** 文本下载；抛错交给调用方决定是否退回系统分享。 */
export function downloadText(text: string, filename: string, mime = 'text/plain;charset=utf-8'): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

/** 把各种 reject（CapacitorException / Error / 字符串）收敛成一句人话。 */
function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  if (typeof error === 'string' && error) return error;
  return '未知错误';
}

async function shareFileNatively(
  data: Blob | string,
  filename: string,
  options: { title?: string; dialogTitle?: string; mime?: string } = {},
): Promise<ShareResult> {
  const blob =
    typeof data === 'string' ? new Blob([data], { type: options.mime ?? 'text/plain;charset=utf-8' }) : data;
  downloadBlob(blob, filename);
  return { outcome: 'downloaded', via: 'download' };
}

async function shareTextNatively(text: string, _title?: string): Promise<ShareResult> {
  const copied = await copyText(text);
  return {
    outcome: copied ? 'copied' : 'failed',
    via: copied ? 'copy' : 'none',
  };
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

/**
 * 调系统分享并等它落定。
 *
 * 为什么要加超时：部分桌面内核（Chrome / Edge on Windows）存在 `navigator.share` 却没有
 * 真正的分享面板，Promise 既不 resolve 也不 reject，按钮会永远转圈。45 秒后当作"用户取消"
 * 解锁 UI；真正的取消（AbortError）立刻返回。
 */
function systemShare(data: ShareData, timeoutMs = 45_000): Promise<'shared' | 'cancelled' | 'error'> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  if (!nav?.share) return Promise.resolve('error');
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: 'shared' | 'cancelled' | 'error') => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish('cancelled'), timeoutMs);
    try {
      void nav.share(data).then(
        () => finish('shared'),
        (error: unknown) => finish(isAbortError(error) ? 'cancelled' : 'error'),
      );
    } catch {
      finish('error');
    }
  });
}

/** 复制到剪贴板；true = 成功。 */
export async function copyText(text: string): Promise<boolean> {
  if (!text.trim()) return false;
  try {
    await writeClipboard(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 系统分享一段文字；不支持 / 失败时退回剪贴板。
 * - 原生壳：Capacitor Share 插件（Android / iOS 原生分享面板）；
 * - Web：navigator.share（45s 超时兜底），失败复制。
 * 用户主动取消（AbortError）不算失败，也不再偷偷复制。
 */
export async function shareTextToSystem(text: string, title?: string): Promise<ShareResult> {
  if (!text.trim()) return { outcome: 'failed', via: 'none', error: '没有可分享的文字' };
  if (isNativeRuntime()) return shareTextNatively(text, title);
  const shared = await systemShare({ title: title ?? 'Lumir', text });
  if (shared === 'shared') return { outcome: 'shared', via: 'web-share' };
  if (shared === 'cancelled') return { outcome: 'cancelled', via: 'web-share' };
  // 不支持 / 分享面板没接上 → 复制到剪贴板，功能不落空
  return (await copyText(text))
    ? { outcome: 'copied', via: 'copy' }
    : { outcome: 'failed', via: 'none', error: '浏览器既不能分享也不能写剪贴板' };
}

/**
 * 分享 PNG 图片：
 * - 原生壳：**一定**走 Share files（WebView 没有可靠的 navigator.share）；
 * - Web：Web Share files 优先，不支持则下载。
 */
export async function shareImageToSystem(
  blob: Blob,
  filename: string,
  options: { title?: string; text?: string } = {},
): Promise<ShareResult> {
  if (isNativeRuntime()) {
    const native = await shareFileNatively(blob, filename, {
      title: options.title ?? 'Lumir',
      dialogTitle: '分享图片',
      mime: blob.type || 'image/png',
    });
    if (native.outcome !== 'failed') return native;
    // 原生分享失败才尝试一次下载（WebView 可能静默失败，但比什么都不做强），并如实上报原因
    try {
      downloadBlob(blob, filename);
      return { outcome: 'downloaded', via: 'download', error: native.error };
    } catch {
      return native;
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File !== 'undefined') {
    const file = new File([blob], filename, { type: blob.type || 'image/png' });
    let canShareFiles = false;
    try {
      canShareFiles = typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : false;
    } catch {
      canShareFiles = false;
    }
    if (canShareFiles) {
      const shared = await systemShare({
        files: [file],
        title: options.title ?? 'Lumir',
        ...(options.text ? { text: options.text } : {}),
      });
      if (shared === 'shared') return { outcome: 'shared', via: 'web-share' };
      if (shared === 'cancelled') return { outcome: 'cancelled', via: 'web-share' };
      // 分享失败（无用户激活 / 系统限制）退回下载
    }
  }
  try {
    downloadBlob(blob, filename);
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/**
 * 导出 Markdown 文件：
 * - 原生壳：写 Cache 后系统分享 `.md`（WebView 下载不可靠），失败再复制原文；
 * - 浏览器：触发 `.md` 下载。
 */
export async function exportMarkdownFile(
  text: string,
  filename: string,
  title?: string,
): Promise<ShareResult> {
  if (!text.trim()) return { outcome: 'failed', via: 'none', error: '内容为空' };
  if (isNativeRuntime()) {
    const native = await shareFileNatively(text, filename, {
      title: title ?? 'Lumir',
      dialogTitle: '分享 Markdown 文件',
      mime: 'text/markdown;charset=utf-8',
    });
    if (native.outcome !== 'failed') return native;
    const copied = await copyText(text);
    return {
      outcome: copied ? 'copied' : 'failed',
      via: copied ? 'copy' : 'none',
      error: native.error,
    };
  }
  try {
    downloadText(text, filename, 'text/markdown;charset=utf-8');
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 导出 JSON 文件（主库子集 / 完整备份）：原生=系统分享文件，Web=下载。 */
export async function exportJsonFile(text: string, filename: string, title?: string): Promise<ShareResult> {
  if (!text.trim()) return { outcome: 'failed', via: 'none', error: '内容为空' };
  if (isNativeRuntime()) {
    const native = await shareFileNatively(text, filename, {
      title: title ?? 'Lumir',
      dialogTitle: '分享 JSON 备份',
      mime: 'application/json;charset=utf-8',
    });
    if (native.outcome !== 'failed') return native;
    const copied = await copyText(text);
    return {
      outcome: copied ? 'copied' : 'failed',
      via: copied ? 'copy' : 'none',
      error: native.error,
    };
  }
  try {
    downloadText(text, filename, 'application/json;charset=utf-8');
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 导出无损完整备份包（.lumir）：桌面 / Web 直接下载。 */
export async function exportArchiveFile(
  blob: Blob,
  filename: string,
  title?: string,
): Promise<ShareResult> {
  if (!blob || blob.size === 0) return { outcome: 'failed', via: 'none', error: '归档内容为空' };
  if (isNativeRuntime()) {
    return shareFileNatively(blob, filename, {
      title: title ?? 'Lumir 完整无损备份',
      dialogTitle: '分享 Lumir 完整备份包',
      mime: 'application/zip',
    });
  }
  try {
    downloadFile(blob, filename);
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/**
 * 导出可打印 HTML（原生壳打印兜底）：
 * 独立 HTML 文件里内联打印样式，用户在浏览器 / 文件预览里打开后「打印 / 另存为 PDF」。
 */
export async function exportPrintableHtml(
  html: string,
  filename: string,
  title?: string,
): Promise<ShareResult> {
  if (!html.trim()) return { outcome: 'failed', via: 'none', error: '内容为空' };
  if (isNativeRuntime()) {
    const native = await shareFileNatively(html, filename, {
      title: title ?? 'Lumir',
      dialogTitle: '导出可打印 HTML',
      mime: 'text/html;charset=utf-8',
    });
    if (native.outcome !== 'failed') return native;
    const copied = await copyText(html);
    return {
      outcome: copied ? 'copied' : 'failed',
      via: copied ? 'copy' : 'none',
      error: native.error,
    };
  }
  try {
    downloadText(html, filename, 'text/html;charset=utf-8');
    return { outcome: 'downloaded', via: 'download' };
  } catch (error) {
    return { outcome: 'failed', via: 'none', error: describeError(error) };
  }
}

/** 友好的导出结果文案（toast 用）。 */
export function outcomeMessage(result: ShareResult, action: string): string | null {
  switch (result.outcome) {
    case 'shared':
      return result.via === 'native-share' ? `已通过系统分享（${action}）` : `已打开系统分享（${action}）`;
    case 'copied':
      return `系统分享不可用，已复制${action}到剪贴板`;
    case 'downloaded':
      return `已下载${action}`;
    case 'cancelled':
      return '已取消分享';
    case 'failed':
      return `${action}失败${result.error ? `：${result.error}` : '：当前环境不允许'}`;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 卡片：标题 / 纯文本 / Markdown / 交互卡参数摘要
// ---------------------------------------------------------------------------

/**
 * 卡片标题 + 摘要的启发式拆分（与卡片流卡面同一套口径）：
 * 首行有自然停顿（冒号 / 句号 / 问号…）才拆标题与摘要；没有停顿就整行当标题，
 * 不从词中间硬切。
 */
export function cardTitleAndBody(card: Card): { title: string; body: string } {
  if (card.cardType === 'interactive') {
    return { title: card.payload.title || '交互卡', body: interactiveCardSummary(card) };
  }
  const lines = card.payload.text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const first = lines[0] ?? '';
  let title = first;
  let rest = lines.slice(1);
  const sentence = first.match(/^(.{4,30}?)[。！？；;!?：:]\s*/);
  if (sentence?.[1] && sentence[0].length < first.length) {
    title = sentence[1];
    rest = [first.slice(sentence[0].length), ...rest];
  }
  return {
    title: title || cardLabel(card),
    body: rest.join(' ').replace(/\s+/g, ' ').trim(),
  };
}

/** 卡片标题（文件名 / 图片标题 / 列表行用）。 */
export function cardTitleOf(card: Card): string {
  return cardTitleAndBody(card).title;
}

/** 交互卡的一行参数摘要（白板紧凑卡、分享图、导出都用同一句）。 */
export function interactiveCardSummary(card: InteractiveCard): string {
  const state = card.payload.state ?? {};
  if (card.payload.widgetType === 'vram_calculator') {
    const paramsB = state.paramsB ?? 70;
    const contextK = state.contextK ?? 32;
    const batchSize = state.batchSize ?? 16;
    const quant = state.quant ?? 'FP8';
    return `参数 ${paramsB}B · 上下文 ${contextK}K · 并发 ${batchSize} · ${quant}`;
  }
  if (card.payload.widgetType === 'decision_simulator') {
    const weightA = typeof state.weightA === 'number' ? state.weightA : 60;
    const items = card.payload.customConfig?.items?.length ?? 0;
    return `收益权重 ${weightA}% · 成本权重 ${100 - weightA}%${items > 0 ? ` · ${items} 个方案` : ''}`;
  }
  if (card.payload.widgetType === 'weighted_matrix') {
    const dims = card.payload.customConfig?.matrix?.dimensions.length ?? 0;
    const opts = card.payload.customConfig?.matrix?.options.length ?? 0;
    return `多维加权矩阵 · ${dims} 个维度 · ${opts} 个方案`;
  }
  if (card.payload.widgetType === 'formula_calculator') {
    const inputs = card.payload.customConfig?.formula?.inputs.length ?? 0;
    const outputs = card.payload.customConfig?.formula?.outputs.length ?? 0;
    return `参数模拟器 · ${inputs} 个可调参数 · ${outputs} 项输出指标`;
  }
  if (card.payload.widgetType === 'flashcard_deck') {
    const total = card.payload.customConfig?.deck?.cards.length ?? 0;
    const mastered = Object.entries(state).filter(([k, v]) => k.startsWith('fc_') && v === 'known').length;
    return `主动回忆抽认卡 · 已掌握 ${mastered}/${total}`;
  }
  return '活体交互卡';
}

/** 卡片的纯文本投影（「复制文字」/系统分享用）。 */
export function cardPlainText(card: Card): string {
  if (card.cardType === 'interactive') {
    const prompt = card.payload.prompt?.trim();
    return [`${card.payload.title}`, interactiveCardSummary(card), prompt ? `指令：${prompt}` : '']
      .filter(Boolean)
      .join('\n');
  }
  return card.payload.text.trim() || cardLabel(card);
}

/**
 * 单卡 Markdown（复制 / 下载 .md 用）。
 * 正文自身已经以 `# 一级标题` 开头时不再补标题，避免同一行出现两次；
 * 其它情况补一个 `# 标题`，这样导出的 .md 再导入时仍按「# 标题」切成一张卡。
 */
export function cardMarkdown(card: Card): string {
  if (card.cardType === 'interactive') {
    return `# ${card.payload.title || '交互卡'}\n\n> 交互卡 · ${interactiveCardSummary(card)}`;
  }
  const body = (card.payload.md ?? markdownFromDoc(card.payload.doc)).trim();
  if (!body) return `# ${cardTitleOf(card)}`;
  if (/^#\s+\S/.test(body)) return body;
  return `# ${cardTitleOf(card)}\n\n${body}`;
}

/**
 * 视图 / 主库导出里的一张卡：小标题 + 正文（body 保持原 Markdown，交给你用任意
 * Markdown 工具打开；交互卡写成一行参数摘要）。
 * `done`：看板待办列里的完成态（true = 完成，false = 未完成，undefined = 非待办）。
 */
export function cardSectionMarkdown(card: Card, headingLevel: number, done?: boolean): string {
  const level = Math.min(6, Math.max(1, Math.round(headingLevel)));
  const hashes = '#'.repeat(level);
  const mark = done === true ? '✅ ' : done === false ? '☐ ' : '';
  const heading = `${hashes} ${mark}${cardTitleOf(card)}`;
  if (card.cardType === 'interactive') {
    return `${heading}\n\n> 交互卡 · ${interactiveCardSummary(card)}`;
  }
  const body = (card.payload.md ?? markdownFromDoc(card.payload.doc)).trim();
  return body ? `${heading}\n\n${body}` : heading;
}

/**
 * v9：按天导出（「我的」页的「导出今日」）。
 * 与其它导出口径一致：每张卡一个 `# 标题` + 正文，按记录时间正序，方便回看一天；
 * 文件再导入时仍按「# 标题」切卡，不引入新的私有格式。
 */
export function dayMarkdown(dayKey: string, cards: readonly Card[]): string {
  const ordered = [...cards].sort((a, b) => {
    if (a.capturedDate !== b.capturedDate) return a.capturedDate < b.capturedDate ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
  return [
    `# ${dayKey} · ${ordered.length} 张卡片`,
    '',
    `> Lumir · 本地导出 · ${exportDateStamp()}`,
    '',
    ...ordered.map((card) => cardMarkdown(card)),
    '',
  ].join('\n\n');
}

// ---------------------------------------------------------------------------
// 视图导出（导图按分支 / 白板按分区 / 看板按列）
// ---------------------------------------------------------------------------

function libraryLabelOf(db: CrystalDb, libraryId: string): string {
  const library = db.libraries.find((entry) => entry.id === libraryId);
  return library ? `${library.icon} ${library.title}` : '未知主库';
}

function viewMetaLine(db: CrystalDb, view: WorkspaceView, cardCount: number): string {
  return `> ${VIEW_TYPE_LABELS[view.viewType]} · ${libraryLabelOf(db, view.libraryId)} · ${cardCount} 张卡片 · 导出于 ${exportDateStamp()}`;
}

function mindmapExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const tree = selectMindmapTree(db, view.id);
  if (tree.length === 0) {
    return selectViewNodes(db, view.id).length === 0 ? ['_（这个导图还没有分支）_'] : [];
  }
  const blocks: string[] = [];
  for (const node of tree) {
    const level = Math.min(4, 2 + node.depth);
    blocks.push(`${'#'.repeat(level)} ${node.title || '未命名分支'}`);
    for (const { card } of selectViewNodeCards(db, view.id, node.id)) {
      blocks.push(cardSectionMarkdown(card, level + 1));
    }
  }
  return blocks;
}

function boardExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const blocks: string[] = [];
  for (const group of selectBoardSections(db, view.id)) {
    blocks.push(`## ${group.section.title || '未命名分区'}`);
    for (const { card } of group.items) blocks.push(cardSectionMarkdown(card, 3));
  }
  const ungrouped = selectUngroupedBoardItems(db, view.id);
  if (ungrouped.length > 0) {
    blocks.push('## 未分组');
    for (const { card } of ungrouped) blocks.push(cardSectionMarkdown(card, 3));
  }
  if (blocks.length === 0) blocks.push('_（这个白板还没有卡片）_');
  return blocks;
}

function kanbanExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const blocks: string[] = [];
  for (const column of selectKanbanColumns(db, view.id)) {
    const hint = column.todo ? ` · ${column.items.length - column.doneCount} 待办 · ${column.doneCount} 完成` : '';
    blocks.push(`## ${column.key}${hint}`);
    if (column.items.length === 0) {
      blocks.push('_（空列）_');
      continue;
    }
    for (const { item, card } of column.items) {
      const done = column.todo ? typeof item.doneAt === 'number' : undefined;
      blocks.push(cardSectionMarkdown(card, 3, done));
    }
  }
  return blocks;
}

function pdfExportBlocks(db: CrystalDb, view: WorkspaceView): string[] {
  const entries = selectViewCards(db, view.id);
  const byPage = new Map<number, typeof entries>();
  for (const entry of entries) {
    const page = entry.item.page ?? 1;
    const bucket = byPage.get(page);
    if (bucket) bucket.push(entry);
    else byPage.set(page, [entry]);
  }
  const pages = Array.from(byPage.keys()).sort((a, b) => a - b);
  const blocks: string[] = [];
  if (view.config?.pdf) {
    blocks.push(`> 原文件：${view.config.pdf.fileName}（共 ${view.config.pdf.pageCount} 页）`);
  }
  for (const page of pages) {
    blocks.push(`## 第 ${page} 页`);
    for (const { card } of byPage.get(page) ?? []) {
      blocks.push(cardSectionMarkdown(card, 3));
    }
  }
  return blocks;
}

/** 整个视图 → 一份结构化 Markdown（导图按分支缩进 / 白板按分区 / 看板按列 / PDF 按页码）。 */
export function viewMarkdown(db: CrystalDb, view: WorkspaceView): string {
  const cards = selectViewCards(db, view.id);
  const parts = [`# ${view.title}`, '', viewMetaLine(db, view, cards.length)];
  const blocks =
    view.viewType === 'mindmap'
      ? mindmapExportBlocks(db, view)
      : view.viewType === 'board'
        ? boardExportBlocks(db, view)
        : view.viewType === 'pdf'
          ? pdfExportBlocks(db, view)
          : kanbanExportBlocks(db, view);
  if (blocks.length > 0) parts.push('', blocks.join('\n\n'));
  return parts.join('\n').trim();
}

/** 视图大纲（纯文本：复制大纲 / 打印用）。 */
export function viewOutlineText(db: CrystalDb, view: WorkspaceView): string {
  const cards = selectViewCards(db, view.id);
  const lines: string[] = [`「${view.title}」${VIEW_TYPE_LABELS[view.viewType]} · ${cards.length} 张卡片`, ''];
  if (view.viewType === 'mindmap') {
    const tree = selectMindmapTree(db, view.id);
    if (tree.length === 0) lines.push('（还没有分支）');
    for (const node of tree) {
      lines.push(`${'  '.repeat(node.depth)}- ${node.title || '未命名分支'}`);
      for (const { card } of selectViewNodeCards(db, view.id, node.id)) {
        lines.push(`${'  '.repeat(node.depth + 1)}· ${cardTitleOf(card)}`);
      }
    }
  } else if (view.viewType === 'board') {
    const sections = selectBoardSections(db, view.id);
    if (sections.length === 0) lines.push('（还没有分区）');
    for (const group of sections) {
      lines.push(`- 分区：${group.section.title || '未命名分区'}`);
      for (const { card } of group.items) lines.push(`  · ${cardTitleOf(card)}`);
    }
    const ungrouped = selectUngroupedBoardItems(db, view.id);
    if (ungrouped.length > 0) {
      lines.push('- 未分组');
      for (const { card } of ungrouped) lines.push(`  · ${cardTitleOf(card)}`);
    }
  } else if (view.viewType === 'pdf') {
    const entries = selectViewCards(db, view.id);
    if (entries.length === 0) lines.push('（还没有摘录或手写卡片）');
    const byPage = new Map<number, typeof entries>();
    for (const entry of entries) {
      const page = entry.item.page ?? 1;
      const bucket = byPage.get(page);
      if (bucket) bucket.push(entry);
      else byPage.set(page, [entry]);
    }
    for (const page of Array.from(byPage.keys()).sort((a, b) => a - b)) {
      lines.push(`- 第 ${page} 页`);
      for (const { card } of byPage.get(page) ?? []) lines.push(`  · ${cardTitleOf(card)}`);
    }
  } else {
    for (const column of selectKanbanColumns(db, view.id)) {
      const hint = column.todo ? `（${column.items.length} 张 · ${column.doneCount} 完成）` : `（${column.items.length} 张）`;
      lines.push(`- 列：${column.key}${hint}`);
      for (const { item, card } of column.items) {
        const mark = column.todo && typeof item.doneAt === 'number' ? '✓ ' : '';
        lines.push(`  · ${mark}${cardTitleOf(card)}`);
      }
    }
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 主库导出
// ---------------------------------------------------------------------------

function cardsOfLibraryChronological(db: CrystalDb, libraryId: string): Card[] {
  return selectCardsByLibrary(db, libraryId).slice().sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * 一个主库 → 单文件 Markdown：每张卡以 `# 标题` 分卡（可直接用本应用的
 * 「导入 Markdown」再读回来）。
 */
export function libraryMarkdown(db: CrystalDb, library: Library): string {
  const cards = cardsOfLibraryChronological(db, library.id);
  const head = [
    `> Lumir · 主库「${library.icon} ${library.title}」· ${cards.length} 张卡片 · 导出于 ${exportDateStamp()}`,
    '',
    '',
  ].join('\n');
  return `${head}${cards.map((card) => cardMarkdown(card)).join('\n\n')}\n`.trim();
}

/**
 * 主库子集 JSON：**只含该库的卡片 / 视图 / 视图项**。
 * 这是给"把这个库搬到别处 / 归档"用的子集数据，不是整库备份，
 * 所以文件和 toast 里都写明「不能作为整库备份恢复」，避免误导。
 */
export function librarySubsetJson(db: CrystalDb, library: Library): string {
  const views = selectLibraryViews(db, library.id);
  const viewIds = new Set(views.map((view) => view.id));
  const viewItems = db.viewItems.filter((item) => viewIds.has(item.viewId));
  const cards = cardsOfLibraryChronological(db, library.id);
  const payload = {
    app: 'crystal-pkm',
    kind: 'library-subset',
    note: '单个主库的子集导出：只含该库的卡片、视图与视图项。不是完整备份，不能用「恢复 JSON 备份」整库还原。',
    exportedAt: new Date().toISOString(),
    library,
    views,
    viewItems,
    cards,
  };
  return JSON.stringify(payload, null, 2);
}

/** 主库大纲（卡片标题、按视图分组；打印大纲用）。 */
export function libraryOutlineText(db: CrystalDb, library: Library): string {
  const cards = cardsOfLibraryChronological(db, library.id);
  const views = selectLibraryViews(db, library.id);
  const lines: string[] = [`「${library.icon} ${library.title}」· ${cards.length} 张卡片 · ${views.length} 个视图`, ''];
  for (const view of views) {
    lines.push(`- 视图：${view.title}（${VIEW_TYPE_LABELS[view.viewType]}）`);
    for (const { card } of selectViewCards(db, view.id)) {
      lines.push(`  · ${cardTitleOf(card)}`);
    }
  }
  if (views.length > 0) lines.push('');
  lines.push(`- 全部卡片（${cards.length}）`);
  for (const card of cards) lines.push(`  · ${cardTitleOf(card)}`);
  return lines.join('\n');
}

/** 全库 Markdown（「导出全部 Markdown」用，每张卡一个 `# 标题`）。 */
export function allCardsMarkdown(db: CrystalDb): string {
  const all = db.cards
    .filter((card) => card.triageStatus !== 'trashed')
    .slice()
    .sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id < b.id ? -1 : 1));
  const head = [
    `> Lumir · 全部内容 · ${all.length} 张卡片 · ${db.libraries.length} 个主库 · 导出于 ${exportDateStamp()}`,
    '',
    '',
  ].join('\n');
  return `${head}${all.map((card) => cardMarkdown(card)).join('\n\n')}\n`.trim();
}

// ---------------------------------------------------------------------------
// 完整 JSON 备份 / 可打印 HTML（原生壳文件出口的两种内容）
// ---------------------------------------------------------------------------

/** 完整备份的数据包：结构跟 store.exportData 一致，API Key 置空。 */
export interface BackupPayload {
  app: 'crystal-pkm';
  exportedAt: string;
  data: CrystalDb;
}

/**
 * 构造完整备份数据（不含 API Key）。
 * 原生壳不走 store 的 `<a download>`，由 ShareSheet 用这份数据直接走系统分享文件；
 * Web 端仍调 actions.exportData()，两边产出的 JSON 结构 / 字段一致。
 */
export function buildBackupPayload(db: CrystalDb): BackupPayload {
  const ai = sanitizeAiPrefsForExport(db.prefs.ai);
  return {
    app: 'crystal-pkm',
    exportedAt: new Date().toISOString(),
    data: { ...db, prefs: { ...db.prefs, ai } },
  };
}

export function buildBackupJson(db: CrystalDb): string {
  return JSON.stringify(buildBackupPayload(db), null, 2);
}

/** 完整备份的默认文件名（与 store.exportData 一致）。 */
export function backupFileName(): string {
  return `lumir-backup-${exportDateStamp()}.json`;
}

/** 可打印 HTML 的内容契约：自包含文件，不依赖应用运行。 */
export interface PrintableDocument {
  title: string;
  meta: string;
  body: string;
  watermark?: string;
}

/** 卡片 → 可打印文档（原生壳的「打印 / 存为 PDF」兜底用）。 */
export function cardPrintableDocument(card: Card, libraryTitle: string): PrintableDocument {
  const chars = [...cardPlainText(card).replace(/\s/g, '')].length;
  return {
    title: cardTitleOf(card),
    meta: `创建 ${timestampOf(card.createdAt)} · 修改 ${timestampOf(card.updatedAt)} · ${chars} 字 · ${libraryTitle}`,
    body:
      card.cardType === 'note'
        ? card.payload.text.trim() || cardPlainText(card)
        : [
            interactiveCardSummary(card),
            card.payload.prompt?.trim() ? `生成指令：${card.payload.prompt.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
  };
}

/** 视图 / 主库大纲 → 可打印文档。 */
export function outlinePrintableDocument(title: string, meta: string, body: string): PrintableDocument {
  return { title, meta, body };
}

const PRINTABLE_WATERMARK = 'Lumir';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 独立可打印 HTML 的样式：屏幕上也直接是 A4 纸面观感，打印时只去掉内边距。 */
const PRINTABLE_HTML_STYLES = `
:root { color-scheme: light; }
html, body { margin: 0; padding: 0; background: #ffffff; }
body {
  font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif;
  color: #1F2328;
}
.share-print-doc { max-width: 720px; margin: 0 auto; padding: 36px 28px 96px; }
.share-print-title { margin: 0; font-size: 21pt; line-height: 1.3; font-weight: 700; }
.share-print-meta {
  margin: 6px 0 18px;
  padding-bottom: 10px;
  border-bottom: 1px solid #E4DFD2;
  color: #8C8578;
  font-size: 9pt;
  letter-spacing: 0.02em;
}
.share-print-body { font-size: 10.5pt; line-height: 1.75; white-space: pre-wrap; word-break: break-word; }
.share-print-watermark {
  position: fixed;
  right: 18px;
  bottom: 12px;
  color: #B4AC9C;
  font-size: 9pt;
  letter-spacing: 0.12em;
}
@media print {
  @page { size: A4; margin: 16mm 15mm 20mm; }
  .share-print-doc { max-width: none; padding: 0; }
  .share-print-watermark { position: fixed; right: 15mm; bottom: 9mm; }
}
`;

/**
 * 生成**自包含**的可打印 HTML（内联 `<style>`、`<title>` = 文档名）：
 * 原生壳里 `window.print()` 不可用，把它分享到文件 / 浏览器后即可「打印 / 另存为 PDF」。
 */
export function buildPrintableHtml(document: PrintableDocument): string {
  const title = escapeHtml(document.title);
  const meta = escapeHtml(document.meta);
  const body = escapeHtml(document.body);
  const watermark = escapeHtml(document.watermark ?? PRINTABLE_WATERMARK);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title}</title>
<style>${PRINTABLE_HTML_STYLES}</style>
</head>
<body>
<article class="share-print-doc">
  <h1 class="share-print-title">${title}</h1>
  <p class="share-print-meta">${meta}</p>
  <div class="share-print-body">${body}</div>
  <div class="share-print-watermark">${watermark}</div>
</article>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// 分享图片：Canvas 2D 画 1080 宽的暖纸底卡片
// ---------------------------------------------------------------------------

/** 导出图尺寸：版式按 390 设计宽（标题 34px / 摘要 22px），按 1080/390 放大输出。 */
export const SHARE_IMAGE_WIDTH = 1080;
const DESIGN_WIDTH = 390;
const DESIGN_SCALE = SHARE_IMAGE_WIDTH / DESIGN_WIDTH;
const DESIGN_PADDING = 26;
const DESIGN_MIN_HEIGHT = 480;
const DESIGN_MAX_HEIGHT = 900;

export interface CardImageResult {
  blob: Blob;
  width: number;
  height: number;
  title: string;
}

function isCjk(char: string): boolean {
  return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(char);
}

/** 分词：中文按字、拉丁按词、空白单独成 token（自动换行用）。 */
function tokenizeForWrap(text: string): string[] {
  const tokens: string[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer) {
      tokens.push(buffer);
      buffer = '';
    }
  };
  for (const char of text) {
    if (char === '\n') {
      flush();
      tokens.push('\n');
    } else if (/\s/.test(char)) {
      flush();
      tokens.push(' ');
    } else if (isCjk(char)) {
      flush();
      tokens.push(char);
    } else {
      buffer += char;
    }
  }
  flush();
  return tokens;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const token of tokenizeForWrap(text)) {
    if (token === '\n') {
      lines.push(line.trimEnd());
      line = '';
      continue;
    }
    const candidate = line + token;
    if (!line || ctx.measureText(candidate).width <= maxWidth) {
      // 单个 token 比整行还宽（超长英文 / URL）：按字符硬断
      if (!line && ctx.measureText(token).width > maxWidth) {
        let part = '';
        for (const char of token) {
          if (part && ctx.measureText(part + char).width > maxWidth) {
            lines.push(part);
            part = char;
          } else {
            part += char;
          }
        }
        line = part;
        continue;
      }
      line = candidate;
    } else {
      lines.push(line.trimEnd());
      if (token === ' ') {
        line = '';
      } else if (ctx.measureText(token).width > maxWidth) {
        let part = '';
        for (const char of token) {
          if (part && ctx.measureText(part + char).width > maxWidth) {
            lines.push(part);
            part = char;
          } else {
            part += char;
          }
        }
        line = part;
      } else {
        line = token;
      }
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('图片编码失败'));
      },
      'image/png',
    );
  });
}

/** 当前字体模式下的字体栈（画布不吃 CSS 变量，但读得到 var() 的最终值）。 */
function canvasFontStack(): string {
  if (typeof window === 'undefined') return 'system-ui, sans-serif';
  const value = getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim();
  return value || 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
}

/**
 * 卡片 → 分享图片（PNG）。
 *
 * 版式（设计宽 390，输出按 1080/390 ≈ 2.77 放大）：
 * - 暖纸底 #FAF9F6，顶部品牌行（C 徽标 + CRYSTAL PKM）；
 * - 标题 34px 粗（最多 3 行，超出省略）；
 * - 摘要 22px 自动换行（最多约 16 行，超出省略）；
 * - 底部：最后编辑时间 + 「Crystal」水印，中间一条细分隔线。
 */
export async function renderCardImage(card: Card): Promise<CardImageResult> {
  if (typeof document === 'undefined') throw new Error('当前环境不能生成图片');
  // 等字体就绪再画：否则 system / crystal 两种模式下首张图可能落到回落字体
  try {
    await document.fonts?.ready;
  } catch {
    /* 字体 API 不可用就用当前字体画 */
  }

  const { title, body } = cardTitleAndBody(card);
  const summarySource =
    card.cardType === 'interactive'
      ? [interactiveCardSummary(card), card.payload.prompt?.trim() ? `指令：${card.payload.prompt.trim()}` : '']
          .filter(Boolean)
          .join('\n')
      : body;
  const summary = summarySource.length > 620 ? `${summarySource.slice(0, 620)}…` : summarySource;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 Canvas 2D');

  const fontStack = canvasFontStack();
  const scale = DESIGN_SCALE;
  const padding = DESIGN_PADDING;
  const contentWidth = DESIGN_WIDTH - padding * 2;

  // 先按设计宽排版测量，再决定画布高度（480–900 设计 px 之间）
  const titleFont = `700 ${34}px ${fontStack}`;
  const summaryFont = `400 ${22}px ${fontStack}`;
  const brandFont = `600 10px ui-monospace, "SFMono-Regular", Menlo, monospace`;
  const footerFont = `500 12px ${fontStack}`;
  const watermarkFont = `italic 600 16px Georgia, "Songti SC", serif`;

  ctx.font = titleFont;
  const titleLines = wrapText(ctx, title || '无标题', contentWidth).slice(0, 3);
  const titleTrimmed =
    wrapText(ctx, title || '无标题', contentWidth).length > 3 ? `${titleLines[2] ?? ''}…` : titleLines[2];
  if (titleLines.length === 3 && titleTrimmed !== undefined) titleLines[2] = titleTrimmed;

  ctx.font = summaryFont;
  const summaryLineLimit = 12;
  const summaryWrapped = summary ? wrapText(ctx, summary, contentWidth) : [];
  const summaryLines = summaryWrapped.slice(0, summaryLineLimit);
  if (summaryWrapped.length > summaryLineLimit) {
    summaryLines[summaryLineLimit - 1] = `${summaryLines[summaryLineLimit - 1] ?? ''}…`;
  }

  const titleLineHeight = 34 * 1.28;
  const summaryLineHeight = 22 * 1.62;
  const headerHeight = 46;
  const dividerGap = 22;
  const summaryGap = summaryLines.length > 0 ? 18 : 0;
  /** 底部固定区：一条分隔线 + 时间 / 水印，摘要再长也不会压到它。 */
  const footerZone = 64;
  const titleStartBaseline = padding + headerHeight + 34 * 0.86;
  const titleBlockBottom = titleStartBaseline + Math.max(1, titleLines.length) * titleLineHeight;
  const dividerY = titleBlockBottom + dividerGap;
  const summaryStartY = dividerY + summaryGap;
  const summaryBaselineOffset = 22 * 0.82;
  const summaryBottom = summaryStartY + summaryLines.length * summaryLineHeight;
  const contentBottom = Math.max(titleBlockBottom, summaryBottom, dividerY + 14);
  const contentHeight = contentBottom + footerZone + padding;
  const designHeight = Math.max(DESIGN_MIN_HEIGHT, Math.min(DESIGN_MAX_HEIGHT, Math.ceil(contentHeight)));
  const width = SHARE_IMAGE_WIDTH;
  const height = Math.round(designHeight * scale);
  canvas.width = width;
  canvas.height = height;

  // 背景：暖纸底（与应用的 --color-paper 一致）
  ctx.fillStyle = '#FAF9F6';
  ctx.fillRect(0, 0, width, height);
  // 顶部一条极浅的 accent 细线，给纯色底一点"卡片被托起"的层次
  ctx.fillStyle = '#E9E4D8';
  ctx.fillRect(0, 0, width, Math.max(1, Math.round(1.5 * scale)));

  ctx.save();
  ctx.scale(scale, scale);

  // 顶部品牌行：晨光落影 Lumir 徽标 + LUMIR
  const padTop = padding;
  const logoSize = 22;
  ctx.fillStyle = '#161513';
  const radius = 6;
  ctx.beginPath();
  ctx.moveTo(padding + radius, padTop);
  ctx.arcTo(padding + logoSize, padTop, padding + logoSize, padTop + logoSize, radius);
  ctx.arcTo(padding + logoSize, padTop + logoSize, padding, padTop + logoSize, radius);
  ctx.arcTo(padding, padTop + logoSize, padding, padTop, radius);
  ctx.arcTo(padding, padTop, padding + logoSize, padTop, radius);
  ctx.closePath();
  ctx.fill();
  // 在 22×22 徽标内绘制微缩「晨光落影 L」
  ctx.save();
  ctx.translate(padding, padTop);
  ctx.scale(logoSize / 120, logoSize / 120);
  // 垂直晨光柱
  const shaftGrad = ctx.createLinearGradient(0, 20, 0, 94);
  shaftGrad.addColorStop(0, '#FFFFFF');
  shaftGrad.addColorStop(1, '#F6DFB3');
  ctx.fillStyle = shaftGrad;
  ctx.beginPath();
  ctx.moveTo(32, 20);
  ctx.lineTo(52, 20);
  ctx.lineTo(52, 76);
  ctx.lineTo(32, 94);
  ctx.closePath();
  ctx.fill();
  // 地面铺开光斑
  const floorGrad = ctx.createLinearGradient(32, 85, 96, 85);
  floorGrad.addColorStop(0, '#FCE8C0');
  floorGrad.addColorStop(0.6, '#E7C284');
  floorGrad.addColorStop(1, 'rgba(201, 154, 84, 0.25)');
  ctx.fillStyle = floorGrad;
  ctx.beginPath();
  ctx.moveTo(52, 76);
  ctx.lineTo(96, 76);
  ctx.lineTo(86, 94);
  ctx.lineTo(32, 94);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.textAlign = 'left';
  ctx.font = brandFont;
  ctx.fillStyle = '#8C8578';
  const brand = card.cardType === 'interactive' ? 'LUMIR · 互动卡片' : 'LUMIR · 笔记';
  // 手写 letter-spacing：canvas.letterSpacing 在旧内核没有，逐字测宽 + 固定字距
  let brandAdvance = 0;
  for (const char of brand) {
    ctx.fillText(char, padding + logoSize + 12 + brandAdvance, padTop + logoSize / 2 + 0.5);
    brandAdvance += ctx.measureText(char).width + 1.7;
  }

  // 标题
  ctx.font = titleFont;
  ctx.fillStyle = '#1F2328';
  titleLines.forEach((line, index) => {
    ctx.fillText(line, padding, titleStartBaseline + index * titleLineHeight);
  });

  // 分隔线
  ctx.strokeStyle = '#E4DFD2';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padding, dividerY);
  ctx.lineTo(DESIGN_WIDTH - padding, dividerY);
  ctx.stroke();

  // 摘要（逐行；底部固定区不参与滚动，绝不会被长摘要压住）
  ctx.font = summaryFont;
  ctx.fillStyle = '#4A4F55';
  summaryLines.forEach((line, index) => {
    ctx.fillText(line, padding, summaryStartY + index * summaryLineHeight + summaryBaselineOffset);
  });

  // 底部：时间 + 水印（固定在卡片底边上方，摘要再多也不会压住）
  const footerY = designHeight - padding - 12;
  ctx.strokeStyle = '#ECE8DE';
  ctx.beginPath();
  ctx.moveTo(padding, footerY - 26);
  ctx.lineTo(DESIGN_WIDTH - padding, footerY - 26);
  ctx.stroke();

  ctx.font = footerFont;
  ctx.fillStyle = '#9A9385';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(timestampOf(card.updatedAt), padding, footerY + 2);

  ctx.font = watermarkFont;
  ctx.fillStyle = '#B4AC9C';
  ctx.textAlign = 'right';
  ctx.fillText('Lumir', DESIGN_WIDTH - padding, footerY + 3);

  ctx.restore();

  const blob = await canvasToBlob(canvas);
  return { blob, width, height, title };
}

/** 图片体积的友好文案（预览下面那行「1080 × 1350 · 128 KB」）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------
// 打印：注入一次性 @media print 样式（应用主体全部隐藏，只留打印容器）
// ---------------------------------------------------------------------------

const PRINT_STYLE_ID = 'crystal-share-print-styles';

/**
 * 打印样式：
 * - 打印时 `body > *` 全部隐藏（应用外壳 / Toast / 弹层都不进纸面），只显示挂在
 *   `body` 下的 `.share-print-root`；
 * - A4、15mm 边距，标题 / 元信息 / 正文 / 水印在纸面上排版；
 * - 图片、表格不跨页断开，标题不与正文分家。
 */
const PRINT_STYLES = `
.share-print-root { display: none; }
@media print {
  @page { size: A4; margin: 16mm 15mm 20mm; }
  html, body {
    height: auto !important;
    min-height: 0 !important;
    background: #ffffff !important;
    overflow: visible !important;
  }
  body > * { display: none !important; }
  body > .share-print-root { display: block !important; }
  .share-print-root {
    display: block;
    font-family: var(--font-sans, system-ui, sans-serif);
    color: #1F2328;
  }
  .share-print-doc { max-width: 100%; }
  .share-print-title {
    margin: 0;
    font-size: 21pt;
    line-height: 1.28;
    font-weight: 700;
  }
  .share-print-meta {
    margin: 4pt 0 14pt;
    padding-bottom: 8pt;
    border-bottom: 0.75pt solid #E4DFD2;
    color: #8C8578;
    font-size: 9pt;
    letter-spacing: 0.02em;
  }
  .share-print-body { font-size: 10.5pt; line-height: 1.7; }
  .share-print-body .rich-text { font-size: 10.5pt; line-height: 1.7; color: #1F2328; }
  .share-print-body .rich-text h3,
  .share-print-body .rich-text h4,
  .share-print-body .rich-text h5 { color: #1F2328; }
  .share-print-outline {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 9.5pt;
    line-height: 1.65;
    color: #2A2F35;
  }
  .share-print-watermark {
    position: fixed;
    right: 15mm;
    bottom: 9mm;
    color: #B4AC9C;
    font-size: 9pt;
    letter-spacing: 0.12em;
  }
  .share-print-doc img { max-width: 100% !important; height: auto !important; }
  .share-print-doc table { max-width: 100% !important; }
  .share-print-doc pre { white-space: pre-wrap; word-break: break-word; }
  .share-print-doc h1, .share-print-doc h2, .share-print-doc h3,
  .share-print-doc h4, .share-print-doc h5, .share-print-doc h6 { break-after: avoid; }
  .share-print-doc img, .share-print-doc table, .share-print-doc figure { break-inside: avoid; }
}
`;

/** 幂等注入打印样式（第一次打印前调用即可，重复调用不会叠 style）。 */
export function ensureSharePrintStyles(doc: Document = document): void {
  if (typeof document === 'undefined') return;
  if (doc.getElementById(PRINT_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = PRINT_STYLE_ID;
  style.textContent = PRINT_STYLES;
  doc.head.appendChild(style);
}

/** 等打印容器里的图片加载完（最多等 1.2s），否则打印出来会缺图。 */
export function waitForPrintAssets(root: ParentNode, timeoutMs = 1200): Promise<void> {
  const images = Array.from(root.querySelectorAll('img'));
  const pending = images.filter((image) => !image.complete);
  if (pending.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let remaining = pending.length;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    for (const image of pending) {
      const done = () => {
        remaining -= 1;
        if (remaining <= 0) {
          window.clearTimeout(timer);
          finish();
        }
      };
      image.addEventListener('load', done, { once: true });
      image.addEventListener('error', done, { once: true });
    }
  });
}