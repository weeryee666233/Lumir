/**
 * 白板自由墨迹层（v3.3）。
 *
 * - 笔画保存在世界坐标系里，与卡片 / Section 同步平移缩放（无限画布，不限正负坐标）；
 * - 持久化走旁路 `annotations` 仓库（key = `${viewId}#0`），不进 `replaceAll` 主快照；
 * - 支持钢笔 / 荧光笔 / 橡皮擦 / 仅手写笔防误触（开启后手指仍可直接拖画布与双指缩放）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAssetStore } from '@lumir/storage';
import { Icon } from '@lumir/ui/Icon';
import { cn } from '@lumir/ui/primitives';
import { newId } from '@lumir/core/lib/id';
import {
  HIGHLIGHTER_PALETTE,
  HIGHLIGHTER_SIZES,
  PEN_PALETTE,
  PEN_SIZES,
  compactInkPoints,
  hitTestStroke,
  hitTestStrokeSegment,
  strokeToSvgPath,
} from '@lumir/core/lib/ink';
import { BOARD_ZOOM_MIN } from '@lumir/core/domain/boardSemanticZoom';
import type { InkPoint, InkStroke, InkTool } from '@lumir/core/domain/types';

export type BoardInkMode = 'off' | 'pen' | 'highlighter' | 'eraser';

export interface BoardInkLayerProps {
  viewId: string;
  camera: { x: number; y: number; zoom: number };
  viewport?: { width: number; height: number };
  mode: BoardInkMode;
  onModeChange: (mode: BoardInkMode) => void;
}

export function BoardInkLayer({ viewId, camera, viewport, mode, onModeChange }: BoardInkLayerProps) {
  const [strokes, setStrokes] = useState<InkStroke[]>([]);
  const [liveStroke, setLiveStroke] = useState<InkStroke | null>(null);
  const [penColor, setPenColor] = useState(PEN_PALETTE[0].color);
  const [highlighterColor, setHighlighterColor] = useState(HIGHLIGHTER_PALETTE[0].color);
  const [penSize, setPenSize] = useState<number>(PEN_SIZES[1]);
  const [highlighterSize, setHighlighterSize] = useState<number>(HIGHLIGHTER_SIZES[1]);
  const [penOnly, setPenOnly] = useState(false);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const touchCountRef = useRef(0);
  const liveStrokeRef = useRef<InkStroke | null>(null);
  const eraserPrevRef = useRef<[number, number] | null>(null);
  const eraserDirtyRef = useRef(false);
  const strokesRef = useRef<InkStroke[]>([]);
  strokesRef.current = strokes;

  // 加载本白板的旁路墨迹层（page = 0），切视图时立即清空旧视图残留
  useEffect(() => {
    let cancelled = false;
    strokesRef.current = [];
    setStrokes([]);
    liveStrokeRef.current = null;
    setLiveStroke(null);
    activePointerIdRef.current = null;
    touchCountRef.current = 0;
    eraserPrevRef.current = null;
    eraserDirtyRef.current = false;
    void getAssetStore()
      .getPageStrokes(viewId, 0)
      .then((loaded) => {
        if (!cancelled) {
          strokesRef.current = loaded;
          setStrokes(loaded);
        }
      })
      .catch(() => {
        /* ignore load error */
      });
    return () => {
      cancelled = true;
    };
  }, [viewId]);

  // 退出画笔模式时重置指针/触摸计数，避免中断手势后计数残留锁死绘制
  useEffect(() => {
    if (mode === 'off') {
      if (eraserDirtyRef.current) {
        eraserDirtyRef.current = false;
        void getAssetStore().putPageStrokes(viewId, 0, strokesRef.current);
      }
      activePointerIdRef.current = null;
      touchCountRef.current = 0;
      liveStrokeRef.current = null;
      eraserPrevRef.current = null;
      setLiveStroke(null);
    }
  }, [mode, viewId]);

  const commitStrokes = useCallback(
    (next: InkStroke[]) => {
      strokesRef.current = next;
      setStrokes(next);
      void getAssetStore().putPageStrokes(viewId, 0, next);
    },
    [viewId],
  );

  const toWorldPoint = useCallback(
    (clientX: number, clientY: number, pressure: number): InkPoint | null => {
      const el = overlayRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const x = (clientX - rect.left - camera.x) / camera.zoom;
      const y = (clientY - rect.top - camera.y) / camera.zoom;
      const p = Number.isFinite(pressure) && pressure > 0 ? pressure : 0.5;
      return [x, y, p];
    },
    [camera.x, camera.y, camera.zoom],
  );

  const eraseAt = useCallback(
    (wx: number, wy: number) => {
      const radius = 14 / Math.max(BOARD_ZOOM_MIN, camera.zoom);
      const current = strokesRef.current;
      const prev = eraserPrevRef.current;
      const remaining = prev
        ? current.filter((stroke) => !hitTestStrokeSegment(stroke, prev[0], prev[1], wx, wy, radius))
        : current.filter((stroke) => !hitTestStroke(stroke, wx, wy, radius));
      eraserPrevRef.current = [wx, wy];
      if (remaining.length !== current.length) {
        strokesRef.current = remaining;
        eraserDirtyRef.current = true;
        setStrokes(remaining);
      }
    },
    [camera.zoom],
  );

  const activeColor = mode === 'highlighter' ? highlighterColor : penColor;
  const activeSize = mode === 'highlighter' ? highlighterSize : penSize;
  const palette = mode === 'highlighter' ? HIGHLIGHTER_PALETTE : PEN_PALETTE;

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (mode === 'off') return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (penOnly && event.pointerType === 'touch') return;

    if (event.pointerType === 'touch') {
      touchCountRef.current += 1;
      if (touchCountRef.current > 1) {
        liveStrokeRef.current = null;
        setLiveStroke(null);
        activePointerIdRef.current = null;
        return;
      }
    }

    event.stopPropagation();
    const pt = toWorldPoint(event.clientX, event.clientY, event.pressure);
    if (!pt) return;

    activePointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }

    if (mode === 'eraser') {
      eraserPrevRef.current = null;
      eraserDirtyRef.current = false;
      eraseAt(pt[0], pt[1]);
      return;
    }

    const tool: InkTool = mode === 'highlighter' ? 'highlighter' : 'pen';
    const created: InkStroke = {
      id: newId('st'),
      tool,
      color: activeColor,
      size: activeSize / Math.max(0.4, Math.sqrt(camera.zoom)),
      opacity: tool === 'highlighter' ? 0.34 : 1,
      points: [pt],
    };
    liveStrokeRef.current = created;
    setLiveStroke(created);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;
    event.stopPropagation();
    const native = event.nativeEvent;
    const samples =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [native];
    const eventsToProcess = samples.length > 0 ? samples : [native];

    if (mode === 'eraser') {
      for (const sample of eventsToProcess) {
        const pt = toWorldPoint(sample.clientX, sample.clientY, sample.pressure);
        if (pt) eraseAt(pt[0], pt[1]);
      }
      return;
    }

    const current = liveStrokeRef.current;
    if (!current) return;
    const nextPoints = [...current.points];
    for (const sample of eventsToProcess) {
      const pt = toWorldPoint(sample.clientX, sample.clientY, sample.pressure);
      if (pt) nextPoints.push(pt);
    }
    const updated: InkStroke = { ...current, points: nextPoints };
    liveStrokeRef.current = updated;
    setLiveStroke(updated);
  };

  const finishPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') {
      touchCountRef.current = Math.max(0, touchCountRef.current - 1);
    }
    if (activePointerIdRef.current !== event.pointerId) return;
    activePointerIdRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* ignore */
    }
    eraserPrevRef.current = null;
    if (eraserDirtyRef.current) {
      eraserDirtyRef.current = false;
      void getAssetStore().putPageStrokes(viewId, 0, strokesRef.current);
    }
    const current = liveStrokeRef.current;
    liveStrokeRef.current = null;
    setLiveStroke(null);
    if (current && current.points.length > 0) {
      const compacted: InkStroke = {
        ...current,
        points: compactInkPoints(current.points, 1.2),
      };
      if (compacted.points.length > 0) {
        commitStrokes([...strokesRef.current, compacted]);
      }
    }
  };

  const cancelPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') {
      touchCountRef.current = Math.max(0, touchCountRef.current - 1);
    }
    if (activePointerIdRef.current !== event.pointerId) return;
    activePointerIdRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* ignore */
    }
    eraserPrevRef.current = null;
    if (eraserDirtyRef.current) {
      eraserDirtyRef.current = false;
      void getAssetStore().putPageStrokes(viewId, 0, strokesRef.current);
    }
    liveStrokeRef.current = null;
    setLiveStroke(null);
  };

  const renderedPaths = useMemo(
    () =>
      strokes.map((stroke) => ({
        id: stroke.id,
        d: strokeToSvgPath(stroke, 1),
        color: stroke.color,
        opacity: stroke.opacity ?? (stroke.tool === 'highlighter' ? 0.34 : 1),
        multiply: stroke.tool === 'highlighter',
      })),
    [strokes],
  );

  const livePath = useMemo(() => (liveStroke ? strokeToSvgPath(liveStroke, 1) : ''), [liveStroke]);

  const svgGroupTransform = `translate(${camera.x} ${camera.y}) scale(${camera.zoom})`;

  return (
    <>
      {/* 世界坐标矢量墨迹层：全视口 SVG + 内部 <g> 变换，避免 Chromium/WebView2 对 1x1 CSS 变换层离屏裁剪或模糊光栅化 */}
      <svg
        aria-hidden="true"
        width={viewport && viewport.width > 0 ? viewport.width : undefined}
        height={viewport && viewport.height > 0 ? viewport.height : undefined}
        className="pointer-events-none absolute inset-0 z-[2] h-full w-full overflow-visible"
      >
        <g transform={svgGroupTransform}>
          {renderedPaths.map((item) => (
            <path
              key={item.id}
              d={item.d}
              fill={item.color}
              fillOpacity={item.opacity}
              style={item.multiply ? { mixBlendMode: 'multiply' } : undefined}
            />
          ))}
          {liveStroke && livePath ? (
            <path
              d={livePath}
              fill={liveStroke.color}
              fillOpacity={liveStroke.opacity ?? 1}
              style={liveStroke.tool === 'highlighter' ? { mixBlendMode: 'multiply' } : undefined}
            />
          ) : null}
        </g>
      </svg>

      {/* 交互书写遮罩：仅在开启画笔模式时拦截绘制指针；touchAction 恒为 none 以免仅笔模式下浏览器原生滚动吞掉双指缩放/单指平移 */}
      {mode !== 'off' ? (
        <div
          ref={overlayRef}
          data-board-ink-overlay="true"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={cancelPointer}
          style={{ touchAction: 'none' }}
          className={cn(
            'pointer-events-auto absolute inset-0 z-[3]',
            mode === 'eraser' ? 'cursor-cell' : 'cursor-crosshair',
          )}
        />
      ) : null}

      {/* 底部居中墨迹工具条（仅开启画笔模式时浮出） */}
      {mode !== 'off' ? (
        <div
          data-board-chrome
          onPointerDown={(event) => event.stopPropagation()}
          className="pointer-events-auto absolute bottom-14 left-1/2 z-[5] flex max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-2xl border border-line-strong bg-surface/96 px-2 py-1.5 shadow-float backdrop-blur-md"
        >
          {(
            [
              { id: 'pen', icon: 'pen', label: '钢笔' },
              { id: 'highlighter', icon: 'highlighter', label: '荧光笔' },
              { id: 'eraser', icon: 'eraser', label: '橡皮' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onModeChange(item.id)}
              aria-label={item.label}
              title={item.label}
              className={cn(
                'press grid h-8 w-8 place-items-center rounded-xl transition-colors',
                mode === item.id
                  ? 'bg-ink-900 text-white'
                  : 'text-ink-600 hover:bg-black/[0.06]',
              )}
            >
              <Icon name={item.icon} className="h-4 w-4" />
            </button>
          ))}

          {mode !== 'eraser' ? (
            <>
              <span className="mx-0.5 h-4 w-px bg-line" />
              {palette.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() =>
                    mode === 'highlighter' ? setHighlighterColor(c.color) : setPenColor(c.color)
                  }
                  aria-label={c.label}
                  className={cn(
                    'h-4 w-4 rounded-full border transition-transform',
                    activeColor === c.color
                      ? 'scale-115 border-ink-900 ring-2 ring-accent-200'
                      : 'border-black/15',
                  )}
                  style={{ backgroundColor: c.color }}
                />
              ))}
              {(mode === 'highlighter' ? HIGHLIGHTER_SIZES : PEN_SIZES).map((sz, idx) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => (mode === 'highlighter' ? setHighlighterSize(sz) : setPenSize(sz))}
                  aria-label={`笔宽 ${idx + 1}`}
                  className={cn(
                    'grid h-6 w-6 place-items-center rounded-md',
                    activeSize === sz ? 'bg-accent-100 text-accent-700' : 'text-ink-400 hover:bg-black/[0.05]',
                  )}
                >
                  <span
                    className="rounded-full bg-current"
                    style={{ width: `${4 + idx * 3}px`, height: `${4 + idx * 3}px` }}
                  />
                </button>
              ))}
            </>
          ) : null}

          <span className="mx-0.5 h-4 w-px bg-line" />
          <button
            type="button"
            onClick={() => setPenOnly((v) => !v)}
            title={penOnly ? '仅手写笔防误触已开启' : '点击开启仅手写笔防误触'}
            className={cn(
              'press rounded-lg px-2 py-1 text-micro font-medium',
              penOnly ? 'bg-accent-600 text-white' : 'bg-black/[0.05] text-ink-600',
            )}
          >
            {penOnly ? '仅笔' : '笔+触'}
          </button>
          <button
            type="button"
            disabled={strokes.length === 0}
            onClick={() => commitStrokes(strokes.slice(0, -1))}
            aria-label="撤销一笔"
            className="press grid h-7 w-7 place-items-center rounded-lg text-ink-600 hover:bg-black/[0.06] disabled:opacity-35"
          >
            <Icon name="undo" className="h-3.5 w-3.5" />
          </button>
          {strokes.length > 0 ? (
            <button
              type="button"
              onClick={() => commitStrokes([])}
              aria-label="清空墨迹"
              className="press grid h-7 w-7 place-items-center rounded-lg text-rose-500 hover:bg-rose-50"
            >
              <Icon name="trash" className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onModeChange('off')}
            className="press rounded-xl bg-ink-900 px-2.5 py-1 text-micro font-medium text-white"
          >
            完成
          </button>
        </div>
      ) : null}
    </>
  );
}
