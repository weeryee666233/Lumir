/**
 * 编辑器「插入」分类网格（底部弹出框专用，大触控热区 ≥ 44px）：
 * 按「媒体与手写」「内容块」「公式与工具」三类组织，单手拇指可快速扫视点击。
 */

import type { IconName } from '@/components/Icon';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';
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
  | 'toc'
  | 'code';

interface InsertItem {
  key: InsertAction;
  label: string;
  hint?: string;
  icon: IconName;
  group: 'media' | 'block' | 'tool';
}

export const INSERT_ITEMS: readonly InsertItem[] = [
  { key: 'image', label: '本地图片', hint: '相册', icon: 'image', group: 'media' },
  { key: 'ink', label: '手写画布', hint: '墨迹', icon: 'pen', group: 'media' },
  { key: 'file', label: '文件附件', hint: '≤1.5M', icon: 'attachment', group: 'media' },
  { key: 'table', label: '表格', hint: '3×3', icon: 'table', group: 'block' },
  { key: 'callout', label: '高亮块', hint: '提示', icon: 'highlight', group: 'block' },
  { key: 'quote', label: '引用块', icon: 'quote', group: 'block' },
  { key: 'code', label: '代码块', icon: 'code', group: 'block' },
  { key: 'divider', label: '分割线', icon: 'divider', group: 'block' },
  { key: 'scan', label: '智能整理', hint: '粘贴', icon: 'scan', group: 'block' },
  { key: 'inlineMath', label: '行内公式', hint: '$x$', icon: 'formula', group: 'tool' },
  { key: 'math', label: '块级公式', hint: '$$', icon: 'formula', group: 'tool' },
  { key: 'status', label: '状态徽章', icon: 'status', group: 'tool' },
  { key: 'toc', label: '文档目录', hint: 'TOC', icon: 'layers', group: 'tool' },
];

const INSERT_GROUPS: ReadonlyArray<{ key: InsertItem['group']; label: string }> = [
  { key: 'media', label: '媒体与手写' },
  { key: 'block', label: '内容块' },
  { key: 'tool', label: '公式与工具' },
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
  const activeWidgets = prefs && onPickWidget ? getActiveWidgetPresets(prefs) : [];
  const studioEnabled = Boolean(prefs && isExtensionIdActive(prefs, 'custom_card_studio'));
  const userTemplates =
    studioEnabled && onPickTemplate ? (prefs?.customCardTemplates ?? []).slice(0, 6) : [];
  const hasInteractiveSection =
    activeWidgets.length > 0 || userTemplates.length > 0 || (studioEnabled && Boolean(onOpenStudio));

  return (
    <div role="menu" aria-label="插入内容块" className="space-y-4">
      {INSERT_GROUPS.map((group) => {
        const items = INSERT_ITEMS.filter((item) => item.group === group.key);
        return (
          <div key={group.key}>
            <p className="mb-2 px-0.5 text-[11.5px] font-semibold tracking-wide text-ink-400">
              {group.label}
            </p>
            <div className="grid grid-cols-3 gap-2">
              {items.map((item) => {
                const disabled = busy && (item.key === 'image' || item.key === 'file');
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    disabled={disabled}
                    aria-label={`插入${item.label}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onPick(item.key)}
                    className={cn(
                      'press flex min-h-[60px] flex-col items-center justify-center gap-1 rounded-2xl border border-line-soft bg-paper/75 px-2 py-2.5 text-center transition-colors',
                      'hover:border-line-strong hover:bg-paper-deep active:bg-paper-deep',
                      'disabled:pointer-events-none disabled:opacity-45',
                    )}
                  >
                    <Icon name={item.icon} className="h-[19px] w-[19px] text-ink-600" />
                    <span className="truncate text-[12px] font-medium text-ink-800">
                      {item.label}
                    </span>
                    {item.hint ? (
                      <span className="font-mono text-[9.5px] leading-none text-ink-400">
                        {item.hint}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {hasInteractiveSection ? (
        <div>
          <p className="mb-2 px-0.5 text-[11.5px] font-semibold tracking-wide text-ink-400">
            交互组件
          </p>
          <div className="grid grid-cols-3 gap-2">
            {activeWidgets.map((item) => (
              <button
                key={item.preset}
                type="button"
                role="menuitem"
                aria-label={`插入${item.label.zh}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPickWidget?.(item.preset, item.label.zh)}
                className="press flex min-h-[60px] flex-col items-center justify-center gap-1 rounded-2xl border border-line-soft bg-paper/75 px-2 py-2.5 text-center transition-colors hover:border-line-strong hover:bg-paper-deep active:bg-paper-deep"
              >
                <Icon
                  name={item.icon}
                  className={cn('h-[19px] w-[19px]', item.accent ? 'text-accent-600' : 'text-ink-600')}
                />
                <span className="max-w-full truncate text-[12px] font-medium text-ink-800">
                  {item.label.zh}
                </span>
              </button>
            ))}
            {userTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                role="menuitem"
                aria-label={`插入${tpl.title}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPickTemplate?.(tpl)}
                className="press flex min-h-[60px] flex-col items-center justify-center gap-1 rounded-2xl border border-line-soft bg-paper/75 px-2 py-2.5 text-center transition-colors hover:border-line-strong hover:bg-paper-deep active:bg-paper-deep"
              >
                <span className="text-[18px] leading-none">{tpl.icon ?? '🧮'}</span>
                <span className="max-w-full truncate text-[12px] font-medium text-ink-800">
                  {tpl.title}
                </span>
              </button>
            ))}
            {studioEnabled && onOpenStudio ? (
              <button
                type="button"
                role="menuitem"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onOpenStudio}
                className="press flex min-h-[60px] flex-col items-center justify-center gap-1 rounded-2xl border border-accent-200/80 bg-accent-50/50 px-2 py-2.5 text-center text-accent-700 transition-colors active:bg-accent-100"
              >
                <Icon name="puzzle" className="h-[19px] w-[19px]" />
                <span className="max-w-full truncate text-[12px] font-medium">卡片工坊</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
