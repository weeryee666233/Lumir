import { lazy } from 'react';
import { OPEN_RESEARCH_ATLAS_EVENT, type OpenResearchAtlasDetail } from '@/app/events';
import type { DesktopExtension } from '@/extension-host/types';

const ResearchAtlasModal = lazy(() =>
  import('./ResearchAtlasModal').then((mod) => ({ default: mod.ResearchAtlasModal })),
);

export const extension: DesktopExtension = {
  id: 'research_atlas',
  order: 20,
  group: 'quick_tools',
  name: { zh: '领域文献探索', en: 'Research Atlas' },
  description: {
    zh: '自动抓取学术文献与网页资料，在知识地图中临时预览并按需入库',
    en: 'Auto-fetch papers & web sources into a Connected-Papers preview atlas',
  },
  icon: 'compass',
  defaultEnabled: false,
  prefKey: { kind: 'module', moduleId: 'research_atlas' },
  Overlay: ResearchAtlasModal,
  commands: ({ state, t }) => [
    {
      id: 'cmd-research-atlas',
      label: t('领域文献探索地图（Connected Papers 临时预览）', 'Research Atlas (Literature Explorer)'),
      keywords: '文献 论文 学术 抓取 搜索 探索 connected papers openalex arxiv research atlas',
      icon: 'compass',
      run: () => {
        const libId = state.ui.route.kind === 'library' ? state.ui.route.libraryId : null;
        window.dispatchEvent(
          new CustomEvent<OpenResearchAtlasDetail>(OPEN_RESEARCH_ATLAS_EVENT, {
            detail: { libraryId: libId },
          }),
        );
      },
    },
  ],
};
