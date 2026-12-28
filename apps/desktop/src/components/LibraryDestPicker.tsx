/**
 * 统一的「存入主库 / 收集箱」弹出选择器（起始页随手记 + ⌘N 弹窗共用）。
 *
 * 替代原生 <select>：
 * - 完整跟随浅色 / 墨夜 / 羊皮纸主题、圆角与阴影；
 * - 收集箱与主库图标、卡片数量、当前选中对勾一目了然；
 * - 支持外部点击、Esc（捕获阶段拦截，避免误关外层弹窗）及上下方向键 + Enter。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { selectInboxCount, selectLibraryCardCount } from '@lumir/core/domain/selectors';
import { UNCATEGORIZED_LIB_ID, type CrystalDb, type Library } from '@lumir/core/domain/types';

export interface LibraryDestPickerProps {
  db: CrystalDb;
  libraries: readonly Library[];
  value: string;
  onChange: (libraryId: string) => void;
  /** 可选：当前所在文件夹名，仅在默认跟随当前库时附在触发器标签后 */
  folderSuffix?: string | null;
  /** chip：起始页底栏柔和胶囊；compact：⌘N 弹窗顶栏紧凑态 */
  variant?: 'chip' | 'compact';
  showPrefix?: boolean;
  align?: 'left' | 'right';
  ariaLabel?: string;
}

export function LibraryDestPicker({
  db,
  libraries,
  value,
  onChange,
  folderSuffix = null,
  variant = 'chip',
  showPrefix = true,
  align = 'left',
  ariaLabel,
}: LibraryDestPickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const options = useMemo(() => {
    const inboxItem = {
      id: UNCATEGORIZED_LIB_ID,
      title: t('收集箱', 'Inbox'),
      icon: null as string | null,
      count: selectInboxCount(db),
      isInbox: true,
    };
    const libItems = libraries.map((lib) => ({
      id: lib.id,
      title: lib.title,
      icon: lib.icon || '📝',
      count: selectLibraryCardCount(db, lib.id),
      isInbox: false,
    }));
    return [inboxItem, ...libItems];
  }, [db, libraries, t]);

  const selectedIndex = Math.max(
    0,
    options.findIndex((item) => item.id === value),
  );
  const selected = options[selectedIndex] ?? options[0];

  useEffect(() => {
    if (!open) return;
    setActiveIndex(selectedIndex);

    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, selectedIndex]);

  const selectOption = (id: string) => {
    onChange(id);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((idx) => (idx + delta + options.length) % options.length);
      return;
    }
    if (open && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      const target = options[activeIndex];
      if (target) selectOption(target.id);
    }
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((idx) => (idx + 1) % options.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((idx) => (idx - 1 + options.length) % options.length);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const target = options[activeIndex];
      if (target) selectOption(target.id);
    }
  };

  const isChip = variant === 'chip';

  return (
    <div ref={containerRef} className="relative min-w-0 max-w-full">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel ?? t('选择存入主库', 'Select target library')}
        data-capture-dest-picker="true"
        title={t('点击切换存入位置', 'Click to change destination')}
        className={cn(
          'press inline-flex max-w-full items-center gap-1.5 transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/35',
          isChip
            ? cn(
                'h-8 rounded-lg border px-2.5 text-[12.5px]',
                open
                  ? 'border-accent-400/75 bg-surface text-ink-950 shadow-hairline'
                  : 'border-line bg-paper/70 text-ink-700 hover:border-ink-300 hover:bg-paper-deep/80 hover:text-ink-950',
              )
            : cn(
                '-ml-1.5 h-7 rounded-lg border px-2 text-[12px]',
                open
                  ? 'border-accent-400/70 bg-surface text-ink-950 shadow-hairline'
                  : 'border-transparent bg-transparent text-ink-600 hover:border-line hover:bg-paper-deep/80 hover:text-ink-950',
              ),
        )}
      >
        {selected.isInbox ? (
          <span className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded bg-amber-100/80 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400">
            <Icon name="inbox" className="h-3 w-3" />
          </span>
        ) : (
          <span aria-hidden="true" className="shrink-0 text-[13px] leading-none">
            {selected.icon}
          </span>
        )}
        {showPrefix ? (
          <span
            className={cn(
              'shrink-0 text-ink-400',
              isChip ? 'hidden @[420px]:inline' : 'inline',
            )}
          >
            {t('存入', 'To')}
          </span>
        ) : null}
        <span className="min-w-0 truncate font-medium text-ink-800">
          {selected.title}
          {folderSuffix ? (
            <span className="font-normal text-ink-400"> · {folderSuffix}</span>
          ) : null}
        </span>
        <Icon
          name="chevronDown"
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-ink-400 transition-transform duration-150',
            open && 'rotate-180 text-accent-600',
          )}
        />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label={t('选择存入位置', 'Save destination')}
          onKeyDown={handleListKeyDown}
          className={cn(
            'animate-pop-in absolute top-full z-40 mt-1.5 w-[248px] max-w-[min(280px,calc(100vw-40px))] overflow-hidden rounded-xl border border-line bg-surface p-1.5 shadow-float',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          <p className="px-2 pb-1 pt-0.5 text-[11px] font-medium text-ink-400">
            {t('选择存入位置', 'Save to')}
          </p>

          <div className="no-scrollbar max-h-60 overflow-y-auto">
            {options.map((item, idx) => {
              const isSelected = item.id === selected.id;
              const isHighlighted = idx === activeIndex;
              return (
                <div key={item.id}>
                  {idx === 1 ? <div className="mx-1 my-1 h-px bg-line-soft" /> : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => selectOption(item.id)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors',
                      isSelected
                        ? 'bg-accent-50/90 text-accent-800'
                        : isHighlighted
                          ? 'bg-paper-deep text-ink-950'
                          : 'text-ink-700 hover:bg-paper-deep/80',
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-6 w-6 shrink-0 place-items-center rounded-md text-[13px] leading-none',
                        item.isInbox
                          ? 'bg-amber-100/80 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400'
                          : isSelected
                            ? 'bg-surface shadow-hairline'
                            : 'bg-paper-deep',
                      )}
                    >
                      {item.isInbox ? (
                        <Icon name="inbox" className="h-3.5 w-3.5" />
                      ) : (
                        <span aria-hidden="true">{item.icon}</span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                      {item.title}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-400">
                      {item.count}
                    </span>
                    <span className="grid h-4 w-4 shrink-0 place-items-center">
                      {isSelected ? (
                        <Icon name="check" className="h-3.5 w-3.5 text-accent-600" strokeWidth={2.5} />
                      ) : null}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
