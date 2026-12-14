/**
 * 活体交互卡详情面板（Side-Peek 伴随分栏 / 全屏模式）。
 *
 * 与 DocEditorSheet 共用 DocEditorHost + PeekFrame 宿主：
 * - 在白板 / 导图 / 看板 / 卡片仓 / 搜索 / AI 引用中点击任意交互卡即可即时打开（无需加载 BlockNote）；
 * - 完整渲染 InteractiveWidget（滑条 / 精度切换 / 写回绑定表），并支持一键分离为悬浮小窗、
 *   查看 AI 血统与源卡片、挂载视图与归属库管理。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon, type IconName } from '@/components/Icon';
import { InteractiveWidget } from '@/components/cards/widgets';
import { Button, Chip, IconButton, cn } from '@/components/ui';
import { isModuleEnabled } from '@/domain/modules';
import { selectCardLocations, selectLibrary } from '@/domain/selectors';
import { cardLabel, isAiCard, type InteractiveCard, type ViewType } from '@/domain/types';
import { newId } from '@/lib/id';

export interface InteractiveCardSheetProps {
  card: InteractiveCard;
  peek?: boolean;
}

function viewIcon(type: ViewType): IconName {
  if (type === 'board') return 'board';
  if (type === 'kanban') return 'kanban';
  if (type === 'pdf') return 'pdf';
  return 'mindmap';
}

export function InteractiveCardSheet({ card, peek = false }: InteractiveCardSheetProps) {
  const { state, actions } = useApp();
  const [titleDraft, setTitleDraft] = useState(card.payload.title || '活体交互卡');
  const isAI = isAiCard(card);
  const homeLibrary = selectLibrary(state.db, card.libraryId);
  const cardFolder = homeLibrary?.folders?.find((f) => f.id === card.folderId) ?? null;

  const locations = useMemo(
    () => selectCardLocations(state.db, card.id),
    [state.db, card.id],
  );

  const sourceCards = useMemo(() => {
    const ids = card.aiMeta?.sourceCardIds ?? [];
    if (ids.length === 0) return [];
    const byId = new Map(state.db.cards.map((c) => [c.id, c]));
    return ids
      .map((id) => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c && c.triageStatus !== 'trashed'));
  }, [card.aiMeta?.sourceCardIds, state.db.cards]);

  const handleDetach = () => {
    actions.detachCard(card.id);
    actions.closeEditor();
  };

  const canSaveAsTemplate =
    card.payload.widgetType === 'formula_calculator' &&
    Boolean(card.payload.customConfig?.formula) &&
    isModuleEnabled(state.db.prefs, 'custom_card_studio');

  const handleSaveAsTemplate = () => {
    const formula = card.payload.customConfig?.formula;
    if (!formula) return;
    const now = Date.now();
    actions.saveCustomCardTemplate({
      id: newId('tpl'),
      title: card.payload.title || '自定义测算卡片',
      icon: '🧮',
      formula: {
        inputs: formula.inputs.map((i) => ({ ...i })),
        outputs: formula.outputs.map((o) => ({ ...o })),
      },
      createdAt: now,
      updatedAt: now,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal={peek ? undefined : true}
      aria-label={`交互卡：${card.payload.title}`}
      data-interactive-sheet="true"
      className={cn('absolute inset-0 flex flex-col bg-surface', peek ? 'z-10' : 'z-[70]')}
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-surface px-4">
        <div className="flex min-w-0 items-center gap-2">
          {!peek ? (
            <>
              <button
                type="button"
                onClick={actions.closeEditor}
                className="press inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-600 hover:bg-black/[0.06] hover:text-ink-950"
              >
                <Icon name="chevronLeft" className="h-3.5 w-3.5" />
                <span>返回</span>
              </button>
              <span className="h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
            </>
          ) : null}
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent-50 text-accent-600">
            <Icon name="sparkle" className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <input
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                const trimmed = titleDraft.trim();
                if (trimmed && trimmed !== card.payload.title) {
                  actions.updateInteractivePayload(card.id, { title: trimmed });
                } else if (!trimmed) {
                  setTitleDraft(card.payload.title || '活体交互卡');
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.currentTarget.blur();
                }
              }}
              aria-label="交互卡标题"
              title="点击可重命名交互卡"
              className="w-full truncate rounded bg-transparent px-1 py-0.5 text-[13.5px] font-semibold text-ink-950 outline-none hover:bg-black/[0.04] focus:bg-paper focus:ring-1 focus:ring-accent-400"
            />
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!peek ? (
            <button
              type="button"
              onClick={() => actions.setEditorMode('peek')}
              title="切换为右侧侧栏预览"
              className="press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-500 hover:bg-black/[0.06] hover:text-ink-950"
            >
              <Icon name="columns" className="h-3.5 w-3.5" />
              <span>侧栏预览</span>
            </button>
          ) : null}
          {canSaveAsTemplate ? (
            <button
              type="button"
              onClick={handleSaveAsTemplate}
              title="保存为自定义卡片模板，方便以后复用与导出分享"
              className="press inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11.5px] font-medium text-ink-700 transition-colors hover:border-accent-300 hover:bg-accent-50/70 hover:text-accent-700"
            >
              <Icon name="puzzle" className="h-3.5 w-3.5" />
              <span>存为模板</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleDetach}
            title="分离为悬浮小窗，在画布间切换时保持可见"
            className="press inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11.5px] font-medium text-ink-700 transition-colors hover:border-accent-300 hover:bg-accent-50/70 hover:text-accent-700"
          >
            <Icon name="detach" className="h-3.5 w-3.5" />
            <span>悬浮窗</span>
          </button>
          <IconButton
            size="xs"
            label="挂载到视图"
            title="挂载到视图"
            onClick={() => actions.openMountView(card.id)}
          >
            <Icon name="pinView" className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </header>

      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-xl space-y-4">
          {/* 元信息胶囊 */}
          <div className="flex flex-wrap items-center gap-1.5 text-micro">
            <button
              type="button"
              onClick={() => actions.openMoveLibrary(card.id)}
              className="press inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
            >
              <span>{homeLibrary?.icon ?? '📥'}</span>
              <span>{homeLibrary?.title ?? '未归类'}</span>
            </button>
            <button
              type="button"
              onClick={() => actions.openFolderPicker([card.id])}
              className="press inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 font-medium text-ink-600 hover:border-line-strong hover:text-ink-900"
            >
              <Icon name="folder" className="h-3 w-3 text-ink-400" />
              <span>{cardFolder ? cardFolder.title : '未分文件夹'}</span>
            </button>
            <Chip tone="accent">活体交互卡</Chip>
          </div>

          {/* 活体组件本体 */}
          <div className="rounded-2xl border border-line bg-paper/65 p-4 shadow-hairline">
            <InteractiveWidget card={card} compact={false} />
          </div>

          {/* AI 血统 */}
          {isAI && card.aiMeta ? (
            <div className="rounded-2xl border border-accent-100 bg-accent-50/50 p-3.5 text-caption">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 font-semibold text-accent-700">
                  <Icon name="sparkle" className="h-3.5 w-3.5" />
                  AI 血统
                </span>
                <span className="font-mono text-micro text-ink-500">{card.aiMeta.model}</span>
                {card.aiMeta.editedByHuman ? <Chip tone="amber">人工调过参数</Chip> : null}
              </div>
              {card.aiMeta.prompt ? (
                <p className="mt-1.5 text-caption leading-relaxed text-ink-700">
                  指令：{card.aiMeta.prompt}
                </p>
              ) : null}
              {sourceCards.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {sourceCards.map((src) => (
                    <button
                      key={src.id}
                      type="button"
                      onClick={() => actions.openEditor(src.id, peek ? 'peek' : 'full')}
                      className="press inline-flex max-w-[220px] items-center gap-1 rounded-lg border border-accent-200/80 bg-surface px-2 py-1 text-micro font-medium text-accent-700 hover:bg-accent-50"
                    >
                      <Icon name="arrowUpRight" className="h-3 w-3 shrink-0" />
                      <span className="truncate">{cardLabel(src)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 挂载位置 */}
          {locations.length > 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-3.5">
              <p className="mb-2 text-micro font-semibold text-ink-400">
                已挂载到 {locations.length} 个视图
              </p>
              <div className="flex flex-wrap gap-1.5">
                {locations.map((loc) => (
                  <button
                    key={`${loc.viewId}_${loc.itemId}`}
                    type="button"
                    onClick={() => {
                      actions.openView(loc.viewId, {
                        pdfPage: loc.page,
                        highlightCardId: loc.viewType === 'pdf' ? card.id : undefined,
                        boardItemId: loc.viewType === 'board' ? loc.itemId : undefined,
                        nodeItemId: loc.nodeItemId ?? undefined,
                      });
                    }}
                    className="press inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-caption text-ink-700 hover:border-accent-300 hover:text-accent-700"
                  >
                    <Icon name={viewIcon(loc.viewType)} className="h-3.5 w-3.5 text-ink-400" />
                    <span>
                      {loc.libraryTitle} · {loc.viewTitle}
                      {loc.page ? ` · P.${loc.page}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* 底部动作 */}
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              size="sm"
              className="text-rose-600 hover:bg-rose-50 hover:text-rose-700"
              onClick={() => {
                actions.deleteCard(card.id);
              }}
            >
              <Icon name="trash" className="h-3.5 w-3.5" />
              删除卡片
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
