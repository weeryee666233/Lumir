/**
 * 移动触控版 60fps Canvas2D 交互式知识图谱（`GraphView` + 局部图谱 `LocalGraphMini`）。
 *
 * 移动端触控重构要点：
 * - 全屏二级页：隐藏底部导航，支持左缘右滑返回（`useEdgeSwipeBack`）与 Android 物理返回键；
 * - 双指捏合缩放 + 单指平移画布 + 单指拖拽节点微调，稳定后立即停止 `requestAnimationFrame` 省电；
 * - 取消鼠标 hover 提示：轻点节点高亮其 1-hop 邻域并在底部弹出紧凑预览条（标题 / 库 / 关联数 / 打开），点空白取消；
 * - 筛选栏收敛为左上/右上单个「筛选」图标按钮，点击后弹出 Bottom Sheet 切换主库、孤立节点与 `#标签` 共现边；
 * - 默认 `maxNodes: 180`，适配移动端 Canvas2D 性能与清晰度。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { EmptyState, cn } from '@/components/ui';
import {
  findShortestGraphPath,
  selectKnowledgeGraph,
  selectTagCounts,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from '@lumir/core/domain/selectors';
import { useI18n } from '@/i18n';

type GraphColorBy = 'library' | 'tag' | 'type';

interface SimNode extends KnowledgeGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
}

const LIB_PALETTE = [
  '#0284c7',
  '#059669',
  '#d97706',
  '#7c3aed',
  '#e11d48',
  '#0d9488',
  '#4f46e5',
  '#ea580c',
];

function colorForLibrary(libraryId: string, indexMap: Map<string, number>): string {
  let idx = indexMap.get(libraryId);
  if (idx === undefined) {
    idx = indexMap.size;
    indexMap.set(libraryId, idx);
  }
  return LIB_PALETTE[idx % LIB_PALETTE.length];
}

function readCssColor(varName: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  return val || fallback;
}

export function GraphView({ initialLibraryId = null }: { initialLibraryId?: string | null } = {}) {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const open = state.ui.graphOpen;

  const [libraryFilter, setLibraryFilter] = useState<string>(initialLibraryId ?? '');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [colorBy, setColorBy] = useState<GraphColorBy>('library');
  const [includeTagEdges, setIncludeTagEdges] = useState(false);
  const [showOrphans, setShowOrphans] = useState(true);
  const [showArrows, setShowArrows] = useState(true);
  const [pathMode, setPathMode] = useState(false);
  const [pathEndpoints, setPathEndpoints] = useState<[string] | [string, string] | []>([]);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const controlsRef = useRef<{ zoomBy: (factor: number) => void; resetFit: () => void } | null>(null);
  const [zoomPct, setZoomPct] = useState(100);
  const allTags = useMemo(() => (open ? selectTagCounts(state.db).slice(0, 40) : []), [open, state.db]);

  useEdgeSwipeBack({ enabled: open && !filterOpen, onBack: actions.closeGraph });

  useEffect(() => {
    if (initialLibraryId !== undefined) {
      setLibraryFilter(initialLibraryId ?? '');
    }
  }, [initialLibraryId]);

  useEffect(() => {
    if (!open) {
      setSelectedId(null);
      setFilterOpen(false);
      setSearch('');
      setPathMode(false);
      setPathEndpoints([]);
    }
  }, [open]);

  const graph = useMemo(
    () =>
      open
        ? selectKnowledgeGraph(state.db, {
            libraryId: libraryFilter || null,
            tagFilter: tagFilter || null,
            includeTagEdges,
            maxNodes: 180,
          })
        : { nodes: [] as KnowledgeGraphNode[], edges: [] as KnowledgeGraphEdge[] },
    [open, state.db, libraryFilter, tagFilter, includeTagEdges],
  );

  const filteredGraph = useMemo(() => {
    const nodes = showOrphans ? graph.nodes : graph.nodes.filter((n) => !n.isOrphan);
    const idSet = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => idSet.has(e.source) && idSet.has(e.target));
    return { nodes, edges };
  }, [graph, showOrphans]);

  const shortestPathIds = useMemo(() => {
    if (pathEndpoints.length !== 2) return [];
    return findShortestGraphPath(filteredGraph, pathEndpoints[0], pathEndpoints[1]);
  }, [filteredGraph, pathEndpoints]);

  const selectedNode = useMemo(
    () => filteredGraph.nodes.find((n) => n.id === selectedId) ?? null,
    [filteredGraph.nodes, selectedId],
  );

  if (!open) return null;

  const hasActiveFilter =
    Boolean(libraryFilter) ||
    Boolean(tagFilter) ||
    colorBy !== 'library' ||
    includeTagEdges ||
    !showOrphans ||
    pathMode;

  return (
    <div
      className="absolute inset-0 z-[66] flex animate-page-in flex-col bg-paper"
      data-graph-view="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('知识图谱', 'Knowledge Graph')}
    >
      {/* 顶栏：返回 + 紧凑高亮搜索 + 单个筛选按钮 */}
      <header className="relative z-20 shrink-0 border-b border-line-soft/80 bg-paper/92 backdrop-blur-xl">
        <div className="flex min-h-[50px] items-center gap-1.5 px-2 pb-1.5 pt-safe">
          <button
            type="button"
            onClick={actions.closeGraph}
            aria-label={t('返回', 'Back')}
            className="press -ml-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>

          <div className="flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-line bg-surface px-2.5">
            <Icon name="search" className="h-4 w-4 shrink-0 text-ink-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('高亮节点…', 'Highlight nodes…')}
              aria-label={t('高亮图谱节点', 'Highlight graph nodes')}
              className="min-w-0 flex-1 bg-transparent text-body text-ink-900 outline-none placeholder:text-ink-400"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={t('清空', 'Clear')}
                className="press grid h-7 w-7 shrink-0 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05]"
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => setFilterOpen(true)}
            aria-label={t('图谱筛选', 'Graph filters')}
            className={cn(
              'press relative grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors',
              hasActiveFilter
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-600 hover:bg-black/[0.05] hover:text-ink-900',
            )}
          >
            <Icon name="sliders" className="h-[18px] w-[18px]" />
            {hasActiveFilter ? (
              <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-accent-600" />
            ) : null}
          </button>
        </div>
      </header>

      {/* 画布舞台 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden bg-stage">
        {filteredGraph.nodes.length === 0 ? (
          <div className="grid flex-1 place-items-center p-6">
            <EmptyState
              icon={<Icon name="graph" className="h-6 w-6" />}
              title={t('暂无可展示的图谱节点', 'No graph nodes yet')}
              description={t(
                '在正文中使用 [[双链]]、在白板里连线或使用 #标签，即可自动编织知识网络。',
                'Add [[links]], whiteboard edges, or #tags to weave your knowledge graph.',
              )}
            />
          </div>
        ) : (
          <ForceGraphCanvas
            nodes={filteredGraph.nodes}
            edges={filteredGraph.edges}
            selectedId={selectedId}
            highlightQuery={search}
            colorBy={colorBy}
            showArrows={showArrows}
            pathNodeIds={shortestPathIds}
            themeKey={state.db.prefs.themeMode ?? 'light'}
            controlsRef={controlsRef}
            onZoomChange={setZoomPct}
            onSelectNode={(id) => {
              if (pathMode && id) {
                setPathEndpoints((prev) =>
                  prev.length === 1 && prev[0] !== id ? [prev[0], id] : [id],
                );
              }
              setSelectedId(id);
            }}
          />
        )}

        {/* 右下角缩放控件：有底部预览条时自动上移避让 */}
        {filteredGraph.nodes.length > 0 ? (
          <div
            className={cn(
              'absolute right-3 z-10 flex items-center gap-0.5 rounded-xl border border-line bg-surface/95 p-0.5 shadow-card backdrop-blur transition-[bottom] duration-200',
              selectedNode ? 'bottom-[calc(env(safe-area-inset-bottom,0px)+104px)]' : 'bottom-[calc(env(safe-area-inset-bottom,0px)+12px)]',
            )}
          >
            <button
              type="button"
              aria-label={t('缩小图谱', 'Zoom out')}
              onClick={() => controlsRef.current?.zoomBy(0.82)}
              className="press grid h-9 w-9 place-items-center rounded-lg font-mono text-body text-ink-600 hover:bg-paper-deep"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => controlsRef.current?.resetFit()}
              className="press min-w-[3.2rem] rounded-lg px-1 py-1 text-center font-mono text-micro tabular-nums text-ink-500 hover:bg-paper-deep"
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              aria-label={t('放大图谱', 'Zoom in')}
              onClick={() => controlsRef.current?.zoomBy(1.22)}
              className="press grid h-9 w-9 place-items-center rounded-lg font-mono text-body text-ink-600 hover:bg-paper-deep"
            >
              +
            </button>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <button
              type="button"
              aria-label={t('适配全图', 'Fit graph')}
              onClick={() => controlsRef.current?.resetFit()}
              className="press grid h-9 w-9 place-items-center rounded-lg text-ink-600 hover:bg-paper-deep"
            >
              <Icon name="expand" className="h-4 w-4" />
            </button>
          </div>
        ) : null}

        {/* 左上角紧凑节点/边计数 */}
        {filteredGraph.nodes.length > 0 ? (
          <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-2 rounded-full border border-line bg-surface/90 px-3 py-1 font-mono text-[11px] tabular-nums text-ink-500 shadow-hairline backdrop-blur">
            <span>{filteredGraph.nodes.length} {t('节点', 'nodes')}</span>
            <span className="text-ink-300">·</span>
            <span>{filteredGraph.edges.length} {t('边', 'edges')}</span>
          </div>
        ) : null}

        {/* 最短知识路径指示条 */}
        {(pathMode || pathEndpoints.length > 0) ? (
          <div className="absolute left-3 right-3 top-12 z-20 flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-400/50 bg-surface/96 px-3 py-2 text-[12px] shadow-card backdrop-blur">
            <span className="font-semibold text-amber-700">{t('路径追踪：', 'Path: ')}</span>
            {pathEndpoints.length === 0 ? (
              <span className="text-ink-600">{t('请轻点第一个起点节点', 'Tap the starting node')}</span>
            ) : pathEndpoints.length === 1 ? (
              <span className="text-ink-600">
                {t(
                  `起点「${filteredGraph.nodes.find((n) => n.id === pathEndpoints[0])?.label ?? ''}」，请轻点目标节点`,
                  `Start: "${filteredGraph.nodes.find((n) => n.id === pathEndpoints[0])?.label ?? ''}". Tap target node`,
                )}
              </span>
            ) : shortestPathIds.length > 0 ? (
              <span className="min-w-0 flex-1 truncate text-ink-800">
                {shortestPathIds
                  .map((id) => filteredGraph.nodes.find((n) => n.id === id)?.label ?? id)
                  .join(' → ')}
                {t(`（${shortestPathIds.length - 1} 跳）`, ` (${shortestPathIds.length - 1} hops)`)}
              </span>
            ) : (
              <span className="text-rose-600">{t('两节点间暂无连通路径', 'No connecting path')}</span>
            )}
            <button
              type="button"
              onClick={() => {
                setPathEndpoints([]);
                setPathMode(false);
              }}
              className="ml-auto rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink-500 hover:bg-paper-deep hover:text-ink-900"
            >
              {t('退出', 'Done')}
            </button>
          </div>
        ) : null}

        {/* 底部选中节点紧凑预览条（取代鼠标 hover 卡片） */}
        {selectedNode ? (
          <div
            data-graph-preview="true"
            className="absolute inset-x-3 bottom-[calc(env(safe-area-inset-bottom,0px)+12px)] z-20 flex animate-pop-in items-center gap-3 rounded-2xl border border-line bg-surface/96 p-3 shadow-float backdrop-blur-xl"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-body-lg font-semibold text-ink-950">{selectedNode.label}</p>
              <p className="mt-0.5 truncate text-micro text-ink-400">
                {selectedNode.libraryTitle} · {t(`${selectedNode.degree} 条关联`, `${selectedNode.degree} links`)}
              </p>
              {selectedNode.tags.length > 0 ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {selectedNode.tags.slice(0, 3).map((tag) => (
                    <span
                      key={tag}
                      className="rounded bg-accent-50 px-1.5 py-0.5 text-[10px] font-medium text-accent-700"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              aria-label={t('取消选中', 'Clear selection')}
              className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-400 hover:bg-black/[0.05]"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => actions.openEditor(selectedNode.id, 'full')}
              className="press inline-flex h-11 shrink-0 items-center gap-1 rounded-xl bg-ink-900 px-4 text-caption font-semibold text-white hover:bg-ink-800"
            >
              {t('打开', 'Open')}
            </button>
          </div>
        ) : null}
      </div>

      {/* 筛选 Bottom Sheet */}
      <Sheet
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        title={t('图谱筛选', 'Graph filters')}
        size="sm"
        zIndexClass="z-[85]"
      >
        <div className="space-y-4 px-4 pb-6 pt-2">
          <div>
            <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-ink-400">
              {t('主库范围', 'Library scope')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setLibraryFilter('')}
                className={cn(
                  'press inline-flex h-9 items-center rounded-xl px-3 text-caption font-medium transition-colors',
                  libraryFilter === ''
                    ? 'bg-ink-900 text-white'
                    : 'bg-paper-deep text-ink-600 hover:bg-black/[0.06]',
                )}
              >
                {t('全部主库', 'All libraries')}
              </button>
              {view.libraries.map((lib) => {
                const active = libraryFilter === lib.id;
                return (
                  <button
                    key={lib.id}
                    type="button"
                    onClick={() => setLibraryFilter(lib.id)}
                    className={cn(
                      'press inline-flex h-9 max-w-[11rem] items-center gap-1 truncate rounded-xl px-3 text-caption font-medium transition-colors',
                      active
                        ? 'bg-ink-900 text-white'
                        : 'bg-paper-deep text-ink-600 hover:bg-black/[0.06]',
                    )}
                  >
                    <span className="shrink-0">{lib.icon}</span>
                    <span className="truncate">{lib.title}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {allTags.length > 0 ? (
            <div>
              <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-ink-400">
                {t('标签筛选', 'Tag filter')}
              </p>
              <div className="no-scrollbar flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                <button
                  type="button"
                  onClick={() => setTagFilter('')}
                  className={cn(
                    'press inline-flex h-8 items-center rounded-xl px-2.5 text-caption font-medium transition-colors',
                    tagFilter === ''
                      ? 'bg-ink-900 text-white'
                      : 'bg-paper-deep text-ink-600 hover:bg-black/[0.06]',
                  )}
                >
                  {t('全部标签', 'All tags')}
                </button>
                {allTags.map((entry) => (
                  <button
                    key={entry.tag}
                    type="button"
                    onClick={() => setTagFilter(entry.tag === tagFilter ? '' : entry.tag)}
                    className={cn(
                      'press inline-flex h-8 items-center rounded-xl px-2.5 text-caption font-medium transition-colors',
                      tagFilter === entry.tag
                        ? 'bg-accent-600 text-white'
                        : 'bg-paper-deep text-ink-600 hover:bg-black/[0.06]',
                    )}
                  >
                    #{entry.tag} ({entry.count})
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div>
            <p className="mb-2 text-micro font-semibold uppercase tracking-wider text-ink-400">
              {t('节点着色', 'Color by')}
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'library', label: t('主库', 'Library') },
                  { id: 'tag', label: t('#标签', '#Tag') },
                  { id: 'type', label: t('形态/AI', 'Type/AI') },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setColorBy(opt.id)}
                  className={cn(
                    'press h-9 rounded-xl text-caption font-medium transition-colors',
                    colorBy === opt.id
                      ? 'bg-ink-900 text-white'
                      : 'bg-paper-deep text-ink-600 hover:bg-black/[0.06]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-line-soft overflow-hidden rounded-2xl border border-line bg-surface">
            <button
              type="button"
              role="switch"
              aria-checked={showOrphans}
              onClick={() => setShowOrphans((v) => !v)}
              className="press flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left"
            >
              <span className="text-body text-ink-800">{t('显示孤立节点', 'Show orphan nodes')}</span>
              <span
                className={cn(
                  'relative h-7 w-12 shrink-0 rounded-full transition-colors',
                  showOrphans ? 'bg-accent-600' : 'bg-ink-200',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                    showOrphans ? 'left-[22px]' : 'left-0.5',
                  )}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={includeTagEdges}
              onClick={() => setIncludeTagEdges((v) => !v)}
              className="press flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left"
            >
              <span className="text-body text-ink-800">{t('显示 #标签共现边', 'Show #tag edges')}</span>
              <span
                className={cn(
                  'relative h-7 w-12 shrink-0 rounded-full transition-colors',
                  includeTagEdges ? 'bg-accent-600' : 'bg-ink-200',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                    includeTagEdges ? 'left-[22px]' : 'left-0.5',
                  )}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={showArrows}
              onClick={() => setShowArrows((v) => !v)}
              className="press flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left"
            >
              <span className="text-body text-ink-800">{t('有向关系箭头', 'Directional arrows')}</span>
              <span
                className={cn(
                  'relative h-7 w-12 shrink-0 rounded-full transition-colors',
                  showArrows ? 'bg-accent-600' : 'bg-ink-200',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                    showArrows ? 'left-[22px]' : 'left-0.5',
                  )}
                />
              </span>
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={pathMode}
              onClick={() => {
                const next = !pathMode;
                setPathMode(next);
                if (!next) setPathEndpoints([]);
                setFilterOpen(false);
              }}
              className="press flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left"
            >
              <span className="text-body text-ink-800">{t('最短路径追踪（连点两节点）', 'Find shortest path')}</span>
              <span
                className={cn(
                  'relative h-7 w-12 shrink-0 rounded-full transition-colors',
                  pathMode ? 'bg-amber-500' : 'bg-ink-200',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-hairline transition-transform',
                    pathMode ? 'left-[22px]' : 'left-0.5',
                  )}
                />
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 px-1 text-micro text-ink-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3.5 rounded bg-accent-500" /> {t('双链 / 内嵌', 'Links')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3.5 rounded bg-jade-500" /> {t('白板连线', 'Board edges')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3.5 rounded border-t border-dashed border-ink-400" /> {t('#标签共现', '#Tag')}
            </span>
          </div>
        </div>
      </Sheet>
    </div>
  );
}

/** 供编辑器内嵌的紧凑局部关系图（1–2 跳邻域）。 */
export function LocalGraphMini({
  cardId,
  onSelectCard,
}: {
  cardId: string;
  onSelectCard: (targetId: string) => void;
}) {
  const { state } = useApp();
  const { t } = useI18n();
  const [hops, setHops] = useState<1 | 2 | 3>(2);
  const graph = useMemo(() => {
    const direct = selectKnowledgeGraph(state.db, {
      focusCardId: cardId,
      includeTagEdges: false,
      maxHops: hops,
      maxNodes: hops === 3 ? 40 : 24,
    });
    return direct;
  }, [state.db, cardId, hops]);

  if (graph.nodes.length <= 1) {
    return (
      <p className="px-2 py-4 text-center text-micro text-ink-400">
        {t('暂无关联节点', 'No connected nodes yet')}
      </p>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-line-soft bg-stage/60">
      <div className="flex items-center justify-between border-b border-line-soft bg-paper/70 px-2.5 py-1 text-[11px] text-ink-500">
        <span className="font-medium text-ink-700">
          {graph.nodes.length} {t('节点', 'nodes')} · {graph.edges.length} {t('边', 'edges')}
        </span>
        <div className="flex items-center gap-1">
          {([1, 2, 3] as const).map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => setHops(h)}
              className={cn(
                'rounded px-1.5 py-0.5 font-mono text-[10px] transition',
                hops === h ? 'bg-accent-600 text-white' : 'text-ink-400 hover:bg-paper-deep hover:text-ink-800',
              )}
            >
              {h}{t('跳', 'h')}
            </button>
          ))}
        </div>
      </div>
      <div className="h-44 w-full">
        <ForceGraphCanvas
          nodes={graph.nodes}
          edges={graph.edges}
          focusNodeId={cardId}
          selectedId={cardId}
          highlightQuery=""
          showArrows
          themeKey={state.db.prefs.themeMode ?? 'light'}
          onSelectNode={(id) => {
            if (id && id !== cardId) onSelectCard(id);
          }}
        />
      </div>
    </div>
  );
}

interface ForceGraphCanvasProps {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  focusNodeId?: string;
  selectedId: string | null;
  highlightQuery: string;
  colorBy?: GraphColorBy;
  showArrows?: boolean;
  pathNodeIds?: readonly string[];
  themeKey: string;
  controlsRef?: React.MutableRefObject<{ zoomBy: (factor: number) => void; resetFit: () => void } | null>;
  onZoomChange?: (zoomPct: number) => void;
  onSelectNode: (nodeId: string | null) => void;
}

function ForceGraphCanvas({
  nodes,
  edges,
  focusNodeId,
  selectedId,
  highlightQuery,
  colorBy = 'library',
  showArrows = true,
  pathNodeIds = [],
  themeKey,
  controlsRef,
  onZoomChange,
  onSelectNode,
}: ForceGraphCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const edgesRef = useRef<KnowledgeGraphEdge[]>(edges);
  const cameraRef = useRef<{ x: number; y: number; zoom: number }>({ x: 0, y: 0, zoom: 1 });
  const alphaRef = useRef(1);
  const wakeRef = useRef<(() => void) | null>(null);

  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const queryRef = useRef(highlightQuery);
  queryRef.current = highlightQuery;
  const visualsRef = useRef({ showArrows, pathNodeIds });
  visualsRef.current = { showArrows, pathNodeIds };
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

  // 多指触控状态
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragNodeRef = useRef<SimNode | null>(null);
  const panRef = useRef<{
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    moved: boolean;
  } | null>(null);
  const dragMetaRef = useRef<{ startX: number; startY: number; moved: boolean } | null>(null);
  const pinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    zoom: number;
    camX: number;
    camY: number;
  } | null>(null);

  useEffect(() => {
    const colorMap = new Map<string, number>();
    const prevById = new Map(simNodesRef.current.map((n) => [n.id, n]));
    const count = Math.max(1, nodes.length);
    const radiusScale = Math.min(220, 56 + Math.sqrt(count) * 24);

    simNodesRef.current = nodes.map((n, idx) => {
      const prev = prevById.get(n.id);
      const angle = (idx / count) * Math.PI * 2;
      const isCenter = n.id === focusNodeId;
      const r = isCenter ? 0 : radiusScale * (0.45 + ((idx * 37) % 100) / 140);
      const colorKey =
        colorBy === 'tag'
          ? (n.tags[0] ?? '__untagged__')
          : colorBy === 'type'
            ? (n.authorType === 'ai_synthesized' ? 'ai' : n.cardType)
            : n.libraryId;
      return {
        ...n,
        x: prev ? prev.x : Math.cos(angle) * r,
        y: prev ? prev.y : Math.sin(angle) * r,
        vx: prev ? prev.vx * 0.3 : 0,
        vy: prev ? prev.vy * 0.3 : 0,
        radius: isCenter ? 10 : Math.min(13, 5.5 + Math.sqrt(n.degree) * 2),
        color: colorForLibrary(colorKey, colorMap),
      };
    });
    edgesRef.current = edges;
    alphaRef.current = 1;
    wakeRef.current?.();
  }, [nodes, edges, focusNodeId, colorBy]);

  useEffect(() => {
    wakeRef.current?.();
  }, [highlightQuery, selectedId, showArrows, pathNodeIds]);

  useEffect(() => {
    if (!controlsRef) return;
    controlsRef.current = {
      zoomBy: (factor: number) => {
        cameraRef.current.zoom = Math.min(3, Math.max(0.3, cameraRef.current.zoom * factor));
        onZoomChange?.(Math.round(cameraRef.current.zoom * 100));
        wakeRef.current?.();
      },
      resetFit: () => {
        const sim = simNodesRef.current;
        const host = hostRef.current;
        if (sim.length === 0 || !host) {
          cameraRef.current = { x: 0, y: 0, zoom: 1 };
          onZoomChange?.(100);
          wakeRef.current?.();
          return;
        }
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const item of sim) {
          if (item.x < minX) minX = item.x;
          if (item.x > maxX) maxX = item.x;
          if (item.y < minY) minY = item.y;
          if (item.y > maxY) maxY = item.y;
        }
        const spanW = Math.max(120, maxX - minX + 100);
        const spanH = Math.max(120, maxY - minY + 100);
        const fitZoom = Math.min(
          1.35,
          Math.max(0.35, Math.min((host.clientWidth - 40) / spanW, (host.clientHeight - 40) / spanH)),
        );
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        cameraRef.current = { x: -cx * fitZoom, y: -cy * fitZoom, zoom: fitZoom };
        onZoomChange?.(Math.round(fitZoom * 100));
        wakeRef.current?.();
      },
    };
    return () => {
      controlsRef.current = null;
    };
  }, [controlsRef, onZoomChange]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;

    let rafId = 0;
    let width = host.clientWidth || 390;
    let height = host.clientHeight || 500;

    const resize = () => {
      width = Math.max(120, host.clientWidth);
      height = Math.max(120, host.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      alphaRef.current = Math.max(alphaRef.current, 0.15);
    };

    resize();

    const stepPhysics = () => {
      const sim = simNodesRef.current;
      const n = sim.length;
      if (n === 0 || alphaRef.current < 0.008) return;

      const alpha = alphaRef.current;
      const nodeMap = new Map<string, SimNode>();
      for (const item of sim) nodeMap.set(item.id, item);

      const repulsion = n > 100 ? 2200 : 3400;
      for (let i = 0; i < n; i += 1) {
        const a = sim[i];
        for (let j = i + 1; j < n; j += 1) {
          const b = sim[j];
          const dx = b.x - a.x || 0.01;
          const dy = b.y - a.y || 0.01;
          const distSq = dx * dx + dy * dy + 32;
          if (distSq > 320_000) continue;
          const force = (repulsion * alpha) / distSq;
          const invDist = 1 / Math.sqrt(distSq);
          const fx = dx * invDist * force;
          const fy = dy * invDist * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      for (const edge of edgesRef.current) {
        const a = nodeMap.get(edge.source);
        const b = nodeMap.get(edge.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetDist = edge.kind === 'tag' ? 156 : 120;
        const k = edge.kind === 'tag' ? 0.01 : 0.036;
        const pull = (dist - targetDist) * k * alpha;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      for (const item of sim) {
        if (item === dragNodeRef.current) {
          item.vx = 0;
          item.vy = 0;
          continue;
        }
        if (item.id === focusNodeId) {
          item.x *= 0.85;
          item.y *= 0.85;
          item.vx = 0;
          item.vy = 0;
          continue;
        }
        item.vx -= item.x * 0.009 * alpha;
        item.vy -= item.y * 0.009 * alpha;
        item.vx *= 0.82;
        item.vy *= 0.82;
        item.x += item.vx;
        item.y += item.vy;
      }

      alphaRef.current *= 0.985;
    };

    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const sim = simNodesRef.current;
      const cam = cameraRef.current;
      const selected = selectedIdRef.current;
      const q = queryRef.current.trim().toLowerCase();

      const inkColor = readCssColor('--color-ink-700', '#3a4048');
      const mutedColor = readCssColor('--color-ink-400', '#646c79');
      const accentColor = readCssColor('--color-accent-500', '#0284c7');
      const jadeColor = readCssColor('--color-jade-500', '#10b981');
      const surfaceColor = readCssColor('--color-surface', '#ffffff');

      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.translate(width / 2 + cam.x, height / 2 + cam.y);
      ctx.scale(cam.zoom, cam.zoom);

      const nodeMap = new Map<string, SimNode>();
      for (const n of sim) nodeMap.set(n.id, n);

      const activeSet = new Set<string>();
      if (selected) {
        activeSet.add(selected);
        for (const e of edgesRef.current) {
          if (e.source === selected) activeSet.add(e.target);
          else if (e.target === selected) activeSet.add(e.source);
        }
      }

      // 最短路径集合
      const pathIds = visualsRef.current.pathNodeIds;
      const pathNodeSet = new Set(pathIds);
      const pathEdgeSet = new Set<string>();
      for (let i = 0; i + 1 < pathIds.length; i += 1) {
        const [u, v] = pathIds[i] < pathIds[i + 1] ? [pathIds[i], pathIds[i + 1]] : [pathIds[i + 1], pathIds[i]];
        pathEdgeSet.add(`${u}\0${v}`);
      }

      // 边
      for (const edge of edgesRef.current) {
        const a = nodeMap.get(edge.source);
        const b = nodeMap.get(edge.target);
        if (!a || !b) continue;
        const pairKey = edge.source < edge.target ? `${edge.source}\0${edge.target}` : `${edge.target}\0${edge.source}`;
        const onPath = pathEdgeSet.has(pairKey);
        const highlighted = onPath || (selected ? edge.source === selected || edge.target === selected : false);
        ctx.save();
        ctx.beginPath();
        if (edge.kind === 'tag') ctx.setLineDash([3, 3]);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = onPath
          ? '#d97706'
          : edge.kind === 'board'
            ? jadeColor
            : edge.kind === 'tag'
              ? mutedColor
              : accentColor;
        ctx.globalAlpha = onPath
          ? 0.95
          : selected
            ? highlighted
              ? 0.9
              : 0.08
            : pathIds.length > 1
              ? 0.14
              : edge.kind === 'tag'
                ? 0.28
                : 0.5;
        ctx.lineWidth = (onPath ? 2.6 : highlighted ? 2 : 1.1) / Math.max(0.6, cam.zoom);
        ctx.stroke();

        if (visualsRef.current.showArrows && edge.kind !== 'tag' && edge.directedFrom && edge.directedTo) {
          const fromNode = nodeMap.get(edge.directedFrom);
          const toNode = nodeMap.get(edge.directedTo);
          if (fromNode && toNode) {
            const drawArrow = (p1: SimNode, p2: SimNode) => {
              const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
              const tipX = p2.x - Math.cos(ang) * (p2.radius + 3);
              const tipY = p2.y - Math.sin(ang) * (p2.radius + 3);
              const size = Math.min(7, 5.5 / Math.max(0.6, cam.zoom));
              ctx.beginPath();
              ctx.moveTo(tipX, tipY);
              ctx.lineTo(tipX - size * Math.cos(ang - 0.45), tipY - size * Math.sin(ang - 0.45));
              ctx.lineTo(tipX - size * Math.cos(ang + 0.45), tipY - size * Math.sin(ang + 0.45));
              ctx.closePath();
              ctx.fillStyle = ctx.strokeStyle;
              ctx.fill();
            };
            drawArrow(fromNode, toNode);
            if (edge.bidirectional) drawArrow(toNode, fromNode);
          }
        }
        ctx.restore();
      }

      // 节点
      for (const node of sim) {
        const queryMatch = q ? node.label.toLowerCase().includes(q) : false;
        const isFocus = node.id === focusNodeId;
        const isSelected = node.id === selected;
        const isOnPath = pathNodeSet.has(node.id);
        const dimmed =
          (selected && !activeSet.has(node.id)) ||
          (q && !queryMatch && !isSelected) ||
          (pathIds.length > 1 && !isOnPath);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.18 : 1;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + (isSelected || queryMatch || isOnPath ? 2.5 : 0), 0, Math.PI * 2);
        ctx.fillStyle = isOnPath ? '#d97706' : isFocus ? accentColor : node.color;
        ctx.fill();
        ctx.lineWidth = isSelected || isFocus || queryMatch || isOnPath ? 2.4 / cam.zoom : 1.2 / cam.zoom;
        ctx.strokeStyle = surfaceColor;
        ctx.stroke();
        ctx.restore();
      }

      // 标签（带包围盒碰撞剔除）
      const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
      const labelOrder = [...sim].sort((a, b) => {
        const score = (n: SimNode) =>
          (n.id === selected ? 10000 : 0) +
          (n.id === focusNodeId ? 5000 : 0) +
          (q && n.label.toLowerCase().includes(q) ? 2000 : 0) +
          (selected && activeSet.has(n.id) ? 800 : 0) +
          n.degree * 10;
        return score(b) - score(a);
      });

      for (const node of labelOrder) {
        const queryMatch = q ? node.label.toLowerCase().includes(q) : false;
        const isFocus = node.id === focusNodeId;
        const isSelected = node.id === selected;
        const isNeighbor = Boolean(selected && activeSet.has(node.id));
        const isPriority = isSelected || isFocus || queryMatch || isNeighbor;
        const dimmed =
          (selected && !activeSet.has(node.id)) || (q && !queryMatch && !isSelected);
        const showLabel = isPriority || cam.zoom >= 0.85 || node.degree >= 2 || sim.length <= 28;
        if (!showLabel) continue;

        const fontSize = Math.max(10, 11.5 / Math.sqrt(cam.zoom));
        ctx.font = `${isSelected || isFocus ? 600 : 500} ${fontSize}px system-ui, sans-serif`;
        const shortLabel = node.label.length > 12 ? `${node.label.slice(0, 11)}…` : node.label;
        const textW = ctx.measureText(shortLabel).width;
        const padX = 5 / cam.zoom;
        const padY = 2.5 / cam.zoom;
        const yTop = node.y + node.radius + 4;
        const box = {
          x1: node.x - textW / 2 - padX,
          y1: yTop - padY,
          x2: node.x + textW / 2 + padX,
          y2: yTop + fontSize + padY,
        };
        if (
          !isSelected &&
          !isFocus &&
          placedBoxes.some(
            (other) =>
              !(box.x2 < other.x1 || box.x1 > other.x2 || box.y2 < other.y1 || box.y1 > other.y2),
          )
        ) {
          continue;
        }
        placedBoxes.push(box);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.18 : 1;
        ctx.fillStyle = isSelected || isFocus || queryMatch ? inkColor : mutedColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(shortLabel, node.x, yTop);
        ctx.restore();
      }

      ctx.restore();
    };

    let running = false;
    const schedule = () => {
      if (running) return;
      running = true;
      rafId = window.requestAnimationFrame(tick);
    };
    const tick = () => {
      running = false;
      stepPhysics();
      draw();
      if (
        (simNodesRef.current.length > 0 && alphaRef.current >= 0.008) ||
        dragNodeRef.current !== null ||
        panRef.current !== null ||
        pinchRef.current !== null
      ) {
        schedule();
      }
    };
    wakeRef.current = schedule;
    schedule();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      resize();
      schedule();
    }) : null;
    ro?.observe(host);

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      cameraRef.current.zoom = Math.min(3, Math.max(0.3, cameraRef.current.zoom * factor));
      onZoomChangeRef.current?.(Math.round(cameraRef.current.zoom * 100));
      schedule();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      if (wakeRef.current === schedule) wakeRef.current = null;
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [focusNodeId, themeKey]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const cam = cameraRef.current;
    return {
      x: (clientX - rect.left - rect.width / 2 - cam.x) / cam.zoom,
      y: (clientY - rect.top - rect.height / 2 - cam.y) / cam.zoom,
    };
  };

  const hitTestNode = (wx: number, wy: number): SimNode | null => {
    const sim = simNodesRef.current;
    const zoom = Math.max(0.5, cameraRef.current.zoom);
    const hitPad = 14 / zoom; // 触控友好热区
    for (let i = sim.length - 1; i >= 0; i -= 1) {
      const node = sim[i];
      const dx = wx - node.x;
      const dy = wy - node.y;
      const r = node.radius + hitPad;
      if (dx * dx + dy * dy <= r * r) return node;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      // 切换为双指捏合缩放
      dragNodeRef.current = null;
      panRef.current = null;
      dragMetaRef.current = null;
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      pinchRef.current = {
        dist,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        zoom: cameraRef.current.zoom,
        camX: cameraRef.current.x,
        camY: cameraRef.current.y,
      };
      wakeRef.current?.();
      return;
    }

    if (activePointersRef.current.size === 1) {
      const { x, y } = screenToWorld(e.clientX, e.clientY);
      const hit = hitTestNode(x, y);
      if (hit) {
        dragNodeRef.current = hit;
        dragMetaRef.current = { startX: e.clientX, startY: e.clientY, moved: false };
        alphaRef.current = Math.max(alphaRef.current, 0.2);
      } else {
        panRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          camX: cameraRef.current.x,
          camY: cameraRef.current.y,
          moved: false,
        };
      }
      wakeRef.current?.();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size >= 2 && pinchRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const nextZoom = Math.min(3, Math.max(0.3, pinchRef.current.zoom * (dist / pinchRef.current.dist)));
      cameraRef.current.zoom = nextZoom;
      cameraRef.current.x = pinchRef.current.camX + (midX - pinchRef.current.midX);
      cameraRef.current.y = pinchRef.current.camY + (midY - pinchRef.current.midY);
      onZoomChangeRef.current?.(Math.round(nextZoom * 100));
      wakeRef.current?.();
      return;
    }

    if (dragNodeRef.current && dragMetaRef.current) {
      const dist = Math.hypot(
        e.clientX - dragMetaRef.current.startX,
        e.clientY - dragMetaRef.current.startY,
      );
      if (dist >= 8) dragMetaRef.current.moved = true;
      const { x, y } = screenToWorld(e.clientX, e.clientY);
      dragNodeRef.current.x = x;
      dragNodeRef.current.y = y;
      alphaRef.current = Math.max(alphaRef.current, 0.25);
      wakeRef.current?.();
      return;
    }

    if (panRef.current) {
      const dx = e.clientX - panRef.current.startX;
      const dy = e.clientY - panRef.current.startY;
      if (Math.hypot(dx, dy) >= 8) panRef.current.moved = true;
      cameraRef.current.x = panRef.current.camX + dx;
      cameraRef.current.y = panRef.current.camY + dy;
      wakeRef.current?.();
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasTapNode = dragNodeRef.current && dragMetaRef.current && !dragMetaRef.current.moved
      ? dragNodeRef.current
      : null;
    const wasTapBlank = panRef.current && !panRef.current.moved;

    activePointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* ignore */
    }

    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      dragNodeRef.current = null;
      dragMetaRef.current = null;
      panRef.current = null;
      if (e.type === 'pointerup') {
        if (wasTapNode) {
          onSelectNodeRef.current(wasTapNode.id);
        } else if (wasTapBlank) {
          onSelectNodeRef.current(null);
        }
      }
    }
    wakeRef.current?.();
  };

  return (
    <div ref={hostRef} className="relative h-full w-full flex-1 overflow-hidden">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        style={{ touchAction: 'none' }}
        className="block h-full w-full select-none"
      />
    </div>
  );
}
