/**
 * 桌面命令与全局搜索面板（Ctrl+K / ⌘K，640px）：
 * - 同时搜索卡片 / 主库 / 视图 / 导图分支 / #标签 与 桌面快捷命令；
 * - 完整键盘导航：无论是否输入关键词，均可使用 ↑ / ↓ 选择、Enter 执行、Esc 关闭；
 * - 点击卡片默认在右侧伴随编辑栏打开（不打断工作台上下文），Shift+Enter 全屏聚焦编辑；
 * - 未命中或输入问题时支持一键交由 Lumir AI 全库检索作答。
 */

import { isShortcutCommandVisible } from '@lumir/core/domain/modules';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useCaptureDraft } from '@/app/store';
import {
  OPEN_AI_GARDENER_EVENT,
  OPEN_NOTE_TEMPLATES_EVENT,
  OPEN_WEB_CLIPPER_EVENT,
  type OpenAiGardenerDetail,
  type OpenNoteTemplatesDetail,
  type OpenWebClipperDetail,
} from '@/app/events';
import { Icon, type IconName } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { EmptyState, cn } from '@/components/ui';
import { cleanPreviewText } from '@lumir/core/domain/richdoc';
import {
  selectFolderPath,
  selectSearchResults,
  selectTagCounts,
  selectViewNodes,
  type SearchResult,
} from '@lumir/core/domain/selectors';
import { recentCards } from '@lumir/core/domain/ops';
import { dayKeyOfTimestamp, formatReadableDate } from '@lumir/core/lib/date';
import { modShiftShortcut, modShortcut } from '@lumir/core/lib/platform';
import { UNCATEGORIZED_LIB_ID, cardLabel, isAiCard, type ViewType } from '@lumir/core/domain/types';
import { getActiveModuleCommands } from '@/modules/registry';
import { useI18n } from '@/i18n';

function viewIcon(type: ViewType): IconName {
  if (type === 'board') return 'board';
  if (type === 'kanban') return 'kanban';
  if (type === 'pdf') return 'pdf';
  return 'mindmap';
}

function resolveNodeId(
  nodes: readonly { id: string; title: string }[],
  matched: { nodeItemId?: string | null; nodeTitle?: string },
): string | null {
  if (matched.nodeItemId) return matched.nodeItemId;
  if (!matched.nodeTitle) return null;
  return nodes.find((node) => node.title === matched.nodeTitle)?.id ?? null;
}

type CommandCategory = 'frequent' | 'create' | 'navigate' | 'system';

interface QuickCommand {
  id: string;
  label: string;
  keywords: string;
  icon: IconName;
  category?: CommandCategory;
  shortcut?: string;
  run: () => void;
}

const COMMAND_CATEGORY_META: ReadonlyArray<{ id: CommandCategory; zh: string; en: string }> = [
  { id: 'frequent', zh: '高频操作', en: 'Frequent' },
  { id: 'create', zh: '创建与导入', en: 'Create & Import' },
  { id: 'navigate', zh: '导航与视图', en: 'Navigate & Views' },
  { id: 'system', zh: '布局与偏好', en: 'Layout & System' },
];

function commandCategoryOf(cmd: QuickCommand): CommandCategory {
  if (cmd.category) return cmd.category;
  if (['cmd-daily-note', 'cmd-capture', 'cmd-ai', 'cmd-tasks-hub', 'cmd-fsrs-review', 'cmd-ai-gardener'].includes(cmd.id)) {
    return 'frequent';
  }
  if (
    cmd.id.startsWith('cmd-new') ||
    cmd.id === 'cmd-note-templates' ||
    cmd.id === 'cmd-web-clipper' ||
    cmd.id === 'cmd-import-pdf' ||
    cmd.id === 'cmd-export' ||
    cmd.id === 'cmd-flashcards' ||
    cmd.id === 'cmd-formula' ||
    cmd.id === 'cmd-matrix' ||
    cmd.id === 'cmd-vram'
  ) {
    return 'create';
  }
  if (
    cmd.id === 'cmd-start' ||
    cmd.id === 'cmd-calendar' ||
    cmd.id === 'cmd-inbox' ||
    cmd.id === 'cmd-ai-workbench' ||
    cmd.id === 'cmd-review' ||
    cmd.id === 'cmd-graph' ||
    cmd.id === 'cmd-trash' ||
    cmd.id.startsWith('cmd-module-')
  ) {
    return 'navigate';
  }
  return 'system';
}

export function SearchPalette() {
  const { state } = useApp();
  if (!state.ui.searchOpen) return null;
  return <SearchPaletteInner />;
}

const SEARCH_OPERATORS: ReadonlyArray<{ token: string; label: string; desc: string }> = [
  { token: 'has:open ', label: '未完成待办', desc: 'has:open' },
  { token: 'is:pinned ', label: '置顶', desc: 'is:pinned' },
  { token: 'is:orphan ', label: '未上板孤卡', desc: 'is:orphan' },
  { token: 'is:ai ', label: 'AI 卡片', desc: 'is:ai' },
  { token: 'has:link ', label: '含双链', desc: 'has:link' },
  { token: 'folder:', label: '按文件夹', desc: 'folder:名称' },
  { token: 'title:', label: '仅标题/别名', desc: 'title:关键词' },
  { token: '//i ', label: '正则检索', desc: '/regex/i' },
];

function SearchPaletteInner() {
  const { state, actions, view } = useApp();
  const { lang, t } = useI18n();
  const { setCaptureText } = useCaptureDraft();
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [activeIndex, setActiveIndex] = useState(0);
  const [operatorsOpen, setOperatorsOpen] = useState(false);
  const [managingTags, setManagingTags] = useState(false);
  const [showAllTags, setShowAllTags] = useState(false);
  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteTag, setConfirmDeleteTag] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const db = state.db;

  useEffect(() => {
    setQuery('');
    setActiveIndex(0);
    setManagingTags(false);
    setShowAllTags(false);
    setRenamingTag(null);
    setRenameDraft('');
    setConfirmDeleteTag(null);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, []);

  const commands: QuickCommand[] = useMemo(
    () => ([
      {
        id: 'cmd-start',
        label: t('前往起始页', 'Go to Home'),
        keywords: '起始页 首页 start home',
        icon: 'compass',
        run: () => actions.openStartPage(),
      },
      {
        id: 'cmd-daily-note',
        label: t('打开 / 创建今日日记', 'Open Today’s Daily Note'),
        keywords: '每日 日记 今日 daily note journal today',
        icon: 'calendar',
        shortcut: 'Alt+D',
        run: () => actions.openDailyNote(),
      },
      {
        id: 'cmd-note-templates',
        label: t('从模板新建笔记…', 'New Note from Template…'),
        keywords: '模板 笔记 会议 论文 复盘 rfc template daily meeting paper',
        icon: 'layers',
        run: () => {
          const libId = state.ui.route.kind === 'library' ? state.ui.route.libraryId : undefined;
          const folderId = state.ui.route.kind === 'library' ? (state.ui.route.folderId ?? null) : null;
          window.dispatchEvent(
            new CustomEvent<OpenNoteTemplatesDetail>(OPEN_NOTE_TEMPLATES_EVENT, {
              detail: { mode: 'create', libraryId: libId, folderId },
            }),
          );
        },
      },
      {
        id: 'cmd-ai-gardener',
        label: t('打开 AI 知识园丁（知识体检）', 'Open AI Knowledge Gardener'),
        keywords: 'ai 知识 园丁 体检 孤岛 重复 收集箱 moc gardener health orphan duplicate',
        icon: 'sparkles',
        run: () => {
          const libId = state.ui.route.kind === 'library' ? state.ui.route.libraryId : null;
          window.dispatchEvent(
            new CustomEvent<OpenAiGardenerDetail>(OPEN_AI_GARDENER_EVENT, {
              detail: { libraryId: libId },
            }),
          );
        },
      },
      ...(db.prefs.enableTasksHub === true
        ? [
            {
              id: 'cmd-tasks-hub',
              label: t('打开全局待办中心', 'Open Tasks Hub'),
              keywords: '待办 任务 清单 截止 tasks todo checklist hub',
              icon: 'todo' as IconName,
              run: () => actions.openTasksHub(),
            },
          ]
        : []),
      ...(db.prefs.enableFlashcardsReview === true
        ? [
            {
              id: 'cmd-fsrs-review',
              label: t('打开 FSRS 间隔复习队列', 'Open FSRS Flashcard Review'),
              keywords: '复习 抽认卡 记忆曲线 间隔重复 fsrs anki flashcards review',
              icon: 'flip' as IconName,
              run: () => actions.openFlashcardsReview(),
            },
          ]
        : []),
      ...(db.prefs.enableCalendarView === true
        ? [
            {
              id: 'cmd-calendar',
              label: t('打开日历视图', 'Open Calendar View'),
              keywords: '日历 月历 周历 日记 截止 calendar month week schedule',
              icon: 'calendar' as IconName,
              run: () => actions.openCalendarView(),
            },
          ]
        : []),
      {
        id: 'cmd-web-clipper',
        label: t('网页剪藏（URL / HTML 入库）', 'Web Clipper (Save URL / HTML)'),
        keywords: '网页 剪藏 抓取 url html 文章 web clipper save',
        icon: 'globe',
        run: () => {
          const libId = state.ui.route.kind === 'library' ? state.ui.route.libraryId : undefined;
          window.dispatchEvent(
            new CustomEvent<OpenWebClipperDetail>(OPEN_WEB_CLIPPER_EVENT, {
              detail: { libraryId: libId },
            }),
          );
        },
      },
      {
        id: 'cmd-capture',
        label: t('新建随手记', 'New Quick Capture'),
        keywords: '新建 随手记 记一条 capture new note',
        icon: 'plus',
        shortcut: modShortcut('N'),
        run: () => actions.setCaptureSheetOpen(true),
      },
      {
        id: 'cmd-new-board',
        label: t('新建自由白板', 'New Whiteboard'),
        keywords: '新建 白板 自由画布 new whiteboard board canvas',
        icon: 'board',
        run: () => {
          const libId = state.ui.route.kind === 'library' ? state.ui.route.libraryId : null;
          actions.createQuickView('board', libId ? { libraryId: libId } : undefined);
        },
      },
      {
        id: 'cmd-split-pane',
        label: state.ui.splitPane
          ? t('关闭分屏对照', 'Close Split View')
          : t('开启双栏分屏对照', 'Open Split View'),
        keywords: '分屏 对比 左右 上下 split pane dual view',
        icon: 'columns',
        shortcut: `${modShortcut('⇧L')}`,
        run: () => {
          if (state.ui.splitPane) {
            actions.closeSplitPane('primary');
          } else {
            actions.openSplitPane('horizontal');
          }
        },
      },
      ...(state.ui.splitPane
        ? [
            {
              id: 'cmd-split-swap',
              label: t('互换分屏窗格', 'Swap Split Panes'),
              keywords: '分屏 互换 交换 swap split panes',
              icon: 'swap' as IconName,
              shortcut: 'Alt+Shift+S',
              run: () => actions.swapSplitPanes(),
            },
            {
              id: 'cmd-split-direction',
              label:
                state.ui.splitPane.direction === 'horizontal'
                  ? t('切为上下分屏', 'Switch to Vertical Split')
                  : t('切为左右分屏', 'Switch to Horizontal Split'),
              keywords: '分屏 方向 左右 上下 vertical horizontal split',
              icon: (state.ui.splitPane.direction === 'horizontal' ? 'rows' : 'columns') as IconName,
              run: () =>
                actions.setSplitDirection(
                  state.ui.splitPane?.direction === 'horizontal' ? 'vertical' : 'horizontal',
                ),
            },
          ]
        : []),
      {
        id: 'cmd-toggle-lang',
        label: t('切换界面语言 (中/EN)', 'Switch Language (ZH/EN)'),
        keywords: '语言 英文 中文 english chinese language i18n',
        icon: 'globe',
        run: () => actions.setLanguage(lang === 'en' ? 'zh' : 'en'),
      },
      {
        id: 'cmd-inbox',
        label: t('打开收集箱', 'Open Inbox'),
        keywords: '待归库 收集箱 未归类 整理 inbox triage',
        icon: 'inbox',
        run: () => actions.openInbox(),
      },
      {
        id: 'cmd-ai',
        label: t('打开 Lumir AI 伴随栏', 'Open Lumir AI Side Pane'),
        keywords: 'ai lumir 晶体 对话 助手 assistant chat',
        icon: 'sparkles',
        shortcut: modShortcut('J'),
        run: () => actions.openAiSheet(),
      },
      {
        id: 'cmd-ai-workbench',
        label: t('打开 Lumir AI 独立工作台', 'Open Lumir AI Workbench'),
        keywords: 'ai workbench 工作台 深度研究 对话历史',
        icon: 'sparkles',
        run: () => actions.openAiWorkbench(),
      },
      {
        id: 'cmd-import-pdf',
        label: t('导入 PDF 论文阅读空间…', 'Import PDF Paper…'),
        keywords: '导入 pdf 论文 paper 阅读 批注 import',
        icon: 'pdf',
        run: () => {
          if (view.currentVaultId === UNCATEGORIZED_LIB_ID && view.userLibraries[0]) {
            actions.selectVault(view.userLibraries[0].id);
          }
          actions.openNewViewSheet('pdf');
        },
      },
      ...getActiveModuleCommands(state.db.prefs).map((cmd) => ({
        id: cmd.id,
        label: cmd.label,
        keywords: cmd.keywords,
        icon: cmd.icon,
        run: () =>
          cmd.run({
            openModuleView: actions.openModuleView,
            createInteractiveCard: (preset) => actions.createInteractiveCard(preset),
          }),
      })),
      {
        id: 'cmd-extensions',
        label: t('管理功能扩展模块…', 'Manage Extensions…'),
        keywords: '扩展 插件 模块 开关 自定义卡片 extensions plugins modules',
        icon: 'puzzle' as IconName,
        run: () => actions.openSettingsSection('extensions'),
      },
      {
        id: 'cmd-new-lib',
        label: t('新建主库…', 'New Library…'),
        keywords: '新建 主库 知识库 library create',
        icon: 'library',
        run: () => actions.openNewLibrarySheet(false),
      },
      ...(db.prefs.enableDailyReview === true
        ? [
            {
              id: 'cmd-review',
              label: t('打开每日复盘', 'Open Daily Review'),
              keywords: '每日 复盘 热力图 review calendar',
              icon: 'calendar' as IconName,
              run: () => actions.setActiveTab('me'),
            },
          ]
        : []),
      ...(state.ui.focusedFolder
        ? [
            {
              id: 'cmd-exit-focus-folder',
              label: t('退出文件夹聚焦（返回全部主库）', 'Exit Folder Focus'),
              keywords: '退出 聚焦 取消 文件夹 目录树 exit unfocus focus folder',
              icon: 'target' as IconName,
              run: () => actions.clearFocusedFolder(),
            },
          ]
        : []),
      {
        id: 'cmd-sidebar',
        label: state.ui.desktopSidebarOpen ? t('收起左侧边栏', 'Hide Sidebar') : t('展开左侧边栏', 'Show Sidebar'),
        keywords: '侧边栏 折叠 展开 sidebar toggle',
        icon: 'sidebar',
        shortcut: modShortcut('\\'),
        run: () => actions.toggleDesktopSidebar(),
      },
      {
        id: 'cmd-export',
        label: t('导入 / 导出中心…', 'Import / Export…'),
        keywords: '导入 导出 备份 markdown json share export import',
        icon: 'share',
        run: () => actions.openShare({}),
      },
      ...(db.prefs.enableKnowledgeAtlas === true
        ? [
            {
              id: 'cmd-atlas',
              label: t('打开知识地图（语义缩放与关系拓扑）', 'Open Knowledge Atlas'),
              keywords: '知识地图 知识图谱 思维地图 地图 语义缩放 关系网络 拓扑 atlas map graph',
              icon: 'map' as IconName,
              run: () => actions.openKnowledgeAtlas(),
            },
          ]
        : []),
      {
        id: 'cmd-theme',
        label:
          state.db.prefs.themeMode === 'dark'
            ? t('切换为浅色档案纸主题', 'Switch to Light Paper Theme')
            : t('切换为墨夜深色主题', 'Switch to Dark Theme'),
        keywords: '主题 深色 浅色 暗黑 夜间 护眼 theme dark light sepia',
        icon: state.db.prefs.themeMode === 'dark' ? 'sun' : 'moon',
        run: () =>
          actions.setThemeMode(state.db.prefs.themeMode === 'dark' ? 'light' : 'dark'),
      },
      {
        id: 'cmd-trash',
        label: t('打开回收站', 'Open Trash'),
        keywords: '回收站 恢复 删除 trash recycle bin restore',
        icon: 'trash',
        run: () => actions.openTrashView(),
      },
      {
        id: 'cmd-undo',
        label: t('撤销上一步操作', 'Undo'),
        keywords: '撤销 undo',
        icon: 'undo',
        shortcut: modShortcut('Z'),
        run: () => actions.undo(),
      },
      {
        id: 'cmd-redo',
        label: t('重做下一步操作', 'Redo'),
        keywords: '重做 恢复 redo',
        icon: 'redo',
        shortcut: modShiftShortcut('Z'),
        run: () => actions.redo(),
      },
      {
        id: 'cmd-settings',
        label: t('打开偏好设置', 'Open Preferences'),
        keywords: '设置 偏好 字体 模型 api settings preferences',
        icon: 'settings',
        shortcut: modShortcut(','),
        run: () => actions.openSettings(),
      },
    ] satisfies QuickCommand[]).filter(command => isShortcutCommandVisible(db.prefs, command.id)),
    [
      actions,
      lang,
      state.ui.desktopSidebarOpen,
      state.ui.focusedFolder,
      state.ui.route,
      state.ui.splitPane,
      state.db.prefs,
      t,
      view.currentVaultId,
      view.userLibraries,
    ],
  );

  const trimmedQuery = deferredQuery.trim();
  const commandOnlyMode = trimmedQuery.startsWith('>');
  const effectiveQuery = commandOnlyMode ? trimmedQuery.slice(1).trim() : trimmedQuery;

  const groupedCommands = useMemo(() => {
    const groups = new Map<CommandCategory, QuickCommand[]>();
    for (const meta of COMMAND_CATEGORY_META) groups.set(meta.id, []);
    for (const cmd of commands) {
      groups.get(commandCategoryOf(cmd))!.push(cmd);
    }
    return COMMAND_CATEGORY_META
      .map((meta) => ({ ...meta, items: groups.get(meta.id) ?? [] }))
      .filter((g) => g.items.length > 0);
  }, [commands]);

  const orderedAllCommands = useMemo(
    () => groupedCommands.flatMap((g) => g.items),
    [groupedCommands],
  );

  const matchedCommands = useMemo(() => {
    if (!trimmedQuery) return orderedAllCommands;
    const q = effectiveQuery.toLowerCase();
    if (!q) return orderedAllCommands;
    return orderedAllCommands.filter(
      (cmd) => cmd.label.toLowerCase().includes(q) || cmd.keywords.toLowerCase().includes(q),
    );
  }, [orderedAllCommands, trimmedQuery, effectiveQuery]);

  const results = useMemo(
    () => (trimmedQuery && !commandOnlyMode ? selectSearchResults(db, trimmedQuery, 20) : []),
    [db, trimmedQuery, commandOnlyMode],
  );
  const recent = useMemo(() => recentCards(db, 5), [db]);
  const allTags = useMemo(() => selectTagCounts(db), [db]);
  const tagQueryMode = trimmedQuery.startsWith('#');
  const tagFilterTerm = tagQueryMode ? trimmedQuery.slice(1).trim().toLowerCase() : '';
  const visibleTags = useMemo(() => {
    const filtered = tagQueryMode && tagFilterTerm
      ? allTags.filter((item) => item.tag.toLowerCase().includes(tagFilterTerm))
      : allTags;
    if (managingTags || tagQueryMode || showAllTags) return filtered;
    return filtered.slice(0, 10);
  }, [allTags, managingTags, tagQueryMode, tagFilterTerm, showAllTags]);

  const commitTagRename = () => {
    if (!renamingTag) return;
    const prev = renamingTag;
    const next = renameDraft.trim().replace(/^#+/, '');
    setRenamingTag(null);
    setRenameDraft('');
    if (next && next !== prev) {
      actions.renameTag(prev, next);
    }
  };

  // 键盘可选项统一打平，空查询与有查询均可流畅 ↑↓ + Enter
  const selectableCount = trimmedQuery
    ? results.length + matchedCommands.length
    : recent.length + matchedCommands.length;

  useEffect(() => {
    setActiveIndex(0);
  }, [deferredQuery]);

  const close = () => actions.closeSearch();

  const libraryOf = (libraryId: string) => view.libraries.find((library) => library.id === libraryId);
  const libraryTitleOf = (libraryId: string) => {
    const lib = libraryOf(libraryId);
    if (!lib || lib.isSystem) return t('收集箱', 'Inbox');
    return lib.title;
  };

  const openCard = (result: Extract<SearchResult, { kind: 'card' }>, peek = false) => {
    const matched = result.matchedView;
    if (!matched) {
      actions.openVaultCards(result.card.libraryId);
      actions.openEditor(result.card.id, peek ? 'peek' : 'full');
      return;
    }
    if (peek) {
      actions.openView(matched.view.id);
      if (matched.view.viewType === 'mindmap') {
        const nodeId = resolveNodeId(
          matched.nodeTitle || matched.nodeItemId ? selectViewNodes(db, matched.view.id) : [],
          matched,
        );
        if (nodeId) actions.selectViewNode(nodeId);
      }
      actions.openEditor(result.card.id, 'peek');
      return;
    }
    actions.openEditor(result.card.id, 'full');
  };

  const openResultInSplit = (result: SearchResult) => {
    if (result.kind === 'card') {
      actions.openSplitPane('horizontal', { kind: 'doc', cardId: result.card.id });
    } else if (result.kind === 'library') {
      actions.openSplitPane('horizontal', {
        kind: 'library',
        libraryId: result.library.id,
        folderId: null,
        tab: 'notes',
      });
    } else if (result.kind === 'view') {
      actions.openSplitPane('horizontal', {
        kind: 'view',
        viewId: result.view.id,
        mode: 'canvas',
      });
    } else if (result.kind === 'node') {
      actions.openSplitPane('horizontal', {
        kind: 'view',
        viewId: result.view.id,
        mode: 'canvas',
      });
      actions.selectViewNode(result.node.id);
    } else {
      actions.setTagFilter(result.tag, { global: true });
    }
    close();
  };

  const openResult = (result: SearchResult, mode: 'default' | 'peek' | 'split' = 'default') => {
    if (mode === 'split') {
      openResultInSplit(result);
      return;
    }
    const peek = mode === 'peek';
    if (result.kind === 'card') {
      openCard(result, peek);
    } else if (result.kind === 'tag') {
      actions.setTagFilter(result.tag, { global: true });
    } else if (result.kind === 'library') {
      actions.openLibraryHub(result.library.id);
    } else if (result.kind === 'view') {
      actions.openView(result.view.id);
    } else {
      actions.openView(result.view.id);
      actions.selectViewNode(result.node.id);
    }
    close();
  };

  const runCommand = (cmd: QuickCommand) => {
    close();
    cmd.run();
  };

  const captureQueryAsIdea = () => {
    if (!trimmedQuery) return;
    setCaptureText(trimmedQuery);
    close();
    actions.sendCapture({ libraryId: UNCATEGORIZED_LIB_ID, folderId: null });
  };

  const askAiWithQuery = () => {
    if (!trimmedQuery) return;
    close();
    actions.openAiSheet({
      scope: 'all',
      initialPrompt: trimmedQuery,
      autoSend: true,
    });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (renamingTag) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setRenamingTag(null);
        setRenameDraft('');
      }
      return;
    }
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (selectableCount > 0) {
        setActiveIndex((index) => (index + 1) % selectableCount);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (selectableCount > 0) {
        setActiveIndex((index) => (index - 1 + selectableCount) % selectableCount);
      }
      return;
    }
    if (event.key === 'j' && (event.metaKey || event.ctrlKey) && query.trim()) {
      event.preventDefault();
      const liveQ = query.trim();
      close();
      actions.openAiSheet({
        scope: 'all',
        initialPrompt: liveQ,
        autoSend: true,
      });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // Lumir 2.0 统一法则：Enter 打开沉浸文档页；Ctrl/⌘+Enter 分屏打开；Alt+Enter (⌥↵) 或 Shift+Enter 强制右侧伴随预览
      const openSplit = event.metaKey || event.ctrlKey;
      const openPeek = !openSplit && (event.altKey || event.shiftKey);
      const openMode: 'default' | 'peek' | 'split' = openSplit ? 'split' : openPeek ? 'peek' : 'default';
      const liveQuery = query.trim();
      const liveCmdOnly = liveQuery.startsWith('>');
      const liveEffectiveQ = liveCmdOnly ? liveQuery.slice(1).trim() : liveQuery;
      const isStale = liveQuery !== trimmedQuery;
      const effResults = isStale
        ? (liveQuery && !liveCmdOnly ? selectSearchResults(db, liveQuery, 20) : [])
        : results;
      const effCommands = isStale
        ? (liveQuery
            ? (liveEffectiveQ
                ? orderedAllCommands.filter((cmd) => {
                    const q = liveEffectiveQ.toLowerCase();
                    return cmd.label.toLowerCase().includes(q) || cmd.keywords.toLowerCase().includes(q);
                  })
                : orderedAllCommands)
            : orderedAllCommands)
        : matchedCommands;
      const effIndex = isStale ? 0 : activeIndex;

      if (liveQuery) {
        if (effIndex < effResults.length && effResults[effIndex]) {
          openResult(effResults[effIndex], openMode);
          return;
        }
        const cmdIdx = effIndex - effResults.length;
        if (cmdIdx >= 0 && effCommands[cmdIdx]) {
          runCommand(effCommands[cmdIdx]);
          return;
        }
        if (effResults.length === 0 && effCommands.length === 0) {
          close();
          actions.openAiSheet({
            scope: 'all',
            initialPrompt: liveQuery,
            autoSend: true,
          });
        }
      } else {
        if (effIndex < recent.length && recent[effIndex]) {
          const card = recent[effIndex];
          if (openSplit) {
            actions.openSplitPane('horizontal', { kind: 'doc', cardId: card.id });
          } else {
            if (openPeek) actions.openVaultCards(card.libraryId);
            actions.openEditor(card.id, openPeek ? 'peek' : 'full');
          }
          close();
          return;
        }
        const cmdIdx = effIndex - recent.length;
        if (cmdIdx >= 0 && effCommands[cmdIdx]) {
          runCommand(effCommands[cmdIdx]);
        }
      }
    }
  };

  return (
    <div className="fixed inset-0 z-[95] flex flex-col items-center pt-[min(11vh,96px)]">
      <button
        type="button"
        aria-label={t('关闭搜索', 'Close Search')}
        onClick={close}
        className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('全局命令与搜索', 'Search & Commands')}
        className="animate-drop-in relative z-10 w-[min(640px,calc(100vw-48px))] overflow-hidden rounded-2xl border border-line bg-surface shadow-dialog"
      >
        <div className="flex h-12 items-center gap-2.5 border-b border-line-soft px-4">
          <Icon name="search" className="h-[17px] w-[17px] shrink-0 text-ink-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('搜索卡片、主库、视图，或输入 > 浏览全部命令…', 'Search notes, libraries, views, or type > for commands…')}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-ink-900 outline-none placeholder:text-ink-400"
            aria-label={t('搜索卡片、主库、视图或执行命令', 'Search notes, libraries, views, or commands')}
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="press grid h-6 w-6 place-items-center rounded-md text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
            >
              <Icon name="close" className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setOperatorsOpen((prev) => !prev)}
            aria-expanded={operatorsOpen}
            title="高级检索算子（is:pinned / is:orphan / has:open / #标签）"
            className={cn(
              'press grid h-6 w-6 shrink-0 place-items-center rounded-md font-mono text-[11.5px] font-semibold transition-colors',
              operatorsOpen
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-400 hover:bg-black/[0.06] hover:text-ink-800',
            )}
          >
            ?
          </button>
          <kbd className="shrink-0 rounded border border-line bg-paper px-1.5 py-0.5 font-mono text-[10.5px] text-ink-400">
            {modShortcut('K')}
          </kbd>
        </div>

        {/* 高级检索算子折叠面板（点 ? 展开，不常驻挤占首屏） */}
        {operatorsOpen ? (
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-b border-line-soft bg-paper/55 px-3.5 py-2 animate-fade-in">
            {SEARCH_OPERATORS.map((op) => (
              <button
                key={op.token}
                type="button"
                onClick={() => {
                  setQuery((prev) => (prev ? `${prev.trimEnd()} ${op.token}` : op.token));
                  setOperatorsOpen(false);
                  inputRef.current?.focus();
                }}
                title={`按 ${op.desc} 筛选`}
                className="press inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line-soft bg-surface px-2 text-[11px] font-medium text-ink-600 transition-colors hover:border-accent-200 hover:bg-accent-50/70 hover:text-accent-700"
              >
                <span className="font-mono text-[10px] text-accent-600">{op.desc}</span>
                <span>{op.label}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="max-h-[min(62vh,480px)] overflow-y-auto p-2">
          {trimmedQuery ? (
            results.length === 0 && matchedCommands.length === 0 ? (
              <EmptyState
                className="py-8"
                title={t(`没有找到「${trimmedQuery}」`, `No results for "${trimmedQuery}"`)}
                description={t(
                  '还没有相关记录，可以直接记为新想法，或让 Lumir AI 在全库里语义找答。',
                  'No matching notes yet. Save it as a new note or ask Lumir AI.',
                )}
                action={
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={captureQueryAsIdea}
                      className="press inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink-900 px-3.5 text-[12.5px] font-medium text-white shadow-hairline hover:bg-ink-800"
                    >
                      <Icon name="plus" className="h-3.5 w-3.5" />
                      {t('记为新想法', 'Save as Note')}
                    </button>
                    <button
                      type="button"
                      onClick={askAiWithQuery}
                      className="press inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent-200 bg-accent-50 px-3.5 text-[12.5px] font-medium text-accent-700 hover:bg-accent-100"
                    >
                      <Icon name="sparkles" className="h-3.5 w-3.5" />
                      {t('问 Lumir AI', 'Ask Lumir AI')}
                    </button>
                  </div>
                }
              />
            ) : (
              <div className="space-y-2">
                {results.length > 0 ? (
                  <div>
                    <p className="px-2 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                      {t('知识库结果', 'Results')}
                    </p>
                    <ul className="space-y-0.5">
                      {results.map((result, index) => (
                        <li key={resultKey(result)}>
                          <button
                            type="button"
                            onClick={(e) => {
                              if (e.metaKey || e.ctrlKey) {
                                openResult(result, 'split');
                              } else {
                                openResult(result, e.altKey || e.shiftKey ? 'peek' : 'default');
                              }
                            }}
                            onMouseEnter={() => setActiveIndex(index)}
                            className={cn(
                              'flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                              index === activeIndex
                                ? 'bg-accent-50/80 text-ink-950'
                                : 'hover:bg-black/[0.035]',
                            )}
                          >
                            <ResultIcon result={result} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] font-medium text-ink-900">
                                {result.kind === 'card'
                                  ? renderMathPlainText(resultLabel(result), `sp_res_${result.card.id}`)
                                  : resultLabel(result)}
                              </span>
                              {result.kind === 'card' && result.snippet ? (() => {
                                const cleaned = cleanSearchSnippet(result.snippet, resultLabel(result));
                                return cleaned ? (
                                  <span className="mt-0.5 block truncate text-[11.5px] text-ink-500">
                                    {renderHighlightedSnippet(cleaned, trimmedQuery)}
                                  </span>
                                ) : null;
                              })() : null}
                              <span className="mt-0.5 block truncate text-[11px] text-ink-400">
                                {resultMeta(result, libraryTitleOf, (libId, folderId) =>
                                  selectFolderPath(db, libId, folderId)
                                    .map((f) => f.title)
                                    .join(' / '),
                                )}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-400">
                              {resultDate(result)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {matchedCommands.length > 0 ? (
                  <div>
                    <p className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                      {t('快捷命令', 'Commands')}
                    </p>
                    <ul className="space-y-0.5">
                      {matchedCommands.map((cmd, idx) => {
                        const globalIdx = results.length + idx;
                        return (
                          <li key={cmd.id}>
                            <button
                              type="button"
                              onClick={() => runCommand(cmd)}
                              onMouseEnter={() => setActiveIndex(globalIdx)}
                              className={cn(
                                'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors',
                                globalIdx === activeIndex
                                  ? 'bg-accent-50/80 font-medium text-accent-800'
                                  : 'text-ink-700 hover:bg-black/[0.035]',
                              )}
                            >
                              <Icon name={cmd.icon} className="h-4 w-4 shrink-0 text-ink-400" />
                              <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                              {cmd.shortcut ? (
                                <kbd className="rounded border border-line bg-paper px-1.5 py-0.5 font-mono text-[10px] text-ink-400">
                                  {cmd.shortcut}
                                </kbd>
                              ) : null}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}

                <div className="border-t border-line-soft pt-1.5">
                  <button
                    type="button"
                    onClick={askAiWithQuery}
                    className="press flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium text-accent-700 transition-colors hover:bg-accent-50"
                  >
                    <Icon name="sparkles" className="h-4 w-4 shrink-0 text-accent-600" />
                    <span className="min-w-0 flex-1 truncate">
                      {t(`向 Lumir AI 提问「${trimmedQuery}」`, `Ask Lumir AI: "${trimmedQuery}"`)}
                    </span>
                    <Icon name="arrowUpRight" className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  </button>
                </div>
              </div>
            )
          ) : (
            <div className="space-y-3 pb-1">
              {/* 最近编辑 */}
              <div>
                <p className="px-2 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                  {t('最近编辑', 'Recent')}
                </p>
                {recent.length === 0 ? (
                  <p className="px-2.5 py-2.5 text-[12.5px] text-ink-400">
                    {t(
                      `还没有卡片。按 ${modShortcut('N')} 或点击顶栏「随手记」记下第一条。`,
                      `No notes yet. Press ${modShortcut('N')} to capture your first thought.`,
                    )}
                  </p>
                ) : (
                  <div className="space-y-0.5">
                    {recent.map((card, index) => (
                      <button
                        key={card.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey) {
                            actions.openSplitPane('horizontal', { kind: 'doc', cardId: card.id });
                          } else {
                            const peek = e.altKey || e.shiftKey;
                            if (peek) actions.openVaultCards(card.libraryId);
                            actions.openEditor(card.id, peek ? 'peek' : 'full');
                          }
                          close();
                        }}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors',
                          index === activeIndex ? 'bg-accent-50/80' : 'hover:bg-black/[0.035]',
                        )}
                      >
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-ink-400">
                          <Icon
                            name={card.cardType === 'interactive' ? 'sparkle' : 'stream'}
                            className="h-3.5 w-3.5"
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-[13px] font-medium text-ink-900">
                              {renderMathPlainText(cardLabel(card), `sp_rec_${card.id}`)}
                            </span>
                            {isAiCard(card) ? (
                              <Icon name="sparkle" className="h-3 w-3 shrink-0 text-accent-500" />
                            ) : null}
                          </span>
                          <span className="block truncate text-[11px] text-ink-400">
                            {libraryTitleOf(card.libraryId)} ·{' '}
                            {formatReadableDate(dayKeyOfTimestamp(card.capturedDate), undefined, lang)}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 标签浏览与管理（已从侧栏标签树合并进搜索） */}
              {allTags.length > 0 ? (
                <div data-search-tags-section="true">
                  <div className="flex items-center justify-between px-2 pb-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                      {t(`# 标签 (${allTags.length})`, `# Tags (${allTags.length})`)}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setManagingTags((v) => !v);
                        setConfirmDeleteTag(null);
                        setRenamingTag(null);
                        setRenameDraft('');
                      }}
                      className="press rounded px-1.5 py-0.5 text-[11px] font-medium text-ink-500 transition-colors hover:bg-black/[0.04] hover:text-ink-900"
                    >
                      {managingTags ? t('完成', 'Done') : t('管理标签', 'Manage Tags')}
                    </button>
                  </div>
                  {managingTags ? (
                    <div className="max-h-52 space-y-0.5 overflow-y-auto px-1">
                      {visibleTags.map(({ tag, count }) => {
                        const isRenaming = renamingTag === tag;
                        const isConfirming = confirmDeleteTag === tag;
                        return (
                          <div
                            key={tag}
                            className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] hover:bg-paper-deep"
                          >
                            {isRenaming ? (
                              <input
                                autoFocus
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onBlur={commitTagRename}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitTagRename();
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setRenamingTag(null);
                                    setRenameDraft('');
                                  }
                                }}
                                aria-label={t(`重命名标签 ${tag}`, `Rename tag ${tag}`)}
                                className="h-6 min-w-0 flex-1 rounded border border-accent-400 bg-surface px-1.5 text-[12px] text-ink-900 outline-none"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  actions.setTagFilter(tag, { global: true });
                                  close();
                                }}
                                className="min-w-0 flex-1 truncate text-left font-medium text-ink-800"
                              >
                                #{tag}
                              </button>
                            )}
                            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-400">
                              {count}
                            </span>
                            {isConfirming ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteTag(null);
                                  actions.deleteTag(tag);
                                }}
                                className="press shrink-0 rounded bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-medium text-white hover:bg-rose-700"
                              >
                                {t('确认移除', 'Confirm')}
                              </button>
                            ) : (
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  title={t('重命名或合并标签', 'Rename / Merge tag')}
                                  aria-label={t(`重命名标签 #${tag}`, `Rename #${tag}`)}
                                  onClick={() => {
                                    setConfirmDeleteTag(null);
                                    setRenamingTag(tag);
                                    setRenameDraft(tag);
                                  }}
                                  className="grid h-6 w-6 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-900"
                                >
                                  <Icon name="edit" className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title={t('全局移除此标签', 'Delete tag globally')}
                                  aria-label={t(`移除标签 #${tag}`, `Delete #${tag}`)}
                                  onClick={() => setConfirmDeleteTag(tag)}
                                  className="grid h-6 w-6 place-items-center rounded text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                                >
                                  <Icon name="trash" className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 px-2">
                      {visibleTags.map(({ tag, count }) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            actions.setTagFilter(tag, { global: true });
                            close();
                          }}
                          className="press inline-flex h-6 items-center gap-1 rounded-md bg-accent-50/85 px-2 text-[11.5px] font-medium text-accent-700 hover:bg-accent-100"
                        >
                          <span>#{tag}</span>
                          <span className="font-mono text-[10px] opacity-65">{count}</span>
                        </button>
                      ))}
                      {!showAllTags && allTags.length > 10 ? (
                        <button
                          type="button"
                          onClick={() => setShowAllTags(true)}
                          className="press inline-flex h-6 items-center rounded-md border border-line bg-paper px-2 text-[11px] font-medium text-ink-500 hover:text-ink-800"
                        >
                          {t(`查看全部 ${allTags.length} 个`, `View all ${allTags.length}`)}
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}

              {/* 全部分组命令（不再截断为 6 条） */}
              {(() => {
                let runningIdx = recent.length;
                return groupedCommands.map((group) => (
                  <div key={group.id}>
                    <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                      {lang === 'en' ? group.en : group.zh}
                    </p>
                    <div className="space-y-0.5">
                      {group.items.map((cmd) => {
                        const globalIdx = runningIdx++;
                        return (
                          <button
                            key={cmd.id}
                            type="button"
                            onMouseEnter={() => setActiveIndex(globalIdx)}
                            onClick={() => runCommand(cmd)}
                            className={cn(
                              'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors',
                              globalIdx === activeIndex
                                ? 'bg-accent-50/80 font-medium text-accent-800'
                                : 'text-ink-700 hover:bg-black/[0.035]',
                            )}
                          >
                            <Icon name={cmd.icon} className="h-4 w-4 shrink-0 text-ink-400" />
                            <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                            {cmd.shortcut ? (
                              <kbd className="rounded border border-line bg-paper px-1.5 py-0.5 font-mono text-[10px] text-ink-400">
                                {cmd.shortcut}
                              </kbd>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ));
              })()}
            </div>
          )}
        </div>

        {/* 桌面键盘操作底栏 */}
        <div className="flex items-center justify-between border-t border-line-soft bg-paper/65 px-4 py-2 text-[11px] text-ink-400">
          <span>
            {t(
              `↑↓ 选择 · ↵ 打开 · ${modShortcut('↵')} 分屏 · Alt+↵ 伴随预览 · ${modShortcut('J')} 问 AI · Esc 关闭`,
              `↑↓ Navigate · ↵ Open · ${modShortcut('↵')} Split · Alt+↵ Side Peek · ${modShortcut('J')} AI · Esc`,
            )}
          </span>
          <span className="font-mono tabular-nums">
            {trimmedQuery ? t(`${results.length} 条匹配`, `${results.length} matches`) : t('命令面板', 'Command Palette')}
          </span>
        </div>
      </div>
    </div>
  );
}

function cleanSearchSnippet(snippet: string, title: string): string {
  let cleaned = cleanPreviewText(snippet);
  const normTitle = cleanPreviewText(title);
  if (normTitle && cleaned.startsWith(normTitle)) {
    cleaned = cleaned.slice(normTitle.length).replace(/^[\s·：:—-]+/, '').trim();
  }
  return cleaned;
}

function renderHighlightedSnippet(snippet: string, query: string) {
  const cleanTerms = query
    .replace(/(?:tag|lib|type|is|has):\S+/gi, '')
    .replace(/-\S+/g, '')
    .replace(/"/g, '')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 1)
    .slice(0, 4);
  if (cleanTerms.length === 0) return snippet;
  const escaped = cleanTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(${escaped})`, 'gi');
  const parts = snippet.split(re);
  if (parts.length <= 1) return snippet;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className="rounded-[2px] bg-accent-100 px-0.5 font-medium text-accent-800">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function resultKey(result: SearchResult): string {
  if (result.kind === 'card') return `card-${result.card.id}`;
  if (result.kind === 'tag') return `tag-${result.tag}`;
  if (result.kind === 'library') return `library-${result.library.id}`;
  if (result.kind === 'view') return `view-${result.view.id}`;
  return `node-${result.node.id}`;
}

function resultLabel(result: SearchResult): string {
  if (result.kind === 'card') return cardLabel(result.card);
  if (result.kind === 'tag') return `#${result.tag}`;
  if (result.kind === 'library') return result.library.title;
  if (result.kind === 'view') return result.view.title;
  return result.node.title;
}

function resultMeta(
  result: SearchResult,
  libraryTitleOf: (libraryId: string) => string,
  folderPathOf: (libraryId: string, folderId: string) => string,
): string {
  if (result.kind === 'card') {
    const library = libraryTitleOf(result.card.libraryId);
    const matched = result.matchedView;
    if (!matched) {
      const fPath = result.card.folderId ? folderPathOf(result.card.libraryId, result.card.folderId) : '';
      return fPath ? `${library} › ${fPath} · 笔记流` : `${library} · 笔记流`;
    }
    const path = matched.nodeTitle ? `${matched.view.title} › ${matched.nodeTitle}` : matched.view.title;
    return `${library} › ${path}`;
  }
  if (result.kind === 'tag') return `标签筛选 · ${result.count} 张卡片`;
  if (result.kind === 'library') return '主库 · 卡片的家';
  if (result.kind === 'view') {
    const fPath = result.view.folderId ? folderPathOf(result.view.libraryId, result.view.folderId) : '';
    return fPath
      ? `主库「${libraryTitleOf(result.view.libraryId)}」 › ${fPath}`
      : `主库「${libraryTitleOf(result.view.libraryId)}」`;
  }
  return `主库「${libraryTitleOf(result.library.id)}」 › ${result.view.title}`;
}

function resultDate(result: SearchResult): string {
  if (result.kind !== 'card') return '';
  return formatReadableDate(dayKeyOfTimestamp(result.card.capturedDate)).split(' · ').pop() ?? '';
}

function ResultIcon({ result }: { result: SearchResult }) {
  if (result.kind === 'tag') {
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent-50 text-accent-600">
        <Icon name="tag" className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (result.kind === 'library') {
    return (
      <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-[14px]">
        {result.library.icon}
      </span>
    );
  }
  if (result.kind === 'view') {
    const isPdf = result.view.viewType === 'pdf';
    return (
      <span
        className={cn(
          'grid h-7 w-7 shrink-0 place-items-center rounded-md',
          isPdf ? 'bg-rose-50 text-rose-600' : 'bg-paper-deep text-ink-500',
        )}
      >
        <Icon name={viewIcon(result.view.viewType)} className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (result.kind === 'node') {
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-ink-500">
        <Icon name="mindmap" className="h-3.5 w-3.5" />
      </span>
    );
  }
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-paper-deep text-ink-400">
      <Icon name={result.card.cardType === 'interactive' ? 'sparkle' : 'stream'} className="h-3.5 w-3.5" />
    </span>
  );
}
