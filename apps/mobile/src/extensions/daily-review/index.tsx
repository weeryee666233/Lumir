import { DailyReviewSection } from './DailyReviewSection';
import type { MobileExtension } from '@/extension-host/types';

export const extension: MobileExtension = {
  id: 'daily_review',
  order: 150,
  group: 'workspace',
  name: { zh: '每日复盘热力图', en: 'Daily Review Heatmap' },
  description: {
    zh: '在「我的」页展示 12 周记录活动热力图',
    en: 'Show activity heatmap on the Me tab',
  },
  icon: 'calendar',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableDailyReview' },
  MeSection: DailyReviewSection,
  commands: ({ actions }) => [
    {
      id: 'cmd-review',
      label: '打开每日复盘',
      keywords: '每日 复盘 热力图 review calendar',
      icon: 'calendar',
      run: () => actions.setActiveTab('me'),
    },
  ],
};
