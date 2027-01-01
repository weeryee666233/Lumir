import { lazy } from 'react';
import { selectCard } from '@lumir/core/domain/selectors';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { cardLabel, isNoteCard } from '@lumir/core/domain/types';
import { countDueFlashcards } from '@lumir/core/extensions/flashcards/fsrs';
import { generateFlashcardsFromCard } from '@lumir/core/extensions/flashcards/flashcardGen';
import type { DesktopExtension, ExtensionWorkspaceProps } from '@/extension-host/types';

const FlashcardsReviewView = lazy(() =>
  import('./FlashcardsReviewView').then((mod) => ({ default: mod.FlashcardsReviewView })),
);

function FlashcardsWorkspace({ route }: ExtensionWorkspaceProps) {
  if (route.kind !== 'flashcards') return null;
  return <FlashcardsReviewView initialDeckCardId={route.deckCardId ?? null} />;
}

export const extension: DesktopExtension = {
  id: 'flashcards_review',
  order: 140,
  group: 'workspace',
  name: { zh: '间隔复习', en: 'Flashcards' },
  description: {
    zh: '按记忆曲线复习抽认卡',
    en: 'Review flashcards on a schedule',
  },
  icon: 'flip',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableFlashcardsReview' },
  onOpenFromSettings: (actions) => actions.openFlashcardsReview(),
  matchesRoute: (route) => route.kind === 'flashcards',
  Workspace: FlashcardsWorkspace,
  sidebar: {
    section: 'daily',
    label: { zh: '间隔复习', en: 'Flashcards' },
    icon: 'flip',
    activeRouteKinds: ['flashcards'],
    activeTone: 'jade',
    badgeTone: 'jade',
    badge: (db) => {
      const n = countDueFlashcards(db);
      return n > 0 ? n : null;
    },
    onOpen: (actions) => actions.openFlashcardsReview(),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-fsrs-review',
      label: t('打开 FSRS 间隔复习队列', 'Open FSRS Flashcard Review'),
      keywords: '复习 抽认卡 记忆曲线 间隔重复 fsrs anki flashcards review',
      icon: 'flip',
      run: () => actions.openFlashcardsReview(),
    },
  ],
  editorMenuActions: ({ state, actions, cardId, onBeforeAction }) =>
    cardId
      ? [
          {
            id: 'ext-editor-generate-flashcards',
            label: 'AI 生成复习抽认卡',
            icon: 'flip',
            iconClassName: 'text-jade-600',
            run: () => {
              onBeforeAction?.();
              void (async () => {
                const latestCard = selectCard(state.db, cardId);
                if (!latestCard || !isNoteCard(latestCard)) return;
                actions.issueToast('正在从当前笔记提炼记忆卡…');
                const res = await generateFlashcardsFromCard(
                  latestCard,
                  state.db.prefs.ai ?? DEFAULT_AI_PREFS,
                  { maxCards: 6 },
                );
                actions.createFlashcardDeckFromDrafts({
                  title: `${cardLabel(latestCard).slice(0, 20)} · 记忆卡`,
                  cards: res.cards,
                  libraryId: latestCard.libraryId,
                  sourceCardId: latestCard.id,
                  model: res.usedRemote ? (state.db.prefs.ai?.model || 'remote') : 'local-flashcard',
                  openReview: true,
                });
              })();
            },
          },
        ]
      : [],
};
