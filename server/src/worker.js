// Standalone worker process: `node src/worker.js`. On Render free the API runs the same
// workers in-process instead (RUN_WORKER_INLINE=true), so this entry is for paid/local setups.
require('dotenv').config();
const envWarnings = require('./config/env').validateEnv();
const Sentry = require('./instrument');
const logger = require('./lib/logger');
envWarnings.forEach((w) => logger.warn(w));
const prisma = require('./lib/prisma');
const { startWorkers } = require('./modules/workers.ts');
const { closeQueues, isQueueConfigured } = require('./modules/queues/index.ts');

if (!isQueueConfigured()) {
  logger.fatal('REDIS_URL is required to run the worker');
  process.exit(1);
}

let stopping = false;
const stop = async (signal, code = 0) => {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'Worker shutting down');
  const timer = setTimeout(() => process.exit(1), 10000);
  timer.unref();
  try {
    await closeQueues();
    await prisma.$disconnect();
  } catch (err) {
    logger.error({ err }, 'Worker shutdown step failed');
    code = 1;
  }
  await Sentry.close(2000).catch(() => {});
  process.exit(code);
};

process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
process.on('unhandledRejection', (reason) => logger.error({ err: reason instanceof Error ? reason : new Error(String(reason)) }, 'Unhandled promise rejection'));
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  stop('uncaughtException', 1);
});

startWorkers().catch((err) => {
  logger.fatal({ err }, 'Worker failed to start');
  stop('startup', 1);
});
