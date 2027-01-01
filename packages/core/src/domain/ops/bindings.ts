import type {
  CardBinding,
  CrystalDb,
  NoteCard,
  RichBlock,
  RichDoc,
} from '../types';
import {
  listTableBlocks,
} from '../richdoc';
import {
  newId,
} from '../../lib/id';
import { now, patchCard } from './helpers';
import { appendTableRow, notePayloadFromBlocks } from './cards';

// ---------------------------------------------------------------------------
// 绑定：交互卡 ↔ 数据卡（v3 语义，v4 不变）
// ---------------------------------------------------------------------------

/** 解析绑定目标里的表格块：指定 id 必须命中；缺省取文档第一张表。 */
export function resolveBoundTableBlock(target: NoteCard, targetBlockId?: string): RichBlock | undefined {
  const tables = listTableBlocks(target.payload.doc.blocks);
  if (tables.length === 0) return undefined;
  if (targetBlockId) return tables.find((block) => block.id === targetBlockId);
  return tables[0];
}

/** 手工导入 / 极老数据里的表格块可能没有 id：绑定前补一个稳定 id，否则无法按块回写。 */
function ensureTableBlockId(
  db: CrystalDb,
  target: NoteCard,
  block: RichBlock,
): { db: CrystalDb; blockId: string | null } {
  if (block.id) return { db, blockId: block.id };
  const blockId = newId('tbl');
  const assign = (blocks: RichBlock[]): RichBlock[] =>
    blocks.map((item) => {
      if (item === block) return { ...item, id: blockId };
      if (!item.children || item.children.length === 0) return item;
      return { ...item, children: assign(item.children) };
    });
  const nextDoc: RichDoc = { version: 1, blocks: assign(target.payload.doc.blocks) };
  const next = patchCard(db, target.id, (card) =>
    card.cardType === 'note'
      ? {
          ...card,
          payload: notePayloadFromBlocks(nextDoc.blocks),
          updatedAt: now(),
        }
      : card,
  );
  return { db: next, blockId };
}

export function addBinding(
  db: CrystalDb,
  interactiveCardId: string,
  targetCardId: string,
  permission: CardBinding['permission'] = 'read_write',
  targetBlockId?: string,
): CrystalDb {
  const interactive = db.cards.find(
    (card) => card.id === interactiveCardId && card.triageStatus !== 'trashed',
  );
  const target = db.cards.find(
    (card) => card.id === targetCardId && card.triageStatus !== 'trashed',
  );
  if (!interactive || interactive.cardType !== 'interactive') return db;
  if (!target || target.cardType !== 'note') return db;
  const block = resolveBoundTableBlock(target, targetBlockId);
  if (!block) return db;
  if (db.bindings.some((b) => b.interactiveCardId === interactiveCardId && b.targetCardId === targetCardId)) {
    return db;
  }
  const ensured = ensureTableBlockId(db, target, block);
  return {
    ...ensured.db,
    bindings: [
      ...ensured.db.bindings,
      {
        interactiveCardId,
        targetCardId,
        ...(ensured.blockId ? { targetBlockId: ensured.blockId } : {}),
        permission,
      },
    ],
  };
}

export function removeBinding(db: CrystalDb, interactiveCardId: string, targetCardId: string): CrystalDb {
  const bindings = db.bindings.filter(
    (binding) =>
      !(binding.interactiveCardId === interactiveCardId && binding.targetCardId === targetCardId),
  );
  return bindings.length === db.bindings.length ? db : { ...db, bindings };
}

/** 交互卡回写文档里的表格：追加一行（列数对齐；权限不足直接拒绝）。 */
export function appendRowToBoundTable(
  db: CrystalDb,
  interactiveCardId: string,
  row: readonly string[],
): {
  db: CrystalDb;
  targetCardId: string | null;
  targetBlockId: string | null;
  blocked: 'no_binding' | 'read_only' | 'no_table' | null;
} {
  const binding = db.bindings.find((b) => b.interactiveCardId === interactiveCardId);
  if (!binding) return { db, targetCardId: null, targetBlockId: null, blocked: 'no_binding' };
  if (binding.permission !== 'read_write') {
    return {
      db,
      targetCardId: binding.targetCardId,
      targetBlockId: binding.targetBlockId ?? null,
      blocked: 'read_only',
    };
  }
  const source = db.cards.find(
    (card) => card.id === interactiveCardId && card.triageStatus !== 'trashed',
  );
  if (!source || source.cardType !== 'interactive') {
    return { db, targetCardId: binding.targetCardId, targetBlockId: null, blocked: 'no_binding' };
  }
  const target = db.cards.find(
    (card) => card.id === binding.targetCardId && card.triageStatus !== 'trashed',
  );
  if (!target || target.cardType !== 'note') {
    return { db, targetCardId: binding.targetCardId, targetBlockId: null, blocked: 'no_table' };
  }
  const block = resolveBoundTableBlock(target, binding.targetBlockId);
  if (!block) {
    return { db, targetCardId: target.id, targetBlockId: null, blocked: 'no_table' };
  }
  const ensured = ensureTableBlockId(db, target, block);
  if (!ensured.blockId) {
    return { db, targetCardId: target.id, targetBlockId: null, blocked: 'no_table' };
  }
  return {
    db: appendTableRow(ensured.db, target.id, ensured.blockId, row),
    targetCardId: target.id,
    targetBlockId: ensured.blockId,
    blocked: null,
  };
}
