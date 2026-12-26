# ADR 0001: HttpOnly Cookie Auth + Double-Submit CSRF vs Bearer Tokens

- **Status:** Accepted
- **Date:** 2026-12-26

## Context
AlumniConnect serves students, alumni, college sub-admins, and super admins across a React SPA (Vercel/Nginx) and Express + Socket.IO backend (Render/Docker). Storing JWTs in `localStorage` exposes session tokens to XSS, while cross-origin cookie-only auth is vulnerable to CSRF if left unprotected.

## Decision
1. Issue short-lived access JWTs (`15m`) and opaque refresh tokens (`7d`, hashed with SHA-256 in MongoDB) in **HttpOnly cookies** (`Secure` in production).
2. Rotate refresh tokens atomically on every `/api/auth/refresh`; presenting a revoked token revokes the entire session family and emits a `REFRESH_TOKEN_REUSE` security event.
3. Enforce **double-submit CSRF token validation** (`csrfToken` cookie + `X-CSRF-Token` header) plus strict `Origin` checks on all cookie-authenticated mutating routes (`POST`/`PUT`/`PATCH`/`DELETE`), while exempting safe methods and HMAC-signed webhooks.
4. Keep **Socket.IO** handshakes compatible with split-origin deployments (Vercel + Render) by supporting scoped socket auth tokens (`purpose: 'socket'`) rejected on HTTP REST endpoints.

## Consequences
- **Pros:** Mitigates token theft via XSS, stops cross-site state-changing requests, limits blast radius of stolen refresh tokens, and supports instant logout/suspension revocation.
- **Cons:** Requires `credentials: 'include'`, CORS `exposedHeaders: ['X-CSRF-Token']`, careful `SameSite`/`TRUST_PROXY_HOPS` configuration, and CSRF headers on SPA mutations.
