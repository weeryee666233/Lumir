/**
 * 可复用文档模板库弹窗（NoteTemplateModal）。
 *
 * 通过 `OPEN_NOTE_TEMPLATES_EVENT` 全局呼出：
 * - 浏览与筛选内置 + 自定义模板，实时渲染 `{{date}}` / `{{weekday}}` / `{{title}}` 预览；
 * - 支持「从此模板新建笔记」、「插入到当前文档」、「设为每日笔记默认模板」；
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
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
    actions.issueToast(t('已设为每日笔记默认模板', 'Set as default Daily Note template'), true);
  };

  const handleSaveCustom = () => {
    if (!draftTitle.trim() || !draftMarkdown.trim()) return;
    upsertCustomNoteTemplate({
      id: draftId,
      title: draftTitle,
      icon: draftIcon,
      description: draftDesc,
      markdown: draftMarkdown,
    });
    const refreshed = getAllNoteTemplates();
    setTemplates(refreshed);
    setSelectedId(refreshed[0]?.id ?? 'tpl_daily');
    setEditing(false);
    actions.issueToast(t('模板已保存到本机', 'Template saved'), true);
  };

  const handleDeleteCustom = (id: string) => {
    deleteCustomNoteTemplate(id);
    const refreshed = getAllNoteTemplates();
    setTemplates(refreshed);
    setDailyTplId(getDailyNoteTemplateId());
    if (selectedId === id) setSelectedId(refreshed[0]?.id ?? 'tpl_daily');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('笔记模板库', 'Note Templates')}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="flex h-[min(84vh,660px)] w-[min(92vw,960px)] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-popover">
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-line-soft px-4 py-3">
          <div className="flex items-center gap-2">
            <Icon name="layers" className="h-4 w-4 text-accent-600" />
            <h2 className="text-[14px] font-semibold text-ink-950">
              {t('文档模板库', 'Note Templates')}
            </h2>
            <span className="hidden text-[11.5px] text-ink-400 sm:inline">
              {t('支持 {{date}} / {{time}} / {{weekday}} / {{title}} 变量', 'Supports {{date}}, {{time}}, {{weekday}}, {{title}}')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDraftId(undefined);
                setDraftTitle('');
                setDraftIcon('📄');
                setDraftDesc('');
                setDraftMarkdown('# {{title}}\n\n> 日期：{{date}}\n\n## 要点\n- ');
                setEditing((v) => !v);
              }}
              className="press inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-paper px-2.5 text-[12px] font-medium text-ink-800 hover:border-accent-400 hover:text-accent-700"
            >
              <Icon name="plus" className="h-3.5 w-3.5" />
              <span>{editing ? t('返回模板列表', 'Back to List') : t('新建模板', 'New Template')}</span>
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('关闭', 'Close')}
              className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-black/[0.05] hover:text-ink-900"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </div>
        </div>

        {editing ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-5">
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={draftIcon}
                onChange={(e) => setDraftIcon(e.target.value)}
                aria-label={t('图标', 'Icon')}
                className="h-9 w-12 rounded-lg border border-line bg-paper text-center text-[16px] outline-none focus:border-accent-500"
              />
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder={t('模板名称（如 1v1 沟通记录 / 项目复盘）', 'Template name')}
                className="h-9 min-w-[200px] flex-1 rounded-lg border border-line bg-paper px-3 text-[13px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
              />
            </div>
            <input
              type="text"
              value={draftDesc}
              onChange={(e) => setDraftDesc(e.target.value)}
              placeholder={t('简短说明（可选）', 'Short description (optional)')}
              className="h-8 rounded-lg border border-line bg-paper px-3 text-[12.5px] text-ink-800 outline-none focus:border-accent-500 focus:bg-surface"
            />
            <textarea
              value={draftMarkdown}
              onChange={(e) => setDraftMarkdown(e.target.value)}
              placeholder={t('输入 Markdown 模板正文，可用 {{date}} / {{weekday}} / {{title}} 变量…', 'Markdown body with {{date}}, {{weekday}}, {{title}} variables…')}
              className="min-h-[260px] flex-1 resize-none rounded-xl border border-line bg-paper/70 p-3.5 font-mono text-[12.5px] leading-relaxed text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="press h-8 rounded-lg px-3 text-[12.5px] text-ink-600 hover:bg-paper-deep"
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={!draftTitle.trim() || !draftMarkdown.trim()}
                onClick={handleSaveCustom}
                className="press h-8 rounded-lg bg-ink-950 px-4 text-[12.5px] font-medium text-white hover:bg-ink-800 disabled:opacity-40"
              >
                {t('保存模板', 'Save Template')}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            {/* 左栏分类 + 模板列表 */}
            <div className="flex w-full shrink-0 flex-col border-b border-line-soft bg-paper/50 sm:w-[290px] sm:border-b-0 sm:border-r">
              <div className="space-y-2 border-b border-line-soft p-2.5">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('搜索模板…', 'Search templates…')}
                  className="h-8 w-full rounded-lg border border-line bg-surface px-2.5 text-[12px] text-ink-900 outline-none focus:border-accent-500"
                />
                <div className="flex flex-wrap gap-1 pb-0.5">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className={cn(
                        'shrink-0 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                        category === cat
                          ? 'bg-accent-50 text-accent-700'
                          : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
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
              </div>

              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                {filtered.length === 0 ? (
                  <p className="py-10 text-center text-[12px] text-ink-400">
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
                        onClick={() => setSelectedId(tpl.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedId(tpl.id);
                          }
                        }}
                        className={cn(
                          'group cursor-pointer rounded-xl border px-3 py-2.5 transition-colors',
                          active
                            ? 'border-accent-400 bg-surface shadow-xs'
                            : 'border-transparent hover:border-line hover:bg-surface/75',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-ink-900">
                            <span className="shrink-0">{tpl.icon}</span>
                            <span className="truncate">
                              {lang === 'en' ? tpl.titleEn || tpl.title : tpl.title}
                            </span>
                          </span>
                          {isDailyDefault ? (
                            <span className="shrink-0 rounded bg-jade-50 px-1.5 py-0.5 text-[10px] font-medium text-jade-700">
                              {t('默认日记', 'Daily')}
                            </span>
                          ) : !tpl.isBuiltin ? (
                            <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                              <button
                                type="button"
                                aria-label={t('编辑模板', 'Edit template')}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDraftId(tpl.id);
                                  setDraftTitle(tpl.title);
                                  setDraftIcon(tpl.icon);
                                  setDraftDesc(tpl.description);
                                  setDraftMarkdown(tpl.markdown);
                                  setEditing(true);
                                }}
                                className="grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-paper-deep hover:text-ink-900"
                              >
                                <Icon name="edit" className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={t('删除模板', 'Delete template')}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteCustom(tpl.id);
                                }}
                                className="grid h-5 w-5 place-items-center rounded text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                              >
                                <Icon name="trash" className="h-3 w-3" />
                              </button>
                            </div>
                          ) : null}
                        </div>
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-ink-400">
                          {lang === 'en' ? tpl.descriptionEn || tpl.description : tpl.description}
                        </p>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* 右栏实时预览与操作 */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {selected ? (
                <>
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5">
                    <input
                      type="text"
                      value={titleInput}
                      onChange={(e) => setTitleInput(e.target.value)}
                      placeholder={t('替换 {{title}} 标题变量（可选）', 'Optional {{title}} value')}
                      className="h-7 w-52 rounded-lg border border-line bg-paper px-2.5 text-[12px] text-ink-900 outline-none focus:border-accent-500 focus:bg-surface"
                    />
                    <button
                      type="button"
                      onClick={() => handleSetDailyDefault(selected.id)}
                      disabled={selected.id === dailyTplId}
                      className="press rounded-md px-2 py-1 text-[11.5px] font-medium text-ink-500 hover:bg-paper-deep hover:text-ink-900 disabled:text-jade-700 disabled:opacity-90"
                    >
                      {selected.id === dailyTplId
                        ? t('✓ 当前每日笔记默认模板', '✓ Default Daily Note Template')
                        : t('设为每日笔记默认', 'Set as Daily Default')}
                    </button>
                  </div>

                  <div className="min-h-0 flex-1 overflow-auto bg-paper/35 p-4">
                    <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-4 font-mono text-[12.5px] leading-relaxed text-ink-800">
                      {previewMarkdown}
                    </pre>
                  </div>

                  <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line-soft px-4 py-3">
                    {canInsert ? (
                      <button
                        type="button"
                        onClick={handleInsertIntoCurrent}
                        className="press inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[12.5px] font-medium text-ink-900 hover:border-accent-400 hover:text-accent-700"
                      >
                        <Icon name="plus" className="h-3.5 w-3.5" />
                        <span>{t('插入到当前文档', 'Insert into Current Note')}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={handleCreateFromTemplate}
                      className="press inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink-950 px-4 text-[12.5px] font-medium text-white hover:bg-ink-800"
                    >
                      <Icon name="sparkles" className="h-3.5 w-3.5" />
                      <span>{t('从此模板新建笔记', 'Create Note from Template')}</span>
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
