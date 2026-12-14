/**
 * P1-4：BlockNote 卡片双链引用（`cardLink` 行内胶囊）与全文/局部内嵌预览（`cardEmbed` Transclusion）。
 *
 * - `CardLinkInline`：实时订阅目标卡片最新标题（原卡改名自动更新），支持整卡与局部（Section/标题/单块）引用；
 *   悬停预览局部内容，点击直达并滚动高亮目标块，并提供一键转为「内嵌预览」的快捷按钮；
 * - `CardEmbedBlock`：实时渲染目标卡片正文或局部区块（与本地 `SectionBlock` 共用同一视觉语言，
 *   虚线/主题色边表示“外部活体引用”），支持「侧栏伴随编辑」「打开原卡」「内联为本地区块」，
 *   并通过 `EmbedAncestorsContext` 防止 A → B → A 循环递归。
 */

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { useAppActions, useAppDb } from '@/app/store';
import { InteractiveWidget } from '@/components/cards/widgets';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { extractPartialDoc, plainTextFromDoc } from '@/domain/richdoc';
import { selectCard, selectCardTags, selectLibrary } from '@/domain/selectors';
import { cardLabel, isInteractiveCard, isNoteCard, type CardRefScope } from '@/domain/types';
import { RichText } from './RichText';
import { SectionEditorContext } from './SectionSpecs';

const EmbedAncestorsContext = createContext<ReadonlySet<string>>(new Set());

function normalizeScope(raw: unknown, hasAnchor: boolean): CardRefScope {
  if (raw === 'section' || raw === 'block' || raw === 'card') return raw;
  return hasAnchor ? 'section' : 'card';
}

function CardLinkPill({
  cardId,
  fallbackLabel,
  blockId,
  anchorLabel,
  scope,
  onConvertToEmbed,
}: {
  cardId: string;
  fallbackLabel: string;
  blockId?: string;
  anchorLabel?: string;
  scope?: CardRefScope;
  onConvertToEmbed?: () => void;
}) {
  const { db } = useAppDb();
  const actions = useAppActions();
  const rawTarget = selectCard(db, cardId);
  const target = rawTarget && rawTarget.triageStatus !== 'trashed' ? rawTarget : undefined;
  const displayTitle = target ? cardLabel(target) : fallbackLabel || '已删除的卡片';

  const hasPartial = Boolean(blockId?.trim() || anchorLabel?.trim());
  const resolvedScope = normalizeScope(scope, hasPartial);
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
      onMouseEnter={schedulePreview}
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
      {target && onConvertToEmbed ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            hidePreview();
            onConvertToEmbed();
          }}
          title={hasPartial ? '在下方展开为局部区块内嵌预览' : '在下方展开为全文内嵌预览（Transclusion）'}
          className="hidden h-4 w-4 shrink-0 place-items-center rounded text-accent-600 hover:bg-accent-200/60 group-hover/clink:grid"
        >
          <Icon name="expand" className="h-2.5 w-2.5" />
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
      const scope = normalizeScope(inlineContent.props.scope, Boolean(blockId || anchorLabel));
      const handleConvertToEmbed = () => {
        try {
          const cursor = editor.getTextCursorPosition();
          if (cursor?.block) {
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
              cursor.block,
              'after',
            );
          }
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
          onConvertToEmbed={handleConvertToEmbed}
        />
      );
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
  onToggleCollapse: () => void;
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
  const resolvedScope = normalizeScope(scope, hasPartial);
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
      <div className="flex items-center justify-between gap-2 border-b border-accent-200/55 bg-accent-50/50 px-3 py-1.5">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleCollapse}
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
    render: ({ block, editor }) => (
      <CardEmbedSurface
        embedBlockId={block.id}
        cardId={block.props.cardId}
        fallbackLabel={block.props.label}
        blockId={block.props.blockId || undefined}
        anchorLabel={block.props.anchorLabel || undefined}
        scope={normalizeScope(
          block.props.scope,
          Boolean(block.props.blockId || block.props.anchorLabel),
        )}
        collapsed={block.props.collapsed}
        onToggleCollapse={() => {
          editor.updateBlock(block.id, {
            props: { collapsed: !block.props.collapsed },
          });
        }}
      />
    ),
  },
);
