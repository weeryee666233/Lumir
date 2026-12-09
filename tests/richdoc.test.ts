import { describe, expect, it } from 'vitest';
import {
  appendTableRowInDoc,
  blockPlainText,
  blocksFromMarkdown,
  docFromMarkdown,
  docFromPlainText,
  docHasContent,
  docStats,
  inlinePlainText,
  listTableBlocks,
  looksLikeMarkdown,
  markdownFromBlocks,
  normalizeRichDoc,
  parseInlineMarkdown,
  plainTextFromBlocks,
  richTextFromMarkdown,
  safeImageSrc,
  safeLinkHref,
  setTableCellInDoc,
  tableBlockFromRows,
  tableBlockRows,
  tableCellText,
  tableContentFromRows,
} from '@/domain/richdoc';
import type { RichBlock, RichDoc } from '@/domain/types';

const SAMPLE = [
  '# 标题',
  '',
  '第一段，带 **粗体** 和 [链接](https://example.com/docs)。',
  '',
  '- 一',
  '- 二',
  '  - 二点一',
  '',
  '1. 第一',
  '2. 第二',
  '',
  '- [x] 已完成',
  '- [ ] 未完成',
  '',
  '> 引用一句',
  '',
  '```ts',
  'const answer = 42;',
  '```',
  '',
  '---',
  '',
  '| 列 A | 列 B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '![示意图](https://example.com/diagram.png)',
].join('\n');

function blocksOf(doc: RichDoc): RichBlock[] {
  return doc.blocks;
}

describe('Markdown → 块结构', () => {
  it('覆盖标题、段落、列表（含嵌套）、待办、引用、代码、分割线、表格、图片', () => {
    const blocks = blocksFromMarkdown(SAMPLE);
    const types = blocks.map((block) => block.type);

    expect(types).toEqual([
      'heading',
      'paragraph',
      'bulletListItem',
      'bulletListItem',
      'numberedListItem',
      'numberedListItem',
      'checkListItem',
      'checkListItem',
      'quote',
      'codeBlock',
      'divider',
      'table',
      'image',
    ]);

    const heading = blocks[0];
    expect(heading.props?.level).toBe(1);
    expect(inlinePlainText(heading.content as never)).toBe('标题');

    // 嵌套：第二条 bullet 下面挂着“二点一”
    const secondBullet = blocks[3];
    expect(secondBullet.children?.map((child) => blockText(child))).toEqual(['二点一']);

    const code = blocks.find((block) => block.type === 'codeBlock');
    expect(code?.props?.language).toBe('ts');
    expect(code?.content).toContain('const answer = 42;');

    const table = blocks.find((block) => block.type === 'table');
    expect(table?.content).toMatchObject({ type: 'tableContent', headerRows: 1 });
    const rows = (table?.content as { rows: Array<{ cells: unknown[] }> }).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].cells).toHaveLength(2);

    const image = blocks.find((block) => block.type === 'image');
    expect(image?.props).toMatchObject({ url: 'https://example.com/diagram.png', caption: '示意图' });
  });

  it('待办的勾选状态落到 props.checked', () => {
    const blocks = docFromMarkdown('- [x] 已完成\n- [ ] 未完成').blocks;
    expect(blocks.map((block) => block.props?.checked)).toEqual([true, false]);
  });

  it('连续行：快记一行一块，导入模式合并成一段', () => {
    expect(docFromMarkdown('第一行\n第二行').blocks.map(blockText)).toEqual(['第一行', '第二行']);
    const merged = blocksFromMarkdown('第一行\n第二行', { mergeParagraphs: true });
    expect(merged).toHaveLength(1);
    expect(blockText(merged[0])).toContain('第一行');
    expect(blockText(merged[0])).toContain('第二行');
  });

  it('空输入回落成一个空段落，而不是空文档', () => {
    const doc = docFromMarkdown('   \n\n');
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0].type).toBe('paragraph');
    expect(docHasContent(doc)).toBe(false);
  });
});

describe('行内 Markdown', () => {
  it('粗体 / 斜体 / 行内代码 / 删除线 / 链接', () => {
    const inline = parseInlineMarkdown('这是 **粗体**、*斜体*、`code`、~~删~~ 和 [链接](https://a.b/c)');
    expect(inlinePlainText(inline)).toBe('这是 粗体、斜体、code、删 和 链接');

    const styles = inline.filter((item) => item.type !== 'link').map((item) => item.styles ?? {});
    expect(styles.some((style) => style.bold)).toBe(true);
    expect(styles.some((style) => style.italic)).toBe(true);
    expect(styles.some((style) => style.code)).toBe(true);
    expect(styles.some((style) => style.strike)).toBe(true);

    const link = inline.find((item) => item.type === 'link');
    expect(link?.href).toBe('https://a.b/c');
    expect(inlinePlainText(link?.content)).toBe('链接');
  });

  it('危险协议不进链接 / 图片，反斜杠可转义标记', () => {
    expect(parseInlineMarkdown('[x](javascript:alert(1))').some((item) => item.type === 'link')).toBe(false);
    expect(safeLinkHref('javascript:alert(1)')).toBeUndefined();
    expect(safeImageSrc('data:text/html;base64,abc')).toBeUndefined();
    expect(safeImageSrc('data:image/png;base64,abc')).toBe('data:image/png;base64,abc');
    expect(inlinePlainText(parseInlineMarkdown(String.raw`\*不是斜体\*`))).toBe('*不是斜体*');
  });

  it('合并相邻同样式文本，避免碎片节点', () => {
    const inline = parseInlineMarkdown('a**bc**d');
    expect(inline).toHaveLength(3);
    expect(inline.map((item) => item.text)).toEqual(['a', 'bc', 'd']);
  });
});

describe('块结构 → 纯文本 / Markdown', () => {
  it('纯文本投影按块换行，表格用竖线，代码保留原文', () => {
    const doc = docFromMarkdown(SAMPLE);
    const text = plainTextFromBlocks(doc.blocks);
    expect(text).toContain('标题');
    expect(text).toContain('第一段，带 粗体 和 链接。');
    expect(text).toContain('二点一');
    expect(text).toContain('列 A | 列 B');
    expect(text).toContain('const answer = 42;');
    expect(text).not.toContain('**');
  });

  it('Markdown 往返仍保留结构关键词', () => {
    const doc = docFromMarkdown(SAMPLE);
    const md = markdownFromBlocks(doc.blocks);
    expect(md).toContain('# 标题');
    expect(md).toContain('- 一');
    expect(md).toContain('  - 二点一');
    expect(md).toContain('1. 第一');
    expect(md).toContain('- [x] 已完成');
    expect(md).toContain('> 引用一句');
    expect(md).toContain('```ts');
    expect(md).toContain('| 列 A | 列 B |');
    expect(md).toContain('![示意图](https://example.com/diagram.png)');
  });

  it('表格单元格里的竖线会被转义', () => {
    const blocks: RichBlock[] = [
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            { cells: [{ type: 'tableCell', content: [{ type: 'text', text: 'a|b' }] }] },
            { cells: [{ type: 'tableCell', content: [{ type: 'text', text: 'c' }] }] },
          ],
        },
      },
    ];
    expect(markdownFromBlocks(blocks)).toContain('a\\|b');
  });
});

describe('统计与大纲', () => {
  it('字数、词数、块数、标题目录', () => {
    const doc = docFromMarkdown('# 标题\n\nKV Cache 与 FP8 量化\n\n## 二级标题\n\n- 一条');
    const stats = docStats(doc);
    expect(stats.chars).toBeGreaterThan(10);
    expect(stats.words).toBeGreaterThan(0);
    expect(stats.blocks).toBe(4);
    expect(stats.outline.map((item) => [item.level, item.text])).toEqual([
      [1, '标题'],
      [2, '二级标题'],
    ]);
    expect(stats.outline.every((item) => item.id === undefined)).toBe(true);
  });

  it('有内容判断：空段落不算，图片 / 表格算', () => {
    const empty: RichDoc = { version: 1, blocks: [{ type: 'paragraph', content: [] }] };
    expect(docHasContent(empty)).toBe(false);
    expect(docHasContent({ version: 1, blocks: [{ type: 'image', props: { url: 'https://x/y.png' } }] })).toBe(true);
    expect(
      docHasContent({
        version: 1,
        blocks: [{ type: 'table', content: { type: 'tableContent', rows: [{ cells: [[{ type: 'text', text: 'x' }]] }] } }],
      }),
    ).toBe(true);
  });
});

describe('快记识别', () => {
  it('明显 Markdown 才转换，普通中文不误伤', () => {
    expect(looksLikeMarkdown('# 标题')).toBe(true);
    expect(looksLikeMarkdown('- 一条待办')).toBe(true);
    expect(looksLikeMarkdown('1. 第一步')).toBe(true);
    expect(looksLikeMarkdown('> 引用')).toBe(true);
    expect(looksLikeMarkdown('**重点**')).toBe(true);
    expect(looksLikeMarkdown('[文档](https://example.com)')).toBe(true);

    expect(looksLikeMarkdown('今天下午三点开会，讨论 Q4 采购。')).toBe(false);
    expect(looksLikeMarkdown('2026-11-16 14:20 记一条')).toBe(false);
    expect(looksLikeMarkdown('-5 度，注意保温')).toBe(false);
  });

  it('richTextFromMarkdown 同时产出 text / md / doc', () => {
    const projection = richTextFromMarkdown('# 标题\n\n- 一条');
    expect(projection.doc.blocks.map((block) => block.type)).toEqual([
      'heading',
      'bulletListItem',
    ]);
    expect(projection.text).toContain('标题');
    expect(projection.text).toContain('一条');
    expect(projection.md).toBe('# 标题\n\n- 一条');
  });
});

describe('文档规范化', () => {
  it('拒绝明显不对的输入，保留合法块 id', () => {
    expect(normalizeRichDoc(null)).toBeUndefined();
    expect(normalizeRichDoc({ version: 2, blocks: [{ type: 'paragraph' }] })).toBeUndefined();
    expect(normalizeRichDoc({ version: 1, blocks: [] })).toBeUndefined();
    expect(normalizeRichDoc({ version: 1, blocks: [{ id: 1, type: '' }] })).toBeUndefined();

    const normalized = normalizeRichDoc({
      version: 1,
      blocks: [
        { id: 'blk_1', type: 'paragraph', content: [{ type: 'text', text: 'hi', styles: { bold: true } }] },
      ],
    });
    expect(normalized?.blocks[0].id).toBe('blk_1');
    expect(normalized?.blocks[0].content).toEqual([{ type: 'text', text: 'hi', styles: { bold: true } }]);
  });

  it('表格的两种单元格形态（对象 / 内联数组）都能收敛', () => {
    const normalized = normalizeRichDoc({
      version: 1,
      blocks: [
        {
          type: 'table',
          content: {
            type: 'tableContent',
            rows: [
              { cells: [[{ type: 'text', text: 'a' }], { type: 'tableCell', content: [{ type: 'text', text: 'b' }] }] },
            ],
          },
        },
      ],
    });
    const rows = (normalized?.blocks[0].content as { rows: Array<{ cells: unknown[] }> }).rows;
    expect(rows[0].cells).toHaveLength(2);
    expect(rows[0].cells[1]).toMatchObject({ type: 'tableCell', content: [{ type: 'text', text: 'b' }] });
  });

  it('纯文本 → 段落块：不做 Markdown 解析', () => {
    const doc = docFromPlainText('第一行\n第二行');
    expect(doc.blocks.map(blockText)).toEqual(['第一行', '第二行']);
    expect(marks(doc)).toEqual([]);
  });
});

describe('callout / status / file 的投影', () => {
  const doc: RichDoc = {
    version: 1,
    blocks: [
      { type: 'callout', props: { tone: 'amber' }, content: [{ type: 'text', text: '核心结论' }] },
      { type: 'status', props: { tone: 'jade' }, content: [{ type: 'text', text: '已验证' }] },
      {
        type: 'file',
        props: { url: 'https://example.com/brief.pdf', name: '方案.pdf', caption: '附件说明' },
      },
    ],
  };

  it('纯文本投影：callout / status 取内联文本，file 取 caption', () => {
    const text = plainTextFromBlocks(doc.blocks);
    expect(text).toContain('核心结论');
    expect(text).toContain('已验证');
    expect(text).toContain('附件说明');
  });

  it('Markdown 投影：callout → 引用、status → 圆点、file → 链接', () => {
    const md = markdownFromBlocks(doc.blocks);
    expect(md).toContain('> 核心结论');
    expect(md).toContain('● 已验证');
    expect(md).toContain('[方案.pdf](https://example.com/brief.pdf)');
  });

  it('没有 caption 的附件用 name 作纯文本', () => {
    expect(blockPlainText({ type: 'file', props: { url: 'https://example.com/a.pdf', name: 'a.pdf' } })).toBe(
      'a.pdf',
    );
  });
});

describe('表格块工具', () => {
  it('tableContentFromRows 生成表头行 + 数据行，缺格补「—」', () => {
    const content = tableContentFromRows(['型号', '显存'], [['H100', '80GB'], ['H200']]);
    expect(content.type).toBe('tableContent');
    expect(content.headerRows).toBe(1);
    expect(content.rows).toHaveLength(3);
    const block: RichBlock = { type: 'table', content };
    expect(tableBlockRows(block)).toEqual([
      ['型号', '显存'],
      ['H100', '80GB'],
      ['H200', '—'],
    ]);
    expect(tableCellText(block, 2, 1)).toBe('—');
    expect(tableCellText(block, 9, 9)).toBe('');
  });

  it('tableBlockFromRows 带上块 id；listTableBlocks 递归收集子块里的表格', () => {
    const nested = tableBlockFromRows(['A', 'B'], [['1', '2']], 'tbl_nested');
    const top = tableBlockFromRows(['C', 'D'], [], 'tbl_top');
    const blocks: RichBlock[] = [
      { type: 'paragraph', content: [{ type: 'text', text: '前' }] },
      { type: 'bulletListItem', content: [{ type: 'text', text: '组' }], children: [nested] },
      top,
    ];
    expect(nested.type).toBe('table');
    expect(tableBlockRows(nested)).toEqual([
      ['A', 'B'],
      ['1', '2'],
    ]);
    expect(listTableBlocks(blocks).map((block) => block.id)).toEqual(['tbl_nested', 'tbl_top']);
    expect(listTableBlocks([{ type: 'paragraph' }])).toEqual([]);
  });

  it('setTableCellInDoc 只改目标格并返回新 doc；找不到表格块时原样返回', () => {
    const table = tableBlockFromRows(['型号', '显存'], [['H100', '80GB']], 'tbl_1');
    const doc: RichDoc = {
      version: 1,
      blocks: [
        { id: 'blk_heading', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '参数' }] },
        table,
      ],
    };
    const next = setTableCellInDoc(doc, 'tbl_1', 1, 1, '141GB');
    expect(next).not.toBe(doc);
    expect(tableCellText(next.blocks[1], 1, 1)).toBe('141GB');
    expect(tableCellText(next.blocks[1], 1, 0)).toBe('H100');
    expect(tableCellText(doc.blocks[1], 1, 1)).toBe('80GB'); // 不改入参

    expect(setTableCellInDoc(doc, 'tbl_missing', 0, 0, 'x')).toBe(doc);
    expect(setTableCellInDoc(doc, 'blk_heading', 0, 0, 'x')).toBe(doc); // 不是表格块
  });

  it('appendTableRowInDoc 按现有表头列数追加一行（缺格补「—」，缺省行「新增项」+「—」）', () => {
    const table = tableBlockFromRows(['A', 'B', 'C'], [['1', '2', '3']], 'tbl_1');
    const doc: RichDoc = { version: 1, blocks: [table] };
    const next = appendTableRowInDoc(doc, 'tbl_1', ['x']);
    expect(tableBlockRows(next.blocks[0])).toEqual([
      ['A', 'B', 'C'],
      ['1', '2', '3'],
      ['x', '—', '—'],
    ]);
    const blank = appendTableRowInDoc(doc, 'tbl_1');
    expect(tableBlockRows(blank.blocks[0])).toEqual([
      ['A', 'B', 'C'],
      ['1', '2', '3'],
      ['新增项', '—', '—'],
    ]);
    expect(appendTableRowInDoc(doc, 'tbl_missing', ['x'])).toBe(doc);
  });
});

function blockText(block: RichBlock): string {
  if (typeof block.content === 'string') return block.content;
  if (Array.isArray(block.content)) return inlinePlainText(block.content);
  return '';
}

function marks(doc: RichDoc): string[] {
  return blocksOf(doc)
    .filter((block) => block.type !== 'paragraph')
    .map((block) => block.type);
}