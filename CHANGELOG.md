# Changelog

All notable changes to **Lumir** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
