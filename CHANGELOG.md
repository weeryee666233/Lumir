# Changelog

All notable changes to **Lumir** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0] - 2026-12-17

### Added
- **Built-in Local MCP Server & Stdio Bridge**: Added an embedded localhost-only Streamable HTTP MCP server (`src-tauri/src/mcp.rs`, default `http://127.0.0.1:14410/mcp`) with 32 live tools, 4 resources, and 3 resource templates (`src/mcp/`), `Host`/`Origin` anti-DNS-rebinding checks, optional Bearer token authentication, call audit logging, Settings → MCP configuration panel (`McpSettingsPanel.tsx`), and a zero-dependency stdio bridge (`scripts/lumir-mcp-stdio.mjs`) for external agents (Antigravity, Cursor, Claude Code, Claude Desktop). All mutations remain undoable via `⌘Z` / `Ctrl+Z`.
- **Frameless Desktop Topbar & Sidebar Card Tree**: Added custom frameless desktop titlebar (`decorations: false` with native window controls and drag region in `DesktopTopbar.tsx`), plus direct note/card browsing, filtering, pinning order, and drag-and-drop moving inside the left sidebar library tree (`DesktopSidebar.tsx`).
- **Expanded Verification Suites**: Added adversarial security (`tests/security-adversarial.test.ts`), chaos/property-based fuzzing (`tests/chaos-fuzz.test.ts`, 2,000+ randomized mutations), and MCP (`tests/mcp.test.ts`) test suites, expanding coverage to 29 Vitest suites (389 tests) and 19 Rust unit tests.

### Changed
- **Editor & Reference Polishing**: Refined BlockNote inline `[[card]]` link ↔ embedded preview toggling, block/section partial reference scopes (`CardRefSpecs.tsx`), rich-doc serialization/normalization (`DocEditorSheet.tsx`, `richdoc.ts`), and KaTeX math rendering (`MathSpecs.tsx`, `lib/math.ts`).
- **Workspace & View Stability**: Improved `ViewWorkspace`, `GraphView`, `MindMapView` / `MindMapStylePanel`, `BoardView` / `BoardInkLayer`, `KanbanView`, `PdfView`, `DesktopRightDock`, and `DesktopStatusbar` stability and interactions.
- **AI Adapter Hardening**: Updated AI provider adapters (`providers.ts`, `deepseek.ts`) with Anthropic first-message normalization, metadata-host SSRF blocking, improved interactive card payload parsing, and localStorage quota-degradation fallback in `history.ts`.

### Fixed & Hardened
- **Vault & WebDAV Security**: Added cloud metadata/link-local SSRF blocking in WebDAV sync (`webdav.rs`), stricter Vault path traversal / Windows ADS / bare-drive validation, safe case-only rename handling in Markdown mirror sync, numeric hour-bucket sorting for rotating backups, and `vault_clear_sidecars` preserving `db.json` and `notes/` (`vault.rs`).
- **XSS, Prototype Pollution & Archive Validation**: Hardened formula evaluation against prototype pollution (`safeFormula.ts`, `customCardTemplates.ts`), enforced strict `data:` MIME allowlist in `RichText.tsx` (`safeFileHref`), and tightened `.lumir` archive/ZIP parsing validation (`lumirArchive.ts`).

## [2.0.0] - 2026-12-13

### Added
- **Lumir 2.0 Desktop Workbench**: Redesigned desktop workspace around a single-source-of-truth `WorkspaceRoute` with browser-style back/forward navigation history, unified 40px global topbar with breadcrumb and `TopbarSlot`, Start page (`StartView`), dedicated Inbox triage view (`InboxView`), and unified Library Hub (`LibraryHubView`) combining Notes, Spatial Views, and Assets/Widgets.
- **Unified Right Companion Dock & Full-Page AI Workbench**: Context-aware right dock (`DesktopRightDock`) unifying side preview, outline/backlinks inspector (`InspectorInfoPane`), and Lumir AI, plus a synced dual-mode full-page AI workspace sharing the same session history.
- **Knowledge Graph & Optional Extensions**: Interactive Knowledge Graph (`GraphView`) and modular optional extensions (Daily Review, Knowledge Graph, Custom Card Studio) toggleable in Settings, with Trash unified into Settings.
- **Math Formulas, Card Sections & `.lumir` Archives**: KaTeX inline & block math rendering in the BlockNote editor, reusable card sections/references, heading fold memory, Custom Card Studio (`CustomCardStudioView`), and portable `.lumir` archive import/export.
- **10,000-Card O(1) Indexing & BM25 Search**: Dedicated in-memory index (`dbIndex`) and incremental BM25 search engine (`searchIndex`) for fast lookups, cached backlinks, and instant global search.

### Changed
- **Performance & Vault Sync**: Split React store contexts for lower re-render overhead, added incremental Markdown mirror deltas in the Tauri Vault backend, improved WebDAV sync reliability, and introduced inline `#tags` editing.
- **Interaction Consistency**: Standardized card opening behavior across lists, search, and canvases, streamlined multi-select actions, and consolidated duplicate navigation/AI controls.

## [1.0.0] - 2026-12-09

### Added
- **Frictionless Capture**: Centered quick-capture modal (`⌘N` / `Ctrl+N`), unsorted inbox, inline `#tags`, 12-week activity heatmap, daily review, and full-text global command search (`⌘K` / `Ctrl+K`).
- **Multi-View Reorganizing**: Single-source-of-truth cards shared across Heptabase-style whiteboards (nested sections, magnetic grouping, card density modes, locking, labeled Bezier edges, freehand ink), XMind-style mind maps (rainbow tapered branches, custom shapes/colors/markers, collapsible subtrees), and kanban boards (with checkbox todo columns).
- **Rich Editor & Backlinks**: BlockNote editor with inline pressure-sensitive ink blocks, `[[card]]` links, embedded card previews, and an automatic backlinks panel.
- **PDF Reader & Ink Excerpts**: Offline local PDF viewer (up to 120 MB) with pen/highlighter/stylus annotations, marquee region excerpts composited with ink, and background text extraction for AI search.
- **Assemble & Export**: Sequential linear assembly of any whiteboard, mind map, kanban, or PDF view, plus export to Markdown, Word (`.docx`), image, PDF print, and JSON backup.
- **Interactive Cards**: Built-in VRAM calculator, decision simulator, custom formula calculator (zero-`eval` expression parser), weighted decision matrix, and active-recall flashcards.
- **Controllable Lumir AI**: Offline local engine + optional OpenAI / Ollama / Claude / DeepSeek integration, card-cited answers, reviewable proposals with single-step undo, and inline editor AI (`⌘⇧J`).
- **Tauri 2 Desktop Vault & WebDAV Sync**: Local Vault folder with atomic writes, hourly rotating backups, YAML-frontmatter Markdown mirrors (`notes/**/*.md`), isolated machine-local AI credentials (`lumir-ai-prefs.json`), and incremental WebDAV sync with conflict snapshotting.
