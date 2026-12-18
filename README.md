<p align="left">
  <img src="./public/lumir-icon.svg" alt="Lumir" width="48" height="48" />
</p>

# Lumir

A local-first desktop workspace built around two habits: **capturing thoughts with zero friction**, and **reorganizing them whenever you actually need to**.

[![CI](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml/badge.svg)](https://github.com/weeryee666233/Lumir/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/weeryee666233/Lumir?include_prereleases&label=release)](https://github.com/weeryee666233/Lumir/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

English | [简体中文](./README_ZH.md)

<p align="center">
  <img src="./docs/images/board.png" alt="Lumir whiteboard workspace with nested sections and labeled connections" width="100%" />
</p>

---

## The idea behind Lumir

Most note apps force you to organize *while* you're writing—pick a folder, name the page, choose a template—which is the fastest way to lose a thought. On the flip side, tools that make quick capture easy usually turn into a flat pile of notes that's painful to make sense of later.

Lumir splits those two steps cleanly:

1. **Capture first, think about structure later**  
   Hit `⌘N` / `Ctrl+N` from anywhere, jot a line, hit `⌘↵`, and get back to what you were doing. No folders or titles required—just drop it in the inbox or timeline, tag inline with `#tag` if you feel like it, or grab a snippet straight off a PDF page with your pen annotations attached.

<p align="center">
  <img src="./docs/images/quick-capture.png" alt="Quick capture modal over the note timeline" width="100%" />
</p>

2. **Reorganize freely without touching the original note**  
   When you're ready to make sense of your notes, pull the same cards into a whiteboard (nested sections, labeled links, freehand ink), hang them on mind map branches, sort them in a kanban board, or ask the AI sidebar to suggest tags, filing, and layouts. Every card is stored once—so you can reshape the structure as many times as you want without duplicating text, and when a board or mind map clicks into place, assemble it into a linear doc in one click.

<p align="center">
  <img src="./docs/images/mindmap.png" alt="Mind map view with rainbow branches and mounted cards" width="100%" />
</p>

<p align="center">
  <img src="./docs/images/split-ai.png" alt="Wide-screen split view with whiteboard, BlockNote editor, backlinks, and Lumir AI" width="100%" />
</p>

## What's inside

- **Fast, frictionless capture** — Centered quick-capture popup (`⌘N`), inbox for unsorted fragments, inline `#tags`, 12-week activity heatmap, and instant full-text search (`⌘K`).
- **Flexible reorganizing across views** — Reuse the exact same card across whiteboards (nested sections, magnetic grouping, labeled edges, freehand ink), mind maps (collapsible trees, custom styles), and kanban boards (with checkbox todo columns). Edit once, updated everywhere.
- **PDF reading & excerpting** — Open local PDFs up to 120 MB offline, write directly on pages with pen/highlighter/stylus, and marquee-select any region (PDF + ink together) into a page-linked card ready to be organized alongside your notes.
- **Rich editor & backlinks** — Built on BlockNote with tables, code blocks, checklists, inline ink drawing blocks, `[[card]]` links, embedded card previews, and a backlinks panel.
- **Assemble & export** — Once your notes are arranged in a whiteboard, mind map, kanban, or PDF, project them in order into a single readable draft and export to Markdown, Word (`.docx`), image, PDF, or JSON.
- **Interactive cards** — Built-in calculators, weighted decision matrices, and flashcards (using a small expression parser, no `eval`).
- **AI that helps you organize (`⌘J` / `Ctrl+J`)** — Works offline with a built-in local fallback, or connect OpenAI / Ollama / Claude / DeepSeek. Good for triaging an inbox, cleaning up tags, or drafting a whiteboard/mind map layout. Answers cite your cards, and every structural change comes as a proposal you approve first—and can undo in one click.
- **Built-in MCP Server (External Agent Control)** — Desktop builds embed a localhost-only Streamable HTTP MCP server (`http://127.0.0.1:14410/mcp`, configurable in Settings → MCP with optional Bearer token auth), letting external AI agents such as Antigravity, Cursor, and Claude Code search, read/write notes, read PDF text, build whiteboards/mind maps/kanbans, and control live UI navigation (all mutations remain undoable via `⌘Z` / `Ctrl+Z`). A zero-dependency stdio bridge (`scripts/lumir-mcp-stdio.mjs`) is also included for stdio-only MCP clients such as Claude Desktop.

## Where your data lives

- **Browser mode (`npm run dev`)**: Stored locally in IndexedDB.
- **Desktop Vault mode (Tauri)**: Point Lumir at any folder on your disk:
  - `.lumir/db.json` holds the full state, with hourly rotating backups in `.lumir/backups/`.
  - `notes/` mirrors every non-trashed card as plain Markdown with YAML frontmatter, so you can grep it, back it up with Git, or open it in Obsidian / VS Code.
  - PDFs, images, and ink strokes live as separate sidecar files under `.lumir/` so autosave stays fast.
  - **WebDAV sync** is built in (Nutstore, Nextcloud, Alist, Synology, or any standard WebDAV server). If two devices edit at once, Lumir keeps your local copy and saves the remote snapshot to `.lumir/backups/` instead of overwriting anything.
  - API keys are stored in your OS app config directory (`lumir-ai-prefs.json`), outside the Vault folder, so they won't accidentally sync to cloud drives.

## Running locally

You'll need **Node.js 20+**. To run or build the native desktop app, you'll also need **Rust** and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run dev          # Web app on http://127.0.0.1:1440
npm run tauri:dev    # Desktop app (Tauri 2)
```

Tests and builds:

```bash
npm run check        # TypeScript check
npm test             # Vitest unit tests
npm run build        # Web production build
npm run tauri:build  # Native desktop installer

cd src-tauri && cargo test
```

## Shortcuts

- `⌘N` / `Ctrl+N` — Quick capture (`⌘↵` to save)
- `⌘K` / `Ctrl+K` — Search everything / command palette
- `⌘J` / `Ctrl+J` — Toggle AI panel
- `⌘⇧J` / `Ctrl+Shift+J` — Inline AI bar inside the editor
- `⌘\` / `Ctrl+\` — Toggle sidebar
- `⌘,` / `Ctrl+,` — Settings

## Roadmap

- [ ] English UI localization (i18n) — currently the in-app copy is Simplified Chinese; PRs are very welcome
- [ ] OS keychain storage for AI API keys and WebDAV passwords
- [ ] Two-way sync when editing mirrored Markdown files externally
- [ ] macOS & Linux desktop QA (currently tested mostly on Windows; cross-platform builds run via GitHub Actions)

## Docs & Contributing

- [Architecture Guide](./docs/ARCHITECTURE.md) — data model, module layout, and Vault file format
- [Contributing](./CONTRIBUTING.md) — dev workflow and PR checklist
- [Changelog](./CHANGELOG.md) — release history
- [Security Policy](./SECURITY.md) — local credential model and vulnerability reporting

## License

[MIT](./LICENSE)
