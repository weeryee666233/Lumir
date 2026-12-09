/**
 * 富文本编辑器宿主（BlockNote 懒加载边界）：
 * - `full`：Notion 桌面端风格——直接填充中央主工作区（`<main>`），保留左侧常驻主库树、顶栏、底栏与右侧 AI 伴随栏；
 * - `desktop-pane`：右侧伴随栏（Side Peek）模式，用于在画布 / 看板 / 导图 / PDF 旁就地对照编辑。
 */

import { Component, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react';
import { useApp } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, IconButton, cn } from '@/components/ui';
import { isInteractiveCard, isNoteCard } from '@/domain/types';
import { modShortcut } from '@/lib/platform';
import { InteractiveCardSheet } from './InteractiveCardSheet';

const DocEditorSheet = lazy(() => import('./DocEditorSheet'));

export interface DocEditorHostProps {
  mode?: 'full' | 'peek' | 'desktop-pane';
}

export function DocEditorHost({ mode = 'full' }: DocEditorHostProps) {
  const { state, actions } = useApp();
  const cardId = state.ui.editorCardId;
  const editorMode = state.ui.editorMode;
  const card = cardId
    ? state.db.cards.find((item) => item.id === cardId && item.triageStatus !== 'trashed')
    : undefined;

  if (mode === 'desktop-pane') {
    if (!cardId || !card || editorMode !== 'peek') {
      return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-surface px-6 text-center">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-paper-deep text-ink-400">
            <Icon name="edit" className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <p className="text-[13.5px] font-semibold text-ink-800">侧栏预览区</p>
            <p className="max-w-[240px] text-[12px] leading-relaxed text-ink-400">
              在白板、导图或看板中点击卡片，或在笔记流悬停点击「侧栏预览」，即可在此对照阅读与编辑。
            </p>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <Button variant="solid" size="sm" onClick={() => actions.setCaptureSheetOpen(true)}>
              <Icon name="plus" className="h-3.5 w-3.5" />
              随手记 ({modShortcut('N')})
            </Button>
            <Button variant="soft" size="sm" onClick={() => actions.openAiSheet()}>
              <Icon name="sparkles" className="h-3.5 w-3.5 text-accent-600" />
              Lumir AI
            </Button>
          </div>
        </div>
      );
    }
    if (isInteractiveCard(card)) {
      return (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
          <InteractiveCardSheet key={cardId} card={card} peek />
        </div>
      );
    }
    if (!isNoteCard(card)) return null;
    return (
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
        <EditorErrorBoundary onClose={actions.closeEditor} peek>
          <Suspense fallback={<EditorLoading onClose={actions.closeEditor} peek />}>
            <DocEditorSheet key={cardId} cardId={cardId} peek />
          </Suspense>
        </EditorErrorBoundary>
      </div>
    );
  }

  // Notion 桌面端整页卡片模式：直接渲染在中央 <main> 内，保留左侧主库树与右侧 AI 伴随栏
  if (!cardId || !card || editorMode !== 'full') return null;

  if (isInteractiveCard(card)) {
    return (
      <div
        data-card-page="true"
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface"
      >
        <InteractiveCardSheet key={cardId} card={card} />
      </div>
    );
  }

  if (!isNoteCard(card)) return null;

  return (
    <div
      data-card-page="true"
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface"
    >
      <EditorErrorBoundary onClose={actions.closeEditor}>
        <Suspense fallback={<EditorLoading onClose={actions.closeEditor} />}>
          <DocEditorSheet key={cardId} cardId={cardId} />
        </Suspense>
      </EditorErrorBoundary>
    </div>
  );
}

function EditorFrame({
  children,
  onClose,
  peek = false,
}: {
  children: ReactNode;
  onClose: () => void;
  peek?: boolean;
}) {
  return (
    <div
      aria-label="文档编辑器"
      className={cn('absolute inset-0 flex flex-col bg-surface', peek ? 'z-10' : 'z-20')}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line-soft bg-paper/75 px-4">
        <IconButton size="xs" label={peek ? '关闭预览' : '返回列表'} onClick={onClose}>
          <Icon name={peek ? 'close' : 'chevronLeft'} className="h-4 w-4" />
        </IconButton>
        <span className="text-[13px] font-semibold text-ink-800">{peek ? '侧栏预览' : '正在打开卡片'}</span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        {children}
      </div>
    </div>
  );
}

function EditorLoading({ onClose, peek = false }: { onClose: () => void; peek?: boolean }) {
  return (
    <EditorFrame onClose={onClose} peek={peek}>
      <div className="grid h-10 w-10 animate-pop-in place-items-center rounded-xl bg-accent-50 text-accent-600">
        <Icon name="edit" className="h-5 w-5" />
      </div>
      <div>
        <p className="text-[13.5px] font-medium text-ink-700">正在打开文档编辑器…</p>
        <p className="mt-1 text-[12px] text-ink-400">首次打开会加载编辑器，之后即时打开</p>
      </div>
      <div className="h-1 w-32 overflow-hidden rounded-full bg-paper-deep">
        <div className="h-full w-1/2 animate-pulse-dot rounded-full bg-accent-500" />
      </div>
    </EditorFrame>
  );
}

interface BoundaryProps {
  children: ReactNode;
  onClose: () => void;
  peek?: boolean;
}

interface BoundaryState {
  error: Error | null;
}

class EditorErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[crystal] 编辑器加载失败：', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <EditorFrame onClose={this.props.onClose} peek={this.props.peek}>
        <div className="grid h-10 w-10 place-items-center rounded-xl bg-rose-50 text-rose-600">
          <Icon name="alert" className="h-5 w-5" />
        </div>
        <div>
          <p className="text-[13.5px] font-medium text-ink-800">编辑器没有加载成功</p>
          <p className="mx-auto mt-1 max-w-[280px] text-[12px] leading-5 text-ink-400">
            {error.message || '加载脚本异常，卡片数据没有受影响。'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="soft" size="sm" onClick={() => window.location.reload()}>
            重试
          </Button>
          <Button variant="solid" size="sm" onClick={this.props.onClose}>
            返回
          </Button>
        </div>
      </EditorFrame>
    );
  }
}
