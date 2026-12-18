/**
 * Lumir 2.0 · 右侧统一伴随栏（Inspector & Companion Dock）
 *
 * 彻底消灭旧版两套互相打架的开关，成为懂当前上下文的伴随工作台：
 * - 沉浸文档页：[目录与反链 | Lumir AI]（避免与中央文档双份编辑）；
 * - 列表/画布/图谱页：[侧栏预览 | 信息与反链 | Lumir AI]；
 * - 宽屏（≥ 1360px 且处于非文档页 + 有选中卡片）：提供「◫ 并排」模式（侧栏预览 + Lumir AI 并排），绝不擅自自动折叠用户左侧栏；
 * - 进入全页 Lumir AI 工作台时自动隐身，避免左右同时出现两个 AI；
 * - 左边缘支持拖拽实时改宽（单栏 340–620px，并排 680–1040px）。
 */

import { Suspense, lazy, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useApp, type DesktopRightDock as DockMode } from '@/app/store';
import { DocEditorHost } from '@/components/editor/DocEditorHost';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectCard } from '@/domain/selectors';
import { cardLabel } from '@/domain/types';
import { InspectorInfoPane } from './InspectorInfoPane';

const AiSheet = lazy(() => import('@/components/AiSheet').then((mod) => ({ default: mod.AiSheet })));

function AiDockFallback() {
  return (
    <div className="grid min-h-0 flex-1 place-items-center bg-surface text-caption text-ink-400">
      正在加载 Lumir AI…
    </div>
  );
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440));
  useEffect(() => {
    const sync = () => setWidth(window.innerWidth);
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  return width;
}

export function DesktopRightDock() {
  const { state, actions } = useApp();
  const dock = state.ui.desktopRightDock;
  const route = state.ui.route;
  const viewportWidth = useViewportWidth();
  const canSplit = viewportWidth >= 1360;

  const [singleWidth, setSingleWidth] = useState(380);
  const [splitWidth, setSplitWidth] = useState(720);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number; isSplit: boolean; pointerId: number } | null>(null);

  // 全页 Lumir AI 工作台激活时自动隐身右侧伴随栏
  if (route.kind === 'ai') return null;

  const inCardPage = route.kind === 'doc';
  const docPeekCard =
    inCardPage && state.ui.peekCardId && state.ui.peekCardId !== route.cardId
      ? selectCard(state.db, state.ui.peekCardId)
      : undefined;
  const hasDocPeek = Boolean(docPeekCard && docPeekCard.triageStatus !== 'trashed');

  const prevHistoryCardId =
    state.ui.editorHistory.length > 0
      ? state.ui.editorHistory[state.ui.editorHistory.length - 1]
      : null;
  const prevHistoryCard = prevHistoryCardId ? selectCard(state.db, prevHistoryCardId) : undefined;

  // 在沉浸文档页中：未打开侧栏对照卡时不重复显示「侧栏预览」或「并排」；
  // 通过引用触发「侧栏编辑」时，允许在右侧独立对照编辑目标卡片
  const effectiveMode: DockMode =
    inCardPage && !hasDocPeek && (dock === 'editor' || dock === 'split')
      ? dock === 'split'
        ? 'ai'
        : 'info'
      : inCardPage && hasDocPeek && dock === 'split'
        ? 'editor'
        : dock === 'split' && !canSplit
          ? 'ai'
          : dock;

  if (effectiveMode === 'closed') return null;

  const isSplit = effectiveMode === 'split';
  const sidebarWidth = state.ui.desktopSidebarOpen ? 236 : 0;
  const minMainWidth = 360;
  const availableForDock = Math.max(320, viewportWidth - sidebarWidth - minMainWidth);
  const rawTargetWidth = isSplit
    ? Math.min(Math.max(680, splitWidth), Math.max(680, availableForDock))
    : Math.min(Math.max(340, singleWidth), Math.min(620, Math.max(340, availableForDock)));
  const overlayMode = viewportWidth - sidebarWidth - rawTargetWidth < 320;
  const targetWidth = overlayMode ? Math.min(rawTargetWidth, Math.max(320, viewportWidth - 48)) : rawTargetWidth;

  const onGutterDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragRef.current = {
      startX: event.clientX,
      startW: targetWidth,
      isSplit,
      pointerId: event.pointerId,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    event.preventDefault();
  };

  const onGutterMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const delta = session.startX - event.clientX;
    if (session.isSplit) {
      setSplitWidth(Math.round(Math.min(1040, Math.max(680, session.startW + delta))));
    } else {
      setSingleWidth(Math.round(Math.min(620, Math.max(340, session.startW + delta))));
    }
  };

  const onGutterEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  const tabs: Array<{ id: 'editor' | 'info' | 'ai'; label: string }> = inCardPage
    ? hasDocPeek
      ? [
          { id: 'editor', label: '侧栏编辑' },
          { id: 'info', label: '目录与反链' },
          { id: 'ai', label: 'Lumir AI' },
        ]
      : [
          { id: 'info', label: '目录与反链' },
          { id: 'ai', label: 'Lumir AI' },
        ]
    : [
        { id: 'editor', label: '侧栏预览' },
        { id: 'info', label: '信息与反链' },
        { id: 'ai', label: 'Lumir AI' },
      ];

  return (
    <aside
      aria-label="右侧统一伴随栏"
      data-desktop-right-dock={effectiveMode}
      data-dock-overlay={overlayMode ? 'true' : undefined}
      style={{ width: targetWidth }}
      className={cn(
        'flex shrink-0 flex-col overflow-hidden bg-surface',
        overlayMode
          ? 'absolute inset-y-0 right-0 z-30 rounded-l-[12px] border-y border-l border-line shadow-float'
          : 'relative ml-2 rounded-[12px] border border-line/85 shadow-workspace',
        dragging ? 'transition-none' : 'transition-[width] duration-150 ease-out',
      )}
    >
      {/* 左侧边缘拖拽调宽手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整右侧工作栏宽度"
        onPointerDown={onGutterDown}
        onPointerMove={onGutterMove}
        onPointerUp={onGutterEnd}
        onPointerCancel={onGutterEnd}
        className={cn(
          'group absolute inset-y-0 -left-[5px] z-30 w-[8px] cursor-col-resize',
          dragging && 'bg-accent-500/35',
        )}
      >
        <span
          className={cn(
            'pointer-events-none absolute inset-y-0 left-[3px] w-[2px] transition-colors',
            dragging ? 'bg-accent-500' : 'bg-transparent group-hover:bg-accent-400/70',
          )}
        />
      </div>

      {/* 顶部统一上下文切换条（40px） */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 overflow-hidden border-b border-line-soft/80 bg-paper/75 px-2.5">
        <div
          role="tablist"
          aria-label="右侧伴随栏视图切换"
          className="inline-flex min-w-0 shrink items-center gap-0.5 rounded-lg bg-black/[0.045] p-[2px]"
        >
          {tabs.map((tab) => {
            const active =
              effectiveMode === tab.id ||
              (isSplit && (tab.id === 'editor' || tab.id === 'ai'));
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => actions.setDesktopRightDock(tab.id)}
                className={cn(
                  'press inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[6px] px-2 text-[11.5px] font-medium transition-all',
                  effectiveMode === tab.id
                    ? tab.id === 'ai'
                      ? 'bg-surface font-semibold text-accent-700 shadow-hairline'
                      : 'bg-surface font-semibold text-ink-950 shadow-hairline'
                    : isSplit && (tab.id === 'editor' || tab.id === 'ai')
                      ? 'bg-surface/75 text-ink-800'
                      : 'text-ink-500 hover:text-ink-900',
                )}
              >
                {tab.id === 'ai' ? (
                  <Icon
                    name="sparkles"
                    className={cn('h-3 w-3', active ? 'text-accent-600' : 'text-ink-400')}
                  />
                ) : null}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {!inCardPage && (effectiveMode === 'editor' || isSplit) && prevHistoryCard ? (
            <button
              type="button"
              onClick={actions.goBackEditor}
              aria-label={`返回上一张卡片：${cardLabel(prevHistoryCard)}`}
              title={`返回上一张卡：${cardLabel(prevHistoryCard)}`}
              data-dock-history-back="true"
              className={cn(
                'press inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md bg-paper-deep/90 text-[11px] font-medium text-ink-600 transition-colors hover:bg-black/[0.08] hover:text-ink-950',
                targetWidth >= 460 ? 'max-w-[92px] px-1.5' : 'w-6 justify-center px-0',
              )}
            >
              <Icon name="chevronLeft" className="h-3 w-3 shrink-0" />
              {targetWidth >= 460 ? (
                <span className="truncate">{cardLabel(prevHistoryCard)}</span>
              ) : null}
            </button>
          ) : null}

          {((!inCardPage && (effectiveMode === 'editor' || isSplit) && state.ui.editorCardId) ||
            (hasDocPeek && effectiveMode === 'editor' && docPeekCard)) ? (
            <button
              type="button"
              onClick={() => {
                if (hasDocPeek && docPeekCard) {
                  actions.openEditor(docPeekCard.id, 'full');
                } else {
                  actions.setEditorMode('full');
                }
              }}
              aria-label="整页展开此卡片"
              title="在中央主工作区整页展开此卡片"
              className="press grid h-6 w-6 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="expand" className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {!inCardPage && canSplit && state.ui.editorCardId ? (
            <button
              type="button"
              onClick={() => actions.setDesktopRightDock(isSplit ? 'editor' : 'split')}
              aria-pressed={isSplit}
              data-desktop-split-toggle="true"
              title={isSplit ? '退出并排模式' : '宽屏并排显示侧栏预览 + Lumir AI'}
              className={cn(
                'press inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-medium transition-colors',
                isSplit
                  ? 'bg-ink-950 text-surface'
                  : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
              )}
            >
              <Icon name="columns" className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">并排</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => actions.setDesktopRightDock('closed')}
            aria-label="收起右侧伴随栏"
            title="收起右侧伴随栏"
            className="press grid h-6 w-6 place-items-center rounded-md text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800"
          >
            <Icon name="close" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 主体：侧栏预览 / 信息与反链 / Lumir AI / 宽屏并排 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {effectiveMode === 'editor' ? (
          <DocEditorHost mode="desktop-pane" />
        ) : effectiveMode === 'info' ? (
          <InspectorInfoPane />
        ) : effectiveMode === 'ai' ? (
          <Suspense fallback={<AiDockFallback />}>
            <AiSheet embedded />
          </Suspense>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className="flex min-h-0 min-w-[330px] flex-1 flex-col overflow-hidden border-r border-line">
              <DocEditorHost mode="desktop-pane" />
            </div>
            <div className="flex min-h-0 w-[368px] shrink-0 flex-col overflow-hidden xl:w-[390px]">
              <Suspense fallback={<AiDockFallback />}>
                <AiSheet embedded />
              </Suspense>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
