/**
 * AI 一键制卡引擎（从任意笔记提炼主动回忆问答抽认卡）。
 *
 * - 支持远程 LLM（OpenAI / Claude / DeepSeek / Ollama）输出高质量问答对；
 * - 零密钥或网络异常时自动回落至确定性本地提炼引擎（基于标题段落、定义句式与关键结论）。
 */

import { blockPlainText } from '../../domain/richdoc';
import { cardLabel, type AiPrefs, type NoteCard, type RichBlock } from '../../domain/types';
import { newId } from '../../lib/id';
import { callProviderChat, isRemoteAiConfigured } from '../../ai/providers';

export interface GeneratedFlashcardDraft {
  id: string;
  front: string;
  back: string;
  sourceCardId: string;
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenced?.[1] ? fenced[1].trim() : trimmed;
}

/** 确定性本地制卡：从标题节、冒号定义句和关键句中生成高质量问答草稿。 */
export function generateFlashcardsLocally(
  card: NoteCard,
  maxCards = 6,
): GeneratedFlashcardDraft[] {
  const drafts: GeneratedFlashcardDraft[] = [];
  const title = cardLabel(card).trim();
  const seenFronts = new Set<string>();

  const pushDraft = (front: string, back: string) => {
    const f = front.trim();
    const b = back.trim();
    if (f.length < 4 || b.length < 4) return;
    if (seenFronts.has(f)) return;
    seenFronts.add(f);
    drafts.push({
      id: newId('wgt'),
      front: f.slice(0, 160),
      back: b.slice(0, 320),
      sourceCardId: card.id,
    });
  };

  // 1. 从 H2 / H3 标题 + 紧随正文提取
  const blocks: readonly RichBlock[] = card.payload.doc.blocks;
  for (let i = 0; i < blocks.length && drafts.length < maxCards; i += 1) {
    const blk = blocks[i];
    if (blk.type === 'heading' && Number(blk.props?.level ?? 1) >= 2) {
      const heading = blockPlainText(blk).trim();
      if (!heading || heading.length < 2) continue;
      const bodyParts: string[] = [];
      let j = i + 1;
      while (j < blocks.length && blocks[j].type !== 'heading' && bodyParts.join(' ').length < 220) {
        const txt = blockPlainText(blocks[j]).trim();
        if (txt) bodyParts.push(txt);
        j += 1;
      }
      if (bodyParts.length > 0) {
        pushDraft(`「${heading}」的核心要点是什么？`, bodyParts.join('；'));
      }
    }
  }

  // 2. 从冒号 / 破折号定义行提取
  const plainLines = (card.payload.text || '')
    .split('\n')
    .map((l) => l.replace(/^[-*#>\s\[\]xX]+/, '').trim())
    .filter((l) => l.length >= 6);

  for (const line of plainLines) {
    if (drafts.length >= maxCards) break;
    const defMatch = line.match(/^([^：:—\-]{2,22})\s*[：:—]\s*(.{6,})$/);
    if (defMatch) {
      const term = defMatch[1].trim();
      const desc = defMatch[2].trim();
      if (term !== title) {
        pushDraft(`什么是「${term}」？`, desc);
      }
    }
  }

  // 3. 保底：根据标题 + 正文要点生成一张概览卡
  if (drafts.length === 0 && title) {
    const body = plainLines.filter((l) => l !== title).slice(0, 4).join('\n');
    pushDraft(`「${title}」的核心结论是什么？`, body || '点击「编辑题库」补充自己的理解与关键例子。');
  }

  return drafts.slice(0, maxCards);
}

export async function generateFlashcardsFromCard(
  card: NoteCard,
  settings: AiPrefs,
  opts: { maxCards?: number; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ cards: GeneratedFlashcardDraft[]; usedRemote: boolean; warning?: string }> {
  const maxCards = Math.max(1, Math.min(12, opts.maxCards ?? 6));
  const fallback = generateFlashcardsLocally(card, maxCards);

  if (!isRemoteAiConfigured(settings)) {
    return { cards: fallback, usedRemote: false };
  }

  const content = `${cardLabel(card)}\n\n${card.payload.md || card.payload.text}`.trim().slice(0, 4000);
  try {
    const res = await callProviderChat({
      settings,
      messages: [
        {
          role: 'system',
          content:
            '你是记忆科学专家，擅长把笔记转化为适合 FSRS 间隔重复的「主动回忆抽认卡」。' +
            `请只输出一个合法 JSON 数组（最多 ${maxCards} 张），每项格式：{"front": "清晰的问题或概念提示", "back": "精炼准确的答案"}。不要输出任何解释文字。`,
        },
        {
          role: 'user',
          content: `请基于以下笔记生成 ${maxCards} 张以内高质量记忆卡：\n\n${content}`,
        },
      ],
      temperature: 0.3,
      maxTokens: 1200,
      stream: false,
      signal: opts.signal,
      fetchImpl: opts.fetchImpl,
    });

    const parsed = JSON.parse(stripCodeFence(res.content)) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('模型未返回 JSON 数组');
    }
    const valid: GeneratedFlashcardDraft[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { front?: unknown; back?: unknown };
      const front = typeof rec.front === 'string' ? rec.front.trim() : '';
      const back = typeof rec.back === 'string' ? rec.back.trim() : '';
      if (!front || !back) continue;
      valid.push({
        id: newId('wgt'),
        front: front.slice(0, 180),
        back: back.slice(0, 400),
        sourceCardId: card.id,
      });
      if (valid.length >= maxCards) break;
    }

    if (valid.length === 0) {
      return { cards: fallback, usedRemote: false, warning: '未解析出有效问答，已回落本地提炼' };
    }
    return { cards: valid, usedRemote: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { cards: fallback, usedRemote: false, warning: msg };
  }
}
