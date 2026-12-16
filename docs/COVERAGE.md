# COVERAGE

Status of every `docs/MASTER_CHECKLIST.md` ID. Located in `docs/` (the owner's instruction overrides the checklist's "project root").
Statuses: `DONE` (tested, with files), `NOT APPLICABLE` (with reason), `NEEDS MY DECISION` (with question), `TODO` (planned; chunk shown). "Partial" means some code exists, but nothing is DONE until it is tested against the item.
The chunk column comes from the `- IDs:` lines in `docs/phases.md`.

**ID convention.** A, B (incl. `B18b`), C, D, F, G, H, J, K, M, N, O and P use the list number (`G3` = G item 3). E uses `E1.n`/`E2.n`, and I uses `I1.n`/`I2.n`. L is numbered 1–38 in checklist order: loading 1–6, empty 7–11, error 12–17, success 18–21, permission 22–27, interaction 28–34, data 35–38. P1–P4 are the four bullets of Section P.

## Needs my decision (top)
- `D1` `D2` `D3` `D10`: legal name, address, contact email, registration/tax number. Do any countries besides India (primary) apply, such as the EU or US? Placeholders are used until you answer.

## Owner decisions (2026-12-14)
- Tenant: Project = tenant. Workflows and integrations are scoped by `projectId`; no Workspace model.
- TypeScript: new modules only (`server/src/modules/**`, new client feature folders), with `allowJs`. Existing JS stays as is.
- Row-level security: not now (`B14`, `C12`). Authz stays in the app layer, with attack tests.
- MFA: required for project admins only, optional for others (`B10`).
- Paid plans: none. `A4` `A6` `A7` `G14` `G16` `D4` `L27` are NOT APPLICABLE (Chunk 43 stays a placeholder).
- Error tracking: Sentry, with PII scrubbing (`B28`).
- Analytics: GA4, loaded only after cookie consent (`O31`).
- Users: India primary (DPDP Act 2023).

## Security findings
- The Chunk 0 audit found critical authorization and authentication gaps. Chunk 1 fixes them, with an attack test for each.
- Remaining non-critical findings stay in the gitignored `docs/SECURITY_FINDINGS.local.md` until their chunk ships.

## Endpoint authz table (`B5`, `O17`)
"auth" = valid JWT cookie (`auth.middleware`). "member" = project owner or `ProjectMember` (`requireRole('ADMIN','MEMBER')` on HTTP, `lib/access.isProjectMember` elsewhere). "admin" = owner or ADMIN member (`requireRole('ADMIN')`). Tests: `server/src/__tests__/{authz,oauthLogin,socket,export,env}.test.js`.

| Method | Path / event | Check |
|---|---|---|
| POST | /api/auth/signup, /api/auth/login | public; rate limit (10 per 15 min per IP); validators |
| POST | /api/auth/logout | public (clears own cookie) |
| GET | /api/auth/me | auth |
| PUT | /api/auth/profile | auth; own user only |
| GET | /api/auth/google, /api/auth/github | public; issues signed single-use state bound to an `oauth_state` browser cookie; `?link=1` requires auth |
| GET | /api/auth/google/callback, /api/auth/github/callback | state signature, expiry, single use and browser cookie; provider-verified email only; match by provider id; no silent link by email |
| GET | /api/projects | auth; lists only projects the user owns or belongs to |
| POST | /api/projects | auth; validators |
| GET | /api/projects/:id | auth; member (controller) |
| PUT, DELETE | /api/projects/:id | auth; admin |
| POST, DELETE | /api/projects/:id/members[/:userId] | auth; admin |
| GET | /api/projects/:id/activity | auth; member (controller) |
| GET, POST | /api/projects/:projectId/tasks | auth; member; assignee must be a member |
| PUT | /api/projects/:projectId/tasks/:taskId | auth; member; task must be in project; admin or assignee; new assignee must be a member |
| DELETE | /api/projects/:projectId/tasks/:taskId | auth; admin; task must be in project |
| GET, POST | /api/projects/:projectId/tasks/:taskId/comments | auth; member; task must be in project |
| GET, POST | /api/projects/:projectId/saved-views | auth; member; own views only |
| DELETE | /api/projects/:projectId/saved-views/:viewId | auth; member; own view only |
| GET | /api/integrations/slack/authorize, /google-calendar/authorize | auth; member of `projectId`; issues signed single-use state |
| GET | /api/integrations/slack/callback, /google/callback, /google-calendar/callback | state signature, expiry and single use; auth cookie user must equal state user; member re-checked |
| GET | /api/integrations/projects/:projectId | auth; own integrations only |
| PUT, DELETE | /api/integrations/:id[/events] | auth; own integration only |
| POST | /api/exports/projects/:projectId | auth; member |
| GET | /api/exports/download/:fileName | auth; job must exist; requester must be a member of the export's project. No static file serving. |
| GET | /api/dashboard, /api/dashboard/tasks | auth; own data only |
| GET | /api/analytics/insights | auth; own projects only |
| GET | /api/search | auth; own projects only |
| GET, PUT, DELETE | /api/notifications[/...] | auth; own notifications only |
| POST | /api/ai/meeting-notes | auth |
| GET | / | public health check |
| socket | connect | JWT (cookie or handshake token) |
| socket | join_project, join_task | member of the project (task looked up) |
| socket | task:collab_join | member of the task's project |
| socket | task:collab_update, task:presence | only sockets admitted by `task:collab_join` |
| socket | leave_*, task:collab_leave, disconnect | own socket only |
| HTTP | GET /api/projects/:projectId/workflow-catalog, /workflow-integrations | member (`isProjectMember`); non-member or unknown project 404; catalog static and secret-free, integrations id/provider/displayName only (Chunk 14) |
| HTTP | GET /api/projects/:projectId/workflows, /workflows/:workflowId, /workflows/:workflowId/runs, /runs, /runs/:runId, /runs/:runId/steps | member. Foreign or unknown workflow/run ids return 404 (every lookup is `where { id, projectId }`) |
| HTTP | POST /workflows, PUT /workflows/:workflowId, POST /workflows/:workflowId/{publish,activate,deactivate,test}, POST /runs/:runId/{retry,cancel} | admin (workflows act with the creator's authority, so a MEMBER cannot widen access through one). Per-user limits: write 120/15 min, publish+retry 30/15 min, test 20/15 min; Origin check applies |

## Migration map (BLUEPRINT → real files)

### Keep (unchanged)
- `server/src/controllers/{project,comment,activity,notification,search,savedView,user}.controller.js` and their routes. Authz gets fixed in place.
- `server/src/middleware/{auth,role,validate}.middleware.js`
- `server/src/services/{notification,email,deadlineCheck}.service.js`
- `server/src/lib/prisma.js`, `server/src/lib/socket.js` (adapter added in Chunk 7)
- Prisma models: User, Project, ProjectMember, Task, Comment, Notification, Activity, SavedView
- `client/src/**`: all pages, components, contexts. The Projects/Tasks UI is kept as is.

### Refactor
- `server/src/controllers/task.controller.js`: fire-and-forget side effects move to outbox events inside a `$transaction` (Chunk 8).
- `server/src/services/export.service.js` + `controllers/export.controller.js`: `setImmediate` moves to a BullMQ job (Chunk 6).
- `server/src/services/slack.service.js` → `server/src/modules/integrations/providers/slack/` (Chunk 16).
- `server/src/services/googleCalendar.service.js` → `server/src/modules/integrations/providers/google-calendar/` (Chunk 17).
- `server/src/controllers/integration.controller.js`: security fixes (Chunk 1); connection management later (Chunk 16).
- `server/src/controllers/{ai,analytics}.controller.js` → onto `server/src/modules/ai/` (Chunk 21).
- `server/src/lib/crypto.js`: config hardening (Chunk 1); key versioning (Chunk 17).
- `server/src/lib/yjs.js`: security fixes (Chunk 1); multi-instance safety (Chunk 7).
- `server/src/controllers/auth.controller.js`: OAuth login hardening (Chunk 1); JWT and session hardening (Chunk 3).
- `server/src/index.js`: security fixes (Chunk 1); helmet, limits, health, shutdown; the deadline `setInterval` becomes a repeatable job.
- `client/src/App.jsx`: route-level `React.lazy` (Chunk 13); `/workflows` and the builder route (Chunk 14).

### Create
- `server/src/config/env.js` (1). `server/src/modules/queues/`, `server/src/worker.js`, `docker-compose.yml` (6).
- `server/src/modules/events/` + `EventOutbox` model (8).
- `server/src/modules/{workflows,execution,triggers,actions}/` + workflow models (9–12). `execution/` engine core shipped in Chunk 11 Part A (migration `2_execution_engine`); Part B added the task/Slack executors (`executors.ts`), trigger wiring with loop guard (`triggered.ts`, called from the TASK_CREATED/TASK_UPDATED outbox handlers) and the shared task write service (`services/task.service.js`). No migration in Part B. Chunk 11 has no checklist IDs.
- `server/src/modules/{integrations,webhooks,approvals,ai}/` (16–22).
- `client/src/pages/{Workflows,WorkflowBuilder,Executions,ExecutionDetail,Integrations,ApprovalInbox}` (14–20). Chunk 14 shipped `Workflows.jsx` (minimal list) and `WorkflowBuilder.jsx` as `.jsx`, matching the existing client, plus `components/workflow/` and `lib/workflowEditor.js`.
- New modules are TypeScript with `allowJs` (owner decision); `tsconfig.json` is added in Chunk 6 (server) and Chunk 13 (client).

### Deprecate (only after the replacement is live and tested)
- `Integration` model → IntegrationConnection + IntegrationCredential (expand in Chunk 16; contract in a later, separately approved step).
- `ExportJob` in-process path (`setImmediate` in `export.service.js:123`).
- `setInterval` deadline loop (`server/src/index.js:57`).

## Checklist items

### A

| ID | Item | Status | Chunk |
|---|---|---|---|
| `A1` | /admin URL: server-side role checks | DONE. Project ADMIN actions checked server-side by `requireRole`; no global admin role exists. Test: `authz.test.js` (project roles) | Chunk 1 |
| `A2` | IDOR: ownership on every read/update/delete | DONE. See endpoint authz table. Tests: `authz.test.js`, `export.test.js`, `socket.test.js` | Chunk 1 |
| `A3` | API key in browser | DONE. Client reads only `VITE_API_URL`; AI keys stay server-side. gitleaks scan of `client/` and build output clean | Chunk 2 |
| `A4` | Editing the price | NOT APPLICABLE: owner decision 2026-12-14, no paid plans. Re-open (Chunk 43) if plans are sold | Chunk 43 |
| `A5` | Ordering -1 items (number validation) | DONE. `order` must be a JSON integer 0..100000; strings, NaN, negatives rejected. `server/src/validators/task.validator.js`, test `validation.test.js` | Chunk 4 |
| `A6` | Faking a payment | NOT APPLICABLE: owner decision 2026-12-14, no paid plans. Re-open (Chunk 43) if plans are sold | Chunk 43 |
| `A7` | Coupon/credit redeemed 100x (race) | NOT APPLICABLE: owner decision 2026-12-14, no paid plans. Re-open (Chunk 43) if plans are sold | Chunk 43 |
| `A8` | Mass assignment at signup/profile | DONE. Signup and profile update write only allow-listed fields; new users get the default role. Tests: `auth.test.js` (Mass assignment) | Chunk 3 |
| `A9` | Guessing login/reset/invite codes | TODO | Chunk 23 |
| `A10` | Prompt-injecting the AI | TODO. Existing Gemini features need hardening | Chunk 21 |
| `A11` | Script in username (XSS) | DONE. Names stored as plain text; React escapes on render (no `dangerouslySetInnerHTML`/`innerHTML` in client); email HTML escapes project name (`lib/escape.js`). Tests `validation.test.js`, `outputSafety.test.js` | Chunk 4 |
| `A12` | Uploading a non-photo | NOT APPLICABLE now: no upload routes (no multer). Re-check in Chunk 41 | Chunk 41 |
| `A13` | .env committed to git | DONE. gitleaks full-history scan (92 commits) clean; `server/.env` and `client/.env` gitignored, never committed. CI `secret-scan` job + `.githooks/pre-commit` | Chunk 2 |
| `A14` | Querying DB from outside | TODO | Chunk 40 |

### B

| ID | Item | Status | Chunk |
|---|---|---|---|
| `B1` | SQL injection | DONE. Prisma query builder only; ESLint bans `$queryRaw`/`$executeRaw`(`Unsafe`) (`server/eslint.config.js`). Query values must be strings, nested filters rejected (`security.test.js`) | Chunk 4 |
| `B2` | XSS | DONE. Client grep clean (no `dangerouslySetInnerHTML`/`innerHTML`/`eval`); API CSP `default-src 'none'`; client CSP in `client/vercel.json` (Report-Only, see memory.md); email HTML, Slack mrkdwn and CSV formula cells escaped (`lib/escape.js`). Tests `security.test.js`, `outputSafety.test.js` | Chunk 4 |
| `B3` | CSRF | DONE. Every non-GET/HEAD/OPTIONS request (incl. logout) needs an allow-listed Origin, else Referer origin; exact match. Socket.io handshake checks Origin too. OAuth callbacks stay GET + signed state. `middleware/security.middleware.js`, `lib/socket.js`, tests `security.test.js`, `socket.test.js` | Chunk 4 |
| `B4` | File upload validation | NOT APPLICABLE now: no upload routes. Re-check in Chunk 41 | Chunk 41 |
| `B5` | Object-level authz on every endpoint | DONE. Endpoint authz table above. Tests: `authz.test.js`, `socket.test.js`, `export.test.js` | Chunk 1 |
| `B6` | Rate limiting | DONE. Global 600 req / 5 min per IP on `/api`; search 60/min; AI 10, export 10, OAuth start/callback 20 per 15 min; login/signup and per-account login limits from Chunk 3. In-memory store. Test `security.test.js` | Chunk 4 |
| `B7` | JWT secret, short life, refresh, revoke | Partial: secret from env (Chunk 1); 1-day token, revocation via `User.tokenVersion` (bumped on logout). No refresh flow yet; no password change/reset endpoint exists (must bump `tokenVersion` when added). Tests: `auth.test.js`, `token.db.test.js` | Chunk 3 |
| `B8` | API secrets server-side | DONE. Gemini, Resend, OAuth and Slack secrets used only in `server/`; client bundle holds no keys (gitleaks dir scan) | Chunk 2 |
| `B9` | Secure password hashing | DONE. bcrypt cost 12; lower-cost hashes are upgraded on login. Tests: `auth.test.js` (Password hashing) | Chunk 3 |
| `B10` | MFA | TODO. Owner decision: MFA required for project admins only | Chunk 25 |
| `B11` | Tight CORS | DONE. Exact origins from `CLIENT_URL` (+ localhost outside production), credentials on, no `*`. Test `security.test.js` | Chunk 4 |
| `B12` | No auth tokens in browser storage | DONE. Session JWT only in an httpOnly cookie (Secure + SameSite=None in production, Lax in dev); never in a response body; client uses no browser storage. Tests: `auth.test.js` (Session cookie) | Chunk 3 |
| `B13` | Server-side permissions | DONE. All checks server-side (`requireRole`, `lib/access.js`). Tests: `authz.test.js` | Chunk 1 |
| `B14` | Row-level security | NOT APPLICABLE now: owner decision 2026-12-14, no RLS; app-layer authz + attack tests. Re-check in Chunk 41 | Chunk 41 |
| `B15` | Webhook signatures | TODO | Chunk 18 |
| `B16` | SSRF checks | TODO | Chunk 19 |
| `B17` | No exposed source maps | DONE. `client/vite.config.js` sets `build.sourcemap: false`; `npm run build` emits no `*.map` files; CI `npm run check:dist` (`client/scripts/check-dist.mjs`) fails on any map. Sentry stack traces stay minified (no private source map upload yet) | Chunk 13 |
| `B18` | Default credentials | TODO | Chunk 40 |
| `B18b` | Sensitive data out of logs | DONE: pino redact paths + whitelisting `err` serializer + `lib/scrub.js` (emails, bearer, JWT, Slack tokens, URL creds, OAuth query params); request logs show path only, no headers; ESLint `no-console: error` in server. Tested (`observability.test.js`) | Chunk 5 |
| `B19` | Dependency audit | Partial: `npm audit --audit-level=high` in CI. Server 0 high/critical (audit fix + overrides for `effect`, `deepmerge-ts` under prisma). Client 2 high need majors (react-router-dom 7, vite 8); client audit step non-blocking until approved | Chunk 2 |
| `B20` | Server-side schema validation | DONE. express-validator on every body/query (type, length, range, enums, ISO dates; reject, never truncate); path segments limited to `[A-Za-z0-9._-]{0,128}`; flat query parser. `server/src/validators/`, test `validation.test.js` | Chunk 4 |
| `B21` | Login rate limit per account+IP | DONE. Per-IP limiter on signup/login plus a per-account limiter on failed logins (5 per 15 min). Tests: `auth.test.js` | Chunk 3 |
| `B22` | Hash, never encrypt, passwords | DONE. Passwords are only hashed (bcrypt), never encrypted; no fast hashes. Tests: `auth.test.js` | Chunk 3 |
| `B23` | Generic errors | DONE. Global handler returns generic 400/413/500; integration/AI/analytics responses no longer echo `err.message` or env names; failed export jobs store a generic message. Test `errors.test.js`, `security.test.js` | Chunk 4 |
| `B24` | Final API key scan | DONE. gitleaks: full history clean; CI job scans every PR/push; pre-commit hook blocks staged secrets | Chunk 2 |
| `B25` | Automated security tests + scanner | TODO | Chunk 41 |
| `B26` | Load test 1k/10k users | TODO | Chunk 39 |
| `B27` | Backups + restore test | TODO | Chunk 40 |
| `B28` | Error monitoring | DONE: Sentry server (`instrument.js`) + client (`lib/sentry.js`), off when DSN unset, `sendDefaultPii: false`, `beforeSend` scrubber tested on both sides; logger reports every `error`/`fatal` with an `err`. Client DSN in `client/.env.production`. client verified 2026-12-14; server event verified 2026-12-14 (deliberate test via instrument.js + logger, sent locally with the server DSN; email scrubbed to [email] in Sentry). SENTRY_DSN set on Render; first prod event still to confirm the Render value | Chunk 5 |
| `B29` | Disaster recovery plan | TODO | Chunk 40 |

### C

| ID | Item | Status | Chunk |
|---|---|---|---|
| `C1` | HTTP/2 Rapid Reset | TODO | Chunk 39 |
| `C2` | Column truncation / max lengths | DONE. Text columns are Postgres `text`; app caps: name 50, project 100/500, task title 200, description 1000, tag 50 x20, comment 2000, view name 100, notes 20000, email 254, password 72 bytes at signup. Over-long input is rejected. Test `validation.test.js` | Chunk 4 |
| `C3` | SAML bypass | NOT APPLICABLE: no SAML/SSO. Re-check in Chunk 41 | Chunk 41 |
| `C4` | nOAuth email spoof | DONE. Provider-verified email required; match by provider id; no silent link by email; signed state bound to browser. Tests: `oauthLogin.test.js` | Chunk 1 |
| `C5` | GraphQL aliases | NOT APPLICABLE: no GraphQL. Re-check in Chunk 41 | Chunk 41 |
| `C6` | 2FA code replay | TODO | Chunk 25 |
| `C7` | ReDoS | DONE. All regexes reviewed: single character classes or anchored, no nested quantifiers; inputs length-capped (`.bail()`) before `isEmail`/regex checks; JSON body 100kb. Test `validation.test.js` (over-long email/query rejected) | Chunk 4 |
| `C8` | JWT algorithm confusion | DONE. `server/src/lib/token.js` pins HS256 on sign and verify and checks `iss`/`aud`; all JWT use goes through it. Tests: `auth.test.js` (JWT hardening) | Chunk 3 |
| `C9` | Request smuggling | TODO | Chunk 40 |
| `C10` | Cache poisoning | DONE. `Cache-Control: private, no-store` on all `/api` responses. Test `security.test.js` | Chunk 4 |
| `C11` | Spoofed IP header | DONE. `trust proxy` = 1 (Render's one proxy); limiter keys on `req.ip`, so client-added X-Forwarded-For entries are ignored. Test `security.test.js` | Chunk 4 |
| `C12` | Views bypass RLS | NOT APPLICABLE now: no RLS, no views or SECURITY DEFINER functions. Re-check in Chunk 41 | Chunk 41 |
| `C13` | Math.random tokens | DONE. No `Math.random` in app code; server ESLint rule `no-restricted-properties` makes it an error | Chunk 3 |
| `C14` | Timing attacks | DONE. Uniform login path (dummy bcrypt compare, identical error); constant-time compare for OAuth state MACs and nonces (`safeEqual`). Tests: `auth.test.js` | Chunk 3 |
| `C15` | Padding oracle | TODO | Chunk 17 |
| `C16` | Prototype pollution | DONE. `__proto__`/`constructor`/`prototype` keys rejected at any depth in body and query; simple query parser. Test `security.test.js` | Chunk 4 |
| `C17` | Template injection / eval | DONE: workflow templates are `{{dotted.path}}` lookups over a whitelisted context (`modules/workflows/template.ts`, `path.ts`): own properties only, prototype keys banned, no calls, size caps, Slack escaping of values; conditions have no regex or code. ESLint `no-eval`/`no-implied-eval`/`no-new-func`; grep test for eval/new Function/dynamic require in the workflow module. Tests `workflowLogic.test.js`. Email HTML is escaped (`outputSafety.test.js`, A11); PDF export builds pdfmake document objects (no templates) with URL access disabled | Chunk 10 |
| `C18` | XXE | NOT APPLICABLE now: no XML parsers. Re-check in Chunk 41 | Chunk 41 |
| `C19` | WebSocket hijack | DONE. Socket JWT; project membership on room and collab join; collab writes only from admitted sockets. Tests: `socket.test.js` | Chunk 1 |
| `C20` | Unicode account takeover | DONE. One normaliser (trim + NFKC + lowercase, `lib/userLookup.js`) for signup, login, OAuth, add-member, account limiter; legacy-form fallback refuses ambiguous matches; signup/OAuth treat an ambiguous email as taken. Tests `emailNormalization.test.js`, `userLookup.db.test.js` | Chunk 4 |

### D

| ID | Item | Status | Chunk |
|---|---|---|---|
| `D1` | Privacy policy | NEEDS MY DECISION: India primary (decided). Other countries? Business details? | Chunk 26 |
| `D2` | Terms | TODO | Chunk 26 |
| `D3` | Cookie policy | TODO | Chunk 26 |
| `D4` | Refund policy | NOT APPLICABLE: owner decision 2026-12-14, no paid plans. Re-open (Chunk 43) if plans are sold | Chunk 43 |
| `D5` | Cookie/form consent | TODO | Chunk 26 |
| `D6` | User data table + export/delete | TODO | Chunk 26 |
| `D7` | Third-party data list | TODO | Chunk 26 |
| `D8` | Alt text + contrast | TODO | Chunk 36 |
| `D9` | Keyboard-friendly forms | TODO | Chunk 36 |
| `D10` | No fake claims; business details | TODO | Chunk 26 |
| `D11` | Asset licences + local laws | TODO | Chunk 26 |

### E1

| ID | Item | Status | Chunk |
|---|---|---|---|
| `E1.1` | Cache API responses | TODO | Chunk 38 |
| `E1.2` | Stateless app / load balancer | DONE: Socket.io Redis adapter (`modules/realtime`), Yjs state in DB with version compare-and-set plus cross-instance sync, rate limits in Redis (`modules/ratelimit`, memory fallback), OAuth nonces in Redis (503 when down), socket size/rate/payload limits. Tested in `realtime.test.js` (two instances on one Redis under `RUN_REDIS_TESTS=1`) | Chunk 7 |
| `E1.3` | DB indexes | PARTIAL: workflow tables indexed for their filters (Workflow project+status, WorkflowRun project+status, workflow+createdAt, status+startedAt, expiresAt; ScheduledWorkflow isActive+nextExecutionAt), migration `1_workflow_model`, tests `workflows.db.test.js`. Gap: existing hot FK columns have no index (`Task.projectId`, `Task.assigneeId`, `Comment.taskId`, `Notification.userId`, `Activity.projectId`); needs `CREATE INDEX CONCURRENTLY` on prod (cannot run inside a migration transaction) | Chunk 9 (gap: owner to schedule) |
| `E1.4` | Compress images | TODO | Chunk 38 |
| `E1.5` | Loading skeletons | TODO | Chunk 27 |
| `E1.6` | Cache expensive queries | TODO | Chunk 38 |
| `E1.7` | Fix N+1 | TODO | Chunk 38 |
| `E1.8` | Debounce inputs | TODO | Chunk 31 |
| `E1.9` | Code splitting | DONE. Route-level `React.lazy` in `client/src/App.jsx`; main JS 1,302.41 kB (gzip 394.17) -> 529.94 kB (gzip 171.87), 42 chunks. CI `check:dist` fails under 10 JS chunks or a main chunk over 600 kB | Chunk 13 |
| `E1.10` | CDN for static assets | TODO | Chunk 38 |
| `E1.11` | Server-side caching | TODO | Chunk 38 |
| `E1.12` | Pagination | DONE. Workflow and run lists use opaque cursors (`createdAt desc, id desc`), limit 1-100 (default 20), filters status / workflowId / date range on existing indexes. BLUEPRINT 9.1/9.2 routes nest under `/api/projects/:projectId` (`/workflows...`, `/runs...`). Tests: `workflowApi.db.test.js` | Chunk 12 |
| `E1.13` | Lighthouse before/after | TODO | Chunk 38 |
| `E1.14` | Compress API payloads | TODO | Chunk 38 |
| `E1.15` | Remove re-renders | Partial: `TaskCard` and `KanbanBoard` memoized with stable handlers (ProjectDetail, MyTasks); `SocketContext` value memoized; notification count derived. No profiler numbers yet (Chunk 38) | Chunk 13 |
| `E1.16` | Minify JS/CSS | DONE. Vite production build minifies JS (esbuild) and CSS by default; noted in `client/vite.config.js`. CI `check:dist` fails if the main chunk is not minified | Chunk 13 |
| `E1.17` | Lazy-load images/routes | DONE for routes and heavy components (TaskModal/Yjs, Export, Integrations, Profile/Settings modals, Analytics/recharts). The app has no content images (only the SVG logo) | Chunk 13 |
| `E1.18` | Defer non-critical scripts | DONE. Sentry is a separate chunk loaded only when `VITE_SENTRY_DSN` is set; one Inter load (400-700, `display=swap`), font stack switched to Inter | Chunk 13 |
| `E1.19` | Remove unused deps/code | DONE. depcheck: removed `clsx`, `tailwind-merge` (no imports); postcss/tailwind/autoprefixer are used by `postcss.config.js`. Client lint 22 warnings -> 0 | Chunk 13 |
| `E1.20` | DB connection pooling | DONE: prod `DATABASE_URL` uses the Neon `-pooler` host with `connection_limit=10`; startup warns (never fails) in production on a Neon direct host (`config/env.js`, test `env.test.js`). Prisma CLI migration commands run by hand against the direct host. No `directUrl` in the schema: Prisma has no env fallback and every CLI command fails (P1012) without it | Chunk 9 |

### E2

| ID | Item | Status | Chunk |
|---|---|---|---|
| `E2.1` | Optimistic UI | TODO | Chunk 31 |
| `E2.2` | Uncompressed JSON | TODO | Chunk 38 |
| `E2.3` | Row-at-a-time DB loops | DONE (deadline reminders, stuck exports, comment notifications: one query + `createMany`; outbox sweep one `findMany`; tests `events.db.test.js`) | Chunk 8 |
| `E2.4` | Single dependency bottleneck | TODO. Partial (Redis/queue): Exports run on BullMQ with a 60s per-attempt timeout, 3 attempts, exponential backoff; enqueue fails fast (3s) to a 503 when Redis is down while other routes keep serving; readiness pings Redis with a 1s timeout. Tests: `queues.test.js`, `queues.redis.test.js`, `exportQueue.redis.test.js`, `export.test.js`, `health.test.js`. Open: no circuit breaker; Gemini/Slack/Google timeouts and capacity review not done | Chunk 6 |
| `E2.5` | Server rebuilding HTML per visitor | TODO | Chunk 38 |

### F

| ID | Item | Status | Chunk |
|---|---|---|---|
| `F1` | Spinner | TODO | Chunk 27 |
| `F2` | Skeleton | TODO | Chunk 27 |
| `F3` | Progress bar | TODO | Chunk 27 |
| `F4` | Pulsing loader | TODO | Chunk 27 |
| `F5` | Button loader | TODO | Chunk 27 |
| `F6` | Full-screen loader | TODO | Chunk 27 |
| `F7` | Pull-to-refresh | TODO | Chunk 27 |
| `F8` | Infinite-scroll loader | TODO | Chunk 27 |

### G

| ID | Item | Status | Chunk |
|---|---|---|---|
| `G1` | Optimistic UI | TODO | Chunk 31 |
| `G2` | Skeleton loaders | TODO | Chunk 27 |
| `G3` | Command palette | TODO | Chunk 32 |
| `G4` | Persistent sidebar | TODO. Partial: Sidebar exists | Chunk 33 |
| `G5` | Loading/empty states | TODO | Chunk 28 |
| `G6` | Autosave | TODO | Chunk 31 |
| `G7` | Debouncing | TODO | Chunk 31 |
| `G8` | Throttling | TODO | Chunk 31 |
| `G9` | Smart form validation | TODO | Chunk 24 |
| `G10` | Bulk actions | TODO | Chunk 32 |
| `G11` | Reusable data table | TODO | Chunk 32 |
| `G12` | Advanced filtering | TODO | Chunk 32 |
| `G13` | Keyboard shortcuts | TODO | Chunk 32 |
| `G14` | Tier indicators | NOT APPLICABLE: owner decision 2026-12-14, no paid plans. Re-open (Chunk 43) if plans are sold | Chunk 43 |
| `G15` | Onboarding capture | TODO | Chunk 33 |
| `G16` | Referral pages | NOT APPLICABLE: owner decision 2026-12-14, no paid plans. Re-open (Chunk 43) if plans are sold | Chunk 43 |
| `G17` | Custom 404 | TODO. Partial: NotFound page exists | Chunk 29 |
| `G18` | Mobile layouts | TODO | Chunk 33 |
| `G19` | Destructive-action protection | TODO | Chunk 31 |
| `G20` | Graceful error recovery | TODO | Chunk 29 |

### H

| ID | Item | Status | Chunk |
|---|---|---|---|
| `H1` | Empty states | TODO | Chunk 28 |
| `H2` | Skeleton loading | TODO | Chunk 27 |
| `H3` | Focus management | TODO | Chunk 36 |
| `H4` | Destructive styling | TODO | Chunk 31 |
| `H5` | Confirmation | TODO | Chunk 31 |
| `H6` | Undo | TODO | Chunk 31 |
| `H7` | Error recovery | TODO | Chunk 29 |
| `H8` | Sticky navigation | TODO | Chunk 33 |
| `H9` | Responsive typography | TODO | Chunk 36 |
| `H10` | Visual hierarchy | TODO | Chunk 36 |
| `H11` | Information scent | TODO | Chunk 36 |
| `H12` | Form validation | TODO | Chunk 24 |
| `H13` | Reduced motion | TODO | Chunk 34 |

### I1

| ID | Item | Status | Chunk |
|---|---|---|---|
| `I1.1` | Scale from 0.97 | TODO | Chunk 35 |
| `I1.2` | Press feedback | TODO | Chunk 35 |
| `I1.3` | Shake on error | TODO | Chunk 35 |
| `I1.4` | Directional slides | TODO | Chunk 35 |
| `I1.5` | Smooth height:auto | TODO | Chunk 35 |
| `I1.6` | transform/opacity only | TODO | Chunk 35 |
| `I1.7` | Instant theme switch | TODO | Chunk 35 |
| `I1.8` | Tooltip skip delay | TODO | Chunk 35 |
| `I1.9` | Velocity springs | TODO | Chunk 35 |
| `I1.10` | Rubber banding | TODO | Chunk 35 |

### I2

| ID | Item | Status | Chunk |
|---|---|---|---|
| `I2.1` | Stagger rows | TODO | Chunk 34 |
| `I2.2` | Dropdowns <=250ms | TODO | Chunk 34 |
| `I2.3` | Shorter exits | TODO | Chunk 34 |
| `I2.4` | Popovers from 0.95 | TODO | Chunk 34 |
| `I2.5` | Squash/stretch (playful only) | TODO | Chunk 34 |
| `I2.6` | Anticipation | TODO | Chunk 34 |
| `I2.7` | Follow-through (playful only) | TODO | Chunk 34 |
| `I2.8` | Arcs | TODO | Chunk 34 |
| `I2.9` | Easing | TODO | Chunk 34 |
| `I2.10` | No bounce on everyday UI | TODO | Chunk 34 |

### J

| ID | Item | Status | Chunk |
|---|---|---|---|
| `J1` | No red rules while typing | TODO | Chunk 24 |
| `J2` | Strict rules, no common passwords | TODO | Chunk 24 |
| `J3` | Honest strength feedback | TODO | Chunk 24 |
| `J4` | Suggest a password | TODO | Chunk 24 |
| `J5` | Outline is the meter | TODO | Chunk 24 |
| `J6` | Sound effects | TODO | Chunk 24 |
| `J7` | Privacy glass + character | TODO | Chunk 24 |
| `J8` | 8 design ideas | TODO | Chunk 24 |

### K

| ID | Item | Status | Chunk |
|---|---|---|---|
| `K1` | Folder structure | TODO. Partial: `server/src/modules/` started (TypeScript, ESM): `queues/`, `exports/`, `workers.ts`. Older code stays in `controllers/ services/ routes/ lib/` until each area is touched. Tests: `queues*.test.js`, `exportQueue.redis.test.js` | Chunk 6 |
| `K2` | Logic out of UI | Partial: cache list updates and task query params moved to pure helpers (`client/src/lib/listCache.js`, `queryKeys.js`). Tests: `listCache.test.js` | Chunk 13 |
| `K3` | Remove duplicate/dead code | Partial: unused imports/vars/handlers removed from the client (lint 0 warnings), duplicate filter/sort defaults merged. Server lint still has 5 unused-var warnings | Chunk 13 |
| `K4` | Naming convention | Partial: ESLint wired for server and client (lenient). Naming rule (`camelcase`) not enforced yet | Chunk 2 |
| `K5` | Error handling everywhere | Partial: process `unhandledRejection` (log + report) and `uncaughtException` (log + report + graceful exit 1); unguarded awaits in socket/Yjs join handlers now caught; ESLint `no-empty: error` in server. Client `no-empty` still warn | Chunk 5 |
| `K6` | Validated env config | DONE. `server/src/config/env.js` fails fast at startup; no secret fallbacks. Tests: `env.test.js` | Chunk 1 |
| `K7` | Reusable components | TODO | Chunk 32 |
| `K8` | State management split | Partial: split documented in `docs/architecture.md`; TanStack Query for projects, project tasks and notifications with socket cache updates; other screens migrate gradually | Chunk 13 |
| `K9` | Docs + ARCHITECTURE | TODO. Partial: README + docs/architecture.md exist | Chunk 42 |
| `K10` | Scalable AI structure | TODO | Chunk 21 |

### L

| ID | Item | Status | Chunk |
|---|---|---|---|
| `L1` | Initial | TODO | Chunk 28 |
| `L2` | Loading | TODO | Chunk 28 |
| `L3` | Progress | TODO | Chunk 28 |
| `L4` | Skeleton | TODO | Chunk 28 |
| `L5` | Pull to refresh | TODO | Chunk 28 |
| `L6` | Infinite-scroll loading | TODO | Chunk 28 |
| `L7` | Empty | TODO | Chunk 28 |
| `L8` | First use | TODO | Chunk 28 |
| `L9` | No search results | TODO | Chunk 28 |
| `L10` | Offline | TODO | Chunk 28 |
| `L11` | No notifications | TODO | Chunk 28 |
| `L12` | Error | TODO | Chunk 29 |
| `L13` | Form validation error | TODO | Chunk 29 |
| `L14` | 404 | TODO. Partial: NotFound page exists | Chunk 29 |
| `L15` | 500 | TODO | Chunk 29 |
| `L16` | Timeout | TODO | Chunk 29 |
| `L17` | Warning | TODO | Chunk 29 |
| `L18` | Success | TODO | Chunk 30 |
| `L19` | Confirmation | TODO | Chunk 30 |
| `L20` | Toast | TODO | Chunk 30 |
| `L21` | Undo | TODO | Chunk 30 |
| `L22` | Permission request | TODO | Chunk 30 |
| `L23` | Permission denied | TODO | Chunk 30 |
| `L24` | Login required | TODO | Chunk 30 |
| `L25` | Logged-out | TODO | Chunk 30 |
| `L26` | Suspended | TODO | Chunk 30 |
| `L27` | Paywall | NOT APPLICABLE: owner decision 2026-12-14, no paid plans. Re-open (Chunk 43) if plans are sold | Chunk 43 |
| `L28` | Hover | TODO | Chunk 33 |
| `L29` | Active | TODO | Chunk 33 |
| `L30` | Focused | TODO | Chunk 33 |
| `L31` | Disabled | TODO | Chunk 33 |
| `L32` | Selected | TODO | Chunk 33 |
| `L33` | Editing | TODO | Chunk 33 |
| `L34` | Read-only | TODO | Chunk 33 |
| `L35` | Partial data | TODO | Chunk 29 |
| `L36` | Stale data | TODO | Chunk 29 |
| `L37` | Syncing | TODO | Chunk 29 |
| `L38` | Rate-limit | TODO | Chunk 29 |

### M

| ID | Item | Status | Chunk |
|---|---|---|---|
| `M1` | Aesthetic-usability | TODO | Chunk 37 |
| `M2` | Proximity | TODO | Chunk 37 |
| `M3` | Von Restorff | TODO | Chunk 37 |
| `M4` | Zeigarnik | TODO | Chunk 37 |
| `M5` | Tesler | TODO | Chunk 37 |
| `M6` | Pragnanz | TODO | Chunk 37 |
| `M7` | Serial position | TODO | Chunk 37 |
| `M8` | Progressive disclosure | TODO | Chunk 37 |
| `M9` | Common region | TODO | Chunk 37 |
| `M10` | Fitts | TODO | Chunk 37 |
| `M11` | Similarity | TODO | Chunk 37 |
| `M12` | Recognition over recall | TODO | Chunk 37 |
| `M13` | Pareto | TODO | Chunk 37 |
| `M14` | Occam | TODO | Chunk 37 |
| `M15` | Parkinson | TODO | Chunk 37 |
| `M16` | Uniform connectedness | TODO | Chunk 37 |
| `M17` | Active user paradox | TODO | Chunk 37 |
| `M18` | Cognitive load | TODO | Chunk 37 |
| `M19` | Default effect | TODO | Chunk 37 |
| `M20` | Hick | TODO | Chunk 37 |

### N

| ID | Item | Status | Chunk |
|---|---|---|---|
| `N1` | Build/lint/type/tests pass | TODO | Chunk 42 |
| `N2` | Security scans + attack tests | TODO | Chunk 42 |
| `N3` | Perf before/after + load | TODO | Chunk 42 |
| `N4` | Accessibility audit | TODO | Chunk 42 |
| `N5` | Every ID has status | TODO | Chunk 42 |
| `N6` | Final report | TODO | Chunk 42 |

### O

| ID | Item | Status | Chunk |
|---|---|---|---|
| `O1` | CI/CD + branch protection | Partial: `ci.yml` runs lint, server tests, client build, `npm audit`, gitleaks. Branch protection on `main` is an owner manual step | Chunk 2 |
| `O2` | Unit/smoke/regression tests | TODO | Chunk 42 |
| `O3` | Multi-device test | TODO | Chunk 42 |
| `O4` | Slow-network test | TODO | Chunk 42 |
| `O5` | Staging env | TODO | Chunk 40 |
| `O6` | Rollback plan (=B29) | TODO | Chunk 40 |
| `O7` | Structured logging (=B18b) | DONE: pino JSON in prod, pino-pretty in development, silent in test; pino-http request ID (`X-Request-Id`, server-generated) on every line via AsyncLocalStorage mixin. Tested | Chunk 5 |
| `O8` | Error tracking (=B28) | DONE: see `B28`. client verified 2026-12-14; server event verified 2026-12-14 (deliberate test via instrument.js + logger, sent locally with the server DSN; email scrubbed to [email] in Sentry). SENTRY_DSN set on Render; first prod event still to confirm the Render value | Chunk 5 |
| `O9` | Alerting | TODO | Chunk 39 |
| `O10` | Perf monitoring | TODO | Chunk 39 |
| `O11` | Uptime monitoring | DONE: `GET /api/health` (liveness, no DB) and `GET /api/health/ready` (DB `SELECT 1`, 3s timeout, 503 when down). Tested. UptimeRobot monitors `/api/health` (owner set up 2026-12-14) | Chunk 5 |
| `O12` | Spend caps | TODO | Chunk 39 |
| `O13` | Backups (=B27) | TODO | Chunk 40 |
| `O14` | Secrets (=A13/B24) | DONE (=A13/B24). gitleaks in CI and pre-commit; full `server/.env.example` with fake values | Chunk 2 |
| `O15` | Rate limiting (=B6) | DONE (see B6) | Chunk 4 |
| `O16` | Dependency audit (=B19) | Partial (=B19). See B19 | Chunk 2 |
| `O17` | Auth on every endpoint | DONE. Endpoint authz table above. Tests: `authz.test.js`, `oauthLogin.test.js` | Chunk 1 |
| `O18` | Domain + HTTPS/HSTS | TODO | Chunk 40 |
| `O19` | SPF/DKIM/DMARC | TODO | Chunk 40 |
| `O20` | Password reset works (=A9) | TODO | Chunk 23 |
| `O21` | Email verification works | TODO | Chunk 23 |
| `O22` | Account/data deletion (=D6) | TODO | Chunk 23 |
| `O23` | SEO + AEO | TODO | Chunk 38 |
| `O24` | OG images + favicon | TODO | Chunk 38 |
| `O25` | Broken links + 404/500 | TODO | Chunk 38 |
| `O26` | Images (=E1.4) | TODO | Chunk 38 |
| `O27` | Caching | TODO | Chunk 38 |
| `O28` | Form validation + spam | TODO | Chunk 26 |
| `O29` | Mobile (=G18) | TODO | Chunk 33 |
| `O30` | Contrast (=D8) | TODO | Chunk 36 |
| `O31` | Analytics after consent | TODO. Owner decision: GA4, loaded only after consent | Chunk 26 |
| `O32` | Conversion tracking | TODO | Chunk 26 |
| `O33` | AI evals | TODO | Chunk 22 |
| `O34` | Prompt-injection tests (=A10) | TODO | Chunk 21 |
| `O35` | Model API fallback | TODO | Chunk 21 |
| `O36` | Token limits | TODO | Chunk 21 |

### P

| ID | Item | Status | Chunk |
|---|---|---|---|
| `P1` | Name stays Task Flow | DONE: no rename; FlowForge appears only in the do-not-rename rules (grep) | Chunk 0 |
| `P2` | Evolve, never rewrite | DONE: rule in docs/rules.md; Chunk 0 changed no app code (git diff --stat) | Chunk 0 |
| `P3` | Follow BLUEPRINT build order | DONE: docs/phases.md follows BLUEPRINT order; verified by ID-check script | Chunk 0 |
| `P4` | Interleave checklist via phases.md | DONE: every ID mapped to exactly one chunk; verified by ID-check script | Chunk 0 |
