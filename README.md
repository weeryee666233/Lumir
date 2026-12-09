<p align="left">
  <img src="./public/lumir-icon.svg" alt="Lumir" width="48" height="48" />
</p>

# Lumir

A local-first desktop note-taking and visual workspace built with React, TypeScript, BlockNote, and Tauri 2.

English | [简体中文](./README_ZH.md)

---

Most note apps make you pick a lane: either you write linear notes, or you draw on a whiteboard, or you annotate PDFs in a separate reader. I built Lumir so one note card can live in all of them at once without copying text around.

Edit a card in a whiteboard, a mind map, a kanban column, or beside a PDF page, and it updates everywhere else. Everything stays on your machine by default.

## What's inside

- **One card, multiple views** — Drop the same note card onto whiteboards (nested sections, labeled connections, freehand ink), mind maps (collapsible trees, custom node styles), and kanban boards (with checkbox todo columns).
- **Rich editor & links** — Built on BlockNote with headings, tables, code blocks, checklists, inline ink drawing blocks, `[[card]]` links, embedded card previews, and a backlinks panel.
- **PDF reader with ink & excerpts** — Open local PDFs up to 120 MB offline, mark them up with pen/highlighter/stylus, and marquee-select any region (PDF + ink together) into a card linked back to that page.
- **Assemble & export** — Turn a whiteboard, mind map, kanban, or PDF's excerpts into a single linear document, then export to Markdown, Word (`.docx`), image, PDF, or JSON.
- **Interactive cards** — Built-in calculators, weighted decision matrices, and flashcards (evaluated with a small parser, no `eval`).
- **Optional AI sidebar (`⌘J` / `Ctrl+J`)** — Works offline with a simple local fallback, or hook up OpenAI / Ollama / Claude / DeepSeek. Answers link back to your cards, and any edits (creating cards, tagging, organizing a board) show up as a diff/proposal you approve first—and can undo in one click.

## Where your data lives

- **Browser mode (`npm run dev`)**: Stored locally in IndexedDB.
- **Desktop Vault mode (Tauri)**: Point Lumir at any folder on your disk:
  - `.lumir/db.json` holds the full state, with hourly rotating backups in `.lumir/backups/`.
  - `notes/` mirrors every non-trashed card as plain Markdown with YAML frontmatter, so you can grep it, back it up with Git, or open it in Obsidian / VS Code.
  - PDFs, images, and ink strokes live as separate sidecar files under `.lumir/` so autosave stays fast.
  - **WebDAV sync** is built in (tested with Nutstore, Nextcloud, Alist, Synology, or any standard WebDAV server). If two devices edit at the same time, Lumir keeps your local copy and saves the remote version to `.lumir/backups/` instead of overwriting anything.
  - API keys are stored in your OS app config directory (`lumir-ai-prefs.json`), outside the Vault folder, so they won't accidentally sync to cloud drives.

## Running locally

You'll need **Node.js 20+**. If you want to run or package the native desktop app, you'll also need **Rust** and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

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

- `⌘K` / `Ctrl+K` — Search everything / command palette
- `⌘N` / `Ctrl+N` — Quick capture (`⌘↵` to save)
- `⌘J` / `Ctrl+J` — Toggle AI panel
- `⌘⇧J` / `Ctrl+Shift+J` — Inline AI bar inside the editor
- `⌘\` / `Ctrl+\` — Toggle sidebar
- `⌘,` / `Ctrl+,` — Settings

## Current status & notes

- The in-app UI is currently in Simplified Chinese. English i18n isn't wired up yet—PRs are very welcome if you'd like to help with that.
- Desktop builds have been tested mostly on Windows so far; macOS and Linux builds are set up in GitHub Actions and feedback/fixes are appreciated.
- See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) if you want a map of the codebase, or [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a PR.

## License

[MIT](./LICENSE)
