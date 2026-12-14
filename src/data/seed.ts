/**
 * 种子数据：第一次打开 App 时装载的**互动教程工作台**（schema v5）。
 *
 * 三个原则（沿用 v5，内容换成教程）：
 * 1. **日期相对今天生成**——热力图、连续记录、"今天记了 N 条"永远是真的，不会过几天变成死数据；
 * 2. **数据满足不变量**——每张卡只归属一个主库；视图挂载 / 跨库引用 / 看板列 / 白板坐标都合法；
 *    「未归类」里留 2 张教程碎片，让"待归库 → 归库"有真实可做的第一步；
 * 3. **首屏就是教程**——置顶一张「从这里开始：3 分钟上手 Crystal」，5 步各对应一个真实功能；
 *    两个主库各配 白板 / 导图 / 看板，覆盖 v3.2 的全部可玩点。
 *
 * v3.2 演示重点：
 * - 「🎓 新手教程」（lib_tutorial）＝有序上手路径：欢迎卡 + 5 步教程卡 + 导图 / 白板玩法卡；
 * - 「🧪 进阶演示」（lib_demo）＝可玩功能样板：交互卡、AI 血统、整理心法、内容流水线；
 * - 看板第一列是待办列（`columnMeta = { 待办: { kind: 'todo' } }`），列里 2 张卡带合法 doneAt 演示完成态；
 * - 导图写 `config.mindmapCardScale`；白板用 Section 分区 + 带关系词的 BoardEdge；
 * - 跨库软引用双向各一处：进阶演示的 AI 卡挂进新手白板、新手的分享卡挂进进阶看板。
 *
 * 少量历史卡 id（crd_1 / crd_2 / crd_3 / crd_hist_14b / crd_hist_15a）被 AI / 迁移测试当夹具，
 * 换主题时保留这些 id 但内容全部重写。
 */

import { addDays, parseTimestamp, toDateKey, toTimestamp } from '@/lib/date';
import { ORDER_START, ORDER_STEP, orderFromNumber } from '@/domain/order';
import { listTableBlocks, richTextFromBlocks, richTextFromMarkdown } from '@/domain/richdoc';
import {
  DEFAULT_KANBAN_COLUMNS,
  SCHEMA_VERSION,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  UNCATEGORIZED_LIB_ID,
  type AiMeta,
  type BoardAnchor,
  type BoardEdge,
  type Card,
  type CardBinding,
  type CrystalDb,
  type InteractiveCard,
  type InteractivePayload,
  type KanbanColumnMeta,
  type Library,
  type NoteCard,
  type RichBlock,
  type RichDoc,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type WidgetItem,
  type WorkspaceView,
} from '@/domain/types';

import {
  LLM_CARD_FOLDERS,
  LLM_EDGES,
  LLM_LIBRARY,
  LLM_MOUNTS,
  LLM_NOTES,
  LLM_SECTIONS,
  LLM_VIEWS,
} from './seedLlm';
import { mergeScenarioPackIntoDb } from './seedScenario';

const orderAt = (index: number) => orderFromNumber(ORDER_START + index * ORDER_STEP);

function stamp(now: Date, offsetDays: number, time: string): string {
  return `${toDateKey(addDays(now, offsetDays))} ${time}`;
}

/** 把「标题 + 列 + 行」写成一张 GFM 表格的 Markdown。 */
function tableMarkdown(title: string, columns: string[], rows: string[][]): string {
  return [
    `## ${title}`,
    '',
    `| ${columns.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 主库 / 视图（结构与 id 固定，方便验收脚本按名字定位）
// ---------------------------------------------------------------------------

const SEED_LIBRARIES: Array<Omit<Library, 'sortOrder' | 'createdAt'>> = [
  { id: UNCATEGORIZED_LIB_ID, title: '未归类', icon: '📥', isSystem: true },
  {
    id: 'lib_tutorial',
    title: '新手教程',
    icon: '🎓',
    // v10：库内文件夹演示（卡片分组，不是视图）
    folders: [
      { id: 'fold_tut_capture', title: '记录方法', sortOrder: orderAt(0), createdAt: 0, updatedAt: 0 },
      { id: 'fold_tut_structure', title: '结构整理', sortOrder: orderAt(1), createdAt: 0, updatedAt: 0 },
    ],
  },
  {
    id: 'lib_demo',
    title: '进阶演示',
    icon: '🧪',
    folders: [
      { id: 'fold_demo_mind', title: '方法沉淀', sortOrder: orderAt(0), createdAt: 0, updatedAt: 0 },
      { id: 'fold_demo_flow', title: '内容流水线', sortOrder: orderAt(1), createdAt: 0, updatedAt: 0 },
    ],
  },
];

/** 种子卡片 → 库内文件夹的演示归属（只影响这几张；其余保持未分组）。 */
const SEED_CARD_FOLDERS: Record<string, string> = {
  crd_capture: 'fold_tut_capture',
  crd_find: 'fold_tut_capture',
  crd_organize: 'fold_tut_structure',
  crd_editor: 'fold_tut_structure',
  crd_share: 'fold_tut_structure',
  crd_map_howto: 'fold_tut_structure',
  crd_board_howto: 'fold_tut_structure',
  crd_1: 'fold_demo_mind',
  crd_2: 'fold_demo_mind',
  crd_ai_synth: 'fold_demo_mind',
  crd_decision: 'fold_demo_mind',
  crd_flow_capture: 'fold_demo_flow',
  crd_flow_why: 'fold_demo_flow',
  crd_flow_tidy: 'fold_demo_flow',
  crd_flow_output: 'fold_demo_flow',
  crd_flow_howto: 'fold_demo_flow',
  crd_pipe_1: 'fold_demo_flow',
  crd_pipe_2: 'fold_demo_flow',
  crd_pipe_3: 'fold_demo_flow',
};

interface SeedView {
  id: string;
  libraryId: string;
  title: string;
  viewType: WorkspaceView['viewType'];
  /** 仅看板：列定义（收进 config.columns） */
  columns?: string[];
  /** 仅看板：列级元信息（v3.2 待办列） */
  columnMeta?: Record<string, KanbanColumnMeta>;
  /** 仅白板：画布视口记忆（收进 config.viewport） */
  viewport?: { x: number; y: number; zoom: number };
  /** 仅导图：叶片卡片显示比例（v3.2 比例滑条） */
  mindmapCardScale?: number;
}

/**
 * 两个主库各有 白板 / 导图 / 看板 三件套：
 * - 新手教程：功能地图（白板）、上手路径（导图）、本周上手（看板，待办列）
 * - 进阶演示：整理心法（白板）、功能结构（导图）、内容流水线（看板）
 */
const SEED_VIEWS: SeedView[] = [
  {
    id: 'view_tut_board',
    libraryId: 'lib_tutorial',
    title: '功能地图',
    viewType: 'board',
    viewport: { x: 16, y: 52, zoom: 0.96 },
  },
  {
    id: 'view_tut_map',
    libraryId: 'lib_tutorial',
    title: '上手路径',
    viewType: 'mindmap',
    mindmapCardScale: 1,
  },
  {
    id: 'view_tut_kanban',
    libraryId: 'lib_tutorial',
    title: '本周上手',
    viewType: 'kanban',
    columns: ['待办', '进行中', '已掌握'],
    columnMeta: { 待办: { kind: 'todo' } },
  },
  {
    id: 'view_demo_board',
    libraryId: 'lib_demo',
    title: '整理心法',
    viewType: 'board',
    viewport: { x: 16, y: 52, zoom: 0.9 },
  },
  {
    id: 'view_demo_map',
    libraryId: 'lib_demo',
    title: '功能结构',
    viewType: 'mindmap',
    mindmapCardScale: 1.1,
  },
  {
    id: 'view_demo_kanban',
    libraryId: 'lib_demo',
    title: '内容流水线',
    viewType: 'kanban',
    columns: ['选题', '草稿', '发布'],
  },
];

/** 导图分支：显式定义根与子分支（id 固定，视图项里直接引用）。 */
const SEED_NODES: Array<{ id: string; viewId: string; parentId: string | null; title: string }> = [
  // 上手路径：一个「步骤」一个分支，叶子卡就是该步骤的教程卡
  { id: 'vi_tut_root', viewId: 'view_tut_map', parentId: null, title: '上手路径' },
  { id: 'vi_tut_capture', viewId: 'view_tut_map', parentId: 'vi_tut_root', title: '① 记' },
  { id: 'vi_tut_tidy', viewId: 'view_tut_map', parentId: 'vi_tut_root', title: '② 理' },
  { id: 'vi_tut_write', viewId: 'view_tut_map', parentId: 'vi_tut_root', title: '③ 写' },
  { id: 'vi_tut_find', viewId: 'view_tut_map', parentId: 'vi_tut_root', title: '④ 找' },
  { id: 'vi_tut_share', viewId: 'view_tut_map', parentId: 'vi_tut_root', title: '⑤ 分享' },

  // 功能结构：按产品能力拆分支
  { id: 'vi_demo_root', viewId: 'view_demo_map', parentId: null, title: '功能结构' },
  { id: 'vi_demo_edit', viewId: 'view_demo_map', parentId: 'vi_demo_root', title: '编辑器' },
  { id: 'vi_demo_widget', viewId: 'view_demo_map', parentId: 'vi_demo_root', title: '交互卡' },
  { id: 'vi_demo_ai', viewId: 'view_demo_map', parentId: 'vi_demo_root', title: 'AI 血统' },
  { id: 'vi_demo_flow', viewId: 'view_demo_map', parentId: 'vi_demo_root', title: '内容流水线' },
];

// ---------------------------------------------------------------------------
// 白板分区（v5 Section）：坐标是画布世界坐标，卡片坐标由分区左上角 + 内边距推算
// ---------------------------------------------------------------------------

interface SeedSection {
  id: string;
  viewId: string;
  title: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
  color: SectionColor;
}

/** 白板卡片统一宽度：与 BoardView 的 248 一致，保证种子卡片落在分区里。 */
const SEED_BOARD_CARD_WIDTH = 248;

const SEED_SECTIONS: SeedSection[] = [
  // 功能地图白板：① 记录 / ② 整理 / ③ 输出 三块分区（跟欢迎卡的 5 步一一对上）
  { id: 'sec_tut_capture', viewId: 'view_tut_board', title: '① 记录', posX: 24, posY: 24, width: 320, height: 240, color: 'slate' },
  { id: 'sec_tut_tidy', viewId: 'view_tut_board', title: '② 整理', posX: 376, posY: 24, width: 560, height: 240, color: 'indigo' },
  { id: 'sec_tut_output', viewId: 'view_tut_board', title: '③ 输出', posX: 24, posY: 304, width: 560, height: 240, color: 'amber' },

  // 整理心法白板：记录 / 整理 / 输出 三段流水线
  { id: 'sec_demo_capture', viewId: 'view_demo_board', title: '记录', posX: 24, posY: 24, width: 560, height: 240, color: 'emerald' },
  { id: 'sec_demo_tidy', viewId: 'view_demo_board', title: '整理', posX: 616, posY: 24, width: 320, height: 240, color: 'indigo' },
  { id: 'sec_demo_output', viewId: 'view_demo_board', title: '输出', posX: 24, posY: 304, width: 560, height: 240, color: 'amber' },
];

// ---------------------------------------------------------------------------
// 卡片
// ---------------------------------------------------------------------------

interface SeedCard {
  id: string;
  /** 相对今天的天数偏移：0 = 今天，-1 = 昨天 */
  offset: number;
  time: string;
  libraryId: string;
  /** 纯文本（没有 markdown 时的兜底；一句话卡片） */
  text?: string;
  markdown?: string;
  /** 在 Markdown 转块之后补充特殊块（高亮块 / 状态）做演示 */
  decorate?: (blocks: RichBlock[]) => RichBlock[];
}

const NOTE_SEEDS: SeedCard[] = [
  // -------------------------------------------------------------------------
  // 🎓 新手教程 · 首屏欢迎卡（置顶）+ 5 步教程卡
  // -------------------------------------------------------------------------
  {
    id: 'crd_welcome',
    offset: 0,
    time: '08:42',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 从这里开始：3 分钟上手 Lumir',
      '',
      '> 你好，这里是你的本地知识库。下面 5 步各对应一个真实可点的功能，照着点一遍就会了；每一步的详细教程卡，都在「🎓 新手教程」主库里。',
      '',
      '1. **记**：按 `Ctrl+N / ⌘N` 或点击顶栏「随手记」写一句话，按 `Ctrl/⌘ + Enter` 记下。正文里带 `#上手` 这样的标签，就能在侧栏「标签管理」按标签筛选。',
      '2. **理**：点击左侧边栏「待归库」，右键卡片或点击悬停归库图标即可归进主库；按住 `Ctrl/⌘` 点击卡片还能多选批量归库。',
      '3. **写**：点开这张卡进编辑器，试试标题、待办、表格、引用、代码块——图片块先显示占位，压缩完成自动出预览。',
      '4. **找**：按 `Ctrl+K / ⌘K` 打开命令搜索面板，或直接点标签 `#上手`；左侧边栏「每日复盘」热力图能按天回看记录。',
      '5. **分享**：卡片 `•••` 菜单或编辑器右上角的分享按钮，可导出 Markdown、图片，或打印成 PDF。',
      '',
      '- [x] 读完这张欢迎卡',
      '- [ ] 随手记一张卡',
      '- [ ] 把未归类里的 2 张卡归库',
      '- [ ] 在导图里拖一次叶子卡',
      '- [ ] 导出一次 Markdown',
      '',
      '所有数据只存在你自己的浏览器里，断网也能写。',
    ].join('\n'),
    decorate: (blocks) => {
      const callout: RichBlock = {
        id: 'blk_crd_welcome_callout',
        type: 'callout',
        props: { tone: 'accent' },
        content: [
          { type: 'text', text: '第一次打开？这张卡就是地图：每张教程卡都写了「怎么试」，照着点一遍就会了。' },
        ],
      };
      const next = [...blocks];
      next.splice(Math.min(1, next.length), 0, callout);
      return next;
    },
  },
  {
    id: 'crd_capture',
    offset: 0,
    time: '09:05',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 第 1 步 · 记：把闪念丢进「未归类」',
      '',
      '随手记不是写日记，是**先接住**：任何半成品的念头，一句话就够。',
      '',
      '## 怎么试',
      '',
      '- 按 `Ctrl+N / ⌘N` 或在列表顶部行内输入框输入「今天想清楚了：标签应该怎么写 #随手记」，按 `Ctrl/⌘ + Enter` 记下',
      '- Enter 只是换行，不用退出；按住抓手向上拖，能带着草稿进完整编辑器',
      '- 默认落在你正在看的库；想让碎片先进「📥 未分类收集箱」，在设置 → 默认新建位置里切一下',
      '',
      '## 为什么',
      '',
      '> 记录和整理是两件事。记录时只管写下来，分类留给之后的自己。',
      '',
      '这张卡本身也带着 `#上手 #随手记` 两个标签，直接点击卡面上的标签胶囊或在侧栏「标签管理」里点选即可只看这一类。',
    ].join('\n'),
  },
  {
    id: 'crd_organize',
    offset: 0,
    time: '09:18',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 第 2 步 · 理：归库 + 挂进视图',
      '',
      '## 怎么试',
      '',
      '- 在左侧边栏点击「待归库」，点开一张碎片卡在右侧伴随编辑栏查看',
      '- 用卡片 `•••` 菜单 →「归入主库」→ 选「🎓 新手教程」',
      '- 归库后收集箱计数减 1，卡片的整理态从「待归库」变成「已整理」',
      '- 按住 `Ctrl / ⌘` 点击多张卡片即可进入多选，一次把几张碎片一起归库',
      '',
      '## 心法',
      '',
      '- 一张卡只归**一个**主库；需要跨库参考时，把这张卡挂到别的库的视图里',
      '- 归完库再挂视图：这张卡就同时出现在「功能地图」白板和「上手路径」导图里',
      '- 同一张卡可以挂在多个视图，内容只存一份，改一处全局同步',
      '',
      '#方法',
    ].join('\n'),
  },
  {
    id: 'crd_editor',
    offset: 0,
    time: '09:30',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 第 3 步 · 写：编辑器里的 7 种块',
      '',
      '点开这张卡，试着在每一块里改一个字——改动会实时保存，卡片时间也会刷新成「最后编辑」。',
      '',
      '## 多级标题与缩进',
      '',
      '### 这是三级标题',
      '',
      '- 一级要点',
      '  - 二级要点（Tab 缩进）',
      '    - 三级要点',
      '',
      '## 待办列表',
      '',
      '- [x] 认识标题块（H1 / H2 / H3）',
      '- [ ] 插入一张表格',
      '- [ ] 插一张图片：点击编辑器顶部工具栏「＋ 插入 → 本地图片」，相册里的 HEIC 也能自动转成 JPEG',
      '',
      '## 引用',
      '',
      '> 引用块用来摘录别人的话，比如「记录比分类重要」。',
      '',
      '## 代码块',
      '',
      '```ts',
      "const steps = ['记', '理', '写', '找', '分享'];",
      'console.log(`今天先做第 ${steps.length - 4} 步`);',
      '```',
      '',
      '## 表格',
      '',
      '| 块类型 | 用途 | 入口 |',
      '| --- | --- | --- |',
      '| 标题 | 给长文分区 | 输入 # |',
      '| 表格 | 做对照 | 工具栏 / 粘贴 |',
      '| 图片 | 放截图 | 粘贴或工具栏 |',
      '',
      '## 图片占位说明',
      '',
      '插入图片后会先显示一个占位框，压缩完成后才出现预览；点图片右下角的拖拽柄可以改宽度，高度自动等比缩放。',
      '',
      '## 怎么试',
      '',
      '1. 双击任意一行文字直接改',
      '2. 选中文字按 `⌘/Ctrl + B` 加粗',
      '3. 右上角「完成」回到卡片流，卡片上的时间已经刷新',
      '',
      '#上手',
    ].join('\n'),
  },
  {
    id: 'crd_find',
    offset: 0,
    time: '09:42',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 第 4 步 · 找：搜索、标签、热力图',
      '',
      '## 怎么试',
      '',
      '- 按 `Ctrl+K / ⌘K` 搜「导图」：标题和正文都会命中，回车即可在右侧伴随栏打开',
      '- 点击任意 `#方法` 标签或在侧栏「标签管理」筛选：列表只留下带这个标签的卡，再点 × 取消',
      '- 在左侧边栏打开「每日复盘」点击热力图格子：直接预览那天记过的卡片；今天记一张，连续天数就续上',
      '- 收集箱、选库、日期聚焦、标签筛选可以叠加使用',
      '',
      '> 分类不是找东西的唯一路径。忘了放哪，就搜关键词或点标签。 #方法',
    ].join('\n'),
  },
  {
    id: 'crd_share',
    offset: 0,
    time: '09:55',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 第 5 步 · 分享：把卡片带出 Lumir',
      '',
      '## 怎么试',
      '',
      '- 卡片 `•••` 菜单 →「分享」：复制文字 / 复制 Markdown / 分享为图片 / 打印成 PDF',
      '- 编辑器右上角也有分享按钮，分享的就是正在写的这张卡',
      '- 分享面板还能按视图 / 主库导出：一个视图导出成 Markdown 大纲，一个库导出成整包',
      '- 设置 → 数据：导出 JSON 备份、导出全部 Markdown、导入 Markdown / JSON',
      '',
      '> 导出的是你自己的文件：Markdown 放哪都能读，JSON 能原样搬回 Lumir。 #输出 #上手',
    ].join('\n'),
  },
  {
    id: 'crd_map_howto',
    offset: 0,
    time: '10:10',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 导图玩法：拖叶子换分支 + 调卡片比例',
      '',
      '## 怎么试',
      '',
      '- 在「上手路径」导图里按住这张叶子卡，拖到别的分支上松手：卡片就换分支了',
      '- 拖到同一分支的另一张叶子上，会插到它前面',
      '- 点右上角「卡片」按钮，拖动比例滑条（70%–140%），整张导图会按新尺寸重排',
      '',
      '> 导图先拆问题，再挂答案：一个分支一个问题，叶子卡就是回答。 #上手',
    ].join('\n'),
  },
  {
    id: 'crd_board_howto',
    offset: 0,
    time: '10:22',
    libraryId: 'lib_tutorial',
    markdown: [
      '# 白板玩法：拖进分区 + Handle 拉线',
      '',
      '## 怎么试',
      '',
      '- 把旁边那张「AI 合成卡」拖进任意分区框，松手后它自动归入该分区',
      '- 按住卡片边缘的圆点 Handle 拖到另一张卡上，松手拉一条连线；连线可以写关系词',
      '- 分区框可以整块拖动，里面的卡片会跟着一起平移',
      '',
      '> 白板适合混沌聚类：先把相关卡片拢在一起，再用连线写清因果。 #方法',
    ].join('\n'),
  },

  // ---- 新手教程 · 历史碎片（相对今天，保证热力图 / 连续天数是真的）----
  {
    id: 'crd_tut_hist_1',
    offset: -1,
    time: '21:14',
    libraryId: 'lib_tutorial',
    text: '上手第一天：先记 3 张卡再整理。仪式感比完美重要。 #方法',
  },
  {
    id: 'crd_tut_hist_2',
    offset: -2,
    time: '19:40',
    libraryId: 'lib_tutorial',
    text: '把「未归类」清空的瞬间很爽——归库只是换个家，卡片内容一个字都不用改。 #方法',
  },
  {
    id: 'crd_tut_hist_3',
    offset: -3,
    time: '17:25',
    libraryId: 'lib_tutorial',
    text: '导图不是目录：分支是问题，叶子是答案。 #上手',
  },
  {
    id: 'crd_tut_hist_4',
    offset: -4,
    time: '22:08',
    libraryId: 'lib_tutorial',
    text: '白板的乐趣在于先不管结构，手比脑子快；拖完再回头看，关系自己浮出来。 #方法',
  },
  {
    id: 'crd_tut_hist_5',
    offset: -5,
    time: '18:10',
    libraryId: 'lib_tutorial',
    text: '今天学会用看板列表达「还差一步」——卡在同一列里排队，比记在脑子里可靠。',
  },
  {
    id: 'crd_tut_hist_6',
    offset: -7,
    time: '15:10',
    libraryId: 'lib_tutorial',
    text: '上周的碎片今天翻出来，居然还能接上——这就是不删旧卡的意义。 #方法',
  },
  {
    id: 'crd_tut_hist_7',
    offset: -9,
    time: '11:20',
    libraryId: 'lib_tutorial',
    text: '编辑器里的表格比 Excel 轻，够记对照关系就行。',
  },
  {
    id: 'crd_tut_hist_8',
    offset: -14,
    time: '10:40',
    libraryId: 'lib_tutorial',
    text: '分享一张卡给朋友，导出图片比截图清楚，还带着 Lumir 水印。 #上手',
  },
  {
    id: 'crd_tut_hist_9',
    offset: -18,
    time: '19:20',
    libraryId: 'lib_tutorial',
    text: '设置里把字体切到「跟随系统」，标题终于看起来像原生 App 了。',
  },
  {
    id: 'crd_tut_hist_10',
    offset: -30,
    time: '09:30',
    libraryId: 'lib_tutorial',
    text: '第一次打开 Lumir：所有数据都在本地，断网也能写。',
  },
  {
    id: 'crd_tut_hist_11',
    offset: -58,
    time: '21:30',
    libraryId: 'lib_tutorial',
    text: '从今天开始每天记一句：连续记录比单日数量重要。',
  },

  // -------------------------------------------------------------------------
  // 🧪 进阶演示 · 交互卡 / AI 血统 / 整理心法 / 内容流水线
  // -------------------------------------------------------------------------
  {
    id: 'crd_1',
    offset: 0,
    time: '10:30',
    libraryId: 'lib_demo',
    markdown: [
      '# 读懂交互卡：显存测算器背后的 KV Cache 公式',
      '',
      '这张交互卡不是玩具：拖动滑条时它按真实公式实时重算，是「AI 卡也可以有确定行为」的演示。',
      '',
      '## 公式',
      '',
      '$$',
      '\\text{KV}_{\\text{bytes}} = 2 \\times L \\times n_{\\text{kv}} \\times d_{\\text{head}} \\times S \\times B \\times b_{\\text{elem}}',
      '$$',
      '',
      '其中 $L$ 为 Transformer 层数，$n_{\\text{kv}}$ 为 KV 头数，$d_{\\text{head}}$ 为单头维度，$S$ 为上下文长度，$B$ 为批量大小，$b_{\\text{elem}}$ 在 FP16 下为 $2$ 字节、FP8 下为 $1$ 字节。',
      '',
      '```ts',
      'kvBytes = 2 * layers * heads * headDim * seqLen * batch * bytesPerElem',
      '```',
      '',
      '## 怎么试',
      '',
      '- 点开这张卡，把「上下文」滑条从 4K 拖到 32K，看显存条跟着涨',
      '- 把「量化」切到 FP8，同样配置下显存大约减半',
      '- 打开它绑定的「测算对照表」，调好的数字会回写进表格',
      '',
      '> KV Cache 随上下文线性增长：先压 KV，再谈堆卡。 #方法',
    ].join('\n'),
  },
  {
    id: 'crd_2',
    offset: 0,
    time: '10:38',
    libraryId: 'lib_demo',
    markdown: [
      tableMarkdown('测算对照表：上下文 × 批量 → 显存', ['上下文', '批量', 'FP8 显存', 'FP16 显存'], [
        ['4K', '8', '42 GB', '61 GB'],
        ['16K', '16', '76 GB', '118 GB'],
        ['32K', '16', '118 GB', '186 GB'],
      ]),
      '',
      '这张表是交互卡的绑定目标：滑条调好的结果会回写「FP8 显存」列。',
      '',
      '> 表格也是块：点任意一格就能改，不用进单独的表格编辑页。',
    ].join('\n'),
  },
  {
    id: 'crd_ai_synth',
    offset: 0,
    time: '11:02',
    libraryId: 'lib_demo',
    markdown: [
      '# AI 合成卡：血统随时可以查',
      '',
      '这张卡是本地 AI 工匠根据 2 张源卡合成的示例。卡片上的 AI 标记不是装饰——点开血统能看到：',
      '',
      '- 当时下的指令',
      '- 用到的源卡片（可以跳回去看）',
      '- 生成它的模型（这里是 local-craftsman）',
      '',
      '## 怎么试',
      '',
      '1. 按住 `Ctrl / ⌘` 点击两张卡片进入多选 →「AI 整理」',
      '2. 选「对比表」，本地引擎会立刻生成一张带血统的新卡',
      '3. 血统不可洗白：AI 卡永远标着来源，人改过也只会多一个「已编辑」标记',
      '',
      '> 人主 AI 辅：AI 只产出候选，放不放进库由你决定。 #方法',
    ].join('\n'),
  },
  {
    id: 'crd_flow_capture',
    offset: 0,
    time: '11:10',
    libraryId: 'lib_demo',
    markdown: [
      '# 记录：先丢进未归类，别急着分类',
      '',
      '## 怎么做',
      '',
      '- 任何一闪而过的念头，一句话记下来就好',
      '- 标签可以在写的时候顺手加，也可以在整理时补',
      '',
      '> 记录时不做决定，整理时才做判断。 #方法',
    ].join('\n'),
  },
  {
    id: 'crd_flow_why',
    offset: 0,
    time: '11:18',
    libraryId: 'lib_demo',
    text: '为什么记录和整理要分开：一次只做一种认知动作——记录是倒出脑内缓存（求快），整理是建立结构（求慢）。混在一起做，两件事都会变慢。',
  },
  {
    id: 'crd_flow_tidy',
    offset: 0,
    time: '11:26',
    libraryId: 'lib_demo',
    markdown: [
      '# 整理：一张卡只归一个主库',
      '',
      '- 主库决定这张卡「是谁的」，视图决定它「在哪儿被读到」',
      '- 同一张卡挂进多个视图不产生副本，改一处全局同步',
      '- 拿不准时先留在未归类，下次翻到时再归',
      '',
      '#方法',
    ].join('\n'),
  },
  {
    id: 'crd_flow_output',
    offset: 0,
    time: '11:34',
    libraryId: 'lib_demo',
    markdown: [
      '# 输出：从卡片拼出一篇教程',
      '',
      '1. 先在看板排出顺序（这张卡现在就在「内容流水线」的「发布」列）',
      '2. 在编辑器里把相关卡片的内容整理成文',
      '3. 用分享面板导出 Markdown，或生成图片直接发出去',
      '',
      '#方法',
    ].join('\n'),
  },
  {
    id: 'crd_math_showcase',
    offset: 0,
    time: '12:18',
    libraryId: 'lib_demo',
    markdown: [
      '# LaTeX 数学公式示例：行内、块级、对齐与矩阵',
      '',
      'Lumir 已内置本地离线 KaTeX 渲染：支持行内公式如质能方程 $E = mc^2$、欧拉恒等式 $e^{i\\pi} + 1 = 0$、条件概率 $P(A \\mid B) = \\frac{P(B \\mid A)P(A)}{P(B)}$ 以及向量记号 $\\bm{x} \\in \\mathbb{R}^d$；普通货币金额如 $99 或 $10-$20 不会被误判。',
      '',
      '## 1. Transformer 注意力机制',
      '',
      '$$',
      '\\text{Attention}(Q, K, V) = \\text{softmax}\\!\\left(\\frac{Q K^\\top}{\\sqrt{d_k}}\\right) V',
      '$$',
      '',
      '## 2. 多行对齐推导（KL 散度）',
      '',
      '$$',
      '\\begin{aligned}',
      'D_{\\mathrm{KL}}(P \\parallel Q) &= \\sum_{x \\in \\mathcal{X}} P(x) \\log \\frac{P(x)}{Q(x)} \\\\',
      '&= \\mathbb{E}_{x \\sim P}\\!\\left[\\log P(x) - \\log Q(x)\\right] \\ge 0',
      '\\end{aligned}',
      '$$',
      '',
      '## 3. 矩阵、分段函数与高斯积分',
      '',
      '$$',
      'R_{\\Theta, m} = \\begin{bmatrix} \\cos m\\theta & -\\sin m\\theta \\\\ \\sin m\\theta & \\cos m\\theta \\end{bmatrix}, \\quad \\text{ReLU}(x) = \\begin{cases} x, & x > 0 \\\\ 0, & x \\le 0 \\end{cases}',
      '$$',
      '',
      '$$',
      '\\int_{-\\infty}^{+\\infty} \\frac{1}{\\sqrt{2\\pi\\sigma^2}} e^{-\\frac{(x-\\mu)^2}{2\\sigma^2}}\\,\\mathrm{d}x = 1',
      '$$',
      '',
      '> 点开本卡进入编辑器：点击任意公式即可实时编辑并预览；在正文输入 `$x^2$` 自动转行内公式，空行输入 `$$` 加空格或回车创建块级公式。 #方法 #公式',
    ].join('\n'),
  },
  {
    id: 'crd_flow_howto',
    offset: 0,
    time: '11:42',
    libraryId: 'lib_demo',
    markdown: [
      '# 整理心法：白板分区 + 看板流水线',
      '',
      '- 白板按「记录 / 整理 / 输出」分区，卡片拖进哪块就归哪组',
      '- 看板按「选题 / 草稿 / 发布」流水线推进，拖过一列就是完成一个阶段',
      '- 导图按「问题 → 答案」挂叶子卡',
      '',
      '> 三种视图不是三份数据，是同一批卡片的三种看法。 #方法',
    ].join('\n'),
  },
  {
    id: 'crd_pipe_1',
    offset: -2,
    time: '14:20',
    libraryId: 'lib_demo',
    text: '选题：从上周的卡片里翻主题。把带 #选题 的碎片归到一起，再挑一个最想写的。 #待办',
  },
  {
    id: 'crd_pipe_2',
    offset: -1,
    time: '16:05',
    libraryId: 'lib_demo',
    text: '草稿：在编辑器里拼初稿。先写标题和三个小标题，再往每节里搬卡片。 #待办',
  },
  {
    id: 'crd_pipe_3',
    offset: 0,
    time: '12:05',
    libraryId: 'lib_demo',
    text: '发布：用分享面板导出 Markdown / 图片。导出完这张卡就可以归档了。 #待办 #分享',
  },
  {
    id: 'crd_hist_14b',
    offset: -2,
    time: '10:12',
    libraryId: 'lib_demo',
    text: '把「功能结构」导图 4 个分支都挂上卡片以后，产品骨架一眼就看得出来了。',
  },
  {
    id: 'crd_hist_15a',
    offset: -1,
    time: '22:40',
    libraryId: 'lib_demo',
    text: '昨天把白板分区全拖了一遍：拖到哪个框就归哪组，比手打标签快。',
  },
  {
    id: 'crd_demo_hist_1',
    offset: -6,
    time: '20:30',
    libraryId: 'lib_demo',
    text: '交互卡的滑条状态会本地保存，下次打开还是上次调到的位置。',
  },
  {
    id: 'crd_demo_hist_2',
    offset: -12,
    time: '18:30',
    libraryId: 'lib_demo',
    text: '给 AI 合成卡补源卡引用：血统越清楚，越敢放心用它的结论。',
  },

  // -------------------------------------------------------------------------
  // 📥 未归类（2 张教程碎片：演示"待归库 → 归库"）
  // -------------------------------------------------------------------------
  {
    id: 'crd_inbox_1',
    offset: 0,
    time: '11:50',
    libraryId: UNCATEGORIZED_LIB_ID,
    markdown: [
      '# 待归库 1：把这张卡归进「🎓 新手教程」',
      '',
      '## 怎么试',
      '',
      '- 打开这张卡 → 编辑器里「主库」那一行 → 选「🎓 新手教程」',
      '- 或回到卡片流，用卡片 `•••` 菜单 →「归入主库」',
      '- 归库后收集箱计数减 1',
      '',
      '这张卡带着 `#待归库` 标签：归库后点击卡面标签或在侧栏「标签管理」里点它，还能找到同类碎片。',
    ].join('\n'),
  },
  {
    id: 'crd_inbox_2',
    offset: 0,
    time: '11:56',
    libraryId: UNCATEGORIZED_LIB_ID,
    text: '待归库 2：这张碎片只有一句话。先记下来最重要，归库、加 #标签、挂视图都可以晚点做。 #待归库 #方法',
  },
];

interface SeedInteractive {
  id: string;
  offset: number;
  time: string;
  libraryId: string;
  payload: InteractivePayload;
  aiMeta: AiMeta;
}

const INTERACTIVE_SEEDS: SeedInteractive[] = [
  {
    id: 'crd_3',
    offset: 0,
    time: '10:46',
    libraryId: 'lib_demo',
    payload: {
      title: '拖滑条试试：LLM 显存与并发测算器',
      widgetType: 'vram_calculator',
      prompt: '根据 KV 缓存公式和测算对照表，生成一张可拖滑条调上下文的显存测算卡',
      state: { paramsB: 70, contextK: 32, batchSize: 16, quant: 'FP8' },
      customConfig: { generator: 'local-craftsman' },
    },
    aiMeta: {
      prompt: '根据 KV 缓存公式和测算对照表，生成一张可拖滑条调上下文的显存测算卡',
      sourceCardIds: ['crd_1', 'crd_2'],
      model: 'local-craftsman',
    },
  },
  {
    id: 'crd_decision',
    offset: 0,
    time: '10:54',
    libraryId: 'lib_demo',
    payload: {
      title: '拖权重试试：这张卡会现场算方案分',
      widgetType: 'decision_simulator',
      prompt: '对比「教程优先 / 进阶演示优先 / 两边都要」三条路线的投入产出，生成可调权重的评估器',
      state: { weightA: 60 },
      customConfig: {
        items: [
          { name: '教程优先', scoreA: 86, scoreB: 42 },
          { name: '进阶演示优先', scoreA: 62, scoreB: 88 },
          { name: '两边都要', scoreA: 74, scoreB: 66 },
        ],
        generator: 'local-craftsman',
      },
    },
    aiMeta: {
      prompt: '对比「教程优先 / 进阶演示优先 / 两边都要」三条路线的投入产出，生成可调权重的评估器',
      sourceCardIds: ['crd_ai_synth', 'crd_flow_why'],
      model: 'local-craftsman',
    },
  },
];

// ---------------------------------------------------------------------------
// 视图项（卡片在视图里的投影）
// ---------------------------------------------------------------------------

interface SeedMount {
  viewId: string;
  cardId: string;
  /** 导图：挂到哪个分支 */
  parentItemId?: string;
  /** 看板：挂到哪一列 */
  columnKey?: string;
  /** 看板：待办列里已完成的卡，完成时刻 = 生成时刻往前 N 分钟（演示完成态） */
  doneMinutesAgo?: number;
  /** 白板：归入哪个 Section（卡片坐标按分区左上角 + 内边距自动推算） */
  sectionId?: string;
  /** 白板：分区内第几个格子（0 起，横向排；分区宽度要放得下 slot+1 张卡） */
  slot?: number;
  /** 白板：直接指定坐标（自由卡片用；与 sectionId 二选一） */
  posX?: number;
  posY?: number;
  /** 白板：与同一视图里另一张卡（按 cardId）连一条语义线（写进 config.edges） */
  edge?: {
    to: string;
    label?: string;
    fromAnchor?: BoardAnchor;
    toAnchor?: BoardAnchor;
  };
}

const SEED_MOUNTS: SeedMount[] = [
  // ---- 上手路径导图（5 个步骤分支，每支 1–2 张叶子卡）----
  { viewId: 'view_tut_map', cardId: 'crd_capture', parentItemId: 'vi_tut_capture' },
  { viewId: 'view_tut_map', cardId: 'crd_map_howto', parentItemId: 'vi_tut_capture' },
  { viewId: 'view_tut_map', cardId: 'crd_organize', parentItemId: 'vi_tut_tidy' },
  { viewId: 'view_tut_map', cardId: 'crd_editor', parentItemId: 'vi_tut_write' },
  { viewId: 'view_tut_map', cardId: 'crd_find', parentItemId: 'vi_tut_find' },
  { viewId: 'view_tut_map', cardId: 'crd_share', parentItemId: 'vi_tut_share' },

  // ---- 功能地图白板（① 记录 / ② 整理 / ③ 输出 + 自由卡）----
  { viewId: 'view_tut_board', cardId: 'crd_capture', sectionId: 'sec_tut_capture' },
  { viewId: 'view_tut_board', cardId: 'crd_organize', sectionId: 'sec_tut_tidy', slot: 0 },
  { viewId: 'view_tut_board', cardId: 'crd_board_howto', sectionId: 'sec_tut_tidy', slot: 1 },
  { viewId: 'view_tut_board', cardId: 'crd_editor', sectionId: 'sec_tut_output', slot: 0 },
  { viewId: 'view_tut_board', cardId: 'crd_share', sectionId: 'sec_tut_output', slot: 1 },
  // 跨库软引用：进阶演示的 AI 卡挂在新手白板上，同时充当"自由卡拖进分区"的演示素材
  { viewId: 'view_tut_board', cardId: 'crd_ai_synth', posX: 640, posY: 304 },

  // ---- 本周上手看板：第一列是待办列（4 张，2 张已完成）----
  { viewId: 'view_tut_kanban', cardId: 'crd_capture', columnKey: '待办', doneMinutesAgo: 200 },
  { viewId: 'view_tut_kanban', cardId: 'crd_organize', columnKey: '待办', doneMinutesAgo: 95 },
  { viewId: 'view_tut_kanban', cardId: 'crd_editor', columnKey: '待办' },
  { viewId: 'view_tut_kanban', cardId: 'crd_find', columnKey: '待办' },
  { viewId: 'view_tut_kanban', cardId: 'crd_share', columnKey: '进行中' },
  { viewId: 'view_tut_kanban', cardId: 'crd_welcome', columnKey: '已掌握' },

  // ---- 整理心法白板（记录 / 整理 / 输出 三段流水线 + 自由卡）----
  { viewId: 'view_demo_board', cardId: 'crd_flow_capture', sectionId: 'sec_demo_capture', slot: 0 },
  { viewId: 'view_demo_board', cardId: 'crd_flow_why', sectionId: 'sec_demo_capture', slot: 1 },
  { viewId: 'view_demo_board', cardId: 'crd_flow_tidy', sectionId: 'sec_demo_tidy', slot: 0 },
  { viewId: 'view_demo_board', cardId: 'crd_flow_output', sectionId: 'sec_demo_output', slot: 0 },
  { viewId: 'view_demo_board', cardId: 'crd_flow_howto', sectionId: 'sec_demo_output', slot: 1 },
  { viewId: 'view_demo_board', cardId: 'crd_pipe_1', posX: 616, posY: 304 },

  // ---- 功能结构导图（4 个能力分支）----
  { viewId: 'view_demo_map', cardId: 'crd_1', parentItemId: 'vi_demo_edit' },
  { viewId: 'view_demo_map', cardId: 'crd_2', parentItemId: 'vi_demo_edit' },
  { viewId: 'view_demo_map', cardId: 'crd_3', parentItemId: 'vi_demo_widget' },
  { viewId: 'view_demo_map', cardId: 'crd_decision', parentItemId: 'vi_demo_widget' },
  { viewId: 'view_demo_map', cardId: 'crd_ai_synth', parentItemId: 'vi_demo_ai' },
  { viewId: 'view_demo_map', cardId: 'crd_flow_capture', parentItemId: 'vi_demo_flow' },
  { viewId: 'view_demo_map', cardId: 'crd_flow_output', parentItemId: 'vi_demo_flow' },

  // ---- 内容流水线看板（拖动换列演示；发布列挂了新手教程的分享卡 → 跨库引用）----
  { viewId: 'view_demo_kanban', cardId: 'crd_pipe_1', columnKey: '选题' },
  { viewId: 'view_demo_kanban', cardId: 'crd_pipe_2', columnKey: '草稿' },
  { viewId: 'view_demo_kanban', cardId: 'crd_pipe_3', columnKey: '发布' },
  { viewId: 'view_demo_kanban', cardId: 'crd_share', columnKey: '发布' },
];

/** 白板连线（关系词 + 两端锚点），写进 views.config.edges。 */
interface SeedEdge {
  viewId: string;
  from: string;
  to: string;
  label: string;
  fromAnchor: BoardAnchor;
  toAnchor: BoardAnchor;
}

const SEED_EDGES: SeedEdge[] = [
  // 功能地图：记录 → 整理 → 输出；跨库 AI 卡作为「示例」指向输出区
  { viewId: 'view_tut_board', from: 'crd_capture', to: 'crd_organize', label: '沉淀', fromAnchor: 'right', toAnchor: 'left' },
  { viewId: 'view_tut_board', from: 'crd_organize', to: 'crd_share', label: '兑现', fromAnchor: 'bottom', toAnchor: 'top' },
  { viewId: 'view_tut_board', from: 'crd_ai_synth', to: 'crd_share', label: '示例', fromAnchor: 'left', toAnchor: 'right' },
  // 整理心法：记录 → 整理 → 输出
  { viewId: 'view_demo_board', from: 'crd_flow_capture', to: 'crd_flow_tidy', label: '沉淀', fromAnchor: 'right', toAnchor: 'left' },
  { viewId: 'view_demo_board', from: 'crd_flow_tidy', to: 'crd_flow_output', label: '加工', fromAnchor: 'bottom', toAnchor: 'top' },
];

// ---------------------------------------------------------------------------

/** 给 Markdown 生成的块补稳定 id：目录跳转 / 读态表格编辑都依赖块 id。 */
function assignBlockIds(blocks: RichBlock[], prefix: string): RichBlock[] {
  return blocks.map((block, index) => {
    const path = `${prefix}_${index}`;
    return {
      ...block,
      id: block.id ?? path,
      ...(block.children && block.children.length > 0
        ? { children: assignBlockIds(block.children, path) }
        : {}),
    };
  });
}

function noteDoc(seed: SeedCard): RichDoc {
  const projection = richTextFromMarkdown(seed.markdown ?? seed.text ?? '');
  const decorated = seed.decorate ? seed.decorate(projection.doc.blocks) : projection.doc.blocks;
  return { version: 1, blocks: assignBlockIds(decorated, `blk_${seed.id}`) };
}

// ---- 追加「LLM 原理」主库（大白板 + 日常笔记，见 seedLlm.ts）----
SEED_LIBRARIES.push({
  ...LLM_LIBRARY,
  folders: LLM_LIBRARY.folders.map((folder, index) => ({ ...folder, sortOrder: orderAt(index) })),
});
Object.assign(SEED_CARD_FOLDERS, LLM_CARD_FOLDERS);
SEED_VIEWS.push(...LLM_VIEWS);
SEED_SECTIONS.push(...LLM_SECTIONS);
NOTE_SEEDS.push(...LLM_NOTES);
SEED_MOUNTS.push(...LLM_MOUNTS);
SEED_EDGES.push(...LLM_EDGES);

export function buildSeedDb(now: Date = new Date()): CrystalDb {
  const createdAt = now.getTime();
  const makeTimestamp = (offset: number, time: string) => stamp(now, offset, time);

  // ---- 主库 ----
  const libraries: Library[] = SEED_LIBRARIES.map((library, index) => ({
    ...library,
    sortOrder: orderAt(index),
    createdAt,
  }));

  // ---- 视图（同库内按出现顺序排序）----
  const viewOrderInLibrary = new Map<string, number>();
  const views: WorkspaceView[] = SEED_VIEWS.map((seed) => {
    const index = viewOrderInLibrary.get(seed.libraryId) ?? 0;
    viewOrderInLibrary.set(seed.libraryId, index + 1);
    // v5：看板列 / 白板连线与视口都收进 config；v3.2 追加 columnMeta / mindmapCardScale
    const config: ViewConfig = {};
    if (seed.viewType === 'kanban') {
      config.columns = [...(seed.columns ?? DEFAULT_KANBAN_COLUMNS)];
      if (seed.columnMeta) config.columnMeta = seed.columnMeta;
    }
    if (seed.viewType === 'board') {
      config.edges = [];
      if (seed.viewport) config.viewport = seed.viewport;
    }
    if (seed.viewType === 'mindmap' && seed.mindmapCardScale !== undefined) {
      config.mindmapCardScale = seed.mindmapCardScale;
    }
    return {
      id: seed.id,
      libraryId: seed.libraryId,
      title: seed.title,
      viewType: seed.viewType,
      sortOrder: orderAt(index),
      ...(Object.keys(config).length > 0 ? { config } : {}),
      createdAt,
      updatedAt: createdAt,
    };
  });

  // ---- 导图分支 ----
  const nodeIndex = new Map<string, number>();
  const viewItems: ViewItem[] = [];
  for (const seed of SEED_NODES) {
    const groupKey = `${seed.viewId}:${seed.parentId ?? 'ROOT'}`;
    const index = nodeIndex.get(groupKey) ?? 0;
    nodeIndex.set(groupKey, index + 1);
    const node: ViewNodeItem = {
      id: seed.id,
      viewId: seed.viewId,
      itemKind: 'node',
      parentItemId: seed.parentId,
      title: seed.title,
      isCollapsed: false,
      sortOrder: orderAt(index),
      createdAt,
      updatedAt: createdAt,
    };
    viewItems.push(node);
  }

  // ---- 白板分区（v5 Section）：分区与卡片共享视图内的排序键序列 ----
  const boardOrderIndex = new Map<string, number>();
  for (const seed of SEED_SECTIONS) {
    const index = boardOrderIndex.get(seed.viewId) ?? 0;
    boardOrderIndex.set(seed.viewId, index + 1);
    const section: ViewSectionItem = {
      id: seed.id,
      viewId: seed.viewId,
      itemKind: 'section',
      title: seed.title,
      posX: seed.posX,
      posY: seed.posY,
      width: seed.width,
      height: seed.height,
      color: seed.color,
      parentItemId: null,
      sortOrder: orderAt(index),
      createdAt,
      updatedAt: createdAt,
    };
    viewItems.push(section);
  }

  // ---- 卡片 ----
  const cards: Card[] = [];
  const cardById = new Map<string, Card>();
  const addCard = (card: Card) => {
    cards.push(card);
    cardById.set(card.id, card);
  };

  for (const seed of NOTE_SEEDS) {
    const capturedDate = makeTimestamp(seed.offset, seed.time);
    const doc = noteDoc(seed);
    const card: NoteCard = {
      id: seed.id,
      libraryId: seed.libraryId,
      cardType: 'note',
      authorType: seed.id === 'crd_ai_synth' ? 'ai_synthesized' : 'human',
      ...(seed.id === 'crd_ai_synth'
        ? {
            aiMeta: {
              prompt: '把两张卡的核心结论合成一张可读的卡片',
              sourceCardIds: ['crd_1', 'crd_2'],
              model: 'local-craftsman',
            } satisfies AiMeta,
          }
        : {}),
      payload: richTextFromBlocks(doc.blocks),
      triageStatus: seed.libraryId === UNCATEGORIZED_LIB_ID ? 'inbox' : 'curated',
      capturedDate,
      // 首屏置顶欢迎卡：打开 App 第一眼就是「从这里开始」
      ...(seed.id === 'crd_welcome' ? { pinnedAt: createdAt - 60_000 } : {}),
      createdAt: parseTimestamp(capturedDate).getTime(),
      updatedAt: parseTimestamp(capturedDate).getTime(),
    };
    addCard(card);
  }

  for (const seed of INTERACTIVE_SEEDS) {
    const capturedDate = makeTimestamp(seed.offset, seed.time);
    const card: InteractiveCard = {
      id: seed.id,
      libraryId: seed.libraryId,
      cardType: 'interactive',
      authorType: 'ai_synthesized',
      aiMeta: seed.aiMeta,
      payload: seed.payload,
      triageStatus: seed.libraryId === UNCATEGORIZED_LIB_ID ? 'inbox' : 'curated',
      capturedDate,
      createdAt: parseTimestamp(capturedDate).getTime(),
      updatedAt: parseTimestamp(capturedDate).getTime(),
    };
    addCard(card);
  }

  // 时间流按记录时间倒序读起来更顺：卡数组本身不排序，选择器负责排
  cards.sort((a, b) => (a.capturedDate < b.capturedDate ? 1 : -1));

  // ---- 视图项：卡片投影 ----
  const viewById = new Map(views.map((view) => [view.id, view]));
  const sectionById = new Map(SEED_SECTIONS.map((section) => [section.id, section]));
  const cardItemIndex = new Map<string, number>();
  for (const mount of SEED_MOUNTS) {
    const card = cardById.get(mount.cardId);
    const view = viewById.get(mount.viewId);
    if (!card || !view) continue;
    const itemId = `vi_${mount.viewId.replace(/^view_/, '')}_${mount.cardId}`;
    let posX: number | undefined;
    let posY: number | undefined;
    let sectionId: string | undefined;
    let index: number;
    if (view.viewType === 'board') {
      // 白板：卡片落在分区内部（左上角 + 内边距，按 slot 横向排）；没有分区时退回自由坐标
      const section = mount.sectionId ? sectionById.get(mount.sectionId) : undefined;
      const slot = mount.slot ?? 0;
      sectionId = section?.id;
      posX =
        mount.posX ??
        (section ? section.posX + SECTION_PADDING + slot * (SEED_BOARD_CARD_WIDTH + SECTION_PADDING) : 24);
      posY = mount.posY ?? (section ? section.posY + SECTION_HEADER_HEIGHT + SECTION_PADDING : 24);
      // 分区与卡片共享同一个视图内排序键序列，避免撞键
      index = boardOrderIndex.get(view.id) ?? 0;
      boardOrderIndex.set(view.id, index + 1);
    } else {
      const groupKey = `${mount.viewId}:${mount.parentItemId ?? mount.columnKey ?? 'BOARD'}`;
      index = cardItemIndex.get(groupKey) ?? 0;
      cardItemIndex.set(groupKey, index + 1);
    }

    const item: ViewCardItem = {
      id: itemId,
      viewId: mount.viewId,
      itemKind: 'card',
      cardId: mount.cardId,
      sortOrder: orderAt(index),
      createdAt,
      updatedAt: createdAt,
      ...(view.viewType === 'mindmap' && mount.parentItemId
        ? { parentItemId: mount.parentItemId }
        : {}),
      ...(view.viewType === 'board' && sectionId ? { parentItemId: sectionId } : {}),
      ...(view.viewType === 'board' && posX !== undefined && posY !== undefined ? { posX, posY } : {}),
      ...(view.viewType === 'kanban'
        ? { columnKey: mount.columnKey ?? (view.config?.columns ?? DEFAULT_KANBAN_COLUMNS)[0] }
        : {}),
      ...(view.viewType === 'kanban' && mount.doneMinutesAgo !== undefined
        ? { doneAt: createdAt - mount.doneMinutesAgo * 60_000 }
        : {}),
    };
    viewItems.push(item);
  }

  // ---- 白板连线（v5）：生成 config.edges 的 BoardEdge（关系词 + 锚点）----
  const boardItemIdByCard = new Map<string, string>();
  for (const item of viewItems) {
    if (item.itemKind !== 'card') continue;
    const view = viewById.get(item.viewId);
    if (view?.viewType !== 'board') continue;
    boardItemIdByCard.set(`${item.viewId}:${item.cardId}`, item.id);
  }
  const boardEdgeIndex = new Map<string, number>();
  for (const seed of SEED_EDGES) {
    const view = viewById.get(seed.viewId);
    if (!view || view.viewType !== 'board') continue;
    const fromId = boardItemIdByCard.get(`${seed.viewId}:${seed.from}`);
    const toId = boardItemIdByCard.get(`${seed.viewId}:${seed.to}`);
    if (!fromId || !toId || fromId === toId) continue;
    const index = boardEdgeIndex.get(view.id) ?? 0;
    boardEdgeIndex.set(view.id, index + 1);
    const edge: BoardEdge = {
      id: `edg_${view.id.replace(/^view_/, '')}_${index + 1}`,
      fromItemId: fromId,
      toItemId: toId,
      fromAnchor: seed.fromAnchor,
      toAnchor: seed.toAnchor,
      label: seed.label,
    };
    view.config = { ...(view.config ?? {}), edges: [...(view.config?.edges ?? []), edge] };
  }

  // ---- 交互卡绑到 crd_2 里的第一张表（表格块 id 在文档生成后就固定了）----
  const targetCard = cardById.get('crd_2');
  const targetTable =
    targetCard && targetCard.cardType === 'note'
      ? listTableBlocks(targetCard.payload.doc.blocks)[0]
      : undefined;
  const bindings: CardBinding[] = targetTable?.id
    ? [
        {
          interactiveCardId: 'crd_3',
          targetCardId: 'crd_2',
          targetBlockId: targetTable.id,
          permission: 'read_write',
        },
      ]
    : [];

  const cardsWithFolders: Card[] = cards.map((card) => {
    const folderId = SEED_CARD_FOLDERS[card.id];
    if (!folderId) return card;
    const library = libraries.find((entry) => entry.id === card.libraryId);
    return library?.folders?.some((folder) => folder.id === folderId)
      ? { ...card, folderId }
      : card;
  });

  return mergeScenarioPackIntoDb(
    {
      schemaVersion: SCHEMA_VERSION,
      libraries,
      views,
      viewItems,
      cards: cardsWithFolders,
      bindings,
      prefs: {
        // 首屏停在「卡片」Tab 的「新手教程」库：置顶的欢迎卡 + 今天的教程卡都在第一屏。
        activeTab: 'cards',
        activeLibraryId: 'lib_tutorial',
        activeViewId: null,
        activeFolderId: null,
        selectedNodeId: null,
        selectedDateFilter: null,
        captureTarget: 'vault',
        previewWidth: 'tablet',
        ai: { mode: 'local', apiKey: '', model: 'deepseek-chat' },
      },
    },
    now,
  );
}

/**
 * 极简初始工作台（首次安装默认加载）：
 * - 1 个用户主库「我的笔记」+ 系统「未归类」；
 * - 仅 2 张桌面端原生示例卡（1 张置顶简短欢迎卡 + 1 张待归库碎片），无假历史记录、无多余视图；
 * - 完整 38 卡 / 6 视图演示仍保留在 `buildSeedDb()`，可在设置页按需载入。
 */
export function buildStarterDb(now: Date = new Date()): CrystalDb {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const welcomeMs = Math.max(dayStart, now.getTime() - 2 * 60_000);
  const inboxMs = Math.max(dayStart, now.getTime() - 60_000);

  const libraries: Library[] = [
    {
      id: UNCATEGORIZED_LIB_ID,
      title: '未归类',
      icon: '📥',
      isSystem: true,
      sortOrder: orderAt(0),
      createdAt: dayStart,
    },
    {
      id: 'lib_notes',
      title: '我的笔记',
      icon: '📝',
      sortOrder: orderAt(1),
      createdAt: dayStart + 1000,
    },
  ];

  const welcomeMarkdown = [
    '# 欢迎使用 Lumir',
    '',
    '所有内容只保存在本机，打开就能写。',
    '',
    '- 在上方输入框直接记下想法，按 `Ctrl/⌘ + Enter` 存入，或点 **展开** 进入完整编辑器',
    '- 点任意卡片阅读与编辑；按 `Ctrl/⌘ + K` 全局搜索或切换命令，按 `Ctrl/⌘ + J` 唤起 Lumir AI',
    '- 按 `Ctrl/⌘ + \\` 折展左侧主库树，随时新建主库、白板、导图、看板或导入 PDF 论文',
  ].join('\n');

  const inboxMarkdown = [
    '# 试试整理这条碎片',
    '',
    '随手记下的想法可以先留在「待归库」，整理时点悬停归库图标或右键归入主库即可。 #示例',
  ].join('\n');

  const welcomeCapturedDate = toTimestamp(new Date(welcomeMs));
  const inboxCapturedDate = toTimestamp(new Date(inboxMs));
  const welcomeCreatedAt = parseTimestamp(welcomeCapturedDate).getTime();
  const inboxCreatedAt = parseTimestamp(inboxCapturedDate).getTime();

  const cards: Card[] = [
    {
      id: 'crd_starter_welcome',
      cardType: 'note',
      authorType: 'human',
      libraryId: 'lib_notes',
      capturedDate: welcomeCapturedDate,
      triageStatus: 'curated',
      pinnedAt: welcomeCreatedAt,
      createdAt: welcomeCreatedAt,
      updatedAt: welcomeCreatedAt,
      payload: richTextFromMarkdown(welcomeMarkdown),
    },
    {
      id: 'crd_starter_inbox',
      cardType: 'note',
      authorType: 'human',
      libraryId: UNCATEGORIZED_LIB_ID,
      capturedDate: inboxCapturedDate,
      triageStatus: 'inbox',
      createdAt: inboxCreatedAt,
      updatedAt: inboxCreatedAt,
      payload: richTextFromMarkdown(inboxMarkdown),
    },
  ];

  return {
    schemaVersion: SCHEMA_VERSION,
    libraries,
    views: [],
    viewItems: [],
    cards,
    bindings: [],
    prefs: {
      activeTab: 'cards',
      activeLibraryId: 'lib_notes',
      activeViewId: null,
      activeFolderId: null,
      selectedNodeId: null,
      selectedDateFilter: null,
      captureTarget: 'vault',
      previewWidth: 'tablet',
      ai: { mode: 'local', apiKey: '', model: 'deepseek-chat' },
    },
  };
}

/** AI 生成卡的演示方案清单（DeepSeek 不可用时的确定性兜底）。 */
export const DEMO_WIDGET_ITEMS: WidgetItem[] = [
  { name: '方案 A', scoreA: 82, scoreB: 64 },
  { name: '方案 B', scoreA: 68, scoreB: 90 },
];