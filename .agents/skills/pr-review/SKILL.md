---
name: pr-review
description: Audit a GitHub Pull Request in CasaOps against AGENTS.md guidelines, privacy hygiene, English-only policy, architecture boundaries, specs, and TDD standards, then post a structured GitHub PR review with inline comments. Use whenever a PR is created, updated for re-review, or when explicitly asked to review a PR.
---

# CasaOps Pull Request Review

Perform an independent, evidence-based review of a GitHub Pull Request in `cmillani/CasaOps` and publish the findings directly on the PR.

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
| **4. Spec-Driven & TDD Discipline** | Non-trivial behavior aligns with `docs/domain-model.md`, `docs/ux-views.md`, or `docs/specs/*.md`; meaningful behavioral/edge-case tests (no coverage padding); regression tests for bug fixes. | `High` / `Medium` |
| **5. English-Only Repository Policy** | All committed code, comments, docs, filenames, commit messages, branch names, and PR title/body are strictly in English. | `High` |
| **6. Git & CI Hygiene** | Conventional Commits title/commits, small focused PR scope, branch protection ruleset invariant honored if blocking CI checks change. | `Medium` / `Low` |

### Verdict Policy

- **`CHANGES_REQUESTED`**: One or more `Critical` or `High` findings exist.
- **`APPROVE_READY`**: Zero `Critical` and zero `High` findings (`Medium`/`Low` suggestions may still be noted).

## Step-by-Step Procedure

1. **Gather PR context**:
   ```bash
   gh pr view <PR_NUMBER> --json number,title,body,baseRefName,headRefName,headRefOid,commits,files,reviews,comments,url
   gh pr diff <PR_NUMBER> --name-only
   gh pr diff <PR_NUMBER>
   gh api repos/{owner}/{repo}/pulls/<PR_NUMBER>/comments --paginate --jq '.[] | {path, line, body}'
   ```
   Read `AGENTS.md`, any referenced specs in `docs/`, and full surrounding files whenever diff context alone is insufficient to verify correctness.

2. **Analyze thoroughly**:
   - Check every changed file against the 6 checklist categories.
   - Verify whether any `run_command` checks (lint, typecheck, tests, script verification) are relevant and inspect CI check status via `gh pr checks <PR_NUMBER>` if workflows exist.
   - Classify each finding with severity (`Critical`, `High`, `Medium`, `Low`), exact `path`, exact right-side `line` number within the diff hunk, why it matters, and a concrete fix.

3. **Post a single consolidated GitHub PR Review**:
   Use the GitHub REST API with `"event": "COMMENT"` so the review works cleanly regardless of PR authorship while still creating real inline review threads that enforce the `Protect main` ruleset's `required_review_thread_resolution` gate:

   ```bash
   gh api -X POST repos/{owner}/{repo}/pulls/<PR_NUMBER>/reviews --input - <<'EOF'
   {
     "commit_id": "<HEAD_REF_OID>",
     "event": "COMMENT",
     "body": "## Automated Subagent PR Review — <VERDICT>\n\n**Summary:** ...\n\n**Findings:** Critical: 0 | High: 0 | Medium: 0 | Low: 0\n\n### Checklist\n- [x] Privacy & Public Repo Hygiene\n- [x] English-Only Policy\n- [x] Architecture & Boundaries\n- [x] Correctness & Security\n- [x] Spec & TDD Alignment\n- [x] Git & CI Hygiene",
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
