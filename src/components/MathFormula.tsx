/**
 * 数学公式渲染组件（行内 / 块级）与含公式纯文本渲染器。
 * 统一用于 RichText 读态、编辑器自定义公式块、AI 回复和闪卡等全部展示面。
 */

import { memo, useMemo, type ReactNode } from 'react';
import { cn } from '@/components/ui';
import { renderKatexHtml, splitMathSegments } from '@/lib/math';

export interface MathFormulaProps {
  latex: string;
  display?: boolean;
  className?: string;
}

export const MathFormula = memo(function MathFormula({
  latex,
  display = false,
  className,
}: MathFormulaProps) {
  const rendered = useMemo(() => renderKatexHtml(latex, display), [latex, display]);

  if (!latex.trim()) {
    return null;
  }

  if (!rendered.html) {
    return display ? (
      <div
        className={cn(
          'lumir-math-block lumir-math-error my-2 rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2 font-mono text-[12.5px] text-rose-700',
          className,
        )}
        title={rendered.error}
      >
        {latex}
      </div>
    ) : (
      <code
        className={cn(
          'lumir-math-inline lumir-math-error rounded bg-rose-50 px-1 py-0.5 font-mono text-[0.9em] text-rose-700',
          className,
        )}
        title={rendered.error}
      >
        {latex}
      </code>
    );
  }

  if (display) {
    return (
      <div
        className={cn('lumir-math-block', rendered.error && 'lumir-math-has-error', className)}
        title={rendered.error}
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
    );
  }

  return (
    <span
      className={cn('lumir-math-inline', rendered.error && 'lumir-math-has-error', className)}
      title={rendered.error}
      dangerouslySetInnerHTML={{ __html: rendered.html }}
    />
  );
});

/**
 * 渲染一段可能混杂 `$...$` / `$$...$$` / `\(...\)` / `\[...\]` 的纯文本（如闪卡正反面）。
 */
export function renderMathPlainText(text: string, keyPrefix = 'm'): ReactNode {
  if (!text) return null;
  const segments = splitMathSegments(text, { skipInlineCode: true });
  if (segments.length === 0) return text;
  if (segments.length === 1 && segments[0].kind === 'text') return text;

  return segments.map((seg, idx) => {
    if (seg.kind === 'text') {
      return <span key={`${keyPrefix}_t_${idx}`}>{seg.content}</span>;
    }
    if (seg.kind === 'display') {
      return <MathFormula key={`${keyPrefix}_d_${idx}`} latex={seg.content} display />;
    }
    return <MathFormula key={`${keyPrefix}_i_${idx}`} latex={seg.content} />;
  });
}
