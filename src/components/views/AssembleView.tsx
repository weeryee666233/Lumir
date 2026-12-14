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
import { blockPlainText, markdownFromDoc, smartBlocksFromText } from '@/domain/richdoc';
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
  const [hideEmptySections, setHideEmptySections] = useState(true);
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [exportingDocx, setExportingDocx] = useState(false);

  const emptySectionCount = useMemo(
    () => assembled.sections.filter((sec) => sec.entries.length === 0).length,
    [assembled.sections],
  );
  const visibleSections = useMemo(() => {
    if (!hideEmptySections || assembled.totalCards === 0) return assembled.sections;
    return assembled.sections.filter((sec) => sec.entries.length > 0);
  }, [assembled.sections, assembled.totalCards, hideEmptySections]);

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
    setActiveSectionId(sectionId);
    const el = sectionRefs.current.get(sectionId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const locateInCanvas = (entry: (typeof assembled.sections)[number]['entries'][number]) => {
    if (activeView.viewType === 'mindmap' && entry.item.parentItemId) {
      actions.selectViewNode(entry.item.parentItemId);
    } else if (activeView.viewType === 'board') {
      actions.setActiveBoardItem(entry.item.id);
    }
    if (activeView.viewType === 'pdf' && typeof entry.item.page === 'number') {
      actions.openView(activeView.id, {
        pdfPage: entry.item.page,
        highlightCardId: entry.card.id,
      });
      return;
    }
    actions.setViewDisplayMode('canvas');
  };

  return (
    <div className="@container flex min-h-0 flex-1 flex-col bg-paper">
      {/* 成文操作工具栏（窄屏自动折行、绝不重叠遮挡） */}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 border-b border-line-soft bg-surface/85 px-3 py-1.5 @[680px]:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setTocOpen((v) => !v)}
            title={tocOpen ? '收起章节目录' : '展开章节目录'}
            className={cn(
              'press inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium transition-colors',
              tocOpen ? 'bg-black/[0.06] text-ink-900' : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
            )}
          >
            <Icon name="list" className="h-3.5 w-3.5 shrink-0" />
            <span>目录</span>
          </button>
          <span className="hidden h-3.5 w-px bg-line @[760px]:inline-block" aria-hidden="true" />
          <span className="hidden truncate text-[12px] text-ink-500 @[760px]:inline">
            {visibleSections.length} 个章节 · {assembled.totalCards} 张卡片 · 约 {assembled.totalChars} 字
          </span>
          {emptySectionCount > 0 && assembled.totalCards > 0 ? (
            <button
              type="button"
              onClick={() => setHideEmptySections((v) => !v)}
              aria-pressed={hideEmptySections}
              title={hideEmptySections ? '点击展开全部空章节（含待补充的大纲节点）' : '点击隐藏暂无卡片的空章节，让成文更清爽'}
              className={cn(
                'press inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-medium transition-colors',
                hideEmptySections
                  ? 'bg-paper-deep text-ink-600 hover:bg-line-soft hover:text-ink-900'
                  : 'bg-accent-50 text-accent-700 hover:bg-accent-100',
              )}
            >
              <span>
                {hideEmptySections
                  ? `已隐藏 ${emptySectionCount} 空节 · 显示全部`
                  : `隐藏 ${emptySectionCount} 空节`}
              </span>
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button variant="soft" size="xs" onClick={handleSynthesizeNoteCard} className="whitespace-nowrap">
            <Icon name="file" className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden @[620px]:inline">合成新文档卡</span>
            <span className="@[620px]:hidden">合成卡片</span>
          </Button>
          <Button variant="outline" size="xs" onClick={() => void handleExportMd()} className="whitespace-nowrap">
            <Icon name="download" className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden @[560px]:inline">Markdown</span>
            <span className="@[560px]:hidden">MD</span>
          </Button>
          <Button
            variant="outline"
            size="xs"
            disabled={exportingDocx}
            onClick={() => void handleExportDocx()}
            className="whitespace-nowrap"
          >
            <Icon name="download" className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden @[620px]:inline">{exportingDocx ? '导出中…' : 'Word (.docx)'}</span>
            <span className="@[620px]:hidden">{exportingDocx ? '导出…' : 'Word'}</span>
          </Button>
          <Button variant="ghost" size="xs" onClick={handlePrint} title="打印或另存为 PDF" className="whitespace-nowrap">
            <Icon name="print" className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden @[620px]:inline">打印 / PDF</span>
          </Button>
        </div>
      </div>

      {/* 主体：左侧大纲目录 + 中央连续阅读稿纸 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {tocOpen && visibleSections.length > 0 ? (
          <aside className="hidden w-[228px] shrink-0 overflow-y-auto border-r border-line-soft bg-paper-deep/45 px-3 py-4 md:block">
            <p className="mb-2 px-2 text-[11px] font-semibold tracking-wider text-ink-400">
              章节顺序
            </p>
            <nav aria-label="成文目录" className="space-y-0.5">
              {visibleSections.map((sec) => {
                const depth = Math.max(0, sec.headingLevel - 2);
                const isActive = activeSectionId === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => scrollToSection(sec.id)}
                    style={{ paddingLeft: `${8 + depth * 14}px` }}
                    className={cn(
                      'flex w-full items-center justify-between gap-1.5 rounded-lg py-1.5 pr-2 text-left transition-colors',
                      depth === 0 ? 'text-[12.5px] font-medium' : 'text-[11.5px]',
                      isActive
                        ? 'bg-accent-50 font-semibold text-accent-700'
                        : sec.entries.length === 0
                          ? 'text-ink-400 hover:bg-black/[0.04] hover:text-ink-700'
                          : 'text-ink-600 hover:bg-black/[0.05] hover:text-ink-950',
                    )}
                  >
                    <span className="truncate">{sec.title}</span>
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-400">
                      {sec.entries.length}
                    </span>
                  </button>
                );
              })}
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
                {visibleSections.map((sec) => (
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
                          const firstBlock = isNoteCard(card) ? card.payload.doc.blocks[0] : undefined;
                          const headingRepeatsTitle =
                            Boolean(firstBlock && firstBlock.type === 'heading') &&
                            blockPlainText(firstBlock!).trim() === title.trim();

                          return (
                            <div
                              key={entry.item.id}
                              className="group relative rounded-xl border border-transparent px-3 py-2.5 -mx-3 transition-colors hover:border-line-soft hover:bg-paper/45"
                            >
                              {/* 卡片段落操作条（避免重复打印与正文首行 H1/H2 相同的标题，悬停浮现精准操作） */}
                              <div className="mb-1 flex min-h-[20px] items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {entry.done !== undefined ? (
                                    <span className="text-[13px]" aria-hidden="true">
                                      {entry.done ? '✅' : '☐'}
                                    </span>
                                  ) : null}
                                  {!headingRepeatsTitle ? (
                                    <span className="truncate text-[11.5px] font-medium text-ink-400">
                                      {title}
                                    </span>
                                  ) : (
                                    <span className="truncate text-[10.5px] text-ink-300 opacity-0 transition-opacity group-hover:opacity-100">
                                      卡片来源
                                    </span>
                                  )}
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
                                    {complex ? '侧栏编辑' : '侧栏精编'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => locateInCanvas(entry)}
                                    className="press rounded-md px-2 py-0.5 text-[11px] text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
                                  >
                                    回画布定位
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
