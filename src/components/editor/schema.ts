/**
 * 编辑器 schema：BlockNote 默认块 + 自定义块（callout / status / ink / cardEmbed）
 * + 自定义行内节点（cardLink 键盘流双链引用）。
 *
 * 单独成文件的原因：DocEditorSheet 是懒加载入口，schema 一旦被其他模块
 * 引用，也不会把整个编辑器组件拖进首屏 chunk。
 */

import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import type { PartialBlock } from '@blocknote/core';
import { CalloutBlock, InkBlock, StatusBlock } from './blocks';
import { CardEmbedBlock, CardLinkInline } from './CardRefSpecs';
import { InlineMathInline, MathBlock } from './MathSpecs';

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    callout: CalloutBlock(),
    status: StatusBlock(),
    ink: InkBlock(),
    math: MathBlock(),
    cardEmbed: CardEmbedBlock(),
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    cardLink: CardLinkInline,
    inlineMath: InlineMathInline,
  },
});

export type EditorSchema = typeof schema;

/** 当前 schema 下的 PartialBlock；插入 / 初始内容都用这个类型，避免默认 schema 的窄化。 */
export type EditorPartialBlock = PartialBlock<
  EditorSchema['blockSchema'],
  EditorSchema['inlineContentSchema'],
  EditorSchema['styleSchema']
>;
