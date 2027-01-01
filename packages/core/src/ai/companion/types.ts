import type {
  AiPrefs,
  CrystalDb,
  InteractivePayload,
  SectionColor,
  ViewType,
} from '../../domain/types';
import type {
  TableDraft,
} from '../types';
import type {
  AiScopeKind,
  AiWorkspaceContext,
} from '../retrieval';

// ---------------------------------------------------------------------------
// 强类型提案（Propose-then-Apply）
// ---------------------------------------------------------------------------

export interface ProposedCardDraft {
  id: string;
  title: string;
  markdown: string;
  targetLibraryId: string;
  newLibraryTitle?: string;
  targetFolderId?: string | null;
  newFolderTitle?: string;
  mountToViewId?: string;
  sectionTitle?: string;
  branchTitle?: string;
  columnKey?: string;
}

export interface CreateCardsProposal {
  id: string;
  kind: 'create_cards';
  title: string;
  summary: string;
  cards: ProposedCardDraft[];
  prompt: string;
  model: string;
  sourceCardIds: string[];
}

export interface ProposedCardMove {
  cardId: string;
  targetLibraryId: string;
  newLibraryTitle?: string;
  targetFolderId?: string | null;
  newFolderTitle?: string;
  reason?: string;
}

export interface OrganizeCardsProposal {
  id: string;
  kind: 'organize_cards';
  title: string;
  summary: string;
  moves: ProposedCardMove[];
}

export type WorkspaceOpItem =
  | {
      id: string;
      op: 'create_library';
      title: string;
      icon?: string;
      folders?: string[];
      views?: Array<{
        title: string;
        viewType: ViewType;
        columns?: string[];
        todoColumns?: string[];
      }>;
    }
  | {
      id: string;
      op: 'rename_library';
      libraryId: string;
      title: string;
    }
  | {
      id: string;
      op: 'create_folder';
      libraryId?: string;
      libraryTitle?: string;
      title: string;
    }
  | {
      id: string;
      op: 'rename_folder';
      libraryId: string;
      folderId: string;
      title: string;
    }
  | {
      id: string;
      op: 'delete_folder';
      libraryId: string;
      folderId: string;
    }
  | {
      id: string;
      op: 'create_view';
      libraryId?: string;
      libraryTitle?: string;
      title: string;
      viewType: ViewType;
      columns?: string[];
      todoColumns?: string[];
    }
  | {
      id: string;
      op: 'rename_view';
      viewId: string;
      title: string;
    }
  | {
      id: string;
      op: 'delete_view';
      viewId: string;
    }
  | {
      id: string;
      op: 'board_to_mindmap';
      viewId: string;
    }
  | {
      id: string;
      op: 'mindmap_to_board';
      viewId: string;
    };

export interface WorkspaceOpsProposal {
  id: string;
  kind: 'workspace_ops';
  title: string;
  summary: string;
  ops: WorkspaceOpItem[];
}

export interface ProposedCardMount {
  id: string;
  action: 'mount' | 'unmount';
  cardId: string;
  viewId: string;
  sectionId?: string | null;
  sectionTitle?: string;
  nodeId?: string | null;
  branchTitle?: string;
  columnKey?: string;
  reason?: string;
}

export interface MountCardsProposal {
  id: string;
  kind: 'mount_cards';
  title: string;
  summary: string;
  mounts: ProposedCardMount[];
}

export interface ProposedCardUpdate {
  id: string;
  cardId: string;
  pinned?: boolean;
  addTags?: string[];
  removeTags?: string[];
  appendMarkdown?: string;
  reason?: string;
}

export interface UpdateCardsProposal {
  id: string;
  kind: 'update_cards';
  title: string;
  summary: string;
  updates: ProposedCardUpdate[];
}

export type TagOpItem =
  | {
      id: string;
      op: 'rename_tag';
      fromTag: string;
      toTag: string;
      reason?: string;
    }
  | {
      id: string;
      op: 'delete_tag';
      tag: string;
      reason?: string;
    };

export interface TagOpsProposal {
  id: string;
  kind: 'tag_ops';
  title: string;
  summary: string;
  ops: TagOpItem[];
}

export interface ProposedBoardSection {
  title: string;
  color?: SectionColor;
  cardIds: string[];
}

export interface ProposedBoardSectionUpdate {
  sectionId: string;
  title?: string;
  color?: SectionColor;
}

export interface ProposedBoardCardAssignment {
  cardId: string;
  sectionId?: string | null;
  sectionTitle?: string;
}

export interface ProposedBoardEdge {
  fromCardId: string;
  toCardId: string;
  label?: string;
}

export interface ProposedMindmapBranch {
  title: string;
  parentNodeId?: string;
  parentBranchTitle?: string;
  cardIds: string[];
}

export interface ProposedMindmapNodeRename {
  nodeId: string;
  title: string;
}

export interface ProposedKanbanColumnSpec {
  title: string;
  isTodo?: boolean;
}

export interface ProposedKanbanColumnRename {
  from: string;
  to: string;
}

export interface ProposedKanbanColumnTodo {
  columnKey: string;
  isTodo: boolean;
}

export interface ProposedKanbanMove {
  cardId: string;
  columnKey: string;
  markDone?: boolean;
}

export interface ProposedKanbanTodoAdd {
  columnKey: string;
  title: string;
}

export interface OrganizeViewProposal {
  id: string;
  kind: 'organize_view';
  title: string;
  summary: string;
  viewId: string;
  sections?: ProposedBoardSection[];
  updateSections?: ProposedBoardSectionUpdate[];
  deleteSectionIds?: string[];
  assignToSections?: ProposedBoardCardAssignment[];
  edges?: ProposedBoardEdge[];
  removeEdgeIds?: string[];
  branches?: ProposedMindmapBranch[];
  renameNodes?: ProposedMindmapNodeRename[];
  deleteNodeIds?: string[];
  addColumns?: ProposedKanbanColumnSpec[];
  renameColumns?: ProposedKanbanColumnRename[];
  removeColumns?: string[];
  setColumnTodo?: ProposedKanbanColumnTodo[];
  kanbanMoves?: ProposedKanbanMove[];
  addTodos?: ProposedKanbanTodoAdd[];
  unmountCardIds?: string[];
}

export interface CraftCardProposal {
  id: string;
  kind: 'craft_card';
  title: string;
  summary: string;
  output: 'table' | 'interactive';
  tableDraft?: TableDraft;
  interactivePayload?: InteractivePayload;
  sourceCardIds: string[];
  prompt: string;
  model: string;
}

export type AiProposal =
  | CreateCardsProposal
  | OrganizeCardsProposal
  | WorkspaceOpsProposal
  | MountCardsProposal
  | UpdateCardsProposal
  | TagOpsProposal
  | OrganizeViewProposal
  | CraftCardProposal;

// ---------------------------------------------------------------------------
// 对话消息模型
// ---------------------------------------------------------------------------

export interface RetrievedCardRef {
  id: string;
  title: string;
  libraryTitle: string;
}

/** 用户通过 `@` 显式点名附加到本轮对话的精准上下文（卡片 / 主库 / 视图 / #标签）。 */
export interface AiMentionRef {
  kind: 'card' | 'library' | 'view' | 'tag';
  id: string;
  label: string;
}

/** AI 工具调用过程轨迹（参考 Notion AI / Claude 的可展开思考与检索步骤条）。 */
export interface CompanionTraceStep {
  id: string;
  tool: string;
  label: string;
  detail?: string;
}

export interface CompanionMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  mentions?: AiMentionRef[];
  retrievedCards?: RetrievedCardRef[];
  steps?: CompanionTraceStep[];
  proposals?: AiProposal[];
  warning?: string;
  model?: string;
  prompt?: string;
  streaming?: boolean;
  crystallizedCardId?: string;
}

export interface CompanionRunRequest {
  db: CrystalDb;
  context: AiWorkspaceContext;
  scope: AiScopeKind;
  history: CompanionMessage[];
  userText: string;
  /** 可选：用户通过 `@` 精准点名的上下文（最高优先级） */
  mentions?: AiMentionRef[];
  settings: AiPrefs;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onStatus?: (status: string) => void;
  onTextDelta?: (fullText: string) => void;
  onRetrievedCards?: (refs: RetrievedCardRef[]) => void;
  onSteps?: (steps: CompanionTraceStep[]) => void;
}

export interface CompanionTurnResult {
  content: string;
  retrievedCards: RetrievedCardRef[];
  steps?: CompanionTraceStep[];
  proposals: AiProposal[];
  model: string;
  warning?: string;
}
