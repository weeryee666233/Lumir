# Lumir Monorepo Architecture Guide

This document describes the unified **Lumir Monorepo** architecture powering both **Lumir Desktop** (Tauri 2 + React + MCP) and **Lumir Mobile** (Capacitor 8 + Android + React) from a single shared kernel (`@lumir/core`).

---

## 1. Monorepo Topology (pnpm Workspaces)

Following the standard multi-platform TypeScript monorepo pattern (`packages/*` + `apps/*`):

```text
Lumir/
├── packages/
│   ├── core/                          # @lumir/core — Pure Domain, AI & Utilities (framework-free)
│   │   └── src/
│   │       ├── domain/                # Schema v5 sliced by bounded context:
│   │       │                          # model/* (7), ops/* (14), richdoc/* (3), migrate/* (5),
│   │       │                          # selectors, invariants, syncMerge, layout, dbIndex, searchIndex
│   │       ├── extensions/            # Isolated extension domain engines (atlas, research, fsrs, etc.)
│   │       ├── ai/                    # Companion (types/tools/sanitizer/localEngine/orchestrator),
│   │       │                          # embeddings, retrieval, providers, inline AI, apply
│   │       ├── data/                  # Low-level repository contracts, IDB v5, assets, markdownMirror, seeds
│   │       ├── lib/                   # Pure utilities: id, date, math, ink, image, pdf, lumirArchive, shareFormat
│   │       └── i18n/                  # Pure EN/ZH locale helpers & dictionaries
│   │
│   ├── storage/                       # @lumir/storage — Storage Ports, PersistenceService & Drivers
│   │   └── src/                       # ports, kv (KeyValueStore / LocalStateStore), memory, indexedDb,
│   │                                  # persistence (hydrate/debounce/flush), cardHistory, services DI container
│   │
│   ├── sync/                          # @lumir/sync — Unified Cross-Platform Sync Layer
│   │   └── src/                       # protocol (WebDAV/S3 configs, presets, manifest, file plans),
│   │                                  # http (SSRF guards, retry, gzip), s3 (AWS SigV4), engine, SyncCoordinator
│   │
│   ├── app-core/                      # @lumir/app-core — Framework-Free Zustand Kernel & Domain Commands
│   │   └── src/                       # kernel (Zustand Vanilla DB/Undo/Saving), commands/* (120+ shared actions),
│   │                                  # selectors (resolveNavContext), memory (headingFold / scroll)
│   │
│   ├── ui/                            # @lumir/ui — Shared React UI Primitives & Hooks
│   │   └── src/                       # primitives, Icon (superset), BrandMark, MathFormula, InkCanvas,
│   │                                  # ViewIcon, useScrollMemory, usePinchZoom
│   │
│   ├── editor/                        # @lumir/editor — Shared BlockNote / ProseMirror Extensions & Hooks
│   │   └── src/                       # mathExtension, markdownEnhancementsExtension, hashtagExtension,
│   │                                  # editorHelpers, useEditorPaste, useEditorExternalSync
│   │
│   └── views/                         # @lumir/views — Shared Spatial View Subsystems & DOCX Builder
│       └── src/                       # MindMapStylePanel, BoardInkLayer, BoardMinimap, docxBuilder
│
├── apps/
│   ├── desktop/                       # @lumir/desktop — React + Vite + Tauri 2 + Rust + MCP
│   │   ├── src/                       # Desktop workbench shell, UI store, narrow Tauri adapters
│   │   │                              # (tauriVault / tauriSync / tauriHttp), MCP dispatcher
│   │   ├── src-tauri/                 # Rust backend: vault.rs, webdav.rs, s3.rs, mcp.rs, web_clipper.rs
│   │   ├── scripts/                   # lumir-mcp-stdio.mjs (stdio → Streamable HTTP MCP bridge)
│   │   └── tests/                     # 42 Vitest suites (desktop integration, MCP, Vault, storage/sync, app-core, core)
│   │
│   └── mobile/                        # @lumir/mobile — React + Vite + Capacitor 8 + Android
│       ├── src/                       # Mobile three-tab shell, UI store, Capacitor HTTP transport (capacitorHttp)
│       ├── android/                   # Native Android project (MainActivity, WebDavPlugin, WebFetchPlugin, SystemChrome)
│       ├── resources/                 # Android adaptive icons & splash assets
│       ├── scripts/                   # Playwright visual verification scripts (verify*.mjs)
│       └── tests/                     # 41 Vitest suites (mobile S3/WebDAV interop, cross-platform sync, app-core, core)
│
├── deploy/self-hosted-sync/           # Docker Compose (dufs WebDAV, MinIO S3) & Cloudflare Worker templates
├── docs/                              # Unified documentation hub (+ desktop/ and mobile/ subfolders)
├── AGENTS.md                          # Dual-platform engineering & synchronization contract
├── pnpm-workspace.yaml                # Workspace definition
└── tsconfig.base.json                 # Shared strict TypeScript base configuration
```

### Dependency Direction (Strict DAG)

```text
apps/desktop (@lumir/desktop) ──┐
                                ├──► @lumir/views ──► @lumir/ui ──────┐
apps/mobile  (@lumir/mobile)  ──┤                                      ├──► @lumir/storage ──► @lumir/core
                                ├──► @lumir/editor ───────────────────┼──► @lumir/core
                                └──► @lumir/app-core ──► @lumir/sync ─┘
```

- `packages/core`, `packages/storage`, `packages/sync`, and `packages/app-core` have **zero** React, BlockNote, Tauri, or Capacitor imports.
- `packages/ui`, `packages/editor`, and `packages/views` share React/BlockNote/spatial components cleanly across Desktop and Mobile without app-specific store coupling.
- All workspace packages are consumed as JIT TypeScript packages (`workspace:*`) with instant HMR and zero intermediate build step.

---

## 2. Core Data Model: Single Source of Truth, Multiple Views

Every note or interactive widget in Lumir is stored **once** as a `Card` in a `Library` (with optional one-level `Folder`). Spatial workspaces — **Whiteboard**, **Mind Map**, **Kanban**, **PDF Annotation**, **Knowledge Atlas**, **Knowledge Graph**, and **Assemble View** — hold lightweight references (`ViewItem`) pointing back to `cardId`.

```text
CrystalDb Snapshot (authoritative snapshot, schemaVersion = 5, IndexedDB v5)
├── libraries[]     User libraries (with folders[]) + system inbox (lib_inbox)
├── cards[]         NoteCard (BlockNote RichDoc + plain text + properties + FSRS) | InteractiveCard
├── views[]         board | mindmap | kanban | pdf (viewport, edges, columns, style config)
├── viewItems[]     ViewCardItem | ViewSectionItem | ViewNodeItem
├── bindings[]      Links interactive widgets back to target document table blocks
└── prefs           Portable preferences (synced across devices) + device-local UI/AI preferences
```

---

## 3. Platform Shells & Native Backends

### Desktop (`apps/desktop`)
- **Frontend**: Multi-pane desktop workbench (`DesktopTopbar`, `DesktopSidebar`, `WorkspaceTabBar`, `DesktopRightDock`, `DesktopStatusbar`), split panes, Side-Peek editor, and keyboard-first shortcuts (`⌘N`, `⌘K`, `⌘J`, `⌘\`, `⌘,`).
- **Tauri 2 Rust Backend (`apps/desktop/src-tauri/src/`)**:
  - `vault.rs`: Local transparent Vault folder (`.lumir/db.json`, hourly `.lumir/backups/`, decoupled `notes/**/*.md` YAML-frontmatter mirror, sidecar `assets/` / `annotations/` / `pdf-text/`). Machine-local credentials live outside the Vault in OS config dir (`lumir-vault.json`, `lumir-ai-prefs.json`, `lumir-webdav.json`, `lumir-mcp.json`).
  - `webdav.rs` & `s3.rs`: Incremental WebDAV & S3 sync with gzip compression, SHA-256 manifest diffing, path-traversal protection, and entity-level 3-way merge (`mergeCrystalDb`).
  - `mcp.rs`: Localhost-only Streamable HTTP MCP server (`127.0.0.1:14410/mcp`) with Host/Origin checks, optional Bearer auth, audit log, and live WebView IPC bridge (`apps/desktop/src/mcp/`). Paired with `apps/desktop/scripts/lumir-mcp-stdio.mjs`.
  - `web_clipper.rs`: Native HTTP fetch helper for clipping web pages without browser CORS limits.

### Mobile (`apps/mobile`)
- **Frontend**: Mobile-first three-tab shell (`Cards / Views / Me`), vault bottom sheet, folder bar, swipe-left card actions, edge-swipe back, touch pinch-zoom (`usePinchZoom`), and responsive tablet Side-Peek.
- **Capacitor 8 Android Shell (`apps/mobile/android/`)**:
  - `MainActivity.java`: Edge-to-Edge WindowInsetsCompat safe-area synchronization (`--safe-area-inset-*`) for Android 15+/16.
  - `WebDavPlugin.java`: Native Android WebDAV HTTP client bypassing WebView CORS restrictions, fully protocol-compatible with Desktop `webdav.rs` (manifest + gzip + sidecar sync).
  - `SystemChromePlugin.java`: Dynamic status/navigation bar theme styling matching Lumir's light/warm/dark themes.
  - `@capacitor/filesystem` + `@capacitor/share`: Native Cache file export and Android system share sheet (`apps/mobile/src/lib/share.ts`).

---

## 4. Cross-Platform Sync Architecture (Desktop ↔ Mobile)

Both platforms interoperate seamlessly through three lossless sync channels:
1. **WebDAV Incremental Sync** (Nutstore / Nextcloud / Alist / Synology / self-hosted `dufs`): Shared manifest schema, optional gzip (`db.json.gz`), sidecar delta sync (`assets/`, `annotations/`, `pdf-text/`), and entity-level 3-way auto-merge (`@lumir/core/domain/syncMerge`).
2. **S3-Compatible Object Sync** (Cloudflare R2 / AWS S3 / MinIO / Aliyun OSS): Signature V4 requests from Rust (`s3.rs`) on Desktop and Web Crypto (`mobileS3.ts`) on Mobile using the identical bucket layout and 3-way merge engine.
3. **`.lumir` Lossless Archive**: Self-contained ZIP bundle (`@lumir/core/lib/lumirArchive`) containing `db.json` (API keys stripped) plus all PDFs, images, ink strokes, and PDF text indices for offline transfer between Desktop and Mobile.

---

## 5. Local Storage Layout

### Desktop Tauri Vault Mode
```text
<Vault>/
├── notes/                      # Human-readable YAML-frontmatter Markdown mirrors
│   └── <Library>/<Folder>/<Title>__<shortId>.md
└── .lumir/
    ├── db.json                 # Authoritative database snapshot (API keys stripped)
    ├── sync-state.json         # Sync cursor
    ├── backups/                # Hourly rotating db snapshots + conflict snapshots
    ├── assets/                 # Binary PDFs & images (<id>.bin + <id>.meta.json)
    ├── annotations/            # Per-page PDF & board ink strokes (<viewId>__<page>.json)
    └── pdf-text/               # Extracted per-page PDF text index for AI retrieval
```

### Browser & Mobile Mode (IndexedDB v5)
- Core atomic stores: `meta`, `libraries`, `views`, `viewItems`, `cards`, `bindings`
- Sidecar incremental stores: `assets`, `annotations`, `pdfTexts`, `syncBackups` (stores `__sync-base__.json` for 3-way merge)

---

## 6. Verification & Quality Gates

- **Type Checking**: `pnpm check` validates `@lumir/core`, `@lumir/desktop`, and `@lumir/mobile` under strict TypeScript 5.9.
- **Unit & Interop Tests**: `pnpm test` runs 73 Vitest suites (900+ tests) across Desktop and Mobile, including 2,000-step chaos fuzzing, 10,000-card O(1)/BM25 benchmarks, adversarial security tests, MCP server dispatch tests, and Desktop ↔ Mobile WebDAV/S3 sync interop tests.
- **Rust Tests**: `pnpm test:rust` runs unit tests in `apps/desktop/src-tauri/src/{vault,webdav,s3,mcp,web_clipper}.rs`.
- **Production Builds**: `pnpm build` builds both Vite production bundles (`apps/desktop/dist` & `apps/mobile/dist`).
