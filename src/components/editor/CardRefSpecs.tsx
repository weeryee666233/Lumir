/**
 * P1-4：BlockNote 卡片双链引用（`cardLink` 行内胶囊）与全文内嵌预览（`cardEmbed` Transclusion）。
 *
 * - `CardLinkInline`：实时订阅目标卡片最新标题（原卡改名自动更新），点击可在侧栏/主区打开，
 *   并提供一键转为「全文内嵌」的快捷按钮；
 * - `CardEmbedBlock`：实时渲染目标卡片正文（文档卡用 RichText，交互卡用 InteractiveWidget），
 *   通过 `EmbedAncestorsContext` 防止 A → B → A 循环递归。
 */

import { createContext, useContext } from 'react';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { useApp } from '@/app/store';
import { InteractiveWidget } from '@/components/cards/widgets';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { cardLabel, isInteractiveCard, isNoteCard } from '@/domain/types';
import { RichText } from './RichText';

const EmbedAncestorsContext = createContext<ReadonlySet<string>>(new Set());

function CardLinkPill({
  cardId,
  fallbackLabel,
  onConvertToEmbed,
}: {
  cardId: string;
  fallbackLabel: string;
  onConvertToEmbed?: () => void;
}) {
  const { state, actions } = useApp();
  const target = state.db.cards.find((c) => c.id === cardId && c.triageStatus !== 'trashed');
  const displayTitle = target ? cardLabel(target) : fallbackLabel || '已删除的卡片';

  return (
    <span
      contentEditable={false}
      className={cn(
        'group/clink mx-0.5 inline-flex max-w-[260px] items-center gap-1 rounded-md border px-1.5 py-[1px] align-baseline text-[13px] font-medium leading-snug transition-colors',
        target
          ? 'border-accent-200/90 bg-accent-50/85 text-accent-700 hover:border-accent-300 hover:bg-accent-100/80'
          : 'border-line bg-paper-deep text-ink-400 line-through',
      )}
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (target) actions.openEditor(target.id, 'peek');
        }}
        title={target ? `点击在侧栏打开「${displayTitle}」` : '原卡片已被删除'}
        className="inline-flex min-w-0 items-center gap-1 text-left"
      >
        <Icon name="link" className="h-3 w-3 shrink-0 opacity-75" />
        <span className="truncate">{displayTitle}</span>
      </button>
      {target && onConvertToEmbed ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onConvertToEmbed();
          }}
          title="在下方展开为全文内嵌预览（Transclusion）"
          className="hidden h-4 w-4 shrink-0 place-items-center rounded text-accent-600 hover:bg-accent-200/60 group-hover/clink:grid"
        >
          <Icon name="expand" className="h-2.5 w-2.5" />
        </button>
      ) : null}
    </span>
  );
}

export const CardLinkInline = createReactInlineContentSpec(
  {
    type: 'cardLink',
    propSchema: {
      cardId: { default: '' },
      label: { default: '' },
    },
    content: 'none',
  },
  {
    render: ({ inlineContent, editor }) => {
      const cardId = String(inlineContent.props.cardId || '');
      const label = String(inlineContent.props.label || '');
      const handleConvertToEmbed = () => {
        try {
          const cursor = editor.getTextCursorPosition();
          if (cursor?.block) {
            editor.insertBlocks(
              [
                {
                  type: 'cardEmbed' as never,
                  props: { cardId, label, collapsed: false } as never,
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
          onConvertToEmbed={handleConvertToEmbed}
        />
      );
    },
  },
);

function CardEmbedSurface({
  cardId,
  fallbackLabel,
  collapsed,
  onToggleCollapse,
}: {
  cardId: string;
  fallbackLabel: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
}) {
  const { state, actions } = useApp();
  const ancestors = useContext(EmbedAncestorsContext);
  const target = state.db.cards.find((c) => c.id === cardId && c.triageStatus !== 'trashed');
  const lib = target ? state.db.libraries.find((l) => l.id === target.libraryId) : undefined;
  const title = target ? cardLabel(target) : fallbackLabel || '已删除的卡片';

  const isCyclic = ancestors.has(cardId);
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(cardId);

  return (
    <div
      contentEditable={false}
      data-card-embed={cardId}
      className="my-2 overflow-hidden rounded-xl border border-accent-200/80 bg-paper/65 shadow-hairline"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line-soft bg-accent-50/45 px-3 py-1.5">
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
          <Icon name="link" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
          <span className="truncate text-[12.5px] font-semibold text-ink-900">{title}</span>
          {lib ? (
            <span className="hidden shrink-0 rounded bg-surface/80 px-1.5 py-0.5 text-[10.5px] text-ink-500 sm:inline">
              {lib.icon} {lib.title}
            </span>
          ) : null}
        </button>

        {target ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => actions.openEditor(target.id, 'peek')}
            className="press inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-accent-700 hover:bg-accent-100/70"
          >
            <Icon name="arrowUpRight" className="h-3 w-3" />
            <span>打开原卡</span>
          </button>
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
                <RichText
                  doc={target.payload.doc}
                  className="text-[13.5px]"
                  onTagClick={(tag) => actions.setTagFilter(tag)}
                />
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
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => (
      <CardEmbedSurface
        cardId={block.props.cardId}
        fallbackLabel={block.props.label}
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
