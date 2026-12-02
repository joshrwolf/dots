---
name: golang-observability
description: "Go production observability reference for structured logs, metrics, tracing, profiling, dashboards, and alerts. Use when instrumenting Go services or migrating loggers; not for one-off benchmarking (`golang-performance`), security hardening, or general Go style."
license: MIT
---

# Go observability reference

Use the repository's existing telemetry stack. Add only the signals needed to
diagnose the changed behavior; loading this skill does not require adding
tracing, dashboards, or logger migrations unless requested.

## Core invariants

- **Signal choice:** logs for discrete events, metrics for aggregates, traces
  for request flow, profiles for resource usage.
- **Bounded cardinality:** Never put unbounded IDs (user IDs, raw URLs, request
  IDs) into metric labels; use route patterns and bounded enums.
- **Latency metrics:** Use histograms (aggregatable across instances, supports
  exemplars with `trace_id`), not Prometheus summaries.
- **Context propagation:** Pass `ctx` through every DB/RPC/log call so trace and
  span IDs correlate. Log a failure once at the handling boundary, never both
  log and return.
- **Logger migrations:** Keep working `zap`, `logrus`, or `zerolog` setups
  unless migration to `log/slog` is requested; preserve output format, levels,
  and downstream parsing.

## Verification

- Verify changed records keep expected structured fields and metric labels stay
  bounded.
- Check modified dashboards, PromQL queries, or alerts against the exact emitted
  metric and label names.

## References

- [logging.md](references/logging.md): `log/slog` setup, context handlers, and zap/logrus/zerolog migration.
- [metrics.md](references/metrics.md): Prometheus/OTel metrics, naming, histograms, and exemplars.
- [tracing.md](references/tracing.md): OpenTelemetry spans, propagation, and sampling.
- [profiling.md](references/profiling.md): continuous profiling integration.
- [dashboards.md](references/dashboards.md), [alerting.md](references/alerting.md): SLOs, dashboards, and actionable alerts.
- [samber-slog.md](references/samber-slog.md): only when the project uses `samber/slog-*`.
