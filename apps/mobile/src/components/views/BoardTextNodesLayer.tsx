/**
 * Heptabase 级白板轻量画布元素层（移动端触控适配）：
 * - 便签纸（sticky）：6 色低饱和便签，轻点或双击编辑，拖拽定位，不污染主库卡片流；
 * - 纯文本标注（text）：白板大标题 / 流程注释，轻点或双击编辑；
 * - 嵌套视图传送门（portal，Heptabase Nested Whiteboard）：把任意白板 / 导图 / 看板 / PDF 作为可进入的传送门放上当前白板！
 */

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { ViewIcon } from '@/components/views/ViewIcon';
import { cn } from '@/components/ui';
import { selectView, selectViewCardCount } from '@lumir/core/domain/selectors';
import { SECTION_COLORS, VIEW_TYPE_LABELS, type BoardTextNode, type SectionColor } from '@lumir/core/domain/types';

const STICKY_CLASSES: Record<SectionColor, string> = {
  amber: 'border-amber-300/80 bg-amber-50/95 text-amber-950',
  indigo: 'border-sky-300/80 bg-sky-50/95 text-sky-950',
  emerald: 'border-emerald-300/80 bg-emerald-50/95 text-emerald-950',
  rose: 'border-rose-300/80 bg-rose-50/95 text-rose-950',
  slate: 'border-line-strong bg-surface/95 text-ink-900',
};

export interface BoardTextNodesLayerProps {
  viewId: string;
  nodes: readonly BoardTextNode[];
  zoom: number;
  locked: boolean;
}

export function BoardTextNodesLayer({ viewId, nodes, zoom, locked }: BoardTextNodesLayerProps) {
  const { state, actions } = useApp();
  const [dragging, setDragging] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const dragRef = useRef<{
    id: string;
    pointerId: number;
    pointerType: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  if (nodes.length === 0) return null;

  const beginDrag = (e: ReactPointerEvent<HTMLDivElement>, node: BoardTextNode) => {
    if (locked || editingId === node.id || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if ((e.target as HTMLElement).closest('button, textarea, input')) return;
    e.stopPropagation();
    setSelectedId(node.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      id: node.id,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: node.posX,
      origY: node.posY,
      moved: false,
    };
  };

  const moveDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = dragRef.current;
    if (!s || s.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = (e.clientX - s.startClientX) / zoom;
    const dy = (e.clientY - s.startClientY) / zoom;
    if (Math.hypot(e.clientX - s.startClientX, e.clientY - s.startClientY) > 5) s.moved = true;
    if (!s.moved) return;
    setDragging({
      id: s.id,
      x: Math.max(0, Math.round(s.origX + dx)),
      y: Math.max(0, Math.round(s.origY + dy)),
    });
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>, node: BoardTextNode) => {
    const s = dragRef.current;
    if (!s || s.pointerId !== e.pointerId) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const dx = (e.clientX - s.startClientX) / zoom;
    const dy = (e.clientY - s.startClientY) / zoom;
    if (s.moved) {
      actions.updateBoardTextNode(viewId, s.id, {
        posX: Math.max(0, Math.round(s.origX + dx)),
        posY: Math.max(0, Math.round(s.origY + dy)),
      });
    } else if (s.pointerType !== 'mouse' && node.kind !== 'portal' && !locked) {
      // 触屏单点直接进入编辑（避免依赖双击）
      setEditingId(node.id);
    }
    dragRef.current = null;
    setDragging(null);
  };

  return (
    <>
      {nodes.map((node) => {
        const posX = dragging?.id === node.id ? dragging.x : node.posX;
        const posY = dragging?.id === node.id ? dragging.y : node.posY;
        const isEditing = editingId === node.id;
        const isSelected = selectedId === node.id;

        if (node.kind === 'portal') {
          const targetView = node.targetViewId ? selectView(state.db, node.targetViewId) : undefined;
          const cardCount = targetView ? selectViewCardCount(state.db, targetView.id) : 0;
          return (
            <div
              key={node.id}
              data-board-text-node
              style={{ left: posX, top: posY, width: node.width ?? 232 }}
              onPointerDown={(e) => beginDrag(e, node)}
              onPointerMove={moveDrag}
              onPointerUp={(e) => endDrag(e, node)}
              onPointerCancel={(e) => endDrag(e, node)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (targetView) actions.openView(targetView.id);
              }}
              className="group pointer-events-auto absolute flex touch-none cursor-grab flex-col rounded-2xl border border-accent-300/70 bg-surface/96 p-3 shadow-card transition hover:border-accent-500 hover:shadow-float active:cursor-grabbing"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-accent-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-accent-700">
                  {targetView ? <ViewIcon viewType={targetView.viewType} className="h-3 w-3" /> : null}
                  <span>{targetView ? `嵌套${VIEW_TYPE_LABELS[targetView.viewType]}` : '失效传送门'}</span>
                </span>
                {!locked ? (
                  <button
                    type="button"
                    aria-label="移除传送门"
                    onClick={(e) => {
                      e.stopPropagation();
                      actions.removeBoardTextNode(viewId, node.id);
                    }}
                    className={cn(
                      'grid h-6 w-6 place-items-center rounded text-ink-400 transition hover:bg-rose-50 hover:text-rose-600',
                      isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100',
                    )}
                    title="移除传送门"
                  >
                    <Icon name="close" className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              <p className="mt-2 truncate text-[13.5px] font-semibold text-ink-950">
                {targetView ? targetView.title : node.text || '目标视图已删除'}
              </p>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-ink-400">
                <span className="font-mono">{cardCount} 张卡片</span>
                {targetView ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      actions.openView(targetView.id);
                    }}
                    className="rounded px-1.5 py-0.5 font-medium text-accent-600 hover:bg-accent-50 hover:underline"
                  >
                    进入 →
                  </button>
                ) : null}
              </div>
            </div>
          );
        }

        if (node.kind === 'text') {
          return (
            <div
              key={node.id}
              data-board-text-node
              style={{ left: posX, top: posY, minWidth: 120, maxWidth: node.width ?? 360 }}
              onPointerDown={(e) => beginDrag(e, node)}
              onPointerMove={moveDrag}
              onPointerUp={(e) => endDrag(e, node)}
              onPointerCancel={(e) => endDrag(e, node)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (!locked) setEditingId(node.id);
              }}
              className="group pointer-events-auto absolute touch-none rounded-lg border border-transparent px-2 py-1 transition hover:border-line hover:bg-surface/75"
            >
              {isEditing ? (
                <textarea
                  autoFocus
                  defaultValue={node.text}
                  rows={2}
                  onBlur={(e) => {
                    actions.updateBoardTextNode(viewId, node.id, { text: e.target.value.trim() || '画布文本' });
                    setEditingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setEditingId(null);
                    }
                  }}
                  className="w-full resize-none bg-transparent text-[15px] font-semibold text-ink-900 outline-none"
                />
              ) : (
                <div className="flex items-start gap-2">
                  <p className="whitespace-pre-wrap text-[15px] font-semibold leading-snug text-ink-900">
                    {node.text || '点击编辑文本'}
                  </p>
                  {!locked ? (
                    <button
                      type="button"
                      aria-label="删除文本"
                      onClick={(e) => {
                        e.stopPropagation();
                        actions.removeBoardTextNode(viewId, node.id);
                      }}
                      className={cn(
                        'grid h-6 w-6 shrink-0 place-items-center rounded text-ink-400 transition hover:bg-rose-50 hover:text-rose-600',
                        isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100',
                      )}
                    >
                      <Icon name="close" className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          );
        }

        // Sticky Note（彩色便签）
        const color = node.color ?? 'amber';
        return (
          <div
            key={node.id}
            data-board-text-node
            style={{ left: posX, top: posY, width: node.width ?? 210, minHeight: node.height ?? 116 }}
            onPointerDown={(e) => beginDrag(e, node)}
            onPointerMove={moveDrag}
            onPointerUp={(e) => endDrag(e, node)}
            onPointerCancel={(e) => endDrag(e, node)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (!locked) setEditingId(node.id);
            }}
            className={cn(
              'group pointer-events-auto absolute flex touch-none cursor-grab flex-col rounded-xl border p-3 shadow-card active:cursor-grabbing',
              STICKY_CLASSES[color],
            )}
          >
            <div
              className={cn(
                'mb-1.5 flex items-center justify-between transition-opacity',
                isSelected || isEditing
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100',
              )}
            >
              <div className="flex items-center gap-1.5">
                {SECTION_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`便签颜色 ${c}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      actions.updateBoardTextNode(viewId, node.id, { color: c });
                    }}
                    className={cn(
                      'h-4 w-4 rounded-full border border-black/15',
                      c === 'amber'
                        ? 'bg-amber-400'
                        : c === 'indigo'
                          ? 'bg-sky-400'
                          : c === 'emerald'
                            ? 'bg-emerald-400'
                            : c === 'rose'
                              ? 'bg-rose-400'
                              : 'bg-slate-400',
                    )}
                  />
                ))}
              </div>
              {!locked ? (
                <button
                  type="button"
                  aria-label="删除便签"
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.removeBoardTextNode(viewId, node.id);
                  }}
                  className="grid h-6 w-6 place-items-center rounded hover:bg-black/10"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            {isEditing ? (
              <textarea
                autoFocus
                defaultValue={node.text}
                rows={4}
                onBlur={(e) => {
                  actions.updateBoardTextNode(viewId, node.id, { text: e.target.value.trim() || '便签' });
                  setEditingId(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setEditingId(null);
                  }
                }}
                className="flex-1 resize-none bg-transparent text-[13px] leading-relaxed outline-none"
              />
            ) : (
              <p className="whitespace-pre-wrap text-[13px] leading-relaxed">
                {node.text || '点击输入便签内容…'}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}
