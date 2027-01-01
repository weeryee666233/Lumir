/**
 * 选库底部抽屉（v10.1 统一物理模型）：复用通用 `<Sheet>`，只切换**库**。
 *
 * - 共享 `Sheet` 的 Focus Trap、Escape 键盘关闭、抓手/标题栏下拉阻尼与回弹曲线；
 * - 高度内容驱动：最少 55%、最多 70%，库多时列表内部滚动；
 * - 只列库，不混入白板 / 导图 / 看板；点一行库立即切换并关闭抽屉。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { IconButton, Input, cn } from '@/components/ui';
import { selectLibraryCardCount } from '@lumir/core/domain/selectors';
import { useI18n } from '@/i18n';
import { UNCATEGORIZED_LIB_ID, type Library } from '@lumir/core/domain/types';

/** 删除二次确认的复位时间 */
const CONFIRM_MS = 3000;

const ROW =
  'press flex min-h-12 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-body transition-colors';
const ROW_IDLE = 'text-ink-700 hover:bg-black/[0.035] hover:text-ink-900';
const ROW_ACTIVE = 'bg-accent-50/75 font-semibold text-accent-700';

export function VaultBottomSheet() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const open = state.ui.isVaultSheetOpen;

  const [actionId, setActionId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const openSessionRef = useRef(false);
  const confirmTimerRef = useRef<number | null>(null);

  // 每次"关 → 开"清掉管理 / 重命名 / 二次确认的残留
  useLayoutEffect(() => {
    if (!open) {
      openSessionRef.current = false;
      return;
    }
    if (openSessionRef.current) return;
    openSessionRef.current = true;
    setActionId(null);
    setRenamingId(null);
    setTitleDraft('');
    setConfirmDeleteId(null);
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, [open]);

  useEffect(
    () => () => {
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    },
    [],
  );

  const startRename = (library: Library) => {
    if (library.isSystem) return;
    setRenamingId(library.id);
    setTitleDraft(library.title);
    setActionId(null);
  };

  const finishRename = () => {
    const libraryId = renamingId;
    if (!libraryId) return;
    const trimmed = titleDraft.trim();
    const current = view.libraries.find((library) => library.id === libraryId);
    setRenamingId(null);
    setTitleDraft('');
    if (!trimmed || !current || trimmed === current.title) return;
    actions.renameLibrary(libraryId, trimmed);
  };

  /** 删除是两步：第一次只在 3 秒内把按钮文案换成「再点确认」。 */
  const requestDelete = (library: Library) => {
    if (confirmDeleteId === library.id) {
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
      setConfirmDeleteId(null);
      setActionId(null);
      actions.deleteLibrary(library.id);
      return;
    }
    if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    setConfirmDeleteId(library.id);
    confirmTimerRef.current = window.setTimeout(() => {
      confirmTimerRef.current = null;
      setConfirmDeleteId(null);
    }, CONFIRM_MS);
  };

  const focusedLibrary = state.ui.focusedLibraryId
    ? view.userLibraries.find((l) => l.id === state.ui.focusedLibraryId) ?? null
    : null;

  useEffect(() => {
    if (state.ui.focusedLibraryId && !focusedLibrary) {
      actions.clearFocusedLibrary();
    }
  }, [state.ui.focusedLibraryId, focusedLibrary, actions]);

  const visibleLibraries = focusedLibrary ? [focusedLibrary] : view.userLibraries;

  return (
    <Sheet
      open={open}
      onClose={actions.closeVaultSheet}
      title={focusedLibrary ? t('已聚焦主库', 'Focused library') : t('切换主库', 'Switch library')}
      size="sm"
      zIndexClass="z-[80]"
      rootAttrs={{ 'data-vault-sheet': 'true' }}
      panelAttrs={{ 'data-vault-sheet-panel': 'true' }}
      grabberAttrs={{ 'data-vault-sheet-grabber': 'true' }}
      contentAttrs={{ 'data-vault-sheet-list': 'true' }}
      headerAction={
        <button
          type="button"
          onClick={() => actions.openNewLibrarySheet(false)}
          className="press inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-ink-900 px-2.5 text-[12px] font-medium text-white hover:bg-ink-800"
        >
          <Icon name="plus" className="h-3.5 w-3.5" />
          {t('新建', 'New')}
        </button>
      }
    >
      <div className="px-4 py-3">
        {focusedLibrary ? (
          <div
            data-vault-focused-banner={focusedLibrary.id}
            className="mb-3 flex items-center justify-between gap-2 rounded-2xl border border-accent-200/80 bg-accent-50/70 px-3 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Icon name="target" className="h-4 w-4 shrink-0 text-accent-600" />
              <div className="min-w-0">
                <p className="truncate text-caption font-semibold text-accent-800">
                  {focusedLibrary.icon} {focusedLibrary.title}
                </p>
                <p className="text-micro text-accent-700/80">
                  {t('当前处于主库聚焦模式', 'Focused on this library')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={actions.clearFocusedLibrary}
              className="press inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-surface px-2.5 text-micro font-medium text-accent-700 shadow-hairline hover:bg-white"
            >
              <Icon name="arrowLeft" className="h-3.5 w-3.5" />
              <span>{t('全部主库', 'All')}</span>
            </button>
          </div>
        ) : null}

        <p className="px-1.5 pb-1.5 text-micro font-semibold tracking-wide text-ink-400">
          {t('快捷入口', 'Shortcuts')}
        </p>
        <div className="overflow-hidden rounded-2xl border border-line-soft bg-paper/55">
          <button
            type="button"
            onClick={() => actions.openVaultCards()}
            aria-label={`查看「${view.currentVault.title}」的全部卡片`}
            className="press flex min-h-12 w-full items-center gap-3 border-b border-line-soft px-3 text-left text-ink-800 transition-colors hover:bg-paper-deep/80"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-surface text-ink-500 shadow-hairline">
              <Icon name="cards" className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium">{t('全部卡片', 'All cards')}</span>
              <span className="block truncate text-micro text-ink-400">
                {t('当前库的完整卡片流', 'Full card stream of current library')}
              </span>
            </span>
            <span className="shrink-0 font-mono text-caption tabular-nums text-ink-400">
              {selectLibraryCardCount(state.db, view.currentVaultId)}
            </span>
          </button>

          <button
            type="button"
            onClick={() => actions.openVaultCards(UNCATEGORIZED_LIB_ID)}
            aria-label={`打开未分类收集箱，共 ${view.inboxCount} 张待归库卡片`}
            className="press flex min-h-12 w-full items-center gap-3 px-3 text-left transition-colors hover:bg-paper-deep/80"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700">
              <Icon name="inbox" className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 truncate text-body font-medium text-ink-800">
                {t('未分类收集箱', 'Inbox')}
                {view.inboxCount > 0 ? (
                  <span className="rounded-md bg-amber-50 px-1.5 font-mono text-micro font-semibold tabular-nums text-amber-800">
                    {view.inboxCount > 99 ? '99+' : view.inboxCount}
                  </span>
                ) : null}
              </span>
              <span className="block truncate text-micro text-ink-400">
                {t('暂存与待归类的灵感', 'Captured ideas waiting to be filed')}
              </span>
            </span>
          </button>
        </div>

        <p className="px-1.5 pb-1.5 pt-4 text-micro font-semibold tracking-wide text-ink-400">
          {t('主库', 'Libraries')}
        </p>

        {view.userLibraries.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line-strong px-3 py-5 text-center">
            <p className="text-caption text-ink-400">还没有主库，建一个把卡片收进去。</p>
            <button
              type="button"
              onClick={() => actions.openNewLibrarySheet(false)}
              className="press mt-2.5 inline-flex h-9 items-center gap-1 rounded-full bg-ink-900 px-3.5 text-caption font-medium text-white"
            >
              <Icon name="plus" className="h-3.5 w-3.5" /> 新建主库
            </button>
          </div>
        ) : (
          <div className="space-y-1 pb-3">
            {visibleLibraries.map((library) => {
              const isCurrent = library.id === view.currentVaultId;
              const isFocused = focusedLibrary?.id === library.id;
              const cardCount = selectLibraryCardCount(state.db, library.id);
              const confirming = confirmDeleteId === library.id;
              return (
                <section key={library.id} aria-label={`主库「${library.title}」`}>
                  <div
                    className={cn(
                      'flex items-center gap-0.5 rounded-xl pr-1',
                      isCurrent && 'bg-accent-50/45',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => actions.selectVault(library.id)}
                      aria-current={isCurrent ? 'true' : undefined}
                      aria-label={`切换到主库「${library.title}」，${cardCount} 张卡片`}
                      className={cn(
                        ROW,
                        'min-w-0 flex-1',
                        isCurrent ? ROW_ACTIVE : ROW_IDLE,
                      )}
                    >
                      <span className="shrink-0 text-body leading-none" aria-hidden="true">
                        {library.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{library.title}</span>
                      <span className="shrink-0 font-mono text-micro tabular-nums text-ink-400">
                        {cardCount}
                      </span>
                      {isCurrent ? (
                        <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" strokeWidth={2.2} />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActionId(actionId === library.id ? null : library.id)}
                      aria-label={`管理主库「${library.title}」`}
                      aria-expanded={actionId === library.id}
                      className="press grid h-11 w-10 shrink-0 place-items-center rounded-xl text-ink-300 hover:bg-black/[0.05] hover:text-ink-600"
                    >
                      <Icon name="more" className="h-4 w-4" />
                    </button>
                  </div>

                  {/* 低频管理：展开在行下方，不遮挡列表、不做二级浮层 */}
                  {actionId === library.id ? (
                    <div className="mb-1 flex items-center gap-1 px-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setActionId(null);
                          if (isFocused) actions.clearFocusedLibrary();
                          else actions.focusLibrary(library.id);
                        }}
                        className="press inline-flex h-8 items-center gap-1 rounded-lg px-2 text-micro font-medium text-accent-700 hover:bg-accent-50"
                      >
                        <Icon name={isFocused ? 'arrowLeft' : 'target'} className="h-3.5 w-3.5" />
                        {isFocused ? t('退出聚焦', 'Unfocus') : t('聚焦此主库', 'Focus')}
                      </button>
                      <button
                        type="button"
                        onClick={() => startRename(library)}
                        className="press inline-flex h-8 items-center gap-1 rounded-lg px-2 text-micro font-medium text-ink-600 hover:bg-black/[0.05]"
                      >
                        <Icon name="edit" className="h-3.5 w-3.5" /> 重命名
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDelete(library)}
                        aria-label={confirming ? `确认删除主库「${library.title}」` : `删除主库「${library.title}」`}
                        className={cn(
                          'press ml-auto inline-flex h-8 items-center gap-1 rounded-lg px-2 text-micro font-medium',
                          confirming
                            ? 'bg-rose-600 text-white'
                            : 'text-ink-400 hover:bg-rose-50 hover:text-rose-600',
                        )}
                      >
                        <Icon name="trash" className="h-3.5 w-3.5" />
                        {confirming ? '再点确认' : '删除'}
                      </button>
                    </div>
                  ) : null}

                  {renamingId === library.id ? (
                    <div className="mb-1 flex items-center gap-1 px-2 pt-1">
                      <Input
                        autoFocus
                        value={titleDraft}
                        onChange={(event) => setTitleDraft(event.target.value)}
                        onKeyDown={(event) => {
                          // 中文输入法回车是在确认候选词，不该直接保存
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            finishRename();
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            setRenamingId(null);
                            setTitleDraft('');
                          }
                        }}
                        aria-label={`重命名主库「${library.title}」`}
                        className="h-9 text-caption"
                      />
                      <IconButton
                        label="保存主库名称"
                        size="xs"
                        onClick={finishRename}
                        disabled={!titleDraft.trim()}
                      >
                        <Icon name="check" className="h-3.5 w-3.5" />
                      </IconButton>
                      <IconButton
                        label="取消重命名"
                        size="xs"
                        onClick={() => {
                          setRenamingId(null);
                          setTitleDraft('');
                        }}
                      >
                        <Icon name="close" className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}

        <p className="px-1 pb-2 pt-2 text-micro leading-relaxed text-ink-400">
          {t(
            '切换主库后，可在卡片页通过面包屑管理多级文件夹，并在「视图」页整理空间视图。',
            'Use breadcrumb folders on the Cards tab and organize spatial views on the Views tab.',
          )}
        </p>
      </div>
    </Sheet>
  );
}
