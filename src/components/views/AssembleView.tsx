/**
 * 视图顺序阅读与成文工作台（P0-2 · Assemble View）。
 *
 * 打通「空间整理（白板 / 导图 / 看板 / PDF）」到「连续通读、就地修改、成文出稿」的最后一公里：
 * - 左侧可折叠章节目录（TOC），点击平滑定位；
 * - 中央暖纸稿纸流，复用 RichText 渲染文档卡、直接嵌入活体交互卡；
 * - 悬停任意卡片段落支持「就地快捷编辑（自动回写原卡）」「侧栏精编」「回画布定位」；
 * - 顶栏一键「合成新文档卡」「导出 Markdown」「导出 Word (.docx)」「打印 / 存为 PDF」。
 */

import { useMemo, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { InteractiveWidget } from '@/components/cards/widgets';
import { RichText } from '@/components/editor/RichText';
import { Icon } from '@/components/Icon';
import { Button, EmptyState, cn } from '@/components/ui';
import {
  assembledToMarkdown,
  assembledToRichBlocks,
  buildViewAssembleModel,
  hasComplexBlocks,
} from '@/domain/assemble';
import { markdownFromDoc, smartBlocksFromText } from '@/domain/richdoc';
import { isNoteCard, type Card, type WorkspaceView } from '@/domain/types';
import { exportAssembledToDocx } from '@/lib/docxExport';
import {
  buildPrintableHtml,
  cardTitleOf,
  exportMarkdownFile,
  exportPrintableHtml,
  fileNameFor,
  outcomeMessage,
} from '@/lib/share';

export interface AssembleViewProps {
  activeView: WorkspaceView;
}

export function AssembleView({ activeView }: AssembleViewProps) {
  const { state, actions } = useApp();
  const assembled = useMemo(
    () => buildViewAssembleModel(state.db, activeView),
    [state.db, activeView],
  );

  const [tocOpen, setTocOpen] = useState(true);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [exportingDocx, setExportingDocx] = useState(false);

  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map());

  const startInlineEdit = (card: Card) => {
    if (!isNoteCard(card) || hasComplexBlocks(card)) {
      actions.openEditor(card.id, 'peek');
      return;
    }
    const md = (card.payload.md ?? markdownFromDoc(card.payload.doc)).trim();
    setEditingCardId(card.id);
    setDraftText(md);
  };

  const commitInlineEdit = (cardId: string) => {
    const trimmed = draftText.trim();
    setEditingCardId(null);
    if (!trimmed) return;
    const blocks = smartBlocksFromText(trimmed);
    actions.updateCardDoc(cardId, blocks);
    actions.showToast('已同步回写至原卡片');
  };

  const handleSynthesizeNoteCard = () => {
    if (assembled.totalCards === 0) {
      actions.showToast('当前视图还没有可合成的卡片');
      return;
    }
    const blocks = assembledToRichBlocks(assembled);
    const md = assembledToMarkdown(assembled);
    const createdId = actions.crystallizeTextToCard({
      title: `${assembled.title}（汇总长文）`,
      markdown: md,
      prompt: `由视图「${assembled.title}」顺序成文`,
      sourceCardIds: assembled.sections.flatMap((s) => s.entries.map((e) => e.card.id)),
      model: 'lumir-assemble',
    });
    if (createdId) {
      actions.updateCardDoc(createdId, blocks);
      actions.openEditor(createdId, 'peek');
    }
  };

  const handleExportMd = async () => {
    const md = assembledToMarkdown(assembled);
    const res = await exportMarkdownFile(md, fileNameFor(assembled.title, 'md'), assembled.title);
    const msg = outcomeMessage(res, '成文 Markdown');
    if (msg) actions.showToast(msg);
  };

  const handleExportDocx = async () => {
    if (exportingDocx) return;
    setExportingDocx(true);
    try {
      await exportAssembledToDocx(assembled);
      actions.showToast(`已导出 Word 文档：${assembled.title}.docx`);
    } catch (err) {
      actions.reportError(`导出 DOCX 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExportingDocx(false);
    }
  };

  const handlePrint = async () => {
    const html = buildPrintableHtml({
      title: assembled.title,
      meta: `${assembled.subtitle} · ${assembled.totalCards} 张卡片 · 约 ${assembled.totalChars} 字`,
      body: assembledToMarkdown(assembled),
      watermark: 'Lumir · 顺序成文',
    });
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const frameDoc = iframe.contentWindow?.document;
    if (frameDoc && iframe.contentWindow) {
      frameDoc.open();
      frameDoc.write(html);
      frameDoc.close();
      window.setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          void exportPrintableHtml(html, fileNameFor(assembled.title, 'html'), assembled.title);
        } finally {
          window.setTimeout(() => iframe.remove(), 1500);
        }
      }, 150);
    } else {
      iframe.remove();
      const res = await exportPrintableHtml(html, fileNameFor(assembled.title, 'html'), assembled.title);
      const msg = outcomeMessage(res, '可打印 HTML');
      if (msg) actions.showToast(msg);
    }
  };

  const scrollToSection = (sectionId: string) => {
    const el = sectionRefs.current.get(sectionId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-paper">
      {/* 成文操作工具栏 */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-line-soft bg-surface/85 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setTocOpen((v) => !v)}
            title={tocOpen ? '收起章节目录' : '展开章节目录'}
            className={cn(
              'press inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium transition-colors',
              tocOpen ? 'bg-black/[0.06] text-ink-900' : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
            )}
          >
            <Icon name="list" className="h-3.5 w-3.5" />
            <span>目录</span>
          </button>
          <span className="h-3.5 w-px bg-line" aria-hidden="true" />
          <span className="truncate text-[12px] text-ink-500">
            {assembled.sections.length} 个章节 · {assembled.totalCards} 张卡片 · 约 {assembled.totalChars} 字
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="soft" size="xs" onClick={handleSynthesizeNoteCard}>
            <Icon name="file" className="h-3.5 w-3.5" />
            合成新文档卡
          </Button>
          <Button variant="outline" size="xs" onClick={() => void handleExportMd()}>
            <Icon name="download" className="h-3.5 w-3.5" />
            Markdown
          </Button>
          <Button variant="outline" size="xs" disabled={exportingDocx} onClick={() => void handleExportDocx()}>
            <Icon name="download" className="h-3.5 w-3.5" />
            {exportingDocx ? '导出中…' : 'Word (.docx)'}
          </Button>
          <Button variant="ghost" size="xs" onClick={handlePrint} title="打印或另存为 PDF">
            <Icon name="print" className="h-3.5 w-3.5" />
            打印 / PDF
          </Button>
        </div>
      </div>

      {/* 主体：左侧大纲目录 + 中央连续阅读稿纸 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {tocOpen && assembled.sections.length > 0 ? (
          <aside className="hidden w-[220px] shrink-0 overflow-y-auto border-r border-line-soft bg-paper-deep/45 px-3 py-4 md:block">
            <p className="mb-2 px-2 text-[11px] font-semibold tracking-wider text-ink-400">
              章节顺序
            </p>
            <nav aria-label="成文目录" className="space-y-0.5">
              {assembled.sections.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => scrollToSection(sec.id)}
                  style={{ paddingLeft: `${8 + Math.max(0, sec.headingLevel - 2) * 12}px` }}
                  className="flex w-full items-center justify-between gap-1.5 rounded-lg py-1.5 pr-2 text-left text-[12px] text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
                >
                  <span className="truncate">{sec.title}</span>
                  <span className="shrink-0 font-mono text-[10.5px] text-ink-400">
                    {sec.entries.length}
                  </span>
                </button>
              ))}
            </nav>
          </aside>
        ) : null}

        <div className="flex-1 overflow-y-auto px-5 py-8 sm:px-10">
          {assembled.totalCards === 0 ? (
            <div className="mx-auto max-w-md py-16">
              <EmptyState
                icon={<Icon name="bookOpen" className="h-6 w-6" />}
                title="这个视图里还没有可拼装的卡片"
                description="先切回画布放入几张卡片，再一键切换「成文」即可连贯通读与导出。"
                action={
                  <Button variant="solid" size="sm" onClick={() => actions.setViewDisplayMode('canvas')}>
                    返回画布
                  </Button>
                }
              />
            </div>
          ) : (
            <article className="mx-auto max-w-[740px] rounded-2xl border border-line-soft bg-surface px-8 py-10 shadow-card sm:px-12">
              <header className="border-b border-line-soft pb-6">
                <h1 className="text-[26px] font-bold tracking-[-0.02em] text-ink-950">
                  {assembled.title}
                </h1>
                <p className="mt-2 text-[12.5px] text-ink-400">
                  {assembled.subtitle} · {assembled.totalCards} 张卡片 · 约 {assembled.totalChars} 字
                </p>
              </header>

              <div className="mt-8 space-y-10">
                {assembled.sections.map((sec) => (
                  <section
                    key={sec.id}
                    ref={(node) => {
                      if (node) sectionRefs.current.set(sec.id, node);
                      else sectionRefs.current.delete(sec.id);
                    }}
                    className="scroll-mt-6 space-y-5"
                  >
                    <div className="flex items-baseline justify-between gap-3 border-b border-line-soft/80 pb-2">
                      <h2
                        className={cn(
                          'font-semibold tracking-[-0.015em] text-ink-900',
                          sec.headingLevel <= 2
                            ? 'text-[19px]'
                            : sec.headingLevel === 3
                              ? 'text-[16.5px]'
                              : 'text-[15px]',
                        )}
                      >
                        {sec.title}
                      </h2>
                      {sec.badge ? (
                        <span className="shrink-0 rounded-md bg-paper-deep px-2 py-0.5 font-mono text-[11px] text-ink-500">
                          {sec.badge}
                        </span>
                      ) : null}
                    </div>

                    {sec.entries.length === 0 ? (
                      <p className="text-[12.5px] italic text-ink-300">（本节暂无卡片）</p>
                    ) : (
                      <div className="space-y-6">
                        {sec.entries.map((entry) => {
                          const { card } = entry;
                          const isEditing = editingCardId === card.id;
                          const title = cardTitleOf(card);
                          const complex = hasComplexBlocks(card);

                          return (
                            <div
                              key={entry.item.id}
                              className="group relative rounded-xl border border-transparent px-3 py-2.5 -mx-3 transition-colors hover:border-line-soft hover:bg-paper/45"
                            >
                              {/* 卡片段落操作条（悬停显现） */}
                              <div className="mb-1.5 flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {entry.done !== undefined ? (
                                    <span className="text-[13px]" aria-hidden="true">
                                      {entry.done ? '✅' : '☐'}
                                    </span>
                                  ) : null}
                                  <span className="truncate text-[11.5px] font-medium text-ink-400">
                                    {title}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                  {isNoteCard(card) && !complex ? (
                                    <button
                                      type="button"
                                      onClick={() => startInlineEdit(card)}
                                      className="press rounded-md px-2 py-0.5 text-[11px] font-medium text-ink-600 hover:bg-black/[0.06] hover:text-ink-950"
                                    >
                                      就地修改
                                    </button>
                                  ) : null}
                                  <button
                                    type="button"
                                    onClick={() => actions.openEditor(card.id, 'peek')}
                                    className="press rounded-md px-2 py-0.5 text-[11px] font-medium text-accent-700 hover:bg-accent-50"
                                  >
                                    侧栏精编
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => actions.setViewDisplayMode('canvas')}
                                    className="press rounded-md px-2 py-0.5 text-[11px] text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
                                  >
                                    回画布
                                  </button>
                                </div>
                              </div>

                              {isEditing ? (
                                <div className="space-y-2 rounded-lg border border-accent-300 bg-surface p-3 shadow-hairline">
                                  <textarea
                                    autoFocus
                                    value={draftText}
                                    onChange={(e) => setDraftText(e.target.value)}
                                    onKeyDown={(e) => {
                                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                        e.preventDefault();
                                        commitInlineEdit(card.id);
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        setEditingCardId(null);
                                      }
                                    }}
                                    rows={Math.max(4, Math.min(18, draftText.split('\n').length + 1))}
                                    className="w-full resize-y bg-transparent font-sans text-[14px] leading-relaxed text-ink-900 outline-none"
                                  />
                                  <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2">
                                    <span className="text-[11px] text-ink-400">
                                      修改会直接写回原卡片 · Ctrl/⌘+Enter 保存 · Esc 取消
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      <Button
                                        variant="ghost"
                                        size="xs"
                                        onClick={() => setEditingCardId(null)}
                                      >
                                        取消
                                      </Button>
                                      <Button
                                        variant="solid"
                                        size="xs"
                                        onClick={() => commitInlineEdit(card.id)}
                                      >
                                        保存回写
                                      </Button>
                                    </div>
                                  </div>
                                </div>
                              ) : isNoteCard(card) ? (
                                <div
                                  onDoubleClick={() => startInlineEdit(card)}
                                  title="双击就地编辑（含手写/表格等复杂块将在侧栏打开）"
                                  className="cursor-text"
                                >
                                  <RichText doc={card.payload.doc} />
                                </div>
                              ) : (
                                <div className="rounded-xl border border-line-soft bg-paper/60 p-4">
                                  <InteractiveWidget card={card} compact />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                ))}
              </div>
            </article>
          )}
        </div>
      </div>
    </div>
  );
}
