# Memory

Update at the end of every chunk. Newest first.

## Current state (2026-12-14, after Chunk 1)
- Branch `chunk-1-authz`: critical authz/auth fixes. Draft PR to `main`, not merged.
- Server `npm test`: 6 suites / 54 tests pass. Client `npm run build` OK; one JS chunk 1.18 MB (353 kB gzip). No lint configured yet (Chunk 2).
- CI (`.github/workflows/ci.yml`) runs only on PRs/pushes to `main`.
- Chunk 1 fixed the critical findings and published the endpoint authz table in `docs/COVERAGE.md`. Non-critical findings stay in the gitignored `docs/SECURITY_FINDINGS.local.md`. Never commit file:line vulnerability details before the fix ships.
- Shared membership check: `server/src/lib/access.js` (`isProjectMember`, owner or member). Use it for project-scoped checks outside `requireRole`.
- OAuth state (login and integrations): `server/src/lib/oauthState.js`, HMAC-signed with `JWT_SECRET`, 10 min expiry, single use.
- Env validated at startup by `server/src/config/env.js`: `DATABASE_URL`, `JWT_SECRET` (32+ chars), `ENCRYPTION_SECRET` (32+ chars); `CLIENT_URL` in production.
- `server/src/index.js` only listens and starts timers when run directly (`require.main`), so tests can import the app.

## Decisions
- Owner, 2026-12-14:
  - Tenant = Project (scope by `projectId`; no Workspace model).
  - TypeScript for new modules only, with `allowJs`; existing JS stays as is.
  - No Postgres RLS now (B14, C12 NOT APPLICABLE now; re-check in Chunk 41).
  - MFA required for project admins only (B10).
  - No paid plans: A4, A6, A7, D4, G14, G16, L27 NOT APPLICABLE; Chunk 43 is a placeholder.
  - Error tracking: Sentry with PII scrubbing (B28).
  - Analytics: GA4, loaded only after consent (O31).
  - Users: India primary (DPDP Act 2023).
  - Design: original `client/DESIGN.md` with Inter; Apple/SF Pro spec removed. Tailwind font switch happens in Chunk 13.
  - C4 (OAuth login hardening) and K6 (env validation, no insecure defaults) moved from Chunk 3 to Chunk 1.
  - Chunk 1: no token re-encrypt script. If `ENCRYPTION_SECRET` was not set in production before, integrations are reconnected after deploy instead.
- OAuth login never links to an existing account by email. A logged-in user links a provider via `/api/auth/{google,github}?link=1` (one provider per user; no UI button yet). Accounts linked before Chunk 1 still log in when both provider id and verified email match.
- Single-use OAuth nonces are kept in memory (one Render instance). Move to Redis/DB before running more than one instance.
- COVERAGE.md lives in `docs/` (owner instruction overrides the checklist's "root").
- `architecture.md` moved to `docs/architecture.md` (git mv, separate commit), then updated.
- `CLAUDE.md` and `*.local.md` are local only (gitignored); all other docs are committed.
- Nothing is marked DONE without a test. After Chunk 0 only P1–P4 were DONE (verified by the ID-check script); Chunk 1 adds A1 A2 B5 B13 C4 C19 K6 O17.
- Security fixes and CI come before infra (Chunks 1–5), then BLUEPRINT order.
- Lint is added in Chunk 2, not Chunk 0 (it changes package.json).

## Open questions (owner)
- D1/D2/D3/D10: legal name, address, contact email, registration number. Any countries besides India?

## Gotchas
- Tests get env from `server/jest.setup.js`; modules that validate env at load need it.
- Export files are served only through `GET /api/exports/download/:fileName`; `server/public` is no longer served statically.
- Keep-alive pings `/` on Render every 14 minutes; the health route does not check the DB.
