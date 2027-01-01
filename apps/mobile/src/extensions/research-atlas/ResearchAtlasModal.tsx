/**
 * 移动端领域文献探索扩展（Research Atlas · Connected Papers × Knowledge Atlas 临时预览）。
 *
 * - 通过 `OPEN_RESEARCH_ATLAS_EVENT` 呼出，未开启 `research_atlas` 模块时不挂载；
 * - Android 原生环境自动走 `LumirWebFetch` 原生 OkHttp 插件绕过 WebView CORS（内置 SSRF 防护），
 *   浏览器调试模式回落标准 fetch；
 * - 适配触控拖拽平移、双指捏合缩放、轻点节点底部抽屉速览、按需单篇入库或整图存为新主库。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { useApp } from '@/app/store';
import { OPEN_RESEARCH_ATLAS_EVENT, type OpenResearchAtlasDetail } from '@/app/events';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import type { AtlasNode, AtlasVisualStyle } from '@lumir/core/extensions/knowledge-atlas/knowledgeAtlas';
import {
  buildResearchPreviewAtlas,
  collectImportedResearchKeys,
  defaultBrowserTransport,
  expandResearchFromItem,
  isResearchItemImported,
  loadResearchConfig,
  researchItemToCardDraft,
  runResearchSearch,
  saveResearchConfig,
  summarizeResearchItem,
  synthesizeResearchOverview,
  type ResearchHttpTransport,
  type ResearchItem,
  type ResearchMode,
  type ResearchPreviewAtlas,
  type ResearchProviderConfig,
  type ResearchProviderId,
  type ResearchSession,
} from '@lumir/core/extensions/research-atlas/researchAtlas';

interface NativeWebFetchPlugin {
  request(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }): Promise<{ status: number; finalUrl: string; contentType: string; body: string }>;
}

let cachedWebFetch: NativeWebFetchPlugin | null = null;
function getNativeWebFetch(): NativeWebFetchPlugin {
  if (!cachedWebFetch) {
    cachedWebFetch = registerPlugin<NativeWebFetchPlugin>('LumirWebFetch');
  }
  return cachedWebFetch;
}

type ResearchColorMode = 'year' | 'continent' | 'kind';

const SAMPLE_QUERIES = [
  { label: 'RAG 检索增强', query: 'Retrieval-Augmented Generation', mode: 'academic' as ResearchMode },
  { label: 'Transformer 种子图', query: '1706.03762', mode: 'academic' as ResearchMode },
  { label: 'Local-First 同步', query: 'Local-First Software CRDT', mode: 'hybrid' as ResearchMode },
];

const CONTINENT_COLORS = [
  '#38bdf8',
  '#34d399',
  '#a78bfa',
  '#fbbf24',
  '#fb7185',
  '#2dd4bf',
  '#818cf8',
  '#f59e0b',
];

function lerpHex(a: string, b: string, t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const r = Math.round(((pa >> 16) & 255) + (((pb >> 16) & 255) - ((pa >> 16) & 255)) * c);
  const g = Math.round(((pa >> 8) & 255) + (((pb >> 8) & 255) - ((pa >> 8) & 255)) * c);
  const bl = Math.round((pa & 255) + ((pb & 255) - (pa & 255)) * c);
  return `rgb(${r}, ${g}, ${bl})`;
}

function yearRampColor(norm: number, dark: boolean): string {
  const ramp = dark
    ? ['#475569', '#0284c7', '#38bdf8', '#e0f2fe']
    : ['#94a3b8', '#38bdf8', '#0284c7', '#0c4a6e'];
  const s = Math.max(0, Math.min(1, norm)) * 3;
  const idx = Math.min(2, Math.floor(s));
  return lerpHex(ramp[idx], ramp[idx + 1], s - idx);
}

function roleLabel(role: ResearchItem['role'], lang: 'zh' | 'en'): string {
  switch (role) {
    case 'seed':
      return lang === 'en' ? 'Seed' : '种子';
    case 'prior':
      return lang === 'en' ? 'Prior' : '前作';
    case 'derivative':
      return lang === 'en' ? 'Derivative' : '衍生';
    case 'web':
      return lang === 'en' ? 'Web' : '网页';
    default:
      return lang === 'en' ? 'Related' : '相关';
  }
}

export function ResearchAtlasModal() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();

  const [open, setOpen] = useState(false);
  const [targetLibraryId, setTargetLibraryId] = useState<string>(UNCATEGORIZED_LIB_ID);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<ResearchMode>('academic');
  const [provider, setProvider] = useState<ResearchProviderId>('auto');
  const [config, setConfig] = useState<ResearchProviderConfig>(() => loadResearchConfig());
  const [configOpen, setConfigOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [session, setSession] = useState<ResearchSession | null>(null);

  const [visualStyle, setVisualStyle] = useState<AtlasVisualStyle>('neural');
  const [colorMode, setColorMode] = useState<ResearchColorMode>('year');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [listSheetOpen, setListSheetOpen] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [aiNotes, setAiNotes] = useState<Record<string, string>>({});
  const [aiBusyId, setAiBusyId] = useState<string | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overviewMd, setOverviewMd] = useState('');
  const [overviewBusy, setOverviewBusy] = useState(false);

  const transport = useMemo<ResearchHttpTransport>(() => {
    const isNative = (() => {
      try {
        return Capacitor.isNativePlatform();
      } catch {
        return false;
      }
    })();
    if (isNative) {
      return async (req) => {
        const res = await getNativeWebFetch().request({
          url: req.url,
          method: req.method ?? 'GET',
          headers: req.headers,
          body: req.body,
        });
        return {
          status: res.status,
          finalUrl: res.finalUrl,
          contentType: res.contentType,
          body: res.body,
        };
      };
    }
    return defaultBrowserTransport;
  }, []);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<OpenResearchAtlasDetail>).detail ?? {};
      setTargetLibraryId(detail.libraryId || UNCATEGORIZED_LIB_ID);
      if (detail.initialQuery) setQuery(detail.initialQuery);
      setOpen(true);
    };
    window.addEventListener(OPEN_RESEARCH_ATLAS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_RESEARCH_ATLAS_EVENT, onOpen);
  }, []);

  const preview = useMemo<ResearchPreviewAtlas | null>(() => {
    if (!session || session.items.length === 0) return null;
    return buildResearchPreviewAtlas(session, {
      layoutMode: 'semantic',
      aiSettings: state.db.prefs.ai,
    });
  }, [session, state.db.prefs.ai]);

  const importedKeys = useMemo(() => collectImportedResearchKeys(state.db), [state.db]);

  const handleSearch = useCallback(
    async (overrideQ?: string, overrideM?: ResearchMode) => {
      const q = (overrideQ ?? query).trim();
      const m = overrideM ?? mode;
      if (!q) return;
      if (overrideQ !== undefined) setQuery(q);
      if (overrideM !== undefined) setMode(m);
      setLoading(true);
      setErrorMsg(null);
      setSelectedId(null);
      try {
        const res = await runResearchSearch({
          query: q,
          mode: m,
          provider,
          limit: 22,
          config,
          transport,
        });
        setSession(res);
        setCheckedIds(new Set());
        setOverviewMd('');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [query, mode, provider, config, transport],
  );

  const handleExpandSeed = useCallback(
    async (item: ResearchItem) => {
      setLoading(true);
      setErrorMsg(null);
      setSelectedId(null);
      try {
        const res = await expandResearchFromItem(item, { limit: 22, config, transport });
        setSession(res);
        setQuery(item.title);
        setCheckedIds(new Set());
        setOverviewMd('');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [config, transport],
  );

  const handleSummarizeItem = useCallback(
    async (item: ResearchItem) => {
      setAiBusyId(item.id);
      try {
        const res = await summarizeResearchItem(item, state.db.prefs.ai);
        setAiNotes((prev) => ({ ...prev, [item.id]: res.summary }));
      } finally {
        setAiBusyId(null);
      }
    },
    [state.db.prefs.ai],
  );

  const handleOverview = useCallback(async () => {
    if (!session || !preview) return;
    setOverviewOpen(true);
    setOverviewBusy(true);
    try {
      const res = await synthesizeResearchOverview(session, preview, state.db.prefs.ai);
      setOverviewMd(res.markdown);
    } finally {
      setOverviewBusy(false);
    }
  }, [session, preview, state.db.prefs.ai]);

  const importItems = useCallback(
    (items: ResearchItem[], libId: string) => {
      if (items.length === 0) return;
      for (const item of items) {
        const draft = researchItemToCardDraft(item, {
          topicQuery: session?.query,
          batchItems: items,
          aiSummary: aiNotes[item.id],
        });
        actions.createCardFromTemplate({
          markdown: draft.markdown,
          icon: draft.icon,
          libraryId: libId,
          properties: draft.properties,
          openEditor: false,
        });
      }
      actions.issueToast(t(`已导入 ${items.length} 篇文献卡片`, `Imported ${items.length} cards`));
    },
    [session?.query, aiNotes, actions, t],
  );

  const handleSaveAsNewLibrary = useCallback(() => {
    if (!session) return;
    const picked =
      checkedIds.size > 0
        ? session.items.filter((i) => checkedIds.has(i.id))
        : session.items;
    if (picked.length === 0) return;
    const newLibId = actions.createLibrary(`📚 ${session.query.trim().slice(0, 22) || '领域文献'}`, false);
    if (!newLibId) return;
    importItems(picked, newLibId);
    if (overviewMd.trim()) {
      actions.createCardFromTemplate({
        markdown: overviewMd,
        icon: '🧭',
        libraryId: newLibId,
        properties: { sourceKind: '领域综述' },
        openEditor: false,
      });
    }
    setOpen(false);
  }, [session, checkedIds, actions, importItems, overviewMd]);

  const selectedItem = selectedId && preview ? (preview.itemById[selectedId] ?? null) : null;

  if (!open) return null;

  const isDark = visualStyle !== 'atlas';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('领域文献探索地图', 'Research Atlas')}
      data-research-atlas-modal="true"
      className={cn(
        'fixed inset-0 z-[85] flex flex-col overflow-hidden',
        isDark ? 'bg-[#050a14] text-slate-100' : 'bg-[#dbe8ef] text-[#17242d]',
      )}
    >
      {/* 顶栏 */}
      <header
        className={cn(
          'z-20 flex flex-col gap-2 border-b px-3 pb-2.5 pt-2.5',
          isDark ? 'border-white/10 bg-[#08101f]/95' : 'border-[#c4d4de] bg-[#f8fbfd]/95',
        )}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t('返回', 'Back')}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/12"
          >
            <Icon name="arrowLeft" className="h-4 w-4" />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSearch();
            }}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 rounded-full border px-3 py-1.5',
              isDark ? 'border-white/14 bg-white/[0.06]' : 'border-[#c4d4de] bg-white',
            )}
          >
            <Icon name="search" className="h-3.5 w-3.5 shrink-0 opacity-60" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('搜领域主题 / DOI / arXiv ID…', 'Topic, DOI, or arXiv ID…')}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:opacity-55"
            />
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="rounded-full bg-sky-500 px-2.5 py-0.5 text-[11.5px] font-medium text-slate-950 disabled:opacity-45"
            >
              {loading ? '…' : t('探索', 'Go')}
            </button>
          </form>
          <button
            type="button"
            onClick={() => setConfigOpen(true)}
            aria-label={t('检索源设置', 'Sources')}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/12"
          >
            <Icon name="settings" className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'academic', zh: '学术文献', en: 'Academic' },
                { id: 'hybrid', zh: '学术+网页', en: 'Hybrid' },
                { id: 'web', zh: '网页', en: 'Web' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMode(m.id)}
                className={cn(
                  'rounded-full px-2.5 py-0.5 font-medium',
                  mode === m.id
                    ? isDark
                      ? 'bg-sky-500/25 text-sky-200'
                      : 'bg-[#174866] text-white'
                    : 'opacity-65',
                )}
              >
                {lang === 'en' ? m.en : m.zh}
              </button>
            ))}
          </div>
          <span className="rounded-full bg-amber-500/18 px-2 py-0.5 text-[10px] text-amber-300">
            {t('临时预览', 'Preview')}
          </span>
        </div>
      </header>

      {/* 画布主区 */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {!preview && !loading ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <Icon name="compass" className="mb-3 h-10 w-10 text-sky-400" />
            <h2 className="text-[16px] font-semibold">
              {t('Connected Papers 风格领域预览', 'Connected Papers Preview Atlas')}
            </h2>
            <p className="mt-1.5 max-w-xs text-[12px] leading-relaxed opacity-75">
              {t(
                '输入主题或论文 ID 自动聚合文献版图；临时预览不污染主库，挑中再一键收入。',
                'Auto-fetch papers into a temporary visual map; import only what you want.',
              )}
            </p>
            {errorMsg ? (
              <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-[11.5px] text-rose-300">
                {errorMsg}
              </div>
            ) : null}
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {SAMPLE_QUERIES.map((s) => (
                <button
                  key={s.query}
                  type="button"
                  onClick={() => void handleSearch(s.query, s.mode)}
                  className="rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 text-[12px]"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {loading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-sky-400/30 border-t-sky-400" />
            <span className="text-[12.5px] opacity-80">{t('正在抓取文献并生成版图…', 'Building preview atlas…')}</span>
          </div>
        ) : null}

        {preview && !loading ? (
          <>
            <div className="pointer-events-none absolute inset-x-3 top-2.5 z-10 flex items-center justify-between gap-2 text-[11px]">
              <div
                className={cn(
                  'pointer-events-auto flex items-center gap-0.5 rounded-full border p-0.5 backdrop-blur-md',
                  isDark ? 'border-white/14 bg-[#081224]/85' : 'border-[#c4d4de] bg-white/88',
                )}
              >
                <button
                  type="button"
                  onClick={() => setColorMode((c) => (c === 'year' ? 'continent' : 'year'))}
                  className="rounded-full px-2.5 py-1 font-medium"
                >
                  {colorMode === 'year' ? t('年份色', 'Year') : t('流派色', 'Cluster')}
                </button>
                <span className="h-3 w-px bg-current opacity-20" />
                <button
                  type="button"
                  onClick={() => setVisualStyle((s) => (s === 'neural' ? 'atlas' : 'neural'))}
                  className="rounded-full px-2.5 py-1 font-medium"
                >
                  {visualStyle === 'neural' ? t('星图', 'Neural') : t('地形', 'Map')}
                </button>
              </div>
              <button
                type="button"
                onClick={() => setListSheetOpen(true)}
                className={cn(
                  'pointer-events-auto rounded-full border px-2.5 py-1 font-medium backdrop-blur-md',
                  isDark ? 'border-white/14 bg-[#081224]/85' : 'border-[#c4d4de] bg-white/88',
                )}
              >
                {t(`列表 ${preview.stats.total}`, `List ${preview.stats.total}`)}
              </button>
            </div>

            <MobileResearchCanvas
              preview={preview}
              visualStyle={visualStyle}
              colorMode={colorMode}
              selectedId={selectedId}
              checkedIds={checkedIds}
              importedKeys={importedKeys}
              onSelect={setSelectedId}
            />

            {/* 底部快捷操作栏 */}
            <div
              className={cn(
                'z-10 flex items-center justify-between gap-2 border-t px-3 py-2 text-[12px]',
                isDark ? 'border-white/10 bg-[#08101f]/95' : 'border-[#c4d4de] bg-[#f8fbfd]/95',
              )}
            >
              <button
                type="button"
                onClick={() => void handleOverview()}
                className="inline-flex h-9 items-center gap-1 rounded-xl border border-sky-400/35 bg-sky-500/15 px-3 text-[12px] font-medium text-sky-300"
              >
                <Icon name="sparkles" className="h-3.5 w-3.5" />
                <span>{t('领域综述', 'Overview')}</span>
              </button>

              <button
                type="button"
                onClick={handleSaveAsNewLibrary}
                className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 text-[12.5px] font-semibold text-slate-950"
              >
                <Icon name="library" className="h-4 w-4" />
                <span>
                  {checkedIds.size > 0
                    ? t(`存已选 (${checkedIds.size}) 为新库`, `Save ${checkedIds.size} as Library`)
                    : t(`整图存为新库 (${preview.stats.total})`, `Save All as Library`)}
                </span>
              </button>
            </div>
          </>
        ) : null}
      </div>

      {/* 选中节点详情 Bottom Sheet */}
      <Sheet
        open={Boolean(selectedItem)}
        onClose={() => setSelectedId(null)}
        title={selectedItem?.title ?? ''}
        maxHeight="78vh"
      >
        {selectedItem ? (
          <div className="space-y-3 p-4 text-[13px] text-ink-800">
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-500">
              <span className="rounded-md bg-paper-deep px-1.5 py-0.5 font-medium text-ink-700">
                {roleLabel(selectedItem.role, lang)}
              </span>
              {selectedItem.year ? <span className="font-mono">{selectedItem.year}</span> : null}
              {selectedItem.citationCount > 0 ? (
                <span className="font-mono text-amber-600">★ {selectedItem.citationCount}</span>
              ) : null}
              {selectedItem.venue ? <span className="truncate">{selectedItem.venue}</span> : null}
            </div>

            {selectedItem.authors.length > 0 ? (
              <p className="text-[12px] text-ink-500">{selectedItem.authors.join(', ')}</p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {selectedItem.kind === 'paper' ? (
                <button
                  type="button"
                  onClick={() => void handleExpandSeed(selectedItem)}
                  className="rounded-xl border border-amber-500/40 bg-amber-500/12 px-3 py-1.5 text-[12px] font-medium text-amber-700"
                >
                  {t('以该论文展开', 'Expand Graph')}
                </button>
              ) : null}
              <button
                type="button"
                disabled={aiBusyId === selectedItem.id}
                onClick={() => void handleSummarizeItem(selectedItem)}
                className="rounded-xl border border-accent-300 bg-accent-50 px-3 py-1.5 text-[12px] font-medium text-accent-700"
              >
                {aiBusyId === selectedItem.id ? t('速读中…', 'Reading…') : t('AI 中文速读', 'AI TL;DR')}
              </button>
              <button
                type="button"
                onClick={() => {
                  importItems([selectedItem], targetLibraryId);
                  setSelectedId(null);
                }}
                className="rounded-xl bg-accent-600 px-3 py-1.5 text-[12px] font-medium text-white"
              >
                {t('收入当前库', 'Save Card')}
              </button>
            </div>

            <div className="flex flex-wrap gap-3 text-[12px]">
              {selectedItem.url ? (
                <a href={selectedItem.url} target="_blank" rel="noreferrer" className="text-accent-600 underline">
                  {t('打开原文', 'Open Source')}
                </a>
              ) : null}
              {selectedItem.pdfUrl ? (
                <a href={selectedItem.pdfUrl} target="_blank" rel="noreferrer" className="text-jade-600 underline">
                  {t('开放 PDF', 'Open PDF')}
                </a>
              ) : null}
            </div>

            {aiNotes[selectedItem.id] ? (
              <div className="rounded-xl border border-accent-200 bg-accent-50/70 p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap text-ink-800">
                {aiNotes[selectedItem.id]}
              </div>
            ) : null}

            <p className="text-[12.5px] leading-relaxed text-ink-600">
              {selectedItem.abstract || t('暂无摘要', 'No abstract available')}
            </p>
          </div>
        ) : null}
      </Sheet>

      {/* 文献列表勾选 Sheet */}
      <Sheet
        open={listSheetOpen}
        onClose={() => setListSheetOpen(false)}
        title={t('全部候选文献（勾选按需导入）', 'Candidate Items')}
        maxHeight="76vh"
      >
        <div className="divide-y divide-line-soft p-2">
          {(session?.items ?? []).map((item) => {
            const checked = checkedIds.has(item.id);
            return (
              <div
                key={item.id}
                onClick={() => {
                  setListSheetOpen(false);
                  setSelectedId(item.id);
                }}
                className="flex items-start gap-2.5 p-2.5"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() =>
                    setCheckedIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    })
                  }
                  className="mt-1 accent-accent-600"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-ink-900">{item.title}</div>
                  <div className="mt-0.5 text-[11px] text-ink-500">
                    {[item.year, item.citationCount > 0 ? `★ ${item.citationCount}` : null, item.venue]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Sheet>

      {/* 检索源配置 Sheet */}
      <Sheet
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        title={t('检索源与本机 API 配置', 'Search Sources (Local Only)')}
        maxHeight="78vh"
      >
        <div className="space-y-3 p-4 text-[13px] text-ink-800">
          <p className="text-[11.5px] text-ink-500">
            {t(
              'OpenAlex 与 arXiv 免费免 Key 开箱可用；以下 API Key 严格仅存本机，不参与云同步。',
              'OpenAlex & arXiv work free without keys. Optional API keys stay device-local only.',
            )}
          </p>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium">{t('指定引擎', 'Provider')}</span>
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as ResearchProviderId)}
              className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-[13px]"
            >
              <option value="auto">{t('自动多源聚合', 'Auto Multi-Source')}</option>
              <option value="openalex">OpenAlex</option>
              <option value="arxiv">arXiv</option>
              <option value="semantic_scholar">Semantic Scholar</option>
              <option value="wikipedia">Wikipedia</option>
              <option value="duckduckgo">DuckDuckGo</option>
              <option value="tavily">Tavily</option>
              <option value="bocha">博查 Bocha</option>
              <option value="brave">Brave Search</option>
              <option value="serper">Serper</option>
              <option value="searxng">SearXNG</option>
            </select>
          </label>
          {(
            [
              { key: 'tavilyApiKey', label: 'Tavily API Key' },
              { key: 'bochaApiKey', label: '博查 API Key' },
              { key: 'braveApiKey', label: 'Brave API Key' },
              { key: 'serperApiKey', label: 'Serper API Key' },
              { key: 'semanticScholarApiKey', label: 'Semantic Scholar Key' },
              { key: 'searxngBaseUrl', label: 'SearXNG URL' },
            ] as const
          ).map((f) => (
            <label key={f.key} className="block space-y-1">
              <span className="text-[12px] text-ink-600">{f.label}</span>
              <input
                type={f.key === 'searxngBaseUrl' ? 'url' : 'password'}
                value={config[f.key] ?? ''}
                onChange={(e) => {
                  const next = { ...config, [f.key]: e.target.value };
                  setConfig(next);
                  saveResearchConfig(next);
                }}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-[13px]"
              />
            </label>
          ))}
        </div>
      </Sheet>

      {/* 领域全景综述 Sheet */}
      <Sheet
        open={overviewOpen}
        onClose={() => setOverviewOpen(false)}
        title={t('领域全景综述', 'Domain Overview')}
        maxHeight="80vh"
      >
        <div className="space-y-3 p-4 text-[13px] text-ink-800">
          <div className="max-h-[54vh] overflow-y-auto whitespace-pre-wrap leading-relaxed">
            {overviewBusy ? t('正在生成领域综述…', 'Synthesizing overview…') : overviewMd}
          </div>
          <button
            type="button"
            disabled={overviewBusy || !overviewMd.trim()}
            onClick={() => {
              actions.createCardFromTemplate({
                markdown: overviewMd,
                icon: '🧭',
                libraryId: targetLibraryId,
                properties: { sourceKind: '领域综述' },
                openEditor: false,
              });
              actions.issueToast(t('已保存综述卡片', 'Saved overview card'));
              setOverviewOpen(false);
            }}
            className="w-full rounded-xl bg-accent-600 py-2.5 text-[13px] font-semibold text-white disabled:opacity-45"
          >
            {t('保存综述为卡片', 'Save Overview Card')}
          </button>
        </div>
      </Sheet>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 移动触控版 Canvas2D 临时预览地图（支持单指平移、双指捏合缩放与轻点选中）
// ---------------------------------------------------------------------------

function MobileResearchCanvas({
  preview,
  visualStyle,
  colorMode,
  selectedId,
  checkedIds,
  importedKeys,
  onSelect,
}: {
  preview: ResearchPreviewAtlas;
  visualStyle: AtlasVisualStyle;
  colorMode: ResearchColorMode;
  selectedId: string | null;
  checkedIds: ReadonlySet<string>;
  importedKeys: ReadonlySet<string>;
  onSelect: (id: string | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraRef = useRef({ x: 0, y: 0, zoom: 0.6 });
  const touchRef = useRef<{
    mode: 'none' | 'pan' | 'pinch';
    sx: number;
    sy: number;
    cx: number;
    cy: number;
    startDist: number;
    startZoom: number;
    moved: boolean;
  }>({
    mode: 'none',
    sx: 0,
    sy: 0,
    cx: 0,
    cy: 0,
    startDist: 1,
    startZoom: 0.6,
    moved: false,
  });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    const w = canvas?.clientWidth || 380;
    const h = canvas?.clientHeight || 540;
    const wb = preview.atlas.worldBounds;
    const spanX = Math.max(220, wb.maxX - wb.minX + 160);
    const spanY = Math.max(220, wb.maxY - wb.minY + 160);
    cameraRef.current = {
      x: (wb.minX + wb.maxX) / 2,
      y: (wb.minY + wb.maxY) / 2,
      zoom: Math.max(0.24, Math.min(1.4, Math.min(w / spanX, h / spanY) * 0.85)),
    };
    setTick((v) => v + 1);
  }, [preview]);

  const hitTest = useCallback(
    (clientX: number, clientY: number): AtlasNode | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const { x: cx, y: cy, zoom } = cameraRef.current;
      const wx = (clientX - rect.left - rect.width / 2) / zoom + cx;
      const wy = (clientY - rect.top - rect.height / 2) / zoom + cy;
      let best: AtlasNode | null = null;
      let bestDist = Infinity;
      for (const node of preview.atlas.nodes) {
        const hitR = Math.max(22 / zoom, node.radius + 10);
        const dist = Math.hypot(node.x - wx, node.y - wy);
        if (dist <= hitR && dist < bestDist) {
          bestDist = dist;
          best = node;
        }
      }
      return best;
    },
    [preview],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 380;
    const height = canvas.clientHeight || 540;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    const isDark = visualStyle !== 'atlas';
    ctx.fillStyle = isDark ? '#060d1b' : '#d8e7f0';
    ctx.fillRect(0, 0, width, height);

    const { x: cx, y: cy, zoom } = cameraRef.current;
    const toScreen = (wx: number, wy: number): [number, number] => [
      (wx - cx) * zoom + width / 2,
      (wy - cy) * zoom + height / 2,
    ];

    for (const cont of preview.atlas.continents) {
      const accent = CONTINENT_COLORS[cont.colorIndex % CONTINENT_COLORS.length];
      for (const poly of cont.contours) {
        if (poly.level !== 0 || poly.points.length < 3) continue;
        ctx.beginPath();
        poly.points.forEach(([px, py], idx) => {
          const [sx, sy] = toScreen(px, py);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        ctx.fillStyle = isDark ? `${accent}18` : `${accent}26`;
        ctx.fill();
        ctx.strokeStyle = isDark ? `${accent}48` : `${accent}78`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      const [lx, ly] = toScreen(cont.cx, cont.bounds.minY - 18);
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = isDark ? `${accent}dd` : '#17374b';
      ctx.fillText(cont.label, lx, ly);
    }

    const nodeMap = new Map(preview.atlas.nodes.map((n) => [n.id, n]));
    for (const edge of preview.atlas.edges) {
      const a = nodeMap.get(edge.source);
      const b = nodeMap.get(edge.target);
      if (!a || !b) continue;
      const [ax, ay] = toScreen(a.x, a.y);
      const [bx, by] = toScreen(b.x, b.y);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineWidth = edge.kind === 'link' ? 1.2 : 0.7;
      ctx.strokeStyle =
        edge.kind === 'link'
          ? isDark
            ? 'rgba(56,189,248,0.42)'
            : 'rgba(14,116,144,0.38)'
          : isDark
            ? 'rgba(148,179,224,0.16)'
            : 'rgba(71,85,105,0.18)';
      ctx.stroke();
    }

    for (const node of preview.atlas.nodes) {
      const item = preview.itemById[node.id];
      const [sx, sy] = toScreen(node.x, node.y);
      const r = Math.max(5.5, node.radius * Math.pow(zoom, 0.55));
      const isSelected = node.id === selectedId;
      const isChecked = checkedIds.has(node.id);
      const isSaved = item ? isResearchItemImported(item, importedKeys) : false;

      let fill = '#38bdf8';
      if (colorMode === 'year') fill = yearRampColor(node.recencyNorm, isDark);
      else if (colorMode === 'continent') fill = CONTINENT_COLORS[node.colorIndex % CONTINENT_COLORS.length];
      else fill = item?.kind === 'web' ? '#a78bfa' : '#38bdf8';

      if (item?.isSeed || isSelected) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 5, 0, Math.PI * 2);
        ctx.strokeStyle = item?.isSeed ? '#fbbf24' : '#7dd3fc';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = isChecked || isSaved ? 2.2 : 1;
      ctx.strokeStyle = isChecked || isSaved ? '#34d399' : isDark ? 'rgba(255,255,255,0.6)' : 'rgba(15,23,42,0.45)';
      ctx.stroke();

      if (node.isLandmark || item?.isSeed || isSelected || zoom >= 1.1) {
        const shortTitle = node.title.length > 20 ? `${node.title.slice(0, 19)}…` : node.title;
        ctx.font = '500 10.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = isDark ? 'rgba(241,245,249,0.9)' : 'rgba(15,23,42,0.88)';
        ctx.fillText(shortTitle, sx, sy + r + 4);
      }
    }

    ctx.restore();
  }, [preview, visualStyle, colorMode, selectedId, checkedIds, importedKeys, tick]);

  return (
    <canvas
      ref={canvasRef}
      className="h-full w-full flex-1 touch-none"
      onTouchStart={(e) => {
        if (e.touches.length === 1) {
          const t0 = e.touches[0];
          touchRef.current = {
            mode: 'pan',
            sx: t0.clientX,
            sy: t0.clientY,
            cx: cameraRef.current.x,
            cy: cameraRef.current.y,
            startDist: 1,
            startZoom: cameraRef.current.zoom,
            moved: false,
          };
        } else if (e.touches.length === 2) {
          const [t0, t1] = [e.touches[0], e.touches[1]];
          touchRef.current = {
            mode: 'pinch',
            sx: (t0.clientX + t1.clientX) / 2,
            sy: (t0.clientY + t1.clientY) / 2,
            cx: cameraRef.current.x,
            cy: cameraRef.current.y,
            startDist: Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)),
            startZoom: cameraRef.current.zoom,
            moved: true,
          };
        }
      }}
      onTouchMove={(e) => {
        if (touchRef.current.mode === 'pan' && e.touches.length === 1) {
          const t0 = e.touches[0];
          const dx = t0.clientX - touchRef.current.sx;
          const dy = t0.clientY - touchRef.current.sy;
          if (Math.hypot(dx, dy) > 6) touchRef.current.moved = true;
          cameraRef.current.x = touchRef.current.cx - dx / cameraRef.current.zoom;
          cameraRef.current.y = touchRef.current.cy - dy / cameraRef.current.zoom;
          setTick((v) => v + 1);
        } else if (touchRef.current.mode === 'pinch' && e.touches.length === 2) {
          const [t0, t1] = [e.touches[0], e.touches[1]];
          const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
          cameraRef.current.zoom = Math.max(
            0.2,
            Math.min(3.5, touchRef.current.startZoom * (dist / touchRef.current.startDist)),
          );
          setTick((v) => v + 1);
        }
      }}
      onTouchEnd={(e) => {
        if (touchRef.current.mode === 'pan' && !touchRef.current.moved && e.changedTouches.length === 1) {
          const t0 = e.changedTouches[0];
          const hit = hitTest(t0.clientX, t0.clientY);
          onSelect(hit?.id ?? null);
        }
        touchRef.current.mode = 'none';
      }}
      onClick={(e) => {
        const hit = hitTest(e.clientX, e.clientY);
        onSelect(hit?.id ?? null);
      }}
    />
  );
}
