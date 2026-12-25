# CasaOps

**CasaOps** is a personal home-operations, renovation, and purchasing tracker designed around a **dependency graph (DAG)**, **hierarchical scope tree**, **execution modes**, **priorities**, and **vendor/work-window bundles**.

> [!NOTE]
> **100% AI-Coded Project** — Every line of code, test, and configuration in this repository is authored by AI coding agents under human product, specification, and architectural direction (governed by [AGENTS.md](./AGENTS.md)). Correctness is enforced through spec-driven development, TDD, strict typing, and automated CI gates rather than manual coding. This is a personal-use project provided as-is—review before relying on it and keep regular JSON exports of your data.

Instead of acting as a flat to-do list, CasaOps answers the operational questions that matter day to day:

- What is **unblocked right now** vs. **blocked** (and by which root blockers or unlock dates)?
- What is **in my court** to act on vs. **waiting on third parties** (vendors, utilities, deliveries)?
- Which tasks across different rooms or tracks can be grouped into a single **vendor or renovation combo**?
- How do open-ended **discovery** tasks expand dynamically into concrete subtasks and new dependencies?

## Architecture & Stack

CasaOps is designed as a **zero-backend, offline-first static PWA** for maximum privacy and zero maintenance cost:

- **Frontend & Core**: TypeScript (`strict: true`), Vite, React, PWA (`vite-plugin-pwa`)
- **Persistence**: Local browser IndexedDB + versioned JSON Export/Import (Phase 1), behind a pluggable `StorageAdapter` / `SyncAdapter` boundary for optional client-side sync in Phase 2
- **Quality & Testing**: Vitest + React Testing Library (≥ 90% coverage in `src/domain/`, ≥ 80% overall), Biome, `tsc --noEmit`
- **CI/CD & Hosting**: GitHub Actions (PR gates for lint, typecheck, coverage, build) → GitHub Pages deploy on merge to `main`

## Core Engineering Principles

- **Spec-Driven Development**: Foundational specs (`docs/domain-model.md`, `docs/ux-views.md`) and per-feature specs (`docs/specs/`) before implementation.
- **Test-Driven Development (TDD)**: Red → Green → Refactor with strict domain isolation (`src/domain/`).
- **Trunk-Based Development**: Short-lived branches merged into `main` via Pull Request with green CI and Conventional Commits.
- **Privacy First**: This repository is public and contains **zero real household or personal data**—all examples and test fixtures are synthetic and anonymized.

See [AGENTS.md](./AGENTS.md) for the complete repository and agent guidelines.

## Documentation & Backlog

- **Foundational domain model:** [`docs/domain-model.md`](./docs/domain-model.md) — typed graph entities, edges, DAG invariants, and computed operational states.
- **Official backlog & milestones:** Tracked natively in [GitHub Issues](https://github.com/cmillani/CasaOps/issues) and [Milestones](https://github.com/cmillani/CasaOps/milestones) (each evolution translates into a versioned spec under `docs/specs/` before TDD implementation).
