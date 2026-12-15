// @ts-check
const crypto = require('crypto');

const TTL_MS = 10 * 60 * 1000;

// shortcut: used nonces live in process memory (single instance on Render); move to Redis/DB when running more than one instance.
const usedNonces = new Map();

/** @param {string} payload */
const sign = (payload) =>
  crypto.createHmac('sha256', /** @type {string} validated at boot */ (process.env.JWT_SECRET)).update(`oauth-state:${payload}`).digest('base64url');

// Constant-time string compare for secrets, MACs and nonces.
/** @param {unknown} a @param {unknown} b */
const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Signed, expiring, single-use OAuth state. `data` must be JSON-serialisable.
/** @param {string} purpose @param {Record<string, unknown>} [data] */
const createState = (purpose, data = {}) => {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ ...data, purpose, nonce, exp: Date.now() + TTL_MS })).toString('base64url');
  return { state: `${payload}.${sign(payload)}`, nonce };
};

// Returns the state data once, or null if the state is forged, expired, for another purpose, or already used.
/** @param {unknown} state @param {string} purpose */
const consumeState = (state, purpose) => {
  if (typeof state !== 'string') return null;
  const [payload, mac] = state.split('.');
  if (!payload || !mac) return null;

  if (!safeEqual(sign(payload), mac)) return null;

  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  const now = Date.now();
  for (const [n, exp] of usedNonces) if (exp < now) usedNonces.delete(n);

  if (data.purpose !== purpose || typeof data.exp !== 'number' || data.exp < now) return null;
  if (usedNonces.has(data.nonce)) return null;
  usedNonces.set(data.nonce, data.exp);

  return data;
};

module.exports = { createState, consumeState, safeEqual };
