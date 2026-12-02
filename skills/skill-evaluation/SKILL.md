---
name: skill-evaluation
description: Lint, ablate, and audit Agent Skills using dots static checks, Promptfoo with headless Pi, papercuts, and Pi session logs. Use when auditing skill quality or usage, running a periodic skill checkup, verifying a skill edit, or testing whether a skill beats a no-skill baseline. Do not use for ordinary unit tests or one-off manual code reviews.
---

# Skill evaluation

Measure real agent behavior and skill hygiene before changing or keeping skills.
Keep machine-local eval outputs under `~/.local/state/dots/skill-evals/`, never
in Git.

## 1. Static lint (Layer 1 — fast, deterministic)

Run the built-in linter first to catch frontmatter errors, broken relative
links, description overlap, and `dots` CLI command/flag drift:

```sh
dots skills lint skills/ private/skills/
```

Verify exit status `0` and `0 error(s)` before moving on. Use `--strict` to also
gate on warnings.

## 2. Semantic code-smell lint (Layer 2 — Promptfoo + Pi)

Check trigger clarity, concrete verification steps, real Error Recovery tables,
and prompt bloat across one or more skill directories:

```sh
node evals/skills/lint-all.mjs skills/ private/skills/
```

Verify the printed summary table and inspect
`~/.local/state/dots/skill-evals/lint-latest.json` for per-check reasons.

## 3. Behavioral & trajectory ablation (Promptfoo + Pi)

Compare a baseline (e.g. `--no-skills`) against a candidate skill using
`evals/skills/pi-provider.mjs` and a Promptfoo suite:

```sh
mkdir -p ~/.local/state/dots/skill-evals
pnpm dlx promptfoo@0.126.0 eval -c evals/skills/golang-ablation.yaml --no-cache -j 4 -o ~/.local/state/dots/skill-evals/ablation.json
```

Verify `0 errors` in the Promptfoo summary, then run the blind randomized A/B
judge over the generated artifacts:

```sh
node evals/skills/blind-judge.mjs ~/.local/state/dots/skill-evals/ablation.json
```

Judge skills on **pass rate, trajectory (turns, tool errors), blind code
quality, and cost** separately. Cut words or retire skills that add cost without
beating the baseline.

## 4. Harvest real failures

Check recorded friction before inventing synthetic prompts:

```sh
dots papercut list
```

Turn recurring papercuts into concrete eval cases; fix the underlying CLI or
tool first when the tool's shape is the root cause, then close fixed entries
with `dots papercut resolve <id> --note "..."`.

## 5. Periodic checkup (usage, error rates, and drift)

Run this every few weeks (locally and on any remote Rex hosts) to verify that
skill changes actually improved real sessions:

1. **Papercuts:** Run `dots papercut list` on each host and group by `skill`/`tool`.
2. **Installed-catalog drift:** Compare `ls ~/.local/share/dots/skills/` on each
   host against tracked `skills/` and `private/skills/` to catch unmanaged or
   auto-installed skills.
3. **Pi session audit (`~/.pi/agent/sessions/**/*.jsonl`, last 14–30 days):**
   Inspect JSONL tool calls and results with `node` (never commit captures) to
   measure:
   - **Skill invocations:** direct `read` of `SKILL.md` and `worker_spawn`
     `skills: [...]` preloads — flag zero-use skills or reflexive preloads.
   - **Co-loading:** verify companion skills load together when expected (e.g.
     environment-specific shipping context alongside `ship-it`).
   - **Tool-error rate per skill:** count `isError: true` tool results in
     sessions that loaded each skill; inspect the actual error strings to fix
     CLI/environment root causes before adding prose.
4. **Re-lint any edits:** Re-run `dots skills lint` and
   `node evals/skills/lint-all.mjs <changed-skills>` before committing.

## Error recovery

| Failure | Action |
|---|---|
| `dots skills lint` reports `dots-command-drift` | Check `dots <cmd> --help`; update the stale command in `SKILL.md` or fix the CLI. |
| Promptfoo JS assertion fails with `Got type object` | Ensure every custom JS assertion returns `{ pass, score, reason }` with a finite numeric `score`. |
| `pi-provider.mjs` times out | Raise `timeoutSec` in provider config and verify `pi-provider.mjs` uses async `spawn` (never `spawnSync`). |
| `blind-judge.mjs` fails JSON parse | Inspect the raw judge output in the results JSON; rerun that single pair rather than discarding the whole suite. |
| `pnpm dlx promptfoo@...` fails offline or registry stalls | Verify network access or use the cached version; do not add `promptfoo` to root `package.json`. |
