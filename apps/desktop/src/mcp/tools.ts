import type {
  McpResourceDefinition,
  McpResourceTemplate,
  McpToolDefinition,
} from './types';

export const MCP_RESOURCES: readonly McpResourceDefinition[] = [
  {
    uri: 'lumir://workspace/overview',
    name: 'Workspace Overview',
    description: 'Summary of Lumir workspace stats, libraries, folders, views, tags, and current UI state.',
    mimeType: 'application/json',
  },
  {
    uri: 'lumir://workspace/state',
    name: 'Live UI State',
    description: 'Current active route, open card/view, right dock, selection, theme, and undo stack state.',
    mimeType: 'application/json',
  },
  {
    uri: 'lumir://tags',
    name: 'All Tags',
    description: 'All inline #tags across visible cards with card counts.',
    mimeType: 'application/json',
  },
  {
    uri: 'lumir://inbox',
    name: 'Inbox Cards',
    description: 'All uncategorized cards currently in the Lumir Inbox.',
    mimeType: 'application/json',
  },
];

export const MCP_RESOURCE_TEMPLATES: readonly McpResourceTemplate[] = [
  {
    uriTemplate: 'lumir://card/{cardId}',
    name: 'Card Detail',
    description: 'Full Markdown content, metadata, tags, backlinks, and view placements for a card.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'lumir://view/{viewId}',
    name: 'View Detail',
    description: 'Full structure of a whiteboard, mind map, kanban, or PDF view plus assembled Markdown.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'lumir://library/{libraryId}',
    name: 'Library Detail',
    description: 'Library metadata, nested folder tree, cards, and views belonging to a library.',
    mimeType: 'application/json',
  },
];

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  // -------------------------------------------------------------------------
  // 1. Workspace & UI Control
  // -------------------------------------------------------------------------
  {
    name: 'lumir_get_workspace_overview',
    description:
      'Get a complete overview of the live Lumir workspace: stats, all libraries (with folders & view counts), all views, top tags, and current UI route/selection.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { title: 'Get Workspace Overview', readOnlyHint: true },
  },
  {
    name: 'lumir_get_ui_state',
    description:
      'Inspect the current live Lumir UI state: active route, open card/peek editor, open modals, selected card IDs, theme, dock mode, and undo/redo availability.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { title: 'Get Live UI State', readOnlyHint: true },
  },
  {
    name: 'lumir_navigate',
    description:
      'Navigate the live Lumir desktop window to a specific page, library, spatial view (board/mindmap/kanban/pdf), document card, knowledge graph, AI workbench, daily review, or settings section.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: ['start', 'inbox', 'all', 'library', 'view', 'doc', 'graph', 'atlas', 'ai', 'review', 'settings'],
          description: 'Destination screen in Lumir.',
        },
        libraryId: { type: 'string', description: 'Required when target="library", optional for target="graph".' },
        folderId: { type: ['string', 'null'], description: 'Optional folder ID when target="library".' },
        libraryTab: {
          type: 'string',
          enum: ['notes', 'views', 'assets'],
          description: 'Optional tab when target="library" (default: notes).',
        },
        viewId: { type: 'string', description: 'Required when target="view".' },
        viewMode: {
          type: 'string',
          enum: ['canvas', 'assemble'],
          description: 'Display mode when target="view" (default: canvas).',
        },
        pdfPage: { type: 'integer', minimum: 1, description: 'Optional 1-based page jump for PDF views.' },
        boardItemId: { type: 'string', description: 'Optional board item ID to focus when opening a board.' },
        nodeItemId: { type: 'string', description: 'Optional mindmap node ID to focus when opening a mindmap.' },
        cardId: { type: 'string', description: 'Required when target="doc".' },
        editorMode: {
          type: 'string',
          enum: ['full', 'peek'],
          description: 'Open card in full workspace ("full") or right side-peek dock ("peek").',
        },
        focusBlockId: { type: 'string', description: 'Optional block ID to scroll/highlight inside the card editor.' },
        tag: { type: ['string', 'null'], description: 'Optional #tag filter when target="all".' },
        date: { type: ['string', 'null'], description: 'Optional YYYY-MM-DD date filter when target="all" or "review".' },
        settingsSection: {
          type: 'string',
          enum: ['general', 'extensions', 'ai', 'mcp', 'trash', 'storage', 'shortcuts'],
          description: 'Optional settings section when target="settings".',
        },
      },
      required: ['target'],
      additionalProperties: false,
    },
    annotations: { title: 'Navigate Lumir UI', readOnlyHint: false },
  },
  {
    name: 'lumir_control_ui',
    description:
      'Directly control Lumir UI panels, appearance, selection, notifications, or undo/redo history.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'set_sidebar',
            'set_right_dock',
            'set_theme',
            'set_font',
            'set_reading_width',
            'set_ui_mode',
            'open_search',
            'close_search',
            'open_capture',
            'close_capture',
            'close_editor',
            'close_settings',
            'select_cards',
            'clear_selection',
            'toast',
            'undo',
            'redo',
            'focus_window',
          ],
          description: 'UI action to execute.',
        },
        open: { type: 'boolean', description: 'Used by set_sidebar.' },
        dock: {
          type: 'string',
          enum: ['editor', 'info', 'ai', 'split', 'closed'],
          description: 'Used by set_right_dock.',
        },
        theme: {
          type: 'string',
          description:
            'Used by set_theme. Built-in themes: system, light, dark, sepia, liquid-glass, liquid-glass-dark, everforest-dark, everforest-light, tokyo-night, catppuccin-mocha, catppuccin-latte, nord, gruvbox-dark, one-dark-pro, rose-pine, solarized-light, or custom:<id>.',
        },
        font: {
          type: 'string',
          enum: ['system', 'crystal', 'serif'],
          description: 'Used by set_font.',
        },
        readingWidth: {
          type: 'string',
          enum: ['narrow', 'standard', 'wide'],
          description: 'Used by set_reading_width.',
        },
        uiMode: {
          type: 'string',
          enum: ['standard', 'concise'],
          description: 'Used by set_ui_mode.',
        },
        cardIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Used by select_cards.',
        },
        message: { type: 'string', description: 'Toast message text (used by action="toast").' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: { title: 'Control Lumir UI', readOnlyHint: false },
  },

  // -------------------------------------------------------------------------
  // 2. Search & Discovery
  // -------------------------------------------------------------------------
  {
    name: 'lumir_search_cards',
    description:
      'Search cards using Lumir native BM25 search engine. Supports advanced operators like tag:xxx, #xxx, lib:name, is:pinned|inbox|ai|orphan, has:todo|open|link|image, and -exclude terms.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query string (supports Lumir search operators).' },
        libraryId: { type: 'string', description: 'Optional filter: restrict results to a specific libraryId.' },
        tag: { type: 'string', description: 'Optional filter: restrict results to cards having this tag.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { title: 'Search Cards', readOnlyHint: true },
  },
  {
    name: 'lumir_list_tags',
    description: 'List all inline #tags in the workspace (or within a specific library) with card counts.',
    inputSchema: {
      type: 'object',
      properties: {
        libraryId: { type: 'string', description: 'Optional libraryId scope.' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'List Tags', readOnlyHint: true },
  },
  {
    name: 'lumir_get_card_backlinks',
    description: 'Get incoming [[card]] references, unlinked mentions, and all spatial views where a card is mounted.',
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: 'Target card ID.' },
      },
      required: ['cardId'],
      additionalProperties: false,
    },
    annotations: { title: 'Get Card Backlinks & Locations', readOnlyHint: true },
  },

  // -------------------------------------------------------------------------
  // 3. Cards (Notes & Interactive Widgets)
  // -------------------------------------------------------------------------
  {
    name: 'lumir_list_cards',
    description: 'List cards filtered by library, folder, tag, triage status (inbox/curated/trashed), or pinned state.',
    inputSchema: {
      type: 'object',
      properties: {
        libraryId: { type: 'string', description: 'Filter by library ID (use "lib_inbox" for Inbox).' },
        folderId: { type: 'string', description: 'Filter by folder ID (requires libraryId).' },
        includeSubfolders: { type: 'boolean', default: true },
        tag: { type: 'string', description: 'Filter by inline #tag (with or without #).' },
        triageStatus: {
          type: 'string',
          enum: ['inbox', 'curated', 'trashed'],
          description: 'Filter by triage status (default excludes trashed).',
        },
        pinnedOnly: { type: 'boolean', default: false },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
    annotations: { title: 'List Cards', readOnlyHint: true },
  },
  {
    name: 'lumir_get_card',
    description:
      'Read a single card in full detail: Markdown content, plain text, tags, metadata, interactive widget config/state, backlinks, and mounted views.',
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: 'Card ID to read.' },
      },
      required: ['cardId'],
      additionalProperties: false,
    },
    annotations: { title: 'Get Card', readOnlyHint: true },
  },
  {
    name: 'lumir_create_card',
    description:
      'Create a new rich Markdown note card in Lumir. Provide either full `markdown`, or `title` + `markdown`. Supports inline #tags, headings, lists, checklists, tables, code blocks, LaTeX math, bidirectional card links `[[Title|card:cardId]]`, and full card embeds `![[Title|card:cardId]]`.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional card title (auto-prepended as H1 if not already in markdown).' },
        markdown: { type: 'string', description: 'Full Markdown body of the note card.' },
        libraryId: {
          type: 'string',
          description: 'Target library ID (defaults to "lib_inbox" / Inbox if omitted).',
        },
        folderId: { type: ['string', 'null'], description: 'Optional folder ID inside target library.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional inline #tags to append cleanly to the card.',
        },
        pinned: { type: 'boolean', default: false },
        openInUi: {
          type: 'boolean',
          default: false,
          description: 'If true, immediately opens the new card in Lumir editor.',
        },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Create Note Card', readOnlyHint: false },
  },
  {
    name: 'lumir_update_card',
    description:
      'Update an existing note card: replace, append, or prepend Markdown content (supports `#tags`, `[[Title|card:cardId]]` links, and `![[Title|card:cardId]]` embeds), pin/unpin, change title style, or add/remove #tags.',
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: 'Target card ID.' },
        mode: {
          type: 'string',
          enum: ['replace', 'append', 'prepend'],
          default: 'replace',
          description: 'How to apply `markdown` to existing card content.',
        },
        markdown: { type: 'string', description: 'Markdown content to replace/append/prepend.' },
        pinned: { type: 'boolean', description: 'Set pinned state.' },
        titleColor: {
          type: 'string',
          enum: ['default', 'blue', 'jade', 'amber', 'rose', 'violet'],
        },
        titleAlign: { type: 'string', enum: ['left', 'center'] },
        addTags: { type: 'array', items: { type: 'string' } },
        removeTags: { type: 'array', items: { type: 'string' } },
        openInUi: { type: 'boolean', default: false },
      },
      required: ['cardId'],
      additionalProperties: false,
    },
    annotations: { title: 'Update Card', readOnlyHint: false },
  },
  {
    name: 'lumir_create_interactive_card',
    description:
      'Create an interactive widget card (flashcard_deck, vram_calculator, decision_simulator, weighted_matrix, or formula_calculator).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Widget card title.' },
        widgetType: {
          type: 'string',
          enum: ['flashcard_deck', 'vram_calculator', 'decision_simulator', 'weighted_matrix', 'formula_calculator'],
        },
        libraryId: { type: 'string', description: 'Target library ID (defaults to Inbox).' },
        folderId: { type: ['string', 'null'] },
        prompt: { type: 'string', description: 'Optional description of why this widget was created.' },
        state: {
          type: 'object',
          description: 'Optional initial numeric/string key-value state.',
          additionalProperties: true,
        },
        customConfig: {
          type: 'object',
          description: 'Widget-specific config: { deck: { cards: [{id, front, back}] } } for flashcard_deck, { matrix: { dimensions, options } } for weighted_matrix, { formula: { inputs, outputs } } for formula_calculator, or { items } for decision_simulator.',
          additionalProperties: true,
        },
        openInUi: { type: 'boolean', default: false },
      },
      required: ['title', 'widgetType'],
      additionalProperties: false,
    },
    annotations: { title: 'Create Interactive Card', readOnlyHint: false },
  },
  {
    name: 'lumir_move_cards',
    description: 'Batch move one or more cards to a target library and/or folder.',
    inputSchema: {
      type: 'object',
      properties: {
        cardIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        libraryId: { type: 'string', description: 'Optional target library ID.' },
        folderId: {
          type: ['string', 'null'],
          description: 'Optional target folder ID inside the library (null = unfiled root).',
        },
      },
      required: ['cardIds'],
      additionalProperties: false,
    },
    annotations: { title: 'Move Cards', readOnlyHint: false },
  },
  {
    name: 'lumir_trash_cards',
    description: 'Soft-delete one or more cards to Trash (reversible via lumir_restore_cards or Undo).',
    inputSchema: {
      type: 'object',
      properties: {
        cardIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['cardIds'],
      additionalProperties: false,
    },
    annotations: { title: 'Trash Cards', readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'lumir_restore_cards',
    description: 'Restore one or more trashed cards back to their libraries.',
    inputSchema: {
      type: 'object',
      properties: {
        cardIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['cardIds'],
      additionalProperties: false,
    },
    annotations: { title: 'Restore Cards', readOnlyHint: false },
  },
  {
    name: 'lumir_manage_tags',
    description: 'Batch add tags to cards, remove a tag from cards, rename a tag globally, or delete a tag globally.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'remove', 'rename', 'delete'],
        },
        cardIds: { type: 'array', items: { type: 'string' }, description: 'Required for action="add" or "remove".' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Used by action="add".' },
        tag: { type: 'string', description: 'Used by action="remove", "rename" (old tag), or "delete".' },
        newTag: { type: 'string', description: 'Used by action="rename".' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: { title: 'Manage Tags', readOnlyHint: false },
  },

  // -------------------------------------------------------------------------
  // 4. Libraries & Folders
  // -------------------------------------------------------------------------
  {
    name: 'lumir_list_libraries',
    description: 'List all libraries (including Inbox) with their nested folder trees, card counts, and views.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { title: 'List Libraries', readOnlyHint: true },
  },
  {
    name: 'lumir_manage_library',
    description: 'Create, rename, change icon, or delete a user library.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'rename', 'set_icon', 'delete'] },
        libraryId: { type: 'string', description: 'Required for rename, set_icon, delete.' },
        title: { type: 'string', description: 'Required for create, rename.' },
        icon: { type: 'string', description: 'Emoji icon for create or set_icon.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: { title: 'Manage Library', readOnlyHint: false },
  },
  {
    name: 'lumir_manage_folder',
    description: 'Create (supports nested parentId), rename, move, or delete a folder inside a library.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'rename', 'move', 'delete'] },
        libraryId: { type: 'string', description: 'Owner library ID.' },
        folderId: { type: 'string', description: 'Required for rename, move, delete.' },
        title: { type: 'string', description: 'Required for create, rename.' },
        parentId: { type: ['string', 'null'], description: 'Parent folder ID for create or move (null = library root).' },
      },
      required: ['action', 'libraryId'],
      additionalProperties: false,
    },
    annotations: { title: 'Manage Folder', readOnlyHint: false },
  },

  // -------------------------------------------------------------------------
  // 5. Spatial Views: Whiteboard, Mind Map, Kanban, Assemble
  // -------------------------------------------------------------------------
  {
    name: 'lumir_list_views',
    description: 'List spatial views (board, mindmap, kanban, pdf), optionally filtered by libraryId or viewType.',
    inputSchema: {
      type: 'object',
      properties: {
        libraryId: { type: 'string' },
        viewType: { type: 'string', enum: ['board', 'mindmap', 'kanban', 'pdf'] },
      },
      additionalProperties: false,
    },
    annotations: { title: 'List Views', readOnlyHint: true },
  },
  {
    name: 'lumir_get_view',
    description:
      'Get full structured content of a spatial view: sections/cards/edges for whiteboards, full branch tree & cards for mind maps, columns & todos for kanbans, page excerpts for PDFs. Optionally includes assembled Markdown.',
    inputSchema: {
      type: 'object',
      properties: {
        viewId: { type: 'string', description: 'Target view ID.' },
        includeAssembledMarkdown: { type: 'boolean', default: false },
      },
      required: ['viewId'],
      additionalProperties: false,
    },
    annotations: { title: 'Get View Details', readOnlyHint: true },
  },
  {
    name: 'lumir_create_view',
    description:
      'Create a new spatial view (whiteboard, mind map, or kanban) inside a library, with optional kanban columns/todoColumns and optional immediate openInUi.',
    inputSchema: {
      type: 'object',
      properties: {
        libraryId: { type: 'string', description: 'Owner library ID.' },
        title: { type: 'string', description: 'View title.' },
        viewType: { type: 'string', enum: ['board', 'mindmap', 'kanban'] },
        folderId: { type: ['string', 'null'] },
        columns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional custom column names when viewType="kanban".',
        },
        todoColumns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subset of column names to mark as checkable todo columns when viewType="kanban".',
        },
        openInUi: { type: 'boolean', default: false },
      },
      required: ['libraryId', 'title', 'viewType'],
      additionalProperties: false,
    },
    annotations: { title: 'Create Spatial View', readOnlyHint: false },
  },
  {
    name: 'lumir_manage_view',
    description:
      'Rename a view, move a view to another folder/library, delete a view, or convert between whiteboard and mind map (board_to_mindmap / mindmap_to_board).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['rename', 'move', 'delete', 'board_to_mindmap', 'mindmap_to_board'],
        },
        viewId: { type: 'string' },
        title: { type: 'string', description: 'New title for action="rename".' },
        folderId: { type: ['string', 'null'], description: 'Target folder ID for action="move".' },
        targetLibraryId: { type: 'string', description: 'Optional target library ID for action="move".' },
        openInUi: { type: 'boolean', default: false, description: 'Open converted view in UI.' },
      },
      required: ['action', 'viewId'],
      additionalProperties: false,
    },
    annotations: { title: 'Manage View', readOnlyHint: false },
  },
  {
    name: 'lumir_mount_cards_to_view',
    description:
      'Mount one or more existing cards onto a whiteboard (with optional x/y/sectionId), mind map (parentItemId branch), or kanban (columnKey). Single source of truth: cards are referenced, not copied.',
    inputSchema: {
      type: 'object',
      properties: {
        viewId: { type: 'string' },
        mounts: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              cardId: { type: 'string' },
              sectionId: { type: ['string', 'null'], description: 'Board section ID.' },
              parentItemId: { type: ['string', 'null'], description: 'Mindmap branch node ID.' },
              columnKey: { type: 'string', description: 'Kanban column name.' },
              x: { type: 'number', description: 'Board X coordinate.' },
              y: { type: 'number', description: 'Board Y coordinate.' },
            },
            required: ['cardId'],
            additionalProperties: false,
          },
        },
      },
      required: ['viewId', 'mounts'],
      additionalProperties: false,
    },
    annotations: { title: 'Mount Cards to View', readOnlyHint: false },
  },
  {
    name: 'lumir_unmount_view_items',
    description: 'Remove mounted card references (ViewCardItem IDs) from views without deleting the underlying cards.',
    inputSchema: {
      type: 'object',
      properties: {
        itemIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['itemIds'],
      additionalProperties: false,
    },
    annotations: { title: 'Unmount View Items', readOnlyHint: false },
  },
  {
    name: 'lumir_board_ops',
    description:
      'Execute one or more atomic whiteboard operations (create/rename/update/delete sections, mount/move/style cards, add/update/remove labeled edges, tidy layouts). Supports `tempId` on create_section / mount_card so later ops in the same batch can reference them via `$tempId`!',
    inputSchema: {
      type: 'object',
      properties: {
        viewId: { type: 'string', description: 'Target whiteboard view ID.' },
        ops: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: [
                  'create_section',
                  'rename_section',
                  'update_section',
                  'delete_section',
                  'mount_card',
                  'move_item',
                  'update_card_item',
                  'add_edge',
                  'update_edge',
                  'remove_edge',
                  'tidy_section',
                  'tidy_items',
                  'set_locked',
                ],
              },
              tempId: { type: 'string', description: 'Optional temporary alias for newly created section/item, referenced later as "$alias".' },
              sectionId: { type: ['string', 'null'] },
              parentItemId: { type: ['string', 'null'] },
              itemId: { type: 'string' },
              itemIds: { type: 'array', items: { type: 'string' } },
              cardId: { type: 'string' },
              title: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: ['number', 'null'] },
              height: { type: 'number' },
              color: { type: 'string', enum: ['slate', 'indigo', 'emerald', 'amber', 'rose'] },
              locked: { type: 'boolean' },
              collapsed: { type: 'boolean' },
              displayMode: { type: 'string', enum: ['folded', 'compact', 'full'] },
              fromItemId: { type: 'string' },
              toItemId: { type: 'string' },
              fromAnchor: { type: 'string', enum: ['top', 'right', 'bottom', 'left'] },
              toAnchor: { type: 'string', enum: ['top', 'right', 'bottom', 'left'] },
              edgeId: { type: 'string' },
              label: { type: ['string', 'null'] },
              tidyMode: { type: 'string', enum: ['grid', 'row', 'column'] },
            },
            required: ['op'],
            additionalProperties: false,
          },
        },
        openInUi: { type: 'boolean', default: false },
      },
      required: ['viewId', 'ops'],
      additionalProperties: false,
    },
    annotations: { title: 'Whiteboard Batch Ops', readOnlyHint: false },
  },
  {
    name: 'lumir_mindmap_ops',
    description:
      'Execute one or more atomic mind map operations (add/rename/delete/move/collapse/style nodes, mount/move cards onto branches, set layout & global theme style). Supports `tempId` on add_node so entire nested trees can be constructed in one call via `$tempId`!',
    inputSchema: {
      type: 'object',
      properties: {
        viewId: { type: 'string', description: 'Target mindmap view ID.' },
        ops: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: [
                  'add_node',
                  'rename_node',
                  'delete_node',
                  'move_node',
                  'toggle_collapse',
                  'style_node',
                  'mount_card',
                  'move_card_to_node',
                  'set_layout',
                  'set_style',
                ],
              },
              tempId: { type: 'string', description: 'Temporary alias for add_node, referenced later as "$alias".' },
              nodeId: { type: 'string' },
              parentItemId: { type: ['string', 'null'], description: 'Parent node ID (omit or pass null to attach to root node in add_node).' },
              targetParentId: { type: 'string' },
              targetNodeId: { type: 'string' },
              beforeNodeId: { type: ['string', 'null'] },
              beforeItemId: { type: ['string', 'null'] },
              itemId: { type: 'string' },
              cardId: { type: 'string' },
              title: { type: 'string' },
              collapsed: { type: 'boolean' },
              color: { type: ['string', 'null'], enum: ['indigo', 'amber', 'emerald', 'rose', 'slate', null] },
              shape: { type: ['string', 'null'], enum: ['rounded', 'pill', 'rect', 'underline', null] },
              fontSize: { type: ['string', 'null'], enum: ['sm', 'md', 'lg', null] },
              bold: { type: 'boolean' },
              italic: { type: 'boolean' },
              strike: { type: 'boolean' },
              marker: {
                type: ['string', 'null'],
                enum: ['star', 'p1', 'p2', 'p3', 'alert', 'question', 'check', null],
              },
              layout: {
                type: 'string',
                enum: ['mindmap', 'logic', 'logic_left', 'org', 'tree', 'timeline'],
              },
              style: {
                type: 'object',
                description: 'Global mindmap style patch (theme, lineStyle, lineWidth, bgPattern, bgColor, density, rainbowBranches, autoNumbering, etc.).',
                additionalProperties: true,
              },
            },
            required: ['op'],
            additionalProperties: false,
          },
        },
        openInUi: { type: 'boolean', default: false },
      },
      required: ['viewId', 'ops'],
      additionalProperties: false,
    },
    annotations: { title: 'Mind Map Batch Ops', readOnlyHint: false },
  },
  {
    name: 'lumir_kanban_ops',
    description:
      'Execute one or more atomic kanban operations: add/rename/remove columns, mark todo columns, move cards between columns, create quick todo cards, or toggle todo completion.',
    inputSchema: {
      type: 'object',
      properties: {
        viewId: { type: 'string', description: 'Target kanban view ID.' },
        ops: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: [
                  'add_column',
                  'rename_column',
                  'remove_column',
                  'set_column_kind',
                  'mount_card',
                  'move_card',
                  'add_todo',
                  'toggle_todo',
                ],
              },
              columnKey: { type: 'string' },
              title: { type: 'string' },
              kind: { type: ['string', 'null'], enum: ['todo', null] },
              cardId: { type: 'string' },
              itemId: { type: 'string' },
              beforeItemId: { type: ['string', 'null'] },
            },
            required: ['op'],
            additionalProperties: false,
          },
        },
        openInUi: { type: 'boolean', default: false },
      },
      required: ['viewId', 'ops'],
      additionalProperties: false,
    },
    annotations: { title: 'Kanban Batch Ops', readOnlyHint: false },
  },
  {
    name: 'lumir_assemble_view',
    description:
      'Assemble a spatial view (board, mindmap, kanban, or pdf) into a clean linear Markdown document in visual order, and optionally save it as a new note card.',
    inputSchema: {
      type: 'object',
      properties: {
        viewId: { type: 'string', description: 'Source view ID.' },
        saveAsCard: {
          type: 'boolean',
          default: false,
          description: 'If true, creates a new note card containing the assembled document in the same library.',
        },
        cardTitle: { type: 'string', description: 'Optional custom title when saveAsCard=true.' },
        openInUi: { type: 'boolean', default: false },
      },
      required: ['viewId'],
      additionalProperties: false,
    },
    annotations: { title: 'Assemble View to Document', readOnlyHint: false },
  },
  {
    name: 'lumir_get_pdf_text',
    description:
      'Read extracted per-page text of a PDF view in Lumir. Supports page range (`startPage`..`endPage`) or keyword search (`query`) inside the PDF so you can summarize, excerpt, or turn PDF papers into notes/mindmaps/boards.',
    inputSchema: {
      type: 'object',
      properties: {
        viewId: { type: 'string', description: 'Target PDF view ID.' },
        startPage: { type: 'integer', minimum: 1, description: '1-based start page (default: 1).' },
        endPage: { type: 'integer', minimum: 1, description: '1-based end page (default: startPage + 9).' },
        query: { type: 'string', description: 'Optional case-insensitive keyword filter across all pages.' },
      },
      required: ['viewId'],
      additionalProperties: false,
    },
    annotations: { title: 'Read PDF View Text', readOnlyHint: true },
  },
  {
    name: 'lumir_import_markdown',
    description:
      'Bulk import a multi-section Markdown document by splitting on `# ` H1 headings into multiple cards in Lumir.',
    inputSchema: {
      type: 'object',
      properties: {
        markdown: { type: 'string', description: 'Markdown text to split and import.' },
        fileName: { type: 'string', description: 'Optional source filename fallback title.' },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
    annotations: { title: 'Bulk Import Markdown', readOnlyHint: false },
  },
  {
    name: 'lumir_sync_webdav',
    description: 'Trigger an immediate incremental WebDAV cloud sync (requires Vault + WebDAV configured in desktop mode).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { title: 'Sync WebDAV Now', readOnlyHint: false },
  },
];
