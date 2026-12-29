---
name: spec-delivery
description: >-
  Decomposes an approved CasaOps specification (`docs/specs/<feature>.md`) into
  a wave-ordered DAG of small, independently reviewable sub-PRs and executes
  each wave in parallel using token-optimized TDD subagents in isolated git
  worktrees. Uses a high-capability `"pro"` model for spec decomposition and
  contract design, and defaults implementation workers to `"flash"` with
  micro-scoped briefs to minimize token cost. Use this skill whenever
  implementing a non-trivial specification or multi-file feature that warrants
  multiple smaller PRs and parallel subagent development.
---

# Spec Delivery (Pro-Tier Decomposition → Parallel Flash TDD Sub-PRs)

This skill orchestrates end-to-end delivery of an approved specification (`docs/specs/<feature>.md`) as a sequence of small, independently green, reviewable Pull Requests—spending flagship reasoning once up front to pin down contracts and file boundaries, then fanning out parallel, token-efficient subagents to build and test each slice via TDD.

## When to Use (and When to Skip)

- **Use for:**
  - Approved specifications in `docs/specs/<feature>.md` spanning multiple modules, layers (`src/domain/`, `src/storage/`, `src/ui/`), or > ~300 net lines of production + test code.
  - Multi-part GitHub Issues that benefit from 2–6 focused sub-PRs instead of one monolithic PR.
- **Skip for:**
  - Single-PR small features (< ~250 LOC), localized bug fixes (`fix:`), or minor chores (`chore:`).

## Model Tiering & Token Efficiency Policy

This policy explicitly overrides `invoke_subagent`'s default `Model: "inherit"` to invest reasoning where architecture risk lives (decomposition) while keeping implementation execution fast and low-cost:

| Phase / Role | Static Agent (preferred) | Default `Model` | Escalation / Efficiency Rule |
| :--- | :--- | :--- | :--- |
| **Phase 1: Spec Decomposition & Contract Design** | `casaops-planner` *(or flagship Coordinator)* | **`"pro"`** | Always run decomposition on `"pro"` tier. If the coordinator is already on a flagship/pro model, it may plan directly or delegate to `casaops-planner` (`Model: "pro"`) for an isolated pass. If the coordinator is on a lighter tier, **must** invoke `casaops-planner` with `Model: "pro"`. |
| **Phase 2: Parallel Slice Implementation (TDD)** | `casaops-implementer` | **`"flash"`** | Default for all contract-bounded slices. Escalate a specific slice to **`"pro"`** ONLY if: (a) Phase 1 flags `complexity: high` (e.g., non-trivial DAG algorithms, IndexedDB concurrency/migrations, security-sensitive hooks/scripts), or (b) a `"flash"` worker fails twice on a subtle invariant/type edge case. |
| **Phase 3: Automated Sub-PR Review** | `pr-reviewer` | Per `pr-review` skill | Follow `.agents/skills/pr-review/SKILL.md`: `"flash"` for routine UI/tests/chores/storage wiring; `"inherit"` (or `"pro"`) for `src/domain/`, hooks/security scripts, or schema migrations. Reuse idle `pr-reviewer` via `send_message` for delta re-reviews. |

### Non-Negotiable Token Guardrails

1. **Avoid `"flash_lite"` for production TypeScript + TDD slices:** Strict TypeScript (`strict: true`), Biome rules, and coverage gates cause retry loops on `flash_lite` that consume more tokens than `"flash"`.
2. **Prefer static subagents:** Invoke `.agents/agents/casaops-planner.md` and `.agents/agents/casaops-implementer.md` via `invoke_subagent` whenever available (they pre-load `AGENTS.md` and eliminate repeated prompt boilerplate). Fall back to `define_subagent` using [references/slice-prompt-template.md](./references/slice-prompt-template.md) only where static subagents are unavailable.
3. **Zero repo-fishing (micro-scoped briefs):** Never tell a `"flash"` implementer to "read the whole spec" or "explore the codebase". Pass exact spec line ranges, exact owned files, ≤ 3 reference files (for any UI slice touching `src/ui/`, **always** include `docs/design-system.md` and `src/ui/styles/tokens.css` as mandatory read-only references so workers never invent CSS variables or hardcoded colors), frozen exported TypeScript signatures, and exact AC IDs.
4. **Targeted TDD loop, single full verification:** Implementers iterate with `npx vitest run <slice-test-files>` during Red → Green → Refactor, and run the full CI gate (`npm run check && npm run typecheck && npm run test:coverage && npm run build`) **once** in a single batched command before handoff (and `npm run test:e2e` on slices that wire new UI views, tabs, or fixed overlays).
5. **Crisp handoff reports & warm reuse:** Keep planner output concise and implementer handoff reports **≤ 200 words**. Leave each slice's `casaops-implementer` idle (zero token cost) until its sub-PR gets `APPROVE_READY` so review-fix turns reuse warm context via `send_message`.

## Slicing, Wave & Sub-PR Architecture

### Wave-Ordered Slice DAG

Break every spec into **2–6 cohesive sub-PRs** organized into sequential waves:

1. **Wave 0 — Foundation & Frozen Contracts *(1 small PR, when downstream slices share types or deps)***
   - Shared types, interfaces, error codes, shared test fixtures, new canonical tokens in `src/ui/styles/tokens.css` (both `:root` and dark mode), or `package.json` dependency additions.
   - Freezing contracts in Wave 0 eliminates signature drift and merge conflicts across parallel Wave 1+ workers.
2. **Waves 1..N — Parallel Feature Slices *(up to 2–4 concurrent workers per wave)***
   - **Hard Disjoint Ownership Rule:** No two slices in the same wave may create or edit the same file—including barrel files (`src/domain/index.ts`, `src/storage/index.ts`), `src/ui/styles/tokens.css`, or shared fixture files.
   - Target **~150–450 net LOC** (production + tests) per sub-PR.
   - Every sub-PR must independently pass `npm run check`, `npm run typecheck`, `npm run test:coverage` (≥ 90% `src/domain/`, ≥ 80% global, including `src/test/designSystemBoundary.test.ts`), and `npm run build`.
3. **Final Wave — Integration & Wiring *(when needed)***
   - Re-exports in barrel `index.ts` files, cross-slice wiring, end-to-end integration tests, `e2e/ui-audit-scenarios.ts` entries for any new UI views/segments/fixed overlays (verified with `npm run test:e2e`), and closing the originating GitHub Issue.

### Issue Traceability & PR Integration Modes

- **Issue linking invariant:** Use `Refs #<issue>` on all intermediate sub-PRs. Put `Closes #<issue>` **ONLY** on the final slice PR so GitHub does not prematurely close the tracking issue.
- **Mode A — Wave-by-Wave into `main` *(Recommended default)***:
  - Open Wave 0 PR against `main` → review & merge (after user approval) → pull updated `main` → branch all Wave 1 worktrees from `main` → open all Wave 1 PRs against `main` in parallel.
  - Produces clean, independent diffs on GitHub with zero stacked-PR rebase churn.
- **Mode B — Stacked PRs *(Optional when user wants all PRs open before merging Wave 0)***:
  - Branch Wave 1 worktrees from the Wave 0 branch and open each PR with `--base <wave-0-branch>` plus a Stack Map table in the PR body (see [references/slice-prompt-template.md](./references/slice-prompt-template.md)). Retarget to `main` and rebase after Wave 0 merges.

## Step-by-Step Procedure

### Step 1 — Decompose Spec on `"pro"` Tier & Approve Slice Plan

1. Inspect the target spec (`docs/specs/<feature>.md`), its originating GitHub Issue, and existing files in the target layer (`src/domain/`, `src/storage/`, `src/ui/`).
2. **Honor any coordinator Cross-Issue Pre-Contract:** If this spec is running alongside other concurrent issues (per `AGENTS.md` §5), pass the coordinator's Cross-Issue Pre-Contract verbatim to `casaops-planner` (or apply it directly) so Wave 0 `SCHEMA_VERSION` / IndexedDB allocations, shared hot-spot interfaces (`AppRoute`, `DataBackupMenu`, `sampleHousehold`), and qualified accessible test queries align from commit 1 instead of colliding on rebase.
3. Produce the **Wave-Ordered Slice Plan** on `"pro"` tier (via `casaops-planner` with `Model: "pro"`, or directly if the coordinator is already on a pro/flagship model) following the schema in [references/slice-prompt-template.md](./references/slice-prompt-template.md):
   - Every slice specifies: `Slice ID`, `Wave`, `Branch`, `Base`, `Model` (`flash` default or `pro` with justification), `Owned Files` (strictly disjoint within each wave), `Read-Only Ref Files` (≤ 3), `Spec Line Ranges`, `Exported Contracts`, and `Mapped AC IDs`.
   - Verify **100% AC coverage** (every acceptance criterion in the spec belongs to at least one slice) and **zero file overlap** within every wave.
4. Save the plan to `<artifact_dir>/scratch/slice-plan.md` (never commit scratch files to Git).
5. Present the concise Slice Plan summary table to the user and confirm the PR integration mode (Mode A Wave-by-Wave vs Mode B Stacked) before launching workers—unless the user already pre-approved autonomous execution.

### Step 2 — Prepare Isolated Git Worktrees for the Active Wave

Because `invoke_subagent` runs with `Workspace: "inherit"`, parallel subagents MUST NOT share the same git working directory. Before launching a wave, the **coordinator** creates one isolated git worktree per slice outside the repository checkout (so Biome, TypeScript, and Vitest in the main checkout never scan worktrees):

```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
REPO_NAME="$(basename "$REPO_ROOT")"
WT_BASE="$(dirname "$REPO_ROOT")/.worktrees/$REPO_NAME"
mkdir -p "$WT_BASE"
[ -d "$REPO_ROOT/node_modules" ] || npm ci

# `.gitignore` uses `node_modules/` (directory-only), which does not match symlinks.
# Exclude `/node_modules` in local git info/exclude so worktree symlinks never show as untracked.
GIT_EXCLUDE="$(git rev-parse --git-common-dir)/info/exclude"
grep -qxF '/node_modules' "$GIT_EXCLUDE" 2>/dev/null || printf '\n/node_modules\n' >> "$GIT_EXCLUDE"

# Repeat for each slice in the active wave (example for slice S1 from BASE_REF):
SLICE_ID="s1-snapshot-envelope"
BRANCH="feat/storage-snapshot-envelope"
BASE_REF="main" # or upstream slice branch in Mode B
WT_DIR="$WT_BASE/$SLICE_ID"

git worktree add -b "$BRANCH" "$WT_DIR" "$BASE_REF"
# Symlink node_modules unless this slice edits package.json / package-lock.json:
ln -s "$REPO_ROOT/node_modules" "$WT_DIR/node_modules"
```

Verify `git worktree list` shows every active slice on its own branch before spawning subagents.

### Step 3 — Dispatch Parallel `casaops-implementer` Subagents

1. Launch all slices in the current wave **in parallel** using a single `invoke_subagent` call (max 4 concurrent workers per wave, `Workspace: "inherit"`, `Model: "flash"` by default or `"pro"` where flagged in the Slice Plan).
2. Populate each worker's prompt strictly from the **Micro-Scoped Slice Brief Template** in [references/slice-prompt-template.md](./references/slice-prompt-template.md), including:
   - Exact absolute `WORKTREE_DIR` (worker MUST pass `Cwd: WORKTREE_DIR` to every command and only read/write paths inside `WORKTREE_DIR`).
   - Exact spec line ranges and ≤ 3 reference files.
   - Exact owned files and frozen exported TypeScript signatures.
   - Exact AC IDs and edge cases to test via Red → Green → Refactor TDD.
   - Strict prohibition on `git checkout`, `git switch`, `git push`, `gh pr create`, or editing files outside its owned list.
3. Wait for all workers in the wave to report back (≤ 200-word handoff report each).
4. **Failure / escalation handling:** If a `"flash"` worker reports a blocker or fails verification twice on a subtle domain/type/concurrency edge case, escalate that single slice to a fresh `casaops-implementer` with `Model: "pro"` (pointing it at the same `WORKTREE_DIR`) instead of looping indefinitely on `"flash"`.

### Step 4 — Coordinator Verification, Sub-PR Creation & Automated Review Loop

The **coordinator** owns Git commits, pushes, PR creation, and review orchestration so `.agents/hooks.json` (`pr-created-hook.mjs`) triggers cleanly and PR metadata stays consistent:

1. For each completed slice worktree, verify in one batched command:
   ```bash
   git -C "$WT_DIR" status --short
   git -C "$WT_DIR" diff --stat
   ```
   - Confirm only the slice's owned files were created/modified.
   - Confirm zero real personal/household data, secrets, or scratch artifacts exist.
   - Confirm the worker reported passing `npm run check`, `npm run typecheck`, `npm run test:coverage`, and `npm run build` (run a quick check in `$WT_DIR` if anything was modified afterward).
2. Stage **explicit owned file paths** (`git -C "$WT_DIR" add -- <owned-files>` — avoid blind `git add -A`), commit with a Conventional Commit message (in English), push the slice branch, and create the sub-PR using the PR description template in [references/slice-prompt-template.md](./references/slice-prompt-template.md):
   - Intermediate sub-PRs: `Refs #<issue>`
   - Final sub-PR only: `Closes #<issue>`
3. **Automated PR Review Gate:** Immediately spawn `pr-reviewer` for each created sub-PR per `.agents/skills/pr-review/SKILL.md` (multiple independent sub-PRs in the same wave can be reviewed in parallel, 1 `pr-reviewer` per sub-PR).
4. **Review-Fix Loop (warm reuse):**
   - If a sub-PR receives `CHANGES_REQUESTED`, send the blocking findings directly via `send_message` to that slice's **existing idle `casaops-implementer`** to apply minimal fixes + regression tests in `$WT_DIR` and re-run the batched verification command.
   - Coordinator commits & pushes the fix commit, then sends the previous reviewed SHA and new HEAD SHA via `send_message` to that sub-PR's **existing idle `pr-reviewer`** for a delta re-review.
   - Repeat until every sub-PR in the wave has green CI + `APPROVE_READY`.

### Step 5 — Wave Advancement, Cleanup & Final Validation

1. **Merge Gate:** Do **not** merge sub-PRs to `main` without explicit user confirmation (unless the user explicitly instructed autonomous merging once CI is green and `pr-reviewer` returns `APPROVE_READY` with zero unresolved threads).
2. **Advance Wave:** Once the current wave's sub-PRs are merged into `main`:
   ```bash
   git fetch origin && git pull --ff-only
   # Remove completed worktrees, delete merged local slice branches, and prune metadata:
   rm -f "$WT_DIR/node_modules"
   git worktree remove "$WT_DIR"
   git branch -D "$BRANCH"
   git worktree prune
   ```
   *(Removing the symlinked `node_modules` first ensures `git worktree remove` succeeds cleanly, and `-D` cleans up squash-merged local slice branches.)*
3. Repeat Steps 2–5 for the next wave until every slice in the plan is delivered.
4. **Major UI / Workflow Validation:** If the completed spec delivers significant UI or user-facing workflow changes, run `.agents/skills/feature-validation-loop/SKILL.md` on the assembled delivery before merging the final integration PR.
5. **Final Cleanup Check:** Run `git worktree list` to verify only the main repository checkout remains and no orphaned worktrees or local temp branches linger.
