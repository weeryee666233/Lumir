/**
 * 视图工作区分发器（Lumir 2.0）：
 * - 直接把空间视图核心控制挂载到 40px 统一顶栏右侧上下文槽（[画布 | 成文] · ＋ 卡片仓 · 导出 ▾ · •••），
 *   彻底取消旧版独立 52px DesktopViewHeader，画布可见高度立增 52px！
 * - 完整保留全部功能：重命名视图、移至文件夹、白板↔导图互转、AI 编排/总结、成文导出（Markdown / Word / 打印 / 合成新卡）、删除视图。
 */

import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { ASSEMBLE_ACTION_EVENT, type AssembleActionDetail } from '@/app/events';
import { TopbarSlot } from '@/components/desktop/TopbarSlot';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectLibraryFolderTree } from '@/domain/selectors';
import type { WorkspaceView } from '@/domain/types';

const AssembleView = lazy(() => import('./AssembleView').then((mod) => ({ default: mod.AssembleView })));
const BoardView = lazy(() => import('./BoardView').then((mod) => ({ default: mod.BoardView })));
const KanbanView = lazy(() => import('./KanbanView').then((mod) => ({ default: mod.KanbanView })));
const MindMapView = lazy(() => import('./MindMapView').then((mod) => ({ default: mod.MindMapView })));
const PdfView = lazy(() => import('./PdfView').then((mod) => ({ default: mod.PdfView })));

function CanvasFallback({ label }: { label: string }) {
  return (
    <div className="grid flex-1 place-items-center bg-paper-deep/65 text-body text-ink-400">
      {label}
    </div>
  );
}

function renderCanvas(folder: WorkspaceView) {
  switch (folder.viewType) {
    case 'mindmap':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备思维导图…" />}>
          <MindMapView activeView={folder} />
        </Suspense>
      );
    case 'board':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备自由白板…" />}>
          <BoardView activeView={folder} />
        </Suspense>
      );
    case 'kanban':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备看板视图…" />}>
          <KanbanView activeView={folder} />
        </Suspense>
      );
    case 'pdf':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备 PDF 阅读视图…" />}>
          <PdfView activeView={folder} />
        </Suspense>
      );
    default:
      return null;
  }
}

export function ViewWorkspace() {
  const { state, actions, view } = useApp();
  const activeView = view.currentView;
  const displayMode = state.ui.viewDisplayMode;
  const hostRef = useRef<HTMLDivElement | null>(null);

  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [movePickerOpen, setMovePickerOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const exportRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setExportMenuOpen(false);
    setMoreMenuOpen(false);
    setMovePickerOpen(false);
    setRenaming(false);
    setConfirmDelete(false);
  }, [activeView?.id]);

  useEffect(() => {
    if (!exportMenuOpen && !moreMenuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (exportMenuOpen && exportRef.current && !exportRef.current.contains(target)) {
        setExportMenuOpen(false);
      }
      if (moreMenuOpen && moreRef.current && !moreRef.current.contains(target)) {
        setMoreMenuOpen(false);
        setMovePickerOpen(false);
        setConfirmDelete(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [exportMenuOpen, moreMenuOpen]);

  const motionKey = activeView ? `${activeView.viewType}:${activeView.id}:${displayMode}` : '';

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !motionKey) return;
    host.classList.remove('animate-view-in');
    void host.offsetWidth;
    host.classList.add('animate-view-in');
  }, [motionKey]);

  if (!activeView) return null;

  const isAssemble = displayMode === 'assemble';
  const isPdf = activeView.viewType === 'pdf';
  const shelfOpen = Boolean(state.ui.cardShelf && state.ui.cardShelf.viewId === activeView.id);

  const dispatchAssembleAction = (action: AssembleActionDetail['action']) => {
    setExportMenuOpen(false);
    window.dispatchEvent(
      new CustomEvent<AssembleActionDetail>(ASSEMBLE_ACTION_EVENT, {
        detail: { viewId: activeView.id, action },
      }),
    );
  };

  const toggleCardShelf = () => {
    if (shelfOpen) {
      actions.closeCardShelf();
    } else {
      actions.openCardShelf({ viewId: activeView.id });
    }
  };

  const commitRename = () => {
    const trimmed = titleDraft.trim();
    setRenaming(false);
    if (trimmed && trimmed !== activeView.title) {
      actions.renameView(activeView.id, trimmed);
    }
  };

  const folderTree = selectLibraryFolderTree(state.db, activeView.libraryId);

  return (
    <div
      ref={hostRef}
      data-view-host="true"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col animate-view-in"
    >
      {/* 复用 40px 统一顶栏右侧上下文槽 */}
      <TopbarSlot>
        {/* 1. 模式分段切换：[画布 | 成文拼装]（PDF 为 [原件 | 摘录成文]） */}
        <div
          role="tablist"
          aria-label="视图浏览模式"
          className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-line bg-paper-deep p-0.5 text-[11.5px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={!isAssemble}
            onClick={() => actions.setViewDisplayMode('canvas')}
            className={cn(
              'press h-6 rounded-md px-2 font-medium transition-all',
              !isAssemble
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'text-ink-500 hover:text-ink-800',
            )}
          >
            {isPdf ? '原件' : '画布'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isAssemble}
            onClick={() => actions.setViewDisplayMode('assemble')}
            className={cn(
              'press h-6 rounded-md px-2 font-medium transition-all',
              isAssemble
                ? 'bg-surface font-semibold text-accent-700 shadow-hairline'
                : 'text-ink-500 hover:text-ink-800',
            )}
          >
            {isPdf ? '摘录成文' : '成文拼装'}
          </button>
        </div>

        {/* 2. ＋ 卡片仓（仅非 PDF 画布态显示，支持一键打开伴随式卡片仓拖入卡片） */}
        {!isAssemble && !isPdf ? (
          <button
            type="button"
            onClick={toggleCardShelf}
            aria-pressed={shelfOpen}
            title="打开伴随卡片仓，拖拽卡片到画布"
            className={cn(
              'press inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[12px] font-medium transition-colors',
              shelfOpen
                ? 'border-accent-200 bg-accent-50 text-accent-700'
                : 'border-line bg-surface text-ink-700 hover:border-line-strong hover:text-ink-950',
            )}
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">卡片仓</span>
          </button>
        ) : null}

        {/* 3. 导出（成文态为完整下拉：合成新卡 / Markdown / Word / 打印；画布态直开导出面板） */}
        {isAssemble ? (
          <div ref={exportRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setExportMenuOpen((prev) => !prev);
                setMoreMenuOpen(false);
              }}
              aria-expanded={exportMenuOpen}
              className="press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
            >
              <Icon name="download" className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">导出</span>
              <Icon name="chevronDown" className="h-3 w-3 opacity-60" />
            </button>

            {exportMenuOpen ? (
              <div
                role="menu"
                className="animate-pop-in absolute right-0 top-full z-50 mt-1.5 w-48 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => dispatchAssembleAction('synthesize')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-accent-700 hover:bg-accent-50"
                >
                  <Icon name="file" className="h-3.5 w-3.5 text-accent-600" />
                  <span>合成新文档卡</span>
                </button>
                <div className="my-1 h-px bg-line-soft" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => dispatchAssembleAction('md')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                >
                  <Icon name="download" className="h-3.5 w-3.5 text-ink-400" />
                  <span>导出 Markdown (.md)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => dispatchAssembleAction('docx')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                >
                  <Icon name="download" className="h-3.5 w-3.5 text-ink-400" />
                  <span>导出 Word (.docx)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => dispatchAssembleAction('print')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                >
                  <Icon name="print" className="h-3.5 w-3.5 text-ink-400" />
                  <span>打印 / 另存为 PDF</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => actions.openShare({ viewId: activeView.id })}
            title="导出视图结构化 Markdown / 打印"
            className="press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
          >
            <Icon name="share" className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">导出</span>
          </button>
        )}

        {/* 4. ••• 视图菜单（重命名 / 移至文件夹 / 白板↔导图互转 / AI 编排 / 删除） */}
        <div ref={moreRef} className="relative">
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen((prev) => !prev);
              setExportMenuOpen(false);
              setConfirmDelete(false);
            }}
            aria-label="视图菜单"
            aria-expanded={moreMenuOpen}
            className="press grid h-7 w-7 place-items-center rounded-md text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
          >
            <Icon name="more" className="h-4 w-4" />
          </button>

          {moreMenuOpen ? (
            <div
              role="menu"
              className="animate-pop-in absolute right-0 top-full z-50 mt-1.5 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setTitleDraft(activeView.title);
                  setRenaming(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                <span>重命名视图</span>
              </button>

              {folderTree.length > 0 ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setMovePickerOpen((prev) => !prev)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                  >
                    <span className="flex items-center gap-2">
                      <Icon name="folderMove" className="h-3.5 w-3.5 text-ink-400" />
                      <span>移至文件夹…</span>
                    </span>
                    <Icon
                      name="chevronDown"
                      className={cn('h-3 w-3 text-ink-400 transition-transform', movePickerOpen && 'rotate-180')}
                    />
                  </button>
                  {movePickerOpen ? (
                    <div className="my-1 max-h-40 overflow-y-auto rounded-lg border border-line-soft bg-paper/75 p-1">
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setMovePickerOpen(false);
                          actions.moveViewToFolder(activeView.id, null);
                        }}
                        className={cn(
                          'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px]',
                          !activeView.folderId
                            ? 'bg-accent-50 font-semibold text-accent-700'
                            : 'text-ink-600 hover:bg-black/[0.05]',
                        )}
                      >
                        <span>主库根目录</span>
                      </button>
                      {folderTree.map((node) => (
                        <button
                          key={node.id}
                          type="button"
                          style={{ paddingLeft: `${8 + node.depth * 12}px` }}
                          onClick={() => {
                            setMoreMenuOpen(false);
                            setMovePickerOpen(false);
                            actions.moveViewToFolder(activeView.id, node.id, activeView.libraryId);
                          }}
                          className={cn(
                            'flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[11.5px]',
                            activeView.folderId === node.id
                              ? 'bg-accent-50 font-semibold text-accent-700'
                              : 'text-ink-600 hover:bg-black/[0.05]',
                          )}
                        >
                          <Icon name="folder" className="h-3 w-3 shrink-0 text-ink-400" />
                          <span className="truncate">{node.title}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null}

              {activeView.viewType === 'board' ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    actions.createMindmapFromBoard(activeView.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                >
                  <Icon name="mindmap" className="h-3.5 w-3.5 text-ink-400" />
                  <span>从分区生成导图</span>
                </button>
              ) : null}

              {activeView.viewType === 'mindmap' ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    actions.flattenMindmapToBoard(activeView.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                >
                  <Icon name="board" className="h-3.5 w-3.5 text-ink-400" />
                  <span>平铺为白板分区</span>
                </button>
              ) : null}

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  actions.openAiSheet({
                    scope: 'current',
                    initialPrompt: isPdf
                      ? '请先读取当前 PDF 视图下挂载的全部摘录与手写卡片，按主题提炼核心要点、关键疑问与下一步整理建议。'
                      : '请先查看当前视图结构，再把本库尚未上板的卡片按主题分组/建分支挂载进去，必要时补充关键关系连线。',
                    autoSend: true,
                  });
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-accent-700 hover:bg-accent-50"
              >
                <Icon name="sparkles" className="h-3.5 w-3.5 text-accent-600" />
                <span>{isPdf ? 'AI 总结 PDF 摘录' : 'AI 编排当前视图'}</span>
              </button>

              <div className="my-1 h-px bg-line-soft" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true);
                    return;
                  }
                  setMoreMenuOpen(false);
                  actions.deleteView(activeView.id);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
              >
                <Icon name="trash" className="h-3.5 w-3.5" />
                <span>{confirmDelete ? '再点一次确认删除' : '删除此视图'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </TopbarSlot>

      {/* 轻量行内重命名弹窗 */}
      {renaming ? (
        <div className="fixed inset-0 z-[90] flex items-start justify-center pt-[16vh]">
          <div className="absolute inset-0 bg-ink-950/25 backdrop-blur-[2px]" onClick={() => setRenaming(false)} />
          <div className="animate-pop-in relative z-10 w-[min(420px,calc(100vw-32px))] rounded-2xl border border-line bg-surface p-4 shadow-dialog">
            <h2 className="text-[14px] font-semibold text-ink-950">重命名视图</h2>
            <input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitRename();
                if (e.key === 'Escape') setRenaming(false);
              }}
              className="mt-3 h-9 w-full rounded-lg border border-line bg-paper px-3 text-[13.5px] text-ink-950 outline-none focus:border-accent-500"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenaming(false)}
                className="press h-8 rounded-lg px-3 text-[12px] text-ink-500 hover:bg-paper-deep"
              >
                取消
              </button>
              <button
                type="button"
                onClick={commitRename}
                className="press h-8 rounded-lg bg-ink-950 px-3.5 text-[12px] font-medium text-surface"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isAssemble ? (
        <Suspense fallback={<CanvasFallback label="正在准备拼装成文视图…" />}>
          <AssembleView activeView={activeView} />
        </Suspense>
      ) : (
        renderCanvas(activeView)
      )}
    </div>
  );
}
