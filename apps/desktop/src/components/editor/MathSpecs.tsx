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
import { useI18n } from '@/i18n';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import { renderKatexHtml } from '@lumir/core/lib/math';
import { modShortcut } from '@lumir/core/lib/platform';

function keepEditorSelection(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

// ---------------------------------------------------------------------------
// 块级数学公式（$$ ... $$）
// ---------------------------------------------------------------------------

interface MathBlockSurfaceProps {
  latex: string;
  onChange: (nextLatex: string) => void;
  onDelete: () => void;
  onDoneFocusNext?: () => void;
}

function MathBlockSurface({ latex, onChange, onDelete, onDoneFocusNext }: MathBlockSurfaceProps) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(() => !latex.trim());
  const [draft, setDraft] = useState(latex);
  const [copied, setCopied] = useState(false);
  const [emptyHint, setEmptyHint] = useState(false);
  const initialLatexRef = useRef(latex);
  const deletedRef = useRef(false);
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
      initialLatexRef.current = latex;
      setEmptyHint(false);
    } else {
      initialLatexRef.current = latex;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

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
    el.style.height = `${Math.max(el.scrollHeight, 64)}px`;
  }, [draft, editing]);

  const preview = useMemo(() => renderKatexHtml(draft, true), [draft]);

  const safeDelete = () => {
    if (deletedRef.current) return;
    deletedRef.current = true;
    onDelete();
  };

  const commit = (closeAfter = true) => {
    if (deletedRef.current) return;
    const trimmed = draft.trim();
    if (!trimmed) {
      if (!closeAfter) return;
      if (!initialLatexRef.current.trim()) {
        safeDelete();
        return;
      }
      setEmptyHint(true);
      textareaRef.current?.focus();
      return;
    }
    setEmptyHint(false);
    if (trimmed !== latex) {
      onChange(trimmed);
    }
    if (closeAfter) {
      setEditing(false);
    }
  };

  const cancelEdit = () => {
    if (deletedRef.current) return;
    const orig = initialLatexRef.current.trim();
    if (!orig) {
      safeDelete();
      return;
    }
    setDraft(orig);
    setEmptyHint(false);
    if (orig !== latex) onChange(orig);
    setEditing(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      event.nativeEvent.stopImmediatePropagation();
      cancelEdit();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.nativeEvent.stopImmediatePropagation();
      commit(true);
      onDoneFocusNext?.();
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
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            e.nativeEvent.stopImmediatePropagation();
            cancelEdit();
          }
        }}
        onPaste={(e) => e.stopPropagation()}
        onCopy={(e) => e.stopPropagation()}
        onBlur={(e) => {
          if (deletedRef.current) return;
          const nextTarget = e.relatedTarget as Node | null;
          if (nextTarget && containerRef.current?.contains(nextTarget)) return;
          if (!draft.trim()) {
            if (!initialLatexRef.current.trim()) {
              safeDelete();
            } else {
              setEmptyHint(true);
            }
            return;
          }
          commit(true);
        }}
        className="my-2 overflow-hidden rounded-2xl border border-accent-300 bg-surface shadow-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-paper/80 px-3 py-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-600">
            <Icon name="formula" className="h-3.5 w-3.5 text-accent-600" />
            {t('LaTeX 数学公式', 'LaTeX Math Block')}
          </span>
          <div className="flex items-center gap-1">
            <span className="hidden font-mono text-[10.5px] text-ink-400 sm:inline">
              {modShortcut('Enter')} {t('完成', 'Done')}
            </span>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={copySource}
              className="press inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
            >
              <Icon name={copied ? 'check' : 'copy'} className="h-3 w-3" />
              {copied ? t('已复制', 'Copied') : t('复制', 'Copy')}
            </button>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={cancelEdit}
              className="press rounded-md px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
            >
              {t('取消', 'Cancel')}
            </button>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={safeDelete}
              title={t('删除此公式块', 'Delete math block')}
              className="press inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-rose-600 hover:bg-rose-50"
            >
              <Icon name="trash" className="h-3 w-3" />
              {t('删除', 'Delete')}
            </button>
            <button
              type="button"
              onMouseDown={keepEditorSelection}
              onClick={() => commit(true)}
              className="press rounded-lg bg-ink-900 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-ink-800"
            >
              {t('完成', 'Done')}
            </button>
          </div>
        </div>

        <div className="p-3">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => {
              const val = e.target.value;
              setDraft(val);
              if (val.trim()) setEmptyHint(false);
              onChange(val);
            }}
            onKeyDown={handleKeyDown}
            rows={2}
            spellCheck={false}
            placeholder={t(
              '输入 LaTeX 公式，例如：\\sum_{i=1}^{n} x_i = \\frac{n(n+1)}{2}',
              'Enter LaTeX formula, e.g. \\sum_{i=1}^{n} x_i = \\frac{n(n+1)}{2}',
            )}
            aria-label={t('LaTeX 公式源码', 'LaTeX formula source')}
            className="max-h-[340px] w-full resize-y overflow-y-auto rounded-xl border border-line bg-paper/75 px-3 py-2 font-mono text-[13px] leading-relaxed text-ink-900 placeholder:text-ink-400 focus:border-accent-400 focus:bg-surface focus:outline-none [overflow-wrap:anywhere]"
          />
          {emptyHint ? (
            <p className="mt-1.5 text-[11.5px] font-medium text-amber-700">
              {t('公式不能为空；可点击「取消」恢复原公式，或点击「删除」移除此公式块。', 'Formula cannot be empty. Click Cancel to restore or Delete to remove this block.')}
            </p>
          ) : null}

          <div className="mt-2.5 rounded-xl border border-line-soft bg-paper/45 px-3 py-2.5">
            {draft.trim() ? (
              <>
                <MathFormula latex={draft} display className="my-0 py-0" />
                {preview.error ? (
                  <p className="mt-1.5 text-[11px] leading-snug text-rose-600">
                    {t('语法提示：', 'Syntax hint: ')}
                    {preview.error}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-center text-[12px] text-ink-400">
                {t('实时预览将显示在这里', 'Live preview appears here')}
              </p>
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
        title={t('点击编辑 LaTeX 公式', 'Click to edit LaTeX formula')}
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
          title={t('复制 LaTeX 源码', 'Copy LaTeX source')}
          className="press inline-flex items-center gap-1 rounded-md border border-line bg-surface/95 px-1.5 py-0.5 text-[10.5px] text-ink-500 shadow-hairline hover:text-ink-900"
        >
          <Icon name={copied ? 'check' : 'copy'} className="h-3 w-3" />
          {copied ? t('已复制', 'Copied') : 'LaTeX'}
        </button>
        <button
          type="button"
          onMouseDown={keepEditorSelection}
          onClick={(e) => {
            e.stopPropagation();
            setEditing(true);
          }}
          title={t('编辑公式', 'Edit formula')}
          className="press inline-flex items-center gap-1 rounded-md border border-line bg-surface/95 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-700 shadow-hairline hover:bg-accent-50"
        >
          {t('编辑', 'Edit')}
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
          try {
            if (editor.getBlock(block.id)) {
              editor.updateBlock(block.id, {
                props: { latex: nextLatex },
              });
            }
          } catch {
            // 块已被移除时忽略迟到的编辑更新
          }
        }}
        onDelete={() => {
          window.setTimeout(() => {
            try {
              if (editor.getBlock(block.id)) {
                editor.removeBlocks([block.id]);
              }
            } catch {
              // 块已不存在时静默忽略
            }
          }, 0);
        }}
        onDoneFocusNext={() => {
          window.requestAnimationFrame(() => {
            try {
              const doc = editor.document;
              const idx = doc.findIndex((b) => b.id === block.id);
              if (idx === -1) return;
              const nextBlock = doc[idx + 1];
              if (nextBlock) {
                editor.setTextCursorPosition(nextBlock.id, 'start');
              } else {
                const inserted = editor.insertBlocks([{ type: 'paragraph' as never } as never], block.id, 'after');
                if (inserted[0]) editor.setTextCursorPosition(inserted[0].id, 'start');
              }
              editor.focus();
            } catch {
              /* ignore */
            }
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
  const { t } = useI18n();
  const [open, setOpen] = useState(() => !latex.trim());
  const [draft, setDraft] = useState(latex);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef(draft);
  const latexRef = useRef(latex);
  draftRef.current = draft;
  latexRef.current = latex;

  useEffect(() => {
    if (!open) setDraft(latex);
  }, [latex, open]);

  const computePos = () => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const desired = Math.min(520, Math.max(300, Math.round(window.innerWidth * 0.42)));
    const width = Math.min(desired, Math.max(240, window.innerWidth - 24));
    const left = Math.min(window.innerWidth - width - 12, Math.max(12, rect.left));
    const estHeight = 196;
    const preferBelow = rect.bottom + estHeight < window.innerHeight - 12;
    const top = preferBelow ? rect.bottom + 6 : Math.max(12, rect.top - estHeight);
    return { left, top, width };
  };

  useEffect(() => {
    if (!open) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(148, Math.max(el.scrollHeight, 34))}px`;
  }, [draft, open]);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    setPos(computePos());
    const timer = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.select();
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      const trimmed = (textareaRef.current?.value ?? draftRef.current).trim();
      const committed = latexRef.current;
      if (trimmed && trimmed !== committed) {
        onSave(trimmed);
      } else {
        setDraft(committed);
      }
      setOpen(false);
    };
    const onResize = () => setPos(computePos());
    const onEscapeCapture = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setDraft(latexRef.current);
      setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onEscapeCapture, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.cancelAnimationFrame(timer);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onEscapeCapture, true);
      window.removeEventListener('resize', onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const preview = useMemo(() => renderKatexHtml(draft, false), [draft]);

  const handleConfirm = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== latex) {
      onSave(trimmed);
    } else if (!trimmed) {
      setDraft(latex);
    }
    setOpen(false);
  };

  const handleCancel = () => {
    setDraft(latex);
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
      title={latex ? `${latex}（${t('点击编辑行内公式', 'Click to edit inline math')}）` : t('点击输入行内公式', 'Click to enter inline math')}
      className={cn(
        'mx-[1px] inline-flex max-w-full cursor-pointer items-baseline rounded px-1 py-[1px] align-baseline text-ink-900 transition-colors',
        open
          ? 'bg-accent-500/20 ring-1 ring-accent-400'
          : 'hover:bg-accent-500/12',
      )}
    >
      {latex.trim() ? (
        <MathFormula latex={latex} />
      ) : (
        <span className="font-mono text-[12px] text-accent-600">{t('$公式$', '$math$')}</span>
      )}

      {open && pos && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              data-inline-math-popover="true"
              style={{ left: pos.left, top: pos.top, width: pos.width }}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onPaste={(e) => e.stopPropagation()}
              className="fixed z-[130] animate-pop-in rounded-xl border border-line-strong bg-surface p-3 shadow-popover"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-600">
                  <Icon name="formula" className="h-3.5 w-3.5 text-accent-600" />
                  {t('行内公式（LaTeX）', 'Inline Math (LaTeX)')}
                </span>
                <span className="font-mono text-[10px] text-ink-400">
                  {t('Enter 确认 · Shift+Enter 换行', 'Enter to apply · Shift+Enter newline')}
                </span>
              </div>
              <div className="flex items-end gap-2">
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      e.nativeEvent.stopImmediatePropagation();
                      handleConfirm();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.nativeEvent.stopImmediatePropagation();
                      handleCancel();
                    }
                  }}
                  spellCheck={false}
                  placeholder={t('例如：E = mc^2', 'e.g. E = mc^2')}
                  aria-label={t('行内 LaTeX 公式', 'Inline LaTeX formula')}
                  className="max-h-[148px] min-h-[34px] min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border border-line bg-paper px-2.5 py-1.5 font-mono text-[12.5px] leading-relaxed text-ink-900 placeholder:text-ink-400 focus:border-accent-400 focus:bg-surface focus:outline-none [overflow-wrap:anywhere]"
                />
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onMouseDown={keepEditorSelection}
                    onClick={handleCancel}
                    className="press h-8 rounded-lg px-2 text-[11.5px] font-medium text-ink-500 hover:bg-black/[0.06] hover:text-ink-900"
                  >
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    onMouseDown={keepEditorSelection}
                    onClick={handleConfirm}
                    className="press h-8 rounded-lg bg-ink-900 px-3 text-[11.5px] font-medium text-white hover:bg-ink-800"
                  >
                    {t('确定', 'Apply')}
                  </button>
                </div>
              </div>
              <div className="mt-2 max-h-[120px] min-h-[34px] overflow-auto rounded-lg border border-line-soft bg-paper/60 px-2.5 py-2 text-center">
                {draft.trim() ? (
                  <>
                    <MathFormula latex={draft} />
                    {preview.error ? (
                      <p className="mt-1 text-left text-[10.5px] text-rose-600">{preview.error}</p>
                    ) : null}
                  </>
                ) : (
                  <span className="text-[11px] text-ink-400">{t('实时预览', 'Live preview')}</span>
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
