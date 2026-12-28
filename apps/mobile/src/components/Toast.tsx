/**
 * 桌面端轻提示条（Toast）：4.5 秒自动消失，支持一键「撤销」。
 * 位于底部状态栏（28px）上方居中，不遮挡侧边栏与编辑区。
 */

import { useAppActions, useToastState } from '@/app/store';
import { Icon } from './Icon';
import { cn } from './ui';

export function Toast() {
  const toast = useToastState();
  const actions = useAppActions();
  if (!toast) return null;

  const error = toast.tone === 'error';

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'animate-toast-in pointer-events-auto fixed bottom-[calc(68px+env(safe-area-inset-bottom,0px))] left-1/2 z-[110] flex max-w-[min(460px,calc(100vw-48px))] items-center gap-2 rounded-xl border px-3.5 py-2 text-[12.5px] shadow-dialog backdrop-blur-md',
        error
          ? 'border-rose-500/30 bg-rose-600/95 text-white'
          : 'border-white/12 bg-ink-900/95 text-white',
      )}
    >
      <span
        className={cn(
          'flex h-4 w-4 shrink-0 items-center justify-center rounded-full',
          error ? 'bg-white/15' : 'bg-jade-500/25',
        )}
      >
        <Icon
          name={error ? 'alert' : 'check'}
          className={cn('h-3 w-3', error ? 'text-white' : 'text-jade-300')}
          strokeWidth={2.2}
        />
      </span>
      <span className="min-w-0 truncate">{toast.message}</span>
      {toast.undoable ? (
        <button
          type="button"
          onClick={() => actions.undo()}
          className="press ml-1 flex shrink-0 items-center gap-1 rounded-md bg-white/14 px-2 py-0.5 text-[11.5px] font-medium text-white hover:bg-white/24"
        >
          <Icon name="undo" className="h-3 w-3" />
          撤销
        </button>
      ) : null}
    </div>
  );
}
