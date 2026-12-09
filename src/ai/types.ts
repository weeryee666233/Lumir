/**
 * AI 工匠的接口与边界。
 *
 * 产品硬约束（来自 knowledge-tree 的 Crystal 规格）：
 * 1. **框选即上下文**：上下文只有用户选中的卡片，不读全库；
 * 2. **血统不可篡改**：产出必须带 `aiMeta`（当时指令 + 源卡片 + 模型），UI 必须显示；
 * 3. **非破坏**：只新增一张卡片，绝不改 / 删原文。
 *
 * v1.2 起没有"表格卡"：对比表产出的是一张**文档卡**（标题 heading + 表格块），
 * 和用户手写的文档同构；交互卡仍然是活体部件。
 *
 * M1 有两种执行器：
 * - `local`：确定性规则引擎（无网络、无 key，永远可用）；
 * - `deepseek`：可选直连 DeepSeek API，失败自动回落到本地引擎并在 `warning` 里说明。
 */

import type { AiPrefs, AiMeta, Card, InteractivePayload } from '@/domain/types';
import { cardLabel } from '@/domain/types';

export type CraftOutput = 'table' | 'interactive';

export interface CraftsmanRequest {
  prompt: string;
  cards: Card[];
  output: CraftOutput;
  settings: AiPrefs;
}

/** 对比表草稿：写入时由 store 转成「heading + 表格块」的文档卡。 */
export interface TableDraft {
  title: string;
  columns: string[];
  rows: string[][];
}

export type CraftsmanGeneratedPayload =
  | { cardType: 'note'; payload: TableDraft }
  | { cardType: 'interactive'; payload: InteractivePayload };

export type CraftsmanResult = CraftsmanGeneratedPayload & {
  meta: AiMeta;
  /** 非致命提示（例如"DeepSeek 失败，已用本地引擎"） */
  warning?: string;
};

export class CraftsmanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CraftsmanError';
  }
}

function oneLine(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 把卡片压成一行给模型看（也用于本地引擎）。 */
export function describeCardForPrompt(card: Card): string {
  if (card.cardType === 'note') {
    return `[文档] ${oneLine(cardLabel(card), 60)}：${oneLine(card.payload.text, 160)}`;
  }
  return `[交互卡] ${card.payload.title}（${card.payload.widgetType}）`;
}

export function shortPrompt(prompt: string, fallback: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) return fallback;
  return trimmed.length > 16 ? `${trimmed.slice(0, 16)}…` : trimmed;
}