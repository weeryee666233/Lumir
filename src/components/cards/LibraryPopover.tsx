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
import { selectCard, selectLibraryFolders } from '@/domain/selectors';

const POPOVER_WIDTH = 248;
const POPOVER_ESTIMATED_HEIGHT = 380;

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

  const margin = 12;
  const statusbarReserve = 36;
  const maxX = Math.max(margin, window.innerWidth - POPOVER_WIDTH - margin);
  const left = Math.min(Math.max(margin, anchor.x), maxX);
  const spaceBelow = window.innerHeight - anchor.y - statusbarReserve;
  const spaceAbove = anchor.y - margin;
  const openUpward = spaceBelow < POPOVER_ESTIMATED_HEIGHT && spaceAbove > spaceBelow;
  const availableH = Math.max(180, Math.min(420, (openUpward ? spaceAbove : spaceBelow) - 8));
  const listMaxH = Math.max(110, availableH - 76);

  return (
    <div className="fixed inset-0 z-[95]">
      <button
        type="button"
        aria-label="关闭归属切换"
        tabIndex={-1}
        onClick={actions.closeLibraryPopover}
        className="absolute inset-0 cursor-default bg-transparent"
      />
      <div
        ref={panelRef}
        role="menu"
        aria-label="归入主库或文件夹"
        className="absolute flex w-[248px] animate-pop-in flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-float"
        style={
          openUpward
            ? { left, bottom: Math.max(statusbarReserve, window.innerHeight - anchor.y + 8), maxHeight: availableH }
            : { left, top: Math.max(margin, anchor.y), maxHeight: availableH }
        }
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-3 py-1.5">
          <span className="text-[11px] font-semibold text-ink-500">归入体系</span>
          <span className="text-[10.5px] text-ink-400">主库 / 文件夹</span>
        </div>
        <div style={{ maxHeight: listMaxH }} className="min-h-0 flex-1 overflow-y-auto p-1">
          {view.libraries.map((library) => {
            const isCurrentLib = library.id === card.libraryId;
            const isCurrentRoot = isCurrentLib && !card.folderId;
            const folders = library.isSystem ? [] : selectLibraryFolders(state.db, library.id);
            const displayTitle = library.isSystem ? '待归库' : library.title;
            return (
              <div key={library.id} className="flex flex-col">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isCurrentRoot}
                  onClick={() => actions.moveCardToLibrary(card.id, library.id, null)}
                  className={cn(
                    'flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-caption transition-colors',
                    isCurrentRoot
                      ? 'bg-accent-50 font-semibold text-accent-700'
                      : isCurrentLib
                        ? 'font-medium text-ink-900 hover:bg-paper-deep'
                        : 'text-ink-700 hover:bg-paper-deep hover:text-ink-900',
                  )}
                >
                  <span aria-hidden="true" className="shrink-0 text-body leading-none">
                    {library.isSystem ? '📥' : library.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{displayTitle}</span>
                  {isCurrentRoot ? <Icon name="check" className="h-3.5 w-3.5 shrink-0" /> : null}
                </button>
                {folders.length > 0 ? (
                  <div className="mb-1 ml-4 flex flex-col gap-0.5 border-l border-line-soft pl-1.5">
                    {folders.map((folder) => {
                      const isCurrentFolder = isCurrentLib && card.folderId === folder.id;
                      return (
                        <button
                          key={folder.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isCurrentFolder}
                          onClick={() => actions.moveCardToLibrary(card.id, library.id, folder.id)}
                          className={cn(
                            'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px] transition-colors',
                            isCurrentFolder
                              ? 'bg-accent-50 font-semibold text-accent-700'
                              : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
                          )}
                        >
                          <Icon name="folder" className="h-3 w-3 shrink-0 opacity-70" />
                          <span className="min-w-0 flex-1 truncate">{folder.title}</span>
                          {isCurrentFolder ? <Icon name="check" className="h-3 w-3 shrink-0" /> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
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