import { lazy } from 'react';
import type { DesktopExtension, ExtensionWorkspaceProps } from '@/extension-host/types';

const CalendarView = lazy(() =>
  import('./CalendarView').then((mod) => ({ default: mod.CalendarView })),
);

function CalendarWorkspace({ route }: ExtensionWorkspaceProps) {
  if (route.kind !== 'calendar') return null;
  return <CalendarView embeddedLibraryId={null} />;
}

function EmbeddedLibraryCalendar({
  library,
}: {
  library: import('@lumir/core/domain/types').Library;
}) {
  return <CalendarView embeddedLibraryId={library.id} />;
}

export const extension: DesktopExtension = {
  id: 'calendar_view',
  order: 130,
  group: 'workspace',
  name: { zh: '日历视图', en: 'Calendar' },
  description: {
    zh: '按日期浏览笔记和待办',
    en: 'Browse notes and tasks by date',
  },
  icon: 'calendar',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableCalendarView' },
  onOpenFromSettings: (actions) => actions.openCalendarView(),
  matchesRoute: (route) => route.kind === 'calendar',
  Workspace: CalendarWorkspace,
  sidebar: {
    section: 'daily',
    label: { zh: '日历视图', en: 'Calendar' },
    icon: 'clock',
    activeRouteKinds: ['calendar'],
    activeTone: 'jade',
    onOpen: (actions) => actions.openCalendarView(),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-calendar',
      label: t('打开日历视图', 'Open Calendar View'),
      keywords: '日历 月历 周历 日记 截止 calendar month week schedule',
      icon: 'calendar',
      run: () => actions.openCalendarView(),
    },
  ],
  libraryNotesModes: [
    {
      id: 'calendar',
      label: { zh: '日历', en: 'Calendar' },
      order: 30,
      requiresPrefs: (prefs) => prefs.enableDatabaseViews === true,
      Component: EmbeddedLibraryCalendar,
    },
  ],
};
