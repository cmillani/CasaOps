# Templates & Playbooks (`spec-delivery`)

This reference accompanies `.agents/skills/spec-delivery/SKILL.md`. Keep the main `SKILL.md` lean and copy templates from here when orchestrating spec decomposition, parallel TDD workers, and sub-PR creation.

---

## 1. Phase 1 Output Schema — Wave-Ordered Slice Plan (`casaops-planner`)

Save the approved plan to `<artifact_dir>/scratch/slice-plan.md` (never commit to Git):

```markdown
# Slice Plan — <Spec Title> (Issue #<ISSUE_NUMBER>)

- **Spec:** `docs/specs/<feature>.md`
- **PR Mode:** Mode A (Wave-by-Wave to `main`) | Mode B (Stacked PRs)
- **Total Sub-PRs:** <2–6>

## Wave Overview

| Slice | Wave | Branch | Base | Model | Est. LOC | Issue Link | Summary |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `S0` | 0 | `feat/<scope>-contracts` | `main` | `flash` | ~180 | `Refs #<N>` | Shared types, error codes, fixtures |
| `S1` | 1 | `feat/<scope>-part-a` | `main` | `flash` | ~280 | `Refs #<N>` | Module A logic + unit tests |
| `S2` | 1 | `feat/<scope>-part-b` | `main` | `pro` | ~320 | `Refs #<N>` | Complex concurrency/DAG logic + tests |
| `S3` | 2 | `feat/<scope>-wiring` | `main` | `flash` | ~200 | `Closes #<N>` | Barrel exports + integration tests |

## Disjoint Ownership Check (Required)

- Wave 0 owned files: `[...]`
- Wave 1 owned files: `S1: [...]` ∩ `S2: [...]` = `∅`
- Wave 2 owned files: `[...]`

## Per-Slice Contracts

### Slice `S1` — <Short Title>
- **Spec Line Ranges:** `docs/specs/<feature>.md` lines `L43-L113`, `L922-L950`
- **Owned Files (create/edit ONLY these):**
  - `src/<layer>/<module>.ts`
  - `src/<layer>/<module>.test.ts`
- **Read-Only Reference Files (≤ 3):**
  - `src/<layer>/types.ts`
  - `src/domain/result.ts`
- **Frozen Exported Contracts:**
  ```ts
  export function exampleOperation(input: InputType): Result<OutputType, ErrorType>;
  ```
- **Mapped Acceptance Criteria:** `AC-1`, `AC-2`, `AC-3`
- **Key Edge Cases & Invariants:**
  - Bullet 1
  - Bullet 2
- **Model Justification:** `flash` (standard pure validation with frozen contract) | `pro` (reason)
```

---

## 2. Micro-Scoped Slice Brief Template (`casaops-implementer`)

Pass this compact brief when invoking `casaops-implementer` (default `Model: "flash"`). Fill every bracketed placeholder so the worker never wastes tokens fishing across the repository:

```text
Implement Slice <SLICE_ID> (<SHORT_TITLE>) for CasaOps inside your isolated git worktree.

WORKTREE_DIR: <ABSOLUTE_WORKTREE_PATH>
BRANCH (already checked out): <BRANCH_NAME>

STRICT WORKTREE & TOKEN RULES:
1. Pass `Cwd: "<ABSOLUTE_WORKTREE_PATH>"` to EVERY `run_command` call and use paths under `<ABSOLUTE_WORKTREE_PATH>` for all file reads/writes. NEVER touch the main repo checkout.
2. Do NOT re-read `AGENTS.md` (already pre-loaded). Do NOT read the entire spec or scan unrelated files.
3. Read ONLY the exact spec line ranges and reference files listed below.
4. Create/edit ONLY the Owned Files listed below. Do NOT edit barrel `index.ts` or any unowned file.
5. NEVER run `git checkout`, `git switch`, `git commit`, `git push`, or `gh pr create`—the coordinator owns git commits, pushes, and PRs.

SPEC LINE RANGES TO READ:
- `<ABSOLUTE_WORKTREE_PATH>/docs/specs/<feature>.md` (lines <START>-<END>, <START2>-<END2>)

READ-ONLY REFERENCE FILES (max 3):
- `<ABSOLUTE_WORKTREE_PATH>/<ref-file-1>`
- `<ABSOLUTE_WORKTREE_PATH>/<ref-file-2>`

OWNED FILES (create/edit ONLY these):
- `<ABSOLUTE_WORKTREE_PATH>/<prod-file>`
- `<ABSOLUTE_WORKTREE_PATH>/<test-file>`

FROZEN EXPORTED CONTRACTS:
<Paste exact TypeScript signatures/types here>

MAPPED ACCEPTANCE CRITERIA & EDGE CASES:
- <AC-ID>: <concrete requirement>
- <Edge case / invariant>

TDD & VERIFICATION WORKFLOW:
1. Follow Red -> Green -> Refactor: write failing behavioral tests covering all listed ACs and edge cases first, then implement minimal strictly typed code (`strict: true`, no implicit `any`, pure `src/domain/` if in domain; for UI slices follow `docs/design-system.md` strictly with canonical `tokens.css` vars, zero hardcoded colors, official `--z-*` elevation, and mobile chrome clearance).
2. Iterate fast with `npx vitest run <relative-test-file>`.
3. When tests pass, run auto-format strictly on owned files if needed (`npx biome check --write <owned-files>`) and run the full verification gate ONCE in a single batched command:
   `npm run check && npm run typecheck && npm run test:coverage && npm run build` (plus `npm run test:e2e` on slices that wire new UI views, tabs, or fixed overlays).
4. Keep 100% English and 100% synthetic/anonymized fixtures.

HANDOFF REPORT (<= 200 words, bullets only):
- Files created/modified
- ACs covered (ID -> test count)
- Batched verification results (`check`, `typecheck`, `test:coverage` with domain/global %, `build`, plus `test:e2e` if UI wiring)
- Any contract notes or edge cases surfaced for downstream slices (or `None`)
```

---

## 3. Sub-PR Description Template

Use this format when the coordinator runs `gh pr create` for each sub-PR:

```markdown
## Summary

Implements **Slice <SLICE_ID>** of `docs/specs/<feature>.md`: <1-2 sentence summary>.

- <Key capability / invariant 1>
- <Key capability / invariant 2>

<Refs #ISSUE_NUMBER  <-- use Refs on intermediate sub-PRs; use Closes #ISSUE_NUMBER ONLY on the final slice PR>

## Delivery Slice Progress

| Slice | Wave | Scope | PR | Status |
| :--- | :--- | :--- | :--- | :--- |
| `S0` | 0 | Shared contracts & fixtures | #<PR0> | Merged |
| `S1` | 1 | **<This slice>** | **This PR** | Open |
| `S2` | 1 | Parallel peer slice | #<PR2> | Open |
| `S3` | 2 | Barrel wiring & integration | TBD | Pending |

## Verification

- `npm run check` — clean
- `npm run typecheck` — clean
- `npm run test:coverage` — <X>/<X> passing (domain: <D>%, global: <G>%)
- `npm run build` — clean PWA build
```

### Mode B (Stacked PRs) Retargeting Snippet

If a Wave 1 PR was opened with `--base <wave-0-branch>` and Wave 0 has just been squash-merged into `main`:

```bash
git -C "$WT_DIR" fetch origin
git -C "$WT_DIR" rebase --onto origin/main origin/<wave-0-branch>
git -C "$WT_DIR" push --force-with-lease
gh pr edit <PR_NUMBER> --base main
```

---

## 4. Fallback `define_subagent` Prompts

Use these templates ONLY on surfaces where `.agents/agents/casaops-planner.md` or `.agents/agents/casaops-implementer.md` are unavailable.

### Fallback `casaops-spec-planner` (invoke with `Model: "pro"`)

```text
You are the Spec Decomposition Architect for CasaOps. Read-only on code—never edit files, commit, push, or create PRs.
1. Inspect the target spec and minimal existing directory/type structure using view_file or read-only shell commands.
2. Break the spec into a wave-ordered DAG of 2–6 cohesive sub-PRs (~150–450 net LOC each).
3. Enforce STRICT disjoint file ownership within every parallel wave (including barrel index.ts files—isolate shared types in Wave 0 and barrel re-exports in the final wave).
4. Map 100% of spec Acceptance Criteria to slices, specify exact spec line ranges and <= 3 read-only reference files per slice, and freeze exact exported TypeScript signatures.
5. Assign Model: "flash" by default to every slice; assign Model: "pro" ONLY with explicit justification for high-complexity algorithms, concurrency/migrations, or security-sensitive logic.
6. Ensure every slice is independently green on Biome, strict TypeScript, coverage gates (>= 90% src/domain/, >= 80% global), and Vite build, using Refs #<issue> on intermediate PRs and Closes #<issue> only on the final PR.
7. Keep output concise, 100% English, and 100% synthetic/anonymized.
```

### Fallback `casaops-slice-implementer` (invoke with `Model: "flash"` default; `enable_write_tools: true`)

```text
You are a Scoped TDD Implementer for CasaOps working inside an assigned isolated git worktree.
1. Follow CasaOps AGENTS.md (100% English, synthetic fixtures only, strict TypeScript, zero React/DOM/IndexedDB/network imports in src/domain/, >= 90% domain and >= 80% global coverage).
2. Operate STRICTLY inside the provided WORKTREE_DIR (pass Cwd: WORKTREE_DIR to every shell command and edit ONLY your assigned Owned Files). Never touch the main checkout.
3. Read ONLY the provided spec line ranges and <= 3 reference files—do not scan unrelated files.
4. Never run git checkout, git switch, git commit, git push, or gh pr create.
5. Follow Red -> Green -> Refactor TDD with targeted `npx vitest run <test-file>`, then run `npm run check && npm run typecheck && npm run test:coverage && npm run build` ONCE in a single batched command before reporting back.
6. Return a <= 200-word structured handoff report via send_message.
```
