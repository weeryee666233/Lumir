/**
 * 归库弹层：把卡片设置为某个主库的唯一归属（单张 / 批量）。
 *
 * 交互取舍：
 * - 列表直接平铺全部主库（含系统库「未归类」），当前归属打勾并反白：
 *   归库是一个"二选一"的短决策，再分「先选库再选视图」只会多一步；
 * - 系统库带「默认暂存」标：用户要能一眼看出"取消归库 = 回未归类"，而不是找不到退路；
 * - 底部「新建主库并归入」是整理时最顺手的出口：现场发现缺一个库，不必关掉弹层去新建；
 * - 批量归库（多选工具栏）复用同一个弹层：一次提交、一个撤销点。
 *
 * 关于「新建主库并归入」的两步提交：
 * `actions.createLibrary(title, moveSelected)` 同步 commit 并返回新库 id（null = 失败），
 * 但 store 里的 action 读的是 `latestRef`——同一次事件里紧接着归库时，React 还没重渲染，
 * latestRef 里还没有新库。所以先建库拿到 id，再用 effect 等下一次渲染后归库。
 */

import { useEffect, useState } from 'react';
import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { Icon } from '@/components/Icon';
import { Button, Input, cn } from '@/components/ui';
import { selectCard, selectLibraryFolders } from '@lumir/core/domain/selectors';
import type { Card } from '@lumir/core/domain/types';

export function MoveLibrarySheet() {
  const { state } = useApp();
  const cardId = state.ui.movingCardId;
  const bulk = state.ui.movingBulk;
  const card = cardId ? selectCard(state.db, cardId) : undefined;

  if (!card && !bulk) return null;
  return <MoveLibraryPanel key={bulk ? 'bulk' : (card?.id ?? 'none')} card={card} bulk={bulk} />;
}

function MoveLibraryPanel({ card, bulk }: { card?: Card; bulk: boolean }) {
  const { actions, view, state } = useApp();
  const [newTitle, setNewTitle] = useState('');
  /** 已建好、等待下一次渲染后再归入的新库 id */
  const [pendingLibraryId, setPendingLibraryId] = useState<string | null>(null);
  const bulkCount = state.ui.selectedCardIds.length;

  const submitNewLibrary = () => {
    const title = newTitle.trim();
    if (!title) return;
    const createdId = actions.createLibrary(title, false);
    if (createdId) {
      setNewTitle('');
      setPendingLibraryId(createdId);
    }
  };

  // 等新库进入 state 后再归库：避免同一次事件里 latestRef 还停在建库前的快照
  useEffect(() => {
    if (!pendingLibraryId) return;
    if (!view.libraries.some((library) => library.id === pendingLibraryId)) return;
    setPendingLibraryId(null);
    if (bulk) actions.moveSelectedToLibrary(pendingLibraryId);
    else if (card) actions.moveCardToLibrary(card.id, pendingLibraryId);
  }, [pendingLibraryId, view.libraries, actions, card, bulk]);

  const chooseLibrary = (libraryId: string, folderId: string | null = null) => {
    if (bulk) {
      actions.moveSelectedToLibrary(libraryId);
      return;
    }
    if (!card) return;
    // 选当前归属 = 只是关掉弹层，不产生一次无意义的撤销点
    if (libraryId === card.libraryId && (card.folderId ?? null) === folderId) {
      actions.closeMoveLibrary();
    } else {
      actions.moveCardToLibrary(card.id, libraryId, folderId);
    }
  };

  return (
    <Sheet
      open
      onClose={actions.closeMoveLibrary}
      title={bulk ? `批量移动到…（${bulkCount} 张）` : '移动到主库或文件夹'}
      subtitle={
        bulk
          ? '一次提交、一个撤销点；卡片只会换家，视图挂载与内容不变'
          : '每张卡片只归属一个主库（及可选文件夹）；其他库可通过视图软引用'
      }
      footer={
        <div className="flex items-center gap-2">
          <Input
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
            onKeyDown={(event) => {
              // isComposing：中文输入法回车是在确认候选词，不该直接建库
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submitNewLibrary();
              }
            }}
            placeholder={bulk ? '新建主库并归入这些卡片…' : '新建主库并归入此卡…'}
            aria-label="新主库名称"
            className="h-8 flex-1"
          />
          <Button variant="accent" size="sm" onClick={submitNewLibrary} disabled={!newTitle.trim()}>
            新建并归库
          </Button>
        </div>
      }
    >
      <div className="space-y-1.5 px-4 py-3">
        {view.libraries.map((library) => {
          const isCurrentLib = !bulk && card ? library.id === card.libraryId : false;
          const isCurrentRoot = isCurrentLib && !card?.folderId;
          const folders = library.isSystem || bulk ? [] : selectLibraryFolders(state.db, library.id);
          return (
            <div key={library.id} className="space-y-1">
              <button
                type="button"
                onClick={() => chooseLibrary(library.id, null)}
                aria-pressed={isCurrentRoot}
                aria-label={
                  isCurrentRoot ? `「${library.title}」是当前位置` : `移动到主库「${library.title}」`
                }
                className={cn(
                  'press flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left transition-colors',
                  isCurrentRoot
                    ? 'bg-ink-900 font-semibold text-white shadow-hairline'
                    : 'border border-line text-ink-700 hover:bg-paper-deep',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-base leading-none" aria-hidden="true">
                    {library.icon}
                  </span>
                  <span className="truncate text-body">{library.title}</span>
                  {library.isSystem ? (
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 text-micro font-medium',
                        isCurrentRoot ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-800',
                      )}
                    >
                      默认暂存
                    </span>
                  ) : null}
                </span>
                {isCurrentRoot ? <Icon name="check" className="h-4 w-4 shrink-0 text-jade-400" /> : null}
              </button>
              {folders.length > 0 ? (
                <div className="ml-4 space-y-1 border-l border-line-soft pl-2.5">
                  {folders.map((folder) => {
                    const isCurrentFolder = isCurrentLib && card?.folderId === folder.id;
                    return (
                      <button
                        key={folder.id}
                        type="button"
                        onClick={() => chooseLibrary(library.id, folder.id)}
                        aria-pressed={isCurrentFolder}
                        className={cn(
                          'press flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-caption transition-colors',
                          isCurrentFolder
                            ? 'bg-accent-50 font-semibold text-accent-700'
                            : 'text-ink-600 hover:bg-paper-deep hover:text-ink-900',
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Icon name="folder" className="h-3.5 w-3.5 shrink-0 opacity-70" />
                          <span className="truncate">{folder.title}</span>
                        </span>
                        {isCurrentFolder ? <Icon name="check" className="h-3.5 w-3.5 shrink-0" /> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}