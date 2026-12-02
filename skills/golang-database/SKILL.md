---
name: golang-database
description: "Go database access reference for `database/sql`, `sqlx`, and `pgx`. Use when implementing or reviewing queries, struct scanning, transactions, isolation levels, connection pools, or migrations; not for general Go style, GraphQL, or non-Go databases."
license: MIT
---

# Go database reference

Inspect existing query patterns, libraries, and migration tooling before adding
database code. Prefer explicit SQL (`database/sql`, `sqlx`, or `pgx`) while
honoring the repository's existing library or an explicitly requested ORM.

## Core invariants

- Parameterize every query value (`$1`/`?`); allowlist dynamic identifiers
  (`ORDER BY`, table/column names) and never concatenate user input.
- Use `*Context` variants (`QueryContext`, `ExecContext`, `GetContext`) on every
  call. Never use `Query` for statements that return no rows — use `Exec`.
- Close rows immediately (`defer rows.Close()`) and always check `rows.Err()`
  after iteration.
- Translate `sql.ErrNoRows` via `errors.Is` into a domain sentinel or `(val, ok, err)`.
- Wrap multi-statement writes in transactions; protect read-modify-write
  invariants with atomic SQL updates, row locks, or appropriate isolation
  (PostgreSQL defaults to `READ COMMITTED`).
- Configure pool bounds (`SetMaxOpenConns`, `SetMaxIdleConns`,
  `SetConnMaxLifetime`, `SetConnMaxIdleTime`).
- Handle nullable columns explicitly (`*T` or `sql.Null[T]`).
- Version migration SQL in the repo's migration tool; assess locks, backfills,
  and rollback risks. Authoring a migration does not authorize running
  destructive production DDL.

## Error handling and recovery

| Condition | Detection | Action |
|---|---|---|
| Row not found | `errors.Is(err, sql.ErrNoRows)` | Return domain not-found sentinel |
| Unique violation | Driver-specific error code (`23505` in pg) | Return domain conflict error |
| Serialization failure | PostgreSQL SQLSTATE `40001` | Retry the entire transaction with backoff |
| Context canceled | `errors.Is(err, context.Canceled)` | Abort and propagate |
| Connection failure | `PingContext` / dial error | Fail fast or retry with bounded backoff |

## References

- [transactions.md](references/transactions.md): boundaries, isolation levels, `SELECT FOR UPDATE`, deadlock prevention.
- [scanning.md](references/scanning.md): `sqlx` tags, `pgx.CollectRows`/`RowToStructByName`, nullable columns.
- [performance.md](references/performance.md): pool sizing, batching, indexing, query plans.
- [testing.md](references/testing.md): integration tests, fixtures, schema setup/teardown.
