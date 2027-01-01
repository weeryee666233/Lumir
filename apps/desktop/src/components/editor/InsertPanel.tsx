/**
 * 桌面端编辑器「插入」菜单（Popover）：
 * 分为「插入内容块」与「交互组件」（按已启用的内置模块与自定义模板动态展示），
 * 选择交互组件后会生成活体交互卡并直接以内嵌块插在当前光标位置。
 */

import type { IconName } from '@/components/Icon';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { isModuleEnabled } from '@lumir/core/domain/modules';
import type { CustomCardTemplate, Prefs } from '@lumir/core/domain/types';
import { getActiveWidgetPresets, isExtensionIdActive } from '@/extension-host/registry';
import type { InteractivePresetId } from '@/extension-host/types';

export type InsertAction =
  | 'image'
  | 'camera'
  | 'ink'
  | 'scan'
  | 'file'
  | 'table'
  | 'callout'
  | 'quote'
  | 'divider'
  | 'status'
  | 'math'
  | 'inlineMath'
  | 'code';

interface InsertItem {
  key: InsertAction;
  label: string;
  labelEn: string;
  hint?: string;
  hintEn?: string;
  icon: IconName;
}

export const INSERT_ITEMS: readonly InsertItem[] = [
  { key: 'image', label: '本地图片', labelEn: 'Image', hint: 'PNG / JPG / WebP', icon: 'image' },
  { key: 'file', label: '文件附件', labelEn: 'Attachment', hint: '≤ 1.5MB', icon: 'attachment' },
  { key: 'ink', label: '手写画布', labelEn: 'Handwriting Canvas', hint: '压感墨迹块', hintEn: 'Ink', icon: 'pen' },
  { key: 'table', label: '表格', labelEn: 'Table', hint: '3 × 3', icon: 'table' },
  { key: 'callout', label: '高亮块', labelEn: 'Callout', hint: '提示框', hintEn: 'Note', icon: 'highlight' },
  { key: 'quote', label: '引用块', labelEn: 'Quote', icon: 'quote' },
  { key: 'code', label: '代码块', labelEn: 'Code Block', icon: 'code' },
  { key: 'math', label: '数学公式块', labelEn: 'Math Block', hint: 'LaTeX / $$', icon: 'formula' },
  { key: 'inlineMath', label: '行内公式', labelEn: 'Inline Math', hint: 'LaTeX / $', icon: 'formula' },
  { key: 'status', label: '状态徽章', labelEn: 'Status Badge', icon: 'status' },
  { key: 'divider', label: '分割线', labelEn: 'Divider', icon: 'divider' },
  { key: 'scan', label: '智能整理粘贴', labelEn: 'Smart Markdown Paste', hint: 'Markdown 转块', hintEn: 'Blocks', icon: 'scan' },
];

export interface InsertPanelProps {
  onPick: (key: InsertAction) => void;
  busy?: boolean;
  prefs?: Prefs;
  onPickWidget?: (preset: InteractivePresetId, label: string) => void;
  onPickTemplate?: (template: CustomCardTemplate) => void;
  onOpenStudio?: () => void;
}

export function InsertPanel({
  onPick,
  busy = false,
  prefs,
  onPickWidget,
  onPickTemplate,
  onOpenStudio,
}: InsertPanelProps) {
  const { isEn, t } = useI18n();
  const activeWidgets = prefs && onPickWidget ? getActiveWidgetPresets(prefs) : [];
  const studioEnabled = Boolean(prefs && isExtensionIdActive(prefs, 'custom_card_studio'));
  const userTemplates =
    studioEnabled && onPickTemplate ? (prefs?.customCardTemplates ?? []).slice(0, 4) : [];
  const hasInteractiveSection =
    activeWidgets.length > 0 || userTemplates.length > 0 || (studioEnabled && Boolean(onOpenStudio));

  return (
    <div
      role="menu"
      aria-label={t('插入内容块', 'Insert block')}
      className="animate-pop-in max-h-[min(70vh,480px)] w-[264px] overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-popover"
    >
      <p className="px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-400">
        {t('插入内容块', 'Insert Block')}
      </p>
      <div className="grid grid-cols-1 gap-0.5">
        {INSERT_ITEMS.map((item) => {
          const disabled = busy && (item.key === 'image' || item.key === 'file');
          const label = isEn ? item.labelEn : item.label;
          const hint = isEn ? (item.hintEn ?? item.hint) : item.hint;
          return (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              disabled={disabled}
              aria-label={isEn ? `Insert ${label}` : `插入${label}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(item.key)}
              className={cn(
                'press flex h-8 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-ink-700 transition-colors',
                'hover:bg-paper-deep hover:text-ink-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40',
                'disabled:pointer-events-none disabled:opacity-45',
              )}
            >
              <Icon name={item.icon} className="h-3.5 w-3.5 shrink-0 text-ink-400" />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {hint ? (
                <span className="shrink-0 font-mono text-[10px] text-ink-400">{hint}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {hasInteractiveSection ? (
        <>
          <div className="my-1.5 h-px bg-line-soft" />
          <p className="px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-400">
            {t('交互组件', 'Interactive Widgets')}
          </p>
          <div className="grid grid-cols-1 gap-0.5">
            {activeWidgets.map((item) => {
              const label = t(item.label.zh, item.label.en);
              return (
                <button
                  key={item.preset}
                  type="button"
                  role="menuitem"
                  aria-label={`插入${label}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onPickWidget?.(item.preset, label)}
                  className="press flex h-8 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-ink-700 transition-colors hover:bg-paper-deep hover:text-ink-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40"
                >
                  <Icon
                    name={item.icon}
                    className={cn('h-3.5 w-3.5 shrink-0', item.accent ? 'text-accent-600' : 'text-ink-400')}
                  />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                </button>
              );
            })}
            {userTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                role="menuitem"
                aria-label={`插入${tpl.title}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPickTemplate?.(tpl)}
                className="press flex h-8 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-ink-700 transition-colors hover:bg-paper-deep hover:text-ink-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40"
              >
                <span className="grid h-3.5 w-3.5 shrink-0 place-items-center text-[12px]">
                  {tpl.icon ?? '🧮'}
                </span>
                <span className="min-w-0 flex-1 truncate">{tpl.title}</span>
              </button>
            ))}
            {studioEnabled && onOpenStudio ? (
              <button
                type="button"
                role="menuitem"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onOpenStudio}
                className="press flex h-8 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-accent-700 transition-colors hover:bg-accent-50"
              >
                <Icon name="puzzle" className="h-3.5 w-3.5 shrink-0 text-accent-600" />
                <span className="min-w-0 flex-1 truncate">自定义卡片工坊…</span>
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
