/**
 * 移动端「存入主库 / 收集箱」轻量弹出选择器（随手记书写面顶部）。
 *
 * 与桌面端 LibraryDestPicker 视觉与交互语义一致：
 * - 跟随浅色 / 墨夜 / 羊皮纸主题；
 * - 触控友好尺寸（h-8 胶囊 + 40px 行高），展示收集箱与各主库图标、卡片数与选中对勾。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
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
  folderSuffix?: string | null;
  concise?: boolean;
}

export function LibraryDestPicker({
  db,
  libraries,
  value,
  onChange,
  folderSuffix = null,
  concise = false,
}: LibraryDestPickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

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

  const selected = options.find((item) => item.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-block min-w-0 max-w-full">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('选择存入主库', 'Select target library')}
        data-capture-dest-picker="true"
        className={cn(
          'press inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-caption transition-colors',
          open
            ? 'border-accent-400/75 bg-surface text-ink-900 shadow-hairline'
            : 'border-line bg-paper/80 text-ink-700 active:bg-paper-deep',
        )}
      >
        {selected.isInbox ? (
          <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-amber-100/80 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400">
            <Icon name="inbox" className="h-3 w-3" />
          </span>
        ) : (
          <span aria-hidden="true" className="shrink-0 text-[13px] leading-none">
            {selected.icon}
          </span>
        )}
        {!concise ? <span className="shrink-0 text-ink-400">{t('存入', 'To')}</span> : null}
        <span className="min-w-0 truncate font-medium text-ink-800">
          {selected.title}
          {folderSuffix ? <span className="font-normal text-ink-400"> · {folderSuffix}</span> : null}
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
          className="animate-pop-in absolute left-0 top-full z-40 mt-1.5 w-[240px] max-w-[calc(100vw-40px)] overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-float"
        >
          <p className="px-2.5 pb-1 pt-0.5 text-micro font-medium text-ink-400">
            {t('选择存入位置', 'Save to')}
          </p>
          <div className="no-scrollbar max-h-60 overflow-y-auto">
            {options.map((item, idx) => {
              const isSelected = item.id === selected.id;
              return (
                <div key={item.id}>
                  {idx === 1 ? <div className="mx-1.5 my-1 h-px bg-line-soft" /> : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onChange(item.id);
                      setOpen(false);
                    }}
                    className={cn(
                      'flex min-h-10 w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors',
                      isSelected
                        ? 'bg-accent-50/90 text-accent-800'
                        : 'text-ink-700 active:bg-paper-deep',
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[14px] leading-none',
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
                    <span className="min-w-0 flex-1 truncate text-body font-medium">
                      {item.title}
                    </span>
                    <span className="shrink-0 font-mono text-micro tabular-nums text-ink-400">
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
