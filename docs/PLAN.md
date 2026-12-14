# Plan

Build order: **security basics + CI → infra → events → engine → builder → integrations → AI → hardening**, with checklist work interleaved. Detail per chunk: `docs/phases.md`.

| Stage | Chunks | Outcome |
|---|---|---|
| Audit | 0 | Docs, COVERAGE, migration map |
| Critical security + CI | 1–5 | Authz holes closed, lint/audit/secret scan in CI, auth hardening, headers/limits, logs/health |
| Infra | 6–7 | Redis, BullMQ worker, exports queued, Socket.io Redis adapter |
| Events | 8 | Transactional outbox + dispatcher |
| Engine | 9–12 | Workflow models, validation, registry, execution, APIs |
| Builder | 13–15 | Client foundation, React Flow builder, executions UI |
| Integrations | 16–20 | Slack, Calendar, GitHub, webhooks/HTTP, schedules/approvals |
| AI | 21–22 | Gemini wrapper, safe existing features, workflow generator |
| Account + legal | 23–26 | Verification/reset/deletion, password screen, MFA, legal + analytics |
| UX | 27–37 | Loaders, UI states, SaaS patterns, motion, a11y, design laws |
| Hardening | 38–42 | Performance/SEO, quotas/monitoring/load, backups/DR/staging, final verification |
| Billing (optional) | 43 | Only if plans are sold |

MVP gate (BLUEPRINT 19): Connect Slack → create workflow → Task Created trigger → condition → Slack action → publish → create task → see run → inspect/recover failure. Reached at the end of Chunk 16.
