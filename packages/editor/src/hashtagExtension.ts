/**
 * 正文行内 `#标签` 纯视图层装饰器（零数据结构改动）：
 * - 文档中仍以自然纯文本 `#标签` 存储，不新增 schema 节点，光标可自由进出编辑；
 * - 自动跳过代码块、行内代码与链接；
 * - 编辑态支持 `Ctrl/⌘ + 点击` 直接按该标签筛选卡片流。
 */

import { createExtension } from '@blocknote/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { findHashtagMatches } from '@lumir/core/domain/selectors';
import { modShortcut } from '@lumir/core/lib/platform';

const HASHTAG_DECORATION_KEY = new PluginKey<DecorationSet>('lumirHashtagDecoration');

function buildHashtagDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  const clickHint = `${modShortcut('点击')}按此标签筛选`;

  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') return false;
    if (!node.isText || !node.text) return;
    if (node.marks.some((mark) => mark.type.name === 'code' || mark.type.name === 'link')) {
      return;
    }

    const matches = findHashtagMatches(node.text);
    for (const match of matches) {
      const from = pos + match.start;
      const to = pos + match.end;
      decorations.push(
        Decoration.inline(from, to, {
          class: 'lumir-inline-tag',
          'data-inline-tag': match.tag,
          title: `#${match.tag} · ${clickHint}`,
        }),
      );
      decorations.push(
        Decoration.inline(from, from + 1, {
          class: 'lumir-inline-tag-hash',
        }),
      );
    }
  });

  return DecorationSet.create(doc, decorations);
}

export function createHashtagHighlightExtension(onTagClick?: (tag: string) => void) {
  return createExtension({
    key: 'lumirHashtagHighlight' as const,
    prosemirrorPlugins: [
      new Plugin<DecorationSet>({
        key: HASHTAG_DECORATION_KEY,
        state: {
          init(_config, state) {
            return buildHashtagDecorations(state.doc);
          },
          apply(tr, prev) {
            if (!tr.docChanged) return prev;
            return buildHashtagDecorations(tr.doc);
          },
        },
        props: {
          decorations(state) {
            return this.getState(state) as never;
          },
          handleClick(_view, _pos, event) {
            if (!(event.metaKey || event.ctrlKey)) return false;
            const target = event.target;
            if (!(target instanceof Element)) return false;
            const host = target.closest<HTMLElement>('[data-inline-tag]');
            const tag = host?.getAttribute('data-inline-tag');
            if (!tag) return false;
            event.preventDefault();
            event.stopPropagation();
            onTagClick?.(tag);
            return true;
          },
        },
      }),
    ],
  });
}
