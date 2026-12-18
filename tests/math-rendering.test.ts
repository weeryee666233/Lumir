import { describe, expect, it } from 'vitest';
import {
  extractStandaloneDisplayMath,
  hasMathSyntax,
  renderKatexHtml,
  splitMathSegments,
} from '@/lib/math';
import {
  blockTextWithMath,
  blocksFromMarkdown,
  collectDocTags,
  docHasContent,
  looksLikeMarkdown,
  markdownFromBlocks,
  normalizeRichDoc,
  plainTextFromDoc,
  plainTextWithMathFromDoc,
  removeTagFromDoc,
  upgradeRawMathInBlocks,
} from '@/domain/richdoc';
import type { RichBlock } from '@/domain/types';

describe('math parser and KaTeX renderer', () => {
  it('splits inline and display math delimiters accurately', () => {
    const segs = splitMathSegments('已知 $x_1 + x_2 = \\frac{a}{b}$ 且 \\(\\alpha \\cdot \\beta\\)。');
    expect(segs.filter((s) => s.kind === 'inline').map((s) => s.content)).toEqual([
      'x_1 + x_2 = \\frac{a}{b}',
      '\\alpha \\cdot \\beta',
    ]);
  });

  it('does not misclassify currency amounts or inline code as math', () => {
    const currency = splitMathSegments('预算在 $5 and $10 之间，范围 $5-$10，总价 $100。');
    expect(currency.every((s) => s.kind === 'text')).toBe(true);
    expect(hasMathSyntax('单价 $100，折扣 $5-$10')).toBe(false);

    const code = splitMathSegments('写法是 `$E=mc^2$`，真正公式是 $E=mc^2$');
    expect(code.filter((s) => s.kind === 'inline').map((s) => s.content)).toEqual(['E=mc^2']);
  });

  it('extracts standalone display math across $$, \\[...\\], and \\begin{align}', () => {
    expect(extractStandaloneDisplayMath('$$\\sum_{i=1}^n x_i$$')).toBe('\\sum_{i=1}^n x_i');
    expect(extractStandaloneDisplayMath('\\[E = mc^2\\]')).toBe('E = mc^2');
    expect(extractStandaloneDisplayMath('\\begin{align}a &= b \\\\ c &= d\\end{align}')).toContain(
      '\\begin{align}',
    );
  });

  it('renders valid KaTeX including ML macros and degrades gracefully on syntax errors', () => {
    const ok = renderKatexHtml('\\bm{y} = \\argmax_x \\frac{1}{1+e^{-x}}', true);
    expect(ok.error).toBeUndefined();
    expect(ok.html).toContain('katex-display');

    const bad = renderKatexHtml('\\frac{1}{', false);
    expect(bad.error).toBeTruthy();
    expect(bad.html).toContain('katex');

    const xss = renderKatexHtml('\\href{javascript:alert(1)}{click}', false);
    expect(xss.html).not.toContain('<a ');
    expect(xss.html).not.toContain('href=');
  });
});

describe('richdoc math parsing, round-trip, and legacy upgrade', () => {
  it('parses block and inline math from Markdown without mangling backslashes or underscores', () => {
    const md = [
      '能量公式 $E = m c^2$ 与下标 $x_1 + x_2 = \\frac{a}{b}$。',
      '',
      '$$',
      '\\text{Attention}(Q,K,V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V',
      '$$',
      '',
      '\\[',
      '\\mathcal{L}(\\theta) = -\\sum_i y_i \\log p_i',
      '\\]',
    ].join('\n');

    expect(looksLikeMarkdown(md)).toBe(true);
    const blocks = blocksFromMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'math', 'math']);

    const paraContent = blocks[0].content;
    expect(Array.isArray(paraContent)).toBe(true);
    const inlineMaths = Array.isArray(paraContent)
      ? paraContent.filter((item) => item.type === 'inlineMath')
      : [];
    expect(inlineMaths).toHaveLength(2);
    expect(inlineMaths[1].props?.latex).toBe('x_1 + x_2 = \\frac{a}{b}');

    expect(blocks[1].props?.latex).toContain('\\text{Attention}(Q,K,V)');
    expect(blocks[2].props?.latex).toContain('\\mathcal{L}(\\theta)');

    const doc = normalizeRichDoc({ version: 1, blocks });
    expect(doc).toBeDefined();
    expect(docHasContent(doc)).toBe(true);
    expect(plainTextFromDoc(doc)).toContain('Attention');

    const exported = markdownFromBlocks(doc!.blocks);
    expect(exported).toContain('$x_1 + x_2 = \\frac{a}{b}$');
    expect(exported).toContain('$$\n\\text{Attention}(Q,K,V)');
  });

  it('preserves math content when mutating hashtags in doc', () => {
    const blocks = blocksFromMarkdown('推导 $a \\# b$ 参考 #数学');
    const res = removeTagFromDoc({ version: 1, blocks }, '数学');
    expect(res.changed).toBe(true);
    expect(markdownFromBlocks(res.doc.blocks)).toContain('$a \\# b$');
  });

  it('upgrades legacy raw math paragraphs (including 3-line split $$ blocks) while skipping codeBlock', () => {
    const legacy: RichBlock[] = [
      { type: 'paragraph', content: [{ type: 'text', text: '公式 $a_1 + a_2$' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '$$' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '\\int_0^1 x^2 dx = \\frac{1}{3}' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '$$' }] },
      { type: 'codeBlock', props: { language: 'ts' }, content: 'const x = "$notMath$";' },
    ];

    const upgraded = upgradeRawMathInBlocks(legacy);
    expect(upgraded.map((b) => b.type)).toEqual(['paragraph', 'math', 'codeBlock']);
    expect(Array.isArray(upgraded[0].content) && upgraded[0].content[1]?.type).toBe('inlineMath');
    expect(upgraded[1].props?.latex).toBe('\\int_0^1 x^2 dx = \\frac{1}{3}');
    expect(upgraded[2].content).toBe('const x = "$notMath$";');
  });

  it('does not misparse Chinese currency without spaces, preserves escaped dollars, and preserves snake_case & underscore tags', () => {
    // 1. 无空格中文货币防误伤，同时保留含 \text{中文} 的真正数学公式
    const cnCurrency = splitMathSegments('价格$50起，折合$人民币。');
    expect(cnCurrency.every((s) => s.kind === 'text')).toBe(true);
    const cnRealMath = splitMathSegments('含中文 $\\text{概率}=1$ 与紧贴$f(x)=x^2$。');
    expect(cnRealMath.filter((s) => s.kind === 'inline').map((s) => s.content)).toEqual([
      '\\text{概率}=1',
      'f(x)=x^2',
    ]);

    // 2. 转义 \$ 往返后再次解析不会被误当公式
    const escapedBlocks = blocksFromMarkdown('字面量 \\$a+b\\$ 不是公式');
    const exported = markdownFromBlocks(escapedBlocks);
    const reparsed = blocksFromMarkdown(exported);
    const reparsedContent = reparsed[0]?.content;
    expect(Array.isArray(reparsedContent) && reparsedContent.some((n) => n.type === 'inlineMath')).toBe(false);

    // 3. CommonMark 词内下划线不误转斜体/加粗，保留 snake_case 与 #tag_with_underscore
    const snakeBlocks = blocksFromMarkdown('检索词 lumir_mcp_needle_98765 与 foo__bar__baz #tag_with_underscore');
    const snakeDoc = { version: 1 as const, blocks: snakeBlocks };
    expect(plainTextFromDoc(snakeDoc)).toContain('lumir_mcp_needle_98765');
    expect(plainTextFromDoc(snakeDoc)).toContain('foo__bar__baz');
    expect(Array.from(collectDocTags(snakeDoc))).toContain('tag_with_underscore');

    // 4. blockTextWithMath / plainTextWithMathFromDoc 保留 $...$ 定界符供标题与卡片预览渲染 KaTeX
    const titleDoc = {
      version: 1 as const,
      blocks: blocksFromMarkdown('# 欧拉公式 $e^{i\\pi}+1=0$\n\n推导 $\\int_0^1 x\\,dx = \\frac{1}{2}$'),
    };
    expect(blockTextWithMath(titleDoc.blocks[0]!)).toBe('欧拉公式 $e^{i\\pi}+1=0$');
    expect(plainTextWithMathFromDoc(titleDoc)).toContain('$\\int_0^1 x\\,dx = \\frac{1}{2}$');
  });
});
