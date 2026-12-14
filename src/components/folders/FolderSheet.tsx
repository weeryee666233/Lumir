/**
 * 文件夹弹层（v10）：两种用途共用一套视觉。
 *
 * - **管理**（卡片页文件夹栏的 `+` / `•••`）：新建 / 重命名 / 删除文件夹；
 * - **挑目标**（卡片 `•••` 菜单或底部多选胶囊的「文件夹」）：把一张 / 多张卡放进文件夹或移出。
 *
 * 刻意不做成"文件夹页面"：文件夹是卡片流的一个过滤维度，用完即走；
 * 视图（白板 / 导图 / 看板）永远不会出现在这里。
 */

import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { Icon } from '@/components/Icon';
import { IconButton, Input, cn } from '@/components/ui';
import {
  selectCards,
  selectFolderCardCount,
  selectFolderViewCount,
  selectLibrary,
  selectLibraryFolderTree,
} from '@/domain/selectors';

const CONFIRM_MS = 3000;

export function FolderSheet() {
  const { state, actions, view } = useApp();
  const sheet = state.ui.folderSheet;
  const open = Boolean(sheet);
  const mode = sheet?.mode ?? 'manage';
  const pickCardIds = sheet?.mode === 'pick' ? sheet.cardIds : [];

  const targetLibraryId =
    sheet?.mode === 'pick'
      ? (selectCards(state.db, pickCardIds)[0]?.libraryId ?? view.currentVaultId)
      : view.currentVaultId;
  const library = selectLibrary(state.db, targetLibraryId) ?? view.uncategorized;
  const folders = selectLibraryFolderTree(state.db, targetLibraryId);
  const pickedCards = selectCards(state.db, pickCardIds);
  const isSelected = (folderId: string | null) =>
    pickedCards.length > 0 && pickedCards.every((card) => (card.folderId ?? null) === folderId);

  const [actionId, setActionId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [createParentId, setCreateParentId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  // 关闭时把一次性状态全部复位；打开时按入口决定是否直接展开新建输入
  useEffect(() => {
    if (!open) {
      clearConfirmTimer();
      setActionId(null);
      setRenamingId(null);
      setTitleDraft('');
      setNewTitle('');
      setCreateOpen(false);
      setCreateParentId(null);
      setConfirmDeleteId(null);
      return;
    }
    setCreateOpen(sheet?.mode === 'manage' && Boolean(sheet.create));
    setCreateParentId(null);
  }, [open, sheet]);

  useEffect(() => () => clearConfirmTimer(), []);

  const selectFolder = (folderId: string | null) => {
    if (mode === 'pick') {
      actions.moveCardsToFolder(pickCardIds, folderId);
      return;
    }
    actions.selectFolder(folderId);
  };

  const submitCreate = () => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    actions.createFolder(trimmed, {
      libraryId: targetLibraryId,
      parentId: createParentId,
    });
    setNewTitle('');
    setCreateOpen(false);
    setCreateParentId(null);
  };

  const startRename = (folderId: string, title: string) => {
    setRenamingId(folderId);
    setTitleDraft(title);
    setActionId(null);
  };

  const submitRename = () => {
    const folderId = renamingId;
    if (!folderId) return;
    const trimmed = titleDraft.trim();
    setRenamingId(null);
    setTitleDraft('');
    if (trimmed) actions.renameFolder(folderId, trimmed);
  };

  const requestDelete = (folderId: string) => {
    if (confirmDeleteId === folderId) {
      clearConfirmTimer();
      setConfirmDeleteId(null);
      setActionId(null);
      actions.deleteFolder(folderId);
      return;
    }
    clearConfirmTimer();
    setConfirmDeleteId(folderId);
    confirmTimerRef.current = window.setTimeout(() => {
      confirmTimerRef.current = null;
      setConfirmDeleteId(null);
    }, CONFIRM_MS);
  };

  const subtitle =
    mode === 'pick'
      ? `把 ${pickedCards.length} 张卡片放进「${library.title}」的文件夹`
      : `${library.title} · 支持多层嵌套，可同时收纳卡片与空间视图`;

  return (
    <Sheet
      open={open}
      onClose={actions.closeFolderSheet}
      title={mode === 'pick' ? '移动到文件夹' : '文件夹'}
      subtitle={subtitle}
      maxHeight="70%"
    >
      <div className="px-4 pb-6 pt-1" data-folder-sheet={mode}>
        {mode === 'manage' ? (
          createOpen ? (
            <div className="mb-2 space-y-1.5 rounded-xl border border-line bg-paper-deep/60 p-2">
              {createParentId ? (
                <div className="flex items-center justify-between px-1 text-micro text-ink-500">
                  <span className="truncate">
                    父文件夹：{folders.find((f) => f.id === createParentId)?.path.join(' / ') ?? '已选目录'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCreateParentId(null)}
                    className="text-ink-400 hover:text-ink-800"
                  >
                    改为顶层
                  </button>
                </div>
              ) : null}
              <div className="flex items-center gap-1.5">
                <Input
                  autoFocus
                  value={newTitle}
                  onChange={(event) => setNewTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      submitCreate();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      setCreateOpen(false);
                      setCreateParentId(null);
                      setNewTitle('');
                    }
                  }}
                  aria-label="新文件夹名称"
                  placeholder={createParentId ? '子文件夹名称…' : '文件夹名称，如：工作 / 阅读'}
                  className="h-9 text-caption"
                />
                <button
                  type="button"
                  onClick={submitCreate}
                  disabled={!newTitle.trim()}
                  className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-ink-900 px-3 text-caption font-medium text-white disabled:opacity-30"
                >
                  <Icon name="check" className="h-3.5 w-3.5" />
                  新建
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="press mb-2 flex min-h-10 w-full items-center gap-2 rounded-xl border border-dashed border-line-strong px-2.5 text-left text-caption font-medium text-ink-500 transition-colors hover:border-accent-300 hover:text-accent-700"
            >
              <span className="grid h-7 w-7 place-items-center rounded-lg border border-dashed border-line-strong text-ink-400">
                <Icon name="plus" className="h-3.5 w-3.5" />
              </span>
              新建文件夹
            </button>
          )
        ) : (
          <button
            type="button"
            onClick={() => selectFolder(null)}
            aria-pressed={isSelected(null)}
            className="press flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors hover:bg-black/[0.035]"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-400">
              <Icon name="close" className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1 text-body text-ink-700">不放入文件夹</span>
            {isSelected(null) ? <Icon name="check" className="h-4 w-4 text-accent-600" /> : null}
          </button>
        )}

        {folders.length === 0 ? (
          <p className="px-2 py-6 text-center text-caption leading-relaxed text-ink-400">
            还没有文件夹。{mode === 'manage' ? '点上方「新建文件夹」开始分组。' : '先在卡片页的文件夹栏新建一个。'}
          </p>
        ) : (
          <div className="mt-1 divide-y divide-line-soft/80">
            {folders.map((folder) => {
              const count = selectFolderCardCount(state.db, targetLibraryId, folder.id);
              const viewCount = selectFolderViewCount(state.db, targetLibraryId, folder.id);
              const selected = isSelected(folder.id);
              const confirming = confirmDeleteId === folder.id;
              return (
                <div key={folder.id}>
                  <div
                    className="flex items-center gap-0.5"
                    style={folder.depth > 0 ? { paddingLeft: `${Math.min(folder.depth, 5) * 16}px` } : undefined}
                  >
                    <button
                      type="button"
                      onClick={() => selectFolder(folder.id)}
                      aria-pressed={mode === 'pick' ? selected : undefined}
                      aria-current={mode === 'manage' && view.currentFolderId === folder.id ? 'true' : undefined}
                      className={cn(
                        'press flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors',
                        selected || (mode === 'manage' && view.currentFolderId === folder.id)
                          ? 'bg-accent-50/60'
                          : 'hover:bg-black/[0.035]',
                      )}
                    >
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                        <Icon name="folder" className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body text-ink-800">{folder.title}</span>
                        <span className="block truncate text-micro text-ink-400">
                          {count} 张卡片{viewCount > 0 ? ` · ${viewCount} 个视图` : ''}
                        </span>
                      </span>
                      {selected || (mode === 'manage' && view.currentFolderId === folder.id) ? (
                        <Icon name="check" className="h-4 w-4 shrink-0 text-accent-600" />
                      ) : null}
                    </button>
                    {mode === 'manage' ? (
                      <button
                        type="button"
                        onClick={() => setActionId(actionId === folder.id ? null : folder.id)}
                        aria-label={`管理文件夹「${folder.title}」`}
                        aria-expanded={actionId === folder.id}
                        className="press grid h-10 w-9 shrink-0 place-items-center rounded-lg text-ink-300 hover:bg-black/[0.05] hover:text-ink-600"
                      >
                        <Icon name="more" className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>

                  {mode === 'manage' && actionId === folder.id ? (
                    <div className="mb-1 flex flex-wrap items-center gap-1 px-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setCreateParentId(folder.id);
                          setCreateOpen(true);
                          setActionId(null);
                        }}
                        className="press inline-flex h-8 items-center gap-1 rounded-lg px-2 text-micro font-medium text-ink-600 hover:bg-black/[0.05]"
                      >
                        <Icon name="folderPlus" className="h-3.5 w-3.5" />
                        子文件夹
                      </button>
                      <button
                        type="button"
                        onClick={() => startRename(folder.id, folder.title)}
                        className="press inline-flex h-8 items-center gap-1 rounded-lg px-2 text-micro font-medium text-ink-600 hover:bg-black/[0.05]"
                      >
                        <Icon name="edit" className="h-3.5 w-3.5" />
                        重命名
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDelete(folder.id)}
                        aria-label={confirming ? `确认删除文件夹「${folder.title}」` : `删除文件夹「${folder.title}」`}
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

                  {mode === 'manage' && renamingId === folder.id ? (
                    <div className="mb-1 flex items-center gap-1 px-2 pt-1">
                      <Input
                        autoFocus
                        value={titleDraft}
                        onChange={(event) => setTitleDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            submitRename();
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            setRenamingId(null);
                            setTitleDraft('');
                          }
                        }}
                        aria-label={`重命名文件夹「${folder.title}」`}
                        className="h-9 text-caption"
                      />
                      <IconButton
                        label="保存文件夹名称"
                        size="xs"
                        onClick={submitRename}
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
                </div>
              );
            })}
          </div>
        )}

        <p className="px-2 pt-4 text-micro leading-relaxed text-ink-400">
          {mode === 'pick'
            ? '文件夹支持多层嵌套，可同时收纳卡片与空间视图。'
            : '删除文件夹不会删内容，子文件夹、卡片与视图会自动保留并上移一级。'}
        </p>
      </div>
    </Sheet>
  );
}