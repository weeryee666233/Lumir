/**
 * Heptabase 级白板交互小地图（BoardMinimap）：
 * - 实时缩略绘制白板全部 Section 分区、卡片、便签/传送门与当前视口框；
 * - 点击或拖拽视口框即可丝滑漫游超大无限画布；
 * - 所有元素标注 `data-board-chrome`，绝不触发画布底层平移或框选。
 */

import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { BoardTextNode, SectionColor } from '@lumir/core/domain/types';

export interface BoardMinimapSection {
  id: string;
  bounds: { x: number; y: number; width: number; height: number };
  color?: SectionColor;
}

export interface BoardMinimapCard {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: SectionColor;
  selected?: boolean;
}

export interface BoardMinimapProps {
  sections: readonly BoardMinimapSection[];
  cards: readonly BoardMinimapCard[];
  textNodes: readonly BoardTextNode[];
  camera: { x: number; y: number; zoom: number };
  viewport: { width: number; height: number };
  onNavigate: (nextX: number, nextY: number) => void;
  mapWidth?: number;
  mapHeight?: number;
}

const SEC_FILL: Record<SectionColor, string> = {
  slate: 'rgba(100, 116, 139, 0.16)',
  indigo: 'rgba(2, 132, 199, 0.16)',
  emerald: 'rgba(5, 150, 105, 0.16)',
  amber: 'rgba(217, 119, 6, 0.16)',
  rose: 'rgba(225, 29, 72, 0.16)',
};

const CARD_FILL: Record<SectionColor, string> = {
  slate: '#94a3b8',
  indigo: '#38bdf8',
  emerald: '#34d399',
  amber: '#fbbf24',
  rose: '#fb7185',
};

const DEFAULT_MAP_W = 176;
const DEFAULT_MAP_H = 112;
const MAP_PAD = 8;

export function BoardMinimap({
  sections,
  cards,
  textNodes,
  camera,
  viewport,
  onNavigate,
  mapWidth = DEFAULT_MAP_W,
  mapHeight = DEFAULT_MAP_H,
}: BoardMinimapProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);
  // 拖拽小地图期间锁定投影坐标系，避免视口移到边缘时反向撑大包围盒导致反馈抖动/漂移
  const dragProjectionRef = useRef<{ scale: number; offsetX: number; offsetY: number } | null>(null);

  // 计算画布世界包围盒（合并所有元素 + 当前视口）
  const vpWorldX = -camera.x / camera.zoom;
  const vpWorldY = -camera.y / camera.zoom;
  const vpWorldW = viewport.width / camera.zoom;
  const vpWorldH = viewport.height / camera.zoom;

  let minX = vpWorldX;
  let minY = vpWorldY;
  let maxX = vpWorldX + vpWorldW;
  let maxY = vpWorldY + vpWorldH;

  for (const s of sections) {
    minX = Math.min(minX, s.bounds.x);
    minY = Math.min(minY, s.bounds.y);
    maxX = Math.max(maxX, s.bounds.x + s.bounds.width);
    maxY = Math.max(maxY, s.bounds.y + s.bounds.height);
  }
  for (const c of cards) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x + c.width);
    maxY = Math.max(maxY, c.y + c.height);
  }
  for (const t of textNodes) {
    minX = Math.min(minX, t.posX);
    minY = Math.min(minY, t.posY);
    maxX = Math.max(maxX, t.posX + (t.width ?? 180));
    maxY = Math.max(maxY, t.posY + (t.height ?? 90));
  }

  const worldW = Math.max(400, maxX - minX + 120);
  const worldH = Math.max(300, maxY - minY + 120);
  const scale = Math.min((mapWidth - MAP_PAD * 2) / worldW, (mapHeight - MAP_PAD * 2) / worldH);
  const offsetX = MAP_PAD + ((mapWidth - MAP_PAD * 2) - worldW * scale) / 2 - (minX - 60) * scale;
  const offsetY = MAP_PAD + ((mapHeight - MAP_PAD * 2) - worldH * scale) / 2 - (minY - 60) * scale;

  const toMapX = (wx: number) => wx * scale + offsetX;
  const toMapY = (wy: number) => wy * scale + offsetY;

  const panToClient = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const proj = dragProjectionRef.current ?? { scale, offsetX, offsetY };
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const worldCenterX = (mx - proj.offsetX) / proj.scale;
    const worldCenterY = (my - proj.offsetY) / proj.scale;
    const nextCamX = viewport.width / 2 - worldCenterX * camera.zoom;
    const nextCamY = viewport.height / 2 - worldCenterY * camera.zoom;
    onNavigate(nextCamX, nextCamY);
  };

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    e.stopPropagation();
    draggingRef.current = true;
    dragProjectionRef.current = { scale, offsetX, offsetY };
    e.currentTarget.setPointerCapture(e.pointerId);
    panToClient(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    panToClient(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    draggingRef.current = false;
    dragProjectionRef.current = null;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div
      data-board-chrome
      className="pointer-events-auto overflow-hidden rounded-xl border border-line bg-surface/94 shadow-card backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <svg
        ref={svgRef}
        width={mapWidth}
        height={mapHeight}
        className="block touch-none cursor-crosshair select-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {sections.map((s) => (
          <rect
            key={s.id}
            x={toMapX(s.bounds.x)}
            y={toMapY(s.bounds.y)}
            width={Math.max(4, s.bounds.width * scale)}
            height={Math.max(4, s.bounds.height * scale)}
            rx={2}
            fill={SEC_FILL[s.color ?? 'slate']}
            stroke="rgba(100,116,139,0.4)"
            strokeWidth={0.7}
          />
        ))}
        {cards.map((c) => (
          <rect
            key={c.id}
            x={toMapX(c.x)}
            y={toMapY(c.y)}
            width={Math.max(3, c.width * scale)}
            height={Math.max(2.5, c.height * scale)}
            rx={1}
            fill={c.selected ? '#0284c7' : c.color ? CARD_FILL[c.color] : 'var(--color-ink-400, #64748b)'}
            opacity={c.selected ? 1 : 0.78}
          />
        ))}
        {textNodes.map((t) => (
          <rect
            key={t.id}
            x={toMapX(t.posX)}
            y={toMapY(t.posY)}
            width={Math.max(3, (t.width ?? 180) * scale)}
            height={Math.max(2.5, (t.height ?? 80) * scale)}
            rx={1}
            fill={t.kind === 'portal' ? '#7c3aed' : '#f59e0b'}
            opacity={0.85}
          />
        ))}
        {/* 当前视口矩形 */}
        <rect
          x={toMapX(vpWorldX)}
          y={toMapY(vpWorldY)}
          width={Math.max(8, vpWorldW * scale)}
          height={Math.max(6, vpWorldH * scale)}
          rx={2}
          fill="rgba(2, 132, 199, 0.12)"
          stroke="#0284c7"
          strokeWidth={1.3}
        />
      </svg>
    </div>
  );
}
