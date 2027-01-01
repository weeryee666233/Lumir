# AGENTS.md — Lumir Monorepo Engineering & Dual-Platform Sync Rules

This repository is a **pnpm workspace monorepo** unifying **Lumir Desktop** (Tauri 2 + React + MCP) and **Lumir Mobile** (Capacitor 8 + Android + React) around a single framework-free shared kernel (`@lumir/core`).

Every contributor and AI agent working in this repository **MUST** follow these architectural boundaries and dual-platform synchronization rules.

---

## 1. Repository Layout (Standard Monorepo)

```text
├── packages/
│   └── core/                  # @lumir/core — Single Source of Truth (ZERO React/Tauri/Capacitor deps)
│       └── src/
│           ├── domain/        # Schema v5 types, ops, selectors, invariants, migrate, syncMerge, richdoc, layout, etc.
│           ├── ai/            # Companion AI, embeddings, retrieval, gardener, providers, prompts, apply
│           ├── data/          # repository, idb (v5), assets, cardHistory, markdownMirror, seedLlm, seedScenario
│           ├── lib/           # Pure utilities: id, date, clipboard, math, safeFormula, ink, image, pdf, platform,
│           │                  # lumirArchive, markdownImport, mermaidRender, shareFormat
│           └── i18n/          # Shared pure i18n helpers & dictionaries
│
├── apps/
│   ├── desktop/               # @lumir/desktop — React + Vite + Tauri 2 (src-tauri/) + Built-in MCP Server
│   └── mobile/                # @lumir/mobile  — React + Vite + Capacitor 8 (android/)
│
├── deploy/                    # Shared self-hosted sync templates (WebDAV/dufs, S3/MinIO, Cloudflare Worker)
└── docs/                      # Unified documentation hub (ARCHITECTURE, PRODUCT, DESIGN, DUAL_PLATFORM_SYNC, desktop/, mobile/)
```

---

## 2. Mandatory Dual-Platform Sync Rules

**Rule #1 — Shared Logic Goes in `packages/core` First (Single Source of Truth)**
- Never duplicate domain models, state ops, selectors, schema migrations, sync merge logic, AI logic, or pure formatting utilities inside `apps/desktop/src/` or `apps/mobile/src/`.
- Always implement or update pure logic in `packages/core/src/*` and import it via `@lumir/core/<subpath>` from both apps.
- Inside `packages/core/src/*`, use relative imports only (`../domain/types`, `../lib/date`). Never import React, `@tauri-apps/*`, `@capacitor/*`, or app-specific `@/` paths inside `packages/core`.

**Rule #2 — Synchronized Feature & UI Changes Across Both Platforms**
Whenever you add, modify, or fix a user-facing capability (new view, editor feature, sync protocol change, settings option, AI tool, keyboard/gesture shortcut, schema field, or bug fix):
1. **Core layer (`packages/core`)**: Update types, `ops.ts`, `selectors.ts`, `migrate.ts`, `invariants.ts`, `syncMerge.ts`, and AI/lib modules once.
2. **Desktop (`apps/desktop`)**: Wire store actions, desktop UI components, and (if applicable) MCP tools (`src/mcp/`) / Tauri commands (`src-tauri/src/`).
3. **Mobile (`apps/mobile`)**: Wire corresponding store actions, mobile-adapted UI components (touch/sheet/three-tab ergonomics), and (if applicable) Capacitor / Android plugins (`android/app/src/main/java/com/lumir/mobile/`).
4. **Explicit Platform-Only Exceptions**: Only skip the other platform when a feature is inherently platform-exclusive (e.g., Tauri local folder Vault / localhost MCP server on desktop; Capacitor Android `SystemBars` / `WebDavPlugin` / bottom gesture navigation on mobile). Document any intentional divergence in `docs/DUAL_PLATFORM_SYNC.md`.

**Rule #3 — Cross-Platform Data & Sync Compatibility**
- Both platforms share **Schema v5** (`CrystalDb`), **IndexedDB v5**, `.lumir` lossless archives, WebDAV incremental sync, and S3 sync (`mergeCrystalDb` 3-way merge).
- Any new field added to `Prefs` must explicitly be classified in `packages/core/src/domain/syncMerge.ts` as either `PORTABLE_PREF_KEYS` (synced across Desktop ↔ Mobile) or `LOCAL_ONLY_PREF_KEYS` (kept device-local, e.g. API keys, navigation position, window/layout state).
- Any new field on `Card`, `Library`, `WorkspaceView`, or `ViewItem` must be normalized in `migrate.ts` and validated in `invariants.ts` so older snapshots from either platform load losslessly.

---

## 3. Mandatory Verification Before Completing Any Task

Run all checks from the monorepo root before finishing:

```bash
pnpm check          # TypeScript check across @lumir/core, @lumir/desktop, and @lumir/mobile
pnpm test           # Vitest suites across both @lumir/desktop and @lumir/mobile
pnpm build          # Production Vite builds for both @lumir/desktop and @lumir/mobile
```

When native backends are touched:
- Desktop Rust (`apps/desktop/src-tauri/`): `pnpm test:rust` (runs `cargo test`)
- Mobile Android (`apps/mobile/android/` or Capacitor config): `pnpm android:sync` (and `pnpm android:apk` when JDK/Android SDK is available)

---

## 4. Quick Command Reference

| Task | Command |
| --- | --- |
| Desktop dev server (`:1440`) | `pnpm dev:desktop` |
| Mobile dev server (`:1430`) | `pnpm dev:mobile` |
| Tauri desktop window | `pnpm tauri:dev` |
| Type check all workspaces | `pnpm check` |
| Unit tests (desktop + mobile) | `pnpm test` |
| Rust backend tests | `pnpm test:rust` |
| Build all frontends | `pnpm build` |
| Sync mobile web build to Android | `pnpm android:sync` |
| Build Android debug APK | `pnpm android:apk` |

---

## 5. Continuous Learning (User-Directed Only)

- **Only** distill and record rules, preferences, or lessons that come directly from the **user's explicit instructions, corrections, or feedback**.
- Do **NOT** autonomously invent, speculate, or append self-generated lessons without user instruction.
- Keep each entry to 1–2 concise, actionable lines under **User-Directed Rules & Lessons** below, and update or remove entries when superseded by newer user instructions.

### User-Directed Rules & Lessons

<!-- Append concise rules distilled strictly from explicit user instructions or corrections. -->
