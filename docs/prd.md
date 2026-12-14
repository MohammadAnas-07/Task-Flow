# PRD

## Goal
Let a small dev team define an automation once and trust it to run correctly, repeatedly and safely, on top of the existing Task Flow projects and tasks.

## Must keep
- All current features (see PRODUCT.md). No rewrites, no rename.

## MVP requirements (BLUEPRINT 19)
1. Auth and existing project/task management.
2. Workflow CRUD with draft → publish (immutable version) → activate/deactivate.
3. Visual builder (React Flow).
4. Triggers: task created, task updated, webhook received.
5. Condition: if/else. Actions: create/update task, Slack message. Flow: delay.
6. Background execution (BullMQ) with retry and timeout.
7. Execution history: run + step status, errors, durations, retry/cancel.
8. Basic integration connection management (connect, test, disconnect).

## Non-functional
- Every endpoint is authenticated and authorized per tenant (tenant model: see the open decision).
- No eval/new Function; nodes run only through the registry.
- Credentials encrypted (AES-256-GCM) and never returned or logged.
- Outbox guarantees no lost trigger events; duplicate events cause no uncontrolled duplicate side effects.
- Limits: max nodes, loop iterations, run duration, concurrent runs, webhook size.

## After MVP
- GitHub, Calendar connectors, schedules, approvals, HTTP node (SSRF-guarded).
- AI: workflow generator (validated with Zod, user review before publish), AI nodes, explain/debug.

## Success
- The MVP journey in PLAN.md passes as an automated e2e test, plus manual failure recovery.
