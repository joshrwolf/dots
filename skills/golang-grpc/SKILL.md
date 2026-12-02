---
name: golang-grpc
description: "Go gRPC service and client reference (`google.golang.org/grpc`). Use for protobuf organization, interceptors, gRPC status codes, TLS/mTLS, streaming, and bufconn tests; not for REST/HTTP APIs, general Go testing, or observability."
license: MIT
---

# Go gRPC reference

Treat gRPC as a pure transport layer separate from business logic.

## Core invariants

- **Proto layout:** Organize by domain with versioned packages (`proto/<domain>/v1/`). Wrap RPC inputs/outputs in named `Request`/`Response` messages for backwards-compatible evolution.
- **Server lifecycle:** Register `grpc_health_v1` when Kubernetes gRPC probes are used, chain cross-cutting concerns via `grpc.ChainUnaryInterceptor`/`ChainStreamInterceptor`, disable reflection in production, and shut down with `GracefulStop()` plus a timeout fallback to `Stop()`.
- **Clients:** Reuse a single `grpc.NewClient` connection (HTTP/2 multiplexes RPCs); set deadlines (`context.WithTimeout`) on every call; append outgoing metadata with `metadata.AppendToOutgoingContext` (never `NewOutgoingContext`, which overwrites existing keys).
- **Status errors:** Return `status.Error`/`status.Errorf` with an actionable `codes.*` value (never raw `error`, which becomes `codes.Unknown`); attach `errdetails.BadRequest` via `status.WithDetails` for field-level validation. Only configure retries on `Unavailable` for idempotent RPCs.
- **Security:** Require TLS/mTLS in production; validate user auth tokens in an interceptor (`credentials.PerRPCCredentials`).
- **Streaming & limits:** Prefer streaming over oversized messages; check `ctx.Err()` in loops; tune `keepalive.ServerParameters` and `grpc.MaxRecvMsgSize` only when measured.

## Verification

- Test full server/interceptor/status-code behavior in-memory with `google.golang.org/grpc/test/bufconn`.
- Run `go vet ./...` and `go test -race ./...` after changes.

## References

- [protoc-reference.md](references/protoc-reference.md): `buf` / `protoc` generation and proto conventions.
- [testing.md](references/testing.md): `bufconn` test harnesses, metadata, streaming, and status-code assertions.
