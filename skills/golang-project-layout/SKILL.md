---
name: golang-project-layout
description: "Go project structure and dependency-wiring reference. Use for new project setup, module/workspace boundaries (`go.work`), DI/service wiring (including `samber/do`), and architecture style choices; not for moving existing code (`golang-refactoring`) or general Go style."
license: MIT
---

# Go project layout and wiring

Start with the simplest structure that fits the repository's existing layout. A
small CLI needs no layers and no DI container; ask only when missing
requirements materially change architecture or lifecycle design.

## Rules

- Keep small commands at root `main`; introduce `cmd/<name>/` when separating
  multiple binaries. Entry points parse, wire, and run; logic lives in testable
  packages.
- Extend the file that owns a behavior instead of splitting per type or helper;
  split only for a distinct responsibility or technical constraint.
- Use one `go.mod` for a monorepo; use `go.work` only for local work across
  separately versioned modules.
- Wire dependencies explicitly at the root with concrete constructors and
  consumer-owned interfaces; adopt a DI container only when it removes concrete
  wiring or lifecycle cost. Read [dependency-injection.md](references/dependency-injection.md)
  before changing wiring.
- Reuse the repo's existing build/lint setup ([assets/Makefile](assets/Makefile)
  is an optional template on request).

## References

- [directory-layouts.md](references/directory-layouts.md): command, service, and library layouts.
- [testing-layout.md](references/testing-layout.md): test packages, `testdata/`, shared helpers.
- [workspaces.md](references/workspaces.md): `go.work` across modules.
- [manual-di.md](references/manual-di.md), [samber-do.md](references/samber-do.md): hand-wired shutdown order and `samber/do` (only when used).
- [architecture.md](references/architecture.md): choosing architecture depth ([clean-architecture.md](references/clean-architecture.md), [hexagonal-architecture.md](references/hexagonal-architecture.md), [ddd.md](references/ddd.md)).
