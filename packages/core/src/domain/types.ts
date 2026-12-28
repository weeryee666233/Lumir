/**
 * 领域模型（唯一事实源）。
 *
 * v4（schema v4）起是「主库唯一归属 + 视图多态投影」四表模型，v5 起视图项增加白板 Section 空间分区：
 *
 * 1. **主库（Library）**：卡片的家。每张卡恰好归属一个主库；新建默认进系统库「未归类」。
 * 2. **卡片（Card）**：内容原子。两种形态不变——note（文档卡）/ interactive（交互卡）。
 * 3. **视图（WorkspaceView）**：主库之下的一层投影，三种形态——导图 / 白板 / 看板。
 * 4. **视图项（ViewItem）**：视图里的东西。`node` 是导图分支（只有导图有），
 *    `card` 是卡片在该视图里的一次挂载——卡片可以挂在**别的库**的视图里，这就是跨库软引用。
 *
 * 关键约束（`domain/invariants.ts` 验收）：
 * - 卡片只存一份内容；视图项只存"投影参数"（父分支 / 坐标 / 列 / Section 归属），改一处全局同步；
 * - 同一张卡在同一个视图里最多出现一次；
 * - 导图视图恰好一个根分支；白板的卡片可以归入 Section 分区框（v5 起取代 clusterTag）；
 * - 整理态是推导结果：`inbox ⇔ 归属「未归类」`，不手工赋值。
 *
 * v5（Crystal PKM v8）变更：
 * - 白板新增 `section` 视图项：空间磁吸分区框，`item_kind: 'section'`，卡片用 `parentItemId` 指过去；
 * - 白板连线升级为 `BoardEdge`（带锚点方位与关系语义词），存进 `views.config.edges`；
 * - 看板列定义与画布视口也收进 `views.config`（`columns` / `viewport`），旧字段只读兼容。
 */

// ---------------------------------------------------------------------------
// 富文本块结构（最小契约，不依赖任何编辑器）
// ---------------------------------------------------------------------------

export interface RichTextStyles {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  textColor?: string;
  backgroundColor?: string;
}

export interface RichInline {
  type?: string;
  /** 文本内联内容的正文；链接等容器用 content 承载子节点 */
  text?: string;
  styles?: RichTextStyles;
  href?: string;
  /** 自定义内联节点的属性（例如 cardLink: { cardId, label }） */
  props?: Record<string, unknown>;
  content?: RichInline[] | string;
}

export interface RichTableCell {
  type?: string;
  props?: Record<string, unknown>;
  content?: RichInline[] | string;
}

export interface RichTableContent {
  type: 'tableContent';
  headerRows?: number;
  headerCols?: number;
  columnWidths?: Array<number | undefined>;
  rows: Array<{ cells: Array<RichTableCell | RichInline[]> }>;
}

export interface RichBlock {
  /** 块 id（编辑器生成；读态渲染不依赖它，目录跳转 / 表格编辑依赖） */
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: RichInline[] | RichTableContent | string;
  children?: RichBlock[];
}

export interface RichDoc {
  version: 1;
  blocks: RichBlock[];
}

// ---------------------------------------------------------------------------
// 枚举
// ---------------------------------------------------------------------------

/** 卡片形态：文档卡 / 交互卡。 */
export type CardType = 'note' | 'interactive';

/** 血统：人类手写 / AI 工匠生成。不可洗白。 */
export type AuthorType = 'human' | 'ai_synthesized';

/**
 * 整理态（缓存列，推导结果）：
 * inbox ⇔ 归属「未归类」主库；curated ⇔ 已归入真实主库；trashed 仅内部保留。
 */
export type TriageStatus = 'inbox' | 'curated' | 'trashed';

/** 卡片引用粒度：整卡 / 区块（Section 或标题节）/ 单块 */
export type CardRefScope = 'card' | 'section' | 'block';

/** 引用密度：折叠仅标题 / 紧凑摘要 / 展开全文（属性挂在视图项上）。 */
export type DisplayMode = 'folded' | 'compact' | 'full';

/** 绑定权限：只读 / 可回写。 */
export type BindingPermission = 'read' | 'read_write';

/** 高亮块 / 状态胶囊的色调。只映射到设计 token，不承载语义以外的信息。 */
export type ToneName = 'amber' | 'jade' | 'accent' | 'rose' | 'neutral';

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

/** 主库图标候选（新建主库时轮换，避免每个库都长一样）。 */
export const LIBRARY_ICONS = ['📚', '⚡', '🖥️', '💎', '🧭', '🧠', '📐', '🔬', '🎯', '🌱', '🗂️'] as const;

// ---------------------------------------------------------------------------
// 载荷
// ---------------------------------------------------------------------------

/**
 * 文档卡载荷：一份 doc 派生三个投影。
 *
 * `doc` 是事实源；`text` / `md` 是**派生投影**（搜索 / 卡片标签 / AI 上下文 / 复制导出），
 * 写入时由 ops 统一从 doc 重算，三者不会各写各的。
 */
export interface NotePayload {
  /** 纯文本投影：搜索、卡片一句话标签、AI 上下文都靠它 */
  text: string;
  /** Markdown 投影：复制 / 导出 / AI 精读；由 doc 派生 */
  md?: string;
  /** 块结构文档；note 卡必有（哪怕只有一个空段落也合法，但保存时会拒绝空文档） */
  doc: RichDoc;
}

export type WidgetType =
  | 'vram_calculator'
  | 'decision_simulator'
  | 'weighted_matrix'
  | 'formula_calculator'
  | 'flashcard_deck';

export interface WidgetItem {
  name: string;
  /** 方案在「收益」维度的基础分（0–100） */
  scoreA: number;
  /** 方案在「成本」维度的基础分（0–100） */
  scoreB: number;
}

/** P1-5：通用多维加权矩阵配置（2–5 个自定义维度滑块 + 方案评分） */
export interface WeightedMatrixDimension {
  key: string;
  label: string;
  defaultWeight: number;
}

export interface WeightedMatrixOption {
  name: string;
  scores: Record<string, number>;
  note?: string;
}

export interface WeightedMatrixConfig {
  dimensions: WeightedMatrixDimension[];
  options: WeightedMatrixOption[];
}

/** P1-5：通用声明式参数模拟器配置（安全公式求值，零 eval） */
export interface FormulaInputField {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit?: string;
}

export interface FormulaOutputField {
  label: string;
  formula: string;
  unit?: string;
  decimals?: number;
  highlight?: boolean;
}

export interface FormulaCalculatorConfig {
  inputs: FormulaInputField[];
  outputs: FormulaOutputField[];
}

/** 自定义卡片模板（纯声明式 JSON，零 eval；可保存在 prefs 并导出分享）。 */
export interface CustomCardTemplate {
  id: string;
  title: string;
  description?: string;
  /** 可选 emoji 图标 */
  icon?: string;
  formula: FormulaCalculatorConfig;
  createdAt: number;
  updatedAt: number;
}

/** P1-5：主动回忆抽认卡配置 */
export interface FlashcardItem {
  id: string;
  front: string;
  back: string;
  sourceCardId?: string;
}

export interface FlashcardDeckConfig {
  cards: FlashcardItem[];
}

export interface InteractivePayload {
  title: string;
  widgetType: WidgetType;
  /** 生成它时用户下的指令（血统面板里可见） */
  prompt?: string;
  /** 组件内部状态（滑条位置、选择项、抽认卡掌握态…）。本地持久化，跨会话保留。 */
  state: Record<string, number | string>;
  /** 生成器写入的结构化配置（按 widgetType 选用对应字段） */
  customConfig?: {
    items?: WidgetItem[];
    matrix?: WeightedMatrixConfig;
    formula?: FormulaCalculatorConfig;
    deck?: FlashcardDeckConfig;
    /** 生成该卡的规则名，便于审计（local / deepseek / openai / claude） */
    generator?: string;
  };
}

export type CardPayload = NotePayload | InteractivePayload;

// ---------------------------------------------------------------------------
// 实体：主库 / 视图 / 视图项
// ---------------------------------------------------------------------------

/** 系统库：新建卡片默认暂存于此，等待「归库」。 */
export const UNCATEGORIZED_LIB_ID = 'lib_inbox';

/** 主库内的树状文件夹（v10 起引入，支持多层嵌套）：可同时收纳卡片与空间视图（类似 Obsidian 目录树）。 */
export interface LibraryFolder {
  id: string;
  title: string;
  /** 可选父文件夹 id（同主库内多层嵌套；null / 缺省 = 主库顶层文件夹） */
  parentId?: string | null;
  /** 同一主库内的顺序（分数索引） */
  sortOrder: string;
  createdAt: number;
  updatedAt: number;
}

/** Notion 级结构化卡片属性类型与定义。 */
export type CardPropertyType =
  | 'text'
  | 'number'
  | 'select'
  | 'multi_select'
  | 'status'
  | 'priority'
  | 'date'
  | 'checkbox'
  | 'url';

export const CARD_PROPERTY_TYPES: readonly CardPropertyType[] = [
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'priority',
  'date',
  'checkbox',
  'url',
];

export type CardPropertyValue = string | number | boolean | string[];

export interface CardPropertyDef {
  key: string;
  label: string;
  type: CardPropertyType;
  options?: string[];
  visible?: boolean;
  width?: number;
}

export const DEFAULT_LIBRARY_PROPERTY_SCHEMA: readonly CardPropertyDef[] = [
  { key: 'status', label: '状态', type: 'status', options: ['待开始', '进行中', '已完成', '已归档'], visible: true, width: 112 },
  { key: 'priority', label: '优先级', type: 'priority', options: ['高', '中', '低'], visible: true, width: 88 },
  { key: 'dueDate', label: '截止日期', type: 'date', visible: true, width: 120 },
];

export interface Library {
  id: string;
  title: string;
  /** emoji 图标，轻量、不引入图标库依赖 */
  icon: string;
  /** 只有「未归类」为 true：不可删除、不可改名 */
  isSystem?: boolean;
  /** 分数索引，决定主库在选库抽屉里的顺序 */
  sortOrder: string;
  /** v10：库内文件夹；缺省 / 空数组 = 这个库还没有文件夹。文件夹随主库一起持久化。 */
  folders?: LibraryFolder[];
  /** Notion 数据库表格视角：主库级自定义属性列定义 */
  propertySchema?: CardPropertyDef[];
  createdAt: number;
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

// ---------------------------------------------------------------------------
// 实体：卡片
// ---------------------------------------------------------------------------

export interface AiMeta {
  /** 当时的指令原文 */
  prompt: string;
  /** 框选的源卡片 id（血统可见） */
  sourceCardIds: string[];
  /** 'local-craftsman' | 'deepseek:deepseek-chat' … */
  model: string;
  /** 生成后是否被用户手动改过（不改血统，只做标记） */
  editedByHuman?: boolean;
}

/** 文档标题墨色（低饱和克制色板，深浅主题自适应） */
export type DocTitleColor = 'default' | 'blue' | 'jade' | 'amber' | 'rose' | 'violet';

export const DOC_TITLE_COLORS: readonly DocTitleColor[] = [
  'default',
  'blue',
  'jade',
  'amber',
  'rose',
  'violet',
];

/** 文档标题对齐方式 */
export type DocTitleAlign = 'left' | 'center';

export interface CardBase {
  id: string;
  /** 主库归属：每张卡恰好一个主库（跨库靠视图软引用，不靠多个归属） */
  libraryId: string;
  /**
   * v10：库内文件夹归属；null / 缺省 = 未分组。
   * 文件夹必须属于 `libraryId` 对应的主库；换库时自动清空（由 ops 保证）。
   */
  folderId?: string | null;
  authorType: AuthorType;
  aiMeta?: AiMeta;
  /** 推导缓存：inbox ⇔ libraryId === UNCATEGORIZED_LIB_ID */
  triageStatus: TriageStatus;
  /** 'YYYY-MM-DD HH:mm'，时间流按日聚合 */
  capturedDate: string;
  /** 置顶时刻（毫秒）；缺省 = 未置顶。置顶卡片在日志流顶部单独成组，不重复出现在日期组。 */
  pinnedAt?: number;
  /** Lumir 2.0：文档标题颜色（缺省 default 墨黑） */
  titleColor?: DocTitleColor;
  /** Lumir 2.0：文档标题对齐方式（缺省 left） */
  titleAlign?: DocTitleAlign;
  /** Notion 风格页面图标（emoji） */
  icon?: string;
  /** Notion 风格页面封面（预设键如 preset:glacier 或图片 URL） */
  cover?: string;
  /** Obsidian 风格别名列表（参与 [[ 补全与未链接提及检测） */
  aliases?: string[];
  /** Notion 风格结构化属性键值对（状态 / 优先级 / 截止日期 / 自定义字段） */
  properties?: Record<string, CardPropertyValue>;
  createdAt: number;
  updatedAt: number;
}

export type NoteCard = CardBase & { cardType: 'note'; payload: NotePayload };
export type InteractiveCard = CardBase & { cardType: 'interactive'; payload: InteractivePayload };

/**
 * 卡片是**判别联合**：`cardType` 一旦确定，`payload` 就跟着窄化。
 * 这样 UI 里写 `if (card.cardType === 'interactive')` 后可以直接用 `card.payload.state`，
 * 不需要 `as`——形态与载荷对不上是编译期错误，而不是运行时惊喜。
 */
export type Card = NoteCard | InteractiveCard;

/**
 * 交互卡 → 文档卡的显式绑定（读或读写）。
 * `targetBlockId` 指向目标文档里的表格块；旧数据 / 手工数据缺省时取文档第一张表。
 */
export interface CardBinding {
  interactiveCardId: string;
  targetCardId: string;
  targetBlockId?: string;
  permission: BindingPermission;
}

// ---------------------------------------------------------------------------
// 数据库快照
// ---------------------------------------------------------------------------

/**
 * v5：白板 Section 空间分区 + 连线语义/锚点 + 画布视口记忆（v8 UI 契约）。
 * 迁移在 `domain/migrate.ts` 里完成：旧 `clusterTag` 聚成 Section，旧 edges / columns 收进 config。
 */
export const SCHEMA_VERSION = 5;

/** 支持的 AI 接口模式：本地规则引擎 / OpenAI（及兼容接口） / Claude / DeepSeek / 本地 Ollama。 */
export type AiProviderMode = 'local' | 'openai' | 'claude' | 'deepseek' | 'ollama';

/** 远程 AI 提供方模式（除本地规则引擎外）。 */
export type RemoteAiProviderMode = Exclude<AiProviderMode, 'local'>;

/** 单个远程提供方的独立凭据缓存（秒切模型不丢 Key）。 */
export interface AiProviderProfile {
  apiKey: string;
  model: string;
  baseUrl?: string;
}

/** AI 设置（只存本机，导出数据时剔除全部 API key）。 */
export interface AiPrefs {
  mode: AiProviderMode;
  apiKey: string;
  model: string;
  /** 可选自定义接口地址（支持中转代理、兼容 OpenAI 的模型或本地 Ollama） */
  baseUrl?: string;
  /** 各远程提供方的独立配置缓存，切换模型提供方时自动记忆与恢复 */
  profiles?: Partial<Record<RemoteAiProviderMode, AiProviderProfile>>;
  /** 全局自定义写作与回答偏好（类似 Notion AI Custom Instructions） */
  customInstructions?: string;
  /** 语义向量检索（Hybrid RAG）开关 */
  embeddingEnabled?: boolean;
  /** Embedding 模型名称（如 text-embedding-3-small / nomic-embed-text） */
  embeddingModel?: string;
  /** 可选独立 Embedding 接口地址（OpenAI 兼容 / Ollama，导出备份时自动剥离） */
  embeddingBaseUrl?: string;
}

/**
 * v9 主界面三栏（底部导航）。
 * - `cards`：卡片（当前库 / 文件夹的卡片流，默认首页）
 * - `views`：视图（当前库的视图文件列表；选中文件夹时进入画布）
 * - `me`：我的（复盘、热力图、设置）
 */
export type AppTab = 'cards' | 'views' | 'me';

/** v9 快速记录默认落点：当前库 / 未归类收集箱。 */
export type CaptureTarget = 'vault' | 'inbox';

/** 界面信息密度模式：标准（带说明引导）/ 简洁（隐藏所有解释文字）。 */
export type UiMode = 'standard' | 'concise';

/** 外观主题：浅色档案纸 / 墨夜深色 / 护眼羊皮纸 / 跟随系统。 */
export type ThemeMode = 'light' | 'dark' | 'sepia' | 'system';

/** 字体模式：跟随系统 / 内置无衬线晶体字体 / 书卷衬线字体。 */
export type FontMode = 'system' | 'crystal' | 'serif';

/** 阅读与编辑版心宽度。 */
export type ReadingWidth = 'narrow' | 'standard' | 'wide';

/** 编辑器正文字号档位。 */
export type EditorFontSize = 'sm' | 'md' | 'lg';

/** 标题对齐方式（全局默认，单卡可覆写）。 */
export type HeadingAlign = 'left' | 'center';

/** 标题字号档位（全局缩放文档主标题与 H1–H6）。 */
export type HeadingFontSize = 'sm' | 'md' | 'lg';

/** 界面显示语言（简体中文 / English）。 */
export type AppLanguage = 'zh' | 'en';

export interface Prefs {
  /** 界面语言（缺省 = 'zh'）。 */
  language?: AppLanguage;
  /** v9：主界面当前 Tab（缺省 = 卡片）。 */
  activeTab?: AppTab;
  /** 当前选中的库（v9 里就是 `currentVaultId` 的持久化）。 */
  activeLibraryId?: string;
  /** 当前打开的视图（视图 Tab 的画布）；null = 没有打开视图。 */
  activeViewId?: string | null;
  /** v10：卡片页当前选中的库内文件夹；null = 全部卡片。 */
  activeFolderId?: string | null;
  /** 当前导图视图里选中的分支节点 */
  selectedNodeId?: string | null;
  /** Me 页热力图选中的日期（也用于卡片流的日期聚焦）；null = 今天。 */
  selectedDateFilter?: string | null;
  /** v9：快速记录的默认落点（跟随当前库 / 固定进未归类收集箱）。 */
  captureTarget?: CaptureTarget;
  previewWidth?: 'sm' | 'md' | 'tablet';
  /**
   * 字体：跟随系统（默认）/ 内置晶体字体 / 书卷衬线。
   * 只在 UI 层生效，不影响数据。
   */
  fontMode?: FontMode;
  /** 外观主题（浅色 / 深色 / 护眼羊皮 / 跟随系统）。 */
  themeMode?: ThemeMode;
  /** 编辑器正文字号（紧凑 / 标准 / 宽松）。 */
  editorFontSize?: EditorFontSize;
  /** 全局标题对齐方式（左对齐 / 居中）。 */
  headingAlign?: HeadingAlign;
  /** 全局标题字号档位（紧凑 / 标准 / 偏大）。 */
  headingFontSize?: HeadingFontSize;
  /** 全局彩色标题开关（按 H1–H6 层级自动着色）。 */
  colorfulHeadings?: boolean;
  /** 正文与卡片流版心宽度（窄栏 / 标准 / 宽屏）。 */
  readingWidth?: ReadingWidth;
  /** 界面模式：标准 / 简洁（隐藏全部解释、引导和副标题文字）。 */
  uiMode?: UiMode;
  /** v3.2 日志流：只看某个行内 #标签；null = 不筛选。 */
  tagFilter?: string | null;
  /** 内置扩展模块开关覆写表：true = 开启，false = 关闭，缺省遵循模块默认配置。 */
  modules?: Record<string, boolean>;
  /** 侧栏「工具与扩展」中显示「全局待办」（默认 false） */
  enableTasksHub?: boolean;
  /** 侧栏「工具与扩展」中显示「日历视图」（默认 false） */
  enableCalendarView?: boolean;
  /** 侧栏「工具与扩展」中显示「间隔复习」（默认 false） */
  enableFlashcardsReview?: boolean;
  /** 侧栏中部主库树下方显示「标签树」（默认 false，标签管理已合并至全局搜索） */
  showTagTreeInSidebar?: boolean;
  /** 侧栏主库树内是否直接展开单篇笔记（默认 false，仅展示主库/文件夹/空间视图骨架） */
  showNotesInSidebarTree?: boolean;
  /** Lumir 2.0：是否在左侧栏底座展示「Lumir AI」工作台入口（默认 false，统一收敛至顶栏 AI 按钮） */
  showAiInSidebar?: boolean;
  /** Lumir 2.0：是否开启可选扩展「每日复盘（热力图）」（默认 false） */
  enableDailyReview?: boolean;
  /** Lumir 2.0：已合并至知识地图，保留字段仅用于旧快照兼容 */
  enableGraphView?: boolean;
  /** 侧栏「工具与扩展」中显示「知识地图（语义缩放版图与关系拓扑）」（默认 false） */
  enableKnowledgeAtlas?: boolean;
  /** 是否在卡片流 / 主库笔记页显示表格与看板属性视图切换（默认 false） */
  enableDatabaseViews?: boolean;
  /** 自定义卡片工坊保存的用户模板库（纯声明式配方，零 eval）。 */
  customCardTemplates?: CustomCardTemplate[];
  ai?: AiPrefs;
}

export type SidebarExtensionFlag =
  | 'enableTasksHub'
  | 'enableCalendarView'
  | 'enableFlashcardsReview'
  | 'showTagTreeInSidebar'
  | 'showNotesInSidebarTree'
  | 'showAiInSidebar'
  | 'enableDailyReview'
  | 'enableGraphView'
  | 'enableKnowledgeAtlas'
  | 'enableDatabaseViews';

/** 一次全量落盘的数据库快照。 */
export interface CrystalDb {
  schemaVersion: number;
  libraries: Library[];
  views: WorkspaceView[];
  viewItems: ViewItem[];
  cards: Card[];
  bindings: CardBinding[];
  prefs: Prefs;
}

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