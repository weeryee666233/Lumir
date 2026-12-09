<p align="left">
  <img src="./public/lumir-icon.svg" alt="Lumir" width="56" height="56" />
</p>

# Lumir

**抓住灵光一闪，养大成自己的知识体系。**  
*From a spark of light to a living system. Local-first notes, boards, mind maps, PDFs & controllable AI.*

<p align="left">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Tauri-2.x-24C8D8?logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Local--First-断网可用-10B981" alt="Local-First" />
</p>

[English](./README.md) | 简体中文

---

## 为什么是 Lumir？

1. **写一次，到处折射**  
   每张卡片都只存一份，不用来回复制粘贴。同一张卡片可以同时挂载进**白板、思维导图、看板和 PDF 批注摘录**里，从不同视角看都是完整结构，改一处，所有视图即时同步。
2. **空间思考 + 长文写作同屏协同**  
   左栏找目录、中间看白板 / 导图或读 PDF、右侧直接展开伴随编辑或对话 AI。宽屏（`≥ 1240px`）支持一键并排，画布、正文与对话同屏协作。
3. **AI 先给提案，你点确认才改**  
   **Lumir AI**（`⌘J`）的每句回答都附带可点击的 `[[card:id]]` 溯源胶囊；建卡、归库、整理标签、自动编排白板与导图均以**可勾选提案**呈现，确认后原子落盘，不满意一键撤回。
4. **纯本地存储 + 透明 Markdown 镜像 + WebDAV 同步**  
   浏览器模式使用本机 IndexedDB 断网即用；Tauri 桌面端支持绑定本机 **Vault 文件夹**，自动原子写盘、按小时轮转备份、持续输出人类可读的 `notes/**/*.md` 镜像，并内置 **WebDAV 增量同步**。

---

## 核心能力

### 1. 多视图知识工作台
- **随手记与时间流**：居中弹窗秒记（`⌘N`）、行内 `#标签`、12 周记录热力图、收集箱待归库、库内文件夹与全局命令搜索（`⌘K`）。
- **Heptabase 级自由白板**：多层嵌套 Section 分区（磁吸归组、父区联动平移）、卡片三态密度（折叠 / 紧凑 / 完整）、自定义卡宽、分区与单卡锁定、带关系词的贝塞尔锚点连线，以及随世界坐标缩放平移的自由墨迹层。
- **XMind 级思维导图**：多级深树、多布局与视觉主题、彩虹渐细分支连线、节点形状/颜色/轻标、分支折叠计数胶囊，以及每节点挂载复用卡片。
- **看板视图**：自定义列、支持带完成态（`doneAt`）的待办列与拖拽换列。
- **顺序阅读与成文（Assemble View）**：将任意导图 / 白板 / 看板 / PDF 一键投影为线状长文，支持一键合成新文档卡或导出为 **Markdown**、**Word（`.docx`）**、**图片**、**PDF 打印** 或 **JSON 备份**。

### 2. 富文本编辑、双向链接与交互卡片
- **BlockNote 富文本编辑器**：支持标题、多级列表、待办、引用、高亮块、代码块、表格、图片（兼容 HEIC）、文档内压感手写画布块（`ink`），以及 `[[卡片]]` 双向链接、卡片内嵌预览与自动 **反向链接面板（Backlinks）**。
- **可玩交互卡片（零 `eval` 安全引擎）**：内置显存测算器、决策模拟器、自定义公式测算器、加权决策矩阵与主动回忆抽认卡（Flashcards），并支持将测算结果回写绑定到文档表格块。

### 3. PDF 阅读与压感手写批注
- 离线导入最高 **120MB** 本地 PDF（`pdfjs-dist` 懒渲染，存于旁路 `assets` 仓，不拖慢自动保存），支持页码记忆、缩放缩放与后台文本提取（供 Lumir AI 直接检索 PDF 全文）。
- 页上自由批注：钢笔 / 荧光笔 / 橡皮 / 仅手写笔防误触，按页存入旁路 `annotations` 仓。
- **框选摘录成卡**：框选 PDF 区域自动合成原页画面 + 页上墨迹快照，锚定页码并在伴随栏展开编辑，直接参与白板 / 导图 / 看板与 AI 检索。

### 4. 本地透明 Vault 与 WebDAV 增量同步（桌面端）
- 设置页一键绑定任意本机文件夹作为 **Vault**：
  - `.lumir/db.json` 原子写盘 + 自动保留 12 份小时级轮转备份
  - `notes/<主库>/<文件夹>/<标题>__<短id>.md` 带 YAML Frontmatter 的可读 Markdown 镜像（可直接用 Obsidian / VS Code / Git 打开）
  - `.lumir/{assets,annotations,pdf-text}/` 旁路大文件与墨迹管理
- **WebDAV 增量同步**：预设坚果云、Nextcloud、Alist / OpenList、群晖 NAS 与自定义 RFC 4918 服务器；基于 SHA-256 清单增量同步，多端冲突自动保留本机并将远端快照备份至 `.lumir/backups/`。
- **密钥隔离**：本机 AI API Key 独立保存在系统应用配置目录（`lumir-ai-prefs.json`），不写入 Vault 文件夹，避免通过网盘或 WebDAV 意外同步泄露。

### 5. Lumir AI（可控、可溯源、断网可用）
- **侧栏对话（`⌘J`）**：透明切换检索范围（当前上下文 / 已选卡片 / 当前主库 / 全库）与 `@` 精准引用卡片、视图、主库或 `#标签`。
- **文档内联 AI（`⌘⇧J`）**：在编辑器底部呼出，支持选区改写、整篇续写、总结、提炼待办、生成大纲与翻译。
- **多模型 + 离线回退**：内置零配置本地引擎永远离线可用；设置页可配置 **OpenAI（含兼容接口 / Ollama）/ Claude / DeepSeek**，远程异常自动回落本地。

---

## 桌面空间布局

```text
顶栏 44px：侧栏开关 · Lumir · 全局搜索 ⌘K · 伴随栏 · Lumir AI ⌘J · 设置 · ＋随手记 ⌘N
├ 左侧边栏（可拖拽调宽 / ⌘\ 折叠）：12 周记录热力图 · 全部笔记 / 待归库 / 知识库 / 标签 / 每日复盘 · 主库树
├ 中央工作区：卡片时间流 · 知识库总览 · 白板 · 导图 · 看板 · PDF 阅读批注 · 顺序成文视图
└ 右侧伴随栏（可拖拽调宽 / 宽屏 ≥1240px 支持双栏并排）：
   ├ 伴随文档编辑（含内联 AI ⌘⇧J · 反向链接 · 手写墨迹块）
   └ Lumir AI 对话（范围检索 + 溯源引用 + 可撤销提案）
状态栏 28px：保存状态 · 本地/Vault 状态 · 当前 AI 引擎 · 统计计数 · 快捷键提示
```

---

## 快速开始

### 环境准备
- **Node.js 20+** 与 `npm`
- **Rust 工具链**（`rustup` / `cargo`）及 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)（仅运行或构建原生桌面端时需要）

### 本地开发与测试

```bash
npm install
npm run dev          # 启动 Web 开发服务器 http://127.0.0.1:1440
npm run tauri:dev    # 启动 Tauri 2 原生桌面窗口
npm run check        # TypeScript 类型检查
npm test             # 运行全部 Vitest 单元测试（308 项）
npm run build        # 类型检查 + 生产构建 → dist/
npm run tauri:build  # 打包原生桌面安装包

# 运行 Rust 后端单元测试
cd src-tauri && cargo test
```

---

## 常用快捷键

| 快捷键 | 动作 |
| --- | --- |
| `⌘K` / `Ctrl+K` | 全局命令与搜索（搜笔记 / 视图 / 标签 / 问 Lumir AI） |
| `⌘N` / `Ctrl+N` | 打开居中「随手记」弹窗（`⌘↵` 保存，`Enter` 换行） |
| `⌘J` / `Ctrl+J` | 开关右侧「Lumir AI」对话面板 |
| `⌘⇧J` / `Ctrl+Shift+J` | 编辑器内呼出内联 AI 写作条 |
| `⌘\` / `Ctrl+\` | 折叠 / 展开左侧边栏 |
| `⌘,` / `Ctrl+,` | 打开偏好设置 |
| `Esc` | 由外到内逐层关闭弹窗 / 筛选 / 多选 |

---

## 相关文档

- [架构说明（ARCHITECTURE.md）](./docs/ARCHITECTURE.md) — 数据模型、目录边界与本地 Vault 存储结构
- [贡献指南（CONTRIBUTING.md）](./CONTRIBUTING.md) — 开发规范、不变量约束与 PR 提交流程
- [安全说明（SECURITY.md）](./SECURITY.md) — 凭证隔离模型与漏洞披露渠道
- [English README](./README.md)

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
