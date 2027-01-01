/**
 * 纯领域层：全局待办聚合引擎（Global Tasks Hub）。
 *
 * - 零 schema 变更：直接从全库所有非回收站笔记卡的 `checkListItem` 块实时聚合；
 * - 兼容无 `block.id` 的 Markdown 导入 / 随手记卡片（自动使用稳定路径键 `path:i.j.k`）；
 * - 支持行内日期解析（`@YYYY-MM-DD` / `📅 YYYY-MM-DD`），缺省继承卡片属性 `dueDate`；
 * - 提供不可变勾选回写函数 `toggleTaskInDoc`，保障单步 Ctrl+Z 撤销与不变量安全。
 */

import { getDbIndex } from '../../domain/dbIndex';
import { blockPlainText, toggleCheckListItemInDoc } from '../../domain/richdoc';
import { selectCardTags } from '../../domain/selectors';
import { cardLabel, isNoteCard, type CrystalDb, type NoteCard, type RichBlock } from '../../domain/types';

export { toggleCheckListItemInDoc as toggleTaskInDoc };

export interface ExtractedTaskItem {
  id: string;
  cardId: string;
  cardTitle: string;
  libraryId: string;
  libraryTitle: string;
  libraryIcon: string;
  /** 优先使用真实 `block.id`；若块尚未生成 id（如随手记/模板卡），回退为 `path:0.1.2` */
  blockId: string;
  /** 若该块具有真实 `block.id`，可用于编辑器滚动高亮 */
  hasRealBlockId: boolean;
  text: string;
  checked: boolean;
  dueDate: string | null;
  priority: string | null;
  tags: string[];
  updatedAt: number;
}

const INLINE_DATE_RE = /(?:@|📅\s*)(\d{4}-\d{2}-\d{2})/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PATH_KEY_PREFIX = 'path:';

function extractInlineDueDate(text: string): string | null {
  const m = text.match(INLINE_DATE_RE);
  return m && DATE_KEY_RE.test(m[1]) ? m[1] : null;
}

export function extractCardTasks(
  card: NoteCard,
  libraryTitle: string,
  libraryIcon: string,
): ExtractedTaskItem[] {
  const items: ExtractedTaskItem[] = [];
  const cardTitle = cardLabel(card);
  const cardDue =
    typeof card.properties?.dueDate === 'string' && DATE_KEY_RE.test(card.properties.dueDate)
      ? card.properties.dueDate
      : null;
  const priority =
    typeof card.properties?.priority === 'string' && card.properties.priority.trim()
      ? card.properties.priority.trim()
      : null;
  const tags = selectCardTags(card);

  const walk = (blocks: readonly RichBlock[], pathPrefix: string) => {
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      const currentPath = pathPrefix ? `${pathPrefix}.${i}` : String(i);
      if (block.type === 'checkListItem') {
        const text = blockPlainText(block).trim();
        if (text) {
          const hasRealBlockId = Boolean(block.id && block.id.trim());
          const blockKey = hasRealBlockId ? block.id! : `${PATH_KEY_PREFIX}${currentPath}`;
          const checked = block.props?.checked === true;
          const dueDate = extractInlineDueDate(text) ?? cardDue;
          items.push({
            id: `${card.id}::${blockKey}`,
            cardId: card.id,
            cardTitle,
            libraryId: card.libraryId,
            libraryTitle,
            libraryIcon,
            blockId: blockKey,
            hasRealBlockId,
            text,
            checked,
            dueDate,
            priority,
            tags,
            updatedAt: card.updatedAt,
          });
        }
      }
      if (block.children?.length) {
        walk(block.children, currentPath);
      }
    }
  };

  walk(card.payload.doc.blocks, '');
  return items;
}

export interface SelectTasksOptions {
  libraryId?: string | null;
  status?: 'all' | 'open' | 'done';
  tag?: string | null;
  query?: string;
}

export function selectAllTasks(
  db: CrystalDb,
  opts: SelectTasksOptions = {},
): ExtractedTaskItem[] {
  const idx = getDbIndex(db);
  const status = opts.status ?? 'all';
  const libFilter = opts.libraryId || null;
  const tagFilter = opts.tag ? opts.tag.replace(/^#/, '').toLowerCase() : null;
  const q = opts.query ? opts.query.trim().toLowerCase() : '';

  const all: ExtractedTaskItem[] = [];
  for (const card of idx.visibleCards) {
    if (!isNoteCard(card)) continue;
    if (libFilter && card.libraryId !== libFilter) continue;
    const lib = idx.librariesById.get(card.libraryId);
    const extracted = extractCardTasks(
      card,
      lib?.title ?? '收集箱',
      lib?.icon ?? '📥',
    );
    for (const task of extracted) {
      if (status === 'open' && task.checked) continue;
      if (status === 'done' && !task.checked) continue;
      if (
        tagFilter &&
        !task.tags.some(
          (t) => t.toLowerCase() === tagFilter || t.toLowerCase().startsWith(`${tagFilter}/`),
        )
      ) {
        continue;
      }
      if (
        q &&
        !task.text.toLowerCase().includes(q) &&
        !task.cardTitle.toLowerCase().includes(q)
      ) {
        continue;
      }
      all.push(task);
    }
  }

  // 未完成优先；有截止日期且越近/越逾期越靠前；同级按卡片更新时间倒序
  all.sort((a, b) => {
    if (a.checked !== b.checked) return a.checked ? 1 : -1;
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
      return a.dueDate.localeCompare(b.dueDate);
    }
    if (a.dueDate && !b.dueDate) return -1;
    if (!a.dueDate && b.dueDate) return 1;
    return b.updatedAt - a.updatedAt;
  });

  return all;
}

export function countOpenTasks(db: CrystalDb): number {
  const idx = getDbIndex(db);
  let total = 0;
  const walk = (blocks: readonly RichBlock[]) => {
    for (const block of blocks) {
      if (block.type === 'checkListItem' && block.props?.checked !== true) {
        if (blockPlainText(block).trim()) total += 1;
      }
      if (block.children?.length) walk(block.children);
    }
  };
  for (const card of idx.visibleCards) {
    if (!isNoteCard(card)) continue;
    walk(card.payload.doc.blocks);
  }
  return total;
}
