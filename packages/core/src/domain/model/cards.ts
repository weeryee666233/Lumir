import type { RichDoc } from './richdoc';
import type { AuthorType, BindingPermission, TriageStatus } from './common';
import type { CardPropertyValue } from './libraries';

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
