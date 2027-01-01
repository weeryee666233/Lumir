# Lumir Documentation Hub

Welcome to the unified documentation index for the **Lumir Monorepo** (Desktop + Mobile + Shared Core).

---

## Core Architecture & Standards (Shared)

| Document | Audience | Summary |
| --- | --- | --- |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Contributors & Agents | Full monorepo layout (`packages/core`, `apps/desktop`, `apps/mobile`), Schema v5 data model, storage layers, MCP server, and Android native plugins. |
| [PRODUCT.md](./PRODUCT.md) | Product & Design | Unified Lumir product vision ("capture first, reorganize freely"), core principles, and Desktop ↔ Mobile capability matrix. |
| [DESIGN.md](./DESIGN.md) | UI/UX & Frontend | Shared design tokens (warm paper + glacier blue), typography, zero-noise cards, inline `#tags`, and Desktop vs. Mobile ergonomic adaptations. |
| [DUAL_PLATFORM_SYNC.md](./DUAL_PLATFORM_SYNC.md) | All Developers | Mandatory dual-platform development workflow, feature parity matrix, and cross-platform sync/migration checklist. |
| [TESTING.md](./TESTING.md) | All Developers & QA | Standardized L0–L5 testing taxonomy (Unit, Integration, Chaos/Security/Perf, Playwright E2E, Manual/Real-Device UAT), asset inventory, quality gates, and defect SLA. |
| [../AGENTS.md](../AGENTS.md) | AI Agents & Maintainers | Concise engineering rules and verification gates for keeping `@lumir/core`, `@lumir/desktop`, and `@lumir/mobile` synchronized. |

---

## Desktop-Specific Docs (`docs/desktop/`)

- [PROTOTYPE_2.0.md](./desktop/PROTOTYPE_2.0.md) — Lumir 2.0 desktop workbench redesign notes and interactive prototype ([lumir-2.0-prototype.html](./desktop/prototype/lumir-2.0-prototype.html)).
- [images/](./desktop/images/) — Desktop workbench screenshots referenced in root READMEs.

---

## Mobile-Specific Docs (`docs/mobile/`)

- [CONTRACT.md](./mobile/CONTRACT.md) — Mobile store/UI contract & interaction invariants.
- [NAVIGATION-V10.md](./mobile/NAVIGATION-V10.md) — Three-tab mobile navigation, vault drawer, folder bar, and gesture architecture.
- [MODEL.md](./mobile/MODEL.md) — Detailed Schema v5 entity & invariant specification.
- [EDITOR.md](./mobile/EDITOR.md) — BlockNote mobile/peek editor behavior and image/paste pipeline.
- [AI.md](./mobile/AI.md) — Lumir AI companion & proposal architecture.
- [PRODUCT.md](./mobile/PRODUCT.md) · [DESIGN.md](./mobile/DESIGN.md) · [REQUIREMENTS.md](./mobile/REQUIREMENTS.md) · [ROADMAP.md](./mobile/ROADMAP.md) — Mobile product specs, design details, and roadmap.
- [screenshots/](./mobile/screenshots/) — Automated Playwright verification screenshots (`v9`, `v10`, `v3.2`).

---

## Operations & Community

- [../README.md](../README.md) · [../README_ZH.md](../README_ZH.md) — Bilingual project overview & quickstart.
- [../CONTRIBUTING.md](../CONTRIBUTING.md) — Monorepo setup, coding guidelines, and PR checklist.
- [../deploy/self-hosted-sync/README.md](../deploy/self-hosted-sync/README.md) — Self-hosted WebDAV (dufs), S3 (MinIO), and Cloudflare Worker sync templates.
- [../SECURITY.md](../SECURITY.md) — Local credential isolation and security reporting.
- [../CHANGELOG.md](../CHANGELOG.md) — Version history.
