import { lazy } from 'react';
import { countOpenTasks } from '@lumir/core/extensions/tasks/tasks';
import type { DesktopExtension, ExtensionWorkspaceProps } from '@/extension-host/types';

const TasksHubView = lazy(() =>
  import('./TasksHubView').then((mod) => ({ default: mod.TasksHubView })),
);

function TasksWorkspace({ route }: ExtensionWorkspaceProps) {
  if (route.kind !== 'tasks') return null;
  return <TasksHubView initialLibraryId={route.libraryId ?? null} />;
}

export const extension: DesktopExtension = {
  id: 'tasks_hub',
  order: 120,
  group: 'workspace',
  name: { zh: '全局待办', en: 'Tasks' },
  description: {
    zh: '查看各个主库的待办与截止日期',
    en: 'Tasks and due dates across libraries',
  },
  icon: 'todo',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableTasksHub' },
  onOpenFromSettings: (actions) => actions.openTasksHub(),
  matchesRoute: (route) => route.kind === 'tasks',
  Workspace: TasksWorkspace,
  sidebar: {
    section: 'daily',
    label: { zh: '全局待办', en: 'Tasks' },
    icon: 'todo',
    activeRouteKinds: ['tasks'],
    activeTone: 'accent',
    badgeTone: 'accent',
    badge: (db) => {
      const n = countOpenTasks(db);
      return n > 0 ? n : null;
    },
    onOpen: (actions) => actions.openTasksHub(),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-tasks-hub',
      label: t('打开全局待办中心', 'Open Tasks Hub'),
      keywords: '待办 任务 清单 截止 tasks todo checklist hub',
      icon: 'todo',
      run: () => actions.openTasksHub(),
    },
  ],
};
