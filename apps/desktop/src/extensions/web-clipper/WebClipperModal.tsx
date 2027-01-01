/**
 * C4 · 网页剪藏弹窗（WebClipperModal）。
 *
 * - 支持双输入模式：
 *   1. 网址抓取（桌面端走 Rust SSRF 安全抓取 `web_clip_fetch_url`）；
 *   2. 粘贴 HTML / 正文（离线 & 浏览器预览模式零门槛可用）。
 * - 提取后支持编辑标题、选择主库、保留封面图、AI 一键提炼摘要与标签，点击「剪藏入库」生成带来源属性的卡片。
 */

import { useEffect, useMemo, useState } from 'react';
import { OPEN_WEB_CLIPPER_EVENT, type OpenWebClipperDetail } from '@/app/events';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { webClipFetchUrl } from '@/data/tauriHttp';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';
import { isTauriRuntime } from '@lumir/core/lib/platform';
import {
  buildClippedNoteMarkdown,
  extractArticleFromHtml,
  summarizeClippedArticle,
  type ClippedWebArticle,
} from './webClipper';

export function WebClipperModal() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const tauri = isTauriRuntime();

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'url' | 'paste'>(tauri ? 'url' : 'paste');
  const [urlInput, setUrlInput] = useState('');
  const [pasteInput, setPasteInput] = useState('');
  const [pasteSourceUrl, setPasteSourceUrl] = useState('');
  const [targetLibId, setTargetLibId] = useState<string>(UNCATEGORIZED_LIB_ID);
  const [fetching, setFetching] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [article, setArticle] = useState<ClippedWebArticle | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [includeCover, setIncludeCover] = useState(true);
  const [aiSummary, setAiSummary] = useState('');
  const [aiTags, setAiTags] = useState<string[]>([]);
  const [sumBusy, setSumBusy] = useState(false);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenWebClipperDetail>).detail ?? {};
      setTargetLibId(detail.libraryId || UNCATEGORIZED_LIB_ID);
      setUrlInput(detail.initialUrl || '');
      setPasteInput('');
      setPasteSourceUrl(detail.initialUrl || '');
      setArticle(null);
      setTitleDraft('');
      setAiSummary('');
      setAiTags([]);
      setErrorMsg(null);
      setTab(isTauriRuntime() ? 'url' : 'paste');
      setOpen(true);
    };
    window.addEventListener(OPEN_WEB_CLIPPER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_WEB_CLIPPER_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const previewMd = useMemo(() => {
    if (!article) return '';
    return buildClippedNoteMarkdown(
      { ...article, title: titleDraft.trim() || article.title },
      { aiSummary, tags: aiTags, includeCover },
    );
  }, [article, titleDraft, aiSummary, aiTags, includeCover]);

  if (!open) return null;

  const handleFetchUrl = async () => {
    const raw = urlInput.trim();
    if (!raw) return;
    setFetching(true);
    setErrorMsg(null);
    try {
      const res = await webClipFetchUrl(raw);
      const parsed = extractArticleFromHtml(res.html, res.finalUrl || raw);
      setArticle(parsed);
      setTitleDraft(parsed.title);
      setAiSummary('');
      setAiTags([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setFetching(false);
    }
  };

  const handleParsePaste = () => {
    const raw = pasteInput.trim();
    if (!raw) return;
    setErrorMsg(null);
    const looksLikeHtml = /<(?:html|body|article|p|div|h[1-6]|a)\b/i.test(raw);
    const parsed = looksLikeHtml
      ? extractArticleFromHtml(raw, pasteSourceUrl.trim())
      : {
          title: raw.split('\n')[0].replace(/^#+\s*/, '').trim().slice(0, 80) || '网页剪藏',
          url: pasteSourceUrl.trim(),
          excerpt: raw.replace(/\s+/g, ' ').slice(0, 160),
          markdown: raw,
          wordCount: raw.replace(/\s/g, '').length,
        };
    setArticle(parsed);
    setTitleDraft(parsed.title);
    setAiSummary('');
    setAiTags([]);
  };

  const handleAiSummarize = async () => {
    if (!article) return;
    setSumBusy(true);
    try {
      const res = await summarizeClippedArticle(
        { ...article, title: titleDraft.trim() || article.title },
        state.db.prefs.ai ?? DEFAULT_AI_PREFS,
      );
      setAiSummary(res.summary);
      setAiTags(res.tags);
      if (res.warning) {
        actions.issueToast(t(`远程模型异常，已使用本地摘要（${res.warning}）`, `Local summary used (${res.warning})`));
      }
    } finally {
      setSumBusy(false);
    }
  };

  const handleSave = () => {
    if (!article) return;
    actions.createCardFromTemplate({
      markdown: previewMd,
      icon: '🌐',
      libraryId: targetLibId,
      properties: {
        ...(article.url ? { sourceUrl: article.url } : {}),
        status: '待开始',
      },
      openEditor: true,
    });
    setOpen(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('网页剪藏', 'Web Clipper')}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="flex max-h-[85vh] w-[min(92vw,760px)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-popover">
        <div className="flex shrink-0 items-center justify-between border-b border-line-soft px-4 py-3">
          <div className="flex items-center gap-2">
            <Icon name="globe" className="h-4 w-4 text-accent-600" />
            <h2 className="text-[14px] font-semibold text-ink-950">{t('网页剪藏入库', 'Web Clipper')}</h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t('关闭', 'Close')}
            className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="close" className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {!article ? (
            <>
              <div className="flex items-center gap-1 rounded-lg bg-paper-deep p-0.5 w-fit">
                <button
                  type="button"
                  onClick={() => setTab('url')}
                  className={cn(
                    'rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
                    tab === 'url' ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500 hover:text-ink-900',
                  )}
                >
                  {t('网址抓取', 'Fetch URL')}
                </button>
                <button
                  type="button"
                  onClick={() => setTab('paste')}
                  className={cn(
                    'rounded-md px-3 py-1 text-[12px] font-medium transition-colors',
                    tab === 'paste' ? 'bg-surface text-ink-950 shadow-hairline' : 'text-ink-500 hover:text-ink-900',
                  )}
                >
                  {t('粘贴 HTML / 正文', 'Paste HTML / Text')}
                </button>
              </div>

              {tab === 'url' ? (
                <div className="space-y-2.5">
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleFetchUrl();
                        }
                      }}
                      placeholder="https://example.com/article"
                      className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-paper px-3 text-[13px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                    />
                    <button
                      type="button"
                      disabled={fetching || !urlInput.trim()}
                      onClick={() => void handleFetchUrl()}
                      className="press h-9 shrink-0 rounded-lg bg-ink-950 px-4 text-[12.5px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                    >
                      {fetching ? t('抓取中…', 'Fetching…') : t('抓取正文', 'Fetch')}
                    </button>
                  </div>
                  <p className="text-[11.5px] text-ink-400">
                    {tauri
                      ? t('桌面端通过 Rust 安全代理抓取（自动拦截内网与私有 IP，限 2 MB）。', 'Desktop fetches securely via Rust backend (SSRF-protected, 2 MB cap).')
                      : t('当前为浏览器预览模式，无跨域代理；请切换至「粘贴 HTML / 正文」或在桌面客户端中使用。', 'Browser preview has no CORS proxy; use "Paste HTML / Text" or the desktop app.')}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <input
                    type="url"
                    value={pasteSourceUrl}
                    onChange={(e) => setPasteSourceUrl(e.target.value)}
                    placeholder={t('来源网址（可选，用于解析相对链接与图片）', 'Source URL (optional)')}
                    className="h-8 w-full rounded-lg border border-line bg-paper px-3 text-[12.5px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                  />
                  <textarea
                    rows={8}
                    value={pasteInput}
                    onChange={(e) => setPasteInput(e.target.value)}
                    placeholder={t('粘贴网页源码 HTML 或文章纯文本…', 'Paste page HTML or article text…')}
                    className="w-full resize-none rounded-xl border border-line bg-paper p-3 text-[12.5px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!pasteInput.trim()}
                      onClick={handleParsePaste}
                      className="press h-8 rounded-lg bg-ink-950 px-4 text-[12.5px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
                    >
                      {t('解析预览', 'Parse Preview')}
                    </button>
                  </div>
                </div>
              )}

              {errorMsg ? (
                <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-600">
                  {errorMsg}
                </p>
              ) : null}
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="h-9 min-w-[220px] flex-1 rounded-lg border border-line bg-paper px-3 text-[13px] font-medium text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                />
                <select
                  value={targetLibId}
                  onChange={(e) => setTargetLibId(e.target.value)}
                  className="h-9 rounded-lg border border-line bg-paper px-2.5 text-[12.5px] text-ink-700 outline-none"
                >
                  <option value={UNCATEGORIZED_LIB_ID}>{t('📥 收集箱', '📥 Inbox')}</option>
                  {view.userLibraries.map((lib) => (
                    <option key={lib.id} value={lib.id}>
                      {lib.icon} {lib.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-500">
                <div className="flex items-center gap-3">
                  <span className="font-mono">{t(`约 ${article.wordCount} 词`, `~${article.wordCount} words`)}</span>
                  {article.coverImage ? (
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={includeCover}
                        onChange={(e) => setIncludeCover(e.target.checked)}
                        className="h-3.5 w-3.5 rounded accent-accent-600"
                      />
                      <span>{t('保留封面图', 'Keep cover')}</span>
                    </label>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setArticle(null)}
                    className="press h-7 rounded-lg px-2.5 text-[12px] text-ink-500 hover:bg-paper-deep"
                  >
                    {t('重新输入', 'Back')}
                  </button>
                  <button
                    type="button"
                    disabled={sumBusy}
                    onClick={() => void handleAiSummarize()}
                    className="press inline-flex h-7 items-center gap-1 rounded-lg border border-accent-300 bg-accent-50 px-2.5 text-[12px] font-medium text-accent-700 hover:bg-accent-100 disabled:opacity-50"
                  >
                    <Icon name="sparkles" className="h-3.5 w-3.5" />
                    <span>{sumBusy ? t('提炼中…', 'Summarizing…') : t('AI 摘要与标签', 'AI Summary & Tags')}</span>
                  </button>
                </div>
              </div>

              <pre className="max-h-[340px] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-paper/45 p-3.5 font-mono text-[12px] leading-relaxed text-ink-800">
                {previewMd}
              </pre>
            </div>
          )}
        </div>

        {article ? (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line-soft px-4 py-3">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="press h-8 rounded-lg px-3 text-[12.5px] text-ink-600 hover:bg-paper-deep"
            >
              {t('取消', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="press inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink-950 px-4 text-[12.5px] font-medium text-white hover:bg-ink-800"
            >
              <Icon name="check" className="h-3.5 w-3.5" />
              <span>{t('剪藏入库', 'Save Clip')}</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
