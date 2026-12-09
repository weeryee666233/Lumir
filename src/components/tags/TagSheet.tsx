/**
 * 标签管理与打标签弹层：复用通用 `<Sheet>`，两种用途共用一套克制视觉。
 *
 * - **管理（manage）**：按「当前库 / 全库」浏览全部 `#标签`、按热度/名称排序、搜索、
 *   一键筛选卡片流、行内重命名（同名自动合并）、二步确认删除（可撤销），以及一键「AI 整理标签」；
 * - **打标签（pick）**：为单张或多张选中卡片快速勾选/取消已有标签，或输入创建新标签。
 *
 * 标签仍然遵循 flomo 式原则：无损读写文档正文中的 `#标签`，不引入独立数据库表。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { IconButton, Input, Segmented, cn } from '@/components/ui';
import { normalizeTagName } from '@/domain/richdoc';
import {
  selectCardTags,
  selectCards,
  selectTagCounts,
  selectUntaggedCardCount,
} from '@/domain/selectors';
import { cardLabel } from '@/domain/types';

const CONFIRM_MS = 3000;

export function TagSheet() {
  const { state, actions, view } = useApp();
  const sheet = state.ui.tagSheet;
  const open = Boolean(sheet);
  const mode = sheet?.mode ?? 'manage';
  const pickCardIds = sheet?.mode === 'pick' ? sheet.cardIds : [];

  const [scope, setScope] = useState<'vault' | 'all'>('all');
  const [sortBy, setSortBy] = useState<'count' | 'name'>('count');
  const [query, setQuery] = useState('');
  const [actionTag, setActionTag] = useState<string | null>(null);
  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteTag, setConfirmDeleteTag] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const clearConfirmTimer = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      clearConfirmTimer();
      setQuery('');
      setActionTag(null);
      setRenamingTag(null);
      setRenameDraft('');
      setConfirmDeleteTag(null);
    }
  }, [open]);

  useEffect(() => () => clearConfirmTimer(), []);

  const activeTag = state.db.prefs.tagFilter ?? null;

  const allTagEntries = useMemo(() => selectTagCounts(state.db), [state.db]);
  const scopedTagEntries = useMemo(
    () =>
      selectTagCounts(state.db, {
        libraryId: mode === 'manage' && scope === 'vault' ? view.currentVaultId : null,
      }),
    [state.db, mode, scope, view.currentVaultId],
  );

  const untaggedCount = useMemo(
    () =>
      selectUntaggedCardCount(state.db, {
        libraryId: mode === 'manage' && scope === 'vault' ? view.currentVaultId : null,
      }),
    [state.db, mode, scope, view.currentVaultId],
  );

  const visibleEntries = useMemo(() => {
    const q = query.trim().replace(/^#+/, '').toLowerCase();
    const list = q
      ? scopedTagEntries.filter((entry) => entry.tag.toLowerCase().includes(q))
      : [...scopedTagEntries];
    if (sortBy === 'name') {
      list.sort((a, b) => a.tag.localeCompare(b.tag, 'zh-Hans-CN'));
    }
    return list;
  }, [scopedTagEntries, query, sortBy]);

  // pick 模式：分析目标卡片当前已有的标签
  const pickedCards = useMemo(
    () => (mode === 'pick' ? selectCards(state.db, pickCardIds) : []),
    [state.db, mode, pickCardIds],
  );
  const pickTagCoverage = useMemo(() => {
    const map = new Map<string, number>();
    for (const card of pickedCards) {
      for (const tag of selectCardTags(card)) {
        map.set(tag, (map.get(tag) ?? 0) + 1);
      }
    }
    return map;
  }, [pickedCards]);

  const normalizedQueryTag = normalizeTagName(query);
  const canQuickCreateTag =
    mode === 'pick' &&
    Boolean(normalizedQueryTag) &&
    !allTagEntries.some((entry) => entry.tag === normalizedQueryTag);

  const existingTagSet = useMemo(() => new Set(allTagEntries.map((e) => e.tag)), [allTagEntries]);

  const startRename = (tag: string) => {
    setRenamingTag(tag);
    setRenameDraft(tag);
    setActionTag(null);
  };

  const commitRename = () => {
    if (!renamingTag) return;
    const normalized = normalizeTagName(renameDraft);
    const oldTag = renamingTag;
    setRenamingTag(null);
    setRenameDraft('');
    if (!normalized || normalized === oldTag) return;
    actions.renameTag(oldTag, normalized);
  };

  const requestDelete = (tag: string) => {
    if (confirmDeleteTag === tag) {
      clearConfirmTimer();
      setConfirmDeleteTag(null);
      setActionTag(null);
      actions.deleteTag(tag);
      return;
    }
    clearConfirmTimer();
    setConfirmDeleteTag(tag);
    confirmTimerRef.current = window.setTimeout(() => {
      confirmTimerRef.current = null;
      setConfirmDeleteTag(null);
    }, CONFIRM_MS);
  };

  const togglePickTag = (tag: string) => {
    if (pickCardIds.length === 0) return;
    const count = pickTagCoverage.get(tag) ?? 0;
    if (count === pickedCards.length && pickedCards.length > 0) {
      actions.removeTagFromCards(pickCardIds, tag);
    } else {
      actions.addTagsToCards(pickCardIds, [tag]);
    }
  };

  const handleAddNewPickTag = () => {
    if (!normalizedQueryTag || pickCardIds.length === 0) return;
    actions.addTagsToCards(pickCardIds, [normalizedQueryTag]);
    setQuery('');
  };

  const launchAiTagOrganize = () => {
    actions.closeTagSheet();
    actions.openAiSheet({
      scope: scope === 'vault' ? 'vault' : 'all',
      initialPrompt:
        allTagEntries.length > 0
          ? '帮我梳理现有标签体系：检查是否有含义重复可合并的标签，并为没有标签的卡片推荐合适标签'
          : '帮我分析当前卡片并推荐一套简洁统一的 #标签 分类方案',
      autoSend: true,
    });
  };

  const title = mode === 'pick' ? '管理卡片标签' : '标签管理';
  const subtitle =
    mode === 'pick'
      ? pickedCards.length === 1
        ? `「${cardLabel(pickedCards[0])}」`
        : `已选 ${pickedCards.length} 张卡片 · 点按即可批量添加或移除`
      : `共 ${scopedTagEntries.length} 个标签${untaggedCount > 0 ? ` · ${untaggedCount} 张无标签` : ''}`;

  const renameNormalized = normalizeTagName(renameDraft);
  const renameIsMerge =
    Boolean(renamingTag && renameNormalized && renameNormalized !== renamingTag && existingTagSet.has(renameNormalized));

  return (
    <Sheet
      open={open}
      onClose={actions.closeTagSheet}
      title={title}
      subtitle={subtitle}
      maxHeight="78%"
      zIndexClass="z-[78]"
      rootAttrs={{ 'data-tag-sheet': mode }}
      headerAction={
        mode === 'manage' ? (
          <button
            type="button"
            onClick={launchAiTagOrganize}
            className="press inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-accent-50 px-2.5 text-micro font-medium text-accent-700 hover:bg-accent-100"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5" />
            AI 整理
          </button>
        ) : undefined
      }
    >
      <div className="px-4 pb-6 pt-1">
        {/* 管理模式：作用域 + 排序 */}
        {mode === 'manage' ? (
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <Segmented
              options={[
                { value: 'vault', label: view.currentVault.title.slice(0, 6) },
                { value: 'all', label: '全库' },
              ]}
              value={scope}
              onChange={setScope}
              ariaLabel="标签统计范围"
              className="[&>button]:h-7 [&>button]:px-2.5 [&>button]:text-micro"
            />
            <button
              type="button"
              onClick={() => setSortBy((prev) => (prev === 'count' ? 'name' : 'count'))}
              className="press inline-flex h-7 items-center gap-1 rounded-lg px-2 text-micro font-medium text-ink-500 hover:bg-black/[0.045] hover:text-ink-900"
            >
              <span>{sortBy === 'count' ? '按热度' : '按名称'}</span>
            </button>
          </div>
        ) : null}

        {/* 搜索 / 快速新建标签输入框 */}
        {mode === 'pick' || scopedTagEntries.length >= 4 ? (
          <div className="mb-3 flex items-center gap-1.5">
            <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-paper-deep/60 px-2.5 focus-within:border-accent-400 focus-within:bg-surface">
              <Icon name={mode === 'pick' ? 'tag' : 'search'} className="h-3.5 w-3.5 shrink-0 text-ink-400" />
              <input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && mode === 'pick' && normalizedQueryTag) {
                    event.preventDefault();
                    handleAddNewPickTag();
                  }
                }}
                placeholder={mode === 'pick' ? '输入新标签名或筛选已有标签…' : '搜索标签…'}
                aria-label={mode === 'pick' ? '输入新标签名或筛选已有标签' : '搜索标签'}
                className="min-w-0 flex-1 bg-transparent text-caption text-ink-800 outline-none placeholder:text-ink-400"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="清空"
                  className="text-ink-400 hover:text-ink-700"
                >
                  <Icon name="close" className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            {mode === 'pick' && normalizedQueryTag ? (
              <button
                type="button"
                onClick={handleAddNewPickTag}
                className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-ink-900 px-3 text-caption font-medium text-white hover:bg-ink-800"
              >
                <Icon name="plus" className="h-3.5 w-3.5" />
                {canQuickCreateTag ? `新建 #${normalizedQueryTag}` : `添加 #${normalizedQueryTag}`}
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Pick 模式：当前卡片已挂标签 */}
        {mode === 'pick' && pickTagCoverage.size > 0 ? (
          <div className="mb-3 rounded-xl border border-line-soft bg-paper/60 p-2.5">
            <p className="mb-1.5 text-micro font-medium text-ink-400">当前标签</p>
            <div className="flex flex-wrap gap-1.5">
              {[...pickTagCoverage.entries()].map(([tag, count]) => {
                const isPartial = pickedCards.length > 1 && count < pickedCards.length;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => togglePickTag(tag)}
                    title={isPartial ? '点击为全部选中卡补齐该标签' : `点击移除 #${tag}`}
                    className={cn(
                      'press inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-micro font-medium transition-colors',
                      isPartial
                        ? 'border border-accent-200 bg-surface text-accent-700 hover:bg-accent-50'
                        : 'bg-accent-600 text-white hover:bg-accent-700',
                    )}
                  >
                    <span>#{tag}</span>
                    {isPartial ? (
                      <span className="font-mono text-[10px] opacity-75">
                        {count}/{pickedCards.length}
                      </span>
                    ) : (
                      <Icon name="close" className="h-3 w-3 opacity-80" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* 管理模式：若已有筛选则给一个清晰的清除入口 */}
        {mode === 'manage' && activeTag ? (
          <button
            type="button"
            onClick={() => {
              actions.setTagFilter(null);
              actions.closeTagSheet();
            }}
            className="press mb-2.5 flex h-9 w-full items-center justify-between rounded-xl bg-accent-50 px-3 text-caption font-medium text-accent-700 hover:bg-accent-100"
          >
            <span className="truncate">当前筛选：#{activeTag}</span>
            <span className="inline-flex shrink-0 items-center gap-1 text-micro">
              清除筛选
              <Icon name="close" className="h-3.5 w-3.5" />
            </span>
          </button>
        ) : null}

        {/* 标签列表 */}
        {visibleEntries.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-caption font-medium text-ink-500">
              {scopedTagEntries.length === 0 ? '还没有任何 #标签' : '没有匹配的标签'}
            </p>
            <p className="mt-1 text-micro text-ink-400">
              {mode === 'pick'
                ? '直接在上方输入标签名并回车，即可添加到卡片。'
                : '在随手记或文档里写 #标签，或点右上角让 AI 自动推荐标签。'}
            </p>
          </div>
        ) : mode === 'pick' ? (
          <div>
            <p className="mb-2 text-micro font-medium text-ink-400">点击快速添加或移除</p>
            <div className="flex flex-wrap gap-1.5">
              {visibleEntries.map(({ tag, count }) => {
                const covered = pickTagCoverage.get(tag) ?? 0;
                const allHave = pickedCards.length > 0 && covered === pickedCards.length;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => togglePickTag(tag)}
                    aria-pressed={allHave}
                    className={cn(
                      'press inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-caption font-medium transition-colors',
                      allHave
                        ? 'border-accent-500 bg-accent-50 text-accent-700'
                        : 'border-line bg-surface text-ink-700 hover:border-line-strong hover:bg-paper-deep',
                    )}
                  >
                    {allHave ? <Icon name="check" className="h-3 w-3 text-accent-600" strokeWidth={2.6} /> : null}
                    <span>#{tag}</span>
                    <span className="font-mono text-[10px] tabular-nums text-ink-400">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="divide-y divide-line-soft/80">
            {visibleEntries.map(({ tag, count }) => {
              const isCurrent = activeTag === tag;
              const confirming = confirmDeleteTag === tag;
              return (
                <div key={tag} data-tag-row={tag}>
                  <div className="flex items-center gap-0.5 py-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        actions.setTagFilter(isCurrent ? null : tag);
                        actions.closeTagSheet();
                      }}
                      aria-current={isCurrent ? 'true' : undefined}
                      className={cn(
                        'press flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors',
                        isCurrent ? 'bg-accent-50/70' : 'hover:bg-black/[0.035]',
                      )}
                    >
                      <span
                        className={cn(
                          'grid h-7 w-7 shrink-0 place-items-center rounded-lg text-micro font-semibold',
                          isCurrent ? 'bg-accent-600 text-white' : 'bg-paper-deep text-accent-600',
                        )}
                      >
                        #
                      </span>
                      <span className="min-w-0 flex-1 truncate text-body font-medium text-ink-800">{tag}</span>
                      <span className="shrink-0 font-mono text-micro tabular-nums text-ink-400">
                        {count} 张
                      </span>
                      {isCurrent ? (
                        <Icon name="check" className="h-4 w-4 shrink-0 text-accent-600" strokeWidth={2.4} />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActionTag(actionTag === tag ? null : tag)}
                      aria-label={`管理标签 #${tag}`}
                      aria-expanded={actionTag === tag}
                      className="press grid h-10 w-9 shrink-0 place-items-center rounded-lg text-ink-300 hover:bg-black/[0.05] hover:text-ink-600"
                    >
                      <Icon name="more" className="h-4 w-4" />
                    </button>
                  </div>

                  {actionTag === tag ? (
                    <div className="mb-1.5 flex items-center gap-1 px-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => startRename(tag)}
                        className="press inline-flex h-8 items-center gap-1 rounded-lg px-2 text-micro font-medium text-ink-600 hover:bg-black/[0.05]"
                      >
                        <Icon name="edit" className="h-3.5 w-3.5" />
                        重命名 / 合并
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDelete(tag)}
                        aria-label={confirming ? `确认删除标签 #${tag}` : `删除标签 #${tag}`}
                        className={cn(
                          'press ml-auto inline-flex h-8 items-center gap-1 rounded-lg px-2 text-micro font-medium',
                          confirming
                            ? 'bg-rose-600 text-white'
                            : 'text-ink-400 hover:bg-rose-50 hover:text-rose-600',
                        )}
                      >
                        <Icon name="trash" className="h-3.5 w-3.5" />
                        {confirming ? '再点确认' : '从所有卡片移除'}
                      </button>
                    </div>
                  ) : null}

                  {renamingTag === tag ? (
                    <div className="mb-2 px-2 pt-1">
                      <div className="flex items-center gap-1">
                        <Input
                          autoFocus
                          value={renameDraft}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                              event.preventDefault();
                              commitRename();
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              event.stopPropagation();
                              setRenamingTag(null);
                              setRenameDraft('');
                            }
                          }}
                          aria-label={`重命名标签 #${tag}`}
                          placeholder="输入新标签名（与已有标签同名将自动合并）"
                          className="h-9 text-caption"
                        />
                        <IconButton
                          label={renameIsMerge ? `合并到 #${renameNormalized}` : '保存标签名称'}
                          size="xs"
                          onClick={commitRename}
                          disabled={!renameNormalized || renameNormalized === tag}
                        >
                          <Icon name="check" className="h-3.5 w-3.5" />
                        </IconButton>
                        <IconButton
                          label="取消重命名"
                          size="xs"
                          onClick={() => {
                            setRenamingTag(null);
                            setRenameDraft('');
                          }}
                        >
                          <Icon name="close" className="h-3.5 w-3.5" />
                        </IconButton>
                      </div>
                      {renameIsMerge ? (
                        <p className="mt-1 px-1 text-micro text-accent-700">
                          将把 #{tag} 合并到已有标签 #{renameNormalized}（自动去重，支持撤销）
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {mode === 'manage' && untaggedCount > 0 ? (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-line-soft bg-paper/70 px-3 py-2 text-micro text-ink-500">
            <span>还有 {untaggedCount} 张无标签卡片</span>
            <button
              type="button"
              onClick={launchAiTagOrganize}
              className="press font-medium text-accent-600 hover:text-accent-700"
            >
              让 AI 自动推荐 →
            </button>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
