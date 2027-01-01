/**
 * P1-5：主动回忆抽认卡（flashcard_deck）。
 *
 * 将多张学习笔记或 PDF 摘录转化为可翻面自测的记忆卡组：
 * - 点击卡面翻转查看答案 / 提示；
 * - 标记「已掌握」或「需复习」，进度实时写入 `card.payload.state` 跨会话持久化；
 * - 支持一键跳转溯源原卡。
 */

import { useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { Button, EmptyState, cn } from '@/components/ui';
import { newId } from '@lumir/core/lib/id';
import {
  previewFsrsIntervals,
  readFsrsFromWidgetState,
  scheduleFsrsReview,
  writeFsrsToWidgetState,
  type FsrsRating,
} from '@lumir/core/extensions/flashcards/fsrs';
import type { InteractiveCard } from '@lumir/core/domain/types';

export function FlashcardDeckWidget({
  card,
  compact = false,
}: {
  card: InteractiveCard;
  compact?: boolean;
}) {
  const { actions } = useApp();
  const deck = card.payload.customConfig?.deck;
  const cards = deck?.cards ?? [];
  const stored = card.payload.state ?? {};
  const [flipped, setFlipped] = useState(false);
  const [managing, setManaging] = useState(false);
  const [draftFront, setDraftFront] = useState('');
  const [draftBack, setDraftBack] = useState('');

  const addFlashcard = () => {
    const front = draftFront.trim();
    const back = draftBack.trim();
    if (!front || !back) return;
    const nextCards = [...cards, { id: newId('wgt'), front, back }];
    actions.updateInteractivePayload(card.id, {
      customConfig: { deck: { cards: nextCards } },
    });
    setDraftFront('');
    setDraftBack('');
    actions.updateWidgetState(card.id, { ...stored, currentIndex: nextCards.length - 1 });
    setFlipped(false);
  };

  const removeFlashcard = (id: string) => {
    const nextCards = cards.filter((item) => item.id !== id);
    actions.updateInteractivePayload(card.id, {
      customConfig: { deck: { cards: nextCards } },
    });
    setFlipped(false);
  };

  if (cards.length === 0 && !managing) {
    return (
      <EmptyState
        title="抽认卡组为空"
        description="可以手动添加学习问题，或选中论文笔记让 Lumir AI 一键生成主动回忆题。"
        action={
          !compact ? (
            <Button variant="solid" size="xs" onClick={() => setManaging(true)}>
              <Icon name="plus" className="h-3 w-3" />
              手动添加题目
            </Button>
          ) : undefined
        }
        className={compact ? 'py-5' : undefined}
      />
    );
  }

  const total = cards.length;
  const rawIndex = typeof stored.currentIndex === 'number' ? stored.currentIndex : Number(stored.currentIndex || 0);
  const currentIndex =
    total > 0 ? Math.max(0, Math.min(total - 1, Number.isFinite(rawIndex) ? Math.floor(rawIndex) : 0)) : 0;
  const current = cards[currentIndex];
  const currentStatus = current ? stored[`fc_${current.id}`] : undefined;

  const knownCount = cards.filter((c) => stored[`fc_${c.id}`] === 'known').length;
  const progressPct = total > 0 ? Math.round((knownCount / total) * 100) : 0;

  const goTo = (nextIdx: number) => {
    if (total === 0) return;
    const clamped = ((nextIdx % total) + total) % total;
    setFlipped(false);
    actions.updateWidgetState(card.id, { ...stored, currentIndex: clamped });
  };

  const currentSchedule = current ? readFsrsFromWidgetState(stored, current.id) : null;
  const fsrsPreview = current ? previewFsrsIntervals(currentSchedule, Date.now(), 'zh') : null;

  const rateFsrs = (rating: FsrsRating) => {
    if (!current) return;
    const nextSchedule = scheduleFsrsReview(currentSchedule, rating, Date.now());
    const nextIdx = (currentIndex + 1) % total;
    setFlipped(false);
    actions.updateWidgetState(card.id, {
      ...writeFsrsToWidgetState(stored, current.id, nextSchedule, rating),
      currentIndex: nextIdx,
    });
  };

  return (
    <div className={compact ? 'space-y-2' : 'space-y-3'}>
      {/* 顶部进度条 */}
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-500">
        <span className="font-mono tabular-nums">
          {total > 0 ? `第 ${currentIndex + 1} / ${total} 题` : '0 题'}
        </span>
        <div className="flex items-center gap-2">
          <span className="font-medium text-jade-700">
            已掌握 {knownCount}/{total} ({progressPct}%)
          </span>
          {!compact ? (
            <button
              type="button"
              onClick={() => setManaging((v) => !v)}
              className={cn(
                'press rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors',
                managing
                  ? 'bg-ink-900 text-white'
                  : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
              )}
            >
              {managing ? '完成编辑' : '编辑题库'}
            </button>
          ) : null}
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
        <div
          className="h-full rounded-full bg-jade-500 transition-[width] duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {managing ? (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-3">
          <div className="space-y-2">
            <p className="text-[11.5px] font-semibold text-ink-700">添加新题目</p>
            <input
              value={draftFront}
              onChange={(e) => setDraftFront(e.target.value)}
              placeholder="正面：问题 / 概念名 / 论文核心疑问…"
              className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12.5px] text-ink-900 outline-none focus:border-accent-400 focus:bg-surface"
            />
            <textarea
              rows={2}
              value={draftBack}
              onChange={(e) => setDraftBack(e.target.value)}
              placeholder="背面：参考答案 / 公式直觉 / 关键结论…"
              className="w-full resize-none rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12.5px] text-ink-900 outline-none focus:border-accent-400 focus:bg-surface"
            />
            <div className="flex justify-end">
              <Button
                variant="solid"
                size="xs"
                disabled={!draftFront.trim() || !draftBack.trim()}
                onClick={addFlashcard}
              >
                <Icon name="plus" className="h-3 w-3" />
                加入卡组
              </Button>
            </div>
          </div>

          {cards.length > 0 ? (
            <div className="space-y-1.5 border-t border-line-soft pt-2.5">
              <p className="text-[11px] font-medium text-ink-400">当前题库（{cards.length}）</p>
              <div className="max-h-44 space-y-1 overflow-y-auto">
                {cards.map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-line-soft bg-paper/60 px-2.5 py-1.5 text-[12px]"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-ink-800">
                        {idx + 1}. {item.front}
                      </p>
                      <p className="truncate text-[11px] text-ink-400">{item.back}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFlashcard(item.id)}
                      aria-label={`删除第 ${idx + 1} 题`}
                      className="press grid h-6 w-6 shrink-0 place-items-center rounded text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Icon name="trash" className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : current ? (
        <>
          {/* 可点击翻转的记忆卡面 */}
          <button
            type="button"
            onClick={() => setFlipped((v) => !v)}
            className={cn(
              'press block w-full min-w-0 overflow-hidden rounded-xl border p-4 text-left transition-colors',
              flipped
                ? 'border-accent-200 bg-accent-50/45'
                : 'border-line bg-paper/75 hover:border-line-strong',
              compact ? 'min-h-[92px]' : 'min-h-[126px]',
            )}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px] font-semibold',
                  flipped ? 'bg-accent-100 text-accent-700' : 'bg-black/[0.06] text-ink-500',
                )}
              >
                {flipped ? '参考答案 / 核心要点' : '问题 / 回忆线索'}
              </span>
              <span className="inline-flex items-center gap-1 text-[10.5px] text-ink-400">
                <Icon name="flip" className="h-3 w-3" />
                {flipped ? '点此回正面' : '点此翻面'}
              </span>
            </div>
            <div className="min-w-0 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-ink-900 [overflow-wrap:anywhere]">
              {renderMathPlainText(flipped ? current.back : current.front, `${current.id}_${flipped ? 'b' : 'f'}`)}
            </div>
          </button>

          {/* 底部自评与切换 */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => goTo(currentIndex - 1)}
                aria-label="上一题"
                className="press grid h-7 w-7 place-items-center rounded-lg border border-line bg-surface text-ink-500 hover:bg-paper-deep hover:text-ink-900"
              >
                <Icon name="chevronLeft" className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => goTo(currentIndex + 1)}
                aria-label="下一题"
                className="press grid h-7 w-7 place-items-center rounded-lg border border-line bg-surface text-ink-500 hover:bg-paper-deep hover:text-ink-900"
              >
                <Icon name="chevronRight" className="h-3.5 w-3.5" />
              </button>
              {current.sourceCardId ? (
                <button
                  type="button"
                  onClick={() => actions.openEditor(current.sourceCardId!, undefined, { preserveMode: true })}
                  title="查看原笔记卡片"
                  className="press ml-1 inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] text-ink-500 hover:bg-paper-deep hover:text-accent-700"
                >
                  <Icon name="arrowUpRight" className="h-3 w-3" />
                  原卡
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-1">
              {flipped && fsrsPreview ? (
                (
                  [
                    { r: 1 as FsrsRating, label: '重来', cls: 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100' },
                    { r: 2 as FsrsRating, label: '困难', cls: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100' },
                    { r: 3 as FsrsRating, label: '良好', cls: 'border-jade-200 bg-jade-50 text-jade-700 hover:bg-jade-100' },
                    { r: 4 as FsrsRating, label: '简单', cls: 'border-accent-200 bg-accent-50 text-accent-700 hover:bg-accent-100' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.r}
                    type="button"
                    onClick={() => rateFsrs(opt.r)}
                    className={cn(
                      'press rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
                      opt.cls,
                    )}
                  >
                    <span>{opt.label}</span>
                    {!compact ? (
                      <span className="ml-1 font-mono text-[10px] opacity-75">
                        {fsrsPreview[opt.r].label}
                      </span>
                    ) : null}
                  </button>
                ))
              ) : (
                <>
                  <Button
                    variant={currentStatus === 'review' ? 'solid' : 'outline'}
                    size="xs"
                    onClick={() => rateFsrs(2)}
                  >
                    需复习
                  </Button>
                  <Button
                    variant={currentStatus === 'known' ? 'solid' : 'soft'}
                    size="xs"
                    onClick={() => rateFsrs(3)}
                  >
                    <Icon name="check" className="h-3 w-3" />
                    已掌握
                  </Button>
                </>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
