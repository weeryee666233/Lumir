/**
 * 编辑器统一粘贴捕获管道（对照 Milkdown `@milkdown/plugin-clipboard`）：
 * 1. 图片文件优先 → 进入串行压缩插入队列；
 * 2. 选中文本时粘贴独立 URL → 自动为选中文本添加超链接（不覆盖原文）；
 * 3. 单行独立内嵌卡 `![[...|card:...]]` → 插入 `cardEmbed` 块；
 * 4. 单行含 `cardLink` 或 `$inlineMath$` → 行内结构化节点插入；
 * 5. 多行纯文本（无真正块级 HTML 或含公式/双链）→ Markdown 解析成块插入；
 * 6. 代码块、公式编辑框、IME 组合态、表格多行粘贴一律放行给原生处理。
 */

import { useEffect, type RefObject } from 'react';
import {
  blocksFromMarkdown,
  hasCardRefSyntax,
  isStandaloneCardEmbedLine,
  parseInlineMarkdown,
} from '@lumir/core/domain/richdoc';
import { extractStandaloneDisplayMath, hasMathSyntax } from '@lumir/core/lib/math';
import { isImageFileLike } from '@lumir/core/lib/image';
import {
  clipboardHtmlHasBlocks,
  editorSelectionIsEmpty,
  parseStandalonePasteUrl,
  stripBlockIdsForInsert,
  toBlockNoteInlineContent,
} from './editorHelpers';
export interface PasteCapableEditor {
  isEditable: boolean;
  domElement?: HTMLDivElement;
  _tiptapEditor?: { state?: { selection?: { empty?: boolean } } };
  createLink(url: string): void;
  insertInlineContent(content: never): void;
  tryParseMarkdownToBlocks(markdown: string): unknown[];
}

export interface UseEditorPasteOptions<TBlock = unknown> {
  rootRef: RefObject<HTMLElement | null>;
  editor: PasteCapableEditor;
  resolveCardLabel: (cardId: string) => string;
  insertImageFiles: (files: File[]) => void;
  insertPastedBlocks: (blocks: TBlock[]) => void;
  onDirty: () => void;
  syncToolbar: () => void;
  syncHistory: () => void;
}

export function useEditorPaste<TBlock = unknown>({
  rootRef,
  editor,
  resolveCardLabel,
  insertImageFiles,
  insertPastedBlocks,
  onDirty,
  syncToolbar,
  syncHistory,
}: UseEditorPasteOptions<TBlock>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData) return;
      if ((event as unknown as { isComposing?: boolean }).isComposing === true) return;
      if (!editor.isEditable) return;
      const dom = editor.domElement;
      const target = event.target;
      if (!dom || !(target instanceof Node) || !dom.contains(target)) return;
      const clipboard = event.clipboardData;

      // 1) 图片文件优先：走串行队列，避免原生失败留空块
      const files = Array.from(clipboard.files ?? []);
      if (files.length > 0) {
        const images = files.filter((file) => isImageFileLike(file));
        if (images.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        insertImageFiles(images);
        return;
      }

      const text = clipboard.getData('text/plain');
      if (!text) return;

      const inTable = target instanceof Element && Boolean(target.closest('[data-content-type="table"]'));
      if (target instanceof Element) {
        if (target.closest('[data-content-type="codeBlock"]')) return;
        if (target.closest('[data-math-block="true"]')) return;
      }

      // 2) Milkdown / Notion 经典体验：选中文本后直接粘贴纯 URL → 自动变为超链接
      if (!/[\r\n]/.test(text) && !editorSelectionIsEmpty(editor)) {
        const pastedUrl = parseStandalonePasteUrl(text);
        if (pastedUrl) {
          try {
            event.preventDefault();
            event.stopPropagation();
            editor.createLink(pastedUrl);
            onDirty();
            syncToolbar();
            syncHistory();
            return;
          } catch {
            // 某些非文本选区不支持 createLink，继续走后续流程
          }
        }
      }

      const containsMath = hasMathSyntax(text);
      const containsCardRef = hasCardRefSyntax(text);
      if (!/[\r\n]/.test(text) && !containsMath && !containsCardRef) return;

      if (inTable && (/[\r\n]/.test(text) || isStandaloneCardEmbedLine(text))) return;

      // 3) 真正的块级 HTML 富文本交给原生（除非含裸公式或双链引用需要转结构化节点）
      if (!containsMath && !containsCardRef && clipboardHtmlHasBlocks(clipboard.getData('text/html'))) {
        return;
      }

      // 4) 单行独立卡片内嵌 `![[...|card:...]]` → 插入 cardEmbed 块
      if (containsCardRef && !/[\r\n]/.test(text) && isStandaloneCardEmbedLine(text)) {
        const embedBlocks = blocksFromMarkdown(text, {
          mergeParagraphs: true,
        }) as unknown as TBlock[];
        if (embedBlocks.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          insertPastedBlocks(embedBlocks);
          return;
        }
      }

      // 5) 单行含卡片引用或行内公式（非独立块级公式）：直接行内插入结构化节点
      if (
        (containsCardRef || containsMath) &&
        !/[\r\n]/.test(text) &&
        !extractStandaloneDisplayMath(text)
      ) {
        const inlineNodes = parseInlineMarkdown(text);
        const hasRichInline = inlineNodes.some(
          (item) => item.type === 'inlineMath' || item.type === 'cardLink',
        );
        if (hasRichInline) {
          const normalizedInline = toBlockNoteInlineContent(inlineNodes, resolveCardLabel);
          if (normalizedInline.length > 0) {
            const lastNode = inlineNodes[inlineNodes.length - 1];
            if (lastNode?.type === 'cardLink') normalizedInline.push(' ');
            event.preventDefault();
            event.stopPropagation();
            editor.insertInlineContent(normalizedInline as never);
            onDirty();
            syncToolbar();
            syncHistory();
            return;
          }
        }
      }

      if (inTable) return;

      // 6) 多行纯文本、含卡片引用或块级公式：解析成块插到当前选区
      let parsed: TBlock[] = [];
      if (containsMath || containsCardRef) {
        parsed = blocksFromMarkdown(text, {
          mergeParagraphs: true,
        }) as unknown as TBlock[];
      } else {
        try {
          parsed = stripBlockIdsForInsert<TBlock>(editor.tryParseMarkdownToBlocks(text));
        } catch {
          parsed = [];
        }
      }
      if (parsed.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      insertPastedBlocks(parsed);
    };

    root.addEventListener('paste', onPaste, true);
    return () => root.removeEventListener('paste', onPaste, true);
  }, [
    editor,
    insertImageFiles,
    insertPastedBlocks,
    onDirty,
    resolveCardLabel,
    rootRef,
    syncHistory,
    syncToolbar,
  ]);
}
