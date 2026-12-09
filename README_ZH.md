<p align="left">
  <img src="./public/lumir-icon.svg" alt="Lumir" width="48" height="48" />
</p>

# Lumir

一个本地优先的桌面笔记与视觉整理工具，基于 React、TypeScript、BlockNote 和 Tauri 2 开发。

[English](./README.md) | 简体中文

---

平时记笔记经常有个别扭的地方：写长文在一个软件，画白板和导图在另一个软件，看 PDF 划重点又在第三个软件，最后同一份内容到处复制粘贴，改了一处别的地方全过时了。

做 Lumir 就是为了解决这件事：每张卡片只存一份，你可以把它同时拖进白板、挂在导图分支下、放进看板列里，或者直接从 PDF 里框选摘录出来。在任意地方改内容，其他视图同步更新，数据默认全存在自己电脑上。

## 能做什么

- **卡片和多种视图共用一份数据** — 卡片时间流、自由白板（支持嵌套分区、连线和手写墨迹）、思维导图（多级折叠和自定义样式）、看板（支持带勾选完成态的待办列），点开即用，不复制原文。
- **富文本编辑与双链** — 基于 BlockNote，支持标题、表格、代码块、待办、文档内手写画布块，以及 `[[卡片]]` 双向引用、卡片内嵌和反向链接面板。
- **离线读 PDF + 手写批注** — 支持导入最高 120MB 的本地 PDF，直接在页面上用钢笔/荧光笔批注，框选一块区域（连同批注墨迹一起）就能生成一张锚定页码的卡片。
- **拼装成文与导出** — 可以把整张白板、导图、看板或 PDF 摘录按顺序拼成一篇长文，直接导出 Markdown、Word（`.docx`）、图片、PDF 或 JSON 备份。
- **交互小卡片** — 内置显存测算、决策权重矩阵、自定义公式计算和抽认卡（用独立表达式解析器计算，不用 `eval`）。
- **可选的 AI 侧栏（`⌘J` / `Ctrl+J`）** — 默认自带离线本地引擎，也可以在设置里接 OpenAI / Ollama / Claude / DeepSeek。AI 回答会标出引用了哪几张卡；如果要帮你新建卡片、归库、理标签或排白板，会先弹出提案让你勾选确认，改完也能一键撤回。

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

- `⌘K` / `Ctrl+K` — 全局搜索与命令面板
- `⌘N` / `Ctrl+N` — 随手记（`⌘↵` 保存）
- `⌘J` / `Ctrl+J` — 打开 / 收起 AI 侧栏
- `⌘⇧J` / `Ctrl+Shift+J` — 编辑器内联 AI
- `⌘\` / `Ctrl+\` — 折叠 / 展开左侧栏
- `⌘,` / `Ctrl+,` — 打开设置

## 说明

- 目前桌面端主要在 Windows 上测过，macOS / Linux 已经配了 GitHub Actions 打包，欢迎试用和提 Issue。
- 想看代码结构可以先翻 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)，提 PR 前可以参考 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 协议

[MIT](./LICENSE)
