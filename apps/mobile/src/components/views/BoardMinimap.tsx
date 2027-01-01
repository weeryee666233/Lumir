import { BoardMinimap as SharedBoardMinimap, type BoardMinimapProps } from '@lumir/views/BoardMinimap';

export type { BoardMinimapProps };

export function BoardMinimap(props: BoardMinimapProps) {
  return <SharedBoardMinimap mapWidth={160} mapHeight={102} {...props} />;
}
