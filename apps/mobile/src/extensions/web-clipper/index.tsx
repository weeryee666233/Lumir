import { lazy } from 'react';
import { OPEN_WEB_CLIPPER_EVENT, type OpenWebClipperDetail } from '@/app/events';
import type { MobileExtension } from '@/extension-host/types';

const WebClipperModal = lazy(() =>
  import('./WebClipperModal').then((mod) => ({ default: mod.WebClipperModal })),
);

export const extension: MobileExtension = {
  id: 'web_clipper',
  order: 10,
  group: 'quick_tools',
  name: { zh: '网页剪藏', en: 'Web clipper' },
  description: { zh: '从网址或 HTML 创建笔记', en: 'Capture a URL or HTML as a note' },
  icon: 'globe',
  defaultEnabled: false,
  prefKey: { kind: 'module', moduleId: 'web_clipper' },
  Overlay: WebClipperModal,
  commands: ({ view, t }) => [
    {
      id: 'cmd-web-clipper',
      label: t('网页剪藏（URL / HTML 入库）', 'Web Clipper (Save URL / HTML)'),
      keywords: '网页 剪藏 抓取 url html 文章 web clipper save',
      icon: 'globe',
      run: () => {
        window.dispatchEvent(
          new CustomEvent<OpenWebClipperDetail>(OPEN_WEB_CLIPPER_EVENT, {
            detail: {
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
      id: 'ext-header-web-clipper',
      label: t('网页剪藏', 'Web clipper'),
      icon: 'globe',
      run: () => {
        window.dispatchEvent(
          new CustomEvent<OpenWebClipperDetail>(OPEN_WEB_CLIPPER_EVENT, {
            detail: {
              libraryId: view?.currentVaultId,
              folderId: view?.currentFolderId ?? null,
            },
          }),
        );
      },
    },
  ],
};
