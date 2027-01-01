/**
 * 编辑器外部文档回流同步 Hook（单一权威源，避免双重 Effect 冲突与光标乱跳）：
 * - 仅在 `incomingDoc` 引用变化、且本地无未保存手打内容、且规范化序列化确实不同于当前文档时回流；
 * - 同步期间置位 `isApplyingExternalSyncRef`，屏蔽 `handleChange` 二次标脏与循环写库；
 * - 尽力恢复同步前的光标所在块，不让用户编辑位置跳回文末。
 */

import { useEffect, type MutableRefObject } from 'react';
import type { Block } from '@blocknote/core';
import { blockTextWithMath } from '@lumir/core/domain/richdoc';
import type { NoteCard, RichBlock } from '@lumir/core/domain/types';
import { serializeNormalizedBlocks } from './editorHelpers';
export interface ExternalSyncCapableEditor {
  document: unknown[];
  isFocused(): boolean;
  getTextCursorPosition(): { block?: { id?: string } };
  replaceBlocks(blocksToRemove: never, blocksToInsert: never): unknown;
  getBlock(id: string): unknown;
  setTextCursorPosition(targetBlock: string, placement: 'start' | 'end'): void;
}

export interface UseEditorExternalSyncOptions<TEditor extends ExternalSyncCapableEditor = ExternalSyncCapableEditor> {
  editor: TEditor;
  incomingDoc: NoteCard['payload']['doc'] | undefined;
  dirtyRef: MutableRefObject<boolean>;
  lastSavedBlocksRef: MutableRefObject<string | null>;
  lastSyncedCardDocRef: MutableRefObject<NoteCard['payload']['doc'] | undefined>;
  isApplyingExternalSyncRef: MutableRefObject<boolean>;
  getBlocks: () => RichBlock[];
  onSynced: (nextTitle: string | null) => void;
}

export function useEditorExternalSync<TEditor extends ExternalSyncCapableEditor = ExternalSyncCapableEditor>({
  editor,
  incomingDoc,
  dirtyRef,
  lastSavedBlocksRef,
  lastSyncedCardDocRef,
  isApplyingExternalSyncRef,
  getBlocks,
  onSynced,
}: UseEditorExternalSyncOptions<TEditor>): void {
  useEffect(() => {
    if (!incomingDoc) return;
    if (incomingDoc === lastSyncedCardDocRef.current) return;
    if (dirtyRef.current) return;
    const incoming = incomingDoc.blocks;
    if (!incoming || incoming.length === 0) return;

    const incomingSerialized = serializeNormalizedBlocks(incoming);
    if (
      lastSavedBlocksRef.current === incomingSerialized ||
      serializeNormalizedBlocks(getBlocks()) === incomingSerialized
    ) {
      lastSyncedCardDocRef.current = incomingDoc;
      lastSavedBlocksRef.current = incomingSerialized;
      return;
    }

    let prevCursorBlockId: string | null = null;
    const wasFocused = editor.isFocused();
    try {
      prevCursorBlockId = editor.getTextCursorPosition().block?.id ?? null;
    } catch {
      prevCursorBlockId = null;
    }

    isApplyingExternalSyncRef.current = true;
    try {
      editor.replaceBlocks(editor.document as never, incoming as never);
      lastSyncedCardDocRef.current = incomingDoc;
      lastSavedBlocksRef.current = serializeNormalizedBlocks(getBlocks());
      const first = editor.document[0] as Block | undefined;
      const nextTitle =
        first && first.type === 'heading' ? blockTextWithMath(first as unknown as RichBlock) : null;
      onSynced(nextTitle);
      if (wasFocused && prevCursorBlockId) {
        try {
          if (editor.getBlock(prevCursorBlockId)) {
            editor.setTextCursorPosition(prevCursorBlockId, 'end');
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      // 忽略罕见同步异常，不打断编辑
    } finally {
      isApplyingExternalSyncRef.current = false;
    }
  }, [
    dirtyRef,
    editor,
    getBlocks,
    incomingDoc,
    isApplyingExternalSyncRef,
    lastSavedBlocksRef,
    lastSyncedCardDocRef,
    onSynced,
  ]);
}
