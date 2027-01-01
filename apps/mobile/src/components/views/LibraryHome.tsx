/**
 * 「视图」Tab 的根层（支持嵌套文件夹筛选与移动视图归属）：
 * - 当当前库存在文件夹时，顶部展示一条轻量横向可滚文件夹筛选条（全部 / 未归档 / 各文件夹路径）；
 * - 每张视图卡片显示类型徽章、所属文件夹标签，并在右侧提供 ≥ 40px 的「移动至文件夹」按钮；
 * - 视图卡片与空态一键创建卡全面支持中英双语 i18n。
 */

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { TAB_SCROLL_TOP_EVENT, type TabScrollTopDetail } from '@/app/events';
import { useScrollMemory } from '@/app/scrollMemory';
import { Icon } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import {
  selectFolderPath,
  selectLibraryFolders,
  selectViewCardCount,
} from '@lumir/core/domain/selectors';
import { useI18n } from '@/i18n';
import { UNCATEGORIZED_LIB_ID, type ViewType } from '@lumir/core/domain/types';
import { ViewIcon } from './ViewIcon';

/** 空间视图图标底色收口（与桌面端对齐）：统一中性纸面底，避免四色糖果方块平铺 */
const VIEW_BADGE_TONE: Record<ViewType, string> = {
  board: 'bg-paper-deep text-ink-700',
  mindmap: 'bg-paper-deep text-ink-700',
  kanban: 'bg-paper-deep text-ink-700',
  pdf: 'bg-paper-deep text-ink-700',
};

const QUICK_VIEW_STARTERS: ReadonlyArray<{
  type: ViewType;
  zhTitle: string;
  enTitle: string;
  zhSubtitle: string;
  enSubtitle: string;
}> = [
  { type: 'board', zhTitle: '自由白板', enTitle: 'Whiteboard', zhSubtitle: '分区聚类与自由连线', enSubtitle: 'Sections and links' },
  { type: 'mindmap', zhTitle: '思维导图', enTitle: 'Mind Map', zhSubtitle: '把主题拆成树状脉络', enSubtitle: 'Tree hierarchy' },
  { type: 'kanban', zhTitle: '多列看板', enTitle: 'Kanban', zhSubtitle: '按阶段推进与待办清单', enSubtitle: 'Stages and todos' },
  { type: 'pdf', zhTitle: 'PDF 阅读', enTitle: 'PDF Reader', zhSubtitle: '手写批注与摘录成卡', enSubtitle: 'Annotate and excerpt' },
];

export function LibraryHome() {
  const { state, actions, view } = useApp();
  const { lang, t, viewType } = useI18n();
  const library = view.currentVault;
  const libraryId = view.currentVaultId;
  const isUncategorized = libraryId === UNCATEGORIZED_LIB_ID;
  const views = view.currentVaultViews;
  const folders = useMemo(
    () => selectLibraryFolders(state.db, libraryId),
    [state.db, libraryId],
  );
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(`views|${libraryId}`);
  const [selectedFolderFilter, setSelectedFolderFilter] = useState<'__all__' | '__root__' | string>('__all__');

  useEffect(() => {
    setSelectedFolderFilter('__all__');
  }, [libraryId]);

  // 当前选中的文件夹被删后自动回落「全部」
  useEffect(() => {
    if (
      selectedFolderFilter !== '__all__' &&
      selectedFolderFilter !== '__root__' &&
      !folders.some((f) => f.id === selectedFolderFilter)
    ) {
      setSelectedFolderFilter('__all__');
    }
  }, [folders, selectedFolderFilter]);

  const filteredViews = useMemo(() => {
    if (selectedFolderFilter === '__all__') return views;
    if (selectedFolderFilter === '__root__') return views.filter((v) => !v.folderId);
    return views.filter((v) => v.folderId === selectedFolderFilter);
  }, [views, selectedFolderFilter]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TabScrollTopDetail>).detail;
      if (detail?.tab !== 'views') return;
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener(TAB_SCROLL_TOP_EVENT, handler);
    return () => window.removeEventListener(TAB_SCROLL_TOP_EVENT, handler);
  }, [scrollRef]);

  const folderLabelOf = (folderId: string | null | undefined) => {
    if (!folderId) return null;
    const path = selectFolderPath(state.db, libraryId, folderId);
    return path.length > 0 ? path.map((p) => p.title).join(' / ') : null;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-views-tab="true">
      <div className="mx-auto flex w-full max-w-2xl shrink-0 items-center justify-between gap-2 px-4 pb-1 pt-3">
        <p className="min-w-0 truncate text-micro font-semibold tracking-wide text-ink-400">
          {views.length > 0
            ? t(`共 ${views.length} 个视图`, `${views.length} views`)
            : t('空间视图', 'Spatial views')}
        </p>
        {!isUncategorized ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => actions.openNewViewSheet()}
              aria-label={t(`在「${library.title}」新建视图`, `New view in "${library.title}"`)}
              className="press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-ink-900 px-3.5 text-caption font-semibold text-white shadow-hairline transition-colors hover:bg-ink-800"
            >
              <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
              {t('新建视图', 'New view')}
            </button>
          </div>
        ) : null}
      </div>

      {/* 视图归属文件夹筛选条（仅当主库有文件夹且有视图时显示） */}
      {!isUncategorized && folders.length > 0 && views.length > 0 ? (
        <div className="no-scrollbar mx-auto flex w-full max-w-2xl shrink-0 items-center gap-1.5 overflow-x-auto px-4 pb-1 pt-1.5">
          <button
            type="button"
            onClick={() => setSelectedFolderFilter('__all__')}
            aria-pressed={selectedFolderFilter === '__all__'}
            className={cn(
              'press inline-flex h-8 shrink-0 items-center rounded-xl px-2.5 text-micro font-medium transition-colors',
              selectedFolderFilter === '__all__'
                ? 'bg-ink-900 text-white'
                : 'bg-black/[0.045] text-ink-600 hover:bg-black/[0.08]',
            )}
          >
            {t('全部', 'All')}
          </button>
          <button
            type="button"
            onClick={() => setSelectedFolderFilter('__root__')}
            aria-pressed={selectedFolderFilter === '__root__'}
            className={cn(
              'press inline-flex h-8 shrink-0 items-center rounded-xl px-2.5 text-micro font-medium transition-colors',
              selectedFolderFilter === '__root__'
                ? 'bg-ink-900 text-white'
                : 'bg-black/[0.045] text-ink-600 hover:bg-black/[0.08]',
            )}
          >
            {t('未分组', 'Unfiled')}
          </button>
          {folders.map((folder) => {
            const pathLabel = selectFolderPath(state.db, libraryId, folder.id)
              .map((p) => p.title)
              .join(' / ');
            const active = selectedFolderFilter === folder.id;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => setSelectedFolderFilter(folder.id)}
                aria-pressed={active}
                className={cn(
                  'press inline-flex h-8 max-w-[11rem] shrink-0 items-center gap-1 rounded-xl px-2.5 text-micro font-medium transition-colors',
                  active
                    ? 'bg-ink-900 text-white'
                    : 'bg-black/[0.045] text-ink-600 hover:bg-black/[0.08]',
                )}
              >
                <Icon name="folder" className="h-3 w-3 shrink-0 opacity-75" />
                <span className="truncate">{pathLabel}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-tab-list pt-2"
      >
        <div className="mx-auto max-w-2xl">
          {isUncategorized ? (
            <div className="py-10">
              <EmptyState
                icon={<Icon name="inbox" className="h-6 w-6" />}
                title={t('收集箱不建视图', 'No views in Inbox')}
                description={t(
                  '把卡片归入主库后，就可以在主库里用白板、导图或看板整理。',
                  'Move cards into a library to organize them with whiteboards, mind maps, or kanban.',
                )}
                action={
                  <button
                    type="button"
                    onClick={() => actions.openVaultSheet()}
                    className="press h-10 rounded-full bg-ink-900 px-4 text-caption font-semibold text-white shadow-card"
                  >
                    {t('切换主库', 'Switch library')}
                  </button>
                }
              />
            </div>
          ) : views.length === 0 ? (
            <div className="py-6">
              <div className="mb-4 px-1">
                <h2 className="text-headline font-semibold tracking-tight text-ink-900">
                  {t(`给「${library.title}」建第一个视图`, `Create your first view in "${library.title}"`)}
                </h2>
                <p data-explain="" className="mt-1 text-caption text-ink-400">
                  {t('选一种方式展开卡片，随时可以增删或互相转换。', 'Choose a spatial view to organize cards.')}
                </p>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {QUICK_VIEW_STARTERS.map((starter) => (
                  <button
                    key={starter.type}
                    type="button"
                    onClick={() => {
                      if (starter.type === 'pdf') {
                        actions.openNewViewSheet('pdf');
                        return;
                      }
                      actions.createView(lang === 'en' ? starter.enTitle : starter.zhTitle, starter.type);
                    }}
                    className="press group flex items-center gap-3.5 rounded-2xl border border-line-soft bg-surface p-4 text-left shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                  >
                    <span
                      className={cn(
                        'grid h-10 w-10 shrink-0 place-items-center rounded-xl',
                        VIEW_BADGE_TONE[starter.type],
                      )}
                    >
                      <ViewIcon viewType={starter.type} className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-body-lg font-semibold text-ink-900">
                        {t(starter.zhTitle, starter.enTitle)}
                      </span>
                      <span data-explain="" className="mt-0.5 block text-caption text-ink-400">
                        {t(starter.zhSubtitle, starter.enSubtitle)}
                      </span>
                    </span>
                    <Icon
                      name="chevronRight"
                      className="h-4 w-4 shrink-0 text-ink-300 transition-transform group-hover:translate-x-0.5 sm:hidden"
                    />
                  </button>
                ))}
              </div>
            </div>
          ) : filteredViews.length === 0 ? (
            <div className="py-10">
              <EmptyState
                icon={<Icon name="folder" className="h-5 w-5" />}
                title={t('这个文件夹里还没有视图', 'No views in this folder')}
                description={t('点击任意视图右侧的文件夹按钮即可移入。', 'Tap the folder icon on any view to move it here.')}
                action={
                  <button
                    type="button"
                    onClick={() => setSelectedFolderFilter('__all__')}
                    className="press h-9 rounded-full bg-paper-deep px-4 text-caption font-medium text-ink-700"
                  >
                    {t('查看全部视图', 'Show all views')}
                  </button>
                }
              />
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {filteredViews.map((entry) => {
                const cardCount = selectViewCardCount(state.db, entry.id);
                const folderLabel = folderLabelOf(entry.folderId);
                return (
                  <div
                    key={entry.id}
                    className="group flex w-full items-center gap-1 rounded-2xl border border-line-soft/90 bg-surface pl-3.5 pr-1.5 py-2 shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                  >
                    <button
                      type="button"
                      onClick={() => actions.openView(entry.id)}
                      aria-label={t(
                        `打开${viewType(entry.viewType)}「${entry.title}」`,
                        `Open ${viewType(entry.viewType)} "${entry.title}"`,
                      )}
                      className="press flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span
                        className={cn(
                          'grid h-10 w-10 shrink-0 place-items-center rounded-xl',
                          VIEW_BADGE_TONE[entry.viewType],
                        )}
                      >
                        <ViewIcon viewType={entry.viewType} className="h-[19px] w-[19px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body-lg font-semibold tracking-[-0.01em] text-ink-900">
                          {entry.title}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 truncate text-caption text-ink-400">
                          <span>
                            {entry.viewType === 'pdf' && entry.config?.pdf
                              ? t(
                                  `PDF · ${entry.config.pdf.pageCount} 页 · ${cardCount} 张卡片`,
                                  `PDF · ${entry.config.pdf.pageCount}p · ${cardCount} cards`,
                                )
                              : t(
                                  `${viewType(entry.viewType)} · ${cardCount} 张卡片`,
                                  `${viewType(entry.viewType)} · ${cardCount} cards`,
                                )}
                          </span>
                          {folderLabel ? (
                            <span className="inline-flex max-w-[9rem] items-center gap-0.5 truncate rounded bg-paper-deep px-1.5 py-0.5 text-[10.5px] text-ink-500">
                              <Icon name="folder" className="h-2.5 w-2.5 shrink-0" />
                              <span className="truncate">{folderLabel}</span>
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                    {folders.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => actions.openViewFolderPicker(entry.id)}
                        aria-label={t(`移动「${entry.title}」到文件夹`, `Move "${entry.title}" to folder`)}
                        title={t('移动到文件夹', 'Move to folder')}
                        className="press grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-400 hover:bg-black/[0.05] hover:text-ink-800"
                      >
                        <Icon name="folderMove" className="h-4 w-4" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => actions.openView(entry.id)}
                      aria-hidden="true"
                      tabIndex={-1}
                      className="press grid h-10 w-8 shrink-0 place-items-center rounded-xl text-ink-300"
                    >
                      <Icon name="chevronRight" className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
