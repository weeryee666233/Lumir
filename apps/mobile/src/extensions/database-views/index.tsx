import { lazy } from 'react';
import type { MobileExtension } from '@/extension-host/types';

const DatabaseTableView = lazy(() =>
  import('./DatabaseTableView').then((mod) => ({ default: mod.DatabaseTableView })),
);

function DatabaseStreamMode({
  library,
  folderId,
  cards,
  mode,
}: {
  library: import('@lumir/core/domain/types').Library;
  folderId: string | null;
  cards: import('@lumir/core/domain/types').Card[];
  mode: string;
}) {
  return (
    <DatabaseTableView
      library={library}
      folderId={folderId}
      cards={cards}
      mode={mode === 'board' ? 'board' : 'table'}
    />
  );
}

export const extension: MobileExtension = {
  id: 'database_views',
  order: 110,
  group: 'workspace',
  name: { zh: '表格与看板属性视图', en: 'Table & Board Views' },
  description: {
    zh: '在卡片流顶部开启列表 / 表格 / 看板切换',
    en: 'Show List / Table / Board switcher',
  },
  icon: 'table',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableDatabaseViews' },
  streamModes: [
    {
      id: 'table',
      label: { zh: '表格', en: 'Table' },
      icon: 'table',
      order: 10,
      Component: DatabaseStreamMode,
    },
    {
      id: 'board',
      label: { zh: '看板', en: 'Board' },
      icon: 'kanban',
      order: 20,
      Component: DatabaseStreamMode,
    },
  ],
};
