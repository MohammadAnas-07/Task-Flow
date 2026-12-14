const express = require('express');
const prisma = require('../lib/prisma');
const logger = require('../lib/logger');

// Long enough for a Neon compute to wake from scale-to-zero, short enough to fail fast.
const READY_TIMEOUT_MS = 3000;

const router = express.Router();

// Liveness probe for uptime pings (keep-alive workflow). No DB call, so it stays cheap
// and never wakes the database.
router.get('/', (req, res) => {
  res.json({ status: 'ok' });
});

// Readiness probe: checks the DB. For deploy checks and manual checks only, not frequent polling.
router.get('/ready', async (req, res) => {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('DB readiness check timed out')), READY_TIMEOUT_MS);
  });
  try {
    // eslint-disable-next-line no-restricted-syntax -- reviewed B1 exception: static SELECT 1, no input
    await Promise.race([prisma.$queryRaw`SELECT 1`, timeout]);
    res.json({ status: 'ready' });
  } catch (err) {
    logger.warn({ err }, 'Readiness check failed');
    res.status(503).json({ status: 'unavailable' });
  } finally {
    clearTimeout(timer);
  }
});

module.exports = router;
module.exports.READY_TIMEOUT_MS = READY_TIMEOUT_MS;
