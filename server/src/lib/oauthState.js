// @ts-check
const crypto = require('crypto');
const queues = require('../modules/queues/index.ts');

const TTL_MS = 10 * 60 * 1000;

const NONCE_TIMEOUT_MS = 1000;

// Used nonces live in Redis so a state is single-use across instances. Without REDIS_URL (dev, tests) they
// live in process memory. With REDIS_URL, a Redis failure rejects the callback (fail closed, 503).
const usedNonces = new Map();

class OAuthStateUnavailableError extends Error {}

/** Records the nonce; true if it was unused. @param {string} nonce @param {number} exp */
const claimNonce = async (nonce, exp) => {
  if (!queues.isQueueConfigured()) {
    const now = Date.now();
    for (const [n, e] of usedNonces) if (e < now) usedNonces.delete(n);
    if (usedNonces.has(nonce)) return false;
    usedNonces.set(nonce, exp);
    return true;
  }
  try {
    const ttl = Math.max(1, exp - Date.now());
    const reply = await queues.withTimeout(
      queues.redisConnection().set(`oauth:nonce:${nonce}`, '1', 'PX', ttl, 'NX'),
      NONCE_TIMEOUT_MS,
      'OAuth nonce store timed out',
    );
    return reply === 'OK';
  } catch (err) {
    throw new OAuthStateUnavailableError('OAuth state store unavailable', { cause: err });
  }
};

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

// Resolves to the state data once, or null if the state is forged, expired, for another purpose, or already used.
// Rejects with OAuthStateUnavailableError when the nonce store (Redis) cannot be reached.
/** @param {unknown} state @param {string} purpose */
const consumeState = async (state, purpose) => {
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

  if (data.purpose !== purpose || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
  if (typeof data.nonce !== 'string' || !(await claimNonce(data.nonce, data.exp))) return null;

  return data;
};

module.exports = { createState, consumeState, safeEqual, OAuthStateUnavailableError };
