import { lazy } from 'react';
import type { MobileExtension } from '@/extension-host/types';

const CalendarView = lazy(() =>
  import('./CalendarView').then((mod) => ({ default: mod.CalendarView })),
);

function CalendarScreen() {
  return <CalendarView />;
}

export const extension: MobileExtension = {
  id: 'calendar_view',
  order: 130,
  group: 'workspace',
  name: { zh: '日历视图', en: 'Calendar View' },
  description: {
    zh: '月历 / 周历查看日记与截止日期',
    en: 'Month/week view for notes & due dates',
  },
  icon: 'calendar',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableCalendarView' },
  isScreenOpen: (state) => state.ui.calendarOpen,
  Screen: CalendarScreen,
  meEntry: {
    label: { zh: '日历视图', en: 'Calendar' },
    description: { zh: '月历/周历浏览日记、截止与新增卡片', en: 'Daily notes, due dates, and activity' },
    icon: 'calendar',
    onOpen: (actions) => actions.openCalendar(),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-calendar',
      label: t('打开日历视图', 'Open Calendar View'),
      keywords: '日历 月历 周历 日记 截止 calendar month week schedule',
      icon: 'calendar',
      run: () => actions.openCalendar(),
    },
  ],
};
