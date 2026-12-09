/**
 * 双指捏合（pinch-to-zoom）+ 双指平移的手势层（白板 / 导图共用）。
 *
 * 为什么单独抽一层：
 * - 两个画布的相机模型不同（白板 `{x,y,zoom}`、导图 `{x,y,scale}`），但"两根手指的
 *   距离变化 → 缩放倍率、双指中点位移 → 平移"这件事完全一样，各写一套必然走样；
 * - 单指手势（白板：拖卡 / 拖分区 / 框选 / 平移；导图：平移）已经有自己的 pointer 逻辑，
 *   双指只在"第二根手指落下"时接管，结束后把控制权还给单指，不重写既有交互；
 * - 第二根手指可能落在卡片 / 节点上（它们先一步 `setPointerCapture`）。这里在 canvas 的
 *   **捕获阶段**监听原生 pointer 事件，第二根手指一落下就取消视图的单指会话并把两根手指
 *   的指针捕获收到画布上——否则手指一滑出卡片，move 事件就再也到不了画布。
 *
 * 坐标约定：回调里的 `centerX / centerY` 都是**画布内坐标**（已扣掉 canvas 的 client 矩形），
 * 视图直接用自己的 worldToScreen 逆变换换世界坐标即可；`scale` 是相对手势开始时的倍率
 * （未 clamp，由视图按各自的缩放范围收口）。
 *
 * 边界：
 * - 只跟踪触摸 / 触控笔，鼠标不参与（桌面用滚轮 / 触控板捏合，见各视图的 wheel 逻辑）；
 * - 落在 `ignoreSelector`（工具条 / 缩放按钮 / 可横滑胶囊条）上的手指不参与双指手势；
 * - 双指结束后必须等所有手指抬起，才会重新开始下一次双击手势——避免"抬手剩一指"又把画布拖一下。
 */

import { useEffect, useRef, type RefObject } from 'react';

export interface PinchStartInfo {
  /** 双指中点（画布内坐标） */
  centerX: number;
  centerY: number;
}

export interface PinchMoveInfo extends PinchStartInfo {
  /** 相对手势开始时的缩放倍率（>1 放大，<1 缩小；调用方自己 clamp） */
  scale: number;
}

export interface UsePinchZoomOptions {
  /** 手势监听的容器（画布根节点） */
  elementRef: RefObject<HTMLElement | null>;
  /** 双指按下时触发一次：视图在这里取消进行中的单指会话、记录相机基准值 */
  onStart: (info: PinchStartInfo) => void;
  /** 每次双指移动触发：`scale` 是相对开始时的倍率，中点是当前双指中点 */
  onMove: (info: PinchMoveInfo) => void;
  /** 双指手势结束（至少一根手指抬起）；视图在这里做 click 抑制 / 清理基准值 */
  onEnd: () => void;
  /** 落在这些元素上的手指不参与双指手势（默认 `[data-board-chrome]`） */
  ignoreSelector?: string;
  enabled?: boolean;
}

/** 双指初始距离太小（两指几乎叠在一起）时不启动，避免倍率除以 ~0 抖成天文数字 */
const MIN_PINCH_START_DISTANCE = 12;

interface PinchPointer {
  clientX: number;
  clientY: number;
}

interface PinchSession {
  /** 参与本次手势的两根手指（第三根手指不参与，抬手指时按 id 精确结束） */
  pointerIds: [number, number];
  startDistance: number;
}

export function usePinchZoom({
  elementRef,
  onStart,
  onMove,
  onEnd,
  ignoreSelector = '[data-board-chrome]',
  enabled = true,
}: UsePinchZoomOptions): { pinchingRef: RefObject<boolean> } {
  const pinchingRef = useRef(false);
  // 回调放 ref：监听只在挂载时绑定一次，视图每次 render 换新的闭包也不会解绑重绑
  const callbacksRef = useRef({ onStart, onMove, onEnd });
  callbacksRef.current = { onStart, onMove, onEnd };

  useEffect(() => {
    const element = elementRef.current;
    if (!element || !enabled) return;

    const pointers = new Map<number, PinchPointer>();
    const captured = new Set<number>();
    let session: PinchSession | null = null;

    const canvasPoint = (clientX: number, clientY: number) => {
      const rect = element.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    const pairOf = (ids: [number, number]): [PinchPointer, PinchPointer] | null => {
      const first = pointers.get(ids[0]);
      const second = pointers.get(ids[1]);
      return first && second ? [first, second] : null;
    };

    const beginSession = (firstId: number, secondId: number) => {
      const first = pointers.get(firstId);
      const second = pointers.get(secondId);
      if (!first || !second) return;
      const distance = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
      if (!Number.isFinite(distance) || distance < MIN_PINCH_START_DISTANCE) return;

      session = { pointerIds: [firstId, secondId], startDistance: distance };
      pinchingRef.current = true;

      // 双指都捕获到画布：第二根手指可能落在卡片上（卡片先捕获了指针），
      // 不重新捕获的话手指滑出卡片就收不到 move，捏合会在中途"卡住"。
      for (const pointerId of session.pointerIds) {
        try {
          element.setPointerCapture(pointerId);
          captured.add(pointerId);
        } catch {
          /* 某些合成事件没有活动指针；捕获失败不影响已有 move 派发 */
        }
      }

      const center = canvasPoint(
        (first.clientX + second.clientX) / 2,
        (first.clientY + second.clientY) / 2,
      );
      callbacksRef.current.onStart({ centerX: center.x, centerY: center.y });
    };

    const releaseCaptures = () => {
      for (const pointerId of captured) {
        if (element.hasPointerCapture(pointerId)) {
          element.releasePointerCapture(pointerId);
        }
      }
      captured.clear();
    };

    const endSession = () => {
      session = null;
      pinchingRef.current = false;
      releaseCaptures();
      callbacksRef.current.onEnd();
    };

    const handlePointerDown = (event: PointerEvent) => {
      // 鼠标与手写笔不参与双指捏合：桌面由滚轮负责，手写笔专用于书写与防误触
      if (event.pointerType === 'mouse' || event.pointerType === 'pen') return;
      const target = event.target as HTMLElement | null;
      if (ignoreSelector && typeof target?.closest === 'function' && target.closest(ignoreSelector)) {
        return;
      }
      pointers.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
      if (pointers.size === 2 && !session) {
        const ids = Array.from(pointers.keys());
        beginSession(ids[0], ids[1]);
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
      if (!session) return;
      const pair = pairOf(session.pointerIds);
      if (!pair) return;
      const [first, second] = pair;
      const distance = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
      if (!Number.isFinite(distance)) return;
      const center = canvasPoint(
        (first.clientX + second.clientX) / 2,
        (first.clientY + second.clientY) / 2,
      );
      callbacksRef.current.onMove({
        scale: distance / session.startDistance,
        centerX: center.x,
        centerY: center.y,
      });
    };

    const handlePointerEnd = (event: PointerEvent) => {
      const hadPointer = pointers.delete(event.pointerId);
      if (!hadPointer) return;
      captured.delete(event.pointerId);
      if (!session) return;
      // 结束的是参与手势的两根手指之一才算结束；第三根手指抬起不打断
      if (!session.pointerIds.includes(event.pointerId)) return;
      session = null;
      pinchingRef.current = false;
      releaseCaptures();
      callbacksRef.current.onEnd();
      // 还按着两根手指（三指换手）：重新起一次，避免"手势卡死到全部抬起"
      if (pointers.size >= 2) {
        const ids = Array.from(pointers.keys());
        beginSession(ids[0], ids[1]);
      }
    };

    // 捕获阶段：要在卡片 / 节点的 setPointerCapture 与 React 合成事件之前拿到第二根手指
    element.addEventListener('pointerdown', handlePointerDown, true);
    element.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('pointerup', handlePointerEnd, true);
    window.addEventListener('pointercancel', handlePointerEnd, true);

    return () => {
      element.removeEventListener('pointerdown', handlePointerDown, true);
      element.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('pointerup', handlePointerEnd, true);
      window.removeEventListener('pointercancel', handlePointerEnd, true);
      releaseCaptures();
      pointers.clear();
      session = null;
      pinchingRef.current = false;
    };
  }, [elementRef, enabled, ignoreSelector]);

  return { pinchingRef };
}