# Rex configuration

Rex owns sessions, layout, focus, and program status; this Lua owns every Rex
semantic in dots. Rust reaches Rex only via `rex do <action> key=value` (or
view commands) and `rex whoami`—it never calls the Rex API directly.

## Working with Rex

Rex is a fast-moving beta: check behavior against the running version, `rex`
skill, `rex api describe <method>`, `rex keymap`, `rex actions`, and
`rex -C <id> actions` (app id from `rex client list`), not memory.

- The Mac app's server is shared by every session. Never stop it or start a
  second server (`rex server run/stop`). `rex do` connects live—scope it with
  server/host flags and isolate tests from real API calls.
- Reload (`rex config reload`) and install only when asked. Test live behavior
  in a throwaway session (`session.create` with `initial_windows`, then
  `rex kill <session>`).

## App interactions

- Client actions drive what the app displays; server focus alone does not. Use
  `dots.app.show` (requires Remote Control) and confirm the target client.
- Start programs via a terminal's `command`, not simulated typing. Inspect
  process/input modes before sending input to an existing pane, and never send
  input to the agent's own pane.
- `dots.views` owns floating placement, focus/zoom restoration, and
  `views_dismiss`. Keep native key sequences/fuzzy matching and prefer Rex's
  built-in client actions over custom ones.
- Status comes from OSC7501 (and OSC133 prompt marks); Rex owns activity and
  notifications. Never infer status from output or add a second notification
  system.

## Runtime

- Rex embeds a Lua 5.1 runtime (`bit`, `utf8`, `table.unpack`, `//` absent;
  avoid `goto` and `\x` escapes; leave byte/Unicode work to Rust).
- Modules resolve only beside the running script (never cwd or `LUA_PATH`);
  scripts under `scripts/` add their parent dir to `package.path`.
- `init.lua` may only define bindings and actions (API calls fail there).
  Actions time out at 30s, key functions at 5s. Module state persists per load
  and resets on reload—treat as cache. Actions interleave at `rex.exec` and API
  calls (never hold read-modify-write across one).
- Connections only see sessions they attached (`rex do` is a new connection);
  reach other sessions via `dots.sessions`.
- Remote sessions (`ctx.server`) still run Lua/`rex.exec` on the config owner;
  Go and jump-back delegate through `dots.hosts` to the owning server before
  touching host-local files/commands/jumps.
- Actions inherit the server env; terminals inherit the login shell env.
  `dots.process` resolves the machine env via `mise env` from `$HOME` (mise on
  server `PATH`, `~/.local/bin`, or `MISE_BIN`); resolve binaries with
  `dots.process.which`. Go's start keys run worktrunk as a terminal `command`
  so worktrunk gets the login env and exits before Pi starts.
- Terminals know their block from `REX_BLOCK` (no session var; `rex` accepts
  block IDs for `-s`). `rex.on`, timers, and `rex.wait` work only in `rex do`
  scripts (`scripts/`).

## Structure & style

- `init.lua` only requires features (`dots.<name>.install()` calling
  `rex.action`/`rex.bind` directly so `rex keymap` points to the real line).
- Keep Rex-independent logic in pure functions over plain tables; keep `rex.*`
  calls in thin adapters. Dependencies point from features to shared modules
  (`checkouts`, `result`, `process`, `sessions`, `snapshot`, `start`, `views`,
  `jumps`), never back.
- Picker views return data matching `types/pick.lua` (mirrors
  `src/pick/src/spec.rs`—update together and add every new picker view to
  `tests/contract.lua`). Live views declare invalidation via `dots.views.live`
  + `scripts/watch.lua` or their own watch command.
- `dots.agents` aligns row columns by position across groups (status, session,
  what, detail). `dots.snapshot` runs bounded `git worktree list` and
  `zoxide query`; larger domain data belongs in Rust (`dots`).
- `dots.start` plans locally except a 10s-bounded `gh pr view` check for
  existing PR sessions; clones run visibly in the new terminal before
  worktrunk. Checkout rules live in `checkouts/*.json` (public ships only the
  default rule).
- Modules return `local M = {}` (requires at top, no globals, plain tables over
  metatables). Expected failures return `nil, err`; actions raise via
  `dots.result.must`. Annotate public APIs with LuaCATS (extend `types/rex.lua`
  for new fields; parenthesize multi-returns `fun(): (T?, string?)`). Use
  `snake_case` for modules and actions (no dots in action names).

## Checks and tests

- `mise run //home:check` runs StyLua, selene, lua-language-server,
  `rex config check`, and `tests/run.lua` in Rex's interpreter.
  `cargo nextest run -p dots-pick --test contract` validates `tests/contract.lua`.
- Tests live in `tests/<name>_test.lua` (table of `function(t)`, assertions via
  `tests/expect.lua`). Run a subset with
  `rex --autostart=false do tests/run.lua --args '{"only":"go › go_to"}'`.
- `tests/isolate.lua` blocks live `rex.*` API calls, but `rex.exec` still runs
  real commands—stub `dots.process` when code shells out. Always stub via
  `t.stub(tbl, key, value)` (auto-restored), never direct assignment.
- Use `fake_rex.install(t, fake)` for Rex API calls (`fake.calls`,
  `fake.only(method, ...)`; fails on unknown calls) and
  `fake_rex.registered(t, feature)` for bindings/actions.

## Related code

- `home/zsh/.config/zsh/rex.zsh` (prompt marks/status),
  `home/nvim/.config/nvim/lua/config/keymaps.lua` (Ctrl+H/J/K/L handoff),
  `src/pi/extensions/rex` (Pi orientation), `src/pick/AGENTS.md` (Rust picker),
  `docs/github-watch.md` (PR watch list).
