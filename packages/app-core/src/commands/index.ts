export * from './types';
export * from './board';
export * from './mindmap';
export * from './kanban';
export * from './cards';
export * from './prefs';

import { createBoardCommands } from './board';
import { createCardAndTagCommands } from './cards';
import { createKanbanCommands } from './kanban';
import { createMindmapCommands } from './mindmap';
import { createPrefsAndThemeCommands } from './prefs';
import type { DomainCommandHost } from './types';

/**
 * 组合全部 5 个平台无关领域命令切片（共 120+ 动作），供 Desktop / Mobile / MCP 统一复用。
 */
export function createSharedDomainCommands(host: DomainCommandHost) {
  return {
    ...createBoardCommands(host),
    ...createMindmapCommands(host),
    ...createKanbanCommands(host),
    ...createCardAndTagCommands(host),
    ...createPrefsAndThemeCommands(host),
  };
}

export type SharedDomainCommands = ReturnType<typeof createSharedDomainCommands>;
