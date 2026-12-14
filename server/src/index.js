require('dotenv').config();
require('./config/env').validateEnv();
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const { initSocket } = require('./lib/socket');
const { registerYjsSocketHandlers } = require('./lib/yjs');
const { checkApproachingDueDates } = require('./services/deadlineCheck.service');

const authRoutes = require('./routes/auth.routes');
const projectRoutes = require('./routes/project.routes');
const taskRoutes = require('./routes/task.routes');
const dashboardRoutes = require('./routes/user.routes');
const aiRoutes = require('./routes/ai.routes');
const analyticsRoutes = require('./routes/analytics.routes');
const notificationRoutes = require('./routes/notification.routes');
const activityRoutes = require('./routes/activity.routes');
const searchRoutes = require('./routes/search.routes');
const commentRoutes = require('./routes/comment.routes');
const savedViewRoutes = require('./routes/savedView.routes');
const integrationRoutes = require('./routes/integration.routes');
const exportRoutes = require('./routes/export.routes');
const {
  allowedOrigins: getAllowedOrigins, requireAllowedOrigin, rejectUnsafeInput, noStore, limits, errorHandler,
} = require('./middleware/security.middleware');

const app = express();

// Render puts exactly one proxy in front of the app: req.ip is the address that proxy saw,
// so client-sent X-Forwarded-For entries cannot spoof the rate-limit key.
app.set('trust proxy', 1);
// Flat query strings only: no nested objects for Prisma filters, prototype keys stay visible to the guard.
app.set('query parser', 'simple');
app.disable('x-powered-by');

const allowedOrigins = getAllowedOrigins();

console.log(`CORS origins allowed: ${allowedOrigins.join(', ') || 'none (defaulting to same-origin only)'}`);

// JSON API only: deny every resource type and framing.
app.use(helmet({
  contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
}));

app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));

app.use('/api', limits.api, noStore);
app.use(requireAllowedOrigin);
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
app.use(rejectUnsafeInput);

// HTTP Server & Socket.io initialization
const server = http.createServer(app);
const io = initSocket(server, allowedOrigins);

// Attach Yjs CRDT real-time handlers when sockets connect
io.on('connection', (socket) => {
  registerYjsSocketHandlers(io, socket);
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/projects/:id/activity', activityRoutes);
app.use('/api/projects/:projectId/tasks', taskRoutes);
app.use('/api/projects/:projectId/tasks/:taskId/comments', commentRoutes);
app.use('/api/projects/:projectId/saved-views', savedViewRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/exports', exportRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/search', searchRoutes);

// Health check route
app.get('/', (req, res) => {
  res.json({ status: 'active', message: 'Team Task Manager API is running' });
});

// Liveness probe for uptime pings (keep-alive workflow). No DB call, so it stays cheap.
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Global error handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

// Start only when run directly, so tests can import the app without side effects
if (require.main === module) {
  // Periodic check for upcoming task deadlines (every 10 minutes)
  setInterval(() => {
    checkApproachingDueDates();
  }, 10 * 60 * 1000);

  // Run initial check on startup
  checkApproachingDueDates();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running with Socket.io on port ${PORT}`);
  });
}

module.exports = { app, server };