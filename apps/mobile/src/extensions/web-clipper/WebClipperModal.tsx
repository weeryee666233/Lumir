/**
 * 网页剪藏弹窗（WebClipperModal · 移动端适配版）。
 *
 * 通过 `OPEN_WEB_CLIPPER_EVENT` 全局呼出（零 props 挂载）：
 * - 移动端默认进入「粘贴 HTML / 正文」标签页，零跨域门槛即刻可用；
 * - 「网址抓取」标签页走纯 TS SSRF 安全抓取 `fetchWebClipUrl`（无 Tauri 依赖），
 *   遇到 CORS / SSRF / 超时失败时提供清晰的回退指引与一键切回粘贴模式按钮；
 * - 支持编辑标题、选择主库、保留封面图、AI 一键提炼摘要与标签（`summarizeClippedArticle`），
 *   点击「剪藏入库」生成带来源属性的卡片。
 */

import { useEffect, useMemo, useState } from 'react';
import { OPEN_WEB_CLIPPER_EVENT, type OpenWebClipperDetail } from '@/app/events';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';
import {
  buildClippedNoteMarkdown,
  extractArticleFromHtml,
  fetchWebClipUrl,
  parsePastedClipContent,
  summarizeClippedArticle,
  type ClippedWebArticle,
} from './webClipper';

export function WebClipperModal() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'paste' | 'url'>('paste');
  const [urlInput, setUrlInput] = useState('');
  const [pasteInput, setPasteInput] = useState('');
  const [pasteSourceUrl, setPasteSourceUrl] = useState('');
  const [targetLibId, setTargetLibId] = useState<string>(UNCATEGORIZED_LIB_ID);
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null);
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
      setTargetFolderId(detail.folderId ?? null);
      setUrlInput(detail.initialUrl || '');
      setPasteInput('');
      setPasteSourceUrl(detail.initialUrl || '');
      setArticle(null);
      setTitleDraft('');
      setIncludeCover(true);
      setAiSummary('');
      setAiTags([]);
      setErrorMsg(null);
      setTab('paste');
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
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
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
      const res = await fetchWebClipUrl(raw);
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
    const parsed = parsePastedClipContent(raw, pasteSourceUrl.trim());
    setArticle(parsed);
    setTitleDraft(parsed.title);
    setAiSummary('');
    setAiTags([]);
  };

  const handleSwitchToPasteFallback = () => {
    if (urlInput.trim() && !pasteSourceUrl.trim()) {
      setPasteSourceUrl(urlInput.trim());
    }
    setErrorMsg(null);
    setTab('paste');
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
        actions.issueToast(
          t(`远程模型异常，已使用本地摘要（${res.warning}）`, `Local summary used (${res.warning})`),
        );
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
      folderId: targetFolderId,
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
      className="fixed inset-0 z-[85] flex flex-col bg-surface min-[760px]:items-center min-[760px]:justify-center min-[760px]:bg-black/40 min-[760px]:p-4 min-[760px]:backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="flex h-full w-full flex-col overflow-hidden bg-surface min-[760px]:h-auto min-[760px]:max-h-[85vh] min-[760px]:w-[min(92vw,760px)] min-[760px]:rounded-2xl min-[760px]:border min-[760px]:border-line min-[760px]:shadow-dialog"
        style={{
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          paddingRight: 'env(safe-area-inset-right, 0px)',
        }}
      >
        <header className="pt-safe flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-3 pb-2 min-[760px]:px-4 min-[760px]:py-3">
          <div className="flex min-w-0 items-center gap-2">
            {article ? (
              <button
                type="button"
                onClick={() => setArticle(null)}
                aria-label={t('重新输入', 'Back')}
                className="grid min-h-[44px] min-w-[44px] place-items-center rounded-xl text-ink-600 active:bg-paper-deep min-[760px]:hidden"
              >
                <Icon name="chevronLeft" className="h-5 w-5" />
              </button>
            ) : (
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-50 text-accent-600">
                <Icon name="globe" className="h-4 w-4" />
              </div>
            )}
            <h2 className="truncate text-[15px] font-semibold text-ink-950">
              {t('网页剪藏入库', 'Web Clipper')}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t('关闭', 'Close')}
            className="grid min-h-[44px] min-w-[44px] place-items-center rounded-xl text-ink-500 active:bg-paper-deep hover:bg-black/[0.05] hover:text-ink-900 min-[760px]:min-h-[36px] min-[760px]:min-w-[36px]"
          >
            <Icon name="close" className="h-5 w-5" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {!article ? (
            <>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-paper-deep p-1 min-[760px]:inline-flex min-[760px]:w-fit">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setTab('paste');
                  }}
                  className={cn(
                    'min-h-[44px] rounded-lg px-4 text-[13.5px] font-medium transition-colors min-[760px]:min-h-[34px] min-[760px]:text-[12.5px]',
                    tab === 'paste'
                      ? 'bg-surface text-ink-950 shadow-hairline'
                      : 'text-ink-500 active:text-ink-900 hover:text-ink-900',
                  )}
                >
                  {t('粘贴 HTML / 正文', 'Paste HTML / Text')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setTab('url');
                  }}
                  className={cn(
                    'min-h-[44px] rounded-lg px-4 text-[13.5px] font-medium transition-colors min-[760px]:min-h-[34px] min-[760px]:text-[12.5px]',
                    tab === 'url'
                      ? 'bg-surface text-ink-950 shadow-hairline'
                      : 'text-ink-500 active:text-ink-900 hover:text-ink-900',
                  )}
                >
                  {t('网址抓取', 'Fetch URL')}
                </button>
              </div>

              {tab === 'paste' ? (
                <div className="space-y-3">
                  <div className="relative">
                    <Icon
                      name="link"
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
                    />
                    <input
                      type="url"
                      value={pasteSourceUrl}
                      onChange={(e) => setPasteSourceUrl(e.target.value)}
                      placeholder={t('来源网址（可选，用于解析相对链接与图片）', 'Source URL (optional)')}
                      className="min-h-[44px] w-full rounded-xl border border-line bg-paper pl-9 pr-3 text-[14px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                    />
                  </div>
                  <textarea
                    rows={10}
                    value={pasteInput}
                    onChange={(e) => setPasteInput(e.target.value)}
                    placeholder={t(
                      '粘贴网页源码 HTML 或文章纯文本 / Markdown…',
                      'Paste page HTML or article text / Markdown…',
                    )}
                    className="min-h-[220px] w-full resize-none rounded-xl border border-line bg-paper p-3.5 text-[14px] leading-relaxed text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                  />
                  <p className="text-[12px] leading-relaxed text-ink-400">
                    {t(
                      '推荐模式：离线与移动端浏览器均可直接使用，自动识别 HTML 结构并转换为整洁 Markdown。',
                      'Recommended on mobile: works offline with no CORS limits and converts HTML into clean Markdown.',
                    )}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-col gap-2 min-[760px]:flex-row">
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
                      className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-line bg-paper px-3.5 text-[14px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                    />
                    <button
                      type="button"
                      disabled={fetching || !urlInput.trim()}
                      onClick={() => void handleFetchUrl()}
                      className="min-h-[44px] shrink-0 rounded-xl bg-ink-950 px-5 text-[14px] font-medium text-white active:opacity-90 hover:bg-ink-800 disabled:opacity-40"
                    >
                      {fetching ? t('抓取中…', 'Fetching…') : t('抓取正文', 'Fetch')}
                    </button>
                  </div>
                  <div className="rounded-xl border border-line-soft bg-paper/70 px-3.5 py-2.5 text-[12px] leading-relaxed text-ink-500">
                    {t(
                      '安全策略：仅允许抓取公网 http/https 页面（自动拦截本机回环与内网地址）。部分站点受移动端 CORS 限制无法直连，若失败请改用「粘贴 HTML / 正文」。',
                      'Security: only public http/https URLs are allowed (loopback and private IPs are blocked). If a site blocks CORS on mobile, switch to "Paste HTML / Text".',
                    )}
                  </div>
                </div>
              )}

              {errorMsg ? (
                <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-[13px] text-rose-600">
                  <div className="flex items-start gap-2">
                    <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                    <p className="leading-relaxed">{errorMsg}</p>
                  </div>
                  {tab === 'url' ? (
                    <button
                      type="button"
                      onClick={handleSwitchToPasteFallback}
                      className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-rose-200 bg-surface px-4 text-[13px] font-medium text-ink-900 active:bg-paper-deep min-[760px]:w-auto"
                    >
                      {t('改为粘贴 HTML / 正文', 'Switch to Paste HTML / Text')}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 min-[760px]:flex-row">
                <input
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  aria-label={t('标题', 'Title')}
                  className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-line bg-paper px-3.5 text-[14px] font-medium text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                />
                <select
                  value={targetLibId}
                  onChange={(e) => setTargetLibId(e.target.value)}
                  aria-label={t('目标主库', 'Target Library')}
                  className="min-h-[44px] rounded-xl border border-line bg-paper px-3 text-[13.5px] text-ink-800 outline-none focus:border-accent-500"
                >
                  <option value={UNCATEGORIZED_LIB_ID}>{t('📥 收集箱', '📥 Inbox')}</option>
                  {view.userLibraries.map((lib) => (
                    <option key={lib.id} value={lib.id}>
                      {lib.icon} {lib.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-500">
                <div className="flex items-center gap-3">
                  <span className="font-mono">
                    {t(`约 ${article.wordCount} 词`, `~${article.wordCount} words`)}
                  </span>
                  {article.coverImage ? (
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={includeCover}
                        onChange={(e) => setIncludeCover(e.target.checked)}
                        className="h-4 w-4 rounded accent-accent-600"
                      />
                      <span>{t('保留封面图', 'Keep cover')}</span>
                    </label>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setArticle(null)}
                    className="hidden min-h-[38px] rounded-xl px-3 text-[13px] text-ink-600 hover:bg-paper-deep min-[760px]:inline-flex min-[760px]:items-center"
                  >
                    {t('重新输入', 'Back')}
                  </button>
                  <button
                    type="button"
                    disabled={sumBusy}
                    onClick={() => void handleAiSummarize()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-accent-200 bg-accent-50 px-3.5 text-[13px] font-medium text-accent-700 active:bg-accent-100 hover:bg-accent-100 disabled:opacity-50"
                  >
                    <Icon name="sparkles" className="h-4 w-4" />
                    <span>
                      {sumBusy
                        ? t('提炼中…', 'Summarizing…')
                        : t('AI 摘要与标签', 'AI Summary & Tags')}
                    </span>
                  </button>
                </div>
              </div>

              <pre className="max-h-[46vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-paper/45 p-3.5 font-mono text-[12.5px] leading-relaxed text-ink-800 min-[760px]:max-h-[340px]">
                {previewMd}
              </pre>
            </div>
          )}
        </div>

        {!article && tab === 'paste' ? (
          <footer className="pb-safe flex shrink-0 items-center justify-end gap-2 border-t border-line-soft bg-surface px-4 pt-3 min-[760px]:pb-3">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-[44px] rounded-xl px-4 text-[14px] font-medium text-ink-600 active:bg-paper-deep hover:bg-paper-deep"
            >
              {t('取消', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={!pasteInput.trim()}
              onClick={handleParsePaste}
              className="min-h-[44px] rounded-xl bg-ink-950 px-5 text-[14px] font-medium text-white active:opacity-90 hover:bg-ink-800 disabled:opacity-40"
            >
              {t('解析预览', 'Parse Preview')}
            </button>
          </footer>
        ) : article ? (
          <footer className="pb-safe flex shrink-0 items-center justify-end gap-2 border-t border-line-soft bg-surface px-4 pt-3 min-[760px]:pb-3">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-[44px] rounded-xl px-4 text-[14px] font-medium text-ink-600 active:bg-paper-deep hover:bg-paper-deep"
            >
              {t('取消', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink-950 px-5 text-[14px] font-medium text-white active:opacity-90 hover:bg-ink-800 min-[760px]:flex-none"
            >
              <Icon name="check" className="h-4 w-4" />
              <span>{t('剪藏入库', 'Save Clip')}</span>
            </button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}
