/**
 * 桌面伴随式卡片仓（In-Canvas Card Library Panel）：
 * - 在白板 / 导图 / 看板中从画布右侧伴随滑出（300px），彻底移除手机底部 38% 抽屉与 [data-device-frame]；
 * - 内置实时关键词过滤框 + 三态分段（本库未上板 / 未归类 / 跨库引用）；
 * - 支持拖放到画布任意位置或点击「放入」飞入视口中心。
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { IconButton, cn } from '@/components/ui';
import { selectLibrary, selectView, selectViewCards, selectVisibleCards } from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID, cardLabel, type Card } from '@/domain/types';
import { CardLeaf } from './CardView';

export const CARD_SHELF_DROP_EVENT = 'crystal:shelf-drop';

export interface CardShelfDropDetail {
  cardId: string;
  clientX: number;
  clientY: number;
  handled: boolean;
}

type ShelfTab = 'unmounted' | 'inbox' | 'cross';

const TAB_LABELS: Array<{ value: ShelfTab; label: string }> = [
  { value: 'unmounted', label: '本库未上板' },
  { value: 'inbox', label: '未归类' },
  { value: 'cross', label: '跨库引用' },
];

const SHELF_INITIAL_LIMIT = 60;
const SHELF_PAGE_STEP = 60;

export function CardShelf() {
  const { state } = useApp();
  if (!state.ui.cardShelf) return null;
  return <CardShelfInner />;
}

function CardShelfInner() {
  const { state, actions } = useApp();
  const context = state.ui.cardShelf;
  const [tab, setTab] = useState<ShelfTab>(context?.tab ?? 'unmounted');
  const [filter, setFilter] = useState('');
  const [renderLimit, setRenderLimit] = useState(SHELF_INITIAL_LIMIT);
  const dragRef = useRef<{
    cardId: string;
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const [drag, setDrag] = useState<{ cardId: string; x: number; y: number } | null>(null);
  const [flight, setFlight] = useState<{
    cardId: string;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    phase: 'start' | 'move';
  } | null>(null);
  const flightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flightTimerRef.current) window.clearTimeout(flightTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setTab(context?.tab ?? 'unmounted');
    setFilter('');
    setRenderLimit(SHELF_INITIAL_LIMIT);
    setDrag(null);
    dragRef.current = null;
  }, [context?.viewId, context?.sectionId, context?.parentItemId, context?.columnKey, context?.tab]);

  useEffect(() => {
    setRenderLimit(SHELF_INITIAL_LIMIT);
  }, [tab, filter]);

  const view = context ? selectView(state.db, context.viewId) : undefined;
  const mountedCardIds = useMemo(() => {
    if (!view) return new Set<string>();
    return new Set(selectViewCards(state.db, view.id).map((entry) => entry.card.id));
  }, [state.db, view]);

  const buckets = useMemo(() => {
    if (!view) {
      return { unmounted: [] as Card[], inbox: [] as Card[], cross: [] as Card[] };
    }
    const visible = selectVisibleCards(state.db).sort((a, b) => {
      if (a.capturedDate !== b.capturedDate) return a.capturedDate < b.capturedDate ? 1 : -1;
      return b.createdAt - a.createdAt;
    });
    const unmounted: Card[] = [];
    const inbox: Card[] = [];
    const cross: Card[] = [];
    for (const card of visible) {
      if (mountedCardIds.has(card.id)) continue;
      if (card.libraryId === UNCATEGORIZED_LIB_ID) inbox.push(card);
      else if (card.libraryId === view.libraryId) unmounted.push(card);
      else cross.push(card);
    }
    return { unmounted, inbox, cross };
  }, [state.db, view, mountedCardIds]);

  const filteredList = useMemo(() => {
    const base = buckets[tab];
    const q = filter.trim().toLowerCase();
    if (!q) return base;
    return base.filter((card) => {
      const label = cardLabel(card).toLowerCase();
      const body = card.cardType === 'note' ? card.payload.text.toLowerCase() : '';
      return label.includes(q) || body.includes(q);
    });
  }, [buckets, tab, filter]);

  if (!context || !view) return null;

  const currentLibrary = selectLibrary(state.db, view.libraryId);
  const counts: Record<ShelfTab, number> = {
    unmounted: buckets.unmounted.length,
    inbox: buckets.inbox.length,
    cross: buckets.cross.length,
  };

  const flyAndInsert = (card: Card, event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const target =
      view.viewType === 'board'
        ? { sectionId: context.sectionId ?? null }
        : view.viewType === 'kanban'
          ? { columnKey: context.columnKey }
          : { parentItemId: context.parentItemId ?? null };

    const mainEl = document.querySelector('main')?.getBoundingClientRect();
    const toX = mainEl ? mainEl.left + (mainEl.width - 300) / 2 : window.innerWidth / 2;
    const toY = mainEl ? mainEl.top + mainEl.height / 2 : window.innerHeight / 2;

    if (view.viewType === 'board' && !context.sectionId) {
      const detail: CardShelfDropDetail = {
        cardId: card.id,
        clientX: toX,
        clientY: toY,
        handled: false,
      };
      window.dispatchEvent(new CustomEvent<CardShelfDropDetail>(CARD_SHELF_DROP_EVENT, { detail }));
      if (!detail.handled) actions.dropCardFromShelf(card.id, { sectionId: null });
    } else {
      actions.dropCardFromShelf(card.id, target);
    }

    setFlight({
      cardId: card.id,
      fromX: rect.left + rect.width / 2,
      fromY: rect.top + rect.height / 2,
      toX,
      toY,
      phase: 'start',
    });
    window.requestAnimationFrame(() => {
      setFlight((previous) => (previous ? { ...previous, phase: 'move' } : previous));
    });
    if (flightTimerRef.current) window.clearTimeout(flightTimerRef.current);
    flightTimerRef.current = window.setTimeout(() => {
      flightTimerRef.current = null;
      setFlight(null);
    }, 300);
  };

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>, cardId: string) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, textarea, [data-no-drag]')) return;
    dragRef.current = {
      cardId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (!session.moved) {
      if (Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < 6) return;
      session.moved = true;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // ignore synthetic events
      }
    }
    setDrag({ cardId: session.cardId, x: event.clientX, y: event.clientY });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const dropped = session.moved;
    setDrag(null);
    if (!dropped) return;
    const under = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
    if (under?.closest('[data-card-shelf]')) {
      actions.issueToast('已取消放置');
      return;
    }
    const detail: CardShelfDropDetail = {
      cardId: session.cardId,
      clientX: event.clientX,
      clientY: event.clientY,
      handled: false,
    };
    window.dispatchEvent(new CustomEvent<CardShelfDropDetail>(CARD_SHELF_DROP_EVENT, { detail }));
    if (!detail.handled) actions.issueToast('已取消放置：没有落在画布或分区里');
  };

  const cancelDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      /* ignore */
    }
    setDrag(null);
  };

  const activeCard = drag ? state.db.cards.find((card) => card.id === drag.cardId) : undefined;
  const targetLabel =
    view.viewType === 'board'
      ? context.sectionId
        ? '当前分区'
        : '画布'
      : view.viewType === 'mindmap'
        ? '当前分支'
        : '当前列';

  return (
    <>
      {drag && activeCard ? (
        <div
          className="pointer-events-none fixed z-[90] w-[204px] -translate-x-1/2 -translate-y-1/2 rotate-1 rounded-xl border border-accent-300 bg-surface/95 p-2.5 shadow-dialog backdrop-blur"
          style={{ left: drag.x, top: drag.y }}
          aria-hidden="true"
        >
          <p className="line-clamp-2 text-[12.5px] font-semibold text-ink-900">{cardLabel(activeCard)}</p>
          <p className="mt-0.5 text-[11px] text-ink-400">松手放入 · {targetLabel}</p>
        </div>
      ) : null}

      {flight
        ? (() => {
            const card = state.db.cards.find((item) => item.id === flight.cardId);
            if (!card) return null;
            const x = flight.phase === 'start' ? flight.fromX : flight.toX;
            const y = flight.phase === 'start' ? flight.fromY : flight.toY;
            const scale = flight.phase === 'start' ? 1 : 0.72;
            return (
              <div
                className="pointer-events-none fixed z-[90] w-[196px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-accent-300 bg-surface/95 p-2 shadow-dialog"
                style={{
                  left: x,
                  top: y,
                  transform: `translate(-50%, -50%) scale(${scale})`,
                  opacity: flight.phase === 'start' ? 1 : 0.2,
                  transition:
                    'left 0.28s cubic-bezier(0.16,1,0.3,1), top 0.28s cubic-bezier(0.16,1,0.3,1), transform 0.28s cubic-bezier(0.16,1,0.3,1), opacity 0.28s ease',
                }}
                aria-hidden="true"
              >
                <p className="line-clamp-2 text-caption font-semibold text-ink-900">{cardLabel(card)}</p>
              </div>
            );
          })()
        : null}

      <aside
        aria-label="卡片仓"
        data-card-shelf="docked"
        className="animate-shelf-in absolute right-0 top-0 z-30 flex h-full w-[300px] flex-col overflow-hidden border-l border-line bg-surface/95 shadow-[-12px_0_36px_-20px_rgba(20,23,27,0.22)] backdrop-blur-md"
      >
        <header className="flex shrink-0 items-start justify-between gap-2 border-b border-line-soft bg-paper/65 px-3.5 pb-2.5 pt-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-accent-600">放入卡片 · {targetLabel}</p>
            <h2 className="truncate text-[14px] font-semibold text-ink-950">{view.title}</h2>
            <p className="mt-0.5 truncate text-[11px] text-ink-400">
              拖到画布任意位置，或点击「放入」
            </p>
          </div>
          <IconButton label="收起卡片仓 (Esc)" size="xs" onClick={actions.closeCardShelf}>
            <Icon name="close" className="h-4 w-4" />
          </IconButton>
        </header>

        {/* 快速搜索筛选 */}
        <div className="shrink-0 px-3 pt-2.5">
          <div className="flex h-7 items-center gap-1.5 rounded-md border border-line bg-paper/75 px-2 focus-within:border-accent-400 focus-within:bg-surface">
            <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="筛选卡片…"
              aria-label="筛选卡片仓"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-ink-800 outline-none placeholder:text-ink-400"
            />
            {filter ? (
              <button
                type="button"
                onClick={() => setFilter('')}
                className="text-ink-400 hover:text-ink-700"
                aria-label="清空筛选"
              >
                <Icon name="close" className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        </div>

        <ShelfTabs tab={tab} counts={counts} onChange={setTab} />

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 pb-3">
          {filteredList.length === 0 ? (
            <p className="px-2 py-8 text-center text-[12px] leading-5 text-ink-400">
              {filter.trim()
                ? `没有匹配「${filter.trim()}」的卡片`
                : tab === 'inbox'
                  ? '待归库已清空；新记的碎片会先落到这里。'
                  : tab === 'cross'
                    ? '其他主库的卡片会出现在这里，拖进来即形成跨库软引用。'
                    : `「${currentLibrary?.title ?? view.title}」的卡片都已在这张视图里了。`}
            </p>
          ) : (
            <>
              {filteredList.slice(0, renderLimit).map((card) => (
              <div
                key={card.id}
                onPointerDown={(event) => beginDrag(event, card.id)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={cancelDrag}
                className={cn(
                  'group/item cursor-grab select-none active:cursor-grabbing',
                  drag?.cardId === card.id && 'opacity-40',
                )}
              >
                <CardLeaf
                  card={card}
                  contextLibraryId={view.libraryId}
                  showDate={false}
                  onClick={() => actions.openEditor(card.id, 'peek')}
                  footer={
                    <button
                      type="button"
                      data-no-drag
                      aria-label={`把「${cardLabel(card)}」放入画布`}
                      onClick={(event) => {
                        event.stopPropagation();
                        flyAndInsert(card, event);
                      }}
                      className="press inline-flex h-6 items-center gap-1 rounded-md border border-line bg-paper px-2 text-[11px] font-medium text-ink-600 transition-colors hover:border-accent-300 hover:bg-accent-50 hover:text-accent-700"
                    >
                      <Icon name="plus" className="h-3 w-3" />
                      放入
                    </button>
                  }
                />
              </div>
              ))}
              {filteredList.length > renderLimit ? (
                <button
                  type="button"
                  onClick={() => setRenderLimit((prev) => prev + SHELF_PAGE_STEP)}
                  className="press w-full rounded-lg border border-line bg-paper py-1.5 text-[11.5px] font-medium text-ink-600 hover:bg-paper-deep hover:text-ink-900"
                >
                  再加载 {Math.min(SHELF_PAGE_STEP, filteredList.length - renderLimit)} 张（剩余 {filteredList.length - renderLimit}）
                </button>
              ) : null}
            </>
          )}
        </div>

        <footer className="shrink-0 border-t border-line-soft bg-paper/55 px-3.5 py-2 text-[11px] leading-4 text-ink-400">
          {tab === 'inbox'
            ? '整理即归库：未归类卡片放入后自动归入当前主库（可撤销）'
            : tab === 'cross'
              ? '跨库引用不复制内容：改一处，所有视图同步'
              : '卡片内容只有一份，放入后只新增投影位置'}
        </footer>
      </aside>
    </>
  );
}

function ShelfTabs({
  tab,
  counts,
  onChange,
}: {
  tab: ShelfTab;
  counts: Record<ShelfTab, number>;
  onChange: (tab: ShelfTab) => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 px-3 py-2">
      {TAB_LABELS.map((entry) => {
        const active = entry.value === tab;
        return (
          <button
            key={entry.value}
            type="button"
            onClick={() => onChange(entry.value)}
            aria-pressed={active}
            className={cn(
              'press inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors',
              active
                ? 'bg-ink-900 text-white'
                : 'bg-black/[0.045] text-ink-600 hover:bg-black/[0.08] hover:text-ink-900',
            )}
          >
            {entry.label}
            <span
              className={cn(
                'font-mono text-[10px] tabular-nums',
                active ? 'text-white/75' : 'text-ink-400',
              )}
            >
              {counts[entry.value]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
