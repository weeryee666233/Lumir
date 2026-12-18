<p align="left">
  <img src="./public/lumir-icon.svg" alt="Lumir" width="48" height="48" />
</p>

# Lumir

一个本地优先的桌面笔记工具，核心思路就两件事：**快速无感记录**，以及**随时重新整理**。

[![CI](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml/badge.svg)](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/weeryee666233/Lumir?include_prereleases&label=release)](https://github.com/weeryee666233/Lumir/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[English](./README.md) | 简体中文

<p align="center">
  <img src="./docs/images/board.png" alt="Lumir 自由白板视图：嵌套分区与带关系词连线" width="100%" />
</p>

---

## 为什么做 Lumir

用传统笔记软件经常会卡在两头：记录的时候要选文件夹、想标题、挑模板，灵感早就跑了；而主打速记的工具虽然记起来快，攒多了却是一堆扁平碎片，真到写文章、理思路的时候根本无从下手。

Lumir 把「记」和「理」拆开来做：

1. **先无感记下来，别在写的时候纠结分类**  
   随时按 `⌘N` / `Ctrl+N` 呼出随手记，敲两句按 `⌘↵` 就关掉，不用先建目录、不用想结构。顺手打个 `#标签` 就行，没空管就先留在收集箱和时间流里；看 PDF 看到重点，也可以直接框选（连同手写批注一起）摘成一张卡片，不打断阅读。

<p align="center">
  <img src="./docs/images/quick-capture.png" alt="在时间流上方呼出随手记弹窗" width="100%" />
</p>

2. **需要的时候，再反复重新整理和重组**  
   等碎片攒够了或者要做项目、写长文时，再把这些卡片拉出来重新组织：拖进白板分区连线、挂到思维导图分支里、丢进看板排待办，或者让 AI 帮你批量归库、理标签、起草白板和导图结构。每张卡只存一份，结构可以随时推翻重排，不复制原文、也不怕把原笔记改乱；整理顺了之后，还能一键按视图顺序拼成长文导出。

<p align="center">
  <img src="./docs/images/mindmap.png" alt="思维导图视图：彩虹分支、状态轻标与挂载卡片" width="100%" />
</p>

<p align="center">
  <img src="./docs/images/split-ai.png" alt="宽屏三栏并排：白板画布、BlockNote 伴随编辑、反向链接与 Lumir AI" width="100%" />
</p>

## 主要功能

- **快速无感记录** — 全局随手记弹窗（`⌘N`）、待归库收集箱、行内 `#标签`、12 周热力图，以及全局秒搜（`⌘K`），想到什么直接记，零前置门槛。
- **多视图反复重整** — 同一张卡片可以直接复用在自由白板（嵌套分区、磁吸归组、关系连线、手写墨迹）、思维导图（多级折叠和自定义样式）和看板（支持勾选完成态的待办列）里，换着角度理思路，改一处全部同步。
- **PDF 边看边摘** — 离线打开最高 120MB 的本地 PDF，直接在页面上用钢笔/荧光笔批注，框选一块区域即可生成锚定页码的卡片，直接进入后续整理流程。
- **富文本编辑与双链** — 基于 BlockNote，支持表格、代码块、待办、文档内手写画布块，以及 `[[卡片]]` 双向引用、卡片内嵌和反向链接面板。
- **一键拼装成文与导出** — 白板、导图、看板或 PDF 摘录理顺之后，可以按顺序直接拼成一篇长文，导出 Markdown、Word（`.docx`）、图片、PDF 或 JSON 备份。
- **交互小卡片** — 内置显存测算、决策权重矩阵、自定义公式计算和抽认卡（用独立表达式解析器计算，不用 `eval`）。
- **帮你整理的 AI 侧栏（`⌘J` / `Ctrl+J`）** — 自带离线本地引擎，也可接 OpenAI / Ollama / Claude / DeepSeek。擅长帮收集箱归库、清理标签、自动排白板和导图；回答会标出引用了哪几张卡，所有修改先出提案让你勾选确认，改完也能一键撤回。
- **内置 MCP 服务（外部 AI 直控）** — 桌面端内置本机 Streamable HTTP MCP 服务端（默认 `http://127.0.0.1:14410/mcp`，在「设置 → MCP 外部操控」可配置端口与可选 Bearer Token），支持 Antigravity、Cursor、Claude Code 等外部智能体实时检索、读写卡片、阅读 PDF 文本、搭建白板/导图/看板并操控界面导航（所有写入支持 `⌘Z` / `Ctrl+Z` 撤销）；同时提供零依赖 stdio 桥接脚本（`scripts/lumir-mcp-stdio.mjs`），兼容仅支持 stdio 的 MCP 客户端（如 Claude Desktop）。

## 数据存在哪

- **纯浏览器开发模式（`npm run dev`）**：存在本机 IndexedDB 里，断网也能用。
- **桌面端 Vault 模式（Tauri）**：在设置里选一个本机文件夹就行：
  - `.lumir/db.json` 存主数据，`.lumir/backups/` 自动按小时保留 12 份轮转备份。
  - `notes/` 目录会持续把所有未删除的卡片镜像成带 YAML Frontmatter 的普通 `.md` 文件，随时可以用 VS Code、Obsidian 或 Git 直接看。
  - PDF、图片和手写墨迹分开存在 `.lumir/` 下面，不拖慢保存速度。
  - 内置 **WebDAV 增量同步**（支持坚果云、Nextcloud、Alist、群晖 NAS 等）。如果两台设备同时改了，会保留本机版本，并把云端快照另存到 `.lumir/backups/`，不会直接覆盖。
  - AI 的 API Key 单独存在系统的应用配置目录（`lumir-ai-prefs.json`），不放进 Vault 目录里，避免开网盘同步时把 Key 传上去。

## 本地运行

需要 **Node.js 20+**；如果要跑或打包桌面客户端，需要安装 **Rust** 和 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
npm install
npm run dev          # 网页版开发服务器 http://127.0.0.1:1440
npm run tauri:dev    # 启动 Tauri 2 原生桌面窗口
```

检查、测试与打包：

```bash
npm run check        # TypeScript 类型检查
npm test             # 运行单元测试
npm run build        # 构建前端产物
npm run tauri:build  # 打包桌面安装包

cd src-tauri && cargo test
```

## 常用快捷键

- `⌘N` / `Ctrl+N` — 随手记（`⌘↵` 保存）
- `⌘K` / `Ctrl+K` — 全局搜索与命令面板
- `⌘J` / `Ctrl+J` — 打开 / 收起 AI 侧栏
- `⌘⇧J` / `Ctrl+Shift+J` — 编辑器内联 AI
- `⌘\` / `Ctrl+\` — 折叠 / 展开左侧栏
- `⌘,` / `Ctrl+,` — 打开设置

## 后续计划

- [ ] 英文界面国际化（i18n），欢迎 PR 一起完善
- [ ] 将 AI API Key 与 WebDAV 密码接入系统钥匙串（Keychain / Credential Manager）
- [ ] 支持在外部修改 `notes/` 镜像 Markdown 后双向回写
- [ ] 完善 macOS / Linux 实机适配（目前主要在 Windows 上测过，跨平台安装包已接入 GitHub Actions）

## 文档与参与贡献

- [架构说明](./docs/ARCHITECTURE.md) — 数据模型、目录结构与本地 Vault 存储格式
- [贡献指南](./CONTRIBUTING.md) — 开发流程与 PR 检查清单
- [更新日志](./CHANGELOG.md) — 版本变更记录
- [安全说明](./SECURITY.md) — 凭证隔离模型与漏洞反馈方式

## 协议

[MIT](./LICENSE)
