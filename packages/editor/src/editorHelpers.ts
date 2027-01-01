/**
 * BlockNote 编辑器 DOM / 选区辅助模块：
 * - 纯逻辑全部委托给 `@lumir/core/domain/editorUtils`（双端单一事实来源）；
 * - 本文件只包含与浏览器 DOM / BlockNote 实例相关的轻量操作。
 */

import type { Block } from '@blocknote/core';
import {
  TRAILING_GUARD_BLOCK_TYPES,
  clipboardHtmlHasBlocks,
  createEmptyTableBlockContent,
  escapeCssAttrValue,
  isBlankParagraphBlock,
  parseStandalonePasteUrl,
  serializeNormalizedBlocks,
  stripBlockIdsForInsert,
  toBlockNoteInlineContent,
} from '@lumir/core/domain/editorUtils';

export {
  TRAILING_GUARD_BLOCK_TYPES,
  clipboardHtmlHasBlocks,
  escapeCssAttrValue,
  isBlankParagraphBlock,
  parseStandalonePasteUrl,
  serializeNormalizedBlocks,
  stripBlockIdsForInsert,
  toBlockNoteInlineContent,
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function blurActiveElement(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
}

/** 3 × 3 表格块（headerRows: 1）——插入面板与更多菜单共用。 */
export function tableBlock<TBlock = Record<string, unknown>>(rows = 3, columns = 3): TBlock {
  return {
    type: 'table',
    content: createEmptyTableBlockContent(rows, columns),
  } as unknown as TBlock;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`读取「${file.name}」失败`));
    reader.readAsDataURL(file);
  });
}

/**
 * 从事件目标找图片块 id：
 * - 命中 `<img>`、图片块容器（含 padding）都算；
 * - 拖拽把手的 pointerdown 不弹菜单；
 * - 列表 / 表格里嵌套时取最近的 `[data-id]`。
 */
export function imageBlockIdFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  if (target.closest('.bn-resize-handle')) return null;
  const content = target.closest('[data-content-type="image"]');
  if (!content) return null;
  const host = content.closest('[data-id]');
  const id = host?.getAttribute('data-id');
  return id && id.trim() ? id : null;
}

/**
 * BlockNote 只在创建节点时把 previewWidth 写进 wrapper 的 inline width；
 * 运行中 updateBlock 之后需要自己同步一次，否则「小图/大图」点了没反应。
 */
export function applyPreviewWidthToDom(
  editor: { domElement?: HTMLDivElement },
  blockId: string,
  width: number,
): void {
  const root = editor.domElement;
  if (!root) return;
  const hosts = root.querySelectorAll<HTMLElement>('[data-id]');
  for (const host of hosts) {
    if (host.getAttribute('data-id') !== blockId) continue;
    const wrapper = host.querySelector<HTMLElement>('.bn-visual-media-wrapper');
    const image = host.querySelector<HTMLImageElement>('img.bn-visual-media');
    if (wrapper) {
      wrapper.style.width = `${width}px`;
      wrapper.style.maxWidth = '100%';
    }
    if (image) {
      image.width = width;
      image.style.maxWidth = '100%';
    }
    return;
  }
}

/** 找到图片块实际渲染的媒体节点（wrapper 或 img），拖拽手柄定位 / 量宽用。 */
export function findImageMedia(root: HTMLElement | undefined, blockId: string): HTMLElement | null {
  if (!root) return null;
  for (const host of root.querySelectorAll<HTMLElement>('[data-id]')) {
    if (host.getAttribute('data-id') !== blockId) continue;
    return (
      host.querySelector<HTMLElement>('.bn-visual-media-wrapper') ??
      host.querySelector<HTMLElement>('img.bn-visual-media')
    );
  }
  return null;
}

/** 当前编辑器是否有非空文本选区（粘贴多行块之前要先删掉选中内容）。 */
export function editorSelectionIsEmpty(editor: {
  _tiptapEditor?: { state?: { selection?: { empty?: boolean } } };
}): boolean {
  try {
    return editor._tiptapEditor?.state?.selection?.empty !== false;
  } catch {
    return true;
  }
}

/**
 * BlockNote 的浮动菜单关闭后节点仍留在 DOM（只是隐藏）。
 * 判断"真的有一层菜单开着"必须看可见性，否则 Esc 永远被吞掉。
 */
export function hasVisibleBlockNoteFloatingUI(): boolean {
  const selectors = [
    '.bn-suggestion-menu',
    '.bn-formatting-toolbar',
    '.bn-link-toolbar',
    '.bn-panel',
    '.bn-drag-handle-menu',
    '.bn-table-handle-menu',
    '.mantine-Menu-dropdown',
    '.mantine-Popover-dropdown',
  ];
  for (const selector of selectors) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        continue;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
  }
  return false;
}

/** 可撤销 / 可重做：`_tiptapEditor.can()` 在极少数初始化窗口会抛错，失败就保持可用。 */
export function historyAvailability(editor: {
  _tiptapEditor?: { can: () => unknown };
}): { undo: boolean; redo: boolean } {
  try {
    const can = editor._tiptapEditor?.can() as
      | { undo?: () => boolean; redo?: () => boolean }
      | undefined;
    return { undo: can?.undo?.() ?? true, redo: can?.redo?.() ?? true };
  } catch {
    return { undo: true, redo: true };
  }
}

/**
 * 对照 Milkdown `@milkdown/plugin-trailing`：
 * 点击正文下方空白纸面或需要跳出文末结构块（代码块 / 表格 / 公式 / 图片 / 内嵌卡）时，
 * 自动在文末落一个空白段落并聚焦，彻底解决“被结构块困在文末无法继续打字”的痛点。
 */
export function ensureTrailingParagraphAndFocus(editor: {
  document: unknown[];
  insertBlocks: (blocks: never[], referenceBlock: never, placement: 'after') => Array<{ id: string }>;
  setTextCursorPosition: (targetBlock: string, placement: 'start' | 'end') => void;
  focus: () => void;
}): boolean {
  try {
    const docs = editor.document as Block[];
    const last = docs[docs.length - 1];
    if (!last) return false;
    if (TRAILING_GUARD_BLOCK_TYPES.has(last.type) || last.type === 'heading') {
      const inserted = editor.insertBlocks([{ type: 'paragraph' } as never], last.id as never, 'after');
      if (inserted[0]) {
        editor.setTextCursorPosition(inserted[0].id, 'start');
        editor.focus();
        return true;
      }
    }
    editor.setTextCursorPosition(last.id, 'end');
    editor.focus();
    return false;
  } catch {
    return false;
  }
}
