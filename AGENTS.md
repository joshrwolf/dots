# dots

Native mise machine setup: `home/` mirrors `$HOME`, `bootstrap/` owns installed
modules, and `bootstrap/source/` owns source acquisition.

## Design

- Greenfield, single-user repo: breaking changes are welcome. Choose the
  simplest correct design and update callers, config, and docs together instead
  of keeping shims, aliases, or deprecated paths.
- Files describe only the current state. Delete replaced code, config, tests,
  docs, comments, and instructions completely—no legacy paths, "formerly"/"no
  longer" notes, migration guides, or tombstones (git history and dots tasks
  keep the record). Migrate or reset machine-local data once by decision, then
  delete the migration code.

## Agent-facing tools and instructions

Applies to Pi extensions, skills, and `AGENTS.md` files.

- Build on the host and existing CLIs; add a tool only for what an agent cannot
  do reliably with them.
- Constrain what has one right answer (schemas, enums, validation, errors
  listing valid choices); leave judgment to the model with short criteria and
  real data. Read host facts (models, catalogs, settings) at runtime rather
  than hardcoding lists.
- State goals, constraints, and stopping points, not step-by-step scripts; drop
  prose that a tool's schema or description already carries.
- Try new tools in the real host. Fix the tool's shape before adding prose when
  an agent repeats a mistake, and remove tools/workarounds once upstream makes
  them unnecessary.

## Documentation

- Plain English, present tense, active voice. Start with purpose; link to CLI
  help, types, tests, or manifests instead of copying inventories.
- Keep one authoritative explanation; delete unused designs and research
  reports. Leave upstream-owned and generated docs to their owners/generators.

## Instructions and skills

- Use native `AGENTS.md` discovery; add no `CLAUDE.md` compatibility links.
- Keep skills flat at `skills/<name>/SKILL.md` (`name` and `description`
  frontmatter, relative supporting paths), committed in their public or private
  owning repo with no ownership prefix. Keep shared guidance portable and retain
  upstream licenses (such as `skills/LICENSE-cc-skills-golang`).
- Native groups own deployment and shared discovery (see
  [skill setup](docs/skills.md)): no per-agent per-skill links, no private links
  in public source, and do not edit the ignored `rex` skill (`rex skill setup`
  owns it).

## Upstream code

- Consume upstream by default via pinned releases and public APIs, unedited.
  Check upstream before working around a defect, and remove workarounds once
  upstream fixes it.
- Never fork, vendor, or copy upstream code without explicit user approval
  (propose the reason and kind). Approved forks live under `src/<name>/` via
  `git subtree add --squash`, keep upstream's license, install through
  bootstrap with pinned mise tools (no runtime downloads), and carry an
  `AGENTS.md` naming upstream and kind (`tracked` vs `owned`).

## Tooling and builds

- Prefer native capabilities of surrounding tools over porting scripts; Rust is
  the last resort.
- Language follows the artifact: Rust for executables, contracts, and
  automation; TypeScript/Node only in Pi/Claude packages; Lua for Neovim and
  Rex (`rex do`). No Python. Shell only as one-line inline mise commands
  (host-required shims must justify themselves).
- Keep one implementation per capability (e.g., `dots-process` for subprocesses),
  tested once where it lives. Delete purposeless tests (such as tests of mise's
  own graph or task-file shape).
- Tests spawn only real dependencies or our own fixtures (test-binary re-exec
  or `[[bin]]` behind a `testing` feature; no interpreter fixtures or detached
  socket callbacks; Lua is tested in its host interpreter).
- Mise owns SDK pins and task ordering; native tools own build graphs. Keep
  plain Cargo, pnpm, and mise commands inline (no dispatch wrappers); put
  non-trivial repo logic in `cargo xtask` (only on need) and user commands in
  `dots`. Add a project `mise.toml` only for real tasks; Cargo crates need none
  to be checked.
- One install path per artifact (`cargo install --locked --path .` for binaries;
  no build step for source-loaded packages like `src/pi/`).
- Use `mise run doctor`, `deps`, `check`, and `verify`
  ([build and activation](docs/build.md)). `check` is fast and side-effect free
  (what agents run); `verify` holds process, PTY, host, install, and bootstrap
  acceptance. Builds/checks never activate.
- `bootstrap/` is separate from the root dev SDK: never apply setup, install,
  or reload merely to validate changes—use disposable homes/trees. Register the
  Pi companion only from the primary checkout, never a worktree.

## Source ownership

- Rust follows [Google's Rust Style Guide](https://google.github.io/styleguide/rustguide.html)
  (operational/input failures are errors; violated invariants never become
  successful defaults). Root Cargo workspace governs `src/`; scope runs with
  `cargo nextest run -p <crate>`.
- TypeScript follows [Google's TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)
  via `idiomatic-typescript` plus Effective TypeScript (erasable Node syntax;
  validate external values at boundaries).
- Pi-based packages share the root pnpm workspace, lockfile, and exact Pi
  release catalog (`private/src/` optional; public checks must pass without a
  private checkout). Shared Pi code moves to `src/pi-kit/` when a second
  package needs it. See `src/pi/AGENTS.md` for Pi companion rules.

## Public repository

- Never commit employer names, internal project/repo names, or internal
  hostnames/URLs in code, comments, docs, config, or fixtures (`joshrwolf/...`
  is the public namespace).
- Never commit machine captures (API snapshots, process lists, logs,
  transcripts, shell history); hand-author neutral fixtures instead.
