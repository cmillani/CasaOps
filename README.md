# CasaOps

**CasaOps** is a personal home-operations, renovation, and purchasing tracker designed around a **dependency graph (DAG)**, **hierarchical scope tree**, **execution modes**, **priorities**, and **vendor/work-window bundles**.

Instead of acting as a flat to-do list, CasaOps answers the operational questions that matter day to day:

- What is **unblocked right now** vs. **blocked** (and by which root blockers or unlock dates)?
- What is **in my court** to act on vs. **waiting on third parties** (vendors, utilities, deliveries)?
- Which tasks across different rooms or tracks can be grouped into a single **vendor or renovation combo**?
- How do open-ended **discovery** tasks expand dynamically into concrete subtasks and new dependencies?

## Core Engineering Principles

- **Spec-Driven Development**: Specifications and domain invariants are defined in `docs/` before implementation.
- **Test-Driven Development (TDD)**: Core domain logic and features are built test-first with high automated coverage.
- **Trunk-Based Development**: `main` stays green and releasable through small, frequent changes and Conventional Commits.
- **Automated Quality Gates**: CI/CD pipelines validate linting, test coverage, build, and deployment.
- **Privacy First**: This repository is public and contains **zero real household or personal data**—all examples and test fixtures are synthetic and anonymized.

See [AGENTS.md](./AGENTS.md) for the complete repository and agent guidelines.

## Status

Early specification and architecture phase. Next steps:

1. Expand high-level engineering guidelines (stack, testing/coverage targets, CI/CD).
2. Formalize the domain model and DAG semantics (`docs/domain-model.md`).
3. Define core operational views and user workflows (`docs/ux-views.md`).
