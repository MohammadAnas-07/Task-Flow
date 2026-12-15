# Phases

Each chunk = one session, one branch (`chunk-<n>-<slug>`), one PR. Order: security basics and CI first, then BLUEPRINT order (infra, events, engine, builder, integrations, AI, hardening).
`- IDs:` lines are the source of truth for `docs/COVERAGE.md` (every checklist ID is in exactly one chunk).
ID convention: see the top of `docs/COVERAGE.md`.

## Chunk 0
Docs and audit only. No app code.
- IDs: `P1` `P2` `P3` `P4`

## Chunk 1
Critical security fixes from the Chunk 0 audit. Attack test first for each (fails before, passes after).
- Close every critical item in the local-only `docs/SECURITY_FINDINGS.local.md` (authz on realtime, exports, integrations, tasks, saved views).
- OAuth login hardening (`C4`).
- `server/src/config/env.js`: validate env at startup, fail fast, no insecure defaults (`K6`).
- Publish the endpoint authz table in COVERAGE.md after the fixes.
- IDs: `A1` `A2` `B5` `B13` `C19` `O17` `C4` `K6`

## Chunk 2
CI and repo hygiene.
- ESLint for server and client (`npm run lint`), added to CI. `npm audit --audit-level=high` in CI.
- gitleaks in CI plus a full-history scan; pre-commit hook. Complete `server/.env.example` (missing names).
- Branch-protection steps for the owner. Fix keep-alive to hit a real health path.
- IDs: `O1` `A13` `O14` `A3` `B8` `B24` `B19` `O16` `K4`

## Chunk 3
Auth and session hardening.
- JWT: pinned algorithm, `iss`/`aud`, shorter life, revoke on logout/password change.
- Login: per-account + per-IP throttle, constant-time path, generic errors. Profile update allow-list.
- IDs: `B7` `B12` `C8` `C13` `C14` `B9` `B22` `B21` `A8`

## Chunk 4
Input, headers, rate limits.
- helmet + CSP, CORS review, body size limits, generic error responses.
- express-rate-limit on all routes (stricter on AI, export, search, OAuth); correct `trust proxy`.
- Length/format caps on every text field (comments, tags, names); NFKC + lowercase email normalisation; schema validation blocks `__proto__`.
- IDs: `B2` `A11` `B3` `B11` `B6` `O15` `C11` `B20` `C2` `C20` `C7` `C16` `A5` `B23` `B1` `C10`

## Chunk 5
Observability basics.
- Pino structured logs with request ID and redaction; replace `console`.
- Error tracking (Sentry or similar; decision) without PII.
- `/health` that checks the DB; graceful SIGTERM shutdown that flushes Yjs saves.
- No empty catches in touched code.
- IDs: `B18b` `O7` `B28` `O8` `O11` `K5`

## Chunk 6
Infra: Redis + BullMQ.
- `docker-compose.yml` (Postgres, Redis). `server/src/modules/queues/`. Separate worker entry (`server/src/worker.js`).
- Move exports from `setImmediate` to a BullMQ job; storage + expiry; timeouts and retries with backoff.
- Start `server/src/modules/` layout. Add server `tsconfig.json` (`allowJs`); new modules in TypeScript.
- IDs: `E2.4` `K1`

## Chunk 7
Infra: Socket.io Redis adapter, stateless API.
- `@socket.io/redis-adapter`; socket message size/rate limits; Yjs doc state safe across instances.
- IDs: `E1.2`

## Chunk 8
Events: transactional outbox + dispatcher.
- `EventOutbox` model; task/project writes + outbox row in one `$transaction`.
- Dispatcher job publishes to the queue, idempotent; existing Slack/Calendar/notification side effects move behind it (behaviour unchanged).
- Replace `setInterval` deadline loop with a BullMQ repeatable job.
- Cleanup of stuck `PENDING`/`PROCESSING` exports (free Key Value may lose queue data on restart).
- IDs: `E2.3`

## Chunk 9
Engine: workflow data model.
- Prisma models: Workflow, WorkflowVersion (immutable), WorkflowRun, WorkflowStepRun, ScheduledWorkflow, WorkflowApproval. Tenant = Project (`projectId`).
- Indexes for real filters; confirm connection pooling settings.
- IDs: `E1.3` `E1.20`

## Chunk 10
Engine: validation and registry (pure logic, unit tests).
- Zod workflow schema, graph validation (cycles, size limits), node registry, trigger registry, condition evaluator, `{{var}}` templating without eval.
- IDs: `C17`

## Chunk 11
Engine: execution.
- Execution engine + worker: context, per-node timeout, retry/backoff, idempotency keys, cancellation, dead-letter, execution history, redaction.
- Failure tests (worker crash, duplicate event, retry exhaustion).
- No new checklist IDs (blueprint work).
- IDs:

## Chunk 12
Engine: workflow and run APIs.
- `/api/workflows*`, `/api/runs*` per BLUEPRINT 9.1–9.2; authz + quotas; cursor pagination.
- IDs: `E1.12`

## Chunk 13
Client foundation.
- Client `tsconfig.json` (`allowJs`). Route-level `React.lazy` splitting, TanStack Query for server state, client ESLint fixes, remove unused deps and dead code, switch Tailwind font stacks to Inter (`client/DESIGN.md`), no prod source maps.
- IDs: `E1.9` `E1.17` `E1.15` `E1.16` `E1.18` `E1.19` `K2` `K3` `K8` `B17`

## Chunk 14
Builder: React Flow canvas.
- `@xyflow/react` + Zustand editor store; node sidebar, canvas, config panel; save/load drafts.
- IDs:

## Chunk 15
Builder: validate, test, publish; execution screens.
- Validation panel, Test/Publish/Activate/Deactivate, Workflows list, Executions list and detail, live run status over sockets.
- IDs:

## Chunk 16
Integrations: Slack connector + connection management.
- IntegrationConnection/IntegrationCredential models (expand; old `Integration` kept until a contract chunk), Slack as connector, task triggers/actions, credential storage review.
- MVP journey test (BLUEPRINT 19).
- IDs:

## Chunk 17
Integrations: Google Calendar connector + key rotation.
- Calendar as connector; `encryption_key_version` and rotation script.
- IDs: `C15`

## Chunk 18
Integrations: GitHub.
- GitHub App/OAuth, issue/PR/workflow-failed triggers, create/update issue actions, webhook signature + replay checks.
- IDs: `B15`

## Chunk 19
Integrations: generic webhook trigger + HTTP request node.
- Signed inbound webhooks with size/rate limits; HTTP node with SSRF guard (DNS + redirect revalidation).
- IDs: `B16`

## Chunk 20
Flow control: schedules, delay, approvals.
- Scheduled triggers (cron + timezone), Delay node, Approval node + Approval Inbox with authz and audit.
- IDs:

## Chunk 21
AI foundation.
- `server/src/modules/ai/`: one Gemini wrapper, prompts in one place, model by config, timeout/retry/circuit breaker, input caps, cost/rate limits, PII-free logs.
- Move `ai.controller.js` and `analytics.controller.js` onto it; Zod-validate AI output; injection tests.
- IDs: `K10` `A10` `O34` `O35` `O36`

## Chunk 22
AI workflow generator + AI nodes.
- NL to validated draft (never auto-activated), summarize/classify/extract nodes, explain/debug assistant, evals in CI with mocks.
- IDs: `O33`

## Chunk 23
Account lifecycle.
- Email verification, password reset (single-use, expiring, sessions revoked), account deletion and data export.
- IDs: `A9` `O20` `O21` `O22`

## Chunk 24
Password screen.
- J1–J8 on signup/reset; server-side rules (min 12, breached/common list, no email in password).
- IDs: `J1` `J2` `J3` `J4` `J5` `J6` `J7` `J8` `G9` `H12`

## Chunk 25
MFA.
- TOTP + backup codes, replay protection, required for project admins if decided.
- IDs: `B10` `C6`

## Chunk 26
Legal, privacy, analytics.
- Privacy, terms, cookie, refund pages with `[PLACEHOLDER]`s; consent banner; data table; third-party list; remove unprovable claims; asset licence list.
- Analytics only after consent (tool = decision); funnel definition; spam protection on signup.
- IDs: `D1` `D2` `D3` `D5` `D6` `D7` `D10` `D11` `O28` `O31` `O32`

## Chunk 27
Loaders.
- Loader per screen (table in COVERAGE), 200 ms no-flicker rule, `aria-busy`.
- IDs: `F1` `F2` `F3` `F4` `F5` `F6` `F7` `F8` `E1.5` `G2` `H2`

## Chunk 28
UI states: loading and empty.
- Shared state components; apply per screen.
- IDs: `L1` `L2` `L3` `L4` `L5` `L6` `L7` `L8` `L9` `L10` `L11` `H1` `G5`

## Chunk 29
UI states: error and data.
- Error/500/timeout/offline/partial/stale/rate-limit states with retry; keep user input.
- IDs: `L12` `L13` `L14` `L15` `L16` `L17` `L35` `L36` `L37` `L38` `G17` `G20` `H7`

## Chunk 30
UI states: success, confirmation, permission.
- IDs: `L18` `L19` `L20` `L21` `L22` `L23` `L24` `L25` `L26`

## Chunk 31
Patterns: optimistic, autosave, debounce, destructive protection.
- IDs: `G1` `E2.1` `G6` `G7` `E1.8` `G8` `G19` `H4` `H5` `H6`

## Chunk 32
Patterns: data table, filters, bulk actions, palette, shortcuts.
- IDs: `G10` `G11` `G12` `K7` `G3` `G13`

## Chunk 33
Patterns: navigation, onboarding, mobile, interaction states.
- IDs: `G4` `G15` `G18` `O29` `H8` `L28` `L29` `L30` `L31` `L32` `L33` `L34`

## Chunk 34
Motion principles + reduced motion.
- IDs: `I2.1` `I2.2` `I2.3` `I2.4` `I2.5` `I2.6` `I2.7` `I2.8` `I2.9` `I2.10` `H13`

## Chunk 35
Animation tricks.
- IDs: `I1.1` `I1.2` `I1.3` `I1.4` `I1.5` `I1.6` `I1.7` `I1.8` `I1.9` `I1.10`

## Chunk 36
Accessibility.
- axe/Lighthouse a11y fixes, focus management, contrast, labelled forms, typography, hierarchy.
- IDs: `D8` `D9` `O30` `H3` `H9` `H10` `H11`

## Chunk 37
Design laws review.
- Note where each of M1–M20 is applied; fix the worst violations only.
- IDs: `M1` `M2` `M3` `M4` `M5` `M6` `M7` `M8` `M9` `M10` `M11` `M12` `M13` `M14` `M15` `M16` `M17` `M18` `M19` `M20`

## Chunk 38
Performance and SEO.
- Caching (API, queries, HTTP headers), compression, N+1 fixes, images, CDN, Lighthouse before/after scores (record both in the chunk report); sitemap, robots, meta, OG, favicon set, link check in CI.
- IDs: `E1.1` `E1.4` `E1.6` `E1.7` `E1.10` `E1.11` `E1.13` `E1.14` `E2.2` `E2.5` `O23` `O24` `O25` `O26` `O27`

## Chunk 39
Ops: quotas, monitoring, load.
- Per-tenant quotas and concurrency limits, queue/DLQ metrics, alerting, perf monitoring, spend caps list, autocannon load test on local/staging only (never production).
- IDs: `O9` `O10` `O12` `B26` `C1`

## Chunk 40
Data safety and environments.
- Backups + tested restore, DR and rollback plan with exact commands, staging env, domain/HTTPS/HSTS, SPF/DKIM/DMARC records, DB exposure check, default creds.
- IDs: `B27` `B29` `O6` `O13` `O5` `O18` `O19` `B18` `A14` `C9`

## Chunk 41
Security testing.
- Semgrep + ZAP against local, RLS decision applied and tested, re-confirm NOT APPLICABLE items.
- IDs: `B25` `B14` `C12` `A12` `B4` `C3` `C5` `C18`

## Chunk 42
Final verification.
- Full suites, multi-device and slow-network checks, docs refresh, final report.
- IDs: `O2` `O3` `O4` `K9` `N1` `N2` `N3` `N4` `N5` `N6`

## Chunk 43
Billing: NOT APPLICABLE (owner decision 2026-12-14, no paid plans). Kept as a placeholder; re-open only if plans are sold.
- Server-side prices, verified webhooks, idempotent payments, coupon/referral limits, plan indicators, refund policy, paywall state.
- IDs: `A4` `A6` `A7` `G14` `G16` `D4` `L27`
