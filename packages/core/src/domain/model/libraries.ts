/** 主库图标候选（新建主库时轮换，避免每个库都长一样）。 */
export const LIBRARY_ICONS = ['📚', '⚡', '🖥️', '💎', '🧭', '🧠', '📐', '🔬', '🎯', '🌱', '🗂️'] as const;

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
