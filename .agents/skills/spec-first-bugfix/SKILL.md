---
name: spec-first-bugfix
description: Diagnose and remediate reported CasaOps bugs using the Spec-First "Rebuild-From-Zero" protocol—identifying why specs, static boundary tests, or real-browser E2E invariants allowed the bug class to ship, closing the guardrail gap first (Red), and sweeping all sibling occurrences (Green). Use whenever the user reports a bug, visual defect, regression, broken interaction, or unexpected behavior.
---

# CasaOps Spec-First Bug Remediation ("Rebuild-From-Zero")

Whenever a bug is reported in **CasaOps**, do **not** jump straight to patching component or domain code. Every bug represents at least one defect in code—and usually a second defect in our **specification, architectural contract, or automated verification layer**.

## Core Litmus Test

Before modifying any production file under `src/`, explicitly answer:

> **"If we deleted `src/` today and rebuilt CasaOps strictly from `docs/`, `AGENTS.md`, and our automated CI gates, would this bug happen again?"**

- If **YES** (or *maybe*): this is a **systemic gap**. Close the spec and automated guardrail gap first (Layer 1) before fixing the code (Layer 2).
- If **NO**: the spec and gates already unambiguously forbid this failure and the issue is strictly a local implementation defect (Category E). Proceed to TDD Red → Green while still checking for sibling occurrences.

---

## Step 1 — Reproduce & Classify the Root-Cause Gap

Inspect the failing code, existing specs (`docs/domain-model.md`, `docs/ux-views.md`, `docs/design-system.md`, `docs/specs/*.md`), and existing tests (`src/test/`, `e2e/`). Classify every reported bug into one or more categories below:

| Category | Root-Cause Gap | Concrete CasaOps Examples | Required Layer 1 Action |
| :--- | :--- | :--- | :--- |
| **A. Spec / Contract Gap** | Behavior, invariant, or visual/interaction rule was missing, implicit, or ambiguous in `docs/`. | Dark-mode contrast parity not codified; tab height uniformity unstated; popover light-dismiss rule omitted. | Add an explicit numbered invariant or acceptance criterion to the authoritative doc (`docs/design-system.md`, `docs/domain-model.md`, `docs/ux-views.md`, or `docs/specs/<feature>.md`). |
| **B. Static Boundary Gap** | An entire anti-pattern can be detected statically across all files without running a browser, but no scanner exists. | Undefined CSS custom properties, hardcoded hex colors outside `tokens.css`, `display: flex` + `text-overflow: ellipsis` on the same rule, ad-hoc `document.addEventListener("mousedown", ...)` outside `useDismissiblePopover.ts`, or React/DOM imports inside `src/domain/`. | Add a repository-wide static boundary rule in `src/test/` (e.g., `src/test/designSystemBoundary.test.ts` or pure-domain boundary test) that scans **all** matching files. |
| **C. Verification Environment Gap** | Unit/jsdom tests mocked away the real browser, CSS layout engine, pointer event capture, IndexedDB behavior, or Service Worker lifecycle where the bug actually occurs. | Fixed banner occluded behind mobile bottom nav/FAB; React Flow `d3-drag` swallowing `mousedown`; `vite-plugin-pwa` `Reload` failing against a real waiting Service Worker. | Add a generalized real-browser invariant in `e2e/ui-invariants.spec.ts` (or real integration test) exercising the actual browser/runtime layer without mocking away the failure mode. |
| **D. Missing Shared Primitive** | Multiple views/modules hand-rolled a fragile pattern instead of sharing one canonical, boundary-enforced primitive. | Five views duplicating outside-click listeners instead of using `useDismissiblePopover`; raw z-index integers instead of `--z-*` tokens. | Introduce or extend one canonical hook/helper/token, document it in `docs/`, and pair it with a Category B static boundary check banning ad-hoc re-implementations. |
| **E. Pure Local Implementation Bug** | Specs and automated contracts already cleanly define the exact rule; the bug is a localized logic typo or unhandled branch in a single module. | Off-by-one date boundary, wrong sort tie-breaker, typo in a single predicate already specified in `docs/domain-model.md`. | Explain concisely why existing specs already cover it, write a failing regression test first, and sweep for sibling copies. |

---

## Step 2 — Choose Guardrail Leverage (Escalation Ladder)

Always enforce an invariant at the **cheapest layer that cannot be bypassed by the failure mode**:

1. **Type system / Pure domain invariant (`tsconfig*.json`, `src/domain/` tests)** — best for data shape, DAG acyclicity, blocking/priority rules, and schema migrations.
2. **Static repository scanner (`src/test/*Boundary.test.ts`)** — best for syntax/CSS/import/hook discipline across every file in `src/` (catches regressions in milliseconds).
3. **Real-browser Playwright invariant (`e2e/ui-invariants.spec.ts` + `e2e/ui-audit-scenarios.ts`)** — mandatory for rendered WCAG contrast, narrow-viewport overflow, fixed-chrome occlusion, text truncation/chip geometry, third-party canvas interaction, and real Service Worker/PWA lifecycles.
4. **Spec + PR Review checklist (`docs/` + `.agents/skills/pr-review/SKILL.md`)** — captures intent and architectural constraints for humans and agents whenever static/automated detection alone is incomplete.

**Never** rely on a mocked `jsdom` test alone to "prove" a fix for a CSS, layout, dark-mode, pointer-capture, or Service Worker bug.

---

## Step 3 — Align & Execute in Two Explicit Layers

When a user reports one or more bugs that expose systemic gaps (Categories A–D):

- **If the user asks for analysis first, or the fix changes repository-wide rules/contracts:** present the concise Rebuild-From-Zero diagnosis (root-cause category + Layer 1 spec/guardrail plan + Layer 2 remediation plan) and confirm before coding.
- **Sequencing:**
  - **Single PR** for focused bugs where Layer 1 + Layer 2 stay small and reviewable together.
  - **Two sequential PRs** (PR 1: Spec + Guardrails; PR 2: Code Remediation + Debt Removal) when Layer 1 introduces major new tooling/CI infrastructure or affects dozens of files.

### Layer 1 — Close the Spec & Guardrail Gap (Red)
1. Update the authoritative spec (`docs/design-system.md`, `docs/domain-model.md`, `docs/ux-views.md`, or `docs/specs/<feature>.md`).
2. Add the generalized static boundary test (`src/test/`) and/or real-browser Playwright invariant (`e2e/`).
3. Run the new test against the **unmodified** production code and observe it fail (**Red**)—proving the guardrail genuinely catches the bug class (not a tautology).

### Layer 2 — Canonical Fix & Sibling Sweep (Green → Refactor)
1. **Sweep the entire codebase** for sibling occurrences of the same pattern (`rg` across `src/`), not only the single screen or function the user mentioned.
2. Apply the minimal, canonical fix across all affected sites—preferring shared tokens/primitives (`tokens.css`, `useDismissiblePopover`, pure domain helpers) over local one-off workarounds.
3. **Zero silent legacy debt:** Do not add new entries to legacy allowlists or `test.fail()` markers unless explicitly time-boxed to an open GitHub Issue.
4. Run the full verification gate:
   ```bash
   npm run check && npm run typecheck && npm run test:coverage && npm run build && npm run test:e2e
   ```
5. For visual/layout/dark-mode fixes, capture and inspect real Chromium screenshots (`360×800` mobile and/or `1280×800` desktop, `light` + `dark`) to confirm the rendered pixels match the spec.

---

## Step 4 — Document the Rebuild-From-Zero Analysis in the PR Body

Every `fix:` Pull Request body **must** include this concise section (in English):

```markdown
## Rebuild-From-Zero Analysis
- **Bug Class & Root Cause (Category A/B/C/D/E):** <Why the failure happened and whether rebuilding `src/` from `docs/` + tests would have reproduced it.>
- **Spec & Guardrail Update (Layer 1):** <Exact `docs/...` section, static scanner in `src/test/`, and/or Playwright invariant in `e2e/` added — or explicit Category E rationale if existing specs already forbade it.>
- **Sibling Sweep (Layer 2):** <Result of scanning the repository for other instances of the same bug class and confirming all were remediated.>
```

---

## Anti-Patterns to Reject

- **Symptom-only patching:** Editing 2 lines in one component while leaving the spec silent and 4 sibling components broken.
- **Single-instance regression tests for systemic bugs:** Writing a test that asserts only one hardcoded button works when a general static or cross-scenario E2E invariant could protect every view forever.
- **Mocking away the broken layer:** Writing a `vi.mock(...)` unit test for a Service Worker, CSS ellipsis, or third-party canvas pointer bug without a real-browser Playwright test.
- **Unbound legacy exemptions:** Silencing a new scanner with a permanent allowlist without a tracked remediation Issue.
