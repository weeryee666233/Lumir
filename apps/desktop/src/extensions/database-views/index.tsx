import { lazy } from 'react';
import type { DesktopExtension } from '@/extension-host/types';

const DatabaseTableView = lazy(() =>
  import('./DatabaseTableView').then((mod) => ({ default: mod.DatabaseTableView })),
);

function DatabaseNotesMode({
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

export const extension: DesktopExtension = {
  id: 'database_views',
  order: 110,
  group: 'workspace',
  name: { zh: '表格与看板属性视图', en: 'Table & Board Views' },
  description: {
    zh: '在主库笔记页开启表格与属性看板切换',
    en: 'Show Table & Board layout switchers in library notes',
  },
  icon: 'table',
  defaultEnabled: false,
  prefKey: { kind: 'flag', flag: 'enableDatabaseViews' },
  libraryNotesModes: [
    {
      id: 'table',
      label: { zh: '表格', en: 'Table' },
      order: 10,
      Component: DatabaseNotesMode,
    },
    {
      id: 'board',
      label: { zh: '看板', en: 'Board' },
      order: 20,
      Component: DatabaseNotesMode,
    },
  ],
};
