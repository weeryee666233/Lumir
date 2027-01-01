import type { Card, CardBinding, CustomCardTemplate } from './cards';
import type { Library } from './libraries';
import type { ViewItem, WorkspaceView } from './views';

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

/** 内置外观主题 ID（经典 / 液态玻璃 / VS Code 经典色板）。 */
export type BuiltinThemeId =
  | 'light'
  | 'dark'
  | 'sepia'
  | 'liquid-glass'
  | 'liquid-glass-dark'
  | 'everforest-dark'
  | 'everforest-light'
  | 'tokyo-night'
  | 'catppuccin-mocha'
  | 'catppuccin-latte'
  | 'nord'
  | 'gruvbox-dark'
  | 'one-dark-pro'
  | 'rose-pine'
  | 'solarized-light';

/** 外观主题：跟随系统 / 内置多主题 / 用户自定义主题（`custom:<id>`）。 */
export type ThemeMode = 'system' | BuiltinThemeId | `custom:${string}`;

/** 主题明暗极性（决定深浅语义反转、系统栏图标色与 Tailwind `dark:` 变体）。 */
export type ThemeColorScheme = 'light' | 'dark';

/** 主题材质表面风格（实色纸面 / 液态毛玻璃通透材质）。 */
export type ThemeSurfaceStyle = 'solid' | 'glass';

/** 主题分组（用于下拉菜单清晰归类）。 */
export type ThemeCategory = 'classic' | 'glass' | 'vscode' | 'custom';

/** 主题核心种子色板：只需 5–9 个语义色即可自动推导全套 45+ 设计 Token。 */
export interface ThemePaletteSeed {
  /** 外框 / 侧栏壳层底色 */
  shell: string;
  /** 主工作区 / 文档纸面底色 */
  paper: string;
  /** 卡片 / 弹窗 / 浮层表面色 */
  surface: string;
  /** 主文字墨色 */
  ink: string;
  /** 品牌主强调色（选中 / 链接 / 聚焦 / 主按钮） */
  accent: string;
  /** 可选：分隔线边框色（缺省时由 paper 与 ink 自动柔和混合） */
  border?: string;
  /** 可选：成功 / 活动度玉绿色 */
  jade?: string;
  /** 可选：待整理 / 提醒琥珀色 */
  amber?: string;
  /** 可选：危险 / 警示玫瑰色 */
  rose?: string;
  /** 可选：毛玻璃背景渐变（仅 surfaceStyle='glass' 时生效） */
  glassBackdrop?: string;
  /** 可选：高级用户自定义 CSS 变量覆写（仅允许 `--color-*` / `--lumir-*` / `--shadow-*`） */
  customCssVars?: Record<string, string>;
}

/** 用户自定义主题定义（跨端同步、可导入导出 Lumir JSON 与 VS Code 主题 JSON）。 */
export interface CustomThemeDefinition {
  id: string;
  name: string;
  colorScheme: ThemeColorScheme;
  surfaceStyle: ThemeSurfaceStyle;
  palette: ThemePaletteSeed;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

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
  /** 外观主题（跟随系统 / 内置多主题 / 自定义主题 `custom:<id>`）。 */
  themeMode?: ThemeMode;
  /** 用户自定义主题列表（跨端同步，支持可视化编辑与 VS Code JSON 导入）。 */
  customThemes?: CustomThemeDefinition[];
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
