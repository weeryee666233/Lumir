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
import { Button, EmptyState, cn } from '@/components/ui';
import type { InteractiveCard } from '@/domain/types';

export function FlashcardDeckWidget({
  card,
  compact = false,
}: {
  card: InteractiveCard;
  compact?: boolean;
}) {
  const { actions } = useApp();
  const deck = card.payload.customConfig?.deck;
  const stored = card.payload.state ?? {};
  const [flipped, setFlipped] = useState(false);

  if (!deck || deck.cards.length === 0) {
    return (
      <EmptyState
        title="抽认卡组为空"
        description="选中几条笔记或 PDF 摘录，让 Lumir AI 一键生成主动回忆抽认卡"
        className={compact ? 'py-5' : undefined}
      />
    );
  }

  const total = deck.cards.length;
  const rawIndex = typeof stored.currentIndex === 'number' ? stored.currentIndex : Number(stored.currentIndex || 0);
  const currentIndex = Math.max(0, Math.min(total - 1, Number.isFinite(rawIndex) ? rawIndex : 0));
  const current = deck.cards[currentIndex];
  const currentStatus = stored[`fc_${current.id}`];

  const knownCount = deck.cards.filter((c) => stored[`fc_${c.id}`] === 'known').length;
  const progressPct = Math.round((knownCount / total) * 100);

  const goTo = (nextIdx: number) => {
    const clamped = ((nextIdx % total) + total) % total;
    setFlipped(false);
    actions.updateWidgetState(card.id, { ...stored, currentIndex: clamped });
  };

  const markStatus = (status: 'known' | 'review') => {
    const nextIdx = (currentIndex + 1) % total;
    setFlipped(false);
    actions.updateWidgetState(card.id, {
      ...stored,
      [`fc_${current.id}`]: status,
      currentIndex: nextIdx,
    });
  };

  return (
    <div className={compact ? 'space-y-2' : 'space-y-3'}>
      {/* 顶部进度条 */}
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-500">
        <span className="font-mono tabular-nums">
          第 {currentIndex + 1} / {total} 题
        </span>
        <span className="font-medium text-jade-700">
          已掌握 {knownCount}/{total} ({progressPct}%)
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
        <div
          className="h-full rounded-full bg-jade-500 transition-[width] duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* 可点击翻转的记忆卡面 */}
      <button
        type="button"
        onClick={() => setFlipped((v) => !v)}
        className={cn(
          'press block w-full rounded-xl border p-4 text-left transition-colors',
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
        <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink-900">
          {flipped ? current.back : current.front}
        </p>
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
              onClick={() => actions.openEditor(current.sourceCardId!, 'peek')}
              title="查看原笔记卡片"
              className="press ml-1 inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] text-ink-500 hover:bg-paper-deep hover:text-accent-700"
            >
              <Icon name="arrowUpRight" className="h-3 w-3" />
              原卡
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant={currentStatus === 'review' ? 'solid' : 'outline'}
            size="xs"
            onClick={() => markStatus('review')}
          >
            需复习
          </Button>
          <Button
            variant={currentStatus === 'known' ? 'solid' : 'soft'}
            size="xs"
            onClick={() => markStatus('known')}
          >
            <Icon name="check" className="h-3 w-3" />
            已掌握
          </Button>
        </div>
      </div>
    </div>
  );
}
