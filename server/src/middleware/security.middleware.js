// @ts-check
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { FallbackStore } = require('../modules/ratelimit/index.ts');
const logger = require('../lib/logger');

// Exact browser origins allowed to call the API with cookies (CORS, CSRF and Socket.io share this list).
const allowedOrigins = () => [
  process.env.CLIENT_URL,
  process.env.NODE_ENV !== 'production' && 'http://localhost:5173',
].filter(Boolean);

/** @param {string | undefined} value */
const originOf = (value) => {
  try {
    return new URL(value ?? '').origin;
  } catch {
    return null;
  }
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// CSRF defence: auth cookies are SameSite=None in production, so every state-changing request
// must come from an allowed origin. Browsers always send Origin on cross-site writes; Referer is the fallback.
/** @type {import('express').RequestHandler} */
const requireAllowedOrigin = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.get('origin') || originOf(req.get('referer'));
  if (origin && allowedOrigins().includes(origin)) return next();
  res.status(403).json({ error: 'Forbidden' });
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 20;

/** @param {any} value @returns {boolean} */
const hasForbiddenKey = (value, depth = 0) => {
  if (value === null || typeof value !== 'object') return false;
  if (depth > MAX_DEPTH) return true;
  return Object.keys(value).some((k) => FORBIDDEN_KEYS.has(k) || hasForbiddenKey(value[k], depth + 1));
};

// Every API path segment is a route name, a cuid or an export file name.
const SAFE_SEGMENT = /^[A-Za-z0-9._-]{0,128}$/;

// Rejects prototype-pollution keys anywhere in the body or query, any query value that is not a plain
// string (repeated keys become arrays), and any path segment (route param) outside the id charset,
// so no route passes an array/object or an oversized id into a Prisma call.
/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const rejectUnsafeInput = (req, res, next) => {
  const queryValues = Object.values(req.query);
  if (hasForbiddenKey(req.body) || hasForbiddenKey(req.query) || queryValues.some((v) => typeof v !== 'string')
    || !req.path.split('/').every((segment) => SAFE_SEGMENT.test(segment))) {
    return res.status(400).json({ error: 'Invalid request' });
  }
  next();
};

/** @type {import('express').RequestHandler} */
const noStore = (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};

const TOO_MANY = { error: 'Too many requests. Please try again later.' };

// Keyed by req.ip, which honours `trust proxy` (1 hop on Render): client-sent X-Forwarded-For entries are ignored.
// Counts live in Redis (shared by all instances); `name` is the key prefix and must be unique per limiter.
/** @param {string} name @param {number} limit @param {number} windowMs @param {Partial<import('express-rate-limit').Options>} [extra] */
const limiter = (name, limit, windowMs, extra = {}) =>
  rateLimit({ windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: TOO_MANY, store: new FallbackStore(name), ...extra });

const MINUTE = 60 * 1000;
/** @param {import('express').Request} req */
const userKey = (req) => (req.user?.userId ? `u:${req.user.userId}` : ipKeyGenerator(req.ip || ''));

const limits = {
  // Generous: drag-and-drop sends bursts and teams share one office IP.
  api: limiter('api', 600, 5 * MINUTE, { skip: (req) => req.method === 'OPTIONS' || req.path === '/health' }),
  search: limiter('search', 60, MINUTE),
  ai: limiter('ai', 10, 15 * MINUTE),
  export: limiter('export', 10, 15 * MINUTE),
  oauth: limiter('oauth', 20, 15 * MINUTE),
  // Workflow API, mounted after auth and keyed by user (teams share an office IP). Dry runs, publishes and
  // retries are the expensive or risky calls, so they get their own tighter budgets.
  workflowWrite: limiter('wf-write', 120, 15 * MINUTE, { keyGenerator: userKey }),
  workflowPublish: limiter('wf-publish', 30, 15 * MINUTE, { keyGenerator: userKey }),
  workflowTest: limiter('wf-test', 20, 15 * MINUTE, { keyGenerator: userKey }),
};

// Body-parser errors carry a status and type; everything else is a 500. Never echo err.message.
/**
 * @param {any} err
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const errorHandler = (err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
  if (err.type === 'entity.parse.failed' || err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') {
    return res.status(400).json({ error: 'Invalid request body' });
  }
  logger.error({ err }, 'Unhandled error');
  res.status(500).json({ error: 'Internal server error' });
};

module.exports = { limiter, allowedOrigins, requireAllowedOrigin, rejectUnsafeInput, noStore, limits, errorHandler, hasForbiddenKey };
