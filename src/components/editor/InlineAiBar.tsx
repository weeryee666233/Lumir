/**
 * 文档内联 AI 写作条（Notion AI 风格）：
 *
 * - 选区模式（选中了文本）：提供润色、精简、扩写、切换语气、翻译、纠错、提炼要点、转待办；
 *   生成后支持「替换选区 / 插到下方 / 继续微调 / 放弃」；
 * - 文档模式（未选文本）：提供接着续写、总结全文、提取待办、生成大纲、头脑风暴、优缺点或自由指令；
 *   生成后支持「插到光标处 / 插到文末 / 继续微调 / 放弃」。
 *
 * 整个面板挂在编辑器底部 Dock 上方，不离开文档、不遮挡正文阅读，所有落盘走 BlockNote 事务，天然支持单步撤销。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  INLINE_AI_ACTIONS,
  INLINE_REFINE_CHIPS,
  providerDisplayName,
  runInlineAi,
  type InlineAiActionId,
  type InlineAiMode,
} from '@/ai';
import { Icon } from '@/components/Icon';
import { renderMathPlainText } from '@/components/MathFormula';
import { cn } from '@/components/ui';
import type { AiPrefs } from '@/domain/types';

export interface InlineAiBarProps {
  mode: InlineAiMode;
  docTitle: string;
  docMarkdown: string;
  selectedText: string;
  settings: AiPrefs;
  onReplaceSelection: (markdown: string) => void;
  onInsertAtCursor: (markdown: string) => void;
  onAppendToEnd: (markdown: string) => void;
  onOpenFullChat: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function InlineAiBar({
  mode,
  docTitle,
  docMarkdown,
  selectedText,
  settings,
  onReplaceSelection,
  onInsertAtCursor,
  onAppendToEnd,
  onOpenFullChat,
  onOpenSettings,
  onClose,
}: InlineAiBarProps) {
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState('');
  const [warning, setWarning] = useState<string | undefined>(undefined);
  const [modelUsed, setModelUsed] = useState<string>('');
  const [lastAction, setLastAction] = useState<InlineAiActionId>('custom');
  const [lastPromptText, setLastPromptText] = useState('');
  const [tab, setTab] = useState<'main' | 'tone' | 'translate'>('main');

  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, []);

  const hasSelection = mode === 'selection' && selectedText.trim().length > 0;
  const effectiveMode: InlineAiMode = hasSelection ? 'selection' : 'document';

  const visibleActions = useMemo(() => {
    return INLINE_AI_ACTIONS.filter((item) => {
      if (!item.modes.includes(effectiveMode)) return false;
      if (tab === 'tone') return item.group === 'tone';
      if (tab === 'translate') return item.group === 'translate';
      return item.group === 'edit' || item.group === 'generate';
    });
  }, [effectiveMode, tab]);

  const execute = useCallback(
    async (
      action: InlineAiActionId,
      customPrompt?: string,
      refineFrom?: string,
    ) => {
      if (running) abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setRunning(true);
      setWarning(undefined);
      setLastAction(action);
      setLastPromptText(customPrompt ?? '');
      if (!refineFrom) setOutput('');

      try {
        const res = await runInlineAi({
          mode: effectiveMode,
          action,
          customPrompt,
          docTitle,
          docMarkdown,
          selectedText: hasSelection ? selectedText : undefined,
          previousOutput: refineFrom,
          settings,
          signal: controller.signal,
          onTextDelta: (full) => setOutput(full),
        });
        setOutput(res.content);
        setModelUsed(res.model);
        setWarning(res.warning);
        setPrompt('');
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setRunning(false);
        }
      }
    },
    [docMarkdown, docTitle, effectiveMode, hasSelection, running, selectedText, settings],
  );

  const handleSubmitPrompt = () => {
    const trimmed = prompt.trim();
    if (!trimmed || running) return;
    if (output.trim()) {
      void execute(lastAction, trimmed, output);
    } else {
      void execute('custom', trimmed);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (running) {
        abortRef.current?.abort();
      } else {
        onClose();
      }
      return;
    }
    if (event.key === 'Enter') {
      const native = event.nativeEvent;
      if (native.isComposing || native.keyCode === 229) return;
      event.preventDefault();
      handleSubmitPrompt();
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleRetry = () => {
    void execute(lastAction, lastPromptText || undefined);
  };

  const selectedPreview = useMemo(() => {
    const clean = selectedText.replace(/\s+/g, ' ').trim();
    return clean.length > 44 ? `${clean.slice(0, 44)}…` : clean;
  }, [selectedText]);

  return (
    <div
      data-inline-ai-bar="true"
      className="px-3 pb-2 animate-sheet-up"
    >
      <div className="mx-auto max-w-[720px] rounded-2xl border border-line-strong/80 bg-surface/98 p-2.5 shadow-float backdrop-blur-md">
        {/* 顶栏：模式徽标 + 选区片段预览 + 切全对话 / 关闭 */}
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-50 px-2 py-0.5 text-[11px] font-semibold text-accent-700 ring-1 ring-accent-200/70">
              <Icon name="sparkles" className="h-3 w-3" />
              {hasSelection ? `选区 AI · ${selectedText.trim().length}字` : '文档 AI 写作'}
            </span>
            {hasSelection ? (
              <span className="min-w-0 truncate text-micro text-ink-400" title={selectedText}>
                「{selectedPreview}」
              </span>
            ) : (
              <span className="truncate text-micro text-ink-400">{providerDisplayName(settings)}</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onOpenFullChat}
              title="转到完整 Lumir AI 对话"
              className="press inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
            >
              <span>全对话</span>
              <Icon name="arrowUpRight" className="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label="关闭文档内联 AI"
              onClick={onClose}
              className="press grid h-6 w-6 place-items-center rounded-md text-ink-400 hover:bg-black/[0.05] hover:text-ink-800"
            >
              <Icon name="close" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 流式输出预览区 */}
        {output || running ? (
          <div className="mb-2.5 rounded-xl border border-line bg-surface p-2.5">
            {output ? (
              <div
                data-inline-ai-output="true"
                className="no-scrollbar max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-caption leading-relaxed text-ink-800"
              >
                {renderMathPlainText(output, 'inline_ai')}
              </div>
            ) : (
              <div className="flex items-center gap-2 py-1 text-caption text-ink-400">
                <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-accent-500" />
                <span>AI 正在生成内容…</span>
              </div>
            )}

            {warning ? (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
                <span className="min-w-0 flex-1">{warning}</span>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="shrink-0 font-medium underline underline-offset-2"
                >
                  检查配置
                </button>
              </div>
            ) : null}

            {/* 决策栏：Notion AI 经典替换 / 插入 / 微调 / 放弃 */}
            {!running && output.trim() ? (
              <div className="mt-2.5 space-y-2 border-t border-line-soft pt-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {hasSelection ? (
                    <>
                      <button
                        type="button"
                        data-inline-ai-replace="true"
                        onClick={() => onReplaceSelection(output)}
                        className="press inline-flex h-7 items-center gap-1 rounded-lg bg-ink-900 px-2.5 text-[12px] font-medium text-white hover:bg-ink-800"
                      >
                        <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.4} />
                        替换选区
                      </button>
                      <button
                        type="button"
                        data-inline-ai-insert="true"
                        onClick={() => onInsertAtCursor(output)}
                        className="press inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-paper px-2.5 text-[12px] font-medium text-ink-700 hover:bg-paper-deep"
                      >
                        插到下方
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-inline-ai-insert="true"
                        onClick={() => onInsertAtCursor(output)}
                        className="press inline-flex h-7 items-center gap-1 rounded-lg bg-ink-900 px-2.5 text-[12px] font-medium text-white hover:bg-ink-800"
                      >
                        <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.4} />
                        插入正文
                      </button>
                      <button
                        type="button"
                        data-inline-ai-append="true"
                        onClick={() => onAppendToEnd(output)}
                        className="press inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-paper px-2.5 text-[12px] font-medium text-ink-700 hover:bg-paper-deep"
                      >
                        追加到文末
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="press inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-ink-500 hover:bg-paper-deep hover:text-ink-900"
                  >
                    <Icon name="refresh" className="h-3.5 w-3.5" />
                    重试
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOutput('');
                      setWarning(undefined);
                    }}
                    className="press ml-auto inline-flex h-7 items-center rounded-lg px-2 text-[12px] font-medium text-ink-400 hover:bg-paper-deep hover:text-ink-700"
                  >
                    放弃
                  </button>
                </div>

                {/* 继续微调条（Refine） */}
                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                  <span className="shrink-0 text-[11px] text-ink-400">微调</span>
                  {INLINE_REFINE_CHIPS.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => void execute(lastAction, chip.instruction, output)}
                      className="press shrink-0 rounded-full border border-line bg-paper px-2 py-0.5 text-[11px] font-medium text-ink-600 hover:border-accent-300 hover:text-accent-700"
                    >
                      {chip.label}
                    </button>
                  ))}
                  {modelUsed ? (
                    <span className="ml-auto shrink-0 font-mono text-[10px] text-ink-300">
                      {modelUsed === 'local-crystal' ? '本地' : modelUsed}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 指令输入框 */}
        <div className="flex items-center gap-1.5 rounded-xl border border-line bg-surface px-2.5 py-1.5 focus-within:border-accent-400">
          <Icon name="sparkle" className="h-4 w-4 shrink-0 text-accent-500" />
          <input
            ref={inputRef}
            type="text"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              output.trim()
                ? '继续微调结果，例如：改得更口语一点 / 加上例子…'
                : hasSelection
                  ? '告诉 AI 如何改写这段选中文字…'
                  : '让 AI 续写、总结、拟大纲，或写任意内容…'
            }
            aria-label="文档内联 AI 指令"
            className="min-w-0 flex-1 bg-transparent text-caption text-ink-800 outline-none placeholder:text-ink-400"
          />
          {running ? (
            <button
              type="button"
              onClick={handleStop}
              aria-label="停止生成"
              className="press inline-flex h-7 items-center gap-1 rounded-lg bg-rose-600 px-2 text-[11px] font-medium text-white hover:bg-rose-500"
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              disabled={!prompt.trim()}
              onClick={handleSubmitPrompt}
              aria-label="执行内联 AI 指令"
              className="press grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-ink-900 text-white disabled:opacity-25"
            >
              <Icon name="send" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* 快捷动作芯片（未生成结果时展示，按 常用 / 语气 / 翻译 分页，极简不拥挤） */}
        {!output && !running ? (
          <div className="mt-2 space-y-1.5">
            {hasSelection ? (
              <div className="flex items-center gap-1 text-[11px]">
                {(
                  [
                    { key: 'main', label: '改写与提炼' },
                    { key: 'tone', label: '换语气' },
                    { key: 'translate', label: '翻译' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setTab(item.key)}
                    className={cn(
                      'press rounded-md px-2 py-0.5 font-medium transition-colors',
                      tab === item.key
                        ? 'bg-accent-50 text-accent-700'
                        : 'text-ink-400 hover:bg-black/[0.04] hover:text-ink-700',
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-1 text-[11px]">
                {(
                  [
                    { key: 'main', label: '写作与提炼' },
                    { key: 'translate', label: '全文翻译' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setTab(item.key)}
                    className={cn(
                      'press rounded-md px-2 py-0.5 font-medium transition-colors',
                      tab === item.key
                        ? 'bg-accent-50 text-accent-700'
                        : 'text-ink-400 hover:bg-black/[0.04] hover:text-ink-700',
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}

            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {visibleActions.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-inline-ai-action={item.id}
                  onClick={() => void execute(item.id)}
                  className="press shrink-0 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] font-medium text-ink-700 transition-colors hover:border-accent-300 hover:bg-accent-50/50 hover:text-accent-700"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
