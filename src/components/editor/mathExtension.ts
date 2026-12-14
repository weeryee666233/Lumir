/**
 * BlockNote 数学公式实时输入扩展：
 * - 在正文中输入 `$...$` 或 `\(...\)` 后，自动转为结构化 `inlineMath` 行内公式节点（支持 Ctrl+Z 撤销回原文）；
 * - 在空段落输入 `$$` 后按空格或回车，或输入单行 `$$...$$` / `\[...\]` 后按回车，自动转为 `math` 块级公式；
 * - 自动跳过代码块与行内代码，并复用 `matchMathAt` 规则避免误伤货币金额（`$100`、`$5-$10`）。
 */

import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { extractStandaloneDisplayMath, matchMathAt } from '@/lib/math';

const MATH_INPUT_KEY = new PluginKey('lumirMathInput');

export function createMathInputExtension(onConvertCurrentBlockToMath?: (initialLatex: string) => void) {
  return createExtension({
    key: 'lumirMathInput' as const,
    prosemirrorPlugins: [
      new Plugin({
        key: MATH_INPUT_KEY,
        props: {
          handleTextInput(view, from, to, text) {
            const { state } = view;
            const $from = state.doc.resolve(from);
            if ($from.parent.type.name === 'codeBlock') return false;
            if ($from.marks().some((mark) => mark.type.name === 'code')) return false;

            // 1) 空段落输入 `$$ ` → 转为块级公式
            if (text === ' ' && from === to) {
              const before = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC');
              const after = $from.parent.textBetween(
                $from.parentOffset,
                $from.parent.content.size,
                '\uFFFC',
                '\uFFFC',
              );
              if (before.trim() === '$$' && !after.trim() && onConvertCurrentBlockToMath) {
                onConvertCurrentBlockToMath('');
                return true;
              }
            }

            // 2) 行内 `$ ... $` 或 `\( ... \)` 自动转为 inlineMath 节点
            if (text !== '$' && text !== ')') return false;

            const inlineMathType = state.schema.nodes.inlineMath;
            if (!inlineMathType) return false;

            const blockStart = $from.start();
            const beforeText = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC', '\uFFFC');
            const candidate = beforeText + text;

            if (text === '$') {
              // 正在输入 `$$` 开头时不要误触发
              if (beforeText.endsWith('$')) return false;
              for (let startIdx = beforeText.length - 1; startIdx >= 0; startIdx -= 1) {
                if (candidate[startIdx] !== '$') continue;
                if (startIdx > 0 && candidate[startIdx - 1] === '$') continue;
                const hit = matchMathAt(candidate, startIdx);
                if (hit && hit.kind === 'inline' && hit.end === candidate.length) {
                  const replaceFrom = blockStart + startIdx;
                  const node = inlineMathType.create({ latex: hit.content });
                  const tr = state.tr.replaceWith(replaceFrom, to, node);
                  view.dispatch(tr);
                  return true;
                }
              }
            } else if (text === ')' && beforeText.endsWith('\\')) {
              const openIdx = beforeText.lastIndexOf('\\(');
              if (openIdx !== -1) {
                const hit = matchMathAt(candidate, openIdx);
                if (hit && hit.kind === 'inline' && hit.end === candidate.length) {
                  const replaceFrom = blockStart + openIdx;
                  const node = inlineMathType.create({ latex: hit.content });
                  const tr = state.tr.replaceWith(replaceFrom, to, node);
                  view.dispatch(tr);
                  return true;
                }
              }
            }

            return false;
          },

          handleKeyDown(view, event) {
            if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
              return false;
            }
            if (!onConvertCurrentBlockToMath) return false;
            const { state } = view;
            const { selection } = state;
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
