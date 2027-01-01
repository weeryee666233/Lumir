/**
 * 可复用文档模板库弹窗（NoteTemplateModal · 移动端适配版）。
 *
 * 通过 `OPEN_NOTE_TEMPLATES_EVENT` 全局呼出（零 props 挂载）：
 * - <760px：全屏抽屉（含 safe-area 适配），列表与预览分步切换；
 * - >=760px：居中双栏弹窗；
 * - 支持「从此模板新建笔记」「插入到当前文档」「设为每日笔记默认模板」；
 * - 支持「新建 / 编辑 / 删除自定义模板」（可由某张卡片正文一键预填「存为模板」）。
 */

import { useEffect, useMemo, useState } from 'react';
import {
  EDITOR_INSERT_MARKDOWN_EVENT,
  OPEN_NOTE_TEMPLATES_EVENT,
  type EditorInsertMarkdownDetail,
  type OpenNoteTemplatesDetail,
} from '@/app/events';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  NOTE_TEMPLATE_CATEGORY_LABELS,
  deleteCustomNoteTemplate,
  getAllNoteTemplates,
  getDailyNoteTemplateId,
  renderTemplateMarkdown,
  setDailyNoteTemplateId,
  upsertCustomNoteTemplate,
  type NoteTemplate,
  type NoteTemplateCategory,
} from '@lumir/core/extensions/note-templates/noteTemplates';
import { selectCard } from '@lumir/core/domain/selectors';
import { cardLabel, isNoteCard } from '@lumir/core/domain/types';
import { useI18n } from '@/i18n';

const CATEGORIES: readonly ('all' | NoteTemplateCategory)[] = [
  'all',
  'daily',
  'work',
  'study',
  'writing',
  'custom',
];

export function NoteTemplateModal() {
  const { state, actions } = useApp();
  const { lang, t } = useI18n();

  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<OpenNoteTemplatesDetail>({});
  const [templates, setTemplates] = useState<NoteTemplate[]>(() => getAllNoteTemplates());
  const [dailyTplId, setDailyTplId] = useState<string>(() => getDailyNoteTemplateId());
  const [category, setCategory] = useState<'all' | NoteTemplateCategory>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>('tpl_daily');
  const [mobilePane, setMobilePane] = useState<'list' | 'preview'>('list');
  const [titleInput, setTitleInput] = useState('');

  // 自定义模板编辑态
  const [editing, setEditing] = useState(false);
  const [draftId, setDraftId] = useState<string | undefined>(undefined);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftIcon, setDraftIcon] = useState('📄');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftMarkdown, setDraftMarkdown] = useState('');

  useEffect(() => {
    const onOpen = (event: Event) => {
      const payload = (event as CustomEvent<OpenNoteTemplatesDetail>).detail ?? {};
      const all = getAllNoteTemplates();
      setTemplates(all);
      setDailyTplId(getDailyNoteTemplateId());
      setDetail(payload);
      setSearch('');
      setCategory('all');
      setTitleInput('');
      setSelectedId(all[0]?.id ?? 'tpl_daily');
      setMobilePane('list');

      if (payload.saveFromCardId) {
        const card = selectCard(state.db, payload.saveFromCardId);
        if (card && isNoteCard(card)) {
          setDraftId(undefined);
          setDraftTitle(cardLabel(card).slice(0, 32));
          setDraftIcon(card.icon || '📄');
          setDraftDesc('');
          setDraftMarkdown(card.payload.md || card.payload.text || '');
          setEditing(true);
        } else {
          setEditing(false);
        }
      } else {
        setEditing(false);
      }
      setOpen(true);
    };
    window.addEventListener(OPEN_NOTE_TEMPLATES_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_NOTE_TEMPLATES_EVENT, onOpen);
  }, [state.db]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (category !== 'all' && tpl.category !== category) return false;
      if (!q) return true;
      return (
        tpl.title.toLowerCase().includes(q) ||
        (tpl.titleEn ?? '').toLowerCase().includes(q) ||
        tpl.description.toLowerCase().includes(q) ||
        (tpl.descriptionEn ?? '').toLowerCase().includes(q) ||
        tpl.markdown.toLowerCase().includes(q)
      );
    });
  }, [templates, category, search]);

  const selected = useMemo(
    () => filtered.find((tpl) => tpl.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );

  const previewMarkdown = useMemo(() => {
    if (!selected) return '';
    return renderTemplateMarkdown(selected.markdown, {
      title: titleInput.trim() || (lang === 'en' ? 'Untitled Note' : '未命名笔记'),
      lang,
    });
  }, [selected, titleInput, lang]);

  if (!open) return null;

  const canInsert = detail.mode === 'insert' && Boolean(detail.targetCardId);
  const saveSourceCard =
    detail.saveFromCardId || detail.targetCardId
      ? selectCard(state.db, detail.saveFromCardId || detail.targetCardId)
      : undefined;
  const canPrefillFromCard = Boolean(saveSourceCard && isNoteCard(saveSourceCard));

  const openNewDraft = () => {
    setDraftId(undefined);
    setDraftTitle('');
    setDraftIcon('📄');
    setDraftDesc('');
    setDraftMarkdown(
      lang === 'en'
        ? '# {{title}}\n\n> Date: {{date}}\n\n## Key Points\n- '
        : '# {{title}}\n\n> 日期：{{date}}\n\n## 要点\n- ',
    );
    setEditing(true);
  };

  const openSaveFromCurrentCard = () => {
    if (!saveSourceCard || !isNoteCard(saveSourceCard)) return;
    setDraftId(undefined);
    setDraftTitle(cardLabel(saveSourceCard).slice(0, 32));
    setDraftIcon(saveSourceCard.icon || '📄');
    setDraftDesc('');
    setDraftMarkdown(saveSourceCard.payload.md || saveSourceCard.payload.text || '');
    setEditing(true);
  };

  const handleCreateFromTemplate = () => {
    if (!selected) return;
    actions.createCardFromTemplate({
      markdown: previewMarkdown,
      icon: selected.icon,
      libraryId: detail.libraryId,
      folderId: detail.folderId ?? null,
      properties: selected.defaultProperties,
      openEditor: true,
    });
    setOpen(false);
  };

  const handleInsertIntoCurrent = () => {
    if (!selected || !detail.targetCardId) return;
    window.dispatchEvent(
      new CustomEvent<EditorInsertMarkdownDetail>(EDITOR_INSERT_MARKDOWN_EVENT, {
        detail: {
          cardId: detail.targetCardId,
          markdown: previewMarkdown,
          position: 'cursor',
        },
      }),
    );
    actions.issueToast(t('已插入模板内容', 'Template inserted'), true);
    setOpen(false);
  };

  const handleSetDailyDefault = (id: string) => {
    setDailyNoteTemplateId(id);
    setDailyTplId(id);
    actions.issueToast(t('已设为每日笔记默认模板', 'Set as default Daily Note template'), false);
  };

  const handleSaveCustom = () => {
    if (!draftTitle.trim() || !draftMarkdown.trim()) return;
    const savedList = upsertCustomNoteTemplate({
      id: draftId,
      title: draftTitle,
      icon: draftIcon,
      description: draftDesc,
      markdown: draftMarkdown,
    });
    const refreshed = getAllNoteTemplates();
    setTemplates(refreshed);
    const nextId = draftId || savedList[0]?.id || refreshed[0]?.id || 'tpl_daily';
    setSelectedId(nextId);
    setEditing(false);
    setMobilePane('preview');
    actions.issueToast(t('模板已保存到本机', 'Template saved'), false);
  };

  const handleDeleteCustom = (id: string) => {
    deleteCustomNoteTemplate(id);
    const refreshed = getAllNoteTemplates();
    setTemplates(refreshed);
    setDailyTplId(getDailyNoteTemplateId());
    if (selectedId === id) {
      setSelectedId(refreshed[0]?.id ?? 'tpl_daily');
      setMobilePane('list');
    }
    actions.issueToast(t('已删除自定义模板', 'Custom template deleted'), false);
  };

  const handleEditCustom = (tpl: NoteTemplate) => {
    setDraftId(tpl.id);
    setDraftTitle(tpl.title);
    setDraftIcon(tpl.icon);
    setDraftDesc(tpl.description);
    setDraftMarkdown(tpl.markdown);
    setEditing(true);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('笔记模板库', 'Note Templates')}
      className="fixed inset-0 z-[85] flex flex-col bg-surface min-[760px]:items-center min-[760px]:justify-center min-[760px]:bg-black/40 min-[760px]:p-4 min-[760px]:backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="flex h-full w-full flex-col overflow-hidden bg-surface min-[760px]:h-[min(84vh,680px)] min-[760px]:w-[min(94vw,960px)] min-[760px]:rounded-2xl min-[760px]:border min-[760px]:border-line min-[760px]:shadow-dialog"
        style={{
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          paddingRight: 'env(safe-area-inset-right, 0px)',
        }}
      >
        {/* 顶栏 */}
        <header className="pt-safe flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-3 pb-2 min-[760px]:px-4 min-[760px]:py-3">
          <div className="flex min-w-0 items-center gap-1.5">
            {!editing && mobilePane === 'preview' ? (
              <button
                type="button"
                onClick={() => setMobilePane('list')}
                aria-label={t('返回模板列表', 'Back to list')}
                className="grid min-h-[44px] min-w-[44px] place-items-center rounded-xl text-ink-600 active:bg-paper-deep min-[760px]:hidden"
              >
                <Icon name="chevronLeft" className="h-5 w-5" />
              </button>
            ) : (
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-50 text-accent-600">
                <Icon name="layers" className="h-4 w-4" />
              </div>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-semibold text-ink-950">
                {editing
                  ? draftId
                    ? t('编辑自定义模板', 'Edit Template')
                    : t('新建自定义模板', 'New Template')
                  : t('文档模板库', 'Note Templates')}
              </h2>
              <p className="hidden truncate text-[11.5px] text-ink-400 min-[760px]:block">
                {t(
                  '支持 {{date}} / {{time}} / {{weekday}} / {{title}} 动态变量',
                  'Supports {{date}}, {{time}}, {{weekday}}, {{title}} variables',
                )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {editing ? (
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-line bg-paper px-3 text-[13px] font-medium text-ink-800 active:bg-paper-deep min-[760px]:min-h-[36px]"
              >
                <Icon name="chevronLeft" className="h-4 w-4" />
                <span>{t('列表', 'List')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={openNewDraft}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-line bg-paper px-3 text-[13px] font-medium text-ink-800 active:bg-paper-deep hover:border-accent-400 hover:text-accent-700 min-[760px]:min-h-[36px]"
              >
                <Icon name="plus" className="h-4 w-4" />
                <span>{t('新建', 'New')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('关闭', 'Close')}
              className="grid min-h-[44px] min-w-[44px] place-items-center rounded-xl text-ink-500 active:bg-paper-deep hover:bg-black/[0.05] hover:text-ink-900 min-[760px]:min-h-[36px] min-[760px]:min-w-[36px]"
            >
              <Icon name="close" className="h-5 w-5" />
            </button>
          </div>
        </header>

        {editing ? (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={draftIcon}
                  onChange={(e) => setDraftIcon(e.target.value)}
                  aria-label={t('图标', 'Icon')}
                  className="min-h-[44px] w-14 shrink-0 rounded-xl border border-line bg-paper text-center text-[18px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                />
                <input
                  type="text"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder={t('模板名称（如 1v1 沟通记录 / 项目复盘）', 'Template name')}
                  className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-line bg-paper px-3 text-[14px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                />
              </div>
              <input
                type="text"
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                placeholder={t('简短说明（可选）', 'Short description (optional)')}
                className="min-h-[44px] w-full rounded-xl border border-line bg-paper px-3 text-[13.5px] text-ink-800 outline-none focus:border-accent-500 focus:bg-surface"
              />
              <textarea
                value={draftMarkdown}
                onChange={(e) => setDraftMarkdown(e.target.value)}
                placeholder={t(
                  '输入 Markdown 模板正文，可用 {{date}} / {{time}} / {{weekday}} / {{title}} 变量…',
                  'Markdown body with {{date}}, {{time}}, {{weekday}}, {{title}} variables…',
                )}
                className="min-h-[240px] flex-1 resize-none rounded-xl border border-line bg-paper/70 p-3.5 font-mono text-[13px] leading-relaxed text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
              />
              <p className="text-[11.5px] text-ink-400">
                {t(
                  '变量提示：{{date}} 日期、{{time}} 时间、{{weekday}} 星期、{{title}} 标题。',
                  'Variables: {{date}}, {{time}}, {{weekday}}, {{title}}.',
                )}
              </p>
            </div>
            <footer className="pb-safe flex shrink-0 items-center justify-end gap-2 border-t border-line-soft bg-surface px-4 pt-3 min-[760px]:pb-3">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="min-h-[44px] rounded-xl px-4 text-[14px] font-medium text-ink-600 active:bg-paper-deep hover:bg-paper-deep"
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={!draftTitle.trim() || !draftMarkdown.trim()}
                onClick={handleSaveCustom}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-ink-950 px-5 text-[14px] font-medium text-white active:opacity-90 hover:bg-ink-800 disabled:opacity-40"
              >
                <Icon name="check" className="h-4 w-4" />
                <span>{t('保存模板', 'Save Template')}</span>
              </button>
            </footer>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col min-[760px]:flex-row">
            {/* 左栏 / 移动端列表视图 */}
            <div
              className={cn(
                'min-h-0 w-full flex-1 flex-col bg-paper/45 min-[760px]:flex min-[760px]:w-[310px] min-[760px]:flex-none min-[760px]:border-r min-[760px]:border-line-soft',
                mobilePane === 'list' ? 'flex' : 'hidden min-[760px]:flex',
              )}
            >
              <div className="space-y-2 border-b border-line-soft px-3 py-2.5">
                <div className="relative">
                  <Icon
                    name="search"
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('搜索模板…', 'Search templates…')}
                    className="min-h-[44px] w-full rounded-xl border border-line bg-surface pl-9 pr-3 text-[14px] text-ink-900 outline-none focus:border-accent-500 min-[760px]:min-h-[38px] min-[760px]:text-[13px]"
                  />
                </div>
                <div className="flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5 [-webkit-overflow-scrolling:touch]">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className={cn(
                        'min-h-[44px] shrink-0 whitespace-nowrap rounded-xl px-3 text-[13px] font-medium transition-colors min-[760px]:min-h-[32px] min-[760px]:rounded-lg min-[760px]:px-2.5 min-[760px]:text-[12px]',
                        category === cat
                          ? 'bg-accent-50 text-accent-700 ring-1 ring-inset ring-accent-200'
                          : 'bg-surface text-ink-600 active:bg-paper-deep hover:bg-paper-deep hover:text-ink-900',
                      )}
                    >
                      {cat === 'all'
                        ? t('全部', 'All')
                        : lang === 'en'
                          ? NOTE_TEMPLATE_CATEGORY_LABELS[cat].en
                          : NOTE_TEMPLATE_CATEGORY_LABELS[cat].zh}
                    </button>
                  ))}
                </div>
                {canPrefillFromCard && !detail.saveFromCardId ? (
                  <button
                    type="button"
                    onClick={openSaveFromCurrentCard}
                    className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-accent-300 bg-accent-50/60 px-3 text-[13px] font-medium text-accent-700 active:bg-accent-100"
                  >
                    <Icon name="plus" className="h-4 w-4" />
                    <span>{t('将当前文档存为自定义模板', 'Save Current Note as Template')}</span>
                  </button>
                ) : null}
              </div>

              <div className="pb-safe min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3 min-[760px]:pb-3">
                {filtered.length === 0 ? (
                  <p className="py-12 text-center text-[13.5px] text-ink-400">
                    {t('没有匹配的模板', 'No matching templates')}
                  </p>
                ) : (
                  filtered.map((tpl) => {
                    const active = selected?.id === tpl.id;
                    const isDailyDefault = tpl.id === dailyTplId;
                    return (
                      <div
                        key={tpl.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setSelectedId(tpl.id);
                          setMobilePane('preview');
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedId(tpl.id);
                            setMobilePane('preview');
                          }
                        }}
                        className={cn(
                          'flex min-h-[56px] cursor-pointer items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 transition-colors active:bg-paper-deep',
                          active
                            ? 'border-accent-400 bg-surface shadow-hairline'
                            : 'border-line-soft bg-surface hover:border-line',
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="shrink-0 text-[16px]">{tpl.icon}</span>
                            <span className="truncate text-[14px] font-medium text-ink-900">
                              {lang === 'en' ? tpl.titleEn || tpl.title : tpl.title}
                            </span>
                            {isDailyDefault ? (
                              <span className="shrink-0 rounded-md bg-jade-50 px-1.5 py-0.5 text-[11px] font-medium text-jade-700">
                                {t('默认日记', 'Daily')}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 line-clamp-1 pl-6 text-[12px] text-ink-400">
                            {lang === 'en' ? tpl.descriptionEn || tpl.description : tpl.description}
                          </p>
                        </div>

                        {!tpl.isBuiltin ? (
                          <div className="flex shrink-0 items-center">
                            <button
                              type="button"
                              aria-label={t('编辑模板', 'Edit template')}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleEditCustom(tpl);
                              }}
                              className="grid min-h-[44px] min-w-[44px] place-items-center rounded-xl text-ink-500 active:bg-paper-deep hover:bg-paper-deep hover:text-ink-900 min-[760px]:min-h-[34px] min-[760px]:min-w-[34px]"
                            >
                              <Icon name="edit" className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label={t('删除模板', 'Delete template')}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteCustom(tpl.id);
                              }}
                              className="grid min-h-[44px] min-w-[44px] place-items-center rounded-xl text-ink-500 active:bg-rose-50 hover:bg-rose-50 hover:text-rose-600 min-[760px]:min-h-[34px] min-[760px]:min-w-[34px]"
                            >
                              <Icon name="trash" className="h-4 w-4" />
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* 右栏 / 移动端预览视图 */}
            <div
              className={cn(
                'min-h-0 min-w-0 flex-1 flex-col bg-surface',
                mobilePane === 'preview' ? 'flex' : 'hidden min-[760px]:flex',
              )}
            >
              {selected ? (
                <>
                  <div className="flex shrink-0 flex-col gap-2 border-b border-line-soft px-4 py-3 min-[760px]:flex-row min-[760px]:items-center min-[760px]:justify-between">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="text-[18px]">{selected.icon}</span>
                      <span className="truncate text-[14px] font-semibold text-ink-950 min-[760px]:hidden">
                        {lang === 'en' ? selected.titleEn || selected.title : selected.title}
                      </span>
                      <input
                        type="text"
                        value={titleInput}
                        onChange={(e) => setTitleInput(e.target.value)}
                        placeholder={t('替换 {{title}} 标题变量（可选）', 'Optional {{title}} value')}
                        className="hidden min-h-[38px] w-60 rounded-xl border border-line bg-paper px-3 text-[13px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface min-[760px]:block"
                      />
                    </div>
                    <input
                      type="text"
                      value={titleInput}
                      onChange={(e) => setTitleInput(e.target.value)}
                      placeholder={t('替换 {{title}} 标题变量（可选）', 'Optional {{title}} value')}
                      className="min-h-[44px] w-full rounded-xl border border-line bg-paper px-3 text-[14px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface min-[760px]:hidden"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleSetDailyDefault(selected.id)}
                        disabled={selected.id === dailyTplId}
                        className="min-h-[44px] rounded-xl px-3 text-[13px] font-medium text-ink-600 active:bg-paper-deep hover:bg-paper-deep hover:text-ink-900 disabled:text-jade-700 disabled:opacity-95 min-[760px]:min-h-[36px] min-[760px]:text-[12px]"
                      >
                        {selected.id === dailyTplId
                          ? t('✓ 当前每日笔记默认模板', '✓ Default Daily Note Template')
                          : t('设为每日笔记默认', 'Set as Daily Default')}
                      </button>
                      {!selected.isBuiltin ? (
                        <button
                          type="button"
                          onClick={() => handleEditCustom(selected)}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-line px-3 text-[13px] text-ink-700 active:bg-paper-deep min-[760px]:hidden"
                        >
                          <Icon name="edit" className="h-4 w-4" />
                          <span>{t('编辑', 'Edit')}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-auto bg-paper/35 p-4">
                    <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-4 font-mono text-[13px] leading-relaxed text-ink-800">
                      {previewMarkdown}
                    </pre>
                  </div>

                  <footer className="pb-safe flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line-soft bg-surface px-4 pt-3 min-[760px]:pb-3">
                    {canInsert ? (
                      <button
                        type="button"
                        onClick={handleInsertIntoCurrent}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-line bg-surface px-4 text-[14px] font-medium text-ink-900 active:bg-paper-deep hover:border-accent-400 hover:text-accent-700 min-[760px]:flex-none"
                      >
                        <Icon name="plus" className="h-4 w-4" />
                        <span>{t('插入当前文档', 'Insert Here')}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={handleCreateFromTemplate}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink-950 px-5 text-[14px] font-medium text-white active:opacity-90 hover:bg-ink-800 min-[760px]:flex-none"
                    >
                      <Icon name="sparkles" className="h-4 w-4" />
                      <span>{t('从此模板新建', 'Create Note')}</span>
                    </button>
                  </footer>
                </>
              ) : (
                <div className="grid flex-1 place-items-center p-8 text-[13.5px] text-ink-400">
                  {t('请选择一个模板查看预览', 'Select a template to preview')}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
