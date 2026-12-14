# Memory

Update at the end of every chunk. Newest first.

## Current state (2026-12-14, after Chunk 0)
- Branch `chunk-0-docs`: docs only, no app code changed. Draft PR to `main`, not merged.
- Baseline: server `npm test` 3 suites / 16 tests pass. Client `npm run build` OK; one JS chunk 1.18 MB (353 kB gzip). No lint configured in either package.
- CI (`.github/workflows/ci.yml`) runs only on PRs/pushes to `main`.
- Critical security findings are open and fixed in Chunk 1. Details are only in the gitignored `docs/SECURITY_FINDINGS.local.md` (the repo is public). Never commit file:line vulnerability details before the fix ships.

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
- COVERAGE.md lives in `docs/` (owner instruction overrides the checklist's "root").
- `architecture.md` moved to `docs/architecture.md` (git mv, separate commit), then updated.
- `CLAUDE.md` and `*.local.md` are local only (gitignored); all other docs are committed.
- Nothing is marked DONE without a test. Only P1–P4 are DONE (verified by the ID-check script).
- Security fixes and CI come before infra (Chunks 1–5), then BLUEPRINT order.
- Lint is added in Chunk 2, not Chunk 0 (it changes package.json).

## Open questions (owner)
- D1/D2/D3/D10: legal name, address, contact email, registration number. Any countries besides India?

## Gotchas
- Read `docs/SECURITY_FINDINGS.local.md` before Chunk 1 (one existing test must change with the fix).
- `server/.env.example` is missing GEMINI_API_KEY, ENCRYPTION_SECRET, RESEND_API_KEY, SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and GOOGLE_REDIRECT_URI.
- Keep-alive pings `/` on Render every 14 minutes; the health route does not check the DB.
