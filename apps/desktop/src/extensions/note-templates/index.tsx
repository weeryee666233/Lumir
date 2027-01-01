import { lazy } from 'react';
import { OPEN_NOTE_TEMPLATES_EVENT, type OpenNoteTemplatesDetail } from '@/app/events';
import {
  renderTemplateMarkdown,
  resolveDailyNoteTemplate,
} from '@lumir/core/extensions/note-templates/noteTemplates';
import type { DesktopExtension } from '@/extension-host/types';

const NoteTemplateModal = lazy(() =>
  import('./NoteTemplateModal').then((mod) => ({ default: mod.NoteTemplateModal })),
);

export const extension: DesktopExtension = {
  id: 'note_templates',
  order: 30,
  group: 'quick_tools',
  name: { zh: '笔记模板', en: 'Note templates' },
  description: { zh: '新建、插入和管理模板', en: 'Create, insert and manage templates' },
  icon: 'layers',
  defaultEnabled: false,
  prefKey: { kind: 'module', moduleId: 'note_templates' },
  Overlay: NoteTemplateModal,
  dailyNoteProvider: (day, lang) => {
    const tpl = resolveDailyNoteTemplate();
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(day)
      ? new Date(`${day}T09:00:00`)
      : new Date();
    const md = renderTemplateMarkdown(tpl.markdown, {
      date: Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate,
      title: day,
      lang,
    });
    return {
      markdown: md,
      icon: tpl.icon || '📅',
      defaultProperties: { ...(tpl.defaultProperties ?? {}), dailyDate: day, status: '进行中' },
    };
  },
  commands: ({ state, t }) => [
    {
      id: 'cmd-note-templates',
      label: t('从模板新建笔记…', 'New Note from Template…'),
      keywords: '模板 笔记 论文 会议 复盘 template note daily',
      icon: 'layers',
      run: () => {
        const libId = state.ui.route.kind === 'library' ? state.ui.route.libraryId : undefined;
        const folderId = state.ui.route.kind === 'library' ? (state.ui.route.folderId ?? null) : null;
        window.dispatchEvent(
          new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
            detail: { mode: 'create', libraryId: libId, folderId },
          }),
        );
      },
    },
  ],
  libraryCreateActions: ({ libraryId, folderId, t }) => [
    {
      id: 'ext-lib-note-templates',
      label: t('从模板新建笔记…', 'New from Template…'),
      icon: 'layers',
      run: () => {
        window.dispatchEvent(
          new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
            detail: { mode: 'create', libraryId, folderId: folderId ?? null },
          }),
        );
      },
    },
  ],
  editorMenuActions: ({ cardId, libraryId, folderId, onBeforeAction }) =>
    cardId
      ? [
          {
            id: 'ext-editor-insert-template',
            label: '插入笔记模板…',
            icon: 'layers',
            run: () => {
              window.dispatchEvent(
                new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                  detail: {
                    mode: 'insert',
                    targetCardId: cardId,
                    libraryId,
                    folderId: folderId ?? null,
                  },
                }),
              );
            },
          },
          {
            id: 'ext-editor-save-template',
            label: '存为自定义模板…',
            icon: 'file',
            run: () => {
              onBeforeAction?.();
              window.dispatchEvent(
                new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                  detail: { saveFromCardId: cardId },
                }),
              );
            },
          },
        ]
      : [],
  generalSettingsAction: ({ actions, t }) => ({
    label: t('每日日记默认模板', 'Daily Note Template'),
    description: t(
      '在模板库中预览、编辑或指定点击「今日日记」时自动套用的模板。',
      'Manage or pick the default template used for Daily Notes.',
    ),
    buttonLabel: t('管理模板…', 'Manage Templates…'),
    onClick: () => {
      actions.closeSettings();
      window.dispatchEvent(
        new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
          detail: { mode: 'create' },
        }),
      );
    },
  }),
};
