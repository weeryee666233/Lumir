/**
 * UI 基元：按钮 / 芯片 / 分段控件 / 滑条 / 输入 / 底部弹层 / 提示条。
 *
 * 规则（DESIGN.md 里也写了一份）：
 * - 圆角只从 4 档里选：rounded-lg(8) / rounded-xl(12) / rounded-2xl(16) / rounded-sheet(28)；
 * - 颜色只用 token（bg-surface / text-ink-700 / border-line / text-accent-600 …），不写死十六进制；
 * - 可点元素必须有 `press`（active 缩放）或背景变化，不许"点了没反应"；
 * - v3：触控目标整体上调（主按钮 44px、次按钮 36px），小字不再靠 10px 撑精致。
 */

import type {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from 'react';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// 按钮
// ---------------------------------------------------------------------------

type ButtonVariant = 'solid' | 'accent' | 'soft' | 'outline' | 'ghost' | 'danger';
type ButtonSize = 'xs' | 'sm' | 'md';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  solid: 'bg-ink-900 text-white hover:bg-ink-800 shadow-card',
  accent: 'bg-accent-600 text-white hover:bg-accent-700 shadow-card',
  soft: 'bg-black/[0.05] text-ink-700 hover:bg-black/[0.08]',
  outline: 'bg-surface text-ink-700 border border-line-strong hover:bg-paper-deep',
  ghost: 'text-ink-600 hover:bg-black/[0.05]',
  danger: 'bg-rose-50 text-rose-600 hover:bg-rose-100',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 rounded-lg text-caption gap-1',
  sm: 'h-8 px-3 rounded-lg text-[12.5px] gap-1.5',
  md: 'h-9 px-4 rounded-lg text-[13px] gap-1.5',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
}

export function Button({
  variant = 'soft',
  size = 'sm',
  block = false,
  className,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'press inline-flex select-none items-center justify-center font-medium transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
        'disabled:pointer-events-none disabled:opacity-40',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        block && 'w-full',
        className,
      )}
      {...rest}
    />
  );
}

const ICON_BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'h-7 w-7 rounded-md',
  sm: 'h-8 w-8 rounded-lg',
  md: 'h-9 w-9 rounded-lg',
};

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  size?: ButtonSize;
  tone?: 'default' | 'accent' | 'danger';
}

export function IconButton({ label, size = 'sm', tone = 'default', className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        'press inline-flex shrink-0 items-center justify-center transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
        'disabled:pointer-events-none disabled:opacity-40',
        ICON_BUTTON_SIZES[size],
        tone === 'default' && 'text-ink-500 hover:bg-black/[0.055] hover:text-ink-800',
        tone === 'accent' && 'text-accent-600 hover:bg-accent-50',
        tone === 'danger' && 'text-ink-400 hover:bg-rose-50 hover:text-rose-600',
        className,
      )}
      {...rest}
    />
  );
}

// ---------------------------------------------------------------------------
// 芯片
// ---------------------------------------------------------------------------

type ChipTone = 'neutral' | 'accent' | 'amber' | 'jade' | 'rose' | 'dark';

const CHIP_TONES: Record<ChipTone, string> = {
  neutral: 'bg-black/[0.045] text-ink-500',
  accent: 'bg-accent-50 text-accent-700',
  amber: 'bg-amber-50 text-amber-800',
  jade: 'bg-jade-50 text-jade-700',
  rose: 'bg-rose-50 text-rose-600',
  dark: 'bg-ink-900 text-white',
};

export interface ChipProps {
  children: ReactNode;
  tone?: ChipTone;
  icon?: ReactNode;
  className?: string;
  onClick?: () => void;
  title?: string;
}

/**
 * 芯片 = 一个**状态标签**，不是按钮、不是容器。
 * v3 去掉了 pill 形状与描边：满屏胶囊是这一版要消灭的噪音。
 * 可点的芯片自己带 press，但仍然建议优先用文本按钮。
 */
export function Chip({ children, tone = 'neutral', icon, className, onClick, title }: ChipProps) {
  const classes = cn(
    'inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-px text-micro font-medium',
    CHIP_TONES[tone],
    onClick && 'press cursor-pointer',
    className,
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} title={title} className={classes}>
        {icon}
        <span className="truncate">{children}</span>
      </button>
    );
  }
  return (
    <span title={title} className={classes}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// 分段控件
// ---------------------------------------------------------------------------

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
}

export interface SegmentedProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: 'xs' | 'sm';
  className?: string;
  ariaLabel?: string;
}

/** 分段控件：桌面端采用克制的圆角矩形轨（rounded-lg），选中项纯白托起。 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = 'xs',
  className,
  ariaLabel,
}: SegmentedProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn('inline-flex items-center gap-0.5 rounded-lg bg-black/[0.05] p-[2px]', className)}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            role="tab"
            aria-selected={active}
            type="button"
            onClick={() => onChange(option.value)}
            className={cn(
              'press inline-flex items-center justify-center gap-1 rounded-[6px] font-medium transition-colors',
              size === 'xs' ? 'h-6 px-2.5 text-[12px]' : 'h-7 px-3 text-[12.5px]',
              active
                ? 'bg-surface text-ink-950 shadow-hairline'
                : 'text-ink-500 hover:text-ink-800',
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 滑条
// ---------------------------------------------------------------------------

export interface RangeSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  formatValue?: (value: number) => string;
  hint?: string;
}

export function RangeSlider({ label, value, min, max, step = 1, onChange, formatValue, hint }: RangeSliderProps) {
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="rounded-xl bg-black/[0.03] px-3 py-2.5">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-caption text-ink-500">{label}</span>
        <span className="font-mono text-caption font-semibold tabular-nums text-accent-600">
          {formatValue ? formatValue(value) : value}
        </span>
      </div>
      <input
        type="range"
        className="range-slider"
        style={{ '--fill': `${percent}%` } as CSSProperties}
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      {hint ? <p data-explain="" className="mt-0.5 text-micro text-ink-400">{hint}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 输入
// ---------------------------------------------------------------------------

const FIELD_BASE =
  'w-full rounded-lg border border-line bg-surface text-[13px] text-ink-800 placeholder:text-ink-400 ' +
  'transition-[border-color,box-shadow] focus:border-accent-400 focus:outline-none focus:ring-[3px] focus:ring-accent-500/12';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  inset?: boolean;
}

export function Input({ className, inset = true, ...rest }: InputProps) {
  return <input className={cn(FIELD_BASE, inset ? 'px-3 py-2' : 'px-0 py-0', className)} {...rest} />;
}

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  className?: string;
}

export function TextArea({ className, rows = 3, ...rest }: TextAreaProps) {
  return <textarea rows={rows} className={cn(FIELD_BASE, 'resize-none px-3 py-2', className)} {...rest} />;
}

// ---------------------------------------------------------------------------
// 空状态
// ---------------------------------------------------------------------------

export interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}

export function EmptyState({ title, description, action, icon, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      {icon ? (
        <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-black/[0.035] text-ink-400">
          {icon}
        </div>
      ) : null}
      <p className="text-body-lg font-medium text-ink-700">{title}</p>
      {description ? (
        <p data-explain="" className="mt-1.5 max-w-[16rem] text-caption leading-relaxed text-ink-400">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-5 flex items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 统计块
// ---------------------------------------------------------------------------

export function StatTile({
  value,
  label,
  tone = 'default',
  className,
}: {
  value: ReactNode;
  label: string;
  tone?: 'default' | 'jade' | 'amber' | 'accent';
  className?: string;
}) {
  return (
    <div className={cn('min-w-0 text-center', className)}>
      <div
        className={cn(
          'font-mono text-title font-semibold leading-tight tabular-nums',
          tone === 'jade' && 'text-jade-600',
          tone === 'amber' && 'text-amber-600',
          tone === 'accent' && 'text-accent-600',
          tone === 'default' && 'text-ink-900',
        )}
      >
        {value}
      </div>
      <div className="mt-0.5 truncate text-micro text-ink-400">{label}</div>
    </div>
  );
}