# Pi packages in dots

See [Pi setup](../../docs/pi.md) for installation and use. Keep `docs/pi.md`
concise and user-facing; put agent development guidance here.

## Package & host boundaries

- Stock third-party npm resources are declared in bootstrap's `pi:packages`
  task; `setup.mjs` registers selected sources via Pi's public SDK without
  upgrading caches. Never vendor upstream packages or edit Pi's managed cache.
- This directory is our companion package. List entrypoints explicitly in
  `package.json` (no discovery symlinks); put extensions under
  `extensions/<name>/index.ts`. Keep `extensions/worker-view/` out of
  `pi.extensions` (Rex loads it alone with `-e`).
- Read the installed Pi docs before using extension APIs. Declare Pi host
  libraries as `peerDependencies` (workspace catalog pins dev versions for
  checks); never bundle another Pi runtime.
- Pi does not install local package deps: `runtime:deps` installs the
  production closure and root `deps` adds dev tools. Keep automatic peer
  installs off and honor the root pnpm lockfile and supply-chain policy.
- Ordinary third-party packages follow latest on first install; repeat setup
  must preserve installed versions, filters, unrelated sources, and
  machine-local settings (auth, last model/provider, device identity, state).
  Pin exact versions only for concrete compatibility contracts.

## Validation & testing

- Run `mise run deps`, `mise run //src/pi:check`, and
  `mise run //src/pi:verify-host`. Never run `pi:install` from a worktree or
  merely to test (use isolated temporary homes). Reload changes with `/reload`
  when jobs/workers are idle; CLI/SDK updates require restart.
- After an SDK or source update, run `mise run //src/pi:check` plus a bounded
  native async child launch/result against the installed host (keep smoke
  artifacts outside the repo). Verify proposed default models with a bounded
  live request—catalog presence does not prove account entitlement.
- Any Rex process started by a test must use a disposable server (fresh env,
  socket in the test dir, `--autostart=false`). Never pass the parent's `REX_*`
  or `HOME` to a test Rex process.

## Request reliability

- `extensions/anthropic-request-guard/` owns only the direct Anthropic
  header-to-message-start deadline (Pi owns retries, settlement, auth, catalog,
  and parsing). It uses only public `onResponse`/`onProviderStreamEvent` hooks
  and a request-private abort signal, relying on signal-compliant fetch (in
  stock and test fixtures) and raw `message_start` forwarding.
- On Pi upgrades, run `tests/acceptance/anthropic-request-guard.test.mjs` with
  `PI_GUARD_BASELINE_MS=95000` to compare stock vs guarded startup deadlines,
  cleanup, compaction, and worker outcomes; remove the guard once upstream
  covers the contract. Live model probes require explicit approval.

## Model context

- Separate automatic snapshots, material events, and explicit inspection; never
  reuse inspector text as automatic context.
- Use independently replaceable `systemPromptOptions.sections` for companion
  sources and keep native instruction discovery in `contextFiles`. Pi owns
  diffing, persistence, and compaction checkpoints—add no parallel cache.
- Render snapshots deterministically from semantic state (not clocks,
  heartbeats, event numbers, or worker history). Keep root/slice claims and the
  source-bounded brief intact; bound previews, mark omissions, and expose a
  retrieval path.
- Preserve working agreements, unavailable observations, same-run tool results,
  ownership, branch-local receipts, and cancellation. Test compaction, cold
  resume, and tree navigation in the real host, and track projected context
  growth alongside current size.

## Presentation code

- `src/` holds presentation components composed by extensions (types and tests
  own their API; see `src/README.md` for lifecycle constraints). Importing them
  must have no side effects. Shared primitives belong in `@joshrwolf/pi-kit/ui`.
- Pi owns rendering, layout, input, themes, scheduling, and persistence—use
  public APIs, never inspect private child arrays.
- Project recorded tool data into readonly models before rendering. Rendering
  never mutates state, runs I/O or processes, scans history, reads current
  files to reconstruct history, or repeats highlighting. Tool rows have no
  disposal contract (no per-row timers/watchers).
- Fix renderer ownership and shell mode per row; keep unknown/mixed content
  visible via fallback and images host-owned. Preserve failures, recovery
  paths, missing-result distinctions, and truncation notices (never invent
  durations, success, or nested results).
- Sanitize untrusted text before styling; use native Unicode/width helpers and
  Pi's `highlightCode`/`renderDiff` on recorded content.
- Footer/header setters lack compare-and-restore—do not clear another
  extension's surface on cleanup. Cancel pending dialogs at shutdown; never use
  a stale context after reload.
- Use `dev/` for neutral fixture scenarios built from shipping components. Run
  `mise run //src/pi:verify-terminal` (drives Pi's `InteractiveMode` via its
  public `terminal` option—add no PTY harness; extend
  `tests/fixtures/terminal-host.mjs`) for presentation changes, and verify real
  host transitions plus HTML export (including cold custom-tool exports).
- Use strict, erasable TypeScript and typed consumer tests (MJS tests/fixtures
  are statically linted; `@ts-check` is opt-in).
