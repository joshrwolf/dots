---
name: ship-it
description: Commit, push, open or update PRs, and shepherd them through CI and automated reviews until merge-ready ("ship it", "ship it and rip it"). Do not use for unrequested merges, auto-merge, or deployments.
---

# Ship it

Publish the relevant work and shepherd the PR to merge-readiness. Loading this
skill grants no authority; honor the user's request and repository policy
(direct push without a PR when policy calls for it). For goal work, use `goals`
for the mandate and handoff. Load `shipping-context` when available for private
host and company guidance.

## Finish line

- **Default (`ship it` / `ship it and rip it` / any authorized PR):** commit,
  push, create/update the PR, enroll with `dots github watch add <url> --json`,
  shepherd through CI and automated reviews until merge-ready, then notify the
  user with the PR link and verdict.
- **Merge when ready:** merge once required CI is green and required approvals
  are satisfied **only** when explicitly authorized by the user.
- **Publish-only:** stop right after opening/updating only if asked for a draft
  or publish-only.

## Hard limits

- Never merge without explicit authorization, enable auto-merge, deploy, or ping
  people / request human reviewers unprompted.
- Never push to `upstream` in a fork workflow, blind force-push, disable or
  substitute commit signing, or improvise credentials.
- Prefix AI-generated **PR bodies and comments/replies** with `:robot:`—**never
  PR titles**.

## Route, commit, and publish

1. **Route:** Confirm remotes and push URLs. In a fork workflow, push to
   `origin` and target `upstream` with explicit repository, base, and source
   owner/branch. Update an existing PR for that branch (or shared write set)
   rather than duplicating it; default new PRs to ready unless asked for a
   draft, and preserve existing draft state.
2. **Commit & verify:** Stage only relevant work, run repository checks, and
   honor configured signing on every commit/amend/rebase. Use
   `--force-with-lease` only after reconciling remote updates. Fail closed
   (`set -e`; verify push succeeded and remote head moved before creating a PR
   or replying).
3. **Describe & verify:** Explain purpose, why it matters, and material
   limitations (with issue `Closes`/`Refs`; no file inventories or unrequested
   test sections). Pass multiline bodies via `--body-file`. Verify with:
   ```sh
   gh pr view <url> --json baseRefName,headRefOid,headRepositoryOwner,isDraft,title
   dots github watch add <url> --json
   ```

## Shepherd through CI and the bot swarm

Use `dots github pr <url>` for the combined PR view (state, head SHA, merge
state, review decision, non-passing checks with `Details:` links, top-level
reviews, issue comments, and unresolved threads with `ThreadRef`s).

- **Poll & debounce:** set bounded `wake` checks on
  `dots github pr <url> --digest` (`on: change`) so every tick tracks CI,
  reviews, comments, threads, and merge state. Size the interval to the repo's
  actual CI and reviewer cadence (shorter for fast CI, longer to debounce
  multi-bot review waves on slow CI, with backoff on long runs). Wait for the
  review wave to settle on the current head (`status:"done"` / reviewers at
  `@ <head>`) before pushing fixes; fast-path only deterministic
  compile/lint/test failures.
- **Bot swarm & human-owned bots:** automated reviewers often post under human
  GitHub accounts (review banners, bot personas, per-commit reviews)—treat them
  as bots, not authoritative human mandates. Stay in control of the PR: judge
  each comment on its merits against the PR's goal, repo idioms, and the cost
  of another CI/review cycle. Never assume a bot is right—it is fine to say no
  with brief technical rationale, skip low-value nits when the PR is otherwise
  good, or solve the underlying problem a better way than suggested (including
  a larger cleanup rather than a bandaid).
- **Replies, resolution & stuck gates:** reply concisely with `:robot:` and
  resolve bot threads—including human-owned bots—with
  `dots github reviews reply <ref> --body ":robot: ..." --resolve` (or
  `resolve <ref>`). Leave threads open only for genuine human reviewers. If a
  human-owned bot stays stuck blocking merge with `CHANGES_REQUESTED` on an
  objection you disagree with, escalate to the user instead of caving.
- **Split CI & readiness:** diagnose Actions with `dots github ci` and external
  providers (`Details:` links) with `shipping-context`. Separate blocking vs.
  advisory failures, rebase on base drift, and never re-sign an already-signed
  commit for a remote signing-check flake. Confirm readiness with a fresh
  `dots github pr <url>` check; cancel wakes when done. For multi-PR campaigns,
  keep a concise running status of ready, blocked, and merged PRs.

## Error recovery

| Failure / blocker | Action |
|---|---|
| Commit or signing times out | Wait if the process is still running; on timeout check `ps` and `git status` for late completion, run `git rebase --abort` if rebasing, stop publication, and wait for the user. |
| `git push` rejected | Fetch and inspect `git ls-remote` + remote commits before rebasing or retrying `--force-with-lease`. |
| `gh pr create` / `gh pr edit` fails or hangs | Check `gh pr list --head <branch>` before retrying; if `gh pr create` hangs, create via `gh api -X POST repos/<owner>/<repo>/pulls --input <json>`. |
| `dots github watch add` fails | Report publication separately and retry only `dots github watch add <url> --json`; never recreate the PR. |
| Missing auth, ambiguous remote, stuck invalid `CHANGES_REQUESTED`, or human-only gate | Stop and ask directly in chat, reporting the PR link, inspected SHA, CI/review state, and exact input needed. |
