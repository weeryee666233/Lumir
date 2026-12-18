/**
 * P1-4：BlockNote 统一活体卡片引用（双态切换：收起 = 行内胶囊 `cardLink` ↔ 展开 = 内嵌预览框 `cardEmbed`）。
 *
 * - 收起态（`CardLinkInline`）：实时订阅目标卡片最新标题，支持整卡与局部（Section/标题/单块）引用；
 *   悬停预览局部内容，点击直达并滚动高亮目标块，Alt+点击右侧栏对照编辑；
 *   点击展开图标：独占一行时原地展开为预览框，位于句子中间时保留原句并在下方展开/收起预览框；
 * - 展开态（`CardEmbedBlock`）：实时渲染目标卡片正文或局部区块（虚线/主题色边表示“外部活体引用”），
 *   点击顶栏左侧直接收起还原为胶囊（不再存在第三种“折叠空横条”形态），支持「内联为章节」「侧栏编辑」「打开原卡」，
 *   并通过 `EmbedAncestorsContext` 防止 A → B → A 循环递归。
 */

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { useAppActions, useAppDb } from '@/app/store';
import { InteractiveWidget } from '@/components/cards/widgets';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import {
  blockContainsCardLink,
  extractPartialDoc,
  findBlockById,
  isSameCardRef,
  isStandaloneCardLinkBlock,
  normalizeCardRefScope,
  plainTextFromDoc,
  type CardRefIdentity,
} from '@/domain/richdoc';
import { selectCard, selectCardTags, selectLibrary } from '@/domain/selectors';
import { cardLabel, isInteractiveCard, isNoteCard, type CardRefScope, type RichBlock } from '@/domain/types';
import { RichText } from './RichText';
import { SectionEditorContext } from './SectionSpecs';

const EmbedAncestorsContext = createContext<ReadonlySet<string>>(new Set());

function toChildPartials(children: readonly RichBlock[] | undefined): Record<string, unknown>[] {
  if (!children?.length) return [];
  return children.map((child) => {
    const nested = toChildPartials(child.children);
    return {
      type: child.type,
      ...(child.props !== undefined ? { props: child.props } : {}),
      ...(child.content !== undefined ? { content: child.content } : {}),
      ...(nested.length > 0 ? { children: nested } : {}),
    };
  });
}

function CardLinkPill({
  cardId,
  fallbackLabel,
  blockId,
  anchorLabel,
  scope,
  getHostState,
  onToggleExpand,
}: {
  cardId: string;
  fallbackLabel: string;
  blockId?: string;
  anchorLabel?: string;
  scope?: CardRefScope;
  getHostState?: (hostBlockId?: string) => { standalone: boolean; expandedBelow: boolean };
  onToggleExpand?: (hostBlockId?: string) => void;
}) {
  const { db } = useAppDb();
  const actions = useAppActions();
  const rawTarget = selectCard(db, cardId);
  const target = rawTarget && rawTarget.triageStatus !== 'trashed' ? rawTarget : undefined;
  const displayTitle = target ? cardLabel(target) : fallbackLabel || '已删除的卡片';

  const hasPartial = Boolean(blockId?.trim() || anchorLabel?.trim());
  const resolvedScope = normalizeCardRefScope(scope, hasPartial);
  const partialResult =
    target && isNoteCard(target) && hasPartial
      ? extractPartialDoc(target.payload.doc, {
          blockId,
          anchorLabel,
          scope: resolvedScope,
        })
      : null;

  const displayAnchor = hasPartial
    ? (partialResult?.resolvedLabel || anchorLabel || '局部区块')
    : '';
  const jumpBlockId = partialResult?.resolvedBlockId || blockId || undefined;

  const pillRef = useRef<HTMLSpanElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const [previewPos, setPreviewPos] = useState<{ left: number; top: number } | null>(null);
  const [hostState, setHostState] = useState<{ standalone: boolean; expandedBelow: boolean }>({
    standalone: true,
    expandedBelow: false,
  });

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const schedulePreview = () => {
    if (!target) return;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = pillRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 320;
      const left = Math.min(window.innerWidth - width - 16, Math.max(16, rect.left));
      const preferBelow = rect.bottom + 180 < window.innerHeight;
      const top = preferBelow ? rect.bottom + 8 : Math.max(16, rect.top - 168);
      setPreviewPos({ left, top });
    }, 260);
  };

  const hidePreview = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setPreviewPos(null);
  };

  const targetLib = target ? selectLibrary(db, target.libraryId) : undefined;
  const targetTags = target && previewPos ? selectCardTags(target).slice(0, 4) : [];
  const targetSnippet =
    target && previewPos
      ? isNoteCard(target)
        ? hasPartial && partialResult
          ? partialResult.found
            ? plainTextFromDoc(partialResult.doc).replace(/\s+/g, ' ').trim().slice(0, 220) || '（该区块暂无正文）'
            : '原区块已变动或移除，点击查看原卡'
          : target.payload.text.replace(/\s+/g, ' ').trim().slice(0, 220)
        : `活体交互卡 · ${target.payload.widgetType}`
      : '';

  return (
    <span
      ref={pillRef}
      contentEditable={false}
      onMouseEnter={() => {
        if (getHostState) {
          const hostBlockId =
            pillRef.current?.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') ?? undefined;
          setHostState(getHostState(hostBlockId));
        }
        schedulePreview();
      }}
      onMouseLeave={hidePreview}
      className={cn(
        'group/clink mx-0.5 inline-flex max-w-[300px] items-center gap-1 rounded-md border px-1.5 py-[1px] align-baseline text-[13px] font-medium leading-snug transition-colors',
        target
          ? hasPartial
            ? 'border-accent-200/90 bg-accent-50/70 text-accent-700 hover:border-accent-300 hover:bg-accent-100/80'
            : 'border-accent-200/90 bg-accent-50/85 text-accent-700 hover:border-accent-300 hover:bg-accent-100/80'
          : 'border-line bg-paper-deep text-ink-400 line-through',
      )}
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          hidePreview();
          if (target) {
            actions.openEditor(target.id, e.altKey ? 'peek' : undefined, {
              preserveMode: !e.altKey,
              focusBlockId: jumpBlockId,
            });
          }
        }}
        title={
          target
            ? hasPartial
              ? `点击跳转到「${displayTitle} › ${displayAnchor}」（Alt+点击侧栏预览）`
              : `点击打开「${displayTitle}」（Alt+点击侧栏预览）`
            : '原卡片已被删除'
        }
        className="inline-flex min-w-0 items-center gap-1 text-left"
      >
        <Icon name={hasPartial ? 'layers' : 'link'} className="h-3 w-3 shrink-0 opacity-75" />
        <span className="truncate">{displayTitle}</span>
        {displayAnchor ? (
          <>
            <span className="shrink-0 opacity-50">›</span>
            <span className="max-w-[120px] truncate text-accent-800">{displayAnchor}</span>
          </>
        ) : null}
      </button>
      {target && onToggleExpand ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            hidePreview();
            const hostBlockId =
              pillRef.current?.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') ?? undefined;
            onToggleExpand(hostBlockId);
            if (getHostState) {
              setHostState(getHostState(hostBlockId));
            }
          }}
          title={
            hostState.expandedBelow
              ? '收起下方内嵌预览'
              : hostState.standalone
                ? hasPartial
                  ? '原地展开为局部区块预览'
                  : '原地展开为全文预览'
                : hasPartial
                  ? '在下方展开局部区块预览（保留当前句子）'
                  : '在下方展开全文预览（保留当前句子）'
          }
          className="hidden h-4 w-4 shrink-0 place-items-center rounded text-accent-600 hover:bg-accent-200/60 group-hover/clink:grid"
        >
          <Icon name={hostState.expandedBelow ? 'shrink' : 'expand'} className="h-2.5 w-2.5" />
        </button>
      ) : null}
      {target && previewPos && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="tooltip"
              style={{ left: previewPos.left, top: previewPos.top }}
              className="pointer-events-none fixed z-[120] w-[320px] animate-pop-in rounded-xl border border-line bg-surface/98 p-3 shadow-popover backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-400">
                <span className="truncate font-medium text-ink-600">
                  {targetLib ? `${targetLib.icon} ${targetLib.title}` : '📥 未归类'}
                </span>
                <span className="shrink-0 font-mono text-[10px]">点击跳转 · Alt 侧栏</span>
              </div>
              <p className="mt-1 line-clamp-1 text-[13px] font-semibold text-ink-950">
                {displayTitle}
                {displayAnchor ? (
                  <span className="ml-1 font-medium text-accent-700">› {displayAnchor}</span>
                ) : null}
              </p>
              {targetSnippet ? (
                <p className="mt-1 line-clamp-4 text-[12px] leading-relaxed text-ink-600">
                  {targetSnippet}
                </p>
              ) : null}
              {targetTags.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1">
                  {targetTags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded bg-accent-50 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-700"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

export const CardLinkInline = createReactInlineContentSpec(
  {
    type: 'cardLink',
    propSchema: {
      cardId: { default: '' },
      label: { default: '' },
      blockId: { default: '' },
      anchorLabel: { default: '' },
      scope: { default: 'card' },
    },
    content: 'none',
  },
  {
    render: ({ inlineContent, editor }) => {
      const cardId = String(inlineContent.props.cardId || '');
      const label = String(inlineContent.props.label || '');
      const blockId = String(inlineContent.props.blockId || '');
      const anchorLabel = String(inlineContent.props.anchorLabel || '');
      const scope = normalizeCardRefScope(inlineContent.props.scope, Boolean(blockId || anchorLabel));
      const targetRef: CardRefIdentity = { cardId, blockId, anchorLabel, scope };

      const findMatchingEmbedBelow = (
        hostHit: ReturnType<typeof findBlockById>,
      ): RichBlock | undefined => {
        if (!hostHit) return undefined;
        for (let i = hostHit.index + 1; i < hostHit.parentList.length; i += 1) {
          const sibling = hostHit.parentList[i];
          if (sibling.type !== 'cardEmbed') break;
          const siblingRef: CardRefIdentity = {
            cardId: typeof sibling.props?.cardId === 'string' ? sibling.props.cardId : '',
            blockId: typeof sibling.props?.blockId === 'string' ? sibling.props.blockId : '',
            anchorLabel:
              typeof sibling.props?.anchorLabel === 'string' ? sibling.props.anchorLabel : '',
            scope: normalizeCardRefScope(
              sibling.props?.scope,
              Boolean(sibling.props?.blockId || sibling.props?.anchorLabel),
            ),
          };
          if (isSameCardRef(siblingRef, targetRef)) return sibling;
        }
        return undefined;
      };

      const getHostState = (hostBlockId?: string): { standalone: boolean; expandedBelow: boolean } => {
        try {
          const docBlocks = editor.document as unknown as RichBlock[];
          const resolvedHostId =
            hostBlockId?.trim() || editor.getTextCursorPosition()?.block?.id || '';
          if (!resolvedHostId) return { standalone: false, expandedBelow: false };
          const hostHit = findBlockById(docBlocks, resolvedHostId);
          const standalone = isStandaloneCardLinkBlock(hostHit?.block, targetRef);
          if (standalone) return { standalone: true, expandedBelow: false };
          const below = findMatchingEmbedBelow(hostHit);
          return {
            standalone: false,
            expandedBelow: Boolean(below && below.props?.collapsed !== true),
          };
        } catch {
          return { standalone: false, expandedBelow: false };
        }
      };

      const handleToggleExpand = (hostBlockId?: string) => {
        try {
          const docBlocks = editor.document as unknown as RichBlock[];
          const resolvedHostId =
            hostBlockId?.trim() || editor.getTextCursorPosition()?.block?.id || '';
          if (!resolvedHostId) return;

          const hostHit = findBlockById(docBlocks, resolvedHostId);

          // 独占一行（仅含此引用胶囊）→ 直接原地展开为内嵌预览，不残留重复胶囊
          if (hostHit && isStandaloneCardLinkBlock(hostHit.block, targetRef)) {
            const hostChildren = toChildPartials(hostHit.block.children);
            const nextSibling = hostHit.parentList[hostHit.index + 1];
            const nextIsSameEmbed =
              nextSibling?.type === 'cardEmbed' &&
              isSameCardRef(
                {
                  cardId: typeof nextSibling.props?.cardId === 'string' ? nextSibling.props.cardId : '',
                  blockId: typeof nextSibling.props?.blockId === 'string' ? nextSibling.props.blockId : '',
                  anchorLabel:
                    typeof nextSibling.props?.anchorLabel === 'string' ? nextSibling.props.anchorLabel : '',
                  scope: normalizeCardRefScope(
                    nextSibling.props?.scope,
                    Boolean(nextSibling.props?.blockId || nextSibling.props?.anchorLabel),
                  ),
                },
                targetRef,
              );

            if (nextIsSameEmbed && nextSibling.id && hostChildren.length === 0) {
              const mergedChildren = toChildPartials(nextSibling.children);
              editor.replaceBlocks([resolvedHostId, nextSibling.id], [
                {
                  type: 'cardEmbed' as never,
                  props: {
                    cardId,
                    label,
                    collapsed: false,
                    blockId,
                    anchorLabel,
                    scope,
                  } as never,
                  ...(mergedChildren.length > 0 ? { children: mergedChildren } : {}),
                } as never,
              ]);
              return;
            }

            editor.replaceBlocks([resolvedHostId], [
              {
                type: 'cardEmbed' as never,
                props: {
                  cardId,
                  label,
                  collapsed: false,
                  blockId,
                  anchorLabel,
                  scope,
                } as never,
                ...(hostChildren.length > 0 ? { children: hostChildren } : {}),
              } as never,
            ]);
            return;
          }

          // 位于句子中间或非段落块中 → 保留原句；若下方已有同引用预览框则直接收起/展开
          const existingBelow = findMatchingEmbedBelow(hostHit);
          if (existingBelow?.id) {
            if (existingBelow.props?.collapsed === true) {
              editor.updateBlock(existingBelow.id, {
                props: { collapsed: false } as never,
              });
            } else if (!existingBelow.children?.length) {
              editor.removeBlocks([existingBelow.id]);
            } else {
              editor.updateBlock(existingBelow.id, {
                props: { collapsed: true } as never,
              });
            }
            return;
          }

          editor.insertBlocks(
            [
              {
                type: 'cardEmbed' as never,
                props: {
                  cardId,
                  label,
                  collapsed: false,
                  blockId,
                  anchorLabel,
                  scope,
                } as never,
              } as never,
            ],
            resolvedHostId,
            'after',
          );
        } catch {
          /* ignore */
        }
      };
      return (
        <CardLinkPill
          cardId={cardId}
          fallbackLabel={label}
          blockId={blockId || undefined}
          anchorLabel={anchorLabel || undefined}
          scope={scope}
          getHostState={getHostState}
          onToggleExpand={handleToggleExpand}
        />
      );
    },
    toExternalHTML: ({ inlineContent }) => {
      const cardId = String(inlineContent.props.cardId || '').trim();
      const label = String(inlineContent.props.label || '').trim();
      const blockId = String(inlineContent.props.blockId || '').trim();
      const anchorLabel = String(inlineContent.props.anchorLabel || '').trim();
      const scope = normalizeCardRefScope(inlineContent.props.scope, Boolean(blockId || anchorLabel));
      const displayLabel = blockId && anchorLabel ? `${label || cardId}#${anchorLabel}` : label || cardId;
      const scopeSuffix = blockId && scope === 'block' ? '~block' : '';
      const markdownRef = blockId
        ? `[[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`
        : `[[${displayLabel}|card:${cardId}]]`;
      return (
        <span
          data-card-link="true"
          data-card-id={cardId}
          data-label={label}
          data-block-id={blockId}
          data-anchor-label={anchorLabel}
          data-scope={scope}
        >
          {markdownRef}
        </span>
      );
    },
    parse: (element) => {
      if (element.getAttribute('data-card-link') !== 'true') return undefined;
      const cardId = (element.getAttribute('data-card-id') || '').trim();
      if (!cardId) return undefined;
      const blockId = (element.getAttribute('data-block-id') || '').trim();
      const anchorLabel = (element.getAttribute('data-anchor-label') || '').trim();
      const scope = normalizeCardRefScope(element.getAttribute('data-scope'), Boolean(blockId || anchorLabel));
      return {
        cardId,
        label: element.getAttribute('data-label') || '',
        blockId,
        anchorLabel,
        scope,
      };
    },
  },
);

function CardEmbedSurface({
  embedBlockId,
  cardId,
  fallbackLabel,
  blockId,
  anchorLabel,
  scope,
  collapsed,
  onToggleCollapse,
}: {
  embedBlockId: string;
  cardId: string;
  fallbackLabel: string;
  blockId?: string;
  anchorLabel?: string;
  scope?: CardRefScope;
  collapsed: boolean;
  onToggleCollapse: (resolvedTitle: string) => void;
}) {
  const { db } = useAppDb();
  const actions = useAppActions();
  const ancestors = useContext(EmbedAncestorsContext);
  const sectionCtx = useContext(SectionEditorContext);
  const rawTarget = selectCard(db, cardId);
  const target = rawTarget && rawTarget.triageStatus !== 'trashed' ? rawTarget : undefined;
  const lib = target ? selectLibrary(db, target.libraryId) : undefined;
  const title = target ? cardLabel(target) : fallbackLabel || '已删除的卡片';

  const hasPartial = Boolean(blockId?.trim() || anchorLabel?.trim());
  const resolvedScope = normalizeCardRefScope(scope, hasPartial);
  const partialResult =
    target && isNoteCard(target) && hasPartial
      ? extractPartialDoc(target.payload.doc, {
          blockId,
          anchorLabel,
          scope: resolvedScope,
        })
      : null;

  const displayAnchor = hasPartial
    ? (partialResult?.resolvedLabel || anchorLabel || '局部区块')
    : '';
  const jumpBlockId = partialResult?.resolvedBlockId || blockId || undefined;

  const ancestorKey = hasPartial && jumpBlockId ? `${cardId}#${jumpBlockId}` : cardId;
  const isCyclic = ancestors.has(ancestorKey) || (!hasPartial && ancestors.has(cardId));
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(ancestorKey);
  if (!hasPartial) nextAncestors.add(cardId);

  return (
    <div
      contentEditable={false}
      data-card-embed={cardId}
      data-card-embed-block={blockId || undefined}
      className="group/embed my-2 overflow-hidden rounded-xl border border-dashed border-accent-300/85 bg-accent-50/[0.22] shadow-hairline transition-colors hover:border-accent-400/90"
    >
      <div
        className={cn(
          'flex items-center justify-between gap-2 bg-accent-50/50 px-3 py-1.5',
          !collapsed && 'border-b border-accent-200/55',
        )}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onToggleCollapse(title)}
          title={collapsed ? '点击展开内嵌预览' : '点击收起为引用胶囊'}
          className="inline-flex min-w-0 items-center gap-1.5 text-left"
        >
          <Icon
            name={collapsed ? 'chevronRight' : 'chevronDown'}
            className="h-3.5 w-3.5 shrink-0 text-accent-600"
          />
          <Icon
            name={hasPartial ? 'layers' : 'link'}
            className="h-3.5 w-3.5 shrink-0 text-accent-600"
          />
          <span className="truncate text-[12.5px] font-semibold text-ink-900">{title}</span>
          {displayAnchor ? (
            <span className="inline-flex max-w-[180px] shrink-0 items-center gap-1 truncate rounded-md bg-accent-100/85 px-1.5 py-0.5 text-[11px] font-medium text-accent-800">
              <span className="opacity-60">›</span>
              <span className="truncate">{displayAnchor}</span>
            </span>
          ) : null}
          {lib && !displayAnchor ? (
            <span className="hidden shrink-0 rounded bg-surface/80 px-1.5 py-0.5 text-[10.5px] text-ink-500 sm:inline">
              {lib.icon} {lib.title}
            </span>
          ) : null}
        </button>

        {target ? (
          <div className="flex shrink-0 items-center gap-0.5">
            {sectionCtx && isNoteCard(target) && (!hasPartial || partialResult?.found) ? (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => sectionCtx.onInlineCardEmbed(embedBlockId)}
                title="将此引用内容内联吸收为当前卡的标题章节（不删除原卡）"
                className="press hidden items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-ink-500 hover:bg-accent-100/70 hover:text-accent-800 group-hover/embed:inline-flex"
              >
                <Icon name="heading" className="h-3 w-3" />
                <span>内联为章节</span>
              </button>
            ) : null}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                actions.openEditor(target.id, 'peek', {
                  focusBlockId: jumpBlockId,
                })
              }
              title="在右侧伴随栏打开原卡对照编辑"
              className="press hidden items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-ink-600 hover:bg-accent-100/70 hover:text-accent-800 group-hover/embed:inline-flex"
            >
              <Icon name="columns" className="h-3 w-3" />
              <span>侧栏编辑</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) =>
                actions.openEditor(target.id, e.altKey ? 'peek' : undefined, {
                  preserveMode: !e.altKey,
                  focusBlockId: jumpBlockId,
                })
              }
              className="press inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-accent-700 hover:bg-accent-100/70"
            >
              <Icon name="arrowUpRight" className="h-3 w-3" />
              <span>打开原卡</span>
            </button>
          </div>
        ) : (
          <span className="text-[11px] text-ink-400">原卡已移除</span>
        )}
      </div>

      {!collapsed ? (
        <div className="px-3.5 py-2.5">
          {!target ? (
            <p className="text-[12px] italic text-ink-400">被引用的原卡片已不存在。</p>
          ) : isCyclic ? (
            <p className="text-[12px] italic text-amber-700">检测到循环嵌套引用，已自动折叠以避免无限展开。</p>
          ) : (
            <EmbedAncestorsContext.Provider value={nextAncestors}>
              {isNoteCard(target) ? (
                hasPartial && partialResult ? (
                  !partialResult.found ? (
                    <div className="flex items-center justify-between gap-2 text-[12px] text-ink-500">
                      <span className="italic">原区块「{displayAnchor}」已变动或移除。</span>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => actions.openEditor(target.id, 'peek')}
                        className="font-medium text-accent-600 hover:underline"
                      >
                        查看原卡
                      </button>
                    </div>
                  ) : partialResult.doc.blocks.length === 0 ? (
                    <p className="text-[12px] italic text-ink-400">该区块暂无正文内容。</p>
                  ) : (
                    <RichText
                      doc={partialResult.doc}
                      className="text-[13.5px]"
                      onTagClick={(tag) => actions.setTagFilter(tag)}
                    />
                  )
                ) : (
                  <RichText
                    doc={target.payload.doc}
                    className="text-[13.5px]"
                    onTagClick={(tag) => actions.setTagFilter(tag)}
                  />
                )
              ) : isInteractiveCard(target) ? (
                <InteractiveWidget card={target} compact />
              ) : null}
            </EmbedAncestorsContext.Provider>
          )}
        </div>
      ) : null}
    </div>
  );
}

export const CardEmbedBlock = createReactBlockSpec(
  {
    type: 'cardEmbed',
    propSchema: {
      cardId: { default: '' },
      label: { default: '' },
      collapsed: { default: false },
      blockId: { default: '' },
      anchorLabel: { default: '' },
      scope: { default: 'card' },
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => {
      const cardId = String(block.props.cardId || '');
      const label = String(block.props.label || '');
      const blockId = String(block.props.blockId || '');
      const anchorLabel = String(block.props.anchorLabel || '');
      const scope = normalizeCardRefScope(block.props.scope, Boolean(blockId || anchorLabel));

      const handleConvertToLink = (resolvedTitle: string) => {
        try {
          const docBlocks = editor.document as unknown as RichBlock[];
          const hit = findBlockById(docBlocks, block.id);
          const childPartials = toChildPartials(hit?.block.children);
          const targetRef: CardRefIdentity = { cardId, blockId, anchorLabel, scope };
          // 向上跳过连续的 cardEmbed 兄弟块，找到紧邻其上的宿主文本块
          let hostAbove: RichBlock | undefined;
          if (hit) {
            for (let i = hit.index - 1; i >= 0; i -= 1) {
              if (hit.parentList[i].type === 'cardEmbed') continue;
              hostAbove = hit.parentList[i];
              break;
            }
          }

          // 如果上方紧邻的宿主块本身就是包含同引用的句子，直接收掉下方预览块，避免重复胶囊
          if (hostAbove && childPartials.length === 0 && blockContainsCardLink(hostAbove, targetRef)) {
            editor.removeBlocks([block.id]);
            return;
          }

          editor.replaceBlocks([block.id], [
            {
              type: 'paragraph' as never,
              content: [
                {
                  type: 'cardLink' as never,
                  props: {
                    cardId,
                    label: resolvedTitle || label,
                    blockId,
                    anchorLabel,
                    scope,
                  } as never,
                } as never,
                ' ',
              ] as never,
              ...(childPartials.length > 0 ? { children: childPartials } : {}),
            } as never,
          ]);
        } catch {
          /* ignore */
        }
      };

      return (
        <CardEmbedSurface
          embedBlockId={block.id}
          cardId={cardId}
          fallbackLabel={label}
          blockId={blockId || undefined}
          anchorLabel={anchorLabel || undefined}
          scope={scope}
          collapsed={block.props.collapsed}
          onToggleCollapse={(resolvedTitle) => {
            // 统一为双态（胶囊 ↔ 展开框）：展开态点击收起直接回归胶囊；历史折叠态点击则展开
            if (block.props.collapsed) {
              editor.updateBlock(block.id, {
                props: { collapsed: false },
              });
            } else {
              handleConvertToLink(resolvedTitle);
            }
          }}
        />
      );
    },
    toExternalHTML: ({ block }) => {
      const cardId = String(block.props.cardId || '').trim();
      const label = String(block.props.label || '').trim();
      const blockId = String(block.props.blockId || '').trim();
      const anchorLabel = String(block.props.anchorLabel || '').trim();
      const scope = normalizeCardRefScope(block.props.scope, Boolean(blockId || anchorLabel));
      const displayLabel = blockId && anchorLabel ? `${label || cardId}#${anchorLabel}` : label || cardId;
      const scopeSuffix = blockId && scope === 'block' ? '~block' : '';
      const markdownEmbed = blockId
        ? `![[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`
        : `![[${displayLabel}|card:${cardId}]]`;
      return (
        <div
          data-card-embed="true"
          data-card-id={cardId}
          data-label={label}
          data-block-id={blockId}
          data-anchor-label={anchorLabel}
          data-scope={scope}
          data-collapsed={block.props.collapsed ? 'true' : 'false'}
        >
          {markdownEmbed}
        </div>
      );
    },
    parse: (element) => {
      if (element.getAttribute('data-card-embed') !== 'true') return undefined;
      const cardId = (element.getAttribute('data-card-id') || '').trim();
      if (!cardId) return undefined;
      const blockId = (element.getAttribute('data-block-id') || '').trim();
      const anchorLabel = (element.getAttribute('data-anchor-label') || '').trim();
      const scope = normalizeCardRefScope(element.getAttribute('data-scope'), Boolean(blockId || anchorLabel));
      return {
        cardId,
        label: element.getAttribute('data-label') || '',
        collapsed: element.getAttribute('data-collapsed') === 'true',
        blockId,
        anchorLabel,
        scope,
      };
    },
  },
);
