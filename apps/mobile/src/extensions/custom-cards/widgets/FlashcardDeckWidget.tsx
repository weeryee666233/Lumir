/**
 * P1-5：主动回忆抽认卡（flashcard_deck · 移动端 FSRS 升级版）。
 *
 * - 点击卡面翻转查看答案 / 提示（支持 LaTeX 公式渲染）；
 * - 翻面后展示 4 列触控友好 FSRS 评分按钮（重来 / 困难 / 良好 / 简单）并预览下次复习间隔；
 * - 进度实时写入 `card.payload.state` 跨会话持久化；
 * - 支持一键管理题库（新增 / 删除）及跳转溯源原卡。
 */

import { useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { Button, EmptyState, cn } from '@/components/ui';
import {
  previewFsrsIntervals,
  readFsrsFromWidgetState,
  scheduleFsrsReview,
  writeFsrsToWidgetState,
  type FsrsRating,
} from '@lumir/core/extensions/flashcards/fsrs';
import type { InteractiveCard } from '@lumir/core/domain/types';
import { newId } from '@lumir/core/lib/id';

const FSRS_BUTTONS: ReadonlyArray<{
  r: FsrsRating;
  label: string;
  cls: string;
}> = [
  { r: 1, label: '重来', cls: 'border-rose-200 bg-rose-50 text-rose-700 active:bg-rose-100' },
  { r: 2, label: '困难', cls: 'border-amber-200 bg-amber-50 text-amber-800 active:bg-amber-100' },
  { r: 3, label: '良好', cls: 'border-jade-200 bg-jade-50 text-jade-700 active:bg-jade-100' },
  { r: 4, label: '简单', cls: 'border-accent-200 bg-accent-50 text-accent-700 active:bg-accent-100' },
];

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
  const rawIndex =
    typeof stored.currentIndex === 'number' ? stored.currentIndex : Number(stored.currentIndex || 0);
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
                'press rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                managing ? 'bg-ink-900 text-white' : 'text-ink-500 hover:bg-black/[0.06]',
              )}
            >
              {managing ? '完成' : '编辑'}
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
            <p className="text-[12px] font-semibold text-ink-700">添加新题目</p>
            <input
              value={draftFront}
              onChange={(e) => setDraftFront(e.target.value)}
              placeholder="正面：问题 / 概念名 / 论文核心疑问…"
              className="h-10 w-full rounded-lg border border-line bg-paper px-3 text-[13px] text-ink-900 outline-none focus:border-accent-400 focus:bg-surface"
            />
            <textarea
              rows={2}
              value={draftBack}
              onChange={(e) => setDraftBack(e.target.value)}
              placeholder="背面：参考答案 / 公式直觉 / 关键结论…"
              className="w-full resize-none rounded-lg border border-line bg-paper px-3 py-2 text-[13px] text-ink-900 outline-none focus:border-accent-400 focus:bg-surface"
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
              <div className="max-h-48 space-y-1 overflow-y-auto">
                {cards.map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-line-soft bg-paper/60 px-2.5 py-2 text-[12px]"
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
                      className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Icon name="trash" className="h-3.5 w-3.5" />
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
              compact ? 'min-h-[96px]' : 'min-h-[140px]',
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
            <div className="min-w-0 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-ink-900 [overflow-wrap:anywhere]">
              {renderMathPlainText(
                flipped ? current.back : current.front,
                `${current.id}_${flipped ? 'b' : 'f'}`,
              )}
            </div>
          </button>

          {/* 翻面后：全宽 4 列 FSRS 评分按钮（带下次间隔预览） */}
          {flipped && fsrsPreview ? (
            <div className="grid grid-cols-4 gap-1.5">
              {FSRS_BUTTONS.map((opt) => (
                <button
                  key={opt.r}
                  type="button"
                  onClick={() => rateFsrs(opt.r)}
                  className={cn(
                    'press flex min-h-[46px] flex-col items-center justify-center rounded-xl border px-1 transition-colors',
                    opt.cls,
                  )}
                >
                  <span className="text-[12px] font-semibold">{opt.label}</span>
                  {!compact ? (
                    <span className="mt-0.5 font-mono text-[10px] opacity-75">
                      {fsrsPreview[opt.r].label}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}

          {/* 切换与原卡跳转 */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => goTo(currentIndex - 1)}
                aria-label="上一题"
                className="press grid h-9 w-9 place-items-center rounded-xl border border-line bg-surface text-ink-500"
              >
                <Icon name="chevronLeft" className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => goTo(currentIndex + 1)}
                aria-label="下一题"
                className="press grid h-9 w-9 place-items-center rounded-xl border border-line bg-surface text-ink-500"
              >
                <Icon name="chevronRight" className="h-4 w-4" />
              </button>
              {current.sourceCardId ? (
                <button
                  type="button"
                  onClick={() => actions.openEditor(current.sourceCardId!, 'full', { preserveMode: true })}
                  title="查看原笔记卡片"
                  className="press inline-flex h-9 items-center gap-1 rounded-xl px-2.5 text-[11.5px] text-ink-500 hover:bg-paper-deep hover:text-accent-700"
                >
                  <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
                  原卡
                </button>
              ) : null}
            </div>

            {!flipped ? (
              <div className="flex items-center gap-1.5">
                <Button
                  variant={currentStatus === 'review' ? 'solid' : 'outline'}
                  size="xs"
                  onClick={() => rateFsrs(2)}
                  className="min-h-[36px] px-3"
                >
                  需复习
                </Button>
                <Button
                  variant={currentStatus === 'known' ? 'solid' : 'soft'}
                  size="xs"
                  onClick={() => rateFsrs(3)}
                  className="min-h-[36px] px-3"
                >
                  <Icon name="check" className="h-3 w-3" />
                  已掌握
                </Button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
