/**
 * Lumir 2.0 · 主库空间页（Library Hub）
 *
 * 彻底合并旧版割裂的「主库卡片流」与「主库视图画廊」，一个主库即一个统一空间：
 * - 第一层：自然融于纸面的主库头区（可点击换图标 Emoji · 双击改名 · 子文件夹路径胶囊与侧栏聚焦 · 严格仅 2 键：＋ 新建 ▾ / •••）；
 * - 第二层：40px 统一分段选项栏（笔记 / 空间视图 / 素材与交互卡），右侧随视角呈现专属轻过滤控件；
 * - 子文件夹联动：选定侧栏任意子文件夹后，三个视角同步收敛至该目录作用域。
 */

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, type LibraryHubTab } from '@/app/store';
import { useScrollMemory } from '@/app/scrollMemory';
import { CardView } from '@/components/cards/CardView';
import { InteractiveWidget } from '@/components/cards/widgets';
import { Icon } from '@/components/Icon';
import { EmptyState, cn } from '@/components/ui';
import { ViewIcon } from '@/components/views/ViewIcon';
import {
  cardMatchesTag,
  selectCardsInFolder,
  selectFolderDescendantIds,
  selectFolderPath,
  selectGroupedStream,
  selectLibrary,
  selectLibraryFolders,
  selectLibraryViews,
  selectPinnedStreamCards,
  selectViewCardCount,
} from '@lumir/core/domain/selectors';
import { safeImageSrc } from '@lumir/core/domain/richdoc';
import {
  LIBRARY_ICONS,
  cardLabel,
  isInteractiveCard,
  isNoteCard,
  type Card,
  type RichBlock,
  type ViewType,
} from '@lumir/core/domain/types';
import {
  getActiveLibraryCreateActions,
  getActiveLibraryMoreActions,
  getActiveLibraryNotesModes,
  getActiveWidgetPresets,
} from '@/extension-host/registry';
import { formatReadableDate, todayKey } from '@lumir/core/lib/date';
import { useI18n } from '@/i18n';

/** 空间视图图标底色收口：统一中性纸面底，避免四色糖果方块平铺 */
const VIEW_BADGE_TONE: Record<ViewType, string> = {
  board: 'bg-paper-deep text-ink-700',
  mindmap: 'bg-paper-deep text-ink-700',
  kanban: 'bg-paper-deep text-ink-700',
  pdf: 'bg-paper-deep text-ink-700',
};

function findFirstImageInBlocks(blocks: readonly RichBlock[]): string | null {
  for (const block of blocks) {
    if (block.type === 'image') {
      const raw = block.props?.url;
      const safe = typeof raw === 'string' ? safeImageSrc(raw) : null;
      if (safe) return safe;
    }
    if (block.children?.length) {
      const nested = findFirstImageInBlocks(block.children);
      if (nested) return nested;
    }
  }
  return null;
}

export interface LibraryHubViewProps {
  libraryId: string;
  folderId?: string | null;
  tab: LibraryHubTab;
}

export function LibraryHubView({ libraryId, folderId = null, tab }: LibraryHubViewProps) {
  const { state, actions } = useApp();
  const { lang, t, viewType } = useI18n();
  const library = selectLibrary(state.db, libraryId);

  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [tagFilter, setTagFilter] = useState<string>('');
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'title'>('updated');
  const [density, setDensity] = useState<'comfortable' | 'compact'>('comfortable');
  const [notesMode, setNotesMode] = useState<string>('stream');
  const [viewTypeFilter, setViewTypeFilter] = useState<ViewType | 'all'>('all');
  const [assetFilter, setAssetFilter] = useState<'all' | 'pdf' | 'interactive' | 'image'>('all');
  const [viewOptsOpen, setViewOptsOpen] = useState(false);

  const extraNotesModes = useMemo(
    () => getActiveLibraryNotesModes(state.db.prefs),
    [state.db.prefs],
  );
  const activeExtraNotesMode = useMemo(
    () => extraNotesModes.find((m) => m.id === notesMode) ?? null,
    [extraNotesModes, notesMode],
  );

  useEffect(() => {
    if (notesMode !== 'stream' && !activeExtraNotesMode) {
      setNotesMode('stream');
    }
  }, [activeExtraNotesMode, notesMode]);

  const iconRef = useRef<HTMLDivElement | null>(null);
  const createRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const viewOptsRef = useRef<HTMLDivElement | null>(null);

  const selectionActive = state.ui.selectedCardIds.length > 0;
  const activeWidgetPresets = useMemo(
    () => getActiveWidgetPresets(state.db.prefs),
    [state.db.prefs],
  );
  const customTemplates = state.db.prefs.customCardTemplates ?? [];

  useEffect(() => {
    setTagFilter('');
    setViewTypeFilter('all');
    setAssetFilter('all');
    setRenaming(false);
    setConfirmDelete(false);
  }, [libraryId, folderId]);

  useEffect(() => {
    if (!iconPickerOpen && !createMenuOpen && !moreMenuOpen && !viewOptsOpen) return;
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (iconPickerOpen && iconRef.current && !iconRef.current.contains(target)) {
        setIconPickerOpen(false);
      }
      if (createMenuOpen && createRef.current && !createRef.current.contains(target)) {
        setCreateMenuOpen(false);
      }
      if (moreMenuOpen && moreRef.current && !moreRef.current.contains(target)) {
        setMoreMenuOpen(false);
        setConfirmDelete(false);
      }
      if (viewOptsOpen && viewOptsRef.current && !viewOptsRef.current.contains(target)) {
        setViewOptsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [iconPickerOpen, createMenuOpen, moreMenuOpen, viewOptsOpen]);

  const folderPath = useMemo(
    () => (folderId ? selectFolderPath(state.db, libraryId, folderId) : []),
    [state.db, libraryId, folderId],
  );

  const allowedFolderIds = useMemo(() => {
    if (!folderId) return null;
    const descendants = selectFolderDescendantIds(state.db, libraryId, folderId);
    const set = new Set<string>([folderId, ...descendants]);
    return set;
  }, [state.db, libraryId, folderId]);

  const folderCardIds = useMemo(() => {
    if (!folderId) return null;
    return new Set(selectCardsInFolder(state.db, libraryId, folderId).map((c) => c.id));
  }, [state.db, libraryId, folderId]);

  const scopedViews = useMemo(() => {
    const all = selectLibraryViews(state.db, libraryId);
    if (!allowedFolderIds) return all;
    return all.filter((v) => v.folderId && allowedFolderIds.has(v.folderId));
  }, [state.db, libraryId, allowedFolderIds]);

  const { pinnedCards, dayGroups, allScopedCards, scopedTags } = useMemo(() => {
    const options = { libraryId, dateFilter: null };
    const rawPinned = selectPinnedStreamCards(state.db, options).filter(
      (c) => !folderCardIds || folderCardIds.has(c.id),
    );
    const rawGroups = selectGroupedStream(state.db, options)
      .map((g) => ({
        ...g,
        cards: g.cards.filter((c) => !folderCardIds || folderCardIds.has(c.id)),
      }))
      .filter((g) => g.cards.length > 0);

    const pinnedSet = new Set(rawPinned.map((c) => c.id));
    const flatAll: Card[] = [
      ...rawPinned,
      ...rawGroups.flatMap((g) => g.cards.filter((c) => !pinnedSet.has(c.id))),
    ];

    // 统计本库/本文件夹内所有 #标签
    const tagCounts = new Map<string, number>();
    for (const c of flatAll) {
      if (!isNoteCard(c)) continue;
      const matches = c.payload.text.matchAll(
        /(?:^|[\s\u3000])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+){0,3})(?=$|[\s\u3000,，。!?！？;；:：、)\]}】])/gu,
      );
      const seen = new Set<string>();
      for (const m of matches) {
        const tag = m[1];
        if (!tag || /^\d+$/.test(tag) || seen.has(tag)) continue;
        seen.add(tag);
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }
    const tags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);

    const applyFilter = (c: Card) => (!tagFilter ? true : cardMatchesTag(c, tagFilter));
    const filteredPinned = rawPinned.filter(applyFilter);
    const filteredGroups = rawGroups
      .map((g) => ({
        ...g,
        cards: g.cards.filter((c) => !pinnedSet.has(c.id) && applyFilter(c)),
      }))
      .filter((g) => g.cards.length > 0);

    return {
      pinnedCards: filteredPinned,
      dayGroups: filteredGroups,
      allScopedCards: flatAll,
      scopedTags: tags,
    };
  }, [state.db, libraryId, folderCardIds, tagFilter]);

  const sortedFlatCards = useMemo(() => {
    const filtered = tagFilter ? allScopedCards.filter((c) => cardMatchesTag(c, tagFilter)) : allScopedCards;
    const list = filtered.slice();
    if (sortBy === 'title') {
      list.sort((a, b) => cardLabel(a).localeCompare(cardLabel(b), 'zh-Hans-CN'));
    } else if (sortBy === 'created') {
      list.sort((a, b) => b.createdAt - a.createdAt);
    } else {
      list.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    return list;
  }, [allScopedCards, tagFilter, sortBy]);

  // 素材与交互卡聚合：PDF 文献 + 活体交互卡 + 含图文档卡
  const assets = useMemo(() => {
    const pdfs = scopedViews.filter((v) => v.viewType === 'pdf');
    const interactives = allScopedCards.filter(isInteractiveCard);
    const imageCards = allScopedCards
      .filter(isNoteCard)
      .map((card) => ({ card, imageUrl: findFirstImageInBlocks(card.payload.doc.blocks) }))
      .filter((entry): entry is { card: typeof entry.card; imageUrl: string } => Boolean(entry.imageUrl));
    return {
      pdfs,
      interactives,
      imageCards,
      total: pdfs.length + interactives.length + imageCards.length,
    };
  }, [scopedViews, allScopedCards]);

  const foldersCount = selectLibraryFolders(state.db, libraryId).length;
  const scrollKey = `libhub|${libraryId}|${folderId ?? 'root'}|${tab}`;
  const { ref: scrollRef, onScroll } = useScrollMemory<HTMLDivElement>(scrollKey);
  const today = todayKey();

  if (!library) return null;

  const isFocusedHere =
    Boolean(folderId) &&
    state.ui.focusedFolder?.libraryId === libraryId &&
    state.ui.focusedFolder?.folderId === folderId;
  const isLibraryFocusedHere =
    !folderId &&
    state.ui.focusedFolder?.libraryId === libraryId &&
    state.ui.focusedFolder?.folderId === null;

  const submitRename = () => {
    const trimmed = titleDraft.trim();
    setRenaming(false);
    if (trimmed && trimmed !== library.title) {
      actions.renameLibrary(library.id, trimmed);
    }
  };

  const switchTab = (nextTab: LibraryHubTab) => {
    actions.navigate(
      { kind: 'library', libraryId, folderId, tab: nextTab },
      { pushHistory: false },
    );
  };

  const toggleMultiSelect = () => {
    if (selectionActive) {
      actions.clearSelection();
      return;
    }
    const first = pinnedCards[0] ?? dayGroups[0]?.cards[0];
    if (first) actions.startSelection(first.id);
    else actions.issueToast(t('当前主库暂无可勾选的笔记', 'No notes to select in this library'));
  };

  const filteredViews =
    viewTypeFilter === 'all'
      ? scopedViews
      : scopedViews.filter((v) => v.viewType === viewTypeFilter);

  const tabs: Array<{ id: LibraryHubTab; label: string; count: number }> = [
    { id: 'notes', label: t('笔记', 'Notes'), count: allScopedCards.length },
    { id: 'views', label: t('空间视图', 'Views'), count: scopedViews.length },
    ...(assets.total > 0 || tab === 'assets'
      ? [{ id: 'assets' as LibraryHubTab, label: t('素材与交互卡', 'Assets & Widgets'), count: assets.total }]
      : []),
  ];

  return (
    <section
      aria-label={`主库：${library.title}`}
      data-library-hub="true"
      className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-paper"
    >
      {/* 第一层：主库头区 + 第二层：40px 统一分段选项栏 */}
      <div className="shrink-0 border-b border-line-soft bg-paper px-4 pt-3 @[560px]:px-6 @[560px]:pt-4">
        <div className="mx-auto max-w-[920px]">
          <div className="flex items-center justify-between gap-3 pb-3">
            <div className="flex min-w-0 items-center gap-2.5">
              {/* 可点击更换主库图标 */}
              <div ref={iconRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setIconPickerOpen((prev) => !prev)}
                  title="点击更换主库图标"
                  className="press grid h-9 w-9 place-items-center rounded-lg bg-paper-deep text-[18px] transition-colors hover:bg-black/[0.08]"
                >
                  {library.icon}
                </button>
                {iconPickerOpen ? (
                  <div className="animate-pop-in absolute left-0 top-full z-40 mt-1.5 grid w-48 grid-cols-6 gap-1 rounded-xl border border-line bg-surface p-2 shadow-popover">
                    {LIBRARY_ICONS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          actions.setLibraryIcon(library.id, emoji);
                          setIconPickerOpen(false);
                        }}
                        className={cn(
                          'press grid h-7 w-7 place-items-center rounded-md text-[15px] hover:bg-paper-deep',
                          library.icon === emoji && 'bg-accent-50 ring-1 ring-accent-300',
                        )}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {renaming ? (
                    <input
                      autoFocus
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onBlur={submitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitRename();
                        if (e.key === 'Escape') setRenaming(false);
                      }}
                      aria-label="重命名主库"
                      className="h-7 w-52 rounded-md border border-accent-400 bg-surface px-2 text-[17px] font-semibold text-ink-950 outline-none"
                    />
                  ) : (
                    <h1
                      onDoubleClick={() => {
                        setTitleDraft(library.title);
                        setRenaming(true);
                      }}
                      title="双击重命名主库"
                      className="truncate text-[18px] font-semibold tracking-[-0.018em] text-ink-950"
                    >
                      {library.title}
                    </h1>
                  )}

                  {!folderId && !library.isSystem ? (
                    <button
                      type="button"
                      onClick={() =>
                        isLibraryFocusedHere
                          ? actions.clearFocusedFolder()
                          : actions.focusLibrary(library.id)
                      }
                      title={
                        isLibraryFocusedHere
                          ? t('退出侧栏主库聚焦', 'Exit sidebar library focus')
                          : t('在侧栏聚焦此主库', 'Focus this library in sidebar')
                      }
                      data-library-focus-toggle="true"
                      className={cn(
                        'press inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors',
                        isLibraryFocusedHere
                          ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-200/80'
                          : 'text-ink-400 hover:bg-black/[0.05] hover:text-ink-800',
                      )}
                    >
                      <Icon name="target" className="h-3 w-3" />
                      <span className="hidden sm:inline">
                        {isLibraryFocusedHere ? t('已聚焦', 'Focused') : t('聚焦', 'Focus')}
                      </span>
                    </button>
                  ) : null}

                  {folderPath.length > 0 ? (
                    <div className="inline-flex items-center gap-1">
                      <span className="inline-flex h-6 items-center gap-1 rounded-md bg-accent-50 px-2 text-[11.5px] font-medium text-accent-700">
                        <Icon name="folder" className="h-3 w-3 shrink-0" />
                        <span className="max-w-[200px] truncate">
                          {folderPath.map((f) => f.title).join(' / ')}
                        </span>
                        <button
                          type="button"
                          onClick={() => actions.openLibraryHub(library.id, { folderId: null, tab })}
                          aria-label="返回主库根目录"
                          title="返回主库根目录"
                          className="ml-0.5 rounded hover:bg-accent-100"
                        >
                          <Icon name="close" className="h-3 w-3" />
                        </button>
                      </span>
                      {folderId ? (
                        <button
                          type="button"
                          onClick={() =>
                            isFocusedHere
                              ? actions.clearFocusedFolder()
                              : actions.focusFolder(library.id, folderId)
                          }
                          title={isFocusedHere ? '退出侧栏文件夹聚焦' : '在侧栏聚焦此文件夹'}
                          className={cn(
                            'press inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors',
                            isFocusedHere
                              ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-200/80'
                              : 'text-ink-400 hover:bg-black/[0.05] hover:text-ink-800',
                          )}
                        >
                          <Icon name="target" className="h-3 w-3" />
                          <span className="hidden sm:inline">{isFocusedHere ? '已聚焦' : '聚焦'}</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <p className="mt-0.5 font-mono text-[11.5px] tabular-nums text-ink-400">
                  {t(`${allScopedCards.length} 笔记`, `${allScopedCards.length} notes`)} ·{' '}
                  {t(`${scopedViews.length} 空间视图`, `${scopedViews.length} views`)}
                  {foldersCount > 0 && !folderId ? t(` · ${foldersCount} 文件夹`, ` · ${foldersCount} folders`) : ''}
                </p>
              </div>
            </div>

            {/* 严格仅 2 个操作：＋ 新建 ▾ 与 ••• */}
            <div className="flex shrink-0 items-center gap-1.5">
              <div ref={createRef} className="relative">
                <button
                  type="button"
                  onClick={() => setCreateMenuOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={createMenuOpen}
                  className="press inline-flex h-[30px] items-center gap-1.5 rounded-md bg-ink-950 px-3 text-[12px] font-medium text-surface shadow-hairline transition-opacity hover:opacity-90"
                >
                  <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
                  <span>{t('新建', 'New')}</span>
                  <Icon name="chevronDown" className="h-3 w-3 opacity-75" />
                </button>

                {createMenuOpen ? (
                  <div
                    role="menu"
                    className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-56 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        actions.openComposer({ libraryId: library.id, folderId });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium text-ink-900 hover:bg-paper-deep"
                    >
                      <Icon name="edit" className="h-3.5 w-3.5 text-ink-500" />
                      <span>{t('新建笔记', 'New Note')}</span>
                    </button>
                    {getActiveLibraryCreateActions({
                      state,
                      actions,
                      lang,
                      t,
                      libraryId: library.id,
                      folderId,
                    }).map((act) => (
                      <button
                        key={act.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setCreateMenuOpen(false);
                          act.run();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                      >
                        <Icon name={act.icon} className="h-3.5 w-3.5 text-ink-400" />
                        <span>{act.label}</span>
                      </button>
                    ))}

                    <div className="my-1 h-px bg-line-soft" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        actions.createQuickView('board', { libraryId: library.id, folderId });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <ViewIcon viewType="board" className="h-3.5 w-3.5 text-accent-600" />
                      <span>{t('新建自由白板', 'New Whiteboard')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        actions.openNewViewSheet('mindmap', folderId);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <ViewIcon viewType="mindmap" className="h-3.5 w-3.5 text-jade-600" />
                      <span>{t('新建思维导图', 'New Mindmap')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        actions.openNewViewSheet('kanban', folderId);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <ViewIcon viewType="kanban" className="h-3.5 w-3.5 text-amber-600" />
                      <span>{t('新建多列看板', 'New Kanban')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        actions.openNewViewSheet('pdf', folderId);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <ViewIcon viewType="pdf" className="h-3.5 w-3.5 text-rose-500" />
                      <span>{t('导入 PDF 论文空间…', 'Import PDF…')}</span>
                    </button>

                    <div className="my-1 h-px bg-line-soft" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        actions.openFolderManager(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <Icon name="folderPlus" className="h-3.5 w-3.5 text-ink-400" />
                      <span>{t('新建文件夹…', 'New Folder…')}</span>
                    </button>

                    {activeWidgetPresets.length > 0 ? (
                      <>
                        <div className="my-1 h-px bg-line-soft" />
                        <p className="px-2.5 py-1 text-[10.5px] font-semibold text-ink-400">
                          活体交互卡
                        </p>
                        {activeWidgetPresets.map((item) => (
                          <button
                            key={item.preset}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setCreateMenuOpen(false);
                              actions.createInteractiveCard(item.preset, {
                                libraryId: library.id,
                                folderId,
                              });
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                          >
                            <Icon name={item.icon} className="h-3.5 w-3.5 text-accent-600" />
                            <span className="truncate">{t(item.label.zh, item.label.en)}</span>
                          </button>
                        ))}
                        {customTemplates.slice(0, 4).map((tpl) => (
                          <button
                            key={tpl.id}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setCreateMenuOpen(false);
                              actions.createCustomCardFromTemplate(tpl, {
                                libraryId: library.id,
                                folderId,
                              });
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                          >
                            <span aria-hidden="true" className="text-[12px]">
                              {tpl.icon ?? '🧩'}
                            </span>
                            <span className="truncate">{tpl.title}</span>
                          </button>
                        ))}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div ref={moreRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen((prev) => !prev);
                    setConfirmDelete(false);
                  }}
                  aria-label="主库菜单"
                  aria-expanded={moreMenuOpen}
                  className="press grid h-[30px] w-[30px] place-items-center rounded-md border border-line bg-surface text-ink-600 hover:border-line-strong hover:text-ink-950"
                >
                  <Icon name="more" className="h-4 w-4" />
                </button>

                {moreMenuOpen ? (
                  <div
                    role="menu"
                    className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
                  >
                    {!library.isSystem ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMoreMenuOpen(false);
                            if (isLibraryFocusedHere) actions.clearFocusedFolder();
                            else actions.focusLibrary(library.id);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-accent-700 hover:bg-accent-50"
                        >
                          <Icon name={isLibraryFocusedHere ? 'arrowLeft' : 'target'} className="h-3.5 w-3.5 text-accent-600" />
                          <span>{isLibraryFocusedHere ? t('退出主库聚焦', 'Exit Library Focus') : t('聚焦此主库', 'Focus This Library')}</span>
                        </button>
                        <div className="my-1 h-px bg-line-soft" />
                      </>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setTitleDraft(library.title);
                        setRenaming(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <Icon name="edit" className="h-3.5 w-3.5 text-ink-400" />
                      <span>重命名主库</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setIconPickerOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <span className="grid h-3.5 w-3.5 place-items-center text-[12px]">{library.icon}</span>
                      <span>更换图标</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        actions.openFolderManager(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <Icon name="folder" className="h-3.5 w-3.5 text-ink-400" />
                      <span>管理本库文件夹</span>
                    </button>
                    {getActiveLibraryMoreActions({
                      state,
                      actions,
                      lang,
                      t,
                      libraryId: library.id,
                      folderId,
                    }).map((act) => (
                      <button
                        key={act.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          act.run();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                      >
                        <Icon name={act.icon} className="h-3.5 w-3.5 text-ink-400" />
                        <span>{act.label}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        actions.openShare({ libraryId: library.id });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
                    >
                      <Icon name="share" className="h-3.5 w-3.5 text-ink-400" />
                      <span>导出整个主库…</span>
                    </button>
                    <div className="my-1 h-px bg-line-soft" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        if (!confirmDelete) {
                          setConfirmDelete(true);
                          return;
                        }
                        setMoreMenuOpen(false);
                        setConfirmDelete(false);
                        actions.deleteLibrary(library.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-rose-600 hover:bg-rose-50"
                    >
                      <Icon name="trash" className="h-3.5 w-3.5" />
                      <span>{confirmDelete ? '再点一次确认删除' : '删除主库'}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* 第二层：40px 统一分段选项卡栏 */}
          <div className="no-scrollbar flex min-h-10 flex-wrap items-center justify-between gap-2 pb-1 @[900px]:flex-nowrap @[900px]:pb-0">
            <div role="tablist" aria-label="主库空间视角" className="flex shrink-0 items-center gap-1">
              {tabs.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchTab(item.id)}
                    className={cn(
                      'relative flex h-10 items-center gap-1.5 px-2.5 text-[12.5px] transition-colors',
                      active ? 'font-semibold text-ink-950' : 'font-medium text-ink-500 hover:text-ink-800',
                    )}
                  >
                    <span>{item.label}</span>
                    <span
                      className={cn(
                        'font-mono text-[10.5px] tabular-nums',
                        active ? 'text-ink-600' : 'text-ink-400',
                      )}
                    >
                      {item.count}
                    </span>
                    {active ? (
                      <span className="absolute inset-x-1 bottom-0 h-[2px] rounded-full bg-ink-950" />
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* 视角专属右侧轻过滤控件 */}
            <div className="flex flex-wrap items-center gap-1.5">
              {tab === 'notes' ? (
                <>
                  {/* 扩展展示形态切换（由已安装且启用的表格/日历扩展自动注入） */}
                  {extraNotesModes.length > 0 ? (
                    <div
                      role="group"
                      aria-label={t('笔记展示形态', 'Notes layout')}
                      className="inline-flex h-[26px] items-center rounded-md border border-line bg-paper-deep/60 p-0.5 text-[11px]"
                    >
                      {[
                        { id: 'stream', label: t('流式', 'Stream') },
                        ...extraNotesModes.map((m) => ({
                          id: m.id,
                          label: t(m.label.zh, m.label.en),
                        })),
                      ].map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setNotesMode(m.id)}
                          className={cn(
                            'h-5 rounded px-2 font-medium transition-colors',
                            notesMode === m.id
                              ? 'bg-surface text-ink-950 shadow-hairline'
                              : 'text-ink-500 hover:text-ink-800',
                          )}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {notesMode === 'stream' ? (
                    <>
                      {tagFilter ? (
                        <span className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md border border-accent-200 bg-accent-50 px-2 text-[11.5px] font-medium text-accent-700">
                          <span>#{tagFilter}</span>
                          <button
                            type="button"
                            onClick={() => setTagFilter('')}
                            aria-label="清除标签筛选"
                            className="rounded hover:bg-accent-100"
                          >
                            <Icon name="close" className="h-3 w-3" />
                          </button>
                        </span>
                      ) : null}

                      <div ref={viewOptsRef} className="relative">
                        <button
                          type="button"
                          onClick={() => setViewOptsOpen((v) => !v)}
                          aria-expanded={viewOptsOpen}
                          className={cn(
                            'press inline-flex h-[26px] items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors',
                            viewOptsOpen || sortBy !== 'updated' || selectionActive
                              ? 'bg-accent-50 text-accent-700'
                              : 'text-ink-500 hover:bg-black/[0.04] hover:text-ink-900',
                          )}
                        >
                          <Icon name="list" className="h-3 w-3" />
                          <span>{t('视图选项', 'Options')}</span>
                        </button>
                        {viewOptsOpen ? (
                          <div className="animate-pop-in absolute right-0 top-full z-40 mt-1.5 w-48 space-y-1 rounded-xl border border-line bg-surface p-1.5 shadow-popover">
                            <p className="px-2 pt-0.5 text-[10.5px] font-semibold text-ink-400">
                              {t('排序方式', 'Sort by')}
                            </p>
                            {(
                              [
                                { id: 'updated', label: t('最近编辑', 'Updated') },
                                { id: 'created', label: t('创建时间', 'Created') },
                                { id: 'title', label: t('标题排序', 'Title') },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                  setSortBy(opt.id);
                                  setViewOptsOpen(false);
                                }}
                                className={cn(
                                  'flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors',
                                  sortBy === opt.id
                                    ? 'bg-accent-50 font-medium text-accent-700'
                                    : 'text-ink-700 hover:bg-paper-deep',
                                )}
                              >
                                <span>{opt.label}</span>
                                {sortBy === opt.id ? <Icon name="check" className="h-3 w-3" /> : null}
                              </button>
                            ))}
                            <div className="my-1 h-px bg-line-soft" />
                            <button
                              type="button"
                              onClick={() => {
                                setDensity((d) => (d === 'comfortable' ? 'compact' : 'comfortable'));
                                setViewOptsOpen(false);
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep"
                            >
                              <Icon name="list" className="h-3.5 w-3.5 text-ink-400" />
                              <span>{density === 'comfortable' ? t('切为紧凑列表', 'Compact Density') : t('切为舒适列表', 'Comfortable Density')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setViewOptsOpen(false);
                                toggleMultiSelect();
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep"
                            >
                              <Icon name="check" className="h-3.5 w-3.5 text-ink-400" />
                              <span>{selectionActive ? t('退出多选', 'Exit Selection') : t('多选整理', 'Multi-select')}</span>
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </>
              ) : tab === 'views' ? (
                scopedViews.length > 2 ? (
                  <div className="flex items-center gap-1">
                    {(['all', 'board', 'mindmap', 'kanban', 'pdf'] as const).map((kind) => {
                      const cnt =
                        kind === 'all'
                          ? scopedViews.length
                          : scopedViews.filter((v) => v.viewType === kind).length;
                      if (kind !== 'all' && cnt === 0) return null;
                      const active = viewTypeFilter === kind;
                      return (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => setViewTypeFilter(kind)}
                          className={cn(
                            'press inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors',
                            active
                              ? 'bg-ink-950 text-surface'
                              : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
                          )}
                        >
                          <span>{kind === 'all' ? t('全部', 'All') : viewType(kind)}</span>
                          <span className="font-mono text-[10px] opacity-70">{cnt}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null
              ) : (
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'all', label: t('全部', 'All'), cnt: assets.total },
                      { id: 'pdf', label: 'PDF', cnt: assets.pdfs.length },
                      { id: 'interactive', label: t('交互卡', 'Widgets'), cnt: assets.interactives.length },
                      { id: 'image', label: t('图片', 'Images'), cnt: assets.imageCards.length },
                    ] as const
                  ).map((item) => {
                    if (item.id !== 'all' && item.cnt === 0) return null;
                    const active = assetFilter === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setAssetFilter(item.id)}
                        className={cn(
                          'press inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors',
                          active
                            ? 'bg-ink-950 text-surface'
                            : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
                        )}
                      >
                        <span>{item.label}</span>
                        <span className="font-mono text-[10px] opacity-70">{item.cnt}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 主内容滚动区 */}
      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className={cn('mx-auto animate-view-in', notesMode === 'stream' ? 'max-w-[920px]' : 'max-w-[1280px]')}>
          {tab === 'notes' ? (
            activeExtraNotesMode ? (
              <Suspense fallback={null}>
                <activeExtraNotesMode.Component
                  library={library}
                  folderId={folderId}
                  cards={sortedFlatCards}
                  mode={activeExtraNotesMode.id}
                />
              </Suspense>
            ) : sortedFlatCards.length === 0 ? (
              <div className="py-12">
                <EmptyState
                  icon={<Icon name="cards" className="h-6 w-6" />}
                  title={tagFilter ? t(`没有带 #${tagFilter} 的笔记`, `No notes with #${tagFilter}`) : t('当前作用域下还没有笔记', 'No notes here yet')}
                  description={
                    tagFilter
                      ? t('可以清除标签筛选查看本库全部笔记。', 'Clear the tag filter to view all notes.')
                      : t('点击右上角「＋ 新建」开始写作，或从收集箱归入已有碎片。', 'Click "+ New" above to start writing or move notes from Inbox.')
                  }
                  action={
                    tagFilter ? (
                      <button
                        type="button"
                        onClick={() => setTagFilter('')}
                        className="press h-8 rounded-lg border border-line bg-surface px-3 text-[12px] font-medium text-ink-700"
                      >
                        {t('清除标签筛选', 'Clear tag filter')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => actions.openComposer({ libraryId: library.id, folderId })}
                        className="press h-8 rounded-lg bg-ink-950 px-3.5 text-[12px] font-medium text-surface"
                      >
                        {t('＋ 新建第一篇笔记', '+ Create First Note')}
                      </button>
                    )
                  }
                />
              </div>
            ) : sortBy === 'title' ? (
              <div className={cn(density === 'compact' ? 'space-y-0.5' : 'space-y-2')}>
                {sortedFlatCards.map((card, idx) => (
                  <CardView
                    key={card.id}
                    card={card}
                    variant="stream"
                    contextLibraryId={library.id}
                    dateMode="datetime"
                    index={idx}
                    compactRow={density === 'compact'}
                  />
                ))}
              </div>
            ) : (
              <div className="space-y-5">
                {pinnedCards.length > 0 ? (
                  <section aria-label="置顶">
                    <div className="mb-2 flex items-center gap-2 text-[11.5px] font-semibold text-ink-500">
                      <Icon name="pin" className="h-3 w-3 text-amber-600" />
                      <span>置顶</span>
                      <span className="h-px flex-1 bg-line-soft" />
                      <span className="font-mono text-ink-400">{pinnedCards.length}</span>
                    </div>
                    <div className={cn(density === 'compact' ? 'space-y-0.5' : 'space-y-2')}>
                      {pinnedCards.map((card, idx) => (
                        <CardView
                          key={card.id}
                          card={card}
                          variant="stream"
                          contextLibraryId={library.id}
                          dateMode="datetime"
                          index={idx}
                          compactRow={density === 'compact'}
                        />
                      ))}
                    </div>
                  </section>
                ) : null}

                {dayGroups.map((group) => {
                  const ordered =
                    sortBy === 'created'
                      ? group.cards.slice().sort((a, b) => b.createdAt - a.createdAt)
                      : group.cards;
                  return (
                    <section key={group.dateKey}>
                      <div className="sticky top-0 z-10 mb-2 flex items-center gap-2 bg-paper/95 py-1 text-[11.5px] font-semibold text-ink-500 backdrop-blur-sm">
                        <span>{formatReadableDate(group.dateKey, today, lang)}</span>
                        <span className="h-px flex-1 bg-line-soft" />
                        <span className="font-mono text-ink-400">{ordered.length}</span>
                      </div>
                      <div className={cn(density === 'compact' ? 'space-y-0.5' : 'space-y-2')}>
                        {ordered.map((card, idx) => (
                          <CardView
                            key={card.id}
                            card={card}
                            variant="stream"
                            contextLibraryId={library.id}
                            dateMode="time"
                            index={idx}
                            compactRow={density === 'compact'}
                          />
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            )
          ) : tab === 'views' ? (
            <div className="grid grid-cols-1 gap-3 @[520px]:grid-cols-2 @[820px]:grid-cols-3">
              {filteredViews.map((entry) => {
                const cardCount = selectViewCardCount(state.db, entry.id);
                const fp = entry.folderId
                  ? selectFolderPath(state.db, libraryId, entry.folderId)
                      .map((f) => f.title)
                      .join(' / ')
                  : null;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => actions.openView(entry.id)}
                    className="press group flex flex-col justify-between gap-4 rounded-xl border border-line-soft bg-surface p-4 text-left transition-colors hover:border-line-strong"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={cn(
                          'grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors group-hover:text-ink-950',
                          VIEW_BADGE_TONE[entry.viewType],
                        )}
                      >
                        <ViewIcon viewType={entry.viewType} className="h-4 w-4" />
                      </span>
                      <span className="text-[11px] font-medium text-ink-400">
                        {viewType(entry.viewType)}
                      </span>
                    </div>

                    <div className="min-w-0">
                      <div className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink-950 group-hover:text-accent-700">
                        {entry.title}
                      </div>
                      <div className="mt-1 font-mono text-[11.5px] tabular-nums text-ink-400">
                        {entry.viewType === 'pdf' && entry.config?.pdf
                          ? t(`${entry.config.pdf.pageCount} 页 · ${cardCount} 条摘录`, `${entry.config.pdf.pageCount} pp · ${cardCount} excerpts`)
                          : t(`${cardCount} 张挂载卡片`, `${cardCount} cards`)}
                      </div>
                      {fp ? (
                        <div className="mt-1.5 flex items-center gap-1 truncate text-[11px] text-ink-400">
                          <Icon name="folder" className="h-3 w-3 shrink-0 opacity-75" />
                          <span className="truncate">{fp}</span>
                        </div>
                      ) : null}
                    </div>
                  </button>
                );
              })}

              {/* 新建空间视图虚线卡 */}
              <button
                type="button"
                onClick={() => actions.openNewViewSheet('board', folderId)}
                className="press flex min-h-[126px] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line-strong bg-transparent p-4 text-ink-400 transition-colors hover:border-ink-400 hover:bg-surface/65 hover:text-ink-800"
              >
                <Icon name="plus" className="h-5 w-5" />
                <span className="text-[12.5px] font-medium">{t('新建空间视图', 'New View')}</span>
                <span className="text-[11px]">{t('白板 · 导图 · 看板 · PDF', 'Board · Mindmap · Kanban · PDF')}</span>
              </button>
            </div>
          ) : assets.total === 0 ? (
            <div className="py-12">
              <EmptyState
                icon={<Icon name="layers" className="h-6 w-6" />}
                title={t('暂无 PDF 文献、交互卡或图片素材', 'No PDFs, widgets, or image assets yet')}
                description={t(
                  '导入 PDF 论文、粘贴图片到笔记，或新建活体交互卡后会自动汇聚于此。',
                  'Import a PDF paper, paste images into notes, or add interactive widgets to see them here.',
                )}
                action={
                  <button
                    type="button"
                    onClick={() => actions.openNewViewSheet('pdf', folderId)}
                    className="press h-8 rounded-lg bg-ink-950 px-3.5 text-[12px] font-medium text-surface"
                  >
                    {t('导入 PDF 论文空间', 'Import PDF Space')}
                  </button>
                }
              />
            </div>
          ) : (
            <div className="space-y-5">
              {/* PDF 文献 */}
              {(assetFilter === 'all' || assetFilter === 'pdf') && assets.pdfs.length > 0 ? (
                <section>
                  <h2 className="mb-2.5 text-[12px] font-semibold text-ink-500">
                    PDF 文献 ({assets.pdfs.length})
                  </h2>
                  <div className="grid grid-cols-1 gap-3 @[620px]:grid-cols-2">
                    {assets.pdfs.map((v) => {
                      const excerptCount = selectViewCardCount(state.db, v.id);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => actions.openView(v.id)}
                          className="press flex items-center gap-3.5 rounded-xl border border-line-soft bg-surface p-4 text-left transition-colors hover:border-line-strong"
                        >
                          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-700">
                            <ViewIcon viewType="pdf" className="h-[18px] w-[18px]" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13.5px] font-semibold text-ink-950">
                              {v.title}
                            </div>
                            <div className="mt-0.5 font-mono text-[11.5px] tabular-nums text-ink-400">
                              PDF 文献 · {v.config?.pdf?.pageCount ?? '?'} 页 · {excerptCount} 条锚定摘录
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {/* 活体交互卡（直接可操作！） */}
              {(assetFilter === 'all' || assetFilter === 'interactive') && assets.interactives.length > 0 ? (
                <section>
                  <h2 className="mb-2.5 text-[12px] font-semibold text-ink-500">
                    活体交互卡 ({assets.interactives.length})
                  </h2>
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                    {assets.interactives.map((card) => (
                      <div
                        key={card.id}
                        className="rounded-xl border border-line bg-surface p-4 shadow-hairline"
                      >
                        <div className="mb-2.5 flex items-center justify-between gap-2">
                          <span className="truncate text-[13.5px] font-semibold text-ink-950">
                            {card.payload.title}
                          </span>
                          <button
                            type="button"
                            onClick={() => actions.openEditor(card.id, 'full')}
                            className="press shrink-0 text-[11.5px] font-medium text-accent-600 hover:underline"
                          >
                            打开 ↗
                          </button>
                        </div>
                        <InteractiveWidget card={card} />
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {/* 含图笔记缩略墙 */}
              {(assetFilter === 'all' || assetFilter === 'image') && assets.imageCards.length > 0 ? (
                <section>
                  <h2 className="mb-2.5 text-[12px] font-semibold text-ink-500">
                    含图笔记 ({assets.imageCards.length})
                  </h2>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                    {assets.imageCards.map(({ card, imageUrl }) => (
                      <button
                        key={card.id}
                        type="button"
                        onClick={(e) => actions.openEditor(card.id, e.altKey ? 'peek' : 'full')}
                        className="press group overflow-hidden rounded-xl border border-line bg-surface text-left shadow-hairline transition-all hover:border-line-strong hover:shadow-card"
                      >
                        <div className="aspect-[4/3] w-full overflow-hidden bg-paper-deep">
                          <img
                            src={imageUrl}
                            alt={cardLabel(card)}
                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                          />
                        </div>
                        <div className="p-2.5">
                          <div className="truncate text-[12px] font-medium text-ink-900">
                            {cardLabel(card)}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
