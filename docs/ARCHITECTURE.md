# Lumir Architecture Guide

This document gives contributors a quick map of **Lumir**'s codebase, core data model, storage layers, and runtime architecture.

---

## Core Design Principle: Single Source of Truth, Multiple Views

Every note or interactive widget in Lumir is stored **once** as a `Card` in a library (`Library`). Spatial workspaces — **Whiteboard**, **Mind Map**, **Kanban**, **PDF Annotation**, and **Assemble View** — do not copy card content; they hold lightweight `ViewItem` references (`ViewCardItem`, `ViewSectionItem`, `ViewNodeItem`) pointing back to `cardId`. Editing a card in any view updates every view referencing it immediately.

```
CrystalDb (single authoritative snapshot, schemaVersion = 5)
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
| `src/data/` | **Persistence & seed layer.** Repository abstraction (`repository.ts`), IndexedDB storage (`idb.ts`), sidecar binary/ink/PDF-text store (`assets.ts`), Tauri native Vault & WebDAV bridge (`tauriFs.ts`), frontmatter Markdown mirror generator (`markdownMirror.ts`), in-memory test repo (`memory.ts`), and interactive tutorial / scenario seeds (`seed.ts`, `seedLlm.ts`, `seedScenario.ts`). |
| `src/ai/` | **Controllable AI engine.** Companion chat orchestration (`companion.ts`), local retrieval across cards/views/PDF text (`retrieval.ts`), atomic proposal application & single-step undo (`apply.ts`), multi-provider adapter (`providers.ts`, `deepseek.ts`) for OpenAI / Claude / DeepSeek / Ollama, offline local fallback (`mock.ts`), inline editor AI (`inline.ts`), prompt presets (`prompts.ts`), and session history (`history.ts`). |
| `src/app/` | **Application state & shell.** Central React store with debounced persistence and undo/redo history (`store.tsx`), top-level layout (`App.tsx`), and event helpers (`events.ts`). |
| `src/components/` | **UI components grouped by feature:**<br>• `views/`: `BoardView.tsx` (Heptabase-style canvas + ink), `MindMapView.tsx` (XMind-style tree + style panel), `PdfView.tsx` (PDF rendering + stylus ink + region excerpt), `AssembleView.tsx`, `ViewWorkspace.tsx`<br>• `editor/`: BlockNote editor (`DocEditorSheet.tsx`), custom block specs (`schema.ts`, `CardRefSpecs.tsx`), bidirectional links (`BacklinksPanel.tsx`)<br>• `cards/`: Card rendering & interactive widgets (`VramCalculator`, `DecisionSimulator`, `FormulaCalculatorWidget`, `WeightedMatrixWidget`, `FlashcardDeckWidget`)<br>• `desktop/`, `nav/`, `header/`, `ink/`, `sheets/`, `me/`, `tags/`, `folders/`, `vault/`: Chrome, settings, Vault/WebDAV panel, and ink tools. |
| `src/lib/` | **Utilities.** Safe zero-`eval` formula evaluator (`safeFormula.ts`), Word `.docx` exporter (`docxExport.ts`), Markdown/image/PDF export (`share.ts`), PDF.js wrapper (`pdf.ts`), freehand stroke rendering (`ink.ts`), HEIC/image handling (`image.ts`), platform detection (`platform.ts`), clipboard & date helpers. |

### Native Desktop Backend (`src-tauri/src/`)

| File | Responsibility |
| --- | --- |
| `main.rs` / `lib.rs` | Tauri 2 application bootstrap and IPC command registration. |
| `vault.rs` | Local transparent Vault storage: atomic writes, hourly rotating backups (`.lumir/backups/`), Markdown mirror sync (`notes/**/*.md`), sidecar assets/annotations/PDF-text storage, and OS-config-dir isolation for machine-local AI credentials (`lumir-ai-prefs.json`). |
| `webdav.rs` | Incremental WebDAV sync (Nutstore / Nextcloud / Alist / Synology / RFC 4918): SHA-256 manifest diffing, safe conflict snapshotting, directional sidecar sync planning, and remote filename traversal protection. |

### Tests (`tests/`)

20 Vitest suites covering domain invariants, state ops, migrations, selectors, mind map layout, Heptabase board features, PDF ink & text retrieval, AI proposals, backlinks, assemble view, Vault Markdown mirroring, interactive widgets, and seed data, plus Rust unit tests in `src-tauri/src/{vault,webdav}.rs`.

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

In pure browser mode (`npm run dev`), Lumir runs completely offline using IndexedDB (`src/data/idb.ts` + `src/data/assets.ts`).

---

## Early Design Archive

Historical v1 product and design notes from the earliest prototype are archived in [docs/PRODUCT.md](PRODUCT.md) and [docs/DESIGN.md](DESIGN.md).
