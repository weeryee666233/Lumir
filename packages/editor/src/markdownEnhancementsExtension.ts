/**
 * 对照 Milkdown（inputrules + keymap + trailing）构建的 ProseMirror 底层写作体验增强扩展：
 *
 * 1. **行内 Markdown 即时格式化（Milkdown markRule）**：
 *    - 输入 `**粗体**`、`*斜体*`、`~~删除线~~`、`` `代码` `` 闭合定界符时即时转为富文本样式；
 *    - 自动清除 `storedMarks`，打完格式化文本继续输入不会粘连粗体/代码样式；
 *    - 严格跳过代码块、行内代码、数学公式输入中以及 IME 组合态（`view.composing`）。
 * 2. **块级 GFM Callout 与分割线即时转换**：
 *    - 输入 `> [!NOTE] ` / `> [!TIP] ` / `> [!WARNING] ` / `> [!CAUTION] ` 自动转为对应 `callout` 高亮块；
 *    - 独立行输入 `---` / `***` / `___` 按回车转为分割线块并在下方落新段。
 * 3. **Milkdown 风格键盘流（Keymap & Exit-Block）**：
 *    - `codeBlock` 内按 `Tab` 插入 2 空格、`Shift+Tab` 反向取消缩进、`Mod+Enter` 优雅跳出到下方新段落；
 *    - 空的 `callout` / `status` / `quote` 按 `Backspace` 或块尾空按 `Enter` 自然退回普通 `paragraph`，彻底消除困在块内的痛点。
 */

import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { MarkType, Node as ProseMirrorNode } from '@tiptap/pm/model';
import {
  isDividerTriggerLine,
  matchGfmCalloutTrigger,
  matchInlineMarkdownTrigger,
  type GfmCalloutMatch,
} from '@lumir/core/domain/editorUtils';

const MARKDOWN_ENHANCEMENTS_KEY = new PluginKey('lumirMarkdownEnhancements');

export interface MarkdownEnhancementsCallbacks {
  onConvertToCallout?: (match: GfmCalloutMatch) => void;
  onInsertDividerFromCurrent?: () => void;
  onExitBlockToNewParagraph?: () => void;
  onResetEmptyBlockToParagraph?: () => void;
}

interface TextRun {
  textStart: number;
  textEnd: number;
  docStart: number;
}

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

function resolveMarkType(schema: ProseMirrorNode['type']['schema'], kind: 'bold' | 'italic' | 'strike' | 'code'): MarkType | undefined {
  const marks = schema.marks;
  if (kind === 'bold') return marks.bold ?? marks.strong;
  if (kind === 'italic') return marks.italic ?? marks.em;
  if (kind === 'strike') return marks.strike;
  return marks.code;
}

export function createMarkdownEnhancementsExtension(
  getCallbacks: () => MarkdownEnhancementsCallbacks,
) {
  return createExtension({
    key: 'lumirMarkdownEnhancements' as const,
    prosemirrorPlugins: [
      new Plugin({
        key: MARKDOWN_ENHANCEMENTS_KEY,
        props: {
          handleTextInput(view, from, to, text) {
            if (view.composing) return false;
            const { state } = view;
            const $from = state.doc.resolve(from);
            const parentType = $from.parent.type.name;
            if (parentType === 'codeBlock') return false;
            if ($from.marks().some((m) => m.type.name === 'code' || m.type.name === 'link')) {
              return false;
            }

            const blockStart = $from.start();
            const { fullText, runs } = buildTextRuns($from.parent, blockStart);
            const cursorOffset = $from.parent.textBetween(
              0,
              Math.max(0, from - blockStart),
              '\uFFFC',
              '\uFFFC',
            ).length;
            const beforeText = fullText.slice(0, cursorOffset);
            const afterText = fullText.slice(
              $from.parent.textBetween(0, Math.max(0, to - blockStart), '\uFFFC', '\uFFFC').length,
            );

            // 1) GFM Callout 即时转换：`> [!NOTE] `（空格触发）
            if (text === ' ' && from === to && !afterText.trim() && (parentType === 'paragraph' || parentType === 'quote')) {
              const calloutInput = parentType === 'quote' ? `> ${beforeText}` : beforeText;
              const calloutHit = matchGfmCalloutTrigger(calloutInput);
              if (calloutHit) {
                const cb = getCallbacks().onConvertToCallout;
                if (cb) {
                  cb(calloutHit);
                  return true;
                }
              }
            }

            // 2) 行内 Markdown 即时格式化：`**bold**` / `*italic*` / `~~strike~~` / `` `code` ``
            if (text === '*' || text === '~' || text === '`') {
              const hit = matchInlineMarkdownTrigger(beforeText, text);
              if (hit) {
                const markType = resolveMarkType(state.schema, hit.mark);
                if (!markType) return false;
                const replaceFrom = mapTextOffsetToDocPos(runs, hit.start);
                if (replaceFrom === null || replaceFrom >= to) return false;

                const markedText = state.schema.text(hit.content, [markType.create()]);
                const tr = state.tr.replaceWith(replaceFrom, to, markedText);
                const nextPos = replaceFrom + hit.content.length;
                tr.setSelection(TextSelection.create(tr.doc, nextPos));
                // 关键体验（对齐 Milkdown / Typora）：闭合格式化后自动清除当前 mark，后续输入不粘连样式
                tr.removeStoredMark(markType);
                view.dispatch(tr);
                return true;
              }
            }

            return false;
          },

          handleKeyDown(view, event) {
            // 绝不干扰中文/日文/韩文 IME 组合态
            if (view.composing || event.isComposing || event.keyCode === 229) return false;

            const { state } = view;
            const { selection } = state;
            const $from = selection.$from;
            const parentType = $from.parent.type.name;

            // 1) 代码块内的 Milkdown 键盘流：Tab 缩进 / Shift+Tab 取消缩进 / Mod+Enter 优雅跳出
            if (parentType === 'codeBlock') {
              if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
                if (!event.shiftKey) {
                  view.dispatch(state.tr.insertText('  ', selection.from, selection.to));
                  return true;
                }
                // Shift+Tab：取消当前行首最多 2 个空格或 1 个制表符
                const blockStart = $from.start();
                const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n');
                const lastNewline = textBefore.lastIndexOf('\n');
                const lineStartDoc = blockStart + lastNewline + 1;
                const linePrefix = state.doc.textBetween(
                  lineStartDoc,
                  Math.min(lineStartDoc + 2, $from.end()),
                  '',
                );
                let removeLen = 0;
                if (linePrefix.startsWith('\t')) removeLen = 1;
                else if (linePrefix.startsWith('  ')) removeLen = 2;
                else if (linePrefix.startsWith(' ')) removeLen = 1;
                if (removeLen > 0) {
                  view.dispatch(state.tr.delete(lineStartDoc, lineStartDoc + removeLen));
                }
                return true;
              }

              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.shiftKey) {
                const cb = getCallbacks().onExitBlockToNewParagraph;
                if (cb) {
                  event.preventDefault();
                  cb();
                  return true;
                }
              }
              return false;
            }

            // 2) 空的 callout / status / quote 块首按 Backspace 或空块按 Enter：平滑退回普通段落
            if (
              selection.empty &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              (parentType === 'callout' || parentType === 'status' || parentType === 'quote')
            ) {
              const isBlockEmpty = $from.parent.content.size === 0;
              if (
                (event.key === 'Backspace' && $from.parentOffset === 0 && isBlockEmpty) ||
                (event.key === 'Enter' && isBlockEmpty)
              ) {
                const cb = getCallbacks().onResetEmptyBlockToParagraph;
                if (cb) {
                  event.preventDefault();
                  cb();
                  return true;
                }
              }
            }

            // 3) 独立行输入 `---` / `***` / `___` 或 `> [!NOTE]` 后按 Enter 即时转换
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              selection.empty &&
              (parentType === 'paragraph' || parentType === 'quote')
            ) {
              const fullText = $from.parent.textBetween(0, $from.parent.content.size, '\uFFFC', '\uFFFC').trim();
              if (!fullText) return false;

              if (parentType === 'paragraph' && isDividerTriggerLine(fullText)) {
                const cb = getCallbacks().onInsertDividerFromCurrent;
                if (cb) {
                  event.preventDefault();
                  cb();
                  return true;
                }
              }

              const calloutInput = parentType === 'quote' ? `> ${fullText}` : fullText;
              const calloutHit = matchGfmCalloutTrigger(calloutInput);
              if (calloutHit) {
                const cb = getCallbacks().onConvertToCallout;
                if (cb) {
                  event.preventDefault();
                  cb(calloutHit);
                  return true;
                }
              }
            }

            return false;
          },
        },
      }),
    ],
  });
}
