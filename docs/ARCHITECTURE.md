# Lumir Architecture Guide

This document gives contributors a quick map of **Lumir**'s codebase, core data model, storage layers, and runtime architecture.

---

## Core Design Principle: Single Source of Truth, Multiple Views

Every note or interactive widget in Lumir is stored **once** as a `Card` in a library (`Library`). Spatial workspaces — **Whiteboard**, **Mind Map**, **Kanban**, **PDF Annotation**, and **Assemble View** — do not copy card content; they hold lightweight `ViewItem` references (`ViewCardItem`, `ViewSectionItem`, `ViewNodeItem`) pointing back to `cardId`. Editing a card in any view updates every view referencing it immediately.

```
Database Snapshot (single authoritative snapshot, schemaVersion = 5)
├── libraries[]     Folders + user libraries + system inbox (lib_inbox)
├── cards[]         NoteCard (BlockNote RichDoc + plain text) | InteractiveCard
├── views[]         board | mindmap | kanban | pdf (with viewport/edges/columns/style config)
├── viewItems[]     ViewCardItem | ViewSectionItem | ViewNodeItem
├── bindings[]      Links interactive widgets back to target document table blocks
└── prefs           Active workspace state & AI provider preferences
```

---

## Directory Overview

### Frontend (`src/`)

| Directory | Responsibility |
| --- | --- |
| `src/domain/` | **Pure, framework-free domain layer.** Types (`types.ts`), immutable state transitions (`ops.ts`), read projections (`selectors.ts`), structural integrity checks (`invariants.ts`), schema migration & normalization (`migrate.ts`), rich-text AST & Markdown conversion (`richdoc.ts`), mind map layout (`layout.ts`), fractional ordering (`order.ts`), and sequential document assembly (`assemble.ts`). |
| `src/data/` | **Persistence & seed layer.** Repository abstraction (`repository.ts`), IndexedDB storage (`idb.ts`), sidecar binary/ink/PDF-text store (`assets.ts`), Tauri native Vault & WebDAV bridge (`tauriFs.ts`), incremental frontmatter Markdown mirror diffing (`markdownMirror.ts`), in-memory test repo (`memory.ts`), and interactive tutorial / scenario seeds (`seed.ts`, `seedLlm.ts`, `seedScenario.ts`). |
| `src/ai/` | **Controllable AI engine.** Companion chat orchestration (`companion.ts`), local retrieval across cards/views/PDF text (`retrieval.ts`), atomic proposal application & single-step undo (`apply.ts`), multi-provider adapter (`providers.ts`, `deepseek.ts`) for OpenAI / Claude / DeepSeek / Ollama, offline local fallback (`mock.ts`), inline editor AI (`inline.ts`), prompt presets (`prompts.ts`), and session history (`history.ts`). |
| `src/mcp/` | **Live MCP tool & resource dispatcher.** Tool definitions & JSON Schemas (`tools.ts`), domain/UI execution layer (`executor.ts`), Tauri WebView event bridge (`bridge.ts`), and TypeScript contracts (`types.ts`). |
| `src/app/` | **Application state & shell.** Central React store with priority-debounced persistence, split Context channels (`AppActionsContext` / `AppDbContext` / `CaptureDraftContext` / `ToastContext`), and undo history (`store.tsx`), top-level lazy-loaded shell (`App.tsx`), progressive card stream (`StreamView.tsx`), and event helpers (`events.ts`). |
| `src/components/` | **UI components grouped by feature:**<br>• `views/`: `BoardView.tsx` (Heptabase-style canvas + ink), `MindMapView.tsx` (XMind-style tree + style panel), `KanbanView.tsx`, `PdfView.tsx` (PDF rendering + stylus ink + region excerpt), `AssembleView.tsx`, `ViewWorkspace.tsx`<br>• `editor/`: BlockNote editor (`DocEditorSheet.tsx`, `DocEditorHost.tsx`), custom block specs (`schema.ts`, `blocks.tsx`, `CardRefSpecs.tsx`), pure-view inline `#tag` ProseMirror decoration (`hashtagExtension.ts`), read-only renderer (`RichText.tsx`), and bidirectional links (`BacklinksPanel.tsx`)<br>• `cards/`: Card rendering & interactive widgets (`VramCalculator`, `DecisionSimulator`, `FormulaCalculatorWidget`, `WeightedMatrixWidget`, `FlashcardDeckWidget`)<br>• `desktop/`, `ink/`, `sheets/`, `me/`, `folders/`, `vault/`: Desktop shell (topbar / sidebar / right dock / statusbar / capture modal), settings, Vault/WebDAV panel, and ink tools. |
| `src/lib/` | **Utilities.** Safe zero-`eval` formula evaluator (`safeFormula.ts`), Word `.docx` exporter (`docxExport.ts`), Markdown/image/PDF export (`share.ts`), PDF.js wrapper (`pdf.ts`), freehand stroke rendering (`ink.ts`), HEIC/image handling (`image.ts`), platform detection (`platform.ts`), clipboard & date helpers. |

### Native Desktop Backend (`src-tauri/src/`)

| File | Responsibility |
| --- | --- |
| `main.rs` / `lib.rs` | Tauri 2 application bootstrap and IPC command registration. |
| `vault.rs` | Local transparent Vault storage: atomic writes, hourly rotating backups (`.lumir/backups/`), decoupled incremental Markdown mirror sync (`notes/**/*.md` via `vault_sync_markdown_mirrors`), sidecar assets/annotations/PDF-text storage, and OS-config-dir isolation for machine-local AI credentials (`lumir-ai-prefs.json`). |
| `webdav.rs` | Incremental WebDAV sync (Nutstore / Nextcloud / Alist / Synology / RFC 4918): SHA-256 manifest diffing, safe conflict snapshotting, directional sidecar sync planning, and remote filename traversal protection. |
| `mcp.rs` | Built-in localhost-only Streamable HTTP MCP server (`127.0.0.1:14410/mcp`): Host/Origin anti-DNS-rebinding checks, optional Bearer auth, session management, call audit log, and async Tauri Event ↔ command bridge to the live frontend store. Pair with `scripts/lumir-mcp-stdio.mjs` as an optional zero-dependency stdio → Streamable HTTP bridge for stdio-only MCP clients. |

### Tests (`tests/`)

29 Vitest suites (389 tests) covering domain invariants, state ops, migrations, selectors, mind map layout, Heptabase board features, PDF ink & text retrieval, AI proposals, backlinks, assemble view, Vault Markdown mirroring, interactive widgets, MCP server/bridge, chaos/property-based fuzzing (`chaos-fuzz.test.ts`), adversarial security (`security-adversarial.test.ts`), math rendering, card sections/references, and seed data, plus 19 Rust unit tests in `src-tauri/src/{vault,webdav,mcp}.rs`.

---

## Local Storage Layout (Tauri Vault Mode)

When a user binds a local Vault folder on desktop:

```text
<Vault>/
├── notes/                      # Human-readable YAML-frontmatter Markdown mirrors
│   └── <Library>/<Folder>/<Title>__<shortId>.md
└── .lumir/
    ├── db.json                 # Authoritative database snapshot (API keys stripped)
    ├── sync-state.json         # Local WebDAV sync cursor
    ├── backups/                # Hourly rotating db snapshots + conflict snapshots
    ├── assets/                 # Binary PDFs & images (<id>.bin + <id>.meta.json)
    ├── annotations/            # Per-page PDF ink strokes (<viewId>__<page>.json)
    └── pdf-text/               # Extracted per-page PDF text index for AI retrieval
```

Machine-local credentials are stored outside the Vault inside the OS application config directory:
- `lumir-vault.json` — active Vault path
- `lumir-ai-prefs.json` — local AI provider keys (never synced with the Vault folder)
- `lumir-webdav.json` — WebDAV server configuration
- `lumir-mcp.json` — MCP server port, enabled state, and optional Bearer token

In pure browser mode (`npm run dev`), Lumir runs completely offline using IndexedDB (`src/data/idb.ts` + `src/data/assets.ts`).

---

### Lightweight Inline `#Tags` (Zero Schema Overhead)

Lumir deliberately avoids a separate tag table or heavy tag-management modal:
- Tags are derived purely from inline `#tag` tokens in note text via `findHashtagMatches` / `extractHashtags` (`src/domain/selectors.ts`) and mirrored to YAML frontmatter (`tags: [...]`) when writing Markdown vault files (`src/data/markdownMirror.ts`).
- In the BlockNote editor, `createHashtagHighlightExtension` (`src/components/editor/hashtagExtension.ts`) applies non-destructive ProseMirror `Decoration.inline` styling without modifying document JSON, while `SuggestionMenuController` provides `#` autocomplete for existing tags (yielding immediately to Markdown `# ` / `##` headings).
- Read-only views (`RichText.tsx`, `CardView.tsx`, `CardRefSpecs.tsx`) render matching `.lumir-inline-tag` spans/buttons so clicking a tag (or `Ctrl/⌘+click` in edit mode, or typing `#` in `⌘K`) filters the card stream directly.

---

## Product & Design Docs

See [docs/PRODUCT.md](PRODUCT.md) for product positioning and principles, and [docs/DESIGN.md](DESIGN.md) for the desktop visual language, tokens, and interaction rules.
