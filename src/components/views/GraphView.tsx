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
import {
  selectKnowledgeGraph,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from '@/domain/selectors';

interface SimNode extends KnowledgeGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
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
  const [libraryFilter, setLibraryFilter] = useState<string>(initialLibraryId ?? '');
  const [includeTagEdges, setIncludeTagEdges] = useState(false);
  const [showOrphans, setShowOrphans] = useState(true);
  const [search, setSearch] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const displayMenuRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<{ zoomBy: (factor: number) => void; resetFit: () => void } | null>(null);
  const [zoomPct, setZoomPct] = useState(100);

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
        includeTagEdges,
        maxNodes: 260,
      }),
    [state.db, libraryFilter, includeTagEdges],
  );

  const filteredGraph = useMemo(() => {
    const nodes = showOrphans ? graph.nodes : graph.nodes.filter((n) => !n.isOrphan);
    const idSet = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => idSet.has(e.source) && idSet.has(e.target));
    return { nodes, edges };
  }, [graph, showOrphans]);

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
              placeholder="高亮节点…"
              aria-label="高亮图谱节点"
              className="w-24 bg-transparent text-[11.5px] text-ink-900 outline-none placeholder:text-ink-400"
            />
          </div>

          <select
            value={libraryFilter}
            onChange={(e) => setLibraryFilter(e.target.value)}
            aria-label="按主库筛选图谱"
            className="h-7 cursor-pointer rounded-lg border border-line-soft bg-paper/75 px-2 text-[11.5px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="">全部主库</option>
            {view.libraries.map((lib) => (
              <option key={lib.id} value={lib.id}>
                {lib.icon} {lib.title}
              </option>
            ))}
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
              <span>显示</span>
              <Icon name="chevronDown" className="h-3 w-3 opacity-65" />
            </button>

            {displayMenuOpen ? (
              <div className="animate-pop-in absolute right-0 top-full z-50 mt-1.5 w-48 space-y-1 rounded-xl border border-line bg-surface p-2 text-[12px] shadow-popover">
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-paper-deep">
                  <span className="text-ink-700">显示孤立节点</span>
                  <input
                    type="checkbox"
                    checked={showOrphans}
                    onChange={(e) => setShowOrphans(e.target.checked)}
                    className="accent-accent-600"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-paper-deep">
                  <span className="text-ink-700">#标签共现边</span>
                  <input
                    type="checkbox"
                    checked={includeTagEdges}
                    onChange={(e) => setIncludeTagEdges(e.target.checked)}
                    className="accent-accent-600"
                  />
                </label>
                <div className="border-t border-line-soft px-2 pt-1.5 font-mono text-[10.5px] text-ink-400">
                  {filteredGraph.nodes.length} 节点 · {filteredGraph.edges.length} 关系边
                </div>
              </div>
            ) : null}
          </div>
        </div>
        {filteredGraph.nodes.length === 0 ? (
          <div className="grid flex-1 place-items-center p-8">
            <EmptyState
              icon={<Icon name="graph" className="h-6 w-6" />}
              title="暂无可展示的图谱节点"
              description="在正文中使用 [[双链]]、在白板里连线或使用 #标签，即可自动编织知识网络。"
            />
          </div>
        ) : (
          <ForceGraphCanvas
            nodes={filteredGraph.nodes}
            edges={filteredGraph.edges}
            highlightQuery={search}
            themeKey={state.db.prefs.themeMode ?? 'light'}
            controlsRef={controlsRef}
            onZoomChange={setZoomPct}
            onHoverNode={setHoveredId}
            onClickNode={(cardId) => actions.openEditor(cardId, 'peek')}
            onDoubleClickNode={(cardId) => actions.openEditor(cardId, 'full')}
          />
        )}

        {/* 右下角缩放与适配控件 */}
        {filteredGraph.nodes.length > 0 ? (
          <div className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-xl border border-line bg-surface/95 p-0.5 shadow-card backdrop-blur">
            <button
              type="button"
              aria-label="缩小图谱"
              title="缩小"
              onClick={() => controlsRef.current?.zoomBy(0.82)}
              className="press grid h-7 w-7 place-items-center rounded-lg font-mono text-caption text-ink-600 hover:bg-paper-deep hover:text-ink-950"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => controlsRef.current?.resetFit()}
              title="重置并适配全图"
              className="press min-w-[3rem] rounded-lg px-1 py-1 text-center font-mono text-[11px] tabular-nums text-ink-500 hover:bg-paper-deep hover:text-ink-900"
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              aria-label="放大图谱"
              title="放大"
              onClick={() => controlsRef.current?.zoomBy(1.22)}
              className="press grid h-7 w-7 place-items-center rounded-lg font-mono text-caption text-ink-600 hover:bg-paper-deep hover:text-ink-950"
            >
              +
            </button>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <button
              type="button"
              aria-label="适配全图"
              title="重置视角并适配全部节点"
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
            <span className="h-0.5 w-3.5 rounded bg-accent-500" /> 双链 / 内嵌
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 rounded bg-jade-500" /> 白板连线
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 rounded border-t border-dashed border-ink-400" /> #标签共现
          </span>
        </div>

        {/* 右上角悬停节点详情 */}
        {hoveredNode ? (
          <div className="pointer-events-none absolute right-3 top-3 max-w-[260px] animate-pop-in rounded-xl border border-line bg-surface/95 px-3 py-2 shadow-popover backdrop-blur">
            <p className="truncate text-[12.5px] font-semibold text-ink-950">{hoveredNode.label}</p>
            <p className="mt-0.5 text-[11px] text-ink-400">
              {hoveredNode.libraryTitle} · {hoveredNode.degree} 条关联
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

/** 供编辑器底部 BacklinksPanel 嵌入的紧凑局部关系图（1–2 跳邻域）。 */
export function LocalGraphMini({
  cardId,
  onSelectCard,
}: {
  cardId: string;
  onSelectCard: (targetId: string) => void;
}) {
  const { state } = useApp();
  const graph = useMemo(() => {
    const direct = selectKnowledgeGraph(state.db, {
      focusCardId: cardId,
      includeTagEdges: false,
      maxHops: 2,
      maxNodes: 28,
    });
    if (direct.nodes.length > 1) return direct;
    return selectKnowledgeGraph(state.db, {
      focusCardId: cardId,
      includeTagEdges: true,
      maxHops: 1,
      maxNodes: 20,
    });
  }, [state.db, cardId]);

  if (graph.nodes.length <= 1) return null;

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-line-soft bg-stage/60">
      <div className="flex items-center justify-between border-b border-line-soft bg-paper/70 px-3 py-1.5 text-[11px] text-ink-500">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-700">
          <Icon name="graph" className="h-3.5 w-3.5 text-accent-600" />
          局部关系图谱（{graph.nodes.length} 节点 · {graph.edges.length} 关联）
        </span>
        <span className="text-[10.5px] text-ink-400">点击节点侧栏打开</span>
      </div>
      <div className="relative h-[200px] w-full">
        <ForceGraphCanvas
          nodes={graph.nodes}
          edges={graph.edges}
          focusNodeId={cardId}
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
  themeKey: string;
  controlsRef?: React.MutableRefObject<{ zoomBy: (factor: number) => void; resetFit: () => void } | null>;
  onZoomChange?: (pct: number) => void;
  onHoverNode?: (id: string | null) => void;
  onClickNode: (id: string) => void;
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
  const wakeRef = useRef<(() => void) | null>(null);
  const labelBoxesRef = useRef<Array<{ node: SimNode; x1: number; y1: number; x2: number; y2: number }>>([]);
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  // 重建物理节点
  useEffect(() => {
    const libColors = new Map<string, number>();
    const prevById = new Map(simNodesRef.current.map((n) => [n.id, n]));
    const count = Math.max(1, nodes.length);
    const radiusScale = Math.min(260, 65 + Math.sqrt(count) * 26);

    simNodesRef.current = nodes.map((n, idx) => {
      const prev = prevById.get(n.id);
      const angle = (idx / count) * Math.PI * 2;
      const isCenter = n.id === focusNodeId;
      const r = isCenter ? 0 : radiusScale * (0.45 + ((idx * 37) % 100) / 140);
      return {
        ...n,
        x: prev ? prev.x : Math.cos(angle) * r,
        y: prev ? prev.y : Math.sin(angle) * r,
        vx: prev ? prev.vx * 0.3 : 0,
        vy: prev ? prev.vy * 0.3 : 0,
        radius: isCenter ? 9 : Math.min(11, 4.5 + Math.sqrt(n.degree) * 1.8),
        color: colorForLibrary(n.libraryId, libColors),
      };
    });
    edgesRef.current = edges;
    alphaRef.current = 1;
    wakeRef.current?.();
  }, [nodes, edges, focusNodeId]);

  useEffect(() => {
    wakeRef.current?.();
  }, [highlightQuery]);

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
      if (n === 0 || alphaRef.current < 0.008) return;

      const alpha = alphaRef.current;
      const nodeMap = new Map<string, SimNode>();
      for (const item of sim) nodeMap.set(item.id, item);

      // 斥力（加宽节点间距，避免标签挤成一团）
      const repulsion = n > 120 ? 2200 : 3800;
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

      // 边弹簧引力
      for (const edge of edgesRef.current) {
        const a = nodeMap.get(edge.source);
        const b = nodeMap.get(edge.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetDist = edge.kind === 'tag' ? 168 : 132;
        const k = edge.kind === 'tag' ? 0.01 : 0.036;
        const pull = (dist - targetDist) * k * alpha;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      // 中心向心重力 + 阻尼积分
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

      // 1. 画边
      for (const edge of edgesRef.current) {
        const a = nodeMap.get(edge.source);
        const b = nodeMap.get(edge.target);
        if (!a || !b) continue;
        const highlighted = hovered ? edge.source === hovered || edge.target === hovered : false;
        ctx.save();
        ctx.beginPath();
        if (edge.kind === 'tag') ctx.setLineDash([3, 3]);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle =
          edge.kind === 'board'
            ? jadeColor
            : edge.kind === 'tag'
              ? mutedColor
              : accentColor;
        ctx.globalAlpha = hovered ? (highlighted ? 0.85 : 0.08) : edge.kind === 'tag' ? 0.28 : 0.48;
        ctx.lineWidth = (highlighted ? 1.8 : 1.1) / Math.max(0.6, cam.zoom);
        ctx.stroke();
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
        const dimmed =
          (hovered && !activeSet.has(node.id)) || (q && !queryMatch && !isHover);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.2 : 1;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + (isHover || queryMatch ? 2 : 0), 0, Math.PI * 2);
        ctx.fillStyle = isFocus ? accentColor : node.color;
        ctx.fill();
        ctx.lineWidth = isHover || isFocus || queryMatch ? 2.2 / cam.zoom : 1.2 / cam.zoom;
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
          resetPointerState(e);
          if (dragged && pan && !pan.moved) {
            onClickNode(dragged.id);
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
