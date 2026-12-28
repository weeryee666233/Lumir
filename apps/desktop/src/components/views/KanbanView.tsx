/**
 * 看板视图：横向滚动的多列容器 + 列内紧凑卡片 + 拖动换列 / 同列排序 + 待办列。
 *
 * 布局取舍：
 * - 列宽固定 272px、横向滚动而不是压缩列宽：手机上"一屏一列半"能看清卡片，
 *   平板 820 宽能并排看到两列半，比把 3 列塞进 390 宽（每列 120px）可读得多；
 * - 每列自己纵向滚动，列头 / 待办进度 / 列底快速输入与「放入卡片」固定不滚走；
 * - 卡片不显示时间（结构视图里时间不参与"这张卡在讲什么"，省下的行高还给标题 / 摘要）；
 * - v8 加卡统一走伴随式卡片仓（`actions.openCardShelf`），支持从卡片仓拖拽到列上。
 *
 * 拖动（v10：降低误触 + 同列排序 + 多选一起拖）：
 * - **手机上不再用"横向位移 > 8px"直接起拖**：手指在卡片上左右滑首先是**横向滚动列容器**
 *   （查看其它列），不会被误判成换列；
 * - 真正拖动需要**按住 240ms 抬升**（scale 1.02 + 阴影 + 轻微震动），抬升后任意方向移动才进入拖拽；
 *   鼠标保留 6px 位移起拖（桌面没有横向滚动冲突）；
 * - 抬升 / 拖拽后给 document 挂**非 passive** touchmove，`preventDefault()` 抢在浏览器滚动之前，
 *   所以幽灵卡不会被 pointercancel 甩掉；未抬升时**不阻止**任何 touchmove，滚动保持原生；
 * - 拖动时计算目标列的**插入位置**（指针落在哪两张卡之间），画一条 2px 靛蓝落点线；
 *   松手 = 移动 / 同列排序，都调用同一个 `moveKanbanItems` 落库；
 * - 多选（长按 520ms）后按住任意已选卡片抬升拖动，会把所有已选卡片一起移动；
 *   长按已选卡片不会重置选择集；
 * - 长按 520ms 仍是多选：抬升只是"待拖"状态，按住不动到 520ms 就进多选；
 *   点击（< 8px 且未抬升 / 未长按）照常打开编辑器，拖拽结束 350ms 内吞掉补发的 click。
 *
 * 卡片内容统一交给 `<CardView variant="kanban" compact showDate={false} />`；
 * 看板只负责列容器、拖拽落位、列菜单与待办列状态。
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/app/store';
import { CardView } from '@/components/cards/CardView';
import { CARD_SHELF_DROP_EVENT, type CardShelfDropDetail } from '@/components/cards/CardShelf';
import { Icon } from '@/components/Icon';
import { Button, IconButton, Input, cn } from '@/components/ui';
import { selectKanbanColumns } from '@lumir/core/domain/selectors';
import { cardLabel, type Card, type WorkspaceView } from '@lumir/core/domain/types';

/**
 * 手机列宽 86%（一屏一列 + 下一列窄探出）；平板以上固定 272px（= 248 宽卡片 + 左右内边距 / 边框）。
 * 由列元素的 className 承载，不在 JS 里算宽度。
 */
const ADD_COLUMN_WIDTH = 220;

/** 入场 stagger：每项 32ms、最多 8 项（总延迟 ≤ 224ms，只做"轻微"的先后，不做长排队） */
const STAGGER_MS = 32;
const STAGGER_MAX_ITEMS = 8;
/** 入场波存活时长：最慢一项 = 224ms 延迟 + 210ms 动画，留余量后摘掉动画类 */
const ENTER_WAVE_MS = 520;
/** 换列落点脉冲：动画 380ms，留余量后摘掉脉冲类 */
const PULSE_MS = 420;

/** 鼠标起拖阈值（桌面没有横向滚动冲突，保留快速起拖） */
const MOUSE_DRAG_THRESHOLD = 6;
/** 按住多久抬升卡片（抬升后任意方向移动才进入拖拽；触屏唯一入口） */
const LIFT_AFTER_MS = 240;
/** 抬升后移动多少 px 进入拖拽（太小会抖，太大像卡住） */
const LIFT_MOVE_TOLERANCE = 4;
/** 未抬升时移动超过它 = 用户在滚动 / 点按：取消待拖与多选计时，交还原生滚动 */
const MOVE_TOLERANCE = 8;
/** 长按进入多选（与卡片 / 白板同一手感；看板抬升在 240ms，留出约 280ms 的"抬升后瞄准"窗口） */
const LONG_PRESS_MS = 520;
/** 拖拽结束后这段时间内的 click 视为手势副作用丢掉 */
const CLICK_SUPPRESS_MS = 350;
/** 拖动到容器左右边缘多少 px 内开始自动横移 */
const EDGE_SCROLL_ZONE = 56;
/** 自动横移每帧步长（px） */
const EDGE_SCROLL_STEP = 14;
/** 幽灵卡宽度（px） */
const GHOST_WIDTH = 200;
/** 列 `•••` 菜单宽度（px） */
const COLUMN_MENU_WIDTH = 224;

const staggerDelayMs = (index: number) => Math.min(index, STAGGER_MAX_ITEMS - 1) * STAGGER_MS;

export interface KanbanViewProps {
  activeView: WorkspaceView;
  viewActionsSlot?: ReactNode;
}

/** 一次拖拽会话：只记指针与命中信息，卡片数据在 dragPreview 里渲染幽灵卡 */
interface CardDragSession {
  itemId: string;
  cardId: string;
  /** 一起被拖动的视图项（多选时 > 1；按当前列内顺序） */
  itemIds: string[];
  columnKey: string;
  pointerId: number;
  pointerType: string;
  element: HTMLElement;
  startClientX: number;
  startClientY: number;
  label: string;
  /** 已进入拖拽（幽灵卡跟手） */
  active: boolean;
  /** 按住 240ms 后的"待拖"抬升态 */
  lifted: boolean;
  /** 已进入多选（520ms），此后不再进入拖拽 */
  longPressFired: boolean;
  /** 未抬升就移动了：本次手势交还原生滚动，不再进入拖拽 */
  aborted: boolean;
  /** 抬升计时器 */
  liftTimer: number | null;
  /** 多选计时器 */
  longPressTimer: number | null;
  /** 拖动过程中最近一次命中的列（pointerup 坐标缺失时兜底） */
  hoverColumnKey: string | null;
  /** 最近一次命中的插入位置：插在它前面（null = 列尾） */
  hoverBeforeItemId: string | null;
}

interface CardDragPreview {
  itemIds: string[];
  label: string;
  count: number;
  left: number;
  top: number;
}

/** 落点线：目标列 + 插在哪张卡前面 + 在列内滚动内容里的 y 坐标 */
interface KanbanDropIndicator {
  columnKey: string;
  beforeItemId: string | null;
  top: number;
}

export function KanbanView({ activeView, viewActionsSlot }: KanbanViewProps) {
  const { state, actions, view } = useApp();

  // 列定义与列内卡片都从领域层拿：`view.columns ?? DEFAULT_KANBAN_COLUMNS` 的兜底在 selector 里（memo 化避免拖拽时 60Hz 重建）
  const columns = useMemo(() => selectKanbanColumns(state.db, activeView.id), [state.db, activeView.id]);

  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnTitle, setNewColumnTitle] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const [filterIncompleteOnly, setFilterIncompleteOnly] = useState(false);
  const [wipDraft, setWipDraft] = useState('');

  // 入场波：activeView.id 变化时重新打开（切视图有入场感），波过了就不再给新挂载的卡片排队。
  // 用 useLayoutEffect 对齐而不是渲染期改状态：重播发生在浏览器绘制前，
  // 不会先画出一版没有动画的看板再补动画。
  const [enterViewId, setEnterViewId] = useState(activeView.id);
  const staggering = enterViewId === activeView.id;

  useLayoutEffect(() => {
    setEnterViewId(activeView.id);
    const timer = window.setTimeout(() => setEnterViewId(''), ENTER_WAVE_MS);
    return () => window.clearTimeout(timer);
  }, [activeView.id]);

  // 落点脉冲：目标列描边亮一下再淡掉，给"这张卡去哪了"一个不到半秒的提示。
  const [pulseColumn, setPulseColumn] = useState<string | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const pulseColumnRing = useCallback((columnKey: string) => {
    setPulseColumn(columnKey);
    if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => {
      pulseTimerRef.current = null;
      setPulseColumn(null);
    }, PULSE_MS);
  }, []);
  useEffect(
    () => () => {
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    },
    [],
  );

  // -------------------------------------------------------------------------
  // 待办列：列底快速输入 / 列头 in-place 重命名 / 列 ••• 菜单
  // -------------------------------------------------------------------------
  const [todoDrafts, setTodoDrafts] = useState<Record<string, string>>({});
  const [renamingColumn, setRenamingColumn] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameCancelRef = useRef(false);
  const renameDoneRef = useRef(false);

  const [columnMenu, setColumnMenu] = useState<{ key: string; style: CSSProperties } | null>(null);
  const columnMenuRef = useRef<HTMLDivElement | null>(null);
  const [confirmDeleteColumn, setConfirmDeleteColumn] = useState(false);

  // 切视图：列菜单 / 重命名 / 草稿都属于"当前视图"，换视图即收掉（草稿不跨视图串列）。
  useEffect(() => {
    setColumnMenu(null);
    setConfirmDeleteColumn(false);
    setRenamingColumn(null);
    setTodoDrafts({});
  }, [activeView.id]);

  // 列 ••• 菜单：点外部 / Esc / 页面滚动都关掉（菜单是 fixed 定位，滚动后锚点会飘）
  useEffect(() => {
    if (!columnMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (columnMenuRef.current && target && columnMenuRef.current.contains(target)) return;
      // 触发按钮自己交给 click 做 toggle，不在这里抢先关掉再重开
      if (target instanceof Element && target.closest('[data-column-menu-trigger]')) return;
      setColumnMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setColumnMenu(null);
    };
    const onViewportMove = (event: Event) => {
      const target = event.target;
      if (columnMenuRef.current && target instanceof Node && columnMenuRef.current.contains(target)) return;
      setColumnMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onViewportMove, true);
    window.addEventListener('wheel', onViewportMove, { capture: true, passive: true });
    window.addEventListener('resize', onViewportMove);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onViewportMove, true);
      window.removeEventListener('wheel', onViewportMove, { capture: true });
      window.removeEventListener('resize', onViewportMove);
    };
  }, [columnMenu]);

  const submitTodo = (columnKey: string) => {
    const title = (todoDrafts[columnKey] ?? '').trim();
    if (!title) return; // 空提交 no-op
    const col = columns.find((c) => c.key === columnKey);
    if (col?.todo) {
      actions.addKanbanTodo(activeView.id, columnKey, title);
    } else {
      actions.addKanbanCard(activeView.id, columnKey, title);
    }
    setTodoDrafts((previous) => ({ ...previous, [columnKey]: '' }));
    // 输入框不卸载、不 blur：清空后保持焦点，连续记卡片不用重新点
  };

  const startColumnRename = (columnKey: string) => {
    setColumnMenu(null);
    setConfirmDeleteColumn(false);
    renameCancelRef.current = false;
    renameDoneRef.current = false;
    setRenameValue(columnKey);
    setRenamingColumn(columnKey);
  };

  const commitColumnRename = () => {
    if (renameCancelRef.current) {
      // Esc 之后浏览器仍可能补一个 blur：只消费一次，不落库
      renameCancelRef.current = false;
      return;
    }
    if (renameDoneRef.current) return;
    const columnKey = renamingColumn;
    if (!columnKey) return;
    renameDoneRef.current = true;
    setRenamingColumn(null);
    const next = renameValue.trim();
    if (!next || next === columnKey) return;
    actions.renameViewColumn(activeView.id, columnKey, next);
  };

  const cancelColumnRename = () => {
    renameCancelRef.current = true;
    setRenamingColumn(null);
  };

  const toggleColumnMenu = (event: ReactMouseEvent<HTMLButtonElement>, columnKey: string) => {
    event.stopPropagation();
    if (columnMenu?.key === columnKey) {
      setColumnMenu(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const width = Math.min(COLUMN_MENU_WIDTH, window.innerWidth - 24);
    const right = Math.max(12, window.innerWidth - rect.right);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const maxHeight = Math.min(380, window.innerHeight - 32);
    const style: CSSProperties =
      spaceBelow < 280 && rect.top > 320
        ? { position: 'fixed', right, bottom: window.innerHeight - rect.top + 6, width, maxHeight, overflowY: 'auto' }
        : {
            position: 'fixed',
            right,
            top: Math.max(70, rect.bottom + 6),
            width,
            maxHeight,
            overflowY: 'auto',
          };
    setColumnMenu({ key: columnKey, style });
    setConfirmDeleteColumn(false);
  };

  const setColumnTodoKind = (columnKey: string, todo: boolean) => {
    actions.setKanbanColumnKind(activeView.id, columnKey, todo ? null : 'todo');
    setColumnMenu(null);
  };

  // -------------------------------------------------------------------------
  // 拖动 / 同列排序 / 多选一起拖（v10）
  // -------------------------------------------------------------------------
  const rootRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<CardDragSession | null>(null);
  const [dragPreview, setDragPreview] = useState<CardDragPreview | null>(null);
  const [dropTargetColumn, setDropTargetColumn] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<KanbanDropIndicator | null>(null);
  /** 抬升态（scale + 阴影），只影响被按住的那张卡 */
  const [liftedItemId, setLiftedItemId] = useState<string | null>(null);
  const suppressClickUntilRef = useRef(0);
  const autoScrollFrameRef = useRef<number | null>(null);
  const pointerClientRef = useRef<{ x: number; y: number } | null>(null);
  /**
   * 拦列内滚动用的 document 级 touchmove 监听（非 passive）。
   * 未抬升时不 preventDefault（横向 / 纵向滚动都交还原生）；
   * 抬升 / 拖拽后才拦，抢在浏览器派发 pointercancel 之前接管手势。
   */
  const touchMoveGuardRef = useRef<((event: TouchEvent) => void) | null>(null);
  /** 手机阶段条：当前停在第一列，用于高亮 */
  const [activeStage, setActiveStage] = useState<string>('');

  // 阶段条与列容器双向对齐：滚动时按"哪一列占据左上角"算当前阶段
  const handleTrackScroll = () => {
    const track = trackRef.current;
    if (!track) return;
    const trackLeft = track.getBoundingClientRect().left;
    let current = '';
    track.querySelectorAll<HTMLElement>('[data-kanban-column]').forEach((element) => {
      const rect = element.getBoundingClientRect();
      if (rect.left - trackLeft <= rect.width / 2) current = element.dataset.kanbanColumn ?? current;
    });
    if (current) setActiveStage((previous) => (previous === current ? previous : current));
  };

  /** 点阶段条：把目标列平滑滑到可视区左侧（用户不用自己滑着找）。 */
  const jumpToColumn = (columnKey: string) => {
    const track = trackRef.current;
    if (!track) return;
    const target = track.querySelector<HTMLElement>(`[data-kanban-column="${CSS.escape(columnKey)}"]`);
    if (!target) return;
    track.scrollTo({ left: target.offsetLeft - track.offsetLeft, behavior: 'smooth' });
    setActiveStage(columnKey);
  };

  // 首次进入 / 换视图：把当前阶段对齐到第一列
  useEffect(() => {
    setActiveStage(columns[0]?.key ?? '');
    trackRef.current?.scrollTo({ left: 0 });
  }, [activeView.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const suppressClicks = (duration = CLICK_SUPPRESS_MS) => {
    suppressClickUntilRef.current = Date.now() + duration;
  };

  const clearLongPress = (session: CardDragSession) => {
    if (session.longPressTimer !== null) {
      window.clearTimeout(session.longPressTimer);
      session.longPressTimer = null;
    }
  };

  const clearLiftTimer = (session: CardDragSession) => {
    if (session.liftTimer !== null) {
      window.clearTimeout(session.liftTimer);
      session.liftTimer = null;
    }
  };

  const stopAutoScroll = () => {
    if (autoScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(autoScrollFrameRef.current);
      autoScrollFrameRef.current = null;
    }
  };

  /** 拖到左右边缘时让列容器自己横移：手机上不用松手再滑一次列。 */
  const startAutoScroll = () => {
    if (autoScrollFrameRef.current !== null) return;
    const step = () => {
      const track = trackRef.current;
      const pointer = pointerClientRef.current;
      if (!track || !pointer) {
        autoScrollFrameRef.current = null;
        return;
      }
      const rect = track.getBoundingClientRect();
      let delta = 0;
      if (pointer.x < rect.left + EDGE_SCROLL_ZONE) delta = -EDGE_SCROLL_STEP;
      else if (pointer.x > rect.right - EDGE_SCROLL_ZONE) delta = EDGE_SCROLL_STEP;
      if (delta !== 0) track.scrollLeft += delta;
      autoScrollFrameRef.current = window.requestAnimationFrame(step);
    };
    autoScrollFrameRef.current = window.requestAnimationFrame(step);
  };

  const updatePreviewPosition = (clientX: number, clientY: number) => {
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const left = Math.min(
      Math.max(8, clientX - rect.left - GHOST_WIDTH / 2),
      Math.max(8, rect.width - GHOST_WIDTH - 8),
    );
    const top = Math.min(Math.max(8, clientY - rect.top - 26), Math.max(8, rect.height - 96));
    setDragPreview((previous) => (previous ? { ...previous, left, top } : previous));
  };

  /**
   * 纯计算落点：目标列 + 插在哪张卡前面 + 落点线在列内滚动内容里的 y。
   * 只统计**非本次拖动**的卡片；无命中列返回 key=null。
   */
  const resolveDropSlot = (
    clientX: number,
    clientY: number,
    session: CardDragSession,
  ): { key: string | null; beforeItemId: string | null; top: number } => {
    const under = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const hit = under?.closest('[data-kanban-column]') as HTMLElement | null;
    const key = hit?.dataset.kanbanColumn ?? null;
    if (!hit || !key) return { key: null, beforeItemId: null, top: 0 };
    const list = hit.querySelector<HTMLElement>('[data-kanban-cardlist]');
    if (!list) return { key, beforeItemId: null, top: 0 };
    const listRect = list.getBoundingClientRect();
    const dragged = new Set(session.itemIds);
    const candidates = Array.from(list.querySelectorAll<HTMLElement>('[data-kanban-card-item]')).filter(
      (element) => !dragged.has(element.dataset.kanbanCardItem ?? ''),
    );
    let beforeItemId: string | null = null;
    let gapClientY: number | null = null;
    for (const element of candidates) {
      const rect = element.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        beforeItemId = element.dataset.kanbanCardItem ?? null;
        gapClientY = rect.top;
        break;
      }
    }
    if (gapClientY === null) {
      const last = candidates[candidates.length - 1];
      gapClientY = last ? last.getBoundingClientRect().bottom : listRect.top;
    }
    const top = Math.max(0, Math.min(list.scrollHeight, gapClientY - listRect.top + list.scrollTop));
    return { key, beforeItemId, top };
  };

  /** 拖动中更新目标列高亮 + 落点线（状态） */
  const updateDropTarget = (clientX: number, clientY: number, session: CardDragSession) => {
    const slot = resolveDropSlot(clientX, clientY, session);
    session.hoverColumnKey = slot.key;
    session.hoverBeforeItemId = slot.beforeItemId;
    setDropTargetColumn(slot.key && slot.key !== session.columnKey ? slot.key : null);
    setDropIndicator(
      slot.key ? { columnKey: slot.key, beforeItemId: slot.beforeItemId, top: slot.top } : null,
    );
  };

  /** 进入拖拽：幽灵卡跟手、目标列高亮、边缘自动横移，并取消多选计时。 */
  const activateDrag = (session: CardDragSession, clientX: number, clientY: number) => {
    if (session.active) return;
    session.active = true;
    session.lifted = false;
    clearLiftTimer(session);
    clearLongPress(session);
    setLiftedItemId(null);
    suppressClicks(CLICK_SUPPRESS_MS + 150);
    pointerClientRef.current = { x: clientX, y: clientY };
    try {
      session.element.setPointerCapture(session.pointerId);
    } catch {
      /* 某些 WebView 不支持 pointer capture：继续用 pointermove 也能跟手 */
    }
    startAutoScroll();
    const root = rootRef.current;
    const rect = root?.getBoundingClientRect();
    const width = rect?.width ?? 390;
    setDragPreview({
      itemIds: session.itemIds,
      label: session.label,
      count: session.itemIds.length,
      left: Math.min(
        Math.max(8, clientX - (rect?.left ?? 0) - GHOST_WIDTH / 2),
        Math.max(8, width - GHOST_WIDTH - 8),
      ),
      top: Math.max(8, clientY - (rect?.top ?? 0) - 26),
    });
    updateDropTarget(clientX, clientY, session);
  };

  const detachTouchMoveGuard = () => {
    if (!touchMoveGuardRef.current) return;
    document.removeEventListener('touchmove', touchMoveGuardRef.current);
    touchMoveGuardRef.current = null;
  };

  /**
   * 挂非 passive touchmove 监听。
   * 关键：**未抬升时不 preventDefault** —— 手指左右滑依然滚动列容器（看其它列），
   * 不会被误判成拖卡；抬升 / 拖拽后才抢在浏览器滚动之前接管。
   */
  const attachTouchMoveGuard = () => {
    if (touchMoveGuardRef.current) return;
    const guard = (event: TouchEvent) => {
      const session = dragRef.current;
      if (!session || session.longPressFired || session.aborted) return;
      if (!session.active && !session.lifted) return;
      const touch = event.touches[0];
      if (!touch) return;
      if (event.cancelable) event.preventDefault();

      pointerClientRef.current = { x: touch.clientX, y: touch.clientY };
      if (!session.active) {
        const dx = touch.clientX - session.startClientX;
        const dy = touch.clientY - session.startClientY;
        if (Math.hypot(dx, dy) < LIFT_MOVE_TOLERANCE) return;
        activateDrag(session, touch.clientX, touch.clientY);
      }
      updatePreviewPosition(touch.clientX, touch.clientY);
      updateDropTarget(touch.clientX, touch.clientY, session);
    };
    document.addEventListener('touchmove', guard, { passive: false });
    touchMoveGuardRef.current = guard;
  };

  const hapticLift = () => {
    try {
      navigator.vibrate?.(10);
    } catch {
      /* 桌面 / 不支持震动的 WebView 忽略 */
    }
  };

  const beginCardPress = (
    event: ReactPointerEvent<HTMLDivElement>,
    entry: { item: { id: string }; card: Card },
    columnKey: string,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (dragRef.current) return;
    const target = event.target as HTMLElement;
    // 卡内按钮 / 输入 / 菜单 / 勾选框自己处理交互，不进入拖拽
    if (target.closest('button, a, input, textarea, select, label, [data-card-no-open]')) return;

    // 多选一起拖：按住的是已选卡片时，把当前视图里所有已选卡片一起带上
    const selectedSet = new Set(state.ui.selectedCardIds);
    const pressedSelected = selectedSet.has(entry.card.id);
    let itemIds: string[] = [entry.item.id];
    if (pressedSelected) {
      itemIds = columns
        .flatMap((column) => column.items)
        .filter(({ card }) => selectedSet.has(card.id))
        .map(({ item }) => item.id);
      if (!itemIds.includes(entry.item.id)) itemIds.unshift(entry.item.id);
    }

    const session: CardDragSession = {
      itemId: entry.item.id,
      cardId: entry.card.id,
      itemIds,
      columnKey,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      element: event.currentTarget,
      startClientX: event.clientX,
      startClientY: event.clientY,
      label: cardLabel(entry.card),
      active: false,
      lifted: false,
      longPressFired: false,
      aborted: false,
      liftTimer: null,
      longPressTimer: null,
      hoverColumnKey: null,
      hoverBeforeItemId: null,
    };
    dragRef.current = session;
    pointerClientRef.current = { x: event.clientX, y: event.clientY };
    suppressClickUntilRef.current = 0;

    if (event.pointerType !== 'mouse') {
      attachTouchMoveGuard();
      // 按住 240ms 抬升：触屏上"我要拖"的唯一明确信号（此前不抢滚动）
      session.liftTimer = window.setTimeout(() => {
        const active = dragRef.current;
        if (!active || active.itemId !== session.itemId || active.active || active.longPressFired) return;
        active.liftTimer = null;
        active.lifted = true;
        setLiftedItemId(active.itemId);
        try {
          active.element.setPointerCapture(active.pointerId);
        } catch {
          /* 忽略非活动指针 */
        }
        hapticLift();
      }, LIFT_AFTER_MS);
    }

    // 长按 520ms = 多选；已经选中的卡片不重置选择集，保留"抬升后一起拖"。
    session.longPressTimer = window.setTimeout(() => {
      const active = dragRef.current;
      if (!active || active.itemId !== session.itemId || active.active) return;
      if (pressedSelected) {
        // 已选中的卡：长按不改变选择集，抬升继续有效（多选一起拖）
        active.longPressTimer = null;
        hapticLift();
        return;
      }
      active.longPressFired = true;
      active.longPressTimer = null;
      // 多选优先：取消"待拖"抬升，松手后不再进入拖拽
      active.lifted = false;
      clearLiftTimer(active);
      setLiftedItemId(null);
      suppressClicks(CLICK_SUPPRESS_MS + 100);
      actions.startSelection(entry.card.id);
    }, LONG_PRESS_MS);
  };

  const handleCardMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (session.longPressFired || session.aborted) return;
    pointerClientRef.current = { x: event.clientX, y: event.clientY };

    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    const distance = Math.hypot(dx, dy);

    if (!session.active) {
      if (event.pointerType === 'mouse') {
        if (distance < MOUSE_DRAG_THRESHOLD) return;
        activateDrag(session, event.clientX, event.clientY);
      } else if (session.lifted) {
        if (distance < LIFT_MOVE_TOLERANCE) return;
        activateDrag(session, event.clientX, event.clientY);
      } else {
        // 未抬升就移动 = 用户要滚动列 / 列内：取消待拖与多选计时，交还原生滚动
        if (distance > MOVE_TOLERANCE) {
          session.aborted = true;
          clearLiftTimer(session);
          clearLongPress(session);
          setLiftedItemId(null);
        }
        return;
      }
    }

    updatePreviewPosition(event.clientX, event.clientY);
    updateDropTarget(event.clientX, event.clientY, session);
  };

  const finishCardPress = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const lastPointer = pointerClientRef.current;
    clearLongPress(session);
    clearLiftTimer(session);
    stopAutoScroll();
    detachTouchMoveGuard();
    setLiftedItemId(null);
    if (session.element.hasPointerCapture(event.pointerId)) {
      try {
        session.element.releasePointerCapture(event.pointerId);
      } catch {
        /* 忽略已释放的指针 */
      }
    }
    pointerClientRef.current = null;
    setDragPreview(null);
    setDropTargetColumn(null);
    setDropIndicator(null);

    if (!session.active) {
      // 抬升后没拖动就松手 = 长按，不当作点击打开编辑器
      if (session.lifted) suppressClicks();
      return;
    }
    suppressClicks();
    if (!commit) return;

    // 触摸 pointerup 在部分 WebView 里坐标是 0：此时用最后一次移动位置兜底；
    // 坐标有效但落在看板外（松手到页脚 / 列间留白）时不落列，避免"手滑一下卡就飞了"。
    const hasReleasePoint = event.clientX !== 0 || event.clientY !== 0;
    const releaseX = hasReleasePoint ? event.clientX : (lastPointer?.x ?? 0);
    const releaseY = hasReleasePoint ? event.clientY : (lastPointer?.y ?? 0);
    let targetKey: string | null = null;
    let beforeItemId: string | null = session.hoverBeforeItemId;
    if (hasReleasePoint) {
      // 按松手位置重新算一次插入点，避免最后一次 move 落在列外时用到旧落点
      const slot = resolveDropSlot(releaseX, releaseY, session);
      targetKey = slot.key;
      beforeItemId = slot.beforeItemId;
    } else {
      targetKey = session.hoverColumnKey;
    }
    if (!targetKey) return;
    actions.moveKanbanItems(session.itemIds, targetKey, beforeItemId);
    pulseColumnRing(targetKey);
  };

  // 卸载 / 切视图：停掉计时器、拦滚动监听与自动横移，清掉未完成的拖拽
  useEffect(() => {
    return () => {
      const session = dragRef.current;
      if (session?.longPressTimer) window.clearTimeout(session.longPressTimer);
      if (session?.liftTimer) window.clearTimeout(session.liftTimer);
      stopAutoScroll();
      detachTouchMoveGuard();
      dragRef.current = null;
    };
  }, []);

  // 卡片仓拖到某一列：命中列元素 → 换列（同库）或跨库引用挂载
  useEffect(() => {
    const onDrop = (event: Event) => {
      const detail = (event as CustomEvent<CardShelfDropDetail>).detail;
      if (!detail || detail.handled) return;
      const target = document.elementFromPoint(detail.clientX, detail.clientY) as HTMLElement | null;
      const columnElement = target?.closest('[data-kanban-column]') as HTMLElement | null;
      if (!columnElement) return;
      const columnKey = columnElement.dataset.kanbanColumn;
      if (!columnKey) return;
      detail.handled = true;
      actions.dropCardFromShelf(detail.cardId, { columnKey });
      pulseColumnRing(columnKey);
    };
    window.addEventListener(CARD_SHELF_DROP_EVENT, onDrop as EventListener);
    return () => window.removeEventListener(CARD_SHELF_DROP_EVENT, onDrop as EventListener);
  }, [actions, pulseColumnRing]);

  const submitNewColumn = () => {
    const title = newColumnTitle.trim();
    if (!title) return;
    actions.addViewColumn(activeView.id, title);
    setNewColumnTitle('');
    setAddingColumn(false);
  };

  const cancelNewColumn = () => {
    setNewColumnTitle('');
    setAddingColumn(false);
  };

  /** 删除列前算好卡片会并入哪一列（文案里说清楚，别让用户以为卡会跟着删）。 */
  const menuColumn = columnMenu ? columns.find((column) => column.key === columnMenu.key) ?? null : null;
  const deleteFallbackColumn = menuColumn
    ? (columns.find((column) => column.key !== menuColumn.key)?.key ?? '')
    : '';

  const totalKanbanCards = useMemo(
    () => columns.reduce((sum, col) => sum + col.items.length, 0),
    [columns],
  );

  return (
    <div ref={rootRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-paper">
      {/* 方案 A：页内顶部紧凑操作条（列/卡统计 + 快捷筛选 + ＋ 放入卡片 + 导出/••• 视图菜单） */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-paper/85 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-[11px] tabular-nums text-ink-400">
            {columns.length} 列 · {totalKanbanCards} 张卡片
          </span>
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="筛选卡片…"
            aria-label="筛选看板卡片"
            className="h-6 w-36 rounded-md border border-line bg-surface px-2 text-[11.5px] text-ink-800 outline-none focus:border-accent-500"
          />
          {columns.some((c) => c.todo) ? (
            <button
              type="button"
              onClick={() => setFilterIncompleteOnly((v) => !v)}
              className={cn(
                'h-6 rounded-md border px-2 text-[11px] font-medium transition-colors',
                filterIncompleteOnly
                  ? 'border-accent-500/40 bg-accent-50 text-accent-700'
                  : 'border-line bg-surface text-ink-500 hover:text-ink-800',
              )}
            >
              仅未完成
            </button>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => actions.openCardShelf({ viewId: activeView.id })}
            title="打开卡片仓，拖放卡片到看板列"
            className="press inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 shadow-hairline transition-colors hover:border-line-strong hover:text-ink-950"
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
            <span>放入卡片</span>
          </button>
          {viewActionsSlot}
        </div>
      </div>

      {/* 手机：一条阶段跳转条。看板在手机上不能被读成"横向表格"——
          一屏一列（86% 宽）+ 顶部阶段条，滑一下换一列，点一下直接跳。
          平板以上列宽固定 272px、并排两列半，这条就不需要了。 */}
      <div className="no-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto px-3 pb-0.5 pt-2 min-[760px]:hidden">
        {columns.map((column) => {
          const active = column.key === activeStage;
          return (
            <button
              key={`rail:${column.key}`}
              type="button"
              onClick={() => jumpToColumn(column.key)}
              aria-current={active ? 'true' : undefined}
              className={cn(
                'press inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-caption transition-colors',
                active ? 'bg-ink-900 font-semibold text-white' : 'text-ink-500 hover:bg-black/[0.05]',
              )}
            >
              {column.todo ? <Icon name="todo" className="h-3 w-3 shrink-0 opacity-80" /> : null}
              <span className="max-w-[7rem] truncate">{column.key}</span>
              <span className={cn('font-mono text-micro tabular-nums', active ? 'text-white/60' : 'text-ink-300')}>
                {column.todo ? `${column.doneCount}/${column.items.length}` : column.items.length}
              </span>
            </button>
          );
        })}
      </div>

      {/* 横向滚动列容器：列高撑满，列内卡片自己滚；tabIndex 让键盘也能横向滚动 */}
      <div
        ref={trackRef}
        onScroll={handleTrackScroll}
        className="no-scrollbar flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto overflow-y-hidden p-3"
        aria-label="看板列"
        role="group"
        tabIndex={0}
      >
        {columns.map((column, columnIndex) => {
          const progressPercent =
            column.todo && column.items.length > 0
              ? Math.round((column.doneCount / column.items.length) * 100)
              : 0;
          return (
            <section
              // key 带视图 id：切看板视图时整列重挂 → 入场动画重播；同一视图内换列不重挂。
              key={`${activeView.id}:${column.key}`}
              data-kanban-column={column.key}
              data-kanban-column-kind={column.todo ? 'todo' : 'normal'}
              aria-label={
                column.todo
                  ? `${column.key} 列（待办），${column.items.length} 张，${column.doneCount} 已完成`
                  : `${column.key} 列，${column.items.length} 张卡片`
              }
              className={cn(
                'relative flex min-h-0 shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-paper-deep/50 transition-shadow',
                'w-[86%] min-[680px]:w-[238px] min-[1120px]:w-[272px]',
                staggering && 'animate-view-in',
                dropTargetColumn === column.key && 'border-accent-400 ring-2 ring-accent-500/60',
              )}
              style={{
                // 只有 no-preference（允许动效）时 app.css 才会读这个变量做排队
                ['--stagger-ms' as string]: staggering ? `${staggerDelayMs(columnIndex)}ms` : undefined,
              }}
            >
              {/* 落点脉冲层：只画一圈 accent 描边，不接指针、不占布局 */}
              {pulseColumn === column.key ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 animate-highlight-pulse rounded-2xl"
                />
              ) : null}

              {/* 列头：标题 / 列色点 / WIP 限额 / 折叠按钮 / `•••` 列菜单 */}
              <header className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2 pt-3">
                {renamingColumn === column.key ? (
                  <input
                    autoFocus
                    type="text"
                    value={renameValue}
                    data-column-rename-input={column.key}
                    aria-label={`重命名「${column.key}」列`}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onFocus={(event) => event.currentTarget.select()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitColumnRename();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        cancelColumnRename();
                      }
                    }}
                    onBlur={commitColumnRename}
                    className="h-8 min-w-0 flex-1 rounded-lg border border-accent-300 bg-surface px-2 text-body font-semibold text-ink-900 outline-none focus:ring-[3px] focus:ring-accent-500/10"
                  />
                ) : (
                  (() => {
                    const colMeta = activeView.config?.columnMeta?.[column.key];
                    const wipLimit = colMeta?.wipLimit;
                    const overWip = typeof wipLimit === 'number' && column.items.length > wipLimit;
                    const dotColor =
                      colMeta?.color === 'indigo'
                        ? 'bg-accent-500'
                        : colMeta?.color === 'emerald'
                          ? 'bg-jade-500'
                          : colMeta?.color === 'amber'
                            ? 'bg-amber-500'
                            : colMeta?.color === 'rose'
                              ? 'bg-rose-500'
                              : colMeta?.color === 'slate'
                                ? 'bg-ink-400'
                                : '';
                    return (
                      <div className="flex min-w-0 items-center gap-2">
                        {dotColor ? <span className={cn('h-2 w-2 shrink-0 rounded-full', dotColor)} /> : null}
                        {column.todo ? (
                          <Icon name="todo" className="h-4 w-4 shrink-0 text-jade-600" aria-hidden="true" />
                        ) : null}
                        <h3 className="truncate text-body font-semibold tracking-tight text-ink-900" title={column.key}>
                          {column.key}
                        </h3>
                        <span
                          className={cn(
                            'shrink-0 rounded px-1 py-0.5 font-mono text-micro tabular-nums',
                            overWip ? 'bg-rose-50 font-semibold text-rose-600' : 'text-ink-400',
                          )}
                          title={overWip ? `已超出 WIP 上限（${wipLimit}）` : undefined}
                        >
                          {typeof wipLimit === 'number' ? `${column.items.length}/${wipLimit}` : column.items.length}
                        </span>
                      </div>
                    );
                  })()
                )}
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      const collapsed = Boolean(activeView.config?.columnMeta?.[column.key]?.collapsed);
                      actions.updateKanbanColumnMeta(activeView.id, column.key, { collapsed: !collapsed });
                    }}
                    title={activeView.config?.columnMeta?.[column.key]?.collapsed ? '展开列' : '折叠列'}
                    className="press grid h-7 w-7 place-items-center rounded-full text-ink-400 transition-colors hover:bg-black/[0.06] hover:text-ink-700"
                  >
                    <Icon
                      name={activeView.config?.columnMeta?.[column.key]?.collapsed ? 'chevronRight' : 'chevronDown'}
                      className="h-3.5 w-3.5"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={(event) => toggleColumnMenu(event, column.key)}
                    data-column-menu-trigger={column.key}
                    aria-label={`列操作「${column.key}」`}
                    aria-haspopup="menu"
                    aria-expanded={columnMenu?.key === column.key}
                    className={cn(
                      'press grid h-7 w-7 place-items-center rounded-full text-ink-400 transition-colors',
                      'hover:bg-black/[0.06] hover:text-ink-700',
                      columnMenu?.key === column.key && 'bg-black/[0.06] text-ink-700',
                    )}
                  >
                    <Icon name="more" className="h-4 w-4" />
                  </button>
                </div>
              </header>

              {/* 待办列：`N 待办 · M 已完成` + 3px 进度条（实时跟着勾选变） */}
              {!activeView.config?.columnMeta?.[column.key]?.collapsed && column.todo ? (
                <div className="shrink-0 px-3 pb-2">
                  <p data-kanban-todo-count={column.key} className="text-micro text-ink-500">
                    <span className="font-mono text-caption font-semibold tabular-nums text-ink-800">
                      {column.items.length}
                    </span>{' '}
                    待办
                    <span className="px-1 text-ink-300">·</span>
                    <span className="font-mono text-caption font-semibold tabular-nums text-jade-700">
                      {column.doneCount}
                    </span>{' '}
                    已完成
                  </p>
                  <div
                    role="progressbar"
                    aria-label={`「${column.key}」完成进度`}
                    aria-valuemin={0}
                    aria-valuemax={column.items.length}
                    aria-valuenow={column.doneCount}
                    data-kanban-progress={column.key}
                    className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-ink-100"
                  >
                    <div
                      className="h-full rounded-full bg-jade-500 transition-[width] duration-300 ease-out"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              ) : null}

              {/* 列内卡片区：自己纵向滚动；折叠时隐藏 */}
              {!activeView.config?.columnMeta?.[column.key]?.collapsed ? (
              <div
                data-kanban-cardlist={column.key}
                className="relative no-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2.5 pb-2"
              >
                {/* 落点线：插在哪两张卡之间（拖动中才出现） */}
                {dropIndicator?.columnKey === column.key ? (
                  <div
                    aria-hidden="true"
                    data-kanban-drop-indicator="true"
                    style={{ top: dropIndicator.top, transform: 'translateY(-1px)' }}
                    className="pointer-events-none absolute inset-x-3 z-20 h-0.5 rounded-full bg-accent-500 shadow-[0_0_0_2px_rgba(99,102,241,0.16)]"
                  />
                ) : null}
                {column.items.length === 0 ? (
                  <p className="animate-fade-slide px-1 pt-1 text-caption text-ink-400">
                    {column.todo ? '还没有待办，在下面加一条' : '这一列还没有卡片'}
                  </p>
                ) : null}

                {column.items
                  .filter(({ item, card }) => {
                    if (filterIncompleteOnly && column.todo && typeof item.doneAt === 'number') return false;
                    const q = filterQuery.trim().toLowerCase();
                    if (!q) return true;
                    const text = card.cardType === 'note' ? card.payload.text : card.payload.title;
                    return text.toLowerCase().includes(q);
                  })
                  .map(({ item, card }, cardIndex) => {
                  const lifting = liftedItemId === item.id;
                  const draggingThis = Boolean(dragPreview?.itemIds.includes(item.id));
                  return (
                    <div
                      key={item.id}
                      data-kanban-card-item={item.id}
                      data-kanban-lifted={lifting ? 'true' : undefined}
                      style={{
                        // 未抬升：横向 / 纵向滚动都交还原生（左右滑是看其它列，不是拖卡）；
                        // 抬升 / 拖拽期间由 document 级非 passive touchmove 接管控滚动。
                        touchAction: lifting || draggingThis ? 'none' : 'pan-x pan-y',
                        ...(staggering
                          ? { ['--stagger-ms' as string]: `${staggerDelayMs(cardIndex)}ms` }
                          : {}),
                      }}
                      className={cn(
                        'relative transition-[transform,opacity,box-shadow] duration-150 ease-out',
                        staggering && 'animate-list-item',
                        // 抬升态：轻微放大 + 浮起阴影，告诉用户"现在可以任意方向拖了"
                        lifting && 'z-10 scale-[1.02] select-none shadow-float',
                        draggingThis && 'select-none opacity-40',
                        draggingThis && '[transform:none]',
                      )}
                      onContextMenu={(event) => {
                        // 长按 / 拖拽期间不要弹系统文本选择菜单（真机上会挡手势）
                        if (dragRef.current) event.preventDefault();
                      }}
                      onPointerDown={(event) => beginCardPress(event, { item, card }, column.key)}
                      onPointerMove={handleCardMove}
                      onPointerUp={(event) => finishCardPress(event, true)}
                      onPointerCancel={(event) => finishCardPress(event, false)}
                      onClickCapture={(event) => {
                        if (Date.now() < suppressClickUntilRef.current) {
                          event.preventDefault();
                          event.stopPropagation();
                        }
                      }}
                    >
                      <CardView
                        card={card}
                        variant="kanban"
                        compact
                        contextLibraryId={view.currentVaultId}
                        showDate={false}
                        disableLongPress
                        dragging={draggingThis}
                        todo={column.todo ? { done: typeof item.doneAt === 'number' } : undefined}
                        onToggleTodo={column.todo ? () => actions.toggleKanbanTodo(item.id) : undefined}
                        onOpen={() => actions.openEditor(card.id, 'peek')}
                        onUnmount={() => actions.unmountViewItem(item.id)}
                      />
                    </div>
                  );
                })}
              </div>
              ) : null}

              {/* 列底常驻区：所有列均支持快速新建卡片 / 待办，下方是「放入卡片」 */}
              {!activeView.config?.columnMeta?.[column.key]?.collapsed ? (
              <div className="shrink-0 space-y-1.5 px-2.5 pb-2.5 pt-1">
                <Input
                  type="text"
                  value={todoDrafts[column.key] ?? ''}
                  data-kanban-todo-input={column.key}
                  aria-label={column.todo ? `在「${column.key}」列快速添加待办` : `在「${column.key}」列快速新建卡片`}
                  placeholder={column.todo ? '+ 添加待办…' : '+ 快速新建卡片…'}
                  onChange={(event) =>
                    setTodoDrafts((previous) => ({ ...previous, [column.key]: event.target.value }))
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      submitTodo(column.key);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                  className="h-9 py-0 text-caption"
                />
                <button
                  type="button"
                  onClick={() => actions.openCardShelf({ viewId: activeView.id, columnKey: column.key })}
                  aria-label={`放入或引用卡片到「${column.key}」列`}
                  className="press flex h-9 w-full shrink-0 items-center justify-center gap-1 rounded-xl border border-dashed border-line-strong text-caption font-medium text-ink-500 hover:border-accent-300 hover:bg-surface/70 hover:text-accent-700"
                >
                  <Icon name="plus" className="h-3 w-3" />
                  放入卡片
                </button>
              </div>
              ) : null}
            </section>
          );
        })}

        {/* 末尾：新建看板列（输入 + Enter / 添加按钮，Esc 取消） */}
        <div className="shrink-0" style={{ width: ADD_COLUMN_WIDTH }}>
          {addingColumn ? (
            <div className="animate-pop-in-strong space-y-2 rounded-2xl border border-line-strong bg-surface p-2.5 shadow-card">
              <Input
                autoFocus
                value={newColumnTitle}
                onChange={(event) => setNewColumnTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    submitNewColumn();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    cancelNewColumn();
                  }
                }}
                placeholder="输入新列名…"
                aria-label="新看板列名称"
                className="text-body"
              />
              <div className="flex items-center gap-1.5">
                <Button
                  variant="solid"
                  size="sm"
                  className="flex-1"
                  disabled={!newColumnTitle.trim()}
                  onClick={submitNewColumn}
                >
                  添加
                </Button>
                <Button variant="ghost" size="sm" onClick={cancelNewColumn} aria-label="取消新建看板列">
                  取消
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAddingColumn(true)}
              aria-label="新建看板列"
              className="press flex h-11 w-full items-center justify-center gap-1 rounded-2xl border border-dashed border-line-strong px-3 text-caption font-medium text-ink-500 hover:border-accent-300 hover:bg-surface/70 hover:text-accent-700"
            >
              <Icon name="plus" className="h-3.5 w-3.5" />
              新建看板列
            </button>
          )}
        </div>
      </div>

      {/* 列 `•••` 菜单：fixed 挂到 body，避免被列的 overflow-hidden 裁掉 */}
      {columnMenu && menuColumn
        ? createPortal(
            <div
              ref={columnMenuRef}
              role="menu"
              aria-label={`列操作「${menuColumn.key}」`}
              data-column-menu={menuColumn.key}
              style={columnMenu.style}
              className="z-[80] animate-pop-in overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1 shadow-float"
            >
              <button
                type="button"
                role="menuitem"
                data-column-menu-action="rename"
                onClick={() => startColumnRename(menuColumn.key)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-body font-medium text-ink-700 transition-colors hover:bg-paper-deep hover:text-ink-900"
              >
                <Icon name="edit" className="h-4 w-4 shrink-0 opacity-70" />
                <span className="min-w-0 flex-1 truncate">重命名列</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-column-menu-action="todo"
                onClick={() => setColumnTodoKind(menuColumn.key, menuColumn.todo)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-body font-medium text-ink-700 transition-colors hover:bg-paper-deep hover:text-ink-900"
              >
                <Icon name="todo" className="h-4 w-4 shrink-0 opacity-70" />
                <span className="min-w-0 flex-1 truncate">
                  {menuColumn.todo ? '取消待办列' : '设为待办列'}
                </span>
              </button>

              {/* 列排序：左移 / 右移 */}
              {(() => {
                const colKeys = columns.map((c) => c.key);
                const idx = colKeys.indexOf(menuColumn.key);
                const moveCol = (delta: -1 | 1) => {
                  const targetIdx = idx + delta;
                  if (targetIdx < 0 || targetIdx >= colKeys.length) return;
                  const next = [...colKeys];
                  const [moved] = next.splice(idx, 1);
                  next.splice(targetIdx, 0, moved);
                  actions.reorderViewColumns(activeView.id, next);
                  setColumnMenu(null);
                };
                return (
                  <div className="flex items-center gap-1 px-1.5 py-1">
                    <button
                      type="button"
                      disabled={idx <= 0}
                      onClick={() => moveCol(-1)}
                      className="flex-1 rounded-md border border-line bg-paper px-2 py-1 text-[11.5px] text-ink-700 hover:bg-paper-deep disabled:opacity-40"
                    >
                      ← 左移列
                    </button>
                    <button
                      type="button"
                      disabled={idx < 0 || idx >= colKeys.length - 1}
                      onClick={() => moveCol(1)}
                      className="flex-1 rounded-md border border-line bg-paper px-2 py-1 text-[11.5px] text-ink-700 hover:bg-paper-deep disabled:opacity-40"
                    >
                      右移列 →
                    </button>
                  </div>
                );
              })()}

              {/* 列强调色 */}
              <div className="px-2.5 py-1.5">
                <p className="mb-1 text-[10.5px] text-ink-400">列头强调色</p>
                <div className="flex items-center gap-1.5">
                  {([null, 'indigo', 'emerald', 'amber', 'rose', 'slate'] as const).map((c) => (
                    <button
                      key={c ?? 'none'}
                      type="button"
                      onClick={() => actions.updateKanbanColumnMeta(activeView.id, menuColumn.key, { color: c })}
                      className={cn(
                        'h-5 w-5 rounded-full border transition hover:scale-110',
                        c === null
                          ? 'border-line bg-surface text-[10px] text-ink-400'
                          : c === 'indigo'
                            ? 'border-accent-500 bg-accent-500'
                            : c === 'emerald'
                              ? 'border-jade-500 bg-jade-500'
                              : c === 'amber'
                                ? 'border-amber-500 bg-amber-500'
                                : c === 'rose'
                                  ? 'border-rose-500 bg-rose-500'
                                  : 'border-ink-400 bg-ink-400',
                        (activeView.config?.columnMeta?.[menuColumn.key]?.color ?? null) === c && 'ring-2 ring-accent-500 ring-offset-1',
                      )}
                      title={c ?? '无色'}
                    >
                      {c === null ? '×' : ''}
                    </button>
                  ))}
                </div>
              </div>

              {/* WIP 限额 */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const num = Number(wipDraft.trim());
                  actions.updateKanbanColumnMeta(activeView.id, menuColumn.key, {
                    wipLimit: Number.isFinite(num) && num >= 1 ? Math.floor(num) : null,
                  });
                  setWipDraft('');
                  setColumnMenu(null);
                }}
                className="flex items-center gap-1 px-2.5 py-1"
              >
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={wipDraft}
                  onChange={(e) => setWipDraft(e.target.value)}
                  placeholder={`WIP 限额 (${activeView.config?.columnMeta?.[menuColumn.key]?.wipLimit ?? '无'})`}
                  className="h-6 min-w-0 flex-1 rounded border border-line bg-paper px-1.5 text-[11px] outline-none focus:border-accent-500"
                />
                <button type="submit" className="h-6 rounded bg-ink-950 px-2 text-[11px] text-surface">
                  设
                </button>
              </form>

              <div className="my-1 h-px bg-line-soft" />

              {confirmDeleteColumn ? (
                <div className="px-2.5 pb-1.5 pt-1">
                  <p className="text-caption leading-relaxed text-ink-600">
                    删除「{menuColumn.key}」后，列内 {menuColumn.items.length} 张卡片会并入
                    {deleteFallbackColumn ? `「${deleteFallbackColumn}」` : '第一列'}，卡片本身不会被删除。
                  </p>
                  <div className="mt-2 flex items-center gap-1.5">
                    <Button
                      variant="danger"
                      size="xs"
                      className="flex-1"
                      data-column-menu-action="delete-confirm"
                      onClick={() => {
                        actions.removeViewColumn(activeView.id, menuColumn.key);
                        setColumnMenu(null);
                        setConfirmDeleteColumn(false);
                      }}
                    >
                      确认删除
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => setConfirmDeleteColumn(false)}
                      aria-label="取消删除列"
                    >
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  data-column-menu-action="delete"
                  disabled={columns.length <= 1}
                  onClick={() => setConfirmDeleteColumn(true)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-body font-medium text-rose-600 transition-colors hover:bg-rose-50 disabled:pointer-events-none disabled:opacity-40"
                >
                  <Icon name="trash" className="h-4 w-4 shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 truncate">删除列</span>
                  <span className="shrink-0 text-micro text-ink-400">
                    {columns.length <= 1 ? '至少保留 1 列' : '卡片并入第一列'}
                  </span>
                </button>
              )}
            </div>,
            document.body,
          )
        : null}

      {/* 拖动幽灵卡：跟手、轻微倾斜；松手在目标列上才落库（pointer-events-none 不挡命中测试） */}
      {dragPreview ? (
        <div
          aria-hidden="true"
          data-kanban-drag-ghost="true"
          data-kanban-drag-count={dragPreview.count}
          className="pointer-events-none absolute z-30 w-[200px] -rotate-1 rounded-xl border border-accent-300 bg-surface/95 p-2 shadow-float"
          style={{ left: dragPreview.left, top: dragPreview.top }}
        >
          {dragPreview.count > 1 ? (
            <p className="mb-0.5 flex items-center gap-1 text-micro font-semibold text-accent-700">
              <Icon name="layers" className="h-3 w-3" />
              一起移动 {dragPreview.count} 张
            </p>
          ) : null}
          <p className="line-clamp-2 text-caption font-semibold leading-snug text-ink-900">{dragPreview.label}</p>
          <p className="mt-1 truncate text-micro text-accent-700">
            {dropIndicator
              ? dropTargetColumn
                ? `松手放入「${dropTargetColumn}」`
                : '松手调整这一列的顺序'
              : '拖到某一列上松手'}
          </p>
        </div>
      ) : null}
    </div>
  );
}