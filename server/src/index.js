require('dotenv').config();
require('./config/env').validateEnv();
const Sentry = require('./instrument');
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const { initSocket } = require('./lib/socket');
const { registerYjsSocketHandlers, flushAll } = require('./lib/yjs');
const prisma = require('./lib/prisma');
const { closeQueues } = require('./modules/queues/index.ts');
const { attachRedisAdapter } = require('./modules/realtime/index.ts');
const { startWorkers } = require('./modules/workers.ts');
const { createShutdown } = require('./lib/shutdown');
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
const healthRoutes = require('./routes/health.routes');
const logger = require('./lib/logger');

const { requestLogger, withRequestContext } = logger;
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

// First, so every later log line (including rejected requests) carries the request ID.
app.use(requestLogger, withRequestContext);

const allowedOrigins = getAllowedOrigins();

logger.info(`CORS origins allowed: ${allowedOrigins.join(', ') || 'none (defaulting to same-origin only)'}`);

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

app.use('/api/health', healthRoutes);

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

  // The adapter must be attached before the first socket connects.
  attachRedisAdapter(io)
    .catch((err) => logger.error({ err }, 'Socket.io Redis adapter failed, running single-instance'))
    .finally(() => {
      server.listen(PORT, '0.0.0.0', () => {
        logger.info(`Server running with Socket.io on port ${PORT}`);
      });
    });

  // Render free has no background workers, so the API can run them in-process.
  if (process.env.RUN_WORKER_INLINE === 'true') {
    startWorkers().catch((err) => logger.error({ err }, 'Inline workers failed to start'));
  }

  const shutdown = createShutdown({
    server, io, prisma, flushAll, closeQueues, logger,
    flushReports: () => Sentry.close(2000),
    exit: (code) => process.exit(code),
  });
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Log and report, keep serving: most rejections come from fire-and-forget side effects (notifications, sync).
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason instanceof Error ? reason : new Error(String(reason)) }, 'Unhandled promise rejection');
  });
  // Process state is unknown after an uncaught exception: report, then shut down cleanly with code 1.
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    shutdown('uncaughtException', 1);
  });
}

module.exports = { app, server };