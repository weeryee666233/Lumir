import type { Card, InteractiveCard, NoteCard } from './cards';
import {
  BOARD_CARD_DEFAULT_WIDTH,
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  DEFAULT_KANBAN_COLUMNS,
  DEFAULT_MINDMAP_LAYOUT,
  DEFAULT_MINDMAP_STYLE,
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  MINDMAP_BG_COLORS,
  MINDMAP_BG_PATTERNS,
  MINDMAP_DENSITIES,
  MINDMAP_FONT_FAMILIES,
  MINDMAP_GLOBAL_NODE_SHAPES,
  MINDMAP_LAYOUT_MODES,
  MINDMAP_LINE_STYLES,
  MINDMAP_LINE_WIDTHS,
  MINDMAP_THEMES,
  NODE_FONT_SIZES,
  type BoardEdge,
  type KanbanColumnMeta,
  type MindmapLayoutMode,
  type MindmapStyleConfig,
  type ViewCardItem,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type WorkspaceView,
} from './views';
import type { DisplayMode } from './common';

// ---------------------------------------------------------------------------
// 窄化工具（UI 里必须通过这些守卫取载荷，避免 as 满天飞）
// ---------------------------------------------------------------------------

export function isNoteCard(card: Card): card is NoteCard {
  return card.cardType === 'note';
}

export function isInteractiveCard(card: Card): card is InteractiveCard {
  return card.cardType === 'interactive';
}

export function isAiCard(card: Card): boolean {
  return card.authorType === 'ai_synthesized';
}

export function isViewNodeItem(item: ViewItem): item is ViewNodeItem {
  return item.itemKind === 'node';
}

export function isViewCardItem(item: ViewItem): item is ViewCardItem {
  return item.itemKind === 'card';
}

/** v5：白板 Section 分区框守卫。 */
export function isViewSectionItem(item: ViewItem): item is ViewSectionItem {
  return item.itemKind === 'section';
}

/** Section 实际矩形：缺省尺寸回落到 320×240，坐标缺省 24。 */
export function sectionRect(item: ViewSectionItem): { x: number; y: number; width: number; height: number } {
  return {
    x: typeof item.posX === 'number' ? item.posX : 24,
    y: typeof item.posY === 'number' ? item.posY : 24,
    width: typeof item.width === 'number' && item.width > 0 ? item.width : DEFAULT_SECTION_WIDTH,
    height: typeof item.height === 'number' && item.height > 0 ? item.height : DEFAULT_SECTION_HEIGHT,
  };
}

/** 视图的连线集合：v5 读 `config.edges`；没有 config 的旧数据返回空数组。 */
export function viewEdges(view: WorkspaceView): BoardEdge[] {
  return view.config?.edges ?? [];
}

/** 白板卡片渲染宽度：读 `item.width`，缺省回落 248，越界收敛到 200–520。 */
export function boardCardWidthOf(item: ViewCardItem): number {
  if (typeof item.width !== 'number' || !Number.isFinite(item.width)) return BOARD_CARD_DEFAULT_WIDTH;
  return Math.round(Math.min(BOARD_CARD_MAX_WIDTH, Math.max(BOARD_CARD_MIN_WIDTH, item.width)));
}

/** 白板卡片显示形态：folded（折叠仅标题）/ compact（默认摘要）/ full（展开全文）。 */
export function boardCardDisplayModeOf(item: ViewCardItem): DisplayMode {
  if (item.displayMode === 'folded' || item.displayMode === 'full' || item.displayMode === 'compact') {
    return item.displayMode;
  }
  return 'compact';
}

/** 白板是否处于整板布局锁定态。 */
export function isBoardLocked(view: WorkspaceView): boolean {
  return view.viewType === 'board' && view.config?.boardLocked === true;
}

/** 视图的看板列：v5 读 `config.columns`；缺省回落默认三列。 */
export function viewColumns(view: WorkspaceView): string[] {
  const columns = view.config?.columns;
  return columns && columns.length > 0 ? columns : [...DEFAULT_KANBAN_COLUMNS];
}

/** v3.2：待办列类型常量（`ViewConfig.columnMeta[column].kind`）。 */
export const KANBAN_TODO_KIND = 'todo' as const;

/** 某列的元信息；没有配置时返回空对象。 */
export function kanbanColumnMetaOf(view: WorkspaceView, columnKey: string): KanbanColumnMeta {
  return view.config?.columnMeta?.[columnKey] ?? {};
}

/** 这一列是不是「待办列」：卡片带勾选框、列头显示进度、列底可快速添加。 */
export function isTodoColumn(view: WorkspaceView, columnKey: string): boolean {
  return kanbanColumnMetaOf(view, columnKey).kind === KANBAN_TODO_KIND;
}

/** v3.2 导图叶片卡片显示比例（1 = 标准 196×96），越界自动收敛。 */
export const MINDMAP_CARD_SCALE_MIN = 0.7;

export const MINDMAP_CARD_SCALE_MAX = 1.4;

export const MINDMAP_CARD_SCALE_DEFAULT = 1;

/** 导图叶片比例：读 config，缺省 / 非法值回落 1，并 clamp 到 0.7–1.4。 */
export function mindmapCardScaleOf(view: WorkspaceView): number {
  const raw = view.config?.mindmapCardScale;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return MINDMAP_CARD_SCALE_DEFAULT;
  return Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, raw));
}

/** 导图布局结构：读 config，缺省 / 非法值回落思维导图（左右平衡）。 */
export function mindmapLayoutOf(view: WorkspaceView): MindmapLayoutMode {
  const raw = view.config?.mindmapLayout;
  if (raw && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(raw)) return raw;
  return DEFAULT_MINDMAP_LAYOUT;
}

/** 导图画布全局样式：缺省项补默认值，非法值自动回落。 */
export function mindmapStyleOf(view: WorkspaceView): Required<MindmapStyleConfig> {
  const raw = view.config?.mindmapStyle;
  return {
    theme:
      raw?.theme && (MINDMAP_THEMES as readonly string[]).includes(raw.theme)
        ? raw.theme
        : DEFAULT_MINDMAP_STYLE.theme,
    lineStyle:
      raw?.lineStyle && (MINDMAP_LINE_STYLES as readonly string[]).includes(raw.lineStyle)
        ? raw.lineStyle
        : DEFAULT_MINDMAP_STYLE.lineStyle,
    lineWidth:
      raw?.lineWidth && (MINDMAP_LINE_WIDTHS as readonly string[]).includes(raw.lineWidth)
        ? raw.lineWidth
        : DEFAULT_MINDMAP_STYLE.lineWidth,
    bgPattern:
      raw?.bgPattern && (MINDMAP_BG_PATTERNS as readonly string[]).includes(raw.bgPattern)
        ? raw.bgPattern
        : DEFAULT_MINDMAP_STYLE.bgPattern,
    bgColor:
      raw?.bgColor && (MINDMAP_BG_COLORS as readonly string[]).includes(raw.bgColor)
        ? raw.bgColor
        : DEFAULT_MINDMAP_STYLE.bgColor,
    density:
      raw?.density && (MINDMAP_DENSITIES as readonly string[]).includes(raw.density)
        ? raw.density
        : DEFAULT_MINDMAP_STYLE.density,
    nodeShape:
      raw?.nodeShape && (MINDMAP_GLOBAL_NODE_SHAPES as readonly string[]).includes(raw.nodeShape)
        ? raw.nodeShape
        : DEFAULT_MINDMAP_STYLE.nodeShape,
    fontSize:
      raw?.fontSize && (NODE_FONT_SIZES as readonly string[]).includes(raw.fontSize)
        ? raw.fontSize
        : DEFAULT_MINDMAP_STYLE.fontSize,
    fontFamily:
      raw?.fontFamily && (MINDMAP_FONT_FAMILIES as readonly string[]).includes(raw.fontFamily)
        ? raw.fontFamily
        : DEFAULT_MINDMAP_STYLE.fontFamily,
    rainbowBranches:
      typeof raw?.rainbowBranches === 'boolean'
        ? raw.rainbowBranches
        : DEFAULT_MINDMAP_STYLE.rainbowBranches,
    freeBranchLayout:
      typeof raw?.freeBranchLayout === 'boolean'
        ? raw.freeBranchLayout
        : DEFAULT_MINDMAP_STYLE.freeBranchLayout,
    autoNumbering:
      typeof raw?.autoNumbering === 'boolean'
        ? raw.autoNumbering
        : DEFAULT_MINDMAP_STYLE.autoNumbering,
  };
}

/** 卡片的一句话标签：搜索、AI 选材、紧凑态都用它。 */
export function cardLabel(card: Card): string {
  if (isNoteCard(card)) {
    const firstLine = card.payload.text.trim().split('\n')[0] ?? '';
    if (firstLine) return firstLine;
    return '富文本文档';
  }
  return card.payload.title || '交互卡';
}
