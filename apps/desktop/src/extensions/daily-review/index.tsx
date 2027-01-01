import { lazy } from 'react';
import { selectHeatmap } from '@lumir/core/domain/selectors';
import { todayKey } from '@lumir/core/lib/date';
import type { DesktopExtension, ExtensionWorkspaceProps } from '@/extension-host/types';

const DailyReviewView = lazy(() =>
  import('./DailyReviewView').then((mod) => ({ default: mod.MePage })),
);

function DailyReviewWorkspace({ route }: ExtensionWorkspaceProps) {
  if (route.kind !== 'review') return null;
  return <DailyReviewView />;
}

export const extension: DesktopExtension = {
  id: 'daily_review',
  order: 150,
  group: 'workspace',
  name: { zh: '每日复盘热力图', en: 'Daily Review Heatmap' },
  description: {
    zh: '查看近 12 周的记录和活跃天数',
    en: 'See your last 12 weeks of activity',
  },
  icon: 'calendar',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableDailyReview' },
  onOpenFromSettings: (actions) => actions.setActiveTab('me'),
  matchesRoute: (route) => route.kind === 'review',
  Workspace: DailyReviewWorkspace,
  sidebar: {
    section: 'extension',
    label: { zh: '每日复盘', en: 'Daily Review' },
    icon: 'calendar',
    activeRouteKinds: ['review'],
    activeTone: 'ink',
    badgeTone: 'jade',
    badge: (db) => {
      const todayCount = selectHeatmap(db.cards, todayKey()).todayCount;
      return todayCount > 0 ? `+${todayCount}` : null;
    },
    onOpen: (actions) => actions.setActiveTab('me'),
  },
  commands: ({ actions, t }) => [
    {
      id: 'cmd-review',
      label: t('打开每日复盘', 'Open Daily Review'),
      keywords: '每日 复盘 热力图 review calendar',
      icon: 'calendar',
      run: () => actions.setActiveTab('me'),
    },
  ],
};
