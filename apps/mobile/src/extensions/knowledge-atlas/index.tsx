import { lazy } from 'react';
import type { ExtensionScreenProps, MobileExtension } from '@/extension-host/types';
import { LocalGraphMini } from './GraphView';

const KnowledgeAtlasView = lazy(() =>
  import('./KnowledgeAtlasView').then((mod) => ({ default: mod.KnowledgeAtlasView })),
);

function KnowledgeAtlasScreen({ state }: ExtensionScreenProps) {
  return <KnowledgeAtlasView initialLayoutMode={state.ui.atlasLayoutMode} />;
}

export const extension: MobileExtension = {
  id: 'knowledge_atlas',
  order: 100,
  group: 'workspace',
  name: { zh: '知识地图', en: 'Knowledge Atlas' },
  description: {
    zh: '语义缩放版图与关系拓扑（已合并原知识图谱）',
    en: 'Semantic zoom map & link topology',
  },
  icon: 'map',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableKnowledgeAtlas' },
  isScreenOpen: (state) => state.ui.atlasOpen,
  Screen: KnowledgeAtlasScreen,
  LocalGraphMini,
  meEntry: {
    label: { zh: '知识地图', en: 'Knowledge Atlas' },
    description: { zh: '语义缩放版图与关系拓扑浏览', en: 'Semantic zoom map & link topology' },
    icon: 'map',
    onOpen: (actions) => actions.openAtlas(),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-atlas',
      label: t('打开知识地图（语义缩放与关系拓扑）', 'Open Knowledge Atlas'),
      keywords: '知识地图 知识图谱 思维地图 地图 语义缩放 关系网络 拓扑 atlas map graph',
      icon: 'map',
      run: () => actions.openAtlas(),
    },
  ],
  backlinksActions: ({ actions, cardId, onBeforeAction }) =>
    cardId
      ? [
          {
            id: 'ext-mobile-backlinks-atlas',
            label: '在知识地图查看',
            icon: 'map',
            run: () => {
              onBeforeAction?.();
              actions.openAtlas(null, cardId, 'topology');
            },
          },
        ]
      : [],
};
