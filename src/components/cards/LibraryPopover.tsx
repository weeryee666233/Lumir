/**
 * 轻量主库 Popover（v8）。
 *
 * 点卡片左上角的主库胶囊 → 直接在胶囊下方弹出这个浮层切换唯一主库，
 * 替代 v7 的「归库 / 主库」按钮 + 半屏弹层：归库是最高频的整理动作，
 * 它不该把背后的卡片流遮住。
 *
 * 坐标由调用方给（胶囊的 client 坐标），这里负责夹在视口内；
 * 点遮罩 / Esc / 选中任一主库都会关闭。
 */

import { useEffect, useRef } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectCard } from '@/domain/selectors';

const POPOVER_WIDTH = 232;
const POPOVER_ESTIMATED_HEIGHT = 300;

export function LibraryPopover() {
  const { state, actions, view } = useApp();
  const anchor = state.ui.libraryPopover;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const card = anchor ? selectCard(state.db, anchor.cardId) : undefined;

  useEffect(() => {
    if (!anchor) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') actions.closeLibraryPopover();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anchor, actions]);

  if (!anchor || !card) return null;

  const maxX = Math.max(8, window.innerWidth - POPOVER_WIDTH - 12);
  const maxY = Math.max(8, window.innerHeight - POPOVER_ESTIMATED_HEIGHT - 12);
  const left = Math.min(Math.max(8, anchor.x), maxX);
  const top = Math.min(Math.max(8, anchor.y), maxY);

  return (
    <div className="fixed inset-0 z-[95]">
      <button
        type="button"
        aria-label="关闭主库切换"
        tabIndex={-1}
        onClick={actions.closeLibraryPopover}
        className="absolute inset-0 cursor-default bg-transparent"
      />
      <div
        ref={panelRef}
        role="menu"
        aria-label="切换主库"
        className="absolute w-[232px] animate-pop-in overflow-hidden rounded-xl border border-line bg-surface shadow-float"
        style={{ left, top }}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line-soft px-2.5 py-1.5">
          <span className="text-micro font-semibold text-ink-500">切换主库</span>
          <span className="text-micro text-ink-300">每张卡只有一个家</span>
        </div>
        <div className="max-h-[260px] overflow-y-auto p-1">
          {view.libraries.map((library) => {
            const isCurrent = library.id === card.libraryId;
            return (
              <button
                key={library.id}
                type="button"
                role="menuitemradio"
                aria-checked={isCurrent}
                onClick={() => actions.moveCardToLibrary(card.id, library.id)}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-caption transition-colors',
                  isCurrent
                    ? 'bg-accent-50 font-semibold text-accent-700'
                    : 'text-ink-700 hover:bg-paper-deep hover:text-ink-900',
                )}
              >
                <span aria-hidden="true" className="shrink-0 text-body leading-none">
                  {library.icon}
                </span>
                <span className="min-w-0 flex-1 truncate">{library.title}</span>
                {library.isSystem ? (
                  <span className="shrink-0 rounded bg-amber-100 px-1 text-micro font-medium text-amber-800">
                    暂存
                  </span>
                ) : null}
                {isCurrent ? <Icon name="check" className="h-3.5 w-3.5 shrink-0" /> : null}
              </button>
            );
          })}
        </div>
        <div className="border-t border-line-soft p-1">
          <button
            type="button"
            onClick={() => {
              actions.closeLibraryPopover();
              actions.openNewLibrarySheet(false);
            }}
            className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-caption font-medium text-accent-700 hover:bg-accent-50"
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
            新建主库…
          </button>
        </div>
      </div>
    </div>
  );
}