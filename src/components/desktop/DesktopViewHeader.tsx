/**
 * 桌面空间视图页头（52px）：
 * 左侧：面包屑（知识库 › 主库名 › 视图名）+ 类型徽章（白板 / 导图 / 看板）
 * 右侧：✨ AI 编排视图 · ＋ 放入卡片（打开伴随式卡片仓）· 分享/导出 · ••• 视图菜单
 */

import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { ViewIcon } from '@/components/views/ViewIcon';
import { selectFolderPath } from '@/domain/selectors';
import { VIEW_TYPE_LABELS } from '@/domain/types';

export function DesktopViewHeader() {
  const { state, actions, view } = useApp();
  const activeView = view.currentView;
  const library = view.currentVault;
  const displayMode = state.ui.viewDisplayMode;

  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMenuOpen(false);
    setRenaming(false);
    setConfirmDelete(false);
  }, [activeView?.id]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
        setConfirmDelete(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  if (!activeView) return null;

  const submitRename = () => {
    const trimmed = titleDraft.trim();
    setRenaming(false);
    if (trimmed && trimmed !== activeView.title) {
      actions.renameView(activeView.id, trimmed);
    }
  };

  return (
    <header className="@container relative z-20 flex h-[52px] shrink-0 items-center gap-2 border-b border-line-soft bg-paper/92 px-3 @[680px]:gap-2.5 @[680px]:px-5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        <nav aria-label="视图位置" className="hidden min-w-0 shrink-0 items-center gap-1 text-[12px] text-ink-400 @[520px]:flex">
          <button
            type="button"
            onClick={actions.openLibrariesOverview}
            className="press hidden shrink-0 whitespace-nowrap rounded px-1 py-0.5 hover:bg-black/[0.05] hover:text-ink-800 @[700px]:inline-flex"
          >
            知识库
          </button>
          <Icon name="chevronRight" className="hidden h-3 w-3 shrink-0 text-ink-300 @[700px]:block" />
          <button
            type="button"
            onClick={() => actions.openVaultCards(library.id)}
            title={`回到主库「${library.title}」`}
            className="press inline-flex max-w-[116px] shrink-0 items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 hover:bg-black/[0.05] hover:text-ink-800 @[700px]:max-w-[140px]"
          >
            <span aria-hidden="true" className="shrink-0">{library.icon}</span>
            <span className="truncate">{library.title}</span>
          </button>
          {activeView.folderId
            ? selectFolderPath(state.db, activeView.libraryId, activeView.folderId).map((seg) => (
                <span key={seg.id} className="inline-flex min-w-0 shrink items-center gap-1">
                  <Icon name="chevronRight" className="h-3 w-3 shrink-0 text-ink-300" />
                  <button
                    type="button"
                    onClick={() => actions.selectFolder(seg.id, activeView.libraryId)}
                    title={`查看文件夹「${seg.title}」的卡片`}
                    className="press inline-flex max-w-[110px] items-center gap-1 truncate whitespace-nowrap rounded px-1 py-0.5 hover:bg-black/[0.05] hover:text-ink-800"
                  >
                    <Icon name="folder" className="h-3 w-3 shrink-0 text-ink-400" />
                    <span className="truncate">{seg.title}</span>
                  </button>
                </span>
              ))
            : null}
          <Icon name="chevronRight" className="h-3 w-3 shrink-0 text-ink-300" />
        </nav>

        {renaming ? (
          <input
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={submitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitRename();
              if (e.key === 'Escape') setRenaming(false);
            }}
            aria-label="重命名视图"
            className="h-7 w-40 min-w-0 rounded-md border border-accent-400 bg-surface px-2 text-[14px] font-semibold text-ink-950 outline-none @[680px]:w-44"
          />
        ) : (
          <h1
            onDoubleClick={() => {
              setTitleDraft(activeView.title);
              setRenaming(true);
            }}
            title={`${activeView.title}（双击重命名视图）`}
            className="min-w-0 truncate text-[14.5px] font-semibold tracking-[-0.015em] text-ink-950 @[680px]:text-[15px]"
          >
            {activeView.title}
          </h1>
        )}

        <span
          className={
            activeView.viewType === 'pdf'
              ? 'hidden h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] bg-rose-50 px-1.5 text-[11px] font-medium text-rose-600 @[760px]:inline-flex'
              : 'hidden h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] bg-black/[0.05] px-1.5 text-[11px] font-medium text-ink-500 @[760px]:inline-flex'
          }
        >
          <ViewIcon
            viewType={activeView.viewType}
            className={activeView.viewType === 'pdf' ? 'h-3 w-3 text-rose-500' : 'h-3 w-3 text-ink-400'}
          />
          <span>
            {activeView.viewType === 'pdf' && activeView.config?.pdf
              ? `PDF · ${activeView.config.pdf.pageCount} 页`
              : VIEW_TYPE_LABELS[activeView.viewType]}
          </span>
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1 @[680px]:gap-1.5">
        {/* P0-2：画布 / 顺序成文模式切换 */}
        <div
          role="tablist"
          aria-label="视图浏览模式"
          className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-black/[0.045] p-[2px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={displayMode === 'canvas'}
            title={activeView.viewType === 'pdf' ? '原件阅读模式' : '空间画布模式'}
            onClick={() => actions.setViewDisplayMode('canvas')}
            className={cn(
              'press inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[6px] px-2 text-[11.5px] font-medium transition-all',
              displayMode === 'canvas'
                ? 'bg-surface font-semibold text-ink-950 shadow-hairline'
                : 'text-ink-500 hover:text-ink-900',
            )}
          >
            <ViewIcon viewType={activeView.viewType} className="h-3 w-3 shrink-0" />
            <span className="hidden @[400px]:inline">{activeView.viewType === 'pdf' ? '原件' : '画布'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={displayMode === 'assemble'}
            onClick={() => actions.setViewDisplayMode('assemble')}
            title="按当前视图结构顺序拼装成连续长文，支持就地编辑与导出 Word/Markdown"
            className={cn(
              'press inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[6px] px-2 text-[11.5px] font-medium transition-all',
              displayMode === 'assemble'
                ? 'bg-surface font-semibold text-accent-700 shadow-hairline'
                : 'text-ink-500 hover:text-ink-900',
            )}
          >
            <Icon name="bookOpen" className="h-3 w-3 shrink-0" />
            <span className="hidden @[400px]:inline">成文阅读</span>
          </button>
        </div>

        <button
          type="button"
          title={activeView.viewType === 'pdf' ? 'AI 总结当前 PDF 摘录' : 'AI 编排当前视图'}
          onClick={() =>
            actions.openAiSheet({
              scope: 'current',
              initialPrompt:
                activeView.viewType === 'pdf'
                  ? '请先读取当前 PDF 视图下挂载的全部摘录与手写卡片，按主题提炼核心要点、关键疑问与下一步整理建议。'
                  : '请先查看当前视图结构，再把本库尚未上板的卡片按主题分组/建分支挂载进去，必要时补充关键关系连线。',
              autoSend: true,
            })
          }
          className="press inline-flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-accent-700"
        >
          <Icon name="sparkles" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
          <span className="hidden @[600px]:inline">
            {activeView.viewType === 'pdf' ? 'AI 总结摘录' : 'AI 编排'}
          </span>
        </button>

        {displayMode !== 'assemble' ? (
          <button
            type="button"
            onClick={() => actions.openShare({ viewId: activeView.id })}
            aria-label="导出视图大纲"
            title="导出结构化 Markdown / 打印"
            className="press grid h-7 w-7 shrink-0 place-items-center rounded-lg text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
          >
            <Icon name="share" className="h-4 w-4" />
          </button>
        ) : null}

        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => {
              setMenuOpen((prev) => !prev);
              setConfirmDelete(false);
            }}
            aria-label="视图菜单"
            aria-expanded={menuOpen}
            className="press grid h-7 w-7 place-items-center rounded-lg text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
          >
            <Icon name="more" className="h-4 w-4" />
          </button>

          {menuOpen ? (
            <div
              role="menu"
              className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-48 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-float"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setTitleDraft(activeView.title);
                  setRenaming(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-caption text-ink-700 hover:bg-paper-deep hover:text-ink-950"
              >
                <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                <span>重命名视图</span>
              </button>

              {activeView.viewType === 'board' ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    actions.createMindmapFromBoard(activeView.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-caption text-ink-700 hover:bg-paper-deep hover:text-ink-950"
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
                    setMenuOpen(false);
                    actions.flattenMindmapToBoard(activeView.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-caption text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                >
                  <Icon name="board" className="h-3.5 w-3.5 text-ink-400" />
                  <span>平铺为白板分区</span>
                </button>
              ) : null}

              <div className="my-1 h-px bg-line-soft" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true);
                    return;
                  }
                  setMenuOpen(false);
                  actions.deleteView(activeView.id);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-caption font-medium text-rose-600 hover:bg-rose-50"
              >
                <Icon name="trash" className="h-3.5 w-3.5" />
                <span>{confirmDelete ? '再点一次确认删除' : '删除此视图'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
