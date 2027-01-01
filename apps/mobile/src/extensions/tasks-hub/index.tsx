import { lazy } from 'react';
import type { MobileExtension } from '@/extension-host/types';

const TasksHubView = lazy(() =>
  import('./TasksHubView').then((mod) => ({ default: mod.TasksHubView })),
);

function TasksHubScreen() {
  return <TasksHubView />;
}

export const extension: MobileExtension = {
  id: 'tasks_hub',
  order: 120,
  group: 'workspace',
  name: { zh: '待办中心', en: 'Tasks Hub' },
  description: {
    zh: '聚合跨库清单与今日待办',
    en: 'Cross-library task aggregation',
  },
  icon: 'todo',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableTasksHub' },
  isScreenOpen: (state) => state.ui.tasksHubOpen,
  Screen: TasksHubScreen,
  meEntry: {
    label: { zh: '待办中心', en: 'Tasks Hub' },
    description: { zh: '聚合跨库清单与今日待办', en: 'Aggregate tasks across all libraries' },
    icon: 'todo',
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
