# Flow

## Current request flow
- Client (Axios, `withCredentials`) → Express `/api/*` → `auth.middleware` (JWT cookie) → `role.middleware` / controller membership check → Prisma → Postgres.
- Axios interceptor redirects to `/login` on 401. `ProtectedRoute` guards pages.

## Current task-change side effects (`server/src/controllers/task.controller.js`)
- After the DB write and outside any transaction, mostly fire-and-forget:
  - `logActivity`, `notifyUser` (`services/notification.service.js`)
  - socket `emitToUser` / `emitToProject` (`lib/socket.js`)
  - `sendSlackEventNotification` (`services/slack.service.js`)
  - `syncTaskToGoogleCalendar` / `removeGoogleCalendarTaskEvent` (`services/googleCalendar.service.js`)
- Risk: a crash after the commit loses these side effects. This is the problem the outbox fixes.

## Realtime
- Socket.io handshake checks the JWT (`auth.token` or cookie). `join_project` / `join_task` check membership.
- Yjs: `task:collab_join` / `task:collab_update` keep an in-memory Y.Doc per task with a 1.5 s debounced save to `task.description`.

## Exports
- `POST /api/exports/projects/:projectId` → `ExportJob` row → `setImmediate` builds CSV/PDF on disk → socket `export_ready` → `GET /api/exports/download/:fileName`.

## Background
- `setInterval` every 10 min in `server/src/index.js` runs `deadlineCheck.service.js`.

## Target flow (BLUEPRINT 5, 7)
- Task/project write + `event_outbox` row in one `$transaction`.
- Dispatcher (BullMQ) → trigger registry → match active workflow versions → create run.
- Worker runs nodes via the node registry (no eval). Each step is persisted with retry/timeout/idempotency.
- Socket updates for run progress. Existing Slack/Calendar/notification effects become outbox consumers, with behaviour unchanged.
