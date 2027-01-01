import {
  newId,
} from '../../lib/id';
import {
  cardLabel,
  type CardBinding,
  type CrystalDb,
  type NoteCard,
  type RichBlock,
  type RichDoc,
} from '../types';
import {
  blockPlainText,
  cloneBlocksWithFreshIds,
  demoteHeadingsInBlocks,
  docHasContent,
  extractPartialDoc,
  findBlockById,
  getHeadingSectionRange,
  listTableBlocks,
  paragraphBlock,
  replaceBlockInTree,
} from '../richdoc';
import { insertCard, makeNoteCard, updateCardDoc } from './cards';
import { mountCardToView } from './views';

// ---------------------------------------------------------------------------
// 卡片内 Section ↔ 独立卡片 ↔ 白板分区（颗粒度自由升降）
// ---------------------------------------------------------------------------

function makeFreshBlockId(): string {
  return newId('blk');
}

function buildNewCardDocFromBlocks(title: string, bodyBlocks: readonly RichBlock[]): RichDoc {
  const freshBody = cloneBlocksWithFreshIds(bodyBlocks, makeFreshBlockId);
  const trimmedTitle = title.trim();
  const firstIsH1 =
    freshBody[0]?.type === 'heading' && Number(freshBody[0].props?.level ?? 1) === 1;
  const blocks: RichBlock[] = [];
  if (trimmedTitle && !firstIsH1) {
    blocks.push({
      id: makeFreshBlockId(),
      type: 'heading',
      props: { level: 1 },
      content: [{ type: 'text', text: trimmedTitle }],
    });
  }
  blocks.push(...freshBody);
  if (!docHasContent({ version: 1, blocks })) {
    blocks.push({
      id: makeFreshBlockId(),
      type: 'paragraph',
      content: [{ type: 'text', text: trimmedTitle || '新卡片' }],
    });
  }
  return { version: 1, blocks };
}

export type ExtractReplaceMode = 'embed' | 'link' | 'remove' | 'none';

export interface ExtractBlocksOptions {
  /** 新卡片标题（缺省取第一块文本） */
  title?: string;
  /** 要提取到新卡片的内容块（若指定 sourceBlockId 且未传 blocks，则自动从源卡取该块） */
  blocks?: readonly RichBlock[];
  /** 可选：源卡片中要被替换的块 id（如某个 section 块 id） */
  sourceBlockId?: string;
  /** 原位置如何处理：替换为 cardEmbed / cardLink / 仅移出 / 保留原样 */
  replaceMode?: ExtractReplaceMode;
  /** 可选：顺手挂载到指定视图 */
  mountToView?: {
    viewId: string;
    x?: number;
    y?: number;
    sectionId?: string | null;
    parentItemId?: string | null;
    columnKey?: string;
  };
}

/**
 * 将卡片中的某个 Section 或任意块切片提炼为独立新卡片（继承源卡的主库与文件夹），
 * 并按 `replaceMode` 在源卡原位替换为 `cardEmbed` / `cardLink` 或移除，可选顺手挂到目标视图。
 */
/** 抽卡/拆卡把原卡里的表格迁走后，将原卡上已悬空的绑定平滑迁移到承接表格的新卡（若无承接表则清理悬空绑定）。 */
function reconcileExtractedBindings(
  db: CrystalDb,
  sourceCardId: string,
  candidateCardIds: readonly string[],
): CrystalDb {
  const affected = db.bindings.filter((b) => b.targetCardId === sourceCardId);
  if (affected.length === 0) return db;
  const sourceCard = db.cards.find((c): c is NoteCard => c.id === sourceCardId && c.cardType === 'note');
  if (sourceCard && listTableBlocks(sourceCard.payload.doc.blocks).length > 0) {
    return db;
  }

  let fallbackTarget: { cardId: string; blockId?: string } | null = null;
  for (const cid of candidateCardIds) {
    const candidate = db.cards.find((c): c is NoteCard => c.id === cid && c.cardType === 'note');
    if (!candidate) continue;
    const tables = listTableBlocks(candidate.payload.doc.blocks);
    if (tables.length > 0) {
      fallbackTarget = { cardId: candidate.id, blockId: tables[0]?.id };
      break;
    }
  }

  const seenPairs = new Set<string>();
  const nextBindings: CardBinding[] = [];
  for (const b of db.bindings) {
    if (b.targetCardId !== sourceCardId) {
      seenPairs.add(`${b.interactiveCardId}::${b.targetCardId}`);
      nextBindings.push(b);
    }
  }
  if (fallbackTarget) {
    for (const b of affected) {
      const pair = `${b.interactiveCardId}::${fallbackTarget.cardId}`;
      if (seenPairs.has(pair)) continue;
      seenPairs.add(pair);
      nextBindings.push({
        ...b,
        targetCardId: fallbackTarget.cardId,
        ...(fallbackTarget.blockId ? { targetBlockId: fallbackTarget.blockId } : { targetBlockId: undefined }),
      });
    }
  }
  return { ...db, bindings: nextBindings };
}

export function extractBlocksToNewCard(
  db: CrystalDb,
  sourceCardId: string,
  options: ExtractBlocksOptions,
): { db: CrystalDb; newCardId: string } | null {
  const source = db.cards.find(
    (card): card is NoteCard => card.id === sourceCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!source) return null;

  let extractedBlocks: readonly RichBlock[] = options.blocks ?? [];
  let inferredTitle = options.title?.trim() ?? '';
  let headingRange: ReturnType<typeof getHeadingSectionRange> = null;

  if (options.sourceBlockId) {
    headingRange = getHeadingSectionRange(source.payload.doc.blocks, options.sourceBlockId);
  }

  if (options.sourceBlockId && extractedBlocks.length === 0) {
    if (headingRange) {
      inferredTitle = inferredTitle || headingRange.title || '拆分卡片';
      extractedBlocks =
        headingRange.bodyBlocks.length > 0 ? headingRange.bodyBlocks : [paragraphBlock(inferredTitle)];
    } else {
      const hit = findBlockById(source.payload.doc.blocks, options.sourceBlockId);
      if (!hit) return null;
      if (hit.block.type === 'section') {
        inferredTitle = inferredTitle || blockPlainText(hit.block).trim() || '拆分卡片';
        extractedBlocks = hit.block.children?.length ? hit.block.children : [paragraphBlock(inferredTitle)];
      } else {
        inferredTitle = inferredTitle || blockPlainText(hit.block).trim().slice(0, 48) || '拆分卡片';
        extractedBlocks = [hit.block];
      }
    }
  }

  if (extractedBlocks.length === 0) return null;
  if (!inferredTitle) {
    inferredTitle = blockPlainText(extractedBlocks[0]).trim().slice(0, 48) || '拆分卡片';
  }

  const newDoc = buildNewCardDocFromBlocks(inferredTitle, extractedBlocks);
  const newCard = makeNoteCard({
    libraryId: source.libraryId,
    folderId: source.folderId ?? null,
    doc: newDoc,
  });

  let next = insertCard(db, newCard);

  const replaceMode = options.replaceMode ?? 'embed';
  if (options.sourceBlockId && replaceMode !== 'none') {
    const replacement: RichBlock[] =
      replaceMode === 'embed'
        ? [
            {
              id: makeFreshBlockId(),
              type: 'cardEmbed',
              props: {
                cardId: newCard.id,
                label: inferredTitle,
                collapsed: false,
              },
            },
          ]
        : replaceMode === 'link'
          ? [
              {
                id: makeFreshBlockId(),
                type: 'paragraph',
                content: [
                  {
                    type: 'cardLink',
                    props: { cardId: newCard.id, label: inferredTitle },
                  },
                ],
              },
            ]
          : [];

    let nextSourceBlocks: RichBlock[] | null = null;
    if (headingRange) {
      // 在标题真正所在的父块列表（顶层或嵌套 children）里精确替换章节范围，避免拿嵌套下标误切顶层块
      const replaceRangeInTree = (
        list: readonly RichBlock[],
      ): { blocks: RichBlock[]; replaced: boolean } => {
        const idx = list.findIndex((b) => b.id === options.sourceBlockId);
        if (idx >= 0) {
          return {
            blocks: [
              ...list.slice(0, headingRange!.headingIndex),
              ...replacement,
              ...list.slice(headingRange!.endIndex + 1),
            ],
            replaced: true,
          };
        }
        let changedAny = false;
        const mapped = list.map((block) => {
          if (!block.children || block.children.length === 0) return block;
          const childRes = replaceRangeInTree(block.children);
          if (!childRes.replaced) return block;
          changedAny = true;
          return { ...block, children: childRes.blocks };
        });
        return changedAny ? { blocks: mapped, replaced: true } : { blocks: list as RichBlock[], replaced: false };
      };
      const replaced = replaceRangeInTree(source.payload.doc.blocks);
      if (replaced.replaced) nextSourceBlocks = replaced.blocks;
    } else {
      const replaced = replaceBlockInTree(source.payload.doc.blocks, options.sourceBlockId, replacement);
      if (replaced.replaced) nextSourceBlocks = replaced.blocks;
    }

    if (nextSourceBlocks) {
      const candidateBlocks =
        nextSourceBlocks.length > 0 && docHasContent({ version: 1, blocks: nextSourceBlocks })
          ? nextSourceBlocks
          : [
              {
                id: makeFreshBlockId(),
                type: 'paragraph',
                content: [
                  {
                    type: 'cardLink',
                    props: { cardId: newCard.id, label: inferredTitle },
                  },
                ],
              },
            ];
      next = updateCardDoc(next, source.id, candidateBlocks);
    }
  }

  if (options.mountToView) {
    next = mountCardToView(next, options.mountToView.viewId, newCard.id, {
      x: options.mountToView.x,
      y: options.mountToView.y,
      sectionId: options.mountToView.sectionId,
      parentItemId: options.mountToView.parentItemId,
      columnKey: options.mountToView.columnKey,
    }).db;
  }

  next = reconcileExtractedBindings(next, source.id, [newCard.id]);

  return { db: next, newCardId: newCard.id };
}

/**
 * 将长卡片按顶层 `section` 区块（优先）或二级标题（H2）批量拆分为多张独立卡片；
 * 支持把原卡转换为包含内嵌卡或双链列表的总览索引卡。
 */
export function splitCardIntoCards(
  db: CrystalDb,
  sourceCardId: string,
  options: { replaceMode?: 'embed' | 'link' | 'keep' } = {},
): { db: CrystalDb; createdCardIds: string[] } | null {
  const source = db.cards.find(
    (card): card is NoteCard => card.id === sourceCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!source) return null;

  const replaceMode = options.replaceMode ?? 'embed';
  const topBlocks = source.payload.doc.blocks;
  const hasTopSections = topBlocks.some((b) => b.type === 'section');

  interface SplitChunk {
    title: string;
    bodyBlocks: RichBlock[];
    sourceIndexStart: number;
    sourceIndexEnd: number;
  }

  const chunks: SplitChunk[] = [];
  const preservedPrefix: RichBlock[] = [];

  if (hasTopSections) {
    for (let i = 0; i < topBlocks.length; i += 1) {
      const b = topBlocks[i];
      if (b.type === 'section') {
        const title = blockPlainText(b).trim() || `区块 ${chunks.length + 1}`;
        const body = b.children?.length ? b.children : [paragraphBlock(title)];
        chunks.push({ title, bodyBlocks: body, sourceIndexStart: i, sourceIndexEnd: i });
      } else if (chunks.length === 0) {
        preservedPrefix.push(b);
      }
    }
  } else {
    // 按 H2 标题切分（保留首块 H1 及首个 H2 之前的前言）
    let current: SplitChunk | null = null;
    for (let i = 0; i < topBlocks.length; i += 1) {
      const b = topBlocks[i];
      const isH2 = b.type === 'heading' && Number(b.props?.level ?? 1) === 2;
      if (isH2) {
        if (current) {
          current.sourceIndexEnd = i - 1;
          chunks.push(current);
        }
        const title = blockPlainText(b).trim() || `章节 ${chunks.length + 1}`;
        current = {
          title,
          bodyBlocks: b.children?.length ? [...b.children] : [],
          sourceIndexStart: i,
          sourceIndexEnd: i,
        };
      } else if (current) {
        current.bodyBlocks.push(b);
      } else {
        preservedPrefix.push(b);
      }
    }
    if (current) {
      current.sourceIndexEnd = topBlocks.length - 1;
      chunks.push(current);
    }
  }

  if (chunks.length === 0) return null;

  let next = db;
  const created: Array<{ id: string; title: string; chunk: SplitChunk }> = [];
  for (const chunk of chunks) {
    const newDoc = buildNewCardDocFromBlocks(chunk.title, chunk.bodyBlocks);
    const newCard = makeNoteCard({
      libraryId: source.libraryId,
      folderId: source.folderId ?? null,
      doc: newDoc,
    });
    next = insertCard(next, newCard);
    created.push({ id: newCard.id, title: chunk.title, chunk });
  }

  if (replaceMode !== 'keep') {
    const nextSourceBlocks: RichBlock[] = [];
    if (hasTopSections) {
      let chunkCursor = 0;
      for (const b of topBlocks) {
        if (b.type === 'section') {
          const item = created[chunkCursor++];
          if (item) {
            nextSourceBlocks.push(
              replaceMode === 'embed'
                ? {
                    id: makeFreshBlockId(),
                    type: 'cardEmbed',
                    props: { cardId: item.id, label: item.title, collapsed: false },
                  }
                : {
                    id: makeFreshBlockId(),
                    type: 'bulletListItem',
                    content: [{ type: 'cardLink', props: { cardId: item.id, label: item.title } }],
                  },
            );
          }
        } else {
          nextSourceBlocks.push(b);
        }
      }
    } else {
      nextSourceBlocks.push(...preservedPrefix);
      for (const item of created) {
        nextSourceBlocks.push(
          replaceMode === 'embed'
            ? {
                id: makeFreshBlockId(),
                type: 'cardEmbed',
                props: { cardId: item.id, label: item.title, collapsed: false },
              }
            : {
                id: makeFreshBlockId(),
                type: 'bulletListItem',
                content: [{ type: 'cardLink', props: { cardId: item.id, label: item.title } }],
              },
        );
      }
    }
    if (docHasContent({ version: 1, blocks: nextSourceBlocks })) {
      next = updateCardDoc(next, source.id, nextSourceBlocks);
    }
    next = reconcileExtractedBindings(
      next,
      source.id,
      created.map((c) => c.id),
    );
  }

  return { db: next, createdCardIds: created.map((c) => c.id) };
}

/**
 * 反向降维：将文档内的某条 `cardEmbed`（支持整卡或局部引用）内联吸收为本地 `section` 区块。
 * 不删除被引用的原卡，保证数据绝对安全。
 */
export function inlineCardEmbedToSection(
  db: CrystalDb,
  hostCardId: string,
  embedBlockId: string,
): CrystalDb {
  const host = db.cards.find(
    (card): card is NoteCard => card.id === hostCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!host) return db;

  const hit = findBlockById(host.payload.doc.blocks, embedBlockId);
  if (!hit || hit.block.type !== 'cardEmbed') return db;

  const targetCardId = typeof hit.block.props?.cardId === 'string' ? hit.block.props.cardId.trim() : '';
  // 禁止自内嵌原地展开，防止指数级自我复制
  if (!targetCardId || targetCardId === hostCardId) return db;
  const target = db.cards.find(
    (card): card is NoteCard => card.id === targetCardId && card.cardType === 'note' && card.triageStatus !== 'trashed',
  );
  if (!target) return db;

  const blockId = typeof hit.block.props?.blockId === 'string' ? hit.block.props.blockId.trim() : '';
  const anchorLabel = typeof hit.block.props?.anchorLabel === 'string' ? hit.block.props.anchorLabel.trim() : '';
  const rawScope = hit.block.props?.scope;
  const scope = rawScope === 'section' || rawScope === 'block' ? rawScope : 'card';

  let title = cardLabel(target);
  let bodyBlocks: RichBlock[];

  if (blockId || anchorLabel) {
    const partial = extractPartialDoc(target.payload.doc, { blockId, anchorLabel, scope });
    if (!partial.found) return db;
    title = partial.resolvedLabel || anchorLabel || title;
    bodyBlocks = cloneBlocksWithFreshIds(partial.doc.blocks, makeFreshBlockId);
  } else {
    const srcBlocks = target.payload.doc.blocks;
    // 若原卡首块是 H1 标题，将其作为 section 标题，其余作为 children，避免重复标题
    const first = srcBlocks[0];
    if (first && first.type === 'heading') {
      title = blockPlainText(first).trim() || title;
      const bodySource = first.children?.length
        ? [...first.children, ...srcBlocks.slice(1)]
        : srcBlocks.slice(1);
      bodyBlocks = cloneBlocksWithFreshIds(bodySource, makeFreshBlockId);
    } else {
      bodyBlocks = cloneBlocksWithFreshIds(srcBlocks, makeFreshBlockId);
    }
  }

  // 自动推算当前内嵌所处的标题层级（若前方已有 H2，则吸收为 H3；否则为 H2，零列表缩进）
  let parentHeadingLevel = 1;
  const hostBlocks = host.payload.doc.blocks;
  const topIdx = hostBlocks.findIndex((b) => b.id === embedBlockId);
  if (topIdx > 0) {
    for (let i = topIdx - 1; i >= 0; i -= 1) {
      const prev = hostBlocks[i];
      if (prev.type === 'heading') {
        parentHeadingLevel = Math.min(5, Math.max(1, Number(prev.props?.level ?? 1)));
        break;
      }
    }
  }
  const headingLevel = Math.min(6, Math.max(2, parentHeadingLevel + 1));
  const demotedBody = demoteHeadingsInBlocks(bodyBlocks, Math.max(0, headingLevel - 1));

  const replacementBlocks: RichBlock[] = [
    {
      id: makeFreshBlockId(),
      type: 'heading',
      props: {
        level: headingLevel,
      },
      content: [{ type: 'text', text: title }],
    },
    ...(demotedBody.length > 0 ? demotedBody : [paragraphBlock()]),
  ];

  const replaced = replaceBlockInTree(host.payload.doc.blocks, embedBlockId, replacementBlocks);
  if (!replaced.replaced) return db;
  return updateCardDoc(db, host.id, replaced.blocks);
}
