# Contributing to Lumir

Thank you for your interest in contributing to **Lumir**! Every bug report, feature idea, documentation improvement, and pull request is welcome.

## Development Setup

### Prerequisites

- **Node.js** 20+ (LTS recommended) and `npm`
- **Rust** toolchain (`rustup` / `cargo`) — only required if you run or modify the Tauri desktop shell (`src-tauri/`)
- Platform system libraries required by [Tauri 2](https://v2.tauri.app/start/prerequisites/) (WebView2 on Windows, Xcode Command Line Tools on macOS, WebKitGTK/libayatana-appindicator on Linux)

### Local Commands

```bash
npm install          # Install frontend dependencies
npm run dev          # Start web dev server at http://127.0.0.1:1440
npm run tauri:dev    # Start the native Tauri 2 desktop window
npm run check        # Run TypeScript type check (tsc --noEmit)
npm test             # Run Vitest unit tests
npm run build        # Type check + production bundle
```

For Rust backend tests:

```bash
cd src-tauri
cargo test
```

## Coding Guidelines

1. **Preserve Domain Invariants**: Any state mutation in `src/domain/ops.ts` or migration in `src/domain/migrate.ts` must keep `checkInvariants(db)` returning an empty array (`[]`). Add unit tests in `tests/` whenever you add or change domain operations.
2. **Local-First & Offline-Safe**: Core editing, search, views, PDF reading, and the local fallback AI engine must work without network access. Remote AI calls must degrade gracefully to local behavior on failure.
3. **Zero Unsafe Evaluation**: Never introduce `eval()` or `new Function()` for interactive cards or expressions (use `src/lib/safeFormula.ts`).
4. **Desktop & Web Parity**: Guard all Tauri native calls behind `isTauriRuntime()` (`src/lib/platform.ts`) so browser previews and Vitest runs never throw on missing Tauri IPC.
5. **Security on Native Paths**: Any file path or remote manifest filename touched by Rust commands in `src-tauri/src/` must be sanitized against directory traversal (`../`, separators, drive prefixes).

## Submitting a Pull Request

1. Fork the repository and create a feature branch from `main`.
2. Keep changes focused and well-scoped. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) to orient yourself in the codebase.
3. Verify all checks pass before opening a PR:
   - `npm run check`
   - `npm test`
   - `npm run build`
   - `cargo test` (if `src-tauri/` was touched)
4. Describe *what* changed, *why*, and how you verified it in the PR description.

## Third-Party Licenses Note

Lumir is licensed under the **MIT License**. Note that the rich-text editor dependency `@blocknote/*` is licensed under **MPL-2.0**. When contributing, do not copy MPL-2.0 source code directly into Lumir's files without complying with MPL-2.0 file-level requirements.
