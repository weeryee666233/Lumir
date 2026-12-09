/**
 * 分离出来的活体交互卡（灵动岛式悬浮窗）。
 *
 * 价值：在导图 / 时间流之间切换时，测算器始终在场，可以把结果随时写进绑定表格。
 * 两种形态由 ui.detachedMinimized 决定：最小化成居中胶囊（不挡内容），或展开成浮层面板。
 * 外层 px-3 pt-2 是给 App 的挂载位留的呼吸感（App 挂在 Header 下方）。
 */

import { useApp } from '@/app/store';
import { Icon } from './Icon';
import { IconButton } from './ui';
import { InteractiveWidget } from './cards/widgets';
import { selectCard } from '@/domain/selectors';
import { isInteractiveCard } from '@/domain/types';

export function DetachedWidget() {
  const { state, actions } = useApp();
  const detachedId = state.ui.detachedCardId;
  const card = detachedId ? selectCard(state.db, detachedId) : undefined;

  // 卡片被删 / 数据重置后 detachedCardId 可能悬空：直接消失，不要留一个空壳。
  if (!card || !isInteractiveCard(card)) return null;

  if (state.ui.detachedMinimized) {
    return (
      <div className="relative z-30 shrink-0 px-3 pt-2">
        <button
          type="button"
          onClick={() => actions.minimizeDetached(false)}
          aria-label={`展开悬浮窗：${card.payload.title}`}
          className="press animate-pop-in mx-auto flex w-fit items-center gap-2 rounded-full bg-ink-900 px-3.5 py-1.5 text-white shadow-float"
        >
          <span aria-hidden="true" className="h-2 w-2 shrink-0 animate-pulse-dot rounded-full bg-jade-400" />
          <span className="max-w-[180px] truncate text-body font-medium">{card.payload.title}</span>
          <span className="shrink-0 text-micro font-medium text-accent-400">点击展开</span>
        </button>
      </div>
    );
  }

  return (
    <div className="relative z-30 shrink-0 px-3 pt-2">
      <div className="animate-pop-in mx-auto w-full max-w-md rounded-2xl border-2 border-accent-500 bg-surface p-3 shadow-float">
        <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-line-soft pb-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 shrink-0 animate-pulse-dot rounded-full bg-jade-500" />
            <span className="truncate text-body font-semibold text-ink-900">{card.payload.title}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => actions.minimizeDetached(true)}
              className="press inline-flex h-8 items-center rounded-[10px] bg-black/[0.05] px-2 text-micro font-medium text-ink-600 hover:bg-black/[0.08]"
            >
              收起胶囊
            </button>
            <IconButton label="关闭悬浮窗" onClick={() => actions.closeDetached()}>
              <Icon name="close" className="h-4 w-4" />
            </IconButton>
          </div>
        </div>

        <InteractiveWidget card={card} />
      </div>
    </div>
  );
}