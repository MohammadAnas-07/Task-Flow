# Task Flow

A full-stack team collaboration and task management app.

## Live Demo

https://task-flow-omega-cyan.vercel.app/

---

## Features

- **Authentication** - email/password plus Google and GitHub login, JWT stored in httpOnly cookies.
- **Landing page** - marketing page for the product.
- **UI** - clean layout inspired by Raycast and Linear.
- **Animations** - transitions and hover effects built with Framer Motion.
- **User profiles and subscriptions** - account settings modal, plus Starter, Pro, and Enterprise plans.
- **Projects and tasks** - create, update, delete, assign, prioritize, set due dates.
- **Member management** - admins add or remove team members by email, assign ADMIN or MEMBER roles.
- **Role-based access** - admins manage everything, members update the status of tasks assigned to them.
- **Productivity analytics** - dashboard powered by Google Gemini that reads team workload, completion rates, and project health.
- **AI meeting assistant** - Gemini generates meeting summaries and pulls out action items.
- **Responsive layout** - collapsible sidebar, works on mobile.
- **Toast notifications** - feedback on actions as they happen.

---

## Screenshots

### Dashboard
<img src="./screenshots/dashboard.png" width="100%">

### AI Meeting Assistant
<img src="./screenshots/ai_meeting.png" width="100%">

### Analytics
<img src="./screenshots/analytics.png" width="100%">

### Create Project
<img src="./screenshots/create_project.png" width="100%" />

### Pricing Plans
<img src="./screenshots/pricing.png" width="100%" />

---

## Architecture

- **Frontend**: React SPA built with Vite. State lives in Context/Hooks, routing is React Router, styling is Tailwind.
- **Backend**: Node/Express REST API. Handles business logic, auth (JWT + OAuth), and the AI integrations.
- **Database**: PostgreSQL, accessed through Prisma ORM for type-safe queries and migrations.
- **External services**: Google and GitHub for OAuth, Google Gemini for the AI features.

```mermaid
flowchart TD
    subgraph Client
        React[React SPA]
    end

    subgraph Server
        API[Express API]
    end

    subgraph Database
        DB[(PostgreSQL)]
    end

    subgraph External
        OAuth[OAuth Providers]
        Gemini[Gemini API]
    end

    React <-->|REST / JSON| API
    API <-->|Prisma ORM| DB
    API <-->|Auth Tokens| OAuth
    API <-->|Prompts & Data| Gemini
```

---

## AI pipeline

This isn't vector-database RAG. It's a simpler, contextual retrieval flow:

1. **Retrieve context**: when a user asks for AI insights (like productivity analytics), the backend pulls the relevant data straight from PostgreSQL through Prisma - projects, tasks, member workloads, completion rates.
2. **Build the prompt**: that data gets injected into a prompt along with the user's request or meeting notes.
3. **Generate**: the prompt goes to Gemini (`gemini-2.5-flash`), which returns insights, health scores, or extracted tasks.
4. **Parse and render**: Gemini replies in a fixed JSON structure, the Express controller parses it, and the React client renders it on the dashboard or meeting summary view.

```mermaid
flowchart TD
    User[User] -->|Action / Input| Client[Client Interface]
    Client -->|API Request| API[Backend API]
    
    subgraph RAG Pipeline
        API -->|Context Query| DB[(PostgreSQL)]
        DB -->|Context Data| API
        API -->|Prompt + Context| Gemini[Google Gemini API]
    end
    
    Gemini -->|JSON Response| API
    API -->|Formatted Data| Client
    Client -->|Rendered UI| User
```

---

## Benchmarks

**Lighthouse (desktop):**
- Performance: 98/100
- Accessibility: 100/100
- Best Practices: 100/100
- SEO: 100/100

**API latency (average):**
- JWT generation: ~45ms
- Prisma → PostgreSQL queries: ~15-30ms
- Gemini API calls: ~1.2s-2.5s
- Client-side route transitions: under 10ms (React Router, no server round trip)

---

## Roadmap

### Phase 1: core and real-time (current)
- [ ] WebSockets (Socket.io) for real-time notifications
- [ ] Real-time collaborative editing on task descriptions and comments
- [ ] Better filtering, sorting, and custom views on the Kanban board

### Phase 2: integrations and reporting
- [ ] Slack/Discord integration for project updates
- [ ] Export projects and analytics to PDF/CSV
- [ ] Calendar sync (Google Calendar, Outlook) for due dates

### Phase 3: advanced AI and mobile
- [ ] AI forecasting for project completion timelines
- [ ] Automatic task assignment based on team workload
- [ ] Native mobile apps (React Native) for iOS and Android

---

## Local setup

### Prerequisites
- Node.js 18+
- PostgreSQL (local or hosted, e.g. Railway or Neon)

### 1. Clone the repo

```bash
git clone <your-repo-url>
cd team-task-manager
```

### 2. Install server dependencies

```bash
cd server
npm install
```

### 3. Configure the server environment

```bash
cp .env.example .env
```

Fill in `.env`:
```
DATABASE_URL=postgresql://user:password@localhost:5432/task-flow
JWT_SECRET=your-random-64-char-secret
CLIENT_URL=http://localhost:5173
SERVER_URL=http://localhost:5000
NODE_ENV=development
PORT=5000

# OAuth Credentials
GOOGLE_CLIENT_ID=your_google_id
GOOGLE_CLIENT_SECRET=your_google_secret
GITHUB_CLIENT_ID=your_github_id
GITHUB_CLIENT_SECRET=your_github_secret

# AI Features
GEMINI_API_KEY=your_gemini_api_key
```

### 4. Set up the database

```bash
npx prisma db push
```

### 5. Install client dependencies

```bash
cd ../client
npm install
```

### 6. Start both servers

Terminal 1 (server):
```bash
cd server
npm run dev
```

Terminal 2 (client):
```bash
cd client
npm run dev
```

Visit **http://localhost:5173**

---

## Tech stack

**Frontend:**
- React 18 + Vite
- React Router v6 (`createBrowserRouter`)
- Tailwind CSS v3
- Axios (with interceptors)
- react-hot-toast
- lucide-react

**Backend:**
- Node.js + Express.js
- PostgreSQL + Prisma ORM
- JWT (httpOnly cookies) and OAuth 2.0 (Google, GitHub)
- Google Gemini API (`@google/genai`)
- bcryptjs, express-validator

---

## Folder structure

```text
task-flow/
├── client/                 # Frontend React application
│   ├── public/             # Static assets
│   └── src/
│       ├── api/            # Axios API client configurations
│       ├── components/     # Reusable UI components
│       ├── context/        # React context providers
│       ├── hooks/          # Custom React hooks
│       ├── layouts/        # Page layouts (e.g., Dashboard layout)
│       ├── pages/          # Individual page views
│       ├── App.jsx         # Root component
│       └── main.jsx        # Entry point
├── server/                 # Backend Express application
│   ├── prisma/             # Prisma schema and migrations
│   └── src/
│       ├── controllers/    # Route handlers and AI logic
│       ├── lib/            # Utility functions and DB connections
│       ├── middleware/     # Express middlewares (auth)
│       ├── routes/         # API route definitions
│       ├── services/       # External service integrations
│       ├── validators/     # Request validation schemas
│       └── index.js        # Entry point for the server
├── screenshots/            # Project screenshots for documentation
└── README.md               # Project documentation
```

---

## API reference

| Method | Path | Description | Auth |
|--------|------|-------------|------|
| POST | `/api/auth/signup` | Create account, set cookie | No |
| POST | `/api/auth/login` | Login, set cookie | No |
| POST | `/api/auth/logout` | Clear cookie | No |
| GET | `/api/auth/me` | Get current user | Cookie |
| PUT | `/api/auth/profile` | Update user profile | Cookie |
| GET | `/api/auth/google` | Initiate Google OAuth | No |
| GET | `/api/auth/github` | Initiate GitHub OAuth | No |
| GET | `/api/projects` | List user's projects | ✅ |
| POST | `/api/projects` | Create project | ✅ |
| GET | `/api/projects/:id` | Get project + members | ✅ Member |
| PUT | `/api/projects/:id` | Update project | ✅ Admin |
| DELETE | `/api/projects/:id` | Delete project | ✅ Admin |
| POST | `/api/projects/:id/members` | Add member by email | ✅ Admin |
| DELETE | `/api/projects/:id/members/:userId` | Remove member | ✅ Admin |
| GET | `/api/projects/:projectId/tasks` | List tasks (filterable) | ✅ Member |
| POST | `/api/projects/:projectId/tasks` | Create task | ✅ Member |
| PUT | `/api/projects/:projectId/tasks/:taskId` | Update task | ✅ Member/Admin |
| DELETE | `/api/projects/:projectId/tasks/:taskId` | Delete task | ✅ Admin |
| GET | `/api/dashboard` | Get user dashboard stats | ✅ |
| GET | `/api/analytics/insights` | Get AI productivity metrics | ✅ |

---

## Deployment (Vercel, Render, Neon)

1. **Database (Neon)**: create a free PostgreSQL database on Neon.tech, copy the connection string.
2. **Backend (Render)**:
   - New Web Service on Render, connected to your GitHub repo.
   - Root directory: `server`. Build command: `npm install`. Start command: `npm start`.
   - Environment variables: `DATABASE_URL` (from Neon), `JWT_SECRET`, `CLIENT_URL`, `SERVER_URL`.
3. **Frontend (Vercel)**:
   - New Project on Vercel, connected to your GitHub repo.
   - Root directory: `client`. Framework preset: `Vite`.
   - Environment variable: `VITE_API_URL` (your Render backend URL).
4. Update your Google Cloud Console OAuth settings with the new Render and Vercel URLs.

---

## License

MIT License.

Copyright (c) 2026 Mohammad Anas. See [LICENSE](./LICENSE) for details.