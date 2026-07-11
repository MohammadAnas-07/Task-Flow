# Task Flow Architecture

This document provides a high-level overview of the architectural design, technologies, and data flow of the Task Flow application.

## 1. High-Level System Architecture

Task Flow follows a modern, decoupled client-server architecture:

- **Frontend (Client):** A React-based Single Page Application (SPA) responsible for the user interface, routing, and state management.
- **Backend (Server):** A Node.js and Express RESTful API that handles business logic, authentication, and external service integrations.
- **Database:** A PostgreSQL relational database managed via the Prisma ORM.
- **External Services:** 
  - **OAuth Providers:** Google and GitHub for secure user authentication.
  - **AI Services:** Google Gemini API for generating productivity insights and meeting summaries.

---

## 2. Technology Stack

### Client (Frontend)
- **Framework:** React 18, Vite (for rapid bundling and HMR)
- **Routing:** React Router v6
- **Styling:** Tailwind CSS v3, Framer Motion (for micro-animations)
- **State/Fetching:** React Context API, Axios
- **Deployment:** Vercel

### Server (Backend)
- **Framework:** Node.js, Express.js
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
The React client communicates with the Express backend entirely through a RESTful JSON API. All requests requiring authentication include the `httpOnly` JWT cookie automatically via Axios interceptors (`withCredentials: true`).

### Authentication Flow (OAuth)
1. User clicks "Continue with Google/GitHub" on the frontend.
2. The browser is redirected to the backend route (`/api/auth/google` or `/github`).
3. The backend generates the OAuth URL and redirects the user to the provider's consent screen.
4. Upon consent, the provider redirects back to the backend's callback route with an authorization code.
5. The backend exchanges the code for an access token, fetches the user's profile, creates or updates the user record in PostgreSQL, and generates a JWT.
6. The backend sets the JWT as an `httpOnly` cookie and redirects the user back to the frontend dashboard.

### Contextual AI Pipeline
To provide AI-powered analytics without a complex Vector DB/RAG setup, Task Flow uses a direct contextual injection method:
1. The frontend requests insights (e.g., `/api/analytics/insights`).
2. The backend queries PostgreSQL via Prisma to fetch relevant raw data (user tasks, project completion rates, workloads).
3. The backend formats this raw data into a structured context block.
4. The backend constructs a prompt combining the context block and the system instructions, then sends it to the **Google Gemini API**.
5. Gemini returns a structured JSON response containing the insights, which the backend forwards to the frontend for rendering.

---

## 4. Security Considerations

- **Stateless Auth:** Sessions are managed via JWTs. No session state is stored in server memory.
- **XSS Protection:** JWTs are stored in `httpOnly` cookies, making them inaccessible to client-side JavaScript.
- **CORS:** Strict Cross-Origin Resource Sharing (CORS) policies ensure the backend only accepts requests from the specific Vercel frontend domain.
- **Environment Variables:** All secrets (Database URLs, API Keys, OAuth Secrets, JWT Secrets) are injected via secure environment variables at runtime and are never committed to version control.

---

## 5. Infrastructure Diagram

```mermaid
flowchart TD
    subgraph Frontend [Vercel]
        React[React SPA]
    end

    subgraph Backend [Render]
        API[Express REST API]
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
    API <-->|Prisma Engine| DB
    API <-->|HTTPS| OAuth
    API <-->|HTTPS| Gemini
```
## 6. Deployment Pipeline

Task Flow follows a Git-based deployment workflow.

1. Developers create a feature branch.
2. Changes are committed and pushed to GitHub.
3. Pull Requests are reviewed before merging.
4. The `main` branch automatically triggers deployment.

Deployment Targets:

- Frontend → Vercel
- Backend → Render
- Database → Neon PostgreSQL

Environment variables are securely managed on each deployment platform.

## 7. Project Structure

task-flow/
│
├── client/
│   ├── src/
│   ├── components/
│   ├── pages/
│   ├── hooks/
│   └── context/
│
├── server/
│   ├── controllers/
│   ├── middleware/
│   ├── routes/
│   ├── prisma/
│   ├── services/
│   └── utils/
│
└── docs/

## 8. API Design

The backend follows REST principles.

Authentication

POST /api/auth/login

POST /api/auth/register

GET /api/auth/me

Projects

GET /api/projects

POST /api/projects

PATCH /api/projects/:id

DELETE /api/projects/:id

Tasks

GET /api/tasks

POST /api/tasks

PATCH /api/tasks/:id

DELETE /api/tasks/:id

Analytics

GET /api/analytics

GET /api/analytics/insights

## 9. Error Handling Strategy

The API uses centralized error handling middleware.

- Validation Errors → 400
- Authentication Errors → 401
- Authorization Errors → 403
- Resource Not Found → 404
- Internal Server Errors → 500

All responses follow a consistent JSON format.

## 10. Performance Optimizations

- Lazy loading for routes
- React memoization where appropriate
- Prisma optimized database queries
- Pagination for large datasets
- Indexed database columns
- Axios request reuse

## 11. Future Roadmap

Planned enhancements include:

- Real-time collaboration using WebSockets
- Offline support using Service Workers
- Email notifications
- Calendar integrations
- Role-based access control
- File attachments
- Docker containerization
- GitHub Actions CI/CD

## 12. Monitoring & Logging

Production deployments can be extended with:

- Sentry for error tracking
- Render deployment logs
- Vercel Analytics
- Database query monitoring

## 13. Testing

Frontend

- React Testing Library
- Vitest

Backend

- Jest
- Supertest

Database

- Prisma Test Database

## 14. Configuration

Sensitive configuration is managed through environment variables.

Examples:

DATABASE_URL

JWT_SECRET

GOOGLE_CLIENT_ID

GOOGLE_CLIENT_SECRET

GITHUB_CLIENT_ID

GITHUB_CLIENT_SECRET

GEMINI_API_KEY

## 15. Design Decisions

Why React?

- Fast SPA experience
- Rich ecosystem
- Component-based architecture

Why Prisma?

- Type-safe queries
- Migration support
- Excellent developer experience

Why PostgreSQL?

- ACID compliance
- Relational integrity
- Advanced querying capabilities

Why Render?

- Simple backend deployment
- Automatic HTTPS
- GitHub integration

Why Vercel?

- Optimized React deployments
- Global CDN
- Preview deployments