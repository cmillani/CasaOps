# CasaOps — Agent & Repository Guidelines

This document defines the mandatory rules and engineering guidelines for all contributors and AI agents working on **CasaOps**.

## 1. Project Context

**CasaOps** is a personal home-operations, renovation, and purchasing tracker modeled around a real household workflow. Rather than a flat to-do list, it is centered on:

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
- Real household data must always live outside version control (gitignored local storage or an authenticated external data store).

## 4. Engineering Methodology

### Spec-Driven Development
- Define and agree on the specification before writing production code for any non-trivial feature, domain rule, or architectural change.
- Keep specifications, domain invariants, and acceptance criteria versioned under `docs/`.
- Treat specs as the source of truth for tests and implementation; update the spec whenever behavior changes intentionally.

### Test-Driven Development (TDD)
- Follow **Red → Green → Refactor**:
  1. Write failing tests derived from the specification.
  2. Implement the minimal code required to make the tests pass.
  3. Refactor for clarity and maintainability while keeping all tests green.
- Bug fixes must start with a regression test that reproduces the defect before fixing it.

### Testability & Coverage
- Design for testability from the start: isolate pure domain logic (e.g., DAG cycle detection, computed blocking, ball-in-court derivation, filtering, prioritization) from UI, persistence, and external I/O.
- Favor deterministic, fast unit tests for domain logic alongside targeted integration/end-to-end tests for critical user flows.
- Maintain high, meaningful code coverage (exact thresholds and tooling will be codified here and enforced in CI once the stack is chosen).

## 5. Git & CI/CD Workflow

### Trunk-Based Development
- `main` is the single trunk and must remain releasable at all times.
- Work in small, focused changes using short-lived branches (merged quickly) or small atomic commits. Avoid long-lived feature branches.
- Keep pull requests small, self-contained, and aligned with a single spec slice.

### Conventional Commits
All commit messages must follow the [Conventional Commits](https://www.conventionalcommits.org/) specification in English using imperative mood:

- `feat:` — new feature or capability
- `fix:` — bug fix
- `docs:` — documentation or specification changes
- `test:` — adding or updating tests
- `refactor:` — code restructuring without behavior change
- `ci:` — CI/CD pipeline changes
- `build:` — build system or dependency updates
- `chore:` — maintenance tasks

Example: `docs: add initial agent rules and project overview`

### CI/CD Quality Gates
Once application code is introduced, automated pipelines must validate every change on:

1. **Linting & formatting** (zero errors/warnings)
2. **Automated tests & code coverage thresholds**
3. **Production build verification**
4. **Deployment validation / automated deploy** (from `main`)

## 6. Evolving These Guidelines

This file starts with high-level principles and should be expanded concisely as we finalize:
- Tech stack, runtime, and folder layout
- Exact lint, test, coverage, build, and deploy commands
- Domain specifications under `docs/`
