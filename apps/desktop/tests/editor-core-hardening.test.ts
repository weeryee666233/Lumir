import { describe, expect, it } from 'vitest';
import {
  clipboardHtmlHasBlocks,
  isBlankParagraphBlock,
  isDividerTriggerLine,
  matchGfmCalloutTrigger,
  matchInlineMarkdownTrigger,
  parseStandalonePasteUrl,
  serializeNormalizedBlocks,
  stripBlockIdsForInsert,
  toBlockNoteInlineContent,
} from '@lumir/core/domain/editorUtils';
import {
  blocksFromMarkdown,
  inlinePlainText,
  markdownFromBlocks,
  parseInlineMarkdown,
} from '@lumir/core/domain/richdoc';
import type { RichBlock } from '@lumir/core/domain/types';

describe('editorUtils — 核心防数据丢失与 Milkdown 规则引擎', () => {
  it('isBlankParagraphBlock 严格保护含 inlineMath / cardLink / link 的段落不被当空段覆盖', () => {
    expect(isBlankParagraphBlock({ type: 'paragraph', content: [] })).toBe(true);
    expect(isBlankParagraphBlock({ type: 'paragraph', content: [{ type: 'text', text: '   ' }] })).toBe(true);
    expect(isBlankParagraphBlock({ type: 'paragraph', content: [{ type: 'inlineMath', props: { latex: 'x^2' } }] })).toBe(false);
    expect(
      isBlankParagraphBlock({
        type: 'paragraph',
        content: [{ type: 'cardLink', props: { cardId: 'card_1', label: 'A' } }],
      }),
    ).toBe(false);
    expect(
      isBlankParagraphBlock({
        type: 'paragraph',
        content: [{ type: 'link', href: 'https://example.com', content: [{ type: 'text', text: 'x' }] }],
      }),
    ).toBe(false);
    expect(isBlankParagraphBlock({ type: 'heading', content: [] })).toBe(false);
  });

  it('serializeNormalizedBlocks 对空 children/styles 规范化一致，避免外部同步误触发 replaceBlocks', () => {
    const a: RichBlock[] = [{ id: 'b1', type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }];
    const b: RichBlock[] = [
      { id: 'b1', type: 'paragraph', content: [{ type: 'text', text: 'hi', styles: {} }], children: [] },
    ];
    expect(serializeNormalizedBlocks(a)).toBe(serializeNormalizedBlocks(b));
  });

  it('parseStandalonePasteUrl 只放行单行合法 URL 并拒绝危险协议与普通文本', () => {
    expect(parseStandalonePasteUrl('https://milkdown.dev/docs')).toBe('https://milkdown.dev/docs');
    expect(parseStandalonePasteUrl('  mailto:hi@example.com  ')).toBe('mailto:hi@example.com');
    expect(parseStandalonePasteUrl('javascript:alert(1)')).toBeNull();
    expect(parseStandalonePasteUrl('https://a.com and more')).toBeNull();
    expect(parseStandalonePasteUrl('普通中文')).toBeNull();
  });

  it('matchInlineMarkdownTrigger 精确触发 bold / italic / strike / code 且不误伤公式与未闭合前缀', () => {
    expect(matchInlineMarkdownTrigger('前缀 **加粗*', '*')).toEqual({
      mark: 'bold',
      start: 3,
      end: 9,
      content: '加粗',
    });
    expect(matchInlineMarkdownTrigger('hello *world', '*')).toEqual({
      mark: 'italic',
      start: 6,
      end: 13,
      content: 'world',
    });
    expect(matchInlineMarkdownTrigger('~~旧方案~', '~')).toEqual({
      mark: 'strike',
      start: 0,
      end: 7,
      content: '旧方案',
    });
    expect(matchInlineMarkdownTrigger('执行 `pnpm test', '`')).toEqual({
      mark: 'code',
      start: 3,
      end: 14,
      content: 'pnpm test',
    });

    // 关键边界：输入 `**bold` 后刚打出第一个 `*` 绝不能提前误转为斜体
    expect(matchInlineMarkdownTrigger('**bold', '*')).toBeNull();
    // 正在输入 `$a*b*$` 行内公式中不误触发斜体
    expect(matchInlineMarkdownTrigger('公式 $a*b', '*')).toBeNull();
    // 反斜杠转义不触发
    expect(matchInlineMarkdownTrigger('\\*not italic', '*')).toBeNull();
    // 首尾空白包裹不触发
    expect(matchInlineMarkdownTrigger('** bad *', '*')).toBeNull();
    // 连续反引号（准备输入代码围栏 ```）不误触发行内代码
    expect(matchInlineMarkdownTrigger('``', '`')).toBeNull();
  });

  it('matchGfmCalloutTrigger 与 isDividerTriggerLine 准确识别块级即时触发语法', () => {
    expect(matchGfmCalloutTrigger('> [!TIP] 最佳实践')).toEqual({
      tone: 'jade',
      icon: 'tip',
      rest: '最佳实践',
    });
    expect(matchGfmCalloutTrigger('> [!WARNING]')).toEqual({
      tone: 'amber',
      icon: 'warning',
      rest: '',
    });
    expect(matchGfmCalloutTrigger('> [!CAUTION] 危险操作')).toEqual({
      tone: 'rose',
      icon: 'danger',
      rest: '危险操作',
    });
    expect(matchGfmCalloutTrigger('> 普通引用')).toBeNull();

    expect(isDividerTriggerLine('---')).toBe(true);
    expect(isDividerTriggerLine('***')).toBe(true);
    expect(isDividerTriggerLine('___')).toBe(true);
    expect(isDividerTriggerLine('--')).toBe(false);
    expect(isDividerTriggerLine('--- text')).toBe(false);
  });

  it('clipboardHtmlHasBlocks / stripBlockIdsForInsert / toBlockNoteInlineContent 行为稳定', () => {
    expect(clipboardHtmlHasBlocks('<meta charset="utf-8"><span>hi</span>')).toBe(false);
    expect(clipboardHtmlHasBlocks('<p>a</p><p>b</p>')).toBe(true);

    const stripped = stripBlockIdsForInsert([
      { id: 'old_1', type: 'paragraph', content: [], children: [{ id: 'old_2', type: 'paragraph', content: [] }] },
    ]);
    expect((stripped[0] as { id?: string }).id).toBeUndefined();
    expect(((stripped[0] as { children?: Array<{ id?: string }> }).children?.[0] ?? {}).id).toBeUndefined();

    const converted = toBlockNoteInlineContent(parseInlineMarkdown('看 [[card:c1]] 与 $x^2$'), (id) =>
      id === 'c1' ? '卡片一' : '',
    );
    expect(converted).toEqual([
      { type: 'text', text: '看 ', styles: {} },
      { type: 'cardLink', props: { cardId: 'c1', label: '卡片一', blockId: '', anchorLabel: '', scope: 'card' } },
      { type: 'text', text: ' 与 ', styles: {} },
      { type: 'inlineMath', props: { latex: 'x^2' } },
    ]);
  });
});

describe('richdoc Markdown 往返一致性加固（对照 Milkdown Remark）', () => {
  it('支持 4 反引号长围栏内嵌 ``` 代码块以及 ~~~ 波浪线围栏，绝不提前截断', () => {
    const md = [
      '````markdown',
      '```ts',
      'const x = 1;',
      '```',
      '````',
      '',
      '~~~python',
      'print("ok")',
      '~~~',
    ].join('\n');

    const blocks = blocksFromMarkdown(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      type: 'codeBlock',
      props: { language: 'markdown' },
      content: '```ts\nconst x = 1;\n```',
    });
    expect(blocks[1]).toMatchObject({
      type: 'codeBlock',
      props: { language: 'python' },
      content: 'print("ok")',
    });

    // 再次序列化再解析必须完全无损
    const reparsed = blocksFromMarkdown(markdownFromBlocks(blocks));
    expect(reparsed[0]?.content).toBe('```ts\nconst x = 1;\n```');
  });

  it('支持多反引号行内代码、<u>下划线</u>、***粗斜体***、嵌套粗斜体与带括号 URL 往返无损', () => {
    const inline = parseInlineMarkdown(
      '代码 ``a ` b``、<u>下划线</u>、***粗斜***、**粗含 *斜* 粗**、[函数](https://en.wikipedia.org/wiki/Function_(mathematics))',
    );
    expect(inlinePlainText(inline)).toBe('代码 a ` b、下划线、粗斜、粗含 斜 粗、函数');

    const codeItem = inline.find((n) => n.styles?.code);
    expect(codeItem?.text).toBe('a ` b');

    const underlineItem = inline.find((n) => n.styles?.underline);
    expect(underlineItem?.text).toBe('下划线');

    const boldItalicItems = inline.filter((n) => n.styles?.bold && n.styles?.italic);
    expect(boldItalicItems.map((n) => n.text)).toEqual(['粗斜', '斜']);

    const linkItem = inline.find((n) => n.type === 'link');
    expect(linkItem?.href).toBe('https://en.wikipedia.org/wiki/Function_(mathematics)');

    // 往返序列化并重新解析
    const exported = markdownFromBlocks([{ type: 'paragraph', content: inline }]);
    expect(exported).toContain('`` a ` b ``');
    expect(exported).toContain('<u>下划线</u>');
    const reparsed = blocksFromMarkdown(exported);
    const reparsedContent = reparsed[0]?.content;
    expect(Array.isArray(reparsedContent)).toBe(true);
    if (Array.isArray(reparsedContent)) {
      expect(reparsedContent.find((n) => n.styles?.code)?.text).toBe('a ` b');
      expect(reparsedContent.find((n) => n.styles?.underline)?.text).toBe('下划线');
    }
  });

  it('支持 [TOC] 往返与多行 GFM Callout 完整合并', () => {
    const md = ['[TOC]', '', '> [!TIP]', '> 第一行提示', '> 第二行提示'].join('\n');
    const blocks = blocksFromMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual(['toc', 'callout']);
    expect(blocks[1]?.props).toMatchObject({ tone: 'jade', icon: 'tip' });
    expect(inlinePlainText(blocks[1]?.content as never)).toBe('第一行提示\n第二行提示');

    const exported = markdownFromBlocks(blocks);
    expect(exported).toContain('[TOC]');
    expect(exported).toContain('> [!TIP]');
  });
});
