import { lazy } from 'react';
import { OPEN_NOTE_TEMPLATES_EVENT, type OpenNoteTemplatesDetail } from '@/app/events';
import {
  renderTemplateMarkdown,
  resolveDailyNoteTemplate,
} from '@lumir/core/extensions/note-templates/noteTemplates';
import type { MobileExtension } from '@/extension-host/types';

const NoteTemplateModal = lazy(() =>
  import('./NoteTemplateModal').then((mod) => ({ default: mod.NoteTemplateModal })),
);

export const extension: MobileExtension = {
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
  commands: ({ view, t }) => [
    {
      id: 'cmd-note-templates',
      label: t('从模板新建笔记…', 'New Note from Template…'),
      keywords: '模板 笔记 会议 论文 复盘 rfc template daily meeting paper',
      icon: 'layers',
      run: () => {
        window.dispatchEvent(
          new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
            detail: {
              mode: 'create',
              libraryId: view.currentVaultId,
              folderId: view.currentFolderId,
            },
          }),
        );
      },
    },
  ],
  headerMenuActions: ({ view, t }) => [
    {
      id: 'ext-header-note-templates',
      label: t('从模板新建', 'New from template'),
      icon: 'layers',
      run: () => {
        window.dispatchEvent(
          new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
            detail: {
              mode: 'create',
              libraryId: view?.currentVaultId,
              folderId: view?.currentFolderId ?? null,
            },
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
            label: '插入笔记模板',
            icon: 'layers',
            run: () => {
              onBeforeAction?.();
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
            label: '将此卡片存为模板',
            icon: 'plus',
            run: () => {
              onBeforeAction?.();
              window.dispatchEvent(
                new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
                  detail: {
                    mode: 'create',
                    saveFromCardId: cardId,
                    libraryId,
                    folderId: folderId ?? null,
                  },
                }),
              );
            },
          },
        ]
      : [],
  settingsExtraRow: ({ actions, view, t }) => ({
    icon: 'layers',
    title: t('管理日记与笔记模板', 'Daily Note & Templates'),
    hint: t('配置每日日记模板、会议纪要与论文精读模板', 'Customize daily note and reusable templates'),
    onClick: () => {
      actions.closeSettings();
      window.dispatchEvent(
        new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
          detail: { mode: 'create', libraryId: view?.currentVaultId },
        }),
      );
    },
  }),
};
