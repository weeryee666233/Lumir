import { lazy } from 'react';
import { OPEN_AI_GARDENER_EVENT, type OpenAiGardenerDetail } from '@/app/events';
import type { MobileExtension } from '@/extension-host/types';

const KnowledgeGardenerModal = lazy(() =>
  import('./KnowledgeGardenerModal').then((mod) => ({ default: mod.KnowledgeGardenerModal })),
);

export const extension: MobileExtension = {
  id: 'ai_gardener',
  order: 40,
  group: 'quick_tools',
  name: { zh: 'AI 知识园丁', en: 'AI knowledge gardener' },
  description: {
    zh: '检查重复笔记、孤立卡片与整理建议',
    en: 'Find duplicates and unlinked notes',
  },
  icon: 'sparkles',
  defaultEnabled: false,
  prefKey: { kind: 'module', moduleId: 'ai_gardener' },
  Overlay: KnowledgeGardenerModal,
  commands: ({ t }) => [
    {
      id: 'cmd-ai-gardener',
      label: t('打开 AI 知识园丁（知识体检）', 'Open AI Knowledge Gardener'),
      keywords: 'ai 知识 园丁 体检 孤岛 重复 收集箱 moc gardener health orphan duplicate',
      icon: 'sparkles',
      run: () => {
        window.dispatchEvent(
          new CustomEvent<OpenAiGardenerDetail>(OPEN_AI_GARDENER_EVENT, {
            detail: { libraryId: null },
          }),
        );
      },
    },
  ],
  aiSheetActions: () => [
    {
      id: 'ext-ai-gardener-mobile',
      label: '园丁',
      title: 'AI 知识园丁',
      icon: 'sparkles',
      run: () => {
        window.dispatchEvent(
          new CustomEvent<OpenAiGardenerDetail>(OPEN_AI_GARDENER_EVENT, {
            detail: { libraryId: null },
          }),
        );
      },
    },
  ],
};
