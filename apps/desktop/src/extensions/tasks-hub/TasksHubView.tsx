/**
 * C1 · 全局待办聚合中心（TasksHubView）。
 *
 * 跨全库实时聚合所有非回收站笔记里的 `checkListItem` 待办块：
 * - 顶部 4 格统计（待办 / 今日到期 / 已逾期 / 已完成）+ 「添加待办到今日日记」快速输入框；
 * - 按状态 / 主库 / #标签 / 关键词过滤，按「所属笔记 / 到期日 / 主库」分组；
 * - 点击勾选直接回写原卡文档（支持 Ctrl+Z 一键撤销），点击来源卡片徽标定位到原块。
 */

import { useMemo, useState, type FormEvent } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { selectTagCounts } from '@lumir/core/domain/selectors';
import { selectAllTasks, type ExtractedTaskItem } from '@lumir/core/extensions/tasks/tasks';
import { useI18n } from '@/i18n';
import { todayKey } from '@lumir/core/lib/date';

type GroupMode = 'card' | 'due' | 'library';

export function TasksHubView({ initialLibraryId = null }: { initialLibraryId?: string | null }) {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const today = todayKey();

  const [statusFilter, setStatusFilter] = useState<'open' | 'done' | 'all'>('open');
  const [libraryFilter, setLibraryFilter] = useState<string>(initialLibraryId || 'all');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const [groupBy, setGroupBy] = useState<GroupMode>('due');
  const [quickDraft, setQuickDraft] = useState('');

  const allTasks = useMemo(() => selectAllTasks(state.db, { status: 'all' }), [state.db]);
  const tagCounts = useMemo(() => selectTagCounts(state.db).slice(0, 30), [state.db]);

  const stats = useMemo(() => {
    let open = 0;
    let done = 0;
    let dueToday = 0;
    let overdue = 0;
    for (const task of allTasks) {
      if (task.checked) {
        done += 1;
      } else {
        open += 1;
        if (task.dueDate === today) dueToday += 1;
        else if (task.dueDate && task.dueDate < today) overdue += 1;
      }
    }
    return { open, done, dueToday, overdue };
  }, [allTasks, today]);

  const filtered = useMemo(
    () =>
      selectAllTasks(state.db, {
        status: statusFilter,
        libraryId: libraryFilter === 'all' ? null : libraryFilter,
        tag: tagFilter || null,
        query,
      }),
    [state.db, statusFilter, libraryFilter, tagFilter, query],
  );

  const groups = useMemo(() => {
    const map = new Map<string, { label: string; items: ExtractedTaskItem[] }>();
    for (const task of filtered) {
      let key = '';
      let label = '';
      if (groupBy === 'card') {
        key = task.cardId;
        label = task.cardTitle;
      } else if (groupBy === 'library') {
        key = task.libraryId;
        label = `${task.libraryIcon} ${task.libraryTitle}`;
      } else {
        if (!task.dueDate) {
          key = '9999_none';
          label = t('无截止日期', 'No Due Date');
        } else if (task.dueDate < today) {
          key = `0000_${task.dueDate}`;
          label = `${t('已逾期', 'Overdue')} · ${task.dueDate}`;
        } else if (task.dueDate === today) {
          key = `1111_${task.dueDate}`;
          label = `${t('今日到期', 'Due Today')} · ${task.dueDate}`;
        } else {
          key = `2222_${task.dueDate}`;
          label = task.dueDate;
        }
      }
      const bucket = map.get(key);
      if (bucket) bucket.items.push(task);
      else map.set(key, { label, items: [task] });
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered, groupBy, t, today]);

  const handleQuickAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!quickDraft.trim()) return;
    if (actions.quickAddTaskToToday(quickDraft)) {
      setQuickDraft('');
    }
  };

  return (
    <section
      aria-label={t('全局待办中心', 'Global Tasks Hub')}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-paper px-5 py-8 sm:px-8"
    >
      <div className="mx-auto w-full max-w-[820px] animate-view-in">
        {/* 页头：克制标题 + 分级状态统计（逾期最醒目，已完成退居最弱） */}
        <header className="flex flex-wrap items-baseline justify-between gap-3 pb-5">
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink-950">
            {t('全局待办', 'Tasks')}
          </h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[12px] tabular-nums">
            {stats.overdue > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-rose-50 px-2 py-0.5 font-semibold text-rose-700">
                <span className="h-1.5 w-1.5 rounded-full bg-rose-600" aria-hidden="true" />
                {t(`逾期 ${stats.overdue}`, `${stats.overdue} overdue`)}
              </span>
            ) : null}
            {stats.dueToday > 0 ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-800">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                {t(`今日 ${stats.dueToday}`, `${stats.dueToday} today`)}
              </span>
            ) : null}
            <span className="text-ink-700">
              {t(`待办 ${stats.open}`, `${stats.open} open`)}
            </span>
            <span className="text-ink-400">
              {t(`已完成 ${stats.done}`, `${stats.done} done`)}
            </span>
          </div>
        </header>

        {/* 快速添加到今日日记 */}
        <form
          onSubmit={handleQuickAdd}
          className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 transition-colors focus-within:border-ink-300"
        >
          <Icon name="plus" className="h-4 w-4 shrink-0 text-ink-400" />
          <input
            type="text"
            value={quickDraft}
            onChange={(e) => setQuickDraft(e.target.value)}
            placeholder={t('添加待办到今日日记（支持 @YYYY-MM-DD 截止日）…', 'Add task to today’s note (supports @YYYY-MM-DD)…')}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink-900 outline-none placeholder:text-ink-400"
          />
          <button
            type="submit"
            disabled={!quickDraft.trim()}
            className="press h-7 shrink-0 rounded-md bg-ink-950 px-3 text-[12px] font-medium text-surface transition-opacity hover:opacity-85 disabled:opacity-30"
          >
            {t('添加', 'Add')}
          </button>
        </form>

        {/* 轻筛选栏：去外框，与下方列表用留白和发丝线分隔 */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-b border-line-soft pb-3.5">
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-black/[0.045] p-0.5">
            {(
              [
                { id: 'open' as const, label: t('未完成', 'Open') },
                { id: 'done' as const, label: t('已完成', 'Done') },
                { id: 'all' as const, label: t('全部', 'All') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors',
                  statusFilter === opt.id
                    ? 'bg-surface text-ink-950 shadow-hairline'
                    : 'text-ink-500 hover:text-ink-900',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('筛选待办…', 'Filter tasks…')}
            className="h-7 min-w-[140px] flex-1 rounded-md border border-transparent bg-transparent px-2 text-[12.5px] text-ink-800 outline-none placeholder:text-ink-400 hover:bg-black/[0.03] focus:border-line focus:bg-surface"
          />

          <select
            value={libraryFilter}
            onChange={(e) => setLibraryFilter(e.target.value)}
            className="h-7 rounded-md border border-line bg-surface px-2 text-[12px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="all">{t('全部主库', 'All Libraries')}</option>
            {view.userLibraries.map((lib) => (
              <option key={lib.id} value={lib.id}>
                {lib.icon} {lib.title}
              </option>
            ))}
          </select>

          {tagCounts.length > 0 ? (
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="h-7 rounded-md border border-line bg-surface px-2 text-[12px] text-ink-700 outline-none hover:border-line-strong"
            >
              <option value="">{t('全部 #标签', 'All #Tags')}</option>
              {tagCounts.map((tc) => (
                <option key={tc.tag} value={tc.tag}>
                  #{tc.tag} ({tc.count})
                </option>
              ))}
            </select>
          ) : null}

          <select
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as GroupMode)}
            className="h-7 rounded-md border border-line bg-surface px-2 text-[12px] text-ink-700 outline-none hover:border-line-strong"
          >
            <option value="due">{t('按到期日', 'By Due Date')}</option>
            <option value="card">{t('按笔记', 'By Note')}</option>
            <option value="library">{t('按主库', 'By Library')}</option>
          </select>
        </div>

        {/* 待办列表：组标题轻置列表外上方，内容区减噪 */}
        {groups.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-[14px] font-medium text-ink-700">
              {statusFilter === 'open'
                ? t('没有未完成的待办', 'No open tasks')
                : t('没有符合筛选条件的待办', 'No matching tasks')}
            </p>
            <p className="mt-1 text-[12.5px] text-ink-400">
              {t('在任意笔记中输入 - [ ] 即可自动汇入此处。', 'Checklist items (- [ ]) across your notes appear here automatically.')}
            </p>
          </div>
        ) : (
          <div className="mt-6 space-y-6 pb-10">
            {groups.map(([key, group]) => {
              const groupOverdue = groupBy === 'due' && key.startsWith('0000_');
              const groupToday = groupBy === 'due' && key.startsWith('1111_');
              return (
                <div key={key}>
                  <div className="mb-2 flex items-baseline justify-between px-0.5">
                    <h2
                      className={cn(
                        'truncate text-[12px] font-semibold tracking-[-0.005em]',
                        groupOverdue
                          ? 'text-rose-700'
                          : groupToday
                            ? 'text-ink-900'
                            : 'text-ink-500',
                      )}
                    >
                      {group.label}
                    </h2>
                    <span className="font-mono text-[11px] tabular-nums text-ink-400">
                      {group.items.length}
                    </span>
                  </div>
                  <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line-soft bg-surface">
                    {group.items.map((task) => {
                      const isOverdue = !task.checked && Boolean(task.dueDate && task.dueDate < today);
                      const isToday = !task.checked && task.dueDate === today;
                      const isHighPriority = !task.checked && (task.priority === '高' || task.priority === 'High' || task.priority === 'P0');
                      const isMidPriority = !task.checked && (task.priority === '中' || task.priority === 'Medium' || task.priority === 'P1');
                      return (
                        <div
                          key={task.id}
                          className={cn(
                            'group flex items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-paper/70',
                            task.checked && 'opacity-70',
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={task.checked}
                            onChange={() => actions.toggleCardTask(task.cardId, task.blockId)}
                            className="mt-[3px] h-4 w-4 shrink-0 cursor-pointer rounded border-line-strong accent-accent-600"
                          />
                          <div className="min-w-0 flex-1">
                            <p
                              className={cn(
                                'min-w-0 break-words text-[13.5px] leading-[1.45] text-ink-900 [overflow-wrap:anywhere]',
                                task.checked && 'text-ink-400 line-through',
                              )}
                            >
                              {task.text}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
                              <button
                                type="button"
                                onClick={() =>
                                  actions.openEditor(
                                    task.cardId,
                                    'peek',
                                    task.hasRealBlockId ? { focusBlockId: task.blockId } : undefined,
                                  )
                                }
                                className="inline-flex max-w-[220px] items-center gap-1 text-ink-500 transition-colors hover:text-ink-950"
                              >
                                <span className="shrink-0 text-[11px]">{task.libraryIcon}</span>
                                <span className="truncate">{task.cardTitle}</span>
                              </button>
                              {task.dueDate ? (
                                <span
                                  className={cn(
                                    'font-mono text-[11px] tabular-nums',
                                    isOverdue
                                      ? 'rounded bg-rose-50 px-1.5 py-px font-semibold text-rose-700'
                                      : isToday
                                        ? 'font-medium text-amber-800'
                                        : task.checked
                                          ? 'text-ink-300'
                                          : 'text-ink-400',
                                  )}
                                >
                                  {task.dueDate}
                                </span>
                              ) : null}
                              {task.priority ? (
                                <span
                                  className={cn(
                                    'text-[11px]',
                                    isHighPriority
                                      ? 'font-semibold text-rose-700'
                                      : isMidPriority
                                        ? 'font-medium text-amber-800'
                                        : 'text-ink-400',
                                  )}
                                >
                                  {task.priority}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
