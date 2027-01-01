# Lumir 工程测试标准与全链路质量保障规范（Testing Standard & QA Handbook）

> **文档编号**：`LUMIR-QA-STD-001`  
> **适用范围**：Lumir Monorepo 全仓（`@lumir/core`、`@lumir/storage`、`@lumir/sync`、`@lumir/app-core`、`@lumir/ui`、`@lumir/editor`、`@lumir/views`、`@lumir/desktop` + Tauri Rust / MCP、`@lumir/mobile` + Capacitor Android）  
> **面向角色**：研发工程师、QA/测试工程师、产品验收人员、AI 协同开发代理（Agents）

---

## 1. 设计理念与行业参考标准

本规范综合吸收了一线科技公司的工程测试体系，并结合 Lumir **“Local-First + 多端共享内核 + 原生壳 + 离线优先同步”** 的架构特征进行裁剪落地：

| 参考体系 | 核心原则 | 在 Lumir 中的落地方式 |
| --- | --- | --- |
| **Google Test Sizes & SMURF**<br>（*Software Engineering at Google*） | 按**资源边界与确定性**划分 Small / Medium / Large，而非仅凭口头术语；以 **SMURF**（Speed、Maintainability、Utilization、Reliability、Fidelity）平衡测试组合，严防倒金字塔与 Flaky Tests。 | Vitest 纯 Node 环境承担海量 Small/Medium 确定性校验（秒级跑完近千用例）；Rust 单测覆盖原生安全与协议；Playwright 聚焦高价值 CUJ（关键用户路径）。 |
| **Kent C. Dodds Testing Trophy** | 强调**静态类型检查作为最底层防线**，在前端/状态层减少无意义的过度 Mock，优先验证真实模块集成与用户可见行为。 | 严格 TypeScript 5.9 (`pnpm check`) 覆盖全部 9 个工作区包；使用 `MemoryRepository` / `MemoryAssetStore` / 内存 WebDAV 传输层做高保真集成测试而非脆弱的内部实现 Mock。 |
| **Microsoft / Meta / Atlassian 质量门禁与分层验收** | 明确研发自测（Unit/Integration）、自动化 E2E、探索性测试（SBET）、用户验收（UAT）的权责边界与 P0–P3 缺陷阻断红线。 | 建立 PR 提交门禁、变更影响矩阵、发版前双端真机与实操清单（Checklist）及缺陷 SLA 分级。 |
| **阿里巴巴 / Google 混沌与对抗工程** | 仅测正常路径（Happy Path）无法发现状态机损坏、竞态与注入漏洞，需引入 Property-Based Fuzzing、对抗安全测试与规模压测。 | 内置 2,000+ 步随机混沌操作测试（`chaos-fuzz`）、安全对抗套件（`security-adversarial`）、万卡规模基准测试（`benchmark-upgrades`）与并发同步回归测试。 |

---

## 2. 测试分层与全景分类体系（L0 – L5）

Lumir 将全部测试划分为 **6 个标准层级（L0–L5）**，与 Google Test Sizes（Small / Medium / Large）及传统测试分类的对应关系如下：

```mermaid
flowchart BT
    L0["L0 静态分析与契约检查<br/>tsc --noEmit (9 packages) · Rust cargo check"]
    L1["L1 单元测试 (Small)<br/>纯函数 · 领域算法 · 加密/路径净化 · 无 IO/网络"]
    L2["L2 模块与集成测试 (Medium)<br/>多模块协作 · 状态内核 · 存储/同步协议 · MCP 分发"]
    L3["L3 专项非功能测试 (Medium)<br/>混沌模糊 Fuzz · 安全对抗 · 性能基准 · 同步故障注入"]
    L4["L4 端到端自动化与视觉验收 (Large)<br/>Playwright 无头浏览器 · 生产构建 dist · 触控/快捷键 · 截图回归"]
    L5["L5 人工实操 · 探索性 · 真机与 UAT (Manual / Real-Device)<br/>冒烟检查 · SBET 探索 · Tauri/Android 真机 · 双端云同步闭环"]

    L0 --> L1 --> L2 --> L3 --> L4 --> L5
```

### 2.1 各层级标准定义与资源约束

| 层级 | 标准名称 | Google 尺寸 | 典型目标 | 允许的资源/依赖 | 运行耗时目标 | 推荐占比 | 责任方 | 执行时机 |
| --- | --- | :---: | --- | --- | :---: | :---: | --- | --- |
| **L0** | **静态分析与类型契约**<br>Static Analysis | — | 语法、严格类型、跨包依赖 DAG、Rust 编译检查 | 仅源码与编译器 | < 15s | 底座（100% 覆盖） | 全员 / CI | 每次保存 / 每次提交 |
| **L1** | **单元测试**<br>Unit Test | **Small** | 单个纯函数、状态迁移算子、选择器、布局算法、公式求值、SigV4 签名、路径过滤 | 内存纯计算；**禁止**网络、磁盘、DOM、真实时钟 | 单用例 < 10ms<br>全套 < 5s | ~55% | 研发工程师 | 本地开发 / 每次 PR |
| **L2** | **模块与集成测试**<br>Module & Integration | **Medium** | `PersistenceService` 落盘、`SyncCoordinator` 三方合并、Desktop↔Mobile WebDAV/S3 互通、`.lumir` ZIP 归档、Zustand 内核、MCP 工具编排、Vault 镜像增量同步 | 内存 Fake / 临时目录 (`tempdir`) / Mock HTTP Transport；**禁止**访问外网 | 全套 < 15s | ~25% | 研发 / SDET | 每次 PR / 合并主干 |
| **L3** | **专项非功能测试**<br>Chaos / Security / Perf | **Medium** | 2,000+ 步随机操作状态不变量、XSS/SSRF/ZIP 炸弹/原型污染、10,000 卡片检索与布局性能、并发编辑/断网同步回归 | 确定性伪随机种子 (PRNG)、内存存储、本地构造恶意载荷 | 全套 < 20s | ~10% | 研发 / 安全 / QA | 每次 PR / 发版必跑 |
| **L4** | **端到端与视觉回归**<br>E2E & Visual UI Test | **Large** | 生产构建 (`dist`) 在真实浏览器引擎中的完整用户路径（CUJ）、IndexedDB 持久化、模拟 WebDAV 慢速拉取、键盘快捷键、CDP 触摸手势、弹窗层级 (`z-index`)、截图比对 | 独立临时浏览器 Context + 本地静态路由/本地端口；**屏蔽**外网请求 | 单脚本 15s–90s | ~7% | SDET / 研发 / QA | 关键交互改动 / 发版前 |
| **L5** | **人工实操与真机验收**<br>Manual / Exploratory / UAT | **Manual** | 冒烟快检、IME 中文输入法、剪贴板富文本粘贴、手感与动效、Tauri 本地 Vault 与 MCP 真机联调、Android 真机安全区/分享面板/系统返回键、真实云盘双端同步 | 真实 Windows/macOS 桌面环境、Android 真机、真实 WebDAV/S3 实例 | 冒烟 5–10min<br>发版回归 30–60min | ~3% | QA / 产品 / 研发 | 发版前 / 重大重构 / 新特性验收 |

> **核心原则（反模式警示）**：
> - **禁止“冰淇淋筒（Ice Cream Cone）”反模式**：不要用缓慢脆弱的 UI E2E 测试去替代可以在 `@lumir/core` 中毫秒级验证的领域逻辑测试。
> - **禁止“沙漏（Hourglass）”反模式**：除底层函数单测与顶层 E2E 外，必须保持厚实的 L2 集成测试层（存储解耦、协议互通、内核命令切片、MCP 调度），这是拦截架构边界 Bug 性价比最高的一层。

---

## 3. Lumir 现有测试资产全景盘点

### 3.1 前端与共享内核测试（Vitest，Node 环境）

当前仓库在 `apps/desktop/tests/`（**42 个套件**）和 `apps/mobile/tests/`（**41 个套件**）中维护着基于 Vitest 3.2 的自动化测试，其中 **38 个核心/领域套件在双端共享运行**，**7 个为平台专属套件**。

#### A. L1 单元测试（核心算法与纯领域算子）

| 测试文件 | 所属模块 | 核心覆盖范围 | 桌面端 | 移动端 |
| --- | --- | --- | :---: | :---: |
| `ops.test.ts` | `@lumir/core/domain/ops` | 卡片/库/文件夹/视图/白板分区/连线/导图分支/看板列/绑定等全部写操作 | ✅ | ✅ |
| `selectors.test.ts` | `@lumir/core/domain/selectors` | 归属筛选、时间流、热力图、搜索、反链、看板列分组、行内 `#标签` 派生 | ✅ | ✅ |
| `invariants.test.ts` | `@lumir/core/domain/invariants` | Schema v5 全量不变量校验（主库归属、导图单根、分区尺寸、连线防自环、待办列约束） | ✅ | ✅ |
| `migrate.test.ts` | `@lumir/core/domain/migrate` | v1–v4 → v5 历史数据无损迁移、脏数据宽松修复、未来时间校正 | ✅ | ✅ |
| `order.test.ts` | `@lumir/core/domain/order` | Base62 分数索引生成、中点插入与顺序稳定性 | ✅ | ✅ |
| `layout.test.ts` | `@lumir/core/domain/layout` | 思维导图 Tidy Tree 自动布局、叶片区域缩放 (`cardScale`) 与包围盒计算 | ✅ | ✅ |
| `richdoc.test.ts` | `@lumir/core/domain/richdoc` | RichDoc ↔ Markdown 双向解析序列化、表格块读写、空文档判定、标签重命名 | ✅ | ✅ |
| `math-rendering.test.ts` | `@lumir/core/lib/math` | 行内/块级 LaTeX 公式识别、KaTeX 渲染容错与安全转义 | ✅ | ✅ |
| `image.test.ts` | `@lumir/core/lib/image` | 图片尺寸规范化、HEIC 懒转换队列、非法图像错误提示 | ✅ | ✅ |
| `themes.test.ts` | `@lumir/core/domain` | 多套主题色板与字体模式规范校验 | ✅ | ✅ |
| `i18n-layout.test.ts` | `@lumir/core/i18n` | 中英双语字典完整性、文案插值与布局文本边界 | ✅ | ✅ |
| `seed.test.ts` / `seed-scenario.test.ts` | `@lumir/core/data/seed*` | 新手教程/进阶演示种子库合法性、`checkInvariants === []` | ✅ | ✅ |

#### B. L2 模块与集成测试（跨模块协作、功能子域与端侧协议）

| 测试文件 | 所属模块 | 核心覆盖范围 | 桌面端 | 移动端 |
| --- | --- | --- | :---: | :---: |
| `app-core-kernel.test.ts` | `@lumir/app-core` | Zustand Vanilla 内核提交、Undo/Redo（保留 Prefs）、细粒度订阅、120+ 领域命令与 DOCX 导出 | ✅ | ✅ |
| `storage-sync-decoupling.test.ts` | `@lumir/storage` + `@lumir/sync` | `PersistenceService` 水合/防抖/Flush、损坏回落、KV 存储、`SyncCoordinator` 协议解耦 | ✅ | — |
| `sync-merge.test.ts` | `@lumir/core/domain/syncMerge` | 实体级三方自动合并、`PORTABLE_PREF_KEYS` vs `LOCAL_ONLY_PREF_KEYS`、冲突副本生成 | ✅ | ✅ |
| `cross-platform-sync.test.ts` | `@lumir/sync` + `mobileWebdav` | Desktop ↔ Mobile WebDAV 清单校验、Gzip 压缩、侧车增量计划、SyncBase 读写 | — | ✅ |
| `mobile-s3-sync.test.ts` | `mobileS3` + `@lumir/sync` | 移动端 Web Crypto AWS SigV4 签名、路径/虚拟主机风格、S3 对象同步闭环 | — | ✅ |
| `lumir-archive.test.ts` | `@lumir/core/lib/lumirArchive` | `.lumir` ZIP 归档打包/解包、API Key 脱敏、附件/墨迹/PDF 索引无损往返 | ✅ | ✅ |
| `vault-mirror.test.ts` | `@lumir/core/data/markdownMirror` | YAML Frontmatter Markdown 镜像生成、目录路径映射与增量 Diff | ✅ | ✅ |
| `mcp.test.ts` | `apps/desktop/src/mcp/` | 内置 MCP Server 工具注册表、JSON-RPC 分发、UI 操控桥接、历史撤销栈联动 | ✅ | — |
| `ai.test.ts` / `writing-ai-upgrades.test.ts` | `@lumir/core/ai` | 伴随对话编排、作用域隔离、本地规则引擎、Proposal 应用、内联写作 AI | ✅ | ✅ |
| `board-heptabase.test.ts` / `board-auto-organize.test.ts` / `board-semantic-zoom.test.ts` | 白板模块 | 嵌套分区、框选成组、自动整理排布（桌面）、语义缩放（桌面） | ✅ | 部分 |
| `mindmap-xmind.test.ts` | 思维导图模块 | 导图概要/边界/关系线、大纲导入、子树复制与移动 | ✅ | ✅ |
| `pdf-ink.test.ts` / `pdf-text-ai.test.ts` | PDF 与墨迹模块 | 墨迹笔画序列化/SVG 路径、PDF 分页文本提取与 AI 检索引用 | ✅ | ✅ |
| `assemble.test.ts` / `backlinks.test.ts` / `card-sections-refs.test.ts` | 知识连接与成文 | 拼装成文模型转换、双链反链索引、卡片分节与嵌入引用 | ✅ | ✅ |
| `editor-core-hardening.test.ts` | 编辑器模块 | BlockNote/RichDoc 边界加固、粘贴清洗与外部同步防循环 | ✅ | ✅ |
| `interactive-widgets.test.ts` / `modules-custom-cards.test.ts` | 交互卡与扩展开关 | 交互组件状态/表格绑定、自定义公式卡校验、功能模块开关持久化 | ✅ | ✅ |
| `knowledge-atlas.test.ts` / `research-atlas.test.ts` | 扩展领域引擎 | 知识地图（含关系拓扑模式）、文献探索地图（OpenAlex/arXiv 聚合与按需入库） | ✅ | ✅ |
| `v32-features.test.ts` / `v40-upgrades.test.ts` / `pack-c-workflow.test.ts` / `ux-polish.test.ts` | 版本特性集成 | 看板待办列、导图叶片比例、字体模式、版本特性与工作流集成回归 | ✅ | ✅ |

#### C. L3 专项非功能测试（混沌 / 安全 / 性能 / 同步容错）

| 测试文件 | 测试类型 | 核心验证标准 | 桌面端 | 移动端 |
| --- | --- | --- | :---: | :---: |
| `chaos-fuzz.test.ts` | **混沌 / 属性模糊测试** | 使用确定性 PRNG (`xorshift32`) 连续执行 2,000+ 步随机用户操作（嵌套移动、环路尝试、批量删除恢复、跨视图挂载、畸形 JSON 恢复），断言**每一步**后 `checkInvariants(db)` 均返回空数组 `[]`。 | ✅ | ✅ |
| `security-adversarial.test.ts` | **安全与对抗测试** | 覆盖 `safeFormula` 原型链污染防御（`__proto__`/`constructor`）、除零 NaN 防护、文件链接 XSS 过滤、SSRF 端点拦截、ZIP 炸弹/畸形包防御、Windows 非法文件名与 Unicode 代理对边界、AI 提示词作用域越权隔离。 | ✅ | ✅ |
| `benchmark-upgrades.test.ts` | **性能与大规模基准测试** | 验证 10,000 卡片量级下的索引构建、BM25 搜索延迟、知识图谱最短路径、大规模思维导图布局与任务汇总性能不退化。 | ✅ | ✅ |
| `sync-regression.test.ts` | **多端同步故障回归** | 模拟双设备并发修改墨迹与卡片、损坏清单拦截、远端已有 `db.json` 却缺少清单时的写保护、空页擦除同步语义。 | — | ✅ |

---

### 3.2 原生后端测试（Rust & Android）

| 平台 | 模块 / 文件 | 用例数 | 层级 | 核心覆盖内容 | 运行命令 |
| --- | --- | :---: | :---: | --- | --- |
| **Desktop Rust** | `src-tauri/src/vault.rs` | 13 | L1 / L2 | 路径穿越/ADS/UNC/裸盘符拦截、原子写盘、Markdown 镜像增量更新与大小写重命名安全、保护用户外部 `.md`、按小时轮转备份、外部修改快速检测 | `pnpm test:rust` |
| **Desktop Rust** | `src-tauri/src/webdav.rs` | 11 | L1 / L2 | 损坏清单拒绝写入、墨迹与主库方向独立性、URL Scheme 与云元数据 SSRF 拦截、嵌套目录与平铺文件名净化、Gzip+SHA-256 往返、旧版配置兼容、重试状态码分类 | `pnpm test:rust` |
| **Desktop Rust** | `src-tauri/src/s3.rs` | 5 | L1 | RFC 4231 HMAC-SHA256 测试向量、AWS 官方 SigV4 签名参考向量、闰年时间戳格式化、Path-Style vs Virtual-Hosted-Style、桶名与 SSRF 校验 | `pnpm test:rust` |
| **Desktop Rust** | `src-tauri/src/mcp.rs` | 2 | L1 / L2 | Localhost 绑定与 Host/Origin 校验（阻断外部网页 DNS Rebinding / CSRF 攻击） | `pnpm test:rust` |
| **Desktop Rust** | `src-tauri/src/web_clipper.rs` | 2 | L1 | 阻断内网/回环/元数据 SSRF 与非 HTTP(S) 协议，放行公网页面 | `pnpm test:rust` |
| **Mobile Android** | `android/app/src/{test,androidTest}/` | 模板占位 | L1 / L4 | Capacitor 默认模板（`ExampleUnitTest` / `ExampleInstrumentedTest`），待补充 `WebDavPlugin` 与 `WebFetchPlugin` 原生单测 | `cd apps/mobile/android && gradlew.bat testDebugUnitTest` |

---

### 3.3 L4 端到端自动化与视觉验收脚本（Playwright）

所有现役 E2E 脚本均以**生产构建产物 (`dist/`)** 为被测对象，使用独立临时浏览器 Context（屏蔽外网请求，支持 `CHROME_PATH` 环境变量或本机 Chrome/Edge）：

| 脚本路径 | 覆盖平台 | 验收场景（CUJ） | 断言与产物 | 运行方式 |
| --- | :---: | --- | --- | --- |
| `apps/mobile/scripts/verify-workspace.cjs` | **Desktop + Mobile** | 双端首屏默认精简态、快速记卡、4 个功能模块开关的 4 组组合切换、不关闭设置直接刷新后的持久化验证、页面菜单与全局搜索 (`Ctrl+K`) 命令显隐、打开各扩展弹窗、零 `pageerror`。 | 断言全通过返回码 `0` | `pnpm build` 后执行<br>`node apps/mobile/scripts/verify-workspace.cjs` |
| `apps/mobile/scripts/verify-sync.cjs` | **Mobile (Sync Core)** | 模拟慢速 WebDAV 拉取期间本地并发新增卡片（不丢本地编辑且合并远端卡）；损坏 `.lumir`/JSON 备份导入保护与报错提示；零未捕获错误。 | 临时目录截图 + 严格断言 | `pnpm build:mobile` 后执行<br>`node apps/mobile/scripts/verify-sync.cjs` |
| `apps/mobile/scripts/verify-navigation.mjs` | **Mobile (宽屏 1280×800 + 手机 390×844)** | 导图/白板/交互卡/成文模式 Side-Peek 打开关闭、全屏展开、分享/挂载 Sheet 顶层防遮挡检测 (`elementFromPoint`)、`Esc` 逐层关闭、手机端顶部遮罩/下拉抓手/边缘右滑返回。 | `.tmp/verify/nav-report.json` + 截图 | `pnpm build:mobile` 后执行<br>`pnpm --filter @lumir/mobile verify:nav` |
| `apps/mobile/scripts/verify.mjs` | **Mobile (390×844 触控)** | v10 三栏导航、选库抽屉与库内文件夹 CRUD、卡片左滑操作栏（CDP 真实触摸）、看板横向滚动防误触 + 长按抬升拖卡 + 同列排序 + 多选拖动、热力图跳卡片页聚焦。 | `docs/mobile/screenshots/v10/` + `.tmp/verify/v10-report.json` | 需先托管 `apps/mobile/dist` 静态端口，再运行 `node apps/mobile/scripts/verify.mjs <BASE_URL>` |
| `apps/mobile/scripts/verify-v32.mjs` | *历史归档* | v3.2 旧导航口径的历史验收脚本，**不参与当前门禁**。 | 仅历史参考 | 不执行 |

---

## 4. 标准测试研发与执行流程（Testing SOP）

### 4.1 研发全生命周期测试流（测试左移 → 发布闭环）

```mermaid
flowchart LR
    A["1. 需求与设计评审<br/>明确验收标准 & 双端同步范围"] --> B["2. 编码与自测<br/>核心先入 packages/core<br/>编写 L1 单元 + L2 集成测试"]
    B --> C["3. 本地门禁自检<br/>pnpm check && pnpm test<br/>pnpm build (+ test:rust)"]
    C --> D["4. PR 评审与自动化回归<br/>变更影响矩阵检查<br/>运行相关 L4 Playwright E2E"]
    D --> E{"是否涉及发版<br/>或原生/核心大改?"}
    E -- "否 (常规合并)" --> F["合入主干"]
    E -- "是 (Release / 重大改动)" --> G["5. L5 人工实操 & 真机 UAT<br/>桌面 Tauri + Android 真机<br/>双端云同步闭环验收"]
    G --> H{"无 P0 / P1 阻断缺陷?"}
    H -- "否" --> B
    H -- "是" --> I["6. 发布上线<br/>线上/用户缺陷反馈补齐回归用例"]
```

### 4.2 变更影响与必跑测试矩阵（Change Impact Matrix）

研发在提交代码前，必须根据本次改动的目录范围执行对应的最低测试集：

| 改动范围 | L0 类型检查 | L1–L3 Vitest | Rust 单测 | 生产构建 | L4 Playwright E2E | L5 人工/真机实操 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| 仅文档 / 注释修改 | 可选 | 可选 | — | — | — | 链接检查 |
| `packages/core` / `storage` / `sync` / `app-core` | ✅ `pnpm check` | ✅ `pnpm test` | 若改同步协议必跑 | ✅ `pnpm build` | 改同步必跑 `verify-sync.cjs` | 改数据模型必测旧快照加载 |
| `packages/ui` / `editor` / `views` | ✅ `pnpm check` | ✅ `pnpm test` | — | ✅ `pnpm build` | ✅ `verify-workspace.cjs` + `verify-navigation.mjs` | 编辑器粘贴/IME/触控手势快检 |
| `apps/desktop/src/`（含 MCP） | ✅ `pnpm check` | ✅ `pnpm test:desktop` | 若改 IPC 必跑 | ✅ `pnpm build` | ✅ `verify-workspace.cjs` | 桌面快捷键/分屏/MCP 抽检 |
| `apps/desktop/src-tauri/` | ✅ `pnpm check` | ✅ `pnpm test:desktop` | ✅ `pnpm test:rust` | ✅ `pnpm build:desktop` | — | ✅ Tauri 窗口实机 Vault/同步/MCP |
| `apps/mobile/src/` | ✅ `pnpm check` | ✅ `pnpm test:mobile` | — | ✅ `pnpm build` | ✅ `verify-workspace.cjs` + `verify-navigation.mjs` + `verify.mjs` | 手机触控/软键盘/返回栈快检 |
| `apps/mobile/android/` 或 Capacitor 配置 | ✅ `pnpm check` | ✅ `pnpm test:mobile` | — | ✅ `pnpm android:sync` | ✅ 移动端 E2E | ✅ Android 真机安装 APK 实操 |
| **全量回归 / 发版前（Release Gate）** | ✅ 全仓 | ✅ 全仓 | ✅ 全仓 | ✅ 双端 + 原生同步 | ✅ 全部 4 个现役脚本 | ✅ 第 6 节完整实操清单 |

### 4.3 自动化测试编写规范（Authoring Standards）

1. **AAA 结构清晰**：每个测试块遵循 **Arrange（构造隔离上下文）→ Act（执行单一行为）→ Assert（断言状态与不变量）**。
2. **领域操作必验不变量**：任何新增或修改 `ops.ts` / `migrate.ts` 的测试，必须在操作完成后断言 `expect(checkInvariants(db)).toEqual([])`。
3. **100% 确定性（Zero Flakiness）**：
   - 禁止依赖外部真实网络、真实系统时间边界（如跨午夜导致热力图失败）或不可复现的 `Math.random()`（模糊测试统一用固定种子的确定性 PRNG）。
   - E2E 测试禁用固定硬等待替代状态等待（优先 `waitFor` / `waitForSelector` / `waitForFunction`），拦截所有非本地 origin 请求。
4. **Bug 修复“回归先行（Regression-First）”原则**：凡修复 P0/P1/P2 级缺陷，必须先补充能够稳定复现该 Bug 的最小单元测试或集成/E2E 用例，确认修复前失败、修复后通过，防止未来回退。
5. **双端测试对称原则**：凡涉及 `packages/core` / `storage` / `sync` / `app-core` 的跨端能力，必须确保在双端测试集或核心测试中均能覆盖，不得仅在单端验证通过而忽略另一端适配。
6. **Flaky Test 治理红线**：任何偶发失败（连续重跑结果不一致）的测试一律视为 **P1 工程债务**，必须在 48 小时内定位根因修复（异步竞态、共享全局状态、动画未落定），禁止通过简单加大 `sleep` 或直接 `.skip` 掩盖问题。

---

## 5. 质量门禁标准与缺陷分级（Quality Gates & Defect SLA）

### 5.1 三级质量门禁

| 门禁级别 | 触发时机 | 必须满足的准出标准（Exit Criteria） |
| --- | --- | --- |
| **G1 · 提交门禁（Pre-PR Gate）** | 每次代码提交 / PR 合并前 | `pnpm check` 0 错误；`pnpm test` 100% 通过（0 Failed / 0 新增 Skip）；`pnpm build` 双端零报错；触及 Rust 时 `pnpm test:rust` 100% 通过。 |
| **G2 · 集成回归门禁（Pre-Merge / Nightly Gate）** | 跨模块改动 / 每日构建 / 同步与 UI 重构 | G1 全部通过 + L4 现役 Playwright E2E 脚本全绿 + 浏览器运行期 `pageerror` = 0、`console.error` = 0。 |
| **G3 · 发版门禁（Release Gate）** | 正式版本 / Beta 包发布前 | G2 全部通过 + Rust/Android 原生产物可正常构建安装 + 完成第 6 节人工实操与真机 UAT 清单 + **P0 缺陷 = 0、P1 缺陷 = 0**。 |

### 5.2 缺陷严重度分级与处置 SLA（参考 Microsoft / Atlassian 标准）

| 级别 | 名称 | 定义与典型示例（Lumir 场景） | 响应 SLA | 发版阻断策略 |
| :---: | --- | --- | :---: | --- |
| **P0** | **Blocker（阻断级）** | 数据丢失/损坏、应用白屏崩溃、同步覆盖未保存笔记、安全漏洞（XSS/SSRF/路径穿越/API Key 泄露入同步文件）、核心功能完全不可用。 | 立即响应（< 2 小时） | **严格阻断发布**，必须修复并补齐回归测试后重新全量验证。 |
| **P1** | **Critical（严重级）** | 主要功能失效且无合理替代路径（如无法创建卡片/视图、白板拖拽异常、导出失败、Android 返回键退出异常、MCP 工具无法调用）、UAT 核心条款未通过。 | < 24 小时 | **阻断发布**，须在发版前修复；极特殊情况须项目负责人书面豁免并记录已知问题。 |
| **P2** | **Major（一般级）** | 次要功能异常但有替代方案、特定边界布局错位、非核心快捷键失效、偶发轻微卡顿。 | < 48 小时 | 评估影响面：优先本迭代修复，否则排入下一补丁版本。 |
| **P3** | **Minor（轻微级）** | 文案错别字、像素级间距偏差、暗色主题微弱对比度瑕疵、边缘交互打磨建议。 | 常规迭代排期 | 不阻断发布，纳入体验打磨清单（UX Polish）。 |

---

## 6. L5 人工实操测试与真机验收清单（Manual & Real-Device QA Checklist）

> 自动化测试无法完全替代人的感官与真实操作系统交互。以下清单用于**冒烟测试（标记 `[Smoke]`）**、**探索性测试（SBET）**与**发版前真机 UAT**。

### 6.1 核心冒烟清单（每次构建 5 分钟快检）
- [ ] `[Smoke]` **冷启动与首屏**：全新空数据启动加载种子教程无报错；已有数据重启完整恢复上次状态与卡片数。
- [ ] `[Smoke]` **记（Capture）**：速记创建纯文本 + `#标签` 卡片，刷新后仍存在；空内容不生成空卡。
- [ ] `[Smoke]` **写（Editor）**：打开编辑器输入标题、列表、代码块、LaTeX 公式 (`$E=mc^2$`)、双链 `[[卡片]]`、粘贴图片，关闭重开内容无损；中文输入法（微软拼音/搜狗/Gboard）组合输入无吞字、光标不乱跳。
- [ ] `[Smoke]` **理（Views）**：白板新建分区并拖入卡片+连线；思维导图新增子节点与折叠；看板拖卡换列与待办勾选；撤销 (`Ctrl+Z`) 与重做 (`Ctrl+Y`) 行为准确。
- [ ] `[Smoke]` **找（Search）**：`Ctrl+K` / 搜索框按标题、正文、标签筛选并正确跳转目标卡片/视图。

### 6.2 Desktop 桌面端与原生 Tauri 实操清单
- [ ] **工作台与快捷键**：侧栏折叠 (`Ctrl+\`)、多标签切换、分屏对照、Side-Peek 伴随编辑、全局设置 (`Ctrl+,`)、主题切换（浅色/暖纸/暗色）无对比度问题。
- [ ] **本地透明 Vault 模式**：选择本地文件夹初始化 Vault → 检查 `.lumir/db.json` 与 `notes/**/*.md` 生成正确；确认 API Key **未**落盘至 Vault 内（仅存于系统配置目录）。
- [ ] **外部编辑器并发保护**：用外部文本编辑器修改 Vault `notes/` 下某 `.md` 文件后返回 Lumir，检查外部变更检测正常且不破坏用户自建无关 `.md` 文件。
- [ ] **PDF 阅读与墨迹**：导入多页 PDF → 缩放翻页 → 笔迹批注与橡皮擦 → 区域摘录成新卡片 → PDF 全文检索命中。
- [ ] **内置 MCP Server**：开启 `127.0.0.1:14410/mcp` → 使用外部 MCP 客户端（或 `lumir-mcp-stdio.mjs`）执行列出卡片/创建卡片/导航视图操作 → 验证审计日志与 Bearer Token 鉴权生效。
- [ ] **导出与成文**：拼装成文（AssembleView）导出 `.docx` / `.md` / HTML，Word 打开 `.docx` 格式正常。

### 6.3 Mobile 移动端与 Android 真机实操清单
- [ ] **三栏导航与抽屉**：底部「卡片 / 视图 / 我的」切换流畅；顶栏选库抽屉仅列主库；库内文件夹新建/重命名/筛选/移动卡片正常。
- [ ] **手势与触控体验**：卡片左滑唤出操作栏（右滑不误触）；看板横向滑列不误拖卡片，长按抬升才进入拖拽态；白板/导图双指缩放 (`Pinch-Zoom`) 跟手无页面整体抖动。
- [ ] **Android 15/16 Edge-to-Edge 适配**：验证顶部状态栏、挖孔区、底部小白条（Gesture Navigation Bar）不被按钮或输入框遮挡，软键盘弹出时底部速记栏与编辑器工具条位置正常。
- [ ] **物理/边缘返回键**：按「弹窗/Sheet → Side-Peek → 全屏编辑器 → 视图画布 → 根标签」逐层返回，不发生直接误退 App。
- [ ] **原生分享与导出**：调用系统分享面板导出图片卡片、Markdown 或 `.lumir` 归档，可正常发送至微信/文件管理器。

### 6.4 双端云同步与灾备恢复实操清单（Desktop ↔ Mobile）
- [ ] **WebDAV 双向同步**：Desktop 新增卡片 + 修改 PDF 墨迹 → 同步上传 → Mobile 拉取可见（含图片/PDF/墨迹）；随后 Mobile 编辑不同卡片并上传 → Desktop 拉取三方自动合并无冲突丢失。
- [ ] **S3 双向同步**（R2 / MinIO / OSS）：验证 Desktop (`s3.rs`) 与 Mobile (`mobileS3.ts`) 读写同一 Bucket 路径完全互通。
- [ ] **同卡并发冲突处理**：双端离线修改同一卡片正文后先后同步 → 验证不静默覆盖，自动保留冲突副本或弹出冲突解决提示，且本地自动留存备份。
- [ ] **`.lumir` 归档跨端迁移**：桌面导出 `.lumir` 归档 → 传至手机导入恢复 → 卡片、视图、图片、PDF 附件、墨迹与便携偏好设置 100% 完整，私密凭证已脱敏。
- [ ] **异常容错**：输入错误密码 / 断网状态点击同步 / 导入损坏 JSON 文件 → 给出清晰可读错误提示，不破坏当前本地数据库。

### 6.5 探索性测试（SBET）常用 Charter 建议
- **Charter 1（极限内容）**：超长 Markdown（> 5 万字）、深层嵌套思维导图（> 8 层）、单张卡片嵌入 20 张高分辨率图片/HEIC 图、特殊字符标题（`/\:*?"<>|`、Emoji 组合）。
- **Charter 2（扩展开关组合）**：反复开关「知识地图 / 文献探索 / 网页剪藏 / 笔记模板 / AI 园丁 / 数据库视图 / 顶栏 AI 按钮」，确认关闭仅隐藏入口、永不删除历史数据，重新开启后原数据完整回归。
- **Charter 3（AI 伴随与降级）**：无 API Key 离线状态下验证本地规则引擎可用；配置无效 Key / 超时网络时错误提示友好且不阻塞主编辑线程。

---

## 7. 当前覆盖缺口与持续改进路线（Gaps & Roadmap）

基于对全仓测试资产的盘点，明确以下待演进工程项（供迭代排期）：

| 编号 | 当前缺口 | 风险等级 | 建议改进方案 |
| :---: | --- | :---: | --- |
| **GAP-1** | **双端存在 38 个同名镜像测试文件**（`apps/desktop/tests` 与 `apps/mobile/tests`） | 中 | 逐步将纯领域测试上收至 `packages/core/tests`（或 `packages/*/tests`）由根目录统一执行，两 app 仅保留各自适配器/端侧集成测试，消除双份同步维护成本。 |
| **GAP-2** | **Desktop 专属 Playwright E2E 覆盖偏薄** | 中 | 当前仅有 `verify-workspace.cjs` 覆盖了桌面端工作台基础路径；建议新增 `apps/desktop/scripts/verify-desktop.mjs`，覆盖桌面分屏、侧栏折叠、多标签、白板自动整理与快捷键路径。 |
| **GAP-3** | **尚未接入自动化 CI Pipeline（`.github/workflows`）** | 中 | 新增 GitHub Actions 工作流：PR 自动触发 `pnpm check` + `pnpm test` + `pnpm build` + `pnpm test:rust` + Headless Playwright 门禁，并归档失败截图。 |
| **GAP-4** | **Android 原生插件缺少 JUnit 单元测试** | 低-中 | 为 `WebDavPlugin.java` 与 `WebFetchPlugin.java` 的路径净化、SSRF 拦截与请求头封装补充 JUnit 测试（`apps/mobile/android/app/src/test/`）。 |
| **GAP-5** | **缺少代码覆盖率统计报告（Coverage Report）** | 低 | 在 Vitest 配置中接入 `@vitest/coverage-v8`，为 `packages/core` / `storage` / `sync` 设定核心领域行覆盖率基线（建议 ≥ 85%）。 |
| **GAP-6** | **历史 L4 E2E 脚本与新版精简 UI/种子库存在漂移**（`verify-navigation.mjs`、`verify.mjs`） | 中 | `verify-navigation.mjs` 需先展开设置页 `<details>重置与危险操作</details>` 再点击「载入完整演示数据」；`verify.mjs` 需在首屏为精简 `starterDb` 时先切换载入演示数据后再断言 `fold_tut_capture` 文件夹与教程库。 |

---

## 8. 一键全量测试命令速查（Command Reference）

```bash
# 1. L0 静态类型检查（全部 9 个工作区包）
pnpm check

# 2. L1–L3 前端与共享核心全量 Vitest（桌面端 42 套件 + 移动端 41 套件）
pnpm test

# 3. L1–L2 桌面端 Rust 原生后端单测（33 用例）
pnpm test:rust

# 4. 生产构建验证（Desktop + Mobile，含 tsc + Vite 打包）
pnpm build

# 5. L4 端到端自动化验收（需在 pnpm build 之后运行）
node apps/mobile/scripts/verify-workspace.cjs          # 双端工作台 + 功能开关 E2E
node apps/mobile/scripts/verify-sync.cjs               # 慢网同步并发 + 损坏归档 E2E
pnpm --filter @lumir/mobile verify:nav                 # 宽屏/手机导航栈与浮层层级 E2E

# 6. Android 原生同步与构建（需本机配置 JDK 17+ 与 Android SDK）
pnpm android:sync
pnpm android:apk
```

---

## 9. 标准测试执行报告模板（Execution Report Template）

每次发版或全量回归完成后，建议按以下统一格式归档测试记录：

```markdown
### 测试执行报告 · <版本号 / Commit SHA>
- **执行日期**：YYYY-MM-DD
- **测试环境**：OS / Node / pnpm / Rust / 浏览器版本 / 真机型号
- **门禁结论**：PASS / FAIL / CONDITIONAL PASS

| 层级 | 执行项 | 命令 / 清单 | 结果 | 通过数 / 总数 | 耗时 | 备注 / 缺陷单 |
| --- | --- | --- | :---: | :---: | :---: | --- |
| L0 | 全仓类型检查 | `pnpm check` | PASS | 9/9 packages | — | |
| L1-L3 | Vitest 桌面端 | `pnpm test:desktop` | PASS | — | — | |
| L1-L3 | Vitest 移动端 | `pnpm test:mobile` | PASS | — | — | |
| L1-L2 | Rust 后端单测 | `pnpm test:rust` | PASS | — | — | |
| Build | 双端生产构建 | `pnpm build` | PASS | 2/2 apps | — | |
| L4 | 工作台与开关 E2E | `verify-workspace.cjs` | PASS | — | — | |
| L4 | 同步与归档 E2E | `verify-sync.cjs` | PASS | — | — | |
| L4 | 导航栈与层级 E2E | `verify-navigation.mjs` | PASS | — | — | |
| L4 | 移动端触控手势 E2E | `verify.mjs` | PASS | — | — | |
| L5 | 人工实操与真机 UAT | 第 6 节清单 | — | — | — | |
```

---

## 10. 最新全量测试基线记录（Baseline Execution Record）

- **基准 Commit**：`f307046`（含当前工作区未提交变更）
- **运行环境**：Windows · Node `v26.13.1` · pnpm `12.29.0` · Rust `1.100.1` · Chrome / Edge（Playwright `1.56.1`）
- **核心门禁结论**：**G1 核心工程门禁全部通过（100% PASS）**；L4 E2E 中现役核心脚本（工作台开关 + 慢网同步/归档保护）全部通过，2 个历史演示种子脚本因 UI 折叠与默认精简种子库变更出现脚本漂移（已列入 `GAP-6`）。

| 层级 | 测试项 | 执行命令 | 状态 | 通过 / 总数 | 耗时 | 备注 |
| :---: | --- | --- | :---: | :---: | :---: | --- |
| **L0** | 全仓严格类型检查 | `pnpm check` | **PASS** | 9 / 9 packages | 46.3s | `core`, `storage`, `sync`, `app-core`, `ui`, `editor`, `views`, `desktop`, `mobile` 全部 0 错误 |
| **L1–L3** | Desktop Vitest 套件 | `pnpm test` (`@lumir/desktop`) | **PASS** | 42 文件 · **491 / 491** | 13.3s | 含 2,000 步混沌 Fuzz、22 项安全对抗、万卡性能基准、MCP 与存储同步解耦 |
| **L1–L3** | Mobile Vitest 套件 | `pnpm test` (`@lumir/mobile`) | **PASS** | 41 文件 · **481 / 481** | 13.6s | 含 Desktop↔Mobile WebDAV/S3 互通、10 项同步回归、架构隔离守卫 |
| **L1–L2** | Desktop Rust 后端单测 | `pnpm test:rust` | **PASS** | 5 模块 · **33 / 33** | 6.6s | `vault`(13) + `webdav`(11) + `s3`(5) + `mcp`(2) + `web_clipper`(2)，纯执行 0.23s |
| **Build** | 双端生产构建 | `pnpm build` | **PASS** | 2 / 2 apps | 48.2s | Desktop (1124 modules) & Mobile (1118 modules) Vite 生产打包均成功 |
| **L4** | 双端工作台与开关组合 E2E | `node apps/mobile/scripts/verify-workspace.cjs` | **PASS** | 10 / 10 场景 | 18.5s | Desktop + Mobile 4 组开关切换、刷新持久化、菜单/搜索显隐、`pageerror = 0` |
| **L4** | 慢网同步并发与归档保护 E2E | `node apps/mobile/scripts/verify-sync.cjs` | **PASS** | 2 / 2 场景 | 11.1s | `slowPull`（并发速记不丢）+ `invalidArchive`（18 卡完整保护）全绿 |
| **L4** | 导航栈与浮层层级 E2E | `pnpm --filter @lumir/mobile verify:nav` | **FAIL (脚本漂移)** | 超时中断 | 19.3s | 设置页「载入完整演示数据」已折叠进 `<details>重置与危险操作</details>`，脚本未先展开导致超时（`GAP-6`） |
| **L4** | Mobile v10 触控与三栏 E2E | `node apps/mobile/scripts/verify.mjs <url>` | **FAIL (脚本漂移)** | 8 PASS / 2 FAIL + 超时 | 23.6s | 首屏默认改为精简 `starterDb`（1 张卡），脚本直接查找旧教程文件夹 `fold_tut_capture` 导致超时（`GAP-6`） |
| **Native** | Android APK / Gradle 单测 | `pnpm android:apk` | **SKIP** | 环境无 JDK | — | 当前环境未配置 `java` / Android SDK，待在配齐 JDK 17+ 环境执行 |

> **关键性能基准实测数据（10,000 卡片压测，`v40-upgrades.test.ts`）**：
> - 批量插入 10,000 卡：`24.6ms – 44.1ms` · 索引构建：`11.4ms – 12.0ms`
> - 1,000 次 O(1) 查找：`28.7ms – 42.8ms` · 反链缓存命中：`0.011ms – 0.014ms`
> - 全文 BM25 索引构建：`496ms – 571ms` · 热查询：`6.7ms – 25.8ms` · 全量不变量校验：`66.4ms – 94.4ms`
