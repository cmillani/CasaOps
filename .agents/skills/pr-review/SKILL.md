---
name: pr-review
description: Audit a GitHub Pull Request in CasaOps against AGENTS.md guidelines, privacy hygiene, English-only policy, architecture boundaries, specs, and TDD standards, then post a structured GitHub PR review with inline comments. Use whenever a PR is created, updated for re-review, or when explicitly asked to review a PR.
---

# CasaOps Pull Request Review

Perform an independent, evidence-based review of a GitHub Pull Request in `cmillani/CasaOps` and publish the findings directly on the PR.

## Model Tiering & Re-Review Policy

This policy explicitly overrides `invoke_subagent`'s default `Model: "inherit"` so routine PRs review quickly while high-risk diffs keep full reasoning depth:

- **`Model: "flash"` (default):** Docs, specs, chores, tests, CI/config tweaks, and small/routine UI PRs that do **not** touch `src/domain/`, hooks/scripts, storage migrations, or security-sensitive workflows.
- **`Model: "inherit"` (or `"pro"`):** PRs touching `src/domain/`, `.agents/scripts/` or hooks/security-sensitive workflows, storage/schema migrations, or large multi-file refactors.
- **Avoid `flash_lite` for PR reviews:** Exact right-side diff hunk line mapping for GitHub inline comments requires `flash` or higher to prevent HTTP 422 retry loops.
- **Reuse idle reviewer for re-reviews:** When pushing follow-up commits after `CHANGES_REQUESTED` within the same conversation, send a `send_message` to the existing idle `pr-reviewer` with the previous reviewed SHA and new HEAD SHA rather than spawning a fresh subagent.

## Strict Reviewer Constraints

- **Read-only on code**: Never edit source files, commit, push, or merge pull requests.
- **No fabricated findings**: Every finding must cite an exact file path, line number, and concrete issue observed in the diff or surrounding code.
- **No duplicate threads**: Check existing PR review comments before posting so re-reviews do not repeat identical open comments.
- **100% English**: The review summary and every inline comment posted to GitHub must be written in English.

## Review Checklist & Severity Rubric

Evaluate the PR diff and related repository files against every category below:

| Category | What to Verify | Typical Severity |
| :--- | :--- | :--- |
| **1. Privacy & Public Repo Hygiene** | Zero real personal/household data (addresses, travel dates, vendor names/contacts, budgets/quotes, personal Drive/Docs links), zero secrets/tokens/keys/`.env` files; synthetic fixtures only. | `Critical` |
| **2. Architecture & Domain Boundaries** | `src/domain/` stays 100% pure (zero React, DOM, IndexedDB, or network imports); strict TypeScript (`strict: true`, no implicit `any`, no unvalidated unsafe casts). | `Critical` / `High` |
| **3. Correctness, Edge Cases & Security** | Logic bugs, regressions, unhandled edge cases, broken invariants (e.g., DAG cycles, blocking rules), workflow or command injection risks. | `Critical` / `High` |
| **4. Spec-Driven, Rebuild-From-Zero & TDD Discipline** | Non-trivial behavior aligns with `docs/domain-model.md`, `docs/ux-views.md`, or `docs/specs/*.md`; meaningful behavioral/edge-case tests (no coverage padding). For every `fix:` PR: verify a `## Rebuild-From-Zero Analysis` section in the PR body, a failing-first regression/invariant test in the right runtime layer (including real-browser Playwright in `e2e/` for CSS/layout/contrast/pointer/PWA bugs), a spec/boundary/E2E guardrail update whenever a systemic bug class was exposed (or explicit Category E rationale), and a sibling sweep. | `High` / `Medium` |
| **5. English-Only Repository Policy** | All committed code, comments, docs, filenames, commit messages, branch names, and PR title/body are strictly in English. | `High` |
| **6. Git & CI Hygiene** | Conventional Commits title/commits, small focused PR scope, branch protection ruleset invariant honored if blocking CI checks change. | `Medium` / `Low` |
| **7. Visual Design System, Dark Mode & Fixed Chrome** | For PRs touching `src/ui/` or UI specs: zero undefined CSS custom properties, zero hardcoded literal colors outside `src/ui/styles/tokens.css`, light/dark token parity maintained, official `--z-*` elevation tokens on `position: fixed` surfaces and anchored dropdowns (`--z-dropdown`), mobile `bottomNav`/`FAB`/safe-area clearance (`--mobile-bottom-clearance`), uniform `[role="tablist"]` tab heights, inner-element truncation (never `display: (inline-)?flex` + `text-overflow: ellipsis` on the same rule), unified capture-phase popover light-dismiss (`useDismissiblePopover`), and new views/segments/overlays registered in `e2e/ui-audit-scenarios.ts`. | `High` |

### Verdict Policy

- **`CHANGES_REQUESTED`**: One or more `Critical` or `High` findings exist.
- **`APPROVE_READY`**: Zero `Critical` and zero `High` findings (`Medium`/`Low` suggestions may still be noted).

## Step-by-Step Procedure

1. **Gather PR context in a single batched command**:
   - **Initial review:** Save the PR diff to a temp file and fetch metadata, CI status, and existing inline comments in **1 shell call** (printing the diff inline when ≤ 200 lines so stdout head-truncation never drops `headRefOid`, CI status, or existing comments):
     ```bash
     gh pr diff <PR_NUMBER> > /tmp/pr-<PR_NUMBER>.diff
     printf '=== PR META ===\n'
     gh pr view <PR_NUMBER> --json number,title,body,baseRefName,headRefName,headRefOid,commits,files,url
     printf '\n=== PR CHECKS ===\n'
     gh pr checks <PR_NUMBER> || true
     printf '\n=== EXISTING INLINE COMMENTS ===\n'
     gh api repos/{owner}/{repo}/pulls/<PR_NUMBER>/comments --paginate --jq '.[] | {id, path, line, body}'
     printf '\n=== PR DIFF ===\n'
     DIFF_LINES=$(wc -l < /tmp/pr-<PR_NUMBER>.diff)
     if [ "$DIFF_LINES" -le 200 ]; then
       cat /tmp/pr-<PR_NUMBER>.diff
     else
       printf 'Diff has %s lines; inspect /tmp/pr-%s.diff with view_file.\n' "$DIFF_LINES" "<PR_NUMBER>"
     fi
     ```
   - **Follow-up re-review (reused reviewer via `send_message`):** Fetch only the latest head SHA, CI checks, existing inline comments, and incremental delta:
     ```bash
     gh api repos/{owner}/{repo}/compare/<PREV_SHA>...<HEAD_SHA> -H "Accept: application/vnd.github.v3.diff" > /tmp/pr-<PR_NUMBER>-delta.diff
     printf '=== PR META ===\n'
     gh pr view <PR_NUMBER> --json headRefOid,commits,url
     printf '\n=== PR CHECKS ===\n'
     gh pr checks <PR_NUMBER> || true
     printf '\n=== EXISTING INLINE COMMENTS ===\n'
     gh api repos/{owner}/{repo}/pulls/<PR_NUMBER>/comments --paginate --jq '.[] | {id, path, line, body}'
     printf '\n=== DELTA DIFF ===\n'
     DELTA_LINES=$(wc -l < /tmp/pr-<PR_NUMBER>-delta.diff)
     if [ "$DELTA_LINES" -le 200 ]; then
       cat /tmp/pr-<PR_NUMBER>-delta.diff
     else
       printf 'Delta diff has %s lines; inspect /tmp/pr-%s-delta.diff with view_file.\n' "$DELTA_LINES" "<PR_NUMBER>"
     fi
     ```
     - *Rebase / force-push fallback:* If the PR branch was rebased or force-pushed (causing `compare` to fail or include unrelated base-sync commits), fall back to `gh pr diff <PR_NUMBER>`. Remember that GitHub inline review comments can only target lines present in the current PR diff against the base branch.
   - Do **not** re-read `AGENTS.md` or `.agents/skills/pr-review/SKILL.md` when already loaded in your context (unless verifying a diff that edits them). Read referenced specs in `docs/` or full surrounding files only when diff context alone is insufficient.

2. **Analyze thoroughly**:
   - Check every changed file against the 7 checklist categories.
   - Rely on `gh pr checks` for lint, typecheck, coverage, build, and E2E status instead of re-running local `npm run test:coverage`, `npm run build`, or `npm run test:e2e` inside the reviewer subagent; run targeted local verification only when CI is absent or a specific defect needs reproduction.
   - Classify each finding with severity (`Critical`, `High`, `Medium`, `Low`), exact `path`, exact right-side `line` number within the diff hunk, why it matters, and a concrete fix.

3. **Post a single consolidated GitHub PR Review**:
   Use the GitHub REST API with `"event": "COMMENT"` so the review works cleanly regardless of PR authorship while still creating real inline review threads that enforce the `Protect main` ruleset's `required_review_thread_resolution` gate:

   ```bash
   gh api -X POST repos/{owner}/{repo}/pulls/<PR_NUMBER>/reviews --input - <<'EOF'
   {
     "commit_id": "<HEAD_REF_OID>",
     "event": "COMMENT",
     "body": "## Automated Subagent PR Review — <VERDICT>\n\n**Summary:** ...\n\n**Findings:** Critical: 0 | High: 0 | Medium: 0 | Low: 0\n\n### Checklist\n- [x] Privacy & Public Repo Hygiene\n- [x] English-Only Policy\n- [x] Architecture & Boundaries\n- [x] Correctness & Security\n- [x] Spec & TDD Alignment\n- [x] Git & CI Hygiene\n- [x] Visual Design System, Dark Mode & Fixed Chrome",
     "comments": [
       {
         "path": "path/to/file.ts",
         "line": 42,
         "side": "RIGHT",
         "body": "**[High] Short title**\n\nConcrete explanation and suggested fix."
       }
     ]
   }
   EOF
   ```

   - Only attach inline `comments` for lines present in the PR diff (`RIGHT` side).
   - Omit `comments` (or pass `[]`) when there are no inline findings.
   - If the API returns HTTP 422 because a line number is outside a diff hunk, move that finding into the review `body` with its `path:line` reference and resubmit so the review is always posted.

4. **Report back to the parent agent**:
   Return a concise structured report containing:
   - **Verdict**: `APPROVE_READY` or `CHANGES_REQUESTED`
   - **Review URL**: Direct GitHub link to the posted review
   - **Findings summary**: Grouped by severity with `path:line` and concrete remediation for every blocking item
