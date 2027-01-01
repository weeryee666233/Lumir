/**
 * 60fps Canvas2D 交互式知识图谱（全局图谱 `GraphView` + 编辑器内嵌局部图谱 `LocalGraphMini`）。
 *
 * - 零额外第三方图库依赖：内置阻尼力导向物理引擎（电荷斥力 + 弹簧引力 + 中心重力），稳定后自动休眠零 CPU；
 * - 聚合四类知识边：正文 `[[双链]]` / `![[全文内嵌]]`、白板关系连线（BoardEdge）、交互卡读写绑定、以及可选同 `#标签` 共现；
 * - 支持滚轮缩放、拖拽平移、拖动单个节点固定、按主库/孤立卡/搜索词高亮筛选，点击节点直开右侧 Side-Peek。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import {
  findShortestGraphPath,
  selectKnowledgeGraph,
  selectTagCounts,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from '@lumir/core/domain/selectors';

type GraphColorBy = 'library' | 'tag' | 'type';

interface SimNode extends KnowledgeGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx?: number;
  fy?: number;
  radius: number;
  color: string;
}

const LIB_PALETTE = [
  '#0284c7', // glacier blue
  '#059669', // jade
  '#d97706', // amber
  '#7c3aed', // violet
  '#e11d48', // rose
  '#0d9488', // teal
  '#4f46e5', // indigo
  '#ea580c', // orange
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
  const [libraryFilter, setLibraryFilter] = useState<string>(initialLibraryId ?? '');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [colorBy, setColorBy] = useState<GraphColorBy>('library');
  const [includeTagEdges, setIncludeTagEdges] = useState(false);
  const [showOrphans, setShowOrphans] = useState(true);
  const [showArrows, setShowArrows] = useState(true);
  const [repulsionScale, setRepulsionScale] = useState(1);
  const [linkDistScale, setLinkDistScale] = useState(1);
  const [paused, setPaused] = useState(false);
  const [pathEndpoints, setPathEndpoints] = useState<[string] | [string, string] | []>([]);
  const [search, setSearch] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const displayMenuRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<{ zoomBy: (factor: number) => void; resetZoom100: () => void; resetFit: () => void; unpinAll: () => void } | null>(null);
  const [zoomPct, setZoomPct] = useState(100);
  const allTags = useMemo(() => selectTagCounts(state.db).slice(0, 40), [state.db]);

  useEffect(() => {
    if (initialLibraryId !== undefined) {
      setLibraryFilter(initialLibraryId ?? '');
    }
  }, [initialLibraryId]);

  useEffect(() => {
    if (!displayMenuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (displayMenuRef.current && !displayMenuRef.current.contains(event.target as Node)) {
        setDisplayMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [displayMenuOpen]);

  const graph = useMemo(
    () =>
      selectKnowledgeGraph(state.db, {
        libraryId: libraryFilter || null,
        tagFilter: tagFilter || null,
        includeTagEdges,
        maxNodes: 260,
      }),
    [state.db, libraryFilter, tagFilter, includeTagEdges],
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

  const hoveredNode = useMemo(
    () => filteredGraph.nodes.find((n) => n.id === hoveredId) ?? null,
    [filteredGraph.nodes, hoveredId],
  );

  return (
    <section
      aria-label="知识图谱"
      data-graph-view="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      <div className="relative flex min-h-0 flex-1 overflow-hidden bg-stage">
        {/* 方案 A：知识图谱检索与筛选悬浮条收归画布左上角，与右下角缩放、左下角图例呼应 */}
        <div className="absolute left-3 top-3 z-20 flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface/92 p-1 shadow-card backdrop-blur">
          <div className="flex h-7 items-center gap-1 rounded-lg border border-line-soft bg-paper/75 px-2">
            <Icon name="search" className="h-3 w-3 shrink-0 text-ink-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('高亮节点…', 'Highlight node…')}
              aria-label={t('高亮图谱节点', 'Highlight graph node')}
              className="w-24 bg-transparent text-[11.5px] text-ink-900 outline-none placeholder:text-ink-400"
            />
          </div>

          <select
            value={libraryFilter}
            onChange={(e) => setLibraryFilter(e.target.value)}
            aria-label={t('按主库筛选图谱', 'Filter graph by library')}
            className="h-7 cursor-pointer rounded-lg border border-line-soft bg-paper/75 px-2 text-[11.5px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="">{t('全部主库', 'All Libraries')}</option>
            {view.libraries.map((lib) => (
              <option key={lib.id} value={lib.id}>
                {lib.icon} {lib.title}
              </option>
            ))}
          </select>

          {allTags.length > 0 ? (
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              aria-label={t('按标签筛选图谱', 'Filter graph by tag')}
              className="h-7 max-w-[118px] cursor-pointer rounded-lg border border-line-soft bg-paper/75 px-2 text-[11.5px] text-ink-700 outline-none hover:border-line-strong"
            >
              <option value="">{t('# 全部标签', '# All Tags')}</option>
              {allTags.map((entry) => (
                <option key={entry.tag} value={entry.tag}>
                  #{entry.tag} ({entry.count})
                </option>
              ))}
            </select>
          ) : null}

          <select
            value={colorBy}
            onChange={(e) => setColorBy(e.target.value as GraphColorBy)}
            aria-label={t('节点着色方式', 'Color nodes by')}
            className="h-7 cursor-pointer rounded-lg border border-line-soft bg-paper/75 px-2 text-[11.5px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="library">{t('色板：主库', 'Color: Library')}</option>
            <option value="tag">{t('色板：#标签', 'Color: #Tag')}</option>
            <option value="type">{t('色板：形态/AI', 'Color: Type/AI')}</option>
          </select>

          <div ref={displayMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setDisplayMenuOpen((prev) => !prev)}
              aria-expanded={displayMenuOpen}
              className={cn(
                'press inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium transition-colors',
                displayMenuOpen || includeTagEdges || !showOrphans
                  ? 'border-accent-200 bg-accent-50 text-accent-700'
                  : 'border-line-soft bg-paper/75 text-ink-600 hover:border-line-strong hover:text-ink-950',
              )}
            >
              <span>{t('显示与物理', 'Display & Physics')}</span>
              <Icon name="chevronDown" className="h-3 w-3 opacity-65" />
            </button>

            {displayMenuOpen ? (
              <div className="animate-pop-in absolute right-0 top-full z-50 mt-1.5 w-60 space-y-1.5 rounded-xl border border-line bg-surface p-2.5 text-[12px] shadow-popover">
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-paper-deep">
                  <span className="text-ink-700">{t('显示孤立节点', 'Show orphans')}</span>
                  <input
                    type="checkbox"
                    checked={showOrphans}
                    onChange={(e) => setShowOrphans(e.target.checked)}
                    className="accent-accent-600"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-paper-deep">
                  <span className="text-ink-700">{t('#标签共现边', '#Tag co-occurrence edges')}</span>
                  <input
                    type="checkbox"
                    checked={includeTagEdges}
                    onChange={(e) => setIncludeTagEdges(e.target.checked)}
                    className="accent-accent-600"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-paper-deep">
                  <span className="text-ink-700">{t('有向关系箭头', 'Directional arrows')}</span>
                  <input
                    type="checkbox"
                    checked={showArrows}
                    onChange={(e) => setShowArrows(e.target.checked)}
                    className="accent-accent-600"
                  />
                </label>
                <div className="space-y-1.5 border-t border-line-soft px-2 pt-2">
                  <label className="block text-[11px] text-ink-500">
                    {t('斥力强度', 'Repulsion')} ({Math.round(repulsionScale * 100)}%)
                    <input
                      type="range"
                      min={0.4}
                      max={2.2}
                      step={0.1}
                      value={repulsionScale}
                      onChange={(e) => setRepulsionScale(Number(e.target.value))}
                      className="mt-0.5 w-full accent-accent-600"
                    />
                  </label>
                  <label className="block text-[11px] text-ink-500">
                    {t('连线间距', 'Link distance')} ({Math.round(linkDistScale * 100)}%)
                    <input
                      type="range"
                      min={0.6}
                      max={2.0}
                      step={0.1}
                      value={linkDistScale}
                      onChange={(e) => setLinkDistScale(Number(e.target.value))}
                      className="mt-0.5 w-full accent-accent-600"
                    />
                  </label>
                  <div className="flex items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setPaused((p) => !p)}
                      className="flex-1 rounded-md border border-line bg-paper px-2 py-1 text-[11px] text-ink-700 hover:bg-paper-deep"
                    >
                      {paused ? t('▶ 恢复物理', '▶ Resume') : t('⏸ 暂停物理', '⏸ Pause')}
                    </button>
                    <button
                      type="button"
                      onClick={() => controlsRef.current?.unpinAll()}
                      className="flex-1 rounded-md border border-line bg-paper px-2 py-1 text-[11px] text-ink-700 hover:bg-paper-deep"
                    >
                      {t('释放固定点', 'Unpin all')}
                    </button>
                  </div>
                </div>
                <div className="border-t border-line-soft px-2 pt-1.5 font-mono text-[10.5px] text-ink-400">
                  {t(
                    `${filteredGraph.nodes.length} 节点 · ${filteredGraph.edges.length} 边 · Shift+点两节点查最短路径`,
                    `${filteredGraph.nodes.length} nodes · ${filteredGraph.edges.length} edges · Shift+click two nodes for shortest path`,
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* 最短知识路径指示条 */}
        {pathEndpoints.length > 0 ? (
          <div className="absolute left-3 top-14 z-20 flex max-w-[520px] flex-wrap items-center gap-1.5 rounded-xl border border-amber-400/50 bg-surface/95 px-3 py-1.5 text-[11.5px] shadow-card backdrop-blur">
            <span className="font-semibold text-amber-700">{t('路径追踪：', 'Path: ')}</span>
            {pathEndpoints.length === 1 ? (
              <span className="text-ink-600">
                {t(
                  `已选起点「${filteredGraph.nodes.find((n) => n.id === pathEndpoints[0])?.label ?? ''}」，请 Shift+点击另一个目标节点…`,
                  `Start: "${filteredGraph.nodes.find((n) => n.id === pathEndpoints[0])?.label ?? ''}". Shift+click target node…`,
                )}
              </span>
            ) : shortestPathIds.length > 0 ? (
              <span className="truncate text-ink-800">
                {shortestPathIds
                  .map((id) => filteredGraph.nodes.find((n) => n.id === id)?.label ?? id)
                  .join(' → ')}
                {t(`（${shortestPathIds.length - 1} 跳）`, ` (${shortestPathIds.length - 1} hops)`)}
              </span>
            ) : (
              <span className="text-rose-600">{t('这两个节点之间暂无连通路径', 'No connecting path between these nodes')}</span>
            )}
            <button
              type="button"
              onClick={() => setPathEndpoints([])}
              className="ml-auto rounded px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-paper-deep hover:text-ink-900"
            >
              {t('清除', 'Clear')}
            </button>
          </div>
        ) : null}
        {filteredGraph.nodes.length === 0 ? (
          <div className="grid flex-1 place-items-center p-8">
            <EmptyState
              icon={<Icon name="graph" className="h-6 w-6" />}
              title={t('暂无可展示的图谱节点', 'No graph nodes to display')}
              description={t(
                '在正文中使用 [[双链]]、在白板里连线或使用 #标签，即可自动编织知识网络。',
                'Use [[links]], board connectors, or #tags to weave your knowledge graph.',
              )}
            />
          </div>
        ) : (
          <ForceGraphCanvas
            nodes={filteredGraph.nodes}
            edges={filteredGraph.edges}
            highlightQuery={search}
            colorBy={colorBy}
            showArrows={showArrows}
            repulsionScale={repulsionScale}
            linkDistScale={linkDistScale}
            paused={paused}
            pathNodeIds={shortestPathIds}
            themeKey={state.db.prefs.themeMode ?? 'light'}
            controlsRef={controlsRef}
            onZoomChange={setZoomPct}
            onHoverNode={setHoveredId}
            onClickNode={(cardId, shiftKey) => {
              if (shiftKey) {
                setPathEndpoints((prev) =>
                  prev.length === 1 && prev[0] !== cardId ? [prev[0], cardId] : [cardId],
                );
                return;
              }
              actions.openEditor(cardId, 'peek');
            }}
            onDoubleClickNode={(cardId) => actions.openEditor(cardId, 'full')}
          />
        )}

        {/* 右下角缩放与适配控件 */}
        {filteredGraph.nodes.length > 0 ? (
          <div className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-xl border border-line bg-surface/95 p-0.5 shadow-card backdrop-blur">
            <button
              type="button"
              aria-label={t('缩小图谱', 'Zoom out')}
              title={t('缩小', 'Zoom out')}
              onClick={() => controlsRef.current?.zoomBy(0.82)}
              className="press grid h-7 w-7 place-items-center rounded-lg font-mono text-caption text-ink-600 hover:bg-paper-deep hover:text-ink-950"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => controlsRef.current?.resetZoom100()}
              title={t('重置缩放至 100%', 'Reset zoom to 100%')}
              className="press min-w-[3rem] rounded-lg px-1 py-1 text-center font-mono text-[11px] tabular-nums text-ink-500 hover:bg-paper-deep hover:text-ink-900"
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              aria-label={t('放大图谱', 'Zoom in')}
              title={t('放大', 'Zoom in')}
              onClick={() => controlsRef.current?.zoomBy(1.22)}
              className="press grid h-7 w-7 place-items-center rounded-lg font-mono text-caption text-ink-600 hover:bg-paper-deep hover:text-ink-950"
            >
              +
            </button>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <button
              type="button"
              aria-label={t('适配全图', 'Fit graph')}
              title={t('重置视角并适配全部节点', 'Reset view and fit all nodes')}
              onClick={() => controlsRef.current?.resetFit()}
              className="press grid h-7 w-7 place-items-center rounded-lg text-ink-600 hover:bg-paper-deep hover:text-ink-950"
            >
              <Icon name="expand" className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* 左下角图例 */}
        <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-xl border border-line bg-surface/90 px-3 py-1.5 text-[11px] text-ink-500 shadow-hairline backdrop-blur">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 rounded bg-accent-500" /> {t('双链 / 内嵌', 'Links / Embeds')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 rounded bg-jade-500" /> {t('白板连线', 'Board edges')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 rounded border-t border-dashed border-ink-400" /> {t('#标签共现', '#Tag links')}
          </span>
        </div>

        {/* 右上角悬停节点详情 */}
        {hoveredNode ? (
          <div className="pointer-events-none absolute right-3 top-3 max-w-[260px] animate-pop-in rounded-xl border border-line bg-surface/95 px-3 py-2 shadow-popover backdrop-blur">
            <p className="truncate text-[12.5px] font-semibold text-ink-950">{hoveredNode.label}</p>
            <p className="mt-0.5 text-[11px] text-ink-400">
              {hoveredNode.libraryTitle} · {t(`${hoveredNode.degree} 条关联`, `${hoveredNode.degree} links`)}
            </p>
            {hoveredNode.tags.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {hoveredNode.tags.slice(0, 4).map((t) => (
                  <span
                    key={t}
                    className="rounded bg-accent-50 px-1.5 py-0.5 text-[10px] font-medium text-accent-700"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** 供编辑器底部 BacklinksPanel 嵌入的紧凑局部关系图（支持 1 / 2 / 3 跳深度动态切换）。 */
export function LocalGraphMini({
  cardId,
  onSelectCard,
}: {
  cardId: string;
  onSelectCard: (targetId: string) => void;
}) {
  const { state } = useApp();
  const [hops, setHops] = useState<1 | 2 | 3>(2);
  const graph = useMemo(() => {
    const direct = selectKnowledgeGraph(state.db, {
      focusCardId: cardId,
      includeTagEdges: false,
      maxHops: hops,
      maxNodes: hops === 3 ? 48 : 28,
    });
    if (direct.nodes.length > 1) return direct;
    return selectKnowledgeGraph(state.db, {
      focusCardId: cardId,
      includeTagEdges: true,
      maxHops: 1,
      maxNodes: 20,
    });
  }, [state.db, cardId, hops]);

  if (graph.nodes.length <= 1) return null;

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-line-soft bg-stage/60">
      <div className="flex items-center justify-between border-b border-line-soft bg-paper/70 px-3 py-1.5 text-[11px] text-ink-500">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-700">
          <Icon name="graph" className="h-3.5 w-3.5 text-accent-600" />
          局部图谱（{graph.nodes.length} 节点 · {graph.edges.length} 边）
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
              {h}跳
            </button>
          ))}
        </div>
      </div>
      <div className="relative h-[200px] w-full">
        <ForceGraphCanvas
          nodes={graph.nodes}
          edges={graph.edges}
          focusNodeId={cardId}
          showArrows
          themeKey={state.db.prefs.themeMode ?? 'light'}
          onClickNode={(id) => {
            if (id !== cardId) onSelectCard(id);
          }}
        />
      </div>
    </div>
  );
}

function ForceGraphCanvas({
  nodes,
  edges,
  focusNodeId,
  highlightQuery = '',
  colorBy = 'library',
  showArrows = true,
  repulsionScale = 1,
  linkDistScale = 1,
  paused = false,
  pathNodeIds = [],
  themeKey,
  controlsRef,
  onZoomChange,
  onHoverNode,
  onClickNode,
  onDoubleClickNode,
}: {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  focusNodeId?: string;
  highlightQuery?: string;
  colorBy?: GraphColorBy;
  showArrows?: boolean;
  repulsionScale?: number;
  linkDistScale?: number;
  paused?: boolean;
  pathNodeIds?: readonly string[];
  themeKey: string;
  controlsRef?: React.MutableRefObject<{ zoomBy: (factor: number) => void; resetZoom100: () => void; resetFit: () => void; unpinAll: () => void } | null>;
  onZoomChange?: (pct: number) => void;
  onHoverNode?: (id: string | null) => void;
  onClickNode: (id: string, shiftKey?: boolean) => void;
  onDoubleClickNode?: (id: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  const cameraRef = useRef({ x: 0, y: 0, zoom: 1 });
  const simNodesRef = useRef<SimNode[]>([]);
  const edgesRef = useRef<KnowledgeGraphEdge[]>(edges);
  const hoveredIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<SimNode | null>(null);
  const panRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(
    null,
  );
  const alphaRef = useRef(1);
  const queryRef = useRef(highlightQuery);
  queryRef.current = highlightQuery;
  const physicsRef = useRef({ showArrows, repulsionScale, linkDistScale, paused, pathNodeIds });
  physicsRef.current = { showArrows, repulsionScale, linkDistScale, paused, pathNodeIds };
  const wakeRef = useRef<(() => void) | null>(null);
  const labelBoxesRef = useRef<Array<{ node: SimNode; x1: number; y1: number; x2: number; y2: number }>>([]);
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  // 重建物理节点
  useEffect(() => {
    const colorMap = new Map<string, number>();
    const prevById = new Map(simNodesRef.current.map((n) => [n.id, n]));
    const count = Math.max(1, nodes.length);
    const radiusScale = Math.min(260, 65 + Math.sqrt(count) * 26);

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
        ...(prev?.fx !== undefined ? { fx: prev.fx, fy: prev.fy } : {}),
        radius: isCenter ? 9 : Math.min(11, 4.5 + Math.sqrt(n.degree) * 1.8),
        color: colorForLibrary(colorKey, colorMap),
      };
    });
    edgesRef.current = edges;
    alphaRef.current = 1;
    wakeRef.current?.();
  }, [nodes, edges, focusNodeId, colorBy]);

  useEffect(() => {
    alphaRef.current = Math.max(alphaRef.current, 0.35);
    wakeRef.current?.();
  }, [highlightQuery, showArrows, repulsionScale, linkDistScale, paused, pathNodeIds]);

  useEffect(() => {
    if (!controlsRef) return;
    controlsRef.current = {
      zoomBy: (factor: number) => {
        cameraRef.current.zoom = Math.min(3, Math.max(0.3, cameraRef.current.zoom * factor));
        onZoomChange?.(Math.round(cameraRef.current.zoom * 100));
        wakeRef.current?.();
      },
      resetZoom100: () => {
        const cur = cameraRef.current;
        const scale = cur.zoom > 0 ? 1 / cur.zoom : 1;
        cameraRef.current = { x: cur.x * scale, y: cur.y * scale, zoom: 1 };
        onZoomChange?.(100);
        wakeRef.current?.();
      },
      unpinAll: () => {
        for (const n of simNodesRef.current) {
          delete n.fx;
          delete n.fy;
        }
        alphaRef.current = 0.8;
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
        const spanW = Math.max(120, maxX - minX + 120);
        const spanH = Math.max(120, maxY - minY + 120);
        const fitZoom = Math.min(
          1.35,
          Math.max(0.4, Math.min((host.clientWidth - 48) / spanW, (host.clientHeight - 48) / spanH)),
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
    let width = host.clientWidth || 640;
    let height = host.clientHeight || 420;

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
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    const stepPhysics = () => {
      const sim = simNodesRef.current;
      const n = sim.length;
      if (n === 0 || alphaRef.current < 0.008 || physicsRef.current.paused) return;

      const alpha = alphaRef.current;
      const nodeMap = new Map<string, SimNode>();
      for (const item of sim) nodeMap.set(item.id, item);

      // 斥力（支持用户调节斥力滑条）
      const repulsion = (n > 120 ? 2200 : 3800) * physicsRef.current.repulsionScale;
      for (let i = 0; i < n; i += 1) {
        const a = sim[i];
        for (let j = i + 1; j < n; j += 1) {
          const b = sim[j];
          const dx = b.x - a.x || 0.01;
          const dy = b.y - a.y || 0.01;
          const distSq = dx * dx + dy * dy + 32;
          if (distSq > 360_000) continue;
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

      // 边弹簧引力（支持用户调节连线距离滑条）
      const distMul = physicsRef.current.linkDistScale;
      for (const edge of edgesRef.current) {
        const a = nodeMap.get(edge.source);
        const b = nodeMap.get(edge.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetDist = (edge.kind === 'tag' ? 168 : 132) * distMul;
        const k = edge.kind === 'tag' ? 0.01 : 0.036;
        const pull = (dist - targetDist) * k * alpha;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      // 中心向心重力 + 固定节点支持 + 阻尼积分
      for (const item of sim) {
        if (item === dragNodeRef.current || (item.fx !== undefined && item.fy !== undefined)) {
          if (item.fx !== undefined && item.fy !== undefined && item !== dragNodeRef.current) {
            item.x = item.fx;
            item.y = item.fy;
          }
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
        item.vx -= item.x * 0.008 * alpha;
        item.vy -= item.y * 0.008 * alpha;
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
      const hovered = hoveredIdRef.current;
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

      // 计算悬停邻域，突出关联关系
      const activeSet = new Set<string>();
      if (hovered) {
        activeSet.add(hovered);
        for (const e of edgesRef.current) {
          if (e.source === hovered) activeSet.add(e.target);
          else if (e.target === hovered) activeSet.add(e.source);
        }
      }

      // 最短路径边集合（Shift+点击两节点）
      const pathIds = physicsRef.current.pathNodeIds;
      const pathNodeSet = new Set(pathIds);
      const pathEdgeSet = new Set<string>();
      for (let i = 0; i + 1 < pathIds.length; i += 1) {
        const [u, v] = pathIds[i] < pathIds[i + 1] ? [pathIds[i], pathIds[i + 1]] : [pathIds[i + 1], pathIds[i]];
        pathEdgeSet.add(`${u}\0${v}`);
      }

      // 1. 画边（支持有向箭头与最短路径高亮）
      for (const edge of edgesRef.current) {
        const a = nodeMap.get(edge.source);
        const b = nodeMap.get(edge.target);
        if (!a || !b) continue;
        const pairKey = edge.source < edge.target ? `${edge.source}\0${edge.target}` : `${edge.target}\0${edge.source}`;
        const onPath = pathEdgeSet.has(pairKey);
        const highlighted = onPath || (hovered ? edge.source === hovered || edge.target === hovered : false);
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
          : hovered
            ? highlighted
              ? 0.85
              : 0.08
            : pathIds.length > 1
              ? 0.14
              : edge.kind === 'tag'
                ? 0.28
                : 0.48;
        ctx.lineWidth = (onPath ? 2.6 : highlighted ? 1.8 : 1.1) / Math.max(0.6, cam.zoom);
        ctx.stroke();

        // 有向关系箭头
        if (physicsRef.current.showArrows && edge.kind !== 'tag' && edge.directedFrom && edge.directedTo) {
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

        if (highlighted && edge.label) {
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          ctx.globalAlpha = 0.92;
          ctx.font = `500 ${Math.max(9.5, 10.5 / Math.sqrt(cam.zoom))}px system-ui, sans-serif`;
          ctx.fillStyle = inkColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(edge.label, mx, my - 6 / Math.max(0.6, cam.zoom));
        }
        ctx.restore();
      }

      // 2. 先画全部节点圆点
      for (const node of sim) {
        const queryMatch = q ? node.label.toLowerCase().includes(q) : false;
        const isFocus = node.id === focusNodeId;
        const isHover = node.id === hovered;
        const isOnPath = pathNodeSet.has(node.id);
        const dimmed =
          (hovered && !activeSet.has(node.id)) ||
          (q && !queryMatch && !isHover) ||
          (pathIds.length > 1 && !isOnPath);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.2 : 1;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + (isHover || queryMatch || isOnPath ? 2.5 : 0), 0, Math.PI * 2);
        ctx.fillStyle = isOnPath ? '#d97706' : isFocus ? accentColor : node.color;
        ctx.fill();
        ctx.lineWidth = isHover || isFocus || queryMatch || isOnPath ? 2.2 / cam.zoom : 1.2 / cam.zoom;
        ctx.strokeStyle = surfaceColor;
        ctx.stroke();
        ctx.restore();
      }

      // 3. 按优先级绘制标题并做屏幕包围盒碰撞剔除，彻底避免中心节点文字重叠
      const placedBoxes: Array<{ node: SimNode; x1: number; y1: number; x2: number; y2: number }> = [];
      const labelOrder = [...sim].sort((a, b) => {
        const score = (n: SimNode) =>
          (n.id === hovered ? 10000 : 0) +
          (n.id === focusNodeId ? 5000 : 0) +
          (q && n.label.toLowerCase().includes(q) ? 2000 : 0) +
          n.degree * 10;
        return score(b) - score(a);
      });

      for (const node of labelOrder) {
        const queryMatch = q ? node.label.toLowerCase().includes(q) : false;
        const isFocus = node.id === focusNodeId;
        const isHover = node.id === hovered;
        const isPriority = isHover || isFocus || queryMatch;
        const dimmed =
          (hovered && !activeSet.has(node.id)) || (q && !queryMatch && !isHover);
        const showLabel =
          isPriority || cam.zoom >= 0.85 || node.degree >= 2 || sim.length <= 30;
        if (!showLabel) continue;

        const fontSize = Math.max(10, 11.5 / Math.sqrt(cam.zoom));
        ctx.font = `${isHover || isFocus ? 600 : 500} ${fontSize}px system-ui, sans-serif`;
        const shortLabel = node.label.length > 14 ? `${node.label.slice(0, 13)}…` : node.label;
        const textW = ctx.measureText(shortLabel).width;
        const padX = 6 / cam.zoom;
        const padY = 3 / cam.zoom;
        const yTop = node.y + node.radius + 4;
        const box = {
          node,
          x1: node.x - textW / 2 - padX,
          y1: yTop - padY,
          x2: node.x + textW / 2 + padX,
          y2: yTop + fontSize + padY,
        };
        if (
          !isPriority &&
          placedBoxes.some(
            (other) =>
              !(box.x2 < other.x1 || box.x1 > other.x2 || box.y2 < other.y1 || box.y1 > other.y2),
          )
        ) {
          continue;
        }
        placedBoxes.push(box);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.2 : 1;
        ctx.fillStyle = isPriority ? inkColor : mutedColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(shortLabel, node.x, yTop);
        ctx.restore();
      }
      labelBoxesRef.current = placedBoxes;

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
        panRef.current !== null
      ) {
        schedule();
      }
    };
    wakeRef.current = schedule;
    schedule();

    const onResize = () => {
      resize();
      schedule();
    };
    ro?.disconnect();
    const ro2 = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    ro2?.observe(host);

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
      ro2?.disconnect();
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
    for (let i = sim.length - 1; i >= 0; i -= 1) {
      const node = sim[i];
      const dx = wx - node.x;
      const dy = wy - node.y;
      const hitR = node.radius + 10 / zoom;
      if (dx * dx + dy * dy <= hitR * hitR) return node;
    }
    const labels = labelBoxesRef.current;
    for (let i = labels.length - 1; i >= 0; i -= 1) {
      const box = labels[i];
      if (wx >= box.x1 && wx <= box.x2 && wy >= box.y1 && wy <= box.y2) {
        return box.node;
      }
    }
    return null;
  };

  const resetPointerState = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragNodeRef.current = null;
    panRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* ignore */
    }
    wakeRef.current?.();
  };

  return (
    <div ref={hostRef} className="relative h-full w-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const world = screenToWorld(e.clientX, e.clientY);
          const hit = hitTestNode(world.x, world.y);
          if (hit) {
            dragNodeRef.current = hit;
            alphaRef.current = Math.max(alphaRef.current, 0.35);
          }
          panRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: cameraRef.current.x,
            origY: cameraRef.current.y,
            moved: false,
          };
          wakeRef.current?.();
        }}
        onPointerMove={(e) => {
          const world = screenToWorld(e.clientX, e.clientY);
          if (dragNodeRef.current) {
            if (panRef.current) {
              const dist = Math.hypot(e.clientX - panRef.current.startX, e.clientY - panRef.current.startY);
              if (dist > 4) panRef.current.moved = true;
            }
            dragNodeRef.current.x = world.x;
            dragNodeRef.current.y = world.y;
            alphaRef.current = Math.max(alphaRef.current, 0.2);
            wakeRef.current?.();
            return;
          }
          if (panRef.current) {
            const dx = e.clientX - panRef.current.startX;
            const dy = e.clientY - panRef.current.startY;
            if (Math.hypot(dx, dy) > 4) panRef.current.moved = true;
            cameraRef.current.x = panRef.current.origX + dx;
            cameraRef.current.y = panRef.current.origY + dy;
            wakeRef.current?.();
            return;
          }
          const hit = hitTestNode(world.x, world.y);
          const nextId = hit?.id ?? null;
          if (hoveredIdRef.current !== nextId) {
            hoveredIdRef.current = nextId;
            onHoverNode?.(nextId);
            if (canvasRef.current) {
              canvasRef.current.style.cursor = nextId ? 'pointer' : 'grab';
            }
            wakeRef.current?.();
          }
        }}
        onPointerUp={(e) => {
          const dragged = dragNodeRef.current;
          const pan = panRef.current;
          if (dragged && pan && pan.moved) {
            // 拖动松手后固定该节点位置（Obsidian 风格 Pin-on-Drag）
            dragged.fx = dragged.x;
            dragged.fy = dragged.y;
          }
          resetPointerState(e);
          if (dragged && pan && !pan.moved) {
            onClickNode(dragged.id, e.shiftKey);
          }
        }}
        onPointerCancel={resetPointerState}
        onDoubleClick={(e) => {
          if (!onDoubleClickNode) return;
          const world = screenToWorld(e.clientX, e.clientY);
          const hit = hitTestNode(world.x, world.y);
          if (hit) {
            onDoubleClickNode(hit.id);
          }
        }}
        className="block h-full w-full cursor-grab active:cursor-grabbing"
      />
    </div>
  );
}
