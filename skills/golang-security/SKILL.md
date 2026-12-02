---
name: golang-security
description: "Go security review and hardening reference. Use for injection, path traversal, cryptography, authentication, secrets, unsafe input handling, or Go vulnerability audits; not for general Go style, observability, or routine refactoring."
license: MIT
---

# Go security reference

Trace affected call sites and data flows beyond the diff. A security finding
requires a reachable attack path, attacker-controlled input, and concrete
impact; distinguish exploitable defects from defense-in-depth suggestions.

## Core defenses

| Risk | Defense |
|---|---|
| SQL / command / template injection | Parameterized SQL (`$1`/`?`), `exec.Command` with separate args (no `sh -c`), `html/template` for HTML |
| Path traversal | Go 1.24+: `os.Root`; older: `filepath.IsLocal` + separator-aware `filepath.Rel` (never `filepath.Clean` + `HasPrefix` alone) |
| Secrets, tokens & timing | `crypto/rand` (never `math/rand`), `crypto/subtle.ConstantTimeCompare`, Argon2id for passwords, AEAD (`AES-GCM`/`ChaCha20-Poly1305`) |
| Trust boundaries & auth | Enforce authn/authz server-side (never trust client headers); fail closed on crypto/auth errors; return generic client errors |
| Concurrency & HTTP | Fix all `-race` findings; configure TLS and server timeouts; bind explicitly rather than `0.0.0.0` by default |

## Verification

```sh
go test -race ./...
go tool govulncheck ./...   # or govulncheck ./...
go tool gosec ./...         # when gosec is configured
```

## References

- [checklist.md](references/checklist.md): domain-organized security review checklist.
- [injection.md](references/injection.md): SQL, command, template injection, XSS, SSRF.
- [filesystem.md](references/filesystem.md): path traversal, `os.Root`, symlinks, zip bombs, permissions.
- [cryptography.md](references/cryptography.md): algorithms, key derivation, TLS config.
- [network.md](references/network.md), [cookies.md](references/cookies.md): SSRF, redirects, headers, sessions.
- [secrets.md](references/secrets.md), [logging.md](references/logging.md), [memory-safety.md](references/memory-safety.md): credentials, PII sanitization, `unsafe`/overflow.
- [threat-modeling.md](references/threat-modeling.md), [architecture.md](references/architecture.md): STRIDE/OWASP and defense-in-depth patterns.
