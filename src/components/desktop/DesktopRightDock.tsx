/**
 * 桌面右侧伴随工作栏（DesktopRightDock）：
 * - 默认三栏不拥挤：顶部 Segmented 切换「伴随编辑」与「Lumir AI」（⌘J 一键切换）；
 * - 宽屏（≥1240px）支持一键「并排模式」，同时展示「伴随编辑 + Lumir AI」边写边聊、一键插入；
 * - 左侧边缘支持鼠标拖拽实时改宽（单栏 360–680px，并排 720–1040px）；
 * - 可随时一键收起，把全屏让给白板 / 导图 / 看板画布。
 */

import { Suspense, lazy, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useApp } from '@/app/store';
import { DocEditorHost } from '@/components/editor/DocEditorHost';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';

/** AI 伴随对话与检索栈按需懒加载，不拖慢冷启动与纯手工记录场景。 */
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
  const viewportWidth = useViewportWidth();
  const canSplit = viewportWidth >= 1240;

  // 宽度记忆：单栏与并排模式分别记住用户拖好的宽度
  const [singleWidth, setSingleWidth] = useState(440);
  const [splitWidth, setSplitWidth] = useState(780);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number; isSplit: boolean; pointerId: number } | null>(null);

  const inCardPage = Boolean(state.ui.editorCardId && state.ui.editorMode === 'full');
  // 窄屏时并排自动降级为单栏 AI；中央已处于卡片整页时，右栏只承接 Lumir AI（避免同一张卡出现两次）
  const effectiveMode =
    inCardPage && (dock === 'editor' || dock === 'split')
      ? dock === 'split'
        ? 'ai'
        : 'closed'
      : dock === 'split' && !canSplit
        ? 'ai'
        : dock;

  if (effectiveMode === 'closed') return null;

  const isSplit = effectiveMode === 'split';
  const maxAllowed = Math.max(360, viewportWidth - (state.ui.desktopSidebarOpen ? 560 : 340));
  const targetWidth = isSplit
    ? Math.min(Math.max(700, splitWidth), Math.max(700, maxAllowed))
    : Math.min(Math.max(360, singleWidth), Math.min(680, maxAllowed));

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
      setSplitWidth(Math.round(Math.min(1040, Math.max(700, session.startW + delta))));
    } else {
      setSingleWidth(Math.round(Math.min(680, Math.max(360, session.startW + delta))));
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

  return (
    <aside
      aria-label="右侧伴随工作栏"
      data-desktop-right-dock={effectiveMode}
      style={{ width: targetWidth }}
      className={cn(
        'relative flex shrink-0 flex-col border-l border-line bg-surface',
        dragging ? 'transition-none' : 'transition-[width] duration-200 ease-out',
      )}
    >
      {/* 左侧边缘可拖拽调宽手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整右侧工作栏宽度"
        onPointerDown={onGutterDown}
        onPointerMove={onGutterMove}
        onPointerUp={onGutterEnd}
        onPointerCancel={onGutterEnd}
        className={cn(
          'group absolute inset-y-0 -left-[3px] z-30 w-[6px] cursor-col-resize',
          dragging && 'bg-accent-500/35',
        )}
      >
        <span
          className={cn(
            'pointer-events-none absolute inset-y-0 left-[2px] w-[2px] transition-colors',
            dragging ? 'bg-accent-500' : 'bg-transparent group-hover:bg-accent-400/70',
          )}
        />
      </div>

      {/* 顶栏切换器：中央在卡片整页时显示纯净 AI 顶栏；画布/列表 Side Peek 时显示 ⤢ 整页打开 + 切换器 */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-paper/85 px-2.5">
        {inCardPage ? (
          <div className="flex min-w-0 items-center gap-1.5 pl-1">
            <Icon name="sparkles" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
            <span className="truncate text-[12.5px] font-semibold text-ink-900">Lumir AI</span>
            <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[10.5px] font-medium text-ink-500">
              对照当前卡片
            </span>
          </div>
        ) : (
          <div
            role="tablist"
            aria-label="右侧栏视图切换"
            className="inline-flex items-center gap-0.5 rounded-lg bg-black/[0.045] p-[2px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={effectiveMode === 'editor' || isSplit}
              onClick={() => actions.setDesktopRightDock('editor')}
              className={cn(
                'press inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2.5 text-[12px] font-medium transition-all',
                effectiveMode === 'editor'
                  ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                  : isSplit
                    ? 'bg-surface/80 text-ink-800'
                    : 'text-ink-500 hover:text-ink-900',
              )}
            >
              <Icon name="edit" className="h-3.5 w-3.5" />
              <span>侧栏预览</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveMode === 'ai' || isSplit}
              onClick={() => actions.setDesktopRightDock('ai')}
              className={cn(
                'press inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2.5 text-[12px] font-medium transition-all',
                effectiveMode === 'ai'
                  ? 'bg-surface font-semibold text-accent-700 shadow-hairline'
                  : isSplit
                    ? 'bg-accent-50/90 text-accent-700'
                    : 'text-ink-500 hover:text-ink-900',
              )}
            >
              <Icon name="sparkles" className={cn('h-3.5 w-3.5', effectiveMode === 'ai' || isSplit ? 'text-accent-600' : 'text-ink-400')} />
              <span>AI</span>
            </button>
          </div>
        )}

        <div className="flex items-center gap-1">
          {!inCardPage && (effectiveMode === 'editor' || isSplit) && state.ui.editorCardId ? (
            <button
              type="button"
              onClick={() => actions.setEditorMode('full')}
              aria-label="整页打开此卡片"
              title="在中央主工作区整页打开此卡片"
              className="press inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium text-ink-600 transition-colors hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="expand" className="h-3.5 w-3.5" />
              <span>整页打开</span>
            </button>
          ) : null}

          {!inCardPage && canSplit && state.ui.editorCardId ? (
            <button
              type="button"
              onClick={() => actions.setDesktopRightDock(isSplit ? 'editor' : 'split')}
              aria-pressed={isSplit}
              data-desktop-split-toggle="true"
              title={
                isSplit
                  ? '退出并排模式'
                  : '并排对照预览与 AI（自动收起左侧栏保持三栏宽敞）'
              }
              className={cn(
                'press inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors',
                isSplit
                  ? 'bg-ink-900 text-white'
                  : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
              )}
            >
              <Icon name="columns" className="h-3.5 w-3.5" />
              <span>并排</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => (inCardPage ? actions.closeAiSheet() : actions.setDesktopRightDock('closed'))}
            aria-label="收起右侧栏"
            title="收起右侧栏"
            className="press grid h-6 w-6 place-items-center rounded-md text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-ink-800"
          >
            <Icon name="close" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 主体：单栏（编辑器 / AI）或宽屏并排（左编辑器 + 右 AI） */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {effectiveMode === 'editor' ? (
          <DocEditorHost mode="desktop-pane" />
        ) : effectiveMode === 'ai' ? (
          <Suspense fallback={<AiDockFallback />}>
            <AiSheet embedded />
          </Suspense>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className="flex min-h-0 min-w-[330px] flex-1 flex-col overflow-hidden border-r border-line">
              <DocEditorHost mode="desktop-pane" />
            </div>
            <div className="flex min-h-0 w-[372px] shrink-0 flex-col overflow-hidden xl:w-[396px]">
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
