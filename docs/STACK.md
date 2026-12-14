# Stack

## Current (from package.json files)
- **Client** (`client/`): React 18, Vite 5, React Router 6, Tailwind 3, Framer Motion, Axios, socket.io-client, Yjs, recharts, @hello-pangea/dnd, react-hot-toast, lucide-react, date-fns. Plain JS (`.jsx`). Context for state. No tests, no lint.
- **Server** (`server/`): Node 20 (CI), Express 4, Prisma 6 + PostgreSQL, Socket.io 4, Yjs, jsonwebtoken, bcryptjs, express-validator, express-rate-limit, cookie-parser, cors, @google/genai (Gemini), googleapis, axios, json2csv, pdfmake, resend. Plain JS (CommonJS). Jest 30 + supertest. No lint.
- **Hosting**: API on Render free tier (keep-alive cron in `.github/workflows/keep-alive.yml`), client on Vercel (`client/vercel.json`).
- **CI**: `.github/workflows/ci.yml` runs server `npm test` and client `npm run build` on PRs and pushes to `main`.

## Planned additions (BLUEPRINT 4, one chunk each, see phases.md)
- Redis + BullMQ (workers, exports, schedules), `@socket.io/redis-adapter`.
- Zod (request, workflow and AI-output validation), Pino (logs), helmet.
- `@xyflow/react` + Zustand (builder), TanStack Query (server state).
- ESLint, gitleaks, Docker Compose for local.

## Open
- TypeScript for new modules: NEEDS MY DECISION (see COVERAGE.md).
- No LangChain/LangGraph, vector DB or microservices initially.
