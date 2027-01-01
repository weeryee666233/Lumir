/**
 * 统一顶栏（v9）：只在「卡片」「视图」两个 Tab 出现。
 *
 * 左：当前库 / 文件夹 + ▾ —— 点开 `VaultBottomSheet`；进入画布时额外给一个返回箭头。
 * 右：保存状态点 + 全局搜索 + 当前页的 `•••`。
 *
 * 为什么把「选库」收进顶栏而不是常驻一列：
 * - 手机竖屏宽度不够再放一条库列表；选库本来就是低频、一次性的动作；
 * - 顶栏左侧固定是"我在哪个库的哪个文件夹"，位置感比入口更重要；
 * - 卡片页与视图页共用同一个顶栏，切换 Tab 不会换一套 chrome。
 *
 * `•••` 的内容随页面变化，但都保持"最多 3–6 行"：
 * - 卡片页：新建卡片 / 标签筛选 / 清除日期 / 新建主库 / 分享当前库；
 * - 视图列表：新建视图 / 新建主库 / 库管理 / 分享主库；
 * - 画布：搜索 / 分享 / 重命名 / 视图互通 / 删除（原 ViewMenu 原样迁移）。
 */

import { isModuleEnabled } from '@lumir/core/domain/modules';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useApp, useConciseMode } from '@/app/store';
import { getActiveHeaderMenuActions } from '@/extension-host/registry';
import { Icon, type IconName } from '@/components/Icon';
import { IconButton, cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';

// ---------------------------------------------------------------------------
// 保存状态点：只在"正在写 / 写失败"时出现，平时不占视觉
// ---------------------------------------------------------------------------
function SaveDot() {
  const { state } = useApp();
  if (state.ui.saving === 'error') {
    return (
      <span
        title={state.ui.saveError ?? '本地写入失败'}
        className="grid h-5 w-5 place-items-center rounded-full bg-rose-50 text-rose-600"
      >
        <Icon name="alert" className="h-3 w-3" />
      </span>
    );
  }
  if (state.ui.saving !== 'saving') return null;
  return <span title="正在写入本地…" className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-amber-400" />;
}

// ---------------------------------------------------------------------------
// 菜单基座：手机端 (<760px) 底部弹出操作抽屉；宽屏 (>=760px) 右上角下拉浮层
// ---------------------------------------------------------------------------
function MenuShell({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 760 : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 759px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  if (isMobile && typeof document !== 'undefined') {
    return createPortal(
      <div className="fixed inset-0 z-[130] flex flex-col justify-end" data-header-action-sheet="true">
        <button
          type="button"
          aria-label="关闭菜单"
          onClick={onClose}
          className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[1.5px]"
        />
        <div
          role="menu"
          aria-label={label}
          className="animate-sheet-up relative z-10 flex max-h-[76dvh] w-full flex-col overflow-hidden rounded-t-[24px] border-t border-line bg-surface pb-safe shadow-sheet"
        >
          <div className="flex h-5 shrink-0 items-center justify-center">
            <span className="h-1 w-9 rounded-full bg-ink-200" />
          </div>
          <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pb-3">{children}</div>
        </div>
      </div>,
      document.body,
    );
  }

  return (
    <div
      role="menu"
      aria-label={label}
      className="absolute right-0 top-10 z-40 max-h-[min(70vh,520px)] w-64 animate-pop-in overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-float no-scrollbar"
    >
      {children}
    </div>
  );
}

function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <p className="px-2.5 pb-1 pt-2 text-[11px] font-semibold tracking-wide text-ink-400">
      {children}
    </p>
  );
}

function MenuItem({
  icon,
  label,
  hint,
  tone = 'default',
  onClick,
}: {
  icon?: IconName;
  label: string;
  hint?: string;
  tone?: 'default' | 'danger';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'press flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13.5px] transition-colors min-[760px]:min-h-10 min-[760px]:rounded-lg min-[760px]:text-body',
        tone === 'danger'
          ? 'text-rose-600 hover:bg-rose-50'
          : 'text-ink-700 hover:bg-paper-deep hover:text-ink-900',
      )}
    >
      {icon ? <Icon name={icon} className="h-[17px] w-[17px] shrink-0 opacity-70" /> : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint ? <span className="shrink-0 font-mono text-micro tabular-nums text-ink-400">{hint}</span> : null}
    </button>
  );
}

/** 点击外部 / Esc 关闭：菜单是轻量浮层，不做焦点陷阱（顶栏本身只有一个入口）。 */
function useMenuDismiss(open: boolean, onClose: () => void) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target instanceof Element && target.closest('[data-header-action-sheet]')) return;
      if (rootRef.current && !rootRef.current.contains(target)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);
  return rootRef;
}

function MenuTrigger({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      className={cn(
        'press inline-flex h-10 w-10 items-center justify-center rounded-xl text-ink-500 transition-colors hover:bg-black/[0.055] hover:text-ink-900',
        open && 'bg-black/[0.06] text-ink-900',
      )}
    >
      <Icon name="more" className="h-[18px] w-[18px]" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// 顶栏
// ---------------------------------------------------------------------------
export function TopHeader() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const inCanvas = view.activeTab === 'views' && state.ui.isViewCanvasOpen && Boolean(view.currentView);
  const isAssemble = inCanvas && state.ui.viewDisplayMode === 'assemble';
  const title = view.currentVault.title;
  const viewTitle = inCanvas ? (view.currentView?.title ?? null) : null;
  const isFocusedVault =
    Boolean(state.ui.focusedLibraryId) &&
    state.ui.focusedLibraryId === view.currentVaultId &&
    !view.currentVault.isSystem;

  return (
    <header className="relative z-20 shrink-0 bg-paper">
      <div className="flex min-h-[50px] items-center gap-0.5 px-3 pb-0.5 pt-safe">
        {inCanvas ? (
          <button
            type="button"
            onClick={actions.closeView}
            aria-label="返回视图列表"
            className="press -ml-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>
        ) : null}

        {/* 左：当前库（画布时再带视图名）+ ▾。整块是一个按钮，点开底部选库抽屉。 */}
        <button
          type="button"
          onClick={actions.openVaultSheet}
          aria-haspopup="dialog"
          aria-expanded={state.ui.isVaultSheetOpen}
          aria-label={`切换库：当前在「${title}」${viewTitle ? `的「${viewTitle}」视图` : ''}`}
          data-vault-trigger="true"
          className="press flex h-10 min-w-0 max-w-[68%] items-center gap-1.5 rounded-xl px-2 text-left transition-colors hover:bg-black/[0.045]"
        >
          {isFocusedVault ? (
            <span
              title={t('已聚焦此主库', 'Library focused')}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent-50 text-accent-600"
            >
              <Icon name="target" className="h-3.5 w-3.5" />
            </span>
          ) : null}
          <span className="flex min-w-0 items-baseline gap-1">
            <span className="truncate text-[19px] font-semibold tracking-tight text-ink-900">{title}</span>
            {viewTitle ? (
              <>
                <span className="shrink-0 text-ink-300" aria-hidden="true">
                  /
                </span>
                <span className="truncate text-caption font-medium text-ink-500">{viewTitle}</span>
              </>
            ) : null}
          </span>
          <Icon name="chevronDown" className="h-3.5 w-3.5 shrink-0 text-ink-400" strokeWidth={2} />
        </button>

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <SaveDot />
          {inCanvas && view.currentView ? (
            <button
              type="button"
              onClick={() => actions.setViewDisplayMode(isAssemble ? 'canvas' : 'assemble')}
              aria-label={isAssemble ? '切回空间画布' : '拼装成文（线性长文视图）'}
              aria-pressed={isAssemble}
              title={isAssemble ? '切回画布' : '拼装成文'}
              className={cn(
                'press inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium transition-colors',
                isAssemble
                  ? 'bg-ink-900 text-white'
                  : 'border border-line/85 bg-surface text-ink-600 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <Icon name={isAssemble ? 'board' : 'bookOpen'} className="h-3.5 w-3.5" />
              <span className="hidden min-[380px]:inline">
                {isAssemble ? t('画布', 'Canvas') : t('成文', 'Doc')}
              </span>
            </button>
          ) : null}
          {isModuleEnabled(state.db.prefs, 'toolbar_ai') ? (
            <button
              type="button"
              onClick={() => actions.openAiSheet()}
              aria-label="Lumir AI：记录、整理与问答"
              aria-expanded={state.ui.aiSheetOpen}
              title="Lumir AI（⌘J）"
              data-ai-trigger="true"
              className={cn(
                'press inline-flex h-10 w-10 items-center justify-center rounded-xl transition-colors',
                state.ui.aiSheetOpen
                  ? 'bg-accent-600 text-white'
                  : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <Icon name="sparkles" className="h-[18px] w-[18px]" strokeWidth={1.9} />
            </button>
          ) : null}
          {!inCanvas ? (
            <IconButton label="搜索" onClick={actions.openSearch} className="h-10 w-10 rounded-xl">
              <Icon name="search" className="h-[18px] w-[18px]" />
            </IconButton>
          ) : null}
          {inCanvas && view.currentView ? <ViewMenu /> : <PageMenu />}
        </div>
      </div>
    </header>
  );
}

// ---------------------------------------------------------------------------
// 卡片 / 视图列表的 `•••`（v10.1 减法：不再重复右侧搜索按钮与右下速记 +）
// ---------------------------------------------------------------------------
function PageMenu() {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useMenuDismiss(open, () => setOpen(false));
  const dateFilter = state.db.prefs.selectedDateFilter ?? null;
  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <div ref={rootRef} className="relative">
      <MenuTrigger open={open} label="页面操作" onClick={() => setOpen((value) => !value)} />
      {open ? (
        <MenuShell label="页面操作" onClose={() => setOpen(false)}>
          {view.activeTab === 'cards' ? (
            <>
              {dateFilter ? (
                <MenuItem
                  icon="calendar"
                  label={t('清除日期聚焦', 'Clear date filter')}
                  hint={dateFilter.slice(5)}
                  onClick={() => run(() => actions.setSelectedDateFilter(null))}
                />
              ) : null}
              <MenuItem
                icon="folder"
                label={t('管理文件夹', 'Manage folders')}
                onClick={() => run(() => actions.openFolderManager())}
              />
            </>
          ) : view.currentVaultId === UNCATEGORIZED_LIB_ID ? (
            <MenuItem
              icon="inbox"
              label={t('切到主库以创建视图', 'Switch library to create view')}
              onClick={() => run(actions.openVaultSheet)}
            />
          ) : null}
          {!view.currentVault.isSystem ? (
            state.ui.focusedLibraryId === view.currentVaultId ? (
              <MenuItem
                icon="arrowLeft"
                label={t('退出主库聚焦', 'Exit library focus')}
                onClick={() => run(actions.clearFocusedLibrary)}
              />
            ) : (
              <MenuItem
                icon="target"
                label={t('聚焦当前主库', 'Focus this library')}
                onClick={() => run(() => actions.focusLibrary(view.currentVaultId))}
              />
            )
          ) : null}
          <MenuItem
            icon="calendar"
            label={t('今日日记', 'Daily note')}
            onClick={() => run(() => { actions.openDailyNote(); })}
          />
          {getActiveHeaderMenuActions({
            state,
            actions,
            view,
            lang: state.db.prefs.language === 'en' ? 'en' : 'zh',
            t,
          }).map((act) => (
            <MenuItem
              key={act.id}
              icon={act.icon}
              label={act.label}
              onClick={() => run(act.run)}
            />
          ))}
          <div className="my-1.5 h-px bg-line-soft" />
          <MenuItem
            icon="share"
            label={t('分享 / 导出当前库', 'Share / Export library')}
            onClick={() => run(() => actions.openShare({ libraryId: view.currentVaultId }))}
          />
        </MenuShell>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 画布里的 `•••`：原 App.tsx 的 ViewMenu 原样迁移（重命名 / 互通 / 删除）
// ---------------------------------------------------------------------------
function ViewMenu() {
  const { actions, view } = useApp();
  const { t } = useI18n();
  const concise = useConciseMode();
  const activeView = view.currentView;
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const rootRef = useMenuDismiss(open, () => {
    setOpen(false);
    setRenaming(false);
  });

  useEffect(() => {
    setOpen(false);
    setRenaming(false);
  }, [activeView?.id]);

  if (!activeView) return null;

  const submitRename = () => {
    const title = draftTitle.trim();
    if (title) actions.renameView(activeView.id, title);
    setRenaming(false);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <MenuTrigger open={open} label="视图管理" onClick={() => setOpen((value) => !value)} />
      {open ? (
        <MenuShell label="视图管理" onClose={() => { setOpen(false); setRenaming(false); }}>
          <MenuLabel>{t('查找与输出', 'Find & export')}</MenuLabel>
          <MenuItem
            icon="search"
            label={t('全局搜索', 'Global search')}
            onClick={() => {
              setOpen(false);
              actions.openSearch();
            }}
          />
          <MenuItem
            icon="share"
            label={t('分享 / 导出视图', 'Share / Export view')}
            onClick={() => {
              setOpen(false);
              actions.openShare({ viewId: activeView.id });
            }}
          />
          <div className="my-1.5 h-px bg-line-soft" />
          <MenuLabel>{t('整理与转换', 'Organize & convert')}</MenuLabel>
          {renaming ? (
            <div className="flex items-center gap-1.5 px-1.5 pb-1.5 pt-0.5">
              <input
                autoFocus
                value={draftTitle}
                onChange={(event) => setDraftTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    submitRename();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setRenaming(false);
                  }
                }}
                aria-label="新视图名称"
                className="h-9 min-w-0 flex-1 rounded-xl border border-line bg-paper-deep px-2.5 text-caption text-ink-800 focus:border-accent-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={submitRename}
                className="press h-9 shrink-0 rounded-xl bg-ink-900 px-3 text-micro font-medium text-white"
              >
                保存
              </button>
            </div>
          ) : (
            <MenuItem
              icon="edit"
              label={t('重命名视图', 'Rename view')}
              onClick={() => {
                setDraftTitle(activeView.title);
                setRenaming(true);
              }}
            />
          )}
          <MenuItem
            icon="folderMove"
            label={t('移动到文件夹', 'Move to folder')}
            onClick={() => {
              setOpen(false);
              actions.openViewFolderPicker(activeView.id);
            }}
          />
          {activeView.viewType === 'board' ? (
            <MenuItem
              icon="mindmap"
              label="从白板分区生成导图骨架"
              onClick={() => {
                setOpen(false);
                actions.createMindmapFromBoard(activeView.id);
              }}
            />
          ) : null}
          {activeView.viewType === 'mindmap' ? (
            <MenuItem
              icon="board"
              label="将导图分支铺成白板分区"
              onClick={() => {
                setOpen(false);
                actions.flattenMindmapToBoard(activeView.id);
              }}
            />
          ) : null}
          <div className="my-1.5 h-px bg-line-soft" />
          <MenuItem
            icon="trash"
            label={concise ? '删除视图' : '删除视图（保留卡片）'}
            tone="danger"
            onClick={() => {
              setOpen(false);
              actions.deleteView(activeView.id);
            }}
          />
        </MenuShell>
      ) : null}
    </div>
  );
}