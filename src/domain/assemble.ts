/**
 * 视图顺序阅读与成文模型（P0-2 · Assemble View）。
 *
 * 将四种空间视图（导图 / 白板 / 看板 / PDF）投影为统一、确定性的线状文档结构：
 * - 导图：前序遍历分支树（depth 0..N）+ 分支下挂载卡片；
 * - 白板：按 Section 空间顺序（从上到下、从左到右）展开 + 末尾「未分组」；
 * - 看板：按列序展开，保留待办列完成状态；
 * - PDF：按页码正序展开，每组携带 `pdfPage` 便于一键跳回原页。
 *
 * 纯函数设计：同时驱动 AssembleView 阅读流、合成新文档卡、Markdown 与 DOCX 导出，
 * 保证「所见顺序即所导顺序」。
 */

import {
  selectBoardSections,
  selectKanbanColumns,
  selectMindmapTree,
  selectUngroupedBoardItems,
  selectViewCards,
  selectViewNodeCards,
} from '@/domain/selectors';
import {
  VIEW_TYPE_LABELS,
  isNoteCard,
  type Card,
  type CrystalDb,
  type RichBlock,
  type ViewCardItem,
  type WorkspaceView,
} from '@/domain/types';
import { cardSectionMarkdown, cardTitleOf, interactiveCardSummary } from '@/lib/share';

export interface AssembledCardEntry {
  item: ViewCardItem;
  card: Card;
  /** 仅看板待办列有值：true = 完成，false = 未完成 */
  done?: boolean;
  /** 仅 PDF 视图有值：锚定页码 */
  pdfPage?: number;
}

export interface AssembledSection {
  id: string;
  title: string;
  /** 标题层级（2..4，对应 H2..H4） */
  headingLevel: number;
  /** 可选元信息副标签（例如看板列待办统计 / PDF 页码） */
  badge?: string;
  /** 仅 PDF 视图有值 */
  pdfPage?: number;
  entries: AssembledCardEntry[];
}

export interface AssembledDocument {
  viewId: string;
  viewType: WorkspaceView['viewType'];
  title: string;
  libraryTitle: string;
  subtitle: string;
  sections: AssembledSection[];
  totalCards: number;
  totalChars: number;
}

function countCardChars(card: Card): number {
  const raw = isNoteCard(card) ? card.payload.text : `${card.payload.title} ${interactiveCardSummary(card)}`;
  return [...raw.replace(/\s+/g, '')].length;
}

export function buildViewAssembleModel(db: CrystalDb, view: WorkspaceView): AssembledDocument {
  const lib = db.libraries.find((l) => l.id === view.libraryId);
  const libraryTitle = lib ? `${lib.icon} ${lib.title}` : '未知主库';
  const sections: AssembledSection[] = [];

  if (view.viewType === 'mindmap') {
    const tree = selectMindmapTree(db, view.id);
    for (const node of tree) {
      const headingLevel = Math.min(4, 2 + node.depth);
      const cards = selectViewNodeCards(db, view.id, node.id);
      sections.push({
        id: `sec_${node.id}`,
        title: node.title || '未命名分支',
        headingLevel,
        entries: cards.map(({ item, card }) => ({ item, card })),
      });
    }
  } else if (view.viewType === 'board') {
    const groups = selectBoardSections(db, view.id)
      .slice()
      .sort((a, b) => {
        const ay = a.section.posY ?? 0;
        const by = b.section.posY ?? 0;
        const rowDiff = Math.floor(ay / 80) - Math.floor(by / 80);
        if (rowDiff !== 0) return rowDiff;
        return (a.section.posX ?? 0) - (b.section.posX ?? 0) || ay - by;
      });
    for (const group of groups) {
      sections.push({
        id: `sec_${group.section.id}`,
        title: group.section.title || '未命名分区',
        headingLevel: 2,
        entries: group.items.map(({ item, card }) => ({ item, card })),
      });
    }
    const ungrouped = selectUngroupedBoardItems(db, view.id);
    if (ungrouped.length > 0) {
      sections.push({
        id: 'sec_ungrouped',
        title: '未分组卡片',
        headingLevel: 2,
        entries: ungrouped.map(({ item, card }) => ({ item, card })),
      });
    }
  } else if (view.viewType === 'kanban') {
    for (const col of selectKanbanColumns(db, view.id)) {
      const badge = col.todo
        ? `${col.doneCount}/${col.items.length} 完成`
        : `${col.items.length} 张`;
      sections.push({
        id: `sec_col_${col.key}`,
        title: col.key,
        headingLevel: 2,
        badge,
        entries: col.items.map(({ item, card }) => ({
          item,
          card,
          done: col.todo ? typeof item.doneAt === 'number' : undefined,
        })),
      });
    }
  } else if (view.viewType === 'pdf') {
    const entries = selectViewCards(db, view.id);
    const byPage = new Map<number, Array<{ item: ViewCardItem; card: Card }>>();
    for (const entry of entries) {
      const page = entry.item.page ?? 1;
      const list = byPage.get(page);
      if (list) list.push(entry);
      else byPage.set(page, [entry]);
    }
    for (const page of Array.from(byPage.keys()).sort((a, b) => a - b)) {
      const items = byPage.get(page) ?? [];
      sections.push({
        id: `sec_page_${page}`,
        title: `第 ${page} 页`,
        headingLevel: 2,
        pdfPage: page,
        badge: `${items.length} 条摘录`,
        entries: items.map(({ item, card }) => ({ item, card, pdfPage: page })),
      });
    }
  }

  let totalCards = 0;
  let totalChars = 0;
  for (const sec of sections) {
    totalCards += sec.entries.length;
    for (const entry of sec.entries) {
      totalChars += countCardChars(entry.card);
    }
  }

  const subtitle =
    view.viewType === 'pdf' && view.config?.pdf
      ? `${VIEW_TYPE_LABELS[view.viewType]} · ${view.config.pdf.fileName}（共 ${view.config.pdf.pageCount} 页）`
      : `${VIEW_TYPE_LABELS[view.viewType]} · ${libraryTitle}`;

  return {
    viewId: view.id,
    viewType: view.viewType,
    title: view.title,
    libraryTitle,
    subtitle,
    sections,
    totalCards,
    totalChars,
  };
}

/** 将顺序拼装模型转为结构化 Markdown（与 viewMarkdown 保持一致风格）。 */
export function assembledToMarkdown(doc: AssembledDocument): string {
  const parts: string[] = [`# ${doc.title}`, '', `> ${doc.subtitle} · ${doc.totalCards} 张卡片 · 约 ${doc.totalChars} 字`];
  for (const sec of doc.sections) {
    const hashes = '#'.repeat(Math.min(4, Math.max(2, sec.headingLevel)));
    parts.push('', `${hashes} ${sec.title}`);
    for (const entry of sec.entries) {
      parts.push('', cardSectionMarkdown(entry.card, Math.min(6, sec.headingLevel + 1), entry.done));
    }
  }
  return parts.join('\n').trim();
}

/** 将顺序拼装模型合成为可直接落库的 RichBlock[]（用于「一键合成新文档卡」）。 */
export function assembledToRichBlocks(doc: AssembledDocument): RichBlock[] {
  const blocks: RichBlock[] = [
    {
      type: 'heading',
      props: { level: 1 },
      content: [{ type: 'text', text: `${doc.title}（汇总长文）` }],
    },
    {
      type: 'callout',
      props: { tone: 'accent' },
      content: [
        {
          type: 'text',
          text: `由「${doc.title}」顺序拼装生成 · 共 ${doc.totalCards} 张源卡片 · 约 ${doc.totalChars} 字`,
        },
      ],
    },
  ];

  for (const sec of doc.sections) {
    blocks.push({
      type: 'heading',
      props: { level: Math.min(3, Math.max(2, sec.headingLevel)) },
      content: [{ type: 'text', text: sec.title }],
    });

    for (const entry of sec.entries) {
      const card = entry.card;
      const prefix = entry.done === true ? '✅ ' : entry.done === false ? '☐ ' : '';
      if (isNoteCard(card)) {
        const stripBlockIds = (list: readonly RichBlock[]): RichBlock[] =>
          list.map((b) => {
            const copy = structuredClone(b);
            delete copy.id;
            if (copy.children && copy.children.length > 0) {
              copy.children = stripBlockIds(copy.children);
            }
            return copy;
          });
        const clonedBlocks = stripBlockIds(card.payload.doc.blocks);
        const firstBlock = clonedBlocks[0];
        const alreadyHasHeading = firstBlock?.type === 'heading';
        if (!alreadyHasHeading) {
          blocks.push({
            type: 'heading',
            props: { level: 3 },
            content: [{ type: 'text', text: `${prefix}${cardTitleOf(card)}` }],
          });
        } else if (prefix && firstBlock) {
          if (Array.isArray(firstBlock.content)) {
            firstBlock.content = [{ type: 'text', text: prefix }, ...firstBlock.content];
          } else if (typeof firstBlock.content === 'string') {
            firstBlock.content = `${prefix}${firstBlock.content}`;
          }
        }
        blocks.push(...clonedBlocks);
      } else {
        blocks.push({
          type: 'callout',
          props: { tone: 'jade' },
          content: [
            {
              type: 'text',
              text: `${prefix}交互卡「${card.payload.title}」：${interactiveCardSummary(card)}`,
            },
          ],
        });
      }
    }
  }

  return blocks;
}

/** 判断一张卡片是否包含复杂块（手写墨迹/表格/图片/公式/附件/内嵌卡），此类卡片走侧栏 BlockNote 精编以免损块。 */
export function hasComplexBlocks(card: Card): boolean {
  if (!isNoteCard(card)) return true;
  const COMPLEX = new Set(['ink', 'table', 'image', 'callout', 'status', 'cardEmbed', 'section', 'math', 'video', 'audio', 'file']);
  const hasComplexInline = (inlines: readonly unknown[]): boolean => {
    for (const item of inlines) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { type?: string; content?: unknown };
      if (rec.type === 'cardLink' || rec.type === 'inlineMath') return true;
      if (Array.isArray(rec.content) && hasComplexInline(rec.content)) return true;
    }
    return false;
  };
  const walk = (blocks: readonly RichBlock[]): boolean => {
    for (const b of blocks) {
      if (COMPLEX.has(b.type)) return true;
      if (Array.isArray(b.content) && hasComplexInline(b.content)) return true;
      if (b.children && walk(b.children)) return true;
    }
    return false;
  };
  return walk(card.payload.doc.blocks);
}
