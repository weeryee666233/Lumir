/**
 * 桌面居中模态对话框（Dialog / 原 Sheet）：
 *
 * 彻底移除手机端底部抽屉（Bottom Sheet）的顶部拖拽条与下拉关闭手势，
 * 统一改为原生桌面软件风格的居中卡片弹窗：
 * - 细描边 + 桌面环境投影（shadow-dialog）+ 轻遮罩（backdrop-blur）；
 * - 完整键盘无障碍支持：Focus Trap、Esc 关闭、关闭后焦点还给触发元素；
 * - 保留原有 `Sheet` 导出名与全部 props 兼容，新增 `size` 档位（sm / md / lg / xl）。
 */

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { cn } from './ui';
import { IconButton } from './ui';
import { Icon } from './Icon';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<DialogSize, string> = {
  sm: 'max-w-[420px]',
  md: 'max-w-[500px]',
  lg: 'max-w-[600px]',
  xl: 'max-w-[720px]',
};

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** 标题栏右侧附加动作（与关闭按钮并列） */
  headerAction?: ReactNode;
  tone?: 'light' | 'dark';
  children: ReactNode;
  /** 底部固定操作区 */
  footer?: ReactNode;
  /** 弹窗宽度档位，默认 md (500px) */
  size?: DialogSize;
  /** 最大高度，默认 82vh */
  maxHeight?: string;
  /** 保留兼容属性，桌面弹窗按内容自然撑开 */
  minHeight?: string;
  /** 自定义层级，默认 z-[80] */
  zIndexClass?: string;
  ariaLabel?: string;
  /** 无标题栏极简形态 */
  bare?: boolean;
  /** 保留兼容属性（桌面不再使用上拉手势） */
  onExpand?: () => void;
  /** 兼容测试钩子的可选 data-* 属性 */
  rootAttrs?: Record<string, string>;
  panelAttrs?: Record<string, string>;
  grabberAttrs?: Record<string, string>;
  contentAttrs?: Record<string, string>;
}

export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  headerAction,
  tone = 'light',
  children,
  footer,
  size = 'md',
  maxHeight = 'min(82vh, 720px)',
  zIndexClass = 'z-[80]',
  ariaLabel,
  bare = false,
  rootAttrs,
  panelAttrs,
  grabberAttrs,
  contentAttrs,
}: SheetProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const panel = panelRef.current;
    const focusables = (): HTMLElement[] => {
      if (!panel) return [];
      return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.offsetParent !== null,
      );
    };

    const active = document.activeElement;
    if (!panel?.contains(active)) {
      const first = focusables()[0];
      (first ?? panel)?.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) {
        event.preventDefault();
        panel?.focus({ preventScroll: true });
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      restoreFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  const dark = tone === 'dark';

  const panelStyle: CSSProperties = {
    maxHeight,
  };

  return (
    <div
      {...rootAttrs}
      className={cn(
        'fixed inset-0 flex items-center justify-center p-6',
        zIndexClass,
      )}
    >
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        tabIndex={-1}
        className="animate-mask-in absolute inset-0 cursor-default bg-ink-950/32 backdrop-blur-[2px]"
      />
      <div
        {...panelAttrs}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : (ariaLabel ?? '对话框')}
        tabIndex={-1}
        style={panelStyle}
        className={cn(
          'animate-dialog-in relative z-10 flex w-full flex-col overflow-hidden rounded-2xl border shadow-dialog focus:outline-none',
          SIZE_CLASSES[size],
          dark ? 'border-white/10 bg-ink-900 text-white' : 'border-line bg-surface text-ink-900',
        )}
      >
        {!bare && (title || subtitle || headerAction) ? (
          <div
            {...grabberAttrs}
            className={cn(
              'flex shrink-0 items-start justify-between gap-3 border-b px-5 py-3.5',
              dark ? 'border-white/10 bg-ink-900' : 'border-line-soft bg-paper/55',
            )}
          >
            <div className="min-w-0 pt-0.5">
              {title ? (
                <h2
                  className={cn(
                    'truncate text-[15px] font-semibold tracking-[-0.015em]',
                    dark ? 'text-white' : 'text-ink-950',
                  )}
                >
                  {title}
                </h2>
              ) : null}
              {subtitle ? (
                <p
                  className={cn(
                    'mt-0.5 text-[12px] leading-snug',
                    dark ? 'text-white/55' : 'text-ink-400',
                  )}
                >
                  {subtitle}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {headerAction}
              <IconButton
                label="关闭 (Esc)"
                size="xs"
                onClick={onClose}
                className={dark ? 'text-white/60 hover:bg-white/10 hover:text-white' : undefined}
              >
                <Icon name="close" className="h-4 w-4" />
              </IconButton>
            </div>
          </div>
        ) : null}

        {bare ? (
          <IconButton
            label="关闭 (Esc)"
            size="xs"
            onClick={onClose}
            className="absolute right-3 top-3 z-20 text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
          >
            <Icon name="close" className="h-4 w-4" />
          </IconButton>
        ) : null}

        <div {...contentAttrs} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {children}
        </div>

        {footer ? (
          <div
            className={cn(
              'shrink-0 border-t px-5 py-3',
              dark ? 'border-white/10 bg-ink-900' : 'border-line-soft bg-paper/50',
            )}
          >
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
