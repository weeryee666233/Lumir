/**
 * LaTeX 数学公式解析与本地 KaTeX 渲染工具（零外网依赖，兼容桌面端 CSP）。
 *
 * 支持语法：
 * - 块级公式：`$$ ... $$`、`\[ ... \]`，以及独立的 `\begin{equation|align|gather...}...\end{...}`
 * - 行内公式：`$ ... $`、`\( ... \)`
 *
 * 防误伤策略：
 * - 单 `$` 货币金额（如 `$100`、`$5 and $10`、`$5-$10`）不会被误判为公式；
 * - 反斜杠转义 `\$` 保持字面 `$`；
 * - 启用 `trust: false` 防止 `\href{javascript:...}` 等注入，并对结果做轻量 LRU 缓存。
 */

import katex from 'katex';

export interface MathSegment {
  kind: 'text' | 'inline' | 'display';
  /** text 段为原文；inline/display 段为去掉定界符后的 LaTeX 源码 */
  content: string;
  /** 原文切片（含定界符） */
  raw: string;
  start: number;
  end: number;
}

export interface RenderedMath {
  html: string;
  error?: string;
}

const KATEX_MACROS: Record<string, string> = {
  '\\bm': '\\boldsymbol{#1}',
  '\\argmax': '\\operatorname*{arg\\,max}',
  '\\argmin': '\\operatorname*{arg\\,min}',
};

const DISPLAY_ENV_NAMES = new Set([
  'equation',
  'equation*',
  'align',
  'align*',
  'aligned',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'eqnarray',
  'eqnarray*',
  'cases',
  'dcases',
]);

const RENDER_CACHE_MAX = 600;
const renderCache = new Map<string, RenderedMath>();

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && source[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/** 扫描 `$ ... $` 的闭合位置；严格避开货币金额（`$5 and $10`、`$5-$10`、`$100`）与换行跨段。 */
function findClosingSingleDollar(source: string, openIndex: number): number {
  const next = source[openIndex + 1];
  // 紧跟空白、换行或另一个 `$` 都不是行内单 `$` 公式
  if (!next || /[\s$]/.test(next)) return -1;

  for (let i = openIndex + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '\\') {
      i += 1; // 跳过转义字符（如 `\$`、`\\`）
      continue;
    }
    if (ch === '$') {
      const prev = source[i - 1];
      // 闭合 `$` 前不能是空白
      if (!prev || /\s/.test(prev)) return -1;
      // 闭合 `$` 后不能紧跟 `$`（避免吞掉 `$$`）或数字（避免 `$5-$10`）
      const after = source[i + 1];
      if (after === '$' || (after !== undefined && /[0-9]/.test(after))) {
        return -1;
      }
      // 防中文无空格货币误伤（如 `价格$50起，折合$人民币`）：含裸中文且既无 LaTeX 命令也无数学运算符时视为普通文本
      const inner = source.slice(openIndex + 1, i);
      if (
        /[\u4e00-\u9fff]/.test(inner) &&
        !inner.includes('\\') &&
        !/[=<>^_+\-*/|{}]/.test(inner)
      ) {
        return -1;
      }
      return i;
    }
  }
  return -1;
}

/** 扫描 `$$ ... $$` 的闭合位置（支持多行）。 */
function findClosingDoubleDollar(source: string, openIndex: number): number {
  for (let i = openIndex + 2; i < source.length - 1; i += 1) {
    if (source[i] === '\\') {
      i += 1;
      continue;
    }
    if (source[i] === '$' && source[i + 1] === '$') {
      return i;
    }
  }
  return -1;
}

/** 扫描 `\(...\)` 或 `\[...\]` 的闭合位置。 */
function findClosingBracketMath(source: string, openIndex: number, closeChar: ')' | ']'): number {
  for (let i = openIndex + 2; i < source.length - 1; i += 1) {
    if (source[i] === '\\' && source[i + 1] === closeChar && !isEscaped(source, i)) {
      return i;
    }
  }
  return -1;
}

/** 尝试在 `source[index]` 处匹配一个公式片段（`\[...\]` / `\(...\)` / `$$...$$` / `$...$`）。 */
export function matchMathAt(
  source: string,
  index: number,
): { kind: 'inline' | 'display'; content: string; end: number } | null {
  const ch = source[index];
  if (!ch || isEscaped(source, index)) return null;

  if (ch === '\\' && source[index + 1] === '[') {
    const close = findClosingBracketMath(source, index, ']');
    if (close > index + 2) {
      const inner = source.slice(index + 2, close).trim();
      if (inner) return { kind: 'display', content: inner, end: close + 2 };
    }
    return null;
  }

  if (ch === '\\' && source[index + 1] === '(') {
    const close = findClosingBracketMath(source, index, ')');
    if (close > index + 2) {
      const inner = source.slice(index + 2, close).trim();
      if (inner) return { kind: 'inline', content: inner, end: close + 2 };
    }
    return null;
  }

  if (ch === '$' && source[index + 1] === '$') {
    const close = findClosingDoubleDollar(source, index);
    if (close > index + 2) {
      const inner = source.slice(index + 2, close).trim();
      if (inner) return { kind: 'display', content: inner, end: close + 2 };
    }
    return null;
  }

  if (ch === '$') {
    const close = findClosingSingleDollar(source, index);
    if (close > index + 1) {
      const inner = source.slice(index + 1, close);
      if (inner.trim()) return { kind: 'inline', content: inner, end: close + 1 };
    }
  }

  return null;
}

/**
 * 把任意文本拆分为普通文本段与数学公式段（inline / display）。
 * 跳过反引号行内代码片段，保证 `` `$x$` `` 不会被误渲染。
 */
export function splitMathSegments(source: string, options?: { skipInlineCode?: boolean }): MathSegment[] {
  if (!source) return [];
  const skipCode = options?.skipInlineCode ?? true;
  const segments: MathSegment[] = [];
  let textStart = 0;
  let i = 0;

  const flushText = (end: number) => {
    if (end > textStart) {
      const slice = source.slice(textStart, end);
      segments.push({ kind: 'text', content: slice, raw: slice, start: textStart, end });
    }
  };

  while (i < source.length) {
    const ch = source[i];

    // 跳过反引号行内代码
    if (skipCode && ch === '`' && !isEscaped(source, i)) {
      let tickCount = 1;
      while (source[i + tickCount] === '`') tickCount += 1;
      const closeNeedle = '`'.repeat(tickCount);
      const closeIdx = source.indexOf(closeNeedle, i + tickCount);
      if (closeIdx !== -1) {
        i = closeIdx + tickCount;
        continue;
      }
      i += tickCount;
      continue;
    }

    // `\[ ... \]` 块级公式
    if (ch === '\\' && source[i + 1] === '[' && !isEscaped(source, i)) {
      const close = findClosingBracketMath(source, i, ']');
      if (close > i + 2) {
        const inner = source.slice(i + 2, close).trim();
        if (inner) {
          flushText(i);
          const end = close + 2;
          segments.push({
            kind: 'display',
            content: inner,
            raw: source.slice(i, end),
            start: i,
            end,
          });
          i = end;
          textStart = end;
          continue;
        }
      }
    }

    // `\( ... \)` 行内公式
    if (ch === '\\' && source[i + 1] === '(' && !isEscaped(source, i)) {
      const close = findClosingBracketMath(source, i, ')');
      if (close > i + 2) {
        const inner = source.slice(i + 2, close).trim();
        if (inner) {
          flushText(i);
          const end = close + 2;
          segments.push({
            kind: 'inline',
            content: inner,
            raw: source.slice(i, end),
            start: i,
            end,
          });
          i = end;
          textStart = end;
          continue;
        }
      }
    }

    // `$$ ... $$` 块级公式
    if (ch === '$' && source[i + 1] === '$' && !isEscaped(source, i)) {
      const close = findClosingDoubleDollar(source, i);
      if (close > i + 2) {
        const inner = source.slice(i + 2, close).trim();
        if (inner) {
          flushText(i);
          const end = close + 2;
          segments.push({
            kind: 'display',
            content: inner,
            raw: source.slice(i, end),
            start: i,
            end,
          });
          i = end;
          textStart = end;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // `$ ... $` 行内公式
    if (ch === '$' && !isEscaped(source, i)) {
      const close = findClosingSingleDollar(source, i);
      if (close > i + 1) {
        const inner = source.slice(i + 1, close);
        if (inner.trim()) {
          flushText(i);
          const end = close + 1;
          segments.push({
            kind: 'inline',
            content: inner,
            raw: source.slice(i, end),
            start: i,
            end,
          });
          i = end;
          textStart = end;
          continue;
        }
      }
    }

    i += 1;
  }

  flushText(source.length);
  return segments;
}

/**
 * 若整段文本（去首尾空白后）恰好是一个独立的块级公式（`$$...$$`、`\[...\]` 或顶层 `\begin{align}...\end{align}`），
 * 返回内部 LaTeX；否则返回 null。
 */
export function extractStandaloneDisplayMath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
    const close = findClosingDoubleDollar(trimmed, 0);
    if (close === trimmed.length - 2) {
      const inner = trimmed.slice(2, -2).trim();
      return inner || null;
    }
  }

  if (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4) {
    const close = findClosingBracketMath(trimmed, 0, ']');
    if (close === trimmed.length - 2) {
      const inner = trimmed.slice(2, -2).trim();
      return inner || null;
    }
  }

  const envMatch = trimmed.match(/^\\begin\{([a-zA-Z*]+)\}([\s\S]*)\\end\{([a-zA-Z*]+)\}$/);
  if (envMatch && envMatch[1] === envMatch[3] && DISPLAY_ENV_NAMES.has(envMatch[1])) {
    return trimmed;
  }

  return null;
}

/** 快速判断一段文本是否包含可识别的数学公式语法。 */
export function hasMathSyntax(text: string): boolean {
  if (!text) return false;
  if (!text.includes('$') && !text.includes('\\(') && !text.includes('\\[') && !text.includes('\\begin{')) {
    return false;
  }
  if (extractStandaloneDisplayMath(text)) return true;
  return splitMathSegments(text).some((seg) => seg.kind !== 'text');
}

/** 判断某行是否是独立 `\begin{env}` 数学环境起始行，返回环境名。 */
export function matchDisplayEnvStart(line: string): string | null {
  const m = line.match(/^\s*\\begin\{([a-zA-Z*]+)\}/);
  if (!m) return null;
  return DISPLAY_ENV_NAMES.has(m[1]) ? m[1] : null;
}

/**
 * 使用本地 KaTeX 渲染 LaTeX 源码为 HTML（含 MathML 可访问层）。
 * - 语法合法时返回 `{ html }`；
 * - 语法有误时仍使用 KaTeX 容错高亮返回 `{ html, error }`，不会抛异常或白屏。
 */
export function renderKatexHtml(latex: string, displayMode = false): RenderedMath {
  const trimmed = latex.trim();
  if (!trimmed) return { html: '' };

  const cacheKey = `${displayMode ? 'D' : 'I'}:${trimmed}`;
  const cached = renderCache.get(cacheKey);
  if (cached) return cached;

  let result: RenderedMath;
  try {
    const html = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      output: 'htmlAndMathml',
      macros: { ...KATEX_MACROS },
    });
    result = { html };
  } catch (err) {
    const message = err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/i, '') : '公式语法有误';
    try {
      const html = katex.renderToString(trimmed, {
        displayMode,
        throwOnError: false,
        errorColor: '#dc2626',
        strict: 'ignore',
        trust: false,
        output: 'htmlAndMathml',
        macros: { ...KATEX_MACROS },
      });
      result = { html, error: message };
    } catch {
      result = { html: '', error: message };
    }
  }

  if (renderCache.size >= RENDER_CACHE_MAX) {
    const oldest = renderCache.keys().next().value;
    if (oldest !== undefined) renderCache.delete(oldest);
  }
  renderCache.set(cacheKey, result);
  return result;
}
