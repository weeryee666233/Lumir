/**
 * 标题即区块（Heading-as-Section）上下文与浮动章节动作条。
 *
 * - 纯卡片内体验（与白板彻底解耦）：文档中 H2–H6 标题天然就是章节；
 * - 悬停任意章节标题或左侧折叠/抓手区域时在其左上缘轻盈浮现：折叠章节 / 复制局部引用 / 转为独立卡片。
 */

import { createContext, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Icon } from '@/components/Icon';
import { cn } from '@/components/ui';

export interface SectionEditorActions {
  cardId: string;
  onExtractSection: (blockId: string, mode: 'embed' | 'link' | 'remove') => void;
  onCopySectionRef: (blockId: string, title: string) => void;
  onInlineCardEmbed: (embedBlockId: string) => void;
}

export const SectionEditorContext = createContext<SectionEditorActions | null>(null);

function keepSelection(event: MouseEvent<HTMLElement>): void {
  event.preventDefault();
}

export interface HeadingSectionRailProps {
  blockId: string;
  level: number;
  collapsed: boolean;
  bodyCount: number;
  top: number;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onToggleCollapse: () => void;
  onCopyRef: () => void;
  onExtract: (mode: 'embed' | 'link' | 'remove') => void;
}

export function HeadingSectionRail({
  blockId,
  level,
  collapsed,
  bodyCount,
  top,
  onMouseEnter,
  onMouseLeave,
  onToggleCollapse,
  onCopyRef,
  onExtract,
}: HeadingSectionRailProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMenuOpen(false);
  }, [blockId]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpen]);

  return (
    <div
      ref={menuRef}
      data-heading-section-rail={blockId}
      style={{ right: 0, top }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="animate-pop-in absolute z-30 flex -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-lg border border-line bg-surface/96 px-1 py-0.5 shadow-sm backdrop-blur-md"
    >
      <span className="px-1 font-mono text-[10px] font-medium text-ink-400">H{level}</span>

      <button
        type="button"
        onMouseDown={keepSelection}
        onClick={onToggleCollapse}
        title={collapsed ? `展开此章节（已折叠 ${bodyCount} 块）` : `折叠此章节（${bodyCount} 块）`}
        aria-label={collapsed ? '展开章节' : '折叠章节'}
        className={cn(
          'press inline-flex h-6 items-center gap-0.5 rounded-md px-1 text-[11px] font-medium transition-colors',
          collapsed
            ? 'bg-accent-50 text-accent-700 hover:bg-accent-100'
            : 'text-ink-500 hover:bg-black/[0.06] hover:text-ink-900',
        )}
      >
        <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} className="h-3.5 w-3.5 shrink-0" />
        {collapsed && bodyCount > 0 ? <span className="font-mono text-[10px]">{bodyCount}</span> : null}
      </button>

      <button
        type="button"
        onMouseDown={keepSelection}
        onClick={onCopyRef}
        title="复制此章节的局部引用链接"
        aria-label="复制章节局部引用"
        className="press grid h-6 w-6 place-items-center rounded-md text-ink-400 hover:bg-black/[0.06] hover:text-ink-800"
      >
        <Icon name="link" className="h-3 w-3" />
      </button>

      <button
        type="button"
        onMouseDown={keepSelection}
        onClick={() => onExtract('embed')}
        title="将此章节拆为独立卡片（原地保留内嵌预览）"
        className="press inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-ink-600 hover:bg-accent-50 hover:text-accent-700"
      >
        <Icon name="arrowUpRight" className="h-3 w-3 shrink-0" />
        <span>转卡片</span>
      </button>

      <button
        type="button"
        onMouseDown={keepSelection}
        onClick={() => setMenuOpen((v) => !v)}
        aria-label="章节更多操作"
        aria-expanded={menuOpen}
        className={cn(
          'press grid h-6 w-6 place-items-center rounded-md text-ink-400 hover:bg-black/[0.06] hover:text-ink-800',
          menuOpen && 'bg-black/[0.08] text-ink-900',
        )}
      >
        <Icon name="more" className="h-3.5 w-3.5" />
      </button>

      {menuOpen ? (
        <div
          role="menu"
          aria-label="章节操作菜单"
          className="animate-pop-in absolute right-0 top-full z-[90] mt-1 w-52 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-popover"
        >
          <button
            type="button"
            role="menuitem"
            onMouseDown={keepSelection}
            onClick={() => {
              setMenuOpen(false);
              onExtract('embed');
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="arrowUpRight" className="h-3.5 w-3.5 text-accent-600" />
            <span>转为卡片（原地留内嵌）</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onMouseDown={keepSelection}
            onClick={() => {
              setMenuOpen(false);
              onExtract('link');
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="link" className="h-3.5 w-3.5 text-ink-500" />
            <span>转为卡片（原地留双链）</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onMouseDown={keepSelection}
            onClick={() => {
              setMenuOpen(false);
              onExtract('remove');
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="arrowUpRight" className="h-3.5 w-3.5 text-ink-500" />
            <span>拆出为卡片（仅移出）</span>
          </button>
          <div className="my-1 h-px bg-line-soft" />
          <button
            type="button"
            role="menuitem"
            onMouseDown={keepSelection}
            onClick={() => {
              setMenuOpen(false);
              onCopyRef();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-700 hover:bg-paper-deep hover:text-ink-950"
          >
            <Icon name="copy" className="h-3.5 w-3.5 text-ink-500" />
            <span>复制章节局部引用</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
