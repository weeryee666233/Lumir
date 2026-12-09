<p align="left">
  <img src="./public/lumir-icon.svg" alt="Lumir" width="56" height="56" />
</p>

# Lumir

**From a spark of light to a living system.**  
*Local-first personal knowledge workspace — notes, whiteboards, mind maps, kanban, PDF ink annotation, transparent Markdown vaults & controllable AI.*

<p align="left">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Tauri-2.x-24C8D8?logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Local--First-Offline%20Ready-10B981" alt="Local-First" />
</p>

English | [简体中文](./README_ZH.md)

---

## Why Lumir?

1. **Write Once, Refract Everywhere**  
   Every card is stored once as a single source of truth. Mount the same card simultaneously across **Whiteboards, Mind Maps, Kanban boards, and PDF annotation excerpts**—edit anywhere and every view stays in sync.
2. **Spatial Thinking Meets Long-Form Writing**  
   Browse libraries on the left, think visually on a canvas or annotate a PDF in the center, and edit rich documents or talk to AI in the companion pane on the right (with wide-screen split mode `≥ 1240px`).
3. **Controllable, Cited AI (`⌘J`)**  
   **Lumir AI** grounds every answer in clickable `[[card:id]]` source citations. Structural edits—creating cards, triaging your inbox, organizing tags, or arranging whiteboards and mind maps—appear as **reviewable proposals** that apply atomically and undo in one click.
4. **Truly Local-First & Portable**  
   Works offline out of the box via IndexedDB or a native **Local Vault folder** (atomic JSON snapshots, hourly rotating backups, human-readable `notes/**/*.md` Markdown mirrors, and optional **WebDAV incremental sync**).

---

## Key Features

### Multi-View Knowledge Workspace
- **Card Stream & Daily Review**: Instant quick capture (`⌘N`), inline `#tags`, 12-week activity heatmap, inbox triage, library folders, and full-text global command search (`⌘K`).
- **Heptabase-Style Whiteboard**: Nested sections with magnetic drag-and-drop grouping, three card density modes (`folded` / `compact` / `full`), resizable card widths, item locking, handle-to-handle labeled Bezier edges, and world-space freehand ink layer.
- **XMind-Style Mind Map**: Multi-level trees, layout & style themes, rainbow tapered branches, node shapes/colors/markers, branch collapsing with hidden-descendant badges, and mounted cards per node.
- **Kanban Board**: Custom columns, dedicated todo columns with completion tracking (`doneAt`), and drag-and-drop triage.
- **Assemble View & Publishing Export**: Project any spatial view (mind map, whiteboard, kanban, or PDF) into a linear reading & drafting document; synthesize into a new long-form card or export to **Markdown**, **Word (`.docx`)**, **Image**, **PDF print**, or **JSON**.

### Rich Editor, Backlinks & Interactive Cards
- **BlockNote Rich Editor**: Headings, nested lists, checklists, quotes, callouts, code blocks, tables, images (including HEIC), inline pressure-sensitive **ink blocks**, and `[[card]]` bidirectional links + embedded card previews with an automatic **Backlinks Panel**.
- **Interactive Widget Cards**: Safe, zero-`eval` interactive cards including **Formula Calculators**, **Weighted Decision Matrices**, **Decision Simulators**, **VRAM Calculators**, and **Active Recall Flashcard Decks**, with live table write-back bindings.

### PDF Reading & Stylus Ink Annotation
- Import local PDFs up to **120 MB** offline via `pdfjs-dist` with lazy page rendering, page memory, zoom controls, and background text extraction for AI retrieval.
- Draw directly on pages with pen, highlighter, eraser, and stylus-only palm rejection; strokes are persisted per page in a sidecar store without bloating saves.
- **Region Excerpt to Card**: Marquee-select any PDF region (automatically compositing PDF pixels + ink strokes) into a page-anchored card ready for whiteboards, mind maps, and AI.

### Local Vault, Markdown Mirror & WebDAV Sync (Desktop)
- Bind any local folder as your **Lumir Vault** in Settings:
  - `.lumir/db.json` with atomic writes and 12 hourly rotating backups
  - `notes/<Library>/<Folder>/<Title>__<shortId>.md` kept continuously mirrored with YAML frontmatter for Obsidian / VS Code / Git
  - Sidecar storage for PDFs, images, ink strokes, and extracted PDF text
- **WebDAV Incremental Sync**: Compatible with Nutstore (坚果云), Nextcloud, Alist/OpenList, Synology NAS, and any RFC 4918 server, with SHA-256 manifest diffing and non-destructive conflict snapshots.
- **Isolated Credentials**: AI API keys are stored in the OS application config directory outside your Vault so they are never synced to cloud drives or WebDAV.

### Controllable Lumir AI
- **Context-Aware Companion (`⌘J`)**: Switch retrieval scope transparently (current context / selected cards / active library / entire vault) and `@`-mention cards, views, libraries, or `#tags`.
- **Inline Document AI (`⌘⇧J`)**: Rewrite selections, continue writing, summarize, extract todos, generate outlines, or translate directly inside the editor.
- **Multi-Provider + Offline Fallback**: Built-in zero-config local engine always works offline; optionally connect **OpenAI (or OpenAI-compatible / Ollama)**, **Claude**, or **DeepSeek** with automatic local fallback on network errors.

---

## Workspace Layout

```text
Top Bar (44px): Sidebar Toggle · Lumir · Command Search ⌘K · Companion · Lumir AI ⌘J · Settings · Quick Capture ⌘N
├ Left Sidebar (resizable / ⌘\): 12-week heatmap · All Notes / Inbox / Libraries / Tags / Daily Review · Library tree
├ Center Canvas: Card Stream · Library Overview · Whiteboard · Mind Map · Kanban · PDF Ink Reader · Assemble View
└ Right Companion (resizable / wide-screen split ≥ 1240px):
   ├ Companion Document Editor (+ Inline AI ⌘⇧J, Backlinks, Ink blocks)
   └ Lumir AI Chat (Scoped RAG + Cited Proposals + 1-click Undo)
Status Bar (28px): Save state · Local/Vault status · Active AI engine · Counts · Shortcut hints
```

---

## Quick Start

### Prerequisites
- **Node.js 20+** and `npm`
- **Rust toolchain** (`rustup` / `cargo`) and [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for native desktop builds

### Run Locally

```bash
npm install
npm run dev          # Web dev server at http://127.0.0.1:1440
npm run tauri:dev    # Native Tauri 2 desktop app
```

### Check, Test & Build

```bash
npm run check        # TypeScript type check
npm test             # Run Vitest suite (308 unit tests)
npm run build        # Type check + production web build → dist/
npm run tauri:build  # Build native desktop installer

# Rust backend unit tests
cd src-tauri && cargo test
```

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘K` / `Ctrl+K` | Global command palette & search (notes / views / tags / ask Lumir AI) |
| `⌘N` / `Ctrl+N` | Open Quick Capture modal (`⌘↵` save, `Enter` newline) |
| `⌘J` / `Ctrl+J` | Toggle Lumir AI companion panel |
| `⌘⇧J` / `Ctrl+Shift+J` | Open inline AI bar inside the document editor |
| `⌘\` / `Ctrl+\` | Toggle left sidebar |
| `⌘,` / `Ctrl+,` | Open Settings |
| `Esc` | Dismiss overlays / filters / multi-selection layer by layer |

---

## Tech Stack

- **Frontend**: React 19, TypeScript 5.9, Vite 7, Tailwind CSS v4, Mantine 9
- **Editor & Visuals**: BlockNote 0.57, `perfect-freehand`, `pdfjs-dist`, `docx`, `heic2any`
- **Desktop Shell**: Tauri 2 (Rust), `reqwest` (rustls), `sha2`, `serde`
- **Testing**: Vitest 3 + Rust `cargo test`

---

## Documentation & Contributing

- [Architecture Guide](./docs/ARCHITECTURE.md) — Data model, module map, and Vault storage layout
- [Contributing Guide](./CONTRIBUTING.md) — Development workflow, invariants, and PR checklist
- [Security Policy](./SECURITY.md) — Local credential model and vulnerability reporting
- [中文文档 (README_ZH.md)](./README_ZH.md)

> Note: Currently the in-app UI copy is primarily in Simplified Chinese; community PRs for i18n / English localization are very welcome!

---

## License

Released under the [MIT License](./LICENSE).
