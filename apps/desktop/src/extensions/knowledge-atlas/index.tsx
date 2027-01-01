import { lazy } from 'react';
import type { DesktopExtension, ExtensionWorkspaceProps } from '@/extension-host/types';
import { LocalGraphMini } from './GraphView';

const KnowledgeAtlasView = lazy(() =>
  import('./KnowledgeAtlasView').then((mod) => ({ default: mod.KnowledgeAtlasView })),
);

function KnowledgeAtlasWorkspace({ route }: ExtensionWorkspaceProps) {
  if (route.kind === 'graph') {
    return (
      <KnowledgeAtlasView
        initialLibraryId={route.libraryId ?? null}
        initialLayoutMode="topology"
      />
    );
  }
  if (route.kind === 'atlas') {
    return (
      <KnowledgeAtlasView
        initialLibraryId={route.libraryId ?? null}
        initialFocusCardId={route.focusCardId ?? null}
        initialLayoutMode={route.layoutMode}
      />
    );
  }
  return null;
}

export const extension: DesktopExtension = {
  id: 'knowledge_atlas',
  order: 100,
  group: 'workspace',
  name: { zh: '知识地图', en: 'Knowledge Atlas' },
  description: {
    zh: '语义缩放版图与关系拓扑（已合并原知识图谱）',
    en: 'Semantic zoom map & link topology graph',
  },
  icon: 'map',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableKnowledgeAtlas' },
  onOpenFromSettings: (actions) => actions.openKnowledgeAtlas(),
  matchesRoute: (route) => route.kind === 'atlas' || route.kind === 'graph',
  Workspace: KnowledgeAtlasWorkspace,
  LocalGraphMini,
  sidebar: {
    section: 'daily',
    label: { zh: '知识地图', en: 'Knowledge Atlas' },
    icon: 'map',
    activeRouteKinds: ['atlas', 'graph'],
    activeTone: 'accent',
    dataAttr: 'atlas',
    onOpen: (actions) => actions.openKnowledgeAtlas(),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-atlas',
      label: t('打开知识地图（语义缩放与关系拓扑）', 'Open Knowledge Atlas'),
      keywords: '知识地图 知识图谱 思维地图 地图 语义缩放 关系网络 拓扑 atlas map graph',
      icon: 'map',
      run: () => actions.openKnowledgeAtlas(),
    },
  ],
  backlinksActions: ({ actions, cardId, onBeforeAction, t }) =>
    cardId
      ? [
          {
            id: 'ext-backlinks-atlas',
            label: t('在知识地图查看', 'Open in Atlas'),
            icon: 'map',
            run: () => {
              onBeforeAction?.();
              actions.openKnowledgeAtlas(null, cardId, 'topology');
            },
          },
        ]
      : [],
  inspectorActions: ({ actions, cardId, t }) =>
    cardId
      ? [
          {
            id: 'ext-inspector-atlas',
            label: t('地图定位', 'Atlas'),
            icon: 'map',
            title: t('在知识地图中定位此笔记', 'Locate this note in Knowledge Atlas'),
            run: () => actions.openKnowledgeAtlas(null, cardId),
          },
        ]
      : [],
  libraryMoreActions: ({ actions, libraryId, t }) =>
    libraryId
      ? [
          {
            id: 'ext-lib-atlas',
            label: t('在知识地图中浏览本库', 'Open Library in Atlas'),
            icon: 'map',
            run: () => actions.openKnowledgeAtlas(libraryId),
          },
        ]
      : [],
};
