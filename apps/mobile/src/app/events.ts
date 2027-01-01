/**
 * 应用级自定义事件名。
 *
 * 单独放一个文件，避免外壳 App.tsx 与页面组件互相 import 形成模块环
 * （ESM 的活绑定能跑通，但热更新 / 测试环境里容易踩到初始化顺序问题）。
 */

/**
 * v9：底部导航再点一次当前 Tab → 该 Tab 的列表平滑回到顶部。
 * `detail` 是目标 Tab（'cards' | 'views' | 'me'），页面只响应对自己的那一次。
 */
export const TAB_SCROLL_TOP_EVENT = 'crystal:tab-scroll-top';

export interface TabScrollTopDetail {
  tab: 'cards' | 'views' | 'me';
}

/**
 * v10.1：卡片流左滑操作栏互斥事件。
 * 当某张卡片开始左滑或展开操作栏时广播自己的 cardId，其它处于展开态的卡片自动顺滑收起。
 */
export const CARD_SWIPE_OPEN_EVENT = 'crystal:card-swipe-open';

export interface CardSwipeOpenDetail {
  cardId: string;
}

/**
 * 编辑器实时插入 Markdown 事件：
 * - 让右侧/底部「晶体对话」里的回复可以一键「插入当前文档」；
 * - 让 `update_cards (appendMarkdown)` 提案在作用于当前正在打开编辑的文档时实时同步进 BlockNote，
 *   避免关闭编辑器时把刚应用的 AI 内容覆盖掉。
 */
export const EDITOR_INSERT_MARKDOWN_EVENT = 'crystal:editor-insert-markdown';

export interface EditorInsertMarkdownDetail {
  cardId: string;
  markdown: string;
  position: 'cursor' | 'end';
  /** true = 数据已由 store 写入 db（仅需同步活着的编辑器 DOM，避免重复写库产生双倍历史） */
  alreadySaved?: boolean;
}

/**
 * P1-3：PDF 页码跳转事件（点击 Lumir AI 回答里的 `[[pdf:12]]` 胶囊或卡片回跳 PDF 页码锚点时平滑滚动到目标页）。
 */
export const PDF_JUMP_PAGE_EVENT = 'crystal:pdf-jump-page';

export interface PdfJumpPageDetail {
  viewId?: string;
  page: number;
  /** 可选：脉冲高亮该页上对应摘录卡片的锚点框 */
  highlightCardId?: string;
}

/**
 * 局部引用跳转事件（移动端原有事件名：点击 `[[卡片 › 章节]]` 胶囊时滚动并高亮目标块）。
 */
export const EDITOR_FOCUS_BLOCK_EVENT = 'crystal:editor-focus-block';

export interface EditorFocusBlockDetail {
  cardId: string;
  blockId: string;
}

/**
 * 局部引用跳转事件（桌面端兼容事件名：点击带 `blockId` 的双链或内嵌跳转时，滚动并短暂高亮目标块）。
 */
export const EDITOR_JUMP_BLOCK_EVENT = 'crystal:editor-jump-block';

export interface EditorJumpBlockDetail {
  cardId: string;
  blockId: string;
}

/**
 * Lumir 2.0：成文拼装态导出动作事件（由顶栏导出动作触发，交由当前挂载的 AssembleView 执行）。
 */
export const ASSEMBLE_ACTION_EVENT = 'lumir:assemble-action';

export interface AssembleActionDetail {
  viewId: string;
  action: 'synthesize' | 'md' | 'docx' | 'print';
}

/**
 * Lumir 2.0：AI 会话列表同步事件（让 AI 抽屉与其它入口即时共享同一会话源）。
 */
export const AI_THREADS_SYNC_EVENT = 'lumir:ai-threads-sync';

export interface AiThreadsSyncDetail {
  activeThreadId?: string;
}

/**
 * 打开可复用文档模板库弹窗事件（新建笔记 / 插入当前文档 / 存为模板）。
 */
export const OPEN_NOTE_TEMPLATES_EVENT = 'lumir:open-note-templates';

export interface OpenNoteTemplatesDetail {
  mode?: 'create' | 'insert';
  targetCardId?: string;
  libraryId?: string;
  folderId?: string | null;
  saveFromCardId?: string;
}

/**
 * 打开 AI 知识园丁（知识体检与自组织提案）弹窗事件。
 */
export const OPEN_AI_GARDENER_EVENT = 'lumir:open-ai-gardener';

export interface OpenAiGardenerDetail {
  libraryId?: string | null;
  initialTab?: 'orphans' | 'duplicates' | 'inbox' | 'clusters';
}

/**
 * 打开网页剪藏弹窗事件（移动端支持粘贴 HTML/正文与安全 URL 抓取）。
 */
export const OPEN_WEB_CLIPPER_EVENT = 'lumir:open-web-clipper';

export interface OpenWebClipperDetail {
  libraryId?: string;
  folderId?: string | null;
  initialUrl?: string;
}

/**
 * 打开「领域文献探索（Research Atlas · 临时预览知识地图）」扩展事件。
 */
export const OPEN_RESEARCH_ATLAS_EVENT = 'lumir:open-research-atlas';

export interface OpenResearchAtlasDetail {
  libraryId?: string | null;
  initialQuery?: string;
}