/** 起始页优先展示随手记和今天的笔记。最近访问只列出真实打开过、未在下方出现的内容。 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApp, useCaptureDraft } from '@/app/store';
import { CardView } from '@/components/cards/CardView';
import { Icon } from '@/components/Icon';
import { LibraryDestPicker } from '@/components/LibraryDestPicker';
import { renderMathPlainText } from '@/components/MathFormula';
import { ViewIcon } from '@/components/views/ViewIcon';
import {
  selectCard,
  selectDayActivity,
  selectLibrary,
  selectView,
} from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID, cardLabel } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';
import { formatReadableDate, todayKey } from '@lumir/core/lib/date';
import { MOD_ENTER } from '@lumir/core/lib/platform';

export function StartView() {
  const { state, actions, view } = useApp();
  const { lang, t, relativeTime } = useI18n();
  const { captureText, setCaptureText } = useCaptureDraft();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [destLibId, setDestLibId] = useState<string>(() =>
    state.db.prefs.captureTarget === 'vault' && view.currentVaultId !== UNCATEGORIZED_LIB_ID
      ? view.currentVaultId
      : UNCATEGORIZED_LIB_ID,
  );
  const [savedFlash, setSavedFlash] = useState(0);

  const today = todayKey();
  const readableToday = formatReadableDate(today, today, lang);
  const todayEntries = useMemo(() => selectDayActivity(state.db, today), [state.db, today]);

  const recent = useMemo(() => {
    const shown = new Set(todayEntries.map(entry => 'doc:' + entry.card.id));
    return state.ui.recentItems.filter(item => {
      const key = item.kind + ':' + item.id;
      if (shown.has(key)) return false;
      shown.add(key);
      if (item.kind === 'view') return Boolean(selectView(state.db, item.id));
      const card = selectCard(state.db, item.id);
      return card && card.triageStatus !== 'trashed';
    }).slice(0, 4);
  }, [state.db, state.ui.recentItems, todayEntries]);

  useEffect(() => {
    if (!savedFlash) return;
    const id = window.setTimeout(() => setSavedFlash(0), 1600);
    return () => window.clearTimeout(id);
  }, [savedFlash]);

  const effectiveDestId =
    destLibId === UNCATEGORIZED_LIB_ID || selectLibrary(state.db, destLibId)
      ? destLibId
      : UNCATEGORIZED_LIB_ID;

  const handleSubmit = () => {
    if (!captureText.trim()) return;
    actions.sendCapture({ libraryId: effectiveDestId, folderId: null });
    setSavedFlash((n) => n + 1);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleExpandToDoc = () => {
    actions.openComposer({ libraryId: effectiveDestId, folderId: null });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.preventDefault();
      handleSubmit();
    }
  };

  const canSend = captureText.trim().length > 0;

  return (
    <section
      aria-label={t('起始页', 'Start')}
      data-start-view="true"
      className="@container min-h-0 flex-1 overflow-y-auto bg-paper px-5"
    >
      <div className="mx-auto w-full max-w-[720px] space-y-10 pb-14 pt-[clamp(32px,7vh,84px)]">
        <div>
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink-950">
              {t('随手记', 'Quick note')}
            </h1>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => actions.openDailyNote()}
                title={`${t('打开或新建今日日记', 'Open today’s daily note')} (Alt+D)`}
                className="press inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-ink-500 transition-colors hover:bg-paper-deep hover:text-ink-900"
              >
                <Icon name="calendar" className="h-3.5 w-3.5" />
                <span>{t('今日日记', 'Daily Note')}</span>
              </button>
              <time dateTime={today} className="font-mono text-[12px] tabular-nums text-ink-400">{readableToday}</time>
            </div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-4 transition-colors focus-within:border-ink-300 @[520px]:px-5 @[520px]:pt-5">
            <textarea
              ref={textareaRef}
              rows={3}
              value={captureText}
              onChange={event => setCaptureText(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t('记下想法、摘录或待办…', 'Jot down a thought, quote or task…')}
              aria-label={t('快速记录', 'Quick capture')}
              className="paper-write block w-full resize-none bg-transparent text-[16px] leading-7 text-ink-950 outline-none placeholder:text-ink-400"
            />
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft/80 pt-3">
              <LibraryDestPicker
                db={state.db}
                libraries={view.userLibraries}
                value={effectiveDestId}
                onChange={setDestLibId}
                variant="chip"
              />
              <div className="ml-auto flex items-center gap-2">
                <span role="status" className="text-[12px] text-jade-700">
                  {savedFlash ? t('已存入', 'Saved') : null}
                </span>
                <button
                  type="button"
                  onClick={handleExpandToDoc}
                  title={t('在完整编辑器中继续写', 'Continue in the editor')}
                  aria-label={t('展开写长文', 'Expand note')}
                  className="press inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-ink-500 hover:bg-paper-deep hover:text-ink-900"
                >
                  <Icon name="expand" className="h-3.5 w-3.5" />
                  <span className="hidden @[420px]:inline">{t('展开写长文', 'Expand')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={!canSend}
                  title={MOD_ENTER}
                  className="press inline-flex h-8 items-center gap-2 rounded-lg bg-ink-950 px-3.5 text-[13px] font-medium text-surface transition-opacity hover:opacity-85 disabled:opacity-45"
                >
                  {t('记下', 'Save')}
                  <span className="hidden text-[11px] opacity-80 @[520px]:inline">{MOD_ENTER}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {recent.length > 0 ? (
          <section aria-label={t('最近访问', 'Recent')}>
            <h2 className="mb-2 text-[13px] font-medium text-ink-500">{t('最近访问', 'Recent')}</h2>
            {recent.map(item => {
              const space = item.kind === 'view' ? selectView(state.db, item.id) : null;
              const card = item.kind === 'doc' ? selectCard(state.db, item.id) : null;
              if (!space && !card) return null;
              return (
                <button
                  key={item.kind + item.id}
                  type="button"
                  onClick={event => {
                    if (space) actions.openView(space.id);
                    else if (card) actions.openEditor(card.id, event.altKey ? 'peek' : 'full');
                  }}
                  className="flex h-10 w-full items-center gap-2.5 rounded-md px-1.5 text-left text-[14px] text-ink-800 hover:bg-paper-deep"
                >
                  {space ? <ViewIcon viewType={space.viewType} className="h-4 w-4 shrink-0 text-ink-400" /> :
                    <Icon name="file" className="h-4 w-4 shrink-0 text-ink-400" />}
                  <span className="min-w-0 flex-1 truncate">
                    {card ? renderMathPlainText(cardLabel(card), 'recent_' + card.id) : space?.title}
                  </span>
                  <span className="shrink-0 text-[12px] text-ink-400">{relativeTime(item.visitedAt)}</span>
                </button>
              );
            })}
          </section>
        ) : null}

        <section aria-label={t('今日记录', 'Today')}>
          <div className="mb-1 flex items-center justify-between border-b border-line pb-3">
            <h2 className="text-[15px] font-semibold text-ink-900">{t('今日记录', 'Today’s notes')}</h2>
            <button
              type="button"
              onClick={actions.openAllStream}
              className="press inline-flex items-center gap-1 text-[12px] text-ink-500 hover:text-ink-900"
            >
              {t('全部笔记', 'All notes')}
              <Icon name="arrowUpRight" className="h-3.5 w-3.5" />
            </button>
          </div>
          {todayEntries.length ? (
            <div className="divide-y divide-line-soft">
              {todayEntries.map((entry, idx) => (
                <CardView
                  key={entry.card.id}
                  card={entry.card}
                  variant="stream"
                  contextLibraryId={null}
                  dateMode="time"
                  index={idx}
                  className="!rounded-md !border-0 !bg-transparent !py-4 !shadow-none hover:!bg-paper-deep/60"
                />
              ))}
            </div>
          ) : (
            <p className="py-6 text-[13px] text-ink-400">{t('今天还没有记录', 'No notes yet today')}</p>
          )}
        </section>
      </div>
    </section>
  );
}
