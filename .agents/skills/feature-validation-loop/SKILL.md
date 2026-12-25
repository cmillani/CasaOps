---
name: feature-validation-loop
description: >-
  Runs an iterative multi-agent validation loop (3–6 blind, isolated User agents
  sized to scope with contrasting archetypes, plus 1 fresh blind User on
  re-test, paired with 1 Product Manager, 1 Designer, and 1 Engineer) to
  stress-test foundational specs, major feature specs, and significant UI or
  workflow deliveries until 100% of User agents give a green light. Use this
  skill whenever validating foundational docs (`docs/domain-model.md`,
  `docs/ux-views.md`), major specs under `docs/specs/`, or significant
  UI/workflow deliverables before merging.
---

# Feature Validation Loop (Users → PM → Designer + Engineer → Blind Re-Test)

This skill defines CasaOps's mandatory multi-agent validation ritual for major deliveries. It ensures every non-trivial spec or user-facing feature is battle-tested against diverse, realistic household scenarios without biasing the simulated users—and without exploding agent count—iterating until **100% of active User agents give a green light**.

## When to Run (and When to Skip)

- **Run for:**
  - Foundational specifications (`docs/domain-model.md`, `docs/ux-views.md`).
  - Major feature specs (`docs/specs/<feature>.md`) introducing new workflows, derived rules, or user interactions.
  - Significant UI/workflow deliveries (interactive prototypes, new views, or multi-step flows).
- **Skip for:**
  - Small bug fixes (`fix:`), internal refactors (`refactor:`) with no user-facing change, CI/build tweaks, or minor maintenance (`chore:`).

## Roles & Strict Isolation Rules

See [references/personas.md](./references/personas.md) for full reusable system-prompt templates, the User Archetype Pool, and output formats for all 4 roles:

1. **3–6 Independent User Agents (`casaops_user`)** *(hard floor: 3; Iteration 1 cap: 6)*
   - Sized flexibly to the delivery's scope and risk surface (see Step 1)—never dropping to 1–2 and staying capped at 6 in Iteration 1 (at most 7 total with the single fresh blind User on Iteration 2+) so agent count never explodes.
   - Each User combines **one unique User Archetype** (no duplicate archetype within a run) with **one artifact-specific scenario** covering a distinct coverage lens, maximizing variability without multiplying subagents.
   - Each User receives **only** the artifact under test (spec, prototype, or running UI), their archetype brief, and their single scenario.
   - **Hard anti-bias rule:** Neither the PM, Designer, Engineer, nor coordinator may coach, hint, defend design decisions, or tell Users what changed between iterations.
2. **1 Product Manager (`casaops_pm`)**
   - Reads raw, unfiltered User reports stored in private conversation scratch (never committed to Git).
   - Never contacts or biases User agents.
   - Anonymizes all examples and triages findings into: (a) **Product/Domain fixes**, (b) **UX/Design fixes**, (c) **Heuristics/copy clarity**, and (d) **Deferred backlog items**.
3. **1 Designer (`casaops_designer`)**
   - Collaborates directly with the PM and Engineer (never with User agents).
   - Owns information architecture, user flows, terminology/copy clarity, visual hierarchy, cognitive-load reduction, empty/error states, and—during UI phases—visual and interactive validation (HTML prototypes or live browser inspection of the running app).
4. **1 Engineer (`casaops_engineer`)**
   - Collaborates directly with the PM and Designer (never with User agents).
   - Protects domain invariants, DAG/state soundness, schema/code minimalism, TDD testability (≥ 90% `src/domain/`, ≥ 80% global), and performance.

## Step-by-Step Procedure

### Step 1 — Size the Cohort & Prepare Scenarios
1. **Choose cohort size `N` deliberately (never default blindly to one fixed number):**
   - **Hard floor:** **3 Users** (never fewer, to avoid single-perspective blindness).
   - **Iteration 1 cap:** **6 Users** (so even with 1 fresh blind User on re-test, total User agents stay ≤ 7 and never explode).
   - **Sizing guide:**
     - **3–4 Users** — Focused delivery (single view, filter, or localized workflow/rule).
     - **4–5 Users** — Standard feature (multiple states, derived rules, and UI interactions).
     - **5–6 Users** — Foundational spec or cross-cutting/high-risk delivery (domain model, import/export/sync, multi-view redesign).
2. **Maximize variability within `N` by pairing `Archetype × Coverage Lens` (1-to-1, not multiplicative):**
   - Pick `N` **distinct User Archetypes** from [references/personas.md](./references/personas.md) (never repeat an archetype in the same run).
   - Tailor `N` **artifact-specific scenarios** (avoid reusing the same boilerplate scenarios across features) so the cohort covers at least:
     1. **Realistic happy path**
     2. **Ambiguity / edge case**
     3. **Change of plan / error / recovery**
     - For `N ≥ 4`, assign remaining Users to artifact-relevant lenses such as **first-time / empty state**, **high-volume / dense backlog**, **cross-branch dependencies / external gates**, or **interrupted / handoff context**.
   - Record the short `N`-row **Sizing & Coverage Plan** (`User | Archetype | Coverage Lens | Scenario`) in `<artifact_dir>/scratch/iteration-1-plan.md` before spawning agents so every User earns its slot.
3. If real user reference materials are used during the session, keep them strictly in private conversation scratch (`<artifact_dir>/scratch/`)—**never** inside the Git repository.
4. Ensure the baseline artifact under test (spec markdown, HTML prototype, or running app build) is readable by the User agents.

### Step 2 — Iteration 1: Blind User Stress-Test
1. Define and invoke all `N` `casaops_user` subagents **in parallel** (`Workspace: "inherit"`).
2. Give each User only the artifact path/target, their assigned archetype, and their single scenario—zero leading questions or hints.
3. Wait for all User agents to finish, then save their raw reports to `<artifact_dir>/scratch/iteration-1-user-reports.md`.

### Step 3 — PM Triage & Designer + Engineer Alignment
1. Invoke `casaops_pm` to read the baseline artifact and raw User reports and produce a prioritized, **100% anonymized** Requirements & Triage Brief (`<artifact_dir>/scratch/iteration-1-pm-brief.md`).
2. Invoke `casaops_designer` and `casaops_engineer` with the PM brief (and each other's + PM's conversation IDs) so the three roles collaborate directly via `send_message`:
   - **For spec / UX deliveries:** Designer refines flows, views, terminology, and cognitive-load ergonomics; Engineer validates invariants, minimalism, and testability; PM challenges scope creep and verifies all high-severity User pain points are addressed.
   - **For UI implementation deliveries:** Designer also visually inspects the HTML prototype or live running app (via screenshots / `browser` subagent) to verify visual polish, layout, states, and affordances before approving the candidate.
3. Save the aligned candidate revision to `<artifact_dir>/scratch/candidate-v2.*` (or update the working branch for live UI re-testing).

### Step 4 — Iteration N+1: Blind Re-Test + Cold-Eyes Check Until 100% Green Light
1. Send a strictly neutral re-test prompt (`send_message`) to all non-green-light Users (or all Iteration 1 Users if the revision is cross-cutting) pointing **only** at the updated candidate—**never** revealing what changed or why.
2. **Fresh Blind User (Cold-Eyes Check, bounded to 1 per run):**
   - On the primary re-test pass after substantive fixes (typically Iteration 2), spawn **1 fresh blind `casaops_user`** who has **never seen Iteration 1**, using an unused archetype from [references/personas.md](./references/personas.md) and a fresh scenario exercising the revised areas.
   - This catches confirmation bias (returning Users rubber-stamping v2 because their own v1 complaint was fixed) and newly introduced friction.
   - **Anti-explosion guard:** Spawn **at most 1 fresh blind User per validation run**—do not keep adding new fresh Users on subsequent surgical follow-up passes (Iteration 3+).
3. Collect verdicts from every active User agent (returning re-test Users + the fresh blind User):
   - **Green Light criterion:** Zero High-severity blockers remain AND the User explicitly confirms the artifact is clean and ready for their scenario.
   - If **all active Users give Green Light** (and no new subtle domain/UX bugs were spotted), proceed to Step 5.
   - If **any Users do not give Green Light** (or spot new edge-case bugs), route the new blind findings back to **PM → Designer + Engineer**, apply surgical refinements, and re-run a blind re-test on at least all non-green-light Users (or all Users if the change is cross-cutting). Repeat until **100% Green Light** is achieved.

### Step 5 — Privacy Verification & Commit
1. Apply the final aligned, 100% English, 100% anonymized revision to the repository (never committing `<artifact_dir>/scratch/`).
2. Run a privacy check across modified repository files to confirm zero real personal data (names, addresses, dates, brands, ISPs, vendor contacts, budgets, or private URLs) leaked into Git.
3. Commit on a short-lived branch using Conventional Commits, push, and include a concise English summary of the validation cohort, iterations, and key improvements in the Pull Request.
