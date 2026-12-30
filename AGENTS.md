# CasaOps — Agent & Repository Guidelines

This document defines the mandatory rules, architecture boundaries, and engineering standards for all contributors and AI agents working on **CasaOps**.

## 1. Project Context & Positioning

**CasaOps** is a tailored personal home-operations, renovation, and purchasing tracker modeled around a real household workflow. Rather than a flat to-do list, it is centered on:

- **Scope hierarchy (`parent_id`)**: tree structure for zooming in/out and breaking down work.
- **Dependency graph (`depends_on`)**: directed acyclic graph (DAG) edges that can cross any branch of the hierarchy.
- **Execution modes**: distinguishing solo work (`diy`), outreach/quotes (`outreach`), purchases (`purchase`), vendor work (`vendor`), and expandable research (`discovery`).
- **Computed state & ownership**: automatically computed blocking (open dependencies or future unlock dates) paired with operational *ball-in-court* status (mine vs. waiting on third parties vs. in progress).
- **Priorities & bundles**: `P0`–`P3` impact tiers and cross-cutting vendor/work-window combos.

## 2. Language Policy

- **Repository — 100% English**: All source code, identifiers, comments, docstrings, documentation, specs, filenames, directory names, commit messages, branch names, pull requests, issues, and CI/CD configurations **must** be written in English.
- **Chat**: Conversations with the user may happen in another language (e.g., Portuguese), but every artifact committed to the repository must remain strictly in English.

## 3. Privacy & Public Repository Hygiene

This repository is **public**. Treat privacy as a hard constraint:

- **Never commit real personal or household data**, including addresses, travel dates/windows, utility or regulatory case numbers, vendor names or contact details, quotes/budgets, personal Google Docs/Drive URLs, or personal schedules.
- **Never commit secrets**: no API keys, tokens, credentials, `.env` files, or local database dumps.
- **Use synthetic, anonymized fixtures** for all documentation examples, test data, and seed datasets.
- Real household data stays strictly outside Git (local browser IndexedDB in Phase 1; private external sync target in Phase 2).

## 4. Architecture & Tech Stack

CasaOps is built as a **zero-backend, privacy-first, offline-first static PWA** to eliminate server maintenance, backups, and cloud hosting costs:

- **Language**: TypeScript (`strict: true`, no implicit `any`, no unsafe casts without explicit validation).
- **Frontend & PWA**: Vite + React (`vite-plugin-pwa`).
- **Testing & Coverage**: Vitest + React Testing Library + Playwright (`@axe-core/playwright` for real-browser accessibility and layout invariants).
- **Linting & Formatting**: Biome + `tsc --noEmit`.
- **Hosting & CI/CD**: GitHub Actions + GitHub Pages (deployed automatically from `main`).
- **Persistence (Phase 1)**: Local browser **IndexedDB** + versioned **JSON Export/Import** behind a clean `StorageAdapter` interface.
- **Sync (Phase 2)**: Pluggable client-side `SyncAdapter` boundary (e.g., private GitHub repo or Google Drive JSON) added without changing domain or UI logic.

### Module & Testability Boundaries

Keep architecture boundaries strict so the core logic remains fast and trivial to test:

- `src/domain/` — **Pure domain logic only** (types, invariants, DAG cycle detection, computed blocking, ball-in-court derivation, priority/combo queries, JSON schema validation & migrations). Zero React, DOM, IndexedDB, or network imports.
- `src/storage/` — Persistence adapters (`StorageAdapter`, IndexedDB implementation, JSON export/import, future `SyncAdapter`).
- `src/ui/` — React components, views, state bindings, and graph visualization consuming `src/domain/`, `src/storage/`, and the canonical design tokens in `src/ui/styles/tokens.css` (governed by `docs/design-system.md` and enforced by `src/test/designSystemBoundary.test.ts`).

## 5. Engineering Methodology

### Backlog & Issue Tracking
- **Single source of truth:** **GitHub Issues** (organized by Milestones and Labels, optionally tracked in **GitHub Projects**) is the sole official backlog for CasaOps. **Do not create or maintain duplicate Markdown backlog or roadmap files** (e.g., `TODO.md`, `ROADMAP.md`, `docs/backlog.md`).
- **End-to-end delivery loop:** Every non-trivial evolution follows:
  **GitHub Issue → Spec (`docs/specs/<feature>.md`) → Validation (`feature-validation-loop` when major) → TDD (Red → Green → Refactor) → Short-lived PR with green CI (`Closes #<n>`) → Merge to `main` & deploy.**
- **Issue-to-PR traceability:** Link every PR to its originating GitHub Issue using `Closes #<n>` (or `Refs #<n>` when splitting a spec PR from an implementation PR).

### Spec-Driven Development
1. **Foundational specs first**: Complete and agree on `docs/domain-model.md`, `docs/ux-views.md`, and `docs/design-system.md` before scaffolding or evolving application features.
2. **Per-feature specs**: Every feature evolution tracked in a GitHub Issue translates into a concise spec in `docs/specs/<feature>.md` covering rules, invariants, edge cases, and numbered acceptance criteria before writing production code. Any spec touching `src/ui/` **must** include a `## UI & Visual Invariants` section (tokens/themes, `--z-*` elevation & mobile chrome clearance, narrow-viewport stress geometry, and `e2e/ui-audit-scenarios.ts` entries).
3. **Approve then build**: Align on the spec before writing production code, and keep specs updated whenever behavior intentionally changes.
4. **Parallel slice delivery (`spec-delivery`)**: For non-trivial specs that benefit from smaller reviewable sub-PRs and parallel TDD execution, follow `.agents/skills/spec-delivery/SKILL.md`—decomposing the spec into a wave-ordered slice DAG on `"pro"` tier (`casaops-planner` or flagship coordinator), then implementing disjoint slices in parallel inside isolated git worktrees on `"flash"` tier (`casaops-implementer`).
5. **Parallel multi-issue pre-contract (coordinator gate)**: Whenever spawning 2 or more concurrent subagents across separate issues or specs from the same base commit, the coordinator **must** first draft a concise **Cross-Issue Pre-Contract** (≤ 15 lines in private scratch, pasted at the top of every subagent's prompt—and broadcast via `send_message` to active subagents if another concurrent issue is added mid-session) freezing:
   - **Schema & storage versions**: Explicit `SCHEMA_VERSION` / IndexedDB version allocation per issue (or explicit dependency ordering when two issues migrate the schema).
   - **Planned merge order**: Which issue lands first on `main` so downstream fixtures, migrations, and docs align up front.
   - **Shared hot-spots & observable UI/DOM contracts**: Any overlapping files (`src/ui/routing/hashRouter.ts`, `src/ui/shell/DataBackupMenu.tsx`, `src/ui/state/sampleHousehold.ts`, `e2e/ui-audit-scenarios.ts`, `src/ui/shell/AppShell.tsx`) and cross-cutting test/UI contract changes (e.g., adding a second `tablist` requiring qualified `getByRole("tablist", { name: "..." })` queries, picker confirmation CTA changes, or new `AppRoute` fields).

### Spec-First Bug Remediation ("Rebuild-From-Zero")
Every reported bug must be diagnosed and fixed with the **Rebuild-From-Zero** mindset—follow `.agents/skills/spec-first-bugfix/SKILL.md` whenever a bug is reported:

1. **Ask the Rebuild-From-Zero question before editing production code**: *"If we deleted `src/` today and rebuilt CasaOps strictly from `docs/`, `AGENTS.md`, and automated gates, would this bug happen again?"*
2. **Two-Layer Remediation for systemic gaps**: Whenever the answer is *yes* (the bug exposes a missing/ambiguous spec rule, missing static boundary check, missing real-browser/behavioral invariant, or duplicated ad-hoc pattern instead of a shared primitive):
   - **Layer 1 — Close the Spec & Guardrail Gap First**: Update the authoritative spec (`docs/domain-model.md`, `docs/ux-views.md`, `docs/design-system.md`, or `docs/specs/<feature>.md`), add a generalized static boundary check (`src/test/`) or real-browser E2E invariant (`e2e/`) targeting the *entire class* of failure, and prove it fails (**Red**) on the unfixed codebase.
   - **Layer 2 — Remediate & Sweep Siblings**: Fix the reported instance **and** audit the repository for sibling occurrences of the same bug class, preferring a single canonical token/primitive over copy-pasted component patches, and verify **Green** without introducing untracked legacy exemptions.
3. **Explicit local-bug exception**: Only skip Layer 1 when existing specs and gates *already* unambiguously forbid the failure and the bug is strictly an isolated implementation typo/edge case—still starting with a failing regression test and checking for sibling occurrences.
4. **Match the test environment to the failure mode**: Bugs occurring in real browser rendering, CSS layout, dark-mode contrast, mobile chrome occlusion, third-party canvas pointer capture, or Service Worker/PWA lifecycles **must** include a real-browser Playwright test in `e2e/`—mocked `jsdom` unit tests alone are insufficient.
5. **PR traceability**: Every `fix:` Pull Request body **must** include a concise `## Rebuild-From-Zero Analysis` section documenting (a) the bug class & root cause, (b) the spec/guardrail added (or why existing specs already covered it), and (c) the sibling-sweep result.

### Multi-Agent Feature Validation Loop
- Every major delivery—foundational specs (`docs/domain-model.md`, `docs/ux-views.md`, `docs/design-system.md`), major feature specs (`docs/specs/<feature>.md`), and significant UI/workflow deliveries—**must** run the `feature-validation-loop` workspace skill (`.agents/skills/feature-validation-loop/SKILL.md`) before merging.
- The loop pairs **3–6 independent, blind User agents** (hard floor of **3**, Iteration 1 cap of **6**, sized to scope with distinct user archetypes and coverage lenses, plus **at most 1 fresh blind User** on re-test for cold-eyes validation—zero coaching or bias) with **1 PM** (optional on focused 3–4 User runs), **1 Designer** (covering UX flows and mandatory real-browser screenshot inspection across `360×800` mobile + `1280×800` desktop, `light` + `dark`, populated data + active overlays on UI deliveries), and **1 Engineer**, iterating until **100% of active User agents give a green light**.
- **Model tiering & efficiency:** Prefer the static `.agents/agents/casaops-*.md` subagents with explicit `Model` tiers (`"flash"` for Users, PM, and routine Designer passes; `"inherit"` for Engineer and foundational UX/domain passes), enforce output budgets, and run Step 3 as a parallel hub-and-spoke alignment instead of unbounded peer-to-peer chat.
- Small bug fixes (`fix:`), internal refactors (`refactor:`) with no user-facing change, and minor maintenance (`chore:`) are exempt.

### Test-Driven Development (TDD)
- Follow **Red → Green → Refactor**:
  1. Write failing tests derived directly from the spec's acceptance criteria and invariants.
  2. Implement the minimal code required to pass the tests.
  3. Refactor for clarity and modularity while keeping all checks green.
- Every bug fix must follow **Spec-First Bug Remediation ("Rebuild-From-Zero")** above and start with a failing regression or invariant test reproducing the issue in the appropriate environment before applying the fix.
- Every new UI view, primary segment/tab, or fixed overlay must register its populated state in `e2e/ui-audit-scenarios.ts` so `npm run test:e2e` audits its contrast, geometry, and non-occlusion across `light`/`dark` and `mobile`/`desktop`.

### Code Coverage Targets (Blocking CI Gate)
- **Core domain (`src/domain/`)**: **≥ 90%** statement, branch, function, and line coverage.
- **Overall project**: **≥ 80%** statement, branch, function, and line coverage.
- Coverage must reflect real behavioral assertions (invariants, edge cases, error paths)—never pad coverage with meaningless tests.

## 6. Git & CI/CD Workflow

### Trunk-Based Development
- `main` is the single trunk and must remain green and deployable at all times.
- Work on **short-lived branches** (e.g., `docs/...`, `feat/...`, `fix/...`, `chore/...`) and merge into `main` via **Pull Request** after CI passes (linear history via squash or rebase, with all review conversations resolved; no direct pushes to `main`).
- Keep PRs small, focused on a single spec slice or cohesive task, and merged frequently. Avoid long-lived diverged branches.

### Conventional Commits
All commit messages and PR titles must follow [Conventional Commits](https://www.conventionalcommits.org/) in English using imperative mood:

- `feat:` — new feature or capability
- `fix:` — bug fix
- `docs:` — documentation or specification changes
- `test:` — adding or updating tests
- `refactor:` — code restructuring without behavior change
- `ci:` — CI/CD pipeline changes
- `build:` — build system or dependency updates
- `chore:` — maintenance tasks

### CI/CD Quality Gates (GitHub Actions)
GitHub Actions workflows enforce (and local development should run before pushing):

- **On every Pull Request to `main` (blocking check: `PR Quality Gate` in `.github/workflows/ci.yml`)**:
  1. Lint, format, dead-code, and duplication checks: `npm run check` (`biome check .`; auto-fix locally with `npm run check:write`), `npm run check:deadcode` (`knip`), and `npm run check:duplication` (`jscpd`)
  2. Typecheck (including isolated pure domain check `tsconfig.domain.json`): `npm run typecheck` (`tsc --noEmit -p tsconfig.domain.json && tsc --noEmit -p tsconfig.app.json && tsc --noEmit -p tsconfig.node.json`)
  3. Unit/component test suite + architectural/design-system boundary & file-size ratchet tests + coverage threshold enforcement (≥ 90% `src/domain/`, ≥ 80% global): `npm run test:coverage` (`vitest run --coverage`; fast run without coverage via `npm test`)
  4. Production PWA build & bundle-hygiene verification: `npm run build` (`vite build`, defaulting to `VITE_BASE_PATH=/`; local dev server via `npm run dev`; E2E preview build enabling localhost sync harness via `npm run build:e2e`) followed by `npm run check:prod-bundle` (verifies test/E2E sync harness symbols are absent from `dist/`)
  5. Real-browser UI invariants & WCAG contrast gate (Playwright + `@axe-core/playwright` across `360×800` mobile + `1280×800` desktop, `light` + `dark`, populated data + concurrent fixed overlays): `npm run test:e2e` (run after `npm run build:e2e` locally so cloud-sync scenarios have the E2E harness enabled)
- **On merge to `main` (`.github/workflows/deploy.yml`)**:
  - Run fast verification (`check`, `typecheck`, and `npm run build` with `VITE_BASE_PATH` resolved automatically from `actions/configure-pages`; plus `npm test` on manual `workflow_dispatch`) and automatically deploy the static PWA to **GitHub Pages** (`cancel-in-progress: false`).
- **Branch protection invariant**:
  - Whenever a blocking CI quality-gate check is added or renamed, register or update it as a required status check in the `main` branch ruleset (`Protect main`) so pull requests cannot merge without passing it.

### Automated PR Review Subagent Gate
Every Pull Request created in this repository must be audited by an independent reviewer subagent before the turn finishes:

1. **Trigger**: Immediately after creating a Pull Request (via `gh pr create` or `gh api -X POST repos/.../pulls`)—or after pushing follow-up commits requested during review—run an isolated PR reviewer subagent (enforced both by this rule across all Antigravity surfaces and deterministically via `.agents/hooks.json` where lifecycle hooks run). On follow-up commits within the same conversation, prefer reusing the existing idle `pr-reviewer` via `send_message` for a delta re-review instead of spawning a new subagent.
2. **How to invoke & model tiering**:
   - Prefer the repository's custom subagent `.agents/agents/pr-reviewer.md` (`pr-reviewer`) via `invoke_subagent` when available.
   - Otherwise, define one via `define_subagent` using a distinct runtime name (e.g., `casaops-pr-reviewer`, with `enable_write_tools: true` so it can run `gh` read/review commands, and a strict prompt prohibiting file edits, commits, pushes, or merges) and launch it via `invoke_subagent`.
   - **Model tiering**: Explicitly pass `Model: "flash"` by default for docs, specs, chores, tests, CI/config tweaks, and small/routine UI PRs; pass `Model: "inherit"` for PRs touching `src/domain/`, `.agents/scripts/` or hooks/security workflows, storage/schema migrations, or large multi-file refactors.
3. **Review protocol**: The subagent must follow `.agents/skills/pr-review/SKILL.md` to audit the diff against this `AGENTS.md` (privacy hygiene, English-only policy, `src/domain/` purity, strict typing, spec/TDD alignment, correctness/security, and Conventional Commits), post a single consolidated GitHub PR review (`event: "COMMENT"`) with inline diff comments for actionable findings, and return its verdict (`APPROVE_READY` or `CHANGES_REQUESTED`) plus the review URL.
4. **Blocking behavior**: Any `Critical` or `High` finding results in `CHANGES_REQUESTED`, and every inline review thread posted on GitHub blocks merge under the `main` ruleset's `required_review_thread_resolution` check until resolved. Do not merge while blocking findings remain unresolved.
