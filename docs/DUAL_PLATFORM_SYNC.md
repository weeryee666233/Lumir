# 双端同步开发规范（Desktop ↔ Mobile Sync Guide）

> 本文档定义了 Lumir Monorepo 中 **桌面端（`@lumir/desktop`）** 与 **移动端（`@lumir/mobile`）** 保持长期功能对齐、数据互通与代码同步的标准工程流程。

---

## 1. 分层策略：什么共享，什么端侧适配

| 层级 | 所在目录 | 维护原则 |
| --- | --- | --- |
| **共享纯领域内核** | `packages/core/src/{domain,ai,data,lib,i18n}` | **单一真相源（Single Source of Truth）**。`domain/{model,ops,richdoc,migrate}` 与 `ai/companion` 均按业务子域无环切片；禁止反向导入 `extensions/` 或 React/原生依赖。 |
| **共享存储与同步基础设施** | `packages/storage` (`@lumir/storage`) 与 `packages/sync` (`@lumir/sync`) | 六大存储端口、`PersistenceService`、`KeyValueStore`/`LocalStateStore`、统一同步协议/预设、`SyncCoordinator` 与纯 TS WebDAV/S3 引擎；双端不再散写 `localStorage` 或复制同步配置。 |
| **共享无框架应用内核** | `packages/app-core` (`@lumir/app-core`) | 基于 `zustand/vanilla` 的 `LumirKernel` 与 120+ 领域命令切片（白板/导图/看板/卡片/标签/主题），供 Desktop、Mobile 与 MCP 共用。 |
| **共享 UI / 编辑器 / 视图层** | `packages/ui`、`packages/editor`、`packages/views` | 双端共享基础组件、图标超集、墨迹画布、BlockNote 扩展与粘贴/外同步钩子、`MindMapStylePanel` / `BoardInkLayer` / `BoardMinimap` / DOCX 构建器。双端 CSS 已通过 Tailwind v4 `@source` 自动扫描。 |
| **共享扩展领域层** | `packages/core/src/extensions/*` | 所有可选扩展的纯领域计算（知识地图、待办、日历、FSRS/闪卡、笔记模板、AI 园丁、领域文献探索、自定义卡片模板）。可整目录删除而不影响核心编译。 |
| **双端适配 UI 与薄壳 Store** | `apps/desktop/src/` 与 `apps/mobile/src/` | **同能力、异交互**：只保留端侧外壳交互状态、扩展宿主（`extension-host/`）与薄原生适配器（`tauriVault`/`tauriSync`/`tauriHttp` vs `capacitorHttp`）。 |
| **原生桥接层** | `apps/desktop/src-tauri/` 与 `apps/mobile/android/` | 按各自原生运行环境实现（Tauri Rust vs Capacitor Android Java），但跨端协议（WebDAV / S3 / `.lumir` 归档）必须严格字节级兼容。 |

---

## 2. 双端功能对齐矩阵（Parity Matrix）

| 能力域 | `@lumir/core` | Desktop (`apps/desktop`) | Mobile (`apps/mobile`) | 说明 |
| --- | :---: | :---: | :---: | --- |
| Schema v5 数据模型 / 不变量 / 迁移 | ✅ | ✅ | ✅ | 完全共享 `packages/core/src/domain/` |
| 实体级三方自动合并 (`syncMerge`) | ✅ | ✅ | ✅ | 共享 `PORTABLE_PREF_KEYS` 与冲突副本机制 |
| 富文本编辑器（BlockNote + 数学 + 双链 + 行内 `#标签`） | 部分 | ✅ | ✅ | 编辑器核心 schema/blocks 同步演进 |
| 自由白板（嵌套分区 / 连线 / 墨迹 / 语义缩放） | ✅ | ✅ | ✅ | 桌面额外支持一键自动整理 (`boardAutoOrganize`)，可按需接入移动端 |
| 思维导图（彩虹分支 / 样式 / 叶片 / 演说模式） | ✅ | ✅ | ✅ | 双端对齐 |
| 多列看板（待办列 / 完成态 / 拖拽排序） | ✅ | ✅ | ✅ | 桌面拖拽 + 移动长按抬升拖拽 |
| PDF 阅读 / 墨迹批注 / 文本检索 / 区域摘录 | ✅ | ✅ | ✅ | 双端对齐 |
| 拼装成文（AssembleView）与 `.docx` / MD / HTML 导出 | ✅ | ✅ | ✅ | 格式化内核共享 `shareFormat.ts`，文件出口分端适配 |
| 知识地图（含关系拓扑） | ✅ | ✅ | ✅ | 原知识图谱已合并为知识地图 `topology` 模式，默认关闭、按需开启 |
| 日历视图 / 任务中心 / FSRS 间隔复习 / 数据库表格 | ✅ | ✅ | ✅ | 核心计算隔离在 `packages/core/src/extensions/{calendar,tasks,flashcards}`；UI 收敛在双端 `src/extensions/*`，默认全部关闭、按需开启，删除扩展源码不影响主应用编译与运行 |
| 标签筛选与管理（重命名/合并/删除） | ✅ | ✅ | ✅ | 统一合并至双端 `SearchPalette`（`# 标签` → `管理标签`） |
| Lumir AI（伴随对话 / 向量检索 / AI 园丁 / 闪卡生成 / 内联 AI） | ✅ | ✅ | ✅ | AI 引擎 100% 共享 `packages/core/src/ai/` |
| 网页剪藏 & 模板库 & 自定义交互卡工坊 | 部分 | ✅ | ✅ | 桌面走 Rust 抓源 + CORS 回落，移动走原生/代理抓源 |
| 领域文献探索地图（`research_atlas`） | ✅ | ✅ | ✅ | 默认关闭；OpenAlex/arXiv/网页聚合 + Connected Papers 临时预览地图 + 按需入库；桌面走 Rust SSRF 安全抓取，移动走 Android `WebFetchPlugin` |
| WebDAV / S3 增量同步 & `.lumir` 归档 | ✅ | ✅ | ✅ | Rust (`webdav.rs`/`s3.rs`) ↔ Android (`WebDavPlugin`/`mobileS3.ts`) 协议互通 |
| 本地透明文件夹 Vault + Markdown 镜像 | 部分 | ✅（专属） | — | 桌面本地文件系统专属能力 |
| 内置 Streamable HTTP MCP Server | — | ✅（专属） | — | 桌面外部 AI Agent 操控专属能力 |
| Android 原生系统栏 / 边缘返回 / 系统分享面板 | — | — | ✅（专属） | 移动端 Capacitor 原生能力 |

---

## 3. 每次开发新功能 / 修 Bug 的标准同步流程（SOP）

### Step 1：先下沉到 `packages/core`
- 凡涉及数据结构（`types.ts`）、写操作（`ops.ts`）、读选择器（`selectors.ts`）、不变量（`invariants.ts`）、迁移（`migrate.ts`）、同步合并（`syncMerge.ts`）、AI 逻辑、格式化与纯算法，**必须直接写在 `packages/core/src/`**。
- 如果新增了 `Prefs` 字段，必须同步更新 `packages/core/src/domain/syncMerge.ts` 的 `PORTABLE_PREF_KEYS` 或 `LOCAL_ONLY_PREF_KEYS`，以及 `migrate.ts` 的规范化逻辑。

### Step 2：双端同步接入 UI 与 Store
- 在 `apps/desktop/src/` 中接入桌面端 Store Action、UI 入口、快捷键与（如适用）MCP 工具（`apps/desktop/src/mcp/`）。
- 在 `apps/mobile/src/` 中同步接入移动端 Store Action 与触控友好的 UI 入口（Sheet / Tab / 手势），确保不出现“桌面有新字段、移动读不到或丢入口”的割裂。

### Step 3：同步补齐测试与文档
- 在 `apps/desktop/tests/` 与 `apps/mobile/tests/` 中补充对应单测（跨端同步协议变动必须覆盖 `cross-platform-sync.test.ts` 与 `mobile-s3-sync.test.ts`）。
- 如有新能力或架构调整，更新本表与 `CHANGELOG.md`。

### Step 4：全仓门禁验收（提交前必跑）
```bash
pnpm check          # 校验 @lumir/core + @lumir/desktop + @lumir/mobile 类型
pnpm test           # 运行双端全部 Vitest 单测
pnpm build          # 验证双端 Vite 生产构建
pnpm test:rust      # 若修改了 apps/desktop/src-tauri/
pnpm android:sync   # 若修改了 apps/mobile/ 前端或 Capacitor 插件配置
```


## 4. 同步与恢复保护

- 双端按同步开始时的快照识别请求期间的编辑。桌面端若发现落盘内容在下载期间变化，会保留本地修改并要求重试。移动端把新编辑合并到下载结果，留给下次上传。
- 同步清单损坏，或缺少清单且已有 `db.json` 或 `db.json.gz` 时，停止写入。请从同一份备份恢复主库与清单，避免将旧库直接覆盖到远端。
- 两端在本机同步状态中记录每页墨迹摘要。擦空的页保留 `[]`，未下载的页没有本地记录。遇到同页冲突时，先分别导出完整备份，再选择保留本机或云端的冲突页。批注选择不强制覆盖卡片。旧客户端可能仍会按主库方向覆盖墨迹，建议两端一起升级。
- 归档和 JSON 恢复均先检查版本、卡片和库结构，再进行迁移。可在仓库根目录执行 `pnpm build:mobile && node apps/mobile/scripts/verify-sync.cjs` 验证慢速拉取与无效归档。脚本在临时 Chrome 上下文中使用模拟 WebDAV，支持用 `CHROME_PATH` 指定浏览器路径。

## 5. 功能开关与精简界面规范

桌面端在「设置 → 功能扩展」统一管理，手机端在「我的 → 设置 → 功能开关」统一管理。所有开关沿用 `prefs`（含 `prefs.modules`、`enableDatabaseViews` 等），均已纳入 `PORTABLE_PREF_KEYS` 参与跨端三方同步。关闭任意开关仅隐藏 UI 入口，永不删除用户已有卡片、视图或模板。

- **默认保持开启**：顶栏单颗静默 `✨ AI` 按钮（`toolbar_ai`）；
- **默认关闭（按需开启）**：知识地图（已合并原知识图谱为 `topology` 布局）、表格与看板属性视图（`enableDatabaseViews`）、全局待办、日历视图、FSRS 间隔复习、每日复盘热力图、自定义卡片工坊、网页剪藏、笔记模板、AI 知识园丁，以及 4 类交互卡片组件（抽认卡、公式计算器、评估矩阵、显存测算）；
- **入口收敛**：标签浏览与管理合并进双端全局搜索（`SearchPalette`）；移动主库与文件夹合并进统一 `MoveLibrarySheet`；桌面侧栏底部「工具」抽屉与手机「我的 → 扩展工具」分组在无任何已开启扩展时自动隐藏。

| 开关 | 关闭后的影响 |
| --- | --- |
| 网页剪藏 | 隐藏新建菜单、搜索与（移动端）页面菜单中的剪藏入口 |
| 笔记模板 | 隐藏模板库、新建、插入、另存为模板和管理入口。已保存的模板及日记默认模板继续保留 |
| AI 知识园丁 | 隐藏体检入口与命令，保留普通 AI 对话 |
| 顶栏 AI 按钮 | 仅隐藏顶栏按钮，其他上下文 AI 入口和快捷键仍可用 |
| 表格与看板属性视图 | 隐藏主库笔记页 / 卡片流顶部的列表 / 表格 / 看板切换器，自动回落为纯净卡片流 |

在根目录运行 `pnpm build`，再运行 `node apps/mobile/scripts/verify-workspace.cjs`。脚本用独立 Chrome 上下文验证双端速记、工具的组合开关、重载、菜单和命令搜索，以及重新开启后的弹窗。可用 `CHROME_PATH` 指定浏览器。

界面示例可查看[桌面起始页](desktop/images/home.png)、[桌面快捷工具](desktop/images/quick-tools.png)、[移动端卡片列表](mobile/screenshots/notes-list.png)和[移动端快捷工具](mobile/screenshots/quick-tools.png)。
