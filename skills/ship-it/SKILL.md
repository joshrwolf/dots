---
name: ship-it
description: Commit, push, open or update PRs, and shepherd them through CI and automated reviews until merge-ready ("ship it", "ship it and rip it"). Do not use for unrequested merges, auto-merge, or deployments.
---

# Ship it

Publish the relevant work and shepherd the PR to merge-readiness. Honor repo
policy (direct push when policy calls for it); use `goals` for goal mandates
and load `shipping-context` when available for private host/company rules.

## Finish line & hard limits

- **Default (`ship it` / `ship it and rip it`):** commit, push, create/update
  the PR, enroll with `dots github watch add <url> --json`, shepherd through CI
  and automated reviews until merge-ready, then report the PR link and verdict.
  Stop right after opening/updating only if asked for a draft or publish-only.
- Never merge without explicit authorization, enable auto-merge, deploy, or
  ping people / request human reviewers unprompted.
- Never push to `upstream` in a fork workflow, blind force-push, disable or
  substitute commit signing, or improvise credentials.
- Prefix AI-generated **PR bodies and comments/replies** with `:robot:`—**never
  PR titles**.

## Route, check, and publish

1. **Route:** Confirm remotes and push URLs. In a fork, push to `origin` and
   target `upstream` with explicit repo, base, and `owner:branch`. Update an
   existing PR for the branch or shared write set instead of duplicating it;
   default new PRs to ready unless asked for a draft, preserving existing draft
   state.
2. **Pre-push checks & push:** Run fast local equivalents of triggered CI
   checks before pushing, and run any repo-provided local pre-review CLI on
   non-trivial changes when it saves a CI/review round-trip. Honor configured
   signing on every commit/amend/rebase; fail closed (`set -e`; verify push
   succeeded and remote head moved before creating a PR or replying).
3. **Describe & verify:** Link issues (`Closes`/`Refs`), omit file inventories
   and unrequested test sections, pass multiline bodies via `--body-file`, and
   verify:
   ```sh
   gh pr view <url> --json baseRefName,headRefOid,headRepositoryOwner,isDraft,title
   dots github watch add <url> --json
   ```

## Shepherd through CI and the bot swarm

Use `dots github pr <url>` for the combined PR view (checks + `Details:` links,
reviews, comments, and unresolved threads with `ThreadRef`s).

- **Poll & debounce:** set bounded `wake` checks on
  `dots github pr <url> --digest` (`on: change`). Wait for the review wave to
  settle on the current head (`status:"done"` / `@ <head>`) before pushing
  fixes; fast-path only deterministic build/lint/test failures.
- **Bots & threads:** treat automated reviewers—including human GitHub accounts
  with bot banners or personas—as bots. Skip low-value nits on an otherwise
  green/approved PR. Reply with `:robot:` and resolve bot threads via
  `dots github reviews reply <ref> --body ":robot: ..." --resolve` (or
  `resolve <ref>`). Where a reviewer re-evaluates the **same head** on a
  writer's reply (resolving alone starts nothing), reply with rationale instead
  of pushing. Leave threads open only for genuine humans; escalate stuck
  invalid `CHANGES_REQUESTED` from a human-owned bot to the user instead of
  caving.
- **Split CI & readiness:** diagnose Actions with `dots github ci` and external
  providers via `shipping-context`. Never re-sign a locally valid signed commit
  for a remote signing-check flake. Confirm readiness with a fresh
  `dots github pr <url>` and cancel wakes when done.

## Error recovery

| Failure / blocker | Action |
|---|---|
| Commit or signing times out | Wait if still running; on timeout check `ps` and `git status`, run `git rebase --abort` if rebasing, stop publication, and wait for the user. |
| `git push` rejected | Fetch and inspect `git ls-remote` + remote commits before rebasing or retrying `--force-with-lease`. |
| `gh pr create` / `gh pr edit` fails or hangs | Check `gh pr list --head <branch>` first; if `gh pr create` hangs, use `gh api -X POST repos/<owner>/<repo>/pulls --input <json>`. |
| `dots github watch add` fails | Report publication separately and retry only `dots github watch add <url> --json`; never recreate the PR. |
| Missing auth, ambiguous remote, stuck invalid `CHANGES_REQUESTED`, or human-only gate | Stop and ask in chat with the PR link, inspected SHA, CI/review state, and exact input needed. |
