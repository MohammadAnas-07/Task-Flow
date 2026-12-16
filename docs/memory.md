# Memory

Update at the end of every chunk. Newest first.

## Current state (2026-12-16, Chunk 14 in progress on `chunk-14-builder`)
- Chunk 14 (no new IDs, no migration): visual workflow builder. Lenient draft save: `validateDraft` (`workflows/definition.ts`) refuses only unsafe input (raw-input caps, prototype keys, strict top-level keys, schemaVersion, max nodes/edges, unique/non-reserved node ids); everything publish would reject comes back as `validation` (typed `DefinitionError[]`), on POST/PUT and on GET `/workflows/:id`. The trigger is optional in a draft (`MISSING_TRIGGER`). Publish stays strict (`validateDefinition`).
- `GET /api/projects/:projectId/workflow-catalog` (`workflows/catalog.ts`): node types, labels, categories, handles, `hasOutputs`, default config, config JSON Schema from Zod (`z.toJSONSchema`; template fields carry `x-template: true`), trigger types with whitelisted `variables` (kept in sync with `buildContext` by a test), limits. `GET /workflow-integrations`: connected Slack of the project (`connectedSlackInProject`), `{id, provider, displayName}` only. Both: any member; non-member or unknown project 404.
- Client: `@xyflow/react` 12 (13 is a breaking major; pinned `^12.12.1`) and `zustand` 5. Pure editor logic in `client/src/lib/workflowEditor.js` (vanilla store, `toDefinition`/`fromDefinition` writing only server keys, short ids, connection rules, revision-based dirty flag, read-only), tested with `node --test`. Routes `/workflows` (list + create, project picker) and `/workflows/:projectId/:workflowId` (builder), both lazy. Builder chunk 194 kB (gzip 62); main 532 kB (limit 600). Only Save is wired; Test/Publish/Activate are disabled placeholders (Chunk 15).
- CSP: no change. React Flow injects no `<style>` tags; it uses inline `style` attributes (already allowed by `style-src 'unsafe-inline'`) and its stylesheet ships in the lazy builder CSS chunk served from `'self'`. React Flow attribution is shown (MIT; hiding it needs Pro).

## Previous state (after Chunk 13, merged as PR #44)
- Client: route-level `React.lazy` + one Suspense fallback (loaders in Chunk 27). TaskModal (Yjs), Export, Integrations, Profile/Settings modals load lazily; Analytics (recharts) is its own route chunk. Main JS 1,302.41 kB (gzip 394.17) -> 529.94 kB (gzip 171.87).
- Sentry client is a lazy chunk, loaded only when `VITE_SENTRY_DSN` is set; errors before it loads are not reported. `vite:preloadError` reloads the page once (10 s guard) so tabs open across a deploy pick up the new chunks.
- TanStack Query v5 (`@tanstack/react-query`): `lib/queryClient.js` (retry off, no refetch on focus), `lib/queryKeys.js`, `api/queries.js`, `lib/listCache.js`. Migrated: projects list (also AI assistant), project detail + tasks, notifications. `AuthContext` clears the cache on login, signup and logout (a 401 redirect reloads the page). State split documented in `docs/architecture.md`.
- `build.sourcemap: false` explicit; no `.map` in `dist`. Sentry traces stay minified. CI runs `npm run check:dist` after the client build (no maps, >= 10 JS chunks, main chunk <= 600 kB, minified).
- Lazy pages suspend inside `AppLayout` (sidebar/navbar stay); the outer Suspense in `App.jsx` covers Landing, Login, Signup and NotFound.
- `QUEUE_PREFIX` falls back to `'bull'` explicitly, so production keys are unchanged.
- Fonts: Tailwind stacks are Inter; `index.html` loads Inter once, weights 400-700, `display=swap`. Former weight-300 tokens (`lead-airy`, `button-large`) now 400.
- Removed `clsx`, `tailwind-merge`. Client lint 0 warnings. Client `npm test` runs `scrub.test.js` and `listCache.test.js`.
- Flaky `execution.db` "cancels between steps": cause was cross-file job pickup. Jest runs files in parallel against one Redis; `workflowTriggers.db.test.js` also runs an `EXECUTION_QUEUE` worker (without the test's mocks) and obliterates the queue in `afterAll`. Fix: `QUEUE_PREFIX` env (BullMQ `prefix`, unset in prod = default `bull`), set to a random value per test file in `jest.setup.js`. Before: 10/10 paired runs had failures; after: 20/20 green, full suite 421/421.

## Previous state (after Chunk 12, merged as PR #43)
- Prod migrated 2026-12-16 by the owner: `3_workflow_api` applied with `migrate deploy` on production Neon, direct URL, `migrate status` up to date, before PR #43 merged. Next migrations follow the same order: backup branch, migrate on prod, then merge.
- Chunk 12 (E1.12): workflow + run HTTP API in `server/src/modules/workflowApi/routes.ts`, mounted at `/api/projects/:projectId` (BLUEPRINT 9.1/9.2 paths nest under the project so `requireRole` scopes them). Reads: member. Writes (create, draft PUT, publish, activate, deactivate, test, retry, cancel): owner/ADMIN. Every lookup is `{ id, projectId }`, so foreign ids give 404. Zod on params/query/body. Explicit serializers: never `run.context`, never integration rows; step summaries are already redacted.
- Migration `3_workflow_api` (additive): `Workflow.draft` JSONB (256 KB CHECK, API caps 64 KB), `WorkflowRun.retryOfId`, `ActivityType` += `WORKFLOW_PUBLISHED/ACTIVATED/DEACTIVATED`. Applied on prod (see above).
- Draft PUT validated and rejected invalid definitions (literal brief); made lenient in Chunk 14.
- Publish: `validateDefinition` with `maxRunDurationMs`, warnings returned; `publishVersion` (row-lock counter) gives distinct numbers under concurrency. Activate: needs a published version; every `integrationId` in it must be a connected SLACK integration of the project (`connectedSlackWhere`: webhook, or token + channel; nothing decrypted).
- Quotas: 20 non-archived workflows, 10 ACTIVE per project (`WORKFLOW_API_LIMITS`), checked in a SERIALIZABLE transaction retried on P2034 (raw `FOR UPDATE` is lint-banned). Run limits still come from `startRun`.
- `task.updated` filter: trigger config `changedFields` (allow-list `TASK_CHANGE_FIELDS`, no `order`). `updateTaskInTx` puts value-compared `changedFields` on the TASK_UPDATED event; `triggered.changedFieldMatches` skips filtered workflows when none changed (old events without the list match no filtered workflow). No filter = `TASK_UPDATED_WITHOUT_FILTER` warning.
- Test endpoint: `engine.simulateRun` walks the graph in memory with `executors.simulators` (task create/update, Slack, delay): read-only checks, no run row, no queue, no task write, no Slack call, no decrypt. Payload size-capped, `projectId` forced to the route's project.
- Retry: FAILED only, run must still have `context`; new run on the same pinned version, `retryOfId` set, idempotency key `retry:<runId>` (a second retry of the same run gets 409). A run with NEEDS_REVIEW steps needs `confirm: true` (409 `NEEDS_REVIEW_CONFIRM` otherwise); `depth` is carried over. The retry re-runs from the start, so steps that SUCCEEDED in the original (task create, Slack post) run again. Cancel: `requestCancel`, 409 when terminal.
- Rate limits keyed by user after auth (`limits.workflowWrite/Publish/Test`). Tests: `workflowApi.db.test.js` (28, DB + Redis; filter, authz and simulator guards mutation-checked). Local full run: 30 suites / 420 tests (before the Origin test). Seen once on this branch: `execution.db` "cancels between steps" failed in a full run; passed on rerun; not yet proven pre-existing on main and OAuth tests on leftover `rl:*` keys.

## Previous state (after Chunk 11 Part B, merged as PR #42)
- Chunk 11 Part B (no new IDs, no migration): executors `action.task.create`, `action.task.update`, `action.slack.send_message` in `execution/executors.ts`; trigger wiring in `execution/triggered.ts`, called at the end of the TASK_CREATED/TASK_UPDATED outbox handlers. ACTIVE workflows of the event's project only, latest published version, `idempotencyKey = <eventId>:<workflowId>`. No workflow runs in production until a workflow is ACTIVE, and nothing can activate one before the Chunk 12 API.
- Task actor (owner decision 2026-12-16): the workflow's `createdById` is the actor and `creatorId`. Each run re-checks that this user is still a project member (owner counts). If not, the step goes NEEDS_REVIEW, the run FAILED, and nothing is written. No system user. Activity details: `... via workflow "<name>"`. Membership only, not role: a MEMBER's workflow can update any task in the project (open risk).
- Task writes: `services/task.service.js` `createTaskInTx`/`updateTaskInTx` (task + outbox event), shared by `task.controller.js` and the executors. The executor writes the task, the activity row and the event, then calls `runtime.completeStep(tx)` in the same transaction. `completeStep` flips the step SUCCEEDED only `where status = RUNNING`, otherwise it throws `StepNotRunningError` and rolls the write back.
- Engine settles steps through `repository.settleStepRun` (conditional on RUNNING) everywhere. A timed-out or re-delivered attempt can no longer overwrite a committed success. When a settle loses, `lostSettle` moves on if the winner succeeded.
- Executor results: `{ status: 'failed', needsReview: true }` means step NEEDS_REVIEW + run FAILED, no retry. `NodeExecutor.escape: 'slack'` makes `renderConfig` escape substituted values (not the author's text).
- Slack executor: the integration must match `{ id, projectId: run's project, type: SLACK }`, otherwise the step FAILs without a call. Token decrypt happens only in `slack.service.sendSlackMessage`. Axios errors are never passed on (their config holds the webhook URL and the bearer token). A network error throws, so the step goes NEEDS_REVIEW. 429/`ratelimited` is retried. A 5xx goes NEEDS_REVIEW because it may have posted. Other rejections FAIL without retry. `lib/scrub.js` now also masks `hooks.slack.com` URLs.
- Loop guard: action events carry `payload.origin = { runId, workflowId, depth }`. A workflow is never started by its own action's event. Run depth is 0 for a human event and origin.depth + 1 otherwise. A run above depth 3 (`MAX_TRIGGER_DEPTH`) is not started; it is only logged. So one chain holds at most 4 runs (depths 0-3). Workflows start first in the TASK_* handler, before the built-in Slack/Calendar effects, so a dead-lettered effect cannot stop them.
- `outbox.ts` now loads `handlers.ts` lazily inside `dispatchEvent`. Writers import the outbox for `recordEvent`, and the eager import pulled in every side-effect service plus a cycle back to the engine.
- `validateDefinition(input, { maxRunDurationMs })` returns `warnings` on success. `DELAY_EXCEEDS_RUN_DURATION` fires when the longest delay path reaches the run limit. The engine calls it without the option. The Chunk 12 publish/validate API must pass `EXECUTION_LIMITS.maxRunDurationMs` and show the warnings.
- Tests: `workflowTriggers.db.test.js` (12, DB + Redis; the Redis-down test goes through the real `checkPendingFlag` sweep and is mutation-checked). Covers: end to end (event, condition, mocked Slack), Slack escaping, duplicate event, timeout race (mutation-checked), cross-project task/integration, creator removed, loop + depth cap, project scoping, Redis down at write, and no secrets in summaries or logs. `workflowLogic.test.js` has +3 delay-warning tests. Local full run with DB + Redis: 29 suites / 393 tests. Real-Node smoke (`node src/worker.js` + seed script) ran a task.created -> task.create run to SUCCEEDED. Local gotcha: a second full run within 15 min fails auth tests on leftover `rl:*` Redis keys; delete them first.
- Chunk 11 Part A (no new IDs): execution engine core in `server/src/modules/execution/` (`runState.ts`, `engine.ts`, `executors.ts`, `redact.ts`, `index.ts`).
- Prod migrated 2026-12-16 by the owner on production Neon, direct URL: prod had NO migration history and no workflow tables (the 2026-12-15 Chunk 9 note below was wrong). Diff showed only workflow CREATEs, so `migrate resolve --applied 0_init`, then `migrate deploy` applied `1_workflow_model` + `2_execution_engine`; `migrate status` up to date. A pre-migration Neon backup branch exists; leave it untouched. A Neon password was pasted in chat: owner to reset the database password and update Render.
- Migration `2_execution_engine` (additive): `WorkflowRun.context` (Json, 64 KB CHECK), `depth`, `cancelRequested`, `resumeAt`, `updatedAt`, index `(projectId, createdAt)`. Prod must run `migrate deploy` before this code deploys (the Prisma client selects the new columns).
- Statuses: run adds `QUEUED`; step adds `WAITING` and `NEEDS_REVIEW`. `runState.transition` is the only status writer: conditional `updateMany` on the allowed from-states, so a racing worker loses cleanly. `RUNNING -> RUNNING` is the per-step heartbeat (bumps `updatedAt`).
- Engine: `startRun` = idempotent `createRun` (key = eventId + workflowId, set by the Part B caller) + limits check + QUEUED + enqueue. Redis down: run stays QUEUED, the hourly `workflow-run-recovery-hourly` sweep (at :07, `HOURLY_DB_PATTERN`) re-queues it. One BullMQ job per node on `workflow-execution`; each job reloads the run, its pinned `WorkflowVersion` and its step rows, re-runs `validateDefinition`, picks the next node (topological order, at least one active incoming edge, handle match for conditions) and runs it. Branches run one after another (`shortcut:` comment in `engine.ts`).
- Crash resume: a SUCCEEDED step is never re-run. A step left RUNNING is marked FAILED and retried if the executor is `none`/`transactional`, or NEEDS_REVIEW + run FAILED (no retry) if `external`. On `external` executors a timeout or a throw is NEEDS_REVIEW too; only a returned `{ status: 'failed', retryable: true }` is retried.
- Retries: engine-owned (not BullMQ attempts): default 3 attempts, backoff 5 s * 2^(n-1) via delayed jobs, attempt number on `WorkflowStepRun`. Exhaustion = run FAILED + job thrown as `UnrecoverableError` (BullMQ failed set = dead letter, kept per default options).
- Delay: `flow.delay` step goes WAITING, run WAITING with `resumeAt`, delayed job `<stepRunId>-resume`. Sweep also re-queues WAITING runs 5 min past `resumeAt`. Without `REDIS_URL` (local dev) steps run in-process with `setTimeout` and delays do not survive a restart.
- Cancel: `requestCancel` sets `cancelRequested`; PENDING/QUEUED/WAITING cancel at once, RUNNING cancels before the next step. `transition` refuses to advance (QUEUED/RUNNING/WAITING) a flagged run; the loser calls `cancelIfRequested`.
- Known limit: max run duration is 8 days, so a workflow with two 7-day delays can never succeed.
- Limits (`EXECUTION_LIMITS`, env overrides `WORKFLOW_MAX_STEPS_PER_RUN` 100, `WORKFLOW_MAX_RUN_DURATION_MS` 8 days, `WORKFLOW_MAX_CONCURRENT_RUNS` 10, `WORKFLOW_MAX_RUNS_PER_HOUR` 200): over a project limit the run is created FAILED with "Rejected: ..."; over steps/duration the run FAILs.
- Redaction (`redact.ts`): secret-named keys -> `[redacted]`, strings through `lib/scrub.js` patterns (tokens, emails) and cut at 500 chars, depth 8, 50 items; then the repository 8 KB summary cap. Applied to trigger payload, step input/output, errors and engine logs. The run `context` is NOT redacted (already whitelisted by `buildTriggerContext`, and templates need real values); over 8 KB the run is rejected FAILED instead of storing a truncated preview.
- Executor contract: `execute(context, config, runtime)` = BLUEPRINT 6.4 plus a third `runtime` argument (`projectId`, `workflowId`, `runId`, `stepRunId`, `depth`) for idempotency keys and scoping. `sideEffect` decides crash handling.
- Tests: `execution.test.js` (9, no DB), `execution.db.test.js` (22, RUN_DB_TESTS=1 + RUN_REDIS_TESTS=1 for the queue block). Local full run with DB + Redis: 28 suites / 378 tests. Local test DB must be built by `migrate deploy`; the old `taskflow_test` is db-push era and lacks the workflow tables (used a fresh `taskflow_engine`).

## Previous state (after Chunk 10)
- Chunk 10 (C17): pure workflow logic in `server/src/modules/workflows/` (no DB, routes, execution or network). Zod 4 installed (server dependency) for the definition and config schemas.
- `definition.ts`: `validateDefinition(input)` returns `{ ok: true, definition }` or `{ ok: false, errors: [{ code, message, nodeId?, edgeIndex?, path? }] }`. Order: raw precheck (`safeInput.ts`: rejects `__proto__`/`constructor`/`prototype` keys at any depth, depth 20, 5000 values, 3000-char strings; iterative, so deep input cannot overflow the stack), strict Zod shape (`schemaVersion: 1`), per-node config, graph.
- Shape: top-level `trigger` with reserved id `"trigger"` (edges start at `source: "trigger"`); `nodes` must not contain trigger types (MULTIPLE_TRIGGERS). Edges `{ source, target, sourceHandle? }`; `condition` needs `true`/`false`, other nodes take no handle; `end` has no outputs. Graph limits: 50 nodes, 100 edges, depth 25, fan-out 10. Cycles rejected (Kahn), unreachable nodes rejected.
- `nodes.ts`: registry of node types with Zod config schemas and handles: `task.created`, `task.updated`, `webhook.received`, `condition`, `action.task.create`, `action.task.update`, `action.slack.send_message` (takes `integrationId`; never a webhook URL or token), `flow.delay` (max 7 days), `end`. BLUEPRINT 6.4 `WorkflowNodeExecutor` is a type only; executors come with the engine.
- `triggers.ts`: `TASK_CREATED` -> `task.created`, `TASK_UPDATED` -> `task.updated`; `webhook.received` has no outbox event yet (body checked with the same precheck). `buildTriggerContext` keeps whitelisted fields only (`task.*` minus editor state/calendar id, `assignee.{id,name}`, `actor.id`, `project.id`, `change.statusChangedTo`); no emails, comments or tokens.
- `conditions.ts`: rules and and/or groups (depth 4, 50 rules). Strict equality, numbers only for gt/gte/lt/lte, `in` needs a list, no regex. Missing field = false for every operator (not_equals and is_empty included).
- `template.ts`: `{{dotted.path}}` only, via `path.ts` (own data properties of plain objects/arrays, array indexes only, no getters, no functions, banned prototype keys). Bad or missing placeholders render `''` plus a warning. Caps: input/output 10k chars, value 2k, 100 placeholders. `escape: 'slack'` escapes substituted values only (`lib/escape.js`). `templateString()` rejects invalid placeholders when a definition is saved.
- No-eval: ESLint `no-eval`, `no-implied-eval`, `no-new-func` (whole server) plus a grep test over `modules/workflows/*.ts` (also bans `require(`, dynamic `import(`, `child_process`, `vm`; keep those words out of comments there).
- Tests: `workflowLogic.test.js` (50, no DB, includes the BLUEPRINT 6.3 example). CI with DB + Redis: 26 suites / 347 tests.

## Previous state (after Chunk 9)
- Chunk 9 (E1.3 partial, E1.20): workflow data model + repository in `server/src/modules/workflows/` (`repository.ts`, `index.ts` retention job). No HTTP routes, no engine.
- Models: `Workflow` (`latestVersion` counter), `WorkflowVersion` (immutable), `WorkflowRun` (has `projectId` too), `WorkflowStepRun`, `ScheduledWorkflow`, `WorkflowApproval`. Statuses are strings checked against `as const` arrays in `repository.ts` (Zod arrived in Chunk 10; repository not migrated to it). Actor ids are plain strings without FKs.
- Migrations exist now: `prisma/migrations/0_init` (baseline = schema before Chunk 9) and `1_workflow_model` (tables, CHECK size backstops, immutability trigger). Schema changes go through migrations from now on; the old "`db push` on prod" steps are retired. `db push` never creates triggers or CHECKs.
- Immutability: trigger `WorkflowVersion_immutable` rejects UPDATE always and DELETE unless the parent `Workflow` row is already gone (cascade). The repository has no version update/delete function.
- Version numbering: publish runs `UPDATE "Workflow" SET latestVersion = latestVersion + 1 WHERE id AND projectId` in one transaction (row lock serialises publishers); `@@unique([workflowId, versionNumber])` is the backstop. No advisory locks (transaction-mode pooler).
- Tenant scoping: every repository function takes `projectId`; reads use `findFirst` with `projectId` (directly or through the parent relation), writes put `projectId` in the `where`/`connect` filter. Never `findUnique` by id alone. Unknown or foreign ids return `null`/`false`.
- Idempotency: `createRun` with an existing `(workflowId, idempotencyKey)` returns the existing run (`created: false`). Step runs unique on `(runId, nodeId, attempt)`; approvals on `(runId, nodeId)`.
- Size caps: JSON summaries 8 KB (bigger ones are stored as `{ truncated, bytes, preview }`), error text 2000 chars; the DB CHECKs (64 KB / 4000 chars) only stop writers that bypass the repository.
- Retention: `WorkflowRun.expiresAt` (default 30 days). `workflow-run-cleanup-daily` at 03:07 (inside the hourly DB wake) deletes finished runs past it; steps and approvals cascade. Unfinished runs are kept.
- CI: `prisma migrate deploy` + `migrate diff --exit-code` drift check replace `db push`. Render build is unchanged (no `migrate deploy` there yet).
- E1.20: prod `DATABASE_URL` already uses the Neon `-pooler` host with `connection_limit=10`. `validateEnv()` now returns warnings (index.js/worker.js log them); it warns in production on a Neon host without `-pooler`. No `directUrl`: Prisma has no env fallback, and every CLI command fails (P1012) when it is unset. Run CLI migration commands by hand with the direct host (hostname without `-pooler`).
- Prod migrated 2026-12-15 by the owner: baseline diff empty, `migrate resolve --applied 0_init`, then `migrate deploy` (applied `1_workflow_model`) run by hand with the Neon direct URL; `migrate status` up to date. Prisma CLI needs `channel_binding=require` removed from the Neon URL and `connect_timeout=30` for a suspended compute.
- Server `npm test` with DB + Redis: 25 suites / 296 tests. Lint 0 errors.

## Previous state (after Chunk 8)
- Chunk 8 (E2.3): transactional outbox in `server/src/modules/events/` (`outbox.ts` write/publish/dispatch/sweep, `handlers.ts` side effects, `index.ts` workers + schedulers).
- `EventOutbox` table (no FKs; `status` String PENDING/PUBLISHED/DEAD; `handled` String[] of handler keys already run). Prod needs the SQL in the Chunk 8 PR before the code deploys, or every task write returns 500.
- Writes: `createTask`, `updateTask`, `deleteTask`, `createComment`, `addMember` write the row with `recordEvent(tx, ...)` inside `prisma.$transaction(fn, TX_OPTIONS)` (maxWait 10s, timeout 15s for Neon cold starts), then `publish(id)` fire-and-forget. `logActivity` stays in the controller (not a side effect of the event).
- Publish: no REDIS_URL (local/tests) dispatches inline; otherwise enqueue on `outbox` (jobId = event id) and `SET outbox:pending`. Redis down: write still succeeds; flag set again on the shared connection's next `ready`; hourly recovery sweep catches the rest.
- Dispatch: row PUBLISHED/DEAD = no-op (durable dedup; BullMQ keeps only 100 completed jobs). Each effect runs under a key (`notify`, `slack:<integrationId>`, `calendar`, ...) appended to `handled`, so a retry after partial success does not repeat it. Last failed attempt sets DEAD with `lastError`.
- Slack and Calendar services now throw (`postSlackEvent` per integration, `syncTaskToGoogleCalendar`, `removeGoogleCalendarTaskEvent`), so the dispatcher retries; `sendSlackEventNotification` is gone. The Calendar handler re-reads the task row, so out-of-order retries sync the current state.
- Schedules (BullMQ job schedulers, all DB jobs at minute 7 of the hour, `HOURLY_DB_PATTERN` in `modules/queues`): `outbox-flag-check` every 60s reads only Redis (GETDEL `outbox:pending`, then queries the DB only if it was set); `outbox-recovery-sweep`, `deadline-check-hourly`, `export-cleanup-hourly` (now also fails PENDING/PROCESSING exports older than 30 min and notifies the owner) at :07; `outbox-prune-daily` at 03:07 deletes PUBLISHED rows older than 7 days. Idle: 1 Neon wake per hour.
- The 10-minute `setInterval` deadline loop is gone. Reminders now run hourly (same 24h window, same 12h dedup by assignee + title). Without REDIS_URL no schedulers run, so local dev gets no deadline reminders.
- Events need a worker: RUN_WORKER_INLINE=true (Render) or `node src/worker.js`. A standalone worker still has no `io` (see Chunk 7 gap), so its socket emits are dropped.
- Tests: `events.db.test.js` (16; needs RUN_DB_TESTS=1, Redis block also RUN_REDIS_TESTS=1). Local full run with DB + Redis: 24 suites / 281 tests. Rerunning locally within 15 min fails auth/authz rate-limit tests (keys left in Redis): `redis-cli FLUSHALL` first.
- Socket emits from events re-read the task (`TASK_INCLUDE`, Yjs state omitted), so a late delivery never resurrects a deleted task or overwrites newer state; a deleted task gets no emit. The create emit now lands after the HTTP response; `ProjectDetail` dedupes by id on both paths.

## Previous state (after Chunk 7)
- Chunk 7 merged (PR #36, E1.2): Socket.io Redis adapter, socket limits, Yjs safe across instances, rate limits and OAuth nonces in Redis.
- Chunk 7 deployed 2026-12-15. Prod check: `/api/health/ready` ready, socket handshake over polling and WebSocket from the Vercel origin (`maxPayload` 540672), live collab edits seen in two tabs. A brief "Offline (Changes buffered)" during the deploy restart cleared on reconnect.
- Redis client: `modules/queues` `redisConnection()` (shared) and `subscriberConnection()` (adapter sub, closed by `closeQueues`). One client app-wide.
- `modules/realtime`: `attachRedisAdapter(io)` runs before `server.listen`. No REDIS_URL, or Redis unreachable outside production: warning, single-instance mode. Production attaches even if Redis is briefly down (ioredis reconnects). `isCrossInstance()` gates `serverSideEmit` (the in-memory adapter warns on it).
- Socket limits (`guardSocket`, `socket.use`): `maxHttpBufferSize` 528 KB (Yjs arrives as JSON number arrays), Yjs update max 128 KB, token bucket per socket (burst 200, 40 events/s) (disconnect on abuse; normal typing stays under it), a validator per client event (unknown events dropped, bad payload answers `error` `{ event, message: 'Invalid payload' }`).
- Emit audit: `emitToUser/Project/Task`, `disconnectUserSockets` and `socket.to()` all go through adapter rooms. Per-socket state lives in `socket.data`. Presence is built from `fetchSockets()` across instances. Module maps left: Yjs `docs`/`loading` (per-instance doc cache, kept consistent below). Gap: `export_ready` (export processor) and `due_date_approaching` emit through `lib/socket`, so they only reach clients when they run in the API process (`RUN_WORKER_INLINE=true`, as on Render). Standalone `node src/worker.js` has no `io` and drops them; add `@socket.io/redis-emitter` there before splitting the worker out. An adapter publish that fails during a Redis outage is logged by the `unhandledRejection` handler; the API keeps serving.
- Yjs (`lib/yjs.js`): `Task.descriptionState` (Bytes, full Yjs state) + `Task.descriptionVersion` (Int, compare-and-set). Load: stored state, else seed from `description` and claim version 0; then merge live state from other instances (`yjs:sync`). Updates: clients via adapter rooms, server docs via `serverSideEmit('yjs:update')` (base64: the adapter JSON-encodes server-side emits). Save: re-read row, merge stored state into the doc, write `where version = read`, retry on conflict, so a stale instance never overwrites newer state. A REST description change is adopted on the next doc load (claimed with the same compare-and-set as the seed; the loser reloads).
- Rate limits: `modules/ratelimit` `FallbackStore` (rate-limit-redis, prefix `rl:<name>:`, 250 ms timeout). Redis down: count in memory, logged once per outage (fail open). All limiters in `security.middleware.js` and `auth.routes.js` use it.
- OAuth nonces: `SET oauth:nonce:<n> PX NX` (1 s timeout). Redis error: callback answers 503 (fail closed). Without REDIS_URL (dev/tests) nonces stay in memory.
- Tests: `realtime.test.js` (26; two-instance block needs `RUN_REDIS_TESTS=1`, each instance in `jest.isolateModules`). Local full run with Redis + DB: 23 suites / 265 tests.
- Prod schema: the owner added the two Task columns by SQL in the Neon console (not `prisma db push`): `ALTER TABLE "Task" ADD COLUMN IF NOT EXISTS "descriptionState" BYTEA, ADD COLUMN IF NOT EXISTS "descriptionVersion" INTEGER NOT NULL DEFAULT 0;`
- Known gap: project name/description edits have no live event (`project_updated` is not emitted or handled); other tabs see them after a reload.

## Previous state (after Chunk 6)
- Chunk 6 merged (PR #33): TypeScript setup, Redis + BullMQ, exports on a queue with DB storage.
- Chunk 6 deployed and smoke-tested 2026-12-15 (Node 24, Render Key Value, `RUN_WORKER_INLINE=true`, `ExportFile` table).
- TypeScript: new code goes in `server/src/modules/**/*.ts` (ESM, `src/modules/package.json` has `"type": "module"`). Node 24 runs `.ts` directly (type stripping), so there is no build step and the Start Command stays `node src/index.js`. Only erasable syntax (no `enum`, no parameter properties); `tsconfig.json` enforces it with `erasableSyntaxOnly`. `npm run typecheck` = `tsc --noEmit` (allowJs, checkJs off). Jest compiles `.ts` with `jest.ts-transform.js`. JS requires TS with the extension: `require('./modules/queues/index.ts')`. TS imports CommonJS JS as a default import (`import logger from '../lib/logger.js'`); named imports from CJS fail at runtime.
- `@ts-check` + JSDoc on `lib/token.js`, `lib/oauthState.js`, `lib/crypto.js`, `middleware/auth|role|security.middleware.js`. `src/types/express.d.ts` types `req.user` and `req.projectRole`.
- Node pinned to 24.x (`engines`) and CI uses Node 24. Render must run Node 24.
- Queues: `modules/queues/index.ts` owns Redis connections (lazy; the app boots without `REDIS_URL` locally), `getQueue`, `enqueue` (throws `QueueUnavailableError` after 3s), `createWorker` (per-attempt timeout, default 60s), `pingRedis`, `closeQueues`. Defaults: 3 attempts, exponential backoff from 5s, keep 100 completed / 500 failed. Every connection, queue and worker has an `error` listener so a Redis blip cannot crash the API.
- Workers: `modules/workers.ts` registers all processors. The API starts them when `RUN_WORKER_INLINE=true` (Render free); `node src/worker.js` runs them standalone. Shutdown closes workers/queues after `io.close()` and before `prisma.$disconnect()`.
- `REDIS_URL` is required when `NODE_ENV=production`. `/api/health/ready` pings Redis (1s); `/api/health` has no dependencies.
- Exports: `POST` creates the `ExportJob` row, then enqueues with BullMQ `jobId` = ExportJob id. Redis down: job marked FAILED, 503. Processor in `services/export.service.js` is idempotent (skips COMPLETED; the COMPLETED flip is a conditional `updateMany`, so only one run notifies). FAILED is set only after the last attempt. Over 5 MB throws `UnrecoverableError` (no retry).
- Export output is stored in the `ExportFile` table (bytea, `expiresAt` = 24h, `ownerId`, `projectId`), not on disk. Hourly job scheduler `export-cleanup-hourly` deletes expired rows. Download: 404 unknown file name, 403 not a current project member (owner included; a creator who left loses access), 410 expired or cleaned up.
- `docker-compose.yml` at repo root: Postgres 16 + Redis 7 (`noeviction`). Redis tests run with `RUN_REDIS_TESTS=1` (CI sets it with a Redis service container).

## Previous state (after Chunk 5)
- Branch `chunk-5-observability`: logging, Sentry, readiness probe, graceful shutdown. Draft PR to `main`, not merged. Chunk 4 is merged.
- Logging: `server/src/lib/logger.js` (pino + pino-http). Use `logger.info/warn/error({ err }, 'msg')`; never `console` (ESLint `no-console: error`). Request ID is server-generated, echoed as `X-Request-Id`, and added to every line by an AsyncLocalStorage mixin. `LOG_LEVEL` env overrides; test env is silent. pino-pretty only when `NODE_ENV=development` (it is a devDependency).
- `lib/scrub.js` (server) and `client/src/lib/scrub.js` (client copy, ESM) are the one scrubber for logs and Sentry. Change both together.
- Sentry: server init in `src/instrument.js` (required right after env validation), client in `client/src/lib/sentry.js`. Off when `SENTRY_DSN` / `VITE_SENTRY_DSN` unset. Release = `RENDER_GIT_COMMIT` (server) / `VERCEL_GIT_COMMIT_SHA` via Vite `define` (client). The logger hook is the single server capture point: any `error`/`fatal` log with an `err` is reported. Sentry's own global-handler integrations are off; `index.js` owns them. No source map upload yet.
- Health: `GET /api/health` = liveness, no DB (keep-alive and UptimeRobot, live since 2026-12-14). Sentry client events verified by owner 2026-12-14. `GET /api/health/ready` = DB check, deploy/manual use only: polling it keeps Neon awake and burns compute hours.
- Shutdown: `lib/shutdown.js` on SIGTERM/SIGINT/uncaughtException: stop HTTP, `flushAll()` Yjs docs, `io.close()`, `prisma.$disconnect()`, Sentry flush, exit. 10s hard timeout exits 1. Second signal ignored.
- Render Start Command must be `node src/index.js` (Root Directory `server`), not `npm start`: under npm, SIGTERM never reached node, so the shutdown handler did not run. Verified in prod 2026-12-14: old instances log `Shutting down` (SIGTERM) and `Flushed pending collaborative edits`, no failure lines.
- Client tests: `npm test` in client runs `node --test src/lib/scrub.test.js` (no new dep; CI Node 20 has no `--test` globs, so list new test files explicitly). CI runs it.
- CSP `connect-src` now allows `https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io`.
- Fixed: `SocketContext.jsx` `toast.info` (does not exist) is now `toast(msg, { icon })`.

## Previous state (after Chunk 4)
- Branch `chunk-4-input-headers`: input validation, headers, CSRF, rate limits.
- Server `npm test`: 17 suites / 189 tests with `RUN_DB_TESTS=1` (locally without a DB, 3 DB suites skip).
- `server/src/middleware/security.middleware.js` owns: the origin allow-list (`CLIENT_URL`, plus `http://localhost:5173` outside production), the CSRF Origin/Referer check on every non-GET/HEAD/OPTIONS request, the prototype-key/query-shape/path-segment guard, `no-store` on `/api`, the rate limiters and the generic error handler. Socket.io uses the same list in `allowRequest`.
- `trust proxy` stays 1 (Render). Express query parser is `simple` (no nested objects). JSON body limit 100kb; no urlencoded parser (nothing uses forms).
- Rate limits (per IP; Redis-backed since Chunk 7, in-memory fallback): `/api` 600 / 5 min, search 60 / min, AI 10, export create 10, OAuth start/callback 20 per 15 min, plus the Chunk 3 login/signup limits.
- Validation: express-validator chains in `server/src/validators/` (`common.js` helpers). Reject, never truncate. Signup password max 72 UTF-8 bytes (bcrypt limit); login allows up to 1024 chars so older accounts still log in.
- Emails: `lib/userLookup.js` `normalizeEmail` (trim, NFKC, lowercase) and `findUserByEmail` (exact match, then case-insensitive and the old express-validator `normalizeEmail()` default form; more than one match returns null and logs `Email lookup matched several accounts`). `isEmailTaken` blocks signup/OAuth account creation when any candidate exists. Used by signup, login, OAuth, add-member. No schema change. Names are not lowercased.
- Output escaping: `lib/escape.js` (HTML for emails, Slack mrkdwn, CSV formula prefix). PDF via pdfmake renders plain text.
- Client headers live in `client/vercel.json`. CSP is `Content-Security-Policy-Report-Only` with `connect-src https://*.onrender.com wss://*.onrender.com`; switch to enforcing and pin the exact Render host once the owner confirms it. A local smoke with the same CSP enforced (API host swapped to localhost) had zero violations.

## Previous state (after Chunk 3)
- Branch `chunk-3-auth`: auth and session hardening. Merged (PR #25). Chunk 2 is merged.
- Server `npm test`: 11 suites; locally 81 pass + 6 DB tests skipped; CI runs all with Postgres.
- All JWT signing/verifying goes through `server/src/lib/token.js` (HS256, `iss` task-flow-api, `aud` task-flow-web, `tv` claim, 1-day life). Verify does one DB read for `User.tokenVersion`.
- `User.tokenVersion Int @default(0)` (additive). Logout bumps it (all devices) and disconnects that user's sockets. Any future password change/reset endpoint must bump it too.
- Prod DB needs the column before the new code deploys: preview with `prisma migrate diff --from-url ... --to-schema-datamodel prisma/schema.prisma --script` (expect one `ADD COLUMN`), then `prisma db push` (never `--accept-data-loss`). Old code ignores the column, so rollback is a code redeploy.
- The deploy logs everyone out once (old tokens have no `iss`/`aud`/`tv`).
- Login: dummy bcrypt compare for unknown/OAuth-only accounts, one generic 401 body, cost-12 rehash on login. Per-account limiter: 5 failed logins / 15 min per normalized email (Redis store since Chunk 7; anyone can lock a known email for one window).
- Signup still returns 409 for a taken email (account enumeration). A real fix needs email verification; owner decision.
- `safeEqual` in `lib/oauthState.js` is the constant-time compare helper. Server ESLint bans `Math.random` (error).

## Previous state (after Chunk 2)
- Branch `chunk-2-ci-hygiene`: lint, audit, gitleaks, env example, keep-alive. Merged (PR #23). Chunk 1 is merged.
- Server `npm test`: 8 suites / 60 tests pass. `npm run lint` in server and client: 0 errors (warnings only: server 4, client 22).
- ESLint 9 flat config (`eslint.config.js` in each package). ESLint 10 not used: eslint-plugin-react supports up to 9. Lenient: likely bugs error, style warn.
- CI jobs: Server tests (lint, test, audit blocking), Client build (lint, build, audit non-blocking), Secret scan (gitleaks 8.30.1, full history, checksum-verified binary).
- Server `package.json` `overrides` pin `effect` ^3.22.6 and `deepmerge-ts` ^8.0.2: prisma 6.19.3 (latest 6.x) pins vulnerable versions. Remove when prisma ships a fix or on the prisma 7 upgrade.
- Client audit: 2 high left (react-router-dom 6 to 7, vite 5 to 8). Both majors wait for owner approval; then make the client audit step blocking.
- Pre-commit hook: `.githooks/pre-commit` runs gitleaks on staged changes. Enable per clone: `git config core.hooksPath .githooks`. Fails if gitleaks is not on PATH.
- Health: `GET /api/health` (no auth, no DB). Keep-alive pings it.
- CI server job uses a `postgres:16` service: `prisma generate`, then `prisma db push` (no `prisma/migrations` folder exists), then tests with `RUN_DB_TESTS=1`. Real-DB tests are `*.db.test.js` and skip locally unless `RUN_DB_TESTS=1` and `DATABASE_URL` point to a test DB. CI: 9 suites / 64 tests.
- Switch CI to `prisma migrate deploy` once a baseline migration exists (production must be baselined with `migrate resolve` first).

## Previous state (after Chunk 1)
- Branch `chunk-1-authz`: critical authz/auth fixes. Merged (PR #21).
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
- Owner, 2026-12-14 (perf tooling; not installed in the repo yet):
  - Load tests (Chunk 39): autocannon, run against local or staging only, never production. Replaces k6.
  - Frontend perf (Chunk 38): Lighthouse, record before/after scores for the chunk report.
- OAuth login never links to an existing account by email. A logged-in user links a provider via `/api/auth/{google,github}?link=1` (one provider per user; no UI button yet). Accounts linked before Chunk 1 still log in when both provider id and verified email match.
- Single-use OAuth nonces moved to Redis in Chunk 7.
- COVERAGE.md lives in `docs/` (owner instruction overrides the checklist's "root").
- `architecture.md` moved to `docs/architecture.md` (git mv, separate commit), then updated.
- `CLAUDE.md` and `*.local.md` are local only (gitignored); all other docs are committed.
- Nothing is marked DONE without a test. After Chunk 0 only P1–P4 were DONE (verified by the ID-check script); Chunk 1 adds A1 A2 B5 B13 C4 C19 K6 O17.
- Security fixes and CI come before infra (Chunks 1–5), then BLUEPRINT order.
- Lint is added in Chunk 2, not Chunk 0 (it changes package.json).

## Pending follow-ups
- Before the Chunk 15 UI: retry resumes from the failed step and does not rerun steps that succeeded.
- Chunk 38: indexes on existing hot FK columns via `CREATE INDEX CONCURRENTLY` (by hand on prod, then a migration marked applied). See the E1.3 open question.
- Custom domain / cross-site cookie: client (Vercel) and API (Render) are on different sites; decide the custom domain and the cookie setup.
- Server Sentry: confirm a server event arrives on the first real 500 in production.

## Open questions (owner)
- E1.3 gap: which chunk adds indexes on existing hot FK columns (`Task.projectId`, `Task.assigneeId`, `Comment.taskId`, `Notification.userId`, `Activity.projectId`)? Needs `CREATE INDEX CONCURRENTLY` by hand on prod, then a migration marked applied.
- D1/D2/D3/D10: legal name, address, contact email, registration number. Any countries besides India?

## Open risks
- Cross-site auth cookie (deferred by owner, 2026-12-15). The client is on `vercel.app` and the API on `onrender.com`, so the auth cookie must be `SameSite=None`. Browsers that block third-party cookies drop it: Incognito, Safari, Firefox strict mode. Login then fails or the session does not persist. Fix: a custom domain with `app.` and `api.` on the same registrable domain, then set the cookie to `SameSite=Lax`. The same move also removes the Chrome Safe Browsing warning on `onrender.com`.

## Gotchas
- Local DB tests reuse one Redis: rate-limit counters from earlier runs make later runs fail with 429 (health, CSRF, OAuth, login tests). Run `redis-cli FLUSHALL` on the local Docker Redis between suite runs. CI gets a fresh Redis each job.
- Tests get env from `server/jest.setup.js`; modules that validate env at load need it.
- Export files are served only through `GET /api/exports/download/:fileName`, from the `ExportFile` table; nothing is written to disk.
- Keep-alive pings `/api/health` on Render every 14 minutes; the health route does not check the DB.
- Local npm on this machine uses allow-scripts; `npm ci` warns that install scripts were skipped. Run `npx prisma generate` in `server/` if the client is stale.
- `server/.env.example` on `main` before Chunk 2 held a tool placeholder string, not variable names. Chunk 2 rewrote it.
