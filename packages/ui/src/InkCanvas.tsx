/**
 * 通用手写画布组件 + 轻量矢量预览组件（v3.3）。
 *
 * 关键手写体验细节：
 * - `getCoalescedEvents()` 高频采样，减少快速连笔折角；
 * - **手写笔防误触（penOnly）**：开启后仅 `pointerType === 'pen'`（及桌面鼠标）触发绘制，
 *   手指触摸事件直接穿透给滚动与双指缩放；
 * - **多指自动中止**：即使用手指绘画，第二根手指落下也会取消未完成笔画，不留下杂线；
 * - 橡皮擦按整条笔画擦除（对象擦），干脆利落。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newId } from '@lumir/core/lib/id';
import {
  compactInkPoints,
  hitTestStroke,
  renderStrokesToCanvas,
  strokeToSvgPath,
} from '@lumir/core/lib/ink';
import type { InkPoint, InkStroke, InkTool } from '@lumir/core/domain/types';
import { cn } from './ui';

export type InkMode = 'pen' | 'highlighter' | 'eraser' | 'read';

export interface InkCanvasProps {
  /** 逻辑坐标系宽度（笔画坐标按此基准保存，缩放无关） */
  logicalWidth: number;
  /** 逻辑坐标系高度 */
  logicalHeight: number;
  /** 外部受控笔画数组 */
  strokes: readonly InkStroke[];
  /** 笔画变化回调（每次抬笔或擦除后触发） */
  onChange: (next: InkStroke[]) => void;
  /** 当前工具模式 */
  mode: InkMode;
  color: string;
  size: number;
  /** 防误触模式：true 时仅手写笔（与桌面鼠标）可画，手指触摸穿透滚动/缩放 */
  penOnly?: boolean;
  /** 是否允许接收指针事件（read 模式下自动穿透） */
  interactive?: boolean;
  /** 额外容器样式 */
  className?: string;
}

export function InkCanvas({
  logicalWidth,
  logicalHeight,
  strokes,
  onChange,
  mode,
  color,
  size,
  penOnly = false,
  interactive = true,
  className,
}: InkCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const touchCountRef = useRef(0);
  const activeStrokeRef = useRef<InkStroke | null>(null);
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [renderTick, setRenderTick] = useState(0);

  const canDraw = interactive && mode !== 'read';

  // 退出书写态时重置未完成笔画与触摸计数，避免 pointercancel/切模式后状态残留
  useEffect(() => {
    if (!canDraw) {
      activePointerIdRef.current = null;
      touchCountRef.current = 0;
      activeStrokeRef.current = null;
    }
  }, [canDraw]);

  // 重绘 2D canvas（支持 Retina / 高分屏 DPR）
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const scaleX = canvas.width / Math.max(1, logicalWidth);
    const scaleY = canvas.height / Math.max(1, logicalHeight);
    renderStrokesToCanvas(ctx, strokesRef.current, scaleX, scaleY);
    if (activeStrokeRef.current) {
      renderStrokesToCanvas(ctx, [activeStrokeRef.current], scaleX, scaleY);
    }
  }, [logicalWidth, logicalHeight]);

  useEffect(() => {
    redraw();
  }, [strokes, redraw, renderTick]);

  // 容器尺寸变化时重绘
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => redraw());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [redraw]);

  const toLogicalPoint = useCallback(
    (clientX: number, clientY: number, pressure: number): InkPoint | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const x = ((clientX - rect.left) / rect.width) * logicalWidth;
      const y = ((clientY - rect.top) / rect.height) * logicalHeight;
      const p = Number.isFinite(pressure) && pressure > 0 ? pressure : 0.5;
      return [x, y, p];
    },
    [logicalWidth, logicalHeight],
  );

  const eraseAt = useCallback((x: number, y: number) => {
    const current = strokesRef.current;
    const remaining = current.filter((stroke) => !hitTestStroke(stroke, x, y, 14));
    if (remaining.length !== current.length) {
      strokesRef.current = remaining;
      onChangeRef.current(remaining);
      redraw();
    }
  }, [redraw]);

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canDraw) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    // 防误触：仅笔模式下，忽略手指触摸（让浏览器处理滚动与双指缩放）
    if (penOnly && event.pointerType === 'touch') return;

    if (event.pointerType === 'touch') {
      touchCountRef.current += 1;
      // 双指落下 → 立刻取消正在画的笔画，把控制权交还双指缩放
      if (touchCountRef.current > 1) {
        activeStrokeRef.current = null;
        activePointerIdRef.current = null;
        redraw();
        return;
      }
    }

    event.stopPropagation();
    const point = toLogicalPoint(event.clientX, event.clientY, event.pressure);
    if (!point) return;

    activePointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* synthetic events */
    }

    if (mode === 'eraser') {
      eraseAt(point[0], point[1]);
      return;
    }

    const tool: InkTool = mode === 'highlighter' ? 'highlighter' : 'pen';
    activeStrokeRef.current = {
      id: newId('st'),
      tool,
      color,
      size,
      opacity: tool === 'highlighter' ? 0.34 : 1,
      points: [point],
    };
    redraw();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;
    event.stopPropagation();

    const native = event.nativeEvent;
    const samples =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [native];
    const eventsToProcess = samples.length > 0 ? samples : [native];

    if (mode === 'eraser') {
      for (const sample of eventsToProcess) {
        const pt = toLogicalPoint(sample.clientX, sample.clientY, sample.pressure);
        if (pt) eraseAt(pt[0], pt[1]);
      }
      return;
    }

    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    for (const sample of eventsToProcess) {
      const pt = toLogicalPoint(sample.clientX, sample.clientY, sample.pressure);
      if (pt) stroke.points.push(pt);
    }
    redraw();
  };

  const finishPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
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

    const stroke = activeStrokeRef.current;
    activeStrokeRef.current = null;
    if (stroke && stroke.points.length > 0) {
      const compacted: InkStroke = {
        ...stroke,
        points: compactInkPoints(stroke.points, stroke.tool === 'highlighter' ? 2 : 0.8),
      };
      if (compacted.points.length > 0) {
        const next = [...strokesRef.current, compacted];
        strokesRef.current = next;
        onChangeRef.current(next);
        setRenderTick((t) => t + 1);
      }
    }
    redraw();
  };

  const cancelPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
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
    activeStrokeRef.current = null;
    redraw();
  };

  return (
    <canvas
      ref={canvasRef}
      data-ink-canvas="true"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={cancelPointer}
      style={{
        // 仅笔模式或读态允许单指滚动/双指缩放；书写模式锁住 touch-action 防页面跟着跑
        touchAction: !canDraw || penOnly ? 'pan-x pan-y pinch-zoom' : 'none',
      }}
      className={cn(
        'block h-full w-full select-none',
        !canDraw && 'pointer-events-none',
        canDraw && mode === 'eraser' && 'cursor-cell',
        canDraw && mode !== 'eraser' && 'cursor-crosshair',
        className,
      )}
    />
  );
}

// ---------------------------------------------------------------------------
// 读态矢量预览（SVG，零 Canvas 内存占用，用于卡片流 / 白板 / 导图 / 看板预览）
// ---------------------------------------------------------------------------

export interface InkPreviewProps {
  strokes: readonly InkStroke[];
  width: number;
  height: number;
  className?: string;
}

export function InkPreview({ strokes, width, height, className }: InkPreviewProps) {
  const paths = useMemo(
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

  return (
    <svg
      viewBox={`0 0 ${Math.max(1, width)} ${Math.max(1, height)}`}
      className={cn('block h-auto w-full select-none', className)}
      role="img"
      aria-label="手写笔记预览"
    >
      {paths.map((item) => (
        <path
          key={item.id}
          d={item.d}
          fill={item.color}
          fillOpacity={item.opacity}
          style={item.multiply ? { mixBlendMode: 'multiply' } : undefined}
        />
      ))}
    </svg>
  );
}
