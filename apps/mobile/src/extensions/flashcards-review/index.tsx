import { lazy } from 'react';
import { selectCard } from '@lumir/core/domain/selectors';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { cardLabel, isNoteCard } from '@lumir/core/domain/types';
import { countDueFlashcards } from '@lumir/core/extensions/flashcards/fsrs';
import { generateFlashcardsFromCard } from '@lumir/core/extensions/flashcards/flashcardGen';
import type { MobileExtension } from '@/extension-host/types';

const FlashcardsReviewView = lazy(() =>
  import('./FlashcardsReviewView').then((mod) => ({ default: mod.FlashcardsReviewView })),
);

function FlashcardsScreen() {
  return <FlashcardsReviewView />;
}

export const extension: MobileExtension = {
  id: 'flashcards_review',
  order: 140,
  group: 'workspace',
  name: { zh: 'FSRS 间隔复习', en: 'FSRS Review' },
  description: {
    zh: '跨卡组记忆曲线复习队列',
    en: 'Spaced repetition review queue',
  },
  icon: 'flip',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableFlashcardsReview' },
  isScreenOpen: (state) => state.ui.flashcardsOpen,
  Screen: FlashcardsScreen,
  meEntry: {
    label: { zh: 'FSRS 间隔复习', en: 'FSRS Review' },
    description: { zh: '按记忆曲线复习抽认卡', en: 'Spaced repetition flashcard queue' },
    icon: 'flip',
    badgeTone: 'rose',
    badge: (db) => {
      const n = countDueFlashcards(db);
      return n > 0 ? n : null;
    },
    onOpen: (actions) => actions.openFlashcards(),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-fsrs-review',
      label: t('打开 FSRS 间隔复习队列', 'Open FSRS Flashcard Review'),
      keywords: '复习 抽认卡 记忆曲线 间隔重复 fsrs anki flashcards review',
      icon: 'flip',
      run: () => actions.openFlashcards(),
    },
  ],
  editorMenuActions: ({ state, actions, cardId, onBeforeAction }) =>
    cardId
      ? [
          {
            id: 'ext-mobile-generate-flashcards',
            label: 'AI 生成 FSRS 闪卡',
            icon: 'sparkles',
            iconClassName: 'text-accent-600',
            run: () => {
              onBeforeAction?.();
              void (async () => {
                const latestCard = selectCard(state.db, cardId);
                if (!latestCard || !isNoteCard(latestCard)) return;
                actions.issueToast('正在从当前笔记提炼记忆卡…');
                try {
                  const res = await generateFlashcardsFromCard(
                    latestCard,
                    state.db.prefs.ai ?? DEFAULT_AI_PREFS,
                    { maxCards: 10 },
                  );
                  if (!res.cards || res.cards.length === 0) {
                    actions.issueToast('未能从当前卡片提取出有效的闪卡，请先补充要点内容');
                    return;
                  }
                  actions.createFlashcardDeckFromDrafts({
                    title: `${cardLabel(latestCard)} · 闪卡`,
                    cards: res.cards,
                    libraryId: latestCard.libraryId,
                    sourceCardId: latestCard.id,
                    openReview: false,
                  });
                } catch (err) {
                  actions.reportError(
                    `生成闪卡失败：${err instanceof Error ? err.message : String(err)}`,
                  );
                }
              })();
            },
          },
        ]
      : [],
};
