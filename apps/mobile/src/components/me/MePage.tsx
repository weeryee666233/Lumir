/**
 * 「我的」页（v10）：数据与存储入口 + 已启用的可选扩展聚合（每日复盘 / 扩展工具）。
 * 核心代码不静态导入任何扩展组件，扩展通过 Extension Host 动态注入。
 */

import { useEffect, useMemo } from 'react';
import { useApp, useConciseMode } from '@/app/store';
import { TAB_SCROLL_TOP_EVENT, type TabScrollTopDetail } from '@/app/events';
import { useScrollMemory } from '@/app/scrollMemory';
import { Icon } from '@/components/Icon';
import { IconButton, cn } from '@/components/ui';
import { selectTrashedCards } from '@lumir/core/domain/selectors';
import { getActiveMeEntries, getActiveMeSections } from '@/extension-host/registry';
import { useI18n } from '@/i18n';
import { todayKey } from '@lumir/core/lib/date';

export function MePage() {
  const { state, actions } = useApp();
  const { t } = useI18n();
  const concise = useConciseMode();
  const today = todayKey();
  const selectedDate = state.db.prefs.selectedDateFilter ?? null;
  const activeDate = selectedDate ?? today;
  const trashedCount = useMemo(() => selectTrashedCards(state.db).length, [state.db]);
  const activeMeSections = useMemo(
    () => getActiveMeSections(state.db.prefs),
    [state.db.prefs],
  );
  const activeMeEntries = useMemo(
    () => getActiveMeEntries(state.db.prefs),
    [state.db.prefs],
  );
  const hasTopSections = activeMeSections.length > 0;
  const hasAnyExtension = activeMeEntries.length > 0;
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(`me|${activeDate}`);

  // 底部「我的」再点一次 → 平滑回顶
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TabScrollTopDetail>).detail;
      if (detail?.tab !== 'me') return;
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener(TAB_SCROLL_TOP_EVENT, handler);
    return () => window.removeEventListener(TAB_SCROLL_TOP_EVENT, handler);
  }, [scrollRef]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-me-page="true">
      <header className="mx-auto flex w-full max-w-2xl shrink-0 items-center justify-between gap-3 px-4 pb-1 pt-safe">
        <div className="min-w-0">
          <h1 className="text-display font-semibold tracking-tight text-ink-900">{t('我的', 'Me')}</h1>
        </div>
        <IconButton label={t('设置', 'Settings')} onClick={actions.openSettings} className="-mr-1 h-10 w-10 rounded-xl">
          <Icon name="settings" className="h-[19px] w-[19px]" />
        </IconButton>
      </header>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-tab-list pt-3"
      >
        <div className="mx-auto max-w-2xl">
          {/* 顶部扩展区块（例如每日复盘热力图） */}
          {activeMeSections.map((ext) => {
            const Section = ext.MeSection!;
            return <Section key={ext.id} />;
          })}

          {/* 扩展工具：仅在用户开启至少 1 项可选扩展时展示 */}
          {hasAnyExtension ? (
            <section aria-label={t('扩展工具', 'Extensions')} className={hasTopSections ? 'mt-5' : 'mt-1'}>
              <p className="mb-1.5 px-1.5 text-micro font-semibold tracking-wide text-ink-400">
                {t('扩展工具', 'Extensions')}
              </p>
              <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line-soft bg-surface">
                {activeMeEntries.map(({ extension, entry }) => {
                  const badge = entry.badge?.(state.db);
                  return (
                    <button
                      key={extension.id}
                      type="button"
                      onClick={() => entry.onOpen(actions)}
                      className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
                    >
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-500">
                        <Icon name={entry.icon} className="h-[17px] w-[17px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium text-ink-800">
                          {t(entry.label.zh, entry.label.en)}
                        </span>
                        <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                          {t(entry.description.zh, entry.description.en)}
                        </span>
                      </span>
                      {badge !== null && badge !== undefined ? (
                        <span
                          className={cn(
                            'shrink-0 rounded-full px-2 py-0.5 font-mono text-micro font-semibold tabular-nums',
                            entry.badgeTone === 'rose'
                              ? 'bg-rose-50 text-rose-600'
                              : 'bg-paper-deep text-ink-600',
                          )}
                        >
                          {badge}
                        </span>
                      ) : null}
                      <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* 数据与存储：单入口导入导出、回收站、静默存储状态（设置入口统一保留右上角齿轮） */}
          <section aria-label={t('数据与存储', 'Data & storage')} className={hasTopSections || hasAnyExtension ? 'mt-5' : 'mt-1'}>
            <p className="mb-1.5 px-1.5 text-micro font-semibold tracking-wide text-ink-400">
              {t('数据与存储', 'Data & storage')}
            </p>
            <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line-soft bg-surface">
              <button
                type="button"
                onClick={() => actions.openShare({})}
                className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                  <Icon name="share" className="h-[17px] w-[17px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-ink-800">
                    {t('导入 / 导出与备份', 'Import / Export & Backup')}
                  </span>
                  <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                    {t('.lumir 无损包、Obsidian Markdown 与 JSON 备份', '.lumir archive, Markdown & JSON backup')}
                  </span>
                </span>
                <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
              </button>

              <button
                type="button"
                onClick={actions.openTrash}
                className="press flex min-h-13 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-deep/50"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                  <Icon name="trash" className="h-[17px] w-[17px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-ink-800">{t('回收站', 'Trash')}</span>
                  <span data-explain="" className="mt-0.5 block truncate text-micro text-ink-400">
                    {trashedCount > 0
                      ? t(`${trashedCount} 张已删除卡片可随时恢复`, `${trashedCount} deleted cards can be restored`)
                      : t('删除的卡片会先安全暂存在这里', 'Deleted cards are kept safely here')}
                  </span>
                </span>
                {trashedCount > 0 ? (
                  <span className="shrink-0 rounded-full bg-paper-deep px-2 py-0.5 font-mono text-micro font-semibold tabular-nums text-ink-600">
                    {trashedCount}
                  </span>
                ) : null}
                <Icon name="chevronRight" className="h-4 w-4 shrink-0 text-ink-300" />
              </button>

              {state.ui.fallbackReason ? (
                <div className="flex min-h-13 items-center gap-3 bg-amber-50/90 px-4 py-3">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-amber-100 text-amber-700">
                    <Icon name="alert" className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-body font-medium text-amber-800">未持久化 · 数据暂存在内存</span>
                    <span className="block truncate text-micro text-amber-700/80">
                      {state.ui.fallbackReason}
                    </span>
                  </span>
                </div>
              ) : state.ui.saving === 'error' ? (
                <div className="flex min-h-13 items-center gap-3 bg-rose-50/90 px-4 py-3">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-rose-100 text-rose-600">
                    <Icon name="alert" className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium text-rose-700">本地写入失败</p>
                    <p className="truncate text-micro text-rose-600/80">{state.ui.saveError ?? '数据仍在内存中'}</p>
                  </div>
                  <button
                    type="button"
                    onClick={actions.retrySave}
                    className="press inline-flex h-9 shrink-0 items-center rounded-xl px-3 text-caption font-medium text-rose-700 hover:bg-rose-100"
                  >
                    重试
                  </button>
                </div>
              ) : (
                <div className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-jade-50">
                    <span
                      className={cn(
                        'h-2.5 w-2.5 rounded-full',
                        state.ui.saving === 'saving' ? 'animate-pulse-dot bg-amber-400' : 'bg-jade-500',
                      )}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-ink-800">
                      {state.ui.saving === 'saving'
                        ? t('保存中…', 'Saving…')
                        : concise
                          ? t('本地离线存储', 'Local storage')
                          : t('本地离线安全存储', 'Stored safely on device')}
                    </span>
                  </span>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
