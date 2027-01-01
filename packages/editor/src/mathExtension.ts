/**
 * BlockNote 数学公式实时输入扩展（对照 Milkdown / ProseMirror 事务规范加固版）：
 * - 在正文中输入 `$...$`、`\$ x^2 \$` 或 `\(...\)` 后（含中文 IME 输入法提交），自动转为结构化 `inlineMath` 行内公式节点；
 * - 使用精确的 ProseMirror 节点坐标映射（不假设非文本节点 nodeSize === 1），避免偏移错位或 RangeError；
 * - 以 `view.composing` + `event.isComposing` 为准（附带 blur 兜底），根治中文/Android IME 状态卡死；
 * - 支持双向闭合（先输入前半或后补闭合 `$`）与 Backspace 将 `inlineMath` 解包回源码以便继续编辑；
 * - 支持 Ctrl+Z 撤销回原文（通过跳过 `history$` 事务避免死循环）；
 * - 在空段落输入 `$$` 后按空格或回车，或输入单行 `$$...$$` / `\[...\]` 后按回车，自动转为 `math` 块级公式；
 * - 自动跳过代码块与行内代码，复用 `matchMathAt` / `splitMathSegments` 规则避免误伤货币金额（`$100`、`$5-$10`）。
 */

import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { extractStandaloneDisplayMath, matchMathAt, splitMathSegments } from '@lumir/core/lib/math';

const MATH_INPUT_KEY = new PluginKey('lumirMathInput');
const MATH_CONVERT_META = 'lumirMathConvert';

interface TextRun {
  /** 文本在 `parent.textBetween(..., '\uFFFC', '\uFFFC')` 中的起始下标 */
  textStart: number;
  /** 文本在 `parent.textBetween(..., '\uFFFC', '\uFFFC')` 中的结束下标 */
  textEnd: number;
  /** 对应 ProseMirror 文档中的绝对起始位置 */
  docStart: number;
}

/**
 * 精确建立文本块中 `textBetween(0, size, '\uFFFC', '\uFFFC')` 字符下标到真实 ProseMirror 文档位置的映射。
 * 彻底避免非文本行内节点（nodeSize > 1 或不同结构）导致 `blockStart + offset` 错位崩溃。
 */
function buildTextRuns(parent: ProseMirrorNode, blockStart: number): { fullText: string; runs: TextRun[] } {
  const runs: TextRun[] = [];
  let fullText = '';
  let textCursor = 0;

  parent.forEach((child, offset) => {
    if (child.isText && child.text) {
      const len = child.text.length;
      runs.push({
        textStart: textCursor,
        textEnd: textCursor + len,
        docStart: blockStart + offset,
      });
      fullText += child.text;
      textCursor += len;
    } else {
      fullText += '\uFFFC';
      textCursor += 1;
    }
  });

  return { fullText, runs };
}

function mapTextOffsetToDocPos(runs: readonly TextRun[], textOffset: number): number | null {
  for (const run of runs) {
    if (textOffset >= run.textStart && textOffset <= run.textEnd) {
      return run.docStart + (textOffset - run.textStart);
    }
  }
  return null;
}

interface PendingReplacement {
  from: number;
  to: number;
  latex: string;
}

function collectInlineMathReplacements(
  blockStart: number,
  blockNode: ProseMirrorNode,
  out: PendingReplacement[],
): void {
  blockNode.descendants((child, relPos) => {
    if (!child.isText || !child.text) return;
    if (child.marks.some((mark) => mark.type.name === 'code' || mark.type.name === 'link')) {
      return;
    }
    const segs = splitMathSegments(child.text, { skipInlineCode: false });
    if (!segs.some((s) => s.kind !== 'text')) return;
    for (const seg of segs) {
      if (seg.kind === 'inline' && seg.content.trim()) {
        out.push({
          from: blockStart + relPos + seg.start,
          to: blockStart + relPos + seg.end,
          latex: seg.content.trim(),
        });
      }
    }
  });
}

function applyInlineMathReplacements(
  state: EditorState,
  tr: Transaction,
  replacements: PendingReplacement[],
): boolean {
  const inlineMathType = state.schema.nodes.inlineMath;
  if (!inlineMathType || replacements.length === 0) return false;

  // 严格按 from 降序应用，并校验映射后边界合法性，防止多块/重叠事务抛出 RangeError
  replacements.sort((a, b) => b.from - a.from);
  let applied = false;
  let lastFrom = Infinity;

  for (const item of replacements) {
    if (item.to > lastFrom) continue;
    lastFrom = item.from;
    const mappedFrom = tr.mapping.map(item.from);
    const mappedTo = tr.mapping.map(item.to);
    if (mappedFrom < 0 || mappedTo > tr.doc.content.size || mappedFrom >= mappedTo) continue;
    const node = inlineMathType.create({ latex: item.latex });
    tr.replaceWith(mappedFrom, mappedTo, node);
    applied = true;
  }

  return applied;
}

export function createMathInputExtension(onConvertCurrentBlockToMath?: (initialLatex: string) => void) {
  let composing = false;

  return createExtension({
    key: 'lumirMathInput' as const,
    prosemirrorPlugins: [
      new Plugin({
        key: MATH_INPUT_KEY,

        appendTransaction(transactions, _oldState, newState) {
          if (composing) return null;
          if (!transactions.some((tr) => tr.docChanged)) return null;
          if (
            transactions.some(
              (tr) =>
                Boolean(tr.getMeta(MATH_CONVERT_META)) ||
                Boolean(tr.getMeta('history$')) ||
                Boolean(tr.getMeta('composition')) ||
                Boolean(tr.getMeta('lumirSkipAutoRules')),
            )
          ) {
            return null;
          }

          const inlineMathType = newState.schema.nodes.inlineMath;
          if (!inlineMathType) return null;

          const replacements: PendingReplacement[] = [];
          const visitedBlocks = new Set<number>();

          for (const srcTr of transactions) {
            if (!srcTr.docChanged) continue;
            srcTr.mapping.maps.forEach((stepMap) => {
              stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
                const safePos = Math.min(Math.max(0, newEnd), newState.doc.content.size);
                const $pos = newState.doc.resolve(safePos);
                for (let depth = $pos.depth; depth >= 1; depth -= 1) {
                  const node = $pos.node(depth);
                  if (!node.isTextblock) continue;
                  if (node.type.name === 'codeBlock') break;
                  const blockStart = $pos.start(depth);
                  if (visitedBlocks.has(blockStart)) break;
                  visitedBlocks.add(blockStart);
                  collectInlineMathReplacements(blockStart, node, replacements);
                  break;
                }
                void newStart;
              });
            });
          }

          if (replacements.length === 0) return null;
          const tr = newState.tr;
          if (!applyInlineMathReplacements(newState, tr, replacements)) return null;
          tr.setMeta(MATH_CONVERT_META, true);
          return tr;
        },

        props: {
          handleDOMEvents: {
            compositionstart() {
              composing = true;
              return false;
            },
            blur() {
              // 兜底复位：焦点切换或 Android 输入法取消时可能不派发 compositionend
              composing = false;
              return false;
            },
            compositionend(view) {
              composing = false;
              const { state } = view;
              const { $from } = state.selection;
              if ($from.parent.type.name === 'codeBlock') return false;
              const blockStart = $from.start();
              const replacements: PendingReplacement[] = [];
              collectInlineMathReplacements(blockStart, $from.parent, replacements);
              if (replacements.length === 0) return false;
              const tr = state.tr;
              if (applyInlineMathReplacements(state, tr, replacements)) {
                tr.setMeta(MATH_CONVERT_META, true);
                view.dispatch(tr);
              }
              return false;
            },
          },

          handleTextInput(view, from, to, text) {
            if (composing || view.composing) return false;
            const { state } = view;
            const $from = state.doc.resolve(from);
            if ($from.parent.type.name === 'codeBlock') return false;
            if ($from.marks().some((mark) => mark.type.name === 'code')) return false;

            const blockStart = $from.start();
            const { fullText, runs } = buildTextRuns($from.parent, blockStart);

            // 找到光标起止在 fullText 中的精确下标
            const findTextOffsetForDocPos = (docPos: number): number | null => {
              if (docPos === blockStart) return 0;
              for (const run of runs) {
                if (docPos >= run.docStart && docPos <= run.docStart + (run.textEnd - run.textStart)) {
                  return run.textStart + (docPos - run.docStart);
                }
              }
              // 光标紧邻非文本节点末尾时，通过 textBetween 精准回退
              return $from.parent.textBetween(0, Math.max(0, docPos - blockStart), '\uFFFC', '\uFFFC').length;
            };

            const cursorStartOffset = findTextOffsetForDocPos(from);
            const cursorEndOffset = findTextOffsetForDocPos(to);
            if (cursorStartOffset === null || cursorEndOffset === null) return false;

            const beforeText = fullText.slice(0, cursorStartOffset);
            const afterText = fullText.slice(cursorEndOffset);

            // 1) 空段落输入 `$$ ` → 转为块级公式
            if (text === ' ' && from === to) {
              if (beforeText.trim() === '$$' && !afterText.trim() && onConvertCurrentBlockToMath) {
                onConvertCurrentBlockToMath('');
                return true;
              }
            }

            // 2) 行内 `$ ... $` 或 `\( ... \)` 实时转换（支持闭合输入与前方补 `$`）
            if (text !== '$' && text !== ')') return false;

            const inlineMathType = state.schema.nodes.inlineMath;
            if (!inlineMathType) return false;

            if (text === '$') {
              // 正在输入 `$$` 开头时不要误触发
              if (beforeText.endsWith('$')) return false;

              // 2a) 向左匹配：`...$latex` + `$`
              const candidateLeft = beforeText + text;
              for (let startIdx = beforeText.length - 1; startIdx >= 0; startIdx -= 1) {
                if (candidateLeft[startIdx] !== '$') continue;
                if (startIdx > 0 && candidateLeft[startIdx - 1] === '$') continue;
                const hit = matchMathAt(candidateLeft, startIdx);
                if (hit && hit.kind === 'inline' && hit.end === candidateLeft.length) {
                  const replaceFrom = mapTextOffsetToDocPos(runs, startIdx);
                  if (replaceFrom === null || replaceFrom >= to) continue;
                  const node = inlineMathType.create({ latex: hit.content });
                  const tr = state.tr.replaceWith(replaceFrom, to, node);
                  tr.setMeta(MATH_CONVERT_META, true);
                  view.dispatch(tr);
                  return true;
                }
              }

              // 2b) 向右补齐左定界符：`$` + `latex$...`
              if (afterText && !afterText.startsWith('$')) {
                const candidateRight = text + afterText;
                const hit = matchMathAt(candidateRight, 0);
                if (hit && hit.kind === 'inline') {
                  const targetEndTextOffset = cursorEndOffset + (hit.end - 1);
                  const replaceEnd = mapTextOffsetToDocPos(runs, targetEndTextOffset);
                  if (replaceEnd !== null && replaceEnd > from && replaceEnd <= $from.end()) {
                    const node = inlineMathType.create({ latex: hit.content });
                    const tr = state.tr.replaceWith(from, replaceEnd, node);
                    tr.setMeta(MATH_CONVERT_META, true);
                    view.dispatch(tr);
                    return true;
                  }
                }
              }
            } else if (text === ')' && beforeText.endsWith('\\')) {
              const candidateLeft = beforeText + text;
              const openIdx = beforeText.lastIndexOf('\\(');
              if (openIdx !== -1) {
                const hit = matchMathAt(candidateLeft, openIdx);
                if (hit && hit.kind === 'inline' && hit.end === candidateLeft.length) {
                  const replaceFrom = mapTextOffsetToDocPos(runs, openIdx);
                  if (replaceFrom !== null && replaceFrom < to) {
                    const node = inlineMathType.create({ latex: hit.content });
                    const tr = state.tr.replaceWith(replaceFrom, to, node);
                    tr.setMeta(MATH_CONVERT_META, true);
                    view.dispatch(tr);
                    return true;
                  }
                }
              }
            }

            return false;
          },

          handleKeyDown(view, event) {
            // 严格尊重中文/日文/韩文 IME 组合输入，绝不吞掉拼音回车与退格
            if (composing || view.composing || event.isComposing || event.keyCode === 229) {
              return false;
            }
            const { state } = view;
            const { selection } = state;

            // Backspace 在行内公式后方按下时：解包为未闭合的 `$latex` 源码，方便直接修改并重新闭合 `$`
            if (
              event.key === 'Backspace' &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              selection.empty
            ) {
              const $from = selection.$from;
              const nodeBefore = $from.nodeBefore;
              if (nodeBefore && nodeBefore.type.name === 'inlineMath') {
                const latex = typeof nodeBefore.attrs?.latex === 'string' ? nodeBefore.attrs.latex : '';
                if (latex) {
                  event.preventDefault();
                  const fromPos = $from.pos - nodeBefore.nodeSize;
                  const raw = `$${latex}`;
                  const tr = state.tr.insertText(raw, fromPos, $from.pos);
                  tr.setSelection(TextSelection.create(tr.doc, fromPos + raw.length));
                  tr.setMeta(MATH_CONVERT_META, true);
                  view.dispatch(tr);
                  return true;
                }
              }
            }

            if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
              return false;
            }
            if (!onConvertCurrentBlockToMath) return false;
            if (!selection.empty) return false;
            const $from = selection.$from;
            if ($from.parent.type.name === 'codeBlock') return false;

            const fullText = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC').trim();
            if (!fullText) return false;

            if (fullText === '$$' || fullText === '\\[') {
              event.preventDefault();
              onConvertCurrentBlockToMath('');
              return true;
            }

            const standalone = extractStandaloneDisplayMath(fullText);
            if (standalone) {
              event.preventDefault();
              onConvertCurrentBlockToMath(standalone);
              return true;
            }

            return false;
          },
        },
      }),
    ],
  });
}
