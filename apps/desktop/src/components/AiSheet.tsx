/**
 * 晶体对话（Crystal Companion）：一个入口，覆盖「聊着记 · 聊着理 · 伴随写 · 聊着找答 · 工作台全链路操作」。
 *
 * 交互与空间哲学：
 * - 手机（<760px）：暖纸质感可下拉关闭的底部抽屉，支持软键盘贴合；
 * - 平板 / 桌面（>=760px）：右侧伴随分栏（role="dialog"，非 aside），不遮死左侧卡片流与白板/导图/看板，
 *   应用提案卡时左侧工作台在你眼前实时落位；
 * - 持久化多会话聊天记录：支持查看/搜索/切换/重命名/删除历史会话，刷新与重启后完整保留；
 * - 对话是流态、卡片是固态：所有新建库/文件夹/视图、挂载卡片、视图编排、记与理均以可勾选微调、一键确认、单步撤销的「提案卡」呈现；
 * - 强溯源问答：AI 阅读过的卡片全部透明列出，回答里的 `[[card:id]]` 渲染为可点跳转胶囊。
 */

import { isModuleEnabled } from '@lumir/core/domain/modules';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AI_PROMPT_CATEGORY_LABELS,
  AI_PROVIDER_PRESETS,
  BUILTIN_AI_PROMPTS,
  addCustomAiPrompt,
  createEmptyThread,
  deleteChatThread,
  deleteCustomAiPrompt,
  deriveThreadTitle,
  filterAiPrompts,
  isProviderModeConfigured,
  loadChatThreads,
  loadCustomAiPrompts,
  providerDisplayName,
  providerPresetOf,
  renameChatThread,
  runCompanionTurn,
  saveChatThreads,
  saveCustomAiPrompts,
  setChatThreadArchived,
  upsertChatThread,
  type AiChatThread,
  type AiMentionRef,
  type AiPromptCategory,
  type AiPromptTemplate,
  type AiProposal,
  type AiScopeKind,
  type AiWorkspaceContext,
  type AppliedProposalRecord,
  type CompanionMessage,
  type CompanionTraceStep,
  type CraftCardProposal,
  type CreateCardsProposal,
  type MountCardsProposal,
  type OrganizeCardsProposal,
  type OrganizeViewProposal,
  type RetrievedCardRef,
  type TagOpsProposal,
  type UpdateCardsProposal,
  type WorkspaceOpsProposal,
} from '@lumir/core/ai';
import {
  AI_THREADS_SYNC_EVENT,
  EDITOR_INSERT_MARKDOWN_EVENT,
  OPEN_AI_GARDENER_EVENT,
  PDF_JUMP_PAGE_EVENT,
  type EditorInsertMarkdownDetail,
  type OpenAiGardenerDetail,
  type PdfJumpPageDetail,
} from '@/app/events';
import { useApp } from '@/app/store';
import { TopbarSlot } from './desktop/TopbarSlot';
import { getAssetStore } from '@lumir/core/data/assets';
import { DEFAULT_AI_PREFS } from '@lumir/core/domain/migrate';
import { selectTagCounts } from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID, VIEW_TYPE_LABELS, cardLabel, type AiProviderMode } from '@lumir/core/domain/types';
import { writeClipboard } from '@lumir/core/lib/clipboard';
import { extractStandaloneDisplayMath, matchDisplayEnvStart, splitMathSegments } from '@lumir/core/lib/math';
import { useI18n } from '@/i18n';
import { getActiveAiSheetActions } from '@/extension-host/registry';
import { Icon, type IconName } from './Icon';
import { MathFormula } from './MathFormula';
import { Sheet } from './Sheet';
import { cn } from './ui';

function useIsWideScreen(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 760 : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 760px)');
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return wide;
}

function nextMsgId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function formatRelativeTime(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp);
  const minute = 60_000;
  const hour = 3_600_000;
  const day = 86_400_000;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return '昨天';
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

// ---------------------------------------------------------------------------
// 轻量 Markdown + 溯源引用胶囊渲染（零重型依赖，支持代码块 / 有序列表 / 引用 / 胶囊）
// ---------------------------------------------------------------------------

const CITATION_RE = /\[\[(card|pdf):([^\]]+)\]\]/g;

function renderInlineNodes(
  text: string,
  cardTitleMap: Map<string, string>,
  onOpenCard: (cardId: string) => void,
  onClickTag: (tag: string) => void,
  keyPrefix: string,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(CITATION_RE.source, 'g');

  const pushFormatted = (segment: string, segKey: string) => {
    if (!segment) return;
    const mathSegs = splitMathSegments(segment, { skipInlineCode: true });
    mathSegs.forEach((mSeg, mIdx) => {
      if (mSeg.kind === 'inline') {
        parts.push(<MathFormula key={`${segKey}_mi_${mIdx}`} latex={mSeg.content} />);
        return;
      }
      if (mSeg.kind === 'display') {
        parts.push(<MathFormula key={`${segKey}_md_${mIdx}`} latex={mSeg.content} display />);
        return;
      }
      const tokens = mSeg.content.split(
        /(\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*|`[^`]+`|(?<![\w#&/])#[\p{L}\p{N}_-]{1,24})/gu,
      );
      tokens.forEach((token, idx) => {
        if (!token) return;
        const tokKey = `${segKey}_${mIdx}_${idx}`;
        if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
          parts.push(
            <strong key={`${tokKey}_b`} className="font-semibold text-ink-900">
              {token.slice(2, -2)}
            </strong>,
          );
        } else if (token.startsWith('~~') && token.endsWith('~~') && token.length > 4) {
          parts.push(
            <del key={`${tokKey}_del`} className="text-ink-400 line-through">
              {token.slice(2, -2)}
            </del>,
          );
        } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
          parts.push(
            <em key={`${tokKey}_em`} className="italic text-ink-700">
              {token.slice(1, -1)}
            </em>,
          );
        } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
          parts.push(
            <code
              key={`${tokKey}_c`}
              className="rounded bg-paper-deep px-1 py-0.5 font-mono text-[12px] text-ink-700"
            >
              {token.slice(1, -1)}
            </code>,
          );
        } else if (token.startsWith('#') && token.length > 1 && !/^#\d+$/.test(token)) {
          const tag = token.slice(1);
          parts.push(
            <button
              key={`${tokKey}_t`}
              type="button"
              onClick={() => onClickTag(tag)}
              title={`按标签 #${tag} 筛选`}
              className="press mx-0.5 inline-flex items-center rounded bg-accent-50 px-1 py-0.5 text-[12px] font-medium text-accent-700 hover:bg-accent-100"
            >
              #{tag}
            </button>,
          );
        } else {
          parts.push(token);
        }
      });
    });
  };

  let citeIndex = 0;
  while ((match = regex.exec(text)) !== null) {
    pushFormatted(text.slice(lastIdx, match.index), `${keyPrefix}_s_${citeIndex}`);
    const kind = match[1];
    const targetVal = match[2].trim();
    citeIndex += 1;
    if (kind === 'pdf') {
      const pageNum = Math.max(1, parseInt(targetVal, 10) || 1);
      parts.push(
        <button
          key={`${keyPrefix}_pdf_${citeIndex}_${pageNum}`}
          type="button"
          onClick={() => {
            window.dispatchEvent(
              new CustomEvent<PdfJumpPageDetail>(PDF_JUMP_PAGE_EVENT, {
                detail: { page: pageNum },
              }),
            );
          }}
          title={`跳转到 PDF 第 ${pageNum} 页`}
          className="press mx-0.5 inline-flex items-center gap-1 rounded-md border border-rose-200/90 bg-rose-50/90 px-1.5 py-0.5 align-baseline font-mono text-[11.5px] font-semibold leading-tight text-rose-700 transition-colors hover:bg-rose-100"
        >
          <Icon name="pdf" className="h-3 w-3 shrink-0" />
          <span>P.{pageNum}</span>
        </button>,
      );
    } else {
      const cardId = targetVal;
      const title = cardTitleMap.get(cardId);
      parts.push(
        <button
          key={`${keyPrefix}_cite_${citeIndex}_${cardId}`}
          type="button"
          onClick={() => onOpenCard(cardId)}
          title={title ? `打开卡片：${title}` : `打开卡片 ${cardId}`}
          className="press mx-0.5 inline-flex max-w-[180px] items-center gap-1 rounded-md border border-accent-200/90 bg-accent-50/90 px-1.5 py-0.5 align-baseline text-[12px] font-medium leading-tight text-accent-700 transition-colors hover:bg-accent-100"
        >
          <Icon name="arrowUpRight" className="h-3 w-3 shrink-0" />
          <span className="truncate">{title || '查看卡片'}</span>
        </button>,
      );
    }
    lastIdx = match.index + match[0].length;
  }

  pushFormatted(text.slice(lastIdx), `${keyPrefix}_tail`);
  return parts;
}

function parseMarkdownTable(lines: string[]): { headers: string[]; rows: string[][] } | null {
  if (lines.length < 2) return null;
  const splitRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  const sep = splitRow(lines[1]);
  if (sep.length === 0 || !sep.every((cell) => /^:?-{2,}:?$/.test(cell))) return null;
  const headers = splitRow(lines[0]);
  const rows = lines.slice(2).map(splitRow);
  return { headers, rows };
}

function CodeBlockCard({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);
  return (
    <div className="overflow-hidden rounded-xl border border-line-soft bg-paper-deep/90">
      <div className="flex items-center justify-between border-b border-line-soft/80 px-2.5 py-1 text-[10px] text-ink-400">
        <span className="font-mono uppercase">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => {
            void writeClipboard(code)
              .then(() => {
                setCopied(true);
                if (timerRef.current !== null) window.clearTimeout(timerRef.current);
                timerRef.current = window.setTimeout(() => {
                  setCopied(false);
                  timerRef.current = null;
                }, 1500);
              })
              .catch(() => {});
          }}
          className="press inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
        >
          <Icon name={copied ? 'check' : 'copy'} className="h-3 w-3" />
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[12px] leading-relaxed text-ink-800">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MessageProse({
  content,
  cardTitleMap,
  onOpenCard,
  onClickTag,
}: {
  content: string;
  cardTitleMap: Map<string, string>;
  onOpenCard: (cardId: string) => void;
  onClickTag: (tag: string) => void;
}) {
  const blocks = useMemo(() => {
    const out: Array<
      | { kind: 'code'; code: string; lang?: string }
      | { kind: 'math'; latex: string }
      | { kind: 'table'; headers: string[]; rows: string[][] }
      | { kind: 'lines'; lines: string[] }
    > = [];
    const lines = content.split('\n');
    let inCode = false;
    let codeLang = '';
    let codeBuf: string[] = [];
    let textBuf: string[] = [];

    const flushText = () => {
      if (textBuf.length === 0) return;
      // 拆出连续 Markdown 表格段与块级公式段
      let i = 0;
      let plainBuf: string[] = [];
      const flushPlain = () => {
        if (plainBuf.length > 0) {
          out.push({ kind: 'lines', lines: plainBuf });
          plainBuf = [];
        }
      };
      while (i < textBuf.length) {
        const curLine = textBuf[i];

        // 1) 单行块级公式 `$$...$$` / `\[...\]` / `\begin{...}...\end{...}`
        const singleMath = extractStandaloneDisplayMath(curLine);
        if (singleMath) {
          flushPlain();
          out.push({ kind: 'math', latex: singleMath });
          i += 1;
          continue;
        }

        // 2) 多行 `$$ ... $$` 或 `\[ ... \]` 块级公式
        const trimmedLine = curLine.trim();
        const fenceSpec =
          trimmedLine.startsWith('$$')
            ? { closeRe: /^(.*?)\$\$\s*$/, firstRest: trimmedLine.slice(2).trim() }
            : trimmedLine.startsWith('\\[')
              ? { closeRe: /^(.*?)\\\]\s*$/, firstRest: trimmedLine.slice(2).trim() }
              : null;
        if (fenceSpec) {
          const bodyLines: string[] = [];
          if (fenceSpec.firstRest) bodyLines.push(fenceSpec.firstRest);
          let closedAt = -1;
          for (let j = i + 1; j < textBuf.length; j += 1) {
            const closeMatch = textBuf[j].match(fenceSpec.closeRe);
            if (closeMatch) {
              if (closeMatch[1].trim()) bodyLines.push(closeMatch[1]);
              closedAt = j;
              break;
            }
            bodyLines.push(textBuf[j]);
          }
          if (closedAt !== -1) {
            const latex = bodyLines.join('\n').trim();
            if (latex) {
              flushPlain();
              out.push({ kind: 'math', latex });
            }
            i = closedAt + 1;
            continue;
          }
        }

        // 3) 多行 `\begin{align|equation|...} ... \end{...}`
        const envName = matchDisplayEnvStart(curLine);
        if (envName) {
          const endNeedle = `\\end{${envName}}`;
          const envLines: string[] = [curLine];
          let closedAt = curLine.includes(endNeedle) ? i : -1;
          if (closedAt === -1) {
            for (let j = i + 1; j < textBuf.length; j += 1) {
              envLines.push(textBuf[j]);
              if (textBuf[j].includes(endNeedle)) {
                closedAt = j;
                break;
              }
            }
          }
          if (closedAt !== -1) {
            flushPlain();
            out.push({ kind: 'math', latex: envLines.join('\n').trim() });
            i = closedAt + 1;
            continue;
          }
        }

        if (curLine.trim().startsWith('|') && i + 1 < textBuf.length && textBuf[i + 1].trim().startsWith('|')) {
          const tableLines: string[] = [];
          let j = i;
          while (j < textBuf.length && textBuf[j].trim().startsWith('|')) {
            tableLines.push(textBuf[j]);
            j += 1;
          }
          const parsed = parseMarkdownTable(tableLines);
          if (parsed) {
            flushPlain();
            out.push({ kind: 'table', headers: parsed.headers, rows: parsed.rows });
            i = j;
            continue;
          }
        }
        plainBuf.push(curLine);
        i += 1;
      }
      flushPlain();
      textBuf = [];
    };

    for (const raw of lines) {
      const trimmedStart = raw.trimStart();
      if (trimmedStart.startsWith('```')) {
        if (inCode) {
          out.push({ kind: 'code', code: codeBuf.join('\n'), ...(codeLang ? { lang: codeLang } : {}) });
          codeBuf = [];
          codeLang = '';
          inCode = false;
        } else {
          flushText();
          codeLang = trimmedStart.slice(3).trim().slice(0, 16);
          inCode = true;
        }
        continue;
      }
      if (inCode) codeBuf.push(raw);
      else textBuf.push(raw);
    }
    if (inCode && codeBuf.length > 0) {
      out.push({ kind: 'code', code: codeBuf.join('\n'), ...(codeLang ? { lang: codeLang } : {}) });
    }
    flushText();
    return out;
  }, [content]);

  return (
    <div className="space-y-1.5 text-body leading-relaxed text-ink-800">
      {blocks.map((block, bIdx) => {
        if (block.kind === 'code') {
          return <CodeBlockCard key={`code_${bIdx}`} code={block.code} lang={block.lang} />;
        }
        if (block.kind === 'math') {
          return (
            <div
              key={`math_${bIdx}`}
              className="rounded-xl border border-line-soft bg-paper/65 px-3 py-1.5"
            >
              <MathFormula latex={block.latex} display className="my-0 py-0.5" />
            </div>
          );
        }
        if (block.kind === 'table') {
          return (
            <div key={`tbl_${bIdx}`} className="overflow-x-auto rounded-xl border border-line-soft bg-paper/50">
              <table className="w-full border-collapse text-left text-micro">
                <thead>
                  <tr className="border-b border-line bg-paper-deep/70 text-ink-600">
                    {block.headers.map((h, hIdx) => (
                      <th key={hIdx} className="px-2.5 py-1.5 font-semibold">
                        {renderInlineNodes(h, cardTitleMap, onOpenCard, onClickTag, `th_${bIdx}_${hIdx}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft text-ink-700">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-2.5 py-1.5">
                          {renderInlineNodes(cell, cardTitleMap, onOpenCard, onClickTag, `td_${bIdx}_${rIdx}_${cIdx}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <div key={`txt_${bIdx}`} className="space-y-1.5">
            {block.lines.map((rawLine, idx) => {
              const line = rawLine.trimEnd();
              if (!line.trim()) return <div key={idx} className="h-1" />;
              if (/^[-*_]{3,}$/.test(line.trim())) {
                return <hr key={idx} className="my-2 border-line-soft" />;
              }
              if (line.startsWith('> ')) {
                return (
                  <p
                    key={idx}
                    className="min-w-0 border-l-2 border-accent-300 pl-2.5 text-caption leading-relaxed text-ink-500 break-words [overflow-wrap:anywhere]"
                  >
                    {renderInlineNodes(line.slice(2), cardTitleMap, onOpenCard, onClickTag, `q_${bIdx}_${idx}`)}
                  </p>
                );
              }
              if (/^#{1,3}\s+/.test(line)) {
                return (
                  <p key={idx} className="min-w-0 pt-0.5 text-body-lg font-semibold text-ink-900 break-words [overflow-wrap:anywhere]">
                    {renderInlineNodes(line.replace(/^#{1,3}\s+/, ''), cardTitleMap, onOpenCard, onClickTag, `h_${bIdx}_${idx}`)}
                  </p>
                );
              }
              const taskMatch = line.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
              if (taskMatch) {
                const done = taskMatch[1].toLowerCase() === 'x';
                return (
                  <div key={idx} className="flex min-w-0 items-start gap-1.5 pl-0.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'mt-1 grid h-3.5 w-3.5 shrink-0 place-items-center rounded border text-[9px]',
                        done
                          ? 'border-jade-500 bg-jade-500 text-white'
                          : 'border-line-strong bg-surface text-transparent',
                      )}
                    >
                      ✓
                    </span>
                    <p className={cn('min-w-0 flex-1 break-words [overflow-wrap:anywhere]', done && 'text-ink-400 line-through')}>
                      {renderInlineNodes(taskMatch[2], cardTitleMap, onOpenCard, onClickTag, `chk_${bIdx}_${idx}`)}
                    </p>
                  </div>
                );
              }
              if (/^[-*•]\s+/.test(line)) {
                return (
                  <div key={idx} className="flex min-w-0 items-start gap-1.5 pl-0.5">
                    <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-ink-400" aria-hidden="true" />
                    <p className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                      {renderInlineNodes(line.replace(/^[-*•]\s+/, ''), cardTitleMap, onOpenCard, onClickTag, `li_${bIdx}_${idx}`)}
                    </p>
                  </div>
                );
              }
              const ordered = line.match(/^(\d+)[.、]\s+(.*)$/);
              if (ordered) {
                return (
                  <div key={idx} className="flex min-w-0 items-start gap-1.5 pl-0.5">
                    <span className="shrink-0 font-mono text-caption font-medium text-ink-400">
                      {ordered[1]}.
                    </span>
                    <p className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                      {renderInlineNodes(ordered[2], cardTitleMap, onOpenCard, onClickTag, `ol_${bIdx}_${idx}`)}
                    </p>
                  </div>
                );
              }
              return (
                <p key={idx} className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {renderInlineNodes(line, cardTitleMap, onOpenCard, onClickTag, `p_${bIdx}_${idx}`)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 提案卡渲染（可勾选微调 · 一键原子执行 · 单步撤销 · 执行后直达目标）
// ---------------------------------------------------------------------------

function proposalIcon(kind: AiProposal['kind']): IconName {
  switch (kind) {
    case 'create_cards':
      return 'plus';
    case 'organize_cards':
      return 'folderMove';
    case 'workspace_ops':
      return 'library';
    case 'mount_cards':
      return 'pinView';
    case 'update_cards':
      return 'tag';
    case 'tag_ops':
      return 'tag';
    case 'organize_view':
      return 'layers';
    case 'craft_card':
      return 'sparkle';
  }
}

function isSelectableProposal(proposal: AiProposal): boolean {
  return (
    proposal.kind === 'create_cards' ||
    proposal.kind === 'organize_cards' ||
    proposal.kind === 'workspace_ops' ||
    proposal.kind === 'mount_cards' ||
    proposal.kind === 'update_cards' ||
    proposal.kind === 'tag_ops'
  );
}

function ProposalCard({
  proposal,
  appliedRecord,
  onApply,
  onOpenCard,
  onNavigateTarget,
}: {
  proposal: AiProposal;
  appliedRecord?: AppliedProposalRecord;
  onApply: (proposal: AiProposal, selectedIds?: string[]) => void;
  onOpenCard: (cardId: string) => void;
  onNavigateTarget: (record: AppliedProposalRecord) => void;
}) {
  const { state, actions } = useApp();
  const libMap = useMemo(() => new Map(state.db.libraries.map((l) => [l.id, l])), [state.db.libraries]);
  const cardMap = useMemo(() => new Map(state.db.cards.map((c) => [c.id, c])), [state.db.cards]);
  const viewMap = useMemo(() => new Map(state.db.views.map((v) => [v.id, v])), [state.db.views]);
  const tagCountMap = useMemo(
    () => new Map(selectTagCounts(state.db).map((t) => [t.tag, t.count])),
    [state.db],
  );

  const initialChecked = useMemo(() => {
    if (proposal.kind === 'create_cards') return proposal.cards.map((c) => c.id);
    if (proposal.kind === 'organize_cards') return proposal.moves.map((m) => m.cardId);
    if (proposal.kind === 'workspace_ops') return proposal.ops.map((o) => o.id);
    if (proposal.kind === 'mount_cards') return proposal.mounts.map((m) => m.id);
    if (proposal.kind === 'update_cards') return proposal.updates.map((u) => u.id);
    if (proposal.kind === 'tag_ops') return proposal.ops.map((o) => o.id);
    return [];
  }, [proposal]);

  const [checkedIds, setCheckedIds] = useState<string[]>(initialChecked);
  useEffect(() => {
    setCheckedIds(initialChecked);
  }, [initialChecked]);

  const toggleCheck = (id: string) => {
    if (appliedRecord) return;
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const targetLabel = (
    libraryId: string,
    folderId?: string | null,
    newFolderTitle?: string,
    newLibraryTitle?: string,
  ) => {
    const libText = newLibraryTitle
      ? `+新库「${newLibraryTitle}」`
      : (() => {
          const lib = libMap.get(libraryId);
          return lib ? `${lib.icon} ${lib.title}` : '收集箱';
        })();
    const lib = !newLibraryTitle ? libMap.get(libraryId) : undefined;
    const folder = folderId ? lib?.folders?.find((f) => f.id === folderId)?.title : null;
    if (folder) return `${libText} · ${folder}`;
    if (newFolderTitle) return `${libText} · +${newFolderTitle}`;
    return libText;
  };

  const isApplied = Boolean(appliedRecord);
  const selectable = isSelectableProposal(proposal);
  const canNavigate = Boolean(
    appliedRecord &&
      (appliedRecord.affectedViewId ||
        appliedRecord.affectedLibraryId ||
        (appliedRecord.createdCardIds && appliedRecord.createdCardIds.length > 0)),
  );

  const actionButtonText =
    proposal.kind === 'create_cards'
      ? `结晶入库 (${checkedIds.length})`
      : proposal.kind === 'organize_cards'
        ? `确认归库 (${checkedIds.length})`
        : proposal.kind === 'workspace_ops'
          ? `确认执行 (${checkedIds.length})`
          : proposal.kind === 'mount_cards'
            ? `确认挂载 (${checkedIds.length})`
            : proposal.kind === 'update_cards'
              ? `确认更新 (${checkedIds.length})`
              : proposal.kind === 'tag_ops'
                ? `确认整理 (${checkedIds.length})`
                : proposal.kind === 'organize_view'
                  ? '应用到视图'
                  : '生成并存入库中';

  const allChecked = initialChecked.length > 0 && checkedIds.length === initialChecked.length;

  return (
    <div
      data-ai-proposal={proposal.kind}
      className={cn(
        'mt-2.5 overflow-hidden rounded-xl border transition-colors',
        isApplied ? 'border-jade-200 bg-jade-50/40' : 'border-accent-200/80 bg-paper/75',
      )}
    >
      <div className="flex items-start justify-between gap-2 border-b border-line-soft/80 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Icon
              name={proposalIcon(proposal.kind)}
              className={cn('h-3.5 w-3.5 shrink-0', isApplied ? 'text-jade-600' : 'text-accent-600')}
            />
            <span className="truncate text-caption font-semibold text-ink-900">{proposal.title}</span>
          </div>
          {proposal.summary ? (
            <p className="mt-0.5 text-micro leading-snug text-ink-500">{proposal.summary}</p>
          ) : null}
        </div>
        {isApplied ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-jade-100 px-2 py-0.5 text-micro font-medium text-jade-700">
            <Icon name="check" className="h-3 w-3" strokeWidth={2.5} />
            已应用
          </span>
        ) : selectable && initialChecked.length >= 3 ? (
          <button
            type="button"
            onClick={() => setCheckedIds(allChecked ? [] : initialChecked)}
            className="press shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
          >
            {allChecked ? '全不选' : '全选'}
          </button>
        ) : null}
      </div>

      {/* 子项预览 */}
      <div className="divide-y divide-line-soft/70 px-3 py-1">
        {proposal.kind === 'workspace_ops' ? (
          <WorkspaceOpsPreview
            proposal={proposal}
            checkedIds={checkedIds}
            disabled={isApplied}
            onToggle={toggleCheck}
            libMap={libMap}
            viewMap={viewMap}
          />
        ) : proposal.kind === 'mount_cards' ? (
          <MountCardsPreview
            proposal={proposal}
            checkedIds={checkedIds}
            disabled={isApplied}
            onToggle={toggleCheck}
            cardMap={cardMap}
            viewMap={viewMap}
            onOpenCard={onOpenCard}
          />
        ) : proposal.kind === 'update_cards' ? (
          <UpdateCardsPreview
            proposal={proposal}
            checkedIds={checkedIds}
            disabled={isApplied}
            onToggle={toggleCheck}
            cardMap={cardMap}
            onOpenCard={onOpenCard}
          />
        ) : proposal.kind === 'tag_ops' ? (
          <TagOpsPreview
            proposal={proposal}
            checkedIds={checkedIds}
            disabled={isApplied}
            onToggle={toggleCheck}
            tagCountMap={tagCountMap}
          />
        ) : proposal.kind === 'create_cards' ? (
          <CreateCardsPreview
            proposal={proposal}
            checkedIds={checkedIds}
            disabled={isApplied}
            onToggle={toggleCheck}
            targetLabel={targetLabel}
            viewMap={viewMap}
          />
        ) : proposal.kind === 'organize_cards' ? (
          <OrganizeCardsPreview
            proposal={proposal}
            checkedIds={checkedIds}
            disabled={isApplied}
            onToggle={toggleCheck}
            cardMap={cardMap}
            targetLabel={targetLabel}
            onOpenCard={onOpenCard}
          />
        ) : proposal.kind === 'organize_view' ? (
          <OrganizeViewPreview proposal={proposal} viewMap={viewMap} cardMap={cardMap} />
        ) : (
          <CraftCardPreview proposal={proposal} />
        )}
      </div>

      {/* 确认按钮栏 */}
      <div className="flex items-center justify-between gap-2 border-t border-line-soft/80 bg-surface/70 px-3 py-2">
        <span className="min-w-0 truncate text-micro text-ink-400">
          {appliedRecord ? appliedRecord.summary : '确认后原子生效，支持撤销'}
        </span>
        {!isApplied ? (
          <button
            type="button"
            disabled={selectable && checkedIds.length === 0}
            onClick={() => onApply(proposal, selectable ? checkedIds : undefined)}
            data-ai-apply-proposal="true"
            className="press inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-accent-600 px-3 text-caption font-medium text-white shadow-hairline transition-colors hover:bg-accent-700 disabled:opacity-35"
          >
            <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.4} />
            {actionButtonText}
          </button>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            {state.history.length > 0 ? (
              <button
                type="button"
                onClick={actions.undo}
                className="press inline-flex h-7 items-center gap-1 rounded-lg px-2 text-micro font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
              >
                <Icon name="undo" className="h-3 w-3" />
                撤销
              </button>
            ) : null}
            {canNavigate && appliedRecord ? (
              <button
                type="button"
                onClick={() => onNavigateTarget(appliedRecord)}
                className="press inline-flex h-7 items-center gap-1 rounded-lg border border-jade-300 bg-surface px-2.5 text-micro font-medium text-jade-700 transition-colors hover:bg-jade-50"
              >
                <span>前往查看</span>
                <Icon name="arrowUpRight" className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function WorkspaceOpsPreview({
  proposal,
  checkedIds,
  disabled,
  onToggle,
  libMap,
  viewMap,
}: {
  proposal: WorkspaceOpsProposal;
  checkedIds: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
  libMap: Map<string, ReturnType<typeof useApp>['state']['db']['libraries'][number]>;
  viewMap: Map<string, ReturnType<typeof useApp>['state']['db']['views'][number]>;
}) {
  const describeOp = (op: WorkspaceOpsProposal['ops'][number]): { badge: string; title: string; detail?: string; danger?: boolean } => {
    switch (op.op) {
      case 'create_library': {
        const extras: string[] = [];
        if (op.folders?.length) extras.push(`文件夹: ${op.folders.join(' / ')}`);
        if (op.views?.length) extras.push(`附加视图: ${op.views.map((v) => v.title).join(' / ')}`);
        return {
          badge: '新建主库',
          title: `${op.icon ?? '📚'} ${op.title}`,
          detail: extras.length > 0 ? extras.join(' · ') : '自动带默认白板与导图',
        };
      }
      case 'rename_library': {
        const old = libMap.get(op.libraryId)?.title ?? op.libraryId;
        return { badge: '重命名库', title: `${old} → ${op.title}` };
      }
      case 'create_folder': {
        const libName = op.libraryId ? libMap.get(op.libraryId)?.title : op.libraryTitle;
        return { badge: '新建文件夹', title: op.title, detail: libName ? `归属主库「${libName}」` : undefined };
      }
      case 'rename_folder': {
        const lib = libMap.get(op.libraryId);
        const old = lib?.folders?.find((f) => f.id === op.folderId)?.title ?? op.folderId;
        return { badge: '重命名文件夹', title: `${old} → ${op.title}` };
      }
      case 'delete_folder': {
        const lib = libMap.get(op.libraryId);
        const old = lib?.folders?.find((f) => f.id === op.folderId)?.title ?? op.folderId;
        return { badge: '删除文件夹', title: old, detail: '卡片保留在主库中', danger: true };
      }
      case 'create_view': {
        const libName = op.libraryId ? libMap.get(op.libraryId)?.title : op.libraryTitle;
        const typeLabel = VIEW_TYPE_LABELS[op.viewType];
        const parts: string[] = [];
        if (libName) parts.push(`主库「${libName}」`);
        if (op.columns?.length) parts.push(`列: ${op.columns.join('/')}`);
        if (op.todoColumns?.length) parts.push(`待办列: ${op.todoColumns.join('/')}`);
        return {
          badge: `新建${typeLabel}`,
          title: op.title,
          detail: parts.join(' · ') || undefined,
        };
      }
      case 'rename_view': {
        const old = viewMap.get(op.viewId)?.title ?? op.viewId;
        return { badge: '重命名视图', title: `${old} → ${op.title}` };
      }
      case 'delete_view': {
        const old = viewMap.get(op.viewId)?.title ?? op.viewId;
        return { badge: '删除视图', title: old, detail: '卡片本体保留在主库', danger: true };
      }
      case 'board_to_mindmap': {
        const src = viewMap.get(op.viewId)?.title ?? op.viewId;
        return { badge: '白板→导图', title: `从「${src}」生成导图骨架` };
      }
      case 'mindmap_to_board': {
        const src = viewMap.get(op.viewId)?.title ?? op.viewId;
        return { badge: '导图→白板', title: `将「${src}」平铺为白板分区` };
      }
    }
  };

  return (
    <>
      {proposal.ops.map((op) => {
        const checked = checkedIds.includes(op.id);
        const info = describeOp(op);
        return (
          <label
            key={op.id}
            className={cn('flex cursor-pointer items-start gap-2 py-2', disabled && 'cursor-default opacity-75')}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => onToggle(op.id)}
              className="mt-1 h-4 w-4 shrink-0 rounded accent-accent-600"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    'rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                    info.danger ? 'bg-rose-50 text-rose-700' : 'bg-accent-50 text-accent-700',
                  )}
                >
                  {info.badge}
                </span>
                <span className="truncate text-caption font-medium text-ink-800">{info.title}</span>
              </div>
              {info.detail ? <p className="mt-0.5 text-micro text-ink-400">{info.detail}</p> : null}
            </div>
          </label>
        );
      })}
    </>
  );
}

function MountCardsPreview({
  proposal,
  checkedIds,
  disabled,
  onToggle,
  cardMap,
  viewMap,
  onOpenCard,
}: {
  proposal: MountCardsProposal;
  checkedIds: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
  cardMap: Map<string, ReturnType<typeof useApp>['state']['db']['cards'][number]>;
  viewMap: Map<string, ReturnType<typeof useApp>['state']['db']['views'][number]>;
  onOpenCard: (cardId: string) => void;
}) {
  return (
    <>
      {proposal.mounts.map((m) => {
        const checked = checkedIds.includes(m.id);
        const card = cardMap.get(m.cardId);
        const view = viewMap.get(m.viewId);
        const title = card ? cardLabel(card) : m.cardId;
        const targetSub = m.sectionTitle
          ? ` · 分区「${m.sectionTitle}」`
          : m.branchTitle
            ? ` · 分支「${m.branchTitle}」`
            : m.columnKey
              ? ` · 列「${m.columnKey}」`
              : '';
        return (
          <div key={m.id} className="flex items-start gap-2 py-2">
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => onToggle(m.id)}
              className="mt-1 h-4 w-4 shrink-0 rounded accent-accent-600"
              aria-label={`选择挂载：${title}`}
            />
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => onOpenCard(m.cardId)}
                className="block max-w-full truncate text-left text-caption font-medium text-ink-800 hover:text-accent-600"
              >
                {title}
              </button>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className={cn(
                    'rounded-md px-1.5 py-0.5 font-medium',
                    m.action === 'unmount' ? 'bg-amber-50 text-amber-800' : 'bg-accent-50 text-accent-700',
                  )}
                >
                  {m.action === 'unmount' ? '移出' : '→'} {view ? `${VIEW_TYPE_LABELS[view.viewType]}「${view.title}」` : m.viewId}
                  {m.action === 'mount' ? targetSub : ''}
                </span>
                {m.reason ? <span className="text-ink-400">{m.reason}</span> : null}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}

function UpdateCardsPreview({
  proposal,
  checkedIds,
  disabled,
  onToggle,
  cardMap,
  onOpenCard,
}: {
  proposal: UpdateCardsProposal;
  checkedIds: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
  cardMap: Map<string, ReturnType<typeof useApp>['state']['db']['cards'][number]>;
  onOpenCard: (cardId: string) => void;
}) {
  return (
    <>
      {proposal.updates.map((upd) => {
        const checked = checkedIds.includes(upd.id);
        const card = cardMap.get(upd.cardId);
        const title = card ? cardLabel(card) : upd.cardId;
        return (
          <div key={upd.id} className="flex items-start gap-2 py-2">
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => onToggle(upd.id)}
              className="mt-1 h-4 w-4 shrink-0 rounded accent-accent-600"
              aria-label={`选择更新：${title}`}
            />
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => onOpenCard(upd.cardId)}
                className="block max-w-full truncate text-left text-caption font-medium text-ink-800 hover:text-accent-600"
              >
                {title}
              </button>
              <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                {upd.pinned === true ? (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">置顶</span>
                ) : upd.pinned === false ? (
                  <span className="rounded bg-paper-deep px-1.5 py-0.5 text-ink-500">取消置顶</span>
                ) : null}
                {upd.addTags?.map((tag) => (
                  <span key={`add_${tag}`} className="rounded bg-accent-50 px-1.5 py-0.5 font-medium text-accent-700">
                    +#{tag}
                  </span>
                ))}
                {upd.removeTags?.map((tag) => (
                  <span key={`rem_${tag}`} className="rounded bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700 line-through">
                    #{tag}
                  </span>
                ))}
                {upd.reason ? <span className="text-ink-400">{upd.reason}</span> : null}
              </div>
              {upd.appendMarkdown ? (
                <p className="mt-1 line-clamp-2 rounded bg-surface px-2 py-1 text-micro text-ink-500">
                  + {upd.appendMarkdown}
                </p>
              ) : null}
            </div>
          </div>
        );
      })}
    </>
  );
}

function TagOpsPreview({
  proposal,
  checkedIds,
  disabled,
  onToggle,
  tagCountMap,
}: {
  proposal: TagOpsProposal;
  checkedIds: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
  tagCountMap: Map<string, number>;
}) {
  return (
    <>
      {proposal.ops.map((op) => {
        const checked = checkedIds.includes(op.id);
        const isRename = op.op === 'rename_tag';
        const isMerge = isRename && tagCountMap.has(op.toTag);
        const affectedCount = tagCountMap.get(isRename ? op.fromTag : op.tag) ?? 0;
        return (
          <label
            key={op.id}
            className={cn('flex cursor-pointer items-start gap-2 py-2', disabled && 'cursor-default opacity-75')}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => onToggle(op.id)}
              className="mt-1 h-4 w-4 shrink-0 rounded accent-accent-600"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className={cn(
                    'rounded-md px-1.5 py-0.5 font-medium',
                    isRename ? 'bg-accent-50 text-accent-700' : 'bg-rose-50 text-rose-700',
                  )}
                >
                  {isRename ? (isMerge ? '合并标签' : '重命名') : '移除标签'}
                </span>
                <span className="font-medium text-ink-800">
                  {isRename ? `#${op.fromTag} → #${op.toTag}` : `#${op.tag}`}
                </span>
                {affectedCount > 0 ? (
                  <span className="font-mono text-ink-400">{affectedCount} 张卡</span>
                ) : null}
              </div>
              {op.reason ? <p className="mt-0.5 text-micro text-ink-400">{op.reason}</p> : null}
            </div>
          </label>
        );
      })}
    </>
  );
}

function CreateCardsPreview({
  proposal,
  checkedIds,
  disabled,
  onToggle,
  targetLabel,
  viewMap,
}: {
  proposal: CreateCardsProposal;
  checkedIds: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
  targetLabel: (libId: string, folderId?: string | null, newFolder?: string, newLib?: string) => string;
  viewMap: Map<string, ReturnType<typeof useApp>['state']['db']['views'][number]>;
}) {
  return (
    <>
      {proposal.cards.map((draft) => {
        const checked = checkedIds.includes(draft.id);
        const bodyPreview = draft.markdown
          .replace(/^#+\s+[^\n]*\n?/, '')
          .replace(/\s+/g, ' ')
          .trim();
        const mountView = draft.mountToViewId ? viewMap.get(draft.mountToViewId) : undefined;
        return (
          <label
            key={draft.id}
            className={cn(
              'flex cursor-pointer items-start gap-2 py-2',
              disabled && 'cursor-default opacity-75',
            )}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => onToggle(draft.id)}
              className="mt-1 h-4 w-4 shrink-0 rounded accent-accent-600"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-caption font-medium text-ink-800">{draft.title}</p>
              {bodyPreview ? (
                <p className="mt-0.5 line-clamp-2 text-micro text-ink-500">{bodyPreview}</p>
              ) : null}
              <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                <span className="inline-flex items-center rounded-md bg-paper-deep px-1.5 py-0.5 text-ink-500">
                  → {targetLabel(draft.targetLibraryId, draft.targetFolderId, draft.newFolderTitle, draft.newLibraryTitle)}
                </span>
                {mountView ? (
                  <span className="inline-flex items-center rounded-md bg-accent-50 px-1.5 py-0.5 text-accent-700">
                    + 挂载到「{mountView.title}」
                    {draft.columnKey
                      ? `(${draft.columnKey})`
                      : draft.sectionTitle
                        ? `(${draft.sectionTitle})`
                        : draft.branchTitle
                          ? `(${draft.branchTitle})`
                          : ''}
                  </span>
                ) : null}
              </div>
            </div>
          </label>
        );
      })}
    </>
  );
}

function OrganizeCardsPreview({
  proposal,
  checkedIds,
  disabled,
  onToggle,
  cardMap,
  targetLabel,
  onOpenCard,
}: {
  proposal: OrganizeCardsProposal;
  checkedIds: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
  cardMap: Map<string, ReturnType<typeof useApp>['state']['db']['cards'][number]>;
  targetLabel: (libId: string, folderId?: string | null, newFolder?: string, newLib?: string) => string;
  onOpenCard: (cardId: string) => void;
}) {
  return (
    <>
      {proposal.moves.map((move) => {
        const checked = checkedIds.includes(move.cardId);
        const card = cardMap.get(move.cardId);
        const title = card ? cardLabel(card) : move.cardId;
        return (
          <div key={move.cardId} className="flex items-start gap-2 py-2">
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => onToggle(move.cardId)}
              className="mt-1 h-4 w-4 shrink-0 rounded accent-accent-600"
              aria-label={`选择整理卡片：${title}`}
            />
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => onOpenCard(move.cardId)}
                className="block max-w-full truncate text-left text-caption font-medium text-ink-800 hover:text-accent-600"
              >
                {title}
              </button>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-md bg-accent-50 px-1.5 py-0.5 font-medium text-accent-700">
                  → {targetLabel(move.targetLibraryId, move.targetFolderId, move.newFolderTitle, move.newLibraryTitle)}
                </span>
                {move.reason ? <span className="text-ink-400">{move.reason}</span> : null}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}

function OrganizeViewPreview({
  proposal,
  viewMap,
  cardMap,
}: {
  proposal: OrganizeViewProposal;
  viewMap: Map<string, ReturnType<typeof useApp>['state']['db']['views'][number]>;
  cardMap: Map<string, ReturnType<typeof useApp>['state']['db']['cards'][number]>;
}) {
  const view = viewMap.get(proposal.viewId);
  return (
    <div className="space-y-1.5 py-2 text-micro text-ink-600">
      <p className="font-medium text-ink-700">
        目标视图：{view ? `${VIEW_TYPE_LABELS[view.viewType]}「${view.title}」` : proposal.viewId}
      </p>

      {/* 白板操作 */}
      {proposal.sections?.map((sec, idx) => (
        <div key={`sec_${idx}`} className="rounded-lg border border-line-soft bg-surface px-2.5 py-1.5">
          <span className="font-medium text-ink-800">+ 分区「{sec.title}」</span>
          <span className="ml-1.5 text-ink-400">· {sec.cardIds.length} 张卡片</span>
        </div>
      ))}
      {proposal.updateSections?.map((upd, idx) => (
        <p key={`usec_${idx}`} className="text-ink-500">
          更新分区：{upd.title ? `改名「${upd.title}」` : ''} {upd.color ? `配色 ${upd.color}` : ''}
        </p>
      ))}
      {proposal.deleteSectionIds && proposal.deleteSectionIds.length > 0 ? (
        <p className="text-rose-600">删除 {proposal.deleteSectionIds.length} 个分区（卡片保留在白板）</p>
      ) : null}
      {proposal.assignToSections && proposal.assignToSections.length > 0 ? (
        <p className="text-ink-500">调整 {proposal.assignToSections.length} 张卡片的分区归属</p>
      ) : null}
      {proposal.edges && proposal.edges.length > 0 ? (
        <p className="text-ink-500">
          新增连线：{proposal.edges.map((e) => e.label || '关联').slice(0, 4).join('、')}（共 {proposal.edges.length} 条）
        </p>
      ) : null}
      {proposal.removeEdgeIds && proposal.removeEdgeIds.length > 0 ? (
        <p className="text-rose-600">移除 {proposal.removeEdgeIds.length} 条关系连线</p>
      ) : null}

      {/* 导图操作 */}
      {proposal.branches?.map((branch, idx) => (
        <div key={`br_${idx}`} className="rounded-lg border border-line-soft bg-surface px-2.5 py-1.5">
          <span className="font-medium text-ink-800">
            + 分支「{branch.title}」
            {branch.parentBranchTitle ? `（归属 ${branch.parentBranchTitle}）` : ''}
          </span>
          <span className="ml-1.5 text-ink-400">· {branch.cardIds.length} 张叶子卡</span>
        </div>
      ))}
      {proposal.renameNodes?.map((ren, idx) => (
        <p key={`rnod_${idx}`} className="text-ink-500">
          重命名分支 → 「{ren.title}」
        </p>
      ))}
      {proposal.deleteNodeIds && proposal.deleteNodeIds.length > 0 ? (
        <p className="text-rose-600">删除 {proposal.deleteNodeIds.length} 个分支（卡片保留在主库）</p>
      ) : null}

      {/* 看板操作 */}
      {proposal.addColumns?.map((col, idx) => (
        <div key={`acol_${idx}`} className="rounded-lg border border-line-soft bg-surface px-2.5 py-1.5">
          <span className="font-medium text-ink-800">+ 新增列「{col.title}」</span>
          {col.isTodo ? <span className="ml-1.5 rounded bg-jade-50 px-1.5 py-0.5 text-jade-700">待办列</span> : null}
        </div>
      ))}
      {proposal.renameColumns?.map((ren, idx) => (
        <p key={`rcol_${idx}`} className="text-ink-500">
          重命名列：「{ren.from}」→「{ren.to}」
        </p>
      ))}
      {proposal.setColumnTodo?.map((t, idx) => (
        <p key={`tcol_${idx}`} className="text-ink-500">
          列「{t.columnKey}」{t.isTodo ? '设为待办列' : '取消待办列'}
        </p>
      ))}
      {proposal.removeColumns && proposal.removeColumns.length > 0 ? (
        <p className="text-rose-600">删除列：{proposal.removeColumns.join('、')}</p>
      ) : null}
      {proposal.addTodos?.map((todo, idx) => (
        <div key={`atodo_${idx}`} className="flex items-center justify-between gap-2">
          <span className="truncate text-ink-700">+ 待办：{todo.title}</span>
          <span className="shrink-0 rounded bg-jade-50 px-1.5 py-0.5 text-jade-700">{todo.columnKey}</span>
        </div>
      ))}
      {proposal.kanbanMoves?.slice(0, 8).map((move, idx) => {
        const card = cardMap.get(move.cardId);
        return (
          <div key={`km_${idx}`} className="flex items-center justify-between gap-2">
            <span className="truncate text-ink-700">{card ? cardLabel(card) : move.cardId}</span>
            <span className="shrink-0 rounded bg-paper-deep px-1.5 py-0.5 text-ink-500">
              → {move.columnKey}
              {move.markDone === true ? ' ✓' : move.markDone === false ? ' ○' : ''}
            </span>
          </div>
        );
      })}

      {/* 通用移出 */}
      {proposal.unmountCardIds && proposal.unmountCardIds.length > 0 ? (
        <p className="text-amber-700">从当前视图移出 {proposal.unmountCardIds.length} 张卡片（本体保留）</p>
      ) : null}
    </div>
  );
}

function CraftCardPreview({ proposal }: { proposal: CraftCardProposal }) {
  if (proposal.output === 'table' && proposal.tableDraft) {
    const { columns, rows } = proposal.tableDraft;
    return (
      <div className="overflow-x-auto py-2">
        <table className="w-full border-collapse text-left text-micro">
          <thead>
            <tr className="border-b border-line text-ink-500">
              {columns.map((col, idx) => (
                <th key={idx} className="px-2 py-1 font-medium">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line-soft text-ink-700">
            {rows.slice(0, 4).map((row, rIdx) => (
              <tr key={rIdx}>
                {row.map((cell, cIdx) => (
                  <td key={cIdx} className="max-w-[140px] truncate px-2 py-1">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > 4 ? (
          <p className="mt-1 px-2 text-micro text-ink-400">其余 {rows.length - 4} 行将在入库后完整展示</p>
        ) : null}
      </div>
    );
  }
  const items = proposal.interactivePayload?.customConfig?.items ?? [];
  return (
    <div className="space-y-1 py-2 text-micro">
      {items.slice(0, 5).map((item, idx) => (
        <div
          key={idx}
          className="flex items-center justify-between gap-2 rounded-lg border border-line-soft bg-surface px-2.5 py-1"
        >
          <span className="truncate font-medium text-ink-800">{item.name}</span>
          <span className="shrink-0 font-mono text-ink-500">
            收益 {item.scoreA} · 成本 {item.scoreB}
          </span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 检索来源折叠条（透明度：AI 读了哪几张卡一目了然）
// ---------------------------------------------------------------------------

function RetrievedCardsBar({
  refs,
  onOpenCard,
}: {
  refs: RetrievedCardRef[];
  onOpenCard: (cardId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (refs.length === 0) return null;

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="inline-flex items-center gap-1 rounded-full border border-line bg-paper-deep/80 px-2.5 py-0.5 text-[11px] font-medium text-ink-500 transition-colors hover:text-ink-800"
      >
        <Icon name="search" className="h-3 w-3 text-accent-500" />
        <span>已参考 {refs.length} 张卡片</span>
        <Icon name={expanded ? 'chevronUp' : 'chevronDown'} className="h-3 w-3" />
      </button>
      {expanded ? (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {refs.map((ref) => (
            <button
              key={ref.id}
              type="button"
              onClick={() => onOpenCard(ref.id)}
              className="press inline-flex max-w-[200px] items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1 text-[11px] text-ink-700 hover:border-accent-300 hover:text-accent-700"
            >
              <span className="truncate">{ref.title}</span>
              <span className="shrink-0 text-ink-400">· {ref.libraryTitle}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 聊天记录面板（内嵌于晶体 AI 抽屉，手机 / 桌面通用）
// ---------------------------------------------------------------------------

function ChatHistoryPanel({
  threads,
  activeThreadId,
  onSelect,
  onNewChat,
  onDelete,
  onArchive,
  onRename,
  onClearAll,
  onClose,
}: {
  threads: AiChatThread[];
  activeThreadId: string;
  onSelect: (thread: AiChatThread) => void;
  onNewChat: () => void;
  onDelete: (threadId: string) => void;
  onArchive: (threadId: string, archived: boolean) => void;
  onRename: (threadId: string, title: string) => void;
  onClearAll: () => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'active' | 'archived'>('active');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const activeThreads = useMemo(() => threads.filter((t) => !t.archived), [threads]);
  const archivedThreads = useMemo(() => threads.filter((t) => Boolean(t.archived)), [threads]);
  const scopedThreads = tab === 'archived' ? archivedThreads : activeThreads;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return scopedThreads;
    return scopedThreads.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.messages.some((m) => m.content.toLowerCase().includes(q)),
    );
  }, [scopedThreads, search]);

  const commitRename = (threadId: string) => {
    const trimmed = editDraft.trim();
    setEditingId(null);
    if (trimmed) onRename(threadId, trimmed);
  };

  return (
    <div
      data-ai-history-panel="true"
      className="flex min-h-0 flex-1 flex-col bg-paper"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-surface/80 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="返回当前对话"
            className="press grid h-7 w-7 place-items-center rounded-lg text-ink-500 hover:bg-paper-deep hover:text-ink-900"
          >
            <Icon name="chevronLeft" className="h-4 w-4" />
          </button>
          <span className="text-caption font-semibold text-ink-900">
            聊天记录 ({threads.length})
          </span>
        </div>
        <button
          type="button"
          onClick={onNewChat}
          className="press inline-flex h-7 items-center gap-1 rounded-lg bg-ink-900 px-2.5 text-micro font-medium text-white hover:bg-ink-800"
        >
          <Icon name="plus" className="h-3 w-3" />
          新对话
        </button>
      </div>

      {/* 对话 / 已归档 切换条 */}
      <div className="shrink-0 border-b border-line-soft/70 bg-surface/55 px-3.5 py-2">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-paper-deep p-0.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => {
              setTab('active');
              setConfirmDeleteId(null);
            }}
            className={cn(
              'h-7 rounded-md font-medium transition-colors',
              tab === 'active'
                ? 'bg-surface text-ink-950 shadow-hairline'
                : 'text-ink-500 hover:text-ink-800',
            )}
          >
            对话 ({activeThreads.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('archived');
              setConfirmDeleteId(null);
            }}
            className={cn(
              'h-7 rounded-md font-medium transition-colors',
              tab === 'archived'
                ? 'bg-surface text-ink-950 shadow-hairline'
                : 'text-ink-500 hover:text-ink-800',
            )}
          >
            已归档 ({archivedThreads.length})
          </button>
        </div>
      </div>

      {scopedThreads.length >= 3 ? (
        <div className="shrink-0 border-b border-line-soft/70 bg-surface/50 px-3.5 py-2">
          <div className="flex items-center gap-2 rounded-xl border border-line bg-paper px-2.5 py-1.5">
            <Icon name="search" className="h-3.5 w-3.5 shrink-0 text-ink-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索历史对话…"
              aria-label="搜索历史对话"
              className="min-w-0 flex-1 bg-transparent text-caption text-ink-800 outline-none placeholder:text-ink-400"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="text-ink-400 hover:text-ink-700"
                aria-label="清空搜索"
              >
                <Icon name="close" className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <span className="grid h-10 w-10 place-items-center rounded-2xl bg-paper-deep text-ink-400">
              <Icon name={tab === 'archived' ? 'archive' : 'clock'} className="h-5 w-5" />
            </span>
            <p className="text-caption font-medium text-ink-600">
              {scopedThreads.length === 0
                ? tab === 'archived'
                  ? '暂无已归档对话'
                  : '还没有保存的聊天记录'
                : '没有匹配的对话记录'}
            </p>
            <p className="text-micro text-ink-400">
              {scopedThreads.length === 0
                ? tab === 'archived'
                  ? '点击对话右侧归档按钮可收纳阶段性对话'
                  : '发起对话后会自动保存在本地设备'
                : '试试换一个关键词'}
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {filtered.map((thread) => {
              const isCurrent = thread.id === activeThreadId;
              const lastMsg = thread.messages.at(-1);
              const snippet = lastMsg
                ? lastMsg.content.replace(CITATION_RE, '').replace(/\s+/g, ' ').trim().slice(0, 60)
                : '';
              const isEditing = editingId === thread.id;
              const isConfirmingDelete = confirmDeleteId === thread.id;

              return (
                <div
                  key={thread.id}
                  data-ai-history-item={thread.id}
                  className={cn(
                    'group rounded-xl border transition-colors',
                    isConfirmingDelete
                      ? 'border-rose-300 bg-rose-50/60'
                      : isCurrent
                        ? 'border-accent-300 bg-accent-50/60'
                        : 'border-line bg-surface hover:border-line-strong',
                  )}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1.5 p-2.5">
                      <input
                        autoFocus
                        type="text"
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename(thread.id);
                          else if (e.key === 'Escape') setEditingId(null);
                        }}
                        onBlur={() => commitRename(thread.id)}
                        className="h-7 min-w-0 flex-1 rounded-lg border border-accent-300 bg-surface px-2 text-caption text-ink-900 outline-none"
                      />
                    </div>
                  ) : isConfirmingDelete ? (
                    <div className="flex items-center justify-between gap-2 p-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-caption font-semibold text-rose-700">
                          确认删除「{thread.title}」？
                        </p>
                        <p className="mt-0.5 text-[11px] text-rose-600/80">删除后无法恢复</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="press h-7 rounded-lg border border-line bg-surface px-2.5 text-[11.5px] font-medium text-ink-600 hover:text-ink-900"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          data-ai-confirm-delete={thread.id}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onDelete(thread.id);
                          }}
                          className="press h-7 rounded-lg bg-rose-600 px-2.5 text-[11.5px] font-medium text-white hover:bg-rose-700"
                        >
                          确认删除
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start gap-2 p-2.5">
                      <button
                        type="button"
                        onClick={() => onSelect(thread)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          {isCurrent ? (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-600" />
                          ) : null}
                          <p className="truncate text-caption font-semibold text-ink-900">{thread.title}</p>
                        </div>
                        {snippet ? (
                          <p className="mt-0.5 line-clamp-1 text-micro text-ink-500">{snippet}</p>
                        ) : null}
                        <p className="mt-1 font-mono text-[10px] text-ink-400">
                          {formatRelativeTime(thread.updatedAt)} · {thread.messages.length} 条消息
                        </p>
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setEditingId(thread.id);
                            setEditDraft(thread.title);
                          }}
                          aria-label={`重命名对话：${thread.title}`}
                          title="重命名"
                          className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-paper-deep hover:text-ink-800"
                        >
                          <Icon name="edit" className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          data-ai-archive-thread={thread.id}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onArchive(thread.id, !thread.archived);
                          }}
                          aria-label={thread.archived ? `取消归档对话：${thread.title}` : `归档对话：${thread.title}`}
                          title={thread.archived ? '取消归档' : '归档对话'}
                          className={cn(
                            'press grid h-7 w-7 place-items-center rounded-lg transition-colors',
                            thread.archived
                              ? 'text-accent-600 hover:bg-accent-50'
                              : 'text-ink-400 hover:bg-paper-deep hover:text-ink-800',
                          )}
                        >
                          <Icon name="archive" className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(thread.id)}
                          aria-label={`删除对话：${thread.title}`}
                          title="删除记录"
                          className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Icon name="trash" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {threads.length > 0 ? (
        <div className="flex shrink-0 items-center justify-between border-t border-line-soft bg-surface/80 px-3.5 py-2 text-micro text-ink-400">
          <span>聊天记录仅保存在本机</span>
          <button
            type="button"
            onClick={() => {
              if (confirmClear) {
                setConfirmClear(false);
                onClearAll();
              } else {
                setConfirmClear(true);
                window.setTimeout(() => setConfirmClear(false), 3000);
              }
            }}
            className={cn(
              'press rounded-lg px-2 py-1 font-medium transition-colors',
              confirmClear ? 'bg-rose-600 text-white' : 'text-rose-600 hover:bg-rose-50',
            )}
          >
            {confirmClear ? '再次点击确认清空' : '清空全部记录'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 思维与工具调用轨迹折叠条（Notion AI / Claude 风格）
// ---------------------------------------------------------------------------

function TraceStepsBar({
  steps,
  streaming,
}: {
  steps: readonly CompanionTraceStep[];
  streaming?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (steps.length === 0) return null;
  const latest = steps[steps.length - 1];

  return (
    <div className="mb-2 rounded-xl border border-line-soft/90 bg-paper/75 px-2.5 py-1.5">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center gap-1.5 text-left text-[11px] font-medium text-ink-500 hover:text-ink-800"
      >
        <span
          className={cn(
            'h-1.5 w-1.5 shrink-0 rounded-full',
            streaming ? 'animate-pulse-dot bg-accent-500' : 'bg-jade-500',
          )}
        />
        <span className="min-w-0 flex-1 truncate">
          {streaming ? latest.label : `已完成 ${steps.length} 个思考与检索步骤`}
        </span>
        <Icon name={expanded ? 'chevronUp' : 'chevronDown'} className="h-3 w-3 shrink-0 opacity-60" />
      </button>
      {expanded ? (
        <ol className="mt-1.5 space-y-1 border-t border-line-soft/70 pt-1.5 text-[11px] text-ink-500">
          {steps.map((step, index) => (
            <li key={step.id} className="flex items-start gap-1.5">
              <span className="mt-0.5 shrink-0 font-mono text-[10px] text-ink-300">{index + 1}.</span>
              <span className="min-w-0 flex-1 leading-snug">
                <span className="font-medium text-ink-700">{step.label}</span>
                {step.detail ? <span className="text-ink-400"> · {step.detail}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// `@` 精准上下文引用胶囊与选择器（Notion AI @Mention 体验）
// ---------------------------------------------------------------------------

function mentionKindIcon(kind: AiMentionRef['kind']): IconName {
  if (kind === 'card') return 'stream';
  if (kind === 'library') return 'library';
  if (kind === 'view') return 'layers';
  return 'tag';
}

function MentionChip({
  mention,
  onRemove,
  tone = 'light',
}: {
  mention: AiMentionRef;
  onRemove?: () => void;
  tone?: 'light' | 'dark';
}) {
  return (
    <span
      className={cn(
        'inline-flex max-w-[180px] items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
        tone === 'dark'
          ? 'bg-white/15 text-white/95'
          : 'border border-accent-200/80 bg-accent-50/90 text-accent-700',
      )}
    >
      <Icon name={mentionKindIcon(mention.kind)} className="h-3 w-3 shrink-0 opacity-80" />
      <span className="truncate">
        {mention.kind === 'tag' ? `#${mention.label}` : mention.label}
      </span>
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`移除引用 ${mention.label}`}
          className="ml-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full hover:bg-black/10"
        >
          <Icon name="close" className="h-2.5 w-2.5" />
        </button>
      ) : null}
    </span>
  );
}

interface MentionOption extends AiMentionRef {
  subtitle: string;
}

function MentionPickerPopover({
  query,
  options,
  selectedKeys,
  onPick,
  onClose,
}: {
  query: string;
  options: readonly MentionOption[];
  selectedKeys: Set<string>;
  onPick: (option: AiMentionRef) => void;
  onClose: () => void;
}) {
  return (
    <div
      data-ai-mention-picker="true"
      className="absolute inset-x-3 bottom-full z-30 mb-2 flex max-h-64 animate-pop-in flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-float"
    >
      <div className="flex items-center justify-between border-b border-line-soft px-3 py-1.5">
        <span className="text-[11px] font-semibold text-ink-500">
          {query ? `引用匹配 “@${query}”` : '引用卡片、视图、主库或 #标签作为精准上下文'}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭上下文引用选择器"
          className="press rounded-md p-0.5 text-ink-400 hover:bg-paper-deep hover:text-ink-800"
        >
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="no-scrollbar overflow-y-auto p-1">
        {options.length === 0 ? (
          <p className="px-2.5 py-4 text-center text-micro text-ink-400">没有匹配的卡片、视图或标签</p>
        ) : (
          options.map((opt) => {
            const key = `${opt.kind}:${opt.id}`;
            const already = selectedKeys.has(key);
            return (
              <button
                key={key}
                type="button"
                onClick={() => onPick({ kind: opt.kind, id: opt.id, label: opt.label })}
                className={cn(
                  'press flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left transition-colors',
                  already ? 'bg-accent-50/70 text-accent-700' : 'text-ink-700 hover:bg-paper-deep',
                )}
              >
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-paper-deep text-ink-500">
                  <Icon name={mentionKindIcon(opt.kind)} className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-caption font-medium">
                    {opt.kind === 'tag' ? `#${opt.label}` : opt.label}
                  </span>
                  <span className="block truncate text-[10px] text-ink-400">{opt.subtitle}</span>
                </span>
                {already ? (
                  <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" strokeWidth={2.5} />
                ) : null}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// `/` 快捷指令与自定义模板面板（Notion AI Slash Commands）
// ---------------------------------------------------------------------------

function SlashCommandPopover({
  query,
  prompts,
  onPick,
  onAddCustom,
  onDeleteCustom,
  onClose,
}: {
  query: string;
  prompts: readonly AiPromptTemplate[];
  onPick: (tpl: AiPromptTemplate) => void;
  onAddCustom: (input: { label: string; prompt: string; needsInput?: boolean }) => void;
  onDeleteCustom: (id: string) => void;
  onClose: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftPrompt, setDraftPrompt] = useState('');
  const [draftNeedsInput, setDraftNeedsInput] = useState(false);

  const grouped = useMemo(() => {
    const order: AiPromptCategory[] = ['custom', 'write', 'organize', 'view', 'think'];
    const buckets = new Map<AiPromptCategory, AiPromptTemplate[]>();
    for (const item of prompts) {
      const list = buckets.get(item.category) ?? [];
      list.push(item);
      buckets.set(item.category, list);
    }
    return order
      .map((cat) => ({ category: cat, items: buckets.get(cat) ?? [] }))
      .filter((g) => g.items.length > 0);
  }, [prompts]);

  const handleSaveCustom = () => {
    if (!draftLabel.trim() || !draftPrompt.trim()) return;
    onAddCustom({ label: draftLabel, prompt: draftPrompt, needsInput: draftNeedsInput });
    setDraftLabel('');
    setDraftPrompt('');
    setDraftNeedsInput(false);
    setCreating(false);
  };

  return (
    <div
      data-ai-slash-menu="true"
      className="absolute inset-x-3 bottom-full z-30 mb-2 flex max-h-72 animate-pop-in flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-float"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line-soft px-3 py-1.5">
        <span className="text-[11px] font-semibold text-ink-500">
          {creating
            ? '新建常用 AI 指令'
            : query
              ? `快捷指令 “/${query}”`
              : '快捷指令（输入 / 随时唤出）'}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="press rounded-md bg-accent-50 px-2 py-0.5 text-[11px] font-medium text-accent-700 hover:bg-accent-100"
          >
            {creating ? '返回列表' : '+ 自定义'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快捷指令面板"
            className="press rounded-md p-0.5 text-ink-400 hover:bg-paper-deep hover:text-ink-800"
          >
            <Icon name="close" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {creating ? (
        <div className="space-y-2 p-3">
          <input
            autoFocus
            type="text"
            value={draftLabel}
            onChange={(e) => setDraftLabel(e.target.value)}
            placeholder="指令名称，例如：生成周报 / 提炼读书卡"
            className="w-full rounded-xl border border-line bg-paper px-2.5 py-1.5 text-caption text-ink-800 outline-none focus:border-accent-400 focus:bg-surface"
          />
          <textarea
            rows={3}
            value={draftPrompt}
            onChange={(e) => setDraftPrompt(e.target.value)}
            placeholder="完整提示词内容，例如：请把当前库本周新增的卡片整理成「本周进展 / 风险阻塞 / 下周计划」…"
            className="w-full resize-none rounded-xl border border-line bg-paper px-2.5 py-1.5 text-caption leading-5 text-ink-800 outline-none focus:border-accent-400 focus:bg-surface"
          />
          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-500">
              <input
                type="checkbox"
                checked={draftNeedsInput}
                onChange={(e) => setDraftNeedsInput(e.target.checked)}
                className="accent-accent-600"
              />
              选中后先填入输入框再补充
            </label>
            <button
              type="button"
              disabled={!draftLabel.trim() || !draftPrompt.trim()}
              onClick={handleSaveCustom}
              className="press rounded-lg bg-ink-900 px-3 py-1 text-[11px] font-medium text-white disabled:opacity-30"
            >
              保存指令
            </button>
          </div>
        </div>
      ) : (
        <div className="no-scrollbar overflow-y-auto p-1.5">
          {grouped.length === 0 ? (
            <p className="px-2.5 py-4 text-center text-micro text-ink-400">没有匹配的指令，点右上角可自定义</p>
          ) : (
            grouped.map((group) => (
              <div key={group.category} className="mb-1.5 last:mb-0">
                <p className="px-2 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                  {AI_PROMPT_CATEGORY_LABELS[group.category]}
                </p>
                {group.items.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="group flex items-center gap-1 rounded-xl hover:bg-paper-deep"
                  >
                    <button
                      type="button"
                      onClick={() => onPick(tpl)}
                      className="press flex min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-left"
                    >
                      <span className="mt-0.5 shrink-0 rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10px] text-ink-500 group-hover:bg-surface">
                        /{tpl.command}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-caption font-medium text-ink-800">
                          {tpl.label}
                        </span>
                        <span className="block truncate text-[11px] text-ink-400">
                          {tpl.description}
                        </span>
                      </span>
                    </button>
                    {tpl.isCustom ? (
                      <button
                        type="button"
                        onClick={() => onDeleteCustom(tpl.id)}
                        aria-label={`删除自定义指令 ${tpl.label}`}
                        className="press mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-lg text-ink-300 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Icon name="trash" className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 主体组件
// ---------------------------------------------------------------------------

export interface AiSheetProps {
  /** 桌面右栏嵌入式模式：直接填充父容器，不渲染全屏遮罩与浮动抽屉外壳 */
  embedded?: boolean;
  /** Lumir 2.0：中央全页独立工作台模式（AGY / Codex 式左历史栏 + 居中对话流，与右栏共享同一会话源） */
  workbench?: boolean;
  /** 非激活分屏窗格不向顶栏注入 portal */
  suppressTopbarSlot?: boolean;
}

export function AiSheet({ embedded = false, workbench = false, suppressTopbarSlot = false }: AiSheetProps = {}) {
  const { state, actions, view } = useApp();
  const { t } = useI18n();
  const open = embedded || workbench ? true : state.ui.aiSheetOpen;
  const isWide = useIsWideScreen();

  const [threads, setThreads] = useState<AiChatThread[]>(() => loadChatThreads());
  const [activeThread, setActiveThread] = useState<AiChatThread>(() => {
    const saved = loadChatThreads();
    const preferred = state.ui.aiActiveThreadId
      ? saved.find((t) => t.id === state.ui.aiActiveThreadId)
      : undefined;
    return preferred ?? saved.find((t) => !t.archived) ?? createEmptyThread();
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [workbenchHistoryOpen, setWorkbenchHistoryOpen] = useState(true);
  const [workbenchSearch, setWorkbenchSearch] = useState('');
  const [workbenchTab, setWorkbenchTab] = useState<'active' | 'archived'>('active');
  const [workbenchConfirmDeleteId, setWorkbenchConfirmDeleteId] = useState<string | null>(null);

  const [input, setInput] = useState('');
  const [mentions, setMentions] = useState<AiMentionRef[]>([]);
  const [mentionMenuManual, setMentionMenuManual] = useState(false);
  const [slashMenuManual, setSlashMenuManual] = useState(false);
  const [customPrompts, setCustomPrompts] = useState<AiPromptTemplate[]>(() => loadCustomAiPrompts());
  const [editingMsgIndex, setEditingMsgIndex] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [scopeOverride, setScopeOverride] = useState<AiScopeKind | null>(null);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const lastLaunchIdRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const threadsRef = useRef<AiChatThread[]>(threads);
  threadsRef.current = threads;
  const activeThreadIdRef = useRef<string>(activeThread.id);
  activeThreadIdRef.current = activeThread.id;
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, []);

  // 跨入口/清空全部时同步最新聊天记录列表
  useEffect(() => {
    const syncFromStorage = () => {
      const latest = loadChatThreads();
      threadsRef.current = latest;
      setThreads(latest);
      if (latest.length === 0) {
        const fresh = createEmptyThread();
        activeThreadIdRef.current = fresh.id;
        setActiveThread(fresh);
      }
    };
    window.addEventListener(AI_THREADS_SYNC_EVENT, syncFromStorage);
    window.addEventListener('storage', syncFromStorage);
    return () => {
      window.removeEventListener(AI_THREADS_SYNC_EVENT, syncFromStorage);
      window.removeEventListener('storage', syncFromStorage);
    };
  }, []);

  const messages = activeThread.messages;
  const appliedMap = activeThread.appliedProposals;

  const aiSettings = state.db.prefs.ai ?? DEFAULT_AI_PREFS;
  const engineLabel = providerDisplayName(aiSettings);
  const selectedCount = state.ui.selectedCardIds.length;
  const openEditorCard = useMemo(
    () =>
      state.ui.editorCardId
        ? state.db.cards.find((c) => c.id === state.ui.editorCardId && c.triageStatus !== 'trashed')
        : undefined,
    [state.db.cards, state.ui.editorCardId],
  );
  const inCanvas = view.activeTab === 'views' && state.ui.isViewCanvasOpen && Boolean(view.currentView);

  const activeScope: AiScopeKind = useMemo(() => {
    if (scopeOverride === 'current' && !openEditorCard) return selectedCount > 0 ? 'selected' : 'all';
    if (scopeOverride === 'selected' && selectedCount === 0) return openEditorCard ? 'current' : 'all';
    if (scopeOverride) return scopeOverride;
    if (openEditorCard) return 'current';
    return selectedCount > 0 ? 'selected' : 'all';
  }, [scopeOverride, selectedCount, openEditorCard]);

  // 持久化当前非空会话到多会话历史列表，并同步到全局（一源双态共享）
  const commitActiveThread = useCallback(
    (nextThread: AiChatThread) => {
      activeThreadIdRef.current = nextThread.id;
      setActiveThread(nextThread);
      actions.setAiActiveThreadId(nextThread.id);
      const hasCompleted = nextThread.messages.some((m) => !m.streaming);
      if (!hasCompleted) return;
      const updated = upsertChatThread(threadsRef.current, nextThread);
      threadsRef.current = updated;
      setThreads(updated);
      saveChatThreads(updated);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(AI_THREADS_SYNC_EVENT, { detail: { activeThreadId: nextThread.id } }),
        );
      }
    },
    [actions],
  );

  // 打开时按上下文自动锁定范围（编辑器当前卡片 / 多选卡片）并聚焦输入
  useEffect(() => {
    if (!open) {
      setEngineMenuOpen(false);
      return;
    }
    if (!state.ui.aiLaunch?.scope) {
      if (openEditorCard) setScopeOverride('current');
      else if (selectedCount > 0) setScopeOverride('selected');
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [open, selectedCount, openEditorCard, state.ui.aiLaunch?.scope]);

  // 滚动到底部（仅在有对话消息时；空态保持在顶部，避免小屏视口把欢迎区顶出可视区）
  useEffect(() => {
    if (!open || historyOpen) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = messages.length > 0 ? el.scrollHeight : 0;
  }, [open, historyOpen, messages, statusText]);

  const cardTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of state.db.cards) {
      if (card.triageStatus !== 'trashed') map.set(card.id, cardLabel(card));
    }
    return map;
  }, [state.db.cards]);

  const totalCardCount = cardTitleMap.size;

  const workspaceContext: AiWorkspaceContext = useMemo(
    () => ({
      activeTab: view.activeTab,
      currentLibraryId: view.currentVault.id,
      currentFolderId: view.currentFolder?.id ?? null,
      currentViewId: inCanvas ? (view.currentView?.id ?? null) : null,
      selectedCardIds: state.ui.selectedCardIds,
      openEditorCardId: state.ui.editorCardId,
      activePdfPage: state.ui.activePdfPage,
    }),
    [
      view.activeTab,
      view.currentVault.id,
      view.currentFolder?.id,
      inCanvas,
      view.currentView?.id,
      state.ui.selectedCardIds,
      state.ui.editorCardId,
      state.ui.activePdfPage,
    ],
  );

  // 动态场景快捷指令（覆盖伴随写、标签整理、建库/视图、挂载、视图编排、记与找）
  const starterPrompts = useMemo(() => {
    if (openEditorCard && activeScope === 'current') {
      return [
        { label: '提炼这篇卡片的核心要点', text: '帮我提炼当前这篇卡片的核心要点，并给出可追加到文末的小结' },
        { label: '为这篇卡片推荐合适 #标签', text: '结合工作台现有标签体系，为当前这篇卡片推荐合适标签' },
        { label: '查找库中相关的卡片', text: '在全库里找和当前这篇卡片最相关的其他笔记' },
      ];
    }
    if (selectedCount > 0) {
      return [
        { label: `对比这 ${selectedCount} 张卡生成表格`, text: '对比选中的卡片核心要点，生成对比表文档' },
        { label: '挂载选中的卡片到视图', text: '把选中的卡片挂载到当前库合适的视图里' },
        { label: '为选中卡片统一推荐标签', text: '结合已有标签体系，为选中的卡片推荐并添加合适标签' },
      ];
    }
    if (inCanvas && view.currentView) {
      const vt = view.currentView.viewType;
      return [
        {
          label: `编排「${view.currentView.title}」`,
          text:
            vt === 'kanban'
              ? `把本库未上板的卡片整理进看板「${view.currentView.title}」的合适列中`
              : vt === 'mindmap'
                ? `梳理本库卡片并按主题建分支挂入导图「${view.currentView.title}」`
                : `把本库未上板的卡片分组放进白板「${view.currentView.title}」并建立关键连线`,
        },
        {
          label: vt === 'board' ? '白板转导图骨架' : vt === 'mindmap' ? '导图平铺为白板' : '新增待办列',
          text:
            vt === 'board'
              ? `把当前白板「${view.currentView.title}」转换成导图骨架`
              : vt === 'mindmap'
                ? `把当前导图「${view.currentView.title}」平铺为白板分区`
                : `给当前看板「${view.currentView.title}」加一列待办列「本周待办」`,
        },
        { label: '聊着记并顺手上板', text: `帮我记录以下几点想法并挂载到「${view.currentView.title}」：\n1. ` },
      ];
    }
    if (view.currentVault.id === UNCATEGORIZED_LIB_ID) {
      return [
        { label: '一键整理收集箱卡片', text: '帮我整理收集箱里的卡片，建议各自归入哪个主库和文件夹' },
        { label: '梳理标签体系并补标签', text: '帮我梳理现有标签体系，合并重复标签并为无标签卡片推荐标签' },
        { label: '聊着记：拆分多条想法', text: '帮我把这段想法拆成几张卡片并分类：\n1. ' },
      ];
    }
    return [
      { label: `总结「${view.currentVault.title}」核心要点`, text: `帮我总结「${view.currentVault.title}」库里的关键观点和待办` },
      { label: '梳理标签体系与自动打标签', text: '帮我梳理现有标签体系，合并重复标签并为无标签卡片推荐合适标签' },
      { label: '复盘今天记录的内容', text: '帮我复盘今天记录的卡片，提炼核心主题、收获与下一步待办' },
    ];
  }, [openEditorCard, activeScope, selectedCount, inCanvas, view.currentView, view.currentVault]);

  // `@` 精准上下文触发检测（输入末尾键入 `@...` 或点击工具栏 `@` 按钮）
  const typingMentionMatch = useMemo(() => {
    const match = input.match(/(?:^|[\s\n])@([^\s@\n]{0,20})$/);
    return match ? match[1] : null;
  }, [input]);
  const mentionQuery = typingMentionMatch ?? '';
  const mentionPickerOpen = mentionMenuManual || typingMentionMatch !== null;

  // `/` 快捷指令触发检测（输入框以 `/` 开头或点击工具栏 `/` 按钮）
  const typingSlashMatch = useMemo(() => {
    const match = input.match(/^\/([^\s\n]{0,20})$/);
    return match ? match[1] : null;
  }, [input]);
  const slashQuery = typingSlashMatch ?? '';
  const slashMenuOpen = !mentionPickerOpen && (slashMenuManual || typingSlashMatch !== null);

  const selectedMentionKeys = useMemo(
    () => new Set(mentions.map((m) => `${m.kind}:${m.id}`)),
    [mentions],
  );

  const mentionOptions = useMemo<MentionOption[]>(() => {
    if (!mentionPickerOpen) return [];
    const q = mentionQuery.trim().toLowerCase();
    const out: MentionOption[] = [];
    const libMap = new Map(state.db.libraries.map((l) => [l.id, l]));

    // 1. 视图（白板 / 导图 / 看板）
    for (const v of state.db.views) {
      const libTitle = libMap.get(v.libraryId)?.title ?? '主库';
      const label = v.title;
      if (!q || label.toLowerCase().includes(q) || VIEW_TYPE_LABELS[v.viewType].includes(q)) {
        out.push({
          kind: 'view',
          id: v.id,
          label,
          subtitle: `${VIEW_TYPE_LABELS[v.viewType]} · ${libTitle}`,
        });
      }
      if (out.length >= 4) break;
    }

    // 2. 主库
    for (const lib of state.db.libraries) {
      if (!q || lib.title.toLowerCase().includes(q)) {
        out.push({
          kind: 'library',
          id: lib.id,
          label: `${lib.icon} ${lib.title}`,
          subtitle: lib.isSystem ? '收集箱主库' : '主库',
        });
      }
    }

    // 3. 常用标签
    for (const { tag, count } of selectTagCounts(state.db).slice(0, 12)) {
      if (!q || tag.toLowerCase().includes(q)) {
        out.push({
          kind: 'tag',
          id: tag,
          label: tag,
          subtitle: `标签 · ${count} 张卡片`,
        });
      }
    }

    // 4. 卡片（按最近编辑排序）
    const activeCards = state.db.cards
      .filter((c) => c.triageStatus !== 'trashed')
      .sort((a, b) => b.updatedAt - a.updatedAt);
    let cardAdded = 0;
    for (const card of activeCards) {
      const label = cardLabel(card);
      if (!q || label.toLowerCase().includes(q)) {
        out.push({
          kind: 'card',
          id: card.id,
          label,
          subtitle: `卡片 · ${libMap.get(card.libraryId)?.title ?? '收集箱'}`,
        });
        cardAdded += 1;
        if (cardAdded >= 10) break;
      }
    }
    return out.slice(0, 18);
  }, [mentionPickerOpen, mentionQuery, state.db]);

  const filteredSlashPrompts = useMemo(() => {
    if (!slashMenuOpen) return [];
    const all = [...customPrompts, ...BUILTIN_AI_PROMPTS];
    return filterAiPrompts(all, slashQuery);
  }, [customPrompts, slashMenuOpen, slashQuery]);

  const handlePickMention = useCallback(
    (option: AiMentionRef) => {
      setMentions((prev) => {
        const key = `${option.kind}:${option.id}`;
        if (prev.some((m) => `${m.kind}:${m.id}` === key)) {
          return prev.filter((m) => `${m.kind}:${m.id}` !== key);
        }
        return [...prev.slice(-5), option];
      });
      if (typingMentionMatch !== null) {
        setInput((prev) => prev.replace(/@[^\s@\n]{0,20}$/, ''));
      }
      setMentionMenuManual(false);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    },
    [typingMentionMatch],
  );

  const handleAddCustomPrompt = useCallback(
    (item: { label: string; prompt: string; needsInput?: boolean }) => {
      setCustomPrompts((prev) => {
        const next = addCustomAiPrompt(prev, item);
        saveCustomAiPrompts(next);
        return next;
      });
      actions.issueToast(`已保存常用指令「${item.label.trim()}」`);
    },
    [actions],
  );

  const handleDeleteCustomPrompt = useCallback(
    (id: string) => {
      setCustomPrompts((prev) => {
        const next = deleteCustomAiPrompt(prev, id);
        saveCustomAiPrompts(next);
        return next;
      });
      actions.issueToast('已删除自定义指令');
    },
    [actions],
  );

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const sendPrompt = useCallback(
    async (
      rawText: string,
      overrideHistory?: CompanionMessage[],
      overrideScope?: AiScopeKind,
      overrideMentions?: AiMentionRef[],
      overrideThread?: AiChatThread,
    ) => {
      const trimmed = rawText.trim();
      if (!trimmed || running) return;

      const baseThread = overrideThread ?? activeThread;
      const effectiveScope = overrideScope ?? activeScope;
      const effectiveMentions = overrideMentions ?? mentions;
      const baseHistory =
        overrideHistory ??
        (editingMsgIndex !== null ? baseThread.messages.slice(0, editingMsgIndex) : baseThread.messages);
      const now = Date.now();
      const userMsg: CompanionMessage = {
        id: nextMsgId('u'),
        role: 'user',
        content: trimmed,
        createdAt: now,
        ...(effectiveMentions.length > 0 ? { mentions: effectiveMentions } : {}),
      };
      const assistantId = nextMsgId('a');
      const placeholderMsg: CompanionMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: now,
        streaming: true,
        prompt: trimmed,
      };

      const threadId = baseThread.id;
      const threadTitle =
        baseThread.title === '新对话' || baseHistory.length === 0
          ? deriveThreadTitle([userMsg])
          : baseThread.title;

      const workingThread: AiChatThread = {
        ...baseThread,
        id: threadId,
        title: threadTitle,
        updatedAt: now,
        scope: effectiveScope,
        messages: [...baseHistory, userMsg, placeholderMsg],
      };

      setHistoryOpen(false);
      setEngineMenuOpen(false);
      setMentionMenuManual(false);
      setSlashMenuManual(false);
      setEditingMsgIndex(null);
      activeThreadIdRef.current = threadId;
      setActiveThread(workingThread);
      setInput('');
      setMentions([]);
      setRunning(true);
      setStatusText('正在理解意图…');

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        // P1-3：当前在 PDF 视图下时，自动从旁路资产仓读取纯文本分页索引注入 AI 上下文
        let enrichedContext: AiWorkspaceContext = workspaceContext;
        if (view.currentView?.viewType === 'pdf' && view.currentView.config?.pdf?.assetId) {
          const pdfPages = await getAssetStore()
            .getPdfTextPages(view.currentView.config.pdf.assetId)
            .catch(() => null);
          if (controller.signal.aborted || !mountedRef.current) return;
          if (pdfPages && pdfPages.length > 0) {
            enrichedContext = { ...workspaceContext, pdfPages };
          }
        }
        const result = await runCompanionTurn({
          db: state.db,
          context: enrichedContext,
          scope: effectiveScope,
          history: baseHistory,
          userText: trimmed,
          mentions: effectiveMentions.length > 0 ? effectiveMentions : undefined,
          settings: aiSettings,
          signal: controller.signal,
          onStatus: (status) => {
            if (mountedRef.current && !controller.signal.aborted && activeThreadIdRef.current === threadId) {
              setStatusText(status);
            }
          },
          onTextDelta: (fullText) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setActiveThread((prev) =>
              prev.id !== threadId
                ? prev
                : {
                    ...prev,
                    messages: prev.messages.map((m) =>
                      m.id === assistantId ? { ...m, content: fullText } : m,
                    ),
                  },
            );
          },
          onRetrievedCards: (refs) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setActiveThread((prev) =>
              prev.id !== threadId
                ? prev
                : {
                    ...prev,
                    messages: prev.messages.map((m) =>
                      m.id === assistantId ? { ...m, retrievedCards: refs } : m,
                    ),
                  },
            );
          },
          onSteps: (steps) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setActiveThread((prev) =>
              prev.id !== threadId
                ? prev
                : {
                    ...prev,
                    messages: prev.messages.map((m) =>
                      m.id === assistantId ? { ...m, steps } : m,
                    ),
                  },
            );
          },
        });

        if (!mountedRef.current || controller.signal.aborted || activeThreadIdRef.current !== threadId) {
          return;
        }
        const finalMessages = workingThread.messages.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: result.content,
                retrievedCards: result.retrievedCards,
                ...(result.steps && result.steps.length > 0 ? { steps: result.steps } : {}),
                proposals: result.proposals,
                warning: result.warning,
                model: result.model,
                streaming: false,
              }
            : m,
        );
        commitActiveThread({
          ...workingThread,
          updatedAt: Date.now(),
          messages: finalMessages,
        });
      } catch (error) {
        if (!mountedRef.current || activeThreadIdRef.current !== threadId) return;
        const msg = error instanceof Error ? error.message : String(error);
        const finalMessages = workingThread.messages.map((m) =>
          m.id === assistantId ? { ...m, content: `请求未能完成：${msg}`, streaming: false } : m,
        );
        commitActiveThread({
          ...workingThread,
          updatedAt: Date.now(),
          messages: finalMessages,
        });
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        if (mountedRef.current) {
          setRunning(false);
          setStatusText('');
        }
      }
    },
    [
      activeScope,
      activeThread,
      aiSettings,
      commitActiveThread,
      editingMsgIndex,
      mentions,
      running,
      state.db,
      view.currentView,
      workspaceContext,
    ],
  );

  const handlePickSlashPrompt = useCallback(
    (tpl: AiPromptTemplate) => {
      setSlashMenuManual(false);
      if (tpl.needsInput) {
        setInput(tpl.prompt);
        window.requestAnimationFrame(() => inputRef.current?.focus());
      } else {
        setInput('');
        void sendPrompt(tpl.prompt);
      }
    },
    [sendPrompt],
  );

  const handleInsertToOpenDoc = useCallback(
    (msg: CompanionMessage) => {
      if (!openEditorCard) return;
      const cleanBody = msg.content.replace(CITATION_RE, '').trim();
      if (!cleanBody) return;
      window.dispatchEvent(
        new CustomEvent<EditorInsertMarkdownDetail>(EDITOR_INSERT_MARKDOWN_EVENT, {
          detail: {
            cardId: openEditorCard.id,
            markdown: cleanBody,
            position: 'cursor',
          },
        }),
      );
      actions.issueToast('已插入当前文档，可用撤销还原');
      if (!isWide) actions.closeAiSheet();
    },
    [actions, isWide, openEditorCard],
  );

  const handleEditUserMessage = useCallback(
    (index: number) => {
      if (running) return;
      const target = messages[index];
      if (!target || target.role !== 'user') return;
      setEditingMsgIndex(index);
      setInput(target.content);
      setMentions(target.mentions ?? []);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    },
    [messages, running],
  );

  // 消费来自全局场景入口的预置指令（如：收集箱「AI 整理」、我的「AI 复盘」、标签「AI 整理」、搜索升级提问）
  useEffect(() => {
    const launch = state.ui.aiLaunch;
    if (!open || !launch || lastLaunchIdRef.current === launch.id) return;
    lastLaunchIdRef.current = launch.id;
    if (launch.scope) setScopeOverride(launch.scope);
    actions.clearAiLaunch();
    if (launch.initialPrompt) {
      if (launch.autoSend) {
        // 如果当前会话已有旧消息，自动新起一个干净会话承载本次场景任务，并显式传入新会话避免闭包覆写旧会话
        if (activeThread.messages.length > 0) {
          const fresh = createEmptyThread(launch.scope ?? activeScope);
          activeThreadIdRef.current = fresh.id;
          setActiveThread(fresh);
          void sendPrompt(launch.initialPrompt, [], launch.scope, [], fresh);
        } else {
          void sendPrompt(launch.initialPrompt, activeThread.messages, launch.scope);
        }
      } else {
        setInput(launch.initialPrompt);
      }
    }
  }, [open, state.ui.aiLaunch, actions, activeScope, activeThread.messages, sendPrompt]);

  const handleClickTagFromProse = useCallback(
    (tag: string) => {
      if (!isWide) actions.closeAiSheet();
      actions.setTagFilter(tag);
    },
    [actions, isWide],
  );

  const quickSwitchProvider = (mode: AiProviderMode) => {
    setEngineMenuOpen(false);
    if (mode === 'local') {
      actions.setAiMode('local');
      actions.issueToast('已切换到本地离线引擎');
      return;
    }
    const preset = providerPresetOf(mode);
    const hasKey = isProviderModeConfigured(aiSettings, mode);
    actions.setAiMode(mode);
    if (!hasKey) {
      actions.issueToast(`请先填写 ${preset.label} API Key`);
      openAiSettings();
    } else {
      actions.issueToast(`已切换到 ${preset.label}`);
    }
  };

  // 基于最后一条回复动态提供 2-3 个下一步追问胶囊
  const followUpSuggestions = useMemo(() => {
    if (running || messages.length === 0) return [];
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant' || last.streaming) return [];
    const list: Array<{ label: string; text: string }> = [];
    if (openEditorCard) {
      list.push({ label: t('追加要点到当前文档', 'Append points to note'), text: t('把刚才的结论整理成精简要点，提议追加到当前文档末尾', 'Summarize those conclusions into concise bullets and propose appending to the end of this note') });
      list.push({ label: t('推荐 #标签', 'Suggest #tags'), text: t('为当前这篇卡片推荐合适标签', 'Suggest suitable #tags for the current card') });
      return list.slice(0, 3);
    }
    if ((last.retrievedCards?.length ?? 0) >= 2 && !last.proposals?.some((p) => p.kind === 'craft_card')) {
      list.push({ label: t('整理成对比表', 'Comparison Table'), text: t('把刚才提到的卡片提炼成一张对比表文档', 'Turn the mentioned cards into a comparison table note') });
    }
    if (last.proposals?.some((p) => p.kind === 'create_cards')) {
      list.push({ label: '顺手挂载到视图', text: '把刚创建的卡片挂载到当前库合适的视图里' });
    }
    if (!last.proposals?.some((p) => p.kind === 'tag_ops' || p.kind === 'update_cards') && (last.retrievedCards?.length ?? 0) > 0) {
      list.push({ label: '统一打 #标签', text: '为刚才涉及的卡片推荐并统一添加合适标签' });
    }
    return list.slice(0, 3);
  }, [running, messages, openEditorCard]);

  const handleApplyProposal = useCallback(
    (proposal: AiProposal, selectedIds?: string[]) => {
      const res = actions.applyAiProposal(proposal, selectedIds);
      if (res.ok) {
        const record: AppliedProposalRecord = {
          summary: res.summary,
          ...(res.affectedViewId ? { affectedViewId: res.affectedViewId } : {}),
          ...(res.affectedLibraryId ? { affectedLibraryId: res.affectedLibraryId } : {}),
          ...(res.createdCardIds.length > 0 ? { createdCardIds: res.createdCardIds } : {}),
        };
        const nextThread: AiChatThread = {
          ...activeThread,
          updatedAt: Date.now(),
          appliedProposals: { ...activeThread.appliedProposals, [proposal.id]: record },
        };
        commitActiveThread(nextThread);
      }
    },
    [actions, activeThread, commitActiveThread],
  );

  const handleApplyAllProposals = useCallback(
    (proposals: AiProposal[]) => {
      let nextApplied = { ...activeThread.appliedProposals };
      let anyOk = false;
      for (const p of proposals) {
        if (nextApplied[p.id]) continue;
        const res = actions.applyAiProposal(p);
        if (res.ok) {
          anyOk = true;
          nextApplied = {
            ...nextApplied,
            [p.id]: {
              summary: res.summary,
              ...(res.affectedViewId ? { affectedViewId: res.affectedViewId } : {}),
              ...(res.affectedLibraryId ? { affectedLibraryId: res.affectedLibraryId } : {}),
              ...(res.createdCardIds.length > 0 ? { createdCardIds: res.createdCardIds } : {}),
            },
          };
        }
      }
      if (anyOk) {
        commitActiveThread({
          ...activeThread,
          updatedAt: Date.now(),
          appliedProposals: nextApplied,
        });
      }
    },
    [actions, activeThread, commitActiveThread],
  );

  const handleNavigateTarget = useCallback(
    (record: AppliedProposalRecord) => {
      if (!isWide) actions.closeAiSheet();
      if (record.affectedViewId) {
        actions.openView(record.affectedViewId);
        return;
      }
      if (record.createdCardIds && record.createdCardIds.length > 0) {
        actions.openCardFromAi(record.createdCardIds[0]);
        return;
      }
      if (record.affectedLibraryId) {
        actions.openVaultCards(record.affectedLibraryId);
      }
    },
    [actions, isWide],
  );

  const handleCrystallizeMessage = useCallback(
    (msg: CompanionMessage) => {
      if (msg.crystallizedCardId) {
        actions.openCardFromAi(msg.crystallizedCardId);
        return;
      }
      const cleanBody = msg.content.replace(CITATION_RE, '').trim();
      const firstLine = cleanBody.split('\n')[0]?.replace(/^[#*>\-\s]+/, '').slice(0, 32) || 'AI 整理笔记';
      const cardId = actions.crystallizeTextToCard({
        title: firstLine,
        markdown: cleanBody,
        prompt: msg.prompt || firstLine,
        sourceCardIds: (msg.retrievedCards ?? []).map((r) => r.id),
        model: msg.model || 'local-crystal',
      });
      if (cardId) {
        commitActiveThread({
          ...activeThread,
          updatedAt: Date.now(),
          messages: activeThread.messages.map((item) =>
            item.id === msg.id ? { ...item, crystallizedCardId: cardId } : item,
          ),
        });
      }
    },
    [actions, activeThread, commitActiveThread],
  );

  const handleCopyMessage = useCallback(
    async (msg: CompanionMessage) => {
      const cleanBody = msg.content.replace(CITATION_RE, '').trim();
      if (!cleanBody) return;
      try {
        await writeClipboard(cleanBody);
        actions.issueToast('已复制回复内容');
      } catch {
        actions.reportError('复制失败');
      }
    },
    [actions],
  );

  const handleRegenerateLast = useCallback(() => {
    if (running) return;
    const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIdx < 0) return;
    const realIdx = messages.length - 1 - lastUserIdx;
    const promptMsg = messages[realIdx];
    if (!promptMsg?.content) return;
    void sendPrompt(promptMsg.content, messages.slice(0, realIdx), undefined, promptMsg.mentions ?? []);
  }, [messages, running, sendPrompt]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      if (mentionPickerOpen || slashMenuOpen || engineMenuOpen || scopeMenuOpen) {
        event.preventDefault();
        event.stopPropagation();
        setMentionMenuManual(false);
        setSlashMenuManual(false);
        setEngineMenuOpen(false);
        setScopeMenuOpen(false);
        return;
      }
    }
    if (event.key !== 'Enter') return;
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    if (slashMenuOpen && filteredSlashPrompts.length > 0 && !event.shiftKey) {
      event.preventDefault();
      handlePickSlashPrompt(filteredSlashPrompts[0]);
      return;
    }
    if (event.shiftKey) return;
    if (isWide || event.metaKey || event.ctrlKey) {
      event.preventDefault();
      void sendPrompt(input);
    }
  };

  const openAiSettings = () => {
    actions.closeAiSheet();
    actions.openSettingsSection('ai');
  };

  const startNewChat = () => {
    if (running) stopGeneration();
    const fresh = createEmptyThread(activeScope);
    activeThreadIdRef.current = fresh.id;
    setActiveThread(fresh);
    actions.setAiActiveThreadId(fresh.id);
    setHistoryOpen(false);
    setMentions([]);
    setEditingMsgIndex(null);
    setMentionMenuManual(false);
    setSlashMenuManual(false);
    if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      inputRef.current?.focus();
      focusTimerRef.current = null;
    }, 60);
  };

  const handleSelectThread = (thread: AiChatThread) => {
    if (running) stopGeneration();
    activeThreadIdRef.current = thread.id;
    setActiveThread(thread);
    actions.setAiActiveThreadId(thread.id);
    setHistoryOpen(false);
    setEditingMsgIndex(null);
    setMentionMenuManual(false);
    setSlashMenuManual(false);
  };

  const handleDeleteThread = (threadId: string) => {
    const nextThreads = deleteChatThread(threadsRef.current, threadId);
    threadsRef.current = nextThreads;
    setThreads(nextThreads);
    saveChatThreads(nextThreads);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AI_THREADS_SYNC_EVENT));
    }
    if (activeThread.id === threadId) {
      const fallback = nextThreads.find((t) => !t.archived) ?? createEmptyThread(activeScope);
      activeThreadIdRef.current = fallback.id;
      setActiveThread(fallback);
      actions.setAiActiveThreadId(fallback.id);
    }
    setWorkbenchConfirmDeleteId((prev) => (prev === threadId ? null : prev));
    actions.issueToast('已删除该条聊天记录');
  };

  const handleArchiveThread = (threadId: string, archived: boolean) => {
    const existsInList = threadsRef.current.some((t) => t.id === threadId);
    let baseThreads = threadsRef.current;
    if (!existsInList && activeThread.id === threadId && activeThread.messages.length > 0) {
      baseThreads = upsertChatThread(baseThreads, activeThread);
    }
    const nextThreads = setChatThreadArchived(baseThreads, threadId, archived);
    threadsRef.current = nextThreads;
    setThreads(nextThreads);
    saveChatThreads(nextThreads);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AI_THREADS_SYNC_EVENT));
    }
    if (activeThread.id === threadId) {
      if (archived) {
        const fallback = nextThreads.find((t) => !t.archived) ?? createEmptyThread(activeScope);
        activeThreadIdRef.current = fallback.id;
        setActiveThread(fallback);
        actions.setAiActiveThreadId(fallback.id);
      } else {
        setActiveThread((prev) => {
          const { archived: _a, ...rest } = prev;
          void _a;
          return rest;
        });
      }
    }
    actions.issueToast(archived ? '已归档该对话' : '已取消归档');
  };

  const handleRenameThread = (threadId: string, title: string) => {
    const nextThreads = renameChatThread(threadsRef.current, threadId, title);
    threadsRef.current = nextThreads;
    setThreads(nextThreads);
    saveChatThreads(nextThreads);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AI_THREADS_SYNC_EVENT));
    }
    if (activeThread.id === threadId) {
      setActiveThread((prev) => ({ ...prev, title }));
    }
  };

  const handleClearAllThreads = () => {
    threadsRef.current = [];
    setThreads([]);
    saveChatThreads([]);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AI_THREADS_SYNC_EVENT));
    }
    const fresh = createEmptyThread(activeScope);
    activeThreadIdRef.current = fresh.id;
    setActiveThread(fresh);
    actions.setAiActiveThreadId(fresh.id);
    setHistoryOpen(false);
    actions.issueToast('已清空全部聊天记录');
  };

  const handleSaveThreadAsCard = () => {
    if (activeThread.messages.length === 0) {
      actions.issueToast('当前对话暂无可沉淀的内容');
      return;
    }
    const body = activeThread.messages
      .map((m) => (m.role === 'user' ? `## 提问\n\n${m.content}` : `## 回复\n\n${m.content}`))
      .join('\n\n---\n\n');
    const cardId = actions.crystallizeTextToCard({
      title: activeThread.title || 'Lumir AI 对话记录',
      markdown: body,
      prompt: activeThread.title || '对话沉淀',
      model: aiSettings.model || 'local-crystal',
    });
    if (cardId) {
      actions.openEditor(cardId, 'full');
    }
  };

  const activeScopeLabel = useMemo(() => {
    if (activeScope === 'current' && openEditorCard) {
      return `当前 · ${cardLabel(openEditorCard).slice(0, 8)}`;
    }
    if (activeScope === 'selected' && selectedCount > 0) {
      return `已选 ${selectedCount} 张`;
    }
    if (activeScope === 'vault') {
      return `${view.currentVault.icon} ${view.currentVault.title}`;
    }
    return `全库 · ${totalCardCount}`;
  }, [activeScope, openEditorCard, selectedCount, view.currentVault, totalCardCount]);

  const companionBody = historyOpen ? (
    <ChatHistoryPanel
      threads={threads}
      activeThreadId={activeThread.id}
      onSelect={handleSelectThread}
      onNewChat={startNewChat}
      onDelete={handleDeleteThread}
      onArchive={handleArchiveThread}
      onRename={handleRenameThread}
      onClearAll={handleClearAllThreads}
      onClose={() => setHistoryOpen(false)}
    />
  ) : (
    <div className="flex min-h-0 flex-1 flex-col bg-paper" data-ai-companion="true">
      {/* 对话流：作用域已收进底部输入框上下文胶囊，顶部不再叠多层筛选条 */}
      <div ref={scrollRef} className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-3.5 py-3.5">
        {messages.length === 0 ? (
          <div className="flex min-h-full flex-col justify-between gap-4 py-1">
            <div className="space-y-2 pt-1">
              <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent-50 text-accent-600 ring-1 ring-accent-200/70">
                <Icon name="sparkles" className="h-4.5 w-4.5" />
              </div>
              <h3 className="text-headline font-semibold tracking-tight text-ink-900">
                {openEditorCard ? `伴随写作 · ${cardLabel(openEditorCard).slice(0, 18)}` : '记、理、编排，一句话开始'}
              </h3>
              <p className="text-caption leading-relaxed text-ink-400">
                {openEditorCard
                  ? '已读取当前文档内容。你可以让我提炼要点、推荐标签、补充结构或查找库内关联笔记。'
                  : '拆卡入库、整理标签、编排视图或溯源问答，所有改动均先出提案卡，支持一键撤销。'}
              </p>
            </div>

            <div className="mt-5 space-y-2">
              <p className="text-micro font-medium text-ink-400">此刻可以试试</p>
              <div className="flex flex-col gap-1.5">
                {starterPrompts.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      if (item.text.endsWith('1. ')) {
                        setInput(item.text);
                        inputRef.current?.focus();
                      } else {
                        void sendPrompt(item.text);
                      }
                    }}
                    className="press flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-left text-caption font-medium text-ink-700 shadow-hairline transition-colors hover:border-accent-300 hover:text-ink-900"
                  >
                    <span className="truncate">{item.label}</span>
                    <Icon name="arrowUpRight" className="h-3.5 w-3.5 shrink-0 text-ink-300" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {messages.map((msg, msgIdx) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="group flex flex-col items-end gap-1">
                    {msg.mentions && msg.mentions.length > 0 ? (
                      <div className="flex max-w-[88%] flex-wrap justify-end gap-1">
                        {msg.mentions.map((m) => (
                          <MentionChip key={`${m.kind}:${m.id}`} mention={m} />
                        ))}
                      </div>
                    ) : null}
                    <div className="flex max-w-[88%] min-w-0 items-end gap-1">
                      {!running ? (
                        <button
                          type="button"
                          onClick={() => handleEditUserMessage(msgIdx)}
                          title="编辑并重发"
                          aria-label="编辑并重发这条消息"
                          className="press mb-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-300 opacity-0 transition-opacity hover:bg-paper-deep hover:text-ink-700 group-hover:opacity-100 focus:opacity-100"
                        >
                          <Icon name="edit" className="h-3 w-3" />
                        </button>
                      ) : null}
                      <div className="min-w-0 max-w-full whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ink-900 px-3.5 py-2.5 text-body leading-relaxed text-white shadow-hairline [overflow-wrap:anywhere]">
                        {msg.content}
                      </div>
                    </div>
                  </div>
                );
              }
              const isLastAssistant = msgIdx === messages.length - 1;
              const pendingProposals = (msg.proposals ?? []).filter((p) => !appliedMap[p.id]);

              return (
                <div
                  key={msg.id}
                  data-ai-message="assistant"
                  className="rounded-2xl rounded-bl-md border border-line/90 bg-surface p-3.5 shadow-hairline"
                >
                  {msg.steps && msg.steps.length > 0 ? (
                    <TraceStepsBar steps={msg.steps} streaming={msg.streaming} />
                  ) : null}

                  {msg.retrievedCards && msg.retrievedCards.length > 0 ? (
                    <RetrievedCardsBar refs={msg.retrievedCards} onOpenCard={actions.openCardFromAi} />
                  ) : null}

                  {msg.content ? (
                    <MessageProse
                      content={msg.content}
                      cardTitleMap={cardTitleMap}
                      onOpenCard={actions.openCardFromAi}
                      onClickTag={handleClickTagFromProse}
                    />
                  ) : msg.streaming ? (
                    <div className="flex items-center gap-2 py-1 text-caption text-ink-400">
                      <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-accent-500" />
                      <span>{statusText || 'Lumir AI 思考中…'}</span>
                    </div>
                  ) : null}

                  {msg.proposals?.map((proposal) => (
                    <ProposalCard
                      key={proposal.id}
                      proposal={proposal}
                      appliedRecord={appliedMap[proposal.id]}
                      onApply={handleApplyProposal}
                      onOpenCard={actions.openCardFromAi}
                      onNavigateTarget={handleNavigateTarget}
                    />
                  ))}

                  {pendingProposals.length >= 2 && !msg.streaming ? (
                    <div className="mt-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() => handleApplyAllProposals(pendingProposals)}
                        className="press inline-flex h-8 items-center gap-1 rounded-lg bg-ink-900 px-3 text-micro font-medium text-white hover:bg-ink-800"
                      >
                        <Icon name="check" className="h-3.5 w-3.5" />
                        一键全部应用 ({pendingProposals.length})
                      </button>
                    </div>
                  ) : null}

                  {msg.warning ? (
                    <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-micro text-amber-800">
                      <span className="min-w-0 flex-1 leading-snug">{msg.warning}</span>
                      <button
                        type="button"
                        onClick={openAiSettings}
                        className="shrink-0 font-medium underline underline-offset-2"
                      >
                        检查接口
                      </button>
                    </div>
                  ) : null}

                  {!msg.streaming && msg.content ? (
                    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line-soft/70 pt-2">
                      <span className="truncate text-[11px] text-ink-400">
                        {msg.model && msg.model !== 'local-crystal' ? msg.model : t('本地引擎', 'Local Engine')}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg)}
                          title="复制回复"
                          aria-label="复制回复"
                          className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-paper-deep hover:text-ink-800"
                        >
                          <Icon name="copy" className="h-3.5 w-3.5" />
                        </button>
                        {isLastAssistant && !running ? (
                          <button
                            type="button"
                            onClick={handleRegenerateLast}
                            title="重新生成"
                            aria-label="重新生成"
                            className="press grid h-7 w-7 place-items-center rounded-lg text-ink-400 hover:bg-paper-deep hover:text-ink-800"
                          >
                            <Icon name="refresh" className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                        {openEditorCard ? (
                          <button
                            type="button"
                            onClick={() => handleInsertToOpenDoc(msg)}
                            data-ai-insert-doc="true"
                            className="press inline-flex items-center gap-1 rounded-lg bg-accent-50 px-2 py-1 text-[11px] font-medium text-accent-700 transition-colors hover:bg-accent-100"
                          >
                            <Icon name="plus" className="h-3 w-3" />
                            插入文档
                          </button>
                        ) : null}
                        {!msg.proposals?.some((p) => p.kind === 'create_cards' || p.kind === 'craft_card') ? (
                          <button
                            type="button"
                            onClick={() => handleCrystallizeMessage(msg)}
                            className={cn(
                              'press inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors',
                              msg.crystallizedCardId
                                ? 'bg-jade-50 text-jade-700'
                                : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
                            )}
                          >
                            <Icon name={msg.crystallizedCardId ? 'check' : 'sparkle'} className="h-3 w-3" />
                            {msg.crystallizedCardId ? '已存为卡片' : '存为卡片'}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
            {followUpSuggestions.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {followUpSuggestions.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => void sendPrompt(item.text)}
                    className="press inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-600 transition-colors hover:border-accent-300 hover:text-accent-700"
                  >
                    <Icon name="sparkle" className="h-3 w-3 text-accent-500" />
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* 底部输入栏 */}
      <div className="relative shrink-0 border-t border-line-soft bg-surface/95 px-3 pb-safe pt-2 backdrop-blur-xl">
        {/* `@` 精准上下文引用浮层 */}
        {mentionPickerOpen ? (
          <MentionPickerPopover
            query={mentionQuery}
            options={mentionOptions}
            selectedKeys={selectedMentionKeys}
            onPick={handlePickMention}
            onClose={() => {
              setMentionMenuManual(false);
              if (typingMentionMatch !== null) {
                setInput((prev) => prev.replace(/@[^\s@\n]{0,20}$/, ''));
              }
            }}
          />
        ) : null}

        {/* `/` 快捷指令与自定义模板浮层 */}
        {slashMenuOpen ? (
          <SlashCommandPopover
            query={slashQuery}
            prompts={filteredSlashPrompts}
            onPick={handlePickSlashPrompt}
            onAddCustom={handleAddCustomPrompt}
            onDeleteCustom={handleDeleteCustomPrompt}
            onClose={() => {
              setSlashMenuManual(false);
              if (typingSlashMatch !== null) setInput('');
            }}
          />
        ) : null}

        {/* 作用域切换浮层：紧贴底部上下文胶囊弹出，告别顶部多层叠罗汉 */}
        {scopeMenuOpen ? (
          <div className="absolute bottom-full left-3 z-20 mb-2 w-60 animate-pop-in rounded-2xl border border-line bg-surface p-1.5 shadow-float">
            <p className="px-2 pb-1 pt-1 text-[11px] font-semibold text-ink-400">对话参考范围</p>
            {openEditorCard ? (
              <button
                type="button"
                onClick={() => {
                  setScopeOverride('current');
                  setScopeMenuOpen(false);
                }}
                className={cn(
                  'press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-caption transition-colors',
                  activeScope === 'current'
                    ? 'bg-accent-50 font-medium text-accent-700'
                    : 'text-ink-700 hover:bg-paper-deep',
                )}
              >
                <span className="truncate">当前文档 · {cardLabel(openEditorCard).slice(0, 14)}</span>
                {activeScope === 'current' ? (
                  <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" strokeWidth={2.5} />
                ) : null}
              </button>
            ) : null}
            {selectedCount > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setScopeOverride('selected');
                  setScopeMenuOpen(false);
                }}
                className={cn(
                  'press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-caption transition-colors',
                  activeScope === 'selected'
                    ? 'bg-accent-50 font-medium text-accent-700'
                    : 'text-ink-700 hover:bg-paper-deep',
                )}
              >
                <span className="truncate">已选卡片 · {selectedCount} 张</span>
                {activeScope === 'selected' ? (
                  <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" strokeWidth={2.5} />
                ) : null}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setScopeOverride('vault');
                setScopeMenuOpen(false);
              }}
              className={cn(
                'press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-caption transition-colors',
                activeScope === 'vault'
                  ? 'bg-accent-50 font-medium text-accent-700'
                  : 'text-ink-700 hover:bg-paper-deep',
              )}
            >
              <span className="truncate">
                当前主库 · {view.currentVault.icon} {view.currentVault.title}
              </span>
              {activeScope === 'vault' ? (
                <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" strokeWidth={2.5} />
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => {
                setScopeOverride('all');
                setScopeMenuOpen(false);
              }}
              className={cn(
                'press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-caption transition-colors',
                activeScope === 'all'
                  ? 'bg-accent-50 font-medium text-accent-700'
                  : 'text-ink-700 hover:bg-paper-deep',
              )}
            >
              <span className="truncate">全部知识库 · {totalCardCount} 张</span>
              {activeScope === 'all' ? (
                <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" strokeWidth={2.5} />
              ) : null}
            </button>
            {inCanvas && view.currentView ? (
              <div className="mt-1 border-t border-line-soft px-2.5 pt-1.5 pb-0.5 text-[11px] text-ink-400">
                当前画布：{view.currentView.title}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 行内快捷模型切换浮层：支持秒切提供方（独立记忆 Key）及常用模型 */}
        {engineMenuOpen ? (
          <div className="absolute bottom-full left-3 z-20 mb-2 w-64 animate-pop-in rounded-2xl border border-line bg-surface p-1.5 shadow-float">
            <p className="px-2 pb-1 pt-1 text-[11px] font-semibold text-ink-400">切换对话引擎</p>
            {(['local', 'ollama', 'openai', 'claude', 'deepseek'] as const).map((mode) => {
              const preset = AI_PROVIDER_PRESETS[mode];
              const active = aiSettings.mode === mode;
              const configured = isProviderModeConfigured(aiSettings, mode);
              return (
                <div key={mode}>
                  <button
                    type="button"
                    onClick={() => quickSwitchProvider(mode)}
                    className={cn(
                      'press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-caption transition-colors',
                      active ? 'bg-accent-50 font-medium text-accent-700' : 'text-ink-700 hover:bg-paper-deep',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          mode === 'local' ? 'bg-ink-400' : configured ? 'bg-jade-500' : 'bg-ink-200',
                        )}
                      />
                      <span className="truncate">{preset.label}</span>
                    </span>
                    {active ? (
                      <Icon name="check" className="h-3.5 w-3.5 shrink-0 text-accent-600" strokeWidth={2.5} />
                    ) : !configured && mode !== 'local' ? (
                      <span className="shrink-0 text-[10px] text-ink-400">未配置</span>
                    ) : null}
                  </button>
                  {active && preset.suggestedModels.length > 1 ? (
                    <div className="flex flex-wrap gap-1 px-2.5 pb-1.5 pt-0.5">
                      {preset.suggestedModels.map((modelName) => (
                        <button
                          key={modelName}
                          type="button"
                          onClick={() => {
                            actions.setAiModel(modelName);
                            setEngineMenuOpen(false);
                            actions.issueToast(`已切换模型：${modelName}`);
                          }}
                          className={cn(
                            'press rounded-full px-2 py-0.5 font-mono text-[10px] transition-colors',
                            aiSettings.model === modelName
                              ? 'bg-ink-900 text-white'
                              : 'border border-line bg-paper text-ink-600 hover:border-accent-300',
                          )}
                        >
                          {modelName}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
            <div className="my-1 h-px bg-line-soft" />
            <button
              type="button"
              onClick={() => {
                setEngineMenuOpen(false);
                openAiSettings();
              }}
              className="press flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-micro font-medium text-ink-500 hover:bg-paper-deep hover:text-ink-900"
            >
              <Icon name="settings" className="h-3.5 w-3.5" />
              配置 API Key 与写作偏好…
            </button>
          </div>
        ) : null}

        {/* 编辑重发提示条 */}
        {editingMsgIndex !== null ? (
          <div className="mb-1.5 flex items-center justify-between rounded-xl bg-accent-50/80 px-2.5 py-1 text-[11px] text-accent-700">
            <span>正在编辑重发历史消息（发送后将从此步重新生成）</span>
            <button
              type="button"
              onClick={() => {
                setEditingMsgIndex(null);
                setInput('');
                setMentions([]);
              }}
              className="press font-medium underline underline-offset-2"
            >
              取消
            </button>
          </div>
        ) : null}

        {/* 已附加的 `@` 精准上下文胶囊 */}
        {mentions.length > 0 ? (
          <div className="mb-1.5 flex flex-wrap items-center gap-1">
            {mentions.map((m) => (
              <MentionChip
                key={`${m.kind}:${m.id}`}
                mention={m}
                onRemove={() =>
                  setMentions((prev) => prev.filter((item) => !(item.kind === m.kind && item.id === m.id)))
                }
              />
            ))}
          </div>
        ) : null}

        <div className="flex items-end gap-2 rounded-2xl border border-line bg-paper px-3 py-2 focus-within:border-accent-400 focus-within:bg-surface">
          {/* CSS Grid 镜像撑高：纯布局驱动，多行输入与长文自动换行实时增高，超过 160px 后内部滚动 */}
          <div className="grid min-w-0 flex-1 [&>*]:col-start-1 [&>*]:row-start-1">
            <div
              aria-hidden="true"
              className="pointer-events-none invisible max-h-40 min-h-[26px] overflow-hidden whitespace-pre-wrap break-words py-0.5 text-body leading-[22px] [overflow-wrap:anywhere]"
            >
              {input ? `${input}\u200b` : ' '}
            </div>
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                openEditorCard
                  ? '输入 / 唤出指令，@ 引用其他卡片，或直接提问…'
                  : '输入 @ 引用卡片/视图，/ 用快捷指令，或直接说…'
              }
              aria-label="向 Lumir AI 发消息"
              className="h-full max-h-40 min-h-[26px] w-full resize-none overflow-y-auto bg-transparent py-0.5 text-body leading-[22px] text-ink-800 outline-none placeholder:text-ink-400 break-words [overflow-wrap:anywhere]"
            />
          </div>
          {running ? (
            <button
              type="button"
              onClick={stopGeneration}
              aria-label="停止生成"
              className="press grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-rose-600 text-white transition-colors hover:bg-rose-500"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void sendPrompt(input)}
              disabled={!input.trim()}
              aria-label="发送给 Lumir AI"
              data-ai-send="true"
              className="press grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ink-900 text-white transition-opacity hover:bg-ink-800 disabled:opacity-25"
            >
              <Icon name="send" className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-1 px-0.5 pb-1 text-[11px] text-ink-400">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setEngineMenuOpen(false);
                setMentionMenuManual(false);
                setSlashMenuManual(false);
                setScopeMenuOpen((prev) => !prev);
              }}
              title="切换 AI 参考范围"
              data-ai-scope-btn="true"
              className={cn(
                'press inline-flex h-6 max-w-[108px] items-center gap-1 rounded-md border px-1.5 font-medium transition-colors',
                scopeMenuOpen
                  ? 'border-accent-200 bg-accent-50 text-accent-700'
                  : 'border-line bg-paper text-ink-600 hover:border-line-strong hover:text-ink-900',
              )}
            >
              <span className="truncate">{activeScopeLabel}</span>
              <Icon name="chevronUp" className="h-2.5 w-2.5 shrink-0 opacity-60" />
            </button>
            <button
              type="button"
              onClick={() => {
                setEngineMenuOpen(false);
                setScopeMenuOpen(false);
                setSlashMenuManual(false);
                setMentionMenuManual((prev) => !prev);
              }}
              aria-label="引用卡片、视图、主库或标签"
              title="引用上下文 (@)"
              data-ai-mention-btn="true"
              className={cn(
                'press inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 font-medium transition-colors',
                mentionPickerOpen
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <span className="font-mono text-[12px]">@</span>
              <span className="hidden xl:inline">引用</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEngineMenuOpen(false);
                setScopeMenuOpen(false);
                setMentionMenuManual(false);
                setSlashMenuManual((prev) => !prev);
              }}
              aria-label="快捷指令与自定义模板"
              title="快捷指令 (/)"
              data-ai-slash-btn="true"
              className={cn(
                'press inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 font-medium transition-colors',
                slashMenuOpen
                  ? 'bg-accent-50 text-accent-700'
                  : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
              )}
            >
              <span className="font-mono text-[12px]">/</span>
              <span className="hidden xl:inline">指令</span>
            </button>
            <span className="mx-0.5 h-3 w-px bg-line-soft" aria-hidden="true" />
            <button
              type="button"
              onClick={() => {
                setScopeMenuOpen(false);
                setMentionMenuManual(false);
                setSlashMenuManual(false);
                setEngineMenuOpen((prev) => !prev);
              }}
              className="inline-flex min-w-0 items-center gap-1 truncate rounded-md px-1 py-0.5 hover:bg-paper-deep hover:text-ink-700"
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  aiSettings.mode === 'local' || !aiSettings.apiKey.trim() ? 'bg-ink-300' : 'bg-jade-500',
                )}
              />
              <span className="truncate">{engineLabel}</span>
              <Icon name={engineMenuOpen ? 'chevronDown' : 'chevronUp'} className="h-3 w-3 shrink-0 opacity-60" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  const activeThreadCount = useMemo(() => threads.filter((t) => !t.archived).length, [threads]);
  const archivedThreadCount = threads.length - activeThreadCount;

  const headerActions = (
    <div className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => setHistoryOpen((prev) => !prev)}
        title="查看聊天记录与已归档对话"
        aria-label="查看聊天记录"
        data-ai-history-toggle="true"
        className={cn(
          'press inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-micro font-medium transition-colors',
          historyOpen
            ? 'bg-accent-50 text-accent-700'
            : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
        )}
      >
        <Icon name="clock" className="h-3.5 w-3.5 shrink-0" />
        <span>记录</span>
        {activeThreadCount > 0 ? (
          <span className="rounded-full bg-paper-deep px-1.5 font-mono text-[10px] text-ink-500">
            {activeThreadCount}
          </span>
        ) : null}
      </button>
      {getActiveAiSheetActions({
        state,
        actions,
        lang: state.db.prefs.language === 'en' ? 'en' : 'zh',
        t,
      }).map((act) => (
        <button
          key={act.id}
          type="button"
          onClick={act.run}
          title={act.title ?? act.label}
          className="press inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-micro font-medium text-ink-500 hover:bg-paper-deep hover:text-accent-700"
        >
          <Icon name={act.icon} className="h-3.5 w-3.5 shrink-0" />
          <span>{act.label}</span>
        </button>
      ))}
      {messages.length > 0 ? (
        <button
          type="button"
          onClick={() => handleArchiveThread(activeThread.id, !activeThread.archived)}
          title={activeThread.archived ? '取消归档当前对话' : '归档当前对话'}
          aria-label={activeThread.archived ? '取消归档当前对话' : '归档当前对话'}
          data-ai-archive-active="true"
          className={cn(
            'press grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors',
            activeThread.archived
              ? 'bg-accent-50 text-accent-700 hover:bg-accent-100'
              : 'text-ink-500 hover:bg-paper-deep hover:text-ink-900',
          )}
        >
          <Icon name="archive" className="h-3.5 w-3.5" />
        </button>
      ) : null}
      {messages.length > 0 ? (
        <button
          type="button"
          onClick={startNewChat}
          title={t('开启新对话', 'New chat')}
          className="press inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-micro font-medium text-ink-500 hover:bg-paper-deep hover:text-ink-900"
        >
          <Icon name="plus" className="h-3.5 w-3.5 shrink-0" />
          <span>{t('新对话', 'New Chat')}</span>
        </button>
      ) : null}
    </div>
  );

  // Lumir 2.0：独立全页 AI 工作台（AGY / Codex 式左历史栏 + 居中对话与提案审批，一源双态可一键收回右栏）
  if (workbench) {
    const q = workbenchSearch.trim().toLowerCase();
    const scopedWorkbenchThreads = threads.filter((t) =>
      workbenchTab === 'archived' ? Boolean(t.archived) : !t.archived,
    );
    const filteredWorkbenchThreads = q
      ? scopedWorkbenchThreads.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.messages.some((m) => m.content.toLowerCase().includes(q)),
        )
      : scopedWorkbenchThreads;

    return (
      <section
        aria-label={t('Lumir AI 工作台', 'Lumir AI Workbench')}
        data-ai-workbench="true"
        className="@container relative flex min-h-0 flex-1 overflow-hidden bg-paper"
      >
        {/* 顶栏右侧仅保留「收回右栏」形态切换；历史折展、归档、存入笔记收归页内，引擎切换保留在底部输入栏 */}
        {!suppressTopbarSlot ? (
          <TopbarSlot>
            <button
              type="button"
              onClick={() => {
                actions.setAiActiveThreadId(activeThread.id);
                actions.collapseAiToRightDock();
              }}
              title="回到刚才的文档或画布，同时把当前对话无缝缩回右侧伴随栏"
              className="press inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2.5 text-[12px] font-medium text-ink-700 transition-colors hover:border-line-strong hover:text-ink-950"
            >
              <Icon name="panelRight" className="h-3.5 w-3.5" />
              <span className="hidden md:inline">收回右栏</span>
            </button>
          </TopbarSlot>
        ) : null}

        {/* 左内栏：对话历史列表（232px，窄窗格自动隐去避免挤压对话流） */}
        {workbenchHistoryOpen ? (
          <aside className="hidden @[640px]:flex w-[224px] shrink-0 flex-col overflow-hidden border-r border-line bg-paper-deep/55">
            <div className="shrink-0 space-y-2 border-b border-line-soft p-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={startNewChat}
                  className="press flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg bg-ink-950 px-3 text-[12px] font-medium text-surface transition-opacity hover:opacity-90"
                >
                  <Icon name="plus" className="h-3.5 w-3.5" strokeWidth={2.2} />
                  <span>新对话</span>
                </button>
                <button
                  type="button"
                  onClick={() => setWorkbenchHistoryOpen(false)}
                  title="收起对话历史栏"
                  aria-label="收起对话历史栏"
                  className="press grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-surface text-ink-500 transition-colors hover:border-line-strong hover:text-ink-950"
                >
                  <Icon name="chevronLeft" className="h-3.5 w-3.5" />
                </button>
              </div>
              <input
                type="text"
                value={workbenchSearch}
                onChange={(e) => setWorkbenchSearch(e.target.value)}
                placeholder="搜索历史对话…"
                aria-label="搜索历史对话"
                className="h-7 w-full rounded-md border border-line bg-surface px-2.5 text-[11.5px] text-ink-950 outline-none focus:border-accent-400"
              />
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-black/[0.045] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setWorkbenchTab('active');
                    setWorkbenchConfirmDeleteId(null);
                  }}
                  className={cn(
                    'h-6 rounded-md font-medium transition-colors',
                    workbenchTab === 'active'
                      ? 'bg-surface text-ink-950 shadow-hairline'
                      : 'text-ink-500 hover:text-ink-800',
                  )}
                >
                  对话 ({activeThreadCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWorkbenchTab('archived');
                    setWorkbenchConfirmDeleteId(null);
                  }}
                  className={cn(
                    'h-6 rounded-md font-medium transition-colors',
                    workbenchTab === 'archived'
                      ? 'bg-surface text-ink-950 shadow-hairline'
                      : 'text-ink-500 hover:text-ink-800',
                  )}
                >
                  已归档 ({archivedThreadCount})
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {filteredWorkbenchThreads.length === 0 ? (
                <p className="px-2 py-8 text-center text-[11.5px] text-ink-400">
                  {scopedWorkbenchThreads.length === 0
                    ? workbenchTab === 'archived'
                      ? '暂无已归档对话'
                      : '发起对话后将自动保存于此'
                    : '没有匹配的对话记录'}
                </p>
              ) : (
                filteredWorkbenchThreads.map((th) => {
                  const active = th.id === activeThread.id;
                  const hasApplied = Object.keys(th.appliedProposals ?? {}).length > 0;
                  const isConfirming = workbenchConfirmDeleteId === th.id;

                  if (isConfirming) {
                    return (
                      <div
                        key={th.id}
                        className="rounded-lg border border-rose-300 bg-rose-50/70 px-2.5 py-2"
                      >
                        <p className="truncate text-[11.5px] font-semibold text-rose-700">
                          确认删除此对话？
                        </p>
                        <div className="mt-1.5 flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setWorkbenchConfirmDeleteId(null)}
                            className="press h-6 rounded-md border border-line bg-surface px-2 text-[11px] font-medium text-ink-600 hover:text-ink-900"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            data-ai-confirm-delete={th.id}
                            onClick={() => handleDeleteThread(th.id)}
                            className="press h-6 rounded-md bg-rose-600 px-2 text-[11px] font-medium text-white hover:bg-rose-700"
                          >
                            确认删除
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={th.id}
                      onClick={() => handleSelectThread(th)}
                      className={cn(
                        'group/th flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-2 transition-colors',
                        active ? 'bg-surface shadow-hairline' : 'hover:bg-black/[0.04]',
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div
                          className={cn(
                            'truncate text-[12px]',
                            active ? 'font-semibold text-ink-950' : 'text-ink-700',
                          )}
                        >
                          {th.title || '新对话'}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-ink-400">
                          <span className="font-mono tabular-nums">{formatRelativeTime(th.updatedAt)}</span>
                          <span>·</span>
                          <span className="font-mono">{th.messages.length} 条</span>
                          {hasApplied ? (
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-jade-600"
                              title="含已应用提案"
                            />
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleArchiveThread(th.id, !th.archived);
                        }}
                        title={th.archived ? '取消归档' : '归档此对话'}
                        aria-label={th.archived ? `取消归档对话 ${th.title}` : `归档对话 ${th.title}`}
                        className="hidden h-5 w-5 shrink-0 place-items-center rounded text-ink-400 hover:bg-black/[0.06] hover:text-ink-800 group-hover/th:grid"
                      >
                        <Icon name="archive" className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setWorkbenchConfirmDeleteId(th.id);
                        }}
                        title="删除此对话"
                        aria-label={`删除对话 ${th.title}`}
                        className="hidden h-5 w-5 shrink-0 place-items-center rounded text-ink-400 hover:bg-rose-50 hover:text-rose-600 group-hover/th:grid"
                      >
                        <Icon name="trash" className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        ) : null}

        {/* 右主区：页内会话头栏 + 居中阅读列容器承载完整伴随对话与提案审批流 */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line-soft px-4">
            <div className="flex min-w-0 items-center gap-2">
              {!workbenchHistoryOpen ? (
                <button
                  type="button"
                  onClick={() => setWorkbenchHistoryOpen(true)}
                  title="展开对话历史栏"
                  className="press inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[12px] font-medium text-ink-600 transition-colors hover:border-line-strong hover:text-ink-950"
                >
                  <Icon name="clock" className="h-3.5 w-3.5" />
                  <span>历史</span>
                </button>
              ) : null}
              <span className="truncate text-[13px] font-semibold text-ink-900">
                {activeThread.messages.length > 0 ? activeThread.title || '新对话' : '新对话'}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {getActiveAiSheetActions({
                state,
                actions,
                lang: state.db.prefs.language === 'en' ? 'en' : 'zh',
                t,
              }).map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={act.run}
                  title={act.title ?? act.label}
                  className="press inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-micro font-medium text-ink-500 hover:bg-paper-deep hover:text-accent-700"
                >
                  <Icon name={act.icon} className="h-3.5 w-3.5 shrink-0" />
                  <span>{act.label}</span>
                </button>
              ))}
              {messages.length > 0 ? (
                <button
                  type="button"
                  onClick={() => handleArchiveThread(activeThread.id, !activeThread.archived)}
                  title={activeThread.archived ? '取消归档此对话' : '归档此对话'}
                  className={cn(
                    'press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors',
                    activeThread.archived
                      ? 'bg-accent-50 text-accent-700 hover:bg-accent-100'
                      : 'text-ink-600 hover:bg-black/[0.05] hover:text-ink-950',
                  )}
                >
                  <Icon name="archive" className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{activeThread.archived ? '取消归档' : '归档'}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleSaveThreadAsCard}
                title="将本会话沉淀为正式笔记卡片"
                className="press inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-600 transition-colors hover:bg-black/[0.05] hover:text-ink-950"
              >
                <Icon name="file" className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">存入笔记</span>
              </button>
            </div>
          </div>

          <div className="mx-auto flex min-h-0 w-full max-w-[780px] flex-1 flex-col overflow-hidden">
            {companionBody}
          </div>
        </div>
      </section>
    );
  }

  // 桌面右栏嵌入式呈现：极简 34px 会话副条 + 「⤢ 展开工作台」一键升维
  if (embedded) {
    return (
      <div
        role="region"
        aria-label="Lumir AI"
        data-ai-sheet="true"
        data-ai-embedded="true"
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-paper"
      >
        <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-line-soft/75 bg-paper px-2.5">
          <span className="min-w-0 truncate text-[12px] font-medium text-ink-500">
            {activeThread.messages.length > 0 ? activeThread.title : t('新对话', 'New Chat')}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {headerActions}
            <button
              type="button"
              onClick={() => {
                actions.setAiActiveThreadId(activeThread.id);
                actions.openAiWorkbench({ threadId: activeThread.id });
              }}
              title={t('在中央主工作区展开完整 AI 工作台（含历史列表与宽幅提案审阅）', 'Expand full AI Workbench in main pane')}
              className="press inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-micro font-medium text-accent-700 transition-colors hover:bg-accent-50"
            >
              <Icon name="expand" className="h-3 w-3 shrink-0" />
              <span>{t('工作台', 'Workbench')}</span>
            </button>
          </div>
        </div>
        {companionBody}
      </div>
    );
  }

  // 平板 / 桌面：右侧伴随抽屉（role="dialog"，非 aside），保留左侧卡片流/画布/编辑器可见
  if (isWide) {
    if (!open) return null;
    return (
      <div className="pointer-events-none absolute inset-0 z-[85] flex justify-end">
        <button
          type="button"
          aria-label="关闭 Lumir AI"
          onClick={actions.closeAiSheet}
          className="pointer-events-auto flex-1 cursor-default bg-ink-950/15 animate-fade-in"
        />
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Lumir AI"
          data-ai-sheet="true"
          className="pointer-events-auto flex h-full w-[min(440px,44vw)] min-w-[340px] animate-shelf-in flex-col border-l border-line bg-paper shadow-sheet"
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-surface/90 px-4 py-3 backdrop-blur-xl">
            <div className="flex min-w-0 items-center gap-2">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-accent-50 text-accent-600">
                <Icon name="sparkles" className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-body-lg font-semibold text-ink-900">Lumir AI</h2>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {headerActions}
              <button
                type="button"
                onClick={actions.closeAiSheet}
                aria-label="关闭 Lumir AI"
                className="press grid h-8 w-8 place-items-center rounded-lg text-ink-400 hover:bg-paper-deep hover:text-ink-800"
              >
                <Icon name="close" className="h-4 w-4" />
              </button>
            </div>
          </header>
          {companionBody}
        </div>
      </div>
    );
  }

  // 手机端：统一阻尼暖纸底部抽屉
  return (
    <Sheet
      open={open}
      onClose={actions.closeAiSheet}
      tone="light"
      title={
        <span className="inline-flex items-center gap-1.5">
          <Icon name="sparkles" className="h-4 w-4 text-accent-600" />
          <span>Lumir AI</span>
        </span>
      }
      headerAction={headerActions}
      maxHeight="92%"
      minHeight="70%"
      zIndexClass="z-[85]"
      panelAttrs={{ 'data-ai-sheet': 'true' }}
    >
      <div className="flex h-[min(74dvh,640px)] flex-col">{companionBody}</div>
    </Sheet>
  );
}
