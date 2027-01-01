import type {
  CardRefScope,
  RichBlock,
  RichDoc,
  RichInline,
  RichTableContent,
  RichTextStyles,
  SectionColor,
} from '../types';
import {
  extractStandaloneDisplayMath,
  hasMathSyntax,
  matchDisplayEnvStart,
  matchMathAt,
} from '../../lib/math';
import {
  LIST_TYPES,
  asString,
  blockTextWithMath,
  blocksFromPlainText,
  countBlocks,
  isRecord,
  paragraphBlock,
  plainTextFromDoc,
  safeImageSrc,
  safeLinkHref,
  tableBlockFromRows,
} from './normalize';

export function docFromPlainText(text: string): RichDoc {
  return { version: 1, blocks: blocksFromPlainText(text) };
}

// ---------------------------------------------------------------------------
// Markdown 解析（轻量版：标题 / 列表 / 待办 / 引用 / 代码 / 表格 / 分割线 / 图片 / 行内样式）
// ---------------------------------------------------------------------------

export interface MarkdownParseOptions {
  /** 连续非空行是否合并成一段（导入 Markdown 为 true；快记保持一行一段） */
  mergeParagraphs?: boolean;
}

function appendInline(out: RichInline[], item: RichInline): void {
  if (item.type === 'text' && typeof item.text === 'string') {
    if (!item.text) return;
    const last = out[out.length - 1];
    if (last && last.type !== 'link' && typeof last.text === 'string' && sameStyles(last.styles, item.styles)) {
      last.text += item.text;
      return;
    }
  }
  out.push(item);
}

function sameStyles(a: RichTextStyles | undefined, b: RichTextStyles | undefined): boolean {
  const left = a ?? {};
  const right = b ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if ((left as Record<string, unknown>)[key] !== (right as Record<string, unknown>)[key]) return false;
  }
  return true;
}

function pushStyled(out: RichInline[], text: string, styles: RichTextStyles): void {
  if (!text) return;
  appendInline(out, { type: 'text', text, ...(Object.keys(styles).length > 0 ? { styles } : {}) });
}

const CARD_LINK_INLINE_RE =
  /\[\[(?:[^[\]]*?\|)?card:[A-Za-z0-9_-]+(?:#[A-Za-z0-9_-]+)?(?:~(section|block))?\]\]/;

const CARD_EMBED_LINE_RE =
  /^\s*!\[\[(?:(.*?)\|)?card:([A-Za-z0-9_-]+)(?:#([A-Za-z0-9_-]+))?(?:~(section|block))?\]\]\s*$/;

/** 判断文本中是否包含 Lumir 双链卡片 / 局部区块引用语法（`[[...|card:...]]`、`[[card:...]]` 或 `![[...|card:...]]`）。 */
export function hasCardRefSyntax(text: string): boolean {
  if (!text || !text.includes('card:')) return false;
  return CARD_LINK_INLINE_RE.test(text);
}

/** 判断单行文本是否为独立的卡片/局部区块内嵌语法 `![[...|card:...]]`。 */
export function isStandaloneCardEmbedLine(text: string): boolean {
  if (!text || !text.includes('card:')) return false;
  return CARD_EMBED_LINE_RE.test(text);
}

function findBalancedLinkClose(source: string, openParenIdx: number): number {
  let depth = 0;
  for (let i = openParenIdx + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '\\' && i + 1 < source.length) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

function findMatchingBackticks(source: string, openIdx: number, tickCount: number): number {
  let i = openIdx + tickCount;
  while (i < source.length) {
    if (source[i] === '`') {
      let run = 1;
      while (i + run < source.length && source[i + run] === '`') run += 1;
      if (run === tickCount) return i;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function parseInlineMarkdownInner(
  source: string,
  inherited: RichTextStyles,
  depth: number,
): RichInline[] {
  const out: RichInline[] = [];
  let buffer = '';
  let index = 0;

  const flush = () => {
    if (buffer) {
      pushStyled(out, buffer, inherited);
      buffer = '';
    }
  };

  const pushNested = (innerText: string, extraStyle: RichTextStyles) => {
    const nextStyles: RichTextStyles = { ...inherited, ...extraStyle };
    if (depth >= 4) {
      pushStyled(out, innerText, nextStyles);
      return;
    }
    for (const child of parseInlineMarkdownInner(innerText, nextStyles, depth + 1)) {
      appendInline(out, child);
    }
  };

  while (index < source.length) {
    const char = source[index];

    // 行内代码（CommonMark 多反引号支持：``a ` b``）
    if (char === '`') {
      let tickCount = 1;
      while (index + tickCount < source.length && source[index + tickCount] === '`') {
        tickCount += 1;
      }
      const end = findMatchingBackticks(source, index, tickCount);
      if (end > index + tickCount) {
        flush();
        let codeText = source.slice(index + tickCount, end);
        // CommonMark 规则：多反引号或首尾均为空格且非纯空白时，各剥除一个对称空格
        if (
          codeText.length >= 2 &&
          codeText.startsWith(' ') &&
          codeText.endsWith(' ') &&
          codeText.trim().length > 0
        ) {
          codeText = codeText.slice(1, -1);
        }
        pushStyled(out, codeText, { ...inherited, code: true });
        index = end + tickCount;
        continue;
      }
      buffer += '`'.repeat(tickCount);
      index += tickCount;
      continue;
    }

    // 行内数学公式：`$...$`、`\( ... \)`、`$$...$$`、`\[...\]`（必须在反斜杠转义和 `*`/`_` 斜体之前处理）
    if (char === '$' || (char === '\\' && (source[index + 1] === '(' || source[index + 1] === '['))) {
      const mathHit = matchMathAt(source, index);
      if (mathHit) {
        flush();
        out.push({
          type: 'inlineMath',
          props: { latex: mathHit.content },
        });
        index = mathHit.end;
        continue;
      }
    }

    if (char === '\\' && index + 1 < source.length) {
      const nextChar = source[index + 1];
      // 只把 Markdown 标点当作转义，避免误吞未包裹公式中的 LaTeX 反斜杠命令
      if (/[\\`*_{}[\]()#+\-.!|$~<>]/.test(nextChar)) {
        buffer += nextChar;
        index += 2;
        continue;
      }
    }

    // 下划线往返支持：`<u>文本</u>`
    if (char === '<' && source.slice(index, index + 3).toLowerCase() === '<u>') {
      const lowerRest = source.slice(index + 3).toLowerCase();
      const closeRel = lowerRest.indexOf('</u>');
      if (closeRel > 0) {
        flush();
        pushNested(source.slice(index + 3, index + 3 + closeRel), { underline: true });
        index = index + 3 + closeRel + 4;
        continue;
      }
    }

    // 粗斜体：`***text***` / `___text___`
    if (source.startsWith('***', index) || source.startsWith('___', index)) {
      const marker = source.slice(index, index + 3);
      const isUnderscore = marker === '___';
      const prevIsWord = isUnderscore && index > 0 && /[A-Za-z0-9_]/.test(source[index - 1]!);
      if (!prevIsWord) {
        let end = source.indexOf(marker, index + 3);
        while (
          isUnderscore &&
          end > index + 3 &&
          end + 3 < source.length &&
          /[A-Za-z0-9_]/.test(source[end + 3]!)
        ) {
          end = source.indexOf(marker, end + 3);
        }
        if (end > index + 3) {
          flush();
          pushNested(source.slice(index + 3, end), { bold: true, italic: true });
          index = end + 3;
          continue;
        }
      }
    }

    if (source.startsWith('**', index) || source.startsWith('__', index)) {
      const marker = source.slice(index, index + 2);
      const isUnderscore = marker === '__';
      const prevIsWord = isUnderscore && index > 0 && /[A-Za-z0-9_]/.test(source[index - 1]!);
      if (!prevIsWord) {
        let end = source.indexOf(marker, index + 2);
        while (
          isUnderscore &&
          end > index + 2 &&
          end + 2 < source.length &&
          /[A-Za-z0-9_]/.test(source[end + 2]!)
        ) {
          end = source.indexOf(marker, end + 2);
        }
        if (end > index + 2) {
          flush();
          pushNested(source.slice(index + 2, end), { bold: true });
          index = end + 2;
          continue;
        }
      }
    }

    if (source.startsWith('~~', index)) {
      const end = source.indexOf('~~', index + 2);
      if (end > index + 2) {
        flush();
        pushNested(source.slice(index + 2, end), { strike: true });
        index = end + 2;
        continue;
      }
    }

    // P1-4：双链卡片引用 `[[标题|card:id]]`、局部锚点引用 `[[标题#区块|card:id#blockId]]` 及简写 `[[card:id]]`
    if (source.startsWith('[[', index)) {
      const close = source.indexOf(']]', index + 2);
      if (close > index + 2) {
        const inner = source.slice(index + 2, close);
        const match = inner.match(
          /^(?:(.*?)\|)?card:([A-Za-z0-9_-]+)(?:#([A-Za-z0-9_-]+))?(?:~(section|block))?$/,
        );
        if (match) {
          flush();
          const rawLabel = (match[1] ?? '').trim();
          const cardId = match[2].trim();
          const blockId = (match[3] ?? '').trim();
          const scope = (match[4] as CardRefScope | undefined) ?? (blockId ? 'section' : undefined);
          let label = rawLabel;
          let anchorLabel = '';
          if (blockId && rawLabel.includes('#')) {
            const hashIdx = rawLabel.lastIndexOf('#');
            label = rawLabel.slice(0, hashIdx).trim();
            anchorLabel = rawLabel.slice(hashIdx + 1).trim();
          }
          out.push({
            type: 'cardLink',
            props: {
              cardId,
              label,
              ...(blockId ? { blockId } : {}),
              ...(anchorLabel ? { anchorLabel } : {}),
              ...(scope ? { scope } : {}),
            },
          });
          index = close + 2;
          continue;
        }
      }
    }

    if (char === '[') {
      const close = source.indexOf(']', index + 1);
      if (close > index && source[close + 1] === '(') {
        const end = findBalancedLinkClose(source, close + 1);
        if (end > close + 1) {
          const label = source.slice(index + 1, close);
          const href = safeLinkHref(source.slice(close + 2, end));
          if (href) {
            flush();
            out.push({
              type: 'link',
              href,
              content: parseInlineMarkdownInner(label, inherited, depth + 1),
            });
            index = end + 1;
            continue;
          }
        }
      }
    }

    if (char === '*' || char === '_') {
      const isUnderscore = char === '_';
      // 遵循 CommonMark：词内下划线（如 snake_case / #tag_with_underscore）不当作斜体
      const prevIsWord = isUnderscore && index > 0 && /[A-Za-z0-9_]/.test(source[index - 1]!);
      if (!prevIsWord) {
        let end = source.indexOf(char, index + 1);
        while (
          isUnderscore &&
          end > index + 1 &&
          end + 1 < source.length &&
          /[A-Za-z0-9_]/.test(source[end + 1]!)
        ) {
          end = source.indexOf(char, end + 1);
        }
        if (end > index + 1 && source[end + 1] !== char) {
          flush();
          pushNested(source.slice(index + 1, end), { italic: true });
          index = end + 1;
          continue;
        }
      }
    }

    buffer += char;
    index += 1;
  }

  flush();
  return out;
}

/**
 * 行内 Markdown：`**粗**`、`*斜*`、`***粗斜***`、`~~删~~`、`<u>下划线</u>`、`` `代码` ``（含多反引号）、`[文字](链接)`、公式与双链引用。
 */
export function parseInlineMarkdown(source: string): RichInline[] {
  return parseInlineMarkdownInner(source, {}, 0);
}

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split('|').map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function markdownImageLine(line: string): { alt: string; url: string } | null {
  const match = line.match(/^\s*!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/);
  if (!match) return null;
  const url = safeImageSrc(match[2]);
  if (!url) return null;
  return { alt: match[1] ?? '', url };
}

/**
 * Markdown → 块结构。
 * 不是完整 CommonMark：目标是"用户手写 / 粘贴的笔记能变成真正的块"，
 * 覆盖标题、列表（含嵌套）、待办、引用、代码、表格、分割线、图片与常用行内样式。
 */
export function blocksFromMarkdown(markdown: string, options: MarkdownParseOptions = {}): RichBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: RichBlock[] = [];
  const sectionStack: RichBlock[] = [];
  const listStack: Array<{ level: number; type: string; block: RichBlock }> = [];
  let paragraphBuffer: string[] = [];

  const pushToCurrentContainer = (block: RichBlock) => {
    const activeSection = sectionStack[sectionStack.length - 1];
    if (activeSection) {
      activeSection.children = [...(activeSection.children ?? []), block];
    } else {
      blocks.push(block);
    }
  };

  const flushParagraph = () => {
    if (paragraphBuffer.length === 0) return;
    const text = paragraphBuffer.join(options.mergeParagraphs ? ' ' : '\n');
    paragraphBuffer = [];
    const content = parseInlineMarkdown(text);
    if (content.length > 0) pushToCurrentContainer({ type: 'paragraph', content });
  };

  const resetList = () => {
    listStack.length = 0;
  };

  const appendListBlock = (block: RichBlock, rawLevel: number) => {
    flushParagraph();
    const level = Math.max(0, Math.min(rawLevel, listStack.length));
    if (level > 0) {
      const parent = listStack[level - 1];
      parent.block.children = [...(parent.block.children ?? []), block];
    } else {
      pushToCurrentContainer(block);
    }
    listStack.length = level + 1;
    listStack[level] = { level, type: block.type, block };
  };

  const appendStandalone = (block: RichBlock) => {
    flushParagraph();
    resetList();
    pushToCurrentContainer(block);
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    // 代码围栏（CommonMark 完整匹配：支持 ``` / ```` / ~~~，闭合围栏必须同字符且长度 >= 开启围栏）
    const fence = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([\w#+.-]*)\s*$/);
    if (fence) {
      flushParagraph();
      resetList();
      const fenceChars = fence[1];
      const fenceChar = fenceChars[0];
      const fenceLen = fenceChars.length;
      const closeFenceRe = new RegExp(`^\\s{0,3}${fenceChar === '~' ? '~' : '`'}{${fenceLen},}\\s*$`);
      const language = (fence[2] || 'text').slice(0, 40);
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !closeFenceRe.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      appendStandalone({
        type: 'codeBlock',
        props: { language },
        content: codeLines.join('\n'),
      });
      continue;
    }

    // 块级数学公式：单行 `$$...$$` / `\[...\]` / `\begin{...}...\end{...}`
    const standaloneMath = extractStandaloneDisplayMath(line);
    if (standaloneMath) {
      appendStandalone({
        type: 'math',
        props: { latex: standaloneMath },
      });
      continue;
    }

    // 多行 `$$ ... $$` 块级公式
    const openDoubleDollar = line.match(/^\s*\$\$\s*(.*)$/);
    if (openDoubleDollar) {
      flushParagraph();
      resetList();
      const bodyLines: string[] = [];
      const firstRest = openDoubleDollar[1];
      if (firstRest) bodyLines.push(firstRest);
      let closed = false;
      let scan = index + 1;
      while (scan < lines.length) {
        const current = lines[scan];
        const closeMatch = current.match(/^(.*?)\$\$\s*$/);
        if (closeMatch) {
          if (closeMatch[1].trim()) bodyLines.push(closeMatch[1]);
          closed = true;
          break;
        }
        bodyLines.push(current);
        scan += 1;
      }
      if (closed) {
        const latex = bodyLines.join('\n').trim();
        if (latex) {
          appendStandalone({ type: 'math', props: { latex } });
        }
        index = scan;
        continue;
      }
    }

    // 多行 `\[ ... \]` 块级公式
    const openBracketMath = line.match(/^\s*\\\[\s*(.*)$/);
    if (openBracketMath) {
      flushParagraph();
      resetList();
      const bodyLines: string[] = [];
      if (openBracketMath[1]) bodyLines.push(openBracketMath[1]);
      let closed = false;
      let scan = index + 1;
      while (scan < lines.length) {
        const current = lines[scan];
        const closeMatch = current.match(/^(.*?)\\\]\s*$/);
        if (closeMatch) {
          if (closeMatch[1].trim()) bodyLines.push(closeMatch[1]);
          closed = true;
          break;
        }
        bodyLines.push(current);
        scan += 1;
      }
      if (closed) {
        const latex = bodyLines.join('\n').trim();
        if (latex) {
          appendStandalone({ type: 'math', props: { latex } });
        }
        index = scan;
        continue;
      }
    }

    // 多行 `\begin{align|equation|...} ... \end{...}` 块级公式
    const envName = matchDisplayEnvStart(line);
    if (envName) {
      const endNeedle = `\\end{${envName}}`;
      const envLines: string[] = [line.trimEnd()];
      let closed = line.includes(endNeedle);
      let scan = index;
      while (!closed && scan + 1 < lines.length) {
        scan += 1;
        envLines.push(lines[scan].trimEnd());
        if (lines[scan].includes(endNeedle)) {
          closed = true;
          break;
        }
      }
      if (closed) {
        appendStandalone({
          type: 'math',
          props: { latex: envLines.join('\n').trim() },
        });
        index = scan;
        continue;
      }
    }

    if (line.trim() === '') {
      flushParagraph();
      resetList();
      continue;
    }

    // 兼容旧版 section 注释：仅忽略注释行，标题行自然按原生 Markdown heading 解析
    if (/^\s*<!--\s*\/?lumir:section(?:\s+[^>]*)?\s*-->\s*$/.test(line)) {
      flushParagraph();
      resetList();
      continue;
    }

    // 目录块往返支持：`[TOC]`
    if (/^\s*\[TOC\]\s*$/i.test(line)) {
      appendStandalone({ type: 'toc' });
      continue;
    }

    // 分割线
    if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      appendStandalone({ type: 'divider' });
      continue;
    }

    // 标题
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      appendStandalone({
        type: 'heading',
        props: { level: heading[1].length },
        content: parseInlineMarkdown(heading[2]),
      });
      continue;
    }

    // GFM 表格：当前行 + 下一行是分隔行
    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      flushParagraph();
      resetList();
      const header = splitTableRow(line);
      const rows: RichTableContent['rows'] = [
        { cells: header.map((cell) => ({ type: 'tableCell', content: parseInlineMarkdown(cell) })) },
      ];
      index += 2;
      while (index < lines.length && lines[index].includes('|') && lines[index].trim() !== '') {
        rows.push({
          cells: splitTableRow(lines[index]).map((cell) => ({
            type: 'tableCell',
            content: parseInlineMarkdown(cell),
          })),
        });
        index += 1;
      }
      index -= 1;
      pushToCurrentContainer({
        type: 'table',
        content: { type: 'tableContent', headerRows: 1, rows },
      });
      continue;
    }

    // P1-4：卡片全文/局部内嵌独占一行 `![[标题|card:id]]` 或 `![[标题#区块|card:id#blockId]]`
    const embedMatch = line.match(CARD_EMBED_LINE_RE);
    if (embedMatch) {
      const rawLabel = (embedMatch[1] ?? '').trim();
      const cardId = embedMatch[2].trim();
      const blockId = (embedMatch[3] ?? '').trim();
      const scope = (embedMatch[4] as CardRefScope | undefined) ?? (blockId ? 'section' : undefined);
      let label = rawLabel;
      let anchorLabel = '';
      if (blockId && rawLabel.includes('#')) {
        const hashIdx = rawLabel.lastIndexOf('#');
        label = rawLabel.slice(0, hashIdx).trim();
        anchorLabel = rawLabel.slice(hashIdx + 1).trim();
      }
      appendStandalone({
        type: 'cardEmbed',
        props: {
          cardId,
          label,
          collapsed: false,
          ...(blockId ? { blockId } : {}),
          ...(anchorLabel ? { anchorLabel } : {}),
          ...(scope ? { scope } : {}),
        },
      });
      continue;
    }

    // 图片独占一行
    const image = markdownImageLine(line);
    if (image) {
      appendStandalone({
        type: 'image',
        props: { url: image.url, name: image.alt, caption: image.alt },
      });
      continue;
    }

    // 引用
    const quote = line.match(/^\s{0,3}>\s?(.*)$/);
    if (quote) {
      const gfmCallout = quote[1].match(/^\[!(NOTE|INFO|TIP|SUCCESS|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
      if (gfmCallout) {
        const kind = gfmCallout[1].toUpperCase();
        const tone =
          kind === 'TIP' || kind === 'SUCCESS'
            ? 'jade'
            : kind === 'WARNING'
              ? 'amber'
              : kind === 'CAUTION'
                ? 'rose'
                : 'accent';
        const icon =
          kind === 'TIP'
            ? 'tip'
            : kind === 'SUCCESS'
              ? 'check'
              : kind === 'WARNING'
                ? 'warning'
                : kind === 'CAUTION'
                  ? 'danger'
                  : kind === 'IMPORTANT'
                    ? 'important'
                    : 'info';
        const bodyLines: string[] = [];
        if ((gfmCallout[2] ?? '').trim()) bodyLines.push(gfmCallout[2].trim());
        // 支持标准 GFM/Obsidian 多行写法：`> [!NOTE]\n> 第一行\n> 第二行`
        while (index + 1 < lines.length) {
          const nextQuote = lines[index + 1].match(/^\s{0,3}>\s?(.*)$/);
          if (!nextQuote || /^\[!/.test(nextQuote[1])) break;
          if (nextQuote[1].trim()) bodyLines.push(nextQuote[1]);
          index += 1;
        }
        appendStandalone({
          type: 'callout',
          props: { tone, icon },
          content: parseInlineMarkdown(bodyLines.join('\n')),
        });
      } else {
        appendStandalone({ type: 'quote', content: parseInlineMarkdown(quote[1]) });
      }
      continue;
    }

    // 待办
    const todo = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (todo) {
      appendListBlock(
        {
          type: 'checkListItem',
          props: { checked: todo[2].toLowerCase() === 'x' },
          content: parseInlineMarkdown(todo[3]),
        },
        Math.floor(todo[1].length / 2),
      );
      continue;
    }

    // 无序列表
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      appendListBlock(
        { type: 'bulletListItem', content: parseInlineMarkdown(bullet[2]) },
        Math.floor(bullet[1].length / 2),
      );
      continue;
    }

    // 有序列表
    const numbered = line.match(/^(\s*)\d+[.)]\s+(.*)$/);
    if (numbered) {
      appendListBlock(
        { type: 'numberedListItem', content: parseInlineMarkdown(numbered[2]) },
        Math.floor(numbered[1].length / 2),
      );
      continue;
    }

    resetList();
    if (options.mergeParagraphs) {
      paragraphBuffer.push(line.trim());
    } else {
      // 快记：一行就是一块，保留"随手记多条"的原有手感
      appendStandalone({ type: 'paragraph', content: parseInlineMarkdown(line.trim()) });
    }
  }

  flushParagraph();
  return blocks.length > 0 ? blocks : [paragraphBlock()];
}

export function docFromMarkdown(markdown: string, options?: MarkdownParseOptions): RichDoc {
  return { version: 1, blocks: blocksFromMarkdown(markdown, options) };
}

/** 分隔文本识别：Tab / 竖线 / 列数一致的逗号行。只认明确的表格形状，不误伤普通中文。 */
export function detectDelimitedTable(
  text: string,
): { columns: string[]; rows: string[][] } | null {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) return null;

  const splitPipe = (line: string): string[] => {
    let body = line;
    if (body.startsWith('|')) body = body.slice(1);
    if (body.endsWith('|')) body = body.slice(0, -1);
    return body.split('|').map((cell) => cell.trim().replace(/\\\|/g, '|'));
  };

  let split: ((line: string) => string[]) | null = null;
  if (lines.every((line) => line.includes('|'))) {
    split = splitPipe;
  } else if (lines.every((line) => line.includes('\t'))) {
    split = (line) => line.split('\t').map((cell) => cell.trim());
  } else {
    // 逗号分列必须「每行列数一致 + 不是句子结尾」才认，避免把普通中文误判成表格
    const counts = new Set(lines.map((line) => line.split(/[,，]/).length));
    const sameWidth = counts.size === 1 && [...counts][0] >= 2 && [...counts][0] <= 6;
    const punctuated = lines.some((line) => /[。！？；：]$/.test(line));
    if (sameWidth && !punctuated) split = (line) => line.split(/[,，]/).map((cell) => cell.trim());
  }
  if (!split) return null;

  const all = lines
    .filter((line) => !/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(line))
    .map(split);
  const dataRows = all.filter((row) => row.some((cell) => cell.length > 0));
  if (dataRows.length < 2) return null;

  const width = Math.min(6, Math.max(1, dataRows[0].length));
  if (width < 2) return null;
  const columns = Array.from({ length: width }, (_, index) => dataRows[0][index] ?? '');
  const rows = dataRows.slice(1).map((row) =>
    Array.from({ length: width }, (_, index) => row[index] ?? '—'),
  );
  return { columns, rows };
}

/**
 * 智能识别（插入面板的「智能识别」）：粘贴的文本先看是不是分隔表格，
 * 不是就按 Markdown 解析成块。全部本地完成，不上传。
 */
export function smartBlocksFromText(text: string): RichBlock[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const table = detectDelimitedTable(trimmed);
  if (table) return [tableBlockFromRows(table.columns, table.rows)];
  return blocksFromMarkdown(trimmed, { mergeParagraphs: true });
}

/** 快记时判断"这段文本值得按 Markdown 解析"：宁可少转，不要误伤普通中文。 */
export function looksLikeMarkdown(text: string): boolean {
  if (!text.trim()) return false;
  if (/^\s{0,3}(#{1,6})\s+\S/m.test(text)) return true;
  if (/^\s{0,3}```/m.test(text)) return true;
  if (/^\s{0,3}([-*+])\s+\[[ xX]\]\s+/m.test(text)) return true;
  if (/^\s{0,3}([-*+])\s+\S/m.test(text)) return true;
  if (/^\s{0,3}\d+[.)]\s+\S/m.test(text)) return true;
  if (/^\s{0,3}>\s?\S/m.test(text)) return true;
  if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/m.test(text)) return true;
  if (/^\s*\|.+\|\s*$/m.test(text) && text.includes('---')) return true;
  if (/(\*\*|__)[^\s*][^*]*(\*\*|__)/.test(text)) return true;
  if (/`[^`\n]+`/.test(text)) return true;
  if (/\[[^\]\n]+\]\((https?:|mailto:|\/|#)[^)\s]+\)/i.test(text)) return true;
  if (hasMathSyntax(text)) return true;
  if (hasCardRefSyntax(text)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 块结构 → Markdown
// ---------------------------------------------------------------------------

function inlineToMarkdown(content: RichInline[] | RichTableContent | string | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((item) => {
      if (item.type === 'inlineMath') {
        const latex = asString(item.props?.latex).trim();
        return latex ? '$' + latex + '$' : '';
      }
      if (item.type === 'cardLink') {
        const cardId = asString(item.props?.cardId).trim();
        const label = asString(item.props?.label).trim() || cardId;
        const blockId = asString(item.props?.blockId).trim();
        const anchorLabel = asString(item.props?.anchorLabel).trim();
        const scope = asString(item.props?.scope).trim();
        if (!cardId) return '';
        if (blockId) {
          const displayLabel = anchorLabel ? `${label}#${anchorLabel}` : label;
          const scopeSuffix = scope === 'block' ? '~block' : '';
          return `[[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`;
        }
        return `[[${label}|card:${cardId}]]`;
      }
      if (item.type === 'link') {
        return `[${inlineToMarkdown(item.content)}](${item.href ?? ''})`;
      }
      let text = typeof item.text === 'string' ? item.text : inlineToMarkdown(item.content);
      if (!text) return '';
      const styles = item.styles ?? {};
      // 若普通文本节点内含会被二次解析误判为公式的 `$` 对，导出时转义为 `\$` 保持幂等往返
      if (!styles.code && text.includes('$') && hasMathSyntax(text)) {
        text = text.replace(/\$/g, '\\$');
      }
      if (styles.code) {
        let maxTicks = 0;
        for (const m of text.matchAll(/`+/g)) {
          if (m[0].length > maxTicks) maxTicks = m[0].length;
        }
        const fence = '`'.repeat(maxTicks + 1);
        const needsSpace =
          maxTicks > 0 || text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' '));
        text = needsSpace ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
      }
      if (styles.bold) text = `**${text}**`;
      if (styles.italic) text = `*${text}*`;
      if (styles.strike) text = `~~${text}~~`;
      if (styles.underline) text = `<u>${text}</u>`;
      return text;
    })
    .join('');
}

export function blockProp(block: RichBlock, key: string): unknown {
  return isRecord(block.props) ? block.props[key] : undefined;
}

function blockToMarkdown(block: RichBlock, indent: string): string {
  const content = inlineToMarkdown(block.content);
  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
      return `${indent}${'#'.repeat(level)} ${content}`.trimEnd();
    }
    case 'bulletListItem':
    case 'toggleListItem':
      return `${indent}- ${content}`.trimEnd();
    case 'numberedListItem':
      return `${indent}1. ${content}`.trimEnd();
    case 'checkListItem': {
      const checked = blockProp(block, 'checked') === true;
      return `${indent}- [${checked ? 'x' : ' '}] ${content}`.trimEnd();
    }
    case 'quote':
      return `${indent}> ${content}`.trimEnd();
    case 'callout': {
      const icon = typeof blockProp(block, 'icon') === 'string' ? (blockProp(block, 'icon') as string) : '';
      if (!icon) return `${indent}> ${content}`.trimEnd();
      const gfmKind =
        icon === 'tip'
          ? 'TIP'
          : icon === 'check'
            ? 'SUCCESS'
            : icon === 'warning'
              ? 'WARNING'
              : icon === 'danger'
                ? 'CAUTION'
                : icon === 'important'
                  ? 'IMPORTANT'
                  : 'NOTE';
      return `${indent}> [!${gfmKind}]\n${indent}> ${content}`.trimEnd();
    }
    case 'toc':
      return `${indent}[TOC]`;
    case 'status':
      return `${indent}● ${content}`.trimEnd();
    case 'codeBlock': {
      const language = typeof blockProp(block, 'language') === 'string' ? (blockProp(block, 'language') as string) : '';
      const code = typeof block.content === 'string' ? block.content : content;
      // 若代码内容自身包含三个及以上反引号，使用更长的围栏保证往返解析无损
      let maxTicks = 2;
      for (const m of code.matchAll(/`+/g)) {
        if (m[0].length > maxTicks) maxTicks = m[0].length;
      }
      const fence = '`'.repeat(maxTicks + 1);
      return `${indent}${fence}${language}\n${code}\n${indent}${fence}`;
    }
    case 'divider':
      return `${indent}---`;
    case 'pageBreak':
      return `${indent}---`;
    case 'image': {
      const url = safeImageSrc(typeof blockProp(block, 'url') === 'string' ? (blockProp(block, 'url') as string) : '');
      if (!url) return '';
      const caption = typeof blockProp(block, 'caption') === 'string' ? (blockProp(block, 'caption') as string) : '';
      return `${indent}![${caption}](${url})`;
    }
    case 'cardEmbed': {
      const cardId = typeof blockProp(block, 'cardId') === 'string' ? (blockProp(block, 'cardId') as string).trim() : '';
      const label = typeof blockProp(block, 'label') === 'string' ? (blockProp(block, 'label') as string).trim() : '';
      const blockId = typeof blockProp(block, 'blockId') === 'string' ? (blockProp(block, 'blockId') as string).trim() : '';
      const anchorLabel = typeof blockProp(block, 'anchorLabel') === 'string' ? (blockProp(block, 'anchorLabel') as string).trim() : '';
      const scope = typeof blockProp(block, 'scope') === 'string' ? (blockProp(block, 'scope') as string).trim() : '';
      if (!cardId) return '';
      if (blockId) {
        const displayLabel = anchorLabel ? `${label || cardId}#${anchorLabel}` : (label || cardId);
        const scopeSuffix = scope === 'block' ? '~block' : '';
        return `${indent}![[${displayLabel}|card:${cardId}#${blockId}${scopeSuffix}]]`;
      }
      return `${indent}![[${label || cardId}|card:${cardId}]]`;
    }
    case 'math': {
      const latex = typeof blockProp(block, 'latex') === 'string' ? (blockProp(block, 'latex') as string).trim() : '';
      if (!latex) return '';
      return `${indent}$$\n${latex}\n${indent}$$`;
    }
    case 'ink': {
      const caption = typeof blockProp(block, 'caption') === 'string' ? (blockProp(block, 'caption') as string).trim() : '';
      return `${indent}> [手写笔记${caption ? ` · ${caption}` : ''}]`;
    }
    case 'file':
    case 'audio':
    case 'video': {
      const url = safeLinkHref(typeof blockProp(block, 'url') === 'string' ? (blockProp(block, 'url') as string) : '');
      const name = typeof blockProp(block, 'name') === 'string' ? (blockProp(block, 'name') as string) : '';
      if (!url) return name ? `${indent}${name}` : '';
      return `${indent}[${name || '附件'}](${url})`;
    }
    case 'table': {
      if (!block.content || Array.isArray(block.content) || typeof block.content === 'string') return '';
      const rows = block.content.rows;
      if (rows.length === 0) return '';
      const cellText = (cell: RichTableContent['rows'][number]['cells'][number]): string =>
        (Array.isArray(cell) ? inlineToMarkdown(cell) : inlineToMarkdown(cell.content)).replace(/\|/g, '\\|');
      const header = rows[0].cells.map(cellText);
      const lines = [
        `${indent}| ${header.join(' | ')} |`,
        `${indent}| ${header.map(() => '---').join(' | ')} |`,
      ];
      for (const row of rows.slice(1)) {
        lines.push(`${indent}| ${row.cells.map(cellText).join(' | ')} |`);
      }
      return lines.join('\n');
    }
    default:
      return `${indent}${content}`.trimEnd();
  }
}

function blocksToMarkdownLines(blocks: readonly RichBlock[], indent: string, sectionDepth = 0): string[] {
  const lines: string[] = [];
  let numberedIndex = 1;
  for (const block of blocks) {
    if (block.type === 'section') {
      numberedIndex = 1;
      const titleText = inlineToMarkdown(block.content).trim() || '未命名区块';
      const headingHashes = '#'.repeat(Math.min(6, 2 + sectionDepth));
      lines.push(`${indent}${headingHashes} ${titleText}`);
      if (block.children && block.children.length > 0) {
        lines.push(...blocksToMarkdownLines(block.children, indent, sectionDepth + 1));
      }
      continue;
    }
    let line = blockToMarkdown(block, indent);
    if (block.type === 'numberedListItem') {
      line = line.replace(/^(\s*)1\. /, `$1${numberedIndex}. `);
      numberedIndex += 1;
    } else {
      numberedIndex = 1;
    }
    if (line) lines.push(line);
    if (block.children && block.children.length > 0) {
      const childIndent = LIST_TYPES.has(block.type) ? `${indent}  ` : indent;
      lines.push(...blocksToMarkdownLines(block.children, childIndent, sectionDepth));
    }
  }
  return lines;
}

/**
 * 块结构 → Markdown。
 * 只用于"没有编辑器实例"的场景（复制卡片、导出、旧数据补 md）；
 * 编辑器打开时会用 BlockNote 自己的序列化，语义更完整。
 */
export function markdownFromBlocks(blocks: readonly RichBlock[]): string {
  const lines = blocksToMarkdownLines(blocks, '');
  // 相邻的列表行用单换行，其余块之间空一行
  let result = '';
  for (const line of lines) {
    if (!result) {
      result = line;
      continue;
    }
    const previousList = /^\s*(?:[-*+]|\d+\.)\s/.test(result.slice(result.lastIndexOf('\n') + 1));
    const currentList = /^\s*(?:[-*+]|\d+\.)\s/.test(line);
    result += previousList && currentList ? '\n' : '\n\n';
    result += line;
  }
  return result.trim();
}

export function markdownFromDoc(doc: RichDoc | undefined): string {
  return doc ? markdownFromBlocks(doc.blocks) : '';
}

// ---------------------------------------------------------------------------
// 统计与大纲
// ---------------------------------------------------------------------------

export interface DocOutlineItem {
  /** 编辑器块 id；没有 id 的旧数据不可跳转 */
  id?: string;
  level: number;
  text: string;
  /** 'section' = 卡片内 Section 容器块；缺省 / 'heading' = 普通标题块 */
  kind?: 'heading' | 'section';
  color?: SectionColor;
}

export interface DocStats {
  /** 非空白字符数（中文按字计） */
  chars: number;
  /** 中文按字 + 拉丁按词 */
  words: number;
  blocks: number;
  /** 预计阅读分钟数（按中文 400 字/分钟、英文 220 词/分钟估算，至少 1 分钟） */
  readingMinutes: number;
  outline: DocOutlineItem[];
}

const docStatsCache = new WeakMap<RichDoc, DocStats>();

export interface WordCountStats {
  /** 非空白字符数 */
  chars: number;
  /** 中日韩字符数 */
  cjkChars: number;
  /** 综合词字数（CJK 按字 + 拉丁按词） */
  words: number;
  /** 预计阅读分钟数（中文约 350 字/分、英文约 220 词/分，非空至少 1 分钟） */
  readingMinutes: number;
}

/** 统计纯文本的字符数、词数与预计阅读时间（中英混排友好）。 */
export function countWordsAndChars(text: string): WordCountStats {
  const plain = text.trim();
  if (!plain) return { chars: 0, cjkChars: 0, words: 0, readingMinutes: 0 };
  const chars = [...plain.replace(/\s/g, '')].length;
  const latinWords = plain.match(/[A-Za-z0-9][A-Za-z0-9_'’-]*/g)?.length ?? 0;
  const cjkChars = plain.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g)?.length ?? 0;
  const words = latinWords + cjkChars;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(cjkChars / 350 + latinWords / 220));
  return { chars, cjkChars, words, readingMinutes };
}

export function docStats(doc: RichDoc | undefined): DocStats {
  if (doc) {
    const cached = docStatsCache.get(doc);
    if (cached) return cached;
  }
  const plain = plainTextFromDoc(doc).trim();
  const wc = countWordsAndChars(plain);
  const outline: DocOutlineItem[] = [];

  const walk = (blocks: readonly RichBlock[]) => {
    for (const block of blocks) {
      if (block.type === 'heading') {
        const level = Math.min(6, Math.max(1, Number(blockProp(block, 'level')) || 1));
        const text = blockTextWithMath(block).trim();
        if (text) {
          outline.push({
            ...(block.id ? { id: block.id } : {}),
            level,
            text,
            kind: 'heading',
          });
        }
      }
      if (block.children) walk(block.children);
    }
  };
  if (doc) walk(doc.blocks);

  const stats: DocStats = {
    chars: wc.chars,
    words: wc.words,
    blocks: doc ? countBlocks(doc.blocks) : 0,
    readingMinutes: wc.readingMinutes,
    outline,
  };
  if (doc) docStatsCache.set(doc, stats);
  return stats;
}
