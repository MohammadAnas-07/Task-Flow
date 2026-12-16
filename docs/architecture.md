# Task Flow Architecture

This document provides a high-level overview of the architectural design, technologies, data flow, and integration pipelines of the Task Flow application.

## 1. High-Level System Architecture

Task Flow follows a modern, decoupled client-server architecture:

- **Frontend (Client):** A React-based Single Page Application (SPA) responsible for the user interface, routing, real-time collaboration UI, custom views, and state management.
- **Backend (Server):** A Node.js and Express RESTful API integrated with Socket.io and Yjs CRDT for real-time WebSocket communication, live collaboration, presence tracking, third-party integrations (Slack, Google Calendar), and background PDF/CSV generation.
- **Database Layer:** A PostgreSQL relational database managed via the Prisma ORM, utilizing AES-256-GCM token encryption for third-party OAuth credentials stored at rest.
- **External Services:** 
  - **OAuth Providers:** Google and GitHub for user login; Slack and Google Calendar for project integrations.
  - **AI Services:** Google Gemini API for generating productivity insights and meeting summaries.

---

## 2. Technology Stack

### Client (Frontend)
- **Framework:** React 18, Vite (for rapid bundling and HMR)
- **Routing:** React Router v6
- **Real-Time / Collab:** Socket.io-client, Yjs (CRDT for collaborative editing and live presence awareness)
- **Styling:** Tailwind CSS v3, Framer Motion (for micro-animations)
- **State/Fetching:** Axios plus TanStack Query for server state; React Context for global state; component state for the rest (see "Client state split" below).
- **Bundling:** each route is its own chunk (`React.lazy`); `TaskModal` (Yjs), export/integration/profile modals, Analytics (recharts) and Sentry load on demand. No production source maps.
- **Deployment:** Vercel

### Server (Backend)
- **Framework:** Node.js, Express.js
- **Real-Time:** Socket.io server integrated with HTTP server instance, Yjs CRDT document synchronization
- **Integrations & Reporting:** `googleapis` (Google Calendar API), Slack Webhooks & OAuth, `pdfmake` (PDF engine), `json2csv` (CSV engine)
- **Security & Encryption:** Node.js `crypto` (AES-256-GCM encryption for stored integration tokens), JWT (JSON Web Tokens) stored securely in `httpOnly` cookies, bcryptjs (for password hashing)
- **Validation:** express-validator
- **AI Integration:** `@google/genai` (Gemini API)
- **Deployment:** Render (Web Service)

### Database Layer
- **Database:** PostgreSQL (Hosted on Neon.tech)
- **ORM:** Prisma Client (for type-safe database queries and schema migrations)

---

### Client state split
- **Server state: TanStack Query** (`client/src/lib/queryClient.js`). Keys come from `client/src/lib/queryKeys.js` (`['projects']`, `['projects', id]`, `['projects', id, 'tasks', params]`, `['notifications']`); query functions live in `client/src/api/queries.js`. Migrated so far: projects list, project detail and its tasks, notifications. Other screens still fetch with Axios inside the component and move over gradually.
- **Socket events update the cache.** `task_created/updated/deleted` apply pure helpers from `client/src/lib/listCache.js` to every cached task list of the project with `setQueriesData`; notification events prepend to `['notifications']`. Mutations update the cache the same way or invalidate the key.
- **Global state: React Context only** (`AuthContext` user, `SocketContext` socket). The cache is cleared on login, signup and logout. Zustand arrives only with the workflow editor (Chunk 14).
- **Local state:** UI-only state (modals, filters, form fields) stays in the component that uses it.

## 3. Data Flow & Communication

### API & WebSockets Communication
The React client communicates with the Express backend through a RESTful JSON API for CRUD operations and a Socket.io WebSocket connection for real-time notifications, export completion alerts, and collaborative editing. All REST requests and WebSocket handshakes include the `httpOnly` JWT cookie automatically (`withCredentials: true`).

### Real-Time WebSocket & Collaboration Pipeline
1. **Socket Connection & Handshake:** On login, the client establishes a Socket.io connection. The backend validates the JWT cookie during the handshake and registers the socket in the user's room (`user:<userId>`).
2. **Room Subscriptions:** Sockets join project rooms (`project:<projectId>`) and task rooms (`task:<taskId>`).
3. **Event Broadcasting:** Actions such as task creation, updates, assignments, and comment additions trigger server-side broadcasts to relevant room subscribers.
4. **Collaborative CRDT Editing:** Live task description editing uses Yjs CRDT operational updates. Edits and awareness states (presence, cursors) are synchronized in real-time between clients.
5. **Debounced DB Flushes:** Yjs document changes are buffered in server memory and flushed to PostgreSQL on a 1.5s debounce timer.
6. **Offline Sync:** Edits made while disconnected are automatically merged using Yjs CRDT rules upon socket reconnection.

### Third-Party Integrations & Background Reporting
1. **Slack Notifications:** Task creation or status changes trigger Slack Block Kit notifications dispatched to configured workspace channels via encrypted webhooks/access tokens.
2. **Google Calendar Due Date Sync:** Task due dates automatically push to the user's Google Calendar. Updates or deletions in Task Flow dynamically edit or delete the corresponding Google Calendar event (`googleCalendarEventId`).
3. **Background PDF/CSV Export Worker:** Export requests run `processExportJob` via `setImmediate` in the API process (not a separate worker or thread; jobs are lost on restart; moving to BullMQ in Chunk 6). Generated files are written to `server/public/exports/` and emit an `export_ready` WebSocket event with direct download links.

---

## 4. Security & Encryption Architecture

- **Token Encryption at Rest:** Integration tokens (Slack bot tokens, Google Calendar access/refresh tokens) are encrypted with **AES-256-GCM** using `ENCRYPTION_SECRET` before being written to PostgreSQL. Ciphertext format: `iv:authTag:encryptedHex`.
- **Stateless Auth:** User sessions are managed via JWTs. Socket connections verify the same JWT on handshake.
- **XSS & CSRF Protection:** JWTs are stored in `httpOnly` cookies, preventing exposure to client-side scripts. CSRF tokens/Origin checks, helmet and CSP are planned in Chunk 4.
- **CORS:** An origin allow-list (`http://localhost:5173` + `CLIENT_URL`, with credentials) protects REST API and Socket.io endpoints.
- **Known gaps:** tracked in `docs/COVERAGE.md`; security fixes are scheduled in Chunks 1–5.

---

## 5. Infrastructure Diagram

```mermaid
flowchart TD
    subgraph Frontend [Vercel]
        React[React SPA]
        SocketClient[Socket.io Client & Yjs]
    end

    subgraph Backend [Render]
        API[Express REST API]
        SocketServer[Socket.io Server & Yjs Sync]
        ExportWorker[Background Export Worker]
        Prisma[Prisma Client + AES-256 Crypto]
    end

    subgraph Storage [Neon.tech]
        DB[(PostgreSQL)]
    end

    subgraph External Integrations
        OAuth[Google / GitHub OAuth]
        Slack[Slack OAuth & Webhooks]
        GCal[Google Calendar API]
        Gemini[Google Gemini AI]
    end

    React <-->|HTTPS / REST| API
    SocketClient <-->|WebSockets / Real-time| SocketServer
    API <-->|Prisma Engine| DB
    SocketServer -->|Debounced Flushes| DB
    ExportWorker <-->|Write Exports & Update Status| DB
    API <-->|OAuth Tokens| OAuth
    API -->|Post Event Block Kit| Slack
    API <-->|Sync Due Dates| GCal
    API <-->|HTTPS| Gemini
```

---

## 6. API Design & WebSocket Events

### WebSocket Events (Socket.io)
- `task_created`: Emitted when a new task is created.
- `task_updated`: Emitted on task updates.
- `task_assigned`: Targeted notification to assigned user.
- `comment_added`: Emitted when a new comment is posted on a task.
- `due_date_approaching`: Automated alert for upcoming deadlines.
- `export_ready`: Direct download alert when background CSV/PDF generation finishes.
- `sync_yjs_doc` / `awareness_update`: CRDT sync and live user presence.

### REST Endpoints
- **Integrations**:
  - `GET /api/integrations/slack/authorize`
  - `GET /api/integrations/google-calendar/authorize`
  - `GET /api/integrations/projects/:projectId`
  - `PUT /api/integrations/:id/events`
  - `DELETE /api/integrations/:id`
- **Exports**:
  - `POST /api/exports/projects/:projectId`
  - `GET /api/exports/download/:fileName`

---

## 7. Testing Strategy

- **Backend Integration & Socket Tests:** Jest, Supertest, `socket.io-client` testing Socket.io auth, room routing, event emissions, and Yjs persistence.
- **Integration & Security Tests:** Tests verifying AES-256-GCM token encryption/decryption, tampered ciphertext rejection, and CSV dataset formatting.
- **Not covered yet:** no client tests, no lint, no type-check. CI: `.github/workflows/ci.yml` (server tests + client build).

---

## 8. Planned Evolution

Task Flow is evolving into a workflow-automation platform (`docs/BLUEPRINT.md`) without rewriting existing features.
- New backend code goes in `server/src/modules/` (queues, events, workflows, execution, triggers, actions, integrations, webhooks, approvals, ai).
- Redis + BullMQ worker process; transactional outbox for task/project events; Socket.io Redis adapter.
- The current-to-target file mapping is in `docs/COVERAGE.md` (Migration map). The chunk order is in `docs/phases.md`.
