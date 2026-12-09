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
  selectLibraryFolders,
  selectTagCounts,
} from '@/domain/selectors';
import { formatReadableDate, todayKey } from '@/lib/date';
import { UNCATEGORIZED_LIB_ID } from '@/domain/types';

export function FolderBar() {
  const { state, actions, view } = useApp();
  const vaultId = view.currentVaultId;
  const isInbox = vaultId === UNCATEGORIZED_LIB_ID;
  const folders = selectLibraryFolders(state.db, vaultId);
  const total = selectLibraryCardCount(state.db, vaultId);
  const tagFilter = state.db.prefs.tagFilter ?? null;
  const dateFilter = state.db.prefs.selectedDateFilter ?? null;
  const tagCount = selectTagCounts(state.db, { libraryId: vaultId }).length;
  const allTagCount = selectTagCounts(state.db).length;
  const today = todayKey();

  const showFolderChips = !isInbox || folders.length > 0;
  const showInboxAction = isInbox && view.inboxCount > 0;
  const showTagEntry = Boolean(tagFilter) || allTagCount > 0;

  // 收集箱完全空且无筛选 / 无标签时彻底隐身，把首屏留给空白态
  if (!showFolderChips && !showInboxAction && !dateFilter && !showTagEntry) return null;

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
              folder.title,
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
      ) : showInboxAction ? (
        <div className="flex shrink-0 items-center gap-2">
          <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-amber-50/90 px-3 text-micro font-medium text-amber-800">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            {view.inboxCount} 张待归库
          </span>
          <button
            type="button"
            onClick={() =>
              actions.openAiSheet({
                scope: 'vault',
                initialPrompt: '帮我整理未归类收集箱里的卡片，建议各自归入哪个主库和文件夹',
                autoSend: true,
              })
            }
            className="press inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-accent-50 px-2.5 text-micro font-medium text-accent-700 transition-colors hover:bg-accent-100"
          >
            <Icon name="sparkles" className="h-3 w-3" />
            AI 整理
          </button>
        </div>
      ) : null}

      {/* 分隔线：把分组与筛选轻轻隔开 */}
      {(showFolderChips || showInboxAction) && (showTagEntry || dateFilter) ? (
        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
      ) : null}

      {/* 日期聚焦胶囊（仅在热力图聚焦某天时出现） */}
      {dateFilter ? (
        <button
          type="button"
          onClick={() => actions.setSelectedDateFilter(null)}
          aria-label="清除日期聚焦"
          className="press inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-jade-50 pl-2.5 pr-1.5 text-micro font-medium text-jade-800 transition-colors hover:bg-jade-100"
        >
          <Icon name="calendar" className="h-3.5 w-3.5 shrink-0 text-jade-600" />
          <span className="whitespace-nowrap">
            {formatReadableDate(dateFilter, today)}
            <span className="ml-1 font-mono text-[10px] tabular-nums text-jade-600">
              {view.selectedDayCount}
            </span>
          </span>
          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-jade-100/90 text-jade-700">
            <Icon name="close" className="h-3 w-3" />
          </span>
        </button>
      ) : null}

      {/* 标签筛选 / 管理入口：活跃时是可一键清除的胶囊，平时是安静的 `# 标签` 入口 */}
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
          <button
            type="button"
            onClick={actions.openTagManager}
            aria-label="管理全部标签"
            title="切换或管理标签"
            className="press grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent-50 text-accent-700 hover:bg-accent-100"
          >
            <Icon name="tag" className="h-3.5 w-3.5" />
          </button>
        </span>
      ) : showTagEntry ? (
        <button
          type="button"
          onClick={actions.openTagManager}
          aria-label="打开标签管理"
          data-tag-trigger="true"
          className="press inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line/85 bg-surface px-2 text-[12px] font-medium text-ink-600 transition-colors hover:border-accent-300 hover:text-accent-700"
        >
          <Icon name="tag" className="h-3 w-3 text-accent-500" />
          <span>标签</span>
          {tagCount > 0 ? (
            <span className="font-mono text-[10.5px] tabular-nums text-ink-400">{tagCount}</span>
          ) : null}
        </button>
      ) : null}
      </div>
    </div>
  );
}
