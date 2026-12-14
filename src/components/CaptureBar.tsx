/**
 * 桌面端随手记书写面（嵌入 DesktopCaptureModal）：
 * - 移除手机端 visualViewport 软键盘高度 hack 与超大圆形提交胶囊；
 * - 紧凑桌面操作栏（标签 / AI 整理 / 放大写 / 记下 Ctrl+↵），Enter 换行，Ctrl/⌘+Enter 连续记录。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApp, useCaptureDraft } from '@/app/store';
import { selectLibrary, selectTagCounts } from '@/domain/selectors';
import { UNCATEGORIZED_LIB_ID } from '@/domain/types';
import { MOD_ENTER } from '@/lib/platform';
import { Icon } from './Icon';
import { cn } from './ui';

export function CaptureBar() {
  const { state, actions, view } = useApp();
  const { captureText: value, setCaptureText } = useCaptureDraft();
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const destMenuRef = useRef<HTMLDivElement | null>(null);
  const [flash, setFlash] = useState(0);
  const [tagTrayOpen, setTagTrayOpen] = useState(false);
  const [destMenuOpen, setDestMenuOpen] = useState(false);
  const [overrideLibId, setOverrideLibId] = useState<string | null>(null);

  const canSend = value.trim().length > 0;
  const charCount = value.trim().length;
  const hasSelection = state.ui.selectedCardIds.length > 0;
  const allTags = useMemo(() => selectTagCounts(state.db).slice(0, 12), [state.db]);

  useEffect(() => {
    if (!destMenuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (destMenuRef.current && !destMenuRef.current.contains(event.target as Node)) {
        setDestMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [destMenuOpen]);

  const typingTagMatch = useMemo(() => {
    const match = value.match(/(?:^|[\s\n])#([\p{L}\p{N}_-]{0,20})$/u);
    return match ? match[1] : null;
  }, [value]);

  const suggestedTags = useMemo(() => {
    if (typingTagMatch !== null) {
      const q = typingTagMatch.toLowerCase();
      return allTags.filter((item) => (!q ? true : item.tag.toLowerCase().includes(q))).slice(0, 8);
    }
    return tagTrayOpen ? allTags.slice(0, 8) : [];
  }, [allTags, tagTrayOpen, typingTagMatch]);

  const insertTag = (tag: string) => {
    if (typingTagMatch !== null) {
      const next = value.replace(/#[\p{L}\p{N}_-]{0,20}$/u, `#${tag} `);
      setCaptureText(next);
    } else {
      const needsSpace = value.length > 0 && !/[\s\n]$/.test(value);
      setCaptureText(`${value}${needsSpace ? ' ' : ''}#${tag} `);
    }
    setTagTrayOpen(false);
    window.requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
  };

  const defaultTargetId =
    state.db.prefs.captureTarget === 'inbox' ? UNCATEGORIZED_LIB_ID : view.currentVaultId;
  const effectiveTargetId =
    overrideLibId && selectLibrary(state.db, overrideLibId) ? overrideLibId : defaultTargetId;
  const effectiveTargetLib = selectLibrary(state.db, effectiveTargetId);
  const targetIcon =
    effectiveTargetId === UNCATEGORIZED_LIB_ID ? '📥' : (effectiveTargetLib?.icon ?? '📝');
  const targetTitle =
    effectiveTargetId === UNCATEGORIZED_LIB_ID
      ? '待归库'
      : (effectiveTargetLib?.title ?? view.currentVault.title);
  const targetFolderTitle =
    !overrideLibId && state.db.prefs.captureTarget !== 'inbox' && view.activeTab === 'cards'
      ? view.currentFolder?.title
      : null;

  useEffect(() => {
    if (flash === 0) return;
    const timer = window.setTimeout(() => setFlash(0), 1400);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const submit = () => {
    if (!canSend) return;
    actions.sendCapture(overrideLibId ? { libraryId: overrideLibId, folderId: null } : undefined);
    setFlash((tick) => tick + 1);
    window.requestAnimationFrame(() => {
      textRef.current?.focus();
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    event.preventDefault();
    submit();
  };

  return (
    <div data-capture-composer className="flex min-h-[260px] flex-col">
      <div className="flex min-h-0 flex-1 flex-col px-5 pb-3 pt-1">
        <div className="flex items-center justify-between gap-2 pb-1.5 text-[11.5px] text-ink-400">
          <div ref={destMenuRef} className="relative min-w-0">
            <button
              type="button"
              onClick={() => setDestMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={destMenuOpen}
              data-capture-dest-picker="true"
              title="点击切换这条随手记的存放主库"
              className="press -ml-1.5 inline-flex h-6 max-w-full items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-ink-500 transition-colors hover:bg-black/[0.05] hover:text-ink-900"
            >
              <span className="shrink-0 text-ink-400">存入</span>
              <span aria-hidden="true" className="shrink-0 text-[12px] leading-none">
                {targetIcon}
              </span>
              <span className="truncate text-ink-800">
                {targetTitle}
                {targetFolderTitle ? ` · ${targetFolderTitle}` : ''}
              </span>
              <Icon name="chevronDown" className="h-3 w-3 shrink-0 opacity-65" />
            </button>

            {destMenuOpen ? (
              <div
                role="menu"
                aria-label="选择存入目标"
                className="animate-pop-in absolute left-0 top-full z-40 mt-1 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-float"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOverrideLibId(UNCATEGORIZED_LIB_ID);
                    setDestMenuOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]',
                    effectiveTargetId === UNCATEGORIZED_LIB_ID
                      ? 'bg-accent-50 font-semibold text-accent-700'
                      : 'text-ink-700 hover:bg-paper-deep',
                  )}
                >
                  <Icon name="inbox" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span className="min-w-0 flex-1 truncate">待归库</span>
                </button>
                {view.userLibraries.length > 0 ? <div className="my-1 h-px bg-line-soft" /> : null}
                {view.userLibraries.map((lib) => {
                  const active = effectiveTargetId === lib.id;
                  return (
                    <button
                      key={lib.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverrideLibId(lib.id);
                        setDestMenuOpen(false);
                      }}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px]',
                        active
                          ? 'bg-accent-50 font-semibold text-accent-700'
                          : 'text-ink-700 hover:bg-paper-deep',
                      )}
                    >
                      <span aria-hidden="true" className="shrink-0">
                        {lib.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{lib.title}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-400">
            {charCount > 0 ? `${charCount} 字` : ''}
          </span>
        </div>

        <textarea
          ref={textRef}
          autoFocus
          rows={7}
          value={value}
          onChange={(event) => setCaptureText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="记下此刻的想法…"
          aria-label={`记一条卡片内容，默认存入「${targetTitle}」`}
          autoComplete="off"
          className="paper-write min-h-[140px] flex-1 resize-none py-1 text-read text-ink-800"
        />

        {suggestedTags.length > 0 ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 pt-2">
            {suggestedTags.map(({ tag }) => (
              <button
                key={tag}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertTag(tag)}
                className="press inline-flex h-6 shrink-0 items-center rounded-md border border-accent-200/80 bg-accent-50/75 px-2 text-[11.5px] font-medium text-accent-700 hover:bg-accent-100"
              >
                #{tag}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* 桌面底栏操作区 */}
      <div className="flex items-center gap-1.5 border-t border-line-soft bg-paper/55 px-4 py-2.5">
        {allTags.length > 0 ? (
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setTagTrayOpen((open) => !open)}
            aria-label="插入标签"
            aria-pressed={tagTrayOpen}
            title="快速插入已有 #标签"
            className={cn(
              'press inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium transition-colors',
              tagTrayOpen
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-500 hover:bg-black/[0.05] hover:text-ink-900',
            )}
          >
            <Icon name="tag" className="h-3.5 w-3.5 opacity-80" />
            <span>标签</span>
          </button>
        ) : null}

        {canSend ? (
          <button
            type="button"
            onClick={() => {
              const draft = value.trim();
              if (!draft) return;
              setCaptureText('');
              actions.setCaptureSheetOpen(false);
              actions.openAiSheet({
                scope: 'vault',
                initialPrompt: `请把下面这段随手记整理成结构清晰的卡片（若包含多条独立想法请拆分为多张卡片），并建议合适的主库和 #标签：\n\n${draft}`,
                autoSend: true,
              });
            }}
            aria-label="让 Lumir AI 整理这段随手记并拆卡入库"
            title="AI 帮我拆卡、分类并补标签"
            data-capture-ai-organize="true"
            className="press inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium text-accent-700 hover:bg-accent-50"
          >
            <Icon name="sparkles" className="h-3.5 w-3.5 text-accent-600" />
            <span>AI 拆卡</span>
          </button>
        ) : hasSelection ? (
          <button
            type="button"
            onClick={() => {
              actions.setCaptureSheetOpen(false);
              actions.openAiSheet();
            }}
            aria-label="召唤 AI 工匠"
            className="press inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium text-ink-600 hover:bg-black/[0.05] hover:text-ink-900"
          >
            <Icon name="sparkle" className="h-3.5 w-3.5 text-accent-500" />
            <span>AI 工匠</span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={() =>
            actions.openComposer(
              overrideLibId ? { libraryId: overrideLibId, folderId: null } : undefined,
            )
          }
          aria-label="展开编辑：带着当前内容打开文档编辑器"
          title="带着当前内容进入完整文档编辑器"
          className="press inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium text-ink-500 hover:bg-black/[0.05] hover:text-ink-900"
        >
          <Icon name="expand" className="h-3.5 w-3.5 text-ink-400" />
          <span>展开编辑</span>
        </button>

        <div className="ml-auto flex items-center gap-2.5">
          {flash > 0 ? (
            <span
              key={flash}
              className="animate-check-pop inline-flex items-center gap-1 text-[12px] font-medium text-jade-700"
            >
              <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.6} />
              已存入「{targetTitle}」
            </span>
          ) : null}

          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            aria-label="记下"
            title={`记下（${MOD_ENTER}）`}
            className="press inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-ink-900 px-3.5 text-[12.5px] font-semibold text-white shadow-hairline transition-opacity hover:bg-ink-800 disabled:opacity-30"
          >
            <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.4} />
            <span>记下</span>
            <kbd className="rounded border border-white/20 bg-white/10 px-1 font-mono text-[10px] text-white/80">
              {MOD_ENTER}
            </kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
