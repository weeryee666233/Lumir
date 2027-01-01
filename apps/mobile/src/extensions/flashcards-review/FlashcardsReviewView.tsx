/**
 * FSRS 间隔重复复习工作台（FlashcardsReviewView · 移动端适配版）。
 *
 * - 汇总全库所有 `flashcard_deck` 交互卡中的待复习与新卡，支持底部弹层切换卡组与自由练习；
 * - 触控友好大卡面点击翻面，底部 safe-area 内固定全宽 4 列 FSRS 评分栏（重来 / 困难 / 良好 / 简单）并预览下次间隔；
 * - 内置「AI 从笔记制卡」Bottom Sheet，可选中任意笔记生成问答草稿并创建或追加卡组；
 * - 保留空格翻面与 1–4 评分快捷键以兼容外接键盘/平板。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generateFlashcardsFromCard, type GeneratedFlashcardDraft } from '@lumir/core/extensions/flashcards/flashcardGen';
import { useApp } from '@/app/store';
import { useEdgeSwipeBack } from '@/app/useEdgeSwipeBack';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { Sheet } from '@/components/Sheet';
import { EmptyState, cn } from '@/components/ui';
import {
  previewFsrsIntervals,
  scheduleFsrsReview,
  selectAllFlashcards,
  writeFsrsToWidgetState,
  type DueFlashcardEntry,
  type FsrsRating,
} from '@lumir/core/extensions/flashcards/fsrs';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { cardLabel, isInteractiveCard, isNoteCard, type NoteCard } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

/** 评分按钮克制化（与桌面端对齐）：仅「重来」警示、「良好」主推，其余中性托底 */
const RATING_META: ReadonlyArray<{
  rating: FsrsRating;
  key: string;
  zh: string;
  en: string;
  tone: string;
}> = [
  { rating: 1, key: '1', zh: '重来', en: 'Again', tone: 'border-rose-200/80 bg-surface text-rose-700 active:bg-rose-50' },
  { rating: 2, key: '2', zh: '困难', en: 'Hard', tone: 'border-line bg-surface text-ink-700 active:bg-paper-deep' },
  { rating: 3, key: '3', zh: '良好', en: 'Good', tone: 'border-ink-950 bg-ink-950 text-surface active:opacity-85' },
  { rating: 4, key: '4', zh: '简单', en: 'Easy', tone: 'border-line bg-surface text-ink-600 active:bg-paper-deep' },
];

export function FlashcardsReviewView({ onClose }: { onClose?: () => void } = {}) {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();
  const open = state.ui.flashcardsOpen;
  const initialDeckCardId = state.ui.flashcardsDeckCardId;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [deckFilter, setDeckFilter] = useState<string>(initialDeckCardId || 'all');
  const [practiceAll, setPracticeAll] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [reviewedInSession, setReviewedInSession] = useState(0);
  const [deckSheetOpen, setDeckSheetOpen] = useState(false);

  const hasHigherOverlay = Boolean(
    state.ui.editorCardId ||
      state.ui.settingsOpen ||
      state.ui.trashOpen ||
      state.ui.aiSheetOpen ||
      state.ui.searchOpen ||
      state.ui.libraryPopover ||
      state.ui.share ||
      state.ui.folderSheet ||
      state.ui.tagSheet ||
      state.ui.isVaultSheetOpen ||
      state.ui.newViewOpen ||
      state.ui.newLibraryOpen ||
      state.ui.movingCardId ||
      state.ui.movingBulk ||
      state.ui.mountingCardId ||
      state.ui.mountSheetOpen ||
      state.ui.captureSheetOpen ||
      state.ui.renamingItemId,
  );

  // AI 制卡抽屉
  const [genOpen, setGenOpen] = useState(false);
  const [sourceCardId, setSourceCardId] = useState<string>('');
  const [targetDeckId, setTargetDeckId] = useState<string>('__new__');
  const [genBusy, setGenBusy] = useState(false);
  const [drafts, setDrafts] = useState<Array<GeneratedFlashcardDraft & { selected: boolean }>>([]);
  const [genModelNotice, setGenModelNotice] = useState<string | null>(null);

  const handleClose = onClose ?? actions.closeFlashcards;

  useEffect(() => {
    if (open) {
      setDeckFilter(initialDeckCardId || 'all');
      setFlipped(false);
    } else {
      setGenOpen(false);
      setDeckSheetOpen(false);
    }
  }, [open, initialDeckCardId]);

  useEdgeSwipeBack({
    enabled: open && !genOpen && !deckSheetOpen,
    onBack: handleClose,
  });

  const decks = useMemo(
    () =>
      open
        ? state.db.cards.filter(
            (c) =>
              c.triageStatus !== 'trashed' &&
              isInteractiveCard(c) &&
              c.payload.widgetType === 'flashcard_deck',
          )
        : [],
    [open, state.db.cards],
  );

  const noteCards = useMemo(
    () =>
      open
        ? state.db.cards.filter(
            (c): c is NoteCard => c.triageStatus !== 'trashed' && isNoteCard(c),
          )
        : [],
    [open, state.db.cards],
  );

  const now = Date.now();
  const allEntries = useMemo(() => {
    if (!open) return [];
    const raw = selectAllFlashcards(state.db, now);
    return deckFilter === 'all' ? raw : raw.filter((e) => e.deckCardId === deckFilter);
  }, [open, state.db, deckFilter, reviewedInSession]); // eslint-disable-line react-hooks/exhaustive-deps

  const dueQueue = useMemo(() => {
    const pool = practiceAll ? allEntries : allEntries.filter((e) => e.isDue);
    return [...pool].sort((a, b) => {
      if (a.isNew !== b.isNew) return a.isNew ? 1 : -1;
      return (a.schedule?.dueAt ?? 0) - (b.schedule?.dueAt ?? 0);
    });
  }, [allEntries, practiceAll]);

  const current: DueFlashcardEntry | null = dueQueue[0] ?? null;
  const dueCount = allEntries.filter((e) => e.isDue).length;
  const newCount = allEntries.filter((e) => e.isNew).length;

  const intervals = useMemo(() => {
    if (!current) return null;
    return previewFsrsIntervals(current.schedule, Date.now(), lang);
  }, [current, lang]);

  const handleRate = useCallback(
    (rating: FsrsRating) => {
      if (!current) return;
      const deckCard = state.db.cards.find(
        (c) => c.id === current.deckCardId && isInteractiveCard(c),
      );
      if (!deckCard || !isInteractiveCard(deckCard)) return;
      const nextSchedule = scheduleFsrsReview(current.schedule, rating, Date.now());
      const nextState = writeFsrsToWidgetState(
        deckCard.payload.state,
        current.item.id,
        nextSchedule,
        rating,
      );
      actions.updateWidgetState(deckCard.id, nextState);
      setFlipped(false);
      setReviewedInSession((n) => n + 1);
    },
    [actions, current, state.db.cards],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || genOpen || deckSheetOpen || hasHigherOverlay) return;
      const rootEl = rootRef.current;
      if (
        rootEl &&
        Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some(
          (el) => el !== rootEl && !rootEl.contains(el),
        )
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]')
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!current) return;
      if (e.key === ' ') {
        e.preventDefault();
        setFlipped((v) => !v);
      } else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        handleRate(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, current, flipped, genOpen, deckSheetOpen, hasHigherOverlay, handleRate]);

  if (!open) return null;

  const currentDeckLabel =
    deckFilter === 'all'
      ? t('全部卡组', 'All Decks')
      : (() => {
          const found = decks.find((d) => d.id === deckFilter);
          return found && isInteractiveCard(found) ? found.payload.title : t('卡组', 'Deck');
        })();

  const handleGenerate = async () => {
    const note = noteCards.find((n) => n.id === sourceCardId) ?? noteCards[0];
    if (!note) return;
    setGenBusy(true);
    setGenModelNotice(null);
    try {
      const res = await generateFlashcardsFromCard(note, state.db.prefs.ai ?? DEFAULT_AI_PREFS, {
        maxCards: 6,
      });
      setDrafts(res.cards.map((c) => ({ ...c, selected: true })));
      if (res.warning) {
        setGenModelNotice(
          t(`远程模型异常，已使用本地提炼（${res.warning}）`, `Local fallback (${res.warning})`),
        );
      } else if (!res.usedRemote) {
        setGenModelNotice(
          t('已使用本地规则提炼（配置远程模型可生成更深层问答）。', 'Generated via local extractor.'),
        );
      }
    } finally {
      setGenBusy(false);
    }
  };

  const handleSaveDrafts = () => {
    const picked = drafts.filter((d) => d.selected);
    if (picked.length === 0) return;
    const note = noteCards.find((n) => n.id === sourceCardId) ?? noteCards[0];
    const title = note ? `${cardLabel(note).slice(0, 20)} · 记忆卡` : t('AI 记忆卡组', 'AI Flashcards');
    const createdId = actions.createFlashcardDeckFromDrafts({
      title,
      cards: picked,
      libraryId: note?.libraryId,
      targetDeckCardId: targetDeckId === '__new__' ? null : targetDeckId,
      sourceCardId: note?.id,
      model: state.db.prefs.ai?.mode === 'local' ? 'local-flashcard' : state.db.prefs.ai?.model,
    });
    setDrafts([]);
    setGenOpen(false);
    if (createdId) setDeckFilter(createdId);
  };

  return (
    <div
      ref={rootRef}
      className="absolute inset-0 z-[65] flex animate-page-in flex-col bg-paper"
      data-flashcards-view="true"
      role="dialog"
      aria-modal="true"
      aria-label={t('间隔重复复习', 'Spaced Repetition')}
    >
      {/* 顶栏 */}
      <header className="relative z-20 shrink-0 border-b border-line-soft/80 bg-paper/92 backdrop-blur-xl">
        <div className="flex min-h-[52px] items-center gap-1.5 px-2 pb-1.5 pt-safe">
          <button
            type="button"
            onClick={handleClose}
            aria-label={t('返回', 'Back')}
            className="press -ml-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-xl text-ink-600 hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={() => setDeckSheetOpen(true)}
            className="press flex min-w-0 flex-1 items-center gap-1.5 rounded-xl px-2 py-1.5 text-left hover:bg-black/[0.04]"
          >
            <span className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink-950">
              {currentDeckLabel}
            </span>
            <Icon name="chevronDown" className="h-4 w-4 shrink-0 text-ink-400" />
          </button>

          <button
            type="button"
            onClick={() => {
              if (!sourceCardId && noteCards[0]) setSourceCardId(noteCards[0].id);
              setGenOpen(true);
            }}
            aria-label={t('AI 从笔记制卡', 'AI Generate Cards')}
            className="press inline-flex h-10 shrink-0 items-center gap-1 rounded-xl bg-ink-950 px-3 text-[12.5px] font-medium text-white"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5" />
            <span>{t('制卡', 'AI')}</span>
          </button>
        </div>
      </header>

      {/* 紧凑统计条：去外框，发丝线分隔 */}
      <div className="shrink-0 border-b border-line-soft px-4 py-2">
        <div className="flex items-center justify-between gap-2 font-mono text-[12px] tabular-nums">
          <div className="flex items-center gap-3.5 overflow-x-auto no-scrollbar">
            <span className={cn('shrink-0', dueCount > 0 ? 'font-semibold text-ink-950' : 'text-ink-400')}>
              {t(`待复习 ${dueCount}`, `${dueCount} due`)}
            </span>
            {newCount > 0 ? (
              <span className="shrink-0 text-ink-600">
                {t(`新 ${newCount}`, `${newCount} new`)}
              </span>
            ) : null}
            <span className="shrink-0 text-ink-400">
              {t(`已评 ${reviewedInSession}`, `${reviewedInSession} done`)}
            </span>
          </div>
          {practiceAll ? (
            <button
              type="button"
              onClick={() => {
                setPracticeAll(false);
                setFlipped(false);
              }}
              className="shrink-0 rounded-md bg-accent-50 px-2 py-0.5 font-sans text-[11px] font-medium text-accent-700"
            >
              {t('自由练习中', 'Practice All')}
            </button>
          ) : null}
        </div>
      </div>

      {/* 复习主舞台 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 py-3">
        {current ? (
          <div className="mx-auto flex w-full max-w-[680px] flex-1 flex-col gap-3">
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-500">
              <span className="truncate font-medium">
                {current.deckTitle}
                {current.isNew ? (
                  <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800">
                    {t('新卡', 'New')}
                  </span>
                ) : null}
              </span>
              {current.item.sourceCardId ? (
                <button
                  type="button"
                  onClick={() => actions.openEditor(current.item.sourceCardId!, 'full')}
                  className="press inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent-50/70 px-2.5 py-1 text-[11.5px] font-medium text-accent-700"
                >
                  <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
                  {t('原笔记', 'Source')}
                </button>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => setFlipped((v) => !v)}
              className={cn(
                'press flex min-h-[260px] flex-1 flex-col justify-between rounded-2xl border p-5 text-left transition-colors',
                flipped
                  ? 'border-line-strong bg-surface'
                  : 'border-line bg-surface',
              )}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span
                  className={cn(
                    'text-[11.5px] font-semibold',
                    flipped ? 'text-accent-700' : 'text-ink-400',
                  )}
                >
                  {flipped ? t('参考答案', 'Answer') : t('问题 / 线索', 'Prompt')}
                </span>
                <span className="text-[11.5px] text-ink-400">
                  {flipped ? t('轻点回正面', 'Tap to flip') : t('轻点翻面', 'Tap to reveal')}
                </span>
              </div>

              <div className="my-6 min-w-0 whitespace-pre-wrap break-words text-[17px] leading-relaxed text-ink-950 [overflow-wrap:anywhere]">
                {renderMathPlainText(
                  flipped ? current.item.back : current.item.front,
                  `mfsrs_${current.item.id}_${flipped ? 'b' : 'f'}`,
                )}
              </div>

              <div className="flex w-full items-center justify-between font-mono text-[11px] text-ink-400">
                <span>
                  {current.schedule
                    ? t(
                        `复习 ${current.schedule.reps} 次 · S ${current.schedule.stability.toFixed(1)}d`,
                        `Reps ${current.schedule.reps} · S ${current.schedule.stability.toFixed(1)}d`,
                      )
                    : t('首次学习', 'First review')}
                </span>
                <span>{t(`剩 ${dueQueue.length}`, `${dueQueue.length} left`)}</span>
              </div>
            </button>
          </div>
        ) : (
          <div className="grid flex-1 place-items-center">
            <EmptyState
              icon={<Icon name="check" className="h-6 w-6" />}
              title={
                allEntries.length === 0
                  ? t('还没有抽认卡', 'No flashcards yet')
                  : t('今日待复习已清空', 'All caught up!')
              }
              description={
                allEntries.length === 0
                  ? t('点击右上角「制卡」，把任意笔记转为 FSRS 记忆卡组。', 'Tap "AI" to turn any note into an FSRS deck.')
                  : t('记忆曲线会在遗忘临界点提醒你重温。也可以开启「自由练习」。', 'FSRS will schedule reviews right before you forget.')
              }
              action={
                allEntries.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPracticeAll(true);
                      setFlipped(false);
                    }}
                    className="press h-10 rounded-xl bg-accent-600 px-4 text-[13.5px] font-medium text-white"
                  >
                    {t('自由练习全部', 'Practice All')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (!sourceCardId && noteCards[0]) setSourceCardId(noteCards[0].id);
                      setGenOpen(true);
                    }}
                    className="press inline-flex h-10 items-center gap-1.5 rounded-xl bg-ink-950 px-4 text-[13.5px] font-medium text-white"
                  >
                    <Icon name="sparkles" className="h-4 w-4" />
                    {t('AI 从笔记制卡', 'AI Generate Cards')}
                  </button>
                )
              }
            />
          </div>
        )}
      </div>

      {/* 底部全宽 4 列 FSRS 评分栏（Safe Area 内） */}
      {current ? (
        <div className="shrink-0 border-t border-line-soft bg-paper/95 px-3.5 pb-safe pt-2.5 backdrop-blur-xl">
          <div className="mx-auto w-full max-w-[680px] pb-2">
            {flipped && intervals ? (
              <div className="grid grid-cols-4 gap-2">
                {RATING_META.map((m) => (
                  <button
                    key={m.rating}
                    type="button"
                    onClick={() => handleRate(m.rating)}
                    className={cn(
                      'press flex min-h-[56px] flex-col items-center justify-center rounded-2xl border px-1 transition-colors',
                      m.tone,
                    )}
                  >
                    <span className="text-[13.5px] font-semibold">
                      {lang === 'en' ? m.en : m.zh}
                    </span>
                    <span className="mt-0.5 font-mono text-[10.5px] opacity-80">
                      {intervals[m.rating].label}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setFlipped(true)}
                className="press h-12 w-full rounded-2xl bg-ink-950 text-[15px] font-medium text-white"
              >
                {t('显示答案', 'Show Answer')}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {/* 卡组选择与练习模式 Sheet */}
      <Sheet
        open={deckSheetOpen}
        onClose={() => setDeckSheetOpen(false)}
        title={t('选择复习卡组', 'Choose Deck')}
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-xl border border-line bg-paper px-3.5 py-3">
            <div>
              <p className="text-[14px] font-medium text-ink-900">{t('自由练习全部卡片', 'Practice All Cards')}</p>
              <p className="text-[12px] text-ink-400">
                {t('忽略到期时间，提前巩固已学卡片', 'Review even cards not yet due')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={practiceAll}
              onClick={() => {
                setPracticeAll((v) => !v);
                setFlipped(false);
              }}
              className={cn(
                'relative h-7 w-12 shrink-0 rounded-full transition-colors',
                practiceAll ? 'bg-accent-600' : 'bg-line-strong',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform',
                  practiceAll ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>

          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => {
                setDeckFilter('all');
                setFlipped(false);
                setDeckSheetOpen(false);
              }}
              className={cn(
                'press flex min-h-[48px] w-full items-center justify-between rounded-xl border px-3.5 text-left text-[14px]',
                deckFilter === 'all'
                  ? 'border-accent-400 bg-accent-50 font-semibold text-accent-700'
                  : 'border-line bg-surface text-ink-800',
              )}
            >
              <span>{t('全部卡组', 'All Decks')}</span>
              <span className="font-mono text-[12px] text-ink-400">{decks.length}</span>
            </button>
            {decks.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setDeckFilter(d.id);
                  setFlipped(false);
                  setDeckSheetOpen(false);
                }}
                className={cn(
                  'press flex min-h-[48px] w-full items-center justify-between rounded-xl border px-3.5 text-left text-[14px]',
                  deckFilter === d.id
                    ? 'border-accent-400 bg-accent-50 font-semibold text-accent-700'
                    : 'border-line bg-surface text-ink-800',
                )}
              >
                <span className="truncate">{isInteractiveCard(d) ? d.payload.title : ''}</span>
                {deckFilter === d.id ? <Icon name="check" className="h-4 w-4 shrink-0" /> : null}
              </button>
            ))}
          </div>
        </div>
      </Sheet>

      {/* AI 从笔记一键制卡 Sheet */}
      <Sheet
        open={genOpen}
        onClose={() => setGenOpen(false)}
        title={t('AI 从笔记制卡', 'AI Generate Flashcards')}
        subtitle={t('从任意笔记自动提炼主动回忆问答', 'Turn any note into spaced repetition cards')}
        footer={
          drafts.length > 0 ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setDrafts([])}
                className="press h-11 rounded-xl border border-line bg-surface px-4 text-[14px] font-medium text-ink-600"
              >
                {t('清空', 'Clear')}
              </button>
              <button
                type="button"
                disabled={!drafts.some((d) => d.selected)}
                onClick={handleSaveDrafts}
                className="press h-11 flex-1 rounded-xl bg-ink-950 text-[14px] font-medium text-white disabled:opacity-40"
              >
                {t(
                  `保存所选 (${drafts.filter((d) => d.selected).length})`,
                  `Save (${drafts.filter((d) => d.selected).length})`,
                )}
              </button>
            </div>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-ink-500">
              {t('来源笔记', 'Source Note')}
            </label>
            <select
              value={sourceCardId || noteCards[0]?.id || ''}
              onChange={(e) => setSourceCardId(e.target.value)}
              className="h-11 w-full rounded-xl border border-line bg-paper px-3 text-[14px] text-ink-900 outline-none"
            >
              {noteCards.map((n) => (
                <option key={n.id} value={n.id}>
                  {cardLabel(n)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[12px] font-medium text-ink-500">
              {t('保存目标', 'Target Deck')}
            </label>
            <select
              value={targetDeckId}
              onChange={(e) => setTargetDeckId(e.target.value)}
              className="h-11 w-full rounded-xl border border-line bg-paper px-3 text-[14px] text-ink-900 outline-none"
            >
              <option value="__new__">{t('＋ 新建独立卡组', '+ New Deck')}</option>
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {t('追加到：', 'Append to: ')}
                  {isInteractiveCard(d) ? d.payload.title : ''}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={genBusy || noteCards.length === 0}
            onClick={() => void handleGenerate()}
            className="press h-11 w-full rounded-xl bg-accent-600 text-[14px] font-medium text-white disabled:opacity-50"
          >
            {genBusy ? t('正在生成…', 'Generating…') : t('生成记忆卡草稿', 'Generate Drafts')}
          </button>

          {genModelNotice ? (
            <p className="text-[12px] text-ink-500">{genModelNotice}</p>
          ) : null}

          {drafts.length > 0 ? (
            <div className="space-y-2 pt-1">
              {drafts.map((d, idx) => (
                <label
                  key={d.id}
                  className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-paper p-3 text-[13px]"
                >
                  <input
                    type="checkbox"
                    checked={d.selected}
                    onChange={(e) =>
                      setDrafts((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, selected: e.target.checked } : x)),
                      )
                    }
                    className="mt-1 h-4 w-4 shrink-0 rounded accent-accent-600"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink-900">Q: {d.front}</p>
                    <p className="mt-1 text-ink-500">A: {d.back}</p>
                  </div>
                </label>
              ))}
            </div>
          ) : null}
        </div>
      </Sheet>
    </div>
  );
}
