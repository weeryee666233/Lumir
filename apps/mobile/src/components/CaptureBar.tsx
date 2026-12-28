/**
 * 随手记输入区（底部书写面）—— v3：它是一张纸，不是一个表单。
 *
 * 之前它是一个带 1px 靛蓝边框的巨大 textarea + 一长串格式说明 + 三个按钮，
 * 像在填写系统弹窗。v3 把它还原成"打开一页空白纸"：
 * - 无边框、无底色，正文 17px / 行高 1.7，光标是唯一的强调色；
 * - 顶部只有一行小字说明落点（不重复抽屉标题）；
 * - 底部一行：左侧两个安静的文字动作（AI 工匠 / 放大写），右侧唯一深色主按钮「记下」；
 * - 记下后不弹 Toast、不关抽屉：按钮旁出现一个绿色对勾 +「已记下」，焦点留在输入框，
 *   可以一条接一条地记（连续记录是采集面的核心场景）。
 * - v3.2：Enter = 换行（写多行不被发送打断），⌘/Ctrl+Enter 或「记下」按钮提交；
 *   抓手向上拖过阈值也可以带着草稿进完整编辑器（见 Sheet.onExpand）。
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useApp, useCaptureDraft, useConciseMode } from '@/app/store';
import { selectLibrary, selectTagCounts } from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID } from '@lumir/core/domain/types';
import { Icon } from './Icon';
import { LibraryDestPicker } from './LibraryDestPicker';
import { cn } from './ui';

export function CaptureBar() {
  const { state, actions, view } = useApp();
  const { captureText: value, setCaptureText } = useCaptureDraft();
  const concise = useConciseMode();
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const [flash, setFlash] = useState(0);
  const [tagTrayOpen, setTagTrayOpen] = useState(false);
  const [overrideLibId, setOverrideLibId] = useState<string | null>(null);
  const [viewportMaxHeight, setViewportMaxHeight] = useState<number | null>(null);

  const canSend = value.trim().length > 0;
  const charCount = value.trim().length;
  const hasSelection = state.ui.selectedCardIds.length > 0;
  const allTags = useMemo(() => selectTagCounts(state.db).slice(0, 12), [state.db]);

  // 实时检测末尾正在输入的 `#...` 片段，自动浮出匹配标签建议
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
  // v9：落点跟随「当前库」，或按设置固定进「未归类」收集箱（支持单次覆盖）
  const defaultTargetId =
    state.db.prefs.captureTarget === 'inbox' ? UNCATEGORIZED_LIB_ID : view.currentVaultId;
  const effectiveTargetId =
    overrideLibId && (overrideLibId === UNCATEGORIZED_LIB_ID || selectLibrary(state.db, overrideLibId))
      ? overrideLibId
      : defaultTargetId;
  const effectiveTargetLib = selectLibrary(state.db, effectiveTargetId);
  const targetTitle =
    effectiveTargetId === UNCATEGORIZED_LIB_ID
      ? view.uncategorized.title
      : (effectiveTargetLib?.title ?? view.currentVault.title);
  const targetFolderTitle =
    !overrideLibId &&
    state.db.prefs.captureTarget !== 'inbox' &&
    view.activeTab === 'cards'
      ? view.currentFolder?.title
      : null;

  // v10.1：感知 visualViewport，软键盘弹起时收缩容器高度，保证底部「记下」按钮永远贴在键盘上方不被遮挡
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => {
      const keyboardOpen = window.innerHeight - vv.height > 120;
      setViewportMaxHeight(keyboardOpen ? Math.max(220, Math.round(vv.height - 56)) : null);
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
    };
  }, []);

  // 「已记下」只活 1.4s：给一个确认，但不留成常驻状态
  useEffect(() => {
    if (flash === 0) return;
    const timer = window.setTimeout(() => setFlash(0), 1400);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const submit = () => {
    if (!canSend) return;
    actions.sendCapture({
      libraryId: effectiveTargetId,
      folderId: targetFolderTitle ? view.currentFolderId : null,
    });
    setFlash((tick) => tick + 1);
    // sendCapture 会同步清空 captureText；下一帧把焦点放回去，键盘不落下。
    window.requestAnimationFrame(() => {
      textRef.current?.focus();
    });
  };

  /**
   * v3.2（item 4）：Enter = 换行（textarea 原生行为，写多行时不再被"发送"打断）；
   * ⌘/Ctrl + Enter = 记下。中文输入法里回车用于上字（isComposing），这时既不当发送也不拦。
   */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    event.preventDefault();
    submit();
  };

  const containerStyle: CSSProperties | undefined = viewportMaxHeight
    ? { height: `${viewportMaxHeight}px`, minHeight: '220px' }
    : undefined;

  return (
    <div
      data-capture-composer
      style={containerStyle}
      className="flex min-h-[54dvh] flex-col px-5 pb-safe pt-0.5"
    >
      <div className="pb-2 pr-10">
        <LibraryDestPicker
          db={state.db}
          libraries={view.userLibraries}
          value={effectiveTargetId}
          onChange={setOverrideLibId}
          folderSuffix={targetFolderTitle}
          concise={concise}
        />
      </div>

      <textarea
        ref={textRef}
        autoFocus
        rows={6}
        value={value}
        onChange={(event) => setCaptureText(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={concise ? '' : '记下此刻的想法…'}
        aria-label={`记一条卡片内容，默认存入「${targetTitle}」`}
        autoComplete="off"
        className="paper-write min-h-[7rem] flex-1 resize-none py-1 text-read text-ink-800"
      />

      <div className="flex min-h-[22px] items-center gap-2 pt-1">
        {flash > 0 ? (
          <span key={flash} className="animate-check-pop inline-flex items-center gap-1 text-caption font-medium text-jade-700">
            <Icon name="check" className="h-3.5 w-3.5" strokeWidth={2.6} />
            已记下
          </span>
        ) : (
          /* 手机软键盘没有 ⌘/Ctrl+Enter：仅宽屏桌面展示快捷键提示 */
          <p data-explain="" className="hidden min-w-0 truncate text-micro text-ink-400 min-[760px]:inline">
            Enter 换行 · ⌘/Ctrl+Enter 记下
          </p>
        )}
        <span className="ml-auto shrink-0 font-mono text-micro tabular-nums text-ink-400">
          {charCount > 0 ? `${charCount} 字` : ''}
        </span>
      </div>

      {/* 快捷标签条：输入 `#` 时自动联想，或轻点 `#` 按钮按需展开 */}
      {suggestedTags.length > 0 ? (
        <div className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto pb-1.5 pt-1">
          {suggestedTags.map(({ tag }) => (
            <button
              key={tag}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertTag(tag)}
              className="press inline-flex h-7 shrink-0 items-center rounded-full border border-accent-200/80 bg-accent-50/75 px-2.5 text-micro font-medium text-accent-700 hover:bg-accent-100"
            >
              #{tag}
            </button>
          ))}
        </div>
      ) : null}

      {/* 一组动作：次级动作克制、主按钮唯一；仅在已有选卡时露出 AI 工匠避免死胡同 */}
      <div className="mt-2 flex items-center gap-1 pb-1">
        {allTags.length > 0 ? (
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setTagTrayOpen((open) => !open)}
            aria-label="插入标签"
            aria-pressed={tagTrayOpen}
            title="快速插入已有 #标签"
            className={cn(
              'press inline-flex h-10 items-center gap-1 rounded-xl px-2.5 text-caption font-medium transition-colors',
              tagTrayOpen
                ? 'bg-accent-50 text-accent-700'
                : 'text-ink-500 hover:bg-black/[0.045] hover:text-ink-900',
            )}
          >
            <Icon name="tag" className="h-4 w-4 opacity-75" />
            标签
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
            className="press inline-flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-caption font-medium text-accent-700 hover:bg-accent-50"
          >
            <Icon name="sparkles" className="h-4 w-4 text-accent-600" />
            AI 整理
          </button>
        ) : hasSelection ? (
          <button
            type="button"
            onClick={() => {
              actions.setCaptureSheetOpen(false);
              actions.openAiSheet();
            }}
            aria-label="召唤 AI 工匠"
            className="press inline-flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-caption font-medium text-ink-600 hover:bg-black/[0.045] hover:text-ink-900"
          >
            <Icon name="sparkle" className="h-4 w-4 text-accent-500" />
            AI 工匠
          </button>
        ) : null}
        <button
          type="button"
          onClick={() =>
            actions.openComposer({
              libraryId: effectiveTargetId,
              folderId: targetFolderTitle ? view.currentFolderId : null,
            })
          }
          aria-label="放大写：带着当前内容打开文档编辑器"
          title="带着当前内容进入文档编辑器"
          className="press inline-flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-caption font-medium text-ink-500 hover:bg-black/[0.045] hover:text-ink-900"
        >
          <Icon name="expand" className="h-4 w-4 text-ink-400" />
          放大写
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={!canSend}
          aria-label="记下"
          title="记下（⌘/Ctrl+Enter）"
          className="press ml-auto inline-flex h-11 min-w-[6.25rem] shrink-0 items-center justify-center gap-1.5 rounded-full bg-ink-900 px-5 text-body-lg font-semibold text-white shadow-float transition-opacity disabled:opacity-25"
        >
          <Icon name="check" className="h-4 w-4" strokeWidth={2.4} />
          记下
        </button>
      </div>
    </div>
  );
}