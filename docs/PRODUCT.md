# Product

**Task Flow**: a team task manager evolving into a workflow-automation platform for small software teams. Tagline from BLUEPRINT: "From managing work to automating work."

## Today (verified in Chunk 0 audit)
- Email/password, Google and GitHub login (JWT in httpOnly cookie).
- Projects with ADMIN/MEMBER roles, tasks (status, priority, due date, assignee, tags), comments, activity log.
- Real-time notifications, presence, and collaborative task descriptions (Socket.io + Yjs).
- Slack and Google Calendar integrations per project.
- CSV/PDF exports, saved views, filters, global search, dashboard, analytics.
- Gemini: analytics insights and meeting-notes action-item extraction.
- Subscription page is static UI only (no billing).

## Target (BLUEPRINT)
- Workflows: trigger → conditions → actions, built in a visual builder (React Flow).
- Reliable backend execution (BullMQ workers, retries, idempotency, history).
- Integrations: Slack, Google Calendar, GitHub, webhooks, HTTP first.
- Human approval steps. AI-generated workflow drafts that never auto-activate.

## Users
- Small software/startup teams, freelancers, PMs, technical founders.

## Not building initially
- Mobile apps, custom LLM, multi-agent systems, dozens of integrations, arbitrary code execution, complex billing, microservices.
