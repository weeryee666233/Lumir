/**
 * 卡片页统一轻筛选条：把「文件夹 + 标签 + 日期聚焦 + 收集箱整理」收进唯一一行。
 *
 * 视觉降噪原则：
 * - 不再在卡片上方堆叠文件夹栏、收集箱提示行、筛选胶囊行三层横条；
 * - 文件夹 `+` 与管理合二为一，打开 FolderSheet 即可新建或管理；
 * - 始终给 `# 标签` 留一个安静、清晰的一键入口（命中标签筛选时直接变为可清除的 `#标签 ×` 胶囊）。
 */

import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  selectFolderCardCount,
  selectLibraryCardCount,
  selectLibraryFolderTree,
} from '@/domain/selectors';
import { formatReadableDate, todayKey } from '@/lib/date';
import { UNCATEGORIZED_LIB_ID } from '@/domain/types';

export function FolderBar() {
  const { state, actions, view } = useApp();
  const vaultId = view.currentVaultId;
  const isInbox = vaultId === UNCATEGORIZED_LIB_ID;
  const folders = selectLibraryFolderTree(state.db, vaultId);
  const total = selectLibraryCardCount(state.db, vaultId);
  const tagFilter = state.db.prefs.tagFilter ?? null;
  const dateFilter = state.db.prefs.selectedDateFilter ?? null;
  const today = todayKey();

  // 桌面左侧栏展开时已直接展示当前主库的全部文件夹，避免在此重复堆叠两行胶囊；
  // 仅当侧栏收起，或存在激活的日期/标签筛选时显示此条。
  const showFolderChips = !state.ui.desktopSidebarOpen && (!isInbox || folders.length > 0);

  if (!showFolderChips && !dateFilter && !tagFilter) return null;

  const chip = (label: string, count: number, active: boolean, onClick: () => void, testId: string) => (
    <button
      key={testId}
      type="button"
      onClick={onClick}
      aria-pressed={active}
      data-folder-chip={testId}
      className={cn(
        'press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors',
        active
          ? 'bg-ink-900 text-white shadow-hairline'
          : 'bg-black/[0.045] text-ink-600 hover:bg-black/[0.08] hover:text-ink-900',
      )}
    >
      <span className="max-w-[9rem] truncate">{label}</span>
      <span
        className={cn(
          'font-mono text-[10.5px] tabular-nums',
          active ? 'text-white/65' : 'text-ink-400',
        )}
      >
        {count}
      </span>
    </button>
  );

  return (
    <div className="shrink-0 border-b border-line-soft/75 bg-paper px-6 py-2">
      <div
        data-folder-bar="true"
        className="mx-auto flex w-full max-w-[780px] flex-wrap items-center gap-1.5"
      >
      {/* 文件夹分组 */}
      {showFolderChips ? (
        <>
          {chip('全部', total, view.currentFolderId === null, () => actions.selectFolder(null), 'all')}
          {folders.map((folder) =>
            chip(
              folder.path.length > 1 ? folder.path.join(' / ') : folder.title,
              selectFolderCardCount(state.db, vaultId, folder.id),
              view.currentFolderId === folder.id,
              () => actions.selectFolder(folder.id),
              folder.id,
            ),
          )}
          <button
            type="button"
            onClick={() => actions.openFolderManager(folders.length === 0)}
            aria-label={folders.length === 0 ? '新建文件夹' : '管理文件夹'}
            title={folders.length === 0 ? '新建文件夹' : '管理或新建文件夹'}
            className="press grid h-7 w-7 shrink-0 place-items-center rounded-md border border-dashed border-line-strong/90 text-ink-400 transition-colors hover:border-accent-300 hover:bg-surface hover:text-accent-700"
          >
            <Icon name="plus" className="h-3.5 w-3.5" />
          </button>
        </>
      ) : null}

      {/* 分隔线：把分组与筛选轻轻隔开 */}
      {showFolderChips && (tagFilter || dateFilter) ? (
        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
      ) : null}

      {/* 日期聚焦胶囊（仅在热力图聚焦某天时出现） */}
      {dateFilter ? (
        <button
          type="button"
          onClick={() => actions.setSelectedDateFilter(null)}
          aria-label="清除日期聚焦"
          className="press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-jade-50 pl-2 pr-1.5 text-[12px] font-medium text-jade-800 transition-colors hover:bg-jade-100"
        >
          <Icon name="calendar" className="h-3 w-3 shrink-0 text-jade-600" />
          <span className="whitespace-nowrap">
            {formatReadableDate(dateFilter, today)}
            <span className="ml-1 font-mono text-[10.5px] tabular-nums text-jade-600">
              {view.selectedDayCount}
            </span>
          </span>
          <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-jade-100/90 text-jade-700">
            <Icon name="close" className="h-3 w-3" />
          </span>
        </button>
      ) : null}

      {/* 标签筛选胶囊：仅在当前按 #标签 筛选时出现，点击一键清除 */}
      {tagFilter ? (
        <span className="inline-flex shrink-0 items-center gap-1" data-tag-filter-bar="">
          <button
            type="button"
            onClick={() => actions.setTagFilter(null)}
            aria-label={`清除标签筛选 #${tagFilter}`}
            title="点击清除标签筛选"
            className="press inline-flex h-7 max-w-[11rem] shrink-0 items-center gap-1.5 rounded-md bg-accent-600 pl-2 pr-1.5 text-[12px] font-medium text-white shadow-hairline transition-colors hover:bg-accent-700"
          >
            <Icon name="tag" className="h-3 w-3 shrink-0 opacity-85" />
            <span className="truncate">#{tagFilter}</span>
            <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-white/15">
              <Icon name="close" className="h-3 w-3" />
            </span>
          </button>
        </span>
      ) : null}
      </div>
    </div>
  );
}
