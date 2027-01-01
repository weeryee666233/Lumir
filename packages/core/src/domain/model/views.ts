import type { DisplayMode } from './common';

/** 视图形态：导图 / 白板 / 看板 / PDF 阅读空间。 */
export type ViewType = 'mindmap' | 'board' | 'kanban' | 'pdf';

export const VIEW_TYPE_LABELS: Record<ViewType, string> = {
  mindmap: '导图',
  board: '白板',
  kanban: '看板',
  pdf: 'PDF',
};

export const VIEW_TYPE_ICONS: Record<ViewType, string> = {
  mindmap: 'mindmap',
  board: 'board',
  kanban: 'kanban',
  pdf: 'pdf',
};

// ---------------------------------------------------------------------------
// 手写墨迹 & PDF 阅读空间（v3.3）
// ---------------------------------------------------------------------------

/** 单个手写采样点：[x, y, pressure]（pressure ∈ [0, 1]）。 */
export type InkPoint = [number, number, number];

/** 手写笔工具类型：钢笔 / 荧光笔。 */
export type InkTool = 'pen' | 'highlighter';

/** 矢量手写笔画（用于文档手写块、白板自由墨迹层、PDF 页上墨迹层）。 */
export interface InkStroke {
  id: string;
  tool: InkTool;
  color: string;
  /** 基础笔宽（逻辑像素） */
  size: number;
  /** 不透明度（钢笔默认 1，荧光笔默认 0.35） */
  opacity?: number;
  points: InkPoint[];
}

/** PDF 视图的轻量配置（PDF 二进制本体存在旁路 assets 仓，不进入 replaceAll 主快照）。 */
export interface PdfViewConfig {
  /** 旁路资产仓 id（IndexedDB assets store） */
  assetId: string;
  /** 原始文件名 */
  fileName: string;
  /** 文件字节数（用于展示） */
  fileSize?: number;
  /** 总页数（>= 1） */
  pageCount: number;
  /** 上次阅读到的页码（1-based） */
  currentPage?: number;
}

/** PDF 页内归一化锚点框（0–1 相对该页宽高，缩放无关）。 */
export interface PdfAnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 看板视图新建时的默认列。 */
export const DEFAULT_KANBAN_COLUMNS = ['待梳理', '推进中', '已沉淀'] as const;

/** 白板 Section 分区的低饱和色板（只映射到设计 token，不承载语义）。 */
export type SectionColor = 'slate' | 'indigo' | 'emerald' | 'amber' | 'rose';

export const SECTION_COLORS: readonly SectionColor[] = ['slate', 'indigo', 'emerald', 'amber', 'rose'];

export const SECTION_COLOR_LABELS: Record<SectionColor, string> = {
  slate: '石板',
  indigo: '靛蓝',
  emerald: '翠绿',
  amber: '琥珀',
  rose: '玫瑰',
};

export const DEFAULT_SECTION_COLOR: SectionColor = 'slate';

/** Section 默认尺寸（px）：320×240 刚好放下两张紧凑卡，手机上也能整块看清。 */
export const DEFAULT_SECTION_WIDTH = 320;

export const DEFAULT_SECTION_HEIGHT = 240;

/** 自动扩展留白：卡片落入 Section 时四周至少留这么多。 */
export const SECTION_PADDING = 16;

/** Section 顶部可点击标题栏高度。 */
export const SECTION_HEADER_HEIGHT = 32;

/** 白板 Section 最大嵌套层数（0 = 顶层，最多 4 层嵌套：0/1/2/3）。 */
export const SECTION_MAX_DEPTH = 4;

/** 白板卡片宽度区间（默认 248px，支持单卡自由拖拽调宽）。 */
export const BOARD_CARD_DEFAULT_WIDTH = 248;

export const BOARD_CARD_MIN_WIDTH = 200;

export const BOARD_CARD_MAX_WIDTH = 520;

/** 白板连线端点方位：卡片四边中点。 */
export type BoardAnchor = 'top' | 'right' | 'bottom' | 'left';

/** 白板连线形态：贝塞尔曲线 / 直线 / 直角折线。 */
export type BoardEdgeStyle = 'curve' | 'straight' | 'elbow';

export const BOARD_EDGE_STYLES: readonly BoardEdgeStyle[] = ['curve', 'straight', 'elbow'];

/** 白板连线箭头方向：单向终点 / 双向 / 无箭头。 */
export type BoardEdgeArrow = 'end' | 'both' | 'none';

export const BOARD_EDGE_ARROWS: readonly BoardEdgeArrow[] = ['end', 'both', 'none'];

/** 白板连线：关系语义词 + 两端锚点方位 + 视觉样式（Heptabase 级关系连线）。 */
export interface BoardEdge {
  id: string;
  fromItemId: string;
  toItemId: string;
  fromAnchor?: BoardAnchor;
  toAnchor?: BoardAnchor;
  /** 可选关系词，如「导致」「验证」「依赖」 */
  label?: string;
  /** 连线路径形态（缺省 curve） */
  style?: BoardEdgeStyle;
  /** 虚线开关 */
  dashed?: boolean;
  /** 箭头方向（缺省 end） */
  arrow?: BoardEdgeArrow;
  /** 连线色彩（映射 SectionColor 低饱和色板） */
  color?: SectionColor;
}

/** 白板轻量画布元素：纯文本标注 / 便签纸 / 嵌套视图传送门（Heptabase Nested Whiteboard）。 */
export type BoardTextNodeKind = 'text' | 'sticky' | 'portal';

export interface BoardTextNode {
  id: string;
  kind: BoardTextNodeKind;
  text: string;
  posX: number;
  posY: number;
  width?: number;
  height?: number;
  color?: SectionColor;
  /** kind='portal' 时指向的目标视图 id（白板 / 导图 / 看板 / PDF） */
  targetViewId?: string;
  fontSize?: 'sm' | 'md' | 'lg';
}

/** 看板列元信息（v3.2+）：待办列 + Notion 级列色 / WIP 限额 / 折叠态。 */
export interface KanbanColumnMeta {
  /** 'todo' = 待办列：卡片显示勾选框、列头显示完成进度、列底可快速添加待办 */
  kind?: 'todo';
  /** 列头强调色 */
  color?: SectionColor;
  /** 在制品上限（1–99），超出时列头琥珀/玫红提醒 */
  wipLimit?: number;
  /** 列折叠为窄竖条 */
  collapsed?: boolean;
}

/** 导图节点高亮色板（对照 XMind 柔和配色，只映射设计 token）。 */
export type NodeColor = 'indigo' | 'amber' | 'emerald' | 'rose' | 'slate';

export const NODE_COLORS: readonly NodeColor[] = ['indigo', 'amber', 'emerald', 'rose', 'slate'];

export const NODE_COLOR_LABELS: Record<NodeColor, string> = {
  indigo: '靛蓝',
  amber: '琥珀',
  emerald: '翠绿',
  rose: '玫红',
  slate: '石板',
};

/** 导图节点形状（对照 XMind 主题形状）。 */
export type NodeShape = 'rounded' | 'pill' | 'rect' | 'underline';

export const NODE_SHAPES: readonly NodeShape[] = ['rounded', 'pill', 'rect', 'underline'];

export const NODE_SHAPE_LABELS: Record<NodeShape, string> = {
  rounded: '圆角',
  pill: '胶囊',
  rect: '矩形',
  underline: '下划线',
};

/** 导图节点字号档位。 */
export type NodeFontSize = 'sm' | 'md' | 'lg';

export const NODE_FONT_SIZES: readonly NodeFontSize[] = ['sm', 'md', 'lg'];

/** 导图节点轻标（对照 XMind 优先级/符号标记）。 */
export type NodeMarker = 'star' | 'p1' | 'p2' | 'p3' | 'alert' | 'question' | 'check';

export const NODE_MARKERS: readonly NodeMarker[] = [
  'star',
  'p1',
  'p2',
  'p3',
  'alert',
  'question',
  'check',
];

export const NODE_MARKER_LABELS: Record<NodeMarker, string> = {
  star: '星标',
  p1: '优先级 1',
  p2: '优先级 2',
  p3: '优先级 3',
  alert: '注意',
  question: '疑问',
  check: '已完成',
};

/** 导图布局结构（对照 XMind）：思维导图 / 右逻辑图 / 左逻辑图 / 组织结构图 / 树状图 / 时间轴 / 鱼骨图 / 括号图。 */
export type MindmapLayoutMode =
  | 'mindmap'
  | 'logic'
  | 'logic_left'
  | 'org'
  | 'tree'
  | 'timeline'
  | 'fishbone'
  | 'brace';

export const MINDMAP_LAYOUT_MODES: readonly MindmapLayoutMode[] = [
  'mindmap',
  'logic',
  'logic_left',
  'org',
  'tree',
  'timeline',
  'fishbone',
  'brace',
];

export const MINDMAP_LAYOUT_LABELS: Record<MindmapLayoutMode, string> = {
  mindmap: '思维导图',
  logic: '右逻辑图',
  logic_left: '左逻辑图',
  org: '组织结构图',
  tree: '树状图',
  timeline: '时间轴',
  fishbone: '鱼骨图',
  brace: '括号图',
};

/** 导图跨分支关联连线（对照 XMind Relationship）。 */
export interface MindmapRelation {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  label?: string;
  color?: NodeColor;
  dashed?: boolean;
}

/** 导图概要括号（对照 XMind Summary `}`）：框选若干兄弟主题并派生概要节点。 */
export interface MindmapSummary {
  id: string;
  parentNodeId: string;
  nodeIds: string[];
  title: string;
  color?: NodeColor;
}

/** 导图外框（对照 XMind Boundary）：包裹某分支及其子树或若干兄弟主题的半透明分组框。 */
export interface MindmapBoundary {
  id: string;
  nodeIds: string[];
  title?: string;
  color?: SectionColor;
}

export const DEFAULT_MINDMAP_LAYOUT: MindmapLayoutMode = 'mindmap';

/** 导图画布全局样式（对照 XMind 格式 → 画布 + 全局节点样式）。 */
export type MindmapTheme =
  | 'crystal'
  | 'colorful'
  | 'business'
  | 'forest'
  | 'minimal'
  | 'midnight'
  | 'sunset'
  | 'lavender';

export type MindmapLineStyle = 'curve' | 'tapered' | 'elbow' | 'straight';

export type MindmapLineWidth = 'thin' | 'normal' | 'bold';

export type MindmapBgPattern = 'dots' | 'grid' | 'plain';

export type MindmapBgColor = 'theme' | 'paper' | 'white' | 'mist' | 'sage' | 'sand' | 'night';

export type MindmapDensity = 'compact' | 'standard' | 'relaxed';

export type MindmapGlobalNodeShape = 'theme' | NodeShape;

export type MindmapFontFamily = 'sans' | 'serif' | 'mono';

export const MINDMAP_THEMES: readonly MindmapTheme[] = [
  'crystal',
  'colorful',
  'business',
  'forest',
  'minimal',
  'midnight',
  'sunset',
  'lavender',
];

export const MINDMAP_THEME_LABELS: Record<MindmapTheme, string> = {
  crystal: '暖纸墨韵',
  colorful: '彩虹活力',
  business: '商务靛蓝',
  forest: '森系青绿',
  minimal: '极简线稿',
  midnight: '午夜暗黑',
  sunset: '落日暖橙',
  lavender: '暮紫轻雅',
};

export const MINDMAP_LINE_STYLES: readonly MindmapLineStyle[] = [
  'curve',
  'tapered',
  'elbow',
  'straight',
];

export const MINDMAP_LINE_STYLE_LABELS: Record<MindmapLineStyle, string> = {
  curve: '有机曲线',
  tapered: '渐细树枝',
  elbow: '直角折线',
  straight: '极简直线',
};

export const MINDMAP_LINE_WIDTHS: readonly MindmapLineWidth[] = ['thin', 'normal', 'bold'];

export const MINDMAP_LINE_WIDTH_LABELS: Record<MindmapLineWidth, string> = {
  thin: '纤细',
  normal: '标准',
  bold: '加粗',
};

export const MINDMAP_BG_PATTERNS: readonly MindmapBgPattern[] = ['dots', 'grid', 'plain'];

export const MINDMAP_BG_PATTERN_LABELS: Record<MindmapBgPattern, string> = {
  dots: '点阵',
  grid: '方格',
  plain: '纯纸',
};

export const MINDMAP_BG_COLORS: readonly MindmapBgColor[] = [
  'theme',
  'paper',
  'white',
  'mist',
  'sage',
  'sand',
  'night',
];

export const MINDMAP_BG_COLOR_LABELS: Record<MindmapBgColor, string> = {
  theme: '跟随主题',
  paper: '暖纸',
  white: '纯白',
  mist: '雾蓝',
  sage: '浅绿',
  sand: '暖米',
  night: '暗夜',
};

export const MINDMAP_DENSITIES: readonly MindmapDensity[] = ['compact', 'standard', 'relaxed'];

export const MINDMAP_DENSITY_LABELS: Record<MindmapDensity, string> = {
  compact: '紧凑',
  standard: '标准',
  relaxed: '舒展',
};

export const MINDMAP_GLOBAL_NODE_SHAPES: readonly MindmapGlobalNodeShape[] = [
  'theme',
  'rounded',
  'pill',
  'rect',
  'underline',
];

export const MINDMAP_GLOBAL_NODE_SHAPE_LABELS: Record<MindmapGlobalNodeShape, string> = {
  theme: '主题默认',
  rounded: '圆角',
  pill: '胶囊',
  rect: '矩形',
  underline: '下划线',
};

export const MINDMAP_FONT_FAMILIES: readonly MindmapFontFamily[] = ['sans', 'serif', 'mono'];

export const MINDMAP_FONT_FAMILY_LABELS: Record<MindmapFontFamily, string> = {
  sans: '无衬线',
  serif: '书卷衬线',
  mono: '等宽',
};

export interface MindmapStyleConfig {
  theme?: MindmapTheme;
  lineStyle?: MindmapLineStyle;
  lineWidth?: MindmapLineWidth;
  bgPattern?: MindmapBgPattern;
  bgColor?: MindmapBgColor;
  density?: MindmapDensity;
  /** 全局节点默认形状（'theme' = 跟随主题） */
  nodeShape?: MindmapGlobalNodeShape;
  /** 全局节点默认字号（节点未单独覆写时生效） */
  fontSize?: NodeFontSize;
  /** 全局字体家族 */
  fontFamily?: MindmapFontFamily;
  /** 彩虹分支开关（独立于主题，按一级分支循环着色） */
  rainbowBranches?: boolean;
  /** 分支自由布局开关（允许将分支拖放到画布任意位置） */
  freeBranchLayout?: boolean;
  /** 自动层级编号（1 / 1.1 / 1.2…） */
  autoNumbering?: boolean;
}

export const DEFAULT_MINDMAP_STYLE: Required<MindmapStyleConfig> = {
  theme: 'crystal',
  lineStyle: 'curve',
  lineWidth: 'normal',
  bgPattern: 'dots',
  bgColor: 'theme',
  density: 'standard',
  nodeShape: 'theme',
  fontSize: 'md',
  fontFamily: 'sans',
  rainbowBranches: false,
  freeBranchLayout: false,
  autoNumbering: false,
};

/** 视图配置：旧 `edges` / `columns` 收进来，并新增画布视口记忆与专业视图扩展。 */
export interface ViewConfig {
  /** 仅白板：连线集合 */
  edges?: BoardEdge[];
  /** 仅白板：轻量文本标注 / 便签 / 嵌套视图传送门 */
  boardTextNodes?: BoardTextNode[];
  /** 仅白板：整板布局锁定（开启后禁止拖拽/调尺寸/改分区归属，防误触，仍可平移缩放与阅读编辑） */
  boardLocked?: boolean;
  /** 仅看板：列定义（有序、非空、不重复） */
  columns?: string[];
  /** 画布视口（白板 / 导图共用；坐标为画布世界坐标，zoom 为缩放倍率） */
  viewport?: { x: number; y: number; zoom: number };
  /** 仅看板：列级元信息，key = 列名（待办列 / 列色 / WIP 限额 / 折叠态） */
  columnMeta?: Record<string, KanbanColumnMeta>;
  /** 仅看板：卡片上显示封面图 */
  kanbanShowCover?: boolean;
  /** 仅看板：卡片上展示的结构化属性键列表 */
  kanbanVisibleProps?: string[];
  /** 仅导图：叶片卡片显示比例（1 = 标准 196×96），v3.2 卡片比例滑条 */
  mindmapCardScale?: number;
  /** 仅导图：布局结构（mindmap / logic / logic_left / org / tree / timeline / fishbone / brace） */
  mindmapLayout?: MindmapLayoutMode;
  /** 仅导图：画布全局样式（配色主题 / 连线形态 / 背景纹路 / 间距密度） */
  mindmapStyle?: MindmapStyleConfig;
  /** 仅导图：跨分支关联连线（XMind Relationship） */
  mindmapRelations?: MindmapRelation[];
  /** 仅导图：兄弟分支概要括号（XMind Summary） */
  mindmapSummaries?: MindmapSummary[];
  /** 仅导图：子树外框分组（XMind Boundary） */
  mindmapBoundaries?: MindmapBoundary[];
  /** 仅 PDF 视图：旁路资产引用与阅读进度（v3.3） */
  pdf?: PdfViewConfig;
}

/** 白板上两张卡片的连线（v4 旧结构；v5 起迁移为 `ViewConfig.edges` 的 BoardEdge）。 */
export interface ViewEdge {
  from: string;
  to: string;
}

export interface WorkspaceView {
  id: string;
  /** 视图归属于哪个主库 */
  libraryId: string;
  /** 可选库内文件夹归属；null / 缺省 = 挂在主库根目录 */
  folderId?: string | null;
  title: string;
  viewType: ViewType;
  /** 同一主库内视图的顺序 */
  sortOrder: string;
  /** @deprecated v4 旧字段：加载时迁移进 `config.edges`，新代码不要再读写 */
  edges?: ViewEdge[];
  /** @deprecated v4 旧字段：加载时迁移进 `config.columns`，新代码不要再读写 */
  columns?: string[];
  /** v5：白板连线 / 看板列 / 画布视口 */
  config?: ViewConfig;
  createdAt: number;
  updatedAt: number;
}

export type ViewItemKind = 'node' | 'card' | 'section';

interface ViewItemBase {
  id: string;
  viewId: string;
  itemKind: ViewItemKind;
  /** 同一父级 / 同一列内的分数索引 */
  sortOrder: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * 白板 Section 空间分区框（v5 正式启用，v3.4 支持多层嵌套与布局锁定）。
 *
 * - 卡片与子分区通过 `parentItemId` 指向父 Section；拖入即归组/嵌套，拖出即散开；
 * - Section 最多支持 `SECTION_MAX_DEPTH`（4）层嵌套；父分区拖动时所有子分区与子卡整体平移；
 * - 边界随内部子分区与卡片自动弹性扩展（渲染层按内容重算，不强行写回数据库）。
 */
export interface ViewSectionItem extends ViewItemBase {
  itemKind: 'section';
  title: string;
  posX: number;
  posY: number;
  width?: number;
  height?: number;
  color?: SectionColor;
  /** 可选父 Section（同视图嵌套，最多 4 层；null / 缺省 = 顶层分区） */
  parentItemId?: string | null;
  /** 分区布局锁定（锁定后禁止拖动与调尺寸，防误触） */
  locked?: boolean;
  /** 分区折叠态（折叠后收拢为带卡片数的紧凑标题条，双击展开） */
  collapsed?: boolean;
}

/**
 * 导图分支节点。每张导图视图恰好一个根（`parentItemId === null`）。
 * 层级只在节点上；卡片挂在节点上（ViewCardItem.parentItemId）。
 */
export interface ViewNodeItem extends ViewItemBase {
  itemKind: 'node';
  parentItemId: string | null;
  title: string;
  isCollapsed?: boolean;
  /** 导图节点强调色（缺省 = 跟随画布主题） */
  color?: NodeColor;
  /** 导图节点形状（缺省 = 跟随画布主题） */
  shape?: NodeShape;
  /** 导图节点字号档位（缺省 = md） */
  fontSize?: NodeFontSize;
  /** 节点文字加粗 */
  bold?: boolean;
  /** 节点文字斜体 */
  italic?: boolean;
  /** 节点文字删除线 */
  strike?: boolean;
  /** 节点轻量图标标记（对照 XMind Marker，向后兼容单标） */
  marker?: NodeMarker;
  /** 节点多图标标记（允许同时标优先级 + 星标 + 状态） */
  markers?: NodeMarker[];
  /** 节点任务勾选态（父节点自动聚合子任务完成进度环） */
  task?: 'todo' | 'done';
  /** 节点轻量备注（XMind Note，悬停/点击查看，不污染主库卡片流） */
  note?: string;
  /** 节点轻量标签胶囊（XMind Label） */
  labels?: string[];
  /** 节点气泡附注（XMind Callout） */
  callout?: string;
  /** 节点外链 URL（XMind Hyperlink） */
  hyperlink?: string;
  /** 自由主题标记（XMind Floating Topic：parentItemId === null && isFloating === true） */
  isFloating?: boolean;
  /** 自由主题在画布上的绝对坐标（世界坐标 px） */
  floatingPos?: { x: number; y: number };
  /** 单分支混合结构覆写（XMind Mixed Structure） */
  structure?: MindmapLayoutMode;
  /** 分支自由布局下的相对偏移量（世界坐标 px；缺省 = 跟随自动布局） */
  freeOffset?: { x: number; y: number };
  /** 思维导图模式下自由拖拽到左/右侧后记住的展开侧 */
  freeSide?: 'left' | 'right';
}

/**
 * 卡片在某个视图里的一次挂载（软引用）。内容仍然只有 `cards` 里那一份。
 * - 导图：`parentItemId` 指向分支节点；
 * - 白板：`posX / posY` 是画布世界坐标，`parentItemId` 指向所属 Section（可空）；
 * - 看板：`columnKey` 是列名。
 */
export interface ViewCardItem extends ViewItemBase {
  itemKind: 'card';
  cardId: string;
  parentItemId?: string | null;
  displayMode?: DisplayMode;
  posX?: number;
  posY?: number;
  /** 仅白板：单卡自定义宽度（200–520px；缺省 248） */
  width?: number;
  /** 仅白板：卡片语义强调色（Heptabase 风格卡片底色/顶条） */
  cardColor?: SectionColor;
  /** 仅白板：卡片位置锁定（锁定后禁止拖动与调宽，防误触） */
  locked?: boolean;
  /** @deprecated v4 聚类标签；v5 加载时迁移成 Section，新代码不再读写 */
  clusterTag?: string;
  columnKey?: string;
  /** v3.2：待办列里的完成时刻（毫秒）；缺省 = 未完成。移出待办列时清空。 */
  doneAt?: number;
  /** v3.3：仅 PDF 视图：卡片锚定到的页码（1-based）。 */
  page?: number;
  /** v3.3：仅 PDF 视图：卡片在页内的归一化锚点区域（0–1）。 */
  anchorRect?: PdfAnchorRect;
  /** 仅 PDF 视图：摘录高亮色（amber / jade / accent / rose） */
  highlightColor?: 'amber' | 'jade' | 'accent' | 'rose';
}

export type ViewItem = ViewNodeItem | ViewCardItem | ViewSectionItem;
