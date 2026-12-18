/**
 * BlockNote 数学公式扩展节点：
 * - `MathBlock`（`math` 块级公式 `$$ ... $$`）：默认展示本地 KaTeX 排版，点击进入源码编辑 + 实时预览；
 * - `InlineMathInline`（`inlineMath` 行内公式 `$ ... $`）：行内无缝排版，点击弹出就地编辑器实时预览。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { Icon } from '@/components/Icon';
import { MathFormula } from '@/components/MathFormula';
import { cn } from '@/components/ui';
import { writeClipboard } from '@/lib/clipboard';
import { renderKatexHtml } from '@/lib/math';
import { modShortcut } from '@/lib/platform';

function keepEditorSelection(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

// ---------------------------------------------------------------------------
// 块级数学公式（$$ ... $$）
// ---------------------------------------------------------------------------

interface MathBlockSurfaceProps {
  latex: string;
  onChange: (nextLatex: string) => void;
}

function MathBlockSurface({ latex, onChange }: MathBlockSurfaceProps) {
  const [editing, setEditing] = useState(() => !latex.trim());
  const [draft, setDraft] = useState(latex);
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!editing) {
      setDraft(latex);
    }
  }, [latex, editing]);

  useEffect(() => {
    if (!editing) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 62)}px`;
  }, [draft, editing]);

  const preview = useMemo(() => renderKatexHtml(draft, true), [draft]);

  const commit = (closeAfter = true) => {
    const trimmed = draft.trim();
    if (trimmed !== latex) {
      onChange(trimmed);
    }
    if (closeAfter && trimmed) {
      setEditing(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      commit(true);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      commit(true);
    }
  };

  const copySource = () => {
    const text = (editing ? draft : latex).trim();
    if (!text) return;
    void writeClipboard(text)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 1400);
      })
      .catch(() => {});
  };

  if (editing) {
    return (
      <div
        ref={containerRef}
        contentEditable={false}
        data-math-block="true"
        onKeyDown={(e) => e.stopPropagation()}
        onPaste={(e) => e.stopPropagation()}
        onCopy={(e) => e.stopPropagation()}
        onBlur={(e) => {
          const nextTarget = e.relatedTarget as Node | null;
          if (nextTarget && containerRef.current?.contains(nextTarget)) return;
          commit(true);
        }}
        className="my-2 overflow-hidden rounded-2xl border border-accent-300 bg-surface shadow-card"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line-soft bg-paper/80 px-3 py-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-600">
            <Icon name="formula" className="h-3.5 w-3.5 text-accent-600" />
            LaTeX 数学公式
          </span>
          <div className="flex items-center gap-1.5">
            <span className="hidden font-mono text-[10.5px] text-ink-400 sm:inline">
              {modShortcut('Enter')} 完成
            </span>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={copySource}
              className="press inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
            >
              <Icon name={copied ? 'check' : 'copy'} className="h-3 w-3" />
              {copied ? '已复制' : '复制'}
            </button>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={() => commit(true)}
              className="press rounded-lg bg-ink-900 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-ink-800"
            >
              完成
            </button>
          </div>
        </div>

        <div className="p-3">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              onChange(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            rows={2}
            spellCheck={false}
            placeholder="输入 LaTeX 公式，例如：\sum_{i=1}^{n} x_i = \frac{n(n+1)}{2}"
            aria-label="LaTeX 公式源码"
            className="w-full resize-none rounded-xl border border-line bg-paper/75 px-3 py-2 font-mono text-[13px] leading-relaxed text-ink-900 placeholder:text-ink-300 focus:border-accent-400 focus:bg-surface focus:outline-none"
          />

          <div className="mt-2.5 rounded-xl border border-line-soft bg-paper/45 px-3 py-2.5">
            {draft.trim() ? (
              <>
                <MathFormula latex={draft} display className="my-0 py-0" />
                {preview.error ? (
                  <p className="mt-1.5 text-[11px] leading-snug text-rose-600">
                    语法提示：{preview.error}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-center text-[12px] text-ink-400">实时预览将显示在这里</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      contentEditable={false}
      data-math-block="true"
      className="group/math relative my-2 w-full min-w-0 max-w-full rounded-xl border border-transparent bg-paper/45 px-3 py-2 transition-colors hover:border-line hover:bg-paper/80"
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => setEditing(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setEditing(true);
          }
        }}
        title="点击编辑 LaTeX 公式"
        className="w-full min-w-0 cursor-pointer"
      >
        <MathFormula latex={latex} display className="my-0 py-0.5" />
      </div>
      <div className="pointer-events-none absolute right-2 top-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover/math:pointer-events-auto group-hover/math:opacity-100">
        <button
          type="button"
          onMouseDown={keepEditorSelection}
          onClick={(e) => {
            e.stopPropagation();
            copySource();
          }}
          title="复制 LaTeX 源码"
          className="press inline-flex items-center gap-1 rounded-md border border-line bg-surface/95 px-1.5 py-0.5 text-[10.5px] text-ink-500 shadow-hairline hover:text-ink-900"
        >
          <Icon name={copied ? 'check' : 'copy'} className="h-3 w-3" />
          {copied ? '已复制' : 'LaTeX'}
        </button>
        <button
          type="button"
          onMouseDown={keepEditorSelection}
          onClick={(e) => {
            e.stopPropagation();
            setEditing(true);
          }}
          title="编辑公式"
          className="press inline-flex items-center gap-1 rounded-md border border-line bg-surface/95 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-700 shadow-hairline hover:bg-accent-50"
        >
          编辑
        </button>
      </div>
    </div>
  );
}

export const MathBlock = createReactBlockSpec(
  {
    type: 'math',
    propSchema: {
      latex: { default: '' },
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => (
      <MathBlockSurface
        latex={block.props.latex}
        onChange={(nextLatex) => {
          editor.updateBlock(block.id, {
            props: { latex: nextLatex },
          });
        }}
      />
    ),
    toExternalHTML: ({ block }) => (
      <div data-math-block="true">{block.props.latex ? `$$\n${block.props.latex}\n$$` : ''}</div>
    ),
  },
);

// ---------------------------------------------------------------------------
// 行内数学公式（$ ... $）
// ---------------------------------------------------------------------------

interface InlineMathSurfaceProps {
  latex: string;
  onSave: (nextLatex: string) => void;
}

function InlineMathSurface({ latex, onSave }: InlineMathSurfaceProps) {
  const [open, setOpen] = useState(() => !latex.trim());
  const [draft, setDraft] = useState(latex);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) setDraft(latex);
  }, [latex, open]);

  const computePos = () => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const width = 320;
    const left = Math.min(window.innerWidth - width - 16, Math.max(16, rect.left));
    const preferBelow = rect.bottom + 140 < window.innerHeight;
    const top = preferBelow ? rect.bottom + 6 : Math.max(16, rect.top - 126);
    return { left, top };
  };

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    setPos(computePos());
    const timer = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      const trimmed = inputRef.current?.value.trim() ?? draft.trim();
      if (trimmed && trimmed !== latex) onSave(trimmed);
      setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.cancelAnimationFrame(timer);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const preview = useMemo(() => renderKatexHtml(draft, false), [draft]);

  const handleConfirm = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== latex) {
      onSave(trimmed);
    }
    setOpen(false);
  };

  return (
    <span
      ref={anchorRef}
      contentEditable={false}
      data-inline-math="true"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDraft(latex);
        setOpen(true);
      }}
      title={latex ? `${latex}（点击编辑行内公式）` : '点击输入行内公式'}
      className={cn(
        'mx-[1px] inline cursor-pointer rounded px-1 py-[1px] text-ink-900 transition-colors',
        open
          ? 'bg-accent-500/20 ring-1 ring-accent-400'
          : 'hover:bg-accent-500/12',
      )}
    >
      {latex.trim() ? (
        <MathFormula latex={latex} />
      ) : (
        <span className="font-mono text-[12px] text-accent-600">$公式$</span>
      )}

      {open && pos && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              style={{ left: pos.left, top: pos.top }}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onPaste={(e) => e.stopPropagation()}
              className="fixed z-[130] w-[320px] animate-pop-in rounded-xl border border-line-strong bg-surface p-2.5 shadow-popover"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-500">
                  <Icon name="formula" className="h-3 w-3 text-accent-600" />
                  行内公式（LaTeX）
                </span>
                <span className="font-mono text-[10px] text-ink-400">Enter 确认</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  ref={inputRef}
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleConfirm();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setDraft(latex);
                      setOpen(false);
                    }
                  }}
                  spellCheck={false}
                  placeholder="例如：E = mc^2"
                  aria-label="行内 LaTeX 公式"
                  className="min-w-0 flex-1 rounded-lg border border-line bg-paper px-2.5 py-1.5 font-mono text-[12.5px] text-ink-900 placeholder:text-ink-300 focus:border-accent-400 focus:bg-surface focus:outline-none"
                />
                <button
                  type="button"
                  onMouseDown={keepEditorSelection}
                  onClick={handleConfirm}
                  className="press shrink-0 rounded-lg bg-ink-900 px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-ink-800"
                >
                  确定
                </button>
              </div>
              <div className="mt-2 min-h-[30px] rounded-lg border border-line-soft bg-paper/60 px-2.5 py-1.5 text-center">
                {draft.trim() ? (
                  <>
                    <MathFormula latex={draft} />
                    {preview.error ? (
                      <p className="mt-1 text-left text-[10.5px] text-rose-600">{preview.error}</p>
                    ) : null}
                  </>
                ) : (
                  <span className="text-[11px] text-ink-400">实时预览</span>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

export const InlineMathInline = createReactInlineContentSpec(
  {
    type: 'inlineMath',
    propSchema: {
      latex: { default: '' },
    },
    content: 'none',
  },
  {
    render: ({ inlineContent, updateInlineContent }) => (
      <InlineMathSurface
        latex={String(inlineContent.props.latex || '')}
        onSave={(nextLatex) => {
          updateInlineContent({
            type: 'inlineMath',
            props: { latex: nextLatex },
          });
        }}
      />
    ),
    toExternalHTML: ({ inlineContent }) => (
      <span data-inline-math="true">{inlineContent.props.latex ? `$${inlineContent.props.latex}$` : ''}</span>
    ),
  },
);
