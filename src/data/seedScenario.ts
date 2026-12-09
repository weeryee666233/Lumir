/**
 * 真实场景示例包：「🚀 独立产品 · 0→1 实战」（FocusFlow 1.0 从立项到上线）
 *
 * 专用于完整体验 Lumir 的**白板（Heptabase 级）**与**思维导图（XMind 级）**全部能力：
 * 1. **白板「产品 0→1 战略全景 · 白板」**：
 *    - 多层嵌套 Section 分区（顶层大区嵌套子分区，拖动父分区整体平移）；
 *    - 三态卡片密度（folded / compact / full）+ 自定义卡片宽度（200–480px）；
 *    - 分区锁定 + 单卡锁定（「风险红线」分区）；
 *    - Handle-to-Handle 贝塞尔语义连线（12 条关系词连线，锚点合理排布不交叉）；
 *    - 自由散落卡片（可直接拖入分区测试磁吸归组）+ 画布内嵌实时交互测算卡；
 * 2. **思维导图「FocusFlow 1.0 全链路蓝图 · 导图」**：
 *    - 4 层深度共 33 个主题节点（中心主题 → 5 大主干 → 13 二级分支 → 14 三级细化节点）；
 *    - 彩虹分支 + 渐细树枝连线 + 节点色板/形状/字号/加粗 + XMind 轻标（★ / P1 / P2 / ✓ / ! / ?）；
 *    - 1 个预折叠分支（「v1.1 候选需求池 +3」）演示折叠计数胶囊；
 *    - 同一批卡片跨视图复用挂载（1–2 张/节点），改一处全局同步。
 *
 * 导出 `mergeScenarioPackIntoDb(db)` 支持**无损幂等合并**到任意现有数据库（不覆盖用户已有数据）。
 */

import { addDays, parseTimestamp, toDateKey } from '@/lib/date';
import { ORDER_START, ORDER_STEP, orderBetween, orderFromNumber } from '@/domain/order';
import { richTextFromBlocks, richTextFromMarkdown } from '@/domain/richdoc';
import {
  type AiMeta,
  type BoardAnchor,
  type BoardEdge,
  type Card,
  type CrystalDb,
  type DisplayMode,
  type InteractiveCard,
  type Library,
  type NodeColor,
  type NodeFontSize,
  type NodeMarker,
  type NodeShape,
  type NoteCard,
  type RichBlock,
  type RichDoc,
  type SectionColor,
  type ViewCardItem,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type WorkspaceView,
} from '@/domain/types';

export const SCENARIO_LIB_ID = 'lib_indie_launch';
export const SCENARIO_BOARD_VIEW_ID = 'view_indie_board';
export const SCENARIO_MINDMAP_VIEW_ID = 'view_indie_mindmap';

const orderAt = (index: number) => orderFromNumber(ORDER_START + index * ORDER_STEP);

function stamp(now: Date, offsetDays: number, time: string): string {
  return `${toDateKey(addDays(now, offsetDays))} ${time}`;
}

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

function makeDoc(id: string, markdown: string): RichDoc {
  const projection = richTextFromMarkdown(markdown);
  return { version: 1, blocks: assignBlockIds(projection.doc.blocks, `blk_${id}`) };
}

// ---------------------------------------------------------------------------
// 卡片内容（15 张真实富文本笔记卡 + 1 张交互测算卡）
// ---------------------------------------------------------------------------

interface ScenarioNoteSeed {
  id: string;
  folderId: string;
  offset: number;
  time: string;
  markdown: string;
}

const SCENARIO_NOTES: ScenarioNoteSeed[] = [
  {
    id: 'crd_indie_interview',
    folderId: 'fold_indie_research',
    offset: -6,
    time: '20:15',
    markdown: [
      '# 28 位目标用户深访纪要',
      '',
      '过去两周访谈了 28 位重度知识工作者（19 位工程师/独立开发者、9 位产品与研究者），聚焦「日常任务 + 笔记割裂」问题：',
      '',
      '| 高频痛点 | 提及人数 | 占比 | 典型原话 |',
      '| --- | --- | --- | --- |',
      '| 启动太慢、闪念来不及记 | 22 / 28 | 79% | 「Notion 还在转圈，我灵感已经没了」 |',
      '| 番茄钟与笔记完全割裂 | 19 / 28 | 68% | 「专注完 25 分钟，记下来的东西找不到放哪」 |',
      '| 担心云端锁定与断网不可用 | 17 / 28 | 61% | 「出差高铁上打不开任务列表最崩溃」 |',
      '',
      '> 结论：切入点不是“全能文档”，而是**毫秒级启动的本地专注 + 卡片沉淀**。 #产品实战 #用户研究 #访谈',
    ].join('\n'),
  },
  {
    id: 'crd_indie_competitor',
    folderId: 'fold_indie_research',
    offset: -5,
    time: '15:40',
    markdown: [
      '# 竞品拆解：Notion / 滴答清单 / Obsidian',
      '',
      '| 产品 | 强项 | 明显短板 | 我们的差异机会 |',
      '| --- | --- | --- | --- |',
      '| Notion | 协作与数据库极强 | 冷启动 3–5s、离线弱 | 本地毫秒启动、零卡顿 |',
      '| 滴答清单 | 日程与提醒成熟 | 笔记弱，缺深度复盘 | 专注记录直接落成知识卡 |',
      '| Obsidian | 本地 Markdown 自由 | 缺任务闭环、门槛高 | 开箱即用 + 白板/导图一体 |',
      '',
      '- 不与 Notion 拼多人协作，也不与滴答拼团队日历',
      '- 专注服务**单人深度工作流**：捕获 → 专注执行 → 复盘归档',
      '',
      '#产品实战 #竞品',
    ].join('\n'),
  },
  {
    id: 'crd_indie_pain',
    folderId: 'fold_indie_research',
    offset: -4,
    time: '21:10',
    markdown: [
      '# 核心痛点提炼：为什么工具越用越累？',
      '',
      '综合 28 份访谈与竞品拆解，用户真正流失的不是功能不够，而是**上下文切换税**过高：',
      '',
      '1. **记录阻力大**：想记一条想法，先选目录、再起标题、再等同步——80% 的闪念在打开工具前就放弃了',
      '2. **执行与沉淀断层**：任务勾完就消失，踩过的坑和产出的思考没有自动汇入知识库',
      '3. **整理焦虑**：文件夹越建越深，最后沦为“只写不看”的数字坟场',
      '',
      '> 核心价值主张：**按一个快捷键记下，开一个专注段推进，每周用白板和导图一次收网。** #产品实战 #痛点',
    ].join('\n'),
  },
  {
    id: 'crd_indie_mvp',
    folderId: 'fold_indie_product',
    offset: -4,
    time: '22:30',
    markdown: [
      '# MVP 1.0 范围与砍需求清单',
      '',
      '严格锁死 6 周交付窗口，只保留核心闭环：',
      '',
      '## 1.0 必做（Must-Have）',
      '',
      '- [x] 全局快捷键唤起随手记（`Ctrl/⌘ + Shift + N`）',
      '- [x] 专注计时器绑定卡片（结束后自动追加工作日志）',
      '- [x] 本地透明文件夹 + WebDAV 增量同步',
      '- [ ] 每日时间轴复盘 + 周报一键汇总',
      '',
      '## 明确砍掉（推迟至 v1.1+）',
      '',
      '- 移动端 App（先做稳桌面端）',
      '- 多人实时协同编辑',
      '- 插件市场与自定义脚本',
      '',
      '#产品实战 #MVP',
    ].join('\n'),
  },
  {
    id: 'crd_indie_arch',
    folderId: 'fold_indie_product',
    offset: -3,
    time: '11:20',
    markdown: [
      '# 本地优先架构选型：Tauri 2 + SQLite + WebDAV',
      '',
      '- **壳层**：Tauri 2（Rust 后端，安装包 < 12MB，常驻内存比 Electron 降 65%）',
      '- **存储**：主快照原子写入 + Markdown 镜像双写，用户随时可用任意编辑器打开',
      '- **同步**：标准 RFC 4918 WebDAV（支持坚果云 / Nextcloud / 群晖 NAS），无需自建中心服务器',
      '',
      '```ts',
      'interface SyncManifest {',
      '  deviceId: string;',
      '  rev: number;',
      '  dbSha256: string;',
      '  updatedAt: number;',
      '}',
      '```',
      '',
      '> 零云端运维成本，顺带成为最强的隐私卖点。 #产品实战 #架构',
    ].join('\n'),
  },
  {
    id: 'crd_indie_perf',
    folderId: 'fold_indie_product',
    offset: -3,
    time: '16:05',
    markdown: [
      '# 性能与体验红线：冷启动 < 400ms',
      '',
      '| 交互环节 | 目标上限 | 实测均值 | 优化手段 |',
      '| --- | --- | --- | --- |',
      '| 应用冷启动到可输入 | < 400ms | 290ms | 延迟加载重型编辑器与 PDF 引擎 |',
      '| 全局搜索 5,000 张卡 | < 30ms | 14ms | 内存倒排索引 + 前缀命中 |',
      '| 白板拖拽 60 张卡 | 60 fps | 60 fps | 拖拽期纯 transform 预览，pointerup 落盘 |',
      '',
      '> 流畅感是独立软件战胜大厂臃肿套件的唯一杠杆。 #产品实战 #架构 #体验',
    ].join('\n'),
  },
  {
    id: 'crd_indie_pricing',
    folderId: 'fold_indie_growth',
    offset: -2,
    time: '10:30',
    markdown: [
      '# 定价策略：买断制为主，轻量云同步按年订阅',
      '',
      '| 方案 | 价格 | 包含权益 | 目标人群 |',
      '| --- | --- | --- | --- |',
      '| Free 个人版 | ¥0 永久 | 全功能本地卡片、白板、导图、导出 | 体验与轻度用户 |',
      '| Pro 买断版 | ¥128（早鸟 ¥88） | WebDAV 同步、AI 助手接入、无限视图 | 独立开发者/研究者 |',
      '| Cloud Sync | ¥68 / 年 | 官方托管加密同步 + 历史快照 | 不想折腾 WebDAV 的用户 |',
      '',
      '- **反订阅疲劳**：核心软件一次性买断，口碑传播阻力最小',
      '- **早鸟锚定**：首发前 72 小时 7 折，制造明确转化窗口',
      '',
      '#产品实战 #定价 #商业化',
    ].join('\n'),
  },
  {
    id: 'crd_indie_launch_channel',
    folderId: 'fold_indie_growth',
    offset: -2,
    time: '14:50',
    markdown: [
      '# 冷启动发布节奏：D-7 到 D+14 渠道矩阵',
      '',
      '| 阶段 | 渠道 | 内容形式 | 预期目标 |',
      '| --- | --- | --- | --- |',
      '| D-7 预热 | 即刻 / X | 30s 流畅白板演示动图 + 等候名单 | 收集 300 封测试邮箱 |',
      '| D-Day 首发 | Product Hunt / 少数派 | 真实痛点故事 + 2 分钟无废话视频 | 首发日 1,500+ 访问 |',
      '| D+3 跟进 | V2EX / Reddit | 开源同步协议与架构复盘技术长文 | 精准开发者转化 |',
      '| D+14 复盘 | 公众号 / Newsletter | 公开首月收入与踩坑记录（Build in Public） | 二次传播与信任沉淀 |',
      '',
      '#产品实战 #增长 #冷启动',
    ].join('\n'),
  },
  {
    id: 'crd_indie_onboarding',
    folderId: 'fold_indie_growth',
    offset: -1,
    time: '09:45',
    markdown: [
      '# 首 3 分钟留存设计：Aha Moment 路径',
      '',
      '新用户首次打开最怕面对一片空白，设计 3 步无痛激活：',
      '',
      '1. **0–30s**：无需注册登录，直接进入工作台，顶部就能敲第一句话',
      '2. **30–90s**：一键切换「白板 / 导图」查看预置真实示例，感受卡片跨视图复用',
      '3. **90–180s**：按 `Ctrl+K` 搜到刚才写的卡片并拖进白板分区 → 触发 Aha Moment',
      '',
      '> 目标指标：首次打开后 5 分钟内至少创建 2 张卡的用户占比 > 55%。 #产品实战 #增长 #留存',
    ].join('\n'),
  },
  {
    id: 'crd_indie_retention',
    folderId: 'fold_indie_retro',
    offset: -1,
    time: '19:20',
    markdown: [
      '# 内测第 1 周留存与反馈复盘',
      '',
      '首批邀请 186 名内测用户，真实数据如下：',
      '',
      '- **次日留存（D1）**：64.5%（高于 50% 预期）',
      '- **7 日留存（D7）**：38.2%（主要流失在第 3 天“卡片多了不会整理”）',
      '- **高频赞美**：启动速度、白板分区磁吸、本地透明 Markdown 备份',
      '- **集中吐槽 Top 2**：导图缺少一键切换布局、白板卡片不能调宽（已在本周修完）',
      '',
      '#产品实战 #复盘 #数据',
    ].join('\n'),
  },
  {
    id: 'crd_indie_risk_sync',
    folderId: 'fold_indie_retro',
    offset: -1,
    time: '21:00',
    markdown: [
      '# 风险 1：多端同步冲突导致丢数据（P0 红线）',
      '',
      '笔记软件只要丢过一次用户数据，口碑直接归零。必须三层兜底：',
      '',
      '- **本地原子写**：先写 `.tmp` 再 `rename`，崩溃绝不写坏 `db.json`',
      '- **按小时轮转备份**：自动保留最近 12 份历史快照，一键回滚',
      '- **冲突不静默覆盖**：远端 hash 不一致时自动另存冲突副本并弹窗由用户裁决',
      '',
      '> 宁可多留一份冲突副本，绝不静默覆盖用户的任意一个字。 #产品实战 #风险 #架构',
    ].join('\n'),
  },
  {
    id: 'crd_indie_risk_scope',
    folderId: 'fold_indie_retro',
    offset: -1,
    time: '21:35',
    markdown: [
      '# 风险 2：功能蔓延导致无限延期',
      '',
      '独立开发最大陷阱是“再加一个功能就发布”，制定硬规则：',
      '',
      '- 每周五下午开 15 分钟「砍需求会」，只减不加',
      '- 新冒出的灵感一律丢进 `v1.1 候选需求池`，禁止打断主干分支',
      '- 锁定发布日：就算只完成 85% 边缘细节，只要核心闭环稳定就按时上线',
      '',
      '#产品实战 #风险 #管理',
    ].join('\n'),
  },
  {
    id: 'crd_indie_metrics',
    folderId: 'fold_indie_product',
    offset: 0,
    time: '09:15',
    markdown: [
      '# 核心北极星指标与隐私友好埋点',
      '',
      '- **北极星指标**：每周至少打开 4 天且整理过视图的活跃用户数（WAU-4d）',
      '- **辅助漏斗**：下载 → 建第 1 张卡 → 用过白板/导图 → 购买 Pro',
      '- **隐私原则**：默认零遥测；仅在用户主动勾选「发送匿名崩溃日志」时上报堆栈',
      '',
      '#产品实战 #数据 #产品',
    ].join('\n'),
  },
  {
    id: 'crd_indie_idea_widget',
    folderId: 'fold_indie_product',
    offset: 0,
    time: '10:05',
    markdown: [
      '# 灵感碎片：v1.1 要不要做桌面悬浮迷你番茄钟？',
      '',
      '有 4 位内测用户提到：写代码时希望右上角有一个 160×36px 的半透明小胶囊，显示当前卡片标题和倒计时。',
      '',
      '- 优点：强提醒当前在做什么，切窗口不走神',
      '- 顾虑：Windows / macOS 多屏置顶窗口兼容性要测',
      '- 暂定：先放自由卡 & 导图「v1.1 候选需求池」，首发后再投票决定',
      '',
      '#产品实战 #灵感 #v1.1',
    ].join('\n'),
  },
  {
    id: 'crd_indie_checklist',
    folderId: 'fold_indie_growth',
    offset: 0,
    time: '11:20',
    markdown: [
      '# 上线前 48 小时发布检查清单',
      '',
      '- [x] Windows NSIS 安装包代码签名 & 干净虚拟机安装实测',
      '- [x] macOS Universal DMG 公证（Notarization）通过',
      '- [x] 官网落地页首屏 30 秒高清演示视频压制 (< 4MB)',
      '- [ ] LemonSqueezy / 微信支付 License 激活回调压测',
      '- [ ] 准备 Product Hunt 首发评论 + 5 张高分场景截图',
      '- [ ] 检查隐私政策、退款说明与反馈邮箱自动回复',
      '',
      '#产品实战 #发布 #待办',
    ].join('\n'),
  },
];

// ---------------------------------------------------------------------------
// 白板分区（支持嵌套）与挂载配置
// ---------------------------------------------------------------------------

interface ScenarioSectionSeed {
  id: string;
  title: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
  color: SectionColor;
  parentItemId?: string | null;
  locked?: boolean;
}

const SCENARIO_SECTIONS: ScenarioSectionSeed[] = [
  // ① 用户洞察与需求验证（外层大区 + 2 个嵌套子分区）
  {
    id: 'sec_indie_discovery',
    title: '① 用户洞察与需求验证',
    posX: 24,
    posY: 24,
    width: 696,
    height: 516,
    color: 'indigo',
  },
  {
    id: 'sec_indie_evidence',
    title: '原始证据（访谈 & 竞品）',
    posX: 44,
    posY: 76,
    width: 656,
    height: 212,
    color: 'slate',
    parentItemId: 'sec_indie_discovery',
  },
  {
    id: 'sec_indie_insight',
    title: '核心痛点收敛',
    posX: 44,
    posY: 344,
    width: 656,
    height: 176,
    color: 'emerald',
    parentItemId: 'sec_indie_discovery',
  },

  // ② 产品方案与技术架构（外层大区 + 2 个嵌套子分区）
  {
    id: 'sec_indie_solution',
    title: '② 产品方案与技术架构',
    posX: 836,
    posY: 24,
    width: 1020,
    height: 516,
    color: 'amber',
  },
  {
    id: 'sec_indie_mvp_box',
    title: 'MVP 范围切分',
    posX: 856,
    posY: 76,
    width: 372,
    height: 444,
    color: 'slate',
    parentItemId: 'sec_indie_solution',
  },
  {
    id: 'sec_indie_tech_box',
    title: '架构与性能边界',
    posX: 1324,
    posY: 76,
    width: 512,
    height: 444,
    color: 'indigo',
    parentItemId: 'sec_indie_solution',
  },

  // ③ 冷启动与商业化飞轮
  {
    id: 'sec_indie_growth',
    title: '③ 冷启动与商业化飞轮',
    posX: 24,
    posY: 660,
    width: 1176,
    height: 500,
    color: 'emerald',
  },

  // ④ 风险红线（锁定分区演示）
  {
    id: 'sec_indie_risk',
    title: '④ 风险红线与底线清单（已锁定）',
    posX: 1280,
    posY: 660,
    width: 576,
    height: 276,
    color: 'rose',
    locked: true,
  },
];

interface ScenarioBoardCardSeed {
  cardId: string;
  sectionId?: string;
  posX: number;
  posY: number;
  width?: number;
  displayMode?: DisplayMode;
  locked?: boolean;
}

const SCENARIO_BOARD_CARDS: ScenarioBoardCardSeed[] = [
  // ① 用户洞察
  { cardId: 'crd_indie_interview', sectionId: 'sec_indie_evidence', posX: 60, posY: 124, width: 288, displayMode: 'compact' },
  { cardId: 'crd_indie_competitor', sectionId: 'sec_indie_evidence', posX: 388, posY: 124, width: 292, displayMode: 'compact' },
  { cardId: 'crd_indie_pain', sectionId: 'sec_indie_insight', posX: 84, posY: 392, width: 520, displayMode: 'compact' },

  // ② 产品方案与技术架构（演示 full 全文展开 + compact + folded 折叠三态！）
  { cardId: 'crd_indie_mvp', sectionId: 'sec_indie_mvp_box', posX: 872, posY: 124, width: 340, displayMode: 'full' },
  { cardId: 'crd_indie_arch', sectionId: 'sec_indie_tech_box', posX: 1340, posY: 124, width: 252, displayMode: 'compact' },
  { cardId: 'crd_indie_perf', sectionId: 'sec_indie_tech_box', posX: 1340, posY: 356, width: 252, displayMode: 'compact' },
  { cardId: 'crd_indie_metrics', sectionId: 'sec_indie_tech_box', posX: 1612, posY: 124, width: 204, displayMode: 'folded' },

  // ③ 冷启动与商业化飞轮（含全展开定价表 + 实时交互营收测算器 + 折叠复盘卡）
  { cardId: 'crd_indie_pricing', sectionId: 'sec_indie_growth', posX: 44, posY: 712, width: 340, displayMode: 'full' },
  { cardId: 'crd_indie_mrr_calc', sectionId: 'sec_indie_growth', posX: 476, posY: 712, width: 340, displayMode: 'compact' },
  { cardId: 'crd_indie_launch_channel', sectionId: 'sec_indie_growth', posX: 904, posY: 712, width: 276, displayMode: 'compact' },
  { cardId: 'crd_indie_onboarding', sectionId: 'sec_indie_growth', posX: 904, posY: 964, width: 276, displayMode: 'compact' },
  { cardId: 'crd_indie_retention', sectionId: 'sec_indie_growth', posX: 476, posY: 1044, width: 340, displayMode: 'folded' },

  // ④ 风险红线（含单卡锁定演示；左右与上方对应分区垂直对齐，连线不交叉）
  { cardId: 'crd_indie_risk_scope', sectionId: 'sec_indie_risk', posX: 1300, posY: 712, width: 256, displayMode: 'compact' },
  { cardId: 'crd_indie_risk_sync', sectionId: 'sec_indie_risk', posX: 1580, posY: 712, width: 256, displayMode: 'compact', locked: true },

  // 自由散落卡（可直接拖进任意分区测试磁吸归组）
  { cardId: 'crd_indie_checklist', posX: 1280, posY: 980, width: 268, displayMode: 'compact' },
  { cardId: 'crd_indie_idea_widget', posX: 1584, posY: 980, width: 272, displayMode: 'compact' },
];

interface ScenarioEdgeSeed {
  from: string;
  to: string;
  label: string;
  fromAnchor: BoardAnchor;
  toAnchor: BoardAnchor;
}

const SCENARIO_BOARD_EDGES: ScenarioEdgeSeed[] = [
  { from: 'crd_indie_interview', to: 'crd_indie_pain', label: '提炼痛点', fromAnchor: 'bottom', toAnchor: 'top' },
  { from: 'crd_indie_competitor', to: 'crd_indie_pain', label: '差异机会', fromAnchor: 'bottom', toAnchor: 'top' },
  { from: 'crd_indie_pain', to: 'crd_indie_mvp', label: '定义 MVP', fromAnchor: 'right', toAnchor: 'left' },
  { from: 'crd_indie_mvp', to: 'crd_indie_arch', label: '决定架构', fromAnchor: 'right', toAnchor: 'left' },
  { from: 'crd_indie_arch', to: 'crd_indie_perf', label: '性能约束', fromAnchor: 'bottom', toAnchor: 'top' },
  { from: 'crd_indie_pain', to: 'crd_indie_pricing', label: '价值锚定', fromAnchor: 'bottom', toAnchor: 'top' },
  { from: 'crd_indie_pricing', to: 'crd_indie_mrr_calc', label: '参数测算', fromAnchor: 'right', toAnchor: 'left' },
  { from: 'crd_indie_launch_channel', to: 'crd_indie_onboarding', label: '承接转化', fromAnchor: 'bottom', toAnchor: 'top' },
  { from: 'crd_indie_onboarding', to: 'crd_indie_retention', label: '留存检验', fromAnchor: 'left', toAnchor: 'right' },
  { from: 'crd_indie_risk_scope', to: 'crd_indie_mvp', label: '防蔓延', fromAnchor: 'top', toAnchor: 'bottom' },
  { from: 'crd_indie_risk_sync', to: 'crd_indie_perf', label: '安全红线', fromAnchor: 'top', toAnchor: 'bottom' },
  { from: 'crd_indie_checklist', to: 'crd_indie_onboarding', label: '上线闸门', fromAnchor: 'left', toAnchor: 'right' },
];

// ---------------------------------------------------------------------------
// 思维导图节点树（4 层深树 + XMind 节点样式/轻标/折叠 + 卡片附件复用）
// ---------------------------------------------------------------------------

interface ScenarioNodeSeed {
  id: string;
  parentId: string | null;
  title: string;
  isCollapsed?: boolean;
  color?: NodeColor;
  shape?: NodeShape;
  fontSize?: NodeFontSize;
  bold?: boolean;
  italic?: boolean;
  marker?: NodeMarker;
}

const SCENARIO_MINDMAP_NODES: ScenarioNodeSeed[] = [
  // 中心主题
  {
    id: 'mm_indie_root',
    parentId: null,
    title: 'FocusFlow 1.0 上线蓝图',
    fontSize: 'lg',
    bold: true,
    marker: 'star',
  },

  // 主干 1：需求验证与定位
  { id: 'mm_indie_b1', parentId: 'mm_indie_root', title: '一、需求验证与定位', bold: true, marker: 'check' },
  { id: 'mm_indie_b1_1', parentId: 'mm_indie_b1', title: '28 位目标用户深访', marker: 'check' },
  { id: 'mm_indie_b1_1a', parentId: 'mm_indie_b1_1', title: '工程师与独立开发者占 68%' },
  { id: 'mm_indie_b1_1b', parentId: 'mm_indie_b1_1', title: '核心诉求：断网可用 + 秒开' },
  { id: 'mm_indie_b1_2', parentId: 'mm_indie_b1', title: '竞品空白点拆解', marker: 'check' },
  { id: 'mm_indie_b1_2a', parentId: 'mm_indie_b1_2', title: 'Notion 太重、冷启动慢' },
  { id: 'mm_indie_b1_2b', parentId: 'mm_indie_b1_2', title: '纯番茄钟缺少知识沉淀' },
  { id: 'mm_indie_b1_3', parentId: 'mm_indie_b1', title: '核心价值主张：单人深度流', color: 'indigo', shape: 'pill', bold: true, marker: 'star' },

  // 主干 2：产品方案与 MVP
  { id: 'mm_indie_b2', parentId: 'mm_indie_root', title: '二、产品方案与 MVP', bold: true, marker: 'p1' },
  { id: 'mm_indie_b2_1', parentId: 'mm_indie_b2', title: 'v1.0 必做核心闭环', marker: 'p1' },
  { id: 'mm_indie_b2_1a', parentId: 'mm_indie_b2_1', title: '全局快捷键随手记', marker: 'check' },
  { id: 'mm_indie_b2_1b', parentId: 'mm_indie_b2_1', title: '专注计时绑定知识卡', marker: 'check' },
  { id: 'mm_indie_b2_1c', parentId: 'mm_indie_b2_1', title: '每日复盘时间轴与周报' },
  // 预折叠节点：演示 XMind `+3` 折叠计数胶囊，点击可一键展开
  { id: 'mm_indie_b2_2', parentId: 'mm_indie_b2', title: 'v1.1 候选需求池', isCollapsed: true, marker: 'question' },
  { id: 'mm_indie_b2_2a', parentId: 'mm_indie_b2_2', title: '桌面悬浮迷你番茄钟' },
  { id: 'mm_indie_b2_2b', parentId: 'mm_indie_b2_2', title: 'Raycast / Alfred 快速唤起' },
  { id: 'mm_indie_b2_2c', parentId: 'mm_indie_b2_2', title: '日历 ICS 双向订阅' },

  // 主干 3：本地优先技术架构
  { id: 'mm_indie_b3', parentId: 'mm_indie_root', title: '三、本地优先技术架构', bold: true, marker: 'p1' },
  { id: 'mm_indie_b3_1', parentId: 'mm_indie_b3', title: '存储与同步引擎' },
  { id: 'mm_indie_b3_1a', parentId: 'mm_indie_b3_1', title: 'Tauri 2 + Rust 原生文件层' },
  { id: 'mm_indie_b3_1b', parentId: 'mm_indie_b3_1', title: '透明 Markdown 双写镜像' },
  { id: 'mm_indie_b3_1c', parentId: 'mm_indie_b3_1', title: 'WebDAV 增量同步（坚果云/NAS）' },
  { id: 'mm_indie_b3_2', parentId: 'mm_indie_b3', title: '性能与数据安全红线', color: 'rose', marker: 'alert' },
  { id: 'mm_indie_b3_2a', parentId: 'mm_indie_b3_2', title: '冷启动 < 400ms、白板 60fps' },
  { id: 'mm_indie_b3_2b', parentId: 'mm_indie_b3_2', title: '原子写入 + 每小时轮转备份' },

  // 主干 4：冷启动与商业化
  { id: 'mm_indie_b4', parentId: 'mm_indie_root', title: '四、冷启动与商业化', bold: true, marker: 'p2' },
  { id: 'mm_indie_b4_1', parentId: 'mm_indie_b4', title: '定价策略与盈亏测算', color: 'emerald', marker: 'star' },
  { id: 'mm_indie_b4_1a', parentId: 'mm_indie_b4_1', title: '基础版永久免费' },
  { id: 'mm_indie_b4_1b', parentId: 'mm_indie_b4_1', title: 'Pro 买断 ¥128（早鸟 ¥88）' },
  { id: 'mm_indie_b4_2', parentId: 'mm_indie_b4', title: '首发渠道矩阵' },
  { id: 'mm_indie_b4_2a', parentId: 'mm_indie_b4_2', title: 'Product Hunt 冲榜' },
  { id: 'mm_indie_b4_2b', parentId: 'mm_indie_b4_2', title: '少数派 / 即刻 / V2EX 长文' },
  { id: 'mm_indie_b4_3', parentId: 'mm_indie_b4', title: '首 3 分钟激活路径（Aha）' },

  // 主干 5：发布闸门与复盘
  { id: 'mm_indie_b5', parentId: 'mm_indie_root', title: '五、发布闸门与复盘', bold: true, marker: 'p2' },
  { id: 'mm_indie_b5_1', parentId: 'mm_indie_b5', title: '上线前 48h 检查清单', marker: 'p1' },
  { id: 'mm_indie_b5_2', parentId: 'mm_indie_b5', title: '北极星指标与隐私埋点' },
  { id: 'mm_indie_b5_3', parentId: 'mm_indie_b5', title: '内测复盘与防蔓延机制', color: 'amber', marker: 'alert' },
];

/** 思维导图节点 → 挂载的卡片附件（复用白板同一批卡片，体验跨视图实时同步）。 */
const SCENARIO_MINDMAP_MOUNTS: Array<{ nodeId: string; cardId: string }> = [
  { nodeId: 'mm_indie_b1_1', cardId: 'crd_indie_interview' },
  { nodeId: 'mm_indie_b1_2', cardId: 'crd_indie_competitor' },
  { nodeId: 'mm_indie_b1_3', cardId: 'crd_indie_pain' },
  { nodeId: 'mm_indie_b2_1', cardId: 'crd_indie_mvp' },
  { nodeId: 'mm_indie_b2_2', cardId: 'crd_indie_idea_widget' },
  { nodeId: 'mm_indie_b3_1', cardId: 'crd_indie_arch' },
  { nodeId: 'mm_indie_b3_2', cardId: 'crd_indie_perf' },
  { nodeId: 'mm_indie_b3_2', cardId: 'crd_indie_risk_sync' },
  { nodeId: 'mm_indie_b4_1', cardId: 'crd_indie_pricing' },
  { nodeId: 'mm_indie_b4_1', cardId: 'crd_indie_mrr_calc' },
  { nodeId: 'mm_indie_b4_2', cardId: 'crd_indie_launch_channel' },
  { nodeId: 'mm_indie_b4_3', cardId: 'crd_indie_onboarding' },
  { nodeId: 'mm_indie_b5_1', cardId: 'crd_indie_checklist' },
  { nodeId: 'mm_indie_b5_2', cardId: 'crd_indie_metrics' },
  { nodeId: 'mm_indie_b5_3', cardId: 'crd_indie_retention' },
  { nodeId: 'mm_indie_b5_3', cardId: 'crd_indie_risk_scope' },
];

export interface ScenarioPack {
  library: Library;
  views: WorkspaceView[];
  viewItems: ViewItem[];
  cards: Card[];
}

export function buildScenarioPack(now: Date = new Date()): ScenarioPack {
  const createdAt = now.getTime();

  const library: Library = {
    id: SCENARIO_LIB_ID,
    title: '产品实战 · 0→1',
    icon: '🚀',
    sortOrder: orderAt(0),
    folders: [
      { id: 'fold_indie_research', title: '用户研究与竞品', sortOrder: orderAt(0), createdAt, updatedAt: createdAt },
      { id: 'fold_indie_product', title: '产品方案与架构', sortOrder: orderAt(1), createdAt, updatedAt: createdAt },
      { id: 'fold_indie_growth', title: '发布与商业化', sortOrder: orderAt(2), createdAt, updatedAt: createdAt },
      { id: 'fold_indie_retro', title: '风险与复盘', sortOrder: orderAt(3), createdAt, updatedAt: createdAt },
    ],
    createdAt,
  };

  // ---- 卡片 ----
  const cards: Card[] = SCENARIO_NOTES.map((seed): NoteCard => {
    const capturedDate = stamp(now, seed.offset, seed.time);
    const ts = parseTimestamp(capturedDate).getTime();
    const doc = makeDoc(seed.id, seed.markdown);
    return {
      id: seed.id,
      libraryId: SCENARIO_LIB_ID,
      folderId: seed.folderId,
      cardType: 'note',
      authorType: 'human',
      payload: richTextFromBlocks(doc.blocks),
      triageStatus: 'curated',
      capturedDate,
      createdAt: ts,
      updatedAt: ts,
    };
  });

  // 交互卡：首年营收与盈亏平衡测算器（formula_calculator）
  const calcCaptured = stamp(now, -2, '11:15');
  const calcTs = parseTimestamp(calcCaptured).getTime();
  const calcCard: InteractiveCard = {
    id: 'crd_indie_mrr_calc',
    libraryId: SCENARIO_LIB_ID,
    folderId: 'fold_indie_growth',
    cardType: 'interactive',
    authorType: 'ai_synthesized',
    aiMeta: {
      prompt: '根据定价策略与冷启动流量预期，生成首年营收与盈亏平衡交互测算器',
      sourceCardIds: ['crd_indie_pricing', 'crd_indie_launch_channel'],
      model: 'local-craftsman',
    } satisfies AiMeta,
    payload: {
      title: '首年营收与盈亏平衡测算器',
      widgetType: 'formula_calculator',
      prompt: '根据定价策略与冷启动流量预期，生成首年营收与盈亏平衡交互测算器',
      state: {
        monthlyUsers: 1800,
        convPct: 4.5,
        arpu: 98,
        fixedCost: 3500,
      },
      customConfig: {
        generator: 'local-craftsman',
        formula: {
          inputs: [
            { key: 'monthlyUsers', label: '月新增试用', min: 200, max: 10000, step: 100, defaultValue: 1800, unit: '人' },
            { key: 'convPct', label: '付费转化率', min: 1, max: 15, step: 0.5, defaultValue: 4.5, unit: '%' },
            { key: 'arpu', label: '平均客单价', min: 48, max: 298, step: 10, defaultValue: 98, unit: '元' },
            { key: 'fixedCost', label: '月固定成本', min: 500, max: 20000, step: 500, defaultValue: 3500, unit: '元' },
          ],
          outputs: [
            { label: '月付费人数', formula: 'round(monthlyUsers * convPct / 100)', unit: '人', decimals: 0 },
            { label: '月总营收', formula: 'monthlyUsers * convPct / 100 * arpu', unit: '元', decimals: 0, highlight: true },
            { label: '月净利润', formula: 'monthlyUsers * convPct / 100 * arpu - fixedCost', unit: '元', decimals: 0, highlight: true },
            { label: '年化营收估算', formula: 'monthlyUsers * convPct / 100 * arpu * 12 / 10000', unit: '万元', decimals: 2 },
          ],
        },
      },
    },
    triageStatus: 'curated',
    capturedDate: calcCaptured,
    createdAt: calcTs,
    updatedAt: calcTs,
  };
  cards.push(calcCard);

  // ---- 白板视图项：分区 + 卡片 + 语义连线 ----
  const viewItems: ViewItem[] = [];
  let boardOrder = 0;

  for (const sec of SCENARIO_SECTIONS) {
    const item: ViewSectionItem = {
      id: sec.id,
      viewId: SCENARIO_BOARD_VIEW_ID,
      itemKind: 'section',
      title: sec.title,
      posX: sec.posX,
      posY: sec.posY,
      width: sec.width,
      height: sec.height,
      color: sec.color,
      parentItemId: sec.parentItemId ?? null,
      ...(sec.locked ? { locked: true } : {}),
      sortOrder: orderAt(boardOrder++),
      createdAt,
      updatedAt: createdAt,
    };
    viewItems.push(item);
  }

  const boardItemIdByCard = new Map<string, string>();
  for (const entry of SCENARIO_BOARD_CARDS) {
    const itemId = `vi_indie_board_${entry.cardId}`;
    boardItemIdByCard.set(entry.cardId, itemId);
    const item: ViewCardItem = {
      id: itemId,
      viewId: SCENARIO_BOARD_VIEW_ID,
      itemKind: 'card',
      cardId: entry.cardId,
      posX: entry.posX,
      posY: entry.posY,
      ...(entry.sectionId ? { parentItemId: entry.sectionId } : {}),
      ...(entry.width !== undefined ? { width: entry.width } : {}),
      ...(entry.displayMode ? { displayMode: entry.displayMode } : {}),
      ...(entry.locked ? { locked: true } : {}),
      sortOrder: orderAt(boardOrder++),
      createdAt,
      updatedAt: createdAt,
    };
    viewItems.push(item);
  }

  const boardEdges: BoardEdge[] = [];
  SCENARIO_BOARD_EDGES.forEach((edge, idx) => {
    const fromItemId = boardItemIdByCard.get(edge.from);
    const toItemId = boardItemIdByCard.get(edge.to);
    if (!fromItemId || !toItemId || fromItemId === toItemId) return;
    boardEdges.push({
      id: `edg_indie_board_${idx + 1}`,
      fromItemId,
      toItemId,
      fromAnchor: edge.fromAnchor,
      toAnchor: edge.toAnchor,
      label: edge.label,
    });
  });

  // ---- 思维导图视图项：33 节点 + 16 挂载卡片 ----
  const nodeSiblingIndex = new Map<string, number>();
  for (const seed of SCENARIO_MINDMAP_NODES) {
    const groupKey = seed.parentId ?? '__root__';
    const index = nodeSiblingIndex.get(groupKey) ?? 0;
    nodeSiblingIndex.set(groupKey, index + 1);
    const node: ViewNodeItem = {
      id: seed.id,
      viewId: SCENARIO_MINDMAP_VIEW_ID,
      itemKind: 'node',
      parentItemId: seed.parentId,
      title: seed.title,
      isCollapsed: seed.isCollapsed ?? false,
      ...(seed.color ? { color: seed.color } : {}),
      ...(seed.shape ? { shape: seed.shape } : {}),
      ...(seed.fontSize ? { fontSize: seed.fontSize } : {}),
      ...(seed.bold ? { bold: true } : {}),
      ...(seed.italic ? { italic: true } : {}),
      ...(seed.marker ? { marker: seed.marker } : {}),
      sortOrder: orderAt(index),
      createdAt,
      updatedAt: createdAt,
    };
    viewItems.push(node);
  }

  const mindmapCardIndex = new Map<string, number>();
  for (const mount of SCENARIO_MINDMAP_MOUNTS) {
    const index = mindmapCardIndex.get(mount.nodeId) ?? 0;
    mindmapCardIndex.set(mount.nodeId, index + 1);
    const item: ViewCardItem = {
      id: `vi_indie_mm_${mount.cardId}`,
      viewId: SCENARIO_MINDMAP_VIEW_ID,
      itemKind: 'card',
      cardId: mount.cardId,
      parentItemId: mount.nodeId,
      sortOrder: orderAt(index),
      createdAt,
      updatedAt: createdAt,
    };
    viewItems.push(item);
  }

  const views: WorkspaceView[] = [
    {
      id: SCENARIO_BOARD_VIEW_ID,
      libraryId: SCENARIO_LIB_ID,
      title: '产品 0→1 战略全景',
      viewType: 'board',
      sortOrder: orderAt(0),
      config: {
        edges: boardEdges,
      },
      createdAt,
      updatedAt: createdAt,
    },
    {
      id: SCENARIO_MINDMAP_VIEW_ID,
      libraryId: SCENARIO_LIB_ID,
      title: 'FocusFlow 1.0 全链路蓝图',
      viewType: 'mindmap',
      sortOrder: orderAt(1),
      config: {
        mindmapLayout: 'mindmap',
        mindmapCardScale: 1,
        mindmapStyle: {
          theme: 'crystal',
          lineStyle: 'tapered',
          lineWidth: 'normal',
          bgPattern: 'dots',
          bgColor: 'theme',
          density: 'standard',
          nodeShape: 'theme',
          fontSize: 'md',
          fontFamily: 'sans',
          rainbowBranches: true,
          freeBranchLayout: false,
          autoNumbering: false,
        },
      },
      createdAt,
      updatedAt: createdAt,
    },
  ];

  return { library, views, viewItems, cards };
}

/**
 * 将真实场景示例包无损、幂等地合并进现有数据库（不覆盖已有主库、视图或卡片）。
 * 若主库已存在且未传 `refreshBoardLayout`，则原样返回。
 */
export function mergeScenarioPackIntoDb(
  db: CrystalDb,
  now: Date = new Date(),
  options?: { refreshBoardLayout?: boolean },
): CrystalDb {
  const hasLib = db.libraries.some((lib) => lib.id === SCENARIO_LIB_ID);
  if (hasLib && !options?.refreshBoardLayout) {
    return db;
  }
  const pack = buildScenarioPack(now);
  if (hasLib && options?.refreshBoardLayout) {
    const freshBoardView = pack.views.find((v) => v.id === SCENARIO_BOARD_VIEW_ID);
    const hasBoard = db.views.some((v) => v.id === SCENARIO_BOARD_VIEW_ID);
    if (!freshBoardView || !hasBoard) return db;
    const freshBoardItems = pack.viewItems.filter((i) => i.viewId === SCENARIO_BOARD_VIEW_ID);
    const existingCardIds = new Set(db.cards.map((c) => c.id));
    const missingCards = pack.cards.filter((c) => !existingCardIds.has(c.id));
    return {
      ...db,
      views: db.views.map((v) => (v.id === SCENARIO_BOARD_VIEW_ID ? { ...freshBoardView, sortOrder: v.sortOrder } : v)),
      viewItems: [
        ...db.viewItems.filter((i) => i.viewId !== SCENARIO_BOARD_VIEW_ID),
        ...freshBoardItems,
      ],
      cards: [...missingCards, ...db.cards],
    };
  }
  const existingLibIds = new Set(db.libraries.map((lib) => lib.id));
  const existingViewIds = new Set(db.views.map((view) => view.id));
  const existingItemIds = new Set(db.viewItems.map((item) => item.id));
  const existingCardIds = new Set(db.cards.map((card) => card.id));

  const lastLibOrder = db.libraries.reduce<string | undefined>(
    (max, lib) => (!max || lib.sortOrder > max ? lib.sortOrder : max),
    undefined,
  );
  const nextLibrary: Library = {
    ...pack.library,
    sortOrder: orderBetween(lastLibOrder ?? null, null),
  };

  const addedLibraries = existingLibIds.has(nextLibrary.id) ? [] : [nextLibrary];
  const addedViews = pack.views.filter((view) => !existingViewIds.has(view.id));
  const addedItems = pack.viewItems.filter((item) => !existingItemIds.has(item.id));
  const addedCards = pack.cards.filter((card) => !existingCardIds.has(card.id));

  return {
    ...db,
    libraries: [...db.libraries, ...addedLibraries],
    views: [...db.views, ...addedViews],
    viewItems: [...db.viewItems, ...addedItems],
    cards: [...addedCards, ...db.cards],
  };
}
