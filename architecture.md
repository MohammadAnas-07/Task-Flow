# Task Flow Architecture

This document provides a high-level overview of the architectural design, technologies, and data flow of the Task Flow application.

## 1. High-Level System Architecture

Task Flow follows a modern, decoupled client-server architecture:

- **Frontend (Client):** A React-based Single Page Application (SPA) responsible for the user interface, routing, real-time collaboration UI, and state management.
- **Backend (Server):** A Node.js and Express RESTful API integrated with Socket.io and Yjs CRDT for real-time WebSocket communication, live collaboration, presence tracking, and background tasks.
- **Database:** A PostgreSQL relational database managed via the Prisma ORM.
- **External Services:** 
  - **OAuth Providers:** Google and GitHub for secure user authentication.
  - **AI Services:** Google Gemini API for generating productivity insights and meeting summaries.

---

## 2. Technology Stack

### Client (Frontend)
- **Framework:** React 18, Vite (for rapid bundling and HMR)
- **Routing:** React Router v6
- **Real-Time / Collab:** Socket.io-client, Yjs (CRDT for collaborative editing and live presence awareness)
- **Styling:** Tailwind CSS v3, Framer Motion (for micro-animations)
- **State/Fetching:** React Context API (`AuthContext`, `SocketContext`), Axios
- **Deployment:** Vercel

### Server (Backend)
- **Framework:** Node.js, Express.js
- **Real-Time:** Socket.io server integrated with HTTP server instance, Yjs CRDT document synchronization
- **Authentication:** JWT (JSON Web Tokens) stored securely in `httpOnly` cookies, bcryptjs (for password hashing)
- **Validation:** express-validator
- **AI Integration:** `@google/genai` (Gemini API)
- **Deployment:** Render (Web Service)

### Database Layer
- **Database:** PostgreSQL (Hosted on Neon.tech)
- **ORM:** Prisma Client (for type-safe database queries and schema migrations)

---

## 3. Data Flow & Communication

### API Communication
The React client communicates with the Express backend through a RESTful JSON API for CRUD operations and a Socket.io WebSocket connection for real-time notifications and collaborative editing. All REST requests and WebSocket handshakes include the `httpOnly` JWT cookie automatically (`withCredentials: true`).

### Real-Time WebSocket & Collaboration Pipeline
1. **Socket Connection & Handshake:** On login, the client establishes a Socket.io connection. The backend validates the JWT cookie during the handshake and registers the socket in the user's room (`user:<userId>`).
2. **Room Subscriptions:** As users navigate to projects or tasks, sockets join project rooms (`project:<projectId>`) and task rooms (`task:<taskId>`).
3. **Event Broadcasting:** Actions such as task creation, updates, assignments, and comment additions trigger server-side broadcasts to relevant room subscribers.
4. **Collaborative CRDT Editing:** Live task description editing uses Yjs CRDT operational updates. Edits and awareness states (presence, cursors) are synchronized in real-time between clients.
5. **Debounced DB Flushes:** Yjs document changes are buffered in server memory and flushed to PostgreSQL on a debounce timer (1.5s), avoiding database thrashing per keystroke.
6. **Offline Sync:** Edits made while disconnected are automatically merged using Yjs CRDT rules upon socket reconnection.

### Authentication Flow (OAuth)
1. User clicks "Continue with Google/GitHub" on the frontend.
2. The browser is redirected to the backend route (`/api/auth/google` or `/github`).
3. The backend generates the OAuth URL and redirects the user to the provider's consent screen.
4. Upon consent, the provider redirects back to the backend's callback route with an authorization code.
5. The backend exchanges the code for an access token, fetches the user's profile, creates or updates the user record in PostgreSQL, and generates a JWT.
6. The backend sets the JWT as an `httpOnly` cookie and redirects the user back to the frontend dashboard.

---

## 4. Security Considerations

- **Stateless Auth:** Sessions are managed via JWTs. Socket connections verify the same JWT on handshake.
- **XSS Protection:** JWTs are stored in `httpOnly` cookies, making them inaccessible to client-side JavaScript.
- **CORS:** Strict Cross-Origin Resource Sharing (CORS) policies ensure both REST API and Socket.io endpoints only accept requests from allowed client origins.
- **Environment Variables:** All secrets (Database URLs, API Keys, OAuth Secrets, JWT Secrets) are injected via secure environment variables at runtime.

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
        Prisma[Prisma Client]
    end

    subgraph Storage [Neon.tech]
        DB[(PostgreSQL)]
    end

    subgraph External APIs
        OAuth[Google / GitHub OAuth]
        Gemini[Google Gemini 2.5]
    end

    React <-->|HTTPS / REST| API
    SocketClient <-->|WebSockets / Real-time| SocketServer
    API <-->|Prisma Engine| DB
    SocketServer -->|Debounced Flushes| DB
    API <-->|HTTPS| OAuth
    API <-->|HTTPS| Gemini
```

---

## 6. Project Structure

task-flow/
│
├── client/
│   ├── src/
│   │   ├── api/
│   │   ├── components/
│   │   ├── context/ (AuthContext, SocketContext)
│   │   ├── hooks/
│   │   ├── pages/
│   │   └── utils/
│
├── server/
│   ├── src/
│   │   ├── controllers/
│   │   ├── lib/ (prisma, socket, yjs)
│   │   ├── middleware/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── validators/
│   │   └── __tests__/
│   └── prisma/
│       └── schema.prisma
│
└── docs/

---

## 7. API Design & WebSocket Events

### WebSocket Events (Socket.io)
- `task_created`: Emitted when a new task is created.
- `task_updated`: Emitted on task updates.
- `task_assigned`: Targeted notification to assigned user.
- `comment_added`: Emitted when a new comment is posted on a task.
- `due_date_approaching`: Automated alert for upcoming deadlines.
- `sync_yjs_doc` / `awareness_update`: CRDT sync and live user presence.

### REST Endpoints
- **Saved Views**:
  - `GET /api/projects/:projectId/saved-views`
  - `POST /api/projects/:projectId/saved-views`
  - `DELETE /api/projects/:projectId/saved-views/:id`
- **Task Comments**:
  - `GET /api/projects/:projectId/tasks/:taskId/comments`
  - `POST /api/projects/:projectId/tasks/:taskId/comments`

---

## 8. Testing

- **Backend Integration & Socket Tests:** Jest, Supertest, socket.io-client testing Socket.io auth, room routing, event emissions, and database persistence.
- **Frontend Components:** React Testing Library, Vitest.