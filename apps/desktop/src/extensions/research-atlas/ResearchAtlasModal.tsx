/**
 * 领域文献探索扩展（Research Atlas · Connected Papers × Knowledge Atlas 临时预览工作台）。
 *
 * 完全独立的懒加载扩展模块：
 * - 通过 `OPEN_RESEARCH_ATLAS_EVENT` 呼出，未开启 `research_atlas` 模块时不挂载、零占用；
 * - 默认采用「临时预览」模式，聚合 OpenAlex / arXiv / Semantic Scholar 与通用网页结果，
 *   直接由 `@lumir/core/lib/researchAtlas` 生成 Connected Papers 风格知识地图，绝不污染主库；
 * - 支持按发表年份/聚落/来源着色、按被引规模展示地标、种子论文展开（Prior + Derivative）、
 *   AI 中文速读与领域综述，并可勾选单篇/批量导入当前库或整图保存为新主库。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { OPEN_RESEARCH_ATLAS_EVENT, type OpenResearchAtlasDetail } from '@/app/events';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { webResearchHttpRequest } from '@/data/tauriHttp';
import { isTauriRuntime } from '@lumir/core/lib/platform';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import type { AtlasVisualStyle, AtlasNode } from '@lumir/core/extensions/knowledge-atlas/knowledgeAtlas';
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

type ResearchColorMode = 'year' | 'continent' | 'kind';

const SAMPLE_QUERIES = [
  { label: 'Retrieval-Augmented Generation', query: 'Retrieval-Augmented Generation', mode: 'academic' as ResearchMode },
  { label: 'Attention Is All You Need (种子展开)', query: '1706.03762', mode: 'academic' as ResearchMode },
  { label: 'Local-First Software', query: 'Local-First Software CRDT sync', mode: 'hybrid' as ResearchMode },
  { label: 'Agentic Workflow & LLM Memory', query: 'LLM Agent Memory Planning', mode: 'academic' as ResearchMode },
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

function roleMeta(role: ResearchItem['role'], lang: 'zh' | 'en'): { label: string; cls: string } {
  switch (role) {
    case 'seed':
      return { label: lang === 'en' ? 'Seed Paper' : '种子文献', cls: 'bg-amber-500/20 text-amber-300 border-amber-400/40' };
    case 'prior':
      return { label: lang === 'en' ? 'Prior Work' : '奠基前作', cls: 'bg-sky-500/18 text-sky-300 border-sky-400/35' };
    case 'derivative':
      return { label: lang === 'en' ? 'Derivative' : '衍生新作', cls: 'bg-emerald-500/18 text-emerald-300 border-emerald-400/35' };
    case 'web':
      return { label: lang === 'en' ? 'Web Source' : '网页资料', cls: 'bg-violet-500/18 text-violet-300 border-violet-400/35' };
    default:
      return { label: lang === 'en' ? 'Related' : '相关文献', cls: 'bg-slate-500/18 text-slate-300 border-slate-400/30' };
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
  const [limit, setLimit] = useState<number>(24);
  const [config, setConfig] = useState<ResearchProviderConfig>(() => loadResearchConfig());
  const [configOpen, setConfigOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [session, setSession] = useState<ResearchSession | null>(null);

  const [visualStyle, setVisualStyle] = useState<AtlasVisualStyle>('neural');
  const [colorMode, setColorMode] = useState<ResearchColorMode>('year');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [listOpen, setListOpen] = useState(true);
  const [sortBy, setSortBy] = useState<'citations' | 'year' | 'continent'>('citations');
  const [filterText, setFilterText] = useState('');

  // 临时会话内 AI 摘要缓存与领域综述抽屉
  const [aiNotes, setAiNotes] = useState<Record<string, string>>({});
  const [aiNoteBusyId, setAiNoteBusyId] = useState<string | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overviewMd, setOverviewMd] = useState('');
  const [overviewBusy, setOverviewBusy] = useState(false);

  const transport = useMemo<ResearchHttpTransport>(() => {
    if (isTauriRuntime()) {
      return (req) => webResearchHttpRequest(req);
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

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (configOpen) {
          setConfigOpen(false);
        } else if (overviewOpen) {
          setOverviewOpen(false);
        } else if (selectedId) {
          setSelectedId(null);
        } else {
          setOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, configOpen, overviewOpen, selectedId]);

  const preview = useMemo<ResearchPreviewAtlas | null>(() => {
    if (!session || session.items.length === 0) return null;
    return buildResearchPreviewAtlas(session, {
      layoutMode: 'semantic',
      aiSettings: state.db.prefs.ai,
    });
  }, [session, state.db.prefs.ai]);

  const importedKeys = useMemo(() => collectImportedResearchKeys(state.db), [state.db]);

  const handleRunSearch = useCallback(
    async (overrideQuery?: string, overrideMode?: ResearchMode) => {
      const q = (overrideQuery ?? query).trim();
      const m = overrideMode ?? mode;
      if (!q) return;
      if (overrideQuery !== undefined) setQuery(q);
      if (overrideMode !== undefined) setMode(m);
      setLoading(true);
      setLoadingLabel(t('正在抓取文献与引用网络…', 'Fetching papers & citation network…'));
      setErrorMsg(null);
      setSelectedId(null);
      setOverviewOpen(false);
      setOverviewMd('');
      try {
        const res = await runResearchSearch({
          query: q,
          mode: m,
          provider,
          limit,
          config,
          transport,
        });
        setSession(res);
        setCheckedIds(new Set());
        if (res.seedItemId) {
          setSelectedId(res.seedItemId);
        } else if (res.items.length > 0) {
          const top = [...res.items].sort((a, b) => b.citationCount - a.citationCount)[0];
          setSelectedId(top.id);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setLoadingLabel('');
      }
    },
    [query, mode, provider, limit, config, transport, t],
  );

  const handleExpandSeed = useCallback(
    async (item: ResearchItem) => {
      setLoading(true);
      setLoadingLabel(t(`正在围绕《${item.title.slice(0, 28)}》展开引用网络…`, `Expanding citation graph around "${item.title.slice(0, 28)}"…`));
      setErrorMsg(null);
      try {
        const res = await expandResearchFromItem(item, { limit, config, transport });
        setSession(res);
        setQuery(item.title);
        setCheckedIds(new Set());
        setSelectedId(res.seedItemId ?? res.items[0]?.id ?? null);
        setOverviewOpen(false);
        setOverviewMd('');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setLoadingLabel('');
      }
    },
    [limit, config, transport, t],
  );

  const handleAiSummarizeItem = useCallback(
    async (item: ResearchItem) => {
      setAiNoteBusyId(item.id);
      try {
        const res = await summarizeResearchItem(item, state.db.prefs.ai);
        setAiNotes((prev) => ({ ...prev, [item.id]: res.summary }));
        if (res.warning) {
          actions.issueToast(t(`远程 AI 暂不可用，已生成本地摘要（${res.warning}）`, `Local summary used (${res.warning})`));
        }
      } finally {
        setAiNoteBusyId(null);
      }
    },
    [state.db.prefs.ai, actions, t],
  );

  const handleGenerateOverview = useCallback(async () => {
    if (!session || !preview) return;
    setOverviewOpen(true);
    setOverviewBusy(true);
    try {
      const res = await synthesizeResearchOverview(session, preview, state.db.prefs.ai);
      setOverviewMd(res.markdown);
      if (res.warning) {
        actions.issueToast(t(`远程 AI 暂不可用，已生成离线版图综述`, `Generated offline atlas overview`));
      }
    } finally {
      setOverviewBusy(false);
    }
  }, [session, preview, state.db.prefs.ai, actions, t]);

  const importItemsToLibrary = useCallback(
    (itemsToImport: ResearchItem[], libId: string, openLast = false) => {
      if (itemsToImport.length === 0) return;
      let count = 0;
      itemsToImport.forEach((item, idx) => {
        const draft = researchItemToCardDraft(item, {
          topicQuery: session?.query,
          batchItems: itemsToImport,
          aiSummary: aiNotes[item.id],
        });
        actions.createCardFromTemplate({
          markdown: draft.markdown,
          icon: draft.icon,
          libraryId: libId,
          properties: draft.properties,
          openEditor: openLast && idx === itemsToImport.length - 1,
        });
        count += 1;
      });
      actions.issueToast(
        t(`已导入 ${count} 篇文献卡片（自动保留引用双链）`, `Imported ${count} cards with citation links`),
      );
    },
    [session?.query, aiNotes, actions, t],
  );

  const handleSaveAsNewLibrary = useCallback(() => {
    if (!session || !preview) return;
    const picked =
      checkedIds.size > 0
        ? session.items.filter((i) => checkedIds.has(i.id))
        : session.items;
    if (picked.length === 0) return;
    const rawTitle = session.query.trim().slice(0, 26) || '领域文献';
    const newLibId = actions.createLibrary(`📚 ${rawTitle}`, false);
    if (!newLibId) {
      actions.issueToast(t('创建主库失败', 'Failed to create library'));
      return;
    }
    importItemsToLibrary(picked, newLibId, false);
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
    if (state.db.prefs.enableKnowledgeAtlas === true) {
      actions.openKnowledgeAtlas(newLibId);
    }
  }, [session, preview, checkedIds, actions, importItemsToLibrary, overviewMd, state.db.prefs.enableKnowledgeAtlas, t]);

  const toggleChecked = useCallback((id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectedItem = selectedId && preview ? (preview.itemById[selectedId] ?? null) : null;
  const selectedNode = useMemo(
    () => (selectedId && preview ? (preview.atlas.nodes.find((n) => n.id === selectedId) ?? null) : null),
    [selectedId, preview],
  );

  const selectedNeighbors = useMemo(() => {
    if (!selectedId || !preview) return [];
    const out: Array<{ item: ResearchItem; kind: string }> = [];
    const seen = new Set<string>();
    for (const e of preview.atlas.edges) {
      const otherId = e.source === selectedId ? e.target : e.target === selectedId ? e.source : null;
      if (!otherId || seen.has(otherId)) continue;
      const item = preview.itemById[otherId];
      if (!item) continue;
      seen.add(otherId);
      out.push({ item, kind: e.label || (e.kind === 'link' ? t('引用', 'Citation') : t('相似', 'Related')) });
    }
    return out.slice(0, 10);
  }, [selectedId, preview, t]);

  const sortedItems = useMemo(() => {
    if (!session || !preview) return [];
    const q = filterText.trim().toLowerCase();
    const list = session.items.filter(
      (i) =>
        !q ||
        i.title.toLowerCase().includes(q) ||
        i.authors.some((a) => a.toLowerCase().includes(q)) ||
        i.concepts.some((c) => c.toLowerCase().includes(q)),
    );
    const contOrder = new Map<string, number>();
    preview.atlas.continents.forEach((c, idx) => {
      for (const cid of c.cardIds) contOrder.set(cid, idx);
    });
    return [...list].sort((a, b) => {
      if (a.isSeed && !b.isSeed) return -1;
      if (!a.isSeed && b.isSeed) return 1;
      if (sortBy === 'year') return (b.year ?? 0) - (a.year ?? 0) || b.citationCount - a.citationCount;
      if (sortBy === 'continent') return (contOrder.get(a.id) ?? 99) - (contOrder.get(b.id) ?? 99) || b.citationCount - a.citationCount;
      return b.citationCount - a.citationCount || (b.year ?? 0) - (a.year ?? 0);
    });
  }, [session, preview, filterText, sortBy]);

  if (!open) return null;

  const isDark = visualStyle !== 'atlas';
  const libraries = state.db.libraries;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('领域文献探索地图', 'Research Atlas Explorer')}
      data-research-atlas-modal="true"
      className={cn(
        'fixed inset-0 z-[85] flex flex-col overflow-hidden',
        isDark ? 'bg-[#050a14] text-slate-100' : 'bg-[#dbe8ef] text-[#17242d]',
      )}
    >
      {/* 顶部控制条：搜索栏 + 模式 + 来源配置 + 关闭 */}
      <header
        className={cn(
          'z-20 flex flex-wrap items-center gap-2 border-b px-3.5 py-2.5',
          isDark ? 'border-white/10 bg-[#08101f]/95' : 'border-[#c3d3dd] bg-[#f8fbfd]/95',
        )}
      >
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'grid h-7 w-7 place-items-center rounded-lg border',
              isDark
                ? 'border-sky-400/30 bg-sky-500/15 text-sky-300'
                : 'border-[#bdd2df] bg-[#e9f3f8] text-[#155074]',
            )}
          >
            <Icon name="compass" className="h-4 w-4" />
          </span>
          <div className="hidden sm:block">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-semibold tracking-tight">
                {t('领域文献地图', 'Research Atlas')}
              </span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                  isDark ? 'bg-amber-500/18 text-amber-300' : 'bg-amber-500/15 text-amber-800',
                )}
              >
                {t('临时预览', 'Preview')}
              </span>
            </div>
          </div>
        </div>

        {/* 主搜索输入 */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRunSearch();
          }}
          className={cn(
            'flex min-w-[220px] flex-1 items-center gap-1.5 rounded-xl border px-2.5 py-1',
            isDark ? 'border-white/14 bg-white/[0.05]' : 'border-[#c3d3dd] bg-white',
          )}
        >
          <Icon name="search" className="h-3.5 w-3.5 shrink-0 opacity-60" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(
              '输入研究领域、论文标题，或 DOI / arXiv ID（自动展开引用网络）…',
              'Topic, paper title, DOI, or arXiv ID (auto seed-graph)…',
            )}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:opacity-55"
          />
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className={cn(
              'press inline-flex h-6 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors disabled:opacity-45',
              isDark ? 'bg-sky-500 text-slate-950 hover:bg-sky-400' : 'bg-[#174866] text-white hover:bg-[#1d5a80]',
            )}
          >
            {loading ? t('抓取中…', 'Fetching…') : t('探索成图', 'Explore')}
          </button>
        </form>

        {/* 检索模式切换 */}
        <div
          className={cn(
            'flex items-center rounded-lg border p-0.5 text-[11px]',
            isDark ? 'border-white/12 bg-white/[0.04]' : 'border-[#c8d7e0] bg-[#eef4f7]',
          )}
        >
          {(
            [
              { id: 'academic', zh: '学术文献', en: 'Academic' },
              { id: 'hybrid', zh: '学术+网页', en: 'Hybrid' },
              { id: 'web', zh: '通用网页', en: 'Web' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={cn(
                'rounded-md px-2 py-1 font-medium transition-colors',
                mode === m.id
                  ? isDark
                    ? 'bg-sky-500/25 text-sky-200'
                    : 'bg-white text-[#154866] shadow-2xs'
                  : 'opacity-70 hover:opacity-100',
              )}
            >
              {lang === 'en' ? m.en : m.zh}
            </button>
          ))}
        </div>

        {/* 数量与源配置 */}
        <select
          aria-label={t('抓取规模', 'Fetch limit')}
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          className={cn(
            'h-7 rounded-lg border px-2 text-[11.5px] outline-none',
            isDark ? 'border-white/12 bg-[#0d172a] text-slate-200' : 'border-[#c8d7e0] bg-white text-[#1c2a33]',
          )}
        >
          <option value={15}>{t('15 篇', '15 items')}</option>
          <option value={24}>{t('24 篇', '24 items')}</option>
          <option value={36}>{t('36 篇', '36 items')}</option>
        </select>

        <button
          type="button"
          onClick={() => setConfigOpen((v) => !v)}
          title={t('配置搜索提供方与 API Key（仅存本机）', 'Search providers & local API keys')}
          className={cn(
            'press inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] transition-colors',
            configOpen
              ? isDark
                ? 'border-sky-400/40 bg-sky-500/20 text-sky-200'
                : 'border-[#174866] bg-[#174866] text-white'
              : isDark
                ? 'border-white/12 bg-white/[0.04] hover:bg-white/10'
                : 'border-[#c8d7e0] bg-white hover:bg-[#eef4f7]',
          )}
        >
          <Icon name="settings" className="h-3.5 w-3.5" />
          <span className="hidden md:inline">{t('检索源', 'Sources')}</span>
        </button>

        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={t('关闭文献探索', 'Close Research Atlas')}
          className={cn(
            'press grid h-7 w-7 place-items-center rounded-lg border transition-colors',
            isDark ? 'border-white/12 hover:bg-white/10' : 'border-[#c8d7e0] hover:bg-black/5',
          )}
        >
          <Icon name="close" className="h-4 w-4" />
        </button>
      </header>

      {/* 可选：检索源与本地 API 配置浮层 */}
      {configOpen ? (
        <div
          className={cn(
            'z-30 border-b px-4 py-3 text-[12px]',
            isDark ? 'border-white/10 bg-[#0b1526]' : 'border-[#c6d6e0] bg-[#f4f8fb]',
          )}
        >
          <div className="mx-auto max-w-5xl space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium">
                {t('搜索源与可选 API Key（严格仅存本机 localStorage，绝不上传同步）', 'Providers & Optional API Keys (device-local only, never synced)')}
              </div>
              <div className="flex items-center gap-2">
                <label className="text-[11px] opacity-75">{t('指定引擎：', 'Provider:')}</label>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as ResearchProviderId)}
                  className={cn(
                    'h-7 rounded-lg border px-2 text-[11.5px]',
                    isDark ? 'border-white/15 bg-[#07101f]' : 'border-[#c6d6e0] bg-white',
                  )}
                >
                  <option value="auto">{t('自动多源聚合（推荐）', 'Auto Multi-Source (Recommended)')}</option>
                  <option value="openalex">OpenAlex（免 Key 学术）</option>
                  <option value="arxiv">arXiv（免 Key 预印本）</option>
                  <option value="semantic_scholar">Semantic Scholar</option>
                  <option value="wikipedia">Wikipedia（免 Key 百科）</option>
                  <option value="duckduckgo">DuckDuckGo（免 Key 网页）</option>
                  <option value="tavily">Tavily API</option>
                  <option value="bocha">博查 Bocha API</option>
                  <option value="brave">Brave Search API</option>
                  <option value="serper">Serper (Google) API</option>
                  <option value="searxng">自建 SearXNG</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {(
                [
                  { key: 'semanticScholarApiKey', label: 'Semantic Scholar Key', placeholder: '可选提速 Key' },
                  { key: 'tavilyApiKey', label: 'Tavily API Key', placeholder: 'tvly-...' },
                  { key: 'bochaApiKey', label: '博查 API Key', placeholder: 'sk-...' },
                  { key: 'braveApiKey', label: 'Brave API Key', placeholder: 'BSA...' },
                  { key: 'serperApiKey', label: 'Serper API Key', placeholder: 'Google Serper Key' },
                  { key: 'searxngBaseUrl', label: 'SearXNG 地址', placeholder: 'https://searx.example.com' },
                ] as const
              ).map((field) => (
                <label key={field.key} className="block space-y-1">
                  <span className="block text-[10.5px] opacity-70">{field.label}</span>
                  <input
                    type={field.key === 'searxngBaseUrl' ? 'url' : 'password'}
                    value={config[field.key] ?? ''}
                    onChange={(e) => {
                      const next = { ...config, [field.key]: e.target.value };
                      setConfig(next);
                      saveResearchConfig(next);
                    }}
                    placeholder={field.placeholder}
                    className={cn(
                      'w-full rounded-lg border px-2 py-1 text-[11.5px] outline-none',
                      isDark ? 'border-white/14 bg-white/[0.04]' : 'border-[#c6d6e0] bg-white',
                    )}
                  />
                </label>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* 主工作区：左侧可选清单 + 中央交互式知识地图 + 右侧文献检视器 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧可折叠文献榜单 */}
        {preview && listOpen ? (
          <aside
            className={cn(
              'z-10 flex w-[280px] shrink-0 flex-col border-r',
              isDark ? 'border-white/10 bg-[#070e1c]/92' : 'border-[#c4d4de] bg-[#f7fafc]/94',
            )}
          >
            <div className={cn('flex items-center gap-1.5 border-b px-2.5 py-2', isDark ? 'border-white/10' : 'border-[#d6e2ea]')}>
              <input
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={t('筛选当前结果…', 'Filter results…')}
                className={cn(
                  'min-w-0 flex-1 rounded-lg border px-2 py-1 text-[11.5px] outline-none',
                  isDark ? 'border-white/12 bg-white/[0.04]' : 'border-[#cad8e1] bg-white',
                )}
              />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'citations' | 'year' | 'continent')}
                className={cn(
                  'h-7 rounded-lg border px-1.5 text-[11px]',
                  isDark ? 'border-white/12 bg-[#0b1528]' : 'border-[#cad8e1] bg-white',
                )}
              >
                <option value="citations">{t('按被引', 'Citations')}</option>
                <option value="year">{t('按年份', 'Year')}</option>
                <option value="continent">{t('按聚落', 'Cluster')}</option>
              </select>
            </div>

            <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
              {sortedItems.map((item) => {
                const active = selectedId === item.id;
                const checked = checkedIds.has(item.id);
                const alreadyInDb = isResearchItemImported(item, importedKeys);
                const rm = roleMeta(item.role, lang);
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    onMouseEnter={() => setHoveredId(item.id)}
                    onMouseLeave={() => setHoveredId((prev) => (prev === item.id ? null : prev))}
                    className={cn(
                      'group flex cursor-pointer items-start gap-2 rounded-xl border p-2 text-left transition-colors',
                      active
                        ? isDark
                          ? 'border-sky-400/50 bg-sky-500/14'
                          : 'border-[#174866]/50 bg-[#e6f1f8]'
                        : isDark
                          ? 'border-transparent hover:bg-white/[0.05]'
                          : 'border-transparent hover:bg-black/[0.035]',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleChecked(item.id)}
                      aria-label={t(`选择 ${item.title}`, `Select ${item.title}`)}
                      className="mt-1 accent-sky-500"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-2 text-[12px] font-medium leading-snug">{item.title}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] opacity-75">
                        {item.year ? <span className="font-mono">{item.year}</span> : null}
                        {item.citationCount > 0 ? (
                          <span className="font-mono">★ {item.citationCount}</span>
                        ) : null}
                        {item.role === 'seed' || item.role === 'prior' || item.role === 'derivative' ? (
                          <span className={cn('rounded border px-1 py-0 text-[9.5px]', rm.cls)}>{rm.label}</span>
                        ) : null}
                        {alreadyInDb ? (
                          <span className="rounded bg-emerald-500/20 px-1 text-[9.5px] text-emerald-400">
                            {t('已在库', 'Saved')}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>
        ) : null}

        {/* 中央画布区域 */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {!preview && !loading ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <div
                className={cn(
                  'mb-4 grid h-14 w-14 place-items-center rounded-2xl border',
                  isDark ? 'border-sky-400/30 bg-sky-500/12 text-sky-300' : 'border-[#b9cfdd] bg-white/80 text-[#155074]',
                )}
              >
                <Icon name="compass" className="h-7 w-7" />
              </div>
              <h2 className="text-[17px] font-semibold">
                {t('像 Connected Papers 一样，一眼看懂整个领域版图', 'Map Any Research Field Like Connected Papers')}
              </h2>
              <p className="mt-2 max-w-lg text-[12.5px] leading-relaxed opacity-75">
                {t(
                  '输入主题关键词或单篇论文 DOI / arXiv ID，自动聚合 OpenAlex · arXiv 学术文献与网页资料。所有结果先在临时地图中预览，不污染你的知识库，挑中再一键入库。',
                  'Enter a topic, DOI, or arXiv ID to auto-fetch papers and web sources into a temporary interactive Knowledge Atlas without polluting your vault.',
                )}
              </p>

              {errorMsg ? (
                <div className="mt-4 max-w-lg rounded-xl border border-rose-500/35 bg-rose-500/12 px-3.5 py-2 text-[12px] text-rose-300">
                  {errorMsg}
                </div>
              ) : null}

              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {SAMPLE_QUERIES.map((s) => (
                  <button
                    key={s.query}
                    type="button"
                    onClick={() => void handleRunSearch(s.query, s.mode)}
                    className={cn(
                      'press rounded-full border px-3 py-1.5 text-[12px] transition-colors',
                      isDark
                        ? 'border-white/14 bg-white/[0.05] hover:border-sky-400/45 hover:bg-sky-500/15'
                        : 'border-[#bfd1dd] bg-white/90 hover:border-[#174866]',
                    )}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {loading ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="h-9 w-9 animate-spin rounded-full border-2 border-sky-400/30 border-t-sky-400" />
              <div className="text-[13px] font-medium">{loadingLabel || t('正在构建领域知识地图…', 'Building preview atlas…')}</div>
            </div>
          ) : null}

          {preview && !loading ? (
            <>
              {/* 画布顶部悬浮微调栏 */}
              <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-center justify-between gap-2">
                <div
                  className={cn(
                    'pointer-events-auto flex items-center gap-1 rounded-full border p-1 text-[11px] backdrop-blur-md',
                    isDark ? 'border-white/14 bg-[#081224]/82' : 'border-[#c2d3de] bg-white/88',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setListOpen((v) => !v)}
                    className={cn(
                      'rounded-full px-2.5 py-1 font-medium transition-colors',
                      listOpen
                        ? isDark
                          ? 'bg-sky-500/22 text-sky-200'
                          : 'bg-[#174866] text-white'
                        : 'opacity-75 hover:opacity-100',
                    )}
                  >
                    {t(`列表 (${preview.stats.total})`, `List (${preview.stats.total})`)}
                  </button>
                  <span className="h-3.5 w-px bg-current opacity-15" />
                  {(
                    [
                      { id: 'year', zh: '发表年份色', en: 'By Year' },
                      { id: 'continent', zh: '研究流派色', en: 'By Cluster' },
                      { id: 'kind', zh: '学术/网页', en: 'By Type' },
                    ] as const
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setColorMode(c.id)}
                      className={cn(
                        'rounded-full px-2.5 py-1 font-medium transition-colors',
                        colorMode === c.id
                          ? isDark
                            ? 'bg-sky-500/22 text-sky-200'
                            : 'bg-[#174866] text-white'
                          : 'opacity-75 hover:opacity-100',
                      )}
                    >
                      {lang === 'en' ? c.en : c.zh}
                    </button>
                  ))}
                </div>

                <div
                  className={cn(
                    'pointer-events-auto flex items-center gap-1 rounded-full border p-1 text-[11px] backdrop-blur-md',
                    isDark ? 'border-white/14 bg-[#081224]/82' : 'border-[#c2d3de] bg-white/88',
                  )}
                >
                  {(
                    [
                      { id: 'neural', zh: '星图', en: 'Neural' },
                      { id: 'atlas', zh: '地形', en: 'Map' },
                      { id: 'tech', zh: '科技', en: 'Tech' },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setVisualStyle(st.id)}
                      className={cn(
                        'rounded-full px-2.5 py-1 font-medium transition-colors',
                        visualStyle === st.id
                          ? isDark
                            ? 'bg-sky-500/22 text-sky-200'
                            : 'bg-[#174866] text-white'
                          : 'opacity-75 hover:opacity-100',
                      )}
                    >
                      {lang === 'en' ? st.en : st.zh}
                    </button>
                  ))}
                </div>
              </div>

              {errorMsg ? (
                <div className="pointer-events-auto absolute left-1/2 top-14 z-20 -translate-x-1/2 rounded-xl border border-rose-500/40 bg-rose-950/90 px-3 py-1.5 text-[11.5px] text-rose-200">
                  {errorMsg}
                </div>
              ) : null}

              <ResearchAtlasCanvas
                preview={preview}
                visualStyle={visualStyle}
                colorMode={colorMode}
                selectedId={selectedId}
                hoveredId={hoveredId}
                checkedIds={checkedIds}
                importedKeys={importedKeys}
                onHover={setHoveredId}
                onSelect={setSelectedId}
              />

              {/* 左下角图例（Connected Papers 年份色带 + 节点尺寸含义） */}
              <div
                className={cn(
                  'pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-3 rounded-xl border px-3 py-1.5 text-[10.5px] backdrop-blur-md',
                  isDark ? 'border-white/12 bg-[#081224]/80 text-slate-300' : 'border-[#c4d4de] bg-white/85 text-[#3b4e5c]',
                )}
              >
                <span>
                  {preview.stats.continents} {t('个研究聚落', 'clusters')} · {preview.stats.papers}{' '}
                  {t('篇文献', 'papers')}
                  {preview.stats.web > 0 ? ` · ${preview.stats.web} ${t('网页', 'web')}` : ''}
                </span>
                {colorMode === 'year' && preview.stats.minYear && preview.stats.maxYear ? (
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono">{preview.stats.minYear}</span>
                    <span
                      className="inline-block h-2 w-14 rounded-full"
                      style={{
                        background: isDark
                          ? 'linear-gradient(90deg, #475569, #0284c7, #38bdf8, #e0f2fe)'
                          : 'linear-gradient(90deg, #94a3b8, #38bdf8, #0284c7, #0c4a6e)',
                      }}
                    />
                    <span className="font-mono">{preview.stats.maxYear}</span>
                  </span>
                ) : null}
                <span className="hidden xl:inline opacity-75">{t('圆圈大小 ≈ 被引影响力', 'Size ≈ Citations')}</span>
              </div>
            </>
          ) : null}
        </div>

        {/* 右侧：选中节点详情检视器（Connected Papers 侧栏） */}
        {preview && selectedItem && selectedNode ? (
          <aside
            className={cn(
              'z-10 flex w-[340px] shrink-0 flex-col border-l',
              isDark ? 'border-white/10 bg-[#081120]/96' : 'border-[#c4d4de] bg-[#fbfdfe]/96',
            )}
          >
            <div className={cn('flex items-start justify-between gap-2 border-b px-3.5 py-3', isDark ? 'border-white/10' : 'border-[#dbe5ec]')}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={cn('rounded-md border px-1.5 py-0.5 text-[10px] font-medium', roleMeta(selectedItem.role, lang).cls)}>
                    {roleMeta(selectedItem.role, lang).label}
                  </span>
                  {selectedItem.year ? (
                    <span className="font-mono text-[11px] opacity-75">{selectedItem.year}</span>
                  ) : null}
                  {selectedItem.citationCount > 0 ? (
                    <span className="font-mono text-[11px] text-amber-400">
                      ★ {selectedItem.citationCount} {t('引用', 'cites')}
                    </span>
                  ) : null}
                </div>
                <h3 className="mt-1.5 text-[13.5px] font-semibold leading-snug">{selectedItem.title}</h3>
                {selectedItem.authors.length > 0 ? (
                  <p className="mt-1 text-[11px] opacity-70">{selectedItem.authors.join(', ')}</p>
                ) : null}
                {selectedItem.venue ? (
                  <p className="mt-0.5 text-[11px] opacity-60">{selectedItem.venue}</p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="grid h-6 w-6 shrink-0 place-items-center rounded-lg opacity-70 hover:bg-white/10 hover:opacity-100"
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3 text-[12px]">
              {/* 核心操作按钮 */}
              <div className="flex flex-wrap gap-1.5">
                {selectedItem.kind === 'paper' ? (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handleExpandSeed(selectedItem)}
                    className={cn(
                      'press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors',
                      isDark
                        ? 'border-amber-400/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                        : 'border-amber-600/35 bg-amber-500/12 text-amber-900 hover:bg-amber-500/20',
                    )}
                  >
                    <Icon name="target" className="h-3.5 w-3.5" />
                    <span>{t('以该论文展开', 'Expand Graph')}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  disabled={aiNoteBusyId === selectedItem.id}
                  onClick={() => void handleAiSummarizeItem(selectedItem)}
                  className={cn(
                    'press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors',
                    isDark
                      ? 'border-sky-400/35 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                      : 'border-[#174866]/35 bg-[#e8f3f9] text-[#144766] hover:bg-[#dcecf6]',
                  )}
                >
                  <Icon name="sparkles" className="h-3.5 w-3.5" />
                  <span>
                    {aiNoteBusyId === selectedItem.id ? t('速读中…', 'Reading…') : t('AI 中文速读', 'AI TL;DR')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => importItemsToLibrary([selectedItem], targetLibraryId, false)}
                  className={cn(
                    'press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors',
                    isDark
                      ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      : 'border-emerald-600/35 bg-emerald-500/12 text-emerald-900 hover:bg-emerald-500/20',
                  )}
                >
                  <Icon name="plus" className="h-3.5 w-3.5" />
                  <span>
                    {isResearchItemImported(selectedItem, importedKeys)
                      ? t('再次收入库', 'Save Again')
                      : t('收入当前库', 'Save Card')}
                  </span>
                </button>
              </div>

              {/* 外部原文与 PDF 链接 */}
              <div className="flex flex-wrap gap-2 text-[11.5px]">
                {selectedItem.url ? (
                  <a
                    href={selectedItem.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                  >
                    <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
                    <span>{t('打开原文', 'Open Source')}</span>
                  </a>
                ) : null}
                {selectedItem.pdfUrl ? (
                  <a
                    href={selectedItem.pdfUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                  >
                    <Icon name="pdf" className="h-3.5 w-3.5" />
                    <span>{t('开放 PDF', 'Open PDF')}</span>
                  </a>
                ) : null}
              </div>

              {/* AI 中文速读结果 */}
              {aiNotes[selectedItem.id] ? (
                <div
                  className={cn(
                    'rounded-xl border p-2.5 text-[12px] leading-relaxed whitespace-pre-wrap',
                    isDark ? 'border-sky-400/25 bg-sky-500/10' : 'border-[#b9d6e7] bg-[#eef7fc]',
                  )}
                >
                  <div className="mb-1 text-[10.5px] font-semibold opacity-75">
                    {t('AI 速读要点', 'AI Summary')}
                  </div>
                  {aiNotes[selectedItem.id]}
                </div>
              ) : null}

              {/* 摘要 */}
              <div>
                <div className="mb-1 text-[11px] font-semibold opacity-65">{t('摘要', 'Abstract')}</div>
                <p className="leading-relaxed opacity-85">
                  {selectedItem.abstract || t('该条目未提供摘要，请点击上方原文链接查看。', 'No abstract provided.')}
                </p>
              </div>

              {/* 主题标签 */}
              {selectedItem.concepts.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {selectedItem.concepts.map((c) => (
                    <span
                      key={c}
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[10.5px]',
                        isDark ? 'bg-white/8 text-slate-300' : 'bg-[#e6eff4] text-[#2c4352]',
                      )}
                    >
                      #{c}
                    </span>
                  ))}
                </div>
              ) : null}

              {/* 关联文献 */}
              {selectedNeighbors.length > 0 ? (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold opacity-65">
                    {t('关联文献与语义近邻', 'Connected Papers & Neighbors')}
                  </div>
                  <div className="space-y-1">
                    {selectedNeighbors.map(({ item: nb, kind }) => (
                      <button
                        key={nb.id}
                        type="button"
                        onClick={() => setSelectedId(nb.id)}
                        className={cn(
                          'flex w-full items-start justify-between gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors',
                          isDark
                            ? 'border-white/8 bg-white/[0.03] hover:bg-white/[0.08]'
                            : 'border-[#d8e4ec] bg-white hover:bg-[#edf4f8]',
                        )}
                      >
                        <span className="line-clamp-2 text-[11.5px] font-medium leading-snug">{nb.title}</span>
                        <span className="shrink-0 font-mono text-[10px] opacity-65">
                          {kind}
                          {nb.year ? ` · ${nb.year}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </aside>
        ) : null}
      </div>

      {/* 底部临时预览操作栏（不污染主库，显式按需落库） */}
      {preview && session ? (
        <footer
          className={cn(
            'z-20 flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2 text-[12px]',
            isDark ? 'border-white/10 bg-[#08101f]/95' : 'border-[#c4d4de] bg-[#f8fbfd]/95',
          )}
        >
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] opacity-80">
            <span>
              {t('数据源：', 'Sources: ')}
              {session.providersUsed.join(' + ')}
            </span>
            {session.warnings.length > 0 ? (
              <span className="text-amber-400" title={session.warnings.join('\n')}>
                · {t(`部分源提示 (${session.warnings.length})`, `Warnings (${session.warnings.length})`)}
              </span>
            ) : null}
            <span className="hidden md:inline opacity-60">
              · {t('当前仅为临时预览，关闭即丢弃', 'Preview only until imported')}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t('导入目标主库', 'Target library')}
              value={targetLibraryId}
              onChange={(e) => setTargetLibraryId(e.target.value)}
              className={cn(
                'h-7 max-w-[150px] rounded-lg border px-2 text-[11.5px]',
                isDark ? 'border-white/14 bg-[#0d172a]' : 'border-[#c4d4de] bg-white',
              )}
            >
              {libraries.map((lib) => (
                <option key={lib.id} value={lib.id}>
                  {lib.icon} {lib.title}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void handleGenerateOverview()}
              className={cn(
                'press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors',
                isDark
                  ? 'border-sky-400/35 bg-sky-500/14 text-sky-200 hover:bg-sky-500/24'
                  : 'border-[#174866]/35 bg-[#e9f3f8] text-[#144766]',
              )}
            >
              <Icon name="sparkles" className="h-3.5 w-3.5" />
              <span>{t('生成领域综述', 'Domain Overview')}</span>
            </button>

            <button
              type="button"
              disabled={checkedIds.size === 0}
              onClick={() => {
                const picked = session.items.filter((i) => checkedIds.has(i.id));
                importItemsToLibrary(picked, targetLibraryId, false);
              }}
              className={cn(
                'press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors disabled:opacity-40',
                isDark
                  ? 'border-white/16 bg-white/8 hover:bg-white/14'
                  : 'border-[#bfd1dd] bg-white hover:bg-[#edf4f8]',
              )}
            >
              <span>{t(`导入已选 (${checkedIds.size})`, `Import Selected (${checkedIds.size})`)}</span>
            </button>

            <button
              type="button"
              onClick={handleSaveAsNewLibrary}
              className={cn(
                'press inline-flex h-7 items-center gap-1 rounded-lg px-3 text-[11.5px] font-medium transition-colors',
                isDark ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400' : 'bg-[#174866] text-white hover:bg-[#1e5c82]',
              )}
            >
              <Icon name="library" className="h-3.5 w-3.5" />
              <span>
                {checkedIds.size > 0
                  ? t(`存已选 (${checkedIds.size}) 为新主库`, `Save ${checkedIds.size} as Library`)
                  : t(`整图存为新主库 (${session.items.length})`, `Save All as New Library`)}
              </span>
            </button>
          </div>
        </footer>
      ) : null}

      {/* 领域全景综述浮窗 */}
      {overviewOpen ? (
        <div className="fixed inset-0 z-[95] grid place-items-center bg-black/55 p-4 backdrop-blur-xs">
          <div
            className={cn(
              'flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl',
              isDark ? 'border-white/14 bg-[#0b1424] text-slate-100' : 'border-[#c4d4de] bg-white text-[#17242d]',
            )}
          >
            <div className={cn('flex items-center justify-between border-b px-4 py-3', isDark ? 'border-white/10' : 'border-[#dbe5ec]')}>
              <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                <Icon name="sparkles" className="h-4 w-4 text-sky-400" />
                <span>{t('领域全景综述与阅读路线图', 'Domain Overview & Reading Roadmap')}</span>
              </div>
              <button
                type="button"
                onClick={() => setOverviewOpen(false)}
                className="grid h-7 w-7 place-items-center rounded-lg opacity-70 hover:bg-white/10 hover:opacity-100"
              >
                <Icon name="close" className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 text-[12.5px] leading-relaxed whitespace-pre-wrap">
              {overviewBusy ? t('正在聚合各研究聚落并生成领域综述…', 'Synthesizing overview across clusters…') : overviewMd}
            </div>
            <div className={cn('flex items-center justify-end gap-2 border-t px-4 py-2.5', isDark ? 'border-white/10' : 'border-[#dbe5ec]')}>
              <button
                type="button"
                onClick={() => setOverviewOpen(false)}
                className="rounded-lg px-3 py-1.5 text-[12px] opacity-75 hover:opacity-100"
              >
                {t('关闭', 'Close')}
              </button>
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
                  actions.issueToast(t('已将领域综述保存为卡片', 'Saved domain overview card'));
                  setOverviewOpen(false);
                }}
                className="press rounded-lg bg-sky-500 px-3 py-1.5 text-[12px] font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-45"
              >
                {t('保存综述为卡片', 'Save Overview Card')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 专用交互式 Canvas2D 临时预览图谱渲染器（零侵入主 KnowledgeAtlasView）
// ---------------------------------------------------------------------------

function ResearchAtlasCanvas({
  preview,
  visualStyle,
  colorMode,
  selectedId,
  hoveredId,
  checkedIds,
  importedKeys,
  onHover,
  onSelect,
}: {
  preview: ResearchPreviewAtlas;
  visualStyle: AtlasVisualStyle;
  colorMode: ResearchColorMode;
  selectedId: string | null;
  hoveredId: string | null;
  checkedIds: ReadonlySet<string>;
  importedKeys: ReadonlySet<string>;
  onHover: (id: string | null) => void;
  onSelect: (id: string | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraRef = useRef({ x: 0, y: 0, zoom: 0.72 });
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; cx: number; cy: number; moved: boolean }>({
    active: false,
    sx: 0,
    sy: 0,
    cx: 0,
    cy: 0,
    moved: false,
  });
  const [camTick, setCamTick] = useState(0);

  // 新会话加载时自动适配全图居中
  useEffect(() => {
    const canvas = canvasRef.current;
    const w = canvas?.clientWidth || 900;
    const h = canvas?.clientHeight || 600;
    const wb = preview.atlas.worldBounds;
    const spanX = Math.max(240, wb.maxX - wb.minX + 180);
    const spanY = Math.max(240, wb.maxY - wb.minY + 180);
    const fitZoom = Math.max(0.28, Math.min(1.5, Math.min(w / spanX, h / spanY) * 0.86));
    cameraRef.current = {
      x: (wb.minX + wb.maxX) / 2,
      y: (wb.minY + wb.maxY) / 2,
      zoom: fitZoom,
    };
    setCamTick((v) => v + 1);
  }, [preview]);

  const hitTest = useCallback(
    (clientX: number, clientY: number): AtlasNode | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const { x: cx, y: cy, zoom } = cameraRef.current;
      const wx = (sx - rect.width / 2) / zoom + cx;
      const wy = (sy - rect.height / 2) / zoom + cy;
      let best: AtlasNode | null = null;
      let bestDist = Infinity;
      for (const node of preview.atlas.nodes) {
        const dx = node.x - wx;
        const dy = node.y - wy;
        const hitR = Math.max(14 / zoom, node.radius + 6);
        const dist = Math.hypot(dx, dy);
        if (dist <= hitR && dist < bestDist) {
          bestDist = dist;
          best = node;
        }
      }
      return best;
    },
    [preview],
  );

  // 主绘制循环
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 800;
    const height = canvas.clientHeight || 600;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    const isDark = visualStyle !== 'atlas';
    const bgGrad = ctx.createRadialGradient(width / 2, height / 2, 40, width / 2, height / 2, Math.max(width, height) * 0.72);
    if (visualStyle === 'neural') {
      bgGrad.addColorStop(0, '#0d172b');
      bgGrad.addColorStop(1, '#040811');
    } else if (visualStyle === 'tech') {
      bgGrad.addColorStop(0, '#081623');
      bgGrad.addColorStop(1, '#03080e');
    } else {
      bgGrad.addColorStop(0, '#e3eff5');
      bgGrad.addColorStop(1, '#c6dce7');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const { x: cx, y: cy, zoom } = cameraRef.current;
    const toScreen = (wx: number, wy: number): [number, number] => [
      (wx - cx) * zoom + width / 2,
      (wy - cy) * zoom + height / 2,
    ];

    // 1. 大洲聚落背景地形 / 星云光晕
    for (const cont of preview.atlas.continents) {
      const accent = CONTINENT_COLORS[cont.colorIndex % CONTINENT_COLORS.length];
      if (cont.contours.length > 0) {
        for (const poly of cont.contours) {
          if (poly.points.length < 3) continue;
          ctx.beginPath();
          poly.points.forEach(([px, py], idx) => {
            const [sx, sy] = toScreen(px, py);
            if (idx === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          });
          if (poly.closed) ctx.closePath();
          if (poly.level === 0) {
            ctx.fillStyle = isDark ? `${accent}16` : `${accent}24`;
            ctx.fill();
            ctx.strokeStyle = isDark ? `${accent}48` : `${accent}78`;
            ctx.lineWidth = 1.2;
            ctx.stroke();
          } else if (poly.level > 0) {
            ctx.strokeStyle = isDark ? `${accent}24` : `${accent}40`;
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }
      } else {
        const [sx, sy] = toScreen(cont.cx, cont.cy);
        const r = Math.max(40, cont.radius * zoom * 1.1);
        const rad = ctx.createRadialGradient(sx, sy, 4, sx, sy, r);
        rad.addColorStop(0, `${accent}26`);
        rad.addColorStop(1, `${accent}00`);
        ctx.fillStyle = rad;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const focusId = hoveredId ?? selectedId;
    const nodeMap = new Map(preview.atlas.nodes.map((n) => [n.id, n]));
    const connectedToFocus = new Set<string>();
    if (focusId) {
      connectedToFocus.add(focusId);
      for (const e of preview.atlas.edges) {
        if (e.source === focusId) connectedToFocus.add(e.target);
        if (e.target === focusId) connectedToFocus.add(e.source);
      }
    }

    // 2. 引用与语义连线
    for (const edge of preview.atlas.edges) {
      const a = nodeMap.get(edge.source);
      const b = nodeMap.get(edge.target);
      if (!a || !b) continue;
      const [ax, ay] = toScreen(a.x, a.y);
      const [bx, by] = toScreen(b.x, b.y);
      const highlighted = focusId && (edge.source === focusId || edge.target === focusId);
      const dimmed = focusId && !highlighted;
      const isDirect = edge.kind === 'link';

      ctx.beginPath();
      const mx = (ax + bx) / 2 + (by - ay) * 0.08;
      const my = (ay + by) / 2 - (bx - ax) * 0.08;
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(mx, my, bx, by);
      ctx.lineWidth = highlighted ? (isDirect ? 2.1 : 1.5) : isDirect ? 1.15 : 0.75;
      if (isDirect) {
        ctx.strokeStyle = highlighted
          ? isDark
            ? 'rgba(56, 189, 248, 0.9)'
            : 'rgba(14, 116, 144, 0.88)'
          : dimmed
            ? isDark
              ? 'rgba(148, 163, 184, 0.08)'
              : 'rgba(71, 85, 105, 0.1)'
            : isDark
              ? 'rgba(56, 189, 248, 0.36)'
              : 'rgba(14, 116, 144, 0.35)';
      } else {
        ctx.strokeStyle = highlighted
          ? isDark
            ? 'rgba(251, 191, 36, 0.75)'
            : 'rgba(180, 83, 9, 0.65)'
          : dimmed
            ? isDark
              ? 'rgba(148, 163, 184, 0.05)'
              : 'rgba(71, 85, 105, 0.06)'
            : isDark
              ? 'rgba(148, 179, 224, 0.16)'
              : 'rgba(71, 85, 105, 0.18)';
      }
      ctx.stroke();
    }

    // 3. 大洲流派标签
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const cont of preview.atlas.continents) {
      const [sx, sy] = toScreen(cont.cx, cont.bounds.minY - 22);
      const accent = CONTINENT_COLORS[cont.colorIndex % CONTINENT_COLORS.length];
      ctx.font = '600 12px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = isDark ? `${accent}dd` : '#17374b';
      ctx.fillText(`${cont.label} (${cont.cardIds.length})`, sx, sy);
    }

    // 4. 文献节点（圆圈大小 = 被引影响力，颜色 = 年份 / 流派 / 类型）
    for (const node of preview.atlas.nodes) {
      const item = preview.itemById[node.id];
      const [sx, sy] = toScreen(node.x, node.y);
      const r = Math.max(5.5, node.radius * Math.pow(zoom, 0.55));
      const isSelected = node.id === selectedId;
      const isHovered = node.id === hoveredId;
      const isChecked = checkedIds.has(node.id);
      const isSaved = item ? isResearchItemImported(item, importedKeys) : false;
      const dimmed = focusId && !connectedToFocus.has(node.id);

      let fill = '#38bdf8';
      if (colorMode === 'year') {
        fill = yearRampColor(node.recencyNorm, isDark);
      } else if (colorMode === 'continent') {
        fill = CONTINENT_COLORS[node.colorIndex % CONTINENT_COLORS.length];
      } else {
        fill = item?.kind === 'web' ? '#a78bfa' : '#38bdf8';
      }

      ctx.save();
      if (dimmed) ctx.globalAlpha = 0.25;

      // 种子文献光环或选中光环
      if (item?.isSeed || isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + (item?.isSeed ? 7 : 5), 0, Math.PI * 2);
        ctx.strokeStyle = item?.isSeed ? '#fbbf24' : '#7dd3fc';
        ctx.lineWidth = item?.isSeed ? 2.2 : 1.6;
        ctx.stroke();
      }

      // 节点实心圆
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = isChecked ? 2.4 : 1.2;
      ctx.strokeStyle = isChecked
        ? '#34d399'
        : isSaved
          ? '#10b981'
          : isDark
            ? 'rgba(255,255,255,0.65)'
            : 'rgba(15,23,42,0.45)';
      ctx.stroke();

      // 节点标签（高引地标、种子、选中、悬停或放大时展示）
      if (node.isLandmark || item?.isSeed || isSelected || isHovered || zoom >= 1.15) {
        const shortTitle =
          node.title.length > 26 ? `${node.title.slice(0, 25)}…` : node.title;
        const caption = item?.year ? `${shortTitle} (${item.year})` : shortTitle;
        ctx.font = `${isSelected || item?.isSeed ? '600' : '500'} 11px system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = isDark ? 'rgba(241,245,249,0.92)' : 'rgba(15,23,42,0.9)';
        ctx.fillText(caption, sx, sy + r + 5);
      }

      ctx.restore();
    }

    ctx.restore();
  }, [preview, visualStyle, colorMode, selectedId, hoveredId, checkedIds, importedKeys, camTick]);

  return (
    <canvas
      ref={canvasRef}
      className="h-full w-full flex-1 cursor-grab active:cursor-grabbing"
      onWheel={(e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.14 : 0.88;
        cameraRef.current.zoom = Math.max(0.2, Math.min(3.5, cameraRef.current.zoom * factor));
        setCamTick((v) => v + 1);
      }}
      onMouseDown={(e) => {
        dragRef.current = {
          active: true,
          sx: e.clientX,
          sy: e.clientY,
          cx: cameraRef.current.x,
          cy: cameraRef.current.y,
          moved: false,
        };
      }}
      onMouseMove={(e) => {
        if (dragRef.current.active) {
          const dx = e.clientX - dragRef.current.sx;
          const dy = e.clientY - dragRef.current.sy;
          if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
          cameraRef.current.x = dragRef.current.cx - dx / cameraRef.current.zoom;
          cameraRef.current.y = dragRef.current.cy - dy / cameraRef.current.zoom;
          setCamTick((v) => v + 1);
          return;
        }
        const hit = hitTest(e.clientX, e.clientY);
        onHover(hit?.id ?? null);
      }}
      onMouseUp={(e) => {
        const wasDrag = dragRef.current.moved;
        dragRef.current.active = false;
        if (!wasDrag) {
          const hit = hitTest(e.clientX, e.clientY);
          onSelect(hit?.id ?? null);
        }
      }}
      onMouseLeave={() => {
        dragRef.current.active = false;
        onHover(null);
      }}
    />
  );
}
